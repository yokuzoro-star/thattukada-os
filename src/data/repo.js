// Repository / data-access layer. The rest of the app talks only to this class, never to
// IndexedDB directly, so the storage engine (IndexedDB, memory) and the cloud backend
// (Supabase today) can be swapped without touching business logic.
//
// Writes go through a Unit of Work: domain code collects inserts/updates and an audit
// entry, then commit() persists records + sync-queue entries + audit log + stock-cache
// updates in ONE atomic storage transaction.

import { uuid } from '../core/ids.js';
import { nowIso } from '../core/time.js';
import { STORES, isAppendOnly, isMutable, isSynced, LOCAL_FIELDS } from './schema.js';
import { StockCache, deltasFor } from './stock-cache.js';

export class Repo {
  constructor(adapter) {
    this.adapter = adapter;
    this.stock = new StockCache();
    this.deviceId = null;
    this.shopId = null;
    this.user = null; // display name of the current operator (for audit logs)
    this.listeners = new Set();
  }

  async init() {
    await this.adapter.open();
    this.deviceId = await this.getMeta('device_id');
    if (!this.deviceId) { this.deviceId = uuid(); await this.setMeta('device_id', this.deviceId); }
    this.shopId = await this.getMeta('shop_id');
    this.user = await this.getMeta('current_user');
    if ((await this.getMeta('stock_cache_version')) !== 1) await this.rebuildStock();
    else this.stock.load(await this.adapter.getAll('stock_cache'));
    return this;
  }

  // ---------- meta (device-local key/value) ----------
  async getMeta(key) { return (await this.adapter.get('meta', key))?.value; }
  async setMeta(key, value) { await this.adapter.write([{ type: 'put', store: 'meta', value: { key, value } }]); }

  // ---------- reads ----------
  get(store, id) { return this.adapter.get(store, id); }
  all(store) { return this.adapter.getAll(store); }
  count(store) { return this.adapter.count(store); }
  byIndex(store, index, lower, upper = lower) { return this.adapter.getAllByIndex(store, index, lower, upper); }
  /** Records whose business_date falls in an inclusive range. */
  byDate(store, range) { return this.adapter.getAllByIndex(store, 'business_date', range.from, range.to); }

  // ---------- writes ----------
  uow() { return new UnitOfWork(this); }

  /** Shortcut for a single-record write with audit. */
  async insert(store, rec, audit) { const u = this.uow(); const r = u.insert(store, rec); if (audit) u.audit(audit.action, store, r.id, audit.summary); await u.commit(); return r; }
  async update(store, rec, audit) { const u = this.uow(); const r = u.update(store, rec); if (audit) u.audit(audit.action, store, r.id, audit.summary); await u.commit(); return r; }

  async rebuildStock() {
    const rows = await this.stock.rebuild(this.adapter);
    await this.adapter.write([{ type: 'clear', store: 'stock_cache' }, ...rows.map((value) => ({ type: 'put', store: 'stock_cache', value }))]);
    await this.setMeta('stock_cache_version', 1);
  }

  /**
   * Store a record that came from the cloud (sync pull) or a restore. It is not queued
   * for upload again. Returns false if an identical append-only record already exists.
   * Stock cache is updated only for records that are new on this device.
   */
  async putRemote(store, rec, { exists } = {}) {
    const existing = exists ?? (await this.adapter.get(store, rec.id));
    const ops = [{ type: 'put', store, value: rec }];
    if (!existing && isAppendOnly(store)) {
      const rows = this.stock.apply(deltasFor(store, rec));
      for (const value of rows) ops.push({ type: 'put', store: 'stock_cache', value });
    }
    await this.adapter.write(ops);
    this.emit({ store, remote: true });
    return !existing;
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(evt) { for (const fn of this.listeners) { try { fn(evt); } catch (e) { console.error(e); } } }

  /** The record as it is sent to the cloud (without device-local bookkeeping fields). */
  static payload(rec) {
    const out = { ...rec };
    for (const f of LOCAL_FIELDS) delete out[f];
    return out;
  }
}

export class UnitOfWork {
  constructor(repo) { this.repo = repo; this.ops = []; this.records = []; this.audits = []; }

  _stamp(store, rec, isNew) {
    const t = nowIso();
    const r = { ...rec };
    if (isNew) {
      r.id = r.id || uuid();
      r.created_at = r.created_at || t;
      r.rev = 0;
    }
    r.shop_id = this.repo.shopId;
    r.updated_at = t;
    r.device_id = this.repo.deviceId;
    if (isSynced(store)) r.sync_status = 'pending';
    delete r.seed_untouched; // any local edit makes a seed record "ours"
    return r;
  }

  /** Insert a new record (append-only or mutable). */
  insert(store, rec) {
    if (!STORES[store]) throw new Error('Unknown store ' + store);
    const r = this._stamp(store, rec, true);
    if (rec.seed_untouched) r.seed_untouched = true;
    this.ops.push({ type: 'put', store, value: r });
    this.records.push({ store, rec: r, isNew: true });
    return r;
  }

  /** Update a mutable record. Append-only records can never be modified. */
  update(store, rec) {
    if (isAppendOnly(store)) throw new Error(`${store} is append-only; record a reversal instead of editing`);
    if (!isMutable(store)) throw new Error('Not a mutable store: ' + store);
    if (!rec.id) throw new Error('update() needs an existing record');
    const r = this._stamp(store, rec, false);
    if (r.rev === undefined) r.rev = 0;
    this.ops.push({ type: 'put', store, value: r });
    this.records.push({ store, rec: r, isNew: false });
    return r;
  }

  audit(action, table, recordId, summary) {
    this.audits.push({ action, table, record_id: recordId, summary: String(summary || '') });
  }

  async commit() {
    const repo = this.repo;
    const ops = [...this.ops];
    const t = nowIso();
    for (const a of this.audits) {
      const r = this._stamp('audit_logs', { ...a, user: repo.user || '' }, true);
      ops.push({ type: 'put', store: 'audit_logs', value: r });
      this.records.push({ store: 'audit_logs', rec: r, isNew: true });
    }
    // Queue every synced record. Key = store:id, so several edits of the same mutable
    // record before a sync collapse into one upload of the latest state.
    for (const { store, rec } of this.records) {
      if (!isSynced(store)) continue;
      ops.push({ type: 'put', store: 'sync_queue', value: { key: `${store}:${rec.id}`, store, id: rec.id, queued_at: t, attempts: 0 } });
    }
    // Stock cache follows ledger inserts, in the same transaction.
    const deltas = [];
    for (const { store, rec, isNew } of this.records) if (isNew) deltas.push(...deltasFor(store, rec));
    const before = new Map(deltas.map((d) => [d.item_id, repo.stock.row(d.item_id)]));
    const rows = repo.stock.apply(deltas);
    for (const value of rows) ops.push({ type: 'put', store: 'stock_cache', value });
    try {
      await repo.adapter.write(ops);
    } catch (e) {
      for (const [id, row] of before) repo.stock.map.set(id, row); // roll back cache
      throw e;
    }
    repo.emit({ stores: [...new Set(this.records.map((r) => r.store))] });
    return this.records.map((r) => r.rec);
  }
}
