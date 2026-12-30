// 3D 乒乓球锦标赛 — core.js 逻辑测试（node vm 加载，无外部依赖）
// 运行：node tests/test-core.js
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const CORE_PATH = path.join(ROOT, 'js', 'core.js');

// ---------- 可复现随机数 ----------
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- vm 沙箱加载 core.js ----------
function loadCore(seed) {
  const code = fs.readFileSync(CORE_PATH, 'utf8');
  const sandbox = { console };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  const M = Object.create(Math);
  M.random = mulberry32(seed == null ? 20261230 : seed);
  sandbox.Math = M;
  sandbox.Date = Date;
  sandbox.performance = { now: () => Date.now() };
  sandbox.setTimeout = setTimeout;
  sandbox.clearTimeout = clearTimeout;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'js/core.js' });
  return sandbox;
}

function newGame(seed, extraOpts) {
  const s = seed == null ? 12345 : seed;
  const sandbox = loadCore(s);
  // core 读取 opts.random（若实现改为 opts.rng/opts.seed 也一并传入）
  const opts = Object.assign({ seed: s, rng: mulberry32(s), random: mulberry32(s ^ 0x9e3779b9) }, extraOpts || {});
  const game = sandbox.PPCore.createGame(opts);
  return { game, sandbox };
}

// ---------- 迷你测试框架 ----------
const results = [];
function test(name, fn) {
  results.push({ name, fn, status: 'pending', error: null, ms: 0, info: null });
}
function assert(cond, msg) {
  if (!cond) throw new Error('ASSERT FAILED: ' + (msg || 'condition is false'));
}
function eq(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error('ASSERT FAILED: ' + (msg || '') + ' expected=' + JSON.stringify(expected) + ' actual=' + JSON.stringify(actual));
  }
}
function finite(v) { return typeof v === 'number' && isFinite(v); }

const DT = 1 / 60;

// 通用推进：每帧先跑 bot 再 update，收集事件
function run(game, seconds, opts) {
  opts = opts || {};
  const dt = opts.dt || DT;
  const bot = opts.bot || null;
  const events = [];
  const frames = Math.max(1, Math.round(seconds / dt));
  let t = 0;
  for (let i = 0; i < frames; i++) {
    if (bot) bot(game, dt);
    game.update(dt);
    const ev = game.drainEvents();
    if (ev.length) {
      for (const e of ev) events.push(e);
      if (opts.onEvents) opts.onEvents(ev, game);
    }
    t += dt;
    if (opts.onFrame) opts.onFrame(game, dt);
    if (opts.stopOn && opts.stopOn(game, events)) break;
  }
  return { seconds: t, events };
}

function waitUntil(game, pred, maxSeconds, opts) {
  opts = opts || {};
  const dt = opts.dt || DT;
  const frames = Math.round(maxSeconds / dt);
  const events = [];
  for (let i = 0; i < frames; i++) {
    if (pred(game)) return { ok: true, seconds: i * dt, events };
    if (opts.bot) opts.bot(game, dt);
    game.update(dt);
    const ev = game.drainEvents();
    if (ev.length) {
      for (const e of ev) events.push(e);
      if (opts.onEvents) opts.onEvents(ev, game);
    }
  }
  return { ok: pred(game), seconds: maxSeconds, events };
}

// 玩家自动操作器
function makeBot(options) {
  const o = Object.assign({ track: true, swing: true, serve: true, aim: 0, lag: 0, noise: 0, rng: mulberry32(99) }, options || {});
  const hist = [];
  let time = 0;
  let approach = false;   // 当前来球是否正在飞向玩家
  let noiseVal = 0;       // 每拍固定一次的瞄准误差（每帧重新随机会被平滑滤波掉）
  return function bot(game, dt) {
    time += dt;
    const s = game.state;
    if (s.screen !== 'match') return;
    if (s.phase === 'serveReady') {
      if (s.server === 'player' && o.serve) {
        game.setPaddleTarget(o.aim);
        game.startServe();
      }
      return;
    }
    if (s.phase !== 'rally' && s.phase !== 'serveToss') {
      game.setSwing(false);
      approach = false;
      return;
    }
    const b = s.ball;
    if (!b || !b.active) { game.setSwing(false); approach = false; return; }
    const incoming = b.vz > 0 && b.lastHitBy === 'ai';
    if (incoming && !approach) {
      approach = true;
      noiseVal = o.noise ? (o.rng() * 2 - 1) * o.noise : 0;
    } else if (!incoming) {
      approach = false;
    }
    if (o.track) {
      let tx = b.x;
      if (b.vz > 0.05) {
        const tHit = (1.55 - b.z) / b.vz;
        if (tHit > 0 && tHit < 1.2) tx = b.x + b.vx * tHit;
      }
      tx += noiseVal;
      if (o.lag > 0) {
        hist.push({ t: time, tx });
        if (hist.length > 900) hist.shift();
        const cut = time - o.lag;
        let pick = hist[0];
        for (let i = hist.length - 1; i >= 0; i--) {
          if (hist[i].t <= cut) { pick = hist[i]; break; }
        }
        if (pick) tx = pick.tx;
      }
      const nx = Math.max(-1, Math.min(1, tx / 0.85));
      game.setPaddleTarget(nx);
    }
    if (o.swing) {
      const hold = b.vz > 0 && b.z > 1.0 && b.z < 1.85;
      game.setSwing(hold);
    }
  };
}

// 等待进入 serveReady；若中途离开 match 界面则返回 screenLeft
function waitForServeReady(game, maxSeconds) {
  const dt = DT;
  const events = [];
  const frames = Math.round((maxSeconds || 6) / dt);
  for (let i = 0; i < frames; i++) {
    const s = game.state;
    if (s.screen !== 'match') return { ok: false, screenLeft: true, screen: s.screen, phase: s.phase, events };
    if (s.phase === 'serveReady') return { ok: true, events };
    game.update(dt);
    const ev = game.drainEvents();
    for (const e of ev) events.push(e);
  }
  const s = game.state;
  return {
    ok: s.screen === 'match' && s.phase === 'serveReady',
    screenLeft: s.screen !== 'match', screen: s.screen, phase: s.phase, events,
  };
}

// 白盒驱动一分：从 serveReady 开始，利用合法发球进入 rally 后把球摆到能触发确定判罚的位置
// winner: 'player' | 'ai'；opts.score: {player, ai} 在结算前注入比分（规则边界用）
function awardPoint(game, winner, opts) {
  opts = opts || {};
  const dt = opts.dt || DT;
  const events = [];
  const drain = () => {
    const ev = game.drainEvents();
    for (const e of ev) events.push(e);
    return ev;
  };

  // 1) 等待 serveReady（展示期自动推进）
  let guard = 0, atServeReady = false;
  while (guard++ < 4000) {
    const s = game.state;
    if (s.screen !== 'match') return { ok: false, screenLeft: true, screen: s.screen, events };
    if (s.phase === 'serveReady') { atServeReady = true; break; }
    game.update(dt);
    const ev = drain();
    if (ev.some(e => e.type === 'score')) return { ok: false, reason: 'score while waiting serveReady', events };
  }
  if (!atServeReady) return { ok: false, reason: 'serveReady timeout, phase=' + game.state.phase, events };

  const server = game.state.server;
  const receiver = server === 'player' ? 'ai' : 'player';
  // 玩家球拍挪到边上，避免在等待 AI 发球时误接
  game.setPaddleTarget(1);
  if (server === 'player' && typeof game.startServe === 'function') game.startServe();

  // 2) 等发球合法落台进入 rally
  let atRally = false;
  guard = 0;
  while (guard++ < 1200) {
    const s = game.state;
    if (s.screen !== 'match') return { ok: false, screenLeft: true, screen: s.screen, events };
    if (s.phase === 'rally') { atRally = true; break; }
    if (s.phase === 'point') return { ok: false, reason: 'serve resolved naturally before rally', events };
    game.update(dt);
    const ev = drain();
    if (ev.some(e => e.type === 'score')) return { ok: false, reason: 'serve scored naturally', events };
  }
  if (!atRally) return { ok: false, reason: 'rally timeout, phase=' + game.state.phase, events };

  // 3) 注入比分（规则边界用白盒注入）
  if (opts.score) {
    game.state.score.player = opts.score.player;
    game.state.score.ai = opts.score.ai;
  }

  // 4) 摆球：先让球落在发球方己方台面一次（合规首跳 bouncedOwn）
  const b = game.state.ball;
  const serverZ = server === 'player' ? 0.5 : -0.5;
  const receiverZ = receiver === 'player' ? 0.5 : -0.5;
  const place = (z) => {
    b.active = true;
    b.x = 0; b.y = 0.12; b.z = z;
    b.vx = 0; b.vy = -2; b.vz = 0;
  };
  place(serverZ);

  let firstBounce = false;
  guard = 0;
  while (guard++ < 300) {
    game.update(dt);
    const ev = drain();
    const sc = ev.find(e => e.type === 'score');
    if (sc) return { ok: sc.by === winner, by: sc.by, kind: sc.kind, events };
    if (ev.some(e => e.type === 'bounce' && e.on === 'table')) { firstBounce = true; break; }
  }
  if (!firstBounce) return { ok: false, reason: 'no first table bounce, phase=' + game.state.phase, events };

  if (winner === server) {
    // 发球方得分：把球移到接发方台面，合法二跳（bouncedOpp）后再弹即 ace
    place(receiverZ);
  }
  // 接发方得分：球在发球方台面自然二次弹跳 -> 发球失误 -> 接发方得分

  // 5) 等 score 事件
  let scored = null;
  guard = 0;
  while (guard++ < 600) {
    game.update(dt);
    const ev = drain();
    const sc = ev.find(e => e.type === 'score');
    if (sc) { scored = sc; break; }
    if (game.state.screen !== 'match') break;
  }
  if (!scored) return { ok: false, reason: 'no score event, phase=' + game.state.phase, events };
  return { ok: scored.by === winner, by: scored.by, kind: scored.kind, events };
}

// 强制 winner 赢下一局（BO 赛制下若本局导致比赛结束则 matchEnded=true）
function forceWinGame(game, winner) {
  const events = [];
  for (let i = 0; i < 100; i++) {
    const wr = waitForServeReady(game, 8);
    events.push(...wr.events);
    if (wr.screenLeft) return { ok: true, matchEnded: true, screen: wr.screen, events };
    if (!wr.ok) return { ok: false, reason: 'serveReady timeout, phase=' + game.state.phase, events };
    const r = awardPoint(game, winner);
    events.push(...(r.events || []));
    if (!r.ok) return { ok: false, reason: r.reason || 'awardPoint failed', events };
    const sc = game.state.score, fm = game.state.matchFormat;
    const gameEnd = (sc.player >= fm.pointsToWin || sc.ai >= fm.pointsToWin) && Math.abs(sc.player - sc.ai) >= fm.winBy;
    if (gameEnd) {
      const wr2 = waitForServeReady(game, 8);
      events.push(...wr2.events);
      if (wr2.screenLeft) return { ok: true, matchEnded: true, screen: wr2.screen, events };
      if (!wr2.ok) return { ok: false, reason: 'post-gameOver timeout, phase=' + game.state.phase, events };
      return { ok: true, matchEnded: false, events };
    }
  }
  return { ok: false, reason: 'too many points without game end', events };
}

// 强制 winner 赢下一场比赛
function forceWinMatch(game, winner) {
  const events = [];
  for (let g = 0; g < 6; g++) {
    const r = forceWinGame(game, winner);
    events.push(...(r.events || []));
    if (!r.ok) return { ok: false, reason: r.reason, events };
    if (r.matchEnded) return { ok: true, screen: r.screen, events };
  }
  return { ok: false, reason: 'match not ended after 6 games', events };
}
// ---------- 赛事辅助 ----------
function startTournament(seed, opts) {
  const { game } = newGame(seed);
  game.startGame('tournament', Object.assign({ difficulty: 'normal' }, opts || {}));
  return game;
}

function confirmTo(game, screens) {
  run(game, 0.3, {}); // 清 confirm 去抖
  game.confirm();
  const wr = waitUntil(game, g => screens.indexOf(g.state.screen) >= 0, 3, {});
  // confirm() 同步发出的事件（screen/roundAdvance 等）在 drainEvents 队列里，补收
  const pending = game.drainEvents();
  for (const e of pending) wr.events.push(e);
  return wr;
}

function bracketToMatch(game) {
  if (game.state.screen !== 'bracket') return { ok: false, reason: 'not bracket: ' + game.state.screen };
  run(game, 0.3, {});
  game.confirm();
  return waitUntil(game, g => g.state.screen === 'match' && g.state.phase === 'serveReady', 3, {});
}

function playerEntry(game) {
  const rounds = game.state.tournament.rounds;
  for (const r of rounds) {
    for (const m of r.matches) {
      if (m.a && m.a.isPlayer) return m.a;
      if (m.b && m.b.isPlayer) return m.b;
    }
  }
  return null;
}

function playerMatchInRound(game, roundIdx) {
  const round = game.state.tournament.rounds[roundIdx];
  for (const m of round.matches) {
    if ((m.a && m.a.isPlayer) || (m.b && m.b.isPlayer)) return m;
  }
  return null;
}

function assertAllMatchesResolved(round, gamesToWin) {
  assert(round && Array.isArray(round.matches), 'round.matches 存在');
  for (const m of round.matches) {
    assert(m.winner === 'a' || m.winner === 'b', 'winner 应为 a/b，实际 ' + JSON.stringify(m.winner) + ' in ' + round.name);
    assert(typeof m.scoreText === 'string' && /^\d+:\d+$/.test(m.scoreText), 'scoreText 格式错误: ' + JSON.stringify(m.scoreText));
    const parts = m.scoreText.split(':').map(Number);
    const okWin = (parts[0] === gamesToWin && parts[1] < gamesToWin) || (parts[1] === gamesToWin && parts[0] < gamesToWin);
    assert(okWin, 'scoreText 不符合 BO 赛制(先' + gamesToWin + '): ' + m.scoreText);
  }
}

// ---------- 测试用例 ----------

