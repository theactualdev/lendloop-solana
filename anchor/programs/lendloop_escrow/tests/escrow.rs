//! LiteSVM tests for the escrow. Run with `anchor test` (it builds the .so
//! first, then runs `cargo test`).

use {
    anchor_lang::{
        error::ERROR_CODE_OFFSET,
        prelude::{Clock, Pubkey},
        solana_program::{instruction::Instruction, system_program},
        AccountDeserialize, InstructionData, Space, ToAccountMetas,
    },
    lendloop_escrow::{
        constants::*,
        error::EscrowError,
        state::Loan,
    },
    litesvm::LiteSVM,
    solana_keypair::Keypair,
    solana_message::{Message, VersionedMessage},
    solana_signer::Signer,
    solana_transaction::versioned::VersionedTransaction,
};

const SOL: u64 = 1_000_000_000;
const DEPOSIT: u64 = 50_000_000; // 0.05 SOL
const NOW: i64 = 1_795_000_000; // late 2026
const DAY: i64 = 86_400;
const DUE: i64 = NOW + 3 * DAY;
const GRACE: i64 = 3 * DAY;
const RECLAIM: i64 = 14 * DAY;

struct Env {
    svm: LiteSVM,
    lender: Keypair,
    borrower: Keypair,
    stranger: Keypair,
}

fn env() -> Env {
    let mut svm = LiteSVM::new();
    let bytes = include_bytes!(concat!(
        env!("CARGO_TARGET_TMPDIR"),
        "/../deploy/lendloop_escrow.so"
    ));
    svm.add_program(lendloop_escrow::id(), bytes).unwrap();
    let (lender, borrower, stranger) = (Keypair::new(), Keypair::new(), Keypair::new());
    for k in [&lender, &borrower, &stranger] {
        svm.airdrop(&k.pubkey(), 2 * SOL).unwrap();
    }
    let mut e = Env { svm, lender, borrower, stranger };
    e.set_time(NOW);
    e
}

fn seed(n: u8) -> [u8; 32] {
    [n; 32]
}

fn loan_pda(seed: &[u8; 32], borrower: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[LOAN_SEED, seed.as_ref(), borrower.as_ref()], &lendloop_escrow::id()).0
}

fn custom(err: EscrowError) -> String {
    format!("Custom({})", ERROR_CODE_OFFSET + err as u32)
}

impl Env {
    fn set_time(&mut self, ts: i64) {
        let mut clock: Clock = self.svm.get_sysvar();
        clock.unix_timestamp = ts;
        self.svm.set_sysvar(&clock);
    }

