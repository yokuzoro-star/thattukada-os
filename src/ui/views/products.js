// Products, prices, categories, activation, recipes with costing, product-wise sales & margins.
import { html, setHTML, $, $$, toast, showError, openModal, paiseFrom, rupeesStr, formValues } from '../dom.js';
import { money, ownerGate, periodPicker, wirePeriod, rangeOf, rangeLabel, warningsBox } from '../ui-common.js';
import { listProducts, saveProduct, saveRecipe, getRecipe, costRecipe, recipeHistory } from '../../domain/products.js';
import { listIngredients } from '../../domain/inventory.js';
import { loadPeriod, productSales, estimateWarnings } from '../../domain/reports.js';
import { indexBy } from '../../domain/common.js';
import { compatibleUnits, UNITS, fmtQty } from '../../core/units.js';
import { fmtPct } from '../../core/money.js';
import { fmtDateTime } from '../../core/time.js';

const state = { tab: 'items', kind: 'month' };

export async function render(root, ctx) {
  const repo = ctx.repo;
  const [products, ings] = await Promise.all([listProducts(repo), listIngredients(repo)]);
  const ingById = indexBy(ings);
  const costs = new Map();
  for (const p of products) if (p.recipe_id) costs.set(p.id, costRecipe(p, await getRecipe(repo, p.recipe_id), ingById, repo.stock));

  setHTML(root, html`
    <div class="page-head"><div><h1>Products</h1><div class="sub">Menu items, prices and recipes</div></div>
      <button class="btn primary" data-new>+ Add product</button></div>
    <div class="tabs"><button class="${state.tab === 'items' ? 'active' : ''}" data-tab="items">Menu & recipes</button><button class="${state.tab === 'sales' ? 'active' : ''}" data-tab="sales">Sales & margins</button></div>
    <div data-body></div>`);
  $$('[data-tab]', root).forEach((b) => b.onclick = () => { state.tab = b.dataset.tab; render(root, ctx); });
  $('[data-new]', root).onclick = () => editProduct(null);
  const body = $('[data-body]', root);
  if (state.tab === 'sales') return salesTab(body);

  setHTML(body, html`
    ${products.some((p) => p.price == null) ? html`<div class="notice amber">Items marked “No price” cannot be billed until you set a price.</div>` : ''}
    <div class="card"><div class="table-wrap"><table class="t">
      <thead><tr><th>Item</th><th>Category</th><th class="num">Price</th><th>Stock</th><th class="num">Cost / unit</th><th class="num">Margin</th><th></th></tr></thead>
      <tbody>${products.map((p) => {
        const c = costs.get(p.id);
        const fcost = p.stock_mode === 'finished' ? repo.stock.avgCost(p.id) : null;
        const cost = c ? c.cost : fcost;
        const margin = cost != null && p.price ? ((p.price - cost) / p.price) * 100 : null;
        return html`<tr>
          <td><b>${p.name}</b> ${p.active ? '' : html`<span class="badge">inactive</span>`}<div class="ml">${p.ml_name || ''}</div></td>
          <td class="small">${p.category || ''}</td>
          <td class="num">${p.price == null ? html`<span class="badge amber">No price</span>` : money(p.price)}</td>
          <td class="small">${p.stock_mode === 'recipe' ? 'Recipe' : p.stock_mode === 'finished' ? `Finished (${fmtQty(repo.stock.qty(p.id))})` : html`<span class="muted">No recipe</span>`}</td>
          <td class="num">${cost != null ? money(Math.round(cost), { decimals: true }) : '—'}${c && !c.complete ? html` <span class="badge amber" title="Some ingredients have no purchase cost yet">?</span>` : ''}</td>
          <td class="num ${margin != null && margin < 0 ? 'neg' : ''}">${margin != null ? fmtPct(margin) : '—'}</td>
          <td class="right" style="white-space:nowrap"><button class="btn sm" data-edit="${p.id}">Edit</button> ${p.stock_mode !== 'finished' ? html`<button class="btn sm soft" data-recipe="${p.id}">Recipe</button>` : ''}</td>
        </tr>`;
      })}</tbody></table></div>
      <p class="small muted">Cost / unit uses the current average purchase cost of each ingredient. Bills keep the cost at the time of sale, so changing a recipe or price never changes past reports.</p>
    </div>`);
  $$('[data-edit]', body).forEach((b) => b.onclick = () => editProduct(products.find((p) => p.id === b.dataset.edit)));
  $$('[data-recipe]', body).forEach((b) => b.onclick = () => editRecipe(products.find((p) => p.id === b.dataset.recipe)));

  async function editProduct(p) {
    if (!(await ownerGate(ctx, p ? `Edit ${p.name}` : 'Add a product'))) return;
    const cats = ctx.settings.product_categories;
    const res = await openModal({
      title: p ? `Edit ${p.name}` : 'Add product',
      body: html`<form data-f class="stack">
        <div class="form-grid two">
          <label class="field">Name<input name="name" required value="${p?.name || ''}" autofocus></label>
          <label class="field">Malayalam name (optional)<input name="ml_name" value="${p?.ml_name || ''}"></label>
          <label class="field">Selling price (₹)<input name="price" inputmode="decimal" value="${rupeesStr(p?.price)}" placeholder="Not set"></label>
          <label class="field">Category<select name="category">${cats.map((c) => html`<option ${p?.category === c ? 'selected' : ''}>${c}</option>`)}</select></label>
        </div>
        <label class="field">How does a sale affect stock?
          <select name="stock_mode">
            <option value="none" ${p?.stock_mode === 'none' || !p ? 'selected' : ''}>No stock tracking (until a recipe is added)</option>
            <option value="recipe" ${p?.stock_mode === 'recipe' ? 'selected' : ''} ${p?.recipe_id ? '' : 'disabled'}>Deduct recipe ingredients ${p?.recipe_id ? '' : '(add a recipe first)'}</option>
            <option value="finished" ${p?.stock_mode === 'finished' ? 'selected' : ''}>Finished / packaged item — count its own stock</option>
          </select>
          <span class="help">Prepared food uses a recipe. Bought-in items (biscuit packets, soda) use finished stock. Never both, so nothing is counted twice.</span></label>
        <label class="check"><input type="checkbox" name="active" ${!p || p.active ? 'checked' : ''}> Active (shown on the billing screen)</label>
        <div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div></form>`,
      onMount: (el, close) => $('[data-f]', el).onsubmit = (e) => { e.preventDefault(); close(formValues(e.target)); },
    });
    if (!res) return;
    try {
      await saveProduct(repo, { ...(p || {}), name: res.name, ml_name: res.ml_name, price: paiseFrom(res.price), category: res.category, stock_mode: res.stock_mode, active: res.active === 'on' });
      toast('Saved');
      render(root, ctx);
    } catch (e) { showError(e); }
  }

  async function editRecipe(p) {
    if (!(await ownerGate(ctx, `Edit the recipe of ${p.name}`))) return;
    const current = await getRecipe(repo, p.recipe_id);
    const versions = await recipeHistory(repo, p.id);
    let lines = (current?.items || []).map((i) => ({ ingredient_id: i.ingredient_id, qty: i.entered_qty ?? i.qty, unit: i.entered_unit ?? i.unit }));
    if (!lines.length) lines = [{ ingredient_id: '', qty: '', unit: '' }];
    const activeIngs = ings.filter((i) => i.active !== false);
    openModal({
      title: `Recipe: ${p.name}`,
      wide: true,
      body: html`<p class="small muted">Quantities for <b>one serving</b>. Example only — enter what your shop actually uses. Saving creates a new recipe version; past bills keep their old recipe.</p>
        <div data-lines></div>
        <button class="btn sm soft" data-addline>+ Add ingredient</button>
        <div data-cost style="margin-top:12px"></div>
        ${versions.length ? html`<details style="margin-top:10px"><summary class="small">Recipe history (${versions.length} version${versions.length > 1 ? 's' : ''})</summary>${versions.map((v) => html`<div class="small muted">v${v.version} · ${fmtDateTime(v.created_at)}${v.id === p.recipe_id ? ' · current' : ''}</div>`)}</details>` : ''}
        <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" data-save>Save recipe</button></div>`,
      onMount: (el, close) => {
        const draw = () => {
          setHTML($('[data-lines]', el), html`${lines.map((l, i) => {
            const ing = ingById.get(l.ingredient_id);
            const units = ing ? compatibleUnits(ing.unit) : [];
            return html`<div class="form-grid three" style="grid-template-columns:2fr 1fr 1fr auto;align-items:end;margin-bottom:8px">
              <label class="field">Ingredient<select data-i="${i}" data-k="ingredient_id"><option value="">Choose…</option>${activeIngs.map((x) => html`<option value="${x.id}" ${x.id === l.ingredient_id ? 'selected' : ''}>${x.name} (${x.unit})</option>`)}</select></label>
              <label class="field">Qty<input data-i="${i}" data-k="qty" inputmode="decimal" value="${l.qty}"></label>
              <label class="field">Unit<select data-i="${i}" data-k="unit">${units.map((u) => html`<option value="${u}" ${u === (l.unit || ing?.unit) ? 'selected' : ''}>${UNITS[u]?.label || u}</option>`)}</select></label>
              <button class="icon-btn" data-rm="${i}" aria-label="Remove">×</button></div>`;
          })}`);
          $$('[data-i]', el).forEach((inp) => {
            // Qty updates the costing live while typing, so the layout settles before the next tap.
            inp[inp.dataset.k === 'qty' ? 'oninput' : 'onchange'] = () => {
              const l = lines[Number(inp.dataset.i)];
              l[inp.dataset.k] = inp.value;
              if (inp.dataset.k === 'ingredient_id') { l.unit = ingById.get(inp.value)?.unit || ''; draw(); } else showCost();
            };
          });
          $$('[data-rm]', el).forEach((b) => b.onclick = () => { lines.splice(Number(b.dataset.rm), 1); draw(); });
          showCost();
        };
        const showCost = () => {
          const items = [];
          for (const l of lines) {
            const ing = ingById.get(l.ingredient_id);
            if (!ing || !(Number(l.qty) > 0)) continue;
            let q = Number(l.qty);
            try { q = (UNITS[l.unit || ing.unit] && UNITS[ing.unit]) ? q * UNITS[l.unit || ing.unit].factor / UNITS[ing.unit].factor : q; } catch { /* custom unit */ }
            items.push({ ingredient_id: ing.id, qty: q, unit: ing.unit });
          }
          const c = costRecipe(p, { items }, ingById, repo.stock);
          setHTML($('[data-cost]', el), html`<div class="card flat" style="background:var(--green-50)">
            <table class="t"><thead><tr><th>Ingredient</th><th class="num">Qty</th><th class="num">Cost/unit</th><th class="num">Cost</th></tr></thead><tbody>
            ${c.lines.map((x) => html`<tr><td>${x.name}</td><td class="num">${fmtQty(x.qty, x.unit)}</td><td class="num">${x.missing_cost ? html`<span class="badge amber">no cost yet</span>` : money(Math.round(x.unit_cost * 100) / 100, { decimals: true }) + '/' + x.unit}</td><td class="num">${money(Math.round(x.cost), { decimals: true })}</td></tr>`)}
            <tr class="total"><td colspan="3">Ingredient cost per serving</td><td class="num">${money(Math.round(c.cost), { decimals: true })}</td></tr></tbody></table>
            <div class="row between" style="margin-top:8px"><span>Selling price <b>${p.price == null ? 'not set' : money(p.price)}</b></span>
            <span>Contribution <b class="${c.contribution < 0 ? 'neg' : ''}">${c.contribution == null ? '—' : money(Math.round(c.contribution), { decimals: true })}</b></span>
            <span>Margin <b>${c.margin_pct == null ? '—' : fmtPct(c.margin_pct)}</b></span></div>
            ${!c.complete && c.lines.length ? html`<p class="small muted">Costs come from purchases. Enter purchases for ingredients marked “no cost yet”.</p>` : ''}</div>`);
        };
        $('[data-addline]', el).onclick = () => { lines.push({ ingredient_id: '', qty: '', unit: '' }); draw(); };
        $('[data-save]', el).onclick = async () => {
          try {
            await saveRecipe(repo, p.id, lines.filter((l) => l.ingredient_id));
            toast('Recipe saved'); close(); render(root, ctx);
          } catch (e) { showError(e); }
        };
        draw();
      },
    });
  }

  async function salesTab(body) {
    const range = rangeOf(state);
    const d = await loadPeriod(repo, range);
    const rows = productSales(d);
    const tot = rows.reduce((a, r) => ({ qty: a.qty + r.qty, revenue: a.revenue + r.revenue, cost: a.cost + r.cost }), { qty: 0, revenue: 0, cost: 0 });
    const quick = d.bills.filter((b) => b.kind === 'quick' && !d.cancelledBillIds.has(b.id));
    setHTML(body, html`
      ${periodPicker(state)}
      <div class="card" style="margin-top:12px"><div class="card-head"><h3>Product-wise sales · ${rangeLabel(range)}</h3></div>
      ${warningsBox(estimateWarnings(d))}
      <div class="table-wrap"><table class="t"><thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Sales</th><th class="num">Ingredient cost</th><th class="num">Contribution</th><th class="num">Margin</th></tr></thead>
      <tbody>${rows.map((r) => html`<tr><td>${r.name}${r.cost_complete ? '' : html` <span class="badge amber" title="Cost incomplete">est.</span>`}</td><td class="num">${r.qty}</td><td class="num">${money(r.revenue)}</td><td class="num">${money(r.cost)}</td><td class="num ${r.contribution < 0 ? 'neg' : ''}">${money(r.contribution)}</td><td class="num">${fmtPct(r.margin_pct)}</td></tr>`)}
      ${rows.length ? html`<tr class="total"><td>Itemised total</td><td class="num">${tot.qty}</td><td class="num">${money(tot.revenue)}</td><td class="num">${money(tot.cost)}</td><td class="num">${money(tot.revenue - tot.cost)}</td><td class="num">${fmtPct(tot.revenue ? ((tot.revenue - tot.cost) / tot.revenue) * 100 : 0)}</td></tr>` : ''}
      ${quick.length ? html`<tr><td>Quick-total sales (not itemised)</td><td class="num">${quick.length} bills</td><td class="num">${money(quick.reduce((s, b) => s + b.subtotal, 0))}</td><td class="num">unknown</td><td></td><td></td></tr>` : ''}
      </tbody></table></div>
      ${!rows.length && !quick.length ? html`<div class="empty">No sales in this period</div>` : ''}
      <p class="small muted">Sales shown before bill-level discounts; cancelled bills excluded.</p></div>`);
    wirePeriod(body, state, () => salesTab(body));
  }
}
