import { describe, expect, it } from 'vitest';
import {
  calculateAvailablePortions,
  calculateIngredientLineCost,
  calculateRecipePortionCost,
  calculateWeightedAverageCost1000,
  HybridProductSpec,
  IngredientSnapshot,
  ProductModifierSpec,
  RecipeLine,
  toCostPer1000Units,
  validateCartSharedStock,
} from '@/lib/stock/bom-calculator';

describe('BOM Calculator & Shared Ingredient Pool', () => {
  const roti: IngredientSnapshot = {
    id: 'ing-roti',
    sku: 'BHN-ROTI',
    name: 'Roti Burger',
    base_unit: 'pcs',
    purchase_unit: 'Pak',
    conversion_factor: 10,
    current_stock: 10,
    min_stock_alert: 3,
    cost_per_1000_units: toCostPer1000Units(30000, {
      perPurchaseUnit: true,
      conversionFactor: 10,
    }), // Rp 3.000 / pcs -> 3.000.000 per 1000
  };

  const daging: IngredientSnapshot = {
    id: 'ing-daging',
    sku: 'BHN-DAGING',
    name: 'Patty Daging Sapi',
    base_unit: 'pcs',
    purchase_unit: null,
    conversion_factor: 1,
    current_stock: 4, // Bottleneck!
    min_stock_alert: 2,
    cost_per_1000_units: toCostPer1000Units(8000),
  };

  const selai: IngredientSnapshot = {
    id: 'ing-selai',
    sku: 'BHN-SELAI',
    name: 'Saus & Selai Burger',
    base_unit: 'g',
    purchase_unit: 'Kg',
    conversion_factor: 1000,
    current_stock: 500, // 25g/burger -> 20 portions
    min_stock_alert: 100,
    cost_per_1000_units: toCostPer1000Units(40000, {
      perPurchaseUnit: true,
      conversionFactor: 1000,
    }), // Rp 40.000 / 1000g
  };

  const keju: IngredientSnapshot = {
    id: 'ing-keju',
    sku: 'BHN-KEJU',
    name: 'Keju Slice',
    base_unit: 'pcs',
    purchase_unit: null,
    conversion_factor: 1,
    current_stock: 2,
    min_stock_alert: 2,
    cost_per_1000_units: toCostPer1000Units(2500),
  };

  const ingredientsById = new Map<string, IngredientSnapshot>([
    [roti.id, roti],
    [daging.id, daging],
    [selai.id, selai],
    [keju.id, keju],
  ]);

  const burgerRecipe: RecipeLine[] = [
    { ingredient_id: roti.id, quantity_needed: 1 },
    { ingredient_id: daging.id, quantity_needed: 1 },
    { ingredient_id: selai.id, quantity_needed: 25 },
  ];

  const doubleBurgerRecipe: RecipeLine[] = [
    { ingredient_id: roti.id, quantity_needed: 1 },
    { ingredient_id: daging.id, quantity_needed: 2 },
    { ingredient_id: selai.id, quantity_needed: 35 },
  ];

  it('computes exact Rupiah portion HPP without float drift', () => {
    expect(roti.cost_per_1000_units).toBe(3_000_000);
    expect(calculateIngredientLineCost(25, selai.cost_per_1000_units)).toBe(1000);
    // 1 roti (3000) + 1 daging (8000) + 25g selai (1000) = Rp 12.000
    expect(calculateRecipePortionCost(burgerRecipe, ingredientsById)).toBe(12000);
  });

  it('computes Weighted Average Cost (WAC) on ingredient restock', () => {
    // Existing: 1000 ml @ Rp 18.000/1000ml. Restock: +1000 ml for Rp 22.000 -> WAC = Rp 20.000/1000ml
    const wac = calculateWeightedAverageCost1000({
      currentStock: 1000,
      currentCostPer1000: 18000,
      addedBaseQty: 1000,
      purchaseTotalCost: 22000,
    });
    expect(wac).toBe(20000);
  });

  it('detects bottleneck ingredient and available portions for RECIPE, DIRECT, and NONE', () => {
    const recipeAvail = calculateAvailablePortions(
      { inventory_mode: 'RECIPE', stock: 0 },
      burgerRecipe,
      ingredientsById
    );
    expect(recipeAvail.available_portions).toBe(4);
    expect(recipeAvail.bottleneck_ingredient).toBe('Patty Daging Sapi');

    const emptyRecipeAvail = calculateAvailablePortions(
      { inventory_mode: 'RECIPE', stock: 0 },
      [],
      ingredientsById
    );
    expect(emptyRecipeAvail.available_portions).toBe(0);
    expect(emptyRecipeAvail.is_unconfigured_recipe).toBe(true);

    const directAvail = calculateAvailablePortions(
      { inventory_mode: 'DIRECT', stock: 17 },
      [],
      ingredientsById
    );
    expect(directAvail.available_portions).toBe(17);

    const serviceAvail = calculateAvailablePortions(
      { inventory_mode: 'NONE', stock: 0 },
      [],
      ingredientsById
    );
    expect(serviceAvail.available_portions).toBeNull();
  });

  it('enforces shared ingredient pool across multiple menus and modifiers in POS cart', () => {
    const productsById = new Map<string, HybridProductSpec>([
      [
        'prod-burger',
        {
          id: 'prod-burger',
          name: 'Burger Klasik',
          inventory_mode: 'RECIPE',
          stock: 0,
          cost_price: 12000,
          selling_price: 25000,
        },
      ],
      [
        'prod-double',
        {
          id: 'prod-double',
          name: 'Double Burger',
          inventory_mode: 'RECIPE',
          stock: 0,
          cost_price: 20400,
          selling_price: 38000,
        },
      ],
      [
        'prod-air',
        {
          id: 'prod-air',
          name: 'Air Mineral',
          inventory_mode: 'DIRECT',
          stock: 3,
          cost_price: 2000,
          selling_price: 5000,
        },
      ],
    ]);

    const recipesByProductId = new Map<string, RecipeLine[]>([
      ['prod-burger', burgerRecipe],
      ['prod-double', doubleBurgerRecipe],
    ]);

    const modifiersById = new Map<string, ProductModifierSpec>([
      [
        'mod-keju',
        {
          id: 'mod-keju',
          product_id: 'prod-burger',
          name: 'Extra Keju',
          extra_price: 4000,
          ingredient_id: keju.id,
          quantity_needed: 1,
        },
      ],
    ]);

    // Cart already has 2x Burger Klasik (+Extra Keju) -> uses 2 Patty Daging (leaving 2 of 4) and 2 Keju (leaving 0 of 2)
    const check = validateCartSharedStock({
      cartItems: [
        { product_id: 'prod-burger', quantity: 2, modifier_ids: ['mod-keju'] },
      ],
      productsById,
      recipesByProductId,
      modifiersById,
      ingredientsById,
    });

    expect(check.valid).toBe(true);
    // Plain Burger Klasik can add 2 more (2 Patty left)
    expect(check.getMaxAddable('prod-burger')).toBe(2);
    // Burger Klasik + Extra Keju can add 0 more (0 Keju left!)
    expect(check.getMaxAddable('prod-burger', ['mod-keju'])).toBe(0);
    // Double Burger needs 2 Patty -> only 1 Double Burger can be added!
    expect(check.getMaxAddable('prod-double')).toBe(1);

    // If cart tries 2x Burger Klasik + 2x Double Burger (total 6 Patty needed vs 4 available) -> invalid!
    const overCheck = validateCartSharedStock({
      cartItems: [
        { product_id: 'prod-burger', quantity: 2 },
        { product_id: 'prod-double', quantity: 2 },
      ],
      productsById,
      recipesByProductId,
      modifiersById,
      ingredientsById,
    });
    expect(overCheck.valid).toBe(false);
    expect(overCheck.shortages[0]?.name).toBe('Patty Daging Sapi');
  });
});
