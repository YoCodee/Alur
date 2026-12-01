import { describe, expect, it } from 'vitest';
import {
  approvePurchaseOrderSchema,
  createVendorSchema,
  updateMorningWaSettingsSchema,
} from '@/lib/validators/vendors';

describe('Vendor & Purchase Order Validators', () => {
  const sampleId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';

  it('validates vendor creation', () => {
    const res = createVendorSchema.safeParse({
      name: 'Roastery Nusantara',
      contact_person: 'Mas Dimas',
      whatsapp_number: '081234567890',
      category: 'Kopi',
      lead_time_days: 2,
    });
    expect(res.success).toBe(true);
  });

  it('validates PO approval payload and rejects mismatched item_type/id', () => {
    const valid = approvePurchaseOrderSchema.safeParse({
      branch_id: sampleId,
      vendor_id: sampleId,
      items: [
        {
          item_type: 'INGREDIENT',
          ingredient_id: sampleId,
          order_qty: 5,
          order_unit: 'Liter',
          conversion_factor: 1000,
          estimated_unit_cost: 19000,
        },
      ],
    });
    expect(valid.success).toBe(true);

    const invalid = approvePurchaseOrderSchema.safeParse({
      branch_id: sampleId,
      vendor_id: sampleId,
      items: [
        {
          item_type: 'PRODUCT',
          ingredient_id: sampleId, // wrong field for PRODUCT
          order_qty: 5,
        },
      ],
    });
    expect(invalid.success).toBe(false);
  });

  it('validates morning WA settings', () => {
    expect(
      updateMorningWaSettingsSchema.safeParse({
        owner_whatsapp: '081234567890',
        wa_morning_enabled: true,
      }).success
    ).toBe(true);
  });
});
