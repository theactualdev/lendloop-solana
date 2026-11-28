"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { catchError, type ErrorInfo } from "next/error";
import { useAction, useMutation, useQuery } from "convex/react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { LoanDetail } from "@/convex/loans";
import { CATEGORY_LABELS } from "@/convex/lib/constants";
import {
  ESCROW_STATE_NAMES,
  canClaimAt,
  canReclaimAt,
  claimableAfter,
  explorerAddress,
  explorerTx,
  formatSol,
  reclaimableAfter,
  type EscrowTerms,
  type LoanAccount,
} from "@/convex/lib/escrow";
import { IndexCard, IndexCardHeader, IndexCardTitle } from "@/components/index-card";
import { ListError, ListSkeleton } from "@/components/list-state";
import { PageFrame } from "@/components/page-intro";
import { ReputationPanel } from "@/components/reputation";
import { Stamp } from "@/components/stamp";
import { Button } from "@/components/ui/button";
import { WalletButton } from "@/components/wallet-button";
import { daysInclusive, formatRange } from "@/lib/dates";
import { errorCode, messageFor, toastError } from "@/lib/errors";
import { neighborName } from "@/lib/names";
import {
  claimOverdueIx,
  createAndFundIx,
  describeWalletError,
  fetchLoanAccount,
  loanPda,
  reclaimIx,
  releaseIx,
  sendAndConfirm,
} from "@/lib/solana/escrow-client";
import { useNowSecs } from "@/lib/use-now";
import { cn } from "@/lib/utils";

/*
 * The loan page: what was agreed, where the deposit is, and the one on-chain
 * step that's next for the viewer. Every step is: the wallet signs and sends the
 * instruction, then Convex reads the loan account on Solana (escrow.verify) and
 * only then moves the loan. The panel on the right reads the account live.
 */

const MONO_LABEL = "font-mono text-[11px] font-semibold tracking-[0.12em] text-ink-muted uppercase";

const STATUS_TEXT: Record<LoanDetail["status"], string> = {
  pending: "Waiting for the lender",
  awaiting_deposit: "Approved: waiting for the deposit",
  approved: "Deposit in escrow",
  declined: "Declined",
  cancelled: "Cancelled",
  returned: "Returned: deposit released",
  expired: "Expired",
  defaulted: "Defaulted: deposit claimed",
  reclaimed: "Deposit reclaimed by the borrower",
};

type Step = "fund" | "release" | "claim" | "reclaim";

const STEP_DONE: Record<Step, string> = {
  fund: "Deposit locked in escrow",
  release: "Deposit released to the borrower",
  claim: "Deposit claimed",
  reclaim: "Deposit reclaimed",
};

function when(unixSecs: number): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(unixSecs * 1000));
}