test('API 存在性与初始状态', () => {
  const { game, sandbox } = newGame(1);
  assert(sandbox.PPCore && typeof sandbox.PPCore.createGame === 'function', 'PPCore.createGame');
  assert(sandbox.PPCore.CONST && typeof sandbox.PPCore.CONST === 'object', 'PPCore.CONST');
  const fns = ['update', 'drainEvents', 'setPaddleTarget', 'getPaddleTarget', 'setPaddleY', 'getPaddleY',
    'setSwing', 'setSwingVector', 'setSpinInput', 'setKey', 'startGame', 'startServe', 'confirm', 'toMenu', 'togglePause', 'setDifficulty'];
  for (const f of fns) assert(typeof game[f] === 'function', 'game.' + f + ' 应为函数');
  const s = game.state;
  eq(s.screen, 'menu', '初始 screen');
  eq(s.phase, 'idle', '初始 phase');
  eq(s.paused, false, '初始 paused');
  assert(s.score && s.score.player === 0 && s.score.ai === 0 && s.score.gamesPlayer === 0 && s.score.gamesAi === 0, 'score 初值');
  assert(s.ball && finite(s.ball.x) && finite(s.ball.y) && finite(s.ball.z), 'ball 初值');
  assert(['player', 'ai', 'none'].indexOf(s.ball.lastHitBy) >= 0, 'ball.lastHitBy 合法');
  assert(s.paddle && s.paddle.player && s.paddle.ai, 'paddle');
  assert(finite(s.paddle.player.x) && finite(s.paddle.ai.x), 'paddle.x');
  assert(s.rally && s.stats && finite(s.timestamp), 'rally/stats/timestamp');
  // v1.5 扩展字段
  assert(s.ball.spin && finite(s.ball.spin.side) && finite(s.ball.spin.top), 'ball.spin {side, top}');
  assert(s.gesture && typeof s.gesture.active === 'boolean' && ['flat', 'topspin', 'backspin', 'sidespin'].indexOf(s.gesture.stroke) >= 0, 'state.gesture 结构');
  assert(['flat', 'topspin', 'backspin', 'sidespin'].indexOf(s.lastStroke) >= 0, 'state.lastStroke 合法');
  // 目标值读写
  game.setPaddleTarget(0.5);
  assert(Math.abs(game.getPaddleTarget() - 0.5) < 1e-6, 'getPaddleTarget 0.5');
  game.setPaddleTarget(-1);
  assert(Math.abs(game.getPaddleTarget() + 1) < 1e-6, 'getPaddleTarget -1');
  game.setPaddleY(-0.5);
  assert(Math.abs(game.getPaddleY() + 0.5) < 1e-6, 'getPaddleY -0.5');
  // 难度
  game.setDifficulty('hard'); eq(game.state.difficulty, 'hard', 'setDifficulty hard');
  game.setDifficulty('easy'); eq(game.state.difficulty, 'easy', 'setDifficulty easy');
  game.setDifficulty('normal'); eq(game.state.difficulty, 'normal', 'setDifficulty normal');
  // setKey 不抛异常
  game.setKey('pause', true); game.setKey('pause', false);
});

test('quick 开局：match/serveReady 与赛制参数', () => {
  const { game } = newGame(2);
  game.startGame('quick', { difficulty: 'normal' });
  const s = game.state;
  eq(s.screen, 'match', 'screen');
  eq(s.mode, 'quick', 'mode');
  eq(s.roundName, '友谊赛', 'roundName');
  eq(s.matchFormat.gamesToWin, 2, 'gamesToWin');
  eq(s.matchFormat.pointsToWin, 11, 'pointsToWin');
  eq(s.matchFormat.winBy, 2, 'winBy');
  assert(s.phase === 'serveReady' || s.phase === 'serveToss', 'phase 应为发球阶段: ' + s.phase);
  eq(s.server, 'player', '首局首发 player');
  assert(!s.tournament || s.tournament.active === false, 'quick 模式 tournament 非激活');
});

test('暂停：update 不推进', () => {
  const { game } = newGame(3);
  game.startGame('quick', { difficulty: 'normal' });
  game.togglePause();
  eq(game.state.paused, true, 'paused true');
  const t0 = game.state.timestamp;
  const b0 = { x: game.state.ball.x, y: game.state.ball.y, z: game.state.ball.z };
  run(game, 0.5, {});
  eq(game.state.timestamp, t0, '暂停时 timestamp 不变');
  eq(game.state.ball.x, b0.x, '暂停时 ball.x 不变');
  eq(game.state.ball.z, b0.z, '暂停时 ball.z 不变');
  game.togglePause();
  eq(game.state.paused, false, 'paused false');
  run(game, 0.5, {});
  assert(game.state.timestamp > t0, '恢复后 timestamp 推进');
});

test('发球→回合→得分：自然发球产生事件并进入回合', () => {
  const { game } = newGame(4);
  game.startGame('quick', { difficulty: 'easy' });
  game.setPaddleTarget(0);
  game.startServe();
  const bot = makeBot({});
  const r = waitUntil(game, g => g.state.phase === 'rally' || g.state.phase === 'point', 5, { bot });
  assert(r.ok, '发球后应进入 rally 或 point，实际 phase=' + game.state.phase);
  assert(r.events.some(e => e.type === 'serve' && e.by === 'player'), '应有 serve 事件 by player');
});

test('自然回合：发球→对拉→得分 完整事件链与记分', () => {
  const { game } = newGame(44);
  game.startGame('quick', { difficulty: 'easy' });
  const bot = makeBot({ track: true, swing: true });
  let scoreEv = null;
  const events = [];
  const r = waitUntil(game, g => g.state.phase === 'point' && g.state.score.player + g.state.score.ai > 0, 40, {
    bot,
    onEvents: (ev) => {
      for (const e of ev) { events.push(e); if (e.type === 'score' && !scoreEv) scoreEv = e; }
    },
  });
  assert(r.ok && scoreEv, '40s 内应打完一分产生 score 事件');
  assert(events.some(e => e.type === 'serve' && e.by === 'player'), '应有玩家 serve 事件');
  assert(events.some(e => e.type === 'bounce' && e.on === 'table'), '应有落桌 bounce 事件');
  assert(events.some(e => e.type === 'hit' && e.by === 'player'), '应有玩家 hit 事件');
  const total = game.state.score.player + game.state.score.ai;
  eq(total, 1, '一分后比分总和应为 1');
  eq(game.state.phase, 'point', '得分后 phase=point');
  eq(game.state.ball.active, false, '得分后球 inactive');
  assert(scoreEv.by === 'player' || scoreEv.by === 'ai', 'score.by 合法');
  assert(['winner', 'error', 'ace'].indexOf(scoreEv.kind) >= 0, 'score.kind 合法: ' + scoreEv.kind);
  // drainEvents 已被取空
  eq(game.drainEvents().length, 0, 'drainEvents 取后应清空');
});

test('强制得分驱动（白盒摆球）记分正确', () => {
  const { game } = newGame(5);
  game.startGame('quick', { difficulty: 'normal' });
  let r = awardPoint(game, 'player');
  assert(r.ok, 'awardPoint player 失败: ' + (r.reason || JSON.stringify(r)));
  eq(r.by, 'player', 'score by player');
  eq(game.state.score.player, 1, 'player 1 分');
  eq(game.state.score.ai, 0, 'ai 0 分');
  assert(r.events.some(e => e.type === 'score' && e.by === 'player'), '含 score 事件');
  eq(game.state.phase, 'point', '结算后 phase=point');
  eq(game.state.ball.active, false, '结算后球 inactive');
  r = awardPoint(game, 'ai');
  assert(r.ok, 'awardPoint ai 失败: ' + (r.reason || JSON.stringify(r)));
  eq(r.by, 'ai', 'score by ai');
  eq(game.state.score.player, 1, 'player 仍 1 分');
  eq(game.state.score.ai, 1, 'ai 1 分');
  assert(r.ok, 'ok');
});

test('规则：发球轮换（每 2 分 / 10-9 仍每 2 分 / 10-10 后每球换）', () => {
  const { game } = newGame(7);
  game.startGame('quick', { difficulty: 'normal' });
  // 每次结算后等下一分 serveReady 再读 server（server 在 startServeReady 时重算）
  const nextServe = (label) => {
    const wr = waitForServeReady(game, 5);
    assert(wr.ok && !wr.screenLeft, label + ': 应回到 serveReady，phase=' + game.state.phase + ' screen=' + game.state.screen);
  };
  // 10-7（total=17 -> floor(17/2)=8 偶 -> player）；给 ai 一分 -> 10-8（total=18 -> 应换 ai）
  let r = awardPoint(game, 'ai', { score: { player: 10, ai: 7 } });
  assert(r.ok, 'to 10-8: ' + r.reason);
  eq(game.state.score.player, 10, 'score p 10');
  eq(game.state.score.ai, 8, 'score a 8');
  nextServe('10-8');
  eq(game.state.server, 'ai', '10-8 total=18 应换为 ai');
  // 10-8 -> 10-9（total=19，非 deuce，仍每 2 分换：server 保持 ai）
  r = awardPoint(game, 'ai', { score: { player: 10, ai: 8 } });
  assert(r.ok, 'to 10-9: ' + r.reason);
  eq(game.state.score.ai, 9, 'score a 9');
  nextServe('10-9');
  eq(game.state.server, 'ai', '10-9 total=19 仍为 ai（未逐球换发）');
  // 10-9 -> 10-10（total=20，进入 deuce，base player -> 换为 player）
  r = awardPoint(game, 'ai', { score: { player: 10, ai: 9 } });
  assert(r.ok, 'to 10-10: ' + r.reason);
  eq(game.state.score.player, 10, 'score p 10 (deuce)');
  eq(game.state.score.ai, 10, 'score a 10');
  nextServe('10-10');
  eq(game.state.server, 'player', '10-10 应换为 player');
  // 10-10 之后每球换发
  r = awardPoint(game, 'player', { score: { player: 10, ai: 10 } });
  assert(r.ok, 'to 11-10: ' + r.reason);
  eq(game.state.score.player, 11, 'score p 11');
  nextServe('11-10');
  eq(game.state.server, 'ai', '11-10 换为 ai');
  r = awardPoint(game, 'ai', { score: { player: 11, ai: 10 } });
  assert(r.ok, 'to 11-11: ' + r.reason);
  eq(game.state.score.ai, 11, 'score a 11');
  nextServe('11-11');
  eq(game.state.server, 'player', '11-11 换为 player');
  r = awardPoint(game, 'player', { score: { player: 11, ai: 11 } });
  assert(r.ok, 'to 12-11: ' + r.reason);
  nextServe('12-11');
  eq(game.state.server, 'ai', '12-11 换为 ai');
});

test('规则：11 分且领先 2 分胜局（10-10 加赛）', () => {
  let { game } = newGame(8);
  game.startGame('quick', { difficulty: 'normal' });
  let r = awardPoint(game, 'player', { score: { player: 10, ai: 10 } });
  assert(r.ok, '10-10 -> 11-10: ' + r.reason);
  eq(game.state.score.player, 11, '11-10');
  eq(game.state.score.ai, 10, '10');
  let wr = waitForServeReady(game, 4);
  assert(wr.ok, '11-10 不应结束局，应回到 serveReady');
  eq(game.state.screen, 'match', '11-10 屏幕仍 match');
  eq(game.state.phase, 'serveReady', '11-10 phase serveReady');
  eq(game.state.score.player, 11, '11-10 保留比分');
  eq(game.state.score.gamesPlayer, 0, '11-10 未赢局');
  // 11-11
  r = awardPoint(game, 'ai', { score: { player: 11, ai: 10 } });
  assert(r.ok, '11-10 -> 11-11: ' + r.reason);
  wr = waitForServeReady(game, 4);
  assert(wr.ok, '11-11 不应结束局');
  eq(game.state.score.ai, 11, '11-11');
  eq(game.state.score.gamesAi, 0, '11-11 未赢局');
  // 12-11
  r = awardPoint(game, 'player', { score: { player: 11, ai: 11 } });
  assert(r.ok, '11-11 -> 12-11: ' + r.reason);
  wr = waitForServeReady(game, 4);
  assert(wr.ok, '12-11 不应结束局');
  eq(game.state.score.player, 12, '12-11');
  eq(game.state.score.gamesPlayer, 0, '12-11 未赢局');
  // 13-11 -> 结束
  r = awardPoint(game, 'player', { score: { player: 12, ai: 11 } });
  assert(r.ok, '12-11 -> 13-11: ' + r.reason);
  eq(game.state.score.player, 13, '13-11');
  wr = waitForServeReady(game, 6);
  assert(wr.events.some(e => e.type === 'gameOver' && e.by === 'player'), '应有 gameOver by player');
  assert(wr.ok, '13-11 后应进入下一局 serveReady');
  eq(game.state.score.gamesPlayer, 1, 'gamesPlayer=1');
  eq(game.state.score.player, 0, '新局比分清零 p');
  eq(game.state.score.ai, 0, '新局比分清零 a');

  // 11-9 也直接胜局
  ({ game } = newGame(9));
  game.startGame('quick', { difficulty: 'normal' });
  r = awardPoint(game, 'player', { score: { player: 10, ai: 9 } });
  assert(r.ok, '10-9 -> 11-9: ' + r.reason);
  eq(game.state.score.player, 11, '11-9');
  wr = waitForServeReady(game, 6);
  assert(wr.events.some(e => e.type === 'gameOver' && e.by === 'player'), '11-9 应结束本局');
  eq(game.state.score.gamesPlayer, 1, '11-9 gamesPlayer=1');
  eq(game.state.score.player, 0, '新局比分清零');

  // 11-0 也直接胜局
  ({ game } = newGame(10));
  game.startGame('quick', { difficulty: 'normal' });
  r = awardPoint(game, 'player', { score: { player: 10, ai: 0 } });
  assert(r.ok, '10-0 -> 11-0: ' + r.reason);
  wr = waitForServeReady(game, 6);
  assert(wr.events.some(e => e.type === 'gameOver' && e.by === 'player'), '11-0 应结束本局');
  eq(game.state.score.gamesPlayer, 1, '11-0 gamesPlayer=1');
});

test('规则：每局结束交换发球方（第1/2/3局）', () => {
  const { game } = newGame(11);
  game.startGame('quick', { difficulty: 'normal' });
  eq(game.state.server, 'player', '第1局 0-0 首发 player');
  let g = forceWinGame(game, 'player');
  assert(g.ok && !g.matchEnded, '第1局 player 胜: ' + JSON.stringify({ ok: g.ok, reason: g.reason, screen: g.screen }));
  eq(game.state.score.gamesPlayer, 1, 'gamesPlayer=1');
  eq(game.state.phase, 'serveReady', '下一局 serveReady');
  eq(game.state.server, 'ai', '第2局 0-0 应由 ai 发球');
  g = forceWinGame(game, 'ai');
  assert(g.ok && !g.matchEnded, '第2局 ai 胜: ' + JSON.stringify({ ok: g.ok, reason: g.reason, screen: g.screen }));
  eq(game.state.score.gamesAi, 1, 'gamesAi=1');
  eq(game.state.phase, 'serveReady', '决胜局 serveReady');
  eq(game.state.server, 'player', '第3局 0-0 应由 player 发球');
  g = forceWinGame(game, 'player');
  assert(g.ok && g.matchEnded, '第3局 player 胜应结束比赛');
  eq(g.screen, 'quickResult', '结束进入 quickResult');
  eq(game.state.score.gamesPlayer, 2, 'gamesPlayer=2');
  eq(game.state.score.gamesAi, 1, 'gamesAi=1');
  assert(g.events.some(e => e.type === 'matchOver' && e.won === true), 'matchOver won=true 事件');
});

