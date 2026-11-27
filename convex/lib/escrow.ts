import { sha256 } from "@noble/hashes/sha2.js";
import bs58 from "bs58";

/*
 * The deposit escrow's terms and its on-chain account layout. Pure (no server
 * imports), so the browser, the Convex functions and the tests share one copy.
 * The program lives in anchor/programs/lendloop_escrow.
 */

/** The escrow program on devnet (anchor/Anchor.toml). */
export const ESCROW_PROGRAM_ID = "GYq3k646oa2rDHHiC6oAZvbcX5S8JwMoG2R1PS8C9q3G";
export const SOLANA_CLUSTER = "devnet";

export const LAMPORTS_PER_SOL = 1_000_000_000;
/** A listing without its own deposit asks for 0.05 SOL. */
export const DEFAULT_DEPOSIT_LAMPORTS = 50_000_000;
export const MIN_DEPOSIT_LAMPORTS = 1_000_000; // 0.001 SOL
export const MAX_DEPOSIT_LAMPORTS = 2 * LAMPORTS_PER_SOL;

const DAY_SECS = 86_400;
/** After the due time, the borrower has this long before the lender can claim. */
export const GRACE_SECS = 3 * DAY_SECS;
/** After the grace period, the lender has this long to claim; then the borrower can reclaim. */
export const RECLAIM_SECS = 14 * DAY_SECS;

/** `Loan.state` on-chain. */
export const ESCROW_STATE = { funded: 0, released: 1, claimed: 2, reclaimed: 3 } as const;
export type EscrowStateName = keyof typeof ESCROW_STATE;
export const ESCROW_STATE_NAMES: Record<number, EscrowStateName> = {
  0: "funded",
  1: "released",
  2: "claimed",
  3: "reclaimed",
};

/** 8-byte discriminator + 2 pubkeys + amount + 3 times + state + bump. */
export const LOAN_ACCOUNT_SIZE = 106;
/** memcmp offsets for getProgramAccounts filters. */
export const LENDER_OFFSET = 8;
export const BORROWER_OFFSET = 40;

const encoder = new TextEncoder();
const discriminator = (preimage: string) => sha256(encoder.encode(preimage)).slice(0, 8);

