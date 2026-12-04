import type {
  BarcodeLookupResponse,
  BarcodeSummary,
  CreateBarcodeRequest,
  UnitSummary,
} from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { CatalogActorRepository } from './ports/catalog-actor.repository';
import type { CatalogAuditRepository } from './ports/catalog-audit.repository';
import type { BarcodeRepository } from './ports/barcode.repository';
import type { ProductRepository } from './ports/product.repository';
import type { UnitRepository } from './ports/unit.repository';
import type { CatalogSession } from './catalog-actor';
import { requireCatalogManager, requireCatalogViewer } from './catalog-actor';
import { toBarcodeSummary, toProductSummary, toUnitSummary } from './catalog-views';
import {
  UnknownBarcodeError,
  UnknownProductError,
  UnknownUnitError,
} from '../domain/catalog-errors';
import { assertBarcodeCode } from '../domain/catalog-values';
import type { Clock } from '../domain/ports/clock.port';

/**
 * Barcodes of a product (S11).
 *
 * A product has as many barcodes as it needs, each unique **per business** on the
 * exact code — two codes that differ in case are two codes to a scanner — and each
 * may name the unit it stands for, so a box code sells a box even though stock is
 * counted in the base unit.
 *
 * The lookup is the read a sale performs: it answers the product and the unit the
 * code stands for, and only an **active** code of the session's business is found,
 * so a deactivated code stops selling. Looking a code up needs `viewCatalog`,
 * which every role carries; adding and deactivating need `manageCatalog`.
 *
 * Every change appends its audit row in the same unit, and repeating a
 * deactivation writes nothing (S12).
 */
export const BARCODE_SERVICE = Symbol('BarcodeService');

export interface BarcodeServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly actors: CatalogActorRepository;
  readonly barcodes: BarcodeRepository;
  readonly products: ProductRepository;
  readonly units: UnitRepository;
  readonly audit: CatalogAuditRepository;
  readonly clock: Clock;
}

export class BarcodeService {
  constructor(private readonly deps: BarcodeServiceDependencies) {}

  /** `GET /catalog/products/:productId/barcodes` (S11). */
  async list(session: CatalogSession, productId: string): Promise<readonly BarcodeSummary[]> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireCatalogViewer(this.deps.actors, session);
      const product = await this.deps.products.findInBusiness(productId, actor.businessId);
      if (product === undefined) {
        throw new UnknownProductError();
      }
      const barcodes = await this.deps.barcodes.listForProduct(
        actor.businessId,
        product.product.id,
      );
      return barcodes.map(toBarcodeSummary);
    });
  }

  /** `POST /catalog/products/:productId/barcodes` (S11). */
  async create(
    session: CatalogSession,
    productId: string,
    input: CreateBarcodeRequest,
  ): Promise<BarcodeSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogManager(this.deps.actors, session);
      const product = await this.deps.products.findInBusiness(productId, actor.businessId);
      if (product === undefined) {
        throw new UnknownProductError();
      }
      let unitId: string | null = null;
      if (input.unitId !== null) {
        // `share` first: a factor update of the pair takes the same rows `update`,
        // so the code cannot stand for a factor that changed after it (S9).
        const [unit] = await this.deps.units.lockRows(actor.businessId, [input.unitId], 'share');
        if (unit === undefined) {
          throw new UnknownUnitError();
        }
        unitId = unit.id;
      }
      // S31 arrives with T11: until the create path carries the variant of the
      // code, the nullable column stays `null` even if the body names one, so no
      // unvalidated variant id is ever written. The body is already read as a
      // reference, so the shape of the request does not change again.
      const created = await this.deps.barcodes.create({
        businessId: actor.businessId,
        productId: product.product.id,
        code: assertBarcodeCode(input.code),
        unitId,
      });
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'barcode_created',
        actorUserId: actor.id,
        targetKind: 'barcode',
        targetId: created.id,
        oldValues: null,
        newValues: {
          code: created.code,
          productId: created.productId,
          unitId: created.unitId,
        },
        occurredAt: now,
      });
      return toBarcodeSummary(created);
    });
  }

  /** `GET /catalog/barcodes/:barcodeId` (S11). */
  async get(session: CatalogSession, barcodeId: string): Promise<BarcodeSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireCatalogViewer(this.deps.actors, session);
      const barcode = await this.deps.barcodes.findInBusiness(barcodeId, actor.businessId);
      if (barcode === undefined) {
        throw new UnknownBarcodeError();
      }
      return toBarcodeSummary(barcode);
    });
  }

  /** `POST /catalog/barcodes/:barcodeId/deactivate` (S11). */
  async deactivate(session: CatalogSession, barcodeId: string): Promise<BarcodeSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogManager(this.deps.actors, session);
      const current = await this.deps.barcodes.findInBusiness(barcodeId, actor.businessId);
      if (current === undefined) {
        throw new UnknownBarcodeError();
      }
      if (!current.isActive) {
        return toBarcodeSummary(current);
      }
      const updated = await this.deps.barcodes.setActive({
        id: current.id,
        businessId: actor.businessId,
        isActive: false,
      });
      if (updated === undefined) {
        throw new UnknownBarcodeError();
      }
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'barcode_deactivated',
        actorUserId: actor.id,
        targetKind: 'barcode',
        targetId: updated.id,
        oldValues: { isActive: true },
        newValues: { isActive: false },
        occurredAt: now,
      });
      return toBarcodeSummary(updated);
    });
  }

  /** `GET /catalog/barcodes/lookup?code=…`: what a sale needs (S11). */
  async lookup(session: CatalogSession, code: string): Promise<BarcodeLookupResponse> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireCatalogViewer(this.deps.actors, session);
      const barcode = await this.deps.barcodes.findByCode(actor.businessId, code);
      if (barcode === undefined) {
        throw new UnknownBarcodeError();
      }
      const product = await this.deps.products.findInBusiness(barcode.productId, actor.businessId);
      if (product === undefined) {
        throw new UnknownProductError();
      }
      // `null` means the code stands for the base unit of the product (S11).
      let unit: UnitSummary | null = null;
      if (barcode.unitId !== null) {
        const row = await this.deps.units.findInBusiness(barcode.unitId, actor.businessId);
        unit = row === undefined ? null : toUnitSummary(row);
      }
      return { product: toProductSummary(product), variant: null, unit };
    });
  }
}
