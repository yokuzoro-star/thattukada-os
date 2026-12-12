import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { newDevice, standardShop, at, P, I, cash } from './helpers.js';
import { createBill, createQuickSale, billDetail, cancelBill, refundBill, receiptText } from '../src/domain/billing.js';
import { saveRecipe, saveProduct, costRecipe, getRecipe } from '../src/domain/products.js';
import { recordRepayment, customerBalance, balances } from '../src/domain/customers.js';
import { getSettings, indexBy } from '../src/domain/common.js';
import { setPin, verifyPin } from '../src/domain/auth.js';

let repo;
beforeEach(async () => { at('2026-12-12', '08:00'); repo = await newDevice(); await standardShop(repo); });

test('1. individual product billing creates bill, item and payment', async () => {
  const bill = await createBill(repo, { cart: [{ product_id: P('vada'), qty: 1 }], payments: cash(1000) });
  assert.equal(bill.total, 1000);
  assert.equal(bill.kind, 'items');
  assert.match(bill.bill_no, /^A261212-001$/);
  const d = await billDetail(repo, bill.id);
  assert.equal(d.items.length, 1);
  assert.equal(d.items[0].name, 'Vada');
  assert.equal(d.items[0].line_total, 1000);
  assert.equal(d.payments.length, 1);
  assert.equal(d.status, 'completed');
  const second = await createBill(repo, { cart: [{ product_id: P('vada'), qty: 1 }], payments: cash(1000) });
  assert.equal(second.bill_no, 'A261212-002');
});

test('2. multiple quantities multiply price and recipe', async () => {
  const bill = await createBill(repo, { cart: [{ product_id: P('chai'), qty: 3 }, { product_id: P('dosa'), qty: 2 }], payments: cash(3 * 1200 + 2 * 3000) });
  assert.equal(bill.subtotal, 9600);
  const d = await billDetail(repo, bill.id);
  const chai = d.items.find((i) => i.name === 'Chai');
  assert.equal(chai.qty, 3);
  assert.equal(chai.line_total, 3600);
  assert.equal(chai.cost_per_unit, 795);
  assert.equal(chai.cost_total, 2385);
});

test('3. quick-total sale is unitemised and does not touch stock', async () => {
  const milkBefore = repo.stock.qty(I('milk'));
  const bill = await createQuickSale(repo, { amount: 15000, method: 'upi' });
  assert.equal(bill.kind, 'quick');
  assert.equal(bill.total, 15000);
  const d = await billDetail(repo, bill.id);
  assert.equal(d.items.length, 0);
  assert.equal(repo.stock.qty(I('milk')), milkBefore);
});

test('4. cash payment and 5. UPI payment are recorded by method', async () => {
  const b1 = await createBill(repo, { cart: [{ product_id: P('chai'), qty: 1 }], payments: cash(1200) });
  const b2 = await createBill(repo, { cart: [{ product_id: P('chai'), qty: 1 }], payments: [{ method: 'upi', amount: 1200 }] });
  assert.equal((await billDetail(repo, b1.id)).payments[0].method, 'cash');
  assert.equal((await billDetail(repo, b2.id)).payments[0].method, 'upi');
  await assert.rejects(createBill(repo, { cart: [{ product_id: P('chai'), qty: 1 }], payments: cash(1000) }), /must equal the bill total/);
});

test('6. split payment cash + UPI must add up to the total', async () => {
  const bill = await createBill(repo, { cart: [{ product_id: P('dosa'), qty: 2 }], payments: [{ method: 'cash', amount: 2500 }, { method: 'upi', amount: 3500 }] });
  const d = await billDetail(repo, bill.id);
  assert.deepEqual(d.payments.map((p) => [p.method, p.amount]).sort(), [['cash', 2500], ['upi', 3500]]);
  assert.equal(bill.payment_summary, 'cash+upi');
});

