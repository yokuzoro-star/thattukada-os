// Owner PIN: protects discounts, cancellations/refunds, stock overrides and settings.
// Stored only as a salted PBKDF2-SHA256 hash (never in plain text). This is a local
// "manager approval" control, not cloud authentication — cloud access uses Supabase Auth.

import { getSettings, AppError } from './common.js';

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function hashPin(pin, saltHex) {
  const salt = saltHex || hex(globalThis.crypto.getRandomValues(new Uint8Array(16)));
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new AppError('insecure', 'PIN needs a secure context (HTTPS or localhost)');
  const key = await subtle.importKey('raw', enc.encode(String(pin)), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode(salt), iterations: 100000, hash: 'SHA-256' }, key, 256);
  return { hash: hex(bits), salt };
}

export function validPinFormat(pin) { return /^\d{4,8}$/.test(String(pin)); }

export async function setPin(repo, newPin, currentPin) {
  const s = await getSettings(repo);
  if (s.pin_hash && !(await verifyPin(repo, currentPin))) throw new AppError('auth', 'Current PIN is wrong');
  if (!validPinFormat(newPin)) throw new AppError('invalid', 'PIN must be 4 to 8 digits');
  const { hash, salt } = await hashPin(newPin);
  const stored = await repo.get('settings', 'settings');
  await repo.update('settings', { ...stored, pin_hash: hash, pin_salt: salt }, { action: 'pin_changed', summary: 'Owner PIN set/changed' });
}

export async function hasPin(repo) { return !!(await getSettings(repo)).pin_hash; }

export async function verifyPin(repo, pin) {
  const s = await getSettings(repo);
  if (!s.pin_hash) return true; // no PIN configured -> nothing to verify
  if (!validPinFormat(pin)) return false;
  const { hash } = await hashPin(pin, s.pin_salt);
  return hash === s.pin_hash;
}
