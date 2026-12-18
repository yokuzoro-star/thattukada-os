// Reports and management accounting. Everything is computed from stored records.
//
// Management P&L (accrual, perpetual inventory):
//   Gross sales (bills, itemised + quick total)
//   − Discounts − Refunds (cancelled bills are left out entirely) = Net sales
//   − Cost of goods sold:
//       ingredient/stock consumption of sales (recipe snapshots, net of cancelled-bill returns)
//       + wastage + stock-count differences + manual use      = Gross profit
//   − Operating expenses (gas, rent, wages…)                 = Operating profit
//
// Purchases are NOT in the P&L: they move money into inventory. Credit repayments are
// NOT revenue: they are collections of earlier credit sales.

import { addDays, eachDay, monthEnd } from '../core/time.js';
import { sum } from '../core/money.js';
import { groupBy } from './common.js';

const PERIOD_STORES = ['bills', 'bill_items', 'payments', 'refunds', 'expenses', 'inventory_movements', 'purchases', 'supplier_payments', 'customer_ledger', 'cash_movements'];

export async function loadPeriod(repo, range) {
  const entries = await Promise.all(PERIOD_STORES.map((s) => repo.byDate(s, range)));
  const d = Object.fromEntries(PERIOD_STORES.map((s, i) => [s, entries[i]]));
  // Cancellations can happen on a later day than the bill: load all cancels (small set).
  const allRefunds = await repo.all('refunds');
  d.cancelledBillIds = new Set(allRefunds.filter((r) => r.type === 'cancel').map((r) => r.bill_id));
  d.range = range;
  return d;
}

// A cancelled bill is void: it drops out of sales on its own day, and its cancellation
// (and any earlier part-refund on it) is not counted again on the day it was cancelled.
// The records are kept; cash actually handed back is still on the Cash closing screen.
const isVoid = (d, x) => d.cancelledBillIds.has(x.bill_id ?? x.id);

export function salesSummary(d) {
  const bills = d.bills.filter((b) => !isVoid(d, b));
  const cancelledBills = d.bills.filter((b) => isVoid(d, b));
  const gross = sum(bills, (b) => b.subtotal);
  const discounts = sum(bills, (b) => b.discount);
  const refunds = sum(d.refunds.filter((r) => !isVoid(d, r)), (r) => r.amount);
  const activeBills = bills;
  const net = gross - discounts - refunds;
  const livePays = d.payments.filter((p) => !p.bill_id || !isVoid(d, p));
  const salePays = livePays.filter((p) => p.kind === 'sale');
  const byMethod = (m, list = salePays) => sum(list.filter((p) => p.method === m), (p) => p.amount);
  const refundPays = livePays.filter((p) => p.kind === 'refund');
  const repayments = d.payments.filter((p) => p.kind === 'repayment');
  return {
    gross, discounts, refunds, net,
    item_sales: sum(bills.filter((b) => b.kind === 'items'), (b) => b.subtotal),
    quick_sales: sum(bills.filter((b) => b.kind === 'quick'), (b) => b.subtotal),
    bill_count: bills.length,
    quick_count: bills.filter((b) => b.kind === 'quick').length,
    active_bill_count: activeBills.length,
    cancelled_count: cancelledBills.length,
    cancelled_value: sum(cancelledBills, (b) => b.total),
    avg_order: activeBills.length ? Math.round(net / activeBills.length) : 0,
    by_method: { cash: byMethod('cash'), upi: byMethod('upi'), credit: byMethod('credit'), other: byMethod('other') },
    refunds_by_method: { cash: -byMethod('cash', refundPays), upi: -byMethod('upi', refundPays), credit: -byMethod('credit', refundPays), other: -byMethod('other', refundPays) },
    repayments: { cash: byMethod('cash', repayments), upi: byMethod('upi', repayments), other: byMethod('other', repayments) },
  };
}

const movValue = (movs, type) => sum(movs.filter((m) => m.type === type), (m) => m.value);

