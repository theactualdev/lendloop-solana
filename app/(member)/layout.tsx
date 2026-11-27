import Link from "next/link";
import type { Metadata } from "next";
import { MemberHeader } from "@/components/member-header";
import { NameNudge } from "@/components/name-nudge";
import { ProvisioningGate } from "@/components/provisioning-gate";
import { SolanaProviders } from "../SolanaProviders";

/*
 * The signed-in shell. proxy.ts already sends signed-out visitors to Clerk, so
 * everything here is for members. The header renders straight away; the page
 * waits behind ProvisioningGate until ensureUser has run for this identity, so
 * member queries never hit "user not provisioned".
 *
 * The Solana wallet providers live here rather than in the root layout: only
 * member pages use a wallet, so public pages don't load the adapter.
 */

// Behind sign-in, so never a search result. A backstop: signed-out visitors,
// crawlers included, are redirected before this renders.
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function MemberLayout({ children }: { children: React.ReactNode }) {
  return (
    <SolanaProviders>
      <div className="flex flex-1 flex-col overflow-x-clip pb-22">
        <MemberHeader />
        <NameNudge />
        <main id="main" tabIndex={-1} className="flex-1 focus:outline-none">
          <ProvisioningGate>{children}</ProvisioningGate>
        </main>
        <footer className="px-[clamp(16px,4vw,48px)] pt-10">
          <Link href="/privacy" className="text-sm text-ink-muted underline underline-offset-4">
            Privacy
          </Link>
        </footer>
      </div>
    </SolanaProviders>
  );
}
