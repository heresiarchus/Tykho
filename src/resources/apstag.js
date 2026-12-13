// Тихо: заглушка Amazon apstag.
(function () {
  'use strict';
  var noop = function () {};
  var q = window.apstag && window.apstag._Q || [];
  window.apstag = {
    _Q: [], init: noop, setDisplayBids: noop, renderImp: noop, punt: noop, dpa: noop, rpa: noop, upa: noop,
    targetingKeys: function () { return []; },
    fetchBids: function (cfg, cb) { if (typeof cb === 'function') setTimeout(function () { cb([]); }, 1); },
  };
  q.forEach(function (c) { if (c && c[0] === 'f' && typeof c[1][1] === 'function') window.apstag.fetchBids(c[1][0], c[1][1]); });
})();
