'use client';

import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatAmount, penaltyOf } from '@/lib/amount';
import {
  effectiveStatus,
  fmt,
  fmtUnits,
  loadCommitments,
  maturityOf,
  progressOf,
  projectedYield,
  resetCommitments,
  sampleCommitments,
  saveCommitments,
  specFor,
  subscribeCommitments,
  type Commitment,
} from '@/lib/commitments';
import { PartialExitDialog } from '@/components/PartialExitDialog';
const ConfirmDialog = dynamic(() =>
  import('@/components/ConfirmDialog').then((module) => module.ConfirmDialog),
);
const DisputeDialog = dynamic(() =>
  import('@/components/DisputeDialog').then((module) => module.DisputeDialog),
);
import { useWallet } from '@/components/WalletProvider';
import { useProtocolStatus } from '@/components/ProtocolStatusProvider';
import {
  COVERAGE_WARNING_MESSAGE,
  getActionPauseReason,
  isActionBlocked,
  isPayoutUncovered,
} from '@/lib/soroban/protocol-policy';
import { useProtocolParams } from '@/lib/protocol';
import { CONTRACT_ERRORS, EscrowErrorCode, TxError } from '@/lib/soroban/errors';
import { YieldCoverageChip } from '@/components/YieldCoverageChip';
import { fetchXlmBalance } from '@/lib/wallet';
import { shortAddress } from '@/lib/format';
import type { DecodedEscrowEvent } from '@/lib/soroban/events';
import type { IncomingTransferOffer } from '@/lib/soroban/escrow';
import { DISPUTE_CATEGORY_LABELS, type DisputeRecord } from '@/lib/soroban/dispute';
import { explorerTx } from '@/lib/config';
import { useNetwork } from '@/components/NetworkProvider';
import { InlineError } from '@/components/InlineError';
import { Skeleton } from '@/components/Skeleton';
import { TxErrorNotice } from '@/components/TxErrorNotice';
import DashboardLoading from './loading';

interface Notice {
  message: string;
  canReset: boolean;
}

interface ExitSuccessNotice {
  commitmentId: string;
  asset: string;
  exitAmount: bigint;
  penaltyAmount: bigint;
  transactionHash: string;
}

interface SettlementSuccessNotice {
  commitmentId: string;
  asset: string;
  settlementAmount: bigint;
  transactionHash: string;
}

type PendingAction = { kind: 'exit' | 'remove' | 'fund' | 'cancel'; id: string };

const WEEK_MS = 7 * 86_400_000;

function formatTransferCountdown(target: Date, from: number): string {
  const diffMs = target.getTime() - from;
  if (diffMs <= 0) return 'Expired';
  const totalSeconds = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

// Single source for the preview numbers shown in the exit dialog.
function exitBreakdown(c: Commitment, gracePeriodSeconds = 0, now = Date.now()) {
  const principal = BigInt(c.amount);
  const inGracePeriod =
    gracePeriodSeconds > 0 && now <= c.createdAt + gracePeriodSeconds * 1000;
  const penaltyAmount = inGracePeriod ? 0n : penaltyOf(principal, c.penalty);
  return {
    principal,
    penaltyPct: inGracePeriod ? 0 : c.penalty,
    penaltyAmount,
    returned: principal - penaltyAmount,
    inGracePeriod,
  };
}

type BalanceState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'success'; balance: string }
  | { status: 'unfunded'; friendbotUrl: string }
  | { status: 'error'; message: string };

