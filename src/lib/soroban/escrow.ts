import { invokeContract, prepareInvocation, simulateRead, submitPrepared, type PreparedInvocation } from './tx';
import { Address, nativeToScVal, scValToNative, StrKey, xdr } from '@stellar/stellar-sdk';
import { getCommitment, simulateEscrowRead, type ReadOptions } from './read';
import { TxError } from './errors';
import {
  DisputeCategory,
  MAX_DISPUTE_REASON,
  type DisputeRecord,
} from './dispute';

export { DisputeCategory, DISPUTE_CATEGORY_LABELS, MAX_DISPUTE_REASON } from './dispute';
export type { DisputeRecord } from './dispute';
export { submitPrepared } from './tx';
export type { PreparedInvocation } from './tx';

/** Friendly human-readable labels for escrow contract methods. */
export const ESCROW_METHOD_LABELS: Record<string, string> = {
  create_commitment: 'Create commitment',
  create_commitment_default: 'Create commitment',
  create_commitment_with_default: 'Create commitment',
  fund_escrow: 'Fund escrow',
  release: 'Release matured commitment',
  settle_commitment: 'Settle commitment',
  refund: 'Early exit refund',
  refund_partial: 'Partial early exit refund',
  early_exit_commitment: 'Early exit commitment',
  dispute: 'Report a problem (open dispute)',
  dispute_with_category: 'Report a problem (open dispute)',
  resolve_dispute: 'Resolve dispute',
  cancel_commitment: 'Cancel commitment',
  record_attestation: 'Record compliance attestation',
  transfer_ownership: 'Transfer commitment ownership',
  accept_ownership: 'Accept commitment ownership',
  cancel_ownership_transfer: 'Cancel ownership transfer',
  pause: 'Pause escrow contract',
  unpause: 'Unpause escrow contract',
  deposit_yield_pool: 'Deposit into yield pool',
  withdraw_yield_pool: 'Withdraw from yield pool',
};

export function getMethodLabel(method: string): string {
  return ESCROW_METHOD_LABELS[method] ?? method;
}

export interface OpenDisputeParams {
  commitmentId: string;
  caller: string;
  category?: DisputeCategory;
  reason: string;
}

export interface OpenDisputeResult {
  transactionHash: string;
}

export interface ResolveDisputeParams {
  commitmentId: string;
  caller: string;
  releaseToOwner: boolean;
}

export interface ResolveDisputeResult {
  transactionHash: string;
  releaseToOwner: boolean;
  paidAmount: bigint | null;
}

export interface EarlyExitParams {
  commitmentId: string;
  caller: string;
}

export interface EarlyExitResult {
  transactionHash: string;
  exitAmount: bigint;
  penaltyAmount: bigint;
  finalStatus: string;
}

export interface SettleCommitmentParams {
  commitmentId: string;
  caller: string;
}

export interface SettleCommitmentResult {
  transactionHash: string;
  settlementAmount: bigint;
  finalStatus: string;
}

export interface CancelCommitmentParams {
  commitmentId: string;
  caller: string;
}

export interface CancelCommitmentResult {
  transactionHash: string;
}

export interface RefundPartialParams {
  commitmentId: string;
  caller: string;
  amount: bigint;
}

export interface RefundPartialResult {
  transactionHash: string;
  refundAmount: bigint;
}

export interface PendingTransferRecord {
  to: string;
  expiresAt: Date;
  rawExpiresAt: bigint;
}

export interface IncomingTransferOffer {
  id: string;
  amount: string;
  asset: string;
  owner: string;
  expiresAt: Date;
  rawExpiresAt: bigint;
}

export interface ProposeTransferParams {
  commitmentId: string;
  caller: string;
  newOwner: string;
}

export interface AcceptTransferParams {
  commitmentId: string;
  caller: string;
}

export interface CancelTransferParams {
  commitmentId: string;
  caller: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toCommitmentId(commitmentId: string): number | null {
  const id = Number(commitmentId);
  if (!Number.isFinite(id) || !Number.isInteger(id) || id < 0 || id > Number.MAX_SAFE_INTEGER) {
    return null;
  }
  return id;
}

function pick(source: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (source[key] !== undefined) return source[key];
  }
  return undefined;
}

