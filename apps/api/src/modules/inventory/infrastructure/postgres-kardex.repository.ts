import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type {
  KardexPage,
  KardexQueryInput,
  KardexRepository,
  KardexRow,
  NewKardexEntry,
} from '../application/ports/kardex.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { inventoryDocument, inventoryKardex } from './inventory.schema';

/**
 * Drizzle adapter of `KardexRepository` (S18, S19).
 *
 * `append` is the only write: the table refuses `UPDATE`, `DELETE` and `TRUNCATE` with a
 * trigger each and the application role holds only `SELECT` and `INSERT`, so the
 * append-only rule is the database's, not the absence of a method.
 *
 * `list` is newest first — `occurred_at`, then `id`, both descending — because that is
 * what a screen shows; it is a **keyset** page (the cursor is the last row the caller
 * received) so a posting that lands while the caller walks the history cannot repeat or
 * skip a row the way an offset page would. It asks for one row more than the limit to
 * know whether there is a next page, and it joins the document for its type, which the
 * contract carries next to the movement.
 */
const columns = {
  id: inventoryKardex.id,
  warehouseId: inventoryKardex.warehouseId,
  productId: inventoryKardex.productId,
  variantId: inventoryKardex.variantId,
  documentId: inventoryKardex.documentId,
  documentType: inventoryDocument.type,
  lineNumber: inventoryKardex.lineNumber,
  quantity: inventoryKardex.quantity,
  unitCost: inventoryKardex.unitCost,
  currency: inventoryKardex.currency,
  layerId: inventoryKardex.layerId,
  uncovered: inventoryKardex.uncovered,
  actorUserId: inventoryKardex.actorUserId,
  occurredAt: inventoryKardex.occurredAt,
};

function variantPredicate(variantId: string | null) {
  return variantId === null
    ? isNull(inventoryKardex.variantId)
    : eq(inventoryKardex.variantId, variantId);
}

export class PostgresKardexRepository implements KardexRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async append(entry: NewKardexEntry): Promise<void> {
    await this.unitOfWork.currentTransaction().insert(inventoryKardex).values({
      businessId: entry.businessId,
      warehouseId: entry.warehouseId,
      productId: entry.productId,
      variantId: entry.variantId,
      documentId: entry.documentId,
      lineNumber: entry.lineNumber,
      layerId: entry.layerId,
      uncovered: entry.uncovered,
      quantity: entry.quantity,
      unitCost: entry.unitCost,
      currency: entry.currency,
      actorUserId: entry.actorUserId,
      occurredAt: entry.occurredAt,
    });
  }

  async listByDocument(businessId: string, documentId: string): Promise<readonly KardexRow[]> {
    return await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(inventoryKardex)
      .innerJoin(
        inventoryDocument,
        and(
          eq(inventoryDocument.businessId, inventoryKardex.businessId),
          eq(inventoryDocument.id, inventoryKardex.documentId),
        ),
      )
      .where(
        and(eq(inventoryKardex.businessId, businessId), eq(inventoryKardex.documentId, documentId)),
      )
      // The order the rows were written in: the line, the covered layers, then the
      // uncovered part the exit could not cover (S21, S23).
      .orderBy(
        asc(inventoryKardex.lineNumber),
        asc(inventoryKardex.uncovered),
        asc(inventoryKardex.id),
      );
  }

  async list(businessId: string, query: KardexQueryInput): Promise<KardexPage> {
    // One row more than the page: its presence is the "there is more" answer.
    const limit = query.limit + 1;
    const cursor = query.cursor;
    const keyset =
      cursor === undefined
        ? undefined
        : sql`(${inventoryKardex.occurredAt}, ${inventoryKardex.id}) < (${cursor.occurredAt}::timestamptz, ${cursor.id}::uuid)`;

    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(inventoryKardex)
      .innerJoin(
        inventoryDocument,
        and(
          eq(inventoryDocument.businessId, inventoryKardex.businessId),
          eq(inventoryDocument.id, inventoryKardex.documentId),
        ),
      )
      .where(
        and(
          eq(inventoryKardex.businessId, businessId),
          query.warehouseId === null || query.warehouseId === undefined
            ? undefined
            : eq(inventoryKardex.warehouseId, query.warehouseId),
          query.productId === null || query.productId === undefined
            ? undefined
            : eq(inventoryKardex.productId, query.productId),
          query.variantId === null || query.variantId === undefined
            ? undefined
            : variantPredicate(query.variantId),
          query.documentId === null || query.documentId === undefined
            ? undefined
            : eq(inventoryKardex.documentId, query.documentId),
          keyset,
        ),
      )
      .orderBy(desc(inventoryKardex.occurredAt), desc(inventoryKardex.id))
      .limit(limit);

    const page = rows.slice(0, query.limit) as readonly KardexRow[];
    const last = page[page.length - 1];
    return {
      entries: page,
      nextCursor:
        rows.length > query.limit && last !== undefined
          ? { occurredAt: last.occurredAt.toISOString(), id: last.id }
          : null,
    };
  }
}
