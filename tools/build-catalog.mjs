// Builds app/data/catalog.json: every original Chainsmokers song + which LRCLIB entry has
// time-synced lyrics for it. Lyrics text itself is NOT stored here — the phone downloads
// it once (on WiFi) and keeps it offline.
// usage: node tools/build-catalog.mjs <catalog_raw.json>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const raw = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const extra = [
  { title: 'The Fate of Ophelia (The Chainsmokers Remix)', artist: 'Taylor Swift', album: 'The Fate of Ophelia (The Chainsmokers Remix)', year: '2026', duration: 226, lyricsTitle: 'The Fate of Ophelia', lyricsArtist: 'Taylor Swift' },
];
const UA = { 'User-Agent': 'concert-lyrics/0.1 (personal app)' };
const clean = t => t.replace(/\s*[\(\[][^)\]]*(feat|with|demo)[^)\]]*[\)\]]/gi, '').trim();
const mainArtist = a => (/chainsmokers/i.test(a) ? 'The Chainsmokers' : a.split(/,|&/)[0].trim());

async function lr(url) {
  for (let i = 0; i < 3; i++) {
    try { const r = await fetch(url, { headers: UA }); if (r.status === 404) return null; if (r.ok) return r.json(); } catch {}
    await new Promise(r => setTimeout(r, 800));
  }
  return null;
}

async function find(song) {
  const title = song.lyricsTitle || clean(song.title);
  const artists = song.lyricsArtist ? [song.lyricsArtist] : ['The Chainsmokers', mainArtist(song.artist), song.artist];
  for (const a of [...new Set(artists)]) {
    const g = await lr(`https://lrclib.net/api/get?artist_name=${encodeURIComponent(a)}&track_name=${encodeURIComponent(title)}&duration=${song.duration}`);
    if (g?.syncedLyrics) return g;
  }
  const s = await lr(`https://lrclib.net/api/search?track_name=${encodeURIComponent(title)}&artist_name=${encodeURIComponent(song.lyricsArtist || 'Chainsmokers')}`);
  const good = (s || []).filter(x => x.syncedLyrics && !x.instrumental)
    .sort((p, q) => Math.abs(p.duration - song.duration) - Math.abs(q.duration - song.duration));
  if (good[0] && Math.abs(good[0].duration - song.duration) <= 6) return good[0];
  const any = (s || []).find(x => x.instrumental);
  return any ? { instrumental: true } : null;
}

const out = [];
for (const song of [...raw, ...extra]) {
  const hit = await find(song);
  out.push({
    id: out.length,
    title: clean(song.title), fullTitle: song.title, artist: song.artist, album: song.album, year: song.year,
    duration: song.duration,
    lrclibId: hit?.id ?? null,
    lyricsDuration: hit?.duration ?? null,
    lyrics: hit?.syncedLyrics ? 'synced' : hit?.instrumental ? 'instrumental' : 'none',
  });
  process.stdout.write(`${out.at(-1).lyrics.padEnd(12)} ${song.title}\n`);
}
const dest = path.join(path.dirname(fileURLToPath(import.meta.url)), '../app/data/catalog.json');
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, JSON.stringify(out, null, 1));
const c = k => out.filter(s => s.lyrics === k).length;
console.log(`\n${out.length} songs: ${c('synced')} synced, ${c('instrumental')} instrumental, ${c('none')} missing`);
