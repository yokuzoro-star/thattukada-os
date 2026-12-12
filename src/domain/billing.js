// Billing / POS.
//
// A completed bill is append-only: bills + bill_items + payments (+ customer_ledger for
// credit) are written together in one transaction and never modified afterwards.
// Cancellations and refunds are separate records (refunds + negative payments + ledger
// reversals + optional stock return). Nothing financial is ever deleted.
//
// Each bill line stores a snapshot of the recipe and ingredient costs at the time of
// sale (recipe_snapshot / cost_per_unit), so later recipe or price changes never alter
// historical costs or margins.

import { uuid } from '../core/ids.js';
import { todayIST, nowIso } from '../core/time.js';
import { roundQty } from '../core/units.js';
import { AppError, PAYMENT_METHODS, requirePositiveInt, requirePaise, requireMethod, getSettings, indexBy, METHOD_LABEL } from './common.js';
import { getRecipe } from './products.js';
import { resolveCustomer } from './customers.js';
import { thisDevice } from './setup.js';
import { fmtMoney } from '../core/money.js';

/** Next bill number for this device: <device code><YYMMDD>-<seq>, e.g. A261212-007. */
export async function nextBillNo(repo, date = todayIST()) {
  const dev = await thisDevice(repo);
  const prefix = `${dev.code}${date.slice(2, 4)}${date.slice(5, 7)}${date.slice(8, 10)}-`;
  const todays = await repo.byIndex('bills', 'business_date', date);
  let max = 0;
  for (const b of todays) if (b.bill_no?.startsWith(prefix)) max = Math.max(max, Number(b.bill_no.slice(prefix.length)) || 0);
  return prefix + String(max + 1).padStart(3, '0');
}

/** Price the cart. cart: [{ product_id, qty }] */
export async function priceCart(repo, cart) {
  const products = indexBy(await repo.all('products'));
  const lines = [];
  for (const c of cart) {
    const p = products.get(c.product_id);
    if (!p) throw new AppError('not_found', 'Product not found');
    if (!p.active) throw new AppError('invalid', `${p.name} is not active`);
    if (p.price == null) throw new AppError('no_price', `Set a selling price for ${p.name} first (Products screen)`);
    const qty = requirePositiveInt(c.qty, `Quantity of ${p.name}`);
    lines.push({ product: p, qty, unit_price: p.price, line_total: p.price * qty });
  }
  return { lines, subtotal: lines.reduce((s, l) => s + l.line_total, 0) };
}

/** Build stock snapshot for each line and list ingredient shortages. */
async function snapshotLines(repo, lines) {
  const ings = indexBy(await repo.all('ingredients'));
  const need = new Map();
  const out = [];
  for (const l of lines) {
    const p = l.product;
    let snap = null, costPerUnit = 0, complete = false, recipeId = null;
    if (p.stock_mode === 'recipe' && p.recipe_id) {
      const r = await getRecipe(repo, p.recipe_id);
      recipeId = r?.id || null;
      snap = (r?.items || []).map((it) => ({ ingredient_id: it.ingredient_id, name: ings.get(it.ingredient_id)?.name || '?', qty: it.qty, unit: it.unit, unit_cost: repo.stock.avgCost(it.ingredient_id) }));
      costPerUnit = snap.reduce((s, x) => s + x.qty * x.unit_cost, 0);
      complete = snap.length > 0 && snap.every((x) => x.unit_cost > 0);
      for (const x of snap) need.set(x.ingredient_id, (need.get(x.ingredient_id) || 0) + x.qty * l.qty);
    } else if (p.stock_mode === 'finished') {
      costPerUnit = repo.stock.avgCost(p.id);
      complete = costPerUnit > 0;
      need.set(p.id, (need.get(p.id) || 0) + l.qty);
    }
    out.push({ ...l, stock_mode: p.stock_mode === 'recipe' && snap ? 'recipe' : p.stock_mode === 'finished' ? 'finished' : 'none', recipe_id: recipeId, recipe_snapshot: snap, cost_per_unit: costPerUnit, cost_total: Math.round(costPerUnit * l.qty), cost_complete: complete });
  }
  const shortages = [];
  for (const [id, required] of need) {
    const available = repo.stock.qty(id);
    if (available + 1e-9 < required) {
      const ing = ings.get(id);
      const prod = lines.find((l) => l.product.id === id)?.product;
      shortages.push({ item_id: id, name: ing?.name || prod?.name || '?', unit: ing?.unit || 'piece', available: roundQty(available), required: roundQty(required) });
    }
  }
  return { lines: out, shortages };
}

