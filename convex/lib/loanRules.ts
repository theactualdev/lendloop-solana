import { fail } from "./errors";
import { addDays, isValidDate, overlaps } from "./availability";

export type LoanStatus =
  | "pending"
  | "awaiting_deposit"
  | "approved"
  | "declined"
  | "cancelled"
  | "returned"
  | "expired"
  | "defaulted"
  | "reclaimed";
export type LoanAction = "approve" | "decline" | "cancel" | "withdraw" | "fund" | "return" | "claim" | "reclaim";
export type LoanActor = "lender" | "borrower" | "admin";
export type DateRange = { startDate: string; endDate: string };

export const MAX_LOAN_DAYS = 30;

/*
 * Approving a request now asks the borrower for a deposit, held in the on-chain
 * escrow. `approved` means "funded": the deposit is in escrow and the tool is out.
 *
 * `fund`, `return`, `claim` and `reclaim` follow an on-chain instruction, so only
 * the escrow verification (convex/escrow.ts) applies them, after reading the loan
 * account. A funded loan can't be cancelled or withdrawn: that would strand the
 * deposit, so the lender releases it instead.
 */
const MOVES: { from: LoanStatus; action: LoanAction; to: LoanStatus; actors: LoanActor[] }[] = [
  { from: "pending", action: "approve", to: "awaiting_deposit", actors: ["lender"] },
  { from: "pending", action: "decline", to: "declined", actors: ["lender"] },
  { from: "pending", action: "cancel", to: "cancelled", actors: ["borrower"] },
  { from: "awaiting_deposit", action: "fund", to: "approved", actors: ["borrower"] },
  { from: "awaiting_deposit", action: "cancel", to: "cancelled", actors: ["borrower"] },
  { from: "awaiting_deposit", action: "withdraw", to: "cancelled", actors: ["lender", "admin"] },
  { from: "approved", action: "return", to: "returned", actors: ["lender"] },
  { from: "approved", action: "claim", to: "defaulted", actors: ["lender"] },
  { from: "approved", action: "reclaim", to: "reclaimed", actors: ["borrower"] },
];

/** Terminal statuses have no moves. The only legal moves. Wrong actor: FORBIDDEN. Anything else: INVALID_TRANSITION. */
export function nextStatus(status: LoanStatus, action: LoanAction, actor: LoanActor): LoanStatus {
  const move = MOVES.find((m) => m.from === status && m.action === action);
  if (!move) fail("INVALID_TRANSITION");
  if (!move.actors.includes(actor)) fail("FORBIDDEN");
  return move.to;
}

/** Inclusive on both ends. Single source of truth lives in availability.overlaps. */
export function rangesOverlap(a: DateRange, b: DateRange): boolean {
  return overlaps(a, b.startDate, b.endDate);
}

export function validateRange(r: DateRange, today: string): void {
  if (!isValidDate(r.startDate) || !isValidDate(r.endDate)) fail("INVALID_RANGE");
  if (r.startDate < today || r.endDate < r.startDate) fail("INVALID_RANGE");
  // Inclusive day count must be at most MAX_LOAN_DAYS.
  if (r.endDate > addDays(r.startDate, MAX_LOAN_DAYS - 1)) fail("INVALID_RANGE");
}
