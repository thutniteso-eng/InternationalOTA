import { t } from '@internationalota/i18n';
import { isValidLegalDocType } from '@internationalota/shared';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { SiteHeader } from '@/components/SiteHeader';
import { isSupportedWebLocale } from '@/i18n/config';
import { fetchPublicLegalVersions, formatLegalDate } from '@/lib/legal-api';

export const dynamic = 'force-dynamic';

export default async function PublicLegalVersionsPage({
  params,
}: {
  params: Promise<{ locale: string; doc: string }>;
}): Promise<React.JSX.Element> {
  const { locale, doc } = await params;
  if (!isSupportedWebLocale(locale) || !isValidLegalDocType(doc)) {
    notFound();
  }

  const versionsResp = await fetchPublicLegalVersions(doc, locale);
  const docTitle = t(locale, `legal.docTypes.${doc}`);

  const alternateHrefs = {
    vi: `/vi/legal/${doc}/versions`,
    en: `/en/legal/${doc}/versions`,
  } as const;

  return (
    <div className="pageFrame">
      <SiteHeader locale={locale} alternateHrefs={alternateHrefs} />
      <main className="mainContent">
        <section className="legalArticle" data-testid="legal-versions-page">
          <div className="legalMetaRow">
            <Link href={`/${locale}/legal/${doc}`} className="textLink">
              {t(locale, 'legal.page.backToCurrentLink')}
            </Link>
          </div>

          <header className="legalHeader">
            <h1 className="pageTitle">{t(locale, 'legal.page.versionsTitle', { docTitle })}</h1>
          </header>

          {!versionsResp || versionsResp.versions.length === 0 ? (
            <div className="emptyStateCard">
              <p>{t(locale, 'legal.page.notFoundBody')}</p>
            </div>
          ) : (
            <ul className="legalVersionList">
              {versionsResp.versions.map((item) => (
                <li key={item.version} className="legalVersionCard">
                  <div className="legalVersionCardTop">
                    <Link
                      href={`/${locale}/legal/${doc}?version=${item.version}`}
                      className="legalVersionTitleLink"
                    >
                      {item.title}
                    </Link>
                    <div className="legalVersionBadges">
                      <span
                        className={
                          item.isCurrent
                            ? 'statusChip statusChipPaid'
                            : 'statusChip statusChipMuted'
                        }
                      >
                        {item.isCurrent
                          ? t(locale, 'legal.page.currentBadge')
                          : t(locale, 'legal.page.scheduledBadge')}
                      </span>
                      <span
                        className={
                          item.isLawyerReviewed
                            ? 'statusChip statusChipPaid'
                            : 'statusChip statusChipWarn'
                        }
                      >
                        {item.isLawyerReviewed
                          ? t(locale, 'legal.page.reviewedBadge')
                          : t(locale, 'legal.page.draftBanner')}
                      </span>
                    </div>
                  </div>
                  <p className="mutedText">
                    {t(locale, 'legal.page.versionMeta', {
                      version: item.version,
                      effectiveFrom: formatLegalDate(item.effectiveFrom, locale),
                    })}
                    {' · '}
                    {t(locale, 'legal.page.publishedAtLabel', {
                      date: formatLegalDate(item.publishedAt, locale),
                    })}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
