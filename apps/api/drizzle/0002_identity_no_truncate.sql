-- S7: the audit trail is append-only, and TRUNCATE would bypass that rule.
--
-- The triggers of 0001 reject UPDATE and DELETE row by row; TRUNCATE never
-- touches a row, so it empties the table without firing them. It is also the
-- dangerous half of `... CASCADE`, which reaches tables nobody named: truncating
-- `business` empties `identity_user`, `identity_session` and
-- `identity_audit_log` in the same statement.
--
-- The rule is enforced with a statement-level BEFORE TRUNCATE trigger on every
-- identity table. PostgreSQL fires these *before* the truncation starts and a
-- raised exception aborts the whole command, cascade included, so nothing is
-- emptied and the rows stay readable. CASCADE needs no extra work: it is a
-- truncation of each referencing table, and every one of them carries the
-- trigger.
--
-- Discarded: an event trigger on `ddl_command_start`. PostgreSQL does not fire
-- event triggers for TRUNCATE at all (verified on PostgreSQL 18: a
-- `ddl_command_start` trigger logs `CREATE TABLE` and stays silent for
-- `TRUNCATE`), so it would look like a guard and block nothing. Also discarded:
-- `ddl_command_end` (it fires after the truncation and only the rollback keeps
-- the rows) and checking `current_query()` there for table names (a SQL parser we
-- would get wrong). No database roles are involved: the migration role owns
-- these tables, which is all a trigger needs, so nothing here depends on the
-- superuser that the Compose service happens to run as.
CREATE OR REPLACE FUNCTION "identity_no_truncate"() RETURNS trigger AS $$
BEGIN
	RAISE EXCEPTION 'TRUNCATE is not allowed: %.% is append-only (S7)', TG_TABLE_SCHEMA, TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "business_no_truncate" BEFORE TRUNCATE ON "business" FOR EACH STATEMENT EXECUTE FUNCTION "identity_no_truncate"();
--> statement-breakpoint
CREATE TRIGGER "identity_user_no_truncate" BEFORE TRUNCATE ON "identity_user" FOR EACH STATEMENT EXECUTE FUNCTION "identity_no_truncate"();
--> statement-breakpoint
CREATE TRIGGER "identity_session_no_truncate" BEFORE TRUNCATE ON "identity_session" FOR EACH STATEMENT EXECUTE FUNCTION "identity_no_truncate"();
--> statement-breakpoint
CREATE TRIGGER "identity_audit_log_no_truncate" BEFORE TRUNCATE ON "identity_audit_log" FOR EACH STATEMENT EXECUTE FUNCTION "identity_no_truncate"();
