// First-run setup and starter data.
// Starter products are created WITHOUT prices: the owner must enter real selling prices.
// Starter ingredients have a name and unit only — no stock, no cost. Nothing here is
// sample financial data.

import { seedId, uuid } from '../core/ids.js';
import { nowIso } from '../core/time.js';
import { DEFAULT_SETTINGS, AppError, requireText } from './common.js';
import { hashPin, validPinFormat } from './auth.js';
import { SYNCED_STORES } from '../data/schema.js';

export const STARTER_PRODUCTS = [
  { slug: 'chai', name: 'Chai', ml_name: 'ചായ', category: 'Tea & Coffee' },
  { slug: 'vada', name: 'Vada', ml_name: 'വട', category: 'Snacks' },
  { slug: 'dosa', name: 'Dosa', ml_name: 'ദോശ', category: 'Breakfast' },
  { slug: 'appam', name: 'Appam', ml_name: 'അപ്പം', category: 'Breakfast' },
  { slug: 'bread-omelette', name: 'Bread Omelette', ml_name: 'ബ്രെഡ് ഓംലെറ്റ്', category: 'Snacks' },
  { slug: 'coffee', name: 'Coffee', ml_name: 'കാപ്പി', category: 'Tea & Coffee' },
  { slug: 'porotta', name: 'Porotta', ml_name: 'പൊറോട്ട', category: 'Breakfast' },
];

export const STARTER_INGREDIENTS = [
  { slug: 'milk', name: 'Milk', ml_name: 'പാൽ', unit: 'litre' },
  { slug: 'tea-powder', name: 'Tea powder', ml_name: 'ചായപ്പൊടി', unit: 'kg' },
  { slug: 'sugar', name: 'Sugar', ml_name: 'പഞ്ചസാര', unit: 'kg' },
  { slug: 'rice', name: 'Rice', ml_name: 'അരി', unit: 'kg' },
  { slug: 'wheat-flour', name: 'Wheat flour / Maida', ml_name: 'മൈദ', unit: 'kg' },
  { slug: 'coconut', name: 'Coconut', ml_name: 'തേങ്ങ', unit: 'piece' },
  { slug: 'cooking-oil', name: 'Cooking oil', ml_name: 'എണ്ണ', unit: 'litre' },
  { slug: 'eggs', name: 'Eggs', ml_name: 'മുട്ട', unit: 'piece' },
  { slug: 'bread', name: 'Bread', ml_name: 'ബ്രെഡ്', unit: 'packet' },
  { slug: 'vegetables', name: 'Vegetables', ml_name: 'പച്ചക്കറി', unit: 'kg' },
  { slug: 'coffee-powder', name: 'Coffee powder', ml_name: 'കാപ്പിപ്പൊടി', unit: 'kg' },
  { slug: 'urad-dal', name: 'Urad dal', ml_name: 'ഉഴുന്ന്', unit: 'kg' },
];

export async function isSetUp(repo) {
  return !!repo.shopId && !!(await repo.get('shops', repo.shopId));
}

/**
 * Create the shop on this device.
 * opts: { shopName, ownerName, deviceName, deviceCode, pin?, seedIngredients, shopId? }
 */
export async function setupShop(repo, opts) {
  const shopName = requireText(opts.shopName, 'Shop name');
  const deviceCode = String(opts.deviceCode || 'A').trim().toUpperCase();
  if (!/^[A-Z0-9]{1,3}$/.test(deviceCode)) throw new AppError('invalid', 'Device code must be 1–3 letters/digits');
  if (opts.pin && !validPinFormat(opts.pin)) throw new AppError('invalid', 'PIN must be 4 to 8 digits');

  repo.shopId = opts.shopId || uuid();
  await repo.setMeta('shop_id', repo.shopId);
  const owner = String(opts.ownerName || 'Owner').trim();
  repo.user = owner;
  await repo.setMeta('current_user', owner);

  const u = repo.uow();
  u.insert('shops', { id: repo.shopId, name: shopName, currency: 'INR', timezone: 'Asia/Kolkata' });
  const settings = { ...DEFAULT_SETTINGS, shop_name: shopName };
  if (opts.pin) Object.assign(settings, await pinFields(opts.pin));
  u.insert('settings', { ...settings, seed_untouched: true }); // a joining device adopts the shop's settings
  u.insert('users', { id: uuid(), name: owner, role: 'owner', active: true });
  u.insert('device_registry', { id: repo.deviceId, name: opts.deviceName || 'Device', code: deviceCode, platform: guessPlatform(), registered_at: nowIso() });
  for (const p of STARTER_PRODUCTS) {
    u.insert('products', { id: seedId('product', p.slug), name: p.name, ml_name: p.ml_name, category: p.category, price: null, active: true, stock_mode: 'none', recipe_id: null, sort: STARTER_PRODUCTS.indexOf(p), seed_untouched: true });
  }
  if (opts.seedIngredients !== false) {
    for (const i of STARTER_INGREDIENTS) {
      u.insert('ingredients', { id: seedId('ingredient', i.slug), name: i.name, ml_name: i.ml_name, unit: i.unit, min_stock: 0, supplier_id: null, active: true, seed_untouched: true });
    }
  }
  u.audit('shop_setup', 'shops', repo.shopId, `Shop "${shopName}" set up on device ${deviceCode}`);
  await u.commit();
  return repo.shopId;
}

