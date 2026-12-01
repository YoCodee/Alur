/**
 * Dual-Mode WhatsApp Dispatcher & Message Formatter for Alur.
 *
 * Supports:
 * 1. Background API Dispatch (Fonnte / compatible Indonesian WA Gateway via WA_GATEWAY_TOKEN)
 * 2. Instant Click-to-Chat Fallback (`https://wa.me/628...?text=...`) when no gateway token is set
 * 3. Structured Bahasa Indonesia templates for:
 *    - Vendor Purchase Order (PO) grouped per branch & supplier
 *    - Daily Owner "3 Pertanyaan Pagi" Morning Briefing
 */

import { formatRupiah } from '@/lib/format';

export interface PoWaItem {
  name: string;
  order_qty: number;
  order_unit: string;
}

export interface FormatPoWaInput {
  vendorName: string;
  contactPerson?: string | null;
  orgName: string;
  branchName: string;
  branchLocation?: string | null;
  poNumber: string;
  items: PoWaItem[];
  notes?: string | null;
}

export interface MorningWaInput {
  ownerName: string;
  orgName: string;
  dateLabel: string;
  revenueYesterday: number;
  netProfitYesterday: number;
  netMarginPct: number;
  topBranchName?: string | null;
  anomalyCount: number;
  topAnomalyTitle?: string | null;
  criticalStockCount: number;
  criticalItemNames: string[];
  transferRecCount: number;
  pendingVendorDraftCount: number;
  appUrl?: string;
}

export interface WaDispatchResult {
  delivery_mode: 'GATEWAY_API' | 'CLICK_TO_CHAT';
  sent_via_api: boolean;
  normalized_phone: string;
  wa_deep_link: string;
  gateway_note?: string | null;
}

/**
 * Normalizes Indonesian phone numbers ("0812-3456-789", "+62 812 3456 789", "8123456789")
 * to canonical international digits without '+' ("628123456789").
 */
export function normalizeWhatsAppNumber(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return null;

  let normalized = digits;
  if (normalized.startsWith('0')) {
    normalized = '62' + normalized.slice(1);
  } else if (normalized.startsWith('8')) {
    normalized = '62' + normalized;
  }

  if (normalized.length < 10 || normalized.length > 16) {
    return null;
  }
  return normalized;
}

/**
 * Builds an official `wa.me` prefilled Click-to-Chat URL.
 */
export function buildWhatsAppDeepLink(phone: string, message: string): string {
  const cleanPhone = normalizeWhatsAppNumber(phone) || phone.replace(/\D/g, '');
  return `https://wa.me/${cleanPhone}?text=${encodeURIComponent(message)}`;
}

/**
 * Formats a clean, polite Bahasa Indonesia Purchase Order message for a Vendor.
 */
export function formatPurchaseOrderWaMessage(input: FormatPoWaInput): string {
  const greetingTarget = input.contactPerson?.trim()
    ? `${input.contactPerson.trim()} (${input.vendorName})`
    : input.vendorName;

  const lines: string[] = [
    `Halo *${greetingTarget}*,`,
    `Kami dari *${input.orgName} — Cabang ${input.branchName}* ingin memesan stok berikut:`,
    '',
  ];

  input.items.forEach((item, idx) => {
    const qtyStr = (Math.round(item.order_qty * 100) / 100).toLocaleString('id-ID');
    lines.push(`${idx + 1}. *${item.name}* — ${qtyStr} ${item.order_unit}`);
  });

  lines.push('');
  if (input.branchLocation?.trim()) {
    lines.push(`📍 *Alamat Kirim:* ${input.branchLocation.trim()}`);
  }
  lines.push(`🧾 *No. PO:* ${input.poNumber}`);

  if (input.notes?.trim()) {
    lines.push(`📝 *Catatan:* ${input.notes.trim()}`);
  }

  lines.push('');
  lines.push('Mohon konfirmasi ketersediaan & pengiriman. Terima kasih!');

  return lines.join('\n');
}

/**
 * Formats the daily "3 Kartu Keputusan Pagi" WhatsApp summary for the business Owner.
 */
