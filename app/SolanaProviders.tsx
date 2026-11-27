"use client";

import type { ReactNode } from "react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { RPC_URL } from "@/lib/solana/programId";
import "@solana/wallet-adapter-react-ui/styles.css";

/*
 * Devnet only. No wallet adapters are listed: Phantom and Solflare announce
 * themselves through Wallet Standard, so the adapter finds them on its own
 * (verified in the prep-week scratch app on Next 16.4 / React 19.3).
 */
export function SolanaProviders({ children }: { children: ReactNode }) {
  return (
    <ConnectionProvider endpoint={RPC_URL} config={{ commitment: "confirmed" }}>
      <WalletProvider wallets={[]} autoConnect>
        <WalletModalProvider>{children}</WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
