import { Controller, Get, Headers, Param, Query } from '@nestjs/common';
import { LegalService } from './legal.service.js';
import type {
  PublicLegalCurrentResponse,
  PublicLegalDocDto,
  PublicLegalVersionsResponse,
} from './legal.types.js';

@Controller('public/legal')
export class LegalPublicController {
  constructor(private readonly legalService: LegalService) {}

  @Get('current')
  async getCurrentSummaries(
    @Query('locale') locale?: string,
    @Headers('accept-language') acceptLanguage?: string,
  ): Promise<PublicLegalCurrentResponse> {
    return this.legalService.getCurrentPublicSummaries(locale, acceptLanguage);
  }

  @Get(':docType/versions')
  async getVersions(
    @Param('docType') docType: string,
    @Query('locale') locale?: string,
    @Headers('accept-language') acceptLanguage?: string,
  ): Promise<PublicLegalVersionsResponse> {
    return this.legalService.getPublicDocumentVersions(docType, locale, acceptLanguage);
  }

  @Get(':docType')
  async getDocument(
    @Param('docType') docType: string,
    @Query('locale') locale?: string,
    @Headers('accept-language') acceptLanguage?: string,
  ): Promise<PublicLegalDocDto> {
    return this.legalService.getCurrentPublicDocument(docType, locale, acceptLanguage);
  }
}
