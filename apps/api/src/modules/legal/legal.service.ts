import { createHash, createHmac } from 'node:crypto';
import {
  and,
  type DatabaseClient,
  type DatabaseTransaction,
  desc,
  eq,
  isNotNull,
  type LegalConsentRow,
  legalConsents,
  type LegalDocumentRow,
  legalDocuments,
  lte,
  sql,
  uuidv7,
} from '@internationalota/db';
import {
  ADMIN_AUDIT_PORT,
  type BookingAcceptedDocs,
  computeLineDiff,
  findUnknownLegalPlaceholders,
  isValidLegalDocType,
  LEGAL_DOC_TYPES,
  type LegalConsentDocType,
  type LegalConsentPort,
  type LegalDocType,
  type RecordedLegalConsentDto,
  renderSafeMarkdownToHtml,
  resolveAppEnv,
  resolveLegalPlaceholders,
  type SignUpAcceptedDocs,
  type SignUpConsentValidationFailure,
  type SignUpConsentValidationResult,
} from '@internationalota/shared';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { LocaleService } from '../../common/i18n/locale.service.js';
import {
  type AdminAuditTxPort,
  requireAdminAuditPort,
} from '../../common/ports/admin-audit.helper.js';
import { DRIZZLE_DB } from '../../database/database.module.js';
import { SettingsService } from '../settings/index.js';
import {
  legalConsentRequiredException,
  legalDocNotFoundException,
  legalDraftConflictException,
  legalUnknownPlaceholderException,
  legalValidationException,
  legalVersionChangedException,
} from './legal.errors.js';
import type {
  AdminLegalDetailResponse,
  AdminLegalDocOverviewItemDto,
  AdminLegalDocVersionDto,
  AdminLegalOverviewResponse,
  AdminLegalPreviewResponse,
  LegalDocSummaryDto,
  LegalDocumentStatus,
  PublicLegalCurrentResponse,
  PublicLegalDocDto,
  PublicLegalVersionsResponse,
} from './legal.types.js';

function resolveConsentHashPepper(): string {
  const explicit = process.env['CONSENT_HASH_PEPPER']?.trim();
  if (explicit && explicit.length >= 16) {
    return explicit;
  }

  const authSecret = process.env['BETTER_AUTH_SECRET']?.trim();
  if (authSecret && authSecret.length >= 32) {
    return createHmac('sha256', authSecret).update('legal-consent-pepper-v1').digest('hex');
  }

  const env = resolveAppEnv();
  if (env === 'staging' || env === 'production') {
    throw new Error(
      'CONSENT_HASH_PEPPER or BETTER_AUTH_SECRET must be set in staging/production to hash legal consents.',
    );
  }
  return 'local-test-consent-pepper-v1';
}

function parsePositiveInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    return null;
  }
  return value;
}

function normalizeReason(raw: unknown): string {
  const reason = typeof raw === 'string' ? raw.trim() : '';
  if (!reason) {
    throw legalValidationException('reason is required for audited legal actions');
  }
  return reason;
}

function toConsentDto(row: LegalConsentRow): RecordedLegalConsentDto {
  return {
    id: row.id,
    subjectType: row.subjectType as 'user' | 'booking',
    subjectId: row.subjectId,
    docType: row.docType as LegalConsentDocType,
    docVersion: row.docVersion,
    locale: row.locale,
    acceptedAt: row.acceptedAt.toISOString(),
    ipHash: row.ipHash,
    userAgentHash: row.userAgentHash,
  };
}

@Injectable()
export class LegalService implements LegalConsentPort, OnModuleInit {
  private readonly logger = new Logger(LegalService.name);
  private adminAuditPort: AdminAuditTxPort | null = null;
  private readonly hashPepper: string;

  constructor(
    @Inject(DRIZZLE_DB) private readonly db: DatabaseClient,
    private readonly settingsService: SettingsService,
    private readonly localeService: LocaleService,
    private readonly moduleRef: ModuleRef,
  ) {
    this.hashPepper = resolveConsentHashPepper();
  }

