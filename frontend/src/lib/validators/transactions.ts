import { z } from 'zod';
import { pgUuid } from './pg-uuid';

export const transactionItemSchema = z.object({
  product_id: pgUuid('Format ID produk tidak valid'),
  quantity: z
    .number()
    .int('Jumlah produk harus berupa bilangan bulat')
    .positive('Jumlah produk minimal 1')
    .max(99999, 'Jumlah produk melebihi batas wajar'),
  modifiers: z.array(pgUuid('Format ID modifier tidak valid')).optional(),
  note: z.string().trim().max(200, 'Catatan item maksimal 200 karakter').optional().nullable(),
});

export const PAYMENT_METHODS = ['CASH', 'QRIS', 'TRANSFER', 'QRIS_SIM'] as const;

export const createSaleSchema = z.object({
  branch_id: pgUuid('Format ID cabang tidak valid'),
  items: z
    .array(transactionItemSchema)
    .min(1, 'Keranjang transaksi tidak boleh kosong'),
  payment_method: z.enum(PAYMENT_METHODS).default('CASH'),
  input_method: z.enum(['MANUAL', 'VOICE', 'IMPORT', 'DEMO']).default('MANUAL'),
  voice_transcript: z.string().trim().max(1000).optional().nullable(),
  client_tx_id: pgUuid('Format client_tx_id tidak valid').optional().nullable(),
  cash_tendered: z
    .number()
    .int('Nominal uang bayar harus berupa bilangan bulat')
    .nonnegative('Nominal uang bayar tidak boleh negatif')
    .optional()
    .nullable(),
});

export const voidSaleSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(3, 'Alasan pembatalan minimal 3 karakter')
    .max(500, 'Alasan pembatalan maksimal 500 karakter'),
  return_stock: z.boolean().optional().default(true),
});

export type TransactionItemInput = z.infer<typeof transactionItemSchema>;
export type CreateSaleInput = z.infer<typeof createSaleSchema>;
export type VoidSaleInput = z.infer<typeof voidSaleSchema>;
