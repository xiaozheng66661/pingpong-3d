# 3D 乒乓球锦标赛 — 测试报告（tester）

- 日期：2026-12-30（最终复跑 17:09，基于 DESIGN.md v1.5 16:53:56、core.js 17:02:37、main.js 16:54:27、render.js 16:52:30、ui.js 17:06:35、audio.js 16:36:28、sfx-samples.js 16:34:50、index.html 16:36:28、css/style.css 16:58:01）
- 被测：`index.html`、`js/core.js`、`js/render.js`、`js/ui.js`、`js/audio.js`、`js/sfx-samples.js`、`js/main.js`、`css/style.css`（three.min.js r128 本地）
- 契约依据：`DESIGN.md`（v1.5）、`docs/review.md` §2/§3/§4
- 环境：Node v22.22.1；Google Chrome 159.0.8154.113 headless（WSL 下用 `/mnt/c/...` 启动，参数中路径用 Windows 形式）；Edge 159 可作备选

## 1. 运行方式

```bash
cd /mnt/c/Users/cai/Desktop/pingpong-3d
node tests/test-core.js          # 逻辑单测（vm 加载 js/core.js，无 DOM/three）
node tests/smoke.js              # 浏览器冒烟：--dump-dom + console error + 截图
node tests/smoke-interact.js     # 浏览器交互冒烟：CDP 真实点击/拖拽手势/暂停/真实对局
```

`test-core.js` 环境变量：`TEST_FILTER=关键字` 只跑子集；`AI_SEEDS=101,202,303,404`、`AI_POINTS=24` 调整三档 AI 采样（默认 4 种子 × 24 分 = 96 分/难度）；`ROUND_SEEDS=601,602,603,604,605`、`ROUND_DIFF=normal,hard`、`ROUND_NOISE=0.55`、`ROUND_LAG=0.15` 调整轮次强度采样（默认 normal 与 hard 各 5 种子 × 3 轮）。所有随机源（vm 内 `Math.random` 与 `opts.random`/`opts.rng`）均注入 mulberry32 种子，结果可复现。

## 2. 结果总览

| 套件 | 用例数 | 通过 | 失败 | 证据 |
|---|---|---|---|---|
| `tests/test-core.js` | 28 | 28 | 0 | `tests/core-result.json` |
| `tests/smoke.js` | 8 | 8 | 0 | `tests/smoke-result.json`、`tests/dom-dump.html`、`tests/dom-ids.json`、`tests/smoke-stderr.log`、`tests/screenshot.png` |
| `tests/smoke-interact.js` | 10 | 10 | 0 | `tests/smoke-interact-result.json`、`tests/screenshot-bracket.png`、`tests/screenshot-match.png` |
| 合计 | 46 | 46 | 0 | — |

未解 Bug：**0**（v1.5 迭代中发现的 B8/B9 均已由 owner 修复并复测通过，见 §5）。截屏 `tests/screenshot.png`（菜单+球台）、`tests/screenshot-bracket.png`（三列对阵表）、`tests/screenshot-match.png`（对局 HUD）已人工目检，渲染正常、无黑屏/错位。

## 3. test-core.js 用例清单（28 项，按执行顺序）

