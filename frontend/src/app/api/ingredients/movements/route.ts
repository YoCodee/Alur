import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { apiSuccess, apiError, handleApiError } from '@/lib/api-response';

export async function GET(request: NextRequest) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return apiError('UNAUTHENTICATED', 'Silakan masuk terlebih dahulu.', 401);
    }

    const { searchParams } = new URL(request.url);
    const branchId = searchParams.get('branch_id');
    const movementType = searchParams.get('movement_type');
    const limit = Math.min(200, Math.max(10, parseInt(searchParams.get('limit') || '100', 10)));

    let query = supabase
      .from('ingredient_movements')
      .select(
        `
        id,
        branch_id,
        ingredient_id,
        movement_type,
        quantity_change,
        stock_after,
        total_cost,
        business_date,
        reference_type,
        reference_id,
        note,
        created_at,
        ingredients (
          sku,
          name,
          base_unit,
          category
        )
      `
      )
      .order('created_at', { ascending: false })
      .limit(limit);

    if (branchId && branchId !== 'ALL') {
      query = query.eq('branch_id', branchId);
    }
    if (movementType && movementType !== 'ALL') {
      query = query.eq('movement_type', movementType);
    }

    const { data, error } = await query;
    if (error) {
      if (error.code === '42P01') return apiSuccess([]);
      return handleApiError(error);
    }

    const normalized = (data || []).map((m) => ({
      ...m,
      quantity_change: Number(m.quantity_change || 0),
      stock_after: Number(m.stock_after || 0),
      total_cost: Number(m.total_cost || 0),
      ingredients: Array.isArray(m.ingredients) ? m.ingredients[0] || null : m.ingredients,
    }));

    return apiSuccess(normalized);
  } catch (error) {
    return handleApiError(error);
  }
}
