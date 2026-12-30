# 架构评审（v1 契约 + main.js）— architect

结论：契约骨架可用，但必须先补 3 处接口缺口（`getPaddleTarget/getPaddleY` 实为必需、render/ui 收不到事件、鼠标侧旋没人喂），并对球状态机给出唯一判罚顺序，否则会出现重复记分/球不死/回合卡死。

---

## 1. 接口缺口（找 gameplay / lead 改 main.js）

### 1.1 DESIGN.md 缺失但 main.js 实际依赖（必须实现）

| 方法/字段 | main.js 位置 | 说明 |
|---|---|---|
| `game.getPaddleTarget()` | js/main.js:34, 125 | 键盘横移 `cur + axis*dt*2.4` 依赖它。**不实现则 cur 恒为 0，键盘每次只挪 0.096 就卡住**。必须是必需 API，返回当前 nx 目标值 ∈ [-1,1] |
| `game.getPaddleY()` | js/main.js:42 | 同上，键盘纵移依赖。不实现时纵向只挪 0.096 |
| `game.state.screen/phase/server/paused` | js/main.js:57,64,66,87,124 | DESIGN 已有，确认读写时机：paused 时 `game.update` 仍被调用，core 必须自己早退 |
| `PPCore.createGame({canvas})` | js/main.js:142 | opts 带 canvas，忽略即可 |

`setDifficulty` DESIGN 第 54 行已列出，不算缺口。

### 1.2 鼠标侧旋没有输入通道

main.js 只在键盘按住 A/D 时调 `setSpinInput(axis)`（js/main.js:37），`handlePointerMove` 不调 `setSpinInput`。而 DESIGN 要求"鼠标横移提供侧旋意图"。
**建议 gameplay**：core 内部由球拍目标速度自行推导侧旋（`spinFromMotion = clamp((targetX - prevTargetX)/dt * k, -1, 1)` 与 setSpinInput 叠加），不依赖 lead 改 main.js。

### 1.3 事件只喂给了 audio（影响 render 粒子/震屏/UI 提示）

js/main.js:133-134 只把 `events` 传给 `PPAudio.consume(events)`，render/ui 拿不到 hit/bounce/score 事件。而 DESIGN 第 90 行写"render/ui/audio 各自消费"。
二选一（推荐 A，lead 在 main.js 加 4 行）：
- A. main.js 增加 `if (events.length && PPRender.consume) PPRender.consume(events); if (PPUI.consume) PPUI.consume(events);`（可选钩子，契约 v1.1）
- B. render 自行从 state 变化推断（ball.lastHitBy 变化、score 变化、message）。粒子/震屏用状态 diff 也能做，但易漏。

### 1.4 其它 main.js 问题（lead 处理，低优先）

- js/main.js:48-67：Enter/Escape/P 未判 `e.repeat`，长按 Enter 会连发 confirm() → core 的 `confirm()` 需自加去抖（0.25s）。
- 音频解锁：`PPAudio.unlock()` 只绑在 window keydown 和 canvas 的 mousedown/touchstart；点菜单 DOM 按钮不会解锁。frontend 在所有按钮点击里调 `PPAudio.unlock()`，或 lead 在 window 的 pointerdown 统一调。
- `keyAxisTimer`（js/main.js:12）是死变量，可删。
- `setSwing(true)` 在 serveReady+server=player 时被 main 替换成 `startServe()`；但 core 应同时接受"serveReady 时 setSwing 上升沿"触发发球，容错。
- 鼠标在 UI 按钮上移动仍会更新 paddle target（window mousemove），比赛暂停时无影响，可不管。

---

## 2. 球状态机与判罚顺序（core 唯一裁决）

### 2.1 阶段流转

```
idle --startGame--> (quick: match/serveReady | tournament: bracket -> confirm -> match/serveReady)
serveReady --(player: startServe/setSwing↑ | ai: 0.8s 计时)--> serveToss
serveToss --(合法落对方台)--> rally
serveToss --(对方未接/失误)--> point
rally --(任一判罚)--> point
point --(固定 1.2s 展示)--> gameOver? (局点产生) --(1.2s)--> matchOver? -> screen 切换
                                      └-- 下一局: 清零当前分, 换发球 -----------> serveReady
```

