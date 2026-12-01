'use client';

import React, { useState } from 'react';
import { formatRupiah } from '@/lib/format';
import { formatDateTimeId } from '@/lib/date';
import { SHIFT_LABELS } from '@/lib/validators/shifts';
import { CashVarianceEvaluation, ShiftLiveSummary } from '@/lib/pos/shift-calculator';
import { Button } from '@/components/ui/button';
import {
  Clock,
  Lock,
  Unlock,
  ArrowDownCircle,
  ArrowUpCircle,
  AlertTriangle,
  CheckCircle2,
  Printer,
  X,
  Loader2,
  ShieldCheck,
  Wallet,
  RefreshCw,
} from 'lucide-react';

export interface ActiveShiftData {
  id: string;
  branch_id: string;
  branch_name?: string;
  opened_by_name: string;
  shift_label: string;
  status: 'OPEN' | 'CLOSED';
  opened_at: string;
  opening_cash: number;
  notes?: string | null;
  live_summary?: ShiftLiveSummary;
  cash_movements?: Array<{
    id: string;
    movement_type: 'CASH_IN' | 'CASH_OUT';
    amount: number;
    reason: string;
    created_by_name?: string | null;
    created_at: string;
  }>;
}

export interface ClosedZReport {
  id: string;
  branch_id: string;
  shift_label: string;
  opened_by_name: string;
  closed_by_name: string;
  opened_at: string;
  closed_at: string;
  opening_cash: number;
  total_cash_sales: number;
  total_qris_sales: number;
  total_transfer_sales: number;
  total_revenue: number;
  total_cash_in: number;
  total_cash_out: number;
  expected_cash: number;
  actual_cash: number;
  cash_difference: number;
  total_transactions: number;
  total_void_count: number;
  total_void_amount: number;
}

interface ShiftControlBarProps {
  branchId: string;
  branchName: string;
  schemaReady: boolean;
  loadingShift: boolean;
  activeShift: ActiveShiftData | null;
  openModalTrigger: boolean;
  onConsumeOpenModalTrigger: () => void;
  onShiftChanged: () => void;
}

const OPENING_PRESETS = [0, 200_000, 300_000, 500_000];

