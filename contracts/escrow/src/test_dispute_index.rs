#![cfg(test)]

use super::test_pause::{setup, TestFixture};
use super::{DataKey, RiskProfile, MAX_OPEN_DISPUTES_PAGE_LIMIT};
use soroban_sdk::{Env, Map, String, Vec};

fn create_funded_commitment(f: &TestFixture) -> u64 {
    let id = f.client.create_commitment(
        &f.owner,
        &f.token_address,
        &1_000,
        &RiskProfile::Balanced,
        &30,
        &300,
        &Map::new(&f.env),
    );
    f.client.fund_escrow(&id);
    id
}

#[test]
fn dispute_adds_to_index_and_resolution_removes_it() {
    let env = Env::default();
    let f = setup(&env);
    let id = create_funded_commitment(&f);

    f.client
        .dispute(&id, &f.owner, &String::from_str(&env, "Open dispute"));
    assert_eq!(f.client.get_open_disputes(&0, &100), Vec::from_array(&env, [id]));

    f.client.resolve_dispute(&id, &true);
    assert!(f.client.get_open_disputes(&0, &100).is_empty());
}

#[test]
fn open_disputes_pages_are_capped_and_handle_empty_ranges() {
    let env = Env::default();
    let f = setup(&env);
    let contract = f.contract_id.clone();
    let mut ids: Vec<u64> = Vec::new(&env);
    for id in 0..105 {
        ids.push_back(id);
    }
    env.as_contract(&contract, || {
        env.storage().persistent().set(&DataKey::OpenDisputes, &ids);
    });

    let page = f.client.get_open_disputes(&0, &u32::MAX);
    assert_eq!(page.len(), MAX_OPEN_DISPUTES_PAGE_LIMIT);
    assert_eq!(page.get(0), Some(0));
    assert_eq!(page.get(MAX_OPEN_DISPUTES_PAGE_LIMIT - 1), Some(99));
    assert_eq!(
        f.client.get_open_disputes(&100, &100),
        Vec::from_array(&env, [100, 101, 102, 103, 104])
    );
    assert!(f.client.get_open_disputes(&0, &0).is_empty());
    assert!(f.client.get_open_disputes(&u32::MAX, &1).is_empty());
}

#[test]
fn resolving_one_dispute_preserves_other_index_entries() {
    let env = Env::default();
    let f = setup(&env);
    let first = create_funded_commitment(&f);
    let second = create_funded_commitment(&f);

    f.client.dispute(&first, &f.owner, &String::from_str(&env, "First"));
    f.client.dispute(&second, &f.owner, &String::from_str(&env, "Second"));
    f.client.resolve_dispute(&first, &true);

    assert_eq!(f.client.get_open_disputes(&0, &100), Vec::from_array(&env, [second]));
}
