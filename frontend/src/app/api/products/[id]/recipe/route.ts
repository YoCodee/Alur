import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { saveProductRecipeSchema } from '@/lib/validators/ingredients';
import { apiSuccess, apiError, handleApiError } from '@/lib/api-response';

export async function GET(
  _request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const productId = params.id;
    const supabase = createClient();

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return apiError('UNAUTHENTICATED', 'Silakan masuk terlebih dahulu.', 401);
    }

    const [prodRes, recRes, modRes] = await Promise.all([
      supabase
        .from('products')
        .select('id, branch_id, name, inventory_mode, cost_price, selling_price')
        .eq('id', productId)
        .single(),
      supabase
        .from('product_recipes')
        .select('id, ingredient_id, quantity_needed, ingredients(id, sku, name, base_unit, cost_per_1000_units, current_stock)')
        .eq('product_id', productId),
      supabase
        .from('product_modifiers')
        .select('id, name, extra_price, ingredient_id, quantity_needed, is_active')
        .eq('product_id', productId)
        .eq('is_active', true),
    ]);

    if (prodRes.error || !prodRes.data) {
      return apiError('NOT_FOUND', 'Produk tidak ditemukan.', 404);
    }

    return apiSuccess({
      product: prodRes.data,
      recipe_items: recRes.data || [],
      modifiers: modRes.data || [],
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const productId = params.id;
    const json = await request.json();
    const parsed = saveProductRecipeSchema.safeParse(json);

    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => i.message).join(', ');
      return apiError('VALIDATION_ERROR', msg || 'Konfigurasi resep tidak valid', 400);
    }

    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return apiError('UNAUTHENTICATED', 'Silakan masuk terlebih dahulu.', 401);
    }

    const { inventory_mode, recipe_items, modifiers } = parsed.data;

    const { data, error: rpcError } = await supabase.rpc('save_product_recipe', {
      p_product_id: productId,
      p_inventory_mode: inventory_mode,
      p_recipe_items: recipe_items,
      p_modifiers: modifiers ?? null,
    });

    if (rpcError) {
      return handleApiError(rpcError);
    }

    return apiSuccess(data);
  } catch (error) {
    return handleApiError(error);
  }
}