    /// Sends one instruction paid by the first signer. Returns the error's
    /// debug text on failure so tests can look for `Custom(<code>)`.
    fn send(&mut self, ix: Instruction, signers: &[&Keypair]) -> Result<(), String> {
        self.svm.expire_blockhash();
        let blockhash = self.svm.latest_blockhash();
        let msg = Message::new_with_blockhash(&[ix], Some(&signers[0].pubkey()), &blockhash);
        let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), signers).unwrap();
        self.svm
            .send_transaction(tx)
            .map(|_| ())
            .map_err(|e| format!("{:?} {:?}", e.err, e.meta.logs))
    }

    fn fund_ix(
        &self,
        seed: [u8; 32],
        borrower: &Pubkey,
        lender: &Pubkey,
        amount: u64,
        due_ts: i64,
        grace_secs: i64,
        reclaim_secs: i64,
    ) -> Instruction {
        Instruction::new_with_bytes(
            lendloop_escrow::id(),
            &lendloop_escrow::instruction::CreateAndFund {
                loan_seed: seed,
                amount,
                due_ts,
                grace_secs,
                reclaim_secs,
            }
            .data(),
            lendloop_escrow::accounts::CreateAndFund {
                borrower: *borrower,
                lender: *lender,
                loan: loan_pda(&seed, borrower),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        )
    }

    /// Funds the standard loan: DEPOSIT, due in 3 days, 3-day grace, 14-day reclaim.
    fn fund(&mut self, seed: [u8; 32]) -> Pubkey {
        let ix = self.fund_ix(
            seed,
            &self.borrower.pubkey(),
            &self.lender.pubkey(),
            DEPOSIT,
            DUE,
            GRACE,
            RECLAIM,
        );
        let borrower = self.borrower.insecure_clone();
        self.send(ix, &[&borrower]).expect("fund");
        loan_pda(&seed, &borrower.pubkey())
    }

    fn release_ix(&self, loan: Pubkey, lender: &Pubkey, borrower: &Pubkey) -> Instruction {
        Instruction::new_with_bytes(
            lendloop_escrow::id(),
            &lendloop_escrow::instruction::Release {}.data(),
            lendloop_escrow::accounts::Release {
                lender: *lender,
                borrower: *borrower,
                loan,
            }
            .to_account_metas(None),
        )
    }

    fn claim_ix(&self, loan: Pubkey, lender: &Pubkey) -> Instruction {
        Instruction::new_with_bytes(
            lendloop_escrow::id(),
            &lendloop_escrow::instruction::ClaimOverdue {}.data(),
            lendloop_escrow::accounts::ClaimOverdue { lender: *lender, loan }
                .to_account_metas(None),
        )
    }

    fn reclaim_ix(&self, loan: Pubkey, borrower: &Pubkey) -> Instruction {
        Instruction::new_with_bytes(
            lendloop_escrow::id(),
            &lendloop_escrow::instruction::Reclaim {}.data(),
            lendloop_escrow::accounts::Reclaim { borrower: *borrower, loan }
                .to_account_metas(None),
        )
    }

    fn loan(&self, loan: &Pubkey) -> Loan {
        let account = self.svm.get_account(loan).expect("loan account exists");
        let mut data: &[u8] = &account.data;
        Loan::try_deserialize(&mut data).unwrap()
    }

    fn lamports(&self, key: &Pubkey) -> u64 {
        self.svm.get_account(key).map(|a| a.lamports).unwrap_or(0)
    }

    fn rent(&self) -> u64 {
        self.svm.minimum_balance_for_rent_exemption(8 + Loan::INIT_SPACE)
    }

    fn release(&mut self, loan: Pubkey) -> Result<(), String> {
        let ix = self.release_ix(loan, &self.lender.pubkey(), &self.borrower.pubkey());
        let lender = self.lender.insecure_clone();
        self.send(ix, &[&lender])
    }

    fn claim(&mut self, loan: Pubkey) -> Result<(), String> {
        let ix = self.claim_ix(loan, &self.lender.pubkey());
        let lender = self.lender.insecure_clone();
        self.send(ix, &[&lender])
    }

    fn reclaim(&mut self, loan: Pubkey) -> Result<(), String> {
        let ix = self.reclaim_ix(loan, &self.borrower.pubkey());
        let borrower = self.borrower.insecure_clone();
        self.send(ix, &[&borrower])
    }
}

// ---------------------------------------------------------------- layout

#[test]
fn loan_account_is_106_bytes_with_parties_at_offsets_8_and_40() {
    let mut e = env();
    let pda = e.fund(seed(1));
    let account = e.svm.get_account(&pda).unwrap();
    assert_eq!(account.data.len(), 106);
    assert_eq!(account.owner, lendloop_escrow::id());
    assert_eq!(&account.data[8..40], e.lender.pubkey().as_ref());
    assert_eq!(&account.data[40..72], e.borrower.pubkey().as_ref());
    // state byte comes after amount, due_ts, grace_secs and reclaim_secs
    assert_eq!(account.data[104], STATE_FUNDED);
}

// ---------------------------------------------------------------- happy paths

