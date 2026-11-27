use anchor_lang::prelude::*;

/// One loan's escrow. 8 (discriminator) + 98 = 106 bytes, never closed.
///
/// The field order is part of the public layout: reputation reads filter on
/// `lender` at offset 8 and `borrower` at offset 40 with `memcmp`.
#[account]
#[derive(InitSpace)]
pub struct Loan {
    pub lender: Pubkey,
    pub borrower: Pubkey,
    /// Deposit in lamports. The account also holds its own rent, which never
    /// leaves it.
    pub amount: u64,
    /// Unix seconds. The loan is overdue after this.
    pub due_ts: i64,
    pub grace_secs: i64,
    pub reclaim_secs: i64,
    /// One of the `STATE_*` constants.
    pub state: u8,
    pub bump: u8,
}

impl Loan {
    /// The lender may claim after this time.
    pub fn claimable_after(&self) -> Option<i64> {
        self.due_ts.checked_add(self.grace_secs)
    }

    /// The borrower may reclaim after this time.
    pub fn reclaimable_after(&self) -> Option<i64> {
        self.claimable_after()?.checked_add(self.reclaim_secs)
    }
}
