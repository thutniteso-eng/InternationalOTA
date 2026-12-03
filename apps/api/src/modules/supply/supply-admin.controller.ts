import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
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
import { supplierValidationException } from './supply.errors.js';
import { SupplyService } from './supply.service.js';
import type {
  CreateSupplierInput,
  SupplierRecord,
  SupplierStatus,
  UpdateSupplierInput,
} from './supply.types.js';

@Controller('admin/suppliers')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin', 'operator')
export class SupplyAdminController {
  constructor(private readonly supplyService: SupplyService) {}

  @Post()
  @Roles('admin')
  @Idempotent()
  async create(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateSupplierInput,
  ): Promise<SupplierRecord> {
    return this.supplyService.createSupplier(body, principal.userId);
  }

  @Patch(':id')
  @Roles('admin', 'operator')
  @Idempotent()
  async update(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
    @Body() body: UpdateSupplierInput,
  ): Promise<SupplierRecord> {
    return this.supplyService.updateSupplier(id, body, principal.userId);
  }

  @Post(':id/suspend')
  @Roles('admin')
  @Idempotent()
  @HttpCode(HttpStatus.OK)
  async suspend(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
    @Body() body?: { reason?: string },
  ): Promise<SupplierRecord> {
    return this.supplyService.setSupplierStatus(id, 'suspended', principal.userId, body?.reason);
  }

  @Post(':id/reactivate')
  @Roles('admin')
  @Idempotent()
  @HttpCode(HttpStatus.OK)
  async reactivate(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
    @Body() body?: { reason?: string },
  ): Promise<SupplierRecord> {
    return this.supplyService.setSupplierStatus(id, 'active', principal.userId, body?.reason);
  }

  @Get()
  @Roles('admin', 'operator')
  async list(
    @Query('status') status?: string,
    @Query('q') q?: string,
    @Query('limit') limitRaw?: string,
  ): Promise<{ items: SupplierRecord[] }> {
    let parsedLimit: number | undefined;
    if (limitRaw !== undefined && limitRaw !== '') {
      const n = Number(limitRaw);
      if (!Number.isInteger(n) || n < 1 || n > 100) {
        throw supplierValidationException('limit must be an integer between 1 and 100');
      }
      parsedLimit = n;
    }

    const parsedStatus =
      status !== undefined && status !== '' ? (status as SupplierStatus) : undefined;
    const trimmedQ = typeof q === 'string' && q.trim().length > 0 ? q.trim() : undefined;

    const items = await this.supplyService.listSuppliers({
      ...(parsedStatus ? { status: parsedStatus } : {}),
      ...(trimmedQ ? { q: trimmedQ } : {}),
      ...(parsedLimit !== undefined ? { limit: parsedLimit } : {}),
    });
    return { items };
  }

  @Get(':id')
  @Roles('admin', 'operator')
  async getById(@Param('id') id: string): Promise<SupplierRecord> {
    return this.supplyService.getSupplierById(id);
  }
}
