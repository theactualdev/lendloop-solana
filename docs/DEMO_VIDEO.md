# Demo video script (under 3 minutes)

Two browser profiles side by side: **Ade** (lender) on the left, **Bisi** (borrower) on the right, each signed in to LendLoop with a devnet Phantom wallet linked. Phantom open as a pop-up, never docked as a side panel.

## Before recording

1. Both Phantom wallets are on devnet with at least 0.2 SOL each, and up to date.
2. Ade has listed a **Cordless Drill** with a 0.05 SOL deposit. Note its short code (for example `PWR 001`).
3. Two to three minutes before the overdue part (2:00 below), create the short-grace loan for the second tool:
   `npx convex run --prod demo:shortLoan '{"toolShortCode":"<code>","borrowerEmail":"<bisi's email>"}'`
   It's due 3 minutes after you run it, with a 1-minute grace, so Bisi must fund it within 3 minutes.
4. Open the Solana Explorer (devnet) in a third tab.

## Shot list

| Time | Screen | Say |
|---|---|---|
| 0:00 | Landing page | "LendLoop is a neighbourhood tool-lending board. The problem: if someone doesn't return your drill, all they get is an email. We put a deposit in an escrow on Solana instead." |
| 0:15 | Ade, `/wallet` | "Every member links one wallet by signing a message; the server checks the signature. This page reads Ade's record straight from the chain." |
| 0:25 | Bisi, board → Cordless Drill | "Bisi picks three days. The card shows the 0.05 SOL deposit she'll lock if Ade approves." Click Request. |
| 0:35 | Ade, Incoming | Approve. "Approving doesn't hand over the drill yet: it asks Bisi for the deposit." |
| 0:45 | Bisi, My requests → "Deposit 0.05 SOL to activate" | Click, sign in Phantom. "The deposit goes into a program-owned account: not LendLoop's wallet, not Ade's." |
| 1:00 | Bisi, loan page | Point at the escrow account, live state "Funded", the transaction link. "The server didn't take the browser's word for it: a Convex action read this account on devnet and checked every term before marking the loan active." Open the explorer link for a second. |
| 1:15 | Ade, loan page → "Confirm returned" | Sign in Phantom. "Ade confirms the return: the release instruction sends the deposit straight back to Bisi." |
| 1:30 | Bisi, loan page | State "Released", SOL back in Phantom. "The account is never closed, so this outcome stays on-chain for anyone to check." |
| 1:45 | Bisi, second loan (from `demo:shortLoan`) → Deposit | Sign. "Now the bad path. This loan was due a few minutes from now with a one-minute grace period, so we can watch it go overdue." |
| 2:00 | Ade, that loan page | "Claim deposit" is disabled with a countdown, then enables. Click, sign. "Past the grace period, Ade can claim the deposit. Before it, the program refuses." |
| 2:20 | Ade's inbox (optional) | Run `npx convex run --prod email/reminders:sendDirectReminders` beforehand. "The daily reminder run also tells the lender the deposit is claimable." |
| 2:30 | Bisi, `/wallet` | "Bisi's record now shows one returned and one defaulted, read from the chain with getProgramAccounts." |
| 2:40 | README or the program on the explorer | "If the lender disappears, the borrower can reclaim the deposit after a 14-day window, and from then on the lender can't claim. 25 LiteSVM tests and a devnet end-to-end check cover all of it. Open source, devnet only." |
| 2:55 | End | "LendLoop: the deposit, not the reminder, is what brings the drill back." |

## If something goes wrong on camera

- Phantom says "Unexpected error" (`-32603`): it's docked as a side panel. Close the panel, reload, try again.
- A transaction seems stuck: press **Check on-chain** on the loan page; it applies whatever the chain shows.
- The short-grace loan can't be funded ("due time has passed"): it took more than 3 minutes. Cancel it and run `demo:shortLoan` again.
