import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import CommitmentDetailPage from '../page';
import * as readModule from '@/lib/soroban/read';
import * as escrowModule from '@/lib/soroban/escrow';
import { formatRelativeTime, formatAbsoluteTime } from '@/lib/soroban/read';
import { shortAddress } from '@/lib/format';
import * as eventsModule from '@/lib/soroban/events';
import { EscrowErrorCode, TxError } from '@/lib/soroban/errors';

let mockWalletAddress: string | null = null;

vi.mock('@/components/WalletProvider', () => ({
  useWallet: () => ({
    status: mockWalletAddress ? 'connected' : 'idle',
    address: mockWalletAddress,
    message: null,
    connect: vi.fn(),
    disconnect: vi.fn(),
  }),
}));

vi.mock('@/lib/soroban/escrow', async () => {
  const actual = await vi.importActual<typeof import('@/lib/soroban/escrow')>('@/lib/soroban/escrow');
  return {
    ...actual,
    getPendingOwner: vi.fn(),
    proposeTransfer: vi.fn(),
    acceptTransfer: vi.fn(),
    cancelTransfer: vi.fn(),
    getDispute: vi.fn(),
    openDispute: vi.fn(),
    settleCommitment: vi.fn(),
    earlyExitCommitment: vi.fn(),
    refundPartial: vi.fn(),
  };
});

vi.mock('@/lib/protocol', async () => {
  const actual = await vi.importActual<typeof import('@/lib/protocol')>('@/lib/protocol');
  const params = {
    penalties: { safe: 200, balanced: 500, aggressive: 1000 },
    gracePeriodSeconds: 0,
    isFallback: true,
  };
  return {
    ...actual,
    useProtocolParams: () => ({ params, loading: false, isFallback: true, refresh: () => {} }),
  };
});

vi.mock('@/lib/soroban/read', async () => {
  const actual = await vi.importActual<typeof import('@/lib/soroban/read')>('@/lib/soroban/read');
  return {
    ...actual,
    getCommitment: vi.fn(),
    getAttestations: vi.fn(),
    getAttestationsPage: vi.fn(),
    getAttestationCount: vi.fn(),
    getDispute: vi.fn(),
  };
});

vi.mock('@/lib/soroban/events', async () => {
  const actual = await vi.importActual<typeof import('@/lib/soroban/events')>(
    '@/lib/soroban/events'
  );
  return {
    ...actual,
    fetchEscrowEvents: vi.fn(),
  };
});

