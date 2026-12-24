use crate::{DataKey, EscrowContract, EscrowContractClient, RiskProfile};
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::token::StellarAssetClient;
use soroban_sdk::{Address, Env, Map};

struct Ctx<'a> {
    env: &'a Env,
    client: EscrowContractClient<'a>,
    contract_id: Address,
    token: Address,
    owner: Address,
}

fn setup(env: &Env) -> Ctx<'_> {
    env.mock_all_auths();

    let admin = Address::generate(env);
    let owner = Address::generate(env);
    let fee_recipient = Address::generate(env);
    let token = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let token_admin = StellarAssetClient::new(env, &token);
    token_admin.mint(&owner, &1_000_000);
    token_admin.mint(&admin, &1_000);

    let contract_id = env.register(EscrowContract, ());
    let client = EscrowContractClient::new(env, &contract_id);
    client.initialize(&admin, &token, &fee_recipient, &200u32, &300u32, &500u32);
    client.deposit_yield_pool(&1_000);

    Ctx {
        env,
        client,
        contract_id,
        token,
        owner,
    }
}

fn create_funded_commitment(ctx: &Ctx<'_>) -> u64 {
    let id = ctx.client.create_commitment(
        &ctx.owner,
        &ctx.token,
        &1_000,
        &RiskProfile::Aggressive,
        &30u32,
        &500u32,
        &Map::new(ctx.env),
    );
    ctx.client.fund_escrow(&id);
    id
}

fn move_reservation_to_legacy_instance(ctx: &Ctx<'_>, id: u64) {
    let key = DataKey::Reserved(id);
    let env = ctx.env;
    ctx.env.as_contract(&ctx.contract_id, || {
        env.storage().persistent().remove(&key);
        env.storage().instance().set(&key, &true);
    });
}

fn assert_reservation_cleared(ctx: &Ctx<'_>, id: u64) {
    let key = DataKey::Reserved(id);
    let env = ctx.env;
    ctx.env.as_contract(&ctx.contract_id, || {
        assert!(!env.storage().persistent().has(&key));
        assert!(!env.storage().instance().has(&key));
    });
}

#[test]
fn funding_does_not_grow_instance_storage() {
    let env = Env::default();
    let ctx = setup(&env);

    for _ in 0..50 {
        let id = create_funded_commitment(&ctx);
        let key = DataKey::Reserved(id);
        let env = ctx.env;
        ctx.env.as_contract(&ctx.contract_id, || {
            assert!(env.storage().persistent().has(&key));
            assert!(!env.storage().instance().has(&key));
        });
    }
}

#[test]
fn legacy_instance_reservation_is_consumed_on_release() {
    let env = Env::default();
    let ctx = setup(&env);
    let id = create_funded_commitment(&ctx);
    let accrued_yield = ctx.client.get_commitment(&id).accrued_yield;
    move_reservation_to_legacy_instance(&ctx, id);

    let maturity = ctx.client.get_commitment(&id).maturity;
    env.ledger().with_mut(|ledger| ledger.timestamp = maturity + 1);
    assert_eq!(
        ctx.client.release(&id, &ctx.owner),
        1_000 + accrued_yield
    );

    let status = ctx.client.get_yield_pool_status();
    assert_eq!(status.balance, 1_000 - accrued_yield);
    assert_eq!(status.reserved, 0);
    assert_eq!(status.available, status.balance);
    assert_reservation_cleared(&ctx, id);
}

#[test]
fn legacy_instance_reservation_is_released_on_refund() {
    let env = Env::default();
    let ctx = setup(&env);
    let id = create_funded_commitment(&ctx);
    move_reservation_to_legacy_instance(&ctx, id);

    ctx.client.refund(&id);

    let status = ctx.client.get_yield_pool_status();
    assert_eq!(status.balance, 1_000);
    assert_eq!(status.reserved, 0);
    assert_eq!(status.available, status.balance);
    assert_reservation_cleared(&ctx, id);
}