  onModuleInit(): void {
    try {
      this.adminAuditPort = this.moduleRef.get<AdminAuditTxPort>(ADMIN_AUDIT_PORT, {
        strict: false,
      });
    } catch {
      this.adminAuditPort = null;
    }
    if (!this.adminAuditPort) {
      this.logger.warn(
        'ADMIN_AUDIT_PORT is not bound in LegalService; admin legal mutations will fail closed with 503.',
      );
    }
  }

  private normalizeLocale(rawLocale?: string | null, acceptLanguage?: string | null): 'vi' | 'en' {
    const resolved = this.localeService.resolveLocale(rawLocale, acceptLanguage ?? undefined);
    return resolved === 'en' ? 'en' : 'vi';
  }

  private assertDocType(rawDocType: string): LegalDocType {
    if (!isValidLegalDocType(rawDocType)) {
      throw legalDocNotFoundException(`Unknown legal document type "${rawDocType}".`);
    }
    return rawDocType;
  }

  /**
   * Computes keyed SHA-256 hash of client IP or User-Agent; never stores raw IP.
   */
  private hashMetadataValue(kind: 'ip' | 'ua', raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') {
      return null;
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return null;
    }
    return createHash('sha256').update(`${this.hashPepper}:${kind}:${trimmed}`).digest('hex');
  }

  private async resolveCurrentRow(
    docType: LegalDocType,
    locale: 'vi' | 'en',
    options?: {
      readonly asOf?: Date;
      readonly tx?: Pick<DatabaseClient, 'select'>;
    },
  ): Promise<LegalDocumentRow | null> {
    const reader = options?.tx ?? this.db;
    const effectiveFilter = options?.asOf
      ? lte(legalDocuments.effectiveFrom, options.asOf)
      : sql`${legalDocuments.effectiveFrom} <= now()`;

    const [row] = await reader
      .select()
      .from(legalDocuments)
      .where(
        and(
          eq(legalDocuments.docType, docType),
          eq(legalDocuments.locale, locale),
          eq(legalDocuments.status, 'published'),
          isNotNull(legalDocuments.effectiveFrom),
          effectiveFilter,
        ),
      )
      .orderBy(desc(legalDocuments.effectiveFrom), desc(legalDocuments.version))
      .limit(1);

    return row ?? null;
  }

  private toPublicDocDto(
    row: LegalDocumentRow,
    company: Parameters<typeof resolveLegalPlaceholders>[1],
    locale: 'vi' | 'en',
  ): PublicLegalDocDto {
    const fallbackUnset = locale === 'vi' ? '[chưa cập nhật]' : '[pending]';
    const resolvedMarkdown = resolveLegalPlaceholders(row.bodyMarkdown, company, fallbackUnset);
    const renderedHtml = renderSafeMarkdownToHtml(resolvedMarkdown);
    return {
      id: row.id,
      docType: row.docType as LegalDocType,
      version: row.version,
      locale: row.locale,
      title: row.title,
      bodyMarkdown: resolvedMarkdown,
      renderedHtml,
      status: row.status as LegalDocumentStatus,
      effectiveFrom: (row.effectiveFrom ?? row.createdAt).toISOString(),
      isLawyerReviewed: row.isLawyerReviewed,
      publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private toAdminVersionDto(
    row: LegalDocumentRow,
    currentVersion: number | null,
  ): AdminLegalDocVersionDto {
    return {
      id: row.id,
      docType: row.docType as LegalDocType,
      version: row.version,
      locale: row.locale,
      title: row.title,
      bodyMarkdown: row.bodyMarkdown,
      status: row.status as LegalDocumentStatus,
      effectiveFrom: row.effectiveFrom ? row.effectiveFrom.toISOString() : null,
      isLawyerReviewed: row.isLawyerReviewed,
      lawyerReviewedBy: row.lawyerReviewedBy,
      lawyerReviewedAt: row.lawyerReviewedAt ? row.lawyerReviewedAt.toISOString() : null,
      publishedBy: row.publishedBy,
      publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
      isCurrent: currentVersion !== null && row.version === currentVersion,
    };
  }

  async getCurrentPublicSummaries(
    rawLocale?: string,
    acceptLanguage?: string,
  ): Promise<PublicLegalCurrentResponse> {
    const locale = this.normalizeLocale(rawLocale, acceptLanguage);
    const documents: LegalDocSummaryDto[] = [];
    const versions = {} as Record<LegalDocType, number>;

    for (const docType of LEGAL_DOC_TYPES) {
      const row = await this.resolveCurrentRow(docType, locale);
      if (!row) {
        throw legalDocNotFoundException(
          `No currently effective "${docType}" document found for locale "${locale}".`,
        );
      }
      versions[docType] = row.version;
      documents.push({
        docType,
        version: row.version,
        locale: row.locale,
        title: row.title,
        effectiveFrom: (row.effectiveFrom ?? row.createdAt).toISOString(),
        isLawyerReviewed: row.isLawyerReviewed,
      });
    }

    return { locale, documents, versions };
  }

  async getCurrentPublicDocument(
    rawDocType: string,
    rawLocale?: string,
    acceptLanguage?: string,
    options?: { readonly asOf?: Date },
  ): Promise<PublicLegalDocDto> {
    const docType = this.assertDocType(rawDocType);
    const locale = this.normalizeLocale(rawLocale, acceptLanguage);
    const row = await this.resolveCurrentRow(docType, locale, options);
    if (!row) {
      throw legalDocNotFoundException();
    }
    const company = await this.settingsService.getPublicCompanyProfile();
    return this.toPublicDocDto(row, company, locale);
  }

  async getPublicDocumentVersions(
    rawDocType: string,
    rawLocale?: string,
    acceptLanguage?: string,
  ): Promise<PublicLegalVersionsResponse> {
    const docType = this.assertDocType(rawDocType);
    const locale = this.normalizeLocale(rawLocale, acceptLanguage);
    const currentRow = await this.resolveCurrentRow(docType, locale);
    const currentVersion = currentRow?.version ?? null;

    const rows = await this.db
      .select()
      .from(legalDocuments)
      .where(
        and(
          eq(legalDocuments.docType, docType),
          eq(legalDocuments.locale, locale),
          eq(legalDocuments.status, 'published'),
          isNotNull(legalDocuments.effectiveFrom),
        ),
      )
      .orderBy(desc(legalDocuments.version));

    return {
      docType,
      locale,
      currentVersion,
      versions: rows.map((row) => ({
        version: row.version,
        title: row.title,
        effectiveFrom: (row.effectiveFrom ?? row.createdAt).toISOString(),
        isLawyerReviewed: row.isLawyerReviewed,
        publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
        isCurrent: currentVersion !== null && row.version === currentVersion,
      })),
    };
  }

  async getAdminOverview(rawLocale?: string): Promise<AdminLegalOverviewResponse> {
    const locale = this.normalizeLocale(rawLocale);
    const documents: AdminLegalDocOverviewItemDto[] = [];

    for (const docType of LEGAL_DOC_TYPES) {
      const currentRow = await this.resolveCurrentRow(docType, locale);
      const rows = await this.db
        .select()
        .from(legalDocuments)
        .where(and(eq(legalDocuments.docType, docType), eq(legalDocuments.locale, locale)))
        .orderBy(desc(legalDocuments.version));

      const latest = rows[0];
      if (!latest) {
        continue;
      }
      documents.push({
        docType,
        locale,
        currentVersion: currentRow?.version ?? null,
        latestVersion: latest.version,
        isLawyerReviewed: (currentRow ?? latest).isLawyerReviewed,
        hasDraft: rows.some((r) => r.status === 'draft'),
        currentTitle: (currentRow ?? latest).title,
        effectiveFrom: currentRow?.effectiveFrom ? currentRow.effectiveFrom.toISOString() : null,
      });
    }

    return { locale, documents };
  }

  async getAdminDocumentDetail(
    rawDocType: string,
    rawLocale: string,
  ): Promise<AdminLegalDetailResponse> {
    const docType = this.assertDocType(rawDocType);
    const locale = this.normalizeLocale(rawLocale);
    const currentRow = await this.resolveCurrentRow(docType, locale);
    const currentVersion = currentRow?.version ?? null;
    const company = await this.settingsService.getPublicCompanyProfile();

    const rows = await this.db
      .select()
      .from(legalDocuments)
      .where(and(eq(legalDocuments.docType, docType), eq(legalDocuments.locale, locale)))
      .orderBy(desc(legalDocuments.version));

    if (rows.length === 0) {
      throw legalDocNotFoundException();
    }

    return {
      docType,
      locale,
      currentVersion,
      company,
      versions: rows.map((row) => this.toAdminVersionDto(row, currentVersion)),
    };
  }

  async previewAdminDocument(
    rawDocType: string,
    rawLocale: string,
    input: { readonly title?: string; readonly bodyMarkdown: string },
  ): Promise<AdminLegalPreviewResponse> {
    const docType = this.assertDocType(rawDocType);
    const locale = this.normalizeLocale(rawLocale);
    if (typeof input.bodyMarkdown !== 'string') {
      throw legalValidationException('bodyMarkdown must be a string');
    }

    const currentRow = await this.resolveCurrentRow(docType, locale);
    const company = await this.settingsService.getPublicCompanyProfile();
    const fallbackUnset = locale === 'vi' ? '[chưa cập nhật]' : '[pending]';

    const title =
      typeof input.title === 'string' && input.title.trim().length > 0
        ? input.title.trim()
        : (currentRow?.title ?? docType);
    const unknownPlaceholders = findUnknownLegalPlaceholders(input.bodyMarkdown);
    const resolvedMarkdown = resolveLegalPlaceholders(input.bodyMarkdown, company, fallbackUnset);
    const renderedHtml = renderSafeMarkdownToHtml(resolvedMarkdown);
    const diffFromCurrent = computeLineDiff(currentRow?.bodyMarkdown ?? '', input.bodyMarkdown);

    return {
      docType,
      locale,
      title,
      resolvedMarkdown,
      renderedHtml,
      unknownPlaceholders,
      diffFromCurrent,
    };
  }

  async createDraftVersion(
    rawDocType: string,
    rawLocale: string,
    input: { readonly title: string; readonly bodyMarkdown: string; readonly reason?: string },
    actorUserId: string,
  ): Promise<AdminLegalDocVersionDto> {
    const docType = this.assertDocType(rawDocType);
    const locale = this.normalizeLocale(rawLocale);
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    const bodyMarkdown = typeof input.bodyMarkdown === 'string' ? input.bodyMarkdown.trim() : '';
    if (!title || title.length > 200) {
      throw legalValidationException('title is required and must be <= 200 characters');
    }
    if (!bodyMarkdown) {
      throw legalValidationException('bodyMarkdown is required');
    }
    const reason =
      typeof input.reason === 'string' && input.reason.trim().length > 0
        ? input.reason.trim()
        : 'create legal draft';

    const created = await this.db.transaction(async (tx) => {
      const auditPort = requireAdminAuditPort(
        this.adminAuditPort,
        this.logger,
        'legal_draft_create',
        `${docType}:${locale}`,
      );

      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('legal_doc_version'), hashtext(${`${docType}:${locale}`}))`,
      );

      const maxRes = await tx.execute(sql`
        SELECT COALESCE(MAX(version), 0)::int AS "maxVersion"
        FROM legal.documents
        WHERE doc_type = ${docType} AND locale = ${locale}
      `);
      const nextVersion = Number(maxRes.rows[0]?.['maxVersion'] ?? 0) + 1;

      const [inserted] = await tx
        .insert(legalDocuments)
        .values({
          id: uuidv7(),
          docType,
          version: nextVersion,
          locale,
          title,
          bodyMarkdown,
          status: 'draft',
          effectiveFrom: null,
          isLawyerReviewed: false,
          createdBy: actorUserId,
        })
        .returning();

      if (!inserted) {
        throw new Error('Failed to insert legal draft version.');
      }

      await auditPort.recordAudit(tx, {
        actorUserId,
        action: 'legal_draft_create',
        targetType: 'legal_document',
        targetId: inserted.id,
        reason,
      });

      return inserted;
    });

    const current = await this.resolveCurrentRow(docType, locale);
    return this.toAdminVersionDto(created, current?.version ?? null);
  }

  async publishVersion(
    rawDocType: string,
    rawLocale: string,
    version: number,
    input: { readonly effectiveFrom?: string | null; readonly reason: string },
    actorUserId: string,
  ): Promise<AdminLegalDocVersionDto> {
    const docType = this.assertDocType(rawDocType);
    const locale = this.normalizeLocale(rawLocale);
    if (!Number.isInteger(version) || version < 1) {
      throw legalValidationException('version must be a positive integer');
    }
    const reason = normalizeReason(input.reason);

    const updated = await this.db.transaction(async (tx) => {
      const auditPort = requireAdminAuditPort(
        this.adminAuditPort,
        this.logger,
        'legal_document_publish',
        `${docType}:${locale}:v${version}`,
      );

      const [row] = await tx
        .select()
        .from(legalDocuments)
        .where(
          and(
            eq(legalDocuments.docType, docType),
            eq(legalDocuments.locale, locale),
            eq(legalDocuments.version, version),
          ),
        )
        .for('update')
        .limit(1);

      if (!row) {
        throw legalDocNotFoundException();
      }
      if (row.status !== 'draft') {
        throw legalDraftConflictException(
          `Legal document ${docType} (${locale}) v${version} is already published.`,
        );
      }

      const unknownPlaceholders = findUnknownLegalPlaceholders(row.bodyMarkdown);
      if (unknownPlaceholders.length > 0) {
        throw legalUnknownPlaceholderException(unknownPlaceholders);
      }

      const nowRes = await tx.execute(sql`SELECT now() AS "nowTs"`);
      const dbNowRaw = nowRes.rows[0]?.['nowTs'];
      const dbNow = dbNowRaw instanceof Date ? dbNowRaw : new Date();

      let targetEffectiveFrom: Date | null = null;
      if (typeof input.effectiveFrom === 'string' && input.effectiveFrom.trim().length > 0) {
        const parsed = new Date(input.effectiveFrom.trim());
        if (Number.isNaN(parsed.getTime())) {
          throw legalValidationException('effectiveFrom must be a valid ISO-8601 timestamp');
        }
        if (parsed.getTime() < dbNow.getTime()) {
          throw legalValidationException('effectiveFrom must be >= current database time');
        }
        targetEffectiveFrom = parsed;
      }

      const [publishedRow] = await tx
        .update(legalDocuments)
        .set({
          status: 'published',
          effectiveFrom: targetEffectiveFrom ?? sql`now()`,
          publishedBy: actorUserId,
          publishedAt: sql`now()`,
        })
        .where(eq(legalDocuments.id, row.id))
        .returning();

      if (!publishedRow) {
        throw new Error('Failed to publish legal document version.');
      }

      await auditPort.recordAudit(tx, {
        actorUserId,
        action: 'legal_document_publish',
        targetType: 'legal_document',
        targetId: publishedRow.id,
        reason,
      });

      return publishedRow;
    });

    const current = await this.resolveCurrentRow(docType, locale);
    return this.toAdminVersionDto(updated, current?.version ?? null);
  }

  async setLawyerReviewed(
    rawDocType: string,
    rawLocale: string,
    version: number,
    input: { readonly isLawyerReviewed: boolean; readonly reason: string },
    actorUserId: string,
  ): Promise<AdminLegalDocVersionDto> {
    const docType = this.assertDocType(rawDocType);
    const locale = this.normalizeLocale(rawLocale);
    if (!Number.isInteger(version) || version < 1) {
      throw legalValidationException('version must be a positive integer');
    }
    if (typeof input.isLawyerReviewed !== 'boolean') {
      throw legalValidationException('isLawyerReviewed must be a boolean');
    }
    const reason = normalizeReason(input.reason);

    const updated = await this.db.transaction(async (tx) => {
      const auditPort = requireAdminAuditPort(
        this.adminAuditPort,
        this.logger,
        'legal_lawyer_review_update',
        `${docType}:${locale}:v${version}`,
      );

      const [row] = await tx
        .select()
        .from(legalDocuments)
        .where(
          and(
            eq(legalDocuments.docType, docType),
            eq(legalDocuments.locale, locale),
            eq(legalDocuments.version, version),
          ),
        )
        .for('update')
        .limit(1);

      if (!row) {
        throw legalDocNotFoundException();
      }

      const [updatedRow] = await tx
        .update(legalDocuments)
        .set({
          isLawyerReviewed: input.isLawyerReviewed,
          lawyerReviewedBy: actorUserId,
          lawyerReviewedAt: sql`now()`,
        })
        .where(eq(legalDocuments.id, row.id))
        .returning();

      if (!updatedRow) {
        throw new Error('Failed to update lawyer review flag.');
      }

      await auditPort.recordAudit(tx, {
        actorUserId,
        action: 'legal_lawyer_review_update',
        targetType: 'legal_document',
        targetId: updatedRow.id,
        reason,
      });

      return updatedRow;
    });

    const current = await this.resolveCurrentRow(docType, locale);
    return this.toAdminVersionDto(updated, current?.version ?? null);
  }

  async validateSignUpConsent(input: {
    readonly acceptedDocs?: unknown;
    readonly locale?: string | undefined;
  }): Promise<SignUpConsentValidationResult | SignUpConsentValidationFailure> {
    const locale = this.normalizeLocale(input.locale);
    const currentTerms = await this.resolveCurrentRow('terms', locale);
    const currentPrivacy = await this.resolveCurrentRow('privacy', locale);
    if (!currentTerms || !currentPrivacy) {
      throw new Error(`Missing seeded published legal documents for sign-up (${locale}).`);
    }

    const currentVersions: SignUpAcceptedDocs = {
      terms: currentTerms.version,
      privacy: currentPrivacy.version,
    };

    const raw = input.acceptedDocs;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return { ok: false, reason: 'missing', currentVersions };
    }
    const obj = raw as Record<string, unknown>;
    const termsVer = parsePositiveInt(obj['terms']);
    const privacyVer = parsePositiveInt(obj['privacy']);
    if (termsVer === null || privacyVer === null) {
      return { ok: false, reason: 'missing', currentVersions };
    }
    if (termsVer !== currentVersions.terms || privacyVer !== currentVersions.privacy) {
      return { ok: false, reason: 'stale', currentVersions };
    }

    return {
      ok: true,
      acceptedVersions: { terms: termsVer, privacy: privacyVer },
      locale,
    };
  }

  async recordSignUpConsents(params: {
    readonly userId: string;
    readonly locale: string;
    readonly acceptedVersions: SignUpAcceptedDocs;
    readonly rawIp: string | null;
    readonly rawUserAgent: string | null;
  }): Promise<void> {
    const locale = this.normalizeLocale(params.locale);
    const ipHash = this.hashMetadataValue('ip', params.rawIp);
    const userAgentHash = this.hashMetadataValue('ua', params.rawUserAgent);

    await this.db.insert(legalConsents).values([
      {
        id: uuidv7(),
        subjectType: 'user',
        subjectId: params.userId,
        docType: 'terms',
        docVersion: params.acceptedVersions.terms,
        locale,
        ipHash,
        userAgentHash,
      },
      {
        id: uuidv7(),
        subjectType: 'user',
        subjectId: params.userId,
        docType: 'privacy',
        docVersion: params.acceptedVersions.privacy,
        locale,
        ipHash,
        userAgentHash,
      },
    ]);
  }

  async validateBookingConsentsOrThrow(params: {
    readonly acceptedDocs: unknown;
    readonly locale: string;
  }): Promise<BookingAcceptedDocs> {
    const locale = this.normalizeLocale(params.locale);
    const [currentTerms, currentPrivacy, currentCancellation] = await Promise.all([
      this.resolveCurrentRow('terms', locale),
      this.resolveCurrentRow('privacy', locale),
      this.resolveCurrentRow('cancellation_refund', locale),
    ]);
    if (!currentTerms || !currentPrivacy || !currentCancellation) {
      throw new Error(`Missing seeded published legal documents for booking (${locale}).`);
    }

    const currentVersions: BookingAcceptedDocs = {
      terms: currentTerms.version,
      privacy: currentPrivacy.version,
      cancellation_refund: currentCancellation.version,
    };

    const raw = params.acceptedDocs;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw legalConsentRequiredException(
        'acceptedDocs with terms, privacy, and cancellation_refund versions is required.',
        currentVersions as unknown as Readonly<Record<string, number>>,
      );
    }

    const obj = raw as Record<string, unknown>;
    const termsVer = parsePositiveInt(obj['terms']);
    const privacyVer = parsePositiveInt(obj['privacy']);
    const cancelVer = parsePositiveInt(obj['cancellation_refund']);
    if (termsVer === null || privacyVer === null || cancelVer === null) {
      throw legalConsentRequiredException(
        'acceptedDocs must include positive integer versions for terms, privacy, and cancellation_refund.',
        currentVersions as unknown as Readonly<Record<string, number>>,
      );
    }

    if (
      termsVer !== currentVersions.terms ||
      privacyVer !== currentVersions.privacy ||
      cancelVer !== currentVersions.cancellation_refund
    ) {
      throw legalVersionChangedException(
        currentVersions as unknown as Readonly<Record<string, number>>,
      );
    }

    return {
      terms: termsVer,
      privacy: privacyVer,
      cancellation_refund: cancelVer,
    };
  }

  async recordBookingConsents(
    tx: unknown,
    params: {
      readonly bookingId: string;
      readonly locale: string;
      readonly acceptedVersions: BookingAcceptedDocs;
      readonly tourPolicyVersion: number;
      readonly rawIp: string | null;
      readonly rawUserAgent: string | null;
    },
  ): Promise<void> {
    const dbTx = tx as DatabaseTransaction;
    const locale = this.normalizeLocale(params.locale);
    const ipHash = this.hashMetadataValue('ip', params.rawIp);
    const userAgentHash = this.hashMetadataValue('ua', params.rawUserAgent);
    const tourPolicyVersion =
      Number.isInteger(params.tourPolicyVersion) && params.tourPolicyVersion > 0
        ? params.tourPolicyVersion
        : 1;

    await dbTx.insert(legalConsents).values([
      {
        id: uuidv7(),
        subjectType: 'booking',
        subjectId: params.bookingId,
        docType: 'terms',
        docVersion: params.acceptedVersions.terms,
        locale,
        ipHash,
        userAgentHash,
      },
      {
        id: uuidv7(),
        subjectType: 'booking',
        subjectId: params.bookingId,
        docType: 'privacy',
        docVersion: params.acceptedVersions.privacy,
        locale,
        ipHash,
        userAgentHash,
      },
      {
        id: uuidv7(),
        subjectType: 'booking',
        subjectId: params.bookingId,
        docType: 'cancellation_refund',
        docVersion: params.acceptedVersions.cancellation_refund,
        locale,
        ipHash,
        userAgentHash,
      },
      {
        id: uuidv7(),
        subjectType: 'booking',
        subjectId: params.bookingId,
        docType: 'tour_cancellation_policy',
        docVersion: tourPolicyVersion,
        locale,
        ipHash,
        userAgentHash,
      },
    ]);
  }

  async validateAndRecordBookingConsents(
    tx: unknown,
    params: {
      readonly bookingId: string;
      readonly locale: string;
      readonly acceptedDocs: unknown;
      readonly tourPolicyVersion: number;
      readonly rawIp: string | null;
      readonly rawUserAgent: string | null;
    },
  ): Promise<void> {
    const acceptedVersions = await this.validateBookingConsentsOrThrow({
      acceptedDocs: params.acceptedDocs,
      locale: params.locale,
    });
    await this.recordBookingConsents(tx, {
      bookingId: params.bookingId,
      locale: params.locale,
      acceptedVersions,
      tourPolicyVersion: params.tourPolicyVersion,
      rawIp: params.rawIp,
      rawUserAgent: params.rawUserAgent,
    });
  }

  async getConsentsForBooking(bookingId: string): Promise<readonly RecordedLegalConsentDto[]> {
    const rows = await this.db
      .select()
      .from(legalConsents)
      .where(and(eq(legalConsents.subjectType, 'booking'), eq(legalConsents.subjectId, bookingId)));
    return rows.map(toConsentDto);
  }
}
