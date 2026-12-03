import type {
  LegalConsentDocType,
  LegalDocType,
  LineDiffEntry,
  RecordedLegalConsentDto,
} from '@internationalota/shared';
import type { PublicCompanyDto } from '../settings/index.js';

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

export type { LegalConsentDocType, LegalDocType, RecordedLegalConsentDto };
