import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type DatabaseClient, grantRoleByEmail, seedReferenceData } from '@internationalota/db';
import type { AdminAuditAction } from '@internationalota/shared';
import { addDays, todayInTimeZone } from '@internationalota/time';
import { type INestApplication, Logger, ServiceUnavailableException } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDatabase, type TestDbInstance } from '../../../test/test-db.js';
import { AppModule } from '../../app.module.js';
import { configureApp } from '../../app.setup.js';
import { I18nModule } from '../../common/i18n/i18n.module.js';
import { DatabaseModule, DRIZZLE_DB } from '../../database/database.module.js';
import { IdempotencyModule } from '../idempotency/index.js';
import { IdentityModule } from '../identity/index.js';
import {
  type GenerateDeparturesResult,
  InventoryModule,
  InventoryService,
  type PreviewDeparturesResult,
} from '../inventory/index.js';
import type { AdminAuditListResponse } from '../ops/index.js';
import { PricingModule, PricingService } from '../pricing/index.js';
import { type SupplierRecord, SupplyModule, SupplyService } from '../supply/index.js';
import { CatalogModule } from './catalog.module.js';
import { CatalogService } from './catalog.service.js';
import { imageHeadProbeRuntime, isBlockedIpAddress, probeImageHead } from './image-head-probe.js';
import type {
  AdminCatalogProductDto,
  AdminProductListResponse,
  AdminReferenceDataDto,
  SetProductImagesResult,
  SlugifyResponseDto,
} from './catalog.types.js';

const TEST_AUTH_SECRET = 'r3-admin-catalog-ops-test-secret-at-least-32-chars';

function extractCookieHeader(res: Response): string {
  const setCookies = res.headers.getSetCookie();
  return setCookies.map((c) => c.split(';')[0]).join('; ');
}

const R3_AUDIT_ACTIONS: readonly AdminAuditAction[] = [
  'supplier_create',
  'supplier_update',
  'supplier_suspend',
  'supplier_reactivate',
  'product_create',
  'product_update',
  'product_translation_upsert',
  'product_images_replace',
  'product_publish',
  'product_archive',
  'price_list_create',
  'policy_create',
  'departures_generate',
  'departure_update',
];

