import { describe, expect, it } from 'vitest';
import {
  buildWhatsAppDeepLink,
  dispatchWhatsAppMessage,
  formatMorningBriefingWaMessage,
  formatPurchaseOrderWaMessage,
  normalizeWhatsAppNumber,
} from '@/lib/whatsapp/wa-dispatcher';

describe('WhatsApp Dispatcher & Formatters', () => {
  it('normalizes Indonesian phone formats into canonical 628xxx digits', () => {
    expect(normalizeWhatsAppNumber('0812-3456-7890')).toBe('6281234567890');
    expect(normalizeWhatsAppNumber('+62 812 3456 7890')).toBe('6281234567890');
    expect(normalizeWhatsAppNumber('81234567890')).toBe('6281234567890');
    expect(normalizeWhatsAppNumber('12345')).toBeNull();
  });

  it('builds a properly encoded wa.me deep link', () => {
    const link = buildWhatsAppDeepLink('081234567890', 'Halo Pak Hendra');
    expect(link).toBe('https://wa.me/6281234567890?text=Halo%20Pak%20Hendra');
  });

  it('formats consolidated Purchase Order message with branch address & PO ref', () => {
    const msg = formatPurchaseOrderWaMessage({
      vendorName: 'Grosir Makmur',
      contactPerson: 'Pak Hendra',
      orgName: 'Kopi Senja',
      branchName: 'Malioboro',
      branchLocation: 'Jl. Malioboro No. 10',
      poNumber: 'PO-MLB-261130-101',
      items: [
        { name: 'Susu UHT', order_qty: 8, order_unit: 'Liter' },
        { name: 'Roti Burger', order_qty: 5, order_unit: 'Pak' },
      ],
      notes: 'Kirim sebelum jam 10 pagi',
    });

    expect(msg).toContain('Pak Hendra (Grosir Makmur)');
    expect(msg).toContain('Kopi Senja — Cabang Malioboro');
    expect(msg).toContain('1. *Susu UHT* — 8 Liter');
    expect(msg).toContain('2. *Roti Burger* — 5 Pak');
    expect(msg).toContain('PO-MLB-261130-101');
    expect(msg).toContain('Jl. Malioboro No. 10');
  });

  it('formats 3-card Morning Briefing WA message for the Owner', () => {
    const msg = formatMorningBriefingWaMessage({
      ownerName: 'Budi',
      orgName: 'Kopi Senja',
      dateLabel: '29 Nov 2026',
      revenueYesterday: 8454000,
      netProfitYesterday: 3408000,
      netMarginPct: 40.3,
      topBranchName: 'Malioboro',
      anomalyCount: 1,
      topAnomalyTitle: 'Perlengkapan Rp 850.000',
      criticalStockCount: 2,
      criticalItemNames: ['Biji Kopi (Bantul)', 'Susu UHT (Malioboro)'],
      transferRecCount: 1,
      pendingVendorDraftCount: 2,
      appUrl: 'https://alur.app',
    });

    expect(msg).toContain('1️⃣ *KEMARIN UNTUNG ATAU RUGI?*');
    expect(msg).toContain('2️⃣ *APA YANG PERLU DIPERHATIKAN?*');
    expect(msg).toContain('3️⃣ *APA YANG HARUS DILAKUKAN HARI INI?*');
    expect(msg).toContain('2 Draf Pesanan Vendor');
    expect(msg).toContain('https://alur.app/inventory');
  });

  it('falls back cleanly to CLICK_TO_CHAT when WA_GATEWAY_TOKEN is not set', async () => {
    const prev = process.env.WA_GATEWAY_TOKEN;
    delete process.env.WA_GATEWAY_TOKEN;
    try {
      const res = await dispatchWhatsAppMessage({
        phone: '081234567890',
        message: 'Tes PO',
      });
      expect(res.delivery_mode).toBe('CLICK_TO_CHAT');
      expect(res.sent_via_api).toBe(false);
      expect(res.wa_deep_link).toContain('https://wa.me/6281234567890?text=');
    } finally {
      if (prev !== undefined) process.env.WA_GATEWAY_TOKEN = prev;
    }
  });
});
