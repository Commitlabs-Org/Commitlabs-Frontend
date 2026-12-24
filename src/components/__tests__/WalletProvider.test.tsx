import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WalletState } from '@/lib/wallet';
import { useWallet, WalletProvider } from '../WalletProvider';

// Hoist mocks so vi.mock factories can reference them.
const {
  connectFreighterMock,
  getWalletAddressSilentMock,
  isWalletRememberedMock,
  rememberWalletMock,
  forgetWalletMock,
} = vi.hoisted(() => ({
  connectFreighterMock: vi.fn(),
  getWalletAddressSilentMock: vi.fn(),
  isWalletRememberedMock: vi.fn(),
  rememberWalletMock: vi.fn(),
  forgetWalletMock: vi.fn(),
}));

vi.mock('@/lib/wallet', () => ({
  connectFreighter: connectFreighterMock,
  getWalletAddressSilent: getWalletAddressSilentMock,
  isWalletRemembered: isWalletRememberedMock,
  rememberWallet: rememberWalletMock,
  forgetWallet: forgetWalletMock,
}));

function WalletConsumer() {
  const { status, address, networkPassphrase, connect, disconnect } = useWallet();
  return (
    <>
      <p role="status" aria-label="Wallet status">
        {status}
      </p>
      {address && <p aria-label="Wallet address">{address}</p>}
      {networkPassphrase && <p aria-label="Wallet network">{networkPassphrase}</p>}
      <button type="button" onClick={() => void connect()}>
        Connect wallet
      </button>
      <button type="button" onClick={disconnect}>
        Disconnect wallet
      </button>
    </>
  );
}

