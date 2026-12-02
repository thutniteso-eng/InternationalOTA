import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseFormattedMoneyInput } from '@internationalota/money';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: () => {},
    replace: () => {},
  }),
}));
import { AdminBookingDetailView } from '@/components/admin/AdminBookingDetailClient';
import { AdminDashboardView } from '@/components/admin/AdminDashboardClient';
import { AdminNewTourClient } from '@/components/admin/AdminNewTourClient';
import { AdminSuppliersClient } from '@/components/admin/AdminSuppliersClient';
import { AdminToursListClient } from '@/components/admin/AdminToursListClient';
import { AdminTourContentTab } from '@/components/admin/tour-editor/AdminTourContentTab';
import { AdminTourDeparturesTab } from '@/components/admin/tour-editor/AdminTourDeparturesTab';
import { AdminTourGeneralTab } from '@/components/admin/tour-editor/AdminTourGeneralTab';
import { AdminTourImagesTab } from '@/components/admin/tour-editor/AdminTourImagesTab';
import { AdminTourPricingPolicyTab } from '@/components/admin/tour-editor/AdminTourPricingPolicyTab';
import { AdminTourPublishTab } from '@/components/admin/tour-editor/AdminTourPublishTab';
import type { AdminBookingDetailDto, AdminDashboardDto } from '@/lib/admin-api';
import type { AdminCatalogProductDto, AdminReferenceDataDto } from '@/lib/admin-catalog-api';

function collectTsFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = resolve(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (
      (full.endsWith('.ts') || full.endsWith('.tsx')) &&
      !full.endsWith('.spec.ts') &&
      !full.endsWith('.spec.tsx')
    ) {
      results.push(full);
    }
  }
  return results;
}

const SAMPLE_PRODUCT: AdminCatalogProductDto = {
  id: '01950000-0000-7000-8000-000000000101',
  supplierId: '01950000-0000-7000-8000-000000000010',
  supplierName: 'Biển Xanh Tours (Demo)',
  supplierStatus: 'active',
  kind: 'tour',
  status: 'draft',
  countryAlpha2: 'VN',
  region: 'An Thới, Phú Quốc',
  location: { lat: 9.914, lng: 104.017 },
  meetingPointNote: 'Cảng An Thới',
  timeZone: 'Asia/Ho_Chi_Minh',
  durationMinutes: 480,
  publishedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  titleVi: 'Lặn ngắm san hô Hòn Móng Tay (Demo)',
  titleEn: 'Hon Mong Tay Coral Snorkeling (Demo)',
  slugVi: 'lan-ngam-san-ho-hon-mong-tay-demo',
  slugEn: 'hon-mong-tay-coral-snorkeling-demo',
  publishChecklist: {
    supplierActive: true,
    missingLocales: [],
    hasLocation: true,
    hasTimeZone: true,
    readyToPublish: true,
  },
  translations: [
    {
      productId: '01950000-0000-7000-8000-000000000101',
      locale: 'vi',
      title: 'Lặn ngắm san hô Hòn Móng Tay (Demo)',
      slug: 'lan-ngam-san-ho-hon-mong-tay-demo',
      summary: 'Khám phá san hô Nam Đảo',
      description: 'Tour cả ngày tại quần đảo An Thới.',
      highlights: ['San hô tự nhiên'],
      inclusions: ['Cano', 'Ăn trưa'],
      exclusions: ['Chi phí cá nhân'],
    },
    {
      productId: '01950000-0000-7000-8000-000000000101',
      locale: 'en',
      title: 'Hon Mong Tay Coral Snorkeling (Demo)',
      slug: 'hon-mong-tay-coral-snorkeling-demo',
      summary: 'Explore South Phu Quoc reefs',
      description: 'Full-day speedboat tour in An Thoi archipelago.',
      highlights: ['Natural coral reefs'],
      inclusions: ['Speedboat', 'Lunch'],
      exclusions: ['Personal expenses'],
    },
  ],
  images: [
    {
      id: 'img-1',
      url: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e',
      sort: 0,
      alt: { vi: 'Biển xanh', en: 'Blue ocean' },
    },
  ],
};

