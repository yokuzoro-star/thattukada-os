// App bootstrap, routing, navigation and background sync wiring.

import { IdbAdapter } from '../data/idb-adapter.js';
import { Repo } from '../data/repo.js';
import { SyncEngine } from '../sync/sync-engine.js';
import { SupabaseCloud } from '../sync/supabase-adapter.js';
import { isSetUp } from '../domain/setup.js';
import { getSettings } from '../domain/common.js';
import { autoBackup } from '../domain/backup.js';
import { runUpgrades } from '../domain/upgrade.js';
import { todayIST, fmtDateTime, istDate } from '../core/time.js';
import { html, $, setHTML, toast, showError, openModal } from './dom.js';

export const NAV = [
  { id: 'dashboard', label: 'Dashboard', ml: 'ഡാഷ്ബോർഡ്', ico: '📊' },
  { id: 'billing', label: 'Billing', ml: 'ബില്ല്', ico: '🧾' },
  { id: 'products', label: 'Products', ml: 'വിഭവങ്ങൾ', ico: '🍵' },
  { id: 'inventory', label: 'Inventory', ml: 'സ്റ്റോക്ക്', ico: '📦' },
  { id: 'purchases', label: 'Purchases', ml: 'വാങ്ങൽ', ico: '🛒' },
  { id: 'expenses', label: 'Expenses', ml: 'ചെലവ്', ico: '💸' },
  { id: 'customers', label: 'Customers / Udhar', short: 'Udhar', ml: 'കടം', ico: '👥' },
  { id: 'cash', label: 'Cash Closing', short: 'Cash', ml: 'ക്യാഷ്', ico: '💰' },
  { id: 'reports', label: 'Reports', ml: 'റിപ്പോർട്ട്', ico: '📈' },
  { id: 'settings', label: 'Settings', ml: 'ക്രമീകരണം', ico: '⚙️' },
];
const BOTTOM = ['dashboard', 'billing', 'inventory', 'customers'];

// The other businesses. Each has its own screens under #/<id>/<sub>, its own colour and its
// own navigation; the Thattukada navigation above is not changed by them.
export const WORKSPACES = {
  home: { label: 'All businesses', accent: '', letter: '★' },
  lottery: {
    label: 'Lottery', accent: 'ws-lottery', letter: 'L', ico: '🎟️',
    nav: [
      { id: '', label: 'Today', ico: '📊' },
      { id: 'sell', label: 'Sell tickets', short: 'Sell', ico: '🎟️' },
      { id: 'stock', label: 'Ticket stock', short: 'Stock', ico: '📦' },
      { id: 'commission', label: 'Commission', ico: '💵' },
      { id: 'prizes', label: 'Prizes', ico: '🏆' },
      { id: 'closing', label: 'Day closing', ico: '💰' },
      { id: 'reports', label: 'Reports', ico: '📈' },
      { id: 'expenses', label: 'Expenses', ico: '💸' },
    ],
    bottom: ['', 'sell', 'stock', 'prizes'],
  },
  other: {
    label: 'Other Sales', accent: 'ws-other', letter: 'O', ico: '✏️',
    nav: [
      { id: '', label: 'Today', ico: '📊' },
      { id: 'sell', label: 'Sell items', short: 'Sell', ico: '🧾' },
      { id: 'products', label: 'Products', ico: '✏️' },
      { id: 'stock', label: 'Stock', ico: '📦' },
      { id: 'reports', label: 'Reports', ico: '📈' },
      { id: 'expenses', label: 'Expenses', ico: '💸' },
    ],
    bottom: ['', 'sell', 'products', 'stock'],
  },
};
const HOME_NAV = [
  { href: '#/home', id: 'home', label: 'All businesses', short: 'Home', ico: '🏠' },
  { href: '#/billing', id: 'thattukada', label: 'Thattukada (tea shop)', short: 'Tea shop', ico: '🍵' },
  { href: '#/lottery', id: 'lottery', label: 'Lottery', ico: '🎟️' },
  { href: '#/other', id: 'other', label: 'Other Sales', short: 'Other', ico: '✏️' },
];

