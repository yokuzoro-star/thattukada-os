// In-memory storage adapter with the same interface and semantics as IdbAdapter.
// Used by the Node test suite. Values are deep-cloned on the way in and out, matching
// IndexedDB's structured-clone behaviour so tests catch accidental shared mutation.

import { STORES, keyPathOf } from './schema.js';

const clone = (v) => (v === undefined ? undefined : structuredClone(v));

export class MemoryAdapter {
  constructor() { this.data = {}; }
  async open() { for (const s of Object.keys(STORES)) this.data[s] = new Map(); return this; }
  close() {}

  async get(store, key) { return clone(this.data[store].get(key)); }
  async getAll(store) { return [...this.data[store].values()].map(clone).sort(byKey(store)); }
  async count(store) { return this.data[store].size; }

  async getAllByIndex(store, index, lower, upper = lower) {
    return [...this.data[store].values()]
      .filter((v) => v[index] !== undefined && v[index] !== null
        && (lower === undefined || v[index] >= lower) && (upper === undefined || v[index] <= upper))
      .sort((a, b) => (a[index] < b[index] ? -1 : a[index] > b[index] ? 1 : byKey(store)(a, b)))
      .map(clone);
  }

  async write(ops) {
    // Validate first so a failing op leaves nothing half-written (atomicity).
    for (const op of ops) if (!this.data[op.store]) throw new Error('Unknown store ' + op.store);
    for (const op of ops) {
      const m = this.data[op.store];
      if (op.type === 'put') m.set(op.value[keyPathOf(op.store)], clone(op.value));
      else if (op.type === 'delete') m.delete(op.key);
      else if (op.type === 'clear') m.clear();
    }
  }

  async clear(stores = Object.keys(STORES)) { for (const s of stores) this.data[s].clear(); }
  keyOf(store, value) { return value[keyPathOf(store)]; }
  async destroy() { this.data = {}; }
}

function byKey(store) {
  const k = keyPathOf(store);
  return (a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0);
}
