// Triggering rebuild
#![no_std]
//! CommitLabs Escrow Contract

//!
//! Implements the on-chain escrow lifecycle backing CommitLabs liquidity
//! commitments. A commitment locks a depositor's assets for a fixed duration
//! under a chosen risk profile (Safe / Balanced / Aggressive). Funds are held
//! in escrow until the commitment matures (release), is exited early (refund
//! minus penalty), or is disputed (frozen pending resolution).
//!
//! Lifecycle:
//!   create_commitment -> {fund_escrow | cancel_commitment}
//!   fund_escrow -> {release | refund | dispute -> resolve_dispute}
//!
//! This contract mirrors the methods the backend service layer
//! (`src/lib/backend/services/contracts.ts`) expects to call: `create_commitment`,
//! `fund_escrow`, `release`, `refund`, and `dispute`.

#[cfg(test)]
mod test_release;

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, Address, BytesN, Env, Map, String, Symbol,
    Vec,
};

// Configuration constants for escrow contract
// Number of seconds in a day used for maturity calculation.
pub const SECONDS_PER_DAY: u64 = 86_400;

/// Maximum time a commitment may remain unfunded after creation.
pub const FUNDING_WINDOW_SECONDS: u64 = 7 * SECONDS_PER_DAY;

/// Ownership transfer offer expiry period (7 days).
pub const TRANSFER_EXPIRY_SECONDS: u64 = 7 * SECONDS_PER_DAY;

/// Upper bound for commitment amount enforced by `create_commitment`.
/// Aligns with backend `CommitmentLimits.max_amount`.
pub const MAX_AMOUNT: i128 = 1_000_000_000_000;

/// Upper bound for commitment duration (in days) enforced by `create_commitment`.
/// Aligns with backend `CommitmentLimits.max_duration_days`.
pub const MAX_DURATION_DAYS: u32 = 365;

/// Upper bound for penalty basis points (10_000 = 100%).
pub const MAX_PENALTY_BPS: u32 = 10_000;

/// Minimum amount that may be withdrawn via `refund_partial` (10_000_000 = 1 XLM at 7 decimals).
pub const MIN_PARTIAL_WITHDRAWAL: i128 = 10_000_000;

/// Minimum principal that must remain in a commitment after `refund_partial` unless fully withdrawn (10_000_000 = 1 XLM at 7 decimals).
pub const MIN_REMAINING_PRINCIPAL: i128 = 10_000_000;

/// Maximum byte length of a dispute reason string.
/// Matches `MAX_DISPUTE_REASON` in `src/lib/soroban/dispute.ts`.
pub const MAX_DISPUTE_REASON_BYTES: u32 = 1000;

/// Bound full-record owner reads so a single query does not exceed Soroban
/// simulation/result size limits.
const MAX_USER_COMMITMENTS_READ: u32 = 100;

/// Maximum number of full `Commitment` records returned by a single paginated
/// `get_user_commitments_page` read. Capped at 25 because each `Commitment`
/// includes two `Address`es, `i128`/`u64` fields, enums, and a metadata `Map`;
/// 25 records stay comfortably within Soroban's simulation return-size and
/// instruction/read-entry budgets while cutting dashboard RPC calls by 25x.
pub const MAX_USER_COMMITMENTS_PAGE_LIMIT: u32 = 25;

/// Maximum number of owner commitment ids returned by a single paginated read.
const MAX_OWNER_COMMITMENTS_PAGE_LIMIT: u32 = 100;

/// Maximum number of open dispute ids returned by a single paginated read.
const MAX_OPEN_DISPUTES_PAGE_LIMIT: u32 = 100;

/// Maximum number of attestation records retained per commitment.
///
/// The stored history acts as a ring buffer: once this many records exist the
/// oldest record is dropped before the newest one is appended. Lifetime totals
/// remain available through `get_attestation_count`.
pub const MAX_ATTESTATIONS_STORED: u32 = 64;

/// Maximum number of attestation records returned by a single paginated read.
pub const MAX_ATTESTATIONS_PAGE_LIMIT: u32 = 64;

/// Estimated seconds per ledger closure (Soroban mainnet average ~5s).
const ESTIMATED_LEDGER_SECONDS: u64 = 5;
/// Additional ledger buffer added to persistence TTL beyond commitment maturity.
const TTL_MATURITY_BUFFER_LEDGERS: u32 = 100;
/// Instance storage TTL threshold (ledgers) below which `bump_instance` extends it.
const INSTANCE_TTL_THRESHOLD: u32 = 500_000;
/// Instance storage TTL extension target (ledgers), clamped to the ledger max TTL.
const INSTANCE_TTL_EXTEND: u32 = 6_000_000;
/// Pending ownership transfer TTL threshold fraction of the expiry TTL target.
const PENDING_OWNER_TTL_THRESHOLD_DIVISOR: u32 = 2;

/// Storage keys for persistent contract state.
#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    /// Contract administrator (can resolve disputes, set token).
    Admin,
    /// The token (SAC) address used for all escrow transfers.
    Token,
    /// Monotonic counter used to mint new commitment ids.
    NextId,
    /// A single commitment record keyed by its id.
    Commitment(u64),
    /// List of commitment ids owned by an address.
    OwnerIndex(Address),
    /// Protocol fee recipient.
    FeeRecipient,
    /// On-chain yield pool balance used to pay matured release yield.
    YieldPool,
    /// Sum of `accrued_yield` promised to funded commitments and therefore not
    /// available for withdrawal. `YieldPool - ReservedYield` is the spendable
    /// (available) balance.
    ReservedYield,
    /// Persistent flag marking yield reserved at funding time; legacy instance
    /// flags are also honoured and cleared for existing deployments.
    Reserved(u64),
    /// Contract pause flag used to halt write operations and for emergency halts.
    Paused,
    /// Historical attestation records keyed by commitment id (bounded ring
    /// buffer, oldest first).
    Attestations(u64),
    /// Lifetime total number of attestations recorded per commitment id (never
    /// decremented when the ring buffer drops old records).
    AttestationCount(u64),
    /// Dispute record for a commitment, keyed by commitment id.
    Dispute(u64),
    /// Default penalty in basis points for each RiskProfile.
    DefaultPenalty(RiskProfile),
    /// Configurable penalty-free grace period before maturity, in seconds.
    GracePeriodSeconds,
    /// Compliance score threshold that auto-freezes funded commitments.
    ViolationThreshold,
    /// Authorised compliance attestor in the allowlist.
    Attestor(Address),
    /// Pending admin proposal awaiting acceptance.
    PendingAdmin,
    /// Pending ownership transfer for a commitment, keyed by commitment id.
    PendingOwner(u64),
    /// Index of commitment ids with pending ownership transfers addressed to a recipient.
    IncomingOffers(Address),
    /// List of commitment ids with currently open disputes.
    OpenDisputes,
}

/// Risk profile chosen at creation time. Determines the early-exit penalty
/// applied during `refund`.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RiskProfile {
    Safe,
    Balanced,
    Aggressive,
}

/// Lifecycle status of a commitment escrow.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum EscrowStatus {
    /// Created but not yet funded.
    Created,
    /// Funded and actively held in escrow.
    Funded,
    /// Matured and released to the owner.
    Released,
    /// Exited early; refunded minus penalty.
    Refunded,
    /// Under dispute; transfers are frozen.
    Disputed,
    /// Compliance score dropped below the violation threshold; transfers frozen until resolved.
    Violated,
    /// Unfunded commitment was cancelled by its owner or expired.
    Cancelled,
}

/// Categorized dispute reason enum. Enables efficient on-chain classification
/// and off-chain indexing of disputes by category.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DisputeReason {
    /// Actual value delivered did not match the promised or agreed value.
    ValueMismatch = 0,
    /// Reported compliance violation or attestation failure.
    NonCompliance = 1,
    /// Suspected fraudulent activity or unauthorized access.
    FraudSuspicion = 2,
    /// Operational failure or delivery failure.
    OperationalFailure = 3,
    /// Other reasons not covered by the above categories.
    Other = 4,
}

/// Dispute record: stores both the categorized reason and the free-form
/// reason string for audit and detailed context.
#[contracttype]
#[derive(Clone)]
pub struct DisputeRecord {
    /// Categorized reason for the dispute.
    pub reason_category: DisputeReason,
    /// Free-form reason string for detailed explanation and audit.
    pub reason_text: String,
    /// Timestamp when the dispute was opened.
    pub disputed_at: u64,
    /// Address that initiated the dispute (owner or admin).
    pub disputed_by: Address,
}

/// Historical compliance attestation stored against a commitment.
#[contracttype]
#[derive(Clone)]
pub struct AttestationRecord {
    pub attestor: Address,
    pub compliance_score: u32,
    pub timestamp: u64,
}

/// Pending ownership transfer for a commitment.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PendingTransfer {
    pub to: Address,
    pub expires_at: u64,
}

/// A single escrow / commitment record.
#[contracttype]
#[derive(Clone)]
pub struct Commitment {
    pub id: u64,
    pub owner: Address,
    pub asset: Address,
    pub amount: i128,
    pub accrued_yield: i128,
    pub risk: RiskProfile,
    pub status: EscrowStatus,
    /// Ledger timestamp (seconds) at which the commitment may be released.
    pub maturity: u64,
    /// Early-exit penalty in basis points (e.g. 200 = 2%).
    pub penalty_bps: u32,
    /// Compliance score 0..=100 recorded by the attestation engine.
    pub compliance_score: u32,
    pub created_at: u64,
    /// Arbitrary key-value metadata supplied at creation time (e.g. risk notes,
    /// off-chain context). Keys and values are both `String`. Empty by default.
    pub metadata: Map<String, String>,
}