function toDisputeDate(value: unknown): Date {
  const seconds = Number(value);
  return Number.isFinite(seconds) ? new Date(seconds * 1000) : new Date(0);
}

function decodePositional(parts: unknown[]): DisputeRecord {
  const [reasonCategory, reasonText, disputedAt, disputedBy] = parts;
  return {
    reasonCategory: normalizeCategory(reasonCategory),
    reasonText: String(reasonText ?? ''),
    disputedAt: toDisputeDate(disputedAt),
    disputedBy: String(disputedBy ?? ''),
  };
}

/**
 * Decodes a `get_dispute` return value. On-chain the contract returns
 * `Option<DisputeRecord>`: `scValToNative` renders `Option` as a vec (`[]` for
 * `None`, `[record]` for `Some`) and the `#[contracttype]` struct as a map keyed
 * by its Rust field names. Positional and `{ some }` / `{ none }` shapes are
 * tolerated too so the decoder is resilient to SDK/encoder differences.
 */
export function decodeDisputeRecord(value: unknown): DisputeRecord | null {
  let current: unknown = value;

  if (Array.isArray(current)) {
    if (current.length === 0) return null;
    if (current.length === 1) current = current[0];
    else if (current.length >= 4) return decodePositional(current);
    else return null;
  }

  if (isPlainObject(current)) {
    if ('none' in current) return null;
    if ('some' in current) current = current.some;
  }

  if (Array.isArray(current)) {
    if (current.length === 0) return null;
    if (current.length === 1) current = current[0];
    else if (current.length >= 4) return decodePositional(current);
    else return null;
  }

  if (!isPlainObject(current)) return null;

  const reasonCategory = pick(current, 'reasonCategory', 'reason_category');
  if (reasonCategory === undefined) return null;

  return {
    reasonCategory: normalizeCategory(reasonCategory),
    reasonText: String(pick(current, 'reasonText', 'reason_text') ?? ''),
    disputedAt: toDisputeDate(pick(current, 'disputedAt', 'disputed_at')),
    disputedBy: String(pick(current, 'disputedBy', 'disputed_by') ?? ''),
  };
}

function normalizeCategory(value: unknown): DisputeCategory {
  const category = Number(value);
  return Number.isInteger(category) && category >= 0 && category <= DisputeCategory.Other
    ? (category as DisputeCategory)
    : DisputeCategory.Other;
}

function validateDisputeInput({ commitmentId, caller, category, reason }: OpenDisputeParams) {
  const trimmed = (reason ?? '').trim();
  if (!trimmed) {
    throw new TxError('failed', 'Please describe the problem you want to report.');
  }
  if (trimmed.length > MAX_DISPUTE_REASON) {
    throw new TxError('failed', `The reason must be ${MAX_DISPUTE_REASON} characters or less.`);
  }

  const id = toCommitmentId(commitmentId);
  if (id === null) {
    throw new TxError('failed', 'This commitment is not on-chain and cannot be disputed.', {
      hint: 'Fund the commitment on-chain first, then report the problem.',
    });
  }

  const resolvedCategory = normalizeCategory(category ?? DisputeCategory.Other);
  const callerArg = /^[GC][A-Z2-7]{55}$/.test(caller)
    ? nativeToScVal(Address.fromString(caller))
    : nativeToScVal(caller);

  return {
    method: 'dispute_with_category',
    args: [
      nativeToScVal(BigInt(id)),
      callerArg,
      nativeToScVal(resolvedCategory, { type: 'u32' }),
      nativeToScVal(trimmed),
    ],
    legacyArgs: [nativeToScVal(BigInt(id)), callerArg, nativeToScVal(trimmed)],
    source: caller,
    signer: caller,
  };
}

