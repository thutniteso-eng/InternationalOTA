import { Writable } from 'node:stream';
import {
  bookingBookings,
  type DatabaseClient,
  eq,
  financeJournalEntries,
  grantRoleByEmail,
  identityUsers,
  inboxMessages,
  paymentsPaymentAttempts,
  paymentsRefunds,
  paymentsVnpaySimRefunds,
  paymentsVnpaySimTransactions,
  paymentsVnpayTransactions,
  seedReferenceData,
} from '@internationalota/db';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../../app.module.js';
import { configureApp } from '../../app.setup.js';
import { createPinoLogger } from '../../common/observability/logger.js';
import { DRIZZLE_DB } from '../../database/database.module.js';
import type { AdminCatalogProductDto } from '../catalog/index.js';
import type { GenerateDeparturesResult } from '../inventory/index.js';
import { InboxService, OutboxService } from '../messaging/index.js';
import {
  EMAIL_TRANSPORT,
  LogEmailTransport,
  NotificationsService,
} from '../notifications/index.js';
import type { ReconciliationRunDetailDto } from '../ops/index.js';
import type { PublicQuoteResponse } from '../pricing/index.js';
import type { SupplierRecord } from '../supply/index.js';
import { createTestDatabase, type TestDbInstance } from '../../../test/test-db.js';
import { PaymentsService } from './payments.service.js';
import { RefundService } from './refund.service.js';
import {
  attemptIdToVnpTxnRef,
  buildVnpayHashData,
  buildVnpayOrderInfo,
  computeVnpayExpireDate,
  formatVnpayDateGmt7,
  hmacSha512Hex,
  sanitizeVnpayIpAddr,
  signVnpayQueryParams,
  toVnpayAmount,
  verifyVnpayQuerySignature,
  VNPAY_VERSION,
} from './vnpay-crypto.js';
import { assertValidVnpayProductionUrls, VnpayPaymentProvider } from './vnpay-payment.provider.js';

const VNPAY_FIXED_TEST_SECRET = 'VNPAYTESTSECRETKEYR2VNPAY1234567890';

function extractCookieHeader(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
}

function futureUtcDateString(daysAhead: number): string {
  return new Date(Date.now() + daysAhead * 86_400_000).toISOString().slice(0, 10);
}

