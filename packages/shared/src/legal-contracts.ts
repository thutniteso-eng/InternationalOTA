import type { LegalConsentDocType } from './legal-markdown.js';

export interface SignUpAcceptedDocs {
  readonly terms: number;
  readonly privacy: number;
}

export interface BookingAcceptedDocs {
  readonly terms: number;
  readonly privacy: number;
  readonly cancellation_refund: number;
}

export interface RecordedLegalConsentDto {
  readonly id: string;
  readonly subjectType: 'user' | 'booking';
  readonly subjectId: string;
  readonly docType: LegalConsentDocType;
  readonly docVersion: number;
  readonly locale: string;
  readonly acceptedAt: string;
  readonly ipHash: string | null;
  readonly userAgentHash: string | null;
}

export interface SignUpConsentValidationResult {
  readonly ok: true;
  readonly acceptedVersions: SignUpAcceptedDocs;
  readonly locale: string;
}

export interface SignUpConsentValidationFailure {
  readonly ok: false;
  readonly reason: 'missing' | 'stale';
  readonly currentVersions: SignUpAcceptedDocs;
}

export interface LegalConsentPort {
  validateSignUpConsent(input: {
    readonly acceptedDocs?: unknown;
    readonly locale?: string | undefined;
  }): Promise<SignUpConsentValidationResult | SignUpConsentValidationFailure>;

  recordSignUpConsents(params: {
    readonly userId: string;
    readonly locale: string;
    readonly acceptedVersions: SignUpAcceptedDocs;
    readonly rawIp: string | null;
    readonly rawUserAgent: string | null;
  }): Promise<void>;

  validateAndRecordBookingConsents(
    tx: unknown,
    params: {
      readonly bookingId: string;
      readonly locale: string;
      readonly acceptedDocs: unknown;
      readonly tourPolicyVersion: number;
      readonly rawIp: string | null;
      readonly rawUserAgent: string | null;
    },
  ): Promise<void>;

  validateBookingConsentsOrThrow(params: {
    readonly acceptedDocs: unknown;
    readonly locale: string;
  }): Promise<BookingAcceptedDocs>;

  recordBookingConsents(
    tx: unknown,
    params: {
      readonly bookingId: string;
      readonly locale: string;
      readonly acceptedVersions: BookingAcceptedDocs;
      readonly tourPolicyVersion: number;
      readonly rawIp: string | null;
      readonly rawUserAgent: string | null;
    },
  ): Promise<void>;

  getConsentsForBooking(bookingId: string): Promise<readonly RecordedLegalConsentDto[]>;
}