/// Errors returned to the caller. Numeric codes are stable and surfaced by the
/// backend `normalizeContractError` mapper.
#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    NotFound = 3,
    Unauthorized = 4,
    InvalidAmount = 5,
    InvalidState = 6,
    NotMatured = 7,
    InvalidDuration = 8,
    PenaltyTooHigh = 9,
    /// Insufficient funds in the yield pool to satisfy a matured release.
    InsufficientYieldPool = 10,
    /// Contract is currently paused for emergency halt.
    Paused = 11,
    /// Asset does not match the configured escrow token.
    AssetMismatch = 12,
    /// Owner has insufficient balance to fund the commitment.
    InsufficientBalance = 13,
    /// Commitment is in a violated state and cannot be released.
    CommitmentViolated = 14,
    /// Provided wasm hash is invalid (e.g. zero hash).
    InvalidWasmHash = 15,
    /// The commitment's funding window has elapsed.
    FundingWindowExpired = 16,
    /// Yield reservation accounting invariant is broken (e.g. reserved balance
    /// cannot cover a commitment that was funded with a reservation).
    ReservedYieldInvariant = 17,
    /// Grace period exceeds the maximum lock duration.
    InvalidGracePeriod = 18,
    /// No pending admin proposal exists.
    NoPendingAdmin = 19,
    /// No pending ownership transfer exists for this commitment.
    NoPendingTransfer = 20,
    /// The ownership transfer offer has expired.
    TransferExpired = 21,
    /// Partial withdrawal amount or remaining principal is below minimum threshold.
    BelowMinimum = 22,
    /// Dispute reason exceeds `MAX_DISPUTE_REASON_BYTES`.
    ReasonTooLong = 23,
}

/// Result of an early exit commitment.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EarlyExitResult {
    pub exit_amount: i128,
    pub penalty_amount: i128,
    pub final_status: EscrowStatus,
}

/// Result of a matured settlement invoked by `settle_commitment`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SettlementResult {
    pub settlement_amount: i128,
    pub final_status: String,
}

