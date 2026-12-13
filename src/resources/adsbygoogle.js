// Тихо: заглушка Google AdSense. Сторінка бачить «завантажений» adsbygoogle без реклами.
(function () {
  'use strict';
  var w = window, d = document, counter = 0;
  function fill() {
    var slots = d.querySelectorAll('ins.adsbygoogle');
    for (var i = 0; i < slots.length; i++) {
      var ins = slots[i];
      if (ins.getAttribute('data-adsbygoogle-status')) continue;
      ins.setAttribute('data-adsbygoogle-status', 'done');
      ins.setAttribute('data-ad-status', 'unfilled');
      var fr = d.createElement('iframe');
      fr.id = 'aswift_' + (counter++);
      fr.setAttribute('frameborder', '0');
      fr.style.cssText = 'height:1px!important;width:1px!important;max-height:1px!important;max-width:1px!important;border:0!important;';
      ins.appendChild(fr);
    }
  }
  var api = { loaded: true, push: function () { fill(); return 1; } };
  var prev = w.adsbygoogle;
  w.adsbygoogle = api;
  if (prev && prev.length) fill();
  if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', fill, { once: true });
  else fill();
})();
