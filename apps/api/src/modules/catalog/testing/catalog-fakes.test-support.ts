import { randomUUID } from 'node:crypto';
import type { UserRole } from '@mipyme-os/contracts';
import { UnitOfWork } from '../../../kernel/unit-of-work';
import type {
  CatalogActor,
  CatalogActorRepository,
} from '../application/ports/catalog-actor.repository';
import type {
  CatalogAuditRepository,
  NewCatalogAuditEntry,
} from '../application/ports/catalog-audit.repository';
import type {
  BarcodeActiveChange,
  BarcodeRepository,
  NewBarcode,
} from '../application/ports/barcode.repository';
import type {
  CategoryActiveChange,
  CategoryEdit,
  CategoryRepository,
  NewCategory,
} from '../application/ports/category.repository';
import type {
  NewProduct,
  ProductActiveChange,
  ProductEdit,
  ProductListInput,
  ProductLockStrength,
  ProductPage,
  ProductRepository,
  ProductWithUnit,
} from '../application/ports/product.repository';
import type {
  ComboComponentList,
  ComboComponentView,
  ComboRepository,
} from '../application/ports/combo.repository';
import type {
  NewUnit,
  NewUnitConversion,
  UnitActiveChange,
  UnitConversionFactorChange,
  UnitEdit,
  UnitLockStrength,
  UnitRepository,
} from '../application/ports/unit.repository';
import type {
  NewVariant,
  VariantActiveChange,
  VariantEdit,
  VariantLockStrength,
  VariantReference,
  VariantRepository,
  VariantRowsReference,
} from '../application/ports/variant.repository';
import type {
  Barcode,
  Category,
  ComboComponent,
  Product,
  Unit,
  UnitConversion,
  Variant,
} from '../domain/catalog-types';
import {
  DuplicateBarcodeError,
  DuplicateCategoryNameError,
  DuplicateSkuError,
  DuplicateUnitConversionError,
  DuplicateUnitError,
  DuplicateVariantCombinationError,
} from '../domain/catalog-errors';
import { variantAttributesKey } from '../domain/variant';
import { hasFractionalPart } from '../domain/quantity';
import type { Clock } from '../domain/ports/clock.port';

/**
 * In-memory adapters for the catalog use case tests: no Nest container, no
 * PostgreSQL, no Docker.
 *
 * They enforce the same rules the database enforces — the case-insensitive SKU,
 * sibling category name, unit name and symbol, the exact barcode code, the
 * conversion pair and the product's base unit — so a use case test that passes
 * here is not passing because the fake forgot a rule. The fake unit of work
 * snapshots the store, so a test can assert that a rejected unit leaves no row
 * behind, exactly like the PostgreSQL adapter rolls it back.
 *
 * The real adapters are proven separately by the integration suite; these fakes
 * only prove the use case rules.
 */

/** Closed set of the tables a use case touches, with rollback semantics. */
export class FakeCatalogStore {
  categories: Category[] = [];
  units: Unit[] = [];
  conversions: UnitConversion[] = [];
  products: Product[] = [];
  variants: Variant[] = [];
  barcodes: Barcode[] = [];
  comboComponents: ComboComponent[] = [];
  audit: NewCatalogAuditEntry[] = [];
  actors: CatalogActor[] = [];

  snapshot(): {
    readonly categories: readonly Category[];
    readonly units: readonly Unit[];
    readonly conversions: readonly UnitConversion[];
    readonly products: readonly Product[];
    readonly variants: readonly Variant[];
    readonly barcodes: readonly Barcode[];
    readonly comboComponents: readonly ComboComponent[];
    readonly audit: readonly NewCatalogAuditEntry[];
  } {
    return {
      categories: [...this.categories],
      units: [...this.units],
      conversions: [...this.conversions],
      products: [...this.products],
      variants: [...this.variants],
      barcodes: [...this.barcodes],
      comboComponents: [...this.comboComponents],
      audit: [...this.audit],
    };
  }

  restore(snapshot: ReturnType<FakeCatalogStore['snapshot']>): void {
    this.categories = [...snapshot.categories];
    this.units = [...snapshot.units];
    this.conversions = [...snapshot.conversions];
    this.products = [...snapshot.products];
    this.variants = [...snapshot.variants];
    this.barcodes = [...snapshot.barcodes];
    this.comboComponents = [...snapshot.comboComponents];
    this.audit = [...snapshot.audit];
  }
}

