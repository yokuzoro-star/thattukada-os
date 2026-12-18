// Lottery business screens: Today, Sell, Ticket stock, Commission, Prizes, Day closing,
// Reports, Expenses. Gross ticket sales are always labelled "not income".
import { html, setHTML, $, $$, toast, showError, openModal, paiseFrom, rupeesStr, formValues, download, confirmBox } from '../dom.js';
import { money, kpi, periodPicker, wirePeriod, rangeOf, rangeLabel, ownerGate } from '../ui-common.js';
import { methodButtons, wireMethodButtons, methodName, askReason, reversalBadges, moduleExpensesView, METHODS } from '../biz-common.js';
import {
  receiveLot, lotStock, sellLottery, reverseLotterySale, adjustLotteryStock, recordCommission, reverseCommission,
  savePrize, duplicateTickets, lotterySummary, COMMISSION_TYPES, ADJUSTMENT_TYPES, COMMISSION_KINDS,
} from '../../domain/lottery.js';
import { toCSV } from '../../domain/backup.js';
import { csvMoney } from '../../core/money.js';
import { todayIST, fmtDate, fmtTime, eachDay } from '../../core/time.js';
import { barChart } from '../charts.js';

const sellState = { lotId: null, qty: 1, method: 'cash' };
const repState = { kind: 'week' };
const comState = { kind: 'month' };
const closeState = { date: null };
const stockState = { showFinished: false };

const lotLabel = (l) => `${l.lottery_name}${l.series ? ' · ' + l.series : ''}`;
const drawLabel = (l) => (l.draw_date ? `draw ${fmtDate(l.draw_date)}` : 'draw date not set');
const rateLabel = (l) => (l.commission_type === 'percent' && l.commission_value ? `${l.commission_value / 100}% commission`
  : l.commission_type === 'per_ticket' && l.commission_value ? `${money(l.commission_value)} per ticket` : 'commission rate not set');
const today = () => ({ from: todayIST(), to: todayIST() });

export async function render(root, ctx) {
  const sub = ctx.params?.[0] || '';
  const screens = { '': todayView, sell: sellView, stock: stockView, commission: commissionView, prizes: prizesView, closing: closingView, reports: reportsView, expenses: (r, c) => moduleExpensesView(r, c, 'lottery', 'Lottery') };
  return (screens[sub] || todayView)(root, ctx);
}

/** Red banners for problems only sync can reveal: tickets sold twice, lots sold below zero. */
async function warnings(repo, stock) {
  const dups = await duplicateTickets(repo);
  const negative = [...stock.values()].filter((r) => r.available < 0);
  return html`
    ${dups.length ? html`<div class="notice red"><b>Ticket numbers sold more than once</b> (usually two devices selling offline). Reverse one of each pair:
      <ul>${dups.map((d) => html`<li>${d.ticket}: ${d.sales.map((s) => `${s.sale_no} (${fmtDate(s.business_date)})`).join(' and ')}</li>`)}</ul></div>` : ''}
    ${negative.length ? html`<div class="notice red"><b>More tickets sold than received</b> — record a stock correction or reverse a sale:
      <ul>${negative.map((r) => html`<li>${lotLabel(r.lot)} (${drawLabel(r.lot)}): ${r.available}</li>`)}</ul></div>` : ''}`;
}

