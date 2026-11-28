"use client";

import { useCallback, type ReactNode } from "react";
import type { WalletError } from "@solana/wallet-adapter-base";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { toast } from "sonner";
import { describeWalletError } from "@/lib/solana/escrow-client";
import { RPC_URL } from "@/lib/solana/programId";
import "@solana/wallet-adapter-react-ui/styles.css";

/*
 * Devnet only. No wallet adapters are listed: Phantom and Solflare announce
 * themselves through Wallet Standard, so the adapter finds them on its own
 * (verified in the prep-week scratch app on Next 16.4 / React 19.3).
 */
export function SolanaProviders({ children }: { children: ReactNode }) {
  // Connect errors (from the wallet picker or autoConnect) only reach this
  // handler; without it they'd be a console line and a button that does nothing.
  const onError = useCallback((error: WalletError) => {
    console.error("[wallet]", error);
    const { text, quiet } = describeWalletError(error);
    if (quiet) toast(text);
    else toast.error(text, { duration: 12_000 });
  }, []);
  return (
    <ConnectionProvider endpoint={RPC_URL} config={{ commitment: "confirmed" }}>
      <WalletProvider wallets={[]} autoConnect onError={onError}>
        <WalletModalProvider>{children}</WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
