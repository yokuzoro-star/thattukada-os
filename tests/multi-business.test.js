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

// ------------------------------------------------------------------ Task 2: Lottery
import { MemoryCloud } from '../src/sync/memory-cloud.js';
import { SyncEngine } from '../src/sync/sync-engine.js';
import { joinShop, registerDevice } from '../src/domain/setup.js';
import {
  receiveLot, lotStock, sellLottery, reverseLotterySale, adjustLotteryStock, recordCommission,
  reverseCommission, savePrize, duplicateTickets, lotterySummary,
} from '../src/domain/lottery.js';

const LOT = { business_date: '2026-12-18', lottery_name: 'Karunya', draw_date: '2026-12-20', series: 'KA', qty: 10, unit_cost: 3200, unit_price: 4000, supplier: 'Test agent' };
const numbersOk = (obj) => {
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'number') assert.ok(Number.isFinite(v), `${k} is ${v}`);
    else if (v && typeof v === 'object' && !Array.isArray(v)) numbersOk(v);
  }
};

test('selling lottery tickets reduces stock and totals gross sales', async () => {
  const repo = await newDevice();
  const lot = await receiveLot(repo, LOT);
  const s1 = await sellLottery(repo, { lot_id: lot.id, qty: 3, method: 'cash' });
  assert.equal(s1.business, 'lottery');
  assert.match(s1.sale_no, /^LA261218-001$/);
  await sellLottery(repo, { lot_id: lot.id, qty: 2, method: 'upi' });
  assert.equal((await lotStock(repo)).get(lot.id).available, 5);
  const s = await lotterySummary(repo, DAY);
  assert.equal(s.gross_sales, 20000);
  assert.equal(s.purchase_cost, 16000);
  assert.equal(s.ticket_margin, 4000);
  assert.deepEqual(s.by_method, { cash: 12000, upi: 8000, other: 0 });
  assert.equal(s.sale_count, 2);
});

test('overselling is refused until an adjustment adds stock', async () => {
  const repo = await newDevice();
  const lot = await receiveLot(repo, LOT);
  await assert.rejects(sellLottery(repo, { lot_id: lot.id, qty: 11, method: 'cash' }), (e) => e.code === 'oversell');
  await adjustLotteryStock(repo, { lot_id: lot.id, qty: 1, type: 'correction', reason: 'Agent gave one extra' });
  const sale = await sellLottery(repo, { lot_id: lot.id, qty: 11, method: 'cash' });
  assert.equal(sale.total, 44000);
  assert.equal((await lotStock(repo)).get(lot.id).available, 0);
  await assert.rejects(adjustLotteryStock(repo, { lot_id: lot.id, qty: -1, type: 'damaged', reason: 'torn' }), (e) => e.code === 'oversell');
});

test('a duplicate ticket number is refused, and allowed again after reversal', async () => {
  const repo = await newDevice();
  const lot = await receiveLot(repo, LOT);
  const first = await sellLottery(repo, { lot_id: lot.id, qty: 1, method: 'cash', ticket_refs: ['ka 123456'] });
  assert.deepEqual(first.ticket_refs, ['KA 123456']);
  await assert.rejects(sellLottery(repo, { lot_id: lot.id, qty: 1, method: 'cash', ticket_refs: ['KA 123456'] }), (e) => e.code === 'duplicate_ticket');
  const rev = await reverseLotterySale(repo, first.id, 'Customer returned it');
  assert.equal(rev.qty, -1);
  assert.equal(rev.total, -4000);
  await assert.rejects(reverseLotterySale(repo, first.id, 'again'), /Already reversed/);
  await sellLottery(repo, { lot_id: lot.id, qty: 1, method: 'cash', ticket_refs: ['KA 123456'] });
  assert.equal((await lotStock(repo)).get(lot.id).available, 9);
  assert.deepEqual(await duplicateTickets(repo), []);
});

