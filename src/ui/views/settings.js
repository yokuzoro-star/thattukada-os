// Settings: shop, operators, device, security (PIN & approvals), cloud sync, backup/restore,
// audit log, and the (guarded) erase-device action.
import { html, setHTML, $, $$, toast, showError, openModal, confirmBox, download, formValues } from '../dom.js';
import { ownerGate } from '../ui-common.js';
import { getSettings } from '../../domain/common.js';
import { setPin, hasPin, verifyPin } from '../../domain/auth.js';
import { thisDevice, registerDevice, adoptShop } from '../../domain/setup.js';
import { exportBackup, restoreBackup, autoBackup, importLegacy } from '../../domain/backup.js';
import { SupabaseCloud, checkCloudConfig } from '../../sync/supabase-adapter.js';
import { fmtDateTime, todayIST } from '../../core/time.js';
import { uuid } from '../../core/ids.js';
import { fmtMoney } from '../../core/money.js';

const SECTIONS = [['general', 'Shop'], ['security', 'PIN & approvals'], ['cloud', 'Cloud sync'], ['backup', 'Backup'], ['audit', 'Audit log']];

export async function render(root, ctx) {
  const sec = SECTIONS.some(([k]) => k === ctx.params?.[0]) ? ctx.params[0] : 'general';
  setHTML(root, html`
    <div class="page-head"><div><h1>Settings</h1><div class="sub">Changes here need the owner PIN.</div></div></div>
    <div class="tabs">${SECTIONS.map(([k, l]) => html`<button class="${sec === k ? 'active' : ''}" data-sec="${k}">${l}</button>`)}</div>
    <div data-body></div>`);
  $$('[data-sec]', root).forEach((b) => b.onclick = () => ctx.go('settings/' + b.dataset.sec));
  const body = $('[data-body]', root);
  const map = { general, security, cloud, backup, audit };
  await map[sec](body, ctx, () => render(root, ctx));
}

async function saveSettings(ctx, patch, summary) {
  const cur = await ctx.repo.get('settings', 'settings');
  await ctx.repo.update('settings', { ...cur, ...patch }, { action: 'settings_changed', summary });
  await ctx.reloadSettings();
}

