import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

export function legalDocNotFoundException(
  detail = 'Legal document was not found.',
): NotFoundException {
  return new NotFoundException({
    message: detail,
    i18nKey: 'http.404.title',
    errorCode: 'legal.not_found',
  });
}

export function legalValidationException(
  detail: string,
  errorCode = 'legal.validation_error',
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message: detail,
    i18nKey: 'http.422.title',
    errorCode,
  });
}

export function legalUnknownPlaceholderException(
  unknownPlaceholders: readonly string[],
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message: `Unknown placeholders cannot be published: ${unknownPlaceholders.join(', ')}`,
    i18nKey: 'legal.errors.unknownPlaceholder',
    errorCode: 'legal.unknown_placeholder',
    unknownPlaceholders,
  });
}

export function legalConsentRequiredException(
  detail = 'Acceptance of required legal documents is required.',
  currentVersions?: Readonly<Record<string, number>>,
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message: detail,
    i18nKey: 'legal.errors.consentRequired',
    errorCode: 'legal.consent_required',
    ...(currentVersions ? { currentVersions } : {}),
  });
}

export function legalVersionChangedException(
  currentVersions: Readonly<Record<string, number>>,
): ConflictException {
  return new ConflictException({
    message: 'Legal document versions have changed. Please review and accept the latest versions.',
    i18nKey: 'legal.errors.versionChanged',
    errorCode: 'legal_version_changed',
    currentVersions,
  });
}

export function legalDraftConflictException(detail: string): ConflictException {
  return new ConflictException({
    message: detail,
    i18nKey: 'http.409.title',
    errorCode: 'legal.conflict',
  });
}
