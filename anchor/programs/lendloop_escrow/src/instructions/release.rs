use anchor_lang::prelude::*;

use crate::{constants::*, error::EscrowError, state::Loan};

#[derive(Accounts)]
pub struct Release<'info> {
    pub lender: Signer<'info>,
    /// CHECK: must be the loan's borrower (`has_one` below); receives the deposit.
    #[account(mut)]
    pub borrower: UncheckedAccount<'info>,
    #[account(
        mut,
        has_one = lender @ EscrowError::NotLender,
        has_one = borrower @ EscrowError::NotBorrower
    )]
    pub loan: Account<'info, Loan>,
}

pub fn handle_release(ctx: Context<Release>) -> Result<()> {
    require!(
        ctx.accounts.loan.state == STATE_FUNDED,
        EscrowError::NotFunded
    );
    let amount = ctx.accounts.loan.amount;
    super::pay_out(
        &ctx.accounts.loan.to_account_info(),
        &ctx.accounts.borrower.to_account_info(),
        amount,
    )?;
    ctx.accounts.loan.state = STATE_RELEASED;
    msg!("Deposit of {} lamports released to the borrower", amount);
    Ok(())
}
