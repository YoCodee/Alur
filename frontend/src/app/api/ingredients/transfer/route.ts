import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { transferIngredientSchema } from '@/lib/validators/ingredients';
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
    const parsed = transferIngredientSchema.safeParse(json);

    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => i.message).join(', ');
      return apiError('VALIDATION_ERROR', msg || 'Data transfer bahan tidak valid', 400);
    }

    const { from_ingredient_id, to_ingredient_id, quantity, recommendation_id } = parsed.data;

    const { data: transferId, error: rpcError } = await supabase.rpc('transfer_ingredient', {
      p_from_ingredient_id: from_ingredient_id,
      p_to_ingredient_id: to_ingredient_id,
      p_qty: quantity,
      p_recommendation_id: recommendation_id ?? null,
    });

    if (rpcError) {
      return handleApiError(rpcError);
    }

    return apiSuccess({
      transfer_id: transferId,
      message: 'Mutasi bahan baku antarcabang berhasil diproses.',
    });
  } catch (error) {
    return handleApiError(error);
  }
}
