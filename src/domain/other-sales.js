// Other Sales business: stationery and miscellaneous items.
// Products are master data (mutable). Sales and stock movements are append-only; a mistake
// is corrected with a reversal sale. Stock is tracked only for products where the owner
// switches it on, and is always Σ movements − Σ sold quantity.
// Estimated gross profit = revenue − (qty × purchase price captured at the time of sale).
// Stock purchases are money paid into stock, not cost of sales.

import { todayIST, eachDay } from '../core/time.js';
import { sum, fmtMoney } from '../core/money.js';
import { AppError, requireText, requireDate, requireMethod, requirePositiveInt, indexBy } from './common.js';
import { nextDocNo } from './docno.js';
import { moduleExpenses, MODULE_METHODS } from './module-expenses.js';

export const OTHER_CATEGORIES = ['Pens', 'Pencils', 'Notebooks', 'Erasers', 'Other stationery', 'Miscellaneous'];
export const STOCK_TYPES = { opening: 'Opening stock', purchase: 'Purchase', adjustment: 'Adjustment (count correction)', return: 'Returned to supplier' };

const optPaise = (v, what) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new AppError('invalid', `${what} must be a valid amount`);
  return n;
};

/** Insert (no id) or update a product. Prices stay empty until the owner enters them. */
export async function saveOtherProduct(repo, input) {
  const rec = {
    ...input, business: 'other',
    name: requireText(input.name, 'Product name'),
    category: String(input.category || '').trim() || 'Miscellaneous',
    purchase_price: optPaise(input.purchase_price, 'Purchase price'),
    selling_price: optPaise(input.selling_price, 'Selling price'),
    track_stock: !!input.track_stock,
    low_stock_level: Math.max(0, Number(input.low_stock_level) || 0),
    active: input.active !== false,
  };
  const audit = { action: 'other_product_saved', summary: `${rec.name}: price ${rec.selling_price == null ? 'not set' : fmtMoney(rec.selling_price)}, cost ${rec.purchase_price == null ? 'not set' : fmtMoney(rec.purchase_price)}` };
  return input.id ? repo.update('other_products', rec, audit) : repo.insert('other_products', rec, audit);
}

/** Map product_id -> stock quantity, for products with stock tracking on. */
export async function otherStock(repo) {
  const [products, movs, sales] = await Promise.all([repo.all('other_products'), repo.all('other_stock_movements'), repo.all('other_sales')]);
  const m = new Map(products.filter((p) => p.track_stock).map((p) => [p.id, 0]));
  for (const mv of movs) if (m.has(mv.product_id)) m.set(mv.product_id, m.get(mv.product_id) + mv.qty);
  for (const s of sales) for (const l of s.items || []) if (m.has(l.product_id)) m.set(l.product_id, m.get(l.product_id) - l.qty);
  return m;
}

export async function sellOther(repo, input) {
  const products = indexBy(await repo.all('other_products'));
  const method = requireMethod(input.method || 'cash', MODULE_METHODS);
  const date = requireDate(input.business_date || todayIST());
  const qtyBy = new Map();
  for (const it of input.items || []) {
    const p = products.get(it.product_id);
    if (!p) throw new AppError('not_found', 'Product not found');
    if (!p.active) throw new AppError('invalid', `${p.name} is not active`);
    if (p.selling_price == null) throw new AppError('no_price', `Set a selling price for ${p.name} first (Products)`);
    qtyBy.set(p.id, (qtyBy.get(p.id) || 0) + requirePositiveInt(it.qty, `Quantity of ${p.name}`));
  }
  if (!qtyBy.size) throw new AppError('invalid', 'Add at least one item');
  const stock = await otherStock(repo);
  const short = [...qtyBy].filter(([id, q]) => stock.has(id) && stock.get(id) < q).map(([id]) => `${products.get(id).name} (${stock.get(id)} left)`);
  if (short.length && !input.allowNegative) throw new AppError('oversell', `Not enough stock: ${short.join(', ')}`);
  const items = [...qtyBy].map(([id, qty]) => {
    const p = products.get(id);
    return { product_id: id, name: p.name, category: p.category, qty, unit_price: p.selling_price, unit_cost: p.purchase_price ?? 0, cost_known: p.purchase_price != null, line_total: qty * p.selling_price };
  });
  const rec = { business: 'other', business_date: date, sale_no: await nextDocNo(repo, 'other_sales', 'O', date), items, total: sum(items, (l) => l.line_total), method, stock_override: short.length > 0, reversal_of: null };
  return repo.insert('other_sales', rec, { action: 'other_sale', summary: `${rec.sale_no}: ${items.map((l) => `${l.qty}× ${l.name}`).join(', ')} ${fmtMoney(rec.total)} (${method})${short.length ? ' — sold without stock' : ''}` });
}

