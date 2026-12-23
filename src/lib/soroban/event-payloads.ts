import { formatAmount } from '../amount';
import { shortAddress } from '../format';

export interface DescribableEscrowEvent {
  kind: string;
  amount?: string;
  description?: string;
  payload?: EscrowEventPayload;
}

export type EventRiskProfile = 'Safe' | 'Balanced' | 'Aggressive';
export type EventDisputeCategory =
  | 'ValueMismatch'
  | 'NonCompliance'
  | 'FraudSuspicion'
  | 'OperationalFailure'
  | 'Other';

export type EscrowEventPayload =
  | {
      kind: 'create_commitment';
      asset?: string;
      amount: bigint;
      risk?: string;
      maturity?: bigint;
      penaltyBps?: bigint;
    }
  | { kind: 'fund_escrow'; asset?: string; amount: bigint; risk?: string }
  | { kind: 'cancel_commitment' }
  | {
      kind: 'release';
      asset?: string;
      amount: bigint;
      accruedYield?: bigint;
      payout: bigint;
      risk?: string;
    }
  | {
      kind: 'refund';
      asset?: string;
      amount: bigint;
      refundedAmount: bigint;
      penalty: bigint;
      risk?: string;
    }
  | {
      kind: 'refund_partial';
      refundedAmount: bigint;
      penalty: bigint;
      remaining: bigint;
    }
  | {
      kind: 'dispute';
      asset?: string;
      amount: bigint;
      risk?: string;
      reasonCategory?: string;
      reasonText?: string;
      disputedBy?: string;
    }
  | {
      kind: 'resolve_dispute';
      asset?: string;
      amount?: bigint;
      payout: bigint;
      penalty?: bigint;
      risk?: string;
      releaseToOwner: boolean;
    }
  | { kind: 'commitment_violated'; score: bigint; threshold: bigint; attestor?: string }
  | { kind: 'record_attestation'; score: bigint; attestor?: string }
  | { kind: 'deposit_yield_pool'; amount: bigint; newBalance: bigint }
  | { kind: 'withdraw_yield_pool'; to: string; amount: bigint }
  | { kind: 'set_grace_period'; gracePeriodSeconds: bigint }
  | { kind: 'set_violation_threshold'; threshold: bigint }
  | { kind: 'set_fee_recipient'; feeRecipient: string }
  | { kind: 'admin_proposed'; newAdmin: string }
  | { kind: 'admin_accepted'; newAdmin: string }
  | { kind: 'admin_proposal_cancelled' }
  | { kind: 'pause' }
  | { kind: 'unpause' }
  | { kind: 'attestor_added'; attestor: string }
  | { kind: 'attestor_removed'; attestor: string }
  | { kind: 'ownership_transfer_offered'; newOwner: string; expiresAt: bigint }
  | { kind: 'ownership_accepted'; oldOwner: string; newOwner: string }
  | { kind: 'ownership_transfer_cancelled' }
  | { kind: 'upgrade'; wasmHash: string }
  | { kind: 'unknown' };

export type EscrowEventPayloadKind = Exclude<EscrowEventPayload['kind'], 'unknown'>;

export interface EventPayloadContext {
  kind: string;
  topics: unknown[];
  value: unknown;
  commitmentId?: string;
  owner?: string;
}

type Payload = EscrowEventPayload;
type Rec = Record<string, unknown>;

function isRecord(value: unknown): value is Rec {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !ArrayBuffer.isView(value)
  );
}

function pick(record: Rec, ...keys: string[]): unknown {
  for (const key of keys) {
    if (key in record && record[key] !== undefined) return record[key];
  }
  return undefined;
}

/** Converts a decoded integer without ever routing i128 amounts through Number. */
function toBigInt(value: unknown): bigint | undefined {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return Number.isSafeInteger(value) ? BigInt(value) : undefined;
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return BigInt(value.trim());
  return undefined;
}

function toText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function toBool(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === 0) return value === 1;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
}

function toHash(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  if (Array.isArray(value) && value.every((byte) => typeof byte === 'number')) {
    return value.map((byte) => (byte & 0xff).toString(16).padStart(2, '0')).join('');
  }
  return undefined;
}