// ------------------------------------------------------------------ Today
async function todayView(root, ctx) {
  const [s, stock] = await Promise.all([lotterySummary(ctx.repo, today()), lotStock(ctx.repo)]);
  const inStock = [...stock.values()].reduce((n, r) => n + Math.max(0, r.available), 0);
  const drawOver = [...stock.values()].filter((r) => r.available > 0 && r.lot.draw_date && r.lot.draw_date < todayIST());
  const recent = s.sales.slice().sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, 8);
  setHTML(root, html`
    <div class="page-head"><div><h1>Lottery — today</h1><div class="sub">${fmtDate(todayIST())} · ticket sales are not income; earnings are margin + commission received</div></div>
      <div class="row"><a class="btn primary lg" href="#/lottery/sell">🎟️ Sell tickets</a><a class="btn" href="#/lottery/stock">Receive tickets</a></div></div>
    ${await warnings(ctx.repo, stock)}
    ${drawOver.length ? html`<div class="notice amber"><b>Draw date passed, tickets still in stock:</b> record them as returned or unsold in Ticket stock.
      <ul>${drawOver.map((r) => html`<li>${lotLabel(r.lot)} (${drawLabel(r.lot)}): ${r.available} ticket(s)</li>`)}</ul></div>` : ''}
    <div class="kpis">
      ${kpi('Net earnings today', money(s.net_earnings), { cls: 'primary', hint: 'margin + commission received − unsold − expenses' })}
      ${kpi('Ticket sales', money(s.gross_sales), { hint: 'money taken — not income' })}
      ${kpi('Tickets sold', String(s.tickets.sold), { hint: `${inStock} in stock` })}
      ${kpi('Ticket margin', money(s.ticket_margin), { hint: 'selling price − purchase cost' })}
      ${kpi('Commission received', money(s.commission_received), { hint: s.commission_estimate ? `estimate ${money(s.commission_estimate)}` : '' })}
      ${kpi('Cash received', money(s.by_method.cash + s.commission_by_method.cash))}
      ${kpi('UPI received', money(s.by_method.upi + s.commission_by_method.upi))}
      ${kpi('Prizes pending', money(s.prizes.pending_amount), { hint: `${s.prizes.pending_count} ticket(s) · kept apart from sales` })}
    </div>
    <div class="card"><div class="card-head"><h3>Today's sales</h3><a class="btn sm ghost" href="#/lottery/sell">All today ›</a></div>
      ${salesList(recent, new Set(s.sales.filter((x) => x.reversal_of).map((x) => x.reversal_of)), false)}</div>`);
}

function salesList(sales, reversed, withUndo) {
  if (!sales.length) return html`<div class="empty">No ticket sales yet</div>`;
  return html`<div class="list">${sales.map((s) => html`<div class="list-item">
    <div class="grow"><div class="title">${s.qty} × ${s.lottery_name}${s.series ? ' ' + s.series : ''}${reversalBadges(s, reversed)}</div>
      <div class="meta">${s.sale_no} · ${fmtTime(s.created_at)} · ${methodName(s.method)}${s.ticket_refs?.length ? ' · ' + s.ticket_refs.join(', ') : ''}</div></div>
    <b class="num ${s.total < 0 ? 'neg' : ''}">${money(s.total)}</b>
    ${withUndo && !s.reversal_of && !reversed.has(s.id) ? html`<button class="btn sm ghost" data-rev="${s.id}">Undo</button>` : ''}
  </div>`)}</div>`;
}

