import { t, type BuiltinLocale } from '@internationalota/i18n';
import { LEGAL_DOC_TYPES } from '@internationalota/shared';
import Link from 'next/link';
import { formatLegalDate, type PublicLegalDocDto } from '@/lib/legal-api';

export function LegalDocumentView({
  locale,
  doc,
  versionCount,
  isCurrentVersion = true,
}: {
  readonly locale: BuiltinLocale;
  readonly doc: PublicLegalDocDto;
  readonly versionCount: number;
  readonly isCurrentVersion?: boolean;
}): React.JSX.Element {
  const effectiveLabel = formatLegalDate(doc.effectiveFrom, locale);
  const metaKey = isCurrentVersion ? 'legal.page.versionMeta' : 'legal.page.scheduledMeta';

  return (
    <article className="legalArticle" data-testid="legal-document-article">
      {!doc.isLawyerReviewed ? (
        <aside className="legalDraftBanner" role="note" data-testid="legal-draft-banner">
          <strong>{t(locale, 'legal.page.draftBanner')}</strong>
        </aside>
      ) : (
        <div className="legalReviewedRow">
          <span className="statusChip statusChipPaid">{t(locale, 'legal.page.reviewedBadge')}</span>
        </div>
      )}

      <header className="legalHeader">
        <p className="eyebrow">{t(locale, `legal.docTypes.${doc.docType}`)}</p>
        <h1 className="pageTitle">{doc.title}</h1>
        <div className="legalMetaRow">
          <span className="mutedText">
            {t(locale, metaKey, {
              version: doc.version,
              effectiveFrom: effectiveLabel,
            })}
          </span>
          <Link
            href={`/${locale}/legal/${doc.docType}/versions`}
            className="textLink"
            data-testid="legal-versions-link"
          >
            {t(locale, 'legal.page.viewVersionsLink', { count: versionCount })}
          </Link>
        </div>
      </header>

      <div
        className="legalMarkdownBody"
        data-testid="legal-rendered-body"
        dangerouslySetInnerHTML={{ __html: doc.renderedHtml }}
      />

      <section className="legalCrossNav" aria-label={t(locale, 'legal.page.otherDocsTitle')}>
        <h2 className="sectionHeading">{t(locale, 'legal.page.otherDocsTitle')}</h2>
        <ul className="legalCrossLinks">
          {LEGAL_DOC_TYPES.map((dt) => (
            <li key={dt}>
              <Link
                href={`/${locale}/legal/${dt}`}
                className={dt === doc.docType ? 'textLink legalCrossLinkActive' : 'textLink'}
              >
                {t(locale, `legal.docTypes.${dt}`)}
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </article>
  );
}
