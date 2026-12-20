import { Tracker } from './tracker.js';

const $ = id => document.getElementById(id);
const WIN = 8, MIN_WIN = 4, STEP = 2;          // seconds: match window, first-match window, re-match interval
const LEAD = 0.25;                               // show a line slightly before it's sung
const LS = 'll1:';                               // localStorage prefix

// ---------------------------------------------------------------- data
const app = { songs: [], byDb: new Map(), dbCount: 0, lyrics: new Map(), tracker: null, worker: null, workerReady: false, audio: null, shown: null, lastSong: null };

async function loadData() {
  const [catalog, index] = await Promise.all([
    fetch('data/catalog.json').then(r => r.json()),
    fetch('data/index.json').then(r => (r.ok ? r.json() : { songs: [] })).catch(() => ({ songs: [] })),
  ]);
  const songs = catalog.map(c => ({ uid: 10000 + c.id, dbId: null, title: c.title, artist: c.artist, album: c.album, year: c.year, duration: c.duration, lrclibId: c.lrclibId, hasLyrics: c.lyrics === 'synced', instrumental: c.lyrics === 'instrumental', chainsmokers: !c.other, primary: !!c.primary }));
  index.songs.forEach((s, dbId) => {
    let song = s.catalogId != null ? songs[s.catalogId] : null;
    if (!song) { song = { uid: 20000 + dbId, title: s.title, artist: s.artist, duration: s.duration, lrclibId: s.lrclibId, hasLyrics: true, chainsmokers: false }; songs.push(song); }
    song.dbId = dbId; song.uid = dbId; song.audioDuration = s.duration;
    // lyrics version + timing map measured against this exact recording (tools/align-lyrics.mjs)
    if (s.lrclibId) song.lrclibId = s.lrclibId;
    if (s.lyricsMap?.length) song.lyricsMap = s.lyricsMap;
    app.byDb.set(dbId, song);
  });
  app.songs = songs; app.dbCount = index.songs.length; app.built = index.built; app.fp = index.fp;
  app.byUid = new Map(songs.map(s => [s.uid, s]));
  for (const s of songs) { const l = loadLyrics(s); if (l) app.lyrics.set(s.uid, l); }
  // forget lyrics of songs no longer in the app
  const keep = new Set(songs.map(lyricsKey));
  for (const k of Object.keys(localStorage)) if (k.startsWith(LS + 'ly:') && !keep.has(k)) localStorage.removeItem(k);
  app.tracker = new Tracker(songs.reduce((d, s) => { d[s.uid] = s.audioDuration ?? s.duration; return d; }, []));
}

// ---------------------------------------------------------------- lyrics
const lyricsKey = s => LS + 'ly:' + (s.lrclibId ? 'id' + s.lrclibId : (s.artist + '|' + s.title).toLowerCase());
function loadLyrics(s) { try { return JSON.parse(localStorage.getItem(lyricsKey(s))); } catch { return null; } }

function parseLRC(text) {
  const out = [];
  for (const raw of text.split('\n')) {
    const tags = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (!tags.length) continue;
    const words = raw.replace(/\[[^\]]*\]/g, '').trim();
    for (const m of tags) out.push({ t: +m[1] * 60 + +m[2], text: words });
  }
  out.sort((a, b) => a.t - b.t);
  // turn empty lines / long silences into visible "♪" gaps
  const lines = [];
  if (!out.length || out[0].t > 5) lines.push({ t: 0, gap: true });
  out.forEach((l, i) => {
    const next = out[i + 1];
    lines.push(l.text ? { t: l.t, text: l.text } : { t: l.t, gap: true });
    if (l.text && next && next.t - l.t > 14) lines.push({ t: l.t + 7, gap: true });
  });
  return lines.filter((l, i, a) => !(l.gap && a[i - 1]?.gap));
}