test('two offline devices selling the same lot add up, and duplicates are reported', async () => {
  const cloud = new MemoryCloud();
  const A = await newDevice({ code: 'A' });
  const syncA = new SyncEngine(A, cloud);
  const lot = await receiveLot(A, LOT);
  assert.equal((await syncA.sync()).ok, true);
  const B = await newDevice({ setup: false });
  await joinShop(B, A.shopId, 'Father');
  const syncB = new SyncEngine(B, cloud);
  assert.equal((await syncB.sync()).ok, true);
  await registerDevice(B, { deviceName: 'Father phone', deviceCode: 'B' });
  cloud.offline = true;
  await sellLottery(A, { lot_id: lot.id, qty: 4, method: 'cash', ticket_refs: ['X1'] });
  const sb = await sellLottery(B, { lot_id: lot.id, qty: 4, method: 'upi', ticket_refs: ['X1'] });
  assert.match(sb.sale_no, /^LB/);
  cloud.offline = false;
  for (const s of [syncA, syncB, syncA]) assert.equal((await s.sync()).ok, true);
  for (const R of [A, B]) {
    assert.equal((await lotStock(R)).get(lot.id).available, 2);
    const d = await duplicateTickets(R);
    assert.equal(d.length, 1);
    assert.equal(d[0].ticket, 'X1');
    assert.equal(d[0].sales.length, 2);
  }
  assert.equal(cloud.count('lottery_sales'), 2);
});

test('commission: percent, per-ticket and missing rate', async () => {
  const repo = await newDevice();
  const a = await receiveLot(repo, { ...LOT, commission_type: 'percent', commission_value: 500 });
  const b = await receiveLot(repo, { ...LOT, series: 'KB', commission_type: 'per_ticket', commission_value: 100 });
  const c = await receiveLot(repo, { ...LOT, series: 'KC' });
  assert.equal(c.commission_type, 'none');
  assert.equal(c.commission_value, null);
  for (const l of [a, b, c]) await sellLottery(repo, { lot_id: l.id, qty: 2, method: 'cash' });
  let s = await lotterySummary(repo, DAY);
  assert.equal(s.commission_estimate, 400 + 200);
  assert.deepEqual(s.rate_missing_lots.map((l) => l.id), [c.id]);
  const byLot = new Map(s.by_lot.map((r) => [r.lot.id, r]));
  assert.deepEqual([byLot.get(a.id).qty, byLot.get(a.id).gross, byLot.get(a.id).estimate], [2, 8000, 400]);
  assert.equal(byLot.get(b.id).estimate, 200);
  assert.equal(byLot.get(c.id).estimate, null);
  const rec = await recordCommission(repo, { business_date: '2026-12-18', amount: 250, method: 'cash' });
  s = await lotterySummary(repo, DAY);
  assert.equal(s.commission_received, 250);
  assert.equal(s.commission_outstanding, 350);
  numbersOk(s);
  await reverseCommission(repo, rec.id, 'wrong amount');
  assert.equal((await lotterySummary(repo, DAY)).commission_received, 0);
  await assert.rejects(receiveLot(repo, { ...LOT, commission_type: 'percent', commission_value: 0 }), (e) => e.code === 'invalid');
  await assert.rejects(receiveLot(repo, { ...LOT, unit_price: 0 }), (e) => e.code === 'invalid');
});

test('net lottery earnings never include gross ticket sales', async () => {
  const repo = await newDevice();
  const lot = await receiveLot(repo, LOT);
  await sellLottery(repo, { lot_id: lot.id, qty: 5, method: 'cash' });
  await recordCommission(repo, { business_date: '2026-12-18', amount: 300, method: 'upi', kind: 'prize_commission' });
  await adjustLotteryStock(repo, { lot_id: lot.id, qty: -1, type: 'unsold_expired', reason: 'Draw over' });
  await adjustLotteryStock(repo, { lot_id: lot.id, qty: -2, type: 'returned_to_agent', reason: 'Returned before draw' });
  await addModuleExpense(repo, { business: 'lottery', business_date: '2026-12-18', category: 'Transport', amount: 500, method: 'cash' });
  const s = await lotterySummary(repo, DAY);
  assert.equal(s.gross_sales, 20000);
  assert.equal(s.unsold_loss, 3200);
  assert.equal(s.expenses, 500);
  assert.equal(s.net_earnings, 4000 + 300 - 3200 - 500);
  assert.equal(s.tickets.closing, 2);
});

test('lottery ticket opening and closing stock across days', async () => {
  const repo = await newDevice();
  at('2026-12-17', '09:00');
  const lot = await receiveLot(repo, { ...LOT, business_date: '2026-12-17' });
  await sellLottery(repo, { lot_id: lot.id, qty: 3, method: 'cash', business_date: '2026-12-17' });
  at('2026-12-18', '09:00');
  await sellLottery(repo, { lot_id: lot.id, qty: 2, method: 'cash' });
  const t = (await lotterySummary(repo, DAY)).tickets;
  assert.deepEqual(t, { opening: 7, received: 0, sold: 2, adjusted: 0, closing: 5 });
});

