export { LegalModule } from './legal.module.js';
export { LegalService } from './legal.service.js';
export {
  legalConsentRequiredException,
  legalDocNotFoundException,
  legalDraftConflictException,
  legalUnknownPlaceholderException,
  legalValidationException,
  legalVersionChangedException,
} from './legal.errors.js';
export type {
  AdminLegalDetailResponse,
  AdminLegalDocOverviewItemDto,
  AdminLegalDocVersionDto,
  AdminLegalOverviewResponse,
  AdminLegalPreviewResponse,
  LegalConsentDocType,
  LegalDocSummaryDto,
  LegalDocType,
  LegalDocumentStatus,
  PublicLegalCurrentResponse,
  PublicLegalDocDto,
  PublicLegalVersionItemDto,
  PublicLegalVersionsResponse,
  RecordedLegalConsentDto,
} from './legal.types.js';