const RISK_PROFILES: EventRiskProfile[] = ['Safe', 'Balanced', 'Aggressive'];
const DISPUTE_CATEGORIES: EventDisputeCategory[] = [
  'ValueMismatch',
  'NonCompliance',
  'FraudSuspicion',
  'OperationalFailure',
  'Other',
];

function normalizeEnum(value: unknown, names: readonly string[]): string | undefined {
  const raw = Array.isArray(value) ? value[0] : isRecord(value) ? pick(value, 'tag', 'name') : value;
  if (typeof raw === 'string') {
    const match = names.find((name) => name.toLowerCase() === raw.toLowerCase());
    return match ?? raw;
  }
  const index = toBigInt(raw);
  if (index !== undefined && index >= 0n && index < BigInt(names.length)) {
    return names[Number(index)];
  }
  return undefined;
}

function parseRisk(value: unknown): string | undefined {
  return normalizeEnum(value, RISK_PROFILES);
}

function parseDisputeCategory(value: unknown): string | undefined {
  return normalizeEnum(value, DISPUTE_CATEGORIES);
}

function tupleAmount(value: unknown[], topics: unknown[]): bigint | undefined {
  if (topics.length >= 3 || value.length === 1) {
    return toBigInt(value[0]) ?? (value.length > 1 ? toBigInt(value[1]) : undefined);
  }
  return toBigInt(value[1]) ?? toBigInt(value[0]);
}

function decodeCreateCommitment(
  topics: unknown[],
  value: unknown
): Extract<Payload, { kind: 'create_commitment' }> | undefined {
  if (isRecord(value)) {
    const amount = toBigInt(pick(value, 'amount'));
    if (amount === undefined) return undefined;
    return {
      kind: 'create_commitment',
      amount,
      asset: toText(pick(value, 'asset')),
      risk: parseRisk(pick(value, 'risk')),
      maturity: toBigInt(pick(value, 'maturity')),
      penaltyBps: toBigInt(pick(value, 'penalty_bps', 'penaltyBps')),
    };
  }
  if (Array.isArray(value)) {
    const amount = tupleAmount(value, topics);
    if (amount === undefined) return undefined;
    const isTwoTopicLegacy = topics.length < 3;
    return {
      kind: 'create_commitment',
      amount,
      maturity: isTwoTopicLegacy ? toBigInt(value[2]) : toBigInt(value[1]),
    };
  }
  const amount = toBigInt(value);
  return amount === undefined ? undefined : { kind: 'create_commitment', amount };
}

function decodeFundEscrow(
  topics: unknown[],
  value: unknown
): Extract<Payload, { kind: 'fund_escrow' }> | undefined {
  if (isRecord(value)) {
    const amount = toBigInt(pick(value, 'amount'));
    if (amount === undefined) return undefined;
    return {
      kind: 'fund_escrow',
      amount,
      asset: toText(pick(value, 'asset')),
      risk: parseRisk(pick(value, 'risk')),
    };
  }
  const amount = Array.isArray(value) ? tupleAmount(value, topics) : toBigInt(value);
  return amount === undefined ? undefined : { kind: 'fund_escrow', amount };
}

function decodeRelease(
  topics: unknown[],
  value: unknown
): Extract<Payload, { kind: 'release' }> | undefined {
  if (isRecord(value)) {
    const amount = toBigInt(pick(value, 'amount'));
    const payout = toBigInt(pick(value, 'payout')) ?? amount;
    if (payout === undefined) return undefined;
    return {
      kind: 'release',
      payout,
      amount: amount ?? payout,
      accruedYield: toBigInt(pick(value, 'accrued_yield', 'accruedYield')),
      asset: toText(pick(value, 'asset')),
      risk: parseRisk(pick(value, 'risk')),
    };
  }
  if (Array.isArray(value)) {
    if (topics.length < 3) {
      const payout = toBigInt(value[1]) ?? toBigInt(value[0]);
      if (payout === undefined) return undefined;
      return {
        kind: 'release',
        payout,
        amount: payout,
        accruedYield: toBigInt(value[2]),
      };
    }
    const amount = toBigInt(value[0]);
    const payout = toBigInt(value[1]) ?? amount;
    if (payout === undefined) return undefined;
    return {
      kind: 'release',
      payout,
      amount: amount ?? payout,
      accruedYield: toBigInt(value[2]),
    };
  }
  const amount = toBigInt(value);
  return amount === undefined ? undefined : { kind: 'release', payout: amount, amount };
}

