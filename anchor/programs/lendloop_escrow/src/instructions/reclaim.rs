use anchor_lang::prelude::*;

use crate::{constants::*, error::EscrowError, state::Loan};

#[derive(Accounts)]
pub struct Reclaim<'info> {
    #[account(mut)]
    pub borrower: Signer<'info>,
    #[account(mut, has_one = borrower @ EscrowError::NotBorrower)]
    pub loan: Account<'info, Loan>,
}

pub fn handle_reclaim(ctx: Context<Reclaim>) -> Result<()> {
    let loan = &ctx.accounts.loan;
    require!(loan.state == STATE_FUNDED, EscrowError::NotFunded);
    let now = Clock::get()?.unix_timestamp;
    let reclaimable_after = loan
        .reclaimable_after()
        .ok_or(EscrowError::TimeOverflow)?;
    require!(now > reclaimable_after, EscrowError::ReclaimWindowActive);

    let amount = loan.amount;
    super::pay_out(
        &ctx.accounts.loan.to_account_info(),
        &ctx.accounts.borrower.to_account_info(),
        amount,
    )?;
    ctx.accounts.loan.state = STATE_RECLAIMED;
    msg!("Deposit of {} lamports reclaimed by the borrower", amount);
    Ok(())
}
