import { PublicKey, type Connection } from "@solana/web3.js";
import {
  BORROWER_OFFSET,
  ESCROW_STATE,
  LENDER_OFFSET,
  LOAN_ACCOUNT_SIZE,
} from "@/convex/lib/escrow";
import { PROGRAM_ID } from "./programId";
import { withRetry } from "./escrow-client";

/*
 * Reputation read straight from the chain. Loan accounts are never closed, so a
 * wallet's whole history is there: getProgramAccounts filtered on the account
 * size and the wallet at the borrower (or lender) offset, fetching only the
 * state byte.
 */

export type Tally = { returned: number; defaulted: number; reclaimed: number; active: number };
export type Reputation = { asBorrower: Tally; asLender: Tally };

const STATE_OFFSET = 104;

function tally(states: number[]): Tally {
  const r: Tally = { returned: 0, defaulted: 0, reclaimed: 0, active: 0 };
  for (const s of states) {
    if (s === ESCROW_STATE.released) r.returned++;
    else if (s === ESCROW_STATE.claimed) r.defaulted++;
    else if (s === ESCROW_STATE.reclaimed) r.reclaimed++;
    else if (s === ESCROW_STATE.funded) r.active++;
  }
  return r;
}

async function statesAt(connection: Connection, wallet: PublicKey, offset: number): Promise<number[]> {
  const accounts = await withRetry(() =>
    connection.getProgramAccounts(PROGRAM_ID, {
      commitment: "confirmed",
      dataSlice: { offset: STATE_OFFSET, length: 1 },
      filters: [{ dataSize: LOAN_ACCOUNT_SIZE }, { memcmp: { offset, bytes: wallet.toBase58() } }],
    }),
  );
  return accounts.map((a) => a.account.data[0]);
}

export async function readReputation(connection: Connection, wallet: string): Promise<Reputation> {
  const key = new PublicKey(wallet);
  const [borrowed, lent] = await Promise.all([
    statesAt(connection, key, BORROWER_OFFSET),
    statesAt(connection, key, LENDER_OFFSET),
  ]);
  return { asBorrower: tally(borrowed), asLender: tally(lent) };
}