function decodeRefund(
  topics: unknown[],
  value: unknown
): Extract<Payload, { kind: 'refund' }> | undefined {
  if (isRecord(value)) {
    const refundedAmount = toBigInt(
      pick(value, 'refunded_amount', 'refundedAmount', 'refund_amount', 'refundAmount')
    );
    const penalty = toBigInt(pick(value, 'penalty'));
    if (refundedAmount === undefined || penalty === undefined) return undefined;
    return {
      kind: 'refund',
      refundedAmount,
      penalty,
      amount: toBigInt(pick(value, 'amount')) ?? refundedAmount + penalty,
      asset: toText(pick(value, 'asset')),
      risk: parseRisk(pick(value, 'risk')),
    };
  }
  if (Array.isArray(value)) {
    const legacyOffset = topics.length < 3 && value.length >= 3 ? 1 : 0;
    const refundedAmount = toBigInt(value[legacyOffset]);
    const penalty = toBigInt(value[legacyOffset + 1]) ?? 0n;
    if (refundedAmount === undefined) return undefined;
    return {
      kind: 'refund',
      refundedAmount,
      penalty,
      amount: refundedAmount + penalty,
    };
  }
  const refundedAmount = toBigInt(value);
  if (refundedAmount === undefined) return undefined;
  return { kind: 'refund', refundedAmount, penalty: 0n, amount: refundedAmount };
}

function decodeRefundPartial(
  topics: unknown[],
  value: unknown
): Extract<Payload, { kind: 'refund_partial' }> | undefined {
  if (isRecord(value)) {
    const refundedAmount = toBigInt(
      pick(value, 'refund_amount', 'refunded_amount', 'refundAmount', 'refundedAmount')
    );
    const penalty = toBigInt(pick(value, 'penalty'));
    const remaining = toBigInt(pick(value, 'remaining'));
    if (refundedAmount === undefined || penalty === undefined || remaining === undefined) {
      return undefined;
    }
    return { kind: 'refund_partial', refundedAmount, penalty, remaining };
  }
  if (!Array.isArray(value)) return undefined;
  const legacyOffset = topics.length < 3 && value.length >= 4 ? 1 : 0;
  const refundedAmount = toBigInt(value[legacyOffset]);
  const penalty = toBigInt(value[legacyOffset + 1]);
  const remaining = toBigInt(value[legacyOffset + 2]);
  if (refundedAmount === undefined || penalty === undefined || remaining === undefined) {
    return undefined;
  }
  return { kind: 'refund_partial', refundedAmount, penalty, remaining };
}

function decodeDispute(
  topics: unknown[],
  value: unknown
): Extract<Payload, { kind: 'dispute' }> | undefined {
  if (isRecord(value)) {
    const amount = toBigInt(pick(value, 'amount'));
    if (amount === undefined) return undefined;
    return {
      kind: 'dispute',
      amount,
      asset: toText(pick(value, 'asset')),
      risk: parseRisk(pick(value, 'risk')),
      reasonCategory: parseDisputeCategory(pick(value, 'reason_category', 'reasonCategory')),
      reasonText: toText(pick(value, 'reason_text', 'reasonText', 'reason')),
      disputedBy: toText(pick(value, 'disputed_by', 'disputedBy')),
    };
  }
  if (Array.isArray(value)) {
    const legacyOffset = topics.length < 3 && value.length >= 2 ? 1 : 0;
    const amount = toBigInt(value[legacyOffset]);
    if (amount === undefined) return undefined;
    return {
      kind: 'dispute',
      amount,
      reasonText: toText(value[legacyOffset + 1]),
    };
  }
  const amount = toBigInt(value);
  return amount === undefined ? undefined : { kind: 'dispute', amount };
}

