import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { updateMorningWaSettingsSchema } from '@/lib/validators/vendors';
import {
  dispatchWhatsAppMessage,
  normalizeWhatsAppNumber,
} from '@/lib/whatsapp/wa-dispatcher';
import { buildOrgMorningWaMessage } from '@/server/whatsapp/morning-briefing-sender';
import { apiSuccess, apiError, handleApiError } from '@/lib/api-response';

export const dynamic = 'force-dynamic';

/**
 * GET   -> returns owner's Morning WA settings + gateway status + live 3-card preview
 * PATCH -> updates `owner_whatsapp` & `wa_morning_enabled`
 * POST  -> sends an immediate test of the "3 Pertanyaan Pagi" WA briefing to the Owner!
 */
export async function GET() {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return apiError('UNAUTHENTICATED', 'Silakan masuk terlebih dahulu.', 401);
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('org_id, full_name, role')
      .eq('id', user.id)
      .single();

    if (!profile || profile.role !== 'OWNER') {
      return apiError('FORBIDDEN', 'Khusus pemilik usaha.', 403);
    }

    const { data: org, error: orgErr } = await supabase
      .from('organizations')
      .select('id, name, owner_whatsapp, wa_morning_enabled, last_wa_briefing_date')
      .eq('id', profile.org_id)
      .single();

    let orgName = 'Usaha Saya';
    let ownerWhatsapp: string | null = null;
    let waMorningEnabled = false;
    let lastWaBriefingDate: string | null = null;

    if (orgErr && orgErr.code === '42703') {
      const { data: orgFb } = await supabase
        .from('organizations')
        .select('id, name')
        .eq('id', profile.org_id)
        .single();
      orgName = orgFb?.name || orgName;
    } else if (org) {
      orgName = org.name;
      ownerWhatsapp = org.owner_whatsapp || null;
      waMorningEnabled = Boolean(org.wa_morning_enabled);
      lastWaBriefingDate = org.last_wa_briefing_date || null;
    }

    const preview = await buildOrgMorningWaMessage({
      supabase,
      orgId: profile.org_id,
      ownerName: profile.full_name || 'Owner',
      orgName,
    });

    return apiSuccess({
      owner_whatsapp: ownerWhatsapp,
      wa_morning_enabled: waMorningEnabled,
      last_wa_briefing_date: lastWaBriefingDate,
      gateway_configured: Boolean(process.env.WA_GATEWAY_TOKEN?.trim()),
      schedule_label: 'Setiap pagi pukul 07.00 WIB',
      preview_message: preview.message,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const json = await request.json();
    const parsed = updateMorningWaSettingsSchema.safeParse(json);

    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => i.message).join(', ');
      return apiError('VALIDATION_ERROR', msg || 'Pengaturan WA tidak valid', 400);
    }

    const rawPhone = parsed.data.owner_whatsapp?.trim() || '';
    let normalizedPhone: string | null = null;
    if (rawPhone) {
      normalizedPhone = normalizeWhatsAppNumber(rawPhone);
      if (!normalizedPhone) {
        return apiError(
          'VALIDATION_ERROR',
          'Nomor WhatsApp Owner tidak valid (gunakan 08xx atau 628xx).',
          400
        );
      }
    }

    if (parsed.data.wa_morning_enabled && !normalizedPhone) {
      return apiError(
        'VALIDATION_ERROR',
        'Isi nomor WhatsApp Owner terlebih dahulu sebelum mengaktifkan kiriman pagi.',
        400
      );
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

    if (!profile || profile.role !== 'OWNER') {
      return apiError('FORBIDDEN', 'Khusus pemilik usaha.', 403);
    }

    const { error } = await supabase
      .from('organizations')
      .update({
        owner_whatsapp: normalizedPhone,
        wa_morning_enabled: parsed.data.wa_morning_enabled,
      })
      .eq('id', profile.org_id);

    if (error) return handleApiError(error);

    return apiSuccess({
      owner_whatsapp: normalizedPhone,
      wa_morning_enabled: parsed.data.wa_morning_enabled,
      message: 'Pengaturan WhatsApp 3 Kartu Pagi berhasil disimpan.',
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const json = (await request.json().catch(() => ({}))) as { phone?: string };

    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return apiError('UNAUTHENTICATED', 'Silakan masuk terlebih dahulu.', 401);

    const { data: profile } = await supabase
      .from('profiles')
      .select('org_id, full_name, role')
      .eq('id', user.id)
      .single();

    if (!profile || profile.role !== 'OWNER') {
      return apiError('FORBIDDEN', 'Khusus pemilik usaha.', 403);
    }

    const { data: org } = await supabase
      .from('organizations')
      .select('name, owner_whatsapp')
      .eq('id', profile.org_id)
      .single();

    const targetPhone = json.phone?.trim() || org?.owner_whatsapp || '';
    const normalized = normalizeWhatsAppNumber(targetPhone);
    if (!normalized) {
      return apiError('VALIDATION_ERROR', 'Masukkan nomor WhatsApp tujuan terlebih dahulu.', 400);
    }

    const built = await buildOrgMorningWaMessage({
      supabase,
      orgId: profile.org_id,
      ownerName: profile.full_name || 'Owner',
      orgName: org?.name || 'Alur UMKM',
    });

    const dispatch = await dispatchWhatsAppMessage({
      phone: normalized,
      message: built.message,
    });

    return apiSuccess({
      message_text: built.message,
      wa_dispatch: dispatch,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
