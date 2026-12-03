import {
  type DatabaseClient,
  grantRoleByEmail,
  legalConsents,
  legalDocuments,
  opsAdminAudit,
  seedReferenceData,
  sql,
} from '@internationalota/db';
import { LEGAL_DOC_TYPES } from '@internationalota/shared';
import { addDays, todayInTimeZone } from '@internationalota/time';
import { type INestApplication, ServiceUnavailableException } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDbInstance } from '../../../test/test-db.js';
import { AppModule } from '../../app.module.js';
import { configureApp } from '../../app.setup.js';
import { I18nModule } from '../../common/i18n/i18n.module.js';
import { DatabaseModule, DRIZZLE_DB } from '../../database/database.module.js';
import type { AdminBookingDetailDto, HoldBookingResponseDto } from '../booking/index.js';
import type { AdminCatalogProductDto } from '../catalog/index.js';
import { IdempotencyModule } from '../idempotency/index.js';
import { IdentityModule } from '../identity/index.js';
import type { GenerateDeparturesResult } from '../inventory/index.js';
import type { PublicQuoteResponse } from '../pricing/index.js';
import { SettingsModule } from '../settings/index.js';
import type { SupplierRecord } from '../supply/index.js';
import { LegalModule } from './legal.module.js';
import { LegalService } from './legal.service.js';
import type {
  AdminLegalDetailResponse,
  AdminLegalDocVersionDto,
  AdminLegalOverviewResponse,
  AdminLegalPreviewResponse,
  PublicLegalCurrentResponse,
  PublicLegalDocDto,
  PublicLegalVersionsResponse,
} from './legal.types.js';

const TEST_AUTH_SECRET = 'r4-legal-consent-test-secret-key-at-least-32-chars';

function extractCookieHeader(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
}

