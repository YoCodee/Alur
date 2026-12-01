import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { adjustIngredientSchema } from '@/lib/validators/ingredients';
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
    const parsed = adjustIngredientSchema.safeParse(json);

    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => i.message).join(', ');
      return apiError('VALIDATION_ERROR', msg || 'Data opname bahan tidak valid', 400);
    }

    const { ingredient_id, new_stock, reason } = parsed.data;

    const { error: rpcError } = await supabase.rpc('adjust_ingredient', {
      p_ingredient_id: ingredient_id,
      p_new_stock: new_stock,
      p_reason: reason,
    });

    if (rpcError) {
      return handleApiError(rpcError);
    }

    return apiSuccess({
      ingredient_id,
      new_stock,
      message: 'Opname fisik bahan baku berhasil disimpan.',
    });
  } catch (error) {
    return handleApiError(error);
  }
}
