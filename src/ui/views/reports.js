// Reports: management P&L, sales, daily/monthly/yearly analytics, CSV & PDF exports.
import { html, setHTML, $, $$, download, printHtml, esc, toast } from '../dom.js';
import { money, kpi, periodPicker, wirePeriod, rangeOf, rangeLabel, warningsBox } from '../ui-common.js';
import { profitAndLoss, loadPeriod, productSales, dailySeries, monthlySeries, salesSummary } from '../../domain/reports.js';
import { stockOverview } from '../../domain/inventory.js';
import { balances, listCustomers } from '../../domain/customers.js';
import { toCSV } from '../../domain/backup.js';
import { METHOD_LABEL } from '../../domain/common.js';
import { csvMoney, fmtPct } from '../../core/money.js';
import { todayIST, fmtDate, fmtDateTime, monthLabel, monthShort, monthEnd, addDays } from '../../core/time.js';
import { barChart, hBars, legend } from '../charts.js';

const state = { tab: 'pnl', kind: 'month', view: 'daily', month: null, year: null };

export async function render(root, ctx) {
  setHTML(root, html`
    <div class="page-head"><div><h1>Reports</h1><div class="sub">All figures are calculated from saved transactions.</div></div></div>
    <div class="tabs">${[['pnl', 'Profit & Loss'], ['sales', 'Sales'], ['analytics', 'Analytics'], ['export', 'Export']].map(([k, l]) => html`<button class="${state.tab === k ? 'active' : ''}" data-tab="${k}">${l}</button>`)}</div>
    <div data-body></div>`);
  $$('[data-tab]', root).forEach((b) => b.onclick = () => { state.tab = b.dataset.tab; render(root, ctx); });
  const body = $('[data-body]', root);
  const views = { pnl, sales, analytics, export: exportsTab };
  await views[state.tab](body, ctx);
}

// ------------------------------------------------------------------ P&L
function pnlRows(p) {
  const L = [];
  const row = (label, v, cls = '') => L.push({ label, v, cls });
  row('Revenue', null, 'head');
  row('Gross sales (itemised bills)', p.sales.item_sales, 'sub');
  row('Gross sales (quick total)', p.sales.quick_sales, 'sub');
  row('Less: discounts', -p.sales.discounts, 'sub');
  row('Less: refunds & cancellations', -p.sales.refunds, 'sub');
  row('Net sales', p.sales.net, 'total');
  row('Cost of goods sold', null, 'head');
  row('Ingredients / stock used in sales', -p.cost.sale_consumption, 'sub');
  if (p.cost.cancel_returns) row('Add back: stock returned from cancelled bills', p.cost.cancel_returns, 'sub');
  row('Wastage', -p.cost.wastage, 'sub');
  row('Stock count differences', -p.cost.adjustments, 'sub');
  row('Own use / staff food', -p.cost.manual_use, 'sub');
  row('Gross profit', p.gross_profit, 'total');
  row('Operating expenses', null, 'head');
  for (const e of p.expenses.by_category) row(e.category, -e.amount, 'sub');
  if (!p.expenses.by_category.length) row('No expenses recorded', 0, 'sub');
  row('Operating profit', p.operating_profit, 'total');
  return L;
}

