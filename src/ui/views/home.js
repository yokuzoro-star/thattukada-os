// Main Dashboard: the three businesses side by side. Read-only — every figure comes from the
// business's own records and links to the screen it came from.
import { html, setHTML } from '../dom.js';
import { money, periodPicker, wirePeriod, rangeOf, rangeLabel, warningsBox } from '../ui-common.js';
import { overview } from '../../domain/overview.js';
import { todayIST, fmtDate } from '../../core/time.js';

const state = { kind: 'today' };

const tile = (href, label, value, hint = '', cls = '') => html`<a class="kpi ${cls}" href="${href}" style="text-decoration:none;color:inherit">
  <div class="label">${label}</div><div class="value">${value}</div>${hint ? html`<div class="hint">${hint}</div>` : ''}</a>`;

export async function render(root, ctx) {
  const range = rangeOf(state);
  const [t, o] = await Promise.all([overview(ctx.repo, { from: todayIST(), to: todayIST() }), overview(ctx.repo, range)]);
  const c = o.combined;
  setHTML(root, html`
    <div class="page-head"><div><h1>All businesses</h1><div class="sub">${ctx.settings?.shop_name || ''} · today ${fmtDate(todayIST())}</div></div></div>
    <div class="biz-cards">
      <div class="biz-card tk"><div class="label">🍵 Thattukada (tea shop)</div><div class="value">${money(t.thattukada.net_sales)}</div><div class="hint">net sales today</div>
        <div class="row-btns"><a class="btn sm" href="#/billing">New bill</a><a class="btn sm" href="#/dashboard">Dashboard</a></div></div>
      <div class="biz-card lt"><div class="label">🎟️ Lottery</div><div class="value">${money(t.lottery.net_earnings)}</div><div class="hint">net earnings today · ticket sales ${money(t.lottery.gross_sales)} (not income)</div>
        <div class="row-btns"><a class="btn sm" href="#/lottery/sell">Sell tickets</a><a class="btn sm" href="#/lottery">Open</a></div></div>
      <div class="biz-card ot"><div class="label">✏️ Other Sales</div><div class="value">${money(t.other.revenue)}</div><div class="hint">sales today · ${t.other.sale_count} sale(s)</div>
        <div class="row-btns"><a class="btn sm" href="#/other/sell">Sell items</a><a class="btn sm" href="#/other">Open</a></div></div>
    </div>
    <div class="card">${periodPicker(state)}<div class="muted small" style="margin-top:6px">${rangeLabel(range)}</div></div>
    ${o.thattukada.is_estimate ? warningsBox(o.thattukada.warnings) : ''}
    <div class="kpis">
      ${tile('#/reports', 'Thattukada net sales', money(o.thattukada.net_sales), `operating profit ${money(o.thattukada.operating_profit)}`)}
      ${tile('#/lottery/reports', 'Lottery ticket sales', money(o.lottery.gross_sales), 'not income')}
      ${tile('#/lottery/reports', 'Lottery net earnings', money(o.lottery.net_earnings), `margin ${money(o.lottery.ticket_margin)} + commission ${money(o.lottery.commission_received)}`)}
      ${tile('#/other/reports', 'Other Sales revenue', money(o.other.revenue), `gross profit ${money(o.other.gross_profit)} (estimate)`)}
    </div>
    <div class="grid two roomy">
      <div class="card"><h3>Combined result</h3><table class="t"><tbody>
        <tr><td><a href="#/reports">Thattukada operating profit</a>${o.thattukada.is_estimate ? html`<span class="tag-note">estimate</span>` : ''}</td><td class="num">${money(o.thattukada.operating_profit)}</td></tr>
        <tr><td><a href="#/lottery/reports">Lottery net earnings</a></td><td class="num">${money(o.lottery.net_earnings)}</td></tr>
        <tr><td><a href="#/other/reports">Other Sales gross profit − expenses</a>${o.other.cost_missing_lines ? html`<span class="tag-note">some costs missing</span>` : ''}</td><td class="num">${money(o.other.net)}</td></tr>
        <tr class="total"><td>Combined result</td><td class="num ${c.result < 0 ? 'neg' : ''}">${money(c.result)}</td></tr></tbody></table>
        <p class="small muted">Lottery ticket sales are money collected for the agent's tickets and are not added in. Prize payouts are kept apart (pending: ${money(o.lottery.prizes_pending)}).</p></div>
      <div class="card"><h3>Expenses by business</h3><table class="t"><tbody>
        <tr><td><a href="#/expenses">Thattukada</a></td><td class="num">${money(c.expenses.thattukada)}</td></tr>
        <tr><td><a href="#/lottery/expenses">Lottery</a></td><td class="num">${money(c.expenses.lottery)}</td></tr>
        <tr><td><a href="#/other/expenses">Other Sales</a></td><td class="num">${money(c.expenses.other)}</td></tr>
        <tr class="total"><td>Total</td><td class="num">${money(c.expenses.total)}</td></tr></tbody></table></div>
    </div>
    <div class="card"><h3>Cash and UPI received</h3><div class="table-wrap"><table class="t"><thead><tr><th>Business</th><th class="num">Cash</th><th class="num">UPI</th></tr></thead><tbody>
      <tr><td><a href="#/cash">Thattukada</a></td><td class="num">${money(o.thattukada.cash)}</td><td class="num">${money(o.thattukada.upi)}</td></tr>
      <tr><td><a href="#/lottery/closing">Lottery</a> <span class="tiny muted">tickets + commission</span></td><td class="num">${money(o.lottery.cash)}</td><td class="num">${money(o.lottery.upi)}</td></tr>
      <tr><td><a href="#/other/reports">Other Sales</a></td><td class="num">${money(o.other.cash)}</td><td class="num">${money(o.other.upi)}</td></tr>
      <tr class="total"><td>Combined</td><td class="num">${money(c.cash)}</td><td class="num">${money(c.upi)}</td></tr></tbody></table></div>
      <p class="small muted">Thattukada figures are sales received minus refunds plus udhar repayments. Lottery and Other Sales cash is not part of the Thattukada cash closing.</p></div>`);
  wirePeriod(root, state, () => render(root, ctx));
}
