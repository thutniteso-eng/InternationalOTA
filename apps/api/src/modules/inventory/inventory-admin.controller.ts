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
import { InventoryService } from './inventory.service.js';
import type {
  AdminDepartureDto,
  AdminDepartureListResponse,
  CancelDepartureResult,
  GenerateDeparturesInput,
  GenerateDeparturesResult,
  PreviewDeparturesResult,
  UpdateDepartureInput,
} from './inventory.types.js';

@Controller('admin/inventory')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin', 'operator')
export class InventoryAdminController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Post('products/:productId/departures/preview')
  @HttpCode(HttpStatus.OK)
  async previewDepartures(
    @Param('productId') productId: string,
    @Body() body: GenerateDeparturesInput,
  ): Promise<PreviewDeparturesResult> {
    return this.inventoryService.previewDepartures(productId, body);
  }

  @Post('products/:productId/departures/generate')
  @Idempotent()
  @HttpCode(HttpStatus.OK)
  async generateDepartures(
    @CurrentPrincipal() principal: Principal,
    @Param('productId') productId: string,
    @Body() body: GenerateDeparturesInput & { reason?: string },
  ): Promise<GenerateDeparturesResult> {
    return this.inventoryService.generateDepartures(productId, body, principal.userId, body.reason);
  }

  @Get('products/:productId/departures')
  async listDepartures(
    @Param('productId') productId: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ): Promise<AdminDepartureListResponse> {
    return this.inventoryService.listAdminDepartures(productId, from, to);
  }

  @Patch('departures/:departureId')
  @Idempotent()
  async updateDeparture(
    @CurrentPrincipal() principal: Principal,
    @Param('departureId') departureId: string,
    @Body() body: UpdateDepartureInput,
  ): Promise<AdminDepartureDto> {
    return this.inventoryService.updateDeparture(departureId, body, principal.userId);
  }

  @Post('departures/:departureId/close')
  @Idempotent()
  @HttpCode(HttpStatus.OK)
  async closeDeparture(
    @CurrentPrincipal() principal: Principal,
    @Param('departureId') departureId: string,
    @Body() body?: { reason?: string },
  ): Promise<AdminDepartureDto> {
    return this.inventoryService.closeDeparture(departureId, principal.userId, body?.reason);
  }

  @Post('departures/:departureId/reopen')
  @Idempotent()
  @HttpCode(HttpStatus.OK)
  async reopenDeparture(
    @CurrentPrincipal() principal: Principal,
    @Param('departureId') departureId: string,
    @Body() body?: { reason?: string },
  ): Promise<AdminDepartureDto> {
    return this.inventoryService.reopenDeparture(departureId, principal.userId, body?.reason);
  }

  @Post('departures/:departureId/cancel')
  @Idempotent()
  @HttpCode(HttpStatus.OK)
  async cancelDeparture(@Param('departureId') departureId: string): Promise<CancelDepartureResult> {
    return this.inventoryService.cancelDeparture(departureId);
  }
}

@Controller('admin/products')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin', 'operator')
export class InventoryProductPreviewController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Post(':id/departures/preview')
  @HttpCode(HttpStatus.OK)
  async previewDepartures(
    @Param('id') productId: string,
    @Body() body: GenerateDeparturesInput,
  ): Promise<PreviewDeparturesResult> {
    return this.inventoryService.previewDepartures(productId, body);
  }
}
