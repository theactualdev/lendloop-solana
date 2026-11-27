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
  test("-32603: the Phantom side-panel advice", () => {
    expect(describeWalletError({ error: { code: -32603, message: "Unexpected error" } }).text).toMatch(/side panel/);
  });
  test("program errors by code, from a failed confirmation or a simulation", () => {
    expect(describeWalletError(new Error('Transaction failed on-chain: {"InstructionError":[0,{"Custom":6008}]}')).text).toBe(
      "The grace period hasn't ended yet.",
    );
    expect(describeWalletError({ message: "Simulation failed: custom program error: 0x1775" }).text).toMatch(/lender/);
  });
  test("not enough SOL", () => {
    expect(describeWalletError({ message: "Attempt to debit an account but found no record of a prior credit." }).text).toMatch(
      /Not enough devnet SOL/,
    );
  });
});