describe('Admin Catalog & Operations API Hardening (TASK-R-3 AC1-AC4)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let db: DatabaseClient;
  let testDb: TestDbInstance;

  let adminCookie: string;
  let adminUserId: string;
  let operatorCookie: string;
  let operatorUserId: string;
  let customerCookie: string;

  let previousDatabaseUrl: string | undefined;
  let previousAuthSecret: string | undefined;
  let previousTrustedOrigins: string | undefined;
  let previousTrustedProxyCidrs: string | undefined;
  let previousBossDisabled: string | undefined;
  let previousAppEnv: string | undefined;

  let idemSeq = 0;
  const nextIdemKey = () => `r3-admin-key-${++idemSeq}`;

  async function signUpAndSignIn(
    email: string,
    name: string,
    forwardedIp: string,
    role?: 'admin' | 'operator',
  ): Promise<{ cookie: string; userId: string }> {
    const password = 'Password123!';
    const signUp = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:3000',
        'X-Forwarded-For': forwardedIp,
      },
      body: JSON.stringify({ email, password, name, acceptedDocs: { terms: 1, privacy: 1 } }),
    });
    expect(signUp.status).toBe(200);

    if (role) {
      await grantRoleByEmail(db, email, role);
    }

    const signIn = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:3000',
        'X-Forwarded-For': forwardedIp,
      },
      body: JSON.stringify({ email, password }),
    });
    expect(signIn.status).toBe(200);
    const cookie = extractCookieHeader(signIn);
    const body = (await signIn.json()) as { user?: { id: string } };
    return { cookie, userId: body.user!.id };
  }

  async function requestJson<T>(
    method: string,
    path: string,
    cookie?: string,
    body?: unknown,
  ): Promise<{ status: number; body: T }> {
    const headers: Record<string, string> = {};
    if (cookie) {
      headers['Cookie'] = cookie;
    }
    if (method !== 'GET') {
      headers['Content-Type'] = 'application/json';
      headers['Idempotency-Key'] = nextIdemKey();
    }
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    const parsed = text.length > 0 ? (JSON.parse(text) as T) : ({} as T);
    return { status: res.status, body: parsed };
  }

  beforeAll(async () => {
    previousDatabaseUrl = process.env['DATABASE_URL'];
    previousAuthSecret = process.env['BETTER_AUTH_SECRET'];
    previousTrustedOrigins = process.env['AUTH_TRUSTED_ORIGINS'];
    previousTrustedProxyCidrs = process.env['TRUSTED_PROXY_CIDRS'];
    previousBossDisabled = process.env['PG_BOSS_DISABLED'];
    previousAppEnv = process.env['APP_ENV'];

    testDb = await createTestDatabase();
    await seedReferenceData(testDb.db);

    process.env['DATABASE_URL'] = testDb.testUrl;
    process.env['BETTER_AUTH_SECRET'] = TEST_AUTH_SECRET;
    process.env['AUTH_TRUSTED_ORIGINS'] = 'http://localhost:3000,http://127.0.0.1';
    process.env['TRUSTED_PROXY_CIDRS'] = '127.0.0.1/32,::1/128';
    process.env['PG_BOSS_DISABLED'] = 'true';
    process.env['APP_ENV'] = 'test';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication({ bodyParser: false });
    configureApp(app);
    await app.init();
    await app.listen(0);
    baseUrl = await app.getUrl();
    db = moduleFixture.get<DatabaseClient>(DRIZZLE_DB);

    const adminAuth = await signUpAndSignIn(
      'r3-admin@example.test',
      'R3 Admin',
      '10.30.0.1',
      'admin',
    );
    adminCookie = adminAuth.cookie;
    adminUserId = adminAuth.userId;

    const opAuth = await signUpAndSignIn(
      'r3-operator@example.test',
      'R3 Operator',
      '10.30.0.2',
      'operator',
    );
    operatorCookie = opAuth.cookie;
    operatorUserId = opAuth.userId;

    const custAuth = await signUpAndSignIn('r3-customer@example.test', 'R3 Customer', '10.30.0.3');
    customerCookie = custAuth.cookie;
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    if (previousDatabaseUrl === undefined) delete process.env['DATABASE_URL'];
    else process.env['DATABASE_URL'] = previousDatabaseUrl;
    if (previousAuthSecret === undefined) delete process.env['BETTER_AUTH_SECRET'];
    else process.env['BETTER_AUTH_SECRET'] = previousAuthSecret;
    if (previousTrustedOrigins === undefined) delete process.env['AUTH_TRUSTED_ORIGINS'];
    else process.env['AUTH_TRUSTED_ORIGINS'] = previousTrustedOrigins;
    if (previousTrustedProxyCidrs === undefined) delete process.env['TRUSTED_PROXY_CIDRS'];
    else process.env['TRUSTED_PROXY_CIDRS'] = previousTrustedProxyCidrs;
    if (previousBossDisabled === undefined) delete process.env['PG_BOSS_DISABLED'];
    else process.env['PG_BOSS_DISABLED'] = previousBossDisabled;
    if (previousAppEnv === undefined) delete process.env['APP_ENV'];
    else process.env['APP_ENV'] = previousAppEnv;
    await testDb?.teardown();
  });

  it('AC1: fail-closed ADMIN_AUDIT_PORT rejects with 503 and rolls back all writes across Supply, Catalog, Pricing, and Inventory', async () => {
    const supRes = await requestJson<SupplierRecord>('POST', '/admin/suppliers', adminCookie, {
      name: 'Audit Seed Supplier (Demo)',
      countryAlpha2: 'VN',
      reason: 'seed for fail-closed test',
    });
    expect(supRes.status).toBe(201);

    const prodRes = await requestJson<AdminCatalogProductDto>(
      'POST',
      '/admin/products',
      adminCookie,
      {
        supplierId: supRes.body.id,
        kind: 'tour',
        countryAlpha2: 'VN',
        region: 'Phú Quốc',
        location: { lat: 10.2, lng: 103.9 },
        timeZone: 'Asia/Ho_Chi_Minh',
      },
    );
    expect(prodRes.status).toBe(201);

    const todayVn = todayInTimeZone('Asia/Ho_Chi_Minh');
    const depDate = addDays(todayVn, 5);
    const genSeedRes = await requestJson<GenerateDeparturesResult>(
      'POST',
      `/admin/inventory/products/${prodRes.body.id}/departures/generate`,
      adminCookie,
      {
        fromDate: depDate,
        toDate: depDate,
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        localTimes: ['09:00'],
        capacity: 15,
      },
    );
    expect(genSeedRes.status).toBe(200);
    const depId = genSeedRes.body.createdIds[0]!;

    const countAuditRes = await testDb.pool.query<{ cnt: number }>(
      'SELECT COUNT(*)::int AS cnt FROM ops.admin_audit',
    );
    const baselineAuditCount = countAuditRes.rows[0]!.cnt;

    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    // Boot isolated modules WITHOUT OpsModule so ADMIN_AUDIT_PORT is unbound
    const isolatedModule = await Test.createTestingModule({
      imports: [
        DatabaseModule,
        I18nModule,
        IdempotencyModule,
        IdentityModule,
        SupplyModule,
        CatalogModule,
        InventoryModule,
        PricingModule,
      ],
    }).compile();

    try {
      await isolatedModule.init();
      const isolatedSupply = isolatedModule.get(SupplyService);
      const isolatedCatalog = isolatedModule.get(CatalogService);
      const isolatedInventory = isolatedModule.get(InventoryService);
      const isolatedPricing = isolatedModule.get(PricingService);

      const failCases: Array<{ label: string; run: () => Promise<unknown> }> = [
        {
          label: 'supplier_create',
          run: () =>
            isolatedSupply.createSupplier(
              { name: 'Should Rollback', countryAlpha2: 'VN' },
              adminUserId,
            ),
        },
        {
          label: 'supplier_update',
          run: () =>
            isolatedSupply.updateSupplier(supRes.body.id, { name: 'Mutated Name' }, adminUserId),
        },
        {
          label: 'supplier_suspend',
          run: () =>
            isolatedSupply.setSupplierStatus(supRes.body.id, 'suspended', adminUserId, 'test'),
        },
        {
          label: 'product_create',
          run: () =>
            isolatedCatalog.createProduct(
              {
                supplierId: supRes.body.id,
                kind: 'tour',
                countryAlpha2: 'VN',
                region: 'Should Rollback Region',
              },
              adminUserId,
            ),
        },
        {
          label: 'product_update',
          run: () =>
            isolatedCatalog.updateProduct(
              prodRes.body.id,
              { region: 'Mutated Region' },
              adminUserId,
            ),
        },
        {
          label: 'product_translation_upsert',
          run: () =>
            isolatedCatalog.upsertTranslation(
              prodRes.body.id,
              'vi',
              {
                title: 'Should Rollback',
                slug: 'should-rollback-slug',
                summary: 'sum',
                description: 'desc',
              },
              adminUserId,
            ),
        },
        {
          label: 'product_images_replace',
          run: () =>
            isolatedCatalog.setProductImages(
              prodRes.body.id,
              [{ url: 'https://cdn.example.test/ok.jpg', alt: { vi: 'ok', en: 'ok' } }],
              adminUserId,
            ),
        },
        {
          label: 'product_publish',
          run: () => isolatedCatalog.publishProduct(prodRes.body.id, adminUserId),
        },
        {
          label: 'product_archive',
          run: () => isolatedCatalog.archiveProduct(prodRes.body.id, adminUserId),
        },
        {
          label: 'price_list_create',
          run: () =>
            isolatedPricing.createPriceList(
              prodRes.body.id,
              {
                currency: 'VND',
                validFrom: depDate,
                items: [
                  {
                    paxType: 'adult',
                    amountMinor: '500000',
                    minAge: 12,
                    maxAge: null,
                    occupiesSeat: true,
                  },
                ],
              },
              adminUserId,
            ),
        },
        {
          label: 'policy_create',
          run: () =>
            isolatedPricing.createCancellationPolicy(
              prodRes.body.id,
              { rules: [{ hoursBeforeStart: 0, refundPercent: 0 }] },
              adminUserId,
            ),
        },
        {
          label: 'departures_generate',
          run: () =>
            isolatedInventory.generateDepartures(
              prodRes.body.id,
              {
                fromDate: addDays(todayVn, 10),
                toDate: addDays(todayVn, 10),
                weekdays: [1, 2, 3, 4, 5, 6, 7],
                localTimes: ['10:00'],
                capacity: 10,
              },
              adminUserId,
            ),
        },
        {
          label: 'departure_update',
          run: () => isolatedInventory.updateDeparture(depId, { capacity: 99 }, adminUserId),
        },
      ];

      for (const fc of failCases) {
        await expect(fc.run(), `expected 503 for ${fc.label}`).rejects.toThrow(
          ServiceUnavailableException,
        );
      }

      const checkSup = await testDb.pool.query<{ name: string; status: string }>(
        'SELECT name, status FROM supply.suppliers WHERE id = $1',
        [supRes.body.id],
      );
      expect(checkSup.rows[0]).toEqual({ name: 'Audit Seed Supplier (Demo)', status: 'active' });

      const checkProd = await testDb.pool.query<{ region: string; status: string }>(
        'SELECT region, status FROM catalog.products WHERE id = $1',
        [prodRes.body.id],
      );
      expect(checkProd.rows[0]).toEqual({ region: 'Phú Quốc', status: 'draft' });

      const checkDep = await testDb.pool.query<{ capacity: number }>(
        'SELECT capacity FROM inventory.departures WHERE id = $1',
        [depId],
      );
      expect(checkDep.rows[0]?.capacity).toBe(15);

      const afterAuditRes = await testDb.pool.query<{ cnt: number }>(
        'SELECT COUNT(*)::int AS cnt FROM ops.admin_audit',
      );
      expect(afterAuditRes.rows[0]!.cnt).toBe(baselineAuditCount);
    } finally {
      warnSpy.mockRestore();
      errorSpy.mockRestore();
      await isolatedModule.close();
    }
  });

  it('AC1 & AC2: records all 14 admin audit actions transactionally, enforces admin-only supplier lifecycle vs operator tour management, and serves GET /admin/audit', async () => {
    expect((await requestJson('GET', '/admin/suppliers')).status).toBe(401);
    expect((await requestJson('GET', '/admin/slugify?text=abc&locale=vi')).status).toBe(401);
    expect((await requestJson('GET', '/admin/reference')).status).toBe(401);
    expect((await requestJson('GET', '/admin/audit')).status).toBe(401);

    expect((await requestJson('GET', '/admin/suppliers', customerCookie)).status).toBe(403);
    expect(
      (
        await requestJson('POST', '/admin/suppliers', customerCookie, {
          name: 'Cust Denied',
          countryAlpha2: 'VN',
        })
      ).status,
    ).toBe(403);
    expect((await requestJson('GET', '/admin/audit', customerCookie)).status).toBe(403);

    const supCreateRes = await requestJson<SupplierRecord>(
      'POST',
      '/admin/suppliers',
      adminCookie,
      {
        name: 'Hòn Móng Tay Tours (Demo)',
        legalName: 'Hòn Móng Tay Co Ltd',
        countryAlpha2: 'VN',
        contactEmail: 'ops@mongtay.demo',
        reason: 'create supplier action test',
      },
    );
    expect(supCreateRes.status).toBe(201);
    const supplierId = supCreateRes.body.id;

    expect(
      (
        await requestJson('POST', '/admin/suppliers', operatorCookie, {
          name: 'Op Denied',
          countryAlpha2: 'VN',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await requestJson('POST', `/admin/suppliers/${supplierId}/suspend`, operatorCookie, {
          reason: 'op denied',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await requestJson('POST', `/admin/suppliers/${supplierId}/reactivate`, operatorCookie, {
          reason: 'op denied',
        })
      ).status,
    ).toBe(403);

    const opListSup = await requestJson<{ items: SupplierRecord[] }>(
      'GET',
      `/admin/suppliers?q=${encodeURIComponent('Móng Tay')}`,
      operatorCookie,
    );
    expect(opListSup.status).toBe(200);
    expect(opListSup.body.items.some((s) => s.id === supplierId)).toBe(true);

    const opPatchSup = await requestJson<SupplierRecord>(
      'PATCH',
      `/admin/suppliers/${supplierId}`,
      operatorCookie,
      { contactPhone: '+84909998877', reason: 'operator contact update' },
    );
    expect(opPatchSup.status).toBe(200);
    expect(opPatchSup.body.contactPhone).toBe('+84909998877');

    const suspendRes = await requestJson<SupplierRecord>(
      'POST',
      `/admin/suppliers/${supplierId}/suspend`,
      adminCookie,
      { reason: 'compliance check' },
    );
    expect(suspendRes.status).toBe(200);
    expect(suspendRes.body.status).toBe('suspended');

    const reactivateRes = await requestJson<SupplierRecord>(
      'POST',
      `/admin/suppliers/${supplierId}/reactivate`,
      adminCookie,
      { reason: 'compliance cleared' },
    );
    expect(reactivateRes.status).toBe(200);
    expect(reactivateRes.body.status).toBe('active');

    const createProdRes = await requestJson<AdminCatalogProductDto>(
      'POST',
      '/admin/products',
      operatorCookie,
      {
        supplierId,
        kind: 'tour',
        countryAlpha2: 'VN',
        region: 'An Thới, Phú Quốc',
        location: { lat: 9.914, lng: 104.017 },
        timeZone: 'Asia/Ho_Chi_Minh',
        durationMinutes: 480,
        reason: 'new demo tour',
      },
    );
    expect(createProdRes.status).toBe(201);
    const productId = createProdRes.body.id;

    const patchProdRes = await requestJson<AdminCatalogProductDto>(
      'PATCH',
      `/admin/products/${productId}`,
      operatorCookie,
      { meetingPointNote: 'Cảng An Thới, quầy số 2', reason: 'add meeting point' },
    );
    expect(patchProdRes.status).toBe(200);

    const trViRes = await requestJson(
      'PUT',
      `/admin/products/${productId}/translations/vi`,
      operatorCookie,
      {
        title: 'Lặn ngắm san hô Bãi Sao',
        slug: 'lan-ngam-san-ho-bai-sao-r3-spec',
        summary: 'Tour nửa ngày khám phá san hô.',
        description: 'Khởi hành từ cảng An Thới với hướng dẫn viên bản địa.',
        highlights: ['Ống thở miễn phí', 'Ăn trưa trên tàu'],
        inclusions: ['Vé tàu', 'Hướng dẫn viên'],
        exclusions: ['Chi phí cá nhân'],
        reason: 'vi content',
      },
    );
    expect(trViRes.status).toBe(200);

    const trEnRes = await requestJson(
      'PUT',
      `/admin/products/${productId}/translations/en`,
      operatorCookie,
      {
        title: 'Bai Sao Coral Snorkeling',
        slug: 'bai-sao-coral-snorkeling-r3-spec',
        summary: 'Half-day coral snorkeling tour.',
        description: 'Departs from An Thoi harbor with local guides.',
        highlights: ['Snorkel gear', 'Lunch onboard'],
        inclusions: ['Boat ticket', 'Guide'],
        exclusions: ['Personal expenses'],
        reason: 'en content',
      },
    );
    expect(trEnRes.status).toBe(200);

    const imgRes = await withMockedHttpsImageProbeServer(
      {
        '/tour-cover.jpg': {
          status: 200,
          contentType: 'image/jpeg',
          contentLength: '142000',
        },
      },
      async () =>
        requestJson<SetProductImagesResult>(
          'PUT',
          `/admin/products/${productId}/images`,
          operatorCookie,
          {
            images: [
              {
                url: 'https://cdn.example.test/tour-cover.jpg',
                alt: { vi: 'Ảnh Bãi Sao', en: 'Bai Sao photo' },
              },
            ],
            reason: 'add cover image',
          },
        ),
    );
    expect(imgRes.status).toBe(200);
    expect(imgRes.body.warnings).toEqual([]);

    const todayVn = todayInTimeZone('Asia/Ho_Chi_Minh');
    const depFrom = addDays(todayVn, 2);
    const depTo = addDays(todayVn, 4);

    const priceRes = await requestJson(
      'POST',
      `/admin/pricing/products/${productId}/price-lists`,
      operatorCookie,
      {
        currency: 'VND',
        validFrom: todayVn,
        items: [
          { paxType: 'adult', amountMinor: '890000', minAge: 10, maxAge: null, occupiesSeat: true },
          { paxType: 'child', amountMinor: '590000', minAge: 5, maxAge: 9, occupiesSeat: true },
          { paxType: 'infant', amountMinor: '0', minAge: 0, maxAge: 4, occupiesSeat: false },
        ],
        reason: 'initial price list',
      },
    );
    expect(priceRes.status).toBe(201);

    const policyRes = await requestJson(
      'POST',
      `/admin/pricing/products/${productId}/cancellation-policies`,
      operatorCookie,
      {
        rules: [
          { hoursBeforeStart: 48, refundPercent: 100 },
          { hoursBeforeStart: 24, refundPercent: 50 },
          { hoursBeforeStart: 0, refundPercent: 0 },
        ],
        weatherClause: 'Full refund if coast guard cancels sailings due to weather.',
        reason: 'standard policy',
      },
    );
    expect(policyRes.status).toBe(201);

    const genRes = await requestJson<GenerateDeparturesResult>(
      'POST',
      `/admin/inventory/products/${productId}/departures/generate`,
      operatorCookie,
      {
        fromDate: depFrom,
        toDate: depTo,
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        localTimes: ['08:00'],
        capacity: 20,
        reason: 'initial schedule',
      },
    );
    expect(genRes.status).toBe(200);
    expect(genRes.body.createdCount).toBe(3);

    const patchDepRes = await requestJson(
      'PATCH',
      `/admin/inventory/departures/${genRes.body.createdIds[0]}`,
      operatorCookie,
      { capacity: 25, reason: 'bigger boat assigned' },
    );
    expect(patchDepRes.status).toBe(200);

    const publishRes = await requestJson<AdminCatalogProductDto>(
      'POST',
      `/admin/products/${productId}/publish`,
      operatorCookie,
      { reason: 'ready for sale' },
    );
    expect(publishRes.status).toBe(200);
    expect(publishRes.body.status).toBe('published');

    const adminListRes = await requestJson<AdminProductListResponse>(
      'GET',
      `/admin/products?q=${encodeURIComponent('Bãi Sao')}`,
      operatorCookie,
    );
    expect(adminListRes.status).toBe(200);
    const listed = adminListRes.body.items.find((p) => p.id === productId);
    expect(listed?.titleVi).toBe('Lặn ngắm san hô Bãi Sao');
    expect(listed?.supplierName).toBe('Hòn Móng Tay Tours (Demo)');
    expect(listed?.nextDepartureAt).not.toBeNull();
    expect(listed?.fromPrice?.amountMinor).toBe('890000');

    const archiveRes = await requestJson<AdminCatalogProductDto>(
      'POST',
      `/admin/products/${productId}/archive`,
      operatorCookie,
      { reason: 'seasonal pause' },
    );
    expect(archiveRes.status).toBe(200);
    expect(archiveRes.body.status).toBe('archived');

    const auditRes = await requestJson<AdminAuditListResponse>(
      'GET',
      '/admin/audit?limit=100',
      adminCookie,
    );
    expect(auditRes.status).toBe(200);
    const loggedActions = new Map(auditRes.body.items.map((a) => [a.action, a]));
    for (const action of R3_AUDIT_ACTIONS) {
      expect(loggedActions.has(action), `missing ops.admin_audit row for ${action}`).toBe(true);
    }
    expect(loggedActions.get('supplier_create')?.actorUserId).toBe(adminUserId);
    expect(loggedActions.get('product_publish')?.actorUserId).toBe(operatorUserId);
    expect(loggedActions.get('departure_update')?.reason).toBe('bigger boat assigned');
  });

  it('AC3: L5 rejects past fromDate and >24 localTimes with 422, and POST /departures/preview matches /generate without writing', async () => {
    const sup = await requestJson<SupplierRecord>('POST', '/admin/suppliers', adminCookie, {
      name: 'Preview L5 Supplier (Demo)',
      countryAlpha2: 'VN',
    });
    const prod = await requestJson<AdminCatalogProductDto>('POST', '/admin/products', adminCookie, {
      supplierId: sup.body.id,
      kind: 'tour',
      countryAlpha2: 'VN',
      region: 'Phú Quốc',
      timeZone: 'Asia/Ho_Chi_Minh',
    });
    const productId = prod.body.id;

    const todayVn = todayInTimeZone('Asia/Ho_Chi_Minh');
    const yesterdayVn = addDays(todayVn, -1);
    const tomorrowVn = addDays(todayVn, 1);

    const pastGen = await requestJson<Record<string, unknown>>(
      'POST',
      `/admin/inventory/products/${productId}/departures/generate`,
      operatorCookie,
      {
        fromDate: yesterdayVn,
        toDate: tomorrowVn,
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        localTimes: ['08:00'],
        capacity: 10,
      },
    );
    expect(pastGen.status).toBe(422);
    expect(pastGen.body['i18nKey']).toBe('inventory.departures.pastFromDate');

    const pastPreview = await requestJson<Record<string, unknown>>(
      'POST',
      `/admin/products/${productId}/departures/preview`,
      operatorCookie,
      {
        fromDate: yesterdayVn,
        toDate: tomorrowVn,
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        localTimes: ['08:00'],
      },
    );
    expect(pastPreview.status).toBe(422);
    expect(pastPreview.body['i18nKey']).toBe('inventory.departures.pastFromDate');

    const twentyFiveTimes = Array.from(
      { length: 25 },
      (_, idx) => `${String(Math.floor(idx / 2)).padStart(2, '0')}:${idx % 2 === 0 ? '00' : '30'}`,
    );
    const tooManyGen = await requestJson<Record<string, unknown>>(
      'POST',
      `/admin/inventory/products/${productId}/departures/generate`,
      operatorCookie,
      {
        fromDate: tomorrowVn,
        toDate: tomorrowVn,
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        localTimes: twentyFiveTimes,
        capacity: 10,
      },
    );
    expect(tooManyGen.status).toBe(422);
    expect(tooManyGen.body['i18nKey']).toBe('inventory.departures.tooManyLocalTimes');

    const windowEnd14 = addDays(tomorrowVn, 13);
    const preview1 = await requestJson<PreviewDeparturesResult>(
      'POST',
      `/admin/products/${productId}/departures/preview`,
      operatorCookie,
      {
        fromDate: tomorrowVn,
        toDate: windowEnd14,
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        localTimes: ['08:00'],
      },
    );
    expect(preview1.status).toBe(200);
    expect(preview1.body.toCreate).toBe(14);
    expect(preview1.body.toSkip).toBe(0);
    expect(preview1.body.sample).toHaveLength(10);
    expect(preview1.body.sample.every((s) => s.alreadyExists === false)).toBe(true);

    const depCountAfterPreview = await testDb.pool.query<{ cnt: number }>(
      'SELECT COUNT(*)::int AS cnt FROM inventory.departures WHERE product_id = $1',
      [productId],
    );
    expect(depCountAfterPreview.rows[0]!.cnt).toBe(0);

    const gen1 = await requestJson<GenerateDeparturesResult>(
      'POST',
      `/admin/inventory/products/${productId}/departures/generate`,
      operatorCookie,
      {
        fromDate: tomorrowVn,
        toDate: windowEnd14,
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        localTimes: ['08:00'],
        capacity: 12,
      },
    );
    expect(gen1.status).toBe(200);
    expect(gen1.body.createdCount).toBe(14);
    expect(gen1.body.skippedCount).toBe(0);

    const windowEnd20 = addDays(tomorrowVn, 19);
    const preview2 = await requestJson<PreviewDeparturesResult>(
      'POST',
      `/admin/inventory/products/${productId}/departures/preview`,
      operatorCookie,
      {
        fromDate: tomorrowVn,
        toDate: windowEnd20,
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        localTimes: ['08:00'],
      },
    );
    expect(preview2.status).toBe(200);
    expect(preview2.body.toCreate).toBe(6);
    expect(preview2.body.toSkip).toBe(14);
    expect(preview2.body.sample).toHaveLength(10);
    expect(preview2.body.sample.every((s) => s.alreadyExists === true)).toBe(true);
  });

  it('AC4: GET /admin/slugify, GET /admin/reference, image HEAD warnings, and fractional VND rejection', async () => {
    const sup = await requestJson<SupplierRecord>('POST', '/admin/suppliers', adminCookie, {
      name: 'AC4 Catalog Utils (Demo)',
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
      },
    );

    const refRes = await requestJson<AdminReferenceDataDto>(
      'GET',
      '/admin/reference',
      operatorCookie,
    );
    expect(refRes.status).toBe(200);
    expect(refRes.body.countries.some((c) => c.alpha2 === 'VN')).toBe(true);
    expect(refRes.body.timeZones.some((tz) => tz.name === 'Asia/Ho_Chi_Minh')).toBe(true);
    expect(refRes.body.currencies.some((c) => c.code === 'VND' && c.minorUnits === 0)).toBe(true);

    const rawTitle = 'Lặn ngắm san hô Hòn Móng Tay (Demo)';
    const slugRes1 = await requestJson<SlugifyResponseDto>(
      'GET',
      `/admin/slugify?text=${encodeURIComponent(rawTitle)}&locale=vi`,
      operatorCookie,
    );
    expect(slugRes1.status).toBe(200);
    expect(slugRes1.body).toEqual({
      text: rawTitle,
      locale: 'vi',
      slug: 'lan-ngam-san-ho-hon-mong-tay-demo',
      available: true,
    });

    await requestJson('PUT', `/admin/products/${prod.body.id}/translations/vi`, operatorCookie, {
      title: rawTitle,
      slug: slugRes1.body.slug,
      summary: 'Tóm tắt tour.',
      description: 'Mô tả chi tiết.',
    });

    const slugTaken = await requestJson<SlugifyResponseDto>(
      'GET',
      `/admin/slugify?text=${encodeURIComponent(rawTitle)}&locale=vi`,
      operatorCookie,
    );
    expect(slugTaken.body.available).toBe(false);

    const slugSameProd = await requestJson<SlugifyResponseDto>(
      'GET',
      `/admin/slugify?text=${encodeURIComponent(rawTitle)}&locale=vi&excludeProductId=${prod.body.id}`,
      operatorCookie,
    );
    expect(slugSameProd.body.available).toBe(true);

    const nonHttps = await requestJson(
      'PUT',
      `/admin/products/${prod.body.id}/images`,
      operatorCookie,
      {
        images: [{ url: 'http://cdn.example.test/insecure.jpg', alt: { vi: 'bad', en: 'bad' } }],
      },
    );
    expect(nonHttps.status).toBe(400);

    const imgRes = await withMockedHttpsImageProbeServer(
      {
        '/good.jpg': {
          status: 200,
          contentType: 'image/jpeg',
          contentLength: '204800',
        },
        '/missing.jpg': {
          status: 404,
          contentType: 'text/plain',
        },
        '/webpage.html': {
          status: 200,
          contentType: 'text/html; charset=utf-8',
          contentLength: '1024',
        },
        '/huge.png': {
          status: 200,
          contentType: 'image/png',
          contentLength: String(11 * 1024 * 1024),
        },
      },
      async () =>
        requestJson<SetProductImagesResult>(
          'PUT',
          `/admin/products/${prod.body.id}/images`,
          operatorCookie,
          {
            images: [
              { url: 'https://cdn.example.test/good.jpg', alt: { vi: 'Tốt', en: 'Good' } },
              { url: 'https://cdn.example.test/missing.jpg', alt: { vi: 'Thiếu', en: 'Missing' } },
              { url: 'https://cdn.example.test/webpage.html', alt: { vi: 'HTML', en: 'HTML' } },
              { url: 'https://cdn.example.test/huge.png', alt: { vi: 'Lớn', en: 'Large' } },
            ],
          },
        ),
    );
    expect(imgRes.status).toBe(200);
    expect(imgRes.body.images).toHaveLength(4);
    expect(imgRes.body.warnings).toEqual([
      { url: 'https://cdn.example.test/missing.jpg', ok: false, warningCode: 'non_2xx' },
      {
        url: 'https://cdn.example.test/webpage.html',
        ok: false,
        warningCode: 'invalid_content_type',
      },
      { url: 'https://cdn.example.test/huge.png', ok: false, warningCode: 'too_large' },
    ]);
    for (const warning of imgRes.body.warnings) {
      expect(Object.keys(warning).sort()).toEqual(['ok', 'url', 'warningCode']);
    }

    const fractionalRes = await requestJson(
      'POST',
      `/admin/pricing/products/${prod.body.id}/price-lists`,
      operatorCookie,
      {
        currency: 'VND',
        validFrom: todayInTimeZone('Asia/Ho_Chi_Minh'),
        items: [
          {
            paxType: 'adult',
            amountMinor: '890000.50',
            minAge: 10,
            maxAge: null,
            occupiesSeat: true,
          },
        ],
      },
    );
    expect(fractionalRes.status).toBe(422);
  });

  it('R1 Security: blocks SSRF targets, non-443 ports, redirects, DNS rebinding, and redacts probe headers/statuses', async () => {
    // 1) Comprehensive IP range checks
    for (const blockedIp of [
      '127.0.0.1',
      '127.10.20.30',
      '10.0.0.5',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.10',
      '169.254.169.254',
      '100.64.0.1',
      '100.127.255.254',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:169.254.169.254',
      'fe80::1',
      'fe80::1%eth0',
      'fc00::1',
      'fd12:3456::1',
      'ff02::1',
    ]) {
      expect(isBlockedIpAddress(blockedIp), `expected ${blockedIp} to be blocked`).toBe(true);
    }
    for (const publicIp of [
      '93.184.216.34',
      '1.1.1.1',
      '172.15.255.255',
      '172.32.0.1',
      '100.63.255.255',
      '100.128.0.1',
      '2606:2800:220:1:248:1893:25c8:1946',
    ]) {
      expect(isBlockedIpAddress(publicIp), `expected ${publicIp} to be allowed`).toBe(false);
    }

    const sup = await requestJson<SupplierRecord>('POST', '/admin/suppliers', adminCookie, {
      name: 'R1 SSRF Supplier (Demo)',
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
      },
    );

    // Trap HTTP server on loopback to guarantee redirects and blocked targets NEVER receive requests
    let trapHits = 0;
    const trapServer = http.createServer((_req, res) => {
      trapHits += 1;
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('internal-secret');
    });
    await new Promise<void>((resolve) => trapServer.listen(0, '127.0.0.1', resolve));
    const trapAddr = trapServer.address() as { port: number };
    const trapUrl = `http://127.0.0.1:${trapAddr.port}/latest/meta-data`;

    try {
      const result = await withMockedHttpsImageProbeServer(
        {
          '/good.jpg': {
            status: 200,
            contentType: 'image/jpeg',
            contentLength: '102400',
          },
          '/redirect.jpg': {
            status: 302,
            contentType: 'text/html',
            location: trapUrl,
          },
          '/redirect-https.jpg': {
            status: 301,
            contentType: 'text/html',
            location: 'https://169.254.169.254/latest/meta-data',
          },
        },
        async (observer) => {
          // URLs resolving to 127.0.0.1 / private / link-local / CGNAT / ULA / non-443 ports -> 0 connections made
          const blockedRes = await requestJson<SetProductImagesResult>(
            'PUT',
            `/admin/products/${prod.body.id}/images`,
            operatorCookie,
            {
              images: [
                { url: 'https://127.0.0.1/loopback.jpg', alt: { vi: '1', en: '1' } },
                { url: 'https://[::1]/loopback6.jpg', alt: { vi: '2', en: '2' } },
                { url: 'https://169.254.169.254/meta.jpg', alt: { vi: '3', en: '3' } },
                { url: 'https://10.0.0.5/lan.jpg', alt: { vi: '4', en: '4' } },
                {
                  url: 'https://rebind-local.example.test/dns-loopback.jpg',
                  alt: { vi: '5', en: '5' },
                },
                {
                  url: 'https://mixed-internal.example.test/dns-mixed.jpg',
                  alt: { vi: '6', en: '6' },
                },
                { url: 'https://cgnat.example.test/cgnat.jpg', alt: { vi: '7', en: '7' } },
                { url: 'https://ula.example.test/ula.jpg', alt: { vi: '8', en: '8' } },
                { url: 'https://v6-linklocal.example.test/fe80.jpg', alt: { vi: '9', en: '9' } },
                { url: 'https://cdn.example.test:8443/alt-port.jpg', alt: { vi: '10', en: '10' } },
              ],
            },
          );
          expect(blockedRes.status).toBe(200);
          expect(blockedRes.body.warnings).toHaveLength(10);
          for (const w of blockedRes.body.warnings) {
            expect(w.warningCode).toBe('blocked_destination');
            expect(w.ok).toBe(false);
            expect(Object.keys(w).sort()).toEqual(['ok', 'url', 'warningCode']);
          }
          expect(observer.outboundRequests).toHaveLength(0);

          // 3xx redirects are never followed; valid public image (via mocked DNS + real HTTPS server) passes;
          // DNS rebinding host resolves once to pinned 93.184.216.34 even if second lookup would return 127.0.0.1
          const mixedRes = await requestJson<SetProductImagesResult>(
            'PUT',
            `/admin/products/${prod.body.id}/images`,
            operatorCookie,
            {
              images: [
                { url: 'https://cdn.example.test/good.jpg', alt: { vi: 'Ok', en: 'Ok' } },
                { url: 'https://cdn.example.test:443/good.jpg', alt: { vi: 'Ok443', en: 'Ok443' } },
                { url: 'https://cdn.example.test/redirect.jpg', alt: { vi: 'R1', en: 'R1' } },
                { url: 'https://cdn.example.test/redirect-https.jpg', alt: { vi: 'R2', en: 'R2' } },
                { url: 'https://rebind-flip.example.test/good.jpg', alt: { vi: 'Pin', en: 'Pin' } },
              ],
            },
          );
          expect(mixedRes.status).toBe(200);
          expect(mixedRes.body.warnings).toEqual([
            {
              url: 'https://cdn.example.test/redirect.jpg',
              ok: false,
              warningCode: 'redirect_not_followed',
            },
            {
              url: 'https://cdn.example.test/redirect-https.jpg',
              ok: false,
              warningCode: 'redirect_not_followed',
            },
          ]);
          expect(observer.dnsLookupCalls['rebind-flip.example.test']).toBe(1);
          expect(
            observer.outboundRequests.every(
              (req) => req.pinnedIp === '93.184.216.34' && req.port === 443,
            ),
          ).toBe(true);
          expect(trapHits).toBe(0);

          // Direct probe check confirms non-blocked public image resolves ok=true
          const directOk = await probeImageHead('https://cdn.example.test/good.jpg');
          expect(directOk.ok).toBe(true);
        },
      );
      void result;
    } finally {
      await new Promise<void>((resolve) => trapServer.close(() => resolve()));
    }
  });
});

interface MockHttpsRouteFixture {
  readonly status: number;
  readonly contentType: string;
  readonly contentLength?: string;
  readonly location?: string;
}

function generateTestCdnCertificate(): { key: string; cert: string } {
  const dir = mkdtempSync(join(tmpdir(), 'r3-ssrf-cert-'));
  try {
    const keyPath = join(dir, 'key.pem');
    const certPath = join(dir, 'cert.pem');
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '1',
        '-subj',
        '/CN=cdn.example.test',
        '-addext',
        'subjectAltName=DNS:cdn.example.test,DNS:rebind-flip.example.test',
      ],
      { stdio: 'ignore' },
    );
    return {
      key: readFileSync(keyPath, 'utf8'),
      cert: readFileSync(certPath, 'utf8'),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withMockedHttpsImageProbeServer<T>(
  routes: Readonly<Record<string, MockHttpsRouteFixture>>,
  fn: (observer: {
    readonly outboundRequests: { hostname: string; pinnedIp: string | null; port: number }[];
    readonly dnsLookupCalls: Record<string, number>;
  }) => Promise<T>,
): Promise<T> {
  const { key, cert } = generateTestCdnCertificate();
  const server = https.createServer({ key, cert }, (req, res) => {
    const path = req.url ?? '/';
    const match = routes[path];
    if (!match) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end();
      return;
    }
    const headers: Record<string, string> = {
      'content-type': match.contentType,
    };
    if (match.contentLength) {
      headers['content-length'] = match.contentLength;
    }
    if (match.location) {
      headers['location'] = match.location;
    }
    res.writeHead(match.status, headers);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const serverAddr = server.address() as { port: number };

  const dnsLookupCalls: Record<string, number> = {};
  const outboundRequests: { hostname: string; pinnedIp: string | null; port: number }[] = [];

  const lookupSpy = vi
    .spyOn(imageHeadProbeRuntime, 'lookupAll')
    .mockImplementation((hostname: string) => {
      dnsLookupCalls[hostname] = (dnsLookupCalls[hostname] ?? 0) + 1;
      switch (hostname) {
        case 'cdn.example.test':
          return Promise.resolve([{ address: '93.184.216.34', family: 4 }]);
        case 'rebind-local.example.test':
          return Promise.resolve([{ address: '127.0.0.1', family: 4 }]);
        case 'mixed-internal.example.test':
          return Promise.resolve([
            { address: '93.184.216.34', family: 4 },
            { address: '10.0.0.5', family: 4 },
          ]);
        case 'cgnat.example.test':
          return Promise.resolve([{ address: '100.64.0.1', family: 4 }]);
        case 'ula.example.test':
          return Promise.resolve([{ address: 'fd00::1', family: 6 }]);
        case 'v6-linklocal.example.test':
          return Promise.resolve([{ address: 'fe80::1', family: 6 }]);
        case 'rebind-flip.example.test':
          return Promise.resolve(
            dnsLookupCalls[hostname] === 1
              ? [{ address: '93.184.216.34', family: 4 }]
              : [{ address: '127.0.0.1', family: 4 }],
          );
        default:
          return Promise.resolve([{ address: '127.0.0.1', family: 4 }]);
      }
    });

  const realHttpsRequest = https.request.bind(https);
  const httpsReqSpy = vi.spyOn(https, 'request').mockImplementation(((
    rawOptions: https.RequestOptions | string | URL,
    cb?: (res: http.IncomingMessage) => void,
  ) => {
    const opts = typeof rawOptions === 'string' || rawOptions instanceof URL ? {} : rawOptions;
    const hostname = String(opts.hostname ?? '');
    const reqPort = Number(opts.port ?? 443);

    const record: { hostname: string; pinnedIp: string | null; port: number } = {
      hostname,
      pinnedIp: null,
      port: reqPort,
    };
    outboundRequests.push(record);

    if (
      (hostname === 'cdn.example.test' || hostname === 'rebind-flip.example.test') &&
      reqPort === 443 &&
      typeof opts.lookup === 'function'
    ) {
      const origLookup = opts.lookup;
      const proxiedReq = realHttpsRequest(
        {
          ...opts,
          port: serverAddr.port,
          servername: hostname,
          ca: cert,
          lookup: (h, o, fn) => {
            const cbFn = typeof o === 'function' ? o : fn;
            origLookup(h, o, (err, addressOrList, fam) => {
              if (!err) {
                record.pinnedIp = Array.isArray(addressOrList)
                  ? (addressOrList[0]?.address ?? null)
                  : typeof addressOrList === 'string'
                    ? addressOrList
                    : null;
              }
              if (Array.isArray(addressOrList)) {
                (
                  cbFn as (
                    e: NodeJS.ErrnoException | null,
                    addrs: { address: string; family: number }[],
                  ) => void
                )(err, [{ address: '127.0.0.1', family: 4 }]);
              } else {
                cbFn(err, '127.0.0.1', fam ?? 4);
              }
            });
          },
        },
        cb,
      );
      const maskSocketRemoteAddress = (socket: NodeJS.EventEmitter) => {
        Object.defineProperty(socket, 'remoteAddress', {
          value: '93.184.216.34',
          configurable: true,
        });
      };
      if (proxiedReq.socket) {
        maskSocketRemoteAddress(proxiedReq.socket);
      }
      proxiedReq.prependOnceListener('socket', maskSocketRemoteAddress);
      return proxiedReq;
    }

    return realHttpsRequest(rawOptions as https.RequestOptions, cb);
  }) as typeof https.request);

  try {
    return await fn({ outboundRequests, dnsLookupCalls });
  } finally {
    httpsReqSpy.mockRestore();
    lookupSpy.mockRestore();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
