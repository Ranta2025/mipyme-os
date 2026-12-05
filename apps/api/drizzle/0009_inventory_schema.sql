CREATE TABLE "inventory_audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"event" text NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"old_values" jsonb,
	"new_values" jsonb,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_audit_log_event_check" CHECK ("inventory_audit_log"."event" in ('warehouse_created', 'warehouse_renamed', 'warehouse_default_changed', 'warehouse_deactivated', 'warehouse_reactivated', 'negative_stock_enabled', 'negative_stock_disabled')),
	CONSTRAINT "inventory_audit_log_target_kind_check" CHECK ("inventory_audit_log"."target_kind" in ('warehouse', 'inventory_settings')),
	CONSTRAINT "inventory_audit_log_values_check" CHECK ("inventory_audit_log"."old_values" is not null or "inventory_audit_log"."new_values" is not null)
);
--> statement-breakpoint
CREATE TABLE "inventory_document" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"type" text NOT NULL,
	"number" integer NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"reason" text,
	"actor_user_id" uuid NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'posted' NOT NULL,
	"reverses_document_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_document_type_check" CHECK ("inventory_document"."type" in ('receipt', 'adjustment_in', 'adjustment_out', 'issue', 'reversal')),
	CONSTRAINT "inventory_document_status_check" CHECK ("inventory_document"."status" in ('posted')),
	CONSTRAINT "inventory_document_number_positive_check" CHECK ("inventory_document"."number" > 0),
	CONSTRAINT "inventory_document_reason_length_check" CHECK ("inventory_document"."reason" is null or char_length("inventory_document"."reason") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "inventory_document_counter" (
	"business_id" uuid NOT NULL,
	"type" text NOT NULL,
	"last_number" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "inventory_document_counter_pk" PRIMARY KEY("business_id","type"),
	CONSTRAINT "inventory_document_counter_type_check" CHECK ("inventory_document_counter"."type" in ('receipt', 'adjustment_in', 'adjustment_out', 'issue', 'reversal')),
	CONSTRAINT "inventory_document_counter_last_number_check" CHECK ("inventory_document_counter"."last_number" >= 0)
);
--> statement-breakpoint
CREATE TABLE "inventory_document_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"line_number" integer NOT NULL,
	"product_id" uuid NOT NULL,
	"variant_id" uuid,
	"quantity" numeric(18, 4) NOT NULL,
	"unit_cost" numeric(24, 8),
	"currency" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_document_line_number_positive_check" CHECK ("inventory_document_line"."line_number" > 0),
	CONSTRAINT "inventory_document_line_quantity_positive_check" CHECK ("inventory_document_line"."quantity" > 0),
	CONSTRAINT "inventory_document_line_unit_cost_check" CHECK ("inventory_document_line"."unit_cost" is null or "inventory_document_line"."unit_cost" >= 0),
	CONSTRAINT "inventory_document_line_currency_check" CHECK ("inventory_document_line"."currency" is null or "inventory_document_line"."currency" in ('CUP', 'MLC', 'USD', 'EUR', 'CAD', 'MXN', 'RUB', 'CNY', 'GBP')),
	CONSTRAINT "inventory_document_line_cost_pair_check" CHECK (("inventory_document_line"."unit_cost" is null) = ("inventory_document_line"."currency" is null))
);
--> statement-breakpoint
CREATE TABLE "inventory_kardex" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"variant_id" uuid,
	"document_id" uuid NOT NULL,
	"line_number" integer NOT NULL,
	"layer_id" uuid,
	"uncovered" boolean DEFAULT false NOT NULL,
	"quantity" numeric(18, 4) NOT NULL,
	"unit_cost" numeric(24, 8) NOT NULL,
	"currency" text NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_kardex_line_number_positive_check" CHECK ("inventory_kardex"."line_number" > 0),
	CONSTRAINT "inventory_kardex_quantity_check" CHECK ("inventory_kardex"."quantity" <> 0),
	CONSTRAINT "inventory_kardex_uncovered_check" CHECK (("inventory_kardex"."uncovered" and "inventory_kardex"."layer_id" is null) or (not "inventory_kardex"."uncovered" and "inventory_kardex"."layer_id" is not null)),
	CONSTRAINT "inventory_kardex_currency_check" CHECK ("inventory_kardex"."currency" in ('CUP', 'MLC', 'USD', 'EUR', 'CAD', 'MXN', 'RUB', 'CNY', 'GBP')),
	CONSTRAINT "inventory_kardex_unit_cost_check" CHECK ("inventory_kardex"."unit_cost" >= 0)
);
--> statement-breakpoint
CREATE TABLE "inventory_layer" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"variant_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"document_id" uuid NOT NULL,
	"quantity_received" numeric(18, 4) NOT NULL,
	"quantity_remaining" numeric(18, 4) NOT NULL,
	"unit_cost" numeric(24, 8) NOT NULL,
	"currency" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_layer_quantity_received_positive_check" CHECK ("inventory_layer"."quantity_received" > 0),
	CONSTRAINT "inventory_layer_quantity_remaining_check" CHECK ("inventory_layer"."quantity_remaining" >= 0 and "inventory_layer"."quantity_remaining" <= "inventory_layer"."quantity_received"),
	CONSTRAINT "inventory_layer_unit_cost_check" CHECK ("inventory_layer"."unit_cost" >= 0),
	CONSTRAINT "inventory_layer_currency_check" CHECK ("inventory_layer"."currency" in ('CUP', 'MLC', 'USD', 'EUR', 'CAD', 'MXN', 'RUB', 'CNY', 'GBP'))
);
--> statement-breakpoint
CREATE TABLE "inventory_settings" (
	"business_id" uuid PRIMARY KEY NOT NULL,
	"allow_negative_stock" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory_stock_balance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"variant_id" uuid,
	"quantity" numeric(18, 4) DEFAULT '0' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory_warehouse" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_warehouse_name_length_check" CHECK (char_length("inventory_warehouse"."name") between 1 and 80),
	CONSTRAINT "inventory_warehouse_default_active_check" CHECK (not "inventory_warehouse"."is_default" or "inventory_warehouse"."is_active")
);
--> statement-breakpoint
CREATE TABLE "outbox_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "outbox_event_type_check" CHECK ("outbox_event"."type" in ('inventory_document_posted'))
);
--> statement-breakpoint
CREATE INDEX "inventory_audit_log_business_occurred_idx" ON "inventory_audit_log" USING btree ("business_id","occurred_at","id");
--> statement-breakpoint
CREATE INDEX "inventory_audit_log_target_idx" ON "inventory_audit_log" USING btree ("business_id","target_kind","target_id");
--> statement-breakpoint
CREATE INDEX "inventory_audit_log_actor_idx" ON "inventory_audit_log" USING btree ("actor_user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_document_business_id_id_unique" ON "inventory_document" USING btree ("business_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_document_business_type_number_unique" ON "inventory_document" USING btree ("business_id","type","number");
--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_document_reverses_unique" ON "inventory_document" USING btree ("business_id","reverses_document_id") WHERE "inventory_document"."reverses_document_id" is not null;
--> statement-breakpoint
CREATE INDEX "inventory_document_warehouse_occurred_idx" ON "inventory_document" USING btree ("business_id","warehouse_id","occurred_at","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_document_line_business_document_number_unique" ON "inventory_document_line" USING btree ("business_id","document_id","line_number");
--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_document_line_key_unique" ON "inventory_document_line" USING btree ("business_id","document_id","product_id",coalesce("variant_id", '00000000-0000-0000-0000-000000000000'::uuid));
--> statement-breakpoint
CREATE INDEX "inventory_document_line_product_idx" ON "inventory_document_line" USING btree ("business_id","product_id");
--> statement-breakpoint
CREATE INDEX "inventory_kardex_key_occurred_idx" ON "inventory_kardex" USING btree ("business_id","warehouse_id","product_id",coalesce("variant_id", '00000000-0000-0000-0000-000000000000'::uuid),"occurred_at","id");
--> statement-breakpoint
CREATE INDEX "inventory_kardex_document_idx" ON "inventory_kardex" USING btree ("business_id","document_id");
--> statement-breakpoint
CREATE INDEX "inventory_kardex_product_idx" ON "inventory_kardex" USING btree ("business_id","product_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_layer_business_id_id_unique" ON "inventory_layer" USING btree ("business_id","id");
--> statement-breakpoint
CREATE INDEX "inventory_layer_fifo_idx" ON "inventory_layer" USING btree ("business_id","warehouse_id","product_id",coalesce("variant_id", '00000000-0000-0000-0000-000000000000'::uuid),"received_at","id") WHERE "inventory_layer"."quantity_remaining" > 0;
--> statement-breakpoint
CREATE INDEX "inventory_layer_document_idx" ON "inventory_layer" USING btree ("business_id","document_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_stock_balance_key_unique" ON "inventory_stock_balance" USING btree ("business_id","warehouse_id","product_id",coalesce("variant_id", '00000000-0000-0000-0000-000000000000'::uuid));
--> statement-breakpoint
CREATE INDEX "inventory_stock_balance_warehouse_idx" ON "inventory_stock_balance" USING btree ("business_id","warehouse_id");
--> statement-breakpoint
CREATE INDEX "inventory_stock_balance_product_idx" ON "inventory_stock_balance" USING btree ("business_id","product_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_warehouse_business_id_id_unique" ON "inventory_warehouse" USING btree ("business_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_warehouse_branch_name_lower_unique" ON "inventory_warehouse" USING btree ("business_id","branch_id",lower("name"));
--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_warehouse_single_default_unique" ON "inventory_warehouse" USING btree ("business_id") WHERE "inventory_warehouse"."is_default";
--> statement-breakpoint
CREATE INDEX "inventory_warehouse_business_idx" ON "inventory_warehouse" USING btree ("business_id");
--> statement-breakpoint
CREATE INDEX "inventory_warehouse_branch_idx" ON "inventory_warehouse" USING btree ("business_id","branch_id");
--> statement-breakpoint
CREATE INDEX "outbox_event_pending_idx" ON "outbox_event" USING btree ("occurred_at","id") WHERE "outbox_event"."published_at" is null;
--> statement-breakpoint
CREATE INDEX "outbox_event_business_occurred_idx" ON "outbox_event" USING btree ("business_id","occurred_at","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "branch_business_id_id_unique" ON "branch" USING btree ("business_id","id");
--> statement-breakpoint
ALTER TABLE "inventory_document" ADD CONSTRAINT "inventory_document_warehouse_fk" FOREIGN KEY ("business_id","warehouse_id") REFERENCES "inventory_warehouse"("business_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "inventory_document" ADD CONSTRAINT "inventory_document_reverses_fk" FOREIGN KEY ("business_id","reverses_document_id") REFERENCES "inventory_document"("business_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "inventory_document_line" ADD CONSTRAINT "inventory_document_line_document_fk" FOREIGN KEY ("business_id","document_id") REFERENCES "inventory_document"("business_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "inventory_kardex" ADD CONSTRAINT "inventory_kardex_warehouse_fk" FOREIGN KEY ("business_id","warehouse_id") REFERENCES "inventory_warehouse"("business_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "inventory_kardex" ADD CONSTRAINT "inventory_kardex_document_fk" FOREIGN KEY ("business_id","document_id") REFERENCES "inventory_document"("business_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "inventory_kardex" ADD CONSTRAINT "inventory_kardex_document_line_fk" FOREIGN KEY ("business_id","document_id","line_number") REFERENCES "inventory_document_line"("business_id","document_id","line_number") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "inventory_kardex" ADD CONSTRAINT "inventory_kardex_layer_fk" FOREIGN KEY ("business_id","layer_id") REFERENCES "inventory_layer"("business_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "inventory_layer" ADD CONSTRAINT "inventory_layer_warehouse_fk" FOREIGN KEY ("business_id","warehouse_id") REFERENCES "inventory_warehouse"("business_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "inventory_layer" ADD CONSTRAINT "inventory_layer_document_fk" FOREIGN KEY ("business_id","document_id") REFERENCES "inventory_document"("business_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "inventory_stock_balance" ADD CONSTRAINT "inventory_stock_balance_warehouse_fk" FOREIGN KEY ("business_id","warehouse_id") REFERENCES "inventory_warehouse"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- Hand-written half of this migration (S6, S17-S22, S25).
--
-- `drizzle-kit generate` wrote everything above from `inventory.schema.ts` and
-- `outbox.schema.ts`, with one reordering: every unique index a composite foreign
-- key references was moved before the key that uses it, because PostgreSQL needs
-- the index to exist first (the same rule as migrations 0006, 0007 and 0008). The
-- statements below are written by hand for the three things the generator cannot
-- express here:
--
-- 1. the foreign keys that point at a table of another module — the identity
--    `business`, `identity_user` and `branch` tables and the catalog
--    `catalog_product` and `catalog_variant` tables — which neither schema can
--    import because a module is reachable only through its `index.ts`;
-- 2. the append-only guards of the documents, their lines, the kardex and the
--    inventory audit trail (S18, S21, S22), the same shape migrations 0001 and
--    0006 use for the identity and catalog trails;
-- 3. the publish-only guard of the shared outbox (S22): the application may write
--    `published_at` and nothing else.
-- ---------------------------------------------------------------------------
-- S6: the business of every row exists. These are single-column keys on purpose:
-- `business` is the identity module's table and a composite key would need its own
-- unique index. They cannot weaken the isolation between businesses, because the
-- inventory rows reference their own warehouse, document, line and layer with the
-- composite keys above, and the catalog rows with the composite keys below.
ALTER TABLE "inventory_warehouse" ADD CONSTRAINT "inventory_warehouse_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_settings" ADD CONSTRAINT "inventory_settings_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_stock_balance" ADD CONSTRAINT "inventory_stock_balance_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_document" ADD CONSTRAINT "inventory_document_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_document_line" ADD CONSTRAINT "inventory_document_line_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_layer" ADD CONSTRAINT "inventory_layer_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_kardex" ADD CONSTRAINT "inventory_kardex_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_audit_log" ADD CONSTRAINT "inventory_audit_log_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_document_counter" ADD CONSTRAINT "inventory_document_counter_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox_event" ADD CONSTRAINT "outbox_event_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- S17: a warehouse belongs to a branch **of its own business**. The key names both
-- columns so a warehouse of one business cannot name a branch of another, and it
-- needs the unique index `branch_business_id_id_unique` this migration adds above,
-- because block I1 cannot import the identity schema.
ALTER TABLE "inventory_warehouse" ADD CONSTRAINT "inventory_warehouse_branch_fk" FOREIGN KEY ("business_id","branch_id") REFERENCES "branch"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- S18, S21, S22: the user that posted a document or wrote an audit row is a user of
-- the business, so the history cannot name a user that never existed. A user is
-- deactivated, never deleted, so `restrict` never fires in practice.
ALTER TABLE "inventory_document" ADD CONSTRAINT "inventory_document_actor_user_id_identity_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "identity_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_kardex" ADD CONSTRAINT "inventory_kardex_actor_user_id_identity_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "identity_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_audit_log" ADD CONSTRAINT "inventory_audit_log_actor_user_id_identity_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "identity_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- S18: only a product of the same business holds stock, and a variant is tied to
-- the product it belongs to. The three-column key uses the unique index
-- `catalog_variant (business_id, product_id, id)` that migration 0008 added for the
-- price key, so a balance, a line, a layer or a kardex row can never name a variant
-- of another product, not only not one of another business. A `null` variant skips
-- the check, which is what a product without variants needs.
ALTER TABLE "inventory_stock_balance" ADD CONSTRAINT "inventory_stock_balance_product_fk" FOREIGN KEY ("business_id","product_id") REFERENCES "catalog_product"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_stock_balance" ADD CONSTRAINT "inventory_stock_balance_variant_fk" FOREIGN KEY ("business_id","product_id","variant_id") REFERENCES "catalog_variant"("business_id","product_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_document_line" ADD CONSTRAINT "inventory_document_line_product_fk" FOREIGN KEY ("business_id","product_id") REFERENCES "catalog_product"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_document_line" ADD CONSTRAINT "inventory_document_line_variant_fk" FOREIGN KEY ("business_id","product_id","variant_id") REFERENCES "catalog_variant"("business_id","product_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_layer" ADD CONSTRAINT "inventory_layer_product_fk" FOREIGN KEY ("business_id","product_id") REFERENCES "catalog_product"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_layer" ADD CONSTRAINT "inventory_layer_variant_fk" FOREIGN KEY ("business_id","product_id","variant_id") REFERENCES "catalog_variant"("business_id","product_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_kardex" ADD CONSTRAINT "inventory_kardex_product_fk" FOREIGN KEY ("business_id","product_id") REFERENCES "catalog_product"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_kardex" ADD CONSTRAINT "inventory_kardex_variant_fk" FOREIGN KEY ("business_id","product_id","variant_id") REFERENCES "catalog_variant"("business_id","product_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- S18, S21, S22: documents, their lines, the kardex and the inventory trail are
-- append-only. A document is never edited — a mistake is corrected by a reversal —
-- and a kardex row is the evidence of a movement, so the rule is enforced by the
-- database and not only by the absence of an update method: a later feature cannot
-- rewrite the history by accident or on purpose, and the application role has no
-- UPDATE or DELETE privilege on these tables either.
CREATE OR REPLACE FUNCTION "inventory_append_only"() RETURNS trigger AS $$
BEGIN
	RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "inventory_document_no_update" BEFORE UPDATE ON "inventory_document" FOR EACH ROW EXECUTE FUNCTION "inventory_append_only"();--> statement-breakpoint
CREATE TRIGGER "inventory_document_no_delete" BEFORE DELETE ON "inventory_document" FOR EACH ROW EXECUTE FUNCTION "inventory_append_only"();--> statement-breakpoint
CREATE TRIGGER "inventory_document_line_no_update" BEFORE UPDATE ON "inventory_document_line" FOR EACH ROW EXECUTE FUNCTION "inventory_append_only"();--> statement-breakpoint
CREATE TRIGGER "inventory_document_line_no_delete" BEFORE DELETE ON "inventory_document_line" FOR EACH ROW EXECUTE FUNCTION "inventory_append_only"();--> statement-breakpoint
CREATE TRIGGER "inventory_kardex_no_update" BEFORE UPDATE ON "inventory_kardex" FOR EACH ROW EXECUTE FUNCTION "inventory_append_only"();--> statement-breakpoint
CREATE TRIGGER "inventory_kardex_no_delete" BEFORE DELETE ON "inventory_kardex" FOR EACH ROW EXECUTE FUNCTION "inventory_append_only"();--> statement-breakpoint
CREATE TRIGGER "inventory_audit_log_no_update" BEFORE UPDATE ON "inventory_audit_log" FOR EACH ROW EXECUTE FUNCTION "inventory_append_only"();--> statement-breakpoint
CREATE TRIGGER "inventory_audit_log_no_delete" BEFORE DELETE ON "inventory_audit_log" FOR EACH ROW EXECUTE FUNCTION "inventory_append_only"();--> statement-breakpoint
-- S18, S21, S22: the triggers above reject UPDATE and DELETE row by row; TRUNCATE
-- never touches a row, so it would empty the table without firing them. A
-- statement-level BEFORE TRUNCATE trigger aborts the whole command, countermands
-- included. Same guard, and the same reasoning, as migration 0002.
CREATE OR REPLACE FUNCTION "inventory_no_truncate"() RETURNS trigger AS $$
BEGIN
	RAISE EXCEPTION 'TRUNCATE is not allowed: %.% is append-only (S18, S21, S22)', TG_TABLE_SCHEMA, TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "inventory_document_no_truncate" BEFORE TRUNCATE ON "inventory_document" FOR EACH STATEMENT EXECUTE FUNCTION "inventory_no_truncate"();--> statement-breakpoint
CREATE TRIGGER "inventory_document_line_no_truncate" BEFORE TRUNCATE ON "inventory_document_line" FOR EACH STATEMENT EXECUTE FUNCTION "inventory_no_truncate"();--> statement-breakpoint
CREATE TRIGGER "inventory_kardex_no_truncate" BEFORE TRUNCATE ON "inventory_kardex" FOR EACH STATEMENT EXECUTE FUNCTION "inventory_no_truncate"();--> statement-breakpoint
CREATE TRIGGER "inventory_audit_log_no_truncate" BEFORE TRUNCATE ON "inventory_audit_log" FOR EACH STATEMENT EXECUTE FUNCTION "inventory_no_truncate"();--> statement-breakpoint
-- S22: a pending event is published by writing `published_at`, and nothing else
-- about an event changes afterwards. The application role gets a table-level
-- `UPDATE` because PostgreSQL grants privileges per table and not per column here;
-- this trigger is what limits it to the one column, so a published event cannot be
-- rewritten after the fact.
CREATE OR REPLACE FUNCTION "outbox_event_publish_only"() RETURNS trigger AS $$
BEGIN
	IF NEW."id" IS DISTINCT FROM OLD."id"
		OR NEW."business_id" IS DISTINCT FROM OLD."business_id"
		OR NEW."type" IS DISTINCT FROM OLD."type"
		OR NEW."payload" IS DISTINCT FROM OLD."payload"
		OR NEW."occurred_at" IS DISTINCT FROM OLD."occurred_at" THEN
		RAISE EXCEPTION 'outbox_event only allows UPDATE of published_at (S22)';
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "outbox_event_publish_only" BEFORE UPDATE ON "outbox_event" FOR EACH ROW EXECUTE FUNCTION "outbox_event_publish_only"();