/** Anchor's discriminators: the first 8 bytes of sha256("account:Loan") and sha256("global:<ix>"). */
export const DISCRIMINATORS = {
  loanAccount: discriminator("account:Loan"),
  createAndFund: discriminator("global:create_and_fund"),
  release: discriminator("global:release"),
  claimOverdue: discriminator("global:claim_overdue"),
  reclaim: discriminator("global:reclaim"),
};

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function fromHex(hex: string): Uint8Array {
  if (!/^([0-9a-f]{2})*$/i.test(hex)) throw new Error("not hex");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** The loan account's seed: SHA-256 of the Convex loan id (32 bytes, the most one seed can hold). */
export function loanSeedHex(loanId: string): string {
  return toHex(sha256(encoder.encode(loanId)));
}

/** A loan is overdue from the day after its end date, UTC: the due time is the start of that day. */
export function dueTsFor(endDate: string): number {
  return Date.parse(`${endDate}T00:00:00Z`) / 1000 + DAY_SECS;
}

export type EscrowTerms = {
  depositLamports: number;
  dueTs: number;
  graceSecs: number;
  reclaimSecs: number;
  loanSeed: string;
};

/** The terms fixed when the lender approves. */
export function termsFor(loanId: string, endDate: string, depositLamports: number): EscrowTerms {
  return {
    depositLamports,
    dueTs: dueTsFor(endDate),
    graceSecs: GRACE_SECS,
    reclaimSecs: RECLAIM_SECS,
    loanSeed: loanSeedHex(loanId),
  };
}

export function depositOf(tool: { depositLamports?: number }): number {
  return tool.depositLamports ?? DEFAULT_DEPOSIT_LAMPORTS;
}

export function isValidDeposit(lamports: number): boolean {
  return Number.isInteger(lamports) && lamports >= MIN_DEPOSIT_LAMPORTS && lamports <= MAX_DEPOSIT_LAMPORTS;
}

/** "0.05 SOL". Trailing zeros dropped, at most 4 decimals shown. */
export function formatSol(lamports: number): string {
  const sol = lamports / LAMPORTS_PER_SOL;
  return `${Number(sol.toFixed(4)).toString()} SOL`;
}

type Times = { dueTs?: number; graceSecs?: number; reclaimSecs?: number };

/** The lender may claim strictly after this (unix seconds), or null with no terms. */
export function claimableAfter(loan: Times): number | null {
  if (loan.dueTs === undefined || loan.graceSecs === undefined) return null;
  return loan.dueTs + loan.graceSecs;
}

/** The borrower may reclaim strictly after this; the lender's claim window ends here. */
export function reclaimableAfter(loan: Times): number | null {
  const claimable = claimableAfter(loan);
  if (claimable === null || loan.reclaimSecs === undefined) return null;
  return claimable + loan.reclaimSecs;
}

/** Mirrors claim_overdue's checks: after the grace period, up to the end of the claim window. */
export function canClaimAt(loan: Times, nowSecs: number): boolean {
  const from = claimableAfter(loan);
  const until = reclaimableAfter(loan);
  return from !== null && until !== null && nowSecs > from && nowSecs <= until;
}

/** Mirrors reclaim's check. */
export function canReclaimAt(loan: Times, nowSecs: number): boolean {
  const from = reclaimableAfter(loan);
  return from !== null && nowSecs > from;
}

export type LoanAccount = {
  lender: string;
  borrower: string;
  amount: number;
  dueTs: number;
  graceSecs: number;
  reclaimSecs: number;
  state: number;
  bump: number;
};

/** Decodes a `Loan` account's data, or returns null if it isn't one. */
export function decodeLoanAccount(data: Uint8Array): LoanAccount | null {
  if (data.length !== LOAN_ACCOUNT_SIZE) return null;
  for (let i = 0; i < 8; i++) if (data[i] !== DISCRIMINATORS.loanAccount[i]) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    lender: bs58.encode(data.subarray(8, 40)),
    borrower: bs58.encode(data.subarray(40, 72)),
    amount: Number(view.getBigUint64(72, true)),
    dueTs: Number(view.getBigInt64(80, true)),
    graceSecs: Number(view.getBigInt64(88, true)),
    reclaimSecs: Number(view.getBigInt64(96, true)),
    state: data[104],
    bump: data[105],
  };
}

/** create_and_fund's instruction data: discriminator, seed, amount, due_ts, grace_secs, reclaim_secs. */
export function createAndFundData(terms: EscrowTerms): Uint8Array {
  const data = new Uint8Array(8 + 32 + 8 * 4);
  data.set(DISCRIMINATORS.createAndFund, 0);
  data.set(fromHex(terms.loanSeed), 8);
  const view = new DataView(data.buffer);
  view.setBigUint64(40, BigInt(terms.depositLamports), true);
  view.setBigInt64(48, BigInt(terms.dueTs), true);
  view.setBigInt64(56, BigInt(terms.graceSecs), true);
  view.setBigInt64(64, BigInt(terms.reclaimSecs), true);
  return data;
}

/** True when a base58 string decodes to a 32-byte public key. */
export function isPubkey(value: string): boolean {
  try {
    return bs58.decode(value).length === 32;
  } catch {
    return false;
  }
}

export function explorerTx(signature: string): string {
  return `https://explorer.solana.com/tx/${signature}?cluster=${SOLANA_CLUSTER}`;
}

export function explorerAddress(address: string): string {
  return `https://explorer.solana.com/address/${address}?cluster=${SOLANA_CLUSTER}`;
}
