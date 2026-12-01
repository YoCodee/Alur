/**
 * Pure Bill-of-Materials (BOM) & Hybrid POS Stock Calculator.
 *
 * Handles:
 * - Ingredient unit formatting & integer Rupiah cost_per_1000_units conversions
 * - Auto-calculated portion HPP (cost_price) for RECIPE products
 * - Real-time available portions & bottleneck ingredient detection
 * - Shared ingredient pool validation across multiple cart items & modifiers
 */

export type InventoryMode = 'DIRECT' | 'RECIPE' | 'NONE';
export type IngredientUnit = 'g' | 'ml' | 'pcs';

export interface IngredientSnapshot {
  id: string;
  sku: string;
  name: string;
  base_unit: IngredientUnit;
  purchase_unit?: string | null;
  conversion_factor: number;
  current_stock: number;
  min_stock_alert: number;
  cost_per_1000_units: number;
  is_active?: boolean;
}

export interface RecipeLine {
  ingredient_id: string;
  quantity_needed: number;
}

export interface ProductModifierSpec {
  id: string;
  product_id: string;
  name: string;
  extra_price: number;
  ingredient_id?: string | null;
  quantity_needed: number;
  is_active?: boolean;
}

export interface HybridProductSpec {
  id: string;
  name: string;
  inventory_mode: InventoryMode;
  stock: number;
  cost_price: number;
  selling_price: number;
}

export interface PortionAvailability {
  /** Maximum portions producible right now (null = unlimited / NONE mode). */
  available_portions: number | null;
  /** Name of the limiting ingredient when RECIPE is constrained. */
  bottleneck_ingredient: string | null;
  /** True when product is in RECIPE mode without any recipe lines yet. */
  is_unconfigured_recipe: boolean;
}

export interface CartCheckItem {
  product_id: string;
  quantity: number;
  modifier_ids?: string[];
}

export interface StockShortage {
  type: 'PRODUCT' | 'INGREDIENT' | 'RECIPE_MISSING';
  id: string;
  name: string;
  required: number;
  available: number;
  unit: string;
}

export interface CartStockValidationResult {
  valid: boolean;
  shortages: StockShortage[];
  /** Remaining ingredient stock after deducting current cart items. */
  remainingIngredientStock: Map<string, number>;
  /** Remaining DIRECT product stock after deducting current cart items. */
  remainingProductStock: Map<string, number>;
  /** Returns how many MORE units of (productId + modifierIds) can still be added to this cart. */
  getMaxAddable: (productId: string, modifierIds?: string[]) => number;
}

const UNLIMITED_CAP = 9999;

/**
 * Converts user-entered Rupiah price (either per base unit or per purchase unit)
 * into exact integer `cost_per_1000_units` BIGINT.
 */
export function toCostPer1000Units(
  rupiahPrice: number,
  options?: { perPurchaseUnit?: boolean; conversionFactor?: number }
): number {
  const cleanPrice = Math.max(0, Number.isFinite(rupiahPrice) ? rupiahPrice : 0);
  const factor =
    options?.perPurchaseUnit && options.conversionFactor && options.conversionFactor > 0
      ? options.conversionFactor
      : 1;
  return Math.max(0, Math.round((cleanPrice / factor) * 1000));
}

/**
 * Computes integer Rupiah cost for a given base-unit quantity of an ingredient.
 */
export function calculateIngredientLineCost(
  quantityNeeded: number,
  costPer1000Units: number
): number {
  if (quantityNeeded <= 0 || costPer1000Units <= 0) return 0;
  return Math.max(0, Math.round((quantityNeeded * costPer1000Units) / 1000));
}

/**
 * Computes Weighted Average Cost (`cost_per_1000_units`) upon restocking.
 */
export function calculateWeightedAverageCost1000(params: {
  currentStock: number;
  currentCostPer1000: number;
  addedBaseQty: number;
  purchaseTotalCost: number;
}): number {
  const { currentStock, currentCostPer1000, addedBaseQty, purchaseTotalCost } = params;
  if (addedBaseQty <= 0) return Math.max(0, Math.round(currentCostPer1000));
  const safeOldStock = Math.max(0, currentStock);
  const newStock = safeOldStock + addedBaseQty;
  if (newStock <= 0) return Math.max(0, Math.round(currentCostPer1000));

  const oldTotalValue = (safeOldStock * Math.max(0, currentCostPer1000)) / 1000;
  const newTotalValue = oldTotalValue + Math.max(0, purchaseTotalCost);
  return Math.max(0, Math.round((newTotalValue * 1000) / newStock));
}

