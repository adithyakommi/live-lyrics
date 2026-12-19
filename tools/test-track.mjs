// Simulates the app listening continuously: an 8 s window re-matched every 2 s, fed to the
// Tracker. Measures how fast it locks on, whether the song+position are right, and whether
// it ever locks onto songs that aren't in the database.
// usage: node tools/test-track.mjs <songsDir> <decoysDir> [streamsPerSong=3]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SR, Matcher, QUERY } from '../app/fp.js';
import { Tracker, TRACK } from '../app/tracker.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const [songsDir, decoysDir, nArg] = process.argv.slice(2);
const N = +(nArg || 3);
for (const [k, v] of Object.entries(process.env)) if (k.startsWith('T_') && k.slice(2) in TRACK) TRACK[k.slice(2)] = +v;
if (process.env.QPPS) QUERY.peaksPerSec = +process.env.QPPS;
if (process.env.QFAN) QUERY.fan = +process.env.QFAN;
const WIN = +(process.env.WIN || 8), STEP = +(process.env.STEP || 2), STREAM = +(process.env.STREAM || 30);
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;

const idx = JSON.parse(fs.readFileSync(path.join(root, 'app/data/index.json'), 'utf8')).songs;
const buf = fs.readFileSync(path.join(root, 'app/data', JSON.parse(fs.readFileSync(path.join(root, 'app/data/index.json'), 'utf8')).fp));
const m = new Matcher(new Uint32Array(buf.buffer, buf.byteOffset, buf.length / 4), QUERY);
const AUDIO = /\.(mp3|m4a|aac|wav|aiff?|flac|ogg|opus)$/i;
let seed = 777; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

function clip(file, start, len, af) {
  const args = ['-v', 'error', '-ss', String(start), '-i', file];
  if (af) args.push('-af', af);
  args.push('-t', String(len), '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-');
  const raw = execFileSync('ffmpeg', args, { maxBuffer: 1 << 28 });
  return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
}
const rms = x => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);
function crowd(n) {
  const y = new Float32Array(n); let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < n; i++) { const w = rnd() * 2 - 1; b0 = 0.99765 * b0 + w * 0.099; b1 = 0.963 * b1 + w * 0.2965; b2 = 0.57 * b2 + w * 1.0527; y[i] = (b0 + b1 + b2 + w * 0.1848) * 0.3; }
  for (let v = 0; v < 10; v++) {
    const f0 = 180 + rnd() * 700, rate = 2 + rnd() * 5; let ph = 0, lp = 0;
    for (let i = 0; i < n; i++) { const env = 0.5 + 0.5 * Math.sin(2 * Math.PI * rate * i / SR + v); lp += 0.2 * ((rnd() * 2 - 1) - lp); ph += (f0 * (1 + 0.02 * Math.sin(i / 900))) / SR; y[i] += 0.15 * env * (lp + 0.6 * Math.sin(2 * Math.PI * ph)); }
  }
  return y;
}
const mix = (x, snr) => { const c = crowd(x.length); const k = rms(x) / (rms(c) * 10 ** (snr / 20)); return x.map((v, i) => v + k * c[i]); };
const phoneClip = x => { const g = 0.6 / (rms(x) * 2); return x.map(v => Math.max(-0.5, Math.min(0.5, v * g))); };
const REVERB = 'aecho=0.8:0.6:43|97|151|233:0.45|0.32|0.22|0.15', EQ = 'highpass=f=180,lowpass=f=7000';
const CONDS = {
  'clean': {},
  'crowd +5dB': { snr: 5 },
  'crowd 0dB': { snr: 0 },
  'CONCERT +5dB': { af: `atempo=1.02,${REVERB},${EQ}`, tempo: 1.02, snr: 5, clip: true },
  'CONCERT 0dB': { af: `atempo=1.02,${REVERB},${EQ}`, tempo: 1.02, snr: 0, clip: true },
  'CONCERT -5dB': { af: `atempo=1.02,${REVERB},${EQ}`, tempo: 1.02, snr: -5, clip: true },
};
function degrade(x, c) { if (c.snr != null) x = mix(x, c.snr); if (c.clip) x = phoneClip(x); return x; }