async function pnl(body, ctx) {
  const range = rangeOf(state);
  const p = await profitAndLoss(ctx.repo, range);
  const inv = p.inventory;
  const rows = pnlRows(p);
  setHTML(body, html`
    ${periodPicker(state)}
    <div class="page-head" style="margin-top:12px"><div><h2>Profit & Loss · ${rangeLabel(range)}</h2>${p.is_estimate ? html`<span class="badge amber">Estimate</span>` : html`<span class="badge green">Complete data</span>`}</div>
      <div class="row"><button class="btn sm" data-csv>CSV</button><button class="btn sm" data-pdf>Print / PDF</button></div></div>
    ${warningsBox(p.warnings)}
    <div class="kpis">
      ${kpi('Net sales', money(p.sales.net), { cls: 'primary' })}
      ${kpi('Gross profit', html`<span class="${p.gross_profit < 0 ? 'neg' : ''}">${money(p.gross_profit)}</span>`, { hint: `${fmtPct(p.gross_margin_pct)} of net sales` })}
      ${kpi('Operating expenses', money(p.expenses.total))}
      ${kpi('Operating profit', html`<span class="${p.operating_profit < 0 ? 'neg' : ''}">${money(p.operating_profit)}</span>`, { hint: `${fmtPct(p.operating_margin_pct)} of net sales` })}
    </div>
    <div class="grid two">
      <div class="card"><h3>Statement</h3><table class="stmt">${rows.map((r) => html`<tr class="${r.cls}"><td>${r.label}</td><td class="${r.v < 0 ? 'neg' : ''}">${r.v === null ? '' : money(r.v)}</td></tr>`)}</table>
        <p class="small muted">Purchases are not an expense here: they become cost only when the stock is used, sold, wasted or found missing in a stock count.</p></div>
      <div>
        <div class="card"><h3>Money in vs revenue</h3><table class="stmt">
          <tr><td>Cash + UPI + other collected</td><td>${money(p.cash_flow.collected)}</td></tr>
          <tr class="sub"><td>incl. udhar repaid (not revenue)</td><td>${money(p.cash_flow.credit_repaid)}</td></tr>
          <tr><td>Credit (udhar) given</td><td>${money(p.cash_flow.credit_given)}</td></tr>
          <tr><td>Udhar outstanding at ${fmtDate(range.to)}</td><td>${money(p.cash_flow.credit_outstanding_end)}</td></tr>
          <tr><td>Stock purchases (into inventory)</td><td>${money(p.cash_flow.purchases)}</td></tr>
          <tr><td>Paid to suppliers</td><td>${money(p.cash_flow.supplier_payments)}</td></tr></table></div>
        <div class="card"><h3>Inventory valuation</h3><table class="stmt">
          <tr><td>Opening stock value (${fmtDate(addDays(range.from, -1))})</td><td>${money(inv.opening)}</td></tr>
          <tr class="sub"><td>+ Purchases</td><td>${money(inv.purchases)}</td></tr>
          ${inv.opening_entries ? html`<tr class="sub"><td>+ Opening stock entered</td><td>${money(inv.opening_entries)}</td></tr>` : ''}
          ${inv.cancel_returns ? html`<tr class="sub"><td>+ Returned from cancelled bills</td><td>${money(inv.cancel_returns)}</td></tr>` : ''}
          <tr class="sub"><td>− Used in sales</td><td class="neg">${money(-inv.sales_consumption)}</td></tr>
          <tr class="sub"><td>− Wastage</td><td class="neg">${money(-inv.wastage)}</td></tr>
          <tr class="sub"><td>− Count differences / own use</td><td class="neg">${money(-(inv.adjustments + inv.manual_use))}</td></tr>
          ${inv.returns_to_supplier ? html`<tr class="sub"><td>− Returned to supplier</td><td class="neg">${money(-inv.returns_to_supplier)}</td></tr>` : ''}
          <tr class="total"><td>Closing stock value (${fmtDate(range.to)})</td><td>${money(inv.closing)}</td></tr></table>
          <p class="small muted">Valued at moving average purchase cost.</p></div>
      </div>
    </div>`);
  wirePeriod(body, state, () => pnl(body, ctx));
  $('[data-csv]', body).onclick = () => download(`pnl_${range.from}_${range.to}.csv`, toCSV(['Line', 'Amount (Rs)'], rows.filter((r) => r.v !== null).map((r) => [r.label, csvMoney(r.v)])), 'text/csv');
  $('[data-pdf]', body).onclick = () => printHtml(`<h1>${esc(ctx.settings.shop_name)}</h1><div>Profit & Loss — ${esc(rangeLabel(range))}${p.is_estimate ? ' (estimate)' : ''}</div>
    <table>${rows.map((r) => `<tr><td style="${r.cls === 'sub' ? 'padding-left:18px' : 'font-weight:bold'}">${esc(r.label)}</td><td class="num">${r.v === null ? '' : esc(money(r.v))}</td></tr>`).join('')}</table>
    <h2>Inventory</h2><table><tr><td>Opening stock value</td><td class="num">${esc(money(inv.opening))}</td></tr><tr><td>Purchases</td><td class="num">${esc(money(inv.purchases))}</td></tr><tr><td>Closing stock value</td><td class="num">${esc(money(inv.closing))}</td></tr></table>
    <h2>Cash</h2><table><tr><td>Collected (cash/UPI/other)</td><td class="num">${esc(money(p.cash_flow.collected))}</td></tr><tr><td>Udhar outstanding</td><td class="num">${esc(money(p.cash_flow.credit_outstanding_end))}</td></tr></table>
    ${p.warnings.length ? `<p><i>${p.warnings.map(esc).join('<br>')}</i></p>` : ''}<p style="font-size:10px">Generated ${esc(fmtDateTime(new Date().toISOString()))} · Thattukada OS</p>`);
}