// ------------------------------------------------------------------ Sell
async function sellView(root, ctx) {
  const [stock, s] = await Promise.all([lotStock(ctx.repo), lotterySummary(ctx.repo, today())]);
  const lots = [...stock.values()].filter((r) => r.available > 0).sort((a, b) => String(a.lot.draw_date || '9').localeCompare(String(b.lot.draw_date || '9')));
  if (!lots.some((r) => r.lot.id === sellState.lotId)) sellState.lotId = lots[0]?.lot.id || null;
  const sel = stock.get(sellState.lotId);
  const reversed = new Set(s.sales.filter((x) => x.reversal_of).map((x) => x.reversal_of));
  const todays = s.sales.slice().sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  setHTML(root, html`
    <div class="page-head"><div><h1>Sell lottery tickets</h1><div class="sub">Pick the lottery, the number of tickets and how the customer paid</div></div></div>
    ${await warnings(ctx.repo, stock)}
    ${!lots.length ? html`<div class="card"><div class="empty">No tickets in stock. <a href="#/lottery/stock">Receive tickets</a> first.</div></div>` : html`
    <div class="grid two roomy">
      <form class="card stack" data-f>
        <div class="product-grid" style="grid-template-columns:repeat(auto-fill,minmax(150px,1fr))">${lots.map((r) => html`
          <button type="button" class="ptile ${r.lot.id === sellState.lotId ? 'in-cart' : ''}" data-lot="${r.lot.id}">
            <div class="pname" style="font-size:16px">${lotLabel(r.lot)}</div>
            <div class="pml">${drawLabel(r.lot)} · ${r.available} left</div>
            <div class="pprice">${money(r.lot.unit_price)}</div></button>`)}</div>
        <div class="row" style="gap:10px;align-items:end">
          <label class="field" style="flex:1 1 200px">Tickets
            <div class="row" style="gap:6px;flex-wrap:nowrap"><button type="button" class="btn" data-dec style="min-width:52px">−</button>
            <input name="qty" type="number" inputmode="numeric" min="1" value="${sellState.qty}" class="big" style="text-align:center;font-size:22px;min-width:0;flex:1">
            <button type="button" class="btn" data-inc style="min-width:52px">+</button></div></label>
          <div class="kpi" style="flex:1 1 120px;box-shadow:none"><div class="label">To collect</div><div class="value" data-total>${money(sellState.qty * (sel?.lot.unit_price || 0))}</div></div>
        </div>
        ${methodButtons(sellState.method)}
        <label class="field">Ticket numbers (optional — one per line or separated by commas)<textarea name="refs" rows="2" placeholder="e.g. KA 123456"></textarea></label>
        <button class="btn primary lg block">Save sale</button>
      </form>
      <div class="card"><div class="card-head"><h3>Today's sales</h3><b>${money(s.gross_sales)}</b></div>
        <p class="small muted" style="margin-top:0">Ticket sales are money taken for the agent's tickets, not income.</p>
        ${salesList(todays, reversed, true)}</div>
    </div>`}`);
  if (!lots.length) return;

  const qtyIn = $('[name=qty]', root);
  const lotPrice = () => stock.get(sellState.lotId)?.lot.unit_price || 0;
  const refresh = () => { sellState.qty = Math.max(1, Number(qtyIn.value) || 1); $('[data-total]', root).textContent = money(sellState.qty * lotPrice()); };
  qtyIn.oninput = refresh;
  $('[data-dec]', root).onclick = () => { qtyIn.value = Math.max(1, (Number(qtyIn.value) || 1) - 1); refresh(); };
  $('[data-inc]', root).onclick = () => { qtyIn.value = (Number(qtyIn.value) || 0) + 1; refresh(); };
  $$('[data-lot]', root).forEach((b) => b.onclick = () => { sellState.lotId = b.dataset.lot; $$('[data-lot]', root).forEach((x) => x.classList.toggle('in-cart', x === b)); refresh(); });
  wireMethodButtons(root, (m) => { sellState.method = m; });
  $('[data-f]', root).onsubmit = async (e) => {
    e.preventDefault();
    const v = formValues(e.target);
    const input = { lot_id: sellState.lotId, qty: Number(v.qty), method: sellState.method, ticket_refs: v.refs };
    try {
      const sale = await sellLottery(ctx.repo, input);
      toast(`Saved ${sale.sale_no} — ${money(sale.total)}`);
      sellState.qty = 1;
      sellView(root, ctx);
    } catch (err) {
      if (err.code !== 'oversell') return showError(err);
      const have = stock.get(sellState.lotId)?.available || 0;
      const fix = await confirmBox(err.message, { title: 'Not enough tickets in stock', okText: 'Record stock correction', detail: 'Only do this if you really have the extra tickets (for example the agent gave more than recorded). It needs owner approval.' });
      if (fix) adjustDialog(ctx, stock.get(sellState.lotId).lot, { type: 'correction', qty: Math.max(1, Number(v.qty) - have) }, () => sellView(root, ctx));
    }
  };
  $$('[data-rev]', root).forEach((b) => b.onclick = async () => {
    const sale = todays.find((x) => x.id === b.dataset.rev);
    if (!(await ownerGate(ctx, `Undo lottery sale ${sale.sale_no} (${money(sale.total)})`))) return;
    const reason = await askReason('Undo ticket sale', `${sale.qty} ticket(s) go back into stock and a reversal of ${money(-sale.total)} is recorded. The original stays in history.`);
    if (!reason) return;
    try { await reverseLotterySale(ctx.repo, sale.id, reason); toast('Sale reversed'); sellView(root, ctx); } catch (err) { showError(err); }
  });
}

