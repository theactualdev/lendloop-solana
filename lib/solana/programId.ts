import { PublicKey } from "@solana/web3.js";
import { ESCROW_PROGRAM_ID } from "@/convex/lib/escrow";

/** The LendLoop escrow program on devnet. Source: anchor/programs/lendloop_escrow. */
export const PROGRAM_ID = new PublicKey(ESCROW_PROGRAM_ID);

export const DEVNET_RPC = "https://api.devnet.solana.com";

/** The RPC the browser uses: NEXT_PUBLIC_SOLANA_RPC_URL if set (the CSP allows it too), else devnet's public one. */
export const RPC_URL = process.env.NEXT_PUBLIC_SOLANA_RPC_URL || DEVNET_RPC;