test('7. credit sale and partial repayment: repayment is not revenue', async () => {
  await assert.rejects(createBill(repo, { cart: [{ product_id: P('dosa'), qty: 1 }], payments: [{ method: 'credit', amount: 3000 }] }), /needs a customer/);
  const bill = await createBill(repo, { cart: [{ product_id: P('dosa'), qty: 2 }], payments: [{ method: 'cash', amount: 1000 }, { method: 'credit', amount: 5000 }], customer: { name: 'Suresh', phone: '9800000000' } });
  const cust = bill.customer_id;
  assert.equal(await customerBalance(repo, cust), 5000);
  await recordRepayment(repo, { customer_id: cust, amount: 2000, method: 'upi' });
  assert.equal(await customerBalance(repo, cust), 3000);
  await assert.rejects(recordRepayment(repo, { customer_id: cust, amount: 5000, method: 'cash' }), /owes only/);
  const b = (await balances(repo)).get(cust);
  assert.equal(b.credit_total, 5000);
  assert.equal(b.paid_total, 2000);
  // Same customer is reused, not duplicated
  await createBill(repo, { cart: [{ product_id: P('vada'), qty: 1 }], payments: [{ method: 'credit', amount: 1000 }], customer: { name: 'suresh', phone: '9800000000' } });
  assert.equal((await repo.all('customers')).length, 1);
  assert.equal(await customerBalance(repo, cust), 4000);
});

test('8. ingredient deduction follows the recipe × quantity', async () => {
  assert.equal(repo.stock.qty(I('milk')), 10);
  await createBill(repo, { cart: [{ product_id: P('chai'), qty: 4 }], payments: cash(4800) });
  assert.equal(repo.stock.qty(I('milk')), 9.6);
  assert.equal(repo.stock.qty(I('tea-powder')), 0.98);
  assert.equal(repo.stock.qty(I('sugar')), 1.96);
  // value moves at average cost: 10 L @ ₹55 -> 9.6 L = ₹528
  assert.equal(Math.round(repo.stock.value(I('milk'))), 52800);
  // the cache equals a full rebuild from the ledger
  const before = repo.stock.qty(I('milk'));
  await repo.rebuildStock();
  assert.equal(repo.stock.qty(I('milk')), before);
});

test('negative stock is blocked unless an override is authorised, and the override is audited', async () => {
  await assert.rejects(createBill(repo, { cart: [{ product_id: P('chai'), qty: 101 }], payments: cash(121200) }), (e) => e.code === 'negative_stock' && e.details[0].name === 'Milk');
  const bill = await createBill(repo, { cart: [{ product_id: P('chai'), qty: 101 }], payments: cash(121200), override_stock: true });
  assert.equal(bill.stock_override, true);
  assert.ok(repo.stock.qty(I('milk')) < 0);
  const logs = await repo.all('audit_logs');
  assert.ok(logs.some((l) => l.action === 'stock_override' && l.record_id === bill.id));
});

test('recipe change does not rewrite historical bill costs', async () => {
  const b1 = await createBill(repo, { cart: [{ product_id: P('chai'), qty: 1 }], payments: cash(1200) });
  await saveRecipe(repo, P('chai'), [{ ingredient_id: I('milk'), qty: 150, unit: 'ml' }, { ingredient_id: I('tea-powder'), qty: 5, unit: 'g' }]);
  const b2 = await createBill(repo, { cart: [{ product_id: P('chai'), qty: 1 }], payments: cash(1200) });
  const i1 = (await billDetail(repo, b1.id)).items[0], i2 = (await billDetail(repo, b2.id)).items[0];
  assert.equal(i1.cost_per_unit, 795);
  assert.equal(i2.cost_per_unit, 0.15 * 5500 + 200);
  assert.notEqual(i1.recipe_id, i2.recipe_id);
  assert.equal(i1.recipe_snapshot.length, 3);
  // price change also leaves history alone
  const chai = await repo.get('products', P('chai'));
  await saveProduct(repo, { ...chai, price: 1500 });
  assert.equal((await billDetail(repo, b1.id)).items[0].unit_price, 1200);
});

