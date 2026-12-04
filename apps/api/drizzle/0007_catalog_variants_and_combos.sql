CREATE TABLE "catalog_combo_component" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"combo_product_id" uuid NOT NULL,
	"component_product_id" uuid NOT NULL,
	"component_variant_id" uuid,
	"quantity" numeric(18, 4) NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_combo_component_quantity_positive_check" CHECK ("catalog_combo_component"."quantity" > 0),
	CONSTRAINT "catalog_combo_component_not_self_check" CHECK ("catalog_combo_component"."combo_product_id" <> "catalog_combo_component"."component_product_id"),
	CONSTRAINT "catalog_combo_component_position_check" CHECK ("catalog_combo_component"."position" >= 0)
);--> statement-breakpoint
CREATE TABLE "catalog_variant" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"sku" text NOT NULL,
	"name" text NOT NULL,
	"attributes" jsonb NOT NULL,
	"attributes_key" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_variant_sku_length_check" CHECK (char_length("catalog_variant"."sku") between 1 and 40),
	CONSTRAINT "catalog_variant_name_length_check" CHECK (char_length("catalog_variant"."name") between 1 and 120),
	CONSTRAINT "catalog_variant_attributes_key_length_check" CHECK (char_length("catalog_variant"."attributes_key") between 1 and 1024),
	CONSTRAINT "catalog_variant_attributes_check" CHECK (jsonb_typeof("catalog_variant"."attributes") = 'object' and jsonb_array_length(jsonb_path_query_array("catalog_variant"."attributes", '$.keyvalue().key')) between 1 and 5)
);--> statement-breakpoint
ALTER TABLE "catalog_audit_log" DROP CONSTRAINT "catalog_audit_log_event_check";--> statement-breakpoint
ALTER TABLE "catalog_audit_log" DROP CONSTRAINT "catalog_audit_log_target_kind_check";--> statement-breakpoint
ALTER TABLE "catalog_product" DROP CONSTRAINT "catalog_product_type_check";--> statement-breakpoint
ALTER TABLE "catalog_barcode" ADD COLUMN "variant_id" uuid;--> statement-breakpoint
ALTER TABLE "catalog_combo_component" ADD CONSTRAINT "catalog_combo_component_combo_product_fk" FOREIGN KEY ("business_id","combo_product_id") REFERENCES "catalog_product"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_combo_component" ADD CONSTRAINT "catalog_combo_component_product_fk" FOREIGN KEY ("business_id","component_product_id") REFERENCES "catalog_product"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_variant" ADD CONSTRAINT "catalog_variant_product_fk" FOREIGN KEY ("business_id","product_id") REFERENCES "catalog_product"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_combo_component_pair_unique" ON "catalog_combo_component" USING btree ("business_id","combo_product_id","component_product_id",coalesce("component_variant_id", '00000000-0000-0000-0000-000000000000'::uuid));--> statement-breakpoint
CREATE INDEX "catalog_combo_component_combo_idx" ON "catalog_combo_component" USING btree ("business_id","combo_product_id");--> statement-breakpoint
CREATE INDEX "catalog_combo_component_product_idx" ON "catalog_combo_component" USING btree ("business_id","component_product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_variant_business_id_id_unique" ON "catalog_variant" USING btree ("business_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_variant_business_sku_lower_unique" ON "catalog_variant" USING btree ("business_id",lower("sku"));--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_variant_product_attributes_key_unique" ON "catalog_variant" USING btree ("business_id","product_id","attributes_key");--> statement-breakpoint
CREATE INDEX "catalog_variant_business_idx" ON "catalog_variant" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "catalog_variant_product_idx" ON "catalog_variant" USING btree ("business_id","product_id");--> statement-breakpoint
ALTER TABLE "catalog_combo_component" ADD CONSTRAINT "catalog_combo_component_variant_fk" FOREIGN KEY ("business_id","component_variant_id") REFERENCES "catalog_variant"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_barcode" ADD CONSTRAINT "catalog_barcode_variant_fk" FOREIGN KEY ("business_id","variant_id") REFERENCES "catalog_variant"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalog_barcode_variant_idx" ON "catalog_barcode" USING btree ("business_id","variant_id");--> statement-breakpoint
ALTER TABLE "catalog_audit_log" ADD CONSTRAINT "catalog_audit_log_event_check" CHECK ("catalog_audit_log"."event" in ('category_created', 'category_renamed', 'category_moved', 'category_deactivated', 'category_reactivated', 'unit_created', 'unit_updated', 'unit_deactivated', 'unit_reactivated', 'unit_conversion_created', 'product_created', 'product_updated', 'product_deactivated', 'product_reactivated', 'barcode_created', 'barcode_deactivated', 'variant_created', 'variant_updated', 'variant_deactivated', 'variant_reactivated', 'combo_components_replaced'));--> statement-breakpoint
ALTER TABLE "catalog_audit_log" ADD CONSTRAINT "catalog_audit_log_target_kind_check" CHECK ("catalog_audit_log"."target_kind" in ('category', 'unit', 'unit_conversion', 'product', 'barcode', 'variant', 'combo'));--> statement-breakpoint
ALTER TABLE "catalog_product" ADD CONSTRAINT "catalog_product_type_check" CHECK ("catalog_product"."type" in ('stockable', 'service', 'combo'));--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- Hand-written half of this migration (S6, S30).
--
-- `drizzle-kit generate` wrote everything above from `catalog.schema.ts`, with one
-- reordering: the two composite keys that point at `catalog_variant` were moved
-- after `catalog_variant_business_id_id_unique`, because a composite foreign key
-- needs the unique index on the referenced columns to exist first (the same rule
-- as migration 0006). The statements below are written by hand for the two things
-- the generator cannot express here:
--
-- 1. the single-column foreign keys to `business`, which belongs to another
--    module and therefore cannot be imported by the catalog schema;
-- 2. the shared SKU namespace of products and variants (S30).
-- ---------------------------------------------------------------------------
-- S6: every catalog row belongs to a business that exists, and a single-column key
-- cannot weaken the isolation between businesses: the composite keys above are
-- what keep a variant and a component inside one business.
ALTER TABLE "catalog_variant" ADD CONSTRAINT "catalog_variant_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_combo_component" ADD CONSTRAINT "catalog_combo_component_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- S30: the SKU of a variant shares one namespace with the SKU of the products of
-- the same business, ignoring case. No unique index can span two tables, so the
-- rule is a trigger on both sides: a trigger only on `catalog_variant` would leave
-- the other door open, a product created with an existing variant SKU.
--
-- It is race-safe by construction: every writer of the same (business, sku) waits
-- on the same transaction-level advisory lock before it looks at the other table,
-- so two concurrent creations cannot both see it empty and both commit. The lock
-- is released with the transaction, and it is taken before the row is written, so
-- the only cycle it can form is between two statements of the same transaction that
-- swap two SKUs, which no use case does.
--
-- The failure is raised as `unique_violation` (`23505`), the same SQLSTATE the
-- unique index of a single table answers, so the adapter of T11 maps one conflict:
-- the 409 of `duplicateSku`. The constraint name is the namespace, not a real
-- constraint, and exists so the message says which rule was broken.
CREATE OR REPLACE FUNCTION "catalog_sku_namespace_guard"() RETURNS trigger AS $$
DECLARE
	v_sku text := lower(NEW."sku");
	v_taken boolean;
BEGIN
	PERFORM pg_advisory_xact_lock(hashtext(NEW."business_id"::text || ':' || v_sku)::bigint);
	SELECT EXISTS (
		SELECT 1 FROM "catalog_product" p
		 WHERE p."business_id" = NEW."business_id"
		   AND lower(p."sku") = v_sku
		   AND (TG_TABLE_NAME <> 'catalog_product' OR p."id" <> NEW."id")
	) OR EXISTS (
		SELECT 1 FROM "catalog_variant" v
		 WHERE v."business_id" = NEW."business_id"
		   AND lower(v."sku") = v_sku
		   AND (TG_TABLE_NAME <> 'catalog_variant' OR v."id" <> NEW."id")
	) INTO v_taken;
	IF v_taken THEN
		RAISE EXCEPTION 'el SKU % ya está en uso en este negocio', NEW."sku"
			USING ERRCODE = 'unique_violation', CONSTRAINT = 'catalog_sku_namespace_unique';
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "catalog_product_sku_namespace" BEFORE INSERT OR UPDATE OF "sku" ON "catalog_product" FOR EACH ROW EXECUTE FUNCTION "catalog_sku_namespace_guard"();--> statement-breakpoint
CREATE TRIGGER "catalog_variant_sku_namespace" BEFORE INSERT OR UPDATE OF "sku" ON "catalog_variant" FOR EACH ROW EXECUTE FUNCTION "catalog_sku_namespace_guard"();
