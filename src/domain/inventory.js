// Raw-material and finished-product inventory.
// Stock is the sum of an append-only movement ledger (see data/stock-cache.js). Values use
// a moving weighted-average cost: purchases add qty × purchase cost, everything that
// leaves stock is valued at the average cost at that moment.
//
// Movement types (qty is signed, in the item's stock unit):
//   opening (+)   purchase (+)   cancel_return (+)
//   consumption (−, manual use e.g. staff food)   wastage (−)
//   return (−, sent back to supplier)   adjustment (±, stock-count correction)
// Sale consumption is recorded on bill_items, not here (it is derived from the recipe snapshot).

import { uuid } from '../core/ids.js';
import { todayIST } from '../core/time.js';
import { normalizeUnit, convert, roundQty } from '../core/units.js';
import { AppError, requireText, byName, requireDate } from './common.js';

export const MOVEMENT_TYPES = {
  opening: { sign: +1, label: 'Opening stock' },
  purchase: { sign: +1, label: 'Purchase' },
  cancel_return: { sign: +1, label: 'Returned from cancelled bill' },
  consumption: { sign: -1, label: 'Used (manual)' },
  wastage: { sign: -1, label: 'Wastage' },
  return: { sign: -1, label: 'Returned to supplier' },
  adjustment: { sign: 0, label: 'Stock count adjustment' },
};

export async function listIngredients(repo, { activeOnly = false } = {}) {
  return (await repo.all('ingredients')).filter((i) => !activeOnly || i.active).sort(byName);
}

/**
 * Create/update an ingredient. On creation an opening stock (and its cost) can be given.
 * opening_cost is the total value in paise for the opening quantity.
 */
export async function saveIngredient(repo, data) {
  const name = requireText(data.name, 'Ingredient name');
  const unit = normalizeUnit(requireText(data.unit, 'Unit'));
  const minStock = Number(data.min_stock || 0);
  if (!(minStock >= 0)) throw new AppError('invalid', 'Minimum stock must be 0 or more');
  const all = await repo.all('ingredients');
  if (all.some((i) => i.id !== data.id && i.name.trim().toLowerCase() === name.toLowerCase())) {
    throw new AppError('duplicate', `"${name}" already exists`);
  }
  if (data.id) {
    const old = await repo.get('ingredients', data.id);
    if (!old) throw new AppError('not_found', 'Ingredient not found');
    if (old.unit !== unit && repo.stock.qty(old.id) !== 0) {
      throw new AppError('invalid', 'Unit cannot be changed while the item has stock. Adjust stock to zero first.');
    }
    return repo.update('ingredients', { ...old, name, unit, ml_name: data.ml_name ?? old.ml_name, min_stock: minStock, supplier_id: data.supplier_id ?? old.supplier_id, active: data.active ?? old.active, notes: data.notes ?? old.notes },
      { action: 'ingredient_updated', summary: `${name} (min ${minStock} ${unit})` });
  }
  const u = repo.uow();
  const ing = u.insert('ingredients', { id: uuid(), name, unit, ml_name: data.ml_name || '', min_stock: minStock, supplier_id: data.supplier_id || null, active: true, notes: data.notes || '' });
  const openingQty = Number(data.opening_qty || 0);
  if (openingQty < 0) throw new AppError('invalid', 'Opening stock cannot be negative');
  if (openingQty > 0) {
    const value = Math.round(Number(data.opening_cost || 0));
    u.insert('inventory_movements', { business_date: data.business_date || todayIST(), item_kind: 'ingredient', item_id: ing.id, type: 'opening', qty: openingQty, unit_cost: value / openingQty, value, reason: 'Opening stock' });
  }
  u.audit('ingredient_created', 'ingredients', ing.id, `${name}, opening ${openingQty} ${unit}`);
  await u.commit();
  return ing;
}

/** Look up the stock item (ingredient or finished product) with its stock unit. */
export async function getStockItem(repo, kind, id) {
  if (kind === 'ingredient') {
    const i = await repo.get('ingredients', id);
    return i && { ...i, kind, unit: i.unit };
  }
  const p = await repo.get('products', id);
  if (p && p.stock_mode !== 'finished') throw new AppError('invalid', `${p.name} is not tracked as finished stock`);
  return p && { ...p, kind, unit: 'piece' };
}

/**
 * Record a stock movement other than a purchase or a sale.
 * input: { item_kind, item_id, type, qty (positive; for adjustment signed), unit?, unit_cost?, reason, business_date, override }
 * Throws code 'negative_stock' if stock would go below zero and override is not set.
 */
