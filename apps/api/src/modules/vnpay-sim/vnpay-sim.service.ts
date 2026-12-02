import { randomUUID } from 'node:crypto';
import {
  type DatabaseClient,
  eq,
  paymentsVnpaySimRefunds,
  paymentsVnpaySimTransactions,
  type VnpaySimTransactionRow,
  sql,
} from '@internationalota/db';
import { formatMoney, negotiateLocale, t } from '@internationalota/i18n';
import { createMoney } from '@internationalota/money';
import { resolveAppEnv } from '@internationalota/shared';
import { Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { DRIZZLE_DB } from '../../database/database.module.js';
import {
  JobQueueService,
  QUEUE_VNPAY_SIM_DELAYED_IPN,
  type VnpaySimDelayedIpnWorkerPort,
} from '../messaging/index.js';
import {
  formatVnpayDateGmt7,
  hmacSha512Hex,
  signVnpayQueryParams,
  timingSafeEqualHex,
  verifyVnpayQuerySignature,
  VNPAY_VERSION,
} from '../payments/index.js';
import { SettingsService } from '../settings/index.js';

const DELAYED_IPN_SECONDS = 180;
const MAX_IPN_RETRIES = 2;
const SUPPORTED_LOCALES = ['vi', 'en'] as const;

export type VnpaySimAction =
  'pay' | 'cancel' | 'insufficient_funds' | 'duplicate_ipn' | 'delayed_ipn_3m' | 'wrong_amount';

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function readConfigStr(config: Readonly<Record<string, unknown>>, key: string): string {
  const val = config[key];
  return typeof val === 'string' ? val.trim() : '';
}

function buildMerchantApiResponseWithSig(
  payload: Record<string, string>,
  hashSecret: string,
): Record<string, string> {
  const hashData = [
    payload['vnp_ResponseId'] ?? '',
    payload['vnp_Command'] ?? '',
    payload['vnp_ResponseCode'] ?? '',
    payload['vnp_Message'] ?? '',
    payload['vnp_TmnCode'] ?? '',
    payload['vnp_TxnRef'] ?? '',
    payload['vnp_Amount'] ?? '',
    payload['vnp_BankCode'] ?? '',
    payload['vnp_PayDate'] ?? '',
    payload['vnp_TransactionNo'] ?? '',
    payload['vnp_TransactionType'] ?? '',
    payload['vnp_TransactionStatus'] ?? '',
    payload['vnp_OrderInfo'] ?? '',
  ].join('|');

  return {
    ...payload,
    vnp_SecureHash: hmacSha512Hex(hashSecret, hashData),
  };
}

@Injectable()
export class VnpaySimService implements VnpaySimDelayedIpnWorkerPort {
  private readonly logger = new Logger(VnpaySimService.name);

  constructor(
    @Inject(DRIZZLE_DB) private readonly db: DatabaseClient,
    private readonly settingsService: SettingsService,
    @Optional() private readonly jobQueueService?: JobQueueService,
  ) {}

  assertNotProduction(): void {
    if (resolveAppEnv() === 'production') {
      throw new NotFoundException('VNPay simulator is disabled in production.');
    }
  }

  private async getConfiguredSecrets(): Promise<{ tmnCode: string; hashSecret: string }> {
    const creds = await this.settingsService.resolveProviderCredentials('vnpay');
    if (!creds || !creds.secret) {
      throw new NotFoundException(
        'VNPay simulator requires configured VNPay credentials in settings.',
      );
    }
    const tmnCode = readConfigStr(creds.config, 'tmnCode');
    if (!tmnCode) {
      throw new NotFoundException('VNPay simulator requires tmnCode in settings.');
    }
    return { tmnCode, hashSecret: creds.secret };
  }

  async openPaymentPage(
    params: Readonly<Record<string, string>>,
    acceptLang?: string,
  ): Promise<{ ok: true; html: string } | { ok: false; html: string }> {
    this.assertNotProduction();
    const rawLocale = params['vnp_Locale'] === 'en' ? 'en' : 'vi';
    const negotiated = negotiateLocale(rawLocale || acceptLang, SUPPORTED_LOCALES, 'vi');
    const locale: string = typeof negotiated === 'string' ? negotiated : 'vi';

    let hashSecret = '';
    let expectedTmnCode = '';
    try {
      const secrets = await this.getConfiguredSecrets();
      hashSecret = secrets.hashSecret;
      expectedTmnCode = secrets.tmnCode;
    } catch {
      return { ok: false, html: this.renderInvalidSignatureHtml(locale, 'missing_config') };
    }

    const vnpTmnCode = (params['vnp_TmnCode'] ?? '').trim();
    const vnpTxnRef = (params['vnp_TxnRef'] ?? '').trim();
    const vnpAmountRaw = (params['vnp_Amount'] ?? '').trim();
    const vnpReturnUrl = (params['vnp_ReturnUrl'] ?? '').trim();

    if (
      !vnpTxnRef ||
      !/^\d+$/.test(vnpAmountRaw) ||
      !vnpReturnUrl ||
      vnpTmnCode !== expectedTmnCode ||
      !verifyVnpayQuerySignature(params, hashSecret)
    ) {
      return { ok: false, html: this.renderInvalidSignatureHtml(locale, '97') };
    }

    const vnpAmount = BigInt(vnpAmountRaw);
    await this.db
      .insert(paymentsVnpaySimTransactions)
      .values({
        vnpTxnRef,
        vnpTmnCode,
        vnpAmount,
        vnpCurrCode: params['vnp_CurrCode'] ?? 'VND',
        vnpOrderInfo: params['vnp_OrderInfo'] ?? '',
        vnpOrderType: params['vnp_OrderType'] ?? 'other',
        vnpLocale: rawLocale,
        vnpReturnUrl,
        vnpIpAddr: params['vnp_IpAddr'] ?? '127.0.0.1',
        vnpCreateDate: params['vnp_CreateDate'] ?? formatVnpayDateGmt7(new Date()),
        vnpExpireDate: params['vnp_ExpireDate'] ?? formatVnpayDateGmt7(new Date()),
        bankCode: params['vnp_BankCode'] ?? 'NCB',
      })
      .onConflictDoNothing();

    const [txRow] = await this.db
      .select()
      .from(paymentsVnpaySimTransactions)
      .where(eq(paymentsVnpaySimTransactions.vnpTxnRef, vnpTxnRef))
      .limit(1);

    if (!txRow) {
      return { ok: false, html: this.renderInvalidSignatureHtml(locale, '99') };
    }

    return { ok: true, html: this.renderCheckoutHtml(txRow, locale) };
  }

  private renderInvalidSignatureHtml(locale: string, code: string): string {
    const title = escapeHtml(t(locale, 'payments.vnpay.simInvalidTitle'));
    const body = escapeHtml(t(locale, 'payments.vnpay.simInvalidBody', { code }));
    return `<!DOCTYPE html>
<html lang="${escapeHtml(locale)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 540px; margin: 40px auto; padding: 0 16px; background: #f8fafc; color: #0f172a; }
    .card { background: #fff; border: 1px solid #fecaca; border-radius: 12px; padding: 24px; }
    .code { display: inline-block; background: #fee2e2; color: #991b1b; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; }
    h1 { font-size: 20px; margin: 12px 0 8px; color: #b91c1c; }
    p { line-height: 1.5; color: #334155; }
  </style>
</head>
<body>
  <div class="card" data-testid="vnpay-sim-error">
    <span class="code">ERROR ${escapeHtml(code)}</span>
    <h1>${title}</h1>
    <p>${body}</p>
  </div>
</body>
</html>`;
  }

  private renderCheckoutHtml(txRow: VnpaySimTransactionRow, locale: string): string {
    const minorVnd = txRow.vnpAmount / 100n;
    const formattedAmount = formatMoney(createMoney(minorVnd, 'VND'), locale);
    const title = escapeHtml(t(locale, 'payments.vnpay.simTitle'));
    const subtitle = escapeHtml(t(locale, 'payments.vnpay.simSubtitle'));
    const actionUrl = escapeHtml('/vnpay-sim/paymentv2/action');
    const selectedBank = txRow.bankCode || 'NCB';

    return `<!DOCTYPE html>
<html lang="${escapeHtml(locale)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title} — ${escapeHtml(txRow.vnpTxnRef)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 580px; margin: 32px auto; padding: 0 16px; background: #f1f5f9; color: #0f172a; }
    .card { background: #fff; border: 1px solid #cbd5e1; border-radius: 12px; padding: 24px; box-shadow: 0 2px 6px rgba(15, 23, 42, 0.06); }
    .header { display: flex; align-items: center; justify-content: space-between; gap: 12px; border-bottom: 1px solid #e2e8f0; padding-bottom: 12px; margin-bottom: 16px; }
    .brand { font-weight: 800; color: #005baa; font-size: 18px; letter-spacing: 0.02em; }
    .badge { display: inline-block; background: #dbeafe; color: #1e40af; padding: 3px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; }
    .meta { margin: 14px 0; background: #f8fafc; border-radius: 8px; padding: 12px 14px; }
    .row { display: flex; justify-content: space-between; gap: 12px; padding: 5px 0; font-size: 14px; }
    .row span { color: #475569; }
    .bankGroup { margin: 16px 0; }
    .bankLabel { display: block; font-size: 13px; font-weight: 600; margin-bottom: 6px; color: #334155; }
    select { width: 100%; padding: 10px 12px; border-radius: 8px; border: 1px solid #cbd5e1; font-size: 14px; background: #fff; }
    .actions { display: grid; gap: 10px; margin-top: 16px; }
    button { width: 100%; padding: 12px 16px; border-radius: 8px; border: 1px solid transparent; font-size: 15px; font-weight: 600; cursor: pointer; }
    .btn-pay { background: #005baa; color: #fff; }
    .btn-cancel { background: #fff; color: #334155; border-color: #cbd5e1; }
    .btn-warn { background: #dc2626; color: #fff; }
    .dev { margin-top: 22px; padding-top: 16px; border-top: 1px dashed #cbd5e1; }
    .dev h2 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; color: #64748b; margin: 0 0 10px; }
    .btn-dev { background: #f8fafc; color: #1e293b; border-color: #cbd5e1; font-size: 13px; padding: 9px 12px; }
  </style>
</head>
<body>
  <div class="card" data-testid="vnpay-sim-card">
    <div class="header">
      <div class="brand">VNPAY SANDBOX SIM</div>
      <span class="badge">PROTOCOL v2.1.0</span>
    </div>
    <h1>${title}</h1>
    <p>${subtitle}</p>
    <div class="meta">
      <div class="row"><span>${escapeHtml(t(locale, 'payments.vnpay.simOrderInfoLabel'))}</span><strong>${escapeHtml(txRow.vnpOrderInfo)}</strong></div>
      <div class="row"><span>${escapeHtml(t(locale, 'payments.vnpay.simTxnRefLabel'))}</span><code>${escapeHtml(txRow.vnpTxnRef)}</code></div>
      <div class="row"><span>${escapeHtml(t(locale, 'payments.vnpay.simAmountLabel'))}</span><strong data-testid="vnpay-sim-amount">${escapeHtml(formattedAmount)}</strong></div>
      <div class="row"><span>${escapeHtml(t(locale, 'payments.vnpay.simExpireLabel'))}</span><code>${escapeHtml(txRow.vnpExpireDate)}</code></div>
    </div>
    <form method="post" action="${actionUrl}">
      <input type="hidden" name="vnpTxnRef" value="${escapeHtml(txRow.vnpTxnRef)}" />
      <div class="bankGroup">
        <label class="bankLabel" for="bankCode">${escapeHtml(t(locale, 'payments.vnpay.simBankLabel'))}</label>
        <select id="bankCode" name="bankCode">
          <option value="NCB"${selectedBank === 'NCB' ? ' selected' : ''}>NCB — Test Bank</option>
          <option value="VIETCOMBANK"${selectedBank === 'VIETCOMBANK' ? ' selected' : ''}>Vietcombank (Sandbox)</option>
          <option value="TECHCOMBANK"${selectedBank === 'TECHCOMBANK' ? ' selected' : ''}>Techcombank (Sandbox)</option>
          <option value="VNPAYQR"${selectedBank === 'VNPAYQR' ? ' selected' : ''}>VNPAYQR</option>
        </select>
      </div>
      <div class="actions">
        <button class="btn-pay" type="submit" name="action" value="pay" data-testid="vnpay-sim-pay">${escapeHtml(t(locale, 'payments.vnpay.simBtnPay'))}</button>
        <button class="btn-warn" type="submit" name="action" value="insufficient_funds" data-testid="vnpay-sim-insufficient">${escapeHtml(t(locale, 'payments.vnpay.simBtnInsufficient'))}</button>
        <button class="btn-cancel" type="submit" name="action" value="cancel" data-testid="vnpay-sim-cancel">${escapeHtml(t(locale, 'payments.vnpay.simBtnCancel'))}</button>
      </div>
      <div class="dev">
        <h2>${escapeHtml(t(locale, 'payments.mock.devPanelTitle'))}</h2>
        <div class="actions">
          <button class="btn-dev" type="submit" name="action" value="duplicate_ipn" data-testid="vnpay-sim-duplicate">${escapeHtml(t(locale, 'payments.vnpay.simBtnDuplicate'))}</button>
          <button class="btn-dev" type="submit" name="action" value="delayed_ipn_3m" data-testid="vnpay-sim-delayed">${escapeHtml(t(locale, 'payments.vnpay.simBtnDelayed'))}</button>
          <button class="btn-dev" type="submit" name="action" value="wrong_amount" data-testid="vnpay-sim-wrong-amount">${escapeHtml(t(locale, 'payments.vnpay.simBtnWrongAmount'))}</button>
        </div>
      </div>
    </form>
  </div>
</body>
</html>`;
  }

  private buildSignedCallbackParams(
    txRow: VnpaySimTransactionRow,
    hashSecret: string,
    overrides: {
      readonly responseCode: string;
      readonly transactionStatus: string;
      readonly transactionNo: string;
      readonly payDate: string;
      readonly bankCode: string;
      readonly amount?: bigint;
    },
  ): string {
    const params = {
      vnp_TmnCode: txRow.vnpTmnCode,
      vnp_Amount: (overrides.amount ?? txRow.vnpAmount).toString(),
      vnp_BankCode: overrides.bankCode,
      vnp_BankTranNo: `VNP${overrides.transactionNo}`,
      vnp_CardType: overrides.bankCode === 'VNPAYQR' ? 'QRCODE' : 'ATM',
      vnp_PayDate: overrides.payDate,
      vnp_OrderInfo: txRow.vnpOrderInfo,
      vnp_TransactionNo: overrides.transactionNo,
      vnp_ResponseCode: overrides.responseCode,
      vnp_TransactionStatus: overrides.transactionStatus,
      vnp_TxnRef: txRow.vnpTxnRef,
    };
    return signVnpayQueryParams(params, hashSecret).queryString;
  }

  private async sendIpnWithRetry(
    ipnUrl: string,
    queryString: string,
    txId: string,
  ): Promise<string | null> {
    const retryDelayMs = Number(process.env['VNPAY_SIM_IPN_RETRY_DELAY_MS'] ?? 50);
    let lastRspCode: string | null = null;
    let attempts = 0;

    for (let i = 0; i <= MAX_IPN_RETRIES; i++) {
      attempts += 1;
      try {
        const res = await fetch(`${ipnUrl}?${queryString}`, { method: 'GET' });
        const json = (await res.json().catch(() => null)) as { RspCode?: string } | null;
        lastRspCode = typeof json?.RspCode === 'string' ? json.RspCode : `HTTP_${res.status}`;
      } catch (err: unknown) {
        lastRspCode = err instanceof Error ? err.message.slice(0, 64) : 'FETCH_ERROR';
      }

      if (lastRspCode === '00' || lastRspCode === '02') {
        break;
      }
      if (i < MAX_IPN_RETRIES && retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }

    await this.db
      .update(paymentsVnpaySimTransactions)
      .set({
        ipnAttempts: sql`${paymentsVnpaySimTransactions.ipnAttempts} + ${attempts}`,
        lastIpnRspCode: lastRspCode,
        updatedAt: sql`now()`,
      })
      .where(eq(paymentsVnpaySimTransactions.id, txId));

    return lastRspCode;
  }

  async executeCheckoutAction(
    vnpTxnRef: string,
    action: VnpaySimAction,
    bankCode: string,
    ipnUrl: string,
  ): Promise<{ readonly redirectUrl: string; readonly lastIpnRspCode: string | null }> {
    this.assertNotProduction();
    const { hashSecret } = await this.getConfiguredSecrets();

    const [txRow] = await this.db
      .select()
      .from(paymentsVnpaySimTransactions)
      .where(eq(paymentsVnpaySimTransactions.vnpTxnRef, vnpTxnRef))
      .limit(1);

    if (!txRow) {
      throw new NotFoundException(`VNPay simulator transaction "${vnpTxnRef}" was not found.`);
    }

    const cleanBankCode = bankCode.trim() || 'NCB';
    const now = new Date();
    const vnpPayDate = formatVnpayDateGmt7(now);
    const vnpTransactionNo = txRow.vnpTransactionNo ?? `${Date.now()}`.slice(-8);

    let vnpResponseCode = '00';
    let vnpTransactionStatus = '00';
    if (action === 'cancel') {
      vnpResponseCode = '24';
      vnpTransactionStatus = '02';
    } else if (action === 'insufficient_funds') {
      vnpResponseCode = '51';
      vnpTransactionStatus = '02';
    } else if (action === 'wrong_amount') {
      vnpResponseCode = '04';
      vnpTransactionStatus = '02';
    }

    await this.db
      .update(paymentsVnpaySimTransactions)
      .set({
        bankCode: cleanBankCode,
        vnpTransactionNo,
        vnpPayDate,
        vnpResponseCode,
        vnpTransactionStatus,
        updatedAt: sql`now()`,
      })
      .where(eq(paymentsVnpaySimTransactions.id, txRow.id));

    let lastIpnRspCode: string | null = null;
    if (action === 'delayed_ipn_3m') {
      if (this.jobQueueService?.isStarted()) {
        await this.jobQueueService.sendJob(
          QUEUE_VNPAY_SIM_DELAYED_IPN,
          { vnpTxnRef, ipnUrl },
          { startAfter: DELAYED_IPN_SECONDS },
        );
      } else {
        this.logger.warn(
          JSON.stringify({
            level: 'warn',
            event: 'vnpay_sim_delayed_ipn_not_queued_pg_boss_disabled',
            vnpTxnRef,
          }),
        );
      }
    } else {
      const ipnAmount = action === 'wrong_amount' ? txRow.vnpAmount + 10_000n : txRow.vnpAmount;
      const ipnQuery = this.buildSignedCallbackParams(txRow, hashSecret, {
        responseCode: action === 'wrong_amount' ? '00' : vnpResponseCode,
        transactionStatus: action === 'wrong_amount' ? '00' : vnpTransactionStatus,
        transactionNo: vnpTransactionNo,
        payDate: vnpPayDate,
        bankCode: cleanBankCode,
        amount: ipnAmount,
      });

      lastIpnRspCode = await this.sendIpnWithRetry(ipnUrl, ipnQuery, txRow.id);
      if (action === 'duplicate_ipn') {
        lastIpnRspCode = await this.sendIpnWithRetry(ipnUrl, ipnQuery, txRow.id);
      }
    }

    const returnQuery = this.buildSignedCallbackParams(txRow, hashSecret, {
      responseCode: vnpResponseCode,
      transactionStatus: vnpTransactionStatus,
      transactionNo: vnpTransactionNo,
      payDate: vnpPayDate,
      bankCode: cleanBankCode,
    });
    const separator = txRow.vnpReturnUrl.includes('?') ? '&' : '?';
    return {
      redirectUrl: `${txRow.vnpReturnUrl}${separator}${returnQuery}`,
      lastIpnRspCode,
    };
  }

  async deliverDelayedIpn(payload: Record<string, unknown>): Promise<void> {
    if (resolveAppEnv() === 'production') {
      return;
    }
    const vnpTxnRef = typeof payload['vnpTxnRef'] === 'string' ? payload['vnpTxnRef'] : '';
    const ipnUrl = typeof payload['ipnUrl'] === 'string' ? payload['ipnUrl'] : '';
    if (!vnpTxnRef || !ipnUrl) {
      return;
    }
    const [txRow] = await this.db
      .select()
      .from(paymentsVnpaySimTransactions)
      .where(eq(paymentsVnpaySimTransactions.vnpTxnRef, vnpTxnRef))
      .limit(1);
    if (!txRow || !txRow.vnpResponseCode || !txRow.vnpTransactionStatus) {
      return;
    }
    const { hashSecret } = await this.getConfiguredSecrets();
    const ipnQuery = this.buildSignedCallbackParams(txRow, hashSecret, {
      responseCode: txRow.vnpResponseCode,
      transactionStatus: txRow.vnpTransactionStatus,
      transactionNo: txRow.vnpTransactionNo ?? '0',
      payDate: txRow.vnpPayDate ?? formatVnpayDateGmt7(new Date()),
      bankCode: txRow.bankCode || 'NCB',
    });
    await this.sendIpnWithRetry(ipnUrl, ipnQuery, txRow.id);
  }

  async handleMerchantApiTransaction(
    body: Readonly<Record<string, unknown>>,
  ): Promise<Record<string, string>> {
    this.assertNotProduction();
    const { tmnCode, hashSecret } = await this.getConfiguredSecrets();

    const str = (key: string): string => {
      const val = body[key];
      return typeof val === 'string' ? val : typeof val === 'number' ? String(val) : '';
    };

    const command = str('vnp_Command').trim();
    const reqTmnCode = str('vnp_TmnCode').trim();
    const reqTxnRef = str('vnp_TxnRef').trim();
    const reqId = str('vnp_RequestId').trim();
    const providedHash = str('vnp_SecureHash').trim();

    if (command === 'querydr') {
      const dataToSign = [
        str('vnp_RequestId'),
        str('vnp_Version') || VNPAY_VERSION,
        command,
        reqTmnCode,
        reqTxnRef,
        str('vnp_TransactionDate'),
        str('vnp_CreateDate'),
        str('vnp_IpAddr'),
        str('vnp_OrderInfo'),
      ].join('|');
      const expectedHash = hmacSha512Hex(hashSecret, dataToSign);

      if (reqTmnCode !== tmnCode || !timingSafeEqualHex(expectedHash, providedHash)) {
        return buildMerchantApiResponseWithSig(
          {
            vnp_ResponseId: randomUUID().replace(/-/g, ''),
            vnp_Command: 'querydr',
            vnp_ResponseCode: '97',
            vnp_Message: 'Invalid Checksum',
            vnp_TmnCode: reqTmnCode,
            vnp_TxnRef: reqTxnRef,
            vnp_Amount: '0',
            vnp_BankCode: '',
            vnp_PayDate: '',
            vnp_TransactionNo: '',
            vnp_TransactionType: '01',
            vnp_TransactionStatus: '02',
            vnp_OrderInfo: str('vnp_OrderInfo'),
          },
          hashSecret,
        );
      }

      const [txRow] = await this.db
        .select()
        .from(paymentsVnpaySimTransactions)
        .where(eq(paymentsVnpaySimTransactions.vnpTxnRef, reqTxnRef))
        .limit(1);

      if (!txRow) {
        return buildMerchantApiResponseWithSig(
          {
            vnp_ResponseId: randomUUID().replace(/-/g, ''),
            vnp_Command: 'querydr',
            vnp_ResponseCode: '91',
            vnp_Message: 'Transaction not found',
            vnp_TmnCode: tmnCode,
            vnp_TxnRef: reqTxnRef,
            vnp_Amount: '0',
            vnp_BankCode: '',
            vnp_PayDate: '',
            vnp_TransactionNo: '',
            vnp_TransactionType: '01',
            vnp_TransactionStatus: '02',
            vnp_OrderInfo: str('vnp_OrderInfo'),
          },
          hashSecret,
        );
      }

      const txStatus =
        txRow.vnpResponseCode === '00' && txRow.vnpTransactionStatus === '00'
          ? '00'
          : txRow.vnpTransactionStatus
            ? '02'
            : '01';

      return buildMerchantApiResponseWithSig(
        {
          vnp_ResponseId: randomUUID().replace(/-/g, ''),
          vnp_Command: 'querydr',
          vnp_ResponseCode: '00',
          vnp_Message: 'Query Success',
          vnp_TmnCode: txRow.vnpTmnCode,
          vnp_TxnRef: txRow.vnpTxnRef,
          vnp_Amount: txRow.vnpAmount.toString(),
          vnp_BankCode: txRow.bankCode || 'NCB',
          vnp_PayDate: txRow.vnpPayDate ?? txRow.vnpCreateDate,
          vnp_TransactionNo: txRow.vnpTransactionNo ?? '',
          vnp_TransactionType: '01',
          vnp_TransactionStatus: txStatus,
          vnp_OrderInfo: txRow.vnpOrderInfo,
        },
        hashSecret,
      );
    }

    if (command === 'refund') {
      const dataToSign = [
        reqId,
        str('vnp_Version') || VNPAY_VERSION,
        command,
        reqTmnCode,
        str('vnp_TransactionType'),
        reqTxnRef,
        str('vnp_Amount'),
        str('vnp_TransactionNo'),
        str('vnp_TransactionDate'),
        str('vnp_CreateBy'),
        str('vnp_CreateDate'),
        str('vnp_IpAddr'),
        str('vnp_OrderInfo'),
      ].join('|');
      const expectedHash = hmacSha512Hex(hashSecret, dataToSign);

      if (!reqId || reqTmnCode !== tmnCode || !timingSafeEqualHex(expectedHash, providedHash)) {
        return buildMerchantApiResponseWithSig(
          {
            vnp_ResponseId: randomUUID().replace(/-/g, ''),
            vnp_Command: 'refund',
            vnp_ResponseCode: '97',
            vnp_Message: 'Invalid Checksum',
            vnp_TmnCode: reqTmnCode,
            vnp_TxnRef: reqTxnRef,
            vnp_Amount: str('vnp_Amount') || '0',
            vnp_BankCode: '',
            vnp_PayDate: '',
            vnp_TransactionNo: '',
            vnp_TransactionType: str('vnp_TransactionType') || '02',
            vnp_TransactionStatus: '02',
            vnp_OrderInfo: str('vnp_OrderInfo'),
          },
          hashSecret,
        );
      }

      // Idempotency by vnp_RequestId (AC3)
      const [existingRefund] = await this.db
        .select()
        .from(paymentsVnpaySimRefunds)
        .where(eq(paymentsVnpaySimRefunds.vnpRequestId, reqId))
        .limit(1);

      if (existingRefund) {
        return buildMerchantApiResponseWithSig(
          {
            vnp_ResponseId: existingRefund.vnpResponseId,
            vnp_Command: 'refund',
            vnp_ResponseCode: existingRefund.vnpResponseCode,
            vnp_Message: 'Success',
            vnp_TmnCode: tmnCode,
            vnp_TxnRef: existingRefund.vnpTxnRef,
            vnp_Amount: existingRefund.vnpAmount.toString(),
            vnp_BankCode: 'NCB',
            vnp_PayDate: existingRefund.vnpPayDate,
            vnp_TransactionNo: existingRefund.vnpTransactionNo,
            vnp_TransactionType: existingRefund.vnpTransactionType,
            vnp_TransactionStatus: existingRefund.vnpTransactionStatus,
            vnp_OrderInfo: str('vnp_OrderInfo'),
          },
          hashSecret,
        );
      }

      const [origTx] = await this.db
        .select()
        .from(paymentsVnpaySimTransactions)
        .where(eq(paymentsVnpaySimTransactions.vnpTxnRef, reqTxnRef))
        .limit(1);

      const refundAmountStr = str('vnp_Amount');
      if (
        !origTx ||
        origTx.vnpTransactionStatus !== '00' ||
        !/^\d+$/.test(refundAmountStr) ||
        BigInt(refundAmountStr) <= 0n ||
        BigInt(refundAmountStr) > origTx.vnpAmount
      ) {
        return buildMerchantApiResponseWithSig(
          {
            vnp_ResponseId: randomUUID().replace(/-/g, ''),
            vnp_Command: 'refund',
            vnp_ResponseCode: origTx ? '94' : '91',
            vnp_Message: origTx ? 'Invalid refund request or status' : 'Transaction not found',
            vnp_TmnCode: tmnCode,
            vnp_TxnRef: reqTxnRef,
            vnp_Amount: refundAmountStr || '0',
            vnp_BankCode: origTx?.bankCode ?? '',
            vnp_PayDate: '',
            vnp_TransactionNo: '',
            vnp_TransactionType: str('vnp_TransactionType') || '02',
            vnp_TransactionStatus: '02',
            vnp_OrderInfo: str('vnp_OrderInfo'),
          },
          hashSecret,
        );
      }

      const vnpResponseId = randomUUID().replace(/-/g, '');
      const vnpPayDate = formatVnpayDateGmt7(new Date());
      const vnpRefundTxNo = `${Date.now()}`.slice(-8);
      const txType = str('vnp_TransactionType') === '03' ? '03' : '02';

      await this.db
        .insert(paymentsVnpaySimRefunds)
        .values({
          vnpRequestId: reqId,
          vnpTxnRef: reqTxnRef,
          vnpTransactionType: txType,
          vnpAmount: BigInt(refundAmountStr),
          vnpTransactionNo: vnpRefundTxNo,
          vnpCreateBy: str('vnp_CreateBy') || 'system',
          vnpCreateDate: str('vnp_CreateDate') || vnpPayDate,
          vnpResponseId,
          vnpResponseCode: '00',
          vnpTransactionStatus: '00',
          vnpPayDate,
        })
        .onConflictDoNothing();

      const [saved] = await this.db
        .select()
        .from(paymentsVnpaySimRefunds)
        .where(eq(paymentsVnpaySimRefunds.vnpRequestId, reqId))
        .limit(1);

      const finalRow = saved!;
      return buildMerchantApiResponseWithSig(
        {
          vnp_ResponseId: finalRow.vnpResponseId,
          vnp_Command: 'refund',
          vnp_ResponseCode: finalRow.vnpResponseCode,
          vnp_Message: 'Success',
          vnp_TmnCode: tmnCode,
          vnp_TxnRef: finalRow.vnpTxnRef,
          vnp_Amount: finalRow.vnpAmount.toString(),
          vnp_BankCode: origTx.bankCode || 'NCB',
          vnp_PayDate: finalRow.vnpPayDate,
          vnp_TransactionNo: finalRow.vnpTransactionNo,
          vnp_TransactionType: finalRow.vnpTransactionType,
          vnp_TransactionStatus: finalRow.vnpTransactionStatus,
          vnp_OrderInfo: str('vnp_OrderInfo'),
        },
        hashSecret,
      );
    }

    return buildMerchantApiResponseWithSig(
      {
        vnp_ResponseId: randomUUID().replace(/-/g, ''),
        vnp_Command: command,
        vnp_ResponseCode: '99',
        vnp_Message: 'Unsupported command',
        vnp_TmnCode: reqTmnCode,
        vnp_TxnRef: reqTxnRef,
        vnp_Amount: '0',
        vnp_BankCode: '',
        vnp_PayDate: '',
        vnp_TransactionNo: '',
        vnp_TransactionType: '',
        vnp_TransactionStatus: '02',
        vnp_OrderInfo: str('vnp_OrderInfo'),
      },
      hashSecret,
    );
  }
}
