// tracker.js — turns a stream of noisy match results into a stable "song X at position Y".
// Key idea: a single weak match can be chance, but two weak matches that agree on the song
// AND on where in the song we are (after accounting for elapsed time) almost never are.

export const TRACK = {
  minScore: 6,        // weakest single hit we consider at all
  minRatio: 1.5,      // over the best other song
  instantScore: 16,   // one hit this strong locks immediately...
  instantRatio: 2.5,  // ...if it is this much better than the runner-up
  clusterScore: 12,   // or: agreeing hits whose scores add up to this
  minSpan: 3,         // seconds: agreeing hits must come from windows this far apart (overlapping windows aren't independent)
  originTol: 0.7,     // seconds: how closely hits must agree on the song's timeline
  memory: 24,         // seconds of hit history kept
  loseAfter: 30,      // seconds without support before we say we've lost the song
};

export class Tracker {
  constructor(durations = [], opts = {}) {
    this.o = { ...TRACK, ...opts };
    this.durations = durations;   // seconds per song id (to know when a song should be over)
    this.hits = [];               // {song, origin, score, t}
    this.reset();
  }
  reset() { this.song = -1; this.origin = 0; this.lastSupport = -1e9; this.hits = []; this.lockedAt = null; }

  // res: Matcher.match() result for audio window ending at time t (seconds, monotonic clock)
  update(res, t) {
    const o = this.o;
    this.hits = this.hits.filter(h => t - h.t <= o.memory);
    if (res && res.song >= 0 && res.score >= o.minScore && res.score >= o.minRatio * Math.max(res.second, 2)) {
      const positions = [{ position: res.position, score: res.score }, ...(res.alts || []).slice(1)];
      for (const p of positions) {
        if (p.score < o.minScore) continue;
        this.hits.push({ song: res.song, origin: p.position - t, score: p.score, t, primary: p === positions[0], strong: res.score >= o.instantScore && res.score >= o.instantRatio * Math.max(res.second, 2) });
      }
    }
    // evidence per (song, origin) cluster
    let best = null;
    for (const h of this.hits) {
      const support = this.hits.filter(k => k.song === h.song && Math.abs(k.origin - h.origin) <= o.originTol);
      const ts = support.map(k => k.t), span = Math.max(...ts) - Math.min(...ts);
      const total = support.reduce((a, k) => a + k.score, 0);
      const ok = (h.strong && h.primary) || (span >= o.minSpan && total >= o.clusterScore);
      if (!ok) continue;
      // prefer the cluster consistent with what we're already showing
      const continuity = h.song === this.song && Math.abs(h.origin - this.origin) <= o.originTol * 2 ? 1.5 : 1;
      const val = total * continuity;
      if (!best || val > best.val) best = { val, song: h.song, support, newest: Math.max(...support.map(k => k.t)) };
    }
    if (best && best.newest === t) {
      // weighted origin of supporting hits, newest favoured (follows tempo drift)
      let w = 0, s = 0; for (const k of best.support) { const wk = k.score * (1 + (k.t - t) / o.memory + 0.01); w += wk; s += wk * k.origin; }
      const origin = s / w;
      if (best.song !== this.song) { this.song = best.song; this.origin = origin; this.lockedAt = t; this.pinned = false; }
      else this.origin = Math.abs(origin - this.origin) > o.originTol * 2 ? origin : this.origin + 0.5 * (origin - this.origin);
      this.lastSupport = t; this.pinned = false;
    }
    return this.state(t);
  }

  // manual override (user picked a song / tapped a line)
  // pinned = keep showing it even without audio confirmation (songs we have no fingerprint for)
  force(song, position, t, pinned = false) {
    this.hits = []; this.song = song; this.origin = position - t; this.lastSupport = t; this.lockedAt = t; this.pinned = pinned;
    return this.state(t);
  }
  nudge(seconds) { this.origin += seconds; }

  state(t) {
    if (this.song < 0) return { status: 'listening' };
    const position = this.origin + t;
    const dur = this.durations[this.song] ?? Infinity;
    const sinceSupport = t - this.lastSupport;
    if (position > dur + 8 || (!this.pinned && sinceSupport > this.o.loseAfter * 2)) { this.song = -1; this.pinned = false; return { status: 'listening' }; }
    const status = this.pinned ? 'manual' : sinceSupport > this.o.loseAfter ? 'unsure' : 'locked';
    return { status, song: this.song, position, sinceSupport };
  }
}
