import { resolveAppEnv } from '@internationalota/shared';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { MIN_PROVIDER_SECRET_LENGTH, SettingsService } from '../modules/settings/index.js';

/**
 * Idempotent staging bootstrap script: points VNPay settings (`settings.payment_provider_versions`)
 * to the local/staging `vnpay-sim` endpoints with credentials from env unless real VNPay URLs are already configured.
 */
async function main(): Promise<void> {
  const appEnv = resolveAppEnv();
  if (appEnv === 'production') {
    throw new Error('Refusing to run staging-seed-vnpay in APP_ENV=production.');
  }

  const tmnCode = (process.env['VNPAY_SIM_TMN_CODE'] ?? 'STGVNPAY01').trim();
  const hashSecret = (process.env['VNPAY_SIM_HASH_SECRET'] ?? '').trim();
  if (hashSecret.length < MIN_PROVIDER_SECRET_LENGTH) {
    throw new Error(
      `VNPAY_SIM_HASH_SECRET must be at least ${MIN_PROVIDER_SECRET_LENGTH} characters.`,
    );
  }

  const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
  try {
    const settingsService = app.get(SettingsService);
    const providers = await settingsService.listPaymentProvidersAdmin();
    const vnpay = providers.find((p) => p.provider === 'vnpay');

    const currentPayUrl =
      typeof vnpay?.config['paymentUrl'] === 'string' ? vnpay.config['paymentUrl'] : '';
    const currentApiUrl = typeof vnpay?.config['apiUrl'] === 'string' ? vnpay.config['apiUrl'] : '';
    const hasCustomRealUrl =
      vnpay?.hasSecret &&
      vnpay.enabled &&
      currentPayUrl.length > 0 &&
      currentApiUrl.length > 0 &&
      !currentPayUrl.includes('/vnpay-sim') &&
      !currentPayUrl.includes('.local');

    if (hasCustomRealUrl) {
      process.stdout.write(
        `VNPay already configured with external URL (${currentPayUrl}); leaving staging settings untouched.\n`,
      );
      return;
    }

    const updated = await settingsService.updatePaymentProvider(
      'vnpay',
      {
        enabled: true,
        displayOrder: 1,
        environment: 'sandbox',
        config: {
          label: 'VNPay (ATM/QR/thẻ)',
          tmnCode,
          paymentUrl: '/vnpay-sim/paymentv2/vpcpay.html',
          apiUrl: 'http://127.0.0.1:4000/vnpay-sim/merchant_webapi/api/transaction',
        },
        secret: hashSecret,
        reason: 'Staging bootstrap: configure VNPay simulator credentials',
      },
      { actorUserId: 'system:staging-seed-vnpay' },
    );

    process.stdout.write(
      `VNPay settings updated to v${updated.version} (tmnCode=${tmnCode}, maskedLast4=${updated.secretLast4}).\n`,
    );
  } finally {
    await app.close();
  }
}

void main().catch((err: unknown) => {
  process.stderr.write(
    `staging-seed-vnpay failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  );
  process.exit(1);
});