// ------------------------------------------------------------------ general
async function general(body, ctx, rerender) {
  const s = ctx.settings;
  const [dev, users, devices] = await Promise.all([thisDevice(ctx.repo), ctx.repo.all('users'), ctx.repo.all('device_registry')]);
  setHTML(body, html`
    <form class="card stack" data-shop>
      <h3>Shop</h3>
      <div class="form-grid two"><label class="field">Shop name<input name="shop_name" value="${s.shop_name}" required></label>
        <label class="field">Receipt footer<input name="receipt_footer" value="${s.receipt_footer}"></label></div>
      <label class="check"><input type="checkbox" name="show_malayalam" ${s.show_malayalam ? 'checked' : ''}> Show Malayalam labels (മലയാളം)</label>
      <label class="field">Expense categories <span class="help">One per line</span><textarea name="expense_categories" rows="5">${s.expense_categories.join('\n')}</textarea></label>
      <label class="field">Product categories <span class="help">One per line</span><textarea name="product_categories" rows="4">${s.product_categories.join('\n')}</textarea></label>
      <div class="row end"><button class="btn primary">Save shop settings</button></div>
    </form>
    <div class="card stack">
      <h3>Who is using this device?</h3>
      <p class="small muted">The name is saved on every bill and in the audit log.</p>
      <div class="chips">${users.filter((u) => u.active !== false).map((u) => html`<button class="chip ${ctx.repo.user === u.name ? 'active' : ''}" data-user="${u.name}">${u.name}${u.role === 'owner' ? ' (owner)' : ''}</button>`)}</div>
      <form class="row" data-adduser><input name="name" placeholder="Add a person, e.g. Amma" style="flex:1"><button class="btn">Add</button></form>
    </div>
    <form class="card stack" data-dev>
      <h3>This device</h3>
      <div class="form-grid two"><label class="field">Device name<input name="name" value="${dev.name}"></label><label class="field">Device letter (bill numbers)<input name="code" value="${dev.code}" maxlength="3"></label></div>
      <div class="small muted">All devices: ${devices.map((d) => `${d.name} (${d.code})`).join(', ')}</div>
      <div class="row end"><button class="btn">Save device</button></div>
    </form>`);
  $('[data-shop]', body).onsubmit = async (e) => {
    e.preventDefault();
    if (!(await ownerGate(ctx, 'Change shop settings'))) return;
    const v = formValues(e.target);
    const lines = (t) => [...new Set(t.split('\n').map((x) => x.trim()).filter(Boolean))];
    const ec = lines(v.expense_categories);
    if (ec.some((c) => /^(ingredient|stock|raw material|purchase|inventory)/i.test(c))) return toast('Stock purchases belong in Purchases, not an expense category', { error: true });
    try { await saveSettings(ctx, { shop_name: v.shop_name.trim(), receipt_footer: v.receipt_footer, show_malayalam: !!v.show_malayalam, expense_categories: ec.length ? ec : s.expense_categories, product_categories: lines(v.product_categories) }, 'Shop settings changed'); toast('Saved'); rerender(); } catch (err) { showError(err); }
  };
  $$('[data-user]', body).forEach((b) => b.onclick = async () => { ctx.repo.user = b.dataset.user; await ctx.repo.setMeta('current_user', b.dataset.user); toast(`Now using: ${b.dataset.user}`); rerender(); });
  $('[data-adduser]', body).onsubmit = async (e) => {
    e.preventDefault();
    const name = e.target.name.value.trim();
    if (!name) return;
    if (!(await ownerGate(ctx, `Add ${name} as a user`))) return;
    await ctx.repo.insert('users', { id: uuid(), name, role: 'staff', active: true }, { action: 'user_added', summary: name });
    rerender();
  };
  $('[data-dev]', body).onsubmit = async (e) => {
    e.preventDefault();
    const v = formValues(e.target);
    try { await registerDevice(ctx.repo, { deviceName: v.name, deviceCode: v.code }); toast('Saved'); rerender(); } catch (err) { showError(err); }
  };
}

// ------------------------------------------------------------------ security
async function security(body, ctx, rerender) {
  const s = ctx.settings;
  const pinSet = await hasPin(ctx.repo);
  const toggles = [
    ['discount_requires_pin', 'Discounts need owner approval'],
    ['refund_requires_pin', 'Cancellations and refunds need owner approval'],
    ['warn_negative_stock', 'Warn when a bill uses more stock than recorded'],
    ['negative_stock_requires_pin', 'Selling below recorded stock needs owner approval'],
  ];
  setHTML(body, html`
    <form class="card stack" data-pin>
      <h3>Owner PIN ${pinSet ? html`<span class="badge green">set</span>` : html`<span class="badge amber">not set</span>`}</h3>
      <p class="small muted">Stored only as a secure hash. Shared with your other devices through sync.</p>
      <div class="form-grid three">${pinSet ? html`<label class="field">Current PIN<input name="cur" type="password" inputmode="numeric" maxlength="8" autocomplete="off"></label>` : ''}
        <label class="field">New PIN (4–8 digits)<input name="pin" type="password" inputmode="numeric" maxlength="8" required autocomplete="new-password"></label>
        <label class="field">Repeat new PIN<input name="pin2" type="password" inputmode="numeric" maxlength="8" required autocomplete="new-password"></label></div>
      <div class="row end"><button class="btn primary">${pinSet ? 'Change PIN' : 'Set PIN'}</button></div>
    </form>
    <form class="card stack" data-policy><h3>Approvals</h3>
      ${toggles.map(([k, l]) => html`<label class="check"><input type="checkbox" name="${k}" ${s[k] ? 'checked' : ''}> ${l}</label>`)}
      <div class="row end"><button class="btn">Save</button></div></form>`);
  $('[data-pin]', body).onsubmit = async (e) => {
    e.preventDefault();
    const v = formValues(e.target);
    if (v.pin !== v.pin2) return toast('The two PINs do not match', { error: true });
    try { await setPin(ctx.repo, v.pin, v.cur); await ctx.reloadSettings(); toast('PIN saved'); rerender(); } catch (err) { showError(err); }
  };
  $('[data-policy]', body).onsubmit = async (e) => {
    e.preventDefault();
    if (!(await ownerGate(ctx, 'Change approval settings'))) return;
    const v = formValues(e.target);
    await saveSettings(ctx, Object.fromEntries(toggles.map(([k]) => [k, !!v[k]])), 'Approval settings changed');
    toast('Saved'); rerender();
  };
}

