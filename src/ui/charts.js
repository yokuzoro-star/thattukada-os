// Dependency-free SVG charts.
import { html, raw, esc } from './dom.js';
import { fmtMoney } from '../core/money.js';

const compact = (paise) => {
  const r = paise / 100;
  const a = Math.abs(r);
  const s = a >= 1e7 ? (a / 1e7).toFixed(1) + 'Cr' : a >= 1e5 ? (a / 1e5).toFixed(1) + 'L' : a >= 1e3 ? (a / 1e3).toFixed(1) + 'k' : a.toFixed(0);
  return (r < 0 ? '-' : '') + '₹' + s;
};

/**
 * Bar chart with optional line overlay.
 * data: [{ label, value, value2?, line? }]  (paise)
 */
export function barChart(data, { height = 220, line = false, bar2 = false, labelEvery = 0 } = {}) {
  if (!data.length) return html`<div class="empty">No data for this period</div>`;
  const W = Math.max(320, data.length * 28 + 60), H = height, L = 52, B = 26, T = 12, R = 8;
  const vals = data.flatMap((d) => [d.value, bar2 ? d.value2 || 0 : 0, line ? d.line || 0 : 0]);
  let max = Math.max(0, ...vals), min = Math.min(0, ...vals);
  if (max === min) max = min + 100;
  const y = (v) => T + (H - T - B) * (1 - (v - min) / (max - min));
  const bw = (W - L - R) / data.length;
  const every = labelEvery || Math.ceil(data.length / 12);
  const ticks = 4;
  let g = '';
  for (let i = 0; i <= ticks; i++) {
    const v = min + ((max - min) * i) / ticks;
    g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${esc(compact(v))}</text>`;
  }
  g += `<line class="axis" x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}"/>`;
  data.forEach((d, i) => {
    const x = L + i * bw;
    const w = Math.max(2, (bar2 ? bw / 2 : bw) * 0.72);
    const y0 = y(0), y1 = y(d.value);
    g += `<rect class="bar ${d.value < 0 ? 'neg' : ''}" x="${x + bw * 0.14}" y="${Math.min(y0, y1)}" width="${w}" height="${Math.max(1, Math.abs(y1 - y0))}" rx="3"><title>${esc(d.label)}: ${esc(fmtMoney(d.value))}</title></rect>`;
    if (bar2) {
      const y2 = y(d.value2 || 0);
      g += `<rect class="bar2" x="${x + bw * 0.14 + w}" y="${Math.min(y0, y2)}" width="${w}" height="${Math.max(1, Math.abs(y2 - y0))}" rx="3"><title>${esc(d.label)}: ${esc(fmtMoney(d.value2 || 0))}</title></rect>`;
    }
    if (i % every === 0) g += `<text x="${x + bw / 2}" y="${H - 8}" text-anchor="middle">${esc(d.label)}</text>`;
  });
  if (line) {
    const pts = data.map((d, i) => `${L + i * bw + bw / 2},${y(d.line || 0)}`).join(' ');
    g += `<polyline class="line2" points="${pts}"/>`;
  }
  return html`<div style="overflow-x:auto"><svg class="chart" viewBox="0 0 ${W} ${H}" style="min-width:${Math.min(W, 900)}px" role="img">${raw(g)}</svg></div>`;
}

/** Horizontal bars, e.g. product revenue or expense categories. rows: [{label, value, note}] */
export function hBars(rows, { format = fmtMoney } = {}) {
  if (!rows.length) return html`<div class="empty">Nothing to show</div>`;
  const max = Math.max(...rows.map((r) => Math.abs(r.value)), 1);
  return html`${rows.map((r) => html`<div class="hbar"><span>${r.label}</span><div class="track"><div class="fill" style="width:${Math.round((Math.abs(r.value) / max) * 100)}%"></div></div><b class="num">${format(r.value)}${r.note ? html` <span class="muted tiny">${r.note}</span>` : ''}</b></div>`)}`;
}

export function legend(items) {
  return html`<div class="legend">${items.map(([cls, label]) => html`<span><i style="background:${cls}"></i>${label}</span>`)}</div>`;
}
