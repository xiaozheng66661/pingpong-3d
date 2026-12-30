# 3D 乒乓球锦标赛 — 设计契约（v1）

纯 HTML + 本地 three.min.js（r128, UMD），classic `<script>` 标签，**不用 ES module、不用构建工具、不用网络**，双击 index.html 即可运行。

## 文件归属（唯一写者，禁止跨文件改）

| 文件 | 负责人 | 内容 |
|---|---|---|
| `index.html` | frontend | 页面骨架、DOM 覆盖层容器、脚本加载顺序 |
| `css/style.css` | frontend | 全部 UI 样式 |
| `js/render.js` | frontend | three.js 场景/球台/球拍/球/特效/相机 |
| `js/ui.js` | frontend | 菜单、对阵表、HUD、结算、冠军页 DOM 逻辑 |
| `js/audio.js` | frontend | WebAudio 合成音效（无外部资源） |
| `js/core.js` | gameplay | 纯逻辑：物理、手感、规则、AI、赛程（无 DOM、无 three） |
| `js/main.js` | lead | 启动、主循环、模块粘合 |
| `tests/*` | tester | 逻辑测试与浏览器冒烟检查 |
| `DESIGN.md` | lead | 本契约 |

## 坐标系与常量（core 给出，render 照用）

- 球台面为 `y=0` 平面；球台长 2.74（沿 Z，-1.37 为 AI 半台，+1.37 为玩家半台），宽 1.525（X 方向 -0.7625..+0.7625）
- 球网位于 `z=0`，网高 `0.1525`
- 玩家在 +Z 半台，AI 在 -Z 半台；玩家球拍位于 `z≈+1.55`，AI 球拍 `z≈-1.55`
- 球半径 `0.02`；桌面视觉高度 `y=0.76`（render 自行加偏移）
- 限制 `y >= 0` 为桌面平面（球落桌反弹），地板在 `y=-0.76`

## 全局对象与启动流程

`index.html` 脚本顺序：`three.min.js` → `core.js` → `render.js` → `ui.js` → `audio.js` → `main.js`。

- `core.js` 暴露 `window.PPCore = { createGame(opts) -> game, CONST }`
- `render.js` 暴露 `window.PPRender = { init(canvas, game), frame(game, dt), consume?(events) }`
- `ui.js` 暴露 `window.PPUI = { init(game), frame(game, dt), consume?(events) }`
- `audio.js` 暴露 `window.PPAudio = { init(), consume(events), unlock() }`
- `main.js`（lead 写）：`const game = PPCore.createGame({}); PPRender.init(canvas, game); PPUI.init(game); PPAudio.init();`
  循环：`dt = Math.min(clock.getDelta(), 0.05)` → `game.update(dt)` → `const ev = game.drainEvents()` → `PPAudio.consume(ev)` → `PPRender.consume?.(ev)` → `PPUI.consume?.(ev)` → `PPRender.frame(game, dt)` → `PPUI.frame(game, dt)`。
  首屏任意点击/按键（canvas 外也含 window pointerdown）调用 `PPAudio.unlock()`。
- UI 只通过 `game.*` 方法改状态，禁止直接改 `game.state` 内数值；读取可随意。

## game 对外 API（core 实现）

