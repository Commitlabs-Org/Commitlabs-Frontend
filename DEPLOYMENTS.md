# Deployments (Stellar Testnet)

| Contract | Contract ID | Explorer |
| --- | --- | --- |
| commitlabs-escrow | `CBPNVNWDFZOUNB6REHBPGU2DRP4AJSVS7QJ3SEOUIDBTW6DZEHQKJ5E4` | [stellar.expert](https://stellar.expert/explorer/testnet/contract/CBPNVNWDFZOUNB6REHBPGU2DRP4AJSVS7QJ3SEOUIDBTW6DZEHQKJ5E4) |

- Network: Test SDF Network ; September 2015 (testnet only)
- Admin / fee recipient: `GBLR4VPSBA7AUIOVZU4LUPOBUPURWNQZRMNACFSL74GPQ3CN6TH3V4VT`
- Escrow token: native XLM Stellar Asset Contract `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- Default penalties (bps): Safe 200, Balanced 500, Aggressive 1000
- Deploy tx: [4d10bb82...](https://stellar.expert/explorer/testnet/tx/4d10bb8248177746237ddf582496bee811f082ec617f025d78a03be468a38adf)
- Smoke test: `create_commitment` (id 0, 1 XLM, Balanced, 30 days) then `fund_escrow` succeeded; `get_commitment` returns status `Funded`.

## Per-network registry

The app reads deployments from `deployments/<network>.json` through `src/lib/deployments.ts`. The
header network selector defaults to `NEXT_PUBLIC_STELLAR_NETWORK` and can switch at runtime; a
network whose file has no `commitlabs-escrow` entry (currently futurenet and mainnet) runs in
read-only mode.

See [contracts/README.md](contracts/README.md) for the function reference.

## Updating a deployment

Use `contracts/scripts/deploy.sh --network <testnet|futurenet>` (or `deploy-testnet.sh` as a wrapper
for testnet) to deploy, update `NEXT_PUBLIC_ESCROW_CONTRACT_ID` and `NEXT_PUBLIC_ESCROW_TOKEN_ID`
in `.env.local`, and write `deployments/<network>.json`. Requires `node` on `PATH` for JSON
updates. Mainnet deploys are refused unless `ALLOW_MAINNET=1` is set. Set `DRY_RUN=1` to preview
commands and planned writes without making network calls.
