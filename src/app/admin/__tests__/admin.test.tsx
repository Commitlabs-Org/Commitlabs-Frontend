import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import AdminPage from '../page';
import { Footer } from '@/components/Footer';
import * as adminModule from '@/lib/soroban/admin';
import * as walletHook from '@/components/WalletProvider';
import * as statusHook from '@/components/ProtocolStatusProvider';
import * as protocolStatusModule from '@/lib/soroban/protocol-status';
import * as walletModule from '@/lib/wallet';
import { submitPrepared } from '@/lib/soroban/tx';
vi.mock('@/lib/soroban/tx', () => ({
  invokeContract: vi.fn(),
  prepareInvocation: vi.fn(),
  simulateRead: vi.fn(),
  submitPrepared: vi.fn(),
}));

// Use pre-generated valid Stellar addresses to avoid crypto/jsdom cross-realm
// instanceof issues when calling Keypair.random() in jsdom workers.
const ADMIN_ADDRESS = 'GB6MK26KH3XXGGVX2QJ4TORG7SWNOOVKEIRZJSWV7YMOBK5UHCZY6WDW';
const NON_ADMIN_ADDRESS = 'GA3V5KN7S3M3WA5MIE5RRDPDWYNY24I7JGAWRXZTWTJ2F3XYWYQPXFEC';
const PENDING_ADMIN_ADDRESS = 'GDX2DHKFQ6BZG3SLTH3IJRDW6ZXFU3IUPP7KPUOMUKKU3EJJR5SNUJET';
const VALID_FEE_RECIPIENT = 'GC5CPOZ6HL3XA4YZF2MQKM2CFOTETA4WZOVQS44S75OB3FOCR7RRAOYL';


const mockRefreshProtocolStatus = vi.fn().mockResolvedValue(undefined);
const mockGetYieldPoolStatus = vi.fn();

function fakePrepared(method: string, amount: bigint) {
  return {
    method,
    args: method === 'withdraw_yield_pool' ? [ADMIN_ADDRESS, amount] : [amount],
    rawArgs: [],
    fee: 100_000n,
    feeXlm: '0.0100000',
    minResourceFee: 0n,
    baseFee: 100_000n,
    returnValue: null,
    authEntries: [],
    txXdr: 'xdr',
    tx: { toXDR: () => 'xdr' },
  };
}

beforeEach(() => {
  vi.clearAllMocks();

  vi.spyOn(adminModule, 'getAdmin').mockResolvedValue(ADMIN_ADDRESS);
  vi.spyOn(adminModule, 'getPendingAdmin').mockResolvedValue(PENDING_ADMIN_ADDRESS);
  vi.spyOn(adminModule, 'getIsPaused').mockResolvedValue(false);
  vi.spyOn(adminModule, 'getGracePeriod').mockResolvedValue(86400n);
  vi.spyOn(adminModule, 'getViolationThreshold').mockResolvedValue(80);

  vi.spyOn(adminModule, 'pause').mockResolvedValue({ transactionHash: 'hash_pause' });
  vi.spyOn(adminModule, 'unpause').mockResolvedValue({ transactionHash: 'hash_unpause' });
  vi.spyOn(adminModule, 'setGracePeriod').mockResolvedValue({ transactionHash: 'hash_grace' });
  vi.spyOn(adminModule, 'setViolationThreshold').mockResolvedValue({ transactionHash: 'hash_thresh' });
  vi.spyOn(adminModule, 'setFeeRecipient').mockResolvedValue({ transactionHash: 'hash_fee' });
  vi.spyOn(adminModule, 'proposeAdmin').mockResolvedValue({ transactionHash: 'hash_propose' });
  vi.spyOn(adminModule, 'cancelAdminProposal').mockResolvedValue({ transactionHash: 'hash_cancel' });
  vi.spyOn(adminModule, 'addAttestor').mockResolvedValue({ transactionHash: 'hash_add_attestor' });
  vi.spyOn(adminModule, 'removeAttestor').mockResolvedValue({ transactionHash: 'hash_remove_attestor' });
  vi.spyOn(adminModule, 'isAttestor').mockResolvedValue(false);
  vi.spyOn(adminModule, 'depositYieldPool').mockResolvedValue(
    fakePrepared('deposit_yield_pool', 25_000_000n) as any,
  );
  vi.spyOn(adminModule, 'withdrawYieldPool').mockResolvedValue(
    fakePrepared('withdraw_yield_pool', 50_000_000n) as any,
  );
  vi.mocked(submitPrepared).mockResolvedValue({ transactionHash: 'hash_pool' });

  mockGetYieldPoolStatus.mockResolvedValue({
    balance: 1_500_0000000n,
    reserved: 500_0000000n,
    available: 1_000_0000000n,
  });
  vi.spyOn(protocolStatusModule, 'getYieldPoolStatus').mockImplementation(mockGetYieldPoolStatus);

  vi.spyOn(walletModule, 'fetchXlmBalance').mockResolvedValue({
    status: 'success',
    balance: '200.0000000',
  });

  vi.spyOn(statusHook, 'useProtocolStatus').mockReturnValue({
    status: 'ok',
    paused: false,
    yieldPool: 0n,
    fetchedAt: Date.now(),
    refresh: mockRefreshProtocolStatus,
  });
});

