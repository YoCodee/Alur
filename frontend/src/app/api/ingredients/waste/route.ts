import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { wasteIngredientSchema } from '@/lib/validators/ingredients';
import { apiSuccess, apiError, handleApiError } from '@/lib/api-response';

export async function POST(request: NextRequest) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return apiError('UNAUTHENTICATED', 'Silakan masuk terlebih dahulu.', 401);
    }

    const json = await request.json();
    const parsed = wasteIngredientSchema.safeParse(json);

    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => i.message).join(', ');
      return apiError('VALIDATION_ERROR', msg || 'Data pencatatan waste tidak valid', 400);
    }

    const { ingredient_id, quantity, reason } = parsed.data;

    const { error: rpcError } = await supabase.rpc('record_ingredient_waste', {
      p_ingredient_id: ingredient_id,
      p_qty: quantity,
      p_reason: reason,
    });

    if (rpcError) {
      return handleApiError(rpcError);
    }

    return apiSuccess({
      ingredient_id,
      quantity,
      message: 'Bahan rusak (waste) berhasil dicatat.',
    });
  } catch (error) {
    return handleApiError(error);
  }
}
