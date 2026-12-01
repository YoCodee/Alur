'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { formatRupiah } from '@/lib/format';
import { formatDateId } from '@/lib/date';
import { formatIngredientQty } from '@/lib/stock/bom-calculator';
import { MetricStrip } from '@/components/ui/metric-strip';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { BranchRequiredNotice } from '@/components/branch-required-notice';
import {
  IngredientActionModal,
  IngredientFormModal,
  IngredientItem,
} from './ingredient-modals';
import {
  AlertCircle,
  ArrowLeftRight,
  CheckCircle2,
  Edit2,
  Flame,
  History,
  Loader2,
  PackageCheck,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Store,
  Trash2,
  UtensilsCrossed,
} from 'lucide-react';

interface Branch {
  id: string;
  name: string;
  is_active: boolean;
}

interface IngredientMovementRow {
  id: string;
  branch_id: string;
  ingredient_id: string;
  movement_type: string;
  quantity_change: number;
  stock_after: number;
  total_cost: number;
  note: string | null;
  created_at: string;
  ingredients?: {
    sku: string;
    name: string;
    base_unit: string;
    category: string;
  } | null;
}

export interface BomIngredientForecastItem {
  ingredient_id: string;
  branch_id: string;
  branch_name: string;
  sku: string;
  name: string;
  base_unit: string;
  purchase_unit: string | null;
  conversion_factor: number;
  current_stock: number;
  min_stock_alert: number;
  forecast_7d_usage: number;
  daily_usage: number;
  days_of_cover: number | null;
  suggested_restock_base: number;
  suggested_restock_purchase: number | null;
  estimated_cost: number;
  urgency: 'CRITICAL' | 'WARNING' | 'INFO';
  menus_driving_demand: string[];
}