#[test]
fn fund_records_the_loan_and_holds_the_deposit() {
    let mut e = env();
    let before = e.lamports(&e.borrower.pubkey());
    let pda = e.fund(seed(1));
    let loan = e.loan(&pda);
    assert_eq!(loan.lender, e.lender.pubkey());
    assert_eq!(loan.borrower, e.borrower.pubkey());
    assert_eq!(loan.amount, DEPOSIT);
    assert_eq!(loan.due_ts, DUE);
    assert_eq!(loan.grace_secs, GRACE);
    assert_eq!(loan.reclaim_secs, RECLAIM);
    assert_eq!(loan.state, STATE_FUNDED);
    assert_eq!(e.lamports(&pda), e.rent() + DEPOSIT);
    // the borrower paid the deposit, the rent and the fee
    assert!(before - e.lamports(&e.borrower.pubkey()) >= DEPOSIT + e.rent());
}

#[test]
fn fund_then_release_returns_the_deposit_and_keeps_the_account() {
    let mut e = env();
    let pda = e.fund(seed(1));
    let borrower_before = e.lamports(&e.borrower.pubkey());
    e.release(pda).expect("release");
    assert_eq!(e.loan(&pda).state, STATE_RELEASED);
    assert_eq!(e.lamports(&e.borrower.pubkey()), borrower_before + DEPOSIT);
    // only the deposit left: the account is still there and rent-exempt
    assert_eq!(e.lamports(&pda), e.rent());
}

#[test]
fn release_works_even_after_the_loan_is_overdue() {
    let mut e = env();
    let pda = e.fund(seed(1));
    e.set_time(DUE + GRACE + 1);
    e.release(pda).expect("release");
    assert_eq!(e.loan(&pda).state, STATE_RELEASED);
}

#[test]
fn fund_then_claim_after_grace_pays_the_lender() {
    let mut e = env();
    let pda = e.fund(seed(1));
    let lender_before = e.lamports(&e.lender.pubkey());
    e.set_time(DUE + GRACE + 1);
    e.claim(pda).expect("claim");
    assert_eq!(e.loan(&pda).state, STATE_CLAIMED);
    // the lender paid the fee for this transaction
    let gained = e.lamports(&e.lender.pubkey()) - lender_before;
    assert!(gained > DEPOSIT - 10_000 && gained <= DEPOSIT, "gained {gained}");
    assert_eq!(e.lamports(&pda), e.rent());
}

#[test]
fn claim_is_allowed_up_to_the_last_second_of_the_window() {
    let mut e = env();
    let pda = e.fund(seed(1));
    e.set_time(DUE + GRACE + RECLAIM);
    e.claim(pda).expect("claim at the window's last second");
    assert_eq!(e.loan(&pda).state, STATE_CLAIMED);
}

#[test]
fn fund_then_reclaim_after_the_window_returns_the_deposit() {
    let mut e = env();
    let pda = e.fund(seed(1));
    let borrower_before = e.lamports(&e.borrower.pubkey());
    e.set_time(DUE + GRACE + RECLAIM + 1);
    e.reclaim(pda).expect("reclaim");
    assert_eq!(e.loan(&pda).state, STATE_RECLAIMED);
    let gained = e.lamports(&e.borrower.pubkey()) - borrower_before;
    assert!(gained > DEPOSIT - 10_000 && gained <= DEPOSIT, "gained {gained}");
    assert_eq!(e.lamports(&pda), e.rent());
}

#[test]
fn zero_grace_and_reclaim_make_claim_then_reclaim_possible_right_after_due() {
    let mut e = env();
    let s = seed(7);
    let ix = e.fund_ix(s, &e.borrower.pubkey(), &e.lender.pubkey(), DEPOSIT, NOW + 60, 0, 0);
    let borrower = e.borrower.insecure_clone();
    e.send(ix, &[&borrower]).expect("fund");
    e.set_time(NOW + 61);
    let pda = loan_pda(&s, &e.borrower.pubkey());
    e.reclaim(pda).expect("reclaim right after due when both periods are 0");
}

// ---------------------------------------------------------------- funding failures

