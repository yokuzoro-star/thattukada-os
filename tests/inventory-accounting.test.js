import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { newDevice, standardShop, at, P, I, cash } from './helpers.js';
import { createBill, createQuickSale, refundBill, cancelBill } from '../src/domain/billing.js';
import { createPurchase, paySupplier, purchaseDetail, supplierSummary } from '../src/domain/purchases.js';
import { recordMovement, recordStockCount, saveIngredient, lowStock } from '../src/domain/inventory.js';
import { addExpense, reverseExpense } from '../src/domain/expenses.js';
import { recordRepayment } from '../src/domain/customers.js';
import { saveProduct } from '../src/domain/products.js';
import { profitAndLoss, loadPeriod, dailySeries, monthlySeries, productSales, salesSummary, dashboard } from '../src/domain/reports.js';
import { openDay, closeDay, daySummary, addCashMovement, suggestedOpening } from '../src/domain/cash.js';
import { periodRange } from '../src/core/time.js';

let repo;
beforeEach(async () => { at('2026-12-12', '08:00'); repo = await newDevice(); await standardShop(repo); });

test('9. stock purchase adds stock at weighted average cost and is not an expense', async () => {
  assert.equal(repo.stock.qty(I('milk')), 10);
  assert.equal(repo.stock.avgCost(I('milk')), 5500);
  await createPurchase(repo, { supplier_name: 'Milma Agency', invoice_no: 'INV-9', payment_status: 'unpaid', items: [{ item_kind: 'ingredient', item_id: I('milk'), qty: 5000, unit: 'ml', total: 30000 }] });
  assert.equal(repo.stock.qty(I('milk')), 15);
  assert.equal(Math.round(repo.stock.avgCost(I('milk')) * 100) / 100, 5666.67);
  assert.equal((await repo.all('expenses')).length, 0, 'purchases must not create expenses');
  const sup = (await supplierSummary(repo)).find((s) => s.supplier.name === 'Milma Agency');
  assert.equal(sup.purchased, 134000);
  assert.equal(sup.outstanding, 30000);
  const unpaid = (await repo.all('purchases')).find((p) => p.invoice_no === 'INV-9');
  await paySupplier(repo, { purchase_id: unpaid.id, amount: 10000, method: 'cash' });
  assert.equal((await purchaseDetail(repo, unpaid.id)).outstanding, 20000);
  await assert.rejects(paySupplier(repo, { purchase_id: unpaid.id, amount: 25000 }), /outstanding/);
});

test('10. wastage reduces stock at average cost; negative stock needs override', async () => {
  await recordMovement(repo, { item_kind: 'ingredient', item_id: I('milk'), type: 'wastage', qty: 500, unit: 'ml', reason: 'Spoiled' });
  assert.equal(repo.stock.qty(I('milk')), 9.5);
  const mov = (await repo.all('inventory_movements')).find((m) => m.type === 'wastage');
  assert.equal(mov.value, -2750);
  await assert.rejects(recordMovement(repo, { item_kind: 'ingredient', item_id: I('milk'), type: 'wastage', qty: 20, reason: 'x' }), (e) => e.code === 'negative_stock');
  await recordMovement(repo, { item_kind: 'ingredient', item_id: I('milk'), type: 'wastage', qty: 20, reason: 'x', override: true });
  assert.ok((await repo.all('audit_logs')).some((l) => l.action === 'stock_override'));
});

test('stock count records adjustments; low stock alerts use minimum stock', async () => {
  const milk = await repo.get('ingredients', I('milk'));
  await saveIngredient(repo, { ...milk, min_stock: 9.5 });
  assert.equal((await lowStock(repo)).length, 0);
  const n = await recordStockCount(repo, [{ item_kind: 'ingredient', item_id: I('milk'), counted: 9 }]);
  assert.equal(n, 1);
  assert.equal(repo.stock.qty(I('milk')), 9);
  assert.deepEqual((await lowStock(repo)).map((r) => r.name), ['Milk']);
});