// ------------------------------------------------------------------ Stock
async function stockView(root, ctx) {
  const stock = await lotStock(ctx.repo);
  const rows = [...stock.values()].sort((a, b) => String(b.lot.draw_date || '').localeCompare(String(a.lot.draw_date || '')) || (a.lot.created_at < b.lot.created_at ? 1 : -1));
  const shown = stockState.showFinished ? rows : rows.filter((r) => r.available !== 0);
  const total = rows.reduce((n, r) => n + Math.max(0, r.available), 0);
  setHTML(root, html`
    <div class="page-head"><div><h1>Ticket stock</h1><div class="sub">${total} ticket(s) in stock · stock = received + corrections − sold</div></div>
      <button class="btn primary" data-receive>+ Receive tickets</button></div>
    ${await warnings(ctx.repo, stock)}
    <div class="card">
      <div class="card-head"><h3>Lots</h3><label class="check"><input type="checkbox" data-finished ${stockState.showFinished ? 'checked' : ''}> Show sold-out lots</label></div>
      ${shown.length ? html`<div class="table-wrap"><table class="t"><thead><tr><th>Lottery</th><th class="num">Received</th><th class="num">Sold</th><th class="num">Adjusted</th><th class="num">In stock</th><th class="num">Cost / price</th><th></th></tr></thead><tbody>
        ${shown.map((r) => html`<tr>
          <td><b>${lotLabel(r.lot)}</b><div class="tiny muted">${drawLabel(r.lot)} · received ${fmtDate(r.lot.business_date)}${r.lot.supplier ? ' · ' + r.lot.supplier : ''}</div>
            <div class="tiny ${r.lot.commission_type === 'none' || !r.lot.commission_value ? 'muted' : ''}">${rateLabel(r.lot)}</div></td>
          <td class="num">${r.received}</td><td class="num">${r.sold}</td><td class="num">${r.adjusted}</td>
          <td class="num"><b class="${r.available < 0 ? 'neg' : ''}">${r.available}</b></td>
          <td class="num">${money(r.lot.unit_cost)} / ${money(r.lot.unit_price)}</td>
          <td class="right"><button class="btn sm ghost" data-adj="${r.lot.id}">Adjust</button></td></tr>`)}
      </tbody></table></div>` : html`<div class="empty">No tickets in stock. Use “Receive tickets” when the agent gives you tickets.</div>`}
    </div>`);
  $('[data-finished]', root).onchange = (e) => { stockState.showFinished = e.target.checked; stockView(root, ctx); };
  $('[data-receive]', root).onclick = () => receiveDialog(ctx, rows.map((r) => r.lot), () => stockView(root, ctx));
  $$('[data-adj]', root).forEach((b) => b.onclick = () => adjustDialog(ctx, stock.get(b.dataset.adj).lot, {}, () => stockView(root, ctx)));
}

function receiveDialog(ctx, lots, done) {
  const names = [...new Set(lots.map((l) => l.lottery_name))];
  openModal({
    title: 'Receive tickets', wide: true,
    body: html`<form data-f class="stack">
      <div class="form-grid two">
        <label class="field">Lottery name<input name="lottery_name" list="lotnames" required autofocus placeholder="e.g. Karunya"></label>
        <label class="field">Draw date<input type="date" name="draw_date"></label>
        <label class="field">Series<input name="series" placeholder="e.g. KA"></label>
        <label class="field">Date received<input type="date" name="business_date" value="${todayIST()}" max="${todayIST()}"></label>
        <label class="field">Ticket number from<input name="ticket_from" inputmode="numeric"></label>
        <label class="field">Ticket number to<input name="ticket_to" inputmode="numeric"></label>
        <label class="field">Number of tickets<input name="qty" type="number" inputmode="numeric" min="1" required></label>
        <label class="field">Agent / supplier<input name="supplier"></label>
        <label class="field">Your cost per ticket (₹)<input name="unit_cost" inputmode="decimal" required></label>
        <label class="field">Selling price per ticket (₹)<input name="unit_price" inputmode="decimal" required></label>
        <label class="field">Separate commission<select name="commission_type">${Object.entries(COMMISSION_TYPES).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></label>
        <label class="field" data-cv hidden><span data-cvl>Commission</span><input name="commission_value" inputmode="decimal"></label>
      </div>
      <label class="field">Ticket numbers list (optional)<textarea name="ticket_list" rows="2"></textarea></label>
      <label class="field">Note<input name="note"></label>
      <datalist id="lotnames">${names.map((n) => html`<option value="${n}">`)}</datalist>
      <p class="small muted">Leave commission as “No separate commission” if you don't know the rate yet — the app will show “rate not set” instead of guessing.</p>
      <div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save tickets</button></div></form>`,
    onMount: (el, close) => {
      const f = $('[data-f]', el);
      const fillQty = () => {
        const a = Number(f.ticket_from.value), b = Number(f.ticket_to.value);
        if (!f.qty.value && Number.isInteger(a) && Number.isInteger(b) && f.ticket_from.value && b >= a) f.qty.value = b - a + 1;
      };
      f.ticket_to.onchange = fillQty;
      f.commission_type.onchange = () => {
        const t = f.commission_type.value;
        $('[data-cv]', el).hidden = t === 'none';
        $('[data-cvl]', el).textContent = t === 'percent' ? 'Commission %' : 'Commission ₹ per ticket sold';
      };
      f.onsubmit = async (e) => {
        e.preventDefault();
        const v = formValues(f);
        const t = v.commission_type;
        const cv = t === 'percent' ? Math.round(Number(v.commission_value) * 100) : t === 'per_ticket' ? paiseFrom(v.commission_value) : null;
        try {
          await receiveLot(ctx.repo, { ...v, qty: Number(v.qty), unit_cost: paiseFrom(v.unit_cost), unit_price: paiseFrom(v.unit_price), commission_type: t, commission_value: cv });
          toast('Tickets added to stock');
          close(); done();
        } catch (err) { showError(err); }
      };
    },
  });
}

