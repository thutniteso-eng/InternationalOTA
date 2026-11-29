import { t, type BuiltinLocale } from '@internationalota/i18n';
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
      </div>
    </footer>
  );
}