function isMissingMethodError(error: unknown): boolean {
  const parts: string[] = [];
  if (error instanceof TxError) {
    if (error.code !== undefined) return false;
    parts.push(error.message);
    if (error.details) parts.push(error.details);
  } else if (error instanceof Error) {
    parts.push(error.message);
  } else if (typeof error === 'string') {
    parts.push(error);
  }
  const text = parts.join('\n');
  return /(?:missing|unknown|unrecognized|not found|no such).*(?:function|method|symbol|dispute_with_category)|(?:function|method|dispute_with_category).*(?:missing|unknown|not found|does not exist)|Error\s*\(\s*WasmVm\s*,\s*(?:MissingValue|InvalidAction)\s*\)|MissingValue/i.test(
    text,
  );
}

/**
 * Reads a bounded page of currently open dispute ids. Returns null only when
 * the deployed contract predates `get_open_disputes`.
 */
export async function getOpenDisputes(
  start: number,
  limit: number,
): Promise<string[] | null> {
  try {
    const raw = await simulateEscrowRead('get_open_disputes', [
      nativeToScVal(start, { type: 'u32' }),
      nativeToScVal(limit, { type: 'u32' }),
    ]);
    if (!Array.isArray(raw)) {
      throw new TypeError('Expected get_open_disputes to return an array of commitment ids.');
    }
    return raw.map((id) => {
      if (typeof id === 'bigint' && id >= 0n) return id.toString();
      if (typeof id === 'string' && /^\d+$/.test(id)) return id;
      if (typeof id === 'number' && Number.isSafeInteger(id) && id >= 0) return String(id);
      throw new TypeError('get_open_disputes returned an invalid commitment id.');
    });
  } catch (error) {
    if (isMissingMethodError(error)) return null;
    throw error;
  }
}

/**
 * Prepares and simulates `dispute_with_category(commitment_id, caller, category, reason)`
 * without prompting the wallet to sign. Falls back to legacy `dispute` if the
 * deployed contract does not expose `dispute_with_category`.
 */
export async function prepareDispute(params: OpenDisputeParams): Promise<PreparedInvocation> {
  const { legacyArgs, ...invocation } = validateDisputeInput(params);
  try {
    return await prepareInvocation(invocation);
  } catch (err) {
    if (isMissingMethodError(err)) {
      return prepareInvocation({
        method: 'dispute',
        args: legacyArgs,
        source: invocation.source,
        signer: invocation.signer,
      });
    }
    throw err;
  }
}

/** Flag a funded commitment as disputed, freezing release and refund until the
 * operator resolves it. Submits `dispute_with_category(commitment_id, caller, category, reason)`
 * via Freighter, falling back to `dispute` on older contract deployments. */
export async function openDispute(params: OpenDisputeParams): Promise<OpenDisputeResult> {
  const { legacyArgs, ...invocation } = validateDisputeInput(params);
  try {
    return await invokeContract(invocation);
  } catch (err) {
    if (isMissingMethodError(err)) {
      return invokeContract({
        method: 'dispute',
        args: legacyArgs,
        source: invocation.source,
        signer: invocation.signer,
      });
    }
    throw err;
  }
}

/** Read the dispute record for a commitment, if one exists. Returns null when
 * there is no dispute or the commitment id cannot be resolved on-chain. */
export async function getDispute(commitmentId: string, source?: string): Promise<DisputeRecord | null> {
  const id = toCommitmentId(commitmentId);
  if (id === null) return null;

  const result = await simulateRead({ method: 'get_dispute', args: [nativeToScVal(BigInt(id))], source });
  if (result.error || result.result == null) return null;

  return decodeDisputeRecord(scValToNative(result.result as unknown as xdr.ScVal));
}

/**
 * Admin-only resolution of a disputed commitment via
 * `resolve_dispute(commitment_id, release_to_owner)`.
 *
 * When `releaseToOwner` is `true`, principal (plus accrued yield if matured)
 * is released to the commitment owner. When `false`, the commitment is
 * refunded to the owner minus the configured penalty (which goes to the fee
 * recipient) and accrued yield is forfeited.
 */