export function IngredientsWorkspace() {
  const [role, setRole] = useState<'OWNER' | 'CASHIER' | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branchesLoaded, setBranchesLoaded] = useState(false);
  const [selectedBranchId, setSelectedBranchId] = useState<string>('');
  const [subTab, setSubTab] = useState<'list' | 'bom_plan' | 'transfer' | 'movements'>('list');

  const [ingredients, setIngredients] = useState<IngredientItem[]>([]);
  const [allOrgIngredients, setAllOrgIngredients] = useState<IngredientItem[]>([]);
  const [movements, setMovements] = useState<IngredientMovementRow[]>([]);
  const [bomPlans, setBomPlans] = useState<BomIngredientForecastItem[]>([]);

  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Modals
  const [formOpen, setFormOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<IngredientItem | null>(null);
  const [actionModal, setActionModal] = useState<{
    mode: 'RESTOCK' | 'ADJUST' | 'WASTE';
    item: IngredientItem;
  } | null>(null);

  // Transfer form state
  const [fromBranchId, setFromBranchId] = useState('');
  const [toBranchId, setToBranchId] = useState('');
  const [selectedTransferSku, setSelectedTransferSku] = useState('');
  const [transferQty, setTransferQty] = useState('');
  const [transferring, setTransferring] = useState(false);

  const isOwner = role === 'OWNER';

  useEffect(() => {
    async function init() {
      try {
        const [meRes, brRes] = await Promise.all([
          fetch('/api/auth/me'),
          fetch('/api/branches'),
        ]);
        const meJson = await meRes.json();
        const brJson = await brRes.json();

        if (meJson?.data?.role) setRole(meJson.data.role);

        const active: Branch[] = (brJson?.data || []).filter((b: Branch) => b.is_active);
        setBranches(active);
        setBranchesLoaded(true);

        if (meJson?.data?.role === 'CASHIER' && meJson?.data?.branch_id) {
          setSelectedBranchId(meJson.data.branch_id);
        } else if (active.length > 0) {
          setSelectedBranchId(active[0].id);
          setFromBranchId(active[0].id);
          if (active.length > 1) setToBranchId(active[1].id);
        }
      } catch {
        setErrorMsg('Gagal memuat konfigurasi cabang.');
      }
    }
    void init();
  }, []);

  const loadIngredients = useCallback(async () => {
    if (!selectedBranchId) return;
    setLoading(true);
    try {
      const [branchRes, allRes] = await Promise.all([
        fetch(`/api/ingredients?branch_id=${selectedBranchId}`),
        isOwner ? fetch('/api/ingredients') : Promise.resolve(null),
      ]);
      const branchJson = await branchRes.json();
      if (branchRes.ok) setIngredients(branchJson.data || []);
      if (allRes && allRes.ok) {
        const allJson = await allRes.json();
        setAllOrgIngredients(allJson.data || []);
      }
    } catch {
      setErrorMsg('Gagal memuat daftar bahan baku.');
    } finally {
      setLoading(false);
    }
  }, [selectedBranchId, isOwner]);

  const loadMovements = useCallback(async () => {
    if (!selectedBranchId) return;
    try {
      const res = await fetch(`/api/ingredients/movements?branch_id=${selectedBranchId}`);
      const json = await res.json();
      if (res.ok) setMovements(json.data || []);
    } catch {
      // Ignore silent movement load error
    }
  }, [selectedBranchId]);

  const loadBomRecommendations = useCallback(async () => {
    if (!selectedBranchId || !isOwner) return;
    try {
      const res = await fetch(`/api/ingredients/recommendations?branch_id=${selectedBranchId}`);
      if (!res.ok) return;
      const json = await res.json();
      setBomPlans(json.data?.plans || []);
    } catch {
      // Optional endpoint; ignore if unavailable
    }
  }, [selectedBranchId, isOwner]);

  useEffect(() => {
    void loadIngredients();
    void loadMovements();
    void loadBomRecommendations();
  }, [loadIngredients, loadMovements, loadBomRecommendations]);

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim();
    return ingredients.filter(
      (i) => !q || i.name.toLowerCase().includes(q) || i.sku.toLowerCase().includes(q)
    );
  }, [ingredients, search]);

  const metrics = useMemo(() => {
    let lowCount = 0;
    let totalStockValue = 0;
    ingredients.forEach((i) => {
      if (i.current_stock <= i.min_stock_alert) lowCount += 1;
      totalStockValue += Math.round((i.current_stock * i.cost_per_1000_units) / 1000);
    });
    const wasteTotal = movements
      .filter((m) => m.movement_type === 'WASTE')
      .reduce((acc, m) => acc + Number(m.total_cost || 0), 0);

    return {
      totalCount: ingredients.length,
      lowCount,
      totalStockValue,
      wasteTotal,
    };
  }, [ingredients, movements]);

  const transferablePairs = useMemo(() => {
    const fromList = allOrgIngredients.filter((i) => i.branch_id === fromBranchId);
    const toList = allOrgIngredients.filter((i) => i.branch_id === toBranchId);
    return fromList
      .map((src) => {
        const dst = toList.find(
          (t) => t.sku.toLowerCase() === src.sku.toLowerCase() && t.base_unit === src.base_unit
        );
        return dst ? { sku: src.sku, name: src.name, unit: src.base_unit, src, dst } : null;
      })
      .filter(Boolean) as Array<{
      sku: string;
      name: string;
      unit: string;
      src: IngredientItem;
      dst: IngredientItem;
    }>;
  }, [allOrgIngredients, fromBranchId, toBranchId]);

  async function handleDeactivate(item: IngredientItem) {
    if (!window.confirm(`Nonaktifkan bahan baku "${item.name}"?`)) return;
    try {
      const res = await fetch(`/api/ingredients/${item.id}`, { method: 'DELETE' });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message || 'Gagal menonaktifkan bahan.');
      setSuccessMsg(json?.data?.message || 'Bahan baku dinonaktifkan.');
      void loadIngredients();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal menonaktifkan bahan.');
    }
  }

  async function handleTransferSubmit(e: React.FormEvent) {
    e.preventDefault();
    const pair = transferablePairs.find((p) => p.sku === selectedTransferSku);
    const qtyNum = Number(transferQty);
    if (!pair || qtyNum <= 0) return;

    setTransferring(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/ingredients/transfer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from_ingredient_id: pair.src.id,
          to_ingredient_id: pair.dst.id,
          quantity: qtyNum,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message || 'Gagal transfer bahan baku.');
      setSuccessMsg(
        `Berhasil mengirim ${formatIngredientQty(qtyNum, pair.unit)} ${pair.name} antar cabang.`
      );
      setTransferQty('');
      void loadIngredients();
      void loadMovements();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal transfer bahan.');
    } finally {
      setTransferring(false);
    }
  }

  if (branchesLoaded && branches.length === 0 && isOwner) {
    return <BranchRequiredNotice />;
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-xl font-bold text-slate-900">Gudang Bahan Baku (Dapur &amp; F&amp;B)</h2>
            <Badge variant="brand">BOM Engine</Badge>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Kelola stok Roti, Daging, Kopi, Susu, konversi satuan beli, pencatatan bahan basi (*waste*), dan prediksi belanja.
          </p>
        </div>
        {isOwner && (
          <Button
            variant="primary"
            size="md"
            onClick={() => {
              setEditingItem(null);
              setFormOpen(true);
            }}
            disabled={!selectedBranchId}
            className="flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            Tambah Bahan Baku
          </Button>
        )}
      </div>

      {/* KPI Strip */}
      <MetricStrip
        title="Kesehatan Bahan Baku Cabang"
        metrics={[
          {
            label: 'Total Bahan Aktif',
            value: metrics.totalCount,
            subtext: 'Bahan mentah terdaftar',
            badge: <Badge variant="neutral">Dapur</Badge>,
          },
          {
            label: 'Nilai Persediaan Bahan',
            value: formatRupiah(metrics.totalStockValue),
            subtext: 'Modal bahan tersimpan di cabang',
            badge: <Badge variant="brand">Aset</Badge>,
          },
          {
            label: 'Bahan Kritis / Menipis',
            value: metrics.lowCount,
            subtext: 'Di bawah ambang minimum',
            badge:
              metrics.lowCount > 0 ? (
                <Badge variant="danger" dot>
                  Belanja
                </Badge>
              ) : (
                <Badge variant="success" dot>
                  Aman
                </Badge>
              ),
          },
          {
            label: 'Total Kerugian Waste',
            value: formatRupiah(metrics.wasteTotal),
            subtext: 'Dari riwayat bahan rusak/basi terbaru',
            badge:
              metrics.wasteTotal > 0 ? (
                <Badge variant="warning">Waste</Badge>
              ) : (
                <Badge variant="success">0 Waste</Badge>
              ),
          },
        ]}
      />

      {/* Branch Filter + Sub-navigation */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-card space-y-3">
        <div className="flex flex-col md:flex-row items-center justify-between gap-3">
          <div className="flex items-center gap-2 w-full md:w-auto">
            <Store className="w-4 h-4 text-slate-400 shrink-0" />
            <select
              aria-label="Pilih cabang bahan baku"
              disabled={!isOwner}
              value={selectedBranchId}
              onChange={(e) => setSelectedBranchId(e.target.value)}
              className="h-9 px-3 bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold text-slate-800"
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>

            <div className="relative flex-1 md:w-64">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari bahan atau kode..."
                className="w-full h-9 pl-8 pr-3 bg-slate-50 border border-slate-200 rounded-lg text-xs"
              />
            </div>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto w-full md:w-auto">
            {[
              { id: 'list' as const, label: 'Stok & Aksi', icon: UtensilsCrossed, show: true },
              { id: 'bom_plan' as const, label: 'Rencana Belanja AI', icon: Sparkles, show: isOwner },
              { id: 'transfer' as const, label: 'Mutasi Bahan', icon: ArrowLeftRight, show: isOwner && branches.length > 1 },
              { id: 'movements' as const, label: 'Kartu Stok & Waste', icon: History, show: true },
            ]
              .filter((t) => t.show)
              .map((t) => {
                const Icon = t.icon;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSubTab(t.id)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer ${
                      subTab === t.id
                        ? 'bg-brand-500 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {t.label}
                  </button>
                );
              })}
          </div>
        </div>
      </div>

      {/* Feedback Banners */}
      {successMsg && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center justify-between">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            {successMsg}
          </span>
          <button type="button" onClick={() => setSuccessMsg(null)} className="font-bold">
            ✕
          </button>
        </div>
      )}
      {errorMsg && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center justify-between">
          <span className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600" />
            {errorMsg}
          </span>
          <button type="button" onClick={() => setErrorMsg(null)} className="font-bold">
            ✕
          </button>
        </div>
      )}

      {/* Sub-tab 1: Master Bahan & Quick Actions */}
      {subTab === 'list' && (
        <div className="rounded-xl border border-slate-200 bg-white shadow-card overflow-hidden">
          {loading ? (
            <div className="p-12 text-center">
              <Loader2 className="w-7 h-7 animate-spin text-sage-600 mx-auto" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="p-6">
              <EmptyState
                icon={UtensilsCrossed}
                title="Belum Ada Bahan Baku"
                description="Tambahkan bahan mentah seperti Roti Burger, Daging Patty, Biji Kopi, atau Susu UHT untuk mulai memakai fitur Resep."
                actionLabel={isOwner ? 'Tambah Bahan Baku' : undefined}
                onAction={
                  isOwner
                    ? () => {
                        setEditingItem(null);
                        setFormOpen(true);
                      }
                    : undefined
                }
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <th className="py-3 px-4">Bahan Baku</th>
                    <th className="py-3 px-4">Konversi Satuan</th>
                    <th className="py-3 px-4 text-right">Modal Rata-rata</th>
                    <th className="py-3 px-4 text-center">Sisa Stok</th>
                    <th className="py-3 px-4 text-right">Aksi Gudang</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filtered.map((item) => {
                    const isLow = item.current_stock <= item.min_stock_alert;
                    const displayCost =
                      item.purchase_unit && item.conversion_factor > 1
                        ? `${formatRupiah(
                            Math.round((item.cost_per_1000_units * item.conversion_factor) / 1000)
                          )} / ${item.purchase_unit}`
                        : item.base_unit === 'pcs'
                        ? `${formatRupiah(Math.round(item.cost_per_1000_units / 1000))} / pcs`
                        : `${formatRupiah(item.cost_per_1000_units)} / 1.000 ${item.base_unit}`;

                    return (
                      <tr key={item.id} className="hover:bg-slate-50/80">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900">{item.name}</div>
                          <div className="text-[11px] font-mono text-slate-400">
                            {item.sku} • {item.category}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-slate-600">
                          {item.purchase_unit && item.conversion_factor > 1 ? (
                            <span>
                              1 {item.purchase_unit} ={' '}
                              <strong>
                                {formatIngredientQty(item.conversion_factor, item.base_unit)}
                              </strong>
                            </span>
                          ) : (
                            <span className="text-slate-400">Satuan langsung ({item.base_unit})</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-slate-700">
                          {displayCost}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <span
                            className={`font-mono font-bold ${
                              isLow ? 'text-rose-600' : 'text-slate-900'
                            }`}
                          >
                            {formatIngredientQty(item.current_stock, item.base_unit)}
                          </span>
                          {isLow && (
                            <div className="mt-0.5">
                              <Badge variant="danger" dot className="text-[10px] py-0 px-1.5">
                                Min {formatIngredientQty(item.min_stock_alert, item.base_unit)}
                              </Badge>
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center gap-1 flex-wrap justify-end">
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => setActionModal({ mode: 'RESTOCK', item })}
                              className="h-7 px-2 text-[11px]"
                            >
                              <PackageCheck className="w-3 h-3 mr-1 text-emerald-600" />
                              Restock
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => setActionModal({ mode: 'ADJUST', item })}
                              className="h-7 px-2 text-[11px]"
                            >
                              <RefreshCw className="w-3 h-3 mr-1 text-brand-600" />
                              Opname
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => setActionModal({ mode: 'WASTE', item })}
                              className="h-7 px-2 text-[11px] text-rose-700 hover:bg-rose-50"
                              title="Catat bahan basi / tumpah / rusak"
                            >
                              <Flame className="w-3 h-3 mr-1 text-rose-600" />
                              Waste
                            </Button>
                            {isOwner && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingItem(item);
                                    setFormOpen(true);
                                  }}
                                  className="p-1.5 text-slate-400 hover:text-brand-600"
                                  title="Ubah Bahan"
                                >
                                  <Edit2 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeactivate(item)}
                                  className="p-1.5 text-slate-400 hover:text-rose-600"
                                  title="Nonaktifkan"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Sub-tab 2: BOM Explosion Shopping Plan */}
      {subTab === 'bom_plan' && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Rencana Belanja Bahan Baku 7 Hari (AI BOM Explosion)
              </h3>
              <p className="text-xs text-slate-500">
                Dihitung otomatis dengan menerjemahkan prediksi penjualan menu ke takaran resep.
              </p>
            </div>
          </div>

          {bomPlans.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">
              Belum ada bahan baku yang terhubung ke resep menu dengan riwayat penjualan di cabang ini.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase text-slate-500">
                    <th className="py-2.5 px-3">Bahan Baku</th>
                    <th className="py-2.5 px-3">Menu Pemakai</th>
                    <th className="py-2.5 px-3 text-right">Prediksi Pakai 7 Hari</th>
                    <th className="py-2.5 px-3 text-right">Stok Kini</th>
                    <th className="py-2.5 px-3 text-right">Saran Beli</th>
                    <th className="py-2.5 px-3 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {bomPlans.map((plan) => {
                    const ingObj = ingredients.find((i) => i.id === plan.ingredient_id);
                    return (
                      <tr key={plan.ingredient_id}>
                        <td className="py-3 px-3">
                          <div className="font-semibold text-slate-900">{plan.name}</div>
                          <Badge
                            variant={
                              plan.urgency === 'CRITICAL'
                                ? 'danger'
                                : plan.urgency === 'WARNING'
                                ? 'warning'
                                : 'success'
                            }
                            className="text-[10px] mt-0.5"
                          >
                            {plan.days_of_cover !== null
                              ? `Cukup ±${plan.days_of_cover} hari`
                              : 'Aman'}
                          </Badge>
                        </td>
                        <td className="py-3 px-3 text-slate-600">
                          {plan.menus_driving_demand.slice(0, 3).join(', ') || '-'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono">
                          {formatIngredientQty(plan.forecast_7d_usage, plan.base_unit)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono">
                          {formatIngredientQty(plan.current_stock, plan.base_unit)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-bold text-brand-600">
                          {plan.suggested_restock_base > 0 ? (
                            <>
                              +{formatIngredientQty(plan.suggested_restock_base, plan.base_unit)}
                              {plan.purchase_unit && plan.suggested_restock_purchase ? (
                                <span className="block text-[10px] text-slate-500">
                                  (±{plan.suggested_restock_purchase} {plan.purchase_unit} •{' '}
                                  {formatRupiah(plan.estimated_cost)})
                                </span>
                              ) : (
                                <span className="block text-[10px] text-slate-500">
                                  ({formatRupiah(plan.estimated_cost)})
                                </span>
                              )}
                            </>
                          ) : (
                            <span className="text-emerald-600">Stok Cukup</span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right">
                          {plan.suggested_restock_base > 0 && ingObj && (
                            <Button
                              variant="primary"
                              size="sm"
                              onClick={() => setActionModal({ mode: 'RESTOCK', item: ingObj })}
                            >
                              Catat Beli
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Sub-tab 3: Inter-branch Ingredient Transfer */}
      {subTab === 'transfer' && (
        <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-card max-w-xl">
          <h3 className="text-sm font-bold text-slate-900 mb-1">
            Mutasi Bahan Baku Antarcabang
          </h3>
          <p className="text-xs text-slate-500 mb-4">
            Pindahkan surplus bahan baku ke cabang lain yang memiliki kode SKU dan satuan dasar sama.
          </p>

          <form onSubmit={handleTransferSubmit} className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                  Cabang Pengirim
                </label>
                <select
                  value={fromBranchId}
                  onChange={(e) => setFromBranchId(e.target.value)}
                  className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs font-semibold"
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                  Cabang Penerima
                </label>
                <select
                  value={toBranchId}
                  onChange={(e) => setToBranchId(e.target.value)}
                  className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs font-semibold"
                >
                  {branches
                    .filter((b) => b.id !== fromBranchId)
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                Bahan Baku (SKU Sepadan)
              </label>
              <select
                required
                value={selectedTransferSku}
                onChange={(e) => setSelectedTransferSku(e.target.value)}
                className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs"
              >
                <option value="">-- Pilih bahan baku --</option>
                {transferablePairs.map((pair) => (
                  <option key={pair.sku} value={pair.sku}>
                    {pair.name} ({pair.sku}) — Asal:{' '}
                    {formatIngredientQty(pair.src.current_stock, pair.unit)} → Tujuan:{' '}
                    {formatIngredientQty(pair.dst.current_stock, pair.unit)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                Kuantitas Kirim (Satuan Dasar)
              </label>
              <input
                type="number"
                required
                min="0.01"
                step="any"
                value={transferQty}
                onChange={(e) => setTransferQty(e.target.value)}
                placeholder="Masukkan jumlah kirim"
                className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs font-mono"
              />
            </div>

            <Button variant="primary" size="md" type="submit" disabled={transferring}>
              {transferring && <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />}
              Proses Mutasi Bahan
            </Button>
          </form>
        </div>
      )}

      {/* Sub-tab 4: Ingredient Stock Card & Waste Audit */}
      {subTab === 'movements' && (
        <div className="rounded-xl border border-slate-200 bg-white shadow-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase text-slate-500">
                  <th className="py-3 px-4">Waktu</th>
                  <th className="py-3 px-4">Bahan Baku</th>
                  <th className="py-3 px-4">Jenis</th>
                  <th className="py-3 px-4 text-right">Perubahan</th>
                  <th className="py-3 px-4 text-right">Stok Akhir</th>
                  <th className="py-3 px-4 text-right">Nilai Biaya</th>
                  <th className="py-3 px-4">Keterangan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {movements.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-400">
                      Belum ada riwayat pergerakan bahan baku.
                    </td>
                  </tr>
                ) : (
                  movements.map((m) => {
                    const unit = m.ingredients?.base_unit || '';
                    return (
                      <tr key={m.id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4 text-slate-500 whitespace-nowrap">
                          {formatDateId(m.created_at)}
                        </td>
                        <td className="py-2.5 px-4 font-semibold text-slate-900">
                          {m.ingredients?.name || '-'}
                        </td>
                        <td className="py-2.5 px-4">
                          <Badge
                            variant={
                              m.movement_type === 'WASTE'
                                ? 'danger'
                                : m.movement_type === 'RESTOCK' || m.movement_type === 'VOID_RETURN'
                                ? 'success'
                                : 'neutral'
                            }
                            className="text-[10px]"
                          >
                            {m.movement_type}
                          </Badge>
                        </td>
                        <td
                          className={`py-2.5 px-4 text-right font-mono font-bold ${
                            m.quantity_change < 0 ? 'text-rose-600' : 'text-emerald-600'
                          }`}
                        >
                          {m.quantity_change > 0 ? '+' : ''}
                          {formatIngredientQty(m.quantity_change, unit)}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono text-slate-700">
                          {formatIngredientQty(m.stock_after, unit)}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono text-slate-600">
                          {m.total_cost > 0 ? formatRupiah(m.total_cost) : '-'}
                        </td>
                        <td className="py-2.5 px-4 text-slate-500 max-w-xs truncate">
                          {m.note || '-'}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modals */}
      {formOpen && (
        <IngredientFormModal
          branchId={selectedBranchId}
          editing={editingItem}
          onClose={() => setFormOpen(false)}
          onSuccess={(msg) => {
            setSuccessMsg(msg);
            void loadIngredients();
          }}
        />
      )}

      {actionModal && (
        <IngredientActionModal
          mode={actionModal.mode}
          ingredient={actionModal.item}
          onClose={() => setActionModal(null)}
          onSuccess={(msg) => {
            setSuccessMsg(msg);
            void loadIngredients();
            void loadMovements();
            void loadBomRecommendations();
          }}
        />
      )}
    </div>
  );
}