- `game.state`：形状见下（每帧可读）
- `game.update(dt)`：推进一帧（主循环唯一调用者）
- `game.drainEvents()`：取出并清空事件数组 `[{type, ...payload}]`
- `game.setPaddleTarget(nx)`：nx ∈ [-1,1]，鼠标/键盘换算后的目标横坐标（映射到 x∈[-0.85,0.85]）
- `game.getPaddleTarget()`：**必需**，返回当前目标 nx ∈ [-1,1]（main.js 键盘横移累加依赖）
- `game.setPaddleY(ny)`：ny ∈ [-1,1]，鼠标/键盘换算的纵向意图，影响击球深浅（ny=-1 屏幕顶 = 打深）
- `game.getPaddleY()`：**必需**，返回当前目标 ny ∈ [-1,1]
- `game.setSwing(active)`：true=开始挥拍手势，false=结束/触发；v1.5 起 serveReady 且玩家发球时 `setSwing(true)` 不再立即发球（等 `setSwing(false)` 按手势结算；`startServe()` 仍为立即平击发球）
- `game.setSpinInput(s)`：s ∈ [-1,1]，仅键盘 A/D 来源的侧旋意图；鼠标侧旋由 core 根据球拍目标速度自行推导
- `game.setKey(action, down)`：action ∈ `'left'|'right'|'up'|'down'|'swing'|'pause'|'confirm'`
- `game.startGame(mode, opts)`：mode `'quick'|'tournament'`；opts `{difficulty:'easy'|'normal'|'hard'}`；从菜单进入并进入 serve 阶段
- `game.startServe()`：玩家发球阶段调用（点击/空格/挥拍）触发抛球发球
- `game.confirm()`：过场确认（按当前 screen 分派；0.25s 去抖；menu 上无操作）
- `game.toMenu()` / `game.togglePause()`
- `game.setDifficulty(d)`：'easy'|'normal'|'hard'
- `paused` 时 `update(dt)` 直接早退；非 match 界面 `update` 只推进 `timestamp`
- 发球擦网：`netTouched` 后只要最终落对方台即有效（不重发）；落己方台/出界则发球方失分
- quick 模式赛制：BO3（gamesToWin=2），roundName='友谊赛'；屏幕流转：menu → match → quickResult → menu
- 赛事屏幕流转（v1.3 实际实现，23 项测试锁定）：menu → startGame('tournament') → screen='bracket'（phase='idle'，显示首轮对阵）→ confirm() → match/serveReady。玩家赢下 QF/SF → screen='matchResult'（含本场局分/胜负；tournament.roundIndex 暂留刚打完轮）→ confirm() 时推进 roundIndex+1、更新 roundName/下一轮对阵并发 roundAdvance → screen='bracket' → confirm() → 下一轮 match/serveReady。玩家输球 → screen='matchResult'（matchResult.placement ∈ '八强'|'四强'|'亚军'，决赛负时 tournament.champion 为 AI 名并触发 champion{isPlayer:false}）→ confirm() → bracket → confirm() → menu。赢决赛 → screen='champion' + champion 事件（placement='冠军'）→ confirm() → menu。quick：match → quickResult（placement '获胜'|'落败'）→ confirm() → menu。`matchResult.rank` 保留 5/3/2/1。
- `tournament.placement`：'八强'|'四强'|'亚军'|'冠军'（玩家名次）；`stats` 按整场累计（startGame 重置），`maxRally` 为不含发球拍的连续对拉最大拍数
- 球的状态机、判罚顺序与手感/AI 参数详见 `docs/review.md` §2、§4（作为实现基准）

### game.state 结构

```js
{
  screen: 'menu' | 'match' | 'bracket' | 'matchResult' | 'champion' | 'quickResult',
  phase: 'idle' | 'serveReady' | 'serveToss' | 'rally' | 'point' | 'gameOver' | 'matchOver',
  paused: false,
  mode: 'quick' | 'tournament',
  difficulty: 'normal',
  roundName: '四分之一决赛' | '半决赛' | '决赛' | '友谊赛',
  opponentName: '林小快',
  matchFormat: { gamesToWin: 2, pointsToWin: 11, winBy: 2 },
  server: 'player' | 'ai',
  score: {
    player: 0, ai: 0,            // 当前局得分
    gamesPlayer: 0, gamesAi: 0,  // 已赢局数
  },
  ball: { x, y, z, vx, vy, vz, active, lastHitBy: 'player'|'ai'|'none', trail: [{x,y,z}, ...] },
  paddle: { player: { x, z }, ai: { x, z } },
  rally: { hits: 0, lastHitter: 'player'|'ai'|'none' },
  serveHud: { awaitingPlayer: true, text: '点击发球' },
  timestamp: number,             // 累计时间，用于动画
  message: '' | '制胜分!' | '擦网!' ...,
  stats: { playerPoints: 0, aiPoints: 0, maxRally: 0, aces: 0, winners: 0 },
  tournament: {
    active: true,
    roundIndex: 0,               // 0=八强 1=半决赛 2=决赛
    rounds: [ { name:'四分之一决赛', matches:[ {a:{name,rating,isPlayer}, b:{...}, winner:'a'|'b'|null, scoreText:'2:1'} ] } ],
    champion: { name, isPlayer } | null,
    placement: '八强' | '四强' | '亚军' | '冠军' | null,
    lastMatchResult: { won: true, opponentName, gamesPlayer, gamesAi } | null,
  },
  matchResult: { won, opponentName, gamesPlayer, gamesAi, rounds: [...] } | null,
}
```