| # | 用例 | 验证点 | 结果 |
|---|---|---|---|
| 1 | API 存在性与初始状态 | `PPCore.createGame/CONST`；16 个 game 方法（v1.5 新增 `setSwingVector`）；初始 screen/phase/score/ball/paddle/rally/stats；`ball.spin {side,top}`、`gesture{active,dx,dy,nx,nyTop,hold,stroke}`、`lastStroke`、`setPaddleTarget/Y` 读写、`setDifficulty` | PASS |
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
| 12 | 玩家连胜三轮夺冠 | bracket→confirm→QF(BO3)→matchResult(won/opponent/games/rounds/`matchOver`/`roundAdvance{半决赛}`)→confirm→bracket→confirm→SF(BO3)→matchResult→bracket→confirm→决赛(BO5，2-0 不结束，3 胜结束)→champion(isPlayer、champion 事件、placement=冠军、scoreText 3:x)→confirm→menu；每轮后全部比赛 winner/scoreText 已结算 | PASS |
| 13 | 首轮负→八强淘汰 | AI 2 局胜；matchResult.won=false、gamesAi=2、placement='八强'、rank=5、matchOver won=false、player 场 winner=AI 侧、其余 AI 场已模拟；confirm→bracket→confirm→menu | PASS |
| 14 | 半决赛负→四强 / 决赛负→亚军 | SF 负 placement='四强'、rank=3，玩家不在决赛；决赛 AI 3 局胜：matchResult、placement='亚军'、rank=2、scoreText 与局分一致、winner=AI 侧、`tournament.champion` 为 AI 名并触发 `champion{isPlayer:false}`；bracket→menu | PASS |
| 15 | 多随机种子完整推进 | 5 组种子各打完整届（胜三路）：每轮 AI 场 winner∈{a,b}、scoreText 符合 BO3/BO5 胜局数；参赛者=上轮胜者；冠军=玩家；全程无错。（附：AI 场高战力胜率 13/20=65%，仅记录） | PASS |
| 16 | 全胜局 maxRally 口径 | 11 个发球 ace 赢一局，`stats.maxRally===0`（不含发球拍） | PASS |
| 17 | v1.5 发球接口 | serveReady+player：`setSwing(true)` 不立即发球（phase 仍 serveReady、gesture.active=true、stroke=flat）；`setSwing(false)` 无拖动 → 平击发球（serve 事件 stroke=flat、spin≈0、lastStroke=flat）；`startServe()` 仍立即平击发球 | PASS |
| 18 | v1.5 手势归一化与分类 | `setSwingVector(dx,dy)`：nx=clamp(dx/120,-1,1)、nyTop=clamp(-dy/120,-1,1)；分类阈值 0.22（20/26/27px 边界、上下挑/横拉/斜向双旋/超限钳制共 17 组）；gesture.hold 随时间增长；松开 active=false | PASS |
| 19 | 接口：confirm() 0.25s 去抖 | 连续两次 confirm 仅第一次生效；0.3s 后 confirm 才离开 | PASS |
| 20 | 物理不变量（600s 长模拟） | 无 NaN/Infinity（含 trail、ball.spin、gesture 字段）、球不穿网（逐帧插值 z=0，0 违规）、得分归属（error→非最后击球方；winner/ace→最后击球方且 ace=发球方，0 不符）、比分单调每分+1、point 阶段球 inactive、球速 ≤12.6（实测峰值 9.85 ≤12）、球拍/球世界范围正常；point≈1.18s / gameOver≈1.60s / AI 发球等待≈0.88s 不卡死；600s 内 118 分（70:48）、6 次 gameOver、2 次 matchOver、6 次擦网。**事件字段**：所有 hit/serve 均含合法 `stroke∈4 种`、`spinSide/spinTop∈[-1,1]` 且主旋方向与 stroke 一致（0 非法/0 不一致）；本局出现 flat 491 / topspin 97 / backspin 55 / sidespin 44。**物理基准**：发球 4.06~4.22（各手势 3.97~4.27）、玩家击球 4.06~6.20、AI 击球 4.06~9.85；单拍飞行时间（n=553）0.38~0.70s、中位 0.45、p90 0.65，≥95% 落 0.28~0.75s、无 ~1s 高吊；玩家落点（n=283）x∈[-0.66,0.66]、z∈[-0.97,-0.85] 全在台内 | PASS |
| 21 | AI 三档差异 + 招数分布 | 96 分/难度（4 种子×24 分），同一带误差 bot：玩家得分率 easy 79% > normal 64% > hard 47%；场均拍 2.4 < 5.9 < 9.3；平均移动速度 0.33 < 0.68 < 0.79 m/s。**招数分布**：easy top 5% / flat 78% / back 17% / side 1%；normal 29/39/14/18；hard 53/18/19/10（断言 hard 上旋 > easy+20%、normal 居中、easy 平击 > hard+15% 且 >45%、hard 有下旋变化）；AI hit 事件字段 0 缺失。另用 4 组不同种子集复跑全 PASS | PASS |
| 22 | 物理参数对齐 review §4 | `CONST.GRAVITY=9.0`、`TABLE_BOUNCE=0.78`、`SHOT_SPEED=5.0`、`NET_HALF_WIDTH=0.914` | PASS |
| 23 | 接口细节 | menu 上 confirm 无操作；`setKey('pause')` 暂停/恢复；`setKey('right')` 推动目标；startGame 重置 stats/score；`toMenu` 回菜单且 phase=idle、球 inactive | PASS |
| 24 | 手感：球拍 45/s 平滑 | 首帧 x≈0.448（0.85·(1−e^−0.75)）；3 帧(50ms) ≥88% 跟随；0.25s 收敛 ±0.002；到达后不抖动 | PASS |
| 25 | v1.5 旋转发球 | 5 种手势（flat / topspin / backspin / sidespin / 斜向双旋）：按住阶段仍 serveReady 不发球；松开后 serve 事件 stroke/spinSide/spinTop 正确且与 state.ball.spin、lastStroke 一致；首跳落己方台(z>0)、二跳落对方台(z<0)、两跳均在台内、不触网；微拖 mag<0.05(dx=3px) 视为平击（旋转为 0）；手势快照跨 TOSS_TIME 保存（松开后立刻清零向量不影响本拍旋转） | PASS |
| 26 | v1.5 击球手势 | 自然回合中由同一 bot 打出玩家回球：无手势 → flat、spinTop=0、power=1.0；满拉长按斜向(top+side) → topspin、spinTop≈1、spinSide≈1、hold≥0.45、power=1.35；纯上旋/下切/侧旋各自 stroke 与旋转正确（power=1.35）；松手后 ≤0.18s 触球仍按手势结算（topspin、power 1.35）；松手 >0.18s 触球 → 自动平击 power=1.0；短拉半幅(60px) → sidespin、spinSide≈0.5、power 符合 `1+0.35*max(timingBonus,gestureBonus)` 公式（±0.05） | PASS |
| 27 | v1.5 旋转物理 | 同一 bot 实测弹桌速度倍率（弹后/弹前 vz）：上旋 **1.129** > 平击 **0.960** > 下旋 **0.801**（上旋加速>1、下旋减速<0.95）；弹起高度系数上旋 0.751 < 平击 0.806 < 下旋 0.862；三种旋转击球过 z=0 高度 0.208~0.270（≥网顶+球半径，无触网）且落点全在对方台内（x∈[-0.10,0.03]、z∈[-1.05,-0.85]）；旋转 0.2s 衰减至初值 0.65~0.95（×0.92/0.1s）；侧旋飞行中 Magnus 横向加速度使 vx 增量 >0.12（平击 |Δvx|<0.08） | PASS |
| 28 | 赛事：轮次强度递增（normal 与 hard） | 同难度同一 bot，5 种子×3 轮（先白盒赢前轮再自然打本轮）：**normal** QF Pwin 66%/5.5 拍 → SF 39%/9.5 拍 → Final 33%/12.0 拍；**hard** QF 50%/9.8 拍 → SF 36%/12.6 拍 → Final 26%/15.7 拍。断言：对手战力 QF 1180 < SF 1310~1400 < Final 1500~1750；QF Pwin 明显高于 SF(>+4%) 与 Final(>+5%)、SF ≥ Final−8%（允许采样波动）、场均拍 QF+0.4<SF、Final≥SF−0.3、Final>QF+1.0。另用 6 组不同种子集复跑 normal+hard 全部 PASS | PASS |