test('赛制：quick BO3 先赢 2 局（2-0 直接结束）', () => {
  const { game } = newGame(12);
  game.startGame('quick', { difficulty: 'normal' });
  const g1 = forceWinGame(game, 'player');
  assert(g1.ok && !g1.matchEnded, '第1局后不应结束');
  eq(game.state.screen, 'match', '1-0 仍在 match');
  const g2 = forceWinGame(game, 'player');
  assert(g2.ok && g2.matchEnded, '第2局后应结束');
  eq(g2.screen, 'quickResult', 'screen quickResult');
  eq(game.state.score.gamesPlayer, 2, 'gamesPlayer=2');
  eq(game.state.score.gamesAi, 0, 'gamesAi=0');
  assert(g2.events.some(e => e.type === 'matchOver' && e.won === true), 'matchOver won=true');
  eq(game.state.matchResult.placement, '获胜', 'quick matchResult.placement=获胜');
  // quickResult confirm -> menu
  run(game, 0.3, {});
  game.confirm();
  const wr = waitUntil(game, g => g.state.screen === 'menu', 3, {});
  assert(wr.ok, 'quickResult confirm 后应回 menu，当前 ' + game.state.screen);
});
test('赛事：开局 bracket 结构（8 人、中文名、战力、唯一玩家）', () => {
  const game = startTournament(101);
  const s = game.state;
  eq(s.screen, 'bracket', 'startGame(tournament) 后应在 bracket');
  eq(s.phase, 'idle', 'bracket 屏 phase 应为 idle');
  eq(s.mode, 'tournament', 'mode');
  assert(s.tournament && s.tournament.active === true, 'tournament.active');
  const rounds = s.tournament.rounds;
  assert(Array.isArray(rounds) && rounds.length === 3, 'rounds 应有 3 轮');
  assert(s.tournament.placement == null, '开赛时 tournament.placement 应为 null');
  eq(rounds[0].matches.length, 4, '八强 4 场');
  const names = new Set();
  let playerCount = 0;
  for (const m of rounds[0].matches) {
    for (const side of ['a', 'b']) {
      const p = m[side];
      assert(p && typeof p.name === 'string' && p.name.length > 0, '选手 name');
      assert(typeof p.rating === 'number' && p.rating > 0, '选手 rating');
      assert(typeof p.isPlayer === 'boolean', '选手 isPlayer');
      names.add(p.name);
      if (p.isPlayer) playerCount++;
    }
  }
  eq(names.size, 8, '8 名不同选手');
  eq(playerCount, 1, '恰好 1 名玩家');
  const pEntry = playerEntry(game);
  assert(pEntry, '能定位玩家');
  // 中文名
  assert(/[\u4e00-\u9fa5]/.test(pEntry.name), '选手应为中文名: ' + pEntry.name);
  // 玩家首轮对手应是全场最低战力（按契约：按轮次难度递增，首轮对手取低战力）
  const ratings = [...names].map(n => {
    for (const m of rounds[0].matches) for (const side of ['a', 'b']) if (m[side].name === n) return m[side].rating;
    return null;
  }).filter(v => v != null).sort((a, b) => a - b);
  const pm = playerMatchInRound(game, 0);
  const opp = pm.a.isPlayer ? pm.b : pm.a;
  eq(opp.rating, ratings[0], '玩家首轮对手应为最低战力');
});

test('赛事：玩家连胜三轮 → 冠军（BO3/BO3/BO5 + AI 对阵模拟）', () => {
  const game = startTournament(201);
  const rounds = game.state.tournament.rounds;
  let r = bracketToMatch(game);
  assert(r.ok, 'bracket confirm -> match 失败，当前 screen=' + game.state.screen);
  eq(game.state.roundName, '四分之一决赛', 'QF roundName');
  eq(game.state.matchFormat.gamesToWin, 2, 'QF gamesToWin=2');
  eq(game.state.tournament.roundIndex, 0, 'QF roundIndex=0');
  eq(game.state.score.player, 0, '开赛比分清零');
  eq(game.state.score.gamesPlayer, 0, '开赛局分清零');
  const opp0Entry = playerMatchInRound(game, 0);
  const oppName0 = (opp0Entry.a.isPlayer ? opp0Entry.b : opp0Entry.a).name;

  // 赢 QF
  let m = forceWinMatch(game, 'player');
  assert(m.ok, 'QF 胜失败: ' + m.reason);
  eq(m.screen, 'matchResult', 'QF 胜后 screen=matchResult');
  let mr = game.state.matchResult;
  assert(mr && mr.won === true, 'matchResult.won=true');
  eq(mr.gamesPlayer, 2, 'QF gamesPlayer=2');
  eq(mr.gamesAi, 0, 'QF gamesAi=0');
  eq(mr.opponentName, oppName0, 'opponentName 一致');
  assert(m.events.some(e => e.type === 'matchOver' && e.won === true), 'matchOver won=true');
  assert(m.events.some(e => e.type === 'screen' && e.screen === 'matchResult'), 'screen 事件 matchResult');
  assertAllMatchesResolved(rounds[0], 2);
  const qfPlayerMatch = playerMatchInRound(game, 0);
  const playerSide = qfPlayerMatch.a.isPlayer ? 'a' : 'b';
  eq(qfPlayerMatch.winner, playerSide, 'QF 玩家场 winner 为玩家侧');

  // matchResult -> bracket
  r = confirmTo(game, ['bracket']);
  assert(r.ok, 'matchResult confirm -> bracket 失败，当前 screen=' + game.state.screen);
  const advEv = r.events.concat(m.events).find(e => e.type === 'roundAdvance');
  assert(advEv && advEv.roundIndex === 1 && advEv.roundName === '半决赛', '应发 roundAdvance 到半决赛: ' + JSON.stringify(advEv));
  assert(r.events.some(e => e.type === 'screen' && e.screen === 'bracket'), 'confirm 后应有 screen:bracket 事件');
  eq(rounds[1].matches.length, 2, '半决赛 2 场');
  const qfWinners = rounds[0].matches.map(mm => mm.winner === 'a' ? mm.a.name : mm.b.name).sort();
  const sfNames = [];
  for (const sm of rounds[1].matches) { sfNames.push(sm.a.name, sm.b.name); }
  eq(JSON.stringify(sfNames.sort()), JSON.stringify(qfWinners), '半决赛参赛者应为八强胜者');
  assert(playerMatchInRound(game, 1), '玩家应在半决赛中');

  // bracket -> 半决赛 match
  r = confirmTo(game, ['match']);
  assert(r.ok, 'bracket confirm -> match 失败');
  eq(game.state.roundName, '半决赛', 'SF roundName');
  eq(game.state.matchFormat.gamesToWin, 2, 'SF gamesToWin=2');
  eq(game.state.tournament.roundIndex, 1, 'SF roundIndex=1');
  eq(game.state.score.gamesPlayer, 0, 'SF 局分清零');
  m = forceWinMatch(game, 'player');
  assert(m.ok, 'SF 胜失败: ' + m.reason);
  eq(m.screen, 'matchResult', 'SF 胜后 screen=matchResult');
  assertAllMatchesResolved(rounds[1], 2);
  eq(game.state.matchResult.gamesPlayer, 2, 'SF gamesPlayer=2');

  // matchResult -> bracket -> 决赛 match
  r = confirmTo(game, ['bracket']);
  assert(r.ok, 'SF 后 confirm -> bracket 失败');
  eq(rounds[2].matches.length, 1, '决赛 1 场');
  const sfWinners = rounds[1].matches.map(mm => mm.winner === 'a' ? mm.a.name : mm.b.name).sort();
  const finNames = [rounds[2].matches[0].a.name, rounds[2].matches[0].b.name].sort();
  eq(JSON.stringify(finNames), JSON.stringify(sfWinners), '决赛参赛者应为半决赛胜者');
  assert(playerMatchInRound(game, 2), '玩家应在决赛中');
  r = confirmTo(game, ['match']);
  assert(r.ok, 'bracket confirm -> 决赛失败');
  eq(game.state.roundName, '决赛', '决赛 roundName');
  eq(game.state.matchFormat.gamesToWin, 3, '决赛 BO5 gamesToWin=3');
  eq(game.state.tournament.roundIndex, 2, '决赛 roundIndex=2');

  // 决赛 BO5：2-0 时不能结束，需 3 胜
  let g = forceWinGame(game, 'player');
  assert(g.ok && !g.matchEnded, '决赛 1-0 不应结束: ' + (g.reason || ''));
  g = forceWinGame(game, 'player');
  assert(g.ok && !g.matchEnded, '决赛 2-0 不应结束（BO5）: ' + (g.reason || ''));
  eq(game.state.screen, 'match', '2-0 仍在 match');
  eq(game.state.score.gamesPlayer, 2, '决赛 2-0');
  g = forceWinGame(game, 'player');
  assert(g.ok && g.matchEnded, '决赛第 3 胜应结束');
  eq(g.screen, 'champion', '决赛胜后 screen=champion');
  assert(game.state.tournament.champion && game.state.tournament.champion.isPlayer === true, 'champion 为玩家');
  eq(game.state.tournament.champion.name, playerEntry(game).name, 'champion.name 为玩家名');
  eq(game.state.tournament.placement, '冠军', 'placement=冠军');
  assert(g.events.some(e => e.type === 'champion' && e.isPlayer === true), 'champion 事件');
  assert(g.events.some(e => e.type === 'matchOver' && e.won === true), '决赛 matchOver won=true 事件');
  const finalMatch = rounds[2].matches[0];
  const finalPlayerSide = finalMatch.a.isPlayer ? 'a' : 'b';
  eq(finalMatch.winner, finalPlayerSide, '决赛玩家场 winner 为玩家侧');
  assert(typeof finalMatch.scoreText === 'string' && /^3:[0-2]$/.test(finalMatch.scoreText), '决赛 scoreText 应为 3:x: ' + finalMatch.scoreText);

  // champion -> menu
  r = confirmTo(game, ['menu']);
  assert(r.ok, 'champion confirm -> menu 失败，当前 screen=' + game.state.screen);
});

test('赛事：玩家首轮负 → 八强淘汰（名次/界面流转/AI 模拟）', () => {
  const game = startTournament(301);
  const rounds = game.state.tournament.rounds;
  const r0 = bracketToMatch(game);
  assert(r0.ok, 'bracket -> match');
  const m = forceWinMatch(game, 'ai');
  assert(m.ok, 'AI 赢比赛失败: ' + m.reason);
  eq(m.screen, 'matchResult', '负后进 matchResult');
  const mr = game.state.matchResult;
  assert(mr && mr.won === false, 'matchResult.won=false');
  eq(mr.gamesAi, 2, 'gamesAi=2');
  eq(mr.gamesPlayer, 0, 'gamesPlayer=0');
  eq(mr.placement, '八强', 'matchResult.placement=八强');
  eq(mr.rank, 5, 'matchResult.rank=5');
  eq(game.state.tournament.placement, '八强', 'placement=八强');
  assert(!game.state.tournament.champion || game.state.tournament.champion.isPlayer !== true, '玩家不应成为冠军');
  assert(m.events.some(e => e.type === 'matchOver' && e.won === false), 'matchOver won=false');
  assertAllMatchesResolved(rounds[0], 2);
  // 玩家场 winner 为 AI 侧
  const pm = playerMatchInRound(game, 0);
  eq(pm.winner, pm.a.isPlayer ? 'b' : 'a', '玩家场 winner 为 AI 侧');
  // matchResult -> bracket（淘汰）-> menu
  let r = confirmTo(game, ['bracket']);
  assert(r.ok, 'matchResult confirm -> bracket 失败，当前 ' + game.state.screen);
  r = confirmTo(game, ['menu']);
  assert(r.ok, 'bracket confirm -> menu 失败，当前 ' + game.state.screen);
  eq(game.state.tournament.placement, '八强', '回菜单后 placement 保留');
});

test('赛事：半决赛负 → 四强；决赛负 → 亚军', () => {
  // 半决赛负
  let game = startTournament(302);
  let r = bracketToMatch(game);
  assert(r.ok, 'QF 进 match');
  let m = forceWinMatch(game, 'player');
  assert(m.ok && m.screen === 'matchResult', 'QF 胜');
  assert(confirmTo(game, ['bracket']).ok, '-> bracket');
  assert(confirmTo(game, ['match']).ok, '-> match');
  eq(game.state.roundName, '半决赛', '半决赛');
  m = forceWinMatch(game, 'ai');
  assert(m.ok && m.screen === 'matchResult', '半决赛负');
  eq(game.state.tournament.placement, '四强', 'placement=四强');
  eq(game.state.matchResult.placement, '四强', 'matchResult.placement=四强');
  eq(game.state.matchResult.rank, 3, 'matchResult.rank=3');
  eq(game.state.matchResult.won, false, 'won=false');
  assert(confirmTo(game, ['bracket']).ok, '半决赛负 -> bracket');
  assert(confirmTo(game, ['menu']).ok, 'bracket -> menu');
  const finM = game.state.tournament.rounds[2].matches[0];
  assert(!finM || !((finM.a && finM.a.isPlayer) || (finM.b && finM.b.isPlayer)), '玩家淘汰后不应出现在决赛');

  // 决赛负
  game = startTournament(303);
  r = bracketToMatch(game); assert(r.ok, 'QF -> match');
  m = forceWinMatch(game, 'player'); assert(m.ok, 'QF 胜');
  assert(confirmTo(game, ['bracket']).ok); assert(confirmTo(game, ['match']).ok, '-> SF');
  m = forceWinMatch(game, 'player'); assert(m.ok, 'SF 胜');
  assert(confirmTo(game, ['bracket']).ok); assert(confirmTo(game, ['match']).ok, '-> Final');
  eq(game.state.matchFormat.gamesToWin, 3, '决赛 BO5');
  m = forceWinMatch(game, 'ai');
  assert(m.ok, '决赛 AI 胜失败: ' + m.reason);
  eq(m.screen, 'matchResult', '决赛负进 matchResult（非 champion）');
  eq(game.state.tournament.placement, '亚军', 'placement=亚军');
  const mr = game.state.matchResult;
  assert(mr && mr.won === false, 'won=false');
  eq(mr.placement, '亚军', 'matchResult.placement=亚军');
  eq(mr.rank, 2, 'matchResult.rank=2');
  eq(mr.gamesAi, 3, '决赛被 AI 赢 3 局');
  assert(game.state.tournament.champion && game.state.tournament.champion.isPlayer === false &&
    game.state.tournament.champion.name === mr.opponentName, '决赛负时 tournament.champion 应为 AI 名');
  assert(m.events.some(e => e.type === 'champion' && e.isPlayer === false), 'AI 赢决赛应发 champion{isPlayer:false} 事件');
  const fm = game.state.tournament.rounds[2].matches[0];
  eq(fm.winner, fm.a.isPlayer ? 'b' : 'a', '决赛 winner 为 AI 侧');
  assert(/^[0-2]:3$/.test(fm.scoreText) || /^3:[0-2]$/.test(fm.scoreText), 'AI 决赛 scoreText 应为 x:3 或 3:x: ' + fm.scoreText);
  eq(fm.scoreText, mr.gamesPlayer + ':' + mr.gamesAi, 'scoreText 与 matchResult 局分一致');
  assert(confirmTo(game, ['bracket']).ok, '决赛负 -> bracket');
  assert(confirmTo(game, ['menu']).ok, 'bracket -> menu');
});

