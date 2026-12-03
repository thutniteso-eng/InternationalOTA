import { LEGAL_CONSENT_PORT } from '@internationalota/shared';
import { Module } from '@nestjs/common';
import { IdempotencyModule } from '../idempotency/index.js';
import { IdentityModule } from '../identity/index.js';
import { SettingsModule } from '../settings/index.js';
import { LegalAdminController } from './legal-admin.controller.js';
import { LegalPublicController } from './legal-public.controller.js';
import { LegalService } from './legal.service.js';

@Module({
  imports: [IdentityModule, IdempotencyModule, SettingsModule],
  controllers: [LegalPublicController, LegalAdminController],
  providers: [
    LegalService,
    {
      provide: LEGAL_CONSENT_PORT,
      useExisting: LegalService,
    },
  ],
  exports: [LegalService, LEGAL_CONSENT_PORT],
})
export class LegalModule {}
