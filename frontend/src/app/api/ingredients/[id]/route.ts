import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { updateIngredientSchema } from '@/lib/validators/ingredients';
import { apiSuccess, apiError, handleApiError } from '@/lib/api-response';

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const ingredientId = params.id;
    const json = await request.json();
    const parsed = updateIngredientSchema.safeParse(json);

    if (!parsed.success) {
      return apiError(
        'VALIDATION_ERROR',
        'Perubahan bahan baku tidak valid',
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

    if (profile?.role !== 'OWNER') {
      return apiError('FORBIDDEN', 'Hanya pemilik usaha yang dapat mengubah bahan baku.', 403);
    }

    const updatePayload = {
      ...parsed.data,
      updated_at: new Date().toISOString(),
    };

    const { data: updated, error: updateError } = await supabase
      .from('ingredients')
      .update(updatePayload)
      .eq('id', ingredientId)
      .eq('org_id', profile.org_id)
      .select(
        'id, org_id, branch_id, sku, name, category, base_unit, purchase_unit, conversion_factor, current_stock, min_stock_alert, cost_per_1000_units, is_active, updated_at'
      )
      .single();

    if (updateError) {
      if (updateError.code === '23505') {
        return apiError('CONFLICT', 'Kode bahan sudah terdaftar pada cabang ini.', 409);
      }
      return handleApiError(updateError);
    }

    if (!updated) {
      return apiError('NOT_FOUND', 'Bahan baku tidak ditemukan.', 404);
    }

    return apiSuccess({
      ...updated,
      conversion_factor: Number(updated.conversion_factor || 1),
      current_stock: Number(updated.current_stock || 0),
      min_stock_alert: Number(updated.min_stock_alert || 0),
      cost_per_1000_units: Number(updated.cost_per_1000_units || 0),
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const ingredientId = params.id;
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
      return apiError('FORBIDDEN', 'Hanya pemilik usaha yang dapat menonaktifkan bahan baku.', 403);
    }

    // Prevent deactivating an ingredient currently used by an active RECIPE product
    const { data: usedRecipes } = await supabase
      .from('product_recipes')
      .select('product_id, products!inner(name, is_active, inventory_mode)')
      .eq('ingredient_id', ingredientId)
      .eq('org_id', profile.org_id);

    const activeMenus = (usedRecipes || [])
      .map((r) => {
        const prod = Array.isArray(r.products) ? r.products[0] : r.products;
        return prod && prod.is_active && prod.inventory_mode === 'RECIPE' ? prod.name : null;
      })
      .filter(Boolean);

    if (activeMenus.length > 0) {
      return apiError(
        'CONFLICT',
        `Bahan ini masih dipakai pada resep menu aktif (${activeMenus.slice(0, 3).join(', ')}). Lepaskan dari resep terlebih dahulu.`,
        409
      );
    }

    const { data: deleted, error: delError } = await supabase
      .from('ingredients')
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq('id', ingredientId)
      .eq('org_id', profile.org_id)
      .select('id, name, is_active')
      .single();

    if (delError) return handleApiError(delError);
    if (!deleted) return apiError('NOT_FOUND', 'Bahan baku tidak ditemukan.', 404);

    return apiSuccess({
      message: `Bahan baku ${deleted.name} dinonaktifkan.`,
      ingredient: deleted,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
