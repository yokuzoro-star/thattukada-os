// Other Sales (stationery and miscellaneous) screens: Today, Sell, Products, Stock, Reports, Expenses.
import { html, setHTML, $, $$, toast, showError, openModal, paiseFrom, rupeesStr, formValues, download, confirmBox } from '../dom.js';
import { money, kpi, periodPicker, wirePeriod, rangeOf, rangeLabel, ownerGate } from '../ui-common.js';
import { methodButtons, wireMethodButtons, methodName, askReason, reversalBadges, moduleExpensesView, METHODS } from '../biz-common.js';
import { saveOtherProduct, otherStock, sellOther, reverseOtherSale, addOtherStock, lowStockOther, otherSummary, OTHER_CATEGORIES, STOCK_TYPES } from '../../domain/other-sales.js';
import { toCSV } from '../../domain/backup.js';
import { csvMoney } from '../../core/money.js';
import { todayIST, fmtDate, fmtTime } from '../../core/time.js';
import { barChart } from '../charts.js';

const cart = new Map(); // product_id -> qty
const sellState = { method: 'cash' };
const repState = { kind: 'week' };
const prodState = { showInactive: false };
const today = () => ({ from: todayIST(), to: todayIST() });
const byName = (a, b) => a.name.localeCompare(b.name);

export async function render(root, ctx) {
  const sub = ctx.params?.[0] || '';
  const screens = { '': todayView, sell: sellView, products: productsView, stock: stockView, reports: reportsView, expenses: (r, c) => moduleExpensesView(r, c, 'other', 'Other Sales') };
  return (screens[sub] || todayView)(root, ctx);
}

function lowStockBox(low) {
  if (!low.length) return '';
  return html`<div class="notice amber"><b>Low stock:</b> ${low.map((l) => `${l.product.name} (${l.qty})`).join(', ')} — <a href="#/other/stock">add stock</a></div>`;
}

function salesList(sales, reversed, withUndo) {
  if (!sales.length) return html`<div class="empty">No sales yet</div>`;
  return html`<div class="list">${sales.map((s) => html`<div class="list-item">
    <div class="grow"><div class="title">${s.items.map((l) => `${Math.abs(l.qty)}× ${l.name}`).join(', ')}${reversalBadges(s, reversed)}</div>
      <div class="meta">${s.sale_no} · ${fmtTime(s.created_at)} · ${methodName(s.method)}${s.stock_override ? ' · sold without stock' : ''}</div></div>
    <b class="num ${s.total < 0 ? 'neg' : ''}">${money(s.total)}</b>
    ${withUndo && !s.reversal_of && !reversed.has(s.id) ? html`<button class="btn sm ghost" data-rev="${s.id}">Undo</button>` : ''}</div>`)}</div>`;
}

function wireUndo(root, ctx, sales, again) {
  $$('[data-rev]', root).forEach((b) => b.onclick = async () => {
    const sale = sales.find((x) => x.id === b.dataset.rev);
    if (!(await ownerGate(ctx, `Undo sale ${sale.sale_no} (${money(sale.total)})`))) return;
    const reason = await askReason('Undo sale', `Items go back into stock and a reversal of ${money(-sale.total)} is recorded. The original stays in history.`);
    if (!reason) return;
    try { await reverseOtherSale(ctx.repo, sale.id, reason); toast('Sale reversed'); again(); } catch (err) { showError(err); }
  });
}

// ------------------------------------------------------------------ Today
async function todayView(root, ctx) {
  const [s, low] = await Promise.all([otherSummary(ctx.repo, today()), lowStockOther(ctx.repo)]);
  const reversed = new Set(s.sales.filter((x) => x.reversal_of).map((x) => x.reversal_of));
  const recent = s.sales.slice().sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, 8);
  setHTML(root, html`
    <div class="page-head"><div><h1>Other Sales — today</h1><div class="sub">${fmtDate(todayIST())} · stationery and other items, kept apart from the tea shop</div></div>
      <div class="row"><a class="btn primary lg" href="#/other/sell">🧾 Sell items</a><a class="btn" href="#/other/products">Products</a></div></div>
    ${lowStockBox(low)}
    <div class="kpis">
      ${kpi('Sales today', money(s.revenue), { cls: 'primary', hint: `${s.sale_count} sale(s)` })}
      ${kpi('Gross profit (estimate)', money(s.gross_profit), { hint: s.cost_missing_lines ? `${s.cost_missing_lines} item line(s) without a purchase price` : 'sales − purchase price of items sold' })}
      ${kpi('Cash received', money(s.by_method.cash))}
      ${kpi('UPI received', money(s.by_method.upi))}
    </div>
    <div class="card"><div class="card-head"><h3>Today's sales</h3><a class="btn sm ghost" href="#/other/sell">All today ›</a></div>${salesList(recent, reversed, false)}</div>`);
}

