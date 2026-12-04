import type { Unit, UnitConversion } from '../../domain/catalog-types';

/**
 * Driven port: the units and their conversions (S9).
 *
 * Every read is scoped by `businessId` from the session (S5). A unit is never
 * deleted: it is deactivated and its products keep pointing at it. A conversion is
 * **added** and its factor can only change while nothing uses the pair; after
 * that, a new conversion is added and the old one stays for history, so the table
 * has no deletion path at all.
 *
 * `create` and `update` translate the unique violations of
 * `catalog_unit_business_name_lower_unique` and
 * `catalog_unit_business_symbol_lower_unique` into `DuplicateUnitError`, and
 * `createConversion` translates the pair index into
 * `DuplicateUnitConversionError`: the database decides, so two parallel requests
 * leave exactly one winner and the loser answers 409.
 */
export const UNIT_REPOSITORY = Symbol('UnitRepository');

export interface NewUnit {
  readonly businessId: string;
  /** Already trimmed; uniqueness ignores case (S9). */
  readonly name: string;
  readonly symbol: string;
}

export interface UnitEdit {
  readonly id: string;
  readonly businessId: string;
  readonly name: string;
  readonly symbol: string;
}

export interface UnitActiveChange {
  readonly id: string;
  readonly businessId: string;
  readonly isActive: boolean;
}

export interface NewUnitConversion {
  readonly businessId: string;
  readonly fromUnitId: string;
  readonly toUnitId: string;
  /** Exact decimal string greater than zero; never a `number` (S9). */
  readonly factor: string;
}

export interface UnitConversionFactorChange {
  readonly id: string;
  readonly businessId: string;
  readonly factor: string;
}

export interface UnitRepository {
  /** The units of the business, ordered by name (S9). */
  list(businessId: string): Promise<readonly Unit[]>;
  findInBusiness(id: string, businessId: string): Promise<Unit | undefined>;
  /** @throws DuplicateUnitError when the name or the symbol is taken. */
  create(input: NewUnit): Promise<Unit>;
  /** @throws DuplicateUnitError when the name or the symbol is taken. */
  update(input: UnitEdit): Promise<Unit | undefined>;
  setActive(input: UnitActiveChange): Promise<Unit | undefined>;
  /** The conversions that start at one unit, ordered by the target unit's name. */
  listConversions(businessId: string, fromUnitId: string): Promise<readonly UnitConversion[]>;
  findConversionInBusiness(id: string, businessId: string): Promise<UnitConversion | undefined>;
  /** @throws DuplicateUnitConversionError when the pair already has a factor. */
  createConversion(input: NewUnitConversion): Promise<UnitConversion>;
  updateConversionFactor(
    input: UnitConversionFactorChange,
  ): Promise<UnitConversion | undefined>;
  /**
   * Whether a product's base unit or a barcode's unit is one of the pair (S9).
   *
   * That is what "a conversion cannot be changed once stock or documents use it"
   * means in this block: the catalog has no stock or document yet, so a unit that
   * a product is counted in, or that a barcode stands for, already has a meaning
   * outside the conversion and freezing the factor cannot rewrite it.
   */
  isConversionInUse(
    businessId: string,
    fromUnitId: string,
    toUnitId: string,
  ): Promise<boolean>;
}
