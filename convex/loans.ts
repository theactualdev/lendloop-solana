import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { memberMutation, memberQuery } from "./lib/auth";
import type { QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { fail } from "./lib/errors";
import { enforceRateLimit } from "./lib/rateLimits";
import { todayUtc } from "./lib/availability";
import { holdingLoans } from "./lib/loanQueries";
import {
  nextStatus,
  rangesOverlap,
  validateRange,
  type LoanActor,
} from "./lib/loanRules";
import { buildLoanView, firstName, type LoanView } from "./lib/loanView";
import { depositOf, termsFor } from "./lib/escrow";
import { enqueueLoanEvent } from "./automation/outbox";

export type IncomingLoanView = LoanView & {
  clash: { borrowerFirstName: string; until: string } | null;
};

// ---- helpers --------------------------------------------------------------

/** The borrower's pending, or approved and unreturned, loans on one tool. */
async function openLoansOf(
  ctx: QueryCtx,
  toolId: Id<"tools">,
  borrowerId: Id<"users">,
): Promise<Doc<"loans">[]> {
  const [pending, holding] = await Promise.all([
    ctx.db
      .query("loans")
      .withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "pending"))
      .collect(),
    holdingLoans(ctx, toolId),
  ]);
  return [...pending, ...holding].filter((l) => l.borrowerId === borrowerId);
}

function actorFor(viewer: Doc<"users">, loan: Doc<"loans">): LoanActor {
  if (loan.lenderId === viewer._id) return "lender";
  if (loan.borrowerId === viewer._id) return "borrower";
  if (viewer.role === "admin") return "admin";
  return fail("FORBIDDEN");
}

async function loadLoan(ctx: QueryCtx, loanId: Id<"loans">): Promise<Doc<"loans">> {
  const loan = await ctx.db.get(loanId);
  if (!loan) fail("NOT_FOUND");
  return loan;
}

// ---- mutations ------------------------------------------------------------

export const request = memberMutation({
  args: { toolId: v.id("tools"), startDate: v.string(), endDate: v.string() },
  handler: async (ctx, args): Promise<Id<"loans">> => {
    // The borrower funds the escrow from this wallet when the lender approves.
    if (!ctx.viewer.walletPubkey) fail("WALLET_REQUIRED");
    const tool = await ctx.db.get(args.toolId);
    if (!tool || tool.status === "removed") fail("NOT_FOUND");
    if (tool.ownerId === ctx.viewer._id) fail("OWN_TOOL");
    const range = { startDate: args.startDate, endDate: args.endDate };
    validateRange(range, todayUtc());
    // One open ask per borrower, tool and day: a repeat would only email the lender twice.
    if ((await openLoansOf(ctx, tool._id, ctx.viewer._id)).some((l) => rangesOverlap(l, range))) {
      fail("ALREADY_REQUESTED");
    }
    await enforceRateLimit(ctx, "loans.request", ctx.viewer._id);
    const loanId = await ctx.db.insert("loans", {
      toolId: tool._id,
      lenderId: tool.ownerId,
      borrowerId: ctx.viewer._id,
      startDate: args.startDate,
      endDate: args.endDate,
      status: "pending",
    });
    await enqueueLoanEvent(ctx, loanId, "request_created");
    return loanId;
  },
});

export const approve = memberMutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const loan = await loadLoan(ctx, loanId);
    const status = nextStatus(loan.status, "approve", actorFor(ctx.viewer, loan));
    // Approving dates that are over would make the loan overdue at once and email
    // the borrower reminders for a loan that never happened. Decline still works.
    if (loan.endDate < todayUtc()) fail("REQUEST_EXPIRED");
    const holding = await holdingLoans(ctx, loan.toolId);
    if (holding.some((o) => o._id !== loan._id && rangesOverlap(o, loan))) {
      fail("TOOL_UNAVAILABLE");
    }
    // Both wallets go into the escrow: the borrower funds it, the lender releases or claims.
    const [tool, borrower] = await Promise.all([ctx.db.get(loan.toolId), ctx.db.get(loan.borrowerId)]);
    if (!tool || !borrower) fail("NOT_FOUND");
    if (!ctx.viewer.walletPubkey || !borrower.walletPubkey) fail("WALLET_REQUIRED");
    // The deposit and times are fixed now, so the borrower funds exactly what was approved.
    const terms = termsFor(loanId, loan.endDate, depositOf(tool));
    await ctx.db.patch(loanId, { status, decidedAt: Date.now(), ...terms });
    await enqueueLoanEvent(ctx, loanId, "request_approved");
  },
});

export const decline = memberMutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const loan = await loadLoan(ctx, loanId);
    const status = nextStatus(loan.status, "decline", actorFor(ctx.viewer, loan));
    await ctx.db.patch(loanId, { status, decidedAt: Date.now() });
    await enqueueLoanEvent(ctx, loanId, "request_declined");
  },
});

