import type { ProductKind, ProductStatus } from '@internationalota/db';
import type { PublicCancellationSummaryDto, PublicFromPriceDto } from '../pricing/index.js';
import type { SupplierStatus } from '../supply/index.js';

export interface GeoPoint {
  readonly lat: number;
  readonly lng: number;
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

export interface ProductImageInput {
  readonly url: string;
  readonly alt: Record<string, string>;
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

export interface AdminCatalogProductDto {
  readonly id: string;
  readonly supplierId: string;
  readonly supplierName?: string | null;
  readonly supplierStatus?: SupplierStatus | null;
  readonly kind: ProductKind;
  readonly status: ProductStatus;
  readonly countryAlpha2: string;
  readonly region: string;
  readonly location: GeoPoint | null;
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

export interface SlugifyResponseDto {
  readonly text: string;
  readonly locale: string;
  readonly slug: string;
  readonly available: boolean;
}

export interface ReferenceCountryDto {
  readonly alpha2: string;
  readonly nameEn: string;
}

export interface ReferenceTimeZoneDto {
  readonly name: string;
  readonly countryAlpha2: string | null;
}

export interface ReferenceCurrencyDto {
  readonly code: string;
  readonly minorUnits: number | null;
  readonly nameEn: string;
}

export interface AdminReferenceDataDto {
  readonly countries: readonly ReferenceCountryDto[];
  readonly timeZones: readonly ReferenceTimeZoneDto[];
  readonly currencies: readonly ReferenceCurrencyDto[];
}

export interface PublicProductImage {
  readonly url: string;
  readonly sort: number;
  readonly alt: string | null;
}

export interface PublicCatalogProductSummary {
  readonly id: string;
  readonly kind: ProductKind;
  readonly locale: string;
  readonly title: string;
  readonly slug: string;
  readonly summary: string;
  readonly countryAlpha2: string;
  readonly region: string;
  readonly location: GeoPoint | null;
  readonly timeZone: string;
  readonly durationMinutes: number | null;
  readonly publishedAt: string;
  readonly supplierName: string;
  readonly primaryImage: PublicProductImage | null;
  readonly fromPrice: PublicFromPriceDto | null;
  readonly distanceMeters?: number;
}

export interface PublicCatalogProductDetail extends PublicCatalogProductSummary {
  readonly description: string;
  readonly meetingPointNote: string | null;
  readonly highlights: readonly string[];
  readonly inclusions: readonly string[];
  readonly exclusions: readonly string[];
  readonly images: readonly PublicProductImage[];
  readonly cancellationSummary: PublicCancellationSummaryDto | null;
  readonly alternateSlugs: Readonly<Record<string, string>>;
}

export interface PublicCatalogListResponse {
  readonly items: readonly PublicCatalogProductSummary[];
  readonly nextCursor: string | null;
}

export interface AdminProductListResponse {
  readonly items: readonly AdminCatalogProductDto[];
  readonly nextCursor: string | null;
}

export interface CreateProductInput {
  readonly supplierId: string;
  readonly kind: ProductKind;
  readonly countryAlpha2: string;
  readonly region: string;
  readonly location?: GeoPoint | null;
  readonly meetingPointNote?: string | null;
  readonly timeZone?: string;
  readonly durationMinutes?: number | null;
  readonly reason?: string | null;
}

export interface UpdateProductInput {
  readonly kind?: ProductKind;
  readonly countryAlpha2?: string;
  readonly region?: string;
  readonly location?: GeoPoint | null;
  readonly meetingPointNote?: string | null;
  readonly timeZone?: string;
  readonly durationMinutes?: number | null;
  readonly reason?: string | null;
}

export interface UpsertTranslationInput {
  readonly title: string;
  readonly slug: string;
  readonly summary: string;
  readonly description: string;
  readonly highlights?: readonly string[];
  readonly inclusions?: readonly string[];
  readonly exclusions?: readonly string[];
  readonly reason?: string | null;
}

export interface AdminListProductsOptions {
  readonly status?: string;
  readonly kind?: string;
  readonly supplierId?: string;
  readonly q?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface PublicListProductsQuery {
  readonly locale?: string;
  readonly acceptLanguage?: string | string[];
  readonly kind?: string;
  readonly q?: string;
  readonly near?: string;
  readonly radiusKm?: string;
  readonly cursor?: string;
  readonly limit?: string;
}

export interface CatalogInventoryTarget {
  readonly id: string;
  readonly kind: ProductKind;
  readonly status: ProductStatus;
  readonly timeZone: string;
}

export interface CatalogPublicVisibility {
  readonly visible: boolean;
  readonly kind: ProductKind | null;
  readonly timeZone: string | null;
}

export interface CatalogNotificationProductSummary {
  readonly id: string;
  readonly title: string;
  readonly slug: string | null;
  readonly meetingPointNote: string | null;
  readonly timeZone: string;
}
