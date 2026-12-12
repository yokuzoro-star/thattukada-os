// Purchases and suppliers.
// A purchase is INVENTORY ACQUISITION, not an expense: it increases stock quantity and
// stock value. The cost reaches the P&L only when the stock is consumed (sold, wasted,
// adjusted). This is how double-counting of purchases + consumption is prevented.
// Cash paid to suppliers is tracked separately (supplier_payments) for cash closing.

import { uuid } from '../core/ids.js';
import { todayIST } from '../core/time.js';
import { convert, normalizeUnit, roundQty } from '../core/units.js';
import { AppError, requireText, requireMethod, requireDate, byName } from './common.js';
import { getStockItem } from './inventory.js';
import { fmtMoney } from '../core/money.js';

export async function listSuppliers(repo) { return (await repo.all('suppliers')).sort(byName); }

export async function saveSupplier(repo, data) {
  const name = requireText(data.name, 'Supplier name');
  if (data.id) {
    const old = await repo.get('suppliers', data.id);
    return repo.update('suppliers', { ...old, name, phone: data.phone ?? old.phone, notes: data.notes ?? old.notes }, { action: 'supplier_updated', summary: name });
  }
  const all = await repo.all('suppliers');
  const ex = all.find((s) => s.name.trim().toLowerCase() === name.toLowerCase());
  if (ex) return ex;
  return repo.insert('suppliers', { id: uuid(), name, phone: data.phone || '', notes: data.notes || '', active: true }, { action: 'supplier_created', summary: name });
}

/**
 * input: { supplier_id? | supplier_name?, invoice_no?, business_date, notes?,
 *          items: [{ item_kind:'ingredient'|'product', item_id, qty, unit, unit_cost? | total? }],
 *          payment_status: 'paid'|'unpaid'|'partial', amount_paid?, payment_method }
 * unit_cost is paise per entered unit; total is paise for the line. One of them is required.
 */
export async function createPurchase(repo, input) {
  if (!input.items?.length) throw new AppError('invalid', 'Add at least one item');
  const date = requireDate(input.business_date || todayIST());
  const u = repo.uow();
  let supplier = null;
  if (input.supplier_id) supplier = await repo.get('suppliers', input.supplier_id);
  else if (String(input.supplier_name || '').trim()) {
    const name = input.supplier_name.trim();
    supplier = (await repo.all('suppliers')).find((s) => s.name.trim().toLowerCase() === name.toLowerCase())
      || u.insert('suppliers', { id: uuid(), name, phone: '', notes: '', active: true });
  }
  const lines = [];
  for (const it of input.items) {
    const item = await getStockItem(repo, it.item_kind || 'ingredient', it.item_id);
    if (!item) throw new AppError('not_found', 'Item not found');
    const qty = Number(it.qty);
    if (!(qty > 0)) throw new AppError('invalid', `Quantity for ${item.name} must be above 0`);
    const unit = normalizeUnit(it.unit || item.unit);
    let baseQty;
    try { baseQty = roundQty(convert(qty, unit, item.unit)); } catch { throw new AppError('invalid', `${item.name} is stocked in ${item.unit}; cannot buy in ${unit}`); }
    let total;
    if (it.total !== undefined && it.total !== null && it.total !== '') total = Math.round(Number(it.total));
    else total = Math.round(Number(it.unit_cost) * qty);
    if (!Number.isInteger(total) || total < 0) throw new AppError('invalid', `Cost for ${item.name} is not valid`);
    lines.push({ item, qty, unit, baseQty, total, unit_cost: qty ? total / qty : 0 });
  }
  const total = lines.reduce((s, l) => s + l.total, 0);
  const status = input.payment_status || 'paid';
  if (!['paid', 'unpaid', 'partial'].includes(status)) throw new AppError('invalid', 'Bad payment status');
  let paid = status === 'paid' ? total : status === 'unpaid' ? 0 : Math.round(Number(input.amount_paid));
  if (!Number.isInteger(paid) || paid < 0 || paid > total) throw new AppError('invalid', 'Amount paid is not valid');
  const method = paid > 0 ? requireMethod(input.payment_method || 'cash', ['cash', 'upi', 'other']) : null;

  const purchase = u.insert('purchases', {
    supplier_id: supplier?.id || null, supplier_name: supplier?.name || '', invoice_no: String(input.invoice_no || ''),
    business_date: date, total, amount_paid: paid, payment_status: paid === total ? 'paid' : paid === 0 ? 'unpaid' : 'partial',
    payment_method: method, notes: String(input.notes || ''),
  });
  for (const l of lines) {
    u.insert('purchase_items', { purchase_id: purchase.id, business_date: date, item_kind: l.item.kind, item_id: l.item.id, name: l.item.name, qty: l.qty, unit: l.unit, unit_cost: l.unit_cost, total: l.total, base_qty: l.baseQty, base_unit: l.item.unit });
    u.insert('inventory_movements', { business_date: date, item_kind: l.item.kind, item_id: l.item.id, type: 'purchase', qty: l.baseQty, unit_cost: l.baseQty ? l.total / l.baseQty : 0, value: l.total, reason: `Purchase${supplier ? ' from ' + supplier.name : ''}`, ref_id: purchase.id });
  }
  if (paid > 0) u.insert('supplier_payments', { purchase_id: purchase.id, supplier_id: supplier?.id || null, business_date: date, amount: paid, method });
  u.audit('purchase_created', 'purchases', purchase.id, `${supplier?.name || 'No supplier'} ${fmtMoney(total)} (${lines.length} item(s)), paid ${fmtMoney(paid)}`);
  await u.commit();
  return purchase;
}

