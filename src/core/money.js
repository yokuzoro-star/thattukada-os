// Money is stored as integer paise everywhere (₹1 = 100 paise) to avoid floating-point
// drift in totals. Ingredient unit costs can be fractional paise (₹60/litre = 6 paise/ml),
// so those are stored as decimal paise and rounded only when a line value is produced.

export const toPaise = (rupees) => {
  const n = Number(rupees);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
};

export const toRupees = (paise) => (Number(paise) || 0) / 100;

/** Round a (possibly fractional) paise amount to whole paise. */
export const roundPaise = (p) => Math.round(Number(p) || 0);

const fmtr = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const fmtr2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** ₹1,23,456.5 style (Indian digit grouping). */
export function fmtMoney(paise, { decimals = false } = {}) {
  const r = toRupees(paise);
  // Whole rupees print without decimals; any paise shows both digits (₹727.50, not ₹727.5).
  const s = (decimals || !Number.isInteger(Math.round(Math.abs(paise)) / 100) ? fmtr2 : fmtr).format(Math.abs(r));
  return (r < 0 ? '−₹' : '₹') + s;
}

/** Plain number for CSV (no symbol, no grouping). */
export const csvMoney = (paise) => (toRupees(paise)).toFixed(2);

export const sum = (arr, f = (x) => x) => arr.reduce((s, x) => s + (Number(f(x)) || 0), 0);

export const pct = (part, whole) => (whole ? (part / whole) * 100 : 0);
export const fmtPct = (v) => `${(Math.round(v * 10) / 10).toFixed(1)}%`;
