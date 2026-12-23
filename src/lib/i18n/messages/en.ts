/**
 * English message catalog — the canonical set of keys for the entire app.
 *
 * Rules:
 * - Keys are camelCase paths, never nested (keeps the type simple).
 * - Values may contain `{name}` placeholders; `t(key, { name: value })` fills them.
 * - This file is the source of truth; all other locales fall back to it.
 */
export const en = {
  // ── Header ─────────────────────────────────────────────────────────────────
  'header.home': 'CommitLabs home',
  'header.nav.create': 'Create',
  'header.nav.dashboard': 'Dashboard',
  'header.nav.activity': 'Activity',
  'header.nav.docs': 'Docs',
  'header.network.label': 'Stellar network',
  'header.wallet.connect': 'Connect wallet',
  'header.wallet.connecting': 'Connecting...',
  'header.wallet.disconnect.title': 'Disconnect wallet',

  // ── Footer ─────────────────────────────────────────────────────────────────
  'footer.tagline': 'Liquidity as a commitment on Stellar Soroban',
  'footer.link.docs': 'Docs',
  'footer.link.protocol': 'Protocol health',
  'footer.link.admin': 'Admin',
  'footer.link.liveDemo': 'Live demo',
  'footer.link.github': 'GitHub',

  // ── Dashboard ──────────────────────────────────────────────────────────────
  'dashboard.title': 'My commitments',
  'dashboard.empty': 'No commitments yet.',
  'dashboard.createFirst': 'Create your first commitment',
  'dashboard.loadSamples': 'Load sample data',
  'dashboard.clearSamples': 'Clear sample data',
  'dashboard.balance.loading': 'Checking balance…',
  'dashboard.balance.fund': 'Fund testnet account',
  'dashboard.action.exit': 'Exit early',
  'dashboard.action.fund': 'Fund',
  'dashboard.action.cancel': 'Cancel',
  'dashboard.action.remove': 'Remove',
  'dashboard.action.settle': 'Settle',

  // ── Create wizard ──────────────────────────────────────────────────────────
  'create.title': 'Create a commitment',
  'create.step.type': 'Type',
  'create.step.configure': 'Configure',
  'create.step.review': 'Review',
  'create.step.done': 'Done',
  'create.step.completed': '(completed)',
  'create.type.heading': 'Choose a commitment type',
  'create.configure.heading': 'Configure',
  'create.review.heading': 'Review',
  'create.done.heading': 'Commitment created',
  'create.field.asset': 'Asset',
  'create.field.amount': 'Amount',
  'create.field.days': 'Lock duration (days)',
  'create.field.amount.hint': 'Digits and an optional decimal point, up to 7 decimals (max {max} {asset}).',
  'create.field.days.hint': 'Whole days, from {min} to {max} (recommended for {type}: {recommended}+ days).',
  'create.review.type': 'Type',
  'create.review.principal': 'Principal',
  'create.review.duration': 'Duration',
  'create.review.apy': 'Target APY',
  'create.review.projectedYield': 'Projected yield',
  'create.review.exitPenalty': 'Early exit penalty',
  'create.review.maxLoss': 'Max loss tolerance',
  'create.review.agree': 'I understand leaving early applies the penalty and these terms cannot be changed.',
  'create.review.onChainMode': 'On-chain mode: submitting will create and fund your commitment on {network} using your connected wallet.',
  'create.review.demoMode': 'Demo mode: the commitment is recorded in this browser. Connect a wallet{extra} to submit on-chain.',
  'create.review.demoMode.extraWithContract': '',
  'create.review.demoMode.extraWithoutContract': ' and configure an escrow contract on {network}',
  'create.btn.continue': 'Continue',
  'create.btn.back': 'Back',
  'create.btn.review': 'Review',
  'create.btn.create': 'Create commitment',
  'create.btn.creating': 'Creating…',
  'create.btn.funding': 'Funding…',
  'create.btn.retryFund': 'Retry funding',
  'create.btn.retrying': 'Retrying funding…',
  'create.btn.goToDashboard': 'Go to dashboard',
  'create.btn.createAnother': 'Create another',
  'create.fallbackParams': 'Could not verify on-chain parameters. Displaying default protocol parameters.',
  'create.unfunded.message': 'Commitment #{id} was created on-chain (status: created, awaiting funding), but funding did not complete. Retry funding to lock your tokens in escrow.',
  'create.done.detail': '{id} · {amount} {asset} for {days} days',
  'create.done.viewTx': 'View transaction on Stellar Expert',
  'create.done.viewContract': 'View escrow contract on Stellar Expert',
  'create.announce.step': 'Step {step} of {total}: {label}',
  'create.announce.creating': 'Creating commitment on-chain…',
  'create.announce.funding': 'Commitment created. Funding escrow…',
  'create.announce.fundFailed': 'Commitment created on-chain, but funding failed. You can retry funding.',
  'create.announce.txFailed': 'Transaction failed. Review the error notice and try again.',
  'create.announce.retrying': 'Retrying escrow funding…',
  'create.announce.retryFailed': 'Retry funding failed. Review the error notice and try again.',
} as const;

export type MessageKey = keyof typeof en;
export type Messages = typeof en;