test('prizes are kept apart from sales and earnings', async () => {
  const repo = await newDevice();
  const lot = await receiveLot(repo, LOT);
  await sellLottery(repo, { lot_id: lot.id, qty: 1, method: 'cash' });
  const before = (await lotterySummary(repo, DAY)).net_earnings;
  const p = await savePrize(repo, { business_date: '2026-12-18', ticket_ref: 'KA 111111', lottery_name: 'Karunya', amount: 5000, status: 'pending' });
  await savePrize(repo, { business_date: '2026-12-18', ticket_ref: 'KA 222222', lottery_name: 'Karunya', amount: 1000, status: 'paid', paid_date: '2026-12-18' });
  await assert.rejects(savePrize(repo, { ...p, status: 'paid', paid_date: null }), (e) => e.code === 'invalid');
  const s = await lotterySummary(repo, DAY);
  assert.deepEqual(s.prizes, { pending_count: 1, pending_amount: 5000, paid_amount: 1000 });
  assert.equal(s.net_earnings, before);
});

// ------------------------------------------------------------------ Task 3: Other Sales
import { saveOtherProduct, otherStock, sellOther, reverseOtherSale, addOtherStock, lowStockOther, otherSummary, OTHER_CATEGORIES } from '../src/domain/other-sales.js';

async function stationery(repo) {
  const pen = await saveOtherProduct(repo, { name: 'Pen', category: 'Pens', purchase_price: 600, selling_price: 1000, track_stock: true, low_stock_level: 5 });
  const book = await saveOtherProduct(repo, { name: 'Notebook', category: 'Notebooks', purchase_price: null, selling_price: 4000 });
  await addOtherStock(repo, { product_id: pen.id, qty: 10, type: 'opening', unit_cost: 600, business_date: '2026-12-18' });
  return { pen, book };
}

test('other sales: price required, stock tracked, profit estimated', async () => {
  const repo = await newDevice();
  assert.deepEqual(OTHER_CATEGORIES, ['Pens', 'Pencils', 'Notebooks', 'Erasers', 'Other stationery', 'Miscellaneous']);
  const { pen, book } = await stationery(repo);
  const eraser = await saveOtherProduct(repo, { name: 'Eraser', category: 'Erasers' });
  assert.equal(eraser.selling_price, null);
  await assert.rejects(sellOther(repo, { items: [{ product_id: eraser.id, qty: 1 }], method: 'cash' }), (e) => e.code === 'no_price');
  const sale = await sellOther(repo, { items: [{ product_id: pen.id, qty: 3 }, { product_id: book.id, qty: 1 }], method: 'cash' });
  assert.equal(sale.business, 'other');
  assert.match(sale.sale_no, /^OA261218-001$/);
  assert.equal(sale.total, 7000);
  const s = await otherSummary(repo, DAY);
  assert.equal(s.revenue, 7000);
  assert.equal(s.cost, 1800);
  assert.equal(s.gross_profit, 5200);
  assert.equal(s.cost_missing_lines, 1);
  assert.equal((await otherStock(repo)).get(pen.id), 7);
  assert.equal((await otherStock(repo)).has(book.id), false);
});

test('other sales: overselling a tracked product is refused unless allowed', async () => {
  const repo = await newDevice();
  const { pen } = await stationery(repo);
  await sellOther(repo, { items: [{ product_id: pen.id, qty: 3 }], method: 'cash' });
  await assert.rejects(sellOther(repo, { items: [{ product_id: pen.id, qty: 8 }], method: 'upi' }), (e) => e.code === 'oversell');
  await sellOther(repo, { items: [{ product_id: pen.id, qty: 8 }], method: 'upi', allowNegative: true });
  assert.equal((await otherStock(repo)).get(pen.id), -1);
});

test('other sales: reversal restores stock and revenue', async () => {
  const repo = await newDevice();
  const { pen, book } = await stationery(repo);
  const sale = await sellOther(repo, { items: [{ product_id: pen.id, qty: 3 }, { product_id: book.id, qty: 1 }], method: 'cash' });
  await reverseOtherSale(repo, sale.id, 'Wrong item');
  const s = await otherSummary(repo, DAY);
  assert.equal(s.revenue, 0);
  assert.equal(s.gross_profit, 0);
  assert.equal(s.sale_count, 1);
  assert.equal((await otherStock(repo)).get(pen.id), 10);
  await assert.rejects(reverseOtherSale(repo, sale.id, 'again'), /Already reversed/);
});

