import { negotiateLocale, t } from '@internationalota/i18n';
import { Controller, Get, Headers, HttpStatus, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { PaymentsService } from './payments.service.js';

const SUPPORTED_LOCALES = ['vi', 'en'] as const;

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

@Controller('payments')
export class VnpayReturnController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Get('vnpay/return')
  async handleReturn(
    @Query() rawQuery: Record<string, unknown>,
    @Headers('accept-language') acceptLang: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const rawVnpLocale = typeof rawQuery['vnp_Locale'] === 'string' ? rawQuery['vnp_Locale'] : '';
    const fallbackLocale =
      rawVnpLocale === 'vn'
        ? 'vi'
        : rawVnpLocale === 'en'
          ? 'en'
          : negotiateLocale(acceptLang, SUPPORTED_LOCALES, 'vi');

    const result = await this.paymentsService.verifyVnpayReturnRedirect(rawQuery, fallbackLocale);

    if (!result.ok) {
      const title = escapeHtml(t(result.locale, 'payments.vnpay.returnInvalidTitle'));
      const detail = escapeHtml(t(result.locale, 'payments.vnpay.returnInvalidBody'));
      const backLabel = escapeHtml(t(result.locale, 'payments.vnpay.returnBackHome'));
      const homeHref = escapeHtml(`/${result.locale}`);

      res.status(HttpStatus.BAD_REQUEST).type('text/html; charset=utf-8').send(`<!DOCTYPE html>
<html lang="${escapeHtml(result.locale)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 520px; margin: 48px auto; padding: 0 16px; background: #f9fafb; color: #111827; }
    .card { background: #fff; border: 1px solid #fecaca; border-radius: 12px; padding: 24px; }
    h1 { color: #b91c1c; font-size: 20px; margin: 0 0 12px; }
    p { line-height: 1.5; color: #374151; }
    a { display: inline-block; margin-top: 16px; padding: 10px 16px; background: #111827; color: #fff; text-decoration: none; border-radius: 8px; }
  </style>
</head>
<body>
  <div class="card" data-testid="vnpay-return-invalid">
    <h1>${title}</h1>
    <p>${detail}</p>
    <a href="${homeHref}">${backLabel}</a>
  </div>
</body>
</html>`);
      return;
    }

    res.redirect(HttpStatus.FOUND, result.redirectUrl);
  }
}
