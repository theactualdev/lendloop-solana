import { describe, expect, test } from "vitest";
import { internal } from "./_generated/api";
import { asUser, modules, newTest } from "./test.setup";
import { RECLAIM_SECS, loanSeedHex } from "./lib/escrow";
import { todayUtc } from "./lib/availability";

async function setup() {
  const t = newTest(modules);
  const ade = await asUser(t, { name: "Ade Lender", email: "ade@example.com" });
  const bisi = await asUser(t, { name: "Bisi Borrower", email: "bisi@example.com" });
  await t.run((ctx) =>
    ctx.db.insert("tools", {
      ownerId: ade.userId,
      name: "Drill",
      category: "power_tools",
      condition: "good",
      description: "",
      shortCode: "PWR 001",
      status: "active",
      depositLamports: 20_000_000,
    }),
  );
  return { t, ade, bisi };
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as { data?: { code?: string } }).data?.code ?? `non-convex: ${String(e)}`;
  }
  return "no error";
}

describe("demo:shortLoan", () => {
  test("an approval for today, due minutes from now with a short grace, ready to fund", async () => {
    const { t, bisi } = await setup();
    const before = Math.floor(Date.now() / 1000);
    const res = await t.mutation(internal.demo.shortLoan, { toolShortCode: "PWR 001", borrowerEmail: "bisi@example.com" });
    const loan = await t.run((ctx) => ctx.db.get(res.loanId));
    expect(loan).toMatchObject({
      status: "awaiting_deposit",
      borrowerId: bisi.userId,
      startDate: todayUtc(),
      endDate: todayUtc(),
      depositLamports: 20_000_000,
      graceSecs: 60,
      reclaimSecs: RECLAIM_SECS,
      loanSeed: loanSeedHex(res.loanId),
    });
    expect(loan!.dueTs! - before).toBeGreaterThanOrEqual(180);
    expect(loan!.dueTs! - before).toBeLessThan(185);
    expect(res.claimableAfter).toBe(loan!.dueTs! + 60);
  });

  test("custom timing, and the checks: wallets, own tool, clashes, bad input", async () => {
    const { t, ade, bisi } = await setup();
    const run = (args: Record<string, unknown>) =>
      t.mutation(internal.demo.shortLoan, { toolShortCode: "PWR 001", borrowerEmail: "bisi@example.com", ...args });
    expect(await code(run({ dueInSecs: 10 }))).toBe("INVALID_INPUT");
    expect(await code(run({ borrowerEmail: "ade@example.com" }))).toBe("OWN_TOOL");
    expect(await code(run({ borrowerEmail: "nobody@example.com" }))).toBe("NOT_FOUND");
    expect(await code(run({ toolShortCode: "XXX 999" }))).toBe("NOT_FOUND");
    await t.run((ctx) => ctx.db.patch(bisi.userId, { walletPubkey: undefined }));
    expect(await code(run({}))).toBe("WALLET_REQUIRED");
    await t.run((ctx) => ctx.db.patch(bisi.userId, { walletPubkey: "GYq3k646oa2rDHHiC6oAZvbcX5S8JwMoG2R1PS8C9q3G" }));
    const { loanId } = await run({ dueInSecs: 90, graceSecs: 0 });
    expect((await t.run((ctx) => ctx.db.get(loanId)))?.graceSecs).toBe(0);
    // Today is now held by that approval.
    expect(await code(run({}))).toBe("TOOL_UNAVAILABLE");
    void ade;
  });
});
