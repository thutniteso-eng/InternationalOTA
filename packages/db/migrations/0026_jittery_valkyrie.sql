CREATE SCHEMA "legal";
--> statement-breakpoint
CREATE TABLE "legal"."consents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"doc_type" text NOT NULL,
	"doc_version" integer NOT NULL,
	"locale" text NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_hash" text,
	"user_agent_hash" text,
	CONSTRAINT "legal_consents_subject_type_check" CHECK (subject_type IN ('user', 'booking')),
	CONSTRAINT "legal_consents_doc_type_check" CHECK (doc_type IN ('terms', 'privacy', 'cancellation_refund', 'payment', 'complaints', 'operating_rules', 'tour_cancellation_policy')),
	CONSTRAINT "legal_consents_doc_version_positive" CHECK (doc_version > 0),
	CONSTRAINT "legal_consents_locale_check" CHECK (locale IN ('vi', 'en')),
	CONSTRAINT "legal_consents_ip_hash_sha256_check" CHECK (ip_hash IS NULL OR ip_hash ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "legal_consents_ua_hash_sha256_check" CHECK (user_agent_hash IS NULL OR user_agent_hash ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "legal"."documents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"doc_type" text NOT NULL,
	"version" integer NOT NULL,
	"locale" text NOT NULL,
	"title" text NOT NULL,
	"body_markdown" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"effective_from" timestamp with time zone,
	"is_lawyer_reviewed" boolean DEFAULT false NOT NULL,
	"lawyer_reviewed_by" text,
	"lawyer_reviewed_at" timestamp with time zone,
	"published_by" text,
	"published_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "legal_documents_doc_locale_version_unique" UNIQUE("doc_type","locale","version"),
	CONSTRAINT "legal_documents_doc_type_check" CHECK (doc_type IN ('terms', 'privacy', 'cancellation_refund', 'payment', 'complaints', 'operating_rules')),
	CONSTRAINT "legal_documents_version_positive" CHECK (version > 0),
	CONSTRAINT "legal_documents_locale_check" CHECK (locale IN ('vi', 'en')),
	CONSTRAINT "legal_documents_status_check" CHECK (status IN ('draft', 'published')),
	CONSTRAINT "legal_documents_effective_from_status_check" CHECK ((status = 'draft' AND effective_from IS NULL) OR (status = 'published' AND effective_from IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX "legal_consents_subject_idx" ON "legal"."consents" USING btree ("subject_type","subject_id","accepted_at");--> statement-breakpoint
CREATE INDEX "legal_documents_doc_locale_status_effective_idx" ON "legal"."documents" USING btree ("doc_type","locale","status","effective_from");