## 4. 浏览器冒烟用例

### 4.1 tests/smoke.js（headless `--dump-dom` + `--screenshot`，Chrome 159）

| # | 用例 | 结果 |
|---|---|---|
| 1 | headless 进程正常退出（status=0） | PASS |
| 2 | DOM 非空且含 `<canvas id="game-canvas">` | PASS |
| 3 | index.html 引用的 7 个本地脚本均存在（three/core/render/ui/sfx-samples/audio/main） | PASS |
| 4 | index.html 不引用外部网络资源 | PASS |
| 5 | stderr 无 JS 运行时错误 / console error | PASS |
| 6 | 存在 UI 覆盖层节点（DOM 共 69 个 id，含 `stroke-tag` 与 menu/bracket/hud/match-result/quick-result/champion 等关键节点） | PASS |
| 7 | 首屏渲染出菜单文案 | PASS |
| 8 | 生成 `tests/screenshot.png`（~731KB，菜单+3D 球台渲染正常） | PASS |

### 4.2 tests/smoke-interact.js（CDP 真实点击/拖拽 + 监听 `Runtime.exceptionThrown`/`console.error`）

| # | 用例 | 结果 |
|---|---|---|
| 1 | 菜单屏可见 | PASS |
| 2 | 点击「开始锦标赛」→ 显示 bracket 屏、隐藏菜单 | PASS |
| 3 | bracket 渲染出场次节点（25 个）与状态文案「当前轮次：四分之一决赛 · 对手：林小快」 | PASS |
| 4 | 点击「进入四分之一决赛」→ 进入 match HUD，round=四分之一决赛 | PASS |
| 5 | 拖拽手势发球：canvas mousedown → 上挑拖动(+70,-70px) → window mouseup，随后出现击球类型标签「上旋弧圈」(stroke-topspin)；修复 B9 后标签序列仅 ["上旋弧圈|stroke-tag show stroke-topspin"]（不再先闪「快攻」） | PASS |
| 6 | 手势发球后比赛运行无异常且停留在比赛屏 | PASS |
| 7 | Esc 暂停显示暂停面板；点「返回主菜单」回菜单 | PASS |
| 8 | 点击「快速友谊赛」→ 进入 HUD，round=友谊赛 | PASS |
| 9 | 鼠标右侧 + 空格发球 + 回合中模拟下切拖拽挥拍，真实对局运行 7s：HUD 仍在比赛屏、有得分产生（观测得分与「制胜分!/发球得分!」文案）、无异常 | PASS |
| 10 | 全交互过程 0 个 JS 异常 / console.error | PASS |