test('recipe costing shows cost, contribution and margin', async () => {
  const chai = await repo.get('products', P('chai'));
  const r = await getRecipe(repo, chai.recipe_id);
  const c = costRecipe(chai, r, indexBy(await repo.all('ingredients')), repo.stock);
  assert.equal(c.cost, 795);
  assert.equal(c.contribution, 405);
  assert.equal(Math.round(c.margin_pct * 100) / 100, 33.75);
  assert.equal(c.complete, true);
});

test('12a. full cancellation reverses payments and credit, optionally restocks', async () => {
  const bill = await createBill(repo, { cart: [{ product_id: P('chai'), qty: 2 }], payments: [{ method: 'cash', amount: 1400 }, { method: 'credit', amount: 1000 }], customer: { name: 'Biju' } });
  assert.equal(repo.stock.qty(I('milk')), 9.8);
  await assert.rejects(cancelBill(repo, bill.id, { reason: 'mistake' }), /owner approval/);
  await cancelBill(repo, bill.id, { reason: 'Entered by mistake', restock: true, authorized: true });
  const d = await billDetail(repo, bill.id);
  assert.equal(d.status, 'cancelled');
  assert.equal(d.refundable, 0);
  const net = d.payments.reduce((s, p) => s + p.amount, 0);
  assert.equal(net, 0);
  assert.equal(await customerBalance(repo, bill.customer_id), 0);
  assert.equal(repo.stock.qty(I('milk')), 10);
  await assert.rejects(cancelBill(repo, bill.id, { reason: 'again', authorized: true }), /already cancelled/);
  // original bill is still there, unmodified
  assert.equal((await repo.get('bills', bill.id)).total, 2400);
});

test('12b. partial refund, then cancel never refunds more than the bill', async () => {
  const bill = await createBill(repo, { cart: [{ product_id: P('dosa'), qty: 2 }], payments: [{ method: 'upi', amount: 6000 }] });
  await refundBill(repo, bill.id, { amount: 1000, method: 'cash', reason: 'Cold dosa', authorized: true });
  let d = await billDetail(repo, bill.id);
  assert.equal(d.status, 'part-refunded');
  assert.equal(d.refundable, 5000);
  await assert.rejects(refundBill(repo, bill.id, { amount: 6000, method: 'cash', reason: 'x', authorized: true }), /At most/);
  await cancelBill(repo, bill.id, { reason: 'Customer left', authorized: true });
  d = await billDetail(repo, bill.id);
  assert.equal(d.refunded, 6000);
  assert.equal(d.payments.reduce((s, p) => s + p.amount, 0), 0);
});

test('discount needs owner approval; PIN is verified from a salted hash', async () => {
  await assert.rejects(createBill(repo, { cart: [{ product_id: P('dosa'), qty: 1 }], discount: 500, payments: cash(2500) }), /owner approval/);
  const b = await createBill(repo, { cart: [{ product_id: P('dosa'), qty: 1 }], discount: 500, payments: cash(2500), discount_authorized: true });
  assert.equal(b.total, 2500);
  await setPin(repo, '4321');
  const s = await getSettings(repo);
  assert.notEqual(s.pin_hash, '4321');
  assert.equal(await verifyPin(repo, '4321'), true);
  assert.equal(await verifyPin(repo, '1111'), false);
});

test('products without a price cannot be billed; append-only records cannot be edited', async () => {
  await assert.rejects(createBill(repo, { cart: [{ product_id: P('appam'), qty: 1 }], payments: cash(100) }), /Set a selling price/);
  const bill = await createBill(repo, { cart: [{ product_id: P('vada'), qty: 1 }], payments: cash(1000) });
  assert.throws(() => repo.uow().update('bills', { ...bill, total: 1 }), /append-only/);
});

test('receipt text contains bill number, lines and total', async () => {
  const bill = await createBill(repo, { cart: [{ product_id: P('chai'), qty: 2 }], payments: cash(2400) });
  const txt = receiptText(await billDetail(repo, bill.id), await getSettings(repo));
  assert.match(txt, /A261212-001/);
  assert.match(txt, /2 x Chai/);
  assert.match(txt, /TOTAL\s+₹24/);
});
