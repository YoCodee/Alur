import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getBusinessDate } from '@/lib/date';
import { dispatchWhatsAppMessage } from '@/lib/whatsapp/wa-dispatcher';
import { buildOrgMorningWaMessage } from '@/server/whatsapp/morning-briefing-sender';
import { apiSuccess, apiError, handleApiError } from '@/lib/api-response';

export const dynamic = 'force-dynamic';

/**
 * Daily 07:00 WIB Cron Endpoint (`0 0 * * *` UTC in `vercel.json`).
 *
 * Sends the "3 Pertanyaan Pagi" WhatsApp briefing to every organization with:
 * - `wa_morning_enabled = true`
 * - `owner_whatsapp` set
 * - `last_wa_briefing_date` != today (WIB) — idempotent anti-duplicate guard!
 */
async function runMorningCron(request: NextRequest) {
  try {
    const expectedSecret = process.env.CRON_SECRET?.trim();
    const authHeader = request.headers.get('authorization') || '';

    if (!expectedSecret || authHeader !== `Bearer ${expectedSecret}`) {
      return apiError('FORBIDDEN', 'Kunci otorisasi cron tidak valid.', 403);
    }

    if (!process.env.WA_GATEWAY_TOKEN?.trim()) {
      return apiError(
        'VALIDATION_ERROR',
        'WA_GATEWAY_TOKEN belum dikonfigurasi pada server untuk pengiriman terjadwal otomatis.',
        400
      );
    }

    const admin = createAdminClient();
    const todayWib = getBusinessDate();

    const { data: orgs, error: orgError } = await admin
      .from('organizations')
      .select('id, name, owner_whatsapp, last_wa_briefing_date')
      .eq('wa_morning_enabled', true)
      .not('owner_whatsapp', 'is', null);

    if (orgError) return handleApiError(orgError);

    const eligible = (orgs || []).filter(
      (o) => o.owner_whatsapp && o.last_wa_briefing_date !== todayWib
    );

    let sentCount = 0;
    let failedCount = 0;

    for (const org of eligible) {
      // Find primary owner display name
      const { data: ownerProf } = await admin
        .from('profiles')
        .select('full_name')
        .eq('org_id', org.id)
        .eq('role', 'OWNER')
        .limit(1)
        .maybeSingle();

      const built = await buildOrgMorningWaMessage({
        supabase: admin,
        orgId: org.id,
        ownerName: ownerProf?.full_name || 'Owner',
        orgName: org.name,
      });

      const res = await dispatchWhatsAppMessage({
        phone: org.owner_whatsapp!,
        message: built.message,
      });

      if (res.sent_via_api) {
        await admin
          .from('organizations')
          .update({ last_wa_briefing_date: todayWib })
          .eq('id', org.id);
        sentCount += 1;
      } else {
        failedCount += 1;
      }

      // Polite spacing between multi-tenant gateway calls
      if (eligible.length > 1) {
        await new Promise((resolve) => setTimeout(resolve, 1200));
      }
    }

    return apiSuccess({
      business_date: todayWib,
      eligible_orgs: eligible.length,
      sent: sentCount,
      failed: failedCount,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function GET(request: NextRequest) {
  return runMorningCron(request);
}

export async function POST(request: NextRequest) {
  return runMorningCron(request);
}
