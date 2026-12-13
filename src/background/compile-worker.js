// Компіляція списків у окремому потоці, щоб не гальмувати обробку мережевих запитів.
import { compile } from '../lib/compiler.js';

self.onmessage = e => {
  const { id, sources } = e.data;
  try {
    const t0 = performance.now();
    const result = compile(sources);
    result.stats.compileMs = Math.round(performance.now() - t0);
    self.postMessage({ id, ok: true, json: JSON.stringify(result) });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.stack || err) });
  }
};
