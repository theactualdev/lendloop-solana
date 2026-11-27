import { v } from "convex/values";
import { ed25519 } from "@noble/curves/ed25519.js";
import bs58 from "bs58";
import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { memberMutation } from "./lib/auth";
import { fail } from "./lib/errors";
import { isPubkey } from "./lib/escrow";
import { enforceRateLimit } from "./lib/rateLimits";

/*
 * Linking a Solana wallet to a member. The member asks for a one-time message
 * (startLink), signs it in their wallet, and link() checks the Ed25519
 * signature against the claimed public key before storing it. Nobody can claim
 * a wallet they don't control, and one wallet belongs to one account.
 */

/** How long a link message can be signed. */
export const LINK_TTL_MS = 10 * 60_000;

export function linkMessage(nonce: string, expiresAt: number): string {
  return [
    "LendLoop: link this wallet to my LendLoop account.",
    "",
    "Signing this proves you control the wallet. It costs nothing and sends no transaction.",
    "",
    `Nonce: ${nonce}`,
    `Expires: ${new Date(expiresAt).toISOString()}`,
  ].join("\n");
}

/** True when the member has a loan waiting for, or holding, a deposit. */
async function hasOpenEscrow(ctx: QueryCtx, user: Doc<"users">): Promise<boolean> {
  const open = (l: Doc<"loans">) => l.status === "awaiting_deposit" || l.status === "approved";
  const [borrowed, lent] = await Promise.all([
    ctx.db.query("loans").withIndex("by_borrower", (q) => q.eq("borrowerId", user._id)).collect(),
    ctx.db.query("loans").withIndex("by_lender", (q) => q.eq("lenderId", user._id)).collect(),
  ]);
  return borrowed.some(open) || lent.some(open);
}

export const startLink = memberMutation({
  args: {},
  handler: async (ctx): Promise<{ message: string }> => {
    await enforceRateLimit(ctx, "wallet.link", ctx.viewer._id);
    const nonce = crypto.randomUUID();
    const expiresAt = Date.now() + LINK_TTL_MS;
    await ctx.db.patch(ctx.viewer._id, { walletNonce: nonce, walletNonceExpiresAt: expiresAt });
    return { message: linkMessage(nonce, expiresAt) };
  },
});

export const link = memberMutation({
  args: {
    /** base58 public key */
    pubkey: v.string(),
    /** base58 Ed25519 signature of the startLink message */
    signature: v.string(),
  },
  handler: async (ctx, args) => {
    const viewer = ctx.viewer;
    if (!viewer.walletNonce || !viewer.walletNonceExpiresAt || viewer.walletNonceExpiresAt < Date.now()) {
      fail("WALLET_LINK_EXPIRED");
    }
    if (!isPubkey(args.pubkey)) fail("INVALID_INPUT", "not a public key");
    let signature: Uint8Array;
    try {
      signature = bs58.decode(args.signature);
    } catch {
      fail("WALLET_SIGNATURE_INVALID");
    }
    if (signature.length !== 64) fail("WALLET_SIGNATURE_INVALID");

    const message = new TextEncoder().encode(linkMessage(viewer.walletNonce, viewer.walletNonceExpiresAt));
    let valid = false;
    try {
      valid = ed25519.verify(signature, message, bs58.decode(args.pubkey));
    } catch {
      valid = false;
    }
    if (!valid) fail("WALLET_SIGNATURE_INVALID");
    // A used nonce can't be replayed. (A failed attempt throws, which rolls back
    // every write, so a wrong signature leaves the nonce to expire on its own.)
    await ctx.db.patch(viewer._id, { walletNonce: undefined, walletNonceExpiresAt: undefined });

    if (viewer.walletPubkey === args.pubkey) return;
    const owner = await ctx.db
      .query("users")
      .withIndex("by_wallet", (q) => q.eq("walletPubkey", args.pubkey))
      .first();
    if (owner && owner._id !== viewer._id) fail("WALLET_TAKEN");
    // The escrow records the wallets that funded it; changing wallet mid-loan would
    // leave the lender unable to sign the release.
    if (viewer.walletPubkey && (await hasOpenEscrow(ctx, viewer))) fail("WALLET_LOCKED");
    await ctx.db.patch(viewer._id, { walletPubkey: args.pubkey });
  },
});
