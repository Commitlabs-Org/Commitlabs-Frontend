'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useWallet } from './WalletProvider';
import { shortAddress } from '@/lib/format';
import { useNetwork } from './NetworkProvider';
import { NETWORKS, NETWORK_IDS, type NetworkId } from '@/lib/network';
import { ThemeToggle } from './ThemeToggle';
import { NotificationBell } from './NotificationBell';
import { useT } from '@/lib/i18n/useT';
import { useLocale } from '@/lib/i18n/LocaleProvider';
import { SUPPORTED_LOCALES } from '@/lib/i18n/locale';
import { explorerTx } from '@/lib/config';
import { useTrackedTransactions } from './TxTrackerProvider';
import type React from 'react';

export function Header() {
  const t = useT();
  const { locale, setLocale } = useLocale();
  const path = usePathname();
  const { status, address, networkPassphrase, connect, disconnect } = useWallet();
  const { network, setNetwork } = useNetwork();
  const pendingTransactions = useTrackedTransactions().filter((tx) => tx.network === network);
  const walletNetwork = networkPassphrase
    ? (Object.values(NETWORKS).find((n) => n.passphrase === networkPassphrase)?.label ??
      networkPassphrase)
    : null;

  // Announce account changes via aria-live for screen readers.
  const [announcement, setAnnouncement] = useState('');
  const prevAddressRef = useRef<string | null>(null);

  useEffect(() => {
    const prev = prevAddressRef.current;
    prevAddressRef.current = address;
    // Only announce when both prev and current are set and they differ (account switch).
    if (prev !== null && address !== null && prev !== address) {
      setAnnouncement(`Wallet account switched to ${shortAddress(address)}.`);
      const timer = window.setTimeout(() => setAnnouncement(''), 3_000);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [address]);

  const LINKS = [
    { href: '/create', label: t('header.nav.create') },
    { href: '/dashboard', label: t('header.nav.dashboard') },
    { href: '/activity', label: t('header.nav.activity') },
    { href: '/docs', label: t('header.nav.docs') },
  ];

  return (
    <header className="header">
      {/* Polite live region for account-change announcements */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
      <div className="container header-inner">
        <Link href="/" className="brand" aria-label={t('header.home')}>
          <span className="brand-mark" aria-hidden="true" />
          CommitLabs
        </Link>
        <nav className="nav" aria-label="Primary">
          {LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className={path?.startsWith(l.href) ? 'nav-link active' : 'nav-link'}
              aria-current={path?.startsWith(l.href) ? 'page' : undefined}
            >
              {l.label}
            </Link>
          ))}
        </nav>
        <label className="sr-only" htmlFor="network-select">
          {t('header.network.label')}
        </label>
        <select
          id="network-select"
          className="network-select"
          value={network}
          onChange={(e) => setNetwork(e.target.value as NetworkId)}
        >
          {NETWORK_IDS.map((id) => (
            <option key={id} value={id}>
              {NETWORKS[id].label}
            </option>
          ))}
        </select>
        <label className="sr-only" htmlFor="locale-select">
          Language
        </label>
        <select
          id="locale-select"
          className="network-select"
          value={locale}
          onChange={(e) => setLocale(e.target.value as typeof SUPPORTED_LOCALES[number])}
          aria-label="Language"
        >
          {SUPPORTED_LOCALES.map((l) => (
            <option key={l} value={l}>
              {l.toUpperCase()}
            </option>
          ))}
        </select>
        <NotificationBell />
        {pendingTransactions.length > 0 ? (
          <details className="tx-tracker">
            <summary className="btn btn-ghost" aria-label={`${pendingTransactions.length} pending transactions`}>
              Pending <span className="tx-tracker-count">{pendingTransactions.length}</span>
            </summary>
            <ul className="tx-tracker-list" aria-label="Pending transactions">
              {pendingTransactions.map((tx) => (
                <li key={tx.hash}>
                  <a href={explorerTx(tx.hash)} target="_blank" rel="noreferrer">
                    {tx.method}
                    {tx.commitmentId ? ` · Commitment #${tx.commitmentId}` : ''}
                  </a>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        <ThemeToggle />
        {status === 'connected' && address ? (
          <button className="btn btn-ghost" onClick={disconnect} title={t('header.wallet.disconnect.title')}>
            <span className="dot" /> {shortAddress(address)}
            {walletNetwork ? <span className="wallet-network"> · {walletNetwork}</span> : null}
          </button>
        ) : (
          <button className="btn btn-primary" onClick={connect} disabled={status === 'connecting'}>
            {status === 'connecting' ? t('header.wallet.connecting') : t('header.wallet.connect')}
          </button>
        )}
      </div>
    </header>
  );
}
