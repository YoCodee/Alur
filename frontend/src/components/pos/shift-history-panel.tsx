'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { formatRupiah } from '@/lib/format';
import { formatDateTimeId } from '@/lib/date';
import { evaluateShiftCashVariance } from '@/lib/pos/shift-calculator';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import {
  Clock,
  Store,
  RotateCcw,
  Loader2,
  Eye,
  X,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react';

interface ShiftRecord {
  id: string;
  branch_id: string;
  branch_name: string;
  opened_by_name: string;
  closed_by_name?: string | null;
  shift_label: string;
  status: 'OPEN' | 'CLOSED';
  business_date: string;
  opened_at: string;
  closed_at?: string | null;
  opening_cash: number;
  expected_cash?: number | null;
  actual_cash?: number | null;
  cash_difference?: number | null;
  total_cash_sales: number;
  total_qris_sales: number;
  total_transfer_sales: number;
  total_void_amount: number;
  total_transactions: number;
  total_void_count: number;
  total_cash_in: number;
  total_cash_out: number;
  notes?: string | null;
}

interface Branch {
  id: string;
  name: string;
}

export function ShiftHistoryPanel({ branches }: { branches: Branch[] }) {
  const [shifts, setShifts] = useState<ShiftRecord[]>([]);
  const [schemaReady, setSchemaReady] = useState(true);
  const [loading, setLoading] = useState(true);
  const [selectedBranchId, setSelectedBranchId] = useState<string>('ALL');
  const [selectedShift, setSelectedShift] = useState<ShiftRecord | null>(null);

  const fetchShifts = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ limit: '50' });
      if (selectedBranchId !== 'ALL') {
        params.set('branch_id', selectedBranchId);
      }
      const res = await fetch(`/api/shifts?${params.toString()}`);
      const json = await res.json();
      if (res.ok && json.data) {
        setSchemaReady(json.data.schema_ready !== false);
        setShifts(json.data.shifts ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, [selectedBranchId]);

  useEffect(() => {
    fetchShifts();
  }, [fetchShifts]);

  if (!schemaReady) {
    return (
      <div className="bg-amber-50 border border-amber-200 rounded-2xl p-6 text-sm text-amber-900">
        <div className="font-bold flex items-center gap-2 mb-1">
          <AlertTriangle className="w-4 h-4 text-amber-600" />
          Tabel Shift Kasir Belum Diaktifkan di Database
        </div>
        <p className="text-xs text-amber-800">
          Jalankan skrip <code className="font-mono bg-amber-100 px-1.5 py-0.5 rounded">database/migration_v4_pos_shifts.sql</code> dan{' '}
          <code className="font-mono bg-amber-100 px-1.5 py-0.5 rounded">database/functions.sql</code> di Supabase SQL Editor untuk mengaktifkan fitur Shift Kasir &amp; Z-Report.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Store className="w-4 h-4 text-brand-600" />
          <select
            aria-label="Filter cabang shift"
            value={selectedBranchId}
            onChange={(e) => setSelectedBranchId(e.target.value)}
            className="bg-slate-50 border border-slate-300 text-slate-800 text-xs rounded-lg px-3 py-1.5 font-semibold"
          >
            <option value="ALL">Semua Cabang</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </div>
        <Button variant="secondary" size="sm" onClick={fetchShifts} disabled={loading} className="gap-1.5">
          <RotateCcw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Segarkan
        </Button>
      </div>

      {loading ? (
        <div className="py-16 flex flex-col items-center justify-center text-slate-400">
          <Loader2 className="w-8 h-8 animate-spin text-brand-600 mb-2" />
          <p className="text-xs">Memuat riwayat shift kasir...</p>
        </div>
      ) : shifts.length === 0 ? (
        <EmptyState
          icon={Clock}
          title="Belum ada riwayat shift kasir"
          description="Buka shift dari halaman Kasir POS agar serah terima laci tunai dan Z-Report terekam otomatis di sini."
        />
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                <th className="py-3 px-4">Shift &amp; Cabang</th>
                <th className="py-3 px-4">Kasir</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Omzet Shift</th>
                <th className="py-3 px-4 text-right">Ekspektasi Kas</th>
                <th className="py-3 px-4 text-right">Kas Fisik</th>
                <th className="py-3 px-4 text-right">Selisih Laci</th>
                <th className="py-3 px-4 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shifts.map((sh) => {
                const totalRev =
                  Number(sh.total_cash_sales || 0) +
                  Number(sh.total_qris_sales || 0) +
                  Number(sh.total_transfer_sales || 0);
                const variance =
                  sh.status === 'CLOSED' && sh.expected_cash != null && sh.actual_cash != null
                    ? evaluateShiftCashVariance(Number(sh.expected_cash), Number(sh.actual_cash))
                    : null;

                return (
                  <tr key={sh.id} className="hover:bg-slate-50/60">
                    <td className="py-3 px-4">
                      <div className="font-bold text-slate-900">{sh.shift_label}</div>
                      <div className="text-[11px] text-slate-500">
                        {sh.branch_name} · {formatDateTimeId(sh.opened_at)}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-800">{sh.opened_by_name}</div>
                      {sh.closed_by_name && sh.closed_by_name !== sh.opened_by_name && (
                        <div className="text-[11px] text-slate-400">Tutup: {sh.closed_by_name}</div>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      {sh.status === 'OPEN' ? (
                        <Badge variant="success" dot>
                          Aktif
                        </Badge>
                      ) : (
                        <Badge variant="neutral">Selesai</Badge>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-bold tabular-nums text-slate-900">
                      {sh.status === 'CLOSED' ? formatRupiah(totalRev) : 'Berjalan'}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums text-slate-700">
                      {sh.expected_cash != null ? formatRupiah(sh.expected_cash) : '—'}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums text-slate-700">
                      {sh.actual_cash != null ? formatRupiah(sh.actual_cash) : '—'}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums">
                      {variance ? (
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-bold text-[11px] ${
                            variance.status === 'MATCH'
                              ? 'bg-emerald-50 text-emerald-700'
                              : variance.status === 'MINOR_VARIANCE'
                              ? 'bg-amber-50 text-amber-800'
                              : 'bg-rose-50 text-rose-700'
                          }`}
                        >
                          {variance.status === 'MATCH' ? (
                            <CheckCircle2 className="w-3 h-3" />
                          ) : (
                            <AlertTriangle className="w-3 h-3" />
                          )}
                          {Number(sh.cash_difference || 0) > 0 ? '+' : ''}
                          {formatRupiah(Number(sh.cash_difference || 0))}
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setSelectedShift(sh)}
                        className="gap-1 h-7 text-[11px]"
                      >
                        <Eye className="w-3 h-3" />
                        Z-Report
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Detail Modal */}
      {selectedShift && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-md w-full overflow-hidden">
            <div className="p-5 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  Audit Z-Report — {selectedShift.shift_label}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">{selectedShift.branch_name}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedShift(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              <div className="bg-slate-50 p-3 rounded-xl space-y-1 text-[11px]">
                <div className="flex justify-between">
                  <span className="text-slate-500">Buka</span>
                  <span className="font-semibold">
                    {selectedShift.opened_by_name} · {formatDateTimeId(selectedShift.opened_at)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Tutup</span>
                  <span className="font-semibold">
                    {selectedShift.closed_at
                      ? `${selectedShift.closed_by_name || '-'} · ${formatDateTimeId(selectedShift.closed_at)}`
                      : 'Masih aktif'}
                  </span>
                </div>
              </div>

              <div className="border border-slate-200 rounded-xl divide-y divide-slate-100">
                <div className="flex justify-between px-3 py-2">
                  <span>Cash / QRIS / Transfer</span>
                  <span className="font-bold tabular-nums">
                    {formatRupiah(selectedShift.total_cash_sales)} /{' '}
                    {formatRupiah(selectedShift.total_qris_sales)} /{' '}
                    {formatRupiah(selectedShift.total_transfer_sales)}
                  </span>
                </div>
                <div className="flex justify-between px-3 py-2">
                  <span>Modal Awal</span>
                  <span className="font-semibold tabular-nums">{formatRupiah(selectedShift.opening_cash)}</span>
                </div>
                <div className="flex justify-between px-3 py-2">
                  <span>Kas Masuk / Kas Keluar Laci</span>
                  <span className="font-semibold tabular-nums">
                    +{formatRupiah(selectedShift.total_cash_in)} / -{formatRupiah(selectedShift.total_cash_out)}
                  </span>
                </div>
                <div className="flex justify-between px-3 py-2 bg-slate-50 font-bold">
                  <span>Ekspektasi vs Fisik</span>
                  <span className="tabular-nums">
                    {selectedShift.expected_cash != null ? formatRupiah(selectedShift.expected_cash) : '—'} vs{' '}
                    {selectedShift.actual_cash != null ? formatRupiah(selectedShift.actual_cash) : '—'}
                  </span>
                </div>
                <div className="flex justify-between px-3 py-2 font-extrabold">
                  <span>Selisih Kas</span>
                  <span
                    className={`tabular-nums ${
                      (selectedShift.cash_difference ?? 0) === 0
                        ? 'text-emerald-700'
                        : (selectedShift.cash_difference ?? 0) < 0
                        ? 'text-rose-700'
                        : 'text-amber-700'
                    }`}
                  >
                    {selectedShift.cash_difference != null
                      ? `${selectedShift.cash_difference > 0 ? '+' : ''}${formatRupiah(selectedShift.cash_difference)}`
                      : '—'}
                  </span>
                </div>
              </div>

              {selectedShift.notes && (
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-700 whitespace-pre-wrap">
                  <strong>Catatan:</strong> {selectedShift.notes}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
