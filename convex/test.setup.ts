/// <reference types="vite/client" />
// Test helpers shared by every Convex test. The double dot in the name keeps the
// Convex bundler from treating this file as a function entry point.
import { convexTest, type TestConvex } from "convex-test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import bs58 from "bs58";
import { sha256 } from "@noble/hashes/sha2.js";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

/** A stable, unique 32-byte "wallet" per test email, so members can list and borrow by default. */
export function testWallet(email: string): string {
  return bs58.encode(sha256(new TextEncoder().encode(email)));
}

// The docs pattern "./**/!(*.*.*)*.*s" matches nothing under this Vite version, so
// use an include plus a negated pattern: every single-dot .js/.ts file, no
// *.test.ts, *.setup.ts or .d.ts.
export const modules = import.meta.glob(["./**/*.*s", "!./**/*.*.*s"]);

/**
 * convexTest with the rate-limiter component registered, as its README describes.
 * Every Convex test builds its instance here, so a function that spends a limit
 * works under test exactly as it does deployed.
 */
export function newTest(mods: Record<string, () => Promise<unknown>> = modules) {
  const t = convexTest(schema, mods as typeof modules);
  rateLimiterTest.register(t);
  return t;
}

export async function asUser(
  t: TestConvex<typeof schema>,
  {
    name,
    email,
    role = "user",
    wallet,
  }: {
    name: string;
    email: string;
    role?: "admin" | "user";
    /** Defaults to testWallet(email); null for a member with no linked wallet. */
    wallet?: string | null;
  },
) {
  const walletPubkey = wallet === undefined ? testWallet(email) : wallet;
  const tokenIdentifier = `https://test.issuer|${email}`;
  const userId: Id<"users"> = await t.run((ctx) =>
    ctx.db.insert("users", {
      tokenIdentifier,
      name,
      email,
      role,
      trustedLender: false,
      ...(walletPubkey ? { walletPubkey } : {}),
    }),
  );
  const client = t.withIdentity({ tokenIdentifier, name, email, subject: email });
  return Object.assign(client, { userId });
}
