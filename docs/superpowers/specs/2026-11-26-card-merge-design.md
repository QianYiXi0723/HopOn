# 卡片合并网格设计（PC 混排 + 手机端合并排版）

> 状态：设计稿，待用户审阅。决策来源：用户 2026-11-26 明确需求 + 两项拍板（1A / 2A）。

## 目标与背景

用户要把 HopOn「每日报表」页日常概览区里原本分开的**游戏卡**（`#h-stats`）和**自定义提醒卡**（`#manual-group`）合并成一个网格：自定义卡填空位、两类卡混排、都能拖动、可随意编排顺序（自定义卡能占原游戏卡位，反之亦然）。手机端首页也要把游戏卡和自定义提醒卡合并排版（放一起），但**手机端拖动改顺序先不实装**。

优化清单 #6/#8 的拖拽机制已在 `feat/manual-dailies` 分支落地（commit 8374b96→93a643a，7 个 commit）。本设计是在其基础上的架构调整，属 architectural。

## 已确认的决策

| 决策点 | 选择 | 含义 |
|---|---|---|
| 手机端顺序是否跟 PC 一致 | **1A** | 手机端只合并排版、按**默认顺序**显示（游戏按 `GAME_ORDER`、自定义按配置顺序），**不读 PC 拖动顺序**。不动后端数据契约：不改 `core/config.py`、不改 `/api/mobile/snapshot`、不改手机 DTO。 |
| 合并后"同步到实时体力"弹窗 | **2A** | 日常卡拖完仍弹窗，但"同步"只把混排顺序中**游戏 id 按相对顺序**写入 `rl-order-live` 并重排实时卡，`cd-` 开头的自定义 id 忽略；实时卡只有游戏，"不同步/取消"语义不变。 |

用户已授权执行阶段全自主（"完全权限，别找我审核"），但按 superpowers 流程，本 spec 写完后仍需用户过目一次才能进入实施计划（这是流程关卡，不是逐步请示）。

## 现状依据（已核实行号）

**PC**：
- `ui/index.html:127-128`：`#h-stats` 与 `#manual-group` 是兄弟 div，各自一个 `.gcards`。
- `ui/app.js`：游戏卡 `gameCardHtml`（:4756，卡带 `data-sort-id=gid`，:4858）；自定义卡 `renderManualGroup`（:2225-2264，卡带 `data-id` 但**无** `data-sort-id`，:2244）。
- 写 `.gcards` 的四处：`renderHistory` 无数据分支（:4702-4708）、正常分支（:4728-4733）、`renderLive` 重绘（:3552-3556）、`renderManualGroup`（:2234）；空态 `renderHistoryEmpty`（:4537）会清空容器。
- 顺序键：`rl-order-gcards`（读 :3046，写 :3108/:3115）、`rl-order-dailies`（读 :2182，写 :2219）、`rl-order-live`（读 :3495，写 :3082/:3109）。`loadOrder/saveOrder`（:2906-2923）、`orderGames`（:3042-3048）、`makeSortable`（:2944-3039）。
- 自定义卡点击打卡委托挂 `#manual-group`（:2423-2429），靠 `.dl-toggle` 的 `data-id`。
- id 不冲突：游戏 id 是短字符串（`genshin` 等），自定义 id 是 `cd-`+8 位十六进制（`login_ui.py:1702` 生成）。
- CSS：`ui/style.css:1123-1125` 基础 `.gcards`（auto-fill minmax(420px,1fr) gap16）；`:1672/:1674` `#manual-group .gcards` 是第二套同款规则；`:1361` 响应式 300px。
- 测试：`tests/rl_test_batchD_ui.py:81` 有精确字符串 brittle 断言，合并后选择器变化必挂。

