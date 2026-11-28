"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { useWallet } from "@solana/wallet-adapter-react";
import bs58 from "bs58";
import { Check, Wallet as WalletIcon } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import { IndexCard } from "@/components/index-card";
import { PageFrame, PageIntro } from "@/components/page-intro";
import { ReputationPanel } from "@/components/reputation";
import { Button } from "@/components/ui/button";
import { WalletButton } from "@/components/wallet-button";
import { explorerAddress } from "@/convex/lib/escrow";
import { toastError } from "@/lib/errors";
import { describeWalletError } from "@/lib/solana/escrow-client";

/*
 * Link a wallet: connect it, then sign a one-time message that Convex checks
 * (convex/wallet.ts). The linked wallet funds deposits when borrowing and
 * receives them back (or claims them) when lending.
 */

const MONO_LABEL = "font-mono text-[11px] font-semibold tracking-[0.12em] text-ink-muted uppercase";

function short(key: string): string {
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

export function WalletScreen() {
  return (
    <PageFrame>
      <PageIntro eyebrow="Solana devnet" title="Wallet">
        Link the wallet that holds your deposits. Borrowing locks a deposit in escrow on Solana until the lender
        confirms the tool came back; lending needs a wallet to receive it.
      </PageIntro>
      <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <LinkCard />
        <RecordCard />
      </div>
    </PageFrame>
  );
}

function LinkCard() {
  const viewer = useQuery(api.users.viewer);
  const { publicKey, connected, signMessage } = useWallet();
  const startLink = useMutation(api.wallet.startLink);
  const link = useMutation(api.wallet.link);
  const [busy, setBusy] = useState(false);

  const linked = viewer?.walletPubkey ?? null;
  const connectedKey = publicKey?.toBase58() ?? null;
  const matches = linked !== null && connectedKey === linked;

  async function linkWallet() {
    if (!publicKey || !signMessage) {
      toast.error("This wallet can't sign messages. Try Phantom or Solflare.");
      return;
    }
    setBusy(true);
    try {
      const { message } = await startLink({});
      let signature: Uint8Array;
      try {
        signature = await signMessage(new TextEncoder().encode(message));
      } catch (e) {
        const { text, quiet } = describeWalletError(e);
        if (quiet) toast(text);
        else toast.error(text);
        return;
      }
      await link({ pubkey: publicKey.toBase58(), signature: bs58.encode(signature) });
      toast.success("Wallet linked", { description: short(publicKey.toBase58()) });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <IndexCard aria-labelledby="link-title" className="flex flex-col gap-5 p-5 sm:p-6">
      <div className="flex items-center gap-3">
        <WalletIcon aria-hidden="true" className="size-5 text-violet" />
        <h2 id="link-title" className="font-heading text-2xl font-extrabold">
          Your wallet
        </h2>
      </div>

      <div className="flex flex-col gap-1">
        <p className={MONO_LABEL}>Linked to LendLoop</p>
        {viewer === undefined ? (
          <p className="text-ink-muted">Loading…</p>
        ) : linked ? (
          <p className="flex items-center gap-2 font-mono text-sm break-all">
            <Check aria-hidden="true" className="size-4 shrink-0 text-ok" strokeWidth={2.5} />
            <a href={explorerAddress(linked)} target="_blank" rel="noreferrer" className="underline underline-offset-2">
              {linked}
            </a>
          </p>
        ) : (
          <p className="text-ink-soft">
            None yet. You need one to list a tool or ask to borrow one; browsing needs none.
          </p>
        )}
      </div>

      <div className="flex flex-col gap-3">
        <p className={MONO_LABEL}>In your browser</p>
        <div>
          <WalletButton />
        </div>
        {connected && connectedKey && !matches ? (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-ink-soft">
              {linked
                ? `This is a different wallet from the linked one (${short(linked)}). Link it instead, or switch accounts in your wallet.`
                : "Sign a short message to prove this wallet is yours. It costs nothing and sends no transaction."}
            </p>
            <Button onClick={linkWallet} disabled={busy} className="self-start">
              {busy ? "Waiting for your wallet…" : linked ? "Link this wallet instead" : "Link this wallet"}
            </Button>
          </div>
        ) : null}
        {matches ? <p className="text-sm font-semibold text-ok-ink">Connected to your linked wallet.</p> : null}
        <p className="text-xs leading-normal text-ink-muted">
          Devnet only. In Phantom, turn on Settings → Developer Settings → Testnet Mode → Solana Devnet, and get devnet
          SOL from the faucet. If Phantom is docked as a side panel, close it and reload: signing fails from the side
          panel.
        </p>
      </div>
    </IndexCard>
  );
}

function RecordCard() {
  const viewer = useQuery(api.users.viewer);
  return (
    <IndexCard aria-labelledby="record-title" className="flex flex-col gap-4 p-5 sm:p-6">
      <h2 id="record-title" className="font-heading text-2xl font-extrabold">
        Your record
      </h2>
      {viewer === undefined ? (
        <p className="text-ink-muted">Loading…</p>
      ) : (
        <ReputationPanel
          wallet={viewer?.walletPubkey ?? null}
          emptyText="Link a wallet to start a record. Every escrowed loan adds to it, on-chain."
        />
      )}
    </IndexCard>
  );
}