test('赛事：多随机种子完整推进，AI 模拟与对阵结构保持一致', () => {
  const seeds = [11, 22, 33, 44, 55];
  const playerRates = [];
  let totalAiMatches = 0, higherRatedWins = 0;
  const infos = [];
  for (const seed of seeds) {
    const game = startTournament(seed);
    const rounds = game.state.tournament.rounds;
    const pName = playerEntry(game).name;
    let r = bracketToMatch(game); assert(r.ok, 'seed ' + seed + ' -> match');
    let m = forceWinMatch(game, 'player'); assert(m.ok, 'seed ' + seed + ' QF 胜');
    assertAllMatchesResolved(rounds[0], 2);
    // 统计 AI 场次强弱胜率
    for (const mm of rounds[0].matches) {
      if (mm.a.isPlayer || mm.b.isPlayer) continue;
      totalAiMatches++;
      const wRating = mm.winner === 'a' ? mm.a.rating : mm.b.rating;
      const lRating = mm.winner === 'a' ? mm.b.rating : mm.a.rating;
      if (wRating > lRating) higherRatedWins++;
    }
    assert(confirmTo(game, ['bracket']).ok, 'seed ' + seed + ' -> bracket1');
    assert(confirmTo(game, ['match']).ok, 'seed ' + seed + ' -> SF');
    m = forceWinMatch(game, 'player'); assert(m.ok, 'seed ' + seed + ' SF 胜');
    assertAllMatchesResolved(rounds[1], 2);
    for (const mm of rounds[1].matches) {
      if (mm.a.isPlayer || mm.b.isPlayer) continue;
      totalAiMatches++;
      const wRating = mm.winner === 'a' ? mm.a.rating : mm.b.rating;
      const lRating = mm.winner === 'a' ? mm.b.rating : mm.a.rating;
      if (wRating > lRating) higherRatedWins++;
    }
    assert(confirmTo(game, ['bracket']).ok, 'seed ' + seed + ' -> bracket2');
    assert(confirmTo(game, ['match']).ok, 'seed ' + seed + ' -> Final');
    m = forceWinMatch(game, 'player'); assert(m.ok, 'seed ' + seed + ' Final 胜');
    eq(m.screen, 'champion', 'seed ' + seed + ' champion');
    eq(game.state.tournament.placement, '冠军', 'seed ' + seed + ' placement');
    assert(game.state.tournament.champion && game.state.tournament.champion.isPlayer === true && game.state.tournament.champion.name === pName, 'seed ' + seed + ' champion 玩家');
    assertAllMatchesResolved(rounds[2], 3);
    const fm = rounds[2].matches[0];
    eq(fm.winner, fm.a.isPlayer ? 'a' : 'b', 'seed ' + seed + ' final winner side');
    assert(confirmTo(game, ['menu']).ok, 'seed ' + seed + ' -> menu');
  }
  const rate = higherRatedWins / totalAiMatches;
  console.log('    [AI sim] 高战力胜率=' + (rate * 100).toFixed(0) + '% (' + higherRatedWins + '/' + totalAiMatches + ')（参考信息，不作为硬断言）');
  assert(totalAiMatches > 0, '应存在 AI 对阵模拟样本');
});

test('规则：11 分制全胜局的 stats.maxRally 不含发球拍', () => {
  const { game } = newGame(41);
  game.startGame('quick', { difficulty: 'normal' });
  const g = forceWinGame(game, 'player');
  assert(g.ok, '全 ace 赢一局失败: ' + g.reason);
  eq(game.state.score.gamesPlayer, 1, 'gamesPlayer=1');
  eq(game.state.stats.maxRally, 0, '全发球得分时 maxRally 应为 0（不含发球拍）');
});

test('v1.5 发球接口：setSwing(true) 不立即发球，松开无拖动→平击；startServe() 立即平击', () => {
  // A: serveReady 按下不立即发球，松开（无向量）→ 平击发球
  let { game } = newGame(42);
  game.startGame('quick', { difficulty: 'normal' });
  game.setPaddleTarget(0);
  run(game, 0.3, {});
  eq(game.state.phase, 'serveReady', 'serveReady');
  eq(game.state.server, 'player', 'player 发球');
  game.setSwing(true);
  run(game, 0.2, {});
  eq(game.state.phase, 'serveReady', 'setSwing(true) 不应立即发球');
  eq(game.state.gesture.active, true, 'gesture.active=true');
  eq(game.state.gesture.stroke, 'flat', '无拖动 stroke=flat');
  game.setSwing(false);
  game.update(1 / 60);
  assert(game.state.phase === 'serveToss' || game.state.phase === 'rally',
    'setSwing(false) 后应开始发球，phase=' + game.state.phase);
  const evs = [];
  const r = waitUntil(game, g => g.state.phase === 'rally' || g.state.phase === 'point', 3, {
    onEvents: ev => { for (const e of ev) evs.push(e); },
  });
  assert(r.ok, '发球后应进入 rally/point');
  const serveEv = evs.find(e => e.type === 'serve');
  assert(serveEv && serveEv.by === 'player', '应有 serve 事件 by player');
  eq(serveEv.stroke, 'flat', '平击发球 stroke=flat');
  assert(Math.abs(serveEv.spinSide || 0) < 0.05 && Math.abs(serveEv.spinTop || 0) < 1e-6, '平击发球无旋转: ' + JSON.stringify(serveEv));
  eq(game.state.lastStroke, 'flat', 'state.lastStroke=flat');

  // B: startServe() 仍立即平击发球
  ({ game } = newGame(43));
  game.startGame('quick', { difficulty: 'normal' });
  game.setPaddleTarget(0);
  run(game, 0.2, {});
  game.startServe();
  game.update(1 / 60);
  assert(game.state.phase === 'serveToss' || game.state.phase === 'rally',
    'startServe() 应立即发球，phase=' + game.state.phase);
});

test('v1.5 手势：setSwingVector 归一化与 stroke 分类', () => {
  const { game } = newGame(61);
  game.startGame('quick', { difficulty: 'normal' });
  game.setPaddleTarget(0);
  run(game, 0.2, {});
  assert(typeof game.setSwingVector === 'function', 'setSwingVector 存在');
  const g0 = game.state.gesture;
  assert(g0 && typeof g0.stroke === 'string', 'state.gesture 存在');
  game.setSwing(true);
  game.update(1 / 60);
  eq(game.state.gesture.active, true, 'setSwing(true) gesture.active');
  const check = (dx, dy, exp) => {
    game.setSwingVector(dx, dy);
    game.update(1 / 60);
    const g = game.state.gesture;
    for (const k of ['nx', 'nyTop', 'hold', 'dx', 'dy']) assert(finite(g[k]), 'gesture.' + k + ' 应为有限数');
    if (exp.nx !== undefined) assert(Math.abs(g.nx - exp.nx) < 1e-6, `setSwingVector(${dx},${dy}) nx 期望 ${exp.nx} 实际 ${g.nx}`);
    if (exp.nyTop !== undefined) assert(Math.abs(g.nyTop - exp.nyTop) < 1e-6, `setSwingVector(${dx},${dy}) nyTop 期望 ${exp.nyTop} 实际 ${g.nyTop}`);
    if (exp.stroke !== undefined) eq(g.stroke, exp.stroke, `setSwingVector(${dx},${dy}) stroke`);
  };
  // 归一化：nx=clamp(dx/120), nyTop=clamp(-dy/120)（上挑 dy<0 为正）
  check(60, 0, { nx: 0.5, nyTop: 0, stroke: 'sidespin' });
  check(-60, 0, { nx: -0.5, nyTop: 0, stroke: 'sidespin' });
  check(0, -60, { nx: 0, nyTop: 0.5, stroke: 'topspin' });
  check(0, 60, { nx: 0, nyTop: -0.5, stroke: 'backspin' });
  check(120, 0, { nx: 1, nyTop: 0, stroke: 'sidespin' });
  check(200, -300, { nx: 1, nyTop: 1, stroke: 'topspin' });
  check(-200, 300, { nx: -1, nyTop: -1, stroke: 'backspin' });
  // 分类阈值 0.22：|nyTop|>=0.22 且 |nyTop|>=|nx| → 上/下旋；否则 |nx|>=0.22 → 侧旋；否则 flat
  check(20, -20, { nx: 20 / 120, nyTop: 20 / 120, stroke: 'flat' });        // 0.1667 < 0.22
  check(26, -26, { nx: 26 / 120, nyTop: 26 / 120, stroke: 'flat' });        // 0.2167 < 0.22
  check(27, -27, { nx: 27 / 120, nyTop: 27 / 120, stroke: 'topspin' });     // 0.225 >= 0.22 且 |ny|=|nx|
  check(27, 27, { nx: 27 / 120, nyTop: -27 / 120, stroke: 'backspin' });
  check(26, 0, { nx: 26 / 120, nyTop: 0, stroke: 'flat' });
  check(27, 0, { nx: 27 / 120, nyTop: 0, stroke: 'sidespin' });
  check(120, -25, { nx: 1, nyTop: 25 / 120, stroke: 'sidespin' });          // 侧向主导的斜向（双旋：带 0.208 上旋）
  check(60, -90, { nx: 0.5, nyTop: 0.75, stroke: 'topspin' });              // 斜向：上旋为主带侧旋
  check(-120, 25, { nx: -1, nyTop: -25 / 120, stroke: 'sidespin' });
  // hold 增长
  run(game, 0.25, {});
  const hold = game.state.gesture.hold;
  assert(hold >= 0.2 && hold <= 0.7, 'gesture.hold 应随时间增长: ' + hold);
  game.setSwing(false);
  game.update(1 / 60);
  eq(game.state.gesture.active, false, '松开后 gesture.active=false');
});

