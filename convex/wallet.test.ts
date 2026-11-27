import { describe, expect, test } from "vitest";
import { ed25519 } from "@noble/curves/ed25519.js";
import bs58 from "bs58";
import { api } from "./_generated/api";
import { asUser, modules, newTest } from "./test.setup";
import { LINK_TTL_MS } from "./wallet";

/** A wallet: an Ed25519 key pair, its base58 public key, and a signer. */
function wallet() {
  const secret = ed25519.utils.randomSecretKey();
  const pub = ed25519.getPublicKey(secret);
  return {
    pubkey: bs58.encode(pub),
    sign: (message: string) => bs58.encode(ed25519.sign(new TextEncoder().encode(message), secret)),
  };
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as { data?: { code?: string } }).data?.code ?? `non-convex: ${String(e)}`;
  }
  return "no error";
}

async function setup() {
  const t = newTest(modules);
  const ann = await asUser(t, { name: "Ann", email: "ann@example.com", wallet: null });
  const ben = await asUser(t, { name: "Ben", email: "ben@example.com", wallet: null });
  return { t, ann, ben };
}

const walletOf = async (t: Awaited<ReturnType<typeof setup>>["t"], id: string) =>
  (await t.run(async (ctx) => (await ctx.db.query("users").collect()).find((u) => u._id === id)))?.walletPubkey;

describe("wallet link", () => {
  test("a signed nonce links the wallet; the nonce is then spent", async () => {
    const { t, ann } = await setup();
    const w = wallet();
    const { message } = await ann.mutation(api.wallet.startLink, {});
    expect(message).toContain("LendLoop: link this wallet");
    await ann.mutation(api.wallet.link, { pubkey: w.pubkey, signature: w.sign(message) });
    expect(await walletOf(t, ann.userId)).toBe(w.pubkey);
    expect((await ann.query(api.users.viewer, {}))?.walletPubkey).toBe(w.pubkey);
    // Replaying the same signature fails: the nonce is gone.
    expect(await code(ann.mutation(api.wallet.link, { pubkey: w.pubkey, signature: w.sign(message) }))).toBe(
      "WALLET_LINK_EXPIRED",
    );
  });

  test("a signature from another key, or of another message, is rejected and nothing is stored", async () => {
    const { t, ann } = await setup();
    const w = wallet();
    const other = wallet();
    const { message } = await ann.mutation(api.wallet.startLink, {});
    expect(await code(ann.mutation(api.wallet.link, { pubkey: w.pubkey, signature: other.sign(message) }))).toBe(
      "WALLET_SIGNATURE_INVALID",
    );
    expect(await code(ann.mutation(api.wallet.link, { pubkey: w.pubkey, signature: w.sign(`${message}x`) }))).toBe(
      "WALLET_SIGNATURE_INVALID",
    );
    expect(await code(ann.mutation(api.wallet.link, { pubkey: w.pubkey, signature: "not-base58-0OIl" }))).toBe(
      "WALLET_SIGNATURE_INVALID",
    );
    expect(await walletOf(t, ann.userId)).toBeUndefined();
  });

  test("no startLink, or an expired one → WALLET_LINK_EXPIRED", async () => {
    const { t, ann } = await setup();
    const w = wallet();
    expect(await code(ann.mutation(api.wallet.link, { pubkey: w.pubkey, signature: w.sign("anything") }))).toBe(
      "WALLET_LINK_EXPIRED",
    );
    const { message } = await ann.mutation(api.wallet.startLink, {});
    await t.run((ctx) => ctx.db.patch(ann.userId, { walletNonceExpiresAt: Date.now() - 1 }));
    expect(await code(ann.mutation(api.wallet.link, { pubkey: w.pubkey, signature: w.sign(message) }))).toBe(
      "WALLET_LINK_EXPIRED",
    );
    expect(LINK_TTL_MS).toBe(600_000);
  });

  test("a malformed public key → INVALID_INPUT", async () => {
    const { ann } = await setup();
    const { message } = await ann.mutation(api.wallet.startLink, {});
    expect(await code(ann.mutation(api.wallet.link, { pubkey: "abc", signature: wallet().sign(message) }))).toBe(
      "INVALID_INPUT",
    );
  });

  test("one wallet per account: a wallet linked to someone else → WALLET_TAKEN", async () => {
    const { t, ann, ben } = await setup();
    const w = wallet();
    const first = await ann.mutation(api.wallet.startLink, {});
    await ann.mutation(api.wallet.link, { pubkey: w.pubkey, signature: w.sign(first.message) });
    const second = await ben.mutation(api.wallet.startLink, {});
    expect(await code(ben.mutation(api.wallet.link, { pubkey: w.pubkey, signature: w.sign(second.message) }))).toBe(
      "WALLET_TAKEN",
    );
    expect(await walletOf(t, ben.userId)).toBeUndefined();
  });

  test("switching wallets works, but not while a loan waits for or holds a deposit → WALLET_LOCKED", async () => {
    const { t, ann, ben } = await setup();
    const w1 = wallet();
    const w2 = wallet();
    let { message } = await ann.mutation(api.wallet.startLink, {});
    await ann.mutation(api.wallet.link, { pubkey: w1.pubkey, signature: w1.sign(message) });
    ({ message } = await ann.mutation(api.wallet.startLink, {}));
    await ann.mutation(api.wallet.link, { pubkey: w2.pubkey, signature: w2.sign(message) });
    expect(await walletOf(t, ann.userId)).toBe(w2.pubkey);

    const toolId = await t.run((ctx) =>
      ctx.db.insert("tools", {
        ownerId: ben.userId,
        name: "Drill",
        category: "power_tools",
        condition: "good",
        description: "",
        shortCode: "PWR 001",
        status: "active",
      }),
    );
    await t.run((ctx) =>
      ctx.db.insert("loans", {
        toolId,
        lenderId: ben.userId,
        borrowerId: ann.userId,
        startDate: "2030-01-01",
        endDate: "2030-01-02",
        status: "approved",
      }),
    );
    ({ message } = await ann.mutation(api.wallet.startLink, {}));
    expect(await code(ann.mutation(api.wallet.link, { pubkey: w1.pubkey, signature: w1.sign(message) }))).toBe(
      "WALLET_LOCKED",
    );
    expect(await walletOf(t, ann.userId)).toBe(w2.pubkey);
  });

  test("listing a tool needs a linked wallet → WALLET_REQUIRED", async () => {
    const { ann } = await setup();
    expect(
      await code(
        ann.mutation(api.tools.create, { name: "Saw", category: "power_tools", condition: "good", description: "" }),
      ),
    ).toBe("WALLET_REQUIRED");
  });
});
