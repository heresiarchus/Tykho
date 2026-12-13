// Підставні ресурси: замість «заблоковано» сторінка отримує нешкідливу заглушку,
// тож перевірки на кшталт script.onerror чи window.adsbygoogle.loaded не спрацьовують.
// Назви сумісні з redirect= з uBlock Origin.

const R = (file, types) => ({ file: 'resources/' + file, types });
const JS = ['script'];
const IMG = ['image', 'imageset'];
const ANY = null; // будь-який тип

export const RESOURCES = {
  'noop.js': R('noop.js', JS), 'noopjs': R('noop.js', JS), 'blank-js': R('noop.js', JS),
  'noop.txt': R('noop.txt', ANY), 'nooptext': R('noop.txt', ANY),
  'noop.css': R('noop.css', ['stylesheet']),
  'noop.json': R('noop.json', ANY),
  'noop.html': R('noop.html', ['sub_frame']), 'noopframe': R('noop.html', ['sub_frame']),
  '1x1.gif': R('1x1.gif', IMG), '1x1-transparent.gif': R('1x1.gif', IMG),
  '2x2.png': R('1x1.gif', IMG), '2x2-transparent.png': R('1x1.gif', IMG),
  '3x2.png': R('1x1.gif', IMG), '3x2-transparent.png': R('1x1.gif', IMG),
  '32x32.png': R('1x1.gif', IMG), '32x32-transparent.png': R('1x1.gif', IMG),
  'noop-0.1s.mp3': R('noop-0.1s.mp3', ['media']), 'noopmp3-0.1s': R('noop-0.1s.mp3', ['media']),
  'noop-1s.mp4': R('noop-1s.mp4', ['media']), 'noopmp4-1s': R('noop-1s.mp4', ['media']),
  'noop-vmap1.xml': R('noop-vmap1.xml', ANY), 'noop-vmap1.0.xml': R('noop-vmap1.xml', ANY), 'noopvmap-1.0': R('noop-vmap1.xml', ANY),
  'noop-vast2.xml': R('noop-vast.xml', ANY), 'noop-vast3.xml': R('noop-vast.xml', ANY), 'noop-vast4.xml': R('noop-vast.xml', ANY),
  'googlesyndication_adsbygoogle.js': R('adsbygoogle.js', JS), 'googlesyndication.com/adsbygoogle.js': R('adsbygoogle.js', JS),
  'googletagservices_gpt.js': R('gpt.js', JS), 'googletagservices.com/gpt.js': R('gpt.js', JS),
  'google-analytics_analytics.js': R('analytics.js', JS), 'google-analytics.com/analytics.js': R('analytics.js', JS),
  'google-analytics_ga.js': R('analytics.js', JS), 'google-analytics.com/ga.js': R('analytics.js', JS),
  'googletagmanager_gtm.js': R('gtm.js', JS), 'googletagmanager.com/gtm.js': R('gtm.js', JS),
  'google-ima.js': R('ima3.js', JS), 'google-ima3': R('ima3.js', JS),
  'amazon_apstag.js': R('apstag.js', JS), 'amazon-adsystem.com/aax2/amzn_ads.js': R('apstag.js', JS),
  'fuckadblock.js-3.2.0': R('fuckadblock.js', JS), 'nofab.js': R('fuckadblock.js', JS),
  'nobab.js': R('fuckadblock.js', JS), 'nobab2.js': R('fuckadblock.js', JS), 'bab-defuser.js': R('fuckadblock.js', JS),
  'prebid-ads.js': R('prebid-ads.js', JS), 'ads.js': R('prebid-ads.js', JS),
  'scorecardresearch_beacon.js': R('scorecardresearch.js', JS),
  'outbrain-widget.js': R('noop.js', JS), 'popads.js': R('noop.js', JS), 'popads-dummy.js': R('noop.js', JS),
  'doubleclick_instream_ad_status.js': R('noop.js', JS), 'ampproject_v0.js': R('noop.js', JS),
  'hd-main.js': R('noop.js', JS), 'noeval.js': R('noop.js', JS), 'noeval-silent.js': R('noop.js', JS),
  'click2load.html': R('noop.html', ['sub_frame']), 'empty': R('noop.txt', ANY),
};

// Заглушки за замовчуванням, коли фільтр просто «блокує»: так сторінка не бачить помилки завантаження.
export const STEALTH_DEFAULTS = {
  script: 'resources/noop.js',
  image: 'resources/1x1.gif',
  imageset: 'resources/1x1.gif',
  stylesheet: 'resources/noop.css',
  xmlhttprequest: 'resources/noop.txt',
  sub_frame: 'resources/noop.html', // порожня рамка замість сторінки «заблоковано»
};

export function resourceFor(name, wrType, stealth) {
  if (name) {
    const r = RESOURCES[name];
    if (r && (!r.types || r.types.includes(wrType))) return r.file;
  }
  return stealth ? (STEALTH_DEFAULTS[wrType] || null) : null;
}
