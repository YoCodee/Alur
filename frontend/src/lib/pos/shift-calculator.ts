/**
 * Pure Z-Report & Blind Cash Count calculation helpers for POS Shifts (v4).
 */

export interface ShiftTransactionRow {
  status: string;
  payment_method: string;
  total_revenue: number;
}

export interface ShiftCashMovementRow {
  movement_type: 'CASH_IN' | 'CASH_OUT' | string;
  amount: number;
}

export interface ShiftLiveSummary {
  opening_cash: number;
  total_cash_sales: number;
  total_qris_sales: number;
  total_transfer_sales: number;
  total_revenue: number;
  total_void_amount: number;
  total_transactions: number;
  total_void_count: number;
  total_cash_in: number;
  total_cash_out: number;
  expected_cash: number;
}

export interface CashVarianceEvaluation {
  expected_cash: number;
  actual_cash: number;
  cash_difference: number; // actual - expected (negative = shortage, positive = surplus)
  status: 'MATCH' | 'MINOR_VARIANCE' | 'DISCREPANCY';
  severity: 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  label: string;
}

export function calculateShiftSummary(
  openingCash: number,
  transactions: ShiftTransactionRow[],
  cashMovements: ShiftCashMovementRow[]
): ShiftLiveSummary {
  const safeOpening = Math.max(0, Math.round(openingCash || 0));
  let totalCashSales = 0;
  let totalQrisSales = 0;
  let totalTransferSales = 0;
  let totalVoidAmount = 0;
  let totalTransactions = 0;
  let totalVoidCount = 0;

  for (const tx of transactions) {
    const rev = Math.max(0, Math.round(Number(tx.total_revenue) || 0));
    if (tx.status === 'VOID') {
      totalVoidCount += 1;
      totalVoidAmount += rev;
      continue;
    }
    if (tx.status !== 'COMPLETED') continue;

    totalTransactions += 1;
    if (tx.payment_method === 'CASH') {
      totalCashSales += rev;
    } else if (tx.payment_method === 'TRANSFER') {
      totalTransferSales += rev;
    } else {
      // QRIS or legacy QRIS_SIM
      totalQrisSales += rev;
    }
  }

  let totalCashIn = 0;
  let totalCashOut = 0;
  for (const mov of cashMovements) {
    const amt = Math.max(0, Math.round(Number(mov.amount) || 0));
    if (mov.movement_type === 'CASH_IN') {
      totalCashIn += amt;
    } else if (mov.movement_type === 'CASH_OUT') {
      totalCashOut += amt;
    }
  }

  const expectedCash = safeOpening + totalCashSales + totalCashIn - totalCashOut;
  const totalRevenue = totalCashSales + totalQrisSales + totalTransferSales;

  return {
    opening_cash: safeOpening,
    total_cash_sales: totalCashSales,
    total_qris_sales: totalQrisSales,
    total_transfer_sales: totalTransferSales,
    total_revenue: totalRevenue,
    total_void_amount: totalVoidAmount,
    total_transactions: totalTransactions,
    total_void_count: totalVoidCount,
    total_cash_in: totalCashIn,
    total_cash_out: totalCashOut,
    expected_cash: expectedCash,
  };
}

/**
 * Evaluates difference between physical drawer cash and system expected cash.
 * Aligned with anomaly-detector tolerances (> Rp 10.000 or > 2%).
 */
export function evaluateShiftCashVariance(
  expectedCash: number,
  actualCash: number
): CashVarianceEvaluation {
  const expected = Math.round(expectedCash || 0);
  const actual = Math.max(0, Math.round(actualCash || 0));
  const diff = actual - expected;
  const absDiff = Math.abs(diff);

  if (absDiff === 0) {
    return {
      expected_cash: expected,
      actual_cash: actual,
      cash_difference: 0,
      status: 'MATCH',
      severity: 'NONE',
      label: 'Kas Sesuai (Klop)',
    };
  }

  const pct = expected > 0 ? absDiff / expected : 1;
  const isDiscrepancy = absDiff > 10_000 || pct > 0.02;

  if (!isDiscrepancy) {
    return {
      expected_cash: expected,
      actual_cash: actual,
      cash_difference: diff,
      status: 'MINOR_VARIANCE',
      severity: 'LOW',
      label: diff < 0 ? 'Kurang Tipis (Dalam Toleransi)' : 'Lebih Tipis (Dalam Toleransi)',
    };
  }

  let severity: CashVarianceEvaluation['severity'] = 'MEDIUM';
  if (absDiff >= 100_000 || pct >= 0.1) {
    severity = 'CRITICAL';
  } else if (absDiff >= 50_000 || pct >= 0.05) {
    severity = 'HIGH';
  }

  return {
    expected_cash: expected,
    actual_cash: actual,
    cash_difference: diff,
    status: 'DISCREPANCY',
    severity,
    label: diff < 0 ? 'Selisih Kurang (Anomali)' : 'Selisih Lebih (Anomali)',
  };
}
