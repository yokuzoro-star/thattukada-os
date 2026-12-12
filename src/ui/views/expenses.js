// Operating expenses with category, day/month/year breakdowns and optional receipt photos.
import { html, setHTML, $, $$, toast, showError, openModal, paiseFrom, formValues, compressImage, raw, esc } from '../dom.js';
import { money, periodPicker, wirePeriod, rangeOf, rangeLabel, ownerGate } from '../ui-common.js';
import { addExpense, reverseExpense, expenseBreakdown } from '../../domain/expenses.js';
import { METHOD_LABEL } from '../../domain/common.js';
import { todayIST, fmtDate, monthLabel } from '../../core/time.js';
import { hBars, barChart } from '../charts.js';

const state = { kind: 'month', group: 'day', category: null, receipt: null };
const ICONS = { Gas: '🔥', Electricity: '💡', Rent: '🏠', 'Staff wages': '👷', Transport: '🛺', Packaging: '🥡', Repairs: '🔧', Maintenance: '🧰', Water: '💧', Other: '📝' };

export async function render(root, ctx) {
  const cats = ctx.settings.expense_categories;
  state.category = state.category || cats[0];
  const range = rangeOf(state);
  const list = (await ctx.repo.byDate('expenses', range)).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  const reversed = new Set(list.filter((e) => e.reversal_of).map((e) => e.reversal_of));
  const total = list.reduce((s, e) => s + e.amount, 0);
  const keyFn = state.group === 'day' ? (e) => e.business_date : state.group === 'month' ? (e) => e.business_date.slice(0, 7) : (e) => e.business_date.slice(0, 4);
  const byPeriod = expenseBreakdown(list, keyFn).sort((a, b) => (a.key < b.key ? -1 : 1));
  const byCat = expenseBreakdown(list, (e) => e.category);

  setHTML(root, html`
    <div class="page-head"><div><h1>Expenses</h1><div class="sub">Running costs: gas, electricity, rent, wages… (stock purchases go in Purchases)</div></div></div>
    <div class="grid two roomy">
      <form class="card stack" data-f>
        <h3>Add expense</h3>
        <div class="product-grid" style="grid-template-columns:repeat(auto-fill,minmax(92px,1fr));gap:8px">${cats.map((c) => html`<button type="button" class="ptile ${state.category === c ? 'in-cart' : ''}" style="min-height:52px;padding:8px 10px" data-cat="${c}"><div class="pname" style="font-size:14px">${ICONS[c] || '•'} ${c}</div></button>`)}</div>
        <div class="form-grid two">
          <label class="field">Amount (₹)<input name="amount" inputmode="decimal" required class="big" style="font-size:22px;min-height:52px"></label>
          <label class="field">Paid by<select name="method">${['cash', 'upi', 'other'].map((m) => html`<option value="${m}">${METHOD_LABEL[m]}</option>`)}</select></label>
          <label class="field">Description<input name="description" placeholder="${state.category}"></label>
          <label class="field">Date<input type="date" name="date" value="${todayIST()}" max="${todayIST()}"></label>
        </div>
        <label class="field">Notes<input name="notes"></label>
        <label class="field">Receipt photo (optional)<input type="file" accept="image/*" capture="environment" data-photo></label>
        <div data-preview></div>
        <button class="btn primary lg">Save expense</button>
      </form>
      <div class="card">
        <div class="card-head"><h3>${rangeLabel(range)}</h3><b style="font-size:20px">${money(total)}</b></div>
        ${periodPicker(state)}
        <h3 style="margin:14px 0 6px">By category</h3>
        ${hBars(byCat.map((r) => ({ label: r.key, value: r.amount })))}
      </div>
    </div>
    <div class="card">
      <div class="card-head"><h3>Breakdown</h3><div class="chips">${[['day', 'By day'], ['month', 'By month'], ['year', 'By year']].map(([k, l]) => html`<button class="chip ${state.group === k ? 'active' : ''}" data-group="${k}">${l}</button>`)}</div></div>
      ${barChart(byPeriod.map((r) => ({ label: state.group === 'day' ? fmtDate(r.key).slice(0, 5) : state.group === 'month' ? monthLabel(r.key) : r.key, value: r.amount })))}
    </div>
    <div class="card"><h3>Entries</h3>
      <div class="list">${list.length ? list.map((e) => html`<div class="list-item">
        <div class="grow"><div class="title">${ICONS[e.category] || ''} ${e.description}${reversed.has(e.id) ? html` <span class="badge red">reversed</span>` : ''}${e.reversal_of ? html` <span class="badge">reversal</span>` : ''}</div>
        <div class="meta">${fmtDate(e.business_date)} · ${e.category} · ${METHOD_LABEL[e.method] || e.method}${e.notes ? ' · ' + e.notes : ''}</div></div>
        ${e.receipt_image ? html`<button class="btn sm ghost" data-img="${e.id}">📎</button>` : ''}
        <b class="num ${e.amount < 0 ? 'neg' : ''}">${money(e.amount)}</b>
        ${!e.reversal_of && !reversed.has(e.id) ? html`<button class="btn sm ghost" data-rev="${e.id}" title="Reverse (undo) this entry">Undo</button>` : ''}
      </div>`) : html`<div class="empty">No expenses in this period</div>`}</div></div>`);

  wirePeriod(root, state, () => render(root, ctx));
  $$('[data-group]', root).forEach((b) => b.onclick = () => { state.group = b.dataset.group; render(root, ctx); });
  $$('[data-cat]', root).forEach((b) => b.onclick = () => { state.category = b.dataset.cat; $$('[data-cat]', root).forEach((x) => x.classList.toggle('in-cart', x === b)); $('[name=description]', root).placeholder = state.category; });
  $('[data-photo]', root).onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) { state.receipt = null; return; }
    try { state.receipt = await compressImage(f); setHTML($('[data-preview]', root), raw(`<img src="${state.receipt}" alt="receipt" style="max-width:120px;border-radius:8px">`)); } catch (err) { showError(err); }
  };
  $('[data-f]', root).onsubmit = async (e) => {
    e.preventDefault();
    const v = formValues(e.target);
    try {
      await addExpense(ctx.repo, { category: state.category, amount: paiseFrom(v.amount), method: v.method, description: v.description, business_date: v.date, notes: v.notes, receipt_image: state.receipt });
      state.receipt = null;
      toast('Expense saved');
      render(root, ctx);
    } catch (err) { showError(err); }
  };
  $$('[data-img]', root).forEach((b) => b.onclick = () => {
    const ex = list.find((x) => x.id === b.dataset.img);
    openModal({ title: 'Receipt', body: raw(`<img src="${esc(ex.receipt_image)}" alt="receipt" style="width:100%;border-radius:10px">`) });
  });
  $$('[data-rev]', root).forEach((b) => b.onclick = async () => {
    const ex = list.find((x) => x.id === b.dataset.rev);
    if (!(await ownerGate(ctx, `Undo expense ${ex.description} (${money(ex.amount)})`))) return;
    const reason = await openModal({
      title: 'Undo expense',
      body: html`<form data-f class="stack"><p>A reversal entry of ${money(-ex.amount)} will be added. The original stays in history.</p><label class="field">Reason<input name="r" required autofocus></label>
        <div class="modal-foot"><button type="button" class="btn" data-close>Back</button><button class="btn primary">Reverse</button></div></form>`,
      onMount: (el, close) => $('[data-f]', el).onsubmit = (e) => { e.preventDefault(); close(e.target.r.value); },
    });
    if (!reason) return;
    try { await reverseExpense(ctx.repo, ex.id, reason); toast('Reversed'); render(root, ctx); } catch (err) { showError(err); }
  });
}
