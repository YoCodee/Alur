import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createVendorSchema } from '@/lib/validators/vendors';
import { normalizeWhatsAppNumber } from '@/lib/whatsapp/wa-dispatcher';
import { apiSuccess, apiError, handleApiError } from '@/lib/api-response';

export async function GET() {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return apiError('UNAUTHENTICATED', 'Silakan masuk terlebih dahulu.', 401);
    }

    const { data, error } = await supabase
      .from('vendors')
      .select('id, org_id, name, contact_person, whatsapp_number, category, lead_time_days, notes, is_active, created_at')
      .eq('is_active', true)
      .order('name', { ascending: true });

    if (error) {
      if (error.code === '42P01') return apiSuccess([]);
      return handleApiError(error);
    }

    return apiSuccess(data || []);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const json = await request.json();
    const parsed = createVendorSchema.safeParse(json);

    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => i.message).join(', ');
      return apiError('VALIDATION_ERROR', msg || 'Data vendor tidak valid', 400);
    }

    const normalizedWa = normalizeWhatsAppNumber(parsed.data.whatsapp_number);
    if (!normalizedWa) {
      return apiError('VALIDATION_ERROR', 'Format nomor WhatsApp vendor tidak valid (gunakan 08xx atau 628xx).', 400);
    }

    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return apiError('UNAUTHENTICATED', 'Silakan masuk terlebih dahulu.', 401);
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('org_id, role')
      .eq('id', user.id)
      .single();

    if (profile?.role !== 'OWNER') {
      return apiError('FORBIDDEN', 'Hanya pemilik usaha yang dapat menambah vendor.', 403);
    }

    const { data: created, error } = await supabase
      .from('vendors')
      .insert({
        org_id: profile.org_id,
        name: parsed.data.name,
        contact_person: parsed.data.contact_person || null,
        whatsapp_number: normalizedWa,
        category: parsed.data.category,
        lead_time_days: parsed.data.lead_time_days,
        notes: parsed.data.notes || null,
        is_active: true,
      })
      .select()
      .single();

    if (error) return handleApiError(error);

    return apiSuccess(created, undefined, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
