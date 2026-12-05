import { and, asc, eq } from 'drizzle-orm';
import type { CatalogProductType } from '@mipyme-os/contracts';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { catalogProduct, catalogVariant } from './catalog.schema';

/**
 * What the inventory module needs to know about a product to decide whether it
 * can hold stock (S18, S23), answered inside the caller's transaction.
 *
 * This is the **public API of the catalog block for stock**: the inventory use
 * cases pass their own unit of work, so the facts they validate are the ones the
 * transaction commits with, and a product cannot turn into a service, gain a
 * variant or change its weight rule between the check and the movement.
 *
 * The answer is plain data on purpose: the inventory domain never imports the
 * catalog module, so no schema type, no drizzle row and no use case crosses the
 * boundary. Reading it is two statements (the product and its variants) and a
 * third only when the request named a variant that is not among them.
 *
 * The optional `'share'` lock is what makes the facts of a **movement** the ones the
 * transaction commits with (S23): the statement that returns the row is the one that
 * takes `FOR SHARE`, so the row it returns is the latest committed version at lock
 * time — an edit still in flight makes the reader wait, and an edit committed before
 * is what it reads. A caller that only validates a body keeps the plain read.
 */
export interface CatalogVariantFacts {
  readonly id: string;
  readonly productId: string;
  readonly isActive: boolean;
}

export interface CatalogStockFacts {
  readonly productId: string;
  /** `stockable`, `service` or `combo`; only the first one holds stock (S18). */
  readonly type: CatalogProductType;
  readonly isActive: boolean;
  /** S10: a decimal quantity is allowed only for a product sold by weight. */
  readonly soldByWeight: boolean;
  /** The unit every quantity of this product is stored in (S9, S18). */
  readonly baseUnitId: string;
  /** Whether the product has variants at all, active or not (S30). */
  readonly hasVariants: boolean;
  /** Every variant of the product, so a line must name one of them (S18). */
  readonly variantIds: readonly string[];
  /**
   * The variant the caller asked for, found **in the business** whatever product
   * it belongs to: a variant of another product answers `productId` different
   * from the product the line named, which is the `400` of the contract, and a
   * `null` here means no such variant in the business (the `404`).
   */
  readonly variant: CatalogVariantFacts | null;
}

export interface CatalogStockFactsInput {
  readonly businessId: string;
  readonly productId: string;
  readonly variantId?: string | null;
}

/** The lock strengths of the stock facts read: none, or the product row `FOR SHARE`. */
export type CatalogStockFactsLock = 'share';

export interface CatalogStockFactsOptions {
  /**
   * `'share'` takes `FOR SHARE` on the product row (and on the variant row when one is
   * named) in the statement that reads it, so the facts are the ones committed when the
   * lock was granted (S23). The lock belongs to the caller's transaction, which is how a
   * stock movement keeps an edit of the frozen fields away until it commits.
   */
  readonly lock?: CatalogStockFactsLock;
}

/**
 * The stock facts of one product of the business (S18), or `undefined` when the
 * business has no such product — the `404` the inventory endpoints answer.
 */
export async function findCatalogStockFacts(
  unitOfWork: PostgresUnitOfWork,
  input: CatalogStockFactsInput,
  options: CatalogStockFactsOptions = {},
): Promise<CatalogStockFacts | undefined> {
  const transaction = unitOfWork.currentTransaction();
  const share = options.lock === 'share';

  const productQuery = transaction
    .select({
      id: catalogProduct.id,
      type: catalogProduct.type,
      isActive: catalogProduct.isActive,
      soldByWeight: catalogProduct.soldByWeight,
      baseUnitId: catalogProduct.baseUnitId,
    })
    .from(catalogProduct)
    .where(
      and(eq(catalogProduct.id, input.productId), eq(catalogProduct.businessId, input.businessId)),
    )
    .limit(1);
  const products = share ? await productQuery.for('share') : await productQuery;
  const product = products[0];
  if (product === undefined) {
    return undefined;
  }

  const variantsQuery = transaction
    .select({
      id: catalogVariant.id,
      productId: catalogVariant.productId,
      isActive: catalogVariant.isActive,
    })
    .from(catalogVariant)
    .where(
      and(
        eq(catalogVariant.businessId, input.businessId),
        eq(catalogVariant.productId, input.productId),
      ),
    )
    .orderBy(asc(catalogVariant.id));
  const variants = share ? await variantsQuery.for('share') : await variantsQuery;

  let variant: CatalogVariantFacts | null = null;
  if (input.variantId !== undefined && input.variantId !== null) {
    variant = variants.find((candidate) => candidate.id === input.variantId) ?? null;
    if (variant === null) {
      // A variant of another product is not listed here; it still exists in the
      // business and the line naming it is a refusal of the contract, not a 404.
      const othersQuery = transaction
        .select({
          id: catalogVariant.id,
          productId: catalogVariant.productId,
          isActive: catalogVariant.isActive,
        })
        .from(catalogVariant)
        .where(
          and(
            eq(catalogVariant.id, input.variantId),
            eq(catalogVariant.businessId, input.businessId),
          ),
        )
        .limit(1);
      const others = share ? await othersQuery.for('share') : await othersQuery;
      variant = others[0] ?? null;
    }
  }

  return {
    productId: product.id,
    type: product.type,
    isActive: product.isActive,
    soldByWeight: product.soldByWeight,
    baseUnitId: product.baseUnitId,
    hasVariants: variants.length > 0,
    variantIds: variants.map((candidate) => candidate.id),
    variant,
  };
}