export function formatMorningBriefingWaMessage(input: MorningWaInput): string {
  const profitStatus = input.netProfitYesterday >= 0 ? 'UNTUNG' : 'RUGI';
  const baseUrl = (input.appUrl || '').replace(/\/$/, '');

  const lines: string[] = [
    `☀️ *Selamat Pagi ${input.ownerName}! Ringkasan Harian Alur*`,
    `🏢 *${input.orgName}* • Evaluasi Kemarin (${input.dateLabel})`,
    '',
    `1️⃣ *KEMARIN UNTUNG ATAU RUGI?*`,
    `• Status: *${profitStatus}*`,
    `• Omzet: *${formatRupiah(input.revenueYesterday)}*`,
    `• Laba Bersih: *${formatRupiah(input.netProfitYesterday)}* (Margin ${input.netMarginPct}%)`,
  ];

  if (input.topBranchName) {
    lines.push(`• Cabang Terbaik: ${input.topBranchName}`);
  }

  lines.push('');
  lines.push(`2️⃣ *APA YANG PERLU DIPERHATIKAN?*`);
  if (input.anomalyCount === 0 && input.criticalStockCount === 0) {
    lines.push('• Operasional aman: tidak ada anomali biaya maupun stok kritis.');
  } else {
    if (input.anomalyCount > 0) {
      lines.push(
        `• ⚠️ ${input.anomalyCount} Anomali Pengeluaran${
          input.topAnomalyTitle ? ` (${input.topAnomalyTitle})` : ''
        }`
      );
    }
    if (input.criticalStockCount > 0) {
      const sample = input.criticalItemNames.slice(0, 3).join(', ');
      lines.push(
        `• 🚨 ${input.criticalStockCount} Stok/Bahan Kritis${sample ? `: ${sample}` : ''}`
      );
    }
  }

  lines.push('');
  lines.push(`3️⃣ *APA YANG HARUS DILAKUKAN HARI INI?*`);
  if (input.pendingVendorDraftCount === 0 && input.transferRecCount === 0) {
    lines.push('• Belum ada tindakan mendesak hari ini.');
  } else {
    if (input.pendingVendorDraftCount > 0) {
      lines.push(
        `• 📦 *${input.pendingVendorDraftCount} Draf Pesanan Vendor* siap di-approve & dikirim ke WA supplier`
      );
    }
    if (input.transferRecCount > 0) {
      lines.push(`• 🔄 ${input.transferRecCount} Rekomendasi Mutasi Stok antarcabang`);
    }
  }

  if (baseUrl) {
    lines.push('');
    lines.push(
      `👉 *Buka Dashboard & Approve Pesanan Vendor:*\n${baseUrl}/inventory`
    );
  }

  return lines.join('\n');
}

/**
 * Sends a WhatsApp message via Gateway API if `WA_GATEWAY_TOKEN` is present,
 * otherwise cleanly falls back to `CLICK_TO_CHAT` (`wa.me` deep link).
 */
export async function dispatchWhatsAppMessage(params: {
  phone: string;
  message: string;
}): Promise<WaDispatchResult> {
  const normalized = normalizeWhatsAppNumber(params.phone);
  if (!normalized) {
    throw new Error('Nomor WhatsApp tujuan tidak valid.');
  }

  const deepLink = buildWhatsAppDeepLink(normalized, params.message);
  const token = process.env.WA_GATEWAY_TOKEN?.trim();
  const gatewayUrl =
    process.env.WA_GATEWAY_URL?.trim() || 'https://api.fonnte.com/send';

  if (!token) {
    return {
      delivery_mode: 'CLICK_TO_CHAT',
      sent_via_api: false,
      normalized_phone: normalized,
      wa_deep_link: deepLink,
      gateway_note:
        'Token WA Gateway belum diatur — gunakan tautan buka WhatsApp langsung.',
    };
  }

  try {
    const res = await fetch(gatewayUrl, {
      method: 'POST',
      headers: {
        Authorization: token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        target: normalized,
        message: params.message,
        countryCode: '62',
      }),
    });

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const ok = res.ok && json.status !== false;

    if (ok) {
      return {
        delivery_mode: 'GATEWAY_API',
        sent_via_api: true,
        normalized_phone: normalized,
        wa_deep_link: deepLink,
        gateway_note: 'Terkirim otomatis melalui WhatsApp Gateway API.',
      };
    }

    return {
      delivery_mode: 'CLICK_TO_CHAT',
      sent_via_api: false,
      normalized_phone: normalized,
      wa_deep_link: deepLink,
      gateway_note: `Gateway merespons gagal (${String(
        json.reason || res.status
      )}) — dialihkan ke link WhatsApp langsung.`,
    };
  } catch (err) {
    return {
      delivery_mode: 'CLICK_TO_CHAT',
      sent_via_api: false,
      normalized_phone: normalized,
      wa_deep_link: deepLink,
      gateway_note:
        err instanceof Error
          ? `Gagal menghubungi WA Gateway (${err.message}) — gunakan link WhatsApp langsung.`
          : 'Gagal menghubungi WA Gateway.',
    };
  }
}
