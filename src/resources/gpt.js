// Тихо: заглушка Google Publisher Tag (googletag). Усі слоти «порожні», команди виконуються.
(function () {
  'use strict';
  var w = window;
  var noop = function () {};
  var self = function () { return this; };
  var nil = function () { return null; };
  var arr = function () { return []; };
  var str = function () { return ''; };
  var slots = [];
  var listeners = {};

  function fire(type, slot) {
    var l = listeners[type];
    if (!l) return;
    var ev = { isEmpty: true, slot: slot, size: null, serviceName: 'publisher_ads', creativeId: null, lineItemId: null };
    l.slice().forEach(function (fn) { setTimeout(function () { try { fn(ev); } catch (e) {} }, 1); });
  }

  function makeSlot(path, sizes, div) {
    var targeting = {};
    var slot = {
      addService: self, clearCategoryExclusions: self, clearTargeting: function () { targeting = {}; return this; },
      defineSizeMapping: self, get: nil, getAdUnitPath: function () { return path || ''; },
      getAttributeKeys: arr, getCategoryExclusions: arr, getDomId: function () { return div || ''; },
      getResponseInformation: nil, getSlotElementId: function () { return div || ''; }, getSlotId: self,
      getSizes: function () { return sizes || []; }, getTargeting: function (k) { return targeting[k] || []; },
      getTargetingKeys: function () { return Object.keys(targeting); }, getTargetingMap: function () { return targeting; },
      getName: function () { return path || ''; }, getHtml: str, getOutOfPage: function () { return false; },
      set: self, setCategoryExclusion: self, setClickUrl: self, setCollapseEmptyDiv: self, setConfig: self,
      setForceSafeFrame: self, setSafeFrameConfig: self,
      setTargeting: function (k, v) { targeting[k] = [].concat(v); return this; },
      updateTargetingFromMap: function (m) { for (var k in m) targeting[k] = [].concat(m[k]); return this; },
    };
    slots.push(slot);
    return slot;
  }

  var pubads = {
    addEventListener: function (t, fn) { (listeners[t] = listeners[t] || []).push(fn); return this; },
    removeEventListener: function (t, fn) { var l = listeners[t]; if (l) { var i = l.indexOf(fn); if (i !== -1) l.splice(i, 1); } return true; },
    clear: function () { return true; }, clearCategoryExclusions: self, clearTagForChildDirectedTreatment: self,
    clearTargeting: self, collapseEmptyDivs: noop, defineOutOfPagePassback: function (p) { return makeSlot(p); },
    definePassback: function (p, s) { return makeSlot(p, s); }, disableInitialLoad: noop, display: noop,
    enableAsyncRendering: noop, enableLazyLoad: noop, enableSingleRequest: noop, enableSyncRendering: noop,
    enableVideoAds: noop, get: nil, getAttributeKeys: arr, getTargeting: arr, getTargetingKeys: arr,
    getSlots: function () { return slots.slice(); }, isInitialLoadDisabled: function () { return false; },
    refresh: function (list) { (list || slots).forEach(function (s) { fire('slotRenderEnded', s); fire('slotOnload', s); }); },
    set: self, setCategoryExclusion: self, setCentering: noop, setCookieOptions: self, setForceSafeFrame: self,
    setLocation: self, setPrivacySettings: self, setPublisherProvidedId: self, setRequestNonPersonalizedAds: self,
    setSafeFrameConfig: self, setTagForChildDirectedTreatment: self, setTargeting: self, setVideoContent: self,
    updateCorrelator: noop,
  };
  var companionAds = { addEventListener: self, enableSyncLoading: noop, setRefreshUnfilledSlots: noop };
  var content = { addEventListener: self, setContent: noop };

  var gt = w.googletag || {};
  var queue = gt.cmd || [];
  gt.apiReady = true;
  gt.pubadsReady = true;
  gt.companionAds = function () { return companionAds; };
  gt.content = function () { return content; };
  gt.defineOutOfPageSlot = function (p, div) { return makeSlot(p, [], div); };
  gt.defineSlot = function (p, s, div) { return makeSlot(p, s, div); };
  gt.destroySlots = function () { slots.length = 0; return true; };
  gt.disablePublisherConsole = noop;
  gt.display = function (id) {
    slots.forEach(function (s) { if (!id || s.getSlotElementId() === id || s === id) { fire('slotRenderEnded', s); fire('slotOnload', s); } });
  };
  gt.enableServices = noop;
  gt.getVersion = function () { return '2025'; };
  gt.pubads = function () { return pubads; };
  gt.openConsole = noop;
  gt.setAdIframeTitle = noop;
  gt.setConfig = noop;
  gt.sizeMapping = function () { return { addSize: self, build: arr }; };
  gt.enums = { OutOfPageFormat: { BOTTOM_ANCHOR: 3, TOP_ANCHOR: 2, INTERSTITIAL: 5, REWARDED: 4, LEFT_SIDE_RAIL: 6, RIGHT_SIDE_RAIL: 7 } };
  gt.secureSignalProviders = { clearAllCache: noop, push: noop };
  gt.cmd = { push: function () { for (var i = 0; i < arguments.length; i++) { try { if (typeof arguments[i] === 'function') arguments[i].call(gt); } catch (e) {} } return 1; } };
  w.googletag = gt;
  for (var i = 0; i < queue.length; i++) gt.cmd.push(queue[i]);
})();
