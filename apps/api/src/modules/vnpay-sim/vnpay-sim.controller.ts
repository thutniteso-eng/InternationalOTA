import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { type VnpaySimAction, VnpaySimService } from './vnpay-sim.service.js';

const VALID_ACTIONS = new Set<VnpaySimAction>([
  'pay',
  'cancel',
  'insufficient_funds',
  'duplicate_ipn',
  'delayed_ipn_3m',
  'wrong_amount',
]);

function flattenQuery(raw: Readonly<Record<string, unknown>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') {
      out[k] = v;
    }
  }
  return out;
}

function resolveInternalIpnUrl(req: Request): string {
  const configured = process.env['VNPAY_SIM_IPN_URL']?.trim();
  if (configured) {
    return configured;
  }
  const localPort = req.socket?.localPort ?? Number(process.env['API_PORT'] ?? 4000);
  return `http://127.0.0.1:${localPort}/webhooks/vnpay/ipn`;
}

@Controller('vnpay-sim')
export class VnpaySimController {
  constructor(private readonly simService: VnpaySimService) {}

  @Get('paymentv2/vpcpay.html')
  async getCheckoutPage(
    @Query() rawQuery: Record<string, unknown>,
    @Headers('accept-language') acceptLang: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    this.simService.assertNotProduction();
    const result = await this.simService.openPaymentPage(flattenQuery(rawQuery), acceptLang);
    res
      .status(result.ok ? HttpStatus.OK : HttpStatus.BAD_REQUEST)
      .type('text/html; charset=utf-8')
      .send(result.html);
  }

  @Post('paymentv2/action')
  @HttpCode(HttpStatus.SEE_OTHER)
  async submitAction(
    @Body() body: { vnpTxnRef?: string; action?: string; bankCode?: string } | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    this.simService.assertNotProduction();
    const vnpTxnRef = typeof body?.vnpTxnRef === 'string' ? body.vnpTxnRef.trim() : '';
    const actionRaw = typeof body?.action === 'string' ? body.action.trim() : '';
    const bankCode = typeof body?.bankCode === 'string' ? body.bankCode.trim() : 'NCB';

    if (!vnpTxnRef || !VALID_ACTIONS.has(actionRaw as VnpaySimAction)) {
      throw new BadRequestException('Invalid vnpay-sim checkout action or vnpTxnRef.');
    }

    const ipnUrl = resolveInternalIpnUrl(req);
    const outcome = await this.simService.executeCheckoutAction(
      vnpTxnRef,
      actionRaw as VnpaySimAction,
      bankCode,
      ipnUrl,
    );
    res.redirect(HttpStatus.SEE_OTHER, outcome.redirectUrl);
  }

  @Post('merchant_webapi/api/transaction')
  @HttpCode(HttpStatus.OK)
  async merchantWebApi(
    @Body() body: Record<string, unknown> | undefined,
  ): Promise<Record<string, string>> {
    this.simService.assertNotProduction();
    return this.simService.handleMerchantApiTransaction(body ?? {});
  }
}
