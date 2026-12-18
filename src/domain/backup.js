// Backup, restore and export.
//
// Restore is a MERGE: records missing on this device are added; records that already
// exist are never overwritten (append-only data is immutable; for mutable master data
// the local copy is kept and the difference is reported). Restore never deletes.

import { SYNCED_STORES, isAppendOnly } from '../data/schema.js';
import { nowIso, todayIST } from '../core/time.js';
import { uuid } from '../core/ids.js';
import { AppError } from './common.js';

export const BACKUP_FORMAT = 'thattukada-os-backup';
export const BACKUP_VERSION = 2; // v2 adds the Lottery / Other Sales stores; v1 files still restore

export async function exportBackup(repo) {
  const stores = {};
  for (const s of SYNCED_STORES) stores[s] = await repo.all(s);
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, exported_at: nowIso(), shop_id: repo.shopId, device_id: repo.deviceId, counts: Object.fromEntries(Object.entries(stores).map(([k, v]) => [k, v.length])), stores };
}

export function validateBackup(obj) {
  if (!obj || obj.format !== BACKUP_FORMAT) throw new AppError('invalid', 'This is not a Thattukada OS backup file');
  if (obj.version > BACKUP_VERSION) throw new AppError('invalid', 'Backup was made by a newer app version; update the app first');
  if (!obj.stores || typeof obj.stores !== 'object') throw new AppError('invalid', 'Backup has no data');
  for (const [s, rows] of Object.entries(obj.stores)) {
    if (!SYNCED_STORES.includes(s)) throw new AppError('invalid', `Unknown table in backup: ${s}`);
    if (!Array.isArray(rows) || rows.some((r) => !r || typeof r.id !== 'string')) throw new AppError('invalid', `Table ${s} is damaged`);
  }
  return true;
}

/**
 * Merge a backup into this device. If the device has no shop yet it adopts the backup's
 * shop. Returns { added, skipped, differing } counts.
 */
export async function restoreBackup(repo, obj) {
  validateBackup(obj);
  if (repo.shopId && obj.shop_id && repo.shopId !== obj.shop_id) {
    throw new AppError('other_shop', 'This backup belongs to a different shop than this device');
  }
  if (!repo.shopId) { repo.shopId = obj.shop_id; await repo.setMeta('shop_id', obj.shop_id); }
  const res = { added: 0, skipped: 0, differing: 0 };
  const ops = [];
  const t = nowIso();
  for (const s of SYNCED_STORES) {
    const rows = obj.stores[s] || [];
    if (!rows.length) continue;
    const existing = new Map((await repo.all(s)).map((r) => [r.id, r]));
    for (const r of rows) {
      const ex = existing.get(r.id);
      if (ex) {
        if (!isAppendOnly(s) && JSON.stringify(stripMeta(ex)) !== JSON.stringify(stripMeta(r))) res.differing++;
        else res.skipped++;
        continue;
      }
      const rec = { ...r, shop_id: repo.shopId, sync_status: 'pending' };
      ops.push({ type: 'put', store: s, value: rec });
      ops.push({ type: 'put', store: 'sync_queue', value: { key: `${s}:${r.id}`, store: s, id: r.id, queued_at: t, attempts: 0 } });
      res.added++;
    }
  }
  const auditId = uuid();
  ops.push({ type: 'put', store: 'sync_queue', value: { key: `audit_logs:${auditId}`, store: 'audit_logs', id: auditId, queued_at: t, attempts: 0 } });
  ops.push({ type: 'put', store: 'audit_logs', value: { id: auditId, shop_id: repo.shopId, action: 'backup_restored', table: null, record_id: null, summary: `Backup from ${obj.exported_at}: ${res.added} added, ${res.skipped} already present, ${res.differing} kept local version`, user: repo.user || '', device_id: repo.deviceId, created_at: t, updated_at: t, rev: 0, sync_status: 'pending' } });
  await repo.adapter.write(ops);
  await repo.rebuildStock();
  repo.emit({ restored: true });
  return res;
}