function connectAsAdmin() {
  vi.spyOn(walletHook, 'useWallet').mockReturnValue({
    status: 'connected',
    address: ADMIN_ADDRESS,
    message: null,
    connect: vi.fn(),
    disconnect: vi.fn(),
  });
}

describe('Admin Page Gate and Controls', () => {
  it('non-admin wallet renders no write controls', async () => {
    vi.spyOn(walletHook, 'useWallet').mockReturnValue({
      status: 'connected',
      address: NON_ADMIN_ADDRESS,
      message: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    });

    render(<AdminPage />);

    // Shows read-only overview
    await screen.findByText('Protocol Administration');
    expect(screen.getByText('Current Protocol Status')).toBeDefined();
    expect(screen.getByText(ADMIN_ADDRESS)).toBeDefined();
    expect(screen.getByText(PENDING_ADMIN_ADDRESS)).toBeDefined();
    expect(
      screen.getByText(/Your connected wallet is not the contract administrator/i),
    ).toBeDefined();

    // Verify NO write controls or submit buttons are rendered
    expect(screen.queryByRole('button', { name: /Pause Protocol/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Unpause Protocol/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Update Grace Period/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Update Violation Threshold/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Update Fee Recipient/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Propose Admin/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Cancel Admin Proposal/i })).toBeNull();
    expect(screen.queryByLabelText(/Grace Period/i)).toBeNull();
    expect(screen.queryByLabelText(/Violation Threshold/i)).toBeNull();
    expect(screen.queryByLabelText(/Fee Recipient/i)).toBeNull();
    expect(screen.queryByLabelText(/Propose New Admin/i)).toBeNull();
  });

  it('disconnected wallet renders no write controls', async () => {
    vi.spyOn(walletHook, 'useWallet').mockReturnValue({
      status: 'idle',
      address: null,
      message: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    });

    render(<AdminPage />);

    await screen.findByText('Protocol Administration');
    expect(
      screen.getByText(/Connect your wallet to access administrative controls/i),
    ).toBeDefined();

    expect(screen.queryByRole('button', { name: /Pause Protocol/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Update Grace Period/i })).toBeNull();
  });

  it('admin sees pause, grace period, threshold, fee recipient and handover forms', async () => {
    vi.spyOn(walletHook, 'useWallet').mockReturnValue({
      status: 'connected',
      address: ADMIN_ADDRESS,
      message: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    });

    render(<AdminPage />);

    // Form cards / buttons visible to admin
    await screen.findByRole('button', { name: 'Pause Protocol' });
    expect(screen.getByRole('button', { name: 'Update Grace Period' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Update Violation Threshold' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Update Fee Recipient' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Propose Admin' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Cancel Admin Proposal' })).toBeDefined();

    // Inputs visible to admin
    expect(screen.getByLabelText('Grace Period (seconds)')).toBeDefined();
    expect(screen.getByLabelText('Violation Threshold (0..=100)')).toBeDefined();
    expect(screen.getByLabelText('New Fee Recipient Address')).toBeDefined();
    expect(screen.getByLabelText('Propose New Admin Address')).toBeDefined();
  });

  it('pending admin address shown from get_pending_admin', async () => {
    vi.spyOn(walletHook, 'useWallet').mockReturnValue({
      status: 'connected',
      address: ADMIN_ADDRESS,
      message: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    });

    render(<AdminPage />);

    await screen.findByText('Current Protocol Status');
    // Shown in the status table and in the pending admin banner
    const pendingMatches = screen.getAllByText(PENDING_ADMIN_ADDRESS);
    expect(pendingMatches.length).toBeGreaterThanOrEqual(1);
  });

  it('grace period above max lock duration is rejected', async () => {
    vi.spyOn(walletHook, 'useWallet').mockReturnValue({
      status: 'connected',
      address: ADMIN_ADDRESS,
      message: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    });

    render(<AdminPage />);

    const input = await screen.findByLabelText('Grace Period (seconds)');
    const submitBtn = screen.getByRole('button', { name: 'Update Grace Period' });

    // Enter value greater than 31,536,000 (365 days)
    const tooLarge = (adminModule.MAX_LOCK_DURATION_SECONDS + 1n).toString();
    fireEvent.change(input, { target: { value: tooLarge } });
    fireEvent.click(submitBtn);

    // Validation error displayed
    await screen.findByRole('alert');
    expect(screen.getByText(/exceeds maximum lock duration/i)).toBeDefined();

    // No dialog opened
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(adminModule.setGracePeriod).not.toHaveBeenCalled();
  });

  it('threshold 101 rejected, 0 and 100 accepted', async () => {
    vi.spyOn(walletHook, 'useWallet').mockReturnValue({
      status: 'connected',
      address: ADMIN_ADDRESS,
      message: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    });

    render(<AdminPage />);

    const input = await screen.findByLabelText('Violation Threshold (0..=100)');
    const submitBtn = screen.getByRole('button', { name: 'Update Violation Threshold' });

    // 101 is rejected
    fireEvent.change(input, { target: { value: '101' } });
    fireEvent.click(submitBtn);

    await screen.findByText('Violation threshold must be between 0 and 100.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(adminModule.setViolationThreshold).not.toHaveBeenCalled();

    // 0 is accepted
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.click(submitBtn);

    // Confirm dialog opens
    const dialog0 = await screen.findByRole('dialog', { name: 'Update Violation Threshold?' });
    expect(dialog0).toBeDefined();
    // Cancel dialog to reset
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // 100 is accepted
    fireEvent.change(input, { target: { value: '100' } });
    fireEvent.click(submitBtn);

    const dialog100 = await screen.findByRole('dialog', { name: 'Update Violation Threshold?' });
    expect(dialog100).toBeDefined();
  });

  it('pause click invokes method pause after ConfirmDialog confirm', async () => {
    vi.spyOn(walletHook, 'useWallet').mockReturnValue({
      status: 'connected',
      address: ADMIN_ADDRESS,
      message: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    });

    render(<AdminPage />);

    const pauseBtn = await screen.findByRole('button', { name: 'Pause Protocol' });
    fireEvent.click(pauseBtn);

    // ConfirmDialog opens
    const dialog = await screen.findByRole('dialog', { name: 'Pause Protocol Writes?' });
    expect(dialog).toBeDefined();

    // Click Pause button inside dialog
    const confirmBtn = screen.getByRole('button', { name: 'Pause' });
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(adminModule.pause).toHaveBeenCalledWith(ADMIN_ADDRESS));
    // Should call provider's refresh so PausedBanner updates immediately
    expect(mockRefreshProtocolStatus).toHaveBeenCalled();
  });

  it('unpause click invokes method unpause and refreshes protocol status', async () => {
    vi.spyOn(adminModule, 'getIsPaused').mockResolvedValue(true);
    vi.spyOn(walletHook, 'useWallet').mockReturnValue({
      status: 'connected',
      address: ADMIN_ADDRESS,
      message: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    });

    render(<AdminPage />);

    const unpauseBtn = await screen.findByRole('button', { name: 'Unpause Protocol' });
    fireEvent.click(unpauseBtn);

    const dialog = await screen.findByRole('dialog', { name: 'Resume Protocol Writes?' });
    expect(dialog).toBeDefined();

    const confirmBtn = screen.getByRole('button', { name: 'Confirm' });
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(adminModule.unpause).toHaveBeenCalledWith(ADMIN_ADDRESS));
    expect(mockRefreshProtocolStatus).toHaveBeenCalled();
  });

  it('fee recipient update validates and invokes contract after confirmation', async () => {
    vi.spyOn(walletHook, 'useWallet').mockReturnValue({
      status: 'connected',
      address: ADMIN_ADDRESS,
      message: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    });

    render(<AdminPage />);

    const input = await screen.findByLabelText('New Fee Recipient Address');
    const submitBtn = screen.getByRole('button', { name: 'Update Fee Recipient' });

    fireEvent.change(input, { target: { value: VALID_FEE_RECIPIENT } });
    fireEvent.click(submitBtn);

    const dialog = await screen.findByRole('dialog', { name: 'Update Fee Recipient?' });
    expect(dialog).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() =>
      expect(adminModule.setFeeRecipient).toHaveBeenCalledWith({
        newFeeRecipient: VALID_FEE_RECIPIENT,
        caller: ADMIN_ADDRESS,
      }),
    );
  });

  it('displays TxErrorNotice when a write operation fails', async () => {
    vi.spyOn(adminModule, 'pause').mockRejectedValue(new Error('Freighter rejected signature'));
    vi.spyOn(walletHook, 'useWallet').mockReturnValue({
      status: 'connected',
      address: ADMIN_ADDRESS,
      message: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    });

    render(<AdminPage />);

    const pauseBtn = await screen.findByRole('button', { name: 'Pause Protocol' });
    fireEvent.click(pauseBtn);

    const confirmBtn = await screen.findByRole('button', { name: 'Pause' });
    fireEvent.click(confirmBtn);

    await screen.findByText(/Freighter rejected signature/i);
  });

  it('displays yield pool balance, reserved and available', async () => {
    connectAsAdmin();
    render(<AdminPage />);

    await waitFor(() =>
      expect(screen.getByTestId('yield-pool-balance').textContent).toBe('1,500 XLM'),
    );
    expect(screen.getByTestId('yield-pool-reserved').textContent).toBe('500 XLM');
    expect(screen.getByTestId('yield-pool-available').textContent).toBe('1,000 XLM');
    await waitFor(() =>
      expect(screen.getByTestId('admin-xlm-balance').textContent).toBe('200 XLM'),
    );
  });

  it('withdraw above available is blocked', async () => {
    connectAsAdmin();
    render(<AdminPage />);

    const input = await screen.findByLabelText('Withdraw Amount (XLM)');
    const submit = screen.getByRole('button', { name: 'Withdraw from Yield Pool' });
    fireEvent.change(input, { target: { value: '1000.0000001' } });
    fireEvent.click(submit);

    await screen.findByText(/available yield pool balance of 1,000 XLM/i);
    expect(adminModule.withdrawYieldPool).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Review transaction' })).toBeNull();
  });

  it('deposit above admin XLM balance is blocked', async () => {
    connectAsAdmin();
    render(<AdminPage />);

    const input = await screen.findByLabelText('Deposit Amount (XLM)');
    await waitFor(() =>
      expect(screen.getByTestId('admin-xlm-balance').textContent).toBe('200 XLM'),
    );
    fireEvent.change(input, { target: { value: '200.0000001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Deposit to Yield Pool' }));

    await screen.findByText(/exceeds your XLM balance of 200 XLM/i);
    expect(adminModule.depositYieldPool).not.toHaveBeenCalled();
  });

  it('forms disabled while paused', async () => {
    vi.spyOn(adminModule, 'getIsPaused').mockResolvedValue(true);
    connectAsAdmin();
    render(<AdminPage />);

    const depositInput = await screen.findByLabelText('Deposit Amount (XLM)');
    const withdrawInput = screen.getByLabelText('Withdraw Amount (XLM)');
    expect((depositInput as HTMLInputElement).disabled).toBe(true);
    expect((withdrawInput as HTMLInputElement).disabled).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Deposit to Yield Pool' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Withdraw from Yield Pool' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it('preview dialog opens before signing and refreshes pool after success', async () => {
    connectAsAdmin();
    const updatedPool = {
      balance: 1_525_0000000n,
      reserved: 500_0000000n,
      available: 1_025_0000000n,
    };
    mockGetYieldPoolStatus
      .mockResolvedValueOnce({ balance: 1_500_0000000n, reserved: 500_0000000n, available: 1_000_0000000n })
      .mockResolvedValue(updatedPool);

    render(<AdminPage />);

    const input = await screen.findByLabelText('Deposit Amount (XLM)');
    await waitFor(() =>
      expect(screen.getByTestId('admin-xlm-balance').textContent).toBe('200 XLM'),
    );
    fireEvent.change(input, { target: { value: '2.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Deposit to Yield Pool' }));

    const dialog = await screen.findByRole('dialog', { name: 'Review transaction' });
    expect(dialog).toBeDefined();
    expect(adminModule.depositYieldPool).toHaveBeenCalledWith({
      amount: 25_000_000n,
      caller: ADMIN_ADDRESS,
    });
    expect(submitPrepared).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Sign & submit' }));

    await waitFor(() =>
      expect(submitPrepared).toHaveBeenCalledWith(expect.objectContaining({ method: 'deposit_yield_pool' })),
    );
    await waitFor(() => expect(mockRefreshProtocolStatus).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByTestId('yield-pool-available').textContent).toBe('1,025 XLM'),
    );
    expect(mockGetYieldPoolStatus.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('withdraw opens preview, signs prepared invocation and refreshes pool', async () => {
    connectAsAdmin();
    render(<AdminPage />);

    const input = await screen.findByLabelText('Withdraw Amount (XLM)');
    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw from Yield Pool' }));

    await screen.findByRole('dialog', { name: 'Review transaction' });
    expect(adminModule.withdrawYieldPool).toHaveBeenCalledWith({
      to: ADMIN_ADDRESS,
      amount: 50_000_000n,
      caller: ADMIN_ADDRESS,
    });
    expect(submitPrepared).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Sign & submit' }));
    await waitFor(() =>
      expect(submitPrepared).toHaveBeenCalledWith(expect.objectContaining({ method: 'withdraw_yield_pool' })),
    );
    await waitFor(() => expect(mockRefreshProtocolStatus).toHaveBeenCalled());
  });
});

describe('Attestors card', () => {
  it('admin sees the Attestors card with Add and Check controls', async () => {
    connectAsAdmin();
    render(<AdminPage />);

    await screen.findByRole('button', { name: 'Add Attestor' });
    expect(screen.getByLabelText('Add Attestor Address')).toBeDefined();
    expect(screen.getByLabelText('Check Address')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Check' })).toBeDefined();
  });

  it('non-admin does not see the Attestors card', async () => {
    vi.spyOn(walletHook, 'useWallet').mockReturnValue({
      status: 'connected',
      address: NON_ADMIN_ADDRESS,
      message: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    });

    render(<AdminPage />);
    await screen.findByText('Protocol Administration');

    expect(screen.queryByRole('button', { name: 'Add Attestor' })).toBeNull();
    expect(screen.queryByLabelText('Add Attestor Address')).toBeNull();
  });

  it('invalid attestor address rejected before opening confirm dialog', async () => {
    connectAsAdmin();
    render(<AdminPage />);

    const input = await screen.findByLabelText('Add Attestor Address');
    fireEvent.change(input, { target: { value: 'not-an-address' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Attestor' }));

    await screen.findByRole('alert');
    expect(screen.queryByRole('dialog', { name: 'Add Attestor?' })).toBeNull();
    expect(adminModule.addAttestor).not.toHaveBeenCalled();
  });

  it('valid attestor address opens confirm dialog and calls addAttestor', async () => {
    connectAsAdmin();
    render(<AdminPage />);

    const input = await screen.findByLabelText('Add Attestor Address');
    fireEvent.change(input, { target: { value: VALID_FEE_RECIPIENT } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Attestor' }));

    await screen.findByRole('dialog', { name: 'Add Attestor?' });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() =>
      expect(adminModule.addAttestor).toHaveBeenCalledWith({
        attestor: VALID_FEE_RECIPIENT,
        caller: ADMIN_ADDRESS,
      }),
    );
  });

  it('shows the added attestor in the session list and allows removal', async () => {
    connectAsAdmin();
    render(<AdminPage />);

    // Add an attestor
    const input = await screen.findByLabelText('Add Attestor Address');
    fireEvent.change(input, { target: { value: VALID_FEE_RECIPIENT } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Attestor' }));
    await screen.findByRole('dialog', { name: 'Add Attestor?' });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    // The session list now contains the address
    await screen.findByText(VALID_FEE_RECIPIENT);

    // Click Remove
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await screen.findByRole('dialog', { name: 'Remove Attestor?' });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() =>
      expect(adminModule.removeAttestor).toHaveBeenCalledWith({
        attestor: VALID_FEE_RECIPIENT,
        caller: ADMIN_ADDRESS,
      }),
    );
  });

  it('check attestor shows positive result for an allowlisted address', async () => {
    vi.spyOn(adminModule, 'isAttestor').mockResolvedValue(true);
    connectAsAdmin();
    render(<AdminPage />);

    const checkInput = await screen.findByLabelText('Check Address');
    fireEvent.change(checkInput, { target: { value: VALID_FEE_RECIPIENT } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));

    await screen.findByText(/This address is an attestor/i);
  });

  it('check attestor shows negative result for a non-attestor address', async () => {
    vi.spyOn(adminModule, 'isAttestor').mockResolvedValue(false);
    connectAsAdmin();
    render(<AdminPage />);

    const checkInput = await screen.findByLabelText('Check Address');
    fireEvent.change(checkInput, { target: { value: VALID_FEE_RECIPIENT } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));

    await screen.findByText(/This address is not an attestor/i);
  });

  it('check attestor rejects invalid address before calling isAttestor', async () => {
    connectAsAdmin();
    render(<AdminPage />);

    const checkInput = await screen.findByLabelText('Check Address');
    fireEvent.change(checkInput, { target: { value: 'bad' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));

    await screen.findByRole('alert');
    expect(adminModule.isAttestor).not.toHaveBeenCalled();
  });
});
