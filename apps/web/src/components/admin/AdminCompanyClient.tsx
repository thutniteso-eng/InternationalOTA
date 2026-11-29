'use client';

import { t, type BuiltinLocale } from '@internationalota/i18n';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  adminApiFetch,
  type AdminCompanyProfileResponseDto,
  type CompanyProfileDto,
  type CompanyProfileHistoryEntryDto,
} from '@/lib/admin-api';
import { generateIdempotencyKey } from '@/lib/booking-api';

export interface CompanyFormState {
  readonly legalName: string;
  readonly tradeName: string;
  readonly taxCode: string;
  readonly businessRegistrationNo: string;
  readonly address: string;
  readonly phone: string;
  readonly email: string;
  readonly website: string;
  readonly representativeName: string;
  readonly travelLicenceNo: string;
  readonly ecommerceRegistrationNo: string;
  readonly isPlaceholder: boolean;
  readonly reason: string;
}

function profileToFormState(profile: CompanyProfileDto): CompanyFormState {
  return {
    legalName: profile.legalName,
    tradeName: profile.tradeName,
    taxCode: profile.taxCode,
    businessRegistrationNo: profile.businessRegistrationNo,
    address: profile.address,
    phone: profile.phone,
    email: profile.email,
    website: profile.website,
    representativeName: profile.representativeName,
    travelLicenceNo: profile.travelLicenceNo ?? '',
    ecommerceRegistrationNo: profile.ecommerceRegistrationNo ?? '',
    isPlaceholder: profile.isPlaceholder,
    reason: '',
  };
}

