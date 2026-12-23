import { STELLAR_DECIMALS, formatAmount } from './amount';
import { isStorageAvailable, readRaw, removeRaw, subscribeStorage, writeRaw } from './storage';
import type { DisputeRecord } from '@/lib/soroban/dispute';

import { DISPLAY_APY, type RiskProfile, projectYieldStroops } from './yield';
import { FALLBACK_PROTOCOL_PARAMS } from './protocol';
import type { OnChainCommitment } from './soroban/read';

export type CommitmentType = RiskProfile;
export type CommitmentStatus =
  | 'active'
  | 'pending_funding'
  | 'matured'
  | 'settled'
  | 'exited'
  | 'disputed'
  | 'violated';

export interface TypeSpec {
  id: CommitmentType;
  name: string;
  tagline: string;
  apy: number; // target APY in percent
  maxLoss: number; // max loss % the commitment tolerates
  penalty: number; // early exit penalty %
  minDays: number;
}

export const TYPES: TypeSpec[] = [
  {
    id: 'safe',
    name: 'Safe',
    tagline: 'Capital preservation with tight loss limits.',
    apy: DISPLAY_APY.safe,
    maxLoss: 2,
    penalty: FALLBACK_PROTOCOL_PARAMS.penalties.safe / 100,
    minDays: 7,
  },
  {
    id: 'balanced',
    name: 'Balanced',
    tagline: 'Moderate yield with moderate drawdown tolerance.',
    apy: DISPLAY_APY.balanced,
    maxLoss: 8,
    penalty: FALLBACK_PROTOCOL_PARAMS.penalties.balanced / 100,
    minDays: 14,
  },
  {
    id: 'aggressive',
    name: 'Aggressive',
    tagline: 'Maximum yield, wide loss tolerance, longer lock.',
    apy: DISPLAY_APY.aggressive,
    maxLoss: 20,
    penalty: FALLBACK_PROTOCOL_PARAMS.penalties.aggressive / 100,
    minDays: 30,
  },
];

export interface Commitment {
  id: string;
  type: CommitmentType;
  asset: string;
  /** Principal in base units (7 decimals), as a decimal string of digits. */
  amount: string;
  durationDays: number;
  maxLoss: number;
  penalty: number;
  apy: number;
  createdAt: number; // ms epoch
  status: CommitmentStatus;
  owner: string | null;
  txHash: string | null;
  /** Present and true for sample records loaded from the empty state. */
  demo?: boolean;
  accrued_yield?: string | number | bigint;
  accruedYield?: string | number | bigint;
  /** Present when the commitment is frozen and its dispute record is known. */
  dispute?: DisputeRecord;
  /** Exact amount returned by the contract on early exit (base units, digit string). */
  exitAmount?: string;
  /** Exact penalty deducted by the contract on early exit (base units, digit string). */
  exitPenaltyAmount?: string;
  /** Transaction hash of the confirmed early exit transaction. */
  exitTxHash?: string;
  /** Exact payout returned by the contract on settlement (base units, digit string). */
  settlementAmount?: string;
  /** Transaction hash of the confirmed settlement transaction. */
  settlementTxHash?: string;
  /** True when the unfunded commitment was cancelled instead of refunded. */
  cancelled?: boolean;
}

/** Result of reading persisted commitments; never throws. */
export interface LoadResult {
  items: Commitment[];
  /** Number of records that were present but failed validation. */
  dropped: number;
  /** True when the stored payload could not be understood at all. */
  corrupt: boolean;
  /** True when `localStorage` is unusable, so items only live in memory. */
  storageUnavailable: boolean;
}

const KEY = 'commitlabs.commitments.v1';
const DAY = 86_400_000;
const CURRENT_VERSION = 3;

/** Sane upper bounds so hostile or accidentally huge strings are rejected. */
const MAX_ID = 128;
const MAX_ASSET = 32;
const MAX_OWNER = 256;
const MAX_TX_HASH = 128;

const TYPE_IDS = new Set<string>(TYPES.map((t) => t.id));
export const COMMITMENT_STATUSES: readonly CommitmentStatus[] = [
  'active',
  'pending_funding',
  'matured',
  'settled',
  'exited',
  'disputed',
  'violated',
];
const STATUS_IDS = new Set<string>(COMMITMENT_STATUSES);

export function specFor(type: CommitmentType): TypeSpec {
  return TYPES.find((t) => t.id === type) ?? TYPES[1]!;
}

