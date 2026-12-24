'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useWallet } from '@/components/WalletProvider';
import { useProtocolStatus } from '@/components/ProtocolStatusProvider';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { TxErrorNotice } from '@/components/TxErrorNotice';
import { TxPreviewDialog } from '@/components/TxPreviewDialog';
import {
  getAdmin,
  getPendingAdmin,
  getGracePeriod,
  getViolationThreshold,
  getIsPaused,
  pause,
  unpause,
  setFeeRecipient,
  setGracePeriod,
  setViolationThreshold,
  proposeAdmin,
  cancelAdminProposal,
  depositYieldPool,
  withdrawYieldPool,
  validateGracePeriod,
  validateViolationThreshold,
  validateAddress,
  addAttestor,
  removeAttestor,
  isAttestor,
  MAX_LOCK_DURATION_SECONDS,
} from '@/lib/soroban/admin';
import { getYieldPoolStatus } from '@/lib/soroban/protocol-status';
import type { YieldPoolStatus } from '@/lib/soroban/protocol-policy';
import { submitPrepared, type PreparedInvocation } from '@/lib/soroban/tx';
import { AMOUNT_ERROR_MESSAGES, formatAmount, parseAmount } from '@/lib/amount';
import { fetchXlmBalance } from '@/lib/wallet';

const STROOPS_PER_XLM = 10_000_000n;

/** Exact decimal XLM string -> stroops, without floats. */
function parseBalanceStroops(balance: string): bigint {
  const [whole = '', fraction = ''] = balance.trim().split('.');
  if (!/^\d+$/.test(whole) || !/^\d*$/.test(fraction)) return 0n;
  return BigInt(whole) * STROOPS_PER_XLM + BigInt((fraction + '0000000').slice(0, 7));
}