async function adjustDialog(ctx, lot, preset, done) {
  if (!(await ownerGate(ctx, `Change ticket stock of ${lotLabel(lot)}`))) return;
  const row = (await lotStock(ctx.repo)).get(lot.id);
  openModal({
    title: 'Ticket stock change',
    body: html`<form data-f class="stack">
      <p><b>${lotLabel(lot)}</b> · ${drawLabel(lot)} · ${row.available} in stock</p>
      <label class="field">What happened<select name="type">${Object.entries(ADJUSTMENT_TYPES).map(([k, l]) => html`<option value="${k}" ${preset.type === k ? 'selected' : ''}>${l}</option>`)}</select></label>
      <div class="form-grid two">
        <label class="field">Number of tickets<input name="qty" type="number" min="1" inputmode="numeric" required value="${preset.qty || ''}"></label>
        <label class="field" data-dir>Direction<select name="dir"><option value="1">Add to stock</option><option value="-1">Remove from stock</option></select></label>
      </div>
      <label class="field">Reason<input name="reason" required></label>
      <p class="small muted" data-hint></p>
      <div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div></form>`,
    onMount: (el, close) => {
      const f = $('[data-f]', el);
      const hint = () => {
        const t = f.type.value;
        $('[data-dir]', el).hidden = t !== 'correction';
        $('[data-hint]', el).textContent = t === 'returned_to_agent' ? 'Tickets go back to the agent; their cost is not a loss.'
          : t === 'correction' ? 'Use only to fix a counting mistake.' : `Cost of these tickets (${money(lot.unit_cost)} each) is counted as a loss.`;
      };
      f.type.onchange = hint; hint();
      f.onsubmit = async (e) => {
        e.preventDefault();
        const n = Math.abs(Number(f.qty.value));
        const qty = f.type.value === 'correction' ? n * Number(f.dir.value) : -n;
        try { await adjustLotteryStock(ctx.repo, { lot_id: lot.id, type: f.type.value, qty, reason: f.reason.value }); toast('Stock updated'); close(); done(); } catch (err) { showError(err); }
      };
    },
  });
}

