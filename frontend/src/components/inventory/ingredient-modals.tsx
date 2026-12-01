'use client';

import React, { useEffect, useState } from 'react';
import { formatRupiah } from '@/lib/format';
import {
  calculateIngredientLineCost,
  formatIngredientQty,
  IngredientUnit,
  toCostPer1000Units,
} from '@/lib/stock/bom-calculator';
import { Button } from '@/components/ui/button';
import { Loader2, X } from 'lucide-react';

export interface IngredientItem {
  id: string;
  branch_id: string;
  sku: string;
  name: string;
  category: string;
  base_unit: IngredientUnit;
  purchase_unit: string | null;
  conversion_factor: number;
  current_stock: number;
  min_stock_alert: number;
  cost_per_1000_units: number;
  vendor_id?: string | null;
}

export function IngredientFormModal({
  branchId,
  editing,
  onClose,
  onSuccess,
}: {
  branchId: string;
  editing: IngredientItem | null;
  onClose: () => void;
  onSuccess: (msg: string) => void;
}) {
  const [sku, setSku] = useState(editing?.sku || '');
  const [name, setName] = useState(editing?.name || '');
  const [category, setCategory] = useState(editing?.category || 'Bahan Utama');
  const [baseUnit, setBaseUnit] = useState<IngredientUnit>(editing?.base_unit || 'g');
  const [purchaseUnit, setPurchaseUnit] = useState(editing?.purchase_unit || '');
  const [conversionFactor, setConversionFactor] = useState(
    String(editing?.conversion_factor ?? 1)
  );
  const [minStockAlert, setMinStockAlert] = useState(String(editing?.min_stock_alert ?? 100));
  const [vendorId, setVendorId] = useState(editing?.vendor_id || '');
  const [vendorsList, setVendorsList] = useState<Array<{ id: string; name: string }>>([]);

  useEffect(() => {
    fetch('/api/vendors')
      .then((r) => r.json())
      .then((j) => {
        if (Array.isArray(j.data)) setVendorsList(j.data);
      })
      .catch(() => {});
  }, []);

  // User-friendly cost input: if conversion_factor > 1 and purchase_unit is set, let user enter cost per purchase_unit OR per base_unit!
  const initialPerPurchase = Boolean(editing?.purchase_unit && (editing?.conversion_factor ?? 1) > 1);
  const [priceBasis, setPriceBasis] = useState<'BASE' | 'PURCHASE'>(
    initialPerPurchase ? 'PURCHASE' : 'BASE'
  );
  const [priceInput, setPriceInput] = useState(() => {
    if (!editing) return '0';
    if (initialPerPurchase) {
      return String(
        Math.round((editing.cost_per_1000_units * editing.conversion_factor) / 1000)
      );
    }
    return String(Math.round((editing.cost_per_1000_units / 1000) * 100) / 100);
  });

  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const convNum = Math.max(0.01, Number(conversionFactor) || 1);
  const rawPriceNum = Math.max(0, Number(priceInput) || 0);
  const computedCost1000 = toCostPer1000Units(rawPriceNum, {
    perPurchaseUnit: priceBasis === 'PURCHASE',
    conversionFactor: convNum,
  });

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setErr(null);

    try {
      const payload = {
        ...(editing ? {} : { branch_id: branchId }),
        sku: sku.trim().toUpperCase(),
        name: name.trim(),
        category: category.trim() || 'Bahan Utama',
        base_unit: baseUnit,
        purchase_unit: purchaseUnit.trim() || null,
        conversion_factor: convNum,
        min_stock_alert: Math.max(0, Number(minStockAlert) || 0),
        cost_per_1000_units: computedCost1000,
        vendor_id: vendorId || null,
      };

      const res = await fetch(
        editing ? `/api/ingredients/${editing.id}` : '/api/ingredients',
        {
          method: editing ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message || 'Gagal menyimpan bahan baku.');

      onSuccess(
        editing
          ? `Bahan baku "${name}" berhasil diperbarui.`
          : `Bahan baku "${name}" berhasil ditambahkan.`
      );
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Gagal menyimpan bahan baku.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]">
        <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-900">
              {editing ? 'Ubah Bahan Baku' : 'Tambah Bahan Baku Baru'}
            </h3>
            <p className="text-xs text-slate-500">
              Bahan mentah dapur untuk dipotong otomatis oleh menu Resep (BOM).
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600 p-1">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto p-6 space-y-4">
          {err && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">
              {err}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Kode Bahan (SKU) *
              </label>
              <input
                type="text"
                required
                value={sku}
                onChange={(e) => setSku(e.target.value.toUpperCase())}
                placeholder="Mis. BHN-ROTI"
                className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs font-mono font-bold"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Kategori Bahan *
              </label>
              <input
                type="text"
                required
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="Bahan Utama / Kemasan"
                className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
              Nama Bahan Baku *
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Contoh: Roti Burger / Patty Daging / Susu UHT"
              className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs"
            />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Satuan Pakai Resep *
              </label>
              <select
                value={baseUnit}
                onChange={(e) => setBaseUnit(e.target.value as IngredientUnit)}
                className="w-full h-10 px-2.5 border border-slate-300 rounded-xl text-xs font-semibold"
              >
                <option value="g">Gram (g)</option>
                <option value="ml">Mililiter (ml)</option>
                <option value="pcs">Pcs / Lembar (pcs)</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Satuan Beli (Opsional)
              </label>
              <input
                type="text"
                value={purchaseUnit}
                onChange={(e) => setPurchaseUnit(e.target.value)}
                placeholder="Mis. Liter / Kg / Pak"
                className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Isi per Satuan Beli
              </label>
              <input
                type="number"
                min="0.01"
                step="any"
                value={conversionFactor}
                onChange={(e) => setConversionFactor(e.target.value)}
                placeholder="Mis. 1000"
                className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Estimasi Modal Awal (Rp)
              </label>
              <div className="flex gap-1.5">
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={priceInput}
                  onChange={(e) => setPriceInput(e.target.value)}
                  className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs font-mono"
                />
                {purchaseUnit.trim() && convNum > 1 && (
                  <select
                    value={priceBasis}
                    onChange={(e) => setPriceBasis(e.target.value as 'BASE' | 'PURCHASE')}
                    className="h-10 px-2 border border-slate-300 rounded-xl text-[11px] bg-slate-50"
                  >
                    <option value="PURCHASE">/{purchaseUnit}</option>
                    <option value="BASE">/{baseUnit}</option>
                  </select>
                )}
              </div>
              <p className="text-[10px] text-slate-400 mt-1">
                Setara {formatRupiah(computedCost1000)} per 1.000 {baseUnit}
              </p>
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Batas Alert Minimum ({baseUnit})
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={minStockAlert}
                onChange={(e) => setMinStockAlert(e.target.value)}
                className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs font-mono"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
              Vendor Langganan (Opsional — untuk Auto-Restock WA)
            </label>
            <select
              value={vendorId}
              onChange={(e) => setVendorId(e.target.value)}
              className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs bg-white"
            >
              <option value="">-- Belum dihubungkan ke Vendor --</option>
              {vendorsList.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <Button variant="secondary" size="md" type="button" onClick={onClose}>
              Batal
            </Button>
            <Button variant="primary" size="md" type="submit" disabled={submitting}>
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />}
              Simpan Bahan
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function IngredientActionModal({
  mode,
  ingredient,
  onClose,
  onSuccess,
}: {
  mode: 'RESTOCK' | 'ADJUST' | 'WASTE';
  ingredient: IngredientItem;
  onClose: () => void;
  onSuccess: (msg: string) => void;
}) {
  const hasPurchaseUnit = Boolean(ingredient.purchase_unit && ingredient.conversion_factor > 1);
  const [usePurchaseUnit, setUsePurchaseUnit] = useState(hasPurchaseUnit && mode === 'RESTOCK');
  const [qty, setQty] = useState(mode === 'ADJUST' ? String(ingredient.current_stock) : '');
  const [totalCost, setTotalCost] = useState('');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const qtyNum = Number(qty) || 0;
  const effectiveBaseQty =
    mode === 'RESTOCK' && usePurchaseUnit ? qtyNum * ingredient.conversion_factor : qtyNum;
  const estWasteCost =
    mode === 'WASTE'
      ? calculateIngredientLineCost(qtyNum, ingredient.cost_per_1000_units)
      : 0;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setErr(null);

    try {
      let endpoint = '/api/ingredients/restock';
      let body: Record<string, unknown> = {};

      if (mode === 'RESTOCK') {
        endpoint = '/api/ingredients/restock';
        body = {
          ingredient_id: ingredient.id,
          quantity: qtyNum,
          use_purchase_unit: usePurchaseUnit,
          total_cost: totalCost.trim() ? parseInt(totalCost.replace(/\D/g, ''), 10) : null,
          note: note.trim() || null,
        };
      } else if (mode === 'ADJUST') {
        endpoint = '/api/ingredients/adjust';
        body = {
          ingredient_id: ingredient.id,
          new_stock: qtyNum,
          reason: note.trim(),
        };
      } else {
        endpoint = '/api/ingredients/waste';
        body = {
          ingredient_id: ingredient.id,
          quantity: qtyNum,
          reason: note.trim(),
        };
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message || 'Gagal memproses mutasi bahan.');

      onSuccess(json?.data?.message || 'Mutasi bahan baku berhasil disimpan.');
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Terjadi kesalahan.');
    } finally {
      setSubmitting(false);
    }
  }

  const titles = {
    RESTOCK: 'Restock Belanja Bahan Baku',
    ADJUST: 'Opname Fisik Bahan Baku',
    WASTE: 'Catat Bahan Rusak / Basi (Waste)',
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-900">{titles[mode]}</h3>
            <p className="text-xs text-slate-500">
              {ingredient.name} • Stok kini:{' '}
              {formatIngredientQty(ingredient.current_stock, ingredient.base_unit)}
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600 p-1">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {err && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">
              {err}
            </div>
          )}

          {mode === 'RESTOCK' && hasPurchaseUnit && (
            <div className="flex items-center gap-2 bg-slate-50 p-2 rounded-xl border border-slate-200 text-xs">
              <button
                type="button"
                onClick={() => setUsePurchaseUnit(true)}
                className={`flex-1 py-1.5 rounded-lg font-semibold cursor-pointer ${
                  usePurchaseUnit ? 'bg-brand-500 text-white' : 'text-slate-600'
                }`}
              >
                Satuan Beli ({ingredient.purchase_unit})
              </button>
              <button
                type="button"
                onClick={() => setUsePurchaseUnit(false)}
                className={`flex-1 py-1.5 rounded-lg font-semibold cursor-pointer ${
                  !usePurchaseUnit ? 'bg-brand-500 text-white' : 'text-slate-600'
                }`}
              >
                Satuan Pakai ({ingredient.base_unit})
              </button>
            </div>
          )}

          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
              {mode === 'ADJUST'
                ? `Hasil Hitung Fisik (${ingredient.base_unit}) *`
                : `Jumlah ${
                    mode === 'RESTOCK' && usePurchaseUnit
                      ? ingredient.purchase_unit
                      : ingredient.base_unit
                  } *`}
            </label>
            <input
              type="number"
              required
              min={mode === 'ADJUST' ? '0' : '0.01'}
              step="any"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs font-mono font-bold"
            />
            {mode === 'RESTOCK' && usePurchaseUnit && qtyNum > 0 && (
              <p className="text-[11px] text-emerald-700 font-medium mt-1">
                Otomatis masuk gudang: +{formatIngredientQty(effectiveBaseQty, ingredient.base_unit)}
              </p>
            )}
            {mode === 'WASTE' && qtyNum > 0 && (
              <p className="text-[11px] text-rose-700 font-medium mt-1">
                Estimasi nilai kerugian bahan: {formatRupiah(estWasteCost)}
              </p>
            )}
          </div>

          {mode === 'RESTOCK' && (
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Total Harga Belanja Nota ini (Rp — Opsional)
              </label>
              <input
                type="text"
                value={totalCost}
                onChange={(e) => setTotalCost(e.target.value)}
                placeholder="Mis. 185000 (memperbarui HPP rata-rata otomatis)"
                className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs font-mono"
              />
            </div>
          )}

          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
              {mode === 'RESTOCK' ? 'Catatan Supplier / Nota' : 'Alasan Wajib *'}
            </label>
            <input
              type="text"
              required={mode !== 'RESTOCK'}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={
                mode === 'WASTE'
                  ? 'Contoh: Roti berjamur / Susu tumpah saat racik'
                  : mode === 'ADJUST'
                  ? 'Contoh: Stok opname tutup shift malam'
                  : 'Contoh: Belanja pasar pagi'
              }
              className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" size="sm" type="button" onClick={onClose}>
              Batal
            </Button>
            <Button
              variant={mode === 'WASTE' ? 'destructive-solid' : 'primary'}
              size="sm"
              type="submit"
              disabled={submitting}
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />}
              Simpan
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