function phpUrlEncode(input: string): string {
  const bytes = Buffer.from(input, 'utf8');
  let out = '';
  for (const b of bytes) {
    if (b === 0x20) {
      out += '+';
    } else if (
      (b >= 0x41 && b <= 0x5a) ||
      (b >= 0x61 && b <= 0x7a) ||
      (b >= 0x30 && b <= 0x39) ||
      b === 0x5f ||
      b === 0x2d ||
      b === 0x2e
    ) {
      out += String.fromCharCode(b);
    } else {
      out += `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

function buildPhpUrlencodedHashData(params: Readonly<Record<string, string>>): string {
  const entries = Object.entries(params)
    .filter(([k, v]) => k && k !== 'vnp_SecureHash' && k !== 'vnp_SecureHashType' && v.length > 0)
    .map(([k, v]) => [phpUrlEncode(k), phpUrlEncode(v)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return entries.map(([k, v]) => `${k}=${v}`).join('&');
}

describe('VNPay PaymentProvider Adapter & Simulator (TASK-R-2)', () => {
  describe('AC1 & Mutation (a),(b): Canonical signature vectors, Vietnamese stripping, bigint x100, and GMT+7 dates', () => {
    it('computes exact hashData and HMAC-SHA512 for fixed vector with Vietnamese diacritics, spaces, and special characters', () => {
      const strippedInfo = buildVnpayOrderInfo(
        'PQ-VEC001',
        'Đặt tour Phú Quốc: Đảo Ngọc - Hòn Thơm #1',
      );
      expect(strippedInfo).toBe('Thanh toan PQ-VEC001 - Dat tour Phu Quoc: Dao Ngoc - Hon Thom #1');
      expect(strippedInfo).toMatch(/^[A-Za-z0-9 .,:#_-]+$/);
      expect(strippedInfo.length).toBeLessThanOrEqual(255);

      const amountVnp = toVnpayAmount(1_250_000n, 'VND');
      expect(amountVnp).toBe(125_000_000n);
      expect(() => toVnpayAmount(100n, 'USD')).toThrow(/VND/);

      const fixedParams = {
        vnp_Version: '2.1.0',
        vnp_Command: 'pay',
        vnp_TmnCode: 'STGVNPAY01',
        vnp_Amount: amountVnp.toString(),
        vnp_CurrCode: 'VND',
        vnp_TxnRef: attemptIdToVnpTxnRef('01950000-0000-7000-8000-000000000abc'),
        vnp_OrderInfo: strippedInfo,
        vnp_OrderType: 'other',
        vnp_Locale: 'vn',
        vnp_ReturnUrl: 'https://staging.example.com/payments/vnpay/return',
        vnp_IpAddr: '203.113.152.10',
        vnp_CreateDate: '20261205093000',
        vnp_ExpireDate: '20261205094500',
      };

      const expectedHashData =
        'vnp_Amount=125000000' +
        '&vnp_Command=pay' +
        '&vnp_CreateDate=20261205093000' +
        '&vnp_CurrCode=VND' +
        '&vnp_ExpireDate=20261205094500' +
        '&vnp_IpAddr=203.113.152.10' +
        '&vnp_Locale=vn' +
        '&vnp_OrderInfo=Thanh+toan+PQ-VEC001+-+Dat+tour+Phu+Quoc%3A+Dao+Ngoc+-+Hon+Thom+%231' +
        '&vnp_OrderType=other' +
        '&vnp_ReturnUrl=https%3A%2F%2Fstaging.example.com%2Fpayments%2Fvnpay%2Freturn' +
        '&vnp_TmnCode=STGVNPAY01' +
        '&vnp_TxnRef=01950000000070008000000000000abc' +
        '&vnp_Version=2.1.0';

      const builtHashData = buildVnpayHashData(fixedParams);
      // Kills Mutation (a): skipping key sort would break parameter alphabetical order
      expect(builtHashData).toBe(expectedHashData);

      const signed = signVnpayQueryParams(fixedParams, VNPAY_FIXED_TEST_SECRET);
      const expectedMac = hmacSha512Hex(VNPAY_FIXED_TEST_SECRET, expectedHashData);
      expect(signed.secureHash).toBe(expectedMac);
      // Independently verified with: printf '%s' "$HASH_DATA" | openssl dgst -sha512 -hmac 'VNPAYTESTSECRETKEYR2VNPAY1234567890'
      expect(signed.secureHash).toBe(
        '1b0ae32753555bab21dc124b1a0a00d53d12bdff13c05543805849833abe1b5793524e9bf763c1f9135719bc6bcaf42a16fead23b24049ad339a41c42da53591',
      );

      expect(
        verifyVnpayQuerySignature(
          { ...fixedParams, vnp_SecureHash: signed.secureHash },
          VNPAY_FIXED_TEST_SECRET,
        ),
      ).toBe(true);
      expect(
        verifyVnpayQuerySignature(
          { ...fixedParams, vnp_Amount: '1250000', vnp_SecureHash: signed.secureHash },
          VNPAY_FIXED_TEST_SECRET,
        ),
      ).toBe(false);

      // GMT+7 timezone conversion check (UTC 01:00 -> GMT+7 08:00)
      expect(formatVnpayDateGmt7(new Date('2026-12-05T01:02:03.000Z'))).toBe('20261205080203');
    });

    it('R1: restricts buildVnpayOrderInfo to [A-Za-z0-9 .,:#_-] and strips ( ) ! quote * ~ and accents', () => {
      const sanitized = buildVnpayOrderInfo(
        'PQ-R1SAFE',
        "Tour cano (4 đảo) – Nam! 'Hòn Thơm' *VIP* ~ 50% & ăn tối [Đặc biệt]",
      );
      expect(sanitized).toBe(
        'Thanh toan PQ-R1SAFE - Tour cano 4 dao Nam Hon Thom VIP 50 an toi Dac biet',
      );
      expect(sanitized).toMatch(/^[A-Za-z0-9 .,:#_-]+$/);
      expect(sanitized).not.toMatch(/\s{2,}/);
      expect(sanitized.length).toBeLessThanOrEqual(255);
    });

    it('R1 property: encodeURIComponent+plus and PHP urlencode produce byte-for-byte identical hashData for every generated payment URL (500 cases)', () => {
      let state = 0x517cc1b7;
      const nextInt = (max: number): number => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state % max;
      };

      const trickyAlphabet =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 .,:#_-()!'*~&%+/=?@$[]{}đĐăâêôơưàáảãạềếệòóỏõọùúủũụ–—🐠🌴";
      const hosts = [
        'https://staging.example.com',
        'https://pastor-sublime-afford.trycloudflare.com',
        'http://127.0.0.1:4000',
        'https://ota-prod.phuquoc.vn:8443',
      ];
      const ips = [
        null,
        '::1',
        '::ffff:203.113.10.25',
        '10.20.30.40',
        '2402:800:63e4:e777:dc18:a01e:efe2:cda8',
      ];

      for (let i = 0; i < 500; i += 1) {
        const titleLen = i === 0 ? 48 : nextInt(180);
        let rawTitle = i === 0 ? "Tour cano (4 đảo) – Nam! 'Hòn Thơm' *VIP* ~" : '';
        for (let c = rawTitle.length; c < titleLen; c += 1) {
          rawTitle += trickyAlphabet[nextInt(trickyAlphabet.length)]!;
        }

        const refSuffix = `${i.toString(36).toUpperCase().padStart(4, '0')}A1`;
        const orderInfo = buildVnpayOrderInfo(`PQ-${refSuffix}`, rawTitle);
        expect(orderInfo).toMatch(/^[A-Za-z0-9 .,:#_-]+$/);

        const now = new Date(Date.UTC(2026, 11, 1 + nextInt(28), nextInt(24), nextInt(60), 0));
        const holdExpires = new Date(now.getTime() + (120 + nextInt(1800)) * 1000);
        const attemptHex = i.toString(16).padStart(8, '0');
        const params = {
          vnp_Version: VNPAY_VERSION,
          vnp_Command: 'pay',
          vnp_TmnCode: `TMNVN${nextInt(999).toString().padStart(3, '0')}`,
          vnp_Amount: toVnpayAmount(BigInt(100_000 + nextInt(25_000_000)), 'VND').toString(),
          vnp_CurrCode: 'VND',
          vnp_TxnRef: attemptIdToVnpTxnRef(`01950000-0000-7000-8000-0000${attemptHex}`),
          vnp_OrderInfo: orderInfo,
          vnp_OrderType: 'other',
          vnp_Locale: i % 2 === 0 ? 'vn' : 'en',
          vnp_ReturnUrl: `${hosts[i % hosts.length]!}/payments/vnpay/return`,
          vnp_IpAddr: sanitizeVnpayIpAddr(ips[i % ips.length]),
          vnp_CreateDate: formatVnpayDateGmt7(now),
          vnp_ExpireDate: formatVnpayDateGmt7(computeVnpayExpireDate(now, holdExpires)),
        };

        const nodeHashData = buildVnpayHashData(params);
        const phpHashData = buildPhpUrlencodedHashData(params);
        expect(nodeHashData).toBe(phpHashData);
        expect(hmacSha512Hex(VNPAY_FIXED_TEST_SECRET, nodeHashData)).toBe(
          hmacSha512Hex(VNPAY_FIXED_TEST_SECRET, phpHashData),
        );
      }
    });
  });

  describe('AC2-AC3, AC5-AC7 & Mutations (a)-(f): Full API, Simulator & Production Guard Integration', () => {
    let app: INestApplication;
    let baseUrl: string;
    let db: DatabaseClient;
    let testDb: TestDbInstance;
    let paymentsService: PaymentsService;
    let refundService: RefundService;
    let vnpayProvider: VnpayPaymentProvider;
    let inboxService: InboxService;
    let outboxService: OutboxService;
    let notificationsService: NotificationsService;

    let adminCookie: string;
    let customerCookie: string;
    let productId: string;
    let seq = 0;
    let ipSeq = 1;
    let depDay = 15;

    const prevEnv: Record<string, string | undefined> = {
      DATABASE_URL: process.env['DATABASE_URL'],
      NODE_ENV: process.env['NODE_ENV'],
      APP_ENV: process.env['APP_ENV'],
      BETTER_AUTH_SECRET: process.env['BETTER_AUTH_SECRET'],
      AUTH_TRUSTED_ORIGINS: process.env['AUTH_TRUSTED_ORIGINS'],
      TRUSTED_PROXY_CIDRS: process.env['TRUSTED_PROXY_CIDRS'],
      PG_BOSS_DISABLED: process.env['PG_BOSS_DISABLED'],
      MOCK_PAYMENT_ENABLED: process.env['MOCK_PAYMENT_ENABLED'],
      MOCK_PSP_SECRET: process.env['MOCK_PSP_SECRET'],
      SETTINGS_ACTIVE_KEY_ID: process.env['SETTINGS_ACTIVE_KEY_ID'],
      SETTINGS_ENCRYPTION_KEYS: process.env['SETTINGS_ENCRYPTION_KEYS'],
      VNPAY_SIM_IPN_URL: process.env['VNPAY_SIM_IPN_URL'],
      PUBLIC_BASE_URL: process.env['PUBLIC_BASE_URL'],
      PUBLIC_WEB_BASE_URL: process.env['PUBLIC_WEB_BASE_URL'],
    };

    const nextKey = (prefix: string) => `${prefix}-${++seq}-${Date.now()}`;
    const nextIp = () => `10.144.0.${++ipSeq}`;

    async function signUpVerified(email: string, name: string) {
      const ip = nextIp();
      const password = 'VnpayTestPass123!';
      const up = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:3000',
          'X-Forwarded-For': ip,
        },
        body: JSON.stringify({
          email,
          password,
          name,
          acceptedDocs: { terms: 1, privacy: 1 },
        }),
      });
      expect(up.status).toBe(200);
      const userId = ((await up.json()) as { user: { id: string } }).user.id;
      await db
        .update(identityUsers)
        .set({ emailVerified: true })
        .where(eq(identityUsers.id, userId));
      const signIn = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:3000',
          'X-Forwarded-For': ip,
        },
        body: JSON.stringify({ email, password }),
      });
      expect(signIn.status).toBe(200);
      return { cookie: extractCookieHeader(signIn), userId };
    }

    async function adminPost<T = unknown>(
      path: string,
      body?: unknown,
    ): Promise<{ status: number; body: T }> {
      const res = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: adminCookie,
          'Idempotency-Key': nextKey('adm-post'),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
    }

    async function adminPut<T = unknown>(
      path: string,
      body?: unknown,
    ): Promise<{ status: number; body: T }> {
      const res = await fetch(`${baseUrl}${path}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: adminCookie,
          'Idempotency-Key': nextKey('adm-put'),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
    }

    async function createHold(email = 'vnpay-cust@example.com') {
      const dateStr = futureUtcDateString(++depDay);
      const gen = await adminPost<GenerateDeparturesResult>(
        `/admin/inventory/products/${productId}/departures/generate`,
        {
          fromDate: dateStr,
          toDate: dateStr,
          weekdays: [1, 2, 3, 4, 5, 6, 7],
          localTimes: ['09:00'],
          capacity: 10,
          bookingCutoffMinutes: 60,
        },
      );
      expect(gen.status).toBe(200);
      const departureId = gen.body.createdIds[0]!;
      const qRes = await fetch(
        `${baseUrl}/catalog/products/${productId}/quote?departureId=${departureId}&adult=1&child=0&infant=0&locale=vi`,
      );
      const quote = (await qRes.json()) as PublicQuoteResponse;
      const hRes = await fetch(`${baseUrl}/bookings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: customerCookie,
          'Idempotency-Key': nextKey('hold'),
        },
        body: JSON.stringify({
          departureId,
          pax: { adult: 1, child: 0, infant: 0 },
          contact: { name: 'Nguyen Van A', email, phone: '+84901234567', locale: 'vi' },
          expectedSnapshotHash: quote.snapshotHash,
          acceptedDocs: { terms: 1, privacy: 1, cancellation_refund: 1 },
        }),
      });
      expect(hRes.status).toBe(201);
      return (await hRes.json()) as { id: string; reference: string };
    }

    async function drainWorkers() {
      for (let i = 0; i < 6; i++) {
        let did = false;
        while ((await inboxService.relayBatch({ baseBackoffMs: 0 })) > 0) did = true;
        while ((await outboxService.relayBatch({ baseBackoffMs: 0 })) > 0) did = true;
        const r = await refundService.processDueRefunds({ staleProcessingSeconds: 0 });
        if (r.processedCount > 0) did = true;
        while ((await outboxService.relayBatch({ baseBackoffMs: 0 })) > 0) did = true;
        const e = await notificationsService.processDueEmails();
        if (e.processedCount > 0) did = true;
        if (!did) break;
      }
    }

    beforeAll(async () => {
      testDb = await createTestDatabase();
      await seedReferenceData(testDb.db);

      process.env['NODE_ENV'] = 'test';
      process.env['APP_ENV'] = 'test';
      process.env['DATABASE_URL'] = testDb.testUrl;
      process.env['BETTER_AUTH_SECRET'] = 'vnpay-spec-auth-secret-at-least-32-chars';
      process.env['AUTH_TRUSTED_ORIGINS'] = 'http://localhost:3000,http://127.0.0.1';
      process.env['TRUSTED_PROXY_CIDRS'] = '127.0.0.1/32,::1/128';
      process.env['PG_BOSS_DISABLED'] = 'true';
      process.env['MOCK_PAYMENT_ENABLED'] = 'true';
      process.env['MOCK_PSP_SECRET'] = 'vnpay-spec-mock-psp-secret-32-chars-ok';
      process.env['SETTINGS_ACTIVE_KEY_ID'] = 'k1';
      process.env['SETTINGS_ENCRYPTION_KEYS'] = JSON.stringify({
        k1: Buffer.alloc(32, 9).toString('base64'),
      });
      delete process.env['PUBLIC_WEB_BASE_URL'];

      const emailTransport = new LogEmailTransport();
      const pinoLogger = createPinoLogger({
        destination: new Writable({
          write(_c, _e, cb) {
            cb();
          },
        }),
        level: 'silent',
      });

      const mod: TestingModule = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideProvider(EMAIL_TRANSPORT)
        .useValue(emailTransport)
        .compile();

      app = mod.createNestApplication({ bodyParser: false });
      configureApp(app, { logger: pinoLogger });
      await app.init();
      await app.listen(0, '127.0.0.1');
      baseUrl = await app.getUrl();
      process.env['PUBLIC_BASE_URL'] = baseUrl;
      process.env['VNPAY_SIM_IPN_URL'] = `${baseUrl}/webhooks/vnpay/ipn`;

      db = app.get<DatabaseClient>(DRIZZLE_DB);
      paymentsService = app.get(PaymentsService);
      refundService = app.get(RefundService);
      vnpayProvider = app.get(VnpayPaymentProvider);
      inboxService = app.get(InboxService);
      outboxService = app.get(OutboxService);
      notificationsService = app.get(NotificationsService);

      await signUpVerified('vnpay-admin@example.com', 'Admin User');
      await grantRoleByEmail(db, 'vnpay-admin@example.com', 'admin');
      const admSignIn = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:3000',
          'X-Forwarded-For': nextIp(),
        },
        body: JSON.stringify({ email: 'vnpay-admin@example.com', password: 'VnpayTestPass123!' }),
      });
      adminCookie = extractCookieHeader(admSignIn);

      const cust = await signUpVerified('vnpay-cust@example.com', 'Customer User');
      customerCookie = cust.cookie;

      // Configure VNPay in R-1 settings pointing to simulator
      const cfg = await adminPut('/admin/settings/providers/vnpay', {
        enabled: true,
        displayOrder: 1,
        environment: 'sandbox',
        config: {
          label: 'VNPay (ATM/QR/thẻ)',
          tmnCode: 'STGVNPAY01',
          paymentUrl: `${baseUrl}/vnpay-sim/paymentv2/vpcpay.html`,
          apiUrl: `${baseUrl}/vnpay-sim/merchant_webapi/api/transaction`,
        },
        secret: VNPAY_FIXED_TEST_SECRET,
        reason: 'Configure VNPay simulator for R-2 spec',
      });
      expect(cfg.status).toBe(200);

      const sup = await adminPost<SupplierRecord>('/admin/suppliers', {
        name: 'VNPay Supplier (Demo)',
        countryAlpha2: 'VN',
      });
      const prod = await adminPost<AdminCatalogProductDto>('/admin/products', {
        supplierId: sup.body.id,
        kind: 'tour',
        countryAlpha2: 'VN',
        region: 'Phú Quốc',
        location: { lat: 10.22, lng: 103.96 },
        timeZone: 'Asia/Ho_Chi_Minh',
      });
      productId = prod.body.id;

      await adminPut(`/admin/products/${productId}/translations/vi`, {
        title: 'Tour Phú Quốc Đảo Ngọc',
        slug: `tour-vnpay-${Date.now()}`,
        summary: 'Tóm tắt tour VNPay',
        description: 'Mô tả tour VNPay',
      });
      await adminPut(`/admin/products/${productId}/translations/en`, {
        title: 'Phu Quoc Island VNPay Tour',
        slug: `pq-vnpay-${Date.now()}`,
        summary: 'VNPay tour summary',
        description: 'VNPay tour description',
      });
      await adminPost(`/admin/products/${productId}/publish`);
      const plRes = await adminPost(`/admin/pricing/products/${productId}/price-lists`, {
        currency: 'VND',
        validFrom: '2026-01-01',
        items: [
          { paxType: 'adult', amountMinor: '1000000', minAge: 10, occupiesSeat: true },
          { paxType: 'child', amountMinor: '700000', minAge: 5, maxAge: 9, occupiesSeat: true },
          { paxType: 'infant', amountMinor: '0', minAge: 0, maxAge: 4, occupiesSeat: false },
        ],
      });
      expect(plRes.status).toBe(201);
      const polRes = await adminPost(`/admin/pricing/products/${productId}/cancellation-policies`, {
        rules: [
          { hoursBeforeStart: 24, refundPercent: 100 },
          { hoursBeforeStart: 0, refundPercent: 0 },
        ],
      });
      expect(polRes.status).toBe(201);
    }, 60_000);

    afterAll(async () => {
      await app?.close().catch(() => undefined);
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await testDb?.teardown();
    });

    it('AC2, AC3, AC7 & Mutations (b)-(f): enforces IPN matrix, Return URL read-only guard, concurrent IPN dedupe, and refund idempotency', async () => {
      const hold = await createHold();

      const coRes = await fetch(`${baseUrl}/bookings/${hold.reference}/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: customerCookie,
          'Idempotency-Key': nextKey('co-vnpay'),
          'X-Forwarded-For': '203.113.10.25',
        },
        body: JSON.stringify({ provider: 'vnpay' }),
      });
      expect(coRes.status).toBe(200);
      const co = (await coRes.json()) as {
        attemptId: string;
        provider: string;
        providerRef: string;
        redirectUrl: string;
      };
      expect(co.provider).toBe('vnpay');
      expect(co.providerRef.length).toBeLessThanOrEqual(34);
      expect(co.providerRef).toMatch(/^[A-Za-z0-9]+$/);

      const urlObj = new URL(co.redirectUrl);
      expect(urlObj.searchParams.get('vnp_Amount')).toBe('100000000'); // 1,000,000 * 100 (kills Mutation b)
      expect(urlObj.searchParams.get('vnp_IpAddr')).toBe('203.113.10.25');
      expect(urlObj.searchParams.get('vnp_Locale')).toBe('vn');
      expect(urlObj.searchParams.get('vnp_OrderInfo')).toMatch(/^[\x20-\x7E]+$/);

      // Simulator GET rejects bad hash with 97 error page
      const tamperedSimUrl = new URL(co.redirectUrl);
      tamperedSimUrl.searchParams.set('vnp_Amount', '999999900');
      const badSimRes = await fetch(tamperedSimUrl.toString());
      expect(badSimRes.status).toBe(400);
      expect(await badSimRes.text()).toContain('ERROR 97');

      // Simulator GET valid URL renders formatted amount (÷100) and all 6 buttons
      const goodSimRes = await fetch(co.redirectUrl);
      expect(goodSimRes.status).toBe(200);
      const simHtml = await goodSimRes.text();
      expect(simHtml).toContain('1.000.000');
      expect(simHtml).toContain('value="pay"');
      expect(simHtml).toContain('value="cancel"');
      expect(simHtml).toContain('value="insufficient_funds"');
      expect(simHtml).toContain('value="duplicate_ipn"');
      expect(simHtml).toContain('value="delayed_ipn_3m"');
      expect(simHtml).toContain('value="wrong_amount"');

      // AC7 & Mutation (f): tampered return query -> error page (400), NO state change
      const tamperedRetRes = await fetch(
        `${baseUrl}/payments/vnpay/return?vnp_TxnRef=${co.providerRef}&vnp_ResponseCode=00&vnp_TransactionStatus=00&vnp_SecureHash=${'a'.repeat(128)}`,
      );
      expect(tamperedRetRes.status).toBe(400);
      expect(await tamperedRetRes.text()).toContain('vnpay-return-invalid');

      // AC7 & Mutation (f): valid signed return query BEFORE IPN -> redirects to return page, booking STILL payment_pending!
      const validReturnQuery = signVnpayQueryParams(
        {
          vnp_TmnCode: 'STGVNPAY01',
          vnp_Amount: '100000000',
          vnp_BankCode: 'NCB',
          vnp_PayDate: '20261205093100',
          vnp_OrderInfo: urlObj.searchParams.get('vnp_OrderInfo') ?? '',
          vnp_TransactionNo: '77001122',
          vnp_ResponseCode: '00',
          vnp_TransactionStatus: '00',
          vnp_TxnRef: co.providerRef,
        },
        VNPAY_FIXED_TEST_SECRET,
      ).queryString;
      const validRetRes = await fetch(`${baseUrl}/payments/vnpay/return?${validReturnQuery}`, {
        redirect: 'manual',
      });
      expect(validRetRes.status).toBe(302);
      expect(validRetRes.headers.get('location')).toContain(
        `/vi/bookings/${hold.reference}/return`,
      );

      // Booking MUST still be payment_pending (kills Mutation f!)
      const [bookingAfterReturn] = await db
        .select()
        .from(bookingBookings)
        .where(eq(bookingBookings.id, hold.id));
      expect(bookingAfterReturn?.status).toBe('payment_pending');

      // AC2 IPN Matrix:
      // 1) Bad signature -> 97, no state change (kills Mutation d)
      const badSigIpn = await fetch(
        `${baseUrl}/webhooks/vnpay/ipn?vnp_TxnRef=${co.providerRef}&vnp_Amount=100000000&vnp_ResponseCode=00&vnp_TransactionStatus=00&vnp_TransactionNo=111&vnp_PayDate=20261205093100&vnp_SecureHash=${'0'.repeat(128)}`,
      );
      expect(badSigIpn.status).toBe(200);
      expect(await badSigIpn.json()).toEqual({ RspCode: '97', Message: 'Invalid signature' });

      // 2) Unknown TxnRef -> 01, no state change
      const unknownIpnQuery = signVnpayQueryParams(
        {
          vnp_TmnCode: 'STGVNPAY01',
          vnp_Amount: '100000000',
          vnp_TransactionNo: '112',
          vnp_ResponseCode: '00',
          vnp_TransactionStatus: '00',
          vnp_PayDate: '20261205093100',
          vnp_TxnRef: 'UNKNOWNTXNREF999',
        },
        VNPAY_FIXED_TEST_SECRET,
      ).queryString;
      const unknownIpnRes = await fetch(`${baseUrl}/webhooks/vnpay/ipn?${unknownIpnQuery}`);
      expect(unknownIpnRes.status).toBe(200);
      expect(await unknownIpnRes.json()).toEqual({ RspCode: '01', Message: 'Order not found' });

      // 3) Mutation (c): vnp_ResponseCode='00' WITHOUT vnp_TransactionStatus='00' -> must NOT confirm!
      const noTxStatusIpnQuery = signVnpayQueryParams(
        {
          vnp_TmnCode: 'STGVNPAY01',
          vnp_Amount: '100000000',
          vnp_TransactionNo: '113',
          vnp_ResponseCode: '00',
          vnp_PayDate: '20261205093101',
          vnp_TxnRef: co.providerRef,
        },
        VNPAY_FIXED_TEST_SECRET,
      ).queryString;
      const noTxStatusRes = await fetch(`${baseUrl}/webhooks/vnpay/ipn?${noTxStatusIpnQuery}`);
      expect(noTxStatusRes.status).toBe(200);
      const [attemptNoTxStatus] = await db
        .select()
        .from(paymentsPaymentAttempts)
        .where(eq(paymentsPaymentAttempts.id, co.attemptId));
      expect(attemptNoTxStatus?.status).toBe('failed');
      const [bookingNoTxStatus] = await db
        .select()
        .from(bookingBookings)
        .where(eq(bookingBookings.id, hold.id));
      expect(bookingNoTxStatus?.status).toBe('payment_pending');

      // Start attempt 2 on same booking -> verify Wrong Amount -> 04 (attempt failed, not confirmed)
      const co2Res = await fetch(`${baseUrl}/bookings/${hold.reference}/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: customerCookie,
          'Idempotency-Key': nextKey('co-vnpay-2'),
        },
        body: JSON.stringify({ provider: 'vnpay' }),
      });
      expect(co2Res.status).toBe(200);
      const co2 = (await co2Res.json()) as { attemptId: string; providerRef: string };

      const wrongAmtQuery = signVnpayQueryParams(
        {
          vnp_TmnCode: 'STGVNPAY01',
          vnp_Amount: '1000000', // forgot x100!
          vnp_TransactionNo: '114',
          vnp_ResponseCode: '00',
          vnp_TransactionStatus: '00',
          vnp_PayDate: '20261205093200',
          vnp_TxnRef: co2.providerRef,
        },
        VNPAY_FIXED_TEST_SECRET,
      ).queryString;
      const wrongAmtRes = await fetch(`${baseUrl}/webhooks/vnpay/ipn?${wrongAmtQuery}`);
      expect(wrongAmtRes.status).toBe(200);
      expect(await wrongAmtRes.json()).toEqual({ RspCode: '04', Message: 'Invalid amount' });
      const [attemptWrongAmt] = await db
        .select()
        .from(paymentsPaymentAttempts)
        .where(eq(paymentsPaymentAttempts.id, co2.attemptId));
      expect(attemptWrongAmt?.status).toBe('failed');
      expect(attemptWrongAmt?.failureReason).toBe('amount_mismatch');
      const [bookingAfterWrongAmt] = await db
        .select()
        .from(bookingBookings)
        .where(eq(bookingBookings.id, hold.id));
      expect(bookingAfterWrongAmt?.status).toBe('payment_pending');

      // Exception -> 99, no state change
      const spy = vi
        .spyOn(inboxService, 'receiveCanonicalizedWebhook')
        .mockRejectedValueOnce(new Error('DB glitch'));
      const excHold = await createHold();
      const coExcRes = await fetch(`${baseUrl}/bookings/${excHold.reference}/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: customerCookie,
          'Idempotency-Key': nextKey('co-exc'),
        },
        body: JSON.stringify({ provider: 'vnpay' }),
      });
      const coExc = (await coExcRes.json()) as { attemptId: string; providerRef: string };
      const excQuery = signVnpayQueryParams(
        {
          vnp_TmnCode: 'STGVNPAY01',
          vnp_Amount: '100000000',
          vnp_TransactionNo: '115',
          vnp_ResponseCode: '00',
          vnp_TransactionStatus: '00',
          vnp_PayDate: '20261205093300',
          vnp_TxnRef: coExc.providerRef,
        },
        VNPAY_FIXED_TEST_SECRET,
      ).queryString;
      const excRes = await fetch(`${baseUrl}/webhooks/vnpay/ipn?${excQuery}`);
      expect(excRes.status).toBe(200);
      expect(await excRes.json()).toEqual({ RspCode: '99', Message: 'Unknown error' });
      spy.mockRestore();

      // Failed payment (24 cancelled on simulator) -> 00, attempt failed, booking STILL payable until expiry
      await fetch(
        `${baseUrl}/vnpay-sim/paymentv2/vpcpay.html?${new URL(co2Res.status === 200 ? `${baseUrl}/vnpay-sim` : '').pathname}`,
      ).catch(() => undefined);
      const co3Res = await fetch(`${baseUrl}/bookings/${hold.reference}/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: customerCookie,
          'Idempotency-Key': nextKey('co-vnpay-3'),
        },
        body: JSON.stringify({ provider: 'vnpay' }),
      });
      const co3 = (await co3Res.json()) as {
        attemptId: string;
        providerRef: string;
        redirectUrl: string;
      };
      await fetch(co3.redirectUrl);
      const simCancelRes = await fetch(`${baseUrl}/vnpay-sim/paymentv2/action`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vnpTxnRef: co3.providerRef, action: 'cancel', bankCode: 'NCB' }),
      });
      expect(simCancelRes.status).toBe(303);
      const [simAfterCancel] = await db
        .select()
        .from(paymentsVnpaySimTransactions)
        .where(eq(paymentsVnpaySimTransactions.vnpTxnRef, co3.providerRef));
      expect(simAfterCancel?.lastIpnRspCode).toBe('00');
      const [bookingAfterCancel] = await db
        .select()
        .from(bookingBookings)
        .where(eq(bookingBookings.id, hold.id));
      expect(bookingAfterCancel?.status).toBe('payment_pending');

      // Now confirm `excHold` via 5x concurrent IPNs (AC3) -> all return 200 with RspCode '00' or '02', 1 confirmation, 1 ledger
      const okIpnQuery = signVnpayQueryParams(
        {
          vnp_TmnCode: 'STGVNPAY01',
          vnp_Amount: '100000000',
          vnp_TransactionNo: '777888',
          vnp_ResponseCode: '00',
          vnp_TransactionStatus: '00',
          vnp_PayDate: '20261205093500',
          vnp_TxnRef: coExc.providerRef,
        },
        VNPAY_FIXED_TEST_SECRET,
      ).queryString;
      const concurrentResponses = await Promise.all(
        Array.from({ length: 5 }, () => fetch(`${baseUrl}/webhooks/vnpay/ipn?${okIpnQuery}`)),
      );
      const rspCodes: string[] = [];
      for (const r of concurrentResponses) {
        expect(r.status).toBe(200);
        const body = (await r.json()) as { RspCode: string };
        expect(['00', '02']).toContain(body.RspCode);
        rspCodes.push(body.RspCode);
      }
      expect(rspCodes).toContain('00');

      const dedupeKey = `${coExc.providerRef}:777888:00:20261205093500`;
      const inboxRows = await db
        .select()
        .from(inboxMessages)
        .where(eq(inboxMessages.providerEventId, dedupeKey));
      expect(inboxRows).toHaveLength(1);

      const ledgerEntries = await db
        .select()
        .from(financeJournalEntries)
        .where(eq(financeJournalEntries.sourceId, coExc.attemptId));
      expect(ledgerEntries).toHaveLength(1);

      // Repeat after confirmation -> RspCode '02'
      const repeatAfterRes = await fetch(`${baseUrl}/webhooks/vnpay/ipn?${okIpnQuery}`);
      expect(await repeatAfterRes.json()).toEqual({
        RspCode: '02',
        Message: 'Order already confirmed',
      });

      // Mark simulator settled for coExc so querydr reconciliation & refund both succeed cleanly
      await db
        .insert(paymentsVnpaySimTransactions)
        .values({
          vnpTxnRef: coExc.providerRef,
          vnpTmnCode: 'STGVNPAY01',
          vnpAmount: 100_000_000n,
          vnpCurrCode: 'VND',
          vnpOrderInfo: 'Confirm test',
          vnpOrderType: 'other',
          vnpLocale: 'vn',
          vnpReturnUrl: `${baseUrl}/payments/vnpay/return`,
          vnpIpAddr: '127.0.0.1',
          vnpCreateDate: '20261205093000',
          vnpExpireDate: '20261205094500',
          bankCode: 'NCB',
          vnpTransactionNo: '777888',
          vnpPayDate: '20261205093500',
          vnpResponseCode: '00',
          vnpTransactionStatus: '00',
        })
        .onConflictDoNothing();

      // Cancel confirmed booking -> executes VNPay refund -> retry with same refundId is idempotent at simulator (AC3 & Mutation e)
      const cancelConfirmed = await fetch(`${baseUrl}/bookings/${excHold.reference}/cancel`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: customerCookie,
          'Idempotency-Key': nextKey('cancel-vnpay'),
        },
      });
      expect(cancelConfirmed.status).toBe(200);
      await drainWorkers();

      const [refundRow] = await db
        .select()
        .from(paymentsRefunds)
        .where(eq(paymentsRefunds.bookingId, excHold.id));
      expect(refundRow?.status).toBe('succeeded');

      // Retry vnpayProvider.refund() with SAME refundId -> idempotent, still 1 simulator refund row (kills Mutation e)
      const retryRefOut = await vnpayProvider.refund({
        refundId: refundRow!.id,
        providerRef: coExc.providerRef,
        amountMinor: refundRow!.amountMinor,
        currency: 'VND',
        reason: 'customer_cancellation',
      });
      expect(retryRefOut.providerRefundRef).toBe(refundRow!.providerRefundRef);

      const simRefunds = await db
        .select()
        .from(paymentsVnpaySimRefunds)
        .where(eq(paymentsVnpaySimRefunds.vnpTxnRef, coExc.providerRef));
      expect(simRefunds).toHaveLength(1);

      const reconRes = await adminPost<ReconciliationRunDetailDto>('/admin/reconciliation/runs', {
        reason: 'vnpay-ac2-ac3',
      });
      expect(reconRes.status).toBe(200);
      expect(reconRes.body.findings).toEqual([]);
      expect(reconRes.body.run.status).toBe('ok');
    });

    it('AC5: recovers lost IPN when simulator records success but never delivers IPN via querydr reconciliation', async () => {
      const lostHold = await createHold();
      const coRes = await fetch(`${baseUrl}/bookings/${lostHold.reference}/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: customerCookie,
          'Idempotency-Key': nextKey('co-lost-ipn'),
        },
        body: JSON.stringify({ provider: 'vnpay' }),
      });
      expect(coRes.status).toBe(200);
      const co = (await coRes.json()) as {
        attemptId: string;
        providerRef: string;
        redirectUrl: string;
      };

      // Open simulator page, then mark settled directly in simulator WITHOUT delivering IPN (delayed / lost IPN)
      expect((await fetch(co.redirectUrl)).status).toBe(200);
      const actionRes = await fetch(`${baseUrl}/vnpay-sim/paymentv2/action`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vnpTxnRef: co.providerRef,
          action: 'delayed_ipn_3m',
          bankCode: 'NCB',
        }),
      });
      expect(actionRes.status).toBe(303);

      // Booking is still payment_pending because IPN never arrived
      const [pendingBooking] = await db
        .select()
        .from(bookingBookings)
        .where(eq(bookingBookings.id, lostHold.id));
      expect(pendingBooking?.status).toBe('payment_pending');

      // Reconcile pending via querydr confirms it cleanly
      const rec = await paymentsService.reconcilePending({ staleAfterMinutes: 0 });
      expect(rec.resolvedCount).toBe(1);
      await drainWorkers();

      const [confirmedBooking] = await db
        .select()
        .from(bookingBookings)
        .where(eq(bookingBookings.id, lostHold.id));
      expect(confirmedBooking?.status).toBe('confirmed');

      const [vnpTx] = await db
        .select()
        .from(paymentsVnpayTransactions)
        .where(eq(paymentsVnpayTransactions.vnpTxnRef, co.providerRef));
      expect(vnpTx?.lastQuerydrPayload?.['vnp_TransactionStatus']).toBe('00');

      const reconRes = await adminPost<ReconciliationRunDetailDto>('/admin/reconciliation/runs', {
        reason: 'vnpay-ac5-lost-ipn',
      });
      expect(reconRes.status).toBe(200);
      expect(reconRes.body.findings).toEqual([]);
      expect(reconRes.body.run.status).toBe('ok');
    });

    it('AC6: enforces production guards (404 + no VnpaySimModule, rejects non-HTTPS/simulator URLs)', async () => {
      // Production URL validator rejects http://, localhost, and /vnpay-sim
      expect(() =>
        assertValidVnpayProductionUrls(
          'http://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
          'https://pay.vnpay.vn/merchant_webapi/api/transaction',
        ),
      ).toThrow(/HTTPS/);
      expect(() =>
        assertValidVnpayProductionUrls(
          'https://staging.example.com/vnpay-sim/paymentv2/vpcpay.html',
          'https://pay.vnpay.vn/merchant_webapi/api/transaction',
        ),
      ).toThrow(/simulator/i);
      expect(() =>
        assertValidVnpayProductionUrls(
          'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
          'https://localhost/merchant_webapi/api/transaction',
        ),
      ).toThrow(/simulator/i);
      expect(() =>
        assertValidVnpayProductionUrls(
          'https://pay.vnpay.vn/vpcpay.html',
          'https://merchant.vnpay.vn/merchant_webapi/api/transaction',
        ),
      ).not.toThrow();

      // Dynamic AppModule boot under APP_ENV=production excludes VnpaySimModule completely (no module + 404)
      // AND VnpayPaymentProvider.onModuleInit refuses simulator URLs in production!
      const savedEnv = { ...process.env };
      try {
        process.env['APP_ENV'] = 'production';
        process.env['NODE_ENV'] = 'production';
        process.env['MOCK_PAYMENT_ENABLED'] = 'false';
        process.env['ALLOW_PROD_MIGRATE'] = '1';
        process.env['PUBLIC_BASE_URL'] = 'https://ota.example.com';
        process.env['AUTH_TRUSTED_ORIGINS'] = 'https://ota.example.com';
        process.env['SMTP_HOST'] = '127.0.0.1';
        process.env['SMTP_PORT'] = '2525';
        process.env['MAIL_FROM'] = 'no-reply@ota.example.com';

        vi.resetModules();
        const { AppModule: ProdAppModule } = await import('../../app.module.js');
        const { configureApp: configureProdApp } = await import('../../app.setup.js');
        const { EMAIL_SENDER: IDENTITY_EMAIL_SENDER } = await import('../identity/index.js');
        const { VnpaySimService } = await import('../vnpay-sim/index.js');

        // 1) Simulator URLs stored in DB MUST cause production boot to refuse
        const simUrlMod = await Test.createTestingModule({
          imports: [ProdAppModule],
        })
          .overrideProvider(IDENTITY_EMAIL_SENDER)
          .useValue({
            sendVerificationEmail: () => Promise.resolve(),
            sendResetPasswordEmail: () => Promise.resolve(),
          })
          .compile();
        const simUrlApp = simUrlMod.createNestApplication({ bodyParser: false });
        await expect(simUrlApp.init()).rejects.toThrow(/APP_ENV=production/);
        await simUrlApp.close().catch(() => undefined);

        // 2) Update VNPay settings to valid HTTPS live URLs -> production boots cleanly without VnpaySimModule (404 + no module)
        process.env['APP_ENV'] = 'test';
        process.env['NODE_ENV'] = 'test';
        await adminPut('/admin/settings/providers/vnpay', {
          enabled: true,
          displayOrder: 1,
          environment: 'production',
          config: {
            label: 'VNPay Production',
            tmnCode: 'PRODVNPAY01',
            paymentUrl: 'https://pay.vnpay.vn/vpcpay.html',
            apiUrl: 'https://merchant.vnpay.vn/merchant_webapi/api/transaction',
          },
          secret: VNPAY_FIXED_TEST_SECRET,
          reason: 'Set live HTTPS URLs for prod guard verification',
        });

        process.env['APP_ENV'] = 'production';
        process.env['NODE_ENV'] = 'production';
        const prodMod = await Test.createTestingModule({
          imports: [ProdAppModule],
        })
          .overrideProvider(IDENTITY_EMAIL_SENDER)
          .useValue({
            sendVerificationEmail: () => Promise.resolve(),
            sendResetPasswordEmail: () => Promise.resolve(),
          })
          .compile();

        const prodApp = prodMod.createNestApplication({ bodyParser: false });
        const silentLogger = createPinoLogger({
          destination: new Writable({
            write(_c, _e, cb) {
              cb();
            },
          }),
          level: 'silent',
        });
        configureProdApp(prodApp, { logger: silentLogger });
        await prodApp.init();
        await prodApp.listen(0, '127.0.0.1');
        try {
          // VnpaySimService MUST NOT exist in the production DI container
          expect(() => prodApp.get(VnpaySimService)).toThrow();
          const prodUrl = await prodApp.getUrl();
          const simPageRes = await fetch(`${prodUrl}/vnpay-sim/paymentv2/vpcpay.html`);
          expect(simPageRes.status).toBe(404);
          const simApiRes = await fetch(`${prodUrl}/vnpay-sim/merchant_webapi/api/transaction`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          });
          expect(simApiRes.status).toBe(404);
        } finally {
          await prodApp.close().catch(() => undefined);
        }
      } finally {
        vi.resetModules();
        process.env = savedEnv;
      }
    });
  });
});
