// Stress-tests the matcher with concert-like degradations.
// usage: node tools/test-match.mjs <songsDir> <decoysDir> [clipsPerSong=6] [--quick]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SR, Matcher, confident, QUERY } from '../app/fp.js';
if (process.env.QPPS) QUERY.peaksPerSec = +process.env.QPPS;
if (process.env.QFAN) QUERY.fan = +process.env.QFAN;
const MIN = +(process.env.MIN || 12), RATIO = +(process.env.RATIO || 2.2);
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const [songsDir, decoysDir, perSongArg] = process.argv.slice(2);
const perSong = +(perSongArg || 6);
const idx = JSON.parse(fs.readFileSync(path.join(root, 'app/data/index.json'), 'utf8')).songs;
const buf = fs.readFileSync(path.join(root, 'app/data', JSON.parse(fs.readFileSync(path.join(root, 'app/data/index.json'), 'utf8')).fp));
const m = new Matcher(new Uint32Array(buf.buffer, buf.byteOffset, buf.length / 4), QUERY);
const AUDIO = /\.(mp3|m4a|aac|wav|aiff?|flac|ogg|opus)$/i;

let seed = 12345; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

function clip(file, start, len, af) {
  const args = ['-v', 'error', '-ss', String(start), '-i', file];
  if (af) args.push('-af', af);
  args.push('-t', String(len), '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-');
  const raw = execFileSync('ffmpeg', args, { maxBuffer: 1 << 28 });
  return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
}
const rms = x => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);

// crowd: pink-ish rumble + babble (modulated band noise) + people singing/screaming tones
function crowd(n) {
  const y = new Float32Array(n); let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < n; i++) { const w = rnd() * 2 - 1; b0 = 0.99765 * b0 + w * 0.099; b1 = 0.963 * b1 + w * 0.2965; b2 = 0.57 * b2 + w * 1.0527; y[i] = (b0 + b1 + b2 + w * 0.1848) * 0.3; }
  for (let v = 0; v < 10; v++) {
    const f0 = 180 + rnd() * 700, rate = 2 + rnd() * 5; let ph = 0, lp = 0;
    for (let i = 0; i < n; i++) { const env = 0.5 + 0.5 * Math.sin(2 * Math.PI * rate * i / SR + v); lp += 0.2 * ((rnd() * 2 - 1) - lp); ph += (f0 * (1 + 0.02 * Math.sin(i / 900))) / SR; y[i] += 0.15 * env * (lp + 0.6 * Math.sin(2 * Math.PI * ph) * (rnd() < 0.5 ? 1 : 0.8)); }
  }
  return y;
}
function mix(x, snrDb) {
  const c = crowd(x.length); const k = rms(x) / (rms(c) * 10 ** (snrDb / 20));
  return x.map((v, i) => v + k * c[i]);
}
function phoneClip(x) { const g = 0.6 / (rms(x) * 2); return x.map(v => Math.max(-0.5, Math.min(0.5, v * g))); }

const REVERB = 'aecho=0.8:0.6:43|97|151|233:0.45|0.32|0.22|0.15';
const PHONE_EQ = 'highpass=f=180,lowpass=f=7000';
const CONDS = {
  'clean':                 { },
  'crowd +5dB':            { snr: 5 },
  'crowd 0dB':             { snr: 0 },
  'crowd -5dB':            { snr: -5 },
  'phone mic + clipping':  { af: PHONE_EQ, clip: true },
  'big room reverb':       { af: REVERB },
  'tempo +3%':             { af: 'atempo=1.03', tempo: 1.03 },
  'CONCERT (all, 0dB)':    { af: `atempo=1.02,${REVERB},${PHONE_EQ}`, tempo: 1.02, snr: 0, clip: true },
  'CONCERT (all, -5dB)':   { af: `atempo=1.02,${REVERB},${PHONE_EQ}`, tempo: 1.02, snr: -5, clip: true },
};
const LENS = (process.env.LENS || '4,6,8').split(',').map(Number);

const files = fs.readdirSync(songsDir).filter(f => AUDIO.test(f)).sort().map(f => path.join(songsDir, f));
const dur = f => +execFileSync('ffprobe', ['-v', 'quiet', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString();
const songOf = f => idx.findIndex(s => path.basename(f).includes(s.title));

const results = {};
for (const [name, c] of Object.entries(CONDS)) {
  if (ONLY && !ONLY.test(name)) continue;
  for (const len of LENS) {
    const r = results[`${name}|${len}`] = { ok: 0, okPos: 0, wrong: 0, none: 0, n: 0, ms: 0 };
    for (const f of files) {
      const truth = files.indexOf(f), D = dur(f);
      for (let k = 0; k < perSong; k++) {
        const start = 2 + rnd() * (D - len * 1.1 - 4);
        let x = clip(f, start, len, c.af);
        if (c.snr != null) x = mix(x, c.snr);
        if (c.clip) x = phoneClip(x);
        const t0 = performance.now(); const res = m.match(x); r.ms += performance.now() - t0; r.n++;
        const truePos = start + len * (c.tempo || 1);
        if (process.env.DIAG) { (r.diag ??= {}); const nm = idx[truth].title; (r.diag[nm] ??= []).push(res.song === truth ? res.score : `x${res.score}/${res.second}`); }
        if (!confident(res, MIN, RATIO)) r.none++;
        else if (res.song !== truth) r.wrong++;
        else {
          r.ok++;
          // a hit on a repeated chorus is fine if any strong alternative is the true spot
          const posErr = Math.min(...[res.position, ...res.alts.map(a => a.position)].map(p => Math.abs(p / (c.tempo || 1) - truePos / (c.tempo || 1))));
          if (posErr < 1.0) r.okPos++;
        }
      }
    }
  }
}
// false positives: songs NOT in the database, and pure crowd noise
let fp = 0, fpN = 0;
const decoys = decoysDir ? fs.readdirSync(decoysDir).filter(f => AUDIO.test(f)).map(f => path.join(decoysDir, f)) : [];
const fpScores = [];
for (const f of decoys) for (let k = 0; k < 15; k++) { const D = dur(f); let x = mix(clip(f, 2 + rnd() * (D - 12), 6 + rnd() * 2), rnd() * 10 - 5); fpN++; const q = m.match(x); fpScores.push(q.score); if (confident(q, MIN, RATIO)) fp++; }
for (let k = 0; k < 30; k++) { fpN++; const q = m.match(crowd(SR * 7)); fpScores.push(q.score); if (confident(q, MIN, RATIO)) fp++; }
if (process.env.DIAG) console.log('\nunknown-audio top scores:', fpScores.sort((a,b)=>b-a).slice(0,15).join(' '));

const pct = (a, b) => `${((100 * a) / b).toFixed(0)}%`.padStart(5);
console.log(`condition                 len  right  +pos<1s  wrong  none   ms/match`);
for (const [k, r] of Object.entries(results)) {
  const [name, len] = k.split('|');
  console.log(`${name.padEnd(24)} ${len.padStart(3)}s ${pct(r.ok, r.n)} ${pct(r.okPos, r.n)}   ${pct(r.wrong, r.n)} ${pct(r.none, r.n)}   ${(r.ms / r.n).toFixed(0)}`);
}
if (process.env.DIAG) for (const [k, r] of Object.entries(results)) { console.log('\n' + k); for (const [nm, v] of Object.entries(r.diag || {})) console.log('  ', nm.padEnd(14), v.join(' ')); }
console.log(`\nfalse matches on unknown songs / pure crowd noise: ${fp}/${fpN}`);