function decodeResolveDispute(
  value: unknown
): Extract<Payload, { kind: 'resolve_dispute' }> | undefined {
  if (isRecord(value)) {
    const releaseToOwner = toBool(
      pick(value, 'release_to_owner', 'releaseToOwner', 'outcome')
    );
    const payout = toBigInt(pick(value, 'payout', 'paid'));
    if (releaseToOwner === undefined || payout === undefined) return undefined;
    return {
      kind: 'resolve_dispute',
      releaseToOwner,
      payout,
      amount: toBigInt(pick(value, 'amount')),
      penalty: toBigInt(pick(value, 'penalty')),
      asset: toText(pick(value, 'asset')),
      risk: parseRisk(pick(value, 'risk')),
    };
  }
  if (!Array.isArray(value)) return undefined;
  if (value.length >= 3 && typeof value[1] === 'boolean') {
    const payout = toBigInt(value[2]);
    if (payout === undefined) return undefined;
    return { kind: 'resolve_dispute', releaseToOwner: value[1], payout };
  }
  if (typeof value[0] === 'boolean') {
    const payout = toBigInt(value[1]);
    if (payout === undefined) return undefined;
    return { kind: 'resolve_dispute', releaseToOwner: value[0], payout };
  }
  return undefined;
}

function decodeCommitmentViolated(
  topics: unknown[],
  value: unknown,
  owner?: string
): Extract<Payload, { kind: 'commitment_violated' }> | undefined {
  if (isRecord(value)) {
    const score = toBigInt(pick(value, 'score'));
    const threshold = toBigInt(pick(value, 'threshold'));
    if (score === undefined || threshold === undefined) return undefined;
    return {
      kind: 'commitment_violated',
      score,
      threshold,
      attestor: toText(pick(value, 'attestor')) ?? owner,
    };
  }
  if (!Array.isArray(value)) return undefined;
  const canonicalTwoField = topics.length >= 3;
  const offset = canonicalTwoField || value.length < 3 ? 0 : 1;
  const score = toBigInt(value[offset]);
  const threshold = toBigInt(value[offset + 1]);
  if (score === undefined || threshold === undefined) return undefined;
  return { kind: 'commitment_violated', score, threshold, attestor: owner };
}

function decodeRecordAttestation(
  topics: unknown[],
  value: unknown,
  owner?: string
): Extract<Payload, { kind: 'record_attestation' }> | undefined {
  if (isRecord(value)) {
    const score = toBigInt(pick(value, 'score', 'compliance_score', 'complianceScore'));
    if (score === undefined) return undefined;
    return { kind: 'record_attestation', score, attestor: toText(pick(value, 'attestor')) ?? owner };
  }
  let score: bigint | undefined;
  if (Array.isArray(value)) {
    const legacyOffset = topics.length < 3 && value.length >= 2 ? 1 : 0;
    score = toBigInt(value[legacyOffset]);
  } else {
    score = toBigInt(value);
  }
  return score === undefined ? undefined : { kind: 'record_attestation', score, attestor: owner };
}

function decodeDepositYieldPool(
  value: unknown
): Extract<Payload, { kind: 'deposit_yield_pool' }> | undefined {
  if (isRecord(value)) {
    const amount = toBigInt(pick(value, 'amount'));
    const newBalance = toBigInt(pick(value, 'new_balance', 'newBalance'));
    if (amount === undefined || newBalance === undefined) return undefined;
    return { kind: 'deposit_yield_pool', amount, newBalance };
  }
  if (!Array.isArray(value)) return undefined;
  const amount = toBigInt(value[0]);
  const newBalance = toBigInt(value[1]);
  if (amount === undefined || newBalance === undefined) return undefined;
  return { kind: 'deposit_yield_pool', amount, newBalance };
}