/** The kernel port with commit (resolve) and rollback (reject) semantics. */
export class FakeUnitOfWork extends UnitOfWork {
  runs = 0;
  commits = 0;
  rollbacks = 0;

  constructor(private readonly store: FakeCatalogStore) {
    super();
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    this.runs += 1;
    const snapshot = this.store.snapshot();
    try {
      const value = await work();
      this.commits += 1;
      return value;
    } catch (error) {
      this.rollbacks += 1;
      this.store.restore(snapshot);
      throw error;
    }
  }
}

export class FakeClock implements Clock {
  constructor(private current: Date = new Date('2026-12-03T10:00:00.000Z')) {}

  now(): Date {
    return new Date(this.current);
  }

  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

export class FakeCatalogActorRepository implements CatalogActorRepository {
  readonly locked: string[] = [];

  constructor(private readonly store: FakeCatalogStore) {}

  findInBusiness(userId: string, businessId: string): Promise<CatalogActor | undefined> {
    return Promise.resolve(
      this.store.actors.find((actor) => actor.id === userId && actor.businessId === businessId),
    );
  }

  lockInBusiness(userId: string, businessId: string): Promise<CatalogActor | undefined> {
    this.locked.push(userId);
    return this.findInBusiness(userId, businessId);
  }
}

export class FakeCatalogAuditRepository implements CatalogAuditRepository {
  constructor(private readonly store: FakeCatalogStore) {}

