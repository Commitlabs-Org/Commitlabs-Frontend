import { describe, expect, it } from 'vitest';
import { nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { decodeEscrowEvent, type RawEvent } from '../events';
import { describeEvent, type EscrowEventPayload } from '../event-payloads';

const OWNER = 'GOWNER1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const ADMIN = 'GADMIN1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const ATTESTOR = 'GATTESTOR1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const NEW_OWNER = 'GNEWOWNER1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const NEW_ADMIN = 'GNEWADMIN1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const RECIPIENT = 'GRECIPIENT1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const FEE_RECIPIENT = 'GFEE1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function u64(value: number | bigint) {
  return nativeToScVal(BigInt(value), { type: 'u64' });
}

function isScVal(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { toXDR?: unknown }).toXDR === 'function'
  );
}

function makeRaw(
  name: string,
  topics: unknown[],
  value: unknown,
  id = `${name}-fixture`
): RawEvent {
  return {
    id,
    ledger: 100,
    ledgerClosedAt: '2026-03-01T12:00:00Z',
    topic: [
      nativeToScVal(name),
      ...topics.map((topic) =>
        isScVal(topic) ? (topic as xdr.ScVal) : nativeToScVal(topic)
      ),
    ],
    value: isScVal(value) ? (value as xdr.ScVal) : nativeToScVal(value),
    txHash: 'txhash',
  };
}

function payloadOf(raw: RawEvent): EscrowEventPayload {
  return decodeEscrowEvent(raw).payload;
}