export async function resolveDispute({
  commitmentId,
  caller,
  releaseToOwner,
}: ResolveDisputeParams): Promise<ResolveDisputeResult> {
  const id = toCommitmentId(commitmentId);
  if (id === null) {
    throw new TxError('failed', 'This commitment is not on-chain and cannot be resolved.', {
      hint: 'Only on-chain commitments with a numeric id can be resolved via the contract.',
    });
  }

  const trimmedCaller = (caller ?? '').trim();
  if (!trimmedCaller) {
    throw new TxError('failed', 'An admin wallet address is required to resolve a dispute.');
  }

  const res = await invokeContract({
    method: 'resolve_dispute',
    args: [
      nativeToScVal(BigInt(id), { type: 'u64' }),
      nativeToScVal(Boolean(releaseToOwner), { type: 'bool' }),
    ],
    source: trimmedCaller,
    signer: trimmedCaller,
  });

  let paidAmount: bigint | null = null;
  if (res.returnValue) {
    try {
      paidAmount = toBigIntAmount(scValToNative(res.returnValue));
    } catch {
      paidAmount = null;
    }
  }

  return {
    transactionHash: res.transactionHash,
    releaseToOwner: Boolean(releaseToOwner),
    paidAmount,
  };
}

function toBigIntAmount(value: unknown): bigint | null {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value)) {
    return BigInt(value);
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  return null;
}

function normalizeFinalStatus(value: unknown, fallback = 'exited'): string {
  if (Array.isArray(value)) {
    return String(value[0] ?? fallback);
  }
  if (value === undefined || value === null) return fallback;
  return String(value);
}

/**
 * Decodes an `EarlyExitResult` returned by `early_exit_commitment`:
 * `{ exit_amount, penalty_amount, final_status }`.
 */
export function decodeEarlyExitResult(
  value: unknown,
): Omit<EarlyExitResult, 'transactionHash'> | null {
  if (Array.isArray(value)) {
    if (value.length < 2) return null;
    const exitAmount = toBigIntAmount(value[0]);
    const penaltyAmount = toBigIntAmount(value[1]);
    if (exitAmount === null || penaltyAmount === null) return null;
    return {
      exitAmount,
      penaltyAmount,
      finalStatus: normalizeFinalStatus(value[2]),
    };
  }

  if (!isPlainObject(value)) return null;

  const exitAmount = toBigIntAmount(pick(value, 'exit_amount', 'exitAmount'));
  const penaltyAmount = toBigIntAmount(pick(value, 'penalty_amount', 'penaltyAmount'));
  if (exitAmount === null || penaltyAmount === null) return null;

  return {
    exitAmount,
    penaltyAmount,
    finalStatus: normalizeFinalStatus(pick(value, 'final_status', 'finalStatus')),
  };
}

/**
 * Decodes a `SettlementResult` returned by `settle_commitment`:
 * `{ settlement_amount, final_status }`.
 */
export function decodeSettlementResult(
  value: unknown,
): Omit<SettleCommitmentResult, 'transactionHash'> | null {
  if (Array.isArray(value)) {
    if (value.length < 1) return null;
    const settlementAmount = toBigIntAmount(value[0]);
    if (settlementAmount === null) return null;
    return {
      settlementAmount,
      finalStatus: normalizeFinalStatus(value[1], 'settled'),
    };
  }

  if (!isPlainObject(value)) return null;

  const settlementAmount = toBigIntAmount(
    pick(value, 'settlement_amount', 'settlementAmount'),
  );
  if (settlementAmount === null) return null;

  return {
    settlementAmount,
    finalStatus: normalizeFinalStatus(
      pick(value, 'final_status', 'finalStatus'),
      'settled',
    ),
  };
}

/**
 * Settle a matured on-chain commitment via
 * `settle_commitment(commitment_id, caller)`. The connected wallet must be the
 * commitment owner; `invokeContract` enforces that `source` and `signer` both
 * match the connected wallet before any transaction is signed.
 */