async function fetchLyrics(s) {
  const url = s.lrclibId
    ? `https://lrclib.net/api/get/${s.lrclibId}`
    : `https://lrclib.net/api/get?artist_name=${encodeURIComponent(s.artist)}&track_name=${encodeURIComponent(s.title)}&duration=${s.audioDuration || s.duration}`;
  let r;
  for (let attempt = 0; ; attempt++) {
    r = await fetch(url);
    if (r.status !== 429 || attempt >= 6) break;   // rate-limited: back off and retry
    const wait = +(r.headers.get('retry-after') || 0) * 1000 || 1500 * 2 ** attempt;
    await new Promise(res => setTimeout(res, Math.min(wait, 20000)));
  }
  if (r.status === 404) return { lines: [], none: true };
  if (!r.ok) throw new Error('lyrics ' + r.status);
  const j = await r.json();
  return j.syncedLyrics ? { lines: parseLRC(j.syncedLyrics), duration: j.duration } : { lines: [], none: true, instrumental: !!j.instrumental };
}

async function downloadAll() {
  if (app.downloading) return;
  const todo = app.songs.filter(s => !app.lyrics.has(s.uid) && (s.hasLyrics || s.lrclibId));
  if (!todo.length) return;
  if (!navigator.onLine) { toast('Connect to WiFi to download lyrics'); return; }
  app.downloading = true;
  const prog = $('dlProg'), bar = prog.firstElementChild; prog.classList.remove('hidden'); $('dlBtn').classList.add('hidden');
  let done = 0, failed = 0;
  const run = async () => {
    while (todo.length) {
      const s = todo.shift();
      if (app.lyrics.has(s.uid)) { done++; continue; }
      try { const l = await fetchLyrics(s); localStorage.setItem(lyricsKey(s), JSON.stringify(l)); app.lyrics.set(s.uid, l); }
      catch { failed++; }
      done++; bar.style.width = `${(100 * done) / (done + todo.length)}%`;
      if (done % 8 === 0) refreshChecklist();
    }
  };
  await Promise.all([run(), run()]);
  app.downloading = false;
  prog.classList.add('hidden');
  toast(failed ? `Saved lyrics; ${failed} failed. Tap Download to retry.` : 'All lyrics saved on this phone ✓');
  refreshChecklist();
}

// ---------------------------------------------------------------- checklist
function setCheck(id, ok, text) { const el = $(id); el.classList.toggle('ok', ok === true); el.classList.toggle('warn', ok === 'warn'); el.querySelector('span').textContent = text; }

async function refreshChecklist() {
  const pr = app.songs.filter(s => s.primary), prDb = pr.filter(s => s.dbId != null).length, rest = app.dbCount - prDb;
  if (!app.dbCount) setCheck('ckSongs', 'warn', `No song audio added yet: pick songs by hand (${pr.length} tour songs listed first)`);
  else setCheck('ckSongs', prDb === pr.length ? true : 'warn', `${prDb} of ${pr.length} songs played on this tour${rest ? ` + ${rest} more` : ''}`);
  const want = app.songs.filter(s => s.hasLyrics || s.lrclibId);
  const have = want.filter(s => app.lyrics.get(s.uid)?.lines?.length).length;
  const missing = want.filter(s => !app.lyrics.has(s.uid)).length;
  setCheck('ckLyrics', missing === 0 ? true : 'warn', missing === 0 ? `${have} songs ready offline` : `${have} of ${want.length} saved, so download them while you have WiFi`);
  $('dlBtn').classList.toggle('hidden', missing === 0 || !!app.downloading);
  if (app.downloading) $('ckLyrics').querySelector('span').textContent = `Downloading… ${have} of ${want.length}`;
  let offline = false;
  try { offline = !!(navigator.serviceWorker?.controller && (!app.dbCount || await caches.match('data/' + app.fp)) && await caches.match('app.js')); } catch {}
  setCheck('ckOffline', offline ? true : 'warn', offline ? 'App saved on this phone' : 'Open once on WiFi, then reopen the app');
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  setCheck('ckHome', standalone ? true : 'warn', standalone ? 'Opened from home screen' : 'Safari → Share → Add to Home Screen');
  $('buildInfo').textContent = app.built ? `Song database built ${new Date(app.built).toLocaleDateString()}` : '';
}