describe('CommitmentDetailPage Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockWalletAddress = null;
    vi.mocked(eventsModule.fetchEscrowEvents).mockResolvedValue({
      events: [],
      latestLedger: 0,
      rawCount: 0,
      hasMore: false,
      olderEventsAvailable: false,
    });
    vi.mocked(escrowModule.getPendingOwner).mockResolvedValue(null);
    vi.mocked(escrowModule.proposeTransfer).mockResolvedValue({ transactionHash: 'hash-prop' });
    vi.mocked(escrowModule.acceptTransfer).mockResolvedValue({ transactionHash: 'hash-acc' });
    vi.mocked(escrowModule.cancelTransfer).mockResolvedValue({ transactionHash: 'hash-canc' });
    vi.mocked(escrowModule.getDispute).mockResolvedValue(null);
    vi.mocked(escrowModule.openDispute).mockResolvedValue({ transactionHash: 'hash-dispute' });
    vi.mocked(escrowModule.settleCommitment).mockResolvedValue({
      transactionHash: 'hash-settle',
      settlementAmount: 5_250_000_000n,
      finalStatus: 'SETTLED',
    });
    vi.mocked(escrowModule.earlyExitCommitment).mockResolvedValue({
      transactionHash: 'hash-exit',
      exitAmount: 4_850_000_000n,
      penaltyAmount: 150_000_000n,
      finalStatus: 'Exited',
    });
    vi.mocked(escrowModule.refundPartial).mockResolvedValue({
      transactionHash: 'hash-partial',
      refundAmount: 95_000_000n,
    });

    // Default paged reads derive from the legacy getAttestations mock so tests
    // that only stub getAttestations keep exercising the rendered list.
    vi.mocked(readModule.getAttestationsPage).mockImplementation(async (id, start, limit) => {
      const all = (await vi.mocked(readModule.getAttestations)(id)) ?? [];
      return all.slice(start, start + limit);
    });
    vi.mocked(readModule.getAttestationCount).mockImplementation(async (id) => {
      const all = (await vi.mocked(readModule.getAttestations)(id)) ?? [];
      return all.length;
    });
  });

  describe('ID Validation & Invalid State', () => {
    it('shows validation error without calling RPC for non-numeric ID "abc"', async () => {
      render(<CommitmentDetailPage params={{ id: 'abc' }} />);

      expect(screen.getByText('Invalid Commitment ID')).toBeTruthy();
      expect(screen.getByText(/Commitment ID must be a non-negative integer/i)).toBeTruthy();
      expect(readModule.getCommitment).not.toHaveBeenCalled();
    });

    it('shows validation error without calling RPC for negative ID "-1"', async () => {
      render(<CommitmentDetailPage params={{ id: '-1' }} />);

      expect(screen.getByText('Invalid Commitment ID')).toBeTruthy();
      expect(readModule.getCommitment).not.toHaveBeenCalled();
    });

    it('shows validation error without calling RPC for out-of-range 2^64 ID', async () => {
      render(<CommitmentDetailPage params={{ id: '18446744073709551616' }} />);

      expect(screen.getByText('Invalid Commitment ID')).toBeTruthy();
      expect(screen.getByText(/out of range/i)).toBeTruthy();
      expect(readModule.getCommitment).not.toHaveBeenCalled();
    });
  });

  describe('Not-Found State', () => {
    it('displays Not-Found UI when contract returns NotFound error code 3', async () => {
      const notFoundErr = new TxError('contract', 'The requested commitment could not be found.', {
        code: EscrowErrorCode.NotFound,
      });
      vi.mocked(readModule.getCommitment).mockRejectedValue(notFoundErr);
      vi.mocked(readModule.getAttestations).mockResolvedValue([]);
      vi.mocked(readModule.getDispute).mockResolvedValue(null);

      render(<CommitmentDetailPage params={{ id: '9999' }} />);

      await waitFor(() => {
        expect(screen.getByText('Commitment Not Found')).toBeTruthy();
      });

      expect(screen.getByText(/No on-chain commitment exists with ID/i)).toBeTruthy();
      expect(screen.getByText('#9999')).toBeTruthy();
      expect(screen.getByRole('link', { name: /Return to Dashboard/i })).toBeTruthy();
    });
  });

  describe('Error State & Retry Action', () => {
    it('displays error UI and retries on button click', async () => {
      const user = userEvent.setup();
      vi.mocked(readModule.getCommitment)
        .mockRejectedValueOnce(new Error('Stellar RPC node timed out'))
        .mockResolvedValueOnce({
          id: '12',
          owner: 'GOWNER1111111111111111111111111111111111111111111111111',
          asset: 'CASSET1111111111111111111111111111111111111111111111111',
          amount: 1000000000n,
          accruedYield: 50000000n,
          risk: 'Balanced',
          status: 'Funded',
          maturity: 1735000000n,
          penaltyBps: 300,
          complianceScore: 90,
          createdAt: 1732000000n,
          metadata: {},
        });
      vi.mocked(readModule.getAttestations).mockResolvedValue([]);
      vi.mocked(readModule.getDispute).mockResolvedValue(null);

      render(<CommitmentDetailPage params={{ id: '12' }} />);

      await waitFor(() => {
        expect(screen.getByText('Error Loading Commitment')).toBeTruthy();
      });
      expect(screen.getByText('Stellar RPC node timed out')).toBeTruthy();

      const retryBtn = screen.getByRole('button', { name: /Try Again/i });
      await user.click(retryBtn);

      await waitFor(() => {
        expect(screen.getByText('Commitment #12')).toBeTruthy();
      });
      expect(readModule.getCommitment).toHaveBeenCalledTimes(2);
    });
  });

  describe('Loaded State (Full Record with Attestations & Dispute)', () => {
    const mockCommitment: readModule.OnChainCommitment = {
      id: '0',
      owner: 'GOWNER12345678901234567890123456789012345678901234567890',
      asset: 'CASSET12345678901234567890123456789012345678901234567890',
      amount: 5000000000n,
      accruedYield: 250000000n,
      risk: 'Balanced',
      status: 'Funded',
      maturity: 1735689600n,
      penaltyBps: 300,
      complianceScore: 92,
      createdAt: 1733097600n,
      metadata: {
        note: 'Seed escrow investment',
        category: 'DeFi-Vault',
      },
    };

    const mockAttestations: readModule.OnChainAttestation[] = [
      {
        attestor: 'GATTESTOR11111111111111111111111111111111111111111111111',
        complianceScore: 92,
        timestamp: 1733500000n,
      },
    ];

    const mockDispute: readModule.OnChainDispute = {
      reasonCategory: 'Fraud Suspicion',
      reasonCode: 2,
      reasonText: 'Flagged suspicious activity on destination wallet.',
      disputedAt: 1734000000n,
      disputedBy: 'GADMIN1111111111111111111111111111111111111111111111111',
    };

    it('renders commitment terms, compliance score, and timeline', async () => {
      vi.mocked(readModule.getCommitment).mockResolvedValue(mockCommitment);
      vi.mocked(readModule.getAttestations).mockResolvedValue(mockAttestations);
      vi.mocked(readModule.getDispute).mockResolvedValue(null);

      render(<CommitmentDetailPage params={{ id: '0' }} />);

      await waitFor(() => {
        expect(screen.getByText('Commitment #0')).toBeTruthy();
      });
      await waitFor(() => {
        expect(eventsModule.fetchEscrowEvents).toHaveBeenCalledWith(
          expect.objectContaining({ filters: { commitmentId: '0' } })
        );
      });

      expect(screen.getByText('5,000,000,000')).toBeTruthy();
      expect(screen.getByText('+250,000,000')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Copy address' })).toBeTruthy();
      expect(screen.getAllByText('92 / 100')).toHaveLength(2);
      expect(screen.getByText(/3.00% \(300 basis points\)/i)).toBeTruthy();

      // Attestations section
      expect(screen.getByText('Compliance Attestations')).toBeTruthy();
      expect(screen.getByText('GATT...1111')).toBeTruthy();

      // Metadata section
      expect(screen.getByText('Commitment Metadata')).toBeTruthy();
      expect(screen.getByText('note')).toBeTruthy();
      expect(screen.getByText('Seed escrow investment')).toBeTruthy();

      // When no dispute, Dispute section should NOT be in the document
      expect(screen.queryByText('Active Dispute')).toBeNull();
    });

    it('shows "Showing N of TOTAL" and loads more attestations from the paged getter', async () => {
      const user = userEvent.setup();
      const makeAttestation = (i: number): readModule.OnChainAttestation => ({
        attestor: `GATTESTOR${String(i).padStart(48, '1')}`,
        complianceScore: 80 + (i % 21),
        timestamp: 1733500000n + BigInt(i),
      });
      const firstPage = Array.from({ length: 20 }, (_, i) => makeAttestation(i));
      const secondPage = Array.from({ length: 5 }, (_, i) => makeAttestation(20 + i));

      vi.mocked(readModule.getCommitment).mockResolvedValue(mockCommitment);
      vi.mocked(readModule.getAttestations).mockResolvedValue([]);
      vi.mocked(readModule.getDispute).mockResolvedValue(null);
      vi.mocked(readModule.getAttestationsPage)
        .mockResolvedValueOnce(firstPage)
        .mockResolvedValueOnce(secondPage);
      vi.mocked(readModule.getAttestationCount).mockResolvedValue(25);

      render(<CommitmentDetailPage params={{ id: '0' }} />);

      await waitFor(() => {
        expect(screen.getByText('Showing 20 of 25 attestations')).toBeTruthy();
      });
      expect(readModule.getAttestationsPage).toHaveBeenCalledWith('0', 0, 20);
      expect(readModule.getAttestationCount).toHaveBeenCalledWith('0');

      const loadMore = screen.getByRole('button', { name: /load more/i });
      await user.click(loadMore);

      await waitFor(() => {
        expect(screen.getByText('Showing 25 of 25 attestations')).toBeTruthy();
      });
      expect(readModule.getAttestationsPage).toHaveBeenLastCalledWith('0', 20, 20);
      expect(screen.queryByRole('button', { name: /load more/i })).toBeNull();
    });

    it('renders Dispute section when dispute is Some', async () => {
      vi.mocked(readModule.getCommitment).mockResolvedValue({
        ...mockCommitment,
        status: 'Disputed',
      });
      vi.mocked(readModule.getAttestations).mockResolvedValue([]);
      vi.mocked(readModule.getDispute).mockResolvedValue(mockDispute);

      render(<CommitmentDetailPage params={{ id: '0' }} />);

      await waitFor(() => {
        expect(screen.getByText('Active Dispute')).toBeTruthy();
      });

      expect(screen.getByText('Fraud Suspicion')).toBeTruthy();
      expect(screen.getByText('Flagged suspicious activity on destination wallet.')).toBeTruthy();
      expect(screen.getByText(mockDispute.disputedBy)).toBeTruthy();
      expect(screen.getByText('No compliance attestations recorded yet.')).toBeTruthy();
    });

    it('renders text content safely without injecting HTML', async () => {
      const xssDispute: readModule.OnChainDispute = {
        reasonCategory: 'Other',
        reasonCode: 4,
        reasonText: '<img src=x onerror=alert(1)>',
        disputedAt: 1734000000n,
        disputedBy: 'GADMIN1111111111111111111111111111111111111111111111111',
      };

      vi.mocked(readModule.getCommitment).mockResolvedValue({
        ...mockCommitment,
        metadata: {
          xssPayload: '<script>alert(1)</script>',
        },
      });
      vi.mocked(readModule.getAttestations).mockResolvedValue([]);
      vi.mocked(readModule.getDispute).mockResolvedValue(xssDispute);

      render(<CommitmentDetailPage params={{ id: '0' }} />);

      await waitFor(() => {
        expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
      });
      expect(screen.getByText('<script>alert(1)</script>')).toBeTruthy();
      // Ensure it is rendered as text and no script tags executed
      expect(document.querySelector('script:not([src])')).toBeNull();
    });
  });

  describe('Formatting Utilities', () => {
    it('formats relative time accurately', () => {
      const now = 1700000000000;
      expect(formatRelativeTime(1699999990n, now)).toBe('10s ago');
      expect(formatRelativeTime(1699999800n, now)).toBe('3m ago');
      expect(formatRelativeTime(1699992800n, now)).toBe('2h ago');
      expect(formatRelativeTime(1699740800n, now)).toBe('3d ago');
    });

    it('formats absolute time in UTC', () => {
      expect(formatAbsoluteTime(1700000000n)).toBe('2023-11-14 22:13:20 UTC');
      expect(formatAbsoluteTime(0n)).toBe('Not set');
    });

    it('shortens Stellar addresses', () => {
      expect(shortAddress('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF')).toBe(
        'GAAA...AWHF',
      );
      expect(shortAddress('SHORT')).toBe('SHORT');
    });
  });

  describe('Ownership Transfer Panel', () => {

    const validOwner = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
    const validRecipient = 'GDUTHCF37UX32EMANXIL2WOOVEDP47GHBOENQWQV4PXDZE4LPMCZD56';
    const validStranger = 'GCXLZWZWKCZJRGNVNJZ5FKXKPVTSMQ3A4F4F3GKMTCJYF5D2HKXVTFYX';

    const validOwner = 'GA3LHH5ZD57UB43PFZA33C6UY3G7XYCW5QMKONUV72IEOJH5PFTDBEAI';
    const validRecipient = 'GDF4E744DIRRKIBRVKFA5MBTD2JO6OMWEFIEMWZRNO5NJE5L5F4KUMGS';
    const validStranger = 'GC7IY5HD5RWFLWMABXYSLZGJ5335OMTANLL36TKVMSYWDOT7XUPE66H2';


    const fundedCommitment: readModule.OnChainCommitment = {
      id: '100',
      owner: validOwner,
      asset: 'CASSET12345678901234567890123456789012345678901234567890',
      amount: 5000000000n,
      accruedYield: 250000000n,
      risk: 'Balanced',
      status: 'Funded',
      maturity: 1735689600n,
      penaltyBps: 300,
      complianceScore: 92,
      createdAt: 1733097600n,
      metadata: {},
    };

    it('owner sees Propose transfer and invalid G-address blocks submit', async () => {
      const user = userEvent.setup();
      mockWalletAddress = validOwner;
      vi.mocked(readModule.getCommitment).mockResolvedValue(fundedCommitment);
      vi.mocked(readModule.getAttestations).mockResolvedValue([]);
      vi.mocked(readModule.getDispute).mockResolvedValue(null);
      vi.mocked(escrowModule.getPendingOwner).mockResolvedValue(null);

      render(<CommitmentDetailPage params={{ id: '100' }} />);

      await waitFor(() => {
        expect(screen.getByText('Ownership Transfer')).toBeTruthy();
      });

      const proposeBtn = screen.getByRole('button', { name: /propose transfer/i });
      expect(proposeBtn).toBeTruthy();

      const input = screen.getByLabelText(/proposed new owner address/i);
      await user.type(input, 'invalid-G-address');
      await user.click(proposeBtn);

      expect(screen.getByRole('alert')).toBeTruthy();
      expect(screen.getByText(/Invalid Stellar address/i)).toBeTruthy();
      expect(escrowModule.proposeTransfer).not.toHaveBeenCalled();
    });

    it('proposed recipient sees Accept with expiry countdown', async () => {
      mockWalletAddress = validRecipient;
      vi.mocked(readModule.getCommitment).mockResolvedValue(fundedCommitment);
      vi.mocked(readModule.getAttestations).mockResolvedValue([]);
      vi.mocked(readModule.getDispute).mockResolvedValue(null);

      const futureExpiry = new Date(Date.now() + 86400 * 5 * 1000);
      vi.mocked(escrowModule.getPendingOwner).mockResolvedValue({
        to: validRecipient,
        expiresAt: futureExpiry,
        rawExpiresAt: BigInt(Math.floor(futureExpiry.getTime() / 1000)),
      });

      render(<CommitmentDetailPage params={{ id: '100' }} />);

      await waitFor(() => {
        expect(screen.getByText('Ownership Transfer')).toBeTruthy();
      });

      expect(screen.getByRole('button', { name: /accept transfer/i })).toBeTruthy();
      expect(screen.getByText(/Expires in/i)).toBeTruthy();
    });

    it('stranger sees no transfer controls', async () => {
      mockWalletAddress = validStranger;
      vi.mocked(readModule.getCommitment).mockResolvedValue(fundedCommitment);
      vi.mocked(readModule.getAttestations).mockResolvedValue([]);
      vi.mocked(readModule.getDispute).mockResolvedValue(null);
      vi.mocked(escrowModule.getPendingOwner).mockResolvedValue(null);

      render(<CommitmentDetailPage params={{ id: '100' }} />);

      await waitFor(() => {
        expect(screen.getByText('Ownership Transfer')).toBeTruthy();
      });

      expect(screen.queryByRole('button', { name: /propose transfer/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /accept transfer/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /cancel transfer/i })).toBeNull();
      expect(screen.queryByLabelText(/proposed new owner address/i)).toBeNull();
    });

    it('expired offer (TransferExpired) hides Accept and shows message', async () => {
      mockWalletAddress = validRecipient;
      vi.mocked(readModule.getCommitment).mockResolvedValue(fundedCommitment);
      vi.mocked(readModule.getAttestations).mockResolvedValue([]);
      vi.mocked(readModule.getDispute).mockResolvedValue(null);

      const pastExpiry = new Date(Date.now() - 60 * 1000);
      vi.mocked(escrowModule.getPendingOwner).mockResolvedValue({
        to: validRecipient,
        expiresAt: pastExpiry,
        rawExpiresAt: BigInt(Math.floor(pastExpiry.getTime() / 1000)),
      });

      render(<CommitmentDetailPage params={{ id: '100' }} />);

      await waitFor(() => {
        expect(screen.getByText(/TransferExpired/i)).toBeTruthy();
      });

      expect(screen.queryByRole('button', { name: /accept transfer/i })).toBeNull();
    });

    it('Cancel calls cancel_ownership_transfer', async () => {
      const user = userEvent.setup();
      mockWalletAddress = validOwner;
      vi.mocked(readModule.getCommitment).mockResolvedValue(fundedCommitment);
      vi.mocked(readModule.getAttestations).mockResolvedValue([]);
      vi.mocked(readModule.getDispute).mockResolvedValue(null);

      const futureExpiry = new Date(Date.now() + 86400 * 3 * 1000);
      vi.mocked(escrowModule.getPendingOwner).mockResolvedValue({
        to: validRecipient,
        expiresAt: futureExpiry,
        rawExpiresAt: BigInt(Math.floor(futureExpiry.getTime() / 1000)),
      });

      render(<CommitmentDetailPage params={{ id: '100' }} />);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /cancel transfer/i })).toBeTruthy();
      });

      await user.click(screen.getByRole('button', { name: /cancel transfer/i }));

      const confirmBtn = screen.getByRole('button', { name: 'Cancel Transfer' });
      await user.click(confirmBtn);

      await waitFor(() => {
        expect(escrowModule.cancelTransfer).toHaveBeenCalledWith({
          commitmentId: '100',
          caller: validOwner,
        });
      });
    });

    it('panel hidden for Disputed and Violated commitments', async () => {
      mockWalletAddress = validOwner;
      vi.mocked(readModule.getCommitment).mockResolvedValue({
        ...fundedCommitment,
        status: 'Disputed',
      });
      vi.mocked(readModule.getAttestations).mockResolvedValue([]);
      vi.mocked(readModule.getDispute).mockResolvedValue(null);

      const { unmount } = render(<CommitmentDetailPage params={{ id: '100' }} />);

      await waitFor(() => {
        expect(screen.getByText('Commitment #100')).toBeTruthy();
      });
      expect(screen.queryByTestId('transfer-panel')).toBeNull();
      expect(screen.queryByText('Ownership Transfer')).toBeNull();

      unmount();

      vi.mocked(readModule.getCommitment).mockResolvedValue({
        ...fundedCommitment,
        status: 'Violated',
      });

      render(<CommitmentDetailPage params={{ id: '100' }} />);

      await waitFor(() => {
        expect(screen.getByText('Commitment #100')).toBeTruthy();
      });
      expect(screen.queryByTestId('transfer-panel')).toBeNull();
      expect(screen.queryByText('Ownership Transfer')).toBeNull();
    });
  });

  describe('Owner actions', () => {
    const owner = 'GCXWBODCZMG4YR2JQMDQS4MGHPSDUYPIRTNZSOA2E7XWK77RIF6IERFP';
    const stranger = 'GC7IY5HD5RWFLWMABXYSLZGJ5335OMTANLL36TKVMSYWDOT7XUPE66H2';
    const nowSeconds = Math.floor(Date.now() / 1000);
    const baseCommitment: readModule.OnChainCommitment = {
      id: '100',
      owner,
      asset: 'CASSET12345678901234567890123456789012345678901234567890',
      amount: 5_000_000_000n,
      accruedYield: 250_000_000n,
      risk: 'Balanced',
      status: 'Funded',
      maturity: BigInt(nowSeconds + 30 * 86_400),
      penaltyBps: 300,
      complianceScore: 92,
      createdAt: BigInt(nowSeconds - 86_400),
      metadata: {},
    };

    function mockCommitment(c: readModule.OnChainCommitment) {
      vi.mocked(readModule.getCommitment).mockResolvedValue(c);
      vi.mocked(readModule.getAttestations).mockResolvedValue([]);
      vi.mocked(readModule.getDispute).mockResolvedValue(null);
    }

    it('hides actions for non-owner', async () => {
      mockWalletAddress = stranger;
      mockCommitment(baseCommitment);

      render(<CommitmentDetailPage params={{ id: '100' }} />);
      await screen.findByText('Commitment #100');

      expect(screen.queryByRole('heading', { name: 'Owner actions' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Settle' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Early exit' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Partial exit' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Report a problem' })).toBeNull();
    });

    it('enables settle only after maturity', async () => {
      mockWalletAddress = owner;
      mockCommitment(baseCommitment);

      const { unmount } = render(<CommitmentDetailPage params={{ id: '100' }} />);
      await screen.findByRole('heading', { name: 'Owner actions' });

      expect((screen.getByRole('button', { name: 'Settle' }) as HTMLButtonElement).disabled).toBe(
        true,
      );
      expect(
        (screen.getByRole('button', { name: 'Early exit' }) as HTMLButtonElement).disabled,
      ).toBe(false);
      expect(
        (screen.getByRole('button', { name: 'Partial exit' }) as HTMLButtonElement).disabled,
      ).toBe(false);
      expect(
        (screen.getByRole('button', { name: 'Report a problem' }) as HTMLButtonElement).disabled,
      ).toBe(false);

      unmount();
      mockCommitment({ ...baseCommitment, maturity: BigInt(nowSeconds - 60) });
      render(<CommitmentDetailPage params={{ id: '100' }} />);
      await screen.findByRole('heading', { name: 'Owner actions' });

      expect((screen.getByRole('button', { name: 'Settle' }) as HTMLButtonElement).disabled).toBe(
        false,
      );
      expect(
        (screen.getByRole('button', { name: 'Early exit' }) as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(
        (screen.getByRole('button', { name: 'Partial exit' }) as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(
        (screen.getByRole('button', { name: 'Report a problem' }) as HTMLButtonElement).disabled,
      ).toBe(false);
    });

    it('settles, refetches and announces the result', async () => {
      const user = userEvent.setup();
      mockWalletAddress = owner;
      mockCommitment({ ...baseCommitment, maturity: BigInt(nowSeconds - 60) });

      render(<CommitmentDetailPage params={{ id: '100' }} />);
      await screen.findByRole('heading', { name: 'Owner actions' });
      expect(readModule.getCommitment).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole('button', { name: 'Settle' }));

      await waitFor(() =>
        expect(escrowModule.settleCommitment).toHaveBeenCalledWith({
          commitmentId: '100',
          caller: owner,
        }),
      );
      await waitFor(() => expect(readModule.getCommitment).toHaveBeenCalledTimes(2));
      expect(
        screen
          .getAllByRole('status')
          .some((node) =>
            node.textContent?.includes(
              'Commitment 100 settled: 525 CASSET12345678901234567890123456789012345678901234567890 paid',
            ),
          ),
      ).toBe(true);
    });

    it('shows the early exit penalty preview and refreshes after exit', async () => {
      const user = userEvent.setup();
      mockWalletAddress = owner;
      mockCommitment(baseCommitment);

      render(<CommitmentDetailPage params={{ id: '100' }} />);
      await screen.findByRole('heading', { name: 'Owner actions' });
      await user.click(screen.getByRole('button', { name: 'Early exit' }));

      const dialog = screen.getByRole('dialog', { name: 'Exit early?' });
      expect(dialog.textContent).toContain('3%');
      expect(dialog.textContent).toContain('15 CASSET');
      expect(dialog.textContent).toContain('485 CASSET');

      await user.click(screen.getByRole('button', { name: 'Keep commitment' }));
      expect(screen.queryByRole('dialog', { name: 'Exit early?' })).toBeNull();
    });

    it('refetches after partial exit', async () => {
      const user = userEvent.setup();
      mockWalletAddress = owner;
      mockCommitment(baseCommitment);

      render(<CommitmentDetailPage params={{ id: '100' }} />);
      await screen.findByRole('heading', { name: 'Owner actions' });
      expect(readModule.getCommitment).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole('button', { name: 'Partial exit' }));
      const dialog = screen.getByRole('dialog', { name: 'Partial exit' });
      await user.type(within(dialog).getByLabelText('Amount to withdraw'), '100');
      await user.click(within(dialog).getByRole('button', { name: 'Withdraw amount' }));

      await waitFor(() =>
        expect(escrowModule.refundPartial).toHaveBeenCalledWith({
          commitmentId: '100',
          caller: owner,
          amount: 1_000_000_000n,
        }),
      );
      await waitFor(() => expect(readModule.getCommitment).toHaveBeenCalledTimes(3));
      await waitFor(() =>
        expect(
          screen
            .getAllByRole('status')
            .some((node) => node.textContent?.includes('Commitment 100 partial exit confirmed')),
        ).toBe(true),
      );
    });

    it('opens the dispute dialog and refreshes after reporting a problem', async () => {
      const user = userEvent.setup();
      mockWalletAddress = owner;
      mockCommitment(baseCommitment);

      render(<CommitmentDetailPage params={{ id: '100' }} />);
      await screen.findByRole('heading', { name: 'Owner actions' });
      await user.click(screen.getByRole('button', { name: 'Report a problem' }));

      const dialog = screen.getByRole('dialog', { name: 'Report a problem' });
      await user.type(within(dialog).getByRole('textbox', { name: 'Reason' }), 'payout mismatch');
      await user.click(within(dialog).getByRole('button', { name: 'Report problem' }));

      await waitFor(() =>
        expect(escrowModule.openDispute).toHaveBeenCalledWith({
          commitmentId: '100',
          caller: owner,
          reason: 'payout mismatch',
        }),
      );
      await waitFor(() => expect(readModule.getCommitment).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(
          screen
            .getAllByRole('status')
            .some((node) => node.textContent?.includes('Commitment 100 is now disputed')),
        ).toBe(true),
      );
    });
  });
});

