# 3D 乒乓球锦标赛 — 测试报告（tester）

- 日期：2026-12-30（最终复跑 16:12，基于 DESIGN.md v1.4 16:08、core.js 16:08:30、main.js 16:08:26、render.js 16:09:26、ui 15:48:26、audio 15:53:18、index/css 15:25:52）
- 被测：`index.html`、`js/core.js`、`js/render.js`、`js/ui.js`、`js/audio.js`、`js/main.js`、`css/style.css`（three.min.js r128 本地）
- 契约依据：`DESIGN.md`（v1.3）、`docs/review.md` §2/§3/§4
- 环境：Node v22.22.1；Google Chrome 159.0.8154.113 headless（WSL 下用 `/mnt/c/...` 启动，参数中路径用 Windows 形式）；Edge 159 可作备选

## 1. 运行方式

```bash
cd /mnt/c/Users/cai/Desktop/pingpong-3d
node tests/test-core.js          # 逻辑单测（vm 加载 js/core.js，无 DOM/three）
node tests/smoke.js              # 浏览器冒烟：--dump-dom + console error + 截图
node tests/smoke-interact.js     # 浏览器交互冒烟：CDP 真实点击菜单/对阵表/暂停/真实对局
```

`test-core.js` 环境变量：`TEST_FILTER=关键字` 只跑子集；`AI_SEEDS=101,202,303,404`、`AI_POINTS=24` 调整三档 AI 采样（默认 4 种子 × 24 分 = 96 分/难度）；`ROUND_SEEDS=601,602,603,604,605`、`ROUND_DIFF=normal,hard`、`ROUND_NOISE=0.55`、`ROUND_LAG=0.15` 调整轮次强度采样（默认 normal 与 hard 各 5 种子 × 3 轮）。所有随机源（vm 内 `Math.random` 与 `opts.random`/`opts.rng`）均注入 mulberry32 种子，结果可复现。

## 2. 结果总览

| 套件 | 用例数 | 通过 | 失败 | 证据 |
|---|---|---|---|---|
| `tests/test-core.js` | 24 | 24 | 0 | `tests/core-result.json` |
| `tests/smoke.js` | 8 | 8 | 0 | `tests/smoke-result.json`、`tests/dom-dump.html`、`tests/dom-ids.json`、`tests/smoke-stderr.log`、`tests/screenshot.png` |
| `tests/smoke-interact.js` | 9 | 9 | 0 | `tests/smoke-interact-result.json`、`tests/screenshot-bracket.png`、`tests/screenshot-match.png` |
| 合计 | 41 | 41 | 0 | — |

未解 Bug：**0**。测试过程中发现的 7 项 core 契约偏差已全部由 gameplay 修复并复测通过（见 §5）；另按 lead 要求补充了物理基准验收（CONST + 实测球速 + 单拍飞行时间 0.28~0.75s + 峰值 ≤12 + 玩家落点全在台内）与「赛事轮次强度递增」（normal 与 hard 双难度）。截屏 `tests/screenshot.png`（菜单+球台）、`tests/screenshot-bracket.png`（三列对阵表）、`tests/screenshot-match.png`（对局 HUD）已人工目检，渲染正常、无黑屏/错位。

## 3. test-core.js 用例清单（24 项，按执行顺序）

