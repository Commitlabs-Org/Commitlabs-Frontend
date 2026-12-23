'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { LIVE_URL, REPO_URL } from '@/lib/config';
import { useWallet } from '@/components/WalletProvider';
import { useNetwork } from './NetworkProvider';
import { useT } from '@/lib/i18n/useT';

export function Footer() {
  const t = useT();
  const { status, address } = useWallet();
  const { config } = useNetwork();
  const [isAdmin, setIsAdmin] = useState(false);

  useEffect(() => {
    let active = true;
    if (status !== 'connected' || !address) {
      setIsAdmin(false);
      return;
    }

    import('@/lib/soroban/admin')
      .then(({ getAdmin }) => getAdmin())
      .then((admin) => {
        if (active) {
          setIsAdmin(Boolean(admin && admin.toUpperCase() === address.toUpperCase()));
        }
      })
      .catch(() => {
        if (active) setIsAdmin(false);
      });

    return () => {
      active = false;
    };
  }, [status, address]);

  return (
    <footer className="footer">
      <div className="container footer-inner">
        <span>CommitLabs &middot; {t('footer.tagline')}</span>
        <span className="footer-links">
          <Link href="/docs">{t('footer.link.docs')}</Link>
          <Link href="/protocol">{t('footer.link.protocol')}</Link>
          {isAdmin && <Link href="/admin">{t('footer.link.admin')}</Link>}
          <a href={LIVE_URL} target="_blank" rel="noreferrer">
            {t('footer.link.liveDemo')}
          </a>
          <a href={REPO_URL} target="_blank" rel="noreferrer">
            {t('footer.link.github')}
          </a>
          <a href={config.networkDetails.explorerBaseUrl} target="_blank" rel="noreferrer">
            {config.networkDetails.label} explorer
          </a>
        </span>
      </div>
    </footer>
  );
}
