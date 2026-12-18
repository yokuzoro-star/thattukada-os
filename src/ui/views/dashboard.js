// Owner dashboard — every figure is computed from stored transactions for the chosen period.
import { html, setHTML } from '../dom.js';
import { money, kpi, periodPicker, wirePeriod, rangeOf, rangeLabel, warningsBox, payLabel } from '../ui-common.js';
import { dashboard } from '../../domain/reports.js';
import { lowStock } from '../../domain/inventory.js';
import { fmtTime, fmtDate, fmtDateTime } from '../../core/time.js';
import { fmtQty } from '../../core/units.js';
import { barChart, hBars } from '../charts.js';

const state = { kind: 'today' };

export async function render(root, ctx) {
  const range = rangeOf(state);
  const [d, low, syncStatus, pending] = await Promise.all([
    dashboard(ctx.repo, range), lowStock(ctx.repo), ctx.sync ? ctx.sync.status() : null, ctx.repo.count('sync_queue'),
  ]);
  const s = d.sales;
  const multiDay = range.from !== range.to;
  setHTML(root, html`
    <div class="page-head"><div><h1>Dashboard</h1><div class="sub">${rangeLabel(range)}</div></div>
      <div class="row"><a class="btn primary" href="#/billing">+ New bill</a><a class="btn" href="#/cash">Close day</a></div></div>
    ${periodPicker(state)}
    <div style="height:12px"></div>
    <div class="kpis">
      ${kpi('Gross sales', money(s.gross), { cls: 'primary', hint: s.quick_sales ? `incl. ${money(s.quick_sales)} quick total` : 'before discounts/refunds' })}
      ${kpi('Bills', String(s.bill_count), { hint: s.cancelled_count ? `${s.cancelled_count} cancelled (${money(s.cancelled_value)}) not counted` : `avg ${money(s.avg_order)}` })}
      ${kpi('Cash sales', money(s.by_method.cash), { hint: s.refunds_by_method.cash ? `${money(s.refunds_by_method.cash)} refunded/reversed` : '' })}
      ${kpi('UPI sales', money(s.by_method.upi), { hint: s.refunds_by_method.upi ? `${money(s.refunds_by_method.upi)} refunded/reversed` : '' })}
      ${kpi('Credit (udhar) sales', money(s.by_method.credit), { hint: s.refunds_by_method.credit ? `${money(s.refunds_by_method.credit)} refunded/reversed` : '' })}
      ${kpi('Expenses', money(d.expenses.total))}
      ${kpi('Est. gross profit', html`<span class="${d.pnl.gross_profit < 0 ? 'neg' : ''}">${money(d.pnl.gross_profit)}</span>`, { hint: 'net sales − ingredient cost' })}
      ${kpi('Est. operating profit', html`<span class="${d.pnl.operating_profit < 0 ? 'neg' : ''}">${money(d.pnl.operating_profit)}</span>`, { hint: 'after expenses' })}
    </div>
    ${s.refunds || s.discounts ? html`<div class="notice">Discounts ${money(s.discounts)} · Refunds ${money(s.refunds)} · Net sales <b>${money(s.net)}</b></div>` : ''}
    ${warningsBox(d.pnl.warnings)}
    ${multiDay ? html`<div class="card"><h3>Daily net sales</h3>${barChart(d.daily.map((x) => ({ label: fmtDate(x.key).slice(0, 5), value: x.net })))}</div>` : ''}
    <div class="grid two">
      <div class="card">
        <div class="card-head"><h3>Best-selling items</h3><a class="btn sm ghost" href="#/reports">Reports ›</a></div>
        ${d.best.length ? hBars(d.best.map((p) => ({ label: p.name, value: p.revenue, note: `× ${p.qty}` }))) : html`<div class="empty">No item sales in this period</div>`}
      </div>
      <div class="card">
        <div class="card-head"><h3>Low stock</h3><a class="btn sm ghost" href="#/inventory">Inventory ›</a></div>
        ${low.length ? html`<div class="list">${low.map((r) => html`<div class="list-item"><div class="grow"><div class="title">${r.name}</div><div class="meta">Minimum ${fmtQty(r.min_stock, r.unit)}</div></div><span class="badge ${r.negative ? 'red' : 'amber'}">${fmtQty(r.qty, r.unit)}</span></div>`)}</div>` : html`<div class="empty">No low-stock items${' '}✓<br><span class="small">Set a minimum stock on ingredients to get alerts.</span></div>`}
      </div>
    </div>
    <div class="grid two">
      <div class="card">
        <div class="card-head"><h3>Recent transactions</h3><a class="btn sm ghost" href="#/billing">All bills ›</a></div>
        ${d.recent.length ? html`<div class="list">${d.recent.map((b) => html`<div class="list-item"><div class="grow"><div class="title">${b.kind === 'quick' ? 'Quick total' : 'Bill'} ${b.bill_no}</div><div class="meta">${multiDay ? fmtDate(b.business_date) + ' ' : ''}${fmtTime(b.created_at)} · ${payLabel(b.payment_summary)}${b.customer_name ? ' · ' + b.customer_name : ''}</div></div>${b.cancelled ? html`<span class="badge red">Cancelled</span>` : ''}<b class="num">${money(b.total)}</b></div>`)}</div>` : html`<div class="empty">No bills in this period</div>`}
      </div>
      <div class="card">
        <h3>Sync status</h3>
        <div class="list">
          <div class="list-item"><div class="grow">Cloud sync</div><b>${ctx.sync ? 'On' : 'Off (device only)'}</b></div>
          <div class="list-item"><div class="grow">Waiting to upload</div><b>${pending}</b></div>
          ${syncStatus ? html`<div class="list-item"><div class="grow">Last successful sync</div><b>${syncStatus.last_sync_at ? fmtDateTime(syncStatus.last_sync_at) : 'Never'}</b></div>
            ${syncStatus.conflicts ? html`<div class="notice red">${syncStatus.conflicts} conflict(s) need a decision — <a href="#/settings/cloud">resolve</a></div>` : ''}
            ${syncStatus.last_error ? html`<div class="notice amber">Last sync error: ${syncStatus.last_error}</div>` : ''}` : html`<p class="small muted">Turn on cloud sync in Settings to see this shop's data on both the phone and the PC.</p>`}
        </div>
      </div>
    </div>`);
  wirePeriod(root, state, () => render(root, ctx));
}
