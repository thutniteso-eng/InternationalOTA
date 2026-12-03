import { formatInstant, type BuiltinLocale } from '@internationalota/i18n';
import type {
  BookingAcceptedDocs,
  LegalDocType,
  LineDiffEntry,
  SignUpAcceptedDocs,
} from '@internationalota/shared';
import { adminApiFetch, createAdminIdempotencyKey, type AdminApiResult } from './admin-api';
import { getApiInternalBaseUrl } from './catalog-api';
import type { PublicCompanyDto } from './settings-api';

export type LegalDocumentStatus = 'draft' | 'published';

export interface LegalDocSummaryDto {
  readonly docType: LegalDocType;
  readonly version: number;
  readonly locale: string;
  readonly title: string;
  readonly effectiveFrom: string;
  readonly isLawyerReviewed: boolean;
}

export interface PublicLegalDocDto {
  readonly id: string;
  readonly docType: LegalDocType;
  readonly version: number;
  readonly locale: string;
  readonly title: string;
  readonly bodyMarkdown: string;
  readonly renderedHtml: string;
  readonly status: LegalDocumentStatus;
  readonly effectiveFrom: string;
  readonly isLawyerReviewed: boolean;
  readonly publishedAt: string | null;
  readonly createdAt: string;
}

export interface PublicLegalVersionItemDto {
  readonly version: number;
  readonly title: string;
  readonly effectiveFrom: string;
  readonly isLawyerReviewed: boolean;
  readonly publishedAt: string | null;
  readonly isCurrent: boolean;
}

export interface PublicLegalVersionsResponse {
  readonly docType: LegalDocType;
  readonly locale: string;
  readonly currentVersion: number | null;
  readonly versions: readonly PublicLegalVersionItemDto[];
}

export interface PublicLegalCurrentResponse {
  readonly locale: string;
  readonly documents: readonly LegalDocSummaryDto[];
  readonly versions: Record<LegalDocType, number>;
}

export interface AdminLegalDocVersionDto {
  readonly id: string;
  readonly docType: LegalDocType;
  readonly version: number;
  readonly locale: string;
  readonly title: string;
  readonly bodyMarkdown: string;
  readonly status: LegalDocumentStatus;
  readonly effectiveFrom: string | null;
  readonly isLawyerReviewed: boolean;
  readonly lawyerReviewedBy: string | null;
  readonly lawyerReviewedAt: string | null;
  readonly publishedBy: string | null;
  readonly publishedAt: string | null;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly isCurrent: boolean;
}

export interface AdminLegalDocOverviewItemDto {
  readonly docType: LegalDocType;
  readonly locale: string;
  readonly currentVersion: number | null;
  readonly latestVersion: number;
  readonly isLawyerReviewed: boolean;
  readonly hasDraft: boolean;
  readonly currentTitle: string;
  readonly effectiveFrom: string | null;
}

export interface AdminLegalOverviewResponse {
  readonly locale: string;
  readonly documents: readonly AdminLegalDocOverviewItemDto[];
}

export interface AdminLegalDetailResponse {
  readonly docType: LegalDocType;
  readonly locale: string;
  readonly currentVersion: number | null;
  readonly company: PublicCompanyDto;
  readonly versions: readonly AdminLegalDocVersionDto[];
}

export interface AdminLegalPreviewResponse {
  readonly docType: LegalDocType;
  readonly locale: string;
  readonly title: string;
  readonly resolvedMarkdown: string;
  readonly renderedHtml: string;
  readonly unknownPlaceholders: readonly string[];
  readonly diffFromCurrent: readonly LineDiffEntry[];
}

export const DEFAULT_SIGNUP_LEGAL_VERSIONS: SignUpAcceptedDocs = {
  terms: 1,
  privacy: 1,
};

export const DEFAULT_BOOKING_LEGAL_VERSIONS: BookingAcceptedDocs = {
  terms: 1,
  privacy: 1,
  cancellation_refund: 1,
};

export function formatLegalDate(iso: string | null, locale: BuiltinLocale): string {
  if (!iso) {
    return '—';
  }
  return formatInstant(iso, locale, 'Asia/Ho_Chi_Minh');
}

export async function fetchPublicLegalCurrent(
  locale: BuiltinLocale,
  fetchFn: typeof fetch = fetch,
): Promise<PublicLegalCurrentResponse | null> {
  try {
    const res = await fetchFn(
      `${getApiInternalBaseUrl()}/public/legal/current?locale=${encodeURIComponent(locale)}`,
      { cache: 'no-store' },
    );
    if (!res.ok) {
      return null;
    }
    return (await res.json()) as PublicLegalCurrentResponse;
  } catch {
    return null;
  }
}

