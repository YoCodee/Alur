/**
 * Pure Vendor Auto-Restock Recommendation & Consolidation Engine.
 *
 * Features:
 * 1. Detects low-stock DIRECT retail products & raw F&B ingredients
 *    (either `current_stock <= min_stock_alert` OR `days_of_cover <= lead_time_days + 1`).
 * 2. Anti-Spam In-Transit Lock: skips items that already have an active `ORDERED` PO
 *    at the same branch so suppliers are never spammed while deliveries are in transit.
 * 3. Purchase Unit & MOQ rounding: converts base units into supplier `purchase_unit`
 *    and enforces `min_order_qty`.
 * 4. Consolidates items per `(branch_id, vendor_id)` into ready-to-approve Draft POs.
 */

export interface VendorLite {
  id: string;
  name: string;
  contact_person?: string | null;
  whatsapp_number: string;
  lead_time_days: number;
}

export interface ProductRestockCandidate {
  id: string;
  branch_id: string;
  branch_name: string;
  branch_location?: string | null;
  sku: string;
  name: string;
  stock: number;
  min_stock_alert: number;
  cost_price: number;
  vendor_id?: string | null;
  min_order_qty?: number;
  daily_velocity?: number;
}

export interface IngredientRestockCandidate {
  id: string;
  branch_id: string;
  branch_name: string;
  branch_location?: string | null;
  sku: string;
  name: string;
  base_unit: string;
  purchase_unit?: string | null;
  conversion_factor: number;
  current_stock: number;
  min_stock_alert: number;
  cost_per_1000_units: number;
  vendor_id?: string | null;
  min_order_qty?: number;
  daily_usage?: number;
}

export interface ActiveOrderedKey {
  branch_id: string;
  item_type: 'PRODUCT' | 'INGREDIENT';
  product_id?: string | null;
  ingredient_id?: string | null;
}

export interface VendorDraftItem {
  item_type: 'PRODUCT' | 'INGREDIENT';
  product_id: string | null;
  ingredient_id: string | null;
  sku: string;
  name: string;
  current_stock: number;
  min_stock_alert: number;
  base_unit: string;
  order_qty: number;
  order_unit: string;
  conversion_factor: number;
  estimated_unit_cost: number;
  estimated_subtotal: number;
  trigger_reason: string;
  urgency: 'CRITICAL' | 'WARNING';
}

export interface VendorRestockDraft {
  draft_key: string;
  branch_id: string;
  branch_name: string;
  branch_location: string | null;
  vendor_id: string | null;
  vendor_name: string | null;
  vendor_whatsapp: string | null;
  contact_person: string | null;
  lead_time_days: number;
  items: VendorDraftItem[];
  estimated_total: number;
  critical_count: number;
}

