import { LEGAL_DOC_TYPES, renderSafeMarkdownToHtml } from '@internationalota/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AuthForm } from '@/components/AuthForm';
import { CompanyFooter } from '@/components/CompanyFooter';
import { AdminBookingDetailView } from '@/components/admin/AdminBookingDetailClient';
import { CookieNoticeBanner } from '@/components/legal/CookieNoticeBanner';
import { LegalDocumentView } from '@/components/legal/LegalDocumentView';
import type { AdminBookingDetailDto } from '@/lib/admin-api';
import { classifyHoldError } from '@/lib/booking-api';
import type { PublicLegalDocDto } from '@/lib/legal-api';

describe('Web Legal & Recorded Consent UI (TASK-R-4)', () => {
  it('renders unreviewed draft banner in vi & en and escapes XSS payloads in markdown body', () => {
    const xssPayload = [
      '# Chính sách bảo mật',
      '',
      '<script>alert(1)</script>',
      '',
      '[bad](javascript:alert(2))',
      '',
      '<img src=x onerror="alert(3)">',
    ].join('\n');

    const safeHtml = renderSafeMarkdownToHtml(xssPayload);
    expect(safeHtml).not.toContain('<script>');
    expect(safeHtml).not.toContain('<img');
    expect(safeHtml).not.toContain('<a ');
    expect(safeHtml).not.toContain('href="javascript:');
    expect(safeHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    const baseDoc: PublicLegalDocDto = {
      id: '01950000-0000-7000-8000-000000000001',
      docType: 'privacy',
      version: 1,
      locale: 'vi',
      title: 'Chính sách bảo mật & Bảo vệ dữ liệu cá nhân',
      bodyMarkdown: xssPayload,
      renderedHtml: safeHtml,
      status: 'published',
      effectiveFrom: '2026-12-01T00:00:00.000Z',
      isLawyerReviewed: false,
      publishedAt: '2026-12-01T00:00:00.000Z',
      createdAt: '2026-12-01T00:00:00.000Z',
    };

    const viUnreviewedHtml = renderToStaticMarkup(
      <LegalDocumentView locale="vi" doc={baseDoc} versionCount={2} />,
    );
    expect(viUnreviewedHtml).toContain('Bản nháp — chờ luật sư xem xét');
    expect(viUnreviewedHtml).toContain('/vi/legal/privacy/versions');
    expect(viUnreviewedHtml).not.toContain('<script>');

    const enReviewedHtml = renderToStaticMarkup(
      <LegalDocumentView
        locale="en"
        doc={{ ...baseDoc, locale: 'en', isLawyerReviewed: true }}
        versionCount={1}
      />,
    );
    expect(enReviewedHtml).not.toContain('Draft — pending legal review');
    expect(enReviewedHtml).toContain('Lawyer reviewed');
  });

  it('renders all 6 legal links in CompanyFooter and essential cookie notice banner', () => {
    const footerHtml = renderToStaticMarkup(
      <CompanyFooter
        locale="vi"
        company={{
          legalName: 'Công ty Du lịch Demo',
          tradeName: 'Demo Tours',
          taxCode: '0300000000',
          businessRegistrationNo: '0300000000',
          address: 'Phú Quốc',
          phone: '+84 297 000 0000',
          email: 'legal@example.com',
          website: 'https://example.com',
          representativeName: 'Nguyễn Văn A',
          travelLicenceNo: null,
          ecommerceRegistrationNo: null,
          isPlaceholder: true,
        }}
      />,
    );
    for (const docType of LEGAL_DOC_TYPES) {
      expect(footerHtml).toContain(`href="/vi/legal/${docType}"`);
    }

    const cookieHtml = renderToStaticMarkup(<CookieNoticeBanner locale="vi" />);
    expect(cookieHtml).toContain('cookie-notice-banner');
    expect(cookieHtml).toContain('href="/vi/legal/privacy"');
    expect(cookieHtml).toContain('Chỉ sử dụng cookie thiết yếu');
  });

  it('renders mandatory sign-up consent checkbox linking terms & privacy, absent on sign-in', () => {
    const signUpHtml = renderToStaticMarkup(<AuthForm locale="vi" mode="sign-up" />);
    expect(signUpHtml).toContain('id="auth-legal-consent"');
    expect(signUpHtml).toContain('href="/vi/legal/terms"');
    expect(signUpHtml).toContain('href="/vi/legal/privacy"');
    expect(signUpHtml).toContain('disabled=""');

    const signInHtml = renderToStaticMarkup(<AuthForm locale="vi" mode="sign-in" />);
    expect(signInHtml).not.toContain('id="auth-legal-consent"');
  });

  it('classifies 409 legal_version_changed on hold creation with updated currentVersions', () => {
    const failure = classifyHoldError(
      409,
      {
        code: 'legal_version_changed',
        currentVersions: { terms: 3, privacy: 2, cancellation_refund: 1 },
      },
      'vi',
    );
    expect(failure.kind).toBe('legal_version_changed');
    if (failure.kind === 'legal_version_changed') {
      expect(failure.currentVersions).toEqual({
        terms: 3,
        privacy: 2,
        cancellation_refund: 1,
      });
      expect(failure.message).toContain('Tài liệu pháp lý vừa được cập nhật');
    }
  });

  it('displays recorded legal consents and cancellation policy version on AdminBookingDetailView', () => {
    const booking: AdminBookingDetailDto = {
      id: '01950000-0000-7000-8000-000000000501',
      reference: 'PQ-R4CONSENT',
      customerUserId: 'user-1',
      productId: 'prod-1',
      departureId: 'dep-1',
      status: 'confirmed',
      pax: { adult: 2, child: 0, infant: 0 },
      seats: 2,
      currency: 'VND',
      totalAmountMinor: '1000000',
      quoteSnapshot: {
        productId: 'prod-1',
        departureId: 'dep-1',
        startsAt: '2026-12-20T02:00:00.000Z',
        localDate: '2026-12-20',
        currency: 'VND',
        lines: [],
        totalAmountMinor: '1000000',
        seats: 2,
        priceListVersion: 1,
        cancellationPolicyVersion: 2,
        rules: [],
        weatherClause: null,
      },
      snapshotHash: 'abc',
      contactName: 'Nguyễn Thị C',
      contactEmail: 'c@example.com',
      contactPhone: '+84901234567',
      contactLocale: 'vi',
      holdExpiresAt: '2026-12-10T02:15:00.000Z',
      paymentRef: null,
      version: 1,
      confirmedAt: '2026-12-10T02:05:00.000Z',
      expiredAt: null,
      cancelledAt: null,
      createdAt: '2026-12-10T02:00:00.000Z',
      updatedAt: '2026-12-10T02:05:00.000Z',
      attempts: [],
      refunds: [],
      emails: [],
      legalConsents: [
        {
          id: 'c-1',
          subjectType: 'booking',
          subjectId: '01950000-0000-7000-8000-000000000501',
          docType: 'terms',
          docVersion: 2,
          locale: 'vi',
          ipHash: 'a'.repeat(64),
          userAgentHash: 'b'.repeat(64),
          acceptedAt: '2026-12-10T02:00:00.000Z',
        },
        {
          id: 'c-2',
          subjectType: 'booking',
          subjectId: '01950000-0000-7000-8000-000000000501',
          docType: 'tour_cancellation_policy',
          docVersion: 2,
          locale: 'vi',
          ipHash: 'a'.repeat(64),
          userAgentHash: 'b'.repeat(64),
          acceptedAt: '2026-12-10T02:00:00.000Z',
        },
      ],
    };

    const html = renderToStaticMarkup(<AdminBookingDetailView locale="vi" booking={booking} />);
    expect(html).toContain('admin-booking-legal-consents');
    expect(html).toContain('Chính sách hủy của tour v2');
    expect(html).toContain('Điều khoản sử dụng');
  });
});
