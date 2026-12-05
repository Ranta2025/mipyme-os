CREATE TABLE "catalog_price_list" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_price_list_name_length_check" CHECK (char_length("catalog_price_list"."name") between 1 and 80),
	CONSTRAINT "catalog_price_list_default_active_check" CHECK (not "catalog_price_list"."is_default" or "catalog_price_list"."is_active")
);
--> statement-breakpoint
CREATE TABLE "catalog_price" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"price_list_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"variant_id" uuid,
	"unit_id" uuid NOT NULL,
	"currency" text NOT NULL,
	"amount" numeric(24, 8) NOT NULL,
	"valid_from" timestamp with time zone NOT NULL,
	"valid_to" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_user_id" uuid NOT NULL,
	CONSTRAINT "catalog_price_currency_check" CHECK ("catalog_price"."currency" in ('CUP', 'MLC', 'USD', 'EUR', 'CAD', 'MXN', 'RUB', 'CNY', 'GBP')),
	CONSTRAINT "catalog_price_amount_check" CHECK ("catalog_price"."amount" >= 0),
	CONSTRAINT "catalog_price_validity_check" CHECK ("catalog_price"."valid_to" is null or "catalog_price"."valid_to" > "catalog_price"."valid_from")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_price_list_business_id_id_unique" ON "catalog_price_list" USING btree ("business_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_price_list_business_name_lower_unique" ON "catalog_price_list" USING btree ("business_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_price_list_single_default_unique" ON "catalog_price_list" USING btree ("business_id") WHERE "catalog_price_list"."is_default";--> statement-breakpoint
