# Test record

Results as last run during the event (28 Nov 2026). How to rerun each suite is at the end.

## Anchor program: 25 LiteSVM tests, all passing

`anchor test` in `anchor/` (Anchor 1.1.2, LiteSVM 0.10, no validator needed). The binary these tests ran against is the one deployed to devnet: the deployed program's bytes were dumped and compared with it.

```text
test claim_after_release_fails ... ok
test claim_after_the_reclaim_window_opens_fails ... ok
test claim_before_the_grace_period_ends_fails ... ok
test claim_by_someone_other_than_the_lender_fails ... ok
test claim_is_allowed_up_to_the_last_second_of_the_window ... ok
test fund_lending_to_yourself_fails ... ok
test fund_records_the_loan_and_holds_the_deposit ... ok
test fund_then_claim_after_grace_pays_the_lender ... ok
test fund_then_reclaim_after_the_window_returns_the_deposit ... ok
test fund_then_release_returns_the_deposit_and_keeps_the_account ... ok
test fund_with_a_due_time_in_the_past_fails ... ok
test fund_with_negative_periods_fails ... ok
test fund_with_overflowing_periods_fails ... ok
test fund_with_zero_deposit_fails ... ok
test loan_account_is_106_bytes_with_parties_at_offsets_8_and_40 ... ok
test reclaim_after_claim_fails ... ok
test reclaim_before_the_window_ends_fails ... ok
test reclaim_by_someone_other_than_the_borrower_fails ... ok
test release_by_someone_other_than_the_lender_fails ... ok
test release_to_an_account_other_than_the_borrower_fails ... ok
test release_twice_fails ... ok
test release_works_even_after_the_loan_is_overdue ... ok
test someone_else_funding_the_same_seed_gets_a_different_address ... ok
test the_same_loan_seed_cannot_be_funded_twice ... ok
test zero_grace_and_reclaim_make_claim_then_reclaim_possible_right_after_due ... ok

test result: ok. 25 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out
```

The tests were checked against deliberate bugs too: with the claim allowed at the last second of the grace period, and with `release` missing its lender check, exactly `claim_before_the_grace_period_ends_fails` and `release_by_someone_other_than_the_lender_fails` failed.

## Devnet end to end: 4 scenarios, all passing

`npm run test:devnet` ([`scripts/devnet/escrow.e2e.ts`](../scripts/devnet/escrow.e2e.ts)) sends real transactions to the deployed program with the app's own client code, then runs the app's server check (`escrow.verify`) against each account:

- fund, then release: the deposit goes back to the borrower; Convex records `returned`;
- fund, a claim refused during the grace period (and one by the borrower), then a claim after it: Convex records `defaulted`;
- fund, a late claim refused once the reclaim window opens, then reclaim: Convex records `reclaimed`;
- a due time in the past refused by the program, and terms that differ from Convex's refused by `escrow.verify`.

## In the browser, on devnet (local app, 28 Nov)

With two members and two Phantom wallets:

| Step | Result |
|---|---|
| Link a wallet (signed nonce, checked server-side) | both members linked |
| List a tool with a 0.02 SOL deposit, request it, approve | loan `awaiting_deposit` with its terms |
| Deposit | [3mJLkbyc…aSpE](https://explorer.solana.com/tx/3mJLkbycRRnWJMHm3mmVUgneQTmQEx3LywtQEAHBAysjH575P5X8Xj4aqTRG7Y3KViSQogG7DpiNZrpmzdkaiSpE?cluster=devnet), loan `approved` |
| Confirm returned | [4bupKya5…arjwDz](https://explorer.solana.com/tx/4bupKya5PqRM4Uhn1CiQyJyw3NyMpzXvpvXNE8Mf1NQnbKUKM9G5i7ehVxyicDpjHDdxx1Lei1mChqfc2garjwDz?cluster=devnet), loan `returned` |
| Short-grace loan (`demo:shortLoan`): deposit | [44zt8xFv…fQ5849K](https://explorer.solana.com/tx/44zt8xFvzFKhTpmNpESGeGJZPh9J75XAUizGn8odqvecJzYkQxTwJixxxVgTTZKw9NxzNvwQQVkChdJw8fQ5849K?cluster=devnet) |
| Claim after the grace period (button counted down, then enabled) | [4BRZM2Kc…GAv7BRP](https://explorer.solana.com/tx/4BRZM2KcXvp5UinP6KZC6mVLaVHDsViCVwkkHZN56f9ev1uRmVAgF2ywX6Z9NkBTq6s36ii5Wb2DmaC1NGAv7BRP?cluster=devnet), loan `defaulted` |
| On-chain reputation | borrower: 1 returned, 1 defaulted; lender: 1 got back, 1 claimed |

## Web app: 690+ Vitest tests

`npm test`: the Convex functions (with `convex-test`), the loan state machine (every status, action and actor), wallet linking with real Ed25519 signatures, the escrow account layout and instruction data checked against the deployed program's IDL, the client's instruction building and error messages, the CSP (devnet RPC allowed) and the route protection.

## Rerunning

```bash
cd anchor && anchor test                 # WSL/Linux/macOS, Anchor 1.1.2
npm test                                 # the web app
E2E_LENDER_KEY=lender.json E2E_BORROWER_KEY=borrower.json npm run test:devnet
```