export default function AdminPage() {
  const { status: walletStatus, address } = useWallet();
  const { refresh: refreshProtocolStatus } = useProtocolStatus();

  const [adminAddress, setAdminAddress] = useState<string | null>(null);
  const [pendingAdminAddress, setPendingAdminAddress] = useState<string | null>(null);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [gracePeriod, setGracePeriodState] = useState<bigint | null>(null);
  const [violationThreshold, setViolationThresholdState] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [yieldPool, setYieldPool] = useState<YieldPoolStatus | null>(null);
  const [yieldPoolError, setYieldPoolError] = useState<string | null>(null);
  const [xlmBalance, setXlmBalance] = useState<bigint | null>(null);

  // Form states
  const [gracePeriodInput, setGracePeriodInput] = useState('');
  const [thresholdInput, setThresholdInput] = useState('');
  const [feeRecipientInput, setFeeRecipientInput] = useState('');
  const [newAdminInput, setNewAdminInput] = useState('');
  const [depositInput, setDepositInput] = useState('');
  const [withdrawInput, setWithdrawInput] = useState('');
  const [prepared, setPrepared] = useState<PreparedInvocation | null>(null);

  // Attestor state
  const [attestorInput, setAttestorInput] = useState('');
  const [attestorErr, setAttestorErr] = useState<string | null>(null);
  const [sessionAttestors, setSessionAttestors] = useState<string[]>([]);
  const [checkAttestorInput, setCheckAttestorInput] = useState('');
  const [checkAttestorErr, setCheckAttestorErr] = useState<string | null>(null);
  const [checkAttestorResult, setCheckAttestorResult] = useState<boolean | null>(null);
  const [checkAttestorPending, setCheckAttestorPending] = useState(false);

  // Form validation errors
  const [gracePeriodErr, setGracePeriodErr] = useState<string | null>(null);
  const [thresholdErr, setThresholdErr] = useState<string | null>(null);
  const [feeRecipientErr, setFeeRecipientErr] = useState<string | null>(null);
  const [newAdminErr, setNewAdminErr] = useState<string | null>(null);
  const [depositErr, setDepositErr] = useState<string | null>(null);
  const [withdrawErr, setWithdrawErr] = useState<string | null>(null);

  // Active confirmation dialog
  type DialogAction =
    | { type: 'pause' }
    | { type: 'unpause' }
    | { type: 'grace_period'; value: bigint }
    | { type: 'threshold'; value: number }
    | { type: 'fee_recipient'; value: string }
    | { type: 'propose_admin'; value: string }
    | { type: 'cancel_admin' }
    | { type: 'add_attestor'; value: string }
    | { type: 'remove_attestor'; value: string };

  const [activeDialog, setActiveDialog] = useState<DialogAction | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [txError, setTxError] = useState<unknown | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const fetchAdminData = useCallback(async () => {
    try {
      const [admin, pendingAdmin, paused, grace, threshold] = await Promise.all([
        getAdmin(),
        getPendingAdmin(),
        getIsPaused(),
        getGracePeriod(),
        getViolationThreshold(),
      ]);
      setAdminAddress(admin);
      setPendingAdminAddress(pendingAdmin);
      setIsPaused(Boolean(paused));
      setGracePeriodState(grace);
      setViolationThresholdState(threshold);
    } catch (err) {
      // Keep existing data on read failure
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchYieldPool = useCallback(async () => {
    try {
      setYieldPool(await getYieldPoolStatus());
      setYieldPoolError(null);
    } catch (err) {
      setYieldPoolError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const fetchBalance = useCallback(async (addr: string) => {
    try {
      const res = await fetchXlmBalance(addr);
      setXlmBalance(res.status === 'success' ? parseBalanceStroops(res.balance) : null);
    } catch {
      setXlmBalance(null);
    }
  }, []);

  useEffect(() => {
    void fetchAdminData();
    void fetchYieldPool();
  }, [fetchAdminData, fetchYieldPool]);

  const isConnected = walletStatus === 'connected' && Boolean(address);
  const isAdmin =
    isConnected &&
    Boolean(adminAddress) &&
    Boolean(address) &&
    adminAddress!.toUpperCase() === address!.toUpperCase();

  useEffect(() => {
    if (!isAdmin || !address) {
      setXlmBalance(null);
      return;
    }
    void fetchBalance(address);
  }, [isAdmin, address, fetchBalance]);

  const handleYieldPoolSubmit = async (action: 'deposit' | 'withdraw') => {
    if (!address || isPaused) return;
    const input = action === 'deposit' ? depositInput : withdrawInput;
    const setErr = action === 'deposit' ? setDepositErr : setWithdrawErr;
    const parsed = parseAmount(input);
    if (!parsed.ok) {
      setErr(AMOUNT_ERROR_MESSAGES[parsed.reason]);
      return;
    }
    if (action === 'deposit') {
      if (xlmBalance === null) {
        setDepositErr('Your XLM balance is unavailable. Try again before depositing.');
        return;
      }
      if (parsed.value > xlmBalance) {
        setDepositErr(`Amount exceeds your XLM balance of ${formatAmount(xlmBalance)} XLM.`);
        return;
      }
    } else {
      if (!yieldPool) {
        setWithdrawErr('Yield pool status is unavailable.');
        return;
      }
      if (parsed.value > yieldPool.available) {
        setWithdrawErr(
          `Amount exceeds the available yield pool balance of ${formatAmount(yieldPool.available)} XLM.`,
        );
        return;
      }
    }
    setErr(null);
    setTxError(null);
    setSuccessMessage(null);
    setIsSubmitting(true);
    try {
      const next =
        action === 'deposit'
          ? await depositYieldPool({ amount: parsed.value, caller: address })
          : await withdrawYieldPool({ to: address, amount: parsed.value, caller: address });
      setPrepared(next);
    } catch (err) {
      setTxError(err);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmPoolAction = async () => {
    if (!prepared || !address) return;
    const isDeposit = prepared.method === 'deposit_yield_pool';
    setIsSubmitting(true);
    setTxError(null);
    setSuccessMessage(null);
    try {
      await submitPrepared(prepared);
      setPrepared(null);
      if (isDeposit) {
        setDepositInput('');
        setSuccessMessage('Yield pool deposit confirmed.');
      } else {
        setWithdrawInput('');
        setSuccessMessage('Yield pool withdrawal confirmed.');
      }
      await Promise.all([fetchYieldPool(), refreshProtocolStatus(), fetchBalance(address)]);
    } catch (err) {
      setPrepared(null);
      setTxError(err);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmAction = async () => {
    if (!activeDialog || !address) return;
    setIsSubmitting(true);
    setTxError(null);
    setSuccessMessage(null);

    try {
      switch (activeDialog.type) {
        case 'pause':
          await pause(address);
          await refreshProtocolStatus();
          setSuccessMessage('Protocol paused successfully.');
          break;
        case 'unpause':
          await unpause(address);
          await refreshProtocolStatus();
          setSuccessMessage('Protocol unpaused successfully.');
          break;
        case 'grace_period':
          await setGracePeriod({ gracePeriodSeconds: activeDialog.value, caller: address });
          setGracePeriodInput('');
          setSuccessMessage(`Grace period updated to ${activeDialog.value.toString()} seconds.`);
          break;
        case 'threshold':
          await setViolationThreshold({ threshold: activeDialog.value, caller: address });
          setThresholdInput('');
          setSuccessMessage(`Violation threshold updated to ${activeDialog.value}%.`);
          break;
        case 'fee_recipient':
          await setFeeRecipient({ newFeeRecipient: activeDialog.value, caller: address });
          setFeeRecipientInput('');
          setSuccessMessage(`Fee recipient updated to ${activeDialog.value}.`);
          break;
        case 'propose_admin':
          await proposeAdmin({ newAdmin: activeDialog.value, caller: address });
          setNewAdminInput('');
          setSuccessMessage(`Admin proposal submitted for ${activeDialog.value}.`);
          break;
        case 'cancel_admin':
          await cancelAdminProposal(address);
          setSuccessMessage('Admin proposal cancelled successfully.');
          break;
        case 'add_attestor':
          await addAttestor({ attestor: activeDialog.value, caller: address });
          setAttestorInput('');
          setSessionAttestors((prev) =>
            prev.includes(activeDialog.value) ? prev : [...prev, activeDialog.value],
          );
          setSuccessMessage(`Attestor ${activeDialog.value} added successfully.`);
          break;
        case 'remove_attestor':
          await removeAttestor({ attestor: activeDialog.value, caller: address });
          setSessionAttestors((prev) => prev.filter((a) => a !== activeDialog.value));
          setSuccessMessage(`Attestor ${activeDialog.value} removed.`);
          break;
      }
      setActiveDialog(null);
      await fetchAdminData();
    } catch (err) {
      setTxError(err);
      setActiveDialog(null);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="page container narrow">
      <div className="section">
        <h1>Protocol Administration</h1>
        <p className="lead">
          {isAdmin
            ? 'Operator controls for emergency halts, parameters, fee routing, and ownership handover.'
            : 'Read-only view of protocol status and administrative parameters.'}
        </p>

        {txError != null && (
          <div style={{ marginBottom: '20px' }}>
            <TxErrorNotice error={txError} />
          </div>
        )}

        {successMessage && (
          <div className="notice" role="status" style={{ borderColor: 'var(--ok)', color: 'var(--ok)', background: 'var(--ok-soft)' }}>
            <p>{successMessage}</p>
          </div>
        )}

        {/* Read-only status summary */}
        <div className="card" style={{ marginBottom: '24px' }}>
          <h2>Current Protocol Status</h2>
          <ul className="kv">
            <li>
              <span>Contract Status</span>
              <strong style={{ color: isPaused ? 'var(--danger)' : 'var(--ok)' }}>
                {loading ? 'Loading...' : isPaused ? 'Paused' : 'Active'}
              </strong>
            </li>
            <li>
              <span>Current Admin</span>
              <code>{loading ? 'Loading...' : adminAddress ?? 'Not initialized'}</code>
            </li>
            <li>
              <span>Pending Admin</span>
              <code>{loading ? 'Loading...' : pendingAdminAddress ?? 'None'}</code>
            </li>
            <li>
              <span>Grace Period</span>
              <span>{loading ? 'Loading...' : gracePeriod !== null ? `${gracePeriod.toString()} seconds` : 'Default'}</span>
            </li>
            <li>
              <span>Violation Threshold</span>
              <span>{loading ? 'Loading...' : violationThreshold !== null ? `${violationThreshold}%` : '0%'}</span>
            </li>
          </ul>

          {!isAdmin && (
            <div className="notice" style={{ marginTop: '16px' }} role="status">
              <p>
                {!isConnected
                  ? 'Connect your wallet to access administrative controls.'
                  : 'Your connected wallet is not the contract administrator. Administrative write controls are disabled.'}
              </p>
            </div>
          )}
        </div>

        {/* Yield pool */}
        <div className="card" style={{ marginBottom: '24px' }}>
          <h2>Yield Pool</h2>
          <p className="muted small">
            The pool that pays commitment yield. Only the unreserved available portion can be withdrawn.
          </p>
          {yieldPoolError ? (
            <p className="err small" role="alert">
              Could not load yield pool status: {yieldPoolError}
            </p>
          ) : (
            <ul className="kv">
              <li>
                <span>Balance</span>
                <strong data-testid="yield-pool-balance">
                  {yieldPool ? `${formatAmount(yieldPool.balance)} XLM` : 'Loading...'}
                </strong>
              </li>
              <li>
                <span>Reserved</span>
                <strong data-testid="yield-pool-reserved">
                  {yieldPool ? `${formatAmount(yieldPool.reserved)} XLM` : 'Loading...'}
                </strong>
              </li>
              <li>
                <span>Available</span>
                <strong data-testid="yield-pool-available">
                  {yieldPool ? `${formatAmount(yieldPool.available)} XLM` : 'Loading...'}
                </strong>
              </li>
            </ul>
          )}

          {isAdmin && (
            <div className="stack" style={{ marginTop: '16px' }}>
              {isPaused && (
                <p className="muted small">
                  The contract is paused. Yield pool deposits and withdrawals are disabled.
                </p>
              )}
              <p className="muted small">
                Your XLM balance:{' '}
                <strong data-testid="admin-xlm-balance">
                  {xlmBalance !== null ? `${formatAmount(xlmBalance)} XLM` : 'Unavailable'}
                </strong>
              </p>
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleYieldPoolSubmit('deposit');
                }}
              >
                <div className="field">
                  <label htmlFor="yield-pool-deposit-input">Deposit Amount (XLM)</label>
                  <input
                    id="yield-pool-deposit-input"
                    type="text"
                    inputMode="decimal"
                    value={depositInput}
                    disabled={isPaused}
                    onChange={(e) => {
                      setDepositInput(e.target.value);
                      if (depositErr) setDepositErr(null);
                    }}
                    placeholder="e.g. 100"
                    aria-invalid={!!depositErr}
                    aria-describedby={depositErr ? 'yield-pool-deposit-error' : undefined}
                  />
                  {depositErr && (
                    <span id="yield-pool-deposit-error" className="err small" role="alert">
                      {depositErr}
                    </span>
                  )}
                </div>
                <div style={{ marginTop: '12px' }}>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={isPaused || isSubmitting || !depositInput.trim()}
                  >
                    Deposit to Yield Pool
                  </button>
                </div>
              </form>
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleYieldPoolSubmit('withdraw');
                }}
              >
                <div className="field">
                  <label htmlFor="yield-pool-withdraw-input">Withdraw Amount (XLM)</label>
                  <input
                    id="yield-pool-withdraw-input"
                    type="text"
                    inputMode="decimal"
                    value={withdrawInput}
                    disabled={isPaused}
                    onChange={(e) => {
                      setWithdrawInput(e.target.value);
                      if (withdrawErr) setWithdrawErr(null);
                    }}
                    placeholder="e.g. 25"
                    aria-invalid={!!withdrawErr}
                    aria-describedby={withdrawErr ? 'yield-pool-withdraw-error' : undefined}
                  />
                  {withdrawErr && (
                    <span id="yield-pool-withdraw-error" className="err small" role="alert">
                      {withdrawErr}
                    </span>
                  )}
                </div>
                <div style={{ marginTop: '12px' }}>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={isPaused || isSubmitting || !withdrawInput.trim()}
                  >
                    Withdraw from Yield Pool
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>

        {/* Admin write controls */}
        {isAdmin && (
          <div className="stack">
            {/* Pause / Unpause */}
            <div className="card">
              <h3>Protocol Circuit Breaker</h3>
              <p className="muted small">
                {isPaused
                  ? 'The contract is currently paused. Write operations are disabled.'
                  : 'The contract is currently active. Emergency pause will disable new commitments, funding, and early exits.'}
              </p>
              <div style={{ marginTop: '16px' }}>
                <button
                  type="button"
                  className={`btn ${isPaused ? 'btn-primary' : 'btn-danger'}`}
                  onClick={() => setActiveDialog({ type: isPaused ? 'unpause' : 'pause' })}
                >
                  {isPaused ? 'Unpause Protocol' : 'Pause Protocol'}
                </button>
              </div>
            </div>

            {/* Grace Period Form */}
            <div className="card">
              <h3>Penalty-Free Grace Period</h3>
              <p className="muted small">
                Configure the duration before commitment maturity during which early exits incur no penalty (max {MAX_LOCK_DURATION_SECONDS.toString()}s / 365 days).
              </p>
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  const res = validateGracePeriod(gracePeriodInput);
                  if (!res.valid || res.value === undefined) {
                    setGracePeriodErr(res.error ?? 'Invalid grace period.');
                    return;
                  }
                  setGracePeriodErr(null);
                  setActiveDialog({ type: 'grace_period', value: res.value });
                }}
                style={{ marginTop: '16px' }}
              >
                <div className="field">
                  <label htmlFor="grace-period-input">Grace Period (seconds)</label>
                  <input
                    id="grace-period-input"
                    type="number"
                    min="0"
                    max={MAX_LOCK_DURATION_SECONDS.toString()}
                    value={gracePeriodInput}
                    onChange={(e) => {
                      setGracePeriodInput(e.target.value);
                      if (gracePeriodErr) setGracePeriodErr(null);
                    }}
                    placeholder="e.g. 86400"
                    aria-invalid={!!gracePeriodErr}
                    aria-describedby={gracePeriodErr ? 'grace-period-error' : undefined}
                  />
                  {gracePeriodErr && (
                    <span id="grace-period-error" className="err small" role="alert">
                      {gracePeriodErr}
                    </span>
                  )}
                </div>
                <div style={{ marginTop: '12px' }}>
                  <button type="submit" className="btn btn-primary" disabled={!gracePeriodInput.trim()}>
                    Update Grace Period
                  </button>
                </div>
              </form>
            </div>

            {/* Violation Threshold Form */}
            <div className="card">
              <h3>Compliance Violation Threshold</h3>
              <p className="muted small">
                Minimum attestation score (0..=100) below which commitments are automatically frozen as violated.
              </p>
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  const res = validateViolationThreshold(thresholdInput);
                  if (!res.valid || res.value === undefined) {
                    setThresholdErr(res.error ?? 'Invalid threshold.');
                    return;
                  }
                  setThresholdErr(null);
                  setActiveDialog({ type: 'threshold', value: res.value });
                }}
                style={{ marginTop: '16px' }}
              >
                <div className="field">
                  <label htmlFor="threshold-input">Violation Threshold (0..=100)</label>
                  <input
                    id="threshold-input"
                    type="number"
                    min="0"
                    max="100"
                    value={thresholdInput}
                    onChange={(e) => {
                      setThresholdInput(e.target.value);
                      if (thresholdErr) setThresholdErr(null);
                    }}
                    placeholder="e.g. 80"
                    aria-invalid={!!thresholdErr}
                    aria-describedby={thresholdErr ? 'threshold-error' : undefined}
                  />
                  {thresholdErr && (
                    <span id="threshold-error" className="err small" role="alert">
                      {thresholdErr}
                    </span>
                  )}
                </div>
                <div style={{ marginTop: '12px' }}>
                  <button type="submit" className="btn btn-primary" disabled={!thresholdInput.trim()}>
                    Update Violation Threshold
                  </button>
                </div>
              </form>
            </div>

            {/* Fee Recipient Form */}
            <div className="card">
              <h3>Protocol Fee Recipient</h3>
              <p className="muted small">
                Designate the Stellar account or contract address that receives protocol dispute and exit penalties.
              </p>
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  const res = validateAddress(feeRecipientInput, 'Fee recipient');
                  if (!res.valid || !res.value) {
                    setFeeRecipientErr(res.error ?? 'Invalid address.');
                    return;
                  }
                  setFeeRecipientErr(null);
                  setActiveDialog({ type: 'fee_recipient', value: res.value });
                }}
                style={{ marginTop: '16px' }}
              >
                <div className="field">
                  <label htmlFor="fee-recipient-input">New Fee Recipient Address</label>
                  <input
                    id="fee-recipient-input"
                    type="text"
                    value={feeRecipientInput}
                    onChange={(e) => {
                      setFeeRecipientInput(e.target.value);
                      if (feeRecipientErr) setFeeRecipientErr(null);
                    }}
                    placeholder="G... or C..."
                    aria-invalid={!!feeRecipientErr}
                    aria-describedby={feeRecipientErr ? 'fee-recipient-error' : undefined}
                  />
                  {feeRecipientErr && (
                    <span id="fee-recipient-error" className="err small" role="alert">
                      {feeRecipientErr}
                    </span>
                  )}
                </div>
                <div style={{ marginTop: '12px' }}>
                  <button type="submit" className="btn btn-primary" disabled={!feeRecipientInput.trim()}>
                    Update Fee Recipient
                  </button>
                </div>
              </form>
            </div>

            {/* Two-Step Admin Handover Form */}
            <div className="card">
              <h3>Two-Step Admin Handover</h3>              <p className="muted small">
                Transfer contract administrator rights. The proposed admin must accept the nomination before the transfer takes effect.
              </p>

              {pendingAdminAddress ? (
                <div style={{ margin: '16px 0', padding: '12px', background: 'var(--bg2)', borderRadius: '10px' }}>
                  <div className="row between" style={{ flexWrap: 'wrap', gap: '8px' }}>
                    <div>
                      <span className="muted small" style={{ display: 'block' }}>Pending Admin Proposal</span>
                      <code>{pendingAdminAddress}</code>
                    </div>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => setActiveDialog({ type: 'cancel_admin' })}
                    >
                      Cancel Admin Proposal
                    </button>
                  </div>
                </div>
              ) : null}

              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  const res = validateAddress(newAdminInput, 'New admin');
                  if (!res.valid || !res.value) {
                    setNewAdminErr(res.error ?? 'Invalid address.');
                    return;
                  }
                  setNewAdminErr(null);
                  setActiveDialog({ type: 'propose_admin', value: res.value });
                }}
                style={{ marginTop: '16px' }}
              >
                <div className="field">
                  <label htmlFor="new-admin-input">Propose New Admin Address</label>
                  <input
                    id="new-admin-input"
                    type="text"
                    value={newAdminInput}
                    onChange={(e) => {
                      setNewAdminInput(e.target.value);
                      if (newAdminErr) setNewAdminErr(null);
                    }}
                    placeholder="G... or C..."
                    aria-invalid={!!newAdminErr}
                    aria-describedby={newAdminErr ? 'new-admin-error' : undefined}
                  />
                  {newAdminErr && (
                    <span id="new-admin-error" className="err small" role="alert">
                      {newAdminErr}
                    </span>
                  )}
                </div>
                <div style={{ marginTop: '12px' }}>
                  <button type="submit" className="btn btn-primary" disabled={!newAdminInput.trim()}>
                    Propose Admin
                  </button>
                </div>
              </form>
            </div>

            {/* Attestors Card */}
            <div className="card">
              <h3>Attestor Allowlist</h3>
              <p className="muted small">
                Manage the addresses authorised to record compliance attestation scores. The contract
                has no enumeration endpoint, so addresses added this session are listed below.
              </p>

              {/* Check whether an address is an attestor */}
              <form
                noValidate
                onSubmit={async (e) => {
                  e.preventDefault();
                  const res = validateAddress(checkAttestorInput, 'Address');
                  if (!res.valid || !res.value) {
                    setCheckAttestorErr(res.error ?? 'Invalid address.');
                    setCheckAttestorResult(null);
                    return;
                  }
                  setCheckAttestorErr(null);
                  setCheckAttestorResult(null);
                  setCheckAttestorPending(true);
                  try {
                    const result = await isAttestor(res.value);
                    setCheckAttestorResult(result);
                  } catch {
                    setCheckAttestorErr('Could not check attestor status. Try again.');
                  } finally {
                    setCheckAttestorPending(false);
                  }
                }}
                style={{ marginTop: '16px' }}
              >
                <div className="field">
                  <label htmlFor="check-attestor-input">Check Address</label>
                  <div className="row" style={{ gap: '8px' }}>
                    <input
                      id="check-attestor-input"
                      type="text"
                      value={checkAttestorInput}
                      onChange={(e) => {
                        setCheckAttestorInput(e.target.value);
                        setCheckAttestorErr(null);
                        setCheckAttestorResult(null);
                      }}
                      placeholder="G... or C..."
                      aria-invalid={!!checkAttestorErr}
                      aria-describedby={
                        checkAttestorErr
                          ? 'check-attestor-error'
                          : checkAttestorResult !== null
                            ? 'check-attestor-result'
                            : undefined
                      }
                      style={{ flex: 1 }}
                    />
                    <button
                      type="submit"
                      className="btn btn-ghost"
                      disabled={checkAttestorPending || !checkAttestorInput.trim()}
                    >
                      {checkAttestorPending ? 'Checking...' : 'Check'}
                    </button>
                  </div>
                  {checkAttestorErr && (
                    <span id="check-attestor-error" className="err small" role="alert">
                      {checkAttestorErr}
                    </span>
                  )}
                  {checkAttestorResult !== null && (
                    <span
                      id="check-attestor-result"
                      className="small"
                      role="status"
                      style={{ color: checkAttestorResult ? 'var(--ok)' : 'var(--warn)' }}
                    >
                      {checkAttestorResult ? '✓ This address is an attestor.' : '✗ This address is not an attestor.'}
                    </span>
                  )}
                </div>
              </form>

              {/* Add attestor form */}
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  const res = validateAddress(attestorInput, 'Attestor');
                  if (!res.valid || !res.value) {
                    setAttestorErr(res.error ?? 'Invalid address.');
                    return;
                  }
                  setAttestorErr(null);
                  setActiveDialog({ type: 'add_attestor', value: res.value });
                }}
                style={{ marginTop: '16px' }}
              >
                <div className="field">
                  <label htmlFor="add-attestor-input">Add Attestor Address</label>
                  <input
                    id="add-attestor-input"
                    type="text"
                    value={attestorInput}
                    onChange={(e) => {
                      setAttestorInput(e.target.value);
                      if (attestorErr) setAttestorErr(null);
                    }}
                    placeholder="G... or C..."
                    aria-invalid={!!attestorErr}
                    aria-describedby={attestorErr ? 'add-attestor-error' : undefined}
                  />
                  {attestorErr && (
                    <span id="add-attestor-error" className="err small" role="alert">
                      {attestorErr}
                    </span>
                  )}
                </div>
                <div style={{ marginTop: '12px' }}>
                  <button type="submit" className="btn btn-primary" disabled={!attestorInput.trim()}>
                    Add Attestor
                  </button>
                </div>
              </form>

              {/* Session-local attestor list with per-row remove */}
              {sessionAttestors.length > 0 && (
                <div style={{ marginTop: '20px' }}>
                  <h4 className="muted small" style={{ margin: '0 0 8px' }}>
                    Added this session
                  </h4>
                  <ul className="stack" style={{ gap: '8px', listStyle: 'none', padding: 0 }}>
                    {sessionAttestors.map((addr) => (
                      <li
                        key={addr}
                        className="row between"
                        style={{
                          padding: '8px 12px',
                          background: 'var(--bg2)',
                          borderRadius: '8px',
                          flexWrap: 'wrap',
                          gap: '8px',
                        }}
                      >
                        <code style={{ wordBreak: 'break-all', flex: '1 1 200px' }}>{addr}</code>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => setActiveDialog({ type: 'remove_attestor', value: addr })}
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Confirmation Dialog */}
      <ConfirmDialog
        open={activeDialog !== null}
        title={
          activeDialog?.type === 'pause'
            ? 'Pause Protocol Writes?'
            : activeDialog?.type === 'unpause'
              ? 'Resume Protocol Writes?'
              : activeDialog?.type === 'grace_period'
                ? 'Update Grace Period?'
                : activeDialog?.type === 'threshold'
                  ? 'Update Violation Threshold?'
                  : activeDialog?.type === 'fee_recipient'
                    ? 'Update Fee Recipient?'
                    : activeDialog?.type === 'propose_admin'
                      ? 'Propose New Admin?'
                      : activeDialog?.type === 'cancel_admin'
                        ? 'Cancel Admin Proposal?'
                        : activeDialog?.type === 'add_attestor'
                          ? 'Add Attestor?'
                          : activeDialog?.type === 'remove_attestor'
                            ? 'Remove Attestor?'
                            : 'Confirm Action'
        }
        description={
          activeDialog?.type === 'pause'
            ? 'Emergency pause halts all write operations (new commitments, funding, early exits). Matured releases remain unaffected.'
            : activeDialog?.type === 'unpause'
              ? 'This will resume normal contract operations and allow write transactions again.'
              : activeDialog?.type === 'grace_period'
                ? `Set the penalty-free grace period before maturity to ${activeDialog.value.toString()} seconds?`
                : activeDialog?.type === 'threshold'
                  ? `Set the automatic freeze compliance threshold to ${activeDialog.value}%?`
                  : activeDialog?.type === 'fee_recipient'
                    ? `Set the protocol penalty fee recipient address to ${activeDialog.value}?`
                    : activeDialog?.type === 'propose_admin'
                      ? `Propose ${activeDialog.value} as the contract admin? You will remain admin until they accept.`
                      : activeDialog?.type === 'cancel_admin'
                        ? `Cancel the pending admin nomination for ${pendingAdminAddress}?`
                        : activeDialog?.type === 'add_attestor'
                          ? `Grant attestation rights to ${activeDialog.value}?`
                          : activeDialog?.type === 'remove_attestor'
                            ? `Revoke attestation rights from ${activeDialog.value}?`
                            : undefined
        }
        confirmLabel={activeDialog?.type === 'pause' ? 'Pause' : 'Confirm'}
        destructive={activeDialog?.type === 'pause' || activeDialog?.type === 'cancel_admin' || activeDialog?.type === 'remove_attestor'}
        pending={isSubmitting}
        onConfirm={handleConfirmAction}
        onCancel={() => {
          if (!isSubmitting) setActiveDialog(null);
        }}
      />

      <TxPreviewDialog
        open={prepared !== null}
        preview={prepared}
        pending={isSubmitting}
        onConfirm={handleConfirmPoolAction}
        onCancel={() => {
          if (!isSubmitting) setPrepared(null);
        }}
      />
    </div>
  );
}
