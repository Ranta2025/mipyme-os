ALTER TABLE "identity_audit_log" DROP CONSTRAINT "identity_audit_log_event_check";--> statement-breakpoint
ALTER TABLE "identity_audit_log" ADD COLUMN "target_user_id" uuid;--> statement-breakpoint
ALTER TABLE "identity_audit_log" ADD COLUMN "old_role" text;--> statement-breakpoint
ALTER TABLE "identity_audit_log" ADD COLUMN "new_role" text;--> statement-breakpoint
ALTER TABLE "identity_audit_log" ADD CONSTRAINT "identity_audit_log_target_user_id_identity_user_id_fk" FOREIGN KEY ("target_user_id") REFERENCES "identity_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "identity_audit_log_target_user_idx" ON "identity_audit_log" USING btree ("target_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "identity_user_single_owner_unique" ON "identity_user" USING btree ("business_id") WHERE "identity_user"."role" = 'owner';--> statement-breakpoint
ALTER TABLE "identity_audit_log" ADD CONSTRAINT "identity_audit_log_role_change_check" CHECK (("identity_audit_log"."old_role" is null) = ("identity_audit_log"."new_role" is null));--> statement-breakpoint
ALTER TABLE "identity_audit_log" ADD CONSTRAINT "identity_audit_log_role_values_check" CHECK (("identity_audit_log"."old_role" is null or "identity_audit_log"."old_role" in ('owner', 'admin', 'cashier', 'warehouse')) and ("identity_audit_log"."new_role" is null or "identity_audit_log"."new_role" in ('owner', 'admin', 'cashier', 'warehouse')));--> statement-breakpoint
ALTER TABLE "identity_audit_log" ADD CONSTRAINT "identity_audit_log_event_check" CHECK ("identity_audit_log"."event" in ('setup', 'login_succeeded', 'login_failed', 'logout', 'user_created', 'user_name_changed', 'user_role_changed', 'user_deactivated', 'user_reactivated', 'user_password_reset', 'own_password_changed', 'password_change_failed'));--> statement-breakpoint
ALTER TABLE "identity_user" ADD CONSTRAINT "identity_user_owner_active_check" CHECK ("identity_user"."role" <> 'owner' or "identity_user"."is_active");