function short(key: string): string {
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

/** "in 3 days", "in 45 s". */
function untilText(secs: number): string {
  if (secs < 90) return `in ${Math.max(secs, 0)} s`;
  if (secs < 5400) return `in ${Math.round(secs / 60)} min`;
  if (secs < 172_800) return `in ${Math.round(secs / 3600)} h`;
  return `in ${Math.round(secs / 86_400)} days`;
}

export function LoanScreen({ loanId }: { loanId: string }) {
  return (
    <PageFrame>
      <Link
        href="/requests"
        className="mt-8 inline-flex items-center gap-1.5 text-sm font-semibold text-ink-soft underline-offset-4 hover:underline"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        My requests
      </Link>
      <LoanBoundary>
        <LoanBody loanId={loanId as Id<"loans">} />
      </LoanBoundary>
    </PageFrame>
  );
}

function LoanBody({ loanId }: { loanId: Id<"loans"> }) {
  const loan = useQuery(api.loans.detail, { loanId });
  const { connection } = useConnection();
  const [chain, setChain] = useState<{ account: LoanAccount | null; checkedAt: number } | null>(null);
  const [chainError, setChainError] = useState(false);

  const pda =
    loan?.escrow.loanSeed && loan.borrower.wallet
      ? loanPda(loan.escrow.loanSeed, new PublicKey(loan.borrower.wallet))
      : null;
  const pdaKey = pda?.toBase58() ?? null;

  // Bumped to re-read the account on demand (after a transaction, or "Refresh").
  const [tick, setTick] = useState(0);
  const refreshChain = useCallback(() => setTick((n) => n + 1), []);

  // Re-read the account whenever the loan moves (Convex pushes the change) or on demand.
  const status = loan?.status;
  useEffect(() => {
    if (!pdaKey) return;
    let live = true;
    fetchLoanAccount(connection, new PublicKey(pdaKey)).then(
      (account) => {
        if (!live) return;
        setChain({ account, checkedAt: Date.now() });
        setChainError(false);
      },
      () => live && setChainError(true),
    );
    return () => {
      live = false;
    };
  }, [connection, pdaKey, status, tick]);

  if (loan === undefined) return <ListSkeleton label="Loading the loan…" rows={2} className="mt-6" />;
  if (loan === null) {
    return <p className="mt-10 text-lg text-ink-soft">This loan doesn&apos;t exist, or it was removed.</p>;
  }

  return (
    <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
      <div className="flex flex-col gap-6">
        <Summary loan={loan} />
        <NextStep loan={loan} chain={chain?.account ?? null} onChainChange={refreshChain} />
      </div>
      <div className="flex flex-col gap-6">
        <OnChainPanel
          loan={loan}
          pda={pdaKey}
          account={chain?.account ?? null}
          checked={chain !== null}
          error={chainError}
          onRefresh={refreshChain}
        />
        <IndexCard aria-labelledby="record-title" className="flex flex-col gap-4 p-5 sm:p-6">
          <h2 id="record-title" className="font-heading text-xl font-extrabold">
            {loan.viewerRole === "lender"
              ? `${neighborName(loan.borrower.firstName, { capitalize: true })}'s record`
              : `${neighborName(loan.lender.firstName, { capitalize: true })}'s record`}
          </h2>
          <ReputationPanel
            wallet={loan.viewerRole === "lender" ? loan.borrower.wallet : loan.lender.wallet}
            emptyText="No wallet linked yet."
            refreshKey={loan.status}
          />
        </IndexCard>
      </div>
    </div>
  );
}

function Summary({ loan }: { loan: LoanDetail }) {
  const days = daysInclusive(loan.startDate, loan.endDate);
  return (
    <IndexCard aria-labelledby="loan-title">
      <IndexCardHeader className="px-5 pt-5 pb-3 sm:px-6">
        <p className="font-mono text-xs font-medium tracking-[0.04em] text-ink-muted">
          {loan.tool.shortCode} · {CATEGORY_LABELS[loan.tool.category]}
        </p>
        <div className="mt-1.5 flex flex-wrap items-start justify-between gap-3">
          <IndexCardTitle id="loan-title" className="text-[30px]">
            {loan.tool.name}
          </IndexCardTitle>
          {loan.overdue ? (
            <Stamp tone="alert" size="lg">
              Overdue
            </Stamp>
          ) : (
            <Stamp size="lg">{formatRange(loan.startDate, loan.endDate)}</Stamp>
          )}
        </div>
      </IndexCardHeader>
      <div className="bg-ruled px-5 pb-5 text-[15px] leading-7 text-ink-soft sm:px-6">
        <p>
          <strong className="font-semibold text-ink">{neighborName(loan.lender.firstName, { capitalize: true })}</strong>{" "}
          lends to{" "}
          <strong className="font-semibold text-ink">{neighborName(loan.borrower.firstName)}</strong>
          {loan.viewerRole !== "admin" ? ` (you're the ${loan.viewerRole})` : null}
        </p>
        <p>
          {formatRange(loan.startDate, loan.endDate)} · {days === 1 ? "1 day" : `${days} days`}
        </p>
        <p>
          Deposit:{" "}
          <strong className="font-semibold text-ink">
            {loan.escrow.depositLamports !== null ? formatSol(loan.escrow.depositLamports) : "set when approved"}
          </strong>
        </p>
        <p className={cn("font-semibold", loan.overdue ? "text-alert-ink" : "text-ink")}>{STATUS_TEXT[loan.status]}</p>
      </div>
    </IndexCard>
  );
}

/** The verify call can race the RPC node Convex reads from: give it a few tries. */
async function verifyWithRetry(
  verify: (args: { loanId: Id<"loans">; signature?: string }) => Promise<unknown>,
  loanId: Id<"loans">,
  signature?: string,
): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await verify({ loanId, ...(signature ? { signature } : {}) });
      return;
    } catch (e) {
      const code = errorCode(e);
      if (i >= 3 || (code !== "ESCROW_UNVERIFIED" && code !== "RPC_UNAVAILABLE")) throw e;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
}