export async function settleCommitment({
  commitmentId,
  caller,
}: SettleCommitmentParams): Promise<SettleCommitmentResult> {
  const id = toCommitmentId(commitmentId);
  if (id === null) {
    throw new TxError('failed', 'This commitment is not on-chain and cannot be settled.', {
      hint: 'Only on-chain commitments with a numeric id can be settled via the contract.',
    });
  }

  const res = await invokeContract({
    method: 'settle_commitment',
    args: [nativeToScVal(BigInt(id), { type: 'u64' }), nativeToScVal(Address.fromString(caller))],
    source: caller,
    signer: caller,
  });

  const rawResult =
    res.decodedReturnValue ?? (res.returnValue !== undefined ? scValToNative(res.returnValue) : undefined);
  const decoded = decodeSettlementResult(rawResult);
  if (!decoded) {
    throw new TxError(
      'failed',
      'Settlement transaction succeeded, but the contract result could not be decoded.',
      { transactionHash: res.transactionHash },
    );
  }

  return {
    transactionHash: res.transactionHash,
    ...decoded,
  };
}

/**
 * Cancel an unfunded on-chain commitment via
 * `cancel_commitment(commitment_id, caller)`. The caller must be the owner
 * before the funding deadline; cancellation is permissionless after expiry.
 */
export async function cancelCommitment({
  commitmentId,
  caller,
}: CancelCommitmentParams): Promise<CancelCommitmentResult> {
  const id = toCommitmentId(commitmentId);
  if (id === null) {
    throw new TxError('failed', 'This commitment is not on-chain and cannot be cancelled.', {
      hint: 'Only on-chain commitments with a numeric id can be cancelled via the contract.',
    });
  }

  const res = await invokeContract({
    method: 'cancel_commitment',
    args: [
      nativeToScVal(BigInt(id), { type: 'u64' }),
      nativeToScVal(Address.fromString(caller)),
    ],
    source: caller,
    signer: caller,
  });

  return { transactionHash: res.transactionHash };
}

/**
 * Exit an active on-chain commitment early via `early_exit_commitment(commitment_id, caller)`.
 * Returns the exact `exitAmount`, `penaltyAmount`, and `finalStatus` decoded from the
 * contract's `EarlyExitResult`.
 */
export async function earlyExitCommitment({
  commitmentId,
  caller,
}: EarlyExitParams): Promise<EarlyExitResult> {
  const id = toCommitmentId(commitmentId);
  if (id === null) {
    throw new TxError('failed', 'This commitment is not on-chain and cannot be exited on-chain.', {
      hint: 'Only on-chain commitments with a numeric id can be exited via the contract.',
    });
  }

  const res = await invokeContract({
    method: 'early_exit_commitment',
    args: [nativeToScVal(BigInt(id)), nativeToScVal(Address.fromString(caller))],
    source: caller,
    signer: caller,
  });

  if (!res.returnValue) {
    throw new TxError(
      'failed',
      'Early exit transaction succeeded, but the contract did not return an EarlyExitResult.',
      { transactionHash: res.transactionHash },
    );
  }

  const decoded = decodeEarlyExitResult(scValToNative(res.returnValue));
  if (!decoded) {
    throw new TxError(
      'failed',
      'Early exit transaction succeeded, but the contract result could not be decoded.',
      { transactionHash: res.transactionHash },
    );
  }

  return {
    transactionHash: res.transactionHash,
    ...decoded,
  };
}

/**
 * Partially refunds a funded commitment via
 * `refund_partial(commitment_id, amount)`. The contract authenticates the
 * commitment owner, while the caller is used as the transaction source and
 * signer for the wallet safety checks.
 */
