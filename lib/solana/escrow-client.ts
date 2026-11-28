import {
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  type Connection,
} from "@solana/web3.js";
import { Buffer } from "buffer";
import {
  DISCRIMINATORS,
  createAndFundData,
  decodeLoanAccount,
  fromHex,
  type EscrowTerms,
  type LoanAccount,
} from "@/convex/lib/escrow";
import { PROGRAM_ID } from "./programId";

/*
 * Builds the escrow's instructions by hand from the IDL's discriminators
 * (convex/lib/escrow.ts), with @solana/web3.js only: the path proven against
 * devnet during prep, with no Anchor client to match versions with.
 */

export function loanPda(loanSeedHex: string, borrower: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode("loan"), fromHex(loanSeedHex), borrower.toBytes()],
    PROGRAM_ID,
  )[0];
}

export function createAndFundIx(terms: EscrowTerms, borrower: PublicKey, lender: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: borrower, isSigner: true, isWritable: true },
      { pubkey: lender, isSigner: false, isWritable: false },
      { pubkey: loanPda(terms.loanSeed, borrower), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(createAndFundData(terms)),
  });
}

export function releaseIx(loan: PublicKey, lender: PublicKey, borrower: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: lender, isSigner: true, isWritable: false },
      { pubkey: borrower, isSigner: false, isWritable: true },
      { pubkey: loan, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(DISCRIMINATORS.release),
  });
}

export function claimOverdueIx(loan: PublicKey, lender: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: lender, isSigner: true, isWritable: true },
      { pubkey: loan, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(DISCRIMINATORS.claimOverdue),
  });
}

export function reclaimIx(loan: PublicKey, borrower: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: borrower, isSigner: true, isWritable: true },
      { pubkey: loan, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(DISCRIMINATORS.reclaim),
  });
}

/** Devnet drops requests now and then: retry reads a few times before failing. */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 4): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 400 * 2 ** i));
    }
  }
  throw last;
}

export async function fetchLoanAccount(connection: Connection, pda: PublicKey): Promise<LoanAccount | null> {
  const info = await withRetry(() => connection.getAccountInfo(pda, "confirmed"));
  if (!info || !info.owner.equals(PROGRAM_ID)) return null;
  return decodeLoanAccount(new Uint8Array(info.data));
}

type SendTransaction = (tx: Transaction, connection: Connection) => Promise<string>;

export class TxFailedError extends Error {
  constructor(
    readonly signature: string,
    readonly detail: string,
  ) {
    super(`Transaction failed on-chain: ${detail}`);
    this.name = "TxFailedError";
  }
}

/**
 * Has the wallet sign and send one instruction, then waits for confirmation.
 * Returns the signature. Throws the wallet's error (see describeWalletError), or
 * TxFailedError if the transaction landed but failed.
 *
 * Confirmation can fail for a transaction that did land (a dropped websocket
 * on a flaky network reports "block height exceeded"), so before giving up it
 * asks for the signature's status directly. Telling someone to retry a
 * transaction that went through would only get a refusal from the program.
 */
export async function sendAndConfirm(
  connection: Connection,
  sendTransaction: SendTransaction,
  feePayer: PublicKey,
  ix: TransactionInstruction,
  opts: { statusChecks?: number; statusDelayMs?: number } = {},
): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await withRetry(() => connection.getLatestBlockhash("confirmed"));
  const tx = new Transaction({ feePayer, blockhash, lastValidBlockHeight }).add(ix);
  const signature = await sendTransaction(tx, connection);
  let confirmError: unknown;
  try {
    const confirmation = await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
    if (confirmation.value.err) throw new TxFailedError(signature, JSON.stringify(confirmation.value.err));
    return signature;
  } catch (e) {
    if (e instanceof TxFailedError) throw e;
    confirmError = e;
  }
  const checks = opts.statusChecks ?? 6;
  const delayMs = opts.statusDelayMs ?? 2000;
  for (let i = 0; i < checks; i++) {
    try {
      const { value } = await connection.getSignatureStatuses([signature], { searchTransactionHistory: true });
      const status = value[0];
      if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) {
        if (status.err) throw new TxFailedError(signature, JSON.stringify(status.err));
        return signature;
      }
    } catch (e) {
      if (e instanceof TxFailedError) throw e;
    }
    if (i < checks - 1) await new Promise((r) => setTimeout(r, delayMs));
  }
  throw confirmError;
}

