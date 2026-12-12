// Cash drawer management: opening cash, expected cash, actual count, difference.
// Only the CASH method touches the drawer. UPI and credit are reported separately.
//
// Expected cash = opening cash
//               + cash sales (incl. cash part of split bills)
//               + cash udhar repayments
//               + cash added (cash_movements 'in')
//               − cash refunds
//               − cash expenses
//               − cash paid to suppliers
//               − cash taken out (cash_movements 'out', e.g. bank deposit, owner drawing)

import { todayIST, nowIso, addDays } from '../core/time.js';
import { AppError, requireDate, requireText } from './common.js';
import { fmtMoney } from '../core/money.js';

export const sessionId = (date) => `cash-${date}`;

export async function getSession(repo, date = todayIST()) { return repo.get('cash_sessions', sessionId(date)); }

/** Suggested opening = previous closed day's actual cash. */
export async function suggestedOpening(repo, date = todayIST()) {
  const sessions = (await repo.all('cash_sessions')).filter((s) => s.business_date < date && s.closed).sort((a, b) => (a.business_date < b.business_date ? 1 : -1));
  return sessions[0] ? sessions[0].actual_cash : null;
}

export async function openDay(repo, { business_date, opening_cash }) {
  const date = requireDate(business_date || todayIST());
  const amt = Number(opening_cash);
  if (!Number.isInteger(amt) || amt < 0) throw new AppError('invalid', 'Opening cash must be 0 or more');
  const existing = await getSession(repo, date);
  if (existing?.closed) throw new AppError('invalid', 'This day is already closed');
  if (existing) {
    return repo.update('cash_sessions', { ...existing, opening_cash: amt }, { action: 'cash_opening_changed', summary: `${date} opening ${fmtMoney(existing.opening_cash)} → ${fmtMoney(amt)}` });
  }
  return repo.insert('cash_sessions', { id: sessionId(date), business_date: date, opening_cash: amt, opened_at: nowIso(), opened_by: repo.user || '', closed: false },
    { action: 'cash_opened', summary: `${date} opened with ${fmtMoney(amt)}` });
}

export async function addCashMovement(repo, { type, amount, reason, business_date }) {
  if (!['in', 'out'].includes(type)) throw new AppError('invalid', 'Type must be in or out');
  const amt = Number(amount);
  if (!Number.isInteger(amt) || amt <= 0) throw new AppError('invalid', 'Enter a valid amount');
  const r = requireText(reason, 'Reason');
  return repo.insert('cash_movements', { business_date: business_date || todayIST(), type, amount: amt, reason: r },
    { action: 'cash_movement', summary: `Cash ${type} ${fmtMoney(amt)} — ${r}` });
}

/** Full cash / UPI / credit summary for one business day. */
export async function daySummary(repo, date = todayIST()) {
  const range = { from: date, to: date };
  const [session, payments, expenses, supplierPays, cashMoves] = await Promise.all([
    getSession(repo, date), repo.byDate('payments', range), repo.byDate('expenses', range),
    repo.byDate('supplier_payments', range), repo.byDate('cash_movements', range),
  ]);
  const by = (method, kind) => payments.filter((p) => p.method === method && p.kind === kind).reduce((s, p) => s + p.amount, 0);
  const cash = {
    opening: session?.opening_cash ?? 0,
    sales: by('cash', 'sale'),
    repayments: by('cash', 'repayment'),
    refunds: -by('cash', 'refund'),
    expenses: expenses.filter((e) => e.method === 'cash').reduce((s, e) => s + e.amount, 0),
    supplier_payments: supplierPays.filter((p) => p.method === 'cash').reduce((s, p) => s + p.amount, 0),
    added: cashMoves.filter((m) => m.type === 'in').reduce((s, m) => s + m.amount, 0),
    removed: cashMoves.filter((m) => m.type === 'out').reduce((s, m) => s + m.amount, 0),
  };
  cash.expected = cash.opening + cash.sales + cash.repayments + cash.added - cash.refunds - cash.expenses - cash.supplier_payments - cash.removed;
  const upi = { sales: by('upi', 'sale'), repayments: by('upi', 'repayment'), refunds: -by('upi', 'refund') };
  upi.net = upi.sales + upi.repayments - upi.refunds;
  const credit = { given: by('credit', 'sale'), reversed: -by('credit', 'refund') };
  const other = { sales: by('other', 'sale'), refunds: -by('other', 'refund') };
  return { date, session, opened: !!session, closed: !!session?.closed, cash, upi, credit, other, cashMoves };
}

export async function closeDay(repo, { business_date, actual_cash, note = '' }) {
  const date = requireDate(business_date || todayIST());
  const actual = Number(actual_cash);
  if (!Number.isInteger(actual) || actual < 0) throw new AppError('invalid', 'Enter the counted cash');
  const s = await daySummary(repo, date);
  const base = s.session || { id: sessionId(date), business_date: date, opening_cash: 0, opened_at: nowIso(), opened_by: repo.user || '' };
  const rec = {
    ...base, closed: true, closed_at: nowIso(), closed_by: repo.user || '',
    expected_cash: s.cash.expected, actual_cash: actual, difference: actual - s.cash.expected, closing_note: String(note || ''),
    summary: { cash: s.cash, upi: s.upi, credit: s.credit, other: s.other },
  };
  const audit = { action: 'day_closed', summary: `${date} closed: expected ${fmtMoney(s.cash.expected)}, counted ${fmtMoney(actual)}, difference ${fmtMoney(actual - s.cash.expected)}` };
  return s.session ? repo.update('cash_sessions', rec, audit) : repo.insert('cash_sessions', rec, audit);
}

export async function reopenDay(repo, date, { authorized }) {
  if (!authorized) throw new AppError('needs_auth', 'Re-opening a closed day needs owner approval');
  const s = await getSession(repo, date);
  if (!s?.closed) throw new AppError('invalid', 'Day is not closed');
  return repo.update('cash_sessions', { ...s, closed: false, reopened_at: nowIso() }, { action: 'day_reopened', summary: `${date} re-opened` });
}

export { addDays };
