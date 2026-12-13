// Тихо: заглушка Google Analytics (analytics.js / ga.js). Колбеки hitCallback викликаються,
// тож посилання й форми, що чекають на аналітику перед переходом, працюють.
(function () {
  'use strict';
  var w = window;
  var noop = function () {};
  function callbacks(args) {
    for (var i = 0; i < args.length; i++) {
      var a = args[i];
      if (a && typeof a === 'object') {
        var cb = a.hitCallback || a.event_callback || a.eventCallback;
        if (typeof cb === 'function') setTimeout(cb, 1);
      }
    }
  }
  var tracker = { get: noop, set: noop, send: function () { callbacks(arguments); } };
  var name = w.GoogleAnalyticsObject || 'ga';
  var old = w[name];
  var queue = old && old.q ? old.q.slice() : [];
  var ga = function () {
    var a = arguments;
    if (typeof a[0] === 'function') { try { a[0](tracker); } catch (e) {} return; }
    callbacks(a);
  };
  ga.create = function () { return tracker; };
  ga.getByName = function () { return tracker; };
  ga.getAll = function () { return [tracker]; };
  ga.remove = noop;
  ga.loaded = true;
  ga.answer = 42;
  ga.l = Date.now();
  ga.q = [];
  w[name] = ga;
  for (var i = 0; i < queue.length; i++) ga.apply(null, queue[i]);

  // ga.js (застарілий)
  var t = {};
  ['_addIgnoredOrganic', '_addIgnoredRef', '_addItem', '_addOrganic', '_addTrans', '_clearIgnoredOrganic',
    '_clearIgnoredRef', '_clearOrganic', '_cookiePathCopy', '_deleteCustomVar', '_getName', '_setAccount',
    '_getAccount', '_getClientInfo', '_getDetectFlash', '_getDetectTitle', '_getLinkerUrl', '_getLocalGifPath',
    '_getServiceMode', '_getVersion', '_getVisitorCustomVar', '_initData', '_link', '_linkByPost',
    '_setAllowAnchor', '_setAllowHash', '_setAllowLinker', '_setCampContentKey', '_setCampMediumKey',
    '_setCampNameKey', '_setCampNOKey', '_setCampSourceKey', '_setCampTermKey', '_setCampaignCookieTimeout',
    '_setCampaignTrack', '_setClientInfo', '_setCookiePath', '_setCookiePersistence', '_setCookieTimeout',
    '_setCustomVar', '_setDetectFlash', '_setDetectTitle', '_setDomainName', '_setLocalGifPath',
    '_setLocalRemoteServerMode', '_setLocalServerMode', '_setReferrerOverride', '_setRemoteServerMode',
    '_setSampleRate', '_setSessionTimeout', '_setSiteSpeedSampleRate', '_setSessionCookieTimeout', '_setVar',
    '_setVisitorCookieTimeout', '_trackEvent', '_trackPageLoadTime', '_trackPageview', '_trackSocial',
    '_trackTiming', '_trackTrans', '_visitCode'].forEach(function (k) { t[k] = noop; });
  w._gat = { _anonymizeIp: noop, _createTracker: function () { return t; }, _forceSSL: noop,
    _getPlugin: noop, _getTracker: function () { return t; }, _getTrackerByName: function () { return t; },
    _getTrackers: function () { return [t]; }, aw: noop };
  var gaq = w._gaq;
  w._gaq = { push: function () { for (var i = 0; i < arguments.length; i++) { var c = arguments[i]; if (typeof c === 'function') { try { c(); } catch (e) {} } } return 0; } };
  if (Array.isArray(gaq)) w._gaq.push.apply(w._gaq, gaq);
})();