- `point` 阶段球置 `ball.active=false`（冻结/自由落体均可，但不能参与碰撞和判罚）。
- `server` 按发球权公式每球更新（见 §3），`serveHud.awaitingPlayer = (server==='player' && phase==='serveReady')`。
- 非 match 界面 `game.update` 只推进 `timestamp`；`paused` 时一律 early return（main 仍会调用 update）。

### 2.2 回合内追踪字段（内部，不要求暴露）

- `lastHitBy`、`shotSide`（= 击球者半台 +1/-1）、`tableBouncesOnOppSide`（本次击球后在对方台弹了几次，0/1/2）
- `crossedNet`（本次击球后是否越过 z=0）
- `netTouched`（本次击球后是否触网）
- `isServeShot`（发球这一拍特殊规则）
- `hitLock`（上次击球后 0.25s 内禁止再击）
- `pointResolved` 闩锁（`awardPoint` 幂等，只记一次分）

### 2.3 每子步判定顺序（固定顺序，避免交界歧义）

步长：`sub = ceil(dt / (1/120))`，每子步 ≤ 8.3ms；11 m/s × 8.3ms = 0.09m，仍需用前后帧穿越检测（见 3/4）。

**顺序：先移动 → 再检测球拍 → 再检测网面穿越 → 再检测桌面/地面 → 最后越界与超时。**

1. **积分**：`vy -= g*dt`；Magus `vx += spin*A*dt`；spin 衰减；位置积分；记录 `prevPos`。
2. **球拍击球**（仅 rally 与 serveToss 的接球方，且 `now > hitLock`）：
   - 条件：球在接球方半台一侧（玩家 z>0，AI z<0）、朝球拍运动（玩家 vz>0）、`|ball.x - paddle.x| <= 0.14`、`ball.y <= 0.55`、`ball.z ∈ [paddle.z - 0.22, paddle.z + 0.06]`（击球窗口，玩家球拍 z=1.55）。
   - 命中后：算方向和速度、`lastHitBy` 更新、重置本拍追踪字段、`hitLock = now + 0.25`、发 `hit` 事件（带 `perfect:boolean`，power∈[1,1.35]）。
   - **不允许同侧连击**：若 `lastHitBy === 击球者` 直接跳过（球没过网不能自己再接）。
   - 发球拍：接球方须等球在自己半台弹过一次后才可击（自动击球窗口在 z≈1.5，合规发球弧线到那里时已弹过一次，天然满足；显式加 `serveBouncedOnReceiver` 更稳）。
3. **网面穿越**（用 prevPos.z 与 pos.z 异号判断，不是点检测）：
   - 网范围：`|x| <= 0.914`（台宽 1.525 半宽 0.7625 + 网柱外延 0.1525），`y <= 0.1525 + r(0.02)`。
   - 在范围内：球回弹 `z = sign(prevPos.z) * r`，`vz = -vz * 0.25`，`vy *= 0.6`，`vx *= 0.7`；`netTouched = true`；发 `net` 事件（只发一次）。
   - 出范围（擦边过网）：正常通过。
4. **桌面弹跳**（`prev.y - r > 0 && cur.y - r <= 0 && vy < 0`）：
   - 台面范围 `|x| <= 0.7625 + 0.01`、`|z| <= 1.37 + 0.01`（给台边一点宽容）。
   - 反弹：`y = r`，`vy = -vy * 0.78`，`vx *= 0.96`，`vz *= 0.96`；`vx += spin * 0.3`（旋转对弹跳的轻微影响，可选）；发 `bounce`（on:'table'）。进入判罚 A。
   - 不在台面范围：不反弹，继续落到地面。
5. **地面弹跳**（`y - r <= -0.76`）：反弹 `vy = -vy*0.45，vx*=0.7，vz*=0.7`；发 `bounce`（on:'floor'）；进入判罚 B（球死在落地）。
6. **越界/超时兜底**：`|x| > 2.2 || |z| > 3.2 || y < -1.2` 或 `rallyTime > 12s`：按判罚 B 处理（若无有效落台 → 击球方失误；已有 → 接球方漏接）。

