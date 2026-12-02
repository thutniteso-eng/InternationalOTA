import { Controller, Get, HttpCode, HttpStatus, Query } from '@nestjs/common';
import { PaymentsService, type VnpayIpnResponseDto } from './payments.service.js';

@Controller('webhooks')
export class VnpayIpnController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Get('vnpay/ipn')
  @HttpCode(HttpStatus.OK)
  async handleIpn(@Query() rawQuery: Record<string, unknown>): Promise<VnpayIpnResponseDto> {
    return this.paymentsService.handleVnpayIpn(rawQuery);
  }
}