export async function refundPartial({
  commitmentId,
  caller,
  amount,
}: RefundPartialParams): Promise<RefundPartialResult> {
  const id = toCommitmentId(commitmentId);
  if (id === null) {
    throw new TxError('failed', 'This commitment is not on-chain and cannot be partially refunded.');
  }
  if (amount <= 0n) {
    throw new TxError('failed', 'The partial refund amount must be greater than zero.');
  }

  const res = await invokeContract({
    method: 'refund_partial',
    args: [nativeToScVal(BigInt(id), { type: 'u64' }), nativeToScVal(amount, { type: 'i128' })],
    source: caller,
    signer: caller,
  });

  if (!res.returnValue) {
    throw new TxError(
      'failed',
      'Partial refund transaction succeeded, but the contract did not return the refund amount.',
      { transactionHash: res.transactionHash },
    );
  }

  const refundAmount = toBigIntAmount(scValToNative(res.returnValue));
  if (refundAmount === null) {
    throw new TxError(
      'failed',
      'Partial refund transaction succeeded, but the contract result could not be decoded.',
      { transactionHash: res.transactionHash },
    );
  }

  return { transactionHash: res.transactionHash, refundAmount };
}

function toTimestampSeconds(value: unknown): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return BigInt(Math.floor(value));
  if (typeof value === 'string') {
    try {
      return BigInt(value);
    } catch {
      return 0n;
    }
  }
  return 0n;
}

function toExpiresDate(value: unknown): Date {
  const seconds = Number(value);
  return Number.isFinite(seconds) ? new Date(seconds * 1000) : new Date(0);
}

/**
 * Decodes a `get_pending_owner` return value. On-chain the contract returns
 * `Option<PendingTransfer>`: `scValToNative` renders `Option` as a vec (`[]` for
 * `None`, `[record]` for `Some`) and the `#[contracttype]` struct as a map keyed
 * by its Rust field names (`to`, `expires_at`). Positional and `{ some }` / `{ none }`
 * shapes are also tolerated.
 */
export function decodePendingTransfer(value: unknown): PendingTransferRecord | null {
  if (value == null) return null;
  let current: unknown = value;

  if (Array.isArray(current)) {
    if (current.length === 0) return null;
    if (current.length === 1) current = current[0];
    else if (current.length >= 2) {
      const [to, expiresAt] = current;
      if (!to || expiresAt === undefined) return null;
      return {
        to: String(to),
        expiresAt: toExpiresDate(expiresAt),
        rawExpiresAt: toTimestampSeconds(expiresAt),
      };
    } else {
      return null;
    }
  }

  if (isPlainObject(current)) {
    if ('none' in current) return null;
    if ('some' in current) current = current.some;
  }

  if (Array.isArray(current)) {
    if (current.length === 0) return null;
    if (current.length === 1) current = current[0];
    else if (current.length >= 2) {
      const [to, expiresAt] = current;
      if (!to || expiresAt === undefined) return null;
      return {
        to: String(to),
        expiresAt: toExpiresDate(expiresAt),
        rawExpiresAt: toTimestampSeconds(expiresAt),
      };
    } else {
      return null;
    }
  }

  if (!isPlainObject(current)) return null;

  const to = pick(current, 'to');
  const expiresAt = pick(current, 'expiresAt', 'expires_at');
  if (to === undefined || expiresAt === undefined) return null;

  return {
    to: String(to),
    expiresAt: toExpiresDate(expiresAt),
    rawExpiresAt: toTimestampSeconds(expiresAt),
  };
}

/** Read the pending ownership transfer for a commitment, if one exists. Returns null
 * when there is no pending transfer or the commitment id is invalid. */
export async function getPendingOwner(
  commitmentId: string,
  source?: string,
): Promise<PendingTransferRecord | null> {
  const id = toCommitmentId(commitmentId);
  if (id === null) return null;

  const result = await simulateRead({
    method: 'get_pending_owner',
    args: [nativeToScVal(BigInt(id))],
    source,
  });
  if (result.error || result.result == null) return null;

  return decodePendingTransfer(scValToNative(result.result as unknown as xdr.ScVal));
}

/** Propose transferring ownership of a funded commitment to a new Stellar account.
 * Address is validated client-side with `StrKey.isValidEd25519PublicKey`. */
