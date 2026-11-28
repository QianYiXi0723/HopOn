# 卡片合并网格 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (Native，用户已授权按批开工) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** PC 日常概览把游戏卡与自定义提醒卡合并成一个可拖拽混排网格（统一顺序键 `rl-order-overview`，设置页列表顺序各管各的），手机端首页合并两类卡排版（按默认顺序、不实装拖动）。

**Architecture:** PC 侧把四处 `.gcards` 写入收拢成一个 null-safe 的 `renderOverview()`，用 `rl-order-overview` 统一顺序（游戏 id 与 `cd-` 自定义 id 天然不冲突）；同步弹窗按 2A 只取游戏 id 写实时卡；设置页 `#dailies-list` 保持独立 `rl-order-dailies` 不动。手机侧只改 `MainPage.xaml.cs` 的 `LoadAsync()`，去掉分段标题、两类卡入同一 Content，不改任何后端/手机 DTO（1A）。

**Tech Stack:** 原生 JS + localStorage、C# MAUI、零框架；`tests/rl_test_batchD_ui.py`（静态守卫）、`node --check`、`qa/run.py`、`dotnet test`、真机临时端口实例。

**Spec:** `docs/superpowers/specs/2026-11-26-card-merge-design.md`（1A/2A 决策 + 各管各的顺序）

## Global Constraints

- 顺序键：概览用 `rl-order-overview`；设置页保持 `rl-order-dailies`（各管各的，用户拍板）；实时卡 `rl-order-live` 不变。
- 同步弹窗 2A：只把混排里的游戏 id 按相对顺序写 `rl-order-live`，自定义卡（`cd-` 前缀）忽略。
- 手机 1A：只合并排版、按默认顺序；不动后端、不实装拖动、不改 XAML/DTO。
- 不改版本号、不发版（攒着发）。每 commit 一个主题，严禁 `git add -A`。动代码前 `.bak` 备份并列清单。
- 真实交互靠真机验收（工作树临时端口实例，见 lesson 0mwxocw5），静态断言只保接线。
- `ui/` 改完必须 `python _dev_sync_engine.py`（镜像门禁）。

## Review Focus

- **输入：两个数据源只有一个加载完**（games 到了 dailies 没到，或反之）→ 期望：renderOverview 渲染已有的一类、不报错、不留空白壳。→ Task 2 测试 T-NullSafe（静态断言 renderOverview 用 `|| []` 兜底）+ 真机。
- **输入：自定义 id 混进同步弹窗** → 期望：2A 只写游戏 id 到实时卡，`cd-` 被忽略，不污染 rl-order-live。→ Task 3 测试 T-2A。
- **输入：合并后点自定义卡的打卡按钮** → 期望：委托改挂到新容器后打卡仍生效。→ Task 2 真机验收。
- **输入：老用户已有 rl-order-gcards 顺序、无 rl-order-overview** → 期望：迁移读取老游戏顺序、自定义卡追加末尾，不丢老顺序。→ Task 1 测试 T-Migrate。
- **输入：手机端某提醒 PlannedToday=false** → 期望：合并后仍不显示（沿用现有过滤）。→ Task 4 源码守卫断言。

---

### Task 1: 新建统一顺序键与迁移 + 容器合并

**Files:**
- Modify: `ui/index.html:127-128`（`#h-stats` 保留为唯一容器，删 `#manual-group`）
- Modify: `ui/app.js`（`loadOrder/saveOrder` 附近 :2923 后新增 `getOverviewOrder` 迁移函数）
- Test: `tests/rl_test_batchD_ui.py`（新增 stage 7 守卫，文件已存在）

**Interfaces:**
- Consumes: `loadOrder(key, validIds)` / `saveOrder(key, ids)`（`ui/app.js:2906-2923`）
- Produces: `getOverviewOrder(gameIds, dailyIds) -> string[]`（读 `rl-order-overview`，无则迁移合并）

- [ ] **Step 1: 写失败测试（stage 7 追加）**