// ------------------------------------------------------------------ Commission
async function commissionView(root, ctx) {
  const range = rangeOf(comState);
  const s = await lotterySummary(ctx.repo, range);
  const list = s.commissions.slice().sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  const reversed = new Set(list.filter((c) => c.reversal_of).map((c) => c.reversal_of));
  setHTML(root, html`
    <div class="page-head"><div><h1>Commission</h1><div class="sub">Estimate comes from the rate you entered on each lot. Only money actually received counts as earnings.</div></div></div>
    <div class="card">${periodPicker(comState)}<div class="muted small" style="margin-top:6px">${rangeLabel(range)}</div></div>
    <div class="kpis">
      ${kpi('Estimated commission', money(s.commission_estimate), { hint: 'from lots with a rate set' })}
      ${kpi('Received', money(s.commission_received), { cls: 'primary' })}
      ${kpi('Still to receive', money(s.commission_outstanding), { hint: 'estimate − received' })}
      ${kpi('Lots without a rate', String(s.rate_missing_lots.length))}
    </div>
    <div class="grid two roomy">
      <form class="card stack" data-f>
        <h3>Record commission received</h3>
        <div class="form-grid two">
          <label class="field">Amount (₹)<input name="amount" inputmode="decimal" required class="big"></label>
          <label class="field">Kind<select name="kind">${Object.entries(COMMISSION_KINDS).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></label>
          <label class="field">Received as<select name="method">${METHODS.map((m) => html`<option value="${m}">${methodName(m)}</option>`)}</select></label>
          <label class="field">Date<input type="date" name="date" value="${todayIST()}" max="${todayIST()}"></label>
        </div>
        <label class="field">Note<input name="note" placeholder="e.g. draw date or agent"></label>
        <button class="btn primary lg">Save</button>
      </form>
      <div class="card"><h3>By lot (sold in this period)</h3>
        ${s.by_lot.length ? html`<div class="table-wrap"><table class="t"><thead><tr><th>Lot</th><th class="num">Sold</th><th class="num">Ticket sales</th><th class="num">Estimate</th></tr></thead><tbody>
          ${s.by_lot.map((r) => html`<tr><td>${lotLabel(r.lot)}<div class="tiny muted">${drawLabel(r.lot)}</div></td><td class="num">${r.qty}</td><td class="num">${money(r.gross)}</td>
            <td class="num">${r.estimate === null ? html`<span class="badge amber">rate not set</span>` : money(r.estimate)}</td></tr>`)}
        </tbody></table></div>` : html`<div class="empty">No tickets sold in this period</div>`}</div>
    </div>
    <div class="card"><h3>Commission received</h3>
      <div class="list">${list.length ? list.map((c) => html`<div class="list-item">
        <div class="grow"><div class="title">${COMMISSION_KINDS[c.kind] || c.kind}${reversalBadges(c, reversed)}</div><div class="meta">${fmtDate(c.business_date)} · ${methodName(c.method)}${c.note ? ' · ' + c.note : ''}</div></div>
        <b class="num ${c.amount < 0 ? 'neg' : ''}">${money(c.amount)}</b>
        ${!c.reversal_of && !reversed.has(c.id) ? html`<button class="btn sm ghost" data-rev="${c.id}">Undo</button>` : ''}</div>`) : html`<div class="empty">Nothing received in this period</div>`}</div></div>`);
  wirePeriod(root, comState, () => commissionView(root, ctx));
  $('[data-f]', root).onsubmit = async (e) => {
    e.preventDefault();
    const v = formValues(e.target);
    try { await recordCommission(ctx.repo, { amount: paiseFrom(v.amount), kind: v.kind, method: v.method, business_date: v.date, note: v.note }); toast('Commission recorded'); commissionView(root, ctx); } catch (err) { showError(err); }
  };
  $$('[data-rev]', root).forEach((b) => b.onclick = async () => {
    const c = list.find((x) => x.id === b.dataset.rev);
    if (!(await ownerGate(ctx, `Undo commission entry ${money(c.amount)}`))) return;
    const reason = await askReason('Undo commission entry', `A reversal of ${money(-c.amount)} will be recorded. The original stays in history.`);
    if (!reason) return;
    try { await reverseCommission(ctx.repo, c.id, reason); toast('Reversed'); commissionView(root, ctx); } catch (err) { showError(err); }
  });
}

// ------------------------------------------------------------------ Prizes
async function prizesView(root, ctx) {
  const prizes = (await ctx.repo.all('lottery_prizes')).sort((a, b) => (a.status === b.status ? (a.business_date < b.business_date ? 1 : -1) : a.status === 'pending' ? -1 : 1));
  const pending = prizes.filter((p) => p.status === 'pending');
  setHTML(root, html`
    <div class="page-head"><div><h1>Prizes</h1><div class="sub">Winning tickets claimed by customers. Kept apart from ticket sales and earnings.</div></div>
      <button class="btn primary" data-add>+ Add prize</button></div>
    <div class="kpis">${kpi('Pending', money(pending.reduce((n, p) => n + p.amount, 0)), { hint: `${pending.length} ticket(s)`, cls: 'primary' })}
      ${kpi('Paid (all time)', money(prizes.filter((p) => p.status === 'paid').reduce((n, p) => n + p.amount, 0)))}</div>
    <div class="card"><div class="list">${prizes.length ? prizes.map((p) => html`<div class="list-item">
      <div class="grow"><div class="title">${p.ticket_ref} ${p.status === 'paid' ? html`<span class="badge green">paid ${p.paid_date ? fmtDate(p.paid_date) : ''}</span>` : html`<span class="badge amber">pending</span>`}</div>
        <div class="meta">${p.lottery_name || 'Lottery'}${p.draw_date ? ' · draw ' + fmtDate(p.draw_date) : ''} · claimed ${fmtDate(p.business_date)}${p.note ? ' · ' + p.note : ''}</div></div>
      <b class="num">${money(p.amount)}</b>
      ${p.status === 'pending' ? html`<button class="btn sm" data-paid="${p.id}">Mark paid</button>` : ''}
      <button class="btn sm ghost" data-edit="${p.id}">Edit</button></div>`) : html`<div class="empty">No prizes recorded</div>`}</div></div>`);
  const done = () => prizesView(root, ctx);
  $('[data-add]', root).onclick = () => prizeDialog(ctx, {}, done);
  $$('[data-edit]', root).forEach((b) => b.onclick = () => prizeDialog(ctx, prizes.find((p) => p.id === b.dataset.edit), done));
  $$('[data-paid]', root).forEach((b) => b.onclick = () => {
    const p = prizes.find((x) => x.id === b.dataset.paid);
    openModal({
      title: `Mark ${p.ticket_ref} paid`,
      body: html`<form data-f class="stack"><p>Prize of ${money(p.amount)}.</p><label class="field">Paid on<input type="date" name="d" value="${todayIST()}" max="${todayIST()}" required></label>
        <div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Mark paid</button></div></form>`,
      onMount: (el, close) => { $('[data-f]', el).onsubmit = async (e) => { e.preventDefault(); try { await savePrize(ctx.repo, { ...p, status: 'paid', paid_date: e.target.d.value }); toast('Marked paid'); close(); done(); } catch (err) { showError(err); } }; },
    });
  });
}

