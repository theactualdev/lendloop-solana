use anchor_lang::prelude::*;

/// Loan accounts live at `[LOAN_SEED, sha256(convex loan id), borrower]`.
#[constant]
pub const LOAN_SEED: &[u8] = b"loan";

/// `Loan.state` values.
#[constant]
pub const STATE_FUNDED: u8 = 0;
#[constant]
pub const STATE_RELEASED: u8 = 1;
#[constant]
pub const STATE_CLAIMED: u8 = 2;
#[constant]
pub const STATE_RECLAIMED: u8 = 3;
