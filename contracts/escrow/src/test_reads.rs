use super::*;
use soroban_sdk::{testutils::Address as _, token, Map};

fn setup_env() -> (Env, Address, EscrowContractClient<'static>, Address, Address) {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let fee_recipient = Address::generate(&env);
    let owner = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token_contract = env.register_stellar_asset_contract_v2(token_admin);
    let token_id = token_contract.address();

    let contract_id = env.register_contract(None, EscrowContract);
    let client = EscrowContractClient::new(&env, &contract_id);
    client.initialize(&admin, &token_id, &fee_recipient);

    (env, contract_id, client, owner, token_id)
}

fn create_n_commitments(
    env: &Env,
    client: &EscrowContractClient<'_>,
    owner: &Address,
    token_id: &Address,
    count: u32,
) -> soroban_sdk::Vec<u64> {
    let mut ids = soroban_sdk::Vec::new(env);
    for i in 0..count {
        let id = client.create_commitment(
            owner,
            token_id,
            &(1_000_000 + i128::from(i)),
            &RiskProfile::Balanced,
            &30,
            &500,
            &Map::new(env),
        );
        ids.push_back(id);
    }
    ids
}

#[test]
fn test_reads_zero_commitments() {
    let (_env, _contract_id, client, owner, _token_id) = setup_env();
    let page = client.get_user_commitments_page(&owner, &0, &25);
    assert_eq!(page.len(), 0);
}

#[test]
fn test_reads_one_commitment() {
    let (env, _contract_id, client, owner, token_id) = setup_env();
    let ids = create_n_commitments(&env, &client, &owner, &token_id, 1);

    let page0 = client.get_user_commitments_page(&owner, &0, &25);
    assert_eq!(page0.len(), 1);
    assert_eq!(page0.get(0).unwrap().id, ids.get(0).unwrap());

    let page1 = client.get_user_commitments_page(&owner, &1, &25);
    assert_eq!(page1.len(), 0);
}

#[test]
fn test_reads_exact_page_boundary_25() {
    let (env, _contract_id, client, owner, token_id) = setup_env();
    let ids = create_n_commitments(&env, &client, &owner, &token_id, 25);

    let page0 = client.get_user_commitments_page(&owner, &0, &25);
    assert_eq!(page0.len(), 25);
    assert_eq!(page0.get(0).unwrap().id, ids.get(0).unwrap());
    assert_eq!(page0.get(24).unwrap().id, ids.get(24).unwrap());

    let page1 = client.get_user_commitments_page(&owner, &25, &25);
    assert_eq!(page1.len(), 0);
}

#[test]
fn test_reads_26_commitments_across_two_pages() {
    let (env, _contract_id, client, owner, token_id) = setup_env();
    let ids = create_n_commitments(&env, &client, &owner, &token_id, 26);

    let page0 = client.get_user_commitments_page(&owner, &0, &25);
    assert_eq!(page0.len(), 25);
    assert_eq!(page0.get(24).unwrap().id, ids.get(24).unwrap());

    let page1 = client.get_user_commitments_page(&owner, &25, &25);
    assert_eq!(page1.len(), 1);
    assert_eq!(page1.get(0).unwrap().id, ids.get(25).unwrap());
}

#[test]
fn test_reads_101_commitments_caps_limit_and_pages_all() {
    let (env, _contract_id, client, owner, token_id) = setup_env();
    let ids = create_n_commitments(&env, &client, &owner, &token_id, 101);

    // Passing a limit larger than MAX_USER_COMMITMENTS_PAGE_LIMIT (25) must be capped.
    let mut collected = soroban_sdk::Vec::new(&env);
    let mut start = 0u32;
    let mut pages = 0u32;
    loop {
        let page = client.get_user_commitments_page(&owner, &start, &100);
        pages += 1;
        assert!(page.len() <= MAX_USER_COMMITMENTS_PAGE_LIMIT);
        for i in 0..page.len() {
            collected.push_back(page.get(i).unwrap().id);
        }
        if page.len() < MAX_USER_COMMITMENTS_PAGE_LIMIT {
            break;
        }
        start += page.len();
    }

    assert_eq!(pages, 5); // 25 + 25 + 25 + 25 + 1
    assert_eq!(collected.len(), 101);
    assert_eq!(collected, ids);
}

#[test]
fn test_reads_limit_zero_returns_empty() {
    let (env, _contract_id, client, owner, token_id) = setup_env();
    create_n_commitments(&env, &client, &owner, &token_id, 3);

    let page = client.get_user_commitments_page(&owner, &0, &0);
    assert_eq!(page.len(), 0);
}

#[test]
fn test_reads_skips_missing_commitment_records_without_panicking() {
    let (env, contract_id, client, owner, token_id) = setup_env();
    let ids = create_n_commitments(&env, &client, &owner, &token_id, 3);
    let missing_id = ids.get(1).unwrap();

    env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .remove(&DataKey::Commitment(missing_id));
    });

    let page = client.get_user_commitments_page(&owner, &0, &25);
    assert_eq!(page.len(), 2);
    assert_eq!(page.get(0).unwrap().id, ids.get(0).unwrap());
    assert_eq!(page.get(1).unwrap().id, ids.get(2).unwrap());
}
