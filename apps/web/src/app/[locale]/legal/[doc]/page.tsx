import { t } from '@internationalota/i18n';
import { isValidLegalDocType } from '@internationalota/shared';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { LegalDocumentView } from '@/components/legal/LegalDocumentView';
import { SiteHeader } from '@/components/SiteHeader';
import { isSupportedWebLocale } from '@/i18n/config';
import { fetchPublicLegalDocument, fetchPublicLegalVersions } from '@/lib/legal-api';

export const dynamic = 'force-dynamic';

export default async function PublicLegalPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; doc: string }>;
  searchParams: Promise<{ version?: string }>;
}): Promise<React.JSX.Element> {
  const { locale, doc } = await params;
  const query = await searchParams;
  if (!isSupportedWebLocale(locale) || !isValidLegalDocType(doc)) {
    notFound();
  }

  const requestedVersion =
    typeof query.version === 'string' && /^\d+$/.test(query.version.trim())
      ? Number.parseInt(query.version.trim(), 10)
      : undefined;

  const [document, versionsResp] = await Promise.all([
    fetchPublicLegalDocument(doc, locale, requestedVersion),
    fetchPublicLegalVersions(doc, locale),
  ]);

  const alternateHrefs = {
    vi: `/vi/legal/${doc}`,
    en: `/en/legal/${doc}`,
  } as const;

  if (!document) {
    return (
      <div className="pageFrame">
        <SiteHeader locale={locale} alternateHrefs={alternateHrefs} />
        <main className="mainContent">
          <div className="emptyStateCard">
            <h1>{t(locale, 'legal.page.notFoundTitle')}</h1>
            <p>{t(locale, 'legal.page.notFoundBody')}</p>
            <Link href={`/${locale}`} className="primaryButton">
              {t(locale, 'demo.nav.home')}
            </Link>
          </div>
        </main>
      </div>
    );
  }

  const versionCount = versionsResp?.versions.length ?? 1;
  const isCurrentVersion =
    versionsResp?.currentVersion === null || versionsResp?.currentVersion === undefined
      ? true
      : document.version === versionsResp.currentVersion;

  return (
    <div className="pageFrame">
      <SiteHeader locale={locale} alternateHrefs={alternateHrefs} />
      <main className="mainContent">
        <LegalDocumentView
          locale={locale}
          doc={document}
          versionCount={versionCount}
          isCurrentVersion={isCurrentVersion}
        />
      </main>
    </div>
  );
}
