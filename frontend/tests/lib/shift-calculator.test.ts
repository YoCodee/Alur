import { describe, it, expect } from 'vitest';
import {
  calculateShiftSummary,
  evaluateShiftCashVariance,
} from '@/lib/pos/shift-calculator';
import {
  openShiftSchema,
  shiftCashMovementSchema,
  closeShiftSchema,
} from '@/lib/validators/shifts';

describe('calculateShiftSummary (Z-Report)', () => {
  it('aggregates cash, qris, transfer, void, and petty cash into expected_cash', () => {
    const summary = calculateShiftSummary(
      300_000,
      [
        { status: 'COMPLETED', payment_method: 'CASH', total_revenue: 120_000 },
        { status: 'COMPLETED', payment_method: 'CASH', total_revenue: 80_000 },
        { status: 'COMPLETED', payment_method: 'QRIS', total_revenue: 150_000 },
        { status: 'COMPLETED', payment_method: 'QRIS_SIM', total_revenue: 50_000 },
        { status: 'COMPLETED', payment_method: 'TRANSFER', total_revenue: 90_000 },
        { status: 'VOID', payment_method: 'CASH', total_revenue: 40_000 },
      ],
      [
        { movement_type: 'CASH_IN', amount: 50_000 },
        { movement_type: 'CASH_OUT', amount: 25_000 },
      ]
    );

    expect(summary.opening_cash).toBe(300_000);
    expect(summary.total_cash_sales).toBe(200_000);
    expect(summary.total_qris_sales).toBe(200_000);
    expect(summary.total_transfer_sales).toBe(90_000);
    expect(summary.total_revenue).toBe(490_000);
    expect(summary.total_transactions).toBe(5);
    expect(summary.total_void_count).toBe(1);
    expect(summary.total_void_amount).toBe(40_000);
    expect(summary.total_cash_in).toBe(50_000);
    expect(summary.total_cash_out).toBe(25_000);
    // 300k + 200k + 50k - 25k = 525k
    expect(summary.expected_cash).toBe(525_000);
  });
});

describe('evaluateShiftCashVariance (Blind Count)', () => {
  it('returns MATCH when actual equals expected', () => {
    const res = evaluateShiftCashVariance(500_000, 500_000);
    expect(res.status).toBe('MATCH');
    expect(res.cash_difference).toBe(0);
    expect(res.severity).toBe('NONE');
  });

  it('returns MINOR_VARIANCE when difference is within Rp 10.000 and 2%', () => {
    const res = evaluateShiftCashVariance(500_000, 495_000);
    expect(res.status).toBe('MINOR_VARIANCE');
    expect(res.cash_difference).toBe(-5_000);
    expect(res.severity).toBe('LOW');
  });

  it('flags CRITICAL DISCREPANCY when shortage exceeds Rp 100.000', () => {
    const res = evaluateShiftCashVariance(1_000_000, 850_000);
    expect(res.status).toBe('DISCREPANCY');
    expect(res.cash_difference).toBe(-150_000);
    expect(res.severity).toBe('CRITICAL');
  });
});

describe('shift validators', () => {
  it('validates openShiftSchema, shiftCashMovementSchema, and closeShiftSchema', () => {
    const okOpen = openShiftSchema.safeParse({
      branch_id: '11111111-1111-4111-8111-111111111111',
      opening_cash: 300000,
      shift_label: 'Shift Pagi',
    });
    expect(okOpen.success).toBe(true);

    const badMov = shiftCashMovementSchema.safeParse({
      movement_type: 'CASH_OUT',
      amount: 20000,
      reason: 'ab', // too short
    });
    expect(badMov.success).toBe(false);

    const okClose = closeShiftSchema.safeParse({
      actual_cash: 525000,
      notes: 'Serah terima shift sore aman',
    });
    expect(okClose.success).toBe(true);
  });
});
