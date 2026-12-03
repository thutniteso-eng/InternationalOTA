#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const BASE_URL = (process.env['BASE_URL'] ?? 'http://localhost:3000').replace(/\/+$/, '');
const MAILPIT_URL = (process.env['MAILPIT_URL'] ?? 'http://localhost:8025').replace(/\/+$/, '');
const BASIC_USER = process.env['BASIC_AUTH_USER'] ?? process.env['STAGING_BASIC_AUTH_USER'] ?? '';
const BASIC_PASS =
  process.env['BASIC_AUTH_PASS'] ?? process.env['STAGING_BASIC_AUTH_PASSWORD'] ?? '';
const ADMIN_EMAIL = process.env['ADMIN_EMAIL'] ?? 'admin@internationalota.test';
const ADMIN_PASSWORD = process.env['ADMIN_PASSWORD'] ?? 'AdminPass123!';
const EXTRA_COOKIE_ORIGIN = process.env['API_BASE_URL']?.replace(/\/+$/, '') ?? '';

const runId = randomUUID().slice(0, 8);
const idemSeq = { n: 0 };
const nextKey = (prefix) => `e2e-r3-${runId}-${prefix}-${++idemSeq.n}`;

function makeBasicHeaders(targetUrl) {
  const headers = {};
  if (BASIC_USER && BASIC_PASS && targetUrl.startsWith(BASE_URL)) {
    const token = Buffer.from(`${BASIC_USER}:${BASIC_PASS}`, 'utf8').toString('base64');
    headers['Authorization'] = `Basic ${token}`;
  }
  return headers;
}

function createCookieSession() {
  const cookies = new Map();

  return async function http(url, init = {}) {
    const reqHeaders = new Headers(init.headers ?? {});
    for (const [k, v] of Object.entries(makeBasicHeaders(url))) {
      if (!reqHeaders.has(k)) reqHeaders.set(k, v);
    }
    if (cookies.size > 0 && !reqHeaders.has('Cookie')) {
      reqHeaders.set(
        'Cookie',
        Array.from(cookies.entries())
          .map(([k, v]) => `${k}=${v}`)
          .join('; '),
      );
    }
    const res = await fetch(url, { ...init, headers: reqHeaders });
    const setCookies =
      typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const sc of setCookies) {
      const pair = sc.split(';')[0];
      const eqIdx = pair.indexOf('=');
      if (eqIdx > 0) {
        cookies.set(pair.slice(0, eqIdx).trim(), pair.slice(eqIdx + 1).trim());
      }
    }
    return res;
  };
}

async function httpJson(http, url, init = {}) {
  const res = await http(url, init);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, ok: res.ok, body: json };
}

