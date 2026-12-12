import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { newDevice, standardShop, at, P, I, cash } from './helpers.js';
import { MemoryCloud } from '../src/sync/memory-cloud.js';
import { SyncEngine } from '../src/sync/sync-engine.js';
import { createBill, createQuickSale } from '../src/domain/billing.js';
import { saveProduct } from '../src/domain/products.js';
import { joinShop, adoptShop, registerDevice } from '../src/domain/setup.js';
import { exportBackup, restoreBackup, validateBackup, toCSV, legacyToRecords } from '../src/domain/backup.js';
import { addExpense } from '../src/domain/expenses.js';
import { profitAndLoss } from '../src/domain/reports.js';

let cloud, A, syncA;
beforeEach(async () => {
  at('2026-12-12', '08:00');
  cloud = new MemoryCloud();
  A = await newDevice({ code: 'P', deviceName: 'Shop phone' });
  await standardShop(A);
  syncA = new SyncEngine(A, cloud);
});

async function joinB() {
  const B = await newDevice({ setup: false });
  await joinShop(B, A.shopId, 'Son');
  const syncB = new SyncEngine(B, cloud);
  const r = await syncB.sync();
  assert.equal(r.ok, true, r.error);
  await registerDevice(B, { deviceName: 'Home PC', deviceCode: 'D' });
  return { B, syncB };
}

test('17. offline transactions are saved locally, queued, and uploaded when back online', async () => {
  cloud.offline = true;
  const bill = await createBill(A, { cart: [{ product_id: P('chai'), qty: 2 }], payments: cash(2400) });
  const r = await syncA.sync();
  assert.equal(r.ok, false);
  assert.match(r.error, /Network unavailable/);
  let st = await syncA.status();
  assert.ok(st.pending > 0);
  assert.equal(st.last_error, 'Network unavailable');
  assert.equal((await A.get('bills', bill.id)).sync_status, 'pending');
  cloud.offline = false;
  const r2 = await syncA.sync();
  assert.equal(r2.ok, true);
  st = await syncA.status();
  assert.equal(st.pending, 0);
  assert.ok(st.last_sync_at);
  assert.equal((await A.get('bills', bill.id)).sync_status, 'synced');
  assert.equal(cloud.count('bills'), 1);
});

test('18. duplicate prevention: a retry after a lost response never duplicates a bill', async () => {
  await syncA.sync();
  const bill = await createBill(A, { cart: [{ product_id: P('vada'), qty: 1 }], payments: cash(1000) });
  // Cloud stores the upload but the response is lost (e.g. network drops).
  const realPush = cloud.push.bind(cloud);
  cloud.push = async (...args) => { await realPush(...args); throw new Error('Network unavailable'); };
  assert.equal((await syncA.sync()).ok, false);
  assert.equal(cloud.count('bills'), 1);
  cloud.push = realPush;
  const r = await syncA.sync();
  assert.equal(r.ok, true);
  assert.ok(r.pushed.duplicate >= 1);
  assert.equal(cloud.count('bills'), 1);
  assert.equal(cloud.count('payments'), 1);
  assert.equal((await A.get('bills', bill.id)).sync_status, 'synced');
  // re-sending everything again is still a no-op
  const all = await A.all('bills');
  const res = await cloud.push(A.shopId, all.map((b) => ({ table: 'bills', id: b.id, base_rev: 0, data: { ...b } })));
  assert.ok(res.every((x) => x.status === 'duplicate'));
  assert.equal(cloud.count('bills'), 1);
});

test('second device joins and receives the full shop data', async () => {
  await syncA.sync();
  const { B } = await joinB();
  assert.equal((await B.get('products', P('chai'))).price, 1200);
  assert.equal(B.stock.qty(I('milk')), 10);
  assert.equal((await B.all('device_registry')).length, 2);
});