export function costSummary(d) {
  const saleConsumption = sum(d.bill_items, (i) => i.cost_total);
  const cancelReturns = movValue(d.inventory_movements, 'cancel_return');
  const wastage = -movValue(d.inventory_movements, 'wastage');
  const adjustments = -movValue(d.inventory_movements, 'adjustment'); // positive = stock lost
  const manualUse = -movValue(d.inventory_movements, 'consumption');
  const salesCogs = saleConsumption - cancelReturns;
  return { sale_consumption: saleConsumption, cancel_returns: cancelReturns, sales_cogs: salesCogs, wastage, adjustments, manual_use: manualUse, total: salesCogs + wastage + adjustments + manualUse };
}

export function estimateWarnings(d) {
  const w = [];
  const live = (x) => !d.cancelledBillIds?.has(x.bill_id ?? x.id);
  const quick = d.bills.filter((b) => b.kind === 'quick' && live(b));
  if (quick.length) w.push(`${quick.length} quick-total sale(s) have no ingredient cost. Their cost only shows up after a physical stock count (Inventory → Stock count).`);
  const noRecipe = d.bill_items.filter((i) => i.stock_mode === 'none' && live(i));
  if (noRecipe.length) {
    const names = [...new Set(noRecipe.map((i) => i.name))];
    w.push(`${names.join(', ')} sold without a recipe — cost counted as ₹0.`);
  }
  const missingCost = d.bill_items.filter((i) => i.stock_mode !== 'none' && !i.cost_complete && live(i));
  if (missingCost.length) w.push(`${missingCost.length} sold line(s) used ingredients with no purchase cost recorded — cost is understated.`);
  const overrides = d.bills.filter((b) => b.stock_override).length + d.inventory_movements.filter((m) => m.override).length;
  if (overrides) w.push(`${overrides} sale(s)/movement(s) went below zero stock (authorised override) — stock and cost figures may be off until purchases are entered.`);
  return w;
}

export function expenseSummary(d) {
  const byCat = new Map();
  for (const e of d.expenses) byCat.set(e.category, (byCat.get(e.category) || 0) + e.amount);
  return { total: sum(d.expenses, (e) => e.amount), by_category: [...byCat.entries()].map(([category, amount]) => ({ category, amount })).sort((a, b) => b.amount - a.amount) };
}

/** Inventory value at end of a business date (sum of ledger values up to and including it). */
export async function inventoryValueAt(repo, date) {
  const [movs, items] = await Promise.all([
    repo.byIndex('inventory_movements', 'business_date', undefined, date),
    repo.byIndex('bill_items', 'business_date', undefined, date),
  ]);
  return Math.round(sum(movs, (m) => m.value) - sum(items, (i) => i.cost_total));
}

export async function profitAndLoss(repo, range, preloaded) {
  const d = preloaded || (await loadPeriod(repo, range));
  const sales = salesSummary(d);
  const cost = costSummary(d);
  const exp = expenseSummary(d);
  const grossProfit = sales.net - cost.total;
  const operatingProfit = grossProfit - exp.total;
  const [openingInv, closingInv] = await Promise.all([inventoryValueAt(repo, addDays(range.from, -1)), inventoryValueAt(repo, range.to)]);
  const purchases = sum(d.purchases, (p) => p.total);
  const openingEntries = movValue(d.inventory_movements, 'opening');
  const returnsToSupplier = -movValue(d.inventory_movements, 'return');
  const allLedger = await repo.byIndex('customer_ledger', 'business_date', undefined, range.to);
  const creditOutstanding = sum(allLedger, (e) => e.amount);
  const collected = sales.by_method.cash + sales.by_method.upi + sales.by_method.other
    - sales.refunds_by_method.cash - sales.refunds_by_method.upi - sales.refunds_by_method.other
    + sales.repayments.cash + sales.repayments.upi + sales.repayments.other;
  return {
    range, sales, cost, expenses: exp,
    gross_profit: grossProfit,
    gross_margin_pct: sales.net ? (grossProfit / sales.net) * 100 : 0,
    operating_profit: operatingProfit,
    operating_margin_pct: sales.net ? (operatingProfit / sales.net) * 100 : 0,
    inventory: {
      opening: openingInv, purchases, opening_entries: openingEntries,
      sales_consumption: cost.sale_consumption, cancel_returns: cost.cancel_returns,
      wastage: cost.wastage, adjustments: cost.adjustments, manual_use: cost.manual_use, returns_to_supplier: returnsToSupplier,
      closing: closingInv,
    },
    cash_flow: {
      collected,
      credit_given: sum(d.customer_ledger.filter((e) => e.type === 'credit_sale'), (e) => e.amount),
      credit_repaid: -sum(d.customer_ledger.filter((e) => e.type === 'repayment'), (e) => e.amount),
      credit_outstanding_end: creditOutstanding,
      supplier_payments: sum(d.supplier_payments, (p) => p.amount),
      purchases,
    },
    warnings: estimateWarnings(d),
    is_estimate: estimateWarnings(d).length > 0,
  };
}

