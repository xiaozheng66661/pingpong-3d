// 浏览器交互冒烟：通过 Chrome DevTools Protocol 真实点击菜单/对阵表/暂停，捕获运行期 JS 异常
// 运行：node tests/smoke-interact.js
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT_WSL = path.resolve(__dirname, '..');
function toWin(p) {
  const m = /^\/mnt\/([a-z])\/(.*)$/.exec(p);
  if (m) return m[1].toUpperCase() + ':\\' + m[2].replace(/\//g, '\\');
  return p;
}
const ROOT_WIN = toWin(ROOT_WSL);
const INDEX_URL = 'file:///' + ROOT_WIN.replace(/\\/g, '/') + '/index.html';

const CANDIDATES = [
  { exe: '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe', win: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
  { exe: '/mnt/c/Program Files (x86)/Google/Chrome/Application/chrome.exe', win: 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe' },
  { exe: '/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', win: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' },
];

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function waitPort(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch('http://127.0.0.1:' + port + '/json/list');
      if (res.ok) return await res.json();
    } catch (e) { /* 等待启动 */ }
    await sleep(200);
  }
  throw new Error('DevTools 端口未就绪: ' + port);
}

function makeClient(ws) {
  let id = 0;
  const pending = new Map();
  const exceptions = [];
  ws.addEventListener('message', (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
      return;
    }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params && m.params.exceptionDetails;
      exceptions.push((d && (d.exception && (d.exception.description || d.exception.value) || d.text)) || 'exception');
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params && m.params.type === 'error') {
      exceptions.push('console.error: ' + (m.params.args || []).map(a => a.value || a.description || '').join(' '));
    }
  });
  return {
    exceptions,
    send(method, params) {
      return new Promise((resolve, reject) => {
        const mid = ++id;
        pending.set(mid, { resolve, reject });
        ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
        setTimeout(() => {
          if (pending.has(mid)) { pending.delete(mid); reject(new Error('CDP timeout: ' + method)); }
        }, 15000);
      });
    },
    async eval(expr) {
      const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) {
        throw new Error('eval 异常: ' + JSON.stringify(r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
      }
      return r.result ? r.result.value : undefined;
    },
  };
}

function openPage(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.addEventListener('open', () => resolve(ws));
    ws.addEventListener('error', () => reject(new Error('WebSocket 连接失败')));
  });
}

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  -- ' + detail : ''));
}

