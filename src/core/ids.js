// Unique identifiers.
// crypto.randomUUID only exists in secure contexts (HTTPS/localhost). When the app is
// opened over plain HTTP on a LAN IP we fall back to getRandomValues, which is available
// everywhere, so IDs stay RFC 4122 v4 UUIDs either way.

export function uuid() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// Stable IDs for records seeded on every device (starter products / ingredients),
// so two devices that were set up separately refer to the same "Chai" when they sync.
export function seedId(kind, slug) {
  return `seed-${kind}-${slug}`;
}
