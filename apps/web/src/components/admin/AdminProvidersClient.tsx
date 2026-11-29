'use client';

import { t, type BuiltinLocale } from '@internationalota/i18n';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  adminApiFetch,
  type AdminPaymentProviderListResponseDto,
  type PaymentProviderAdminDto,
} from '@/lib/admin-api';
import { generateIdempotencyKey } from '@/lib/booking-api';

export interface ProviderCardDraft {
  readonly enabled: boolean;
  readonly displayOrder: number;
  readonly environment: 'sandbox' | 'production';
  readonly label: string;
  readonly tmnCode: string;
  readonly paymentUrl: string;
  readonly apiUrl: string;
  readonly replaceSecretOpen: boolean;
  readonly newSecret: string;
  readonly reason: string;
}

export function buildProviderDraft(item: PaymentProviderAdminDto): ProviderCardDraft {
  const cfg = item.config;
  return {
    enabled: item.enabled,
    displayOrder: item.displayOrder,
    environment: item.environment,
    label: typeof cfg['label'] === 'string' ? cfg['label'] : '',
    tmnCode: typeof cfg['tmnCode'] === 'string' ? cfg['tmnCode'] : '',
    paymentUrl: typeof cfg['paymentUrl'] === 'string' ? cfg['paymentUrl'] : '',
    apiUrl: typeof cfg['apiUrl'] === 'string' ? cfg['apiUrl'] : '',
    replaceSecretOpen: false,
    newSecret: '',
    reason: '',
  };
}

export function formatMaskedSecret(last4: string | null): string {
  return last4 ? `•••• ${last4}` : '';
}

