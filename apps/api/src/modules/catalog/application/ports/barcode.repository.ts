import type { Barcode } from '../../domain/catalog-types';

/**
 * Driven port: the barcodes of a product (S11).
 *
 * A code is unique **per business** on the exact value, so two products of the
 * same business can never answer the same scan. `create` translates the unique
 * violation of `catalog_barcode_business_code_unique` into
 * `DuplicateBarcodeError`, which is what makes two parallel creations leave one
 * winner instead of two codes.
 *
 * `findByCode` answers an **active** code only: a deactivated barcode is history,
 * and a scan of it must not find a product any more.
 *
 * The nullable `variantId` is the variant the code stands for (S31). The use case
 * decides which combinations are legal; the composite key of the column keeps the
 * variant inside the business.
 */
export const BARCODE_REPOSITORY = Symbol('BarcodeRepository');

export interface NewBarcode {
  readonly businessId: string;
  readonly productId: string;
  /** Already trimmed; unique per business on the exact value. */
  readonly code: string;
  /**
   * The variant the code stands for (S31): required when the product has
   * variants, refused when it has none. The use case validated it inside the
   * product before this row is written.
   */
  readonly variantId: string | null;
  /** The unit the code stands for; `null` means the base unit of the product. */
  readonly unitId: string | null;
}

export interface BarcodeActiveChange {
  readonly id: string;
  readonly businessId: string;
  readonly isActive: boolean;
}

export interface BarcodeRepository {
  /** The barcodes of one product, ordered by code (S11). */
  listForProduct(businessId: string, productId: string): Promise<readonly Barcode[]>;
  findInBusiness(id: string, businessId: string): Promise<Barcode | undefined>;
  /** An active barcode of the business with that exact code, if any (S11). */
  findByCode(businessId: string, code: string): Promise<Barcode | undefined>;
  /**
   * How many **active** codes of the product name no variant (S31).
   *
   * The first variant of a product is refused while this is greater than zero: a
   * product with variants would keep a code that names none of them (decision
   * 0014).
   */
  countActiveWithoutVariant(businessId: string, productId: string): Promise<number>;
  /** @throws DuplicateBarcodeError when the business already has that code. */
  create(input: NewBarcode): Promise<Barcode>;
  setActive(input: BarcodeActiveChange): Promise<Barcode | undefined>;
}
