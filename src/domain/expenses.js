// Operating expenses (gas, electricity, rent, wages…).
// Ingredient/stock purchases are deliberately NOT allowed here — they go through the
// Purchases screen (inventory), and reach the P&L via consumption. Recording them as an
// expense too would count the same rupee twice.
// Expenses are append-only; a mistake is corrected with a reversal entry.

import { todayIST } from '../core/time.js';
import { AppError, requireText, requireMethod, requireDate, getSettings } from './common.js';
import { fmtMoney } from '../core/money.js';

const BLOCKED = /^(ingredient|stock|raw material|purchase|inventory)/i;

export async function addExpense(repo, input) {
  const settings = await getSettings(repo);
  const category = requireText(input.category, 'Category');
  if (BLOCKED.test(category)) throw new AppError('invalid', 'Record ingredient/stock purchases in Purchases, not Expenses (avoids double counting)');
  if (!settings.expense_categories.includes(category)) throw new AppError('invalid', `Unknown category "${category}"`);
  const amount = Number(input.amount);
  if (!Number.isInteger(amount) || amount <= 0) throw new AppError('invalid', 'Amount must be above 0');
  const method = requireMethod(input.method || 'cash', ['cash', 'upi', 'other']);
  const date = requireDate(input.business_date || todayIST());
  const description = String(input.description || '').trim() || category;
  if (input.receipt_image && input.receipt_image.length > 400000) throw new AppError('invalid', 'Receipt image is too large');
  return repo.insert('expenses', { business_date: date, category, description, amount, method, notes: String(input.notes || ''), receipt_image: input.receipt_image || null, reversal_of: null },
    { action: 'expense_added', summary: `${category}: ${description} ${fmtMoney(amount)} (${method})` });
}

export async function reverseExpense(repo, expenseId, reason) {
  const e = await repo.get('expenses', expenseId);
  if (!e) throw new AppError('not_found', 'Expense not found');
  if (e.reversal_of) throw new AppError('invalid', 'This entry is itself a reversal');
  const all = await repo.all('expenses');
  if (all.some((x) => x.reversal_of === expenseId)) throw new AppError('invalid', 'Already reversed');
  requireText(reason, 'Reason');
  return repo.insert('expenses', { business_date: todayIST(), category: e.category, description: `Reversal: ${e.description}`, amount: -e.amount, method: e.method, notes: reason, receipt_image: null, reversal_of: e.id },
    { action: 'expense_reversed', summary: `${e.category} ${fmtMoney(e.amount)} reversed — ${reason}` });
}

export function expenseBreakdown(expenses, keyFn) {
  const m = new Map();
  for (const e of expenses) m.set(keyFn(e), (m.get(keyFn(e)) || 0) + e.amount);
  return [...m.entries()].map(([key, amount]) => ({ key, amount })).sort((a, b) => b.amount - a.amount);
}
