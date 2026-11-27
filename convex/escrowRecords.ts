import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { nextStatus, type LoanStatus } from "./lib/loanRules";
import { enqueueLoanEvent } from "./automation/outbox";

/*
 * The database half of the escrow verification. convex/escrow.ts reads the loan
 * account on Solana; these internal functions load what it compares against and
 * record what it found. Nothing here is callable from the browser.
 */

export type LoanForVerify = {
  loanId: Doc<"loans">["_id"];
  status: LoanStatus;
  loanSeed: string;
  depositLamports: number;
  dueTs: number;
  graceSecs: number;
  reclaimSecs: number;
  lenderWallet: string;
  borrowerWallet: string;
};

/**
 * The loan's approved terms and both wallets, if `tokenIdentifier` belongs to
 * its lender, its borrower or an admin. Null otherwise, or before approval.
 */
export const loanForVerify = internalQuery({
  args: { loanId: v.id("loans"), tokenIdentifier: v.string() },
  handler: async (ctx, { loanId, tokenIdentifier }): Promise<LoanForVerify | null> => {
    const viewer = await ctx.db
      .query("users")
      .withIndex("by_token", (q) => q.eq("tokenIdentifier", tokenIdentifier))
      .unique();
    const loan = await ctx.db.get(loanId);
    if (!viewer || !loan) return null;
    const party = loan.lenderId === viewer._id || loan.borrowerId === viewer._id || viewer.role === "admin";
    if (!party) return null;
    const [lender, borrower] = await Promise.all([ctx.db.get(loan.lenderId), ctx.db.get(loan.borrowerId)]);
    if (
      loan.loanSeed === undefined ||
      loan.depositLamports === undefined ||
      loan.dueTs === undefined ||
      loan.graceSecs === undefined ||
      loan.reclaimSecs === undefined ||
      !lender?.walletPubkey ||
      !borrower?.walletPubkey
    ) {
      return null;
    }
    return {
      loanId: loan._id,
      status: loan.status,
      loanSeed: loan.loanSeed,
      depositLamports: loan.depositLamports,
      dueTs: loan.dueTs,
      graceSecs: loan.graceSecs,
      reclaimSecs: loan.reclaimSecs,
      lenderWallet: lender.walletPubkey,
      borrowerWallet: borrower.walletPubkey,
    };
  },
});

const chainState = v.union(v.literal("funded"), v.literal("released"), v.literal("claimed"), v.literal("reclaimed"));

/**
 * Records a verified on-chain state. Idempotent: running it again with the same
 * state changes nothing, except filling in a transaction it didn't have.
 *
 * - funded: awaiting_deposit → approved.
 * - released: → returned (and the loan_returned email), claimed: → defaulted,
 *   reclaimed: → reclaimed. A loan still awaiting_deposit is funded first, in case
 *   the funding was never verified.
 * - A loan cancelled or expired in Convex while its escrow was funded keeps its
 *   status; the account and transactions are recorded so the lender can release it.
 */
export const applyChainState = internalMutation({
  args: {
    loanId: v.id("loans"),
    state: chainState,
    loanPda: v.string(),
    /** A transaction that was checked to be this state's instruction on this loan account. */
    tx: v.optional(v.string()),
  },
  handler: async (ctx, { loanId, state, loanPda, tx }): Promise<{ status: LoanStatus }> => {
    const loan = await ctx.db.get(loanId);
    if (!loan) throw new Error("loan not found");
    const patch: Partial<Doc<"loans">> = {};
    if (loan.loanPda === undefined) patch.loanPda = loanPda;
    const txField = { funded: "fundTx", released: "releaseTx", claimed: "claimTx", reclaimed: "reclaimTx" } as const;
    if (tx !== undefined && loan[txField[state]] === undefined) patch[txField[state]] = tx;

    let status = loan.status;
    if (status === "awaiting_deposit") {
      status = nextStatus(status, "fund", "borrower");
      patch.fundedAt = Date.now();
    }
    if (status === "approved") {
      if (state === "released") status = nextStatus(status, "return", "lender");
      if (state === "claimed") status = nextStatus(status, "claim", "lender");
      if (state === "reclaimed") status = nextStatus(status, "reclaim", "borrower");
    }
    if (status !== loan.status) patch.status = status;
    if (status === "returned" && loan.status !== "returned") patch.returnedAt = Date.now();
    if (Object.keys(patch).length > 0) await ctx.db.patch(loanId, patch);
    if (status === "returned" && loan.status !== "returned") {
      await enqueueLoanEvent(ctx, loanId, "loan_returned");
    }
    return { status };
  },
});