const ctx = {
  repo: null, cloud: null, sync: null, settings: null, route: null, cleanup: null,
  go(route) { location.hash = '#/' + route; },
  async reloadSettings() { ctx.settings = await getSettings(ctx.repo); renderChrome(); },
  refresh() { return renderRoute(true); },
  connectCloud, disconnectCloud,
};

async function boot() {
  registerSW(); // cache the app for offline use right away, even before setup
  try {
    const repo = new Repo(new IdbAdapter());
    await repo.init();
    ctx.repo = repo;
    window.__thattukada = ctx; // handy for debugging in DevTools
    if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
    await connectCloud({ silent: true });
    if (!(await isSetUp(repo))) {
      document.getElementById('app').classList.add('setup-mode'); // no navigation until the shop exists
      renderChrome();
      $('#pageTitle').textContent = 'First-time setup';
      const m = await import('./views/setup.js');
      await m.render($('#view'), ctx);
      return;
    }
    await startApp();
  } catch (e) {
    console.error(e);
    setHTML($('#view'), html`<div class="card"><h2>Could not start</h2><p>${e.message}</p><p class="muted small">Make sure this browser allows site storage (IndexedDB) and is not in private mode.</p></div>`);
  }
}

export async function startApp() {
  document.getElementById('app').classList.remove('setup-mode');
  ctx.settings = await getSettings(ctx.repo);
  renderChrome();
  window.addEventListener('hashchange', () => renderRoute());
  if (!location.hash || location.hash === '#/' || location.hash === '#/setup') history.replaceState(null, '', '#/billing');
  renderRoute();

  // Refresh the visible screen when synced data arrives from the other device.
  let pending = null;
  ctx.repo.onChange((evt) => {
    if (!evt.remote) { scheduleAutoSync(); return; }
    clearTimeout(pending);
    pending = setTimeout(() => {
      const entering = ctx.route === 'billing' || (WORKSPACES[ctx.route] && ctx.params?.[0] === 'sell');
      if (!entering && !document.querySelector('.modal-backdrop')) renderRoute(true);
    }, 600);
  });
  window.addEventListener('online', () => { updatePill(); runSync(); });
  window.addEventListener('offline', updatePill);
  setInterval(() => { if (navigator.onLine) runSync(); }, 120000);
  setInterval(updatePill, 30000);
  updatePill();
  // v2.1: one-time full re-download so records an older app version skipped are fetched.
  try { await runUpgrades(ctx.repo); } catch (e) { console.warn('Upgrade step failed', e); }
  runSync();
  dailyChores();
}

async function dailyChores() {
  try {
    const last = await ctx.repo.getMeta('last_auto_backup');
    if (!last || istDate(last) !== todayIST()) await autoBackup(ctx.repo);
  } catch (e) { console.warn('Auto backup failed', e); }
}

// ---------------- cloud ----------------
async function connectCloud({ silent = false } = {}) {
  const repo = ctx.repo;
  const config = await repo.getMeta('cloud_config');
  ctx.cloud = null; ctx.sync = null;
  if (!config?.url || !config?.anonKey) { updatePill(); return null; }
  const store = { get: (k) => repo.getMeta(k), set: (k, v) => repo.setMeta(k, v) };
  const cloud = new SupabaseCloud(config, store);
  await cloud.loadSession();
  ctx.cloud = cloud;
  if (cloud.signedIn && (await repo.getMeta('cloud_linked')) === repo.shopId && repo.shopId) {
    ctx.sync = new SyncEngine(repo, cloud);
    ctx.sync.onStatus(() => updatePill());
  }
  updatePill();
  if (!silent && ctx.sync) runSync();
  return cloud;
}

async function disconnectCloud() {
  await ctx.cloud?.signOut();
  await ctx.repo.setMeta('cloud_linked', null);
  ctx.sync = null;
  updatePill();
}

let autoTimer;
function scheduleAutoSync() {
  updatePill();
  if (!ctx.sync) return;
  clearTimeout(autoTimer);
  autoTimer = setTimeout(runSync, 4000);
}