function decodeWithdrawYieldPool(
  value: unknown
): Extract<Payload, { kind: 'withdraw_yield_pool' }> | undefined {
  if (isRecord(value)) {
    const to = toText(pick(value, 'to', 'recipient'));
    const amount = toBigInt(pick(value, 'amount'));
    if (to === undefined || amount === undefined) return undefined;
    return { kind: 'withdraw_yield_pool', to, amount };
  }
  if (!Array.isArray(value)) return undefined;
  const to = toText(value[0]);
  const amount = toBigInt(value[1]);
  if (to === undefined || amount === undefined) return undefined;
  return { kind: 'withdraw_yield_pool', to, amount };
}

function decodeGracePeriod(value: unknown): Extract<Payload, { kind: 'set_grace_period' }> | undefined {
  const raw = isRecord(value)
    ? pick(value, 'grace_period_seconds', 'gracePeriodSeconds', 'seconds', 'value')
    : Array.isArray(value)
      ? value[0]
      : value;
  const gracePeriodSeconds = toBigInt(raw);
  return gracePeriodSeconds === undefined
    ? undefined
    : { kind: 'set_grace_period', gracePeriodSeconds };
}

function decodeViolationThreshold(
  value: unknown
): Extract<Payload, { kind: 'set_violation_threshold' }> | undefined {
  const raw = isRecord(value)
    ? pick(value, 'threshold', 'value')
    : Array.isArray(value)
      ? value[0]
      : value;
  const threshold = toBigInt(raw);
  return threshold === undefined ? undefined : { kind: 'set_violation_threshold', threshold };
}

function decodeAddressPayload(value: unknown, keys: string[]): string | undefined {
  const raw = isRecord(value) ? pick(value, ...keys) : Array.isArray(value) ? value[0] : value;
  return toText(raw);
}

function decodeAttestor(
  kind: 'attestor_added' | 'attestor_removed',
  value: unknown
): Extract<Payload, { kind: 'attestor_added' | 'attestor_removed' }> | undefined {
  const attestor = decodeAddressPayload(value, ['attestor']);
  if (attestor === undefined) return undefined;
  return kind === 'attestor_added'
    ? { kind: 'attestor_added', attestor }
    : { kind: 'attestor_removed', attestor };
}

function decodeOwnershipOffered(
  value: unknown
): Extract<Payload, { kind: 'ownership_transfer_offered' }> | undefined {
  if (isRecord(value)) {
    const newOwner = toText(pick(value, 'new_owner', 'newOwner'));
    const expiresAt = toBigInt(pick(value, 'expires_at', 'expiresAt'));
    if (newOwner === undefined || expiresAt === undefined) return undefined;
    return { kind: 'ownership_transfer_offered', newOwner, expiresAt };
  }
  if (!Array.isArray(value)) return undefined;
  const offset = value.length >= 3 ? 1 : 0;
  const newOwner = toText(value[offset]);
  const expiresAt = toBigInt(value[offset + 1]);
  if (newOwner === undefined || expiresAt === undefined) return undefined;
  return { kind: 'ownership_transfer_offered', newOwner, expiresAt };
}

function decodeOwnershipAccepted(
  value: unknown
): Extract<Payload, { kind: 'ownership_accepted' }> | undefined {
  if (isRecord(value)) {
    const oldOwner = toText(pick(value, 'old_owner', 'oldOwner'));
    const newOwner = toText(pick(value, 'new_owner', 'newOwner'));
    if (oldOwner === undefined || newOwner === undefined) return undefined;
    return { kind: 'ownership_accepted', oldOwner, newOwner };
  }
  if (!Array.isArray(value)) return undefined;
  const offset = value.length >= 3 ? 1 : 0;
  const oldOwner = toText(value[offset]);
  const newOwner = toText(value[offset + 1]);
  if (oldOwner === undefined || newOwner === undefined) return undefined;
  return { kind: 'ownership_accepted', oldOwner, newOwner };
}

function decodeUpgrade(value: unknown): Extract<Payload, { kind: 'upgrade' }> | undefined {
  const raw = isRecord(value)
    ? pick(value, 'wasm_hash', 'wasmHash', 'new_wasm_hash', 'newWasmHash')
    : Array.isArray(value)
      ? value[0]
      : value;
  const wasmHash = toHash(raw);
  return wasmHash === undefined ? undefined : { kind: 'upgrade', wasmHash };
}

