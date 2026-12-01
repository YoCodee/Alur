import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { restockIngredientSchema } from '@/lib/validators/ingredients';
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
    const parsed = restockIngredientSchema.safeParse(json);

    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => i.message).join(', ');
      return apiError('VALIDATION_ERROR', msg || 'Data restock bahan tidak valid', 400);
    }

    const { ingredient_id, quantity, total_cost, use_purchase_unit, note } = parsed.data;

    const { error: rpcError } = await supabase.rpc('restock_ingredient', {
      p_ingredient_id: ingredient_id,
      p_qty: quantity,
      p_total_cost: total_cost ?? null,
      p_use_purchase_unit: use_purchase_unit ?? false,
      p_note: note ?? null,
    });

    if (rpcError) {
      return handleApiError(rpcError);
    }

    return apiSuccess({
      ingredient_id,
      quantity,
      use_purchase_unit,
      message: 'Stok bahan baku berhasil ditambahkan dan HPP resep diperbarui.',
    });
  } catch (error) {
    return handleApiError(error);
  }
}
