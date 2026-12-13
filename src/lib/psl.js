// Public Suffix List: визначає «реєстровний домен» (eTLD+1).
// Потрібен для правильного $third-party, сутностей (google.*) і CNAME.

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export class PSL {
  constructor(text = '') {
    this.exact = new Set();
    this.wild = new Set();
    this.exc = new Set();
    this.cache = new Map();
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      if (!line || line.startsWith('//')) continue;
      if (line.startsWith('!')) this.exc.add(line.slice(1));
      else if (line.startsWith('*.')) this.wild.add(line.slice(2));
      else this.exact.add(line);
    }
  }

  // Повертає публічний суфікс (наприклад, "com.ua").
  publicSuffix(host) {
    if (!host || IPV4.test(host) || host.includes(':')) return '';
    const labels = host.split('.');
    for (let i = 0; i < labels.length; i++) {
      const cand = i === 0 ? host : labels.slice(i).join('.');
      if (this.exc.has(cand)) return labels.slice(i + 1).join('.');
      if (this.exact.has(cand)) return cand;
      if (i + 1 < labels.length && this.wild.has(labels.slice(i + 1).join('.'))) return cand;
    }
    return labels[labels.length - 1];
  }

  // eTLD+1; для IP або «голого» суфікса — сам хост.
  domain(host) {
    if (!host) return '';
    let d = this.cache.get(host);
    if (d !== undefined) return d;
    const suffix = this.publicSuffix(host);
    if (!suffix || suffix === host) d = host;
    else {
      const rest = host.slice(0, host.length - suffix.length - 1);
      const dot = rest.lastIndexOf('.');
      d = (dot === -1 ? rest : rest.slice(dot + 1)) + '.' + suffix;
    }
    if (this.cache.size > 4096) this.cache.clear();
    this.cache.set(host, d);
    return d;
  }

  // Сутності для фільтрів виду "google.*": для www.google.com.ua → ["www.google.*", "google.*"].
  entities(host) {
    const suffix = this.publicSuffix(host);
    if (!suffix || suffix === host) return [];
    const rest = host.slice(0, host.length - suffix.length - 1);
    const out = [];
    let s = rest;
    for (;;) {
      out.push(s + '.*');
      const dot = s.indexOf('.');
      if (dot === -1) break;
      s = s.slice(dot + 1);
    }
    return out;
  }
}

// Усі суфікси хоста: a.b.c → [a.b.c, b.c, c]
export function hostSuffixes(host) {
  const out = [host];
  let i = host.indexOf('.');
  while (i !== -1) {
    out.push(host.slice(i + 1));
    i = host.indexOf('.', i + 1);
  }
  return out;
}
