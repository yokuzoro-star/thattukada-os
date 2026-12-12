// Supabase cloud adapter using plain fetch() against Supabase's REST APIs
// (GoTrue auth + PostgREST). No SDK dependency. Requires the SQL in
// supabase/migrations/001_init.sql to be run in the project first.
//
// Security: the browser only ever holds the project's public "anon" key plus the signed-in
// user's own access token. Row Level Security restricts every row to members of the shop.
// Writes are only possible through the sync_push() SQL function, which enforces the
// append-only and conflict rules on the server.

/**
 * Checks project details before saving them. Returns an error message, or null if OK.
 * Only the public key (new "publishable" sb_publishable_… or legacy "anon" JWT) may be used in the app.
 */
export function checkCloudConfig({ url, anonKey } = {}) {
  if (!/^https:\/\/[^/\s]+/.test(String(url || '').trim())) return 'Project URL must start with https://';
  const key = String(anonKey || '').trim();
  if (!key) return 'Paste the public key (Supabase → Project Settings → API Keys → Publishable key)';
  if (key.startsWith('sb_secret_')) return 'That is the SECRET key. Never put it in the app: use the Publishable key instead.';
  const parts = key.split('.');
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
      if (payload.role === 'service_role') return 'That is the service_role (secret) key. Never put it in the app: use the anon / publishable key.';
    } catch { /* not a JWT: let the server decide */ }
  }
  return null;
}

export class SupabaseCloud {
  /** config: { url, anonKey }, store: { get(key), set(key, value) } for the session */
  constructor(config, store) {
    this.url = String(config.url || '').replace(/\/+$/, '');
    this.anonKey = config.anonKey;
    this.store = store;
    this.session = null;
  }

  async loadSession() { this.session = (await this.store.get('cloud_session')) || null; return this.session; }
  async _saveSession(s) { this.session = s; await this.store.set('cloud_session', s); }
  get signedIn() { return !!this.session?.access_token; }
  get email() { return this.session?.user?.email || null; }

  async _fetch(path, { method = 'GET', body, auth = true, headers = {} } = {}) {
    if (auth) await this._ensureFresh();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 25000);
    let res;
    try {
      res = await fetch(this.url + path, {
        method, signal: ctrl.signal,
        headers: { apikey: this.anonKey, 'Content-Type': 'application/json', ...(auth && this.session ? { Authorization: `Bearer ${this.session.access_token}` } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      throw new Error(e.name === 'AbortError' ? 'Cloud request timed out' : 'Network unavailable');
    } finally { clearTimeout(timer); }
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
    if (!res.ok) {
      const msg = json?.msg || json?.message || json?.error_description || json?.error || text || res.statusText;
      const err = new Error(`Cloud error ${res.status}: ${msg}`);
      err.status = res.status;
      throw err;
    }
    return json;
  }

  _toSession(j) {
    return { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: j.expires_at || Math.floor(Date.now() / 1000) + (j.expires_in || 3600), user: { id: j.user?.id, email: j.user?.email } };
  }

  async _ensureFresh() {
    if (!this.session) throw new Error('Not signed in to cloud');
    if (this.session.expires_at - 60 > Date.now() / 1000) return;
    const j = await this._fetch('/auth/v1/token?grant_type=refresh_token', { method: 'POST', auth: false, body: { refresh_token: this.session.refresh_token } });
    await this._saveSession(this._toSession(j));
  }

  async signIn(email, password) {
    const j = await this._fetch('/auth/v1/token?grant_type=password', { method: 'POST', auth: false, body: { email, password } });
    await this._saveSession(this._toSession(j));
    return this.session.user;
  }

  /** Creates the account. Depending on project settings Supabase may require email confirmation first. */
  async signUp(email, password) {
    const j = await this._fetch('/auth/v1/signup', { method: 'POST', auth: false, body: { email, password } });
    if (j?.access_token) await this._saveSession(this._toSession(j));
    return { needsConfirmation: !j?.access_token };
  }

  async signOut() {
    try { if (this.session) await this._fetch('/auth/v1/logout', { method: 'POST' }); } catch { /* ignore */ }
    await this._saveSession(null);
  }

  rpc(fn, args) { return this._fetch(`/rest/v1/rpc/${fn}`, { method: 'POST', body: args }); }

  myShops() { return this.rpc('my_shops', {}); }
  createShop(shopId, name) { return this.rpc('create_shop', { p_shop_id: shopId, p_name: name }); }
  addMember(shopId, email, role = 'staff') { return this.rpc('add_shop_member', { p_shop_id: shopId, p_email: email, p_role: role }); }

  // ---- CloudAdapter interface used by SyncEngine ----
  async push(shopId, records) {
    const res = await this.rpc('sync_push', { p_shop_id: shopId, p_records: records });
    return res || [];
  }

  async pull(shopId, sinceSeq, limit = 500) {
    const q = `/rest/v1/sync_records?select=table_name,id,rev,data,server_seq,updated_at&shop_id=eq.${encodeURIComponent(shopId)}&server_seq=gt.${Number(sinceSeq) || 0}&order=server_seq.asc&limit=${limit}`;
    const rows = (await this._fetch(q)) || [];
    return { rows: rows.map((r) => ({ table: r.table_name, id: r.id, rev: r.rev, data: r.data, server_seq: Number(r.server_seq), server_time: r.updated_at })), last_seq: rows.length ? Number(rows[rows.length - 1].server_seq) : sinceSeq };
  }
}
