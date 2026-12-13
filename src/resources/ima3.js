// Тихо: заглушка Google IMA SDK. Плеєр отримує «рекламу без реклами» і одразу продовжує відео:
// ADS_MANAGER_LOADED → start() → CONTENT_RESUME_REQUESTED → ALL_ADS_COMPLETED.
(function () {
  'use strict';
  var w = window;
  if (w.google && w.google.ima && w.google.ima.__tykho) return;
  var noop = function () {};

  function Emitter() { this._l = {}; }
  Emitter.prototype.addEventListener = function (types, fn, capture, ctx) {
    [].concat(types).forEach(function (t) { (this._l[t] = this._l[t] || []).push({ fn: fn, ctx: ctx }); }, this);
  };
  Emitter.prototype.removeEventListener = function (types, fn) {
    [].concat(types).forEach(function (t) { var l = this._l[t]; if (l) this._l[t] = l.filter(function (x) { return x.fn !== fn; }); }, this);
  };
  Emitter.prototype._emit = function (ev) {
    var l = (this._l[ev.type] || []).slice();
    l.forEach(function (x) { try { x.fn.call(x.ctx || null, ev); } catch (e) {} });
  };

  var AdEventType = {
    AD_BREAK_READY: 'adBreakReady', AD_BREAK_FETCH_ERROR: 'adBreakFetchError', AD_BUFFERING: 'adBuffering',
    AD_CAN_PLAY: 'adCanPlay', AD_METADATA: 'adMetadata', AD_PROGRESS: 'adProgress', ALL_ADS_COMPLETED: 'allAdsCompleted',
    CLICK: 'click', COMPLETE: 'complete', CONTENT_PAUSE_REQUESTED: 'contentPauseRequested',
    CONTENT_RESUME_REQUESTED: 'contentResumeRequested', DURATION_CHANGE: 'durationChange',
    FIRST_QUARTILE: 'firstQuartile', IMPRESSION: 'impression', INTERACTION: 'interaction', LINEAR_CHANGED: 'linearChanged',
    LOADED: 'loaded', LOG: 'log', MIDPOINT: 'midpoint', PAUSED: 'pause', RESUMED: 'resume',
    SKIPPABLE_STATE_CHANGED: 'skippableStateChanged', SKIPPED: 'skip', STARTED: 'start', THIRD_QUARTILE: 'thirdQuartile',
    USER_CLOSE: 'userClose', VIDEO_CLICKED: 'videoClicked', VIDEO_ICON_CLICKED: 'videoIconClicked',
    VIEWABLE_IMPRESSION: 'viewable_impression', VOLUME_CHANGED: 'volumeChange', VOLUME_MUTED: 'mute',
  };

  function AdEvent(type, mgr) { this.type = type; this._m = mgr; }
  AdEvent.prototype.getAd = function () { return null; };
  AdEvent.prototype.getAdData = function () { return {}; };
  AdEvent.Type = AdEventType;

  function AdError(msg) { this._msg = msg || 'No ads'; }
  AdError.prototype.getErrorCode = function () { return 1009; };
  AdError.prototype.getVastErrorCode = function () { return 303; };
  AdError.prototype.getInnerError = function () { return null; };
  AdError.prototype.getMessage = function () { return this._msg; };
  AdError.prototype.getType = function () { return 'adLoadError'; };
  AdError.prototype.toString = function () { return 'AdError 1009: ' + this._msg; };
  AdError.ErrorCode = { VAST_EMPTY_RESPONSE: 1009, UNKNOWN_ERROR: 900, VAST_NO_ADS_AFTER_WRAPPER: 303 };
  AdError.Type = { AD_LOAD: 'adLoadError', AD_PLAY: 'adPlayError' };
  function AdErrorEvent(err, ctx) { this.type = 'adError'; this._e = err; this._c = ctx; }
  AdErrorEvent.prototype.getError = function () { return this._e; };
  AdErrorEvent.prototype.getUserRequestContext = function () { return this._c || {}; };
  AdErrorEvent.Type = { AD_ERROR: 'adError' };

  function AdsManager() { Emitter.call(this); this._vol = 1; }
  AdsManager.prototype = Object.create(Emitter.prototype);
  var m = AdsManager.prototype;
  m.collapse = m.configureAdsManager = m.destroy = m.discardAdBreak = m.expand = m.focus = noop;
  m.pause = m.requestNextAdBreak = m.resize = m.resume = m.setAdWillAutoPlay = noop;
  m.setAdWillPlayMuted = m.setAutoPlayAdBreaks = m.skip = m.stop = m.updateAdsRenderingSettings = noop;
  m.getAdSkippableState = function () { return false; };
  m.getCuePoints = function () { return []; };
  m.getCurrentAd = function () { return null; };
  m.getRemainingTime = function () { return 0; };
  m.getVolume = function () { return this._vol; };
  m.setVolume = function (v) { this._vol = v; };
  m.isCustomClickTrackingUsed = function () { return false; };
  m.isCustomPlaybackUsed = function () { return false; };
  m.init = noop;
  m.start = function () {
    var self = this;
    setTimeout(function () {
      self._emit(new AdEvent(AdEventType.CONTENT_RESUME_REQUESTED, self));
      self._emit(new AdEvent(AdEventType.ALL_ADS_COMPLETED, self));
    }, 5);
  };

  function AdsManagerLoadedEvent(mgr, ctx) { this.type = 'adsManagerLoaded'; this._m = mgr; this._c = ctx; }
  AdsManagerLoadedEvent.prototype.getAdsManager = function () { return this._m; };
  AdsManagerLoadedEvent.prototype.getUserRequestContext = function () { return this._c || {}; };
  AdsManagerLoadedEvent.Type = { ADS_MANAGER_LOADED: 'adsManagerLoaded' };

  function ImaSdkSettings() { this._s = { locale: 'en', vpaid: 0, redirects: 4 }; }
  var s = ImaSdkSettings.prototype;
  s.getCompanionBackfill = function () { return 'always'; };
  s.getDisableCustomPlaybackForIOS10Plus = function () { return false; };
  s.getFeatureFlags = function () { return {}; };
  s.getLocale = function () { return this._s.locale; };
  s.getNumRedirects = function () { return this._s.redirects; };
  s.getPlayerType = s.getPlayerVersion = s.getPpid = s.getSessionId = function () { return ''; };
  s.getVpaidAllowed = function () { return false; };
  s.getVpaidMode = function () { return this._s.vpaid; };
  s.isCookiesEnabled = function () { return true; };
  s.isVpaidAdapter = function () { return false; };
  s.setAutoPlayAdBreaks = s.setCompanionBackfill = s.setCookiesEnabled = s.setDisableCustomPlaybackForIOS10Plus = noop;
  s.setFeatureFlags = s.setIsVpaidAdapter = s.setPlayerType = s.setPlayerVersion = s.setPpid = s.setSessionId = noop;
  s.setVpaidAllowed = s.setNumRedirects = noop;
  s.setLocale = function (l) { this._s.locale = l; };
  s.setVpaidMode = function (v) { this._s.vpaid = v; };
  ImaSdkSettings.CompanionBackfillMode = { ALWAYS: 'always', ON_MASTER_AD: 'on_master_ad' };
  ImaSdkSettings.VpaidMode = { DISABLED: 0, ENABLED: 1, INSECURE: 2 };
  var settings = new ImaSdkSettings();

  function AdsLoader() { Emitter.call(this); }
  AdsLoader.prototype = Object.create(Emitter.prototype);
  AdsLoader.prototype.contentComplete = noop;
  AdsLoader.prototype.destroy = noop;
  AdsLoader.prototype.getSettings = function () { return settings; };
  AdsLoader.prototype.getVersion = function () { return ima.VERSION; };
  AdsLoader.prototype.requestAds = function (req, ctx) {
    var self = this;
    setTimeout(function () { self._emit(new AdsManagerLoadedEvent(new AdsManager(), ctx)); }, 5);
  };

  function AdDisplayContainer() {}
  AdDisplayContainer.prototype.initialize = AdDisplayContainer.prototype.destroy = noop;
  function AdsRequest() {}
  AdsRequest.prototype.setAdWillAutoPlay = AdsRequest.prototype.setAdWillPlayMuted = noop;
  AdsRequest.prototype.setContinuousPlayback = noop;
  function AdsRenderingSettings() {}
  function CompanionAdSelectionSettings() {}
  CompanionAdSelectionSettings.CreativeType = { ALL: 'All', FLASH: 'Flash', IMAGE: 'Image' };
  CompanionAdSelectionSettings.ResourceType = { ALL: 'All', HTML: 'Html', IFRAME: 'IFrame', STATIC: 'Static' };
  CompanionAdSelectionSettings.SizeCriteria = { IGNORE: 'IgnoreSize', SELECT_EXACT_MATCH: 'SelectExactMatch', SELECT_NEAR_MATCH: 'SelectNearMatch' };

  var ima = {
    __tykho: true,
    AdCuePoints: function () {}, AdDisplayContainer: AdDisplayContainer, AdError: AdError, AdErrorEvent: AdErrorEvent,
    AdEvent: AdEvent, AdsLoader: AdsLoader, AdsManager: AdsManager, AdsManagerLoadedEvent: AdsManagerLoadedEvent,
    AdsRenderingSettings: AdsRenderingSettings, AdsRequest: AdsRequest,
    CompanionAdSelectionSettings: CompanionAdSelectionSettings, ImaSdkSettings: ImaSdkSettings,
    OmidAccessMode: { DOMAIN: 'domain', FULL: 'full', LIMITED: 'limited' },
    OmidVerificationVendor: {}, UiElements: { AD_ATTRIBUTION: 'adAttribution', COUNTDOWN: 'countdown' },
    UniversalAdIdInfo: function () {}, ViewMode: { FULLSCREEN: 'fullscreen', NORMAL: 'normal' },
    settings: settings, VERSION: '3.650.0',
  };
  w.google = w.google || {};
  w.google.ima = ima;
})();
