// Fingerprints every audio file in a folder and writes app/data/fp.bin + app/data/index.json.
// Files are matched to the Chainsmokers catalog by title (file tags or "Artist - Title" name).
// Songs not in the catalog (other artists they play live) are added as extra entries.
// usage: node tools/index-songs.mjs [songs-folder]      (default: ./songs)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { SR, hashes, buildDB, DEFAULTS } from '../app/fp.js';
if (process.env.PPS) DEFAULTS.peaksPerSec = +process.env.PPS;
if (process.env.FAN) DEFAULTS.fan = +process.env.FAN;

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.resolve(process.argv[2] || path.join(root, 'songs'));
const dataDir = path.join(root, 'app/data');
const catalog = JSON.parse(fs.readFileSync(path.join(dataDir, 'catalog.json'), 'utf8'));
const timingFile = path.join(root, 'tools/lyrics-timing.json');
const timing = fs.existsSync(timingFile) ? JSON.parse(fs.readFileSync(timingFile, 'utf8')) : {};
const AUDIO = /\.(mp3|m4a|aac|wav|aiff?|flac|ogg|opus|alac|caf)$/i;

const norm = s => (s || '').toLowerCase().replace(/\s*[\(\[][^)\]]*[\)\]]/g, '').replace(/[^a-z0-9#&]+/g, ' ').trim();

function walk(d) {
  return fs.readdirSync(d, { withFileTypes: true }).flatMap(e => {
    const p = path.join(d, e.name);
    return e.isDirectory() ? walk(p) : AUDIO.test(e.name) ? [p] : [];
  });
}

function probe(file) {
  try {
    const j = JSON.parse(execFileSync('ffprobe', ['-v', 'quiet', '-print_format', 'json', '-show_format', file]));
    const t = Object.fromEntries(Object.entries(j.format.tags || {}).map(([k, v]) => [k.toLowerCase(), v]));
    return { title: t.title, artist: t.artist, duration: +j.format.duration };
  } catch { return {}; }
}

function decode(file) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
  return new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
}

function identify(file, tags) {
  const base = path.basename(file).replace(AUDIO, '');
  const guesses = [tags.title, base, base.split(' - ').slice(1).join(' - ')].filter(Boolean).map(norm);
  let best = null;
  for (const s of catalog) {
    const t = norm(s.title);
    for (const g of guesses) {
      const score = g === t ? 3 : (g.startsWith(t + ' ') || g.endsWith(' ' + t) || g.includes(' ' + t + ' ')) ? 2 : 0;
      if (score && (!best || score > best.score || (score === best.score && t.length > best.len))) best = { s, score, len: t.length };
    }
  }
  return best?.s ?? null;
}

if (!fs.existsSync(dir)) { console.error(`No folder ${dir}. Put the songs there first.`); process.exit(1); }
const files = walk(dir).sort();
if (!files.length) { console.error(`No audio files in ${dir}`); process.exit(1); }

const entries = [], songHashes = [], used = new Set();
for (const f of files) {
  const tags = probe(f);
  let song = identify(f, tags);
  if (song && used.has(song.id)) { console.log(`skip (duplicate of ${song.title}): ${path.basename(f)}`); continue; }
  if (!song) {
    const base = path.basename(f).replace(AUDIO, '');
    const [a, ...rest] = base.split(' - ');
    song = { id: null, title: tags.title || (rest.length ? rest.join(' - ') : base), artist: tags.artist || (rest.length ? a : 'Unknown'), duration: Math.round(tags.duration || 0), lrclibId: null, lyrics: 'unknown' };
  }
  const t0 = Date.now();
  const x = decode(f);
  const h = hashes(x);
  const dur = x.length / SR;
  const warn = song.lyricsDuration && Math.abs(song.lyricsDuration - dur) > 4 ? `  ⚠ length ${dur.toFixed(0)}s vs lyrics ${song.lyricsDuration}s — lyrics may be off; use the timing buttons` : '';
  if (song.id != null) used.add(song.id);
  const fix = timing[song.title];   // lyrics version + timing map from tools/align-lyrics.mjs
  entries.push({ catalogId: song.id, title: song.title, artist: song.artist, duration: Math.round(dur), lrclibId: fix?.lrclibId ?? song.lrclibId ?? null, ...(fix ? { lyricsMap: fix.lyricsMap } : {}) });
  songHashes.push(h);
  console.log(`${String(entries.length).padStart(3)}  ${song.id == null ? '(extra) ' : ''}${song.title} — ${h.H.length} hashes, ${Date.now() - t0} ms${warn}`);
}
if (entries.length > 4095) throw new Error('too many songs');
const db = buildDB(songHashes);
// each build gets its own file name so the phone can never pair a new song list with an old database
const built = new Date().toISOString(), fpName = `fp-${built.replace(/\D/g, '').slice(0, 14)}.bin`;
for (const f of fs.readdirSync(dataDir)) if (/^fp(-\d+)?\.bin$/.test(f)) fs.unlinkSync(path.join(dataDir, f));
fs.writeFileSync(path.join(dataDir, fpName), Buffer.from(db.buffer));
fs.writeFileSync(path.join(dataDir, 'index.json'), JSON.stringify({ built, fp: fpName, songs: entries }, null, 1));
const missing = catalog.filter(s => !used.has(s.id)).map(s => s.title);
console.log(`\nIndexed ${entries.length} songs, ${(db.byteLength / 1e6).toFixed(1)} MB fingerprint database.`);
if (missing.length) console.log(`Catalog songs with no audio file (${missing.length}): ${missing.join(', ')}`);
