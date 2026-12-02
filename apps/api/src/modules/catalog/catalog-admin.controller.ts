import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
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
import { catalogInvalidQueryException } from './catalog.errors.js';
import { CatalogService } from './catalog.service.js';
import type {
  AdminCatalogProductDto,
  AdminProductListResponse,
  AdminReferenceDataDto,
  CreateProductInput,
  ProductImageInput,
  ProductTranslationDto,
  SetProductImagesResult,
  SlugifyResponseDto,
  UpdateProductInput,
  UpsertTranslationInput,
} from './catalog.types.js';

@Controller('admin/products')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin', 'operator')
export class CatalogAdminController {
  constructor(private readonly catalogService: CatalogService) {}

  @Post()
  @Idempotent()
  async create(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateProductInput,
  ): Promise<AdminCatalogProductDto> {
    return this.catalogService.createProduct(body, principal.userId);
  }

  @Patch(':id')
  @Idempotent()
  async update(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
    @Body() body: UpdateProductInput,
  ): Promise<AdminCatalogProductDto> {
    return this.catalogService.updateProduct(id, body, principal.userId);
  }

  @Put(':id/translations/:locale')
  @Idempotent()
  async upsertTranslation(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
    @Param('locale') locale: string,
    @Body() body: UpsertTranslationInput,
  ): Promise<ProductTranslationDto> {
    return this.catalogService.upsertTranslation(id, locale, body, principal.userId);
  }

  @Put(':id/images')
  @Idempotent()
  async setImages(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
    @Body() body: { images: ProductImageInput[]; reason?: string | null },
  ): Promise<SetProductImagesResult> {
    return this.catalogService.setProductImages(id, body?.images, principal.userId, body?.reason);
  }

  @Post(':id/publish')
  @Idempotent()
  @HttpCode(HttpStatus.OK)
  async publish(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
    @Body() body?: { reason?: string | null },
  ): Promise<AdminCatalogProductDto> {
    return this.catalogService.publishProduct(id, principal.userId, body?.reason);
  }

  @Post(':id/archive')
  @Idempotent()
  @HttpCode(HttpStatus.OK)
  async archive(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
    @Body() body?: { reason?: string | null },
  ): Promise<AdminCatalogProductDto> {
    return this.catalogService.archiveProduct(id, principal.userId, body?.reason);
  }

  @Get()
  async list(
    @Query('status') status?: string,
    @Query('kind') kind?: string,
    @Query('supplierId') supplierId?: string,
    @Query('q') q?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limitRaw?: string,
  ): Promise<AdminProductListResponse> {
    let limit: number | undefined;
    if (limitRaw !== undefined && limitRaw !== '') {
      const parsed = Number(limitRaw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 50) {
        throw catalogInvalidQueryException('limit must be an integer between 1 and 50');
      }
      limit = parsed;
    }

    const trimmedQ = typeof q === 'string' && q.trim().length > 0 ? q.trim() : undefined;

    return this.catalogService.listAdminProducts({
      ...(status ? { status } : {}),
      ...(kind ? { kind } : {}),
      ...(supplierId ? { supplierId } : {}),
      ...(trimmedQ ? { q: trimmedQ } : {}),
      ...(cursor ? { cursor } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
  }

  @Get(':id')
  async getById(@Param('id') id: string): Promise<AdminCatalogProductDto> {
    return this.catalogService.getAdminProductById(id);
  }
}

@Controller('admin')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin', 'operator')
export class CatalogReferenceAdminController {
  constructor(private readonly catalogService: CatalogService) {}

  @Get('slugify')
  async slugify(
    @Query('text') text = '',
    @Query('locale') locale = 'vi',
    @Query('productId') productId?: string,
    @Query('excludeProductId') excludeProductId?: string,
  ): Promise<SlugifyResponseDto> {
    return this.catalogService.slugifyAndCheck(text, locale, excludeProductId ?? productId);
  }

  @Get('reference')
  async getReferenceData(): Promise<AdminReferenceDataDto> {
    return this.catalogService.getReferenceData();
  }
}
