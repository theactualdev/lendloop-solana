import { describe, expect, test } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { DISCRIMINATORS, loanSeedHex } from "@/convex/lib/escrow";
import {
  claimOverdueIx,
  createAndFundIx,
  describeWalletError,
  loanPda,
  reclaimIx,
  releaseIx,
  sendAndConfirm,
} from "./escrow-client";
import { PROGRAM_ID } from "./programId";

const borrower = Keypair.generate().publicKey;
const lender = Keypair.generate().publicKey;
const terms = { loanSeed: loanSeedHex("k17loan"), depositLamports: 50_000_000, dueTs: 1_795_000_000, graceSecs: 60, reclaimSecs: 1_209_600 };

describe("loanPda", () => {
  test("is [\"loan\", seed, borrower] under the program, off the curve", () => {
    const pda = loanPda(terms.loanSeed, borrower);
    const [expected] = PublicKey.findProgramAddressSync(
      [Buffer.from("loan"), Buffer.from(terms.loanSeed, "hex"), borrower.toBuffer()],
      PROGRAM_ID,
    );
    expect(pda.equals(expected)).toBe(true);
    expect(PublicKey.isOnCurve(pda.toBytes())).toBe(false);
  });
  test("another borrower gets another address for the same loan", () => {
    expect(loanPda(terms.loanSeed, borrower).equals(loanPda(terms.loanSeed, lender))).toBe(false);
  });
});

describe("instructions", () => {
  const pda = loanPda(terms.loanSeed, borrower);
  const flags = (ix: ReturnType<typeof releaseIx>) =>
    ix.keys.map((k) => `${k.pubkey.toBase58()}:${k.isSigner ? "s" : ""}${k.isWritable ? "w" : ""}`);

  test("create_and_fund: borrower signs and pays, lender read-only, loan writable, system program", () => {
    const ix = createAndFundIx(terms, borrower, lender);
    expect(ix.programId.equals(PROGRAM_ID)).toBe(true);
    expect(flags(ix)).toEqual([
      `${borrower.toBase58()}:sw`,
      `${lender.toBase58()}:`,
      `${pda.toBase58()}:w`,
      "11111111111111111111111111111111:",
    ]);
    expect([...ix.data.subarray(0, 8)]).toEqual([...DISCRIMINATORS.createAndFund]);
  });
  test("release: lender signs, borrower and loan writable", () => {
    const ix = releaseIx(pda, lender, borrower);
    expect(flags(ix)).toEqual([`${lender.toBase58()}:s`, `${borrower.toBase58()}:w`, `${pda.toBase58()}:w`]);
    expect([...ix.data]).toEqual([...DISCRIMINATORS.release]);
  });
  test("claim_overdue and reclaim: the signer receives the deposit", () => {
    expect(flags(claimOverdueIx(pda, lender))).toEqual([`${lender.toBase58()}:sw`, `${pda.toBase58()}:w`]);
    expect(flags(reclaimIx(pda, borrower))).toEqual([`${borrower.toBase58()}:sw`, `${pda.toBase58()}:w`]);
  });
});

describe("describeWalletError", () => {
  test("4001: cancelled, quietly", () => {
    expect(describeWalletError({ name: "WalletSignTransactionError", error: { code: 4001, message: "User rejected the request." } })).toEqual({
      text: "You cancelled in your wallet. Nothing was sent.",
      quiet: true,
    });
  });
  test("a connect that fails with Phantom's 'Unexpected error': unlock it, close the side panel", () => {
    expect(describeWalletError({ name: "WalletConnectionError", message: "Unexpected error" }).text).toMatch(
      /couldn't connect.*side panel/,
    );
  });
  test("-32603: the Phantom side-panel advice", () => {
    expect(describeWalletError({ error: { code: -32603, message: "Unexpected error" } }).text).toMatch(/side panel/);
  });
  test("program errors by code, from a failed confirmation or a simulation", () => {
    expect(describeWalletError(new Error('Transaction failed on-chain: {"InstructionError":[0,{"Custom":6008}]}')).text).toBe(
      "The grace period hasn't ended yet.",
    );
    expect(describeWalletError({ message: "Simulation failed: custom program error: 0x1775" }).text).toMatch(/lender/);
  });
  test("a wallet on the wrong network (blockhash or program unknown there): turn on Testnet Mode", () => {
    const wrong = "Phantom is on the wrong network. Turn on Settings → Developer Settings → Testnet Mode → Solana Devnet, then try again.";
    for (const message of [
      "Transaction simulation failed: Blockhash not found",
      "Attempt to load a program that does not exist",
      "failed to send transaction: Transaction simulation failed: This program may not be used for executing instructions",
    ]) {
      expect(describeWalletError({ name: "WalletSendTransactionError", message }).text, message).toBe(wrong);
    }
    expect(describeWalletError({ name: "WalletSendTransactionError", error: { message: "Blockhash not found" } }).text).toBe(wrong);
    // A real expiry on the right network keeps its own message.
    expect(describeWalletError(new Error("Signature x has expired: block height exceeded.")).text).toMatch(/expired/);
  });
  test("not enough SOL", () => {
    expect(describeWalletError({ message: "Attempt to debit an account but found no record of a prior credit." }).text).toMatch(
      /Not enough devnet SOL/,
    );
  });
});

describe("sendAndConfirm", () => {
  const ix = releaseIx(loanPda(terms.loanSeed, borrower), lender, borrower);
  const send = async () => "sig111";
  function fakeConnection(opts: {
    confirm: () => Promise<{ value: { err: unknown } }>;
    statuses: ({ confirmationStatus?: string; err: unknown } | null)[];
  }) {
    let call = 0;
    return {
      getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 100 }),
      confirmTransaction: opts.confirm,
      getSignatureStatuses: async () => ({ value: [opts.statuses[Math.min(call++, opts.statuses.length - 1)]] }),
    } as unknown as import("@solana/web3.js").Connection;
  }

  test("a confirmation that times out but whose transaction landed counts as sent", async () => {
    const connection = fakeConnection({
      confirm: async () => {
        throw Object.assign(new Error("Signature sig111 has expired: block height exceeded."), {
          name: "TransactionExpiredBlockheightExceededError",
        });
      },
      statuses: [{ confirmationStatus: "finalized", err: null }],
    });
    expect(await sendAndConfirm(connection, send, lender, ix)).toBe("sig111");
  });

  test("one that landed with an error is reported as failed on-chain", async () => {
    const connection = fakeConnection({
      confirm: async () => {
        throw new Error("block height exceeded");
      },
      statuses: [{ confirmationStatus: "confirmed", err: { InstructionError: [0, { Custom: 6007 }] } }],
    });
    await expect(sendAndConfirm(connection, send, lender, ix)).rejects.toThrow(/Custom":6007/);
  });

  test("one that never landed still throws the original error", async () => {
    const connection = fakeConnection({
      confirm: async () => {
        throw new Error("block height exceeded");
      },
      statuses: [null],
    });
    await expect(sendAndConfirm(connection, send, lender, ix, { statusChecks: 2, statusDelayMs: 1 })).rejects.toThrow(
      /block height exceeded/,
    );
  });
});