```python
# tests/rl_test_batchD_ui.py run() 内
if stage >= 7:
    check('M1 统一顺序键 rl-order-overview', 'rl-order-overview' in APP)
    check('M1 迁移函数 getOverviewOrder', 'function getOverviewOrder' in APP)
    check('M1 容器合并：manual-group 已移除', 'id="manual-group"' not in HTML)
```

- [ ] **Step 2: 跑测试确认 RED**

Run: `$env:PYTHONIOENCODING='utf-8'; python tests/rl_test_batchD_ui.py 7`
Expected: FAIL 3 项（RED）

- [ ] **Step 3: 最小实现**

`ui/index.html`：删掉第 128 行 `<div id="manual-group" hidden></div>`（`#h-stats` 保留，成为合并后的唯一网格容器）。

`ui/app.js` 在 `saveOrder` 之后新增：

```js
/* 合并网格的顺序：游戏id与cd-自定义id混排。首次无新键时从老 rl-order-gcards 迁移。 */
function getOverviewOrder(gameIds, dailyIds){
  const valid = (gameIds || []).concat(dailyIds || []);
  let raw;
  try { raw = JSON.parse(localStorage.getItem('rl-order-overview') || 'null'); }
  catch (e) { raw = null; }
  if (!Array.isArray(raw)) {
    // 迁移：老游戏顺序在前，自定义卡按配置顺序追加末尾
    let old;
    try { old = JSON.parse(localStorage.getItem('rl-order-gcards') || '[]'); }
    catch (e) { old = []; }
    if (!Array.isArray(old)) old = [];
    raw = old.filter(function(id){ return gameIds.indexOf(id) >= 0; })
      .concat(dailyIds || []);
    saveOrder('rl-order-overview', raw);
  }
  const validSet = new Set(valid), seen = new Set(), out = [];
  raw.forEach(function(id){ if (validSet.has(id) && !seen.has(id)) { out.push(id); seen.add(id); } });
  valid.forEach(function(id){ if (!seen.has(id)) out.push(id); });
  return out;
}
```

- [ ] **Step 4: 跑测试确认 GREEN**

Run: `$env:PYTHONIOENCODING='utf-8'; python tests/rl_test_batchD_ui.py 7` 且 `node --check ui/app.js`
Expected: 全 PASS，node 无输出

- [ ] **Step 5: 提交**

```bash
git add ui/index.html ui/app.js tests/rl_test_batchD_ui.py
git commit -m "feat(ui): 合并网格统一顺序键 rl-order-overview 与老顺序迁移"
```

---

### Task 2: renderOverview 合并渲染 + 绑定 + 点击委托迁移

**Files:**
- Modify: `ui/app.js`（新增 `renderOverview`；改 `renderHistory:4706-4708/4730-4732`、`renderLive:3552-3556`、`renderHistoryEmpty:4534-4537`、`renderManualGroup:2225`、`bindGcardsSort:3053-3065`、`manualGroupEl 委托:2423-2429`）
- Modify: `ui/style.css`（`:1672/:1674` 删除 `#manual-group .gcards` 规则）
- Test: `tests/rl_test_batchD_ui.py`（stage 7 追加）

**Interfaces:**
- Consumes: Task 1 `getOverviewOrder(gameIds, dailyIds)`、`gameCardHtml(g)`（:4756，游戏卡已带 data-sort-id）、自定义卡模板（:2244，需加 data-sort-id + data-kind）
- Produces: `renderOverview()`（null-safe，单一 `.gcards` 容器）

- [ ] **Step 1: 写失败测试（stage 7 追加）**

```python
check('M2 renderOverview 存在', 'function renderOverview' in APP)
check('M2 null-safe 取数', "lastHistory?.games || []" in APP and "dlState.items || []" in APP)
check('M2 dl-gcard 带 data-sort-id', 'dl-gcard' in APP and 'data-kind="daily"' in APP)
check('M2 点击委托改挂新容器', 'document.addEventListener(\'click\'' in APP or "h-stats" in APP[APP.find('function renderOverview'):])
check('M2 无独立 manual-group 网格', 'id="manual-group"' not in HTML)
```

