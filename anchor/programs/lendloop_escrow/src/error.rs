use anchor_lang::prelude::*;

#[error_code]
pub enum EscrowError {
    #[msg("The deposit must be more than zero")]
    ZeroAmount,
    #[msg("The due time must be in the future")]
    DueInPast,
    #[msg("Grace and reclaim periods can't be negative")]
    NegativePeriod,
    #[msg("Due time plus grace and reclaim periods overflows")]
    TimeOverflow,
    #[msg("The lender and the borrower must be different wallets")]
    SameParty,
    #[msg("Only this loan's lender can do that")]
    NotLender,
    #[msg("Only this loan's borrower can do that")]
    NotBorrower,
    #[msg("The loan is not funded: it was already released, claimed or reclaimed")]
    NotFunded,
    #[msg("The grace period has not ended yet")]
    GracePeriodActive,
    #[msg("The lender's claim window has not ended yet")]
    ReclaimWindowActive,
    #[msg("The lender's claim window has ended; only the borrower can reclaim now")]
    ClaimWindowClosed,
}