test('finished-product stock is reduced by sales and never double counted with recipes', async () => {
  const p = await saveProduct(repo, { name: 'Biscuit packet', price: 1000, stock_mode: 'finished', category: 'Snacks' });
  await createPurchase(repo, { supplier_name: 'Wholesale', items: [{ item_kind: 'product', item_id: p.id, qty: 20, unit: 'piece', total: 14000 }], payment_status: 'paid', payment_method: 'cash' });
  assert.equal(repo.stock.qty(p.id), 20);
  const bill = await createBill(repo, { cart: [{ product_id: p.id, qty: 3 }], payments: cash(3000) });
  assert.equal(repo.stock.qty(p.id), 17);
  const item = (await repo.byIndex('bill_items', 'bill_id', bill.id))[0];
  assert.equal(item.cost_total, 2100);
  await recordMovement(repo, { item_kind: 'product', item_id: p.id, type: 'wastage', qty: 1, reason: 'Damaged' });
  assert.equal(repo.stock.qty(p.id), 16);
  const { saveRecipe } = await import('../src/domain/products.js');
  await assert.rejects(saveRecipe(repo, p.id, [{ ingredient_id: I('sugar'), qty: 1, unit: 'g' }]), /double-counting/);
});

test('11. expenses: tracking, purchase category blocked, reversal instead of delete', async () => {
  const e = await addExpense(repo, { category: 'Gas', description: 'Cylinder', amount: 95000, method: 'cash' });
  await assert.rejects(addExpense(repo, { category: 'Ingredients', amount: 100 }), /Purchases/);
  await assert.rejects(addExpense(repo, { category: 'Gas', amount: 0 }), /above 0/);
  await reverseExpense(repo, e.id, 'Entered twice');
  await assert.rejects(reverseExpense(repo, e.id, 'again'), /Already reversed/);
  const all = await repo.all('expenses');
  assert.equal(all.length, 2);
  assert.equal(all.reduce((s, x) => s + x.amount, 0), 0);
});

/** The scenario used for the report tests. Every number below is worked out by hand. */
async function scenario() {
  at('2026-01-15', '09:00');
  await createBill(repo, { cart: [{ product_id: P('vada'), qty: 2 }], payments: cash(2000), business_date: '2026-01-15' });
  at('2026-12-12', '09:00');
  await createBill(repo, { cart: [{ product_id: P('chai'), qty: 10 }], payments: cash(12000) }); // cost 7950
  await createQuickSale(repo, { amount: 10000, method: 'upi' });
  await recordMovement(repo, { item_kind: 'ingredient', item_id: I('milk'), type: 'wastage', qty: 0.5, reason: 'Spoiled' }); // 2750
  await addExpense(repo, { category: 'Gas', description: 'Cylinder', amount: 50000, method: 'cash' });
  const credit = await createBill(repo, { cart: [{ product_id: P('dosa'), qty: 1 }], payments: [{ method: 'credit', amount: 3000 }], customer: { name: 'Suresh' } });
  at('2026-12-13', '09:00');
  await createBill(repo, { cart: [{ product_id: P('chai'), qty: 5 }], payments: [{ method: 'upi', amount: 6000 }] }); // cost 3975
  await recordRepayment(repo, { customer_id: credit.customer_id, amount: 1000, method: 'cash' });
  await addExpense(repo, { category: 'Rent', description: 'December rent', amount: 100000, method: 'upi' });
}