| # | 用例 | 验证点 | 结果 |
|---|---|---|---|
| 1 | API 存在性与初始状态 | `PPCore.createGame/CONST`；15 个 game 方法齐全；初始 screen/phase/score/ball/paddle/rally/stats；`setPaddleTarget/setPaddleY` 读写；`setDifficulty` | PASS |
| 2 | quick 开局 | `startGame('quick')` → screen=match、mode=quick、roundName=友谊赛、BO3(2/11/2)、server=player、tournament 非激活 | PASS |
| 3 | 暂停：update 不推进 | paused 时 timestamp/ball 不变，恢复后推进 | PASS |
| 4 | 发球→回合→得分（自然发球） | `startServe()` 后 5s 内进入 rally/point，含 `serve{by:player}` | PASS |
| 5 | 自然回合完整事件链 | 玩家发球打到首分：含 serve/bounce(table)/hit/score；比分为 1；phase=point；球 inactive；`drainEvents()` 取后清空 | PASS |
| 6 | 白盒强制得分驱动 | 摆球强制 player/ai 各得 1 分，比分与 score 事件一致 | PASS |
| 7 | 发球轮换（10-9 边界） | 10-7→10-8(total 18) 换 ai；10-8→10-9(total 19) **保持 ai**；10-9→10-10(deuce) 换 player；随后 11-10→ai、11-11→player、12-11→ai（每球换） | PASS |
| 8 | 11 分且领先 2 分 | 10-10→11-10 不结束；11-11 不结束；12-11 不结束；13-11 结束（gameOver 事件、局分清零）；11-9、11-0 直接结束 | PASS |
| 9 | 每局换发球方 | 局1 首发 player；局2 0-0 换 ai；局3 0-0 再换回 player；第3局后 quickResult + `matchOver{won:true}` | PASS |
| 10 | quick BO3 先赢 2 局 | 1-0 后仍在 match；2-0 → quickResult；`matchResult.placement='获胜'`；confirm → menu | PASS |
| 11 | 赛事 bracket 结构 | `startGame('tournament')` → screen=bracket、phase=idle；3 轮；8 强 4 场；8 名不同中文名、rating、恰好 1 名玩家；placement 初值 null；玩家首轮对手为最低战力(1180) | PASS |
| 12 | 玩家连胜三轮夺冠 | bracket→confirm→QF(BO3)→matchResult(won/opponent/games/rounds/`matchOver`/`roundAdvance{半决赛}`)→confirm→bracket(半决赛 2 场=8 强胜者)→confirm→SF(BO3)→matchResult→bracket(决赛=半决赛胜者)→confirm→决赛(BO5，2-0 不结束，3 胜结束)→champion(isPlayer、champion 事件、placement=冠军、scoreText 3:x)→confirm→menu；每轮后全部比赛 winner/scoreText 已结算 | PASS |
| 13 | 首轮负→八强淘汰 | AI 2 局胜；matchResult.won=false、gamesAi=2、placement='八强'、rank=5、matchOver won=false、player 场 winner=AI 侧、其余 AI 场已模拟；confirm→bracket→confirm→menu | PASS |
| 14 | 半决赛负→四强 / 决赛负→亚军 | SF 负 placement='四强'、rank=3，玩家不在决赛；决赛 AI 3 局胜：matchResult、placement='亚军'、rank=2、scoreText 与局分一致、winner=AI 侧、`tournament.champion` 为 AI 名并触发 `champion{isPlayer:false}`；bracket→menu | PASS |
| 15 | 多随机种子完整推进 | 5 组种子各打完整届（胜三路）：每轮 AI 场 winner∈{a,b}、scoreText 符合 BO3/BO5 胜局数；参赛者=上轮胜者；冠军=玩家；全程无错。（附：AI 场高战力胜率 12/20=60%，仅记录） | PASS |
| 16 | 全胜局 maxRally 口径 | 11 个发球 ace 赢一局，`stats.maxRally===0`（不含发球拍） | PASS |
| 17 | serveReady 时 setSwing(true) | 等价 `startServe()`，phase 变为 serveToss/rally | PASS |
| 18 | confirm() 0.25s 去抖 | 连续两次 confirm 仅第一次生效（matchResult→bracket 后停在 bracket）；0.3s 后 confirm 才离开 | PASS |
| 19 | 物理不变量（600s 长模拟） | 带轻微失误 bot 连打 2 整场：无 NaN/Infinity（含 trail）、球不穿网（逐帧插值 z=0 高度，0 违规）、得分归属（error→得分方=非最后击球方；winner/ace→得分方=最后击球方且 ace 方=发球方，0 不符）、比分单调每分+1、point 阶段球 inactive、球速 ≤12.6（实测峰值 8.40 ≤12）、球拍 x 不越界、球不出世界；point≈1.18s / gameOver≈1.60s / AI 发球等待≈0.88s 不卡死；600s 内 115 分（76:39）、6 次 gameOver、2 次 matchOver、8 次擦网。**物理基准**：球速 发球 4.23~4.33、玩家击球 4.23~6.21、AI 击球 4.23~8.39；**单拍飞行时间**（hit/serve→落台，不含中途触网，n=569）0.40~0.62s、中位 0.45、p90 0.62，≥95% 落 0.28~0.75s 区间、无 ~1s 高吊（触网球 n=6: 0.27~0.35s）；**玩家落点**（n=294）x∈[-0.66,0.66]、z∈[-0.97,-0.85]，全部在对方台内（断言 |x|≤0.78、-1.37≤z<0，0 越界；含球拍高速横移推导出的侧旋） | PASS |
| 20 | AI 三档差异 | 96 分/难度（4 种子×24 分），同一带误差 bot：玩家得分率 easy 83% > normal 63% > hard 46%；场均拍数 2.5 < 5.2 < 10.4；AI 回球比 normal 0.99 / hard 1.06 ≥0.7；AI 平均移动速度 easy 0.33 < hard 0.81 m/s。另用 6 组不同种子集复跑全部 PASS | PASS |
| 21 | 物理参数对齐 review §4 | `CONST.GRAVITY=9.0`、`TABLE_BOUNCE=0.78`、`SHOT_SPEED=5.0`、`NET_HALF_WIDTH=0.914`；飞行时间/球速/落点范围由 #19 实测断言 | PASS |
| 22 | 接口细节 | menu 上 confirm 无操作；`setKey('pause')` 暂停/恢复；`setKey('right')` 推动目标；startGame 重置 stats/score；`toMenu` 回菜单且 phase=idle、球 inactive | PASS |
| 23 | 手感：球拍 45/s 平滑（v1.4） | 目标 1 时首帧 x≈0.448（0.85·(1−e^−0.75)=0.4485，容差 0.03）；3 帧(50ms) ≥88% 跟随（理论 89.5%）；0.25s 收敛到 0.85±0.002；到达后不抖动（<1e-4）。渲染层比赛屏直通（render.js 无二次平滑）、鼠标横向增益 1.35、侧旋分母 4.0 由代码核对+交互复跑覆盖 | PASS |
| 24 | 赛事：轮次强度递增（normal 与 hard） | 同难度同一 bot，5 种子×3 轮（先白盒强制赢下前轮次再自然打本轮，每轮 ≥30 分样本）：**normal** QF Pwin 74%/5.2 拍 → SF 49%/7.9 拍 → Final 45%/10.1 拍；**hard** QF 46%/9.9 拍 → SF 38%/12.2 拍 → Final 30%/12.7 拍。断言：对手战力 QF 1180 < SF 1310~1400 < Final 1500~1750；QF Pwin 分别明显高于 SF(>+4%) 与 Final(>+5%)、SF ≥ Final−5%；场均拍数 QF+0.4<SF、Final ≥ SF−0.3（hard 的 SF/Final 回合长度接近，给统计容差）、Final>QF+1.0。另用 8 组不同种子集复跑 normal+hard 全部 PASS | PASS |

