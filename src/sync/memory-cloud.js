// In-memory cloud backend with exactly the same rules as the Supabase SQL function
// public.sync_push (supabase/migrations/001_init.sql). Used by the test suite to prove the
// sync engine's behaviour (idempotency, duplicates, conflicts, multi-device merge) without
// network access. Can also simulate an outage.

import { STORES } from '../data/schema.js';
import { nowIso } from '../core/time.js';

const strip = (d) => { const { updated_at, device_id, ...rest } = d || {}; return rest; };
const same = (a, b) => JSON.stringify(sortKeys(strip(a))) === JSON.stringify(sortKeys(strip(b)));
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}

export class MemoryCloud {
  constructor() { this.rows = new Map(); this.seq = 0; this.offline = false; this.pushCalls = 0; }

  _key(shop, table, id) { return `${shop}|${table}|${id}`; }
  _check() { if (this.offline) throw new Error('Network unavailable'); }

  async push(shopId, records) {
    this._check();
    this.pushCalls++;
    const out = [];
    for (const r of records) {
      const def = STORES[r.table];
      if (!def || def.sync === 'local' || r.data?.shop_id !== shopId) { out.push({ table: r.table, id: r.id, status: 'rejected', error: 'invalid record' }); continue; }
      const appendOnly = def.sync === 'append'; // decided by the server, never trusted from client
      const k = this._key(shopId, r.table, r.id);
      const ex = this.rows.get(k);
      if (!ex) {
        this.rows.set(k, { table: r.table, id: r.id, rev: 1, append_only: appendOnly, data: structuredClone(r.data), server_seq: ++this.seq, server_time: nowIso() });
        out.push({ table: r.table, id: r.id, status: 'inserted', rev: 1 });
      } else if (ex.append_only) {
        out.push({ table: r.table, id: r.id, status: 'duplicate', rev: ex.rev });
      } else if (ex.rev === (r.base_rev || 0)) {
        ex.rev += 1; ex.data = structuredClone(r.data); ex.server_seq = ++this.seq; ex.server_time = nowIso();
        out.push({ table: r.table, id: r.id, status: 'updated', rev: ex.rev });
      } else if (same(ex.data, r.data)) {
        out.push({ table: r.table, id: r.id, status: 'same', rev: ex.rev });
      } else {
        out.push({ table: r.table, id: r.id, status: 'conflict', rev: ex.rev, server_data: structuredClone(ex.data) });
      }
    }
    return out;
  }

  async pull(shopId, sinceSeq, limit = 500) {
    this._check();
    const rows = [...this.rows.entries()]
      .filter(([k, r]) => k.startsWith(shopId + '|') && r.server_seq > sinceSeq)
      .map(([, r]) => structuredClone(r))
      .sort((a, b) => a.server_seq - b.server_seq)
      .slice(0, limit);
    return { rows, last_seq: rows.length ? rows[rows.length - 1].server_seq : sinceSeq };
  }

  count(table) { return [...this.rows.values()].filter((r) => !table || r.table === table).length; }
}
