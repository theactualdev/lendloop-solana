import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { loanEventType, notificationPayload } from "./automation/payload";

// Literal unions are spelled out so Convex infers precise types. They mirror
// CATEGORIES / CONDITIONS in lib/constants.ts.
const category = v.union(
  v.literal("power_tools"),
  v.literal("hand_tools"),
  v.literal("garden"),
  v.literal("kitchen"),
  v.literal("camping"),
  v.literal("cleaning"),
  v.literal("other"),
);
const condition = v.union(
  v.literal("like_new"),
  v.literal("good"),
  v.literal("fair"),
  v.literal("worn"),
);

export default defineSchema({
  users: defineTable({
    tokenIdentifier: v.string(),
    name: v.string(),
    email: v.string(),
    role: v.union(v.literal("admin"), v.literal("user")),
    trustedLender: v.boolean(),
    // The Solana wallet this member proved they control (base58). One wallet per
    // account, needed to list a tool or ask to borrow one.
    walletPubkey: v.optional(v.string()),
    // The one-time nonce of a wallet link in progress, and when it stops working.
    walletNonce: v.optional(v.string()),
    walletNonceExpiresAt: v.optional(v.number()),
  })
    .index("by_token", ["tokenIdentifier"])
    .index("by_email", ["email"])
    .index("by_wallet", ["walletPubkey"]),

  tools: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    category,
    condition,
    description: v.string(),
    shortCode: v.string(),
    status: v.union(v.literal("active"), v.literal("removed")),
    removedAt: v.optional(v.number()),
    removedBy: v.optional(v.id("users")),
    removedReason: v.optional(v.string()),
    // The deposit a borrower locks in escrow, in lamports. Missing means
    // DEFAULT_DEPOSIT_LAMPORTS (convex/lib/escrow.ts).
    depositLamports: v.optional(v.number()),
  })
    .index("by_owner", ["ownerId"])
    .index("by_status_category", ["status", "category"])
    .index("by_shortCode", ["shortCode"]),

  loans: defineTable({
    toolId: v.id("tools"),
    lenderId: v.id("users"),
    borrowerId: v.id("users"),
    startDate: v.string(),
    endDate: v.string(),
    status: v.union(
      v.literal("pending"),
      // Approved by the lender; the borrower has not funded the escrow yet.
      v.literal("awaiting_deposit"),
      // Funded: the deposit is in escrow and the tool is out.
      v.literal("approved"),
      v.literal("declined"),
      v.literal("cancelled"),
      v.literal("returned"),
      v.literal("expired"),
      // The lender claimed the deposit after the grace period.
      v.literal("defaulted"),
      // The borrower took the deposit back after the lender's claim window.
      v.literal("reclaimed"),
    ),
    decidedAt: v.optional(v.number()),
    returnedAt: v.optional(v.number()),
    // Escrow terms, fixed when the lender approves (convex/lib/escrow.ts).
    depositLamports: v.optional(v.number()),
    /** Hex SHA-256 of the loan id: the loan account's PDA seed. */
    loanSeed: v.optional(v.string()),
    dueTs: v.optional(v.number()),
    graceSecs: v.optional(v.number()),
    reclaimSecs: v.optional(v.number()),
    // Recorded only after the escrow verification reads them on-chain.
    loanPda: v.optional(v.string()),
    fundTx: v.optional(v.string()),
    releaseTx: v.optional(v.string()),
    claimTx: v.optional(v.string()),
    reclaimTx: v.optional(v.string()),
    fundedAt: v.optional(v.number()),
  })
    .index("by_tool_status", ["toolId", "status"])
    .index("by_borrower", ["borrowerId"])
    .index("by_lender", ["lenderId"])
    .index("by_status_end", ["status", "endDate"])
    .index("by_status_start", ["status", "startDate"]),

  outbox: defineTable({
    eventId: v.string(),
    loanId: v.id("loans"),
    type: loanEventType,
    payload: notificationPayload,
    status: v.union(v.literal("pending"), v.literal("delivered"), v.literal("failed")),
    attempts: v.number(),
    lastError: v.optional(v.string()),
    // When the row was last (re)queued: set on enqueue and by admin.retryDelivery.
    // Rows written before this field existed fall back to _creationTime.
    queuedAt: v.optional(v.number()),
    // Set by the retention job when it blanks the recipient's email and first name.
    redactedAt: v.optional(v.number()),
  })
    .index("by_event", ["eventId"])
    .index("by_status", ["status"])
    // Unredacted rows have no redactedAt, so they sort first: the job finds them directly.
    .index("by_status_redacted", ["status", "redactedAt"])
    .index("by_loan", ["loanId"]),

  automationEvents: defineTable({
    loanId: v.id("loans"),
    kind: v.union(
      v.literal("notification_sent"),
      v.literal("reminder_sent"),
      v.literal("reminder_failed"),
      // The lender was told the deposit is claimable (once per loan).
      v.literal("claimable_sent"),
    ),
    idempotencyKey: v.string(),
    at: v.number(),
    detail: v.optional(v.string()),
  })
    .index("by_key", ["idempotencyKey"])
    .index("by_loan", ["loanId"]),

  automationFailures: defineTable({
    workflow: v.string(),
    executionId: v.string(),
    node: v.optional(v.string()),
    message: v.string(),
    at: v.number(),
  }).index("by_execution", ["executionId"]),
});
