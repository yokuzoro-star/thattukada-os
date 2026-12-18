// Running costs of the Lottery and Other Sales businesses.
// Kept in their own append-only table (module_expenses) so Thattukada's expense totals,
// P&L and cash closing never change. A mistake is corrected with a reversal entry.

import { todayIST } from '../core/time.js';
import { sum, fmtMoney } from '../core/money.js';
import { AppError, requireText, requireMethod, requireDate } from './common.js';

export const MODULE_BUSINESSES = ['lottery', 'other'];
export const MODULE_METHODS = ['cash', 'upi', 'other'];
export const BUSINESS_LABEL = { thattukada: 'Thattukada', lottery: 'Lottery', other: 'Other Sales' };

function requireBusiness(b) {
  if (!MODULE_BUSINESSES.includes(b)) throw new AppError('invalid', `Unknown business: ${b}`);
  return b;
}

export async function addModuleExpense(repo, input) {
  const business = requireBusiness(input.business);
  const category = requireText(input.category, 'Category');
  const amount = Number(input.amount);
  if (!Number.isInteger(amount) || amount <= 0) throw new AppError('invalid', 'Amount must be above 0');
  const method = requireMethod(input.method || 'cash', MODULE_METHODS);
  const date = requireDate(input.business_date || todayIST());
  const description = String(input.description || '').trim() || category;
  return repo.insert('module_expenses', { business, business_date: date, category, description, amount, method, reversal_of: null },
    { action: 'module_expense_added', summary: `${BUSINESS_LABEL[business]} expense — ${category}: ${description} ${fmtMoney(amount)} (${method})` });
}

export async function reverseModuleExpense(repo, id, reason) {
  const e = await repo.get('module_expenses', id);
  if (!e) throw new AppError('not_found', 'Expense not found');
  if (e.reversal_of) throw new AppError('invalid', 'This entry is itself a reversal');
  if ((await repo.all('module_expenses')).some((x) => x.reversal_of === id)) throw new AppError('invalid', 'Already reversed');
  const why = requireText(reason, 'Reason');
  return repo.insert('module_expenses', { business: e.business, business_date: todayIST(), category: e.category, description: `Reversal: ${e.description}`, amount: -e.amount, method: e.method, reason: why, reversal_of: e.id },
    { action: 'module_expense_reversed', summary: `${BUSINESS_LABEL[e.business]} expense ${e.category} ${fmtMoney(e.amount)} reversed — ${why}` });
}

/** Expenses of one business in a date range: { total, by_category, rows }. */
export async function moduleExpenses(repo, business, range) {
  const rows = (await repo.byDate('module_expenses', range)).filter((e) => e.business === business);
  const byCat = new Map();
  for (const e of rows) byCat.set(e.category, (byCat.get(e.category) || 0) + e.amount);
  return {
    total: sum(rows, (e) => e.amount),
    by_category: [...byCat.entries()].map(([category, amount]) => ({ category, amount })).filter((c) => c.amount !== 0).sort((a, b) => b.amount - a.amount),
    rows,
  };
}
