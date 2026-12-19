// Runs the matcher off the main thread so the lyrics stay smooth.
import { Matcher, resample, SR } from './fp.js';

let matcher = null;
self.onmessage = async e => {
  const m = e.data;
  if (m.type === 'init') {
    const buf = await (await fetch(m.url)).arrayBuffer();
    matcher = new Matcher(new Uint32Array(buf));
    self.postMessage({ type: 'ready', entries: matcher.H.length });
  } else if (m.type === 'match' && matcher) {
    const t0 = performance.now();
    const x = resample(m.samples, m.sampleRate);
    const res = matcher.match(x);
    // loudness of the window, for the level meter / "too quiet" hint
    let s = 0; for (let i = 0; i < x.length; i += 8) s += x[i] * x[i];
    self.postMessage({ type: 'result', id: m.id, t: m.t, res, ms: performance.now() - t0, rms: Math.sqrt(s / (x.length / 8)), sec: x.length / SR });
  }
};
