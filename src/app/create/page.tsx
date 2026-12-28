'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import {
  AMOUNT_ERROR_MESSAGES,
  MAX_AMOUNT,
  formatAmount,
  parseAmount,
  parseDays,
  type DaysError,
} from '@/lib/amount';
import {
  TYPES,
  loadCommitments,
  newId,
  saveCommitments,
  specFor,
  type Commitment,
  type CommitmentType,
} from '@/lib/commitments';
import { useWallet } from '@/components/WalletProvider';
import { useProtocolStatus } from '@/components/ProtocolStatusProvider';
import { getActionPauseReason, isActionBlocked } from '@/lib/soroban/protocol-policy';
import { explorerContractUrl, explorerTx } from '@/lib/config';
import { useNetwork } from '@/components/NetworkProvider';
import { useProtocolParams } from '@/lib/protocol';
import {
  DISPLAY_APY,
  MAX_DURATION_DAYS,
  MIN_DURATION_DAYS,
  projectYieldStroops,
} from '@/lib/yield';
import { useT } from '@/lib/i18n/useT';
import { formatLocaleAmount } from '@/lib/i18n/formatLocaleAmount';
import { useLocale } from '@/lib/i18n/LocaleProvider';

import { Skeleton } from '@/components/Skeleton';
import { TxErrorNotice } from '@/components/TxErrorNotice';
import { FEE_BUFFER_STROOPS, fetchSpendableXlm } from '@/lib/wallet';

const ASSETS = ['USDC', 'XLM', 'EURC'];

const STEP_KEY_LABELS = [
  'create.step.type',
  'create.step.configure',
  'create.step.review',
  'create.step.done',
] as const;

function daysMessage(reason: DaysError, minDays: number): string {
  switch (reason) {
    case 'empty':
      return 'Enter the lock duration in days.';
    case 'invalid_characters':
      return 'Use whole days only, digits 0 to 9.';
    case 'below_min':
      return `Minimum lock is ${minDays} day${minDays === 1 ? '' : 's'}.`;
    case 'above_max':
      return `Maximum lock is ${MAX_DURATION_DAYS} days.`;
  }
}