export async function reverseOtherSale(repo, saleId, reason) {
  const s = await repo.get('other_sales', saleId);
  if (!s) throw new AppError('not_found', 'Sale not found');
  if (s.reversal_of) throw new AppError('invalid', 'This entry is itself a reversal');
  if ((await repo.all('other_sales')).some((x) => x.reversal_of === saleId)) throw new AppError('invalid', 'Already reversed');
  const why = requireText(reason, 'Reason');
  const items = s.items.map((l) => ({ ...l, qty: -l.qty, line_total: -l.line_total }));
  return repo.insert('other_sales', { business: 'other', business_date: todayIST(), sale_no: `${s.sale_no}-R`, items, total: -s.total, method: s.method, stock_override: false, reversal_of: s.id, reason: why },
    { action: 'other_sale_reversed', summary: `${s.sale_no} reversed (${fmtMoney(s.total)}) — ${why}` });
}

export async function addOtherStock(repo, input) {
  const type = input.type;
  if (!STOCK_TYPES[type]) throw new AppError('invalid', 'Choose the kind of stock entry');
  const p = await repo.get('other_products', input.product_id);
  if (!p) throw new AppError('not_found', 'Product not found');
  if (!p.track_stock) throw new AppError('invalid', `Turn on stock tracking for ${p.name} first`);
  let qty = Number(input.qty);
  if (!Number.isInteger(qty) || qty === 0) throw new AppError('invalid', 'Quantity must be a whole number (not 0)');
  if (['opening', 'purchase'].includes(type) && qty < 0) throw new AppError('invalid', 'Quantity must be above 0');
  if (type === 'return') qty = -Math.abs(qty);
  const amount = type === 'purchase' ? optPaise(input.amount, 'Amount paid') : 0;
  if (type === 'purchase' && !amount) throw new AppError('invalid', 'Enter the amount paid for this purchase');
  const rec = {
    business: 'other', business_date: requireDate(input.business_date || todayIST()), product_id: p.id, name: p.name, qty, type,
    unit_cost: optPaise(input.unit_cost, 'Cost per item'), amount: amount || 0,
    method: type === 'purchase' ? requireMethod(input.method, MODULE_METHODS) : null, reason: String(input.reason || '').trim(),
  };
  return repo.insert('other_stock_movements', rec, { action: 'other_stock_added', summary: `${p.name}: ${qty > 0 ? '+' : ''}${qty} (${STOCK_TYPES[type]})${amount ? ' paid ' + fmtMoney(amount) : ''}` });
}

/** Tracked, active products at or below their low-stock level. */
export async function lowStockOther(repo) {
  const [products, stock] = await Promise.all([repo.all('other_products'), otherStock(repo)]);
  return products.filter((p) => p.active && p.track_stock && stock.get(p.id) <= (p.low_stock_level || 0))
    .map((p) => ({ product: p, qty: stock.get(p.id) })).sort((a, b) => a.qty - b.qty);
}

export async function otherSummary(repo, range) {
  const [sales, movs, exp] = await Promise.all([repo.byDate('other_sales', range), repo.byDate('other_stock_movements', range), moduleExpenses(repo, 'other', range)]);
  const lines = sales.flatMap((s) => s.items.map((l) => ({ ...l, business_date: s.business_date })));
  const revenue = sum(sales, (s) => s.total);
  const cost = sum(lines, (l) => l.qty * l.unit_cost);
  const reversed = new Set(sales.filter((s) => s.reversal_of).map((s) => s.reversal_of));
  const standing = sales.filter((s) => !s.reversal_of && !reversed.has(s.id));
  const byMethod = { cash: 0, upi: 0, other: 0 };
  for (const s of sales) byMethod[s.method] = (byMethod[s.method] || 0) + s.total;
  const prod = new Map();
  for (const l of lines) {
    const r = prod.get(l.product_id) || { product_id: l.product_id, name: l.name, qty: 0, revenue: 0, profit: 0 };
    r.qty += l.qty; r.revenue += l.line_total; r.profit += l.line_total - l.qty * l.unit_cost;
    prod.set(l.product_id, r);
  }
  const days = new Map(eachDay(range).map((d) => [d, 0]));
  for (const s of sales) if (days.has(s.business_date)) days.set(s.business_date, days.get(s.business_date) + s.total);
  const grossProfit = revenue - cost;
  return {
    range, revenue, cost, gross_profit: grossProfit,
    cost_missing_lines: standing.flatMap((s) => s.items).filter((l) => !l.cost_known).length,
    sale_count: sales.filter((s) => !s.reversal_of).length,
    by_method: byMethod,
    purchases_paid: sum(movs.filter((m) => m.type === 'purchase'), (m) => m.amount),
    expenses: exp.total,
    net: grossProfit - exp.total,
    by_product: [...prod.values()].filter((r) => r.qty !== 0).sort((a, b) => b.revenue - a.revenue),
    daily: [...days].map(([date, rev]) => ({ date, revenue: rev })),
    sales, expense_rows: exp.rows,
  };
}