## 4. 浏览器冒烟用例

### 4.1 tests/smoke.js（headless `--dump-dom` + `--screenshot`，Chrome 159）

| # | 用例 | 结果 |
|---|---|---|
| 1 | headless 进程正常退出（status=0） | PASS |
| 2 | DOM 非空且含 `<canvas id="game-canvas">` | PASS |
| 3 | index.html 引用的 6 个本地脚本均存在（three/core/render/ui/audio/main） | PASS |
| 4 | index.html 不引用外部网络资源 | PASS |
| 5 | stderr 无 JS 运行时错误 / console error | PASS |
| 6 | 存在 UI 覆盖层节点（DOM 共 68 个 id，含 menu/bracket/hud/match-result/quick-result/champion 等 37 个关键 UI 节点） | PASS |
| 7 | 首屏渲染出菜单文案 | PASS |
| 8 | 生成 `tests/screenshot.png`（~730KB，菜单+3D 球台渲染正常） | PASS |

### 4.2 tests/smoke-interact.js（CDP 真实点击 + 监听 `Runtime.exceptionThrown`/`console.error`）

| # | 用例 | 结果 |
|---|---|---|
| 1 | 菜单屏可见 | PASS |
| 2 | 点击「开始锦标赛」→ 显示 bracket 屏、隐藏菜单 | PASS |
| 3 | bracket 渲染出场次节点（25 个）与状态文案「当前轮次：四分之一决赛 · 对手：林小快」 | PASS |
| 4 | 点击「进入四分之一决赛」→ 进入 match HUD，round=四分之一决赛 | PASS |
| 5 | 按空格发球后仍停留比赛屏、无异常 | PASS |
| 6 | Esc 暂停显示暂停面板；点「返回主菜单」回菜单 | PASS |
| 7 | 点击「快速友谊赛」→ 进入 HUD，round=友谊赛 | PASS |
| 8 | 鼠标移至右侧 + 空格发球，真实对局运行 7s：HUD 仍在比赛屏、有得分产生（观测到 1 分与「制胜分!」/「发球得分!」文案）、无异常 | PASS |
| 9 | 全交互过程 0 个 JS 异常 / console.error | PASS |

