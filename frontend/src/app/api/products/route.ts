import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createProductSchema } from '@/lib/validators/products';
import { apiSuccess, apiError, handleApiError } from '@/lib/api-response';
import {
  calculateAvailablePortions,
  calculateIngredientLineCost,
  IngredientSnapshot,
  InventoryMode,
  RecipeLine,
} from '@/lib/stock/bom-calculator';

interface RawProductRow {
  id: string;
  org_id: string;
  branch_id: string;
  sku: string;
  barcode?: string | null;
  name: string;
  category: string;
  inventory_mode?: InventoryMode;
  cost_price: number;
  selling_price: number;
  stock: number;
  min_stock_alert: number;
  vendor_id?: string | null;
  min_order_qty?: number;
  aliases?: string[];
  is_active: boolean;
  updated_at: string;
}

export async function GET(request: NextRequest) {
  try {
    const supabase = createClient();
    const { searchParams } = new URL(request.url);

    const branchId = searchParams.get('branch_id');
    const search = searchParams.get('q');
    const category = searchParams.get('category');
    const includeInactive = searchParams.get('include_inactive') === 'true';
    const includeIngredients = searchParams.get('include_ingredients') === 'true';

    let query = supabase
      .from('products')
      .select(
        'id, org_id, branch_id, sku, barcode, name, category, inventory_mode, cost_price, selling_price, stock, min_stock_alert, vendor_id, min_order_qty, aliases, is_active, updated_at'
      )
      .order('name', { ascending: true });

    if (!includeInactive) {
      query = query.eq('is_active', true);
    }
    if (branchId) {
      query = query.eq('branch_id', branchId);
    }
    if (category) {
      query = query.eq('category', category);
    }
    if (search) {
      query = query.or(`name.ilike.%${search}%,sku.ilike.%${search}%,barcode.ilike.%${search}%`);
    }

    let productsData: RawProductRow[] = [];
    const { data: v2Products, error: v2Error } = await query;

    if (v2Error) {
      // Graceful fallback for v1 database before migration_v2_bom.sql is applied
      if (v2Error.code === '42703') {
        let fallbackQuery = supabase
          .from('products')
          .select(
            'id, org_id, branch_id, sku, name, category, cost_price, selling_price, stock, min_stock_alert, aliases, is_active, updated_at'
          )
          .order('name', { ascending: true });
        if (!includeInactive) fallbackQuery = fallbackQuery.eq('is_active', true);
        if (branchId) fallbackQuery = fallbackQuery.eq('branch_id', branchId);
        if (category) fallbackQuery = fallbackQuery.eq('category', category);
        if (search) fallbackQuery = fallbackQuery.or(`name.ilike.%${search}%,sku.ilike.%${search}%`);

        const { data: v1Products, error: v1Error } = await fallbackQuery;
        if (v1Error) return handleApiError(v1Error);
        productsData = ((v1Products || []) as RawProductRow[]).map((p) => ({
          ...p,
          barcode: null,
          inventory_mode: 'DIRECT',
        }));
      } else {
        return handleApiError(v2Error);
      }
    } else {
      productsData = (v2Products || []) as RawProductRow[];
    }

    if (productsData.length === 0) {
      return apiSuccess([], includeIngredients ? { ingredients: [] } : undefined);
    }

    // Load BOM (ingredients, product_recipes, product_modifiers) for branches in result
    const branchIds = Array.from(new Set(productsData.map((p) => p.branch_id)));
    const productIds = productsData.map((p) => p.id);

    const [ingRes, recRes, modRes] = await Promise.all([
      supabase
        .from('ingredients')
        .select(
          'id, branch_id, sku, name, category, base_unit, purchase_unit, conversion_factor, current_stock, min_stock_alert, cost_per_1000_units, is_active'
        )
        .in('branch_id', branchIds)
        .eq('is_active', true),
      supabase
        .from('product_recipes')
        .select('id, product_id, ingredient_id, quantity_needed')
        .in('product_id', productIds),
      supabase
        .from('product_modifiers')
        .select('id, product_id, name, extra_price, ingredient_id, quantity_needed, is_active')
        .in('product_id', productIds)
        .eq('is_active', true),
    ]);

    const ingredientsList: IngredientSnapshot[] = (!ingRes.error && ingRes.data ? ingRes.data : []).map(
      (i) => ({
        id: i.id,
        sku: i.sku,
        name: i.name,
        base_unit: i.base_unit as IngredientSnapshot['base_unit'],
        purchase_unit: i.purchase_unit,
        conversion_factor: Number(i.conversion_factor || 1),
        current_stock: Number(i.current_stock || 0),
        min_stock_alert: Number(i.min_stock_alert || 0),
        cost_per_1000_units: Number(i.cost_per_1000_units || 0),
        is_active: i.is_active,
      })
    );

    const ingredientsById = new Map<string, IngredientSnapshot>();
    ingredientsList.forEach((ing) => ingredientsById.set(ing.id, ing));

    const recipesByProduct = new Map<
      string,
      Array<{
        ingredient_id: string;
        ingredient_name: string;
        base_unit: string;
        quantity_needed: number;
        line_cost: number;
      }>
    >();

    if (!recRes.error && recRes.data) {
      for (const r of recRes.data) {
        const ing = ingredientsById.get(r.ingredient_id);
        const qty = Number(r.quantity_needed || 0);
        const list = recipesByProduct.get(r.product_id) || [];
        list.push({
          ingredient_id: r.ingredient_id,
          ingredient_name: ing?.name || 'Bahan tidak aktif',
          base_unit: ing?.base_unit || 'g',
          quantity_needed: qty,
          line_cost: ing ? calculateIngredientLineCost(qty, ing.cost_per_1000_units) : 0,
        });
        recipesByProduct.set(r.product_id, list);
      }
    }

    const modifiersByProduct = new Map<
      string,
      Array<{
        id: string;
        name: string;
        extra_price: number;
        ingredient_id: string | null;
        ingredient_name: string | null;
        base_unit: string | null;
        quantity_needed: number;
      }>
    >();

    if (!modRes.error && modRes.data) {
      for (const m of modRes.data) {
        const ing = m.ingredient_id ? ingredientsById.get(m.ingredient_id) : undefined;
        const list = modifiersByProduct.get(m.product_id) || [];
        list.push({
          id: m.id,
          name: m.name,
          extra_price: Number(m.extra_price || 0),
          ingredient_id: m.ingredient_id || null,
          ingredient_name: ing?.name || null,
          base_unit: ing?.base_unit || null,
          quantity_needed: Number(m.quantity_needed || 0),
        });
        modifiersByProduct.set(m.product_id, list);
      }
    }

    const enrichedProducts = productsData.map((p) => {
      const mode: InventoryMode = p.inventory_mode || 'DIRECT';
      const recipeItems = recipesByProduct.get(p.id) || [];
      const recipeLines: RecipeLine[] = recipeItems.map((ri) => ({
        ingredient_id: ri.ingredient_id,
        quantity_needed: ri.quantity_needed,
      }));
      const availability = calculateAvailablePortions(
        { inventory_mode: mode, stock: Number(p.stock || 0) },
        recipeLines,
        ingredientsById
      );

      return {
        ...p,
        inventory_mode: mode,
        barcode: p.barcode || null,
        available_portions: availability.available_portions,
        bottleneck_ingredient: availability.bottleneck_ingredient,
        is_unconfigured_recipe: availability.is_unconfigured_recipe,
        recipe_items: recipeItems,
        modifiers: modifiersByProduct.get(p.id) || [],
      };
    });

    return apiSuccess(
      enrichedProducts,
      includeIngredients ? { ingredients: ingredientsList } : undefined
    );
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const json = await request.json();
    const result = createProductSchema.safeParse(json);

    if (!result.success) {
      return apiError(
        'VALIDATION_ERROR',
        'Data produk tidak valid',
        400,
        result.error.flatten().fieldErrors
      );
    }

    const supabase = createClient();

    const { data: authData, error: authError } = await supabase.auth.getUser();
    if (authError || !authData.user) {
      return apiError('UNAUTHENTICATED', 'Silakan masuk terlebih dahulu.', 401);
    }

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('org_id, role')
      .eq('id', authData.user.id)
      .single();

    if (profileError || !profile) {
      return apiError('NOT_FOUND', 'Profil pengguna tidak ditemukan.', 404);
    }

    if (profile.role !== 'OWNER') {
      return apiError('FORBIDDEN', 'Hanya pemilik usaha yang dapat menambahkan produk.', 403);
    }

    const {
      branch_id,
      sku,
      barcode,
      name,
      category,
      inventory_mode,
      cost_price,
      selling_price,
      min_stock_alert,
      vendor_id,
      min_order_qty,
      aliases,
    } = result.data;

    const { data: branch, error: branchError } = await supabase
      .from('branches')
      .select('id')
      .eq('id', branch_id)
      .eq('org_id', profile.org_id)
      .single();

    if (branchError || !branch) {
      return apiError('NOT_FOUND', 'Cabang tujuan tidak ditemukan atau tidak valid.', 404);
    }

    const { data: newProduct, error: insertError } = await supabase
      .from('products')
      .insert({
        org_id: profile.org_id,
        branch_id,
        sku,
        barcode: barcode || null,
        name,
        category,
        inventory_mode: inventory_mode || 'DIRECT',
        cost_price,
        selling_price,
        stock: 0,
        min_stock_alert,
        ...(vendor_id !== undefined ? { vendor_id: vendor_id || null } : {}),
        ...(min_order_qty !== undefined ? { min_order_qty } : {}),
        ...(aliases ? { aliases } : {}),
        is_active: true,
      })
      .select(
        'id, org_id, branch_id, sku, barcode, name, category, inventory_mode, cost_price, selling_price, stock, min_stock_alert, aliases, is_active, updated_at'
      )
      .single();

    if (insertError) {
      if (insertError.code === '23505') {
        return apiError('CONFLICT', `SKU "${sku}" sudah terdaftar pada cabang ini.`, 409);
      }
      return handleApiError(insertError);
    }

    return apiSuccess(newProduct, undefined, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
