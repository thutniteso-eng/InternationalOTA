import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Idempotent } from '../idempotency/index.js';
import {
  AuthGuard,
  CurrentPrincipal,
  type Principal,
  Roles,
  RolesGuard,
} from '../identity/index.js';
import { OpsService } from './ops.service.js';
import type {
  AdminAuditListResponse,
  AdminDashboardDto,
  ReconciliationRunDetailDto,
  ReconciliationRunListResponse,
} from './ops.types.js';

@Controller('admin')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin', 'operator')
export class OpsAdminController {
  constructor(private readonly opsService: OpsService) {}

  @Get('dashboard')
  async getDashboard(): Promise<AdminDashboardDto> {
    return this.opsService.getDashboard();
  }

  @Get('audit')
  async listAudit(
    @Query('action') action?: string,
    @Query('targetType') targetType?: string,
    @Query('targetId') targetId?: string,
    @Query('actorUserId') actorUserId?: string,
    @Query('limit') limit?: string,
  ): Promise<AdminAuditListResponse> {
    return this.opsService.listAdminAudit({
      ...(action !== undefined ? { action } : {}),
      ...(targetType !== undefined ? { targetType } : {}),
      ...(targetId !== undefined ? { targetId } : {}),
      ...(actorUserId !== undefined ? { actorUserId } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
  }

  @Post('reconciliation/runs')
  @Idempotent()
  @HttpCode(HttpStatus.OK)
  async runNow(
    @CurrentPrincipal() principal: Principal,
    @Body() body?: { reason?: string },
  ): Promise<ReconciliationRunDetailDto> {
    return this.opsService.triggerManualReconciliation(principal.userId, body?.reason);
  }

  @Get('reconciliation/runs')
  async listRuns(
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<ReconciliationRunListResponse> {
    return this.opsService.listReconciliationRuns({
      ...(cursor !== undefined ? { cursor } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
  }

  @Get('reconciliation/runs/:id')
  async getRunDetail(@Param('id') id: string): Promise<ReconciliationRunDetailDto> {
    return this.opsService.getReconciliationRunDetail(id);
  }
}