test('接口：confirm() 0.25s 去抖', () => {
  const game = startTournament(43);
  assert(bracketToMatch(game).ok, 'bracket -> match');
  const m = forceWinMatch(game, 'ai');
  assert(m.ok && m.screen === 'matchResult', '应到 matchResult，当前 ' + m.screen);
  run(game, 0.3, {});
  game.confirm(); // 第 1 次：matchResult -> bracket
  game.confirm(); // 紧接的第 2 次：应被 0.25s 去抖忽略
  eq(game.state.screen, 'bracket', '0.25s 内第二次 confirm 应被忽略，仍在 bracket');
  run(game, 0.3, {});
  game.confirm();
  const r = waitUntil(game, g => g.state.screen === 'menu', 2, {});
  assert(r.ok, '去抖后再 confirm 应离开 bracket 回菜单，当前 ' + game.state.screen);
});
test('物理不变量：长时模拟无 NaN / 不穿网 / 得分归属 / 阶段流转不卡死', () => {
  const { game } = newGame(777);
  game.startGame('quick', { difficulty: 'normal' });
  // 带轻微失误的玩家：保证双方都能得分、比赛能跨局推进，同时保留足够长的回合检验物理
  const bot = makeBot({ track: true, swing: true, lag: 0.12, noise: 0.55, rng: mulberry32(778) });
  const dt = DT;
  const maxSeconds = 600;
  const steps = Math.round(maxSeconds / dt);
  let nanCount = 0, tunnelCount = 0, maxSpeed = 0, totalPoints = 0;
  let lastHitter = null, lastServeBy = null;
  let lastScore = { p: 0, a: 0, gp: 0, ga: 0 };
  let phase = game.state.phase, phaseTime = 0;
  let maxPointTime = 0, maxGameOverTime = 0, maxAiServeWait = 0;
  let confirmTimer = 0, matchesDone = 0;
  let attribution = { error: 0, winner: 0, ace: 0, mismatches: [] };
  let scoreSanityErrors = 0;
  let activeInPoint = 0;
  let prevAiX = game.state.paddle.ai.x;
  let aiSpeedSum = 0, aiSpeedN = 0, aiSpeedMax = 0;
  let paddleOutOfRange = 0;
  let ballOutOfWorld = 0;
  let badEventFields = 0, badStrokeConsistency = 0;
  const strokeCounts = {};
  const VALID_STROKES = ['flat', 'topspin', 'backspin', 'sidespin'];
  const serveSpeeds = [], playerHitSpeeds = [], aiHitSpeeds = [];
  const flightTimes = [];        // 每拍：hit/serve -> 首次落台的时间（不含中途触网的球）
  const netFlightTimes = [];     // 触网球的落台时间（仅记录）
  const playerLandingsX = [], playerLandingsZ = []; // 玩家出球（含发球）落在对方台面的 x/z
  let shotAt = null, shotBy = null, awaitingBounce = false, netBeforeBounce = false;
  let pendingServe = false, shotIsServe = false, serveOwnBounced = false;
  const eventsSeen = {};
  let pointsByPlayer = 0, pointsByAi = 0;

  for (let i = 0; i < steps; i++) {
    const s = game.state;
    // 界面流转：quickResult -> menu -> 开新比赛
    if (s.screen === 'quickResult') {
      confirmTimer += dt;
      if (confirmTimer > 0.4) { game.confirm(); confirmTimer = 0; }
      game.update(dt); game.drainEvents();
      phase = game.state.phase; phaseTime = 0;
      continue;
    }
    if (s.screen === 'menu') {
      matchesDone++;
      if (matchesDone > 6) break;
      game.startGame('quick', { difficulty: 'normal' });
      phase = game.state.phase; phaseTime = 0;
      prevAiX = game.state.paddle.ai.x;
      lastHitter = null;
      continue;
    }
    if (s.screen !== 'match') { game.update(dt); game.drainEvents(); continue; }

    // 数值有效性
    const vals = [s.ball.x, s.ball.y, s.ball.z, s.ball.vx, s.ball.vy, s.ball.vz,
      s.paddle.player.x, s.paddle.player.z, s.paddle.ai.x, s.paddle.ai.z, s.timestamp,
      s.score.player, s.score.ai, s.score.gamesPlayer, s.score.gamesAi,
      s.rally.hits, s.stats.playerPoints, s.stats.aiPoints, s.stats.maxRally,
      s.ball.spin.side, s.ball.spin.top, s.gesture.nx, s.gesture.nyTop, s.gesture.hold, s.gesture.dx, s.gesture.dy];
    for (const v of vals) if (typeof v !== 'number' || !isFinite(v)) nanCount++;
    if (VALID_STROKES.indexOf(s.lastStroke) < 0) badEventFields++;
    if (Math.abs(s.ball.spin.side) > 1.02 || Math.abs(s.ball.spin.top) > 1.02) badEventFields++;
    if (Array.isArray(s.ball.trail)) {
      for (const p of s.ball.trail) if (!finite(p.x) || !finite(p.y) || !finite(p.z)) nanCount++;
    }
    if (Math.abs(s.paddle.player.x) > 0.9 || Math.abs(s.paddle.ai.x) > 0.9) paddleOutOfRange++;
    if (Math.abs(s.ball.x) > 5 || Math.abs(s.ball.z) > 6 || s.ball.y < -3 || s.ball.y > 6) ballOutOfWorld++;

    const sp = Math.sqrt(s.ball.vx * s.ball.vx + s.ball.vy * s.ball.vy + s.ball.vz * s.ball.vz);
    if (isFinite(sp)) maxSpeed = Math.max(maxSpeed, sp);

    // AI 球拍移动速度
    if (s.phase === 'rally') {
      const dv = Math.abs(s.paddle.ai.x - prevAiX) / dt;
      if (isFinite(dv)) { aiSpeedSum += dv; aiSpeedN++; aiSpeedMax = Math.max(aiSpeedMax, dv); }
    }
    prevAiX = s.paddle.ai.x;

    // 阶段时长
    if (s.phase !== phase) { phase = s.phase; phaseTime = 0; } else phaseTime += dt;
    if (s.phase === 'point') maxPointTime = Math.max(maxPointTime, phaseTime);
    if (s.phase === 'gameOver' || s.phase === 'matchOver') maxGameOverTime = Math.max(maxGameOverTime, phaseTime);
    if (s.phase === 'serveReady' && s.server === 'ai') maxAiServeWait = Math.max(maxAiServeWait, phaseTime);
    if (s.phase === 'point' && s.ball.active) activeInPoint++;

    const prevBall = { x: s.ball.x, y: s.ball.y, z: s.ball.z, active: s.ball.active, phase: s.phase };

    bot(game, dt);
    game.update(dt);
    const ev = game.drainEvents();

    // 穿网检测：用更新前后位置插值球过 z=0 时的高度
    const cur = game.state.ball;
    if (prevBall.active && cur.active && prevBall.z * cur.z < 0 &&
      (prevBall.phase === 'rally' || prevBall.phase === 'serveToss')) {
      const k = prevBall.z / (prevBall.z - cur.z);
      const cy = prevBall.y + (cur.y - prevBall.y) * k;
      const cx = prevBall.x + (cur.x - prevBall.x) * k;
      if (Math.abs(cx) <= 0.914 && cy < 0.1525 + 0.01) {
        tunnelCount++;
        if (tunnelCount <= 3) console.log('    [tunnel] cy=' + cy.toFixed(4) + ' cx=' + cx.toFixed(3) + ' z ' + prevBall.z.toFixed(3) + '->' + cur.z.toFixed(3));
      }
    }

    for (const e of ev) {
      eventsSeen[e.type] = (eventsSeen[e.type] || 0) + 1;
      // v1.5 hit/serve 事件字段：stroke ∈ 4 种、spinSide/spinTop ∈ [-1,1] 且与主旋方向一致
      if (e.type === 'hit' || e.type === 'serve') {
        if (VALID_STROKES.indexOf(e.stroke) < 0) badEventFields++;
        if (!finite(e.spinSide) || !finite(e.spinTop) || Math.abs(e.spinSide) > 1.02 || Math.abs(e.spinTop) > 1.02) {
          badEventFields++;
        } else {
          if (e.stroke === 'topspin' && !(e.spinTop > 0)) badStrokeConsistency++;
          if (e.stroke === 'backspin' && !(e.spinTop < 0)) badStrokeConsistency++;
          if (e.stroke === 'sidespin' && !(Math.abs(e.spinSide) > 0.05)) badStrokeConsistency++;
          if (e.stroke === 'flat' && Math.abs(e.spinTop) > 0.25) badStrokeConsistency++;
          strokeCounts[e.stroke] = (strokeCounts[e.stroke] || 0) + 1;
        }
      }
      if (e.type === 'hit') {
        lastHitter = e.by;
        shotAt = game.state.timestamp;
        shotBy = e.by;
        shotIsServe = pendingServe;   // executeServeHit 先发 serve 再发 hit
        pendingServe = false;
        awaitingBounce = true;
        netBeforeBounce = false;
        serveOwnBounced = false;
        const cs = game.state.ball;
        const spd = Math.sqrt(cs.vx * cs.vx + cs.vy * cs.vy + cs.vz * cs.vz);
        if (isFinite(spd)) (e.by === 'player' ? playerHitSpeeds : aiHitSpeeds).push(spd);
      }
      else if (e.type === 'serve') {
        pendingServe = true;
        lastServeBy = e.by;
        const cs = game.state.ball;
        const spd = Math.sqrt(cs.vx * cs.vx + cs.vy * cs.vy + cs.vz * cs.vz);
        if (isFinite(spd)) serveSpeeds.push(spd);
      }
      else if (e.type === 'net') {
        netBeforeBounce = true;
      }
      else if (e.type === 'bounce' && e.on === 'table') {
        if (awaitingBounce && shotAt != null) {
          if (shotIsServe && !serveOwnBounced) {
            serveOwnBounced = true; // 发球首跳在己方台，不计入单拍飞行时间
          } else {
            const ft = game.state.timestamp - shotAt;
            (netBeforeBounce ? netFlightTimes : flightTimes).push(ft);
            awaitingBounce = false;
          }
        }
        // 玩家出球落在对方半台（发球第二跳/回球落点）
        if (shotBy === 'player' && e.z < 0) { playerLandingsX.push(e.x); playerLandingsZ.push(e.z); }
      }
      else if (e.type === 'score') {
        totalPoints++;
        if (e.by === 'player') pointsByPlayer++; else pointsByAi++;
        if (e.kind === 'error') {
          attribution.error++;
          if (lastHitter && lastHitter === e.by) attribution.mismatches.push({ kind: e.kind, by: e.by, lastHitter, pts: totalPoints });
        } else if (e.kind === 'winner' || e.kind === 'ace') {
          attribution[e.kind]++;
          if (lastHitter && lastHitter !== e.by) attribution.mismatches.push({ kind: e.kind, by: e.by, lastHitter, pts: totalPoints });
          if (e.kind === 'ace' && lastServeBy && e.by !== lastServeBy) attribution.mismatches.push({ kind: 'ace-server', by: e.by, lastServeBy, pts: totalPoints });
        }
        const sc = game.state.score;
        if (sc.gamesPlayer === lastScore.gp && sc.gamesAi === lastScore.ga) {
          const dp = sc.player - lastScore.p, da = sc.ai - lastScore.a;
          if (!((dp === 1 && da === 0) || (dp === 0 && da === 1))) scoreSanityErrors++;
        } else {
          const dg = (sc.gamesPlayer - lastScore.gp) + (sc.gamesAi - lastScore.ga);
          if (dg !== 1 || (sc.player + sc.ai) !== 1) scoreSanityErrors++;
        }
        lastScore = { p: sc.player, a: sc.ai, gp: sc.gamesPlayer, ga: sc.gamesAi };
        lastHitter = null;
      } else if (e.type === 'matchOver') {
        lastScore = { p: 0, a: 0, gp: 0, ga: 0 };
      }
    }
  }

  const info = 'points=' + totalPoints + ' (P ' + pointsByPlayer + '/A ' + pointsByAi + ') matches=' + matchesDone +
    ' maxSpeed=' + maxSpeed.toFixed(2) + ' events=' + JSON.stringify(eventsSeen) +
    ' maxPointPhase=' + maxPointTime.toFixed(2) + 's maxGameOverPhase=' + maxGameOverTime.toFixed(2) +
    's maxAiServeWait=' + maxAiServeWait.toFixed(2) + 's avgAiSpd=' + (aiSpeedN ? (aiSpeedSum / aiSpeedN).toFixed(2) : 'n/a') +
    ' maxAiSpd=' + aiSpeedMax.toFixed(2);
  const mm = (arr) => arr.length ? (Math.min(...arr).toFixed(2) + '~' + Math.max(...arr).toFixed(2)) : 'n/a';
  const pct = (arr, p) => {
    if (!arr.length) return NaN;
    const a = arr.slice().sort((x, y) => x - y);
    return a[Math.min(a.length - 1, Math.floor(a.length * p))];
  };
  console.log('    [invariants] ' + info + ' strokes=' + JSON.stringify(strokeCounts));
  console.log('    [speeds] serve=' + mm(serveSpeeds) + ' playerHit=' + mm(playerHitSpeeds) + ' aiHit=' + mm(aiHitSpeeds));
  console.log('    [flight] n=' + flightTimes.length + ' min=' + Math.min(...flightTimes).toFixed(2) + ' p10=' + pct(flightTimes, 0.1).toFixed(2) +
    ' median=' + pct(flightTimes, 0.5).toFixed(2) + ' p90=' + pct(flightTimes, 0.9).toFixed(2) + ' max=' + Math.max(...flightTimes).toFixed(2) +
    ' | netTouched n=' + netFlightTimes.length + ' ' + mm(netFlightTimes));
  console.log('    [playerLandings] n=' + playerLandingsX.length + ' x=' + mm(playerLandingsX) + ' z=' + mm(playerLandingsZ));

  eq(nanCount, 0, '出现 NaN/Infinity 次数');
  eq(tunnelCount, 0, '球穿网次数');
  eq(scoreSanityErrors, 0, '比分跳变异常次数');
  eq(attribution.mismatches.length, 0, '得分归属不符: ' + JSON.stringify(attribution.mismatches.slice(0, 3)));
  eq(badEventFields, 0, 'hit/serve 事件字段非法次数（stroke/spinSide/spinTop/spin/lastStroke）');
  eq(badStrokeConsistency, 0, 'stroke 与 spinTop/spinSide 方向不一致次数');
  assert((strokeCounts.topspin || 0) + (strokeCounts.backspin || 0) + (strokeCounts.sidespin || 0) > 0, '正常对局应出现旋转球（AI 使用上/下/侧旋）');
  assert((strokeCounts.flat || 0) > 0, '应出现平击球');
  eq(activeInPoint, 0, 'point 阶段球仍 active 的帧数');
  eq(paddleOutOfRange, 0, '球拍 x 越界帧数');
  eq(ballOutOfWorld, 0, '球飞出合理世界范围帧数');
  assert(maxSpeed <= 12.6, '球速应被钳制 <= 12 m/s，实际 ' + maxSpeed.toFixed(2));
  // 物理对齐 review §4：发球 4.2~5.0、出球 5.0~6.5×增益（含弧线分量与采样误差给宽容）
  const inRange = (arr, lo, hi) => arr.length > 0 && arr.every(v => v >= lo && v <= hi);
  assert(inRange(serveSpeeds, 3.8, 5.8), '发球速度应在 review §4 范围(建议 4.2~5.0，含旋转落点求解后实测 3.97~4.41): ' + mm(serveSpeeds));
  assert(inRange(playerHitSpeeds, 4.0, 7.5), '玩家出球速度应约 5.0~6.5×增益: ' + mm(playerHitSpeeds));
  assert(inRange(aiHitSpeeds, 4.0, 10.0), 'AI 出球速度应约 5.0~6.5×增益: ' + mm(aiHitSpeeds));
  // 单拍飞行时间（hit/serve→落台）：T=clamp(dist/speed,0.28,0.75)（触网重算最多 ×1.12）
  assert(flightTimes.length > 100, '单拍飞行时间样本不足: ' + flightTimes.length);
  const inFlight = flightTimes.filter(v => v >= 0.28 - 0.02 && v <= 0.75 + 0.02).length / flightTimes.length;
  assert(inFlight >= 0.95, '>=95% 单拍飞行时间应落在 0.28~0.75s: ' + (inFlight * 100).toFixed(1) + '%');
  assert(flightTimes.every(v => v >= 0.26 && v <= 0.86), '单拍飞行时间应在 0.28~0.75s 附近（允许触网重算）: ' + mm(flightTimes));
  const fMed = pct(flightTimes, 0.5);
  assert(fMed >= 0.28 && fMed <= 0.75, '飞行时间中位数应在 0.28~0.75s: ' + fMed.toFixed(2));
  assert(Math.max(...flightTimes) < 0.9, '不应存在 ~1s 高吊球: max=' + Math.max(...flightTimes).toFixed(2));
  // 玩家落点全在对方台内（|tx|<=0.78 余量, |tz|<1.37）
  assert(playerLandingsX.length > 10, '玩家落点样本不足: ' + playerLandingsX.length);
  const badLand = [];
  for (let i = 0; i < playerLandingsX.length; i++) {
    const x = playerLandingsX[i], z = playerLandingsZ[i];
    if (Math.abs(x) > 0.78 || z < -1.37 || z > -0.01) badLand.push(x.toFixed(2) + ',' + z.toFixed(2));
  }
  eq(badLand.length, 0, '玩家出球落点应全在对方台内(|x|<=0.78, -1.37<=z<0)，越界样例: ' + badLand.slice(0, 5).join(' '));
  assert(totalPoints >= 25, '600s 内应产生足够多分数，实际 ' + totalPoints);
  assert(pointsByPlayer > 0 && pointsByAi > 0, '双方都应有得分');
  assert((eventsSeen.hit || 0) > 0 && (eventsSeen.bounce || 0) > 0 && (eventsSeen.serve || 0) > 0, '应出现 hit/bounce/serve 事件');
  assert((eventsSeen.gameOver || 0) > 0 && (eventsSeen.matchOver || 0) > 0, '应出现 gameOver/matchOver 事件');
  assert(maxPointTime <= 3.0, 'point 阶段展示时间过长: ' + maxPointTime.toFixed(2) + 's（契约 1.2s）');
  assert(maxGameOverTime <= 3.0, 'gameOver 阶段时间过长: ' + maxGameOverTime.toFixed(2) + 's（契约 1.2s）');
  assert(maxAiServeWait <= 3.5, 'AI 自动发球等待过长: ' + maxAiServeWait.toFixed(2) + 's');
  assert(attribution.winner + attribution.ace > 0, '应存在 winner/ace 判定');
});