/// Snapshot of yield-pool solvency.
///
/// `balance` is the total pool balance, `reserved` is the portion already
/// promised to funded commitments, and `available = balance - reserved` is what
/// the admin may withdraw or promise to new commitments.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct YieldPoolStatus {
    pub balance: i128,
    pub reserved: i128,
    pub available: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CreateCommitmentEventData {
    pub asset: Address,
    pub amount: i128,
    pub risk: RiskProfile,
    pub maturity: u64,
    pub penalty_bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FundEscrowEventData {
    pub asset: Address,
    pub amount: i128,
    pub risk: RiskProfile,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReleaseEventData {
    pub asset: Address,
    pub amount: i128,
    pub accrued_yield: i128,
    pub payout: i128,
    pub risk: RiskProfile,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RefundEventData {
    pub asset: Address,
    pub amount: i128,
    pub refunded_amount: i128,
    pub penalty: i128,
    pub risk: RiskProfile,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DisputeEventData {
    pub asset: Address,
    pub amount: i128,
    pub risk: RiskProfile,
    pub reason_category: DisputeReason,
    pub reason_text: String,
    pub disputed_by: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ResolveDisputeEventData {
    pub asset: Address,
    pub amount: i128,
    pub payout: i128,
    pub penalty: i128,
    pub risk: RiskProfile,
    pub release_to_owner: bool,
}

#[contract]
pub struct EscrowContract;

#[contractimpl]
#[allow(deprecated)] // `Events::publish` is deprecated in favor of the #[contractevent] macro; existing contract continues to use publish for off-chain indexer compatibility (see contracts/README.md)
impl EscrowContract {
    /// One-time initialization. Sets the admin, the escrow token, fee recipient,
    /// and default penalty rates for each risk profile.
    pub fn initialize(
        env: Env,
        admin: Address,
        token: Address,
        fee_recipient: Address,
        safe_default_penalty_bps: u32,
        balanced_default_penalty_bps: u32,
        aggressive_default_penalty_bps: u32,
    ) -> Result<(), Error> {
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(Error::AlreadyInitialized);
        }
        admin.require_auth();

        if safe_default_penalty_bps > MAX_PENALTY_BPS
            || balanced_default_penalty_bps > MAX_PENALTY_BPS
            || aggressive_default_penalty_bps > MAX_PENALTY_BPS
        {
            return Err(Error::PenaltyTooHigh);
        }

        Self::reject_self(&env, &fee_recipient)?;

        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage()
            .instance()
            .set(&DataKey::FeeRecipient, &fee_recipient);
        env.storage().instance().set(&DataKey::NextId, &0u64);

        env.storage().instance().set(
            &DataKey::DefaultPenalty(RiskProfile::Safe),
            &safe_default_penalty_bps,
        );
        env.storage().instance().set(
            &DataKey::DefaultPenalty(RiskProfile::Balanced),
            &balanced_default_penalty_bps,
        );
        env.storage().instance().set(
            &DataKey::DefaultPenalty(RiskProfile::Aggressive),
            &aggressive_default_penalty_bps,
        );
        env.storage()
            .instance()
            .set(&DataKey::GracePeriodSeconds, &0u64);
        Self::bump_instance(&env);

        Ok(())
    }

    /// Update the contract admin. Only the current admin may call this.
    ///
    /// # Behavior Change
    /// This function now initiates a two-step admin handover. It proposes the
    /// new admin, who must call `accept_admin()` to complete the transfer.
    /// The current admin remains in control until the proposal is accepted.
    ///
    /// # Authorization
    /// Only callable by: current admin
    ///
    /// # Errors
    /// - `NotInitialized` — contract not initialized
    /// - `Unauthorized` — caller is not the current admin
    pub fn set_admin(env: Env, new_admin: Address) -> Result<(), Error> {
        Self::propose_admin(env, new_admin)
    }

    /// Propose a new admin address. The proposal must be accepted by the
    /// proposed address before the admin changes.
    ///
    /// # Authorization
    /// Only callable by: current admin
    ///
    /// # Errors
    /// - `NotInitialized` — contract not initialized
    /// - `Unauthorized` — caller is not the current admin
    pub fn propose_admin(env: Env, new_admin: Address) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        let admin = Self::require_admin(&env)?;
        
        // Reject proposal to current admin (no-op)
        if admin == new_admin {
            return Ok(());
        }
        
        env.storage().instance().set(&DataKey::PendingAdmin, &new_admin);
        env.events().publish(
            (Symbol::new(&env, "admin_proposed"), admin),
            new_admin.clone(),
        );
        Ok(())
    }

    /// Accept a pending admin proposal. Must be called by the proposed admin.
    ///
    /// # Authorization
    /// Only callable by: pending admin
    ///
    /// # Errors
    /// - `NotInitialized` — contract not initialized
    /// - `NoPendingAdmin` — no pending admin proposal exists
    /// - `Unauthorized` — caller is not the pending admin
    pub fn accept_admin(env: Env) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        
        let pending: Address = env
            .storage()
            .instance()
            .get(&DataKey::PendingAdmin)
            .ok_or(Error::NoPendingAdmin)?;
        
        pending.require_auth();
        
        env.storage().instance().set(&DataKey::Admin, &pending);
        env.storage().instance().remove(&DataKey::PendingAdmin);
        
        env.events().publish(
            (Symbol::new(&env, "admin_accepted"), pending.clone()),
            pending.clone(),
        );
        Ok(())
    }

    /// Cancel a pending admin proposal.
    ///
    /// # Authorization
    /// Only callable by: current admin
    ///
    /// # Errors
    /// - `NotInitialized` — contract not initialized
    /// - `Unauthorized` — caller is not the current admin
    pub fn cancel_admin_proposal(env: Env) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        let admin = Self::require_admin(&env)?;
        
        env.storage().instance().remove(&DataKey::PendingAdmin);
        env.events().publish(
            (Symbol::new(&env, "admin_proposal_cancelled"), admin),
            (),
        );
        Ok(())
    }

    /// Get the current admin address.
    pub fn get_admin(env: Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialized)
    }

    /// Get the pending admin address, if any.
    pub fn get_pending_admin(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::PendingAdmin)
    }

    /// Update the fee recipient. Only the current admin may call this.
    ///
    /// # Authorization
    /// Only callable by: admin
    ///
    /// # Errors
    /// - `NotInitialized` — contract not initialized
    /// - `Unauthorized` — caller is not the current admin, or `new_fee_recipient`
    ///   is the contract's own address
    pub fn set_fee_recipient(env: Env, new_fee_recipient: Address) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        let admin = Self::require_admin(&env)?;
        Self::reject_self(&env, &new_fee_recipient)?;
        env.storage()
            .instance()
            .set(&DataKey::FeeRecipient, &new_fee_recipient);
        env.events().publish(
            (Symbol::new(&env, "set_fee_recipient"), admin),
            new_fee_recipient,
        );
        Ok(())
    }

    /// Pause contract writes. Admin only.
    pub fn pause(env: Env) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        let admin = Self::require_admin(&env)?;
        env.storage().instance().set(&DataKey::Paused, &true);
        env.events()
            .publish((Symbol::new(&env, "pause"), admin), ());
        Ok(())
    }

    /// Resume contract writes after an emergency pause. Admin only.
    pub fn unpause(env: Env) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        let admin = Self::require_admin(&env)?;
        env.storage().instance().set(&DataKey::Paused, &false);
        env.events()
            .publish((Symbol::new(&env, "unpause"), admin), ());
        Ok(())
    }

    /// Return whether the contract is currently paused.
    pub fn is_paused(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::Paused)
            .unwrap_or(false)
    }

    /// Create a new (unfunded) commitment escrow. Returns the new commitment id.
    pub fn create_commitment(
        env: Env,
        owner: Address,
        asset: Address,
        amount: i128,
        risk: RiskProfile,
        duration_days: u32,
        penalty_bps: u32,
        metadata: Map<String, String>,
    ) -> Result<u64, Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        Self::require_not_paused(&env)?;
        owner.require_auth();

        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if amount > MAX_AMOUNT {
            return Err(Error::InvalidAmount);
        }
        if duration_days == 0 {
            return Err(Error::InvalidDuration);
        }
        if duration_days > MAX_DURATION_DAYS {
            return Err(Error::InvalidDuration);
        }
        if penalty_bps > MAX_PENALTY_BPS {
            return Err(Error::PenaltyTooHigh);
        }

        let id = Self::next_id(&env);
        let now = env.ledger().timestamp();
        let maturity = now
            .checked_add(
                u64::from(duration_days)
                    .checked_mul(SECONDS_PER_DAY)
                    .ok_or(Error::InvalidDuration)?,
            )
            .ok_or(Error::InvalidDuration)?;
        let accrued_yield = Self::calculate_accrued_yield(amount, duration_days, risk);

        let commitment = Commitment {
            id,
            owner: owner.clone(),
            asset,
            amount,
            accrued_yield,
            risk,
            status: EscrowStatus::Created,
            maturity,
            penalty_bps,
            compliance_score: 100,
            created_at: now,
            metadata,
        };

        Self::save(&env, &commitment);
        Self::index_owner(&env, &owner, id);

        env.events().publish(
            (Symbol::new(&env, "create_commitment"), owner),
            (id, amount, maturity),
        );
        Ok(id)
    }

    /// Create a new (unfunded) commitment using the default penalty for the risk profile.
    ///
    /// Inherits `penalty_bps` from the risk profile defaults configured at
    /// initialization time. Use `create_commitment()` for an explicit override.
    pub fn create_commitment_default(
        env: Env,
        owner: Address,
        asset: Address,
        amount: i128,
        risk: RiskProfile,
        duration_days: u32,
    ) -> Result<u64, Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        Self::require_not_paused(&env)?;
        owner.require_auth();

        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if duration_days == 0 {
            return Err(Error::InvalidDuration);
        }

        let penalty_bps = Self::get_default_penalty_internal(&env, risk)?;

        let id = Self::next_id(&env);
        let now = env.ledger().timestamp();
        let duration_seconds = u64::from(duration_days)
            .checked_mul(SECONDS_PER_DAY)
            .ok_or(Error::InvalidDuration)?;
        let maturity = now
            .checked_add(duration_seconds)
            .ok_or(Error::InvalidDuration)?;

        let accrued_yield = Self::calculate_accrued_yield(amount, duration_days, risk);
        let commitment = Commitment {
            id,
            owner: owner.clone(),
            asset,
            amount,
            accrued_yield,
            risk,
            status: EscrowStatus::Created,
            maturity,
            penalty_bps,
            compliance_score: 100,
            created_at: now,
            metadata: Map::new(&env),
        };

        Self::save(&env, &commitment);
        Self::index_owner(&env, &owner, id);

        Self::publish_commitment_event(
            &env,
            "create_commitment",
            &commitment,
            CreateCommitmentEventData {
                asset: commitment.asset.clone(),
                amount: commitment.amount,
                risk: commitment.risk,
                maturity: commitment.maturity,
                penalty_bps: commitment.penalty_bps,
            },
        );
        Ok(id)
    }

    /// Alias for `create_commitment_default`. Provided for backward compatibility.
    pub fn create_commitment_with_default(
        env: Env,
        owner: Address,
        asset: Address,
        amount: i128,
        risk: RiskProfile,
        duration_days: u32,
    ) -> Result<u64, Error> {
        Self::create_commitment_default(env, owner, asset, amount, risk, duration_days)
    }

    /// Move tokens from the owner into the contract, transitioning `Created` → `Funded`.
    pub fn fund_escrow(env: Env, commitment_id: u64) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        Self::require_not_paused(&env)?;
        let mut c = Self::load(&env, commitment_id)?;
        c.owner.require_auth();

        if c.status != EscrowStatus::Created {
            return Err(Error::InvalidState);
        }

        let now = env.ledger().timestamp();
        let funding_deadline = c
            .created_at
            .checked_add(FUNDING_WINDOW_SECONDS)
            .ok_or(Error::InvalidDuration)?;
        if now > funding_deadline {
            return Err(Error::FundingWindowExpired);
        }

        let lock_secs = c
            .maturity
            .checked_sub(c.created_at)
            .ok_or(Error::InvalidDuration)?;
        c.maturity = now.checked_add(lock_secs).ok_or(Error::InvalidDuration)?;

        let configured_token: Address = env
            .storage()
            .instance()
            .get(&DataKey::Token)
            .ok_or(Error::NotInitialized)?;
        if c.asset != configured_token {
            return Err(Error::AssetMismatch);
        }

        let token = Self::token_client(&env);
        let owner_balance = token.balance(&c.owner);
        if owner_balance < c.amount {
            return Err(Error::InsufficientBalance);
        }

        // Enforce pool solvency when the yield promise is made, not when it is
        // redeemed, so a funded commitment can always be released at maturity.
        if Self::yield_pool_available(&env) < c.accrued_yield {
            return Err(Error::InsufficientYieldPool);
        }

        token.transfer(&c.owner, env.current_contract_address(), &c.amount);
        Self::reserve_yield(&env, commitment_id, c.accrued_yield, c.maturity)?;

        c.status = EscrowStatus::Funded;
        Self::save(&env, &c);
        let owner_ids = Self::owner_commitment_ids(&env, c.owner.clone());
        Self::refresh_owner_index_ttl(&env, &c.owner, &owner_ids);

        Self::publish_commitment_event(
            &env,
            "fund_escrow",
            &c,
            FundEscrowEventData {
                asset: c.asset.clone(),
                amount: c.amount,
                risk: c.risk,
            },
        );
        Ok(())
    }

    /// Cancel an unfunded commitment. Before the funding deadline only its
    /// owner may cancel with authorization; after expiry cancellation is
    /// permissionless, including while contract writes are paused.
    pub fn cancel_commitment(
        env: Env,
        commitment_id: u64,
        caller: Address,
    ) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        let mut c = Self::load(&env, commitment_id)?;
        if c.status != EscrowStatus::Created {
            return Err(Error::InvalidState);
        }

        let funding_deadline = c
            .created_at
            .checked_add(FUNDING_WINDOW_SECONDS)
            .ok_or(Error::InvalidDuration)?;
        if env.ledger().timestamp() <= funding_deadline {
            if caller != c.owner {
                return Err(Error::Unauthorized);
            }
            Self::require_not_paused(&env)?;
            caller.require_auth();
        }

        c.status = EscrowStatus::Cancelled;
        Self::save(&env, &c);
        Self::deindex_owner(&env, &c.owner, commitment_id);
        Self::publish_commitment_event(&env, "cancel_commitment", &c, ());
        Ok(())
    }

    /// Deposit yield tokens into the contract's dedicated yield pool. Admin only.
    ///
    /// # Authorization
    /// Only callable by: admin
    ///
    /// # Errors
    /// - `NotInitialized` — contract not initialized
    /// - `Unauthorized` — caller is not the current admin
    pub fn deposit_yield_pool(env: Env, amount: i128) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        Self::require_not_paused(&env)?;
        let admin = Self::require_admin(&env)?;
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }

        let token = Self::token_client(&env);
        let contract = env.current_contract_address();
        token.transfer(&admin, &contract, &amount);

        let balance = Self::yield_pool_balance(&env);
        let new_balance = balance.checked_add(amount).ok_or(Error::InvalidAmount)?;
        Self::set_yield_pool_balance(&env, new_balance);

        env.events().publish(
            (Symbol::new(&env, "deposit_yield_pool"), admin),
            (amount, new_balance),
        );
        Ok(())
    }

    /// Read the current yield pool balance.
    pub fn get_yield_pool_balance(env: Env) -> i128 {
        Self::yield_pool_balance(&env)
    }

    /// Read the pool balance, the reserved (promised) portion, and the
    /// available portion an admin may withdraw or promise to new commitments.
    pub fn get_yield_pool_status(env: Env) -> YieldPoolStatus {
        let balance = Self::yield_pool_balance(&env);
        let reserved = Self::reserved_yield(&env);
        YieldPoolStatus {
            balance,
            reserved,
            available: Self::yield_pool_available(&env),
        }
    }

    /// Withdraw unallocated yield-pool surplus to `to`. Admin only.
    ///
    /// Only the available portion (`balance - reserved`) may be withdrawn, so
    /// yield already promised to funded commitments can never be drained.
    ///
    /// # Errors
    /// - `NotInitialized` — contract not initialized
    /// - `Unauthorized` — caller is not the current admin, or `to` is the
    ///   contract's own address
    pub fn withdraw_yield_pool(env: Env, to: Address, amount: i128) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        Self::require_not_paused(&env)?;
        let admin = Self::require_admin(&env)?;
        Self::reject_self(&env, &to)?;

        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }

        let available = Self::yield_pool_available(&env);
        if amount > available {
            return Err(Error::InsufficientYieldPool);
        }

        let balance = Self::yield_pool_balance(&env);
        let new_balance = balance.checked_sub(amount).ok_or(Error::InvalidAmount)?;
        Self::set_yield_pool_balance(&env, new_balance);

        let token = Self::token_client(&env);
        let contract = env.current_contract_address();
        token.transfer(&contract, &to, &amount);

        env.events().publish(
            (Symbol::new(&env, "withdraw_yield_pool"), admin),
            (to, amount),
        );
        Ok(())
    }

    fn perform_release(env: &Env, commitment_id: u64, caller: &Address) -> Result<i128, Error> {
        caller.require_auth();
        let mut c = Self::load(env, commitment_id)?;

        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialized)?;
        if caller != &c.owner && caller != &admin {
            return Err(Error::Unauthorized);
        }

        if c.status == EscrowStatus::Violated {
            return Err(Error::CommitmentViolated);
        }
        if c.status != EscrowStatus::Funded {
            return Err(Error::InvalidState);
        }
        if env.ledger().timestamp() < c.maturity {
            return Err(Error::NotMatured);
        }

        let total_payout = c
            .amount
            .checked_add(c.accrued_yield)
            .ok_or(Error::InvalidAmount)?;

        // Effects: consume the reservation (decrementing both the pool and the
        // reserved total) and mark the commitment as released before the token
        // transfer. The yield was reserved at funding time, so this cannot fail
        // for pool solvency reasons; the checked path only guards invariants.
        Self::consume_reserved_yield(env, commitment_id, c.accrued_yield)?;
        Self::clear_pending_ownership(env, commitment_id);
        c.status = EscrowStatus::Released;
        Self::save(env, &c);

        Self::token_client(env).transfer(&env.current_contract_address(), &c.owner, &total_payout);

        Ok(total_payout)
    }

    /// Release the escrowed funds back to the owner once the commitment has matured.
    pub fn release(env: Env, commitment_id: u64, caller: Address) -> Result<i128, Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        Self::require_not_paused(&env)?;
        let payout = Self::perform_release(&env, commitment_id, &caller)?;
        let c = Self::load(&env, commitment_id)?;
        Self::publish_commitment_event(
            &env,
            "release",
            &c,
            ReleaseEventData {
                asset: c.asset.clone(),
                amount: c.amount,
                accrued_yield: c.accrued_yield,
                payout,
                risk: c.risk,
            },
        );
        Ok(payout)
    }

    /// Alias matching the backend settlement method name. Delegates to matured
    /// release logic and returns a structured settlement result.
    pub fn settle_commitment(
        env: Env,
        commitment_id: u64,
        caller: Address,
    ) -> Result<SettlementResult, Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        Self::require_not_paused(&env)?;
        let payout = Self::perform_release(&env, commitment_id, &caller)?;
        let c = Self::load(&env, commitment_id)?;
        Self::publish_commitment_event(
            &env,
            "release",
            &c,
            ReleaseEventData {
                asset: c.asset.clone(),
                amount: c.amount,
                accrued_yield: c.accrued_yield,
                payout,
                risk: c.risk,
            },
        );
        Ok(SettlementResult {
            settlement_amount: payout,
            final_status: String::from_str(&env, "SETTLED"),
        })
    }

    /// Early-exit refund. Returns the principal minus the early-exit penalty.
    pub fn refund(env: Env, commitment_id: u64) -> Result<i128, Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        Self::require_not_paused(&env)?;
        let c = Self::load(&env, commitment_id)?;
        c.owner.require_auth();
        let (refund_amount, _) = Self::execute_refund(&env, c)?;
        Ok(refund_amount)
    }

    /// Partial early-exit refund. Withdraws `amount` from the escrowed principal,
    /// applying the proportional `penalty_bps` to the withdrawn portion only.
    pub fn refund_partial(env: Env, commitment_id: u64, amount: i128) -> Result<i128, Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        Self::require_not_paused(&env)?;
        let mut c = Self::load(&env, commitment_id)?;
        c.owner.require_auth();

        if c.status == EscrowStatus::Violated {
            return Err(Error::CommitmentViolated);
        }
        if c.status != EscrowStatus::Funded {
            return Err(Error::InvalidState);
        }
        if amount <= 0 || amount > c.amount {
            return Err(Error::InvalidAmount);
        }

        let original_amount = c.amount;
        let remaining = original_amount
            .checked_sub(amount)
            .ok_or(Error::InvalidAmount)?;
        if remaining > 0
            && (amount < MIN_PARTIAL_WITHDRAWAL || remaining < MIN_REMAINING_PRINCIPAL)
        {
            return Err(Error::BelowMinimum);
        }

        let new_yield = Self::prorated_yield(c.accrued_yield, remaining, original_amount)?;
        let released_yield = c
            .accrued_yield
            .checked_sub(new_yield)
            .ok_or(Error::InvalidAmount)?;

        let (penalty, refund_amount) = if Self::is_within_grace_period(&env, &c) {
            (0, amount)
        } else {
            Self::penalty_for(amount, c.penalty_bps)?
        };

        c.amount = remaining;
        c.accrued_yield = new_yield;
        Self::release_partial_reservation(&env, commitment_id, released_yield)?;
        if remaining == 0 {
            Self::clear_pending_ownership(&env, commitment_id);
            Self::clear_yield_reserved(&env, commitment_id);
            c.status = EscrowStatus::Refunded;
        }

        Self::save(&env, &c);

        let token = Self::token_client(&env);
        let contract = env.current_contract_address();
        if penalty > 0 {
            let fee_recipient: Address = env
                .storage()
                .instance()
                .get(&DataKey::FeeRecipient)
                .ok_or(Error::NotInitialized)?;
            token.transfer(&contract, &fee_recipient, &penalty);
        }
        token.transfer(&contract, &c.owner, &refund_amount);

        env.events().publish(
            (Symbol::new(&env, "refund_partial"), c.owner.clone()),
            (
                commitment_id,
                refund_amount,
                penalty,
                remaining,
                c.accrued_yield,
            ),
        );
        Ok(refund_amount)
    }

    /// Process an early exit for a commitment. Returns a structured result.
    pub fn early_exit_commitment(
        env: Env,
        commitment_id: u64,
        caller: Address,
    ) -> Result<EarlyExitResult, Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        Self::require_not_paused(&env)?;
        caller.require_auth();
        let c = Self::load(&env, commitment_id)?;
        if caller != c.owner {
            return Err(Error::Unauthorized);
        }
        let (exit_amount, penalty_amount) = Self::execute_refund(&env, c)?;
        Ok(EarlyExitResult {
            exit_amount,
            penalty_amount,
            final_status: EscrowStatus::Refunded,
        })
    }

    /// Flag a funded commitment as disputed with `DisputeReason::Other`,
    /// freezing release/refund until an admin resolves it. Kept for ABI
    /// compatibility; delegates to `dispute_with_category`.
    pub fn dispute(
        env: Env,
        commitment_id: u64,
        caller: Address,
        reason: String,
    ) -> Result<(), Error> {
        Self::dispute_with_category(env, commitment_id, caller, DisputeReason::Other, reason)
    }

    /// Flag a funded commitment as disputed with an explicit `DisputeReason`
    /// category, freezing release/refund until an admin resolves it.
    pub fn dispute_with_category(
        env: Env,
        commitment_id: u64,
        caller: Address,
        category: DisputeReason,
        reason: String,
    ) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        Self::require_not_paused(&env)?;
        caller.require_auth();
        if reason.len() > MAX_DISPUTE_REASON_BYTES {
            return Err(Error::ReasonTooLong);
        }
        let mut c = Self::load(&env, commitment_id)?;

        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialized)?;
        if caller != c.owner && caller != admin {
            return Err(Error::Unauthorized);
        }
        if c.status != EscrowStatus::Funded {
            return Err(Error::InvalidState);
        }

        let now = env.ledger().timestamp();

        let dispute_record = DisputeRecord {
            reason_category: category,
            reason_text: reason.clone(),
            disputed_at: now,
            disputed_by: caller.clone(),
        };

        Self::clear_pending_ownership(&env, commitment_id);
        c.status = EscrowStatus::Disputed;
        Self::save(&env, &c);

        let dispute_key = DataKey::Dispute(commitment_id);
        env.storage()
            .persistent()
            .set(&dispute_key, &dispute_record);
        Self::bump_persistent_ttl(&env, &DataKey::Commitment(commitment_id));
        Self::bump_persistent_ttl(&env, &dispute_key);
        Self::index_open_dispute(&env, commitment_id);

        Self::publish_commitment_event(
            &env,
            "dispute",
            &c,
            DisputeEventData {
                asset: c.asset.clone(),
                amount: c.amount,
                risk: c.risk,
                reason_category: category,
                reason_text: reason,
                disputed_by: caller,
            },
        );
        Ok(())
    }

    /// Admin-only resolution of a dispute.
    pub fn resolve_dispute(
        env: Env,
        commitment_id: u64,
        release_to_owner: bool,
    ) -> Result<i128, Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        let admin = Self::require_admin(&env)?;

        let mut c = Self::load(&env, commitment_id)?;
        if c.status != EscrowStatus::Disputed && c.status != EscrowStatus::Violated {
            return Err(Error::InvalidState);
        }

        let token = Self::token_client(&env);
        let contract = env.current_contract_address();
        let paid;
        if release_to_owner {
            let mut payout = c.amount;
            if env.ledger().timestamp() >= c.maturity {
                // Consume the reservation; both pool and reserved decrease.
                Self::consume_reserved_yield(&env, commitment_id, c.accrued_yield)?;
                payout += c.accrued_yield;
            } else {
                // Pre-maturity release forfeits yield: drop the reservation and
                // leave the pool balance untouched.
                Self::release_reservation(&env, commitment_id, c.accrued_yield)?;
            }
            Self::clear_pending_ownership(&env, commitment_id);
            c.status = EscrowStatus::Released;
            paid = payout;
        } else {
            let (penalty, refund_amount) = Self::penalty_for(c.amount, c.penalty_bps)?;
            Self::clear_pending_ownership(&env, commitment_id);
            c.status = EscrowStatus::Refunded;
            paid = refund_amount;

            // Refund branch forfeits yield: drop the reservation.
            Self::release_reservation(&env, commitment_id, c.accrued_yield)?;

            let fee_recipient: Address = env
                .storage()
                .instance()
                .get(&DataKey::FeeRecipient)
                .ok_or(Error::NotInitialized)?;
            if penalty > 0 {
                token.transfer(&contract, &fee_recipient, &penalty);
            }
        }

        Self::save(&env, &c);
        Self::deindex_open_dispute(&env, commitment_id);
        token.transfer(&contract, &c.owner, &paid);

        env.events().publish(
            (Symbol::new(&env, "resolve_dispute"), admin),
            (commitment_id, release_to_owner, paid),
        );
        Ok(paid)
    }

    /// Upgrade the escrow contract to a new WASM implementation. Admin only.
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        let admin = Self::require_admin(&env)?;

        let zero_hash = BytesN::from_array(&env, &[0u8; 32]);
        if new_wasm_hash == zero_hash {
            return Err(Error::InvalidWasmHash);
        }

        env.deployer()
            .update_current_contract_wasm(new_wasm_hash.clone());
        env.events()
            .publish((Symbol::new(&env, "upgrade"), admin), new_wasm_hash);

        Ok(())
    }

    /// Set the minimum compliance score threshold for auto-violation. Admin only.
    pub fn set_violation_threshold(env: Env, threshold: u32) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        let admin = Self::require_admin(&env)?;
        let clamped = threshold.min(100);
        env.storage()
            .instance()
            .set(&DataKey::ViolationThreshold, &clamped);
        env.events().publish(
            (Symbol::new(&env, "set_violation_threshold"), admin),
            clamped,
        );
        Ok(())
    }

    /// Return the current violation threshold (0..=100).
    pub fn get_violation_threshold(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::ViolationThreshold)
            .unwrap_or(0)
    }

    /// Add an authorised attestor to the allowlist. Admin only.
    pub fn add_attestor(env: Env, attestor: Address) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialized)?;
        admin.require_auth();

        let key = DataKey::Attestor(attestor.clone());
        env.storage().persistent().set(&key, &true);
        Self::bump_persistent_ttl(&env, &key);

        env.events().publish(
            (Symbol::new(&env, "attestor_added"), admin),
            attestor,
        );
        Ok(())
    }

    /// Remove an authorised attestor from the allowlist. Admin only.
    pub fn remove_attestor(env: Env, attestor: Address) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialized)?;
        admin.require_auth();

        let key = DataKey::Attestor(attestor.clone());
        env.storage().persistent().remove(&key);

        env.events().publish(
            (Symbol::new(&env, "attestor_removed"), admin),
            attestor,
        );
        Ok(())
    }

    /// Return whether an address is an authorised attestor.
    pub fn is_attestor(env: Env, address: Address) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::Attestor(address))
            .unwrap_or(false)
    }

    /// Record a compliance attestation (0..=100) against a commitment.
    pub fn record_attestation(
        env: Env,
        commitment_id: u64,
        attestor: Address,
        compliance_score: u32,
    ) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        Self::require_not_paused(&env)?;
        attestor.require_auth();

        if !Self::is_attestor(env.clone(), attestor.clone()) {
            return Err(Error::Unauthorized);
        }
        Self::bump_persistent_ttl(&env, &DataKey::Attestor(attestor.clone()));

        let mut c = Self::load(&env, commitment_id)?;
        if c.status != EscrowStatus::Funded {
            return Err(Error::InvalidState);
        }

        let score = compliance_score.min(100);
        c.compliance_score = score;

        let threshold: u32 = env
            .storage()
            .instance()
            .get(&DataKey::ViolationThreshold)
            .unwrap_or(0);
        if threshold > 0 && score < threshold && c.status == EscrowStatus::Funded {
            Self::clear_pending_ownership(&env, commitment_id);
            c.status = EscrowStatus::Violated;
            env.events().publish(
                (Symbol::new(&env, "commitment_violated"), attestor.clone()),
                (commitment_id, score, threshold),
            );
        }

        Self::save(&env, &c);

        let mut attestations: Vec<AttestationRecord> = env
            .storage()
            .persistent()
            .get(&DataKey::Attestations(commitment_id))
            .unwrap_or_else(|| Vec::new(&env));

        // Ring buffer: drop the oldest record(s) so the stored history never
        // exceeds `MAX_ATTESTATIONS_STORED`. The loop also drains any legacy
        // over-cap history in one write.
        while attestations.len() >= MAX_ATTESTATIONS_STORED {
            attestations.pop_front();
        }

        attestations.push_back(AttestationRecord {
            attestor: attestor.clone(),
            compliance_score: score,
            timestamp: env.ledger().timestamp(),
        });

        let attestations_key = DataKey::Attestations(commitment_id);
        env.storage()
            .persistent()
            .set(&attestations_key, &attestations);
        Self::bump_persistent_entry_to_maturity(&env, &attestations_key, c.maturity);

        let count_key = DataKey::AttestationCount(commitment_id);
        let count: u64 = env
            .storage()
            .persistent()
            .get(&count_key)
            .unwrap_or(0);
        env.storage()
            .persistent()
            .set(&count_key, &count.saturating_add(1));

        env.events().publish(
            (Symbol::new(&env, "record_attestation"), attestor),
            (commitment_id, score),
        );
        Ok(())
    }

    /// Read a single commitment record.
    pub fn get_commitment(env: Env, commitment_id: u64) -> Result<Commitment, Error> {
        Self::load(&env, commitment_id)
    }

    /// Transfer marketplace ownership for secondary trading.
    ///
    /// # Behavior Change
    /// This function now creates a pending ownership transfer offer that must
    /// be accepted by the proposed new owner. The commitment remains owned by
    /// the current owner until the offer is accepted.
    ///
    /// # Authorization
    /// Only callable by: current commitment owner
    ///
    /// # Errors
    /// - `NotInitialized` — contract not initialized
    /// - `NotFound` — commitment does not exist
    /// - `InvalidState` — commitment is not funded
    /// - `Unauthorized` — caller is not the commitment owner
    pub fn transfer_ownership(
        env: Env,
        commitment_id: u64,
        new_owner: Address,
    ) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        Self::require_not_paused(&env)?;

        let c = Self::load(&env, commitment_id)?;
        Self::bump_persistent_entry_to_maturity(&env, &DataKey::Commitment(c.id), c.maturity);
        c.owner.require_auth();

        if c.status != EscrowStatus::Funded {
            return Err(Error::InvalidState);
        }

        if c.owner == new_owner {
            return Ok(());
        }

        // Reject transfer to contract's own address
        if new_owner == env.current_contract_address() {
            return Err(Error::Unauthorized);
        }

        let now = env.ledger().timestamp();
        let expires_at = now
            .checked_add(TRANSFER_EXPIRY_SECONDS)
            .ok_or(Error::InvalidDuration)?;

        if let Some(previous) = env
            .storage()
            .persistent()
            .get::<DataKey, PendingTransfer>(&DataKey::PendingOwner(commitment_id))
        {
            Self::deindex_incoming_offer(&env, &previous.to, commitment_id);
        }

        let pending = PendingTransfer {
            to: new_owner.clone(),
            expires_at,
        };

        env.storage()
            .persistent()
            .set(&DataKey::PendingOwner(commitment_id), &pending);

        // Set TTL for the pending transfer entry to match expiry + buffer
        let ttl_seconds = TRANSFER_EXPIRY_SECONDS
            .checked_add(TTL_MATURITY_BUFFER_LEDGERS as u64 * ESTIMATED_LEDGER_SECONDS)
            .unwrap_or(TRANSFER_EXPIRY_SECONDS);
        let ttl_ledgers = (ttl_seconds / ESTIMATED_LEDGER_SECONDS) as u32;
        env.storage().persistent().extend_ttl(
            &DataKey::PendingOwner(commitment_id),
            ttl_ledgers / PENDING_OWNER_TTL_THRESHOLD_DIVISOR,
            ttl_ledgers,
        );

        Self::index_incoming_offer(&env, &new_owner, commitment_id, ttl_ledgers);

        env.events().publish(
            (Symbol::new(&env, "ownership_transfer_offered"), c.owner),
            (commitment_id, new_owner, expires_at),
        );

        Ok(())
    }

    /// Accept a pending ownership transfer offer.
    ///
    /// # Authorization
    /// Only callable by: proposed new owner
    ///
    /// # Errors
    /// - `NotInitialized` — contract not initialized
    /// - `NotFound` — commitment does not exist
    /// - `NoPendingTransfer` — no pending transfer exists for this commitment
    /// - `TransferExpired` — the transfer offer has expired
    /// - `InvalidState` — commitment is no longer funded
    /// - `Unauthorized` — caller is not the proposed new owner
    pub fn accept_ownership(env: Env, commitment_id: u64) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);

        let pending: PendingTransfer = env
            .storage()
            .persistent()
            .get(&DataKey::PendingOwner(commitment_id))
            .ok_or(Error::NoPendingTransfer)?;

        pending.to.require_auth();

        let now = env.ledger().timestamp();
        if now > pending.expires_at {
            return Err(Error::TransferExpired);
        }

        let mut c = Self::load(&env, commitment_id)?;
        if c.status != EscrowStatus::Funded {
            return Err(Error::InvalidState);
        }

        let old_owner = c.owner.clone();
        
        // Perform the ownership transfer
        Self::deindex_owner(&env, &old_owner, commitment_id);
        Self::index_owner(&env, &pending.to, commitment_id);

        c.owner = pending.to.clone();
        Self::save(&env, &c);

        // Clear the pending transfer
        Self::deindex_incoming_offer(&env, &pending.to, commitment_id);
        env.storage()
            .persistent()
            .remove(&DataKey::PendingOwner(commitment_id));

        env.events().publish(
            (Symbol::new(&env, "ownership_accepted"), pending.to.clone()),
            (commitment_id, old_owner, pending.to.clone()),
        );

        Ok(())
    }

    /// Cancel a pending ownership transfer offer.
    ///
    /// # Authorization
    /// Only callable by: current commitment owner
    ///
    /// # Errors
    /// - `NotInitialized` — contract not initialized
    /// - `NotFound` — commitment does not exist
    /// - `Unauthorized` — caller is not the commitment owner
    /// - `NoPendingTransfer` — no pending transfer exists for this commitment
    pub fn cancel_ownership_transfer(env: Env, commitment_id: u64) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);

        let c = Self::load(&env, commitment_id)?;
        Self::bump_persistent_entry_to_maturity(&env, &DataKey::Commitment(c.id), c.maturity);
        c.owner.require_auth();

        if !env
            .storage()
            .persistent()
            .has(&DataKey::PendingOwner(commitment_id))
        {
            return Err(Error::NoPendingTransfer);
        }

        if let Some(pending) = env
            .storage()
            .persistent()
            .get::<DataKey, PendingTransfer>(&DataKey::PendingOwner(commitment_id))
        {
            Self::deindex_incoming_offer(&env, &pending.to, commitment_id);
        }

        env.storage()
            .persistent()
            .remove(&DataKey::PendingOwner(commitment_id));

        env.events().publish(
            (Symbol::new(&env, "ownership_transfer_cancelled"), c.owner),
            commitment_id,
        );

        Ok(())
    }

    /// Get the pending ownership transfer for a commitment, if any.
    pub fn get_pending_owner(env: Env, commitment_id: u64) -> Option<PendingTransfer> {
        env.storage()
            .persistent()
            .get(&DataKey::PendingOwner(commitment_id))
    }

    /// Return the stored attestation history for a commitment id.
    ///
    /// Returns at most `MAX_ATTESTATIONS_STORED` records in chronological order
    /// (oldest first, newest last). Kept for ABI compatibility; new callers
    /// that render history should use `get_attestations_page` (newest first)
    /// together with `get_attestation_count` for the lifetime total.
    /// Return a paginated list of non-expired commitment ids with pending ownership
    /// transfers addressed to `recipient`.
    pub fn get_incoming_transfers(
        env: Env,
        recipient: Address,
        start: u32,
        limit: u32,
    ) -> Vec<u64> {
        let capped_limit = limit.min(MAX_OWNER_COMMITMENTS_PAGE_LIMIT);
        let mut page = Vec::new(&env);
        if capped_limit == 0 {
            return page;
        }

        let ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&DataKey::IncomingOffers(recipient.clone()))
            .unwrap_or_else(|| Vec::new(&env));

        let now = env.ledger().timestamp();
        let mut matched: u32 = 0;
        let mut i: u32 = 0;

        while i < ids.len() {
            let commitment_id = ids.get(i).unwrap();
            i += 1;

            let is_active = env
                .storage()
                .persistent()
                .get::<DataKey, PendingTransfer>(&DataKey::PendingOwner(commitment_id))
                .map(|pending| pending.to == recipient && now <= pending.expires_at)
                .unwrap_or(false);

            if !is_active {
                continue;
            }

            if matched >= start {
                page.push_back(commitment_id);
                if page.len() >= capped_limit {
                    break;
                }
            }
            matched += 1;
        }

        page
    }

    pub fn get_attestations(env: Env, commitment_id: u64) -> Vec<AttestationRecord> {
        env.storage()
            .persistent()
            .get(&DataKey::Attestations(commitment_id))
            .unwrap_or_else(|| Vec::new(&env))
    }

    /// Return the lifetime total number of attestations ever recorded for a
    /// commitment id, including records dropped from the bounded ring buffer.
    pub fn get_attestation_count(env: Env, commitment_id: u64) -> u64 {
        env.storage()
            .persistent()
            .get(&DataKey::AttestationCount(commitment_id))
            .unwrap_or(0)
    }

    /// Return a bounded page of attestation history, **newest first**.
    ///
    /// `start` is the zero-based offset into the newest-first view (0 = newest
    /// stored record). `limit` is capped at `MAX_ATTESTATIONS_PAGE_LIMIT`, the
    /// same way `owner_commitment_ids_page` caps its limit. Out-of-range starts
    /// and zero limits return an empty vector.
    pub fn get_attestations_page(
        env: Env,
        commitment_id: u64,
        start: u32,
        limit: u32,
    ) -> Vec<AttestationRecord> {
        let attestations = Self::get_attestations(env.clone(), commitment_id);
        let capped_limit = limit.min(MAX_ATTESTATIONS_PAGE_LIMIT);
        let mut page = Vec::new(&env);
        let total = attestations.len();

        if capped_limit == 0 || start >= total {
            return page;
        }

        let take = capped_limit.min(total - start);
        let mut offset = 0u32;
        while offset < take {
            // Stored order is oldest -> newest, so the newest-first index
            // `start + offset` maps to `total - 1 - (start + offset)`.
            let index = total - 1 - start - offset;
            page.push_back(attestations.get(index).unwrap());
            offset += 1;
        }

        page
    }

    /// Return full commitment records for a user (bounded).
    pub fn get_user_commitments(env: Env, owner: Address) -> Vec<Commitment> {
        let ids = Self::owner_commitment_ids(&env, owner);
        let mut commitments = Vec::new(&env);
        let limit = ids.len().min(MAX_USER_COMMITMENTS_READ);
        let mut index = 0;

        while index < limit {
            let commitment_id = ids.get(index).unwrap();
            if let Some(commitment) = env
                .storage()
                .persistent()
                .get(&DataKey::Commitment(commitment_id))
            {
                commitments.push_back(commitment);
            }
            index += 1;
        }

        commitments
    }

    /// Return a paginated slice of full commitment records owned by `owner`.
    ///
    /// `limit` is capped at `MAX_USER_COMMITMENTS_PAGE_LIMIT` (25) to stay
    /// within Soroban simulation return-size and read-entry limits. Any indexed
    /// commitment id whose persistent record is missing is skipped instead of
    /// panicking.
    pub fn get_user_commitments_page(
        env: Env,
        owner: Address,
        start: u32,
        limit: u32,
    ) -> Vec<Commitment> {
        let ids = Self::owner_commitment_ids(&env, owner);
        let capped_limit = limit.min(MAX_USER_COMMITMENTS_PAGE_LIMIT);
        let mut commitments = Vec::new(&env);

        if capped_limit == 0 || start >= ids.len() {
            return commitments;
        }

        let end = start.saturating_add(capped_limit).min(ids.len());
        let mut index = start;
        while index < end {
            let commitment_id = ids.get(index).unwrap();
            if let Some(commitment) = env
                .storage()
                .persistent()
                .get(&DataKey::Commitment(commitment_id))
            {
                commitments.push_back(commitment);
            }
            index += 1;
        }

        commitments
    }

    /// Return the first bounded page of commitment ids owned by an address.
    pub fn get_user_commitment_ids(env: Env, owner: Address) -> Vec<u64> {
        Self::owner_commitment_ids_page(&env, owner, 0, MAX_OWNER_COMMITMENTS_PAGE_LIMIT)
    }

    /// Return a paginated list of commitment ids owned by an address.
    pub fn get_user_commitment_ids_page(
        env: Env,
        owner: Address,
        start: u32,
        limit: u32,
    ) -> Vec<u64> {
        Self::owner_commitment_ids_page(&env, owner, start, limit)
    }

    /// Return a bounded page of commitment ids owned by an address.
    pub fn get_owner_commitments(env: Env, owner: Address, start: u32, limit: u32) -> Vec<u64> {
        Self::owner_commitment_ids_page(&env, owner, start, limit)
    }

    /// Return a bounded page of commitment ids with currently open disputes.
    pub fn get_open_disputes(env: Env, start: u32, limit: u32) -> Vec<u64> {
        let ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&DataKey::OpenDisputes)
            .unwrap_or_else(|| Vec::new(&env));
        let capped_limit = limit.min(MAX_OPEN_DISPUTES_PAGE_LIMIT);
        let mut page = Vec::new(&env);

        if capped_limit == 0 || start >= ids.len() {
            return page;
        }

        let end = start.saturating_add(capped_limit).min(ids.len());
        let mut index = start;
        while index < end {
            page.push_back(ids.get(index).unwrap());
            index += 1;
        }

        page
    }

    /// Retrieve the dispute record for a commitment.
    pub fn get_dispute(env: Env, commitment_id: u64) -> Option<DisputeRecord> {
        env.storage()
            .persistent()
            .get(&DataKey::Dispute(commitment_id))
    }

    /// Retrieve the default penalty (in basis points) for a specific risk profile.
    pub fn get_default_penalty(env: Env, risk: RiskProfile) -> Result<u32, Error> {
        env.storage()
            .instance()
            .get(&DataKey::DefaultPenalty(risk))
            .ok_or(Error::NotInitialized)
    }

    /// Admin-only setter for the penalty-free grace period before maturity.
    ///
    /// # Authorization
    /// Only callable by: admin
    ///
    /// # Errors
    /// - `NotInitialized` — contract not initialized
    /// - `Unauthorized` — caller is not the current admin
    /// - `InvalidGracePeriod` — grace period exceeds maximum lock duration
    pub fn set_grace_period(env: Env, grace_period_seconds: u64) -> Result<(), Error> {
        Self::require_init(&env)?;
        Self::bump_instance(&env);
        let admin = Self::require_admin(&env)?;
        
        let max_grace = u64::from(MAX_DURATION_DAYS)
            .checked_mul(SECONDS_PER_DAY)
            .ok_or(Error::InvalidGracePeriod)?;
        if grace_period_seconds > max_grace {
            return Err(Error::InvalidGracePeriod);
        }
        
        env.storage()
            .instance()
            .set(&DataKey::GracePeriodSeconds, &grace_period_seconds);
        env.events().publish(
            (Symbol::new(&env, "set_grace_period"), admin),
            (grace_period_seconds,),
        );
        Ok(())
    }

    /// Returns the currently configured penalty-free grace period in seconds.
    pub fn get_grace_period(env: Env) -> Result<u64, Error> {
        Self::require_init(&env)?;
        Ok(Self::grace_period_seconds(&env))
    }

    // ── Internal helpers ────────────────────────────────────────────────────

    /// Load the stored admin address and require its authorization.
    ///
    /// # Returns
    /// The admin `Address` on success.
    ///
    /// # Errors
    /// - `NotInitialized` if no admin is set
    /// - Panics if the admin does not authorize the call
    fn require_admin(env: &Env) -> Result<Address, Error> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialized)?;
        admin.require_auth();
        Ok(admin)
    }

    /// Clear any pending ownership transfer for a commitment.
    /// Called when a commitment leaves the Funded state.
    fn clear_pending_ownership(env: &Env, commitment_id: u64) {
        if let Some(pending) = env
            .storage()
            .persistent()
            .get::<DataKey, PendingTransfer>(&DataKey::PendingOwner(commitment_id))
        {
            Self::deindex_incoming_offer(&env, &pending.to, commitment_id);
        }

        env.storage()
            .persistent()
            .remove(&DataKey::PendingOwner(commitment_id));
    }

    fn index_incoming_offer(env: &Env, recipient: &Address, commitment_id: u64, ttl_ledgers: u32) {
        let key = DataKey::IncomingOffers(recipient.clone());
        let mut ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Vec::new(env));

        let mut exists = false;
        let mut i: u32 = 0;
        while i < ids.len() {
            if ids.get(i).unwrap() == commitment_id {
                exists = true;
                break;
            }
            i += 1;
        }

        if !exists {
            ids.push_back(commitment_id);
        }

        env.storage().persistent().set(&key, &ids);
        env.storage()
            .persistent()
            .extend_ttl(&key, ttl_ledgers / 2, ttl_ledgers);
    }

    fn deindex_incoming_offer(env: &Env, recipient: &Address, commitment_id: u64) {
        let key = DataKey::IncomingOffers(recipient.clone());
        let Some(ids) = env.storage().persistent().get::<DataKey, Vec<u64>>(&key) else {
            return;
        };

        let mut i: u32 = 0;
        let mut out: Vec<u64> = Vec::new(env);
        while i < ids.len() {
            let cur = ids.get(i).unwrap();
            if cur != commitment_id {
                out.push_back(cur);
            }
            i += 1;
        }

        if out.is_empty() {
            env.storage().persistent().remove(&key);
        } else {
            env.storage().persistent().set(&key, &out);
        }
    }

    fn publish_commitment_event<T>(env: &Env, name: &str, c: &Commitment, data: T)
    where
        T: soroban_sdk::IntoVal<Env, soroban_sdk::Val>,
    {
        env.events()
            .publish((Symbol::new(env, name), c.id, c.owner.clone()), data);
    }

    fn execute_refund(env: &Env, mut c: Commitment) -> Result<(i128, i128), Error> {
        if c.status == EscrowStatus::Violated {
            return Err(Error::CommitmentViolated);
        }
        if c.status != EscrowStatus::Funded {
            return Err(Error::InvalidState);
        }

        let (penalty, refund_amount) = if Self::is_within_grace_period(env, &c) {
            (0, c.amount)
        } else {
            Self::penalty_for(c.amount, c.penalty_bps)?
        };

        // Early exit forfeits yield: drop the reservation but keep the pool
        // balance untouched.
        Self::release_reservation(env, c.id, c.accrued_yield)?;

        let token = Self::token_client(env);
        let contract = env.current_contract_address();
        if penalty > 0 {
            let fee_recipient: Address = env
                .storage()
                .instance()
                .get(&DataKey::FeeRecipient)
                .ok_or(Error::NotInitialized)?;
            token.transfer(&contract, &fee_recipient, &penalty);
        }
        token.transfer(&contract, &c.owner, &refund_amount);

        Self::clear_pending_ownership(env, c.id);
        c.status = EscrowStatus::Refunded;
        Self::save(env, &c);

        Self::publish_commitment_event(
            env,
            "refund",
            &c,
            RefundEventData {
                asset: c.asset.clone(),
                amount: c.amount,
                refunded_amount: refund_amount,
                penalty,
                risk: c.risk,
            },
        );
        Ok((refund_amount, penalty))
    }

    fn require_init(env: &Env) -> Result<(), Error> {
        if !env.storage().instance().has(&DataKey::Admin) {
            return Err(Error::NotInitialized);
        }
        Ok(())
    }

    fn reject_self(env: &Env, addr: &Address) -> Result<(), Error> {
        if addr == &env.current_contract_address() {
            return Err(Error::Unauthorized);
        }
        Ok(())
    }

    /// Calculate early-exit penalty rounded up in the protocol's favour, and the resulting refund.
    /// Uses ceiling division: `(amount * bps + 9_999) / 10_000`.
    /// Guaranteed: `penalty <= amount` and `penalty + refund == amount`.
    pub(crate) fn penalty_for(amount: i128, penalty_bps: u32) -> Result<(i128, i128), Error> {
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if penalty_bps > MAX_PENALTY_BPS {
            return Err(Error::PenaltyTooHigh);
        }

        let penalty = if penalty_bps == 0 {
            0
        } else {
            let mul = amount
                .checked_mul(i128::from(penalty_bps))
                .ok_or(Error::InvalidAmount)?;
            let ceil_add = mul
                .checked_add(i128::from(MAX_PENALTY_BPS - 1))
                .ok_or(Error::InvalidAmount)?;
            let raw_penalty = ceil_add / i128::from(MAX_PENALTY_BPS);
            raw_penalty.min(amount)
        };

        let refund = amount
            .checked_sub(penalty)
            .ok_or(Error::InvalidAmount)?;

        Ok((penalty, refund))
    }

    /// Pro-rate promised yield to the remaining principal, rounding down.
    fn prorated_yield(
        yield_: i128,
        remaining: i128,
        original_amount: i128,
    ) -> Result<i128, Error> {
        if original_amount <= 0 || remaining < 0 || remaining > original_amount || yield_ < 0 {
            return Err(Error::InvalidAmount);
        }
        let product = yield_
            .checked_mul(remaining)
            .ok_or(Error::InvalidAmount)?;
        product
            .checked_div(original_amount)
            .ok_or(Error::InvalidAmount)
    }

    fn get_default_penalty_internal(env: &Env, risk: RiskProfile) -> Result<u32, Error> {
        env.storage()
            .instance()
            .get(&DataKey::DefaultPenalty(risk))
            .ok_or(Error::NotInitialized)
    }

    fn calculate_accrued_yield(amount: i128, duration_days: u32, risk: RiskProfile) -> i128 {
        let annual_yield_bps: i128 = match risk {
            RiskProfile::Safe => 500,
            RiskProfile::Balanced => 700,
            RiskProfile::Aggressive => 1_000,
        };

        amount
            .saturating_mul(annual_yield_bps)
            .saturating_mul(i128::from(duration_days))
            / 365
            / i128::from(MAX_PENALTY_BPS)
    }

    fn grace_period_seconds(env: &Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::GracePeriodSeconds)
            .unwrap_or(0)
    }

    fn is_within_grace_period(env: &Env, c: &Commitment) -> bool {
        let now = env.ledger().timestamp();
        let grace = Self::grace_period_seconds(env);
        if grace == 0 || now >= c.maturity {
            return false;
        }
        let threshold = c.maturity.saturating_sub(grace);
        now >= threshold
    }

    fn next_id(env: &Env) -> u64 {
        let id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap_or(0);
        env.storage().instance().set(&DataKey::NextId, &(id + 1));
        id
    }

    fn is_paused_internal(env: &Env) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::Paused)
            .unwrap_or(false)
    }

    fn require_not_paused(env: &Env) -> Result<(), Error> {
        if Self::is_paused_internal(env) {
            return Err(Error::Paused);
        }
        Ok(())
    }

    fn load(env: &Env, id: u64) -> Result<Commitment, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Commitment(id))
            .ok_or(Error::NotFound)
    }

    fn save(env: &Env, c: &Commitment) {
        let key = DataKey::Commitment(c.id);
        env.storage().persistent().set(&key, c);
        Self::bump_persistent_entry_to_maturity(env, &key, c.maturity);
    }

    fn index_owner(env: &Env, owner: &Address, id: u64) {
        let key = DataKey::OwnerIndex(owner.clone());
        let mut ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Vec::new(env));
        ids.push_back(id);
        env.storage().persistent().set(&key, &ids);
        Self::refresh_owner_index_ttl(env, owner, &ids);
    }

    fn index_open_dispute(env: &Env, id: u64) {
        let key = DataKey::OpenDisputes;
        let mut ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Vec::new(env));
        let mut exists = false;
        let mut index = 0;
        while index < ids.len() {
            if ids.get(index).unwrap() == id {
                exists = true;
                break;
            }
            index += 1;
        }
        if !exists {
            ids.push_back(id);
            env.storage().persistent().set(&key, &ids);
        }
        Self::bump_persistent_ttl(env, &key);
    }

    fn deindex_open_dispute(env: &Env, id: u64) {
        let key = DataKey::OpenDisputes;
        let ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Vec::new(env));
        let mut out: Vec<u64> = Vec::new(env);
        let mut index = 0;
        while index < ids.len() {
            let current = ids.get(index).unwrap();
            if current != id {
                out.push_back(current);
            }
            index += 1;
        }

        if out.is_empty() {
            env.storage().persistent().remove(&key);
        } else {
            env.storage().persistent().set(&key, &out);
            Self::bump_persistent_ttl(env, &key);
        }
    }

    fn owner_commitment_ids(env: &Env, owner: Address) -> Vec<u64> {
        env.storage()
            .persistent()
            .get(&DataKey::OwnerIndex(owner))
            .unwrap_or_else(|| Vec::new(env))
    }

    fn owner_commitment_ids_page(env: &Env, owner: Address, start: u32, limit: u32) -> Vec<u64> {
        let ids = Self::owner_commitment_ids(env, owner);
        let capped_limit = limit.min(MAX_OWNER_COMMITMENTS_PAGE_LIMIT);
        let mut page = Vec::new(env);

        if capped_limit == 0 || start >= ids.len() {
            return page;
        }

        let end = start.saturating_add(capped_limit).min(ids.len());
        let mut index = start;
        while index < end {
            page.push_back(ids.get(index).unwrap());
            index += 1;
        }

        page
    }

    fn deindex_owner(env: &Env, owner: &Address, id: u64) {
        let key = DataKey::OwnerIndex(owner.clone());
        let ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Vec::new(env));

        let mut i: u32 = 0;
        let mut out: Vec<u64> = Vec::new(env);
        while i < ids.len() {
            let cur = ids.get(i).unwrap();
            if cur != id {
                out.push_back(cur);
            }
            i += 1;
        }

        env.storage().persistent().set(&key, &out);
        if out.len() > 0 {
            Self::refresh_owner_index_ttl(env, owner, &out);
        } else {
            Self::bump_persistent_ttl(env, &key);
        }
    }

    fn refresh_owner_index_ttl(env: &Env, owner: &Address, ids: &Vec<u64>) {
        let mut latest_maturity = 0u64;
        let mut i = 0u32;
        while i < ids.len() {
            let id = ids.get(i).unwrap();
            if let Some(commitment) = env
                .storage()
                .persistent()
                .get::<_, Commitment>(&DataKey::Commitment(id))
            {
                if commitment.maturity > latest_maturity {
                    latest_maturity = commitment.maturity;
                }
            }
            i += 1;
        }

        if latest_maturity > 0 {
            Self::bump_persistent_entry_to_maturity(
                env,
                &DataKey::OwnerIndex(owner.clone()),
                latest_maturity,
            );
        }
    }

    fn bump_instance(env: &Env) {
        let max_ttl = env.storage().max_ttl();
        let extend_to = INSTANCE_TTL_EXTEND.min(max_ttl);
        let threshold = INSTANCE_TTL_THRESHOLD.min(extend_to);
        env.storage().instance().extend_ttl(threshold, extend_to);
    }

    fn bump_persistent_entry_to_maturity(env: &Env, key: &DataKey, maturity: u64) {
        let extend_to = Self::ttl_ledgers_for_maturity(env, maturity);
        if extend_to == 0 {
            return;
        }

        let threshold = extend_to.saturating_sub(TTL_MATURITY_BUFFER_LEDGERS);
        env.storage()
            .persistent()
            .extend_ttl(key, threshold, extend_to);
    }

    fn reserved_key_ttl(env: &Env, commitment_id: u64, maturity: u64) {
        Self::bump_persistent_entry_to_maturity(env, &DataKey::Reserved(commitment_id), maturity);
    }

    fn bump_persistent_ttl(env: &Env, key: &DataKey) {
        let max_ttl = env.storage().max_ttl();
        let threshold = max_ttl.saturating_sub(TTL_MATURITY_BUFFER_LEDGERS);
        env.storage().persistent().extend_ttl(key, threshold, max_ttl);
    }

    fn ttl_ledgers_for_maturity(env: &Env, maturity: u64) -> u32 {
        let now = env.ledger().timestamp();
        let remaining_seconds = maturity.saturating_sub(now);
        let remaining_ledgers = (remaining_seconds.saturating_add(ESTIMATED_LEDGER_SECONDS - 1))
            / ESTIMATED_LEDGER_SECONDS;
        let target_ledgers =
            remaining_ledgers.saturating_add(u64::from(TTL_MATURITY_BUFFER_LEDGERS));
        let max_ttl = u64::from(env.storage().max_ttl());
        if target_ledgers > max_ttl {
            u32::try_from(max_ttl).unwrap_or(u32::MAX)
        } else {
            u32::try_from(target_ledgers).unwrap_or(u32::MAX)
        }
    }

    fn yield_pool_balance(env: &Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::YieldPool)
            .unwrap_or(0)
    }

    fn set_yield_pool_balance(env: &Env, amount: i128) {
        env.storage().instance().set(&DataKey::YieldPool, &amount);
    }

    fn reserved_yield(env: &Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::ReservedYield)
            .unwrap_or(0)
    }

    fn set_reserved_yield(env: &Env, amount: i128) {
        env.storage()
            .instance()
            .set(&DataKey::ReservedYield, &amount);
    }

    /// Yield pool balance that is not already promised to a funded commitment.
    fn yield_pool_available(env: &Env) -> i128 {
        Self::yield_pool_balance(env)
            .checked_sub(Self::reserved_yield(env))
            .unwrap_or(0)
    }

    fn is_yield_reserved(env: &Env, commitment_id: u64) -> bool {
        let key = DataKey::Reserved(commitment_id);
        env.storage()
            .persistent()
            .get(&key)
            .or_else(|| env.storage().instance().get(&key))
            .unwrap_or(false)
    }

    fn clear_yield_reserved(env: &Env, commitment_id: u64) {
        let key = DataKey::Reserved(commitment_id);
        env.storage().persistent().remove(&key);
        env.storage().instance().remove(&key);
    }

    /// Promise `amount` of yield to a commitment, marking the commitment as
    /// reserved. Overflow surfaces as `InvalidAmount` instead of panicking.
    fn reserve_yield(
        env: &Env,
        commitment_id: u64,
        amount: i128,
        maturity: u64,
    ) -> Result<(), Error> {
        let reserved = Self::reserved_yield(env)
            .checked_add(amount)
            .ok_or(Error::InvalidAmount)?;
        Self::set_reserved_yield(env, reserved);
        let key = DataKey::Reserved(commitment_id);
        env.storage().persistent().set(&key, &true);
        Self::reserved_key_ttl(env, commitment_id, maturity);
        Ok(())
    }

    /// Pay a matured commitment's yield from the pool, decrementing both the
    /// pool balance and the reserved total. Commitments funded before
    /// reservation accounting existed fall back to the previous behaviour of
    /// paying straight out of the pool.
    fn consume_reserved_yield(env: &Env, commitment_id: u64, amount: i128) -> Result<(), Error> {
        let pool = Self::yield_pool_balance(env);

        if !Self::is_yield_reserved(env, commitment_id) {
            if pool < amount {
                return Err(Error::InsufficientYieldPool);
            }
            Self::set_yield_pool_balance(env, pool - amount);
            return Ok(());
        }

        let reserved = Self::reserved_yield(env);
        if reserved < amount || pool < amount {
            return Err(Error::ReservedYieldInvariant);
        }

        Self::set_reserved_yield(env, reserved - amount);
        Self::set_yield_pool_balance(env, pool - amount);
        Self::clear_yield_reserved(env, commitment_id);
        Ok(())
    }

    /// Release part of a commitment's reservation after a partial refund while
    /// keeping the remaining yield reserved. No-op for commitments that were
    /// never reserved (funded before reservation accounting existed).
    fn release_partial_reservation(
        env: &Env,
        commitment_id: u64,
        amount: i128,
    ) -> Result<(), Error> {
        if amount < 0 {
            return Err(Error::InvalidAmount);
        }
        if !Self::is_yield_reserved(env, commitment_id) {
            return Ok(());
        }
        let reserved = Self::reserved_yield(env);
        let next = reserved
            .checked_sub(amount)
            .ok_or(Error::ReservedYieldInvariant)?;
        if next < 0 {
            return Err(Error::ReservedYieldInvariant);
        }
        Self::set_reserved_yield(env, next);
        Ok(())
    }

    /// Drop a commitment's reservation without touching the pool balance. Used
    /// on any exit that forfeits yield. No-op for commitments that were never
    /// reserved (funded before reservation accounting existed).
    fn release_reservation(env: &Env, commitment_id: u64, amount: i128) -> Result<(), Error> {
        if !Self::is_yield_reserved(env, commitment_id) {
            return Ok(());
        }

        let reserved = Self::reserved_yield(env);
        let next = reserved
            .checked_sub(amount)
            .ok_or(Error::ReservedYieldInvariant)?;
        Self::set_reserved_yield(env, next);
        Self::clear_yield_reserved(env, commitment_id);
        Ok(())
    }

    fn token_client(env: &Env) -> soroban_sdk::token::Client<'_> {
        let token: Address = env
            .storage()
            .instance()
            .get(&DataKey::Token)
            .expect("token not configured");
        soroban_sdk::token::Client::new(env, &token)
    }
}

#[cfg(test)]
mod test_funding_window;
#[cfg(test)]
mod test_yield_reserve;
#[cfg(test)]
mod test_reservation_storage;
#[cfg(test)]
mod test_admin_auth;
#[cfg(test)]
mod test_two_step;
#[cfg(test)]
mod test_pause;
#[cfg(test)]
mod test_attestation;
#[cfg(test)]
mod test_penalty_math;
#[cfg(test)]
mod test_golden_math;
#[cfg(test)]
mod test_reads;
#[cfg(test)]
mod test_dispute;
#[cfg(test)]
mod test_dispute_index;
#[cfg(test)]
mod test_owner_reads;
#[cfg(test)]
mod test_ttl;

