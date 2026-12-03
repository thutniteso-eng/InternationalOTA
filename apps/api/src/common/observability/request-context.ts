import { AsyncLocalStorage } from 'node:async_hooks';
import { uuidv7 } from '@internationalota/db';
import type { SignUpAcceptedDocs } from '@internationalota/shared';

export const REQUEST_ID_REGEX = /^[A-Za-z0-9._-]{8,64}$/;

export interface PendingSignUpLegalConsent {
  readonly locale: string;
  readonly acceptedVersions: SignUpAcceptedDocs;
  readonly rawIp: string | null;
  readonly rawUserAgent: string | null;
}

export interface RequestContextStore {
  requestId: string;
  locale?: string;
  pendingSignUpLegalConsent?: PendingSignUpLegalConsent;
}

const requestContextStorage = new AsyncLocalStorage<RequestContextStore>();

/**
 * Accepts an incoming `X-Request-Id` header value only if it matches
 * `^[A-Za-z0-9._-]{8,64}$`; otherwise generates a fresh UUIDv7.
 */
export function resolveRequestId(headerValue: string | string[] | undefined): string {
  if (typeof headerValue === 'string' && REQUEST_ID_REGEX.test(headerValue)) {
    return headerValue;
  }
  return uuidv7();
}

export function getRequestId(): string | undefined {
  return requestContextStorage.getStore()?.requestId;
}

export function getRequestLocale(): string | undefined {
  return requestContextStorage.getStore()?.locale;
}

export function setPendingSignUpLegalConsent(consent: PendingSignUpLegalConsent): void {
  const store = requestContextStorage.getStore();
  if (store) {
    store.pendingSignUpLegalConsent = consent;
  }
}

export function getPendingSignUpLegalConsent(): PendingSignUpLegalConsent | undefined {
  return requestContextStorage.getStore()?.pendingSignUpLegalConsent;
}

export function runWithRequestContext<T>(requestId: string, fn: () => T, locale?: string): T {
  return requestContextStorage.run({ requestId, ...(locale ? { locale } : {}) }, fn);
}
