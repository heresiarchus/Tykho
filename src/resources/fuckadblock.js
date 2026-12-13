// Тихо: нешкідливий двійник FuckAdBlock / BlockAdBlock / SniffAdBlock — завжди «реклама не блокується».
(function () {
  'use strict';
  var w = window;
  function Fake() {}
  var p = Fake.prototype;
  p.setOption = function () { return this; };
  p.check = function () { this.emitEvent(false); return true; };
  p.emitEvent = function (detected) { if (!detected) (this._ok || []).forEach(function (f) { setTimeout(f, 1); }); return this; };
  p.clearEvent = function () { this._ok = []; };
  p.on = function (detected, fn) { if (!detected) this.onNotDetected(fn); return this; };
  p.onDetected = function () { return this; };
  p.onNotDetected = function (fn) { if (typeof fn === 'function') { (this._ok = this._ok || []).push(fn); setTimeout(fn, 1); } return this; };
  ['FuckAdBlock', 'BlockAdBlock', 'SniffAdBlock'].forEach(function (n) { w[n] = Fake; });
  ['fuckAdBlock', 'blockAdBlock', 'sniffAdBlock'].forEach(function (n) { w[n] = new Fake(); });
})();
