import type { PaymentProviderEnvironment, PaymentProviderName } from '@internationalota/db';

export type { PaymentProviderEnvironment, PaymentProviderName };

export interface CompanyProfileDto {
  readonly version: number;
  readonly legalName: string;
  readonly tradeName: string;
  readonly taxCode: string;
  readonly businessRegistrationNo: string;
  readonly address: string;
  readonly phone: string;
  readonly email: string;
  readonly website: string;
  readonly representativeName: string;
  readonly travelLicenceNo: string | null;
  readonly ecommerceRegistrationNo: string | null;
  readonly isPlaceholder: boolean;
  readonly createdBy: string;
  readonly createdAt: string;
}

export interface PublicCompanyDto {
  readonly legalName: string;
  readonly tradeName: string;
  readonly taxCode: string;
  readonly businessRegistrationNo: string;
  readonly address: string;
  readonly phone: string;
  readonly email: string;
  readonly website: string;
  readonly representativeName: string;
  readonly travelLicenceNo: string | null;
  readonly ecommerceRegistrationNo: string | null;
  readonly isPlaceholder: boolean;
}

export interface UpdateCompanyProfileInput {
  readonly legalName: string;
  readonly tradeName: string;
  readonly taxCode: string;
  readonly businessRegistrationNo: string;
  readonly address: string;
  readonly phone: string;
  readonly email: string;
  readonly website: string;
  readonly representativeName: string;
  readonly travelLicenceNo?: string | null;
  readonly ecommerceRegistrationNo?: string | null;
  readonly isPlaceholder?: boolean;
  readonly reason?: string;
}

export interface CompanyProfileFieldDiffDto {
  readonly field: string;
  readonly previous: string | boolean | null;
  readonly current: string | boolean | null;
}

export interface CompanyProfileHistoryEntryDto {
  readonly version: number;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly isPlaceholder: boolean;
  readonly changes: readonly CompanyProfileFieldDiffDto[];
}

export interface AdminCompanyProfileResponseDto {
  readonly profile: CompanyProfileDto;
  readonly history: readonly CompanyProfileHistoryEntryDto[];
}

export interface PaymentProviderAdminDto {
  readonly provider: PaymentProviderName;
  readonly version: number;
  readonly enabled: boolean;
  readonly displayOrder: number;
  readonly environment: PaymentProviderEnvironment;
  readonly config: Readonly<Record<string, unknown>>;
  readonly hasSecret: boolean;
  readonly secretLast4: string | null;
  readonly secretKeyId: string | null;
  readonly createdBy: string;
  readonly createdAt: string;
}

export interface AdminPaymentProviderListResponseDto {
  readonly items: readonly PaymentProviderAdminDto[];
  readonly activeKeyId: string;
}

export interface UpdatePaymentProviderInput {
  readonly enabled: boolean;
  readonly displayOrder: number;
  readonly environment: PaymentProviderEnvironment;
  readonly config: Readonly<Record<string, unknown>>;
  readonly secret?: string;
  readonly reason: string;
}

export interface PublicEnabledPaymentProviderDto {
  readonly provider: PaymentProviderName;
  readonly displayOrder: number;
  readonly environment: PaymentProviderEnvironment;
  readonly config: Readonly<Record<string, unknown>>;
}

export interface PublicPaymentProviderListResponseDto {
  readonly items: readonly PublicEnabledPaymentProviderDto[];
}

export interface ProviderConfigSnapshotDto {
  readonly provider: PaymentProviderName;
  readonly configVersion: number;
  readonly environment: PaymentProviderEnvironment;
  readonly config: Readonly<Record<string, unknown>>;
  readonly hasSecret: boolean;
  readonly secretLast4: string | null;
}

export interface ProviderCredentialsResult {
  readonly provider: PaymentProviderName;
  readonly configVersion: number;
  readonly environment: PaymentProviderEnvironment;
  readonly config: Readonly<Record<string, unknown>>;
  readonly secret: string | null;
}

export interface RotatedProviderKeyEntry {
  readonly provider: PaymentProviderName;
  readonly previousVersion: number;
  readonly newVersion: number;
  readonly previousKeyId: string;
  readonly newKeyId: string;
}

export interface RotateEncryptionKeysResult {
  readonly activeKeyId: string;
  readonly rotatedCount: number;
  readonly providers: readonly RotatedProviderKeyEntry[];
}
