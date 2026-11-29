import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  customType,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';
import { id } from '../columns.ts';

export const settingsSchema = pgSchema('settings');

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
  toDriver(value: Buffer): Buffer {
    return value;
  },
  fromDriver(value: Buffer): Buffer {
    return Buffer.isBuffer(value) ? value : Buffer.from(value);
  },
});

export const PAYMENT_PROVIDER_NAMES = ['mock', 'vnpay'] as const;
export type PaymentProviderName = (typeof PAYMENT_PROVIDER_NAMES)[number];

export const PAYMENT_PROVIDER_ENVIRONMENTS = ['sandbox', 'production'] as const;
export type PaymentProviderEnvironment = (typeof PAYMENT_PROVIDER_ENVIRONMENTS)[number];

export const settingsCompanyProfileVersions = settingsSchema.table(
  'company_profile_versions',
  {
    id: id('id'),
    version: integer('version').notNull(),
    legalName: text('legal_name').notNull(),
    tradeName: text('trade_name').notNull(),
    taxCode: text('tax_code').notNull(),
    businessRegistrationNo: text('business_registration_no').notNull(),
    address: text('address').notNull(),
    phone: text('phone').notNull(),
    email: text('email').notNull(),
    website: text('website').notNull(),
    representativeName: text('representative_name').notNull(),
    travelLicenceNo: text('travel_licence_no'),
    ecommerceRegistrationNo: text('ecommerce_registration_no'),
    isPlaceholder: boolean('is_placeholder').notNull().default(false),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    unique('company_profile_versions_version_unique').on(table.version),
    check('company_profile_versions_version_positive', sql`version > 0`),
  ],
);

export const settingsPaymentProviderVersions = settingsSchema.table(
  'payment_provider_versions',
  {
    id: id('id'),
    provider: text('provider').notNull(),
    version: integer('version').notNull(),
    enabled: boolean('enabled').notNull().default(false),
    displayOrder: integer('display_order').notNull().default(100),
    environment: text('environment').notNull().default('sandbox'),
    config: jsonb('config')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    secretCiphertext: bytea('secret_ciphertext'),
    secretKeyId: text('secret_key_id'),
    secretLast4: text('secret_last4'),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    unique('payment_provider_versions_provider_version_unique').on(table.provider, table.version),
    check('payment_provider_versions_provider_check', sql`provider IN ('mock', 'vnpay')`),
    check('payment_provider_versions_version_positive', sql`version > 0`),
    check('payment_provider_versions_display_order_non_negative', sql`display_order >= 0`),
    check(
      'payment_provider_versions_environment_check',
      sql`environment IN ('sandbox', 'production')`,
    ),
    check(
      'payment_provider_versions_secret_tuple_check',
      sql`(secret_ciphertext IS NULL AND secret_key_id IS NULL AND secret_last4 IS NULL) OR (secret_ciphertext IS NOT NULL AND secret_key_id IS NOT NULL AND secret_last4 IS NOT NULL AND octet_length(secret_ciphertext) >= 28)`,
    ),
  ],
);

export type SettingsCompanyProfileVersionRow = typeof settingsCompanyProfileVersions.$inferSelect;
export type NewSettingsCompanyProfileVersionRow =
  typeof settingsCompanyProfileVersions.$inferInsert;
export type SettingsPaymentProviderVersionRow = typeof settingsPaymentProviderVersions.$inferSelect;
export type NewSettingsPaymentProviderVersionRow =
  typeof settingsPaymentProviderVersions.$inferInsert;
