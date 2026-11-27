import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { Category } from "./constants";
import { todayUtc } from "./availability";

/** The loan's escrow, as far as Convex knows it. Every on-chain value was verified before it was recorded. */
export type EscrowView = {
  depositLamports: number | null;
  loanSeed: string | null;
  dueTs: number | null;
  graceSecs: number | null;
  reclaimSecs: number | null;
  loanPda: string | null;
  fundTx: string | null;
  releaseTx: string | null;
  claimTx: string | null;
  reclaimTx: string | null;
};

export type LoanView = {
  _id: Id<"loans">;
  tool: { name: string; category: Category; shortCode: string };
  counterpartFirstName: string;
  /** The other party's linked wallet: the escrow needs it to build transactions. */
  counterpartWallet: string | null;
  startDate: string;
  endDate: string;
  status: Doc<"loans">["status"];
  overdue: boolean;
  escrow: EscrowView;
  activity: { kind: string; at: number; detail?: string }[];
  deliveryFailed: boolean;
};

export function escrowView(loan: Doc<"loans">): EscrowView {
  return {
    depositLamports: loan.depositLamports ?? null,
    loanSeed: loan.loanSeed ?? null,
    dueTs: loan.dueTs ?? null,
    graceSecs: loan.graceSecs ?? null,
    reclaimSecs: loan.reclaimSecs ?? null,
    loanPda: loan.loanPda ?? null,
    fundTx: loan.fundTx ?? null,
    releaseTx: loan.releaseTx ?? null,
    claimTx: loan.claimTx ?? null,
    reclaimTx: loan.reclaimTx ?? null,
  };
}

/**
 * Funded and past its due time. The due time is the start of the day after the
 * end date (UTC), or the escrow's own due time, which the demo loan sets sooner.
 */
export function isOverdue(loan: Doc<"loans">, now: number = Date.now()): boolean {
  if (loan.status !== "approved") return false;
  if (loan.dueTs !== undefined) return now / 1000 >= loan.dueTs;
  return loan.endDate < todayUtc(now);
}

export function firstName(name: string | undefined): string {
  return name?.trim().split(/\s+/)[0] ?? "";
}

/**
 * Builds a LoanView field by field (never spreads a document, so no ids or emails
 * of the other party leak). perspective "borrower" shows the lender's first name
 * (the viewer is borrowing); "lender" shows the borrower's.
 */
export async function buildLoanView(
  ctx: QueryCtx,
  loan: Doc<"loans">,
  perspective: "borrower" | "lender",
): Promise<LoanView> {
  const [tool, counterpart, events, latestOutbox] = await Promise.all([
    ctx.db.get(loan.toolId),
    ctx.db.get(perspective === "borrower" ? loan.lenderId : loan.borrowerId),
    ctx.db
      .query("automationEvents")
      .withIndex("by_loan", (q) => q.eq("loanId", loan._id))
      .collect(),
    ctx.db
      .query("outbox")
      .withIndex("by_loan", (q) => q.eq("loanId", loan._id))
      .order("desc")
      .first(),
  ]);
  return {
    _id: loan._id,
    tool: {
      name: tool?.name ?? "",
      category: tool?.category ?? "other",
      shortCode: tool?.shortCode ?? "",
    },
    counterpartFirstName: firstName(counterpart?.name),
    counterpartWallet: counterpart?.walletPubkey ?? null,
    startDate: loan.startDate,
    endDate: loan.endDate,
    status: loan.status,
    overdue: isOverdue(loan),
    escrow: escrowView(loan),
    activity: [...events]
      .sort((a, b) => a.at - b.at)
      .map((e) => ({
        kind: e.kind,
        at: e.at,
        // Only the notification type (a LoanEventType literal) is safe to show;
        // reminder errors may carry addresses.
        ...(e.kind === "notification_sent" && e.detail !== undefined ? { detail: e.detail } : {}),
      })),
    deliveryFailed: latestOutbox?.status === "failed",
  };
}
