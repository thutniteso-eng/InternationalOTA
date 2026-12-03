import '@/styles/globals.css';
import { t } from '@internationalota/i18n';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { CompanyFooter } from '@/components/CompanyFooter';
import { DemoBanner } from '@/components/DemoBanner';
import { CookieNoticeBanner } from '@/components/legal/CookieNoticeBanner';
import {
  buildHreflangAlternates,
  isSupportedWebLocale,
  SUPPORTED_WEB_LOCALES,
} from '@/i18n/config';
import { fetchPublicCompany } from '@/lib/settings-api';

export function generateStaticParams(): Array<{ locale: string }> {
  return SUPPORTED_WEB_LOCALES.map((locale) => ({ locale }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  if (!isSupportedWebLocale(locale)) {
    return {};
  }

  return {
    title: t(locale, 'demo.list.pageTitle'),
    description: t(locale, 'demo.list.pageDescription'),
    alternates: buildHreflangAlternates(locale),
  };
}

export default async function LocaleLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isSupportedWebLocale(locale)) {
    notFound();
  }

  const company = await fetchPublicCompany();

  return (
    <html lang={locale}>
      <body>
        <DemoBanner locale={locale} />
        {children}
        <CookieNoticeBanner locale={locale} />
        <CompanyFooter locale={locale} company={company} />
      </body>
    </html>
  );
}