test('other sales: low stock alert lists tracked products only', async () => {
  const repo = await newDevice();
  const { pen } = await stationery(repo);
  assert.deepEqual(await lowStockOther(repo), []);
  await sellOther(repo, { items: [{ product_id: pen.id, qty: 6 }], method: 'cash' });
  const low = await lowStockOther(repo);
  assert.equal(low.length, 1);
  assert.equal(low[0].product.id, pen.id);
  assert.equal(low[0].qty, 4);
});

test('other sales: purchases add stock and count as money paid, not cost of sales', async () => {
  const repo = await newDevice();
  const { pen } = await stationery(repo);
  await addOtherStock(repo, { product_id: pen.id, qty: 20, type: 'purchase', unit_cost: 600, amount: 12000, method: 'upi', business_date: '2026-12-18' });
  await assert.rejects(addOtherStock(repo, { product_id: pen.id, qty: 5, type: 'purchase', amount: 0, method: 'cash' }), (e) => e.code === 'invalid');
  assert.equal((await otherStock(repo)).get(pen.id), 30);
  const s = await otherSummary(repo, DAY);
  assert.equal(s.purchases_paid, 12000);
  assert.equal(s.cost, 0);
  await addModuleExpense(repo, { business: 'other', business_date: '2026-12-18', category: 'Bags', amount: 200, method: 'cash' });
  assert.equal((await otherSummary(repo, DAY)).net, -200);
});

// ------------------------------------------------------------------ Task 4: combined overview
import { standardShop, P } from './helpers.js';
import { createBill } from '../src/domain/billing.js';
import { addExpense } from '../src/domain/expenses.js';
import { profitAndLoss, dashboard } from '../src/domain/reports.js';
import { overview } from '../src/domain/overview.js';

async function threeBusinesses(repo) {
  await standardShop(repo);
  await createBill(repo, { cart: [{ product_id: P('chai'), qty: 2 }], payments: [{ method: 'cash', amount: 2400 }] });
  await addExpense(repo, { category: 'Gas', amount: 1000, method: 'cash', business_date: '2026-12-18' });
}

test('Thattukada figures are identical with and without the other businesses', async () => {
  const repo = await newDevice();
  await threeBusinesses(repo);
  const strip = (x) => JSON.parse(JSON.stringify(x));
  const pnl = strip(await profitAndLoss(repo, DAY));
  const dash = strip(await dashboard(repo, DAY));
  const lot = await receiveLot(repo, LOT);
  await sellLottery(repo, { lot_id: lot.id, qty: 2, method: 'cash' });
  const { pen } = await stationery(repo);
  await sellOther(repo, { items: [{ product_id: pen.id, qty: 1 }], method: 'upi' });
  await addModuleExpense(repo, { business: 'lottery', business_date: '2026-12-18', category: 'Transport', amount: 500, method: 'cash' });
  assert.deepEqual(strip(await profitAndLoss(repo, DAY)), pnl);
  assert.deepEqual(strip(await dashboard(repo, DAY)), dash);
});

test('overview combines results but never adds lottery gross sales', async () => {
  const repo = await newDevice();
  await threeBusinesses(repo);
  const lot = await receiveLot(repo, LOT);
  await sellLottery(repo, { lot_id: lot.id, qty: 2, method: 'cash' });
  await recordCommission(repo, { business_date: '2026-12-18', amount: 100, method: 'cash' });
  const { pen } = await stationery(repo);
  await sellOther(repo, { items: [{ product_id: pen.id, qty: 1 }], method: 'upi' });
  const o = await overview(repo, DAY);
  const pnl = await profitAndLoss(repo, DAY);
  assert.equal(o.thattukada.net_sales, pnl.sales.net);
  assert.equal(o.thattukada.operating_profit, pnl.operating_profit);
  assert.equal(o.lottery.gross_sales, 8000);
  assert.equal(o.lottery.net_earnings, 1600 + 100);
  assert.equal(o.other.revenue, 1000);
  assert.equal(o.combined.result, o.thattukada.operating_profit + o.lottery.net_earnings + o.other.net);
  // A zero-margin lottery sale adds gross ticket sales but no result.
  const flat = await receiveLot(repo, { ...LOT, series: 'ZZ', unit_cost: 4000 });
  await sellLottery(repo, { lot_id: flat.id, qty: 3, method: 'cash' });
  const o2 = await overview(repo, DAY);
  assert.equal(o2.lottery.gross_sales, 8000 + 12000);
  assert.equal(o2.combined.result, o.combined.result);
});

