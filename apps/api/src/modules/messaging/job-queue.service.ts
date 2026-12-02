import { type DatabaseClient, idempotencyKeys, lt, sql } from '@internationalota/db';
import {
  OPS_RECONCILIATION_WORKER_PORT,
  type OpsReconciliationWorkerPort,
  resolveAppEnv,
} from '@internationalota/shared';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { PgBoss } from 'pg-boss';
import { DRIZZLE_DB } from '../../database/database.module.js';
import { InboxService } from './inbox.service.js';
import {
  BOOKING_EXPIRY_WORKER_PORT,
  type BookingExpiryWorkerPort,
  DEPARTURE_BOOKING_CANCEL_WORKER_PORT,
  type DepartureBookingCancelWorkerPort,
  MOCK_PSP_DELAYED_CALLBACK_WORKER_PORT,
  type MockPspDelayedCallbackWorkerPort,
  NOTIFICATION_EMAIL_SENDER_WORKER_PORT,
  type NotificationEmailSenderWorkerPort,
  PAYMENT_RECONCILIATION_WORKER_PORT,
  type PaymentReconciliationWorkerPort,
  REFUND_EXECUTOR_WORKER_PORT,
  type RefundExecutorWorkerPort,
  VNPAY_SIM_DELAYED_IPN_WORKER_PORT,
  type VnpaySimDelayedIpnWorkerPort,
} from './messaging.types.js';
import { OutboxService } from './outbox.service.js';

export const QUEUE_OUTBOX_RELAY = 'outbox-relay';
export const QUEUE_INBOX_RELAY = 'inbox-relay';
export const QUEUE_IDEMPOTENCY_CLEANUP = 'idempotency-keys-cleanup';
export const QUEUE_BOOKING_EXPIRY = 'booking-hold-expiry';
export const QUEUE_PAYMENT_RECONCILIATION = 'payment-reconciliation';
export const QUEUE_MOCK_PSP_DELAYED_CALLBACK = 'mock-psp-delayed-callback';
export const QUEUE_VNPAY_SIM_DELAYED_IPN = 'vnpay-sim-delayed-ipn';
export const QUEUE_REFUND_EXECUTOR = 'refund-executor';
export const QUEUE_DEPARTURE_BOOKING_CANCEL = 'departure-booking-cancel';
export const QUEUE_NOTIFICATION_EMAIL_SEND = 'notification-email-send';
export const QUEUE_OPS_DAILY_RECONCILIATION = 'ops-daily-reconciliation';

const EXPIRY_WORKER_BATCH_LIMIT = 50;

/**
 * Manages the pg-boss PostgreSQL job queue, relay loops, scheduled jobs
 * (`idempotency-keys-cleanup`), and graceful shutdown lifecycle.
 */
