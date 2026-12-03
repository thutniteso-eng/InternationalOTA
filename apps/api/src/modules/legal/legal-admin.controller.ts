import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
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
import { LegalService } from './legal.service.js';
import type {
  AdminLegalDetailResponse,
  AdminLegalDocVersionDto,
  AdminLegalOverviewResponse,
  AdminLegalPreviewResponse,
} from './legal.types.js';

interface CreateDraftBody {
  title: string;
  bodyMarkdown: string;
  reason?: string;
}

interface PreviewDraftBody {
  title?: string;
  bodyMarkdown: string;
}

interface PublishVersionBody {
  effectiveFrom?: string | null;
  reason: string;
}

interface LawyerReviewBody {
  isLawyerReviewed: boolean;
  reason: string;
}

@Controller('admin/legal')
@UseGuards(AuthGuard, RolesGuard)
export class LegalAdminController {
  constructor(private readonly legalService: LegalService) {}

  @Get()
  @Roles('admin', 'operator')
  async getOverview(@Query('locale') locale?: string): Promise<AdminLegalOverviewResponse> {
    return this.legalService.getAdminOverview(locale);
  }

  @Get(':docType/:locale')
  @Roles('admin', 'operator')
  async getDetail(
    @Param('docType') docType: string,
    @Param('locale') locale: string,
  ): Promise<AdminLegalDetailResponse> {
    return this.legalService.getAdminDocumentDetail(docType, locale);
  }

  @Post(':docType/:locale/preview')
  @Roles('admin', 'operator')
  @HttpCode(HttpStatus.OK)
  async previewDraft(
    @Param('docType') docType: string,
    @Param('locale') locale: string,
    @Body() body: PreviewDraftBody,
  ): Promise<AdminLegalPreviewResponse> {
    return this.legalService.previewAdminDocument(docType, locale, {
      ...(body?.title !== undefined ? { title: body.title } : {}),
      bodyMarkdown: body?.bodyMarkdown,
    });
  }

  @Post(':docType/:locale/drafts')
  @Roles('admin', 'operator')
  @Idempotent()
  @HttpCode(HttpStatus.CREATED)
  async createDraft(
    @CurrentPrincipal() principal: Principal,
    @Param('docType') docType: string,
    @Param('locale') locale: string,
    @Body() body: CreateDraftBody,
  ): Promise<AdminLegalDocVersionDto> {
    return this.legalService.createDraftVersion(
      docType,
      locale,
      {
        title: body?.title,
        bodyMarkdown: body?.bodyMarkdown,
        ...(body?.reason !== undefined ? { reason: body.reason } : {}),
      },
      principal.userId,
    );
  }

  @Post(':docType/:locale/versions/:version/publish')
  @Roles('admin')
  @Idempotent()
  @HttpCode(HttpStatus.OK)
  async publishVersion(
    @CurrentPrincipal() principal: Principal,
    @Param('docType') docType: string,
    @Param('locale') locale: string,
    @Param('version', ParseIntPipe) version: number,
    @Body() body: PublishVersionBody,
  ): Promise<AdminLegalDocVersionDto> {
    return this.legalService.publishVersion(
      docType,
      locale,
      version,
      {
        ...(body?.effectiveFrom !== undefined ? { effectiveFrom: body.effectiveFrom } : {}),
        reason: body?.reason,
      },
      principal.userId,
    );
  }

  @Post(':docType/:locale/versions/:version/lawyer-review')
  @Roles('admin')
  @Idempotent()
  @HttpCode(HttpStatus.OK)
  async setLawyerReviewed(
    @CurrentPrincipal() principal: Principal,
    @Param('docType') docType: string,
    @Param('locale') locale: string,
    @Param('version', ParseIntPipe) version: number,
    @Body() body: LawyerReviewBody,
  ): Promise<AdminLegalDocVersionDto> {
    return this.legalService.setLawyerReviewed(
      docType,
      locale,
      version,
      {
        isLawyerReviewed: body?.isLawyerReviewed,
        reason: body?.reason,
      },
      principal.userId,
    );
  }
}
