// Document numbers for the Lottery and Other Sales businesses:
// <letter><device code><YYMMDD>-<seq>, e.g. LA261218-004. The device code keeps numbers
// from two devices apart, exactly like Thattukada bill numbers (which are not changed).

import { thisDevice } from './setup.js';

export async function nextDocNo(repo, store, letter, date) {
  const dev = await thisDevice(repo);
  const prefix = `${letter}${dev.code}${date.slice(2, 4)}${date.slice(5, 7)}${date.slice(8, 10)}-`;
  let max = 0;
  for (const r of await repo.byIndex(store, 'business_date', date)) {
    if (r.sale_no?.startsWith(prefix)) max = Math.max(max, Number(r.sale_no.slice(prefix.length)) || 0);
  }
  return prefix + String(max + 1).padStart(3, '0');
}
