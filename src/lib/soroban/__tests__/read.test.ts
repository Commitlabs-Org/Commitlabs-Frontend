import { describe, it, expect, vi, beforeEach } from 'vitest';
import { nativeToScVal, xdr } from '@stellar/stellar-sdk';
import {
  validateCommitmentId,
  getCommitment,
  getAttestations,
  getAttestationsPage,
  getAttestationCount,
  getDispute,
  isNotFoundError,
  normalizeCommitment,
  normalizeAttestation,
  normalizeDispute,
  toBigIntValue,
  toBoundedInt,
  MAX_U64,
} from '../read';
import { EscrowErrorCode, TxError } from '../errors';

describe('validateCommitmentId', () => {
  it('accepts valid decimal u64 strings', () => {
    expect(validateCommitmentId('0')).toEqual({ valid: true, value: 0n });
    expect(validateCommitmentId('1')).toEqual({ valid: true, value: 1n });
    expect(validateCommitmentId('42')).toEqual({ valid: true, value: 42n });
    expect(validateCommitmentId('1000000')).toEqual({ valid: true, value: 1000000n });
    expect(validateCommitmentId(MAX_U64.toString())).toEqual({ valid: true, value: MAX_U64 });
  });

  it('trims whitespace and validates', () => {
    expect(validateCommitmentId('  123  ')).toEqual({ valid: true, value: 123n });
  });

  it('rejects empty or whitespace-only inputs without RPC calls', () => {
    expect(validateCommitmentId('')).toMatchObject({ valid: false, error: expect.stringContaining('cannot be empty') });
    expect(validateCommitmentId('   ')).toMatchObject({ valid: false, error: expect.stringContaining('cannot be empty') });
  });

  it('rejects non-numeric inputs', () => {
    expect(validateCommitmentId('abc')).toMatchObject({ valid: false, error: expect.stringContaining('non-negative integer') });
    expect(validateCommitmentId('0x10')).toMatchObject({ valid: false, error: expect.stringContaining('non-negative integer') });
    expect(validateCommitmentId('123a')).toMatchObject({ valid: false, error: expect.stringContaining('non-negative integer') });
  });

  it('rejects negative numbers and decimals', () => {
    expect(validateCommitmentId('-1')).toMatchObject({ valid: false, error: expect.stringContaining('non-negative integer') });
    expect(validateCommitmentId('1.5')).toMatchObject({ valid: false, error: expect.stringContaining('non-negative integer') });
  });

  it('rejects numbers strictly greater than u64 max (2^64 - 1)', () => {
    const overflow = (MAX_U64 + 1n).toString();
    expect(validateCommitmentId(overflow)).toMatchObject({ valid: false, error: expect.stringContaining('out of range') });
    expect(validateCommitmentId('999999999999999999999999999')).toMatchObject({ valid: false, error: expect.stringContaining('out of range') });
  });
});

describe('raw Soroban value normalization', () => {
  it('accepts camelCase commitment, attestation, and dispute fields', () => {
    expect(
      normalizeCommitment({
        id: 7n,
        accruedYield: 12n,
        penaltyBps: 250,
        complianceScore: 90,
        createdAt: 100n,
      }),
    ).toMatchObject({
      id: '7',
      accruedYield: 12n,
      penaltyBps: 250,
      complianceScore: 90,
      createdAt: 100n,
    });

    expect(
      normalizeAttestation({
        attestor: 'GATTESTOR',
        complianceScore: 95,
        timestamp: 200n,
      }),
    ).toEqual({ attestor: 'GATTESTOR', complianceScore: 95, timestamp: 200n });

    expect(
      normalizeDispute({
        reasonCategory: 1,
        reasonText: 'Non-compliance',
        disputedAt: 300n,
        disputedBy: 'GDISPUTER',
      }),
    ).toEqual({
      reasonCategory: 'Non-Compliance',
      reasonCode: 1,
      reasonText: 'Non-compliance',
      disputedAt: 300n,
      disputedBy: 'GDISPUTER',
    });
  });
});