export function AdminProvidersView({
  locale,
  activeKeyId,
  items,
  drafts,
  confirmProvider,
  submittingProvider,
  savedNotice,
  errorMessage,
  onUpdateDraft,
  onRequestSave,
  onConfirmSave,
  onCancelConfirm,
}: {
  readonly locale: BuiltinLocale;
  readonly activeKeyId: string;
  readonly items: readonly PaymentProviderAdminDto[];
  readonly drafts: Readonly<Record<string, ProviderCardDraft>>;
  readonly confirmProvider: string | null;
  readonly submittingProvider: string | null;
  readonly savedNotice: { readonly provider: string; readonly version: number } | null;
  readonly errorMessage: string | null;
  readonly onUpdateDraft: (
    provider: string,
    updater: (prev: ProviderCardDraft) => ProviderCardDraft,
  ) => void;
  readonly onRequestSave: (provider: string, e: FormEvent) => void;
  readonly onConfirmSave: (provider: string) => void;
  readonly onCancelConfirm: () => void;
}): React.JSX.Element {
  return (
    <div className="adminStack">
      <header className="widgetCard">
        <div className="bookingHeaderRow">
          <h1 className="pageTitle">{t(locale, 'admin.providers.title')}</h1>
          <span className="statusChip statusChipMuted" data-testid="providers-active-key-badge">
            {t(locale, 'admin.providers.activeKeyLabel', { keyId: activeKeyId })}
          </span>
        </div>
        <p className="pageSubtitle">{t(locale, 'admin.providers.subtitle')}</p>
        <p className="resultMeta">{t(locale, 'admin.company.readOnlyHint')}</p>
      </header>

      {savedNotice ? (
        <div className="successBox" role="status" data-testid="provider-save-success">
          {t(locale, 'admin.providers.saveSuccess', savedNotice)}
        </div>
      ) : null}

      {errorMessage ? (
        <div className="errorBox" role="alert" data-testid="provider-save-error">
          {errorMessage}
        </div>
      ) : null}

      {items.map((item) => {
        const draft = drafts[item.provider] ?? buildProviderDraft(item);
        const isConfirming = confirmProvider === item.provider;
        const isSubmitting = submittingProvider === item.provider;
        const masked = formatMaskedSecret(item.secretLast4);

        return (
          <section
            key={item.provider}
            className="widgetCard"
            data-testid={`provider-card-${item.provider}`}
          >
            <div className="bookingHeaderRow">
              <div>
                <h2 className="sectionHeading">{item.provider.toUpperCase()}</h2>
                <p className="resultMeta">
                  {t(locale, 'admin.providers.versionMeta', {
                    version: item.version,
                    actor: item.createdBy,
                  })}
                </p>
              </div>
              <span
                className={
                  item.enabled ? 'statusChip statusChipConfirmed' : 'statusChip statusChipMuted'
                }
              >
                {item.enabled
                  ? t(locale, 'admin.providers.enabled')
                  : t(locale, 'admin.providers.disabled')}
              </span>
            </div>

            <form onSubmit={(e) => onRequestSave(item.provider, e)} className="adminStack">
              <label className="adminCheckRow">
                <input
                  type="checkbox"
                  checked={draft.enabled}
                  onChange={(e) =>
                    onUpdateDraft(item.provider, (prev) => ({ ...prev, enabled: e.target.checked }))
                  }
                  data-testid={`provider-enabled-${item.provider}`}
                />
                <span>{t(locale, 'admin.providers.toggleEnabled')}</span>
              </label>

              <div className="adminFilterGrid">
                <label className="adminFieldLabel">
                  <span>{t(locale, 'admin.providers.displayOrder')}</span>
                  <input
                    type="number"
                    min={0}
                    className="adminInput"
                    value={draft.displayOrder}
                    onChange={(e) =>
                      onUpdateDraft(item.provider, (prev) => ({
                        ...prev,
                        displayOrder: Number.parseInt(e.target.value || '0', 10) || 0,
                      }))
                    }
                  />
                </label>

                <label className="adminFieldLabel">
                  <span>{t(locale, 'admin.providers.environment')}</span>
                  <select
                    className="adminInput"
                    value={draft.environment}
                    onChange={(e) =>
                      onUpdateDraft(item.provider, (prev) => ({
                        ...prev,
                        environment: e.target.value === 'production' ? 'production' : 'sandbox',
                      }))
                    }
                  >
                    <option value="sandbox">{t(locale, 'admin.providers.envSandbox')}</option>
                    <option value="production">{t(locale, 'admin.providers.envProduction')}</option>
                  </select>
                </label>

                <label className="adminFieldLabel">
                  <span>{t(locale, 'admin.providers.labelField')}</span>
                  <input
                    type="text"
                    className="adminInput"
                    value={draft.label}
                    onChange={(e) =>
                      onUpdateDraft(item.provider, (prev) => ({ ...prev, label: e.target.value }))
                    }
                  />
                </label>
              </div>

              {item.provider === 'vnpay' ? (
                <div className="adminFilterGrid">
                  <label className="adminFieldLabel">
                    <span>{t(locale, 'admin.providers.tmnCode')}</span>
                    <input
                      type="text"
                      className="adminInput"
                      value={draft.tmnCode}
                      onChange={(e) =>
                        onUpdateDraft(item.provider, (prev) => ({
                          ...prev,
                          tmnCode: e.target.value,
                        }))
                      }
                      data-testid="provider-vnpay-tmnCode"
                    />
                  </label>
                  <label className="adminFieldLabel">
                    <span>{t(locale, 'admin.providers.paymentUrl')}</span>
                    <input
                      type="url"
                      className="adminInput"
                      value={draft.paymentUrl}
                      onChange={(e) =>
                        onUpdateDraft(item.provider, (prev) => ({
                          ...prev,
                          paymentUrl: e.target.value,
                        }))
                      }
                      data-testid="provider-vnpay-paymentUrl"
                    />
                  </label>
                  <label className="adminFieldLabel">
                    <span>{t(locale, 'admin.providers.apiUrl')}</span>
                    <input
                      type="url"
                      className="adminInput"
                      value={draft.apiUrl}
                      onChange={(e) =>
                        onUpdateDraft(item.provider, (prev) => ({
                          ...prev,
                          apiUrl: e.target.value,
                        }))
                      }
                    />
                  </label>
                </div>
              ) : null}

              <div
                className="providerSecretBox"
                data-testid={`provider-secret-box-${item.provider}`}
              >
                <div className="adminRowTop">
                  <span className="providerSecretBadge">
                    {item.hasSecret && masked
                      ? t(locale, 'admin.providers.secretStatus', { masked })
                      : t(locale, 'admin.providers.secretUnset')}
                  </span>
                  <button
                    type="button"
                    className="secondaryButton"
                    onClick={() =>
                      onUpdateDraft(item.provider, (prev) => ({
                        ...prev,
                        replaceSecretOpen: !prev.replaceSecretOpen,
                        newSecret: prev.replaceSecretOpen ? '' : prev.newSecret,
                      }))
                    }
                    data-testid={`provider-replace-secret-btn-${item.provider}`}
                  >
                    {draft.replaceSecretOpen
                      ? t(locale, 'admin.providers.keepSecretButton')
                      : t(locale, 'admin.providers.replaceSecretButton')}
                  </button>
                </div>
                {draft.replaceSecretOpen ? (
                  <label className="adminFieldLabel">
                    <span>{t(locale, 'admin.providers.newSecretLabel')}</span>
                    <input
                      type="password"
                      autoComplete="new-password"
                      className="adminInput"
                      value={draft.newSecret}
                      placeholder={t(locale, 'admin.providers.newSecretPlaceholder')}
                      onChange={(e) =>
                        onUpdateDraft(item.provider, (prev) => ({
                          ...prev,
                          newSecret: e.target.value,
                        }))
                      }
                      data-testid={`provider-new-secret-input-${item.provider}`}
                    />
                  </label>
                ) : null}
              </div>

              <label className="adminFieldLabel">
                <span>{t(locale, 'admin.common.reasonLabel')}</span>
                <input
                  type="text"
                  className="adminInput"
                  required
                  value={draft.reason}
                  placeholder={t(locale, 'admin.common.reasonPlaceholder')}
                  onChange={(e) =>
                    onUpdateDraft(item.provider, (prev) => ({ ...prev, reason: e.target.value }))
                  }
                  data-testid={`provider-reason-${item.provider}`}
                />
              </label>

              {!isConfirming ? (
                <div>
                  <button
                    type="submit"
                    className="primaryButton"
                    disabled={isSubmitting}
                    data-testid={`provider-review-save-${item.provider}`}
                  >
                    {t(locale, 'admin.providers.saveButton')}
                  </button>
                </div>
              ) : (
                <section
                  className="cancelConfirmBox"
                  data-testid={`provider-confirm-${item.provider}`}
                >
                  <h3 className="sectionHeading">
                    {t(locale, 'admin.providers.confirmTitle', {
                      provider: item.provider.toUpperCase(),
                      nextVersion: item.version + 1,
                    })}
                  </h3>
                  <p className="quoteMetaNote">{t(locale, 'admin.providers.confirmHint')}</p>
                  <div className="adminActionRow">
                    <button
                      type="button"
                      className="primaryButton"
                      disabled={isSubmitting}
                      onClick={() => onConfirmSave(item.provider)}
                      data-testid={`provider-confirm-submit-${item.provider}`}
                    >
                      {isSubmitting
                        ? t(locale, 'admin.common.loading')
                        : t(locale, 'admin.providers.confirmSubmit')}
                    </button>
                    <button
                      type="button"
                      className="secondaryButton"
                      disabled={isSubmitting}
                      onClick={onCancelConfirm}
                    >
                      {t(locale, 'admin.common.cancelAction')}
                    </button>
                  </div>
                </section>
              )}
            </form>
          </section>
        );
      })}
    </div>
  );
}

