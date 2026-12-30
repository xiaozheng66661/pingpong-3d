// UI 层：菜单、对阵表、比赛 HUD、暂停、结算、冠军页
// 暴露 window.PPUI = { init(game), frame(game, dt), onEvents(events) }
// 约束：只读 game.state，只通过 game.* 方法与 core 交互
(function () {
  'use strict';

  var G = null;
  var el = {};

  // 当前显隐状态缓存
  var curScreen = '';
  var curPaused = false;
  var curDiff = '';
  var helpOpen = false;

  // 各页面内容签名（变化才重建）
  var bracketSig = '';
  var resultSig = '';
  var quickSig = '';
  var championSig = '';

  // HUD 缓存
  var lastScoreP = -1;
  var lastScoreA = -1;
  var lastMessage = '';
  var msgTimer = 0;

  // 击球类型小标签（命中瞬间显示一次，克制不挡视野）
  var strokeTag = null;
  var strokeTagTimer = 0;
  var lastStrokeShown = '';
  var STROKE_TEXT = { topspin: '上旋弧圈', backspin: '下旋搓球', sidespin: '侧旋', flat: '快攻' };

  // 彩带
  var confetti = {
    running: false, pieces: [], ctx: null, canvas: null,
    w: 0, h: 0, dpr: 1, spawnTimer: 0
  };
  var CONFETTI_COLORS = ['#ffd166', '#ff7a59', '#45d6ff', '#7c6cff', '#42e6a4', '#ffffff', '#ff5a8a'];

  var IDS = [
    'screen-menu', 'screen-bracket', 'screen-match-result', 'screen-quick-result', 'screen-champion',
    'hud', 'pause-overlay',
    'btn-tournament', 'btn-quick', 'btn-help', 'help-panel', 'difficulty-group',
    'bracket-status', 'bracket-grid', 'bracket-hint', 'btn-bracket-menu', 'btn-bracket-next',
    'hud-player', 'hud-ai', 'hud-player-name', 'hud-ai-name', 'hud-player-games', 'hud-ai-games',
    'hud-serve-player', 'hud-serve-ai', 'hud-round-name', 'hud-score-player', 'hud-score-ai',
    'hud-games', 'hud-rally', 'hud-message', 'serve-prompt', 'serve-prompt-text',
    'gameover-banner', 'gameover-eyebrow', 'gameover-title', 'gameover-score', 'gameover-action',
    'btn-resume', 'btn-pause-menu',
    'mr-eyebrow', 'mr-title', 'mr-sub', 'mr-gp', 'mr-ga', 'mr-note', 'mr-path', 'btn-mr-menu', 'btn-mr-continue',
    'qr-title', 'qr-sub', 'qr-gp', 'qr-ga', 'qr-stats', 'btn-qr-menu', 'btn-qr-again',
    'confetti-canvas', 'champion-sub', 'champion-stats', 'champion-path', 'btn-champion-menu', 'btn-champion-again'
  ];

  function $(id) {
    return document.getElementById(id);
  }

  function setText(node, str) {
    if (!node) return;
    str = String(str);
    if (node.__txt !== str) {
      node.textContent = str;
      node.__txt = str;
    }
  }

  function toggleHidden(node, hidden) {
    if (!node) return;
    hidden = !!hidden;
    if (node.__hidden === hidden) return;
    node.__hidden = hidden;
    node.classList.toggle('hidden', hidden);
  }

  function toInt(v) {
    return (typeof v === 'number' && isFinite(v)) ? Math.round(v) : 0;
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function diffOf(s) {
    return (s && s.difficulty) || 'normal';
  }

  // 名称转义后写入 DOM（setText 的文本不会被解析为 HTML）
  function clickSound() {
    try {
      if (window.PPAudio && typeof window.PPAudio.click === 'function') window.PPAudio.click();
    } catch (e) { /* 忽略 */ }
  }

  // ---------------- 数据推导 ----------------
  function findOpponentInRound(round, preferUnfinished) {
    if (!round || !round.matches) return '';
    var fallback = '';
    for (var i = 0; i < round.matches.length; i++) {
      var m = round.matches[i];
      if (!m) continue;
      var a = m.a || {};
      var b = m.b || {};
      var opp = '';
      if (a.isPlayer && b.name) opp = b.name;
      else if (b.isPlayer && a.name) opp = a.name;
      if (!opp) continue;
      if (!preferUnfinished || !m.winner) return opp;
      if (!fallback) fallback = opp;
    }
    return fallback;
  }

  function opponentName(s) {
    if (!s) return '对手';
    if (s.opponentName) return s.opponentName;
    if (s.opponent && s.opponent.name) return s.opponent.name;
    var t = s.tournament;
    if (t && t.rounds && t.rounds.length) {
      var ri = toInt(t.roundIndex);
      if (ri < 0) ri = 0;
      if (ri >= t.rounds.length) ri = t.rounds.length - 1;
      var n = findOpponentInRound(t.rounds[ri], true);
      if (n) return n;
      for (var i = t.rounds.length - 1; i >= 0; i--) {
        n = findOpponentInRound(t.rounds[i], false);
        if (n) return n;
      }
    }
    if (s.matchResult && s.matchResult.opponentName) return s.matchResult.opponentName;
    if (t && t.lastMatchResult && t.lastMatchResult.opponentName) return t.lastMatchResult.opponentName;
    return '对手';
  }

  function playerMatchInRound(round) {
    if (!round || !round.matches) return null;
    for (var i = 0; i < round.matches.length; i++) {
      var m = round.matches[i];
      if (!m) continue;
      if ((m.a && m.a.isPlayer) || (m.b && m.b.isPlayer)) return m;
    }
    return null;
  }

  function isEliminated(t) {
    if (!t || !t.rounds) return false;
    for (var ri = 0; ri < t.rounds.length; ri++) {
      var m = playerMatchInRound(t.rounds[ri]);
      if (!m || !m.winner) continue;
      var winnerIsPlayer = (m.winner === 'a' && m.a && m.a.isPlayer) || (m.winner === 'b' && m.b && m.b.isPlayer);
      if (!winnerIsPlayer) return true;
    }
    return false;
  }

  function placementText(roundIdx) {
    if (roundIdx <= 0) return '并列第5名';
    if (roundIdx === 1) return '并列第3名';
    return '亚军';
  }

  function roundNameOf(t, idx) {
    if (t && t.rounds && t.rounds[idx] && t.rounds[idx].name) return t.rounds[idx].name;
    return ['四分之一决赛', '半决赛', '决赛'][idx] || '比赛';
  }

  // ---------------- 菜单 ----------------
  function syncDifficulty(s) {
    var d = diffOf(s);
    if (d === curDiff) return;
    curDiff = d;
    var group = el['difficulty-group'];
    if (!group) return;
    var btns = group.querySelectorAll('.seg-btn');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('active', btns[i].getAttribute('data-difficulty') === d);
    }
  }

  // ---------------- 对阵表 ----------------
  function dispName(p) {
    if (!p) return '待定';
    if (p.isPlayer) return '你';
    return p.name || '待定';
  }

  function sideHtml(p, key, winner) {
    if (!p) {
      return '<div class="match-side empty"><span class="side-name">待定</span><span class="side-mark"></span></div>';
    }
    var cls = 'match-side';
    if (p.isPlayer) cls += ' player';
    if (winner === key) cls += ' winner';
    var rating = (typeof p.rating === 'number' && p.rating > 0) ? '<span class="side-rating">' + Math.round(p.rating) + '</span>' : '';
    var mark = (winner === key) ? '✓' : '';
    return '<div class="' + cls + '">' +
      '<span class="side-name">' + esc(dispName(p)) + '</span>' +
      rating +
      '<span class="side-mark">' + mark + '</span>' +
      '</div>';
  }

  function matchHtml(m, ri, curRound) {
    if (!m) return '';
    var hasPlayer = (m.a && m.a.isPlayer) || (m.b && m.b.isPlayer);
    var decided = m.winner === 'a' || m.winner === 'b';
    var cls = 'match';
    if (hasPlayer) cls += ' has-player';
    if (decided) cls += ' decided';
    if (ri === 2) cls += ' match-final';
    var html = '<div class="' + cls + '">';
    if (hasPlayer && !decided && ri === curRound) {
      html += '<span class="match-badge">你的比赛</span>';
    }
    if (m.scoreText) {
      html += '<span class="match-score">' + esc(String(m.scoreText).replace(':', ' : ')) + '</span>';
    }
    html += sideHtml(m.a, 'a', m.winner);
    html += sideHtml(m.b, 'b', m.winner);
    html += '</div>';
    return html;
  }

  function renderBracket(s) {
    var t = s.tournament;
    if (!t || !t.rounds) {
      if (bracketSig !== 'empty') {
        bracketSig = 'empty';
        el['bracket-grid'].innerHTML = '';
      }
      return;
    }
    var curRound = toInt(t.roundIndex);
    var sig;
    try { sig = JSON.stringify(t); } catch (e) { sig = '' + curRound; }
    if (sig !== bracketSig) {
      bracketSig = sig;
      var html = '';
      for (var ri = 0; ri < t.rounds.length; ri++) {
        var r = t.rounds[ri] || {};
        var matches = r.matches || [];
        var cls = 'bracket-round';
        var tag = '待开始';
        if (ri < curRound) { cls += ' done'; tag = '已结束'; }
        else if (ri === curRound) { cls += ' current'; tag = '进行中'; }
        html += '<div class="' + cls + '">';
        html += '<div class="round-head"><span>' + esc(r.name || roundNameOf(t, ri)) + '</span>' +
          '<span class="round-tag">' + tag + '</span></div>';
        html += '<div class="round-matches">';
        for (var mi = 0; mi < matches.length; mi++) {
          html += matchHtml(matches[mi], ri, curRound);
        }
        html += '</div></div>';
      }
      el['bracket-grid'].innerHTML = html;
    }

    // 状态栏 / 按钮 / 提示
    var eliminated = isEliminated(t);
    var nextBtn = el['btn-bracket-next'];
    var status = '';
    var hint = '';
    var label = '';
    var curName = roundNameOf(t, curRound);
    if (eliminated) {
      status = '赛事已结束 · 最终名次 ' + placementText(curRound);
      hint = '你已结束本届赛事征程，可返回主菜单重新挑战';
      label = '返回主菜单';
    } else if (t.champion && t.champion.isPlayer) {
      status = '恭喜夺冠！本届锦标赛已落幕';
      hint = '可返回主菜单重新挑战';
      label = '返回主菜单';
    } else {
      var m = playerMatchInRound(t.rounds[curRound]);
      var opp = '';
      if (m) {
        if (m.a && m.a.isPlayer && m.b && m.b.name) opp = m.b.name;
        else if (m.b && m.b.isPlayer && m.a && m.a.name) opp = m.a.name;
      }
      if (!opp) opp = findOpponentInRound(t.rounds[curRound], false);
      status = '当前轮次：' + curName + (opp ? ' · 对手：' + opp : '');
      hint = '按 Enter 或点击按钮进入下一场';
      label = '进入' + curName;
    }
    setText(el['bracket-status'], status);
    setText(el['bracket-hint'], hint);
    setText(nextBtn, label);
    if (nextBtn.__elim !== eliminated) {
      nextBtn.__elim = eliminated;
      nextBtn.dataset.eliminated = eliminated ? '1' : '';
    }
  }

  // ---------------- 赛事进程条 ----------------
  function buildPathHtml(t, mode) {
    if (mode !== 'tournament' || !t || !t.rounds) return '';
    var html = '';
    for (var ri = 0; ri < t.rounds.length; ri++) {
      var r = t.rounds[ri] || {};
      var name = r.name || roundNameOf(t, ri);
      var m = playerMatchInRound(r);
      if (!m) {
        html += '<span class="path-chip pending">' + esc(name) + ' · 待定</span>';
        continue;
      }
      var playerIsA = !!(m.a && m.a.isPlayer);
      var opp = playerIsA ? (m.b && m.b.name) : (m.a && m.a.name);
      var oppName = opp || '对手';
      if (m.winner === 'a' || m.winner === 'b') {
        var won = (m.winner === 'a' && playerIsA) || (m.winner === 'b' && !playerIsA);
        var score = m.scoreText ? ' ' + String(m.scoreText).replace(':', ' : ') : '';
        html += '<span class="path-chip ' + (won ? 'win' : 'lose') + '">' + esc(name) + ' · ' +
          (won ? '胜' : '负') + ' ' + esc(oppName) + esc(score) + '</span>';
        if (!won) break;
      } else {
        html += '<span class="path-chip pending">' + esc(name) + ' · 对阵 ' + esc(oppName) + '</span>';
      }
    }
    return html;
  }

  // ---------------- 统计格 ----------------
  function buildStatsHtml(st) {
    st = st || {};
    var cells = [
      ['总得分', toInt(st.playerPoints)],
      ['最长回合', toInt(st.maxRally) + ' 拍'],
      ['发球得分', toInt(st.aces)],
      ['制胜分', toInt(st.winners)]
    ];
    var html = '';
    for (var i = 0; i < cells.length; i++) {
      html += '<div class="stat-cell"><span class="stat-val">' + esc(cells[i][1]) +
        '</span><span class="stat-label">' + esc(cells[i][0]) + '</span></div>';
    }
    return html;
  }

  // ---------------- 场结算 ----------------
  function renderMatchResult(s) {
    var mr = s.matchResult || (s.tournament && s.tournament.lastMatchResult) || null;
    var t = s.tournament;
    var sig;
    try {
      sig = JSON.stringify(mr) + '|' + (s.roundName || '') + '|' + s.mode + '|' +
        (t ? JSON.stringify(t.rounds) + '#' + t.roundIndex + '#' + (t.champion ? t.champion.isPlayer : '') : '');
    } catch (e) { sig = ''; }
    if (sig === resultSig) return;
    resultSig = sig;

    var won = mr ? !!mr.won : false;
    var gp = mr ? toInt(mr.gamesPlayer) : 0;
    var ga = mr ? toInt(mr.gamesAi) : 0;
    var opp = (mr && mr.opponentName) || '对手';
    var rn = s.roundName || roundNameOf(t, toInt(t && t.roundIndex));
    var roundName = s.mode === 'tournament' ? rn : '友谊赛';

    setText(el['mr-eyebrow'], roundName + ' · 比赛结束');
    var title = el['mr-title'];
    setText(title, won ? '胜 利' : '惜 败');
    title.classList.toggle('win', won);
    title.classList.toggle('lose', !won);
    setText(el['mr-sub'], '你以 ' + gp + ' : ' + ga + (won ? ' 战胜 ' : ' 不敌 ') + opp);
    setText(el['mr-gp'], String(gp));
    setText(el['mr-ga'], String(ga));

    var note = '';
    var nextLabel = '继续';
    if (s.mode === 'tournament' && t) {
      var lastRound = t.rounds ? t.rounds.length - 1 : 2;
      var ri = toInt(t.roundIndex);
      if (won) {
        if (ri >= lastRound) {
          note = '恭喜夺冠！你登上了最高领奖台';
          nextLabel = '查看冠军';
        } else {
          var nextName = roundNameOf(t, ri + 1);
          note = '成功晋级' + nextName + '！';
          nextLabel = '进入' + nextName;
        }
      } else {
        var stage = (mr && mr.placement) || (ri === 0 ? '八强' : (ri === 1 ? '四强' : '亚军'));
        if (ri >= 2 || stage === '亚军') {
          note = '荣获亚军 · 最终名次 第2名';
        } else {
          note = '止步' + stage + ' · 最终名次 ' + placementText(ri);
        }
        nextLabel = '查看赛事结果';
      }
    } else if (s.mode === 'quick') {
      note = won ? '漂亮的胜利！' : '差之毫厘，再来一局找回状态';
    }
    setText(el['mr-note'], note);
    setText(el['btn-mr-continue'], nextLabel);

    var pathHtml = buildPathHtml(t, s.mode);
    var path = el['mr-path'];
    if (path.__html !== pathHtml) {
      path.__html = pathHtml;
      path.innerHTML = pathHtml;
    }
  }

  // ---------------- 快速赛结果 ----------------
  function renderQuickResult(s) {
    var mr = s.matchResult || null;
    var sig;
    try {
      sig = JSON.stringify(mr) + '|' + JSON.stringify(s.stats || {}) + '|' + diffOf(s);
    } catch (e) { sig = ''; }
    if (sig === quickSig) return;
    quickSig = sig;

    var won = mr ? !!mr.won : false;
    var gp = mr ? toInt(mr.gamesPlayer) : 0;
    var ga = mr ? toInt(mr.gamesAi) : 0;
    var opp = (mr && mr.opponentName) || '对手';

    var title = el['qr-title'];
    setText(title, won ? '胜 利' : '惜 败');
    title.classList.toggle('win', won);
    title.classList.toggle('lose', !won);
    setText(el['qr-sub'], '你以 ' + gp + ' : ' + ga + (won ? ' 战胜 ' : ' 不敌 ') + opp);
    setText(el['qr-gp'], String(gp));
    setText(el['qr-ga'], String(ga));
    var statsHtml = buildStatsHtml(s.stats);
    if (el['qr-stats'].__html !== statsHtml) {
      el['qr-stats'].__html = statsHtml;
      el['qr-stats'].innerHTML = statsHtml;
    }
  }

  // ---------------- 冠军页 ----------------
  function renderChampion(s) {
    var t = s.tournament || {};
    var sig;
    try {
      sig = JSON.stringify(s.stats || {}) + '|' + JSON.stringify(t.rounds || []);
    } catch (e) { sig = ''; }
    if (sig === championSig) return;
    championSig = sig;

    setText(el['champion-sub'], '你一路过关斩将，以绝对实力捧起冠军奖杯！');
    var statsHtml = buildStatsHtml(s.stats);
    if (el['champion-stats'].__html !== statsHtml) {
      el['champion-stats'].__html = statsHtml;
      el['champion-stats'].innerHTML = statsHtml;
    }
    var pathHtml = buildPathHtml(t, 'tournament');
    if (el['champion-path'].__html !== pathHtml) {
      el['champion-path'].__html = pathHtml;
      el['champion-path'].innerHTML = pathHtml;
    }
  }

  // ---------------- 彩带 ----------------
  function sizeConfetti() {
    var c = confetti.canvas;
    if (!c) return;
    var w = c.clientWidth || window.innerWidth;
    var h = c.clientHeight || window.innerHeight;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (w <= 0 || h <= 0) return;
    var pw = Math.floor(w * dpr);
    var ph = Math.floor(h * dpr);
    if (c.width !== pw || c.height !== ph) {
      c.width = pw;
      c.height = ph;
    }
    confetti.w = w;
    confetti.h = h;
    confetti.dpr = dpr;
  }

  function spawnConfetti(n, spreadAll) {
    for (var i = 0; i < n; i++) {
      confetti.pieces.push({
        x: Math.random() * confetti.w,
        y: spreadAll ? Math.random() * confetti.h : -20 - Math.random() * 50,
        w: 6 + Math.random() * 7,
        h: 3 + Math.random() * 5,
        vx: (Math.random() - 0.5) * 40,
        vy: 60 + Math.random() * 110,
        rot: Math.random() * Math.PI * 2,
        vr: (Math.random() - 0.5) * 9,
        sway: 18 + Math.random() * 38,
        phase: Math.random() * Math.PI * 2,
        t: Math.random() * 10,
        color: CONFETTI_COLORS[(Math.random() * CONFETTI_COLORS.length) | 0]
      });
    }
    if (confetti.pieces.length > 420) {
      confetti.pieces.splice(0, confetti.pieces.length - 420);
    }
  }

  function startConfetti() {
    var c = el['confetti-canvas'];
    if (!c || !c.getContext) return;
    confetti.canvas = c;
    confetti.ctx = c.getContext('2d');
    if (!confetti.ctx) return;
    confetti.w = 0;
    confetti.h = 0;
    sizeConfetti();
    confetti.pieces.length = 0;
    confetti.running = true;
    confetti.spawnTimer = 0;
    if (confetti.w > 0 && confetti.h > 0) spawnConfetti(150, true);
  }

  function stopConfetti() {
    confetti.running = false;
    confetti.pieces.length = 0;
    if (confetti.ctx && confetti.canvas) {
      confetti.ctx.setTransform(1, 0, 0, 1, 0, 0);
      confetti.ctx.clearRect(0, 0, confetti.canvas.width, confetti.canvas.height);
    }
  }

  function updateConfetti(dt) {
    if (!confetti.running || !confetti.ctx) return;
    var c = confetti.canvas;
    if (c.clientWidth !== confetti.w || c.clientHeight !== confetti.h) sizeConfetti();
    if (confetti.w <= 0 || confetti.h <= 0) return;
    confetti.spawnTimer -= dt;
    if (confetti.spawnTimer <= 0 && confetti.pieces.length < 300) {
      confetti.spawnTimer = 0.14;
      spawnConfetti(3, false);
    }
    var g = confetti.ctx;
    g.setTransform(confetti.dpr, 0, 0, confetti.dpr, 0, 0);
    g.clearRect(0, 0, confetti.w, confetti.h);
    var ps = confetti.pieces;
    for (var i = ps.length - 1; i >= 0; i--) {
      var p = ps[i];
      p.t += dt;
      p.vy += 40 * dt;
      p.x += (p.vx + Math.sin(p.phase + p.t * 2.4) * p.sway) * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      if (p.y > confetti.h + 30) {
        ps.splice(i, 1);
        continue;
      }
      g.save();
      g.translate(p.x, p.y);
      g.rotate(p.rot);
      g.globalAlpha = 0.92;
      g.fillStyle = p.color;
      g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      g.restore();
    }
    g.globalAlpha = 1;
  }

  // ---------------- HUD ----------------
  function popScore(node) {
    if (!node) return;
    node.classList.remove('score-pop');
    // 强制重排以重新触发动画
    void node.offsetWidth;
    node.classList.add('score-pop');
  }

  function renderPips(container, total, filled, cls) {
    if (!container) return;
    if (container.__total !== total) {
      container.innerHTML = '';
      for (var i = 0; i < total; i++) {
        var d = document.createElement('span');
        d.className = 'pip';
        container.appendChild(d);
      }
      container.__total = total;
      container.__filled = -1;
    }
    if (container.__filled === filled) return;
    container.__filled = filled;
    var kids = container.children;
    for (var j = 0; j < kids.length; j++) {
      kids[j].className = 'pip' + (j < filled ? ' ' + cls : '');
    }
  }

  function hideStrokeTag() {
    strokeTagTimer = 0;
    if (strokeTag) strokeTag.className = 'stroke-tag';
  }

  function showStrokeTag(stroke) {
    if (!strokeTag || !stroke || !STROKE_TEXT[stroke]) return;
    if (curScreen !== 'match') return;
    setText(strokeTag, STROKE_TEXT[stroke]);
    strokeTag.className = 'stroke-tag show stroke-' + stroke;
    strokeTagTimer = 1.0;
    lastStrokeShown = stroke;
  }

  function resetHudCaches() {
    lastScoreP = -1;
    lastScoreA = -1;
    lastMessage = '';
    msgTimer = 0;
    lastStrokeShown = '';
    hideStrokeTag();
    if (el['hud-message']) el['hud-message'].classList.remove('show');
  }

  function updateHud(s, dt) {
    var sc = s.score || {};
    var p = toInt(sc.player);
    var a = toInt(sc.ai);
    var gp = toInt(sc.gamesPlayer);
    var ga = toInt(sc.gamesAi);
    var hits = s.rally ? toInt(s.rally.hits) : 0;
    var scoreChanged = false;

    setText(el['hud-score-player'], p);
    setText(el['hud-score-ai'], a);
    if (lastScoreP !== p) {
      if (lastScoreP !== -1) { popScore(el['hud-score-player']); scoreChanged = true; }
      lastScoreP = p;
    }
    if (lastScoreA !== a) {
      if (lastScoreA !== -1) { popScore(el['hud-score-ai']); scoreChanged = true; }
      lastScoreA = a;
    }

    var mf = s.matchFormat || {};
    var toWin = toInt(mf.gamesToWin) || 2;
    var totalPips = Math.max(1, toWin * 2 - 1);
    renderPips(el['hud-player-games'], totalPips, Math.min(gp, totalPips), 'filled-player');
    renderPips(el['hud-ai-games'], totalPips, Math.min(ga, totalPips), 'filled-ai');

    setText(el['hud-games'], '局分 ' + gp + ' : ' + ga);
    setText(el['hud-rally'], '回合 ' + hits + ' 拍');
    setText(el['hud-round-name'], s.roundName || (s.mode === 'quick' ? '友谊赛' : '比赛'));
    setText(el['hud-player-name'], s.playerName || '你');
    setText(el['hud-ai-name'], opponentName(s));

    var server = s.server || 'player';
    var sp = el['hud-serve-player'];
    var sa = el['hud-serve-ai'];
    var serveP = server === 'player';
    if (sp && sp.__on !== serveP) { sp.__on = serveP; sp.classList.toggle('active', serveP); }
    if (sa && sa.__on !== !serveP) { sa.__on = !serveP; sa.classList.toggle('active', !serveP); }

    // 发球提示
    var showServe = s.phase === 'serveReady';
    toggleHidden(el['serve-prompt'], !showServe);
    if (showServe) {
      var txt = '点击 / 空格 发球';
      if (s.serveHud && s.serveHud.text) txt = s.serveHud.text;
      else if (s.serveHud && s.serveHud.awaitingPlayer === false) txt = '等待对手发球…';
      else if (!s.serveHud && s.server === 'ai') txt = '等待对手发球…';
      setText(el['serve-prompt-text'], txt);
    }

    // 局/场结算横幅
    var over = s.phase === 'gameOver' || s.phase === 'matchOver';
    toggleHidden(el['gameover-banner'], !over || !!s.paused);
    if (over) {
      var banner = el['gameover-banner'];
      if (s.phase === 'matchOver') {
        var mw = gp !== ga ? gp > ga : p >= a;
        setText(el['gameover-eyebrow'], '比赛结束');
        setText(el['gameover-title'], mw ? '你赢得比赛' : '对手赢得比赛');
        setText(el['gameover-score'], '局分 ' + gp + ' : ' + ga);
        banner.classList.toggle('lose', !mw);
        // 锦标赛赢下非决赛轮时 core 停在 matchOver，等 confirm() 进入对阵表
        toggleHidden(el['gameover-action'], false);
        setText(el['gameover-action'], s.mode === 'tournament' ? '查看对阵表' : '继续');
      } else {
        toggleHidden(el['gameover-action'], true);
        var gw = gp !== ga ? gp > ga : p >= a;
        setText(el['gameover-eyebrow'], '本局结束');
        setText(el['gameover-title'], gw ? '你拿下本局' : '对手拿下本局');
        setText(el['gameover-score'], (p || a) ? (p + ' : ' + a) : ('局分 ' + gp + ' : ' + ga));
        banner.classList.toggle('lose', !gw);
      }
    }

    // 中央提示（制胜分 / 擦网等）
    var msg = s.message || '';
    var freshMsg = msg && (msg !== lastMessage || scoreChanged);
    if (freshMsg) {
      setText(el['hud-message'], msg);
      el['hud-message'].classList.add('show');
      msgTimer = 1.5;
    }
    lastMessage = msg;
    if (msgTimer > 0) {
      if (!s.paused) msgTimer -= dt;
      if (msgTimer <= 0 || !msg) {
        msgTimer = 0;
        el['hud-message'].classList.remove('show');
      }
    }

    // 击球类型标签：事件未带 stroke 时用 state.lastStroke 兜底；
    // 只在 rally 阶段兜底，避免 serveToss 期间 lastStroke 仍是旧值而闪现错误标签
    if (strokeTagTimer > 0) {
      if (!s.paused) strokeTagTimer -= dt;
      if (strokeTagTimer <= 0) hideStrokeTag();
    }
    var ls = s.lastStroke;
    if (ls && ls !== lastStrokeShown && STROKE_TEXT[ls] && s.phase === 'rally') {
      showStrokeTag(ls);
    }
  }

  // ---------------- 屏幕切换 ----------------
  function syncScreen(s) {
    var key = s.screen || 'menu';
    if (key !== curScreen) {
      curScreen = key;
      toggleHidden(el['screen-menu'], key !== 'menu');
      toggleHidden(el['screen-bracket'], key !== 'bracket');
      toggleHidden(el['screen-match-result'], key !== 'matchResult');
      toggleHidden(el['screen-quick-result'], key !== 'quickResult');
      toggleHidden(el['screen-champion'], key !== 'champion');
      toggleHidden(el['hud'], key !== 'match');
      if (key === 'bracket') bracketSig = '';
      if (key === 'matchResult') resultSig = '';
      if (key === 'quickResult') quickSig = '';
      if (key === 'champion') {
        championSig = '';
        startConfetti();
      } else {
        stopConfetti();
      }
      if (key === 'match') resetHudCaches();
    }
    var paused = key === 'match' && !!s.paused;
    if (paused !== curPaused) {
      curPaused = paused;
      toggleHidden(el['pause-overlay'], !paused);
    }
  }

  // ---------------- 初始化与事件绑定 ----------------
  function on(id, fn) {
    var node = el[id];
    if (!node) return;
    node.addEventListener('click', function (e) {
      if (!G) return;
      clickSound();
      try { fn(G, e); } catch (err) {
        if (window.console && console.error) console.error('[PPUI] click handler error:', err);
      }
    });
  }

  function bind() {
    on('btn-tournament', function (g) {
      g.startGame('tournament', { difficulty: diffOf(g.state) });
    });
    on('btn-quick', function (g) {
      g.startGame('quick', { difficulty: diffOf(g.state) });
    });
    var segBtns = el['difficulty-group'] ? el['difficulty-group'].querySelectorAll('.seg-btn') : [];
    for (var i = 0; i < segBtns.length; i++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          if (!G) return;
          clickSound();
          var d = btn.getAttribute('data-difficulty');
          try { if (typeof G.setDifficulty === 'function') G.setDifficulty(d); } catch (e) { /* 忽略 */ }
          curDiff = ''; // 下一帧按 state 刷新高亮
        });
      })(segBtns[i]);
    }

    on('btn-help', function () {
      helpOpen = !helpOpen;
      toggleHidden(el['help-panel'], !helpOpen);
      if (el['btn-help']) {
        el['btn-help'].textContent = helpOpen ? '收起说明' : '操作说明';
        el['btn-help'].setAttribute('aria-expanded', helpOpen ? 'true' : 'false');
      }
    });

    on('btn-bracket-menu', function (g) { g.toMenu(); });
    on('btn-bracket-next', function (g) {
      var s = g.state || {};
      if (isEliminated(s.tournament)) g.toMenu();
      else g.confirm();
    });

    on('btn-resume', function (g) { g.togglePause(); });
    on('btn-pause-menu', function (g) { g.toMenu(); });

    on('gameover-action', function (g) { g.confirm(); });

    on('btn-mr-continue', function (g) { g.confirm(); });
    on('btn-mr-menu', function (g) { g.toMenu(); });

    on('btn-qr-again', function (g) {
      g.startGame('quick', { difficulty: diffOf(g.state) });
    });
    on('btn-qr-menu', function (g) { g.toMenu(); });

    on('btn-champion-again', function (g) {
      g.startGame('tournament', { difficulty: diffOf(g.state) });
    });
    on('btn-champion-menu', function (g) { g.toMenu(); });

    // 比赛屏的 Enter 确认：main.js 只在非 match 屏调用 confirm()，
    // 这里补上 matchOver（赛后进入对阵表）与 gameOver（跳过本局等待）
    window.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.repeat) return;
      if (!G || !G.state) return;
      var s = G.state;
      if (s.screen !== 'match') return;
      try {
        if (s.phase === 'matchOver') { clickSound(); G.confirm(); }
        else if (s.phase === 'gameOver') { G.confirm(); }
      } catch (err) { /* 忽略 */ }
    });

    // 按钮悬停音效（事件委托，避免逐个绑定）
    document.addEventListener('mouseover', function (e) {
      var t = e.target;
      var btn = (t && t.closest) ? t.closest('button') : null;
      if (!btn) return;
      if (e.relatedTarget && btn.contains(e.relatedTarget)) return;
      try {
        if (window.PPAudio && typeof window.PPAudio.hover === 'function') window.PPAudio.hover();
      } catch (err) { /* 忽略 */ }
    });
  }

  // 操作说明：手势挥拍 + 四招玩法（文案由 UI 注入，index.html 保持骨架）
  function buildGestureHelp() {
    var panel = el['help-panel'];
    if (panel) {
      panel.innerHTML =
        '<div class="help-item"><span class="help-key">按住左键拖动</span><span class="help-desc">挥拍手势，松开触发挥拍</span></div>' +
        '<div class="help-item"><span class="help-key">↑ 上挑</span><span class="help-desc">上旋弧圈 · 拍面前倾</span></div>' +
        '<div class="help-item"><span class="help-key">↓ 下切</span><span class="help-desc">下旋搓球 · 拍面后仰</span></div>' +
        '<div class="help-item"><span class="help-key">← → 横拉</span><span class="help-desc">侧旋变线</span></div>' +
        '<div class="help-item"><span class="help-key">点按 / 空格</span><span class="help-desc">平击快攻</span></div>' +
        '<div class="help-item"><span class="help-key">鼠标 / A D</span><span class="help-desc">移动球拍</span></div>' +
        '<div class="help-item"><span class="help-key">W S</span><span class="help-desc">调整击球深浅</span></div>' +
        '<div class="help-item"><span class="help-key">Esc / P</span><span class="help-desc">暂停比赛</span></div>' +
        '<p class="help-note">发球：点按 / 空格为平击发球；按住左键拖动再松开可带旋转发球（上挑上旋、下切下旋、横拉侧旋）。拉得越足、按得越久，力量越大。</p>';
    }
    var hint = document.querySelector('.hud-hint');
    if (hint) {
      hint.textContent = '按住左键拖动挥拍 · ↑上旋 / ↓下旋 / ←→侧旋 · 点按或空格平击 · 鼠标或 A D 移动 · Esc 暂停';
    }
  }

  function init(game) {
    G = game;
    for (var i = 0; i < IDS.length; i++) {
      var node = $(IDS[i]);
      el[IDS[i]] = node;
      if (node) node.__hidden = node.classList.contains('hidden');
    }
    buildGestureHelp();
    if (el['hud']) {
      strokeTag = document.getElementById('stroke-tag');
      if (!strokeTag) {
        strokeTag = document.createElement('div');
        strokeTag.id = 'stroke-tag';
        strokeTag.className = 'stroke-tag';
        el['hud'].appendChild(strokeTag);
      }
    }
    bind();
    curScreen = '';
    curPaused = false;
    curDiff = '';
    // 初始同步一次，避免首帧闪烁
    if (G && G.state) {
      syncDifficulty(G.state);
      syncScreen(G.state);
    }
  }

  // ---------------- 每帧 ----------------
  function frame(game, dt) {
    if (!G) G = game;
    if (!G || !G.state) return;
    var s = G.state;
    dt = Math.min(Math.max(typeof dt === 'number' ? dt : 0.016, 0.0001), 0.05);

    syncDifficulty(s);
    syncScreen(s);

    switch (curScreen) {
      case 'match':
        updateHud(s, dt);
        break;
      case 'bracket':
        renderBracket(s);
        break;
      case 'matchResult':
        renderMatchResult(s);
        break;
      case 'quickResult':
        renderQuickResult(s);
        break;
      case 'champion':
        renderChampion(s);
        updateConfetti(dt);
        break;
      default:
        break;
    }
  }

  // main.js 每帧把 drainEvents 的结果交给 consume（onEvents 为别名，可选增强）
  function onEvents(events) {
    if (!events || !events.length) return;
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      if (!ev) continue;
      if ((ev.type === 'hit' || ev.type === 'serve') && ev.by === 'player' && ev.stroke) {
        showStrokeTag(ev.stroke);
      }
      if (ev.type === 'champion' && confetti.running) {
        spawnConfetti(60, false);
      }
    }
  }

  window.PPUI = {
    init: init,
    frame: frame,
    consume: onEvents,
    onEvents: onEvents
  };
})();