export async function proposeTransfer({
  commitmentId,
  caller,
  newOwner,
}: ProposeTransferParams): Promise<OpenDisputeResult> {
  const trimmed = (newOwner ?? '').trim();
  if (!trimmed || !StrKey.isValidEd25519PublicKey(trimmed)) {
    throw new TxError('failed', 'Invalid Stellar address. Must be a valid G-address.', {
      hint: 'Enter a valid 56-character Stellar public key (starting with G).',
    });
  }

  const id = toCommitmentId(commitmentId);
  if (id === null) {
    throw new TxError('failed', 'This commitment is not on-chain and cannot be transferred.', {
      hint: 'Fund the commitment on-chain first, then initiate a transfer.',
    });
  }

  return invokeContract({
    method: 'transfer_ownership',
    args: [nativeToScVal(BigInt(id)), nativeToScVal(Address.fromString(trimmed))],
    source: caller,
    signer: caller,
  });
}

/** Accept a pending ownership transfer offer. Must be called by the proposed new owner. */
export async function acceptTransfer({
  commitmentId,
  caller,
}: AcceptTransferParams): Promise<OpenDisputeResult> {
  const id = toCommitmentId(commitmentId);
  if (id === null) {
    throw new TxError('failed', 'This commitment is not on-chain.');
  }

  return invokeContract({
    method: 'accept_ownership',
    args: [nativeToScVal(BigInt(id))],
    source: caller,
    signer: caller,
  });
}

/** Cancel a pending ownership transfer offer. Must be called by the current commitment owner. */
export async function cancelTransfer({
  commitmentId,
  caller,
}: CancelTransferParams): Promise<OpenDisputeResult> {
  const id = toCommitmentId(commitmentId);
  if (id === null) {
    throw new TxError('failed', 'This commitment is not on-chain.');
  }

  return invokeContract({
    method: 'cancel_ownership_transfer',
    args: [nativeToScVal(BigInt(id))],
    source: caller,
    signer: caller,
  });
}

const INCOMING_TRANSFER_PAGE_LIMIT = 100;

/**
 * List all active (non-expired) incoming ownership transfer offers addressed to
 * `recipient`, paging through `get_incoming_transfers` like `listOwnerCommitmentIds`.
 */
export async function listIncomingTransfers(
  recipient: string,
  options?: ReadOptions,
): Promise<IncomingTransferOffer[]> {
  if (!recipient || !StrKey.isValidEd25519PublicKey(recipient)) {
    return [];
  }

  const ids: string[] = [];
  let start = 0;

  while (true) {
    const raw = await simulateEscrowRead(
      'get_incoming_transfers',
      [
        new Address(recipient).toScVal(),
        nativeToScVal(start, { type: 'u32' }),
        nativeToScVal(INCOMING_TRANSFER_PAGE_LIMIT, { type: 'u32' }),
      ],
      options,
    );
    if (!Array.isArray(raw)) {
      throw new TypeError('Expected a page of incoming transfer IDs from Soroban.');
    }

    const page = raw.map((value) => {
      const id = BigInt(value as string | number | bigint);
      if (id < 0n) throw new TypeError('Incoming transfer commitment IDs cannot be negative.');
      return id.toString();
    });
    if (page.length === 0) break;

    ids.push(...page);
    start += page.length;
    if (page.length < INCOMING_TRANSFER_PAGE_LIMIT) break;
  }

  if (ids.length === 0) return [];

  const now = Date.now();
  const offers = await Promise.all(
    ids.map(async (id): Promise<IncomingTransferOffer | null> => {
      try {
        const [commitment, pending] = await Promise.all([
          getCommitment(id, options),
          getPendingOwner(id, recipient),
        ]);
        if (!pending || pending.expiresAt.getTime() <= now) {
          return null;
        }
        return {
          id,
          amount: commitment.amount.toString(),
          asset: 'XLM',
          owner: commitment.owner,
          expiresAt: pending.expiresAt,
          rawExpiresAt: pending.rawExpiresAt,
        };
      } catch {
        return null;
      }
    }),
  );

  return offers.filter((offer): offer is IncomingTransferOffer => offer !== null);
}
