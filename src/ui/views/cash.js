// Cash drawer: opening cash, live expected cash, counted cash, difference, daily closing report.
import { html, setHTML, $, $$, toast, showError, openModal, paiseFrom, rupeesStr, formValues, printHtml, authorize, esc } from '../dom.js';
import { money, kpi } from '../ui-common.js';
import { daySummary, openDay, closeDay, addCashMovement, suggestedOpening, reopenDay } from '../../domain/cash.js';
import { profitAndLoss } from '../../domain/reports.js';
import { todayIST, fmtDate, fmtDateTime } from '../../core/time.js';

const state = { date: null };
const NOTES = [500, 200, 100, 50, 20, 10, 5, 2, 1];

export async function render(root, ctx) {
  const date = state.date || todayIST();
  const [s, suggested, sessions] = await Promise.all([daySummary(ctx.repo, date), suggestedOpening(ctx.repo, date), ctx.repo.all('cash_sessions')]);
  const c = s.cash;
  const rows = [
    ['Opening cash', c.opening, ''], ['+ Cash sales', c.sales, 'incl. cash part of split bills'], ['+ Udhar repaid in cash', c.repayments, ''],
    ['+ Cash added', c.added, ''], ['− Cash refunds', -c.refunds, ''], ['− Cash expenses', -c.expenses, ''],
    ['− Cash paid to suppliers', -c.supplier_payments, ''], ['− Cash taken out', -c.removed, 'bank deposit / owner'],
  ];
  setHTML(root, html`
    <div class="page-head"><div><h1>Cash Closing <span class="ml">ക്യാഷ്</span></h1><div class="sub">${fmtDate(date)} · ${s.closed ? 'Closed' : s.opened ? 'Open' : 'Not opened'}</div></div>
      <div class="row"><input type="date" data-date value="${date}" max="${todayIST()}" style="width:auto"><button class="btn" data-print>Print report</button></div></div>

    ${!s.opened && !s.closed ? html`<form class="card stack" data-open><h3>Start the day — opening cash</h3>
      <p class="small muted">Count the cash in the drawer before the first sale.${suggested !== null ? ` Last closing count was ${money(suggested)}.` : ''}</p>
      <div class="row"><input class="big" name="amt" inputmode="decimal" value="${rupeesStr(suggested)}" placeholder="₹" style="max-width:260px"><button class="btn primary lg">Open day</button></div></form>` : ''}

    <div class="kpis">
      ${kpi('Expected cash in drawer', money(c.expected), { cls: 'primary' })}
      ${kpi('UPI received (net)', money(s.upi.net), { hint: `sales ${money(s.upi.sales)} · repaid ${money(s.upi.repayments)}${s.upi.refunds ? ' · refunds ' + money(s.upi.refunds) : ''}` })}
      ${kpi('Credit given (udhar)', money(s.credit.given), { hint: s.credit.reversed ? `${money(s.credit.reversed)} reversed` : 'not cash' })}
      ${kpi('Other payments', money(s.other.sales))}
    </div>
    <div class="grid two roomy">
      <div class="card"><h3>Cash calculation</h3>
        <table class="stmt">${rows.map(([l, v, h]) => html`<tr class="${l.startsWith('Opening') ? '' : 'sub'}"><td>${l}${h ? html` <span class="tiny muted">${h}</span>` : ''}</td><td class="${v < 0 ? 'neg' : ''}">${money(v)}</td></tr>`)}
        <tr class="total"><td>Expected cash</td><td>${money(c.expected)}</td></tr>
        ${s.closed ? html`<tr><td>Counted cash</td><td>${money(s.session.actual_cash)}</td></tr><tr class="total"><td>Difference</td><td class="${s.session.difference < 0 ? 'neg' : s.session.difference > 0 ? 'pos' : ''}">${money(s.session.difference)} ${s.session.difference === 0 ? '✓' : s.session.difference < 0 ? '(short)' : '(extra)'}</td></tr>` : ''}
        </table>
        ${s.cashMoves.length ? html`<h3 style="margin-top:12px">Cash in / out</h3>${s.cashMoves.map((m) => html`<div class="list-item"><div class="grow">${m.reason}</div><b class="${m.type === 'out' ? 'neg' : 'pos'}">${m.type === 'out' ? '−' : '+'}${money(m.amount)}</b></div>`)}` : ''}
        ${!s.closed ? html`<button class="btn sm soft" style="margin-top:10px" data-move>+ Cash in / out</button>` : ''}
      </div>
      ${s.closed ? html`<div class="card"><h3>Day closed</h3><p class="small">Closed ${fmtDateTime(s.session.closed_at)}${s.session.closed_by ? ' by ' + s.session.closed_by : ''}.</p>${s.session.closing_note ? html`<p class="small muted">Note: ${s.session.closing_note}</p>` : ''}
          <button class="btn" data-reopen>Re-open day</button></div>`
        : html`<form class="card stack" data-close><h3>End of day — count the cash</h3>
          <p class="small muted">Count notes and coins (optional helper), or type the total directly.</p>
          <div class="denoms">${NOTES.map((n) => html`<label>₹${n} ×<input data-n="${n}" inputmode="numeric" placeholder="0"></label>`)}</div>
          <label class="field">Counted cash (₹)<input class="big" name="actual" inputmode="decimal" required></label>
          <div data-diff></div>
          <label class="field">Note (optional)<input name="note" placeholder="e.g. gave ₹100 change from pocket"></label>
          <button class="btn primary lg">Close day</button></form>`}
    </div>
    <div class="card"><h3>Previous closings</h3>
      <div class="table-wrap"><table class="t"><thead><tr><th>Date</th><th class="num">Opening</th><th class="num">Expected</th><th class="num">Counted</th><th class="num">Difference</th></tr></thead>
      <tbody>${sessions.filter((x) => x.closed).sort((a, b) => (a.business_date < b.business_date ? 1 : -1)).slice(0, 30).map((x) => html`<tr class="clickable" data-d="${x.business_date}"><td>${fmtDate(x.business_date)}</td><td class="num">${money(x.opening_cash)}</td><td class="num">${money(x.expected_cash)}</td><td class="num">${money(x.actual_cash)}</td><td class="num ${x.difference < 0 ? 'neg' : ''}">${money(x.difference)}</td></tr>`)}</tbody></table></div></div>`);

  $('[data-date]', root).onchange = (e) => { state.date = e.target.value; render(root, ctx); };
  $$('[data-d]', root).forEach((r) => r.onclick = () => { state.date = r.dataset.d; render(root, ctx); });
  $('[data-open]', root)?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await openDay(ctx.repo, { business_date: date, opening_cash: paiseFrom(e.target.amt.value) ?? 0 }); toast('Day opened'); render(root, ctx); } catch (err) { showError(err); }
  });
  $('[data-move]', root)?.addEventListener('click', async () => {
    const res = await openModal({
      title: 'Cash in / out of the drawer',
      body: html`<form data-f class="stack"><div class="seg"><label class="check"><input type="radio" name="type" value="out" checked> Take out</label><label class="check"><input type="radio" name="type" value="in"> Put in</label></div>
        <label class="field">Amount ₹<input name="amount" inputmode="decimal" required autofocus></label><label class="field">Reason<input name="reason" required placeholder="e.g. bank deposit, change added"></label>
        <p class="small muted">Not for expenses or supplier payments — use those screens.</p>
        <div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div></form>`,
      onMount: (el, close) => $('[data-f]', el).onsubmit = (e) => { e.preventDefault(); close(formValues(e.target)); },
    });
    if (!res) return;
    try { await addCashMovement(ctx.repo, { type: res.type, amount: paiseFrom(res.amount), reason: res.reason, business_date: date }); toast('Saved'); render(root, ctx); } catch (err) { showError(err); }
  });
  const form = $('[data-close]', root);
  if (form) {
    const actual = form.actual;
    const showDiff = () => {
      const a = paiseFrom(actual.value);
      const box = $('[data-diff]', form);
      if (a === null) { box.innerHTML = ''; return; }
      const d = a - c.expected;
      box.innerHTML = `<div class="notice ${d === 0 ? 'green' : d < 0 ? 'red' : 'amber'}">Difference: <b>${money(d)}</b> ${d === 0 ? '✓ matches' : d < 0 ? '(cash is short)' : '(extra cash)'}</div>`;
    };
    $$('[data-n]', form).forEach((inp) => inp.oninput = () => {
      const t = $$('[data-n]', form).reduce((s, x) => s + (Number(x.value) || 0) * Number(x.dataset.n), 0);
      actual.value = t || '';
      showDiff();
    });
    actual.oninput = showDiff;
    form.onsubmit = async (e) => {
      e.preventDefault();
      try { await closeDay(ctx.repo, { business_date: date, actual_cash: paiseFrom(actual.value), note: form.note.value }); toast('Day closed'); render(root, ctx); } catch (err) { showError(err); }
    };
  }
  $('[data-reopen]', root)?.addEventListener('click', async () => {
    if (!(await authorize(ctx.repo, `Re-open ${fmtDate(date)} for corrections`))) return;
    try { await reopenDay(ctx.repo, date, { authorized: true }); render(root, ctx); } catch (err) { showError(err); }
  });
  $('[data-print]', root).onclick = async () => {
    const p = await profitAndLoss(ctx.repo, { from: date, to: date });
    const r = (l, v) => `<tr><td>${l}</td><td class="num">${money(v)}</td></tr>`;
    printHtml(`<h1>${esc(ctx.settings.shop_name)}</h1><div>Daily closing report — ${fmtDate(date)}</div>
      <h2>Sales</h2><table>${r('Gross sales', p.sales.gross)}${r('  of which quick total', p.sales.quick_sales)}${r('Discounts', -p.sales.discounts)}${r('Refunds / cancellations', -p.sales.refunds)}${r('Net sales', p.sales.net)}
      <tr><td>Bills</td><td class="num">${p.sales.bill_count}</td></tr></table>
      <h2>Payments</h2><table>${r('Cash', p.sales.by_method.cash)}${r('UPI', p.sales.by_method.upi)}${r('Credit (udhar)', p.sales.by_method.credit)}${r('Other', p.sales.by_method.other)}${r('Udhar repaid (cash)', p.sales.repayments.cash)}${r('Udhar repaid (UPI)', p.sales.repayments.upi)}</table>
      <h2>Cash drawer</h2><table>${rows.map(([l, v]) => r(l, v)).join('')}${r('Expected cash', c.expected)}${s.closed ? r('Counted cash', s.session.actual_cash) + r('Difference', s.session.difference) : '<tr><td>Not closed yet</td><td></td></tr>'}</table>
      <h2>Expenses</h2><table>${p.expenses.by_category.map((x) => r(esc(x.category), x.amount)).join('') || '<tr><td>None</td><td></td></tr>'}${r('Total', p.expenses.total)}</table>
      <h2>Estimated profit</h2><table>${r('Ingredient cost (COGS)', p.cost.total)}${r('Gross profit', p.gross_profit)}${r('Operating profit', p.operating_profit)}</table>
      ${p.warnings.length ? `<p><i>Estimate: ${esc(p.warnings.join(' '))}</i></p>` : ''}<p style="font-size:10px">Printed ${fmtDateTime(new Date().toISOString())}</p>`);
  };
}
