// Customer credit (Udhar) accounts: who owes what, statements, repayments.
import { html, setHTML, $, $$, toast, showError, openModal, paiseFrom, formValues } from '../dom.js';
import { money, kpi, ownerGate } from '../ui-common.js';
import { listCustomers, balances, statement, recordRepayment, recordOpeningBalance, saveCustomer } from '../../domain/customers.js';
import { METHOD_LABEL } from '../../domain/common.js';
import { fmtDate } from '../../core/time.js';

const state = { q: '', filter: 'due' };
const TYPE = { credit_sale: 'Credit sale', repayment: 'Paid back', reversal: 'Cancelled / refunded', opening: 'Opening balance' };

export async function render(root, ctx) {
  const [customers, bal] = await Promise.all([listCustomers(ctx.repo), balances(ctx.repo)]);
  const rows = customers.map((c) => ({ ...c, ...(bal.get(c.id) || { outstanding: 0, credit_total: 0, paid_total: 0, last_date: null }) }));
  const totalDue = rows.reduce((s, r) => s + Math.max(0, r.outstanding), 0);
  const q = state.q.toLowerCase();
  const shown = rows.filter((r) => (state.filter === 'all' || r.outstanding > 0) && (!q || r.name.toLowerCase().includes(q) || (r.phone || '').includes(q)))
    .sort((a, b) => b.outstanding - a.outstanding || a.name.localeCompare(b.name));

  setHTML(root, html`
    <div class="page-head"><div><h1>Customers / Udhar <span class="ml">കടം</span></h1><div class="sub">Credit sales are revenue when sold; repayments only collect the money.</div></div>
      <button class="btn primary" data-add>+ Customer</button></div>
    <div class="kpis">${kpi('Total udhar outstanding', money(totalDue), { cls: 'primary' })}${kpi('Customers owing', String(rows.filter((r) => r.outstanding > 0).length))}</div>
    <div class="card">
      <div class="row" style="margin-bottom:8px"><input data-q placeholder="Search name or phone" value="${state.q}" style="flex:1;min-width:160px">
        <div class="chips"><button class="chip ${state.filter === 'due' ? 'active' : ''}" data-f="due">Owing</button><button class="chip ${state.filter === 'all' ? 'active' : ''}" data-f="all">All</button></div></div>
      <div class="list">${shown.length ? shown.map((r) => html`<div class="list-item clickable" data-c="${r.id}">
        <div class="grow"><div class="title">${r.name}</div><div class="meta">${r.phone || 'no phone'}${r.last_date ? ' · last ' + fmtDate(r.last_date) : ''}</div></div>
        <b class="num ${r.outstanding > 0 ? 'neg' : ''}" style="font-size:17px">${money(r.outstanding)}</b><span class="muted">›</span></div>`) : html`<div class="empty">${state.filter === 'due' ? 'Nobody owes money right now ✓' : 'No customers yet'}</div>`}</div>
    </div>`);

  const qi = $('[data-q]', root);
  qi.oninput = () => { state.q = qi.value; clearTimeout(qi._t); qi._t = setTimeout(() => render(root, ctx).then(() => { const n = $('[data-q]', root); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }), 250); };
  $$('[data-f]', root).forEach((b) => b.onclick = () => { state.filter = b.dataset.f; render(root, ctx); });
  $('[data-add]', root).onclick = () => edit(null);
  $$('[data-c]', root).forEach((r) => r.onclick = () => detail(rows.find((x) => x.id === r.dataset.c)));

  async function edit(c) {
    const res = await openModal({
      title: c ? `Edit ${c.name}` : 'Add customer',
      body: html`<form data-f class="stack"><label class="field">Name<input name="name" required value="${c?.name || ''}" autofocus></label>
        <label class="field">Phone (optional)<input name="phone" inputmode="tel" value="${c?.phone || ''}"></label><label class="field">Notes<input name="notes" value="${c?.notes || ''}"></label>
        <div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div></form>`,
      onMount: (el, close) => $('[data-f]', el).onsubmit = (e) => { e.preventDefault(); close(formValues(e.target)); },
    });
    if (!res) return;
    try { await saveCustomer(ctx.repo, { ...(c ? { id: c.id } : {}), ...res }); toast('Saved'); render(root, ctx); } catch (e) { showError(e); }
  }

  async function detail(c) {
    const st = await statement(ctx.repo, c.id);
    const phone = (c.phone || '').replace(/\D/g, '');
    const msg = `Namaskaram ${c.name}, your pending amount at ${ctx.settings.shop_name} is ${money(c.outstanding)}. Thank you.`;
    openModal({
      title: c.name,
      wide: true,
      body: html`
        <div class="kpis" style="grid-template-columns:repeat(3,1fr)">${kpi('Outstanding', money(c.outstanding), { cls: 'primary' })}${kpi('Total credit', money(c.credit_total))}${kpi('Paid back', money(c.paid_total))}</div>
        ${c.outstanding > 0 ? html`<form data-pay class="card flat stack" style="background:var(--green-50)"><h3>Record repayment</h3>
          <div class="form-grid three" style="align-items:end"><label class="field">Amount ₹<input name="amount" inputmode="decimal" required value="${c.outstanding / 100}"></label>
          <label class="field">Paid by<select name="method">${['cash', 'upi', 'other'].map((m) => html`<option value="${m}">${METHOD_LABEL[m]}</option>`)}</select></label>
          <button class="btn primary">Save repayment</button></div></form>` : ''}
        <h3 style="margin:12px 0 6px">Statement</h3>
        <div class="table-wrap"><table class="t"><thead><tr><th>Date</th><th>Entry</th><th class="num">Amount</th><th class="num">Balance</th></tr></thead>
        <tbody>${st.length ? st.slice().reverse().map((e) => html`<tr><td>${fmtDate(e.business_date)}</td><td>${TYPE[e.type] || e.type}${e.method && e.method !== 'credit' ? ' · ' + METHOD_LABEL[e.method] : ''}<div class="tiny muted">${e.note || ''}</div></td>
          <td class="num ${e.amount < 0 ? 'pos' : ''}">${money(e.amount)}</td><td class="num">${money(e.balance)}</td></tr>`) : html`<tr><td colspan="4" class="empty">No entries</td></tr>`}</tbody></table></div>
        <div class="modal-foot">
          <button class="btn" data-edit>Edit</button><button class="btn" data-open>Add old balance</button>
          ${phone && c.outstanding > 0 ? html`<a class="btn" target="_blank" rel="noopener" href="https://wa.me/${phone.length === 10 ? '91' + phone : phone}?text=${encodeURIComponent(msg)}">WhatsApp reminder</a>` : ''}
        </div>`,
      onMount: (el, close) => {
        $('[data-pay]', el)?.addEventListener('submit', async (e) => {
          e.preventDefault();
          try { await recordRepayment(ctx.repo, { customer_id: c.id, amount: paiseFrom(e.target.amount.value), method: e.target.method.value }); toast('Repayment saved'); close(); render(root, ctx); } catch (err) { showError(err); }
        });
        $('[data-edit]', el).onclick = () => { close(); edit(c); };
        $('[data-open]', el).onclick = async () => {
          close();
          if (!(await ownerGate(ctx, `Add an old (opening) balance for ${c.name}`))) return;
          const amt = await openModal({
            title: 'Old balance (before this app)',
            body: html`<form data-f class="stack"><p class="small muted">Money this customer already owed before you started using the app. This is not counted as today's sales.</p>
              <label class="field">Amount ₹<input name="a" inputmode="decimal" required autofocus></label><div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div></form>`,
            onMount: (m, c2) => $('[data-f]', m).onsubmit = (e) => { e.preventDefault(); c2(paiseFrom(e.target.a.value)); },
          });
          if (!amt) return;
          try { await recordOpeningBalance(ctx.repo, { customer_id: c.id, amount: amt }); toast('Saved'); render(root, ctx); } catch (err) { showError(err); }
        };
      },
    });
  }
}