const PAYLOAD_DECODERS: Record<
  string,
  (context: EventPayloadContext) => Payload | undefined
> = {
  create_commitment: ({ topics, value }) => decodeCreateCommitment(topics, value),
  fund_escrow: ({ topics, value }) => decodeFundEscrow(topics, value),
  fund: ({ topics, value }) => decodeFundEscrow(topics, value),
  cancel_commitment: () => ({ kind: 'cancel_commitment' }),
  release: ({ topics, value }) => decodeRelease(topics, value),
  refund: ({ topics, value }) => decodeRefund(topics, value),
  refund_partial: ({ topics, value }) => decodeRefundPartial(topics, value),
  dispute: ({ topics, value }) => decodeDispute(topics, value),
  resolve_dispute: ({ value }) => decodeResolveDispute(value),
  commitment_violated: ({ topics, value, owner }) =>
    decodeCommitmentViolated(topics, value, owner),
  record_attestation: ({ topics, value, owner }) =>
    decodeRecordAttestation(topics, value, owner),
  deposit_yield_pool: ({ value }) => decodeDepositYieldPool(value),
  withdraw_yield_pool: ({ value }) => decodeWithdrawYieldPool(value),
  set_grace_period: ({ value }) => decodeGracePeriod(value),
  set_violation_threshold: ({ value }) => decodeViolationThreshold(value),
  set_fee_recipient: ({ value }) => {
    const feeRecipient = decodeAddressPayload(value, [
      'fee_recipient',
      'feeRecipient',
      'new_fee_recipient',
      'newFeeRecipient',
    ]);
    return feeRecipient === undefined ? undefined : { kind: 'set_fee_recipient', feeRecipient };
  },
  admin_proposed: ({ value }) => {
    const newAdmin = decodeAddressPayload(value, ['new_admin', 'newAdmin', 'admin']);
    return newAdmin === undefined ? undefined : { kind: 'admin_proposed', newAdmin };
  },
  admin_accepted: ({ value }) => {
    const newAdmin = decodeAddressPayload(value, ['new_admin', 'newAdmin', 'admin']);
    return newAdmin === undefined ? undefined : { kind: 'admin_accepted', newAdmin };
  },
  admin_proposal_cancelled: () => ({ kind: 'admin_proposal_cancelled' }),
  pause: () => ({ kind: 'pause' }),
  unpause: () => ({ kind: 'unpause' }),
  attestor_added: ({ value }) => decodeAttestor('attestor_added', value),
  attestor_removed: ({ value }) => decodeAttestor('attestor_removed', value),
  ownership_transfer_offered: ({ value }) => decodeOwnershipOffered(value),
  ownership_accepted: ({ value }) => decodeOwnershipAccepted(value),
  ownership_transfer_cancelled: () => ({ kind: 'ownership_transfer_cancelled' }),
  upgrade: ({ value }) => decodeUpgrade(value),
};

/** Decodes a single event payload from canonical or legacy shapes without throwing. */
export function decodeEventPayload(context: EventPayloadContext): EscrowEventPayload {
  const decoder = PAYLOAD_DECODERS[context.kind];
  if (!decoder) return { kind: 'unknown' };
  try {
    return decoder(context) ?? { kind: 'unknown' };
  } catch {
    return { kind: 'unknown' };
  }
}

function formatUnits(amount: bigint, asset?: string): string {
  const unit = asset ? (asset.length > 16 ? shortAddress(asset) : asset) : 'units';
  return `${formatAmount(amount)} ${unit}`;
}

/**
 * Turns a decoded event into one human-readable sentence. Amounts are base
 * units and are always formatted with `formatAmount`.
 */