// ------------------------------------------------------------------ cloud
async function cloud(body, ctx, rerender) {
  const repo = ctx.repo;
  const config = (await repo.getMeta('cloud_config')) || {};
  const linked = (await repo.getMeta('cloud_linked')) === repo.shopId;
  const signedIn = ctx.cloud?.signedIn;
  const status = ctx.sync ? await ctx.sync.status() : null;
  const conflicts = ctx.sync ? await ctx.sync.conflicts() : [];
  setHTML(body, html`
    <div class="notice">Cloud sync keeps the shop phone and your PC on the same data using a free <b>Supabase</b> project. Without it, everything still works offline on each device separately. Setup steps are in <b>docs/DEPLOYMENT.md</b>.</div>
    ${conflicts.length ? html`<div class="card"><h3>Conflicts to resolve (${conflicts.length})</h3>
      <p class="small muted">The same item was changed on two devices before they synced. Choose which version to keep. Bills and payments never conflict — they are always kept from both devices.</p>
      ${conflicts.map((c) => html`<div class="card flat"><b>${c.store}: ${c.local?.name || c.remote?.name || c.id}</b>
        <div class="table-wrap"><table class="t"><thead><tr><th>Field</th><th>This device</th><th>Other device (cloud)</th></tr></thead><tbody>
        ${diffKeys(c.local, c.remote).map((k) => html`<tr><td>${k}</td><td>${fmtVal(c.local?.[k], k)}</td><td>${fmtVal(c.remote?.[k], k)}</td></tr>`)}</tbody></table></div>
        <div class="row end"><button class="btn" data-res="${c.key}|theirs">Keep other device's</button><button class="btn primary" data-res="${c.key}|mine">Keep this device's</button></div></div>`)}</div>` : ''}
    ${status ? html`<div class="card"><h3>Status</h3><div class="list">
      <div class="list-item"><div class="grow">Signed in as</div><b>${ctx.cloud.email}</b></div>
      <div class="list-item"><div class="grow">Waiting to upload</div><b>${status.pending}</b></div>
      <div class="list-item"><div class="grow">Last successful sync</div><b>${status.last_sync_at ? fmtDateTime(status.last_sync_at) : 'Never'}</b></div>
      ${status.last_error ? html`<div class="notice red">Last error: ${status.last_error}</div>` : ''}</div>
      <div class="row end" style="margin-top:10px"><button class="btn" data-signout>Sign out</button><button class="btn primary" data-sync>Sync now</button></div></div>
      <form class="card stack" data-member><h3>Add another login to this shop (optional)</h3><p class="small muted">If the PC uses a different account, sign it up first, then add its email here. You can also simply use the same login on both devices.</p>
        <div class="row"><input name="email" type="email" placeholder="email of the other account" required style="flex:1"><button class="btn">Add</button></div></form>` : ''}
    <form class="card stack" data-cfg>
      <h3>1. Supabase project</h3>
      <label class="field">Project URL<input name="url" value="${config.url || ''}" placeholder="https://xxxx.supabase.co" autocomplete="off"></label>
      <label class="field">Public key (Publishable, or legacy anon)<input name="anonKey" value="${config.anonKey || ''}" autocomplete="off"></label>
      <div class="row end"><button class="btn">Save project</button></div>
    </form>
    ${config.url ? html`<form class="card stack" data-auth>
      <h3>2. Sign in ${signedIn ? html`<span class="badge green">${ctx.cloud.email}</span>` : ''}</h3>
      <div class="form-grid two"><label class="field">Email<input name="email" type="email" required autocomplete="username"></label><label class="field">Password (min 6 characters)<input name="password" type="password" required autocomplete="current-password"></label></div>
      <div class="row end"><button type="button" class="btn" data-signup>Create account</button><button class="btn primary">Sign in</button></div>
    </form>` : ''}
    ${signedIn && !linked ? html`<div class="card stack"><h3>3. Connect this shop</h3>
      <p class="small">This uploads this device's shop data to your cloud project so other devices can join it.</p>
      <button class="btn primary" data-link>Connect “${ctx.settings.shop_name}” to the cloud</button></div>` : ''}`);

  $('[data-cfg]', body).onsubmit = async (e) => {
    e.preventDefault();
    if (!(await ownerGate(ctx, 'Change cloud settings'))) return;
    const v = formValues(e.target);
    const bad = checkCloudConfig(v);
    if (bad) return toast(bad, { error: true });
    await repo.setMeta('cloud_config', { url: v.url.trim(), anonKey: v.anonKey.trim() });
    await ctx.connectCloud({ silent: true });
    toast('Saved'); rerender();
  };
  const authForm = $('[data-auth]', body);
  if (authForm) {
    authForm.onsubmit = async (e) => {
      e.preventDefault();
      const v = formValues(e.target);
      try { await ctx.cloud.signIn(v.email.trim(), v.password); await ctx.connectCloud(); toast('Signed in'); rerender(); } catch (err) { showError(err); }
    };
    $('[data-signup]', body).onclick = async () => {
      const v = formValues(authForm);
      if (!v.email || !v.password) return toast('Enter email and password', { error: true });
      try {
        const r = await ctx.cloud.signUp(v.email.trim(), v.password);
        toast(r.needsConfirmation ? 'Account created. Confirm the email Supabase sent, then sign in.' : 'Account created and signed in', { ms: 6000 });
        await ctx.connectCloud(); rerender();
      } catch (err) { showError(err); }
    };
  }
  $('[data-link]', body)?.addEventListener('click', async () => {
    if (!(await ownerGate(ctx, 'Connect this shop to the cloud'))) return;
    try {
      const shops = (await ctx.cloud.myShops()) || [];
      if (shops.length && shops[0].id !== repo.shopId) {
        const ok = await confirmBox(`This account already has the shop “${shops[0].name}”. Join it? This device's existing records (bills etc.) will be uploaded into that shop; nothing is deleted.`, { okText: 'Join that shop' });
        if (!ok) return;
        await adoptShop(repo, shops[0].id);
      } else {
        await ctx.cloud.createShop(repo.shopId, ctx.settings.shop_name);
      }
      await repo.setMeta('cloud_linked', repo.shopId);
      await ctx.connectCloud();
      const r = await ctx.sync.sync();
      r.ok ? toast('Connected and synced') : toast('Connected, but sync failed: ' + r.error, { error: true, ms: 6000 });
      rerender();
    } catch (err) { showError(err); }
  });
  $('[data-sync]', body)?.addEventListener('click', async () => { const { runSync } = await import('../app.js'); await runSync({ manual: true }); rerender(); });
  $('[data-signout]', body)?.addEventListener('click', async () => {
    const pending = await repo.count('sync_queue');
    if (!(await confirmBox(`Sign out of cloud sync on this device?${pending ? ` ${pending} record(s) have not been uploaded yet — they stay safe on this device and upload after you sign in again.` : ''}`, { okText: 'Sign out' }))) return;
    await ctx.disconnectCloud(); rerender();
  });
  $('[data-member]', body)?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!(await ownerGate(ctx, 'Add a login to this shop'))) return;
    try { await ctx.cloud.addMember(repo.shopId, e.target.email.value.trim(), 'owner'); toast('Added'); e.target.reset(); } catch (err) { showError(err); }
  });
  $$('[data-res]', body).forEach((b) => b.onclick = async () => {
    const [key, choice] = b.dataset.res.split('|');
    if (!(await ownerGate(ctx, 'Resolve a sync conflict'))) return;
    await ctx.sync.resolveConflict(key, choice);
    if (key.startsWith('settings:')) await ctx.reloadSettings();
    toast('Resolved'); rerender();
  });
}

