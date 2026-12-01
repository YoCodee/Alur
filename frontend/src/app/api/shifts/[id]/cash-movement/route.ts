import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { apiSuccess, apiError, handleApiError } from '@/lib/api-response';
import { shiftCashMovementSchema } from '@/lib/validators/shifts';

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
    const parsed = shiftCashMovementSchema.safeParse(body);

    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', ');
      return apiError('VALIDATION_ERROR', `Data kas laci tidak valid: ${issues}`, 400, parsed.error.flatten());
    }

    const { movement_type, amount, reason } = parsed.data;

    const { data: movementId, error: rpcErr } = await supabase.rpc('record_shift_cash_movement', {
      p_shift_id: shiftId,
      p_movement_type: movement_type,
      p_amount: amount,
      p_reason: reason,
    });

    if (rpcErr) {
      return handleApiError(rpcErr);
    }

    const { data: movement } = await supabase
      .from('shift_cash_movements')
      .select('*')
      .eq('id', movementId)
      .single();

    return apiSuccess(movement ?? { id: movementId }, undefined, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
