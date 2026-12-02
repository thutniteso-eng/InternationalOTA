'use client';

import { t, type BuiltinLocale } from '@internationalota/i18n';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import {
  fetchAdminProduct,
  fetchAdminProductDepartures,
  fetchAdminReferenceData,
  type AdminCatalogProductDto,
  type AdminReferenceDataDto,
} from '@/lib/admin-catalog-api';
import { AdminTourContentTab } from './tour-editor/AdminTourContentTab';
import { AdminTourDeparturesTab } from './tour-editor/AdminTourDeparturesTab';
import { AdminTourGeneralTab } from './tour-editor/AdminTourGeneralTab';
import { AdminTourImagesTab } from './tour-editor/AdminTourImagesTab';
import { AdminTourPricingPolicyTab } from './tour-editor/AdminTourPricingPolicyTab';
import { AdminTourPublishTab } from './tour-editor/AdminTourPublishTab';

export type TourEditorTab =
  'general' | 'content' | 'images' | 'pricingPolicy' | 'departures' | 'publish';

const EDITOR_TABS: readonly TourEditorTab[] = [
  'general',
  'content',
  'images',
  'pricingPolicy',
  'departures',
  'publish',
];

export function AdminTourEditorClient({
  locale,
  productId,
  initialTab = 'general',
  fetchFn = fetch,
}: {
  readonly locale: BuiltinLocale;
  readonly productId: string;
  readonly initialTab?: TourEditorTab;
  readonly fetchFn?: typeof fetch;
}): React.JSX.Element {
  const [activeTab, setActiveTab] = useState<TourEditorTab>(initialTab);
  const [product, setProduct] = useState<AdminCatalogProductDto | null>(null);
  const [refData, setRefData] = useState<AdminReferenceDataDto | null>(null);
  const [departuresCount, setDeparturesCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadProduct = useCallback(async () => {
    setError(null);
    const res = await fetchAdminProduct(productId, fetchFn);
    if (!res.ok) {
      setError(res.message ?? t(locale, 'admin.common.actionError'));
      setLoading(false);
      return;
    }
    setProduct(res.data);
    setLoading(false);
  }, [fetchFn, locale, productId]);

  useEffect(() => {
    let active = true;
    void Promise.all([
      fetchAdminProduct(productId, fetchFn),
      fetchAdminReferenceData(fetchFn),
      fetchAdminProductDepartures(productId, undefined, undefined, fetchFn),
    ]).then(([prodRes, refRes, depRes]) => {
      if (!active) return;
      if (prodRes.ok) {
        setProduct(prodRes.data);
      } else {
        setError(prodRes.message ?? t(locale, 'admin.common.actionError'));
      }
      if (refRes.ok) {
        setRefData(refRes.data);
      }
      if (depRes.ok) {
        setDeparturesCount(depRes.data.items.length);
      }
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [fetchFn, locale, productId]);

  if (loading) {
    return <p className="resultMeta">{t(locale, 'admin.common.loading')}</p>;
  }

  if (error || !product) {
    return (
      <div className="adminStack">
        <div className="errorBox" role="alert">
          {error ?? t(locale, 'admin.common.empty')}
        </div>
        <Link href={`/${locale}/admin/tours`} className="secondaryButton">
          {t(locale, 'admin.tours.backToList')}
        </Link>
      </div>
    );
  }

  const activeSlug =
    locale === 'en' ? (product.slugEn ?? product.slugVi) : (product.slugVi ?? product.slugEn);
  const displayTitle =
    (locale === 'en'
      ? (product.titleEn ?? product.titleVi)
      : (product.titleVi ?? product.titleEn)) ?? product.region;

  return (
    <div className="adminStack">
      <section className="heroIntro">
        <div className="bookingHeaderRow">
          <div>
            <h1 className="pageTitle">{displayTitle}</h1>
            <p className="resultMeta">
              {`${t(locale, 'admin.tours.editTitle')} · ${product.supplierName ?? product.supplierId}`}
            </p>
          </div>
          <div className="adminTagRow">
            <span
              className={`statusChip ${product.status === 'published' ? 'statusChipConfirmed' : product.status === 'archived' ? 'statusChipCancelled' : 'statusChipPending'}`}
              data-testid="tour-status-chip"
            >
              {t(locale, `admin.tours.status.${product.status}`)}
            </span>
            {product.status === 'published' && activeSlug ? (
              <Link
                href={`/${locale}/tours/${encodeURIComponent(activeSlug)}`}
                className="secondaryButton"
              >
                {t(locale, 'admin.tours.viewPublicLink')}
              </Link>
            ) : null}
            <Link href={`/${locale}/admin/tours`} className="secondaryButton">
              {t(locale, 'admin.tours.backToList')}
            </Link>
          </div>
        </div>
      </section>

      <nav className="adminTabBar" aria-label={t(locale, 'admin.tours.editTitle')}>
        {EDITOR_TABS.map((tab) => (
          <button
            key={tab}
            type="button"
            className={`adminTabButton ${activeTab === tab ? 'adminTabButtonActive' : ''}`}
            onClick={() => setActiveTab(tab)}
            data-testid={`editor-tab-${tab}`}
          >
            {t(locale, `admin.tours.tab.${tab}`)}
          </button>
        ))}
      </nav>

      {activeTab === 'general' ? (
        <AdminTourGeneralTab
          locale={locale}
          product={product}
          refData={refData}
          hasDepartures={departuresCount > 0}
          onSaved={(updated) => setProduct(updated)}
          fetchFn={fetchFn}
        />
      ) : null}

      {activeTab === 'content' ? (
        <AdminTourContentTab
          locale={locale}
          product={product}
          onSaved={loadProduct}
          fetchFn={fetchFn}
        />
      ) : null}

      {activeTab === 'images' ? (
        <AdminTourImagesTab
          locale={locale}
          product={product}
          onSaved={loadProduct}
          fetchFn={fetchFn}
        />
      ) : null}

      {activeTab === 'pricingPolicy' ? (
        <AdminTourPricingPolicyTab
          locale={locale}
          product={product}
          refData={refData}
          fetchFn={fetchFn}
        />
      ) : null}

      {activeTab === 'departures' ? (
        <AdminTourDeparturesTab
          locale={locale}
          product={product}
          onDeparturesChanged={setDeparturesCount}
          fetchFn={fetchFn}
        />
      ) : null}

      {activeTab === 'publish' ? (
        <AdminTourPublishTab
          locale={locale}
          product={product}
          onUpdated={(updated) => setProduct(updated)}
          fetchFn={fetchFn}
        />
      ) : null}
    </div>
  );
}