交互过程截屏 `tests/screenshot-bracket.png`（三列对阵表）与 `tests/screenshot-match.png`（HUD、点击发球提示、球/球拍/球台渲染正常），均已人工目检。交互后 7s 对局中的具体得分与文案为观测值，断言只要求 HUD 仍在比赛屏且无 JS 异常。

## 5. Bug 列表

| ID | 级别 | 归属 | 发现时的现象 | 根因 / 修复 | 状态 |
|---|---|---|---|---|---|
| B1 | P0 | gameplay | `startGame('tournament')` 直接进 match，bracket 屏不可达 | startGame tournament 分支 `goScreen('bracket')`、phase='idle'；confirm→beginRoundMatch | 已修复，复测 PASS（#11、interact #2-#4） |
| B2 | P0 | gameplay | 赢 QF/SF 后停在 screen='match'/phase='matchOver' 玩家卡死；matchResult→confirm 直接 toMenu；bracket confirm 不判淘汰 | finishMatch 胜非决赛 `goScreen('matchResult')`；confirm 推进 roundIndex+roundAdvance→bracket；bracket 按 playerEliminated 区分 | 已修复，复测 PASS（#12~#15） |
| B3 | P1 | gameplay | `tournament.placement` 未设置；placement 取值与 DESIGN 不一致 | `state.tournament.placement` 与 `matchResult.placement` 统一为 八强/四强/亚军/冠军；rank 5/3/2/1；决赛负 `tournament.champion`=AI 名并发 `champion{isPlayer:false}` | 已修复，复测 PASS（#11/#13/#14） |
| B4 | P2 | gameplay | paused 时 update 仍推进 timestamp | update 先 `if (state.paused) return;` | 已修复，复测 PASS（#3） |
| B5 | P2 | gameplay | serveReady 时 setSwing(true) 不触发发球 | （v1.4）setSwing 检测 serveReady/player 调用 beginServeToss；**v1.5 按新契约改为松开触发（#17/#25）** | 已修复，新契约复测 PASS |
| B6 | P3 | gameplay | confirm() 无 0.25s 去抖 | 新增 `lastConfirmAt` | 已修复，复测 PASS（#19） |
| B7 | P3 | gameplay | `stats.maxRally` 含发球拍 | 发球不写 maxRally，仅回击累计 | 已修复，复测 PASS（#16） |
| B8 | P2 | gameplay | v1.5 发球微拖（mag<0.05，如 3px）仍带残余旋转 spinSide=0.025（DESIGN v1.5 澄清：mag<0.05 → 平击发球） | executeServeHit 增加微拖死区 `pMag<0.05 → side=top=0, stroke='flat'`（core.js ~691-700） | 已修复（core 17:01:27），复测 PASS（#25 微拖用例） |
| B9 | P3 | frontend | 每场首次发球 serveToss 期间（serve 事件前 ~0.3s）先闪现一次旧「快攻(stroke-flat)」标签，再刷新为正确类型（如「上旋弧圈」） | ui.js `updateHud` 兜底分支用 `s.lastStroke`（初始 'flat'）且 phase!=='serveReady' 就显示；frontend 已修（ui.js 17:06:35） | 已修复，复测 PASS（interact #5 seen 仅剩 topspin 标签） |

