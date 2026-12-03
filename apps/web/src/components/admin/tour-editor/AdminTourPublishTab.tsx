'use client';

import { t, type BuiltinLocale } from '@internationalota/i18n';
import { useState } from 'react';
import { setAdminProductPublishState, type AdminCatalogProductDto } from '@/lib/admin-catalog-api';

export function AdminTourPublishTab({
  locale,
  product,
  onUpdated,
  fetchFn = fetch,
}: {
  readonly locale: BuiltinLocale;
  readonly product: AdminCatalogProductDto;
  readonly onUpdated: (updated: AdminCatalogProductDto) => void;
  readonly fetchFn?: typeof fetch;
}): React.JSX.Element {
  const [confirmAction, setConfirmAction] = useState<'publish' | 'archive' | null>(null);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checklist = product.publishChecklist;
  const translationsOk = checklist ? checklist.missingLocales.length === 0 : false;

  async function handleConfirm(): Promise<void> {
    if (!confirmAction) return;
    setSubmitting(true);
    setError(null);
    const res = await setAdminProductPublishState(
      product.id,
      confirmAction,
      reason.trim(),
      fetchFn,
    );
    setSubmitting(false);
    if (!res.ok) {
      setError(res.message ?? t(locale, 'admin.common.actionError'));
      return;
    }
    setConfirmAction(null);
    setReason('');
    onUpdated(res.data);
  }

  return (
    <section className="widgetCard" data-testid="tour-tab-publish">
      <div className="bookingHeaderRow">
        <h2 className="sectionHeading">{t(locale, 'admin.tours.publish.checklistHeading')}</h2>
        {checklist ? (
          <span
            className={`statusChip ${checklist.readyToPublish ? 'statusChipConfirmed' : 'statusChipPending'}`}
            data-testid="publish-checklist-badge"
          >
            {checklist.readyToPublish
              ? t(locale, 'admin.tours.publish.readyBadge')
              : t(locale, 'admin.tours.publish.blockedBadge')}
          </span>
        ) : null}
      </div>

      {checklist ? (
        <ul className="adminStack">
          <li>
            <span
              className={`statusChip ${checklist.supplierActive ? 'statusChipConfirmed' : 'statusChipCancelled'}`}
            >
              {t(locale, 'admin.tours.publish.checkSupplier')}
            </span>
          </li>
          <li>
            <span
              className={`statusChip ${translationsOk ? 'statusChipConfirmed' : 'statusChipCancelled'}`}
            >
              {t(locale, 'admin.tours.publish.checkTranslations')}
            </span>
          </li>
          <li>
            <span
              className={`statusChip ${checklist.hasLocation ? 'statusChipConfirmed' : 'statusChipCancelled'}`}
            >
              {t(locale, 'admin.tours.publish.checkLocation')}
            </span>
          </li>
          <li>
            <span
              className={`statusChip ${checklist.hasTimeZone ? 'statusChipConfirmed' : 'statusChipCancelled'}`}
            >
              {t(locale, 'admin.tours.publish.checkTimeZone')}
            </span>
          </li>
        </ul>
      ) : null}

      {error ? (
        <div className="errorBox" role="alert" data-testid="publish-error">
          {error}
        </div>
      ) : null}

      {confirmAction ? (
        <section className="cancelConfirmBox" data-testid="publish-confirm-panel">
          <h3 className="sectionHeading">
            {confirmAction === 'publish'
              ? t(locale, 'admin.tours.publish.confirmPublishTitle')
              : t(locale, 'admin.tours.publish.confirmArchiveTitle')}
          </h3>
          <p className="quoteMetaNote">
            {confirmAction === 'publish'
              ? t(locale, 'admin.tours.publish.confirmPublishHint')
              : t(locale, 'admin.tours.publish.confirmArchiveHint')}
          </p>
          <label className="adminFieldLabel">
            <span>{t(locale, 'admin.common.optionalReasonLabel')}</span>
            <input
              type="text"
              className="adminInput"
              value={reason}
              placeholder={t(locale, 'admin.common.reasonPlaceholder')}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <div className="adminActionRow">
            <button
              type="button"
              className={confirmAction === 'publish' ? 'primaryButton' : 'dangerButton'}
              disabled={submitting}
              onClick={() => void handleConfirm()}
              data-testid="publish-confirm-submit"
            >
              {t(locale, 'admin.departures.confirmSubmit')}
            </button>
            <button
              type="button"
              className="secondaryButton"
              onClick={() => setConfirmAction(null)}
            >
              {t(locale, 'admin.common.cancelAction')}
            </button>
          </div>
        </section>
      ) : (
        <div className="adminActionRow">
          {product.status !== 'published' ? (
            <button
              type="button"
              className="primaryButton"
              onClick={() => {
                setError(null);
                setConfirmAction('publish');
              }}
              data-testid="publish-tour-btn"
            >
              {t(locale, 'admin.tours.publish.publishButton')}
            </button>
          ) : null}
          {product.status !== 'archived' ? (
            <button
              type="button"
              className="dangerButton"
              onClick={() => {
                setError(null);
                setConfirmAction('archive');
              }}
              data-testid="archive-tour-btn"
            >
              {t(locale, 'admin.tours.publish.archiveButton')}
            </button>
          ) : null}
        </div>
      )}
    </section>
  );
}