const CANONICAL_FIXTURES: Array<{
  name: string;
  raw: RawEvent;
  expected: Record<string, unknown>;
}> = [
  {
    name: 'create_commitment',
    raw: makeRaw(
      'create_commitment',
      [u64(42), OWNER],
      {
        asset: 'XLM',
        amount: 1_000_000_000n,
        risk: 'Balanced',
        maturity: 1_800_000_000n,
        penalty_bps: 500,
      },
      'create-canonical'
    ),
    expected: {
      kind: 'create_commitment',
      asset: 'XLM',
      amount: 1_000_000_000n,
      risk: 'Balanced',
      maturity: 1_800_000_000n,
      penaltyBps: 500n,
    },
  },
  {
    name: 'fund_escrow',
    raw: makeRaw(
      'fund_escrow',
      [u64(42), OWNER],
      { asset: 'XLM', amount: 1_000_000_000n, risk: 'Safe' },
      'fund-canonical'
    ),
    expected: { kind: 'fund_escrow', asset: 'XLM', amount: 1_000_000_000n, risk: 'Safe' },
  },
  {
    name: 'cancel_commitment',
    raw: makeRaw('cancel_commitment', [u64(42), OWNER], xdr.ScVal.scvVoid(), 'cancel-canonical'),
    expected: { kind: 'cancel_commitment' },
  },
  {
    name: 'release',
    raw: makeRaw(
      'release',
      [u64(42), OWNER],
      {
        asset: 'XLM',
        amount: 1_000_000_000n,
        accrued_yield: 50_000_000n,
        payout: 1_050_000_000n,
        risk: 'Balanced',
      },
      'release-canonical'
    ),
    expected: {
      kind: 'release',
      asset: 'XLM',
      amount: 1_000_000_000n,
      accruedYield: 50_000_000n,
      payout: 1_050_000_000n,
      risk: 'Balanced',
    },
  },
  {
    name: 'refund',
    raw: makeRaw(
      'refund',
      [u64(42), OWNER],
      {
        asset: 'XLM',
        amount: 1_000_000_000n,
        refunded_amount: 950_000_000n,
        penalty: 50_000_000n,
        risk: 'Balanced',
      },
      'refund-canonical'
    ),
    expected: {
      kind: 'refund',
      asset: 'XLM',
      amount: 1_000_000_000n,
      refundedAmount: 950_000_000n,
      penalty: 50_000_000n,
      risk: 'Balanced',
    },
  },
  {
    name: 'refund_partial',
    raw: makeRaw(
      'refund_partial',
      [OWNER],
      [42n, 950_000_000n, 50_000_000n, 200_000_000n],
      'refund-partial-canonical'
    ),
    expected: {
      kind: 'refund_partial',
      refundedAmount: 950_000_000n,
      penalty: 50_000_000n,
      remaining: 200_000_000n,
    },
  },
  {
    name: 'dispute',
    raw: makeRaw(
      'dispute',
      [u64(42), OWNER],
      {
        asset: 'XLM',
        amount: 1_000_000_000n,
        risk: 'Aggressive',
        reason_category: 'FraudSuspicion',
        reason_text: 'Not delivered',
        disputed_by: OWNER,
      },
      'dispute-canonical'
    ),
    expected: {
      kind: 'dispute',
      asset: 'XLM',
      amount: 1_000_000_000n,
      risk: 'Aggressive',
      reasonCategory: 'FraudSuspicion',
      reasonText: 'Not delivered',
      disputedBy: OWNER,
    },
  },
  {
    name: 'resolve_dispute record',
    raw: makeRaw(
      'resolve_dispute',
      [u64(42), OWNER],
      {
        asset: 'XLM',
        amount: 1_000_000_000n,
        payout: 950_000_000n,
        penalty: 50_000_000n,
        risk: 'Balanced',
        release_to_owner: false,
      },
      'resolve-canonical'
    ),
    expected: {
      kind: 'resolve_dispute',
      asset: 'XLM',
      amount: 1_000_000_000n,
      payout: 950_000_000n,
      penalty: 50_000_000n,
      releaseToOwner: false,
    },
  },
  {
    name: 'commitment_violated',
    raw: makeRaw(
      'commitment_violated',
      [ATTESTOR],
      [42n, 60n, 75n],
      'violated-canonical'
    ),
    expected: { kind: 'commitment_violated', score: 60n, threshold: 75n, attestor: ATTESTOR },
  },
  {
    name: 'record_attestation',
    raw: makeRaw('record_attestation', [ATTESTOR], [42n, 88n], 'attestation-canonical'),
    expected: { kind: 'record_attestation', score: 88n, attestor: ATTESTOR },
  },
  {
    name: 'deposit_yield_pool',
    raw: makeRaw(
      'deposit_yield_pool',
      [ADMIN],
      [100_000_000n, 900_000_000n],
      'deposit-canonical'
    ),
    expected: { kind: 'deposit_yield_pool', amount: 100_000_000n, newBalance: 900_000_000n },
  },
  {
    name: 'withdraw_yield_pool',
    raw: makeRaw(
      'withdraw_yield_pool',
      [ADMIN],
      [RECIPIENT, 50_000_000n],
      'withdraw-canonical'
    ),
    expected: { kind: 'withdraw_yield_pool', to: RECIPIENT, amount: 50_000_000n },
  },
  {
    name: 'set_grace_period',
    raw: makeRaw('set_grace_period', [ADMIN], [86_400n], 'grace-canonical'),
    expected: { kind: 'set_grace_period', gracePeriodSeconds: 86_400n },
  },
  {
    name: 'set_violation_threshold',
    raw: makeRaw('set_violation_threshold', [ADMIN], 75, 'threshold-canonical'),
    expected: { kind: 'set_violation_threshold', threshold: 75n },
  },
  {
    name: 'set_fee_recipient',
    raw: makeRaw('set_fee_recipient', [ADMIN], FEE_RECIPIENT, 'fee-canonical'),
    expected: { kind: 'set_fee_recipient', feeRecipient: FEE_RECIPIENT },
  },
  {
    name: 'admin_proposed',
    raw: makeRaw('admin_proposed', [ADMIN], NEW_ADMIN, 'admin-proposed-canonical'),
    expected: { kind: 'admin_proposed', newAdmin: NEW_ADMIN },
  },
  {
    name: 'admin_accepted',
    raw: makeRaw('admin_accepted', [NEW_ADMIN], NEW_ADMIN, 'admin-accepted-canonical'),
    expected: { kind: 'admin_accepted', newAdmin: NEW_ADMIN },
  },
  {
    name: 'admin_proposal_cancelled',
    raw: makeRaw(
      'admin_proposal_cancelled',
      [ADMIN],
      xdr.ScVal.scvVoid(),
      'admin-cancelled-canonical'
    ),
    expected: { kind: 'admin_proposal_cancelled' },
  },
  {
    name: 'pause',
    raw: makeRaw('pause', [ADMIN], xdr.ScVal.scvVoid(), 'pause-canonical'),
    expected: { kind: 'pause' },
  },
  {
    name: 'unpause',
    raw: makeRaw('unpause', [ADMIN], xdr.ScVal.scvVoid(), 'unpause-canonical'),
    expected: { kind: 'unpause' },
  },
  {
    name: 'attestor_added',
    raw: makeRaw('attestor_added', [ADMIN], ATTESTOR, 'attestor-added-canonical'),
    expected: { kind: 'attestor_added', attestor: ATTESTOR },
  },
  {
    name: 'attestor_removed',
    raw: makeRaw('attestor_removed', [ADMIN], ATTESTOR, 'attestor-removed-canonical'),
    expected: { kind: 'attestor_removed', attestor: ATTESTOR },
  },
  {
    name: 'ownership_transfer_offered',
    raw: makeRaw(
      'ownership_transfer_offered',
      [OWNER],
      [42n, NEW_OWNER, 1_800_000_000n],
      'ownership-offered-canonical'
    ),
    expected: {
      kind: 'ownership_transfer_offered',
      newOwner: NEW_OWNER,
      expiresAt: 1_800_000_000n,
    },
  },
  {
    name: 'ownership_accepted',
    raw: makeRaw(
      'ownership_accepted',
      [NEW_OWNER],
      [42n, OWNER, NEW_OWNER],
      'ownership-accepted-canonical'
    ),
    expected: { kind: 'ownership_accepted', oldOwner: OWNER, newOwner: NEW_OWNER },
  },
  {
    name: 'ownership_transfer_cancelled',
    raw: makeRaw(
      'ownership_transfer_cancelled',
      [OWNER],
      u64(42),
      'ownership-cancelled-canonical'
    ),
    expected: { kind: 'ownership_transfer_cancelled' },
  },
  {
    name: 'upgrade',
    raw: makeRaw(
      'upgrade',
      [ADMIN],
      xdr.ScVal.scvBytes(Buffer.alloc(32, 0xab)),
      'upgrade-canonical'
    ),
    expected: { kind: 'upgrade', wasmHash: 'ab'.repeat(32) },
  },
];

