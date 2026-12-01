import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { apiSuccess, apiError, handleApiError } from '@/lib/api-response';

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const poId = params.id;
    const json = (await request.json().catch(() => ({}))) as { reason?: string };

    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return apiError('UNAUTHENTICATED', 'Silakan masuk terlebih dahulu.', 401);
    }

    const { error: rpcError } = await supabase.rpc('cancel_purchase_order', {
      p_po_id: poId,
      p_reason: json.reason ?? null,
    });

    if (rpcError) {
      return handleApiError(rpcError);
    }

    return apiSuccess({
      po_id: poId,
      status: 'CANCELLED',
      message: 'Pesanan vendor dibatalkan.',
    });
  } catch (error) {
    return handleApiError(error);
  }
}
