'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { formatRupiah } from '@/lib/format';
import {
  calculateAvailablePortions,
  calculateIngredientLineCost,
  calculateRecipePortionCost,
  formatIngredientQty,
  IngredientSnapshot,
  InventoryMode,
} from '@/lib/stock/bom-calculator';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  AlertCircle,
  ChefHat,
  Loader2,
  Package,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';

interface RecipeDraftRow {
  ingredient_id: string;
  quantity_needed: string;
}

interface ModifierDraftRow {
  id?: string | null;
  name: string;
  extra_price: string;
  ingredient_id: string;
  quantity_needed: string;
}

export interface RecipeEditorProduct {
  id: string;
  branch_id: string;
  sku: string;
  name: string;
  inventory_mode?: InventoryMode;
  cost_price: number;
  selling_price: number;
  stock: number;
}

interface RecipeEditorModalProps {
  product: RecipeEditorProduct | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}

export function RecipeEditorModal({ product, onClose, onSaved }: RecipeEditorModalProps) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [mode, setMode] = useState<InventoryMode>('DIRECT');
  const [ingredients, setIngredients] = useState<IngredientSnapshot[]>([]);
  const [recipeRows, setRecipeRows] = useState<RecipeDraftRow[]>([]);
  const [modifierRows, setModifierRows] = useState<ModifierDraftRow[]>([]);

  useEffect(() => {
    if (!product) return;
    let active = true;

    async function load() {
      setLoading(true);
      setErrorMsg(null);
      try {
        const [ingRes, recRes] = await Promise.all([
          fetch(`/api/ingredients?branch_id=${product!.branch_id}`),
          fetch(`/api/products/${product!.id}/recipe`),
        ]);
        const ingJson = await ingRes.json();
        const recJson = await recRes.json();

        if (!active) return;

        const ingList: IngredientSnapshot[] = ingRes.ok ? ingJson.data || [] : [];
        setIngredients(ingList);

        if (recRes.ok && recJson.data) {
          const loadedMode: InventoryMode =
            recJson.data.product?.inventory_mode || product!.inventory_mode || 'DIRECT';
          setMode(loadedMode);

          const loadedRecipes: RecipeDraftRow[] = (recJson.data.recipe_items || []).map(
            (r: { ingredient_id: string; quantity_needed: number }) => ({
              ingredient_id: r.ingredient_id,
              quantity_needed: String(r.quantity_needed),
            })
          );
          setRecipeRows(loadedRecipes);

          const loadedMods: ModifierDraftRow[] = (recJson.data.modifiers || []).map(
            (m: {
              id: string;
              name: string;
              extra_price: number;
              ingredient_id?: string | null;
              quantity_needed?: number;
            }) => ({
              id: m.id,
              name: m.name,
              extra_price: String(m.extra_price || 0),
              ingredient_id: m.ingredient_id || '',
              quantity_needed: String(m.quantity_needed || 0),
            })
          );
          setModifierRows(loadedMods);
        } else {
          setMode(product!.inventory_mode || 'DIRECT');
        }
      } catch {
        if (active) setErrorMsg('Gagal memuat data resep dan bahan baku.');
      } finally {
        if (active) setLoading(false);
      }
    }

    void load();
    return () => {
      active = false;
    };
  }, [product]);

  const ingredientsById = useMemo(() => {
    const map = new Map<string, IngredientSnapshot>();
    ingredients.forEach((i) => map.set(i.id, i));
    return map;
  }, [ingredients]);

  const parsedRecipeLines = useMemo(() => {
    return recipeRows
      .filter((r) => r.ingredient_id && Number(r.quantity_needed) > 0)
      .map((r) => ({
        ingredient_id: r.ingredient_id,
        quantity_needed: Number(r.quantity_needed),
      }));
  }, [recipeRows]);

  const autoRecipeCost = useMemo(() => {
    return calculateRecipePortionCost(parsedRecipeLines, ingredientsById);
  }, [parsedRecipeLines, ingredientsById]);

  const previewAvailability = useMemo(() => {
    if (!product) return null;
    return calculateAvailablePortions(
      { inventory_mode: mode, stock: product.stock },
      parsedRecipeLines,
      ingredientsById
    );
  }, [product, mode, parsedRecipeLines, ingredientsById]);

  if (!product) return null;

  const effectiveCost = mode === 'RECIPE' ? autoRecipeCost : product.cost_price;
  const estMarginPct =
    product.selling_price > 0
      ? Math.round(((product.selling_price - effectiveCost) / product.selling_price) * 100)
      : 0;

  function addRecipeRow() {
    const unused = ingredients.find(
      (i) => !recipeRows.some((r) => r.ingredient_id === i.id)
    );
    setRecipeRows((prev) => [
      ...prev,
      { ingredient_id: unused?.id || ingredients[0]?.id || '', quantity_needed: '1' },
    ]);
  }

  function addModifierRow() {
    setModifierRows((prev) => [
      ...prev,
      { name: '', extra_price: '0', ingredient_id: '', quantity_needed: '0' },
    ]);
  }

  async function handleSave() {
    if (!product) return;
    setErrorMsg(null);

    if (mode === 'RECIPE' && parsedRecipeLines.length === 0) {
      setErrorMsg('Tambahkan minimal 1 bahan baku untuk menu berbasis Resep.');
      return;
    }

    // Prevent duplicate ingredients in recipe
    const seen = new Set<string>();
    for (const line of parsedRecipeLines) {
      if (seen.has(line.ingredient_id)) {
        setErrorMsg('Bahan baku tidak boleh duplikat dalam satu resep.');
        return;
      }
      seen.add(line.ingredient_id);
    }

    const cleanedModifiers = modifierRows
      .filter((m) => m.name.trim().length > 0)
      .map((m) => ({
        ...(m.id ? { id: m.id } : {}),
        name: m.name.trim(),
        extra_price: Math.max(0, parseInt(m.extra_price.replace(/\D/g, ''), 10) || 0),
        ingredient_id: m.ingredient_id || null,
        quantity_needed: m.ingredient_id ? Math.max(0, Number(m.quantity_needed) || 0) : 0,
      }));

    setSaving(true);
    try {
      const res = await fetch(`/api/products/${product.id}/recipe`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inventory_mode: mode,
          recipe_items: mode === 'RECIPE' ? parsedRecipeLines : [],
          modifiers: cleanedModifiers,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error?.message || 'Gagal menyimpan konfigurasi resep.');
      }
      onSaved(`Konfigurasi stok & resep "${product.name}" berhasil disimpan.`);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal menyimpan resep.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl max-w-2xl w-full shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-brand-100 text-brand-600 flex items-center justify-center">
              <ChefHat className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Mode Stok, Resep &amp; Opsi Menu
              </h3>
              <p className="text-xs text-slate-500">
                {product.name} ({product.sku}) • Harga Jual {formatRupiah(product.selling_price)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 rounded-lg p-1 hover:bg-slate-200/60"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto p-6 space-y-5">
          {errorMsg && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {loading ? (
            <div className="py-12 text-center">
              <Loader2 className="w-7 h-7 animate-spin text-sage-600 mx-auto" />
              <p className="text-xs text-slate-500 mt-2">Memuat komposisi resep...</p>
            </div>
          ) : (
            <>
              {/* 1. Inventory Mode Selector */}
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
                  Cara Pemotongan Stok saat Terjual di POS
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {[
                    {
                      id: 'DIRECT' as const,
                      title: 'Barang Jadi (Retail)',
                      desc: 'Potong stok produk langsung (mis. Air Mineral, Snack)',
                    },
                    {
                      id: 'RECIPE' as const,
                      title: 'Resep Bahan (Resto)',
                      desc: 'Potong stok bahan baku otomatis (mis. Burger, Kopi)',
                    },
                    {
                      id: 'NONE' as const,
                      title: 'Jasa / Non-Stok',
                      desc: 'Tidak memotong stok fisik (mis. Kemasan Kado, Jasa)',
                    },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setMode(opt.id)}
                      className={`text-left p-3 rounded-xl border transition-all cursor-pointer ${
                        mode === opt.id
                          ? 'border-brand-500 bg-brand-50/70 ring-2 ring-brand-500/15'
                          : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      <div className="text-xs font-bold text-slate-900">{opt.title}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                        {opt.desc}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {/* 2. Recipe Ingredients Builder (when RECIPE) */}
              {mode === 'RECIPE' && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-xs font-bold text-slate-900">
                        Takaran Bahan Baku per 1 Porsi
                      </h4>
                      <p className="text-[11px] text-slate-500">
                        Modal menu dihitung otomatis dari harga rata-rata bahan baku.
                      </p>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      type="button"
                      disabled={ingredients.length === 0}
                      onClick={addRecipeRow}
                      className="flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Tambah Bahan
                    </Button>
                  </div>

                  {ingredients.length === 0 ? (
                    <div className="p-4 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-center gap-2">
                      <Package className="w-4 h-4 shrink-0 text-amber-600" />
                      <span>
                        Belum ada master Bahan Baku di cabang ini. Buka tab{' '}
                        <strong>Bahan Baku</strong> pada halaman Inventaris untuk menambahkan Roti,
                        Daging, Susu, dll. terlebih dahulu.
                      </span>
                    </div>
                  ) : recipeRows.length === 0 ? (
                    <p className="text-xs text-slate-500 py-3 text-center">
                      Klik &quot;Tambah Bahan&quot; untuk mulai menyusun komposisi resep.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {recipeRows.map((row, idx) => {
                        const ing = ingredientsById.get(row.ingredient_id);
                        const qty = Number(row.quantity_needed) || 0;
                        const lineCost = ing
                          ? calculateIngredientLineCost(qty, ing.cost_per_1000_units)
                          : 0;
                        return (
                          <div
                            key={idx}
                            className="grid grid-cols-12 gap-2 items-center bg-white p-2.5 rounded-lg border border-slate-200"
                          >
                            <div className="col-span-6">
                              <select
                                aria-label="Pilih bahan baku"
                                value={row.ingredient_id}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setRecipeRows((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, ingredient_id: val } : r))
                                  );
                                }}
                                className="w-full h-9 px-2.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-800"
                              >
                                {ingredients.map((opt) => (
                                  <option key={opt.id} value={opt.id}>
                                    {opt.name} (Stok: {formatIngredientQty(opt.current_stock, opt.base_unit)})
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="col-span-3 relative">
                              <input
                                aria-label="Takaran bahan"
                                type="number"
                                min="0.01"
                                step="any"
                                value={row.quantity_needed}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setRecipeRows((prev) =>
                                    prev.map((r, i) =>
                                      i === idx ? { ...r, quantity_needed: val } : r
                                    )
                                  );
                                }}
                                className="w-full h-9 pl-2.5 pr-9 border border-slate-200 rounded-lg text-xs font-mono font-bold text-slate-900"
                              />
                              <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] font-mono text-slate-400">
                                {ing?.base_unit || ''}
                              </span>
                            </div>
                            <div className="col-span-2 text-right font-mono text-xs text-slate-700 font-semibold">
                              {formatRupiah(lineCost)}
                            </div>
                            <div className="col-span-1 text-right">
                              <button
                                type="button"
                                onClick={() =>
                                  setRecipeRows((prev) => prev.filter((_, i) => i !== idx))
                                }
                                className="p-1.5 text-slate-400 hover:text-rose-600 rounded"
                                title="Hapus bahan"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Live Recipe Summary */}
                  <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-brand-500" />
                      <span className="text-slate-600">Kapasitas dari stok saat ini:</span>
                      <Badge
                        variant={
                          (previewAvailability?.available_portions ?? 0) > 5 ? 'success' : 'warning'
                        }
                      >
                        {previewAvailability?.available_portions ?? 0} porsi
                      </Badge>
                      {previewAvailability?.bottleneck_ingredient && (
                        <span className="text-[11px] text-slate-500">
                          (dibatasi {previewAvailability.bottleneck_ingredient})
                        </span>
                      )}
                    </div>
                    <div className="font-mono font-bold text-slate-900">
                      Modal Resep: {formatRupiah(autoRecipeCost)} • Margin {estMarginPct}%
                    </div>
                  </div>
                </div>
              )}

              {/* 3. Optional Modifiers / Topping */}
              <div className="rounded-xl border border-slate-200 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="text-xs font-bold text-slate-900">
                      Opsi Tambahan / Topping (Opsional)
                    </h4>
                    <p className="text-[11px] text-slate-500">
                      Contoh: Extra Keju (+Rp 4.000, potong 1 pcs Keju) atau Less Sugar (+Rp 0).
                    </p>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    type="button"
                    onClick={addModifierRow}
                    className="flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Tambah Opsi
                  </Button>
                </div>

                {modifierRows.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-2">
                    Belum ada opsi tambahan untuk produk ini.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {modifierRows.map((mod, idx) => {
                      const ing = mod.ingredient_id ? ingredientsById.get(mod.ingredient_id) : null;
                      return (
                        <div
                          key={idx}
                          className="grid grid-cols-12 gap-2 items-center bg-slate-50 p-2.5 rounded-lg border border-slate-200"
                        >
                          <div className="col-span-4">
                            <input
                              type="text"
                              placeholder="Nama opsi (mis. Extra Keju)"
                              value={mod.name}
                              onChange={(e) => {
                                const val = e.target.value;
                                setModifierRows((prev) =>
                                  prev.map((m, i) => (i === idx ? { ...m, name: val } : m))
                                );
                              }}
                              className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-900"
                            />
                          </div>
                          <div className="col-span-3">
                            <input
                              type="text"
                              placeholder="+Harga Rp"
                              value={mod.extra_price}
                              onChange={(e) => {
                                const val = e.target.value;
                                setModifierRows((prev) =>
                                  prev.map((m, i) => (i === idx ? { ...m, extra_price: val } : m))
                                );
                              }}
                              className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg text-xs font-mono text-slate-900"
                            />
                          </div>
                          <div className="col-span-3">
                            <select
                              value={mod.ingredient_id}
                              onChange={(e) => {
                                const val = e.target.value;
                                setModifierRows((prev) =>
                                  prev.map((m, i) =>
                                    i === idx ? { ...m, ingredient_id: val } : m
                                  )
                                );
                              }}
                              className="w-full h-9 px-2 bg-white border border-slate-200 rounded-lg text-xs text-slate-700"
                            >
                              <option value="">Tanpa potong bahan</option>
                              {ingredients.map((opt) => (
                                <option key={opt.id} value={opt.id}>
                                  {opt.name} ({opt.base_unit})
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="col-span-1">
                            {mod.ingredient_id && (
                              <input
                                type="number"
                                min="0"
                                step="any"
                                title={`Takaran (${ing?.base_unit || ''})`}
                                value={mod.quantity_needed}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setModifierRows((prev) =>
                                    prev.map((m, i) =>
                                      i === idx ? { ...m, quantity_needed: val } : m
                                    )
                                  );
                                }}
                                className="w-full h-9 px-1.5 bg-white border border-slate-200 rounded-lg text-xs font-mono text-center"
                              />
                            )}
                          </div>
                          <div className="col-span-1 text-right">
                            <button
                              type="button"
                              onClick={() =>
                                setModifierRows((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="p-1.5 text-slate-400 hover:text-rose-600 rounded"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5">
          <Button variant="secondary" size="md" disabled={saving} onClick={onClose}>
            Batal
          </Button>
          <Button
            variant="primary"
            size="md"
            disabled={saving || loading}
            onClick={handleSave}
            className="flex items-center gap-1.5"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Simpan Mode &amp; Resep
          </Button>
        </div>
      </div>
    </div>
  );
}
