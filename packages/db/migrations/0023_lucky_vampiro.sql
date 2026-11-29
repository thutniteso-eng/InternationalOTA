CREATE SCHEMA "settings";
--> statement-breakpoint
CREATE TABLE "settings"."company_profile_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"version" integer NOT NULL,
	"legal_name" text NOT NULL,
	"trade_name" text NOT NULL,
	"tax_code" text NOT NULL,
	"business_registration_no" text NOT NULL,
	"address" text NOT NULL,
	"phone" text NOT NULL,
	"email" text NOT NULL,
	"website" text NOT NULL,
	"representative_name" text NOT NULL,
	"travel_licence_no" text,
	"ecommerce_registration_no" text,
	"is_placeholder" boolean DEFAULT false NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "company_profile_versions_version_unique" UNIQUE("version"),
	CONSTRAINT "company_profile_versions_version_positive" CHECK (version > 0)
);
--> statement-breakpoint
CREATE TABLE "settings"."payment_provider_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"version" integer NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"display_order" integer DEFAULT 100 NOT NULL,
	"environment" text DEFAULT 'sandbox' NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secret_ciphertext" "bytea",
	"secret_key_id" text,
	"secret_last4" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_provider_versions_provider_version_unique" UNIQUE("provider","version"),
	CONSTRAINT "payment_provider_versions_provider_check" CHECK (provider IN ('mock', 'vnpay')),
	CONSTRAINT "payment_provider_versions_version_positive" CHECK (version > 0),
	CONSTRAINT "payment_provider_versions_display_order_non_negative" CHECK (display_order >= 0),
	CONSTRAINT "payment_provider_versions_environment_check" CHECK (environment IN ('sandbox', 'production')),
	CONSTRAINT "payment_provider_versions_secret_tuple_check" CHECK ((secret_ciphertext IS NULL AND secret_key_id IS NULL AND secret_last4 IS NULL) OR (secret_ciphertext IS NOT NULL AND secret_key_id IS NOT NULL AND secret_last4 IS NOT NULL AND octet_length(secret_ciphertext) >= 28))
);
