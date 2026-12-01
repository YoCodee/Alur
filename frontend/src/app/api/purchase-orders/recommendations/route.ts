import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getRelativeBusinessDate } from '@/lib/date';
import { buildVendorRestockDrafts } from '@/lib/stock/vendor-restock-planner';
import { apiSuccess, apiError, handleApiError } from '@/lib/api-response';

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
    const branchIdFilter =
      profile.role !== 'OWNER'
        ? profile.branch_id
        : searchParams.get('branch_id') && searchParams.get('branch_id') !== 'ALL'
        ? searchParams.get('branch_id')
        : null;

    const from14d = getRelativeBusinessDate(-13);

    let prodQuery = supabase
      .from('products')
      .select(
        'id, branch_id, sku, name, inventory_mode, stock, min_stock_alert, cost_price, vendor_id, min_order_qty'
      )
      .eq('org_id', profile.org_id)
      .eq('is_active', true);

    let ingQuery = supabase
      .from('ingredients')
      .select(
        'id, branch_id, sku, name, base_unit, purchase_unit, conversion_factor, current_stock, min_stock_alert, cost_per_1000_units, vendor_id, min_order_qty'
      )
      .eq('org_id', profile.org_id)
      .eq('is_active', true);

    if (branchIdFilter) {
      prodQuery = prodQuery.eq('branch_id', branchIdFilter);
      ingQuery = ingQuery.eq('branch_id', branchIdFilter);
    }

    const [branchRes, vendorRes, prodRes, ingRes, poRes, salesRes] = await Promise.all([
      supabase
        .from('branches')
        .select('id, name, location')
        .eq('org_id', profile.org_id)
        .eq('is_active', true),
      supabase
        .from('vendors')
        .select('id, name, contact_person, whatsapp_number, lead_time_days')
        .eq('org_id', profile.org_id)
        .eq('is_active', true),
      prodQuery,
      ingQuery,
      supabase
        .from('purchase_orders')
        .select('id, branch_id, status, purchase_order_items(item_type, product_id, ingredient_id)')
        .eq('org_id', profile.org_id)
        .eq('status', 'ORDERED'),
      supabase
        .from('transaction_items')
        .select('product_id, quantity, transactions!inner(org_id, status, business_date)')
        .eq('transactions.org_id', profile.org_id)
        .eq('transactions.status', 'COMPLETED')
        .gte('transactions.business_date', from14d),
    ]);

    // Graceful empty response if v3 tables aren't migrated yet
    if (vendorRes.error && vendorRes.error.code === '42P01') {
      return apiSuccess({ drafts: [], total_drafts: 0, total_items: 0 });
    }

    const branchMap = new Map(
      (branchRes.data || []).map((b) => [b.id, { name: b.name, location: b.location }])
    );

    // Fallback query if products.vendor_id column isn't migrated yet
    let rawProducts: Array<Record<string, unknown>> = [];
    if (prodRes.error && prodRes.error.code === '42703') {
      let fb = supabase
        .from('products')
        .select('id, branch_id, sku, name, stock, min_stock_alert, cost_price')
        .eq('org_id', profile.org_id)
        .eq('is_active', true);
      if (branchIdFilter) fb = fb.eq('branch_id', branchIdFilter);
      const fbRes = await fb;
      rawProducts = (fbRes.data || []) as Array<Record<string, unknown>>;
    } else {
      rawProducts = (prodRes.data || []) as Array<Record<string, unknown>>;
    }

    const directProducts = rawProducts.filter(
      (p) => (String(p.inventory_mode || 'DIRECT')) === 'DIRECT'
    );

    const velocityMap = new Map<string, number>();
    (salesRes.data || []).forEach((s) => {
      velocityMap.set(s.product_id, (velocityMap.get(s.product_id) || 0) + Number(s.quantity || 0));
    });

    // Compute recipe ingredient daily usage from 14d product sales
    const { data: recipeLinks } = await supabase
      .from('product_recipes')
      .select('product_id, ingredient_id, quantity_needed')
      .eq('org_id', profile.org_id);

    const ingDailyUsageMap = new Map<string, number>();
    (recipeLinks || []).forEach((r) => {
      const prodSold14d = velocityMap.get(r.product_id) || 0;
      if (prodSold14d > 0) {
        const dailyIng = (prodSold14d / 14) * Number(r.quantity_needed || 0);
        ingDailyUsageMap.set(
          r.ingredient_id,
          (ingDailyUsageMap.get(r.ingredient_id) || 0) + dailyIng
        );
      }
    });

    const activeOrderedItems: Array<{
      branch_id: string;
      item_type: 'PRODUCT' | 'INGREDIENT';
      product_id?: string | null;
      ingredient_id?: string | null;
    }> = [];

    if (!poRes.error && poRes.data) {
      for (const po of poRes.data) {
        const items = Array.isArray(po.purchase_order_items) ? po.purchase_order_items : [];
        for (const item of items) {
          activeOrderedItems.push({
            branch_id: po.branch_id,
            item_type: item.item_type as 'PRODUCT' | 'INGREDIENT',
            product_id: item.product_id,
            ingredient_id: item.ingredient_id,
          });
        }
      }
    }

    const rawIngredients = !ingRes.error && ingRes.data ? ingRes.data : [];

    const drafts = buildVendorRestockDrafts({
      products: directProducts.map((p) => {
        const b = branchMap.get(String(p.branch_id));
        return {
          id: String(p.id),
          branch_id: String(p.branch_id),
          branch_name: b?.name || 'Cabang',
          branch_location: b?.location || null,
          sku: String(p.sku),
          name: String(p.name),
          stock: Number(p.stock || 0),
          min_stock_alert: Number(p.min_stock_alert || 0),
          cost_price: Number(p.cost_price || 0),
          vendor_id: (p.vendor_id as string | null) || null,
          min_order_qty: Number(p.min_order_qty || 1),
          daily_velocity: (velocityMap.get(String(p.id)) || 0) / 14,
        };
      }),
      ingredients: rawIngredients.map((i) => {
        const b = branchMap.get(i.branch_id);
        return {
          id: i.id,
          branch_id: i.branch_id,
          branch_name: b?.name || 'Cabang',
          branch_location: b?.location || null,
          sku: i.sku,
          name: i.name,
          base_unit: i.base_unit,
          purchase_unit: i.purchase_unit,
          conversion_factor: Number(i.conversion_factor || 1),
          current_stock: Number(i.current_stock || 0),
          min_stock_alert: Number(i.min_stock_alert || 0),
          cost_per_1000_units: Number(i.cost_per_1000_units || 0),
          vendor_id: (i as { vendor_id?: string | null }).vendor_id || null,
          min_order_qty: Number((i as { min_order_qty?: number }).min_order_qty || 1),
          daily_usage: ingDailyUsageMap.get(i.id) || 0,
        };
      }),
      vendors: (!vendorRes.error && vendorRes.data ? vendorRes.data : []).map((v) => ({
        id: v.id,
        name: v.name,
        contact_person: v.contact_person,
        whatsapp_number: v.whatsapp_number,
        lead_time_days: Number(v.lead_time_days ?? 1),
      })),
      activeOrderedItems,
    });

    const totalItems = drafts.reduce((sum, d) => sum + d.items.length, 0);

    return apiSuccess({
      drafts,
      total_drafts: drafts.length,
      total_items: totalItems,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
