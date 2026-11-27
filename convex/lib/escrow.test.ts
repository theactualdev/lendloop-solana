import { describe, expect, test } from "vitest";
import bs58 from "bs58";
import idl from "../../lib/solana/idl.json";
import {
  BORROWER_OFFSET,
  DISCRIMINATORS,
  ESCROW_PROGRAM_ID,
  LENDER_OFFSET,
  LOAN_ACCOUNT_SIZE,
  canClaimAt,
  canReclaimAt,
  claimableAfter,
  createAndFundData,
  decodeLoanAccount,
  dueTsFor,
  formatSol,
  fromHex,
  isPubkey,
  isValidDeposit,
  loanSeedHex,
  reclaimableAfter,
  toHex,
} from "./escrow";

const ixDisc = (name: string) => idl.instructions.find((i) => i.name === name)?.discriminator;

describe("matches the deployed program's IDL", () => {
  test("program id", () => expect(idl.address).toBe(ESCROW_PROGRAM_ID));
  test("instruction and account discriminators", () => {
    expect([...DISCRIMINATORS.createAndFund]).toEqual(ixDisc("create_and_fund"));
    expect([...DISCRIMINATORS.release]).toEqual(ixDisc("release"));
    expect([...DISCRIMINATORS.claimOverdue]).toEqual(ixDisc("claim_overdue"));
    expect([...DISCRIMINATORS.reclaim]).toEqual(ixDisc("reclaim"));
    expect([...DISCRIMINATORS.loanAccount]).toEqual(idl.accounts.find((a) => a.name === "Loan")?.discriminator);
  });
  test("the client's account order matches the IDL's", () => {
    const names = (n: string) => idl.instructions.find((i) => i.name === n)?.accounts.map((a) => a.name);
    expect(names("create_and_fund")).toEqual(["borrower", "lender", "loan", "system_program"]);
    expect(names("release")).toEqual(["lender", "borrower", "loan"]);
    expect(names("claim_overdue")).toEqual(["lender", "loan"]);
    expect(names("reclaim")).toEqual(["borrower", "loan"]);
  });
});

/** A Loan account's bytes, as the program writes them. */
function loanBytes(f: {
  lender: Uint8Array;
  borrower: Uint8Array;
  amount: bigint;
  dueTs: bigint;
  grace: bigint;
  reclaim: bigint;
  state: number;
  bump: number;
}): Uint8Array {
  const data = new Uint8Array(LOAN_ACCOUNT_SIZE);
  data.set(DISCRIMINATORS.loanAccount, 0);
  data.set(f.lender, LENDER_OFFSET);
  data.set(f.borrower, BORROWER_OFFSET);
  const view = new DataView(data.buffer);
  view.setBigUint64(72, f.amount, true);
  view.setBigInt64(80, f.dueTs, true);
  view.setBigInt64(88, f.grace, true);
  view.setBigInt64(96, f.reclaim, true);
  data[104] = f.state;
  data[105] = f.bump;
  return data;
}

describe("decodeLoanAccount", () => {
  const lender = new Uint8Array(32).fill(7);
  const borrower = new Uint8Array(32).fill(9);
  const fields = { lender, borrower, amount: BigInt(50_000_000), dueTs: BigInt(1_795_000_000), grace: BigInt(259_200), reclaim: BigInt(1_209_600), state: 1, bump: 254 };

  test("reads every field", () => {
    expect(decodeLoanAccount(loanBytes(fields))).toEqual({
      lender: bs58.encode(lender),
      borrower: bs58.encode(borrower),
      amount: 50_000_000,
      dueTs: 1_795_000_000,
      graceSecs: 259_200,
      reclaimSecs: 1_209_600,
      state: 1,
      bump: 254,
    });
  });

  test("rejects the wrong size or discriminator", () => {
    const bytes = loanBytes(fields);
    expect(decodeLoanAccount(bytes.subarray(0, 105))).toBeNull();
    const wrong = bytes.slice();
    wrong[0] ^= 1;
    expect(decodeLoanAccount(wrong)).toBeNull();
  });
});

describe("createAndFundData", () => {
  test("discriminator, seed, then four little-endian 64-bit numbers", () => {
    const seed = loanSeedHex("k17abc");
    const data = createAndFundData({ loanSeed: seed, depositLamports: 50_000_000, dueTs: 1_795_000_000, graceSecs: 60, reclaimSecs: 1_209_600 });
    expect(data.length).toBe(72);
    expect([...data.subarray(0, 8)]).toEqual(ixDisc("create_and_fund"));
    expect(toHex(data.subarray(8, 40))).toBe(seed);
    const view = new DataView(data.buffer);
    expect(view.getBigUint64(40, true)).toBe(BigInt(50_000_000));
    expect(view.getBigInt64(48, true)).toBe(BigInt(1_795_000_000));
    expect(view.getBigInt64(56, true)).toBe(BigInt(60));
    expect(view.getBigInt64(64, true)).toBe(BigInt(1_209_600));
  });
});

describe("terms and times", () => {
  test("the seed is the SHA-256 of the loan id, as 64 hex characters", () => {
    expect(loanSeedHex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(toHex(fromHex(loanSeedHex("k1")))).toBe(loanSeedHex("k1"));
  });

  test("due at the start of the day after the end date, UTC", () => {
    expect(dueTsFor("2026-11-29")).toBe(Date.parse("2026-11-30T00:00:00Z") / 1000);
  });

  test("claim window: strictly after the grace period, up to and including the reclaim start", () => {
    const t = { dueTs: 1000, graceSecs: 60, reclaimSecs: 100 };
    expect(claimableAfter(t)).toBe(1060);
    expect(reclaimableAfter(t)).toBe(1160);
    expect(canClaimAt(t, 1060)).toBe(false);
    expect(canClaimAt(t, 1061)).toBe(true);
    expect(canClaimAt(t, 1160)).toBe(true);
    expect(canClaimAt(t, 1161)).toBe(false);
    expect(canReclaimAt(t, 1160)).toBe(false);
    expect(canReclaimAt(t, 1161)).toBe(true);
    expect(canClaimAt({}, 5000)).toBe(false);
    expect(canReclaimAt({ dueTs: 1 }, 5000)).toBe(false);
  });

  test("deposits: whole lamports between 0.001 and 2 SOL", () => {
    expect(isValidDeposit(50_000_000)).toBe(true);
    expect(isValidDeposit(1_000_000)).toBe(true);
    expect(isValidDeposit(999_999)).toBe(false);
    expect(isValidDeposit(2_000_000_001)).toBe(false);
    expect(isValidDeposit(1.5e6 + 0.5)).toBe(false);
  });

  test("formatSol", () => {
    expect(formatSol(50_000_000)).toBe("0.05 SOL");
    expect(formatSol(1_000_000_000)).toBe("1 SOL");
    expect(formatSol(1_234_567)).toBe("0.0012 SOL");
  });

  test("isPubkey", () => {
    expect(isPubkey(ESCROW_PROGRAM_ID)).toBe(true);
    expect(isPubkey("abc")).toBe(false);
    expect(isPubkey("0OIl")).toBe(false);
  });
});
