import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type {
  ComboComponentList,
  ComboComponentView,
  ComboRepository,
} from '../application/ports/combo.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { catalogComboComponent, catalogProduct, catalogVariant } from './catalog.schema';
import { isUniqueViolation } from './postgres-catalog-errors';
import { DuplicateComboComponentError } from '../domain/catalog-errors';
import { hasFractionalPart } from '../domain/quantity';

/**
 * Drizzle adapter of `ComboRepository` (S32, S33).
 *
 * Every statement goes through `currentTransaction()`, so the delete, the insert
 * and the audit row the use case appends next are one unit: a rollback leaves the
 * previous list untouched.
 *
 * The read joins each component with the product it names and, when it names one,
 * with the variant: those are the name, the SKU and the active state the view
 * shows, and the join is what makes a deactivated component visible with
 * `isActive: false` instead of missing (S33). It orders by `position`, which the
 * use case writes from the order of the request, so the list comes back as it was
 * sent.
 *
 * Only this table carries `DELETE` for the application role (S32, S34): replacing
 * the list as a whole is the one deletion the catalog performs, and the audit row
 * of the same unit keeps what the old list was.
 */
const componentColumns = {
  id: catalogComboComponent.id,
  businessId: catalogComboComponent.businessId,
  comboProductId: catalogComboComponent.comboProductId,
  componentProductId: catalogComboComponent.componentProductId,
  componentVariantId: catalogComboComponent.componentVariantId,
  quantity: catalogComboComponent.quantity,
  position: catalogComboComponent.position,
};

export class PostgresComboRepository implements ComboRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async listForCombo(
    businessId: string,
    comboProductId: string,
  ): Promise<readonly ComboComponentView[]> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select({
        component: componentColumns,
        productName: catalogProduct.name,
        productSku: catalogProduct.sku,
        productIsActive: catalogProduct.isActive,
        variantId: catalogVariant.id,
        variantName: catalogVariant.name,
        variantSku: catalogVariant.sku,
        variantIsActive: catalogVariant.isActive,
      })
      .from(catalogComboComponent)
      .innerJoin(
        catalogProduct,
        and(
          eq(catalogProduct.businessId, catalogComboComponent.businessId),
          eq(catalogProduct.id, catalogComboComponent.componentProductId),
        ),
      )
      .leftJoin(
        catalogVariant,
        and(
          eq(catalogVariant.businessId, catalogComboComponent.businessId),
          eq(catalogVariant.id, catalogComboComponent.componentVariantId),
        ),
      )
      .where(
        and(
          eq(catalogComboComponent.businessId, businessId),
          eq(catalogComboComponent.comboProductId, comboProductId),
        ),
      )
      .orderBy(asc(catalogComboComponent.position), asc(catalogComboComponent.id));

    return rows.map((row) => ({
      component: row.component,
      product: {
        id: row.component.componentProductId,
        name: row.productName,
        sku: row.productSku,
        isActive: row.productIsActive,
      },
      // The join is on the composite key, so a variant of another business cannot
      // be named; a `null` column is a component that names the product alone.
      variant:
        row.variantId === null
          ? null
          : {
              id: row.variantId,
              name: row.variantName ?? '',
              sku: row.variantSku ?? '',
              isActive: row.variantIsActive ?? false,
            },
    }));
  }

  async countWithoutVariantForProduct(businessId: string, productId: string): Promise<number> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select({ total: sql<number>`count(*)::int` })
      .from(catalogComboComponent)
      .where(
        and(
          eq(catalogComboComponent.businessId, businessId),
          eq(catalogComboComponent.componentProductId, productId),
          isNull(catalogComboComponent.componentVariantId),
        ),
      );
    return rows[0]?.total ?? 0;
  }

  async lockFractionalQuantityForProduct(businessId: string, productId: string): Promise<boolean> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select({ quantity: catalogComboComponent.quantity })
      .from(catalogComboComponent)
      .where(
        and(
          eq(catalogComboComponent.businessId, businessId),
          eq(catalogComboComponent.componentProductId, productId),
        ),
      )
      // The caller already holds the product row `update`; taking the rows in `id`
      // order keeps two writers of the same product from waiting in a cycle.
      .orderBy(asc(catalogComboComponent.id))
      .for('update');
    return rows.some((row) => hasFractionalPart(row.quantity));
  }

  async replace(input: ComboComponentList): Promise<void> {
    const transaction = this.unitOfWork.currentTransaction();
    await transaction
      .delete(catalogComboComponent)
      .where(
        and(
          eq(catalogComboComponent.businessId, input.businessId),
          eq(catalogComboComponent.comboProductId, input.comboProductId),
        ),
      );
    if (input.components.length === 0) {
      return;
    }
    try {
      await transaction.insert(catalogComboComponent).values(
        input.components.map((component) => ({
          businessId: input.businessId,
          comboProductId: input.comboProductId,
          componentProductId: component.productId,
          componentVariantId: component.variantId,
          quantity: component.quantity,
          position: component.position,
        })),
      );
    } catch (error) {
      // The domain refuses a repeated (product, variant) pair already, so this is
      // the index agreeing with it, never the way a request is refused.
      if (isUniqueViolation(error)) {
        throw new DuplicateComboComponentError();
      }
      throw error;
    }
  }
}