### 2.4 判罚表（`lastHitBy = H`，对方 `O`，球所在侧 `S = z>0?'player':'ai'`）

**A. 桌台弹跳：**
| 情况 | 判定 |
|---|---|
| 普通拍（非发球）：首次落点在 O 侧 | 合法，`validBounce=1`，继续 |
| 普通拍：首次落点在 H 侧（没过网/反弹回己方） | **O 得分**，kind `'error'` |
| 同一拍在 O 侧第 2 次落台（O 未接到） | **H 得分**，kind `'winner'`（此拍若 `netTouched` 仍有效） |
| 发球拍：第 1 落点在发球方 H 侧 | 合法，继续（发球标志） |
| 发球拍：第 1 落点在接球方 O 侧（没先弹己方台） | 发球失误，**O 得分**，kind `'error'` |
| 发球拍：已弹己方台后再在接球方 O 侧弹（第 2 落点） | 合法发球成立；O 未接住时若 O 从未碰拍 → kind `'ace'`，否则 `'winner'` |
| 发球拍：弹己方台后又在己方台弹/回到己方 | 发球失误，**O 得分** |

擦网规则按 DESIGN 简化：`netTouched` 后只要最终落对方台即有效（发球亦然，不重发）；落己方台/出界则击球方失分。

**B. 地面 / 出界 / 越过接球方底线（玩家 z > 1.62 或 AI z < -1.62，且 `vz` 远离球网）：**
- 本次击球在接球方台面 `validBounce === 0` → 击球方出界，**接球方( O )得分**，kind `'error'`。
- `validBounce === 1`（已合法落台，O 没接到）→ **击球方( H )得分**，kind `'winner'`（发球拍则 `'ace'`）。
- 注：击球方自己底线外（H 侧）出现任何弹地/落地，一定未过网 → O 得分。

判罚后立刻 `awardPoint(winner, kind)` → 闩锁 `pointResolved`，清球（active=false），发 `score` 事件，state.message 设文案（'制胜分!' / '失误!' / '擦网!' / 'ACE!'），`rally.hits` 归零/记录 `stats.maxRally`。

### 2.5 边界状态澄清（评审重点）

- **球在网与桌面交界**：先判网（顺序 3 在 4 前）；球压网落下己方台 → 网回弹后落己方台，按"A：H 侧落点"判 O 得分。
- **球擦台边**：台面范围带 +0.01 宽容；压线算出界需在台外才 floor。
- **离开桌面后（O 漏接）**：统一在 B 判定，不在球过球拍瞬间抢判，避免把"长球出界"误判成接球方漏接。
- **回合结束后球未死**：`point` 阶段直接屏蔽一切碰撞与判罚（`pointResolved` 闩锁 + ball.active=false），不存在球继续弹导致二次记分。
- **球拍/网同时**：顺序固定为拍→网→桌，同一子步只可能发生一件；若拍击后球紧贴网，下一子步由网穿越检测处理。

---

## 3. 计分 / 换发 / 赛制边界

### 3.1 局胜与比分
- 局胜：`(p >= 11 || a >= 11) && Math.abs(p - a) >= 2`。
- 10-10 后（`p >= 10 && a >= 10`）每球换发，其余每 2 分换发。统一公式（`total = p + a`，`gameIndex` 从 0 计，`firstServer` 固定 `'player'`，每局交换）：

```js
function baseServer(gameIndex, firstServer) {
  return gameIndex % 2 === 0 ? firstServer : other(firstServer); // 每局结束换发球方
}
function serverFor(p, a, gameIndex, firstServer) {
  var base = baseServer(gameIndex, firstServer);
  var total = p + a;
  var deuce = p >= 10 && a >= 10;
  var swapped = deuce ? (total % 2 === 1) : (Math.floor(total / 2) % 2 === 1);
  return swapped ? other(base) : base;
}
```
验证：10-9（total 19，非 deuce）→ swapped = floor(9)%2=1 → 换；10-10（total 20 deuce）→ 不换；11-10（21）→ 换。符合规则且 10-9→10-10 交界连续。每次得分后重算 `state.server`。