async function pinFields(pin) { const { hash, salt } = await hashPin(pin); return { pin_hash: hash, pin_salt: salt }; }

function guessPlatform() {
  const ua = globalThis.navigator?.userAgent || '';
  if (/Android/i.test(ua)) return 'android';
  if (/Windows/i.test(ua)) return 'windows';
  if (/iPhone|iPad/i.test(ua)) return 'ios';
  return ua ? 'other' : 'node';
}

export async function thisDevice(repo) {
  return (await repo.get('device_registry', repo.deviceId)) || { id: repo.deviceId, code: 'A', name: 'Device' };
}

/** Register this device in a shop that was joined from the cloud. */
export async function registerDevice(repo, { deviceName, deviceCode }) {
  const code = String(deviceCode || 'B').trim().toUpperCase();
  if (!/^[A-Z0-9]{1,3}$/.test(code)) throw new AppError('invalid', 'Device code must be 1–3 letters/digits');
  const others = (await repo.all('device_registry')).filter((d) => d.id !== repo.deviceId);
  if (others.some((d) => d.code === code)) throw new AppError('invalid', `Device code ${code} is already used by "${others.find((d) => d.code === code).name}"`);
  const existing = await repo.get('device_registry', repo.deviceId);
  const rec = { ...(existing || { id: repo.deviceId, registered_at: nowIso() }), name: deviceName || 'Device', code, platform: guessPlatform() };
  return existing ? repo.update('device_registry', rec, { action: 'device_updated', summary: `Device ${code}` })
    : repo.insert('device_registry', rec, { action: 'device_registered', summary: `Device ${code} registered` });
}

/** A brand-new device joins an existing cloud shop (data then arrives via sync pull). */
export async function joinShop(repo, shopId, userName) {
  repo.shopId = shopId;
  await repo.setMeta('shop_id', shopId);
  if (userName) { repo.user = userName; await repo.setMeta('current_user', userName); }
}

/**
 * A device that was set up on its own (and may already hold bills) joins another shop:
 * every local record is re-labelled with the new shop id and queued for upload.
 * Untouched starter records give way to the shop's real data on first sync.
 * Nothing is deleted except this device's own placeholder shop header.
 */
export async function adoptShop(repo, newShopId) {
  const old = repo.shopId;
  if (old === newShopId) return 0;
  const t = nowIso();
  const ops = [];
  let n = 0;
  for (const store of SYNCED_STORES) {
    for (const r of await repo.all(store)) {
      if (store === 'shops' && r.id === old) { ops.push({ type: 'delete', store, key: r.id }); continue; }
      ops.push({ type: 'put', store, value: { ...r, shop_id: newShopId, rev: 0, sync_status: 'pending' } });
      ops.push({ type: 'put', store: 'sync_queue', value: { key: `${store}:${r.id}`, store, id: r.id, queued_at: t, attempts: 0 } });
      n++;
    }
  }
  ops.push({ type: 'put', store: 'meta', value: { key: 'shop_id', value: newShopId } });
  ops.push({ type: 'put', store: 'meta', value: { key: 'sync_cursor', value: 0 } });
  ops.push({ type: 'put', store: 'meta', value: { key: 'sync_seen', value: 0 } });
  await repo.adapter.write(ops);
  repo.shopId = newShopId;
  return n;
}