- [ ] **Step 2: 跑测试确认 RED**（RED）

- [ ] **Step 3: 最小实现**

新增 `renderOverview()`（放在 `bindGcardsSort` 之后）：

```js
function renderOverview(){
  const box = document.getElementById('h-stats');
  if (!box) return;
  const games = (lastHistory && lastHistory.games) || [];
  const dailies = (dlState.items || []).filter(function(it){ return it.planned_today !== false; });
  const cards = [];
  getOverviewOrder(games.map(function(g){ return g.game || g.id; }),
                   dailies.map(function(it){ return it.id; })).forEach(function(id){
    const g = games.filter(function(x){ return (x.game || x.id) === id; })[0];
    if (g) { cards.push(gameCardHtml(g)); return; }
    const it = dailies.filter(function(x){ return x.id === id; })[0];
    if (it) cards.push(dailyCardHtml(it));
  });
  box.innerHTML = '<div class="gcards">' + cards.join('') + '</div>';
  bindGcardsSort();
}
```

把 `renderManualGroup` 里的自定义卡 HTML 生成抽成 `dailyCardHtml(it)`，确切实现（从原 :2236-2262 的 map 回调体搬出，变量名 done/first/tip/modeTxt 的计算照搬）：

```js
function dailyCardHtml(it){
  const done = !!it.done_today;
  const first = (it.name || '?').trim().charAt(0) || '?';
  const modeTxt = it.mode === 'standalone'
    ? (freqTxt(it.days) + ' · 独立 ' + (it.itime || it.time || '--:--'))
    : (freqTxt(it.days) + ' · 随巡检推送');
  const tip = '点击勾掉/恢复今日 ｜ 推送效果：' + (it.push_text || '') +
    '\n也可在屏幕右下角的托盘图标右键勾掉';
  return '<div class="card gcard dl-gcard' + (done ? ' is-done' : '') +
      '" style="--gc:var(--brand)" data-id="' + escHtml(it.id) +
      '" data-sort-id="' + escHtml(it.id) + '" data-kind="daily"' +
      '" data-tip="' + escHtml(tip) + '" title="点击勾掉/恢复今日打卡">' +
    '<div class="gcard-head">' +
      '<span class="gcard-ico ph">' + escHtml(first) + '</span>' +
      '<div class="gcard-name"><b>' + escHtml(it.name) + '</b></div>' +
      '<div class="gcard-streak"><b class="value">' + Number(it.streak || 0) +
      '</b><small>连续天数</small></div>' +
    '</div>' +
    '<div class="gcard-daily"><span class="dim">' + escHtml(modeTxt) + '</span>' +
      '<button type="button" class="dl-toggle' + (done ? ' done' : '') +
      '" data-id="' + escHtml(it.id) + '" title="点击勾掉/恢复今日">' +
      (done ? '✓ 已打卡' : '打卡') + '</button>' +
    '</div>' +
    '</div>';
}
```

注意：`itime` 字段是否存在由实施时核实（原模板用 `it.time`），若不存在直接用 `it.time`。`renderManualGroup` 改为只调 `renderOverview()`（它原来的 map/innerHTML 整段被 `dailyCardHtml` 取代）。

四处调用点改：
- `renderHistory` :4706-4708 与 :4730-4732 → 整段替换为 `renderOverview();`（保留其前后 heatmap 逻辑）。
- `renderLive` :3552-3556 的 h-stats 重绘 → 替换为 `renderOverview();`。
- `renderHistoryEmpty` :4537 清空后 → 加 `renderOverview();`（渲染自定义卡，游戏为空时只显自定义卡）。
- `bindGcardsSort`（:3053）网格选择器保持 `#h-stats .gcards`（合并后唯一网格，无需改）。