### 3.2 赛制
- BO3：`gamesToWin=2`；BO5：`gamesToWin=3`。
- 局结束：`gamesPlayer/gamesAi` 自增；若 `gamesPlayer===gamesToWin || gamesAi===gamesToWin` → 比赛结束；否则清零 `score.player/ai`，`gameIndex++`，进入下一局 `serveReady`，server 按公式重算。
- 赛事轮次：round 0 四分之一决赛 BO3，round 1 半决赛 BO3，round 2 决赛 BO5。`state.matchFormat` 每轮开局更新。
- **quick 模式契约空白**：建议定 BO3（`gamesToWin=2`）、`roundName='友谊赛'`、`roundIndex` 不适用。需 lead 在 DESIGN.md 补一句。
- 决胜局换边（5 分/11 分交换场区）DESIGN 未要求，**不做**。
- `stats` 建议按整场累计（startGame 重置），`maxRally` 取全局最大连续对拉数（不含发球拍）。需在 DESIGN.md 注明口径。

### 3.3 赛事推进与屏幕流转
- 8 人单败：玩家 + 7 AI；round0 4 场、round1 2 场、round2 1 场。玩家首轮对手取低战力，决赛对手取高战力。
- 非玩家场次在玩家该轮结束后模拟：`P(A胜) = 1 / (1 + 10^((rB - rA)/400))`，`opts.seed` 可注入确定性 RNG 供 tester。
- 名次：八强负 '八强'，四强负 '四强'，决赛负 '亚军'，冠军 '冠军'，写入 `tournament.placement`（建议新增字段）。
- 屏幕流转（明确写进契约）：
  - menu → startGame('tournament') → **bracket**（首轮对阵）→ confirm() → **match**
  - match 结束（胜，非决赛）→ **matchResult** → confirm() → **bracket** → confirm() → 下一轮 **match**
  - 决赛胜 / 玩家夺冠 → **champion** → confirm() → **menu**
  - 玩家负 → **matchResult**（won:false + placement）→ confirm() → **bracket**（显示淘汰）→ confirm() → **menu**
  - quick：startGame('quick') → **match** → 比赛结束 → **quickResult** → confirm() → **menu**
- `confirm()` 去抖 0.25s，并按当前 screen 分派；menu 上 confirm 无操作。
- 每次 screen 变化发 `{type:'screen', screen}`；再过一轮发 `roundAdvance`，夺冠发 `champion`，比赛结束发 `matchOver`。

---

## 4. 手感参数建议（单位：米 / 秒 / rad）

| 参数 | 建议值 | 说明 |
|---|---|---|
| 重力 g | 9.0 | 真实 9.8 也可，9.0 弧线更从容 |
| 球半径 r | 0.02 | 已定 |
| 球拍横向映射 | nx∈[-1,1] → x∈[-0.85,0.85] | 已定；`getPaddleTarget` 返回 nx，paddle.x 存映射后的米 |
| 球拍平滑 | `x += (target - x) * (1 - exp(-18*dt))` | 18/s，约 55ms 到 63%；不抖 |
| 纵向 ny | paddle.yOffset = -ny * 0.15（鼠标上 = 高拍） | `setPaddleY` 语义：ny=-1 屏幕顶 |
| 球拍击球窗 | x ±0.14，z ∈ [paddle.z-0.22, paddle.z+0.06]，y ≤ 0.55 | 宽容优先 |
| 挥拍增益窗 | ±0.15s；`gain = 1 + 0.35*(1 - |t_hit - t_swing|/0.15)` | 窗口内 1.0→1.35，中心最高；不挥拍=1.0 |
| 挥拍判定 | setSwing(true) 记录 tSwing；松开清空；窗口内任意按下时刻有效 | 命中带 `perfect` |
| 基础出球速度 | 5.0 m/s（轻）~ 6.5 m/s（重），乘 gain | 玩家上限约 8.8 |
| 击球飞行时间 T | `T = clamp(dist / speed, 0.28, 0.75)`，再校验过网高度 | dist=球拍→目标点水平距 |
| 落点横向 | `targetX = clamp(paddle.x * 1.25 + spinInput * 0.25, -0.66, 0.66)` | 左移挥拍打左 |
| 落点深度 | `t = (ny + 1) / 2`（顶=0 → 深）；`targetZ_ai = -(0.35 + 0.55*t)`，玩家侧对称 | 竖向偏移改深浅 |
| 发球速度 | 4.2 ~ 5.0 m/s | 先弹己方台再落对方 |
| 发球落点 | 己方台 z=±0.45，对方台 z=∓0.65，x 由玩家 target 微调 ±0.3 | 解析解 |
| 桌面反弹 | vy × -0.78；vx,vz × 0.96 | |
| 网面碰撞 | vz × -0.25，vy × 0.6，vx × 0.7 | |
| 地面反弹 | vy × -0.45 | 仅表现 |
| Magnus 横向加速度 | `ax = spin * 2.5`（m/s²），spin 每 0.1s 衰减 ×0.92 | 0.4s 飞行横偏约 0.1~0.2m，可读不飘 |
| spin 来源 | 鼠标/键盘球拍横移速度 `clamp(vx_paddle/2.5, -1, 1)` + setSpinInput，clamp ±1 | main.js 鼠标不喂 setSpinInput |
| 最大球速钳制 | 12 m/s | 防穿模/不可读 |
| 求解出球速度 | `vx=(xt-x0)/T, vz=(zt-z0)/T, vy=(0.025-y0+0.5*g*T²)/T`；若 z=0 处 y < 0.1525+0.02+0.03 则 T *= 1.12 重算（最多 3 次） | 保证过网 |
| 球拍轨迹 trail | 上限 24 点，每帧 push，超限 shift | 不每帧 new |

