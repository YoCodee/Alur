import { describe, expect, it } from 'vitest';
import {
  createIngredientSchema,
  restockIngredientSchema,
  saveProductRecipeSchema,
  wasteIngredientSchema,
} from '@/lib/validators/ingredients';
import { voidSaleSchema } from '@/lib/validators/transactions';

describe('Hybrid POS v2 Ingredient & Recipe Validators', () => {
  const sampleId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';

  it('validates ingredient creation with purchase unit conversion', () => {
    const res = createIngredientSchema.safeParse({
      branch_id: sampleId,
      sku: 'BHN-ROTI',
      name: 'Roti Burger',
      category: 'Bahan Utama',
      base_unit: 'pcs',
      purchase_unit: 'Pak',
      conversion_factor: 10,
      min_stock_alert: 10,
      cost_per_1000_units: 3000000,
    });
    expect(res.success).toBe(true);
  });

  it('rejects RECIPE mode when recipe_items is empty', () => {
    const invalid = saveProductRecipeSchema.safeParse({
      inventory_mode: 'RECIPE',
      recipe_items: [],
    });
    expect(invalid.success).toBe(false);

    const validDirect = saveProductRecipeSchema.safeParse({
      inventory_mode: 'DIRECT',
      recipe_items: [],
    });
    expect(validDirect.success).toBe(true);
  });

  it('validates restock and waste schemas', () => {
    expect(
      restockIngredientSchema.safeParse({
        ingredient_id: sampleId,
        quantity: 2.5,
        use_purchase_unit: true,
        total_cost: 75000,
      }).success
    ).toBe(true);

    expect(
      wasteIngredientSchema.safeParse({
        ingredient_id: sampleId,
        quantity: 5,
        reason: 'Roti berjamur',
      }).success
    ).toBe(true);
  });

  it('supports return_stock flag on voidSaleSchema with true default', () => {
    const def = voidSaleSchema.parse({ reason: 'Salah input pesanan' });
    expect(def.return_stock).toBe(true);

    const cooked = voidSaleSchema.parse({
      reason: 'Pelanggan batal setelah dimasak',
      return_stock: false,
    });
    expect(cooked.return_stock).toBe(false);
  });
});
