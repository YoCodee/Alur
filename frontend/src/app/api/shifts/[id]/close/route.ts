import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { apiSuccess, apiError, handleApiError } from '@/lib/api-response';
import { closeShiftSchema } from '@/lib/validators/shifts';
import { evaluateShiftCashVariance } from '@/lib/pos/shift-calculator';

export async function POST(
  request: NextRequest,
  context: { params: { id: string } }
) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return apiError('UNAUTHENTICATED', 'Silakan login terlebih dahulu.', 401);
    }

    const shiftId = context.params.id;
    const body = await request.json();
    const parsed = closeShiftSchema.safeParse(body);

    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', ');
      return apiError('VALIDATION_ERROR', `Data tutup shift tidak valid: ${issues}`, 400, parsed.error.flatten());
    }

    const { actual_cash, notes } = parsed.data;

    const { data: zReport, error: rpcErr } = await supabase.rpc('close_pos_shift', {
      p_shift_id: shiftId,
      p_actual_cash: actual_cash,
      p_notes: notes ?? null,
    });

    if (rpcErr) {
      return handleApiError(rpcErr);
    }

    const reportObj = (zReport ?? {}) as Record<string, unknown>;
    const expectedCash = Number(reportObj.expected_cash ?? 0);
    const variance = evaluateShiftCashVariance(expectedCash, actual_cash);

    return apiSuccess({
      z_report: reportObj,
      variance,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