export function AdminProvidersClient({
  locale,
}: {
  readonly locale: BuiltinLocale;
}): React.JSX.Element {
  const [listData, setListData] = useState<AdminPaymentProviderListResponseDto | null>(null);
  const [drafts, setDrafts] = useState<Record<string, ProviderCardDraft>>({});
  const [loading, setLoading] = useState(true);
  const [confirmProvider, setConfirmProvider] = useState<string | null>(null);
  const [submittingProvider, setSubmittingProvider] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<{ provider: string; version: number } | null>(
    null,
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadData = useCallback(async (): Promise<void> => {
    setLoading(true);
    setErrorMessage(null);
    const res = await adminApiFetch<AdminPaymentProviderListResponseDto>(
      '/api/admin/settings/providers',
    );
    if (res.ok) {
      setListData(res.data);
      const nextDrafts: Record<string, ProviderCardDraft> = {};
      for (const item of res.data.items) {
        nextDrafts[item.provider] = buildProviderDraft(item);
      }
      setDrafts(nextDrafts);
    } else {
      setErrorMessage(res.message ?? t(locale, 'admin.common.actionError'));
    }
    setLoading(false);
  }, [locale]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleConfirmSave(provider: string): Promise<void> {
    const draft = drafts[provider];
    if (!draft) {
      return;
    }
    if (!draft.reason.trim()) {
      setErrorMessage(t(locale, 'admin.common.reasonRequiredError'));
      return;
    }
    setSubmittingProvider(provider);
    setErrorMessage(null);
    setSavedNotice(null);

    const config: Record<string, unknown> = {};
    if (draft.label.trim()) config['label'] = draft.label.trim();
    if (provider === 'vnpay') {
      if (draft.tmnCode.trim()) config['tmnCode'] = draft.tmnCode.trim();
      if (draft.paymentUrl.trim()) config['paymentUrl'] = draft.paymentUrl.trim();
      if (draft.apiUrl.trim()) config['apiUrl'] = draft.apiUrl.trim();
    }

    const res = await adminApiFetch<PaymentProviderAdminDto>(
      `/api/admin/settings/providers/${encodeURIComponent(provider)}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': generateIdempotencyKey(),
        },
        body: JSON.stringify({
          enabled: draft.enabled,
          displayOrder: draft.displayOrder,
          environment: draft.environment,
          config,
          ...(draft.replaceSecretOpen && draft.newSecret.trim().length > 0
            ? { secret: draft.newSecret.trim() }
            : {}),
          reason: draft.reason.trim(),
        }),
      },
    );
    setSubmittingProvider(null);
    if (!res.ok) {
      setErrorMessage(res.message ?? t(locale, 'admin.common.actionError'));
      return;
    }

    // Never keep entered plaintext secret in browser state after submit
    setDrafts((prev) => ({
      ...prev,
      [provider]: buildProviderDraft(res.data),
    }));
    setListData((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((x) => (x.provider === provider ? res.data : x)),
          }
        : prev,
    );
    setConfirmProvider(null);
    setSavedNotice({ provider: res.data.provider.toUpperCase(), version: res.data.version });
  }

  if (loading || !listData) {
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
    <AdminProvidersView
      locale={locale}
      activeKeyId={listData.activeKeyId}
      items={listData.items}
      drafts={drafts}
      confirmProvider={confirmProvider}
      submittingProvider={submittingProvider}
      savedNotice={savedNotice}
      errorMessage={errorMessage}
      onUpdateDraft={(provider, updater) => {
        setDrafts((prev) => {
          const cur = prev[provider];
          return cur ? { ...prev, [provider]: updater(cur) } : prev;
        });
      }}
      onRequestSave={(provider, e) => {
        e.preventDefault();
        const draft = drafts[provider];
        if (!draft?.reason.trim()) {
          setErrorMessage(t(locale, 'admin.common.reasonRequiredError'));
          return;
        }
        setErrorMessage(null);
        setConfirmProvider(provider);
      }}
      onConfirmSave={(provider) => {
        void handleConfirmSave(provider);
      }}
      onCancelConfirm={() => {
        setConfirmProvider(null);
      }}
    />
  );
}
