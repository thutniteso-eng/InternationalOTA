import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

export function paymentTooManyAttemptsException(maxAttempts: number): ConflictException {
  return new ConflictException({
    message: `Maximum number of payment attempts (${maxAttempts}) reached for this booking.`,
    i18nKey: 'payments.checkout.tooManyAttempts',
    i18nParams: { maxAttempts },
    errorCode: 'too_many_attempts',
  });
}

export function paymentNoProviderException(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    message: 'No payment provider is currently available.',
    i18nKey: 'payments.checkout.noProvider',
    errorCode: 'no_provider',
  });
}

export function paymentProviderUnavailableException(): BadGatewayException {
  return new BadGatewayException({
    message: 'The payment gateway is temporarily unavailable.',
    i18nKey: 'payments.checkout.providerUnavailable',
    errorCode: 'provider_unavailable',
  });
}

export function paymentInvalidReturnUrlException(): BadRequestException {
  return new BadRequestException({
    message: 'Invalid return URL.',
    i18nKey: 'payments.checkout.invalidReturnUrl',
    errorCode: 'invalid_return_url',
  });
}

export function mockTransactionNotFoundException(): NotFoundException {
  return new NotFoundException({
    message: 'Mock payment transaction was not found.',
    i18nKey: 'payments.mock.notFound',
    errorCode: 'not_found',
  });
}

export function paymentRefundNotFoundException(): NotFoundException {
  return new NotFoundException({
    message: 'Refund was not found.',
    i18nKey: 'payments.refund.notFound',
    errorCode: 'not_found',
  });
}

export function paymentRefundNotRetryableException(): ConflictException {
  return new ConflictException({
    message: 'Refund can only be retried from manual_review status.',
    i18nKey: 'payments.refund.notRetryable',
    errorCode: 'refund_not_retryable',
  });
}

export function departureCancelReasonRequiredException(): BadRequestException {
  return new BadRequestException({
    message: 'A non-empty cancellation reason is required.',
    i18nKey: 'payments.departureCancel.reasonRequired',
    errorCode: 'reason_required',
  });
}

export function paymentProviderRequiredException(): BadRequestException {
  return new BadRequestException({
    message: 'A payment provider selection is required when multiple providers are enabled.',
    i18nKey: 'payments.checkout.providerRequired',
    errorCode: 'provider_required',
  });
}

export function paymentInvalidProviderException(provider: string): BadRequestException {
  return new BadRequestException({
    message: `Payment provider "${provider}" is not enabled or supported.`,
    i18nKey: 'payments.checkout.invalidProvider',
    errorCode: 'invalid_provider',
  });
}

export function paymentProviderNotConfiguredException(
  provider: string,
): ServiceUnavailableException {
  return new ServiceUnavailableException({
    message: `Payment provider "${provider}" is not configured yet.`,
    i18nKey: 'payments.checkout.notConfigured',
    errorCode: 'not_configured',
  });
}
