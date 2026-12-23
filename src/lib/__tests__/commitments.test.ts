import { beforeEach, describe, expect, it } from 'vitest';
import {
  filterAndSortCommitments,
  loadCommitments,
  fromOnChain,
  normalizeCommitmentFilters,
  normalizeStoredAmount,
  projectedYield,
  resetCommitments,
  sampleCommitments,
  saveCommitments,
  validateCommitment,
  type Commitment,
} from '../commitments';

const KEY = 'commitlabs.commitments.v1';

const record = (overrides: Record<string, unknown> = {}) => ({
  id: 'CMT-1',
  type: 'balanced',
  asset: 'USDC',
  amount: 2500,
  durationDays: 30,
  maxLoss: 8,
  penalty: 5,
  apy: 9,
  createdAt: 1_700_000_000_000,
  status: 'active',
  owner: null,
  txHash: null,
  ...overrides,
});

const store = (payload: unknown) => window.localStorage.setItem(KEY, JSON.stringify(payload));
const stored = () => JSON.parse(window.localStorage.getItem(KEY) ?? 'null');

beforeEach(() => {
  resetCommitments();
  window.localStorage.clear();
});

describe('normalizeStoredAmount', () => {
  it.each([
    [2500, '25000000000'],
    [0.5, '5000000'],
    [0, '0'],
    [0.0000001, '1'],
    [1000.25, '10002500000'],
  ])('converts legacy number %s to %s base units', (legacy, expected) => {
    expect(normalizeStoredAmount(legacy)).toBe(expected);
  });

  it('removes binary float noise from legacy values', () => {
    expect(normalizeStoredAmount(0.1 + 0.2)).toBe('3000000');
    expect(normalizeStoredAmount(1.005 * 100)).toBe('1005000000');
  });

  it('passes digit strings through and strips leading zeros', () => {
    expect(normalizeStoredAmount('25000000000')).toBe('25000000000');
    expect(normalizeStoredAmount('0007')).toBe('7');
    expect(normalizeStoredAmount('0000')).toBe('0');
  });

  it.each([-1, NaN, Infinity, 1e21, '', '1.5', '-5', '1e3', ' 5', 'abc', null, undefined, {}, [], true])(
    'rejects malformed value %j',
    (bad) => {
      expect(normalizeStoredAmount(bad)).toBeNull();
    },
  );
});

describe('validateCommitment amounts', () => {
  it('converts a legacy numeric record', () => {
    expect(validateCommitment(record())?.amount).toBe('25000000000');
  });

  it('keeps a current string record unchanged', () => {
    expect(validateCommitment(record({ amount: '25000000000' }))?.amount).toBe('25000000000');
  });

  it('rejects malformed amounts without throwing', () => {
    for (const amount of [-5, '1e3', 'abc', null, NaN, undefined]) {
      expect(validateCommitment(record({ amount }))).toBeNull();
    }
  });
});

describe('loadCommitments with legacy storage', () => {
  it('shows a legacy v1 array of numeric records exactly and rewrites it as v3 strings', () => {
    store([record({ amount: 1234.5 })]);
    const result = loadCommitments();
    expect(result.dropped).toBe(0);
    expect(result.items.map((c) => c.amount)).toEqual(['12345000000']);
    expect(stored()).toMatchObject({ version: 3, items: [{ amount: '12345000000' }] });
  });

  it('upgrades a v2 envelope with numeric amounts in place', () => {
    store({ version: 2, items: [record({ amount: 10000 }), record({ id: 'CMT-2', amount: 0.25 })] });
    const result = loadCommitments();
    expect(result.items.map((c) => c.amount)).toEqual(['100000000000', '2500000']);
    expect(stored().version).toBe(3);
    expect(stored().items.every((c: { amount: unknown }) => typeof c.amount === 'string')).toBe(true);
  });

  it('drops a malformed stored amount and keeps the rest, reporting the drop', () => {
    store({
      version: 2,
      items: [record({ amount: 'oops' }), record({ id: 'CMT-2', amount: -3 }), record({ id: 'CMT-3' })],
    });
    const result = loadCommitments();
    expect(result.corrupt).toBe(false);
    expect(result.dropped).toBe(2);
    expect(result.items.map((c) => c.id)).toEqual(['CMT-3']);
  });

  it('round trips new string records without rewriting them', () => {
    const [sample] = sampleCommitments();
    expect(saveCommitments([sample])).toBe(true);
    const before = window.localStorage.getItem(KEY);
    expect(loadCommitments().items).toEqual([sample]);
    expect(window.localStorage.getItem(KEY)).toBe(before);
  });

  it('keeps pending-funding records valid in the current storage version', () => {
    store({
      version: 3,
      items: [record({ amount: '25000000000', status: 'pending_funding' })],
    });

    const result = loadCommitments();

    expect(result.dropped).toBe(0);
    expect(result.items[0]?.status).toBe('pending_funding');
    expect(stored()).toMatchObject({
      version: 3,
      items: [{ status: 'pending_funding' }],
    });
  });
});

describe('projectedYield', () => {
  it('uses the contract integer yield math on the stored base units', () => {
    const c = validateCommitment(record({ amount: '10000000000', durationDays: 14 }))!;
    // 1,000 balanced (700 bps) for 14 days = 2.6849315... floored to 26_849_315 stroops
    expect(projectedYield(c)).toBe(26_849_315n);
  });
});

describe('sampleCommitments', () => {
  it('uses base-unit strings that validate', () => {
    const samples = sampleCommitments();
    expect(samples.map((c) => c.amount)).toEqual(['25000000000', '100000000000']);
    for (const s of samples) expect(validateCommitment(s)).not.toBeNull();
  });
});