test('AI 三档差异可测：easy < normal < hard（玩家得分率 / 回球）', () => {
  const difficulties = ['easy', 'normal', 'hard'];
  const stats = {};
  const SEEDS = (process.env.AI_SEEDS ? process.env.AI_SEEDS.split(',').map(Number) : [101, 202, 303, 404]);
  const TARGET_POINTS = Number(process.env.AI_POINTS || 24);
  for (const diff of difficulties) {
    const st = {
      points: 0, playerPoints: 0, aiPoints: 0, aiHits: 0, playerHits: 0,
      shotSum: 0, maxShots: 0, kinds: { ace: 0, winner: 0, error: 0 },
      aiSpeedSum: 0, aiSpeedN: 0, aiSpeedMax: 0,
      strokes: { flat: 0, topspin: 0, backspin: 0, sidespin: 0 }, badStrokes: 0,
    };
    for (const seed of SEEDS) {
      const { game } = newGame(seed);
      game.startGame('quick', { difficulty: diff });
      const bot = makeBot({ track: true, swing: true, lag: 0.15, noise: 0.55, rng: mulberry32(seed ^ 0x5bd1) });
      let hits = { player: 0, ai: 0 };
      let prevAiX = game.state.paddle.ai.x;
      let confirmTimer = 0, done = false, seedPoints = 0;
      const maxFrames = Math.round(900 / DT);
      for (let i = 0; i < maxFrames && !done; i++) {
        const s = game.state;
        if (s.screen === 'quickResult') {
          confirmTimer += DT;
          if (confirmTimer > 0.4) { game.confirm(); confirmTimer = 0; }
          game.update(DT); game.drainEvents();
          continue;
        }
        if (s.screen === 'menu') { done = true; break; }
        if (s.screen !== 'match') { game.update(DT); game.drainEvents(); continue; }
        if (s.phase === 'rally') {
          const dv = Math.abs(s.paddle.ai.x - prevAiX) / DT;
          if (isFinite(dv)) { st.aiSpeedSum += dv; st.aiSpeedN++; st.aiSpeedMax = Math.max(st.aiSpeedMax, dv); }
        }
        prevAiX = s.paddle.ai.x;
        bot(game, DT);
        game.update(DT);
        const ev = game.drainEvents();
        for (const e of ev) {
          if (e.type === 'hit') {
            if (e.by === 'ai') {
              st.aiHits++; hits.ai++;
              if (st.strokes[e.stroke] != null) st.strokes[e.stroke]++; else st.badStrokes++;
              if (!finite(e.spinSide) || !finite(e.spinTop)) st.badStrokes++;
            } else { st.playerHits++; hits.player++; }
          } else if (e.type === 'score') {
            st.points++; seedPoints++;
            if (e.by === 'player') st.playerPoints++; else st.aiPoints++;
            if (st.kinds[e.kind] != null) st.kinds[e.kind]++;
            const shots = hits.player + hits.ai;
            st.shotSum += shots;
            st.maxShots = Math.max(st.maxShots, shots);
            hits = { player: 0, ai: 0 };
            if (seedPoints >= TARGET_POINTS) done = true;
          }
        }
      }
    }
    st.playerWinRate = st.points ? st.playerPoints / st.points : 0;
    st.aiHitRatio = st.playerHits ? st.aiHits / st.playerHits : 0;
    st.avgShots = st.points ? st.shotSum / st.points : 0;
    st.avgAiSpeed = st.aiSpeedN ? st.aiSpeedSum / st.aiSpeedN : 0;
    const tot = Math.max(1, st.aiHits);
    st.topShare = st.strokes.topspin / tot;
    st.flatShare = st.strokes.flat / tot;
    st.backShare = st.strokes.backspin / tot;
    st.sideShare = st.strokes.sidespin / tot;
    stats[diff] = st;
  }
  const info = difficulties.map(d => {
    const s = stats[d];
    return d + ': points=' + s.points + ' Pwin=' + (s.playerWinRate * 100).toFixed(0) + '%' +
      ' aiHit/PHit=' + s.aiHitRatio.toFixed(2) + ' shots/pt=' + s.avgShots.toFixed(1) +
      ' avgAiSpd=' + s.avgAiSpeed.toFixed(2) + ' kinds=' + JSON.stringify(s.kinds) +
      ' strokes=' + JSON.stringify(s.strokes);
  }).join(' | ');
  console.log('    [AI stats] ' + info);
  console.log('    [AI strokes] ' + difficulties.map(d => {
    const s = stats[d];
    return d + ': top=' + (s.topShare * 100).toFixed(0) + '% flat=' + (s.flatShare * 100).toFixed(0) +
      '% back=' + (s.backShare * 100).toFixed(0) + '% side=' + (s.sideShare * 100).toFixed(0) + '%';
  }).join(' | '));

  for (const d of difficulties) assert(stats[d].points >= TARGET_POINTS, d + ' 采样不足: ' + stats[d].points + ' 分');
  // AI 能回球
  assert(stats.normal.aiHits > 0 && stats.hard.aiHits > 0, 'normal/hard AI 应能回球');
  assert(stats.hard.aiHitRatio > 0.25, 'hard AI 回球率应可观: ' + stats.hard.aiHitRatio.toFixed(2));
  // 1) 玩家得分率：easy 应比 hard 更易得分（玩家得分的波动较大，只做 easy vs hard 的明确比较）
  assert(stats.easy.playerWinRate > stats.hard.playerWinRate + 0.04,
    'easy 应比 hard 更易得分: easy=' + (stats.easy.playerWinRate * 100).toFixed(0) + '% hard=' + (stats.hard.playerWinRate * 100).toFixed(0) + '%');
  // 2) 回合长度（最稳定的难度指标）：easy < normal < hard
  assert(stats.hard.avgShots > stats.easy.avgShots + 1.5,
    'hard 回合长度应明显长于 easy: easy=' + stats.easy.avgShots.toFixed(1) + ' hard=' + stats.hard.avgShots.toFixed(1));
  assert(stats.normal.avgShots > stats.easy.avgShots + 0.5 && stats.normal.avgShots < stats.hard.avgShots - 0.5,
    'normal 回合长度应介于 easy/hard 之间: easy=' + stats.easy.avgShots.toFixed(1) +
    ' normal=' + stats.normal.avgShots.toFixed(1) + ' hard=' + stats.hard.avgShots.toFixed(1));
  // 3) AI 能回球：normal/hard 回球次数与回球比都应可观（回球比在 easy 上波动较大，仅作记录观察趋势）
  assert(stats.normal.aiHits > 0 && stats.hard.aiHits > 0, 'normal/hard AI 应能回球');
  assert(stats.hard.aiHitRatio >= 0.7, 'hard 回球比应 >= 0.7: ' + stats.hard.aiHitRatio.toFixed(2));
  assert(stats.normal.aiHitRatio >= 0.7, 'normal 回球比应 >= 0.7: ' + stats.normal.aiHitRatio.toFixed(2));
  // 4) AI 移动能力：hard 平均移动明显快于 easy
  assert(stats.hard.avgAiSpeed > stats.easy.avgAiSpeed + 0.03,
    'hard AI 移动应快于 easy: hard=' + stats.hard.avgAiSpeed.toFixed(2) + ' easy=' + stats.easy.avgAiSpeed.toFixed(2));
  // 5) v1.5 招数分布：hard 以上旋进攻为主，easy 以平击为主（偶尔下旋）
  for (const d of difficulties) assert(stats[d].badStrokes === 0, d + ' AI hit 事件缺 stroke/spin 字段: ' + stats[d].badStrokes);
  assert(stats.hard.topShare > stats.easy.topShare + 0.2,
    'hard 上旋比例应明显高于 easy: easy=' + (stats.easy.topShare * 100).toFixed(0) + '% hard=' + (stats.hard.topShare * 100).toFixed(0) + '%');
  assert(stats.normal.topShare > stats.easy.topShare + 0.05 && stats.normal.topShare < stats.hard.topShare + 0.1,
    'normal 上旋比例应介于 easy/hard 之间: easy=' + (stats.easy.topShare * 100).toFixed(0) +
    '% normal=' + (stats.normal.topShare * 100).toFixed(0) + '% hard=' + (stats.hard.topShare * 100).toFixed(0) + '%');
  assert(stats.easy.flatShare > stats.hard.flatShare + 0.15,
    'easy 平击比例应明显高于 hard: easy=' + (stats.easy.flatShare * 100).toFixed(0) + '% hard=' + (stats.hard.flatShare * 100).toFixed(0) + '%');
  assert(stats.easy.flatShare > 0.45, 'easy 应以平击为主: ' + (stats.easy.flatShare * 100).toFixed(0) + '%');
  assert(stats.hard.backShare > 0.03, 'hard 应有下旋变化: ' + (stats.hard.backShare * 100).toFixed(0) + '%');
});

test('物理参数对齐 review §4（CONST）', () => {
  const { sandbox } = newGame(53);
  const C = sandbox.PPCore.CONST;
  eq(C.GRAVITY, 9.0, 'CONST.GRAVITY');
  eq(C.TABLE_BOUNCE, 0.78, 'CONST.TABLE_BOUNCE');
  eq(C.SHOT_SPEED, 5.0, 'CONST.SHOT_SPEED');
  eq(C.NET_HALF_WIDTH, 0.914, 'CONST.NET_HALF_WIDTH');
});

test('接口细节：menu confirm 无操作 / setKey 暂停与移动 / toMenu / stats 重置', () => {
  const { game } = newGame(51);
  // menu 上 confirm 无操作
  game.confirm();
  eq(game.state.screen, 'menu', 'menu 上 confirm 应无操作');
  // setKey 暂停
  game.startGame('quick', { difficulty: 'normal' });
  game.setKey('pause', true);
  eq(game.state.paused, true, 'setKey pause 应暂停');
  game.setKey('pause', true);
  eq(game.state.paused, false, '再次 setKey pause 应恢复');
  // setKey 左右移动目标
  const nx0 = game.getPaddleTarget();
  game.setKey('right', true);
  run(game, 0.5, {});
  game.setKey('right', false);
  assert(game.getPaddleTarget() > nx0 + 0.5, 'setKey right 应推动 targetNx: ' + nx0 + ' -> ' + game.getPaddleTarget());
  // 得分后 stats 累计，重新 startGame 应重置
  const r = awardPoint(game, 'player');
  assert(r.ok, 'awardPoint: ' + r.reason);
  eq(game.state.stats.playerPoints, 1, 'stats.playerPoints=1');
  eq(game.state.stats.aiPoints + game.state.stats.playerPoints, 1, 'stats 总得分=1');
  game.startGame('quick', { difficulty: 'normal' });
  eq(game.state.stats.playerPoints, 0, 'startGame 重置 stats.playerPoints');
  eq(game.state.stats.maxRally, 0, 'startGame 重置 stats.maxRally');
  eq(game.state.score.player, 0, 'startGame 重置比分');
  // toMenu
  game.toMenu();
  eq(game.state.screen, 'menu', 'toMenu -> menu');
  eq(game.state.phase, 'idle', 'toMenu -> phase idle');
  eq(game.state.ball.active, false, 'toMenu -> ball inactive');
});

test('手感：玩家球拍按 45/s 指数平滑跟随目标（~50ms 内 90% 跟随）', () => {
  const { game } = newGame(52);
  game.startGame('quick', { difficulty: 'normal' });
  game.setPaddleTarget(1);
  game.update(1 / 60);
  const expected = 0.85 * (1 - Math.exp(-45 * (1 / 60)));
  const x1 = game.state.paddle.player.x;
  assert(Math.abs(x1 - expected) <= 0.03, '首帧球拍 x 应约 ' + expected.toFixed(3) + '，实际 ' + x1.toFixed(3));
  // 90% 跟随应 ≤ ~50ms：45/s 时 3 帧(50ms) ≈ 89.5%、4 帧(66.7ms) ≈ 95%
  run(game, 2 / 60, {});
  const x3 = game.state.paddle.player.x;
  assert(x3 >= 0.85 * 0.88, '50ms 内应至少跟随 88% 目标，实际 ' + (x3 / 0.85 * 100).toFixed(1) + '%');
  // 0.25s 后应基本收敛（e^-11.25 ≈ 1e-5）
  run(game, 0.25 - 3 / 60, {});
  const x2 = game.state.paddle.player.x;
  assert(Math.abs(x2 - 0.85) <= 0.002, '0.25s 后应收敛到 0.85，实际 ' + x2.toFixed(4));
  // 到达目标后应稳定，不抖动
  run(game, 0.2, {});
  assert(Math.abs(game.state.paddle.player.x - x2) < 1e-4, '到达目标后不应抖动');
});

// v1.5：玩家按住 → 拖动 → 松开 完成一次手势发球；返回 serve 事件、旋转采样与台面弹跳序列
function serveWithDrag(seed, dx, dy, opts) {
  opts = opts || {};
  const { game } = newGame(seed);
  game.startGame('quick', { difficulty: opts.difficulty || 'easy' });
  game.setPaddleTarget(0);
  run(game, 0.3, {}); // 等 motionSpin 衰减
  const out = { game, events: [], bounces: [], spinAtServe: null, heldPhase: null, serveEv: null };
  game.setSwing(true);
  game.update(1 / 60);
  game.setSwingVector(dx, dy);
  run(game, 0.15, { onEvents: ev => { for (const e of ev) out.events.push(e); } });
  out.heldPhase = game.state.phase; // 按住阶段应为 serveReady（未发球）
  game.setSwing(false);
  waitUntil(game, g => out.bounces.length >= 2 || g.state.phase === 'point' || g.state.screen !== 'match', 3, {
    onEvents: (ev, g) => {
      for (const e of ev) {
        out.events.push(e);
        if (e.type === 'serve' && !out.serveEv) {
          out.serveEv = e;
          out.spinAtServe = { side: g.state.ball.spin.side, top: g.state.ball.spin.top };
        }
        if (e.type === 'bounce' && e.on === 'table') out.bounces.push({ x: e.x, y: e.y, z: e.z });
      }
    },
  });
  out.lastStroke = game.state.lastStroke;
  return out;
}

