import { randomUUID } from 'node:crypto';
import {
  type DatabaseClient,
  eq,
  paymentsVnpayRefundRequests,
  paymentsVnpayTransactions,
  sql,
} from '@internationalota/db';
import { resolveAppEnv } from '@internationalota/shared';
import { Inject, Injectable, Logger, type OnModuleInit, Optional } from '@nestjs/common';
import { DRIZZLE_DB } from '../../database/database.module.js';
import type { WebhookVerificationResult } from '../messaging/index.js';
import { SettingsService } from '../settings/index.js';
import { paymentProviderNotConfiguredException } from './payments.errors.js';
import type {
  CreateCheckoutInput,
  CreateCheckoutOutput,
  CreateRefundInput,
  CreateRefundOutput,
  PaymentOutcome,
  PaymentProvider,
  PaymentVerificationResult,
} from './payments.types.js';
import {
  attemptIdToVnpTxnRef,
  buildQueryDrRequestHashData,
  buildRefundRequestHashData,
  buildVnpayOrderInfo,
  computeVnpayExpireDate,
  formatVnpayDateGmt7,
  hmacSha512Hex,
  sanitizeVnpayIpAddr,
  signVnpayQueryParams,
  stripVietnameseToAscii,
  toVnpayAmount,
  verifyMerchantApiResponseSignature,
  verifyVnpayQuerySignature,
  VNPAY_VERSION,
} from './vnpay-crypto.js';

export interface ResolvedVnpayCredentials {
  readonly configVersion: number;
  readonly environment: 'sandbox' | 'production';
  readonly tmnCode: string;
  readonly hashSecret: string;
  readonly paymentUrl: string;
  readonly apiUrl: string;
  readonly returnUrlOverride?: string;
}

const SIMULATOR_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);

function isSimulatorOrNonHttpsUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return true;
  }
  if (parsed.protocol !== 'https:') {
    return true;
  }
  const hostname = parsed.hostname.toLowerCase();
  if (SIMULATOR_HOSTNAMES.has(hostname) || hostname.endsWith('.local')) {
    return true;
  }
  if (parsed.pathname.includes('/vnpay-sim')) {
    return true;
  }
  return false;
}

export function assertValidVnpayProductionUrls(paymentUrl: string, apiUrl: string): void {
  if (!paymentUrl || isSimulatorOrNonHttpsUrl(paymentUrl)) {
    throw new Error(
      `Refusing VNPay configuration in APP_ENV=production: paymentUrl ("${paymentUrl}") must use HTTPS and cannot target a simulator or local host.`,
    );
  }
  if (!apiUrl || isSimulatorOrNonHttpsUrl(apiUrl)) {
    throw new Error(
      `Refusing VNPay configuration in APP_ENV=production: apiUrl ("${apiUrl}") must use HTTPS and cannot target a simulator or local host.`,
    );
  }
}

function readConfigString(config: Readonly<Record<string, unknown>>, key: string): string {
  const val = config[key];
  return typeof val === 'string' ? val.trim() : '';
}

export interface ParsedVnpayIpnFields {
  readonly vnpTxnRef: string;
  readonly vnpTransactionNo: string;
  readonly vnpResponseCode: string;
  readonly vnpTransactionStatus: string;
  readonly vnpPayDate: string;
  readonly vnpAmount: bigint;
  readonly vnpTmnCode: string;
  readonly dedupeKey: string;
  readonly outcome: PaymentOutcome;
}

@Injectable()
export class VnpayPaymentProvider implements PaymentProvider, OnModuleInit {
  readonly provider = 'vnpay';
  readonly webhookSlug = 'vnpay';
  private readonly logger = new Logger(VnpayPaymentProvider.name);

