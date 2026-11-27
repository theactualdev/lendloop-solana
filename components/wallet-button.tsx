"use client";

import dynamic from "next/dynamic";

/*
 * The wallet adapter's connect button. It reads wallet state that only exists in
 * the browser; rendering it on the server too would mismatch during hydration,
 * so it loads on the client only (the pattern verified in prep).
 */
export const WalletButton = dynamic(
  async () => (await import("@solana/wallet-adapter-react-ui")).WalletMultiButton,
  {
    ssr: false,
    loading: () => (
      <span className="inline-flex h-12 items-center rounded-md border px-5 text-sm text-ink-muted">
        Loading wallet…
      </span>
    ),
  },
);