const LEGACY_FIXTURES: Array<{
  name: string;
  raw: RawEvent;
  expected: Record<string, unknown>;
}> = [
  {
    name: 'create_commitment',
    raw: makeRaw(
      'create_commitment',
      [OWNER],
      [42n, 1_000_000_000n, 1_800_000_000n],
      'create-legacy'
    ),
    expected: { kind: 'create_commitment', amount: 1_000_000_000n, maturity: 1_800_000_000n },
  },
  {
    name: 'fund_escrow',
    raw: makeRaw('fund_escrow', [OWNER], [42n, 250_000_000n], 'fund-legacy'),
    expected: { kind: 'fund_escrow', amount: 250_000_000n },
  },
  {
    name: 'cancel_commitment',
    raw: makeRaw('cancel_commitment', [], xdr.ScVal.scvVoid(), 'cancel-legacy'),
    expected: { kind: 'cancel_commitment' },
  },
  {
    name: 'release',
    raw: makeRaw(
      'release',
      [OWNER],
      [42n, 1_050_000_000n, 50_000_000n],
      'release-legacy'
    ),
    expected: {
      kind: 'release',
      amount: 1_050_000_000n,
      payout: 1_050_000_000n,
      accruedYield: 50_000_000n,
    },
  },
  {
    name: 'refund',
    raw: makeRaw(
      'refund',
      [OWNER],
      [42n, 950_000_000n, 50_000_000n],
      'refund-legacy'
    ),
    expected: {
      kind: 'refund',
      amount: 1_000_000_000n,
      refundedAmount: 950_000_000n,
      penalty: 50_000_000n,
    },
  },
  {
    name: 'refund_partial',
    raw: makeRaw(
      'refund_partial',
      [],
      {
        commitment_id: 42n,
        refund_amount: 950_000_000n,
        penalty: 50_000_000n,
        remaining: 200_000_000n,
      },
      'refund-partial-legacy'
    ),
    expected: {
      kind: 'refund_partial',
      refundedAmount: 950_000_000n,
      penalty: 50_000_000n,
      remaining: 200_000_000n,
    },
  },
  {
    name: 'dispute',
    raw: makeRaw(
      'dispute',
      [OWNER],
      [42n, 1_000_000_000n, 'Late delivery'],
      'dispute-legacy'
    ),
    expected: { kind: 'dispute', amount: 1_000_000_000n, reasonText: 'Late delivery' },
  },
  {
    name: 'resolve_dispute tuple',
    raw: makeRaw(
      'resolve_dispute',
      [ADMIN],
      [42n, true, 1_005_753_000n],
      'resolve-legacy'
    ),
    expected: {
      kind: 'resolve_dispute',
      releaseToOwner: true,
      payout: 1_005_753_000n,
    },
  },
  {
    name: 'commitment_violated',
    raw: makeRaw(
      'commitment_violated',
      [u64(42), OWNER],
      [60n, 75n],
      'violated-legacy'
    ),
    expected: { kind: 'commitment_violated', score: 60n, threshold: 75n },
  },
  {
    name: 'record_attestation',
    raw: makeRaw(
      'record_attestation',
      [],
      { commitment_id: 42n, score: 88n },
      'attestation-legacy'
    ),
    expected: { kind: 'record_attestation', score: 88n },
  },
  {
    name: 'deposit_yield_pool',
    raw: makeRaw(
      'deposit_yield_pool',
      [],
      { amount: 100_000_000n, new_balance: 900_000_000n },
      'deposit-legacy'
    ),
    expected: { kind: 'deposit_yield_pool', amount: 100_000_000n, newBalance: 900_000_000n },
  },
  {
    name: 'withdraw_yield_pool',
    raw: makeRaw(
      'withdraw_yield_pool',
      [],
      { to: RECIPIENT, amount: 50_000_000n },
      'withdraw-legacy'
    ),
    expected: { kind: 'withdraw_yield_pool', to: RECIPIENT, amount: 50_000_000n },
  },
  {
    name: 'set_grace_period',
    raw: makeRaw('set_grace_period', [ADMIN], 86_400n, 'grace-legacy'),
    expected: { kind: 'set_grace_period', gracePeriodSeconds: 86_400n },
  },
  {
    name: 'set_violation_threshold',
    raw: makeRaw(
      'set_violation_threshold',
      [],
      { threshold: 75n },
      'threshold-legacy'
    ),
    expected: { kind: 'set_violation_threshold', threshold: 75n },
  },
  {
    name: 'set_fee_recipient',
    raw: makeRaw(
      'set_fee_recipient',
      [],
      { fee_recipient: FEE_RECIPIENT },
      'fee-legacy'
    ),
    expected: { kind: 'set_fee_recipient', feeRecipient: FEE_RECIPIENT },
  },
  {
    name: 'admin_proposed',
    raw: makeRaw('admin_proposed', [], { new_admin: NEW_ADMIN }, 'admin-proposed-legacy'),
    expected: { kind: 'admin_proposed', newAdmin: NEW_ADMIN },
  },
  {
    name: 'admin_accepted',
    raw: makeRaw('admin_accepted', [], { admin: NEW_ADMIN }, 'admin-accepted-legacy'),
    expected: { kind: 'admin_accepted', newAdmin: NEW_ADMIN },
  },
  {
    name: 'admin_proposal_cancelled',
    raw: makeRaw(
      'admin_proposal_cancelled',
      [],
      xdr.ScVal.scvVoid(),
      'admin-cancelled-legacy'
    ),
    expected: { kind: 'admin_proposal_cancelled' },
  },
  {
    name: 'pause',
    raw: makeRaw('pause', [], xdr.ScVal.scvVoid(), 'pause-legacy'),
    expected: { kind: 'pause' },
  },
  {
    name: 'unpause',
    raw: makeRaw('unpause', [], xdr.ScVal.scvVoid(), 'unpause-legacy'),
    expected: { kind: 'unpause' },
  },
  {
    name: 'attestor_added',
    raw: makeRaw('attestor_added', [], { attestor: ATTESTOR }, 'attestor-added-legacy'),
    expected: { kind: 'attestor_added', attestor: ATTESTOR },
  },
  {
    name: 'attestor_removed',
    raw: makeRaw(
      'attestor_removed',
      [],
      { attestor: ATTESTOR },
      'attestor-removed-legacy'
    ),
    expected: { kind: 'attestor_removed', attestor: ATTESTOR },
  },
  {
    name: 'ownership_transfer_offered',
    raw: makeRaw(
      'ownership_transfer_offered',
      [],
      { new_owner: NEW_OWNER, expires_at: 1_800_000_000n },
      'ownership-offered-legacy'
    ),
    expected: {
      kind: 'ownership_transfer_offered',
      newOwner: NEW_OWNER,
      expiresAt: 1_800_000_000n,
    },
  },
  {
    name: 'ownership_accepted',
    raw: makeRaw(
      'ownership_accepted',
      [],
      { old_owner: OWNER, new_owner: NEW_OWNER },
      'ownership-accepted-legacy'
    ),
    expected: { kind: 'ownership_accepted', oldOwner: OWNER, newOwner: NEW_OWNER },
  },
  {
    name: 'ownership_transfer_cancelled',
    raw: makeRaw(
      'ownership_transfer_cancelled',
      [OWNER],
      u64(42),
      'ownership-cancelled-legacy'
    ),
    expected: { kind: 'ownership_transfer_cancelled' },
  },
  {
    name: 'upgrade',
    raw: makeRaw('upgrade', [], { wasm_hash: 'deadbeef' }, 'upgrade-legacy'),
    expected: { kind: 'upgrade', wasmHash: 'deadbeef' },
  },
];

