// 3D 乒乓球核心逻辑：物理、手感、规则、AI 与赛程
// 纯 JS，无 DOM、无 three、无外部依赖；只通过传入的全局对象挂载 PPCore。
(function (root) {
  'use strict';

  var CONST = {
    TABLE_LENGTH: 2.74,
    TABLE_WIDTH: 1.525,
    HALF_LENGTH: 1.37,
    HALF_WIDTH: 0.7625,
    NET_Z: 0,
    NET_HEIGHT: 0.1525,
    BALL_RADIUS: 0.02,
    PLAYER_Z: 1.55,
    AI_Z: -1.55,
    PADDLE_Z_PLAYER: 1.55,
    PADDLE_Z_AI: -1.55,
    PADDLE_X_LIMIT: 0.85,
    PADDLE_MIN_X: -0.85,
    PADDLE_MAX_X: 0.85,
    FLOOR_Y: -0.76,
    GRAVITY: 9.0,
    TABLE_BOUNCE: 0.78,
    BOUNCE_FRICTION: 0.96,
    MAGNUS: 2.5,
    SHOT_SPEED: 5.0,
    SPIN_DECAY: 0.8337,
    NET_HALF_WIDTH: 0.914
  };

  var G = CONST.GRAVITY;
  var R = CONST.BALL_RADIUS;
  var HALF_WIDTH = CONST.HALF_WIDTH;
  var HALF_LENGTH = CONST.HALF_LENGTH;
  var NET_HEIGHT = CONST.NET_HEIGHT;
  var FLOOR_Y = CONST.FLOOR_Y;
  var E_TABLE = CONST.TABLE_BOUNCE;
  var FRIC = CONST.BOUNCE_FRICTION;
  var MAGNUS = CONST.MAGNUS;
  var SHOT_SPEED = CONST.SHOT_SPEED;
  var SPIN_DECAY = CONST.SPIN_DECAY;   // 侧旋衰减率（每 0.1s ×0.92）
  var NET_HALF_WIDTH = CONST.NET_HALF_WIDTH;
  var MAX_BALL_SPEED = 12;
  var PLAYER_Z = CONST.PLAYER_Z;
  var AI_Z = CONST.AI_Z;
  var PADDLE_X_LIMIT = CONST.PADDLE_X_LIMIT;

  var PLAYER_REACH = 0.42;     // 玩家球拍横向接球半径
  var PLAYER_HALF = 0.42;      // 击球点偏移归一化基准
  var AI_REACH = 0.30;         // AI 球拍接球半径
  var PLAYER_HIT_Z_MIN = 1.40, PLAYER_HIT_Z_MAX = 1.84;
  var AI_HIT_Z_MIN = -1.84, AI_HIT_Z_MAX = -1.40;
  var PADDLE_SMOOTH = 45;      // 球拍指数平滑速率（跟手快、保留轻平滑）
  var POINT_PAUSE = 1.2;       // 得分后停顿
  var GAME_PAUSE = 1.6;        // 局间停顿
  var TOSS_TIME = 0.30;        // 抛球到击球的时间
  var TOSS_VY = 1.35;
  var SHOT_T_MIN = 0.28, SHOT_T_MAX = 0.75;
  var TOP_ACC = 3.0;           // 上旋附加竖直加速度（top>0 向下）
  var TOP_BOUNCE_VZ = 0.24;    // 弹桌后沿飞行方向的加速/减速系数
  var TOP_BOUNCE_VY = 0.10;    // 上旋弹起略低、下旋弹起略高
  var GESTURE_NORM = 120;      // 拖动像素 -> 归一化向量
  var GESTURE_RELEASE_WIN = 0.18; // 松开后手势仍生效的窗口
  var GESTURE_STROKE_TH = 0.22;   // 技巧分类阈值
  var SWING_WINDOW = 0.15;     // 挥拍增益窗口
  var SWING_BONUS = 0.35;      // 满增益时力量 1.0 -> 1.35
  var TRAIL_LEN = 24;

  var DIFF = {
    easy: { react: 0.36, k: 5.0, speed: 1.2, errX: 0.46, mistake: 0.14, shank: 0.10, powerMin: 0.90, powerMax: 1.00, aimSpread: 0.30, corner: 0.0, serveDelay: 1.15,
      topProb: 0.10, backProb: 0.16, sideProb: 0.04, topSpinMin: 0.2, topSpinMax: 0.35, backSpinMin: 0.2, backSpinMax: 0.35, sideSpinMax: 0.25 },
    normal: { react: 0.18, k: 8.5, speed: 2.6, errX: 0.38, mistake: 0.045, shank: 0.05, powerMin: 1.00, powerMax: 1.12, aimSpread: 0.42, corner: 0.4, serveDelay: 0.9,
      topProb: 0.30, backProb: 0.16, sideProb: 0.16, topSpinMin: 0.3, topSpinMax: 0.5, backSpinMin: 0.25, backSpinMax: 0.45, sideSpinMax: 0.45 },
    hard: { react: 0.09, k: 13.0, speed: 4.2, errX: 0.31, mistake: 0.02, shank: 0.035, powerMin: 1.12, powerMax: 1.30, aimSpread: 0.44, corner: 0.8, serveDelay: 0.75,
      topProb: 0.55, backProb: 0.17, sideProb: 0.13, topSpinMin: 0.45, topSpinMax: 0.8, backSpinMin: 0.3, backSpinMax: 0.55, sideSpinMax: 0.7 }
  };

  var AI_ROSTER = [
    { name: '林小快', rating: 1180 },
    { name: '赵弧圈', rating: 1310 },
    { name: '孙直板', rating: 1400 },
    { name: '陈快攻', rating: 1500 },
    { name: '周削球', rating: 1560 },
    { name: '王铁壁', rating: 1660 },
    { name: '张旋风', rating: 1750 }
  ];

  var ROUND_NAMES = ['四分之一决赛', '半决赛', '决赛'];

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function other(side) {
    return side === 'player' ? 'ai' : 'player';
  }

  function makeSeededRng(seed) {
    var a = (seed | 0) >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function createGame(opts) {
    opts = opts || {};
    var rng = typeof opts.random === 'function' ? opts.random
      : (typeof opts.rng === 'function' ? opts.rng : (opts.seed != null ? makeSeededRng(opts.seed) : Math.random));
    function rand() { return rng(); }

    function makePlayer() { return { name: '玩家', rating: 1500, isPlayer: true }; }
    function makeAi(name, rating) { return { name: name, rating: rating, isPlayer: false }; }
    function makeTbd() { return { name: '待定', rating: 0, isPlayer: false }; }

    var state = {
      screen: 'menu',
      phase: 'idle',
      paused: false,
      mode: 'quick',
      difficulty: (opts.difficulty === 'easy' || opts.difficulty === 'normal' || opts.difficulty === 'hard') ? opts.difficulty : 'normal',
      roundName: '友谊赛',
      opponentName: '',
      matchFormat: { gamesToWin: 2, pointsToWin: 11, winBy: 2 },
      server: 'player',
      score: { player: 0, ai: 0, gamesPlayer: 0, gamesAi: 0 },
      ball: { x: 0, y: 0.3, z: 1.42, vx: 0, vy: 0, vz: 0, active: false, lastHitBy: 'none', spin: { side: 0, top: 0 }, trail: [] },
      gesture: { active: false, dx: 0, dy: 0, nx: 0, nyTop: 0, hold: 0, stroke: 'flat' },
      lastStroke: 'flat',
      paddle: { player: { x: 0, z: PLAYER_Z }, ai: { x: 0, z: AI_Z } },
      rally: { hits: 0, lastHitter: 'none' },
      serveHud: { awaitingPlayer: false, text: '' },
      timestamp: 0,
      message: '',
      stats: { playerPoints: 0, aiPoints: 0, maxRally: 0, aces: 0, winners: 0 },
      tournament: { active: false, roundIndex: 0, rounds: [], champion: null, placement: null, lastMatchResult: null },
      matchResult: null
    };

    // 轨迹点复用同一组对象，避免每帧 new
    for (var ti = 0; ti < TRAIL_LEN; ti++) state.ball.trail.push({ x: 0, y: 0.3, z: 1.42 });

    var events = [];

    // 输入状态
    var keys = { left: false, right: false, up: false, down: false };
    var keySpin = false;
    var targetNx = 0;
    var targetNy = 0;
    var nySmooth = 0;
    var spinInput = 0;
    // 挥拍手势（按下-拖动-松开）
    var gActive = false;
    var gDownTime = -100;
    var gUpTime = -100;
    var gDx = 0, gDy = 0, gNx = 0, gNyTop = 0, gHold = 0;
    var pendingServeNx = 0, pendingServeNy = 0;
    var aiServeSpinSide = 0, aiServeSpinTop = 0, aiServeStroke = 'flat';
    var aiSpinOut = { side: 0, top: 0, stroke: 'flat' };
    var serveOut = { ok: false };

    // 流程计时
    var pointTimer = 0;
    var gameTimer = 0;
    var tossTimer = 0;
    var trailTimer = 0;
    var matchFirstServer = 'player';
    var currentOpponent = makeAi(AI_ROSTER[3].name, AI_ROSTER[3].rating);

    // 球的一拍内状态（每次击球重置）
    var ballFlags = { serve: false, bouncedOwn: false, bouncedOpp: false, netTouched: false, fault: false, crossedNet: false, errorKind: '' };

    // AI 状态
    var aiTargetX = 0;
    var aiReactTimer = 0;
    var aiPlanned = false;
    var aiTrackVersion = -1;
    var aiErrorType = 'none';
    var aiServeTimer = 0;
    var aiServeAimX = 0;
    var shotVersion = 0;
    var pred = { x: 0, ok: false };
    var motionSpin = 0;        // 鼠标/键盘球拍横移推导的侧旋
    var rallyTime = 0;         // 本拍开始后的持续时间，超时兜底
    var lastConfirmAt = -999;  // confirm 去抖
    var playerEliminated = false;
    var shotOut = { vx: 0, vy: 0, vz: 0 };  // 求解输出复用
    var aiParamsCache = null;
    var aiParamsDiff = '';
    var aiParamsRound = -1;

    function emit(type, data) {
      var ev = data || {};
      ev.type = type;
      events.push(ev);
    }

    function goScreen(s) {
      if (state.screen === s) return;
      state.screen = s;
      emit('screen', { screen: s });
    }

    // ---------- 赛程 ----------
    function buildRounds() {
      var p = makePlayer();
      var a0 = makeAi(AI_ROSTER[0].name, AI_ROSTER[0].rating);
      var a1 = makeAi(AI_ROSTER[1].name, AI_ROSTER[1].rating);
      var a2 = makeAi(AI_ROSTER[2].name, AI_ROSTER[2].rating);
      var a3 = makeAi(AI_ROSTER[3].name, AI_ROSTER[3].rating);
      var a4 = makeAi(AI_ROSTER[4].name, AI_ROSTER[4].rating);
      var a5 = makeAi(AI_ROSTER[5].name, AI_ROSTER[5].rating);
      var a6 = makeAi(AI_ROSTER[6].name, AI_ROSTER[6].rating);
      return [
        { name: ROUND_NAMES[0], matches: [
          { a: p, b: a0, winner: null, scoreText: '' },
          { a: a1, b: a2, winner: null, scoreText: '' },
          { a: a3, b: a4, winner: null, scoreText: '' },
          { a: a5, b: a6, winner: null, scoreText: '' }
        ] },
        { name: ROUND_NAMES[1], matches: [
          { a: makeTbd(), b: makeTbd(), winner: null, scoreText: '' },
          { a: makeTbd(), b: makeTbd(), winner: null, scoreText: '' }
        ] },
        { name: ROUND_NAMES[2], matches: [
          { a: makeTbd(), b: makeTbd(), winner: null, scoreText: '' }
        ] }
      ];
    }

    function roundGamesToWin(r) {
      return r === 2 ? 3 : 2;
    }

    function matchWinnerObj(m) {
      if (!m || m.winner === null) return null;
      return m.winner === 'a' ? m.a : m.b;
    }

    function findPlayerMatch(round) {
      if (!round) return null;
      for (var i = 0; i < round.matches.length; i++) {
        var m = round.matches[i];
        if ((m.a && m.a.isPlayer) || (m.b && m.b.isPlayer)) return m;
      }
      return null;
    }

    function opponentOf(m) {
      if (!m) return null;
      return m.a && m.a.isPlayer ? m.b : m.a;
    }

    // 按战力值随机模拟一场 AI 对阵，返回胜者与局分
    function simulateMatch(a, b, gamesToWin) {
      var diff = (b.rating || 0) - (a.rating || 0);
      var pa = 1 / (1 + Math.pow(10, diff / 400));
      var aWins = rand() < pa;
      var closeP = clamp(0.55 - Math.abs(diff) / 1400, 0.15, 0.6);
      var loserGames = 0;
      for (var g = 0; g < gamesToWin - 1; g++) {
        if (rand() < closeP) loserGames++;
        else break;
      }
      var scoreText = aWins ? (gamesToWin + ':' + loserGames) : (loserGames + ':' + gamesToWin);
      return { winner: aWins ? 'a' : 'b', scoreText: scoreText };
    }

    function simulateOtherMatches(r, gamesToWin) {
      var round = state.tournament.rounds[r];
      if (!round) return;
      for (var i = 0; i < round.matches.length; i++) {
        var m = round.matches[i];
        if (m.winner !== null) continue;
        var res = simulateMatch(m.a, m.b, gamesToWin);
        m.winner = res.winner;
        m.scoreText = res.scoreText;
      }
    }

    function fillNextRound(r) {
      var rounds = state.tournament.rounds;
      var cur = rounds[r];
      var next = rounds[r + 1];
      if (!cur || !next) return;
      if (r === 0) {
        next.matches[0].a = matchWinnerObj(cur.matches[0]);
        next.matches[0].b = matchWinnerObj(cur.matches[1]);
        next.matches[1].a = matchWinnerObj(cur.matches[2]);
        next.matches[1].b = matchWinnerObj(cur.matches[3]);
      } else if (r === 1) {
        next.matches[0].a = matchWinnerObj(cur.matches[0]);
        next.matches[0].b = matchWinnerObj(cur.matches[1]);
      }
      for (var i = 0; i < next.matches.length; i++) {
        next.matches[i].winner = null;
        next.matches[i].scoreText = '';
      }
    }

    function recordPlayerResult(r, won, gamesPlayer, gamesAi) {
      var m = findPlayerMatch(state.tournament.rounds[r]);
      if (!m) return;
      var playerIsA = !!(m.a && m.a.isPlayer);
      m.winner = (playerIsA === won) ? 'a' : 'b';
      m.scoreText = gamesPlayer + ':' + gamesAi;
    }

    // ---------- 比赛流程 ----------
    function resetBall(x, y, z, active) {
      var b = state.ball;
      b.x = x; b.y = y; b.z = z;
      b.vx = 0; b.vy = 0; b.vz = 0;
      b.active = !!active;
      b.lastHitBy = 'none';
      b.spin.side = 0;
      b.spin.top = 0;
      ballFlags.serve = false;
      ballFlags.bouncedOwn = false;
      ballFlags.bouncedOpp = false;
      ballFlags.netTouched = false;
      ballFlags.fault = false;
      ballFlags.crossedNet = false;
      ballFlags.errorKind = '';
      for (var i = 0; i < b.trail.length; i++) {
        b.trail[i].x = x; b.trail[i].y = y; b.trail[i].z = z;
      }
    }

    function resetStats() {
      state.stats.playerPoints = 0;
      state.stats.aiPoints = 0;
      state.stats.maxRally = 0;
      state.stats.aces = 0;
      state.stats.winners = 0;
    }

    function resetMatchState() {
      state.score.player = 0;
      state.score.ai = 0;
      state.score.gamesPlayer = 0;
      state.score.gamesAi = 0;
      state.matchResult = null;
      state.message = '';
      state.rally.hits = 0;
      state.rally.lastHitter = 'none';
      state.paused = false;
      matchFirstServer = 'player';
      aiTargetX = 0;
      aiPlanned = false;
      aiErrorType = 'none';
      aiReactTimer = 0;
      aiTrackVersion = -1;
      shotVersion++;
      targetNx = 0;
      targetNy = 0;
      nySmooth = 0;
      spinInput = 0;
      motionSpin = 0;
      rallyTime = 0;
      resetGesture();
      state.lastStroke = 'flat';
      keySpin = false;
      keys.left = keys.right = keys.up = keys.down = false;
      state.paddle.player.x = 0;
      state.paddle.player.z = PLAYER_Z;
      state.paddle.ai.x = 0;
      state.paddle.ai.z = AI_Z;
      resetBall(0, 0.34, 1.42, false);
    }

    // 发球方：每 2 分轮换，10-10 后每球轮换；每局交换先发
    function computeServer() {
      var p = state.score.player;
      var a = state.score.ai;
      var gamesPlayed = state.score.gamesPlayer + state.score.gamesAi;
      var first = (gamesPlayed % 2 === 0) ? matchFirstServer : other(matchFirstServer);
      var total = p + a;
      var deuceAt = state.matchFormat.pointsToWin - 1;
      if (p >= deuceAt && a >= deuceAt) {
        return (total % 2 === 0) ? first : other(first);
      }
      return (Math.floor(total / 2) % 2 === 0) ? first : other(first);
    }

    function startServeReady() {
      state.server = computeServer();
      state.phase = 'serveReady';
      state.rally.hits = 0;
      state.rally.lastHitter = 'none';
      state.message = '';
      aiTargetX = 0;
      aiPlanned = false;
      aiErrorType = 'none';
      aiReactTimer = 0;
      aiServeTimer = 0;
      aiTrackVersion = -1;
      pointTimer = 0;
      tossTimer = 0;
      trailTimer = 0;
      rallyTime = 0;
      resetGesture();
      var isPlayer = state.server === 'player';
      state.serveHud.awaitingPlayer = isPlayer;
      state.serveHud.text = isPlayer ? '点击发球' : '对手发球…';
      if (isPlayer) {
        resetBall(clamp(state.paddle.player.x, -0.55, 0.55), 0.34, 1.42, true);
      } else {
        resetBall(clamp(state.paddle.ai.x, -0.4, 0.4), 0.34, -1.42, true);
      }
    }

    // 挥拍手势显示分类：上下为主 -> 上/下旋；左右为主 -> 侧旋；否则平击
    function classifyStroke(nx, nyTop) {
      var ax = nx < 0 ? -nx : nx;
      var ay = nyTop < 0 ? -nyTop : nyTop;
      if (ay >= GESTURE_STROKE_TH && ay >= ax) return nyTop > 0 ? 'topspin' : 'backspin';
      if (ax >= GESTURE_STROKE_TH) return 'sidespin';
      return 'flat';
    }

    function syncGesture() {
      var g = state.gesture;
      g.active = gActive;
      g.dx = gDx;
      g.dy = gDy;
      g.nx = gNx;
      g.nyTop = gNyTop;
      g.hold = gHold;
      g.stroke = classifyStroke(gNx, gNyTop);
    }

    function resetGesture(keepServePending) {
      gActive = false;
      gDownTime = -100;
      gUpTime = -100;
      gDx = 0; gDy = 0; gNx = 0; gNyTop = 0; gHold = 0;
      if (!keepServePending) {
        pendingServeNx = 0;
        pendingServeNy = 0;
      }
      syncGesture();
    }

    // 旋转指数衰减下的加权积分 ∫0^T (T-t) e^{-λt} dt
    function spinIntegral(T) {
      var x = SPIN_DECAY * T;
      if (x < 1e-4) return 0.5 * T * T;
      return (x - 1 + Math.exp(-x)) / (SPIN_DECAY * SPIN_DECAY);
    }

    // AI 旋转/技巧抽取（scale 控制发球等场合的强度）
    function pickAiSpin(p, scale) {
      var r = rand();
      var top = 0, side = 0, stroke = 'flat';
      if (r < p.topProb) {
        stroke = 'topspin';
        top = (p.topSpinMin + rand() * (p.topSpinMax - p.topSpinMin)) * scale;
      } else if (r < p.topProb + p.backProb) {
        stroke = 'backspin';
        top = -(p.backSpinMin + rand() * (p.backSpinMax - p.backSpinMin)) * scale;
      } else if (r < p.topProb + p.backProb + p.sideProb) {
        stroke = 'sidespin';
        side = (rand() * 2 - 1) * p.sideSpinMax * scale;
        if (side >= 0 && side < 0.2 * scale) side = 0.28 * scale;
        if (side < 0 && side > -0.2 * scale) side = -0.28 * scale;
      }
      // 副旋：上下旋偶带侧旋、侧旋偶带上/下旋
      if (stroke === 'topspin' && rand() < 0.35) side = (rand() * 2 - 1) * p.sideSpinMax * 0.5 * scale;
      else if (stroke === 'backspin' && rand() < 0.25) side = (rand() * 2 - 1) * p.sideSpinMax * 0.4 * scale;
      else if (stroke === 'sidespin' && rand() < 0.25) top = rand() < 0.5 ? p.topSpinMin * 0.4 * scale : -p.backSpinMin * 0.4 * scale;
      aiSpinOut.side = clamp(side, -1, 1);
      aiSpinOut.top = clamp(top, -1, 1);
      aiSpinOut.stroke = stroke;
      return aiSpinOut;
    }

    // AI 参数：用户难度为基础，锦标赛每轮加档（QF→SF→决赛）
    function getAiParams() {
      var r = state.mode === 'tournament' ? state.tournament.roundIndex : 0;
      if (aiParamsCache && aiParamsDiff === state.difficulty && aiParamsRound === r) return aiParamsCache;
      var base = DIFF[state.difficulty] || DIFF.normal;
      if (r <= 0) {
        aiParamsCache = base;
      } else {
        var reactF = Math.pow(0.80, r);
        var errF = Math.pow(0.72, r);
        var missF = Math.pow(0.65, r);
        var spdF = 1 + 0.12 * r;
        aiParamsCache = {
          react: base.react * reactF,
          k: base.k * Math.sqrt(spdF),
          speed: base.speed * spdF,
          errX: base.errX * errF,
          mistake: base.mistake * missF,
          shank: base.shank * missF,
          powerMin: base.powerMin + 0.04 * r,
          powerMax: base.powerMax + 0.06 * r,
          aimSpread: base.aimSpread,
          corner: Math.min(1, base.corner + 0.10 * r),
          serveDelay: Math.max(0.5, base.serveDelay - 0.1 * r),
          topProb: Math.min(0.85, base.topProb + 0.05 * r),
          backProb: base.backProb,
          sideProb: base.sideProb,
          topSpinMin: base.topSpinMin + 0.04 * r,
          topSpinMax: base.topSpinMax + 0.06 * r,
          backSpinMin: base.backSpinMin,
          backSpinMax: base.backSpinMax,
          sideSpinMax: base.sideSpinMax
        };
      }
      aiParamsDiff = state.difficulty;
      aiParamsRound = r;
      return aiParamsCache;
    }

    // 普通击球求解：T=clamp(dist/speed, 0.28, 0.75)，计入两轴旋转并保证过网
    function solveShot(x0, y0, z0, tx, tz, speed, side, top) {
      var dx = tx - x0;
      var dz = tz - z0;
      var dist = Math.sqrt(dx * dx + dz * dz);
      var T = clamp(dist / speed, SHOT_T_MIN, SHOT_T_MAX);
      var ax = side * MAGNUS;
      var gEff = G + TOP_ACC * top;
      // 闭式估计满足过网余量所需的最短飞行时间，再精确校验兜底
      if (dz !== 0) {
        var c = -z0 / dz;
        if (c > 0.02 && c < 0.98) {
          var base = y0 + c * (R - y0);
          var need = (NET_HEIGHT + R + 0.04) - base;
          var denom = 0.5 * gEff * c * (1 - c);
          if (need > 0 && denom > 1e-6) {
            var tNetMin = Math.sqrt(need / denom) * 1.03;
            if (tNetMin > T) T = Math.min(tNetMin, 0.9);
          }
        }
      }
      var vx = 0, vy = 0, vz = 0, tries = 0;
      for (;;) {
        var I = spinIntegral(T);
        vx = (dx - ax * I) / T;
        vz = dz / T;
        vy = (R - y0 + 0.5 * G * T * T + TOP_ACC * top * I) / T;
        var tNet = vz !== 0 ? -z0 / vz : -1;
        if (!(tNet > 0 && tNet < T)) break;
        var yNet = y0 + vy * tNet - 0.5 * G * tNet * tNet - TOP_ACC * top * spinIntegral(tNet);
        if (yNet >= NET_HEIGHT + R + 0.04) break;
        if (T >= 0.9 || tries >= 8) break;
        T = Math.min(T * 1.12, 0.9);
        tries++;
      }
      shotOut.vx = vx; shotOut.vy = vy; shotOut.vz = vz;
    }

    // 发球求解：先弹己方台（|z|=0.95）再过网落对方台，计入两轴旋转（T1 二分求根）
    var svT2 = 0, svVy1 = 0, svTop1 = 0, svSide1 = 0;
    function evalServeT1(T1, y0, top) {
      var I1 = spinIntegral(T1);
      var vy1 = (R - y0 + 0.5 * G * T1 * T1 + TOP_ACC * top * I1) / T1;
      var decayT1 = Math.exp(-SPIN_DECAY * T1);
      var top1 = top * decayT1;
      var vyDown = vy1 - G * T1 - TOP_ACC * top * (1 - decayT1) / SPIN_DECAY;
      var vy2 = -vyDown * E_TABLE * (1 - TOP_BOUNCE_VY * top1);
      // 第二段回到 y=R 的用时 T2：vy2 t - 0.5 G t^2 - TOP_ACC*top1*I(t) = 0
      var T2 = 2 * vy2 / G;
      for (var k = 0; k < 4; k++) {
        if (T2 < 0.02) { T2 = 0.02; break; }
        var f = vy2 * T2 - 0.5 * G * T2 * T2 - TOP_ACC * top1 * spinIntegral(T2);
        var fp = vy2 - G * T2 - TOP_ACC * top1 * (1 - Math.exp(-SPIN_DECAY * T2)) / SPIN_DECAY;
        if (Math.abs(fp) < 1e-6) break;
        var nT2 = T2 - f / fp;
        T2 = nT2 > 0.02 ? nT2 : 0.02;
      }
      svT2 = T2;
      svVy1 = vy1;
      svTop1 = top1;
      return T2;
    }

    function solveServe(x0, y0, z0, tx2, tz2, side, top) {
      var s = z0 >= 0 ? 1 : -1;
      var target2 = Math.abs(tz2);
      var z1s = [0.95, 1.03, 1.12, 1.2];
      var bestT1 = 0.18, bestZ1 = 0.95, bestYN = -1, bestD1 = 0.2;
      var z1abs = 0.95;
      for (var zi = 0; zi < z1s.length; zi++) {
        z1abs = z1s[zi];
        var d1 = Math.abs(z0) - z1abs;
        if (d1 < 0.12) d1 = 0.12;
        var want = z1abs + target2;
        // 第二段 z 飞行距离随 T1 单调递减：二分求根
        var lo = 0.04, hi = 0.9;
        var T1 = 0.18;
        for (var it = 0; it < 24; it++) {
          T1 = (lo + hi) * 0.5;
          evalServeT1(T1, y0, top);
          var vz1m = d1 / T1;
          var vz2m = vz1m * FRIC * (1 + TOP_BOUNCE_VZ * svTop1);
          if (vz2m * svT2 > want) lo = T1;
          else hi = T1;
        }
        T1 = (lo + hi) * 0.5;
        evalServeT1(T1, y0, top);
        // 校验首弹后过网高度，偏低则把己方落点后移再解
        var decayT1p = Math.exp(-SPIN_DECAY * T1);
        var vyDownp = svVy1 - G * T1 - TOP_ACC * top * (1 - decayT1p) / SPIN_DECAY;
        var vy2p = -vyDownp * E_TABLE * (1 - TOP_BOUNCE_VY * svTop1);
        var vz2p = (d1 / T1) * FRIC * (1 + TOP_BOUNCE_VZ * svTop1);
        var tNetp = vz2p > 0.1 ? z1abs / vz2p : 1;
        var yNetp = R + vy2p * tNetp - 0.5 * G * tNetp * tNetp - TOP_ACC * svTop1 * spinIntegral(tNetp);
        if (zi === 0 || yNetp > bestYN) { bestT1 = T1; bestZ1 = z1abs; bestYN = yNetp; bestD1 = d1; }
        if (yNetp >= NET_HEIGHT + R + 0.03) { bestT1 = T1; bestZ1 = z1abs; bestD1 = d1; break; }
      }
      z1abs = bestZ1;
      var d1f = bestD1;
      evalServeT1(bestT1, y0, top);
      var T1f = bestT1;
      var T2 = svT2;
      var top1 = svTop1;
      var side1 = side * Math.exp(-SPIN_DECAY * T1f);
      var decayT1 = Math.exp(-SPIN_DECAY * T1f);
      var I1 = spinIntegral(T1f);
      var I2 = spinIntegral(T2);
      var sideDrift1 = side * MAGNUS * I1;
      var sideVelBounce = side * MAGNUS * (1 - decayT1) / SPIN_DECAY;
      var sideDrift2 = side1 * MAGNUS * I2;
      var x2NoVx = x0 + sideDrift1 + sideVelBounce * FRIC * T2 + sideDrift2;
      var vx1 = (tx2 - x2NoVx) / (T1f + FRIC * T2);
      var x1 = x0 + vx1 * T1f + sideDrift1;
      var lim = HALF_WIDTH - 0.08;
      if (x1 > lim || x1 < -lim) {
        vx1 += (clamp(x1, -lim, lim) - x1) / T1f;
      }
      shotOut.vx = vx1;
      shotOut.vy = svVy1;
      shotOut.vz = -s * (d1f / T1f);
    }

    function beginServeToss() {
      if (state.phase !== 'serveReady') return;
      resetGesture(true);
      state.phase = 'serveToss';
      tossTimer = TOSS_TIME;
      state.serveHud.awaitingPlayer = false;
      state.serveHud.text = '发球中…';
      state.message = '';
      var isPlayer = state.server === 'player';
      resetBall(state.ball.x, 0.34, isPlayer ? 1.42 : -1.42, true);
      state.ball.vy = TOSS_VY;
      ballFlags.serve = true;
      if (!isPlayer) {
        var p = getAiParams();
        var aimSide = state.paddle.player.x >= 0 ? -1 : 1;
        if (p.corner > 0 && rand() < 0.35 + 0.4 * p.corner) aiServeAimX = aimSide * (0.35 + rand() * 0.25);
        else aiServeAimX = (rand() * 2 - 1) * 0.45;
        aiServeAimX = clamp(aiServeAimX, -0.6, 0.6);
        var sp = pickAiSpin(p, 0.7);
        aiServeSpinSide = sp.side;
        aiServeSpinTop = sp.top;
        aiServeStroke = sp.stroke;
      }
    }

    function updateServeToss(dt) {
      var b = state.ball;
      // 只积分到抛球结束时刻，避免帧步长不整除时抛球过冲导致击球点偏低
      var rem = dt < tossTimer ? dt : (tossTimer > 0 ? tossTimer : 0);
      if (rem > 0) {
        var n = Math.max(1, Math.ceil(rem * 120));
        var h = rem / n;
        for (var i = 0; i < n; i++) {
          b.vy -= G * h;
          b.y += b.vy * h;
        }
      }
      tossTimer -= dt;
      if (tossTimer <= 0 && state.phase === 'serveToss') executeServeHit();
    }

    // 发球自动合规：先己方台弹一次，再过网落对方台；玩家按松开手势带旋转
    function executeServeHit() {
      var b = state.ball;
      var by = state.server;
      var isPlayer = by === 'player';
      var x0 = b.x, y0 = b.y, z0 = b.z;
      var side = 0, top = 0, stroke = 'flat';
      var tx2, tz2;
      if (isPlayer) {
        // 微拖死区：mag<0.05（<6px）视为平击发球，不带旋转
        var pMag = Math.sqrt(pendingServeNx * pendingServeNx + pendingServeNy * pendingServeNy);
        if (pMag < 0.05) {
          side = 0;
          top = 0;
          stroke = 'flat';
        } else {
          side = clamp(pendingServeNx + motionSpin + spinInput, -1, 1);
          top = clamp(pendingServeNy, -1, 1);
          stroke = classifyStroke(pendingServeNx, pendingServeNy);
        }
        tx2 = clamp(state.paddle.player.x * 0.9, -0.60, 0.60);
        // ny=-1（屏幕顶）= 打深
        tz2 = clamp(-0.85 + 0.12 * nySmooth, -1.0, -0.70);
      } else {
        side = aiServeSpinSide;
        top = aiServeSpinTop;
        stroke = aiServeStroke;
        tx2 = aiServeAimX;
        tz2 = 0.85;
      }
      solveServe(x0, y0, z0, tx2, tz2, side, top);
      b.vx = shotOut.vx; b.vy = shotOut.vy; b.vz = shotOut.vz;
      b.spin.side = side;
      b.spin.top = top;
      ballFlags.serve = true;
      ballFlags.bouncedOwn = false;
      ballFlags.bouncedOpp = false;
      ballFlags.netTouched = false;
      ballFlags.fault = false;
      ballFlags.crossedNet = false;
      ballFlags.errorKind = '';
      clampBallSpeed();
      b.lastHitBy = by;
      state.phase = 'rally';
      state.rally.hits = 0;
      state.rally.lastHitter = by;
      rallyTime = 0;
      shotVersion++;
      if (isPlayer) state.lastStroke = stroke;
      emit('serve', { by: by, stroke: stroke, spinSide: side, spinTop: top });
      emit('hit', { by: by, power: 1.0, x: x0, y: y0, z: z0, stroke: stroke, spinSide: side, spinTop: top });
    }

    function awardPoint(by, kind, errMsg) {
      if (state.phase !== 'rally') return;
      if (kind === 'ace' && state.rally.hits > 0) kind = 'winner';
      if (kind === 'winner' && ballFlags.serve && state.rally.hits === 0) kind = 'ace';
      if (by === 'player') {
        state.score.player++;
        state.stats.playerPoints++;
        if (kind === 'winner') state.stats.winners++;
        if (kind === 'ace') state.stats.aces++;
      } else {
        state.score.ai++;
        state.stats.aiPoints++;
      }
      if (kind === 'ace') state.message = '发球得分!';
      else if (kind === 'winner') state.message = '制胜分!';
      else state.message = errMsg || '失误';
      emit('score', { by: by, kind: kind });
      state.ball.active = false;
      state.phase = 'point';
      pointTimer = POINT_PAUSE;
    }

    function afterPoint() {
      var p = state.score.player;
      var a = state.score.ai;
      var fmt = state.matchFormat;
      var win = (p >= fmt.pointsToWin || a >= fmt.pointsToWin) && Math.abs(p - a) >= fmt.winBy;
      if (!win) {
        startServeReady();
        return;
      }
      var by = p > a ? 'player' : 'ai';
      if (by === 'player') state.score.gamesPlayer++;
      else state.score.gamesAi++;
      state.phase = 'gameOver';
      gameTimer = GAME_PAUSE;
      state.message = by === 'player' ? '本局获胜!' : '本局失利';
      emit('gameOver', { by: by });
    }

    function afterGameOver() {
      var gs = state.matchFormat.gamesToWin;
      if (state.score.gamesPlayer >= gs || state.score.gamesAi >= gs) {
        finishMatch();
        return;
      }
      state.score.player = 0;
      state.score.ai = 0;
      startServeReady();
    }

    function finishMatch() {
      var won = state.score.gamesPlayer > state.score.gamesAi;
      var oppName = currentOpponent ? currentOpponent.name : 'AI';
      var rounds = state.tournament.rounds;
      var mr = {
        won: won,
        opponentName: oppName,
        gamesPlayer: state.score.gamesPlayer,
        gamesAi: state.score.gamesAi,
        rounds: rounds,
        rank: 0,
        placement: ''
      };
      state.matchResult = mr;
      state.phase = 'matchOver';
      state.opponentName = oppName;
      state.ball.active = false;
      emit('matchOver', { won: won });

      if (state.mode === 'quick') {
        state.tournament.lastMatchResult = { won: won, opponentName: oppName, gamesPlayer: mr.gamesPlayer, gamesAi: mr.gamesAi };
        mr.placement = won ? '获胜' : '落败';
        goScreen('quickResult');
        return;
      }

      var r = state.tournament.roundIndex;
      recordPlayerResult(r, won, mr.gamesPlayer, mr.gamesAi);
      simulateOtherMatches(r, roundGamesToWin(r));
      fillNextRound(r);
      state.tournament.lastMatchResult = { won: won, opponentName: oppName, gamesPlayer: mr.gamesPlayer, gamesAi: mr.gamesAi };

      if (!won) {
        playerEliminated = true;
        if (r === 0) { state.tournament.placement = '八强'; mr.placement = '八强'; mr.rank = 5; }
        else if (r === 1) { state.tournament.placement = '四强'; mr.placement = '四强'; mr.rank = 3; }
        else {
          state.tournament.placement = '亚军';
          mr.placement = '亚军';
          mr.rank = 2;
          state.tournament.champion = { name: oppName, isPlayer: false };
          emit('champion', { name: oppName, isPlayer: false });
        }
        goScreen('matchResult');
        return;
      }

      if (r === 2) {
        state.tournament.placement = '冠军';
        state.tournament.champion = { name: '玩家', isPlayer: true };
        mr.placement = '冠军';
        mr.rank = 1;
        emit('champion', { name: '玩家', isPlayer: true });
        goScreen('champion');
        return;
      }

      // 胜非决赛：先进单场结算，confirm 后推进轮次进对阵表
      goScreen('matchResult');
    }

    function beginRoundMatch(r) {
      var round = state.tournament.rounds[r];
      if (!round) return;
      state.tournament.roundIndex = r;
      var pm = findPlayerMatch(round);
      if (pm) {
        currentOpponent = opponentOf(pm);
        state.opponentName = currentOpponent ? currentOpponent.name : state.opponentName;
      }
      state.roundName = round.name;
      state.matchFormat = { gamesToWin: roundGamesToWin(r), pointsToWin: 11, winBy: 2 };
      resetMatchState();
      goScreen('match');
      startServeReady();
    }

    function startGame(mode, options) {
      mode = mode === 'tournament' ? 'tournament' : 'quick';
      if (options && options.difficulty) setDifficulty(options.difficulty);
      state.mode = mode;
      state.paused = false;
      state.matchResult = null;
      playerEliminated = false;
      lastConfirmAt = -999;
      resetStats();
      if (mode === 'tournament') {
        state.tournament = { active: true, roundIndex: 0, rounds: buildRounds(), champion: null, placement: null, lastMatchResult: null };
        state.roundName = state.tournament.rounds[0].name;
        state.matchFormat = { gamesToWin: roundGamesToWin(0), pointsToWin: 11, winBy: 2 };
        var pm = findPlayerMatch(state.tournament.rounds[0]);
        currentOpponent = opponentOf(pm);
        state.opponentName = currentOpponent ? currentOpponent.name : '';
        resetMatchState();
        state.phase = 'idle';
        goScreen('bracket');
        return;
      }
      state.tournament = { active: false, roundIndex: 0, rounds: [], champion: null, placement: null, lastMatchResult: null };
      state.roundName = '友谊赛';
      state.matchFormat = { gamesToWin: 2, pointsToWin: 11, winBy: 2 };
      var idx = state.difficulty === 'easy' ? 0 : (state.difficulty === 'hard' ? 6 : 3);
      currentOpponent = makeAi(AI_ROSTER[idx].name, AI_ROSTER[idx].rating);
      state.opponentName = currentOpponent.name;
      resetMatchState();
      goScreen('match');
      startServeReady();
    }

    function confirm() {
      if (state.screen === 'menu') return;
      if (state.timestamp - lastConfirmAt < 0.25) return;
      lastConfirmAt = state.timestamp;
      if (state.screen === 'matchResult') {
        if (state.mode === 'tournament' && state.matchResult && state.matchResult.won && !playerEliminated && state.tournament.roundIndex < 2) {
          state.tournament.roundIndex++;
          var nr = state.tournament.rounds[state.tournament.roundIndex];
          state.roundName = nr.name;
          var pm = findPlayerMatch(nr);
          var opp = pm ? opponentOf(pm) : null;
          if (opp) {
            currentOpponent = opp;
            state.opponentName = opp.name;
          }
          emit('roundAdvance', {
            roundIndex: state.tournament.roundIndex,
            roundName: nr.name,
            opponent: opp
          });
        }
        goScreen('bracket');
      } else if (state.screen === 'bracket') {
        if (state.mode === 'tournament' && state.tournament.active && !playerEliminated) {
          beginRoundMatch(state.tournament.roundIndex);
        } else {
          toMenu();
        }
      } else if (state.screen === 'champion' || state.screen === 'quickResult') {
        toMenu();
      } else if (state.screen === 'match') {
        // 仅 gameOver 停顿可跳过；matchOver 时 finishMatch 已切屏
        if (state.phase === 'gameOver') gameTimer = 0;
      }
    }

    function toMenu() {
      state.paused = false;
      state.phase = 'idle';
      state.tournament.active = false;
      state.ball.active = false;
      state.message = '';
      state.serveHud.awaitingPlayer = false;
      state.serveHud.text = '';
      resetGesture();
      resetBall(0, 0.34, 1.42, false);
      goScreen('menu');
    }

    function togglePause() {
      if (state.screen !== 'match') return;
      if (!state.paused) {
        var ph = state.phase;
        if (ph !== 'serveReady' && ph !== 'serveToss' && ph !== 'rally' && ph !== 'point') return;
      }
      state.paused = !state.paused;
      resetGesture();
    }

    function setDifficulty(d) {
      if (d === 'easy' || d === 'normal' || d === 'hard') state.difficulty = d;
    }

    // ---------- 击球 ----------
    function bumpRally(by) {
      state.rally.hits++;
      state.rally.lastHitter = by;
      if (state.rally.hits > state.stats.maxRally) state.stats.maxRally = state.rally.hits;
      shotVersion++;
      rallyTime = 0;
    }

    // 玩家侧旋意图 = 键盘 setSpinInput + 球拍横移推导
    function playerSpin() {
      return clamp(spinInput + motionSpin, -1, 1);
    }

    function clampBallSpeed() {
      var b = state.ball;
      var s = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz);
      if (s > MAX_BALL_SPEED) {
        var k = MAX_BALL_SPEED / s;
        b.vx *= k; b.vy *= k; b.vz *= k;
      }
    }

    // 玩家击球：击球点偏移决定横向落点，纵向偏移决定深浅；手势带来旋转与力量
    function doPlayerHit() {
      var b = state.ball;
      var x0 = b.x, y0 = b.y, z0 = b.z;
      var offN = clamp((b.x - state.paddle.player.x) / PLAYER_HALF, -1, 1);
      var tHit = state.timestamp;
      // 按住期间即时结算；松开后 0.18s 内触球仍按本次手势
      var gestureRecent = gActive || (gUpTime >= 0 && tHit >= gUpTime && tHit - gUpTime <= GESTURE_RELEASE_WIN);
      var gnx = gestureRecent ? gNx : 0;
      var gny = gestureRecent ? gNyTop : 0;
      var stroke = classifyStroke(gnx, gny);
      var spinTop = clamp(gny, -1, 1);
      var spinSide = clamp(gnx + motionSpin + spinInput, -1, 1);

      var timingBonus = 0, gestureBonus = 0;
      if (gestureRecent) {
        var tUp = gActive ? tHit : gUpTime;
        var winStart = Math.max(gDownTime, tUp - GESTURE_RELEASE_WIN);
        timingBonus = clamp(1 - (tHit - winStart) / SWING_WINDOW, 0, 1);
        var mag = Math.sqrt(gnx * gnx + gny * gny);
        if (mag > 1) mag = 1;
        gestureBonus = clamp(0.55 * mag + 0.45 * clamp(gHold / 0.45, 0, 1), 0, 1);
      }
      var bonus = Math.max(timingBonus, gestureBonus);
      var power = 1 + SWING_BONUS * clamp(bonus, 0, 1);

      // 落点钳在台内（留边）：横向 ±0.66，深度 [0.30, 1.25]；手势只改旋转轴与力量
      var tx = clamp(offN * 0.75, -0.66, 0.66);
      var depth = 0.85 - 0.33 * nySmooth + 0.20 * ((power - 1) / SWING_BONUS);
      var tz = clamp(-depth, -1.25, -0.30);
      solveShot(x0, y0, z0, tx, tz, SHOT_SPEED * power, spinSide, spinTop);
      b.vx = shotOut.vx; b.vy = shotOut.vy; b.vz = shotOut.vz;
      b.spin.side = spinSide;
      b.spin.top = spinTop;
      ballFlags.serve = false;
      ballFlags.bouncedOwn = false;
      ballFlags.bouncedOpp = false;
      ballFlags.netTouched = false;
      ballFlags.fault = false;
      ballFlags.crossedNet = false;
      ballFlags.errorKind = '';
      b.lastHitBy = 'player';
      state.lastStroke = stroke;
      // 松开后的手势快照只结算一拍，防止带到下一拍
      if (!gActive) {
        gUpTime = -100;
        gDx = 0; gDy = 0; gNx = 0; gNyTop = 0;
        syncGesture();
      }
      clampBallSpeed();
      bumpRally('player');
      emit('hit', { by: 'player', power: power, x: x0, y: y0, z: z0, stroke: stroke, spinSide: spinSide, spinTop: spinTop });
    }

    function doAIHit() {
      var b = state.ball;
      var x0 = b.x, y0 = b.y, z0 = b.z;
      var p = getAiParams();
      var errType = aiErrorType;
      aiErrorType = 'none';
      aiPlanned = false;
      aiTargetX = 0;
      var power = p.powerMin + rand() * (p.powerMax - p.powerMin);
      var sp = pickAiSpin(p, 1);
      var spinSide = sp.side;
      var spinTop = sp.top;
      var stroke = sp.stroke;
      var tx, tz;
      if (p.corner > 0 && rand() < p.corner) {
        // 打玩家球拍的反方向空档
        var side = state.paddle.player.x >= 0 ? -1 : 1;
        tx = side * (0.35 + rand() * 0.28);
      } else {
        tx = (rand() * 2 - 1) * p.aimSpread;
      }
      tz = 0.80 + rand() * 0.30 + (power - 1) * 0.25;
      if (errType === 'out') tx = (rand() < 0.5 ? -1 : 1) * (0.90 + rand() * 0.12);
      else tx = clamp(tx, -0.66, 0.66);
      tz = clamp(tz, 0.50, 1.25);

      if (errType === 'net') {
        // 失误下网：低平弧线压向网带，略高时形成擦网
        var tn = 0.20;
        var yNet = NET_HEIGHT - 0.07 + rand() * 0.09;
        b.vz = (0 - z0) / tn;
        b.vx = (tx - x0) / tn;
        b.vy = (yNet - y0 + 0.5 * G * tn * tn) / tn;
        spinSide = 0;
        spinTop = 0;
        stroke = 'flat';
      } else {
        solveShot(x0, y0, z0, tx, tz, SHOT_SPEED * power, spinSide, spinTop);
        b.vx = shotOut.vx; b.vy = shotOut.vy; b.vz = shotOut.vz;
      }
      b.spin.side = spinSide;
      b.spin.top = spinTop;
      ballFlags.serve = false;
      ballFlags.bouncedOwn = false;
      ballFlags.bouncedOpp = false;
      ballFlags.netTouched = false;
      ballFlags.fault = false;
      ballFlags.crossedNet = false;
      ballFlags.errorKind = '';
      b.lastHitBy = 'ai';
      clampBallSpeed();
      bumpRally('ai');
      emit('hit', { by: 'ai', power: power, x: x0, y: y0, z: z0, stroke: stroke, spinSide: spinSide, spinTop: spinTop });
    }

    // ---------- 球的物理与规则 ----------
    function handleTableBounce() {
      var b = state.ball;
      var bx = b.x;
      var bz = b.z;
      var topB = b.spin.top;
      b.y = R;
      b.vy = -b.vy * E_TABLE * (1 - TOP_BOUNCE_VY * topB);
      b.vx *= FRIC;
      b.vz *= FRIC * (1 + TOP_BOUNCE_VZ * topB);
      emit('bounce', { on: 'table', x: bx, y: 0, z: bz });

      if (ballFlags.fault) {
        awardPoint(other(b.lastHitBy), 'error', ballFlags.errorKind === 'net' ? '下网' : '失误');
        return;
      }
      var ownSide = (bz > 0) === (b.lastHitBy === 'player');

      if (ballFlags.serve) {
        if (ownSide) {
          if (!ballFlags.bouncedOwn) {
            ballFlags.bouncedOwn = true;
            return;
          }
          awardPoint(other(b.lastHitBy), 'error', '发球失误');
          return;
        }
        if (ballFlags.bouncedOpp) {
          awardPoint(b.lastHitBy, 'ace', '');
          return;
        }
        if (ballFlags.bouncedOwn) {
          ballFlags.bouncedOpp = true;
          return;
        }
        awardPoint(other(b.lastHitBy), 'error', '发球失误');
        return;
      }

      if (ownSide) {
        awardPoint(other(b.lastHitBy), 'error', '失误');
        return;
      }
      if (!ballFlags.bouncedOpp) {
        ballFlags.bouncedOpp = true;
        return;
      }
      // 对方半台二跳：击球方得分
      awardPoint(b.lastHitBy, 'winner', '');
    }

    function resolveOut() {
      var b = state.ball;
      if (ballFlags.fault) {
        awardPoint(other(b.lastHitBy), 'error', ballFlags.errorKind === 'net' ? '下网' : '失误');
        return;
      }
      if (ballFlags.bouncedOpp) {
        awardPoint(b.lastHitBy, ballFlags.serve ? 'ace' : 'winner', '');
        return;
      }
      awardPoint(other(b.lastHitBy), 'error', ballFlags.serve ? '发球失误' : '出界');
    }

    function substep(h) {
      var b = state.ball;
      var px = b.x, py = b.y, pz = b.z;
      b.vy -= (G + TOP_ACC * b.spin.top) * h;
      b.vx += b.spin.side * MAGNUS * h;
      var spDecay = Math.exp(-SPIN_DECAY * h);
      b.spin.side *= spDecay;
      b.spin.top *= spDecay;
      b.x += b.vx * h;
      b.y += b.vy * h;
      b.z += b.vz * h;

      // 过网：用插值高度判断是否触网
      if (b.lastHitBy !== 'none' && ((pz > 0 && b.z <= 0) || (pz < 0 && b.z >= 0))) {
        var denom = pz - b.z;
        var tc = denom !== 0 ? pz / denom : 0;
        var yC = py + (b.y - py) * tc;
        var xC = px + (b.x - px) * tc;
        if (Math.abs(xC) <= NET_HALF_WIDTH && yC < NET_HEIGHT + R) {
          if (yC >= NET_HEIGHT + 0.012 && !ballFlags.fault && !ballFlags.netTouched) {
            // 擦网：减速翻过，落对方台仍有效
            emit('net', {});
            emit('bounce', { on: 'net', x: xC, y: yC, z: 0 });
            ballFlags.netTouched = true;
            ballFlags.crossedNet = true;
            state.message = '擦网!';
            b.y = yC;
            b.z = pz > 0 ? -0.015 : 0.015;
            b.vz *= 0.55;
            b.vx *= 0.7;
            b.vy *= 0.6;
            b.spin.side *= 0.5;
            b.spin.top *= 0.5;
          } else {
            // 直接下网：弹回击球方一侧
            emit('net', {});
            emit('bounce', { on: 'net', x: xC, y: yC, z: 0 });
            ballFlags.netTouched = true;
            ballFlags.fault = true;
            ballFlags.errorKind = 'net';
            b.y = Math.max(yC, R);
            b.z = pz > 0 ? 0.015 : -0.015;
            b.vz = -b.vz * 0.25;
            b.vx *= 0.7;
            b.vy *= 0.6;
            b.spin.side = 0;
            b.spin.top = 0;
            return;
          }
        } else {
          ballFlags.crossedNet = true;
        }
      }

      // 落桌判定：只在球从桌面上方落下且落在台面范围内时反弹
      if (b.y <= R && py > R && b.vy < 0) {
        if (Math.abs(b.x) <= HALF_WIDTH + R && Math.abs(b.z) <= HALF_LENGTH + R) {
          handleTableBounce();
          return;
        }
      }
      // 落地
      if (b.y <= FLOOR_Y + R) {
        emit('bounce', { on: 'floor', x: b.x, y: FLOOR_Y, z: b.z });
        resolveOut();
        return;
      }
      if (Math.abs(b.z) > 2.2 || Math.abs(b.x) > 1.9 || b.y > 4) {
        resolveOut();
        return;
      }

      // 击球判定：球须先在击球方半台弹起一次
      if (b.lastHitBy === 'ai' && ballFlags.bouncedOpp && b.vz > 0) {
        if (b.z >= PLAYER_HIT_Z_MIN && b.z <= PLAYER_HIT_Z_MAX && b.y >= 0.015 && b.y <= 0.95) {
          if (Math.abs(b.x - state.paddle.player.x) <= PLAYER_REACH) {
            doPlayerHit();
            return;
          }
        }
      } else if (b.lastHitBy === 'player' && ballFlags.bouncedOpp && b.vz < 0) {
        if (b.z <= AI_HIT_Z_MAX && b.z >= AI_HIT_Z_MIN && b.y >= 0.015 && b.y <= 0.95) {
          if (aiPlanned && aiErrorType !== 'miss' && Math.abs(b.x - state.paddle.ai.x) <= AI_REACH) {
            doAIHit();
            return;
          }
        }
      }
    }

    function stepBall(dt) {
      var n = Math.max(1, Math.ceil(dt * 120));
      var h = dt / n;
      for (var i = 0; i < n; i++) {
        if (state.phase !== 'rally') break;
        substep(h);
      }
    }

    // ---------- AI ----------
    // 从当前球状态推演到 zPlane 处（含落桌反弹、旋转衰减）的横向位置
    function predictXAtZ(zPlane) {
      var b = state.ball;
      var x = b.x, y = b.y, z = b.z;
      var vx = b.vx, vy = b.vy, vz = b.vz;
      var spinSide = b.spin.side, spinTop = b.spin.top;
      var dt = 1 / 120;
      var bounced = !!ballFlags.bouncedOpp;
      var dir = vz < 0 ? -1 : 1;
      for (var i = 0; i < 480; i++) {
        vy -= (G + TOP_ACC * spinTop) * dt;
        vx += spinSide * MAGNUS * dt;
        var sd = Math.exp(-SPIN_DECAY * dt);
        spinSide *= sd;
        spinTop *= sd;
        x += vx * dt;
        y += vy * dt;
        z += vz * dt;
        if (y <= R && vy < 0 && Math.abs(x) <= HALF_WIDTH + R && Math.abs(z) <= HALF_LENGTH + R) {
          y = R;
          vy = -vy * E_TABLE * (1 - TOP_BOUNCE_VY * spinTop);
          vx *= FRIC;
          vz *= FRIC * (1 + TOP_BOUNCE_VZ * spinTop);
          bounced = true;
        }
        if (bounced && ((dir < 0 && z <= zPlane) || (dir > 0 && z >= zPlane))) {
          pred.x = x;
          pred.ok = true;
          return pred;
        }
        if (y < FLOOR_Y || z < -3 || z > 3) break;
      }
      pred.x = 0;
      pred.ok = false;
      return pred;
    }

    function updateAI(dt) {
      var p = getAiParams();
      var b = state.ball;
      if (state.phase === 'rally') {
        if (b.lastHitBy === 'player') {
          if (aiTrackVersion !== shotVersion) {
            aiTrackVersion = shotVersion;
            aiReactTimer = p.react;
            aiPlanned = false;
            aiErrorType = 'none';
            aiTargetX = state.paddle.ai.x;
          }
          if (!aiPlanned) {
            aiReactTimer -= dt;
            if (aiReactTimer <= 0) {
              var res = predictXAtZ(AI_HIT_Z_MAX + 0.02);
              if (res.ok) {
                var speed = Math.sqrt(b.vx * b.vx + b.vz * b.vz);
                var sf = clamp(speed / 3.0, 0.7, 1.5);
                var r = rand();
                var mistake = p.mistake * sf;
                var shank = p.shank * sf;
                if (r < mistake) aiErrorType = 'miss';
                else if (r < mistake + shank) aiErrorType = rand() < 0.5 ? 'net' : 'out';
                else aiErrorType = 'none';
                var err = (rand() * 2 - 1) * p.errX;
                aiTargetX = res.x + err;
                if (aiErrorType === 'miss') aiTargetX = res.x + (res.x >= 0 ? 0.95 : -0.95);
                aiTargetX = clamp(aiTargetX, -1.05, 1.05);
              } else {
                aiTargetX = 0;
              }
              aiPlanned = true;
            }
          }
        } else {
          aiTargetX = 0;
          aiPlanned = false;
          aiErrorType = 'none';
        }
      } else {
        aiTargetX = 0;
        aiPlanned = false;
        aiErrorType = 'none';
      }
      // 指数趋近 + 限速：移动平滑且不同难度速度可读
      var delta = aiTargetX - state.paddle.ai.x;
      var step = delta * (1 - Math.exp(-p.k * dt));
      var maxStep = p.speed * dt;
      if (step > maxStep) step = maxStep;
      else if (step < -maxStep) step = -maxStep;
      state.paddle.ai.x = clamp(state.paddle.ai.x + step, -0.88, 0.88);
    }

    // ---------- 输入与球拍 ----------
    function updatePaddles(dt) {
      var a = 1 - Math.exp(-PADDLE_SMOOTH * dt);
      var tx = targetNx * 0.85;
      var oldX = state.paddle.player.x;
      state.paddle.player.x += (tx - state.paddle.player.x) * a;
      state.paddle.player.x = clamp(state.paddle.player.x, -0.88, 0.88);
      // 鼠标/键盘横移速度推导侧旋，指数平滑避免抖动
      var pvx = dt > 0 ? (state.paddle.player.x - oldX) / dt : 0;
      var targetMotion = clamp(pvx / 4.0, -1, 1);
      motionSpin += (targetMotion - motionSpin) * (1 - Math.exp(-14 * dt));
      nySmooth += (targetNy - nySmooth) * a;
      state.paddle.player.z = PLAYER_Z;
      state.paddle.ai.z = AI_Z;
    }

    function handleKeys(dt) {
      var axis = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
      if (axis !== 0) {
        targetNx = clamp(targetNx + axis * dt * 2.4, -1, 1);
        spinInput = axis;
        keySpin = true;
      } else if (keySpin) {
        spinInput = 0;
        keySpin = false;
      }
      var va = (keys.down ? 1 : 0) - (keys.up ? 1 : 0);
      if (va !== 0) targetNy = clamp(targetNy + va * dt * 2.4, -1, 1);
    }

    function setPaddleTarget(nx) {
      if (typeof nx === 'number' && isFinite(nx)) targetNx = clamp(nx, -1, 1);
    }

    function setPaddleY(ny) {
      if (typeof ny === 'number' && isFinite(ny)) targetNy = clamp(ny, -1, 1);
    }

    function getPaddleTarget() { return targetNx; }
    function getPaddleY() { return targetNy; }

    function setSpinInput(s) {
      if (typeof s === 'number' && isFinite(s)) spinInput = clamp(s, -1, 1);
    }

    // 鼠标/触摸：按下开始手势，拖动更新向量，松开结束（发球在松开时按手势结算）
    function setSwing(active) {
      if (active) {
        if (state.paused) return;
        if (!gActive) {
          gActive = true;
          gDownTime = state.timestamp;
          gUpTime = -100;
          gDx = 0; gDy = 0; gNx = 0; gNyTop = 0; gHold = 0;
          syncGesture();
        }
      } else {
        if (!gActive) return;
        gActive = false;
        gUpTime = state.timestamp;
        syncGesture();
        if (state.screen === 'match' && !state.paused && state.phase === 'serveReady' && state.server === 'player') {
          pendingServeNx = gNx;
          pendingServeNy = gNyTop;
          beginServeToss();
        }
      }
    }

    function setSwingVector(dx, dy) {
      if (state.paused) return;
      var vx = (typeof dx === 'number' && isFinite(dx)) ? dx : 0;
      var vy = (typeof dy === 'number' && isFinite(dy)) ? dy : 0;
      gDx = vx;
      gDy = vy;
      gNx = clamp(vx / GESTURE_NORM, -1, 1);
      gNyTop = clamp(-vy / GESTURE_NORM, -1, 1);
      syncGesture();
    }

    function setKey(action, down) {
      down = !!down;
      if (action === 'left' || action === 'right' || action === 'up' || action === 'down') {
        keys[action] = down;
        return;
      }
      if (action === 'swing') {
        setSwing(down);
        return;
      }
      if (!down) return;
      if (action === 'pause') togglePause();
      else if (action === 'confirm') confirm();
    }

    function startServe() {
      if (state.screen !== 'match' || state.paused) return;
      if (state.phase !== 'serveReady' || state.server !== 'player') return;
      // 立即平击发球（空格/键盘）
      pendingServeNx = 0;
      pendingServeNy = 0;
      beginServeToss();
    }

    function updateTrail(dt) {
      var b = state.ball;
      if (!b.active || state.phase !== 'rally') return;
      trailTimer += dt;
      if (trailTimer < 0.016) return;
      trailTimer = 0;
      var t = b.trail.pop();
      if (!t) return;
      t.x = b.x; t.y = b.y; t.z = b.z;
      b.trail.unshift(t);
    }

    // point 展示期：球不再判罚，只做视觉下落/落地
    function stepPointBall(dt) {
      var b = state.ball;
      b.vy -= G * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.z += b.vz * dt;
      if (Math.abs(b.z) > 3.0 || Math.abs(b.x) > 2.0) {
        b.vx = 0; b.vz = 0;
      }
      if (b.y < FLOOR_Y + R) {
        b.y = FLOOR_Y + R;
        b.vy = -b.vy * 0.45;
        b.vx *= 0.7;
        b.vz *= 0.7;
      }
    }

    // ---------- 主步进 ----------
    function update(dt) {
      if (!(dt > 0)) dt = 0;
      if (dt > 0.1) dt = 0.1;
      if (state.paused) return;
      state.timestamp += dt;
      if (state.screen !== 'match') return;

      handleKeys(dt);
      if (gActive) {
        gHold += dt;
        state.gesture.hold = gHold;
      }
      updatePaddles(dt);
      updateAI(dt);

      if (state.phase === 'serveReady') {
        var isPlayer = state.server === 'player';
        var b = state.ball;
        var bx = isPlayer ? clamp(state.paddle.player.x, -0.55, 0.55) : clamp(state.paddle.ai.x, -0.4, 0.4);
        b.x = bx; b.y = 0.34; b.z = isPlayer ? 1.42 : -1.42;
        b.vx = 0; b.vy = 0; b.vz = 0;
        if (!isPlayer) {
          var p = getAiParams();
          aiServeTimer += dt;
          if (aiServeTimer >= p.serveDelay) beginServeToss();
        }
      } else if (state.phase === 'serveToss') {
        updateServeToss(dt);
      } else if (state.phase === 'rally') {
        stepBall(dt);
        if (state.phase === 'rally') {
          rallyTime += dt;
          if (rallyTime > 12) resolveOut();
        }
      } else if (state.phase === 'point') {
        stepPointBall(dt);
        pointTimer -= dt;
        if (pointTimer <= 0) afterPoint();
      } else if (state.phase === 'gameOver') {
        gameTimer -= dt;
        if (gameTimer <= 0) afterGameOver();
      }
      updateTrail(dt);
    }

    var game = {
      state: state,
      update: update,
      drainEvents: function () {
        if (events.length === 0) return events;
        var out = events;
        events = [];
        return out;
      },
      setPaddleTarget: setPaddleTarget,
      setPaddleY: setPaddleY,
      setSwing: setSwing,
      setSwingVector: setSwingVector,
      setSpinInput: setSpinInput,
      setKey: setKey,
      startGame: startGame,
      startServe: startServe,
      confirm: confirm,
      toMenu: toMenu,
      togglePause: togglePause,
      setDifficulty: setDifficulty,
      getPaddleTarget: getPaddleTarget,
      getPaddleY: getPaddleY
    };
    return game;
  }

  var api = { createGame: createGame, CONST: CONST };
  if (typeof window !== 'undefined') window.PPCore = api;
  if (typeof globalThis !== 'undefined') globalThis.PPCore = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
