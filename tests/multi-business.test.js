// Multi-business expansion: Lottery, Other Sales, module expenses, overview.
// All prices and amounts here are TEST values, not the shop's real ones.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { newDevice, at } from './helpers.js';
import { STORES, MIGRATIONS, DB_VERSION, SYNCED_STORES, isAppendOnly, isMutable } from '../src/data/schema.js';
import { addModuleExpense, reverseModuleExpense, moduleExpenses } from '../src/domain/module-expenses.js';
import { exportBackup, restoreBackup, validateBackup } from '../src/domain/backup.js';
import { runUpgrades } from '../src/domain/upgrade.js';

const DAY = { from: '2026-12-18', to: '2026-12-18' };
const NEW_STORES = {
  lottery_lots: 'append', lottery_sales: 'append', lottery_adjustments: 'append', lottery_commissions: 'append',
  lottery_prizes: 'mutable', other_products: 'mutable', other_sales: 'append', other_stock_movements: 'append', module_expenses: 'append',
};

beforeEach(() => { at('2026-12-18', '09:00'); });

// ------------------------------------------------------------------ Task 1
test('schema v2 has the nine new stores with the right sync kinds', () => {
  assert.equal(DB_VERSION, 2);
  for (const [name, kind] of Object.entries(NEW_STORES)) {
    assert.equal(STORES[name]?.sync, kind, name);
    assert.ok(SYNCED_STORES.includes(name), name);
  }
  assert.equal(isAppendOnly('lottery_sales'), true);
  assert.equal(isMutable('lottery_prizes'), true);
  assert.equal(isMutable('other_products'), true);
});

function fakeDb() {
  const stores = new Map();
  const created = [];
  const mk = (name) => ({ indexNames: { list: new Set(), contains(n) { return this.list.has(n); } }, createIndex(n) { this.indexNames.list.add(n); } });
  const db = {
    objectStoreNames: { contains: (n) => stores.has(n) },
    createObjectStore(n) { const s = mk(n); stores.set(n, s); created.push(n); return s; },
  };
  const tx = { objectStore: (n) => stores.get(n) };
  return { db, tx, created, stores };
}

test('v2 migration on a v1 database keeps existing stores and adds only the new ones', () => {
  const { db, tx, created, stores } = fakeDb();
  // Simulate a v1 database: only the stores that existed before this change.
  const v1 = Object.keys(STORES).filter((s) => !(s in NEW_STORES));
  for (const s of v1) { const os = db.createObjectStore(s); for (const i of STORES[s].indexes) os.createIndex(i); }
  created.length = 0;
  const billsBefore = stores.get('bills');
  MIGRATIONS[1](db, tx);
  assert.deepEqual(created.sort(), Object.keys(NEW_STORES).sort());
  assert.equal(stores.get('bills'), billsBefore);
  assert.ok(stores.get('lottery_sales').indexNames.contains('lot_id'));
  assert.ok(stores.get('module_expenses').indexNames.contains('business'));
});

test('module expenses stay out of Thattukada expenses and can be reversed', async () => {
  const repo = await newDevice();
  const e = await addModuleExpense(repo, { business: 'lottery', business_date: '2026-12-18', category: 'Transport', description: 'Agent trip', amount: 5000, method: 'cash' });
  assert.equal(e.business, 'lottery');
  assert.equal((await repo.all('expenses')).length, 0);
  assert.equal((await moduleExpenses(repo, 'lottery', DAY)).total, 5000);
  assert.equal((await moduleExpenses(repo, 'other', DAY)).total, 0);
  await reverseModuleExpense(repo, e.id, 'Entered twice');
  assert.equal((await moduleExpenses(repo, 'lottery', DAY)).total, 0);
  await assert.rejects(reverseModuleExpense(repo, e.id, 'again'), /Already reversed/);
  await assert.rejects(addModuleExpense(repo, { business: 'thattukada', business_date: '2026-12-18', category: 'x', amount: 100, method: 'cash' }), (err) => err.code === 'invalid');
  await assert.rejects(addModuleExpense(repo, { business: 'other', business_date: '2026-12-18', category: 'x', amount: 0, method: 'cash' }), (err) => err.code === 'invalid');
});

test('backup round-trip includes new stores; v1 backup still restores; newer version rejected', async () => {
  const A = await newDevice();
  await addModuleExpense(A, { business: 'other', business_date: '2026-12-18', category: 'Packaging', amount: 1200, method: 'upi' });
  const b = await exportBackup(A);
  assert.equal(b.version, 2);
  assert.equal(b.counts.module_expenses, 1);
  const B = await newDevice({ setup: false });
  await restoreBackup(B, JSON.parse(JSON.stringify(b)));
  assert.equal((await moduleExpenses(B, 'other', DAY)).total, 1200);
  assert.equal(validateBackup({ format: 'thattukada-os-backup', version: 1, stores: { expenses: [] } }), true);
  assert.throws(() => validateBackup({ format: 'thattukada-os-backup', version: 3, stores: {} }), /newer app version/);
});

test('runUpgrades resets the pull cursor once and keeps every record', async () => {
  const repo = await newDevice();
  await repo.setMeta('sync_cursor', 42);
  await addModuleExpense(repo, { business: 'lottery', business_date: '2026-12-18', category: 'Tea', amount: 300, method: 'cash' });
  const before = await exportBackup(repo);
  assert.deepEqual(await runUpgrades(repo), { repull: true });
  assert.equal(await repo.getMeta('sync_cursor'), 0);
  assert.deepEqual((await exportBackup(repo)).counts, before.counts);
  await repo.setMeta('sync_cursor', 7);
  assert.deepEqual(await runUpgrades(repo), { repull: false });
  assert.equal(await repo.getMeta('sync_cursor'), 7);
});
