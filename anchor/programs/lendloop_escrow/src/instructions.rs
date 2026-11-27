pub mod claim_overdue;
pub mod create_and_fund;
pub mod reclaim;
pub mod release;

pub use claim_overdue::*;
pub use create_and_fund::*;
pub use reclaim::*;
pub use release::*;

use anchor_lang::prelude::*;

/// Moves `amount` lamports out of a program-owned account that holds data.
/// `system_program::transfer` can't debit such an account, so debit and
/// credit directly. Only the deposit leaves; the rent stays, so the loan
/// account stays rent-exempt.
pub(crate) fn pay_out<'info>(
    from: &AccountInfo<'info>,
    to: &AccountInfo<'info>,
    amount: u64,
) -> Result<()> {
    from.sub_lamports(amount)?;
    to.add_lamports(amount)?;
    Ok(())
}