#[test]
fn fund_with_a_due_time_in_the_past_fails() {
    let mut e = env();
    let borrower = e.borrower.insecure_clone();
    for due in [NOW - 1, NOW] {
        let ix = e.fund_ix(seed(1), &e.borrower.pubkey(), &e.lender.pubkey(), DEPOSIT, due, GRACE, RECLAIM);
        let err = e.send(ix, &[&borrower]).unwrap_err();
        assert!(err.contains(&custom(EscrowError::DueInPast)), "{err}");
    }
}

#[test]
fn fund_with_negative_periods_fails() {
    let mut e = env();
    let borrower = e.borrower.insecure_clone();
    for (grace, reclaim) in [(-1, RECLAIM), (GRACE, -1)] {
        let ix = e.fund_ix(seed(1), &e.borrower.pubkey(), &e.lender.pubkey(), DEPOSIT, DUE, grace, reclaim);
        let err = e.send(ix, &[&borrower]).unwrap_err();
        assert!(err.contains(&custom(EscrowError::NegativePeriod)), "{err}");
    }
}

#[test]
fn fund_with_overflowing_periods_fails() {
    let mut e = env();
    let borrower = e.borrower.insecure_clone();
    let ix = e.fund_ix(seed(1), &e.borrower.pubkey(), &e.lender.pubkey(), DEPOSIT, DUE, i64::MAX, 1);
    let err = e.send(ix, &[&borrower]).unwrap_err();
    assert!(err.contains(&custom(EscrowError::TimeOverflow)), "{err}");
}

#[test]
fn fund_with_zero_deposit_fails() {
    let mut e = env();
    let borrower = e.borrower.insecure_clone();
    let ix = e.fund_ix(seed(1), &e.borrower.pubkey(), &e.lender.pubkey(), 0, DUE, GRACE, RECLAIM);
    let err = e.send(ix, &[&borrower]).unwrap_err();
    assert!(err.contains(&custom(EscrowError::ZeroAmount)), "{err}");
}

#[test]
fn fund_lending_to_yourself_fails() {
    let mut e = env();
    let borrower = e.borrower.insecure_clone();
    let ix = e.fund_ix(seed(1), &e.borrower.pubkey(), &e.borrower.pubkey(), DEPOSIT, DUE, GRACE, RECLAIM);
    let err = e.send(ix, &[&borrower]).unwrap_err();
    assert!(err.contains(&custom(EscrowError::SameParty)), "{err}");
}

#[test]
fn the_same_loan_seed_cannot_be_funded_twice() {
    let mut e = env();
    e.fund(seed(1));
    let ix = e.fund_ix(seed(1), &e.borrower.pubkey(), &e.lender.pubkey(), DEPOSIT, DUE, GRACE, RECLAIM);
    let borrower = e.borrower.insecure_clone();
    assert!(e.send(ix, &[&borrower]).is_err());
}

#[test]
fn someone_else_funding_the_same_seed_gets_a_different_address() {
    let mut e = env();
    // The stranger funds "loan 1" naming themselves as borrower...
    let stranger = e.stranger.insecure_clone();
    let ix = e.fund_ix(seed(1), &stranger.pubkey(), &e.lender.pubkey(), 1, DUE, 0, 0);
    e.send(ix, &[&stranger]).expect("stranger's own loan account");
    // ...which leaves the real borrower's address for loan 1 free.
    let pda = e.fund(seed(1));
    assert_ne!(pda, loan_pda(&seed(1), &stranger.pubkey()));
    assert_eq!(e.loan(&pda).borrower, e.borrower.pubkey());
}

// ---------------------------------------------------------------- release failures

#[test]
fn release_by_someone_other_than_the_lender_fails() {
    let mut e = env();
    let pda = e.fund(seed(1));
    for signer in [e.stranger.insecure_clone(), e.borrower.insecure_clone()] {
        let ix = e.release_ix(pda, &signer.pubkey(), &e.borrower.pubkey());
        let err = e.send(ix, &[&signer]).unwrap_err();
        assert!(err.contains(&custom(EscrowError::NotLender)), "{err}");
    }
    assert_eq!(e.loan(&pda).state, STATE_FUNDED);
}