const SAMPLE_REF: AdminReferenceDataDto = {
  countries: [{ alpha2: 'VN', nameEn: 'Vietnam' }],
  timeZones: [{ name: 'Asia/Ho_Chi_Minh', countryAlpha2: 'VN' }],
  currencies: [{ code: 'VND', minorUnits: 0, nameEn: 'Vietnamese Dong' }],
};

describe('Admin Catalog Web Console & Money Input Guard (TASK-R-3 AC5-AC6)', () => {
  it('AC5: Tour Editor tabs render cleanly in vi and en with OSM preview, side-by-side content, live U1 policy preview, and checklist', () => {
    const generalHtml = renderToStaticMarkup(
      <AdminTourGeneralTab
        locale="vi"
        product={SAMPLE_PRODUCT}
        refData={SAMPLE_REF}
        hasDepartures={true}
        onSaved={() => {}}
      />,
    );
    expect(generalHtml).toContain(
      'https://www.openstreetmap.org/?mlat=9.914&amp;mlon=104.017#map=14/9.914/104.017',
    );
    expect(generalHtml).toContain('disabled=""');
    expect(generalHtml).toContain('Biển Xanh Tours (Demo)');

    const contentHtml = renderToStaticMarkup(
      <AdminTourContentTab locale="vi" product={SAMPLE_PRODUCT} onSaved={async () => {}} />,
    );
    expect(contentHtml).toContain('lan-ngam-san-ho-hon-mong-tay-demo');
    expect(contentHtml).toContain('hon-mong-tay-coral-snorkeling-demo');
    expect(contentHtml).toContain('Tạo từ tiêu đề');

    const imagesHtml = renderToStaticMarkup(
      <AdminTourImagesTab locale="en" product={SAMPLE_PRODUCT} onSaved={async () => {}} />,
    );
    expect(imagesHtml).toContain('https://images.unsplash.com/photo-1507525428034-b723cf961d3e');

    const pricingHtmlVi = renderToStaticMarkup(
      <AdminTourPricingPolicyTab locale="vi" product={SAMPLE_PRODUCT} refData={SAMPLE_REF} />,
    );
    expect(pricingHtmlVi).toContain('policy-live-preview');
    expect(pricingHtmlVi).toContain('48 giờ');

    const pricingHtmlEn = renderToStaticMarkup(
      <AdminTourPricingPolicyTab locale="en" product={SAMPLE_PRODUCT} refData={SAMPLE_REF} />,
    );
    expect(pricingHtmlEn).toContain('Cancel 48+ hours before start: 100% refund.');

    const departuresHtml = renderToStaticMarkup(
      <AdminTourDeparturesTab
        locale="vi"
        product={SAMPLE_PRODUCT}
        onDeparturesChanged={() => {}}
      />,
    );
    expect(departuresHtml).toContain('Xem trước');
    expect(departuresHtml).toContain('Tạo lịch khởi hành');

    const publishHtml = renderToStaticMarkup(
      <AdminTourPublishTab locale="vi" product={SAMPLE_PRODUCT} onUpdated={() => {}} />,
    );
    expect(publishHtml).toContain('Sẵn sàng xuất bản');
    expect(publishHtml).toContain('Xuất bản tour');
  });

  it('AC5: Dashboard & Booking Detail expose navigation links to Suppliers, Tours, and Tour Editor', () => {
    const dash: AdminDashboardDto = {
      today: {
        totalBookings: 2,
        byStatus: { held: 1, payment_pending: 0, confirmed: 1, cancelled: 0, expired: 0 },
        confirmedRevenueByCurrency: [{ currency: 'VND', totalAmountMinor: '890000' }],
      },
      last7Days: {
        totalBookings: 5,
        byStatus: { held: 1, payment_pending: 0, confirmed: 4, cancelled: 0, expired: 0 },
        confirmedRevenueByCurrency: [{ currency: 'VND', totalAmountMinor: '3560000' }],
      },
      latestReconciliation: null,
      pendingRefundsCount: 0,
    };
    const dashHtml = renderToStaticMarkup(<AdminDashboardView locale="vi" data={dash} />);
    expect(dashHtml).toContain('/vi/admin/suppliers');
    expect(dashHtml).toContain('/vi/admin/tours');
    expect(dashHtml).toContain('/vi/admin/tours/new');

    const booking: AdminBookingDetailDto = {
      id: 'b-1',
      reference: 'PQ-LINK1',
      customerUserId: 'cust-1',
      status: 'confirmed',
      productId: SAMPLE_PRODUCT.id,
      departureId: 'dep-1',
      currency: 'VND',
      totalAmountMinor: '1780000',
      seats: 2,
      pax: { adult: 2, child: 0, infant: 0 },
      quoteSnapshot: {
        productId: SAMPLE_PRODUCT.id,
        departureId: 'dep-1',
        startsAt: '2026-12-20T01:00:00.000Z',
        localDate: '2026-12-20',
        currency: 'VND',
        lines: [
          {
            paxType: 'adult',
            quantity: 2,
            unitAmountMinor: '890000',
            lineAmountMinor: '1780000',
          },
        ],
        totalAmountMinor: '1780000',
        seats: 2,
        priceListVersion: 1,
        cancellationPolicyVersion: 1,
        rules: [{ hoursBeforeStart: 0, refundPercent: 0 }],
        weatherClause: null,
      },
      snapshotHash: 'hash-1',
      contactName: 'Khách Demo',
      contactEmail: 'guest@example.test',
      contactPhone: '+84901234567',
      contactLocale: 'vi',
      holdExpiresAt: '2026-12-03T01:05:00.000Z',
      paymentRef: 'vnp-1',
      version: 1,
      confirmedAt: '2026-12-03T01:00:00.000Z',
      expiredAt: null,
      cancelledAt: null,
      createdAt: '2026-12-03T00:50:00.000Z',
      updatedAt: '2026-12-03T01:00:00.000Z',
      events: [],
      attempts: [],
      refunds: [],
      emails: [],
    };
    const detailHtml = renderToStaticMarkup(
      <AdminBookingDetailView locale="vi" booking={booking} />,
    );
    expect(detailHtml).toContain(`/vi/admin/tours/${SAMPLE_PRODUCT.id}`);
    expect(detailHtml).toContain(`/vi/admin/tours/${SAMPLE_PRODUCT.id}?tab=departures`);

    // Smoke-render SSR client shells cleanly
    expect(renderToStaticMarkup(<AdminSuppliersClient locale="vi" />)).toContain(
      'Tạo nhà cung cấp',
    );
    expect(renderToStaticMarkup(<AdminToursListClient locale="vi" />)).toContain(
      '/vi/admin/tours/new',
    );
    expect(renderToStaticMarkup(<AdminNewTourClient locale="vi" />)).toContain('/vi/admin/tours');
  });

  it('AC6 & Mutation (d): Money parser handles grouped VND formats without parseFloat and rejects fractional VND decimals', () => {
    // Integer VND with dot grouping ("1.250.000") and comma grouping ("1,250,000") must parse identically to 1250000n
    // Mutation (d) using parseFloat("1.250.000") produces 1.25 and fails here!
    expect(parseFormattedMoneyInput('1.250.000', 'VND')).toEqual({
      ok: true,
      amountMinor: 1250000n,
    });
    expect(parseFormattedMoneyInput('1,250,000', 'VND')).toEqual({
      ok: true,
      amountMinor: 1250000n,
    });
    expect(parseFormattedMoneyInput('890000', 'VND')).toEqual({
      ok: true,
      amountMinor: 890000n,
    });
    // Fractional VND MUST fail with 'fractional'
    expect(parseFormattedMoneyInput('890000.50', 'VND')).toEqual({
      ok: false,
      error: 'fractional',
    });
    expect(parseFormattedMoneyInput('123.45', 'VND')).toEqual({
      ok: false,
      error: 'fractional',
    });

    // Enforce zero parseFloat anywhere in web admin/lib/money source files
    const webAdminDir = resolve(import.meta.dirname, '../components/admin');
    const webLibDir = resolve(import.meta.dirname, '../lib');
    const moneySrcDir = resolve(import.meta.dirname, '../../../../packages/money/src');
    for (const file of [
      ...collectTsFiles(webAdminDir),
      ...collectTsFiles(webLibDir),
      ...collectTsFiles(moneySrcDir),
    ]) {
      const content = readFileSync(file, 'utf8');
      expect(content, `forbidden parseFloat() found in ${file}`).not.toMatch(/\bparseFloat\s*\(/);
    }
  });
});