function NextStep({
  loan,
  chain,
  onChainChange,
}: {
  loan: LoanDetail;
  chain: LoanAccount | null;
  onChainChange: () => void;
}) {
  const now = useNowSecs();
  const { connection } = useConnection();
  const { publicKey, connected, sendTransaction } = useWallet();
  const { setVisible } = useWalletModal();
  const verify = useAction(api.escrow.verify);
  const withdraw = useMutation(api.loans.withdrawApproval);
  const cancel = useMutation(api.loans.cancel);
  const [busy, setBusy] = useState<Step | "verify" | "call-off" | null>(null);
  const lock = useRef(false);

  const role = loan.viewerRole;
  const expectedWallet = role === "lender" ? loan.lender.wallet : role === "borrower" ? loan.borrower.wallet : null;
  const walletOk = connected && publicKey !== null && publicKey.toBase58() === expectedWallet;
  const chainState = chain ? ESCROW_STATE_NAMES[chain.state] : null;
  const times = {
    dueTs: loan.escrow.dueTs ?? undefined,
    graceSecs: loan.escrow.graceSecs ?? undefined,
    reclaimSecs: loan.escrow.reclaimSecs ?? undefined,
  };
  const claimFrom = claimableAfter(times);
  const reclaimFrom = reclaimableAfter(times);
  const counterpart = neighborName(loan.counterpartFirstName, { article: "a" });
  const Counterpart = neighborName(loan.counterpartFirstName, { article: "a", capitalize: true });

  async function runStep(step: Step, build: (me: PublicKey) => TransactionInstruction) {
    if (lock.current) return;
    if (!connected || !publicKey) {
      setVisible(true);
      return;
    }
    if (!walletOk) {
      toast.error(`Switch your wallet to the linked one (${expectedWallet ? short(expectedWallet) : "none"}).`);
      return;
    }
    lock.current = true;
    setBusy(step);
    let signature: string | null = null;
    try {
      signature = await sendAndConfirm(connection, sendTransaction, publicKey, build(publicKey));
    } catch (e) {
      // The wallet's own error, codes and all, for diagnosing what the toast summarises.
      console.error(`[escrow] ${step} failed in the wallet or on-chain`, e);
      const { text, quiet } = describeWalletError(e);
      if (quiet) toast(text);
      else toast.error(text, { duration: 12_000 });
      lock.current = false;
      setBusy(null);
      return;
    }
    try {
      await verifyWithRetry(verify, loan._id, signature);
      toast.success(STEP_DONE[step], {
        action: { label: "Explorer", onClick: () => window.open(explorerTx(signature!), "_blank", "noopener") },
      });
    } catch (e) {
      // The transaction landed; only the bookkeeping failed. "Check on-chain" picks it up later.
      console.error(`[escrow] ${step} landed (${signature}) but verification failed`, e);
      toast.error(`${messageFor(e)} The transaction did go through; use "Check on-chain" in a moment.`, {
        duration: 12_000,
      });
    } finally {
      lock.current = false;
      setBusy(null);
      onChainChange();
    }
  }

  async function checkOnChain() {
    if (lock.current) return;
    lock.current = true;
    setBusy("verify");
    try {
      await verify({ loanId: loan._id });
      toast.success("Up to date with Solana");
    } catch (e) {
      toastError(e);
    } finally {
      lock.current = false;
      setBusy(null);
      onChainChange();
    }
  }

  async function callOff(kind: "cancel" | "withdraw") {
    if (lock.current) return;
    lock.current = true;
    setBusy("call-off");
    try {
      if (kind === "cancel") await cancel({ loanId: loan._id });
      else await withdraw({ loanId: loan._id });
      toast.success(kind === "cancel" ? "Request cancelled" : "Approval withdrawn", {
        description: `${Counterpart} was emailed.`,
      });
    } catch (e) {
      toastError(e);
    } finally {
      lock.current = false;
      setBusy(null);
    }
  }

  const terms: EscrowTerms | null =
    loan.escrow.loanSeed !== null &&
    loan.escrow.depositLamports !== null &&
    loan.escrow.dueTs !== null &&
    loan.escrow.graceSecs !== null &&
    loan.escrow.reclaimSecs !== null
      ? {
          loanSeed: loan.escrow.loanSeed,
          depositLamports: loan.escrow.depositLamports,
          dueTs: loan.escrow.dueTs,
          graceSecs: loan.escrow.graceSecs,
          reclaimSecs: loan.escrow.reclaimSecs,
        }
      : null;
  const pda = terms && loan.borrower.wallet ? loanPda(terms.loanSeed, new PublicKey(loan.borrower.wallet)) : null;

  let body: React.ReactNode;
  let actions: React.ReactNode = null;

  if (loan.status === "awaiting_deposit" && role === "borrower" && terms && loan.lender.wallet) {
    const lenderWallet = new PublicKey(loan.lender.wallet);
    const dueSoon = now !== null && terms.dueTs <= now;
    body = dueSoon ? (
      <p>The loan&apos;s due time has passed, so it can no longer be funded. Cancel it and ask again.</p>
    ) : chainState === "funded" ? (
      <p>Your deposit is already in escrow. Check on-chain to activate the loan.</p>
    ) : (
      <p>
        {Counterpart} approved your request. Deposit <strong>{formatSol(terms.depositLamports)}</strong> to activate
        the loan: it stays in escrow on Solana, not with LendLoop or {counterpart}, and comes back to you when{" "}
        {counterpart} confirms the return.
      </p>
    );
    actions = (
      <>
        {chainState !== "funded" && !dueSoon ? (
          <Button
            disabled={busy !== null}
            onClick={() => runStep("fund", (me) => createAndFundIx(terms, me, lenderWallet))}
          >
            {busy === "fund" ? "Waiting for your wallet…" : `Deposit ${formatSol(terms.depositLamports)} to activate`}
          </Button>
        ) : null}
        <Button variant="outline" disabled={busy !== null} onClick={() => callOff("cancel")}>
          Cancel request
        </Button>
      </>
    );
  } else if (loan.status === "awaiting_deposit") {
    body = (
      <p>
        Approved. Waiting for {role === "lender" ? counterpart : "the borrower"} to lock the deposit in escrow; the loan
        starts once it&apos;s funded. Unfunded approvals expire after their start date.
      </p>
    );
    if (role === "lender" || role === "admin") {
      actions = (
        <Button variant="outline" disabled={busy !== null} onClick={() => callOff("withdraw")}>
          Withdraw approval
        </Button>
      );
    }
  } else if (loan.status === "approved" && pda) {
    const claimable = now !== null && canClaimAt(times, now);
    const reclaimable = now !== null && canReclaimAt(times, now);
    const borrowerWallet = loan.borrower.wallet ? new PublicKey(loan.borrower.wallet) : null;
    if (role === "lender") {
      body = (
        <>
          <p>
            {formatSol(loan.escrow.depositLamports ?? 0)} is in escrow. Once the tool is back with you, confirm it: the
            deposit goes back to {counterpart}.
          </p>
          {claimFrom !== null && now !== null ? (
            <p className={cn("mt-2", claimable && "font-semibold text-alert-ink")}>
              {claimable
                ? `Overdue past the grace period: you can claim the deposit until ${when(reclaimFrom ?? 0)}.`
                : now > (reclaimFrom ?? Infinity)
                  ? `Your claim window ended ${when(reclaimFrom ?? 0)}; ${counterpart} can reclaim the deposit.`
                  : `If it isn't returned, you can claim the deposit ${untilText(claimFrom - now)} (${when(claimFrom)}).`}
            </p>
          ) : null}
        </>
      );
      actions = (
        <>
          {borrowerWallet ? (
            <Button
              variant="outline-primary"
              disabled={busy !== null}
              onClick={() => runStep("release", (me) => releaseIx(pda, me, borrowerWallet))}
            >
              {busy === "release" ? "Waiting for your wallet…" : "Confirm returned"}
            </Button>
          ) : null}
          <Button
            variant={claimable ? "default" : "outline"}
            disabled={busy !== null || !claimable}
            onClick={() => runStep("claim", (me) => claimOverdueIx(pda, me))}
          >
            {busy === "claim" ? "Waiting for your wallet…" : "Claim deposit"}
          </Button>
        </>
      );
    } else if (role === "borrower") {
      body = (
        <>
          <p>
            Your {formatSol(loan.escrow.depositLamports ?? 0)} is in escrow until {counterpart} confirms the return.
            {claimFrom !== null ? ` If it isn't back by ${when(claimFrom)}, ${counterpart} can claim it.` : null}
          </p>
          {reclaimFrom !== null ? (
            <p className="mt-2 text-sm text-ink-muted">
              If {counterpart} neither confirms nor claims by {when(reclaimFrom)}, you can reclaim it yourself.
            </p>
          ) : null}
        </>
      );
      actions = reclaimable ? (
        <Button disabled={busy !== null} onClick={() => runStep("reclaim", (me) => reclaimIx(pda, me))}>
          {busy === "reclaim" ? "Waiting for your wallet…" : "Reclaim deposit"}
        </Button>
      ) : null;
    } else {
      body = <p>The deposit is in escrow. Only the lender and the borrower can move it.</p>;
    }
  } else if ((loan.status === "cancelled" || loan.status === "expired") && chainState === "funded" && pda) {
    // Funded on-chain after Convex had called the loan off: the lender can still send it back.
    const borrowerWallet = loan.borrower.wallet ? new PublicKey(loan.borrower.wallet) : null;
    body = (
      <p>
        This request was called off, but a deposit is in escrow for it. {role === "lender" ? "Release it to send it back." : "The lender can release it back to you."}
      </p>
    );
    actions =
      role === "lender" && borrowerWallet ? (
        <Button
          variant="outline-primary"
          disabled={busy !== null}
          onClick={() => runStep("release", (me) => releaseIx(pda, me, borrowerWallet))}
        >
          {busy === "release" ? "Waiting for your wallet…" : "Release deposit"}
        </Button>
      ) : null;
  } else if (loan.status === "pending") {
    body = (
      <p>
        Waiting for {role === "borrower" ? counterpart : "you"} to answer. Once approved, the borrower locks the deposit in
        escrow.
      </p>
    );
  } else {
    body = <p>{STATUS_TEXT[loan.status]}. Nothing more to do.</p>;
  }

  const needsWallet = actions !== null && role !== "admin" && loan.status !== "pending";

  return (
    <IndexCard aria-labelledby="step-title" className="flex flex-col gap-4 p-5 sm:p-6">
      <h2 id="step-title" className="font-heading text-xl font-extrabold">
        Next step
      </h2>
      <div className="text-[15px] leading-relaxed text-ink-soft">{body}</div>
      {needsWallet && !walletOk ? (
        <div className="flex flex-col gap-2 rounded-[4px] border border-dashed p-3">
          <p className="text-sm text-ink-soft">
            {expectedWallet
              ? `Connect your linked wallet (${short(expectedWallet)}) to sign.`
              : "Link a wallet first, on the Wallet page."}
          </p>
          <div>
            <WalletButton />
          </div>
        </div>
      ) : null}
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      {loan.escrow.loanSeed ? (
        <button
          type="button"
          onClick={checkOnChain}
          disabled={busy !== null}
          className="self-start text-sm font-semibold text-violet underline underline-offset-4 disabled:opacity-50"
        >
          {busy === "verify" ? "Checking Solana…" : "Check on-chain"}
        </button>
      ) : null}
    </IndexCard>
  );
}

