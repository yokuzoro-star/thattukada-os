// Local database schema (IndexedDB object stores) and their sync semantics.
//
// sync:
//   'append'  – append-only. Once written a record is never modified or deleted. Financial
//               facts (bills, payments, refunds, expenses, movements, ledger) live here.
//               Corrections are new reversal records. Cloud writes are insert-if-absent,
//               which makes uploads idempotent (re-sending a bill can never duplicate it).
//   'mutable' – master data that can be edited (product price, ingredient minimum, settings).
//               Every edit carries the server revision it was based on; the cloud rejects
//               an edit based on a stale revision and the app shows an explicit conflict.
//   'local'   – device-only data that is never uploaded (queue, cursors, caches, snapshots).
//
// Every synced record carries: id, shop_id, created_at, updated_at, device_id,
// rev (last server revision seen, 0 = never uploaded) and sync_status.
// Timestamps are UTC ISO strings; business_date is the IST calendar date (YYYY-MM-DD).

export const DB_NAME = 'thattukada-os';

export const STORES = {
  // ---- master data (mutable) ----
  shops: { sync: 'mutable', indexes: [] },
  settings: { sync: 'mutable', indexes: [] },
  users: { sync: 'mutable', indexes: [] },
  device_registry: { sync: 'mutable', indexes: [] },
  products: { sync: 'mutable', indexes: ['category'] },
  ingredients: { sync: 'mutable', indexes: [] },
  suppliers: { sync: 'mutable', indexes: [] },
  customers: { sync: 'mutable', indexes: ['phone'] },
  cash_sessions: { sync: 'mutable', indexes: ['business_date'] },

  // ---- recipes: each edit is a new version (append) so history is never rewritten ----
  recipes: { sync: 'append', indexes: ['product_id'] },
  recipe_items: { sync: 'append', indexes: ['recipe_id'] },

  // ---- transactions (append-only) ----
  bills: { sync: 'append', indexes: ['business_date', 'customer_id', 'bill_no'] },
  bill_items: { sync: 'append', indexes: ['bill_id', 'business_date', 'product_id'] },
  payments: { sync: 'append', indexes: ['business_date', 'bill_id'] },
  refunds: { sync: 'append', indexes: ['business_date', 'bill_id'] },
  purchases: { sync: 'append', indexes: ['business_date', 'supplier_id'] },
  purchase_items: { sync: 'append', indexes: ['purchase_id', 'business_date', 'item_id'] },
  supplier_payments: { sync: 'append', indexes: ['business_date', 'purchase_id'] },
  inventory_movements: { sync: 'append', indexes: ['business_date', 'item_id'] },
  expenses: { sync: 'append', indexes: ['business_date'] },
  customer_ledger: { sync: 'append', indexes: ['customer_id', 'business_date'] },
  cash_movements: { sync: 'append', indexes: ['business_date'] },
  audit_logs: { sync: 'append', indexes: ['created_at'] },

  // ---- Lottery business (v2). Separate books: never mixed with Thattukada records. ----
  lottery_lots: { sync: 'append', indexes: ['business_date'] },
  lottery_sales: { sync: 'append', indexes: ['business_date', 'lot_id'] },
  lottery_adjustments: { sync: 'append', indexes: ['business_date', 'lot_id'] },
  lottery_commissions: { sync: 'append', indexes: ['business_date'] },
  lottery_prizes: { sync: 'mutable', indexes: ['business_date'] },

  // ---- Other Sales business (stationery / misc) (v2) ----
  other_products: { sync: 'mutable', indexes: [] },
  other_sales: { sync: 'append', indexes: ['business_date'] },
  other_stock_movements: { sync: 'append', indexes: ['business_date', 'product_id'] },

  // ---- running costs of the Lottery and Other Sales businesses (Thattukada keeps `expenses`) ----
  module_expenses: { sync: 'append', indexes: ['business_date', 'business'] },

  // ---- device-local ----
  meta: { sync: 'local', key: 'key', indexes: [] },
  sync_queue: { sync: 'local', key: 'key', indexes: [] },
  sync_conflicts: { sync: 'local', key: 'key', indexes: [] },
  stock_cache: { sync: 'local', indexes: [] },
  backups: { sync: 'local', indexes: [] },
};

export const SYNCED_STORES = Object.keys(STORES).filter((s) => STORES[s].sync !== 'local');
export const isAppendOnly = (store) => STORES[store]?.sync === 'append';
export const isMutable = (store) => STORES[store]?.sync === 'mutable';
export const isSynced = (store) => STORES[store] && STORES[store].sync !== 'local';
export const keyPathOf = (store) => STORES[store]?.key || 'id';

/**
 * Migrations. Each entry upgrades the IndexedDB structure from version i to i+1.
 * New stores/indexes are added in new migrations; existing ones are never dropped
 * without an explicit data-preserving step.
 */
function createMissing(db, tx) {
  for (const [name, def] of Object.entries(STORES)) {
    const os = db.objectStoreNames.contains(name)
      ? tx.objectStore(name)
      : db.createObjectStore(name, { keyPath: def.key || 'id' });
    for (const idx of def.indexes) if (!os.indexNames.contains(idx)) os.createIndex(idx, idx);
  }
}

export const MIGRATIONS = [
  // v1: initial schema — create every store and index above.
  (db, tx) => createMissing(db, tx),
  // v2: Lottery, Other Sales and module expense stores. Only creates what is missing;
  // existing stores and their records are left exactly as they are.
  (db, tx) => createMissing(db, tx),
];

export const DB_VERSION = MIGRATIONS.length;

/** Fields that are local bookkeeping and never part of the record's cloud payload. */
export const LOCAL_FIELDS = ['sync_status', 'rev', 'seed_untouched'];