const base: Commitment = {
  id: 'CMT-1',
  type: 'balanced',
  asset: 'USDC',
  amount: '10000000000',
  durationDays: 30,
  maxLoss: 8,
  penalty: 5,
  apy: 9,
  createdAt: Date.now(),
  status: 'active',
  owner: 'GCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHP',
  txHash: null,
};

describe('CommitmentStatus validation', () => {
  it('accepts pending funding, disputed, and violated statuses', () => {
    for (const status of ['pending_funding', 'disputed', 'violated']) {
      const c = validateCommitment({ ...base, status });
      expect(c?.status).toBe(status);
    }
  });

  it('still rejects invalid statuses', () => {
    expect(validateCommitment({ ...base, status: 'frozen' as any })).toBeNull();
  });

  it('accepts commitments with a dispute record', () => {
    const c = validateCommitment({
      ...base,
      status: 'disputed',
      dispute: { reasonCategory: 2, reasonText: 'Fraud', disputedAt: new Date(), disputedBy: base.owner! },
    });
    expect(c?.dispute?.reasonCategory).toBe(2);
  });
});

describe('fromOnChain', () => {
  const onChain = {
    id: '42',
    owner: 'GCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHP',
    asset: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM',
    amount: 1_000_000_000_000n,
    accruedYield: 123n,
    risk: 'Safe',
    status: 'Funded',
    maturity: 1_700_000_000n + 14n * 86_400n,
    penaltyBps: 250,
    complianceScore: 100,
    createdAt: 1_700_000_000n,
    metadata: {},
  } as const;

  it.each([
    ['Created', 'pending_funding'],
    ['Funded', 'active'],
    ['Released', 'settled'],
    ['Refunded', 'exited'],
    ['Disputed', 'disputed'],
    ['Violated', 'violated'],
    ['Cancelled', 'exited'],
  ] as const)('maps EscrowStatus %s to %s', (chainStatus, status) => {
    expect(fromOnChain({ ...onChain, status: chainStatus }).status).toBe(status);
  });

  it('keeps large amounts as exact base-unit digit strings', () => {
    expect(fromOnChain(onChain).amount).toBe('1000000000000');
    expect(fromOnChain(onChain)).toMatchObject({
      id: '42',
      type: 'safe',
      durationDays: 14,
      createdAt: 1_700_000_000_000,
      penalty: 2.5,
      accrued_yield: '123',
    });
  });
});

describe('filterAndSortCommitments', () => {
  const DAY = 86_400_000;
  const now = Date.UTC(2026, 0, 1);
  const item = (overrides: Partial<Commitment> & { id: string }): Commitment => ({
    ...base,
    createdAt: now,
    ...overrides,
  });

  it('sorts by bigint amount, not floats or strings', () => {
    const list = [
      item({ id: 'large', amount: '9007199254740993' }),
      item({ id: 'ten', amount: '10' }),
      item({ id: 'small', amount: '9' }),
      item({ id: 'nearly-equal', amount: '9007199254740992' }),
    ];
    expect(filterAndSortCommitments(list, { sort: 'amount' }, now).map((c) => c.id)).toEqual([
      'small',
      'ten',
      'nearly-equal',
      'large',
    ]);
  });

  it('ignores invalid status and sort params and falls back to defaults', () => {
    const list = [
      item({ id: 'active', status: 'active', createdAt: now - DAY }),
      item({ id: 'disputed', status: 'disputed', createdAt: now - 2 * DAY }),
    ];
    expect(normalizeCommitmentFilters({ status: 'bogus', sort: 'bogus', q: '  ' })).toEqual({
      q: '',
      status: 'all',
      sort: 'maturity',
    });
    expect(filterAndSortCommitments(list, { status: 'bogus', sort: 'bogus' }, now)).toHaveLength(2);
  });

  it('matured filter uses effectiveStatus', () => {
    const list = [
      item({ id: 'became-matured', status: 'active', durationDays: 10, createdAt: now - 20 * DAY }),
      item({ id: 'still-active', status: 'active', durationDays: 100, createdAt: now - 20 * DAY }),
      item({ id: 'matured', status: 'matured', durationDays: 10, createdAt: now - 30 * DAY }),
    ];
    expect(
      filterAndSortCommitments(list, { status: 'matured' }, now).map((c) => c.id),
    ).toEqual(['matured', 'became-matured']);
  });

  it('searches id and asset case-insensitively without mutating the input', () => {
    const list = [
      item({ id: 'CMT-Alpha', asset: 'USDC' }),
      item({ id: 'CMT-Beta', asset: 'xlm' }),
    ];
    const snapshot = [...list];
    expect(filterAndSortCommitments(list, { q: 'alpha' }, now).map((c) => c.id)).toEqual([
      'CMT-Alpha',
    ]);
    expect(filterAndSortCommitments(list, { q: 'XLM' }, now).map((c) => c.id)).toEqual([
      'CMT-Beta',
    ]);
    expect(list).toEqual(snapshot);
  });

  it('sorts by maturity ascending and created newest first', () => {
    const list = [
      item({ id: 'later', createdAt: now - 30 * DAY, durationDays: 60 }),
      item({ id: 'newer', createdAt: now - DAY, durationDays: 10 }),
      item({ id: 'older', createdAt: now - 20 * DAY, durationDays: 10 }),
    ];
    expect(filterAndSortCommitments(list, { sort: 'maturity' }, now).map((c) => c.id)).toEqual([
      'older',
      'newer',
      'later',
    ]);
    expect(filterAndSortCommitments(list, { sort: 'created' }, now).map((c) => c.id)).toEqual([
      'newer',
      'older',
      'later',
    ]);
  });
});
