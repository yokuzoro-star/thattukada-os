// Shared view helpers: KPI tiles, period picker, formatting.
import { html, $$ } from './dom.js';
import { fmtMoney } from '../core/money.js';
import { periodRange, fmtDate, todayIST } from '../core/time.js';

export const money = (p, o) => fmtMoney(p, o);
export const moneyCls = (p) => (p < 0 ? 'neg' : '');

export function kpi(label, value, { hint = '', cls = '' } = {}) {
  return html`<div class="kpi ${cls}"><div class="label">${label}</div><div class="value">${value}</div>${hint ? html`<div class="hint">${hint}</div>` : ''}</div>`;
}

export const PERIODS = [['today', 'Today'], ['yesterday', 'Yesterday'], ['week', 'This week'], ['month', 'This month'], ['year', 'This year'], ['custom', 'Custom']];

/** state: { kind, from, to } — rendered as chips + date inputs for custom. */
export function periodPicker(state) {
  return html`<div class="stack" data-period>
    <div class="chips">${PERIODS.map(([k, l]) => html`<button type="button" class="chip ${state.kind === k ? 'active' : ''}" data-kind="${k}">${l}</button>`)}</div>
    ${state.kind === 'custom' ? html`<div class="form-grid two"><label class="field">From<input type="date" data-from value="${state.from || todayIST()}" max="${todayIST()}"></label><label class="field">To<input type="date" data-to value="${state.to || todayIST()}" max="${todayIST()}"></label></div>` : ''}
  </div>`;
}

export function wirePeriod(root, state, onChange) {
  const box = root.querySelector('[data-period]');
  if (!box) return;
  $$('[data-kind]', box).forEach((b) => b.addEventListener('click', () => {
    state.kind = b.dataset.kind;
    if (state.kind === 'custom' && !state.from) { state.from = todayIST().slice(0, 8) + '01'; state.to = todayIST(); }
    onChange();
  }));
  box.querySelector('[data-from]')?.addEventListener('change', (e) => { state.from = e.target.value; onChange(); });
  box.querySelector('[data-to]')?.addEventListener('change', (e) => { state.to = e.target.value; onChange(); });
}

export function rangeOf(state) { return periodRange(state.kind, { from: state.from, to: state.to }); }
export function rangeLabel(r) { return r.from === r.to ? fmtDate(r.from) : `${fmtDate(r.from)} to ${fmtDate(r.to)}`; }

export function warningsBox(warnings) {
  if (!warnings?.length) return '';
  return html`<div class="notice amber"><b>Estimate — some data is incomplete:</b><ul>${warnings.map((w) => html`<li>${w}</li>`)}</ul></div>`;
}

export const STATUS_BADGE = { completed: 'green', cancelled: 'red', 'part-refunded': 'amber' };

/** Owner approval that stays valid for 5 minutes, so managing products doesn't ask for the PIN on every save. */
import { authorize } from './dom.js';
export async function ownerGate(ctx, reason) {
  if (ctx.ownerUntil && Date.now() < ctx.ownerUntil) return true;
  const ok = await authorize(ctx.repo, reason);
  if (ok) ctx.ownerUntil = Date.now() + 5 * 60 * 1000;
  return ok;
}

/** 'cash+upi' -> 'Cash + UPI' for display. */
const PAY_SHORT = { cash: 'Cash', upi: 'UPI', credit: 'Udhar', other: 'Other' };
export const payLabel = (summary) => String(summary || '').split('+').filter(Boolean).map((m) => PAY_SHORT[m] || m).join(' + ');
