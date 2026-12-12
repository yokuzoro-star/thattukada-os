// Offline-first synchronisation engine (backend-agnostic).
//
// 1. Every local write puts an entry in sync_queue (same transaction as the record).
// 2. push(): uploads queued records in batches. The cloud answers per record:
//      inserted / updated / duplicate / same  -> record marked synced, queue entry removed
//      conflict -> record parked in sync_conflicts for an explicit human decision
//      rejected / network error -> stays queued, retried later (nothing is lost)
//    Append-only records (bills, payments…) are insert-if-absent in the cloud, so a retry
//    after a lost response can never create a duplicate bill.
// 3. pull(): downloads everything changed since the last cursor and merges it. A remote
//    change to a mutable record that this device has also changed offline becomes a
//    conflict instead of silently overwriting either side.

import { Repo } from '../data/repo.js';
import { isAppendOnly, isSynced } from '../data/schema.js';
import { nowIso, now } from '../core/time.js';

/** How far the saved pull cursor trails the newest rows (see pull()). */
export const PULL_SETTLE_MS = 5 * 60 * 1000;
import { uuid } from '../core/ids.js';

const BATCH = 200;

export class SyncEngine {
  constructor(repo, cloud) {
    this.repo = repo;
    this.cloud = cloud;
    this.running = null;
    this.listeners = new Set();
  }

