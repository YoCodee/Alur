import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { wasteProductSchema } from '@/lib/validators/stock';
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
    const parsed = wasteProductSchema.safeParse(json);

    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => i.message).join(', ');
      return apiError('VALIDATION_ERROR', msg || 'Data barang rusak tidak valid', 400);
    }

    const { product_id, quantity, reason } = parsed.data;

    const { error: rpcError } = await supabase.rpc('record_product_waste', {
      p_product_id: product_id,
      p_qty: quantity,
      p_reason: reason,
    });

    if (rpcError) {
      return handleApiError(rpcError);
    }

    return apiSuccess({
      product_id,
      quantity,
      message: 'Produk rusak/waste berhasil dicatat.',
    });
  } catch (error) {
    return handleApiError(error);
  }
}
