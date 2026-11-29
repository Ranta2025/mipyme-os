CREATE TABLE "business" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"install_key" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "business_single_install_check" CHECK ("install_key" = 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "business_single_install_unique" ON "business" ("install_key");
--> statement-breakpoint
CREATE TABLE "identity_user" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"full_name" text NOT NULL,
	"username" text NOT NULL,
	"password_hash" text NOT NULL,
	"role" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_user_role_check" CHECK ("role" in ('owner', 'admin', 'cashier', 'warehouse'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "identity_user_username_lower_unique" ON "identity_user" (lower("username"));
--> statement-breakpoint
CREATE INDEX "identity_user_business_idx" ON "identity_user" ("business_id");
--> statement-breakpoint
CREATE TABLE "identity_session" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "identity_session_token_hash_unique" ON "identity_session" ("token_hash");
--> statement-breakpoint
CREATE INDEX "identity_session_user_idx" ON "identity_session" ("user_id");
--> statement-breakpoint
CREATE TABLE "identity_audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid,
	"event" text NOT NULL,
	"actor_user_id" uuid,
	"username" text,
	"address" text,
	"occurred_at" timestamp with time zone NOT NULL,
	CONSTRAINT "identity_audit_log_event_check" CHECK ("event" in ('setup', 'login_succeeded', 'login_failed', 'logout'))
);
--> statement-breakpoint
CREATE INDEX "identity_audit_log_event_idx" ON "identity_audit_log" ("event", "occurred_at");
--> statement-breakpoint
CREATE INDEX "identity_audit_log_username_idx" ON "identity_audit_log" ("username");
--> statement-breakpoint
CREATE INDEX "identity_audit_log_address_idx" ON "identity_audit_log" ("address");
--> statement-breakpoint
ALTER TABLE "identity_user" ADD CONSTRAINT "identity_user_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_session" ADD CONSTRAINT "identity_session_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_session" ADD CONSTRAINT "identity_session_user_id_identity_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "identity_user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_audit_log" ADD CONSTRAINT "identity_audit_log_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_audit_log" ADD CONSTRAINT "identity_audit_log_actor_user_id_identity_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "identity_user"("id") ON DELETE restrict ON UPDATE no action;
