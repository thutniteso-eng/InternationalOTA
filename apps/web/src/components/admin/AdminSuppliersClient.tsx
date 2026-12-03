'use client';

import { t, type BuiltinLocale } from '@internationalota/i18n';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  createAdminSupplier,
  fetchAdminReferenceData,
  fetchAdminSuppliers,
  setAdminSupplierLifecycle,
  type AdminReferenceDataDto,
  type SupplierRecord,
  type SupplierStatus,
  updateAdminSupplier,
} from '@/lib/admin-catalog-api';

interface SupplierFormState {
  readonly mode: 'create' | 'edit';
  readonly id: string | null;
  readonly name: string;
  readonly legalName: string;
  readonly countryAlpha2: string;
  readonly contactEmail: string;
  readonly contactPhone: string;
  readonly reason: string;
}

const EMPTY_FORM: SupplierFormState = {
  mode: 'create',
  id: null,
  name: '',
  legalName: '',
  countryAlpha2: 'VN',
  contactEmail: '',
  contactPhone: '',
  reason: '',
};

const FALLBACK_COUNTRIES: ReadonlyArray<{ readonly alpha2: string; readonly nameEn: string }> = [
  { alpha2: 'VN', nameEn: 'Vietnam' },
  { alpha2: 'TH', nameEn: 'Thailand' },
  { alpha2: 'SG', nameEn: 'Singapore' },
  { alpha2: 'US', nameEn: 'United States' },
];

