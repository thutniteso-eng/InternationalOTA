import { Controller, Get, Query } from '@nestjs/common';
import { SettingsService } from './settings.service.js';
import type { PublicCompanyDto, PublicPaymentProviderListResponseDto } from './settings.types.js';

@Controller('public')
export class SettingsPublicController {
  constructor(private readonly settingsService: SettingsService) {}

  @Get('company')
  async getCompany(): Promise<PublicCompanyDto> {
    return this.settingsService.getPublicCompanyProfile();
  }

  @Get('payment-providers')
  async listEnabledPaymentProviders(
    @Query('currency') currency?: string,
  ): Promise<PublicPaymentProviderListResponseDto> {
    const items = await this.settingsService.getEnabledPaymentProviders({
      ...(currency ? { currency } : {}),
    });
    return { items };
  }
}