点击委托：删掉 `manualGroupEl` 块（:2423-2429），改为 document 级委托（挂在已有 document click 处，或新增）：

```js
document.addEventListener('click', function(e){
  const btn = e.target.closest('.dl-toggle');
  if (btn) toggleDailiesDone(btn.dataset.id, !btn.classList.contains('done'), null);
});
```

CSS：删除 `ui/style.css:1672` 与 `:1674` 的 `#manual-group .gcards` 规则（保留基础 `.gcards` :1123-1125）。`ui/index.html` 的 `manual-group` 已在 Task 1 删除。

- [ ] **Step 4: 更新 brittle 断言**

`tests/rl_test_batchD_ui.py:81` 的 `'reorderDomById(document.querySelector('#h-stats .gcards'), ids)' in yes_block` 在 Task 3 改 `confirmSyncYes` 后会失效（Task 3 改成 `reorderDomById(..., ids)` 但 ids 语义变了）。把它改为 `'reorderDomById(' in yes_block`，保证只测"有重排动作"、不绑定精确字符串。

- [ ] **Step 5: 跑测试确认 GREEN**

Run: `$env:PYTHONIOENCODING='utf-8'; python tests/rl_test_batchD_ui.py 7` 且 `node --check ui/app.js`
Expected: 全 PASS

- [ ] **Step 6: 提交**

```bash
git add ui/app.js ui/style.css tests/rl_test_batchD_ui.py
git commit -m "feat(ui): renderOverview 合并游戏卡与自定义卡为单一可拖网格"
```

---

### Task 3: 同步弹窗 2A（只同步游戏 id）

**Files:**
- Modify: `ui/app.js`（`confirmSyncYes:3106-3113`、`confirmSyncNo:3114-3117`）
- Test: `tests/rl_test_batchD_ui.py`（stage 7 追加 T-2A）

**Interfaces:**
- Consumes: `_pendingGcardOrder`（混排 id 数组，Task 2 起会含 `cd-` id）
- Produces: `gameIdsOf(ids) -> string[]`（过滤出游戏 id）

- [ ] **Step 1: 写失败测试（stage 7 追加）**

```python
check('M3 2A 只同步游戏id', 'function gameIdsOf' in APP)
yes_block = APP[APP.find('function confirmSyncYes'):APP.find('function confirmSyncNo')]
check('M3 confirmSyncYes 用 gameIdsOf', 'gameIdsOf(ids)' in yes_block)
```

- [ ] **Step 2: 跑测试确认 RED**（RED）

- [ ] **Step 3: 最小实现**

新增（放在 `gameIdsOf` 附近）：

```js
function gameIdsOf(ids){
  return (ids || []).filter(function(id){ return String(id).indexOf('cd-') !== 0; });
}
```

`confirmSyncYes` 改为：

```js
function confirmSyncYes(){
  const ids = _pendingGcardOrder || [];
  const gameIds = gameIdsOf(ids);
  saveOrder('rl-order-overview', ids);
  saveOrder('rl-order-live', gameIds);
  reorderDomById(document.querySelector('#h-stats .gcards'), ids);
  reorderDomById(document.getElementById('live-grid'), gameIds);
  closeSyncOrder(); toast('已同步到实时体力');
}
```

`confirmSyncNo` 改 `saveOrder('rl-order-overview', _pendingGcardOrder || [])`（原 rl-order-gcards 键名改掉）。

- [ ] **Step 4: 跑测试确认 GREEN**（全 PASS）

- [ ] **Step 5: 提交**

```bash
git add ui/app.js tests/rl_test_batchD_ui.py
git commit -m "feat(ui): 同步弹窗2A——只把游戏id按相对顺序写实时卡"
```

---

### Task 4: 手机端合并排版（仅 MainPage.xaml.cs）

**Files:**
- Modify: `HopOn.Mobile/HopOn.Mobile/MainPage.xaml.cs:44-57`（`LoadAsync`）
- Test: `HopOn.Mobile.Tests/PairingCopyTests.cs`（新增源码守卫）