  constructor(
    @Inject(DRIZZLE_DB) private readonly db: DatabaseClient,
    @Optional() private readonly settingsService?: SettingsService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (resolveAppEnv() !== 'production' || !this.settingsService) {
      return;
    }
    const creds = await this.settingsService.resolveProviderCredentials('vnpay');
    if (!creds) {
      return;
    }
    const enabledProviders = await this.settingsService.getEnabledPaymentProviders();
    const isEnabled = enabledProviders.some((p) => p.provider === 'vnpay');
    const paymentUrl = readConfigString(creds.config, 'paymentUrl');
    const apiUrl = readConfigString(creds.config, 'apiUrl');
    if (isEnabled || paymentUrl.length > 0 || apiUrl.length > 0) {
      assertValidVnpayProductionUrls(paymentUrl, apiUrl);
    }
  }

  getConfigSnapshot(): Record<string, unknown> {
    return {
      provider: this.provider,
      webhookSlug: this.webhookSlug,
      protocolVersion: VNPAY_VERSION,
    };
  }

  async resolveCredentials(): Promise<ResolvedVnpayCredentials | null> {
    if (!this.settingsService) {
      return null;
    }
    const creds = await this.settingsService.resolveProviderCredentials('vnpay');
    if (!creds || !creds.secret) {
      return null;
    }
    const tmnCode = readConfigString(creds.config, 'tmnCode');
    const paymentUrl = readConfigString(creds.config, 'paymentUrl');
    const apiUrl = readConfigString(creds.config, 'apiUrl');
    const returnUrlOverride = readConfigString(creds.config, 'returnUrl');

    if (!tmnCode || !paymentUrl || !apiUrl) {
      return null;
    }

    if (resolveAppEnv() === 'production') {
      assertValidVnpayProductionUrls(paymentUrl, apiUrl);
    }

    return {
      configVersion: creds.configVersion,
      environment: creds.environment,
      tmnCode,
      hashSecret: creds.secret,
      paymentUrl,
      apiUrl,
      ...(returnUrlOverride ? { returnUrlOverride } : {}),
    };
  }

  private async requireCredentials(): Promise<ResolvedVnpayCredentials> {
    const creds = await this.resolveCredentials();
    if (!creds) {
      throw paymentProviderNotConfiguredException(this.provider);
    }
    return creds;
  }

  private resolveMerchantReturnUrl(creds: ResolvedVnpayCredentials): string {
    if (creds.returnUrlOverride) {
      return creds.returnUrlOverride;
    }
    const publicBase = process.env['PUBLIC_BASE_URL']?.trim();
    if (publicBase) {
      return `${publicBase.replace(/\/$/, '')}/payments/vnpay/return`;
    }
    try {
      const parsed = new URL(creds.paymentUrl);
      return `${parsed.origin}/payments/vnpay/return`;
    } catch {
      const localPort = process.env['API_PORT'] ?? '4000';
      return `http://127.0.0.1:${localPort}/payments/vnpay/return`;
    }
  }

