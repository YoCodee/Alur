import { z } from 'zod';
import { pgUuid } from './pg-uuid';

export const INGREDIENT_UNITS = ['g', 'ml', 'pcs'] as const;
export const INVENTORY_MODES = ['DIRECT', 'RECIPE', 'NONE'] as const;

export const createIngredientSchema = z.object({
  branch_id: pgUuid('Format ID cabang tidak valid'),
  sku: z
    .string()
    .trim()
    .min(1, 'Kode bahan (SKU) wajib diisi')
    .max(50, 'Kode bahan maksimal 50 karakter'),
  name: z
    .string()
    .trim()
    .min(2, 'Nama bahan minimal 2 karakter')
    .max(150, 'Nama bahan maksimal 150 karakter'),
  category: z
    .string()
    .trim()
    .min(1, 'Kategori bahan wajib diisi')
    .max(80, 'Kategori maksimal 80 karakter')
    .default('Bahan Utama'),
  base_unit: z.enum(INGREDIENT_UNITS, {
    message: 'Satuan pakai harus g, ml, atau pcs',
  }),
  purchase_unit: z
    .string()
    .trim()
    .max(40, 'Satuan beli maksimal 40 karakter')
    .optional()
    .nullable(),
  conversion_factor: z
    .number()
    .positive('Faktor konversi harus lebih dari 0')
    .max(1000000, 'Faktor konversi terlalu besar')
    .default(1),
  min_stock_alert: z
    .number()
    .nonnegative('Batas stok minimum tidak boleh negatif')
    .max(10000000, 'Batas stok minimum melebihi batas')
    .default(0),
  cost_per_1000_units: z
    .number()
    .int('Harga modal per 1.000 unit harus bilangan bulat')
    .nonnegative('Harga modal tidak boleh negatif')
    .default(0),
  vendor_id: pgUuid('Format ID vendor tidak valid').optional().nullable(),
  min_order_qty: z.number().positive().max(1000000).optional(),
});

export const updateIngredientSchema = z.object({
  sku: z.string().trim().min(1).max(50).optional(),
  name: z.string().trim().min(2).max(150).optional(),
  category: z.string().trim().min(1).max(80).optional(),
  base_unit: z.enum(INGREDIENT_UNITS).optional(),
  purchase_unit: z.string().trim().max(40).optional().nullable(),
  conversion_factor: z.number().positive().max(1000000).optional(),
  min_stock_alert: z.number().nonnegative().max(10000000).optional(),
  cost_per_1000_units: z.number().int().nonnegative().optional(),
  vendor_id: pgUuid('Format ID vendor tidak valid').optional().nullable(),
  min_order_qty: z.number().positive().max(1000000).optional(),
  is_active: z.boolean().optional(),
});

export const restockIngredientSchema = z.object({
  ingredient_id: pgUuid('Format ID bahan baku tidak valid'),
  quantity: z
    .number()
    .positive('Jumlah restock harus lebih dari 0')
    .max(10000000, 'Jumlah restock melebihi batas'),
  total_cost: z
    .number()
    .int('Total harga beli harus bilangan bulat rupiah')
    .nonnegative('Total harga beli tidak boleh negatif')
    .optional()
    .nullable(),
  use_purchase_unit: z.boolean().optional().default(false),
  note: z.string().trim().max(500).optional().nullable(),
});

export const adjustIngredientSchema = z.object({
  ingredient_id: pgUuid('Format ID bahan baku tidak valid'),
  new_stock: z
    .number()
    .nonnegative('Stok fisik baru harus >= 0')
    .max(100000000, 'Stok fisik melebihi batas'),
  reason: z
    .string()
    .trim()
    .min(3, 'Alasan opname minimal 3 karakter')
    .max(500, 'Alasan opname maksimal 500 karakter'),
});

export const wasteIngredientSchema = z.object({
  ingredient_id: pgUuid('Format ID bahan baku tidak valid'),
  quantity: z
    .number()
    .positive('Jumlah bahan rusak/waste harus > 0')
    .max(10000000, 'Jumlah melebihi batas'),
  reason: z
    .string()
    .trim()
    .min(3, 'Alasan waste minimal 3 karakter')
    .max(500, 'Alasan waste maksimal 500 karakter'),
});

export const transferIngredientSchema = z
  .object({
    from_ingredient_id: pgUuid('Format ID bahan asal tidak valid'),
    to_ingredient_id: pgUuid('Format ID bahan tujuan tidak valid'),
    quantity: z
      .number()
      .positive('Jumlah transfer bahan harus > 0')
      .max(10000000, 'Jumlah transfer melebihi batas'),
    recommendation_id: pgUuid('Format ID rekomendasi tidak valid').optional().nullable(),
  })
  .refine((d) => d.from_ingredient_id !== d.to_ingredient_id, {
    message: 'Bahan asal dan bahan tujuan transfer tidak boleh sama',
    path: ['to_ingredient_id'],
  });

export const recipeItemInputSchema = z.object({
  ingredient_id: pgUuid('Format ID bahan baku tidak valid'),
  quantity_needed: z
    .number()
    .positive('Takaran per porsi harus lebih dari 0')
    .max(1000000, 'Takaran melebihi batas wajar'),
});

export const modifierInputSchema = z.object({
  id: pgUuid('Format ID modifier tidak valid').optional().nullable(),
  name: z
    .string()
    .trim()
    .min(1, 'Nama opsi tambahan wajib diisi')
    .max(100, 'Nama opsi maksimal 100 karakter'),
  extra_price: z
    .number()
    .int('Harga tambahan harus bilangan bulat rupiah')
    .nonnegative('Harga tambahan tidak boleh negatif')
    .default(0),
  ingredient_id: pgUuid('Format ID bahan modifier tidak valid').optional().nullable(),
  quantity_needed: z
    .number()
    .nonnegative('Takaran bahan modifier tidak boleh negatif')
    .max(1000000)
    .default(0),
});

export const saveProductRecipeSchema = z
  .object({
    inventory_mode: z.enum(INVENTORY_MODES),
    recipe_items: z.array(recipeItemInputSchema).default([]),
    modifiers: z.array(modifierInputSchema).optional().nullable(),
  })
  .refine(
    (data) => data.inventory_mode !== 'RECIPE' || data.recipe_items.length > 0,
    {
      message: 'Menu dengan mode Resep (RECIPE) wajib memiliki minimal 1 bahan baku',
      path: ['recipe_items'],
    }
  );

export type CreateIngredientInput = z.infer<typeof createIngredientSchema>;
export type UpdateIngredientInput = z.infer<typeof updateIngredientSchema>;
export type SaveProductRecipeInput = z.infer<typeof saveProductRecipeSchema>;