/** Validate payments against a total. Returns cleaned payment rows. */
export function normalizePayments(payments, total) {
  const rows = [];
  for (const p of payments || []) {
    requireMethod(p.method, PAYMENT_METHODS);
    const amt = Number(p.amount);
    if (!Number.isInteger(amt) || amt < 0) throw new AppError('invalid', 'Payment amount is not valid');
    if (amt > 0) {
      const ex = rows.find((r) => r.method === p.method);
      if (ex) ex.amount += amt; else rows.push({ method: p.method, amount: amt });
    }
  }
  const paid = rows.reduce((s, r) => s + r.amount, 0);
  if (paid !== total) throw new AppError('payment_mismatch', `Payments (${fmtMoney(paid)}) must equal the bill total (${fmtMoney(total)})`);
  return rows;
}

/**
 * Complete an itemised bill.
 * input: { cart:[{product_id, qty}], discount (paise), payments:[{method, amount}],
 *          customer?:{id}|{name, phone}, note?, override_stock?, discount_authorized?, business_date? }
 */
export async function createBill(repo, input) {
  if (!input.cart?.length) throw new AppError('empty', 'Add at least one item');
  const settings = await getSettings(repo);
  const { lines, subtotal } = await priceCart(repo, input.cart);
  const discount = Number(input.discount || 0);
  if (!Number.isInteger(discount) || discount < 0 || discount > subtotal) throw new AppError('invalid', 'Discount is not valid');
  if (discount > 0 && settings.discount_requires_pin && !input.discount_authorized) throw new AppError('needs_auth', 'Discount needs owner approval');
  const total = subtotal - discount;
  const payments = normalizePayments(input.payments, total);

  const { lines: snapLines, shortages } = await snapshotLines(repo, lines);
  if (shortages.length && settings.warn_negative_stock && !input.override_stock) {
    throw new AppError('negative_stock', 'Not enough stock for this bill', shortages);
  }
  return writeBill(repo, { kind: 'items', subtotal, discount, total, payments, lines: snapLines, shortages, input });
}

/** Quick-total sale: an un-itemised amount. Does NOT deduct ingredients (products unknown). */
export async function createQuickSale(repo, input) {
  const amount = requirePaise(input.amount, 'Amount');
  const payments = normalizePayments(input.payments || [{ method: input.method || 'cash', amount }], amount);
  return writeBill(repo, { kind: 'quick', subtotal: amount, discount: 0, total: amount, payments, lines: [], shortages: [], input });
}

async function writeBill(repo, { kind, subtotal, discount, total, payments, lines, shortages, input }) {
  const date = input.business_date || todayIST();
  const u = repo.uow();
  const credit = payments.find((p) => p.method === 'credit');
  let customer = null;
  if (input.customer && (input.customer.id || input.customer.name)) customer = await resolveCustomer(repo, u, input.customer);
  if (credit && !customer) throw new AppError('needs_customer', 'Credit (udhar) needs a customer name');

  const billNo = await nextBillNo(repo, date);
  const bill = u.insert('bills', {
    id: uuid(), bill_no: billNo, kind, business_date: date, subtotal, discount, total,
    customer_id: customer?.id || null, customer_name: customer?.name || String(input.customer?.name || ''),
    customer_phone: customer?.phone || String(input.customer?.phone || ''),
    note: String(input.note || ''), operator: repo.user || '',
    payment_summary: payments.map((p) => p.method).join('+'),
    stock_override: shortages.length > 0, completed_at: nowIso(),
  });
  for (const [i, l] of lines.entries()) {
    u.insert('bill_items', {
      bill_id: bill.id, line_no: i + 1, business_date: date, product_id: l.product.id, name: l.product.name, category: l.product.category || '',
      unit_price: l.unit_price, qty: l.qty, line_total: l.line_total,
      stock_mode: l.stock_mode, recipe_id: l.recipe_id, recipe_snapshot: l.recipe_snapshot,
      cost_per_unit: l.cost_per_unit, cost_total: l.cost_total, cost_complete: l.cost_complete,
    });
  }
  for (const p of payments) u.insert('payments', { business_date: date, bill_id: bill.id, kind: 'sale', method: p.method, amount: p.amount, customer_id: customer?.id || null });
  if (credit) u.insert('customer_ledger', { customer_id: customer.id, business_date: date, type: 'credit_sale', amount: credit.amount, method: 'credit', bill_id: bill.id, note: `Bill ${billNo}` });

  const what = kind === 'quick' ? 'Quick total' : lines.map((l) => `${l.qty}×${l.product.name}`).join(', ');
  u.audit('bill_created', 'bills', bill.id, `${billNo} ${fmtMoney(total)} [${payments.map((p) => `${METHOD_LABEL[p.method]} ${fmtMoney(p.amount)}`).join(', ')}] ${what}${discount ? ` discount ${fmtMoney(discount)}` : ''}`);
  if (shortages.length) u.audit('stock_override', 'bills', bill.id, `Sold with insufficient stock: ${shortages.map((s) => `${s.name} (need ${s.required} ${s.unit}, had ${s.available})`).join('; ')}`);
  await u.commit();
  return bill;
}

