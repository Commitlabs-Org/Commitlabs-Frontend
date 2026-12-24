import React from 'react';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import AdminDisputesPage from '../page';
import { truncateReason } from '../dispute-queue';
import * as adminModule from '@/lib/soroban/admin';
import * as eventsModule from '@/lib/soroban/events';
import * as readModule from '@/lib/soroban/read';
import * as escrowModule from '@/lib/soroban/escrow';
import * as walletHook from '@/components/WalletProvider';
import { explorerTx } from '@/lib/config';
import fixture from '../__fixtures__/dispute-queue.json';

const ADMIN_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const NON_ADMIN_ADDRESS = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBX7A';

type FixtureCommitment = (typeof fixture.commitments)['101'];
type FixtureDispute = (typeof fixture.disputes)['101'];

function toOnChainCommitment(raw: FixtureCommitment): readModule.OnChainCommitment {
  return {
    id: raw.id,
    owner: raw.owner,
    asset: raw.asset,
    amount: BigInt(raw.amount),
    accruedYield: BigInt(raw.accruedYield),
    risk: raw.risk,
    status: raw.status,
    maturity: BigInt(raw.maturity),
    penaltyBps: raw.penaltyBps,
    complianceScore: raw.complianceScore,
    createdAt: BigInt(raw.createdAt),
    metadata: raw.metadata,
  };
}

function toDisputeRecord(raw: FixtureDispute): escrowModule.DisputeRecord {
  return {
    reasonCategory: raw.reasonCategory as escrowModule.DisputeCategory,
    reasonText: raw.reasonText,
    disputedAt: new Date(raw.disputedAtSeconds * 1000),
    disputedBy: raw.disputedBy,
  };
}

function mockConnectedWallet(address: string | null, status: 'connected' | 'idle' = 'connected') {
  vi.spyOn(walletHook, 'useWallet').mockReturnValue({
    status,
    address,
    message: null,
    connect: vi.fn(),
    disconnect: vi.fn(),
  });
}

function mockFixtureQueue() {
  vi.spyOn(eventsModule, 'fetchEscrowEvents').mockResolvedValue({
    events: fixture.events.map((event) => ({ ...event, payload: { kind: 'unknown' as const } })),
    latestLedger: 50200,
    rawCount: fixture.events.length,
    hasMore: false,
    olderEventsAvailable: false,
  });

  vi.spyOn(readModule, 'getCommitment').mockImplementation(async (id) => {
    const key = String(id) as keyof typeof fixture.commitments;
    const found = fixture.commitments[key];
    if (!found) {
      throw new Error(`Commitment ${id} not found`);
    }
    return toOnChainCommitment(found);
  });

  vi.spyOn(escrowModule, 'getDispute').mockImplementation(async (id) => {
    const key = String(id) as keyof typeof fixture.disputes;
    const found = fixture.disputes[key];
    return found ? toDisputeRecord(found) : null;
  });
  vi.spyOn(escrowModule, 'getOpenDisputes').mockResolvedValue(null);
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(adminModule, 'getAdmin').mockResolvedValue(ADMIN_ADDRESS);
  mockFixtureQueue();
  vi.spyOn(escrowModule, 'resolveDispute').mockResolvedValue({
    transactionHash: 'txhash_resolved_101',
    releaseToOwner: true,
    paidAmount: 1_050_000_000n,
  });
});

describe('truncateReason', () => {
  it('truncates long text safely without splitting surrogate pairs', () => {
    const emoji = '⚠️'.repeat(5);
    const result = truncateReason(`${emoji} long dispute reason`, 8);
    expect(result.truncated).toBe(true);
    expect(result.text.endsWith('…')).toBe(true);
  });

  it('returns short text unchanged', () => {
    expect(truncateReason('short reason', 50)).toEqual({
      text: 'short reason',
      truncated: false,
    });
  });
});

