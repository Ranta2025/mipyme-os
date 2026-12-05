import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { InventoryDocumentType } from '@mipyme-os/contracts';
import type {
  InventoryDocumentRepository,
  NewStockDocument,
  NewStockDocumentLine,
  StockDocumentCostRow,
  StockDocumentDetailRow,
  StockDocumentPage,
  StockDocumentQuery,
  StockDocumentRow,
} from '../application/ports/inventory-document.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { postgresErrorCode } from '../../../platform/database/postgres-errors';
import { DocumentAlreadyReversedError } from '../domain/inventory-errors';
import {
  inventoryDocument,
  inventoryDocumentCounter,
  inventoryDocumentLine,
  inventoryKardex,
} from './inventory.schema';

/**
 * Drizzle adapter of `InventoryDocumentRepository` (S21).
 *
 * `lockCounter` is the serialisation point of the numbering: it creates the counter row
 * of the `(business, type)` pair at zero when the business posts its first document of
 * that type (`ON CONFLICT DO NOTHING`), then locks it `FOR UPDATE` and returns the last
 * number handed out. Two concurrent receipts therefore get 1 and 2 instead of both
 * getting 1, and the unique index on `(business_id, type, number)` is the database's own
 * guarantee if a future writer forgets the counter.
 *
 * `insertDocument` and `insertLines` only insert: the migration refuses `UPDATE` and
 * `DELETE` on both tables with triggers and the application role has no such privilege,
 * so a posting cannot be edited afterwards — a mistake is corrected by a reversal (T18).
 *
 * The reads carry `lineCount` from a correlated subquery, which is what the contract's
 * summary shows without a second request, and the list is a newest-first keyset page
 * over `(occurred_at, id)`.
 */
const documentColumns = {
  id: inventoryDocument.id,
  businessId: inventoryDocument.businessId,
  type: inventoryDocument.type,
  number: inventoryDocument.number,
  warehouseId: inventoryDocument.warehouseId,
  reason: inventoryDocument.reason,
  actorUserId: inventoryDocument.actorUserId,
  occurredAt: inventoryDocument.occurredAt,
  status: inventoryDocument.status,
  reversesDocumentId: inventoryDocument.reversesDocumentId,
};

const lineColumns = {
  lineNumber: inventoryDocumentLine.lineNumber,
  productId: inventoryDocumentLine.productId,
  variantId: inventoryDocumentLine.variantId,
  quantity: inventoryDocumentLine.quantity,
  unitCost: inventoryDocumentLine.unitCost,
  currency: inventoryDocumentLine.currency,
};