/** Bill with its lines, payments and refunds, plus derived status. */
export async function billDetail(repo, billId) {
  const bill = await repo.get('bills', billId);
  if (!bill) throw new AppError('not_found', 'Bill not found');
  const [items, payments, refunds] = await Promise.all([
    repo.byIndex('bill_items', 'bill_id', billId),
    repo.byIndex('payments', 'bill_id', billId),
    repo.byIndex('refunds', 'bill_id', billId),
  ]);
  items.sort((a, b) => (a.line_no ?? 0) - (b.line_no ?? 0));
  const refunded = refunds.reduce((s, r) => s + r.amount, 0);
  const cancelled = refunds.some((r) => r.type === 'cancel');
  const netByMethod = {};
  for (const p of payments) netByMethod[p.method] = (netByMethod[p.method] || 0) + p.amount;
  return { bill, items, payments, refunds, refunded, cancelled, refundable: bill.total - refunded, netByMethod, status: cancelled ? 'cancelled' : refunded > 0 ? 'part-refunded' : 'completed' };
}

/**
 * Cancel a whole bill: refund everything still outstanding by the original methods,
 * reverse any credit on the customer's account, and optionally return the ingredients
 * to stock (use when the food was never made).
 */
export async function cancelBill(repo, billId, { reason, restock = false, authorized = false } = {}) {
  const settings = await getSettings(repo);
  if (settings.refund_requires_pin && !authorized) throw new AppError('needs_auth', 'Cancelling a bill needs owner approval');
  if (!String(reason || '').trim()) throw new AppError('invalid', 'Give a reason for cancelling');
  const d = await billDetail(repo, billId);
  if (d.cancelled) throw new AppError('invalid', 'Bill is already cancelled');
  const date = todayIST();
  const u = repo.uow();
  const refund = u.insert('refunds', { bill_id: billId, business_date: date, type: 'cancel', amount: d.refundable, method: 'original', reason: String(reason).trim(), restock: !!restock, bill_no: d.bill.bill_no });
  // Reverse what is still refundable, method by method (credit first, so the customer's
  // udhar is cleared before any cash is handed back). Capped so an earlier refund made by
  // a different method can never make the total reversed exceed the bill.
  let remaining = d.refundable;
  const order = ['credit', 'cash', 'upi', 'other'];
  for (const method of order) {
    const net = d.netByMethod[method] || 0;
    const amt = Math.min(net, remaining);
    if (amt <= 0) continue;
    remaining -= amt;
    u.insert('payments', { business_date: date, bill_id: billId, kind: 'refund', method, amount: -amt, ref_id: refund.id, customer_id: d.bill.customer_id });
    if (method === 'credit') u.insert('customer_ledger', { customer_id: d.bill.customer_id, business_date: date, type: 'reversal', amount: -amt, method: 'credit', bill_id: billId, note: `Bill ${d.bill.bill_no} cancelled` });
  }
  if (restock) {
    for (const it of d.items) {
      if (it.stock_mode === 'recipe') for (const l of it.recipe_snapshot || []) {
        const qty = roundQty(l.qty * it.qty);
        u.insert('inventory_movements', { business_date: date, item_kind: 'ingredient', item_id: l.ingredient_id, type: 'cancel_return', qty, unit_cost: l.unit_cost, value: Math.round(qty * l.unit_cost), reason: `Bill ${d.bill.bill_no} cancelled`, ref_id: refund.id });
      }
      if (it.stock_mode === 'finished') u.insert('inventory_movements', { business_date: date, item_kind: 'product', item_id: it.product_id, type: 'cancel_return', qty: it.qty, unit_cost: it.cost_per_unit, value: it.cost_total, reason: `Bill ${d.bill.bill_no} cancelled`, ref_id: refund.id });
    }
  }
  u.audit('bill_cancelled', 'refunds', refund.id, `${d.bill.bill_no} cancelled (${fmtMoney(d.refundable)}), restock: ${restock ? 'yes' : 'no'} — ${reason}`);
  await u.commit();
  return refund;
}