  append(entry: NewCatalogAuditEntry): Promise<void> {
    this.store.audit.push(entry);
    return Promise.resolve();
  }
}

function sameName(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

export class FakeCategoryRepository implements CategoryRepository {
  constructor(private readonly store: FakeCatalogStore) {}

  listAll(businessId: string): Promise<readonly Category[]> {
    return Promise.resolve(
      this.store.categories
        .filter((category) => category.businessId === businessId)
        .sort(
          (left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id),
        ),
    );
  }

  lockAllInBusiness(businessId: string): Promise<readonly Category[]> {
    return Promise.resolve(
      this.store.categories
        .filter((category) => category.businessId === businessId)
        .sort((left, right) => left.id.localeCompare(right.id)),
    );
  }

  findInBusiness(id: string, businessId: string): Promise<Category | undefined> {
    return Promise.resolve(
      this.store.categories.find(
        (category) => category.id === id && category.businessId === businessId,
      ),
    );
  }

  create(input: NewCategory): Promise<Category> {
    this.assertSiblingName(input.businessId, input.parentId, input.name);
    const category: Category = {
      id: randomUUID(),
      businessId: input.businessId,
      name: input.name,
      parentId: input.parentId,
      isActive: true,
    };
    this.store.categories.push(category);
    return Promise.resolve(category);
  }

  update(input: CategoryEdit): Promise<Category | undefined> {
    const category = this.store.categories.find(
      (row) => row.id === input.id && row.businessId === input.businessId,
    );
    if (category === undefined) {
      return Promise.resolve(undefined);
    }
    try {
      this.assertSiblingName(input.businessId, input.parentId, input.name, input.id);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    const updated: Category = { ...category, name: input.name, parentId: input.parentId };
    this.store.categories = this.store.categories.map((row) =>
      row.id === updated.id ? updated : row,
    );
    return Promise.resolve(updated);
  }

  setActive(input: CategoryActiveChange): Promise<Category | undefined> {
    const category = this.store.categories.find(
      (row) => row.id === input.id && row.businessId === input.businessId,
    );
    if (category === undefined) {
      return Promise.resolve(undefined);
    }
    const updated: Category = { ...category, isActive: input.isActive };
    this.store.categories = this.store.categories.map((row) =>
      row.id === updated.id ? updated : row,
    );
    return Promise.resolve(updated);
  }

  private assertSiblingName(
    businessId: string,
    parentId: string | null,
    name: string,
    exceptId?: string,
  ): void {
    const clash = this.store.categories.some(
      (category) =>
        category.businessId === businessId &&
        category.parentId === parentId &&
        category.id !== exceptId &&
        sameName(category.name, name),
    );
    if (clash) {
      throw new DuplicateCategoryNameError();
    }
  }
}

export class FakeUnitRepository implements UnitRepository {
  readonly locked: {
    businessId: string;
    unitIds: readonly string[];
    strength: UnitLockStrength;
  }[] = [];

  constructor(private readonly store: FakeCatalogStore) {}

  list(businessId: string): Promise<readonly Unit[]> {
    return Promise.resolve(
      this.store.units
        .filter((unit) => unit.businessId === businessId)
        .sort(
          (left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id),
        ),
    );
  }

  findInBusiness(id: string, businessId: string): Promise<Unit | undefined> {
    return Promise.resolve(
      this.store.units.find((unit) => unit.id === id && unit.businessId === businessId),
    );
  }

  lockRows(
    businessId: string,
    unitIds: readonly string[],
    strength: UnitLockStrength,
  ): Promise<readonly Unit[]> {
    this.locked.push({ businessId, unitIds: [...unitIds], strength });
    const ids = [...unitIds].sort();
    return Promise.resolve(
      this.store.units
        .filter((unit) => unit.businessId === businessId && ids.includes(unit.id))
        .sort((left, right) => left.id.localeCompare(right.id)),
    );
  }

  create(input: NewUnit): Promise<Unit> {
    try {
      this.assertFree(input.businessId, input.name, input.symbol);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    const unit: Unit = {
      id: randomUUID(),
      businessId: input.businessId,
      name: input.name,
      symbol: input.symbol,
      isActive: true,
    };
    this.store.units.push(unit);
    return Promise.resolve(unit);
  }

  update(input: UnitEdit): Promise<Unit | undefined> {
    const unit = this.store.units.find(
      (row) => row.id === input.id && row.businessId === input.businessId,
    );
    if (unit === undefined) {
      return Promise.resolve(undefined);
    }
    try {
      this.assertFree(input.businessId, input.name, input.symbol, input.id);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    const updated: Unit = { ...unit, name: input.name, symbol: input.symbol };
    this.store.units = this.store.units.map((row) => (row.id === updated.id ? updated : row));
    return Promise.resolve(updated);
  }

  setActive(input: UnitActiveChange): Promise<Unit | undefined> {
    const unit = this.store.units.find(
      (row) => row.id === input.id && row.businessId === input.businessId,
    );
    if (unit === undefined) {
      return Promise.resolve(undefined);
    }
    const updated: Unit = { ...unit, isActive: input.isActive };
    this.store.units = this.store.units.map((row) => (row.id === updated.id ? updated : row));
    return Promise.resolve(updated);
  }

  listConversions(businessId: string, fromUnitId: string): Promise<readonly UnitConversion[]> {
    return Promise.resolve(
      this.store.conversions.filter(
        (conversion) =>
          conversion.businessId === businessId && conversion.fromUnitId === fromUnitId,
      ),
    );
  }

  findConversionInBusiness(id: string, businessId: string): Promise<UnitConversion | undefined> {
    return Promise.resolve(
      this.store.conversions.find(
        (conversion) => conversion.id === id && conversion.businessId === businessId,
      ),
    );
  }

  createConversion(input: NewUnitConversion): Promise<UnitConversion> {
    const clash = this.store.conversions.some(
      (conversion) =>
        conversion.businessId === input.businessId &&
        conversion.fromUnitId === input.fromUnitId &&
        conversion.toUnitId === input.toUnitId,
    );
    if (clash) {
      return Promise.reject(new DuplicateUnitConversionError());
    }
    const conversion: UnitConversion = { id: randomUUID(), ...input };
    this.store.conversions.push(conversion);
    return Promise.resolve(conversion);
  }

  updateConversionFactor(input: UnitConversionFactorChange): Promise<UnitConversion | undefined> {
    const conversion = this.store.conversions.find(
      (row) => row.id === input.id && row.businessId === input.businessId,
    );
    if (conversion === undefined) {
      return Promise.resolve(undefined);
    }
    const updated: UnitConversion = { ...conversion, factor: input.factor };
    this.store.conversions = this.store.conversions.map((row) =>
      row.id === updated.id ? updated : row,
    );
    return Promise.resolve(updated);
  }

  isConversionInUse(businessId: string, fromUnitId: string, toUnitId: string): Promise<boolean> {
    const pair = [fromUnitId, toUnitId];
    const productUses = this.store.products.some(
      (product) => product.businessId === businessId && pair.includes(product.baseUnitId),
    );
    const barcodeUses = this.store.barcodes.some(
      (barcode) =>
        barcode.businessId === businessId &&
        barcode.unitId !== null &&
        pair.includes(barcode.unitId),
    );
    return Promise.resolve(productUses || barcodeUses);
  }

  private assertFree(businessId: string, name: string, symbol: string, exceptId?: string): void {
    const clash = this.store.units.some(
      (unit) =>
        unit.businessId === businessId &&
        unit.id !== exceptId &&
        (sameName(unit.name, name) || sameName(unit.symbol, symbol)),
    );
    if (clash) {
      throw new DuplicateUnitError();
    }
  }
}

export class FakeProductRepository implements ProductRepository {
  readonly locked: string[] = [];
  readonly lockedRows: {
    businessId: string;
    productIds: readonly string[];
    strength: ProductLockStrength;
  }[] = [];

  constructor(private readonly store: FakeCatalogStore) {}

  list(businessId: string, input: ProductListInput): Promise<ProductPage> {
    const cursor = input.cursor;
    const ordered = this.store.products
      .filter((product) => product.businessId === businessId)
      .sort(
        (left, right) =>
          left.name.toLowerCase().localeCompare(right.name.toLowerCase()) ||
          left.id.localeCompare(right.id),
      )
      .filter((product) => {
        if (cursor === undefined) {
          return true;
        }
        // The keyset compares the lower-cased name, which is what the index orders by.
        const name = product.name.toLowerCase();
        const nameKey = cursor.name.toLowerCase();
        return name > nameKey || (name === nameKey && product.id > cursor.id);
      });
    const page = ordered.slice(0, input.limit);
    const last = page[page.length - 1];
    return Promise.resolve({
      products: page.map((product) => this.withUnit(product)),
      nextCursor:
        ordered.length > input.limit && last !== undefined
          ? { name: last.name, id: last.id }
          : null,
    });
  }

  findInBusiness(id: string, businessId: string): Promise<ProductWithUnit | undefined> {
    const product = this.store.products.find(
      (row) => row.id === id && row.businessId === businessId,
    );
    return Promise.resolve(product === undefined ? undefined : this.withUnit(product));
  }

  lockInBusiness(id: string, businessId: string): Promise<ProductWithUnit | undefined> {
    this.locked.push(id);
    return this.findInBusiness(id, businessId);
  }

  lockRows(
    businessId: string,
    productIds: readonly string[],
    strength: ProductLockStrength,
  ): Promise<readonly Product[]> {
    this.lockedRows.push({ businessId, productIds: [...productIds], strength });
    const ids = [...productIds].sort();
    return Promise.resolve(
      this.store.products
        .filter((product) => product.businessId === businessId && ids.includes(product.id))
        .sort((left, right) => left.id.localeCompare(right.id)),
    );
  }

  create(input: NewProduct): Promise<ProductWithUnit> {
    try {
      this.assertSku(input.businessId, input.sku);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    const product: Product = {
      id: randomUUID(),
      businessId: input.businessId,
      sku: input.sku,
      name: input.name,
      categoryId: input.categoryId,
      baseUnitId: input.baseUnitId,
      type: input.type,
      trackingMode: input.trackingMode ?? 'none',
      soldByWeight: input.soldByWeight,
      isActive: true,
    };
    this.store.products.push(product);
    return Promise.resolve(this.withUnit(product));
  }

  update(input: ProductEdit): Promise<ProductWithUnit | undefined> {
    const product = this.store.products.find(
      (row) => row.id === input.id && row.businessId === input.businessId,
    );
    if (product === undefined) {
      return Promise.resolve(undefined);
    }
    try {
      this.assertSku(input.businessId, input.sku, input.id);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    const updated: Product = {
      ...product,
      sku: input.sku,
      name: input.name,
      categoryId: input.categoryId,
      baseUnitId: input.baseUnitId,
      soldByWeight: input.soldByWeight,
    };
    this.store.products = this.store.products.map((row) => (row.id === updated.id ? updated : row));
    return Promise.resolve(this.withUnit(updated));
  }

  setActive(input: ProductActiveChange): Promise<ProductWithUnit | undefined> {
    const product = this.store.products.find(
      (row) => row.id === input.id && row.businessId === input.businessId,
    );
    if (product === undefined) {
      return Promise.resolve(undefined);
    }
    const updated: Product = { ...product, isActive: input.isActive };
    this.store.products = this.store.products.map((row) => (row.id === updated.id ? updated : row));
    return Promise.resolve(this.withUnit(updated));
  }

  private withUnit(product: Product): ProductWithUnit {
    const baseUnit = this.store.units.find(
      (unit) => unit.id === product.baseUnitId && unit.businessId === product.businessId,
    );
    if (baseUnit === undefined) {
      throw new Error('el producto apunta a una unidad que la tienda de prueba no tiene');
    }
    return { product, baseUnit };
  }

  private assertSku(businessId: string, sku: string, exceptId?: string): void {
    // S30: variants share one SKU namespace with the products of the business, so
    // the fake checks both tables exactly like the trigger of migration 0007.
    const clash =
      this.store.products.some(
        (product) =>
          product.businessId === businessId &&
          product.id !== exceptId &&
          sameName(product.sku, sku),
      ) ||
      this.store.variants.some(
        (variant) => variant.businessId === businessId && sameName(variant.sku, sku),
      );
    if (clash) {
      throw new DuplicateSkuError();
    }
  }
}

export class FakeVariantRepository implements VariantRepository {
  readonly locked: string[] = [];
  readonly referenced: VariantReference[] = [];
  readonly lockedRows: {
    businessId: string;
    ids: readonly string[];
    strength: VariantLockStrength;
  }[] = [];

  constructor(private readonly store: FakeCatalogStore) {}

  listForProduct(businessId: string, productId: string): Promise<readonly Variant[]> {
    return Promise.resolve(
      this.store.variants
        .filter((variant) => variant.businessId === businessId && variant.productId === productId)
        .sort(
          (left, right) =>
            left.name.toLowerCase().localeCompare(right.name.toLowerCase()) ||
            left.id.localeCompare(right.id),
        ),
    );
  }

  findInBusiness(id: string, businessId: string): Promise<Variant | undefined> {
    return Promise.resolve(
      this.store.variants.find((variant) => variant.id === id && variant.businessId === businessId),
    );
  }

  lockInBusiness(id: string, businessId: string): Promise<Variant | undefined> {
    this.locked.push(id);
    return this.findInBusiness(id, businessId);
  }

  lockInProduct(input: VariantReference): Promise<Variant | undefined> {
    this.referenced.push(input);
    this.locked.push(input.id);
    return Promise.resolve(
      this.store.variants.find(
        (variant) =>
          variant.id === input.id &&
          variant.businessId === input.businessId &&
          variant.productId === input.productId,
      ),
    );
  }

  lockRows(input: VariantRowsReference): Promise<readonly Variant[]> {
    this.lockedRows.push({
      businessId: input.businessId,
      ids: [...input.ids],
      strength: input.strength,
    });
    const ids = [...input.ids].sort();
    return Promise.resolve(
      this.store.variants
        .filter((variant) => variant.businessId === input.businessId && ids.includes(variant.id))
        .sort((left, right) => left.id.localeCompare(right.id)),
    );
  }

  countForProduct(businessId: string, productId: string): Promise<number> {
    return Promise.resolve(
      this.store.variants.filter(
        (variant) => variant.businessId === businessId && variant.productId === productId,
      ).length,
    );
  }

  countByProduct(
    businessId: string,
    productIds: readonly string[],
  ): Promise<ReadonlyMap<string, number>> {
    const counts = new Map<string, number>();
    for (const productId of productIds) {
      const total = this.store.variants.filter(
        (variant) => variant.businessId === businessId && variant.productId === productId,
      ).length;
      // A product with no variants is absent from the map, like the adapter's.
      if (total > 0) {
        counts.set(productId, total);
      }
    }
    return Promise.resolve(counts);
  }

  create(input: NewVariant): Promise<Variant> {
    try {
      this.assertFree(input.businessId, input.productId, input.sku, input.attributesKey);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    const variant: Variant = {
      id: randomUUID(),
      businessId: input.businessId,
      productId: input.productId,
      sku: input.sku,
      name: input.name,
      attributes: { ...input.attributes },
      attributesKey: input.attributesKey,
      isActive: true,
    };
    this.store.variants.push(variant);
    return Promise.resolve(variant);
  }

  update(input: VariantEdit): Promise<Variant | undefined> {
    const variant = this.store.variants.find(
      (row) => row.id === input.id && row.businessId === input.businessId,
    );
    if (variant === undefined) {
      return Promise.resolve(undefined);
    }
    try {
      this.assertFree(
        input.businessId,
        variant.productId,
        input.sku,
        input.attributesKey,
        input.id,
      );
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    const updated: Variant = {
      ...variant,
      sku: input.sku,
      name: input.name,
      attributes: { ...input.attributes },
      attributesKey: input.attributesKey,
    };
    this.store.variants = this.store.variants.map((row) => (row.id === updated.id ? updated : row));
    return Promise.resolve(updated);
  }

  setActive(input: VariantActiveChange): Promise<Variant | undefined> {
    const variant = this.store.variants.find(
      (row) => row.id === input.id && row.businessId === input.businessId,
    );
    if (variant === undefined) {
      return Promise.resolve(undefined);
    }
    const updated: Variant = { ...variant, isActive: input.isActive };
    this.store.variants = this.store.variants.map((row) => (row.id === updated.id ? updated : row));
    return Promise.resolve(updated);
  }

  private assertFree(
    businessId: string,
    productId: string,
    sku: string,
    attributesKey: string,
    exceptId?: string,
  ): void {
    const skuTaken =
      this.store.products.some(
        (product) => product.businessId === businessId && sameName(product.sku, sku),
      ) ||
      this.store.variants.some(
        (variant) =>
          variant.businessId === businessId &&
          variant.id !== exceptId &&
          sameName(variant.sku, sku),
      );
    if (skuTaken) {
      throw new DuplicateSkuError();
    }
    const combinationTaken = this.store.variants.some(
      (variant) =>
        variant.businessId === businessId &&
        variant.productId === productId &&
        variant.id !== exceptId &&
        variantAttributesKey(variant.attributes) === attributesKey,
    );
    if (combinationTaken) {
      throw new DuplicateVariantCombinationError();
    }
  }
}

export class FakeBarcodeRepository implements BarcodeRepository {
  constructor(private readonly store: FakeCatalogStore) {}

  listForProduct(businessId: string, productId: string): Promise<readonly Barcode[]> {
    return Promise.resolve(
      this.store.barcodes
        .filter((barcode) => barcode.businessId === businessId && barcode.productId === productId)
        .sort((left, right) => left.code.localeCompare(right.code)),
    );
  }

  findInBusiness(id: string, businessId: string): Promise<Barcode | undefined> {
    return Promise.resolve(
      this.store.barcodes.find((barcode) => barcode.id === id && barcode.businessId === businessId),
    );
  }

  findByCode(businessId: string, code: string): Promise<Barcode | undefined> {
    return Promise.resolve(
      this.store.barcodes.find(
        (barcode) => barcode.businessId === businessId && barcode.code === code && barcode.isActive,
      ),
    );
  }

  countActiveWithoutVariant(businessId: string, productId: string): Promise<number> {
    return Promise.resolve(
      this.store.barcodes.filter(
        (barcode) =>
          barcode.businessId === businessId &&
          barcode.productId === productId &&
          barcode.isActive &&
          barcode.variantId === null,
      ).length,
    );
  }

  create(input: NewBarcode): Promise<Barcode> {
    const clash = this.store.barcodes.some(
      (barcode) => barcode.businessId === input.businessId && barcode.code === input.code,
    );
    if (clash) {
      return Promise.reject(new DuplicateBarcodeError());
    }
    const barcode: Barcode = { id: randomUUID(), isActive: true, ...input };
    this.store.barcodes.push(barcode);
    return Promise.resolve(barcode);
  }

  setActive(input: BarcodeActiveChange): Promise<Barcode | undefined> {
    const barcode = this.store.barcodes.find(
      (row) => row.id === input.id && row.businessId === input.businessId,
    );
    if (barcode === undefined) {
      return Promise.resolve(undefined);
    }
    const updated: Barcode = { ...barcode, isActive: input.isActive };
    this.store.barcodes = this.store.barcodes.map((row) => (row.id === updated.id ? updated : row));
    return Promise.resolve(updated);
  }
}

/**
 * The component list of a combo (S32, S33).
 *
 * The list is replaced as a whole, like the adapter's two statements, and the
 * read joins the stored rows with what each one names: the variant when it names
 * one, the product otherwise. The component rows participate in the snapshot of
 * the unit of work, so a rejected replacement leaves the previous list behind,
 * exactly as the rollback of the real transaction does.
 */
export class FakeComboRepository implements ComboRepository {
  constructor(private readonly store: FakeCatalogStore) {}

  listForCombo(businessId: string, comboProductId: string): Promise<readonly ComboComponentView[]> {
    const rows = this.store.comboComponents
      .filter(
        (component) =>
          component.businessId === businessId && component.comboProductId === comboProductId,
      )
      .sort((left, right) => left.position - right.position || left.id.localeCompare(right.id));

    return Promise.resolve(
      rows.map((component) => {
        const product = this.store.products.find(
          (row) => row.id === component.componentProductId && row.businessId === businessId,
        );
        if (product === undefined) {
          throw new Error('el componente apunta a un producto que la tienda de prueba no tiene');
        }
        const variant =
          component.componentVariantId === null
            ? undefined
            : this.store.variants.find(
                (row) => row.id === component.componentVariantId && row.businessId === businessId,
              );
        return {
          component,
          product: {
            id: product.id,
            name: product.name,
            sku: product.sku,
            isActive: product.isActive,
          },
          variant:
            variant === undefined
              ? null
              : {
                  id: variant.id,
                  name: variant.name,
                  sku: variant.sku,
                  isActive: variant.isActive,
                },
        };
      }),
    );
  }

  countWithoutVariantForProduct(businessId: string, productId: string): Promise<number> {
    return Promise.resolve(
      this.store.comboComponents.filter(
        (component) =>
          component.businessId === businessId &&
          component.componentProductId === productId &&
          component.componentVariantId === null,
      ).length,
    );
  }

  lockFractionalQuantityForProduct(businessId: string, productId: string): Promise<boolean> {
    return Promise.resolve(
      this.store.comboComponents.some(
        (component) =>
          component.businessId === businessId &&
          component.componentProductId === productId &&
          hasFractionalPart(component.quantity),
      ),
    );
  }

  replace(input: ComboComponentList): Promise<void> {
    this.store.comboComponents = this.store.comboComponents.filter(
      (component) =>
        component.businessId !== input.businessId ||
        component.comboProductId !== input.comboProductId,
    );
    for (const component of input.components) {
      this.store.comboComponents.push({
        id: randomUUID(),
        businessId: input.businessId,
        comboProductId: input.comboProductId,
        componentProductId: component.productId,
        componentVariantId: component.variantId,
        quantity: component.quantity,
        position: component.position,
      });
    }
    return Promise.resolve();
  }
}

/** A business, an owner and a member of a second business, ready to use. */
export interface FakeActorFixture {
  readonly store: FakeCatalogStore;
  readonly businessId: string;
  readonly owner: CatalogActor;
  readonly otherBusinessId: string;
  readonly otherOwner: CatalogActor;
  setRole(actorId: string, role: UserRole): void;
  setActive(actorId: string, isActive: boolean): void;
}

export function actorFixture(): FakeActorFixture {
  const store = new FakeCatalogStore();
  const businessId = randomUUID();
  const otherBusinessId = randomUUID();
  const owner: CatalogActor = {
    id: randomUUID(),
    businessId,
    role: 'owner',
    isActive: true,
  };
  const otherOwner: CatalogActor = {
    id: randomUUID(),
    businessId: otherBusinessId,
    role: 'owner',
    isActive: true,
  };
  store.actors.push(owner, otherOwner);

  return {
    store,
    businessId,
    owner,
    otherBusinessId,
    otherOwner,
    setRole: (actorId, role) => {
      store.actors = store.actors.map((actor) =>
        actor.id === actorId ? { ...actor, role } : actor,
      );
    },
    setActive: (actorId, isActive) => {
      store.actors = store.actors.map((actor) =>
        actor.id === actorId ? { ...actor, isActive } : actor,
      );
    },
  };
}