/**
 * Formats an ingredient quantity cleanly in Indonesian locale (e.g., "1.250 ml" or "18,5 g").
 */
export function formatIngredientQty(qty: number, unit: IngredientUnit | string): string {
  const rounded = Math.round(qty * 100) / 100;
  return `${rounded.toLocaleString('id-ID', { maximumFractionDigits: 2 })} ${unit}`;
}

/**
 * Calculates total HPP (cost_price) per 1 portion of a RECIPE product.
 */
export function calculateRecipePortionCost(
  recipeLines: RecipeLine[],
  ingredientsById: Map<string, IngredientSnapshot>
): number {
  let totalPer1000 = 0;
  for (const line of recipeLines) {
    if (line.quantity_needed <= 0) continue;
    const ing = ingredientsById.get(line.ingredient_id);
    if (!ing) continue;
    totalPer1000 += line.quantity_needed * Math.max(0, ing.cost_per_1000_units);
  }
  return Math.max(0, Math.round(totalPer1000 / 1000));
}

/**
 * Computes real-time available portions and bottleneck ingredient for any product.
 */
export function calculateAvailablePortions(
  product: Pick<HybridProductSpec, 'inventory_mode' | 'stock'>,
  recipeLines: RecipeLine[],
  ingredientsById: Map<string, IngredientSnapshot>
): PortionAvailability {
  if (product.inventory_mode === 'NONE') {
    return {
      available_portions: null,
      bottleneck_ingredient: null,
      is_unconfigured_recipe: false,
    };
  }

  if (product.inventory_mode === 'DIRECT') {
    return {
      available_portions: Math.max(0, Math.floor(product.stock)),
      bottleneck_ingredient: null,
      is_unconfigured_recipe: false,
    };
  }

  // RECIPE mode
  if (!recipeLines || recipeLines.length === 0) {
    return {
      available_portions: 0,
      bottleneck_ingredient: 'Resep belum diatur',
      is_unconfigured_recipe: true,
    };
  }

  let minPortions = Infinity;
  let bottleneck: string | null = null;

  for (const line of recipeLines) {
    if (line.quantity_needed <= 0) continue;
    const ing = ingredientsById.get(line.ingredient_id);
    if (!ing || ing.is_active === false) {
      return {
        available_portions: 0,
        bottleneck_ingredient: ing ? `${ing.name} (nonaktif)` : 'Bahan tidak ditemukan',
        is_unconfigured_recipe: false,
      };
    }

    const portionsFromThis = Math.max(0, Math.floor(ing.current_stock / line.quantity_needed));
    if (portionsFromThis < minPortions) {
      minPortions = portionsFromThis;
      bottleneck = ing.name;
    }
  }

  if (!Number.isFinite(minPortions)) {
    return {
      available_portions: 0,
      bottleneck_ingredient: 'Resep belum diatur',
      is_unconfigured_recipe: true,
    };
  }

  return {
    available_portions: minPortions,
    bottleneck_ingredient: bottleneck,
    is_unconfigured_recipe: false,
  };
}

/**
 * Validates an entire cart against shared ingredient pools & DIRECT product stocks,
 * and provides a helper to compute how many more units of any product can be added.
 */