describe('AdminDisputesPage', () => {
  it('shows access-denied view for non-admin connected wallet and renders no actions', async () => {
    mockConnectedWallet(NON_ADMIN_ADDRESS, 'connected');

    render(<AdminDisputesPage />);

    const denied = await screen.findByTestId('admin-access-denied');
    expect(within(denied).getByText(/Access denied/i)).toBeDefined();
    expect(
      within(denied).getByText(/connected wallet is not the on-chain contract administrator/i),
    ).toBeDefined();
    expect(eventsModule.fetchEscrowEvents).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Review/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Release to owner/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Refund with penalty/i })).toBeNull();
  });

  it('shows access-denied view when wallet is disconnected', async () => {
    mockConnectedWallet(null, 'idle');

    render(<AdminDisputesPage />);

    const denied = await screen.findByTestId('admin-access-denied');
    expect(within(denied).getByText(/Access denied/i)).toBeDefined();
    expect(
      within(denied).getByText(/Connect the on-chain contract administrator wallet/i),
    ).toBeDefined();
    expect(eventsModule.fetchEscrowEvents).not.toHaveBeenCalled();
  });

  it('lists only commitments whose current on-chain status is Disputed', async () => {
    mockConnectedWallet(ADMIN_ADDRESS, 'connected');

    render(<AdminDisputesPage />);

    await screen.findByText('#101');
    expect(screen.getByText('#104')).toBeDefined();
    // 102 is Released and 103 is Refunded -> must be excluded from queue
    expect(screen.queryByText('#102')).toBeNull();
    expect(screen.queryByText('#103')).toBeNull();

    expect(eventsModule.fetchEscrowEvents).toHaveBeenCalledWith({
      filters: { kind: 'dispute' },
    });
    expect(escrowModule.getOpenDisputes).toHaveBeenCalledWith(0, 100);
  });

  it('uses the paginated open-dispute index without scanning events', async () => {
    mockConnectedWallet(ADMIN_ADDRESS, 'connected');
    vi.spyOn(escrowModule, 'getOpenDisputes')
      .mockResolvedValueOnce(Array.from({ length: 100 }, () => '101'))
      .mockResolvedValueOnce(['104']);

    render(<AdminDisputesPage />);

    await screen.findByText('#101');
    expect(screen.getByText('#104')).toBeDefined();
    expect(escrowModule.getOpenDisputes).toHaveBeenNthCalledWith(1, 0, 100);
    expect(escrowModule.getOpenDisputes).toHaveBeenNthCalledWith(2, 100, 100);
    expect(eventsModule.fetchEscrowEvents).not.toHaveBeenCalled();
  });

  it('renders reason containing <img onerror> as escaped plain text in queue and drawer', async () => {
    mockConnectedWallet(ADMIN_ADDRESS, 'connected');

    const { container } = render(<AdminDisputesPage />);

    await screen.findByText('#104');
    // Must not inject any <img> DOM nodes
    expect(container.querySelector('img')).toBeNull();
    expect(
      screen.getByText(/<img src=x onerror=alert\(1\)> Suspicious settlement request/),
    ).toBeDefined();

    // Open detail drawer for #104
    const row = screen.getByText('#104').closest('tr');
    expect(row).not.toBeNull();
    fireEvent.click(within(row!).getByRole('button', { name: 'Review' }));

    const drawerReason = await screen.findByTestId('drawer-dispute-reason');
    expect(drawerReason.textContent).toContain(
      '<img src=x onerror=alert(1)> Suspicious settlement request',
    );
    expect(drawerReason.querySelector('img')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });

  it('shows empty queue state when no open disputes exist', async () => {
    mockConnectedWallet(ADMIN_ADDRESS, 'connected');
    vi.spyOn(escrowModule, 'getOpenDisputes').mockResolvedValue([]);

    render(<AdminDisputesPage />);

    const empty = await screen.findByTestId('disputes-empty-state');
    expect(within(empty).getByText(/No open disputes/i)).toBeDefined();
  });

  it('resolves a dispute with release_to_owner=true behind ConfirmDialog and shows tx explorer link', async () => {
    mockConnectedWallet(ADMIN_ADDRESS, 'connected');

    render(<AdminDisputesPage />);

    const row = (await screen.findByText('#101')).closest('tr');
    expect(row).not.toBeNull();
    fireEvent.click(within(row!).getByRole('button', { name: 'Review' }));

    const drawer = await screen.findByRole('dialog', { name: 'Dispute #101' });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Release to owner' }));

    const confirmDialog = await screen.findByRole('dialog', {
      name: 'Release commitment #101 to owner?',
    });
    expect(escrowModule.resolveDispute).not.toHaveBeenCalled();

    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Release to owner' }));

    await waitFor(() =>
      expect(escrowModule.resolveDispute).toHaveBeenCalledWith({
        commitmentId: '101',
        caller: ADMIN_ADDRESS,
        releaseToOwner: true,
      }),
    );

    const banner = await screen.findByTestId('resolution-success-banner');
    expect(within(banner).getByText(/Commitment #101 resolved/i)).toBeDefined();
    expect(within(banner).getByText(/Released to owner/i)).toBeDefined();

    const link = within(banner).getByRole('link', { name: /View transaction on stellar\.expert/i });
    expect(link.getAttribute('href')).toBe(explorerTx('txhash_resolved_101'));
  });

  it('resolves a dispute with release_to_owner=false (refund with penalty) and shows tx explorer link', async () => {
    mockConnectedWallet(ADMIN_ADDRESS, 'connected');
    vi.spyOn(escrowModule, 'resolveDispute').mockResolvedValue({
      transactionHash: 'txhash_refunded_104',
      releaseToOwner: false,
      paidAmount: 723_750_000n,
    });

    render(<AdminDisputesPage />);

    const row = (await screen.findByText('#104')).closest('tr');
    expect(row).not.toBeNull();
    fireEvent.click(within(row!).getByRole('button', { name: 'Review' }));

    const drawer = await screen.findByRole('dialog', { name: 'Dispute #104' });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Refund with penalty' }));

    const confirmDialog = await screen.findByRole('dialog', {
      name: 'Refund commitment #104 with penalty?',
    });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Refund with penalty' }));

    await waitFor(() =>
      expect(escrowModule.resolveDispute).toHaveBeenCalledWith({
        commitmentId: '104',
        caller: ADMIN_ADDRESS,
        releaseToOwner: false,
      }),
    );

    const banner = await screen.findByTestId('resolution-success-banner');
    expect(within(banner).getByText(/Refunded to owner with penalty applied/i)).toBeDefined();
    const link = within(banner).getByRole('link', { name: /View transaction on stellar\.expert/i });
    expect(link.getAttribute('href')).toBe(explorerTx('txhash_refunded_104'));
  });

  it('displays error notice and retry when queue loading fails', async () => {
    mockConnectedWallet(ADMIN_ADDRESS, 'connected');
    vi.spyOn(eventsModule, 'fetchEscrowEvents').mockRejectedValueOnce(new Error('RPC unavailable'));

    render(<AdminDisputesPage />);

    await screen.findByText(/RPC unavailable/i);
    const retryBtn = screen.getByRole('button', { name: 'Retry' });

    mockFixtureQueue();
    fireEvent.click(retryBtn);

    await screen.findByText('#101');
  });

  it('displays TxErrorNotice when resolveDispute fails', async () => {
    mockConnectedWallet(ADMIN_ADDRESS, 'connected');
    vi.spyOn(escrowModule, 'resolveDispute').mockRejectedValue(
      new Error('Freighter rejected signature'),
    );

    render(<AdminDisputesPage />);

    const row = (await screen.findByText('#101')).closest('tr');
    fireEvent.click(within(row!).getByRole('button', { name: 'Review' }));

    const drawer = await screen.findByRole('dialog', { name: 'Dispute #101' });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Release to owner' }));

    const confirmDialog = await screen.findByRole('dialog', {
      name: 'Release commitment #101 to owner?',
    });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Release to owner' }));

    await screen.findByText(/Freighter rejected signature/i);
  });
});