test('overview reports cash and UPI per business and combined', async () => {
  const repo = await newDevice();
  await threeBusinesses(repo);
  const lot = await receiveLot(repo, LOT);
  await sellLottery(repo, { lot_id: lot.id, qty: 1, method: 'upi' });
  await recordCommission(repo, { business_date: '2026-12-18', amount: 100, method: 'cash' });
  const { pen } = await stationery(repo);
  await sellOther(repo, { items: [{ product_id: pen.id, qty: 2 }], method: 'cash' });
  const o = await overview(repo, DAY);
  assert.equal(o.thattukada.cash, 2400);
  assert.deepEqual([o.lottery.cash, o.lottery.upi], [100, 4000]);
  assert.deepEqual([o.other.cash, o.other.upi], [2000, 0]);
  assert.equal(o.combined.cash, 2400 + 100 + 2000);
  assert.equal(o.combined.upi, o.thattukada.upi + 4000);
  assert.deepEqual(o.combined.expenses, { thattukada: 1000, lottery: 0, other: 0, total: 1000 });
});

// ------------------------------------------------------------------ Task 5: cloud allow-list
import { readFileSync } from 'node:fs';

test('SQL table_kind lists exactly the synced stores with matching kinds', () => {
  const sql = ['001_init.sql', '002_multi_business.sql'].map((f) => readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), 'utf8')).join('\n');
  const defs = [...sql.matchAll(/function public\.table_kind\(p_table text\)[\s\S]*?\$\$;/g)];
  assert.ok(defs.length >= 2, 'table_kind redefined in 002');
  const last = defs[defs.length - 1][0];
  const lists = [...last.matchAll(/in \(([\s\S]*?)\) then '(mutable|append)'/g)];
  const parsed = Object.fromEntries(lists.map((m) => [m[2], m[1].match(/'([a-z_]+)'/g).map((x) => x.slice(1, -1)).sort()]));
  const want = (kind) => Object.keys(STORES).filter((s) => STORES[s].sync === kind).sort();
  assert.deepEqual(parsed.mutable, want('mutable'));
  assert.deepEqual(parsed.append, want('append'));
});

// ------------------------------------------------------------------ Task 9: offline shell
import { readdirSync, existsSync } from 'node:fs';

test('service worker caches every app file and only files that exist', () => {
  const root = new URL('../', import.meta.url);
  const sw = readFileSync(new URL('sw.js', root), 'utf8');
  const shell = [...sw.match(/const SHELL = \[([\s\S]*?)\];/)[1].matchAll(/'\.\/([^']*)'/g)].map((m) => m[1]).filter(Boolean);
  for (const f of shell) assert.ok(existsSync(new URL(f, root)), `SHELL lists missing file ${f}`);
  const walk = (dir) => readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(`${dir}${d.name}/`) : [`${dir}${d.name}`]));
  const missing = walk('src/').filter((f) => f.endsWith('.js') && !shell.includes(f) && !['src/sync/memory-cloud.js', 'src/data/memory-adapter.js'].includes(f)); // test-only helpers
  assert.deepEqual(missing, []);
  const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
  assert.ok(sw.includes(`const VERSION = 'v${pkg.version}'`), 'sw.js VERSION must match package.json');
});

test('after an old version skipped lottery records, the one-time reset downloads them', async () => {
  const cloud = new MemoryCloud();
  const A = await newDevice({ code: 'A' });
  const syncA = new SyncEngine(A, cloud);
  assert.equal((await syncA.sync()).ok, true);
  const B = await newDevice({ setup: false });
  await joinShop(B, A.shopId, 'PC');
  const syncB = new SyncEngine(B, cloud);
  assert.equal((await syncB.sync()).ok, true);
  await registerDevice(B, { deviceName: 'PC', deviceCode: 'B' });
  await B.setMeta('upgrade_v2_repull', null);
  const lot = await receiveLot(A, LOT);
  await sellLottery(A, { lot_id: lot.id, qty: 2, method: 'cash' });
  assert.equal((await syncA.sync()).ok, true);
  await B.setMeta('sync_cursor', 1e9); // an old app read past these rows without saving them
  assert.equal((await syncB.sync()).ok, true);
  assert.equal(await B.count('lottery_sales'), 0);
  assert.deepEqual(await runUpgrades(B), { repull: true });
  assert.equal((await syncB.sync()).ok, true);
  assert.equal(await B.count('lottery_sales'), 1);
  assert.equal((await lotStock(B)).get(lot.id).available, 8);
});