export function validateCartSharedStock(params: {
  cartItems: CartCheckItem[];
  productsById: Map<string, HybridProductSpec>;
  recipesByProductId: Map<string, RecipeLine[]>;
  modifiersById: Map<string, ProductModifierSpec>;
  ingredientsById: Map<string, IngredientSnapshot>;
}): CartStockValidationResult {
  const {
    cartItems,
    productsById,
    recipesByProductId,
    modifiersById,
    ingredientsById,
  } = params;

  const usedProductQty = new Map<string, number>();
  const usedIngredientQty = new Map<string, number>();
  const shortages: StockShortage[] = [];

  for (const item of cartItems) {
    if (item.quantity <= 0) continue;
    const prod = productsById.get(item.product_id);
    if (!prod) continue;

    if (prod.inventory_mode === 'DIRECT') {
      usedProductQty.set(prod.id, (usedProductQty.get(prod.id) || 0) + item.quantity);
    } else if (prod.inventory_mode === 'RECIPE') {
      const lines = recipesByProductId.get(prod.id) || [];
      if (lines.length === 0) {
        shortages.push({
          type: 'RECIPE_MISSING',
          id: prod.id,
          name: prod.name,
          required: item.quantity,
          available: 0,
          unit: 'porsi',
        });
      } else {
        for (const line of lines) {
          const need = Math.round(line.quantity_needed * item.quantity * 100) / 100;
          usedIngredientQty.set(
            line.ingredient_id,
            Math.round(((usedIngredientQty.get(line.ingredient_id) || 0) + need) * 100) / 100
          );
        }
      }
    }

    if (item.modifier_ids && item.modifier_ids.length > 0) {
      for (const modId of item.modifier_ids) {
        const mod = modifiersById.get(modId);
        if (mod && mod.ingredient_id && mod.quantity_needed > 0) {
          const need = Math.round(mod.quantity_needed * item.quantity * 100) / 100;
          usedIngredientQty.set(
            mod.ingredient_id,
            Math.round(((usedIngredientQty.get(mod.ingredient_id) || 0) + need) * 100) / 100
          );
        }
      }
    }
  }

  const remainingProductStock = new Map<string, number>();
  productsById.forEach((prod, id) => {
    const used = usedProductQty.get(id) || 0;
    const rem = prod.stock - used;
    remainingProductStock.set(id, rem);
    if (prod.inventory_mode === 'DIRECT' && rem < 0) {
      shortages.push({
        type: 'PRODUCT',
        id,
        name: prod.name,
        required: used,
        available: prod.stock,
        unit: 'pcs',
      });
    }
  });

  const remainingIngredientStock = new Map<string, number>();
  ingredientsById.forEach((ing, id) => {
    const used = usedIngredientQty.get(id) || 0;
    const rem = Math.round((ing.current_stock - used) * 100) / 100;
    remainingIngredientStock.set(id, rem);
    if (rem < 0) {
      shortages.push({
        type: 'INGREDIENT',
        id,
        name: ing.name,
        required: used,
        available: ing.current_stock,
        unit: ing.base_unit,
      });
    }
  });

  // Check if cart referenced an ingredient missing from ingredientsById
  usedIngredientQty.forEach((used, ingId) => {
    if (!ingredientsById.has(ingId) && used > 0) {
      shortages.push({
        type: 'INGREDIENT',
        id: ingId,
        name: 'Bahan tidak aktif',
        required: used,
        available: 0,
        unit: 'unit',
      });
    }
  });

  const getMaxAddable = (productId: string, modifierIds: string[] = []): number => {
    const prod = productsById.get(productId);
    if (!prod) return 0;

    // Aggregate per-unit ingredient requirements for 1 unit of (product + modifiers)
    const perUnitIngNeed = new Map<string, number>();

    if (prod.inventory_mode === 'RECIPE') {
      const lines = recipesByProductId.get(prod.id) || [];
      if (lines.length === 0) return 0;
      for (const line of lines) {
        if (line.quantity_needed > 0) {
          perUnitIngNeed.set(
            line.ingredient_id,
            (perUnitIngNeed.get(line.ingredient_id) || 0) + line.quantity_needed
          );
        }
      }
    }

    for (const modId of modifierIds) {
      const mod = modifiersById.get(modId);
      if (mod && mod.ingredient_id && mod.quantity_needed > 0) {
        perUnitIngNeed.set(
          mod.ingredient_id,
          (perUnitIngNeed.get(mod.ingredient_id) || 0) + mod.quantity_needed
        );
      }
    }

    let maxUnits =
      prod.inventory_mode === 'DIRECT'
        ? Math.max(0, Math.floor(remainingProductStock.get(prod.id) ?? prod.stock))
        : UNLIMITED_CAP;

    perUnitIngNeed.forEach((needPerUnit, ingId) => {
      const ing = ingredientsById.get(ingId);
      if (!ing || ing.is_active === false) {
        maxUnits = 0;
        return;
      }
      const rem = remainingIngredientStock.get(ingId) ?? ing.current_stock;
      const possible = Math.max(0, Math.floor(rem / needPerUnit));
      if (possible < maxUnits) {
        maxUnits = possible;
      }
    });

    return maxUnits;
  };

  return {
    valid: shortages.length === 0,
    shortages,
    remainingIngredientStock,
    remainingProductStock,
    getMaxAddable,
  };
}
