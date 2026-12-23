#![cfg(test)]
extern crate std;

use crate::{
    DisputeReason, Error, EscrowContract, EscrowContractClient, EscrowStatus, RiskProfile,
    MAX_DISPUTE_REASON_BYTES,
};
use soroban_sdk::{
    testutils::Address as _,
    token::StellarAssetClient,
    Address, Env, Map, String,
};

fn setup_funded_commitment() -> (Env, EscrowContractClient<'static>, Address, u64) {
    let env: &'static Env = std::boxed::Box::leak(std::boxed::Box::new(Env::default()));
    env.mock_all_auths();

    let contract_id = env.register_contract(None, EscrowContract);
    let client = EscrowContractClient::new(env, &contract_id);

    let admin = Address::generate(env);
    let owner = Address::generate(env);
    let fee_recipient = Address::generate(env);
    let token = env.register_stellar_asset_contract_v2(admin.clone());
    let token_admin = StellarAssetClient::new(env, &token.address());

    client.initialize(
        &admin,
        &token.address(),
        &fee_recipient,
        &200u32,
        &300u32,
        &500u32,
    );

    let amount: i128 = 100_000_000;
    token_admin.mint(&owner, &amount);

    let id = client.create_commitment(
        &owner,
        &token.address(),
        &amount,
        &RiskProfile::Safe,
        &30u32,
        &200u32,
        &Map::new(env),
    );
    client.fund_escrow(&id);

    (env.clone(), client, owner, id)
}

#[test]
fn dispute_with_category_records_every_category() {
    let categories = [
        DisputeReason::ValueMismatch,
        DisputeReason::NonCompliance,
        DisputeReason::FraudSuspicion,
        DisputeReason::OperationalFailure,
        DisputeReason::Other,
    ];

    for category in categories {
        let (env, client, owner, id) = setup_funded_commitment();
        let reason = String::from_str(&env, "detailed dispute reason");

        client.dispute_with_category(&id, &owner, &category, &reason);

        let record = client.get_dispute(&id).expect("dispute record should exist");
        assert_eq!(record.reason_category, category);
        assert_eq!(record.reason_text, reason);
        assert_eq!(record.disputed_by, owner);

        let commitment = client.get_commitment(&id);
        assert_eq!(commitment.status, EscrowStatus::Disputed);
    }
}

#[test]
fn dispute_delegates_to_other_category() {
    let (env, client, owner, id) = setup_funded_commitment();
    let reason = String::from_str(&env, "legacy dispute call");

    client.dispute(&id, &owner, &reason);

    let record = client.get_dispute(&id).expect("dispute record should exist");
    assert_eq!(record.reason_category, DisputeReason::Other);
    assert_eq!(record.reason_text, reason);
}

#[test]
fn dispute_accepts_reason_at_max_bytes() {
    let (env, client, owner, id) = setup_funded_commitment();
    let exact = std::string::String::from_utf8(std::vec![b'a'; MAX_DISPUTE_REASON_BYTES as usize]).unwrap();
    let reason = String::from_str(&env, &exact);

    client.dispute_with_category(&id, &owner, &DisputeReason::ValueMismatch, &reason);

    let record = client.get_dispute(&id).expect("dispute record should exist");
    assert_eq!(record.reason_category, DisputeReason::ValueMismatch);
    assert_eq!(record.reason_text.len(), MAX_DISPUTE_REASON_BYTES);
}

#[test]
fn dispute_rejects_reason_exceeding_max_bytes() {
    let (env, client, owner, id) = setup_funded_commitment();
    let too_long = std::string::String::from_utf8(std::vec![b'a'; (MAX_DISPUTE_REASON_BYTES + 1) as usize]).unwrap();
    let reason = String::from_str(&env, &too_long);

    let res = client.try_dispute_with_category(&id, &owner, &DisputeReason::FraudSuspicion, &reason);
    assert_eq!(res, Err(Ok(Error::ReasonTooLong)));

    let res_legacy = client.try_dispute(&id, &owner, &reason);
    assert_eq!(res_legacy, Err(Ok(Error::ReasonTooLong)));
}
