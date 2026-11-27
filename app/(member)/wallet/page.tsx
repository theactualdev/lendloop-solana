import type { Metadata } from "next";
import { WalletScreen } from "./wallet";

// Client-gated behind the member layout (Clerk + Convex + the wallet): the validator cannot render it on the server.
export const instant = false;

export const metadata: Metadata = {
  title: "Wallet",
};

/* Link a Solana wallet and see its on-chain record. */
export default function WalletPage() {
  return <WalletScreen />;
}
