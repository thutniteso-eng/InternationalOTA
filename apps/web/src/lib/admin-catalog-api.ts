import type { BuiltinLocale } from '@internationalota/i18n';
import { adminApiFetch, createAdminIdempotencyKey } from './admin-api';

export type SupplierStatus = 'active' | 'suspended';
export type ProductKind = 'tour' | 'activity' | 'transfer';
export type ProductStatus = 'draft' | 'published' | 'archived';
export type DepartureStatus = 'open' | 'closed' | 'cancelled';

export interface SupplierRecord {
  readonly id: string;
  readonly name: string;
  readonly legalName: string | null;
  readonly countryAlpha2: string;
  readonly status: SupplierStatus;
  readonly contactEmail: string | null;
  readonly contactPhone: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SupplierListResponse {
  readonly items: readonly SupplierRecord[];
}

export interface ProductTranslationDto {
  readonly productId: string;
  readonly locale: string;
  readonly title: string;
  readonly slug: string;
  readonly summary: string;
  readonly description: string;
  readonly highlights: readonly string[];
  readonly inclusions: readonly string[];
  readonly exclusions: readonly string[];
}

export interface ProductImageDto {
  readonly id: string;
  readonly url: string;
  readonly sort: number;
  readonly alt: Record<string, string>;
}

export type ProductImageHeadWarningCode =
  | 'blocked_destination'
  | 'redirect_not_followed'
  | 'non_2xx'
  | 'invalid_content_type'
  | 'too_large'
  | 'fetch_failed';

export interface ProductImageHeadWarningDto {
  readonly url: string;
  readonly ok: false;
  readonly warningCode: ProductImageHeadWarningCode;
}

export interface ProductImageHeadCheckResult {
  readonly url: string;
  readonly ok: boolean;
  readonly statusCode?: number | null;
  readonly contentType?: string | null;
  readonly contentLengthBytes?: number | null;
  readonly warningCode: ProductImageHeadWarningCode | null;
  readonly message?: string | null;
}

export interface SetProductImagesResult {
  readonly images: readonly ProductImageDto[];
  readonly warnings: readonly ProductImageHeadWarningDto[];
}

export interface ProductPublishChecklistDto {
  readonly supplierActive: boolean;
  readonly missingLocales: readonly string[];
  readonly hasLocation: boolean;
  readonly hasTimeZone: boolean;
  readonly readyToPublish: boolean;
}

export interface PublicFromPriceDto {
  readonly currency: string;
  readonly amountMinor: string;
  readonly formatted: string;
}

export interface AdminCatalogProductDto {
  readonly id: string;
  readonly supplierId: string;
  readonly supplierName?: string | null;
  readonly supplierStatus?: SupplierStatus | null;
  readonly kind: ProductKind;
  readonly status: ProductStatus;
  readonly countryAlpha2: string;
  readonly region: string;
  readonly location: { readonly lat: number; readonly lng: number } | null;
  readonly meetingPointNote: string | null;
  readonly timeZone: string;
  readonly durationMinutes: number | null;
  readonly publishedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly titleVi?: string | null;
  readonly titleEn?: string | null;
  readonly slugVi?: string | null;
  readonly slugEn?: string | null;
  readonly nextDepartureAt?: string | null;
  readonly fromPrice?: PublicFromPriceDto | null;
  readonly publishChecklist?: ProductPublishChecklistDto;
  readonly translations?: readonly ProductTranslationDto[];
  readonly images?: readonly ProductImageDto[];
}

export interface AdminProductListResponse {
  readonly items: readonly AdminCatalogProductDto[];
  readonly nextCursor: string | null;
}

export interface SlugifyResponseDto {
  readonly text: string;
  readonly locale: string;
  readonly slug: string;
  readonly available: boolean;
}

export interface AdminReferenceDataDto {
  readonly countries: readonly { readonly alpha2: string; readonly nameEn: string }[];
  readonly timeZones: readonly {
    readonly name: string;
    readonly countryAlpha2: string | null;
  }[];
  readonly currencies: readonly {
    readonly code: string;
    readonly minorUnits: number | null;
    readonly nameEn: string;
  }[];
}

export interface PriceListItemDto {
  readonly paxType: 'adult' | 'child' | 'infant';
  readonly amountMinor: string;
  readonly minAge: number;
  readonly maxAge: number | null;
  readonly occupiesSeat: boolean;
}

export interface AdminPriceListDto {
  readonly id: string;
  readonly productId: string;
  readonly version: number;
  readonly currency: string;
  readonly validFrom: string;
  readonly validTo: string | null;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly items: readonly PriceListItemDto[];
}

export interface CancellationRuleDto {
  readonly hoursBeforeStart: number;
  readonly refundPercent: number;
}

export interface AdminCancellationPolicyDto {
  readonly id: string;
  readonly productId: string;
  readonly version: number;
  readonly rules: readonly CancellationRuleDto[];
  readonly weatherClause: string | null;
  readonly createdAt: string;
}

export interface AdminDepartureDto {
  readonly id: string;
  readonly productId: string;
  readonly localDate: string;
  readonly localTime: string;
  readonly startsAt: string;
  readonly capacity: number;
  readonly allocated: number;
  readonly remaining: number;
  readonly status: DepartureStatus;
  readonly bookingCutoffMinutes: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PreviewDepartureSampleItem {
  readonly localDate: string;
  readonly localTime: string;
  readonly startsAt: string;
  readonly alreadyExists: boolean;
}

export interface PreviewDeparturesResult {
  readonly toCreate: number;
  readonly toSkip: number;
  readonly sample: readonly PreviewDepartureSampleItem[];
}

export interface GenerateDeparturesResult {
  readonly createdCount: number;
  readonly skippedCount: number;
  readonly createdIds: readonly string[];
}

function writeHeaders(keyPrefix: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'Idempotency-Key': createAdminIdempotencyKey(keyPrefix),
  };
}

export function fetchAdminSuppliers(
  params: { readonly status?: string; readonly q?: string; readonly limit?: number } = {},
  fetchFn: typeof fetch = fetch,
) {
  const sp = new URLSearchParams();
  if (params.status) sp.set('status', params.status);
  if (params.q) sp.set('q', params.q);
  if (params.limit) sp.set('limit', String(params.limit));
  const qs = sp.toString();
  return adminApiFetch<SupplierListResponse>(
    `/api/admin/suppliers${qs ? `?${qs}` : ''}`,
    {},
    fetchFn,
  );
}

export function createAdminSupplier(
  body: {
    readonly name: string;
    readonly legalName?: string | null;
    readonly countryAlpha2: string;
    readonly contactEmail?: string | null;
    readonly contactPhone?: string | null;
    readonly reason?: string | null;
  },
  fetchFn: typeof fetch = fetch,
) {
  return adminApiFetch<SupplierRecord>(
    '/api/admin/suppliers',
    { method: 'POST', headers: writeHeaders('sup-create'), body: JSON.stringify(body) },
    fetchFn,
  );
}

export function updateAdminSupplier(
  id: string,
  body: {
    readonly name?: string;
    readonly legalName?: string | null;
    readonly countryAlpha2?: string;
    readonly contactEmail?: string | null;
    readonly contactPhone?: string | null;
    readonly reason?: string | null;
  },
  fetchFn: typeof fetch = fetch,
) {
  return adminApiFetch<SupplierRecord>(
    `/api/admin/suppliers/${encodeURIComponent(id)}`,
    { method: 'PATCH', headers: writeHeaders('sup-update'), body: JSON.stringify(body) },
    fetchFn,
  );
}

export function setAdminSupplierLifecycle(
  id: string,
  action: 'suspend' | 'reactivate',
  reason: string,
  fetchFn: typeof fetch = fetch,
) {
  return adminApiFetch<SupplierRecord>(
    `/api/admin/suppliers/${encodeURIComponent(id)}/${action}`,
    {
      method: 'POST',
      headers: writeHeaders(`sup-${action}`),
      body: JSON.stringify({ reason }),
    },
    fetchFn,
  );
}

export function fetchAdminReferenceData(fetchFn: typeof fetch = fetch) {
  return adminApiFetch<AdminReferenceDataDto>('/api/admin/reference', {}, fetchFn);
}

export function fetchAdminProducts(
  params: {
    readonly status?: string;
    readonly kind?: string;
    readonly supplierId?: string;
    readonly q?: string;
    readonly cursor?: string | null;
    readonly limit?: number;
  } = {},
  fetchFn: typeof fetch = fetch,
) {
  const sp = new URLSearchParams();
  if (params.status) sp.set('status', params.status);
  if (params.kind) sp.set('kind', params.kind);
  if (params.supplierId) sp.set('supplierId', params.supplierId);
  if (params.q) sp.set('q', params.q);
  if (params.cursor) sp.set('cursor', params.cursor);
  sp.set('limit', String(params.limit ?? 20));
  return adminApiFetch<AdminProductListResponse>(
    `/api/admin/products?${sp.toString()}`,
    {},
    fetchFn,
  );
}

export function fetchAdminProduct(id: string, fetchFn: typeof fetch = fetch) {
  return adminApiFetch<AdminCatalogProductDto>(
    `/api/admin/products/${encodeURIComponent(id)}`,
    {},
    fetchFn,
  );
}

export function createAdminProduct(
  body: {
    readonly supplierId: string;
    readonly kind: ProductKind;
    readonly countryAlpha2: string;
    readonly region: string;
    readonly location?: { readonly lat: number; readonly lng: number } | null;
    readonly meetingPointNote?: string | null;
    readonly timeZone?: string;
    readonly durationMinutes?: number | null;
    readonly reason?: string | null;
  },
  fetchFn: typeof fetch = fetch,
) {
  return adminApiFetch<AdminCatalogProductDto>(
    '/api/admin/products',
    { method: 'POST', headers: writeHeaders('prod-create'), body: JSON.stringify(body) },
    fetchFn,
  );
}

export function updateAdminProduct(
  id: string,
  body: {
    readonly kind?: ProductKind;
    readonly countryAlpha2?: string;
    readonly region?: string;
    readonly location?: { readonly lat: number; readonly lng: number } | null;
    readonly meetingPointNote?: string | null;
    readonly timeZone?: string;
    readonly durationMinutes?: number | null;
    readonly reason?: string | null;
  },
  fetchFn: typeof fetch = fetch,
) {
  return adminApiFetch<AdminCatalogProductDto>(
    `/api/admin/products/${encodeURIComponent(id)}`,
    { method: 'PATCH', headers: writeHeaders('prod-update'), body: JSON.stringify(body) },
    fetchFn,
  );
}

export function upsertAdminTranslation(
  id: string,
  targetLocale: BuiltinLocale,
  body: {
    readonly title: string;
    readonly slug: string;
    readonly summary: string;
    readonly description: string;
    readonly highlights: readonly string[];
    readonly inclusions: readonly string[];
    readonly exclusions: readonly string[];
    readonly reason?: string | null;
  },
  fetchFn: typeof fetch = fetch,
) {
  return adminApiFetch<ProductTranslationDto>(
    `/api/admin/products/${encodeURIComponent(id)}/translations/${targetLocale}`,
    { method: 'PUT', headers: writeHeaders(`tr-${targetLocale}`), body: JSON.stringify(body) },
    fetchFn,
  );
}

export function fetchAdminSlugify(
  text: string,
  targetLocale: BuiltinLocale,
  productId?: string,
  fetchFn: typeof fetch = fetch,
) {
  const sp = new URLSearchParams({ text, locale: targetLocale });
  if (productId) sp.set('productId', productId);
  return adminApiFetch<SlugifyResponseDto>(`/api/admin/slugify?${sp.toString()}`, {}, fetchFn);
}

export function replaceAdminProductImages(
  id: string,
  images: readonly { readonly url: string; readonly alt: Record<string, string> }[],
  fetchFn: typeof fetch = fetch,
) {
  return adminApiFetch<SetProductImagesResult>(
    `/api/admin/products/${encodeURIComponent(id)}/images`,
    {
      method: 'PUT',
      headers: writeHeaders('prod-images'),
      body: JSON.stringify({ images }),
    },
    fetchFn,
  );
}

export function setAdminProductPublishState(
  id: string,
  action: 'publish' | 'archive',
  reason: string,
  fetchFn: typeof fetch = fetch,
) {
  return adminApiFetch<AdminCatalogProductDto>(
    `/api/admin/products/${encodeURIComponent(id)}/${action}`,
    {
      method: 'POST',
      headers: writeHeaders(`prod-${action}`),
      body: JSON.stringify({ reason }),
    },
    fetchFn,
  );
}

export function fetchAdminPriceLists(productId: string, fetchFn: typeof fetch = fetch) {
  return adminApiFetch<{ readonly items: readonly AdminPriceListDto[] }>(
    `/api/admin/pricing/products/${encodeURIComponent(productId)}/price-lists`,
    {},
    fetchFn,
  );
}

export function createAdminPriceList(
  productId: string,
  body: {
    readonly currency: string;
    readonly validFrom: string;
    readonly validTo?: string | null;
    readonly items: readonly PriceListItemDto[];
    readonly reason?: string | null;
  },
  fetchFn: typeof fetch = fetch,
) {
  return adminApiFetch<AdminPriceListDto>(
    `/api/admin/pricing/products/${encodeURIComponent(productId)}/price-lists`,
    { method: 'POST', headers: writeHeaders('price-create'), body: JSON.stringify(body) },
    fetchFn,
  );
}

export function fetchAdminPolicies(productId: string, fetchFn: typeof fetch = fetch) {
  return adminApiFetch<{ readonly items: readonly AdminCancellationPolicyDto[] }>(
    `/api/admin/pricing/products/${encodeURIComponent(productId)}/cancellation-policies`,
    {},
    fetchFn,
  );
}

export function createAdminPolicy(
  productId: string,
  body: {
    readonly rules: readonly CancellationRuleDto[];
    readonly weatherClause?: string | null;
    readonly reason?: string | null;
  },
  fetchFn: typeof fetch = fetch,
) {
  return adminApiFetch<AdminCancellationPolicyDto>(
    `/api/admin/pricing/products/${encodeURIComponent(productId)}/cancellation-policies`,
    { method: 'POST', headers: writeHeaders('policy-create'), body: JSON.stringify(body) },
    fetchFn,
  );
}

export function fetchAdminProductDepartures(
  productId: string,
  from?: string,
  to?: string,
  fetchFn: typeof fetch = fetch,
) {
  const sp = new URLSearchParams();
  if (from) sp.set('from', from);
  if (to) sp.set('to', to);
  const qs = sp.toString();
  return adminApiFetch<{ readonly items: readonly AdminDepartureDto[] }>(
    `/api/admin/inventory/products/${encodeURIComponent(productId)}/departures${qs ? `?${qs}` : ''}`,
    {},
    fetchFn,
  );
}

export function previewAdminDepartures(
  productId: string,
  body: {
    readonly fromDate: string;
    readonly toDate: string;
    readonly weekdays: readonly number[];
    readonly localTimes: readonly string[];
  },
  fetchFn: typeof fetch = fetch,
) {
  return adminApiFetch<PreviewDeparturesResult>(
    `/api/admin/products/${encodeURIComponent(productId)}/departures/preview`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    fetchFn,
  );
}

export function generateAdminDepartures(
  productId: string,
  body: {
    readonly fromDate: string;
    readonly toDate: string;
    readonly weekdays: readonly number[];
    readonly localTimes: readonly string[];
    readonly capacity: number;
    readonly bookingCutoffMinutes?: number;
    readonly reason?: string | null;
  },
  fetchFn: typeof fetch = fetch,
) {
  return adminApiFetch<GenerateDeparturesResult>(
    `/api/admin/inventory/products/${encodeURIComponent(productId)}/departures/generate`,
    {
      method: 'POST',
      headers: writeHeaders('dep-generate'),
      body: JSON.stringify(body),
    },
    fetchFn,
  );
}

export function updateAdminDeparture(
  departureId: string,
  body: {
    readonly capacity?: number;
    readonly bookingCutoffMinutes?: number;
    readonly reason?: string;
  },
  fetchFn: typeof fetch = fetch,
) {
  return adminApiFetch<AdminDepartureDto>(
    `/api/admin/inventory/departures/${encodeURIComponent(departureId)}`,
    { method: 'PATCH', headers: writeHeaders('dep-update'), body: JSON.stringify(body) },
    fetchFn,
  );
}

export function changeAdminDepartureStatus(
  departureId: string,
  action: 'close' | 'reopen' | 'cancel',
  reason: string,
  fetchFn: typeof fetch = fetch,
) {
  return adminApiFetch<unknown>(
    `/api/admin/inventory/departures/${encodeURIComponent(departureId)}/${action}`,
    {
      method: 'POST',
      headers: writeHeaders(`dep-${action}`),
      body: JSON.stringify({ reason }),
    },
    fetchFn,
  );
}
