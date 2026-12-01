import { SupabaseClient } from '@supabase/supabase-js';
import { formatDateId, getRelativeBusinessDate, getYesterday } from '@/lib/date';
import { calculateFinancialReport } from '@/lib/finance/auto-ledger';
import { generateStockTransferRecommendations } from '@/lib/stock/transfer-recommender';
import { buildVendorRestockDrafts } from '@/lib/stock/vendor-restock-planner';
import { formatMorningBriefingWaMessage } from '@/lib/whatsapp/wa-dispatcher';

/**
 * Aggregates live business data for an organization and formats the
 * "3 Pertanyaan Pagi" WhatsApp text message for the Owner.
 */
export async function buildOrgMorningWaMessage(params: {
  supabase: SupabaseClient;
  orgId: string;
  ownerName: string;
  orgName: string;
}): Promise<{ message: string; pendingVendorDraftCount: number }> {
  const { supabase, orgId, ownerName, orgName } = params;
  const yesterday = getYesterday();
  const from14d = getRelativeBusinessDate(-13);

  const [branchesRes, txRes, expRes, prodRes, ingRes, vendorRes, poRes, recentItemsRes] =
    await Promise.all([
      supabase
        .from('branches')
        .select('id, name, location, daily_target, is_active')
        .eq('org_id', orgId)
        .eq('is_active', true),
      supabase
        .from('transactions')
        .select('id, branch_id, business_date, payment_method, status, total_revenue, total_cogs')
        .eq('org_id', orgId)
        .eq('business_date', yesterday),
      supabase
        .from('expenses')
        .select('id, branch_id, expense_date, category, description, amount, is_anomaly')
        .eq('org_id', orgId)
        .eq('expense_date', yesterday),
      supabase
        .from('products')
        .select('id, branch_id, sku, name, category, inventory_mode, selling_price, cost_price, stock, min_stock_alert, vendor_id, min_order_qty')
        .eq('org_id', orgId)
        .eq('is_active', true),
      supabase
        .from('ingredients')
        .select('id, branch_id, sku, name, base_unit, purchase_unit, conversion_factor, current_stock, min_stock_alert, cost_per_1000_units, vendor_id, min_order_qty')
        .eq('org_id', orgId)
        .eq('is_active', true),
      supabase
        .from('vendors')
        .select('id, name, contact_person, whatsapp_number, lead_time_days')
        .eq('org_id', orgId)
        .eq('is_active', true),
      supabase
        .from('purchase_orders')
        .select('id, branch_id, status, purchase_order_items(item_type, product_id, ingredient_id)')
        .eq('org_id', orgId)
        .eq('status', 'ORDERED'),
      supabase
        .from('transaction_items')
        .select('product_id, quantity, transactions!inner(org_id, status, business_date)')
        .eq('transactions.org_id', orgId)
        .eq('transactions.status', 'COMPLETED')
        .gte('transactions.business_date', from14d),
    ]);

  const branches = (branchesRes.data || []).map((b) => ({
    id: b.id,
    name: b.name,
    location: b.location,
    daily_target: Number(b.daily_target || 0),
    is_active: b.is_active,
  }));
  const branchMap = new Map(branches.map((b) => [b.id, b]));

  const pnl = calculateFinancialReport({
    transactions: (txRes.data || []).map((t) => ({
      id: t.id,
      branch_id: t.branch_id,
      branch_name: branchMap.get(t.branch_id)?.name || 'Cabang',
      business_date: t.business_date,
      payment_method: t.payment_method,
      status: t.status,
      total_revenue: Number(t.total_revenue || 0),
      total_cogs: Number(t.total_cogs || 0),
    })),
    expenses: (expRes.data || []).map((e) => ({
      id: e.id,
      branch_id: e.branch_id,
      branch_name: branchMap.get(e.branch_id)?.name || 'Cabang',
      expense_date: e.expense_date,
      category: e.category,
      description: e.description,
      amount: Number(e.amount || 0),
      is_anomaly: Boolean(e.is_anomaly),
    })),
    branches,
    startDate: yesterday,
    endDate: yesterday,
  });

  const anomalies = (expRes.data || []).filter((e) => Boolean(e.is_anomaly));

  // Direct products & ingredients critical check
  const directProducts = (prodRes.data || []).filter(
    (p) => ((p as { inventory_mode?: string }).inventory_mode || 'DIRECT') === 'DIRECT'
  );
  const ingredients = !ingRes.error && ingRes.data ? ingRes.data : [];

  const criticalItemNames: string[] = [];
  directProducts.forEach((p) => {
    if (Number(p.stock) <= Number(p.min_stock_alert)) {
      criticalItemNames.push(`${p.name} (${branchMap.get(p.branch_id)?.name || 'Cabang'})`);
    }
  });
  ingredients.forEach((i) => {
    if (Number(i.current_stock) <= Number(i.min_stock_alert)) {
      criticalItemNames.push(`${i.name} (${branchMap.get(i.branch_id)?.name || 'Cabang'})`);
    }
  });

  // Velocity for transfer & vendor drafts
  const velocityMap = new Map<string, number>();
  (recentItemsRes.data || []).forEach((it) => {
    velocityMap.set(it.product_id, (velocityMap.get(it.product_id) || 0) + Number(it.quantity || 0));
  });

  const transferRecs = generateStockTransferRecommendations(
    directProducts.map((p) => ({
      product_id: p.id,
      branch_id: p.branch_id,
      branch_name: branchMap.get(p.branch_id)?.name || 'Cabang',
      sku: p.sku,
      name: p.name,
      category: p.category,
      selling_price: Number(p.selling_price || 0),
      cost_price: Number(p.cost_price || 0),
      current_stock: Number(p.stock || 0),
      min_stock_alert: Number(p.min_stock_alert || 0),
      daily_sales_velocity: (velocityMap.get(p.id) || 0) / 14,
    }))
  );

  const activeOrderedItems: Array<{
    branch_id: string;
    item_type: 'PRODUCT' | 'INGREDIENT';
    product_id?: string | null;
    ingredient_id?: string | null;
  }> = [];

  if (!poRes.error && poRes.data) {
    for (const po of poRes.data) {
      const items = Array.isArray(po.purchase_order_items) ? po.purchase_order_items : [];
      for (const line of items) {
        activeOrderedItems.push({
          branch_id: po.branch_id,
          item_type: line.item_type as 'PRODUCT' | 'INGREDIENT',
          product_id: line.product_id,
          ingredient_id: line.ingredient_id,
        });
      }
    }
  }

  const vendorDrafts = buildVendorRestockDrafts({
    products: directProducts.map((p) => ({
      id: p.id,
      branch_id: p.branch_id,
      branch_name: branchMap.get(p.branch_id)?.name || 'Cabang',
      branch_location: branchMap.get(p.branch_id)?.location || null,
      sku: p.sku,
      name: p.name,
      stock: Number(p.stock || 0),
      min_stock_alert: Number(p.min_stock_alert || 0),
      cost_price: Number(p.cost_price || 0),
      vendor_id: (p as { vendor_id?: string | null }).vendor_id || null,
      min_order_qty: Number((p as { min_order_qty?: number }).min_order_qty || 1),
      daily_velocity: (velocityMap.get(p.id) || 0) / 14,
    })),
    ingredients: ingredients.map((i) => ({
      id: i.id,
      branch_id: i.branch_id,
      branch_name: branchMap.get(i.branch_id)?.name || 'Cabang',
      branch_location: branchMap.get(i.branch_id)?.location || null,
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
    })),
    vendors: (!vendorRes.error && vendorRes.data ? vendorRes.data : []).map((v) => ({
      id: v.id,
      name: v.name,
      contact_person: v.contact_person,
      whatsapp_number: v.whatsapp_number,
      lead_time_days: Number(v.lead_time_days ?? 1),
    })),
    activeOrderedItems,
  });

  const message = formatMorningBriefingWaMessage({
    ownerName,
    orgName,
    dateLabel: formatDateId(yesterday, 'd MMM yyyy'),
    revenueYesterday: pnl.metrics.total_revenue,
    netProfitYesterday: pnl.metrics.net_profit,
    netMarginPct: pnl.metrics.net_margin_pct,
    topBranchName: pnl.branch_performance[0]?.branch_name || null,
    anomalyCount: anomalies.length,
    topAnomalyTitle: anomalies[0]?.description || null,
    criticalStockCount: criticalItemNames.length,
    criticalItemNames,
    transferRecCount: transferRecs.length,
    pendingVendorDraftCount: vendorDrafts.length,
    appUrl: process.env.NEXT_PUBLIC_APP_URL || '',
  });

  return {
    message,
    pendingVendorDraftCount: vendorDrafts.length,
  };
}
