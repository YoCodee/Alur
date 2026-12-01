import { z } from 'zod';
import { pgUuid } from './pg-uuid';

export const SHIFT_LABELS = [
  'Shift Pagi',
  'Shift Siang',
  'Shift Sore',
  'Shift Malam',
  'Full Day',
] as const;

export const openShiftSchema = z.object({
  branch_id: pgUuid('ID cabang tidak valid'),
  opening_cash: z.coerce
    .number()
    .int('Modal awal harus bilangan bulat Rupiah')
    .min(0, 'Modal awal tidak boleh negatif')
    .max(500_000_000, 'Modal awal terlalu besar'),
  shift_label: z
    .string()
    .trim()
    .min(2, 'Nama shift minimal 2 karakter')
    .max(60, 'Nama shift maksimal 60 karakter')
    .default('Shift Pagi'),
  notes: z.string().trim().max(300).optional().nullable(),
});

export const shiftCashMovementSchema = z.object({
  movement_type: z.enum(['CASH_IN', 'CASH_OUT']),
  amount: z.coerce
    .number()
    .int('Nominal harus bilangan bulat Rupiah')
    .positive('Nominal harus lebih dari Rp 0')
    .max(500_000_000, 'Nominal terlalu besar'),
  reason: z
    .string()
    .trim()
    .min(3, 'Keterangan wajib diisi minimal 3 karakter')
    .max(250, 'Keterangan maksimal 250 karakter'),
});

export const closeShiftSchema = z.object({
  actual_cash: z.coerce
    .number()
    .int('Uang fisik laci harus bilangan bulat Rupiah')
    .min(0, 'Uang fisik laci tidak boleh negatif')
    .max(1_000_000_000, 'Nominal terlalu besar'),
  notes: z.string().trim().max(500).optional().nullable(),
});

export type OpenShiftInput = z.infer<typeof openShiftSchema>;
export type ShiftCashMovementInput = z.infer<typeof shiftCashMovementSchema>;
export type CloseShiftInput = z.infer<typeof closeShiftSchema>;
