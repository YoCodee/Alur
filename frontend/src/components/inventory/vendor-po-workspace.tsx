'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { formatRupiah } from '@/lib/format';
import { formatDateId } from '@/lib/date';
import { buildWhatsAppDeepLink } from '@/lib/whatsapp/wa-dispatcher';
import { VendorRestockDraft } from '@/lib/stock/vendor-restock-planner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { MorningWaCard } from './morning-wa-card';
import {
  AlertCircle,
  BellRing,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  MessageCircle,
  PackageCheck,
  Plus,
  Send,
  Trash2,
  Truck,
  X,
} from 'lucide-react';

export interface VendorRecord {
  id: string;
  name: string;
  contact_person: string | null;
  whatsapp_number: string;
  category: string;
  lead_time_days: number;
  notes: string | null;
}

interface PurchaseOrderRecord {
  id: string;
  branch_id: string;
  vendor_id: string;
  po_number: string;
  status: 'ORDERED' | 'RECEIVED' | 'CANCELLED';
  wa_delivery_mode: string;
  wa_message: string | null;
  estimated_total: number;
  created_at: string;
  received_at: string | null;
  vendors: { id: string; name: string; whatsapp_number: string } | null;
  branches: { id: string; name: string; location: string } | null;
  purchase_order_items: Array<{
    id: string;
    item_type: 'PRODUCT' | 'INGREDIENT';
    item_name: string;
    order_qty: number;
    order_unit: string;
    estimated_unit_cost: number;
  }>;
}