test('13. daily report + 16. profit calculation (known results)', async () => {
  await scenario();
  const pnl = await profitAndLoss(repo, { from: '2026-12-12', to: '2026-12-12' });
  assert.equal(pnl.sales.gross, 25000);
  assert.equal(pnl.sales.quick_sales, 10000);
  assert.equal(pnl.sales.net, 25000);
  assert.deepEqual(pnl.sales.by_method, { cash: 12000, upi: 10000, credit: 3000, other: 0 });
  assert.equal(pnl.cost.sales_cogs, 7950);
  assert.equal(pnl.cost.wastage, 2750);
  assert.equal(pnl.cost.total, 10700);
  assert.equal(pnl.gross_profit, 14300);
  assert.equal(pnl.expenses.total, 50000);
  assert.equal(pnl.operating_profit, -35700);
  assert.equal(pnl.inventory.opening, 0);
  assert.equal(pnl.inventory.purchases, 104000);
  assert.equal(pnl.inventory.closing, 104000 - 7950 - 2750);
  assert.equal(pnl.cash_flow.credit_given, 3000);
  assert.equal(pnl.is_estimate, true); // quick sale + dosa without recipe
  assert.equal(pnl.warnings.length, 2);
  assert.equal(pnl.sales.bill_count, 3);
  assert.equal(pnl.sales.avg_order, Math.round(25000 / 3));
});

test('14. monthly report: repayments are collections, not revenue', async () => {
  await scenario();
  at('2026-12-13', '20:00');
  const range = periodRange('month');
  assert.deepEqual(range, { from: '2026-12-01', to: '2026-12-13' });
  const pnl = await profitAndLoss(repo, range);
  assert.equal(pnl.sales.net, 31000);
  assert.equal(pnl.cost.total, 10700 + 3975);
  assert.equal(pnl.gross_profit, 31000 - 14675);
  assert.equal(pnl.expenses.total, 150000);
  assert.equal(pnl.operating_profit, 16325 - 150000);
  assert.equal(pnl.cash_flow.collected, 12000 + 10000 + 6000 + 1000);
  assert.equal(pnl.cash_flow.credit_repaid, 1000);
  assert.equal(pnl.cash_flow.credit_outstanding_end, 2000);
  const d = await loadPeriod(repo, range);
  const days = dailySeries(d);
  assert.equal(days.length, 13);
  assert.equal(days.find((x) => x.key === '2026-12-12').net, 25000);
  assert.equal(days.find((x) => x.key === '2026-12-13').operating_profit, 6000 - 3975 - 100000);
  const prods = productSales(d);
  assert.equal(prods[0].name, 'Chai');
  assert.equal(prods[0].qty, 15);
  assert.equal(prods[0].cost, 11925);
});

test('15. yearly report: month-by-month', async () => {
  await scenario();
  at('2026-12-13', '20:00');
  const range = periodRange('year');
  const d = await loadPeriod(repo, range);
  const months = monthlySeries(d);
  assert.equal(months.length, 12);
  assert.equal(months[0].key, '2026-01');
  assert.equal(months[0].net, 2000);
  assert.equal(months[11].net, 31000);
  assert.equal(months.reduce((s, m) => s + m.net, 0), salesSummary(d).net);
  const pnl = await profitAndLoss(repo, range, d);
  assert.equal(pnl.sales.net, 33000);
});

test('refunds reduce net sales on the day they happen', async () => {
  const b = await createBill(repo, { cart: [{ product_id: P('dosa'), qty: 2 }], payments: cash(6000) });
  at('2026-12-13', '09:00');
  await refundBill(repo, b.id, { amount: 1500, method: 'cash', reason: 'Late', authorized: true });
  const day1 = await profitAndLoss(repo, { from: '2026-12-12', to: '2026-12-12' });
  const day2 = await profitAndLoss(repo, { from: '2026-12-13', to: '2026-12-13' });
  assert.equal(day1.sales.net, 6000);
  assert.equal(day2.sales.net, -1500);
});

