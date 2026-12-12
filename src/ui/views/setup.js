// First-run setup: create a new shop on this device, or join an existing shop from the cloud.
import { html, setHTML, $, showError, toast, paiseFrom, formValues } from '../dom.js';
import { setupShop, joinShop, registerDevice } from '../../domain/setup.js';
import { listProducts, saveProduct } from '../../domain/products.js';
import { SupabaseCloud, checkCloudConfig } from '../../sync/supabase-adapter.js';
import { SyncEngine } from '../../sync/sync-engine.js';

export async function render(root, ctx) {
  const isAndroid = /Android/i.test(navigator.userAgent);
  const step = { name: 'choose' };
  const draw = () => {
    if (step.name === 'choose') return chooseStep();
    if (step.name === 'new') return newStep();
    if (step.name === 'prices') return pricesStep();
    if (step.name === 'join') return joinStep();
  };

  function chooseStep() {
    setHTML(root, html`
      <div style="max-width:620px;margin:0 auto">
        <div class="card" style="text-align:center;padding:24px 16px">
          <div class="brand-mark" style="margin:0 auto 10px;width:56px;height:56px;font-size:30px;background:var(--green-800);color:#fff">T</div>
          <h1 style="font-size:24px">Welcome to Thattukada OS</h1>
          <p class="muted">Billing, stock, expenses and accounts for your shop. Works without internet.</p>
        </div>
        <div class="card stack">
          <button class="btn primary lg block" data-new>Start a new shop on this device</button>
          <button class="btn lg block" data-join>Join my shop from the cloud</button>
          <p class="small muted">Choose “Join” on the second device (for example the PC) after the first device has turned on cloud sync.</p>
        </div>
      </div>`);
    $('[data-new]', root).onclick = () => { step.name = 'new'; draw(); };
    $('[data-join]', root).onclick = () => { step.name = 'join'; draw(); };
  }

  function newStep() {
    setHTML(root, html`
      <div style="max-width:620px;margin:0 auto">
        <form class="card stack" data-f>
          <h2>Shop details</h2>
          <label class="field">Shop name<input name="shopName" required value="Rameshannan's Thattukada"></label>
          <label class="field">Owner name<input name="ownerName" required placeholder="e.g. Ramesh"></label>
          <div class="form-grid two">
            <label class="field">This device<input name="deviceName" value="${isAndroid ? 'Shop phone' : 'Office PC'}"></label>
            <label class="field">Device letter <span class="help">Used in bill numbers, e.g. A261212-001</span><input name="deviceCode" value="${isAndroid ? 'A' : 'D'}" maxlength="3" required></label>
          </div>
          <label class="field">Owner PIN (4–8 digits) <span class="help">Needed for discounts, cancellations and settings. Recommended.</span>
            <input name="pin" type="password" inputmode="numeric" maxlength="8" autocomplete="new-password" placeholder="Optional"></label>
          <label class="check"><input type="checkbox" name="seed" checked> Add common ingredients list (milk, tea powder, sugar…) — names only, no stock or prices</label>
          <div class="notice">The 7 starter items (Chai, Vada, Dosa, Appam, Bread Omelette, Coffee, Porotta) are added <b>without prices</b>. You will enter your real prices next.</div>
          <div class="row end"><button type="button" class="btn" data-back>Back</button><button class="btn primary">Create shop</button></div>
        </form>
      </div>`);
    $('[data-back]', root).onclick = () => { step.name = 'choose'; draw(); };
    $('[data-f]', root).onsubmit = async (e) => {
      e.preventDefault();
      const v = formValues(e.target);
      try {
        await setupShop(ctx.repo, { shopName: v.shopName, ownerName: v.ownerName, deviceName: v.deviceName, deviceCode: v.deviceCode, pin: v.pin || null, seedIngredients: !!v.seed });
        step.name = 'prices'; draw();
      } catch (err) { showError(err); }
    };
  }

  async function pricesStep() {
    const products = await listProducts(ctx.repo);
    setHTML(root, html`
      <div style="max-width:620px;margin:0 auto">
        <form class="card stack" data-f>
          <h2>Your selling prices</h2>
          <p class="small muted">Enter the price you charge for one of each. You can change these any time in Products. Leave blank if you do not sell it yet.</p>
          ${products.map((p) => html`<label class="field">${p.name} <span class="help">${p.ml_name}</span><input name="${p.id}" inputmode="decimal" placeholder="₹ price"></label>`)}
          <div class="row end"><button type="button" class="btn" data-skip>Skip for now</button><button class="btn primary">Save prices & start</button></div>
        </form>
      </div>`);
    const finish = async () => { const { startApp } = await import('../app.js'); await startApp(); };
    $('[data-skip]', root).onclick = finish;
    $('[data-f]', root).onsubmit = async (e) => {
      e.preventDefault();
      try {
        const v = formValues(e.target);
        for (const p of products) {
          const price = paiseFrom(v[p.id]);
          if (price !== null) await saveProduct(ctx.repo, { ...p, price });
        }
        toast('Shop ready');
        await finish();
      } catch (err) { showError(err); }
    };
  }

  function joinStep() {
    setHTML(root, html`
      <div style="max-width:620px;margin:0 auto">
        <form class="card stack" data-f>
          <h2>Join your shop from the cloud</h2>
          <p class="small muted">Use the same Supabase project details and login that were set up on the first device (Settings → Cloud sync).</p>
          <label class="field">Supabase project URL<input name="url" required placeholder="https://xxxx.supabase.co" autocomplete="off"></label>
          <label class="field">Supabase public key (Publishable, or legacy anon)<input name="anonKey" required autocomplete="off"></label>
          <div class="form-grid two">
            <label class="field">Email<input name="email" type="email" required autocomplete="username"></label>
            <label class="field">Password<input name="password" type="password" required autocomplete="current-password"></label>
          </div>
          <div class="form-grid two">
            <label class="field">Your name<input name="user" required placeholder="e.g. Anand"></label>
            <label class="field">Device letter<input name="deviceCode" value="${isAndroid ? 'B' : 'D'}" maxlength="3" required></label>
          </div>
          <label class="field">This device<input name="deviceName" value="${isAndroid ? 'Second phone' : 'Home PC'}"></label>
          <div data-msg></div>
          <div class="row end"><button type="button" class="btn" data-back>Back</button><button class="btn primary" data-go>Sign in & download data</button></div>
        </form>
      </div>`);
    $('[data-back]', root).onclick = () => { step.name = 'choose'; draw(); };
    $('[data-f]', root).onsubmit = async (e) => {
      e.preventDefault();
      const v = formValues(e.target);
      const msg = $('[data-msg]', root);
      const btn = $('[data-go]', root);
      btn.disabled = true;
      try {
        const repo = ctx.repo;
        const config = { url: v.url.trim(), anonKey: v.anonKey.trim() };
        const bad = checkCloudConfig(config);
        if (bad) throw new Error(bad);
        const store = { get: (k) => repo.getMeta(k), set: (k, val) => repo.setMeta(k, val) };
        const cloud = new SupabaseCloud(config, store);
        setHTML(msg, html`<div class="notice">Signing in…</div>`);
        await cloud.signIn(v.email.trim(), v.password);
        const shops = await cloud.myShops();
        if (!shops?.length) throw new Error('This account has no shop yet. Turn on cloud sync on the first device first.');
        const shop = shops[0];
        await repo.setMeta('cloud_config', config);
        await joinShop(repo, shop.id, v.user.trim());
        setHTML(msg, html`<div class="notice">Downloading shop data… this can take a minute the first time.</div>`);
        const engine = new SyncEngine(repo, cloud);
        const r = await engine.sync();
        if (!r.ok) throw new Error(r.error);
        await registerDevice(repo, { deviceName: v.deviceName, deviceCode: v.deviceCode });
        await repo.setMeta('cloud_linked', shop.id);
        await engine.sync();
        toast(`Joined ${shop.name}`);
        await ctx.connectCloud({ silent: true });
        const { startApp } = await import('../app.js');
        await startApp();
      } catch (err) {
        setHTML(msg, html`<div class="notice red">${err.message}</div>`);
        btn.disabled = false;
      }
    };
  }

  draw();
}