export function AdminSuppliersClient({
  locale,
  fetchFn = fetch,
}: {
  readonly locale: BuiltinLocale;
  readonly fetchFn?: typeof fetch;
}): React.JSX.Element {
  const [items, setItems] = useState<readonly SupplierRecord[]>([]);
  const [refData, setRefData] = useState<AdminReferenceDataDto | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [searchInput, setSearchInput] = useState<string>('');
  const [appliedSearch, setAppliedSearch] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<SupplierFormState>(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);

  const [pendingLifecycle, setPendingLifecycle] = useState<{
    readonly supplier: SupplierRecord;
    readonly action: 'suspend' | 'reactivate';
  } | null>(null);
  const [lifecycleReason, setLifecycleReason] = useState('');
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);

  const loadSuppliers = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await fetchAdminSuppliers(
      {
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(appliedSearch ? { q: appliedSearch } : {}),
        limit: 100,
      },
      fetchFn,
    );
    if (!res.ok) {
      setError(res.message ?? t(locale, 'admin.common.actionError'));
      setLoading(false);
      return;
    }
    setItems(res.data.items);
    setLoading(false);
  }, [appliedSearch, fetchFn, locale, statusFilter]);

  useEffect(() => {
    void loadSuppliers();
  }, [loadSuppliers]);

  useEffect(() => {
    let active = true;
    void fetchAdminReferenceData(fetchFn).then((res) => {
      if (active && res.ok) {
        setRefData(res.data);
      }
    });
    return () => {
      active = false;
    };
  }, [fetchFn]);

  function openCreateForm(): void {
    setForm(EMPTY_FORM);
    setFormOpen(true);
    setError(null);
    setStatusNote(null);
  }

  function openEditForm(sup: SupplierRecord): void {
    setForm({
      mode: 'edit',
      id: sup.id,
      name: sup.name,
      legalName: sup.legalName ?? '',
      countryAlpha2: sup.countryAlpha2,
      contactEmail: sup.contactEmail ?? '',
      contactPhone: sup.contactPhone ?? '',
      reason: '',
    });
    setFormOpen(true);
    setError(null);
    setStatusNote(null);
  }

  async function handleFormSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setStatusNote(null);

    const payload = {
      name: form.name.trim(),
      legalName: form.legalName.trim() || null,
      countryAlpha2: form.countryAlpha2.trim().toUpperCase(),
      contactEmail: form.contactEmail.trim() || null,
      contactPhone: form.contactPhone.trim() || null,
      reason: form.reason.trim() || null,
    };

    const res =
      form.mode === 'create'
        ? await createAdminSupplier(payload, fetchFn)
        : await updateAdminSupplier(form.id!, payload, fetchFn);

    setSubmitting(false);
    if (!res.ok) {
      setError(res.message ?? t(locale, 'admin.common.actionError'));
      return;
    }
    setFormOpen(false);
    setForm(EMPTY_FORM);
    setStatusNote(res.data.name);
    await loadSuppliers();
  }

  async function handleConfirmLifecycle(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!pendingLifecycle) return;
    if (lifecycleReason.trim().length === 0) {
      setLifecycleError(t(locale, 'admin.common.reasonRequiredError'));
      return;
    }
    setSubmitting(true);
    setLifecycleError(null);
    const res = await setAdminSupplierLifecycle(
      pendingLifecycle.supplier.id,
      pendingLifecycle.action,
      lifecycleReason.trim(),
      fetchFn,
    );
    setSubmitting(false);
    if (!res.ok) {
      setLifecycleError(res.message ?? t(locale, 'admin.common.actionError'));
      return;
    }
    setPendingLifecycle(null);
    setLifecycleReason('');
    await loadSuppliers();
  }

  const countries = refData?.countries ?? FALLBACK_COUNTRIES;

  function statusChipClass(status: SupplierStatus): string {
    return status === 'active' ? 'statusChipConfirmed' : 'statusChipCancelled';
  }

  return (
    <div className="adminStack">
      <section className="heroIntro">
        <div className="bookingHeaderRow">
          <h1 className="pageTitle">{t(locale, 'admin.suppliers.title')}</h1>
          <button
            type="button"
            className="primaryButton"
            onClick={openCreateForm}
            data-testid="new-supplier-btn"
          >
            {t(locale, 'admin.suppliers.createButton')}
          </button>
        </div>
        <p className="pageSubtitle">{t(locale, 'admin.suppliers.subtitle')}</p>
        <p className="resultMeta">{t(locale, 'admin.suppliers.adminOnlyHint')}</p>
      </section>

      {statusNote ? (
        <div className="successBox" role="status">
          {statusNote}
        </div>
      ) : null}

      {error ? (
        <div className="errorBox" role="alert" data-testid="suppliers-error">
          {error}
        </div>
      ) : null}

      {formOpen ? (
        <section className="widgetCard" data-testid="supplier-form-card">
          <h2 className="sectionHeading">
            {form.mode === 'create'
              ? t(locale, 'admin.suppliers.createModalTitle')
              : t(locale, 'admin.suppliers.editModalTitle', { name: form.name })}
          </h2>
          <form onSubmit={(e) => void handleFormSubmit(e)} className="adminStack">
            <div className="adminFormGrid">
              <label className="adminFieldLabel">
                <span>{t(locale, 'admin.suppliers.nameField')}</span>
                <input
                  type="text"
                  className="adminInput"
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  required
                  data-testid="supplier-input-name"
                />
              </label>
              <label className="adminFieldLabel">
                <span>{t(locale, 'admin.suppliers.legalNameField')}</span>
                <input
                  type="text"
                  className="adminInput"
                  value={form.legalName}
                  onChange={(e) => setForm((f) => ({ ...f, legalName: e.target.value }))}
                />
              </label>
              <label className="adminFieldLabel">
                <span>{t(locale, 'admin.suppliers.countryField')}</span>
                <select
                  className="adminInput"
                  value={form.countryAlpha2}
                  onChange={(e) => setForm((f) => ({ ...f, countryAlpha2: e.target.value }))}
                  data-testid="supplier-select-country"
                >
                  {countries.map((c) => (
                    <option key={c.alpha2} value={c.alpha2}>
                      {`${c.alpha2} — ${c.nameEn}`}
                    </option>
                  ))}
                </select>
              </label>
              <label className="adminFieldLabel">
                <span>{t(locale, 'admin.suppliers.emailField')}</span>
                <input
                  type="email"
                  className="adminInput"
                  value={form.contactEmail}
                  onChange={(e) => setForm((f) => ({ ...f, contactEmail: e.target.value }))}
                />
              </label>
              <label className="adminFieldLabel">
                <span>{t(locale, 'admin.suppliers.phoneField')}</span>
                <input
                  type="text"
                  className="adminInput"
                  value={form.contactPhone}
                  onChange={(e) => setForm((f) => ({ ...f, contactPhone: e.target.value }))}
                />
              </label>
              <label className="adminFieldLabel">
                <span>{t(locale, 'admin.common.optionalReasonLabel')}</span>
                <input
                  type="text"
                  className="adminInput"
                  value={form.reason}
                  placeholder={t(locale, 'admin.common.reasonPlaceholder')}
                  onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
                />
              </label>
            </div>
            <div className="adminActionRow">
              <button
                type="submit"
                className="primaryButton"
                disabled={submitting}
                data-testid="supplier-save-btn"
              >
                {submitting
                  ? t(locale, 'admin.common.loading')
                  : t(locale, 'admin.suppliers.saveSubmit')}
              </button>
              <button type="button" className="secondaryButton" onClick={() => setFormOpen(false)}>
                {t(locale, 'admin.common.cancelAction')}
              </button>
            </div>
          </form>
        </section>
      ) : null}

      {pendingLifecycle ? (
        <section className="cancelConfirmBox" data-testid="supplier-lifecycle-confirm">
          <h2 className="sectionHeading">
            {pendingLifecycle.action === 'suspend'
              ? t(locale, 'admin.suppliers.confirmSuspendTitle', {
                  name: pendingLifecycle.supplier.name,
                })
              : t(locale, 'admin.suppliers.confirmReactivateTitle', {
                  name: pendingLifecycle.supplier.name,
                })}
          </h2>
          <p className="quoteMetaNote">
            {pendingLifecycle.action === 'suspend'
              ? t(locale, 'admin.suppliers.confirmSuspendHint')
              : t(locale, 'admin.suppliers.confirmReactivateHint')}
          </p>
          <form onSubmit={(e) => void handleConfirmLifecycle(e)} className="adminStack">
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.common.reasonLabel')}</span>
              <input
                type="text"
                className="adminInput"
                value={lifecycleReason}
                placeholder={t(locale, 'admin.common.reasonPlaceholder')}
                onChange={(e) => setLifecycleReason(e.target.value)}
                data-testid="supplier-lifecycle-reason"
              />
            </label>
            {lifecycleError ? (
              <div className="errorBox" role="alert">
                {lifecycleError}
              </div>
            ) : null}
            <div className="adminActionRow">
              <button
                type="submit"
                className={pendingLifecycle.action === 'suspend' ? 'dangerButton' : 'primaryButton'}
                disabled={submitting}
                data-testid="supplier-lifecycle-submit"
              >
                {t(locale, 'admin.departures.confirmSubmit')}
              </button>
              <button
                type="button"
                className="secondaryButton"
                onClick={() => {
                  setPendingLifecycle(null);
                  setLifecycleReason('');
                  setLifecycleError(null);
                }}
              >
                {t(locale, 'admin.common.cancelAction')}
              </button>
            </div>
          </form>
        </section>
      ) : null}

      <section className="widgetCard">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setAppliedSearch(searchInput.trim());
          }}
          className="adminFormGrid"
        >
          <label className="adminFieldLabel">
            <span>{t(locale, 'admin.suppliers.filterStatus')}</span>
            <select
              className="adminInput"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="">{t(locale, 'admin.suppliers.allStatuses')}</option>
              <option value="active">{t(locale, 'admin.suppliers.status.active')}</option>
              <option value="suspended">{t(locale, 'admin.suppliers.status.suspended')}</option>
            </select>
          </label>
          <label className="adminFieldLabel">
            <span>{t(locale, 'admin.suppliers.searchLabel')}</span>
            <input
              type="text"
              className="adminInput"
              value={searchInput}
              placeholder={t(locale, 'admin.suppliers.searchPlaceholder')}
              onChange={(e) => setSearchInput(e.target.value)}
            />
          </label>
          <div className="adminActionRow">
            <button type="submit" className="secondaryButton">
              {t(locale, 'admin.common.applyFilters')}
            </button>
            <button
              type="button"
              className="secondaryButton"
              onClick={() => {
                setStatusFilter('');
                setSearchInput('');
                setAppliedSearch('');
              }}
            >
              {t(locale, 'admin.common.resetFilters')}
            </button>
          </div>
        </form>
      </section>

      {loading ? (
        <p className="resultMeta">{t(locale, 'admin.common.loading')}</p>
      ) : items.length === 0 ? (
        <div className="emptyState">{t(locale, 'admin.common.empty')}</div>
      ) : (
        <div className="adminStack">
          {items.map((sup) => (
            <article key={sup.id} className="widgetCard" data-testid={`supplier-row-${sup.id}`}>
              <div className="bookingCardTop">
                <strong>{sup.name}</strong>
                <span className={`statusChip ${statusChipClass(sup.status)}`}>
                  {t(locale, `admin.suppliers.status.${sup.status}`)}
                </span>
              </div>
              <p className="resultMeta">
                {[sup.countryAlpha2, sup.legalName, sup.contactEmail, sup.contactPhone]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              <div className="panelActions">
                <button type="button" className="secondaryButton" onClick={() => openEditForm(sup)}>
                  {t(locale, 'admin.suppliers.editButton')}
                </button>
                {sup.status === 'active' ? (
                  <button
                    type="button"
                    className="dangerButton"
                    onClick={() => {
                      setPendingLifecycle({ supplier: sup, action: 'suspend' });
                      setLifecycleReason('');
                      setLifecycleError(null);
                    }}
                  >
                    {t(locale, 'admin.suppliers.suspendButton')}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="primaryButton"
                    onClick={() => {
                      setPendingLifecycle({ supplier: sup, action: 'reactivate' });
                      setLifecycleReason('');
                      setLifecycleError(null);
                    }}
                  >
                    {t(locale, 'admin.suppliers.reactivateButton')}
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
