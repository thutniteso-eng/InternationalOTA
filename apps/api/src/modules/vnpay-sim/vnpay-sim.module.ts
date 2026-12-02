import { resolveAppEnv } from '@internationalota/shared';
import { Module, type OnModuleInit } from '@nestjs/common';
import { MessagingModule, VNPAY_SIM_DELAYED_IPN_WORKER_PORT } from '../messaging/index.js';
import { PaymentsModule } from '../payments/index.js';
import { SettingsModule } from '../settings/index.js';
import { VnpaySimController } from './vnpay-sim.controller.js';
import { VnpaySimService } from './vnpay-sim.service.js';

/**
 * Non-production VNPay protocol simulator module.
 * Completely excluded from AppModule when `APP_ENV=production` AND refuses init if ever imported.
 */
@Module({
  imports: [SettingsModule, MessagingModule, PaymentsModule],
  controllers: [VnpaySimController],
  providers: [
    VnpaySimService,
    {
      provide: VNPAY_SIM_DELAYED_IPN_WORKER_PORT,
      useExisting: VnpaySimService,
    },
  ],
  exports: [VnpaySimService, VNPAY_SIM_DELAYED_IPN_WORKER_PORT],
})
export class VnpaySimModule implements OnModuleInit {
  onModuleInit(): void {
    if (resolveAppEnv() === 'production') {
      throw new Error('VnpaySimModule cannot be loaded when APP_ENV=production');
    }
  }
}