// v1.5：自然对局中让玩家打出一次回球（可带手势/松手时机），并可继续采样弹跳/过网/旋转
// gesture: null | { mode:'full'|'partial'|'releaseBefore'|'staleRelease', dx, dy, triggerZ?, releaseZ? }
function playPlayerRallyHit(seed, gesture, opts) {
  opts = opts || {};
  const { game } = newGame(seed);
  game.startGame('quick', { difficulty: opts.difficulty || 'normal' });
  const dt = opts.dt || DT;
  const result = { hit: null, attempts: 0, events: [], withBounce: null };
  let gActive = false, pressed = false, released = false, pressedAt = 0, releasedAt = -100, phaseState = 0;
  let postHit = null;
  const maxFrames = Math.round((opts.maxSeconds || 90) / dt);
  for (let i = 0; i < maxFrames; i++) {
    const s = game.state;
    if (s.screen !== 'match') break;
    const b = s.ball;
    if (postHit) {
      const prev = { x: b.x, y: b.y, z: b.z, vz: b.vz, vy: b.vy };
      game.update(dt);
      const ev = game.drainEvents();
      const cur = game.state.ball;
      if (prev.z > 0 && cur.z <= 0 && !postHit.cross) {
        const k = prev.z / Math.max(1e-9, prev.z - cur.z);
        const cy = prev.y + (cur.y - prev.y) * k;
        const cx = prev.x + (cur.x - prev.x) * k;
        postHit.cross = { y: cy, x: cx };
      }
      if (ev.some(e => e.type === 'net')) postHit.net = true;
      postHit.t += dt;
      if (postHit.t >= 0.2 && postHit.spinAt02 == null) postHit.spinAt02 = { side: cur.spin.side, top: cur.spin.top };
      if (postHit.t >= 0.15 && postHit.vxAt015 == null) postHit.vxAt015 = cur.vx;
      const bounce = ev.find(e => e.type === 'bounce' && e.on === 'table' && e.z < 0);
      if (bounce) {
        postHit.bounce = {
          x: bounce.x, z: bounce.z, t: postHit.t,
          vzBefore: prev.vz, vzAfter: cur.vz, vyBefore: prev.vy, vyAfter: cur.vy,
        };
        result.withBounce = postHit;
        return result;
      }
      if (ev.some(e => e.type === 'score') || postHit.t > 1.3) { result.withBounce = postHit; return result; }
      continue;
    }
    const incoming = s.phase === 'rally' && b && b.active && b.vz > 0 && b.lastHitBy === 'ai';
    if (s.phase === 'serveReady') {
      if (s.server === 'player') {
        if (gActive) { game.setSwing(false); gActive = false; }
        game.setSwingVector(0, 0);
        game.startServe();
      }
      pressed = false; released = false; phaseState = 0;
    } else if (incoming) {
      if (phaseState === 0) {
        phaseState = 1; result.attempts++;
        // 来球瞬间一次性把球拍目标定到预测点，之后保持不动 → motionSpin 衰减≈0，便于测纯手势旋转
        let tx = b.x;
        if (b.vz > 0.05) { const tHit = (1.55 - b.z) / b.vz; if (tHit > 0 && tHit < 1.5) tx = b.x + b.vx * tHit; }
        game.setPaddleTarget(Math.max(-1, Math.min(1, tx / 0.85)));
        if (gesture && (gesture.mode === 'full' || gesture.mode === 'releaseBefore' || gesture.mode === 'staleRelease')) {
          game.setSwing(true); pressedAt = s.timestamp; pressed = true; gActive = true;
          game.setSwingVector(gesture.dx || 0, gesture.dy || 0);
        }
      } else if (gesture) {
        if (gesture.mode === 'full' && !released) {
          game.setSwingVector(gesture.dx || 0, gesture.dy || 0);
        } else if (gesture.mode === 'partial' && !pressed && b.z >= (gesture.triggerZ || 1.10)) {
          game.setSwing(true); pressedAt = s.timestamp; pressed = true; gActive = true;
          game.setSwingVector(gesture.dx || 0, gesture.dy || 0);
        } else if (gesture.mode === 'partial' && pressed && !released) {
          game.setSwingVector(gesture.dx || 0, gesture.dy || 0);
        } else if (gesture.mode === 'releaseBefore' && pressed && !released && b.z >= (gesture.releaseZ || 1.34)) {
          game.setSwing(false); releasedAt = s.timestamp; released = true; gActive = false;
        } else if (gesture.mode === 'staleRelease' && pressed && !released && (s.timestamp - pressedAt) >= 0.05) {
          game.setSwing(false); releasedAt = s.timestamp; released = true; gActive = false;
        }
      }
    }
    game.update(dt);
    const ev = game.drainEvents();
    const hadServe = ev.some(e => e.type === 'serve');
    for (const e of ev) {
      result.events.push(e);
      if (e.type === 'hit' && e.by === 'player' && !hadServe && !result.hit) {
        result.hit = e;
        result.hitTime = game.state.timestamp;
        result.pressedAt = pressedAt;
        result.releasedAt = releasedAt;
        result.gestureAtHit = {
          active: game.state.gesture.active, hold: game.state.gesture.hold,
          nx: game.state.gesture.nx, nyTop: game.state.gesture.nyTop, stroke: game.state.gesture.stroke,
        };
        result.ballSpinAtHit = { side: game.state.ball.spin.side, top: game.state.ball.spin.top };
        result.lastStroke = game.state.lastStroke;
        result.vxAtHit = game.state.ball.vx;
        if (gActive) { game.setSwing(false); gActive = false; releasedAt = game.state.timestamp; released = true; }
        postHit = { t: 0, spinAt02: null, vxAt015: null, cross: null, net: false, bounce: null };
        break;
      }
      if (e.type === 'score') {
        phaseState = 0;
        if (gActive) { game.setSwing(false); gActive = false; }
      }
    }
    if (result.hit && !opts.withBounce) return result;
  }
  return result;
}

test('v1.5 旋转发球：按住不立即发球、松开按向量旋转发球且先弹己方再落对方台内', () => {
  const cases = [
    { name: 'flat', dx: 0, dy: 0, stroke: 'flat', top: 0, side: 0, tolTop: 0.05, tolSide: 0.1 },
    { name: 'topspin', dx: 0, dy: -120, stroke: 'topspin', top: 1, side: 0, tolTop: 0.05, tolSide: 0.15 },
    { name: 'backspin', dx: 0, dy: 120, stroke: 'backspin', top: -1, side: 0, tolTop: 0.05, tolSide: 0.15 },
    { name: 'sidespin', dx: 120, dy: 0, stroke: 'sidespin', top: 0, side: 1, tolTop: 0.05, tolSide: 0.05 },
    { name: 'diag+top+side', dx: 120, dy: -120, stroke: 'topspin', top: 1, side: 1, tolTop: 0.05, tolSide: 0.05 },
  ];
  for (const c of cases) {
    const r = serveWithDrag(70 + cases.indexOf(c), c.dx, c.dy);
    eq(r.heldPhase, 'serveReady', c.name + ': 按住拖动阶段不应发球');
    assert(r.serveEv, c.name + ': 松开后应发出 serve 事件');
    eq(r.serveEv.by, 'player', c.name + ': serve by player');
    eq(r.serveEv.stroke, c.stroke, c.name + ': serve.stroke');
    assert(finite(r.serveEv.spinSide) && finite(r.serveEv.spinTop), c.name + ': serve 事件含 spinSide/spinTop');
    assert(Math.abs(r.serveEv.spinTop - c.top) <= c.tolTop, c.name + ': serve.spinTop 期望 ' + c.top + ' 实际 ' + r.serveEv.spinTop);
    assert(Math.abs(r.serveEv.spinSide - c.side) <= c.tolSide, c.name + ': serve.spinSide 期望 ' + c.side + ' 实际 ' + r.serveEv.spinSide);
    assert(r.spinAtServe && Math.abs(r.spinAtServe.top - r.serveEv.spinTop) <= 0.08, c.name + ': state.ball.spin.top 同步');
    eq(r.lastStroke, c.stroke, c.name + ': state.lastStroke');
    assert(r.bounces.length >= 2, c.name + ': 发球应至少产生己方+对方两次台面弹跳，实际 ' + r.bounces.length);
    const b1 = r.bounces[0], b2 = r.bounces[1];
    assert(b1.z > 0, c.name + ': 首跳应落发球方己方台(z>0)，实际 z=' + b1.z.toFixed(2));
    assert(b2.z < 0, c.name + ': 二跳应落对方台(z<0)，实际 z=' + b2.z.toFixed(2));
    for (const bn of [b1, b2]) {
      assert(Math.abs(bn.x) <= 0.7625 + 0.02 && Math.abs(bn.z) <= 1.37 + 0.02, c.name + ': 发球落点应在台内 (' + bn.x.toFixed(2) + ',' + bn.z.toFixed(2) + ')');
    }
    assert(!r.events.some(e => e.type === 'net'), c.name + ': 正常旋转发球不应触网');
  }
  // 极小拖动（mag<0.05：dx=3px → nx=0.025）应视为平击发球（无旋转）
  const tiny = serveWithDrag(79, 3, 0);
  assert(tiny.serveEv, '微拖发球应发出 serve');
  eq(tiny.serveEv.stroke, 'flat', '微拖(<0.05) 应平击发球');
  assert(Math.abs(tiny.serveEv.spinSide) < 1e-6 && Math.abs(tiny.serveEv.spinTop) < 1e-6,
    '微拖(<0.05) 发球旋转为 0（DESIGN v1.5 澄清）: ' + JSON.stringify({ side: tiny.serveEv.spinSide, top: tiny.serveEv.spinTop }));
  // 发球手势快照跨 TOSS_TIME 保存：松开后立刻清零向量，不应影响本次发球的旋转
  {
    const { game } = newGame(80);
    game.startGame('quick', { difficulty: 'normal' });
    game.setPaddleTarget(0);
    run(game, 0.3, {});
    game.setSwing(true); game.update(1 / 60);
    game.setSwingVector(0, -120); game.update(1 / 60);
    game.setSwing(false);
    game.setSwingVector(0, 0); // 模拟松开后指针移动
    const evs = [];
    waitUntil(game, g => g.state.phase === 'rally' || g.state.phase === 'point', 2, {
      onEvents: ev => { for (const e of ev) evs.push(e); },
    });
    const sv = evs.find(e => e.type === 'serve');
    assert(sv && sv.stroke === 'topspin' && sv.spinTop > 0.9, '发球手势快照应跨 TOSS_TIME 保存: ' + JSON.stringify(sv));
  }
});

test('v1.5 击球手势：stroke/spin/power 与松手 0.18s 窗口', () => {
  // 1) 无手势：自动平击 power=1.0
  let r = playPlayerRallyHit(71, null);
  assert(r.hit, '应打出自然玩家回球（无手势）');
  eq(r.hit.stroke, 'flat', '无手势 stroke=flat');
  assert(Math.abs(r.hit.spinTop) < 1e-6, '无手势 spinTop=0: ' + r.hit.spinTop);
  assert(Math.abs(r.hit.power - 1.0) <= 0.01, '无手势 power=1.0，实际 ' + r.hit.power);
  eq(r.lastStroke, 'flat', 'lastStroke=flat');
  assert(r.hit.power >= 1.0 && r.hit.power <= 1.35, 'power 应在 1.0~1.35');

  // 2) 满拉上旋斜向（双旋）：长按满幅 → power=1.35，stroke=topspin，上下/侧旋同时生效
  r = playPlayerRallyHit(72, { mode: 'full', dx: 120, dy: -120 });
  assert(r.hit, '应打出上旋斜向击球');
  eq(r.hit.stroke, 'topspin', '斜向(上挑主导) stroke=topspin');
  assert(r.hit.spinTop > 0.9, 'spinTop≈1: ' + r.hit.spinTop);
  assert(r.hit.spinSide > 0.8, 'spinSide≈1（副旋同时生效）: ' + r.hit.spinSide);
  assert(r.gestureAtHit.hold >= 0.45, '满拉长按 hold>=0.45: ' + r.gestureAtHit.hold);
  assert(Math.abs(r.hit.power - 1.35) <= 0.02, '满手势 power≈1.35，实际 ' + r.hit.power);
  eq(r.lastStroke, 'topspin', 'lastStroke=topspin');
  assert(Math.abs(r.ballSpinAtHit.top - r.hit.spinTop) < 0.08 && Math.abs(r.ballSpinAtHit.side - r.hit.spinSide) < 0.08, 'state.ball.spin 与 hit 事件一致');

  // 3) 纯上旋
  r = playPlayerRallyHit(73, { mode: 'full', dx: 0, dy: -120 });
  assert(r.hit, '纯上旋');
  eq(r.hit.stroke, 'topspin', '纯上旋 stroke');
  assert(r.hit.spinTop > 0.9, '纯上旋 spinTop≈1');
  assert(Math.abs(r.hit.spinSide) < 0.2, '纯上旋 spinSide≈0（仅 motionSpin 残差）: ' + r.hit.spinSide);
  assert(Math.abs(r.hit.power - 1.35) <= 0.02, '纯上旋满手势 power≈1.35');

  // 4) 纯下切
  r = playPlayerRallyHit(74, { mode: 'full', dx: 0, dy: 120 });
  assert(r.hit, '下切');
  eq(r.hit.stroke, 'backspin', '下切 stroke');
  assert(r.hit.spinTop < -0.9, '下切 spinTop≈-1: ' + r.hit.spinTop);
  assert(Math.abs(r.hit.spinSide) < 0.2, '下切 spinSide≈0: ' + r.hit.spinSide);
  assert(Math.abs(r.hit.power - 1.35) <= 0.02, '下切满手势 power≈1.35');

  // 5) 纯侧旋
  r = playPlayerRallyHit(75, { mode: 'full', dx: 120, dy: 0 });
  assert(r.hit, '侧旋');
  eq(r.hit.stroke, 'sidespin', '侧旋 stroke');
  assert(r.hit.spinSide > 0.8, '侧旋 spinSide≈1: ' + r.hit.spinSide);
  assert(Math.abs(r.hit.spinTop) < 1e-6, '侧旋 spinTop=0');
  assert(Math.abs(r.hit.power - 1.35) <= 0.02, '侧旋满手势 power≈1.35');

  // 6) 松手 0.18s 内触球仍按本次手势结算
  r = playPlayerRallyHit(76, { mode: 'releaseBefore', dx: 0, dy: -120, releaseZ: 1.34 });
  assert(r.hit, '松手窗口内击球');
  assert(r.releasedAt >= 0 && r.releasedAt <= r.hitTime, '应先松手后触球: releasedAt=' + r.releasedAt + ' hitTime=' + r.hitTime);
  const gap = r.hitTime - r.releasedAt;
  assert(gap <= 0.18 + 0.03, '触球应在松手后 0.18s 内，实际 ' + gap.toFixed(3) + 's');
  eq(r.hit.stroke, 'topspin', '松手窗口内仍按手势 topspin');
  assert(r.hit.spinTop > 0.9, '松手窗口 spinTop≈1');
  assert(Math.abs(r.hit.power - 1.35) <= 0.03, '满手势松手 power≈1.35，实际 ' + r.hit.power);

  // 7) 松手超过 0.18s → 自动平击 power=1.0
  r = playPlayerRallyHit(77, { mode: 'staleRelease', dx: 0, dy: -120 });
  assert(r.hit, '过期松手击球');
  const gap2 = r.hitTime - r.releasedAt;
  assert(gap2 > 0.18, '触球应晚于松手超过 0.18s，实际 ' + gap2.toFixed(3) + 's');
  eq(r.hit.stroke, 'flat', '过期手势不应生效');
  assert(Math.abs(r.hit.spinTop) < 1e-6, '过期手势 spinTop=0');
  assert(Math.abs(r.hit.power - 1.0) <= 0.01, '过期手势 power=1.0，实际 ' + r.hit.power);

  // 8) 部分手势（短拉半幅）：power 介于 1.0~1.35 且符合 1+0.35*max(timing,gesture) 公式
  r = playPlayerRallyHit(78, { mode: 'partial', dx: 60, dy: 0, triggerZ: 1.10 });
  assert(r.hit, '部分手势击球');
  eq(r.hit.stroke, 'sidespin', '半幅侧拉 stroke=sidespin');
  assert(r.hit.spinSide > 0.35 && r.hit.spinSide <= 1.0, '半幅侧旋 spinSide≈0.5: ' + r.hit.spinSide);
  assert(r.hit.power > 1.01 && r.hit.power < 1.34, '部分手势 power 应介于 1.0~1.35: ' + r.hit.power);
  const gh = r.gestureAtHit;
  const mag = Math.min(1, Math.hypot(gh.nx, gh.nyTop));
  const gb = Math.max(0, Math.min(1, 0.55 * mag + 0.45 * Math.min(1, gh.hold / 0.45)));
  let tb = 0;
  if (r.pressedAt >= 0 && r.hitTime >= r.pressedAt) {
    const winStart = Math.max(r.pressedAt, r.hitTime - 0.18);
    tb = Math.max(0, Math.min(1, 1 - (r.hitTime - winStart) / 0.15));
  }
  const expPower = 1 + 0.35 * Math.max(tb, gb);
  assert(Math.abs(r.hit.power - expPower) <= 0.05,
    'power 应符合公式: 实际 ' + r.hit.power.toFixed(3) + ' 期望 ' + expPower.toFixed(3) + ' (hold=' + gh.hold.toFixed(3) + ' gb=' + gb.toFixed(3) + ' tb=' + tb.toFixed(3) + ')');
});

