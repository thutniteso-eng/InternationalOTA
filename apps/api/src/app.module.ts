import { resolveAppEnv } from '@internationalota/shared';
import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ProblemDetailsFilter } from './common/http/problem-details.filter.js';
import { I18nModule } from './common/i18n/i18n.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthController } from './health.controller.js';
import { BookingModule } from './modules/booking/index.js';
import { CatalogModule } from './modules/catalog/index.js';
import { FinanceModule } from './modules/finance/index.js';
import { IdempotencyModule } from './modules/idempotency/index.js';
import { IdentityModule } from './modules/identity/index.js';
import { InventoryModule } from './modules/inventory/index.js';
import { LegalModule } from './modules/legal/index.js';
import { MessagingModule } from './modules/messaging/index.js';
import { NotificationsModule } from './modules/notifications/index.js';
import { OpsModule } from './modules/ops/index.js';
import { PaymentsModule } from './modules/payments/index.js';
import { PricingModule } from './modules/pricing/index.js';
import { SettingsModule } from './modules/settings/index.js';
import { SupplyModule } from './modules/supply/index.js';
import { VnpaySimModule } from './modules/vnpay-sim/index.js';

@Module({
  imports: [
    DatabaseModule,
    I18nModule,
    IdentityModule,
    IdempotencyModule,
    MessagingModule,
    SettingsModule,
    LegalModule,
    FinanceModule,
    SupplyModule,
    // Registered before CatalogModule so /catalog/products/:productId/{quote,availability} match before :locale/:slug.
    PricingModule,
    InventoryModule,
    CatalogModule,
    BookingModule,
    PaymentsModule,
    NotificationsModule,
    OpsModule,
    ...(resolveAppEnv() === 'production' ? [] : [VnpaySimModule]),
  ],
  controllers: [HealthController],
  providers: [
    ProblemDetailsFilter,
    {
      provide: APP_FILTER,
      useClass: ProblemDetailsFilter,
    },
  ],
})
export class AppModule {}
