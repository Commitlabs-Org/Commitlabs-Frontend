#!/usr/bin/env bash

set -euo pipefail
IFS=$'\n\t'

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTRACTS_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${CONTRACTS_DIR}/.." && pwd)"

NETWORK="${COMMITLABS_NETWORK:-testnet}"
MANIFEST_PATH="${COMMITLABS_CONTRACT_MANIFEST:-${CONTRACTS_DIR}/Cargo.toml}"
ENV_FILE="${COMMITLABS_ENV_FILE:-${REPO_ROOT}/.env.local}"
DEPLOYMENTS_DIR="${COMMITLABS_DEPLOYMENTS_DIR:-${REPO_ROOT}/deployments}"
CONTRACT_PACKAGE="${COMMITLABS_CONTRACT_PACKAGE:-}"
WASM_OVERRIDE="${COMMITLABS_WASM_PATH:-}"
CONTRACT_ALIAS="${COMMITLABS_CONTRACT_ALIAS:-}"
DRY_RUN="${DRY_RUN:-0}"
ALLOW_MAINNET="${ALLOW_MAINNET:-0}"
DEPLOY_TX="${COMMITLABS_DEPLOY_TX:-}"
DRY_RUN_CONTRACT_ID="${DRY_RUN_CONTRACT_ID:-CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4}"

fail() {
  printf 'Error: %s\n' "$1" >&2
  exit 1
}

require_env() {
  local key="$1"
  if [[ -z "${!key:-}" ]]; then
    fail "Required environment variable ${key} is not set."
  fi
}

require_command() {
  local command_name="$1"
  if ! command -v "${command_name}" >/dev/null 2>&1; then
    fail "Required command '${command_name}' is not available on PATH."
  fi
}

usage() {
  cat <<'EOF'
Usage: deploy.sh [--network testnet|futurenet|mainnet]

Builds, deploys, and initializes the commitlabs-escrow Soroban contract,
updates the frontend env file with NEXT_PUBLIC_ESCROW_CONTRACT_ID and
NEXT_PUBLIC_ESCROW_TOKEN_ID, and writes deployments/<network>.json.

Mainnet is refused unless ALLOW_MAINNET=1 is set.
Set DRY_RUN=1 to print planned commands and writes without network calls.
EOF
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --network)
        [[ $# -ge 2 ]] || fail "--network requires a value (testnet, futurenet, or mainnet)."
        NETWORK="$2"
        shift 2
        ;;
      --network=*)
        NETWORK="${1#*=}"
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        fail "Unknown argument: $1"
        ;;
    esac
  done
}

configure_network() {
  case "${NETWORK}" in
    testnet)
      DEFAULT_RPC_URL="https://soroban-testnet.stellar.org:443"
      DEFAULT_PASSPHRASE="Test SDF Network ; September 2015"
      EXPLORER_NETWORK="testnet"
      ;;
    futurenet)
      DEFAULT_RPC_URL="https://rpc-futurenet.stellar.org:443"
      DEFAULT_PASSPHRASE="Test SDF Future Network ; October 2022"
      EXPLORER_NETWORK="futurenet"
      ;;
    mainnet)
      if [[ "${ALLOW_MAINNET}" != "1" ]]; then
        fail "Refusing to deploy to mainnet without ALLOW_MAINNET=1."
      fi
      DEFAULT_RPC_URL="https://mainnet.sorobanrpc.com"
      DEFAULT_PASSPHRASE="Public Global Stellar Network ; September 2015"
      EXPLORER_NETWORK="public"
      ;;
    *)
      fail "Unsupported network '${NETWORK}'. Expected testnet, futurenet, or mainnet."
      ;;
  esac

  STELLAR_RPC_URL="${STELLAR_RPC_URL:-${DEFAULT_RPC_URL}}"
  STELLAR_NETWORK_PASSPHRASE="${STELLAR_NETWORK_PASSPHRASE:-${DEFAULT_PASSPHRASE}}"
}

validate_stellar_address() {
  local value="$1"
  local label="$2"
  if [[ ! "${value}" =~ ^G[A-Z2-7]{55}$ ]]; then
    fail "${label} must be a Stellar public key starting with G."
  fi
}

validate_contract_id() {
  local value="$1"
  local label="$2"
  if [[ ! "${value}" =~ ^C[A-Z2-7]{55}$ ]]; then
    fail "${label} must be a Soroban contract id starting with C."
  fi
}

validate_penalty_bps() {
  local value="$1"
  local label="$2"
  if [[ ! "${value}" =~ ^[0-9]+$ ]] || (( value > 10000 )); then
    fail "${label} must be an integer between 0 and 10000 (basis points)."
  fi
}

