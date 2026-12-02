import {
  type DatabaseClient,
  type DatabaseTransaction,
  desc,
  eq,
  PAYMENT_PROVIDER_ENVIRONMENTS,
  PAYMENT_PROVIDER_NAMES,
  type PaymentProviderEnvironment,
  type PaymentProviderName,
  settingsCompanyProfileVersions,
  type SettingsCompanyProfileVersionRow,
  settingsPaymentProviderVersions,
  type SettingsPaymentProviderVersionRow,
  sql,
} from '@internationalota/db';
import {
  ADMIN_AUDIT_PORT,
  type AdminAuditRecordInput,
  resolveAppEnv,
} from '@internationalota/shared';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { getRequestId } from '../../common/observability/request-context.js';
import { requireAdminAuditPort } from '../../common/ports/admin-audit.helper.js';
import { DRIZZLE_DB } from '../../database/database.module.js';
import {
  decryptSecretAes256Gcm,
  encryptSecretAes256Gcm,
  extractSecretLast4,
  MIN_PROVIDER_SECRET_LENGTH,
  resolveSettingsKeyRing,
  type SettingsKeyRing,
} from './settings-crypto.js';
import {
  settingsCompanyInvalidException,
  settingsMockForbiddenInProductionException,
  settingsProviderInvalidException,
  settingsProviderNotFoundException,
  settingsReasonRequiredException,
  settingsSecretInConfigForbiddenException,
  settingsSecretTooShortException,
} from './settings.errors.js';
import type {
  CompanyProfileDto,
  CompanyProfileFieldDiffDto,
  CompanyProfileHistoryEntryDto,
  PaymentProviderAdminDto,
  ProviderConfigSnapshotDto,
  ProviderCredentialsResult,
  PublicCompanyDto,
  PublicEnabledPaymentProviderDto,
  RotatedProviderKeyEntry,
  RotateEncryptionKeysResult,
  UpdateCompanyProfileInput,
  UpdatePaymentProviderInput,
} from './settings.types.js';

interface AdminAuditPortLike {
  recordAudit(tx: DatabaseTransaction, input: AdminAuditRecordInput): Promise<void>;
}

const COMPANY_PROFILE_TRACKED_FIELDS = [
  'legalName',
  'tradeName',
  'taxCode',
  'businessRegistrationNo',
  'address',
  'phone',
  'email',
  'website',
  'representativeName',
  'travelLicenceNo',
  'ecommerceRegistrationNo',
  'isPlaceholder',
] as const;

const MIN_SECRET_LENGTH = MIN_PROVIDER_SECRET_LENGTH;
const FORBIDDEN_CONFIG_KEY_PATTERN = /secret|password|privatekey|ciphertext/i;

