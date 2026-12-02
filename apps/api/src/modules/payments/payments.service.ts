import {
  and,
  type DatabaseClient,
  type DatabaseTransaction,
  bookingBookings,
  catalogProductTranslations,
  desc,
  eq,
  type InboxMessage,
  inboxMessages,
  lte,
  type PaymentAttemptRow,
  paymentsMockPspTransactions,
  paymentsPaymentAttempts,
  paymentsRefunds,
  paymentsVnpayTransactions,
  sql,
} from '@internationalota/db';
import { type CurrencyCode, createMoney } from '@internationalota/money';
import { type ReconciliationFinding, resolveAppEnv } from '@internationalota/shared';
import { parseLocalDate } from '@internationalota/time';
import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  type OnModuleInit,
  Optional,
} from '@nestjs/common';
import { FaultInjector, SimulatedCrash } from '../../common/fault-injection/index.js';
import { DRIZZLE_DB } from '../../database/database.module.js';
import {
  type BookingAdminPaymentPort,
  bookingConflictException,
  bookingEmailNotVerifiedException,
  bookingNotFoundException,
  type BookingPaymentSummaryDto,
  type BookingPaymentSummaryPort,
  type BookingRefundSummaryDto,
  BookingService,
} from '../booking/index.js';
import { LedgerService } from '../finance/index.js';
import {
  InboxService,
  JobQueueService,
  OutboxService,
  type PaymentReconciliationWorkerPort,
} from '../messaging/index.js';
import { type PaymentProviderName, SettingsService } from '../settings/index.js';
import { MockPaymentProvider } from './mock-payment.provider.js';
import { PaymentProviderRegistry } from './payment-provider.registry.js';
import {
  paymentInvalidProviderException,
  paymentInvalidReturnUrlException,
  paymentNoProviderException,
  paymentProviderRequiredException,
  paymentProviderUnavailableException,
  paymentTooManyAttemptsException,
} from './payments.errors.js';
import {
  type InitiateCheckoutRequestDto,
  type InitiateCheckoutResponseDto,
  type LedgerPaymentExpectationPort,
  type PaymentCurrencyExpectedTotals,
  PAYMENTS_OUTBOX_EVENTS_WITHOUT_CONSUMERS,
  type PaymentVerificationResult,
  type RefundVerificationResult,
} from './payments.types.js';
import { RefundService } from './refund.service.js';
import { buildVnpayHashData, flattenExpressQuery, toVnpayAmount } from './vnpay-crypto.js';
import { VnpayPaymentProvider } from './vnpay-payment.provider.js';

export interface VnpayIpnResponseDto {
  readonly RspCode: '00' | '01' | '02' | '04' | '97' | '99';
  readonly Message: string;
}

export type VnpayReturnVerifyResult =
  | { readonly ok: true; readonly redirectUrl: string }
  | { readonly ok: false; readonly locale: string };

const MAX_ATTEMPTS_PER_BOOKING = 3;
const CHECKOUT_TIMEOUT_MS = 10_000;
const DEFAULT_STALE_MINUTES = 20;
const DEFAULT_EXPIRE_MINUTES = 60;

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function validateAndNormalizeReturnUrl(
  rawReturnUrl: string | undefined,
  bookingReference: string,
  locale: string,
): string {
  if (rawReturnUrl === undefined || rawReturnUrl.trim() === '') {
    return `/${locale}/bookings/${bookingReference}`;
  }
  const trimmed = rawReturnUrl.trim();
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  const publicBase = process.env['PUBLIC_BASE_URL']?.trim();
  if (publicBase) {
    try {
      const targetUrl = new URL(trimmed);
      const baseOrigin = new URL(publicBase).origin;
      if (targetUrl.origin === baseOrigin) {
        return trimmed;
      }
    } catch {
      throw paymentInvalidReturnUrlException();
    }
  }
  throw paymentInvalidReturnUrlException();
}

function parseVerificationPayload(message: InboxMessage): PaymentVerificationResult {
  const payload = message.payload as Record<string, unknown>;
  const eventId =
    typeof payload['eventId'] === 'string' && payload['eventId'].trim()
      ? payload['eventId'].trim()
      : message.providerEventId;
  const providerRef =
    typeof payload['providerRef'] === 'string' && payload['providerRef'].trim()
      ? payload['providerRef'].trim()
      : '';
  const outcome =
    payload['outcome'] === 'succeeded' || payload['outcome'] === 'failed'
      ? payload['outcome']
      : null;
  const rawAmount = payload['amountMinor'];
  const amountMinor =
    typeof rawAmount === 'string' && /^\d+$/.test(rawAmount)
      ? BigInt(rawAmount)
      : typeof rawAmount === 'number' && Number.isSafeInteger(rawAmount) && rawAmount >= 0
        ? BigInt(rawAmount)
        : null;
  const currency =
    typeof payload['currency'] === 'string' && /^[A-Z]{3}$/.test(payload['currency'].trim())
      ? payload['currency'].trim()
      : null;
  const occurredAt =
    typeof payload['occurredAt'] === 'string' && payload['occurredAt'].trim()
      ? payload['occurredAt'].trim()
      : new Date().toISOString();

  if (!providerRef || !outcome || amountMinor === null || !currency) {
    throw new Error(`Malformed payment webhook payload in inbox for event "${eventId}"`);
  }

  return {
    eventId,
    providerRef,
    outcome,
    amountMinor,
    currency,
    occurredAt,
  };
}

function parseRefundVerificationPayload(message: InboxMessage): RefundVerificationResult {
  const payload = message.payload as Record<string, unknown>;
  const eventId =
    typeof payload['eventId'] === 'string' && payload['eventId'].trim()
      ? payload['eventId'].trim()
      : message.providerEventId;
  const providerRefundRef =
    typeof payload['providerRefundRef'] === 'string' && payload['providerRefundRef'].trim()
      ? payload['providerRefundRef'].trim()
      : '';
  const refundId =
    typeof payload['refundId'] === 'string' && payload['refundId'].trim()
      ? payload['refundId'].trim()
      : undefined;
  const eventType = typeof payload['eventType'] === 'string' ? payload['eventType'].trim() : '';
  const outcome =
    eventType === 'refund.succeeded' || payload['outcome'] === 'succeeded'
      ? 'succeeded'
      : eventType === 'refund.failed' || payload['outcome'] === 'failed'
        ? 'failed'
        : null;
  const rawAmount = payload['amountMinor'];
  const amountMinor =
    typeof rawAmount === 'string' && /^\d+$/.test(rawAmount)
      ? BigInt(rawAmount)
      : typeof rawAmount === 'number' && Number.isSafeInteger(rawAmount) && rawAmount >= 0
        ? BigInt(rawAmount)
        : null;
  const currency =
    typeof payload['currency'] === 'string' && /^[A-Z]{3}$/.test(payload['currency'].trim())
      ? payload['currency'].trim()
      : null;
  const occurredAt =
    typeof payload['occurredAt'] === 'string' && payload['occurredAt'].trim()
      ? payload['occurredAt'].trim()
      : new Date().toISOString();

  if (!providerRefundRef || !outcome || amountMinor === null || !currency) {
    throw new Error(`Malformed refund webhook payload in inbox for event "${eventId}"`);
  }

  return {
    eventId,
    providerRefundRef,
    ...(refundId ? { refundId } : {}),
    outcome,
    amountMinor,
    currency,
    occurredAt,
  };
}