test('a cancelled bill drops out of sales on its own day and on the day it is cancelled', async () => {
  const keep = await createBill(repo, { cart: [{ product_id: P('dosa'), qty: 1 }], payments: cash(3000) });
  const old = await createBill(repo, { cart: [{ product_id: P('chai'), qty: 2 }], payments: cash(2400) });
  at('2026-12-13', '09:00');
  const today = await createBill(repo, { cart: [{ product_id: P('chai'), qty: 1 }], payments: [{ method: 'upi', amount: 1200 }] });
  await cancelBill(repo, old.id, { reason: 'test bill', authorized: true });
  await cancelBill(repo, today.id, { reason: 'test bill', authorized: true });
  await refundBill(repo, keep.id, { amount: 500, method: 'cash', reason: 'Late', authorized: true });
  const day1 = await profitAndLoss(repo, { from: '2026-12-12', to: '2026-12-12' });
  const day2 = await profitAndLoss(repo, { from: '2026-12-13', to: '2026-12-13' });
  assert.equal(day1.sales.gross, 3000);
  assert.equal(day1.sales.net, 3000);
  assert.equal(day1.sales.bill_count, 1);
  assert.equal(day1.sales.cancelled_count, 1);
  assert.equal(day1.sales.by_method.cash, 3000);
  assert.equal(day2.sales.gross, 0);
  assert.equal(day2.sales.refunds, 500, 'only the partial refund on a live bill counts');
  assert.equal(day2.sales.net, -500);
  assert.equal(day2.sales.bill_count, 0);
  assert.equal(day2.sales.cancelled_count, 1);
  assert.equal(day2.sales.cancelled_value, 1200);
  assert.equal(day2.sales.by_method.upi, 0);
  assert.equal(day2.sales.refunds_by_method.cash, 500);
  const d = await loadPeriod(repo, { from: '2026-12-12', to: '2026-12-13' });
  const days = dailySeries(d);
  assert.deepEqual(days.map((x) => x.net), [3000, -500]);
  assert.equal(salesSummary(d).net, 2500);
  // Records are kept: the cancelled bills are still stored and listed.
  assert.equal((await repo.all('bills')).length, 3);
});

test('cash closing: expected vs counted cash, UPI and credit kept separate', async () => {
  await openDay(repo, { opening_cash: 50000 });
  const b = await createBill(repo, { cart: [{ product_id: P('chai'), qty: 10 }], payments: cash(12000) });
  await createBill(repo, { cart: [{ product_id: P('dosa'), qty: 1 }], payments: [{ method: 'upi', amount: 3000 }] });
  await createBill(repo, { cart: [{ product_id: P('vada'), qty: 1 }], payments: [{ method: 'credit', amount: 1000 }], customer: { name: 'Mani' } });
  await addExpense(repo, { category: 'Gas', amount: 50000, method: 'cash' });
  await addCashMovement(repo, { type: 'out', amount: 2000, reason: 'Bank deposit' });
  await refundBill(repo, b.id, { amount: 200, method: 'cash', reason: 'Spilled', authorized: true });
  const s = await daySummary(repo);
  assert.equal(s.cash.expected, 50000 + 12000 - 50000 - 2000 - 200);
  assert.equal(s.upi.sales, 3000);
  assert.equal(s.credit.given, 1000);
  const closed = await closeDay(repo, { actual_cash: 9500, note: 'short' });
  assert.equal(closed.expected_cash, 9800);
  assert.equal(closed.difference, -300);
  at('2026-12-13', '07:00');
  assert.equal(await suggestedOpening(repo), 9500);
});

test('dashboard figures come only from stored transactions', async () => {
  let dash = await dashboard(repo, periodRange('today'));
  assert.equal(dash.sales.gross, 0);
  assert.equal(dash.recent.length, 0);
  await createBill(repo, { cart: [{ product_id: P('chai'), qty: 2 }], payments: cash(2400) });
  dash = await dashboard(repo, periodRange('today'));
  assert.equal(dash.sales.gross, 2400);
  assert.equal(dash.best[0].name, 'Chai');
  assert.equal(dash.pnl.gross_profit, 2400 - 1590);
});
