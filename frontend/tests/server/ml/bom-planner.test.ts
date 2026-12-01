import { describe, expect, it } from 'vitest';
import { explodeBomForecast } from '@/server/ml/bom-planner';

describe('explodeBomForecast (ML BOM Explosion)', () => {
  it('explodes 7-day menu forecasts into raw ingredient shopping plans with purchase unit rounding', () => {
    const plans = explodeBomForecast({
      ingredients: [
        {
          id: 'ing-susu',
          branch_id: 'b-1',
          branch_name: 'Malioboro',
          sku: 'BHN-SUSU',
          name: 'Susu UHT',
          base_unit: 'ml',
          purchase_unit: 'Liter',
          conversion_factor: 1000,
          current_stock: 1500,
          min_stock_alert: 1000,
          cost_per_1000_units: 19000,
        },
        {
          id: 'ing-kopi',
          branch_id: 'b-1',
          branch_name: 'Malioboro',
          sku: 'BHN-KOPI',
          name: 'Biji Kopi',
          base_unit: 'g',
          purchase_unit: 'Kg',
          conversion_factor: 1000,
          current_stock: 8000,
          min_stock_alert: 500,
          cost_per_1000_units: 180000,
        },
      ],
      recipes: [
        // Es Kopi Susu uses 150 ml Susu + 18 g Kopi
        { product_id: 'p-kopsu', ingredient_id: 'ing-susu', quantity_needed: 150 },
        { product_id: 'p-kopsu', ingredient_id: 'ing-kopi', quantity_needed: 18 },
        // Latte uses 200 ml Susu + 18 g Kopi
        { product_id: 'p-latte', ingredient_id: 'ing-susu', quantity_needed: 200 },
        { product_id: 'p-latte', ingredient_id: 'ing-kopi', quantity_needed: 18 },
      ],
      productForecasts: [
        { product_id: 'p-kopsu', product_name: 'Es Kopi Susu', branch_id: 'b-1', forecast_portions: 20 },
        { product_id: 'p-latte', product_name: 'Latte', branch_id: 'b-1', forecast_portions: 10 },
      ],
      horizonDays: 7,
    });

    // Susu: (20*150) + (10*200) = 5.000 ml. Target = 5.000 + 1.000 = 6.000 ml.
    // Current = 1.500 ml -> Deficit = 4.500 ml -> Rounded up to 5 Liter (5.000 ml)!
    const susuPlan = plans.find((p) => p.ingredient_id === 'ing-susu')!;
    expect(susuPlan.forecast_7d_usage).toBe(5000);
    expect(susuPlan.suggested_restock_purchase).toBe(5);
    expect(susuPlan.suggested_restock_base).toBe(5000);
    expect(susuPlan.estimated_cost).toBe(5 * 19000);
    expect(susuPlan.menus_driving_demand).toEqual(['Es Kopi Susu', 'Latte']);
    expect(susuPlan.urgency).toBe('WARNING');

    // Kopi: (20*18) + (10*18) = 540 g. Target = 540 + 500 = 1.040 g. Current = 8.000 g -> Surplus!
    const kopiPlan = plans.find((p) => p.ingredient_id === 'ing-kopi')!;
    expect(kopiPlan.suggested_restock_base).toBe(0);
    expect(kopiPlan.urgency).toBe('INFO');
  });
});