// ------------------------------------------------------------------ Sell
async function sellView(root, ctx) {
  const [all, stock, s] = await Promise.all([ctx.repo.all('other_products'), otherStock(ctx.repo), otherSummary(ctx.repo, today())]);
  const products = all.filter((p) => p.active).sort(byName);
  const byId = new Map(all.map((p) => [p.id, p]));
  for (const id of [...cart.keys()]) if (!byId.get(id)?.active) cart.delete(id);
  const todays = s.sales.slice().sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  const reversed = new Set(s.sales.filter((x) => x.reversal_of).map((x) => x.reversal_of));
  const again = () => sellView(root, ctx);
  setHTML(root, html`
    <div class="page-head"><div><h1>Sell items</h1><div class="sub">Tap an item to add it. Prices come from Products.</div></div></div>
    ${!products.length ? html`<div class="card"><div class="empty">No products yet. <a href="#/other/products">Add your first product</a> (pens, notebooks…).</div></div>` : html`
    <div class="grid two roomy">
      <div class="card"><div class="product-grid" data-grid>${products.map((p) => {
        const q = cart.get(p.id) || 0;
        return html`<button class="ptile ${q ? 'in-cart' : ''} ${p.selling_price == null ? 'noprice' : ''}" data-add="${p.id}">
          <div><div class="pname">${p.name}</div><div class="pml">${p.category}${stock.has(p.id) ? ` · ${stock.get(p.id)} left` : ''}</div></div>
          <div class="pprice">${p.selling_price == null ? 'Set price' : money(p.selling_price)}</div>
          ${q ? html`<span class="qty-badge">${q}</span><span class="minus" data-minus="${p.id}" role="button" aria-label="Remove one ${p.name}">−</span>` : ''}</button>`;
      })}</div></div>
      <div class="card" data-cart></div>
    </div>`}
    <div class="card"><div class="card-head"><h3>Today's sales</h3><b>${money(s.revenue)}</b></div>${salesList(todays, reversed, true)}</div>`);
  wireUndo(root, ctx, todays, again);
  if (!products.length) return;

  const drawCart = () => {
    const lines = [...cart].map(([id, q]) => ({ p: byId.get(id), q }));
    const total = lines.reduce((n, l) => n + l.q * l.p.selling_price, 0);
    setHTML($('[data-cart]', root), !lines.length ? html`<h3>Current sale</h3><div class="empty">Tap items to add them.</div>` : html`
      <div class="card-head"><h3>Current sale</h3><button class="btn sm ghost" data-clear>Clear</button></div>
      ${lines.map(({ p, q }) => html`<div class="cart-line">
        <div><div class="nm">${p.name}</div><div class="each">${money(p.selling_price)} each${stock.has(p.id) ? ` · ${stock.get(p.id)} in stock` : ''}</div></div>
        <div class="lt">${money(p.selling_price * q)}</div>
        <div class="qtyctl"><button class="icon-btn" data-dec="${p.id}" aria-label="Less">−</button><b>${q}</b><button class="icon-btn" data-inc="${p.id}" aria-label="More">+</button></div>
        <div class="right"><button class="btn sm ghost" data-del="${p.id}">Remove</button></div></div>`)}
      <div class="totals"><div class="r grand"><span>Total</span><span class="num">${money(total)}</span></div></div>
      ${methodButtons(sellState.method)}
      <button class="btn primary lg block" data-save style="margin-top:10px">Save sale</button>`);
    const box = $('[data-cart]', root);
    wireMethodButtons(box, (m) => { sellState.method = m; });
    $('[data-clear]', box)?.addEventListener('click', () => { cart.clear(); again(); });
    $$('[data-inc]', box).forEach((b) => b.onclick = () => { cart.set(b.dataset.inc, cart.get(b.dataset.inc) + 1); again(); });
    $$('[data-dec]', box).forEach((b) => b.onclick = () => { const q = cart.get(b.dataset.dec) - 1; q > 0 ? cart.set(b.dataset.dec, q) : cart.delete(b.dataset.dec); again(); });
    $$('[data-del]', box).forEach((b) => b.onclick = () => { cart.delete(b.dataset.del); again(); });
    $('[data-save]', box)?.addEventListener('click', () => save(false));
  };
  const save = async (allowNegative) => {
    try {
      const sale = await sellOther(ctx.repo, { items: [...cart].map(([product_id, qty]) => ({ product_id, qty })), method: sellState.method, allowNegative });
      cart.clear();
      toast(`Saved ${sale.sale_no} — ${money(sale.total)}`);
      again();
    } catch (err) {
      if (err.code !== 'oversell') return showError(err);
      if (await confirmBox(err.message, { title: 'Not enough stock recorded', okText: 'Sell anyway', detail: 'Stock will go below zero. Add the missing stock later in Stock so the count is right.' })) save(true);
    }
  };
  $('[data-grid]', root).onclick = async (e) => {
    const minus = e.target.closest('[data-minus]');
    if (minus) { const q = cart.get(minus.dataset.minus) - 1; q > 0 ? cart.set(minus.dataset.minus, q) : cart.delete(minus.dataset.minus); again(); return; }
    const t = e.target.closest('[data-add]');
    if (!t) return;
    const p = byId.get(t.dataset.add);
    if (p.selling_price == null) { productDialog(ctx, p, again); return; }
    cart.set(p.id, (cart.get(p.id) || 0) + 1);
    again();
  };
  drawCart();
}