  onStatus(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  async _emit() { const s = await this.status(); for (const fn of this.listeners) fn(s); }

  async status() {
    const [pending, conflicts, last, err, lastAttempt] = await Promise.all([
      this.repo.count('sync_queue'), this.repo.count('sync_conflicts'),
      this.repo.getMeta('last_sync_at'), this.repo.getMeta('last_sync_error'), this.repo.getMeta('last_sync_attempt'),
    ]);
    return { configured: !!this.cloud, pending, conflicts, last_sync_at: last || null, last_error: err || null, last_attempt: lastAttempt || null, running: !!this.running };
  }

  /** push + pull. Concurrent calls share one run. */
  sync() {
    if (!this.cloud) return Promise.resolve({ ok: false, error: 'Cloud sync is not configured' });
    if (!this.running) {
      this.running = (async () => {
        await this.repo.setMeta('last_sync_attempt', nowIso());
        try {
          const pushed = await this.push();
          const pulled = await this.pull();
          // Pull can turn up nothing new to push, but a record edited during the run is re-queued.
          await this.repo.setMeta('last_sync_at', nowIso());
          await this.repo.setMeta('last_sync_error', null);
          return { ok: true, pushed, pulled };
        } catch (e) {
          await this.repo.setMeta('last_sync_error', String(e.message || e));
          return { ok: false, error: String(e.message || e) };
        } finally {
          this.running = null;
          this._emit();
        }
      })();
      this._emit();
    }
    return this.running;
  }

  async push() {
    const repo = this.repo;
    const stats = { sent: 0, inserted: 0, updated: 0, duplicate: 0, conflict: 0, rejected: 0 };
    const queue = (await repo.all('sync_queue')).sort((a, b) => (a.queued_at < b.queued_at ? -1 : 1));
    for (let i = 0; i < queue.length; i += BATCH) {
      const batch = queue.slice(i, i + BATCH);
      const sent = [];
      const drop = [];
      for (const q of batch) {
        const rec = await repo.get(q.store, q.id);
        if (!rec || !isSynced(q.store)) { drop.push({ type: 'delete', store: 'sync_queue', key: q.key }); continue; }
        sent.push({ q, rec, payload: { table: q.store, id: rec.id, base_rev: rec.rev || 0, append_only: isAppendOnly(q.store), data: Repo.payload(rec) } });
      }
      if (drop.length) await repo.adapter.write(drop);
      if (!sent.length) continue;
      const results = await this.cloud.push(repo.shopId, sent.map((s) => s.payload)); // throws on network error -> stays queued
      stats.sent += sent.length;
      const byKey = new Map(results.map((r) => [`${r.table}:${r.id}`, r]));
      const ops = [];
      for (const s of sent) {
        const r = byKey.get(s.q.key);
        const current = await repo.get(s.q.store, s.rec.id); // may have been edited meanwhile
        if (!r || r.status === 'rejected') {
          stats.rejected++;
          ops.push({ type: 'put', store: 'sync_queue', value: { ...s.q, attempts: (s.q.attempts || 0) + 1, last_error: r?.error || 'no response' } });
          continue;
        }
        if (r.status === 'conflict') {
          if (current.seed_untouched) { // untouched starter record: the shop's real data wins
            ops.push({ type: 'put', store: s.q.store, value: { ...r.server_data, rev: r.rev, sync_status: 'synced' } });
            ops.push({ type: 'delete', store: 'sync_queue', key: s.q.key });
            continue;
          }
          stats.conflict++;
          ops.push({ type: 'put', store: s.q.store, value: { ...current, sync_status: 'conflict' } });
          ops.push({ type: 'put', store: 'sync_conflicts', value: { key: s.q.key, store: s.q.store, id: s.rec.id, local: Repo.payload(current), remote: r.server_data, remote_rev: r.rev, detected_at: nowIso() } });
          ops.push({ type: 'delete', store: 'sync_queue', key: s.q.key });
          continue;
        }
        stats[r.status === 'same' ? 'duplicate' : r.status] = (stats[r.status === 'same' ? 'duplicate' : r.status] || 0) + 1;
        const changedMeanwhile = current.updated_at !== s.rec.updated_at;
        ops.push({ type: 'put', store: s.q.store, value: { ...current, rev: r.rev, sync_status: changedMeanwhile ? 'pending' : 'synced' } });
        if (!changedMeanwhile) ops.push({ type: 'delete', store: 'sync_queue', key: s.q.key });
      }
      await repo.adapter.write(ops);
    }
    return stats;
  }

  async pull() {
    const repo = this.repo;
    // The saved cursor trails the newest rows by PULL_SETTLE_MS. Server sequence numbers are
    // handed out when a write starts, not when it commits, so a slow upload can become visible
    // with a number below rows we have already read. Re-reading the last few minutes is
    // harmless (rows we already hold are skipped) and catches such late arrivals.
    const saved = (await repo.getMeta('sync_cursor')) || 0;
    const horizon = now() - PULL_SETTLE_MS;
    const seen = (await repo.getMeta('sync_seen')) || 0; // highest row number ever read (for stats only)
    let cursor = saved, safe = saved, settled = true, maxSeen = seen;
    const stats = { received: 0, added: 0, updated: 0, conflicts: 0 };
    for (;;) {
      const { rows, last_seq } = await this.cloud.pull(repo.shopId, cursor, 500);
      for (const row of rows) {
        if (settled) {
          if (!row.server_time || Date.parse(row.server_time) <= horizon) safe = row.server_seq;
          else settled = false;
        }
        if (row.server_seq > seen) stats.received++;
        if (row.server_seq > maxSeen) maxSeen = row.server_seq;
        const store = row.table || row.table_name;
        if (!isSynced(store)) continue;
        const local = await repo.get(store, row.id);
        const incoming = { ...row.data, rev: row.rev, sync_status: 'synced' };
        if (!local) { await repo.putRemote(store, incoming, { exists: null }); stats.added++; continue; }
        if (isAppendOnly(store)) {
          // Immutable: only confirm our own upload if a response was lost.
          if (local.sync_status !== 'synced') { await repo.adapter.write([{ type: 'put', store, value: { ...local, rev: row.rev, sync_status: 'synced' } }, { type: 'delete', store: 'sync_queue', key: `${store}:${row.id}` }]); }
          continue;
        }
        if (row.rev <= (local.rev || 0)) continue; // we already have this revision (or newer)
        if (local.sync_status === 'synced' || local.seed_untouched) {
          await repo.putRemote(store, incoming, { exists: local });
          await repo.adapter.write([{ type: 'delete', store: 'sync_queue', key: `${store}:${row.id}` }]);
          stats.updated++;
          continue;
        }
        // Local unsynced edit AND a newer remote edit: explicit conflict.
        stats.conflicts++;
        await repo.adapter.write([
          { type: 'put', store, value: { ...local, sync_status: 'conflict' } },
          { type: 'put', store: 'sync_conflicts', value: { key: `${store}:${row.id}`, store, id: row.id, local: Repo.payload(local), remote: row.data, remote_rev: row.rev, detected_at: nowIso() } },
          { type: 'delete', store: 'sync_queue', key: `${store}:${row.id}` },
        ]);
      }
      cursor = last_seq;
      await repo.setMeta('sync_cursor', safe);
      await repo.setMeta('sync_seen', maxSeen);
      if (rows.length < 500) break;
    }
    if (stats.added || stats.updated) repo.emit({ remote: true });
    return stats;
  }

  async conflicts() { return this.repo.all('sync_conflicts'); }

  /** choice: 'mine' keeps this device's version (re-uploaded on top of the remote one), 'theirs' takes the cloud version. */
  async resolveConflict(key, choice) {
    const repo = this.repo;
    const c = await repo.adapter.get('sync_conflicts', key);
    if (!c) return;
    const ops = [{ type: 'delete', store: 'sync_conflicts', key }];
    if (choice === 'mine') {
      ops.push({ type: 'put', store: c.store, value: { ...c.local, rev: c.remote_rev, sync_status: 'pending', updated_at: nowIso() } });
      ops.push({ type: 'put', store: 'sync_queue', value: { key, store: c.store, id: c.id, queued_at: nowIso(), attempts: 0 } });
    } else if (choice === 'theirs') {
      ops.push({ type: 'put', store: c.store, value: { ...c.remote, rev: c.remote_rev, sync_status: 'synced' } });
    } else throw new Error('choice must be mine or theirs');
    const t = nowIso();
    const auditId = uuid();
    ops.push({ type: 'put', store: 'sync_queue', value: { key: `audit_logs:${auditId}`, store: 'audit_logs', id: auditId, queued_at: t, attempts: 0 } });
    ops.push({ type: 'put', store: 'audit_logs', value: { id: auditId, shop_id: repo.shopId, action: 'sync_conflict_resolved', table: c.store, record_id: c.id, summary: `Kept ${choice === 'mine' ? "this device's" : "the cloud's"} version of ${c.store} ${c.local?.name || c.id}`, user: repo.user || '', device_id: repo.deviceId, created_at: t, updated_at: t, rev: 0, sync_status: 'pending' } });
    await repo.adapter.write(ops);
    repo.emit({ stores: [c.store] });
    this._emit();
  }
}