// ---------------------------------------------------------------- audio + matching
function startWorker() {
  if (app.worker || !app.dbCount || !app.fp) return;
  app.worker = new Worker('worker.js', { type: 'module' });
  app.worker.onmessage = e => {
    const m = e.data;
    if (m.type === 'ready') app.workerReady = true;
    if (m.type === 'result') onResult(m);
  };
  app.worker.postMessage({ type: 'init', url: new URL('data/' + app.fp, location.href).href });
}

async function startAudio(fileBuffer) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  await ctx.audioWorklet.addModule('capture-worklet.js');
  const node = new AudioWorkletNode(ctx, 'capture');
  const sink = ctx.createGain(); sink.gain.value = 0; node.connect(sink).connect(ctx.destination);
  let stream = null, source;
  if (fileBuffer) {
    const buf = await ctx.decodeAudioData(fileBuffer);
    source = ctx.createBufferSource(); source.buffer = buf;
    source.connect(ctx.destination); source.connect(node);
    const from = buf.duration > 90 ? Math.round(20 + Math.random() * (buf.duration * 0.5)) : 0;
    source.start(0, from);
    toast(`Playing your file from ${fmt(from)}`);
  } else {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
    source = ctx.createMediaStreamSource(stream); source.connect(node);
  }
  await ctx.resume();
  const sr = ctx.sampleRate, ring = new Float32Array(Math.ceil(sr * (WIN + 1)));
  const a = app.audio = { ctx, stream, node, source, sr, ring, w: 0, total: 0, lastT: 0, level: 0, busy: false, id: 0 };
  node.port.onmessage = e => {
    const c = e.data; let s = 0;
    for (let i = 0; i < c.length; i++) { a.ring[(a.w + i) % a.ring.length] = c[i]; s += c[i] * c[i]; }
    a.w = (a.w + c.length) % a.ring.length; a.total += c.length; a.lastT = performance.now() / 1000;
    a.level = 0.7 * a.level + 0.3 * Math.sqrt(s / c.length);
  };
  a.timer = setInterval(() => requestMatch(a), STEP * 1000);
}

function requestMatch(a) {
  if (!app.workerReady || a.busy || a.total < a.sr * MIN_WIN) return;
  const n = Math.min(a.total, Math.round(a.sr * WIN), a.ring.length);
  const x = new Float32Array(n), start = (a.w - n + a.ring.length) % a.ring.length;
  for (let i = 0; i < n; i++) x[i] = a.ring[(start + i) % a.ring.length];
  a.busy = true;
  app.worker.postMessage({ type: 'match', id: ++a.id, t: a.lastT, samples: x, sampleRate: a.sr }, [x.buffer]);
}

function onResult(m) {
  if (app.audio) app.audio.busy = false;
  if (!app.audio) return;
  app.tracker.update(m.res, m.t);
  if (new URLSearchParams(location.search).has('debug')) console.log('match', m.res.song, m.res.score, m.res.second, m.ms.toFixed(0) + 'ms');
}

function stopAudio() {
  const a = app.audio; if (!a) return;
  clearInterval(a.timer);
  a.stream?.getTracks().forEach(t => t.stop());
  try { a.source.stop?.(); } catch {}
  a.ctx.close(); app.audio = null;
}

// ---------------------------------------------------------------- live screen
let wakeLock = null;
async function keepAwake() { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {} }

async function goLive(fileBuffer) {
  if (!app.dbCount && !fileBuffer) { show('live'); openSheet(); toast('No song audio added yet, so pick the song'); return; }
  $('startBtn').disabled = true;
  try {
    startWorker();
    await startAudio(fileBuffer);
    show('live'); keepAwake();
  } catch (err) {
    console.error(err);
    toast(err.name === 'NotAllowedError' ? 'Microphone blocked: allow it in Settings → Safari → Microphone' : 'Could not start the microphone');
  } finally { $('startBtn').disabled = false; }
}

function show(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === id));
  if (id === 'live') loop();
}

