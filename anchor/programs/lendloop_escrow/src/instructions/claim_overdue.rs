use anchor_lang::prelude::*;

use crate::{constants::*, error::EscrowError, state::Loan};

#[derive(Accounts)]
pub struct ClaimOverdue<'info> {
    #[account(mut)]
    pub lender: Signer<'info>,
    #[account(mut, has_one = lender @ EscrowError::NotLender)]
    pub loan: Account<'info, Loan>,
}

pub fn handle_claim_overdue(ctx: Context<ClaimOverdue>) -> Result<()> {
    let loan = &ctx.accounts.loan;
    require!(loan.state == STATE_FUNDED, EscrowError::NotFunded);
    let now = Clock::get()?.unix_timestamp;
    let claimable_after = loan.claimable_after().ok_or(EscrowError::TimeOverflow)?;
    let reclaimable_after = loan
        .reclaimable_after()
        .ok_or(EscrowError::TimeOverflow)?;
    require!(now > claimable_after, EscrowError::GracePeriodActive);
    // The lender's right to claim ends where the borrower's reclaim begins.
    require!(now <= reclaimable_after, EscrowError::ClaimWindowClosed);

    let amount = loan.amount;
    super::pay_out(
        &ctx.accounts.loan.to_account_info(),
        &ctx.accounts.lender.to_account_info(),
        amount,
    )?;
    ctx.accounts.loan.state = STATE_CLAIMED;
    msg!("Overdue deposit of {} lamports claimed by the lender", amount);
    Ok(())
}
