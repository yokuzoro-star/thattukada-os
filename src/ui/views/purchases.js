// Purchases (stock buying) and suppliers. Purchases add to inventory — they are not expenses.
import { html, setHTML, $, $$, toast, showError, openModal, paiseFrom, formValues } from '../dom.js';
import { money, periodPicker, wirePeriod, rangeOf, rangeLabel } from '../ui-common.js';
import { createPurchase, purchaseDetail, paySupplier, supplierSummary, saveSupplier, listSuppliers } from '../../domain/purchases.js';
import { listIngredients } from '../../domain/inventory.js';
import { compatibleUnits, UNITS, fmtQty } from '../../core/units.js';
import { todayIST, fmtDate } from '../../core/time.js';
import { METHOD_LABEL } from '../../domain/common.js';

const state = { tab: 'new', kind: 'month', lines: null, supplier: '', invoice: '', date: null, status: 'paid', method: 'cash', paid: '' };

export async function render(root, ctx) {
  setHTML(root, html`
    <div class="page-head"><div><h1>Purchases</h1><div class="sub">Buying stock adds to inventory. It is counted as cost only when the stock is used.</div></div></div>
    <div class="tabs">${[['new', 'New purchase'], ['history', 'History'], ['suppliers', 'Suppliers']].map(([k, l]) => html`<button class="${state.tab === k ? 'active' : ''}" data-tab="${k}">${l}</button>`)}</div>
    <div data-body></div>`);
  $$('[data-tab]', root).forEach((b) => b.onclick = () => { state.tab = b.dataset.tab; render(root, ctx); });
  const body = $('[data-body]', root);
  if (state.tab === 'new') return newPurchase(body, ctx, () => render(root, ctx));
  if (state.tab === 'history') return history(body, ctx);
  return suppliers(body, ctx, () => render(root, ctx));
}

