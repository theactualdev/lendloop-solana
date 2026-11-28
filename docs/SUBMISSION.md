# Dev3pack submission sheet

Everything the submission form is likely to ask for, ready to paste.

## Links

| | |
|---|---|
| Live demo | https://lendloop-solana.vercel.app |
| Repository (MIT) | https://github.com/theactualdev/lendloop-solana |
| What was built during the event | https://github.com/theactualdev/lendloop-solana/compare/pre-hackathon...main |
| Escrow program (devnet) | https://explorer.solana.com/address/GYq3k646oa2rDHHiC6oAZvbcX5S8JwMoG2R1PS8C9q3G?cluster=devnet |
| Program ID | `GYq3k646oa2rDHHiC6oAZvbcX5S8JwMoG2R1PS8C9q3G` |
| Demo video | _paste the link once uploaded_ (script: [DEMO_VIDEO.md](DEMO_VIDEO.md)) |

## Project name

LendLoop: tool lending where the deposit, not a reminder email, brings things back

## One-liner

A neighbourhood tool-lending board where the borrower's deposit sits in a Solana escrow: released when the tool comes back, claimable by the lender if it doesn't.

## Short description (about 100 words)

LendLoop is a neighbourhood tool library. Neighbours list tools, ask for dates, and the owner approves. The trouble with lending is that a borrower who never returns your drill faces nothing but an email. LendLoop Solana fixes that with an Anchor escrow on devnet. On approval, the borrower locks a small deposit in a program-owned account, never with LendLoop or the lender. "Confirm returned" releases it; past a grace period the lender can claim it; if the lender vanishes, the borrower can reclaim it. Every step is verified server-side against the chain, and every outcome stays on-chain as public reputation.

## How it works (longer description)

- **Wallet identity.** Each member links one Solana wallet by signing a one-time message; the server checks the Ed25519 signature. A wallet is needed to list or borrow, never to browse.
- **Deposit on approval.** Approving a request fixes the escrow terms: the deposit set on the listing, the due time, a 3-day grace period and a 14-day reclaim window. The borrower signs `create_and_fund`, which moves the deposit into a `Loan` account (a PDA) owned by the program.
- **Release, claim, reclaim.** The lender's "Confirm returned" signs `release` and the deposit goes straight back. Once the loan is overdue past the grace period, the lender can sign `claim_overdue`. If the lender does neither within 14 days after that, the borrower can sign `reclaim`, and from then on the lender can't claim.
- **Nothing on the browser's word.** After each transaction, a Convex action reads the loan account over RPC and checks that the lender, borrower, amount and every time match what was approved before it moves the loan.
- **Public record.** Loan accounts are never closed. A member's reputation (returned, defaulted, reclaimed) is read straight from the chain with `getProgramAccounts`.
- **Reminders that matter.** The daily Convex job emails overdue borrowers as before, and now tells the lender once when a deposit becomes claimable.

## Built during the event vs before

The lending board (listings, requests, approvals, RBAC, email automation) predates the hackathon; it is tagged `pre-hackathon`. The Solana escrow program, wallet identity, on-chain loan lifecycle, server-side verification, on-chain reputation and the overdue-claim flow were built during the event. The compare link above shows exactly that diff.

## Tech

Solana devnet · Anchor 1.1.2 (Rust) · LiteSVM tests · `@solana/web3.js` and wallet-adapter (Phantom, Solflare through Wallet Standard) · Next.js 16 · Convex · Clerk · Brevo · Vercel.

## Testing it as a judge

1. Phantom: turn on Settings → Developer Settings → Testnet Mode → Solana Devnet, and get devnet SOL from https://faucet.solana.com. Keep Phantom as a pop-up, not a docked side panel.
2. Sign in on the live site, link the wallet on **Wallet**, and either list a tool or ask to borrow one. You need two accounts (lender and borrower) to see a full loan; the demo video shows both sides.
3. Each loan page shows its escrow account, live state and transactions on the explorer.

## Tests

25 LiteSVM program tests, a devnet end-to-end check of all four instructions, and 690+ web-app tests: see [TESTS.md](TESTS.md).

## Known limits

- Nothing on-chain proves a tool came back, so a lender could claim the deposit for a returned tool after the grace period; disputes are out of scope.
- Devnet only, native SOL only.

## Future work

- Deposit at request time, with on-chain accept and a borrower refund before acceptance. Today no money moves until the owner says yes, which also means a declined or ignored request never locks funds.