/** Maps an escrow record to the dashboard model without converting token amounts to numbers. */
export function fromOnChain(c: OnChainCommitment): Commitment {
  const status: CommitmentStatus = (() => {
    switch (c.status) {
      case 'Created':
        return 'pending_funding';
      case 'Funded':
        return 'active';
      case 'Released':
        return 'settled';
      case 'Refunded':
        return 'exited';
      case 'Cancelled':
        return 'exited';
      case 'Disputed':
        return 'disputed';
      case 'Violated':
        return 'violated';
      default:
        throw new Error(`Unsupported on-chain commitment status: ${c.status}`);
    }
  })();
  const risk = c.risk.toLowerCase();
  if (risk !== 'safe' && risk !== 'balanced' && risk !== 'aggressive') {
    throw new Error(`Unsupported on-chain commitment risk profile: ${c.risk}`);
  }
  const type: CommitmentType = risk;
  const spec = specFor(type);
  if (c.amount < 0n) throw new Error('On-chain commitment amount cannot be negative.');

  const durationSeconds = c.maturity - c.createdAt;
  const durationDays = Number(durationSeconds / 86_400n);

  return {
    id: BigInt(c.id).toString(),
    type,
    asset: c.asset,
    amount: c.amount.toString(),
    durationDays,
    maxLoss: spec.maxLoss,
    penalty: c.penaltyBps / 100,
    apy: DISPLAY_APY[type],
    createdAt: Number(c.createdAt) * 1000,
    status,
    owner: c.owner,
    txHash: null,
    accrued_yield: c.accruedYield.toString(),
    ...(c.status === 'Cancelled' ? { cancelled: true } : {}),
  };
}

export function maturityOf(c: Commitment): number {
  return c.createdAt + c.durationDays * DAY;
}

export function effectiveStatus(c: Commitment, now = Date.now()): CommitmentStatus {
  if (c.cancelled) return 'exited';
  if (c.status === 'active' && now >= maturityOf(c)) return 'matured';
  return c.status;
}

export function progressOf(c: Commitment, now = Date.now()): number {
  const total = c.durationDays * DAY;
  return Math.max(0, Math.min(1, (now - c.createdAt) / total));
}

export type CommitmentStatusFilter = CommitmentStatus | 'all';
export type CommitmentSort = 'maturity' | 'amount' | 'created';

export const DEFAULT_COMMITMENT_STATUS: CommitmentStatusFilter = 'all';
export const DEFAULT_COMMITMENT_SORT: CommitmentSort = 'maturity';

export interface CommitmentFilterParams {
  q?: string | null;
  status?: string | null;
  sort?: string | null;
}

export interface NormalizedCommitmentFilters {
  q: string;
  status: CommitmentStatusFilter;
  sort: CommitmentSort;
}

/** Coerces untrusted URL/query values to supported filters; invalid values fall back to defaults. */
export function normalizeCommitmentFilters(
  params: CommitmentFilterParams = {},
): NormalizedCommitmentFilters {
  const status =
    typeof params.status === 'string' &&
    (params.status === 'all' || STATUS_IDS.has(params.status))
      ? (params.status as CommitmentStatusFilter)
      : DEFAULT_COMMITMENT_STATUS;
  const sort =
    params.sort === 'maturity' || params.sort === 'amount' || params.sort === 'created'
      ? params.sort
      : DEFAULT_COMMITMENT_SORT;
  return {
    q: typeof params.q === 'string' ? params.q.trim() : '',
    status,
    sort,
  };
}

/**
 * Filters by id/asset text and effective status, then sorts a copy.
 * Maturity and amount are ascending (amount compares BigInt); created is newest first.
 */
export function filterAndSortCommitments(
  list: readonly Commitment[],
  params: CommitmentFilterParams = {},
  now = Date.now(),
): Commitment[] {
  const { q, status, sort } = normalizeCommitmentFilters(params);
  const needle = q.toLowerCase();
  const filtered = list.filter((c) => {
    if (status !== 'all' && effectiveStatus(c, now) !== status) return false;
    if (!needle) return true;
    return c.id.toLowerCase().includes(needle) || c.asset.toLowerCase().includes(needle);
  });

  return filtered.sort((a, b) => {
    if (sort === 'amount') {
      const left = BigInt(a.amount);
      const right = BigInt(b.amount);
      return left < right ? -1 : left > right ? 1 : 0;
    }
    if (sort === 'created') return b.createdAt - a.createdAt;
    return maturityOf(a) - maturityOf(b);
  });
}