// ------------------------------------------------------------------ Products
async function productsView(root, ctx) {
  const [all, stock] = await Promise.all([ctx.repo.all('other_products'), otherStock(ctx.repo)]);
  const list = all.filter((p) => prodState.showInactive || p.active).sort(byName);
  setHTML(root, html`
    <div class="page-head"><div><h1>Products</h1><div class="sub">Stationery and other items. Prices stay empty until you enter them.</div></div>
      <button class="btn primary" data-add>+ Add product</button></div>
    <div class="card"><div class="card-head"><h3>${list.length} product(s)</h3><label class="check"><input type="checkbox" data-inactive ${prodState.showInactive ? 'checked' : ''}> Show hidden</label></div>
      ${list.length ? html`<div class="table-wrap"><table class="t"><thead><tr><th>Product</th><th class="num">Cost</th><th class="num">Price</th><th class="num">Stock</th><th></th></tr></thead><tbody>
        ${list.map((p) => html`<tr><td><b>${p.name}</b>${p.active ? '' : html` <span class="badge">hidden</span>`}<div class="tiny muted">${p.category}</div></td>
          <td class="num">${p.purchase_price == null ? html`<span class="muted">not set</span>` : money(p.purchase_price)}</td>
          <td class="num">${p.selling_price == null ? html`<span class="badge amber">not set</span>` : money(p.selling_price)}</td>
          <td class="num">${stock.has(p.id) ? html`<b class="${stock.get(p.id) <= p.low_stock_level ? 'neg' : ''}">${stock.get(p.id)}</b>` : html`<span class="muted tiny">not tracked</span>`}</td>
          <td class="right"><button class="btn sm ghost" data-edit="${p.id}">Edit</button></td></tr>`)}
      </tbody></table></div>` : html`<div class="empty">No products yet</div>`}</div>`);
  const again = () => productsView(root, ctx);
  $('[data-inactive]', root).onchange = (e) => { prodState.showInactive = e.target.checked; again(); };
  $('[data-add]', root).onclick = () => productDialog(ctx, {}, again);
  $$('[data-edit]', root).forEach((b) => b.onclick = () => productDialog(ctx, all.find((p) => p.id === b.dataset.edit), again));
}