function TxLink({ label, signature }: { label: string; signature: string | null }) {
  if (!signature) return null;
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-2">
      <span className="text-sm text-ink-soft">{label}</span>
      <a
        href={explorerTx(signature)}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 font-mono text-xs underline underline-offset-2"
      >
        {short(signature)}
        <ExternalLink aria-hidden="true" className="size-3" />
      </a>
    </li>
  );
}

function OnChainPanel({
  loan,
  pda,
  account,
  checked,
  error,
  onRefresh,
}: {
  loan: LoanDetail;
  pda: string | null;
  account: LoanAccount | null;
  checked: boolean;
  error: boolean;
  onRefresh: () => void;
}) {
  const state = account ? ESCROW_STATE_NAMES[account.state] : null;
  const hasTx = loan.escrow.fundTx || loan.escrow.releaseTx || loan.escrow.claimTx || loan.escrow.reclaimTx;
  return (
    <IndexCard aria-labelledby="chain-title" className="flex flex-col gap-4 p-5 sm:p-6">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="chain-title" className="font-heading text-xl font-extrabold">
          On Solana
        </h2>
        <span className="font-mono text-[11px] tracking-[0.12em] text-ink-muted uppercase">Devnet</span>
      </div>
      {!pda ? (
        <p className="text-sm text-ink-muted">The escrow account is created when the borrower deposits.</p>
      ) : (
        <>
          <div className="flex flex-col gap-1">
            <p className={MONO_LABEL}>Escrow account</p>
            <a
              href={explorerAddress(pda)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-mono text-sm break-all underline underline-offset-2"
            >
              {pda}
              <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
            </a>
          </div>
          <div className="flex flex-col gap-1">
            <p className={MONO_LABEL}>Live state</p>
            {error ? (
              <p className="text-sm text-alert-ink">Couldn&apos;t reach devnet just now.</p>
            ) : !checked ? (
              <p className="text-sm text-ink-muted">Reading…</p>
            ) : !account ? (
              <p className="text-sm text-ink-soft">Not created yet: no deposit has been made.</p>
            ) : (
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
                <dt className="text-ink-muted">State</dt>
                <dd className="font-semibold capitalize">{state ?? `unknown (${account.state})`}</dd>
                <dt className="text-ink-muted">Deposit</dt>
                <dd>{formatSol(account.amount)}</dd>
                <dt className="text-ink-muted">Lender</dt>
                <dd className="font-mono text-xs">{short(account.lender)}</dd>
                <dt className="text-ink-muted">Borrower</dt>
                <dd className="font-mono text-xs">{short(account.borrower)}</dd>
                <dt className="text-ink-muted">Due</dt>
                <dd>{when(account.dueTs)}</dd>
                <dt className="text-ink-muted">Claimable after</dt>
                <dd>{when(account.dueTs + account.graceSecs)}</dd>
                <dt className="text-ink-muted">Reclaimable after</dt>
                <dd>{when(account.dueTs + account.graceSecs + account.reclaimSecs)}</dd>
              </dl>
            )}
            <button
              type="button"
              onClick={onRefresh}
              className="mt-1 self-start text-xs font-semibold text-violet underline underline-offset-4"
            >
              Refresh
            </button>
          </div>
        </>
      )}
      {hasTx ? (
        <div className="flex flex-col gap-1">
          <p className={MONO_LABEL}>Transactions</p>
          <ul role="list" className="flex flex-col gap-1.5">
            <TxLink label="Deposit locked" signature={loan.escrow.fundTx} />
            <TxLink label="Released to the borrower" signature={loan.escrow.releaseTx} />
            <TxLink label="Claimed by the lender" signature={loan.escrow.claimTx} />
            <TxLink label="Reclaimed by the borrower" signature={loan.escrow.reclaimTx} />
          </ul>
        </div>
      ) : null}
      <p className="text-xs leading-normal text-ink-muted">
        The account is never closed, so this loan&apos;s outcome stays on-chain for anyone to check.
      </p>
    </IndexCard>
  );
}

const LoanBoundary = catchError(function LoanFallback(_props: object, { error, retry }: ErrorInfo) {
  const title =
    errorCode(error) === "FORBIDDEN"
      ? "Only the lender, the borrower or an admin can open this loan."
      : "We couldn't load this loan.";
  return <ListError title={title} error={error} onRetry={retry} className="mt-8" />;
});