export default function CreatePage() {
  const t = useT();
  const { locale } = useLocale();
  const { address } = useWallet();
  const { config, isContractConfigured } = useNetwork();
  const protocolStatus = useProtocolStatus();
  const isPaused = protocolStatus.status === 'ok' && protocolStatus.paused;
  const createBlocked = isActionBlocked('create_commitment', isPaused);
  const pauseReason = getActionPauseReason('create_commitment', isPaused);
  const { params, loading: paramsLoading, isFallback } = useProtocolParams();
  const [step, setStep] = useState(0);
  const [type, setType] = useState<CommitmentType>('balanced');
  const [asset, setAsset] = useState('USDC');
  const [amount, setAmount] = useState('1000');
  const [days, setDays] = useState('30');
  const [agree, setAgree] = useState(false);
  const [created, setCreated] = useState<Commitment | null>(null);
  const [pending, setPending] = useState<'creating' | 'funding' | 'retrying' | null>(null);
  const [txError, setTxError] = useState<unknown>(null);
  const [unfundedCommitment, setUnfundedCommitment] = useState<Commitment | null>(null);
  const [amountTouched, setAmountTouched] = useState(false);
  const [daysTouched, setDaysTouched] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [spendableState, setSpendableState] = useState<
    | { status: 'idle' | 'loading' }
    | { status: 'success'; spendable: bigint }
    | { status: 'unfunded'; friendbotUrl: string }
    | { status: 'error'; message: string }
  >({ status: 'idle' });
  const headingRef = useRef<HTMLHeadingElement>(null);
  const typeRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const amountRef = useRef<HTMLInputElement>(null);
  const daysRef = useRef<HTMLInputElement>(null);
  const prevStep = useRef(0);

  // On step change: move focus to the new heading and announce it. Comparing with the
  // previous step makes this a no-op on mount and on strict-mode effect replays.
  useEffect(() => {
    if (prevStep.current === step) return;
    prevStep.current = step;
    headingRef.current?.focus();
    setAnnouncement(t('create.announce.step', { step: step + 1, total: STEP_KEY_LABELS.length, label: t(STEP_KEY_LABELS[step]) }));
  }, [step]);

  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('type');
    if (t === 'safe' || t === 'balanced' || t === 'aggressive') {
      setType(t);
      setDays(String(specFor(t).minDays));
    }
  }, []);

  const spec = specFor(type);
  const currentApy = DISPLAY_APY[type];
  const penaltyBps = params.penalties[type];
  const currentPenaltyPct = penaltyBps / 100;

  const useOnChain = Boolean(address && isContractConfigured);
  const xlmOnChain = useOnChain && asset === 'XLM';

  useEffect(() => {
    if (!xlmOnChain || !address) {
      setSpendableState({ status: 'idle' });
      return;
    }
    const controller = new AbortController();
    setSpendableState({ status: 'loading' });
    fetchSpendableXlm(address, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        if (res.status === 'success') {
          setSpendableState({ status: 'success', spendable: res.spendable });
        } else if (res.status === 'unfunded') {
          setSpendableState({ status: 'unfunded', friendbotUrl: res.friendbotUrl });
        } else {
          setSpendableState({ status: 'error', message: res.message });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setSpendableState({ status: 'error', message: "Couldn't load spendable balance" });
        }
      });
    return () => controller.abort();
  }, [xlmOnChain, address]);

  // Exact fixed-point parsing; yield and penalty use the contract's integer math.
  const parsedAmount = parseAmount(amount);
  const parsedDays = parseDays(days, { min: MIN_DURATION_DAYS, max: MAX_DURATION_DAYS });
  const spendable = spendableState.status === 'success' ? spendableState.spendable : null;
  const exceedsSpendable =
    xlmOnChain && spendable !== null && parsedAmount.ok && parsedAmount.value > spendable;
  const amountErr = !parsedAmount.ok
    ? AMOUNT_ERROR_MESSAGES[parsedAmount.reason]
    : exceedsSpendable
      ? AMOUNT_ERROR_MESSAGES.insufficient_spendable
      : null;
  const daysErr = parsedDays.ok ? null : daysMessage(parsedDays.reason, MIN_DURATION_DAYS);
  const amt = parsedAmount.ok ? parsedAmount.value : 0n;
  const dur = parsedDays.ok ? parsedDays.value : 0;
  const valid = parsedAmount.ok && parsedDays.ok;
  const canReview = valid && !exceedsSpendable;
  const projected = valid ? projectYieldStroops(amt, dur, type) : 0n;
  const penalty = valid ? (amt * BigInt(penaltyBps)) / 10_000n : 0n;

  function pickType(t: CommitmentType) {
    setType(t);
  }

  function buildCommitment(id: string, txHash: string | null): Commitment {
    return {
      id,
      type,
      asset,
      amount: amt.toString(),
      durationDays: dur,
      maxLoss: spec.maxLoss,
      penalty: currentPenaltyPct,
      apy: currentApy,
      createdAt: Date.now(),
      status: 'active',
      owner: address,
      txHash,
    };
  }

  async function submit() {
    if (pending || !canReview || createBlocked) return;

    if (!useOnChain) {
      const c = buildCommitment(newId(), null);
      saveCommitments([c, ...loadCommitments().items]);
      setCreated(c);
      setStep(3);
      return;
    }

    if (isPaused || !address) return;

    setTxError(null);
    setUnfundedCommitment(null);
    setPending('creating');
    setAnnouncement(t('create.announce.creating'));

    try {
      const { createAndFundCommitment } = await import('@/lib/soroban/create');
      const result = await createAndFundCommitment({
        owner: address,
        asset,
        amount: amt,
        risk: type,
        days: dur,
        penaltyBps,
        onProgress: (stage) => {
          setPending(stage);
          setAnnouncement(
            stage === 'creating'
              ? t('create.announce.creating')
              : t('create.announce.funding')
          );
        },
      });

      if (result.status === 'funded') {
        const c = buildCommitment(result.commitmentId, result.txHash);
        saveCommitments([c, ...loadCommitments().items]);
        setCreated(c);
        setPending(null);
        setStep(3);
        return;
      }

      const recoverable = buildCommitment(result.commitmentId, result.createTxHash);
      saveCommitments([recoverable, ...loadCommitments().items]);
      setUnfundedCommitment(recoverable);
      setTxError(result.error);
      setPending(null);
      setAnnouncement(t('create.announce.fundFailed'));
    } catch (err) {
      setTxError(err);
      setPending(null);
      setAnnouncement(t('create.announce.txFailed'));
    }
  }

  async function retryFund() {
    if (pending || !unfundedCommitment || !address) return;

    setTxError(null);
    setPending('retrying');
    setAnnouncement(t('create.announce.retrying'));

    try {
      const { fundCommitment } = await import('@/lib/soroban/create');
      const { txHash } = await fundCommitment({
        commitmentId: unfundedCommitment.id,
        owner: address,
      });
      const funded: Commitment = {
        ...unfundedCommitment,
        txHash: txHash ?? unfundedCommitment.txHash,
      };
      const existing = loadCommitments().items.filter((item) => item.id !== funded.id);
      saveCommitments([funded, ...existing]);
      setUnfundedCommitment(null);
      setCreated(funded);
      setPending(null);
      setStep(3);
    } catch (err) {
      setTxError(err);
      setPending(null);
      setAnnouncement(t('create.announce.retryFailed'));
    }
  }

  function onTypeKeyDown(e: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    let next = index;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (index + 1) % TYPES.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp')
      next = (index - 1 + TYPES.length) % TYPES.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = TYPES.length - 1;
    else return;
    e.preventDefault();
    pickType(TYPES[next].id);
    typeRefs.current[next]?.focus();
  }

  function goReview() {
    if (!canReview) {
      setAttempted(true);
      (amountErr ? amountRef : daysRef).current?.focus();
      return;
    }
    setStep(2);
  }

  const showAmountErr = amountErr && (attempted || amountTouched);
  const showDaysErr = daysErr && (attempted || daysTouched);
  const describedBy = (hint: string, err: string | boolean | null | undefined) =>
    err ? `${hint} ${hint}-err` : hint;

  return (
    <section className="container page narrow">
      <h1>{t('create.title')}</h1>
      <ol className="steps" aria-label="Progress">
        {STEP_KEY_LABELS.map((key, i) => (
          <li
            key={key}
            className={i === step ? 'on' : i < step ? 'done' : ''}
            aria-current={i === step ? 'step' : undefined}
          >
            <span aria-hidden="true">{i + 1}</span> {t(key)}
            {i < step && <em className="sr-only"> {t('create.step.completed')}</em>}
          </li>
        ))}
      </ol>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      {step === 0 && (
        <div className="stack">
          <h2 ref={headingRef} tabIndex={-1} id="type-heading">
            {t('create.type.heading')}
          </h2>
          <div className="grid3" role="radiogroup" aria-labelledby="type-heading">
            {TYPES.map((t, i) => (
              <button
                key={t.id}
                ref={(el) => {
                  typeRefs.current[i] = el;
                }}
                type="button"
                role="radio"
                aria-checked={type === t.id}
                tabIndex={type === t.id ? 0 : -1}
                className={`card pick ${type === t.id ? 'selected' : ''}`}
                onClick={() => pickType(t.id)}
                onKeyDown={(e) => onTypeKeyDown(e, i)}
              >
                <h3>{t.name}</h3>
                <p className="muted">{t.tagline}</p>
                <b>{DISPLAY_APY[t.id]}% APY</b>
              </button>
            ))}
          </div>
          <div className="row end">
            <button className="btn btn-primary" onClick={() => setStep(1)}>
              {t('create.btn.continue')}
            </button>
          </div>
        </div>
      )}

      {step === 1 && (
        <div className="card stack">
          <h2 ref={headingRef} tabIndex={-1}>
            {t('create.configure.heading')}
          </h2>
          {isFallback && (
            <p className="muted small" role="note">
              {t('create.fallbackParams')}
            </p>
          )}
          <label>
            {t('create.field.asset')}
            <select value={asset} onChange={(e) => setAsset(e.target.value)}>
              {ASSETS.map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
          </label>
          <div className="field">
            <label>
              {t('create.field.amount')}
              <input
                ref={amountRef}
                inputMode="decimal"
                pattern="\d+(\.\d+)?"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                onBlur={() => setAmountTouched(true)}
                aria-invalid={!!showAmountErr}
                aria-describedby={describedBy('amount', showAmountErr)}
              />
            </label>
            <small id="amount" className="muted">
              {t('create.field.amount.hint', { max: formatLocaleAmount(MAX_AMOUNT, undefined, {}, locale), asset })}
            </small>
            {xlmOnChain && spendableState.status === 'loading' && (
              <small id="amount-spendable" className="muted">
                Spendable: checking…
              </small>
            )}
            {xlmOnChain && spendable !== null && (
              <small id="amount-spendable" className="muted">
                Spendable: {formatAmount(spendable)} XLM
              </small>
            )}
            {xlmOnChain && spendableState.status === 'unfunded' && (
              <small className="muted">
                Account not funded on testnet.{' '}
                <a href={spendableState.friendbotUrl} target="_blank" rel="noreferrer">
                  Fund with Friendbot
                </a>
              </small>
            )}
            {xlmOnChain && spendableState.status === 'error' && (
              <small className="muted">{spendableState.message}</small>
            )}
            {showAmountErr && (
              <small id="amount-err" className="err">
                {amountErr}
              </small>
            )}
          </div>
          <div className="field">
            <label>
              {t('create.field.days')}
              <input
                ref={daysRef}
                inputMode="numeric"
                pattern="\d+"
                value={days}
                onChange={(e) => setDays(e.target.value)}
                onBlur={() => setDaysTouched(true)}
                aria-invalid={!!showDaysErr}
                aria-describedby={describedBy('days', showDaysErr)}
              />
            </label>
            <small id="days" className="muted">
              {t('create.field.days.hint', { min: MIN_DURATION_DAYS, max: MAX_DURATION_DAYS, type: spec.name, recommended: spec.minDays })}
            </small>
            {showDaysErr && (
              <small id="days-err" className="err">
                {daysErr}
              </small>
            )}
          </div>
          <ul className="kv">
            <li>
              <span>{t('create.review.maxLoss')}</span>
              <b>{spec.maxLoss}%</b>
            </li>
            <li>
              <span>{t('create.review.exitPenalty')}</span>
              {paramsLoading ? (
                <Skeleton width="60px" height="20px" />
              ) : (
                <b>{currentPenaltyPct}%</b>
              )}
            </li>
            <li>
              <span>{t('create.review.projectedYield')}</span>
              <b>
                {formatLocaleAmount(projected, undefined, {}, locale)} {asset}
              </b>
            </li>
          </ul>
          <div className="row between">
            <button className="btn btn-ghost" onClick={() => setStep(0)}>
              {t('create.btn.back')}
            </button>
            <button className="btn btn-primary" onClick={goReview}>
              {t('create.btn.review')}
            </button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="card stack">
          <h2 ref={headingRef} tabIndex={-1}>
            {t('create.review.heading')}
          </h2>
          {isFallback && (
            <p className="muted small" role="note">
              {t('create.fallbackParams')}
            </p>
          )}
          <ul className="kv">
            <li>
              <span>{t('create.review.type')}</span>
              <b>{spec.name}</b>
            </li>
            <li>
              <span>{t('create.review.principal')}</span>
              <b>
                {formatLocaleAmount(amt, undefined, {}, locale)} {asset}
              </b>
            </li>
            {xlmOnChain && spendable !== null && (
              <>
                <li>
                  <span>Spendable</span>
                  <b>{formatAmount(spendable)} XLM</b>
                </li>
                <li>
                  <span>Projected fee buffer</span>
                  <b>{formatAmount(FEE_BUFFER_STROOPS)} XLM</b>
                </li>
              </>
            )}
            <li>
              <span>{t('create.review.duration')}</span>
              <b>{dur} days</b>
            </li>
            <li>
              <span>{t('create.review.apy')}</span>
              <b>{currentApy}%</b>
            </li>
            <li>
              <span>{t('create.review.projectedYield')}</span>
              <b>
                {formatLocaleAmount(projected, undefined, {}, locale)} {asset}
              </b>
            </li>
            <li>
              <span>{t('create.review.exitPenalty')}</span>
              {paramsLoading ? (
                <Skeleton width="120px" height="20px" />
              ) : (
                <b>
                  {currentPenaltyPct}% ({formatLocaleAmount(penalty, undefined, {}, locale)} {asset})
                </b>
              )}
            </li>
          </ul>
          <label className="check">
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
            {t('create.review.agree')}
          </label>
          <p className="muted small">
            {useOnChain
              ? t('create.review.onChainMode', { network: config.networkDetails.label })
              : t('create.review.demoMode', {
                  extra: isContractConfigured
                    ? t('create.review.demoMode.extraWithContract')
                    : t('create.review.demoMode.extraWithoutContract', { network: config.networkDetails.label }),
                })}
          </p>
          {txError ? <TxErrorNotice error={txError} /> : null}
          {unfundedCommitment && (
            <div className="notice" role="status">
              <p>
                {t('create.unfunded.message', { id: unfundedCommitment.id })}
              </p>
              <button
                type="button"
                className="btn btn-primary"
                disabled={Boolean(pending)}
                onClick={retryFund}
              >
                {pending === 'retrying' ? t('create.btn.retrying') : t('create.btn.retryFund')}
              </button>
            </div>
          )}
          <div className="row between wrap">
            <button
              className="btn btn-ghost"
              disabled={Boolean(pending)}
              onClick={() => setStep(1)}
            >
              {t('create.btn.back')}
            </button>
            <div className="row end wrap" style={{ gap: '12px', alignItems: 'center' }}>
              {createBlocked && (
                <span className="err small" role="status">
                  {pauseReason}
                </span>
              )}
              {!unfundedCommitment && (
                <button
                  className="btn btn-primary"
                  disabled={!agree || Boolean(pending) || createBlocked || !canReview}
                  onClick={submit}
                  title={createBlocked ? pauseReason : undefined}
                >
                  {pending === 'creating'
                    ? t('create.btn.creating')
                    : pending === 'funding'
                      ? t('create.btn.funding')
                      : t('create.btn.create')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {step === 3 && created && (
        <div className="card stack center">
          <div className="check-big" aria-hidden="true">
            &#10003;
          </div>
          <h2 ref={headingRef} tabIndex={-1}>
            {t('create.done.heading')}
          </h2>
          <p className="muted">
            {t('create.done.detail', {
              id: created.id,
              amount: formatLocaleAmount(BigInt(created.amount), undefined, {}, locale),
              asset: created.asset,
              days: created.durationDays,
            })}
          </p>
          {created.txHash && (
            <a href={explorerTx(created.txHash)} target="_blank" rel="noreferrer">
              {t('create.done.viewTx')}
            </a>
          )}
          {isContractConfigured && (
            <a
              href={explorerContractUrl(config.escrowContractId)}
              target="_blank"
              rel="noreferrer"
            >
              {t('create.done.viewContract')}
            </a>
          )}
          <div className="row center-row">
            <Link href="/dashboard" className="btn btn-primary">
              {t('create.btn.goToDashboard')}
            </Link>
            <button
              className="btn btn-ghost"
              onClick={() => {
                setStep(0);
                setAgree(false);
                setCreated(null);
                setTxError(null);
                setUnfundedCommitment(null);
              }}
            >
              {t('create.btn.createAnother')}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
