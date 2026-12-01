import { z } from 'zod';
import { pgUuid } from './pg-uuid';

export const createVendorSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Nama vendor minimal 2 karakter')
    .max(120, 'Nama vendor maksimal 120 karakter'),
  contact_person: z.string().trim().max(100).optional().nullable(),
  whatsapp_number: z
    .string()
    .trim()
    .min(9, 'Nomor WhatsApp minimal 9 digit')
    .max(30, 'Nomor WhatsApp terlalu panjang'),
  category: z.string().trim().min(1).max(80).default('Umum'),
  lead_time_days: z.number().int().min(0).max(60).default(1),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const updateVendorSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  contact_person: z.string().trim().max(100).optional().nullable(),
  whatsapp_number: z.string().trim().min(9).max(30).optional(),
  category: z.string().trim().min(1).max(80).optional(),
  lead_time_days: z.number().int().min(0).max(60).optional(),
  notes: z.string().trim().max(500).optional().nullable(),
  is_active: z.boolean().optional(),
});

export const poItemApproveSchema = z
  .object({
    item_type: z.enum(['PRODUCT', 'INGREDIENT']),
    product_id: pgUuid('Format ID produk tidak valid').optional().nullable(),
    ingredient_id: pgUuid('Format ID bahan tidak valid').optional().nullable(),
    order_qty: z.number().positive('Kuantitas pesan harus > 0').max(1000000),
    order_unit: z.string().trim().min(1).max(40).default('pcs'),
    conversion_factor: z.number().positive().max(1000000).default(1),
    estimated_unit_cost: z.number().int().nonnegative().default(0),
  })
  .refine(
    (d) =>
      (d.item_type === 'PRODUCT' && Boolean(d.product_id)) ||
      (d.item_type === 'INGREDIENT' && Boolean(d.ingredient_id)),
    {
      message: 'ID produk atau bahan baku wajib sesuai dengan tipe item',
    }
  );

export const approvePurchaseOrderSchema = z.object({
  branch_id: pgUuid('Format ID cabang tidak valid'),
  vendor_id: pgUuid('Pilih vendor tujuan terlebih dahulu'),
  items: z.array(poItemApproveSchema).min(1, 'Minimal 1 barang dalam pesanan'),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const receivePurchaseOrderSchema = z.object({
  note: z.string().trim().max(500).optional().nullable(),
});

export const updateMorningWaSettingsSchema = z.object({
  owner_whatsapp: z.string().trim().max(30).optional().nullable(),
  wa_morning_enabled: z.boolean(),
});