### 4.1 AI 三档（可测差异）
| 参数 | easy | normal | hard |
|---|---|---|---|
| 反应延迟 | 0.35s | 0.22s | 0.12s |
| 移动速度上限 | 2.2 m/s | 3.2 m/s | 4.6 m/s |
| 平滑 | 8/s | 10/s | 12/s |
| 预测误差 | ±0.35m | ±0.12m | ±0.04m |
| 漏球率 | 18% | 6% | 2% |
| 回球目标 | 中路 | 随机 ±0.45 | 空档 ±0.62，深 |
| 回球力量 | 0.9 | 1.0 | 1.15 |
| 侧旋 | 0 | 0.2 | 0.5 |
| 发球自动延迟 | 1.2s | 0.9s | 0.7s |

AI 预测：在球越过球网/落玩家台后，按抛物线（含 Magnus 近似）算落点 x 与时间，再叠预测误差；只在反应延迟后开始追。用 `opts.rng` 可复现（tester 测三档胜率差异）。

---

## 5. 页面结构约束（给 frontend）

main.js 硬依赖：
- **`canvas#game-canvas`** 必须存在（js/main.js:140），尺寸随窗口，`touch-action:none`。
- 脚本顺序：`js/three.min.js` → `js/core.js` → `js/render.js` → `js/ui.js` → `js/audio.js` → `js/main.js`（classic script，无 module）。
- 全局：`window.PPCore.createGame({canvas}) -> game`，`window.PPRender.init(canvas, game)/frame(game,dt)`，`window.PPUI.init(game)/frame(game,dt)`，`window.PPAudio.init()/consume(events)/unlock()`。
- UI 只调 `game.*` 方法：`startGame(mode,{difficulty})`、`setDifficulty(d)`、`confirm()`、`toMenu()`、`togglePause()`、`startServe()`；读 `game.state`。

建议 DOM 结构（id 自定，但覆盖层要 `pointer-events:none`，可点元素 `pointer-events:auto`，否则拦截 canvas 的 mousedown 挥拍/发球）：
- `#ui-overlay` 下按 `state.screen` 切换显隐：`#screen-menu`、`#screen-bracket`、`#screen-match`、`#screen-pause`、`#screen-match-result`、`#screen-champion`、`#screen-quick-result`。
- `#screen-menu`：quick 按钮、tournament 按钮、难度选择（easy/normal/hard）→ 调 setDifficulty / startGame。
- `#screen-match` HUD：比分（player/ai）、局分（gamesPlayer/gamesAi）、发球方、轮次、难度、`state.message` 横幅、`state.serveHud.text`（awaitingPlayer 时提示"点击发球"）、暂停按钮、`state.rally.hits` 可选。
- 按钮点击处理里调 `PPAudio.unlock()`（菜单按钮不在 canvas 上，main 不会替你解锁）。
- 过场界面（bracket / matchResult / champion / quickResult）提供"继续"按钮调 `game.confirm()`，菜单按钮调 `game.toMenu()`。
- 游戏内暂停：`render/ui` 不推进 `dt` 动画时注意用 `state.timestamp`；`#screen-pause` 仅在 `state.paused` 时显示。

