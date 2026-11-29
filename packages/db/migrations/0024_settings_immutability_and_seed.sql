CREATE OR REPLACE FUNCTION "settings"."trg_fn_append_only"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	RAISE EXCEPTION 'Table %.% is insert-only: % is forbidden', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
		USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "trg_company_profile_versions_append_only"
BEFORE UPDATE OR DELETE ON "settings"."company_profile_versions"
FOR EACH ROW
EXECUTE FUNCTION "settings"."trg_fn_append_only"();
--> statement-breakpoint
CREATE TRIGGER "trg_company_profile_versions_no_truncate"
BEFORE TRUNCATE ON "settings"."company_profile_versions"
FOR EACH STATEMENT
EXECUTE FUNCTION "settings"."trg_fn_append_only"();
--> statement-breakpoint
CREATE TRIGGER "trg_payment_provider_versions_append_only"
BEFORE UPDATE OR DELETE ON "settings"."payment_provider_versions"
FOR EACH ROW
EXECUTE FUNCTION "settings"."trg_fn_append_only"();
--> statement-breakpoint
CREATE TRIGGER "trg_payment_provider_versions_no_truncate"
BEFORE TRUNCATE ON "settings"."payment_provider_versions"
FOR EACH STATEMENT
EXECUTE FUNCTION "settings"."trg_fn_append_only"();
--> statement-breakpoint
INSERT INTO "settings"."company_profile_versions" (
	"id",
	"version",
	"legal_name",
	"trade_name",
	"tax_code",
	"business_registration_no",
	"address",
	"phone",
	"email",
	"website",
	"representative_name",
	"travel_licence_no",
	"ecommerce_registration_no",
	"is_placeholder",
	"created_by"
) VALUES (
	gen_random_uuid(),
	1,
	'Công ty TNHH Du lịch Đảo Ngọc (Demo)',
	'Dao Ngoc Travel (Demo)',
	'0000000000',
	'0000000000',
	'Phú Quốc, Kiên Giang (Demo)',
	'+84 297 000 0000',
	'contact@daongoc.demo.invalid',
	'https://daongoc.demo.invalid',
	'Nguyễn Văn A (Demo)',
	NULL,
	NULL,
	true,
	'system:migration'
)
ON CONFLICT ("version") DO NOTHING;
--> statement-breakpoint
INSERT INTO "settings"."payment_provider_versions" (
	"id",
	"provider",
	"version",
	"enabled",
	"display_order",
	"environment",
	"config",
	"secret_ciphertext",
	"secret_key_id",
	"secret_last4",
	"created_by"
) VALUES
(
	gen_random_uuid(),
	'mock',
	1,
	true,
	10,
	'sandbox',
	'{"label":"Mock PSP (Demo)"}'::jsonb,
	NULL,
	NULL,
	NULL,
	'system:migration'
),
(
	gen_random_uuid(),
	'vnpay',
	1,
	false,
	20,
	'sandbox',
	'{"label":"VNPay"}'::jsonb,
	NULL,
	NULL,
	NULL,
	'system:migration'
)
ON CONFLICT ("provider", "version") DO NOTHING;