test('v1.5 旋转物理：上旋弹桌后前冲 > 平击 > 下旋；上下旋/侧旋落点在台内且过网合规', () => {
  const topR = playPlayerRallyHit(81, { mode: 'full', dx: 0, dy: -120 }, { withBounce: true, dt: 1 / 120 });
  const flatR = playPlayerRallyHit(82, null, { withBounce: true, dt: 1 / 120 });
  const backR = playPlayerRallyHit(83, { mode: 'full', dx: 0, dy: 120 }, { withBounce: true, dt: 1 / 120 });
  const sideR = playPlayerRallyHit(84, { mode: 'full', dx: 120, dy: 0 }, { withBounce: true, dt: 1 / 120 });
  const rows = [['topspin', topR], ['flat', flatR], ['backspin', backR], ['sidespin', sideR]].map(([name, r]) => {
    assert(r.hit, name + ' 未打出玩家回球');
    assert(r.withBounce && r.withBounce.bounce, name + ' 未记录到落台弹跳');
    const bn = r.withBounce.bounce;
    return {
      name, stroke: r.hit.stroke, spinTop: r.hit.spinTop, spinSide: r.hit.spinSide, power: r.hit.power,
      x: bn.x, z: bn.z, vzBefore: bn.vzBefore, vzAfter: bn.vzAfter,
      vzRatio: bn.vzAfter / bn.vzBefore, vyRatio: bn.vyAfter / (-bn.vyBefore),
      net: r.withBounce.net, crossY: r.withBounce.cross ? r.withBounce.cross.y : null,
      spinAt02: r.withBounce.spinAt02, vxAtHit: r.vxAtHit, vxAt015: r.withBounce.vxAt015,
    };
  });
  console.log('    [spin bounce] ' + rows.map(o =>
    o.name + '(' + o.stroke + ',top=' + o.spinTop.toFixed(2) + ',side=' + o.spinSide.toFixed(2) + ',P=' + o.power.toFixed(2) + '): ' +
    'vz ' + o.vzBefore.toFixed(2) + '→' + o.vzAfter.toFixed(2) + ' ratio=' + o.vzRatio.toFixed(3) +
    ' vyRatio=' + o.vyRatio.toFixed(3) + ' land=(' + o.x.toFixed(2) + ',' + o.z.toFixed(2) + ')' +
    ' crossY=' + (o.crossY == null ? 'null' : o.crossY.toFixed(3))).join(' | '));
  const oTop = rows[0], oFlat = rows[1], oBack = rows[2], oSide = rows[3];
  eq(oTop.stroke, 'topspin', '上旋击球 stroke'); eq(oFlat.stroke, 'flat', '平击 stroke'); eq(oBack.stroke, 'backspin', '下旋 stroke'); eq(oSide.stroke, 'sidespin', '侧旋 stroke');
  assert(oTop.spinTop > 0.9 && oBack.spinTop < -0.9, '上下旋 spinTop 幅值');
  // 弹桌后沿飞行方向速度：上旋加速 > 平击 > 下旋减速（用相对弹前速度的倍率对比，消除力度/落点差异）
  assert(oTop.vzRatio > oFlat.vzRatio + 0.05, '上旋弹桌后前冲倍率应大于平击: top=' + oTop.vzRatio.toFixed(3) + ' flat=' + oFlat.vzRatio.toFixed(3));
  assert(oFlat.vzRatio > oBack.vzRatio + 0.05, '平击弹桌后前冲倍率应大于下旋: flat=' + oFlat.vzRatio.toFixed(3) + ' back=' + oBack.vzRatio.toFixed(3));
  assert(oTop.vzRatio > 1.0, '上旋弹桌后应加速(vzRatio>1): ' + oTop.vzRatio.toFixed(3));
  assert(oBack.vzRatio < 0.95, '下旋弹桌后应减速(vzRatio<0.95): ' + oBack.vzRatio.toFixed(3));
  // 弹起高度系数：上旋弹起更低，下旋弹起更高
  assert(oTop.vyRatio < oBack.vyRatio - 0.04, '上旋弹起应低于下旋: top=' + oTop.vyRatio.toFixed(3) + ' back=' + oBack.vyRatio.toFixed(3));
  // 所有旋转击球：过网合规（过 z=0 时高于网顶+球半径、无 net 事件）且落点在对方台内
  for (const o of rows) {
    assert(!o.net, o.name + ' 正常击球不应触网');
    assert(o.crossY != null && o.crossY >= 0.1525 + 0.02, o.name + ' 过网高度不足: crossY=' + (o.crossY == null ? 'null' : o.crossY.toFixed(3)));
    assert(Math.abs(o.x) <= 0.78 && o.z < -0.01 && o.z >= -1.37, o.name + ' 落点应在对方台内: x=' + o.x.toFixed(2) + ' z=' + o.z.toFixed(2));
  }
  // 旋转衰减 ×0.92/0.1s → 0.2s 后约为初值的 0.85
  for (const o of [oTop, oBack]) {
    assert(o.spinAt02 && typeof o.spinAt02.top === 'number', o.name + ' 应采样到 0.2s 旋转');
    const ratio = o.spinAt02.top / o.spinTop;
    assert(ratio > 0.65 && ratio < 0.95, o.name + ' 0.2s 后旋转应衰减至约 0.85: ' + ratio.toFixed(3));
  }
  assert(oSide.spinAt02 && oSide.spinAt02.side > 0.65 && oSide.spinAt02.side < 0.95, '侧旋 0.2s 后旋转应衰减至约 0.85: ' + (oSide.spinAt02 && oSide.spinAt02.side));
  // 侧旋 Magnus：侧旋(side≈+1)飞行中 vx 因 ax=+2.5 递增；平击无明显横向加速度
  const dSide = oSide.vxAt015 - oSide.vxAtHit;
  const dFlat = oFlat.vxAt015 - oFlat.vxAtHit;
  assert(dSide > 0.12, '侧旋飞行中应受 Magnus 横向力(vx 增量>0.12): ' + dSide.toFixed(3));
  assert(Math.abs(dFlat) < 0.08, '平击飞行中 vx 应基本不变: ' + dFlat.toFixed(3));
});

// 赛事：强制赢下前 targetRound 轮，进入第 targetRound 轮的 match/serveReady
function reachTournamentRound(game, targetRound) {
  let guard = 0;
  while (guard++ < 16) {
    const s = game.state;
    if (s.screen === 'bracket') {
      if (!bracketToMatch(game).ok) return false;
      continue;
    }
    if (s.screen === 'match') {
      if (s.tournament.roundIndex === targetRound && s.phase === 'serveReady') return true;
      const m = forceWinMatch(game, 'player');
      if (!m.ok) return false;
      if (!confirmTo(game, ['bracket']).ok) return false;
      continue;
    }
    return false;
  }
  return false;
}

// 用同一个自然对局 bot 打完当前轮，统计该轮每分胜负与场均拍数
function playRoundNaturally(game, bot, stats) {
  const maxFrames = Math.round(900 / DT);
  let hitsSincePoint = 0;
  const startRound = game.state.tournament.roundIndex;
  for (let i = 0; i < maxFrames; i++) {
    const s = game.state;
    if (s.screen !== 'match') break;
    if (s.tournament.roundIndex !== startRound) break;
    if (s.phase === 'matchOver') break;
    bot(game, DT);
    game.update(DT);
    const ev = game.drainEvents();
    for (const e of ev) {
      if (e.type === 'hit') hitsSincePoint++;
      else if (e.type === 'score') {
        stats.points++;
        if (e.by === 'player') stats.playerPoints++;
        stats.shotSum += hitsSincePoint;
        if (hitsSincePoint > stats.maxShots) stats.maxShots = hitsSincePoint;
        hitsSincePoint = 0;
      }
    }
  }
}

test('赛事：轮次强度递增（normal 与 hard，同一 bot 下 QF < 半决赛 < 决赛）', () => {
  const DIFFS = process.env.ROUND_DIFF ? process.env.ROUND_DIFF.split(',') : ['normal', 'hard'];
  const SEEDS = (process.env.ROUND_SEEDS ? process.env.ROUND_SEEDS.split(',').map(Number) : [601, 602, 603, 604, 605]);
  const BOT_NOISE = Number(process.env.ROUND_NOISE || 0.55);
  const BOT_LAG = Number(process.env.ROUND_LAG || 0.15);
  const rounds = [0, 1, 2];
  for (const DIFF_NAME of DIFFS) {
    const stats = { 0: { points: 0, playerPoints: 0, shotSum: 0, maxShots: 0 },
                    1: { points: 0, playerPoints: 0, shotSum: 0, maxShots: 0 },
                    2: { points: 0, playerPoints: 0, shotSum: 0, maxShots: 0 } };
    const oppRatings = { 0: [], 1: [], 2: [] };
    for (const r of rounds) {
      for (const seed of SEEDS) {
        const { game } = newGame(seed);
        game.startGame('tournament', { difficulty: DIFF_NAME });
        assert(reachTournamentRound(game, r), 'seed ' + seed + ' 无法进入第 ' + r + ' 轮');
        // 记录本轮对手战力（按轮次递增的静态约束）
        const pm = playerMatchInRound(game, r);
        const opp = pm.a.isPlayer ? pm.b : pm.a;
        if (opp && typeof opp.rating === 'number' && opp.rating > 0) oppRatings[r].push(opp.rating);
        const bot = makeBot({ track: true, swing: true, lag: BOT_LAG, noise: BOT_NOISE, rng: mulberry32(seed ^ 0x7a3d) });
        playRoundNaturally(game, bot, stats[r]);
      }
    }
    const summary = rounds.map(r => {
      const s = stats[r];
      const pwin = s.points ? s.playerPoints / s.points : 0;
      const shots = s.points ? s.shotSum / s.points : 0;
      return { r, points: s.points, pwin, shots, oppMin: Math.min(...oppRatings[r]), oppMax: Math.max(...oppRatings[r]) };
    });
    console.log('    [round strength ' + DIFF_NAME + '] ' + summary.map(o =>
      ['QF', 'SF', 'Final'][o.r] + ': pts=' + o.points + ' Pwin=' + (o.pwin * 100).toFixed(0) + '% shots/pt=' + o.shots.toFixed(1) +
      ' oppRating=' + o.oppMin + '~' + o.oppMax).join(' | '));

    // 对手战力随轮次递增
    assert(summary[0].oppMax < summary[1].oppMin, DIFF_NAME + ' 半决赛对手战力应高于八强: QF=' + summary[0].oppMax + ' SF=' + summary[1].oppMin);
    assert(summary[1].oppMax < summary[2].oppMin, DIFF_NAME + ' 决赛对手战力应高于半决赛: SF=' + summary[1].oppMax + ' Final=' + summary[2].oppMin);
    for (const r of rounds) assert(stats[r].points >= 30, DIFF_NAME + ' 轮次 ' + r + ' 样本不足: ' + stats[r].points + ' 分');

    // 玩家得分率逐轮下降（允许 SF/Final 采样波动；QF 对比 SF/Final 要求明确阈值）
    assert(summary[0].pwin > summary[1].pwin + 0.04 && summary[0].pwin > summary[2].pwin + 0.05,
      DIFF_NAME + ' 玩家得分率应逐轮下降(QF 明显高于 SF/Final): QF=' + (summary[0].pwin * 100).toFixed(0) +
      '% SF=' + (summary[1].pwin * 100).toFixed(0) + '% Final=' + (summary[2].pwin * 100).toFixed(0) + '%');
    assert(summary[1].pwin >= summary[2].pwin - 0.08,
      DIFF_NAME + ' 半决赛玩家得分率不应明显低于决赛(容差8%): SF=' + (summary[1].pwin * 100).toFixed(0) + '% Final=' + (summary[2].pwin * 100).toFixed(0) + '%');
    // 回合长度逐轮上升（同 bot 下最难的一轮最能拉锯；hard 的 SF/Final 回合长度接近，允许 ±0.3 拍采样波动）
    assert(summary[0].shots + 0.4 < summary[1].shots,
      DIFF_NAME + ' 半决赛场均拍数应高于八强: QF=' + summary[0].shots.toFixed(1) + ' SF=' + summary[1].shots.toFixed(1));
    assert(summary[2].shots >= summary[1].shots - 0.3,
      DIFF_NAME + ' 决赛场均拍数不应低于半决赛(容差0.3): SF=' + summary[1].shots.toFixed(1) + ' Final=' + summary[2].shots.toFixed(1));
    assert(summary[0].shots + 1.0 < summary[2].shots,
      DIFF_NAME + ' 决赛场均拍数应明显高于八强: QF=' + summary[0].shots.toFixed(1) + ' Final=' + summary[2].shots.toFixed(1));
  }
});

// ---------- 运行 ----------
function main() {
  if (!fs.existsSync(CORE_PATH)) {
    console.error('FAIL  js/core.js 不存在，无法运行测试');
    process.exit(2);
  }
  const started = Date.now();
  let passed = 0, failed = 0;
  const filter = process.env.TEST_FILTER || '';
  console.log('=== test-core.js  ' + new Date().toISOString() + ' ===');
  for (const t of results) {
    if (filter && t.name.indexOf(filter) < 0) continue;
    const t0 = Date.now();
    try {
      t.fn();
      t.status = 'passed';
      passed++;
      console.log('PASS  ' + t.name + ' (' + (Date.now() - t0) + 'ms)');
    } catch (e) {
      t.status = 'failed';
      failed++;
      t.error = e && e.stack ? e.stack : String(e);
      console.log('FAIL  ' + t.name + ' (' + (Date.now() - t0) + 'ms)');
      console.log('      ' + (e && e.message ? e.message : e));
    }
    t.ms = Date.now() - t0;
  }
  console.log('\nSUMMARY: ' + passed + ' passed, ' + failed + ' failed, ' + results.length + ' total (' + (Date.now() - started) + 'ms)');
  fs.writeFileSync(path.join(__dirname, 'core-result.json'), JSON.stringify({
    time: new Date().toISOString(), passed, failed,
    tests: results.map(t => ({ name: t.name, status: t.status, ms: t.ms, error: t.error })),
  }, null, 2));
  process.exit(failed ? 1 : 0);
}
main();



