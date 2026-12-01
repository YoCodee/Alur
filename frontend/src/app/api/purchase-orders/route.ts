import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { approvePurchaseOrderSchema } from '@/lib/validators/vendors';
import {
  dispatchWhatsAppMessage,
  formatPurchaseOrderWaMessage,
} from '@/lib/whatsapp/wa-dispatcher';
import { apiSuccess, apiError, handleApiError } from '@/lib/api-response';

export const dynamic = 'force-dynamic';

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
    const status = searchParams.get('status');
    const branchId = searchParams.get('branch_id');

    let query = supabase
      .from('purchase_orders')
      .select(
        `
        id,
        branch_id,
        vendor_id,
        po_number,
        status,
        wa_delivery_mode,
        wa_sent_at,
        wa_message,
        estimated_total,
        notes,
        received_at,
        created_at,
        vendors ( id, name, whatsapp_number, contact_person ),
        branches ( id, name, location ),
        purchase_order_items (
          id,
          item_type,
          product_id,
          ingredient_id,
          item_name,
          order_qty,
          order_unit,
          base_qty_equivalent,
          estimated_unit_cost,
          received_qty
        )
      `
      )
      .order('created_at', { ascending: false })
      .limit(100);

    if (status && status !== 'ALL') {
      query = query.eq('status', status);
    }
    if (branchId && branchId !== 'ALL') {
      query = query.eq('branch_id', branchId);
    }

    const { data, error } = await query;
    if (error) {
      if (error.code === '42P01') return apiSuccess([]);
      return handleApiError(error);
    }

    const normalized = (data || []).map((po) => ({
      ...po,
      estimated_total: Number(po.estimated_total || 0),
      vendors: Array.isArray(po.vendors) ? po.vendors[0] || null : po.vendors,
      branches: Array.isArray(po.branches) ? po.branches[0] || null : po.branches,
      purchase_order_items: (po.purchase_order_items || []).map((it) => ({
        ...it,
        order_qty: Number(it.order_qty || 0),
        base_qty_equivalent: Number(it.base_qty_equivalent || 0),
        estimated_unit_cost: Number(it.estimated_unit_cost || 0),
      })),
    }));

    return apiSuccess(normalized);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const json = await request.json();
    const parsed = approvePurchaseOrderSchema.safeParse(json);

    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => i.message).join(', ');
      return apiError('VALIDATION_ERROR', msg || 'Data persetujuan PO tidak valid', 400);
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
      .select('org_id, role, organizations(name)')
      .eq('id', user.id)
      .single();

    if (!profile || profile.role !== 'OWNER') {
      return apiError('FORBIDDEN', 'Hanya pemilik usaha yang dapat menyetujui pesanan ke vendor.', 403);
    }

    const { branch_id, vendor_id, items, notes } = parsed.data;

    // Load branch, vendor, and item names to compose clean WhatsApp PO text
    const [branchRes, vendorRes] = await Promise.all([
      supabase
        .from('branches')
        .select('id, name, location')
        .eq('id', branch_id)
        .eq('org_id', profile.org_id)
        .single(),
      supabase
        .from('vendors')
        .select('id, name, contact_person, whatsapp_number')
        .eq('id', vendor_id)
        .eq('org_id', profile.org_id)
        .single(),
    ]);

    if (!branchRes.data) return apiError('NOT_FOUND', 'Cabang tidak ditemukan.', 404);
    if (!vendorRes.data) return apiError('NOT_FOUND', 'Vendor tidak ditemukan.', 404);

    const prodIds = items
      .filter((i) => i.item_type === 'PRODUCT' && i.product_id)
      .map((i) => i.product_id!);
    const ingIds = items
      .filter((i) => i.item_type === 'INGREDIENT' && i.ingredient_id)
      .map((i) => i.ingredient_id!);

    const [prodNamesRes, ingNamesRes] = await Promise.all([
      prodIds.length > 0
        ? supabase.from('products').select('id, name').in('id', prodIds)
        : Promise.resolve({ data: [] }),
      ingIds.length > 0
        ? supabase.from('ingredients').select('id, name').in('id', ingIds)
        : Promise.resolve({ data: [] }),
    ]);

    const nameMap = new Map<string, string>();
    (prodNamesRes.data || []).forEach((p) => nameMap.set(p.id, p.name));
    (ingNamesRes.data || []).forEach((i) => nameMap.set(i.id, i.name));

    const branchCode = branchRes.data.name
      .replace(/[^A-Za-z0-9]/g, '')
      .slice(0, 3)
      .toUpperCase();
    const stamp = new Date().toISOString().slice(2, 10).replace(/-/g, '');
    const suffix = Math.floor(100 + Math.random() * 900);
    const poNumber = `PO-${branchCode}-${stamp}-${suffix}`;

    const orgRel = Array.isArray(profile.organizations)
      ? profile.organizations[0]
      : profile.organizations;
    const orgName = (orgRel as { name?: string } | null)?.name || 'Alur UMKM';

    const waMessage = formatPurchaseOrderWaMessage({
      vendorName: vendorRes.data.name,
      contactPerson: vendorRes.data.contact_person,
      orgName,
      branchName: branchRes.data.name,
      branchLocation: branchRes.data.location,
      poNumber,
      items: items.map((it) => ({
        name:
          nameMap.get((it.item_type === 'PRODUCT' ? it.product_id : it.ingredient_id) || '') ||
          'Item',
        order_qty: it.order_qty,
        order_unit: it.order_unit,
      })),
      notes: notes || null,
    });

    // 1. Create atomic Purchase Order via RPC (locks anti-spam status = ORDERED)
    const { data: poId, error: rpcError } = await supabase.rpc('approve_purchase_order', {
      p_branch_id: branch_id,
      p_vendor_id: vendor_id,
      p_po_number: poNumber,
      p_items: items,
      p_wa_delivery_mode: 'CLICK_TO_CHAT',
      p_wa_message: waMessage,
      p_notes: notes ?? null,
    });

    if (rpcError) {
      return handleApiError(rpcError);
    }

    // 2. Dispatch WhatsApp message (Gateway API if token exists, else wa.me deep link)
    const dispatchResult = await dispatchWhatsAppMessage({
      phone: vendorRes.data.whatsapp_number,
      message: waMessage,
    });

    if (dispatchResult.sent_via_api) {
      await supabase
        .from('purchase_orders')
        .update({
          wa_delivery_mode: 'GATEWAY_API',
          wa_sent_at: new Date().toISOString(),
        })
        .eq('id', poId);
    }

    return apiSuccess(
      {
        po_id: poId,
        po_number: poNumber,
        wa_message: waMessage,
        wa_dispatch: dispatchResult,
      },
      undefined,
      201
    );
  } catch (error) {
    return handleApiError(error);
  }
}
