//! LendLoop deposit escrow.
//!
//! A borrower locks a deposit in a `Loan` account when a lender approves their
//! request. The lender releases it back on return, or claims it once the loan
//! is overdue past a grace period. If the lender does neither within the
//! reclaim window after the grace period, the borrower can take it back.
//! Loan accounts are never closed, so every outcome stays readable on-chain.

pub mod constants;
pub mod error;
pub mod instructions;
pub mod state;

use anchor_lang::prelude::*;

pub use constants::*;
pub use instructions::*;
pub use state::*;

declare_id!("GYq3k646oa2rDHHiC6oAZvbcX5S8JwMoG2R1PS8C9q3G");

#[program]
pub mod lendloop_escrow {
    use super::*;

    /// Signed by the borrower. Creates the loan account (the borrower pays its
    /// rent) and moves `amount` lamports into it.
    pub fn create_and_fund(
        ctx: Context<CreateAndFund>,
        loan_seed: [u8; 32],
        amount: u64,
        due_ts: i64,
        grace_secs: i64,
        reclaim_secs: i64,
    ) -> Result<()> {
        crate::instructions::create_and_fund::handle_create_and_fund(
            ctx,
            loan_seed,
            amount,
            due_ts,
            grace_secs,
            reclaim_secs,
        )
    }

    /// Signed by the lender: the tool came back, so the deposit goes back to
    /// the borrower.
    pub fn release(ctx: Context<Release>) -> Result<()> {
        crate::instructions::release::handle_release(ctx)
    }

    /// Signed by the lender, once `now > due_ts + grace_secs` and until the
    /// reclaim window opens (`now <= due_ts + grace_secs + reclaim_secs`): the
    /// deposit goes to the lender.
    pub fn claim_overdue(ctx: Context<ClaimOverdue>) -> Result<()> {
        crate::instructions::claim_overdue::handle_claim_overdue(ctx)
    }

    /// Signed by the borrower, once `now > due_ts + grace_secs + reclaim_secs`
    /// and the lender has neither released nor claimed: the deposit goes back
    /// to the borrower.
    pub fn reclaim(ctx: Context<Reclaim>) -> Result<()> {
        crate::instructions::reclaim::handle_reclaim(ctx)
    }
}
