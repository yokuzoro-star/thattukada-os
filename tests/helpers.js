// Test helpers: a fresh in-memory "device" with the shop set up and known prices/recipes.
import { MemoryAdapter } from '../src/data/memory-adapter.js';
import { Repo } from '../src/data/repo.js';
import { setupShop } from '../src/domain/setup.js';
import { saveProduct, saveRecipe } from '../src/domain/products.js';
import { createPurchase } from '../src/domain/purchases.js';
import { setClock, istToIso } from '../src/core/time.js';
import { seedId } from '../src/core/ids.js';

export const P = (slug) => seedId('product', slug);
export const I = (slug) => seedId('ingredient', slug);

/** Freeze the clock at an IST wall time. */
export function at(date, time = '10:00') { const ms = Date.parse(istToIso(date, time)); setClock(() => ms); return ms; }

export async function newDevice(opts = {}) {
  const repo = await new Repo(new MemoryAdapter()).init();
  if (opts.setup !== false) {
    await setupShop(repo, { shopName: "Rameshannan's Thattukada", ownerName: 'Owner', deviceName: opts.deviceName || 'Phone', deviceCode: opts.code || 'A', seedIngredients: true });
  }
  return repo;
}

/**
 * Prices: Chai ₹12, Vada ₹10, Dosa ₹30 (test values, not the shop's real prices).
 * Chai recipe: Milk 100 ml, Tea powder 5 g, Sugar 10 g.
 * Purchases: Milk 10 L for ₹550, Tea powder 1 kg ₹400, Sugar 2 kg ₹90 (₹45/kg).
 * => cost of one chai = 0.1×5500 + 0.005×40000 + 0.01×4500 = 550 + 200 + 45 = 795 paise.
 */
export async function standardShop(repo) {
  for (const [slug, price] of [['chai', 1200], ['vada', 1000], ['dosa', 3000]]) {
    const p = await repo.get('products', P(slug));
    await saveProduct(repo, { ...p, price });
  }
  await saveRecipe(repo, P('chai'), [
    { ingredient_id: I('milk'), qty: 100, unit: 'ml' },
    { ingredient_id: I('tea-powder'), qty: 5, unit: 'g' },
    { ingredient_id: I('sugar'), qty: 10, unit: 'g' },
  ]);
  await createPurchase(repo, {
    supplier_name: 'Milma Agency', payment_status: 'paid', payment_method: 'upi',
    items: [
      { item_kind: 'ingredient', item_id: I('milk'), qty: 10, unit: 'litre', total: 55000 },
      { item_kind: 'ingredient', item_id: I('tea-powder'), qty: 1, unit: 'kg', total: 40000 },
      { item_kind: 'ingredient', item_id: I('sugar'), qty: 2, unit: 'kg', unit_cost: 4500 },
    ],
  });
}

export const cash = (amount) => [{ method: 'cash', amount }];