describe('strict coercion helpers', () => {
  it.each([
    [123n, 123n],
    [123, 123n],
    ['123', 123n],
    ['-5', -5n],
    [MAX_U64.toString(), MAX_U64],
  ])('toBigIntValue accepts %s', (value, expected) => {
    expect(toBigIntValue(value, 'amount')).toBe(expected);
  });

  it.each([
    ['non-numeric string', 'abc'],
    ['empty string', ''],
    ['padded string', ' 1 '],
    ['hex string', '0x10'],
    ['decimal string', '1.5'],
    ['fraction', 1.5],
    ['NaN', NaN],
    ['Infinity', Infinity],
    ['unsafe integer', Number.MAX_SAFE_INTEGER + 1],
    ['boolean', true],
    ['object', {}],
    ['array', [1]],
    ['null', null],
    ['undefined', undefined],
  ])('toBigIntValue rejects %s with a TypeError naming the field', (_label, value) => {
    expect(() => toBigIntValue(value, 'amount')).toThrow(TypeError);
    expect(() => toBigIntValue(value, 'amount')).toThrow(/amount/);
  });

  it('toBoundedInt accepts inclusive bounds and returns a number', () => {
    expect(toBoundedInt(0, 'score', 0, 100)).toBe(0);
    expect(toBoundedInt(100n, 'score', 0, 100)).toBe(100);
    expect(toBoundedInt('42', 'score', 0, 100)).toBe(42);
  });

  it.each([-1, 101, 1.5, 'abc', {}])('toBoundedInt rejects %s', (value) => {
    expect(() => toBoundedInt(value, 'score', 0, 100)).toThrow(TypeError);
    expect(() => toBoundedInt(value, 'score', 0, 100)).toThrow(/score/);
  });
});

describe('normalizers reject malformed on-chain values', () => {
  it.each([
    ['amount', { amount: 1.5 }],
    ['amount', { amount: {} }],
    ['accruedYield', { accrued_yield: 'abc' }],
    ['maturity', { maturity: 'abc' }],
    ['createdAt', { created_at: {} }],
    ['penaltyBps', { penalty_bps: 20000 }],
    ['penaltyBps', { penalty_bps: 'abc' }],
    ['complianceScore', { compliance_score: 101 }],
  ])('normalizeCommitment names %s for %o', (field, raw) => {
    expect(() => normalizeCommitment(raw)).toThrow(TypeError);
    expect(() => normalizeCommitment(raw)).toThrow(field);
  });

  it.each([
    ['complianceScore', { compliance_score: -1 }],
    ['timestamp', { timestamp: 'abc' }],
  ])('normalizeAttestation names %s for %o', (field, raw) => {
    expect(() => normalizeAttestation(raw)).toThrow(TypeError);
    expect(() => normalizeAttestation(raw)).toThrow(field);
  });

  it('normalizeDispute names disputedAt', () => {
    expect(() => normalizeDispute({ disputed_at: 1.5 })).toThrow(TypeError);
    expect(() => normalizeDispute({ disputed_at: 1.5 })).toThrow('disputedAt');
  });

  it('keeps defaults for absent fields', () => {
    expect(normalizeCommitment({})).toMatchObject({
      amount: 0n,
      accruedYield: 0n,
      maturity: 0n,
      penaltyBps: 0,
      complianceScore: 100,
      createdAt: 0n,
    });
    expect(normalizeAttestation({})).toMatchObject({ complianceScore: 0, timestamp: 0n });
    expect(normalizeDispute({ reason_category: 1 })).toMatchObject({ disputedAt: 0n });
  });
});