/**
 * Projected yield in base units, using the contract's integer math
 * (`projectYieldStroops`) on the exact stored principal.
 */
export function projectedYield(c: Commitment): bigint {
  return projectYieldStroops(BigInt(c.amount), c.durationDays, c.type);
}

let fallbackCounter = 0;

/** In-memory store used only when `localStorage` writes fail (private mode, quota). */
let memoryStore: Commitment[] | null = null;

/**
 * Generates a collision-resistant id. Uses `crypto.randomUUID()` when
 * available, otherwise 64 random bits from `crypto.getRandomValues`. Only
 * falls back to a timestamp/counter when the Crypto API is missing entirely.
 */
export function newId(): string {
  const crypto = globalThis.crypto;
  if (crypto && typeof crypto.randomUUID === 'function') {
    return `CMT-${crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`;
  }
  if (crypto && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    return `CMT-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
  }
  fallbackCounter += 1;
  return `CMT-${(Date.now().toString(16) + fallbackCounter.toString(16)).toUpperCase()}`;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Converts a stored amount to base-unit digits. Records written before exact
 * amounts hold a float in whole units (`2500.5`); those go through
 * `toFixed(STELLAR_DECIMALS)` so binary noise like 0.1 + 0.2 lands on 0.3, then
 * scale to base units. Current records already hold digit strings. Anything
 * else (negative, NaN, exponent form from huge floats, junk) returns null.
 */
export function normalizeStoredAmount(value: unknown): string | null {
  if (typeof value === 'string') return /^\d+$/.test(value) ? value.replace(/^0+(?=\d)/, '') : null;
  if (!isFiniteNumber(value) || value < 0) return null;
  const fixed = value.toFixed(STELLAR_DECIMALS);
  if (!/^\d+\.\d+$/.test(fixed)) return null;
  return fixed.replace('.', '').replace(/^0+(?=\d)/, '');
}

function isBoundedString(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

/**
 * Validates a single untrusted value into a `Commitment`, returning null when
 * it cannot be trusted. Numeric fields must be finite and non-negative; string
 * fields must be present and within sane length limits.
 */
export function validateCommitment(value: unknown): Commitment | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;

  if (!isBoundedString(o.id, MAX_ID)) return null;
  if (typeof o.type !== 'string' || !TYPE_IDS.has(o.type)) return null;
  if (!isBoundedString(o.asset, MAX_ASSET)) return null;
  const amount = normalizeStoredAmount(o.amount);
  if (amount === null) return null;
  if (!isFiniteNumber(o.durationDays) || o.durationDays <= 0) return null;
  if (!isFiniteNumber(o.maxLoss) || o.maxLoss < 0) return null;
  if (!isFiniteNumber(o.penalty) || o.penalty < 0) return null;
  if (!isFiniteNumber(o.apy) || o.apy < 0) return null;
  if (!isFiniteNumber(o.createdAt) || o.createdAt < 0) return null;
  if (typeof o.status !== 'string' || !STATUS_IDS.has(o.status as CommitmentStatus)) return null;
  if (o.cancelled !== undefined && typeof o.cancelled !== 'boolean') return null;
  if (o.owner !== null && o.owner !== undefined && !isBoundedString(o.owner, MAX_OWNER)) return null;
  if (o.txHash !== null && o.txHash !== undefined && !isBoundedString(o.txHash, MAX_TX_HASH)) {
    return null;
  }

  const exitAmount = o.exitAmount !== undefined ? normalizeStoredAmount(o.exitAmount) : undefined;
  const exitPenaltyAmount =
    o.exitPenaltyAmount !== undefined ? normalizeStoredAmount(o.exitPenaltyAmount) : undefined;
  const exitTxHash = isBoundedString(o.exitTxHash, MAX_TX_HASH) ? o.exitTxHash : undefined;
  const settlementAmount =
    o.settlementAmount !== undefined ? normalizeStoredAmount(o.settlementAmount) : undefined;
  const settlementTxHash = isBoundedString(o.settlementTxHash, MAX_TX_HASH)
    ? o.settlementTxHash
    : undefined;

  return {
    id: o.id,
    type: o.type as CommitmentType,
    asset: o.asset,
    amount,
    durationDays: o.durationDays,
    maxLoss: o.maxLoss,
    penalty: o.penalty,
    apy: o.apy,
    createdAt: o.createdAt,
    status: o.status as CommitmentStatus,
    owner: typeof o.owner === 'string' ? o.owner : null,
    txHash: typeof o.txHash === 'string' ? o.txHash : null,
    ...(o.demo === true ? { demo: true } : {}),
    ...(o.dispute !== undefined ? { dispute: o.dispute as DisputeRecord } : {}),
    ...(exitAmount ? { exitAmount } : {}),
    ...(exitPenaltyAmount ? { exitPenaltyAmount } : {}),
    ...(exitTxHash ? { exitTxHash } : {}),
    ...(settlementAmount ? { settlementAmount } : {}),
    ...(settlementTxHash ? { settlementTxHash } : {}),
    ...(o.cancelled === true ? { cancelled: true } : {}),
  };
}

/**
 * Migration pipeline. Each step receives the output of the previous step (the
 * raw parsed JSON for the first step) and returns the next shape. To support a
 * future schema version, append a step; never remove or reorder existing ones.
 *
 * Step 1: v1 (bare `Commitment[]`) -> v2 (`{ version: 2, items: [...] }`).
 * Step 2: v2 -> v3, amounts become base-unit digit strings. The conversion itself
 * is `normalizeStoredAmount` inside `validateCommitment`; this step only bumps the
 * version so `loadCommitments` rewrites legacy numeric amounts in place.
 */
const MIGRATIONS: ReadonlyArray<(value: unknown) => unknown> = [
  (value) => (Array.isArray(value) ? { version: 2, items: value } : value),
  (value) =>
    value && typeof value === 'object' && (value as { version?: unknown }).version === 2
      ? { ...(value as object), version: 3 }
      : value,
];

/** Runs the migration pipeline over a raw parsed value. */
export function migrate(raw: unknown): unknown {
  return MIGRATIONS.reduce((value, step) => step(value), raw);
}

function envelopeItems(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    const items = (value as { items?: unknown }).items;
    if (Array.isArray(items)) return items;
  }
  return null;
}

function isCanonical(value: unknown): boolean {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (value as { version?: unknown }).version === CURRENT_VERSION
  );
}

/**
 * Reads commitments from storage without ever throwing.
 *
 * Valid records are returned in `items`; invalid ones are dropped and counted.
 * A completely unreadable payload is reported via `corrupt`. When storage is
 * unavailable the returned items come from an in-memory session store.
 */
export function loadCommitments(): LoadResult {
  if (memoryStore) {
    return { items: memoryStore, dropped: 0, corrupt: false, storageUnavailable: true };
  }

  if (!isStorageAvailable()) {
    return { items: [], dropped: 0, corrupt: false, storageUnavailable: true };
  }

  const raw = readRaw(KEY);
  if (raw === null) {
    return { items: [], dropped: 0, corrupt: false, storageUnavailable: false };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { items: [], dropped: 0, corrupt: true, storageUnavailable: false };
  }

  const items = envelopeItems(migrate(parsed));
  if (!items) {
    return { items: [], dropped: 0, corrupt: true, storageUnavailable: false };
  }

  let dropped = 0;
  const valid: Commitment[] = [];
  for (const candidate of items) {
    const commitment = validateCommitment(candidate);
    if (commitment) valid.push(commitment);
    else dropped += 1;
  }

  // Persist the migrated/cleaned payload so future reads are cheap and v1 data
  // is upgraded in place without loss.
  let storageUnavailable = false;
  if (!isCanonical(parsed) || dropped > 0) {
    storageUnavailable = !saveCommitments(valid);
  }

  return { items: valid, dropped, corrupt: false, storageUnavailable };
}

/**
 * Persists commitments. Returns false when they could not be written; in that
 * case they are retained in memory for the rest of the session.
 */
export function saveCommitments(list: Commitment[]): boolean {
  const ok = writeRaw(KEY, JSON.stringify({ version: CURRENT_VERSION, items: list }));
  memoryStore = ok ? null : list;
  return ok;
}

/** Maximum accepted size of an import file, in bytes. */
export const MAX_IMPORT_BYTES = 1024 * 1024;

export type ImportMode = 'merge' | 'replace';

export interface ImportResult {
  /** Items accepted from the file (after validation). */
  imported: number;
  /** Items rejected by validation. */
  dropped: number;
  /** Total items now stored after the import. */
  total: number;
}

/** Serializes the current commitments as a versioned JSON document. */
export function exportCommitments(list: Commitment[]): string {
  return JSON.stringify({ version: CURRENT_VERSION, items: list }, null, 2);
}

/**
 * Imports commitments from JSON text. Rejects oversized input before parsing,
 * runs each item through `migrate` + `validateCommitment`, and never overrides
 * on-chain fields of an existing record: in merge mode local records keep their
 * `txHash`, `owner`, `status`, `exitTxHash`, and dispute data, and only the
 * newer `createdAt` wins for the rest. Throws on non-JSON or oversized input.
 */
export function importCommitments(text: string, mode: ImportMode): ImportResult {
  if (new TextEncoder().encode(text).length > MAX_IMPORT_BYTES) {
    throw new Error('Import file exceeds 1 MB.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Import file is not valid JSON.');
  }

  const items = envelopeItems(migrate(parsed));
  if (!items) throw new Error('Import file has no commitments list.');

  let dropped = 0;
  const incoming: Commitment[] = [];
  for (const candidate of items) {
    const commitment = validateCommitment(candidate);
    if (commitment) incoming.push(commitment);
    else dropped += 1;
  }

  const current = mode === 'replace' ? [] : loadCommitments().items;
  const byId = new Map<string, Commitment>();
  for (const c of current) byId.set(c.id, c);

  for (const c of incoming) {
    const local = byId.get(c.id);
    if (!local) {
      byId.set(c.id, c);
      continue;
    }
    // Merge by id: keep the newest local fields, but never let the import
    // overwrite on-chain state (txHash, owner, status, exit and dispute data).
    const newer = c.createdAt > local.createdAt ? c : local;
    byId.set(c.id, {
      ...newer,
      txHash: local.txHash,
      owner: local.owner,
      status: local.status,
      ...(local.cancelled ? { cancelled: true } : {}),
      ...(local.exitTxHash !== undefined ? { exitTxHash: local.exitTxHash } : {}),
      ...(local.exitAmount !== undefined ? { exitAmount: local.exitAmount } : {}),
      ...(local.exitPenaltyAmount !== undefined ? { exitPenaltyAmount: local.exitPenaltyAmount } : {}),
      ...(local.dispute !== undefined ? { dispute: local.dispute } : {}),
    });
  }

  const merged = [...byId.values()];
  if (!saveCommitments(merged)) {
    // Storage unavailable: saveCommitments already retained the list in memory.
  }

  return { imported: incoming.length, dropped, total: merged.length };
}

/** Clears persisted commitments and any in-memory fallback. */
export function resetCommitments(): void {
  memoryStore = null;
  removeRaw(KEY);
}

/** Subscribes to cross-tab changes of the commitments key. */
export function subscribeCommitments(handler: () => void): () => void {
  return subscribeStorage(KEY, handler);
}

/**
 * Opt-in sample records for the dashboard empty state. They are flagged with
 * `demo: true` so the UI can label them honestly.
 */
export function sampleCommitments(): Commitment[] {
  const now = Date.now();
  return [
    {
      id: newId(),
      type: 'balanced',
      asset: 'USDC',
      amount: '25000000000',
      durationDays: 30,
      maxLoss: 8,
      penalty: FALLBACK_PROTOCOL_PARAMS.penalties.balanced / 100,
      apy: DISPLAY_APY.balanced,
      createdAt: now - 12 * DAY,
      status: 'active',
      owner: null,
      txHash: null,
      demo: true,
    },
    {
      id: newId(),
      type: 'safe',
      asset: 'XLM',
      amount: '100000000000',
      durationDays: 14,
      maxLoss: 2,
      penalty: FALLBACK_PROTOCOL_PARAMS.penalties.safe / 100,
      apy: DISPLAY_APY.safe,
      createdAt: now - 20 * DAY,
      status: 'active',
      owner: null,
      txHash: null,
      demo: true,
    },
  ];
}

export function fmt(n: number, digits = 2): string {
  return n.toLocaleString('en-US', { maximumFractionDigits: digits });
}

/** Abbreviated base-unit display for summaries; use `formatAmount` for full precision. */
export function fmtUnits(value: bigint, maxFraction = 2): string {
  return formatAmount(value, STELLAR_DECIMALS, { maxFraction });
}