export async function fetchPublicLegalDocument(
  docType: LegalDocType,
  locale: BuiltinLocale,
  version?: number,
  fetchFn: typeof fetch = fetch,
): Promise<PublicLegalDocDto | null> {
  try {
    const params = new URLSearchParams({ locale });
    if (typeof version === 'number' && Number.isInteger(version) && version > 0) {
      params.set('version', String(version));
    }
    const res = await fetchFn(
      `${getApiInternalBaseUrl()}/public/legal/${encodeURIComponent(docType)}?${params.toString()}`,
      { cache: 'no-store' },
    );
    if (!res.ok) {
      return null;
    }
    return (await res.json()) as PublicLegalDocDto;
  } catch {
    return null;
  }
}

export async function fetchPublicLegalVersions(
  docType: LegalDocType,
  locale: BuiltinLocale,
  fetchFn: typeof fetch = fetch,
): Promise<PublicLegalVersionsResponse | null> {
  try {
    const res = await fetchFn(
      `${getApiInternalBaseUrl()}/public/legal/${encodeURIComponent(docType)}/versions?locale=${encodeURIComponent(locale)}`,
      { cache: 'no-store' },
    );
    if (!res.ok) {
      return null;
    }
    return (await res.json()) as PublicLegalVersionsResponse;
  } catch {
    return null;
  }
}

export async function fetchBrowserPublicLegalCurrent(
  locale: BuiltinLocale,
  fetchFn: typeof fetch = fetch,
): Promise<PublicLegalCurrentResponse | null> {
  try {
    const res = await fetchFn(`/api/public/legal/current?locale=${encodeURIComponent(locale)}`, {
      cache: 'no-store',
    });
    if (!res.ok) {
      return null;
    }
    return (await res.json()) as PublicLegalCurrentResponse;
  } catch {
    return null;
  }
}

export async function fetchAdminLegalOverview(
  locale: BuiltinLocale,
  fetchFn: typeof fetch = fetch,
): Promise<AdminApiResult<AdminLegalOverviewResponse>> {
  return adminApiFetch<AdminLegalOverviewResponse>(
    `/api/admin/legal?locale=${encodeURIComponent(locale)}`,
    {},
    fetchFn,
  );
}

export async function fetchAdminLegalDetail(
  docType: LegalDocType,
  locale: BuiltinLocale,
  fetchFn: typeof fetch = fetch,
): Promise<AdminApiResult<AdminLegalDetailResponse>> {
  return adminApiFetch<AdminLegalDetailResponse>(
    `/api/admin/legal/${encodeURIComponent(docType)}/${encodeURIComponent(locale)}`,
    {},
    fetchFn,
  );
}

export async function previewAdminLegalDocument(
  docType: LegalDocType,
  locale: BuiltinLocale,
  payload: { readonly title?: string; readonly bodyMarkdown: string },
  fetchFn: typeof fetch = fetch,
): Promise<AdminApiResult<AdminLegalPreviewResponse>> {
  return adminApiFetch<AdminLegalPreviewResponse>(
    `/api/admin/legal/${encodeURIComponent(docType)}/${encodeURIComponent(locale)}/preview`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    fetchFn,
  );
}

export async function createAdminLegalDraft(
  docType: LegalDocType,
  locale: BuiltinLocale,
  payload: { readonly title: string; readonly bodyMarkdown: string; readonly reason?: string },
  idempotencyKey = createAdminIdempotencyKey('legal-draft'),
  fetchFn: typeof fetch = fetch,
): Promise<AdminApiResult<AdminLegalDocVersionDto>> {
  return adminApiFetch<AdminLegalDocVersionDto>(
    `/api/admin/legal/${encodeURIComponent(docType)}/${encodeURIComponent(locale)}/drafts`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(payload),
    },
    fetchFn,
  );
}

export async function publishAdminLegalVersion(
  docType: LegalDocType,
  locale: BuiltinLocale,
  version: number,
  payload: { readonly effectiveFrom?: string | null; readonly reason: string },
  idempotencyKey = createAdminIdempotencyKey('legal-publish'),
  fetchFn: typeof fetch = fetch,
): Promise<AdminApiResult<AdminLegalDocVersionDto>> {
  return adminApiFetch<AdminLegalDocVersionDto>(
    `/api/admin/legal/${encodeURIComponent(docType)}/${encodeURIComponent(locale)}/versions/${version}/publish`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(payload),
    },
    fetchFn,
  );
}

export async function updateAdminLegalLawyerReview(
  docType: LegalDocType,
  locale: BuiltinLocale,
  version: number,
  payload: { readonly isLawyerReviewed: boolean; readonly reason: string },
  idempotencyKey = createAdminIdempotencyKey('legal-review'),
  fetchFn: typeof fetch = fetch,
): Promise<AdminApiResult<AdminLegalDocVersionDto>> {
  return adminApiFetch<AdminLegalDocVersionDto>(
    `/api/admin/legal/${encodeURIComponent(docType)}/${encodeURIComponent(locale)}/versions/${version}/lawyer-review`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(payload),
    },
    fetchFn,
  );
}
