import { t, type BuiltinLocale } from '@internationalota/i18n';
import { LEGAL_DOC_TYPES } from '@internationalota/shared';
import Link from 'next/link';
import type { PublicCompanyDto } from '@/lib/settings-api';

export function CompanyFooter({
  locale,
  company,
}: {
  readonly locale: BuiltinLocale;
  readonly company: PublicCompanyDto | null;
}): React.JSX.Element {
  return (
    <footer className="siteFooter" data-testid="company-footer">
      <div className="siteFooterInner">
        {company ? (
          <>
            <p className="footerCompanyTitle">
              <strong>{company.legalName}</strong>
              {company.isPlaceholder ? (
                <span className="statusChip statusChipMuted" data-testid="footer-demo-badge">
                  {t(locale, 'demo.footer.demoNotice')}
                </span>
              ) : null}
            </p>
            <p className="footerCompanyMeta">
              <span>{t(locale, 'demo.footer.taxCode', { taxCode: company.taxCode })}</span>
              {' · '}
              <span>{company.address}</span>
              {' · '}
              <span>{company.phone}</span>
              {' · '}
              <span>{company.email}</span>
            </p>
          </>
        ) : (
          <p className="footerCompanyMeta">{t(locale, 'demo.banner')}</p>
        )}

        <nav
          className="footerLegalLinks"
          aria-label={t(locale, 'legal.footer.navLabel')}
          data-testid="footer-legal-links"
        >
          {LEGAL_DOC_TYPES.map((docType) => (
            <Link key={docType} href={`/${locale}/legal/${docType}`} className="footerLegalLink">
              {t(locale, `legal.docTypes.${docType}`)}
            </Link>
          ))}
        </nav>
      </div>
    </footer>
  );
}
