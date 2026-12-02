CREATE TABLE "branch" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"name" text NOT NULL,
	"address" text,
	"phone" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"is_main" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "branch_main_active_check" CHECK (not "branch"."is_main" or "branch"."is_active"),
	CONSTRAINT "branch_name_length_check" CHECK (char_length("branch"."name") between 1 and 80),
	CONSTRAINT "branch_address_length_check" CHECK ("branch"."address" is null or char_length("branch"."address") <= 200),
	CONSTRAINT "branch_phone_length_check" CHECK ("branch"."phone" is null or char_length("branch"."phone") <= 30),
	CONSTRAINT "branch_phone_format_check" CHECK ("branch"."phone" is null or "branch"."phone" ~ '^[0-9 +()-]+$')
);
--> statement-breakpoint
ALTER TABLE "identity_audit_log" DROP CONSTRAINT "identity_audit_log_event_check";--> statement-breakpoint
ALTER TABLE "identity_audit_log" ADD COLUMN "target_branch_id" uuid;--> statement-breakpoint
ALTER TABLE "branch" ADD CONSTRAINT "branch_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "branch_business_name_lower_unique" ON "branch" USING btree ("business_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "branch_single_main_unique" ON "branch" USING btree ("business_id") WHERE "branch"."is_main";--> statement-breakpoint
CREATE INDEX "branch_business_idx" ON "branch" USING btree ("business_id");--> statement-breakpoint
ALTER TABLE "identity_audit_log" ADD CONSTRAINT "identity_audit_log_target_branch_id_branch_id_fk" FOREIGN KEY ("target_branch_id") REFERENCES "branch"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "identity_audit_log_target_branch_idx" ON "identity_audit_log" USING btree ("target_branch_id");--> statement-breakpoint
CREATE INDEX "identity_audit_log_business_occurred_idx" ON "identity_audit_log" USING btree ("business_id","occurred_at","id");--> statement-breakpoint
ALTER TABLE "identity_audit_log" ADD CONSTRAINT "identity_audit_log_target_branch_check" CHECK (("identity_audit_log"."target_branch_id" is not null) = ("identity_audit_log"."event" in ('branch_created', 'branch_updated', 'branch_deactivated', 'branch_reactivated')));--> statement-breakpoint
ALTER TABLE "identity_audit_log" ADD CONSTRAINT "identity_audit_log_event_check" CHECK ("identity_audit_log"."event" in ('setup', 'login_succeeded', 'login_failed', 'logout', 'user_created', 'user_name_changed', 'user_role_changed', 'user_deactivated', 'user_reactivated', 'user_password_reset', 'own_password_changed', 'password_change_failed', 'attempt_throttled', 'branch_created', 'branch_updated', 'branch_deactivated', 'branch_reactivated'));--> statement-breakpoint
-- S36: an install that already has a business gets its main branch from this
-- migration, once and without touching any other data. The branch is named
-- "Principal" and can be renamed afterwards.
--
-- It is a data migration on purpose: `drizzle-kit generate` only writes the
-- schema, and a setup that only ran on a fresh install would leave every
-- existing volume without a main branch. The `where not exists` is what makes
-- the statement safe to run again: a business that already has a main branch
-- inserts nothing, so the migration applies over data, a second `migrate` over
-- the same volume leaves exactly one "Principal", and running the statement by
-- hand once more still leaves one row. The partial unique index
-- `branch_single_main_unique` is a second guard: a second main branch cannot be
-- inserted even if this statement were wrong.
INSERT INTO "branch" ("business_id", "name", "is_main", "is_active")
SELECT "business"."id", 'Principal', true, true
  FROM "business"
 WHERE NOT EXISTS (
   SELECT 1
     FROM "branch"
    WHERE "branch"."business_id" = "business"."id"
      AND "branch"."is_main"
 );
