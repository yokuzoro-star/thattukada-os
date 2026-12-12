// IndexedDB storage adapter. All writes in one write() call happen in a single
// IndexedDB transaction, so a bill, its items, payments, queue entries and audit log
// are saved together or not at all.

import { DB_NAME, DB_VERSION, MIGRATIONS, STORES, keyPathOf } from './schema.js';

const req = (r) => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

export class IdbAdapter {
  constructor(name = DB_NAME) { this.name = name; this.db = null; }

  async open() {
    if (!globalThis.indexedDB) throw new Error('IndexedDB is not available in this browser');
    this.db = await new Promise((resolve, reject) => {
      const r = indexedDB.open(this.name, DB_VERSION);
      r.onupgradeneeded = (e) => {
        const db = r.result, tx = r.transaction;
        for (let v = e.oldVersion; v < DB_VERSION; v++) MIGRATIONS[v](db, tx);
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(new Error('Database upgrade blocked: close other Thattukada OS tabs'));
    });
    this.db.onversionchange = () => { this.db.close(); location.reload(); };
    return this;
  }

  close() { this.db?.close(); }

  _store(name, mode = 'readonly') { return this.db.transaction(name, mode).objectStore(name); }

  get(store, key) { return req(this._store(store).get(key)); }
  getAll(store) { return req(this._store(store).getAll()); }
  count(store) { return req(this._store(store).count()); }

  /** Inclusive range query on an index. Pass undefined bounds for open-ended. */
  getAllByIndex(store, index, lower, upper = lower) {
    let range = null;
    if (lower !== undefined && upper !== undefined) range = IDBKeyRange.bound(lower, upper);
    else if (lower !== undefined) range = IDBKeyRange.lowerBound(lower);
    else if (upper !== undefined) range = IDBKeyRange.upperBound(upper);
    return req(this._store(store).index(index).getAll(range));
  }

  /** Atomic multi-store write. ops: [{type:'put', store, value} | {type:'delete', store, key}] */
  write(ops) {
    if (!ops.length) return Promise.resolve();
    const names = [...new Set(ops.map((o) => o.store))];
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(names, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
      for (const op of ops) {
        const os = tx.objectStore(op.store);
        if (op.type === 'put') os.put(op.value);
        else if (op.type === 'delete') os.delete(op.key);
        else if (op.type === 'clear') os.clear();
      }
    });
  }

  async clear(stores = Object.keys(STORES)) {
    await this.write(stores.map((s) => ({ type: 'clear', store: s })));
  }

  keyOf(store, value) { return value[keyPathOf(store)]; }

  async destroy() {
    this.close();
    await new Promise((resolve, reject) => {
      const r = indexedDB.deleteDatabase(this.name);
      r.onsuccess = resolve; r.onerror = () => reject(r.error);
    });
  }
}
