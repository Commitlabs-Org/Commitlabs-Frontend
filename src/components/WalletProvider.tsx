'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  connectFreighter,
  forgetWallet,
  getWalletAddressSilent,
  isWalletRemembered,
  rememberWallet,
  type WalletState,
} from '@/lib/wallet';

/** Polling interval for account-change detection (ms). */
const ACCOUNT_POLL_MS = 3_000;

interface Ctx extends WalletState {
  connect: () => Promise<void>;
  disconnect: () => void;
}

const WalletContext = createContext<Ctx | null>(null);

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<WalletState>({ status: 'idle', address: null, message: null });
  const isMountedRef = useRef(true);

  // ── Silent reconnect on mount ──────────────────────────────────────────────
  useEffect(() => {
    isMountedRef.current = true;

    if (!isWalletRemembered()) return;

    let cancelled = false;

    async function tryReconnect() {
      const address = await getWalletAddressSilent();
      if (cancelled || !isMountedRef.current) return;
      if (address) {
        // Freighter is still authorised; bring up the full connected state.
        const freshState = await connectFreighter();
        if (cancelled || !isMountedRef.current) return;
        if (freshState.status === 'connected') {
          setState(freshState);
        } else {
          // Freighter denied silently — fall back to idle, no error banner.
          forgetWallet();
          setState({ status: 'idle', address: null, message: null });
        }
      } else {
        // Freighter returned no address (locked / revoked) — fall back silently.
        forgetWallet();
      }
    }

    void tryReconnect();

    return () => {
      cancelled = true;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Visibility-aware account watcher ──────────────────────────────────────
  useEffect(() => {
    // Only poll while connected; idle/unavailable/error states don't need it.
    if (state.status !== 'connected') return;

    let intervalId: number | undefined;

    function startPolling() {
      if (intervalId !== undefined) return;
      intervalId = window.setInterval(async () => {
        const freshAddress = await getWalletAddressSilent();
        if (!isMountedRef.current) return;
        // null means Freighter is now locked — treat as disconnect.
        if (freshAddress === null) {
          forgetWallet();
          setState({ status: 'idle', address: null, message: null });
          return;
        }
        setState((prev) => {
          if (prev.address !== null && freshAddress !== prev.address) {
            return { ...prev, address: freshAddress };
          }
          return prev;
        });
      }, ACCOUNT_POLL_MS);
    }

    function stopPolling() {
      if (intervalId !== undefined) {
        window.clearInterval(intervalId);
        intervalId = undefined;
      }
    }

    function onVisibilityChange() {
      if (document.visibilityState === 'visible') {
        startPolling();
      } else {
        stopPolling();
      }
    }

    if (document.visibilityState === 'visible') {
      startPolling();
    }
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      stopPolling();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [state.status]);

  // ── Unmount guard ──────────────────────────────────────────────────────────
  useEffect(() => {
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const connect = useCallback(async () => {
    setState({ status: 'connecting', address: null, message: null });
    const nextState = await connectFreighter();
    setState(nextState);
    if (nextState.status === 'connected') {
      rememberWallet();
    }
  }, []);

  const disconnect = useCallback(() => {
    forgetWallet();
    setState({ status: 'idle', address: null, message: null });
  }, []);

  const value = useMemo(() => ({ ...state, connect, disconnect }), [state, connect, disconnect]);
  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function useWallet(): Ctx {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error('useWallet must be used inside WalletProvider');
  return ctx;
}
