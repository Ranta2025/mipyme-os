CREATE TABLE "catalog_audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"event" text NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"old_values" jsonb,
	"new_values" jsonb,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_audit_log_event_check" CHECK ("catalog_audit_log"."event" in ('category_created', 'category_renamed', 'category_moved', 'category_deactivated', 'category_reactivated', 'unit_created', 'unit_updated', 'unit_deactivated', 'unit_reactivated', 'unit_conversion_created', 'product_created', 'product_updated', 'product_deactivated', 'product_reactivated', 'barcode_created', 'barcode_deactivated')),
	CONSTRAINT "catalog_audit_log_target_kind_check" CHECK ("catalog_audit_log"."target_kind" in ('category', 'unit', 'unit_conversion', 'product', 'barcode')),
	CONSTRAINT "catalog_audit_log_values_check" CHECK ("catalog_audit_log"."old_values" is not null or "catalog_audit_log"."new_values" is not null)
);
--> statement-breakpoint
CREATE TABLE "catalog_barcode" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"unit_id" uuid,
	"code" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_barcode_code_length_check" CHECK (char_length("catalog_barcode"."code") between 1 and 64)
);
--> statement-breakpoint
CREATE TABLE "catalog_category" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"parent_id" uuid,
	"name" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_category_name_length_check" CHECK (char_length("catalog_category"."name") between 1 and 80),
	CONSTRAINT "catalog_category_not_own_parent_check" CHECK ("catalog_category"."parent_id" is distinct from "catalog_category"."id")
);
--> statement-breakpoint
CREATE TABLE "catalog_product" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"sku" text NOT NULL,
	"name" text NOT NULL,
	"category_id" uuid,
	"base_unit_id" uuid NOT NULL,
	"type" text DEFAULT 'stockable' NOT NULL,
	"tracking_mode" text DEFAULT 'none' NOT NULL,
	"sold_by_weight" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_product_sku_length_check" CHECK (char_length("catalog_product"."sku") between 1 and 40),
	CONSTRAINT "catalog_product_name_length_check" CHECK (char_length("catalog_product"."name") between 1 and 120),
	CONSTRAINT "catalog_product_type_check" CHECK ("catalog_product"."type" in ('stockable')),
	CONSTRAINT "catalog_product_tracking_mode_check" CHECK ("catalog_product"."tracking_mode" in ('none', 'lot', 'serial'))
);
--> statement-breakpoint
CREATE TABLE "catalog_unit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"name" text NOT NULL,
	"symbol" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_unit_name_length_check" CHECK (char_length("catalog_unit"."name") between 1 and 40),
	CONSTRAINT "catalog_unit_symbol_length_check" CHECK (char_length("catalog_unit"."symbol") between 1 and 10)
);
--> statement-breakpoint
CREATE TABLE "catalog_unit_conversion" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"from_unit_id" uuid NOT NULL,
	"to_unit_id" uuid NOT NULL,
	"factor" numeric(18, 8) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_unit_conversion_factor_positive_check" CHECK ("catalog_unit_conversion"."factor" > 0),
	CONSTRAINT "catalog_unit_conversion_distinct_units_check" CHECK ("catalog_unit_conversion"."from_unit_id" <> "catalog_unit_conversion"."to_unit_id")
);
--> statement-breakpoint
CREATE INDEX "catalog_audit_log_business_occurred_idx" ON "catalog_audit_log" USING btree ("business_id","occurred_at","id");--> statement-breakpoint
CREATE INDEX "catalog_audit_log_target_idx" ON "catalog_audit_log" USING btree ("business_id","target_kind","target_id");--> statement-breakpoint
CREATE INDEX "catalog_audit_log_actor_idx" ON "catalog_audit_log" USING btree ("actor_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_barcode_business_id_id_unique" ON "catalog_barcode" USING btree ("business_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_barcode_business_code_unique" ON "catalog_barcode" USING btree ("business_id","code");--> statement-breakpoint
CREATE INDEX "catalog_barcode_product_idx" ON "catalog_barcode" USING btree ("business_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_category_business_id_id_unique" ON "catalog_category" USING btree ("business_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_category_sibling_name_lower_unique" ON "catalog_category" USING btree ("business_id",coalesce("parent_id", '00000000-0000-0000-0000-000000000000'::uuid),lower("name"));--> statement-breakpoint
CREATE INDEX "catalog_category_business_idx" ON "catalog_category" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "catalog_category_parent_idx" ON "catalog_category" USING btree ("business_id","parent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_product_business_id_id_unique" ON "catalog_product" USING btree ("business_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_product_business_sku_lower_unique" ON "catalog_product" USING btree ("business_id",lower("sku"));--> statement-breakpoint
CREATE INDEX "catalog_product_business_idx" ON "catalog_product" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "catalog_product_category_idx" ON "catalog_product" USING btree ("business_id","category_id");--> statement-breakpoint
CREATE INDEX "catalog_product_base_unit_idx" ON "catalog_product" USING btree ("business_id","base_unit_id");--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_unit_business_id_id_unique" ON "catalog_unit" USING btree ("business_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_unit_business_name_lower_unique" ON "catalog_unit" USING btree ("business_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_unit_business_symbol_lower_unique" ON "catalog_unit" USING btree ("business_id",lower("symbol"));--> statement-breakpoint
CREATE INDEX "catalog_unit_business_idx" ON "catalog_unit" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_unit_conversion_business_id_id_unique" ON "catalog_unit_conversion" USING btree ("business_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_unit_conversion_pair_unique" ON "catalog_unit_conversion" USING btree ("business_id","from_unit_id","to_unit_id");--> statement-breakpoint
CREATE INDEX "catalog_unit_conversion_business_idx" ON "catalog_unit_conversion" USING btree ("business_id");
-- Composite foreign keys reference unique indexes, so they come after them.
--> statement-breakpoint
ALTER TABLE "catalog_barcode" ADD CONSTRAINT "catalog_barcode_product_fk" FOREIGN KEY ("business_id","product_id") REFERENCES "catalog_product"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_barcode" ADD CONSTRAINT "catalog_barcode_unit_fk" FOREIGN KEY ("business_id","unit_id") REFERENCES "catalog_unit"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_category" ADD CONSTRAINT "catalog_category_parent_fk" FOREIGN KEY ("business_id","parent_id") REFERENCES "catalog_category"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_product" ADD CONSTRAINT "catalog_product_category_fk" FOREIGN KEY ("business_id","category_id") REFERENCES "catalog_category"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_product" ADD CONSTRAINT "catalog_product_base_unit_fk" FOREIGN KEY ("business_id","base_unit_id") REFERENCES "catalog_unit"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_unit_conversion" ADD CONSTRAINT "catalog_unit_conversion_from_unit_fk" FOREIGN KEY ("business_id","from_unit_id") REFERENCES "catalog_unit"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_unit_conversion" ADD CONSTRAINT "catalog_unit_conversion_to_unit_fk" FOREIGN KEY ("business_id","to_unit_id") REFERENCES "catalog_unit"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- Hand-written half of this migration (S6, S12).
--
-- `drizzle-kit generate` wrote everything above from `catalog.schema.ts`. The
-- statements below are written by hand for the two things it cannot express here,
-- the same way migrations 0001 and 0002 did it for the identity trail:
--
-- 1. the two foreign keys that point at tables of another module
--    (`business` and `identity_user`), which the catalog schema cannot import
--    because a module is reachable only through its `index.ts`;
-- 2. the append-only guard of `catalog_audit_log`.
-- ---------------------------------------------------------------------------
--> statement-breakpoint
-- S6: every catalog row belongs to a business that exists. These are single
-- column keys on purpose: the tables they point at are the identity module's, and
-- a composite key would need a unique index on `business(business_id, id)`,
-- `identity_user(business_id, id)` — an object of a table this block does not own.
-- They cannot weaken the isolation between businesses: the composite keys above
-- are what keep a product, its category, its units and its barcodes in one
-- business, and these only say the business and the actor exist.
ALTER TABLE "catalog_category" ADD CONSTRAINT "catalog_category_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_unit" ADD CONSTRAINT "catalog_unit_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_unit_conversion" ADD CONSTRAINT "catalog_unit_conversion_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_product" ADD CONSTRAINT "catalog_product_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_barcode" ADD CONSTRAINT "catalog_barcode_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_audit_log" ADD CONSTRAINT "catalog_audit_log_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- S12: the actor of a change is a user of the business, so the trail cannot name
-- a user that never existed. A business is never deleted, and a user is never
-- deleted either (it is deactivated), so `restrict` never fires in practice.
ALTER TABLE "catalog_audit_log" ADD CONSTRAINT "catalog_audit_log_actor_user_id_identity_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "identity_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- S12: catalog records are never updated and never deleted. The rule is enforced
-- by the database, not by the absence of a repository method: a later feature
-- cannot rewrite the trail by accident or on purpose, and the application role
-- has no UPDATE or DELETE privilege on the table either.
CREATE OR REPLACE FUNCTION "catalog_audit_log_append_only"() RETURNS trigger AS $$
BEGIN
	RAISE EXCEPTION 'catalog_audit_log is append-only: % is not allowed', TG_OP;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "catalog_audit_log_no_update" BEFORE UPDATE ON "catalog_audit_log" FOR EACH ROW EXECUTE FUNCTION "catalog_audit_log_append_only"();--> statement-breakpoint
CREATE TRIGGER "catalog_audit_log_no_delete" BEFORE DELETE ON "catalog_audit_log" FOR EACH ROW EXECUTE FUNCTION "catalog_audit_log_append_only"();--> statement-breakpoint
-- S12: the triggers above reject UPDATE and DELETE row by row; TRUNCATE never
-- touches a row, so it would empty the table without firing them. A
-- statement-level BEFORE TRUNCATE trigger aborts the whole command, countermands
-- included. Same guard, and the same reasoning, as migration 0002.
CREATE OR REPLACE FUNCTION "catalog_no_truncate"() RETURNS trigger AS $$
BEGIN
	RAISE EXCEPTION 'TRUNCATE is not allowed: %.% is append-only (S12)', TG_TABLE_SCHEMA, TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "catalog_audit_log_no_truncate" BEFORE TRUNCATE ON "catalog_audit_log" FOR EACH STATEMENT EXECUTE FUNCTION "catalog_no_truncate"();