@Injectable()
export class JobQueueService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(JobQueueService.name);
  private boss: PgBoss | null = null;
  private started = false;
  private bookingExpiryWorker: BookingExpiryWorkerPort | null = null;
  private paymentReconciliationWorker: PaymentReconciliationWorkerPort | null = null;
  private mockDelayedCallbackWorker: MockPspDelayedCallbackWorkerPort | null = null;
  private vnpaySimDelayedIpnWorker: VnpaySimDelayedIpnWorkerPort | null = null;
  private refundExecutorWorker: RefundExecutorWorkerPort | null = null;
  private departureBookingCancelWorker: DepartureBookingCancelWorkerPort | null = null;
  private notificationEmailSenderWorker: NotificationEmailSenderWorkerPort | null = null;
  private opsReconciliationWorker: OpsReconciliationWorkerPort | null = null;

  constructor(
    @Inject(DRIZZLE_DB) private readonly db: DatabaseClient,
    private readonly outboxService: OutboxService,
    private readonly inboxService: InboxService,
    private readonly moduleRef: ModuleRef,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      this.bookingExpiryWorker = this.moduleRef.get<BookingExpiryWorkerPort>(
        BOOKING_EXPIRY_WORKER_PORT,
        { strict: false },
      );
    } catch {
      this.bookingExpiryWorker = null;
      this.logger.warn(
        JSON.stringify({
          level: 'warn',
          event: 'booking_expiry_worker_unbound',
          message: 'BOOKING_EXPIRY_WORKER_PORT is not registered in this application context.',
        }),
      );
    }

    try {
      this.paymentReconciliationWorker = this.moduleRef.get<PaymentReconciliationWorkerPort>(
        PAYMENT_RECONCILIATION_WORKER_PORT,
        { strict: false },
      );
    } catch {
      this.paymentReconciliationWorker = null;
    }

    try {
      this.mockDelayedCallbackWorker = this.moduleRef.get<MockPspDelayedCallbackWorkerPort>(
        MOCK_PSP_DELAYED_CALLBACK_WORKER_PORT,
        { strict: false },
      );
    } catch {
      this.mockDelayedCallbackWorker = null;
    }

    try {
      this.vnpaySimDelayedIpnWorker = this.moduleRef.get<VnpaySimDelayedIpnWorkerPort>(
        VNPAY_SIM_DELAYED_IPN_WORKER_PORT,
        { strict: false },
      );
    } catch {
      this.vnpaySimDelayedIpnWorker = null;
    }

    try {
      this.refundExecutorWorker = this.moduleRef.get<RefundExecutorWorkerPort>(
        REFUND_EXECUTOR_WORKER_PORT,
        { strict: false },
      );
    } catch {
      this.refundExecutorWorker = null;
    }

    try {
      this.departureBookingCancelWorker = this.moduleRef.get<DepartureBookingCancelWorkerPort>(
        DEPARTURE_BOOKING_CANCEL_WORKER_PORT,
        { strict: false },
      );
    } catch {
      this.departureBookingCancelWorker = null;
    }

    try {
      this.notificationEmailSenderWorker = this.moduleRef.get<NotificationEmailSenderWorkerPort>(
        NOTIFICATION_EMAIL_SENDER_WORKER_PORT,
        { strict: false },
      );
    } catch {
      this.notificationEmailSenderWorker = null;
    }

    try {
      this.opsReconciliationWorker = this.moduleRef.get<OpsReconciliationWorkerPort>(
        OPS_RECONCILIATION_WORKER_PORT,
        { strict: false },
      );
    } catch {
      this.opsReconciliationWorker = null;
    }

    if (process.env['PG_BOSS_DISABLED'] === 'true') {
      return;
    }

    const connectionString = process.env['DATABASE_URL'];
    if (!connectionString) {
      throw new Error('DATABASE_URL is required to start pg-boss JobQueueService.');
    }

    const appEnv = resolveAppEnv();
    const shouldMigrateSchema =
      process.env['PG_BOSS_MIGRATE'] !== 'false' && (appEnv === 'local' || appEnv === 'test');

    const boss = new PgBoss({
      connectionString,
      migrate: shouldMigrateSchema,
      createSchema: shouldMigrateSchema,
      supervise: process.env['NODE_ENV'] !== 'test' && shouldMigrateSchema,
      schedule: true,
    });

    boss.on('error', (err) => {
      this.logger.error(
        JSON.stringify({
          level: 'error',
          event: 'pg_boss_error',
          message: err.message,
        }),
      );
    });

    await boss.start();
    this.boss = boss;
    this.started = true;

    await boss.createQueue(QUEUE_OUTBOX_RELAY);
    await boss.createQueue(QUEUE_INBOX_RELAY);
    await boss.createQueue(QUEUE_IDEMPOTENCY_CLEANUP);
    await boss.createQueue(QUEUE_BOOKING_EXPIRY);
    await boss.createQueue(QUEUE_PAYMENT_RECONCILIATION);
    await boss.createQueue(QUEUE_MOCK_PSP_DELAYED_CALLBACK);
    await boss.createQueue(QUEUE_VNPAY_SIM_DELAYED_IPN);
    await boss.createQueue(QUEUE_REFUND_EXECUTOR);
    await boss.createQueue(QUEUE_DEPARTURE_BOOKING_CANCEL);
    await boss.createQueue(QUEUE_NOTIFICATION_EMAIL_SEND);
    await boss.createQueue(QUEUE_OPS_DAILY_RECONCILIATION);

    await boss.work(QUEUE_OUTBOX_RELAY, async () => {
      let processed = 0;
      do {
        processed = await this.outboxService.relayBatch();
      } while (processed > 0 && !this.outboxService.isShuttingDown());
    });

    await boss.work(QUEUE_INBOX_RELAY, async () => {
      let processed = 0;
      let anyProcessed = false;
      do {
        processed = await this.inboxService.relayBatch();
        if (processed > 0) {
          anyProcessed = true;
        }
      } while (processed > 0 && !this.inboxService.isShuttingDown());
      if (anyProcessed) {
        this.triggerOutboxRelayAsync();
      }
    });

    await boss.work(QUEUE_IDEMPOTENCY_CLEANUP, async () => {
      await this.cleanupExpiredIdempotencyKeys();
    });

    await boss.work(QUEUE_BOOKING_EXPIRY, async () => {
      await this.runBookingExpiryBatch();
    });

    await boss.work(QUEUE_PAYMENT_RECONCILIATION, async () => {
      await this.runPaymentReconciliationBatch();
    });

    await boss.work(QUEUE_MOCK_PSP_DELAYED_CALLBACK, async (jobs) => {
      if (!this.mockDelayedCallbackWorker) {
        return;
      }
      for (const job of jobs) {
        const data = (job.data ?? {}) as Record<string, unknown>;
        await this.mockDelayedCallbackWorker.deliverDelayedCallback(data);
      }
    });

    await boss.work(QUEUE_VNPAY_SIM_DELAYED_IPN, async (jobs) => {
      if (!this.vnpaySimDelayedIpnWorker) {
        return;
      }
      for (const job of jobs) {
        const data = (job.data ?? {}) as Record<string, unknown>;
        await this.vnpaySimDelayedIpnWorker.deliverDelayedIpn(data);
      }
    });

    await boss.work(QUEUE_REFUND_EXECUTOR, async () => {
      if (!this.refundExecutorWorker) {
        return;
      }
      await this.refundExecutorWorker.processDueRefunds();
    });

    await boss.work(QUEUE_DEPARTURE_BOOKING_CANCEL, async (jobs) => {
      if (!this.departureBookingCancelWorker) {
        return;
      }
      for (const job of jobs) {
        const data = (job.data ?? {}) as Record<string, unknown>;
        await this.departureBookingCancelWorker.executeDepartureBookingCancel(data);
      }
    });

    await boss.work(QUEUE_NOTIFICATION_EMAIL_SEND, async () => {
      if (!this.notificationEmailSenderWorker) {
        return;
      }
      await this.notificationEmailSenderWorker.processDueEmails();
    });

    await boss.work(QUEUE_OPS_DAILY_RECONCILIATION, async () => {
      if (!this.opsReconciliationWorker) {
        return;
      }
      await this.opsReconciliationWorker.runScheduledReconciliation();
    });

    // Daily cleanup of expired platform.idempotency_keys rows
    await boss.schedule(QUEUE_IDEMPOTENCY_CLEANUP, '0 3 * * *');
    await boss.schedule(QUEUE_OUTBOX_RELAY, '* * * * *');
    await boss.schedule(QUEUE_INBOX_RELAY, '* * * * *');
    await boss.schedule(QUEUE_BOOKING_EXPIRY, '* * * * *');
    await boss.schedule(QUEUE_PAYMENT_RECONCILIATION, '*/5 * * * *');
    await boss.schedule(QUEUE_REFUND_EXECUTOR, '* * * * *');
    await boss.schedule(QUEUE_NOTIFICATION_EMAIL_SEND, '* * * * *');
    await boss.schedule(
      QUEUE_OPS_DAILY_RECONCILIATION,
      '0 2 * * *',
      {},
      { tz: 'Asia/Ho_Chi_Minh' },
    );

    this.logger.log(
      JSON.stringify({
        level: 'info',
        event: 'booking_expiry_job_scheduled',
        queue: QUEUE_BOOKING_EXPIRY,
        cron: '* * * * *',
      }),
    );
  }

  /**
   * Drains due booking holds via the registered BookingExpiryWorkerPort (idempotent under SKIP LOCKED).
   */
  async runBookingExpiryBatch(): Promise<{ expiredCount: number; skippedCount: number }> {
    if (!this.bookingExpiryWorker) {
      return { expiredCount: 0, skippedCount: 0 };
    }
    let totalExpired = 0;
    let totalSkipped = 0;
    let lastExpired = 0;
    do {
      const res = await this.bookingExpiryWorker.expireDue({ limit: EXPIRY_WORKER_BATCH_LIMIT });
      totalExpired += res.expiredCount;
      totalSkipped += res.skippedCount;
      lastExpired = res.expiredCount;
    } while (lastExpired === EXPIRY_WORKER_BATCH_LIMIT && !this.outboxService.isShuttingDown());

    this.logger.log(
      JSON.stringify({
        level: 'info',
        event: 'booking_expiry_job_completed',
        expiredCount: totalExpired,
        skippedCount: totalSkipped,
      }),
    );

    return { expiredCount: totalExpired, skippedCount: totalSkipped };
  }

  /**
   * Deletes expired rows (`expires_at < now()`) from `platform.idempotency_keys`.
   * Returns the number of deleted rows.
   */
  async cleanupExpiredIdempotencyKeys(): Promise<number> {
    const deleted = await this.db
      .delete(idempotencyKeys)
      .where(lt(idempotencyKeys.expiresAt, sql`now()`))
      .returning({ key: idempotencyKeys.key });

    this.logger.log(
      JSON.stringify({
        level: 'info',
        event: 'idempotency_keys_cleanup_completed',
        deletedCount: deleted.length,
      }),
    );

    return deleted.length;
  }

  /**
   * Triggers an immediate pg-boss job on the given queue (e.g. for tests or manual dispatch).
   */
  isStarted(): boolean {
    return this.started && this.boss !== null;
  }

  async sendJob(
    queueName: string,
    data: Record<string, unknown> = {},
    options?: { readonly startAfter?: number; readonly singletonKey?: string },
  ): Promise<string | null> {
    if (!this.boss || !this.started) {
      throw new Error('JobQueueService is not started');
    }
    const sendOpts: { startAfter?: number; singletonKey?: string } = {};
    if (options?.startAfter !== undefined) {
      sendOpts.startAfter = options.startAfter;
    }
    if (options?.singletonKey !== undefined) {
      sendOpts.singletonKey = options.singletonKey;
    }
    if (Object.keys(sendOpts).length > 0) {
      return this.boss.send(queueName, data, sendOpts);
    }
    return this.boss.send(queueName, data);
  }

  triggerInboxRelayAsync(): void {
    if (!this.boss || !this.started) {
      return;
    }
    void this.boss.send(QUEUE_INBOX_RELAY, {}).catch(() => undefined);
  }

  triggerOutboxRelayAsync(): void {
    if (!this.boss || !this.started) {
      return;
    }
    void this.boss.send(QUEUE_OUTBOX_RELAY, {}).catch(() => undefined);
  }

  triggerRefundExecutorAsync(): void {
    if (!this.boss || !this.started) {
      return;
    }
    void this.boss.send(QUEUE_REFUND_EXECUTOR, {}).catch(() => undefined);
  }

  triggerNotificationSenderAsync(): void {
    if (!this.boss || !this.started) {
      return;
    }
    void this.boss.send(QUEUE_NOTIFICATION_EMAIL_SEND, {}).catch(() => undefined);
  }

  async runPaymentReconciliationBatch(): Promise<{
    checkedCount: number;
    resolvedCount: number;
    expiredCount: number;
  }> {
    if (!this.paymentReconciliationWorker) {
      return { checkedCount: 0, resolvedCount: 0, expiredCount: 0 };
    }
    const res = await this.paymentReconciliationWorker.reconcilePending();
    this.logger.log(
      JSON.stringify({
        level: 'info',
        event: 'payment_reconciliation_job_completed',
        checkedCount: res.checkedCount,
        resolvedCount: res.resolvedCount,
        expiredCount: res.expiredCount,
      }),
    );
    return res;
  }

  /**
   * Graceful shutdown: stop claiming new work, wait for in-flight handlers, then close pg-boss.
   */
  async onApplicationShutdown(): Promise<void> {
    this.outboxService.beginShutdown();
    this.inboxService.beginShutdown();

    if (this.boss && this.started) {
      this.started = false;
      try {
        await this.boss.stop({ graceful: true, timeout: 10_000 });
      } catch (err: unknown) {
        this.logger.warn(
          JSON.stringify({
            level: 'warn',
            event: 'pg_boss_stop_warning',
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      }
      this.boss = null;
    }

    await Promise.all([this.outboxService.waitForInFlight(), this.inboxService.waitForInFlight()]);
  }
}
