import { Suspense } from "react";
import type { Metadata } from "next";
import { ListSkeleton } from "@/components/list-state";
import { PageFrame } from "@/components/page-intro";
import { LoanScreen } from "./loan";

// Client-gated behind the member layout (Clerk + Convex + the wallet): the validator cannot render it on the server.
export const instant = false;

export const metadata: Metadata = {
  title: "Loan",
};

/* One loan: its escrow on Solana, its transactions and the next on-chain step. */
export default function LoanPage({ params }: { params: Promise<{ loanId: string }> }) {
  return (
    <Suspense
      fallback={
        <PageFrame>
          <ListSkeleton label="Loading the loan…" className="mt-10" />
        </PageFrame>
      }
    >
      <LoanFromParams params={params} />
    </Suspense>
  );
}

async function LoanFromParams({ params }: { params: Promise<{ loanId: string }> }) {
  const { loanId } = await params;
  return <LoanScreen loanId={loanId} />;
}
