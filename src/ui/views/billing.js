// Billing / POS screen: tap products, take payment, done. Plus Quick Total and bill history.
import { html, raw, setHTML, $, $$, toast, showError, openModal, confirmBox, authorize, paiseFrom, printHtml, rupeesStr } from '../dom.js';
import { money, STATUS_BADGE, payLabel } from '../ui-common.js';
import { listProducts, saveProduct } from '../../domain/products.js';
import { listCustomers } from '../../domain/customers.js';
import { createBill, createQuickSale, billDetail, cancelBill, refundBill, receiptText } from '../../domain/billing.js';
import { METHOD_LABEL, METHOD_ML } from '../../domain/common.js';
import { todayIST, fmtDate, fmtTime } from '../../core/time.js';
import { fmtQty } from '../../core/units.js';

// Kept at module level so the cart survives switching screens.
const S = {
  tab: 'pos', cart: new Map(), discount: 0, discountOk: false, method: 'cash', splitCash: null, creditPaid: null,
  cashGiven: null, customer: { name: '', phone: '' }, showCustomer: false, category: 'All',
  quickAmount: '', quickMethod: 'cash', quickCustomer: '', historyDate: null,
};

export async function render(root, ctx) {
  const ml = ctx.settings.show_malayalam !== false;
  let products = await listProducts(ctx.repo, { activeOnly: true });
  const byId = () => new Map(products.map((p) => [p.id, p]));
  let customers = await listCustomers(ctx.repo);

  const shell = () => {
    setHTML(root, html`
      <div class="tabs">
        <button class="${S.tab === 'pos' ? 'active' : ''}" data-tab="pos">New bill</button>
        <button class="${S.tab === 'quick' ? 'active' : ''}" data-tab="quick">Quick total</button>
        <button class="${S.tab === 'history' ? 'active' : ''}" data-tab="history">Today's bills</button>
      </div>
      <div data-body></div>`);
    $$('[data-tab]', root).forEach((b) => b.onclick = () => { S.tab = b.dataset.tab; shell(); });
    const body = $('[data-body]', root);
    if (S.tab === 'pos') pos(body);
    else if (S.tab === 'quick') quick(body);
    else history(body);
  };

  // ---------------------------------------------------------------- POS
  const subtotal = () => { const m = byId(); let s = 0; for (const [id, q] of S.cart) s += (m.get(id)?.price || 0) * q; return s; };
  const total = () => Math.max(0, subtotal() - S.discount);
  const count = () => [...S.cart.values()].reduce((a, b) => a + b, 0);

  function pos(body) {
    const cats = ['All', ...new Set(products.map((p) => p.category).filter(Boolean))];
    setHTML(body, html`
      <div class="pos">
        <div>
          ${products.some((p) => p.price == null) ? html`<div class="notice amber">Some items have no price yet. Tap them to set a price (owner approval needed).</div>` : ''}
          ${products.length > 8 ? html`<div class="chips" style="margin-bottom:10px">${cats.map((c) => html`<button class="chip ${S.category === c ? 'active' : ''}" data-cat="${c}">${c}</button>`)}</div>` : ''}
          <div class="product-grid" data-grid></div>
          ${!products.length ? html`<div class="card empty">No active products. Add products in the Products screen.</div>` : ''}
        </div>
        <div class="card cart-panel" data-panel></div>
      </div>
      <div class="cart-bar ${count() ? '' : 'hidden'}" data-bar></div>`);
    $$('[data-cat]', body).forEach((b) => b.onclick = () => { S.category = b.dataset.cat; pos(body); });
    drawGrid(body);
    drawPanel(body);
  }

  function drawGrid(body) {
    const grid = $('[data-grid]', body);
    const list = products.filter((p) => S.category === 'All' || p.category === S.category);
    setHTML(grid, html`${list.map((p) => {
      const q = S.cart.get(p.id) || 0;
      return html`<button class="ptile ${q ? 'in-cart' : ''} ${p.price == null ? 'noprice' : ''}" data-add="${p.id}">
        <div><div class="pname">${p.name}</div>${ml && p.ml_name ? html`<div class="pml">${p.ml_name}</div>` : ''}</div>
        <div class="pprice">${p.price == null ? 'Set price' : money(p.price)}</div>
        ${q ? html`<span class="qty-badge">${q}</span><span class="minus" data-minus="${p.id}" role="button" aria-label="Remove one ${p.name}">−</span>` : ''}
      </button>`;
    })}`);
    grid.onclick = async (e) => {
      const minus = e.target.closest('[data-minus]');
      if (minus) { e.stopPropagation(); changeQty(minus.dataset.minus, -1); refreshPos(body); return; }
      const t = e.target.closest('[data-add]');
      if (!t) return;
      const p = byId().get(t.dataset.add);
      if (p.price == null) { await setPriceNow(p); return; }
      changeQty(p.id, +1);
      refreshPos(body);
    };
  }

  async function setPriceNow(p) {
    if (!(await authorize(ctx.repo, `Set the selling price of ${p.name}`))) return;
    const price = await openModal({
      title: `Price of ${p.name}`,
      body: html`<form data-f><input class="big" name="price" inputmode="decimal" placeholder="₹" autofocus required>
        <div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save price</button></div></form>`,
      onMount: (el, close) => $('[data-f]', el).onsubmit = (e) => { e.preventDefault(); close(paiseFrom(e.target.price.value)); },
    });
    if (price === undefined || price === null) return;
    try {
      await saveProduct(ctx.repo, { ...p, price });
      products = await listProducts(ctx.repo, { activeOnly: true });
      toast(`${p.name}: ${money(price)}`);
      shell();
    } catch (e) { showError(e); }
  }

  function changeQty(id, d) {
    const q = (S.cart.get(id) || 0) + d;
    if (q <= 0) S.cart.delete(id); else S.cart.set(id, Math.min(q, 999));
    if (S.discount > subtotal()) S.discount = 0;
  }

  function refreshPos(body) {
    drawGrid(body);
    drawPanel(body);
    const bar = $('[data-bar]', body);
    bar.classList.toggle('hidden', !count());
    setHTML(bar, html`<div><div class="ct">${count()} item${count() === 1 ? '' : 's'}</div><div class="tt">${money(total())}</div></div><button class="btn" data-checkout>View bill & pay ›</button>`);
    $('[data-checkout]', bar).onclick = () => openCheckoutSheet(body);
  }

  function drawPanel(body) {
    const panel = $('[data-panel]', body);
    if (window.matchMedia('(max-width: 959px)').matches) { panel.classList.add('hidden'); refreshBar(body); return; }
    panel.classList.remove('hidden');
    setHTML(panel, checkoutHtml());
    wireCheckout(panel, () => drawPanel(body), () => refreshPos(body));
  }
  function refreshBar(body) {
    const bar = $('[data-bar]', body);
    if (!bar) return;
    bar.classList.toggle('hidden', !count());
    setHTML(bar, html`<div><div class="ct">${count()} item${count() === 1 ? '' : 's'}</div><div class="tt">${money(total())}</div></div><button class="btn" data-checkout>View bill & pay ›</button>`);
    $('[data-checkout]', bar).onclick = () => openCheckoutSheet(body);
  }

  function openCheckoutSheet(body) {
    openModal({
      title: 'Bill & payment',
      body: html`<div data-co></div>`,
      onMount: (el, close) => {
        const box = $('[data-co]', el);
        const redraw = () => {
          if (!count()) { close(); refreshPos(body); return; }
          setHTML(box, checkoutHtml());
          wireCheckout(box, redraw, () => { close(); refreshPos(body); });
          refreshPos(body);
        };
        redraw();
      },
    });
  }

  function checkoutHtml() {
    const m = byId();
    if (!count()) return html`<h3>Current bill</h3><div class="empty">Tap items to add them to the bill.<br><span class="ml">സാധനങ്ങൾ തിരഞ്ഞെടുക്കുക</span></div>`;
    const t = total();
    const methods = ['cash', 'upi', 'credit', 'split', 'other'];
    const splitCash = S.splitCash ?? 0;
    return html`
      <div class="card-head"><h3>Current bill</h3><button class="btn sm ghost" data-clear>Clear</button></div>
      ${[...S.cart.entries()].map(([id, q]) => { const p = m.get(id); return p ? html`
        <div class="cart-line">
          <div><div class="nm">${p.name}</div><div class="each">${money(p.price)} each</div></div>
          <div class="lt">${money(p.price * q)}</div>
          <div class="qtyctl"><button class="icon-btn" data-dec="${id}" aria-label="Less">−</button><b>${q}</b><button class="icon-btn" data-inc="${id}" aria-label="More">+</button></div>
          <div class="right"><button class="btn sm ghost" data-del="${id}">Remove</button></div>
        </div>` : ''; })}
      <div class="totals">
        <div class="r"><span>Subtotal</span><b class="num">${money(subtotal())}</b></div>
        ${S.discount ? html`<div class="r"><span>Discount <button class="btn sm ghost" data-nodisc>✕</button></span><b class="num neg">−${money(S.discount)}</b></div>` : html`<div class="r"><button class="btn sm soft" data-disc>+ Discount</button><span></span></div>`}
        <div class="r grand"><span>Total</span><span class="num">${money(t)}</span></div>
      </div>
      <div class="seg methods">
        ${methods.map((k) => html`<button type="button" class="${S.method === k ? 'active' : ''}" data-method="${k}">${k === 'split' ? 'Split' : METHOD_LABEL[k].replace(' (Udhar)', '')}${ml ? html`<span class="ml">${k === 'split' ? 'പണം+UPI' : METHOD_ML[k]}</span>` : ''}</button>`)}
      </div>
      <div class="stack" style="margin-top:10px">
        ${S.method === 'cash' ? html`<label class="field">Cash received (optional)<input data-given inputmode="decimal" value="${rupeesStr(S.cashGiven)}" placeholder="₹"></label>
          <div data-change class="small"></div>` : ''}
        ${S.method === 'split' ? html`<div class="form-grid two"><label class="field">Cash part<input data-splitcash inputmode="decimal" value="${rupeesStr(S.splitCash)}" placeholder="₹"></label>
          <label class="field">UPI part<input disabled data-upipart value="${money(Math.max(0, t - splitCash))}"></label></div>` : ''}
        ${S.method === 'credit' ? html`<label class="field">Paid now in cash (optional)<input data-creditpaid inputmode="decimal" value="${rupeesStr(S.creditPaid)}" placeholder="₹0"></label>` : ''}
        ${S.method === 'credit' || S.showCustomer ? html`
          <div class="form-grid two">
            <label class="field">Customer name ${S.method === 'credit' ? '(required for udhar)' : '(optional)'}<input data-cname list="custList" value="${S.customer.name}" autocomplete="off"></label>
            <label class="field">Phone (optional)<input data-cphone inputmode="tel" value="${S.customer.phone}"></label>
          </div>
          <datalist id="custList">${customers.map((c) => html`<option value="${c.name}">${c.phone || ''}</option>`)}</datalist>` : html`<button class="btn sm ghost" data-addcust style="align-self:flex-start">+ Customer name / phone</button>`}
        <button class="btn primary lg block" data-complete>Complete · ${money(t)}</button>
      </div>`;
  }

  function wireCheckout(el, redraw, afterDone) {
    const on = (sel, fn) => $$(sel, el).forEach((b) => b.addEventListener('click', fn));
    on('[data-clear]', async () => { if (await confirmBox('Clear the whole bill?', { okText: 'Clear' })) { resetCart(); afterDone(); } });
    on('[data-inc]', (e) => { changeQty(e.currentTarget.dataset.inc, +1); redraw(); });
    on('[data-dec]', (e) => { changeQty(e.currentTarget.dataset.dec, -1); redraw(); });
    on('[data-del]', (e) => { S.cart.delete(e.currentTarget.dataset.del); redraw(); });
    on('[data-method]', (e) => { S.method = e.currentTarget.dataset.method; redraw(); });
    on('[data-addcust]', () => { S.showCustomer = true; redraw(); });
    on('[data-nodisc]', () => { S.discount = 0; S.discountOk = false; redraw(); });
    on('[data-disc]', async () => {
      const needsPin = ctx.settings.discount_requires_pin;
      if (needsPin && !(await authorize(ctx.repo, 'Give a discount on this bill'))) return;
      const d = await openModal({
        title: 'Discount',
        body: html`<form data-f><label class="field">Discount amount (₹)<input class="big" name="d" inputmode="decimal" autofocus></label>
          <div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Apply</button></div></form>`,
        onMount: (m, close) => $('[data-f]', m).onsubmit = (e) => { e.preventDefault(); close(paiseFrom(e.target.d.value)); },
      });
      if (d === undefined || d === null) return;
      if (d < 0 || d > subtotal()) { toast('Discount is more than the bill', { error: true }); return; }
      S.discount = d; S.discountOk = true; redraw();
    });
    const given = $('[data-given]', el);
    const showChange = () => {
      const g = paiseFrom(given.value); S.cashGiven = g;
      const box = $('[data-change]', el);
      if (g === null) { box.textContent = ''; return; }
      const ch = g - total();
      box.innerHTML = ch >= 0 ? `<div class="notice green" style="margin:0">Give back change: <b style="font-size:20px">${money(ch)}</b></div>` : `<div class="notice red" style="margin:0">Short by ${money(-ch)}</div>`;
    };
    given?.addEventListener('input', showChange);
    if (given) showChange();
    $('[data-splitcash]', el)?.addEventListener('input', (e) => {
      S.splitCash = paiseFrom(e.target.value);
      const c = S.splitCash ?? 0, t = total(), up = $('[data-upipart]', el);
      if (up) up.value = c > t ? 'Cash part too big' : money(Math.max(0, t - c));
    });
    $('[data-creditpaid]', el)?.addEventListener('input', (e) => { S.creditPaid = paiseFrom(e.target.value); });
    $('[data-cname]', el)?.addEventListener('input', (e) => {
      S.customer.name = e.target.value;
      const c = customers.find((x) => x.name === e.target.value);
      if (c && c.phone && !S.customer.phone) { S.customer.phone = c.phone; const ph = $('[data-cphone]', el); if (ph) ph.value = c.phone; }
    });
    $('[data-cphone]', el)?.addEventListener('input', (e) => { S.customer.phone = e.target.value; });
    on('[data-complete]', async (e) => { const btn = e.currentTarget; btn.disabled = true; try { await complete(afterDone); } finally { btn.disabled = false; } });
  }

  function paymentsFor(t) {
    if (S.method === 'split') {
      const c = S.splitCash ?? 0;
      if (c < 0 || c > t) throw new Error('Cash part is more than the total');
      return [{ method: 'cash', amount: c }, { method: 'upi', amount: t - c }];
    }
    if (S.method === 'credit') {
      const paid = S.creditPaid ?? 0;
      if (paid < 0 || paid > t) throw new Error('Paid-now amount is more than the total');
      return [{ method: 'cash', amount: paid }, { method: 'credit', amount: t - paid }];
    }
    return [{ method: S.method, amount: t }];
  }

  async function complete(afterDone) {
    let input;
    try {
      const t = total();
      input = {
        cart: [...S.cart.entries()].map(([product_id, qty]) => ({ product_id, qty })),
        discount: S.discount, discount_authorized: S.discountOk,
        payments: paymentsFor(t),
        customer: S.customer.name.trim() ? { name: S.customer.name.trim(), phone: S.customer.phone.trim() } : null,
      };
      const bill = await submit(input);
      if (!bill) return;
      const change = S.method === 'cash' && S.cashGiven !== null ? S.cashGiven - bill.total : null;
      resetCart();
      customers = await listCustomers(ctx.repo);
      afterDone();
      showDone(bill, change);
    } catch (e) { showError(e); }
  }

  async function submit(input) {
    try {
      return S.tab === 'quick' ? await createQuickSale(ctx.repo, input) : await createBill(ctx.repo, input);
    } catch (e) {
      if (e.code !== 'negative_stock') throw e;
      const list = e.details.map((s) => `<li><b>${s.name}</b>: need ${fmtQty(s.required, s.unit)}, have ${fmtQty(s.available, s.unit)}</li>`).join('');
      const go = await confirmBox('Stock shows not enough for this bill. Usually this means a purchase was not entered yet.', { title: 'Low stock', okText: 'Sell anyway', detail: `<ul style="margin:0;padding-left:18px">${list}</ul>` });
      if (!go) return null;
      if (ctx.settings.negative_stock_requires_pin && !(await authorize(ctx.repo, 'Sell with insufficient stock'))) return null;
      return createBill(ctx.repo, { ...input, override_stock: true });
    }
  }

  function resetCart() {
    S.cart.clear(); S.discount = 0; S.discountOk = false; S.method = 'cash'; S.splitCash = null; S.creditPaid = null;
    S.cashGiven = null; S.customer = { name: '', phone: '' }; S.showCustomer = false;
  }

  function showDone(bill, change) {
    openModal({
      title: 'Bill saved',
      body: html`<div class="success-box"><div class="tick">✓</div>
        <div class="muted small">Bill ${bill.bill_no}</div><div style="font-size:32px;font-weight:850">${money(bill.total)}</div>
        ${change !== null && change > 0 ? html`<div class="notice green" style="margin-top:10px">Change to give: <b style="font-size:20px">${money(change)}</b></div>` : ''}
        <div class="small muted">Saved on this device${ctx.sync ? ' · will sync automatically' : ''}</div></div>
        <div class="modal-foot"><button class="btn" data-receipt>Receipt</button><button class="btn primary" data-close autofocus>New bill</button></div>`,
      onMount: (el, close) => { $('[data-receipt]', el).onclick = () => { close(); showBill(bill.id); }; },
    });
  }

  // ---------------------------------------------------------------- Quick total
  function quick(body) {
    const methods = ['cash', 'upi', 'credit', 'other'];
    setHTML(body, html`
      <div class="grid two">
        <div class="card stack">
          <h3>Quick total sale</h3>
          <p class="small muted">Enter the total amount without choosing items. Shown separately in reports. Ingredients are not deducted (items unknown).</p>
          <input class="big" data-amt inputmode="decimal" placeholder="₹ 0" value="${S.quickAmount}">
          <div class="keypad">${['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', '⌫'].map((k) => html`<button type="button" data-k="${k}">${k}</button>`)}</div>
          <div class="seg">${methods.map((k) => html`<button type="button" class="${S.quickMethod === k ? 'active' : ''}" data-qm="${k}">${METHOD_LABEL[k].replace(' (Udhar)', '')}${ml ? html`<span class="ml">${METHOD_ML[k]}</span>` : ''}</button>`)}</div>
          ${S.quickMethod === 'credit' ? html`<label class="field">Customer name (required)<input data-qc list="custList2" value="${S.quickCustomer}"></label><datalist id="custList2">${customers.map((c) => html`<option value="${c.name}">`)}</datalist>` : ''}
          <button class="btn primary lg block" data-qsave>Save sale</button>
        </div>
        <div class="card"><h3>Today's quick sales</h3><div data-qlist class="list"></div></div>
      </div>`);
    const amt = $('[data-amt]', body);
    amt.oninput = () => { S.quickAmount = amt.value; };
    $$('[data-k]', body).forEach((b) => b.onclick = () => {
      const k = b.dataset.k;
      amt.value = k === '⌫' ? amt.value.slice(0, -1) : (k === '.' && amt.value.includes('.')) ? amt.value : amt.value + k;
      S.quickAmount = amt.value;
    });
    $$('[data-qm]', body).forEach((b) => b.onclick = () => { S.quickMethod = b.dataset.qm; quick(body); });
    $('[data-qc]', body)?.addEventListener('input', (e) => { S.quickCustomer = e.target.value; });
    $('[data-qsave]', body).onclick = async (e) => {
      const amount = paiseFrom(amt.value);
      if (!amount || amount <= 0) { toast('Enter the amount', { error: true }); return; }
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const bill = await createQuickSale(ctx.repo, { amount, payments: [{ method: S.quickMethod, amount }], customer: S.quickCustomer.trim() ? { name: S.quickCustomer.trim() } : null });
        S.quickAmount = ''; S.quickCustomer = '';
        customers = await listCustomers(ctx.repo);
        quick(body);
        showDone(bill, null);
      } catch (err) { showError(err); btn.disabled = false; }
    };
    drawQuickList($('[data-qlist]', body));
  }

  async function drawQuickList(el) {
    const bills = (await ctx.repo.byIndex('bills', 'business_date', todayIST())).filter((b) => b.kind === 'quick').sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    setHTML(el, bills.length ? html`${bills.slice(0, 15).map((b) => html`<div class="list-item clickable" data-bill="${b.id}"><div class="grow"><div class="title">${money(b.total)}</div><div class="meta">${fmtTime(b.created_at)} · ${payLabel(b.payment_summary)} ${b.customer_name ? '· ' + b.customer_name : ''}</div></div><span class="muted">${b.bill_no}</span></div>`)}` : html`<div class="empty">None yet today</div>`);
    el.onclick = (e) => { const r = e.target.closest('[data-bill]'); if (r) showBill(r.dataset.bill); };
  }

  // ---------------------------------------------------------------- History
  async function history(body) {
    const date = S.historyDate || todayIST();
    const bills = (await ctx.repo.byIndex('bills', 'business_date', date)).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    const refunds = await ctx.repo.all('refunds');
    const cancelled = new Set(refunds.filter((r) => r.type === 'cancel').map((r) => r.bill_id));
    const refundedIds = new Set(refunds.map((r) => r.bill_id));
    const sum = bills.filter((b) => !cancelled.has(b.id)).reduce((s, b) => s + b.total, 0);
    setHTML(body, html`
      <div class="card">
        <div class="row between"><label class="field" style="max-width:220px">Date<input type="date" data-date value="${date}" max="${todayIST()}"></label>
        <div class="right"><div class="muted small">${bills.length} bills · ${fmtDate(date)}</div><div style="font-size:22px;font-weight:800">${money(sum)}</div></div></div>
      </div>
      <div class="card"><div class="list" data-list>
        ${bills.length ? bills.map((b) => html`<div class="list-item clickable" data-bill="${b.id}">
          <div class="grow"><div class="title">${b.kind === 'quick' ? 'Quick total' : 'Bill'} · ${b.bill_no}</div>
          <div class="meta">${fmtTime(b.created_at)} · ${payLabel(b.payment_summary)}${b.customer_name ? ' · ' + b.customer_name : ''}${b.operator ? ' · ' + b.operator : ''}</div></div>
          ${cancelled.has(b.id) ? html`<span class="badge red">Cancelled</span>` : refundedIds.has(b.id) ? html`<span class="badge amber">Refund</span>` : ''}
          <b class="num">${money(b.total)}</b></div>`) : html`<div class="empty">No bills on this date</div>`}
      </div></div>`);
    $('[data-date]', body).onchange = (e) => { S.historyDate = e.target.value; history(body); };
    $('[data-list]', body).onclick = (e) => { const r = e.target.closest('[data-bill]'); if (r) showBill(r.dataset.bill, () => history(body)); };
  }

  async function showBill(id, onChanged) {
    const d = await billDetail(ctx.repo, id);
    const text = receiptText(d, ctx.settings);
    const phone = (d.bill.customer_phone || '').replace(/\D/g, '');
    openModal({
      title: `Bill ${d.bill.bill_no}`,
      body: html`
        <div class="row" style="margin-bottom:10px"><span class="badge ${STATUS_BADGE[d.status]}">${d.status}</span>${d.bill.stock_override ? html`<span class="badge amber">sold below stock</span>` : ''}</div>
        <div class="receipt">${text}</div>
        ${d.refunds.length ? html`<h3 style="margin-top:12px">Cancellations / refunds</h3>${d.refunds.map((r) => html`<div class="list-item"><div class="grow"><div class="title">${r.type === 'cancel' ? 'Cancelled' : 'Refund'} ${money(r.amount)}</div><div class="meta">${fmtDate(r.business_date)} · ${r.reason}</div></div></div>`)}` : ''}
        <div class="modal-foot">
          <button class="btn" data-print>Print</button>
          <button class="btn" data-share>Share</button>
          ${phone ? html`<a class="btn" target="_blank" rel="noopener" href="https://wa.me/${phone.length === 10 ? '91' + phone : phone}?text=${encodeURIComponent(text)}">WhatsApp</a>` : ''}
          ${d.status !== 'cancelled' ? html`<button class="btn" data-refund>Refund</button><button class="btn danger" data-cancel>Cancel bill</button>` : ''}
        </div>`,
      onMount: (el, close) => {
        $('[data-print]', el).onclick = () => printHtml(`<div class="receipt">${text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</div>`);
        $('[data-share]', el).onclick = async () => {
          try {
            if (navigator.share) await navigator.share({ title: `Bill ${d.bill.bill_no}`, text });
            else { await navigator.clipboard.writeText(text); toast('Receipt copied'); }
          } catch { /* user cancelled */ }
        };
        $('[data-cancel]', el)?.addEventListener('click', async () => {
          close();
          const res = await openModal({
            title: `Cancel bill ${d.bill.bill_no}?`,
            body: html`<form data-f class="stack"><p>The bill stays in history marked as cancelled. ${money(d.refundable)} will be reversed by the original payment methods.</p>
              <label class="field">Reason<input name="reason" required autofocus placeholder="e.g. entered by mistake"></label>
              ${d.items.length ? html`<label class="check"><input type="checkbox" name="restock" checked> Return ingredients to stock (food was not made)</label>` : ''}
              <div class="modal-foot"><button type="button" class="btn" data-close>Back</button><button class="btn danger solid">Cancel bill</button></div></form>`,
            onMount: (m, c2) => $('[data-f]', m).onsubmit = (e) => { e.preventDefault(); c2({ reason: e.target.reason.value, restock: !!e.target.restock?.checked }); },
          });
          if (!res) return;
          const ok = !ctx.settings.refund_requires_pin || await authorize(ctx.repo, `Cancel bill ${d.bill.bill_no}`);
          if (!ok) return;
          try { await cancelBill(ctx.repo, id, { ...res, authorized: true }); toast('Bill cancelled'); onChanged?.(); } catch (e) { showError(e); }
        });
        $('[data-refund]', el)?.addEventListener('click', async () => {
          close();
          const res = await openModal({
            title: `Refund on ${d.bill.bill_no}`,
            body: html`<form data-f class="stack"><p class="small muted">Up to ${money(d.refundable)} can be refunded.</p>
              <label class="field">Amount (₹)<input name="amount" inputmode="decimal" required autofocus></label>
              <label class="field">Refund by<select name="method">${['cash', 'upi', ...(d.netByMethod.credit > 0 ? ['credit'] : []), 'other'].map((m) => html`<option value="${m}">${METHOD_LABEL[m]}</option>`)}</select></label>
              <label class="field">Reason<input name="reason" required></label>
              <div class="modal-foot"><button type="button" class="btn" data-close>Back</button><button class="btn primary">Record refund</button></div></form>`,
            onMount: (m, c2) => $('[data-f]', m).onsubmit = (e) => { e.preventDefault(); c2({ amount: paiseFrom(e.target.amount.value), method: e.target.method.value, reason: e.target.reason.value }); },
          });
          if (!res) return;
          const ok = !ctx.settings.refund_requires_pin || await authorize(ctx.repo, `Refund ${money(res.amount || 0)} on bill ${d.bill.bill_no}`);
          if (!ok) return;
          try { await refundBill(ctx.repo, id, { ...res, authorized: true }); toast('Refund recorded'); onChanged?.(); } catch (e) { showError(e); }
        });
      },
    });
  }

  shell();
  const onResize = () => { if (S.tab === 'pos') { const body = $('[data-body]', root); if (body) drawPanel(body); } };
  window.addEventListener('resize', onResize);
  return () => window.removeEventListener('resize', onResize);
}

export { raw };