export const cancel = memberMutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const loan = await loadLoan(ctx, loanId);
    // Pending or waiting for the deposit. A funded loan can't be cancelled: its
    // deposit would be stranded, so the lender releases it instead.
    const status = nextStatus(loan.status, "cancel", actorFor(ctx.viewer, loan));
    await ctx.db.patch(loanId, { status, decidedAt: Date.now() });
    await enqueueLoanEvent(ctx, loanId, "request_cancelled");
  },
});

export const withdrawApproval = memberMutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const loan = await loadLoan(ctx, loanId);
    // Only before the deposit is in escrow (awaiting_deposit).
    const status = nextStatus(loan.status, "withdraw", actorFor(ctx.viewer, loan));
    await ctx.db.patch(loanId, { status, decidedAt: Date.now() });
    await enqueueLoanEvent(ctx, loanId, "approval_withdrawn");
  },
});

/** Requests expired per run. A full batch schedules another run straight away. */
export const EXPIRE_BATCH = 100;

/**
 * Ruling R34-2: a pending request whose end date has passed can never be approved
 * (REQUEST_EXPIRED), so the nightly cron closes it as `expired`. No email, no
 * outbox row: nobody needs telling that a question went unanswered.
 *
 * An approval whose deposit was not funded by its start date expires the same
 * way, which frees its dates. Nothing is in escrow, so nothing is stranded.
 */
export const expireStale = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ expired: number }> => {
    const today = todayUtc();
    const stalePending = await ctx.db
      .query("loans")
      .withIndex("by_status_end", (q) => q.eq("status", "pending").lt("endDate", today))
      .take(EXPIRE_BATCH);
    const staleUnfunded = await ctx.db
      .query("loans")
      .withIndex("by_status_start", (q) => q.eq("status", "awaiting_deposit").lt("startDate", today))
      .take(EXPIRE_BATCH - stalePending.length);
    const stale = [...stalePending, ...staleUnfunded];
    const decidedAt = Date.now();
    for (const loan of stale) await ctx.db.patch(loan._id, { status: "expired", decidedAt });
    if (stale.length === EXPIRE_BATCH) await ctx.scheduler.runAfter(0, internal.loans.expireStale, {});
    return { expired: stale.length };
  },
});

// ---- queries --------------------------------------------------------------

export const myRequests = memberQuery({
  args: {},
  handler: async (ctx): Promise<LoanView[]> => {
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_borrower", (q) => q.eq("borrowerId", ctx.viewer._id))
      .order("desc")
      .collect();
    return Promise.all(loans.map((l) => buildLoanView(ctx, l, "borrower")));
  },
});

export const incoming = memberQuery({
  args: {},
  handler: async (ctx): Promise<IncomingLoanView[]> => {
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_lender", (q) => q.eq("lenderId", ctx.viewer._id))
      .order("desc")
      .collect();
    const holdingByTool = new Map<Id<"tools">, Doc<"loans">[]>();
    for (const toolId of new Set(loans.map((l) => l.toolId))) {
      holdingByTool.set(toolId, await holdingLoans(ctx, toolId));
    }
    return Promise.all(
      loans.map(async (loan): Promise<IncomingLoanView> => {
        const view = await buildLoanView(ctx, loan, "lender");
        let clash: IncomingLoanView["clash"] = null;
        if (loan.status === "pending") {
          const hit = (holdingByTool.get(loan.toolId) ?? [])
            .filter((o) => rangesOverlap(o, loan))
            .sort((a, b) => b.endDate.localeCompare(a.endDate))[0];
          if (hit) {
            const borrower = await ctx.db.get(hit.borrowerId);
            clash = { borrowerFirstName: firstName(borrower?.name), until: hit.endDate };
          }
        }
        return { ...view, clash };
      }),
    );
  },
});

export type LoanDetail = LoanView & {
  viewerRole: LoanActor;
  lender: { firstName: string; wallet: string | null };
  borrower: { firstName: string; wallet: string | null };
};

/** One loan for its page: the lender, the borrower or an admin. */
export const detail = memberQuery({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }): Promise<LoanDetail | null> => {
    const loan = await ctx.db.get(loanId);
    if (!loan) return null;
    const viewerRole = actorFor(ctx.viewer, loan);
    const [view, lender, borrower] = await Promise.all([
      buildLoanView(ctx, loan, viewerRole === "lender" ? "lender" : "borrower"),
      ctx.db.get(loan.lenderId),
      ctx.db.get(loan.borrowerId),
    ]);
    return {
      ...view,
      viewerRole,
      lender: { firstName: firstName(lender?.name), wallet: lender?.walletPubkey ?? null },
      borrower: { firstName: firstName(borrower?.name), wallet: borrower?.walletPubkey ?? null },
    };
  },
});