// ------------------------------------------------------------------ Sales
async function sales(body, ctx) {
  const range = rangeOf(state);
  const d = await loadPeriod(ctx.repo, range);
  const s = salesSummary(d);
  const prods = productSales(d);
  const days = dailySeries(d);
  setHTML(body, html`
    ${periodPicker(state)}
    <div style="height:12px"></div>
    <div class="kpis">${kpi('Net sales', money(s.net), { cls: 'primary' })}${kpi('Bills', String(s.bill_count), { hint: `${s.quick_count} quick total` })}${kpi('Average bill', money(s.avg_order))}${kpi('Cancelled', String(s.cancelled_count))}</div>
    <div class="grid two">
      <div class="card"><h3>Payment methods</h3>${hBars(Object.entries(s.by_method).filter(([, v]) => v).map(([k, v]) => ({ label: METHOD_LABEL[k], value: v })))}
        <div class="divider"></div><div class="small muted">Itemised ${money(s.item_sales)} · Quick total ${money(s.quick_sales)} · Discounts ${money(s.discounts)} · Refunds ${money(s.refunds)}</div></div>
      <div class="card"><h3>Best sellers</h3>${hBars(prods.slice(0, 8).map((p) => ({ label: p.name, value: p.revenue, note: `× ${p.qty}` })))}</div>
    </div>
    <div class="card"><h3>Day by day</h3><div class="table-wrap"><table class="t"><thead><tr><th>Date</th><th class="num">Bills</th><th class="num">Gross</th><th class="num">Net sales</th><th class="num">Avg bill</th><th class="num">Expenses</th><th class="num">Est. op. profit</th></tr></thead>
      <tbody>${days.filter((x) => x.bills || x.expenses || x.refunds).reverse().map((x) => html`<tr><td>${fmtDate(x.key)}</td><td class="num">${x.bills}</td><td class="num">${money(x.gross)}</td><td class="num">${money(x.net)}</td><td class="num">${money(x.bills ? Math.round(x.net / x.bills) : 0)}</td><td class="num">${money(x.expenses)}</td><td class="num ${x.operating_profit < 0 ? 'neg' : ''}">${money(x.operating_profit)}</td></tr>`)}</tbody></table></div></div>`);
  wirePeriod(body, state, () => sales(body, ctx));
}

// ------------------------------------------------------------------ Analytics
async function analytics(body, ctx) {
  const today = todayIST();
  state.month = state.month || today.slice(0, 7);
  state.year = state.year || today.slice(0, 4);
  setHTML(body, html`<div class="chips" style="margin-bottom:12px">${[['daily', 'Daily'], ['monthly', 'Monthly'], ['yearly', 'Yearly']].map(([k, l]) => html`<button class="chip ${state.view === k ? 'active' : ''}" data-v="${k}">${l}</button>`)}</div><div data-a></div>`);
  $$('[data-v]', body).forEach((b) => b.onclick = () => { state.view = b.dataset.v; analytics(body, ctx); });
  const box = $('[data-a]', body);
  if (state.view === 'daily') return dailyView(box, ctx);
  if (state.view === 'monthly') return monthlyView(box, ctx);
  return yearlyView(box, ctx);
}

async function dailyView(box, ctx) {
  const date = state.day || todayIST();
  const range = { from: date, to: date };
  const d = await loadPeriod(ctx.repo, range);
  const p = await profitAndLoss(ctx.repo, range, d);
  const prods = productSales(d);
  setHTML(box, html`
    <div class="row" style="margin-bottom:12px"><input type="date" data-day value="${date}" max="${todayIST()}" style="width:auto"></div>
    ${warningsBox(p.warnings)}
    <div class="kpis">${kpi('Revenue (net)', money(p.sales.net), { cls: 'primary' })}${kpi('Bills', String(p.sales.bill_count), { hint: p.sales.cancelled_count ? `${p.sales.cancelled_count} cancelled` : '' })}${kpi('Average order', money(p.sales.avg_order))}${kpi('Est. profit', money(p.operating_profit), { hint: `gross ${money(p.gross_profit)}` })}</div>
    <div class="grid two">
      <div class="card"><h3>Payment breakdown</h3>${hBars(Object.entries(p.sales.by_method).filter(([, v]) => v).map(([k, v]) => ({ label: METHOD_LABEL[k], value: v })))}</div>
      <div class="card"><h3>Expenses ${money(p.expenses.total)}</h3>${hBars(p.expenses.by_category.map((e) => ({ label: e.category, value: e.amount })))}</div>
    </div>
    <div class="card"><h3>Product sales</h3>${hBars(prods.map((x) => ({ label: x.name, value: x.revenue, note: `× ${x.qty}` })))}</div>`);
  $('[data-day]', box).onchange = (e) => { state.day = e.target.value; dailyView(box, ctx); };
}