export function VendorPoWorkspace() {
  const [role, setRole] = useState<'OWNER' | 'CASHIER' | null>(null);
  const [subTab, setSubTab] = useState<'drafts' | 'orders' | 'vendors'>('drafts');

  const [drafts, setDrafts] = useState<VendorRestockDraft[]>([]);
  const [orders, setOrders] = useState<PurchaseOrderRecord[]>([]);
  const [vendors, setVendors] = useState<VendorRecord[]>([]);

  // Per-draft editable qty & inline vendor assignment overrides
  const [qtyOverrides, setQtyOverrides] = useState<Record<string, string>>({});
  const [vendorOverrides, setVendorOverrides] = useState<Record<string, string>>({});
  const [approvingKey, setApprovingKey] = useState<string | null>(null);
  const [receivingId, setReceivingId] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [successInfo, setSuccessInfo] = useState<{
    message: string;
    waLink?: string | null;
    waText?: string | null;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Add Vendor Modal
  const [vendorModalOpen, setVendorModalOpen] = useState(false);
  const [vName, setVName] = useState('');
  const [vContact, setVContact] = useState('');
  const [vWa, setVWa] = useState('');
  const [vCategory, setVCategory] = useState('Bahan Utama');
  const [vLeadDays, setVLeadDays] = useState('1');
  const [vSaving, setVSaving] = useState(false);

  const isOwner = role === 'OWNER';

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const meRes = await fetch('/api/auth/me');
      const meJson = await meRes.json();
      const userRole: 'OWNER' | 'CASHIER' = meJson?.data?.role || 'CASHIER';
      setRole(userRole);
      if (userRole === 'CASHIER') {
        setSubTab('orders');
      }

      const [draftRes, poRes, venRes] = await Promise.all([
        fetch('/api/purchase-orders/recommendations'),
        fetch('/api/purchase-orders'),
        fetch('/api/vendors'),
      ]);

      if (draftRes.ok) {
        const dJson = await draftRes.json();
        setDrafts(dJson.data?.drafts || []);
      }
      if (poRes.ok) {
        const pJson = await poRes.json();
        setOrders(pJson.data || []);
      }
      if (venRes.ok) {
        const vJson = await venRes.json();
        setVendors(vJson.data || []);
      }
    } catch {
      setErrorMsg('Gagal memuat data pesanan vendor.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function handleApproveDraft(draft: VendorRestockDraft) {
    const chosenVendorId = draft.vendor_id || vendorOverrides[draft.draft_key] || '';
    if (!chosenVendorId) {
      setErrorMsg(
        'Pilih vendor tujuan terlebih dahulu pada dropdown kartu sebelum klik Approve.'
      );
      return;
    }

    setApprovingKey(draft.draft_key);
    setErrorMsg(null);
    setSuccessInfo(null);

    try {
      const itemsPayload = draft.items.map((it, idx) => {
        const overrideKey = `${draft.draft_key}::${idx}`;
        const finalQty =
          qtyOverrides[overrideKey] !== undefined
            ? Number(qtyOverrides[overrideKey])
            : it.order_qty;
        return {
          item_type: it.item_type,
          product_id: it.product_id,
          ingredient_id: it.ingredient_id,
          order_qty: Math.max(0.01, finalQty || it.order_qty),
          order_unit: it.order_unit,
          conversion_factor: it.conversion_factor,
          estimated_unit_cost: it.estimated_unit_cost,
        };
      });

      const res = await fetch('/api/purchase-orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch_id: draft.branch_id,
          vendor_id: chosenVendorId,
          items: itemsPayload,
        }),
      });

      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message || 'Gagal menyetujui PO.');

      const dispatch = json.data.wa_dispatch;
      if (dispatch.sent_via_api) {
        setSuccessInfo({
          message: `PO ${json.data.po_number} disetujui & chat WhatsApp telah terkirim otomatis ke vendor!`,
          waLink: dispatch.wa_deep_link,
          waText: json.data.wa_message,
        });
      } else {
        setSuccessInfo({
          message: `PO ${json.data.po_number} disetujui! Membuka WhatsApp ke vendor...`,
          waLink: dispatch.wa_deep_link,
          waText: json.data.wa_message,
        });
        window.open(dispatch.wa_deep_link, '_blank', 'noopener,noreferrer');
      }

      void loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal menyetujui PO.');
    } finally {
      setApprovingKey(null);
    }
  }

  async function handleReceiveOrder(po: PurchaseOrderRecord) {
    if (
      !window.confirm(
        `Konfirmasi seluruh barang pada ${po.po_number} telah tiba di cabang? Stok gudang akan langsung ditambahkan otomatis.`
      )
    ) {
      return;
    }

    setReceivingId(po.id);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/purchase-orders/${po.id}/receive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message || 'Gagal menerima barang PO.');
      setSuccessInfo({ message: json.data.message });
      void loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal menerima barang PO.');
    } finally {
      setReceivingId(null);
    }
  }

  async function handleCancelOrder(po: PurchaseOrderRecord) {
    const reason = window.prompt('Alasan pembatalan PO ke vendor:', 'Stok vendor kosong');
    if (reason === null) return;
    try {
      const res = await fetch(`/api/purchase-orders/${po.id}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      if (res.ok) void loadAll();
    } catch {
      // Ignore
    }
  }

  async function handleCreateVendor(e: React.FormEvent) {
    e.preventDefault();
    setVSaving(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/vendors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: vName.trim(),
          contact_person: vContact.trim() || null,
          whatsapp_number: vWa.trim(),
          category: vCategory.trim() || 'Umum',
          lead_time_days: Math.max(0, parseInt(vLeadDays, 10) || 1),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message || 'Gagal menambah vendor.');
      setVendorModalOpen(false);
      setVName('');
      setVContact('');
      setVWa('');
      setSuccessInfo({ message: `Vendor "${json.data.name}" berhasil ditambahkan.` });
      void loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal menambah vendor.');
    } finally {
      setVSaving(false);
    }
  }

  async function handleDeleteVendor(v: VendorRecord) {
    if (!window.confirm(`Nonaktifkan vendor "${v.name}"?`)) return;
    const res = await fetch(`/api/vendors/${v.id}`, { method: 'DELETE' });
    if (res.ok) void loadAll();
  }

  const activeOrderedCount = orders.filter((o) => o.status === 'ORDERED').length;

  return (
    <div className="space-y-6">
      {/* Sub-navigation */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-4 rounded-xl border border-slate-200 shadow-card">
        <div className="flex items-center gap-2 flex-wrap">
          {isOwner && (
            <button
              type="button"
              onClick={() => setSubTab('drafts')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                subTab === 'drafts'
                  ? 'bg-brand-500 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <BellRing className="w-3.5 h-3.5" />
              Approval Restock Mau Habis
              {drafts.length > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-white text-brand-700 text-[10px] font-bold">
                  {drafts.length}
                </span>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => setSubTab('orders')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
              subTab === 'orders'
                ? 'bg-brand-500 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            <Truck className="w-3.5 h-3.5" />
            Pesanan Dikirim &amp; Terima Barang
            {activeOrderedCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-emerald-600 text-white text-[10px] font-bold">
                {activeOrderedCount}
              </span>
            )}
          </button>

          {isOwner && (
            <button
              type="button"
              onClick={() => setSubTab('vendors')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                subTab === 'vendors'
                  ? 'bg-brand-500 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <MessageCircle className="w-3.5 h-3.5" />
              Master Vendor &amp; WA Pagi Owner
            </button>
          )}
        </div>

        {isOwner && (
          <Button
            variant="primary"
            size="sm"
            onClick={() => setVendorModalOpen(true)}
            className="flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            Tambah Vendor WA
          </Button>
        )}
      </div>

      {/* Feedback Alerts */}
      {successInfo && (
        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="font-medium">{successInfo.message}</span>
          </div>
          <div className="flex items-center gap-2">
            {successInfo.waLink && (
              <a
                href={successInfo.waLink}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white font-bold hover:bg-emerald-700"
              >
                Buka Chat WA <ExternalLink className="w-3 h-3" />
              </a>
            )}
            {successInfo.waText && (
              <button
                type="button"
                onClick={() => navigator.clipboard?.writeText(successInfo.waText!)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-emerald-300 text-emerald-800 font-semibold hover:bg-emerald-100"
              >
                <Copy className="w-3 h-3" /> Salin Pesan
              </button>
            )}
            <button
              type="button"
              onClick={() => setSuccessInfo(null)}
              className="text-emerald-700 font-bold px-1"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center justify-between">
          <span className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            {errorMsg}
          </span>
          <button type="button" onClick={() => setErrorMsg(null)} className="font-bold">
            ✕
          </button>
        </div>
      )}

      {loading ? (
        <div className="rounded-xl border border-slate-200 bg-white p-12 text-center">
          <Loader2 className="w-7 h-7 animate-spin text-sage-600 mx-auto" />
          <p className="text-xs text-slate-500 mt-2">Menganalisis stok kritis &amp; antrean vendor...</p>
        </div>
      ) : (
        <>
          {/* ========================================================== */}
          {/* SUB-TAB 1: APPROVAL REKOMENDASI RESTOCK VENDOR */}
          {/* ========================================================== */}
          {subTab === 'drafts' && isOwner && (
            <div className="space-y-4">
              {drafts.length === 0 ? (
                <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-card">
                  <EmptyState
                    icon={CheckCircle2}
                    title="Semua Stok Aman / Sudah Dipesan"
                    description="Tidak ada produk atau bahan baku yang mendekati habis tanpa PO aktif saat ini."
                  />
                </div>
              ) : (
                drafts.map((draft) => {
                  const selectedVendorId =
                    draft.vendor_id || vendorOverrides[draft.draft_key] || '';
                  const isApproving = approvingKey === draft.draft_key;

                  return (
                    <div
                      key={draft.draft_key}
                      className="rounded-xl border border-slate-200 bg-white p-5 shadow-card space-y-4"
                    >
                      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-100 pb-3.5">
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <Badge variant="brand">Cabang {draft.branch_name}</Badge>
                            {draft.critical_count > 0 && (
                              <Badge variant="danger" dot>
                                {draft.critical_count} Kritis
                              </Badge>
                            )}
                            <span className="text-sm font-bold text-slate-900">
                              {draft.vendor_name
                                ? `Vendor: ${draft.vendor_name} (+${draft.vendor_whatsapp})`
                                : 'Belum Dipasangkan ke Vendor'}
                            </span>
                          </div>
                          {draft.branch_location && (
                            <p className="text-[11px] text-slate-500 mt-1">
                              Tujuan kirim: {draft.branch_location}
                            </p>
                          )}
                        </div>

                        <div className="flex items-center gap-2 flex-wrap">
                          {!draft.vendor_id && (
                            <select
                              aria-label="Pilih vendor untuk draf ini"
                              value={selectedVendorId}
                              onChange={(e) =>
                                setVendorOverrides((prev) => ({
                                  ...prev,
                                  [draft.draft_key]: e.target.value,
                                }))
                              }
                              className="h-9 px-3 border border-amber-300 bg-amber-50 rounded-lg text-xs font-semibold text-slate-800"
                            >
                              <option value="">-- Pilih Vendor WA --</option>
                              {vendors.map((v) => (
                                <option key={v.id} value={v.id}>
                                  {v.name} ({v.whatsapp_number})
                                </option>
                              ))}
                            </select>
                          )}

                          <Button
                            variant="primary"
                            size="sm"
                            disabled={isApproving || vendors.length === 0}
                            onClick={() => handleApproveDraft(draft)}
                            className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold gap-1.5"
                          >
                            {isApproving ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Send className="w-3.5 h-3.5" />
                            )}
                            Approve &amp; Chat WA Vendor
                          </Button>
                        </div>
                      </div>

                      {vendors.length === 0 && (
                        <p className="text-xs text-amber-700 bg-amber-50 p-2.5 rounded-lg border border-amber-200">
                          Tambahkan minimal 1 data Supplier melalui tombol{' '}
                          <strong>Tambah Vendor WA</strong> di kanan atas agar pesanan dapat dikirim.
                        </p>
                      )}

                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead>
                            <tr className="text-[11px] uppercase text-slate-500 border-b border-slate-100">
                              <th className="py-2 pr-3">Barang / Bahan</th>
                              <th className="py-2 px-3">Alasan Trigger</th>
                              <th className="py-2 px-3 text-right">Qty Pesan (Bisa Diedit)</th>
                              <th className="py-2 pl-3 text-right">Est. Subtotal</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {draft.items.map((item, idx) => {
                              const overrideKey = `${draft.draft_key}::${idx}`;
                              const val =
                                qtyOverrides[overrideKey] !== undefined
                                  ? qtyOverrides[overrideKey]
                                  : String(item.order_qty);
                              const estLine =
                                Math.round((Number(val) || 0) * item.estimated_unit_cost);

                              return (
                                <tr key={overrideKey}>
                                  <td className="py-2.5 pr-3">
                                    <div className="font-semibold text-slate-900">{item.name}</div>
                                    <span className="text-[10px] font-mono text-slate-400">
                                      {item.sku} • {item.item_type === 'INGREDIENT' ? 'Bahan Dapur' : 'Produk Retail'}
                                    </span>
                                  </td>
                                  <td className="py-2.5 px-3">
                                    <span
                                      className={`text-[11px] font-medium ${
                                        item.urgency === 'CRITICAL'
                                          ? 'text-rose-600'
                                          : 'text-amber-700'
                                      }`}
                                    >
                                      {item.trigger_reason}
                                    </span>
                                  </td>
                                  <td className="py-2.5 px-3 text-right">
                                    <div className="inline-flex items-center gap-1.5">
                                      <input
                                        type="number"
                                        min="0.1"
                                        step="any"
                                        value={val}
                                        onChange={(e) =>
                                          setQtyOverrides((prev) => ({
                                            ...prev,
                                            [overrideKey]: e.target.value,
                                          }))
                                        }
                                        className="w-20 h-8 px-2 border border-slate-300 rounded-lg text-right font-mono font-bold text-xs"
                                      />
                                      <span className="text-slate-600 font-semibold">
                                        {item.order_unit}
                                      </span>
                                    </div>
                                  </td>
                                  <td className="py-2.5 pl-3 text-right font-mono font-semibold text-slate-800">
                                    {formatRupiah(estLine)}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* ========================================================== */}
          {/* SUB-TAB 2: PESANAN DIKIRIM (ORDERED) & TERIMA BARANG */}
          {/* ========================================================== */}
          {subTab === 'orders' && (
            <div className="rounded-xl border border-slate-200 bg-white shadow-card overflow-hidden">
              {orders.length === 0 ? (
                <div className="p-6">
                  <EmptyState
                    icon={Truck}
                    title="Belum Ada Riwayat Purchase Order"
                    description="Pesanan yang sudah di-approve ke WhatsApp vendor akan muncul di sini untuk dikonfirmasi saat kurir datang."
                  />
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {orders.map((po) => {
                    const resendLink =
                      po.vendors?.whatsapp_number && po.wa_message
                        ? buildWhatsAppDeepLink(po.vendors.whatsapp_number, po.wa_message)
                        : null;

                    return (
                      <div key={po.id} className="p-5 flex flex-col md:flex-row justify-between gap-4">
                        <div className="space-y-1.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono font-bold text-xs text-slate-900">
                              {po.po_number}
                            </span>
                            <Badge
                              variant={
                                po.status === 'ORDERED'
                                  ? 'warning'
                                  : po.status === 'RECEIVED'
                                  ? 'success'
                                  : 'neutral'
                              }
                            >
                              {po.status === 'ORDERED'
                                ? 'Sedang Dipesan (Menunggu Kurir)'
                                : po.status === 'RECEIVED'
                                ? 'Selesai Masuk Stok'
                                : 'Dibatalkan'}
                            </Badge>
                            <span className="text-xs text-slate-500">
                              • Cabang <strong>{po.branches?.name || '-'}</strong> →{' '}
                              <strong>{po.vendors?.name || '-'}</strong>
                            </span>
                          </div>

                          <div className="text-xs text-slate-600">
                            {po.purchase_order_items
                              .map((it) => `${it.item_name} (${it.order_qty} ${it.order_unit})`)
                              .join(', ')}
                          </div>

                          <div className="text-[11px] text-slate-400">
                            Dibuat {formatDateId(po.created_at)} • Est. Nilai{' '}
                            <span className="font-mono font-semibold text-slate-600">
                              {formatRupiah(po.estimated_total)}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0 flex-wrap">
                          {po.status === 'ORDERED' && (
                            <>
                              <Button
                                variant="primary"
                                size="sm"
                                disabled={receivingId === po.id}
                                onClick={() => handleReceiveOrder(po)}
                                className="gap-1.5"
                              >
                                {receivingId === po.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <PackageCheck className="w-3.5 h-3.5" />
                                )}
                                Barang Tiba (Masuk Stok)
                              </Button>

                              {isOwner && resendLink && (
                                <a
                                  href={resendLink}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 inline-flex items-center gap-1"
                                >
                                  Chat Ulang WA <ExternalLink className="w-3 h-3" />
                                </a>
                              )}

                              {isOwner && (
                                <button
                                  type="button"
                                  onClick={() => handleCancelOrder(po)}
                                  className="px-2.5 py-1.5 text-xs text-rose-600 hover:underline"
                                >
                                  Batalkan
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ========================================================== */}
          {/* SUB-TAB 3: MASTER VENDOR & PENGATURAN WA PAGI OWNER */}
          {/* ========================================================== */}
          {subTab === 'vendors' && isOwner && (
            <div className="space-y-6">
              <MorningWaCard />

              <div className="rounded-xl border border-slate-200 bg-white shadow-card overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Daftar Supplier / Vendor WA</h3>
                    <p className="text-xs text-slate-500">
                      Hubungkan produk atau bahan baku ke vendor agar rekomendasi restock terkelompok otomatis.
                    </p>
                  </div>
                </div>

                {vendors.length === 0 ? (
                  <p className="p-8 text-center text-xs text-slate-400">
                    Belum ada vendor terdaftar. Klik tombol &quot;Tambah Vendor WA&quot; di atas.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-[11px] uppercase text-slate-500">
                          <th className="py-3 px-4">Nama Vendor</th>
                          <th className="py-3 px-4">Kontak</th>
                          <th className="py-3 px-4">WhatsApp</th>
                          <th className="py-3 px-4">Waktu Kirim</th>
                          <th className="py-3 px-4 text-right">Aksi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {vendors.map((v) => (
                          <tr key={v.id} className="hover:bg-slate-50/70">
                            <td className="py-3 px-4 font-semibold text-slate-900">
                              {v.name}
                              <span className="block text-[10px] text-slate-400">{v.category}</span>
                            </td>
                            <td className="py-3 px-4 text-slate-600">{v.contact_person || '-'}</td>
                            <td className="py-3 px-4 font-mono text-emerald-700 font-semibold">
                              +{v.whatsapp_number}
                            </td>
                            <td className="py-3 px-4 text-slate-600">{v.lead_time_days} hari</td>
                            <td className="py-3 px-4 text-right">
                              <button
                                type="button"
                                onClick={() => handleDeleteVendor(v)}
                                className="p-1.5 text-slate-400 hover:text-rose-600"
                                title="Nonaktifkan vendor"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* Modal Tambah Vendor */}
      {vendorModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Tambah Vendor / Supplier WA</h3>
              <button
                type="button"
                onClick={() => setVendorModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateVendor} className="p-5 space-y-3.5">
              <div>
                <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                  Nama Toko / Perusahaan Vendor *
                </label>
                <input
                  type="text"
                  required
                  value={vName}
                  onChange={(e) => setVName(e.target.value)}
                  placeholder="Mis. Grosir Susu & Kopi Jaya"
                  className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                    Nama Kontak (PIC)
                  </label>
                  <input
                    type="text"
                    value={vContact}
                    onChange={(e) => setVContact(e.target.value)}
                    placeholder="Mis. Pak Hendra"
                    className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                    Nomor WhatsApp *
                  </label>
                  <input
                    type="text"
                    required
                    value={vWa}
                    onChange={(e) => setVWa(e.target.value)}
                    placeholder="081234567890"
                    className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs font-mono font-bold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                    Kategori Suplai
                  </label>
                  <input
                    type="text"
                    value={vCategory}
                    onChange={(e) => setVCategory(e.target.value)}
                    placeholder="Bahan Kopi / Kemasan"
                    className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                    Estimasi Waktu Kirim (Hari)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="30"
                    value={vLeadDays}
                    onChange={(e) => setVLeadDays(e.target.value)}
                    className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs font-mono"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <Button
                  variant="secondary"
                  size="sm"
                  type="button"
                  onClick={() => setVendorModalOpen(false)}
                >
                  Batal
                </Button>
                <Button variant="primary" size="sm" type="submit" disabled={vSaving}>
                  {vSaving && <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />}
                  Simpan Vendor
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