async function productDialog(ctx, p, done) {
  if (!(await ownerGate(ctx, p.id ? `Edit ${p.name}` : 'Add a product'))) return;
  const cats = [...new Set([...OTHER_CATEGORIES, ...(await ctx.repo.all('other_products')).map((x) => x.category)])];
  openModal({
    title: p.id ? `Edit ${p.name}` : 'Add product',
    body: html`<form data-f class="stack"><div class="form-grid two">
      <label class="field">Name<input name="name" required autofocus value="${p.name || ''}"></label>
      <label class="field">Category<select name="category">${cats.map((c) => html`<option ${(p.category || 'Pens') === c ? 'selected' : ''}>${c}</option>`)}</select></label>
      <label class="field">Purchase price per item (₹)<input name="purchase_price" inputmode="decimal" value="${rupeesStr(p.purchase_price)}" placeholder="optional"></label>
      <label class="field">Selling price (₹)<input name="selling_price" inputmode="decimal" value="${rupeesStr(p.selling_price)}" placeholder="needed to sell"></label>
      <label class="check"><input type="checkbox" name="track_stock" ${p.track_stock ? 'checked' : ''}> Keep stock count</label>
      <label class="field">Low-stock alert at<input name="low_stock_level" type="number" min="0" inputmode="numeric" value="${p.low_stock_level ?? 0}"></label>
      ${p.id ? html`<label class="check"><input type="checkbox" name="active" ${p.active ? 'checked' : ''}> Show on the Sell screen</label>` : html`<label class="field">Opening stock (if counting)<input name="opening" type="number" min="0" inputmode="numeric"></label>`}
      </div>
      <div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div></form>`,
    onMount: (el, close) => {
      $('[data-f]', el).onsubmit = async (e) => {
        e.preventDefault();
        const f = e.target;
        const v = formValues(f);
        try {
          const saved = await saveOtherProduct(ctx.repo, { ...p, name: v.name, category: v.category, purchase_price: paiseFrom(v.purchase_price), selling_price: paiseFrom(v.selling_price), track_stock: f.track_stock.checked, low_stock_level: Number(v.low_stock_level) || 0, active: p.id ? f.active.checked : true });
          if (!p.id && saved.track_stock && Number(v.opening) > 0) await addOtherStock(ctx.repo, { product_id: saved.id, qty: Number(v.opening), type: 'opening', unit_cost: saved.purchase_price });
          toast('Product saved'); close(); done();
        } catch (err) { showError(err); }
      };
    },
  });
}

// ------------------------------------------------------------------ Stock
async function stockView(root, ctx) {
  const [all, stock, low, movs] = await Promise.all([ctx.repo.all('other_products'), otherStock(ctx.repo), lowStockOther(ctx.repo), ctx.repo.all('other_stock_movements')]);
  const tracked = all.filter((p) => p.track_stock && p.active).sort(byName);
  const recent = movs.sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, 15);
  setHTML(root, html`
    <div class="page-head"><div><h1>Stock</h1><div class="sub">Only products with “Keep stock count” on. Stock = stock added − items sold.</div></div></div>
    ${lowStockBox(low)}
    <div class="grid two roomy">
      <div class="card"><h3>Stock levels</h3>${tracked.length ? html`<div class="list">${tracked.map((p) => html`<div class="list-item">
        <div class="grow"><div class="title">${p.name}</div><div class="meta">${p.category} · alert at ${p.low_stock_level}</div></div>
        <b class="num ${stock.get(p.id) <= p.low_stock_level ? 'neg' : ''}">${stock.get(p.id)}</b></div>`)}</div>` : html`<div class="empty">No product keeps a stock count. Turn it on in <a href="#/other/products">Products</a>.</div>`}</div>
      ${tracked.length ? html`<form class="card stack" data-f><h3>Add or correct stock</h3>
        <div class="form-grid two">
          <label class="field">Product<select name="product_id">${tracked.map((p) => html`<option value="${p.id}">${p.name}</option>`)}</select></label>
          <label class="field">Kind<select name="type">${Object.entries(STOCK_TYPES).map(([k, l]) => html`<option value="${k}" ${k === 'purchase' ? 'selected' : ''}>${l}</option>`)}</select></label>
          <label class="field">Quantity<input name="qty" type="number" min="1" inputmode="numeric" required></label>
          <label class="field" data-dir hidden>Direction<select name="dir"><option value="1">Add to stock</option><option value="-1">Remove from stock</option></select></label>
          <label class="field" data-paid>Amount paid (₹)<input name="amount" inputmode="decimal"></label>
          <label class="field" data-paid>Paid by<select name="method">${METHODS.map((m) => html`<option value="${m}">${methodName(m)}</option>`)}</select></label>
          <label class="field">Date<input type="date" name="date" value="${todayIST()}" max="${todayIST()}"></label>
          <label class="field">Note / reason<input name="reason"></label>
        </div>
        <button class="btn primary lg">Save</button></form>` : ''}
    </div>
    <div class="card"><h3>Recent stock entries</h3>${recent.length ? html`<div class="list">${recent.map((m) => html`<div class="list-item">
      <div class="grow"><div class="title">${m.name}: ${m.qty > 0 ? '+' : ''}${m.qty}</div><div class="meta">${fmtDate(m.business_date)} · ${STOCK_TYPES[m.type] || m.type}${m.reason ? ' · ' + m.reason : ''}</div></div>
      ${m.amount ? html`<b class="num">${money(m.amount)}</b>` : ''}</div>`)}</div>` : html`<div class="empty">No stock entries yet</div>`}</div>`);
  const f = $('[data-f]', root);
  if (!f) return;
  const toggle = () => {
    $$('[data-paid]', f).forEach((x) => { x.hidden = f.type.value !== 'purchase'; });
    $('[data-dir]', f).hidden = f.type.value !== 'adjustment';
  };
  f.type.onchange = toggle; toggle();
  f.onsubmit = async (e) => {
    e.preventDefault();
    const v = formValues(f);
    const p = all.find((x) => x.id === v.product_id);
    if (['adjustment', 'return'].includes(v.type) && !(await ownerGate(ctx, `Change stock of ${p.name}`))) return;
    const n = Math.abs(Number(v.qty));
    try {
      await addOtherStock(ctx.repo, { product_id: v.product_id, type: v.type, qty: v.type === 'adjustment' ? n * Number(v.dir) : n, unit_cost: p.purchase_price, amount: v.type === 'purchase' ? paiseFrom(v.amount) : 0, method: v.method, business_date: v.date, reason: v.reason });
      toast('Stock saved'); stockView(root, ctx);
    } catch (err) { showError(err); }
  };
}

