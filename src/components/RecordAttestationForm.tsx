'use client';

import React, { useEffect, useState } from 'react';
import { isAttestor, recordAttestation, getViolationThreshold } from '@/lib/soroban/admin';
import { ConfirmDialog } from './ConfirmDialog';
import { TxErrorNotice } from './TxErrorNotice';

export interface RecordAttestationFormProps {
  commitmentId: string | bigint;
  connectedAddress: string | null;
  onRecorded?: () => void;
}

/**
 * Attestation form shown on a funded commitment's detail page.
 * Renders only when the connected wallet is an allowlisted attestor.
 * Shows an inline warning when the entered score is below the current
 * violation threshold (the commitment would be frozen if submitted).
 */
export function RecordAttestationForm({
  commitmentId,
  connectedAddress,
  onRecorded,
}: RecordAttestationFormProps) {
  const [checking, setChecking] = useState(true);
  const [allowed, setAllowed] = useState(false);
  const [threshold, setThreshold] = useState<number | null>(null);

  const [scoreInput, setScoreInput] = useState('');
  const [scoreErr, setScoreErr] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pendingScore, setPendingScore] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [txError, setTxError] = useState<unknown | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Check allowlist status and load violation threshold.
  useEffect(() => {
    if (!connectedAddress) {
      setChecking(false);
      setAllowed(false);
      return;
    }

    let cancelled = false;

    async function check() {
      setChecking(true);
      const [attestorStatus, violationThreshold] = await Promise.all([
        isAttestor(connectedAddress!),
        getViolationThreshold().catch(() => null),
      ]);
      if (cancelled) return;
      setAllowed(attestorStatus);
      setThreshold(violationThreshold);
      setChecking(false);
    }

    void check();
    return () => {
      cancelled = true;
    };
  }, [connectedAddress]);

  if (checking || !allowed) return null;

  function validateScore(input: string): { valid: true; value: number } | { valid: false; error: string } {
    const trimmed = input.trim();
    if (!trimmed) return { valid: false, error: 'Score cannot be empty.' };
    if (!/^\d+$/.test(trimmed)) return { valid: false, error: 'Score must be an integer between 0 and 100.' };
    const num = Number(trimmed);
    if (!Number.isInteger(num) || num < 0 || num > 100) {
      return { valid: false, error: 'Score must be between 0 and 100.' };
    }
    return { valid: true, value: num };
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const result = validateScore(scoreInput);
    if (!result.valid) {
      setScoreErr(result.error);
      return;
    }
    setScoreErr(null);
    setPendingScore(result.value);
    setConfirmOpen(true);
  }

  async function handleConfirm() {
    if (pendingScore === null || !connectedAddress) return;
    setSubmitting(true);
    setTxError(null);
    setSuccessMessage(null);
    try {
      await recordAttestation({
        commitmentId,
        score: pendingScore,
        caller: connectedAddress,
      });
      setScoreInput('');
      setPendingScore(null);
      setSuccessMessage(`Attestation score of ${pendingScore} recorded successfully.`);
      onRecorded?.();
    } catch (err) {
      setTxError(err);
    } finally {
      setSubmitting(false);
      setConfirmOpen(false);
    }
  }

  const scoreNum = /^\d+$/.test(scoreInput.trim()) ? Number(scoreInput.trim()) : null;
  const belowThreshold =
    threshold !== null && scoreNum !== null && scoreNum < threshold;

  return (
    <section className="card mt" aria-labelledby="record-attestation-heading">
      <h2 id="record-attestation-heading">Record Compliance Attestation</h2>
      <p className="muted small">
        You are an authorised attestor for this contract. Submit a compliance score (0–100) for
        this commitment.
      </p>

      {txError !== null && (
        <div style={{ marginBottom: '16px' }}>
          <TxErrorNotice error={txError} />
        </div>
      )}

      {successMessage && (
        <div
          className="notice"
          role="status"
          style={{ borderColor: 'var(--ok)', color: 'var(--ok)', background: 'var(--ok-soft)', marginBottom: '16px' }}
        >
          <p>{successMessage}</p>
        </div>
      )}

      <form noValidate onSubmit={handleSubmit} style={{ marginTop: '16px' }}>
        <div className="field">
          <label htmlFor="attestation-score-input">Compliance Score (0–100)</label>
          <input
            id="attestation-score-input"
            type="number"
            min="0"
            max="100"
            value={scoreInput}
            onChange={(e) => {
              setScoreInput(e.target.value);
              if (scoreErr) setScoreErr(null);
              setSuccessMessage(null);
            }}
            placeholder="e.g. 85"
            aria-invalid={!!scoreErr}
            aria-describedby={
              scoreErr
                ? 'attestation-score-error'
                : belowThreshold
                  ? 'attestation-score-warning'
                  : undefined
            }
          />
          {scoreErr && (
            <span id="attestation-score-error" className="err small" role="alert">
              {scoreErr}
            </span>
          )}
          {!scoreErr && belowThreshold && (
            <span
              id="attestation-score-warning"
              className="small"
              role="alert"
              style={{ color: 'var(--danger)' }}
            >
              ⚠ This score ({scoreNum}) is below the current violation threshold ({threshold}). Submitting
              will mark this commitment as <b>Violated</b>.
            </span>
          )}
        </div>
        <div style={{ marginTop: '12px' }}>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting || !scoreInput.trim()}
          >
            Record Attestation
          </button>
        </div>
      </form>

      <ConfirmDialog
        open={confirmOpen}
        title="Record Attestation?"
        description={
          belowThreshold && pendingScore !== null && threshold !== null
            ? `Submit a score of ${pendingScore} for commitment #${commitmentId}? ⚠ This score is below the violation threshold (${threshold}) and will mark this commitment as Violated.`
            : `Submit a compliance score of ${pendingScore} for commitment #${commitmentId}?`
        }
        confirmLabel="Submit"
        destructive={belowThreshold}
        pending={submitting}
        onConfirm={() => void handleConfirm()}
        onCancel={() => {
          if (!submitting) {
            setConfirmOpen(false);
            setPendingScore(null);
          }
        }}
      />
    </section>
  );
}
