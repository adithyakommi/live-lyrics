// Synthesises EDM-ish test songs (with repeated choruses, like real pop structure) so the
// matcher can be tested without real audio. usage: node tools/make-test-songs.mjs <outDir> <count> [seedOffset]
import fs from 'node:fs';
import path from 'node:path';

const [outDir, count = 12, seedOff = 0] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const SRo = 22050;

function rng(seed) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
const midi = n => 440 * 2 ** ((n - 69) / 12);

function song(seed) {
  const r = rng(seed * 7919 + 17);
  const bpm = 96 + Math.floor(r() * 34), beat = 60 / bpm, bar = 4 * beat;
  const key = 45 + Math.floor(r() * 12);
  const scale = [0, 2, 3, 5, 7, 8, 10];
  const prog = Array.from({ length: 4 }, () => scale[Math.floor(r() * 7)]);
  const progB = Array.from({ length: 4 }, () => scale[Math.floor(r() * 7)]);
  const motif = n => Array.from({ length: n }, () => (r() < 0.2 ? null : key + 12 + scale[Math.floor(r() * 7)] + (r() < 0.3 ? 12 : 0)));
  const verseMel = motif(32), chorusMel = motif(32);
  // structure: intro, verse, chorus, drop(no lead), verse, chorus, chorus, outro  (8 bars each section)
  const kf = 40 + r() * 30, kd = 8 + r() * 10, kSweep = 80 + r() * 120, snAmp = 0.15 + r() * 0.2, hatHp = r() < 0.5;
  const sections = ['intro', 'verse', 'chorus', 'drop', 'verse', 'chorus', 'chorus', 'outro'];
  const bars = sections.length * 4;
  const N = Math.ceil(bars * bar * SRo) + SRo;
  const y = new Float32Array(N);
  const add = (t0, dur, f, amp, shape, decay = 3) => {
    const i0 = Math.floor(t0 * SRo), n = Math.floor(dur * SRo);
    let ph = 0;
    for (let i = 0; i < n && i0 + i < N; i++) {
      const t = i / SRo; ph += f / SRo; const p = ph % 1;
      const w = shape === 'sin' ? Math.sin(2 * Math.PI * p) : shape === 'saw' ? 2 * p - 1 : shape === 'sq' ? (p < 0.5 ? 1 : -1) : 1 - 4 * Math.abs(p - 0.5);
      const env = Math.min(1, t * 200) * Math.exp(-decay * t) * Math.min(1, (dur - t) * 50);
      y[i0 + i] += amp * w * env;
    }
  };
  const noise = (t0, dur, amp, hp) => {
    const i0 = Math.floor(t0 * SRo), n = Math.floor(dur * SRo); let last = 0;
    for (let i = 0; i < n && i0 + i < N; i++) { const w = r() * 2 - 1; const v = hp ? w - last : w; last = w; y[i0 + i] += amp * v * Math.exp(-30 * i / SRo); }
  };
  for (let b = 0; b < bars; b++) {
    const sec = sections[Math.floor(b / 4)], t = b * bar;
    const chordRoot = key + (sec === 'chorus' || sec === 'drop' ? progB : prog)[b % 4];
    if (sec !== 'drop') for (const iv of [0, 3, 7]) { add(t, bar, midi(chordRoot + 12 + iv), 0.05, 'saw', 0.4); add(t, bar, midi(chordRoot + 12 + iv) * 1.004, 0.04, 'saw', 0.4); }
    for (let e = 0; e < 8; e++) add(t + e * beat / 2, beat / 2, midi(chordRoot - 12), sec === 'drop' ? 0.35 : 0.22, sec === 'drop' ? 'sq' : 'sin', 6);
    if (sec !== 'intro') for (let k = 0; k < 4; k++) {
      const tk = t + k * beat; const i0 = Math.floor(tk * SRo);
      for (let i = 0; i < 0.25 * SRo && i0 + i < N; i++) { const tt = i / SRo; y[i0 + i] += 0.6 * Math.sin(2 * Math.PI * (kf + kSweep * Math.exp(-30 * tt)) * tt) * Math.exp(-kd * tt); }
      if (k % 2) noise(tk, 0.18, snAmp, false);
      noise(tk + beat / 2, 0.06, 0.12, hatHp);
    }
    if (sec === 'verse' || sec === 'chorus' || sec === 'outro') {
      const mel = sec === 'chorus' ? chorusMel : verseMel;
      for (let e = 0; e < 8; e++) { const n = mel[(b % 4) * 8 + e]; if (n != null) add(t + e * beat / 2, beat / 2, midi(n), 0.12, sec === 'chorus' ? 'sq' : 'tri', 4); }
    }
  }
  let m = 0; for (const v of y) m = Math.max(m, Math.abs(v)); for (let i = 0; i < N; i++) y[i] = (y[i] / m) * 0.9;
  return y;
}

function wav(file, y) {
  const b = Buffer.alloc(44 + y.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + y.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SRo, 24); b.writeUInt32LE(SRo * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(y.length * 2, 40);
  for (let i = 0; i < y.length; i++) b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(y[i] * 32767))), 44 + i * 2);
  fs.writeFileSync(file, b);
}

for (let i = 0; i < +count; i++) {
  const id = i + +seedOff + 1;
  wav(path.join(outDir, `Test Artist - Test Song ${String(id).padStart(2, '0')}.wav`), song(id));
}
console.log(`wrote ${count} songs to ${outDir}`);