const stripMeta = (r) => { const { sync_status, rev, updated_at, device_id, ...rest } = r; return rest; };

/** Automatic local snapshot (kept in IndexedDB, last 7 days). */
export async function autoBackup(repo, { keep = 7 } = {}) {
  if (!repo.shopId) return null;
  const date = todayIST();
  const id = `auto-${date}`;
  const snap = await exportBackup(repo);
  await repo.adapter.write([{ type: 'put', store: 'backups', value: { id, date, created_at: nowIso(), size: JSON.stringify(snap).length, data: snap } }]);
  const all = (await repo.all('backups')).sort((a, b) => (a.date < b.date ? 1 : -1));
  const old = all.slice(keep);
  if (old.length) await repo.adapter.write(old.map((b) => ({ type: 'delete', store: 'backups', key: b.id })));
  await repo.setMeta('last_auto_backup', nowIso());
  return id;
}

// ---------- CSV (Excel-compatible: UTF-8 BOM, CRLF, quoted) ----------
export function toCSV(headers, rows) {
  const q = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    // Guard against spreadsheet formula injection (but keep negative numbers numeric).
    if (/^[=+@]/.test(s) || /^-(?![\d.])/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + [headers, ...rows].map((r) => r.map(q).join(',')).join('\r\n');
}

// ---------- import from the V1 prototype (localStorage) ----------
/** Convert the old prototype's localStorage JSON into new records (bills as quick sales). */
export function legacyToRecords(legacy) {
  if (!legacy || !Array.isArray(legacy.bills)) throw new AppError('invalid', 'Not a V1 prototype data file');
  const toP = (r) => Math.round(Number(r || 0) * 100);
  const date = (iso) => { const d = new Date(new Date(iso).getTime() + 330 * 60000); return d.toISOString().slice(0, 10); };
  const methods = { Cash: 'cash', UPI: 'upi', Credit: 'credit', Other: 'other' };
  const out = { bills: [], payments: [], expenses: [], notes: [] };
  for (const b of legacy.bills) {
    const id = uuid();
    const m = methods[b.payment] || 'other';
    out.bills.push({ id, bill_no: `V1-${String(b.id).slice(-6)}`, kind: 'quick', business_date: date(b.date), subtotal: toP(b.total), discount: 0, total: toP(b.total), customer_id: null, customer_name: b.customer || '', customer_phone: '', note: `Imported from V1: ${(b.items || []).map((i) => `${i.qty}×${i.name}`).join(', ')}`, operator: '', payment_summary: m, stock_override: false, completed_at: b.date, created_at: b.date });
    out.payments.push({ id: uuid(), business_date: date(b.date), bill_id: id, kind: 'sale', method: m === 'credit' ? 'other' : m, amount: toP(b.total), created_at: b.date });
    if (m === 'credit') out.notes.push(`V1 credit bill ${b.id} imported as "Other" (V1 had no customer accounts)`);
  }
  for (const e of legacy.expenses || []) {
    if (/purchase/i.test(e.category)) { out.notes.push(`Skipped V1 stock-purchase expense "${e.desc}" (would double count). Re-enter it in Purchases if needed.`); continue; }
    out.expenses.push({ id: uuid(), business_date: date(e.date), category: 'Other', description: `${e.category}: ${e.desc}`, amount: toP(e.amount), method: methods[e.payment] || 'cash', notes: 'Imported from V1', receipt_image: null, reversal_of: null, created_at: e.date });
  }
  return out;
}

export async function importLegacy(repo, legacy) {
  const recs = legacyToRecords(legacy);
  const u = repo.uow();
  for (const s of ['bills', 'payments', 'expenses']) for (const r of recs[s]) u.insert(s, r);
  u.audit('legacy_import', null, null, `Imported V1 prototype data: ${recs.bills.length} bills, ${recs.expenses.length} expenses. ${recs.notes.length} note(s).`);
  await u.commit();
  return recs;
}