**Interfaces:**
- Consumes: `snap.Games`、`snap.CustomDailies`（同源 snapshot，`PcRemoteDataSource.cs:66-91`）
- Produces: 两类卡加入同一 `Content`，默认顺序（先游戏后自定义）

- [ ] **Step 1: 写失败测试**

在 `PairingCopyTests.cs` 新增：

```csharp
[Fact]
public void Overview_Merges_Games_And_Dailies_In_One_Content()
{
    var src = MainPageSource();
    Assert.DoesNotContain("自定义提醒", src);   // 去掉分段标题
    Assert.Contains("foreach (var g in snap.Games)", src);
    Assert.Contains("foreach (var d in snap.CustomDailies)", src);
}
```

- [ ] **Step 2: 跑测试确认 RED**

Run: `dotnet test HopOn.Mobile.Tests/HopOn.Mobile.Tests.csproj --filter Overview_Merges_Games_And_Dailies_In_One_Content`
Expected: FAIL（仍含"自定义提醒"标题）（RED）

- [ ] **Step 3: 最小实现**

`MainPage.xaml.cs:44-57` 改为：

```csharp
            _snap = snap;
            foreach (var g in snap.Games)
            {
                Content.Add(GameCard(g));
            }
            foreach (var d in snap.CustomDailies)
            {
                if (!d.PlannedToday) continue;   // 非周计划日的提醒不显示、也不打卡（口径同 PC）
                Content.Add(DailyRow(d));
            }
```

（删除原 :48 的分段标题与 :56-57 的"（无）"提示——合并后无独立提醒段。其余不变。）

- [ ] **Step 4: 跑测试确认 GREEN**

Run: `dotnet test HopOn.Mobile.Tests/HopOn.Mobile.Tests.csproj`
Expected: 全绿

- [ ] **Step 5: 提交**

```bash
git add HopOn.Mobile/HopOn.Mobile/MainPage.xaml.cs HopOn.Mobile.Tests/PairingCopyTests.cs
git commit -m "feat(mobile): 首页合并游戏卡与自定义提醒卡排版（按默认顺序）"
```

---

### Task 5: 门禁、镜像、真机验收

**Files:** `engine/ui/`（由 `_dev_sync_engine.py` 生成，不手改）

- [ ] **Step 1: PC 语法检查**

Run: `node --check ui/app.js`
Expected: 无输出

- [ ] **Step 2: 同步引擎镜像**

Run: `python _dev_sync_engine.py`
Expected: engine/ui 三文件同步

- [ ] **Step 3: 全量门禁**

Run: `$env:PYTHONIOENCODING='utf-8'; python qa/run.py`
Expected: 全绿（注意 `tests/rl_test_batchD_ui.py:81` 的 brittle 断言——合并后选择器仍是 `#h-stats .gcards`，理论上不挂；若挂则同步更新）

- [ ] **Step 4: PC 真机验收（工作树临时端口实例）**

起 `E:\Apps\HopOn\engine\python\pythonw.exe E:\Apps\HopOn\engine\app.py --port 18765`，浏览器打开，验：
1. 游戏卡与自定义卡在同一网格、自定义卡填空位。
2. 两类卡都能拖、可互换位置（自定义卡到游戏位、游戏卡到自定义位）。
3. 刷新后混排顺序保持（`rl-order-overview`）。
4. 游戏卡拖完弹窗 → 选"同步" → 实时卡只按游戏 id 顺序变化（自定义卡不出现在实时卡）。
5. 自定义卡打卡按钮仍生效。
6. 设置页那列提醒仍可拖、且顺序与概览互不影响。
验完 Stop-Process 清场。

- [ ] **Step 5: 手机验收**

`dotnet build` 通过；条件允许则打 APK 装 MuMu 看首页两类卡放一起（单列）、顺序为默认。未开识图时如实说明"请刷新/安装后看效果"。