async function newPurchase(body, ctx, rerender) {
  const repo = ctx.repo;
  const [ings, prods, sups] = await Promise.all([listIngredients(repo, { activeOnly: true }), repo.all('products'), listSuppliers(repo)]);
  const items = [...ings.map((i) => ({ key: `ingredient:${i.id}`, name: i.name, unit: i.unit, kind: 'ingredient', id: i.id })),
    ...prods.filter((p) => p.stock_mode === 'finished').map((p) => ({ key: `product:${p.id}`, name: p.name + ' (finished)', unit: 'piece', kind: 'product', id: p.id }))];
  const byKey = new Map(items.map((i) => [i.key, i]));
  if (!state.lines) state.lines = [{ key: '', qty: '', unit: '', total: '' }];
  state.date = state.date || todayIST();

  const draw = () => {
    const total = state.lines.reduce((s, l) => s + (paiseFrom(l.total) || 0), 0);
    setHTML(body, html`
      <div class="card stack">
        <div class="form-grid three">
          <label class="field">Supplier<input data-s="supplier" list="supList" value="${state.supplier}" placeholder="e.g. Milma agency"><datalist id="supList">${sups.map((s) => html`<option value="${s.name}">`)}</datalist></label>
          <label class="field">Invoice no. (optional)<input data-s="invoice" value="${state.invoice}"></label>
          <label class="field">Date<input type="date" data-s="date" value="${state.date}" max="${todayIST()}"></label>
        </div>
        <h3>Items bought</h3>
        ${state.lines.map((l, i) => {
          const it = byKey.get(l.key);
          const units = it ? compatibleUnits(it.unit) : [];
          return html`<div class="form-grid four" style="grid-template-columns:2fr 1fr 1fr 1fr auto;align-items:end">
            <label class="field">Item<select data-l="${i}" data-k="key"><option value="">Choose…</option>${items.map((x) => html`<option value="${x.key}" ${x.key === l.key ? 'selected' : ''}>${x.name}</option>`)}</select></label>
            <label class="field">Quantity<input data-l="${i}" data-k="qty" inputmode="decimal" value="${l.qty}"></label>
            <label class="field">Unit<select data-l="${i}" data-k="unit">${units.map((u) => html`<option value="${u}" ${u === (l.unit || it?.unit) ? 'selected' : ''}>${UNITS[u]?.label || u}</option>`)}</select></label>
            <label class="field">Total cost ₹<input data-l="${i}" data-k="total" inputmode="decimal" value="${l.total}"></label>
            <button class="icon-btn" data-rm="${i}" aria-label="Remove">×</button></div>`;
        })}
        <div class="row between"><button class="btn sm soft" data-addline>+ Another item</button><div style="font-size:20px;font-weight:800" data-total>Total ${money(total)}</div></div>
        ${!items.length ? html`<div class="notice amber">Add ingredients in Inventory first.</div>` : ''}
        <div class="divider"></div>
        <div class="seg">${[['paid', 'Paid'], ['unpaid', 'Not paid yet'], ['partial', 'Part paid']].map(([k, l]) => html`<button type="button" class="${state.status === k ? 'active' : ''}" data-status="${k}">${l}</button>`)}</div>
        ${state.status !== 'unpaid' ? html`<div class="form-grid two">
          ${state.status === 'partial' ? html`<label class="field">Amount paid ₹<input data-s="paid" inputmode="decimal" value="${state.paid}"></label>` : ''}
          <label class="field">Paid by<select data-s="method">${['cash', 'upi', 'other'].map((m) => html`<option value="${m}" ${state.method === m ? 'selected' : ''}>${METHOD_LABEL[m]}</option>`)}</select><span class="help" data-cashhelp ${state.method === 'cash' ? '' : 'hidden'}>Cash paid comes out of today's cash drawer</span></label></div>` : ''}
        <button class="btn primary lg" data-save>Save purchase</button>
      </div>`);
    $$('[data-s]', body).forEach((inp) => inp.onchange = () => {
      state[inp.dataset.s] = inp.value;
      if (inp.dataset.s === 'method') { const h = $('[data-cashhelp]', body); if (h) h.hidden = inp.value !== 'cash'; }
    });
    $$('[data-l]', body).forEach((inp) => {
      const handler = () => {
        const l = state.lines[Number(inp.dataset.l)];
        l[inp.dataset.k] = inp.value;
        if (inp.dataset.k === 'key') { l.unit = byKey.get(inp.value)?.unit || ''; draw(); return; }
        $('[data-total]', body).textContent = 'Total ' + money(state.lines.reduce((s, x) => s + (paiseFrom(x.total) || 0), 0));
      };
      inp.addEventListener(inp.tagName === 'SELECT' ? 'change' : 'input', handler);
    });
    $$('[data-rm]', body).forEach((b) => b.onclick = () => { state.lines.splice(Number(b.dataset.rm), 1); if (!state.lines.length) state.lines.push({ key: '', qty: '', unit: '', total: '' }); draw(); });
    $('[data-addline]', body).onclick = () => { state.lines.push({ key: '', qty: '', unit: '', total: '' }); draw(); };
    $$('[data-status]', body).forEach((b) => b.onclick = () => { state.status = b.dataset.status; draw(); });
    $('[data-save]', body).onclick = async (e) => {
      const btn = e.currentTarget;
      const lines = state.lines.filter((l) => l.key);
      if (!lines.length) return toast('Choose at least one item', { error: true });
      for (const l of lines) if (paiseFrom(l.total) === null) return toast(`Enter the total cost for ${byKey.get(l.key).name}`, { error: true });
      btn.disabled = true;
      try {
        await createPurchase(repo, {
          supplier_name: state.supplier, invoice_no: state.invoice, business_date: state.date,
          items: lines.map((l) => { const it = byKey.get(l.key); return { item_kind: it.kind, item_id: it.id, qty: Number(l.qty), unit: l.unit || it.unit, total: paiseFrom(l.total) }; }),
          payment_status: state.status, amount_paid: paiseFrom(state.paid), payment_method: state.method,
        });
        Object.assign(state, { lines: null, supplier: '', invoice: '', date: null, status: 'paid', paid: '' });
        toast('Purchase saved · stock updated');
        rerender();
      } catch (err) { showError(err); btn.disabled = false; }
    };
  };
  draw();
}

async function history(body, ctx) {
  const range = rangeOf(state);
  const purchases = (await ctx.repo.byDate('purchases', range)).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  const pays = await ctx.repo.all('supplier_payments');
  const paid = new Map();
  for (const p of pays) paid.set(p.purchase_id, (paid.get(p.purchase_id) || 0) + p.amount);
  const total = purchases.reduce((s, p) => s + p.total, 0);
  setHTML(body, html`
    ${periodPicker(state)}
    <div class="card" style="margin-top:12px"><div class="card-head"><h3>${rangeLabel(range)}</h3><b>${money(total)}</b></div>
    <div class="list">${purchases.length ? purchases.map((p) => { const due = p.total - (paid.get(p.id) || 0); return html`<div class="list-item clickable" data-p="${p.id}">
      <div class="grow"><div class="title">${p.supplier_name || 'No supplier'}${p.invoice_no ? ' · #' + p.invoice_no : ''}</div><div class="meta">${fmtDate(p.business_date)}${p.payment_method ? ' · ' + METHOD_LABEL[p.payment_method] : ''}</div></div>
      ${due > 0 ? html`<span class="badge amber">Due ${money(due)}</span>` : html`<span class="badge green">Paid</span>`}<b class="num">${money(p.total)}</b></div>`; }) : html`<div class="empty">No purchases in this period</div>`}</div></div>`);
  wirePeriod(body, state, () => history(body, ctx));
  $$('[data-p]', body).forEach((r) => r.onclick = () => showPurchase(ctx, r.dataset.p, () => history(body, ctx)));
}

async function showPurchase(ctx, id, onChange) {
  const d = await purchaseDetail(ctx.repo, id);
  openModal({
    title: `Purchase · ${d.purchase.supplier_name || 'No supplier'}`,
    body: html`<p class="small muted">${fmtDate(d.purchase.business_date)}${d.purchase.invoice_no ? ' · Invoice ' + d.purchase.invoice_no : ''}</p>
      <table class="t"><thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Total</th></tr></thead>
      <tbody>${d.items.map((i) => html`<tr><td>${i.name}</td><td class="num">${fmtQty(i.qty, i.unit)}</td><td class="num">${money(Math.round(i.unit_cost))}/${UNITS[i.unit]?.label || i.unit}</td><td class="num">${money(i.total)}</td></tr>`)}
      <tr class="total"><td colspan="3">Total</td><td class="num">${money(d.purchase.total)}</td></tr></tbody></table>
      <h3 style="margin-top:12px">Payments</h3>
      ${d.payments.length ? d.payments.map((p) => html`<div class="list-item"><div class="grow">${fmtDate(p.business_date)} · ${METHOD_LABEL[p.method]}</div><b>${money(p.amount)}</b></div>`) : html`<div class="muted small">No payment yet</div>`}
      <div class="notice ${d.outstanding ? 'amber' : 'green'}" style="margin-top:10px">Outstanding: <b>${money(d.outstanding)}</b></div>
      ${d.outstanding > 0 ? html`<form data-f class="form-grid three" style="align-items:end"><label class="field">Pay now ₹<input name="amount" inputmode="decimal" value="${d.outstanding / 100}"></label>
        <label class="field">By<select name="method">${['cash', 'upi', 'other'].map((m) => html`<option value="${m}">${METHOD_LABEL[m]}</option>`)}</select></label><button class="btn primary">Record payment</button></form>` : ''}`,
    onMount: (el, close) => $('[data-f]', el)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await paySupplier(ctx.repo, { purchase_id: id, amount: paiseFrom(e.target.amount.value), method: e.target.method.value }); toast('Payment recorded'); close(); onChange(); } catch (err) { showError(err); }
    }),
  });
}

async function suppliers(body, ctx, rerender) {
  const rows = await supplierSummary(ctx.repo);
  setHTML(body, html`
    <div class="card"><div class="card-head"><h3>Suppliers</h3><button class="btn sm primary" data-add>+ Supplier</button></div>
    ${rows.length ? html`<div class="table-wrap"><table class="t"><thead><tr><th>Supplier</th><th class="num">Purchases</th><th class="num">Total bought</th><th class="num">Paid</th><th class="num">Outstanding</th><th>Last</th></tr></thead>
      <tbody>${rows.map((r) => html`<tr><td><b>${r.supplier.name}</b><div class="tiny muted">${r.supplier.phone || ''}</div></td><td class="num">${r.count}</td><td class="num">${money(r.purchased)}</td><td class="num">${money(r.paid)}</td><td class="num ${r.outstanding > 0 ? 'neg' : ''}">${money(r.outstanding)}</td><td class="small">${r.last ? fmtDate(r.last) : '—'}</td></tr>`)}</tbody></table></div>`
      : html`<div class="empty">No suppliers yet. They are added automatically when you type a new name on a purchase.</div>`}</div>`);
  $('[data-add]', body).onclick = async () => {
    const res = await openModal({
      title: 'Add supplier',
      body: html`<form data-f class="stack"><label class="field">Name<input name="name" required autofocus></label><label class="field">Phone<input name="phone" inputmode="tel"></label>
        <div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div></form>`,
      onMount: (el, close) => $('[data-f]', el).onsubmit = (e) => { e.preventDefault(); close(formValues(e.target)); },
    });
    if (!res) return;
    try { await saveSupplier(ctx.repo, res); toast('Saved'); rerender(); } catch (e) { showError(e); }
  };
}