export async function recordMovement(repo, input) {
  const type = input.type;
  const def = MOVEMENT_TYPES[type];
  if (!def || type === 'purchase' || type === 'cancel_return') throw new AppError('invalid', 'Use the Purchases screen for purchases');
  const item = await getStockItem(repo, input.item_kind || 'ingredient', input.item_id);
  if (!item) throw new AppError('not_found', 'Stock item not found');
  let qty = Number(input.qty);
  if (!Number.isFinite(qty) || qty === 0) throw new AppError('invalid', 'Enter a quantity');
  if (input.unit) qty = convert(qty, input.unit, item.unit);
  qty = roundQty(def.sign === 0 ? qty : def.sign * Math.abs(qty));
  const date = requireDate(input.business_date || todayIST());

  const current = repo.stock.qty(item.id);
  let unitCost;
  if (type === 'opening') {
    if (qty <= 0) throw new AppError('invalid', 'Opening stock must be positive');
    unitCost = Number(input.unit_cost) || 0;
  } else {
    unitCost = repo.stock.avgCost(item.id);
  }
  if (qty < 0 && current + qty < -1e-9 && !input.override) {
    throw new AppError('negative_stock', `${item.name}: only ${roundQty(current)} ${item.unit} in stock, cannot remove ${roundQty(-qty)}`, [{ item_id: item.id, name: item.name, available: current, required: -qty, unit: item.unit }]);
  }
  const reason = type === 'adjustment' ? requireText(input.reason, 'Reason for adjustment') : String(input.reason || '');
  const u = repo.uow();
  const mov = u.insert('inventory_movements', {
    business_date: date, item_kind: item.kind, item_id: item.id, type, qty, unit_cost: unitCost,
    value: Math.round(qty * unitCost), reason, override: !!input.override,
  });
  u.audit(input.override ? 'stock_override' : 'stock_movement', 'inventory_movements', mov.id,
    `${def.label}: ${item.name} ${qty > 0 ? '+' : ''}${qty} ${item.unit}${input.override ? ' (negative stock override authorised)' : ''}${reason ? ' — ' + reason : ''}`);
  await u.commit();
  return mov;
}

/**
 * Physical stock count: for each counted item, record an adjustment for the difference.
 * counts: [{ item_kind, item_id, counted }]
 */
export async function recordStockCount(repo, counts, { business_date, reason = 'Physical stock count' } = {}) {
  const u = repo.uow();
  const date = business_date || todayIST();
  let n = 0;
  for (const c of counts) {
    const counted = Number(c.counted);
    if (!Number.isFinite(counted) || counted < 0) continue;
    const item = await getStockItem(repo, c.item_kind || 'ingredient', c.item_id);
    if (!item) continue;
    const diff = roundQty(counted - repo.stock.qty(item.id));
    if (Math.abs(diff) < 1e-9) continue;
    const unitCost = repo.stock.avgCost(item.id);
    u.insert('inventory_movements', { business_date: date, item_kind: item.kind, item_id: item.id, type: 'adjustment', qty: diff, unit_cost: unitCost, value: Math.round(diff * unitCost), reason, counted });
    n++;
  }
  if (!n) return 0;
  u.audit('stock_count', 'inventory_movements', null, `${reason}: ${n} item(s) adjusted`);
  await u.commit();
  return n;
}

/** Stock overview for ingredients (and optionally finished products). */
export async function stockOverview(repo) {
  const ings = await listIngredients(repo);
  const rows = ings.map((i) => stockRow(repo, i, 'ingredient', i.unit));
  const finished = (await repo.all('products')).filter((p) => p.stock_mode === 'finished');
  const frows = finished.map((p) => stockRow(repo, { ...p, min_stock: p.min_stock || 0 }, 'product', 'piece'));
  return { ingredients: rows, finished: frows };
}

function stockRow(repo, item, kind, unit) {
  const qty = repo.stock.qty(item.id);
  return {
    ...item, kind, unit, qty,
    value: repo.stock.value(item.id),
    avg_cost: repo.stock.avgCost(item.id),
    low: item.active !== false && item.min_stock > 0 && qty <= item.min_stock,
    negative: qty < -1e-9,
  };
}

export async function lowStock(repo) {
  const { ingredients, finished } = await stockOverview(repo);
  return [...ingredients, ...finished].filter((r) => r.low || r.negative);
}

export function inventoryValue(repo, ids) {
  return ids.reduce((s, id) => s + Math.max(0, repo.stock.value(id)), 0);
}

/** Full ledger of one item: movements + sales consumption, newest first. */
export async function itemLedger(repo, itemId) {
  const movs = await repo.byIndex('inventory_movements', 'item_id', itemId);
  const all = await repo.all('bill_items');
  const sales = [];
  for (const bi of all) {
    if (bi.stock_mode === 'finished' && bi.product_id === itemId) sales.push({ created_at: bi.created_at, business_date: bi.business_date, type: 'sale', qty: -bi.qty, value: -bi.cost_total, reason: `Sold ${bi.qty} × ${bi.name}` });
    if (bi.stock_mode === 'recipe') for (const l of bi.recipe_snapshot || []) {
      if (l.ingredient_id === itemId) sales.push({ created_at: bi.created_at, business_date: bi.business_date, type: 'sale', qty: -(l.qty * bi.qty), value: -(l.qty * bi.qty * l.unit_cost), reason: `${bi.qty} × ${bi.name}` });
    }
  }
  return [...movs, ...sales].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
}