function prizeDialog(ctx, p, done) {
  openModal({
    title: p.id ? 'Edit prize' : 'Add prize',
    body: html`<form data-f class="stack"><div class="form-grid two">
      <label class="field">Ticket number<input name="ticket_ref" required autofocus value="${p.ticket_ref || ''}"></label>
      <label class="field">Prize amount (₹)<input name="amount" inputmode="decimal" required value="${rupeesStr(p.amount)}"></label>
      <label class="field">Lottery name<input name="lottery_name" value="${p.lottery_name || ''}"></label>
      <label class="field">Draw date<input type="date" name="draw_date" value="${p.draw_date || ''}"></label>
      <label class="field">Claimed on<input type="date" name="business_date" value="${p.business_date || todayIST()}" max="${todayIST()}"></label>
      <label class="field">Status<select name="status"><option value="pending">Pending</option><option value="paid" ${p.status === 'paid' ? 'selected' : ''}>Paid</option></select></label>
      <label class="field">Paid on (if paid)<input type="date" name="paid_date" value="${p.paid_date || ''}" max="${todayIST()}"></label>
      <label class="field">Note<input name="note" value="${p.note || ''}"></label></div>
      <div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div></form>`,
    onMount: (el, close) => {
      $('[data-f]', el).onsubmit = async (e) => {
        e.preventDefault();
        const v = formValues(e.target);
        try { await savePrize(ctx.repo, { ...p, ...v, amount: paiseFrom(v.amount), paid_date: v.paid_date || null }); toast('Prize saved'); close(); done(); } catch (err) { showError(err); }
      };
    },
  });
}

// ------------------------------------------------------------------ Day closing
async function closingView(root, ctx) {
  const date = closeState.date || todayIST();
  const s = await lotterySummary(ctx.repo, { from: date, to: date });
  const unsold = s.adjustments.filter((a) => a.qty < 0).reduce((n, a) => n + a.qty, 0);
  const line = (label, value, note = '') => html`<tr><td>${label}${note ? html`<div class="tiny muted">${note}</div>` : ''}</td><td class="num">${value}</td></tr>`;
  setHTML(root, html`
    <div class="page-head"><div><h1>Lottery day closing</h1><div class="sub">Separate from the Thattukada cash closing</div></div>
      <label class="field" style="max-width:180px">Date<input type="date" data-date value="${date}" max="${todayIST()}"></label></div>
    <div class="grid two roomy">
      <div class="card"><h3>Tickets</h3><table class="t"><tbody>
        ${line('Opening stock', s.tickets.opening)}${line('Received', s.tickets.received)}${line('Sold', s.tickets.sold)}
        ${line('Returned / unsold / corrections', s.tickets.adjusted, unsold ? `${-unsold} removed from stock` : '')}
        <tr class="total"><td>Closing stock</td><td class="num">${s.tickets.closing}</td></tr></tbody></table></div>
      <div class="card"><h3>Money</h3><table class="t"><tbody>
        ${line('Ticket sales', money(s.gross_sales), 'money taken for tickets — not income')}
        ${line('Purchase cost of tickets sold', money(s.purchase_cost), 'not income either')}
        ${line('Ticket margin', money(s.ticket_margin))}
        ${line('Commission earned (estimate)', money(s.commission_estimate), s.rate_missing_lots.length ? `${s.rate_missing_lots.length} lot(s) without a rate` : '')}
        ${line('Commission received', money(s.commission_received))}
        ${line('Unsold / damaged ticket loss', money(-s.unsold_loss))}
        ${line('Lottery expenses', money(-s.expenses))}
        <tr class="total"><td>Net earnings</td><td class="num">${money(s.net_earnings)}</td></tr></tbody></table></div>
    </div>
    <div class="card"><h3>Received by method</h3><table class="t"><thead><tr><th>Method</th><th class="num">Ticket sales</th><th class="num">Commission</th><th class="num">Total</th></tr></thead><tbody>
      ${METHODS.map((m) => html`<tr><td>${methodName(m)}</td><td class="num">${money(s.by_method[m] || 0)}</td><td class="num">${money(s.commission_by_method[m] || 0)}</td><td class="num"><b>${money((s.by_method[m] || 0) + (s.commission_by_method[m] || 0))}</b></td></tr>`)}
    </tbody></table>
    <p class="small muted">Prize payouts are not included here. Pending prizes: ${money(s.prizes.pending_amount)}.</p></div>`);
  $('[data-date]', root).onchange = (e) => { closeState.date = e.target.value || null; closingView(root, ctx); };
}

