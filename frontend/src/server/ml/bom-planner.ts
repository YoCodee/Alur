/**
 * Pure Bill-of-Materials (BOM) Demand Explosion Planner.
 *
 * Translates predicted product sales over a forecast horizon (e.g., 7 days from Holt-Winters)
 * into raw ingredient consumption, days-of-cover, and purchase-unit restock suggestions.
 */

export interface ProductForecastDemand {
  product_id: string;
  product_name: string;
  branch_id: string;
  /** Predicted total portions sold over `horizon_days`. */
  forecast_portions: number;
}

export interface BomRecipeLink {
  product_id: string;
  ingredient_id: string;
  quantity_needed: number;
}

export interface BomIngredientInput {
  id: string;
  branch_id: string;
  branch_name: string;
  sku: string;
  name: string;
  base_unit: 'g' | 'ml' | 'pcs' | string;
  purchase_unit: string | null;
  conversion_factor: number;
  current_stock: number;
  min_stock_alert: number;
  cost_per_1000_units: number;
}

export interface BomIngredientPlan {
  ingredient_id: string;
  branch_id: string;
  branch_name: string;
  sku: string;
  name: string;
  base_unit: string;
  purchase_unit: string | null;
  conversion_factor: number;
  current_stock: number;
  min_stock_alert: number;
  forecast_7d_usage: number;
  daily_usage: number;
  days_of_cover: number | null;
  target_stock: number;
  suggested_restock_base: number;
  suggested_restock_purchase: number | null;
  estimated_cost: number;
  urgency: 'CRITICAL' | 'WARNING' | 'INFO';
  menus_driving_demand: string[];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function explodeBomForecast(params: {
  ingredients: BomIngredientInput[];
  recipes: BomRecipeLink[];
  productForecasts: ProductForecastDemand[];
  horizonDays?: number;
}): BomIngredientPlan[] {
  const { ingredients, recipes, productForecasts, horizonDays = 7 } = params;
  const safeHorizon = Math.max(1, Math.floor(horizonDays));

  const forecastByProduct = new Map<string, ProductForecastDemand>();
  productForecasts.forEach((pf) => forecastByProduct.set(pf.product_id, pf));

  // Aggregate usage & menu names per ingredient_id
  const usageByIngredient = new Map<string, number>();
  const menusByIngredient = new Map<string, Set<string>>();

  for (const link of recipes) {
    if (link.quantity_needed <= 0) continue;
    const prodDemand = forecastByProduct.get(link.product_id);
    if (!prodDemand || prodDemand.forecast_portions <= 0) continue;

    const needed = prodDemand.forecast_portions * link.quantity_needed;
    usageByIngredient.set(
      link.ingredient_id,
      (usageByIngredient.get(link.ingredient_id) || 0) + needed
    );

    const menuSet = menusByIngredient.get(link.ingredient_id) || new Set<string>();
    menuSet.add(prodDemand.product_name);
    menusByIngredient.set(link.ingredient_id, menuSet);
  }

  const plans: BomIngredientPlan[] = ingredients.map((ing) => {
    const rawForecastUsage = Math.max(0, usageByIngredient.get(ing.id) || 0);
    const forecastUsage = round2(rawForecastUsage);
    const dailyUsage = round2(forecastUsage / safeHorizon);
    const daysOfCover =
      dailyUsage > 0 ? Math.round((ing.current_stock / dailyUsage) * 10) / 10 : null;

    const targetStock = Math.ceil(forecastUsage) + Math.max(0, ing.min_stock_alert);
    const deficitBase = Math.max(0, round2(targetStock - ing.current_stock));

    let suggestedBase = deficitBase;
    let suggestedPurchase: number | null = null;

    if (deficitBase > 0 && ing.purchase_unit && ing.conversion_factor > 1) {
      suggestedPurchase = Math.ceil(deficitBase / ing.conversion_factor);
      suggestedBase = round2(suggestedPurchase * ing.conversion_factor);
    }

    const estimatedCost =
      suggestedBase > 0
        ? Math.max(0, Math.round((suggestedBase * ing.cost_per_1000_units) / 1000))
        : 0;

    let urgency: 'CRITICAL' | 'WARNING' | 'INFO' = 'INFO';
    if (
      ing.current_stock <= 0 ||
      (daysOfCover !== null && daysOfCover < 1.5) ||
      (ing.current_stock <= ing.min_stock_alert && deficitBase > 0)
    ) {
      urgency = 'CRITICAL';
    } else if (
      (daysOfCover !== null && daysOfCover < 3) ||
      deficitBase > 0
    ) {
      urgency = 'WARNING';
    }

    return {
      ingredient_id: ing.id,
      branch_id: ing.branch_id,
      branch_name: ing.branch_name,
      sku: ing.sku,
      name: ing.name,
      base_unit: ing.base_unit,
      purchase_unit: ing.purchase_unit,
      conversion_factor: ing.conversion_factor,
      current_stock: ing.current_stock,
      min_stock_alert: ing.min_stock_alert,
      forecast_7d_usage: forecastUsage,
      daily_usage: dailyUsage,
      days_of_cover: daysOfCover,
      target_stock: targetStock,
      suggested_restock_base: suggestedBase,
      suggested_restock_purchase: suggestedPurchase,
      estimated_cost: estimatedCost,
      urgency,
      menus_driving_demand: Array.from(menusByIngredient.get(ing.id) || []),
    };
  });

  const weight = { CRITICAL: 0, WARNING: 1, INFO: 2 };
  return plans.sort((a, b) => {
    if (weight[a.urgency] !== weight[b.urgency]) {
      return weight[a.urgency] - weight[b.urgency];
    }
    return b.estimated_cost - a.estimated_cost;
  });
}
