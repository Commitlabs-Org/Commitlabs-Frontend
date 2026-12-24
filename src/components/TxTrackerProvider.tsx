'use client';

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useNetwork } from '@/components/NetworkProvider';
import { subscribeStorage } from '@/lib/storage';
import {
  listPending,
  markSettled,
  TX_SETTLED_EVENT,
  TX_TRACKER_STORAGE_KEY,
  type TrackedTransaction,
} from '@/lib/soroban/tracker';

const TxTrackerContext = createContext<TrackedTransaction[]>([]);

export function TxTrackerProvider({ children }: { children: ReactNode }) {
  const { network, config } = useNetwork();
  const [transactions, setTransactions] = useState<TrackedTransaction[]>([]);

  useEffect(() => {
    const refresh = () => setTransactions(listPending());
    refresh();
    return subscribeStorage(TX_TRACKER_STORAGE_KEY, refresh);
  }, []);

  useEffect(() => {
    let stopped = false;
    let polling = false;

    const pollPending = async () => {
      if (polling) return;
      polling = true;
      try {
        const { rpc } = await import('@stellar/stellar-sdk');
        const server = new rpc.Server(config.sorobanRpcUrl);
        const entries = listPending(network);
        await Promise.all(
          entries.map(async (entry) => {
            try {
              const result = await server.getTransaction(entry.hash);
              if (result.status === 'SUCCESS') {
                markSettled(entry.hash, 'SUCCESS');
                if (entry.commitmentId && typeof window !== 'undefined') {
                  window.dispatchEvent(
                    new CustomEvent(TX_SETTLED_EVENT, {
                      detail: { commitmentId: entry.commitmentId, network: entry.network },
                    }),
                  );
                }
              } else if (result.status === 'FAILED') {
                markSettled(
                  entry.hash,
                  'FAILED',
                  result.resultXdr?.toXDR('base64') || `Transaction ${entry.hash} failed on chain.`,
                );
              }
            } catch (error) {
              console.error(`Unable to check pending transaction ${entry.hash}.`, error);
            }
          }),
        );
      } catch (error) {
        console.error('Unable to resume pending Soroban transactions.', error);
      } finally {
        polling = false;
      }
    };

    void pollPending();
    const timer = window.setInterval(() => {
      if (!stopped) void pollPending();
    }, 5_000);

    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [config.sorobanRpcUrl, network]);

  const value = useMemo(() => transactions, [transactions]);
  return <TxTrackerContext.Provider value={value}>{children}</TxTrackerContext.Provider>;
}

export function useTrackedTransactions(): TrackedTransaction[] {
  return useContext(TxTrackerContext);
}
