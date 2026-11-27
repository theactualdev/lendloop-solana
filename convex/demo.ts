import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation } from "./_generated/server";
import { todayUtc } from "./lib/availability";
import { fail } from "./lib/errors";
import { RECLAIM_SECS, depositOf, loanSeedHex } from "./lib/escrow";
import { holdingLoans } from "./lib/loanQueries";
import { rangesOverlap } from "./lib/loanRules";

/*
 * Devnet demo only. The program refuses due times in the past, so no loan can
 * be seeded already overdue. This makes the overdue path demoable live: an
 * approval for today whose escrow is due a couple of minutes from now, with a
 * one-minute grace period. The borrower funds it from the loan page at the
 * start of the demo; a few minutes later the lender can claim it.
 *
 *   npx convex run demo:shortLoan '{"toolShortCode":"PWR 001","borrowerEmail":"bisi@example.com"}'
 *
 * Internal: only someone with the deployment's CLI access can run it.
 */
export const shortLoan = internalMutation({
  args: {
    toolShortCode: v.string(),
    borrowerEmail: v.string(),
    /** Seconds from now until the escrow's due time. The borrower must fund before then. */
    dueInSecs: v.optional(v.number()),
    graceSecs: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<{ loanId: Id<"loans">; dueTs: number; claimableAfter: number }> => {
    const tool = await ctx.db
      .query("tools")
      .withIndex("by_shortCode", (q) => q.eq("shortCode", args.toolShortCode))
      .unique();
    if (!tool || tool.status !== "active") fail("NOT_FOUND", "no active tool with that code");
    const borrower = await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", args.borrowerEmail))
      .unique();
    if (!borrower) fail("NOT_FOUND", "no member with that email");
    if (borrower._id === tool.ownerId) fail("OWN_TOOL");
    const lender = await ctx.db.get(tool.ownerId);
    if (!lender?.walletPubkey || !borrower.walletPubkey) fail("WALLET_REQUIRED");

    const dueInSecs = args.dueInSecs ?? 180;
    const graceSecs = args.graceSecs ?? 60;
    if (!Number.isInteger(dueInSecs) || dueInSecs < 30 || !Number.isInteger(graceSecs) || graceSecs < 0) {
      fail("INVALID_INPUT", "dueInSecs must be a whole number from 30, graceSecs from 0");
    }

    const today = todayUtc();
    const range = { startDate: today, endDate: today };
    if ((await holdingLoans(ctx, tool._id)).some((l) => rangesOverlap(l, range))) fail("TOOL_UNAVAILABLE");

    const now = Date.now();
    const dueTs = Math.floor(now / 1000) + dueInSecs;
    const loanId = await ctx.db.insert("loans", {
      toolId: tool._id,
      lenderId: tool.ownerId,
      borrowerId: borrower._id,
      startDate: today,
      endDate: today,
      status: "awaiting_deposit",
      decidedAt: now,
      depositLamports: depositOf(tool),
      dueTs,
      graceSecs,
      reclaimSecs: RECLAIM_SECS,
      loanSeed: "",
    });
    // The seed is the loan id's hash, so it's set once the id exists.
    await ctx.db.patch(loanId, { loanSeed: loanSeedHex(loanId) });
    return { loanId, dueTs, claimableAfter: dueTs + graceSecs };
  },
});
