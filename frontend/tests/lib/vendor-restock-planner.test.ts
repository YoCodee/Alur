import { describe, expect, it } from 'vitest';
import { buildVendorRestockDrafts } from '@/lib/stock/vendor-restock-planner';

describe('buildVendorRestockDrafts (Vendor Auto-Restock & Anti-Spam Lock)', () => {
  const vendors = [
    {
      id: 'v-1',
      name: 'Grosir Susu & Roti',
      contact_person: 'Pak Hendra',
      whatsapp_number: '6281200001001',
      lead_time_days: 2,
    },
  ];

  it('consolidates multiple low items for the same branch+vendor into 1 draft PO and enforces MOQ', () => {
    const drafts = buildVendorRestockDrafts({
      vendors,
      activeOrderedItems: [],
      products: [
        {
          id: 'p-1',
          branch_id: 'b-1',
          branch_name: 'Malioboro',
          sku: 'KP-007',
          name: 'Air Mineral',
          stock: 5,
          min_stock_alert: 10,
          cost_price: 2000,
          vendor_id: 'v-1',
          min_order_qty: 24,
          daily_velocity: 2,
        },
      ],
      ingredients: [
        {
          id: 'i-1',
          branch_id: 'b-1',
          branch_name: 'Malioboro',
          sku: 'BHN-SUSU',
          name: 'Susu UHT',
          base_unit: 'ml',
          purchase_unit: 'Liter',
          conversion_factor: 1000,
          current_stock: 500,
          min_stock_alert: 2000,
          cost_per_1000_units: 19000,
          vendor_id: 'v-1',
          min_order_qty: 5,
          daily_usage: 500,
        },
      ],
    });

    expect(drafts).toHaveLength(1);
    expect(drafts[0].vendor_id).toBe('v-1');
    expect(drafts[0].items).toHaveLength(2);
    // Air Mineral: target = ceil(2*7)+10 = 24, rawNeed = 19 -> MOQ 24 wins
    expect(drafts[0].items[0].order_qty).toBe(24);
    // Susu UHT: purchase_unit = Liter (1000 ml), target = ceil(500*7)+2000 = 5500, deficit = 5000ml = 5 Liter
    expect(drafts[0].items[1].order_unit).toBe('Liter');
    expect(drafts[0].items[1].order_qty).toBe(5);
  });

  it('locks out items that already have an active ORDERED PO (anti-spam)', () => {
    const drafts = buildVendorRestockDrafts({
      vendors,
      activeOrderedItems: [
        { branch_id: 'b-1', item_type: 'INGREDIENT', ingredient_id: 'i-1' },
      ],
      products: [],
      ingredients: [
        {
          id: 'i-1',
          branch_id: 'b-1',
          branch_name: 'Malioboro',
          sku: 'BHN-SUSU',
          name: 'Susu UHT',
          base_unit: 'ml',
          purchase_unit: 'Liter',
          conversion_factor: 1000,
          current_stock: 100, // critically low, but already ORDERED!
          min_stock_alert: 2000,
          cost_per_1000_units: 19000,
          vendor_id: 'v-1',
          min_order_qty: 2,
          daily_usage: 500,
        },
      ],
    });

    expect(drafts).toHaveLength(0);
  });
});
