"use client";

import { useEffect, useState } from "react";
import { useQuery } from "convex/react";
import { useConnection } from "@solana/wallet-adapter-react";
import { api } from "@/convex/_generated/api";
import { readReputation, type Reputation, type Tally } from "@/lib/solana/reputation";
import { explorerAddress } from "@/convex/lib/escrow";
import { cn } from "@/lib/utils";

/*
 * A wallet's borrowing and lending record. Read from the chain first (every loan
 * account stays open, so the outcomes are public); if devnet's RPC won't answer,
 * the same counts come from LendLoop's records of verified outcomes.
 */

const MONO_LABEL = "font-mono text-[11px] font-semibold tracking-[0.12em] text-ink-muted uppercase";

type Source = "chain" | "convex";

/** `refreshKey`: re-read when it changes, e.g. a loan's status after a release or claim. */
export function useReputation(
  wallet: string | null,
  refreshKey?: string,
): { reputation: Reputation | null; source: Source | null } {
  const { connection } = useConnection();
  const [chain, setChain] = useState<{ wallet: string; value: Reputation | null; failed: boolean } | null>(null);
  const fallback = useQuery(api.users.reputation, wallet && chain?.failed ? { wallet } : "skip");

  useEffect(() => {
    if (!wallet) return;
    let live = true;
    readReputation(connection, wallet).then(
      (value) => live && setChain({ wallet, value, failed: false }),
      () => live && setChain({ wallet, value: null, failed: true }),
    );
    return () => {
      live = false;
    };
  }, [connection, wallet, refreshKey]);

  if (!wallet || chain?.wallet !== wallet) return { reputation: null, source: null };
  if (chain.value) return { reputation: chain.value, source: "chain" };
  return { reputation: fallback ?? null, source: fallback ? "convex" : null };
}

function Counts({ tally, role }: { tally: Tally; role: "borrower" | "lender" }) {
  const done = tally.returned + tally.defaulted + tally.reclaimed;
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-[15px] sm:grid-cols-4">
      <div>
        <dt className="text-sm text-ink-muted">{role === "borrower" ? "Returned" : "Got back"}</dt>
        <dd className="font-heading text-2xl font-extrabold">{tally.returned}</dd>
      </div>
      <div>
        <dt className="text-sm text-ink-muted">{role === "borrower" ? "Defaulted" : "Claimed"}</dt>
        <dd className={cn("font-heading text-2xl font-extrabold", tally.defaulted > 0 && "text-alert-ink")}>
          {tally.defaulted}
        </dd>
      </div>
      <div>
        <dt className="text-sm text-ink-muted">Reclaimed</dt>
        <dd className="font-heading text-2xl font-extrabold">{tally.reclaimed}</dd>
      </div>
      <div>
        <dt className="text-sm text-ink-muted">Out now</dt>
        <dd className="font-heading text-2xl font-extrabold">{tally.active}</dd>
      </div>
      {done === 0 && tally.active === 0 ? (
        <p className="col-span-full mt-1 text-sm text-ink-muted">No escrowed loans yet.</p>
      ) : null}
    </dl>
  );
}

export function ReputationPanel({
  wallet,
  emptyText,
  refreshKey,
}: {
  wallet: string | null;
  emptyText: string;
  refreshKey?: string;
}) {
  const { reputation, source } = useReputation(wallet, refreshKey);
  if (!wallet) return <p className="text-sm text-ink-muted">{emptyText}</p>;
  if (!reputation) return <p className="text-sm text-ink-muted">Reading the record from Solana…</p>;
  return (
    <div className="flex flex-col gap-5">
      <section aria-label="As a borrower" className="flex flex-col gap-2">
        <h3 className={MONO_LABEL}>As a borrower</h3>
        <Counts tally={reputation.asBorrower} role="borrower" />
      </section>
      <section aria-label="As a lender" className="flex flex-col gap-2">
        <h3 className={MONO_LABEL}>As a lender</h3>
        <Counts tally={reputation.asLender} role="lender" />
      </section>
      <p className="text-xs leading-normal text-ink-muted">
        {source === "chain" ? (
          <>
            Read from Solana devnet: every LendLoop escrow account for{" "}
            <a href={explorerAddress(wallet)} target="_blank" rel="noreferrer" className="underline underline-offset-2">
              this wallet
            </a>
            , open for anyone to check.
          </>
        ) : (
          "Devnet's RPC didn't answer, so these counts come from LendLoop's records of verified escrow outcomes."
        )}
      </p>
    </div>
  );
}