export async function runSync({ manual = false } = {}) {
  if (!ctx.sync) { if (manual) toast('Cloud sync is not set up (Settings → Cloud sync)'); return; }
  if (!navigator.onLine) { if (manual) toast('No internet. Data is safe on this device and will sync later.'); updatePill(); return; }
  const r = await ctx.sync.sync();
  if (manual) r.ok ? toast(`Synced. Sent ${r.pushed.sent}, received ${r.pulled.received}.`) : toast('Sync failed: ' + r.error, { error: true });
  if (r.ok && (r.pushed.conflict || r.pulled.conflicts)) toast('Some changes conflict between devices — see Settings → Cloud sync', { error: true, ms: 6000 });
  updatePill();
}

export async function updatePill() {
  const pill = $('#syncPill');
  if (!pill || !ctx.repo) return;
  const pending = await ctx.repo.count('sync_queue');
  let text, cls;
  if (!ctx.sync) { text = navigator.onLine ? 'Saved on device' : 'Offline · saved'; cls = ''; }
  else {
    const s = await ctx.sync.status();
    if (s.conflicts) { text = `⚠ ${s.conflicts} conflict${s.conflicts > 1 ? 's' : ''}`; cls = 'bad'; }
    else if (s.running) { text = 'Syncing…'; cls = 'warn'; }
    else if (!navigator.onLine) { text = `Offline · ${pending} to sync`; cls = 'warn'; }
    else if (s.last_error && pending) { text = `Sync failed · ${pending} waiting`; cls = 'bad'; }
    else if (pending) { text = `${pending} to sync`; cls = 'warn'; }
    else { text = s.last_sync_at ? `Synced ${ago(s.last_sync_at)}` : 'Not synced yet'; cls = 'ok'; }
  }
  pill.textContent = text;
  pill.className = 'sync-pill ' + cls;
  pill.onclick = () => showSyncDetails();
}

function ago(iso) {
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return fmtDateTime(iso).slice(0, 10);
}

async function showSyncDetails() {
  const pending = await ctx.repo.count('sync_queue');
  const s = ctx.sync ? await ctx.sync.status() : null;
  openModal({
    title: 'Sync status',
    body: html`
      <div class="list">
        <div class="list-item"><div class="grow">Internet</div><b>${navigator.onLine ? 'Online' : 'Offline'}</b></div>
        <div class="list-item"><div class="grow">Cloud sync</div><b>${ctx.sync ? 'Connected (' + (ctx.cloud.email || '') + ')' : 'Not set up'}</b></div>
        <div class="list-item"><div class="grow">Records waiting to upload</div><b>${pending}</b></div>
        ${s ? html`<div class="list-item"><div class="grow">Last successful sync</div><b>${s.last_sync_at ? fmtDateTime(s.last_sync_at) : 'Never'}</b></div>
        <div class="list-item"><div class="grow">Conflicts to resolve</div><b>${s.conflicts}</b></div>
        ${s.last_error ? html`<div class="notice red">Last error: ${s.last_error}</div>` : ''}` : html`<p class="small muted">All data is saved on this device. To share data between the shop phone and the PC, set up cloud sync in Settings.</p>`}
      </div>
      <div class="modal-foot">
        <button class="btn" data-go-settings>Settings</button>
        ${ctx.sync ? html`<button class="btn primary" data-sync>Sync now</button>` : ''}
      </div>`,
    onMount: (el, close) => {
      el.querySelector('[data-sync]')?.addEventListener('click', async () => { close(); await runSync({ manual: true }); });
      el.querySelector('[data-go-settings]').addEventListener('click', () => { close(); ctx.go('settings/cloud'); });
    },
  });
}