export function describeEvent(event: DescribableEscrowEvent): string {
  const payload = event.payload;
  if (!payload || payload.kind === 'unknown') {
    const label = event.kind === 'unknown' ? 'Unknown event' : event.kind;
    if (event.amount !== undefined && /^-?\d+$/.test(event.amount)) {
      return `${label}: ${formatAmount(BigInt(event.amount))} units`;
    }
    if (event.description) return `${label}: ${event.description}`;
    return `${label} event`;
  }

  switch (payload.kind) {
    case 'create_commitment': {
      const details = payload.risk ? `, ${payload.risk} risk` : '';
      return `Commitment created: ${formatUnits(payload.amount, payload.asset)}${details}`;
    }
    case 'fund_escrow':
      return `Escrow funded: ${formatUnits(payload.amount, payload.asset)}`;
    case 'cancel_commitment':
      return 'Commitment cancelled';
    case 'release': {
      const yieldNote =
        payload.accruedYield !== undefined && payload.accruedYield > 0n
          ? ` (${formatUnits(payload.accruedYield, payload.asset)} yield)`
          : '';
      return `Released: ${formatUnits(payload.payout, payload.asset)} paid${yieldNote}`;
    }
    case 'refund':
      return `Early exit: ${formatUnits(payload.refundedAmount, payload.asset)} returned, ${formatUnits(payload.penalty, payload.asset)} penalty`;
    case 'refund_partial':
      return `Partial exit: ${formatUnits(payload.refundedAmount)} returned, ${formatUnits(payload.penalty)} penalty, ${formatUnits(payload.remaining)} remaining`;
    case 'dispute': {
      const category = payload.reasonCategory ?? 'Other';
      const reason = payload.reasonText ? ` — "${payload.reasonText}"` : '';
      return `Dispute opened (${category}) on ${formatUnits(payload.amount, payload.asset)}${reason}`;
    }
    case 'resolve_dispute': {
      const outcome = payload.releaseToOwner
        ? `${formatUnits(payload.payout, payload.asset)} released to owner`
        : `${formatUnits(payload.payout, payload.asset)} refunded to owner`;
      const penalty =
        payload.penalty !== undefined
          ? `, ${formatUnits(payload.penalty, payload.asset)} penalty`
          : '';
      return `Dispute resolved: ${outcome}${penalty}`;
    }
    case 'commitment_violated':
      return `Commitment violated: compliance score ${payload.score.toString()} below threshold ${payload.threshold.toString()}`;
    case 'record_attestation':
      return `Attestation recorded: compliance score ${payload.score.toString()}`;
    case 'deposit_yield_pool':
      return `Yield pool deposit: ${formatAmount(payload.amount)} (balance ${formatAmount(payload.newBalance)})`;
    case 'withdraw_yield_pool':
      return `Yield pool withdrawal: ${formatAmount(payload.amount)} to ${shortAddress(payload.to)}`;
    case 'set_grace_period':
      return `Grace period set to ${payload.gracePeriodSeconds.toString()} seconds`;
    case 'set_violation_threshold':
      return `Violation threshold set to ${payload.threshold.toString()}`;
    case 'set_fee_recipient':
      return `Fee recipient updated to ${shortAddress(payload.feeRecipient)}`;
    case 'admin_proposed':
      return `Admin transfer proposed: ${shortAddress(payload.newAdmin)}`;
    case 'admin_accepted':
      return `Admin transfer accepted by ${shortAddress(payload.newAdmin)}`;
    case 'admin_proposal_cancelled':
      return 'Admin transfer proposal cancelled';
    case 'pause':
      return 'Contract paused';
    case 'unpause':
      return 'Contract unpaused';
    case 'attestor_added':
      return `Attestor added: ${shortAddress(payload.attestor)}`;
    case 'attestor_removed':
      return `Attestor removed: ${shortAddress(payload.attestor)}`;
    case 'ownership_transfer_offered':
      return `Ownership transfer offered to ${shortAddress(payload.newOwner)}`;
    case 'ownership_accepted':
      return `Ownership transferred from ${shortAddress(payload.oldOwner)} to ${shortAddress(payload.newOwner)}`;
    case 'ownership_transfer_cancelled':
      return 'Ownership transfer cancelled';
    case 'upgrade':
      return `Contract upgraded (${shortAddress(payload.wasmHash)})`;
  }
}