交互过程截屏 `tests/screenshot-bracket.png`（三列对阵表：四分之一决赛/半决赛/决赛，玩家 vs 林小快）与 `tests/screenshot-match.png`（HUD、点击发球提示、球/球拍/球台渲染正常），均已人工目检。交互后 7s 对局中的具体得分与文案为观测值（多次运行不同），断言只要求 HUD 仍在比赛屏且无 JS 异常。frontend 收尾版（audio 15:53:18 / ui 15:48:26 / main.js 15:51:54）上两套冒烟均复跑通过，`#gameover-action` 等 id 未删改（68 个 id 校验通过）。

## 5. Bug 列表（均由 gameplay 修复，已复测）

| ID | 级别 | 归属 | 发现时的现象 | 根因 / 修复位置 | 状态 |
|---|---|---|---|---|---|
| B1 | P0 | gameplay | `startGame('tournament')` 直接进 match，bracket 屏永不可达（bracket 界面与 `confirm()` bracket 分支是死代码；交互测试点「开始锦标赛」看不到对阵表） | startGame 改为 tournament 分支 `goScreen('bracket')`（core.js:609 附近）、phase='idle'，confirm 后 `beginRoundMatch` 进 match | 已修复，复测 PASS（core #11、interact #2/#3/#4） |
| B2 | P0 | gameplay | 玩家赢 QF/SF 后停在 `screen='match', phase='matchOver'`：main.js 仅 screen!=='match' 才把 Enter 给 confirm()，UI 在 match 屏无 matchOver 按钮，玩家卡死；matchResult→confirm 直接 toMenu（跳过 bracket），bracket 上 confirm 不判淘汰会误开下一轮 | finishMatch 对胜非决赛 `goScreen('matchResult')`；confirm 对 matchResult 推进 roundIndex+`roundAdvance` 后 `goScreen('bracket')`；bracket 按 `playerEliminated` 区分 `beginRoundMatch` / `toMenu` | 已修复，复测 PASS（core #12~#15） |
| B3 | P1 | gameplay | `state.tournament.placement` 从未设置；`matchResult.placement` 与 DESIGN 的取值不一致 | finishMatch 设置 `state.tournament.placement` 与 `matchResult.placement`：八强/四强/亚军/冠军（DESIGN v1.3 统一）；rank 保留 5/3/2/1；决赛负时 `tournament.champion` 为 AI 名并 `emit('champion',{isPlayer:false})` | 已修复，复测 PASS（core #11/#13/#14） |
| B4 | P2 | gameplay | paused 时 `update(dt)` 仍 `timestamp += dt`（契约：paused 直接早退） | update 先 `if (state.paused) return;` 再累加 timestamp | 已修复，复测 PASS（core #3） |
| B5 | P2 | gameplay | serveReady 且玩家发球时 `setSwing(true)` 不触发发球（契约：按下沿等同 `startServe()`） | setSwing 检测 serveReady/player 时调用 `beginServeToss()` | 已修复，复测 PASS（core #17） |
| B6 | P3 | gameplay | `confirm()` 无 0.25s 去抖 | 新增 `lastConfirmAt`，`timestamp - lastConfirmAt < 0.25` 直接返回；startGame 重置 | 已修复，复测 PASS（core #18） |
| B7 | P3 | gameplay | `stats.maxRally` 含发球拍（发球即置 1），契约「maxRally 不含发球拍」 | 发球不写 maxRally，仅回击 `bumpRally` 累计；rally.hits 发球置 0、回击 ++，ace 判定用 hits===0 | 已修复，复测 PASS（core #16） |