**手机端**：
- `HopOn.Mobile/MainPage.xaml:11-12`：唯一容器 `VerticalStackLayout x:Name="Content"`。
- `MainPage.xaml.cs:44-57` `LoadAsync()`：先 `foreach games → Content.Add(GameCard(g))`（:44-47），再加"自定义提醒"标题（:48），再 `foreach CustomDailies → Content.Add(DailyRow(d))`（:50-55）。两段式、非混排。
- 数据同源：`GetSnapshotAsync()`（`PcRemoteDataSource.cs:66-91` → `/api/mobile/snapshot`）一次拿到 `snap.Games` 与 `snap.CustomDailies`，首页只调它。
- 默认顺序：games 来自 `core/mobile_gateway.py:_live_snapshot()`（PC 缓存回放），dailies 来自 `custom_dailies_status()`。

## 架构与组件设计

### 组件 1：PC 统一概览渲染 `renderOverview()`（ui/app.js）

- 职责：单一入口，从 `lastHistory?.games || []` 与 `dlState.items || []` 取数据，按统一顺序键 `rl-order-overview` 混排，一次性写入唯一 `.gcards` 容器并绑定拖拽。必须是 **null-safe**（两个数据源独立异步 fetch，任一未加载都要能渲染已有的部分）。
- 过滤：自定义卡保留 `planned_today !== false` 过滤；游戏卡无过滤。
- 调用点：`renderHistory`（替换 :4706-4708/:4730-4732）、`renderLive` 重绘（替换 :3552-3556）、`loadDailies`/`renderManualGroup`（替换 :2234 的独立渲染）、`renderHistoryEmpty` 空态（:4537 清空后改写）。
- 统一 id：`data-sort-id` 直接用原始 id（游戏 `genshin`、自定义 `cd-xxx`，天然不冲突）。给卡加 `data-kind="game|daily"` 供同步逻辑区分（2A 也可只按 `cd-` 前缀判断，两者择一，spec 推荐 `data-kind`）。

### 组件 2：统一顺序键 `rl-order-overview`（ui/app.js）

- 用现有 `loadOrder(key, validIds)` / `saveOrder`：`validIds = [...gameIds, ...dailyIds]`。loadOrder 天然过滤失效 id、把新增 id 追加到末尾。
- **迁移**：首次（无 `rl-order-overview`）读取老 `rl-order-gcards` 与 `rl-order-dailies`，按"游戏在前、自定义在后"合并成初始统一数组并写入新键，避免老用户拖动顺序丢失。
- 设置页 `#dailies-list` 的 `.dl-row` 拖动**改为与概览共用统一键 `rl-order-overview`**，但 onCommit 必须做 **partial replace**：读出当前统一数组 → 只替换其中 `cd-` 自定义 id 的相对顺序（按设置页新顺序）→ 保留游戏 id 的相对位置不变 → 写回统一键。这样两处视图顺序一致，且不会因设置页只显示 dailies 而抹掉游戏 id（这是勘察员点出的坑：`saveOrder(统一键, 仅dailies ids)` 会清空游戏 id）。旧的 `rl-order-dailies` 仅作迁移来源读取一次，不再写入。

### 组件 3：同步弹窗（ui/app.js，决策 2A）

- `askSyncOrder(ids, fromIds)` 里的 `ids` 现在是混排数组。
- `confirmSyncYes`：从 `ids` 中**过滤出游戏 id**（按 `data-kind` 或排除 `cd-` 前缀），保持其相对顺序，写入 `rl-order-live` 并 `reorderDomById(live-grid, gameIds)`；日常卡顺序仍写完整混排 `rl-order-overview`。
- `confirmSyncNo`：只写 `rl-order-overview`，实时不动。
- `cancelSyncOrder`：用 `fromIds` 回滚日常卡 DOM（现有机制不变）。

### 组件 4：手机端合并排版（MainPage.xaml.cs，决策 1A）