// ---------------- chrome & routing ----------------
function renderChrome() {
  const wsId = WORKSPACES[ctx.route] ? ctx.route : null;
  for (const w of Object.values(WORKSPACES)) if (w.accent) document.body.classList.toggle(w.accent, WORKSPACES[wsId]?.accent === w.accent);
  const mark = $('.topbar .brand-mark');
  if (mark) mark.textContent = wsId ? WORKSPACES[wsId].letter : 'T';
  const homeBtn = $('#homeBtn');
  if (homeBtn) homeBtn.classList.toggle('active', wsId === 'home');
  if (wsId) return renderWorkspaceChrome(wsId);
  const ml = ctx.settings?.show_malayalam !== false;
  const current = ctx.route;
  $('#shopName').textContent = ctx.settings?.shop_name || "Rameshannan's Thattukada";
  setHTML($('#sidebar'), html`
    <div class="side-brand"><div class="brand-mark">T</div><div><b>${ctx.settings?.shop_name || 'Thattukada OS'}</b><small>Thattukada OS</small></div></div>
    ${NAV.map((n) => html`<a href="#/${n.id}" class="${current === n.id ? 'active' : ''}"><span class="ico">${n.ico}</span>${n.label}${ml ? html`<span class="ml">${n.ml}</span>` : ''}</a>`)}
    <div class="side-foot">Data is stored on this device first and works offline.</div>`);
  setHTML($('#bottomNav'), html`
    ${BOTTOM.map((id) => { const n = NAV.find((x) => x.id === id); return html`<a href="#/${id}" class="${current === id ? 'active' : ''}"><span class="ico">${n.ico}</span>${n.short || (id === 'dashboard' ? 'Home' : id === 'inventory' ? 'Stock' : n.label)}</a>`; })}
    <button type="button" data-more class="${current && !BOTTOM.includes(current) ? 'active' : ''}"><span class="ico">☰</span>More</button>`);
  $('#bottomNav [data-more]').onclick = showMore;
}

function showMore() {
  const ml = ctx.settings?.show_malayalam !== false;
  openModal({
    title: 'All sections',
    body: html`<div class="list">${NAV.map((n) => html`<a class="list-item clickable" href="#/${n.id}" data-close style="text-decoration:none;color:inherit"><span style="font-size:22px">${n.ico}</span><div class="grow"><div class="title">${n.label}</div>${ml ? html`<div class="meta">${n.ml}</div>` : ''}</div><span class="muted">›</span></a>`)}
      <a class="list-item clickable" href="#/home" data-close style="text-decoration:none;color:inherit"><span style="font-size:22px">🏠</span><div class="grow"><div class="title">All businesses</div><div class="meta">Lottery · Other Sales · combined figures</div></div><span class="muted">›</span></a></div>`,
  });
}

