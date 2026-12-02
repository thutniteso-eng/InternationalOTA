CREATE TABLE "payments"."vnpay_refund_requests" (
	"refund_id" uuid PRIMARY KEY NOT NULL,
	"vnp_request_id" text NOT NULL,
	"vnp_txn_ref" text NOT NULL,
	"request_payload" jsonb NOT NULL,
	"response_payload" jsonb,
	"provider_refund_ref" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vnpay_refund_requests_request_id_unique" UNIQUE("vnp_request_id"),
	CONSTRAINT "vnpay_refund_requests_status_check" CHECK (status IN ('pending', 'succeeded', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "payments"."vnpay_sim_refunds" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vnp_request_id" text NOT NULL,
	"vnp_txn_ref" text NOT NULL,
	"vnp_transaction_type" text NOT NULL,
	"vnp_amount" bigint NOT NULL,
	"vnp_transaction_no" text NOT NULL,
	"vnp_create_by" text NOT NULL,
	"vnp_create_date" text NOT NULL,
	"vnp_response_id" text NOT NULL,
	"vnp_response_code" text NOT NULL,
	"vnp_transaction_status" text NOT NULL,
	"vnp_pay_date" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vnpay_sim_refunds_request_id_unique" UNIQUE("vnp_request_id"),
	CONSTRAINT "vnpay_sim_refunds_amount_positive" CHECK (vnp_amount > 0)
);
--> statement-breakpoint
CREATE TABLE "payments"."vnpay_sim_transactions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vnp_txn_ref" text NOT NULL,
	"vnp_tmn_code" text NOT NULL,
	"vnp_amount" bigint NOT NULL,
	"vnp_curr_code" text DEFAULT 'VND' NOT NULL,
	"vnp_order_info" text NOT NULL,
	"vnp_order_type" text NOT NULL,
	"vnp_locale" text NOT NULL,
	"vnp_return_url" text NOT NULL,
	"vnp_ip_addr" text NOT NULL,
	"vnp_create_date" text NOT NULL,
	"vnp_expire_date" text NOT NULL,
	"bank_code" text DEFAULT 'NCB' NOT NULL,
	"vnp_transaction_no" text,
	"vnp_pay_date" text,
	"vnp_response_code" text,
	"vnp_transaction_status" text,
	"ipn_attempts" integer DEFAULT 0 NOT NULL,
	"last_ipn_rsp_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vnpay_sim_transactions_txn_ref_unique" UNIQUE("vnp_txn_ref"),
	CONSTRAINT "vnpay_sim_transactions_amount_positive" CHECK (vnp_amount > 0),
	CONSTRAINT "vnpay_sim_transactions_ipn_attempts_non_negative" CHECK (ipn_attempts >= 0)
);
--> statement-breakpoint
CREATE TABLE "payments"."vnpay_transactions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"attempt_id" uuid NOT NULL,
	"vnp_txn_ref" text NOT NULL,
	"booking_reference" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"vnp_create_date" text NOT NULL,
	"vnp_expire_date" text NOT NULL,
	"vnp_order_info" text NOT NULL,
	"last_transaction_no" text,
	"last_pay_date" text,
	"last_response_code" text,
	"last_transaction_status" text,
	"last_querydr_at" timestamp with time zone,
	"last_querydr_payload" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vnpay_transactions_attempt_unique" UNIQUE("attempt_id"),
	CONSTRAINT "vnpay_transactions_txn_ref_unique" UNIQUE("vnp_txn_ref"),
	CONSTRAINT "vnpay_transactions_amount_positive" CHECK (amount_minor > 0),
	CONSTRAINT "vnpay_transactions_currency_vnd" CHECK (TRIM(currency) = 'VND')
);
--> statement-breakpoint
ALTER TABLE "payments"."vnpay_transactions" ADD CONSTRAINT "vnpay_transactions_currency_currencies_code_fk" FOREIGN KEY ("currency") REFERENCES "reference"."currencies"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "vnpay_refund_requests_txn_ref_idx" ON "payments"."vnpay_refund_requests" USING btree ("vnp_txn_ref");--> statement-breakpoint
CREATE INDEX "vnpay_sim_refunds_txn_ref_idx" ON "payments"."vnpay_sim_refunds" USING btree ("vnp_txn_ref");