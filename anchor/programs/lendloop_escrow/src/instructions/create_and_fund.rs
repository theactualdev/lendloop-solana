use anchor_lang::prelude::*;

use crate::{constants::*, error::EscrowError, state::Loan};

#[derive(Accounts)]
#[instruction(loan_seed: [u8; 32])]
pub struct CreateAndFund<'info> {
    #[account(mut)]
    pub borrower: Signer<'info>,
    /// CHECK: only recorded. The app checks it against the lender of the
    /// loan in its database before treating the loan as funded.
    pub lender: UncheckedAccount<'info>,
    #[account(
        init,
        payer = borrower,
        space = 8 + Loan::INIT_SPACE,
        // The borrower is part of the address, so nobody else can take a loan's
        // address by funding it first with other terms.
        seeds = [LOAN_SEED, loan_seed.as_ref(), borrower.key().as_ref()],
        bump
    )]
    pub loan: Account<'info, Loan>,
    pub system_program: Program<'info, System>,
}

pub fn handle_create_and_fund(
    ctx: Context<CreateAndFund>,
    _loan_seed: [u8; 32],
    amount: u64,
    due_ts: i64,
    grace_secs: i64,
    reclaim_secs: i64,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(amount > 0, EscrowError::ZeroAmount);
    require!(due_ts > now, EscrowError::DueInPast);
    require!(
        grace_secs >= 0 && reclaim_secs >= 0,
        EscrowError::NegativePeriod
    );
    require_keys_neq!(
        ctx.accounts.lender.key(),
        ctx.accounts.borrower.key(),
        EscrowError::SameParty
    );

    let loan = &mut ctx.accounts.loan;
    loan.lender = ctx.accounts.lender.key();
    loan.borrower = ctx.accounts.borrower.key();
    loan.amount = amount;
    loan.due_ts = due_ts;
    loan.grace_secs = grace_secs;
    loan.reclaim_secs = reclaim_secs;
    loan.state = STATE_FUNDED;
    loan.bump = ctx.bumps.loan;
    require!(
        loan.reclaimable_after().is_some(),
        EscrowError::TimeOverflow
    );

    let cpi_accounts = anchor_lang::system_program::Transfer {
        from: ctx.accounts.borrower.to_account_info(),
        to: ctx.accounts.loan.to_account_info(),
    };
    let cpi_ctx = CpiContext::new(anchor_lang::system_program::ID, cpi_accounts);
    anchor_lang::system_program::transfer(cpi_ctx, amount)?;

    msg!("Loan funded with {} lamports", amount);
    Ok(())
}