/** Sidebar and bottom bar for the Main Dashboard, Lottery and Other Sales. */
function renderWorkspaceChrome(wsId) {
  const ws = WORKSPACES[wsId];
  const sub = ctx.params?.[0] || '';
  $('#shopName').textContent = wsId === 'home' ? (ctx.settings?.shop_name || "Rameshannan's Thattukada") : ws.label;
  const link = (href, ico, label, active) => html`<a href="${href}" class="${active ? 'active' : ''}"><span class="ico">${ico}</span>${label}</a>`;
  if (wsId === 'home') {
    setHTML($('#sidebar'), html`
      <div class="side-brand"><div class="brand-mark">★</div><div><b>${ctx.settings?.shop_name || 'Thattukada OS'}</b><small>All businesses</small></div></div>
      ${HOME_NAV.map((n) => link(n.href, n.ico, n.label, n.id === 'home'))}
      ${link('#/settings', '⚙️', 'Settings', false)}
      <div class="side-foot">Each business keeps its own records. This page only adds them up.</div>`);
    setHTML($('#bottomNav'), html`${HOME_NAV.map((n) => link(n.href, n.ico, n.short || n.label, n.id === 'home'))}${link('#/settings', '⚙️', 'Settings', false)}`);
    return;
  }
  setHTML($('#sidebar'), html`
    <div class="side-brand"><div class="brand-mark">${ws.letter}</div><div><b>${ws.label}</b><small>${ctx.settings?.shop_name || 'Thattukada OS'}</small></div></div>
    ${ws.nav.map((n) => link(`#/${wsId}${n.id ? '/' + n.id : ''}`, n.ico, n.label, sub === n.id))}
    <div class="side-divider"></div>
    ${link('#/home', '🏠', 'All businesses', false)}
    ${link('#/billing', '🍵', 'Thattukada (tea shop)', false)}
    <div class="side-foot">${ws.label} records are kept apart from the tea shop's bills and cash.</div>`);
  setHTML($('#bottomNav'), html`
    ${ws.bottom.map((id) => { const n = ws.nav.find((x) => x.id === id); return link(`#/${wsId}${id ? '/' + id : ''}`, n.ico, n.short || n.label, sub === id); })}
    <button type="button" data-more class="${!ws.bottom.includes(sub) ? 'active' : ''}"><span class="ico">☰</span>More</button>`);
  $('#bottomNav [data-more]').onclick = () => openModal({
    title: ws.label,
    body: html`<div class="list">
      ${ws.nav.map((n) => html`<a class="list-item clickable" href="#/${wsId}${n.id ? '/' + n.id : ''}" data-close style="text-decoration:none;color:inherit"><span style="font-size:22px">${n.ico}</span><div class="grow"><div class="title">${n.label}</div></div><span class="muted">›</span></a>`)}
      <a class="list-item clickable" href="#/home" data-close style="text-decoration:none;color:inherit"><span style="font-size:22px">🏠</span><div class="grow"><div class="title">All businesses</div></div><span class="muted">›</span></a>
      <a class="list-item clickable" href="#/billing" data-close style="text-decoration:none;color:inherit"><span style="font-size:22px">🍵</span><div class="grow"><div class="title">Thattukada (tea shop)</div></div><span class="muted">›</span></a>
      <a class="list-item clickable" href="#/settings" data-close style="text-decoration:none;color:inherit"><span style="font-size:22px">⚙️</span><div class="grow"><div class="title">Settings &amp; backup</div><div class="meta">Shared by all businesses</div></div><span class="muted">›</span></a></div>`,
  });
}

let renderSeq = 0;
async function renderRoute(keepScroll = false) {
  const [route, ...rest] = (location.hash.replace(/^#\/?/, '') || 'billing').split('/');
  const ws = WORKSPACES[route];
  const nav = ws ? workspaceNav(route, rest[0] || '') : NAV.find((n) => n.id === route);
  if (!nav) { location.hash = ws ? `#/${route}` : '#/billing'; return; }
  const seq = ++renderSeq;
  const changed = ctx.route !== route || (ws && (ctx.params?.[0] || '') !== (rest[0] || ''));
  ctx.route = route;
  ctx.params = rest;
  ctx.workspace = ws ? route : 'thattukada';
  $('#pageTitle').textContent = nav.label;
  document.title = `${nav.label} · Thattukada OS`;
  renderChrome();
  try { ctx.cleanup?.(); } catch { /* ignore */ }
  ctx.cleanup = null;
  const view = $('#view');
  const y = window.scrollY;
  const mod = await import(`./views/${route}.js`);
  if (seq !== renderSeq) return;
  const cleanup = await mod.render(view, ctx);
  if (seq !== renderSeq) return;
  ctx.cleanup = typeof cleanup === 'function' ? cleanup : null;
  if (changed || !keepScroll) window.scrollTo(0, 0); else window.scrollTo(0, y);
}

function workspaceNav(wsId, sub) {
  if (wsId === 'home') return { label: 'All businesses' };
  const n = WORKSPACES[wsId].nav.find((x) => x.id === sub);
  return n ? { label: `${WORKSPACES[wsId].label} · ${n.label}` } : null;
}

function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  if (new URLSearchParams(location.search).has('nosw')) { // developer mode: always load fresh files
    navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister()));
    caches?.keys().then((ks) => ks.forEach((k) => caches.delete(k)));
    return;
  }
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw?.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) toast('App updated — reopen the app to use the new version', { ms: 6000 });
      });
    });
  }).catch((e) => console.warn('Service worker not registered:', e.message));
}

window.addEventListener('error', (e) => console.error(e.error || e.message));
window.addEventListener('unhandledrejection', (e) => showError(e.reason));

export { ctx };
boot();
