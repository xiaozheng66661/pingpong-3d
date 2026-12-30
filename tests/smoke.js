// 浏览器冒烟检查：用 Windows 本机 Chrome/Edge headless 打开 file:// index.html
// 检查 DOM 渲染、console 报错、截屏。由 node tests/smoke.js 运行。
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const ROOT_WSL = path.resolve(__dirname, '..');
// WSL 路径 -> Windows 路径（/mnt/c/... -> C:\...）
function toWin(p) {
  const m = /^\/mnt\/([a-z])\/(.*)$/.exec(p);
  if (m) return m[1].toUpperCase() + ':\\' + m[2].replace(/\//g, '\\');
  return p;
}

const ROOT_WIN = toWin(ROOT_WSL);
const INDEX_URL = 'file:///' + ROOT_WIN.replace(/\\/g, '/') + '/index.html';
const SCREENSHOT_WSL = path.join(__dirname, 'screenshot.png');
const SCREENSHOT_WIN = toWin(SCREENSHOT_WSL);

const CANDIDATES = [
  { exe: '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe', win: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
  { exe: '/mnt/c/Program Files (x86)/Google/Chrome/Application/chrome.exe', win: 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe' },
  { exe: '/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', win: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' },
  { exe: '/mnt/c/Program Files/Microsoft/Edge/Application/msedge.exe', win: 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe' },
];

// WSL 里启动 Windows 程序要用 /mnt 路径作可执行文件，参数里的路径用 Windows 形式
function findBrowser() {
  for (const c of CANDIDATES) {
    if (fs.existsSync(c.exe)) return c;
  }
  return null;
}

function run(browser, args) {
  const r = spawnSync(browser.exe, args, { encoding: 'utf8', timeout: 90000, maxBuffer: 32 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error };
}

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  -- ' + detail : ''));
}

function main() {
  const browser = findBrowser();
  if (!browser) {
    console.log('FAIL  未找到 Chrome/Edge');
    process.exit(2);
  }
  const profile = 'C:\\Users\\' + (process.env.USERNAME || 'cai') + '\\AppData\\Local\\Temp\\pp-smoke-profile-' + Date.now();
  const baseArgs = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--allow-file-access-from-files',
    '--user-data-dir=' + profile,
  ];

  if (!fs.existsSync(path.join(ROOT_WSL, 'index.html'))) {
    console.log('FAIL  index.html 不存在');
    process.exit(2);
  }

  // 1) dump-dom + 日志
  const domRun = run(browser, baseArgs.concat([
    '--enable-logging=stderr',
    '--v=0',
    '--virtual-time-budget=6000',
    '--window-size=1280,800',
    '--dump-dom',
    INDEX_URL,
  ]));
  fs.writeFileSync(path.join(__dirname, 'dom-dump.html'), domRun.stdout || '');
  fs.writeFileSync(path.join(__dirname, 'smoke-stderr.log'), domRun.stderr || '');

  record('headless 进程正常退出', domRun.status === 0 && !domRun.error,
    'status=' + domRun.status + (domRun.error ? ' err=' + domRun.error.message : ''));

  const dom = domRun.stdout || '';
  record('DOM 非空且含 <canvas id="game-canvas">',
    /<canvas[^>]*id=["']game-canvas["']/.test(dom),
    'domLen=' + dom.length);

  // 脚本加载情况：检查 index.html 中的 script 是否都存在于磁盘
  const html = fs.existsSync(path.join(ROOT_WSL, 'index.html'))
    ? fs.readFileSync(path.join(ROOT_WSL, 'index.html'), 'utf8') : '';
  const srcs = [...html.matchAll(/<script[^>]*\ssrc=["']([^"']+)["']/g)].map(m => m[1]);
  const missingScripts = srcs.filter(s => !/^https?:/.test(s) && !fs.existsSync(path.join(ROOT_WSL, s)));
  record('index.html 引用的本地脚本都存在', srcs.length >= 4 && missingScripts.length === 0,
    'scripts=' + srcs.join(',') + (missingScripts.length ? ' missing=' + missingScripts.join(',') : ''));
  record('index.html 不引用外部网络资源',
    !/(https?:)?\/\/[^"'\s]+\.(js|css|png|jpg|glb|gltf|mp3|wav|ogg)/i.test(html),
    '');

  // JS 报错：headless 会把 console 输出打到 stderr，形如 "CONSOLE(1)] ..." 或 "Uncaught"
  const stderr = domRun.stderr || '';
  const errLines = stderr.split(/\r?\n/).filter(l =>
    /Uncaught|TypeError|ReferenceError|SyntaxError|RangeError|PPCore is not defined|PPRender is not defined|PPUI is not defined|PPAudio is not defined|ERROR:CONSOLE/i.test(l));
  record('无 JS 运行时错误 / console error', errLines.length === 0,
    errLines.slice(0, 5).join(' | '));

  // 关键 UI 节点：出现基础覆盖层与二维菜单/文案
  const idSet = new Set([...dom.matchAll(/\sid=["']([^"']+)["']/g)].map(m => m[1]));
  fs.writeFileSync(path.join(__dirname, 'dom-ids.json'), JSON.stringify([...idSet].sort(), null, 2));
  const overlayIds = [...idSet].filter(id => /overlay|menu|hud|bracket|result|champion|ui/i.test(id));
  record('存在 UI 覆盖层节点', overlayIds.length > 0, 'overlayIds=' + overlayIds.join(','));
  const hasMenuText = /menu|菜单|开始游戏|友谊赛|锦标赛|快速/ .test(dom);
  record('首屏渲染出菜单文案', hasMenuText,
    /menu|菜单/i.test(dom) ? 'matched' : 'no menu text found');

  // 2) 截屏
  if (fs.existsSync(SCREENSHOT_WSL)) fs.unlinkSync(SCREENSHOT_WSL);
  const shotRun = run(browser, baseArgs.concat([
    '--virtual-time-budget=6000',
    '--window-size=1280,800',
    '--hide-scrollbars',
    '--screenshot=' + SCREENSHOT_WIN,
    INDEX_URL,
  ]));
  const shotOk = fs.existsSync(SCREENSHOT_WSL) && fs.statSync(SCREENSHOT_WSL).size > 3000;
  record('headless 截屏生成 tests/screenshot.png', shotOk,
    shotOk ? ('bytes=' + fs.statSync(SCREENSHOT_WSL).size) : ('status=' + shotRun.status + ' stderr=' + (shotRun.stderr || '').slice(0, 300)));

  // 汇总
  const failed = results.filter(r => !r.ok);
  console.log('\nSMOKE SUMMARY: ' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed');
  fs.writeFileSync(path.join(__dirname, 'smoke-result.json'), JSON.stringify({
    url: INDEX_URL, browser: browser.win, time: new Date().toISOString(),
    results, domIds: [...idSet].sort(), errorLines: errLines,
  }, null, 2));
  process.exit(failed.length ? 1 : 0);
}

main();