test('20a. concurrent device sales merge: both bills kept, stock reflects both', async () => {
  await syncA.sync();
  const { B, syncB } = await joinB();
  cloud.offline = true; // both devices offline at the same time
  const a = await createBill(A, { cart: [{ product_id: P('chai'), qty: 2 }], payments: cash(2400) });
  const b = await createBill(B, { cart: [{ product_id: P('chai'), qty: 3 }], payments: [{ method: 'upi', amount: 3600 }] });
  assert.equal(a.bill_no, 'P261212-001');
  assert.equal(b.bill_no, 'D261212-001'); // device codes keep bill numbers unique offline
  cloud.offline = false;
  assert.equal((await syncA.sync()).ok, true);
  assert.equal((await syncB.sync()).ok, true);
  assert.equal((await syncA.sync()).ok, true);
  for (const dev of [A, B]) {
    assert.equal((await dev.all('bills')).length, 2);
    assert.equal(dev.stock.qty(I('milk')), 9.5); // 10 L − 5 chai × 100 ml
    const pnl = await profitAndLoss(dev, { from: '2026-12-12', to: '2026-12-12' });
    assert.equal(pnl.sales.net, 6000);
    assert.equal(pnl.cost.sales_cogs, 5 * 795);
  }
});

test('20b. simultaneous price edits are a conflict, never a silent overwrite', async () => {
  await syncA.sync();
  const { B, syncB } = await joinB();
  const chaiA = await A.get('products', P('chai'));
  const chaiB = await B.get('products', P('chai'));
  await saveProduct(A, { ...chaiA, price: 1300 });
  await saveProduct(B, { ...chaiB, price: 1500 });
  assert.equal((await syncA.sync()).ok, true);
  const rb = await syncB.sync();
  assert.equal(rb.pushed.conflict, 1);
  assert.equal((await B.get('products', P('chai'))).sync_status, 'conflict');
  assert.equal((await B.get('products', P('chai'))).price, 1500, 'local value is kept until the user decides');
  const conflicts = await syncB.conflicts();
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].remote.price, 1300);
  // User on B decides to keep B's price
  await syncB.resolveConflict(conflicts[0].key, 'mine');
  assert.equal((await syncB.sync()).ok, true);
  assert.equal((await syncA.sync()).ok, true);
  assert.equal((await A.get('products', P('chai'))).price, 1500);
  assert.equal((await B.get('products', P('chai'))).sync_status, 'synced');
  assert.equal((await syncB.status()).conflicts, 0);
});

test('20c. remote edit arriving while a local edit is unsynced becomes a conflict on pull; "theirs" takes cloud value', async () => {
  await syncA.sync();
  const { B, syncB } = await joinB();
  const milkA = await A.get('ingredients', I('milk'));
  await A.update('ingredients', { ...milkA, min_stock: 5 });
  await syncA.sync();
  const milkB = await B.get('ingredients', I('milk'));
  await B.update('ingredients', { ...milkB, min_stock: 8 });
  // Pull only (as if B's upload had not gone out yet): the newer remote revision must not
  // overwrite B's unsynced edit.
  const pulled = await syncB.pull();
  assert.equal(pulled.conflicts, 1);
  assert.equal((await B.get('ingredients', I('milk'))).min_stock, 8);
  const [c] = await syncB.conflicts();
  assert.equal(c.remote.min_stock, 5);
  const queued = (await B.all('sync_queue')).map((q) => q.key);
  assert.ok(!queued.includes(`ingredients:${I('milk')}`), 'the milk edit is parked as a conflict, not uploaded');
  await syncB.resolveConflict(c.key, 'theirs');
  assert.equal((await B.get('ingredients', I('milk'))).min_stock, 5);
});

test('a device set up separately can adopt the shop: its bills upload, starter records defer to the shop', async () => {
  await syncA.sync();
  const C = await newDevice({ code: 'C' });
  const bill = await createQuickSale(C, { amount: 5000, method: 'cash' });
  await adoptShop(C, A.shopId);
  const syncC = new SyncEngine(C, cloud);
  const r = await syncC.sync();
  assert.equal(r.ok, true, r.error);
  assert.equal((await syncC.status()).conflicts, 0);
  assert.equal((await C.get('products', P('chai'))).price, 1200, "shop's real price replaced the unpriced starter");
  await syncA.sync();
  assert.ok(await A.get('bills', bill.id));
});