  private resolveInternalFetchUrl(rawApiUrl: string): string {
    const trimmed = rawApiUrl.trim();
    const localPort = process.env['API_PORT'] ?? '4000';
    if (trimmed.startsWith('/')) {
      return `http://127.0.0.1:${localPort}${trimmed}`;
    }
    if (resolveAppEnv() !== 'production') {
      try {
        const parsed = new URL(trimmed);
        const isLoopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname);
        const publicBase = process.env['PUBLIC_BASE_URL']?.trim();
        const isOwnPublicHost = publicBase ? parsed.origin === new URL(publicBase).origin : false;
        if (!isLoopback && isOwnPublicHost && parsed.pathname.startsWith('/vnpay-sim')) {
          return `http://127.0.0.1:${localPort}${parsed.pathname}${parsed.search}`;
        }
      } catch {
        // Use trimmed URL verbatim
      }
    }
    return trimmed;
  }

  async createCheckout(input: CreateCheckoutInput): Promise<CreateCheckoutOutput> {
    const creds = await this.requireCredentials();
    if (input.currency.trim() !== 'VND') {
      throw paymentProviderNotConfiguredException(this.provider);
    }

    const vnpTxnRef = attemptIdToVnpTxnRef(input.attemptId);
    const now = input.createdAt ?? new Date();
    const vnpCreateDate = formatVnpayDateGmt7(now);
    const vnpExpireDate = formatVnpayDateGmt7(computeVnpayExpireDate(now, input.holdExpiresAt));
    const vnpAmount = toVnpayAmount(input.amountMinor, input.currency);
    const vnpLocale = input.locale.toLowerCase().startsWith('vi') ? 'vn' : 'en';
    const vnpOrderInfo = buildVnpayOrderInfo(input.bookingReference, input.tourTitle);
    const vnpIpAddr = sanitizeVnpayIpAddr(input.clientIp);
    const vnpReturnUrl = this.resolveMerchantReturnUrl(creds);

    const queryParams = {
      vnp_Version: VNPAY_VERSION,
      vnp_Command: 'pay',
      vnp_TmnCode: creds.tmnCode,
      vnp_Amount: vnpAmount.toString(),
      vnp_CurrCode: 'VND',
      vnp_TxnRef: vnpTxnRef,
      vnp_OrderInfo: vnpOrderInfo,
      vnp_OrderType: 'other',
      vnp_Locale: vnpLocale,
      vnp_ReturnUrl: vnpReturnUrl,
      vnp_IpAddr: vnpIpAddr,
      vnp_CreateDate: vnpCreateDate,
      vnp_ExpireDate: vnpExpireDate,
    };

    const signed = signVnpayQueryParams(queryParams, creds.hashSecret);
    const separator = creds.paymentUrl.includes('?') ? '&' : '?';
    const redirectUrl = `${creds.paymentUrl}${separator}${signed.queryString}`;

    await this.db
      .insert(paymentsVnpayTransactions)
      .values({
        attemptId: input.attemptId,
        vnpTxnRef,
        bookingReference: input.bookingReference,
        amountMinor: input.amountMinor,
        currency: 'VND',
        vnpCreateDate,
        vnpExpireDate,
        vnpOrderInfo,
      })
      .onConflictDoNothing();

    return {
      providerRef: vnpTxnRef,
      redirectUrl,
    };
  }

  /**
   * Verifies VNPay GET query signature (for both IPN and Return URL).
   * Rejects tampered signatures, invalid/missing hashes, or unconfigured VNPay credentials.
   */
  async verifyQuerySignature(params: Readonly<Record<string, string>>): Promise<boolean> {
    const creds = await this.resolveCredentials();
    if (!creds) {
      return false;
    }
    return verifyVnpayQuerySignature(params, creds.hashSecret);
  }

  parseVerifiedIpnFields(params: Readonly<Record<string, string>>): ParsedVnpayIpnFields | null {
    const vnpTxnRef = (params['vnp_TxnRef'] ?? '').trim();
    const vnpTransactionNo = (params['vnp_TransactionNo'] ?? '').trim();
    const vnpResponseCode = (params['vnp_ResponseCode'] ?? '').trim();
    const vnpTransactionStatus = (params['vnp_TransactionStatus'] ?? '').trim();
    const vnpPayDate = (params['vnp_PayDate'] ?? '').trim();
    const vnpTmnCode = (params['vnp_TmnCode'] ?? '').trim();
    const rawAmount = (params['vnp_Amount'] ?? '').trim();

    if (!vnpTxnRef || !vnpResponseCode || !/^\d+$/.test(rawAmount)) {
      return null;
    }

    const vnpAmount = BigInt(rawAmount);
    // Strict VNPay success rule: BOTH vnp_ResponseCode === '00' AND vnp_TransactionStatus === '00'
    const outcome: PaymentOutcome =
      vnpResponseCode === '00' && vnpTransactionStatus === '00' ? 'succeeded' : 'failed';

    const dedupeKey = `${vnpTxnRef}:${vnpTransactionNo}:${vnpResponseCode}:${vnpPayDate}`;

    return {
      vnpTxnRef,
      vnpTransactionNo,
      vnpResponseCode,
      vnpTransactionStatus,
      vnpPayDate,
      vnpAmount,
      vnpTmnCode,
      dedupeKey,
      outcome,
    };
  }

  async recordIpnObservation(fields: ParsedVnpayIpnFields): Promise<void> {
    await this.db
      .update(paymentsVnpayTransactions)
      .set({
        ...(fields.vnpTransactionNo ? { lastTransactionNo: fields.vnpTransactionNo } : {}),
        ...(fields.vnpPayDate ? { lastPayDate: fields.vnpPayDate } : {}),
        lastResponseCode: fields.vnpResponseCode,
        ...(fields.vnpTransactionStatus
          ? { lastTransactionStatus: fields.vnpTransactionStatus }
          : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(paymentsVnpayTransactions.vnpTxnRef, fields.vnpTxnRef));
  }

  /**
   * Executes VNPay `querydr` by `vnp_TxnRef` and persists the result in `payments.vnpay_transactions`.
   */
  async executeQueryDr(vnpTxnRef: string): Promise<Record<string, unknown> | null> {
    const creds = await this.resolveCredentials();
    if (!creds) {
      return null;
    }

    const [txRow] = await this.db
      .select()
      .from(paymentsVnpayTransactions)
      .where(eq(paymentsVnpayTransactions.vnpTxnRef, vnpTxnRef))
      .limit(1);

    const now = new Date();
    const vnpRequestId = randomUUID().replace(/-/g, '');
    const vnpTransactionDate = txRow?.vnpCreateDate ?? formatVnpayDateGmt7(now);
    const vnpCreateDate = formatVnpayDateGmt7(now);
    const vnpIpAddr = '127.0.0.1';
    const vnpOrderInfo = `QueryDR ${vnpTxnRef}`;

    const requestBody = {
      vnp_RequestId: vnpRequestId,
      vnp_Version: VNPAY_VERSION,
      vnp_Command: 'querydr',
      vnp_TmnCode: creds.tmnCode,
      vnp_TxnRef: vnpTxnRef,
      vnp_TransactionDate: vnpTransactionDate,
      vnp_CreateDate: vnpCreateDate,
      vnp_IpAddr: vnpIpAddr,
      vnp_OrderInfo: vnpOrderInfo,
    };

    const hashData = buildQueryDrRequestHashData(requestBody);
    const signedBody = {
      ...requestBody,
      vnp_SecureHash: hmacSha512Hex(creds.hashSecret, hashData),
    };

    const targetUrl = this.resolveInternalFetchUrl(creds.apiUrl);
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(signedBody),
    });
    if (!res.ok) {
      throw new Error(`VNPay querydr HTTP error ${res.status}`);
    }
    const payload = (await res.json()) as Record<string, unknown>;

    if (typeof payload['vnp_SecureHash'] === 'string') {
      if (!verifyMerchantApiResponseSignature(payload, creds.hashSecret)) {
        throw new Error('Invalid VNPay querydr response signature');
      }
    }

    if (txRow) {
      const rspCode =
        typeof payload['vnp_ResponseCode'] === 'string' ? payload['vnp_ResponseCode'] : null;
      const txStatus =
        typeof payload['vnp_TransactionStatus'] === 'string'
          ? payload['vnp_TransactionStatus']
          : null;
      const txNo =
        typeof payload['vnp_TransactionNo'] === 'string'
          ? payload['vnp_TransactionNo']
          : typeof payload['vnp_TransactionNo'] === 'number'
            ? String(payload['vnp_TransactionNo'])
            : null;
      const payDate = typeof payload['vnp_PayDate'] === 'string' ? payload['vnp_PayDate'] : null;

      await this.db
        .update(paymentsVnpayTransactions)
        .set({
          ...(txNo ? { lastTransactionNo: txNo } : {}),
          ...(payDate ? { lastPayDate: payDate } : {}),
          ...(rspCode ? { lastResponseCode: rspCode } : {}),
          ...(txStatus ? { lastTransactionStatus: txStatus } : {}),
          lastQuerydrAt: sql`now()`,
          lastQuerydrPayload: payload,
          updatedAt: sql`now()`,
        })
        .where(eq(paymentsVnpayTransactions.id, txRow.id));
    }

    return payload;
  }

  async getCheckoutByAttemptId(
    attemptId: string,
  ): Promise<{ readonly providerRef: string } | null> {
    const vnpTxnRef = attemptIdToVnpTxnRef(attemptId);
    const payload = await this.executeQueryDr(vnpTxnRef).catch(() => null);
    if (payload && payload['vnp_ResponseCode'] === '00') {
      return { providerRef: vnpTxnRef };
    }
    const [txRow] = await this.db
      .select({ vnpTxnRef: paymentsVnpayTransactions.vnpTxnRef })
      .from(paymentsVnpayTransactions)
      .where(eq(paymentsVnpayTransactions.attemptId, attemptId))
      .limit(1);
    return txRow ? { providerRef: txRow.vnpTxnRef } : null;
  }

  async getStatus(providerRef: string): Promise<PaymentVerificationResult | 'pending'> {
    const payload = await this.executeQueryDr(providerRef);
    if (!payload) {
      return 'pending';
    }
    const rspCode =
      typeof payload['vnp_ResponseCode'] === 'string' ? payload['vnp_ResponseCode'] : '';
    if (rspCode !== '00') {
      return 'pending';
    }

    const txStatus =
      typeof payload['vnp_TransactionStatus'] === 'string' ? payload['vnp_TransactionStatus'] : '';
    if (!txStatus || txStatus === '01') {
      return 'pending';
    }

    const rawAmount = payload['vnp_Amount'];
    const amountStr =
      typeof rawAmount === 'string' || typeof rawAmount === 'number' ? String(rawAmount) : '';
    if (!/^\d+$/.test(amountStr)) {
      return 'pending';
    }
    const rawVnpAmount = BigInt(amountStr);
    const amountMinor = rawVnpAmount % 100n === 0n ? rawVnpAmount / 100n : rawVnpAmount;
    const responseId =
      typeof payload['vnp_ResponseId'] === 'string' ? payload['vnp_ResponseId'] : randomUUID();

    return {
      eventId: `querydr:${providerRef}:${responseId}`,
      providerRef,
      outcome: txStatus === '00' ? 'succeeded' : 'failed',
      amountMinor,
      currency: 'VND',
      occurredAt: new Date().toISOString(),
    };
  }

  async refund(input: CreateRefundInput): Promise<CreateRefundOutput> {
    const [existing] = await this.db
      .select()
      .from(paymentsVnpayRefundRequests)
      .where(eq(paymentsVnpayRefundRequests.refundId, input.refundId))
      .limit(1);

    if (existing?.status === 'succeeded' && existing.providerRefundRef) {
      return {
        providerRefundRef: existing.providerRefundRef,
        immediateOutcome: 'succeeded',
        occurredAt: existing.updatedAt.toISOString(),
      };
    }

    const creds = await this.requireCredentials();
    const vnpRequestId = input.refundId.replace(/[^A-Za-z0-9]/g, '');

    const [vnpTx] = await this.db
      .select()
      .from(paymentsVnpayTransactions)
      .where(eq(paymentsVnpayTransactions.vnpTxnRef, input.providerRef))
      .limit(1);

    const now = new Date();
    const vnpCreateDate = formatVnpayDateGmt7(now);
    const vnpTransactionDate = vnpTx?.vnpCreateDate ?? vnpCreateDate;
    const vnpTransactionNo = vnpTx?.lastTransactionNo ?? '';
    const vnpAmount = toVnpayAmount(input.amountMinor, input.currency).toString();
    const isFull = vnpTx ? input.amountMinor === vnpTx.amountMinor : true;
    const vnpTransactionType = isFull ? '02' : '03';
    const vnpOrderInfo = stripVietnameseToAscii(
      `Hoan tien ${input.providerRef} - ${input.reason}`,
    ).slice(0, 255);

    const requestBody = {
      vnp_RequestId: vnpRequestId,
      vnp_Version: VNPAY_VERSION,
      vnp_Command: 'refund',
      vnp_TmnCode: creds.tmnCode,
      vnp_TransactionType: vnpTransactionType,
      vnp_TxnRef: input.providerRef,
      vnp_Amount: vnpAmount,
      vnp_TransactionNo: vnpTransactionNo,
      vnp_TransactionDate: vnpTransactionDate,
      vnp_CreateBy: 'ota-refund-worker',
      vnp_CreateDate: vnpCreateDate,
      vnp_IpAddr: '127.0.0.1',
      vnp_OrderInfo: vnpOrderInfo || `Hoan tien ${input.providerRef}`,
    };

    const hashData = buildRefundRequestHashData(requestBody);
    const signedBody = {
      ...requestBody,
      vnp_SecureHash: hmacSha512Hex(creds.hashSecret, hashData),
    };

    await this.db
      .insert(paymentsVnpayRefundRequests)
      .values({
        refundId: input.refundId,
        vnpRequestId,
        vnpTxnRef: input.providerRef,
        requestPayload: requestBody,
        status: 'pending',
      })
      .onConflictDoNothing();

    const targetUrl = this.resolveInternalFetchUrl(creds.apiUrl);
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(signedBody),
    });

    if (!res.ok) {
      throw new Error(`VNPay refund API HTTP error ${res.status}`);
    }

    const payload = (await res.json()) as Record<string, unknown>;
    if (typeof payload['vnp_SecureHash'] === 'string') {
      if (!verifyMerchantApiResponseSignature(payload, creds.hashSecret)) {
        throw new Error('Invalid VNPay refund response signature');
      }
    }

    const rspCode =
      typeof payload['vnp_ResponseCode'] === 'string' ? payload['vnp_ResponseCode'] : '';
    const txStatus =
      typeof payload['vnp_TransactionStatus'] === 'string' ? payload['vnp_TransactionStatus'] : '';

    if (rspCode === '00' && txStatus === '00') {
      const responseId =
        typeof payload['vnp_ResponseId'] === 'string' && payload['vnp_ResponseId'].trim()
          ? payload['vnp_ResponseId'].trim()
          : vnpRequestId;
      const providerRefundRef = `vnpay_ref_${responseId}`;

      await this.db
        .update(paymentsVnpayRefundRequests)
        .set({
          responsePayload: payload,
          providerRefundRef,
          status: 'succeeded',
          updatedAt: sql`now()`,
        })
        .where(eq(paymentsVnpayRefundRequests.refundId, input.refundId));

      return {
        providerRefundRef,
        immediateOutcome: 'succeeded',
        occurredAt: new Date().toISOString(),
      };
    }

    await this.db
      .update(paymentsVnpayRefundRequests)
      .set({
        responsePayload: payload,
        status: 'failed',
        updatedAt: sql`now()`,
      })
      .where(eq(paymentsVnpayRefundRequests.refundId, input.refundId));

    throw new Error(
      `VNPay refund rejected (vnp_ResponseCode=${rspCode || 'unknown'}, vnp_TransactionStatus=${txStatus || 'unknown'})`,
    );
  }

  /**
   * Synchronous WebhookVerifier methods are unused for VNPay GET IPN (handled via `VnpayIpnController`).
   */
  verify(): WebhookVerificationResult {
    throw new Error('VNPay webhooks arrive via GET /webhooks/vnpay/ipn.');
  }

  verifyWebhook(): PaymentVerificationResult {
    throw new Error('VNPay webhooks arrive via GET /webhooks/vnpay/ipn.');
  }
}