upsert_env_var() {
  local key="$1"
  local value="$2"
  local dir
  dir="$(dirname "${ENV_FILE}")"
  mkdir -p "${dir}"
  touch "${ENV_FILE}"

  local tmp_file
  tmp_file="$(mktemp "${ENV_FILE}.XXXXXX")"
  grep -v -E "^${key}=" "${ENV_FILE}" > "${tmp_file}" || true
  printf '%s=%s\n' "${key}" "${value}" >> "${tmp_file}"
  mv "${tmp_file}" "${ENV_FILE}"
}

write_deployment_registry() {
  local contract_id="$1"
  local token_id="$2"
  local admin="$3"
  local deploy_tx="$4"
  local registry_file="${DEPLOYMENTS_DIR}/${NETWORK}.json"
  local explorer_url="https://stellar.expert/explorer/${EXPLORER_NETWORK}/contract/${contract_id}"

  mkdir -p "${DEPLOYMENTS_DIR}"

  node -e '
    const fs = require("node:fs");
    const [file, network, id, explorer, token, admin, deployTx] = process.argv.slice(1);
    let existing = { network, contracts: {} };
    if (fs.existsSync(file)) {
      try {
        existing = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {
        existing = { network, contracts: {} };
      }
    }
    const next = {
      ...existing,
      network,
      contracts: {
        ...(existing.contracts || {}),
        "commitlabs-escrow": {
          id,
          explorer,
          token,
          admin,
          deployTx,
        },
      },
    };
    fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  ' "${registry_file}" "${NETWORK}" "${contract_id}" "${explorer_url}" "${token_id}" "${admin}" "${deploy_tx}"
}

resolve_wasm_path() {
  if [[ -n "${WASM_OVERRIDE}" ]]; then
    [[ -f "${WASM_OVERRIDE}" ]] || fail "COMMITLABS_WASM_PATH points to a missing file: ${WASM_OVERRIDE}"
    printf '%s\n' "${WASM_OVERRIDE}"
    return 0
  fi

  local release_dir="${CONTRACTS_DIR}/target/wasm32-unknown-unknown/release"
  [[ -d "${release_dir}" ]] || fail "Expected build output directory is missing: ${release_dir}"

  mapfile -t wasm_files < <(find "${release_dir}" -maxdepth 1 -type f -name '*.wasm' | sort)

  if [[ "${#wasm_files[@]}" -eq 0 ]]; then
    fail "No wasm artifacts were found in ${release_dir}. Set COMMITLABS_WASM_PATH if your build output lives elsewhere."
  fi

  if [[ "${#wasm_files[@]}" -gt 1 ]]; then
    fail "Multiple wasm artifacts were found in ${release_dir}. Set COMMITLABS_WASM_PATH to choose the escrow contract artifact explicitly."
  fi

  printf '%s\n' "${wasm_files[0]}"
}

build_contract() {
  local build_cmd=(stellar contract build --manifest-path "${MANIFEST_PATH}")

  if [[ -n "${CONTRACT_PACKAGE}" ]]; then
    build_cmd+=(--package "${CONTRACT_PACKAGE}")
  fi

  if [[ "${DRY_RUN}" == "1" ]]; then
    printf '[dry-run] %s\n' "${build_cmd[*]}" >&2
    return 0
  fi

  "${build_cmd[@]}"
}

deploy_contract() {
  local wasm_path="$1"
  local deploy_cmd=(
    stellar contract deploy
    --wasm "${wasm_path}"
    --source-account "${STELLAR_ACCOUNT}"
    --rpc-url "${STELLAR_RPC_URL}"
    --network-passphrase "${STELLAR_NETWORK_PASSPHRASE}"
  )

  if [[ -n "${CONTRACT_ALIAS}" ]]; then
    deploy_cmd+=(--alias "${CONTRACT_ALIAS}")
  fi

  if [[ "${DRY_RUN}" == "1" ]]; then
    printf '[dry-run] %s\n' "${deploy_cmd[*]}" >&2
    printf '%s\n' "${DRY_RUN_CONTRACT_ID}"
    return 0
  fi

  "${deploy_cmd[@]}"
}

initialize_contract() {
  local contract_id="$1"
  local init_cmd=(
    stellar contract invoke
    --id "${contract_id}"
    --source-account "${STELLAR_ACCOUNT}"
    --rpc-url "${STELLAR_RPC_URL}"
    --network-passphrase "${STELLAR_NETWORK_PASSPHRASE}"
    --send yes
    --
    initialize
    --admin "${COMMITLABS_ADMIN_ADDRESS}"
    --token "${COMMITLABS_TOKEN_CONTRACT_ID}"
    --fee_recipient "${COMMITLABS_FEE_RECIPIENT_ADDRESS}"
    --safe_default_penalty_bps "${COMMITLABS_SAFE_DEFAULT_PENALTY_BPS}"
    --balanced_default_penalty_bps "${COMMITLABS_BALANCED_DEFAULT_PENALTY_BPS}"
    --aggressive_default_penalty_bps "${COMMITLABS_AGGRESSIVE_DEFAULT_PENALTY_BPS}"
  )

  if [[ "${DRY_RUN}" == "1" ]]; then
    printf '[dry-run] %s\n' "${init_cmd[*]}" >&2
    return 0
  fi

  "${init_cmd[@]}"
}

main() {
  parse_args "$@"
  configure_network

  require_command node
  require_env STELLAR_ACCOUNT
  require_env COMMITLABS_ADMIN_ADDRESS
  require_env COMMITLABS_TOKEN_CONTRACT_ID
  require_env COMMITLABS_FEE_RECIPIENT_ADDRESS
  require_env COMMITLABS_SAFE_DEFAULT_PENALTY_BPS
  require_env COMMITLABS_BALANCED_DEFAULT_PENALTY_BPS
  require_env COMMITLABS_AGGRESSIVE_DEFAULT_PENALTY_BPS

  [[ -f "${MANIFEST_PATH}" ]] || fail "Contract manifest not found at ${MANIFEST_PATH}"

  validate_stellar_address "${COMMITLABS_ADMIN_ADDRESS}" "COMMITLABS_ADMIN_ADDRESS"
  validate_contract_id "${COMMITLABS_TOKEN_CONTRACT_ID}" "COMMITLABS_TOKEN_CONTRACT_ID"
  validate_stellar_address "${COMMITLABS_FEE_RECIPIENT_ADDRESS}" "COMMITLABS_FEE_RECIPIENT_ADDRESS"
  validate_penalty_bps "${COMMITLABS_SAFE_DEFAULT_PENALTY_BPS}" "COMMITLABS_SAFE_DEFAULT_PENALTY_BPS"
  validate_penalty_bps "${COMMITLABS_BALANCED_DEFAULT_PENALTY_BPS}" "COMMITLABS_BALANCED_DEFAULT_PENALTY_BPS"
  validate_penalty_bps "${COMMITLABS_AGGRESSIVE_DEFAULT_PENALTY_BPS}" "COMMITLABS_AGGRESSIVE_DEFAULT_PENALTY_BPS"

  if [[ "${DRY_RUN}" != "1" ]]; then
    require_command stellar
  fi

  printf 'Building contract workspace from %s (network: %s)\n' "${MANIFEST_PATH}" "${NETWORK}"
  build_contract

  local wasm_path
  wasm_path="${WASM_OVERRIDE}"
  if [[ "${DRY_RUN}" != "1" ]]; then
    wasm_path="$(resolve_wasm_path)"
    printf 'Deploying wasm artifact %s\n' "${wasm_path}"
  else
    printf '[dry-run] skipping wasm artifact resolution\n' >&2
  fi

  local contract_id
  contract_id="$(deploy_contract "${wasm_path}")"
  validate_contract_id "${contract_id}" "Deployed contract id"

  printf 'Initializing contract %s\n' "${contract_id}"
  initialize_contract "${contract_id}"

  local deploy_tx="${DEPLOY_TX}"
  if [[ -z "${deploy_tx}" && "${DRY_RUN}" == "1" ]]; then
    deploy_tx="dry-run"
  fi

  if [[ "${DRY_RUN}" == "1" ]]; then
    printf '[dry-run] will upsert %s: NEXT_PUBLIC_ESCROW_CONTRACT_ID=%s NEXT_PUBLIC_ESCROW_TOKEN_ID=%s\n' \
      "${ENV_FILE}" "${contract_id}" "${COMMITLABS_TOKEN_CONTRACT_ID}" >&2
    printf '[dry-run] will write registry %s/%s.json\n' "${DEPLOYMENTS_DIR}" "${NETWORK}" >&2
  fi

  upsert_env_var NEXT_PUBLIC_ESCROW_CONTRACT_ID "${contract_id}"
  upsert_env_var NEXT_PUBLIC_ESCROW_TOKEN_ID "${COMMITLABS_TOKEN_CONTRACT_ID}"
  write_deployment_registry "${contract_id}" "${COMMITLABS_TOKEN_CONTRACT_ID}" "${COMMITLABS_ADMIN_ADDRESS}" "${deploy_tx}"

  printf '\nDeployment complete (%s).\n' "${NETWORK}"
  printf 'NEXT_PUBLIC_ESCROW_CONTRACT_ID=%s\n' "${contract_id}"
  printf 'NEXT_PUBLIC_ESCROW_TOKEN_ID=%s\n' "${COMMITLABS_TOKEN_CONTRACT_ID}"
  printf 'Updated env file: %s\n' "${ENV_FILE}"
  printf 'Updated registry: %s/%s.json\n' "${DEPLOYMENTS_DIR}" "${NETWORK}"
}

main "$@"