test('19. backup and restore: merge adds missing records, never overwrites or duplicates', async () => {
  await createBill(A, { cart: [{ product_id: P('chai'), qty: 2 }], payments: cash(2400) });
  await addExpense(A, { category: 'Gas', amount: 9000, method: 'cash' });
  const backup = JSON.parse(JSON.stringify(await exportBackup(A)));
  assert.equal(validateBackup(backup), true);
  assert.throws(() => validateBackup({ format: 'x' }), /not a Thattukada/);

  // Restore into an empty device
  const R = await newDevice({ setup: false });
  const res = await restoreBackup(R, backup);
  assert.ok(res.added > 0);
  assert.equal((await R.all('bills')).length, 1);
  assert.equal(R.stock.qty(I('milk')), 9.8);
  const pnlA = await profitAndLoss(A, { from: '2026-12-12', to: '2026-12-12' });
  const pnlR = await profitAndLoss(R, { from: '2026-12-12', to: '2026-12-12' });
  assert.deepEqual(pnlR.sales, pnlA.sales);
  assert.equal(pnlR.operating_profit, pnlA.operating_profit);

  // Restoring the same backup again changes nothing
  const res2 = await restoreBackup(R, backup);
  assert.equal(res2.added, 0);
  assert.equal((await R.all('bills')).length, 1);

  // Restoring into the original device after more sales keeps the newer data
  await createBill(A, { cart: [{ product_id: P('vada'), qty: 1 }], payments: cash(1000) });
  await restoreBackup(A, backup);
  assert.equal((await A.all('bills')).length, 2);

  // Other shop's backup is refused
  const X = await newDevice();
  await assert.rejects(restoreBackup(X, backup), /different shop/);
});

test('CSV export is Excel-friendly and safe', () => {
  const csv = toCSV(['Name', 'Amount'], [['Chai, special', '12.00'], ['=HYPERLINK("x")', '-5.00'], ['He said "hi"', '']]);
  assert.ok(csv.startsWith('﻿'));
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines[1], '"Chai, special",12.00');
  assert.equal(lines[2], `"'=HYPERLINK(""x"")",-5.00`);
  assert.equal(lines[3], '"He said ""hi""",');
});

test('V1 prototype data converts without double counting purchases', () => {
  const recs = legacyToRecords({
    bills: [{ id: 'abc123', date: '2026-11-01T05:00:00.000Z', items: [{ name: 'Chai', qty: 2 }], total: 20, payment: 'UPI', kind: 'item' }],
    expenses: [{ id: 'e1', date: '2026-11-01T05:00:00.000Z', desc: 'Stock purchase: Milk', category: 'Ingredients / purchases', amount: 100, payment: 'Cash' },
      { id: 'e2', date: '2026-11-01T05:00:00.000Z', desc: 'Cylinder', category: 'Gas', amount: 900, payment: 'Cash' }],
  });
  assert.equal(recs.bills[0].total, 2000);
  assert.equal(recs.payments[0].method, 'upi');
  assert.equal(recs.expenses.length, 1);
  assert.equal(recs.expenses[0].amount, 90000);
});

test('sync pull catches an upload that commits late with a lower server number', async () => {
  const { B, syncB } = await joinB();
  await syncA.sync();
  // A bill from A reaches the cloud; then simulate a slower upload from another device whose
  // row became visible later but carries a LOWER server_seq than rows B has already read.
  const bill = await createBill(A, { cart: [{ product_id: P('vada'), qty: 1 }], payments: cash(1000) });
  await syncA.sync();
  await syncB.pull();
  const late = await createBill(A, { cart: [{ product_id: P('dosa'), qty: 1 }], payments: cash(3000) });
  await syncA.sync();
  const lateRow = cloud.rows.get(`${A.shopId}|bills|${late.id}`);
  lateRow.server_seq = 0.5; // sorts before everything B has seen
  assert.ok(await B.get('bills', bill.id));
  assert.equal(await B.get('bills', late.id), undefined);
  const r = await syncB.pull();
  assert.ok(await B.get('bills', late.id), 'late row was picked up because the cursor trails recent rows');
  assert.ok(r.added >= 1);
  // Once rows are older than the settle window the cursor moves forward again.
  at('2026-12-12', '08:30');
  await syncB.pull();
  assert.equal(await B.getMeta('sync_cursor'), await B.getMeta('sync_seen'), 'cursor caught up after the settle window');
});
