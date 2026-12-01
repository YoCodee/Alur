import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { apiSuccess, apiError, handleApiError } from '@/lib/api-response';
import { openShiftSchema } from '@/lib/validators/shifts';
import { calculateShiftSummary } from '@/lib/pos/shift-calculator';

function isMissingShiftTableError(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  const code = err.code ?? '';
  const msg = (err.message ?? '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('pos_shifts') && (msg.includes('does not exist') || msg.includes('schema cache'))
  );
}

export async function GET(request: NextRequest) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return apiError('UNAUTHENTICATED', 'Silakan login terlebih dahulu.', 401);
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('org_id, role, branch_id')
      .eq('id', user.id)
      .single();

    if (!profile) {
      return apiError('FORBIDDEN', 'Profil pengguna tidak ditemukan.', 403);
    }

    const { searchParams } = new URL(request.url);
    const requestedBranchId = searchParams.get('branch_id');
    const status = searchParams.get('status'); // OPEN | CLOSED | ALL
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '30', 10)));

    const effectiveBranchId =
      profile.role === 'CASHIER' ? profile.branch_id : requestedBranchId || null;

    // Fetch branches map for display names
    const { data: branches } = await supabase
      .from('branches')
      .select('id, name')
      .eq('org_id', profile.org_id);
    const branchNameMap = new Map<string, string>();
    (branches ?? []).forEach((b) => branchNameMap.set(b.id, b.name));

    let shiftQuery = supabase
      .from('pos_shifts')
      .select('*')
      .eq('org_id', profile.org_id)
      .order('opened_at', { ascending: false })
      .limit(limit);

    if (effectiveBranchId) {
      shiftQuery = shiftQuery.eq('branch_id', effectiveBranchId);
    }
    if (status && status !== 'ALL') {
      shiftQuery = shiftQuery.eq('status', status);
    }

    const { data: shifts, error: shiftErr } = await shiftQuery;

    if (shiftErr) {
      if (isMissingShiftTableError(shiftErr)) {
        return apiSuccess({
          schema_ready: false,
          active_shift: null,
          shifts: [],
        });
      }
      return handleApiError(shiftErr);
    }

    const enrichedShifts = (shifts ?? []).map((s) => ({
      ...s,
      branch_name: branchNameMap.get(s.branch_id) || 'Cabang',
    }));

    // Locate active OPEN shift for effective branch (if branch specified)
    let activeShift: (Record<string, unknown> & {
      live_summary?: ReturnType<typeof calculateShiftSummary>;
      cash_movements?: unknown[];
    }) | null = null;

    if (effectiveBranchId) {
      const openRow = enrichedShifts.find(
        (s) => s.branch_id === effectiveBranchId && s.status === 'OPEN'
      );

      let targetOpen = openRow ?? null;
      if (!targetOpen && status === 'CLOSED') {
        const { data: openLookup } = await supabase
          .from('pos_shifts')
          .select('*')
          .eq('org_id', profile.org_id)
          .eq('branch_id', effectiveBranchId)
          .eq('status', 'OPEN')
          .maybeSingle();
        if (openLookup) {
          targetOpen = {
            ...openLookup,
            branch_name: branchNameMap.get(openLookup.branch_id) || 'Cabang',
          };
        }
      }

      if (targetOpen) {
        const [{ data: shiftTxs }, { data: movements }] = await Promise.all([
          supabase
            .from('transactions')
            .select('status, payment_method, total_revenue')
            .eq('org_id', profile.org_id)
            .eq('shift_id', targetOpen.id),
          supabase
            .from('shift_cash_movements')
            .select('*')
            .eq('org_id', profile.org_id)
            .eq('shift_id', targetOpen.id)
            .order('created_at', { ascending: false }),
        ]);

        const liveSummary = calculateShiftSummary(
          Number(targetOpen.opening_cash || 0),
          (shiftTxs ?? []).map((t) => ({
            status: t.status,
            payment_method: t.payment_method,
            total_revenue: Number(t.total_revenue || 0),
          })),
          (movements ?? []).map((m) => ({
            movement_type: m.movement_type,
            amount: Number(m.amount || 0),
          }))
        );

        activeShift = {
          ...targetOpen,
          live_summary: liveSummary,
          cash_movements: movements ?? [],
        };
      }
    }

    return apiSuccess({
      schema_ready: true,
      active_shift: activeShift,
      shifts: enrichedShifts,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return apiError('UNAUTHENTICATED', 'Silakan login terlebih dahulu.', 401);
    }

    const body = await request.json();
    const parsed = openShiftSchema.safeParse(body);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', ');
      return apiError('VALIDATION_ERROR', `Data buka shift tidak valid: ${issues}`, 400, parsed.error.flatten());
    }

    const { branch_id, opening_cash, shift_label, notes } = parsed.data;

    const { data: shiftId, error: rpcErr } = await supabase.rpc('open_pos_shift', {
      p_branch_id: branch_id,
      p_opening_cash: opening_cash,
      p_shift_label: shift_label,
      p_notes: notes ?? null,
    });

    if (rpcErr) {
      return handleApiError(rpcErr);
    }

    const { data: created } = await supabase
      .from('pos_shifts')
      .select('*')
      .eq('id', shiftId)
      .single();

    return apiSuccess(created ?? { id: shiftId }, undefined, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
