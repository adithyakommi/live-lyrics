// Draws the home-screen icon (gradient + three "lyric lines", the middle one lit) as PNGs.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '../app');
const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc = b => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };

function icon(S) {
  const px = Buffer.alloc(S * (S * 4 + 1));
  const lerp = (a, b, t) => a + (b - a) * t;
  // rounded bar: x0..x1 at centre y, height h; returns coverage 0..1 (anti-aliased)
  const bar = (x, y, x0, x1, yc, h) => {
    const r = h / 2, cx = Math.max(x0 + r, Math.min(x1 - r, x)), d = Math.hypot(x - cx, y - yc) - r;
    return Math.max(0, Math.min(1, 0.5 - d));
  };
  for (let y = 0; y < S; y++) {
    px[y * (S * 4 + 1)] = 0;
    for (let x = 0; x < S; x++) {
      const u = x / S, v = y / S, t = (u + v) / 2;
      // violet -> pink diagonal, darkened at the bottom
      let r = lerp(124, 236, t), g = lerp(58, 72, t), b = lerp(237, 153, t);
      const glow = Math.exp(-((u - 0.25) ** 2 + (v - 0.2) ** 2) * 6) * 40;
      r = r * (1 - v * 0.35) + glow; g = g * (1 - v * 0.35) + glow; b = b * (1 - v * 0.3) + glow;
      const s = S / 100;
      const dim = Math.max(bar(x, y, 22 * s, 62 * s, 33 * s, 9 * s), bar(x, y, 22 * s, 70 * s, 67 * s, 9 * s));
      const lit = bar(x, y, 22 * s, 80 * s, 50 * s, 12 * s);
      r = lerp(r, 255, dim * 0.45); g = lerp(g, 255, dim * 0.45); b = lerp(b, 255, dim * 0.45);
      r = lerp(r, 255, lit); g = lerp(g, 255, lit); b = lerp(b, 255, lit);
      const o = y * (S * 4 + 1) + 1 + x * 4;
      px[o] = Math.min(255, r); px[o + 1] = Math.min(255, g); px[o + 2] = Math.min(255, b); px[o + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(px)), chunk('IEND', Buffer.alloc(0))]);
}
for (const S of [180, 512]) fs.writeFileSync(path.join(out, `icon-${S}.png`), icon(S));
console.log('icons written');
