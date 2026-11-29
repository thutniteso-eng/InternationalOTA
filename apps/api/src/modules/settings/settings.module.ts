import { Module } from '@nestjs/common';
import { IdempotencyModule } from '../idempotency/index.js';
import { IdentityModule } from '../identity/index.js';
import { SettingsAdminController } from './settings-admin.controller.js';
import { SettingsPublicController } from './settings-public.controller.js';
import { SettingsService } from './settings.service.js';

@Module({
  imports: [IdentityModule, IdempotencyModule],
  controllers: [SettingsAdminController, SettingsPublicController],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
