// Small DOM toolkit: auto-escaping HTML templates, modals, toasts, PIN approval, downloads.

import { verifyPin, hasPin } from '../domain/auth.js';

class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Safe(String(s ?? ''));

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function val(v) {
  if (v instanceof Safe) return v.s;
  if (Array.isArray(v)) return v.map(val).join('');
  if (v === null || v === undefined || v === false) return '';
  return esc(v);
}
/** Tagged template: interpolations are escaped unless wrapped in raw() or produced by html``. */
export function html(strings, ...vals) {
  let out = strings[0];
  for (let i = 0; i < vals.length; i++) out += val(vals[i]) + strings[i + 1];
  return new Safe(out);
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function setHTML(el, content) { el.innerHTML = String(content); }

let toastTimer;
export function toast(msg, { error = false, ms = 2600 } = {}) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.toggle('error', error);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
export function showError(e) {
  console.error(e);
  toast(e?.message || String(e), { error: true, ms: 4200 });
}

/**
 * Open a modal. body: html``. onMount(el, close) wires events. Returns a promise that
 * resolves with the value passed to close().
 */
export function openModal({ title, body, wide = false, onMount, dismissable = true }) {
  const root = document.getElementById('modalRoot');
  const back = document.createElement('div');
  back.className = 'modal-backdrop';
  back.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="modal-head"><h2>${esc(title)}</h2>${dismissable ? '<button class="icon-btn" data-close aria-label="Close">×</button>' : ''}</div>
    <div class="modal-body">${body}</div></div>`;
  root.appendChild(back);
  const prevFocus = document.activeElement;
  let resolve;
  const done = new Promise((r) => (resolve = r));
  const close = (value) => {
    back.remove();
    document.removeEventListener('keydown', onKey);
    prevFocus?.focus?.();
    resolve(value);
  };
  const onKey = (e) => { if (e.key === 'Escape' && dismissable) close(undefined); };
  document.addEventListener('keydown', onKey);
  back.addEventListener('click', (e) => {
    if (dismissable && (e.target === back || e.target.closest('[data-close]'))) close(undefined);
  });
  const el = back.querySelector('.modal');
  onMount?.(el, close);
  setTimeout(() => el.querySelector('[autofocus]')?.focus(), 30);
  return done;
}

export function confirmBox(message, { title = 'Please confirm', okText = 'Yes, continue', cancelText = 'Cancel', danger = false, detail = '' } = {}) {
  return openModal({
    title,
    body: html`<p>${message}</p>${detail ? html`<div class="notice amber">${raw(detail)}</div>` : ''}
      <div class="modal-foot"><button class="btn" data-close>${cancelText}</button><button class="btn ${danger ? 'danger solid' : 'primary'}" data-ok autofocus>${okText}</button></div>`,
    onMount: (el, close) => el.querySelector('[data-ok]').addEventListener('click', () => close(true)),
  }).then((v) => v === true);
}

/** Ask for the owner PIN (or a simple confirmation when no PIN is set). */
export async function authorize(repo, reason) {
  if (!(await hasPin(repo))) {
    return confirmBox(`${reason}`, { title: 'Owner approval', okText: 'Approve', detail: 'Tip: set an owner PIN in Settings so this needs the PIN.' });
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const pin = await openModal({
      title: 'Owner PIN required',
      body: html`<p class="small muted">${reason}</p>${attempt ? html`<div class="notice red">Wrong PIN. Try again.</div>` : ''}
        <form data-f><input class="big" type="password" inputmode="numeric" autocomplete="off" maxlength="8" name="pin" placeholder="••••" autofocus>
        <div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Approve</button></div></form>`,
      onMount: (el, close) => el.querySelector('[data-f]').addEventListener('submit', (e) => { e.preventDefault(); close(e.target.pin.value); }),
    });
    if (pin === undefined) return false;
    if (await verifyPin(repo, pin)) return true;
  }
  toast('Approval failed', { error: true });
  return false;
}

/** Read a rupee amount from an input as integer paise. Returns null when empty/invalid. */
export function paiseFrom(v) {
  const s = String(v ?? '').trim().replace(/[₹,\s]/g, '');
  if (s === '') return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}
export const rupeesStr = (p) => (p === null || p === undefined ? '' : String(p / 100));

export function formValues(form) {
  return Object.fromEntries(new FormData(form).entries());
}

export function download(filename, content, mime = 'text/plain') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/** Print only the given HTML (receipt / report). Use the browser's "Save as PDF" for PDF. */
export function printHtml(content) {
  const area = document.getElementById('printArea');
  area.innerHTML = String(content);
  setTimeout(() => { window.print(); }, 50);
}

/** Resize an image file to a small JPEG data URL (for expense receipts). */
export function compressImage(file, maxSide = 900, quality = 0.6) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, maxSide / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => reject(new Error('Could not read image'));
    img.src = URL.createObjectURL(file);
  });
}
