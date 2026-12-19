// fp.js — Shazam-style landmark audio fingerprinting.
// The same code builds the song database (Node, on the Mac) and matches live audio
// (browser, on the iPhone), so both sides always agree.

export const SR = 11025;       // analysis sample rate
export const NFFT = 1024;      // ~93 ms window
export const HOP = 256;        // ~23 ms per frame
export const FRAME_SEC = HOP / SR;
const BMIN = 6, BMAX = 420;    // ~65 Hz .. ~4.5 kHz
const NB = BMAX - BMIN;
const PEAK_DF = 10, PEAK_DT = 7;   // neighbourhood half-widths for a peak
export const DEFAULTS = { peaksPerSec: 35, fan: 9 };   // tuned on real music: see tools/test-track.mjs
// the live side extracts more peaks than the database so noise can't crowd out the real ones
export const QUERY = { peaksPerSec: 45, fan: 10 };
const DT_MAX = 63, DF_MAX = 120;

// ---------- FFT (radix-2, in place) ----------
const win = new Float32Array(NFFT);
for (let i = 0; i < NFFT; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / NFFT);
const rev = new Uint32Array(NFFT);
{ const bits = Math.log2(NFFT); for (let i = 0; i < NFFT; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; } }
const cosT = new Float32Array(NFFT / 2), sinT = new Float32Array(NFFT / 2);
for (let i = 0; i < NFFT / 2; i++) { cosT[i] = Math.cos((2 * Math.PI * i) / NFFT); sinT[i] = -Math.sin((2 * Math.PI * i) / NFFT); }