function diffKeys(a = {}, b = {}) {
  const skip = new Set(['updated_at', 'device_id', 'created_at', 'shop_id', 'id', 'pin_hash', 'pin_salt']);
  return [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])].filter((k) => !skip.has(k) && JSON.stringify(a?.[k]) !== JSON.stringify(b?.[k]));
}
// Money is stored in paise: show it as ₹ in the conflict table.
const MONEY_KEYS = new Set(['price', 'opening_cash', 'expected_cash', 'actual_cash', 'difference']);
const fmtVal = (v, k) => (v === null || v === undefined ? '—' : MONEY_KEYS.has(k) && Number.isInteger(v) ? fmtMoney(v) : typeof v === 'object' ? JSON.stringify(v) : String(v));

// ------------------------------------------------------------------ backup
async function backup(body, ctx, rerender) {
  const repo = ctx.repo;
  const [snaps, persisted, est, lastAuto] = await Promise.all([
    repo.all('backups'), navigator.storage?.persisted?.() ?? Promise.resolve(null), navigator.storage?.estimate?.() ?? Promise.resolve(null), repo.getMeta('last_auto_backup'),
  ]);
  const legacy = localStorage.getItem('thattukada-os-v1');
  setHTML(body, html`
    <div class="card stack"><h3>Download a backup</h3>
      <p class="small muted">A single JSON file with every record. Keep a copy off this phone (Google Drive, email to yourself, PC). Do this at least weekly if cloud sync is not set up.</p>
      <div class="row"><button class="btn primary" data-dl>Download backup now</button></div></div>
    <div class="card stack"><h3>Restore from a backup</h3>
      <p class="small muted">Restore <b>adds</b> records that are missing on this device. It never deletes or overwrites existing records, so it is safe to run more than once.</p>
      <input type="file" accept="application/json,.json" data-file></div>
    <div class="card"><h3>Automatic snapshots on this device</h3>
      <p class="small muted">One snapshot per day is kept inside this browser (last 7 days). They help if something goes wrong in the app, but they are lost if the browser's site data is cleared — download real backups too.</p>
      <div class="list">${snaps.sort((a, b) => (a.date < b.date ? 1 : -1)).map((s) => html`<div class="list-item"><div class="grow"><div class="title">${s.date}</div><div class="meta">${fmtDateTime(s.created_at)} · ${Math.round(s.size / 1024)} KB</div></div><button class="btn sm" data-snap="${s.id}">Download</button></div>`)}</div>
      ${!snaps.length ? html`<div class="empty">No snapshot yet</div>` : ''}
      <div class="row end"><button class="btn sm" data-snapnow>Take snapshot now</button></div>
      <p class="small muted">Last automatic snapshot: ${lastAuto ? fmtDateTime(lastAuto) : 'never'} · Storage: ${persisted === true ? 'protected from automatic clearing' : persisted === false ? 'may be cleared by the browser when space is low — install the app to improve this' : 'unknown'}${est ? ` · using ${(est.usage / 1048576).toFixed(1)} MB` : ''}</p></div>
    ${legacy ? html`<div class="card stack"><h3>Old version data found</h3><p class="small muted">This browser still has data from the first prototype. Import its bills (as quick-total sales) and expenses. Prototype stock-purchase expenses are skipped to avoid double counting.</p><div class="row"><button class="btn" data-legacy>Import prototype data</button></div></div>` : ''}
    <div class="card stack"><h3>Erase this device</h3>
      <p class="small muted">Removes all Thattukada OS data <b>from this device only</b> (for example before giving the phone away). A backup file is downloaded first. Cloud data is not touched.</p>
      <div class="row"><button class="btn danger" data-erase>Erase this device…</button></div></div>`);

  const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  $('[data-dl]', body).onclick = async () => { const b = await exportBackup(repo); download(`thattukada-backup-${stamp()}.json`, JSON.stringify(b), 'application/json'); await repo.setMeta('last_manual_backup', new Date().toISOString()); toast('Backup downloaded'); };
  $$('[data-snap]', body).forEach((b) => b.onclick = async () => { const s = await repo.get('backups', b.dataset.snap); download(`thattukada-snapshot-${s.date}.json`, JSON.stringify(s.data), 'application/json'); });
  $('[data-snapnow]', body).onclick = async () => { await autoBackup(repo); toast('Snapshot saved'); rerender(); };
  $('[data-file]', body).onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const obj = JSON.parse(await f.text());
      const n = Object.values(obj.counts || {}).reduce((a, b) => a + b, 0);
      if (!(await confirmBox(`Restore backup from ${obj.exported_at ? fmtDateTime(obj.exported_at) : 'unknown date'} (${n} records)? Missing records will be added; nothing is deleted.`, { okText: 'Restore' }))) return;
      if (!(await ownerGate(ctx, 'Restore a backup'))) return;
      const r = await restoreBackup(repo, obj);
      toast(`Restored: ${r.added} added, ${r.skipped} already here${r.differing ? `, ${r.differing} kept as on this device` : ''}`, { ms: 6000 });
      await ctx.reloadSettings();
      rerender();
    } catch (err) { showError(err.name === 'SyntaxError' ? new Error('That file is not a valid backup') : err); }
  };
  $('[data-legacy]', body)?.addEventListener('click', async () => {
    if (!(await ownerGate(ctx, 'Import prototype data'))) return;
    try {
      const recs = await importLegacy(repo, JSON.parse(legacy));
      localStorage.setItem('thattukada-os-v1-imported', new Date().toISOString());
      localStorage.removeItem('thattukada-os-v1');
      toast(`Imported ${recs.bills.length} bills and ${recs.expenses.length} expenses`, { ms: 6000 });
      rerender();
    } catch (err) { showError(err); }
  });
  $('[data-erase]', body).onclick = async () => {
    const pending = await repo.count('sync_queue');
    const typed = await openModal({
      title: 'Erase this device?',
      body: html`<form data-f class="stack"><div class="notice red">All data on this device will be removed. ${pending ? html`<b>${pending} record(s) have NOT been uploaded to the cloud</b> and exist only here.` : ''} A backup file will be downloaded first.</div>
        <label class="field">Type ERASE to confirm<input name="t" autocomplete="off" autofocus></label>
        <div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn danger solid">Erase</button></div></form>`,
      onMount: (el, close) => $('[data-f]', el).onsubmit = (e) => { e.preventDefault(); close(e.target.t.value); },
    });
    if (typed !== 'ERASE') { if (typed !== undefined) toast('Not erased'); return; }
    if ((await hasPin(repo)) ? !(await pinOk(repo)) : !(await ownerGate(ctx, 'Erase this device'))) return;
    const b = await exportBackup(repo);
    download(`thattukada-backup-before-erase-${todayIST()}.json`, JSON.stringify(b), 'application/json');
    setTimeout(async () => { await repo.adapter.destroy(); location.hash = ''; location.reload(); }, 1500);
  };
}

