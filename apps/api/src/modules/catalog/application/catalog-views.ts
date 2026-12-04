import type {
  BarcodeSummary,
  CategorySummary,
  ComboComponentSummary,
  ComboSummary,
  ProductSummary,
  UnitConversionSummary,
  UnitSummary,
  VariantSummary,
} from '@mipyme-os/contracts';
import type { Barcode, Category, Unit, UnitConversion, Variant } from '../domain/catalog-types';
import { parseCatalogDecimal } from '../domain/quantity';
import type { ComboComponentView } from './ports/combo.repository';
import type { ProductWithUnit } from './ports/product.repository';

/**
 * Domain rows in the shape of the contract (S8-S11).
 *
 * One function per summary, so no controller assembles a DTO by hand and the
 * business id — which every stored row carries — never reaches an answer: it
 * belongs to the session and the client already knows its own business (S5).
 */

export function toCategorySummary(category: Category): CategorySummary {
  return {
    id: category.id,
    name: category.name,
    parentId: category.parentId,
    isActive: category.isActive,
  };
}

export function toUnitSummary(unit: Unit): UnitSummary {
  return {
    id: unit.id,
    name: unit.name,
    symbol: unit.symbol,
    isActive: unit.isActive,
  };
}

export function toUnitConversionSummary(conversion: UnitConversion): UnitConversionSummary {
  return {
    id: conversion.id,
    fromUnitId: conversion.fromUnitId,
    toUnitId: conversion.toUnitId,
    // The exact decimal, in its plain form: `numeric(18,8)` pads the column to
    // `12.00000000` and the contract example is `12`. Still a string, never a
    // `number` (S9), and no digit is rounded.
    factor: parseCatalogDecimal(conversion.factor, 'factor'),
  };
}

export function toProductSummary(row: ProductWithUnit): ProductSummary {
  const { product, baseUnit } = row;
  return {
    id: product.id,
    sku: product.sku,
    name: product.name,
    categoryId: product.categoryId,
    baseUnitId: product.baseUnitId,
    baseUnit: toUnitSummary(baseUnit),
    type: product.type,
    trackingMode: product.trackingMode,
    soldByWeight: product.soldByWeight,
    isActive: product.isActive,
  };
}

export function toBarcodeSummary(barcode: Barcode): BarcodeSummary {
  return {
    id: barcode.id,
    code: barcode.code,
    productId: barcode.productId,
    variantId: barcode.variantId,
    unitId: barcode.unitId,
    isActive: barcode.isActive,
  };
}

export function toVariantSummary(variant: Variant): VariantSummary {
  return {
    id: variant.id,
    productId: variant.productId,
    sku: variant.sku,
    name: variant.name,
    attributes: variant.attributes,
    isActive: variant.isActive,
  };
}

/**
 * One component of a combo as the view shows it (S32, S33).
 *
 * The name, the SKU and the active state describe what the component **names**:
 * the variant when it names one, the product otherwise. A deactivated component
 * keeps its place in the list and says `isActive: false` instead of disappearing,
 * because deactivating a product or a variant never changes a combo.
 */
export function toComboComponentSummary(view: ComboComponentView): ComboComponentSummary {
  const named = view.variant ?? view.product;
  return {
    productId: view.component.componentProductId,
    variantId: view.component.componentVariantId,
    // The column pads the decimal (`2.0000`); the contract shows the plain value.
    quantity: parseCatalogDecimal(view.component.quantity, 'quantity'),
    name: named.name,
    sku: named.sku,
    isActive: named.isActive,
  };
}

/** The component list of one combo, in the order the request left it (S32). */
export function toComboSummary(
  productId: string,
  components: readonly ComboComponentView[],
): ComboSummary {
  return { productId, components: components.map(toComboComponentSummary) };
}