async function monthlyView(box, ctx) {
  const ym = state.month;
  const end = monthEnd(ym) > todayIST() ? todayIST() : monthEnd(ym);
  const range = { from: ym + '-01', to: end < ym + '-01' ? ym + '-01' : end };
  const d = await loadPeriod(ctx.repo, range);
  const p = await profitAndLoss(ctx.repo, range, d);
  const days = dailySeries(d);
  const prods = productSales(d);
  setHTML(box, html`
    <div class="row" style="margin-bottom:12px"><input type="month" data-month value="${ym}" max="${todayIST().slice(0, 7)}" style="width:auto"><b>${monthLabel(ym)}</b></div>
    ${warningsBox(p.warnings)}
    <div class="kpis">${kpi('Total sales (net)', money(p.sales.net), { cls: 'primary' })}${kpi('Total expenses', money(p.expenses.total))}${kpi('Gross profit', money(p.gross_profit))}${kpi('Operating profit', html`<span class="${p.operating_profit < 0 ? 'neg' : ''}">${money(p.operating_profit)}</span>`)}</div>
    <div class="card"><h3>Daily sales</h3>${barChart(days.map((x) => ({ label: x.key.slice(8), value: x.net, line: x.operating_profit })), { line: true })}
      ${legend([['var(--green-500)', 'Net sales'], ['var(--amber)', 'Operating profit (dashed)']])}</div>
    <div class="grid two">
      <div class="card"><h3>Best-selling products</h3>${hBars(prods.slice(0, 8).map((x) => ({ label: x.name, value: x.revenue, note: `× ${x.qty}` })))}</div>
      <div class="card"><h3>Product comparison</h3><div class="table-wrap"><table class="t"><thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Sales</th><th class="num">Margin</th></tr></thead>
        <tbody>${prods.map((x) => html`<tr><td>${x.name}</td><td class="num">${x.qty}</td><td class="num">${money(x.revenue)}</td><td class="num">${fmtPct(x.margin_pct)}${x.cost_complete ? '' : '*'}</td></tr>`)}</tbody></table></div>
        <p class="tiny muted">* cost incomplete (no recipe or no purchase cost)</p></div>
    </div>`);
  $('[data-month]', box).onchange = (e) => { if (e.target.value) { state.month = e.target.value; monthlyView(box, ctx); } };
}