async function fetchNow(song) {
  if (app.lyrics.has(song.uid) || !navigator.onLine || !(song.hasLyrics || song.lrclibId) || song._fetching) return;
  song._fetching = true;
  try { const l = await fetchLyrics(song); localStorage.setItem(lyricsKey(song), JSON.stringify(l)); app.lyrics.set(song.uid, l); if (app.shown === song) renderSong(song); } catch {}
  song._fetching = false;
}

function renderSong(song) {
  app.shown = song;
  fetchNow(song);
  const lyr = app.lyrics.get(song.uid);
  $('nowTitle').textContent = song.title;
  $('nowArtist').textContent = song.artist;
  const ol = $('lyrics'); ol.innerHTML = ''; ol.style.transform = 'translateY(0)'; $('lyricsWrap').scrollTop = 0;
  const lines = lyr?.lines?.length ? lyr.lines : [{ t: 0, text: lyr?.instrumental || song.instrumental ? '♪ Instrumental' : app.lyrics.has(song.uid) ? 'No lyrics found for this one' : 'Lyrics not downloaded yet' }];
  app.lines = lines; app.cur = -1;
  lines.forEach((l, i) => {
    const li = document.createElement('li');
    li.textContent = l.gap ? '♪  ♪  ♪' : l.text; if (l.gap) li.className = 'gap';
    li.onclick = () => {
      const t = performance.now() / 1000; app.tracker.force(song.uid, toAudio(song, l.t + 0.1 - offsetOf(song)), t, song.dbId == null);
      if (app.mode === 'scroll') { setMode('sync'); toast('Synced to this line, following again'); } else toast('Synced to this line');
    };
    ol.appendChild(li);
  });
  updateOffsetLabel();
}

// ---- Sync (lyrics follow the song) vs Scroll (read freely, current line still highlighted)
app.mode = localStorage.getItem(LS + 'mode') === 'scroll' ? 'scroll' : 'sync';
function scrollToCurrent(smooth) {
  const w = $('lyricsWrap'), el = $('lyrics').children[Math.max(0, app.cur)];
  if (el) w.scrollTo({ top: Math.max(0, el.offsetTop - w.clientHeight * 0.35), behavior: smooth ? 'smooth' : 'auto' });
}
function setMode(m) {
  app.mode = m; localStorage.setItem(LS + 'mode', m);
  document.body.classList.toggle('scrollmode', m === 'scroll');
  $('modeSync').setAttribute('aria-pressed', m === 'sync'); $('modeScroll').setAttribute('aria-pressed', m === 'scroll');
  $('tip').textContent = m === 'scroll' ? 'Scroll freely. Tap a line to sync from there.' : 'Tap any line to jump the lyrics there';
  $('nowBtn').classList.add('hidden');
  if (m === 'scroll') scrollToCurrent(false);
  else { $('lyricsWrap').scrollTop = 0; app.cur = -2; }   // forces re-centring on the next frame
}

// recording time <-> lyrics time. lyricsMap = [[audioTime, shift], ...]: from audioTime on, lyrics run shift s behind
function toLyric(s, p) { const m = s.lyricsMap; if (!m) return p; let off = m[0][1]; for (const [at, o] of m) if (p >= at) off = o; return p - off; }
function toAudio(s, t) {
  const m = s.lyricsMap; if (!m) return t;
  for (let k = m.length - 1; k >= 0; k--) { const a = t + m[k][1]; if (a >= m[k][0] && (k === m.length - 1 || a < m[k + 1][0])) return a; }
  return t + m[0][1];
}
const offsetOf = s => +(localStorage.getItem(LS + 'off:' + s.uid) || 0);
function nudge(d) {
  const s = app.shown; if (!s) return;
  const v = Math.round((offsetOf(s) + d) * 10) / 10; localStorage.setItem(LS + 'off:' + s.uid, v); updateOffsetLabel();
}
function updateOffsetLabel() { const v = app.shown ? offsetOf(app.shown) : 0; $('offsetLbl').textContent = v ? `${v > 0 ? '+' : ''}${v.toFixed(1)}s` : 'timing'; }

function setStatus(kind, text) { const el = $('status'); el.className = 'status ' + kind; $('statusText').textContent = text; document.body.classList.toggle('locked', kind === 'locked'); document.body.classList.toggle('unsure', kind === 'unsure'); }

