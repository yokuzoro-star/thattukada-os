// Products (menu items) and recipes.
//
// stock_mode decides how a sale affects stock, so nothing is counted twice:
//   'recipe'   – sale deducts the configured ingredients (prepared food: chai, dosa…)
//   'finished' – sale deducts the product's own stock (bought-in / packaged items)
//   'none'     – no stock effect (no recipe configured yet)
// A product can never be both recipe-based and finished-stock tracked.
//
// Recipes are versioned: saving a recipe creates a NEW recipe record + items and points
// the product at it. Old versions remain, and every bill line keeps its own snapshot of
// the recipe and costs used at the moment of sale, so history is never rewritten.

import { uuid } from '../core/ids.js';
import { fmtMoney } from '../core/money.js';
import { convert, normalizeUnit, roundQty } from '../core/units.js';
import { AppError, requireText, indexBy, byName } from './common.js';

export async function listProducts(repo, { activeOnly = false } = {}) {
  const all = await repo.all('products');
  return all.filter((p) => !activeOnly || p.active).sort((a, b) => (a.sort ?? 999) - (b.sort ?? 999) || byName(a, b));
}

/** Create or update a product. price is paise or null (not set yet). */
export async function saveProduct(repo, data) {
  const name = requireText(data.name, 'Product name');
  let price = data.price;
  if (price !== null && price !== undefined && price !== '') {
    price = Number(price);
    if (!Number.isInteger(price) || price < 0) throw new AppError('invalid', 'Price must be a valid amount');
  } else price = null;
  const stockMode = data.stock_mode || 'none';
  if (!['recipe', 'finished', 'none'].includes(stockMode)) throw new AppError('invalid', 'Bad stock mode');

  const all = await repo.all('products');
  if (all.some((p) => p.id !== data.id && p.name.trim().toLowerCase() === name.toLowerCase())) {
    throw new AppError('duplicate', `A product called "${name}" already exists`);
  }
  if (data.id) {
    const old = await repo.get('products', data.id);
    if (!old) throw new AppError('not_found', 'Product not found');
    if (stockMode === 'recipe' && !old.recipe_id) throw new AppError('invalid', 'Configure a recipe first to use recipe-based stock');
    const rec = { ...old, name, ml_name: data.ml_name ?? old.ml_name, category: data.category ?? old.category, price, active: data.active ?? old.active, stock_mode: stockMode, sort: data.sort ?? old.sort };
    const changes = [];
    if (old.price !== price) changes.push(`price ${old.price == null ? 'unset' : fmtMoney(old.price)} → ${price == null ? 'unset' : fmtMoney(price)}`);
    if (old.name !== name) changes.push(`name "${old.name}" → "${name}"`);
    if (old.active !== rec.active) changes.push(rec.active ? 'activated' : 'deactivated');
    if (old.stock_mode !== stockMode) changes.push(`stock mode ${old.stock_mode} → ${stockMode}`);
    return repo.update('products', rec, { action: 'product_updated', summary: `${name}: ${changes.join(', ') || 'details edited'}` });
  }
  if (stockMode === 'recipe') throw new AppError('invalid', 'Save the product first, then configure its recipe');
  return repo.insert('products', { id: uuid(), name, ml_name: data.ml_name || '', category: data.category || 'Other', price, active: data.active ?? true, stock_mode: stockMode, recipe_id: null, sort: all.length },
    { action: 'product_created', summary: `${name} created` });
}

export async function getRecipe(repo, recipeId) {
  if (!recipeId) return null;
  const recipe = await repo.get('recipes', recipeId);
  if (!recipe) return null;
  const items = await repo.byIndex('recipe_items', 'recipe_id', recipeId);
  return { ...recipe, items };
}

export async function recipeHistory(repo, productId) {
  const versions = await repo.byIndex('recipes', 'product_id', productId);
  return versions.sort((a, b) => b.version - a.version);
}

/**
 * Save a new recipe version.
 * lines: [{ ingredient_id, qty, unit }] — qty per ONE serving, in any unit compatible
 * with the ingredient's stock unit (e.g. ml for a litre ingredient).
 */
export async function saveRecipe(repo, productId, lines, notes = '') {
  const product = await repo.get('products', productId);
  if (!product) throw new AppError('not_found', 'Product not found');
  if (product.stock_mode === 'finished') {
    throw new AppError('invalid', `${product.name} is tracked as finished stock. Switch it off before adding a recipe (prevents double-counting).`);
  }
  const ings = indexBy(await repo.all('ingredients'));
  const clean = [];
  const seen = new Set();
  for (const l of lines) {
    if (!l.ingredient_id) continue;
    const ing = ings.get(l.ingredient_id);
    if (!ing) throw new AppError('invalid', 'Unknown ingredient in recipe');
    if (seen.has(ing.id)) throw new AppError('invalid', `${ing.name} is listed twice`);
    seen.add(ing.id);
    const q = Number(l.qty);
    if (!(q > 0)) throw new AppError('invalid', `Quantity for ${ing.name} must be above 0`);
    const unit = normalizeUnit(l.unit || ing.unit);
    let base;
    try { base = convert(q, unit, ing.unit); } catch { throw new AppError('invalid', `${ing.name} is stocked in ${ing.unit}; ${unit} cannot be converted`); }
    clean.push({ ingredient_id: ing.id, qty: roundQty(base), entered_qty: q, entered_unit: unit, unit: normalizeUnit(ing.unit) });
  }
  const versions = await repo.byIndex('recipes', 'product_id', productId);
  const version = versions.reduce((m, r) => Math.max(m, r.version), 0) + 1;
  const u = repo.uow();
  const recipe = u.insert('recipes', { product_id: productId, version, notes: String(notes || '') });
  for (const l of clean) u.insert('recipe_items', { recipe_id: recipe.id, ...l });
  u.update('products', { ...product, recipe_id: clean.length ? recipe.id : null, stock_mode: clean.length ? 'recipe' : 'none' });
  u.audit('recipe_saved', 'recipes', recipe.id, `${product.name} recipe v${version}: ${clean.length} ingredient(s)`);
  await u.commit();
  return recipe;
}

/**
 * Cost a product from its current recipe at current average ingredient costs.
 * Returns per-line costs and the margin picture. Costs are paise (fractional allowed).
 */
export function costRecipe(product, recipe, ingredientsById, stock) {
  const lines = (recipe?.items || []).map((it) => {
    const ing = ingredientsById.get(it.ingredient_id);
    const unitCost = stock.avgCost(it.ingredient_id);
    return { ...it, name: ing?.name || '?', unit_cost: unitCost, cost: it.qty * unitCost, missing_cost: !(unitCost > 0) };
  });
  const cost = lines.reduce((s, l) => s + l.cost, 0);
  const price = product.price;
  const contribution = price == null ? null : price - cost;
  return {
    lines,
    cost,
    price,
    contribution,
    margin_pct: price ? (contribution / price) * 100 : null,
    complete: lines.length > 0 && lines.every((l) => !l.missing_cost),
  };
}