export default function DashboardPage() {
  const { config: networkConfig } = useNetwork();
  const { status, address } = useWallet();
  const protocolStatus = useProtocolStatus();
  const { params: protocolParams } = useProtocolParams();
  const gracePeriodSeconds = protocolParams.gracePeriodSeconds;
  const isPaused = protocolStatus.status === 'ok' && protocolStatus.paused;
  const exitBlocked = isActionBlocked('early_exit', isPaused);
  const exitPauseReason = getActionPauseReason('early_exit', isPaused);
  const fundBlocked = isActionBlocked('fund_escrow', isPaused);
  const [list, setList] = useState<Commitment[] | null>(null);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [exitPending, setExitPending] = useState(false);
  const [exitError, setExitError] = useState<unknown>(null);
  const [exitResult, setExitResult] = useState<ExitSuccessNotice | null>(null);
  const [fundPending, setFundPending] = useState(false);
  const [fundError, setFundError] = useState<unknown>(null);
  const [cancelPending, setCancelPending] = useState(false);
  const [cancelError, setCancelError] = useState<unknown>(null);
  const [now, setNow] = useState(Date.now());
  const [settlingIds, setSettlingIds] = useState<ReadonlySet<string>>(new Set());
  const [settleError, setSettleError] = useState<unknown>(null);
  const [settleResult, setSettleResult] = useState<SettlementSuccessNotice | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [recentEvents, setRecentEvents] = useState<DecodedEscrowEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [balanceState, setBalanceState] = useState<BalanceState>({ status: 'idle' });
  const [disputeDialog, setDisputeDialog] = useState<Commitment | null>(null);
  const [partialExitDialog, setPartialExitDialog] = useState<Commitment | null>(null);
  const [disputeRecords, setDisputeRecords] = useState<Record<string, DisputeRecord>>({});
  const [disputeError, setDisputeError] = useState<unknown>(null);
  const [incomingTransfers, setIncomingTransfers] = useState<IncomingTransferOffer[]>([]);
  const [incomingLoading, setIncomingLoading] = useState(false);
  const [acceptOfferTarget, setAcceptOfferTarget] = useState<IncomingTransferOffer | null>(null);
  const [acceptPending, setAcceptPending] = useState(false);
  const [acceptError, setAcceptError] = useState<unknown>(null);
  const syncRequest = useRef(0);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  const reload = useCallback(() => {
    const result = loadCommitments();
    setList(result.items);

    const messages: string[] = [];
    let canReset = false;
    if (result.corrupt) {
      messages.push('Some saved commitments could not be read and were discarded.');
      canReset = true;
    } else if (result.dropped > 0) {
      messages.push(
        `${result.dropped} saved commitment${result.dropped === 1 ? '' : 's'} could not be validated and ${result.dropped === 1 ? 'was' : 'were'} skipped.`,
      );
      canReset = true;
    }
    if (result.storageUnavailable) {
      messages.push('Browser storage is unavailable, so changes are kept only for this session.');
    }
    setNotice(messages.length ? { message: messages.join(' '), canReset } : null);
  }, []);

  const loadBalance = useCallback((addr: string, signal?: AbortSignal) => {
    setBalanceState({ status: 'loading' });
    fetchXlmBalance(addr, { signal })
      .then((res) => {
        if (signal?.aborted) return;
        if (res.status === 'success') {
          setBalanceState({ status: 'success', balance: res.balance });
        } else if (res.status === 'unfunded') {
          setBalanceState({ status: 'unfunded', friendbotUrl: res.friendbotUrl });
        } else {
          setBalanceState({ status: 'error', message: res.message });
        }
      })
      .catch((_err) => {
        if (signal?.aborted) return;
        setBalanceState({ status: 'error', message: "Couldn't load balance" });
      });
  }, []);

  useEffect(() => {
    if (!address || status !== 'connected') {
      setBalanceState({ status: 'idle' });
      return;
    }

    const controller = new AbortController();
    loadBalance(address, controller.signal);

    return () => {
      controller.abort();
    };
  }, [address, status, loadBalance]);

  const handleRetryBalance = () => {
    if (address) {
      loadBalance(address);
    }
  };

  useEffect(() => {
    reload();
    return subscribeCommitments(reload);
  }, [reload]);

  const syncChain = useCallback(
    async (refresh = false) => {
      if (!address || status !== 'connected') return;
      const request = ++syncRequest.current;
      const local = loadCommitments().items;
      if (!refresh) {
        setList(local);
        setLastSyncedAt(null);
      }
      setSyncing(true);
      setSyncError(null);
      try {
        const { mergeCommitments, syncOwnerCommitments } = await import('@/lib/soroban/sync');
        const result = await syncOwnerCommitments(address, { refresh });
        if (request !== syncRequest.current) return;
        setList(mergeCommitments(local, result.commitments));
        setLastSyncedAt(result.syncedAt);
      } catch (err) {
        if (request !== syncRequest.current) return;
        setList(local);
        const detail = err instanceof Error ? ` ${err.message}` : '';
        setSyncError(`Couldn't sync on-chain commitments.${detail} Showing saved commitments.`);
      } finally {
        if (request === syncRequest.current) setSyncing(false);
      }
    },
    [address, status],
  );

  useEffect(() => {
    if (address && status === 'connected') {
      void syncChain();
    } else {
      syncRequest.current += 1;
      setSyncing(false);
      setSyncError(null);
      setLastSyncedAt(null);
    }
  }, [address, status, syncChain]);

  const isDemoMode = Boolean(list && list.length > 0 && list.every((c) => c.demo));

  const loadIncomingTransfers = useCallback(async () => {
    if (!address || status !== 'connected' || isDemoMode) {
      setIncomingTransfers([]);
      setIncomingLoading(false);
      return;
    }
    setIncomingLoading(true);
    try {
      const { listIncomingTransfers } = await import('@/lib/soroban/escrow');
      const offers = await listIncomingTransfers(address);
      setIncomingTransfers(offers);
    } catch {
      setIncomingTransfers([]);
    } finally {
      setIncomingLoading(false);
    }
  }, [address, status, isDemoMode]);

  useEffect(() => {
    void loadIncomingTransfers();
  }, [loadIncomingTransfers]);

  const handleConfirmAcceptTransfer = async () => {
    if (!address || !acceptOfferTarget) return;
    setAcceptPending(true);
    setAcceptError(null);
    try {
      const { acceptTransfer } = await import('@/lib/soroban/escrow');
      await acceptTransfer({
        commitmentId: acceptOfferTarget.id,
        caller: address,
      });
      setIncomingTransfers((prev) => prev.filter((item) => item.id !== acceptOfferTarget.id));
      setAnnouncement(`Accepted ownership transfer for commitment #${acceptOfferTarget.id}.`);
      setAcceptOfferTarget(null);
      void syncChain(true);
    } catch (err) {
      setAcceptError(err);
      setAcceptOfferTarget(null);
    } finally {
      setAcceptPending(false);
    }
  };

  useEffect(() => {
    if (address) {
      setEventsLoading(true);
      setEventsError(null);
      // Load the Soroban RPC client lazily so stellar-sdk stays out of the
      // dashboard's first-load bundle (see performance-budgets.json).
      import('@/lib/soroban/events')
        .then(({ fetchEscrowEvents }) =>
          fetchEscrowEvents({
            limit: 5,
            filters: { owner: address },
          }),
        )
        .then((res) => setRecentEvents(res.events))
        .catch((err) => setEventsError(err?.message || 'Failed to load activity'))
        .finally(() => setEventsLoading(false));
    } else {
      setRecentEvents([]);
    }
  }, [address]);

  useEffect(() => {
    if (!address || list === null) return;
    const pending = new Map<string, Promise<void>>();
    for (const c of list) {
      const st = effectiveStatus(c);
      if (
        (st === 'disputed' || st === 'violated') &&
        !disputeRecords[c.id] &&
        !pending.has(c.id)
      ) {
        pending.set(
          c.id,
          (async () => {
            try {
              // Loaded on demand so stellar-sdk stays out of the dashboard's first-load bundle.
              const { getDispute } = await import('@/lib/soroban/escrow');
              const record = await getDispute(c.id, address ?? undefined);
              if (record) {
                setDisputeRecords((prev) => ({ ...prev, [c.id]: record }));
              }
            } catch {
              // Swallow read failures: the frozen state is still informative
              // without the dispute record.
            }
          })(),
        );
      }
    }
  }, [list, address, disputeRecords]);

  function update(id: string, patch: Partial<Commitment>) {
    setList((prev) => {
      const next = (prev ?? []).map((c) => (c.id === id ? { ...c, ...patch } : c));
      saveCommitments(next);
      return next;
    });
  }

  function remove(id: string) {
    setList((prev) => {
      const next = (prev ?? []).filter((c) => c.id !== id);
      saveCommitments(next);
      return next;
    });
  }

  function loadSamples() {
    saveCommitments([...(list ?? []), ...sampleCommitments()]);
    reload();
  }

  function resetStorage() {
    resetCommitments();
    reload();
  }

  async function confirmPending() {
    if (!pending) return;
    const c = (list ?? []).find((x) => x.id === pending.id);
    if (!c) {
      setPending(null);
      return;
    }

    if (pending.kind === 'remove') {
      setPending(null);
      remove(c.id);
      setAnnouncement(`Commitment ${c.id} removed`);
      return;
    }

    if (pending.kind === 'fund') {
      if (
        fundBlocked ||
        !address ||
        c.owner !== address ||
        !/^\d+$/.test(c.id) ||
        c.demo ||
        Date.now() > c.createdAt + WEEK_MS
      ) {
        setPending(null);
        setFundError(
          new TxError(
            'failed',
            fundBlocked
              ? getActionPauseReason('fund_escrow', isPaused) ?? 'Funding is temporarily paused.'
              : Date.now() > c.createdAt + WEEK_MS
                ? 'The funding window has expired.'
                : !address || c.owner !== address
                  ? 'Connect the wallet that owns this commitment to fund it.'
                  : 'This commitment cannot be funded on-chain.',
          ),
        );
        return;
      }

      setFundPending(true);
      setFundError(null);
      try {
        const { fundCommitment } = await import('@/lib/soroban/create');
        const result = await fundCommitment({ commitmentId: c.id, owner: address });
        update(c.id, {
          status: 'active',
          txHash: result.txHash ?? c.txHash,
        });
        setPending(null);
        setAnnouncement(`Commitment ${c.id} funded`);
      } catch (err) {
        setFundError(err);
        setPending(null);
      } finally {
        setFundPending(false);
      }
      return;
    }

    if (pending.kind === 'cancel') {
      const expired = Date.now() > c.createdAt + WEEK_MS;
      const cancelBlocked = isActionBlocked('cancel_commitment', isPaused && !expired);
      if (
        cancelBlocked ||
        !address ||
        !/^\d+$/.test(c.id) ||
        c.demo ||
        (!expired && c.owner !== address)
      ) {
        setPending(null);
        setCancelError(
          new TxError(
            'failed',
            cancelBlocked
              ? getActionPauseReason('cancel_commitment', true) ?? 'Cancellation is temporarily paused.'
              : !address
                ? 'Connect a wallet to cancel this commitment.'
                : !expired && c.owner !== address
                  ? 'Connect the wallet that owns this commitment to cancel it.'
                  : 'This commitment cannot be cancelled on-chain.',
          ),
        );
        return;
      }

      setCancelPending(true);
      setCancelError(null);
      try {
        const { cancelCommitment } = await import('@/lib/soroban/escrow');
        await cancelCommitment({ commitmentId: c.id, caller: address });
        update(c.id, { status: 'exited', cancelled: true });
        setPending(null);
        setAnnouncement(`Unfunded commitment ${c.id} cancelled`);
      } catch (err) {
        setCancelError(err);
        setPending(null);
      } finally {
        setCancelPending(false);
      }
      return;
    }

    if (exitBlocked) {
      setPending(null);
      return;
    }

    const isOnChain = !c.demo && /^\d+$/.test(c.id);
    if (!isOnChain) {
      setPending(null);
      update(c.id, { status: 'exited' });
      setAnnouncement(`Commitment ${c.id} exited early`);
      return;
    }

    if (!address) {
      setPending(null);
      setExitError(new TxError('failed', 'Connect your wallet to exit this commitment on-chain.'));
      return;
    }

    setExitPending(true);
    setExitError(null);
    try {
      const { earlyExitCommitment } = await import('@/lib/soroban/escrow');
      const result = await earlyExitCommitment({ commitmentId: c.id, caller: address });
      update(c.id, {
        status: 'exited',
        exitAmount: result.exitAmount.toString(),
        exitPenaltyAmount: result.penaltyAmount.toString(),
        exitTxHash: result.transactionHash,
      });
      setPending(null);
      setExitResult({
        commitmentId: c.id,
        asset: c.asset,
        exitAmount: result.exitAmount,
        penaltyAmount: result.penaltyAmount,
        transactionHash: result.transactionHash,
      });
      setAnnouncement(
        `Commitment ${c.id} exited early: ${formatAmount(result.exitAmount)} ${c.asset} returned, ${formatAmount(result.penaltyAmount)} ${c.asset} penalty paid`,
      );
    } catch (err) {
      setExitError(err);
      setPending(null);
    } finally {
      setExitPending(false);
    }
  }

  async function handleSettle(c: Commitment) {
    setSettleError(null);

    const isOnChain = !c.demo && /^\d+$/.test(c.id);
    if (!isOnChain) {
      update(c.id, { status: 'settled' });
      setAnnouncement(`Commitment ${c.id} settled`);
      return;
    }

    const accruedYield = BigInt(c.accrued_yield ?? c.accruedYield ?? projectedYield(c));
    if (
      protocolStatus.status === 'ok' &&
      isPayoutUncovered(accruedYield, protocolStatus.yieldPool)
    ) {
      const contractError = CONTRACT_ERRORS[EscrowErrorCode.InsufficientYieldPool];
      setSettleError(
        new TxError('contract', COVERAGE_WARNING_MESSAGE, {
          code: EscrowErrorCode.InsufficientYieldPool,
          hint: contractError.hint,
        }),
      );
      setAnnouncement(`Commitment ${c.id} was not settled. ${COVERAGE_WARNING_MESSAGE}`);
      return;
    }

    if (!address || c.owner !== address) {
      setSettleError(
        new TxError('rejected', 'Connect the wallet that owns this commitment to settle it.'),
      );
      setAnnouncement(`Commitment ${c.id} was not settled. Connect the owner wallet.`);
      return;
    }

    setSettlingIds((prev) => new Set(prev).add(c.id));
    try {
      const { settleCommitment } = await import('@/lib/soroban/escrow');
      const result = await settleCommitment({ commitmentId: c.id, caller: address });
      update(c.id, {
        status: 'settled',
        settlementAmount: result.settlementAmount.toString(),
        settlementTxHash: result.transactionHash,
      });
      setSettleResult({
        commitmentId: c.id,
        asset: c.asset,
        settlementAmount: result.settlementAmount,
        transactionHash: result.transactionHash,
      });
      setAnnouncement(
        `Commitment ${c.id} settled: ${formatAmount(result.settlementAmount)} ${c.asset} paid`,
      );
    } catch (err) {
      setSettleError(err);
      setAnnouncement(`Commitment ${c.id} was not settled.`);
    } finally {
      setSettlingIds((prev) => {
        const next = new Set(prev);
        next.delete(c.id);
        return next;
      });
    }
  }

  function handleReportProblem(c: Commitment) {
    setDisputeError(null);
    setDisputeDialog(c);
  }

  async function handleDisputeOpened(c: Commitment) {
    setDisputeDialog(null);
    setDisputeError(null);
    try {
      update(c.id, { status: 'disputed' });
      setAnnouncement(`Commitment ${c.id} is now disputed — funds are frozen until resolved.`);
      const { getDispute } = await import('@/lib/soroban/escrow');
      const record = await getDispute(c.id, address ?? undefined);
      if (record) {
        setDisputeRecords((prev) => ({ ...prev, [c.id]: record }));
      }
    } catch (err) {
      setDisputeError(err);
    }
  }

  async function handlePartialExit(updated: Commitment) {
    setPartialExitDialog(null);
    let refreshed = updated;
    if (address && /^\d+$/.test(updated.id)) {
      try {
        const { getCommitment } = await import('@/lib/soroban/read');
        const onChain = await getCommitment(updated.id);
        refreshed = {
          ...updated,
          amount: onChain.amount.toString(),
          accrued_yield: onChain.accruedYield.toString(),
          status: onChain.amount === 0n ? 'exited' : updated.status,
        };
      } catch {
        // Keep the exact amount calculated from the successful transaction when
        // the follow-up read is temporarily unavailable.
      }
    }
    update(updated.id, refreshed);
    setAnnouncement(`Commitment ${updated.id} partial exit confirmed`);
  }

  if (!list) return <DashboardLoading />;

  const target = pending ? list.find((c) => c.id === pending.id) : undefined;
  const breakdown = target ? exitBreakdown(target, gracePeriodSeconds) : null;

  const live = list.filter((c) => ['active', 'matured'].includes(effectiveStatus(c)));
  const frozen = list.filter((c) => effectiveStatus(c) === 'disputed' || effectiveStatus(c) === 'violated');
  const pendingFunding = list.filter((c) => effectiveStatus(c) === 'pending_funding');
  const locked = [...live, ...frozen].reduce((s, c) => s + BigInt(c.amount), 0n);
  const yieldTotal = [...live, ...frozen].reduce((s, c) => s + projectedYield(c), 0n);
  const matured = list.filter((c) => effectiveStatus(c) === 'matured').length;

  return (
    <section className="container page">
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
      <div className="row between wrap">
        <h1>Dashboard</h1>
        <Link href="/create" className="btn btn-primary">
          New commitment
        </Link>
      </div>

      {notice && (
        <div className="notice" role="status">
          <div className="row between wrap">
            <span>{notice.message}</span>
            {notice.canReset && (
              <button className="btn btn-ghost" onClick={resetStorage}>
                Reset demo data
              </button>
            )}
          </div>
        </div>
      )}

      <div className="grid4">
        <div className="card metric">
          <span className="muted">Active commitments</span>
          <b>{live.length}</b>
        </div>
        <div className="card metric">
          <span className="muted">Pending funding</span>
          <b>{pendingFunding.length}</b>
        </div>
        {frozen.length > 0 && (
          <div className="card metric" style={{ borderColor: 'var(--warn)' }}>
            <span className="muted" style={{ color: 'var(--warn)' }}>Frozen commitments</span>
            <b style={{ color: 'var(--warn)' }}>{frozen.length}</b>
          </div>
        )}
        <div className="card metric">
          <span className="muted">Total locked</span>
          <b>{fmtUnits(locked)}</b>
        </div>
        <div className="card metric">
          <span className="muted">Projected yield</span>
          <b>{fmtUnits(yieldTotal)}</b>
        </div>
        <div className="card metric">
          <span className="muted">{status === 'connected' ? `Wallet XLM (${networkConfig.networkDetails.label.toLowerCase()})` : 'Ready to settle'}</span>
          {status === 'connected' ? (
            balanceState.status === 'loading' ? (
              <Skeleton width="110px" height="32px" style={{ marginTop: '4px' }} />
            ) : balanceState.status === 'success' ? (
              <b>{fmt(Number(balanceState.balance))}</b>
            ) : balanceState.status === 'unfunded' ? (
              <div className="stack" style={{ gap: '4px', marginTop: '4px' }}>
                <b style={{ fontSize: '1rem', color: 'var(--warn)' }}>Account not funded</b>
                <a
                  href={balanceState.friendbotUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="friendbot-link"
                >
                  Fund via Friendbot &rarr;
                </a>
              </div>
            ) : balanceState.status === 'error' ? (
              <div style={{ marginTop: '6px' }}>
                <InlineError
                  message="Couldn't load balance"
                  onRetry={handleRetryBalance}
                />
              </div>
            ) : (
              <b>n/a</b>
            )
          ) : (
            <b>{matured}</b>
          )}
        </div>
      </div>

      <div className="row between wrap mt">
        <h2>Your commitments</h2>
        {address && status === 'connected' && (
          <div className="row wrap" style={{ alignItems: 'center', gap: '10px' }}>
            {lastSyncedAt !== null && (
              <span className="muted small">
                Last synced {new Date(lastSyncedAt).toLocaleString()}
              </span>
            )}
            <button
              className="btn btn-ghost"
              onClick={() => void syncChain(true)}
              disabled={syncing}
            >
              {syncing ? 'Syncing...' : 'Refresh chain data'}
            </button>
          </div>
        )}
      </div>
      {syncError && (
        <InlineError
          message={syncError}
          onRetry={() => void syncChain(true)}
          retryLabel="Retry sync"
        />
      )}
      {list.length === 0 ? (
        <div className="card center">
          <p className="muted">No commitments yet.</p>
          <div className="row center-row">
            <Link href="/create" className="btn btn-primary">
              Create your first
            </Link>
            <button className="btn btn-ghost" onClick={loadSamples}>
              Load sample commitments
            </button>
          </div>
        </div>
      ) : (
        <div className="stack">
          {list.map((c) => {
            const st = effectiveStatus(c);
            const record = disputeRecords[c.id];
            const pct = Math.round(progressOf(c) * 100);
            const shown = st === 'settled' || st === 'exited' ? 100 : pct;
            const left = Math.max(0, Math.ceil((maturityOf(c) - Date.now()) / 86_400_000));
            const fundingDeadline = c.createdAt + WEEK_MS;
            const fundingExpired = now > fundingDeadline;
            const fundingHoursLeft = Math.max(0, Math.floor((fundingDeadline - now) / 3_600_000));
            const fundingDays = Math.floor(fundingHoursLeft / 24);
            const fundingHours = fundingHoursLeft % 24;
            const frozen = st === 'disputed' || st === 'violated';
            const ownerIsConnected = !!address && c.owner === address;
            const cancelBlocked = isActionBlocked('cancel_commitment', isPaused && !fundingExpired);
            const cancelPauseReason = getActionPauseReason(
              'cancel_commitment',
              isPaused && !fundingExpired,
            );
            const isNearOrMatured =
              st === 'matured' ||
              (st === 'active' && maturityOf(c) - Date.now() <= WEEK_MS);
            const isOnChain = !c.demo;
            const canManagePending = isOnChain && /^\d+$/.test(c.id);
            const accruedYield = BigInt(c.accrued_yield ?? c.accruedYield ?? projectedYield(c));
            const payoutUncovered =
              isOnChain &&
              protocolStatus.status === 'ok' &&
              isPayoutUncovered(accruedYield, protocolStatus.yieldPool);
            const showCoverageWarning = isNearOrMatured && payoutUncovered;
            const settleBlocked = st === 'matured' && /^\d+$/.test(c.id) && payoutUncovered;

            return (
              <article className="card commit" key={c.id}>
                <div className="row between wrap">
                  <div>
                    <h3>
                      {fmtUnits(BigInt(c.amount))} {c.asset}{' '}
                      <span className={`badge ${st}`}>
                        {st === 'pending_funding' ? 'Pending funding' : st}
                      </span>
                      {c.demo && <span className="badge demo">demo</span>}
                    </h3>
                    <p className="muted small">
                      {/^\d+$/.test(c.id) ? (
                        <Link
                          href={`/commitments/${c.id}`}
                          className="link"
                          title={`View on-chain commitment #${c.id}`}
                        >
                          #{c.id}
                        </Link>
                      ) : (
                        <span>{c.id}</span>
                      )}{' '}
                      &middot; {specFor(c.type).name} &middot; {c.apy}% APY &middot; max
                      loss {c.maxLoss}%
                    </p>
                    {frozen && record && (
                      <p className="muted small">
                        Reported by {shortAddress(record.disputedBy)} on{' '}
                        {new Date(record.disputedAt).toLocaleDateString()}{' '}
                        — {DISPUTE_CATEGORY_LABELS[record.reasonCategory]}.
                      </p>
                    )}
                    {frozen && !record && (
                      <p className="muted small">
                        Funds are frozen. Loading the dispute record...
                      </p>
                    )}
                    {showCoverageWarning && (
                      <YieldCoverageChip
                        accruedYield={accruedYield}
                        yieldPool={protocolStatus.yieldPool}
                      />
                    )}
                  </div>
                  <div className="row wrap" style={{ alignItems: 'center', gap: '8px' }}>
                    {!frozen && st === 'matured' && (
                      <div className="row wrap" style={{ alignItems: 'center', gap: '8px' }}>
                        <button
                          className="btn btn-primary"
                          disabled={settlingIds.has(c.id) || settleBlocked}
                          title={settleBlocked ? COVERAGE_WARNING_MESSAGE : undefined}
                          onClick={() => void handleSettle(c)}
                        >
                          {settlingIds.has(c.id) ? 'Settling...' : 'Settle'}
                        </button>
                        {settleBlocked && (
                          <span className="err small" role="status">
                            {COVERAGE_WARNING_MESSAGE}
                          </span>
                        )}
                      </div>
                    )}
                    {!frozen && st === 'pending_funding' && (
                      <div className="row wrap" style={{ alignItems: 'center', gap: '8px' }}>
                        {!fundingExpired && (
                          <button
                            className="btn btn-primary"
                            disabled={fundBlocked || !canManagePending || !ownerIsConnected}
                            title={
                              fundBlocked
                                ? getActionPauseReason('fund_escrow', isPaused)
                                : !canManagePending
                                  ? 'Only on-chain commitments can be funded.'
                                  : !ownerIsConnected
                                    ? 'Connect the wallet that owns this commitment to fund it.'
                                    : undefined
                            }
                            onClick={() => {
                              setFundError(null);
                              setPending({ kind: 'fund', id: c.id });
                            }}
                          >
                            Fund now
                          </button>
                        )}
                        <button
                          className="btn btn-ghost"
                          disabled={
                            cancelBlocked ||
                            !address ||
                            !canManagePending ||
                            (!fundingExpired && !ownerIsConnected)
                          }
                          title={
                            cancelBlocked
                              ? cancelPauseReason
                              : !canManagePending
                                ? 'Only on-chain commitments can be cancelled.'
                                : !address
                                  ? 'Connect a wallet to cancel this commitment.'
                                  : !fundingExpired && !ownerIsConnected
                                    ? 'Only the owner can cancel before the funding window expires.'
                                    : undefined
                          }
                          onClick={() => {
                            setCancelError(null);
                            setPending({ kind: 'cancel', id: c.id });
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                    {!frozen && st === 'active' && (
                      <div className="row wrap" style={{ alignItems: 'center', gap: '8px' }}>
                        <button
                          className="btn btn-ghost"
                          disabled={exitBlocked}
                          title={exitBlocked ? exitPauseReason : undefined}
                          onClick={() => {
                            setExitError(null);
                            setPending({ kind: 'exit', id: c.id });
                          }}
                        >
                          Early exit
                        </button>
                        {exitBlocked && (
                          <span className="err small" role="status">
                            {exitPauseReason}
                          </span>
                        )}
                        {isOnChain && /^\d+$/.test(c.id) && ownerIsConnected && (
                          <button
                            className="btn btn-ghost"
                            disabled={isActionBlocked('refund_partial', isPaused)}
                            title={
                              isActionBlocked('refund_partial', isPaused)
                                ? getActionPauseReason('refund_partial', isPaused)
                                : undefined
                            }
                            onClick={() => setPartialExitDialog(c)}
                          >
                            Partial exit
                          </button>
                        )}
                      </div>
                    )}
                    {!frozen && (st === 'active' || st === 'matured') && (
                      <button
                        className="btn btn-ghost"
                        disabled={!ownerIsConnected || !address}
                        onClick={() => handleReportProblem(c)}
                      >
                        Report a problem
                      </button>
                    )}
                    {(st === 'settled' || st === 'exited') && (
                      <button
                        className="btn btn-ghost"
                        onClick={() => setPending({ kind: 'remove', id: c.id })}
                      >
                        Remove
                      </button>
                    )}
                    {frozen && (
                      <button
                        className="btn btn-ghost"
                        disabled
                        title="Funds are frozen until an operator resolves the dispute."
                      >
                        Frozen
                      </button>
                    )}
                  </div>
                </div>
                {st !== 'pending_funding' && (
                  <div
                    className="bar"
                    role="progressbar"
                    aria-label={`Lock progress for ${c.id}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={shown}
                    aria-valuetext={
                      st === 'active'
                        ? `${pct}% elapsed, ${left} day${left === 1 ? '' : 's'} left`
                        : st === 'matured'
                          ? '100% elapsed, matured'
                          : st === 'settled'
                            ? 'Settled'
                            : st === 'disputed'
                              ? 'Frozen — disputed, pending operator resolution'
                              : st === 'violated'
                                ? 'Frozen — violated, pending operator resolution'
                                : c.cancelled
                                  ? 'Cancelled before funding'
                                  : 'Exited early'
                    }
                  >
                    <div style={{ width: `${shown}%` }} />
                  </div>
                )}
                <p className="muted small">
                  {st === 'pending_funding'
                    ? fundingExpired
                      ? 'Funding window expired'
                      : `Fund within ${fundingDays}d ${fundingHours}h`
                    : st === 'active'
                      ? `${pct}% elapsed, ${left} day${left === 1 ? '' : 's'} to maturity`
                      : st === 'matured'
                        ? `Matured. Projected payout ${formatAmount(BigInt(c.amount) + projectedYield(c))} ${c.asset}`
                        : st === 'settled'
                          ? c.settlementAmount !== undefined ? (
                            <>
                              Settled with {formatAmount(BigInt(c.settlementAmount))} {c.asset} paid
                              {c.settlementTxHash && (
                                <>
                                  {' '}
                                  &middot;{' '}
                                  <a
                                    href={explorerTx(c.settlementTxHash)}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="link"
                                  >
                                    View transaction
                                  </a>
                                </>
                              )}
                            </>
                          ) : (
                            `Settled with ${formatAmount(projectedYield(c))} ${c.asset} yield`
                          )
                          : st === 'disputed' || st === 'violated'
                            ? `Frozen. Only the operator can release or refund the funds after resolving the dispute.`
                            : c.cancelled
                              ? 'Cancelled before funding.'
                              : c.exitPenaltyAmount !== undefined
                                ? (
                                <>
                                  Exited early,{' '}
                                  {c.exitAmount !== undefined
                                    ? `${formatAmount(BigInt(c.exitAmount))} ${c.asset} returned, `
                                    : ''}
                                  {formatAmount(BigInt(c.exitPenaltyAmount))} {c.asset} penalty paid
                                  {c.exitTxHash && (
                                    <>
                                      {' '}
                                      &middot;{' '}
                                      <a
                                        href={explorerTx(c.exitTxHash)}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="link"
                                      >
                                        View transaction
                                      </a>
                                    </>
                                  )}
                                </>
                                    )
                                  : `Exited early, ${formatAmount(exitBreakdown(c, gracePeriodSeconds).penaltyAmount)} ${c.asset} penalty paid`}
                </p>
              </article>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={!!pending && !!target}
        title={
          pending?.kind === 'exit'
            ? 'Exit early?'
            : pending?.kind === 'fund'
              ? 'Fund commitment?'
              : pending?.kind === 'cancel'
                ? 'Cancel unfunded commitment?'
                : 'Remove commitment?'
        }
        description={
          pending?.kind === 'exit'
            ? breakdown?.inGracePeriod
              ? 'This commitment is within the grace period, so the early exit penalty is waived. This action cannot be undone.'
              : 'Exiting early forfeits part of your principal and cannot be undone.'
            : pending?.kind === 'fund'
              ? 'Fund this commitment now to start its lock period. This action transfers the commitment amount from your wallet.'
              : pending?.kind === 'cancel'
                ? 'Cancel this unfunded commitment? This action cannot be undone.'
                : target
                  ? `Remove ${target.id} from your dashboard. This cannot be undone.`
                  : undefined
        }
        confirmLabel={
          pending?.kind === 'exit'
            ? 'Exit early'
            : pending?.kind === 'fund'
              ? 'Fund now'
              : pending?.kind === 'cancel'
                ? 'Cancel commitment'
                : 'Remove'
        }
        cancelLabel="Keep commitment"
        pending={exitPending || fundPending || cancelPending}
        destructive={pending?.kind === 'exit' || pending?.kind === 'cancel' || pending?.kind === 'remove'}
        onConfirm={confirmPending}
        onCancel={() => setPending(null)}
      >
        {pending?.kind === 'exit' && target && breakdown && (
          <dl className="dialog-breakdown">
            <dt>Principal</dt>
            <dd>
              {formatAmount(breakdown.principal)} {target.asset}
            </dd>
            <dt>Penalty</dt>
            <dd>
              {breakdown.inGracePeriod
                ? '0% (waived by grace period)'
                : `${breakdown.penaltyPct}%`}
            </dd>
            <dt>Penalty amount</dt>
            <dd>
              {formatAmount(breakdown.penaltyAmount)} {target.asset}
            </dd>
            <dt>Amount returned</dt>
            <dd>
              {formatAmount(breakdown.returned)} {target.asset}
            </dd>
          </dl>
        )}
      </ConfirmDialog>

      {exitResult != null && (
        <div className="notice" role="status">
          <div className="row between wrap">
            <span>
              Commitment #{exitResult.commitmentId} exited early:{' '}
              {formatAmount(exitResult.exitAmount)} {exitResult.asset} returned,{' '}
              {formatAmount(exitResult.penaltyAmount)} {exitResult.asset} penalty paid.{' '}
              <a
                href={explorerTx(exitResult.transactionHash)}
                target="_blank"
                rel="noreferrer"
                className="link"
              >
                View transaction
              </a>
            </span>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => setExitResult(null)}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {exitError != null && (
        <div className="notice" role="alert">
          <TxErrorNotice error={exitError} />
          <button
            className="btn btn-ghost btn-sm"
            style={{ marginLeft: '10px' }}
            onClick={() => setExitError(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {fundError != null && (
        <div className="notice" role="alert">
          <TxErrorNotice error={fundError} />
          <button
            className="btn btn-ghost btn-sm"
            style={{ marginLeft: '10px' }}
            onClick={() => setFundError(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {cancelError != null && (
        <div className="notice" role="alert">
          <TxErrorNotice error={cancelError} />
          <button
            className="btn btn-ghost btn-sm"
            style={{ marginLeft: '10px' }}
            onClick={() => setCancelError(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {settleResult != null && (
        <div className="notice" role="status">
          <div className="row between wrap">
            <span>
              Commitment #{settleResult.commitmentId} settled:{' '}
              {formatAmount(settleResult.settlementAmount)} {settleResult.asset} paid.{' '}
              <a
                href={explorerTx(settleResult.transactionHash)}
                target="_blank"
                rel="noreferrer"
                className="link"
              >
                View transaction
              </a>
            </span>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => setSettleResult(null)}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {settleError != null && (
        <div className="row between wrap">
          <TxErrorNotice error={settleError} />
          <button
            className="btn btn-ghost btn-sm"
            style={{ marginLeft: '10px' }}
            onClick={() => setSettleError(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {disputeError != null && (
        <div className="notice" role="alert">
          <TxErrorNotice error={disputeError} />
          <button
            className="btn btn-ghost btn-sm"
            style={{ marginLeft: '10px' }}
            onClick={() => setDisputeError(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {disputeDialog && (
        <DisputeDialog
          open
          commitment={disputeDialog}
          onClose={() => setDisputeDialog(null)}
          onSuccess={handleDisputeOpened}
        />
      )}

      <PartialExitDialog
        open={!!partialExitDialog}
        commitment={partialExitDialog}
        paused={isPaused}
        onClose={() => setPartialExitDialog(null)}
        onSuccess={handlePartialExit}
      />

      {status === 'connected' && Boolean(address) && !isDemoMode && (
        <section id="incoming-transfers" className="mt" aria-label="Incoming transfers">
          <div className="row between wrap">
            <h2>Incoming transfers</h2>
          </div>
          {acceptError != null && (
            <div className="notice" role="alert">
              <TxErrorNotice error={acceptError} />
              <button
                className="btn btn-ghost btn-sm"
                style={{ marginLeft: '10px' }}
                onClick={() => setAcceptError(null)}
              >
                Dismiss
              </button>
            </div>
          )}
          {incomingLoading ? (
            <div className="card center">
              <p className="muted">Loading incoming transfer offers...</p>
            </div>
          ) : incomingTransfers.length === 0 ? (
            <div className="card center">
              <p className="muted">No incoming ownership transfer offers.</p>
            </div>
          ) : (
            <div className="stack">
              {incomingTransfers.map((offer) => (
                <div key={offer.id} className="card row between wrap">
                  <div className="row gap wrap">
                    <Link href={`/commitments/${offer.id}`} className="link">
                      Commitment #{offer.id}
                    </Link>
                    <b>
                      {formatAmount(BigInt(offer.amount))} {offer.asset}
                    </b>
                    <span className="muted small">
                      Expires in {formatTransferCountdown(offer.expiresAt, now)}
                    </span>
                  </div>
                  <button
                    className="btn btn-primary"
                    disabled={acceptPending}
                    onClick={() => setAcceptOfferTarget(offer)}
                  >
                    Accept
                  </button>
                </div>
              ))}
            </div>
          )}
          <ConfirmDialog
            open={!!acceptOfferTarget}
            title="Accept ownership transfer?"
            description={
              acceptOfferTarget
                ? `Accept ownership of commitment #${acceptOfferTarget.id} (${formatAmount(BigInt(acceptOfferTarget.amount))} ${acceptOfferTarget.asset})? You will become the new owner.`
                : undefined
            }
            confirmLabel="Accept transfer"
            cancelLabel="Cancel"
            pending={acceptPending}
            onConfirm={handleConfirmAcceptTransfer}
            onCancel={() => setAcceptOfferTarget(null)}
          />
        </section>
      )}

      <div className="row between wrap mt">
        <h2>Recent activity</h2>
        <Link href="/activity" className="btn btn-ghost small">
          View all activity &rarr;
        </Link>
      </div>
      {!address ? (
        <div className="card center">
          <p className="muted">Connect your wallet to see your recent contract activity.</p>
        </div>
      ) : eventsLoading ? (
        <div className="card center">
          <p className="muted">Loading recent on-chain events...</p>
        </div>
      ) : eventsError ? (
        <div className="card center">
          <p className="error-text small">{eventsError}</p>
        </div>
      ) : recentEvents.length === 0 ? (
        <div className="card center">
          <p className="muted">No recent on-chain activity found for your address.</p>
        </div>
      ) : (
        <div className="stack">
          {recentEvents.map((ev) => (
            <div key={ev.id} className="card row between wrap">
              <div className="row gap">
                <span className={`badge ${ev.kind}`}>{ev.kind}</span>
                <span>
                  {ev.commitmentId ? (
                    <Link
                      href={`/commitments/${ev.commitmentId}`}
                      className="link"
                      title={`View Commitment #${ev.commitmentId}`}
                    >
                      Commitment #{ev.commitmentId}
                    </Link>
                  ) : (
                    'Contract Action'
                  )}
                </span>
                {ev.amount && <b className="small">{fmt(Number(ev.amount))} XLM</b>}
              </div>
              <div className="row gap muted small">
                <span>{new Date(ev.at).toLocaleDateString()}</span>
                {ev.txHash && (
                  <a
                    href={explorerTx(ev.txHash)}
                    target="_blank"
                    rel="noreferrer"
                    className="link"
                  >
                    tx
                  </a>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
