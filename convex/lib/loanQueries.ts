import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { isHolding } from "./availability";

/**
 * Loans that hold a tool for their dates: funded (`approved`) and unreturned, or
 * approved and waiting for the borrower's deposit (`awaiting_deposit`).
 */
export async function holdingLoans(ctx: QueryCtx, toolId: Id<"tools">): Promise<Doc<"loans">[]> {
  const [approved, awaiting] = await Promise.all([
    ctx.db
      .query("loans")
      .withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "approved"))
      .collect(),
    ctx.db
      .query("loans")
      .withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "awaiting_deposit"))
      .collect(),
  ]);
  return [...approved, ...awaiting].filter(isHolding);
}
