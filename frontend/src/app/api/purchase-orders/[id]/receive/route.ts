import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { receivePurchaseOrderSchema } from '@/lib/validators/vendors';
import { apiSuccess, apiError, handleApiError } from '@/lib/api-response';

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const poId = params.id;
    const json = await request.json().catch(() => ({}));
    const parsed = receivePurchaseOrderSchema.safeParse(json);

    if (!parsed.success) {
      return apiError('VALIDATION_ERROR', 'Catatan penerimaan tidak valid', 400);
    }

    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return apiError('UNAUTHENTICATED', 'Silakan masuk terlebih dahulu.', 401);
    }

    const { error: rpcError } = await supabase.rpc('receive_purchase_order', {
      p_po_id: poId,
      p_note: parsed.data.note ?? null,
    });

    if (rpcError) {
      return handleApiError(rpcError);
    }

    return apiSuccess({
      po_id: poId,
      status: 'RECEIVED',
      message: 'Barang diterima dan stok gudang cabang telah ditambahkan otomatis.',
    });
  } catch (error) {
    return handleApiError(error);
  }
}
