"use node";

import { v } from "convex/values";
import { Connection, PublicKey, type ParsedTransactionWithMeta } from "@solana/web3.js";
import bs58 from "bs58";
import { internal } from "./_generated/api";
import { action } from "./_generated/server";
import type { LoanStatus } from "./lib/loanRules";
import { fail } from "./lib/errors";
import {
  DISCRIMINATORS,
  ESCROW_PROGRAM_ID,
  ESCROW_STATE_NAMES,
  decodeLoanAccount,
  fromHex,
  type EscrowStateName,
} from "./lib/escrow";

/*
 * Server-side escrow verification. The browser sends a transaction and then asks
 * this action to check it; the loan only changes status after the action has read
 * the loan account on Solana and found the terms Convex approved. The client's
 * word is never taken: a signature it passes is only recorded (for the explorer
 * link) after it is confirmed as this state's instruction on this loan account.
 */

const DEFAULT_RPC = "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey(ESCROW_PROGRAM_ID);

const EXPECTED_IX: Record<EscrowStateName, Uint8Array> = {
  funded: DISCRIMINATORS.createAndFund,
  released: DISCRIMINATORS.release,
  claimed: DISCRIMINATORS.claimOverdue,
  reclaimed: DISCRIMINATORS.reclaim,
};

/** Devnet drops requests now and then: try a few times before giving up. */
async function withRetry<T>(fn: () => Promise<T>, attempts = 4): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 400 * 2 ** i));
    }
  }
  console.error("solana rpc failed", last);
  return fail("RPC_UNAVAILABLE");
}

function loanPda(loanSeedHex: string, borrower: string): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode("loan"), fromHex(loanSeedHex), new PublicKey(borrower).toBytes()],
    PROGRAM_ID,
  )[0];
}

/** A base58 string that decodes to a 64-byte Ed25519 signature. */
function isSignature(value: string): boolean {
  try {
    return bs58.decode(value).length === 64;
  } catch {
    return false;
  }
}

/** True when `tx` succeeded and calls this program's `state` instruction on `pda`. */
function isInstructionOn(tx: ParsedTransactionWithMeta | null, pda: PublicKey, state: EscrowStateName): boolean {
  if (!tx || tx.meta?.err) return false;
  const expected = EXPECTED_IX[state];
  return tx.transaction.message.instructions.some((ix) => {
    if (!ix.programId.equals(PROGRAM_ID) || !("data" in ix)) return false;
    if (!ix.accounts.some((a) => a.equals(pda))) return false;
    const data = bs58.decode(ix.data);
    return expected.every((b, i) => data[i] === b);
  });
}

export type VerifyResult = {
  status: LoanStatus;
  chainState: EscrowStateName;
  loanPda: string;
  txRecorded: boolean;
};

/**
 * Reads the loan's escrow account and records what it shows. Call it after
 * sending any escrow instruction (with its signature), or with no signature to
 * re-check a loan whose browser closed before it could report back.
 */
export const verify = action({
  args: { loanId: v.id("loans"), signature: v.optional(v.string()) },
  handler: async (ctx, { loanId, signature }): Promise<VerifyResult> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) fail("UNAUTHENTICATED");
    const loan = await ctx.runQuery(internal.escrowRecords.loanForVerify, {
      loanId,
      tokenIdentifier: identity.tokenIdentifier,
    });
    if (!loan) fail("NOT_FOUND");

    const pda = loanPda(loan.loanSeed, loan.borrowerWallet);
    const connection = new Connection(process.env.SOLANA_RPC_URL ?? DEFAULT_RPC, "confirmed");
    const account = await withRetry(() => connection.getAccountInfo(pda, "confirmed"));
    if (!account || !account.owner.equals(PROGRAM_ID)) fail("ESCROW_UNVERIFIED", "no loan account yet");
    const onChain = decodeLoanAccount(new Uint8Array(account.data));
    if (!onChain) fail("ESCROW_UNVERIFIED", "not a loan account");

    // The escrow must hold exactly the terms Convex approved, between these two wallets.
    const mismatch = [
      onChain.lender !== loan.lenderWallet && "lender",
      onChain.borrower !== loan.borrowerWallet && "borrower",
      onChain.amount !== loan.depositLamports && "amount",
      onChain.dueTs !== loan.dueTs && "due_ts",
      onChain.graceSecs !== loan.graceSecs && "grace_secs",
      onChain.reclaimSecs !== loan.reclaimSecs && "reclaim_secs",
    ].filter(Boolean);
    if (mismatch.length > 0) fail("ESCROW_UNVERIFIED", `terms differ: ${mismatch.join(", ")}`);
    const chainState = ESCROW_STATE_NAMES[onChain.state];
    if (!chainState) fail("ESCROW_UNVERIFIED", "unknown state");

    // The signature only decides whether an explorer link is recorded: a bad or
    // unknown one is ignored, and never stops the state from being applied.
    let tx: string | undefined;
    if (signature !== undefined && isSignature(signature)) {
      try {
        const parsed = await withRetry(() =>
          connection.getParsedTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }),
        );
        if (isInstructionOn(parsed, pda, chainState)) tx = signature;
      } catch {
        tx = undefined;
      }
    }

    const { status } = await ctx.runMutation(internal.escrowRecords.applyChainState, {
      loanId,
      state: chainState,
      loanPda: pda.toBase58(),
      ...(tx !== undefined ? { tx } : {}),
    });
    return { status, chainState, loanPda: pda.toBase58(), txRecorded: tx !== undefined };
  },
});
