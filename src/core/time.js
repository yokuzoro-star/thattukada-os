// Time helpers. Timestamps are stored as UTC ISO strings. Business dates (which day a
// sale belongs to) are computed in Asia/Kolkata. IST is a fixed UTC+05:30 offset with no
// daylight saving, so plain offset arithmetic is exact and works identically in Node and
// in every browser (no dependence on the device's own timezone setting).

const IST_OFFSET_MS = 330 * 60 * 1000;
let clock = () => Date.now();

/** Tests can freeze or move time. */
export function setClock(fn) { clock = fn || (() => Date.now()); }
export function now() { return clock(); }
export function nowIso() { return new Date(clock()).toISOString(); }

/** 'YYYY-MM-DD' business date in IST for a timestamp (ms, Date or ISO string). */
export function istDate(ts = clock()) {
  const ms = typeof ts === 'number' ? ts : new Date(ts).getTime();
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}
export function todayIST() { return istDate(clock()); }

/** IST wall-clock parts for a timestamp. */
export function istParts(ts = clock()) {
  const ms = typeof ts === 'number' ? ts : new Date(ts).getTime();
  const d = new Date(ms + IST_OFFSET_MS);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes(), dow: d.getUTCDay() };
}

/** Convert an IST business date + optional HH:MM to a UTC ISO timestamp. */
export function istToIso(dateStr, time = '12:00') {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, d, hh, mm) - IST_OFFSET_MS).toISOString();
}

export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function daysBetween(a, b) {
  const pa = Date.parse(a + 'T00:00:00Z'), pb = Date.parse(b + 'T00:00:00Z');
  return Math.round((pb - pa) / 86400000);
}

/** 'YYYY-MM-DD' -> 'DD-MM-YYYY' (the display format requested by the shop). */
export function fmtDate(dateStr) {
  if (!dateStr) return '';
  const [y, m, d] = dateStr.slice(0, 10).split('-');
  return `${d}-${m}-${y}`;
}

/** 'DD-MM-YYYY' -> 'YYYY-MM-DD'. */
export function parseDisplayDate(s) {
  const m = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(String(s).trim());
  if (!m) return null;
  return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

export function fmtTime(iso) {
  const p = istParts(iso);
  const h12 = ((p.hh + 11) % 12) + 1;
  return `${String(h12).padStart(2, '0')}:${String(p.mm).padStart(2, '0')} ${p.hh < 12 ? 'AM' : 'PM'}`;
}
export function fmtDateTime(iso) {
  if (!iso) return '';
  return `${fmtDate(istDate(iso))} ${fmtTime(iso)}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function monthLabel(ym) { const [y, m] = ym.split('-'); return `${MONTHS[Number(m) - 1]} ${y}`; }
export function monthShort(m) { return MONTHS[m - 1]; }

export function monthEnd(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/**
 * Inclusive business-date range for the dashboard / report filters.
 * kind: today | yesterday | week | month | year | custom
 */
export function periodRange(kind, opts = {}) {
  const today = opts.today || todayIST();
  switch (kind) {
    case 'today': return { from: today, to: today };
    case 'yesterday': { const y = addDays(today, -1); return { from: y, to: y }; }
    case 'week': {
      // Week starts Monday.
      const [y, m, d] = today.split('-').map(Number);
      const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      const back = (dow + 6) % 7;
      return { from: addDays(today, -back), to: today };
    }
    case 'month': return { from: today.slice(0, 8) + '01', to: today };
    case 'year': return { from: today.slice(0, 5) + '01-01', to: today };
    case 'custom': {
      let { from, to } = opts;
      if (!from || !to) return { from: today, to: today };
      if (from > to) [from, to] = [to, from];
      return { from, to };
    }
    default: throw new Error('Unknown period ' + kind);
  }
}

export function inRange(dateStr, range) {
  return dateStr >= range.from && dateStr <= range.to;
}

export function eachDay(range) {
  const out = [];
  for (let d = range.from; d <= range.to; d = addDays(d, 1)) out.push(d);
  return out;
}
