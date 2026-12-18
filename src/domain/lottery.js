// Lottery business: ticket stock, sales, commission, prizes and the earnings report.
//
// Accounting rules (owner earns both ways):
//   ticket margin        = Σ sold qty × (selling price − purchase cost)   (purchase discount)
//   commission received  = Σ lottery_commissions (actual money from the agent)
//   unsold loss          = cost of tickets that expired unsold or were damaged
//   net earnings         = ticket margin + commission received − unsold loss − lottery expenses
// Gross ticket sales and ticket purchase cost are shown on their own lines and are NEVER
// income. Estimated commission (from the rate the owner entered on a lot) is shown next to
// the received amount, not added in. Prize payouts are listed apart and never enter earnings.
//
// Stock is never stored as a number: per lot it is received + adjustments − sales, all
// append-only, so two devices selling the same lot simply add up after sync.

import { todayIST, fmtDate } from '../core/time.js';
import { sum, fmtMoney } from '../core/money.js';
import { AppError, requireText, requireDate, requireMethod, requirePositiveInt, indexBy } from './common.js';
import { nextDocNo } from './docno.js';
import { moduleExpenses, MODULE_METHODS } from './module-expenses.js';

export const COMMISSION_TYPES = { none: 'No separate commission', percent: '% of ticket sales', per_ticket: '₹ per ticket sold' };
export const ADJUSTMENT_TYPES = {
  returned_to_agent: 'Returned to agent (cost recovered)',
  unsold_expired: 'Unsold after draw (cost lost)',
  damaged: 'Damaged / lost (cost lost)',
  correction: 'Count correction',
};
const LOSS_TYPES = ['unsold_expired', 'damaged'];
export const COMMISSION_KINDS = { sales_commission: 'Sales commission', prize_commission: 'Prize commission', other: 'Other' };

/** "ka  123456 " -> "KA 123456"; empty entries dropped; duplicates within one sale merged. */
export function normalizeRefs(refs) {
  const list = (Array.isArray(refs) ? refs : String(refs || '').split(/[\n,]/))
    .map((r) => String(r).trim().replace(/\s+/g, ' ').toUpperCase()).filter(Boolean);
  return [...new Set(list)];
}

function paise(v, what, { allowZero = false } = {}) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || (!allowZero && n === 0)) throw new AppError('invalid', `${what} must be a valid amount`);
  return n;
}

function commissionFields(type = 'none', value = null) {
  if (!COMMISSION_TYPES[type]) throw new AppError('invalid', 'Unknown commission type');
  if (type === 'none') return { commission_type: 'none', commission_value: null };
  const v = Number(value);
  if (type === 'percent' && !(Number.isInteger(v) && v >= 1 && v <= 10000)) throw new AppError('invalid', 'Commission % must be between 0.01 and 100');
  if (type === 'per_ticket' && !(Number.isInteger(v) && v > 0)) throw new AppError('invalid', 'Commission per ticket must be above ₹0');
  return { commission_type: type, commission_value: v };
}

export async function receiveLot(repo, input) {
  const rec = {
    business: 'lottery',
    business_date: requireDate(input.business_date || todayIST(), 'Date received'),
    lottery_name: requireText(input.lottery_name, 'Lottery name'),
    draw_date: input.draw_date ? requireDate(input.draw_date, 'Draw date') : null,
    series: String(input.series || '').trim().toUpperCase(),
    ticket_from: String(input.ticket_from || '').trim(),
    ticket_to: String(input.ticket_to || '').trim(),
    ticket_list: String(input.ticket_list || '').trim(),
    qty: requirePositiveInt(input.qty, 'Number of tickets'),
    unit_cost: paise(input.unit_cost, 'Purchase cost per ticket', { allowZero: true }),
    unit_price: paise(input.unit_price, 'Selling price per ticket'),
    supplier: String(input.supplier || '').trim(),
    ...commissionFields(input.commission_type, input.commission_value),
    note: String(input.note || '').trim(),
  };
  return repo.insert('lottery_lots', rec, { action: 'lottery_lot_received', summary: `${rec.qty} × ${rec.lottery_name} ${rec.series} (draw ${rec.draw_date ? fmtDate(rec.draw_date) : '?'}) at ${fmtMoney(rec.unit_cost)} cost / ${fmtMoney(rec.unit_price)} price` });
}

