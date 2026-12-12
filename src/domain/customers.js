// Customer credit (Udhar) accounts.
// customer_ledger is append-only. amount > 0 increases what the customer owes
// (credit sale), amount < 0 decreases it (repayment, cancelled credit bill).
// Repayments are NOT revenue — the revenue was recognised when the credit bill was made.
// A repayment is a cash/UPI collection only (recorded in payments with kind 'repayment').

import { uuid } from '../core/ids.js';
import { todayIST } from '../core/time.js';
import { fmtMoney } from '../core/money.js';
import { AppError, requireText, requirePaise, requireMethod, byName, groupBy } from './common.js';

export async function listCustomers(repo) {
  return (await repo.all('customers')).sort(byName);
}

export async function saveCustomer(repo, data) {
  const name = requireText(data.name, 'Customer name');
  const phone = String(data.phone || '').replace(/[^\d+]/g, '');
  if (data.id) {
    const old = await repo.get('customers', data.id);
    if (!old) throw new AppError('not_found', 'Customer not found');
    return repo.update('customers', { ...old, name, phone, notes: data.notes ?? old.notes }, { action: 'customer_updated', summary: name });
  }
  return repo.insert('customers', { id: uuid(), name, phone, notes: data.notes || '', active: true }, { action: 'customer_created', summary: name });
}

/** Within a unit of work: reuse an existing customer (by id, or same name+phone) or add one. */
export async function resolveCustomer(repo, uow, customer) {
  if (!customer) return null;
  if (customer.id) {
    const c = await repo.get('customers', customer.id);
    if (!c) throw new AppError('not_found', 'Customer not found');
    return c;
  }
  const name = String(customer.name || '').trim();
  const phone = String(customer.phone || '').replace(/[^\d+]/g, '');
  if (!name) return null;
  const all = await repo.all('customers');
  const match = all.find((c) => c.name.trim().toLowerCase() === name.toLowerCase() && (c.phone || '') === phone);
  if (match) return match;
  return uow.insert('customers', { id: uuid(), name, phone, notes: '', active: true });
}

export async function balances(repo) {
  const ledger = await repo.all('customer_ledger');
  const out = new Map();
  for (const e of ledger) {
    const b = out.get(e.customer_id) || { outstanding: 0, credit_total: 0, paid_total: 0, last_date: null };
    b.outstanding += e.amount;
    if (e.type === 'credit_sale') b.credit_total += e.amount;
    if (e.type === 'repayment') b.paid_total += -e.amount;
    if (!b.last_date || e.business_date > b.last_date) b.last_date = e.business_date;
    out.set(e.customer_id, b);
  }
  return out;
}

export async function customerBalance(repo, customerId) {
  const ledger = await repo.byIndex('customer_ledger', 'customer_id', customerId);
  return ledger.reduce((s, e) => s + e.amount, 0);
}

export async function statement(repo, customerId) {
  const ledger = await repo.byIndex('customer_ledger', 'customer_id', customerId);
  ledger.sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  let running = 0;
  return ledger.map((e) => ({ ...e, balance: (running += e.amount) }));
}

/** Customer pays back part or all of their udhar. */
export async function recordRepayment(repo, { customer_id, amount, method = 'cash', note = '', business_date }) {
  requirePaise(amount, 'Repayment amount');
  requireMethod(method, ['cash', 'upi', 'other']);
  const c = await repo.get('customers', customer_id);
  if (!c) throw new AppError('not_found', 'Customer not found');
  const due = await customerBalance(repo, customer_id);
  if (amount > due) throw new AppError('overpay', `${c.name} owes only ₹${(due / 100).toFixed(2)}`);
  const date = business_date || todayIST();
  const u = repo.uow();
  const entry = u.insert('customer_ledger', { customer_id, business_date: date, type: 'repayment', amount: -amount, method, bill_id: null, note });
  u.insert('payments', { business_date: date, bill_id: null, kind: 'repayment', method, amount, ref_id: entry.id, customer_id });
  u.audit('credit_repayment', 'customer_ledger', entry.id, `${c.name} repaid ${fmtMoney(amount)} by ${method}`);
  await u.commit();
  return entry;
}

/** Opening balance for a customer who already owed money before the app was used. */
export async function recordOpeningBalance(repo, { customer_id, amount, note = 'Opening balance' }) {
  requirePaise(amount, 'Opening balance');
  const c = await repo.get('customers', customer_id);
  if (!c) throw new AppError('not_found', 'Customer not found');
  return repo.insert('customer_ledger', { customer_id, business_date: todayIST(), type: 'opening', amount, method: null, bill_id: null, note },
    { action: 'credit_opening', summary: `${c.name} opening balance ₹${(amount / 100).toFixed(2)}` });
}

export { groupBy };
