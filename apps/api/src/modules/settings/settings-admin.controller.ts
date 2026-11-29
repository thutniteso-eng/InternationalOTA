import { Body, Controller, Get, HttpCode, HttpStatus, Param, Put, UseGuards } from '@nestjs/common';
import { getRequestId } from '../../common/observability/request-context.js';
import { Idempotent } from '../idempotency/index.js';
import {
  AuthGuard,
  CurrentPrincipal,
  type Principal,
  Roles,
  RolesGuard,
} from '../identity/index.js';
import { SettingsService } from './settings.service.js';
import type {
  AdminCompanyProfileResponseDto,
  AdminPaymentProviderListResponseDto,
  PaymentProviderAdminDto,
  UpdateCompanyProfileInput,
  UpdatePaymentProviderInput,
} from './settings.types.js';

@Controller('admin/settings')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin', 'operator')
export class SettingsAdminController {
  constructor(private readonly settingsService: SettingsService) {}

  @Get('company')
  async getCompanyProfile(): Promise<AdminCompanyProfileResponseDto> {
    const [profile, history] = await Promise.all([
      this.settingsService.getCompanyProfile(),
      this.settingsService.listCompanyProfileHistory(),
    ]);
    return { profile, history };
  }

  @Put('company')
  @Roles('admin')
  @Idempotent()
  @HttpCode(HttpStatus.OK)
  async updateCompanyProfile(
    @CurrentPrincipal() principal: Principal,
    @Body() body: UpdateCompanyProfileInput,
  ): Promise<AdminCompanyProfileResponseDto> {
    const profile = await this.settingsService.updateCompanyProfile(body, {
      actorUserId: `admin:${principal.userId}`,
      requestId: getRequestId() ?? null,
    });
    const history = await this.settingsService.listCompanyProfileHistory();
    return { profile, history };
  }

  @Get('providers')
  async listPaymentProviders(): Promise<AdminPaymentProviderListResponseDto> {
    const items = await this.settingsService.listPaymentProvidersAdmin();
    return {
      items,
      activeKeyId: this.settingsService.getActiveKeyId(),
    };
  }

  @Put('providers/:provider')
  @Roles('admin')
  @Idempotent()
  @HttpCode(HttpStatus.OK)
  async updatePaymentProvider(
    @CurrentPrincipal() principal: Principal,
    @Param('provider') provider: string,
    @Body() body: UpdatePaymentProviderInput,
  ): Promise<PaymentProviderAdminDto> {
    return this.settingsService.updatePaymentProvider(provider, body, {
      actorUserId: `admin:${principal.userId}`,
      requestId: getRequestId() ?? null,
    });
  }
}
