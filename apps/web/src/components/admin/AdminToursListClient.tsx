'use client';

import { formatInstant, t, type BuiltinLocale } from '@internationalota/i18n';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import {
  fetchAdminProducts,
  fetchAdminSuppliers,
  type AdminCatalogProductDto,
  type ProductStatus,
  type SupplierRecord,
} from '@/lib/admin-catalog-api';

function productStatusClass(status: ProductStatus): string {
  if (status === 'published') return 'statusChipConfirmed';
  if (status === 'archived') return 'statusChipCancelled';
  return 'statusChipPending';
}

export function AdminToursListClient({
  locale,
  fetchFn = fetch,
}: {
  readonly locale: BuiltinLocale;
  readonly fetchFn?: typeof fetch;
}): React.JSX.Element {
  const [items, setItems] = useState<readonly AdminCatalogProductDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [suppliers, setSuppliers] = useState<readonly SupplierRecord[]>([]);
  const [supplierId, setSupplierId] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [kindFilter, setKindFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadProducts = useCallback(
    async (cursor?: string | null) => {
      if (!cursor) {
        setLoading(true);
      }
      setError(null);
      const res = await fetchAdminProducts(
        {
          ...(supplierId ? { supplierId } : {}),
          ...(statusFilter ? { status: statusFilter } : {}),
          ...(kindFilter ? { kind: kindFilter } : {}),
          ...(appliedSearch ? { q: appliedSearch } : {}),
          ...(cursor ? { cursor } : {}),
          limit: 20,
        },
        fetchFn,
      );
      if (!res.ok) {
        setError(res.message ?? t(locale, 'admin.common.actionError'));
        setLoading(false);
        return;
      }
      setItems((prev) => (cursor ? [...prev, ...res.data.items] : res.data.items));
      setNextCursor(res.data.nextCursor);
      setLoading(false);
    },
    [appliedSearch, fetchFn, kindFilter, locale, statusFilter, supplierId],
  );

  useEffect(() => {
    void loadProducts(null);
  }, [loadProducts]);

  useEffect(() => {
    let active = true;
    void fetchAdminSuppliers({ limit: 100 }, fetchFn).then((res) => {
      if (active && res.ok) {
        setSuppliers(res.data.items);
      }
    });
    return () => {
      active = false;
    };
  }, [fetchFn]);

  return (
    <div className="adminStack">
      <section className="heroIntro">
        <div className="bookingHeaderRow">
          <h1 className="pageTitle">{t(locale, 'admin.tours.listTitle')}</h1>
          <Link
            href={`/${locale}/admin/tours/new`}
            className="primaryButton"
            data-testid="new-tour-link"
          >
            {t(locale, 'admin.tours.createButton')}
          </Link>
        </div>
        <p className="pageSubtitle">{t(locale, 'admin.tours.listSubtitle')}</p>
      </section>

      <section className="widgetCard">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setAppliedSearch(searchInput.trim());
          }}
          className="adminFormGrid"
        >
          <label className="adminFieldLabel">
            <span>{t(locale, 'admin.tours.filterSupplier')}</span>
            <select
              className="adminInput"
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
            >
              <option value="">{t(locale, 'admin.tours.allSuppliers')}</option>
              {suppliers.map((sup) => (
                <option key={sup.id} value={sup.id}>
                  {sup.name}
                </option>
              ))}
            </select>
          </label>
          <label className="adminFieldLabel">
            <span>{t(locale, 'admin.tours.filterStatus')}</span>
            <select
              className="adminInput"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="">{t(locale, 'admin.tours.allStatuses')}</option>
              <option value="draft">{t(locale, 'admin.tours.status.draft')}</option>
              <option value="published">{t(locale, 'admin.tours.status.published')}</option>
              <option value="archived">{t(locale, 'admin.tours.status.archived')}</option>
            </select>
          </label>
          <label className="adminFieldLabel">
            <span>{t(locale, 'admin.tours.filterKind')}</span>
            <select
              className="adminInput"
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value)}
            >
              <option value="">{t(locale, 'admin.tours.allKinds')}</option>
              <option value="tour">{t(locale, 'admin.tours.kind.tour')}</option>
              <option value="activity">{t(locale, 'admin.tours.kind.activity')}</option>
              <option value="transfer">{t(locale, 'admin.tours.kind.transfer')}</option>
            </select>
          </label>
          <label className="adminFieldLabel">
            <span>{t(locale, 'admin.tours.searchLabel')}</span>
            <input
              type="text"
              className="adminInput"
              value={searchInput}
              placeholder={t(locale, 'admin.tours.searchPlaceholder')}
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
                setSupplierId('');
                setStatusFilter('');
                setKindFilter('');
                setSearchInput('');
                setAppliedSearch('');
              }}
            >
              {t(locale, 'admin.common.resetFilters')}
            </button>
          </div>
        </form>
      </section>

      {error ? (
        <div className="errorBox" role="alert">
          {error}
        </div>
      ) : null}

      {loading ? (
        <p className="resultMeta">{t(locale, 'admin.common.loading')}</p>
      ) : items.length === 0 ? (
        <div className="emptyState">{t(locale, 'admin.common.empty')}</div>
      ) : (
        <section className="widgetCard adminTableCard">
          <div className="adminTableWrap">
            <table className="adminTable">
              <thead>
                <tr>
                  <th>{t(locale, 'admin.tours.colTitle')}</th>
                  <th>{t(locale, 'admin.tours.colSupplier')}</th>
                  <th>{t(locale, 'admin.tours.colStatus')}</th>
                  <th>{t(locale, 'admin.tours.colNextDeparture')}</th>
                  <th>{t(locale, 'admin.tours.colFromPrice')}</th>
                  <th>{t(locale, 'admin.tours.openEditor')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} data-testid={`tour-row-${item.id}`}>
                    <td>
                      <strong>{item.titleVi ?? item.titleEn ?? item.region}</strong>
                      <div className="resultMeta">
                        {`${t(locale, `admin.tours.kind.${item.kind}`)} · ${item.region}`}
                      </div>
                    </td>
                    <td>{item.supplierName ?? item.supplierId}</td>
                    <td>
                      <span className={`statusChip ${productStatusClass(item.status)}`}>
                        {t(locale, `admin.tours.status.${item.status}`)}
                      </span>
                    </td>
                    <td>
                      {item.nextDepartureAt
                        ? formatInstant(item.nextDepartureAt, locale, item.timeZone)
                        : t(locale, 'admin.tours.noNextDeparture')}
                    </td>
                    <td>
                      {item.fromPrice
                        ? item.fromPrice.formatted
                        : t(locale, 'admin.tours.noFromPrice')}
                    </td>
                    <td>
                      <Link
                        href={`/${locale}/admin/tours/${encodeURIComponent(item.id)}`}
                        className="secondaryButton"
                      >
                        {t(locale, 'admin.tours.openEditor')}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {nextCursor ? (
        <div className="loadMoreRow">
          <button
            type="button"
            className="secondaryButton"
            onClick={() => {
              void loadProducts(nextCursor);
            }}
          >
            {t(locale, 'admin.common.loadMore')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