// ------------------------------------------------------------------ Reports
async function reportsView(root, ctx) {
  const range = rangeOf(repState);
  const s = await otherSummary(ctx.repo, range);
  const byMonth = s.daily.length > 62;
  const buckets = new Map();
  for (const d of s.daily) { const k = byMonth ? d.date.slice(0, 7) : d.date; buckets.set(k, (buckets.get(k) || 0) + d.revenue); }
  setHTML(root, html`
    <div class="page-head"><div><h1>Other Sales reports</h1><div class="sub">${rangeLabel(range)}</div></div><button class="btn" data-csv>Download sales (CSV)</button></div>
    <div class="card">${periodPicker(repState)}</div>
    ${s.cost_missing_lines ? html`<div class="notice amber">${s.cost_missing_lines} item line(s) were sold without a purchase price, so gross profit is overstated. Add purchase prices in Products.</div>` : ''}
    <div class="kpis">
      ${kpi('Net', money(s.net), { cls: 'primary', hint: 'gross profit − expenses' })}
      ${kpi('Sales', money(s.revenue), { hint: `${s.sale_count} sale(s)` })}
      ${kpi('Gross profit (estimate)', money(s.gross_profit))}
      ${kpi('Expenses', money(s.expenses))}
      ${kpi('Cash received', money(s.by_method.cash))}
      ${kpi('UPI received', money(s.by_method.upi))}
      ${kpi('Paid for stock', money(s.purchases_paid), { hint: 'money spent on stock, not a cost of sales' })}
    </div>
    <div class="card"><h3>Sales ${byMonth ? 'by month' : 'by day'}</h3>${barChart([...buckets].map(([k, v]) => ({ label: byMonth ? k : fmtDate(k).slice(0, 5), value: v })))}</div>
    <div class="card"><h3>By product</h3>${s.by_product.length ? html`<div class="table-wrap"><table class="t"><thead><tr><th>Product</th><th class="num">Qty</th><th class="num">Sales</th><th class="num">Profit (est.)</th></tr></thead><tbody>
      ${s.by_product.map((r) => html`<tr><td>${r.name}</td><td class="num">${r.qty}</td><td class="num">${money(r.revenue)}</td><td class="num">${money(r.profit)}</td></tr>`)}</tbody></table></div>` : html`<div class="empty">No sales in this period</div>`}</div>`);
  wirePeriod(root, repState, () => reportsView(root, ctx));
  $('[data-csv]', root).onclick = () => {
    const rows = s.sales.slice().sort((a, b) => (a.created_at < b.created_at ? -1 : 1)).flatMap((x) => x.items.map((l) => [fmtDate(x.business_date), x.sale_no, l.name, l.category, l.qty, csvMoney(l.unit_price), l.cost_known ? csvMoney(l.unit_cost) : '', csvMoney(l.line_total), methodName(x.method), x.reversal_of ? 'reversal' : '']));
    download(`other-sales-${range.from}-to-${range.to}.csv`, toCSV(['Date', 'Sale no', 'Item', 'Category', 'Qty', 'Price', 'Cost', 'Line total', 'Method', 'Note'], rows), 'text/csv');
  };
}