CREATE INDEX "catalog_price_list_business_idx" ON "catalog_price_list" USING btree ("business_id");--> statement-breakpoint
-- The price key names the product and the variant together (S36, S40), so the
-- three-column key below needs this unique index before it can be created.
CREATE UNIQUE INDEX "catalog_variant_business_product_id_id_unique" ON "catalog_variant" USING btree ("business_id","product_id","id");--> statement-breakpoint
ALTER TABLE "catalog_audit_log" DROP CONSTRAINT "catalog_audit_log_event_check";--> statement-breakpoint
ALTER TABLE "catalog_audit_log" DROP CONSTRAINT "catalog_audit_log_target_kind_check";--> statement-breakpoint
ALTER TABLE "catalog_price" ADD CONSTRAINT "catalog_price_price_list_fk" FOREIGN KEY ("business_id","price_list_id") REFERENCES "catalog_price_list"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_price" ADD CONSTRAINT "catalog_price_product_fk" FOREIGN KEY ("business_id","product_id") REFERENCES "catalog_product"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_price" ADD CONSTRAINT "catalog_price_variant_fk" FOREIGN KEY ("business_id","product_id","variant_id") REFERENCES "catalog_variant"("business_id","product_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_price" ADD CONSTRAINT "catalog_price_unit_fk" FOREIGN KEY ("business_id","unit_id") REFERENCES "catalog_unit"("business_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_price_business_id_id_unique" ON "catalog_price" USING btree ("business_id","id");--> statement-breakpoint
CREATE INDEX "catalog_price_business_list_idx" ON "catalog_price" USING btree ("business_id","price_list_id");--> statement-breakpoint
CREATE INDEX "catalog_price_product_idx" ON "catalog_price" USING btree ("business_id","product_id");--> statement-breakpoint
ALTER TABLE "catalog_audit_log" ADD CONSTRAINT "catalog_audit_log_event_check" CHECK ("catalog_audit_log"."event" in ('category_created', 'category_renamed', 'category_moved', 'category_deactivated', 'category_reactivated', 'unit_created', 'unit_updated', 'unit_deactivated', 'unit_reactivated', 'unit_conversion_created', 'product_created', 'product_updated', 'product_deactivated', 'product_reactivated', 'barcode_created', 'barcode_deactivated', 'variant_created', 'variant_updated', 'variant_deactivated', 'variant_reactivated', 'combo_components_replaced', 'price_list_created', 'price_list_renamed', 'price_list_default_changed', 'price_list_deactivated', 'price_list_reactivated', 'price_set', 'price_ended'));--> statement-breakpoint
ALTER TABLE "catalog_audit_log" ADD CONSTRAINT "catalog_audit_log_target_kind_check" CHECK ("catalog_audit_log"."target_kind" in ('category', 'unit', 'unit_conversion', 'product', 'barcode', 'variant', 'combo', 'price_list', 'price'));--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- Hand-written half of this migration (S6, S16, S36, S40).
--
-- `drizzle-kit generate` wrote everything above from `catalog.schema.ts`, with one
-- reordering: the two composite keys that need a unique index created in this
-- migration (`catalog_price_list_business_id_id_unique` and
-- `catalog_variant_business_product_id_id_unique`) come after those indexes,
-- because a composite foreign key needs the unique index on the referenced
-- columns to exist first (the same rule as migrations 0006 and 0007). The
-- statements below are written by hand for the four things the generator cannot
-- express here:
--
-- 1. the extension the exclusion constraint of the price key needs;
-- 2. the single-column foreign keys to `business` and `identity_user`, which
--    belong to other modules and therefore cannot be imported by this schema;
-- 3. the exclusion constraint itself: `drizzle-kit` has no `EXCLUDE`;
-- 4. nothing else — a price is never deleted, so there is no trigger to add.
-- ---------------------------------------------------------------------------
-- S40: the price key compares a uuid, a text currency and a time range in one
-- index, and only `btree_gist` gives gist the equality operator classes for the
-- b-tree types. It is a trusted extension, so the owner of the database installs
-- it without being a superuser; `IF NOT EXISTS` makes the migration run twice
-- cleanly and leaves an existing installation of it untouched.
CREATE EXTENSION IF NOT EXISTS btree_gist;--> statement-breakpoint
-- S6: every catalog row belongs to a business that exists. These are single
-- column keys on purpose: the table they point at is the identity module's, and a
-- composite key would need its own unique index. They cannot weaken the isolation
-- between businesses: the composite keys above are what keep a list and a price
-- inside one business, and these only say the business and the actor exist.
ALTER TABLE "catalog_price_list" ADD CONSTRAINT "catalog_price_list_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_price" ADD CONSTRAINT "catalog_price_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- S16: the user that set a price is a user of the business, so the history cannot
-- name a user that never existed. A user is deactivated, never deleted, so
-- `restrict` never fires in practice.
ALTER TABLE "catalog_price" ADD CONSTRAINT "catalog_price_actor_user_id_identity_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "identity_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- S36: two prices with the same (list, product, variant, unit, currency) never
-- overlap in time. PostgreSQL enforces it, not only the use case, so two
-- concurrent writes leave one winner and the loser gets `23P01` (the
-- `overlappingPrice` conflict of the contract). The range is half-open, so
-- `[a, b)` followed by `[b, c)` touches without overlapping.
--
-- A missing variant is folded into a fixed uuid, because `null` never equals
-- `null` in an index: without the fold two product-level prices of the same key
-- could overlap, and that is the price every variant of the product would see.
-- With the fold, a variant price and the product-level price of the same product
-- are different keys (S36), which is exactly what the resolution order needs.
--
-- A missing `valid_to` makes `tstzrange` unbounded above, so an open price
-- overlaps everything that starts after it until it is closed (S37).
ALTER TABLE "catalog_price" ADD CONSTRAINT "catalog_price_no_overlap_exclusion" EXCLUDE USING gist ("business_id" WITH =, "price_list_id" WITH =, "product_id" WITH =, (coalesce("variant_id", '00000000-0000-0000-0000-000000000000'::uuid)) WITH =, "unit_id" WITH =, "currency" WITH =, (tstzrange("valid_from", "valid_to")) WITH &&);
