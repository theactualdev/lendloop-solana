import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/*
 * The devnet end-to-end check (scripts/devnet/*.e2e.ts). Not part of `npm test`:
 * it sends real transactions to Solana devnet and waits out real grace periods.
 *
 *   E2E_LENDER_KEY=<path> E2E_BORROWER_KEY=<path> npm run test:devnet
 *
 * Each key file is a funded devnet keypair (a JSON array of 64 numbers, as
 * `solana-keygen new` writes): about 0.05 SOL for the lender, 0.15 for the borrower.
 */
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  test: {
    include: ["scripts/devnet/**/*.e2e.ts"],
    environment: "edge-runtime",
    server: { deps: { inline: ["convex-test"] } },
    testTimeout: 300_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