async function pollUntil(label, fn, timeoutMs = 20_000, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

function addUtcDays(dateStr, days) {
  const dt = new Date(`${dateStr}T00:00:00.000Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function todayVnDate() {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(new Date());
}

async function listMailpitMessages() {
  const mailHeaders = makeBasicHeaders(MAILPIT_URL);
  const res = await fetch(`${MAILPIT_URL}/api/v1/messages?limit=50`, { headers: mailHeaders });
  assert.equal(res.status, 200, `Mailpit list failed: ${res.status}`);
  return res.json();
}

async function getMailpitMessage(id) {
  const mailHeaders = makeBasicHeaders(MAILPIT_URL);
  const res = await fetch(`${MAILPIT_URL}/api/v1/message/${encodeURIComponent(id)}`, {
    headers: mailHeaders,
  });
  assert.equal(res.status, 200, `Mailpit detail failed: ${res.status}`);
  return res.json();
}

async function main() {
  console.log(`[e2e-admin-catalog] Target BASE_URL=${BASE_URL} MAILPIT_URL=${MAILPIT_URL}`);
  const adminHttp = createCookieSession();

  // 1. Admin sign-in
  const signInAdmin = await httpJson(adminHttp, `${BASE_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  assert.equal(
    signInAdmin.status,
    200,
    `Admin sign-in (${ADMIN_EMAIL}) failed: ${signInAdmin.status} ${JSON.stringify(signInAdmin.body)}`,
  );

  const dashCheck = await httpJson(adminHttp, `${BASE_URL}/api/admin/dashboard`);
  assert.equal(
    dashCheck.status,
    200,
    `Admin dashboard denied (${dashCheck.status}); ensure ${ADMIN_EMAIL} has admin role`,
  );
  console.log('[e2e-admin-catalog] Admin authenticated');

  // 2. Find or create supplier "Biển Xanh Tours (Demo)"
  const supplierName = 'Biển Xanh Tours (Demo)';
  const supListRes = await httpJson(
    adminHttp,
    `${BASE_URL}/api/admin/suppliers?q=${encodeURIComponent(supplierName)}`,
  );
  assert.equal(supListRes.status, 200, 'list suppliers failed');
  let supplier = (supListRes.body.items ?? []).find((s) => s.name === supplierName);
  if (!supplier) {
    const supCreateRes = await httpJson(adminHttp, `${BASE_URL}/api/admin/suppliers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': nextKey('sup') },
      body: JSON.stringify({
        name: supplierName,
        legalName: 'Công ty TNHH Du lịch Biển Xanh Phú Quốc (Demo)',
        countryAlpha2: 'VN',
        contactEmail: 'ops@bienxanh.demo.invalid',
        contactPhone: '+842970001234',
        reason: 'R-3 E2E catalog verification',
      }),
    });
    assert.equal(
      supCreateRes.status,
      201,
      `create supplier failed: ${JSON.stringify(supCreateRes.body)}`,
    );
    supplier = supCreateRes.body;
    console.log(`[e2e-admin-catalog] Created supplier id=${supplier.id} name="${supplier.name}"`);
  } else {
    console.log(
      `[e2e-admin-catalog] Reusing existing supplier id=${supplier.id} name="${supplier.name}"`,
    );
  }

  // 3. Create or reuse draft tour "Lặn ngắm san hô Hòn Móng Tay (Demo)"
  const tourTitleVi = 'Lặn ngắm san hô Hòn Móng Tay (Demo)';
  const tourTitleEn = 'Hon Mong Tay Coral Snorkeling (Demo)';
  const desiredSlugVi = 'lan-ngam-san-ho-hon-mong-tay-demo';
  const desiredSlugEn = 'hon-mong-tay-coral-snorkeling-demo';

  const existingToursRes = await httpJson(
    adminHttp,
    `${BASE_URL}/api/admin/products?q=${encodeURIComponent('Hòn Móng Tay')}&limit=20`,
  );
  assert.equal(existingToursRes.status, 200);
  let product = (existingToursRes.body.items ?? []).find(
    (p) => p.slugVi === desiredSlugVi || p.titleVi === tourTitleVi,
  );

  if (!product) {
    const createProdRes = await httpJson(adminHttp, `${BASE_URL}/api/admin/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': nextKey('prod') },
      body: JSON.stringify({
        supplierId: supplier.id,
        kind: 'tour',
        countryAlpha2: 'VN',
        region: 'An Thới, Phú Quốc',
        location: { lat: 9.914, lng: 104.017 },
        timeZone: 'Asia/Ho_Chi_Minh',
        durationMinutes: 480,
        meetingPointNote: 'Cảng An Thới — Quầy đón khách Biển Xanh',
        reason: 'R-3 E2E tour creation',
      }),
    });
    assert.equal(
      createProdRes.status,
      201,
      `create product failed: ${JSON.stringify(createProdRes.body)}`,
    );
    product = createProdRes.body;
    console.log(`[e2e-admin-catalog] Created draft product id=${product.id}`);
  } else {
    console.log(
      `[e2e-admin-catalog] Reusing existing product id=${product.id} status=${product.status}`,
    );
  }

  // 4. Check slugify & save vi + en translations
  const slugifyRes = await httpJson(
    adminHttp,
    `${BASE_URL}/api/admin/slugify?text=${encodeURIComponent(tourTitleVi)}&locale=vi&productId=${encodeURIComponent(product.id)}`,
  );
  assert.equal(slugifyRes.status, 200);
  assert.equal(slugifyRes.body.available, true, `slug ${slugifyRes.body.slug} not available`);

  const trVi = await httpJson(
    adminHttp,
    `${BASE_URL}/api/admin/products/${product.id}/translations/vi`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': nextKey('tr-vi') },
      body: JSON.stringify({
        title: tourTitleVi,
        slug: desiredSlugVi,
        summary: 'Lặn ngắm rạn san hô tự nhiên và tắm biển Hòn Móng Tay trong ngày.',
        description:
          'Hành trình cano cao tốc từ cảng An Thới đến Hòn Móng Tay — Hòn Gầm Ghì, kèm trang bị lặn ống thở và bữa trưa hải sản trên tàu.',
        highlights: ['Rạn san hô tự nhiên Hòn Gầm Ghì', 'Bữa trưa hải sản trên đảo'],
        inclusions: ['Cano cao tốc', 'Kính lặn & áo phao', 'Hướng dẫn viên bản địa'],
        exclusions: ['Chi phí cá nhân ngoài chương trình'],
        reason: 'R-3 E2E vi content',
      }),
    },
  );
  assert.equal(trVi.status, 200, `vi translation failed: ${JSON.stringify(trVi.body)}`);

  const trEn = await httpJson(
    adminHttp,
    `${BASE_URL}/api/admin/products/${product.id}/translations/en`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': nextKey('tr-en') },
      body: JSON.stringify({
        title: tourTitleEn,
        slug: desiredSlugEn,
        summary: 'Full-day snorkeling excursion at Hon Mong Tay and Gam Ghi coral reefs.',
        description:
          'Speedboat departure from An Thoi Harbor with snorkeling equipment and fresh island lunch included.',
        highlights: ['Natural coral reefs at Gam Ghi', 'Beachside seafood lunch'],
        inclusions: ['Speedboat transfer', 'Snorkel mask & life vest', 'Local guide'],
        exclusions: ['Personal expenses'],
        reason: 'R-3 E2E en content',
      }),
    },
  );
  assert.equal(trEn.status, 200, `en translation failed: ${JSON.stringify(trEn.body)}`);

  // 5. Replace 1 https image
  const imgRes = await httpJson(adminHttp, `${BASE_URL}/api/admin/products/${product.id}/images`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': nextKey('img') },
    body: JSON.stringify({
      images: [
        {
          url: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=1200',
          alt: { vi: 'Biển xanh Hòn Móng Tay', en: 'Hon Mong Tay turquoise lagoon' },
        },
      ],
      reason: 'R-3 E2E cover photo',
    }),
  });
  assert.equal(imgRes.status, 200, `images replace failed: ${JSON.stringify(imgRes.body)}`);

  // 6. Create price list 890,000 / 590,000 / 0
  const todayVn = todayVnDate();
  const priceRes = await httpJson(
    adminHttp,
    `${BASE_URL}/api/admin/pricing/products/${product.id}/price-lists`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': nextKey('price') },
      body: JSON.stringify({
        currency: 'VND',
        validFrom: todayVn,
        items: [
          { paxType: 'adult', amountMinor: '890000', minAge: 10, maxAge: null, occupiesSeat: true },
          { paxType: 'child', amountMinor: '590000', minAge: 5, maxAge: 9, occupiesSeat: true },
          { paxType: 'infant', amountMinor: '0', minAge: 0, maxAge: 4, occupiesSeat: false },
        ],
        reason: 'R-3 E2E pricing',
      }),
    },
  );
  assert.equal(priceRes.status, 201, `price list failed: ${JSON.stringify(priceRes.body)}`);

  // 7. Create cancellation policy 48h=100%, 24h=50%, 0h=0%
  const policyRes = await httpJson(
    adminHttp,
    `${BASE_URL}/api/admin/pricing/products/${product.id}/cancellation-policies`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': nextKey('policy') },
      body: JSON.stringify({
        rules: [
          { hoursBeforeStart: 48, refundPercent: 100 },
          { hoursBeforeStart: 24, refundPercent: 50 },
          { hoursBeforeStart: 0, refundPercent: 0 },
        ],
        weatherClause: 'Hoàn 100% nếu cảng vụ Phú Quốc cấm tàu xuất bến do thời tiết xấu.',
        reason: 'R-3 E2E cancellation policy',
      }),
    },
  );
  assert.equal(policyRes.status, 201, `policy failed: ${JSON.stringify(policyRes.body)}`);

  // 8. Preview + Generate 30 days departures (08:00, cap 20)
  const fromDate = addUtcDays(todayVn, 3);
  const toDate = addUtcDays(todayVn, 32);
  const previewRes = await httpJson(
    adminHttp,
    `${BASE_URL}/api/admin/products/${product.id}/departures/preview`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fromDate,
        toDate,
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        localTimes: ['08:00'],
      }),
    },
  );
  assert.equal(previewRes.status, 200, `preview failed: ${JSON.stringify(previewRes.body)}`);
  assert.equal(previewRes.body.toCreate + previewRes.body.toSkip, 30);
  assert.ok(previewRes.body.sample.length <= 10);
  console.log(
    `[e2e-admin-catalog] Departures preview: toCreate=${previewRes.body.toCreate} toSkip=${previewRes.body.toSkip}`,
  );

  const genRes = await httpJson(
    adminHttp,
    `${BASE_URL}/api/admin/inventory/products/${product.id}/departures/generate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': nextKey('dep-gen') },
      body: JSON.stringify({
        fromDate,
        toDate,
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        localTimes: ['08:00'],
        capacity: 20,
        bookingCutoffMinutes: 60,
        reason: 'R-3 E2E initial departures',
      }),
    },
  );
  assert.equal(genRes.status, 200, `generate departures failed: ${JSON.stringify(genRes.body)}`);
  console.log(
    `[e2e-admin-catalog] Generated departures: created=${genRes.body.createdCount} skipped=${genRes.body.skippedCount}`,
  );

  // 9. Publish tour
  const publishRes = await httpJson(
    adminHttp,
    `${BASE_URL}/api/admin/products/${product.id}/publish`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': nextKey('publish') },
      body: JSON.stringify({ reason: 'R-3 E2E ready for sale' }),
    },
  );
  assert.equal(publishRes.status, 200, `publish failed: ${JSON.stringify(publishRes.body)}`);
  assert.equal(publishRes.body.status, 'published');

  const publicAllRes = await httpJson(
    adminHttp,
    `${BASE_URL}/api/catalog/products?locale=vi&limit=50`,
  );
  assert.equal(publicAllRes.status, 200);
  const publicTotal = (publicAllRes.body.items ?? []).length;
  console.log(`[e2e-admin-catalog] Public catalog tour count = ${publicTotal}`);

  // 10. Customer sign-up + Mailpit verify + sign-in + search "hon mong tay"
  const custHttp = createCookieSession();
  const legalCurRes = await httpJson(custHttp, `${BASE_URL}/api/public/legal/current?locale=vi`);
  assert.equal(legalCurRes.status, 200, `legal current failed: ${legalCurRes.status}`);
  const legalVersions = legalCurRes.body.versions;

  const custEmail = `e2e-r3-${runId}@example.com`;
  const custPassword = `DemoPass!${runId}`;
  const signUpCust = await httpJson(custHttp, `${BASE_URL}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
    body: JSON.stringify({
      email: custEmail,
      password: custPassword,
      name: 'Khách Hòn Móng Tay',
      locale: 'vi',
      acceptedDocs: { terms: legalVersions.terms, privacy: legalVersions.privacy },
    }),
  });
  assert.ok([200, 201].includes(signUpCust.status), `customer signup failed: ${signUpCust.status}`);

  const sendVerify = await httpJson(custHttp, `${BASE_URL}/api/auth/send-verification-email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
    body: JSON.stringify({ email: custEmail, callbackURL: '/vi' }),
  });
  assert.equal(sendVerify.status, 200, `send-verification-email failed: ${sendVerify.status}`);

  const verifyLink = await pollUntil('Mailpit customer verify email', async () => {
    const inbox = await listMailpitMessages();
    const meta = (inbox.messages ?? []).find((m) =>
      (m.To ?? []).some((to) => String(to.Address ?? '').toLowerCase() === custEmail.toLowerCase()),
    );
    if (!meta) return null;
    const msg = await getMailpitMessage(meta.ID);
    const bodyText = `${msg.Text ?? ''}\n${msg.HTML ?? ''}`;
    const match = /(https?:\/\/[^\s"'<>]+\/api\/auth\/verify-email[^\s"'<>]*)/.exec(bodyText);
    return match ? match[1].replace(/&amp;/g, '&') : null;
  });
  const parsedVerify = new URL(verifyLink);
  const verifyRes = await custHttp(`${BASE_URL}${parsedVerify.pathname}${parsedVerify.search}`, {
    redirect: 'manual',
  });
  assert.ok([200, 302, 303].includes(verifyRes.status));

  const signInCust = await httpJson(custHttp, `${BASE_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
    body: JSON.stringify({ email: custEmail, password: custPassword }),
  });
  assert.equal(signInCust.status, 200);

  const searchRes = await httpJson(
    custHttp,
    `${BASE_URL}/api/catalog/products?locale=vi&q=${encodeURIComponent('hon mong tay')}`,
  );
  assert.equal(searchRes.status, 200);
  const foundTour = (searchRes.body.items ?? []).find((t) => t.id === product.id);
  assert.ok(foundTour, 'Newly published tour not found in public search "hon mong tay"');
  console.log(`[e2e-admin-catalog] Customer search found slug=${foundTour.slug}`);

  // 11. Availability -> Quote 2 adults -> Hold -> Checkout via VNPay sim
  const availRes = await httpJson(
    custHttp,
    `${BASE_URL}/api/catalog/products/${product.id}/availability?from=${fromDate}&to=${addUtcDays(fromDate, 10)}`,
  );
  assert.equal(availRes.status, 200);
  const openDep = (availRes.body.items ?? []).find(
    (d) => d.status === 'available' && d.remaining >= 2,
  );
  assert.ok(openDep, 'No available departure with >= 2 seats found');

  const quoteRes = await httpJson(
    custHttp,
    `${BASE_URL}/api/catalog/products/${product.id}/quote?departureId=${openDep.id}&adult=2&child=0&infant=0&locale=vi`,
  );
  assert.equal(quoteRes.status, 200);
  assert.equal(quoteRes.body.totalAmountMinor, '1780000');

  const holdRes = await httpJson(custHttp, `${BASE_URL}/api/bookings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': nextKey('hold') },
    body: JSON.stringify({
      departureId: openDep.id,
      pax: { adult: 2, child: 0, infant: 0 },
      contact: {
        name: 'Khách Hòn Móng Tay',
        email: custEmail,
        phone: '+84901234567',
        locale: 'vi',
      },
      expectedSnapshotHash: quoteRes.body.snapshotHash,
      acceptedDocs: {
        terms: legalVersions.terms,
        privacy: legalVersions.privacy,
        cancellation_refund: legalVersions.cancellation_refund,
      },
    }),
  });
  assert.equal(holdRes.status, 201, `hold failed: ${JSON.stringify(holdRes.body)}`);
  const hold = holdRes.body;

  const checkoutRes = await httpJson(
    custHttp,
    `${BASE_URL}/api/bookings/${hold.reference}/checkout`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': nextKey('checkout') },
      body: JSON.stringify({
        provider: 'vnpay',
        returnUrl: `/vi/bookings/${hold.reference}/return`,
      }),
    },
  );
  assert.equal(checkoutRes.status, 200, `checkout failed: ${JSON.stringify(checkoutRes.body)}`);
  const checkout = checkoutRes.body;
  assert.equal(checkout.provider, 'vnpay');

  // Resolve simulator URL cleanly against EXTRA_COOKIE_ORIGIN or BASE_URL or checkout.redirectUrl
  const simTargetUrl = new URL(checkout.redirectUrl, EXTRA_COOKIE_ORIGIN || BASE_URL);
  const simPageRes = await custHttp(simTargetUrl.toString());
  assert.equal(simPageRes.status, 200, `VNPay simulator page returned ${simPageRes.status}`);

  const simPayRes = await custHttp(`${simTargetUrl.origin}/vnpay-sim/paymentv2/action`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      vnpTxnRef: checkout.providerRef,
      action: 'pay',
      bankCode: 'NCB',
    }),
  });
  assert.equal(simPayRes.status, 303, `VNPay simulator pay action returned ${simPayRes.status}`);

  const confirmedBooking = await pollUntil('booking confirmed after VNPay sim', async () => {
    const res = await httpJson(custHttp, `${BASE_URL}/api/bookings/${hold.reference}`);
    return res.ok && res.body?.status === 'confirmed' ? res.body : null;
  });
  console.log(
    `[e2e-admin-catalog] Booking confirmed ref=${confirmedBooking.reference} total=${confirmedBooking.totalAmountMinor} VND via vnpay`,
  );

  // 12. Verify /api/admin/audit records
  const auditRes = await httpJson(adminHttp, `${BASE_URL}/api/admin/audit?limit=100`);
  assert.equal(auditRes.status, 200, `GET /api/admin/audit failed: ${auditRes.status}`);
  const recordedActions = new Set((auditRes.body.items ?? []).map((a) => a.action));
  for (const requiredAction of [
    'product_create',
    'product_translation_upsert',
    'product_images_replace',
    'price_list_create',
    'policy_create',
    'departures_generate',
    'product_publish',
  ]) {
    assert.ok(
      recordedActions.has(requiredAction),
      `Expected ops.admin_audit action ${requiredAction} not returned by GET /api/admin/audit`,
    );
  }
  console.log(
    `[e2e-admin-catalog] PASS — supplier="${supplier.name}", tour="${tourTitleVi}" (${product.id}), publicTotal=${publicTotal}, booking=${confirmedBooking.reference}, auditVerified=true`,
  );
}

main().catch((err) => {
  console.error('[e2e-admin-catalog] FAILED:', err);
  process.exit(1);
});