async function yearlyView(box, ctx) {
  const y = state.year;
  const to = `${y}-12-31` > todayIST() ? todayIST() : `${y}-12-31`;
  const range = { from: `${y}-01-01`, to };
  const prevRange = { from: `${Number(y) - 1}-01-01`, to: `${Number(y) - 1}${to.slice(4)}` };
  const [d, dPrev] = await Promise.all([loadPeriod(ctx.repo, range), loadPeriod(ctx.repo, prevRange)]);
  const p = await profitAndLoss(ctx.repo, range, d);
  const prevNet = salesSummary(dPrev).net;
  const growth = prevNet ? ((p.sales.net - prevNet) / Math.abs(prevNet)) * 100 : null;
  const months = monthlySeries(d);
  const prods = productSales(d);
  // Seasonal trend: average net sales per calendar month across every year with data.
  const allBills = await ctx.repo.all('bills');
  const years = [...new Set(allBills.map((b) => b.business_date.slice(0, 4)))].sort();
  let seasonal = [];
  if (years.length) {
    const all = await loadPeriod(ctx.repo, { from: `${years[0]}-01-01`, to: todayIST() });
    const ms = monthlySeries(all);
    seasonal = Array.from({ length: 12 }, (_, i) => {
      const xs = ms.filter((m) => Number(m.key.slice(5)) === i + 1 && (m.bills || m.net));
      return { label: monthShort(i + 1), value: xs.length ? Math.round(xs.reduce((s, m) => s + m.net, 0) / xs.length) : 0, n: xs.length };
    });
  }
  setHTML(box, html`
    <div class="row" style="margin-bottom:12px"><select data-year style="width:auto">${[...new Set([...years, todayIST().slice(0, 4)])].sort().reverse().map((yy) => html`<option ${yy === y ? 'selected' : ''}>${yy}</option>`)}</select></div>
    ${warningsBox(p.warnings)}
    <div class="kpis">${kpi(`Revenue ${y}`, money(p.sales.net), { cls: 'primary', hint: to < `${y}-12-31` ? `to ${fmtDate(to)}` : '' })}
      ${kpi('Annual expenses', money(p.expenses.total))}
      ${kpi('Operating profit', html`<span class="${p.operating_profit < 0 ? 'neg' : ''}">${money(p.operating_profit)}</span>`)}
      ${kpi('Growth vs last year', growth === null ? '—' : html`<span class="${growth < 0 ? 'neg' : 'pos'}">${growth >= 0 ? '+' : ''}${fmtPct(growth)}</span>`, { hint: `same period ${Number(y) - 1}: ${money(prevNet)}` })}</div>
    <div class="card"><h3>Month by month</h3>${barChart(months.map((m) => ({ label: monthShort(Number(m.key.slice(5))), value: m.net, value2: m.operating_profit })), { bar2: true })}
      ${legend([['var(--green-500)', 'Net sales'], ['#9fc9b0', 'Operating profit']])}
      <div class="table-wrap"><table class="t"><thead><tr><th>Month</th><th class="num">Net sales</th><th class="num">COGS</th><th class="num">Gross profit</th><th class="num">Expenses</th><th class="num">Op. profit</th></tr></thead>
      <tbody>${months.map((m) => html`<tr><td>${monthLabel(m.key)}</td><td class="num">${money(m.net)}</td><td class="num">${money(m.cogs)}</td><td class="num">${money(m.gross_profit)}</td><td class="num">${money(m.expenses)}</td><td class="num ${m.operating_profit < 0 ? 'neg' : ''}">${money(m.operating_profit)}</td></tr>`)}</tbody></table></div></div>
    <div class="grid two">
      <div class="card"><h3>Product performance ${y}</h3>${hBars(prods.slice(0, 10).map((x) => ({ label: x.name, value: x.revenue, note: `× ${x.qty}` })))}</div>
      <div class="card"><h3>Seasonal trend</h3><p class="small muted">Average net sales per calendar month${years.length > 1 ? ` (${years[0]}–${years[years.length - 1]})` : ''}. Becomes more useful after a full year of data.</p>
        ${barChart(seasonal, { height: 180 })}</div>
    </div>`);
  $('[data-year]', box).onchange = (e) => { state.year = e.target.value; yearlyView(box, ctx); };
}

