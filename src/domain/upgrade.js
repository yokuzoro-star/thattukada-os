// One-time steps that run when a device first starts a new app version.
//
// v2 (multi-business): a device that ran the old version may already have pulled Lottery /
// Other Sales rows from the cloud, skipped them (unknown type) and moved its pull cursor
// past them. Resetting the cursor once makes the next sync read everything again; records
// already on the device are skipped by the normal pull logic. No record is changed.

import { nowIso } from '../core/time.js';

export async function runUpgrades(repo) {
  if (await repo.getMeta('upgrade_v2_repull')) return { repull: false };
  await repo.setMeta('sync_cursor', 0);
  await repo.setMeta('upgrade_v2_repull', nowIso());
  return { repull: true };
}