/** Per-product sales (cancelled bills excluded). */
export function productSales(d) {
  const items = d.bill_items.filter((i) => !d.cancelledBillIds.has(i.bill_id));
  const g = groupBy(items, (i) => i.product_id);
  return [...g.entries()].map(([product_id, rows]) => {
    const revenue = sum(rows, (r) => r.line_total), cost = sum(rows, (r) => r.cost_total);
    return {
      product_id, name: rows[rows.length - 1].name, qty: sum(rows, (r) => r.qty), revenue, cost,
      contribution: revenue - cost, margin_pct: revenue ? ((revenue - cost) / revenue) * 100 : 0,
      cost_complete: rows.every((r) => r.cost_complete),
    };
  }).sort((a, b) => b.revenue - a.revenue);
}

/**
 * Time series. bucket(dateStr) -> key. Returns rows with net sales, cogs, expenses, profit.
 * Refunds are counted on the day they happen.
 */
export function series(d, keys, bucket) {
  const rows = new Map(keys.map((k) => [k, { key: k, gross: 0, discounts: 0, refunds: 0, net: 0, cogs: 0, expenses: 0, bills: 0, gross_profit: 0, operating_profit: 0 }]));
  const at = (date) => rows.get(bucket(date));
  for (const b of d.bills) { if (isVoid(d, b)) continue; const r = at(b.business_date); if (r) { r.gross += b.subtotal; r.discounts += b.discount; r.bills++; } }
  for (const x of d.refunds) { if (isVoid(d, x)) continue; const r = at(x.business_date); if (r) r.refunds += x.amount; }
  for (const i of d.bill_items) { const r = at(i.business_date); if (r) r.cogs += i.cost_total; }
  for (const m of d.inventory_movements) {
    const r = at(m.business_date); if (!r) continue;
    if (m.type === 'cancel_return') r.cogs -= m.value;
    if (['wastage', 'adjustment', 'consumption'].includes(m.type)) r.cogs -= m.value;
  }
  for (const e of d.expenses) { const r = at(e.business_date); if (r) r.expenses += e.amount; }
  for (const r of rows.values()) {
    r.net = r.gross - r.discounts - r.refunds;
    r.gross_profit = r.net - r.cogs;
    r.operating_profit = r.gross_profit - r.expenses;
  }
  return [...rows.values()];
}

export const dailySeries = (d) => series(d, eachDay(d.range), (x) => x);
export function monthlySeries(d) {
  const keys = [];
  for (let ym = d.range.from.slice(0, 7); ym <= d.range.to.slice(0, 7); ym = addDays(monthEnd(ym), 1).slice(0, 7)) keys.push(ym);
  return series(d, keys, (x) => x.slice(0, 7));
}

/** Everything the owner dashboard shows, from stored records only. */
export async function dashboard(repo, range) {
  const d = await loadPeriod(repo, range);
  const pnl = await profitAndLoss(repo, range, d);
  const products = productSales(d);
  const recent = [...d.bills].sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, 8)
    .map((b) => ({ ...b, cancelled: d.cancelledBillIds.has(b.id) }));
  return { range, pnl, sales: pnl.sales, products, best: products.slice(0, 5), recent, expenses: pnl.expenses, daily: dailySeries(d), data: d };
}
