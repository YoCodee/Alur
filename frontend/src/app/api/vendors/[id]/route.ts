import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { updateVendorSchema } from '@/lib/validators/vendors';
import { normalizeWhatsAppNumber } from '@/lib/whatsapp/wa-dispatcher';
import { apiSuccess, apiError, handleApiError } from '@/lib/api-response';

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const vendorId = params.id;
    const json = await request.json();
    const parsed = updateVendorSchema.safeParse(json);

    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => i.message).join(', ');
      return apiError('VALIDATION_ERROR', msg || 'Data perubahan vendor tidak valid', 400);
    }

    const payload: Record<string, unknown> = {
      ...parsed.data,
      updated_at: new Date().toISOString(),
    };

    if (parsed.data.whatsapp_number !== undefined) {
      const norm = normalizeWhatsAppNumber(parsed.data.whatsapp_number);
      if (!norm) {
        return apiError('VALIDATION_ERROR', 'Nomor WhatsApp vendor tidak valid.', 400);
      }
      payload.whatsapp_number = norm;
    }

    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return apiError('UNAUTHENTICATED', 'Silakan masuk terlebih dahulu.', 401);

    const { data: profile } = await supabase
      .from('profiles')
      .select('org_id, role')
      .eq('id', user.id)
      .single();

    if (profile?.role !== 'OWNER') {
      return apiError('FORBIDDEN', 'Hanya pemilik usaha yang dapat mengubah vendor.', 403);
    }

    const { data: updated, error } = await supabase
      .from('vendors')
      .update(payload)
      .eq('id', vendorId)
      .eq('org_id', profile.org_id)
      .select()
      .single();

    if (error) return handleApiError(error);
    if (!updated) return apiError('NOT_FOUND', 'Vendor tidak ditemukan.', 404);

    return apiSuccess(updated);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const vendorId = params.id;
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return apiError('UNAUTHENTICATED', 'Silakan masuk terlebih dahulu.', 401);

    const { data: profile } = await supabase
      .from('profiles')
      .select('org_id, role')
      .eq('id', user.id)
      .single();

    if (profile?.role !== 'OWNER') {
      return apiError('FORBIDDEN', 'Hanya pemilik usaha yang dapat menghapus vendor.', 403);
    }

    const { data, error } = await supabase
      .from('vendors')
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq('id', vendorId)
      .eq('org_id', profile.org_id)
      .select('id, name')
      .single();

    if (error) return handleApiError(error);
    if (!data) return apiError('NOT_FOUND', 'Vendor tidak ditemukan.', 404);

    return apiSuccess({ message: `Vendor ${data.name} dinonaktifkan.` });
  } catch (error) {
    return handleApiError(error);
  }
}