/** Partial refund of a bill (amount ≤ what is still refundable). */
export async function refundBill(repo, billId, { amount, method, reason, authorized = false } = {}) {
  const settings = await getSettings(repo);
  if (settings.refund_requires_pin && !authorized) throw new AppError('needs_auth', 'Refunds need owner approval');
  requirePaise(amount, 'Refund amount');
  requireMethod(method);
  if (!String(reason || '').trim()) throw new AppError('invalid', 'Give a reason for the refund');
  const d = await billDetail(repo, billId);
  if (d.cancelled) throw new AppError('invalid', 'Bill is already cancelled');
  if (amount > d.refundable) throw new AppError('invalid', `At most ${fmtMoney(d.refundable)} can be refunded`);
  if (method === 'credit' && amount > (d.netByMethod.credit || 0)) throw new AppError('invalid', 'Credit refund cannot exceed the credit part of the bill');
  const date = todayIST();
  const u = repo.uow();
  const refund = u.insert('refunds', { bill_id: billId, business_date: date, type: 'refund', amount, method, reason: String(reason).trim(), restock: false, bill_no: d.bill.bill_no });
  u.insert('payments', { business_date: date, bill_id: billId, kind: 'refund', method, amount: -amount, ref_id: refund.id, customer_id: d.bill.customer_id });
  if (method === 'credit') u.insert('customer_ledger', { customer_id: d.bill.customer_id, business_date: date, type: 'reversal', amount: -amount, method: 'credit', bill_id: billId, note: `Refund on bill ${d.bill.bill_no}` });
  u.audit('bill_refunded', 'refunds', refund.id, `${d.bill.bill_no} refund ${fmtMoney(amount)} by ${method} — ${reason}`);
  await u.commit();
  return refund;
}

/** Plain-text receipt (for share / WhatsApp / printing on a thermal printer app). */
export function receiptText(detail, settings) {
  const { bill, items, payments } = detail;
  const w = 32;
  const line = (l, r) => { const s = String(r); return (String(l).slice(0, w - s.length - 1)).padEnd(w - s.length) + s; };
  const out = [settings.shop_name, '-'.repeat(w), `Bill: ${bill.bill_no}`, `Date: ${fmtReceiptDate(bill.completed_at || bill.created_at)}`];
  if (bill.customer_name) out.push(`Customer: ${bill.customer_name}`);
  out.push('-'.repeat(w));
  if (bill.kind === 'quick') out.push(line('Sale (quick total)', fmtMoney(bill.total)));
  for (const it of items) out.push(line(`${it.qty} x ${it.name}`, fmtMoney(it.line_total)));
  out.push('-'.repeat(w), line('Subtotal', fmtMoney(bill.subtotal)));
  if (bill.discount) out.push(line('Discount', '-' + fmtMoney(bill.discount)));
  out.push(line('TOTAL', fmtMoney(bill.total)));
  for (const p of payments.filter((p) => p.kind === 'sale')) out.push(line(`  ${METHOD_LABEL[p.method]}`, fmtMoney(p.amount)));
  if (detail.status !== 'completed') out.push(`** ${detail.status.toUpperCase()} **`);
  out.push('-'.repeat(w), settings.receipt_footer || '');
  return out.join('\n');
}

function fmtReceiptDate(iso) {
  // Lazy import avoided: tiny local formatter in IST.
  const d = new Date(new Date(iso).getTime() + 330 * 60000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}-${p(d.getUTCMonth() + 1)}-${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}