@Injectable()
export class PaymentsService
  implements
    OnModuleInit,
    BookingPaymentSummaryPort,
    PaymentReconciliationWorkerPort,
    LedgerPaymentExpectationPort,
    BookingAdminPaymentPort
{
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    @Inject(DRIZZLE_DB) private readonly db: DatabaseClient,
    private readonly bookingService: BookingService,
    private readonly ledgerService: LedgerService,
    private readonly outboxService: OutboxService,
    private readonly inboxService: InboxService,
    private readonly registry: PaymentProviderRegistry,
    private readonly mockProvider: MockPaymentProvider,
    private readonly refundService: RefundService,
    @Optional() private readonly vnpayProvider?: VnpayPaymentProvider,
    @Optional() private readonly settingsService?: SettingsService,
    @Optional() private readonly jobQueueService?: JobQueueService,
    @Optional() @Inject(FaultInjector) private readonly faultInjector?: FaultInjector,
  ) {}

  onModuleInit(): void {
    this.outboxService.registerEventsWithoutConsumers(PAYMENTS_OUTBOX_EVENTS_WITHOUT_CONSUMERS);
    this.syncProviderRegistrations();
  }

  syncProviderRegistrations(): void {
    const appEnv = resolveAppEnv();
    if (this.vnpayProvider) {
      this.registry.register(this.vnpayProvider);
      this.inboxService.registerHandler(this.vnpayProvider.provider, async (msg, tx) => {
        await this.handleProviderInboxMessage(msg, tx);
      });
    }
    if (this.mockProvider.isAvailable()) {
      this.registry.register(this.mockProvider);
      this.inboxService.registerVerifier(this.mockProvider);
      this.inboxService.registerVerifierAlias(
        this.mockProvider.webhookSlug,
        this.mockProvider.provider,
      );
      this.inboxService.registerHandler(this.mockProvider.provider, async (msg, tx) => {
        await this.handleProviderInboxMessage(msg, tx);
      });
    } else {
      this.registry.unregister(this.mockProvider.provider);
      this.logger.warn(
        JSON.stringify({
          level: 'warn',
          event: 'mock_payment_provider_not_registered',
          appEnv,
          reason:
            appEnv === 'production' ? 'disabled_in_production' : 'missing_or_short_MOCK_PSP_SECRET',
        }),
      );
    }
  }

  private async resolveTourTitle(
    productId: string,
    preferredLocale: string,
  ): Promise<string | null> {
    const rows = await this.db
      .select({
        locale: catalogProductTranslations.locale,
        title: catalogProductTranslations.title,
      })
      .from(catalogProductTranslations)
      .where(eq(catalogProductTranslations.productId, productId));
    if (rows.length === 0) {
      return null;
    }
    const preferred = rows.find((r) => r.locale === preferredLocale) ?? rows[0];
    return preferred?.title ?? null;
  }

  async initiateCheckout(
    rawReference: string,
    customerUserId: string,
    input?: InitiateCheckoutRequestDto,
    clientIp?: string,
  ): Promise<InitiateCheckoutResponseDto> {
    const requestedProvider = input?.provider?.trim();
    const isProd = resolveAppEnv() === 'production';

    const [bookingCurrencyRow] = await this.db
      .select({ currency: bookingBookings.currency })
      .from(bookingBookings)
      .where(eq(bookingBookings.reference, rawReference.trim().toUpperCase()))
      .limit(1);
    const bookingCurrency = bookingCurrencyRow?.currency.trim();

    let selectedProviderName: string;
    if (this.settingsService) {
      const allEnabled = await this.settingsService.getEnabledPaymentProviders();
      const eligibleProviders = bookingCurrency
        ? allEnabled.filter((p) => p.provider !== 'vnpay' || bookingCurrency === 'VND')
        : allEnabled;
      if (eligibleProviders.length === 0) {
        throw paymentNoProviderException();
      }
      if (requestedProvider === 'vnpay' && bookingCurrency && bookingCurrency !== 'VND') {
        throw paymentInvalidProviderException(requestedProvider);
      }
      if (eligibleProviders.length === 1) {
        const onlyProvider = eligibleProviders[0]!.provider;
        if (requestedProvider && requestedProvider !== onlyProvider) {
          throw paymentInvalidProviderException(requestedProvider);
        }
        selectedProviderName = onlyProvider;
      } else {
        if (!requestedProvider) {
          throw paymentProviderRequiredException();
        }
        if (!eligibleProviders.some((p) => p.provider === requestedProvider)) {
          throw paymentInvalidProviderException(requestedProvider);
        }
        selectedProviderName = requestedProvider;
      }
    } else {
      selectedProviderName = requestedProvider || '';
    }

    if (isProd && selectedProviderName === 'mock') {
      throw paymentNoProviderException();
    }

    const provider = this.registry.get(selectedProviderName || undefined);
    if (!provider) {
      throw paymentNoProviderException();
    }

    const settingsSnapshot = this.settingsService
      ? await this.settingsService.getProviderConfigSnapshot(
          provider.provider as PaymentProviderName,
        )
      : null;
    const providerConfigSnapshot = settingsSnapshot
      ? { ...provider.getConfigSnapshot(), ...settingsSnapshot }
      : provider.getConfigSnapshot();

    // Tx1: lock booking row, enforce ownership + D-018 + DB expiry clock + < 3 attempts, mark payment_pending, create attempt
    const tx1Result = await this.db.transaction(async (tx) => {
      const prep = await this.bookingService.prepareForCheckout(rawReference, customerUserId, tx);
      if (!prep.ok) {
        if (prep.reason === 'not_found') {
          throw bookingNotFoundException();
        }
        if (prep.reason === 'email_not_verified') {
          throw bookingEmailNotVerifiedException();
        }
        throw bookingConflictException();
      }

      const booking = prep.booking;
      const returnUrl = validateAndNormalizeReturnUrl(
        input?.returnUrl,
        booking.reference,
        booking.contactLocale,
      );

      const countRes = await tx.execute<{ cnt: number }>(
        sql`SELECT COUNT(*)::int AS cnt FROM payments.payment_attempts WHERE booking_id = ${booking.id}`,
      );
      const attemptCount = countRes.rows[0]?.cnt ?? 0;
      if (attemptCount >= MAX_ATTEMPTS_PER_BOOKING) {
        throw paymentTooManyAttemptsException(MAX_ATTEMPTS_PER_BOOKING);
      }

      const [attempt] = await tx
        .insert(paymentsPaymentAttempts)
        .values({
          bookingId: booking.id,
          provider: provider.provider,
          providerRef: null,
          amountMinor: BigInt(booking.totalAmountMinor),
          currency: booking.currency,
          providerConfigSnapshot,
          status: 'initiated',
          version: 1,
        })
        .returning();

      if (!attempt) {
        throw new Error('Failed to insert payment attempt');
      }

      return { attempt, booking, returnUrl };
    });

    this.faultInjector?.maybeFail('checkout.after_tx1');

    const tourTitle = await this.resolveTourTitle(
      tx1Result.booking.productId,
      tx1Result.booking.contactLocale,
    );

    // External provider call OUTSIDE any DB transaction (10s timeout)
    let checkoutOutput: { providerRef: string; redirectUrl: string };
    try {
      checkoutOutput = await withTimeout(
        provider.createCheckout({
          attemptId: tx1Result.attempt.id,
          bookingReference: tx1Result.booking.reference,
          amountMinor: tx1Result.attempt.amountMinor,
          currency: tx1Result.attempt.currency.trim(),
          locale: tx1Result.booking.contactLocale,
          returnUrl: tx1Result.returnUrl,
          ...(clientIp ? { clientIp } : {}),
          holdExpiresAt: new Date(tx1Result.booking.holdExpiresAt),
          createdAt: tx1Result.attempt.createdAt,
          ...(tourTitle ? { tourTitle } : {}),
        }),
        CHECKOUT_TIMEOUT_MS,
        `${provider.provider}.createCheckout`,
      );
    } catch (err: unknown) {
      await this.failInitiatedAttemptOnProviderError(
        tx1Result.attempt.id,
        tx1Result.booking.id,
        err instanceof Error ? err.message : String(err),
      );
      if (err instanceof HttpException) {
        throw err;
      }
      throw paymentProviderUnavailableException();
    }

    this.faultInjector?.maybeFail('checkout.after_provider_before_tx2');

    // Tx2: persist provider_ref + enqueue outbox payment.initiated
    await this.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(paymentsPaymentAttempts)
        .set({
          providerRef: checkoutOutput.providerRef,
          version: tx1Result.attempt.version + 1,
        })
        .where(
          and(
            eq(paymentsPaymentAttempts.id, tx1Result.attempt.id),
            eq(paymentsPaymentAttempts.version, tx1Result.attempt.version),
          ),
        )
        .returning();

      if (!updated) {
        throw new Error(
          `Concurrent update while storing providerRef for attempt ${tx1Result.attempt.id}`,
        );
      }

      await this.outboxService.enqueue(tx, {
        aggregateType: 'payment_attempt',
        aggregateId: updated.id,
        eventType: 'payment.initiated',
        payload: {
          attemptId: updated.id,
          bookingId: updated.bookingId,
          provider: updated.provider,
          providerRef: updated.providerRef,
          amountMinor: updated.amountMinor.toString(),
          currency: updated.currency.trim(),
        },
      });
    });

    return {
      attemptId: tx1Result.attempt.id,
      provider: provider.provider,
      providerRef: checkoutOutput.providerRef,
      redirectUrl: checkoutOutput.redirectUrl,
    };
  }

  private async failInitiatedAttemptOnProviderError(
    attemptId: string,
    bookingId: string,
    errorDetail: string,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(paymentsPaymentAttempts)
        .where(eq(paymentsPaymentAttempts.id, attemptId))
        .for('update');

      if (!locked || locked.status !== 'initiated') {
        return;
      }

      const [updated] = await tx
        .update(paymentsPaymentAttempts)
        .set({
          status: 'failed',
          failureReason: 'provider_unavailable',
          completedAt: sql`now()`,
          version: locked.version + 1,
        })
        .where(
          and(
            eq(paymentsPaymentAttempts.id, locked.id),
            eq(paymentsPaymentAttempts.version, locked.version),
          ),
        )
        .returning();

      if (updated) {
        await this.outboxService.enqueue(tx, {
          aggregateType: 'payment_attempt',
          aggregateId: updated.id,
          eventType: 'payment.failed',
          payload: {
            attemptId: updated.id,
            bookingId,
            provider: updated.provider,
            failureReason: 'provider_unavailable',
          },
        });
      }
    });

    this.logger.warn(
      JSON.stringify({
        level: 'warn',
        event: 'checkout_provider_unavailable',
        attemptId,
        bookingId,
        message: errorDetail,
      }),
    );
  }

  async handleProviderInboxMessage(message: InboxMessage, tx: DatabaseTransaction): Promise<void> {
    const rawPayload = message.payload as Record<string, unknown>;
    const eventType =
      typeof rawPayload['eventType'] === 'string' ? rawPayload['eventType'].trim() : '';

    if (eventType === 'refund.succeeded' || eventType === 'refund.failed') {
      const refundVerification = parseRefundVerificationPayload(message);
      await this.refundService.handleRefundWebhook(tx, message.provider, refundVerification);
      return;
    }

    const verification = parseVerificationPayload(message);
    await this.processVerifiedOutcomeByProviderRef(tx, message.provider, verification, 'webhook');
  }

  /**
   * Handles VNPay IPN server-to-server callback (`GET /webhooks/vnpay/ipn`).
   * Preserves inbox deduplication, exact VNPay `RspCode` mapping, and zero-leak fault tolerance.
   */
  async handleVnpayIpn(rawQuery: Readonly<Record<string, unknown>>): Promise<VnpayIpnResponseDto> {
    const query = flattenExpressQuery(rawQuery);
    if (!query || !this.vnpayProvider) {
      return { RspCode: '97', Message: 'Invalid signature' };
    }

    let sigOk = false;
    try {
      sigOk = await this.vnpayProvider.verifyQuerySignature(query);
    } catch {
      return { RspCode: '97', Message: 'Invalid signature' };
    }
    if (!sigOk) {
      return { RspCode: '97', Message: 'Invalid signature' };
    }

    const fields = this.vnpayProvider.parseVerifiedIpnFields(query);
    if (!fields) {
      return { RspCode: '97', Message: 'Invalid signature' };
    }

    try {
      let [attempt] = await this.db
        .select()
        .from(paymentsPaymentAttempts)
        .where(
          and(
            eq(paymentsPaymentAttempts.provider, 'vnpay'),
            eq(paymentsPaymentAttempts.providerRef, fields.vnpTxnRef),
          ),
        )
        .limit(1);

      if (!attempt) {
        const [vnpTx] = await this.db
          .select()
          .from(paymentsVnpayTransactions)
          .where(eq(paymentsVnpayTransactions.vnpTxnRef, fields.vnpTxnRef))
          .limit(1);
        if (vnpTx) {
          const [byId] = await this.db
            .select()
            .from(paymentsPaymentAttempts)
            .where(eq(paymentsPaymentAttempts.id, vnpTx.attemptId))
            .limit(1);
          attempt = byId;
        }
      }

      if (!attempt) {
        return { RspCode: '01', Message: 'Order not found' };
      }

      const attemptCurrency = attempt.currency.trim();
      const expectedVnpAmount =
        attemptCurrency === 'VND' ? toVnpayAmount(attempt.amountMinor, 'VND') : -1n;
      const amountMatches = attemptCurrency === 'VND' && fields.vnpAmount === expectedVnpAmount;

      if (
        (attempt.status === 'succeeded' || attempt.status === 'refund_required') &&
        amountMatches
      ) {
        return { RspCode: '02', Message: 'Order already confirmed' };
      }
      if (
        attempt.status === 'failed' &&
        attempt.failureReason === 'amount_mismatch' &&
        !amountMatches
      ) {
        return { RspCode: '04', Message: 'Invalid amount' };
      }
      if (
        attempt.status === 'failed' &&
        attempt.failureReason !== 'amount_mismatch' &&
        amountMatches
      ) {
        return { RspCode: '00', Message: 'Confirm Success' };
      }

      const effectiveMinor =
        fields.vnpAmount % 100n === 0n ? fields.vnpAmount / 100n : fields.vnpAmount;
      const effectiveCurrency = amountMatches ? 'VND' : 'USD';
      const occurredAt = new Date().toISOString();

      await this.inboxService.receiveCanonicalizedWebhook({
        provider: 'vnpay',
        providerEventId: fields.dedupeKey,
        rawBody: buildVnpayHashData(query),
        payload: {
          eventId: fields.dedupeKey,
          providerRef: fields.vnpTxnRef,
          outcome: fields.outcome,
          amountMinor:
            attemptCurrency === 'VND' && fields.vnpAmount % 100n !== 0n
              ? (attempt.amountMinor + 1n).toString()
              : effectiveMinor.toString(),
          currency: fields.vnpAmount % 100n === 0n ? 'VND' : effectiveCurrency,
          occurredAt,
          vnpResponseCode: fields.vnpResponseCode,
          vnpTransactionStatus: fields.vnpTransactionStatus,
          vnpTransactionNo: fields.vnpTransactionNo,
          vnpPayDate: fields.vnpPayDate,
          query,
        },
      });

      await this.vnpayProvider.recordIpnObservation(fields);

      if (attempt.providerRef === null) {
        return { RspCode: '99', Message: 'Order pending confirmation' };
      }

      const verification: PaymentVerificationResult = {
        eventId: fields.dedupeKey,
        providerRef: fields.vnpTxnRef,
        outcome: fields.outcome,
        amountMinor:
          attemptCurrency === 'VND' && fields.vnpAmount % 100n !== 0n
            ? attempt.amountMinor + 1n
            : effectiveMinor,
        currency: 'VND',
        occurredAt,
      };

      const rspCode = await this.db.transaction(async (tx) => {
        const [inboxRow] = await tx
          .select()
          .from(inboxMessages)
          .where(
            and(
              eq(inboxMessages.provider, 'vnpay'),
              eq(inboxMessages.providerEventId, fields.dedupeKey),
            ),
          )
          .for('update');

        if (inboxRow?.processedAt !== null && inboxRow?.processedAt !== undefined) {
          const [freshAttempt] = await tx
            .select()
            .from(paymentsPaymentAttempts)
            .where(eq(paymentsPaymentAttempts.id, attempt.id))
            .limit(1);
          if (freshAttempt?.status === 'succeeded' || freshAttempt?.status === 'refund_required') {
            return '02' as const;
          }
          if (freshAttempt?.failureReason === 'amount_mismatch') {
            return '04' as const;
          }
          return '00' as const;
        }

        const outcome = await this.processVerifiedOutcomeByProviderRef(
          tx,
          'vnpay',
          verification,
          'webhook',
        );

        await tx
          .update(inboxMessages)
          .set({
            processedAt: sql`now()`,
            lastError: null,
          })
          .where(
            and(
              eq(inboxMessages.provider, 'vnpay'),
              eq(inboxMessages.providerEventId, fields.dedupeKey),
            ),
          );

        if (!amountMatches) {
          return '04' as const;
        }
        if (outcome === 'noop') {
          const [freshAttempt] = await tx
            .select()
            .from(paymentsPaymentAttempts)
            .where(eq(paymentsPaymentAttempts.id, attempt.id))
            .limit(1);
          if (freshAttempt?.status === 'succeeded' || freshAttempt?.status === 'refund_required') {
            return '02' as const;
          }
        }
        return '00' as const;
      });

      this.jobQueueService?.triggerOutboxRelayAsync();

      if (rspCode === '02') {
        return { RspCode: '02', Message: 'Order already confirmed' };
      }
      if (rspCode === '04') {
        return { RspCode: '04', Message: 'Invalid amount' };
      }
      return { RspCode: '00', Message: 'Confirm Success' };
    } catch (err: unknown) {
      if (err instanceof SimulatedCrash) {
        if (err.faultPoint === 'webhook.after_inbox_insert_before_handler') {
          throw err;
        }
        return { RspCode: '99', Message: 'Unknown error' };
      }
      this.logger.error(
        JSON.stringify({
          level: 'error',
          event: 'vnpay_ipn_processing_error',
          message: err instanceof Error ? err.message : String(err),
        }),
      );
      return { RspCode: '99', Message: 'Unknown error' };
    }
  }

  /**
   * Verifies VNPay browser return parameters (read-only/display only, never mutates state).
   */
  async verifyVnpayReturnRedirect(
    rawQuery: Readonly<Record<string, unknown>>,
    fallbackLocale: string,
  ): Promise<VnpayReturnVerifyResult> {
    const query = flattenExpressQuery(rawQuery);
    if (!query || !this.vnpayProvider) {
      return { ok: false, locale: fallbackLocale };
    }

    const sigOk = await this.vnpayProvider.verifyQuerySignature(query).catch(() => false);
    if (!sigOk) {
      return { ok: false, locale: fallbackLocale };
    }

    const vnpTxnRef = (query['vnp_TxnRef'] ?? '').trim();
    if (!vnpTxnRef) {
      return { ok: false, locale: fallbackLocale };
    }

    const [vnpTx] = await this.db
      .select({
        bookingReference: paymentsVnpayTransactions.bookingReference,
        attemptId: paymentsVnpayTransactions.attemptId,
      })
      .from(paymentsVnpayTransactions)
      .where(eq(paymentsVnpayTransactions.vnpTxnRef, vnpTxnRef))
      .limit(1);

    let bookingRef = vnpTx?.bookingReference ?? '';
    let locale = fallbackLocale;

    if (bookingRef) {
      const [bookingRow] = await this.db
        .select({ contactLocale: bookingBookings.contactLocale })
        .from(bookingBookings)
        .where(eq(bookingBookings.reference, bookingRef))
        .limit(1);
      if (bookingRow?.contactLocale) {
        locale = bookingRow.contactLocale.startsWith('en') ? 'en' : 'vi';
      }
    } else {
      const [attemptRow] = await this.db
        .select({ bookingId: paymentsPaymentAttempts.bookingId })
        .from(paymentsPaymentAttempts)
        .where(
          and(
            eq(paymentsPaymentAttempts.provider, 'vnpay'),
            eq(paymentsPaymentAttempts.providerRef, vnpTxnRef),
          ),
        )
        .limit(1);
      if (attemptRow) {
        const [bookingRow] = await this.db
          .select({
            reference: bookingBookings.reference,
            contactLocale: bookingBookings.contactLocale,
          })
          .from(bookingBookings)
          .where(eq(bookingBookings.id, attemptRow.bookingId))
          .limit(1);
        if (bookingRow) {
          bookingRef = bookingRow.reference;
          locale = bookingRow.contactLocale.startsWith('en') ? 'en' : 'vi';
        }
      }
    }

    if (!bookingRef) {
      return { ok: false, locale: fallbackLocale };
    }

    const params = new URLSearchParams();
    if (query['vnp_ResponseCode']) {
      params.set('vnp_ResponseCode', query['vnp_ResponseCode']);
    }
    if (query['vnp_TransactionStatus']) {
      params.set('vnp_TransactionStatus', query['vnp_TransactionStatus']);
    }

    const suffix = params.toString();
    const path = `/${locale}/bookings/${encodeURIComponent(bookingRef)}/return${suffix ? `?${suffix}` : ''}`;
    const publicWebBase = process.env['PUBLIC_WEB_BASE_URL']?.trim();
    const redirectUrl = publicWebBase ? `${publicWebBase.replace(/\/$/, '')}${path}` : path;
    return { ok: true, redirectUrl };
  }

  async processVerifiedOutcomeByProviderRef(
    tx: DatabaseTransaction,
    provider: string,
    verification: PaymentVerificationResult,
    source: 'webhook' | 'reconciliation',
  ): Promise<'processed' | 'noop'> {
    // 1. Lock the attempt FOR UPDATE first (strict topological lock order: attempt -> booking)
    const [attempt] = await tx
      .select()
      .from(paymentsPaymentAttempts)
      .where(
        and(
          eq(paymentsPaymentAttempts.provider, provider),
          eq(paymentsPaymentAttempts.providerRef, verification.providerRef),
        ),
      )
      .for('update');

    if (!attempt) {
      throw new Error(
        `Payment attempt not found for provider="${provider}" providerRef="${verification.providerRef}"`,
      );
    }

    return this.processLockedAttemptOutcome(tx, attempt, verification, source);
  }

  private async processLockedAttemptOutcome(
    tx: DatabaseTransaction,
    attempt: PaymentAttemptRow,
    verification: PaymentVerificationResult,
    source: 'webhook' | 'reconciliation',
  ): Promise<'processed' | 'noop'> {
    if (attempt.status !== 'initiated') {
      this.logger.log(
        JSON.stringify({
          level: 'info',
          event: 'payment_callback_already_terminal',
          attemptId: attempt.id,
          bookingId: attempt.bookingId,
          currentStatus: attempt.status,
          eventId: verification.eventId,
          source,
        }),
      );
      return 'noop';
    }

    const attemptCurrency = attempt.currency.trim();

    // 2. Verify amount & currency match the initiated attempt
    if (
      verification.amountMinor !== attempt.amountMinor ||
      verification.currency !== attemptCurrency
    ) {
      await tx
        .update(paymentsPaymentAttempts)
        .set({
          status: 'failed',
          failureReason: 'amount_mismatch',
          completedAt: sql`now()`,
          version: attempt.version + 1,
        })
        .where(
          and(
            eq(paymentsPaymentAttempts.id, attempt.id),
            eq(paymentsPaymentAttempts.version, attempt.version),
          ),
        );

      await this.outboxService.enqueue(tx, {
        aggregateType: 'payment_attempt',
        aggregateId: attempt.id,
        eventType: 'payment.amount_mismatch',
        payload: {
          attemptId: attempt.id,
          bookingId: attempt.bookingId,
          provider: attempt.provider,
          providerRef: verification.providerRef,
          expectedAmountMinor: attempt.amountMinor.toString(),
          expectedCurrency: attemptCurrency,
          receivedAmountMinor: verification.amountMinor.toString(),
          receivedCurrency: verification.currency,
        },
      });

      this.logger.error(
        JSON.stringify({
          level: 'error',
          event: 'payment_amount_mismatch',
          attemptId: attempt.id,
          bookingId: attempt.bookingId,
          provider: attempt.provider,
          expectedAmountMinor: attempt.amountMinor.toString(),
          receivedAmountMinor: verification.amountMinor.toString(),
          expectedCurrency: attemptCurrency,
          receivedCurrency: verification.currency,
        }),
      );

      return 'processed';
    }

    // 3. Provider reported failure -> attempt failed, booking stays untouched
    if (verification.outcome === 'failed') {
      await tx
        .update(paymentsPaymentAttempts)
        .set({
          status: 'failed',
          failureReason: 'provider_failed',
          completedAt: sql`now()`,
          version: attempt.version + 1,
        })
        .where(
          and(
            eq(paymentsPaymentAttempts.id, attempt.id),
            eq(paymentsPaymentAttempts.version, attempt.version),
          ),
        );

      await this.outboxService.enqueue(tx, {
        aggregateType: 'payment_attempt',
        aggregateId: attempt.id,
        eventType: 'payment.failed',
        payload: {
          attemptId: attempt.id,
          bookingId: attempt.bookingId,
          provider: attempt.provider,
          providerRef: verification.providerRef,
          failureReason: 'provider_failed',
        },
      });

      return 'processed';
    }

    // 4. Provider reported success -> confirm booking inside SAME transaction via BookingService
    const confirmRes = await this.bookingService.confirm(
      attempt.bookingId,
      verification.providerRef,
      { tx },
    );

    const effectiveDate = parseLocalDate(new Date().toISOString().slice(0, 10));
    const amountMoney = createMoney(attempt.amountMinor, attemptCurrency as CurrencyCode);
    const clearingAccount = await this.ledgerService.ensureAccount(tx, {
      code: `asset:psp_clearing:${attempt.provider}:${attemptCurrency}`,
      name: `PSP Clearing (${attempt.provider} ${attemptCurrency})`,
      type: 'asset',
      currency: attemptCurrency as CurrencyCode,
    });

    if (confirmRes.ok) {
      await tx
        .update(paymentsPaymentAttempts)
        .set({
          status: 'succeeded',
          completedAt: sql`now()`,
          version: attempt.version + 1,
        })
        .where(
          and(
            eq(paymentsPaymentAttempts.id, attempt.id),
            eq(paymentsPaymentAttempts.version, attempt.version),
          ),
        );

      this.faultInjector?.maybeFail('confirm.after_booking_update_before_ledger');

      const prepaymentsAccount = await this.ledgerService.ensureAccount(tx, {
        code: `liability:customer_prepayments:${attemptCurrency}`,
        name: `Customer Prepayments (${attemptCurrency})`,
        type: 'liability',
        currency: attemptCurrency as CurrencyCode,
      });

      await this.ledgerService.post(tx, {
        effectiveDate,
        description: `Payment captured for booking ${confirmRes.booking.reference} (${attempt.provider})`,
        sourceType: 'payment_attempt',
        sourceId: attempt.id,
        entryKind: 'payment_capture',
        lines: [
          {
            accountId: clearingAccount.id,
            side: 'debit',
            amount: amountMoney,
            memo: verification.providerRef,
          },
          {
            accountId: prepaymentsAccount.id,
            side: 'credit',
            amount: amountMoney,
            memo: confirmRes.booking.reference,
          },
        ],
      });

      await this.outboxService.enqueue(tx, {
        aggregateType: 'payment_attempt',
        aggregateId: attempt.id,
        eventType: 'payment.succeeded',
        payload: {
          attemptId: attempt.id,
          bookingId: attempt.bookingId,
          bookingReference: confirmRes.booking.reference,
          provider: attempt.provider,
          providerRef: verification.providerRef,
          amountMinor: attempt.amountMinor.toString(),
          currency: attemptCurrency,
          source,
        },
      });

      return 'processed';
    }

    // not_confirmable (expired/cancelled) or conflict (already confirmed by another attempt)
    const refundReason =
      confirmRes.reason === 'conflict' ? 'double_payment' : 'booking_not_confirmable';

    await tx
      .update(paymentsPaymentAttempts)
      .set({
        status: 'refund_required',
        failureReason: refundReason,
        completedAt: sql`now()`,
        version: attempt.version + 1,
      })
      .where(
        and(
          eq(paymentsPaymentAttempts.id, attempt.id),
          eq(paymentsPaymentAttempts.version, attempt.version),
        ),
      );

    const refundsPayableAccount = await this.ledgerService.ensureAccount(tx, {
      code: `liability:refunds_payable:${attemptCurrency}`,
      name: `Refunds Payable (${attemptCurrency})`,
      type: 'liability',
      currency: attemptCurrency as CurrencyCode,
    });

    await this.ledgerService.post(tx, {
      effectiveDate,
      description: `Late or duplicate capture requiring refund for booking ${attempt.bookingId}`,
      sourceType: 'payment_attempt',
      sourceId: attempt.id,
      entryKind: 'payment_refund_required',
      lines: [
        {
          accountId: clearingAccount.id,
          side: 'debit',
          amount: amountMoney,
          memo: verification.providerRef,
        },
        {
          accountId: refundsPayableAccount.id,
          side: 'credit',
          amount: amountMoney,
          memo: refundReason,
        },
      ],
    });

    await this.outboxService.enqueue(tx, {
      aggregateType: 'payment_attempt',
      aggregateId: attempt.id,
      eventType: 'payment.refund_required',
      payload: {
        attemptId: attempt.id,
        bookingId: attempt.bookingId,
        provider: attempt.provider,
        providerRef: verification.providerRef,
        reason: refundReason,
        amountMinor: attempt.amountMinor.toString(),
        currency: attemptCurrency,
        source,
      },
    });

    this.jobQueueService?.triggerOutboxRelayAsync();

    return 'processed';
  }

  async reconcilePending(options?: {
    readonly staleAfterMinutes?: number;
    readonly expireAfterMinutes?: number;
  }): Promise<{
    readonly checkedCount: number;
    readonly resolvedCount: number;
    readonly expiredCount: number;
  }> {
    const staleMinutes = options?.staleAfterMinutes ?? DEFAULT_STALE_MINUTES;
    const expireMinutes = options?.expireAfterMinutes ?? DEFAULT_EXPIRE_MINUTES;

    const candidates = await this.db
      .select()
      .from(paymentsPaymentAttempts)
      .where(
        and(
          eq(paymentsPaymentAttempts.status, 'initiated'),
          lte(
            paymentsPaymentAttempts.createdAt,
            sql`now() - (${staleMinutes} * interval '1 minute')`,
          ),
        ),
      );

    let checkedCount = 0;
    let resolvedCount = 0;
    let expiredCount = 0;

    for (const candidate of candidates) {
      checkedCount += 1;

      const provider = this.registry.get(candidate.provider);
      let resolvedProviderRef = candidate.providerRef;

      if (!resolvedProviderRef) {
        const existingCheckout = provider?.getCheckoutByAttemptId
          ? await provider.getCheckoutByAttemptId(candidate.id)
          : null;
        if (existingCheckout) {
          resolvedProviderRef = await this.recoverAttemptProviderRef(
            candidate.id,
            existingCheckout.providerRef,
          );
        }
        if (!resolvedProviderRef) {
          const didExpire = await this.expireAttemptIfOlderThan(candidate.id, expireMinutes);
          if (didExpire) {
            expiredCount += 1;
          }
          continue;
        }
      }

      if (!provider) {
        continue;
      }

      let remoteStatus: PaymentVerificationResult | 'pending';
      try {
        remoteStatus = await withTimeout(
          provider.getStatus(resolvedProviderRef),
          CHECKOUT_TIMEOUT_MS,
          `${provider.provider}.getStatus`,
        );
      } catch (err: unknown) {
        this.logger.warn(
          JSON.stringify({
            level: 'warn',
            event: 'reconciliation_get_status_failed',
            attemptId: candidate.id,
            provider: candidate.provider,
            message: err instanceof Error ? err.message : String(err),
          }),
        );
        continue;
      }

      if (remoteStatus === 'pending') {
        const didExpire = await this.expireAttemptIfOlderThan(candidate.id, expireMinutes);
        if (didExpire) {
          expiredCount += 1;
        }
        continue;
      }

      const outcome = await this.db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(paymentsPaymentAttempts)
          .where(eq(paymentsPaymentAttempts.id, candidate.id))
          .for('update');
        if (!locked) {
          return 'noop' as const;
        }
        return this.processLockedAttemptOutcome(tx, locked, remoteStatus, 'reconciliation');
      });

      if (outcome === 'processed') {
        resolvedCount += 1;
      }
    }

    return { checkedCount, resolvedCount, expiredCount };
  }

  private async recoverAttemptProviderRef(
    attemptId: string,
    providerRef: string,
  ): Promise<string | null> {
    return this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(paymentsPaymentAttempts)
        .where(eq(paymentsPaymentAttempts.id, attemptId))
        .for('update');

      if (!locked || locked.status !== 'initiated') {
        return null;
      }
      if (locked.providerRef) {
        return locked.providerRef;
      }

      const [updated] = await tx
        .update(paymentsPaymentAttempts)
        .set({
          providerRef,
          version: locked.version + 1,
        })
        .where(
          and(
            eq(paymentsPaymentAttempts.id, locked.id),
            eq(paymentsPaymentAttempts.version, locked.version),
          ),
        )
        .returning();

      if (!updated) {
        return null;
      }

      await this.outboxService.enqueue(tx, {
        aggregateType: 'payment_attempt',
        aggregateId: updated.id,
        eventType: 'payment.initiated',
        payload: {
          attemptId: updated.id,
          bookingId: updated.bookingId,
          provider: updated.provider,
          providerRef: updated.providerRef,
          amountMinor: updated.amountMinor.toString(),
          currency: updated.currency.trim(),
          recoveredBy: 'reconciliation',
        },
      });

      return updated.providerRef;
    });
  }

  private async expireAttemptIfOlderThan(
    attemptId: string,
    expireAfterMinutes: number,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(paymentsPaymentAttempts)
        .where(
          and(
            eq(paymentsPaymentAttempts.id, attemptId),
            eq(paymentsPaymentAttempts.status, 'initiated'),
            lte(
              paymentsPaymentAttempts.createdAt,
              sql`now() - (${expireAfterMinutes} * interval '1 minute')`,
            ),
          ),
        )
        .for('update');

      if (!locked) {
        return false;
      }

      const [updated] = await tx
        .update(paymentsPaymentAttempts)
        .set({
          status: 'expired',
          completedAt: sql`now()`,
          version: locked.version + 1,
        })
        .where(
          and(
            eq(paymentsPaymentAttempts.id, locked.id),
            eq(paymentsPaymentAttempts.version, locked.version),
          ),
        )
        .returning();

      if (!updated) {
        return false;
      }

      await this.outboxService.enqueue(tx, {
        aggregateType: 'payment_attempt',
        aggregateId: updated.id,
        eventType: 'payment.expired',
        payload: {
          attemptId: updated.id,
          bookingId: updated.bookingId,
          provider: updated.provider,
          providerRef: updated.providerRef,
        },
      });

      return true;
    });
  }

  async getPaymentSummaryForBooking(bookingId: string): Promise<BookingPaymentSummaryDto> {
    const rows = await this.db
      .select({ status: paymentsPaymentAttempts.status })
      .from(paymentsPaymentAttempts)
      .where(eq(paymentsPaymentAttempts.bookingId, bookingId))
      .orderBy(desc(paymentsPaymentAttempts.createdAt), desc(paymentsPaymentAttempts.id));

    return {
      status: rows[0]?.status ?? null,
      attemptCount: rows.length,
    };
  }

  async getRefundSummaryForBooking(bookingId: string): Promise<BookingRefundSummaryDto | null> {
    return this.refundService.getRefundSummaryForBooking(bookingId);
  }

  async getAdminBookingRecords(bookingId: string) {
    const attemptRows = await this.db
      .select()
      .from(paymentsPaymentAttempts)
      .where(eq(paymentsPaymentAttempts.bookingId, bookingId))
      .orderBy(desc(paymentsPaymentAttempts.createdAt), desc(paymentsPaymentAttempts.id));

    const refundRows = await this.db
      .select()
      .from(paymentsRefunds)
      .where(eq(paymentsRefunds.bookingId, bookingId))
      .orderBy(desc(paymentsRefunds.createdAt), desc(paymentsRefunds.id));

    return {
      attempts: attemptRows.map((row) => ({
        id: row.id,
        provider: row.provider,
        providerRef: row.providerRef,
        amountMinor: row.amountMinor.toString(),
        currency: row.currency.trim(),
        status: row.status,
        failureReason: row.failureReason,
        createdAt: row.createdAt.toISOString(),
        completedAt: row.completedAt ? row.completedAt.toISOString() : null,
      })),
      refunds: refundRows.map((row) => ({
        id: row.id,
        paymentAttemptId: row.paymentAttemptId,
        provider: row.provider,
        amountMinor: row.amountMinor.toString(),
        currency: row.currency.trim(),
        reason: row.reason,
        status: row.status,
        providerRefundRef: row.providerRefundRef,
        attempts: row.attempts,
        lastError: row.lastError,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        completedAt: row.completedAt ? row.completedAt.toISOString() : null,
      })),
    };
  }

  /**
   * Read-only port method for Finance reconciliation: per-currency expected totals as of `asOf`.
   */
  async getPaymentLedgerExpectedTotalsByCurrency(
    asOf: Date,
  ): Promise<ReadonlyMap<string, PaymentCurrencyExpectedTotals>> {
    const capturedRes = await this.db.execute(sql`
      SELECT TRIM(currency) AS currency, COALESCE(SUM(amount_minor), 0)::text AS total
      FROM payments.payment_attempts
      WHERE status IN ('succeeded', 'refund_required')
        AND (completed_at IS NULL OR completed_at <= ${asOf})
      GROUP BY TRIM(currency)
    `);

    const settledRefundsRes = await this.db.execute(sql`
      SELECT TRIM(currency) AS currency, COALESCE(SUM(amount_minor), 0)::text AS total
      FROM payments.refunds
      WHERE status = 'succeeded'
        AND completed_at IS NOT NULL
        AND completed_at <= ${asOf}
      GROUP BY TRIM(currency)
    `);

    const openRefundsRes = await this.db.execute(sql`
      SELECT TRIM(currency) AS currency, COALESCE(SUM(amount_minor), 0)::text AS total
      FROM payments.refunds
      WHERE status IN ('requested', 'processing', 'failed', 'manual_review')
        AND created_at <= ${asOf}
      GROUP BY TRIM(currency)
    `);

    const unrefundedRes = await this.db.execute(sql`
      SELECT TRIM(a.currency) AS currency, COALESCE(SUM(a.amount_minor), 0)::text AS total
      FROM payments.payment_attempts a
      WHERE a.status = 'refund_required'
        AND (a.completed_at IS NULL OR a.completed_at <= ${asOf})
        AND NOT EXISTS (
          SELECT 1 FROM payments.refunds r
          WHERE r.payment_attempt_id = a.id
            AND r.created_at <= ${asOf}
        )
      GROUP BY TRIM(a.currency)
    `);

    const acc = new Map<
      string,
      {
        capturedMinor: bigint;
        settledRefundsMinor: bigint;
        openRefundsMinor: bigint;
        unrefundedRefundRequiredMinor: bigint;
      }
    >();

    const ensure = (currency: string) => {
      let entry = acc.get(currency);
      if (!entry) {
        entry = {
          capturedMinor: 0n,
          settledRefundsMinor: 0n,
          openRefundsMinor: 0n,
          unrefundedRefundRequiredMinor: 0n,
        };
        acc.set(currency, entry);
      }
      return entry;
    };

    for (const row of capturedRes.rows) {
      ensure(String(row['currency'])).capturedMinor = BigInt(String(row['total']));
    }
    for (const row of settledRefundsRes.rows) {
      ensure(String(row['currency'])).settledRefundsMinor = BigInt(String(row['total']));
    }
    for (const row of openRefundsRes.rows) {
      ensure(String(row['currency'])).openRefundsMinor = BigInt(String(row['total']));
    }
    for (const row of unrefundedRes.rows) {
      ensure(String(row['currency'])).unrefundedRefundRequiredMinor = BigInt(String(row['total']));
    }

    return acc;
  }

  /**
   * Read-only reconciliation checks owned by Payments:
   * - Check 2: Booking <-> payment_attempts & refund_required coverage
   * - Check 3: Payment attempts <-> mock_psp_transactions settlement
   * - Check 5: Stuck initiated attempts (>60 min) & manual_review refunds (warnings)
   */
  async runReconciliationChecks(asOf: Date): Promise<readonly ReconciliationFinding[]> {
    const findings: ReconciliationFinding[] = [];
    const bookings = await this.bookingService.getBookingReconciliationSnapshots(asOf);
    const bookingsById = new Map(bookings.map((b) => [b.id, b]));

    const attempts = await this.db
      .select()
      .from(paymentsPaymentAttempts)
      .where(lte(paymentsPaymentAttempts.createdAt, asOf));

    const refunds = await this.db
      .select()
      .from(paymentsRefunds)
      .where(lte(paymentsRefunds.createdAt, asOf));

    const mockTxs = await this.db.select().from(paymentsMockPspTransactions);

    const attemptsById = new Map(attempts.map((a) => [a.id, a]));
    const succeededByBooking = new Map<string, PaymentAttemptRow[]>();
    const refundAttemptIds = new Set(refunds.map((r) => r.paymentAttemptId));

    for (const attempt of attempts) {
      if (attempt.status === 'succeeded') {
        const list = succeededByBooking.get(attempt.bookingId) ?? [];
        list.push(attempt);
        succeededByBooking.set(attempt.bookingId, list);
      }
    }

    // Check 2a: every confirmed booking has 1 matching succeeded attempt
    for (const booking of bookings) {
      if (booking.status !== 'confirmed') {
        continue;
      }
      const matching = succeededByBooking.get(booking.id) ?? [];
      if (matching.length === 0) {
        findings.push({
          code: 'BOOKING_CONFIRMED_MISSING_SUCCEEDED_ATTEMPT',
          severity: 'error',
          entityType: 'booking',
          entityId: booking.id,
          details: { reference: booking.reference },
        });
        continue;
      }
      if (matching.length > 1) {
        findings.push({
          code: 'BOOKING_CONFIRMED_MULTIPLE_SUCCEEDED_ATTEMPTS',
          severity: 'error',
          entityType: 'booking',
          entityId: booking.id,
          details: { reference: booking.reference, attemptCount: matching.length },
        });
        continue;
      }

      const attempt = matching[0]!;
      if (attempt.amountMinor !== booking.totalAmountMinor) {
        findings.push({
          code: 'PAYMENT_AMOUNT_MISMATCH',
          severity: 'error',
          entityType: 'payment_attempt',
          entityId: attempt.id,
          details: {
            bookingId: booking.id,
            reference: booking.reference,
            bookingAmountMinor: booking.totalAmountMinor.toString(),
            attemptAmountMinor: attempt.amountMinor.toString(),
          },
        });
      }
      if (attempt.currency.trim() !== booking.currency.trim()) {
        findings.push({
          code: 'PAYMENT_CURRENCY_MISMATCH',
          severity: 'error',
          entityType: 'payment_attempt',
          entityId: attempt.id,
          details: {
            bookingId: booking.id,
            reference: booking.reference,
            bookingCurrency: booking.currency.trim(),
            attemptCurrency: attempt.currency.trim(),
          },
        });
      }
      if (booking.paymentRef !== attempt.providerRef) {
        findings.push({
          code: 'BOOKING_PAYMENT_REF_MISMATCH',
          severity: 'error',
          entityType: 'booking',
          entityId: booking.id,
          details: {
            reference: booking.reference,
            bookingPaymentRef: booking.paymentRef,
            attemptProviderRef: attempt.providerRef,
          },
        });
      }
    }

    // Check 2b & 2c & Check 5 initiated attempts
    const staleThresholdMs = asOf.getTime() - 60 * 60_000;
    for (const attempt of attempts) {
      const attemptBooking = bookingsById.get(attempt.bookingId);
      if (attempt.status === 'succeeded') {
        if (
          !attemptBooking ||
          (attemptBooking.status !== 'confirmed' && attemptBooking.status !== 'cancelled')
        ) {
          findings.push({
            code: 'PAYMENT_SUCCEEDED_INVALID_BOOKING_STATUS',
            severity: 'error',
            entityType: 'payment_attempt',
            entityId: attempt.id,
            details: {
              bookingId: attempt.bookingId,
              ...(attemptBooking ? { reference: attemptBooking.reference } : {}),
              bookingStatus: attemptBooking?.status ?? 'missing',
            },
          });
        }
      } else if (attempt.status === 'refund_required' && !refundAttemptIds.has(attempt.id)) {
        findings.push({
          code: 'PAYMENT_REFUND_REQUIRED_MISSING_REFUND',
          severity: 'error',
          entityType: 'payment_attempt',
          entityId: attempt.id,
          details: {
            bookingId: attempt.bookingId,
            ...(attemptBooking ? { reference: attemptBooking.reference } : {}),
          },
        });
      } else if (attempt.status === 'initiated' && attempt.createdAt.getTime() < staleThresholdMs) {
        findings.push({
          code: 'PAYMENT_STUCK_INITIATED',
          severity: 'warning',
          entityType: 'payment_attempt',
          entityId: attempt.id,
          details: {
            bookingId: attempt.bookingId,
            ...(attemptBooking ? { reference: attemptBooking.reference } : {}),
            createdAt: attempt.createdAt.toISOString(),
          },
        });
      }
    }

    // Check 3: Provider-agnostic PSP settlement <-> payment attempts
    const mockTxByAttemptId = new Map(mockTxs.map((tx) => [tx.attemptId, tx]));
    for (const tx of mockTxs) {
      if (tx.status !== 'succeeded') {
        continue;
      }
      const txTimestamp = tx.occurredAt ?? tx.updatedAt;
      if (txTimestamp.getTime() > asOf.getTime()) {
        continue;
      }
      const attempt = attemptsById.get(tx.attemptId);
      if (!attempt || (attempt.status !== 'succeeded' && attempt.status !== 'refund_required')) {
        findings.push({
          code: 'PSP_SETTLEMENT_MISSING_ATTEMPT',
          severity: 'error',
          entityType: 'mock_psp_transaction',
          entityId: tx.id,
          details: {
            attemptId: tx.attemptId,
            providerRef: tx.providerRef,
            attemptStatus: attempt?.status ?? 'missing',
          },
        });
        continue;
      }
      if (
        tx.amountMinor !== attempt.amountMinor ||
        tx.currency.trim() !== attempt.currency.trim()
      ) {
        findings.push({
          code: 'PSP_SETTLEMENT_AMOUNT_MISMATCH',
          severity: 'error',
          entityType: 'mock_psp_transaction',
          entityId: tx.id,
          details: {
            attemptId: attempt.id,
            pspAmountMinor: tx.amountMinor.toString(),
            attemptAmountMinor: attempt.amountMinor.toString(),
            pspCurrency: tx.currency.trim(),
            attemptCurrency: attempt.currency.trim(),
          },
        });
      }
    }

    const vnpayTxs = await this.db.select().from(paymentsVnpayTransactions);

    // Ensure VNPay attempts needing authoritative verification have a stored querydr result
    if (this.vnpayProvider) {
      for (const vnpTx of vnpayTxs) {
        const querydr = vnpTx.lastQuerydrPayload;
        const alreadyQueryDrSettled =
          querydr &&
          querydr['vnp_ResponseCode'] === '00' &&
          querydr['vnp_TransactionStatus'] === '00';
        if (alreadyQueryDrSettled) {
          continue;
        }
        const attempt = attemptsById.get(vnpTx.attemptId);
        const attemptSettled =
          attempt &&
          attempt.provider === 'vnpay' &&
          (attempt.status === 'succeeded' || attempt.status === 'refund_required') &&
          (!attempt.completedAt || attempt.completedAt.getTime() <= asOf.getTime());
        const ipnClaimedSuccess =
          vnpTx.lastResponseCode === '00' && vnpTx.lastTransactionStatus === '00';

        if (attemptSettled || ipnClaimedSuccess) {
          await this.vnpayProvider.executeQueryDr(vnpTx.vnpTxnRef).catch(() => null);
        }
      }
    }

    const refreshedVnpayTxs = await this.db.select().from(paymentsVnpayTransactions);
    const refreshedVnpayByAttemptId = new Map(refreshedVnpayTxs.map((tx) => [tx.attemptId, tx]));

    for (const vnpTx of refreshedVnpayTxs) {
      const qdr = vnpTx.lastQuerydrPayload;
      const attempt = attemptsById.get(vnpTx.attemptId);
      const isSettled = qdr
        ? qdr['vnp_ResponseCode'] === '00' && qdr['vnp_TransactionStatus'] === '00'
        : !this.vnpayProvider &&
          vnpTx.lastResponseCode === '00' &&
          vnpTx.lastTransactionStatus === '00' &&
          attempt?.failureReason !== 'amount_mismatch';
      if (!isSettled) {
        continue;
      }
      if (vnpTx.createdAt.getTime() > asOf.getTime()) {
        continue;
      }
      if (!attempt || (attempt.status !== 'succeeded' && attempt.status !== 'refund_required')) {
        findings.push({
          code: 'PSP_SETTLEMENT_MISSING_ATTEMPT',
          severity: 'error',
          entityType: 'vnpay_transaction',
          entityId: vnpTx.id,
          details: {
            attemptId: vnpTx.attemptId,
            providerRef: vnpTx.vnpTxnRef,
            attemptStatus: attempt?.status ?? 'missing',
          },
        });
      }
    }

    for (const attempt of attempts) {
      if (attempt.status !== 'succeeded' && attempt.status !== 'refund_required') {
        continue;
      }
      if (attempt.completedAt && attempt.completedAt.getTime() > asOf.getTime()) {
        continue;
      }

      if (attempt.provider === 'mock') {
        const mockTx = mockTxByAttemptId.get(attempt.id);
        if (
          !mockTx ||
          mockTx.status !== 'succeeded' ||
          mockTx.amountMinor !== attempt.amountMinor ||
          mockTx.currency.trim() !== attempt.currency.trim()
        ) {
          findings.push({
            code: 'ATTEMPT_MISSING_PSP_SETTLEMENT',
            severity: 'error',
            entityType: 'payment_attempt',
            entityId: attempt.id,
            details: {
              provider: 'mock',
              providerRef: attempt.providerRef,
              mockTxStatus: mockTx?.status ?? 'missing',
            },
          });
        }
      } else if (attempt.provider === 'vnpay') {
        const vnpTx = refreshedVnpayByAttemptId.get(attempt.id);
        const querydr = vnpTx?.lastQuerydrPayload;
        const settledInQueryDr =
          querydr &&
          querydr['vnp_ResponseCode'] === '00' &&
          querydr['vnp_TransactionStatus'] === '00';
        const rawQdrAmount =
          querydr &&
          (typeof querydr['vnp_Amount'] === 'string' || typeof querydr['vnp_Amount'] === 'number')
            ? String(querydr['vnp_Amount'])
            : '';
        const expectedVnpAmount =
          attempt.currency.trim() === 'VND' ? toVnpayAmount(attempt.amountMinor, 'VND') : -1n;

        if (!settledInQueryDr) {
          findings.push({
            code: 'ATTEMPT_MISSING_PSP_SETTLEMENT',
            severity: 'error',
            entityType: 'payment_attempt',
            entityId: attempt.id,
            details: {
              provider: 'vnpay',
              providerRef: attempt.providerRef,
              querydrStatus:
                typeof querydr?.['vnp_TransactionStatus'] === 'string'
                  ? querydr['vnp_TransactionStatus']
                  : 'missing',
            },
          });
        } else if (!/^\d+$/.test(rawQdrAmount) || BigInt(rawQdrAmount) !== expectedVnpAmount) {
          findings.push({
            code: 'PSP_SETTLEMENT_AMOUNT_MISMATCH',
            severity: 'error',
            entityType: 'vnpay_transaction',
            entityId: vnpTx.id,
            details: {
              attemptId: attempt.id,
              pspAmountMinor: rawQdrAmount,
              attemptExpectedVnpAmount: expectedVnpAmount.toString(),
            },
          });
        }
      }
    }

    // Check 5: refunds in manual_review
    for (const refund of refunds) {
      if (refund.status === 'manual_review') {
        const refundBooking = bookingsById.get(refund.bookingId);
        findings.push({
          code: 'REFUND_MANUAL_REVIEW',
          severity: 'warning',
          entityType: 'refund',
          entityId: refund.id,
          details: {
            bookingId: refund.bookingId,
            ...(refundBooking ? { reference: refundBooking.reference } : {}),
            amountMinor: refund.amountMinor.toString(),
            currency: refund.currency.trim(),
            reason: refund.reason,
          },
        });
      }
    }

    return findings;
  }
}