describe('Escrow event payload decoding', () => {
  it.each(CANONICAL_FIXTURES)('decodes canonical $name fixture', ({ raw, name, expected }) => {
    const payload = payloadOf(raw);
    expect(payload.kind).toBe(expected.kind);
    expect(payload).toMatchObject(expected);
    if (name === 'create_commitment' || name === 'fund_escrow') {
      expect(typeof (payload as { amount: unknown }).amount).toBe('bigint');
    }
  });

  it.each(LEGACY_FIXTURES)('decodes legacy $name fixture', ({ raw, expected }) => {
    const payload = payloadOf(raw);
    expect(payload.kind).toBe(expected.kind);
    expect(payload).toMatchObject(expected);
  });

  it('refund payload keeps penalty as bigint', () => {
    const raw = makeRaw(
      'refund',
      [u64(42), OWNER],
      {
        asset: 'XLM',
        amount: 1_000_000_000n,
        refunded_amount: 950_000_000n,
        penalty: 50_000_000n,
        risk: 'Balanced',
      },
      'refund-bigint'
    );
    const decoded = decodeEscrowEvent(raw);
    const payload = decoded.payload;
    expect(payload.kind).toBe('refund');
    if (payload.kind !== 'refund') throw new Error('expected refund payload');
    expect(typeof payload.penalty).toBe('bigint');
    expect(payload.penalty).toBe(50_000_000n);
    expect(typeof payload.refundedAmount).toBe('bigint');
    expect(payload.refundedAmount).toBe(950_000_000n);
    expect(decoded.amount).toBe('950000000');
    expect(describeEvent(decoded)).toBe('Early exit: 95 XLM returned, 5 XLM penalty');
  });

  it('resolve_dispute legacy tuple decodes outcome', () => {
    const raw = makeRaw(
      'resolve_dispute',
      [ADMIN],
      [42n, false, 950_000_000n],
      'resolve-legacy-tuple'
    );
    const decoded = decodeEscrowEvent(raw);
    expect(decoded.payload).toEqual({
      kind: 'resolve_dispute',
      releaseToOwner: false,
      payout: 950_000_000n,
    });
    expect(decoded.commitmentId).toBe('42');
    expect(decoded.amount).toBe('950000000');
    expect(describeEvent(decoded)).toContain('95 units refunded to owner');
  });

  it('unknown kind falls back to an unknown payload without throwing', () => {
    const raw = makeRaw('mystery_event', [OWNER], 123n, 'mystery');
    const decoded = decodeEscrowEvent(raw);
    expect(decoded.kind).toBe('mystery_event');
    expect(decoded.payload).toEqual({ kind: 'unknown' });
    expect(describeEvent(decoded)).toContain('mystery_event');
  });

  it('malformed payloads decode to unknown instead of throwing', () => {
    const malformedRefund = makeRaw(
      'refund',
      [u64(42), OWNER],
      { asset: 'XLM', amount: 'nope', refunded_amount: 'bad', penalty: {} },
      'refund-malformed'
    );
    const malformedResolve = makeRaw(
      'resolve_dispute',
      [ADMIN],
      [42n, 'not-a-bool', 10n],
      'resolve-malformed'
    );

    for (const raw of [malformedRefund, malformedResolve]) {
      expect(() => decodeEscrowEvent(raw)).not.toThrow();
      expect(decodeEscrowEvent(raw).payload).toEqual({ kind: 'unknown' });
    }
  });

  it('describeEvent formats every payload kind without throwing', () => {
    for (const fixture of [...CANONICAL_FIXTURES, ...LEGACY_FIXTURES]) {
      const sentence = describeEvent(decodeEscrowEvent(fixture.raw));
      expect(sentence.length).toBeGreaterThan(0);
      expect(sentence).not.toContain('undefined');
    }
  });
});