const lotLabel = (l) => `${l.lottery_name}${l.series ? ' ' + l.series : ''}${l.draw_date ? ' · draw ' + fmtDate(l.draw_date) : ''}`;

/** Map lot_id -> { lot, received, sold, adjusted, available }. */
export async function lotStock(repo) {
  const [lots, sales, adjs] = await Promise.all([repo.all('lottery_lots'), repo.all('lottery_sales'), repo.all('lottery_adjustments')]);
  const m = new Map(lots.map((lot) => [lot.id, { lot, received: lot.qty, sold: 0, adjusted: 0, available: lot.qty }]));
  for (const s of sales) { const r = m.get(s.lot_id); if (r) r.sold += s.qty; }
  for (const a of adjs) { const r = m.get(a.lot_id); if (r) r.adjusted += a.qty; }
  for (const r of m.values()) r.available = r.received + r.adjusted - r.sold;
  return m;
}

/** Ticket numbers of sales that are still standing (not reversed, not reversals). */
function activeSales(sales) {
  const reversed = new Set(sales.filter((s) => s.reversal_of).map((s) => s.reversal_of));
  return sales.filter((s) => !s.reversal_of && !reversed.has(s.id));
}

export async function sellLottery(repo, input) {
  const stock = await lotStock(repo);
  const row = stock.get(input.lot_id);
  if (!row) throw new AppError('not_found', 'Ticket lot not found');
  const lot = row.lot;
  const qty = requirePositiveInt(input.qty, 'Number of tickets');
  const method = requireMethod(input.method || 'cash', MODULE_METHODS);
  const date = requireDate(input.business_date || todayIST());
  const refs = normalizeRefs(input.ticket_refs);
  if (refs.length > qty) throw new AppError('invalid', `${refs.length} ticket numbers entered for ${qty} ticket(s)`);
  if (qty > row.available) throw new AppError('oversell', `Only ${row.available} ticket(s) of ${lotLabel(lot)} in stock. Record a stock adjustment first if you really have more.`);
  if (refs.length) {
    const sold = new Set(activeSales(await repo.all('lottery_sales')).flatMap((s) => s.ticket_refs || []));
    const dup = refs.filter((r) => sold.has(r));
    if (dup.length) throw new AppError('duplicate_ticket', `Already sold: ${dup.join(', ')}`);
  }
  const rec = {
    business: 'lottery', business_date: date, sale_no: await nextDocNo(repo, 'lottery_sales', 'L', date),
    lot_id: lot.id, lottery_name: lot.lottery_name, draw_date: lot.draw_date, series: lot.series,
    qty, unit_price: lot.unit_price, unit_cost: lot.unit_cost, total: qty * lot.unit_price, method, ticket_refs: refs, reversal_of: null,
  };
  return repo.insert('lottery_sales', rec, { action: 'lottery_sale', summary: `${rec.sale_no}: ${qty} × ${lotLabel(lot)} ${fmtMoney(rec.total)} (${method})${refs.length ? ' — ' + refs.join(', ') : ''}` });
}

export async function reverseLotterySale(repo, saleId, reason) {
  const s = await repo.get('lottery_sales', saleId);
  if (!s) throw new AppError('not_found', 'Sale not found');
  if (s.reversal_of) throw new AppError('invalid', 'This entry is itself a reversal');
  if ((await repo.all('lottery_sales')).some((x) => x.reversal_of === saleId)) throw new AppError('invalid', 'Already reversed');
  const why = requireText(reason, 'Reason');
  const rec = { ...s, business_date: todayIST(), sale_no: `${s.sale_no}-R`, qty: -s.qty, total: -s.total, reversal_of: s.id, reason: why };
  for (const k of ['id', 'created_at', 'updated_at', 'rev', 'sync_status', 'device_id', 'shop_id']) delete rec[k];
  return repo.insert('lottery_sales', rec, { action: 'lottery_sale_reversed', summary: `${s.sale_no} reversed (${s.qty} ticket(s), ${fmtMoney(s.total)}) — ${why}` });
}

