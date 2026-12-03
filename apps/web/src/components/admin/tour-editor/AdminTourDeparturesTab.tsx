'use client';

import { t, type BuiltinLocale } from '@internationalota/i18n';
import { addDays, todayInTimeZone } from '@internationalota/time';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { adminApiFetch } from '@/lib/admin-api';
import {
  changeAdminDepartureStatus,
  fetchAdminProductDepartures,
  generateAdminDepartures,
  previewAdminDepartures,
  updateAdminDeparture,
  type AdminCatalogProductDto,
  type AdminDepartureDto,
  type GenerateDeparturesResult,
  type PreviewDeparturesResult,
} from '@/lib/admin-catalog-api';

export function AdminTourDeparturesTab({
  locale,
  product,
  onDeparturesChanged,
  fetchFn = fetch,
}: {
  readonly locale: BuiltinLocale;
  readonly product: AdminCatalogProductDto;
  readonly onDeparturesChanged: (count: number) => void;
  readonly fetchFn?: typeof fetch;
}): React.JSX.Element {
  const todayLocal = todayInTimeZone(product.timeZone);
  const [fromDate, setFromDate] = useState(todayLocal);
  const [toDate, setToDate] = useState(() => addDays(todayLocal, 29));
  const [weekdays, setWeekdays] = useState<readonly number[]>([1, 2, 3, 4, 5, 6, 7]);
  const [localTimesStr, setLocalTimesStr] = useState('08:00');
  const [capacity, setCapacity] = useState('20');
  const [cutoffMinutes, setCutoffMinutes] = useState('60');
  const [previewResult, setPreviewResult] = useState<PreviewDeparturesResult | null>(null);
  const [generateResult, setGenerateResult] = useState<GenerateDeparturesResult | null>(null);
  const [generatorError, setGeneratorError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [generating, setGenerating] = useState(false);

  const [departures, setDepartures] = useState<readonly AdminDepartureDto[]>([]);
  const [capEdits, setCapEdits] = useState<Record<string, string>>({});
  const [loadingList, setLoadingList] = useState(true);
  const [rowError, setRowError] = useState<string | null>(null);

  const [confirmAction, setConfirmAction] = useState<{
    readonly departureId: string;
    readonly mode: 'close' | 'reopen' | 'cancel';
  } | null>(null);
  const [cancelSummary, setCancelSummary] = useState<{
    readonly bookings: {
      readonly confirmed: number;
      readonly held: number;
      readonly paymentPending: number;
    };
  } | null>(null);
  const [actionReason, setActionReason] = useState('');
  const [actionSubmitting, setActionSubmitting] = useState(false);

  const loadList = useCallback(async () => {
    setLoadingList(true);
    const res = await fetchAdminProductDepartures(product.id, undefined, undefined, fetchFn);
    if (res.ok) {
      setDepartures(res.data.items);
      onDeparturesChanged(res.data.items.length);
      const nextCaps: Record<string, string> = {};
      for (const dep of res.data.items) {
        nextCaps[dep.id] = String(dep.capacity);
      }
      setCapEdits(nextCaps);
    }
    setLoadingList(false);
  }, [fetchFn, onDeparturesChanged, product.id]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  function parsedTimes(): readonly string[] {
    return localTimesStr
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }

  async function handlePreview(): Promise<void> {
    setPreviewing(true);
    setGeneratorError(null);
    setGenerateResult(null);
    const res = await previewAdminDepartures(
      product.id,
      {
        fromDate,
        toDate,
        weekdays,
        localTimes: parsedTimes(),
      },
      fetchFn,
    );
    setPreviewing(false);
    if (!res.ok) {
      setGeneratorError(res.message ?? t(locale, 'admin.common.actionError'));
      return;
    }
    setPreviewResult(res.data);
  }

  async function handleGenerate(e: FormEvent): Promise<void> {
    e.preventDefault();
    setGenerating(true);
    setGeneratorError(null);
    const res = await generateAdminDepartures(
      product.id,
      {
        fromDate,
        toDate,
        weekdays,
        localTimes: parsedTimes(),
        capacity: Number.parseInt(capacity, 10) || 1,
        bookingCutoffMinutes: Number.parseInt(cutoffMinutes, 10) || 0,
      },
      fetchFn,
    );
    setGenerating(false);
    if (!res.ok) {
      setGeneratorError(res.message ?? t(locale, 'admin.common.actionError'));
      return;
    }
    setGenerateResult(res.data);
    setPreviewResult(null);
    await loadList();
  }

  async function handleUpdateCapacity(depId: string): Promise<void> {
    setRowError(null);
    const nextCap = Number.parseInt(capEdits[depId] ?? '', 10);
    if (!Number.isInteger(nextCap) || nextCap <= 0) {
      setRowError(t(locale, 'admin.common.actionError'));
      return;
    }
    const res = await updateAdminDeparture(depId, { capacity: nextCap }, fetchFn);
    if (!res.ok) {
      setRowError(res.message ?? t(locale, 'admin.common.actionError'));
      return;
    }
    await loadList();
  }

  async function openConfirm(
    departureId: string,
    mode: 'close' | 'reopen' | 'cancel',
  ): Promise<void> {
    setConfirmAction({ departureId, mode });
    setActionReason('');
    setRowError(null);
    setCancelSummary(null);
    if (mode === 'cancel') {
      const sumRes = await adminApiFetch<{
        readonly bookings: {
          readonly confirmed: number;
          readonly held: number;
          readonly paymentPending: number;
        };
      }>(
        `/api/admin/departures/${encodeURIComponent(departureId)}/cancellation-summary`,
        {},
        fetchFn,
      );
      if (sumRes.ok) {
        setCancelSummary(sumRes.data);
      }
    }
  }

  async function handleConfirmStatus(): Promise<void> {
    if (!confirmAction) return;
    if (confirmAction.mode === 'cancel' && !actionReason.trim()) {
      setRowError(t(locale, 'admin.common.reasonRequiredError'));
      return;
    }
    setActionSubmitting(true);
    setRowError(null);
    const res = await changeAdminDepartureStatus(
      confirmAction.departureId,
      confirmAction.mode,
      actionReason.trim(),
      fetchFn,
    );
    setActionSubmitting(false);
    if (!res.ok) {
      setRowError(res.message ?? t(locale, 'admin.common.actionError'));
      return;
    }
    setConfirmAction(null);
    await loadList();
  }

  return (
    <div className="adminStack" data-testid="tour-tab-departures">
      <section className="widgetCard">
        <h2 className="sectionHeading">{t(locale, 'admin.tours.departures.generatorHeading')}</h2>
        {generateResult ? (
          <div className="successBox" role="status" data-testid="departures-generated-toast">
            {t(locale, 'admin.tours.departures.generatedToast', {
              created: generateResult.createdCount,
              skipped: generateResult.skippedCount,
            })}
          </div>
        ) : null}
        {generatorError ? (
          <div className="errorBox" role="alert" data-testid="departures-generator-error">
            {generatorError}
          </div>
        ) : null}

        <form onSubmit={(e) => void handleGenerate(e)} className="adminStack">
          <div className="adminFormGrid">
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.tours.departures.fromDateLabel')}</span>
              <input
                type="date"
                className="adminInput"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                required
                data-testid="dep-from-date"
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.tours.departures.toDateLabel')}</span>
              <input
                type="date"
                className="adminInput"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                required
                data-testid="dep-to-date"
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.tours.departures.localTimesLabel')}</span>
              <input
                type="text"
                className="adminInput"
                value={localTimesStr}
                placeholder={t(locale, 'admin.tours.departures.localTimesPlaceholder')}
                onChange={(e) => setLocalTimesStr(e.target.value)}
                required
                data-testid="dep-local-times"
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.tours.departures.capacityLabel')}</span>
              <input
                type="number"
                min={1}
                className="adminInput"
                value={capacity}
                onChange={(e) => setCapacity(e.target.value)}
                required
                data-testid="dep-capacity"
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.tours.departures.cutoffLabel')}</span>
              <input
                type="number"
                min={0}
                className="adminInput"
                value={cutoffMinutes}
                onChange={(e) => setCutoffMinutes(e.target.value)}
                required
              />
            </label>
          </div>

          <div className="adminFieldLabel">
            <span>{t(locale, 'admin.tours.departures.weekdaysLabel')}</span>
            <div className="adminTagRow">
              {[1, 2, 3, 4, 5, 6, 7].map((wd) => {
                const checked = weekdays.includes(wd);
                return (
                  <label key={wd} className="adminCheckRow">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        setWeekdays((prev) =>
                          e.target.checked
                            ? [...prev, wd].sort((a, b) => a - b)
                            : prev.filter((d) => d !== wd),
                        );
                      }}
                    />
                    <span>{wd}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="adminActionRow">
            <button
              type="button"
              className="secondaryButton"
              disabled={previewing}
              onClick={() => void handlePreview()}
              data-testid="dep-preview-btn"
            >
              {previewing
                ? t(locale, 'admin.common.loading')
                : t(locale, 'admin.tours.departures.previewButton')}
            </button>
            <button
              type="submit"
              className="primaryButton"
              disabled={generating}
              data-testid="dep-generate-btn"
            >
              {generating
                ? t(locale, 'admin.common.loading')
                : t(locale, 'admin.tours.departures.generateButton')}
            </button>
          </div>
        </form>

        {previewResult ? (
          <section className="cancelConfirmBox" data-testid="dep-preview-result">
            <p className="quoteMetaNote">
              {t(locale, 'admin.tours.departures.previewSummary', {
                toCreate: previewResult.toCreate,
                toSkip: previewResult.toSkip,
              })}
            </p>
            <div className="adminTableWrap">
              <table className="adminTable">
                <tbody>
                  {previewResult.sample.map((s) => (
                    <tr key={`${s.localDate}-${s.localTime}`}>
                      <td>{s.localDate}</td>
                      <td>{s.localTime.slice(0, 5)}</td>
                      <td>
                        <span
                          className={`statusChip ${s.alreadyExists ? 'statusChipPending' : 'statusChipConfirmed'}`}
                        >
                          {s.alreadyExists
                            ? t(locale, 'admin.tours.departures.alreadyExistsBadge')
                            : t(locale, 'admin.tours.departures.newSlotBadge')}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}
      </section>

      {confirmAction ? (
        <section className="cancelConfirmBox" data-testid="dep-confirm-panel">
          <h2 className="sectionHeading">
            {confirmAction.mode === 'close'
              ? t(locale, 'admin.departures.confirmCloseTitle')
              : confirmAction.mode === 'reopen'
                ? t(locale, 'admin.departures.confirmReopenTitle')
                : t(locale, 'admin.departures.confirmCancelTitle')}
          </h2>
          {confirmAction.mode === 'cancel' && cancelSummary ? (
            <p className="quoteMetaNote">
              {t(locale, 'admin.departures.affectedSummary', {
                confirmed: cancelSummary.bookings.confirmed,
                holds: cancelSummary.bookings.held + cancelSummary.bookings.paymentPending,
              })}
            </p>
          ) : null}
          <label className="adminFieldLabel">
            <span>
              {confirmAction.mode === 'cancel'
                ? t(locale, 'admin.common.reasonLabel')
                : t(locale, 'admin.common.optionalReasonLabel')}
            </span>
            <input
              type="text"
              className="adminInput"
              value={actionReason}
              placeholder={t(locale, 'admin.common.reasonPlaceholder')}
              onChange={(e) => setActionReason(e.target.value)}
            />
          </label>
          <div className="adminActionRow">
            <button
              type="button"
              className={confirmAction.mode === 'cancel' ? 'dangerButton' : 'primaryButton'}
              disabled={actionSubmitting}
              onClick={() => void handleConfirmStatus()}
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
      ) : null}

      {rowError ? (
        <div className="errorBox" role="alert">
          {rowError}
        </div>
      ) : null}

      {loadingList ? (
        <p className="resultMeta">{t(locale, 'admin.common.loading')}</p>
      ) : departures.length === 0 ? (
        <div className="emptyState">{t(locale, 'admin.common.empty')}</div>
      ) : (
        <div className="adminStack">
          {departures.map((dep) => (
            <article key={dep.id} className="widgetCard" data-testid={`dep-row-${dep.id}`}>
              <div className="bookingCardTop">
                <strong>{`${dep.localDate} ${dep.localTime.slice(0, 5)}`}</strong>
                <span
                  className={`statusChip ${dep.status === 'open' ? 'statusChipConfirmed' : dep.status === 'closed' ? 'statusChipPending' : 'statusChipCancelled'}`}
                >
                  {t(locale, `admin.departures.status.${dep.status}`)}
                </span>
              </div>
              <p className="resultMeta">
                {t(locale, 'admin.departures.seatsSummary', {
                  allocated: dep.allocated,
                  capacity: dep.capacity,
                  remaining: dep.remaining,
                })}
              </p>
              <div className="panelActions">
                <input
                  type="number"
                  min={Math.max(1, dep.allocated)}
                  aria-label={t(locale, 'admin.tours.departures.capacityInputLabel')}
                  className="adminInput"
                  value={capEdits[dep.id] ?? String(dep.capacity)}
                  onChange={(e) => setCapEdits((prev) => ({ ...prev, [dep.id]: e.target.value }))}
                />
                <button
                  type="button"
                  className="secondaryButton"
                  onClick={() => void handleUpdateCapacity(dep.id)}
                >
                  {t(locale, 'admin.tours.departures.updateCapacityButton')}
                </button>
                {dep.status === 'open' ? (
                  <button
                    type="button"
                    className="secondaryButton"
                    onClick={() => void openConfirm(dep.id, 'close')}
                  >
                    {t(locale, 'admin.departures.closeButton')}
                  </button>
                ) : null}
                {dep.status === 'closed' ? (
                  <button
                    type="button"
                    className="primaryButton"
                    onClick={() => void openConfirm(dep.id, 'reopen')}
                  >
                    {t(locale, 'admin.departures.reopenButton')}
                  </button>
                ) : null}
                {dep.status !== 'cancelled' ? (
                  <button
                    type="button"
                    className="dangerButton"
                    onClick={() => void openConfirm(dep.id, 'cancel')}
                  >
                    {t(locale, 'admin.departures.cancelButton')}
                  </button>
                ) : null}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