// ------------------------------------------------------------------ Exports
async function exportsTab(body, ctx) {
  const range = rangeOf(state);
  setHTML(body, html`
    ${periodPicker(state)}
    <div class="card" style="margin-top:12px"><h3>Download for Excel (CSV) · ${rangeLabel(range)}</h3>
      <p class="small muted">CSV files open directly in Excel / Google Sheets. Amounts are in rupees.</p>
      <div class="row">${[['bills', 'Bills'], ['items', 'Bill items'], ['payments', 'Payments'], ['expenses', 'Expenses'], ['purchases', 'Purchases'], ['movements', 'Stock movements'], ['daily', 'Daily summary']].map(([k, l]) => html`<button class="btn" data-x="${k}">${l}</button>`)}</div>
      <div class="divider"></div>
      <h3>Current snapshots</h3><div class="row"><button class="btn" data-x="stock">Stock levels</button><button class="btn" data-x="customers">Udhar balances</button><button class="btn" data-x="audit">Audit log</button></div>
      <div class="divider"></div>
      <p class="small muted">PDF: open Profit & Loss (or Cash Closing) and use “Print / PDF”, then choose “Save as PDF”. Full JSON backup is in Settings → Backup.</p></div>`);
  wirePeriod(body, state, () => exportsTab(body, ctx));
  $$('[data-x]', body).forEach((b) => b.onclick = async () => {
    const k = b.dataset.x;
    const d = ['stock', 'customers', 'audit'].includes(k) ? null : await loadPeriod(ctx.repo, range);
    const tag = `${range.from}_${range.to}`;
    let file, headers, rows;
    if (k === 'bills') {
      file = `bills_${tag}`; headers = ['Date', 'Time', 'Bill no', 'Type', 'Subtotal', 'Discount', 'Total', 'Payment', 'Customer', 'Cancelled', 'Operator', 'Device'];
      rows = d.bills.map((x) => [fmtDate(x.business_date), fmtDateTime(x.created_at).slice(11), x.bill_no, x.kind === 'quick' ? 'Quick total' : 'Itemised', csvMoney(x.subtotal), csvMoney(x.discount), csvMoney(x.total), x.payment_summary, x.customer_name, d.cancelledBillIds.has(x.id) ? 'yes' : '', x.operator, x.device_id]);
    } else if (k === 'items') {
      file = `bill_items_${tag}`; headers = ['Date', 'Bill id', 'Item', 'Qty', 'Unit price', 'Line total', 'Ingredient cost', 'Cost complete'];
      rows = d.bill_items.map((x) => [fmtDate(x.business_date), x.bill_id, x.name, x.qty, csvMoney(x.unit_price), csvMoney(x.line_total), csvMoney(x.cost_total), x.cost_complete ? 'yes' : 'no']);
    } else if (k === 'payments') {
      file = `payments_${tag}`; headers = ['Date', 'Kind', 'Method', 'Amount', 'Bill id'];
      rows = d.payments.map((x) => [fmtDate(x.business_date), x.kind, METHOD_LABEL[x.method], csvMoney(x.amount), x.bill_id || '']);
    } else if (k === 'expenses') {
      file = `expenses_${tag}`; headers = ['Date', 'Category', 'Description', 'Amount', 'Paid by', 'Notes'];
      rows = d.expenses.map((x) => [fmtDate(x.business_date), x.category, x.description, csvMoney(x.amount), METHOD_LABEL[x.method], x.notes]);
    } else if (k === 'purchases') {
      file = `purchases_${tag}`; headers = ['Date', 'Supplier', 'Invoice', 'Total', 'Paid at purchase', 'Status'];
      rows = d.purchases.map((x) => [fmtDate(x.business_date), x.supplier_name, x.invoice_no, csvMoney(x.total), csvMoney(x.amount_paid), x.payment_status]);
    } else if (k === 'movements') {
      const items = new Map([...(await ctx.repo.all('ingredients')), ...(await ctx.repo.all('products'))].map((x) => [x.id, x.name]));
      file = `stock_movements_${tag}`; headers = ['Date', 'Item', 'Type', 'Qty (stock unit)', 'Value', 'Reason'];
      rows = d.inventory_movements.map((x) => [fmtDate(x.business_date), items.get(x.item_id) || x.item_id, x.type, x.qty, csvMoney(x.value), x.reason]);
    } else if (k === 'daily') {
      file = `daily_summary_${tag}`; headers = ['Date', 'Bills', 'Gross sales', 'Discounts', 'Refunds', 'Net sales', 'Ingredient cost', 'Gross profit', 'Expenses', 'Operating profit'];
      rows = dailySeries(d).map((x) => [fmtDate(x.key), x.bills, csvMoney(x.gross), csvMoney(x.discounts), csvMoney(x.refunds), csvMoney(x.net), csvMoney(Math.round(x.cogs)), csvMoney(Math.round(x.gross_profit)), csvMoney(x.expenses), csvMoney(Math.round(x.operating_profit))]);
    } else if (k === 'stock') {
      const { ingredients, finished } = await stockOverview(ctx.repo);
      file = `stock_${todayIST()}`; headers = ['Item', 'Unit', 'In stock', 'Minimum', 'Avg cost per unit', 'Value'];
      rows = [...ingredients, ...finished].map((x) => [x.name, x.unit, x.qty, x.min_stock || 0, csvMoney(x.avg_cost), csvMoney(Math.round(x.value))]);
    } else if (k === 'customers') {
      const [cs, bal] = await Promise.all([listCustomers(ctx.repo), balances(ctx.repo)]);
      file = `udhar_${todayIST()}`; headers = ['Customer', 'Phone', 'Total credit', 'Paid back', 'Outstanding'];
      rows = cs.map((c) => { const b = bal.get(c.id) || { credit_total: 0, paid_total: 0, outstanding: 0 }; return [c.name, c.phone, csvMoney(b.credit_total), csvMoney(b.paid_total), csvMoney(b.outstanding)]; });
    } else if (k === 'audit') {
      const logs = (await ctx.repo.all('audit_logs')).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
      file = `audit_log_${todayIST()}`; headers = ['Time', 'Action', 'Summary', 'User', 'Device'];
      rows = logs.map((x) => [fmtDateTime(x.created_at), x.action, x.summary, x.user, x.device_id]);
    }
    download(`${file}.csv`, toCSV(headers, rows), 'text/csv;charset=utf-8');
    toast(`${rows.length} rows exported`);
  });
}
