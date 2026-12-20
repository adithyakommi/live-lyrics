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
  // other artists' songs fans reported from the Dec 2026 India shows (lyrics ids checked by hand)
  { title: 'Cheerleader', artist: 'OMI', album: 'Me 4 U', year: '2014', duration: 175, lrclibId: 3510745, other: true },
  { title: 'Die Young', artist: 'Kesha', album: 'Warrior', year: '2012', duration: 212, lrclibId: 5113489, other: true },
  { title: 'Runaway', artist: 'Kanye West', album: 'My Beautiful Dark Twisted Fantasy', year: '2010', duration: 548, lrclibId: 3619570, other: true },
  { title: 'The Climb', artist: 'Miley Cyrus', album: 'Hannah Montana: The Movie', year: '2009', duration: 235, lrclibId: 3002407, other: true },
];
// reported played on this tour (Reddit, Dec 2026): shown first in the app and the songs to get audio for first
const PRIMARY = ['Roses', "Don't Let Me Down", 'Paris', 'Closer', 'Something Just Like This', 'All We Know', 'Takeaway',
  'Cheerleader', 'Die Young', 'ALL THE TIME', 'Sick Boy', '#SELFIE', 'Runaway', 'The Climb', 'iPad', 'Addicted',
  // newest EP (Love Is Kind, 2026), which fans said was played
  'Echo', 'Already Know', 'Five Past Three', 'Love Is Kind', 'Wild'];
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
  if (song.lrclibId) { const g = await lr(`https://lrclib.net/api/get/${song.lrclibId}`); if (g?.syncedLyrics) return g; }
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
// the app only carries the setlist songs
for (const song of [...raw, ...extra].filter(x => PRIMARY.includes(clean(x.title)))) {
  const hit = await find(song);
  out.push({
    id: out.length,
    title: clean(song.title), fullTitle: song.title, artist: song.artist, album: song.album, year: song.year,
    duration: song.duration,
    lrclibId: hit?.id ?? null,
    lyricsDuration: hit?.duration ?? null,
    lyrics: hit?.syncedLyrics ? 'synced' : hit?.instrumental ? 'instrumental' : 'none',
    primary: PRIMARY.includes(clean(song.title)),
    other: !!song.other,
  });
  process.stdout.write(`${out.at(-1).lyrics.padEnd(12)} ${song.title}\n`);
}
const dest = path.join(path.dirname(fileURLToPath(import.meta.url)), '../app/data/catalog.json');
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, JSON.stringify(out, null, 1));
const missingPrimary = PRIMARY.filter(t => !out.some(s => s.primary && s.title === t));
if (missingPrimary.length) console.log('PRIMARY not found in catalog:', missingPrimary.join(', '));
console.log(`priority songs: ${out.filter(s => s.primary).length}`);
const c = k => out.filter(s => s.lyrics === k).length;
console.log(`\n${out.length} songs: ${c('synced')} synced, ${c('instrumental')} instrumental, ${c('none')} missing`);