### 事件（drainEvents 返回，render/ui/audio 各自消费）

`{type:'hit', by:'player'|'ai', power, x,y,z}`、`{type:'bounce', on:'table'|'floor'|'net', x,y,z}`、`{type:'net'}`、`{type:'score', by:'player'|'ai', kind:'winner'|'error'|'ace'}`、`{type:'gameOver', by}`、`{type:'matchOver', won}`、`{type:'serve', by}`、`{type:'screen', screen}`、`{type:'roundAdvance', ...}`、`{type:'champion', name, isPlayer}`、`{type:'ui', name:'click'|'hover'|'countdown'}`。

## 竞赛规则（core 实现）

- 11 分制，先到 11 且领先 2 分胜该局；10-10 后每球轮换发球，其余每 2 分轮换发球；每局结束交换发球方
- 每场比赛：八强 BO3（先赢 2 局）、半决赛 BO3、决赛 BO5（先赢 3 局）
- 赛事：8 人单败淘汰（玩家 + 7 名 AI 选手，带中文名与战力值）。玩家的对手按轮次难度递增；其余对阵按战力值随机模拟并推进。玩家输球 → 赛事结束显示被淘汰与名次；赢下决赛 → champion 页
- 发球：玩家发球时先 `serveReady`，玩家按挥拍/点击触发 `serveToss`，球必须先在己方台弹一次过网到对方台（简化：自动给出合规弧线，落点可被玩家横向移动微调），对方没接住玩家得分
- 击球：球进入玩家半台弹起后靠近球拍，自动击球（鼠标控制落点/方向），挥拍（点击/空格）给力量与旋转加成；球未过网/出界/落己方台 → 对方得分；擦网落对方台 → 有效（擦网事件）

## 手感要求（重点验收项）

1. 鼠标移动跟手（v1.4：横向增益 1.35，球拍用指数平滑 45/s 跟随；render 比赛时不再二次平滑），不抖动、延迟 ≤ ~50ms（90% 跟随）
2. 球拍击球点决定出球角度：左/右挥动改变横向落点，竖向偏移改变深浅
3. 挥拍时机在球拍附近 ±0.15s 内有力量增益（1.0 → 1.35 倍），并有命中反馈
4. 球有侧旋/弧线（简化 Magnus 横向加速度），飞行轨迹平滑；击中/弹桌/得分有音效 + 粒子/震屏反馈
5. 60fps 稳定：几何体复用，不每帧 new，粒子池上限
6. AI 三档：easy 反应慢/失误多、normal 均衡可拉锯、hard 预判准落点刁；AI 移动有明显但可读的平滑轨迹

## 测试要求（tester）

- `tests/test-core.js`（node 运行，vm 注入 window 加载 core.js）：规则边界（10-10 轮换发球、win by 2、BO3/BO5、服务轮换）、赛事推进（玩家各轮胜负分支、AI 模拟、冠军/淘汰）、物理不变量（无 NaN、球不穿网、得分归属正确）、AI 能回球且难度差异可测
- 浏览器冒烟：chrome/edge headless 打开 file:// index.html，`--dump-dom` 检查关键 UI 节点、无 JS 崩溃
- 输出 `tests/REPORT.md` 结论与问题清单

## 挥拍手势与旋转体系（v1.5，轻量四招 A）

### 输入与 API
- 鼠标左键按下 = 开始挥拍手势；按住拖动产生向量（屏幕像素：`dx` 向右为正，`dy` 向下为正）；松开 = 触发/结束挥拍。
- `game.setSwing(true)`：开始手势（记录按下时刻、向量清零）；比赛屏 `serveReady` 且玩家发球时**不再立即发球**，改为等 `setSwing(false)`（空格/直接调 `startServe()` 仍为立即平击发球）。
- `game.setSwingVector(dxPx, dyPx)`：拖动中由 main.js 持续传入相对按下点的像素位移。core 归一化：`nx=clamp(dx/120,-1,1)`、`nyTop=clamp(-dy/120,-1,1)`（上挑为正）。
- `game.setSwing(false)`：结束手势。发球时：`mag≥0.05` 的拖动向量 → 按手势旋转发球，`mag<0.05` → 平击发球；发球速度不受 hold 影响（仅旋转由手势决定）。击球时：松开后 0.18s 内触球仍按本次手势结算（轻点/快拨也能带上手势），手势快照需跨 `TOSS_TIME` 保存用于发球；按住期间触球即时按当前向量结算。未做手势且无近期松开 → 自动平击（power=1.0）。
- `state.gesture = { active, dx, dy, nx, nyTop, hold, stroke }`（每帧可读；`stroke ∈ 'flat'|'topspin'|'backspin'|'sidespin'`）。
- 键盘兼容：空格=平击挥拍/发球；W/S/A/D 仍控制纵向深浅与键盘侧旋。

