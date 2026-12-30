// 启动与主循环：把输入、核心逻辑、渲染、UI、音效粘在一起
(function () {
  'use strict';

  var canvas = null;
  var game = null;
  var lastTime = 0;
  // 鼠标横向增益：缩小从屏幕中心打到台角的鼠标行程
  var MOUSE_GAIN = 1.35;
  var keyLeft = false;
  var keyRight = false;
  var keyUp = false;
  var keyDown = false;

  // 鼠标在画布上的横向位置换算为 -1..1 的目标值，驱动球拍
  function handlePointerMove(e) {
    if (!game || !canvas) return;
    var rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    var nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    var ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    nx = Math.max(-1, Math.min(1, nx * MOUSE_GAIN));
    ny = Math.max(-1, Math.min(1, ny));
    game.setPaddleTarget(nx);
    if (typeof game.setPaddleY === 'function') game.setPaddleY(ny);
  }

  // 键盘左右移动通过 setPaddleTarget 连续推進
  function pushKeyboardAxis(dt) {
    if (!game) return;
    var axis = (keyRight ? 1 : 0) - (keyLeft ? 1 : 0);
    var vAxis = (keyDown ? 1 : 0) - (keyUp ? 1 : 0);
    if (axis !== 0) {
      // 用当前目标值累加，保持与鼠标同一套目标值语义
      var cur = typeof game.getPaddleTarget === 'function' ? game.getPaddleTarget() : 0;
      var next = Math.max(-1, Math.min(1, cur + axis * dt * 2.4));
      game.setPaddleTarget(next);
      if (typeof game.setSpinInput === 'function') game.setSpinInput(axis);
    } else if (typeof game.setSpinInput === 'function') {
      game.setSpinInput(0);
    }
    if (vAxis !== 0 && typeof game.setPaddleY === 'function') {
      var curY = typeof game.getPaddleY === 'function' ? game.getPaddleY() : 0;
      game.setPaddleY(Math.max(-1, Math.min(1, curY + vAxis * dt * 2.4)));
    }
  }

  function onKeyDown(e) {
    if (typeof PPAudio !== 'undefined' && PPAudio.unlock) PPAudio.unlock();
    if (e.repeat) {
      // 长按方向键仍要驱动移动，但确认/暂停/发球/挥拍只认按下沿
      var rk = e.key;
      if (rk === 'a' || rk === 'A' || rk === 'ArrowLeft' || rk === 'd' || rk === 'D' || rk === 'ArrowRight' ||
          rk === 'w' || rk === 'W' || rk === 'ArrowUp' || rk === 's' || rk === 'S' || rk === 'ArrowDown') {
        e.preventDefault();
      }
      return;
    }
    var k = e.key;
    if (k === 'a' || k === 'A' || k === 'ArrowLeft') { keyLeft = true; e.preventDefault(); }
    else if (k === 'd' || k === 'D' || k === 'ArrowRight') { keyRight = true; e.preventDefault(); }
    else if (k === 'w' || k === 'W' || k === 'ArrowUp') { keyUp = true; e.preventDefault(); }
    else if (k === 's' || k === 'S' || k === 'ArrowDown') { keyDown = true; e.preventDefault(); }
    else if (k === ' ' || k === 'Spacebar') {
      e.preventDefault();
      if (!e.repeat && game) {
        if (game.state.screen === 'match' && game.state.phase === 'serveReady' && game.state.server === 'player') {
          game.startServe();
        } else {
          game.setSwing(true);
        }
      }
    } else if (k === 'Escape' || k === 'p' || k === 'P') {
      if (game && game.state.screen === 'match') game.togglePause();
    } else if (k === 'Enter') {
      // 非比赛屏的 Enter 确认；match 屏内的 matchOver/gameOver 由 ui.js 自行监听处理
      if (game && game.state.screen !== 'match') game.confirm();
    }
  }

  function onKeyUp(e) {
    var k = e.key;
    if (k === 'a' || k === 'A' || k === 'ArrowLeft') keyLeft = false;
    else if (k === 'd' || k === 'D' || k === 'ArrowRight') keyRight = false;
    else if (k === 'w' || k === 'W' || k === 'ArrowUp') keyUp = false;
    else if (k === 's' || k === 'S' || k === 'ArrowDown') keyDown = false;
    else if (k === ' ' || k === 'Spacebar') {
      if (game) game.setSwing(false);
    }
  }

  function bindInput() {
    window.addEventListener('mousemove', handlePointerMove);
    canvas.addEventListener('mousedown', function (e) {
      if (typeof PPAudio !== 'undefined' && PPAudio.unlock) PPAudio.unlock();
      if (e.button !== 0) return;
      if (!game) return;
      if (game.state.screen === 'match' && game.state.phase === 'serveReady' && game.state.server === 'player') {
        game.startServe();
      } else {
        game.setSwing(true);
      }
    });
    window.addEventListener('mouseup', function () {
      if (game) game.setSwing(false);
    });
    canvas.addEventListener('touchstart', function (e) {
      if (typeof PPAudio !== 'undefined' && PPAudio.unlock) PPAudio.unlock();
      if (e.touches && e.touches.length) {
        handlePointerMove(e.touches[0]);
        if (game) {
          if (game.state.screen === 'match' && game.state.phase === 'serveReady' && game.state.server === 'player') game.startServe();
          else game.setSwing(true);
        }
      }
    }, { passive: true });
    canvas.addEventListener('touchmove', function (e) {
      if (e.touches && e.touches.length) handlePointerMove(e.touches[0]);
    }, { passive: true });
    canvas.addEventListener('touchend', function () {
      if (game) game.setSwing(false);
    });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    // 菜单按钮等 DOM 交互同样解锁音频
    window.addEventListener('pointerdown', function () {
      if (typeof PPAudio !== 'undefined' && PPAudio.unlock) PPAudio.unlock();
    }, true);
  }

  function loop(now) {
    requestAnimationFrame(loop);
    if (!game) return;
    if (!lastTime) lastTime = now;
    var dt = Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;

    // 暂停或非比赛界面时不推进物理，但保留时间轴以便 UI 动画
    if (game.state.screen === 'match' && !game.state.paused) {
      // 键盘按住时以键盘为准覆盖鼠标目标
      if (keyLeft || keyRight || keyUp || keyDown) pushKeyboardAxis(dt);
    }

    game.update(dt);
    var events = game.drainEvents ? game.drainEvents() : [];
    if (events.length) {
      if (typeof PPAudio !== 'undefined' && PPAudio.consume) PPAudio.consume(events);
      if (typeof PPRender !== 'undefined' && PPRender.consume) PPRender.consume(events);
      if (typeof PPUI !== 'undefined' && PPUI.consume) PPUI.consume(events);
    }
    if (typeof PPRender !== 'undefined' && PPRender.frame) PPRender.frame(game, dt);
    if (typeof PPUI !== 'undefined' && PPUI.frame) PPUI.frame(game, dt);
  }

  function boot() {
    canvas = document.getElementById('game-canvas');
    if (!canvas) return;
    game = PPCore.createGame({ canvas: canvas });
    if (typeof PPRender !== 'undefined' && PPRender.init) PPRender.init(canvas, game);
    if (typeof PPUI !== 'undefined' && PPUI.init) PPUI.init(game);
    if (typeof PPAudio !== 'undefined' && PPAudio.init) PPAudio.init();
    bindInput();
    requestAnimationFrame(loop);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
