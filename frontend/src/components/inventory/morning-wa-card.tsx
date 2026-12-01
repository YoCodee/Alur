'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  BellRing,
  CheckCircle2,
  ExternalLink,
  Loader2,
  MessageCircle,
  Send,
} from 'lucide-react';

interface MorningWaSettings {
  owner_whatsapp: string | null;
  wa_morning_enabled: boolean;
  last_wa_briefing_date: string | null;
  gateway_configured: boolean;
  schedule_label: string;
  preview_message: string;
}

export function MorningWaCard() {
  const [settings, setSettings] = useState<MorningWaSettings | null>(null);
  const [phone, setPhone] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [fallbackLink, setFallbackLink] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/notifications/wa-settings');
      const json = await res.json();
      if (res.ok && json.data) {
        const d: MorningWaSettings = json.data;
        setSettings(d);
        setPhone(d.owner_whatsapp || '');
        setEnabled(Boolean(d.wa_morning_enabled));
      }
    } catch {
      // Ignore silent load error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setStatusMsg(null);
    setFallbackLink(null);
    try {
      const res = await fetch('/api/notifications/wa-settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          owner_whatsapp: phone.trim() || null,
          wa_morning_enabled: enabled,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message || 'Gagal menyimpan pengaturan.');
      setStatusMsg(json.data.message);
      void loadSettings();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Gagal menyimpan pengaturan.');
    } finally {
      setSaving(false);
    }
  }

  async function handleTestSend() {
    if (!phone.trim()) {
      setStatusMsg('Isi nomor WhatsApp Owner terlebih dahulu untuk mengirim tes.');
      return;
    }
    setTesting(true);
    setStatusMsg(null);
    setFallbackLink(null);
    try {
      const res = await fetch('/api/notifications/wa-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: phone.trim() }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message || 'Gagal mengirim tes WA.');

      const dispatch = json.data.wa_dispatch;
      if (dispatch.sent_via_api) {
        setStatusMsg('Pesan 3 Kartu Pagi berhasil dikirim otomatis ke WhatsApp Anda!');
      } else {
        setStatusMsg(
          'Mode Tanpa Token API: klik tombol "Buka di WhatsApp" di bawah untuk mengirim ringkasan pagi.'
        );
        setFallbackLink(dispatch.wa_deep_link);
        window.open(dispatch.wa_deep_link, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Gagal mengirim tes WA.');
    } finally {
      setTesting(false);
    }
  }

  if (loading) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-6 text-center">
        <Loader2 className="w-5 h-5 animate-spin text-sage-600 mx-auto" />
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-card space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 border border-emerald-200 flex items-center justify-center shrink-0">
            <BellRing className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-bold text-slate-900">
                Kiriman WhatsApp &quot;3 Kartu Pagi&quot; ke Owner
              </h3>
              <Badge variant={settings?.gateway_configured ? 'success' : 'brand'}>
                {settings?.gateway_configured
                  ? 'API Gateway Aktif (Otomatis 07:00 WIB)'
                  : 'Mode Gratis Click-to-Chat'}
              </Badge>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Terima rekap Laba/Rugi kemarin, Anomali Biaya, dan jumlah Draf PO Vendor setiap pukul
              07.00 WIB langsung ke WhatsApp pribadi Anda.
            </p>
          </div>
        </div>
      </div>

      {statusMsg && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center justify-between gap-2 flex-wrap">
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            {statusMsg}
          </span>
          {fallbackLink && (
            <a
              href={fallbackLink}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-bold text-emerald-700 underline"
            >
              Buka di WhatsApp <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
              Nomor WhatsApp Owner
            </label>
            <input
              type="text"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="Contoh: 081234567890"
              className="w-full h-10 px-3 border border-slate-300 rounded-xl text-xs font-mono font-bold text-slate-900"
            />
          </div>

          <label className="flex items-center gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50/60 cursor-pointer">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="w-4 h-4 accent-brand-500 rounded"
            />
            <div className="text-xs">
              <div className="font-bold text-slate-800">
                Aktifkan Pengiriman Otomatis Tiap Pagi (07.00 WIB)
              </div>
              <div className="text-[11px] text-slate-500">
                Membutuhkan <code>WA_GATEWAY_TOKEN</code> &amp; <code>CRON_SECRET</code> di server produksi.
              </div>
            </div>
          </label>

          <div className="flex items-center gap-2 flex-wrap">
            <Button variant="primary" size="sm" type="submit" disabled={saving}>
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />}
              Simpan Pengaturan
            </Button>
            <Button
              variant="secondary"
              size="sm"
              type="button"
              disabled={testing}
              onClick={handleTestSend}
              className="text-emerald-700 border-emerald-200 hover:bg-emerald-50"
            >
              {testing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
              ) : (
                <Send className="w-3.5 h-3.5 mr-1.5 text-emerald-600" />
              )}
              Kirim Tes WA Sekarang
            </Button>
          </div>
        </form>

        {/* Live WhatsApp Bubble Preview */}
        <div className="space-y-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
            <MessageCircle className="w-3.5 h-3.5 text-emerald-600" />
            Pratinjau Pesan WA Pagi Ini (Data Nyata):
          </span>
          <pre className="p-3.5 rounded-xl bg-emerald-50/50 border border-emerald-200/80 text-[11px] leading-relaxed font-sans whitespace-pre-wrap text-slate-800 max-h-60 overflow-y-auto">
            {settings?.preview_message || 'Memuat pratinjau pesan...'}
          </pre>
        </div>
      </div>
    </div>
  );
}
