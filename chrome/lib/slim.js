// Тихо для Chrome: мережеві запити блокує сам Chrome за правилами declarativeNetRequest,
// а фоновій частині з мережевих фільтрів потрібні лише:
//   docAllow, cosmeticAllow — @@...$document / $elemhide / $generichide (вимкнути приховування на сайті);
//   фільтри $popup — закрити спливаюче вікно з рекламою.
// Тут з повного результату compile() лишається тільки це (у десятки разів менше даних).
import { R, T } from '../../src/lib/compiler.js';

const EMPTY = { host: {}, token: {}, doc: {}, any: [] };

export function slimNetwork(network) {
  const filters = [];
  const remap = new Map();
  const keep = i => {
    let j = remap.get(i);
    if (j === undefined) { j = filters.length; filters.push(network.filters[i]); remap.set(i, j); }
    return j;
  };
  const copy = (bucket, accept) => {
    const out = { host: {}, token: {}, doc: {}, any: [] };
    for (const part of ['host', 'token', 'doc']) {
      for (const [k, list] of Object.entries(bucket[part])) {
        const l = list.filter(accept).map(keep);
        if (l.length) out[part][k] = l;
      }
    }
    out.any = bucket.any.filter(accept).map(keep);
    return out;
  };
  const all = () => true;
  const popup = i => (network.filters[i][R.types] & T.popup) !== 0;
  return {
    filters,
    docAllow: copy(network.docAllow, all),
    cosmeticAllow: copy(network.cosmeticAllow, all),
    block: copy(network.block, popup),
    important: copy(network.important, popup),
    allow: copy(network.allow, popup),
    redirect: EMPTY, csp: EMPTY, cspAllow: EMPTY, removeparam: EMPTY, removeparamAllow: EMPTY,
  };
}
