// Shared domain helpers: errors, settings access, validation.

export class AppError extends Error {
  constructor(code, message, details) { super(message); this.code = code; this.details = details; }
}

export const PAYMENT_METHODS = ['cash', 'upi', 'credit', 'other'];
export const METHOD_LABEL = { cash: 'Cash', upi: 'UPI', credit: 'Credit (Udhar)', other: 'Other' };
export const METHOD_ML = { cash: 'പണം', upi: 'UPI', credit: 'കടം', other: 'മറ്റുള്ളവ' };

export const DEFAULT_EXPENSE_CATEGORIES = [
  'Gas', 'Electricity', 'Rent', 'Staff wages', 'Transport', 'Packaging', 'Repairs', 'Maintenance', 'Water', 'Other',
];
export const DEFAULT_PRODUCT_CATEGORIES = ['Tea & Coffee', 'Snacks', 'Breakfast', 'Meals', 'Other'];

export const DEFAULT_SETTINGS = {
  id: 'settings',
  shop_name: "Rameshannan's Thattukada",
  currency: 'INR',
  timezone: 'Asia/Kolkata',
  show_malayalam: true,
  discount_requires_pin: true,
  warn_negative_stock: true,
  negative_stock_requires_pin: false,
  refund_requires_pin: true,
  expense_categories: DEFAULT_EXPENSE_CATEGORIES,
  product_categories: DEFAULT_PRODUCT_CATEGORIES,
  receipt_footer: 'Thank you! Visit again.',
  pin_hash: null,
  pin_salt: null,
};

export async function getSettings(repo) {
  const s = await repo.get('settings', 'settings');
  return { ...DEFAULT_SETTINGS, ...(s || {}) };
}

export function requirePositiveInt(n, what) {
  const v = Number(n);
  if (!Number.isInteger(v) || v <= 0) throw new AppError('invalid', `${what} must be a whole number above 0`);
  return v;
}
export function requirePaise(n, what, { allowZero = false } = {}) {
  const v = Number(n);
  if (!Number.isInteger(v) || v < 0 || (!allowZero && v === 0)) throw new AppError('invalid', `${what} must be a valid amount`);
  return v;
}
export function requireText(s, what) {
  const v = String(s ?? '').trim();
  if (!v) throw new AppError('invalid', `${what} is required`);
  return v;
}
export function requireMethod(m, allowed = PAYMENT_METHODS) {
  if (!allowed.includes(m)) throw new AppError('invalid', `Unknown payment method: ${m}`);
  return m;
}
export const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s));
export function requireDate(s, what = 'Date') {
  if (!isDate(s)) throw new AppError('invalid', `${what} is not valid`);
  return s;
}

export const byName = (a, b) => String(a.name).localeCompare(String(b.name));
export const indexBy = (arr, k = 'id') => new Map(arr.map((x) => [x[k], x]));
export const groupBy = (arr, f) => {
  const m = new Map();
  for (const x of arr) { const k = f(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
  return m;
};