// ------------------------------------------------------------------ Reports
async function reportsView(root, ctx) {
  const range = rangeOf(repState);
  const s = await lotterySummary(ctx.repo, range);
  const days = eachDay(range);
  const byMonth = days.length > 62;
  const buckets = new Map();
  for (const d of days) buckets.set(byMonth ? d.slice(0, 7) : d, { gross: 0, margin: 0 });
  for (const x of s.sales) { const b = buckets.get(byMonth ? x.business_date.slice(0, 7) : x.business_date); if (b) { b.gross += x.total; b.margin += x.total - x.qty * x.unit_cost; } }
  const byName = new Map();
  for (const x of s.sales) { const r = byName.get(x.lottery_name) || { qty: 0, gross: 0, margin: 0 }; r.qty += x.qty; r.gross += x.total; r.margin += x.total - x.qty * x.unit_cost; byName.set(x.lottery_name, r); }
  setHTML(root, html`
    <div class="page-head"><div><h1>Lottery reports</h1><div class="sub">${rangeLabel(range)}</div></div><button class="btn" data-csv>Download sales (CSV)</button></div>
    <div class="card">${periodPicker(repState)}</div>
    <div class="kpis">
      ${kpi('Net earnings', money(s.net_earnings), { cls: 'primary' })}
      ${kpi('Ticket sales', money(s.gross_sales), { hint: 'not income' })}
      ${kpi('Ticket margin', money(s.ticket_margin))}
      ${kpi('Commission received', money(s.commission_received), { hint: `estimate ${money(s.commission_estimate)}` })}
      ${kpi('Tickets sold', String(s.tickets.sold))}
      ${kpi('Unsold loss', money(s.unsold_loss))}
      ${kpi('Expenses', money(s.expenses))}
      ${kpi('Prizes pending', money(s.prizes.pending_amount))}
    </div>
    <div class="card"><h3>Ticket sales ${byMonth ? 'by month' : 'by day'} <span class="tiny muted">(bars: sales, line: margin)</span></h3>
      ${barChart([...buckets].map(([k, v]) => ({ label: byMonth ? k : fmtDate(k).slice(0, 5), value: v.gross, line: v.margin })), { line: true })}</div>
    <div class="card"><h3>By lottery</h3>${byName.size ? html`<div class="table-wrap"><table class="t"><thead><tr><th>Lottery</th><th class="num">Tickets</th><th class="num">Ticket sales</th><th class="num">Margin</th></tr></thead><tbody>
      ${[...byName].sort((a, b) => b[1].gross - a[1].gross).map(([n, r]) => html`<tr><td>${n}</td><td class="num">${r.qty}</td><td class="num">${money(r.gross)}</td><td class="num">${money(r.margin)}</td></tr>`)}</tbody></table></div>` : html`<div class="empty">No sales in this period</div>`}</div>`);
  wirePeriod(root, repState, () => reportsView(root, ctx));
  $('[data-csv]', root).onclick = () => {
    const rows = s.sales.slice().sort((a, b) => (a.created_at < b.created_at ? -1 : 1)).map((x) => [fmtDate(x.business_date), x.sale_no, x.lottery_name, x.series, x.draw_date ? fmtDate(x.draw_date) : '', x.qty, csvMoney(x.unit_price), csvMoney(x.unit_cost), csvMoney(x.total), methodName(x.method), (x.ticket_refs || []).join(' '), x.reversal_of ? 'reversal' : '']);
    download(`lottery-sales-${range.from}-to-${range.to}.csv`, toCSV(['Date', 'Sale no', 'Lottery', 'Series', 'Draw date', 'Tickets', 'Price', 'Cost', 'Total', 'Method', 'Ticket numbers', 'Note'], rows), 'text/csv');
  };
}
