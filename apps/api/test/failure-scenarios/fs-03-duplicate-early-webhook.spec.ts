import {
  and,
  bookingEvents,
  eq,
  financeJournalEntries,
  inboxMessages,
  paymentsPaymentAttempts,
} from '@internationalota/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  bootFailureScenarioHarness,
  FAILURE_SUITE_PROVIDERS,
  type FailureScenarioHarness,
  findBookingRow,
  type SignedInActor,
} from './harness.js';

describe.each(FAILURE_SUITE_PROVIDERS)(
  'FS-03 (%s): Duplicate and early webhook before provider_ref is stored',
  (provider) => {
    let h: FailureScenarioHarness;
    let customer: SignedInActor;

    beforeAll(async () => {
      h = await bootFailureScenarioHarness({ faultInjection: true, provider });
      customer = await h.signUpVerifiedCustomer('fs03-cust@example.com', 'Webhook Early');
    }, 60_000);

    afterAll(async () => {
      await h?.teardown();
    });

    it('recovers early webhook delivered before provider_ref is stored + 5x concurrent copies into 1 confirmation and 1 ledger posting', async () => {
      const departureId = await h.generateDeparture({ capacity: 10 });
      const quote = await h.getQuote(departureId, 1, 'vi');
      const hold = await h.holdBooking(customer.cookie, departureId, quote.snapshotHash, {
        contactEmail: customer.email,
      });
      expect(hold.status).toBe(201);

      // 1. Crash checkout right after provider creates checkout, BEFORE tx2 stores provider_ref
      h.faultInjector.arm('checkout.after_provider_before_tx2', 1);
      const crashedCheckout = await h.checkoutBooking(
        customer.cookie,
        hold.body.reference,
        h.nextIdemKey('fs03-early'),
      );
      expect(crashedCheckout.status).toBe(500);

      const [attemptRow] = await h.db
        .select()
        .from(paymentsPaymentAttempts)
        .where(eq(paymentsPaymentAttempts.bookingId, hold.body.id));
      expect(attemptRow?.providerRef).toBeNull();

      // 2. Callback arrives 5x concurrently BEFORE payment_attempts.provider_ref is stored
      const { eventId, statuses } = await h.deliverSuccessWebhookBatch({
        attemptId: attemptRow!.id,
        amountMinor: attemptRow!.amountMinor,
        count: 5,
      });
      for (const status of statuses) {
        expect(status).toBe(200);
      }

      const inboxRows = await h.db
        .select()
        .from(inboxMessages)
        .where(eq(inboxMessages.providerEventId, eventId));
      expect(inboxRows).toHaveLength(1);

      // Early relay while provider_ref is still null fails safely and stays retryable
      await h.inboxService.relayBatch({ baseBackoffMs: 0 });
      const [earlyAttempt] = await h.db
        .select()
        .from(paymentsPaymentAttempts)
        .where(eq(paymentsPaymentAttempts.id, attemptRow!.id));
      expect(earlyAttempt?.status).toBe('initiated');

      // 3. Recovery via reconciliation job (restores provider_ref) + inbox retry
      const reconRes = await h.paymentsService.reconcilePending({ staleAfterMinutes: 0 });
      expect(reconRes.resolvedCount).toBe(1);

      await h.drainAllWorkers();

      const finalBooking = await findBookingRow(h.db, hold.body.reference);
      expect(finalBooking?.status).toBe('confirmed');

      const confirmEvents = await h.db
        .select()
        .from(bookingEvents)
        .where(
          and(eq(bookingEvents.bookingId, hold.body.id), eq(bookingEvents.toStatus, 'confirmed')),
        );
      expect(confirmEvents).toHaveLength(1);

      const captureEntries = await h.db
        .select()
        .from(financeJournalEntries)
        .where(
          and(
            eq(financeJournalEntries.sourceType, 'payment_attempt'),
            eq(financeJournalEntries.sourceId, attemptRow!.id),
            eq(financeJournalEntries.entryKind, 'payment_capture'),
          ),
        );
      expect(captureEntries).toHaveLength(1);

      await h.assertReconciliationOk(`fs-03-duplicate-early-webhook-${provider}`);
    });
  },
);
