// Lines up synced lyrics with the exact recordings that were fingerprinted.
// Music-video files often have an intro, a cut verse or an outro, so the lyrics' own timing
// can be seconds off. Using the word timestamps from tools/transcribe.py, this tries every
// synced version on LRCLIB for each song, keeps the one that fits the recording best, and
// writes into app/data/index.json: lrclibId and a timing map [[audioTime, shift], ...]
// (lyric time = audio time - shift; a new pair starts wherever the video cuts or adds a part).
// Only numbers are stored: no lyrics, no audio.
// usage: node tools/align-lyrics.mjs <transcripts-dir>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const trDir = process.argv[2];
const indexPath = path.join(root, 'app/data/index.json');
const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
const catalog = JSON.parse(fs.readFileSync(path.join(root, 'app/data/catalog.json'), 'utf8'));
const cacheDir = path.join(trDir, 'lrclib'); fs.mkdirSync(cacheDir, { recursive: true });

const tok = s => s.toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
function lev(a, b) {
  if (Math.abs(a.length - b.length) > 1) return 2;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
const same = (a, b) => a === b || (a.length > 3 && b.length > 3 && lev(a, b) <= 1);

function parse(lrc) {
  const out = [];
  for (const raw of lrc.split('\n')) {
    const tags = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    const words = tok(raw.replace(/\[[^\]]*\]/g, ''));
    if (words.length) for (const m of tags) out.push({ t: +m[1] * 60 + +m[2], w: words });
  }
  return out.sort((a, b) => a.t - b.t);
}

async function get(url, file) {
  const f = path.join(cacheDir, file);
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  for (let i = 0; ; i++) {
    const r = await fetch(url, { headers: { 'User-Agent': 'live-lyrics (personal use)' } });
    if (r.status === 429 && i < 5) { await new Promise(res => setTimeout(res, 2000 * 2 ** i)); continue; }
    const j = r.ok ? await r.json() : null; fs.writeFileSync(f, JSON.stringify(j)); return j;
  }
}

// every place a lyric line's opening words are heard in the transcript
function matches(lines, W) {
  const M = [];
  lines.forEach((l, i) => {
    const k = Math.min(5, l.w.length);
    for (let j = 0; j < W.length; j++) {
      if (!same(l.w[0], W[j].w) && !(k > 1 && same(l.w[1], W[j].w))) continue;
      let hit = 0, p = j;
      for (let q = 0; q < k && p < W.length; q++) {
        for (let look = 0; look < 2 && p + look < W.length; look++) if (same(l.w[q], W[p + look].w)) { hit++; p += look + 1; break; }
      }
      const need = k <= 2 ? k : Math.ceil(k * 0.6);
      if (hit >= need) M.push({ i, a: W[j].s - (same(l.w[0], W[j].w) ? 0 : 0.3), lt: l.t, sc: hit / k });
    }
  });
  return M;
}

// best chain of matches in order: rewards matched lines, penalises changes of shift
function chain(M) {
  M.sort((x, y) => x.a - y.a);
  const best = M.map(m => m.sc), prev = M.map(() => -1);
  for (let b = 0; b < M.length; b++) for (let a = Math.max(0, b - 400); a < b; a++) {
    if (M[a].i >= M[b].i || M[b].a - M[a].a < 0.3) continue;
    const dOff = Math.abs((M[b].a - M[b].lt) - (M[a].a - M[a].lt));
    const v = best[a] + M[b].sc - (dOff < 1.2 ? 0 : 2.5);
    if (v > best[b]) { best[b] = v; prev[b] = a; }
  }
  let e = best.indexOf(Math.max(...best)); const out = [];
  while (e >= 0) { out.unshift(M[e]); e = prev[e]; }
  return { score: Math.max(0, ...best), anchors: out };
}

// split the chain into stretches with one shift each
function toMap(anchors) {
  const seg = [];
  for (const m of anchors) {
    const off = m.a - m.lt, last = seg.at(-1);
    if (last && Math.abs(off - median(last.offs)) < 1.2) { last.offs.push(off); last.end = m.a; }
    else seg.push({ start: m.a, end: m.a, offs: [off] });
  }
  const good = seg.filter(s => s.offs.length >= 2);
  return good.map((s, k) => [k === 0 ? 0 : +((good[k - 1].end + s.start) / 2).toFixed(1), +median(s.offs).toFixed(2), s.offs.length]);
}
const BIAS = 0.25;
const median = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

for (const [n, s] of index.songs.entries()) {
  const trFile = fs.readdirSync(trDir).find(f => f.endsWith('.json') && f.toLowerCase().includes(s.title.toLowerCase().replace(/^#/, '')));
  if (!trFile) { console.log(`${s.title}: no transcript`); continue; }
  const W = JSON.parse(fs.readFileSync(path.join(trDir, trFile), 'utf8')).flatMap(x => tok(x.w).map(w => ({ w, s: x.s })));
  const cat = catalog.find(c => c.id === s.catalogId);
  const q = `https://lrclib.net/api/search?track_name=${encodeURIComponent(s.title)}&artist_name=${encodeURIComponent(cat?.artist?.split(/,| & /)[0] || s.artist)}`;
  const found = (await get(q, `search-${n}.json`)) || [];
  const cands = new Map();
  for (const r of found) if (r.syncedLyrics) cands.set(r.id, r);
  if (cat?.lrclibId && !cands.has(cat.lrclibId)) { const r = await get(`https://lrclib.net/api/get/${cat.lrclibId}`, `id-${cat.lrclibId}.json`); if (r?.syncedLyrics) cands.set(r.id, r); }
  let best = null;
  for (const r of cands.values()) {
    const lines = parse(r.syncedLyrics);
    if (lines.length < 4) continue;
    const { score, anchors } = chain(matches(lines, W));
    const map = toMap(anchors);
    const cover = score / lines.length;
    const v = { id: r.id, d: Math.round(r.duration), lines: lines.length, cover, map, n: anchors.length };
    // prefer better coverage, then fewer shift changes
    if (!best || v.cover - 0.03 * v.map.length > best.cover - 0.03 * best.map.length) best = v;
  }
  if (!best || !best.map.length) { console.log(`${s.title.padEnd(26)} no reliable alignment (${cands.size} versions, ${W.length} words)`); continue; }
  s.lrclibId = best.id;
  // word timestamps come out ~0.25 s early (measured on songs whose lyrics already fit); tiny shifts are noise
  s.lyricsMap = best.map.map(([at, off]) => [at, Math.abs(off + BIAS) < 0.4 ? 0 : +(off + BIAS).toFixed(2)]);
  console.log(`${s.title.padEnd(26)} audio ${s.duration}s  lyrics #${best.id} (${best.d}s)  matched ${(best.cover * 100).toFixed(0)}% of ${best.lines} lines  shift ${best.map.map(m => `${m[1] > 0 ? '+' : ''}${m[1]}s@${m[0]}s(${m[2]})`).join(' → ')}`);
}
fs.writeFileSync(indexPath, JSON.stringify(index, null, 1));
// kept separately too, so tools/index-songs.mjs (and ./publish.sh) re-apply it on every rebuild
const keep = Object.fromEntries(index.songs.filter(s => s.lyricsMap).map(s => [s.title, { lrclibId: s.lrclibId, lyricsMap: s.lyricsMap }]));
fs.writeFileSync(path.join(root, 'tools/lyrics-timing.json'), JSON.stringify(keep, null, 1));