### 技巧判定（玩家）
- `mag = sqrt(nx²+nyTop²)`；`spinTop = nyTop`（正=上旋），`spinSide = clamp(nx + motionSpin + spinInput, -1, 1)`（侧旋沿用球拍横移+键盘），均钳 ±1。
- 展示分类 `stroke`：`|nyTop|≥0.22 且 |nyTop|≥|nx|` → 上旋(topspin)/下旋(backspin)；否则 `|nx|≥0.22` → sidespin；否则 flat。斜向拖动可同时带主旋+副旋（物理同时生效）。
- 力量 `power = 1 + 0.35*clamp(max(timingBonus, gestureBonus),0,1)`：
  - `timingBonus`：节奏加分（0~1）——触球时手势仍按住或松开未超过 0.18s，且按下时刻在触球前 ±0.15s 窗口内按 `1 - |t触球 - t按下|/0.15` 线性衰减（按住触球时 `t松开:=t触球`，窗口=按下后 0~0.15s 内触球）；超过窗口为 0。实现细节由 gameplay 定，范围钳 0~1。
  - `gestureBonus = clamp(0.55*min(mag,1) + 0.45*clamp(hold/0.45,0,1), 0, 1)`（拉得越足/按得越久越有劲）
- 落点仍由击球点偏移+球拍纵向深浅决定并钳在台内；手势主要改旋转轴与力量。注意拖拽时鼠标位置仍驱动球拍：上挑会同时略增深浅（偏深）、横拉会略移拍位，此为自然耦合（上旋偏深/下旋偏短），文档确认保留。120px 归一化阈值以 CSS 像素为准（高分屏如需可后续按 canvas 尺寸缩放）。

### 旋转物理（需可测）
- 球新增两轴旋转 `state.ball.spin = { side, top }`（±1）；每 0.1s 衰减 ×0.92。
- 上旋（top>0）：飞行附加向下加速度 `ay -= top*3.0`；弹桌后沿飞行方向加速 `vz *= 1 + 0.24*top*(方向符号处理)`，弹起略低（×`0.78*(1-0.10*top)`）。
- 下旋（top<0）：飞行略上飘（同上公式符号自然）；弹桌后减速 `vz *= 1 + 0.24*top`（top<0 → 减速/回缩感），弹起略高（×`0.78*(1-0.10*top)`）。
- 侧旋：沿用横向 Magnus `ax = side*2.5`，弹桌后可保留部分侧向偏移（不强求）。
- `solveShot` 求初速时计入 `spinTop` 的竖直加速度与 `spinSide` 的横向漂移，保证目标落点仍在台内且过网；发球 `solveServe` 同理（先弹己方台再落对方台合规）。
- 发球旋转：手势 `nyTop/nx` 给发球带对应旋转（上下/侧旋），落点仍微调自玩家站位。

### AI 也会用
- easy：以平击为主、偶尔轻下旋；normal：平击/上旋/下旋/侧旋混合；hard：多上旋进攻（弧线更冲）+ 下旋变化+ 大角；保持三档与轮次难度递增可测。
- AI 击球 `hit` 事件同样带 `stroke/spinSide/spinTop`。

### 事件与状态扩展
- `hit` 事件追加 `stroke, spinSide, spinTop`；`serve` 事件追加 `stroke, spinSide, spinTop`。
- `state.lastStroke`（最近一次玩家击球/发球的 stroke，用于 HUD 提示）。

### 表现（frontend）
- 球拍姿态随 `state.gesture.nyTop` 实时倾：上挑=拍面前倾，下切=后仰；横向拖动=侧摆；挥拍动画方向随手势（上挑/下切/横挥），不再是固定前探。
- 球旋转视觉：上/下旋拖尾弧度变化即可；不必做球体纹理旋转。
- UI：操作说明面板更新手势玩法；可选在命中瞬间显示一次击球类型小标签（如"上旋弧圈"/"下旋搓球"/"侧旋"/"快攻"），克制不挡视线。
- 音效不变（真实采样）。
