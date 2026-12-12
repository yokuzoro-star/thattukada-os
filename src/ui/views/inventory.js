// Raw-material & finished-product inventory: stock levels, low-stock alerts, wastage,
// adjustments, physical stock count, item ledger.
import { html, setHTML, $, $$, toast, showError, openModal, confirmBox, authorize, paiseFrom, formValues } from '../dom.js';
import { money, ownerGate } from '../ui-common.js';
import { stockOverview, saveIngredient, recordMovement, recordStockCount, itemLedger, MOVEMENT_TYPES } from '../../domain/inventory.js';
import { listSuppliers } from '../../domain/purchases.js';
import { fmtQty, compatibleUnits, convert, UNITS, UNIT_KEYS } from '../../core/units.js';
import { todayIST, fmtDate } from '../../core/time.js';

const state = { show: 'active' };

export async function render(root, ctx) {
  const repo = ctx.repo;
  const ml = ctx.settings.show_malayalam !== false;
  const { ingredients, finished } = await stockOverview(repo);
  const list = ingredients.filter((i) => state.show === 'all' || i.active !== false);
  const totalValue = [...ingredients, ...finished].reduce((s, r) => s + Math.max(0, r.value), 0);
  const lowCount = [...ingredients, ...finished].filter((r) => r.low || r.negative).length;

  setHTML(root, html`
    <div class="page-head"><div><h1>Inventory</h1><div class="sub">Stock value ${money(Math.round(totalValue))} · ${lowCount ? html`<span class="neg">${lowCount} low</span>` : 'no low stock'}</div></div>
      <div class="row"><button class="btn" data-count>Stock count</button><a class="btn soft" href="#/purchases">+ Purchase</a><button class="btn primary" data-add>+ Ingredient</button></div></div>
    <div class="notice">Stock goes <b>up</b> with Purchases and <b>down</b> automatically when items with a recipe are sold. Record wastage and own use here.</div>
    <div class="card">
      <div class="card-head"><h3>Raw materials</h3><div class="chips"><button class="chip ${state.show === 'active' ? 'active' : ''}" data-show="active">Active</button><button class="chip ${state.show === 'all' ? 'active' : ''}" data-show="all">All</button></div></div>
      ${list.length ? html`<div class="table-wrap"><table class="t">
        <thead><tr><th>Ingredient</th><th class="num">In stock</th><th class="num">Minimum</th><th class="num">Avg cost</th><th class="num">Value</th><th></th></tr></thead>
        <tbody>${list.map((r) => html`<tr>
          <td><b>${r.name}</b>${ml && r.ml_name ? html` <span class="ml">${r.ml_name}</span>` : ''}${r.active === false ? html` <span class="badge">inactive</span>` : ''}</td>
          <td class="num">${r.negative ? html`<span class="badge red">${fmtQty(r.qty, r.unit)}</span>` : r.low ? html`<span class="badge amber">${fmtQty(r.qty, r.unit)}</span>` : fmtQty(r.qty, r.unit)}</td>
          <td class="num muted">${r.min_stock ? fmtQty(r.min_stock, r.unit) : '—'}</td>
          <td class="num">${r.avg_cost ? money(Math.round(r.avg_cost * 100) / 100, { decimals: true }) + '/' + (UNITS[r.unit]?.label || r.unit) : html`<span class="muted">—</span>`}</td>
          <td class="num">${money(Math.round(r.value))}</td>
          <td class="right" style="white-space:nowrap"><button class="btn sm soft" data-move="ingredient:${r.id}">Use / waste</button> <button class="btn sm" data-ledger="ingredient:${r.id}">History</button> <button class="btn sm ghost" data-edit="${r.id}">Edit</button></td>
        </tr>`)}</tbody></table></div>` : html`<div class="empty">No ingredients yet. Add your first ingredient.</div>`}
    </div>
    <div class="card">
      <div class="card-head"><h3>Finished / packaged products</h3><a class="btn sm ghost" href="#/products">Set up in Products ›</a></div>
      ${finished.length ? html`<div class="table-wrap"><table class="t"><thead><tr><th>Product</th><th class="num">In stock</th><th class="num">Avg cost</th><th class="num">Value</th><th></th></tr></thead>
        <tbody>${finished.map((r) => html`<tr><td><b>${r.name}</b></td><td class="num">${r.negative ? html`<span class="badge red">${fmtQty(r.qty)}</span>` : fmtQty(r.qty)}</td><td class="num">${money(Math.round(r.avg_cost))}</td><td class="num">${money(Math.round(r.value))}</td>
          <td class="right" style="white-space:nowrap"><button class="btn sm soft" data-move="product:${r.id}">Waste / adjust</button> <button class="btn sm" data-ledger="product:${r.id}">History</button></td></tr>`)}</tbody></table></div>
        <p class="small muted">Opening quantity, purchases, sales and wastage are all in each item's history. Closing quantity = the “In stock” figure.</p>`
        : html`<p class="small muted">Optional. For bought-in items you resell as they are (biscuit packets, soda bottles…), set “Finished / packaged item” on the product. Prepared food should use recipes instead, so nothing is counted twice.</p>`}
    </div>`);

  $$('[data-show]', root).forEach((b) => b.onclick = () => { state.show = b.dataset.show; render(root, ctx); });
  $('[data-add]', root).onclick = () => editIngredient(null);
  $('[data-count]', root).onclick = () => stockCount();
  $$('[data-edit]', root).forEach((b) => b.onclick = () => editIngredient(ingredients.find((i) => i.id === b.dataset.edit)));
  $$('[data-move]', root).forEach((b) => b.onclick = () => { const [kind, id] = b.dataset.move.split(':'); movement(kind, [...ingredients, ...finished].find((x) => x.id === id)); });
  $$('[data-ledger]', root).forEach((b) => b.onclick = () => { const [, id] = b.dataset.ledger.split(':'); ledger([...ingredients, ...finished].find((x) => x.id === id)); });

  async function editIngredient(ing) {
    if (!(await ownerGate(ctx, ing ? `Edit ${ing.name}` : 'Add an ingredient'))) return;
    const sups = await listSuppliers(repo);
    const res = await openModal({
      title: ing ? `Edit ${ing.name}` : 'Add ingredient',
      body: html`<form data-f class="stack">
        <div class="form-grid two">
          <label class="field">Name<input name="name" required value="${ing?.name || ''}" autofocus></label>
          <label class="field">Malayalam name (optional)<input name="ml_name" value="${ing?.ml_name || ''}"></label>
          <label class="field">Stock unit<input name="unit" list="unitList" required value="${ing?.unit || 'kg'}"><datalist id="unitList">${UNIT_KEYS.map((u) => html`<option value="${u}">`)}</datalist>
            <span class="help">kg, g, litre, ml, piece, dozen, packet… or your own</span></label>
          <label class="field">Low-stock alert at (minimum)<input name="min_stock" inputmode="decimal" value="${ing?.min_stock || ''}"></label>
          <label class="field">Usual supplier<select name="supplier_id"><option value="">—</option>${sups.map((s) => html`<option value="${s.id}" ${ing?.supplier_id === s.id ? 'selected' : ''}>${s.name}</option>`)}</select></label>
        </div>
        ${!ing ? html`<div class="form-grid two"><label class="field">Opening stock (optional)<input name="opening_qty" inputmode="decimal" placeholder="0"></label>
          <label class="field">Value of opening stock (₹)<input name="opening_cost" inputmode="decimal" placeholder="what it cost"></label></div>` : html`<label class="check"><input type="checkbox" name="active" ${ing.active !== false ? 'checked' : ''}> Active</label>`}
        <div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div></form>`,
      onMount: (el, close) => $('[data-f]', el).onsubmit = (e) => { e.preventDefault(); close(formValues(e.target)); },
    });
    if (!res) return;
    try {
      await saveIngredient(repo, { ...(ing || {}), name: res.name, ml_name: res.ml_name, unit: res.unit, min_stock: Number(res.min_stock || 0), supplier_id: res.supplier_id || null,
        active: ing ? res.active === 'on' : true, opening_qty: Number(res.opening_qty || 0), opening_cost: paiseFrom(res.opening_cost) || 0 });
      toast('Saved'); render(root, ctx);
    } catch (e) { showError(e); }
  }

  async function movement(kind, item) {
    const types = ['wastage', 'consumption', 'return', 'adjustment', 'opening'];
    const units = compatibleUnits(item.unit);
    const res = await openModal({
      title: `${item.name}: record stock change`,
      body: html`<form data-f class="stack">
        <p class="small muted">In stock now: <b>${fmtQty(item.qty, item.unit)}</b></p>
        <label class="field">What happened?<select name="type">${types.map((t) => html`<option value="${t}">${t === 'consumption' ? 'Used (staff food / own use)' : t === 'adjustment' ? 'Correction (+ or −)' : t === 'opening' ? 'Opening stock (+, with cost)' : MOVEMENT_TYPES[t].label}</option>`)}</select></label>
        <div class="form-grid two"><label class="field">Quantity <span class="help">For a correction, use − to reduce</span><input name="qty" inputmode="decimal" required autofocus></label>
          <label class="field">Unit<select name="unit">${units.map((u) => html`<option value="${u}" ${u === item.unit ? 'selected' : ''}>${UNITS[u]?.label || u}</option>`)}</select></label></div>
        <label class="field">Value (₹) <span class="help">Only for opening stock</span><input name="cost" inputmode="decimal"></label>
        <div class="form-grid two"><label class="field">Reason / note<input name="reason" placeholder="e.g. milk spoiled"></label><label class="field">Date<input type="date" name="date" value="${todayIST()}" max="${todayIST()}"></label></div>
        <div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div></form>`,
      onMount: (el, close) => $('[data-f]', el).onsubmit = (e) => { e.preventDefault(); close(formValues(e.target)); },
    });
    if (!res) return;
    const qty = Number(res.qty);
    const input = { item_kind: kind, item_id: item.id, type: res.type, qty, unit: res.unit, reason: res.reason, business_date: res.date };
    if (res.type === 'opening') {
      const baseQty = convert(qty, res.unit, item.unit);
      input.unit_cost = baseQty > 0 ? (paiseFrom(res.cost) || 0) / baseQty : 0; // cost per stock unit
    }
    try {
      await recordMovement(repo, input);
    } catch (e) {
      if (e.code !== 'negative_stock') return showError(e);
      if (!(await confirmBox(e.message + '. Record it anyway? Stock will show below zero until a purchase is entered.', { okText: 'Record anyway' }))) return;
      if (ctx.settings.negative_stock_requires_pin && !(await authorize(repo, 'Allow stock to go below zero'))) return;
      try { await recordMovement(repo, { ...input, override: true }); } catch (e2) { return showError(e2); }
    }
    toast('Stock updated'); render(root, ctx);
  }

  async function ledger(item) {
    const rows = await itemLedger(repo, item.id);
    openModal({
      title: `${item.name} — stock history`,
      wide: true,
      body: html`<p class="small muted">Now: <b>${fmtQty(item.qty, item.unit)}</b> worth ${money(Math.round(item.value))}</p>
        <div class="table-wrap"><table class="t"><thead><tr><th>Date</th><th>Type</th><th class="num">Qty</th><th class="num">Value</th><th>Note</th></tr></thead>
        <tbody>${rows.slice(0, 300).map((r) => html`<tr><td>${fmtDate(r.business_date)}</td><td>${r.type === 'sale' ? 'Sold' : MOVEMENT_TYPES[r.type]?.label || r.type}${r.override ? html` <span class="badge amber">override</span>` : ''}</td>
          <td class="num ${r.qty < 0 ? 'neg' : 'pos'}">${r.qty > 0 ? '+' : ''}${fmtQty(r.qty, item.unit)}</td><td class="num">${money(Math.round(r.value))}</td><td class="small">${r.reason || ''}</td></tr>`)}</tbody></table></div>
        ${rows.length > 300 ? html`<p class="small muted">Showing latest 300 entries.</p>` : ''}${!rows.length ? html`<div class="empty">No movements yet</div>` : ''}`,
    });
  }

  async function stockCount() {
    if (!(await ownerGate(ctx, 'Record a physical stock count'))) return;
    const items = [...ingredients.filter((i) => i.active !== false), ...finished];
    const res = await openModal({
      title: 'Physical stock count',
      wide: true,
      body: html`<form data-f class="stack"><p class="small muted">Count what is actually in the shop and enter it. Leave blank to skip an item. Differences are recorded as stock corrections and appear in the P&L as “stock count differences” — this is also how ingredient use from quick-total sales gets costed.</p>
        <div class="table-wrap"><table class="t"><thead><tr><th>Item</th><th class="num">System says</th><th>Counted</th></tr></thead>
        <tbody>${items.map((r) => html`<tr><td>${r.name}</td><td class="num">${fmtQty(r.qty, r.unit)}</td><td style="max-width:140px"><input name="${r.kind}:${r.id}" inputmode="decimal" placeholder="${UNITS[r.unit]?.label || r.unit}"></td></tr>`)}</tbody></table></div>
        <label class="field">Note<input name="__reason" value="Physical stock count"></label>
        <div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save count</button></div></form>`,
      onMount: (el, close) => $('[data-f]', el).onsubmit = (e) => { e.preventDefault(); close(formValues(e.target)); },
    });
    if (!res) return;
    const counts = Object.entries(res).filter(([k, v]) => k.includes(':') && String(v).trim() !== '').map(([k, v]) => { const [item_kind, item_id] = k.split(':'); return { item_kind, item_id, counted: Number(v) }; });
    try { const n = await recordStockCount(repo, counts, { reason: res.__reason }); toast(n ? `${n} item(s) corrected` : 'Everything matched'); render(root, ctx); } catch (e) { showError(e); }
  }
}