/** The escrow program's error codes (anchor/programs/lendloop_escrow/src/error.rs), from 6000. */
const PROGRAM_ERRORS: Record<number, string> = {
  6000: "The deposit must be more than zero.",
  6001: "This loan's due time has passed, so it can't be funded any more.",
  6002: "The loan's periods are invalid.",
  6003: "The loan's times overflow.",
  6004: "You can't lend to yourself.",
  6005: "Only this loan's lender can do that. Switch your wallet to the linked one.",
  6006: "Only this loan's borrower can do that. Switch your wallet to the linked one.",
  6007: "The escrow was already released, claimed or reclaimed.",
  6008: "The grace period hasn't ended yet.",
  6009: "The lender's claim window hasn't ended yet.",
  6010: "The claim window has ended; only the borrower can reclaim now.",
};

/**
 * A sentence for a wallet or transaction error. The adapter wraps the wallet's
 * own error in `.error`; its code says what happened (prep notes, plan §3).
 */
export function describeWalletError(e: unknown): { text: string; quiet: boolean } {
  const layers: { code?: unknown; message?: unknown; name?: unknown }[] = [];
  let cur: unknown = e;
  for (let i = 0; i < 4 && cur && typeof cur === "object"; i++) {
    layers.push(cur as { code?: unknown; message?: unknown; name?: unknown });
    cur = (cur as { error?: unknown }).error;
  }
  const codes = layers.map((l) => l.code);
  const text = layers.map((l) => String(l.message ?? "")).join(" ");
  if (codes.includes(4001) || /user rejected|rejected the request/i.test(text)) {
    return { text: "You cancelled in your wallet. Nothing was sent.", quiet: true };
  }
  const connecting = layers.some((l) => l.name === "WalletConnectionError");
  if (connecting && (codes.includes(-32603) || /unexpected error/i.test(text))) {
    return {
      text: "Phantom couldn't connect. Unlock it, and if it's open as a side panel, close the panel, reload the page and try again.",
      quiet: false,
    };
  }
  if (codes.includes(-32603)) {
    return {
      text: "Phantom couldn't sign. If Phantom is open as a side panel, close it, reload the page and try again.",
      quiet: false,
    };
  }
  const custom = /"Custom":(\d+)|custom program error: 0x([0-9a-f]+)/i.exec(text);
  if (custom) {
    const code = custom[1] ? Number(custom[1]) : parseInt(custom[2], 16);
    if (PROGRAM_ERRORS[code]) return { text: PROGRAM_ERRORS[code], quiet: false };
  }
  if (/insufficient (funds|lamports)|debit an account but found no record of a prior credit/i.test(text)) {
    return { text: "Not enough devnet SOL in this wallet to cover the deposit and fees.", quiet: false };
  }
  // The transaction is built against devnet; a wallet set to another network
  // doesn't know its blockhash, or the program, when it simulates or sends it.
  if (/blockhash not found|program that does not exist|may not be used for executing instructions/i.test(text)) {
    return {
      text: "Phantom is on the wrong network. Turn on Settings → Developer Settings → Testnet Mode → Solana Devnet, then try again.",
      quiet: false,
    };
  }
  if (/block height exceeded|expired/i.test(text)) {
    return { text: "The transaction took too long and expired. Try again.", quiet: false };
  }
  if (/failed to fetch|network|timed? ?out|ECONNRESET/i.test(text)) {
    return { text: "Couldn't reach Solana devnet. Check your connection and try again.", quiet: false };
  }
  return { text: "The wallet couldn't complete that. Try again.", quiet: false };
}
