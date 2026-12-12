// Units and conversion. Every ingredient has one stock unit (e.g. litre). Recipes may be
// written in a compatible unit (ml) and are converted into the stock unit on save.
// Unknown/custom units are allowed but only convert to themselves.

export const UNITS = {
  kg: { dim: 'mass', factor: 1000, label: 'kg' },
  g: { dim: 'mass', factor: 1, label: 'gram' },
  litre: { dim: 'volume', factor: 1000, label: 'litre' },
  ml: { dim: 'volume', factor: 1, label: 'ml' },
  piece: { dim: 'count', factor: 1, label: 'piece' },
  dozen: { dim: 'count', factor: 12, label: 'dozen' },
  packet: { dim: 'packet', factor: 1, label: 'packet' },
  cylinder: { dim: 'cylinder', factor: 1, label: 'cylinder' },
  bundle: { dim: 'bundle', factor: 1, label: 'bundle' },
  box: { dim: 'box', factor: 1, label: 'box' },
};

export const UNIT_KEYS = Object.keys(UNITS);

export function normalizeUnit(u) {
  const s = String(u || '').trim().toLowerCase();
  const alias = { l: 'litre', liter: 'litre', litres: 'litre', liters: 'litre', ltr: 'litre', gram: 'g', grams: 'g', gm: 'g', gms: 'g', kgs: 'kg', pcs: 'piece', pc: 'piece', pieces: 'piece', nos: 'piece', no: 'piece', packets: 'packet', pkt: 'packet' };
  return alias[s] || s;
}

export function compatibleUnits(unit) {
  const u = UNITS[normalizeUnit(unit)];
  if (!u) return [normalizeUnit(unit)];
  return UNIT_KEYS.filter((k) => UNITS[k].dim === u.dim);
}

/** Convert qty from one unit into another. Throws if incompatible. */
export function convert(qty, from, to) {
  const f = normalizeUnit(from), t = normalizeUnit(to);
  if (f === t) return Number(qty);
  const a = UNITS[f], b = UNITS[t];
  if (!a || !b || a.dim !== b.dim) throw new Error(`Cannot convert ${from} to ${to}`);
  return (Number(qty) * a.factor) / b.factor;
}

/** Round quantities to 4 decimals to keep stock totals tidy. */
export const roundQty = (q) => Math.round(Number(q) * 10000) / 10000;

export function fmtQty(q, unit) {
  const n = roundQty(q);
  const s = Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  return unit ? `${s} ${UNITS[normalizeUnit(unit)]?.label || unit}` : s;
}
