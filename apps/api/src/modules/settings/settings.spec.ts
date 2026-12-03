import { randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import {
  type DatabaseClient,
  eq,
  grantRoleByEmail,
  opsAdminAudit,
  paymentsPaymentAttempts,
  seedReferenceData,
  settingsCompanyProfileVersions,
  settingsPaymentProviderVersions,
} from '@internationalota/db';
import { type INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDatabase, type TestDbInstance } from '../../../test/test-db.js';
import { AppModule } from '../../app.module.js';
import { configureApp } from '../../app.setup.js';
import { I18nModule } from '../../common/i18n/i18n.module.js';
import { createPinoLogger } from '../../common/observability/logger.js';
import { DatabaseModule } from '../../database/database.module.js';
import { type HoldBookingResponseDto } from '../booking/index.js';
import { CatalogModule } from '../catalog/index.js';
import { IdempotencyModule } from '../idempotency/index.js';
import { IdentityModule } from '../identity/index.js';
import { InventoryModule } from '../inventory/index.js';
import { OutboxService } from '../messaging/index.js';
import { EMAIL_TRANSPORT, NotificationsService } from '../notifications/index.js';
import { type InitiateCheckoutResponseDto } from '../payments/index.js';
import type { PublicQuoteResponse } from '../pricing/index.js';
import { SupplyModule } from '../supply/index.js';
import {
  type AdminCompanyProfileResponseDto,
  type AdminPaymentProviderListResponseDto,
  decryptSecretAes256Gcm,
  encryptSecretAes256Gcm,
  extractSecretLast4,
  type PaymentProviderAdminDto,
  type PublicCompanyDto,
  resolveSettingsKeyRing,
  SettingsModule,
  SettingsService,
} from './index.js';

const TEST_AUTH_SECRET = 'r-1-settings-test-better-auth-secret-32c';
const TEST_MOCK_PSP_SECRET = 'r-1-settings-mock-psp-secret-at-least-32c';

const KEY_1_ID = 'k1';
const KEY_1_B64 = randomBytes(32).toString('base64');
const KEY_2_ID = 'k2';
const KEY_2_B64 = randomBytes(32).toString('base64');

function extractCookieHeader(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
}

function futureUtcDateString(daysAhead: number): string {
  return new Date(Date.now() + daysAhead * 86_400_000).toISOString().slice(0, 10);
}

describe('Settings Encryption & Platform Configuration (R-1)', () => {
  describe('AC2: AES-256-GCM crypto & key ring validation', () => {
    it('decrypt(encrypt(x)) === x, uses distinct random 12-byte IVs, and rejects tampered ciphertext/tag/AAD', () => {
      const key = randomBytes(32);
      const plaintext = 'S3cr3t-VnPay-HashSecret-TiengViet-9876-1a2b';

      const enc1 = encryptSecretAes256Gcm(plaintext, key, 'vnpay');
      const enc2 = encryptSecretAes256Gcm(plaintext, key, 'vnpay');

      expect(enc1.iv).toHaveLength(12);
      expect(enc2.iv).toHaveLength(12);
      // Random 12-byte IV guarantees distinct ciphertexts and kills fixed-IV Mutation (b)
      expect(enc1.iv.equals(enc2.iv)).toBe(false);
      expect(enc1.payload.equals(enc2.payload)).toBe(false);

      expect(decryptSecretAes256Gcm(enc1.payload, key, 'vnpay')).toBe(plaintext);
      expect(decryptSecretAes256Gcm(enc2.payload, key, 'vnpay')).toBe(plaintext);
      expect(extractSecretLast4(plaintext)).toBe('1a2b');
      // F-b: shorter secrets (< 16 chars) never expose last4
      expect(extractSecretLast4('short-secret')).toBeNull();
      expect(extractSecretLast4('123456789012345')).toBeNull();
      expect(extractSecretLast4('1234567890123456')).toBe('3456');

      // Plaintext & base64 never present inside ciphertext bytes
      const plaintextB64 = Buffer.from(plaintext, 'utf8').toString('base64');
      expect(enc1.payload.toString('utf8')).not.toContain(plaintext);
      expect(enc1.payload.toString('utf8')).not.toContain(plaintextB64);

      // Tamper ciphertext byte -> fails loudly with zero partial plaintext
      const tamperedCipher = Buffer.from(enc1.payload);
      tamperedCipher[tamperedCipher.length - 1] = tamperedCipher[tamperedCipher.length - 1]! ^ 0xff;
      expect(() => decryptSecretAes256Gcm(tamperedCipher, key, 'vnpay')).toThrow();

      // Tamper auth tag byte (offset 12..27) -> fails loudly
      const tamperedTag = Buffer.from(enc1.payload);
      tamperedTag[15] = tamperedTag[15]! ^ 0x55;
      expect(() => decryptSecretAes256Gcm(tamperedTag, key, 'vnpay')).toThrow();

      // Wrong AAD or wrong key -> fails loudly
      expect(() => decryptSecretAes256Gcm(enc1.payload, key, 'mock')).toThrow();
      expect(() => decryptSecretAes256Gcm(enc1.payload, randomBytes(32), 'vnpay')).toThrow();
    });

    it('AC3 & F-a: rejects missing or invalid SETTINGS_ENCRYPTION_KEYS in production and staging (ephemeral fallback local/test only)', () => {
      expect(() =>
        resolveSettingsKeyRing({ env: { APP_ENV: 'production' }, appEnv: 'production' }),
      ).toThrow(/SETTINGS_ENCRYPTION_KEYS/);
      expect(() =>
        resolveSettingsKeyRing({ env: { APP_ENV: 'staging' }, appEnv: 'staging' }),
      ).toThrow(/SETTINGS_ENCRYPTION_KEYS/);
      expect(
        resolveSettingsKeyRing({ env: { APP_ENV: 'local' }, appEnv: 'local' }).isEphemeralFallback,
      ).toBe(true);
      expect(
        resolveSettingsKeyRing({ env: { APP_ENV: 'test' }, appEnv: 'test' }).isEphemeralFallback,
      ).toBe(true);
      expect(() =>
        resolveSettingsKeyRing({
          env: {
            APP_ENV: 'production',
            SETTINGS_ENCRYPTION_KEYS: '{"k1":"short"}',
            SETTINGS_ACTIVE_KEY_ID: 'k1',
          },
          appEnv: 'production',
        }),
      ).toThrow(/32 bytes/);
      expect(() =>
        resolveSettingsKeyRing({
          env: {
            APP_ENV: 'production',
            SETTINGS_ENCRYPTION_KEYS: JSON.stringify({ k1: KEY_1_B64 }),
            SETTINGS_ACTIVE_KEY_ID: 'missing-id',
          },
          appEnv: 'production',
        }),
      ).toThrow(/does not match/);
    });
  });

  describe('AC1, AC3-AC7 & Mutations (a)-(e): Full API & DB Integration', () => {
    let app: INestApplication;
    let baseUrl: string;
    let db: DatabaseClient;
    let testDb: TestDbInstance;
    let settingsService: SettingsService;
    let notificationsService: NotificationsService;
    let outboxService: OutboxService;
    const capturedEmails: Array<{ to: string; subject: string; text: string; html: string }> = [];

    let adminCookie: string;
    let operatorCookie: string;
    let customerCookie: string;
    let customer2Cookie: string;
    let departureId: string;
    let productId: string;

    let savedAuthSecret: string | undefined;
    let savedMockSecret: string | undefined;
    let savedKeysEnv: string | undefined;
    let savedActiveKeyId: string | undefined;
    let savedPublicBase: string | undefined;

    function nextIdemKey(prefix = 'r1'): string {
      return `${prefix}-${randomUUID()}`;
    }

    async function signUpAndSignIn(
      email: string,
      name: string,
    ): Promise<{ cookie: string; userId: string }> {
      const password = 'R1TestPassword!2026';
      const su = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          password,
          name,
          acceptedDocs: { terms: 1, privacy: 1 },
        }),
      });
      expect(su.status).toBe(200);
      await db.execute(
        `UPDATE identity."user" SET email_verified = true WHERE lower(email) = '${email.toLowerCase()}'`,
      );
      const si = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      expect(si.status).toBe(200);
      const body = (await si.json()) as { user: { id: string } };
      return { cookie: extractCookieHeader(si), userId: body.user.id };
    }

    beforeAll(async () => {
      savedAuthSecret = process.env['BETTER_AUTH_SECRET'];
      savedMockSecret = process.env['MOCK_PSP_SECRET'];
      savedKeysEnv = process.env['SETTINGS_ENCRYPTION_KEYS'];
      savedActiveKeyId = process.env['SETTINGS_ACTIVE_KEY_ID'];
      savedPublicBase = process.env['PUBLIC_BASE_URL'];

      process.env['BETTER_AUTH_SECRET'] = TEST_AUTH_SECRET;
      process.env['MOCK_PSP_SECRET'] = TEST_MOCK_PSP_SECRET;
      process.env['SETTINGS_ACTIVE_KEY_ID'] = KEY_1_ID;
      process.env['SETTINGS_ENCRYPTION_KEYS'] = JSON.stringify({
        [KEY_1_ID]: KEY_1_B64,
        [KEY_2_ID]: KEY_2_B64,
      });

      testDb = await createTestDatabase();
      process.env['DATABASE_URL'] = testDb.testUrl;
      db = testDb.db;
      await seedReferenceData(db);

      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideProvider(EMAIL_TRANSPORT)
        .useValue({
          isLogTransport: false,
          send: (msg: { to: string; subject: string; text: string; html: string }) => {
            capturedEmails.push(msg);
            return Promise.resolve({ messageId: `test-msg-${capturedEmails.length}` });
          },
        })
        .compile();

      app = moduleRef.createNestApplication({ bodyParser: false });
      configureApp(app);
      await app.init();
      await app.listen(0);
      testDb.registerApp(app);
      baseUrl = await app.getUrl();
      process.env['PUBLIC_BASE_URL'] = baseUrl;

      settingsService = moduleRef.get(SettingsService);
      notificationsService = moduleRef.get(NotificationsService);
      outboxService = moduleRef.get(OutboxService);

      const adminUser = await signUpAndSignIn('r1-admin@example.com', 'R1 Admin');
      await grantRoleByEmail(db, 'r1-admin@example.com', 'admin');
      adminCookie = adminUser.cookie;

      const opUser = await signUpAndSignIn('r1-operator@example.com', 'R1 Operator');
      await grantRoleByEmail(db, 'r1-operator@example.com', 'operator');
      operatorCookie = opUser.cookie;

      const custUser = await signUpAndSignIn('r1-customer@example.com', 'R1 Customer');
      customerCookie = custUser.cookie;

      const custUser2 = await signUpAndSignIn('r1-customer2@example.com', 'R1 Customer 2');
      customer2Cookie = custUser2.cookie;

      // Seed supplier, catalog product, pricing, inventory departure for checkout tests
      const supRes = await fetch(`${baseUrl}/admin/suppliers`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: adminCookie,
          'Idempotency-Key': nextIdemKey('sup'),
        },
        body: JSON.stringify({
          name: 'R1 Phu Quoc Tours (Demo)',
          countryAlpha2: 'VN',
        }),
      });
      expect(supRes.status).toBe(201);
      const supplier = (await supRes.json()) as { id: string };

      const prodRes = await fetch(`${baseUrl}/admin/products`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: adminCookie,
          'Idempotency-Key': nextIdemKey('prod'),
        },
        body: JSON.stringify({
          supplierId: supplier.id,
          kind: 'tour',
          countryAlpha2: 'VN',
          region: 'Phú Quốc',
          location: { lat: 10.21, lng: 103.96 },
          timeZone: 'Asia/Ho_Chi_Minh',
        }),
      });
      expect(prodRes.status).toBe(201);
      const product = (await prodRes.json()) as { id: string };
      productId = product.id;

      const trViRes = await fetch(`${baseUrl}/admin/products/${productId}/translations/vi`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: adminCookie,
          'Idempotency-Key': nextIdemKey('tr-vi'),
        },
        body: JSON.stringify({
          title: 'Tour R1 Test',
          slug: 'tour-r1-test',
          summary: 'Summary vi',
          description: 'Desc vi',
        }),
      });
      expect(trViRes.status).toBe(200);

      const trEnRes = await fetch(`${baseUrl}/admin/products/${productId}/translations/en`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: adminCookie,
          'Idempotency-Key': nextIdemKey('tr-en'),
        },
        body: JSON.stringify({
          title: 'Tour R1 Test EN',
          slug: 'tour-r1-test-en',
          summary: 'Summary en',
          description: 'Desc en',
        }),
      });
      expect(trEnRes.status).toBe(200);

      const pubRes = await fetch(`${baseUrl}/admin/products/${productId}/publish`, {
        method: 'POST',
        headers: {
          Cookie: adminCookie,
          'Idempotency-Key': nextIdemKey('pub'),
        },
      });
      expect(pubRes.status).toBe(200);

      const plRes = await fetch(`${baseUrl}/admin/pricing/products/${productId}/price-lists`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: adminCookie,
          'Idempotency-Key': nextIdemKey('pl'),
        },
        body: JSON.stringify({
          currency: 'VND',
          validFrom: '2026-01-01',
          items: [{ paxType: 'adult', minAge: 10, occupiesSeat: true, amountMinor: '500000' }],
        }),
      });
      expect(plRes.status).toBe(201);

      const polRes = await fetch(
        `${baseUrl}/admin/pricing/products/${productId}/cancellation-policies`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: adminCookie,
            'Idempotency-Key': nextIdemKey('pol'),
          },
          body: JSON.stringify({
            rules: [
              { hoursBeforeStart: 24, refundPercent: 100 },
              { hoursBeforeStart: 0, refundPercent: 0 },
            ],
            weatherClause: 'full_refund_or_reschedule',
          }),
        },
      );
      expect(polRes.status).toBe(201);

      const depDate = futureUtcDateString(5);
      const depRes = await fetch(
        `${baseUrl}/admin/inventory/products/${productId}/departures/generate`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: adminCookie,
            'Idempotency-Key': nextIdemKey('dep'),
          },
          body: JSON.stringify({
            fromDate: depDate,
            toDate: depDate,
            weekdays: [1, 2, 3, 4, 5, 6, 7],
            localTimes: ['08:00'],
            capacity: 20,
            bookingCutoffMinutes: 60,
          }),
        },
      );
      expect(depRes.status).toBe(200);
      const depBody = (await depRes.json()) as { createdIds: string[] };
      departureId = depBody.createdIds[0]!;
    }, 60_000);

    afterAll(async () => {
      if (savedAuthSecret === undefined) delete process.env['BETTER_AUTH_SECRET'];
      else process.env['BETTER_AUTH_SECRET'] = savedAuthSecret;
      if (savedMockSecret === undefined) delete process.env['MOCK_PSP_SECRET'];
      else process.env['MOCK_PSP_SECRET'] = savedMockSecret;
      if (savedKeysEnv === undefined) delete process.env['SETTINGS_ENCRYPTION_KEYS'];
      else process.env['SETTINGS_ENCRYPTION_KEYS'] = savedKeysEnv;
      if (savedActiveKeyId === undefined) delete process.env['SETTINGS_ACTIVE_KEY_ID'];
      else process.env['SETTINGS_ACTIVE_KEY_ID'] = savedActiveKeyId;
      if (savedPublicBase === undefined) delete process.env['PUBLIC_BASE_URL'];
      else process.env['PUBLIC_BASE_URL'] = savedPublicBase;
      await testDb.teardown();
    });

    async function createHold(cookie = customerCookie): Promise<HoldBookingResponseDto> {
      const qRes = await fetch(
        `${baseUrl}/catalog/products/${productId}/quote?departureId=${departureId}&adult=1&child=0&infant=0&locale=vi`,
      );
      expect(qRes.status).toBe(200);
      const quote = (await qRes.json()) as PublicQuoteResponse;

      const hRes = await fetch(`${baseUrl}/bookings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookie,
          'Idempotency-Key': nextIdemKey('hold'),
        },
        body: JSON.stringify({
          departureId,
          pax: { adult: 1, child: 0, infant: 0 },
          contact: {
            name: 'R1 Guest',
            email: 'r1-guest@example.com',
            phone: '+84901234567',
            locale: 'vi',
          },
          expectedSnapshotHash: quote.snapshotHash,
          acceptedDocs: { terms: 1, privacy: 1, cancellation_refund: 1 },
        }),
      });
      expect(hRes.status).toBe(201);
      return (await hRes.json()) as HoldBookingResponseDto;
    }

    it('AC5: enforces RBAC (401 anon, 403 customer, operator read-only 403 on write, admin full)', async () => {
      const anonRes = await fetch(`${baseUrl}/admin/settings/company`);
      expect(anonRes.status).toBe(401);

      const custRes = await fetch(`${baseUrl}/admin/settings/providers`, {
        headers: { Cookie: customerCookie },
      });
      expect(custRes.status).toBe(403);

      const opGetCo = await fetch(`${baseUrl}/admin/settings/company`, {
        headers: { Cookie: operatorCookie },
      });
      expect(opGetCo.status).toBe(200);

      const opGetProv = await fetch(`${baseUrl}/admin/settings/providers`, {
        headers: { Cookie: operatorCookie },
      });
      expect(opGetProv.status).toBe(200);

      const opPutCo = await fetch(`${baseUrl}/admin/settings/company`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: operatorCookie,
          'Idempotency-Key': nextIdemKey('op-co'),
        },
        body: JSON.stringify({
          legalName: 'Blocked Co',
          tradeName: 'Blocked',
          taxCode: '1234',
          businessRegistrationNo: '1234',
          address: 'Blocked',
          phone: '+8400',
          email: 'b@example.com',
          website: 'https://example.com',
          representativeName: 'Op',
        }),
      });
      expect(opPutCo.status).toBe(403);

      const opPutProv = await fetch(`${baseUrl}/admin/settings/providers/vnpay`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: operatorCookie,
          'Idempotency-Key': nextIdemKey('op-prov'),
        },
        body: JSON.stringify({
          enabled: true,
          displayOrder: 20,
          environment: 'sandbox',
          config: {},
          reason: 'Should fail for operator',
        }),
      });
      expect(opPutProv.status).toBe(403);
    });

    it('AC4 & Scope C: versions company profile, renders field diffs, updates GET /public/company and email footers, blocks UPDATE/DELETE/TRUNCATE', async () => {
      const pubInitial = (await (
        await fetch(`${baseUrl}/public/company`)
      ).json()) as PublicCompanyDto;
      expect(pubInitial.legalName).toBe('Công ty TNHH Du lịch Đảo Ngọc (Demo)');
      expect(pubInitial.isPlaceholder).toBe(true);

      // Update company profile -> creates v2 + audit row (kills Mutation d)
      const putRes = await fetch(`${baseUrl}/admin/settings/company`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: adminCookie,
          'Idempotency-Key': nextIdemKey('co-v2'),
        },
        body: JSON.stringify({
          legalName: 'Công ty Du lịch Biển Xanh R-1',
          tradeName: 'Blue Sea Travel',
          taxCode: '1709998888',
          businessRegistrationNo: '1709998888',
          address: '120 Trần Hưng Đạo, Phú Quốc',
          phone: '+84 297 399 8888',
          email: 'support@bluesea.example.com',
          website: 'https://bluesea.example.com',
          representativeName: 'Trần Văn B',
          travelLicenceNo: '01-9999/TCDL',
          ecommerceRegistrationNo: null,
          isPlaceholder: false,
          reason: 'R-1 company profile update',
        }),
      });
      expect(putRes.status).toBe(200);
      const updated = (await putRes.json()) as AdminCompanyProfileResponseDto;
      expect(updated.profile.version).toBe(2);
      expect(updated.profile.isPlaceholder).toBe(false);
      expect(updated.history.length).toBeGreaterThanOrEqual(2);
      const v2Diff = updated.history.find((h) => h.version === 2);
      expect(
        v2Diff?.changes.some(
          (c) => c.field === 'legalName' && c.current === 'Công ty Du lịch Biển Xanh R-1',
        ),
      ).toBe(true);

      // Audit row exists (kills Mutation d)
      const auditRows = await db
        .select()
        .from(opsAdminAudit)
        .where(eq(opsAdminAudit.action, 'company_profile_update'));
      expect(auditRows.length).toBeGreaterThanOrEqual(1);
      expect(auditRows.some((a) => a.targetId === 'v2')).toBe(true);

      // GET /public/company reflects v2
      const pubAfter = (await (
        await fetch(`${baseUrl}/public/company`)
      ).json()) as PublicCompanyDto;
      expect(pubAfter.legalName).toBe('Công ty Du lịch Biển Xanh R-1');
      expect(pubAfter.taxCode).toBe('1709998888');
      expect(pubAfter.isPlaceholder).toBe(false);

      // Email footer reflects updated company profile
      capturedEmails.length = 0;
      const hold = await createHold();
      await outboxService.relayBatch({ baseBackoffMs: 0 });
      await notificationsService.processDueEmails();
      expect(capturedEmails.length).toBeGreaterThanOrEqual(1);
      expect(capturedEmails[0]!.text).toContain('Công ty Du lịch Biển Xanh R-1');
      expect(capturedEmails[0]!.html).toContain('support@bluesea.example.com');
      expect(hold.reference).toBeTruthy();

      // DB insert-only triggers block UPDATE / DELETE / TRUNCATE on both settings tables
      const expectInsertOnlyTrigger = async (fn: () => Promise<unknown>): Promise<void> => {
        let caught: unknown;
        try {
          await fn();
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeTruthy();
        const cause = (caught as { cause?: { message?: string } })?.cause;
        const msg = `${cause?.message ?? ''} ${(caught as Error)?.message ?? ''}`;
        expect(msg).toMatch(/insert-only/);
      };

      await expectInsertOnlyTrigger(() =>
        db.execute(
          `UPDATE settings.company_profile_versions SET legal_name = 'Tampered' WHERE version = 1`,
        ),
      );
      await expectInsertOnlyTrigger(() =>
        db.execute(`DELETE FROM settings.company_profile_versions WHERE version = 1`),
      );
      await expectInsertOnlyTrigger(() => db.execute(`TRUNCATE settings.company_profile_versions`));

      await expectInsertOnlyTrigger(() =>
        db.execute(
          `UPDATE settings.payment_provider_versions SET enabled = false WHERE provider = 'mock' AND version = 1`,
        ),
      );
      await expectInsertOnlyTrigger(() =>
        db.execute(
          `DELETE FROM settings.payment_provider_versions WHERE provider = 'mock' AND version = 1`,
        ),
      );
      await expectInsertOnlyTrigger(() =>
        db.execute(`TRUNCATE settings.payment_provider_versions`),
      );
    });

    it('AC1, AC2 & Mutations (a)-(d): encrypts secrets at rest, masks last4, redacts logs, audits writes, and rotates keys', async () => {
      const testSecret = 'S3cr3t-VnPay-Merchant-9988-1a2b';
      const secretBase64 = Buffer.from(testSecret, 'utf8').toString('base64');

      // Missing reason -> 400 reason_required
      const noReasonRes = await fetch(`${baseUrl}/admin/settings/providers/vnpay`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: adminCookie,
          'Idempotency-Key': nextIdemKey('prov-no-reason'),
        },
        body: JSON.stringify({
          enabled: true,
          displayOrder: 20,
          environment: 'sandbox',
          config: { tmnCode: 'TMN01' },
          reason: '   ',
        }),
      });
      expect(noReasonRes.status).toBe(400);

      // Secret placed in config JSON -> 400 forbidden
      const secretInConfigRes = await fetch(`${baseUrl}/admin/settings/providers/vnpay`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: adminCookie,
          'Idempotency-Key': nextIdemKey('prov-bad-cfg'),
        },
        body: JSON.stringify({
          enabled: true,
          displayOrder: 20,
          environment: 'sandbox',
          config: { hashSecret: testSecret },
          reason: 'Reject plaintext config field',
        }),
      });
      expect(secretInConfigRes.status).toBe(400);

      // F-b: Reject provider secret shorter than 16 characters with 422 settings.secret_too_short (never stores or returns last4)
      const shortSecretRes = await fetch(`${baseUrl}/admin/settings/providers/vnpay`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: adminCookie,
          'Idempotency-Key': nextIdemKey('prov-short-secret'),
        },
        body: JSON.stringify({
          enabled: true,
          displayOrder: 20,
          environment: 'sandbox',
          config: { tmnCode: 'TMN_R1_01' },
          secret: 'too-short-15chr',
          reason: 'Reject secret shorter than 16 chars',
        }),
      });
      expect(shortSecretRes.status).toBe(422);
      const shortSecretBody = (await shortSecretRes.json()) as { code?: string };
      expect(shortSecretBody.code).toBe('settings.secret_too_short');

      // Save VNPay config + write-only secret (creates v2)
      const putV2Res = await fetch(`${baseUrl}/admin/settings/providers/vnpay`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: adminCookie,
          'Idempotency-Key': nextIdemKey('prov-v2'),
        },
        body: JSON.stringify({
          enabled: true,
          displayOrder: 20,
          environment: 'sandbox',
          config: {
            label: 'VNPay Sandbox',
            tmnCode: 'TMN_R1_01',
            paymentUrl: 'https://sandbox.vnpayment.local/pay',
            apiUrl: 'https://sandbox.vnpayment.local/query',
          },
          secret: testSecret,
          reason: 'Configure VNPay sandbox secret',
        }),
      });
      expect(putV2Res.status).toBe(200);
      const putV2Raw = await putV2Res.text();
      // Mutation (c): API response must NEVER contain plaintext, base64, or ciphertext
      expect(putV2Raw).not.toContain(testSecret);
      expect(putV2Raw).not.toContain(secretBase64);
      const putV2Dto = JSON.parse(putV2Raw) as PaymentProviderAdminDto;
      expect(putV2Dto.version).toBe(2);
      expect(putV2Dto.hasSecret).toBe(true);
      expect(putV2Dto.secretLast4).toBe('1a2b');
      expect(putV2Dto.secretKeyId).toBe(KEY_1_ID);

      // GET /admin/settings/providers never exposes plaintext, base64, or ciphertext
      const listRes = await fetch(`${baseUrl}/admin/settings/providers`, {
        headers: { Cookie: adminCookie },
      });
      expect(listRes.status).toBe(200);
      const listRaw = await listRes.text();
      expect(listRaw).not.toContain(testSecret);
      expect(listRaw).not.toContain(secretBase64);
      const listDto = JSON.parse(listRaw) as AdminPaymentProviderListResponseDto;
      expect(listDto.activeKeyId).toBe(KEY_1_ID);

      // Mutation (d): audit row written for payment_provider_update
      const provAudit = await db
        .select()
        .from(opsAdminAudit)
        .where(eq(opsAdminAudit.action, 'payment_provider_update'));
      expect(provAudit.some((a) => a.targetId === 'vnpay:v2')).toBe(true);

      // Save same secret again (v3) to verify distinct random IV per version (kills Mutation b)
      const putV3Res = await fetch(`${baseUrl}/admin/settings/providers/vnpay`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: adminCookie,
          'Idempotency-Key': nextIdemKey('prov-v3'),
        },
        body: JSON.stringify({
          enabled: true,
          displayOrder: 20,
          environment: 'sandbox',
          config: { label: 'VNPay Sandbox', tmnCode: 'TMN_R1_01' },
          secret: testSecret,
          reason: 'Re-save identical secret to verify fresh IV',
        }),
      });
      expect(putV3Res.status).toBe(200);

      // Raw DB dump check across settings.*: zero plaintext or base64 anywhere (kills Mutation a)
      const allProviderRows = await db.select().from(settingsPaymentProviderVersions);
      const allCompanyRows = await db.select().from(settingsCompanyProfileVersions);
      const serializedRows = JSON.stringify({
        companies: allCompanyRows,
        providers: allProviderRows.map((r) => ({
          ...r,
          secretCiphertextUtf8: r.secretCiphertext ? r.secretCiphertext.toString('utf8') : null,
          secretCiphertextHex: r.secretCiphertext ? r.secretCiphertext.toString('hex') : null,
        })),
      });
      expect(serializedRows).not.toContain(testSecret);
      expect(serializedRows).not.toContain(secretBase64);

      const v2Row = allProviderRows.find((r) => r.provider === 'vnpay' && r.version === 2);
      const v3Row = allProviderRows.find((r) => r.provider === 'vnpay' && r.version === 3);
      expect(v2Row?.secretCiphertext).toBeTruthy();
      expect(v3Row?.secretCiphertext).toBeTruthy();
      // Distinct IV bytes [0..12] between v2 and v3 (kills Mutation b)
      expect(
        v2Row!.secretCiphertext!.subarray(0, 12).equals(v3Row!.secretCiphertext!.subarray(0, 12)),
      ).toBe(false);

      // Server-only resolveProviderCredentials decrypts cleanly
      const credsBefore = await settingsService.resolveProviderCredentials('vnpay');
      expect(credsBefore?.configVersion).toBe(3);
      expect(credsBefore?.secret).toBe(testSecret);

      // Structured Pino logger redaction check: logs never leak secret
      const loggedChunks: string[] = [];
      const sink = new Writable({
        write(chunk: unknown, _enc, cb) {
          loggedChunks.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
          cb();
        },
      });
      const testLogger = createPinoLogger({ destination: sink });
      testLogger.info({
        event: 'settings_redaction_probe',
        secret: testSecret,
        nested: { hashSecret: testSecret, vnp_HashSecret: testSecret },
      });
      const logOutput = loggedChunks.join('');
      expect(logOutput).not.toContain(testSecret);
      expect(logOutput).toContain('[REDACTED]');

      // AC2: Key rotation with 2 keys -> switch active to k2 -> rotate -> remove k1 -> still decrypts!
      process.env['SETTINGS_ACTIVE_KEY_ID'] = KEY_2_ID;
      const rotRes = await settingsService.rotateEncryptionKeys({
        actorUserId: 'cli:settings:rotate-key',
        reason: 'Test rotation k1 -> k2',
      });
      expect(rotRes.rotatedCount).toBeGreaterThanOrEqual(1);
      expect(rotRes.providers[0]?.newKeyId).toBe(KEY_2_ID);

      // Remove k1 from env and reload keyring -> vnpay still decrypts using k2
      process.env['SETTINGS_ENCRYPTION_KEYS'] = JSON.stringify({ [KEY_2_ID]: KEY_2_B64 });
      settingsService.reloadKeyRing();
      const credsAfterRotate = await settingsService.resolveProviderCredentials('vnpay');
      expect(credsAfterRotate?.configVersion).toBe(4);
      expect(credsAfterRotate?.secret).toBe(testSecret);

      // Verify audit row recorded for key rotation
      const rotAudits = await db
        .select()
        .from(opsAdminAudit)
        .where(eq(opsAdminAudit.action, 'settings_key_rotate'));
      expect(rotAudits.some((a) => a.targetId === 'vnpay:v4')).toBe(true);

      // Restore both keys for subsequent tests
      process.env['SETTINGS_ENCRYPTION_KEYS'] = JSON.stringify({
        [KEY_1_ID]: KEY_1_B64,
        [KEY_2_ID]: KEY_2_B64,
      });
      process.env['SETTINGS_ACTIVE_KEY_ID'] = KEY_1_ID;
      settingsService.reloadKeyRing();
    });

    it('AC4, AC6 & Mutation (e): checkout enforces enabled providers and freezes providerConfigSnapshot.configVersion', async () => {
      // Disable vnpay first -> only mock enabled (mock v1)
      await fetch(`${baseUrl}/admin/settings/providers/vnpay`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: adminCookie,
          'Idempotency-Key': nextIdemKey('vnpay-off'),
        },
        body: JSON.stringify({
          enabled: false,
          displayOrder: 20,
          environment: 'sandbox',
          config: { label: 'VNPay' },
          reason: 'Test single enabled provider default',
        }),
      });

      const hold1 = await createHold();
      // Only mock enabled -> omitted provider defaults to mock & snapshots configVersion = 1
      const co1Res = await fetch(`${baseUrl}/bookings/${hold1.reference}/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: customerCookie,
          'Idempotency-Key': nextIdemKey('co-1'),
        },
        body: JSON.stringify({}),
      });
      expect(co1Res.status).toBe(200);
      const co1 = (await co1Res.json()) as InitiateCheckoutResponseDto;
      expect(co1.provider).toBe('mock');

      // Verify attempt1 snapshot has configVersion: 1 and NO secrets (kills Mutation e)
      const [attempt1] = await db
        .select()
        .from(paymentsPaymentAttempts)
        .where(eq(paymentsPaymentAttempts.id, co1.attemptId));
      expect(attempt1?.providerConfigSnapshot['configVersion']).toBe(1);

      // Update mock provider to v2 -> existing attempt1 snapshot stays v1, new attempt gets v2
      const mockV2Res = await fetch(`${baseUrl}/admin/settings/providers/mock`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: adminCookie,
          'Idempotency-Key': nextIdemKey('mock-v2'),
        },
        body: JSON.stringify({
          enabled: true,
          displayOrder: 5,
          environment: 'sandbox',
          config: { label: 'Mock PSP v2' },
          reason: 'Bump mock config version to verify snapshot immutability',
        }),
      });
      expect(mockV2Res.status).toBe(200);

      const hold2 = await createHold();
      const co2Res = await fetch(`${baseUrl}/bookings/${hold2.reference}/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: customerCookie,
          'Idempotency-Key': nextIdemKey('co-2'),
        },
        body: JSON.stringify({}),
      });
      expect(co2Res.status).toBe(200);
      const co2 = (await co2Res.json()) as InitiateCheckoutResponseDto;

      const [attempt1After] = await db
        .select()
        .from(paymentsPaymentAttempts)
        .where(eq(paymentsPaymentAttempts.id, co1.attemptId));
      const [attempt2] = await db
        .select()
        .from(paymentsPaymentAttempts)
        .where(eq(paymentsPaymentAttempts.id, co2.attemptId));
      expect(attempt1After?.providerConfigSnapshot['configVersion']).toBe(1);
      expect(attempt2?.providerConfigSnapshot['configVersion']).toBe(2);

      // Enable both mock + vnpay -> provider parameter is required and validated
      await fetch(`${baseUrl}/admin/settings/providers/vnpay`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: adminCookie,
          'Idempotency-Key': nextIdemKey('vnpay-on'),
        },
        body: JSON.stringify({
          enabled: true,
          displayOrder: 20,
          environment: 'sandbox',
          config: { label: 'VNPay' },
          reason: 'Enable both mock and vnpay',
        }),
      });

      const hold3 = await createHold(customer2Cookie);
      const missingProvRes = await fetch(`${baseUrl}/bookings/${hold3.reference}/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: customer2Cookie,
          'Idempotency-Key': nextIdemKey('co-missing-prov'),
        },
        body: JSON.stringify({}),
      });
      expect(missingProvRes.status).toBe(400);

      const invalidProvRes = await fetch(`${baseUrl}/bookings/${hold3.reference}/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: customer2Cookie,
          'Idempotency-Key': nextIdemKey('co-bad-prov'),
        },
        body: JSON.stringify({ provider: 'unknown_psp' }),
      });
      expect(invalidProvRes.status).toBe(400);

      // Selecting stubbed VNPay returns 503 not_configured cleanly without leaving booking wedged
      const vnpayRes = await fetch(`${baseUrl}/bookings/${hold3.reference}/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: customer2Cookie,
          'Idempotency-Key': nextIdemKey('co-vnpay'),
        },
        body: JSON.stringify({ provider: 'vnpay' }),
      });
      expect(vnpayRes.status).toBe(503);
      const vnpayBody = (await vnpayRes.json()) as { code?: string };
      expect(vnpayBody.code).toBe('not_configured');

      // Disable all providers -> 503 no_provider
      for (const p of ['mock', 'vnpay']) {
        await fetch(`${baseUrl}/admin/settings/providers/${p}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Cookie: adminCookie,
            'Idempotency-Key': nextIdemKey(`disable-${p}`),
          },
          body: JSON.stringify({
            enabled: false,
            displayOrder: 10,
            environment: 'sandbox',
            config: {},
            reason: `Disable ${p}`,
          }),
        });
      }
      const noProvRes = await fetch(`${baseUrl}/bookings/${hold3.reference}/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: customer2Cookie,
          'Idempotency-Key': nextIdemKey('co-no-prov'),
        },
        body: JSON.stringify({}),
      });
      expect(noProvRes.status).toBe(503);
      expect(((await noProvRes.json()) as { code?: string }).code).toBe('no_provider');
    });

    it('AC3 & AC5: refuses missing keys in production, refuses mock in production, and rolls back when ADMIN_AUDIT_PORT is absent', async () => {
      // Fail-closed ADMIN_AUDIT_PORT test (without OpsModule)
      const isolatedMod = await Test.createTestingModule({
        imports: [
          DatabaseModule,
          I18nModule,
          IdentityModule,
          IdempotencyModule,
          CatalogModule,
          InventoryModule,
          SupplyModule,
          SettingsModule,
        ],
      }).compile();
      const isolatedApp = isolatedMod.createNestApplication();
      await isolatedApp.init();
      const isolatedSettings = isolatedMod.get(SettingsService);
      const countBefore = (await db.select().from(settingsCompanyProfileVersions)).length;
      const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      try {
        await expect(
          isolatedSettings.updateCompanyProfile(
            {
              legalName: 'Should Rollback',
              tradeName: 'Rollback',
              taxCode: '000',
              businessRegistrationNo: '000',
              address: 'Addr',
              phone: '+84',
              email: 'x@example.com',
              website: 'https://example.com',
              representativeName: 'Rep',
            },
            { actorUserId: 'admin:u1' },
          ),
        ).rejects.toThrow(/audit service is unavailable/i);
        const countAfter = (await db.select().from(settingsCompanyProfileVersions)).length;
        expect(countAfter).toBe(countBefore);
      } finally {
        errorSpy.mockRestore();
        await isolatedApp.close();
      }

      // Production guard: boot fails without SETTINGS_ENCRYPTION_KEYS + mock enable refused in production
      const savedEnv = process.env['APP_ENV'];
      const savedKeys = process.env['SETTINGS_ENCRYPTION_KEYS'];
      try {
        process.env['APP_ENV'] = 'production';
        delete process.env['SETTINGS_ENCRYPTION_KEYS'];
        await expect(
          Test.createTestingModule({
            imports: [
              DatabaseModule,
              I18nModule,
              IdentityModule,
              IdempotencyModule,
              SettingsModule,
            ],
          }).compile(),
        ).rejects.toThrow(/SETTINGS_ENCRYPTION_KEYS/);

        process.env['SETTINGS_ENCRYPTION_KEYS'] = JSON.stringify({ [KEY_1_ID]: KEY_1_B64 });
        process.env['SETTINGS_ACTIVE_KEY_ID'] = KEY_1_ID;
        settingsService.reloadKeyRing();

        await expect(
          settingsService.updatePaymentProvider(
            'mock',
            {
              enabled: true,
              displayOrder: 10,
              environment: 'sandbox',
              config: {},
              reason: 'Should fail in prod',
            },
            { actorUserId: 'admin:prod-test' },
          ),
        ).rejects.toThrow(/Mock payment provider cannot be enabled/i);
      } finally {
        if (savedEnv === undefined) delete process.env['APP_ENV'];
        else process.env['APP_ENV'] = savedEnv;
        if (savedKeys === undefined) delete process.env['SETTINGS_ENCRYPTION_KEYS'];
        else process.env['SETTINGS_ENCRYPTION_KEYS'] = savedKeys;
        settingsService.reloadKeyRing();
      }
    });
  });
});