export function ShiftControlBar({
  branchId,
  branchName,
  schemaReady,
  loadingShift,
  activeShift,
  openModalTrigger,
  onConsumeOpenModalTrigger,
  onShiftChanged,
}: ShiftControlBarProps) {
  const [showOpenModal, setShowOpenModal] = useState(false);
  const [showCashModal, setShowCashModal] = useState(false);
  const [showCloseModal, setShowCloseModal] = useState(false);

  // Open Shift form
  const [shiftLabel, setShiftLabel] = useState<string>('Shift Pagi');
  const [openingCash, setOpeningCash] = useState<string>('300000');
  const [openNotes, setOpenNotes] = useState<string>('');
  const [submittingOpen, setSubmittingOpen] = useState(false);
  const [openErr, setOpenErr] = useState<string | null>(null);

  // Cash Movement form
  const [movementType, setMovementType] = useState<'CASH_IN' | 'CASH_OUT'>('CASH_OUT');
  const [movementAmount, setMovementAmount] = useState<string>('');
  const [movementReason, setMovementReason] = useState<string>('');
  const [submittingMov, setSubmittingMov] = useState(false);
  const [movErr, setMovErr] = useState<string | null>(null);

  // Close Shift (Blind Count) form
  const [actualCash, setActualCash] = useState<string>('');
  const [closeNotes, setCloseNotes] = useState<string>('');
  const [submittingClose, setSubmittingClose] = useState(false);
  const [closeErr, setCloseErr] = useState<string | null>(null);

  // Z-Report result modal
  const [zReport, setZReport] = useState<ClosedZReport | null>(null);
  const [zVariance, setZVariance] = useState<CashVarianceEvaluation | null>(null);

  React.useEffect(() => {
    if (openModalTrigger) {
      setShowOpenModal(true);
      onConsumeOpenModalTrigger();
    }
  }, [openModalTrigger, onConsumeOpenModalTrigger]);

  const handleOpenShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!branchId) return;
    setSubmittingOpen(true);
    setOpenErr(null);
    try {
      const res = await fetch('/api/shifts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch_id: branchId,
          opening_cash: Math.max(0, parseInt(openingCash || '0', 10) || 0),
          shift_label: shiftLabel,
          notes: openNotes.trim() || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error?.message || 'Gagal membuka shift kasir.');
      }
      setShowOpenModal(false);
      setOpenNotes('');
      onShiftChanged();
    } catch (err) {
      setOpenErr(err instanceof Error ? err.message : 'Gagal membuka shift');
    } finally {
      setSubmittingOpen(false);
    }
  };

  const handleRecordCashMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeShift) return;
    setSubmittingMov(true);
    setMovErr(null);
    try {
      const res = await fetch(`/api/shifts/${activeShift.id}/cash-movement`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          movement_type: movementType,
          amount: parseInt(movementAmount || '0', 10) || 0,
          reason: movementReason.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error?.message || 'Gagal mencatat mutasi kas laci.');
      }
      setMovementAmount('');
      setMovementReason('');
      onShiftChanged();
    } catch (err) {
      setMovErr(err instanceof Error ? err.message : 'Gagal mencatat kas laci');
    } finally {
      setSubmittingMov(false);
    }
  };

  const handleCloseShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeShift) return;
    setSubmittingClose(true);
    setCloseErr(null);
    try {
      const res = await fetch(`/api/shifts/${activeShift.id}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          actual_cash: Math.max(0, parseInt(actualCash || '0', 10) || 0),
          notes: closeNotes.trim() || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error?.message || 'Gagal menutup shift.');
      }
      setShowCloseModal(false);
      setActualCash('');
      setCloseNotes('');
      setZReport(json.data.z_report);
      setZVariance(json.data.variance);
      onShiftChanged();
    } catch (err) {
      setCloseErr(err instanceof Error ? err.message : 'Gagal menutup shift');
    } finally {
      setSubmittingClose(false);
    }
  };

  if (!schemaReady) {
    return (
      <div className="flex items-center gap-2 text-xs">
        <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-medium">
          Kasir Siap Transaksi
        </span>
      </div>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {loadingShift ? (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-100 text-slate-500 text-[11px] font-medium">
            <Loader2 className="w-3 h-3 animate-spin" />
            Memuat shift...
          </span>
        ) : activeShift ? (
          <>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-semibold">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <span>{activeShift.shift_label}</span>
              <span className="text-emerald-600 font-normal">· {activeShift.opened_by_name}</span>
            </span>

            <button
              type="button"
              onClick={() => {
                setMovErr(null);
                setShowCashModal(true);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 text-[11px] font-semibold transition-colors cursor-pointer"
            >
              <Wallet className="w-3.5 h-3.5 text-brand-600" />
              <span>Kas Laci</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setCloseErr(null);
                setActualCash('');
                setShowCloseModal(true);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-[11px] font-semibold transition-colors cursor-pointer"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Tutup Shift</span>
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => {
              setOpenErr(null);
              setShowOpenModal(true);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-xs font-bold shadow-xs transition-colors cursor-pointer"
          >
            <Unlock className="w-3.5 h-3.5" />
            <span>Buka Shift Kasir</span>
          </button>
        )}
      </div>

      {/* ================================================================= */}
      {/* MODAL 1: BUKA SHIFT KASIR                                         */}
      {/* ================================================================= */}
      {showOpenModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-md w-full overflow-hidden">
            <div className="p-5 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                  <Unlock className="w-4 h-4 text-brand-600" />
                  Buka Shift Kasir Baru
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Cabang <strong className="text-slate-700">{branchName}</strong> · Catat modal awal laci sebelum transaksi.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowOpenModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleOpenShift} className="p-5 space-y-4">
              {openErr && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{openErr}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Nama Shift
                </label>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {SHIFT_LABELS.map((lbl) => (
                    <button
                      key={lbl}
                      type="button"
                      onClick={() => setShiftLabel(lbl)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                        shiftLabel === lbl
                          ? 'bg-brand-600 text-white border-brand-600'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={shiftLabel}
                  onChange={(e) => setShiftLabel(e.target.value)}
                  placeholder="Contoh: Shift Pagi"
                  required
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-brand-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Modal Awal Laci (Uang Kembalian)
                </label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                    Rp
                  </span>
                  <input
                    type="number"
                    min={0}
                    step={1000}
                    value={openingCash}
                    onChange={(e) => setOpeningCash(e.target.value)}
                    required
                    className="w-full pl-10 pr-3 py-2.5 border border-slate-300 rounded-xl text-sm font-bold text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-brand-500"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {OPENING_PRESETS.map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setOpeningCash(String(amt))}
                      className="px-2 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-[11px] font-semibold text-slate-700 cursor-pointer"
                    >
                      {formatRupiah(amt)}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Catatan Serah Terima (Opsional)
                </label>
                <input
                  type="text"
                  value={openNotes}
                  onChange={(e) => setOpenNotes(e.target.value)}
                  placeholder="Mis. uang pecah Rp 5.000 & Rp 10.000 aman"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-brand-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowOpenModal(false)}
                >
                  Batal
                </Button>
                <Button type="submit" size="sm" disabled={submittingOpen}>
                  {submittingOpen ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                      Membuka...
                    </>
                  ) : (
                    'Mulai Shift Sekarang'
                  )}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL 2: KAS MASUK / KAS KELUAR LACI (PETTY CASH)                 */}
      {/* ================================================================= */}
      {showCashModal && activeShift && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full overflow-hidden max-h-[90vh] flex flex-col">
            <div className="p-5 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                  <Wallet className="w-4 h-4 text-brand-600" />
                  Kas Laci — {activeShift.shift_label}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Catat uang masuk (tambah kembalian) atau keluar (beli es/setor) agar hitungan tutup shift akurat.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCashModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto">
              <form onSubmit={handleRecordCashMovement} className="space-y-3 bg-slate-50 p-4 rounded-xl border border-slate-200">
                {movErr && (
                  <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                    {movErr}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setMovementType('CASH_OUT')}
                    className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                      movementType === 'CASH_OUT'
                        ? 'bg-rose-600 text-white border-rose-600'
                        : 'bg-white text-slate-700 border-slate-200'
                    }`}
                  >
                    <ArrowUpCircle className="w-4 h-4" />
                    Kas Keluar Laci
                  </button>
                  <button
                    type="button"
                    onClick={() => setMovementType('CASH_IN')}
                    className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                      movementType === 'CASH_IN'
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-white text-slate-700 border-slate-200'
                    }`}
                  >
                    <ArrowDownCircle className="w-4 h-4" />
                    Kas Masuk Laci
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      Nominal (Rp)
                    </label>
                    <input
                      type="number"
                      min={1}
                      step={500}
                      value={movementAmount}
                      onChange={(e) => setMovementAmount(e.target.value)}
                      placeholder="Contoh: 25000"
                      required
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      Keterangan Wajib
                    </label>
                    <input
                      type="text"
                      value={movementReason}
                      onChange={(e) => setMovementReason(e.target.value)}
                      placeholder="Mis. Beli es batu / Setor brankas"
                      required
                      minLength={3}
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs text-slate-900"
                    />
                  </div>
                </div>

                <div className="flex justify-end">
                  <Button type="submit" size="sm" disabled={submittingMov}>
                    {submittingMov ? 'Menyimpan...' : 'Catat Kas Laci'}
                  </Button>
                </div>
              </form>

              <div>
                <h4 className="text-xs font-bold text-slate-700 mb-2">
                  Riwayat Kas Laci Shift Ini ({activeShift.cash_movements?.length || 0})
                </h4>
                {activeShift.cash_movements && activeShift.cash_movements.length > 0 ? (
                  <div className="space-y-2">
                    {activeShift.cash_movements.map((m) => (
                      <div
                        key={m.id}
                        className="flex items-center justify-between p-2.5 rounded-xl border border-slate-100 bg-white text-xs"
                      >
                        <div>
                          <div className="font-semibold text-slate-800">{m.reason}</div>
                          <div className="text-[11px] text-slate-400">
                            {m.created_by_name || 'Kasir'} · {formatDateTimeId(m.created_at)}
                          </div>
                        </div>
                        <span
                          className={`font-bold tabular-nums ${
                            m.movement_type === 'CASH_IN' ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          {m.movement_type === 'CASH_IN' ? '+' : '-'}
                          {formatRupiah(m.amount)}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-slate-400 italic py-4 text-center">
                    Belum ada mutasi kas masuk/keluar pada shift ini.
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL 3: TUTUP SHIFT (BLIND CASH COUNT)                           */}
      {/* ================================================================= */}
      {showCloseModal && activeShift && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-md w-full overflow-hidden">
            <div className="p-5 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                  <Lock className="w-4 h-4 text-amber-600" />
                  Tutup Shift (Hitung Buta / Blind Count)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {activeShift.shift_label} · Dibuka {formatDateTimeId(activeShift.opened_at)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCloseModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCloseShift} className="p-5 space-y-4">
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs space-y-1">
                <div className="font-bold flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-amber-700" />
                  Mode Anti-Kecurangan Aktif (Blind Count)
                </div>
                <p className="text-[11px] leading-relaxed text-amber-800">
                  Hitung seluruh uang tunai fisik di laci saat ini (termasuk modal awal Rp{' '}
                  {Number(activeShift.opening_cash || 0).toLocaleString('id-ID')}). Angka ekspektasi sistem
                  dan selisih kas baru akan muncul di Z-Report setelah shift ditutup.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="text-[11px] text-slate-500">Kasir Pembuka</div>
                  <div className="font-bold text-slate-900 mt-0.5">{activeShift.opened_by_name}</div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="text-[11px] text-slate-500">Transaksi Shift Ini</div>
                  <div className="font-bold text-slate-900 mt-0.5">
                    {activeShift.live_summary?.total_transactions ?? 0} transaksi
                  </div>
                </div>
              </div>

              {closeErr && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                  {closeErr}
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Total Uang Tunai Fisik di Laci (Rp) *
                </label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                    Rp
                  </span>
                  <input
                    type="number"
                    min={0}
                    step={500}
                    value={actualCash}
                    onChange={(e) => setActualCash(e.target.value)}
                    placeholder="Masukkan hasil hitung uang fisik..."
                    required
                    autoFocus
                    className="w-full pl-10 pr-3 py-3 border-2 border-slate-300 rounded-xl text-base font-extrabold text-slate-900 focus:outline-hidden focus:border-brand-600"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Catatan Serah Terima ke Shift Berikutnya (Opsional)
                </label>
                <textarea
                  rows={2}
                  value={closeNotes}
                  onChange={(e) => setCloseNotes(e.target.value)}
                  placeholder="Mis. uang setor amplop ditaruh di brankas, stok susu tinggal 2 karton"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-brand-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowCloseModal(false)}
                >
                  Batal
                </Button>
                <Button type="submit" size="sm" disabled={submittingClose}>
                  {submittingClose ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                      Menutup Shift...
                    </>
                  ) : (
                    'Konfirmasi Tutup Shift'
                  )}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL 4: Z-REPORT HASIL TUTUP SHIFT                               */}
      {/* ================================================================= */}
      {zReport && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-md w-full overflow-hidden max-h-[92vh] flex flex-col">
            <div className="p-5 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                  <Clock className="w-4 h-4 text-brand-600" />
                  Laporan Tutup Shift (Z-Report)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {branchName} · {zReport.shift_label}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setZReport(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto text-xs">
              {/* Status Selisih Banner */}
              {zVariance && (
                <div
                  className={`p-3.5 rounded-xl border flex items-start gap-2.5 ${
                    zVariance.status === 'MATCH'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : zVariance.status === 'MINOR_VARIANCE'
                      ? 'bg-amber-50 border-amber-200 text-amber-900'
                      : 'bg-rose-50 border-rose-200 text-rose-900'
                  }`}
                >
                  {zVariance.status === 'MATCH' ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle
                      className={`w-5 h-5 shrink-0 mt-0.5 ${
                        zVariance.status === 'MINOR_VARIANCE' ? 'text-amber-600' : 'text-rose-600'
                      }`}
                    />
                  )}
                  <div>
                    <div className="font-extrabold text-sm">{zVariance.label}</div>
                    <div className="text-[11px] mt-0.5">
                      Selisih kas:{' '}
                      <strong className="tabular-nums">
                        {zReport.cash_difference > 0 ? '+' : ''}
                        {formatRupiah(zReport.cash_difference)}
                      </strong>
                      {zVariance.status === 'DISCREPANCY' && (
                        <span> · Tercatat otomatis sebagai Anomali di Dashboard Owner.</span>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Metadata */}
              <div className="bg-slate-50 rounded-xl p-3 border border-slate-100 space-y-1 text-[11px]">
                <div className="flex justify-between">
                  <span className="text-slate-500">Kasir Buka / Tutup</span>
                  <span className="font-semibold text-slate-800">
                    {zReport.opened_by_name} / {zReport.closed_by_name}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Waktu Shift</span>
                  <span className="font-semibold text-slate-800">
                    {formatDateTimeId(zReport.opened_at)} — {formatDateTimeId(zReport.closed_at)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Transaksi Selesai / Void</span>
                  <span className="font-semibold text-slate-800">
                    {zReport.total_transactions} selesai · {zReport.total_void_count} void (
                    {formatRupiah(zReport.total_void_amount)})
                  </span>
                </div>
              </div>

              {/* Omzet per Metode Bayar */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  Rekonsiliasi Pembayaran
                </div>
                <div className="border border-slate-200 rounded-xl divide-y divide-slate-100">
                  <div className="flex justify-between px-3 py-2">
                    <span className="text-slate-600">Penjualan Cash (Tunai)</span>
                    <span className="font-bold tabular-nums">{formatRupiah(zReport.total_cash_sales)}</span>
                  </div>
                  <div className="flex justify-between px-3 py-2">
                    <span className="text-slate-600">Penjualan QRIS</span>
                    <span className="font-bold tabular-nums">{formatRupiah(zReport.total_qris_sales)}</span>
                  </div>
                  <div className="flex justify-between px-3 py-2">
                    <span className="text-slate-600">Penjualan Transfer</span>
                    <span className="font-bold tabular-nums">{formatRupiah(zReport.total_transfer_sales)}</span>
                  </div>
                  <div className="flex justify-between px-3 py-2.5 bg-slate-50 font-extrabold text-slate-900">
                    <span>Total Omzet Shift</span>
                    <span className="tabular-nums">{formatRupiah(zReport.total_revenue)}</span>
                  </div>
                </div>
              </div>

              {/* Rekonsiliasi Laci Tunai */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  Rekonsiliasi Laci Tunai
                </div>
                <div className="border border-slate-200 rounded-xl divide-y divide-slate-100">
                  <div className="flex justify-between px-3 py-2">
                    <span className="text-slate-600">Modal Awal Laci</span>
                    <span className="font-semibold tabular-nums">{formatRupiah(zReport.opening_cash)}</span>
                  </div>
                  <div className="flex justify-between px-3 py-2">
                    <span className="text-slate-600">+ Penjualan Cash</span>
                    <span className="font-semibold tabular-nums text-emerald-700">
                      +{formatRupiah(zReport.total_cash_sales)}
                    </span>
                  </div>
                  <div className="flex justify-between px-3 py-2">
                    <span className="text-slate-600">+ Kas Masuk Laci</span>
                    <span className="font-semibold tabular-nums text-emerald-700">
                      +{formatRupiah(zReport.total_cash_in)}
                    </span>
                  </div>
                  <div className="flex justify-between px-3 py-2">
                    <span className="text-slate-600">- Kas Keluar Laci</span>
                    <span className="font-semibold tabular-nums text-rose-700">
                      -{formatRupiah(zReport.total_cash_out)}
                    </span>
                  </div>
                  <div className="flex justify-between px-3 py-2 bg-slate-50 font-bold">
                    <span className="text-slate-800">Ekspektasi Sistem</span>
                    <span className="tabular-nums">{formatRupiah(zReport.expected_cash)}</span>
                  </div>
                  <div className="flex justify-between px-3 py-2 font-bold">
                    <span className="text-slate-800">Uang Fisik Dihitung</span>
                    <span className="tabular-nums">{formatRupiah(zReport.actual_cash)}</span>
                  </div>
                  <div className="flex justify-between px-3 py-2.5 bg-slate-50 font-extrabold">
                    <span>Selisih Kas</span>
                    <span
                      className={`tabular-nums ${
                        zReport.cash_difference === 0
                          ? 'text-emerald-700'
                          : zReport.cash_difference < 0
                          ? 'text-rose-700'
                          : 'text-amber-700'
                      }`}
                    >
                      {zReport.cash_difference > 0 ? '+' : ''}
                      {formatRupiah(zReport.cash_difference)}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="p-4 border-t border-slate-100 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => window.print()}
                className="gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                Cetak Z-Report
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setZReport(null)}
                >
                  Tutup
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setZReport(null);
                    setShowOpenModal(true);
                  }}
                  className="gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Buka Shift Berikutnya
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