async function pinOk(repo) {
  const pin = await openModal({
    title: 'Owner PIN', body: html`<form data-f><input class="big" type="password" inputmode="numeric" name="p" autofocus><div class="modal-foot"><button class="btn primary">OK</button></div></form>`,
    onMount: (el, close) => $('[data-f]', el).onsubmit = (e) => { e.preventDefault(); close(e.target.p.value); },
  });
  const ok = pin !== undefined && (await verifyPin(repo, pin));
  if (!ok && pin !== undefined) toast('Wrong PIN', { error: true });
  return ok;
}

// ------------------------------------------------------------------ audit
async function audit(body, ctx) {
  const logs = (await ctx.repo.all('audit_logs')).sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, 300);
  const devices = new Map((await ctx.repo.all('device_registry')).map((d) => [d.id, d.code]));
  setHTML(body, html`<div class="card"><h3>Audit log</h3><p class="small muted">Every important action, newest first (latest 300). Cannot be edited or deleted. Full log: Reports → Export → Audit log.</p>
    <div class="list">${logs.map((l) => html`<div class="list-item"><div class="grow"><div class="title small">${l.summary}</div><div class="meta">${fmtDateTime(l.created_at)} · ${l.action}${l.user ? ' · ' + l.user : ''} · device ${devices.get(l.device_id) || '?'}</div></div></div>`)}</div></div>`);
}

export { getSettings };
