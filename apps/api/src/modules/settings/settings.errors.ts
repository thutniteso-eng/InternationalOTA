import {
  BadRequestException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

export function settingsCompanyInvalidException(detail: string): BadRequestException {
  return new BadRequestException({
    message: detail,
    i18nKey: 'settings.company.invalidInput',
    errorCode: 'settings_company_invalid',
  });
}

export function settingsReasonRequiredException(): BadRequestException {
  return new BadRequestException({
    message: 'A non-empty reason is required for payment provider changes.',
    i18nKey: 'settings.providers.reasonRequired',
    errorCode: 'reason_required',
  });
}

export function settingsProviderNotFoundException(provider: string): NotFoundException {
  return new NotFoundException({
    message: `Payment provider "${provider}" was not found.`,
    i18nKey: 'settings.providers.notFound',
    errorCode: 'not_found',
  });
}

export function settingsProviderInvalidException(detail: string): BadRequestException {
  return new BadRequestException({
    message: detail,
    i18nKey: 'settings.providers.invalidInput',
    errorCode: 'settings_provider_invalid',
  });
}

export function settingsSecretInConfigForbiddenException(key: string): BadRequestException {
  return new BadRequestException({
    message: `Config JSON must not contain secret field "${key}". Use the write-only secret parameter instead.`,
    i18nKey: 'settings.providers.secretInConfigForbidden',
    errorCode: 'secret_in_config_forbidden',
  });
}

export function settingsMockForbiddenInProductionException(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message: 'Mock payment provider cannot be enabled or configured for production.',
    i18nKey: 'settings.providers.mockForbiddenInProduction',
    errorCode: 'mock_forbidden_in_production',
  });
}

export function settingsSecretTooShortException(minLength: number): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message: `Provider secret must be at least ${minLength} characters.`,
    code: 'settings.secret_too_short',
    errorCode: 'settings.secret_too_short',
    i18nKey: 'settings.providers.secretTooShort',
    i18nParams: { minLength },
  });
}
