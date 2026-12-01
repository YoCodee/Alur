import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createIngredientSchema } from '@/lib/validators/ingredients';
import { apiSuccess, apiError, handleApiError } from '@/lib/api-response';

export async function GET(request: NextRequest) {
  try {
    const supabase = createClient();
    const { searchParams } = new URL(request.url);

    const branchId = searchParams.get('branch_id');
    const search = searchParams.get('q');
    const category = searchParams.get('category');

    let query = supabase
      .from('ingredients')
      .select(
        'id, org_id, branch_id, sku, name, category, base_unit, purchase_unit, conversion_factor, current_stock, min_stock_alert, cost_per_1000_units, vendor_id, min_order_qty, is_active, updated_at'
      )
      .eq('is_active', true)
      .order('name', { ascending: true });

    if (branchId && branchId !== 'ALL') {
      query = query.eq('branch_id', branchId);
    }
    if (category && category !== 'ALL') {
      query = query.eq('category', category);
    }
    if (search) {
      query = query.or(`name.ilike.%${search}%,sku.ilike.%${search}%`);
    }

    const { data, error } = await query;
    if (error) {
      if (error.code === '42P01') {
        return apiSuccess([]);
      }
      if (error.code === '42703') {
        // Fallback if migration_v3_vendor_wa.sql hasn't added vendor_id yet
        let fb = supabase
          .from('ingredients')
          .select(
            'id, org_id, branch_id, sku, name, category, base_unit, purchase_unit, conversion_factor, current_stock, min_stock_alert, cost_per_1000_units, is_active, updated_at'
          )
          .eq('is_active', true)
          .order('name', { ascending: true });
        if (branchId && branchId !== 'ALL') fb = fb.eq('branch_id', branchId);
        const fbRes = await fb;
        if (fbRes.error) return handleApiError(fbRes.error);
        return apiSuccess(
          (fbRes.data || []).map((row) => ({
            ...row,
            conversion_factor: Number(row.conversion_factor || 1),
            current_stock: Number(row.current_stock || 0),
            min_stock_alert: Number(row.min_stock_alert || 0),
            cost_per_1000_units: Number(row.cost_per_1000_units || 0),
          }))
        );
      }
      return handleApiError(error);
    }

    const normalized = (data || []).map((row) => ({
      ...row,
      conversion_factor: Number(row.conversion_factor || 1),
      current_stock: Number(row.current_stock || 0),
      min_stock_alert: Number(row.min_stock_alert || 0),
      cost_per_1000_units: Number(row.cost_per_1000_units || 0),
    }));

    return apiSuccess(normalized);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const json = await request.json();
    const parsed = createIngredientSchema.safeParse(json);

    if (!parsed.success) {
      return apiError(
        'VALIDATION_ERROR',
        'Data bahan baku tidak valid',
        400,
        parsed.error.flatten().fieldErrors
      );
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

    if (!profile) {
      return apiError('NOT_FOUND', 'Profil pengguna tidak ditemukan.', 404);
    }
    if (profile.role !== 'OWNER') {
      return apiError('FORBIDDEN', 'Hanya pemilik usaha yang dapat menambah bahan baku.', 403);
    }

    const {
      branch_id,
      sku,
      name,
      category,
      base_unit,
      purchase_unit,
      conversion_factor,
      min_stock_alert,
      cost_per_1000_units,
      vendor_id,
      min_order_qty,
    } = parsed.data;

    const { data: branch } = await supabase
      .from('branches')
      .select('id')
      .eq('id', branch_id)
      .eq('org_id', profile.org_id)
      .single();

    if (!branch) {
      return apiError('NOT_FOUND', 'Cabang tidak ditemukan.', 404);
    }

    const { data: created, error: insertError } = await supabase
      .from('ingredients')
      .insert({
        org_id: profile.org_id,
        branch_id,
        sku,
        name,
        category,
        base_unit,
        purchase_unit: purchase_unit || null,
        conversion_factor,
        current_stock: 0,
        min_stock_alert,
        cost_per_1000_units,
        ...(vendor_id !== undefined ? { vendor_id: vendor_id || null } : {}),
        ...(min_order_qty !== undefined ? { min_order_qty } : {}),
        is_active: true,
      })
      .select(
        'id, org_id, branch_id, sku, name, category, base_unit, purchase_unit, conversion_factor, current_stock, min_stock_alert, cost_per_1000_units, is_active, updated_at'
      )
      .single();

    if (insertError) {
      if (insertError.code === '23505') {
        return apiError('CONFLICT', `Kode bahan "${sku}" sudah digunakan pada cabang ini.`, 409);
      }
      return handleApiError(insertError);
    }

    return apiSuccess(
      {
        ...created,
        conversion_factor: Number(created.conversion_factor || 1),
        current_stock: Number(created.current_stock || 0),
        min_stock_alert: Number(created.min_stock_alert || 0),
        cost_per_1000_units: Number(created.cost_per_1000_units || 0),
      },
      undefined,
      201
    );
  } catch (error) {
    return handleApiError(error);
  }
}
