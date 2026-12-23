use super::*;
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, Ledger,
    },
    token, Address, Env, Map, String,
};

const PAST_DEFAULT_TTL_LEDGERS: u32 = 10_000;
const ATTESTOR_REFRESH_ADVANCE_LEDGERS: u32 = 1_000;

struct TtlFixture {
    env: Env,
    contract: Address,
    admin: Address,
    owner: Address,
    attestor: Address,
    id: u64,
}

impl TtlFixture {
    fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|ledger| ledger.timestamp = 1_000);
        let admin = Address::generate(&env);
        let owner = Address::generate(&env);
        let attestor = Address::generate(&env);
        let fee = Address::generate(&env);
        let token = env
            .register_stellar_asset_contract_v2(admin.clone())
            .address();
        let contract = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract);
        client.initialize(&admin, &token, &fee, &200, &300, &500);

        let sac = token::StellarAssetClient::new(&env, &token);
        sac.mint(&owner, &1_000_000);
        sac.mint(&admin, &1_000_000);

        let id = client.create_commitment(
            &owner,
            &token,
            &1_000_000,
            &RiskProfile::Balanced,
            &30,
            &300,
            &Map::new(&env),
        );
        client.deposit_yield_pool(&200_000);
        client.fund_escrow(&id);

        Self {
            env,
            contract,
            admin,
            owner,
            attestor,
            id,
        }
    }

    fn client(&self) -> EscrowContractClient<'_> {
        EscrowContractClient::new(&self.env, &self.contract)
    }

    fn commitment(&self) -> Commitment {
        self.client().get_commitment(&self.id)
    }

    fn instance_ttl(&self) -> u32 {
        self.env
            .as_contract(&self.contract, || self.env.storage().instance().get_ttl())
    }

    fn persistent_ttl(&self, key: &DataKey) -> u32 {
        self.env.as_contract(&self.contract, || {
            self.env.storage().persistent().get_ttl(key)
        })
    }

    fn max_ttl(&self) -> u32 {
        self.env
            .as_contract(&self.contract, || self.env.storage().max_ttl())
    }

    fn expected_maturity_ttl(&self, maturity: u64) -> u32 {
        self.env.as_contract(&self.contract, || {
            EscrowContract::ttl_ledgers_for_maturity(&self.env, maturity)
        })
    }

    fn advance_ledgers(&self, ledgers: u32) {
        self.env.ledger().with_mut(|ledger| {
            ledger.sequence_number += ledgers;
            ledger.timestamp += u64::from(ledgers) * ESTIMATED_LEDGER_SECONDS;
        });
    }
}

#[test]
fn instance_ttl_extended_after_create() {
    let f = TtlFixture::new();
    let expected = INSTANCE_TTL_EXTEND.min(f.max_ttl());
    let ttl = f.instance_ttl();

    assert!(expected.saturating_sub(ttl) <= 1);
    assert!(ttl > PAST_DEFAULT_TTL_LEDGERS);

    f.advance_ledgers(PAST_DEFAULT_TTL_LEDGERS);

    assert_eq!(f.client().get_admin(), Ok(f.admin.clone()));
}

#[test]
fn dispute_record_outlives_default_ttl() {
    let f = TtlFixture::new();
    let reason = String::from_str(&f.env, "ttl dispute");
    f.client().dispute(&f.id, &f.owner, &reason);

    let maturity = f.commitment().maturity;
    let expected = f.expected_maturity_ttl(maturity);
    let dispute_key = DataKey::Dispute(f.id);
    let ttl = f.persistent_ttl(&dispute_key);
    assert!(expected.saturating_sub(ttl) <= 1);
    assert!(ttl > PAST_DEFAULT_TTL_LEDGERS);

    f.advance_ledgers(PAST_DEFAULT_TTL_LEDGERS);

    let dispute = f.client().get_dispute(&f.id).expect("dispute still readable");
    assert_eq!(dispute.disputed_by, f.owner);
    assert!(f.persistent_ttl(&dispute_key) > 0);
}

#[test]
fn attestations_ttl_matches_maturity() {
    let f = TtlFixture::new();
    f.client().add_attestor(&f.attestor);
    f.client().record_attestation(&f.id, &f.attestor, &90);

    let maturity = f.commitment().maturity;
    let expected = f.expected_maturity_ttl(maturity);
    let attestations_key = DataKey::Attestations(f.id);
    let ttl = f.persistent_ttl(&attestations_key);
    assert!(expected.saturating_sub(ttl) <= 1);
    assert!(ttl > PAST_DEFAULT_TTL_LEDGERS);

    f.advance_ledgers(PAST_DEFAULT_TTL_LEDGERS);

    let attestations = f.client().get_attestations(&f.id);
    assert_eq!(attestations.len(), 1);
    assert_eq!(attestations.get(0).unwrap().attestor, f.attestor);
    assert!(f.persistent_ttl(&attestations_key) > 0);
}

#[test]
fn attestor_ttl_refreshed_on_record() {
    let f = TtlFixture::new();
    f.client().add_attestor(&f.attestor);

    let attestor_key = DataKey::Attestor(f.attestor.clone());
    let full_ttl = f.persistent_ttl(&attestor_key);
    assert!(full_ttl > 0);

    f.advance_ledgers(ATTESTOR_REFRESH_ADVANCE_LEDGERS);
    let decayed_ttl = f.persistent_ttl(&attestor_key);
    assert!(decayed_ttl < full_ttl);

    f.client().record_attestation(&f.id, &f.attestor, &90);

    let refreshed_ttl = f.persistent_ttl(&attestor_key);
    assert!(refreshed_ttl > decayed_ttl);
    assert!(full_ttl.saturating_sub(refreshed_ttl) <= 1);
}