function run(x, durations) {
  const tr = new Tracker(durations); const log = [];
  for (let end = WIN; end <= x.length / SR + 1e-6; end += STEP) {
    const w = x.subarray(Math.round((end - WIN) * SR), Math.round(end * SR));
    log.push({ t: end, st: tr.update(m.match(w), end) });
  }
  return log;
}

const durations = idx.map(s => s.duration);
const files = fs.readdirSync(songsDir).filter(f => AUDIO.test(f)).sort().map(f => path.join(songsDir, f));
const dur = f => +execFileSync('ffprobe', ['-v', 'quiet', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString();
console.log(`window ${WIN}s every ${STEP}s, stream ${STREAM}s`);
console.log('condition        locked≤10s  ≤16s  ≤30s  wrong-song  bad-pos  median-lock  time-correct-when-shown');
for (const [name, c] of Object.entries(CONDS)) {
  if (ONLY && !ONLY.test(name)) continue;
  let n = 0, l10 = 0, l16 = 0, l30 = 0, wrong = 0, badPos = 0, lockedSteps = 0, goodSteps = 0; const lockT = [];
  for (const f of files) {
    const truth = files.indexOf(f); const D = dur(f);
    for (let k = 0; k < N; k++) {
      const len = Math.min(STREAM, D - 4); const start = 1 + rnd() * Math.max(0, D - len * 1.05 - 3);
      const x = degrade(clip(f, start, len, c.af), c); n++;
      const log = run(x, durations);
      const first = log.find(e => e.st.status === 'locked');
      if (first) { lockT.push(first.t); if (first.t <= 10) l10++; if (first.t <= 16) l16++; l30++; }
      // any wrong lock at any time, and position error at every locked step
      if (log.some(e => e.st.status === 'locked' && e.st.song !== truth)) wrong++;
      for (const e of log) if (e.st.status === 'locked') { lockedSteps++; if (e.st.song === truth && Math.abs(e.st.position - (start + e.t * (c.tempo || 1))) <= 1.0) goodSteps++; }
      if (log.some(e => e.st.status === 'locked' && e.st.song === truth && Math.abs(e.st.position - (start + e.t * (c.tempo || 1))) > 1.0)) { badPos++; if (process.env.DIAG) { const e = log.find(e => e.st.status === 'locked' && e.st.song === truth && Math.abs(e.st.position - (start + e.t * (c.tempo || 1))) > 1.0); console.log('  bad pos:', name, idx[truth].title, 'err', (e.st.position - (start + e.t * (c.tempo || 1))).toFixed(1) + 's'); } }
    }
  }
  lockT.sort((a, b) => a - b);
  const p = a => `${Math.round(100 * a / n)}%`.padStart(5);
  console.log(`${name.padEnd(16)} ${p(l10)}      ${p(l16)} ${p(l30)}  ${p(wrong)}       ${p(badPos)}   ${(lockT.length ? lockT[lockT.length >> 1] + 's' : '-').padEnd(12)} ${lockedSteps ? Math.round(100 * goodSteps / lockedSteps) + '%' : '-'}`);
}
// false locks: 40 s streams of songs not in the DB under various noise, plus pure crowd
let fl = 0, fn = 0;
const decoys = decoysDir ? fs.readdirSync(decoysDir).filter(f => AUDIO.test(f)).map(f => path.join(decoysDir, f)) : [];
for (const f of decoys) for (const snr of [10, 5, 0, -5]) { fn++; const x = mix(clip(f, 3, 40), snr); const L = run(x, durations).filter(e => e.st.status === 'locked'); if (L.length) { fl++; if (process.env.DIAG) console.log('  false lock:', path.basename(f), snr + 'dB ->', idx[L[0].st.song].title, 'at', L[0].t + 's'); } }
for (let k = 0; k < 6; k++) { fn++; const L = run(crowd(SR * 40), durations).filter(e => e.st.status === 'locked'); if (L.length) { fl++; if (process.env.DIAG) console.log('  false lock: crowd only ->', idx[L[0].st.song].title); } }
console.log(`\nfalse locks on unknown music / crowd-only streams: ${fl}/${fn}`);