async function main() {
  const browser = CANDIDATES.find(c => fs.existsSync(c.exe));
  if (!browser) { console.log('FAIL  未找到 Chrome/Edge'); process.exit(2); }
  if (!fs.existsSync(path.join(ROOT_WSL, 'index.html'))) { console.log('FAIL  index.html 不存在'); process.exit(2); }

  const port = 9300 + Math.floor(Math.random() * 400);
  const profile = 'C:\\Users\\' + (process.env.USERNAME || 'cai') + '\\AppData\\Local\\Temp\\pp-interact-' + Date.now();
  const child = spawn(browser.exe, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--allow-file-access-from-files', '--mute-audio',
    '--window-size=1280,800',
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + profile,
    'about:blank',
  ], { stdio: 'ignore', detached: false });

  let client = null;
  try {
    let list = await waitPort(port, 20000);
    let page = list.find(t => t.type === 'page');
    if (!page) throw new Error('找不到 page target');
    const ws = await openPage(page.webSocketDebuggerUrl);
    client = makeClient(ws);
    await client.send('Runtime.enable');
    await client.send('Page.enable');
    await client.send('Page.navigate', { url: INDEX_URL });
    // 等页面加载完成并完成若干帧渲染
    for (let i = 0; i < 50; i++) {
      await sleep(200);
      try {
        const ready = await client.eval('document.readyState === "complete" && !!(window.PPUI && window.PPCore && window.PPRender && window.PPAudio)');
        if (ready) break;
      } catch (e) { /* 导航中 */ }
    }
    await sleep(800);

    const visFn = `function(id){var el=document.getElementById(id); if(!el) return false; if(el.classList.contains('hidden')) return false; var r=el.getBoundingClientRect(); return r.width>0 && r.height>0;}`;

    // 1) 菜单可见
    let menuVis = await client.eval(`(${visFn})('screen-menu')`);
    record('菜单屏可见', menuVis === true, 'screen-menu visible=' + menuVis);

    // 2) 点击「开始锦标赛」→ 应进入对阵表 bracket
    await client.eval(`document.getElementById('btn-tournament').click(); true`);
    await sleep(700);
    const brVis = await client.eval(`(${visFn})('screen-bracket')`);
    const menuHidden = await client.eval(`!(${visFn})('screen-menu')`);
    const brStatus = await client.eval(`(document.getElementById('bracket-status')||{}).textContent || ''`);
    const brMatches = await client.eval(`document.querySelectorAll('#bracket-grid .match, #bracket-grid [class*="match"]').length`);
    record('点击「开始锦标赛」后显示对阵表 bracket 屏', brVis === true && menuHidden === true, 'bracketVisible=' + brVis + ' menuHidden=' + menuHidden + ' status=' + JSON.stringify(brStatus).slice(0, 60));
    record('对阵表渲染出比赛场次与状态文案', brMatches >= 4 && /四分之一决赛|当前轮次/.test(brStatus), 'matchNodes=' + brMatches + ' status=' + JSON.stringify(brStatus).slice(0, 80));
    try {
      const bshot = await client.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(__dirname, 'screenshot-bracket.png'), Buffer.from(bshot.data, 'base64'));
    } catch (e) { /* 截屏失败不影响主判定 */ }

    // 3) 点击「进入四分之一决赛」→ 进入 match 屏（HUD）
    const nextBtnText = await client.eval(`(document.getElementById('btn-bracket-next')||{}).textContent || ''`);
    await client.eval(`document.getElementById('btn-bracket-next').click(); true`);
    await sleep(700);
    const hudVis = await client.eval(`(${visFn})('hud')`);
    const brHidden = await client.eval(`!(${visFn})('screen-bracket')`);
    const roundName = await client.eval(`(document.getElementById('hud-round-name')||{}).textContent || ''`);
    record('对阵表确认后进入比赛 HUD（四分之一决赛）', brVis === true && hudVis === true && brHidden === true && /四分之一决赛/.test(roundName),
      'bracketShownBefore=' + brVis + ' hudVisible=' + hudVis + ' bracketHidden=' + brHidden + ' round=' + JSON.stringify(roundName) + ' btn=' + JSON.stringify(nextBtnText).slice(0, 30));

    // 4) 鼠标手势发球（v1.5）：canvas 按下 → 上挑拖动(+70,-70px) → 松开；应触发旋转发球并显示击球类型标签「上旋弧圈」
    await client.eval(`(function(){
      var c=document.getElementById('game-canvas'); var r=c.getBoundingClientRect();
      var cx=r.left+r.width/2, cy=r.top+r.height/2;
      c.dispatchEvent(new MouseEvent('mousedown',{button:0,clientX:cx,clientY:cy,bubbles:true}));
      window.dispatchEvent(new MouseEvent('mousemove',{clientX:cx+70,clientY:cy-70,bubbles:true}));
      window.dispatchEvent(new MouseEvent('mouseup',{button:0,clientX:cx+70,clientY:cy-70,bubbles:true}));
      return true;
    })()`);
    // 轮询 stroke-tag：serveToss 0.3s 后 serve 事件才带 stroke；期间 UI 可能先闪一次旧 lastStroke 标签，这里等待目标标签出现
    const seenTags = [];
    let tag = null;
    for (let i = 0; i < 18; i++) {
      await sleep(80);
      const t = await client.eval(`(function(){var el=document.getElementById('stroke-tag'); if(!el) return null; return {text:el.textContent||'', cls:el.className||''};})()`);
      if (t && /show/.test(t.cls) && t.text) {
        const key = t.text + '|' + t.cls;
        if (seenTags.indexOf(key) < 0) seenTags.push(key);
        if (t.text === '上旋弧圈' && /topspin/.test(t.cls || '')) { tag = t; break; }
      }
    }
    record('拖拽手势发球（上挑）显示击球类型标签「上旋弧圈」', !!tag, 'seen=' + JSON.stringify(seenTags));
    await sleep(1500);
    const hudStill = await client.eval(`(${visFn})('hud')`);
    record('手势发球后比赛运行无异常且停留在比赛屏', hudStill === true && client.exceptions.length === 0, 'hud=' + hudStill + ' exceptions=' + client.exceptions.length);

    // 5) Esc 暂停 → 暂停面板可见 → 点击返回菜单
    await client.eval(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true})); true`);
    await sleep(500);
    const pauseVis = await client.eval(`(${visFn})('pause-overlay')`);
    await client.eval(`var b=document.getElementById('btn-pause-menu'); if(b) b.click(); true`);
    await sleep(600);
    const backMenu = await client.eval(`(${visFn})('screen-menu')`);
    record('Esc 暂停显示暂停面板，返回菜单生效', pauseVis === true && backMenu === true, 'pauseVisible=' + pauseVis + ' menuVisible=' + backMenu);

    // 6) 快速友谊赛：点击后直接进入 match，空格发球；鼠标移到右侧让对手得分，跑几秒真实对局
    await client.eval(`document.getElementById('btn-quick').click(); true`);
    await sleep(700);
    const quickHud = await client.eval(`(${visFn})('hud')`);
    const quickRound = await client.eval(`(document.getElementById('hud-round-name')||{}).textContent || ''`);
    record('点击「快速友谊赛」进入 HUD（友谊赛）', quickHud === true && /友谊赛/.test(quickRound), 'hud=' + quickHud + ' round=' + JSON.stringify(quickRound));
    await client.eval(`(function(){var c=document.getElementById('game-canvas');var r=c.getBoundingClientRect();window.dispatchEvent(new MouseEvent('mousemove',{clientX:r.left+r.width-3,clientY:r.top+r.height/2,bubbles:true}));return true;})()`);
    await client.eval(`window.dispatchEvent(new KeyboardEvent('keydown',{key:' ',code:'Space',bubbles:true})); true`);
    await sleep(120);
    await client.eval(`window.dispatchEvent(new KeyboardEvent('keyup',{key:' ',code:'Space',bubbles:true})); true`);
    await sleep(1200);
    // 回合中再模拟一次下切拖拽挥拍，验证手势路径运行期无异常
    await client.eval(`(function(){
      var c=document.getElementById('game-canvas'); var r=c.getBoundingClientRect();
      var cx=r.left+r.width*0.4, cy=r.top+r.height*0.6;
      c.dispatchEvent(new MouseEvent('mousedown',{button:0,clientX:cx,clientY:cy,bubbles:true}));
      window.dispatchEvent(new MouseEvent('mousemove',{clientX:cx-20,clientY:cy+90,bubbles:true}));
      window.dispatchEvent(new MouseEvent('mouseup',{button:0,clientX:cx-20,clientY:cy+90,bubbles:true}));
      return true;
    })()`);
    await sleep(5800);
    const hudAfter = await client.eval(`({sp:(document.getElementById('hud-score-player')||{}).textContent, sa:(document.getElementById('hud-score-ai')||{}).textContent, rally:(document.getElementById('hud-rally')||{}).textContent, msg:(document.getElementById('hud-message')||{}).textContent, hudVisible:(${visFn})('hud')})`);
    record('真实对局运行 7s 无 JS 异常且 HUD 仍在比赛屏', hudAfter && hudAfter.hudVisible === true && client.exceptions.length === 0, JSON.stringify(hudAfter));

    // 截一张比赛中的图
    try {
      const shot = await client.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(__dirname, 'screenshot-match.png'), Buffer.from(shot.data, 'base64'));
    } catch (e) { /* 截屏失败不影响主判定 */ }

    record('交互全程无 JS 异常 / console.error', client.exceptions.length === 0, client.exceptions.slice(0, 3).join(' | '));

    const failed = results.filter(r => !r.ok);
    console.log('\nINTERACT SUMMARY: ' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed');
    fs.writeFileSync(path.join(__dirname, 'smoke-interact-result.json'), JSON.stringify({
      time: new Date().toISOString(), browser: browser.win, results, exceptions: client.exceptions,
    }, null, 2));
    process.exitCode = failed.length ? 1 : 0;
  } catch (e) {
    console.log('FAIL  交互冒烟执行异常: ' + (e && e.stack || e));
    record('交互冒烟执行', false, String(e && e.message || e));
    process.exitCode = 2;
  } finally {
    try { client && await client.send('Browser.close'); } catch (e) { /* ignore */ }
    try { child.kill(); } catch (e) { /* ignore */ }
    await sleep(300);
    try { process.exit(process.exitCode || 0); } catch (e) { /* ignore */ }
  }
}

main();