export async function adjustLotteryStock(repo, input) {
  const type = input.type;
  if (!ADJUSTMENT_TYPES[type]) throw new AppError('invalid', 'Choose what happened to the tickets');
  const qty = Number(input.qty);
  if (!Number.isInteger(qty) || qty === 0) throw new AppError('invalid', 'Number of tickets must be a whole number (not 0)');
  if (type !== 'correction' && qty > 0) throw new AppError('invalid', 'Returned, unsold or damaged tickets reduce stock: enter a negative number');
  const row = (await lotStock(repo)).get(input.lot_id);
  if (!row) throw new AppError('not_found', 'Ticket lot not found');
  if (qty < 0 && row.available + qty < 0) throw new AppError('oversell', `Only ${row.available} ticket(s) left in this lot`);
  const lot = row.lot;
  const rec = {
    business: 'lottery', business_date: requireDate(input.business_date || todayIST()), lot_id: lot.id, qty, type,
    unit_cost: lot.unit_cost, loss: LOSS_TYPES.includes(type) ? -qty * lot.unit_cost : 0, reason: requireText(input.reason, 'Reason'),
  };
  return repo.insert('lottery_adjustments', rec, { action: 'lottery_stock_adjusted', summary: `${lotLabel(lot)}: ${qty > 0 ? '+' : ''}${qty} (${ADJUSTMENT_TYPES[type]}) — ${rec.reason}` });
}

export async function recordCommission(repo, input) {
  const kind = input.kind || 'sales_commission';
  if (!COMMISSION_KINDS[kind]) throw new AppError('invalid', 'Unknown commission kind');
  const rec = {
    business: 'lottery', business_date: requireDate(input.business_date || todayIST()),
    amount: paise(input.amount, 'Commission amount'), method: requireMethod(input.method || 'cash', MODULE_METHODS), kind,
    lot_id: input.lot_id || null, draw_date: input.draw_date || null, note: String(input.note || '').trim(), reversal_of: null,
  };
  return repo.insert('lottery_commissions', rec, { action: 'lottery_commission_received', summary: `${COMMISSION_KINDS[kind]} received ${fmtMoney(rec.amount)} (${rec.method})` });
}

export async function reverseCommission(repo, id, reason) {
  const c = await repo.get('lottery_commissions', id);
  if (!c) throw new AppError('not_found', 'Entry not found');
  if (c.reversal_of) throw new AppError('invalid', 'This entry is itself a reversal');
  if ((await repo.all('lottery_commissions')).some((x) => x.reversal_of === id)) throw new AppError('invalid', 'Already reversed');
  const why = requireText(reason, 'Reason');
  return repo.insert('lottery_commissions', { business: 'lottery', business_date: todayIST(), amount: -c.amount, method: c.method, kind: c.kind, lot_id: c.lot_id, draw_date: c.draw_date, note: why, reversal_of: c.id },
    { action: 'lottery_commission_reversed', summary: `${COMMISSION_KINDS[c.kind]} ${fmtMoney(c.amount)} reversed — ${why}` });
}

/** Insert (no id) or update a prize payout record. */
export async function savePrize(repo, input) {
  const status = input.status || 'pending';
  if (!['pending', 'paid'].includes(status)) throw new AppError('invalid', 'Status must be Pending or Paid');
  const rec = {
    ...input, business: 'lottery', business_date: requireDate(input.business_date || todayIST()),
    ticket_ref: normalizeRefs([requireText(input.ticket_ref, 'Ticket number')])[0], lottery_name: String(input.lottery_name || '').trim(),
    draw_date: input.draw_date || null, amount: paise(input.amount, 'Prize amount'), status,
    paid_date: status === 'paid' ? requireDate(input.paid_date, 'Paid date') : null, note: String(input.note || '').trim(),
  };
  const audit = { action: 'lottery_prize_saved', summary: `Prize ${rec.ticket_ref} ${fmtMoney(rec.amount)} — ${status}` };
  return input.id ? repo.update('lottery_prizes', rec, audit) : repo.insert('lottery_prizes', rec, audit);
}

/** Ticket numbers that appear in two or more standing sales (e.g. sold on two devices offline). */
export async function duplicateTickets(repo) {
  const m = new Map();
  for (const s of activeSales(await repo.all('lottery_sales'))) for (const r of s.ticket_refs || []) {
    if (!m.has(r)) m.set(r, []);
    m.get(r).push(s);
  }
  return [...m.entries()].filter(([, list]) => list.length > 1).map(([ticket, sales]) => ({ ticket, sales }));
}