export function buildVendorRestockDrafts(params: {
  products: ProductRestockCandidate[];
  ingredients: IngredientRestockCandidate[];
  vendors: VendorLite[];
  activeOrderedItems: ActiveOrderedKey[];
  targetCoverDays?: number;
}): VendorRestockDraft[] {
  const {
    products,
    ingredients,
    vendors,
    activeOrderedItems,
    targetCoverDays = 7,
  } = params;

  const vendorMap = new Map<string, VendorLite>();
  vendors.forEach((v) => vendorMap.set(v.id, v));

  // Build anti-spam set of items currently in ORDERED status
  const lockedKeys = new Set<string>();
  for (const active of activeOrderedItems) {
    if (active.item_type === 'PRODUCT' && active.product_id) {
      lockedKeys.add(`${active.branch_id}:PRODUCT:${active.product_id}`);
    } else if (active.item_type === 'INGREDIENT' && active.ingredient_id) {
      lockedKeys.add(`${active.branch_id}:INGREDIENT:${active.ingredient_id}`);
    }
  }

  const groups = new Map<string, VendorRestockDraft>();

  function getOrCreateGroup(
    branchId: string,
    branchName: string,
    branchLocation: string | null | undefined,
    vendorId: string | null | undefined
  ): VendorRestockDraft {
    const cleanVendorId = vendorId && vendorMap.has(vendorId) ? vendorId : null;
    const key = `${branchId}::${cleanVendorId || 'UNASSIGNED'}`;
    const existing = groups.get(key);
    if (existing) return existing;

    const vendor = cleanVendorId ? vendorMap.get(cleanVendorId) || null : null;
    const created: VendorRestockDraft = {
      draft_key: key,
      branch_id: branchId,
      branch_name: branchName,
      branch_location: branchLocation || null,
      vendor_id: cleanVendorId,
      vendor_name: vendor?.name || null,
      vendor_whatsapp: vendor?.whatsapp_number || null,
      contact_person: vendor?.contact_person || null,
      lead_time_days: vendor?.lead_time_days ?? 1,
      items: [],
      estimated_total: 0,
      critical_count: 0,
    };
    groups.set(key, created);
    return created;
  }

  // 1. Evaluate DIRECT retail products
  for (const prod of products) {
    if (lockedKeys.has(`${prod.branch_id}:PRODUCT:${prod.id}`)) continue;

    const vendor = prod.vendor_id ? vendorMap.get(prod.vendor_id) : undefined;
    const leadDays = vendor?.lead_time_days ?? 1;
    const velocity = Math.max(0, prod.daily_velocity || 0);
    const daysOfCover = velocity > 0 ? prod.stock / velocity : null;

    const belowAlert = prod.stock <= prod.min_stock_alert;
    const leadTimeRisk = daysOfCover !== null && daysOfCover <= leadDays + 1;

    if (!belowAlert && !leadTimeRisk) continue;

    const targetStock =
      Math.ceil(velocity * Math.max(targetCoverDays, leadDays + 3)) + prod.min_stock_alert;
    const rawNeed = Math.max(1, targetStock - prod.stock);
    const moq = Math.max(1, Math.round(prod.min_order_qty || 1));
    const orderQty = Math.max(moq, rawNeed);
    const estUnitCost = Math.max(0, Math.round(prod.cost_price || 0));
    const subtotal = orderQty * estUnitCost;
    const urgency: 'CRITICAL' | 'WARNING' =
      prod.stock <= 0 || (daysOfCover !== null && daysOfCover <= leadDays)
        ? 'CRITICAL'
        : 'WARNING';

    const reason =
      prod.stock <= 0
        ? 'Stok habis (0 pcs)'
        : belowAlert
        ? `Sisa ${prod.stock} pcs (<= batas min ${prod.min_stock_alert})`
        : `Prediksi habis ±${Math.round((daysOfCover || 0) * 10) / 10} hari (waktu kirim vendor ${leadDays} hari)`;

    const group = getOrCreateGroup(
      prod.branch_id,
      prod.branch_name,
      prod.branch_location,
      prod.vendor_id
    );
    group.items.push({
      item_type: 'PRODUCT',
      product_id: prod.id,
      ingredient_id: null,
      sku: prod.sku,
      name: prod.name,
      current_stock: prod.stock,
      min_stock_alert: prod.min_stock_alert,
      base_unit: 'pcs',
      order_qty: orderQty,
      order_unit: 'pcs',
      conversion_factor: 1,
      estimated_unit_cost: estUnitCost,
      estimated_subtotal: subtotal,
      trigger_reason: reason,
      urgency,
    });
    group.estimated_total += subtotal;
    if (urgency === 'CRITICAL') group.critical_count += 1;
  }

  // 2. Evaluate Raw Ingredients (F&B)
  for (const ing of ingredients) {
    if (lockedKeys.has(`${ing.branch_id}:INGREDIENT:${ing.id}`)) continue;

    const vendor = ing.vendor_id ? vendorMap.get(ing.vendor_id) : undefined;
    const leadDays = vendor?.lead_time_days ?? 1;
    const usage = Math.max(0, ing.daily_usage || 0);
    const daysOfCover = usage > 0 ? ing.current_stock / usage : null;

    const belowAlert = ing.current_stock <= ing.min_stock_alert;
    const leadTimeRisk = daysOfCover !== null && daysOfCover <= leadDays + 1;

    if (!belowAlert && !leadTimeRisk) continue;

    const targetBase =
      Math.ceil(usage * Math.max(targetCoverDays, leadDays + 3)) +
      Math.max(0, ing.min_stock_alert);
    // Ensure when min_stock_alert = current_stock = 0 and usage = 0 we don't trigger unless min_stock_alert > 0 or usage > 0
    if (targetBase <= 0 && ing.min_stock_alert <= 0 && usage <= 0) continue;

    const deficitBase = Math.max(
      ing.conversion_factor > 1 ? ing.conversion_factor : 1,
      targetBase - ing.current_stock
    );

    const hasPurchaseUnit = Boolean(ing.purchase_unit && ing.conversion_factor > 1);
    const conv = hasPurchaseUnit ? ing.conversion_factor : 1;
    const orderUnit = hasPurchaseUnit ? ing.purchase_unit! : ing.base_unit;
    const moq = Math.max(1, Number(ing.min_order_qty || 1));

    const orderQty = Math.max(moq, Math.ceil(deficitBase / conv));
    const estUnitCost = Math.max(0, Math.round((ing.cost_per_1000_units * conv) / 1000));
    const subtotal = Math.round(orderQty * estUnitCost);

    const urgency: 'CRITICAL' | 'WARNING' =
      ing.current_stock <= 0 || (daysOfCover !== null && daysOfCover <= leadDays)
        ? 'CRITICAL'
        : 'WARNING';

    const reason =
      ing.current_stock <= 0
        ? `Bahan habis (0 ${ing.base_unit})`
        : belowAlert
        ? `Sisa ${ing.current_stock.toLocaleString('id-ID')} ${ing.base_unit} (<= min ${ing.min_stock_alert.toLocaleString('id-ID')})`
        : `Cukup ±${Math.round((daysOfCover || 0) * 10) / 10} hari (kirim vendor ${leadDays} hari)`;

    const group = getOrCreateGroup(
      ing.branch_id,
      ing.branch_name,
      ing.branch_location,
      ing.vendor_id
    );
    group.items.push({
      item_type: 'INGREDIENT',
      product_id: null,
      ingredient_id: ing.id,
      sku: ing.sku,
      name: ing.name,
      current_stock: ing.current_stock,
      min_stock_alert: ing.min_stock_alert,
      base_unit: ing.base_unit,
      order_qty: orderQty,
      order_unit: orderUnit,
      conversion_factor: conv,
      estimated_unit_cost: estUnitCost,
      estimated_subtotal: subtotal,
      trigger_reason: reason,
      urgency,
    });
    group.estimated_total += subtotal;
    if (urgency === 'CRITICAL') group.critical_count += 1;
  }

  return Array.from(groups.values()).sort((a, b) => {
    // Assigned vendors with critical items come first
    if ((a.vendor_id ? 0 : 1) !== (b.vendor_id ? 0 : 1)) {
      return a.vendor_id ? -1 : 1;
    }
    if (b.critical_count !== a.critical_count) {
      return b.critical_count - a.critical_count;
    }
    return b.estimated_total - a.estimated_total;
  });
}
