import { test } from 'node:test';
import assert from 'node:assert/strict';
import { istDate, fmtDate, fmtDateTime, periodRange, setClock, istToIso, addDays, parseDisplayDate } from '../src/core/time.js';
import { convert, normalizeUnit } from '../src/core/units.js';
import { toPaise, fmtMoney } from '../src/core/money.js';
import { uuid } from '../src/core/ids.js';

test('business date uses Asia/Kolkata regardless of device timezone', () => {
  assert.equal(istDate('2026-12-11T18:29:00Z'), '2026-12-11'); // 23:59 IST
  assert.equal(istDate('2026-12-11T18:30:00Z'), '2026-12-12'); // 00:00 IST next day
  assert.equal(istToIso('2026-12-12', '00:00'), '2026-12-11T18:30:00.000Z');
  assert.equal(fmtDate('2026-12-05'), '05-12-2026');
  assert.equal(parseDisplayDate('5-12-2026'), '2026-12-05');
  assert.equal(fmtDateTime('2026-12-12T08:15:00Z'), '12-12-2026 01:45 PM');
});

test('period ranges', () => {
  setClock(() => Date.parse('2026-12-12T06:00:00Z')); // Saturday
  assert.deepEqual(periodRange('today'), { from: '2026-12-12', to: '2026-12-12' });
  assert.deepEqual(periodRange('yesterday'), { from: '2026-12-11', to: '2026-12-11' });
  assert.deepEqual(periodRange('week'), { from: '2026-12-07', to: '2026-12-12' });
  assert.deepEqual(periodRange('month'), { from: '2026-12-01', to: '2026-12-12' });
  assert.deepEqual(periodRange('year'), { from: '2026-01-01', to: '2026-12-12' });
  assert.deepEqual(periodRange('custom', { from: '2026-12-10', to: '2026-12-01' }), { from: '2026-12-01', to: '2026-12-10' });
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  setClock(null);
});

test('units and money', () => {
  assert.equal(convert(250, 'ml', 'litre'), 0.25);
  assert.equal(convert(2, 'kg', 'g'), 2000);
  assert.equal(convert(1, 'dozen', 'piece'), 12);
  assert.throws(() => convert(1, 'kg', 'litre'), /Cannot convert/);
  assert.equal(normalizeUnit('Ltr'), 'litre');
  assert.equal(toPaise('12.345'), 1235);
  assert.equal(toPaise(0.1 + 0.2), 30);
  assert.equal(fmtMoney(12345678), '₹1,23,456.78');
  assert.equal(fmtMoney(-500), '−₹5');
});

test('uuids are unique v4', () => {
  const s = new Set(Array.from({ length: 2000 }, uuid));
  assert.equal(s.size, 2000);
  assert.match([...s][0], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
