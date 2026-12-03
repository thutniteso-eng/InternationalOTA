'use client';

import { t, type BuiltinLocale } from '@internationalota/i18n';
import Link from 'next/link';
import { useEffect, useState } from 'react';

const COOKIE_DISMISS_STORAGE_KEY = 'ota.essentialCookiesNotice.dismissed.v1';

export function CookieNoticeBanner({
  locale,
}: {
  readonly locale: BuiltinLocale;
}): React.JSX.Element | null {
  const [dismissed, setDismissed] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(COOKIE_DISMISS_STORAGE_KEY);
      if (saved === '1') {
        setDismissed(true);
      }
    } catch {
      // Ignore storage access restriction cleanly.
    } finally {
      setHydrated(true);
    }
  }, []);

  if (hydrated && dismissed) {
    return null;
  }

  const handleDismiss = (): void => {
    setDismissed(true);
    try {
      window.localStorage.setItem(COOKIE_DISMISS_STORAGE_KEY, '1');
    } catch {
      // Ignore storage write restriction cleanly.
    }
  };

  return (
    <aside
      className="cookieNoticeBar"
      aria-label={t(locale, 'legal.cookie.bannerAria')}
      data-testid="cookie-notice-banner"
    >
      <div className="cookieNoticeInner">
        <div className="cookieNoticeText">
          <strong>{t(locale, 'legal.cookie.title')}</strong>
          <span>{t(locale, 'legal.cookie.description')}</span>
          <Link href={`/${locale}/legal/privacy`} className="textLink">
            {t(locale, 'legal.cookie.privacyLink')}
          </Link>
        </div>
        <button
          type="button"
          className="secondaryButton"
          data-testid="cookie-notice-dismiss"
          onClick={handleDismiss}
        >
          {t(locale, 'legal.cookie.dismissButton')}
        </button>
      </div>
    </aside>
  );
}