export async function purchaseDetail(repo, id) {
  const p = await repo.get('purchases', id);
  if (!p) throw new AppError('not_found', 'Purchase not found');
  const items = await repo.byIndex('purchase_items', 'purchase_id', id);
  const pays = await repo.byIndex('supplier_payments', 'purchase_id', id);
  const paid = pays.reduce((s, x) => s + x.amount, 0);
  return { purchase: p, items, payments: pays, paid, outstanding: p.total - paid };
}

/** Pay (part of) an unpaid purchase later. */
export async function paySupplier(repo, { purchase_id, amount, method = 'cash', business_date }) {
  const d = await purchaseDetail(repo, purchase_id);
  const amt = Number(amount);
  if (!Number.isInteger(amt) || amt <= 0) throw new AppError('invalid', 'Enter a valid amount');
  if (amt > d.outstanding) throw new AppError('invalid', `Only ${fmtMoney(d.outstanding)} is outstanding`);
  requireMethod(method, ['cash', 'upi', 'other']);
  return repo.insert('supplier_payments', { purchase_id, supplier_id: d.purchase.supplier_id, business_date: business_date || todayIST(), amount: amt, method },
    { action: 'supplier_paid', summary: `${d.purchase.supplier_name || 'Supplier'} paid ${fmtMoney(amt)} by ${method}` });
}

export async function supplierSummary(repo) {
  const [sups, purchases, pays] = await Promise.all([repo.all('suppliers'), repo.all('purchases'), repo.all('supplier_payments')]);
  const out = new Map(sups.map((s) => [s.id, { supplier: s, purchased: 0, paid: 0, count: 0, last: null }]));
  for (const p of purchases) {
    if (!p.supplier_id || !out.has(p.supplier_id)) continue;
    const r = out.get(p.supplier_id); r.purchased += p.total; r.count++; if (!r.last || p.business_date > r.last) r.last = p.business_date;
  }
  for (const x of pays) if (x.supplier_id && out.has(x.supplier_id)) out.get(x.supplier_id).paid += x.amount;
  return [...out.values()].map((r) => ({ ...r, outstanding: r.purchased - r.paid })).sort((a, b) => b.purchased - a.purchased);
}