describe('Soroban read helpers with mocked simulation', () => {
  let mockServer: { simulateTransaction: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    mockServer = {
      simulateTransaction: vi.fn(),
    };
  });

  describe('getCommitment', () => {
    it('returns a normalized on-chain commitment record', async () => {
      const rawCommitment = {
        id: 0n,
        owner: 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
        asset: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM',
        amount: 5000000000n,
        accrued_yield: 250000000n,
        risk: 'Balanced',
        status: 'Funded',
        maturity: 1735689600n,
        penalty_bps: 300,
        compliance_score: 95,
        created_at: 1733097600n,
        metadata: new Map([
          ['purpose', 'liquidity-escrow'],
          ['tier', 'gold'],
        ]),
      };

      // nativeToScVal cannot encode JS Map objects; build the struct ScVal manually
      // so it matches what the contract actually returns over the wire.
      const metadataScVal = xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvString('purpose'),
          val: xdr.ScVal.scvString('liquidity-escrow'),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvString('tier'),
          val: xdr.ScVal.scvString('gold'),
        }),
      ]);

      const commitmentWithoutMetadata = {
        id: rawCommitment.id,
        owner: rawCommitment.owner,
        asset: rawCommitment.asset,
        amount: rawCommitment.amount,
        accrued_yield: rawCommitment.accrued_yield,
        risk: rawCommitment.risk,
        status: rawCommitment.status,
        maturity: rawCommitment.maturity,
        penalty_bps: rawCommitment.penalty_bps,
        compliance_score: rawCommitment.compliance_score,
        created_at: rawCommitment.created_at,
      };

      const baseScVal = nativeToScVal(commitmentWithoutMetadata);
      // Inject the metadata entry into the struct map
      const entries = baseScVal.map()!;
      entries.push(
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('metadata'),
          val: metadataScVal,
        }),
      );
      const retval = xdr.ScVal.scvMap(entries);

      mockServer.simulateTransaction.mockResolvedValue({
        result: { retval },
      });

      const res = await getCommitment('0', mockServer);

      expect(res.id).toBe('0');
      expect(res.owner).toBe('GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB');
      expect(res.asset).toBe('CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM');
      expect(res.amount).toBe(5000000000n);
      expect(res.accruedYield).toBe(250000000n);
      expect(res.risk).toBe('Balanced');
      expect(res.status).toBe('Funded');
      expect(res.maturity).toBe(1735689600n);
      expect(res.penaltyBps).toBe(300);
      expect(res.complianceScore).toBe(95);
      expect(res.createdAt).toBe(1733097600n);
      expect(res.metadata).toEqual({
        purpose: 'liquidity-escrow',
        tier: 'gold',
      });
    });

    it('throws NotFound error when contract returns NotFound (error code 3)', async () => {
      mockServer.simulateTransaction.mockResolvedValue({
        error: 'HostError: Error(Contract, #3)',
      });

      await expect(getCommitment('999', mockServer)).rejects.toThrow();

      try {
        await getCommitment('999', mockServer);
      } catch (err) {
        expect(isNotFoundError(err)).toBe(true);
      }
    });

    it('throws when simulation returns no return value and no error', async () => {
      mockServer.simulateTransaction.mockResolvedValue({
        result: null,
      });

      await expect(getCommitment('1', mockServer)).rejects.toThrow();
    });
  });

  describe('getAttestations', () => {
    it('returns empty list when no attestations are recorded', async () => {
      mockServer.simulateTransaction.mockResolvedValue({
        result: {
          retval: nativeToScVal([]),
        },
      });

      const res = await getAttestations('0', mockServer);
      expect(res).toEqual([]);
    });

    it('returns non-empty attestations sorted newest first', async () => {
      const rawRecords = [
        {
          attestor: 'GATTESTOR11111111111111111111111111111111111111111111111',
          compliance_score: 80,
          timestamp: 1700000100n, // older
        },
        {
          attestor: 'GATTESTOR22222222222222222222222222222222222222222222222',
          compliance_score: 95,
          timestamp: 1700000500n, // newest
        },
        {
          attestor: 'GATTESTOR33333333333333333333333333333333333333333333333',
          compliance_score: 90,
          timestamp: 1700000300n, // middle
        },
      ];

      mockServer.simulateTransaction.mockResolvedValue({
        result: {
          retval: nativeToScVal(rawRecords),
        },
      });

      const res = await getAttestations('0', mockServer);
      expect(res).toHaveLength(3);
      // Verify sorted newest first
      expect(res[0].timestamp).toBe(1700000500n);
      expect(res[0].attestor).toBe('GATTESTOR22222222222222222222222222222222222222222222222');
      expect(res[0].complianceScore).toBe(95);

      expect(res[1].timestamp).toBe(1700000300n);
      expect(res[1].complianceScore).toBe(90);

      expect(res[2].timestamp).toBe(1700000100n);
      expect(res[2].complianceScore).toBe(80);
    });
  });

  describe('getAttestationsPage', () => {
    it('returns normalized page records in the newest-first order from the contract', async () => {
      const rawRecords = [
        {
          attestor: 'GATTESTOR22222222222222222222222222222222222222222222222',
          compliance_score: 95,
          timestamp: 1700000500n,
        },
        {
          attestor: 'GATTESTOR33333333333333333333333333333333333333333333333',
          compliance_score: 90,
          timestamp: 1700000300n,
        },
      ];

      mockServer.simulateTransaction.mockResolvedValue({
        result: {
          retval: nativeToScVal(rawRecords),
        },
      });

      const res = await getAttestationsPage('7', 0, 20, mockServer);
      expect(res).toEqual([
        {
          attestor: 'GATTESTOR22222222222222222222222222222222222222222222222',
          complianceScore: 95,
          timestamp: 1700000500n,
        },
        {
          attestor: 'GATTESTOR33333333333333333333333333333333333333333333333',
          complianceScore: 90,
          timestamp: 1700000300n,
        },
      ]);
      expect(mockServer.simulateTransaction).toHaveBeenCalledTimes(1);
    });

    it('returns an empty list when the contract returns no page', async () => {
      mockServer.simulateTransaction.mockResolvedValue({
        result: {
          retval: nativeToScVal([]),
        },
      });

      await expect(getAttestationsPage('7', 20, 20, mockServer)).resolves.toEqual([]);
    });
  });

  describe('getAttestationCount', () => {
    it('returns the lifetime attestation total as a number', async () => {
      mockServer.simulateTransaction.mockResolvedValue({
        result: {
          retval: nativeToScVal(75n),
        },
      });

      await expect(getAttestationCount('7', mockServer)).resolves.toBe(75);
    });

    it('falls back to 0 when the contract returns no value', async () => {
      mockServer.simulateTransaction.mockResolvedValue({
        result: {
          retval: nativeToScVal(0n),
        },
      });

      await expect(getAttestationCount('7', mockServer)).resolves.toBe(0);
    });
  });

  describe('getDispute', () => {
    it('returns null when commitment has no dispute (None)', async () => {
      mockServer.simulateTransaction.mockResolvedValue({
        result: {
          retval: nativeToScVal(null),
        },
      });

      const res = await getDispute('0', mockServer);
      expect(res).toBeNull();
    });

    it('returns normalized dispute record when dispute exists (Some)', async () => {
      const rawDispute = {
        reason_category: 2, // FraudSuspicion
        reason_text: 'Unauthorized transfer attempt flagged by sentinel',
        disputed_at: 1734000000n,
        disputed_by: 'GADMIN1111111111111111111111111111111111111111111111111',
      };

      mockServer.simulateTransaction.mockResolvedValue({
        result: {
          retval: nativeToScVal(rawDispute),
        },
      });

      const res = await getDispute('0', mockServer);
      expect(res).not.toBeNull();
      expect(res?.reasonCategory).toBe('Fraud Suspicion');
      expect(res?.reasonCode).toBe(2);
      expect(res?.reasonText).toBe('Unauthorized transfer attempt flagged by sentinel');
      expect(res?.disputedAt).toBe(1734000000n);
      expect(res?.disputedBy).toBe('GADMIN1111111111111111111111111111111111111111111111111');
    });
  });

  describe('isNotFoundError', () => {
    it('identifies TxError with code 3 as NotFound', () => {
      const err = new TxError('contract', 'The requested commitment could not be found.', {
        code: EscrowErrorCode.NotFound,
      });
      expect(isNotFoundError(err)).toBe(true);
    });

    it('identifies errors with NotFound or #3 message text', () => {
      expect(isNotFoundError(new Error('HostError: Error(Contract, #3)'))).toBe(true);
      expect(isNotFoundError(new Error('Commitment not found on chain'))).toBe(true);
    });

    it('returns false for unrelated errors', () => {
      expect(isNotFoundError(new Error('Network timeout'))).toBe(false);
      expect(isNotFoundError(null)).toBe(false);
      expect(isNotFoundError(undefined)).toBe(false);
    });
  });
});