function fft(re, im) {
  for (let i = 0; i < NFFT; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let size = 2; size <= NFFT; size <<= 1) {
    const half = size >> 1, step = NFFT / size;
    for (let s = 0; s < NFFT; s += size) {
      for (let k = 0; k < half; k++) {
        const c = cosT[k * step], d = sinT[k * step];
        const a = s + k, b = a + half;
        const tr = re[b] * c - im[b] * d, ti = re[b] * d + im[b] * c;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
}

// Log-magnitude spectrogram, frames x NB
export function spectrogram(x) {
  const nF = Math.max(0, Math.floor((x.length - NFFT) / HOP) + 1);
  const S = new Float32Array(nF * NB);
  const re = new Float32Array(NFFT), im = new Float32Array(NFFT);
  for (let f = 0; f < nF; f++) {
    const o = f * HOP;
    for (let i = 0; i < NFFT; i++) { re[i] = x[o + i] * win[i]; im[i] = 0; }
    fft(re, im);
    const row = f * NB;
    for (let b = 0; b < NB; b++) { const k = b + BMIN; S[row + b] = Math.log(re[k] * re[k] + im[k] * im[k] + 1e-9); }
  }
  return { S, nF };
}

// Find salient spectral peaks: local maxima, whitened against a slow per-bin average,
// then thinned to a fixed density per second so loud passages don't crowd out quiet ones.
export function peaks(x, opts = DEFAULTS) {
  const { S, nF } = spectrogram(x);
  if (nF < 3) return [];
  // whitening: subtract a running mean per bin (removes steady crowd hum / EQ colour)
  const W = new Float32Array(S.length);
  const mean = new Float32Array(NB);
  for (let b = 0; b < NB; b++) mean[b] = S[b];
  const a = 0.03;
  for (let f = 0; f < nF; f++) {
    const row = f * NB;
    for (let b = 0; b < NB; b++) { const v = S[row + b]; mean[b] += a * (v - mean[b]); W[row + b] = v - mean[b]; }
  }
  // separable max filter
  const M1 = new Float32Array(S.length);
  for (let f = 0; f < nF; f++) {
    const row = f * NB;
    for (let b = 0; b < NB; b++) {
      let m = -1e9; const lo = Math.max(0, b - PEAK_DF), hi = Math.min(NB - 1, b + PEAK_DF);
      for (let k = lo; k <= hi; k++) { const v = W[row + k]; if (v > m) m = v; }
      M1[row + b] = m;
    }
  }
  const cand = [];
  for (let f = 0; f < nF; f++) {
    const lo = Math.max(0, f - PEAK_DT), hi = Math.min(nF - 1, f + PEAK_DT);
    const row = f * NB;
    for (let b = 1; b < NB - 1; b++) {
      const v = W[row + b];
      if (v < 0.5 || v !== M1[row + b]) continue;
      let ok = true;
      for (let g = lo; g <= hi; g++) { if (M1[g * NB + b] > v) { ok = false; break; } }
      if (ok) cand.push([f, b + BMIN, v]);
    }
  }
  // density control: best N per ~1 s block
  const block = Math.round(1 / FRAME_SEC), out = [];
  for (let s = 0; s < cand.length;) {
    const blk = Math.floor(cand[s][0] / block); let e = s;
    while (e < cand.length && Math.floor(cand[e][0] / block) === blk) e++;
    const grp = cand.slice(s, e).sort((p, q) => q[2] - p[2]).slice(0, opts.peaksPerSec);
    out.push(...grp); s = e;
  }
  out.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  return out;
}

// Pair peaks into hashes: (f1, f2, dt) -> 24-bit hash, anchored at time t1.
export function hashes(x, opts = DEFAULTS) {
  const P = peaks(x, opts);
  const H = [], T = [];
  for (let i = 0; i < P.length; i++) {
    const [t1, f1] = P[i]; let n = 0;
    for (let j = i + 1; j < P.length && n < opts.fan; j++) {
      const [t2, f2] = P[j]; const dt = t2 - t1;
      if (dt < 1) continue; if (dt > DT_MAX) break;
      if (Math.abs(f2 - f1) > DF_MAX) continue;
      H.push(((f1 & 511) << 15) | ((f2 & 511) << 6) | (dt & 63)); T.push(t1); n++;
    }
  }
  return { H, T };
}

// ---------- database ----------
// Binary layout: [u32 count][u32 hashes sorted...][u32 values...]; value = song<<20 | frame
export function buildDB(songHashes) {
  let n = 0; for (const s of songHashes) n += s.H.length;
  const pairs = new Float64Array(n); let k = 0;
  songHashes.forEach((s, id) => { for (let i = 0; i < s.H.length; i++) pairs[k++] = s.H[i] * 4294967296 + (((id << 20) | s.T[i]) >>> 0); });
  pairs.sort();
  const buf = new Uint32Array(1 + 2 * n); buf[0] = n;
  for (let i = 0; i < n; i++) { const p = pairs[i]; const h = Math.floor(p / 4294967296); buf[1 + i] = h; buf[1 + n + i] = p - h * 4294967296; }
  return buf;
}

export class Matcher {
  constructor(buf, opts = QUERY) {
    const u = new Uint32Array(buf.buffer ?? buf, buf.byteOffset ?? 0);
    const n = u[0]; this.H = u.subarray(1, 1 + n); this.V = u.subarray(1 + n, 1 + 2 * n); this.opts = opts;
  }
  lower(h) { let lo = 0, hi = this.H.length; while (lo < hi) { const m = (lo + hi) >> 1; if (this.H[m] < h) lo = m + 1; else hi = m; } return lo; }
  // x: Float32Array at SR. Returns best candidate with song position at the END of x (seconds).
  match(x) {
    const { H, T } = hashes(x, this.opts);
    const counts = new Map(); const BIAS = 1 << 21;
    for (let i = 0; i < H.length; i++) {
      for (let k = this.lower(H[i]); k < this.H.length && this.H[k] === H[i]; k++) {
        const v = this.V[k]; const song = v >>> 20, dbt = v & 0xfffff;
        const key = song * 4194304 + (dbt - T[i] + BIAS);
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
    // best offset per song, tolerating ±1 frame jitter (helps slight tempo drift)
    const best = new Map();
    for (const [key, c] of counts) {
      const s = c + (counts.get(key - 1) || 0) + (counts.get(key + 1) || 0);
      const song = Math.floor(key / 4194304);
      const b = best.get(song);
      if (!b || s > b.score) best.set(song, { song, score: s, delta: (key % 4194304) - BIAS });
    }
    const ranked = [...best.values()].sort((a, b) => b.score - a.score);
    const top = ranked[0], second = ranked[1]?.score ?? 0;
    if (!top) return { song: -1, score: 0, second: 0, nHashes: H.length, alts: [] };
    const tail = x.length / SR;
    // other strong offsets in the same song (repeated choruses) so the app can pick the one
    // that agrees with where it already thinks the song is
    const alts = [];
    for (const [key, c] of counts) {
      if (Math.floor(key / 4194304) !== top.song || c < top.score * 0.4) continue;
      const delta = (key % 4194304) - BIAS;
      const s = c + (counts.get(key - 1) || 0) + (counts.get(key + 1) || 0);
      if (alts.some(a => Math.abs(a.delta - delta) <= 3)) continue;
      alts.push({ delta, score: s });
    }
    alts.sort((a, b) => b.score - a.score);
    return {
      song: top.song, score: top.score, second, nHashes: H.length,
      position: top.delta * FRAME_SEC + tail,
      alts: alts.slice(0, 6).map(a => ({ position: a.delta * FRAME_SEC + tail, score: a.score })),
    };
  }
}

// Decision rule used by the app and the tests.
export function confident(r, minScore = 12, ratio = 2.2) {
  return r.song >= 0 && r.score >= minScore && r.score >= ratio * Math.max(r.second, 3);
}

// ---------- resampling (browser side gets 44.1/48 kHz mic audio) ----------
export function resample(x, fromSR) {
  if (fromSR === SR) return x;
  const ratio = fromSR / SR, n = Math.floor(x.length / ratio);
  // windowed-sinc low-pass + decimate
  const cutoff = 0.9 * (SR / 2) / fromSR, half = 16 * Math.ceil(ratio);
  const taps = new Float32Array(2 * half + 1); let sum = 0;
  for (let i = -half; i <= half; i++) {
    const w = 0.42 + 0.5 * Math.cos(Math.PI * i / half) + 0.08 * Math.cos(2 * Math.PI * i / half);
    const s = i === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * i) / (Math.PI * i);
    taps[i + half] = s * w; sum += s * w;
  }
  for (let i = 0; i < taps.length; i++) taps[i] /= sum;
  const y = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    const c = Math.round(j * ratio); let acc = 0;
    for (let i = -half; i <= half; i++) { const k = c + i; if (k >= 0 && k < x.length) acc += x[k] * taps[i + half]; }
    y[j] = acc;
  }
  return y;
}