#[test]
fn release_to_an_account_other_than_the_borrower_fails() {
    let mut e = env();
    let pda = e.fund(seed(1));
    let ix = e.release_ix(pda, &e.lender.pubkey(), &e.stranger.pubkey());
    let lender = e.lender.insecure_clone();
    let err = e.send(ix, &[&lender]).unwrap_err();
    assert!(err.contains(&custom(EscrowError::NotBorrower)), "{err}");
}

#[test]
fn release_twice_fails() {
    let mut e = env();
    let pda = e.fund(seed(1));
    e.release(pda).expect("first release");
    let err = e.release(pda).unwrap_err();
    assert!(err.contains(&custom(EscrowError::NotFunded)), "{err}");
}

// ---------------------------------------------------------------- claim failures

#[test]
fn claim_before_the_grace_period_ends_fails() {
    let mut e = env();
    let pda = e.fund(seed(1));
    for t in [NOW, DUE, DUE + GRACE] {
        e.set_time(t);
        let err = e.claim(pda).unwrap_err();
        assert!(err.contains(&custom(EscrowError::GracePeriodActive)), "at {t}: {err}");
    }
    assert_eq!(e.loan(&pda).state, STATE_FUNDED);
}

#[test]
fn claim_by_someone_other_than_the_lender_fails() {
    let mut e = env();
    let pda = e.fund(seed(1));
    e.set_time(DUE + GRACE + 1);
    let stranger = e.stranger.insecure_clone();
    let ix = e.claim_ix(pda, &stranger.pubkey());
    let err = e.send(ix, &[&stranger]).unwrap_err();
    assert!(err.contains(&custom(EscrowError::NotLender)), "{err}");
}

#[test]
fn claim_after_release_fails() {
    let mut e = env();
    let pda = e.fund(seed(1));
    e.release(pda).expect("release");
    e.set_time(DUE + GRACE + 1);
    let err = e.claim(pda).unwrap_err();
    assert!(err.contains(&custom(EscrowError::NotFunded)), "{err}");
}

#[test]
fn claim_after_the_reclaim_window_opens_fails() {
    let mut e = env();
    let pda = e.fund(seed(1));
    e.set_time(DUE + GRACE + RECLAIM + 1);
    let err = e.claim(pda).unwrap_err();
    assert!(err.contains(&custom(EscrowError::ClaimWindowClosed)), "{err}");
}

// ---------------------------------------------------------------- reclaim failures

#[test]
fn reclaim_before_the_window_ends_fails() {
    let mut e = env();
    let pda = e.fund(seed(1));
    for t in [NOW, DUE + GRACE + 1, DUE + GRACE + RECLAIM] {
        e.set_time(t);
        let err = e.reclaim(pda).unwrap_err();
        assert!(err.contains(&custom(EscrowError::ReclaimWindowActive)), "at {t}: {err}");
    }
    assert_eq!(e.loan(&pda).state, STATE_FUNDED);
}

#[test]
fn reclaim_by_someone_other_than_the_borrower_fails() {
    let mut e = env();
    let pda = e.fund(seed(1));
    e.set_time(DUE + GRACE + RECLAIM + 1);
    for signer in [e.stranger.insecure_clone(), e.lender.insecure_clone()] {
        let ix = e.reclaim_ix(pda, &signer.pubkey());
        let err = e.send(ix, &[&signer]).unwrap_err();
        assert!(err.contains(&custom(EscrowError::NotBorrower)), "{err}");
    }
}

#[test]
fn reclaim_after_claim_fails() {
    let mut e = env();
    let pda = e.fund(seed(1));
    e.set_time(DUE + GRACE + 1);
    e.claim(pda).expect("claim");
    e.set_time(DUE + GRACE + RECLAIM + 1);
    let err = e.reclaim(pda).unwrap_err();
    assert!(err.contains(&custom(EscrowError::NotFunded)), "{err}");
}