let raf = 0;
function loop() {
  cancelAnimationFrame(raf);
  const tick = () => {
    if (!$('live').classList.contains('active')) return;
    const now = performance.now() / 1000;
    const st = app.tracker.state(now);
    const song = st.song != null && st.song >= 0 ? app.byUid.get(st.song) : null;
    // status + meter
    if (!song) setStatus('listening', app.audio ? 'Listening' : 'Paused');
    else if (st.status === 'manual') setStatus('manual', 'Synced by hand');
    else if (st.status === 'unsure') setStatus('unsure', 'Not sure; keeping this song');
    else setStatus('locked', 'Following the song');
    const lvl = app.audio ? Math.min(1, app.audio.level * 12) : 0;
    $('meter').querySelectorAll('b').forEach((b, i) => { const on = lvl > (i + 0.5) / 5; b.classList.toggle('on', on); b.style.height = on ? `${6 + i * 2.5}px` : '3px'; });

    $('waiting').classList.toggle('hidden', !!song);
    $('lyricsWrap').classList.toggle('hidden', !song);
    if (!song) {
      $('nowTitle').textContent = 'Listening…'; $('nowArtist').innerHTML = '&nbsp;';
      $('waitText').textContent = app.lastSong ? 'Waiting for the next song…' : 'Listening for a song…';
      $('waitHint').textContent = app.lastSong ? `Last: ${app.lastSong.title}` : app.audio && app.audio.level < 0.003 ? 'Very quiet: is the mic covered?' : 'Point the bottom of your phone toward the stage.';
      app.shown = null;
    } else {
      if (app.shown !== song || (app.lyrics.get(song.uid) && app.lines?.length === 1 && app.lyrics.get(song.uid).lines.length > 1)) renderSong(song);
      app.lastSong = song;
      drawLyrics(toLyric(song, st.position) + offsetOf(song) + LEAD);
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
}

function drawLyrics(pos) {
  const lines = app.lines; let lo = 0, hi = lines.length - 1, idx = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (lines[m].t <= pos) { idx = m; lo = m + 1; } else hi = m - 1; }
  const items = $('lyrics').children;
  if (idx !== app.cur) {
    app.cur = idx;
    for (let i = 0; i < items.length; i++) {
      items[i].classList.toggle('cur', i === idx);
      items[i].classList.toggle('near', i !== idx && i >= idx - 1 && i <= idx + 2);
    }
    const target = items[Math.max(0, idx)];
    if (target && app.mode !== 'scroll') {
      const wrapH = $('lyricsWrap').clientHeight;
      const y = target.offsetTop + target.offsetHeight / 2 - wrapH * 0.4;
      $('lyrics').style.transform = `translateY(${-Math.max(0, y)}px)`;
    }
  }
  const cur = items[idx];
  if (app.mode === 'scroll') {
    // offer a way back when the line being sung is scrolled out of view
    const w = $('lyricsWrap'), el = items[Math.max(0, idx)];
    const off = el && (el.offsetTop + el.offsetHeight < w.scrollTop || el.offsetTop > w.scrollTop + w.clientHeight);
    $('nowBtn').classList.toggle('hidden', !off);
  }
  if (cur && !lines[idx].gap) {
    const next = lines[idx + 1]?.t ?? lines[idx].t + 4;
    const span = Math.min(Math.max(next - lines[idx].t, 0.5) * 0.85, 6);
    cur.style.setProperty('--p', Math.min(1, (pos - lines[idx].t) / span).toFixed(3));
  }
}

// ---------------------------------------------------------------- song sheet
function openSheet() { renderList(''); $('sheet').classList.add('open'); $('sheet').setAttribute('aria-hidden', 'false'); }
function closeSheet() { $('sheet').classList.remove('open'); $('sheet').setAttribute('aria-hidden', 'true'); $('search').blur(); }
function renderList(q) {
  const ul = $('songList'); ul.innerHTML = '';
  const n = q.trim().toLowerCase();
  const list = app.songs.filter(s => !n || s.title.toLowerCase().includes(n) || s.artist.toLowerCase().includes(n));
  const groups = [['Played on this tour', list.filter(s => s.primary)], ['More Chainsmokers', list.filter(s => s.chainsmokers && !s.primary)], ['Other songs', list.filter(s => !s.chainsmokers && !s.primary)]];
  for (const [name, items] of groups) {
    if (!items.length) continue;
    const h = document.createElement('li'); h.className = 'sec'; h.textContent = `${name} · ${items.length}`; ul.appendChild(h);
    items.sort((a, b) => a.title.localeCompare(b.title)).forEach(s => {
      const li = document.createElement('li');
      const has = app.lyrics.get(s.uid)?.lines?.length;
      li.innerHTML = `<div class="s-main"><div class="s-title"></div><div class="s-sub"></div></div><div class="tags"><span class="tag ${s.dbId != null ? 'on' : ''}">${s.dbId != null ? 'AUTO' : 'MANUAL'}</span><span class="tag ${has ? 'on' : ''}">${has ? 'LYRICS' : s.instrumental ? 'INSTR' : 'NO LYRICS'}</span></div>`;
      li.querySelector('.s-title').textContent = s.title;
      li.querySelector('.s-sub').textContent = [s.artist, s.year].filter(Boolean).join(' · ');
      li.onclick = () => {
        closeSheet(); show('live');
        app.tracker.force(s.uid, 0, performance.now() / 1000, s.dbId == null || !app.audio);
        renderSong(s);
        toast(s.dbId != null && app.audio ? 'Will sync automatically when it hears the song' : 'Tap the line being sung to sync');
      };
      ul.appendChild(li);
    });
  }
}

// ---------------------------------------------------------------- misc
let toastT;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2600); }
const fmt = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