export function AdminCompanyView({
  locale,
  profile,
  history,
  form,
  confirmOpen,
  submitting,
  successVersion,
  errorMessage,
  onFieldChange,
  onTogglePlaceholder,
  onRequestSave,
  onConfirmSave,
  onCancelConfirm,
}: {
  readonly locale: BuiltinLocale;
  readonly profile: CompanyProfileDto;
  readonly history: readonly CompanyProfileHistoryEntryDto[];
  readonly form: CompanyFormState;
  readonly confirmOpen: boolean;
  readonly submitting: boolean;
  readonly successVersion: number | null;
  readonly errorMessage: string | null;
  readonly onFieldChange: (field: keyof CompanyFormState, value: string) => void;
  readonly onTogglePlaceholder: (checked: boolean) => void;
  readonly onRequestSave: (e: FormEvent) => void;
  readonly onConfirmSave: () => void;
  readonly onCancelConfirm: () => void;
}): React.JSX.Element {
  return (
    <div className="adminStack">
      <header className="widgetCard">
        <div className="bookingHeaderRow">
          <h1 className="pageTitle">{t(locale, 'admin.company.title')}</h1>
          <div className="adminTagRow">
            <span className="statusChip statusChipConfirmed" data-testid="company-version-badge">
              {t(locale, 'admin.company.versionBadge', { version: profile.version })}
            </span>
            {profile.isPlaceholder ? (
              <span
                className="statusChip statusChipPending"
                data-testid="company-placeholder-badge"
              >
                {t(locale, 'admin.company.placeholderBadge')}
              </span>
            ) : null}
          </div>
        </div>
        <p className="pageSubtitle">{t(locale, 'admin.company.subtitle')}</p>
        <p className="resultMeta">{t(locale, 'admin.company.readOnlyHint')}</p>
      </header>

      {successVersion !== null ? (
        <div className="successBox" role="status" data-testid="company-save-success">
          {t(locale, 'admin.company.saveSuccess', { version: successVersion })}
        </div>
      ) : null}

      {errorMessage ? (
        <div className="errorBox" role="alert" data-testid="company-save-error">
          {errorMessage}
        </div>
      ) : null}

      <section className="widgetCard">
        <form onSubmit={onRequestSave} className="adminStack">
          <div className="adminFormGrid">
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.company.legalName')}</span>
              <input
                type="text"
                className="adminInput"
                value={form.legalName}
                onChange={(e) => onFieldChange('legalName', e.target.value)}
                required
                data-testid="company-input-legalName"
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.company.tradeName')}</span>
              <input
                type="text"
                className="adminInput"
                value={form.tradeName}
                onChange={(e) => onFieldChange('tradeName', e.target.value)}
                required
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.company.taxCode')}</span>
              <input
                type="text"
                className="adminInput"
                value={form.taxCode}
                onChange={(e) => onFieldChange('taxCode', e.target.value)}
                required
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.company.businessRegistrationNo')}</span>
              <input
                type="text"
                className="adminInput"
                value={form.businessRegistrationNo}
                onChange={(e) => onFieldChange('businessRegistrationNo', e.target.value)}
                required
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.company.address')}</span>
              <input
                type="text"
                className="adminInput"
                value={form.address}
                onChange={(e) => onFieldChange('address', e.target.value)}
                required
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.company.phone')}</span>
              <input
                type="text"
                className="adminInput"
                value={form.phone}
                onChange={(e) => onFieldChange('phone', e.target.value)}
                required
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.company.email')}</span>
              <input
                type="email"
                className="adminInput"
                value={form.email}
                onChange={(e) => onFieldChange('email', e.target.value)}
                required
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.company.website')}</span>
              <input
                type="url"
                className="adminInput"
                value={form.website}
                onChange={(e) => onFieldChange('website', e.target.value)}
                required
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.company.representativeName')}</span>
              <input
                type="text"
                className="adminInput"
                value={form.representativeName}
                onChange={(e) => onFieldChange('representativeName', e.target.value)}
                required
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.company.travelLicenceNo')}</span>
              <input
                type="text"
                className="adminInput"
                value={form.travelLicenceNo}
                onChange={(e) => onFieldChange('travelLicenceNo', e.target.value)}
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.company.ecommerceRegistrationNo')}</span>
              <input
                type="text"
                className="adminInput"
                value={form.ecommerceRegistrationNo}
                onChange={(e) => onFieldChange('ecommerceRegistrationNo', e.target.value)}
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.common.optionalReasonLabel')}</span>
              <input
                type="text"
                className="adminInput"
                value={form.reason}
                placeholder={t(locale, 'admin.common.reasonPlaceholder')}
                onChange={(e) => onFieldChange('reason', e.target.value)}
              />
            </label>
          </div>

          <label className="adminCheckRow">
            <input
              type="checkbox"
              checked={form.isPlaceholder}
              onChange={(e) => onTogglePlaceholder(e.target.checked)}
              data-testid="company-checkbox-placeholder"
            />
            <span>{t(locale, 'admin.company.isPlaceholder')}</span>
          </label>

          {!confirmOpen ? (
            <div>
              <button
                type="submit"
                className="primaryButton"
                disabled={submitting}
                data-testid="company-review-save-btn"
              >
                {t(locale, 'admin.company.saveButton')}
              </button>
            </div>
          ) : (
            <section className="cancelConfirmBox" data-testid="company-confirm-panel">
              <h2 className="sectionHeading">
                {t(locale, 'admin.company.confirmTitle', { nextVersion: profile.version + 1 })}
              </h2>
              <p className="quoteMetaNote">{t(locale, 'admin.company.confirmHint')}</p>
              <div className="adminActionRow">
                <button
                  type="button"
                  className="primaryButton"
                  disabled={submitting}
                  onClick={onConfirmSave}
                  data-testid="company-confirm-save-btn"
                >
                  {submitting
                    ? t(locale, 'admin.common.loading')
                    : t(locale, 'admin.company.confirmSubmit')}
                </button>
                <button
                  type="button"
                  className="secondaryButton"
                  disabled={submitting}
                  onClick={onCancelConfirm}
                >
                  {t(locale, 'admin.common.cancelAction')}
                </button>
              </div>
            </section>
          )}
        </form>
      </section>

      <section className="widgetCard" data-testid="company-history-section">
        <h2 className="sectionHeading">{t(locale, 'admin.company.historyTitle')}</h2>
        {history.length === 0 ? (
          <p className="resultMeta">{t(locale, 'admin.company.noHistory')}</p>
        ) : (
          <ul className="adminList">
            {history.map((entry) => (
              <li key={entry.version} className="adminListItem">
                <div className="adminRowTop">
                  <strong>
                    {t(locale, 'admin.company.versionBadge', { version: entry.version })}
                  </strong>
                  <span className="resultMeta">{entry.createdBy}</span>
                </div>
                <ul className="bulletList">
                  {entry.changes.map((c) => (
                    <li key={`${entry.version}-${c.field}`}>
                      <code>{c.field}</code>
                      {': '}
                      <span>{c.previous === null ? '—' : String(c.previous)}</span>
                      {' → '}
                      <strong>{c.current === null ? '—' : String(c.current)}</strong>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export function AdminCompanyClient({
  locale,
}: {
  readonly locale: BuiltinLocale;
}): React.JSX.Element {
  const [data, setData] = useState<AdminCompanyProfileResponseDto | null>(null);
  const [form, setForm] = useState<CompanyFormState | null>(null);
  const [loading, setLoading] = useState(true);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [successVersion, setSuccessVersion] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadData = useCallback(async (): Promise<void> => {
    setLoading(true);
    setErrorMessage(null);
    const res = await adminApiFetch<AdminCompanyProfileResponseDto>('/api/admin/settings/company');
    if (res.ok) {
      setData(res.data);
      setForm(profileToFormState(res.data.profile));
    } else {
      setErrorMessage(res.message ?? t(locale, 'admin.common.actionError'));
    }
    setLoading(false);
  }, [locale]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleConfirmSave(): Promise<void> {
    if (!form) {
      return;
    }
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessVersion(null);
    const res = await adminApiFetch<AdminCompanyProfileResponseDto>('/api/admin/settings/company', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': generateIdempotencyKey(),
      },
      body: JSON.stringify({
        legalName: form.legalName,
        tradeName: form.tradeName,
        taxCode: form.taxCode,
        businessRegistrationNo: form.businessRegistrationNo,
        address: form.address,
        phone: form.phone,
        email: form.email,
        website: form.website,
        representativeName: form.representativeName,
        travelLicenceNo: form.travelLicenceNo.trim() || null,
        ecommerceRegistrationNo: form.ecommerceRegistrationNo.trim() || null,
        isPlaceholder: form.isPlaceholder,
        ...(form.reason.trim() ? { reason: form.reason.trim() } : {}),
      }),
    });
    setSubmitting(false);
    if (!res.ok) {
      setErrorMessage(res.message ?? t(locale, 'admin.common.actionError'));
      return;
    }
    setData(res.data);
    setForm(profileToFormState(res.data.profile));
    setConfirmOpen(false);
    setSuccessVersion(res.data.profile.version);
  }

  if (loading || !data || !form) {
    return (
      <div className="widgetCard">
        {errorMessage ? (
          <div className="errorBox" role="alert">
            {errorMessage}
          </div>
        ) : (
          <p className="resultMeta">{t(locale, 'admin.common.loading')}</p>
        )}
      </div>
    );
  }

  return (
    <AdminCompanyView
      locale={locale}
      profile={data.profile}
      history={data.history}
      form={form}
      confirmOpen={confirmOpen}
      submitting={submitting}
      successVersion={successVersion}
      errorMessage={errorMessage}
      onFieldChange={(field, value) => {
        setForm((prev) => (prev ? { ...prev, [field]: value } : prev));
      }}
      onTogglePlaceholder={(checked) => {
        setForm((prev) => (prev ? { ...prev, isPlaceholder: checked } : prev));
      }}
      onRequestSave={(e) => {
        e.preventDefault();
        setErrorMessage(null);
        setConfirmOpen(true);
      }}
      onConfirmSave={() => {
        void handleConfirmSave();
      }}
      onCancelConfirm={() => {
        setConfirmOpen(false);
      }}
    />
  );
}