## 6. 说明与观察（非 Bug，不阻塞）

- 白盒得分驱动：为确定性覆盖 10-9/10-10/BO5 等边界，`test-core.js` 在合法发球进入 rally 后改写 `state.ball` 位置/速度驱动合规首跳/二跳，并直接改 `state.score` 注入边界比分；这只依赖 `state.ball`/`state.score` 字段语义与发球判罚表（review §2.4）。自然对局路径另有独立用例（#4/#5/#19/#20/#24）覆盖。
- AI 三档的「玩家得分率」受测试 bot 自身失误影响有采样波动；硬断言以回合长度（easy 2.5~3.7 < normal ~5 < hard ~10 拍）、AI 平均移动速度（easy ~0.3 < hard ~0.8 m/s）、easy/hard 玩家得分率差（≥4%，实测 30~44%）为主。更换多组随机种子复跑均 PASS。
- 轮次强度测试的「同一 bot」为相同 lag/noise 参数（默认 lag=0.15、noise=0.55）与按种子初始化的 RNG；先白盒赢下前轮次再自然打目标轮，避免早期轮次自然发挥波动影响半决赛/决赛采样量。normal 与 hard 均验证；hard 基础强度高，SF→Final 的玩家得分率差较小（34~38% vs 26~33%），因此 Pwin 断言为「QF 明显高于 SF/Final + SF 不低于 Final−5%」，主要单调指标落在场均拍数（hard 9.9→12.2→12.7）；hard 的 SF/Final 拍数接近，断言给 ±0.3 拍采样容差。8 组种子集复跑 normal+hard 全部 PASS。
- 手感迭代 A（v1.4，用户反馈鼠标延迟后实施）：core `PADDLE_SMOOTH` 18→45（实测首帧 0.448，50ms 跟随 ~90%）；鼠标侧旋速度分母 2.5→4.0（`motionSpin += (targetMotion - motionSpin)*(1-e^{-14dt})`），测试中无旧分母断言，已核对无需同步；render 比赛屏球拍直通不再二次平滑（仅非比赛屏 6/s 装饰性平滑）；main.js `MOUSE_GAIN=1.35`（仅横向目标增益）；AI 参数未动，仅因玩家球拍更跟手导致测试 bot 表现变化（AI 三档 normal 65%→63%、hard 39%→46%，仍满足全部阈值）。
- 单拍飞行时间采样口径：`hit/serve` 事件时间戳到其后**首次落台** `bounce{on:'table'}` 的时间差（发球跳过己方台首跳、取接发方落台；中途触网的球单独归类，不计入；事件时间戳粒度为 1/60s，故断言给 ±0.02s 采样容差，触网重算 T 上限 0.75×1.12+误差=0.86s）。实测全部 569 拍落在 0.40~0.62s。
- 玩家落点采样口径：`shotBy==='player'` 后落在对方半台（z<0）的落台 bounce 位置；实测全部在台内且远小于 clamp 上限（|x|≤0.66、|z|≤0.97）。
- 测试脚本只写 `tests/` 目录；白盒驱动假设 core 保持 `state.ball`/`state.score` 为可写引用对象（当前实现如此）。