export class PostgresInventoryDocumentRepository implements InventoryDocumentRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async lockCounter(businessId: string, type: InventoryDocumentType): Promise<number> {
    const transaction = this.unitOfWork.currentTransaction();
    await transaction
      .insert(inventoryDocumentCounter)
      .values({ businessId, type, lastNumber: 0 })
      .onConflictDoNothing();
    const rows = await transaction
      .select({ lastNumber: inventoryDocumentCounter.lastNumber })
      .from(inventoryDocumentCounter)
      .where(
        and(
          eq(inventoryDocumentCounter.businessId, businessId),
          eq(inventoryDocumentCounter.type, type),
        ),
      )
      // S21: the lock that makes two concurrent postings of one type consecutive.
      .for('update');
    const row = rows[0];
    if (row === undefined) {
      throw new Error('La fila del contador de documentos no existe después de crearla.');
    }
    return row.lastNumber;
  }

  async insertDocument(input: NewStockDocument): Promise<StockDocumentRow> {
    const transaction = this.unitOfWork.currentTransaction();
    let rows: Omit<StockDocumentRow, 'lineCount'>[];
    try {
      rows = await transaction
        .insert(inventoryDocument)
        .values({
          businessId: input.businessId,
          type: input.type,
          number: input.number,
          warehouseId: input.warehouseId,
          reason: input.reason,
          actorUserId: input.actorUserId,
          occurredAt: input.occurredAt,
          reversesDocumentId: input.reversesDocumentId ?? null,
        })
        .returning(documentColumns);
    } catch (error) {
      // S21: `inventory_document_reverses_unique` allows one reversal per document.
      // The document row lock of the reversal already serialised the writers, so this
      // is the database's own last word and the loser answers the `409` of the contract.
      if (input.reversesDocumentId !== null && input.reversesDocumentId !== undefined) {
        if (postgresErrorCode(error) === '23505') {
          throw new DocumentAlreadyReversedError();
        }
      }
      throw error;
    }
    const row = rows[0];
    if (row === undefined) {
      throw new Error('La inserción del documento no devolvió ninguna fila.');
    }
    // S21: the counter the posting locked says now the number it handed out, in this same
    // unit of work, so the next posting reads it and takes the next one. The row exists
    // because `lockCounter` created or locked it.
    const advanced = await transaction
      .update(inventoryDocumentCounter)
      .set({ lastNumber: input.number })
      .where(
        and(
          eq(inventoryDocumentCounter.businessId, input.businessId),
          eq(inventoryDocumentCounter.type, input.type),
        ),
      )
      .returning({ lastNumber: inventoryDocumentCounter.lastNumber });
    if (advanced[0]?.lastNumber !== input.number) {
      throw new Error('El contador de documentos no existe al numerar el documento.');
    }
    // Its lines arrive after this statement; the use case answers with their count.
    return { ...row, lineCount: 0 };
  }

  async insertLines(lines: readonly NewStockDocumentLine[]): Promise<void> {
    if (lines.length === 0) {
      return;
    }
    await this.unitOfWork
      .currentTransaction()
      .insert(inventoryDocumentLine)
      .values(
        lines.map((line) => ({
          businessId: line.businessId,
          documentId: line.documentId,
          lineNumber: line.lineNumber,
          productId: line.productId,
          variantId: line.variantId,
          quantity: line.quantity,
          unitCost: line.unitCost,
          currency: line.currency,
        })),
      );
  }

  async findDetail(
    documentId: string,
    businessId: string,
  ): Promise<StockDocumentDetailRow | undefined> {
    const transaction = this.unitOfWork.currentTransaction();
    const documents = await transaction
      .select(documentColumns)
      .from(inventoryDocument)
      .where(
        and(eq(inventoryDocument.id, documentId), eq(inventoryDocument.businessId, businessId)),
      )
      .limit(1);
    const document = documents[0];
    if (document === undefined) {
      return undefined;
    }
    const lines = await transaction
      .select(lineColumns)
      .from(inventoryDocumentLine)
      .where(
        and(
          eq(inventoryDocumentLine.businessId, businessId),
          eq(inventoryDocumentLine.documentId, documentId),
        ),
      )
      .orderBy(inventoryDocumentLine.lineNumber);
    return {
      document: { ...document, lineCount: lines.length },
      lines,
      costs: await this.costsOf(documentId, businessId),
    };
  }

  /**
   * What the document cost, per currency (S19).
   *
   * It is the sum of `|quantity| * unit_cost` of its kardex rows grouped by currency:
   * an entry reports what its layers are worth, an exit what the layers it consumed
   * cost, and a reversal the same amount the original moved. Two currencies are never
   * added together, so the answer is a list and not a single total.
   */
  private async costsOf(
    documentId: string,
    businessId: string,
  ): Promise<readonly StockDocumentCostRow[]> {
    return await this.unitOfWork
      .currentTransaction()
      .select({
        currency: inventoryKardex.currency,
        amount: sql<string>`sum(abs(${inventoryKardex.quantity}) * ${inventoryKardex.unitCost})`,
      })
      .from(inventoryKardex)
      .where(
        and(eq(inventoryKardex.businessId, businessId), eq(inventoryKardex.documentId, documentId)),
      )
      .groupBy(inventoryKardex.currency)
      .orderBy(asc(inventoryKardex.currency));
  }

  async lockInBusiness(
    documentId: string,
    businessId: string,
  ): Promise<StockDocumentRow | undefined> {
    const transaction = this.unitOfWork.currentTransaction();
    // S21: the append-only table cannot be locked `FOR UPDATE` (the role has no UPDATE
    // privilege on it), so the correction scope is an advisory transaction lock. Two
    // reversals of one document wait for each other here.
    await transaction.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`inventory_document:${businessId}:${documentId}`}, 0))`,
    );
    const rows = await transaction
      .select(documentColumns)
      .from(inventoryDocument)
      .where(
        and(eq(inventoryDocument.id, documentId), eq(inventoryDocument.businessId, businessId)),
      )
      .limit(1);
    const row = rows[0];
    if (row === undefined) {
      return undefined;
    }
    const counts = await transaction
      .select({ lineCount: sql<number>`count(*)::int` })
      .from(inventoryDocumentLine)
      .where(
        and(
          eq(inventoryDocumentLine.businessId, businessId),
          eq(inventoryDocumentLine.documentId, documentId),
        ),
      );
    return { ...row, lineCount: counts[0]?.lineCount ?? 0 };
  }

  async findReversalOf(
    documentId: string,
    businessId: string,
  ): Promise<StockDocumentRow | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(documentColumns)
      .from(inventoryDocument)
      .where(
        and(
          eq(inventoryDocument.businessId, businessId),
          eq(inventoryDocument.reversesDocumentId, documentId),
        ),
      )
      .limit(1);
    const row = rows[0];
    return row === undefined ? undefined : { ...row, lineCount: 0 };
  }

  async list(businessId: string, query: StockDocumentQuery): Promise<StockDocumentPage> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(documentColumns)
      .from(inventoryDocument)
      .where(
        and(
          eq(inventoryDocument.businessId, businessId),
          query.warehouseId === null || query.warehouseId === undefined
            ? undefined
            : eq(inventoryDocument.warehouseId, query.warehouseId),
          query.type === null || query.type === undefined
            ? undefined
            : eq(inventoryDocument.type, query.type),
        ),
      )
      .orderBy(desc(inventoryDocument.occurredAt), desc(inventoryDocument.id))
      .limit(query.limit);

    const ids = rows.map((row) => row.id);
    const counts =
      ids.length === 0
        ? []
        : await this.unitOfWork
            .currentTransaction()
            .select({
              documentId: inventoryDocumentLine.documentId,
              lineCount: sql<number>`count(*)::int`,
            })
            .from(inventoryDocumentLine)
            .where(
              and(
                eq(inventoryDocumentLine.businessId, businessId),
                inArray(inventoryDocumentLine.documentId, ids),
              ),
            )
            .groupBy(inventoryDocumentLine.documentId);
    const countOf = new Map(counts.map((count) => [count.documentId, count.lineCount]));
    return {
      documents: rows.map((row) => ({ ...row, lineCount: countOf.get(row.id) ?? 0 })),
    };
  }
}