---

## 6. 需 lead 改契约的清单
1. DESIGN.md API 表补 `getPaddleTarget()`、`getPaddleY()` 为必需，并注明 `setSpinInput` 仅键盘来源、鼠标侧旋由 core 自推导。
2. 明确事件消费：main.js 加 `PPRender.consume` / `PPUI.consume` 可选钩子（或声明 render 用 state diff）。
3. 补 quick 模式赛制（建议 BO3）、屏幕流转表（§3.3）、`tournament.placement`、`stats` 口径。
4. 明确 `confirm()` 去抖、paused 时 `update` 行为。
5. 发球擦网按 DESIGN 简化（有效不重发）写死，避免实现分歧。

> 2026-12-30 复核：lead 已更新 main.js（e.repeat 守卫、window pointerdown 解锁音频、`PPRender.consume/PPUI.consume` 可选钩子）与 DESIGN.md（补 getPaddleTarget/getPaddleY、quick BO3、placement、屏幕流转、consume?）。§1、§6 条目均已落地，§1.2 鼠标侧旋按"core 自推导"执行。

---

## 7. three.js r128 与 file:// 限制（给 frontend）

已核对本地 `js/three.min.js`（r128 UMD，全局 `THREE`，非 module）：

**可用**：`BufferGeometry`、`Sphere/Box/Plane/Cylinder/Torus/Lathe/Ring/TorusKnotGeometry`、`MeshStandardMaterial`、`InstancedMesh`、`CanvasTexture`、`DataTexture`、`Points`、`Sprite`、`MathUtils`、`sRGBEncoding`、`PCFSoftShadowMap`、`CatmullRomCurve3`、`InstancedMesh`。
**不可用（别用）**：`CapsuleGeometry`（不存在，球拍柄用 Cylinder+Sphere 拼）、`Line2`/`OrbitControls`（examples 未打包）、`outputColorSpace`（r152+ 才有，用 `renderer.outputEncoding = THREE.sRGBEncoding`）；r128 下不要用 `geometry.addAttribute`（统一 `setAttribute`）；不要 `new THREE.Geometry()`（已移除）。

**file:// 硬约束**：
- 禁止 `TextureLoader`/`GLTFLoader`/`fetch`/`XHR` 加载任何外部文件（file:// 下 CORS 直接失败，且 loader 没打包）。贴图/文字一律在 JS 里用 2D canvas 画好再 `new THREE.CanvasTexture(canvas)` 或 `DataTexture`。系统字体即可，不要引外部字体。
- 不依赖 `localStorage`（file:// 下部分浏览器按 opaque origin 处理会抛 SecurityError）；如用难度记忆必须 `try/catch` 包住。
- WebAudio 必须等用户手势后创建/`resume()`（`PPAudio.unlock()` 已在任意 pointerdown/keydown 调用）。
- 不自己开 `requestAnimationFrame`：主循环由 main.js 提供 `frame(game, dt)`。
- `dt` 最大 0.05s，动画计时用 `state.timestamp`，不要用 `Date.now()` 做物理插值。
- 渲染器：`new THREE.WebGLRenderer({canvas, antialias:true})`，`setPixelRatio(Math.min(devicePixelRatio, 2))`，resize 用 `canvas.clientWidth/Height`；阴影只开 1 个 `DirectionalLight`，`shadow.mapSize` ≤ 1024。
- 台面 `PlaneGeometry` 默认在 XY 平面，需 `rotateX(-Math.PI/2)`；台面视觉 y=0.76（逻辑 y=0）。
- 每帧零 new：粒子用 `InstancedMesh` 或对象池（上限 ~64），球轨迹/特效状态复用数组；`ball.trail` 上限 24 点。
- 粒子/震屏用 `PPRender.consume(events)` 里的 `hit`/`bounce`/`score`，不要只在 `frame` 里轮询猜测。