- `LoadAsync()`：移除 :48 的"自定义提醒"分段标题；把 `snap.Games` 与 `snap.CustomDailies`（过滤 `PlannedToday`）加入**同一个 `Content` 容器**、按默认顺序（先游戏后自定义，即数据源现有顺序）。
- 不实装手机端拖动。不改 `MainPage.xaml`（`Content` 已是通用 VerticalStackLayout）、`PcRemoteDataSource.cs`、`Models.cs`、任何 PC 后端文件。
- 跨端视觉一致：游戏卡与提醒卡已有同款卡片底色（`MainPage.xaml.cs:67-68` 与 :144），保持即可；提醒卡无图标，本批不补（属产品打磨，不属合并必需）。

### 组件 5：点击委托迁移（ui/app.js）

- 自定义卡的打卡点击委托从 `#manual-group`（:2423-2429）改挂到合并后的唯一网格容器（或 document 级委托），靠 `.dl-toggle` 的 `data-id` 保持不变，确保合并后打卡仍生效。

## 数据流

1. PC 首屏：`loadHistory()` → `renderHistory()` → `renderOverview()`；`loadDailies()` → `renderManualGroup()`（改为调 `renderOverview()`）。两者独立到达，renderOverview 每次用当前可用的 games/dailies 重绘完整网格。
2. PC 拖动：`makeSortable` onCommit → `saveOrder('rl-order-overview', ids)`（日常卡）→ 若是游戏卡参与则弹同步窗 → 2A 逻辑写 `rl-order-live`。
3. PC 刷新：`loadOrder('rl-order-overview', [...gameIds,...dailyIds])` 读回混排顺序。
4. 手机：`GetSnapshotAsync()` → `LoadAsync()` → 同一 `Content` 按默认顺序加入两类卡（不读任何顺序键）。

## 错误处理与边界

- 两个数据源任一为空：renderOverview 只渲染已有的一类，不报错、不留空白壳。
- 自定义 id 变更（用户删提醒）：loadOrder 过滤失效 id，不缺卡、不报错。
- 老用户迁移：无 `rl-order-overview` 时按老两键合并，迁移失败（老键也是坏数据）则退回默认顺序（游戏 GAME_ORDER + 配置 dailies 序）。
- 同步弹窗遇到混排数组：按 2A 只取游戏 id，即使全是自定义 id 也安全（写空数组 = 实时卡回默认序，可接受；真机验收确认）。
- 手机端 `PlannedToday=false` 的提醒不显示（沿用现有 :52 逻辑）。

## 测试策略

- PC：`tests/rl_test_batchD_ui.py` 更新 :81 brittle 断言（网格选择器变化）+ 新增合并守卫（统一键存在、dl-gcard 带 data-sort-id、单一网格容器、renderOverview 同时引用 dlState 与 lastHistory、2A 同步过滤游戏 id）。`node --check ui/app.js` + `qa/run.py` 全绿。
- PC 真机：用工作树临时端口实例（见 lesson 0mwxocw5），验证——两类卡混排、自定义卡填空位、两类卡都能拖并互换位置、刷新保持、同步弹窗只影响实时游戏卡、设置页列表仍可拖、自定义卡打卡仍生效。
- 手机：`dotnet test HopOn.Mobile.Tests`（新增/保持源码文本守卫，如 `LoadAsync` 无分段标题、两类卡入同一 Content）；**手机 APK 仅做排版验收**（用户未要求真机拖动）。

## 范围与不做

- 不改后端任何文件（`core/config.py`/`login_ui.py`/`mobile_gateway.py`）——1A 明确。
- 手机端不实装拖动、不同步 PC 顺序——1A 明确。
- 不补提醒卡图标、不改跨端圆角规格（不属合并必需，跨端视觉一致原则已由现有规格满足）。
- 不改版本号、不发版（攒着发偏好）。

## 开放问题（spec 自检后确认无阻塞项）

- 设置页列表与概览混排顺序共用统一键（partial replace 实现，见组件 2）。这是本次需求"设置列表拖动要、概览也要"的字面含义，已纳入范围。
- 手机端"合并排版"是单列 VerticalStackLayout 内混排（非 PC 式多列网格）——受现有 XAML 约束，1A 下不改 XAML。用户若要求手机也多列网格，另立需求。
