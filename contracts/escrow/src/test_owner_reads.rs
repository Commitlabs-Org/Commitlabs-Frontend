use super::test_pause::{setup, TestFixture};
use super::{RiskProfile, MAX_OWNER_COMMITMENTS_PAGE_LIMIT, MAX_USER_COMMITMENTS_READ};
use soroban_sdk::{Address, Env, Vec};

const AMOUNT: i128 = 1_000;
const DURATION_DAYS: u32 = 30;

fn create_commitment(f: &TestFixture, owner: &Address) -> u64 {
    f.client.create_commitment_default(
        owner,
        &f.token_address,
        &AMOUNT,
        &RiskProfile::Balanced,
        &DURATION_DAYS,
    )
}

fn create_many(f: &TestFixture, owner: &Address, count: u32) -> Vec<u64> {
    let mut ids = Vec::new(&f.env);
    let mut i = 0;
    while i < count {
        ids.push_back(create_commitment(f, owner));
        i += 1;
    }
    ids
}

fn single_id(env: &Env, id: u64) -> Vec<u64> {
    let mut ids = Vec::new(env);
    ids.push_back(id);
    ids
}

#[test]
fn page_past_end_is_empty() {
    let env = Env::default();
    let f = setup(&env);
    let _ids = create_many(&f, &f.owner, 3);

    assert_eq!(f.client.get_owner_commitments(&f.owner, 3, 10).len(), 0);
    assert_eq!(f.client.get_owner_commitments(&f.owner, 4, 10).len(), 0);
    assert_eq!(
        f.client
            .get_user_commitment_ids_page(&f.owner, 3, 10)
            .len(),
        0
    );
    assert_eq!(
        f.client
            .get_user_commitment_ids_page(&f.owner, 100, 10)
            .len(),
        0
    );

    let stranger = Address::generate(&env);
    assert_eq!(
        f.client.get_owner_commitments(&stranger, 0, 10).len(),
        0
    );
}

#[test]
fn page_limit_zero_is_empty() {
    let env = Env::default();
    let f = setup(&env);
    let _ids = create_many(&f, &f.owner, 2);

    assert_eq!(f.client.get_owner_commitments(&f.owner, 0, 0).len(), 0);
    assert_eq!(f.client.get_owner_commitments(&f.owner, 1, 0).len(), 0);
    assert_eq!(
        f.client
            .get_user_commitment_ids_page(&f.owner, 0, 0)
            .len(),
        0
    );
}

#[test]
fn page_limit_capped_at_100() {
    let env = Env::default();
    env.budget().reset_unlimited();
    let f = setup(&env);
    let ids = create_many(&f, &f.owner, 101);

    let first_page = f.client.get_owner_commitments(&f.owner, 0, 500);
    assert_eq!(first_page.len(), MAX_OWNER_COMMITMENTS_PAGE_LIMIT);
    let mut i = 0;
    while i < MAX_OWNER_COMMITMENTS_PAGE_LIMIT {
        assert_eq!(first_page.get(i).unwrap(), ids.get(i).unwrap());
        i += 1;
    }

    let offset_page = f
        .client
        .get_user_commitment_ids_page(&f.owner, 1, 500);
    assert_eq!(offset_page.len(), MAX_OWNER_COMMITMENTS_PAGE_LIMIT);
    assert_eq!(offset_page.get(0).unwrap(), ids.get(1).unwrap());
    assert_eq!(offset_page.get(99).unwrap(), ids.get(100).unwrap());

    let exact_limit = f.client.get_owner_commitments(&f.owner, 0, 100);
    assert_eq!(exact_limit.len(), 100);

    assert_eq!(
        f.client.get_owner_commitments(&f.owner, 100, 10),
        single_id(&env, ids.get(100).unwrap())
    );
}

#[test]
fn user_commitments_capped_at_100() {
    let env = Env::default();
    env.budget().reset_unlimited();
    let f = setup(&env);
    let ids = create_many(&f, &f.owner, 101);

    let commitments = f.client.get_user_commitments(&f.owner);
    assert_eq!(commitments.len(), MAX_USER_COMMITMENTS_READ);
    let mut i = 0;
    while i < MAX_USER_COMMITMENTS_READ {
        assert_eq!(commitments.get(i).unwrap().id, ids.get(i).unwrap());
        i += 1;
    }

    assert_eq!(
        f.client.get_user_commitment_ids(&f.owner).len(),
        MAX_OWNER_COMMITMENTS_PAGE_LIMIT
    );
}

#[test]
fn cancelled_id_removed_from_pages() {
    let env = Env::default();
    let f = setup(&env);
    let ids = create_many(&f, &f.owner, 5);

    let cancelled_a = ids.get(1).unwrap();
    let cancelled_b = ids.get(3).unwrap();
    f.client.cancel_commitment(&cancelled_a, &f.owner);
    f.client.cancel_commitment(&cancelled_b, &f.owner);

    let mut expected = Vec::new(&env);
    expected.push_back(ids.get(0).unwrap());
    expected.push_back(ids.get(2).unwrap());
    expected.push_back(ids.get(4).unwrap());

    assert_eq!(f.client.get_owner_commitments(&f.owner, 0, 10), expected);
    assert_eq!(
        f.client.get_user_commitment_ids_page(&f.owner, 0, 10),
        expected
    );

    let full = f.client.get_user_commitments(&f.owner);
    assert_eq!(full.len(), expected.len());
    let mut i = 0;
    while i < expected.len() {
        assert_eq!(full.get(i).unwrap().id, expected.get(i).unwrap());
        i += 1;
    }
}

#[test]
fn accepted_transfer_moves_id() {
    let env = Env::default();
    let f = setup(&env);
    let new_owner = Address::generate(&env);
    let first = create_commitment(&f, &f.owner);
    let second = create_commitment(&f, &f.owner);

    f.client.fund_escrow(&first);
    f.client.transfer_ownership(&first, &new_owner);

    let mut before_accept = Vec::new(&env);
    before_accept.push_back(first);
    before_accept.push_back(second);
    assert_eq!(
        f.client.get_owner_commitments(&f.owner, 0, 10),
        before_accept
    );
    assert_eq!(
        f.client.get_owner_commitments(&new_owner, 0, 10).len(),
        0
    );

    f.client.accept_ownership(&first);

    let old_expected = single_id(&env, second);
    assert_eq!(f.client.get_owner_commitments(&f.owner, 0, 10).len(), 1);
    assert_eq!(
        f.client.get_owner_commitments(&f.owner, 0, 10),
        old_expected
    );
    assert_eq!(
        f.client.get_user_commitment_ids_page(&f.owner, 0, 10),
        old_expected
    );
    let old_full = f.client.get_user_commitments(&f.owner);
    assert_eq!(old_full.len(), 1);
    assert_eq!(old_full.get(0).unwrap().id, second);

    let new_expected = single_id(&env, first);
    assert_eq!(
        f.client.get_owner_commitments(&new_owner, 0, 10),
        new_expected
    );
    assert_eq!(
        f.client
            .get_user_commitment_ids_page(&new_owner, 0, 10),
        new_expected
    );
    let new_full = f.client.get_user_commitments(&new_owner);
    assert_eq!(new_full.len(), 1);
    assert_eq!(new_full.get(0).unwrap().id, first);
}
