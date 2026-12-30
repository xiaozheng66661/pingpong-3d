// 音效引擎：击球/弹桌/落地优先播放 CC0 真实录音采样（js/sfx-samples.js 内嵌 data URI），
// 采样未就绪或解码失败时回退到 WebAudio 合成；其余提示音仍为纯合成，无外部音频请求
// 暴露 window.PPAudio = { init(), unlock(), consume(events), ui(name), click(), hover() }
(function () {
  'use strict';

  var ctx = null;
  var master = null;
  var noiseBuf = null;
  var listenersBound = false;
  var lastHitAt = 0;
  var lastNetAt = 0;
  var lastVictoryAt = -10000;

  // 真实采样：解码后的 AudioBuffer（hit1/hit2/bounce），未就绪时为 null
  var samples = { hit1: null, hit2: null, bounce: null };
  var samplesLoading = false;
  var samplesUnavailable = false;

  function nowMs() {
    return (window.performance && performance.now) ? performance.now() : Date.now();
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function running() {
    return !!(ctx && ctx.state === 'running');
  }

  function init() {
    if (ctx) return;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.55;
      var comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 18;
      comp.ratio.value = 5;
      comp.attack.value = 0.003;
      comp.release.value = 0.2;
      master.connect(comp);
      comp.connect(ctx.destination);

      var len = Math.floor(ctx.sampleRate * 1.5);
      noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
      var data = noiseBuf.getChannelData(0);
      for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    } catch (e) {
      ctx = null;
      master = null;
      noiseBuf = null;
      return;
    }
    loadSamples();
    bindUnlock();
  }

  function bindUnlock() {
    if (listenersBound) return;
    listenersBound = true;
    var handler = function () { unlock(); };
    window.addEventListener('pointerdown', handler, true);
    window.addEventListener('mousedown', handler, true);
    window.addEventListener('touchstart', handler, true);
    window.addEventListener('keydown', handler, true);
  }

  function unlock() {
    if (!ctx) init();
    if (!ctx) return;
    loadSamples();
    try {
      if (ctx.state === 'suspended') {
        var p = ctx.resume();
        if (p && p.catch) p.catch(function () {});
      }
    } catch (e) { /* 忽略自动播放限制错误 */ }
  }

  // ---------------- 真实采样（CC0 WAV data URI） ----------------
  // data URI 直接从内存解码，file:// 下也不发任何网络 / fetch 请求
  function decodeSample(name, uri, done) {
    var buf;
    try {
      var b64 = uri.slice(uri.indexOf(',') + 1);
      var bin = atob(b64);
      var bytes = new Uint8Array(bin.length);
      for (var k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
      buf = bytes.buffer;
    } catch (e) {
      done(false);
      return;
    }
    var finished = false;
    function finish(ok, decoded) {
      if (finished) return;
      finished = true;
      if (ok && decoded) samples[name] = decoded;
      done(ok);
    }
    try {
      // 同时兼容 Promise 与旧式回调（finish 保证只结算一次）
      var ret = ctx.decodeAudioData(buf, function (d) { finish(true, d); }, function () { finish(false); });
      if (ret && typeof ret.then === 'function') {
        ret.then(function (d) { finish(true, d); }, function () { finish(false); });
      }
    } catch (e) {
      finish(false);
    }
  }

  function loadSamples() {
    if (!ctx || samplesLoading || samplesUnavailable) return;
    if (samples.hit1 || samples.hit2 || samples.bounce) return;
    var PP = window.PP_SAMPLES;
    if (!PP || typeof PP !== 'object') { samplesUnavailable = true; return; }
    var names = ['hit1', 'hit2', 'bounce'];
    var list = [];
    for (var i = 0; i < names.length; i++) {
      var uri = PP[names[i]];
      if (typeof uri === 'string' && uri.indexOf('base64,') >= 0) list.push(names[i]);
    }
    if (!list.length) { samplesUnavailable = true; return; }
    samplesLoading = true;
    var left = list.length;
    var okCount = 0;
    function onDone(ok) {
      if (ok) okCount++;
      left--;
      if (left <= 0) {
        samplesLoading = false;
        if (okCount === 0) samplesUnavailable = true;
      }
    }
    for (var n = 0; n < list.length; n++) {
      (function (name) {
        decodeSample(name, PP[name], onDone);
      })(list[n]);
    }
  }

  // 播放采样：成功返回 true；未运行/无样本/异常返回 false，由调用方回退合成器
  function playSample(name, rate, gain, lowpassHz) {
    if (!running() || !samples[name]) return false;
    try {
      var t0 = ctx.currentTime;
      var src = ctx.createBufferSource();
      src.buffer = samples[name];
      src.playbackRate.value = rate || 1;
      var tail = src;
      if (lowpassHz) {
        var flt = ctx.createBiquadFilter();
        flt.type = 'lowpass';
        flt.frequency.value = lowpassHz;
        flt.Q.value = 0.7;
        src.connect(flt);
        tail = flt;
      }
      var g = ctx.createGain();
      g.gain.value = Math.max(0.0001, gain || 0.5);
      tail.connect(g);
      g.connect(master);
      src.start(t0);
      return true;
    } catch (e) {
      return false;
    }
  }

  // ---------------- 合成器基础 ----------------
  // 单音振荡器：f0 起始频率，f1 终止频率（可选，指数滑音）
  function tone(opt) {
    if (!running()) return;
    try {
      var t0 = ctx.currentTime + (opt.delay || 0);
      var dur = opt.dur || 0.12;
      var osc = ctx.createOscillator();
      var g = ctx.createGain();
      osc.type = opt.type || 'sine';
      osc.frequency.setValueAtTime(Math.max(1, opt.f0), t0);
      if (opt.f1) osc.frequency.exponentialRampToValueAtTime(Math.max(1, opt.f1), t0 + dur);
      var peak = Math.max(0.0002, opt.gain || 0.2);
      var atk = opt.attack || 0.004;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(peak, t0 + atk);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g);
      g.connect(master);
      osc.start(t0);
      osc.stop(t0 + dur + 0.05);
    } catch (e) { /* 单个音效失败不影响其它 */ }
  }

  // 噪声层：白噪声 + 滤波 + 包络（用于击球、擦网、擦桌、观众欢呼）
  function noise(opt) {
    if (!running() || !noiseBuf) return;
    try {
      var t0 = ctx.currentTime + (opt.delay || 0);
      var dur = opt.dur || 0.15;
      var src = ctx.createBufferSource();
      src.buffer = noiseBuf;
      src.loop = true;
      var flt = ctx.createBiquadFilter();
      flt.type = opt.filter || 'bandpass';
      flt.frequency.setValueAtTime(Math.max(20, opt.f0 || 1000), t0);
      if (opt.f1) flt.frequency.exponentialRampToValueAtTime(Math.max(20, opt.f1), t0 + dur);
      flt.Q.value = opt.q || 1;
      var g = ctx.createGain();
      var peak = Math.max(0.0002, opt.gain || 0.2);
      var atk = opt.attack || 0.004;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(peak, t0 + atk);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(flt);
      flt.connect(g);
      g.connect(master);
      src.start(t0, Math.random() * 1.2);
      src.stop(t0 + dur + 0.06);
    } catch (e) { /* 忽略 */ }
  }

  // 观众欢呼：中频人声带 + 高频拍手颗粒，慢起慢落
  function cheer(dur, gain, delay) {
    if (!running() || !noiseBuf) return;
    try {
      var t0 = ctx.currentTime + (delay || 0);
      var g0 = Math.max(0.001, gain);

      var src = ctx.createBufferSource();
      src.buffer = noiseBuf;
      src.loop = true;
      var bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(620, t0);
      bp.frequency.linearRampToValueAtTime(1050, t0 + dur * 0.4);
      bp.Q.value = 0.7;
      var lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 2600;
      var g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(g0, t0 + 0.16);
      g.gain.setValueAtTime(g0, t0 + dur * 0.45);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(bp);
      bp.connect(lp);
      lp.connect(g);
      g.connect(master);
      src.start(t0, Math.random());
      src.stop(t0 + dur + 0.06);

      var src2 = ctx.createBufferSource();
      src2.buffer = noiseBuf;
      src2.loop = true;
      var hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 1800;
      var g2 = ctx.createGain();
      g2.gain.setValueAtTime(0.0001, t0);
      g2.gain.exponentialRampToValueAtTime(Math.max(0.001, g0 * 0.42), t0 + 0.24);
      g2.gain.exponentialRampToValueAtTime(0.0001, t0 + dur * 0.85);
      src2.connect(hp);
      hp.connect(g2);
      g2.connect(master);
      src2.start(t0, Math.random());
      src2.stop(t0 + dur + 0.06);
    } catch (e) { /* 忽略 */ }
  }

  // ---------------- 具体音效 ----------------
  // 击球：优先播真实录音采样（hit1/hit2 随机轮换 + rate 抖动防重复）
  // 玩家 gain 0.55~0.85 随 power 微增；AI ×0.75 且 rate ×0.97（远台略轻）
  function playHit(by, power) {
    var t = nowMs();
    if (t - lastHitAt < 28) return;
    lastHitAt = t;
    var p = clamp(typeof power === 'number' ? power : 0.6, 0, 1.5);
    var isAi = by === 'ai';
    var name = Math.random() < 0.5 ? 'hit1' : 'hit2';
    if (!samples[name]) name = samples.hit1 ? 'hit1' : (samples.hit2 ? 'hit2' : '');
    if (name) {
      var gain = (0.55 + 0.30 * clamp(p / 1.35, 0, 1)) * (isAi ? 0.75 : 1);
      var rate = (0.93 + Math.random() * 0.15) * (isAi ? 0.97 : 1);
      if (playSample(name, rate, gain, 0)) return;
    }
    playHitSynth(by, power);
  }

  // 合成兜底：采样未解码完成/不可用时使用（高频"啪"+胶皮共振+底板木声，无低频）
  function playHitSynth(by, power) {
    var p = clamp(typeof power === 'number' ? power : 0.6, 0, 1.5);
    var j = 0.93 + Math.random() * 0.14;
    var side = by === 'ai' ? 0.8 : 1.0;
    var pn = clamp(p / 1.35, 0.15, 1);
    var lvl = side * (0.82 + 0.18 * pn);
    var bright = 0.94 + 0.12 * pn;

    noise({ filter: 'bandpass', f0: 2900 * j * bright, f1: 2100 * j * bright, q: 1.3, dur: 0.032, gain: 0.21 * lvl, attack: 0.001 });
    tone({ type: 'sine', f0: 1500 * j * bright, f1: 1160 * j * bright, dur: 0.026, gain: 0.085 * lvl, attack: 0.001 });
    noise({ filter: 'bandpass', f0: 640 * j, f1: 580 * j, q: 3.0, dur: 0.017, gain: 0.055 * lvl, attack: 0.0015 });
  }

  function playBounce(on) {
    if (on === 'table') {
      // 球弹台面"哒"：真实 bounce 采样，rate 0.95~1.05，gain 0.35~0.50
      if (playSample('bounce', 0.95 + Math.random() * 0.10, 0.35 + Math.random() * 0.15, 0)) return;
      playBounceTableSynth();
    } else if (on === 'floor') {
      // 落地闷声：bounce 采样 0.5 倍速 + ~450Hz 低通，gain 0.25
      if (playSample('bounce', 0.5, 0.25, 450)) return;
      playBounceFloorSynth();
    } else {
      // 擦网（core 会同时发 net 与 bounce(net)，做 60ms 去重）
      playNetSound();
    }
  }

  function playBounceTableSynth() {
    var j = 0.94 + Math.random() * 0.12;
    tone({ type: 'sine', f0: 1950 * j, f1: 1250 * j, dur: 0.022, gain: 0.12, attack: 0.001 });
    noise({ filter: 'bandpass', f0: 2400 * j, f1: 1800 * j, q: 1.4, dur: 0.02, gain: 0.12, attack: 0.001 });
  }

  function playBounceFloorSynth() {
    tone({ type: 'sine', f0: 120, f1: 72, dur: 0.06, gain: 0.14, attack: 0.002 });
    noise({ filter: 'lowpass', f0: 300, dur: 0.05, gain: 0.075, attack: 0.003 });
  }

  function playNetSound() {
    var t = nowMs();
    if (t - lastNetAt < 60) return;
    lastNetAt = t;
    // 网绳摩擦沙沙声：两段轻短带通噪声，无低频
    var j = 0.92 + Math.random() * 0.16;
    noise({ filter: 'bandpass', f0: 1500 * j, f1: 1050 * j, q: 0.9, dur: 0.11, gain: 0.10, attack: 0.012 });
    noise({ filter: 'bandpass', f0: 1150 * j, f1: 900 * j, q: 0.8, dur: 0.14, gain: 0.06, attack: 0.02, delay: 0.012 });
    // 叠加极轻的触网短促采样（样本未就绪时静默跳过）
    playSample('bounce', 0.75, 0.07, 700);
  }

  function playNet() {
    playNetSound();
  }

  function playServe() {
    // 发球仅一声很轻的挥拍/摩擦前奏，撞击声由紧接的 hit 事件给出
    noise({ filter: 'bandpass', f0: 700, f1: 1500, q: 1.5, dur: 0.08, gain: 0.045, attack: 0.012 });
  }

  function playScore(by) {
    if (by === 'player') {
      var notes = [659.25, 880, 1174.66];
      for (var i = 0; i < notes.length; i++) {
        tone({ type: 'triangle', f0: notes[i], dur: 0.34, gain: 0.17, delay: i * 0.075, attack: 0.005 });
      }
      cheer(1.35, 0.28, 0.05);
    } else {
      tone({ type: 'sine', f0: 440, dur: 0.28, gain: 0.14, attack: 0.005 });
      tone({ type: 'sine', f0: 329.63, dur: 0.32, gain: 0.13, delay: 0.09, attack: 0.005 });
    }
  }

  function playGameOver() {
    tone({ type: 'triangle', f0: 523.25, dur: 0.28, gain: 0.16 });
    tone({ type: 'triangle', f0: 783.99, dur: 0.4, gain: 0.16, delay: 0.11 });
  }

  function playVictory() {
    lastVictoryAt = nowMs();
    var seq = [523.25, 659.25, 783.99, 1046.5, 1318.5, 1568];
    for (var i = 0; i < seq.length; i++) {
      tone({ type: 'triangle', f0: seq[i], dur: 0.55, gain: 0.17, delay: i * 0.1, attack: 0.006 });
      tone({ type: 'sine', f0: seq[i] * 0.5, dur: 0.4, gain: 0.07, delay: i * 0.1, attack: 0.006 });
    }
    cheer(2.2, 0.36, 0.15);
  }

  function playDefeat() {
    var seq = [392, 329.63, 261.63, 196];
    for (var i = 0; i < seq.length; i++) {
      tone({ type: 'triangle', f0: seq[i], dur: 0.55, gain: 0.15, delay: i * 0.17, attack: 0.01 });
    }
    noise({ filter: 'lowpass', f0: 300, dur: 0.5, gain: 0.12, attack: 0.03 });
  }

  function playRoundAdvance() {
    var seq = [523.25, 659.25, 783.99, 1046.5];
    for (var i = 0; i < seq.length; i++) {
      tone({ type: 'triangle', f0: seq[i], dur: 0.4, gain: 0.15, delay: i * 0.085, attack: 0.005 });
    }
    cheer(1.1, 0.22, 0.1);
  }

  function playChampion() {
    // 决赛夺冠时 matchOver 与 champion 会紧挨着发出，避免胜利旋律叠放两遍
    if (nowMs() - lastVictoryAt > 600) playVictory();
    cheer(3.0, 0.42, 0.3);
  }

  function playClick() {
    tone({ type: 'sine', f0: 880, f1: 620, dur: 0.06, gain: 0.12, attack: 0.002 });
    noise({ filter: 'highpass', f0: 2400, dur: 0.016, gain: 0.035, attack: 0.001 });
  }

  function playHover() {
    tone({ type: 'sine', f0: 1350, dur: 0.03, gain: 0.04, attack: 0.002 });
  }

  function playCountdown() {
    tone({ type: 'sine', f0: 720, dur: 0.1, gain: 0.15, attack: 0.003 });
  }

  function playScreen() {
    noise({ filter: 'bandpass', f0: 700, f1: 1400, q: 0.8, dur: 0.22, gain: 0.05, attack: 0.03 });
  }

  // ---------------- 事件消费（main.js 每帧调用） ----------------
  function handleEvent(ev) {
    if (!ev || !ev.type) return;
    switch (ev.type) {
      case 'hit': playHit(ev.by, ev.power); break;
      case 'bounce': playBounce(ev.on); break;
      case 'net': playNet(); break;
      case 'score': playScore(ev.by); break;
      case 'serve': playServe(); break;
      case 'gameOver': playGameOver(); break;
      case 'matchOver': if (ev.won) playVictory(); else playDefeat(); break;
      case 'roundAdvance': playRoundAdvance(); break;
      // AI 赢决赛时 core 也会发 champion{isPlayer:false}，只有玩家夺冠才放庆祝音效
      case 'champion': if (ev.isPlayer !== false) playChampion(); break;
      case 'screen': playScreen(); break;
      case 'ui':
        if (ev.name === 'click') playClick();
        else if (ev.name === 'hover') playHover();
        else if (ev.name === 'countdown') playCountdown();
        break;
      default: break;
    }
  }

  function consume(events) {
    if (!events || !events.length) return;
    try {
      for (var i = 0; i < events.length; i++) handleEvent(events[i]);
    } catch (e) { /* 音效异常不阻塞主循环 */ }
  }

  window.PPAudio = {
    init: init,
    unlock: unlock,
    consume: consume,
    ui: function (name) {
      if (name === 'hover') playHover();
      else playClick();
    },
    click: playClick,
    hover: playHover
  };
})();