function assertRequiredText(field: string, value: unknown, maxLen = 250): string {
  if (typeof value !== 'string') {
    throw settingsCompanyInvalidException(`Field "${field}" must be a non-empty string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLen) {
    throw settingsCompanyInvalidException(
      `Field "${field}" must be between 1 and ${maxLen} characters.`,
    );
  }
  return trimmed;
}

function normalizeOptionalText(field: string, value: unknown, maxLen = 120): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw settingsCompanyInvalidException(`Field "${field}" must be a string or null.`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > maxLen) {
    throw settingsCompanyInvalidException(`Field "${field}" must be at most ${maxLen} characters.`);
  }
  return trimmed;
}

function scanConfigForForbiddenSecretKeys(value: unknown, path = ''): void {
  if (value === null || value === undefined || typeof value !== 'object') {
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      scanConfigForForbiddenSecretKeys(value[i], `${path}[${i}]`);
    }
    return;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const fullPath = path ? `${path}.${k}` : k;
    if (FORBIDDEN_CONFIG_KEY_PATTERN.test(k)) {
      throw settingsSecretInConfigForbiddenException(fullPath);
    }
    scanConfigForForbiddenSecretKeys(v, fullPath);
  }
}

function toCompanyProfileDto(row: SettingsCompanyProfileVersionRow): CompanyProfileDto {
  return {
    version: row.version,
    legalName: row.legalName,
    tradeName: row.tradeName,
    taxCode: row.taxCode,
    businessRegistrationNo: row.businessRegistrationNo,
    address: row.address,
    phone: row.phone,
    email: row.email,
    website: row.website,
    representativeName: row.representativeName,
    travelLicenceNo: row.travelLicenceNo,
    ecommerceRegistrationNo: row.ecommerceRegistrationNo,
    isPlaceholder: row.isPlaceholder,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

function toPublicCompanyDto(row: SettingsCompanyProfileVersionRow): PublicCompanyDto {
  return {
    legalName: row.legalName,
    tradeName: row.tradeName,
    taxCode: row.taxCode,
    businessRegistrationNo: row.businessRegistrationNo,
    address: row.address,
    phone: row.phone,
    email: row.email,
    website: row.website,
    representativeName: row.representativeName,
    travelLicenceNo: row.travelLicenceNo,
    ecommerceRegistrationNo: row.ecommerceRegistrationNo,
    isPlaceholder: row.isPlaceholder,
  };
}

function toPaymentProviderAdminDto(
  row: SettingsPaymentProviderVersionRow,
): PaymentProviderAdminDto {
  return {
    provider: row.provider as PaymentProviderName,
    version: row.version,
    enabled: row.enabled,
    displayOrder: row.displayOrder,
    environment: row.environment as PaymentProviderEnvironment,
    config: row.config,
    hasSecret: row.secretCiphertext !== null,
    secretLast4:
      row.secretCiphertext !== null && row.secretLast4 !== null && row.secretLast4.length === 4
        ? row.secretLast4
        : null,
    secretKeyId: row.secretKeyId,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class SettingsService implements OnModuleInit {
  private readonly logger = new Logger(SettingsService.name);
  private adminAuditPort: AdminAuditPortLike | null = null;
  private keyRing: SettingsKeyRing;

  constructor(
    @Inject(DRIZZLE_DB) private readonly db: DatabaseClient,
    private readonly moduleRef?: ModuleRef,
  ) {
    this.keyRing = resolveSettingsKeyRing();
  }

  onModuleInit(): void {
    this.keyRing = resolveSettingsKeyRing();
    if (this.keyRing.isEphemeralFallback) {
      this.logger.warn(
        JSON.stringify({
          level: 'warn',
          event: 'settings_ephemeral_encryption_key_in_use',
          appEnv: resolveAppEnv(),
          activeKeyId: this.keyRing.activeKeyId,
        }),
      );
    }

    if (this.moduleRef) {
      try {
        this.adminAuditPort = this.moduleRef.get<AdminAuditPortLike>(ADMIN_AUDIT_PORT, {
          strict: false,
        });
      } catch {
        this.adminAuditPort = null;
      }
    }
    if (!this.adminAuditPort) {
      this.logger.warn(
        'ADMIN_AUDIT_PORT is not bound in SettingsService; settings mutations will fail closed with 503.',
      );
    }
  }

  /**
   * Refreshes the key ring from current process environment (used by key rotation CLI and tests).
   */
  reloadKeyRing(): SettingsKeyRing {
    this.keyRing = resolveSettingsKeyRing();
    return this.keyRing;
  }

  getActiveKeyId(): string {
    return this.keyRing.activeKeyId;
  }

  private async getLatestCompanyProfileRow(
    executor: DatabaseClient | DatabaseTransaction = this.db,
  ): Promise<SettingsCompanyProfileVersionRow> {
    const [latest] = await executor
      .select()
      .from(settingsCompanyProfileVersions)
      .orderBy(desc(settingsCompanyProfileVersions.version))
      .limit(1);

    if (!latest) {
      throw new Error(
        'settings.company_profile_versions has no rows; run migrations to seed version 1.',
      );
    }
    return latest;
  }

  async getCompanyProfile(): Promise<CompanyProfileDto> {
    const latest = await this.getLatestCompanyProfileRow();
    return toCompanyProfileDto(latest);
  }

  async getPublicCompanyProfile(): Promise<PublicCompanyDto> {
    const latest = await this.getLatestCompanyProfileRow();
    return toPublicCompanyDto(latest);
  }

  async listCompanyProfileHistory(limit = 30): Promise<readonly CompanyProfileHistoryEntryDto[]> {
    const safeLimit = Math.min(Math.max(1, Math.trunc(limit)), 100);
    const rowsDesc = await this.db
      .select()
      .from(settingsCompanyProfileVersions)
      .orderBy(desc(settingsCompanyProfileVersions.version))
      .limit(safeLimit);

    // Fetch one extra preceding row when needed to diff the oldest returned version accurately
    const oldestReturned = rowsDesc[rowsDesc.length - 1];
    let priorRow: SettingsCompanyProfileVersionRow | null = null;
    if (oldestReturned && oldestReturned.version > 1) {
      const [prev] = await this.db
        .select()
        .from(settingsCompanyProfileVersions)
        .where(eq(settingsCompanyProfileVersions.version, oldestReturned.version - 1))
        .limit(1);
      priorRow = prev ?? null;
    }

    const entries: CompanyProfileHistoryEntryDto[] = [];
    for (let i = 0; i < rowsDesc.length; i++) {
      const curr = rowsDesc[i]!;
      const prev = i + 1 < rowsDesc.length ? rowsDesc[i + 1]! : priorRow;
      const changes: CompanyProfileFieldDiffDto[] = [];

      for (const field of COMPANY_PROFILE_TRACKED_FIELDS) {
        const currVal = curr[field];
        const prevVal = prev ? prev[field] : null;
        if (prev === null) {
          if (currVal !== null) {
            changes.push({ field, previous: null, current: currVal });
          }
        } else if (currVal !== prevVal) {
          changes.push({ field, previous: prevVal, current: currVal });
        }
      }

      entries.push({
        version: curr.version,
        createdBy: curr.createdBy,
        createdAt: curr.createdAt.toISOString(),
        isPlaceholder: curr.isPlaceholder,
        changes,
      });
    }

    return entries;
  }

  async updateCompanyProfile(
    input: UpdateCompanyProfileInput,
    actor: { readonly actorUserId: string; readonly requestId?: string | null },
  ): Promise<CompanyProfileDto> {
    if (typeof input !== 'object' || input === null) {
      throw settingsCompanyInvalidException('Request body must be a JSON object.');
    }
    const clean = {
      legalName: assertRequiredText('legalName', input.legalName),
      tradeName: assertRequiredText('tradeName', input.tradeName),
      taxCode: assertRequiredText('taxCode', input.taxCode, 64),
      businessRegistrationNo: assertRequiredText(
        'businessRegistrationNo',
        input.businessRegistrationNo,
        64,
      ),
      address: assertRequiredText('address', input.address, 400),
      phone: assertRequiredText('phone', input.phone, 64),
      email: assertRequiredText('email', input.email, 200),
      website: assertRequiredText('website', input.website, 250),
      representativeName: assertRequiredText('representativeName', input.representativeName),
      travelLicenceNo: normalizeOptionalText('travelLicenceNo', input.travelLicenceNo),
      ecommerceRegistrationNo: normalizeOptionalText(
        'ecommerceRegistrationNo',
        input.ecommerceRegistrationNo,
      ),
    };

    const inserted = await this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('settings_company_profile'), 0)`);

      const current = await this.getLatestCompanyProfileRow(tx);
      const nextVersion = current.version + 1;
      const nextIsPlaceholder =
        typeof input.isPlaceholder === 'boolean' ? input.isPlaceholder : current.isPlaceholder;

      const [row] = await tx
        .insert(settingsCompanyProfileVersions)
        .values({
          version: nextVersion,
          legalName: clean.legalName,
          tradeName: clean.tradeName,
          taxCode: clean.taxCode,
          businessRegistrationNo: clean.businessRegistrationNo,
          address: clean.address,
          phone: clean.phone,
          email: clean.email,
          website: clean.website,
          representativeName: clean.representativeName,
          travelLicenceNo: clean.travelLicenceNo,
          ecommerceRegistrationNo: clean.ecommerceRegistrationNo,
          isPlaceholder: nextIsPlaceholder,
          createdBy: actor.actorUserId,
        })
        .returning();

      if (!row) {
        throw new Error('Failed to insert company profile version');
      }

      const auditPort = requireAdminAuditPort(
        this.adminAuditPort,
        this.logger,
        'company_profile_update',
        `v${nextVersion}`,
      );
      await auditPort.recordAudit(tx, {
        actorUserId: actor.actorUserId,
        action: 'company_profile_update',
        targetType: 'company_profile',
        targetId: `v${nextVersion}`,
        reason: input.reason?.trim() || 'Updated company profile',
        requestId: actor.requestId ?? getRequestId() ?? null,
      });

      return row;
    });

    this.logger.log(
      JSON.stringify({
        level: 'info',
        event: 'settings_company_profile_updated',
        version: inserted.version,
        isPlaceholder: inserted.isPlaceholder,
        actorUserId: actor.actorUserId,
      }),
    );

    return toCompanyProfileDto(inserted);
  }

  private async getLatestProviderRow(
    provider: PaymentProviderName,
    executor: DatabaseClient | DatabaseTransaction = this.db,
  ): Promise<SettingsPaymentProviderVersionRow | null> {
    const [row] = await executor
      .select()
      .from(settingsPaymentProviderVersions)
      .where(eq(settingsPaymentProviderVersions.provider, provider))
      .orderBy(desc(settingsPaymentProviderVersions.version))
      .limit(1);
    return row ?? null;
  }

  private async listLatestProviderRows(
    executor: DatabaseClient | DatabaseTransaction = this.db,
  ): Promise<readonly SettingsPaymentProviderVersionRow[]> {
    const rows: SettingsPaymentProviderVersionRow[] = [];
    for (const provider of PAYMENT_PROVIDER_NAMES) {
      const latest = await this.getLatestProviderRow(provider, executor);
      if (latest) {
        rows.push(latest);
      }
    }
    rows.sort((a, b) => a.displayOrder - b.displayOrder || a.provider.localeCompare(b.provider));
    return rows;
  }

  async listPaymentProvidersAdmin(): Promise<readonly PaymentProviderAdminDto[]> {
    const rows = await this.listLatestProviderRows();
    return rows.map(toPaymentProviderAdminDto);
  }

  async getEnabledPaymentProviders(options?: {
    readonly currency?: string;
  }): Promise<readonly PublicEnabledPaymentProviderDto[]> {
    const rows = await this.listLatestProviderRows();
    const isProd = resolveAppEnv() === 'production';
    const normalizedCurrency = options?.currency?.trim().toUpperCase();

    return rows
      .filter((row) => {
        if (!row.enabled) {
          return false;
        }
        // D-020: Mock adapter is strictly refused in production
        if (isProd && row.provider === 'mock') {
          return false;
        }
        // VNPay supports VND only
        if (normalizedCurrency && row.provider === 'vnpay' && normalizedCurrency !== 'VND') {
          return false;
        }
        return true;
      })
      .map((row) => ({
        provider: row.provider as PaymentProviderName,
        displayOrder: row.displayOrder,
        environment: row.environment as PaymentProviderEnvironment,
        config: row.config,
      }));
  }

  async getProviderConfigSnapshot(
    provider: PaymentProviderName,
  ): Promise<ProviderConfigSnapshotDto | null> {
    if (!(PAYMENT_PROVIDER_NAMES as readonly string[]).includes(provider)) {
      return null;
    }
    const row = await this.getLatestProviderRow(provider);
    if (!row) {
      return null;
    }
    return {
      provider: row.provider as PaymentProviderName,
      configVersion: row.version,
      environment: row.environment as PaymentProviderEnvironment,
      config: row.config,
      hasSecret: row.secretCiphertext !== null,
      secretLast4:
        row.secretCiphertext !== null && row.secretLast4 !== null && row.secretLast4.length === 4
          ? row.secretLast4
          : null,
    };
  }

  /**
   * Server-only API for payment adapters to obtain the decrypted secret + configVersion.
   * Never logs the returned secret.
   */
  async resolveProviderCredentials(
    provider: PaymentProviderName,
  ): Promise<ProviderCredentialsResult | null> {
    if (!(PAYMENT_PROVIDER_NAMES as readonly string[]).includes(provider)) {
      return null;
    }
    const row = await this.getLatestProviderRow(provider);
    if (!row) {
      return null;
    }

    let decryptedSecret: string | null = null;
    if (row.secretCiphertext !== null) {
      const keyId = row.secretKeyId;
      if (!keyId) {
        throw new Error(`Provider "${provider}" v${row.version} has ciphertext without keyId.`);
      }
      const key = this.keyRing.keys.get(keyId);
      if (!key) {
        throw new Error(
          `Encryption key "${keyId}" required to decrypt provider "${provider}" v${row.version} is not configured.`,
        );
      }
      decryptedSecret = decryptSecretAes256Gcm(row.secretCiphertext, key, provider);
    }

    return {
      provider: row.provider as PaymentProviderName,
      configVersion: row.version,
      environment: row.environment as PaymentProviderEnvironment,
      config: row.config,
      secret: decryptedSecret,
    };
  }

  async updatePaymentProvider(
    rawProvider: string,
    input: UpdatePaymentProviderInput,
    actor: { readonly actorUserId: string; readonly requestId?: string | null },
  ): Promise<PaymentProviderAdminDto> {
    const provider = rawProvider.trim() as PaymentProviderName;
    if (!(PAYMENT_PROVIDER_NAMES as readonly string[]).includes(provider)) {
      throw settingsProviderNotFoundException(rawProvider);
    }
    if (typeof input !== 'object' || input === null) {
      throw settingsProviderInvalidException('Request body must be a JSON object.');
    }

    const cleanReason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (!cleanReason) {
      throw settingsReasonRequiredException();
    }

    if (typeof input.enabled !== 'boolean') {
      throw settingsProviderInvalidException('enabled must be a boolean.');
    }
    if (
      typeof input.displayOrder !== 'number' ||
      !Number.isInteger(input.displayOrder) ||
      input.displayOrder < 0
    ) {
      throw settingsProviderInvalidException('displayOrder must be a non-negative integer.');
    }
    if (!(PAYMENT_PROVIDER_ENVIRONMENTS as readonly string[]).includes(input.environment)) {
      throw settingsProviderInvalidException(
        `environment must be one of: ${PAYMENT_PROVIDER_ENVIRONMENTS.join(', ')}.`,
      );
    }
    if (typeof input.config !== 'object' || input.config === null || Array.isArray(input.config)) {
      throw settingsProviderInvalidException('config must be a JSON object.');
    }
    scanConfigForForbiddenSecretKeys(input.config);

    // D-020 / AC3: Mock provider is forbidden in production (and cannot be set to production environment).
    if (provider === 'mock') {
      if (input.environment === 'production') {
        throw settingsMockForbiddenInProductionException();
      }
      if (resolveAppEnv() === 'production' && input.enabled) {
        throw settingsMockForbiddenInProductionException();
      }
    }

    if (provider === 'vnpay' && resolveAppEnv() === 'production') {
      const configRecord = input.config as Record<string, unknown>;
      for (const urlKey of ['paymentUrl', 'apiUrl'] as const) {
        const rawUrl = configRecord[urlKey];
        if (typeof rawUrl === 'string' && rawUrl.trim().length > 0) {
          let parsed: URL | null = null;
          try {
            parsed = new URL(rawUrl.trim());
          } catch {
            parsed = null;
          }
          const host = parsed?.hostname.toLowerCase() ?? '';
          if (
            !parsed ||
            parsed.protocol !== 'https:' ||
            host === 'localhost' ||
            host === '127.0.0.1' ||
            host === '::1' ||
            host.endsWith('.local') ||
            parsed.pathname.includes('/vnpay-sim')
          ) {
            throw settingsProviderInvalidException(
              `${urlKey} in production must use HTTPS and cannot target a simulator or local host.`,
            );
          }
        }
      }
    }

    let nextSecretCiphertext: Buffer | null | undefined;
    let nextSecretKeyId: string | null | undefined;
    let nextSecretLast4: string | null | undefined;

    if (input.secret !== undefined) {
      if (typeof input.secret !== 'string' || input.secret.trim().length < MIN_SECRET_LENGTH) {
        throw settingsSecretTooShortException(MIN_SECRET_LENGTH);
      }
      const trimmedSecret = input.secret.trim();
      const activeKeyId = this.keyRing.activeKeyId;
      const activeKey = this.keyRing.keys.get(activeKeyId);
      if (!activeKey) {
        throw new Error(`Active encryption key "${activeKeyId}" is unavailable.`);
      }
      const encrypted = encryptSecretAes256Gcm(trimmedSecret, activeKey, provider);
      nextSecretCiphertext = encrypted.payload;
      nextSecretKeyId = activeKeyId;
      nextSecretLast4 = extractSecretLast4(trimmedSecret);
    }

    const inserted = await this.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('settings_payment_provider'), hashtext(${provider}))`,
      );

      const current = await this.getLatestProviderRow(provider, tx);
      const nextVersion = (current?.version ?? 0) + 1;

      const resolvedCiphertext =
        nextSecretCiphertext !== undefined
          ? nextSecretCiphertext
          : (current?.secretCiphertext ?? null);
      const resolvedKeyId =
        nextSecretKeyId !== undefined ? nextSecretKeyId : (current?.secretKeyId ?? null);
      const resolvedLast4 =
        nextSecretLast4 !== undefined ? nextSecretLast4 : (current?.secretLast4 ?? null);

      const [row] = await tx
        .insert(settingsPaymentProviderVersions)
        .values({
          provider,
          version: nextVersion,
          enabled: input.enabled,
          displayOrder: input.displayOrder,
          environment: input.environment,
          config: input.config as Record<string, unknown>,
          secretCiphertext: resolvedCiphertext,
          secretKeyId: resolvedKeyId,
          secretLast4: resolvedLast4,
          createdBy: actor.actorUserId,
        })
        .returning();

      if (!row) {
        throw new Error(`Failed to insert payment provider version for "${provider}"`);
      }

      const auditPort = requireAdminAuditPort(
        this.adminAuditPort,
        this.logger,
        'payment_provider_update',
        `${provider}:v${nextVersion}`,
      );
      await auditPort.recordAudit(tx, {
        actorUserId: actor.actorUserId,
        action: 'payment_provider_update',
        targetType: 'payment_provider',
        targetId: `${provider}:v${nextVersion}`,
        reason: cleanReason,
        requestId: actor.requestId ?? getRequestId() ?? null,
      });

      return row;
    });

    this.logger.log(
      JSON.stringify({
        level: 'info',
        event: 'settings_payment_provider_updated',
        provider: inserted.provider,
        version: inserted.version,
        enabled: inserted.enabled,
        displayOrder: inserted.displayOrder,
        environment: inserted.environment,
        hasSecret: inserted.secretCiphertext !== null,
        secretLast4: inserted.secretLast4,
        secretKeyId: inserted.secretKeyId,
        actorUserId: actor.actorUserId,
      }),
    );

    return toPaymentProviderAdminDto(inserted);
  }

  /**
   * Re-encrypts current provider secrets with the active encryption key as new versions (audited).
   * Allows rotating keys cleanly and dropping older keys from SETTINGS_ENCRYPTION_KEYS afterwards.
   */
  async rotateEncryptionKeys(actor: {
    readonly actorUserId: string;
    readonly reason?: string;
    readonly requestId?: string | null;
    readonly force?: boolean;
  }): Promise<RotateEncryptionKeysResult> {
    this.reloadKeyRing();
    const activeKeyId = this.keyRing.activeKeyId;
    const activeKey = this.keyRing.keys.get(activeKeyId);
    if (!activeKey) {
      throw new Error(`Active encryption key "${activeKeyId}" is not configured.`);
    }

    const rotatedProviders: RotatedProviderKeyEntry[] = [];
    const reason = actor.reason?.trim() || `Rotate secrets to key ${activeKeyId}`;

    await this.db.transaction(async (tx) => {
      for (const provider of PAYMENT_PROVIDER_NAMES) {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext('settings_payment_provider'), hashtext(${provider}))`,
        );

        const current = await this.getLatestProviderRow(provider, tx);
        if (!current || current.secretCiphertext === null || !current.secretKeyId) {
          continue;
        }
        if (current.secretKeyId === activeKeyId && !actor.force) {
          continue;
        }

        const oldKey = this.keyRing.keys.get(current.secretKeyId);
        if (!oldKey) {
          throw new Error(
            `Cannot rotate "${provider}" v${current.version}: source key "${current.secretKeyId}" missing from SETTINGS_ENCRYPTION_KEYS.`,
          );
        }

        const plaintext = decryptSecretAes256Gcm(current.secretCiphertext, oldKey, provider);
        const reEncrypted = encryptSecretAes256Gcm(plaintext, activeKey, provider);
        const nextVersion = current.version + 1;

        const [inserted] = await tx
          .insert(settingsPaymentProviderVersions)
          .values({
            provider: current.provider,
            version: nextVersion,
            enabled: current.enabled,
            displayOrder: current.displayOrder,
            environment: current.environment,
            config: current.config,
            secretCiphertext: reEncrypted.payload,
            secretKeyId: activeKeyId,
            secretLast4: current.secretLast4 ?? extractSecretLast4(plaintext),
            createdBy: actor.actorUserId,
          })
          .returning();

        if (!inserted) {
          throw new Error(`Failed to insert rotated provider version for "${provider}"`);
        }

        const auditPort = requireAdminAuditPort(
          this.adminAuditPort,
          this.logger,
          'settings_key_rotate',
          `${provider}:v${nextVersion}`,
        );
        await auditPort.recordAudit(tx, {
          actorUserId: actor.actorUserId,
          action: 'settings_key_rotate',
          targetType: 'payment_provider',
          targetId: `${provider}:v${nextVersion}`,
          reason,
          requestId: actor.requestId ?? getRequestId() ?? null,
        });

        rotatedProviders.push({
          provider,
          previousVersion: current.version,
          newVersion: nextVersion,
          previousKeyId: current.secretKeyId,
          newKeyId: activeKeyId,
        });
      }
    });

    this.logger.log(
      JSON.stringify({
        level: 'info',
        event: 'settings_keys_rotated',
        activeKeyId,
        rotatedCount: rotatedProviders.length,
        actorUserId: actor.actorUserId,
      }),
    );

    return {
      activeKeyId,
      rotatedCount: rotatedProviders.length,
      providers: rotatedProviders,
    };
  }
}
