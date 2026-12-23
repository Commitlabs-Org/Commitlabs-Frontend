import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const repoRoot = process.cwd()
const bashPath = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash'
const scriptPath = 'contracts/scripts/deploy.sh'
const wrapperPath = 'contracts/scripts/deploy-testnet.sh'

const CONTRACT_ID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4'
const TOKEN_ID = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const ADMIN_ADDRESS = 'GBQ6M5OBU64ATKSRH4OKW2IFQCB5R6Q73F4VMK6KQ37C5G6GQ6FJTYA3'
const FEE_RECIPIENT = 'GC3C4X5R7N2X7CII7SPRD4U6ZLKZKAJZDW6N4Q4QAV3FJ7Q3N7GJ5P6L'

function toMsysPath(filePath) {
  if (process.platform !== 'win32') return filePath
  return filePath.replace(/^([A-Za-z]):\\/, (_, drive) => `/${drive.toLowerCase()}/`).replace(/\\/g, '/')
}

function baseEnv(tempDir, extra = {}) {
  const envFile = join(tempDir, '.env.local')
  const deploymentsDir = join(tempDir, 'deployments')
  return {
    ...process.env,
    DRY_RUN: '1',
    DRY_RUN_CONTRACT_ID: CONTRACT_ID,
    STELLAR_ACCOUNT: 'deployer',
    COMMITLABS_ADMIN_ADDRESS: ADMIN_ADDRESS,
    COMMITLABS_TOKEN_CONTRACT_ID: TOKEN_ID,
    COMMITLABS_FEE_RECIPIENT_ADDRESS: FEE_RECIPIENT,
    COMMITLABS_SAFE_DEFAULT_PENALTY_BPS: '200',
    COMMITLABS_BALANCED_DEFAULT_PENALTY_BPS: '300',
    COMMITLABS_AGGRESSIVE_DEFAULT_PENALTY_BPS: '500',
    COMMITLABS_ENV_FILE: toMsysPath(envFile),
    COMMITLABS_DEPLOYMENTS_DIR: toMsysPath(deploymentsDir),
    ...extra,
  }
}

test('dry run writes NEXT_PUBLIC_ESCROW_CONTRACT_ID and NEXT_PUBLIC_ESCROW_TOKEN_ID', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'commitlabs-deploy-test-'))
  try {
    const result = spawnSync(bashPath, [scriptPath, '--network', 'testnet'], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: baseEnv(tempDir),
    })

    assert.equal(result.status, 0, `dry-run failed:\n${result.stderr}`)
    const envContent = readFileSync(join(tempDir, '.env.local'), 'utf8')
    assert.match(envContent, new RegExp(`^NEXT_PUBLIC_ESCROW_CONTRACT_ID=${CONTRACT_ID}$`, 'm'))
    assert.match(envContent, new RegExp(`^NEXT_PUBLIC_ESCROW_TOKEN_ID=${TOKEN_ID}$`, 'm'))
    assert.match(result.stderr, /\[dry-run\] will upsert/)
    assert.match(result.stderr, /--safe_default_penalty_bps\s+200/)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('dry run writes deployments/futurenet.json matching NetworkDeployment shape', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'commitlabs-deploy-futurenet-'))
  try {
    const result = spawnSync(bashPath, [scriptPath, '--network', 'futurenet'], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: baseEnv(tempDir),
    })

    assert.equal(result.status, 0, `futurenet dry-run failed:\n${result.stderr}`)
    const registry = JSON.parse(readFileSync(join(tempDir, 'deployments', 'futurenet.json'), 'utf8'))
    assert.equal(registry.network, 'futurenet')
    assert.ok(registry.contracts && typeof registry.contracts === 'object')
    const entry = registry.contracts['commitlabs-escrow']
    assert.ok(entry, 'commitlabs-escrow entry should exist')
    assert.equal(entry.id, CONTRACT_ID)
    assert.equal(entry.explorer, `https://stellar.expert/explorer/futurenet/contract/${CONTRACT_ID}`)
    assert.equal(entry.token, TOKEN_ID)
    assert.equal(entry.admin, ADMIN_ADDRESS)
    assert.equal(typeof entry.deployTx, 'string')
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('rejects mainnet without ALLOW_MAINNET=1', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'commitlabs-deploy-mainnet-'))
  try {
    const result = spawnSync(bashPath, [scriptPath, '--network', 'mainnet'], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: baseEnv(tempDir, { ALLOW_MAINNET: '0' }),
    })

    assert.notEqual(result.status, 0, 'mainnet without ALLOW_MAINNET=1 should fail')
    assert.match(result.stderr, /ALLOW_MAINNET=1/)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('deploy-testnet.sh delegates to deploy.sh --network testnet', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'commitlabs-deploy-wrapper-'))
  try {
    const result = spawnSync(bashPath, [wrapperPath], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: baseEnv(tempDir),
    })

    assert.equal(result.status, 0, `wrapper dry-run failed:\n${result.stderr}`)
    const registry = JSON.parse(readFileSync(join(tempDir, 'deployments', 'testnet.json'), 'utf8'))
    assert.equal(registry.network, 'testnet')
    assert.equal(registry.contracts['commitlabs-escrow'].id, CONTRACT_ID)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})
