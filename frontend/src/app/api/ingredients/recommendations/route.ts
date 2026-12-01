import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { apiSuccess, apiError, handleApiError } from '@/lib/api-response';
import { getRelativeBusinessDate } from '@/lib/date';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { explodeBomForecast } from '@/server/ml/bom-planner';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return apiError('UNAUTHENTICATED', 'Silakan masuk terlebih dahulu.', 401);
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('org_id, role, branch_id')
      .eq('id', user.id)
      .single();

    if (!profile) {
      return apiError('NOT_FOUND', 'Profil pengguna tidak ditemukan.', 404);
    }

    const { searchParams } = new URL(request.url);
    const branchId = searchParams.get('branch_id');

    const { data: branches } = await supabase
      .from('branches')
      .select('id, name')
      .eq('org_id', profile.org_id)
      .eq('is_active', true);

    const branchMap = new Map<string, string>();
    (branches || []).forEach((b) => branchMap.set(b.id, b.name));

    let ingQuery = supabase
      .from('ingredients')
      .select(
        'id, branch_id, sku, name, base_unit, purchase_unit, conversion_factor, current_stock, min_stock_alert, cost_per_1000_units'
      )
      .eq('org_id', profile.org_id)
      .eq('is_active', true);

    let prodQuery = supabase
      .from('products')
      .select('id, branch_id, name, inventory_mode')
      .eq('org_id', profile.org_id)
      .eq('is_active', true)
      .eq('inventory_mode', 'RECIPE');

    if (branchId && branchId !== 'ALL') {
      ingQuery = ingQuery.eq('branch_id', branchId);
      prodQuery = prodQuery.eq('branch_id', branchId);
    }

    const [ingRes, prodRes] = await Promise.all([ingQuery, prodQuery]);

    if (ingRes.error) {
      if (ingRes.error.code === '42P01') {
        return apiSuccess({ plans: [], summary: { critical_count: 0, total_estimated_cost: 0 } });
      }
      return handleApiError(ingRes.error);
    }

    const ingredients = (ingRes.data || []).map((i) => ({
      id: i.id,
      branch_id: i.branch_id,
      branch_name: branchMap.get(i.branch_id) || 'Cabang',
      sku: i.sku,
      name: i.name,
      base_unit: i.base_unit,
      purchase_unit: i.purchase_unit,
      conversion_factor: Number(i.conversion_factor || 1),
      current_stock: Number(i.current_stock || 0),
      min_stock_alert: Number(i.min_stock_alert || 0),
      cost_per_1000_units: Number(i.cost_per_1000_units || 0),
    }));

    const recipeProducts = prodRes.data || [];
    const productIds = recipeProducts.map((p) => p.id);

    const { data: recipeLinksData } =
      productIds.length > 0
        ? await supabase
            .from('product_recipes')
            .select('product_id, ingredient_id, quantity_needed')
            .in('product_id', productIds)
        : { data: [] };

    // 14-day sales velocity -> 7-day forecast demand
    const from14d = getRelativeBusinessDate(-13);
    const salesRows =
      productIds.length > 0
        ? await fetchAllRows<{ product_id: string; quantity: number }>((from, to) =>
            supabase
              .from('transaction_items')
              .select('product_id, quantity, transactions!inner(org_id, status, business_date)')
              .eq('transactions.org_id', profile.org_id)
              .eq('transactions.status', 'COMPLETED')
              .gte('transactions.business_date', from14d)
              .in('product_id', productIds)
              .order('id', { ascending: true })
              .range(from, to)
          )
        : [];

    const sold14dByProduct = new Map<string, number>();
    salesRows.forEach((row) => {
      sold14dByProduct.set(
        row.product_id,
        (sold14dByProduct.get(row.product_id) || 0) + Number(row.quantity || 0)
      );
    });

    const productForecasts = recipeProducts.map((p) => {
      const qty14d = sold14dByProduct.get(p.id) || 0;
      const forecast7d = (qty14d / 14) * 7;
      return {
        product_id: p.id,
        product_name: p.name,
        branch_id: p.branch_id,
        forecast_portions: forecast7d,
      };
    });

    const plans = explodeBomForecast({
      ingredients,
      recipes: (recipeLinksData || []).map((r) => ({
        product_id: r.product_id,
        ingredient_id: r.ingredient_id,
        quantity_needed: Number(r.quantity_needed || 0),
      })),
      productForecasts,
      horizonDays: 7,
    });

    const criticalCount = plans.filter((p) => p.urgency === 'CRITICAL').length;
    const totalEstimatedCost = plans.reduce((s, p) => s + p.estimated_cost, 0);

    return apiSuccess({
      plans,
      summary: {
        critical_count: criticalCount,
        total_estimated_cost: totalEstimatedCost,
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
