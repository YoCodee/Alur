'use client';

import React, { useState } from 'react';
import { formatRupiah } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Check, ChefHat, X } from 'lucide-react';

export interface PosModifierOption {
  id: string;
  name: string;
  extra_price: number;
  ingredient_id: string | null;
  ingredient_name: string | null;
  base_unit: string | null;
  quantity_needed: number;
}

interface ItemCustomizeModalProps {
  productName: string;
  basePrice: number;
  modifiers: PosModifierOption[];
  initialModifierIds?: string[];
  initialNote?: string;
  maxQuantityForSelection: (modifierIds: string[]) => number;
  onConfirm: (selectedModifierIds: string[], note: string) => void;
  onClose: () => void;
}

export function ItemCustomizeModal({
  productName,
  basePrice,
  modifiers,
  initialModifierIds = [],
  initialNote = '',
  maxQuantityForSelection,
  onConfirm,
  onClose,
}: ItemCustomizeModalProps) {
  const [selectedIds, setSelectedIds] = useState<string[]>(initialModifierIds);
  const [note, setNote] = useState(initialNote);

  function toggleModifier(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  const extraTotal = modifiers
    .filter((m) => selectedIds.includes(m.id))
    .reduce((sum, m) => sum + m.extra_price, 0);

  const maxAllowed = maxQuantityForSelection(selectedIds);

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ChefHat className="w-4 h-4 text-brand-600" />
            <div>
              <h3 className="text-sm font-bold text-slate-900">{productName}</h3>
              <p className="text-[11px] text-slate-500">
                Harga dasar {formatRupiah(basePrice)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 p-1 rounded"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {modifiers.length > 0 && (
            <div className="space-y-2">
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Pilih Topping / Opsi Tambahan
              </label>
              <div className="space-y-1.5 max-h-52 overflow-y-auto">
                {modifiers.map((mod) => {
                  const checked = selectedIds.includes(mod.id);
                  return (
                    <button
                      key={mod.id}
                      type="button"
                      onClick={() => toggleModifier(mod.id)}
                      className={`w-full p-2.5 rounded-xl border text-left flex items-center justify-between text-xs transition-all cursor-pointer ${
                        checked
                          ? 'border-brand-500 bg-brand-50/70 text-slate-900'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-4 h-4 rounded flex items-center justify-center border ${
                            checked
                              ? 'bg-brand-500 border-brand-500 text-white'
                              : 'border-slate-300 bg-white'
                          }`}
                        >
                          {checked && <Check className="w-3 h-3" />}
                        </span>
                        <div>
                          <span className="font-semibold">{mod.name}</span>
                          {mod.ingredient_name && mod.quantity_needed > 0 && (
                            <span className="block text-[10px] text-slate-400">
                              Potong {mod.quantity_needed} {mod.base_unit} {mod.ingredient_name}
                            </span>
                          )}
                        </div>
                      </div>
                      <span className="font-mono font-bold text-slate-800">
                        {mod.extra_price > 0 ? `+${formatRupiah(mod.extra_price)}` : 'Gratis'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
              Catatan Dapur / Kasir (Opsional)
            </label>
            <input
              type="text"
              maxLength={200}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Contoh: Tanpa bawang, pedas sedang, es sedikit..."
              className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs text-slate-900"
            />
          </div>

          {maxAllowed <= 0 && (
            <p className="text-xs text-rose-600 font-medium">
              Stok bahan untuk kombinasi opsi ini tidak mencukupi.
            </p>
          )}
        </div>

        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
          <div className="text-xs">
            <span className="text-slate-500 block">Harga per porsi</span>
            <span className="font-mono font-bold text-slate-900">
              {formatRupiah(basePrice + extraTotal)}
            </span>
          </div>
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" type="button" onClick={onClose}>
              Batal
            </Button>
            <Button
              variant="primary"
              size="sm"
              type="button"
              disabled={maxAllowed <= 0}
              onClick={() => onConfirm(selectedIds, note.trim())}
            >
              Masukkan Pesanan
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
