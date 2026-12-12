// Derived stock levels. Stock is never stored as an editable number: it is the sum of an
// append-only ledger —
//   inventory_movements (opening, purchase, wastage, adjustment, return, consumption…)
//   minus sale consumption recorded on bill_items (recipe snapshot × quantity).
// Because both sources are append-only, two offline devices selling at once simply add
// their records together after sync; there is no "last write wins" on a stock figure.
//
// This module keeps a running total per item (qty + inventory value in paise) so screens
// don't rescan the whole history. It is rebuildable from the ledger at any time.

export function deltasFor(store, rec) {
  if (store === 'inventory_movements') {
    return [{ item_id: rec.item_id, qty: Number(rec.qty) || 0, value: Number(rec.value) || 0 }];
  }
  if (store === 'bill_items') {
    if (rec.stock_mode === 'recipe' && Array.isArray(rec.recipe_snapshot)) {
      return rec.recipe_snapshot.map((l) => ({
        item_id: l.ingredient_id,
        qty: -(Number(l.qty) * Number(rec.qty)),
        value: -(Number(l.qty) * Number(rec.qty) * Number(l.unit_cost || 0)),
      }));
    }
    if (rec.stock_mode === 'finished') {
      return [{ item_id: rec.product_id, qty: -Number(rec.qty), value: -(Number(rec.cost_total) || 0) }];
    }
  }
  return [];
}

export class StockCache {
  constructor() { this.map = new Map(); }

  load(rows) { this.map = new Map(rows.map((r) => [r.id, { ...r }])); }

  row(id) { return this.map.get(id) || { id, qty: 0, value: 0, last_unit_cost: 0 }; }
  qty(id) { return this.row(id).qty; }
  value(id) { return this.row(id).value; }

  /** Moving-average cost per stock unit, in paise (may be fractional). */
  avgCost(id) {
    const r = this.row(id);
    if (r.qty > 1e-9 && r.value > 0) return r.value / r.qty;
    return r.last_unit_cost || 0;
  }

  /** Apply deltas; returns the changed rows (for persisting in the same transaction). */
  apply(deltas) {
    const changed = new Map();
    for (const d of deltas) {
      const r = { ...this.row(d.item_id) };
      r.qty = Math.round((r.qty + d.qty) * 1e6) / 1e6;
      r.value = r.value + d.value;
      if (d.qty > 0 && d.value > 0) r.last_unit_cost = d.value / d.qty;
      if (Math.abs(r.qty) < 1e-9) { r.qty = 0; r.value = Math.abs(r.value) < 1e-6 ? 0 : r.value; }
      this.map.set(d.item_id, r);
      changed.set(d.item_id, r);
    }
    return [...changed.values()];
  }

  async rebuild(adapter) {
    this.map = new Map();
    const movs = await adapter.getAll('inventory_movements');
    const items = await adapter.getAll('bill_items');
    const all = [
      ...movs.map((r) => ({ t: r.created_at, d: deltasFor('inventory_movements', r) })),
      ...items.map((r) => ({ t: r.created_at, d: deltasFor('bill_items', r) })),
    ].sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
    for (const x of all) this.apply(x.d);
    return [...this.map.values()];
  }
}