async function init() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then(refreshChecklist).catch(() => {});
  await loadData();
  refreshChecklist();
  startWorker();
  $('startBtn').onclick = () => goLive();
  $('dlBtn').onclick = downloadAll;
  $('browseBtn').onclick = openSheet;
  $('pickBtn').onclick = openSheet;
  $('sheetClose').onclick = closeSheet;
  $('sheet').onclick = e => { if (e.target.id === 'sheet') closeSheet(); };
  $('search').oninput = e => renderList(e.target.value);
  $('stopBtn').onclick = () => { stopAudio(); app.tracker.reset(); app.lastSong = null; show('home'); wakeLock?.release?.(); refreshChecklist(); };
  $('earlier').onclick = () => nudge(-0.5);
  $('later').onclick = () => nudge(0.5);
  $('modeSync').onclick = () => setMode('sync');
  $('modeScroll').onclick = () => setMode('scroll');
  $('nowBtn').onclick = () => scrollToCurrent(true);
  // swiping the lyrics while they follow the song switches to Scroll, like Apple Music
  let y0 = null;
  $('lyricsWrap').addEventListener('touchstart', e => { y0 = e.touches[0].clientY; }, { passive: true });
  $('lyricsWrap').addEventListener('touchmove', e => {
    if (app.mode === 'sync' && y0 != null && Math.abs(e.touches[0].clientY - y0) > 14) { y0 = null; setMode('scroll'); toast('Scroll mode: tap a line to sync again'); }
  }, { passive: true });
  $('lyricsWrap').addEventListener('wheel', () => { if (app.mode === 'sync') setMode('scroll'); }, { passive: true });
  setMode(app.mode);
  $('testBtn').onclick = () => $('testFile').click();
  $('testFile').onchange = async e => { const f = e.target.files[0]; if (f) goLive(await f.arrayBuffer()); e.target.value = ''; };
  document.addEventListener('visibilitychange', () => { if (!document.hidden && app.audio) { app.audio.ctx.resume(); keepAwake(); } });
  window.addEventListener('online', refreshChecklist);
  // first visit with internet: grab lyrics straight away
  if (navigator.onLine && app.songs.some(s => (s.hasLyrics || s.lrclibId) && !app.lyrics.has(s.uid))) downloadAll();
}
init();
