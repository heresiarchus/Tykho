// Тихо: заглушка Google Tag Manager / gtag. Виконує eventCallback та event_callback.
(function () {
  'use strict';
  var w = window;
  function handle(it) {
    if (!it) return;
    if (typeof it.eventCallback === 'function') setTimeout(it.eventCallback, 1);
    if (it.length >= 3 && it[0] === 'event' && it[2] && typeof it[2].event_callback === 'function') setTimeout(it[2].event_callback, 1);
  }
  var dl = Array.isArray(w.dataLayer) ? w.dataLayer : (w.dataLayer = []);
  for (var i = 0; i < dl.length; i++) handle(dl[i]);
  var push = dl.push;
  dl.push = function () { for (var i = 0; i < arguments.length; i++) handle(arguments[i]); return push.apply(this, arguments); };
  w.google_tag_manager = w.google_tag_manager || {};
  if (typeof w.gtag !== 'function') w.gtag = function () { dl.push(arguments); };
})();
