/// <reference types="vite/client" />
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { Connection, Keypair, PublicKey, type Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { asUser, modules, newTest } from "../../convex/test.setup";
import { ESCROW_STATE, loanSeedHex, type EscrowTerms } from "../../convex/lib/escrow";
import {
  claimOverdueIx,
  createAndFundIx,
  describeWalletError,
  fetchLoanAccount,
  loanPda,
  reclaimIx,
  releaseIx,
  sendAndConfirm,
  withRetry,
} from "../../lib/solana/escrow-client";
import { DEVNET_RPC } from "../../lib/solana/programId";

/*
 * Every escrow instruction against the program deployed on devnet, built and
 * sent with the app's own client code (lib/solana/escrow-client.ts), and after
 * each step the app's own server check (convex/escrow.ts, escrow.verify) run in
 * convex-test against the same devnet account.
 */

const lender = keypair(process.env.E2E_LENDER_KEY);
const borrower = keypair(process.env.E2E_BORROWER_KEY);
const connection = new Connection(process.env.SOLANA_RPC_URL ?? DEVNET_RPC, "confirmed");
const DEPOSIT = 10_000_000; // 0.01 SOL
const RUN = Date.now().toString(36);

function keypair(path: string | undefined): Keypair | null {
  if (!path) return null;
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8")) as number[]));
}

const signer = (kp: Keypair) => async (tx: Transaction, conn: Connection) => {
  tx.sign(kp);
  return conn.sendRawTransaction(tx.serialize(), { maxRetries: 5 });
};

/** Devnet's clock (the last block's time), which is what the program compares against. */
async function chainNow(): Promise<number> {
  const slot = await withRetry(() => connection.getSlot("confirmed"));
  return (await withRetry(() => connection.getBlockTime(slot))) ?? Math.floor(Date.now() / 1000);
}

async function waitForChainTime(ts: number) {
  for (;;) {
    if ((await chainNow()) > ts + 2) return;
    await new Promise((r) => setTimeout(r, 3000));
  }
}

async function terms(tag: string, dueIn: number, grace: number, reclaim: number): Promise<EscrowTerms> {
  return {
    loanSeed: loanSeedHex(`e2e-${RUN}-${tag}`),
    depositLamports: DEPOSIT,
    dueTs: (await chainNow()) + dueIn,
    graceSecs: grace,
    reclaimSecs: reclaim,
  };
}

/** The app's Convex side, holding one loan with exactly these terms and wallets. */
async function convexWith(t: EscrowTerms) {
  const c = newTest(modules);
  const ade = await asUser(c, { name: "Ade", email: "ade@example.com", wallet: lender!.publicKey.toBase58() });
  const bisi = await asUser(c, { name: "Bisi", email: "bisi@example.com", wallet: borrower!.publicKey.toBase58() });
  const loanId: Id<"loans"> = await c.run(async (ctx) => {
    const toolId = await ctx.db.insert("tools", {
      ownerId: ade.userId,
      name: "Drill",
      category: "power_tools",
      condition: "good",
      description: "",
      shortCode: "PWR 001",
      status: "active",
    });
    return ctx.db.insert("loans", {
      toolId,
      lenderId: ade.userId,
      borrowerId: bisi.userId,
      startDate: "2026-11-27",
      endDate: "2026-11-27",
      status: "awaiting_deposit",
      depositLamports: t.depositLamports,
      loanSeed: t.loanSeed,
      dueTs: t.dueTs,
      graceSecs: t.graceSecs,
      reclaimSecs: t.reclaimSecs,
    });
  });
  const status = async () => (await c.run((ctx) => ctx.db.get(loanId)))!;
  const verify = (signature?: string) => bisi.action(api.escrow.verify, { loanId, ...(signature ? { signature } : {}) });
  return { status, verify };
}

async function fund(t: EscrowTerms): Promise<{ pda: PublicKey; sig: string }> {
  const sig = await sendAndConfirm(connection, signer(borrower!), borrower!.publicKey, createAndFundIx(t, borrower!.publicKey, lender!.publicKey));
  return { pda: loanPda(t.loanSeed, borrower!.publicKey), sig };
}

async function expectProgramError(p: Promise<unknown>, text: RegExp) {
  try {
    await p;
  } catch (e) {
    expect(describeWalletError(e).text).toMatch(text);
    return;
  }
  throw new Error("expected the program to refuse");
}

describe.skipIf(!lender || !borrower)("escrow on devnet", () => {
  test("fund → release: the deposit goes back to the borrower, and Convex records returned", async () => {
    const t = await terms("release", 600, 60, 600);
    const convex = await convexWith(t);
    const { pda, sig } = await fund(t);
    const funded = await fetchLoanAccount(connection, pda);
    expect(funded).toMatchObject({
      lender: lender!.publicKey.toBase58(),
      borrower: borrower!.publicKey.toBase58(),
      amount: DEPOSIT,
      dueTs: t.dueTs,
      state: ESCROW_STATE.funded,
    });
    expect(await convex.verify(sig)).toMatchObject({ status: "approved", chainState: "funded", txRecorded: true });
    expect(await convex.status()).toMatchObject({ status: "approved", fundTx: sig, loanPda: pda.toBase58() });

    // A junk signature, or a well-formed one that isn't this loan's, is ignored: no link, same state.
    expect(await convex.verify("1".repeat(88))).toMatchObject({ status: "approved", txRecorded: false });
    expect(await convex.verify(bs58.encode(Keypair.generate().secretKey))).toMatchObject({
      status: "approved",
      txRecorded: false,
    });

    const before = await withRetry(() => connection.getBalance(borrower!.publicKey, "confirmed"));
    const rsig = await sendAndConfirm(connection, signer(lender!), lender!.publicKey, releaseIx(pda, lender!.publicKey, borrower!.publicKey));
    expect((await fetchLoanAccount(connection, pda))?.state).toBe(ESCROW_STATE.released);
    expect(await withRetry(() => connection.getBalance(borrower!.publicKey, "confirmed"))).toBe(before + DEPOSIT);
    expect(await convex.verify(rsig)).toMatchObject({ status: "returned", chainState: "released", txRecorded: true });
    expect(await convex.status()).toMatchObject({ status: "returned", releaseTx: rsig });
  });

  test("fund → claim refused during the grace period → claim after it: Convex records defaulted", async () => {
    const t = await terms("claim", 60, 10, 3600);
    const convex = await convexWith(t);
    const { pda } = await fund(t);
    await expectProgramError(
      sendAndConfirm(connection, signer(lender!), lender!.publicKey, claimOverdueIx(pda, lender!.publicKey)),
      /grace period/,
    );
    // The borrower can't claim either.
    await expectProgramError(
      sendAndConfirm(connection, signer(borrower!), borrower!.publicKey, claimOverdueIx(pda, borrower!.publicKey)),
      /lender/,
    );
    await waitForChainTime(t.dueTs + t.graceSecs);
    const csig = await sendAndConfirm(connection, signer(lender!), lender!.publicKey, claimOverdueIx(pda, lender!.publicKey));
    expect((await fetchLoanAccount(connection, pda))?.state).toBe(ESCROW_STATE.claimed);
    // Funding was never verified; the check applies it on the way.
    expect(await convex.verify(csig)).toMatchObject({ status: "defaulted", chainState: "claimed", txRecorded: true });
  });

  test("fund → reclaim after the claim window; the lender's late claim is refused: Convex records reclaimed", async () => {
    const t = await terms("reclaim", 10, 0, 5);
    const convex = await convexWith(t);
    const { pda, sig } = await fund(t);
    expect(await convex.verify(sig)).toMatchObject({ status: "approved" });
    await waitForChainTime(t.dueTs + t.graceSecs + t.reclaimSecs);
    await expectProgramError(
      sendAndConfirm(connection, signer(lender!), lender!.publicKey, claimOverdueIx(pda, lender!.publicKey)),
      /claim window has ended/,
    );
    const rsig = await sendAndConfirm(connection, signer(borrower!), borrower!.publicKey, reclaimIx(pda, borrower!.publicKey));
    expect((await fetchLoanAccount(connection, pda))?.state).toBe(ESCROW_STATE.reclaimed);
    expect(await convex.verify(rsig)).toMatchObject({ status: "reclaimed", chainState: "reclaimed", txRecorded: true });
  });

  test("a due time in the past is refused, and Convex won't verify terms that differ from the chain", async () => {
    const past = await terms("past", -5, 0, 0);
    await expectProgramError(fund(past), /due time has passed/);

    const t = await terms("mismatch", 600, 60, 600);
    const { sig } = await fund(t);
    const convex = await convexWith({ ...t, depositLamports: DEPOSIT * 2 });
    await expect(convex.verify(sig)).rejects.toMatchObject({ data: { code: "ESCROW_UNVERIFIED" } });
    expect((await convex.status()).status).toBe("awaiting_deposit");
  });
});