describe('WalletProvider', () => {
  beforeEach(() => {
    connectFreighterMock.mockReset();
    getWalletAddressSilentMock.mockReset();
    isWalletRememberedMock.mockReset();
    rememberWalletMock.mockReset();
    forgetWalletMock.mockReset();

    // Default: not remembered, so silent reconnect does not run.
    isWalletRememberedMock.mockReturnValue(false);
    // Default: no current address.
    getWalletAddressSilentMock.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('transitions from idle to connecting to connected', async () => {
    let resolveConnection!: (state: WalletState) => void;
    connectFreighterMock.mockReturnValue(
      new Promise<WalletState>((resolve) => {
        resolveConnection = resolve;
      }),
    );
    render(
      <WalletProvider>
        <WalletConsumer />
      </WalletProvider>,
    );

    expect(screen.getByRole('status', { name: 'Wallet status' }).textContent).toBe('idle');
    fireEvent.click(screen.getByRole('button', { name: 'Connect wallet' }));
    expect(screen.getByRole('status', { name: 'Wallet status' }).textContent).toBe('connecting');

    await act(async () => {
      resolveConnection({
        status: 'connected',
        address: 'GABC1234XYZW5678',
        message: null,
        networkPassphrase: 'Test SDF Network ; September 2015',
      });
    });

    await waitFor(() => {
      expect(screen.getByRole('status', { name: 'Wallet status' }).textContent).toBe('connected');
    });
    expect(screen.getByLabelText('Wallet address').textContent).toBe('GABC1234XYZW5678');
    expect(screen.getByLabelText('Wallet network').textContent).toBe(
      'Test SDF Network ; September 2015',
    );
    expect(connectFreighterMock).toHaveBeenCalledTimes(1);
    // Connecting stores the remembered flag.
    expect(rememberWalletMock).toHaveBeenCalledTimes(1);
  });

  it('stays idle when isWalletRemembered is false (no silent reconnect)', async () => {
    isWalletRememberedMock.mockReturnValue(false);

    render(
      <WalletProvider>
        <WalletConsumer />
      </WalletProvider>,
    );

    // Give the mount effect time to run.
    await act(async () => {});

    expect(screen.getByRole('status', { name: 'Wallet status' }).textContent).toBe('idle');
    expect(connectFreighterMock).not.toHaveBeenCalled();
    expect(getWalletAddressSilentMock).not.toHaveBeenCalled();
  });

  it('silently reconnects when isWalletRemembered is true and Freighter still authorises', async () => {
    isWalletRememberedMock.mockReturnValue(true);
    getWalletAddressSilentMock.mockResolvedValue('GABC1234XYZW5678');
    connectFreighterMock.mockResolvedValue({
      status: 'connected',
      address: 'GABC1234XYZW5678',
      message: null,
      networkPassphrase: null,
    } satisfies WalletState);

    render(
      <WalletProvider>
        <WalletConsumer />
      </WalletProvider>,
    );

    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Wallet status' }).textContent).toBe('connected'),
    );
    expect(screen.getByLabelText('Wallet address').textContent).toBe('GABC1234XYZW5678');
    // Should not ask the user to approve (no prompt), so connectFreighter was used only once internally.
    expect(connectFreighterMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to idle (no banner) when remembered but Freighter denies on silent reconnect', async () => {
    isWalletRememberedMock.mockReturnValue(true);
    // getWalletAddressSilent returns an address but connectFreighter fails
    getWalletAddressSilentMock.mockResolvedValue('GABC1234XYZW5678');
    connectFreighterMock.mockResolvedValue({
      status: 'unavailable',
      address: null,
      message: 'Wallet could not be reached.',
    } satisfies WalletState);

    render(
      <WalletProvider>
        <WalletConsumer />
      </WalletProvider>,
    );

    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Wallet status' }).textContent).toBe('idle'),
    );
    // The remembered flag should have been cleared.
    expect(forgetWalletMock).toHaveBeenCalled();
    // No error banner — status is idle.
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('disconnect clears the remembered flag and resets to idle', async () => {
    // Start connected.
    isWalletRememberedMock.mockReturnValue(true);
    getWalletAddressSilentMock.mockResolvedValue('GABC1234XYZW5678');
    connectFreighterMock.mockResolvedValue({
      status: 'connected',
      address: 'GABC1234XYZW5678',
      message: null,
      networkPassphrase: null,
    } satisfies WalletState);

    render(
      <WalletProvider>
        <WalletConsumer />
      </WalletProvider>,
    );

    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Wallet status' }).textContent).toBe('connected'),
    );

    // Disconnect.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Disconnect wallet' }));
    });

    expect(screen.getByRole('status', { name: 'Wallet status' }).textContent).toBe('idle');
    expect(forgetWalletMock).toHaveBeenCalled();
  });

  it('updates address on account switch (visibility-aware watcher)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });

    // Start connected.
    isWalletRememberedMock.mockReturnValue(true);
    getWalletAddressSilentMock.mockResolvedValue('GADDR_OLD');
    connectFreighterMock.mockResolvedValue({
      status: 'connected',
      address: 'GADDR_OLD',
      message: null,
      networkPassphrase: null,
    } satisfies WalletState);

    render(
      <WalletProvider>
        <WalletConsumer />
      </WalletProvider>,
    );

    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Wallet status' }).textContent).toBe('connected'),
    );
    expect(screen.getByLabelText('Wallet address').textContent).toBe('GADDR_OLD');

    // Simulate an account switch in Freighter.
    getWalletAddressSilentMock.mockResolvedValue('GADDR_NEW');

    // Advance timer past the 3s polling interval.
    await act(async () => {
      vi.advanceTimersByTime(3_500);
      // Flush any pending microtasks (the async poll callback).
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(screen.getByLabelText('Wallet address').textContent).toBe('GADDR_NEW'),
    );
  });

  it('stops polling when the document becomes hidden', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });

    isWalletRememberedMock.mockReturnValue(true);
    getWalletAddressSilentMock.mockResolvedValue('GADDR_A');
    connectFreighterMock.mockResolvedValue({
      status: 'connected',
      address: 'GADDR_A',
      message: null,
      networkPassphrase: null,
    } satisfies WalletState);

    render(
      <WalletProvider>
        <WalletConsumer />
      </WalletProvider>,
    );

    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Wallet status' }).textContent).toBe('connected'),
    );

    const callsBefore = getWalletAddressSilentMock.mock.calls.length;

    // Simulate tab going hidden.
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    document.dispatchEvent(new Event('visibilitychange'));

    // Advance timer — should NOT trigger new address polls.
    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
    });

    // The mock call count should not have grown (polling stopped).
    expect(getWalletAddressSilentMock.mock.calls.length).toBe(callsBefore);

    // Restore.
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
  });

  it('throws when useWallet is used outside the provider', () => {
    function OutsideProvider() {
      useWallet();
      return null;
    }

    expect(() => render(<OutsideProvider />)).toThrow(
      'useWallet must be used inside WalletProvider',
    );
  });
});
