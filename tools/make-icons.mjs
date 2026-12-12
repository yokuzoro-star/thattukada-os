// Generates the PWA icons (PNG 192/512 + maskable + SVG) with no dependencies.
// Run: node tools/make-icons.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const GREEN = [0x17, 0x3d, 0x2b], CREAM = [0xf4, 0xf1, 0xe6], STEAM = [0x9f, 0xc9, 0xb0];

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x / size, y / size);
      const i = y * (size * 4 + 1) + 1 + x * 4;
      raw[i] = r; raw[i + 1] = g; raw[i + 2] = b; raw[i + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** A tea glass (thattukada style) on green. u,v in 0..1. pad shrinks the art for maskable safe zone. */
function art(u, v, { rounded, pad }) {
  const s = (t) => (t - pad) / (1 - 2 * pad);
  const x = s(u), y = s(v);
  if (rounded) {
    const r = 0.2, cx = Math.min(Math.max(u, r), 1 - r), cy = Math.min(Math.max(v, r), 1 - r);
    if ((u - cx) ** 2 + (v - cy) ** 2 > r * r) return [0, 0, 0, 0];
  }
  // glass: trapezoid from y .34 to .82
  if (y > 0.34 && y < 0.82) {
    const t = (y - 0.34) / 0.48;
    const half = 0.2 - 0.05 * t;
    if (Math.abs(x - 0.5) < half) {
      if (y < 0.46) return [...CREAM, 255];         // froth
      return [0xc8, 0x8a, 0x4a, 255];              // chai
    }
  }
  // base line
  if (y >= 0.82 && y < 0.86 && Math.abs(x - 0.5) < 0.17) return [...CREAM, 255];
  // steam: two wavy lines
  for (const off of [-0.07, 0.07]) {
    const sx = 0.5 + off + 0.025 * Math.sin((y - 0.12) * 22);
    if (y > 0.12 && y < 0.29 && Math.abs(x - sx) < 0.018) return [...STEAM, 255];
  }
  return [...GREEN, 255];
}

mkdirSync('icons', { recursive: true });
writeFileSync('icons/icon-192.png', png(192, (u, v) => art(u, v, { rounded: true, pad: 0 })));
writeFileSync('icons/icon-512.png', png(512, (u, v) => art(u, v, { rounded: true, pad: 0 })));
writeFileSync('icons/maskable-512.png', png(512, (u, v) => art(u, v, { rounded: false, pad: 0.1 })));
writeFileSync('icons/icon.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="20" fill="#173d2b"/><path d="M30 34h40l-5 48H35z" fill="#c88a4a"/><path d="M30 34h40l-1.2 12H31.2z" fill="#f4f1e6"/><rect x="33" y="82" width="34" height="4" fill="#f4f1e6"/><path d="M43 12c-3 5 3 8 0 17M57 12c-3 5 3 8 0 17" stroke="#9fc9b0" stroke-width="3.5" fill="none" stroke-linecap="round"/></svg>`);
console.log('icons written');