/** Every lottery figure for a date range, from stored records only. */
export async function lotterySummary(repo, range) {
  const [lots, allSales, allAdj, commissions, prizes, exp] = await Promise.all([
    repo.all('lottery_lots'), repo.all('lottery_sales'), repo.all('lottery_adjustments'),
    repo.byDate('lottery_commissions', range), repo.all('lottery_prizes'), moduleExpenses(repo, 'lottery', range),
  ]);
  const lotById = indexBy(lots);
  const inR = (r) => r.business_date >= range.from && r.business_date <= range.to;
  const before = (r) => r.business_date < range.from;
  const sales = allSales.filter(inR);
  const adj = allAdj.filter(inR);

  const gross = sum(sales, (s) => s.total);
  const purchaseCost = sum(sales, (s) => s.qty * s.unit_cost);
  const byMethod = { cash: 0, upi: 0, other: 0 };
  for (const s of sales) byMethod[s.method] = (byMethod[s.method] || 0) + s.total;

  let estimate = 0, hasRate = false;
  const missing = [];
  const perLot = new Map();
  for (const s of sales) {
    const p = perLot.get(s.lot_id) || { qty: 0, gross: 0, cost: 0 };
    p.qty += s.qty; p.gross += s.total; p.cost += s.qty * s.unit_cost;
    perLot.set(s.lot_id, p);
  }
  const byLot = [];
  for (const [lotId, p] of perLot) {
    const lot = lotById.get(lotId);
    if (!lot || p.qty === 0) continue;
    let est = null;
    if (lot.commission_type === 'percent' && lot.commission_value) est = Math.round((p.gross * lot.commission_value) / 10000);
    else if (lot.commission_type === 'per_ticket' && lot.commission_value) est = p.qty * lot.commission_value;
    if (est === null) missing.push(lot); else { estimate += est; hasRate = true; }
    byLot.push({ lot, qty: p.qty, gross: p.gross, margin: p.gross - p.cost, estimate: est });
  }
  const received = sum(commissions, (c) => c.amount);
  const unsoldLoss = sum(adj, (a) => a.loss || 0);
  const margin = gross - purchaseCost;

  const received0 = sum(lots.filter(before), (l) => l.qty), adj0 = sum(allAdj.filter(before), (a) => a.qty), sold0 = sum(allSales.filter(before), (s) => s.qty);
  const opening = received0 + adj0 - sold0;
  const receivedQty = sum(lots.filter(inR), (l) => l.qty), soldQty = sum(sales, (s) => s.qty), adjQty = sum(adj, (a) => a.qty);

  const upTo = prizes.filter((p) => p.business_date <= range.to);
  const pending = upTo.filter((p) => p.status === 'pending');
  return {
    range,
    gross_sales: gross,
    purchase_cost: purchaseCost,
    ticket_margin: margin,
    commission_estimate: estimate,
    commission_received: received,
    commission_outstanding: hasRate ? estimate - received : 0,
    rate_missing_lots: missing,
    by_lot: byLot,
    unsold_loss: unsoldLoss,
    expenses: exp.total,
    net_earnings: margin + received - unsoldLoss - exp.total,
    by_method: byMethod,
    commission_by_method: { cash: sum(commissions.filter((c) => c.method === 'cash'), (c) => c.amount), upi: sum(commissions.filter((c) => c.method === 'upi'), (c) => c.amount), other: sum(commissions.filter((c) => c.method === 'other'), (c) => c.amount) },
    tickets: { opening, received: receivedQty, sold: soldQty, adjusted: adjQty, closing: opening + receivedQty + adjQty - soldQty },
    prizes: { pending_count: pending.length, pending_amount: sum(pending, (p) => p.amount), paid_amount: sum(prizes.filter((p) => p.status === 'paid' && p.paid_date >= range.from && p.paid_date <= range.to), (p) => p.amount) },
    sale_count: sales.filter((s) => !s.reversal_of).length,
    sales, adjustments: adj, commissions, expense_rows: exp.rows,
  };
}
