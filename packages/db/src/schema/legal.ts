import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgSchema,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';
import { id } from '../columns.ts';

export const legalSchema = pgSchema('legal');

export const LEGAL_DOC_TYPES_DB = [
  'terms',
  'privacy',
  'cancellation_refund',
  'payment',
  'complaints',
  'operating_rules',
] as const;

export const legalDocuments = legalSchema.table(
  'documents',
  {
    id: id('id'),
    docType: text('doc_type').notNull(),
    version: integer('version').notNull(),
    locale: text('locale').notNull(),
    title: text('title').notNull(),
    bodyMarkdown: text('body_markdown').notNull(),
    status: text('status').notNull().default('draft'),
    effectiveFrom: timestamp('effective_from', { withTimezone: true, mode: 'date' }),
    isLawyerReviewed: boolean('is_lawyer_reviewed').notNull().default(false),
    lawyerReviewedBy: text('lawyer_reviewed_by'),
    lawyerReviewedAt: timestamp('lawyer_reviewed_at', { withTimezone: true, mode: 'date' }),
    publishedBy: text('published_by'),
    publishedAt: timestamp('published_at', { withTimezone: true, mode: 'date' }),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    unique('legal_documents_doc_locale_version_unique').on(
      table.docType,
      table.locale,
      table.version,
    ),
    index('legal_documents_doc_locale_status_effective_idx').on(
      table.docType,
      table.locale,
      table.status,
      table.effectiveFrom,
    ),
    check(
      'legal_documents_doc_type_check',
      sql`doc_type IN ('terms', 'privacy', 'cancellation_refund', 'payment', 'complaints', 'operating_rules')`,
    ),
    check('legal_documents_version_positive', sql`version > 0`),
    check('legal_documents_locale_check', sql`locale IN ('vi', 'en')`),
    check('legal_documents_status_check', sql`status IN ('draft', 'published')`),
    check(
      'legal_documents_effective_from_status_check',
      sql`(status = 'draft' AND effective_from IS NULL) OR (status = 'published' AND effective_from IS NOT NULL)`,
    ),
  ],
);

export const legalConsents = legalSchema.table(
  'consents',
  {
    id: id('id'),
    subjectType: text('subject_type').notNull(),
    subjectId: text('subject_id').notNull(),
    docType: text('doc_type').notNull(),
    docVersion: integer('doc_version').notNull(),
    locale: text('locale').notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true, mode: 'date' })
      .defaultNow()
      .notNull(),
    ipHash: text('ip_hash'),
    userAgentHash: text('user_agent_hash'),
  },
  (table) => [
    index('legal_consents_subject_idx').on(table.subjectType, table.subjectId, table.acceptedAt),
    check('legal_consents_subject_type_check', sql`subject_type IN ('user', 'booking')`),
    check(
      'legal_consents_doc_type_check',
      sql`doc_type IN ('terms', 'privacy', 'cancellation_refund', 'payment', 'complaints', 'operating_rules', 'tour_cancellation_policy')`,
    ),
    check('legal_consents_doc_version_positive', sql`doc_version > 0`),
    check('legal_consents_locale_check', sql`locale IN ('vi', 'en')`),
    check(
      'legal_consents_ip_hash_sha256_check',
      sql`ip_hash IS NULL OR ip_hash ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'legal_consents_ua_hash_sha256_check',
      sql`user_agent_hash IS NULL OR user_agent_hash ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export type LegalDocumentRow = typeof legalDocuments.$inferSelect;
export type NewLegalDocumentRow = typeof legalDocuments.$inferInsert;
export type LegalConsentRow = typeof legalConsents.$inferSelect;
export type NewLegalConsentRow = typeof legalConsents.$inferInsert;