## 6. 说明与观察（非 Bug，不阻塞）

- 白盒得分驱动：为确定性覆盖 10-9/10-10/BO5 等边界，`test-core.js` 在合法发球进入 rally 后改写 `state.ball` 位置/速度驱动合规首跳/二跳，并直接改 `state.score` 注入边界比分；只依赖 `state.ball`/`state.score` 字段语义与发球判罚表（review §2.4）。
- v1.5 手势击球测试：`playPlayerRallyHit` 在自然对局（玩家发球→AI 回球）中于来球瞬间把球拍目标一次性定到预测落点并保持不动，使 motionSpin 衰减≈0，再按模式（full/partial/releaseBefore/staleRelease）注入 `setSwing`/`setSwingVector`，捕获玩家 `hit` 事件及弹桌后一帧的速度/旋转采样。四招/松手窗口/公式对比均通过。
- 发球球速观察（已告知 gameplay）：17:01 新的 solveServe 二分/过网校验后实测平击 4.06 / 上旋 4.23 / 下旋 3.97 / 侧旋 4.12 / 斜向 4.27 m/s，略低于 review §4 建议 4.2~5.0；DESIGN v1.5 未硬性规定发球速度，测试容差为 3.8~5.8。
- AI 三档的「玩家得分率」有采样波动；硬断言以回合长度（easy ~2.4 < normal ~5.9 < hard ~9.3 拍）、移动速度（0.33 < 0.68 < 0.79 m/s）、easy/hard 得分率差（≥4%）与招数分布（hard 上旋 > easy+20%、easy 平击为主）为主；更换多组种子复跑均 PASS。
- 轮次强度：normal 与 hard 均验证；hard 的 SF→Final 玩家得分率差较小（26~39%），Pwin 断言为「QF 明显高于 SF/Final、SF ≥ Final−8%」，主要单调指标落在场均拍数；6 组种子集复跑全 PASS。
- 手感迭代 A（v1.4，保留）：core `PADDLE_SMOOTH=45`（首帧 0.448、50ms ~90%）、侧旋速度分母 4.0、render 比赛屏直通、main `MOUSE_GAIN=1.35`；测试 #24 锁定。
- 测试脚本只写 `tests/` 目录；白盒驱动假设 core 保持 `state.ball`/`state.score` 为可写引用对象（当前实现如此）。
