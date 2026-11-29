import { Injectable } from '@nestjs/common';
import type { WebhookVerificationResult } from '../messaging/index.js';
import { paymentProviderNotConfiguredException } from './payments.errors.js';
import type {
  CreateCheckoutOutput,
  CreateRefundOutput,
  PaymentProvider,
  PaymentVerificationResult,
} from './payments.types.js';

/**
 * Placeholder VNPay PaymentProvider adapter for R-1 until the full VNPay adapter
 * + simulator lands in TASK-R-2. Reports `503 not_configured` when invoked.
 */
@Injectable()
export class VnpayStubPaymentProvider implements PaymentProvider {
  readonly provider = 'vnpay';
  readonly webhookSlug = 'vnpay';

  getConfigSnapshot(): Record<string, unknown> {
    return {
      provider: this.provider,
      webhookSlug: this.webhookSlug,
      stub: true,
    };
  }

  createCheckout(): Promise<CreateCheckoutOutput> {
    return Promise.reject(paymentProviderNotConfiguredException(this.provider));
  }

  refund(): Promise<CreateRefundOutput> {
    return Promise.reject(paymentProviderNotConfiguredException(this.provider));
  }

  verify(): WebhookVerificationResult {
    throw paymentProviderNotConfiguredException(this.provider);
  }

  verifyWebhook(): PaymentVerificationResult {
    throw paymentProviderNotConfiguredException(this.provider);
  }

  getStatus(): Promise<PaymentVerificationResult | 'pending'> {
    return Promise.reject(paymentProviderNotConfiguredException(this.provider));
  }
}