describe('Legal Documents, Markdown XSS/Placeholders & Recorded Consent (TASK-R-4)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let db: DatabaseClient;
  let testDb: TestDbInstance;
  let legalService: LegalService;

  let adminCookie: string;
  let operatorCookie: string;
  let customerCookie: string;
  let customerUserId: string;

  let savedDbUrl: string | undefined;
  let savedAuthSecret: string | undefined;
  let savedTrustedOrigins: string | undefined;
  let savedProxyCidrs: string | undefined;
  let savedBossDisabled: string | undefined;
  let savedAppEnv: string | undefined;
  let savedPepper: string | undefined;

  let seq = 0;
  const nextKey = (prefix: string) => `${prefix}-${++seq}`;

  async function signUpAndSignIn(
    email: string,
    name: string,
    forwardedIp: string,
    role?: 'admin' | 'operator',
    userAgent = 'LegalSpecAgent/1.0',
  ): Promise<{ cookie: string; userId: string }> {
    const password = 'LegalPassword123!';
    const suRes = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:3000',
        'X-Forwarded-For': forwardedIp,
        'User-Agent': userAgent,
      },
      body: JSON.stringify({
        email,
        password,
        name,
        locale: 'vi',
        acceptedDocs: { terms: 1, privacy: 1 },
      }),
    });
    expect(suRes.status).toBe(200);
    if (role) {
      await grantRoleByEmail(db, email, role);
    }

    const siRes = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:3000',
        'X-Forwarded-For': forwardedIp,
      },
      body: JSON.stringify({ email, password }),
    });
    expect(siRes.status).toBe(200);
    const body = (await siRes.json()) as { user: { id: string } };
    return { cookie: extractCookieHeader(siRes), userId: body.user.id };
  }

  async function requestJson<T>(
    method: string,
    path: string,
    cookie?: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<{ status: number; body: T }> {
    const headers: Record<string, string> = { ...(extraHeaders ?? {}) };
    if (cookie) headers['Cookie'] = cookie;
    if (method !== 'GET') {
      headers['Content-Type'] = 'application/json';
      if (!headers['Idempotency-Key']) {
        headers['Idempotency-Key'] = nextKey('r4-key');
      }
    }
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as T) : ({} as T) };
  }

  beforeAll(async () => {
    savedDbUrl = process.env['DATABASE_URL'];
    savedAuthSecret = process.env['BETTER_AUTH_SECRET'];
    savedTrustedOrigins = process.env['AUTH_TRUSTED_ORIGINS'];
    savedProxyCidrs = process.env['TRUSTED_PROXY_CIDRS'];
    savedBossDisabled = process.env['PG_BOSS_DISABLED'];
    savedAppEnv = process.env['APP_ENV'];
    savedPepper = process.env['CONSENT_HASH_PEPPER'];

    testDb = await createTestDatabase();
    await seedReferenceData(testDb.db);

    process.env['DATABASE_URL'] = testDb.testUrl;
    process.env['BETTER_AUTH_SECRET'] = TEST_AUTH_SECRET;
    process.env['AUTH_TRUSTED_ORIGINS'] = 'http://localhost:3000,http://127.0.0.1';
    process.env['TRUSTED_PROXY_CIDRS'] = '127.0.0.1/32,::1/128';
    process.env['PG_BOSS_DISABLED'] = 'true';
    process.env['APP_ENV'] = 'test';
    process.env['CONSENT_HASH_PEPPER'] = 'r4-server-side-pepper-secret-0123456789';

    const mod: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = mod.createNestApplication({ bodyParser: false });
    configureApp(app);
    await app.init();
    await app.listen(0);
    baseUrl = await app.getUrl();
    db = mod.get<DatabaseClient>(DRIZZLE_DB);
    legalService = mod.get(LegalService);

    const admin = await signUpAndSignIn('r4-admin@example.test', 'R4 Admin', '10.44.0.1', 'admin');
    adminCookie = admin.cookie;
    const op = await signUpAndSignIn(
      'r4-operator@example.test',
      'R4 Operator',
      '10.44.0.2',
      'operator',
    );
    operatorCookie = op.cookie;
    const cust = await signUpAndSignIn(
      'r4-customer@example.test',
      'R4 Customer',
      '10.44.0.3',
      undefined,
      'CustomBrowser/2.5',
    );
    customerCookie = cust.cookie;
    customerUserId = cust.userId;
  });

  afterAll(async () => {
    await app?.close();
    if (savedDbUrl === undefined) delete process.env['DATABASE_URL'];
    else process.env['DATABASE_URL'] = savedDbUrl;
    if (savedAuthSecret === undefined) delete process.env['BETTER_AUTH_SECRET'];
    else process.env['BETTER_AUTH_SECRET'] = savedAuthSecret;
    if (savedTrustedOrigins === undefined) delete process.env['AUTH_TRUSTED_ORIGINS'];
    else process.env['AUTH_TRUSTED_ORIGINS'] = savedTrustedOrigins;
    if (savedProxyCidrs === undefined) delete process.env['TRUSTED_PROXY_CIDRS'];
    else process.env['TRUSTED_PROXY_CIDRS'] = savedProxyCidrs;
    if (savedBossDisabled === undefined) delete process.env['PG_BOSS_DISABLED'];
    else process.env['PG_BOSS_DISABLED'] = savedBossDisabled;
    if (savedAppEnv === undefined) delete process.env['APP_ENV'];
    else process.env['APP_ENV'] = savedAppEnv;
    if (savedPepper === undefined) delete process.env['CONSENT_HASH_PEPPER'];
    else process.env['CONSENT_HASH_PEPPER'] = savedPepper;
    await testDb?.teardown();
  });

  it('AC5: seeds all 6 doc types x 2 locales marked unreviewed with draft banner', async () => {
    for (const locale of ['vi', 'en'] as const) {
      const curRes = await requestJson<PublicLegalCurrentResponse>(
        'GET',
        `/public/legal/current?locale=${locale}`,
      );
      expect(curRes.status).toBe(200);
      expect(curRes.body.documents.map((d) => d.docType)).toEqual([...LEGAL_DOC_TYPES]);
      for (const docType of LEGAL_DOC_TYPES) {
        const docRes = await requestJson<PublicLegalDocDto>(
          'GET',
          `/public/legal/${docType}?locale=${locale}`,
        );
        expect(docRes.status).toBe(200);
        expect(docRes.body.version).toBe(1);
        expect(docRes.body.isLawyerReviewed).toBe(false);
        expect(docRes.body.bodyMarkdown).toContain(
          locale === 'vi' ? 'Bản nháp — chờ luật sư xem xét' : 'Draft — pending legal review',
        );
      }
    }
  });

  it('AC1 & AC6: enforces DB immutability triggers, fail-closed audit, RBAC, and effective_from resolution (kills Mutation d)', async () => {
    // DB triggers block direct UPDATE (content/status tamper), DELETE, and TRUNCATE on legal.documents & legal.consents
    await expect(
      testDb.pool.query(
        `UPDATE legal.documents SET body_markdown = 'tampered' WHERE doc_type = 'terms' AND locale = 'vi' AND version = 1`,
      ),
    ).rejects.toThrow(/immutable|restrict/i);
    await expect(
      testDb.pool.query(
        `UPDATE legal.documents SET status = 'draft', effective_from = NULL WHERE doc_type = 'terms' AND locale = 'vi' AND version = 1`,
      ),
    ).rejects.toThrow();
    await expect(
      testDb.pool.query(`DELETE FROM legal.documents WHERE doc_type = 'terms'`),
    ).rejects.toThrow(/insert-only|forbidden/i);
    await expect(testDb.pool.query(`TRUNCATE TABLE legal.documents`)).rejects.toThrow(
      /insert-only|forbidden/i,
    );
    await expect(testDb.pool.query(`UPDATE legal.consents SET doc_version = 99`)).rejects.toThrow(
      /insert-only|forbidden/i,
    );
    await expect(testDb.pool.query(`DELETE FROM legal.consents`)).rejects.toThrow(
      /insert-only|forbidden/i,
    );
    await expect(testDb.pool.query(`TRUNCATE TABLE legal.consents`)).rejects.toThrow(
      /insert-only|forbidden/i,
    );

    // Operator can inspect overview & create a draft, but CANNOT publish or toggle lawyer review (403)
    const ovRes = await requestJson<AdminLegalOverviewResponse>(
      'GET',
      '/admin/legal?locale=vi',
      operatorCookie,
    );
    expect(ovRes.status).toBe(200);
    expect(ovRes.body.documents).toHaveLength(6);

    const draftRes = await requestJson<AdminLegalDocVersionDto>(
      'POST',
      '/admin/legal/privacy/vi/drafts',
      operatorCookie,
      {
        title: 'Chính sách bảo mật v2 (tương lai)',
        bodyMarkdown:
          '> Bản nháp — chờ luật sư xem xét\n\n## Cập nhật tương lai\n- {{company.legal_name}}',
        reason: 'prepare v2 privacy draft',
      },
    );
    expect(draftRes.status).toBe(201);
    expect(draftRes.body.version).toBe(2);
    expect(draftRes.body.status).toBe('draft');
    expect(draftRes.body.effectiveFrom).toBeNull();

    const opPub = await requestJson(
      'POST',
      '/admin/legal/privacy/vi/versions/2/publish',
      operatorCookie,
      { reason: 'operator try' },
    );
    expect(opPub.status).toBe(403);
    const opReview = await requestJson(
      'POST',
      '/admin/legal/privacy/vi/versions/1/lawyer-review',
      operatorCookie,
      { isLawyerReviewed: true, reason: 'operator try' },
    );
    expect(opReview.status).toBe(403);
    expect(
      (
        await requestJson('POST', '/admin/legal/privacy/vi/versions/2/publish', customerCookie, {
          reason: 'cust',
        })
      ).status,
    ).toBe(403);
    expect((await requestJson('POST', '/admin/legal/privacy/vi/versions/2/publish')).status).toBe(
      401,
    );

    // Backdated effectiveFrom is rejected with 422
    const pastPub = await requestJson(
      'POST',
      '/admin/legal/privacy/vi/versions/2/publish',
      adminCookie,
      {
        effectiveFrom: new Date(Date.now() - 3_600_000).toISOString(),
        reason: 'past date test',
      },
    );
    expect(pastPub.status).toBe(422);

    // Future-dated v2 publish -> status='published' with effectiveFrom = now + 1 day; public/legal/privacy STILL serves v1 until effective_from!
    const futureDate = new Date(Date.now() + 86_400_000);
    const futurePub = await requestJson<AdminLegalDocVersionDto>(
      'POST',
      '/admin/legal/privacy/vi/versions/2/publish',
      adminCookie,
      {
        effectiveFrom: futureDate.toISOString(),
        reason: 'schedule future privacy v2',
      },
    );
    expect(futurePub.status).toBe(200);
    expect(futurePub.body.status).toBe('published');

    // Re-publishing already published version returns 409
    const repubRes = await requestJson(
      'POST',
      '/admin/legal/privacy/vi/versions/2/publish',
      adminCookie,
      { reason: 'republish try' },
    );
    expect(repubRes.status).toBe(409);

    // Current endpoint MUST still return v1 (kills Mutation d ignoring effective_from!)
    const curBefore = await requestJson<PublicLegalDocDto>(
      'GET',
      '/public/legal/privacy?locale=vi',
    );
    expect(curBefore.status).toBe(200);
    expect(curBefore.body.version).toBe(1);

    // Simulated DB clock offset (+2 days) resolves future-dated v2
    const atFutureClock = await legalService.getCurrentPublicDocument('privacy', 'vi', undefined, {
      asOf: new Date(Date.now() + 2 * 86_400_000),
    });
    expect(atFutureClock.version).toBe(2);

    // Public versions list exposes both v1 (current) and scheduled v2 (isCurrent: false)
    const versionsRes = await requestJson<PublicLegalVersionsResponse>(
      'GET',
      '/public/legal/privacy/versions?locale=vi',
    );
    expect(versionsRes.status).toBe(200);
    expect(versionsRes.body.currentVersion).toBe(1);

    // Fail-closed ADMIN_AUDIT_PORT test (isolated LegalModule without OpsModule)
    const isolatedMod = await Test.createTestingModule({
      imports: [
        DatabaseModule,
        I18nModule,
        IdentityModule,
        IdempotencyModule,
        SettingsModule,
        LegalModule,
      ],
    }).compile();
    const isolatedLegal = isolatedMod.get(LegalService);
    await expect(
      isolatedLegal.createDraftVersion(
        'complaints',
        'vi',
        { title: 'Draft', bodyMarkdown: 'Body' },
        'admin-test',
      ),
    ).rejects.toThrow(ServiceUnavailableException);
    const afterRollback = await db
      .select()
      .from(legalDocuments)
      .where(sql`doc_type = 'complaints' AND locale = 'vi' AND version > 1`);
    expect(afterRollback).toHaveLength(0);
    await isolatedMod.close();
  });

  it('AC2 & AC3: resolves company profile placeholders live, blocks unknown placeholder 422 on publish, and escapes XSS in API render/preview', async () => {
    // Update company profile -> public legal page reflects updated legal name WITHOUT new legal version
    const updComp = await requestJson('PUT', '/admin/settings/company', adminCookie, {
      legalName: 'Công ty Du lịch Biển Xanh (R4 Test)',
      tradeName: 'Bien Xanh R4',
      taxCode: '0311223344',
      businessRegistrationNo: '0311223344',
      address: '10 Trần Hưng Đạo, Phú Quốc',
      phone: '+84 297 888 9999',
      email: 'legal-r4@example.com',
      website: 'https://r4-legal.example.com',
      representativeName: 'Trần Văn B',
      travelLicenceNo: 'GP-LHQT-7788',
      ecommerceRegistrationNo: 'TMDT-5566',
      isPlaceholder: false,
      reason: 'update company info for R-4 placeholder test',
    });
    expect(updComp.status).toBe(200);

    const complaintsDoc = await requestJson<PublicLegalDocDto>(
      'GET',
      '/public/legal/complaints?locale=vi',
    );
    expect(complaintsDoc.status).toBe(200);
    expect(complaintsDoc.body.version).toBe(1);
    expect(complaintsDoc.body.bodyMarkdown).toContain('Công ty Du lịch Biển Xanh (R4 Test)');
    expect(complaintsDoc.body.bodyMarkdown).toContain('0311223344');

    // Draft with unknown placeholder -> preview warns, publish fails with 422
    const badPreview = await requestJson<AdminLegalPreviewResponse>(
      'POST',
      '/admin/legal/payment/vi/preview',
      operatorCookie,
      {
        title: 'Preview test',
        bodyMarkdown: 'Hello {{company.nonexistent}} <script>alert(1)</script>',
      },
    );
    expect(badPreview.status).toBe(200);
    expect(badPreview.body.unknownPlaceholders).toEqual(['company.nonexistent']);
    expect(badPreview.body.renderedHtml).not.toContain('<script>');
    expect(badPreview.body.renderedHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    const badDraft = await requestJson<AdminLegalDocVersionDto>(
      'POST',
      '/admin/legal/payment/vi/drafts',
      operatorCookie,
      {
        title: 'Chính sách thanh toán (placeholder lỗi)',
        bodyMarkdown: '> Bản nháp\n\nTrường sai: {{company.unknown_token}}',
      },
    );
    expect(badDraft.status).toBe(201);

    const badPub = await requestJson(
      'POST',
      `/admin/legal/payment/vi/versions/${badDraft.body.version}/publish`,
      adminCookie,
      { reason: 'attempt bad placeholder publish' },
    );
    expect(badPub.status).toBe(422);

    // Toggle lawyer reviewed on complaints v1 (admin-only, audited)
    const revRes = await requestJson<AdminLegalDocVersionDto>(
      'POST',
      '/admin/legal/complaints/vi/versions/1/lawyer-review',
      adminCookie,
      { isLawyerReviewed: true, reason: 'lawyer signed off complaints v1' },
    );
    expect(revRes.status).toBe(200);
    expect(revRes.body.isLawyerReviewed).toBe(true);

    const detailRes = await requestJson<AdminLegalDetailResponse>(
      'GET',
      '/admin/legal/complaints/vi',
      adminCookie,
    );
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.versions[0]?.isLawyerReviewed).toBe(true);
  });

  it('AC4 & Mutations (b),(c): enforces sign-up & booking consent, 409 legal_version_changed, SHA-256 IP/UA hashing, and admin booking display', async () => {
    // 1) Sign-up WITHOUT consent -> 422
    const noConsentSignUp = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:3000',
        'X-Forwarded-For': '10.44.0.99',
      },
      body: JSON.stringify({
        email: 'no-consent@example.test',
        password: 'Password123!',
        name: 'No Consent User',
      }),
    });
    expect(noConsentSignUp.status).toBe(422);

    // 2) Valid sign-up recorded hashed IP/UA (never raw IP "10.44.0.3") for customerUserId
    const userConsents = await db
      .select()
      .from(legalConsents)
      .where(sql`subject_type = 'user' AND subject_id = ${customerUserId}`);
    expect(userConsents.map((c) => c.docType).sort()).toEqual(['privacy', 'terms']);
    for (const c of userConsents) {
      expect(c.docVersion).toBe(1);
      expect(c.ipHash).toMatch(/^[0-9a-f]{64}$/);
      expect(c.ipHash).not.toContain('10.44.0.3');
      expect(c.userAgentHash).toMatch(/^[0-9a-f]{64}$/);
      expect(c.userAgentHash).not.toContain('CustomBrowser');
    }

    // Create tour + departure + quote for booking consent checks
    const sup = await requestJson<SupplierRecord>('POST', '/admin/suppliers', adminCookie, {
      name: 'R4 Consent Supplier (Demo)',
      countryAlpha2: 'VN',
    });
    const prod = await requestJson<AdminCatalogProductDto>(
      'POST',
      '/admin/products',
      operatorCookie,
      {
        supplierId: sup.body.id,
        kind: 'tour',
        countryAlpha2: 'VN',
        region: 'Phú Quốc',
        location: { lat: 10.21, lng: 103.96 },
        timeZone: 'Asia/Ho_Chi_Minh',
      },
    );
    await requestJson('PUT', `/admin/products/${prod.body.id}/translations/vi`, operatorCookie, {
      title: 'Tour R4 Consent Test',
      slug: 'tour-r4-consent-test',
      summary: 'Tóm tắt R4',
      description: 'Mô tả R4',
    });
    await requestJson('PUT', `/admin/products/${prod.body.id}/translations/en`, operatorCookie, {
      title: 'R4 Consent Test Tour',
      slug: 'en-tour-r4-consent-test',
      summary: 'R4 Summary',
      description: 'R4 Description',
    });
    const pubRes = await requestJson(
      'POST',
      `/admin/products/${prod.body.id}/publish`,
      operatorCookie,
      {
        reason: 'publish for R4 consent test',
      },
    );
    expect(pubRes.status).toBe(200);
    await requestJson(
      'POST',
      `/admin/pricing/products/${prod.body.id}/price-lists`,
      operatorCookie,
      {
        currency: 'VND',
        validFrom: todayInTimeZone('Asia/Ho_Chi_Minh'),
        items: [{ paxType: 'adult', amountMinor: '500000', minAge: 10, occupiesSeat: true }],
      },
    );
    await requestJson(
      'POST',
      `/admin/pricing/products/${prod.body.id}/cancellation-policies`,
      operatorCookie,
      {
        rules: [
          { hoursBeforeStart: 24, refundPercent: 100 },
          { hoursBeforeStart: 0, refundPercent: 0 },
        ],
      },
    );
    const depDate = addDays(todayInTimeZone('Asia/Ho_Chi_Minh'), 3);
    const depRes = await requestJson<GenerateDeparturesResult>(
      'POST',
      `/admin/inventory/products/${prod.body.id}/departures/generate`,
      operatorCookie,
      {
        fromDate: depDate,
        toDate: depDate,
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        localTimes: ['09:00'],
        capacity: 10,
        bookingCutoffMinutes: 60,
      },
    );
    const departureId = depRes.body.createdIds[0]!;
    const quoteRes = await requestJson<PublicQuoteResponse>(
      'GET',
      `/catalog/products/${prod.body.id}/quote?departureId=${departureId}&adult=1&child=0&infant=0&locale=vi`,
    );
    expect(quoteRes.status).toBe(200);

    // 3) Booking WITHOUT acceptedDocs -> 422 (kills Mutation b!)
    const noDocsHold = await requestJson(
      'POST',
      '/bookings',
      customerCookie,
      {
        departureId,
        pax: { adult: 1, child: 0, infant: 0 },
        contact: {
          name: 'R4 Guest',
          email: 'r4@example.test',
          phone: '+84901234567',
          locale: 'vi',
        },
        expectedSnapshotHash: quoteRes.body.snapshotHash,
      },
      { 'X-Forwarded-For': '198.51.100.77', 'User-Agent': 'BookingAgent/3.0' },
    );
    expect(noDocsHold.status).toBe(422);

    // 4) Publish immediate v2 of Terms -> old acceptedDocs returns 409 legal_version_changed with currentVersions
    const termsDraft = await requestJson<AdminLegalDocVersionDto>(
      'POST',
      '/admin/legal/terms/vi/drafts',
      adminCookie,
      {
        title: 'Điều khoản sử dụng v2',
        bodyMarkdown:
          '> Bản nháp — chờ luật sư xem xét\n\n## Cập nhật Điều khoản v2\n- {{company.legal_name}}',
      },
    );
    expect(termsDraft.status).toBe(201);
    const termsPub = await requestJson<AdminLegalDocVersionDto>(
      'POST',
      `/admin/legal/terms/vi/versions/${termsDraft.body.version}/publish`,
      adminCookie,
      { reason: 'publish terms v2 immediately' },
    );
    expect(termsPub.status).toBe(200);

    const staleHold = await requestJson<{
      code?: string;
      currentVersions?: Record<string, number>;
    }>('POST', '/bookings', customerCookie, {
      departureId,
      pax: { adult: 1, child: 0, infant: 0 },
      contact: { name: 'R4 Guest', email: 'r4@example.test', phone: '+84901234567', locale: 'vi' },
      expectedSnapshotHash: quoteRes.body.snapshotHash,
      acceptedDocs: { terms: 1, privacy: 1, cancellation_refund: 1 },
    });
    expect(staleHold.status).toBe(409);
    expect(staleHold.body.code).toBe('legal_version_changed');
    expect(staleHold.body.currentVersions).toEqual({
      terms: 2,
      privacy: 1,
      cancellation_refund: 1,
    });

    // 5) Retry with current versions -> 201 + 4 recorded booking consents with hashed IP/UA + visible on AdminBookingDetailDto
    const validHold = await requestJson<HoldBookingResponseDto>(
      'POST',
      '/bookings',
      customerCookie,
      {
        departureId,
        pax: { adult: 1, child: 0, infant: 0 },
        contact: {
          name: 'R4 Guest',
          email: 'r4@example.test',
          phone: '+84901234567',
          locale: 'vi',
        },
        expectedSnapshotHash: quoteRes.body.snapshotHash,
        acceptedDocs: { terms: 2, privacy: 1, cancellation_refund: 1 },
      },
      { 'X-Forwarded-For': '198.51.100.77', 'User-Agent': 'BookingAgent/3.0' },
    );
    expect(validHold.status).toBe(201);

    const bookingConsents = await db
      .select()
      .from(legalConsents)
      .where(sql`subject_type = 'booking' AND subject_id = ${validHold.body.id}`);
    expect(bookingConsents).toHaveLength(4);
    expect(bookingConsents.map((c) => [c.docType, c.docVersion]).sort()).toEqual([
      ['cancellation_refund', 1],
      ['privacy', 1],
      ['terms', 2],
      ['tour_cancellation_policy', 1],
    ]);
    for (const row of bookingConsents) {
      expect(row.ipHash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.ipHash).not.toContain('198.51.100.77');
      expect(row.userAgentHash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.userAgentHash).not.toContain('BookingAgent');
    }

    const adminDetail = await requestJson<AdminBookingDetailDto>(
      'GET',
      `/admin/bookings/${validHold.body.reference}`,
      adminCookie,
    );
    expect(adminDetail.status).toBe(200);
    expect(adminDetail.body.legalConsents?.map((c) => [c.docType, c.docVersion]).sort()).toEqual([
      ['cancellation_refund', 1],
      ['privacy', 1],
      ['terms', 2],
      ['tour_cancellation_policy', 1],
    ]);

    const auditRows = await db.select().from(opsAdminAudit);
    const actions = new Set(auditRows.map((a) => a.action));
    expect(actions.has('legal_draft_create')).toBe(true);
    expect(actions.has('legal_document_publish')).toBe(true);
    expect(actions.has('legal_lawyer_review_update')).toBe(true);
  });
});
