-- S7: audit records are never updated and never deleted.
--
-- The rule is enforced by the database, not by the absence of a repository
-- method: a later feature (user management, an audit screen, a maintenance
-- script) cannot rewrite the trail by accident or on purpose.
CREATE OR REPLACE FUNCTION "identity_audit_log_append_only"() RETURNS trigger AS $$
BEGIN
	RAISE EXCEPTION 'identity_audit_log is append-only: % is not allowed', TG_OP;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "identity_audit_log_no_update" BEFORE UPDATE ON "identity_audit_log" FOR EACH ROW EXECUTE FUNCTION "identity_audit_log_append_only"();
--> statement-breakpoint
CREATE TRIGGER "identity_audit_log_no_delete" BEFORE DELETE ON "identity_audit_log" FOR EACH ROW EXECUTE FUNCTION "identity_audit_log_append_only"();
