// Pieces shared by the Lottery and Other Sales screens.
import { html, setHTML, $, $$, toast, showError, openModal, paiseFrom, formValues } from './dom.js';
import { money, periodPicker, wirePeriod, rangeOf, rangeLabel, ownerGate } from './ui-common.js';
import { addModuleExpense, reverseModuleExpense, moduleExpenses, MODULE_METHODS } from '../domain/module-expenses.js';
import { METHOD_LABEL } from '../domain/common.js';
import { todayIST, fmtDate } from '../core/time.js';
import { hBars } from './charts.js';

export const METHODS = MODULE_METHODS; // cash, upi, other — no udhar for these businesses
export const methodName = (m) => (m === 'other' ? 'Other' : METHOD_LABEL[m] || m);

/** Big Cash / UPI / Other buttons. Read the choice with $('[data-method].active').dataset.method. */
export function methodButtons(current = 'cash') {
  return html`<div class="seg">${METHODS.map((m) => html`<button type="button" data-method="${m}" class="${current === m ? 'active' : ''}">${methodName(m)}</button>`)}</div>`;
}
export function wireMethodButtons(root, onPick) {
  $$('[data-method]', root).forEach((b) => b.addEventListener('click', () => {
    $$('[data-method]', root).forEach((x) => x.classList.toggle('active', x === b));
    onPick?.(b.dataset.method);
  }));
}

/** Ask a short reason (for reversals). Resolves to the text, or undefined when cancelled. */
export function askReason(title, message, okText = 'Reverse') {
  return openModal({
    title,
    body: html`<form data-f class="stack"><p>${message}</p><label class="field">Reason<input name="r" required autofocus></label>
      <div class="modal-foot"><button type="button" class="btn" data-close>Back</button><button class="btn primary">${okText}</button></div></form>`,
    onMount: (el, close) => { $('[data-f]', el).onsubmit = (e) => { e.preventDefault(); close(e.target.r.value); }; },
  });
}

export const reversalBadges = (rec, reversedIds) => html`${reversedIds.has(rec.id) ? html` <span class="badge red">reversed</span>` : ''}${rec.reversal_of ? html` <span class="badge">reversal</span>` : ''}`;

const EXP_CATS = {
  lottery: ['Transport', 'Agent fees', 'Stationery', 'Phone', 'Other'],
  other: ['Transport', 'Packing / bags', 'Phone', 'Other'],
};
const expState = { lottery: { kind: 'month' }, other: { kind: 'month' } };

/** Expenses screen for one business ('lottery' or 'other'), kept apart from Thattukada expenses. */
export async function moduleExpensesView(root, ctx, business, label) {
  const st = expState[business];
  const range = rangeOf(st);
  const data = await moduleExpenses(ctx.repo, business, range);
  const list = [...data.rows].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  const reversed = new Set(list.filter((e) => e.reversal_of).map((e) => e.reversal_of));
  setHTML(root, html`
    <div class="page-head"><div><h1>${label} expenses</h1><div class="sub">Costs of the ${label.toLowerCase()} business only. They never appear in Thattukada expenses or cash closing.</div></div></div>
    <div class="grid two roomy">
      <form class="card stack" data-f style="min-width:0">
        <h3>Add expense</h3>
        <div class="form-grid two">
          <label class="field">Category<input name="category" list="expcats" required placeholder="e.g. ${EXP_CATS[business][0]}"></label>
          <label class="field">Amount (₹)<input name="amount" inputmode="decimal" required class="big"></label>
          <label class="field">Paid by<select name="method">${METHODS.map((m) => html`<option value="${m}">${methodName(m)}</option>`)}</select></label>
          <label class="field">Date<input type="date" name="date" value="${todayIST()}" max="${todayIST()}"></label>
        </div>
        <label class="field">Description<input name="description"></label>
        <datalist id="expcats">${EXP_CATS[business].map((c) => html`<option value="${c}">`)}</datalist>
        <button class="btn primary lg">Save expense</button>
      </form>
      <div class="card" style="min-width:0">
        <div class="card-head"><h3>${rangeLabel(range)}</h3><b style="font-size:20px">${money(data.total)}</b></div>
        ${periodPicker(st)}
        <h3 style="margin:14px 0 6px">By category</h3>
        ${hBars(data.by_category.map((c) => ({ label: c.category, value: c.amount })))}
      </div>
    </div>
    <div class="card"><h3>Entries</h3>
      <div class="list">${list.length ? list.map((e) => html`<div class="list-item">
        <div class="grow"><div class="title">${e.description}${reversalBadges(e, reversed)}</div>
        <div class="meta">${fmtDate(e.business_date)} · ${e.category} · ${methodName(e.method)}</div></div>
        <b class="num ${e.amount < 0 ? 'neg' : ''}">${money(e.amount)}</b>
        ${!e.reversal_of && !reversed.has(e.id) ? html`<button class="btn sm ghost" data-rev="${e.id}">Undo</button>` : ''}
      </div>`) : html`<div class="empty">No expenses in this period</div>`}</div></div>`);

  wirePeriod(root, st, () => moduleExpensesView(root, ctx, business, label));
  $('[data-f]', root).onsubmit = async (e) => {
    e.preventDefault();
    const v = formValues(e.target);
    try {
      await addModuleExpense(ctx.repo, { business, category: v.category, description: v.description, amount: paiseFrom(v.amount), method: v.method, business_date: v.date });
      toast('Expense saved');
      moduleExpensesView(root, ctx, business, label);
    } catch (err) { showError(err); }
  };
  $$('[data-rev]', root).forEach((b) => b.onclick = async () => {
    const ex = list.find((x) => x.id === b.dataset.rev);
    if (!(await ownerGate(ctx, `Undo ${label} expense ${ex.description} (${money(ex.amount)})`))) return;
    const reason = await askReason('Undo expense', `A reversal entry of ${money(-ex.amount)} will be added. The original stays in history.`);
    if (!reason) return;
    try { await reverseModuleExpense(ctx.repo, ex.id, reason); toast('Reversed'); moduleExpensesView(root, ctx, business, label); } catch (err) { showError(err); }
  });
}