---

## 8. core.js 实现评审核对（2026-12-30）

已读 js/core.js 并跑模拟（节点 bot + 无输入场景）：判罚链、point 闩锁、换发公式（10-9↔10-10 连续）、BO3/BO5、AI 三档差异（easy/normal 可被打穿、hard 可拉锯）正确；无 NaN；发球/擦网/ACE 事件流连贯。

待修（已发 gameplay，P0）：
1. `doPlayerHit`（core.js:650-652）落点可越过台界：`tx` clamp ±1.05、`tz` clamp -1.6..-0.3；ny=+1 + 满挥拍 → tz=-1.40 必出界；球拍边缘接触 → |tx|>0.78 出界。应收紧到台内（±0.68 / [-1.27,-0.30]）。
2. `state.tournament.placement` 缺失（初始化 110/577、finishMatch 未写）；`matchResult.placement` 文案与 DESIGN:92 不一致。
3. `confirm()` 无 0.25s 去抖，连点会跳掉 bracket。
4. 鼠标侧旋未从球拍速度推导（DESIGN:50），`doPlayerHit` 只用 spinInput。
5. `setSwing(true)` 在 serveReady+玩家发球时未等同 `startServe()`（DESIGN:49）。
6. `setPaddleY` 符号与 DESIGN:47 相反（ny=-1 顶应为打深，实现为短球）。
7. `stats.maxRally` 含发球拍且强制 ≥1（DESIGN:61）。
P1：point 阶段球半空冻结（active=false）；AI 赢决赛未发 champion 事件；`rally.lastHitter` 被设为得分方；matchOver/gameOver 可暂停；网宽判定 0.79 vs 0.914。
P2（lead 拍板）：物理参数偏离 §4 基准（G 5.2 / SHOT_SPEED 2.6 / T 0.45-1.3 → 高吊慢球，hard 拉锯可达 59 拍）；赛事轮次难度未作用于 AI 参数。

---

## 9. core.js 复评（2026-12-30，改后 1308 行）

上一轮 P0 全部关闭：落点钳台内（tx±0.66 / tz[-1.25,-0.30]）、`tournament.placement` 与 matchResult.placement/rank（'八强'/'四强'/'亚军'/'冠军'，rank 5/3/2）、confirm 0.25s 去抖、motionSpin（球拍横移推导侧旋）、setSwing 上升沿发球、ny 方向（ny=-1 顶=打深）、maxRally 不含发球。P1 已修：champion 事件含 AI 夺冠、lastHitter、暂停限相位、网宽 0.914、point 阶段 stepPointBall、物理参数对齐 §4（G 9.0 / E 0.78 / MAGNUS 2.5 / SHOT_SPEED 5.0 / T 0.28-0.75 / trail 24 / 速度上限 12）、锦标赛按 roundIndex 加档（react×0.85^r、errX×0.8^r、mistake×0.75^r、speed×1.08^r）。

模拟验证（节点）：quick 三档、tournament 夺冠与首轮淘汰、屏幕序列（bracket→match→matchResult→bracket→…→champion/menu；淘汰 matchResult→bracket→menu）、placement/rank、发球首弹己方 z≈0.94、次弹对方 z≈-0.89、无 NaN。

遗留：
- P1（已发 gameplay）：awardPoint:570 置 `ball.active=false` 但 point 阶段仍 stepPointBall；render.js:821 遇 active===false 隐藏球 → 球得分瞬间消失，下落动画不可见。建议 awardPoint 保留 active=true，afterPoint 进 gameOver 前再置 false。
- 小项：getAiParams 每帧字符串拼接（可改字段比较）；confirm 的 matchOver 分支已死代码（可留）。
- 文档漂移（lead）：DESIGN:60 写的"赢 QF/SF 停在 match/matchOver"已过时，实际直接 screen='matchResult'；末尾"matchResult confirm→menu"已过时；state 形状可补 `opponentName`。frontend 已按新流程对齐。
- frontend 抽查：脚本顺序、#game-canvas、无禁用 API/外链/rAF 自开、事件只经 main.js 的 consume 一条路径，均符合契约。
