# 周常统一提醒（#2）设计 — 无游戏数据依赖的纯提醒

日期：2026-11-27
状态：待用户审 spec → 再写 plan（不动工）

## 1. 起因与决策

优化清单 #2「周常提醒」，用户改主意定稿（2026-11-26，原话见 project quotes 0mwxod52w）：
> 「既然有一半以上都获取不到那全部不获取了，只统一提醒而不根据游戏实际完成情况提醒周常，并且保留随日常提醒而提醒的功能和设置多个提醒时间点的功能，这部分可以先学习后出计划」+「周常提醒默认关闭是对的」

即**放弃按游戏周常进度判定**（原 `2026-11-26-weekly-reminder.md` 6 Task 作废，含 TaskItem.weekly 标记 / 方舟 routine.weekly 解析 / 游戏勾选列表全不要），改为：
- **纯统一提醒**：到设定时间点推一句「该清周常了」，无游戏数据依赖
- **随日常提醒**：日常推送正文里也带一句（默认关闭）
- **多时间点**：可设多个提醒时刻
- **默认关闭**

**用户再拍板（2026-11-27）**：时间点用**独立字段** `weekly_reminder_times`，不复用 `check_times`（巡检时间）——语义分离，可单独开关/改点；复用自定义提醒 `times[]` 范式。

## 2. 现状核实（2026-11-27，行号现取）

- `check_times` 链路：`core/config.py:123` 默认 `["08:30","20:30"]`；`daemon.py:258-269 read_check_times()` 直接读 config.json（改完免重启）；`daemon.py:480-542 pending_slots()` 槽位键 `YYYY-MM-DD HH:MM`、早到容差+catch_up；`daemon.py:947-1002 _tick()` 每 30s 循环；`daemon.py:344-369 .last_run` fired 账本。
- 免打扰：`core/notifier.py:203-260 in_quiet_window/should_push`；`daemon.py:702-714 _quiet_now`；周报侧路 `daemon.py:788`、手动独立提醒 `:1200` 窗内跳过不落 state——范式测试 `rl_test_quiet_bypass.py`。
- times[] 范式：`core/config.py:692-711 CustomDaily`（`time`+`times`+`days`）；`core/dailies.py:111-123 _times()`、`:345-408 standalone_due/mark_fired`（多时刻独立 `period|HH:MM` fired 键）；`daemon.py:1186-1219 _check_manual_dailies`；UI `ui/index.html:927-931` + `ui/app.js` df-times 控件。
- 随日常加内容范式：`main.py:925-955` 传 `manual_lines` 给 `build_report` → `core/analyzer.py:150-273 DailyReport` → `to_push_payload()`。
- 开关字段范式：`core/config.py DEFAULT_CONFIG["app"]`（`:120-`）、`_parse_bool`（`:856-859`）、`AppConfig` dataclass、`to_dict`、parse 装配。**注意**：`daemon.py:372-387 _coerce_bool` 惯例是「新增开关缺省开启」（老配置缺键当 True）——本次**默认关闭**必须反着来（见 §4）。
- 已有「周报」（`daemon.py:569 .last_weekly`、`core/history.py weekly_digest`）是基于游戏数据的 digest，**与本次统一提醒是两回事**，state 键不可混用。

## 3. 目标与非目标

- 目标：默认关闭；开启后按独立时间点每天推「该清周常了」；日常推送正文也带一句；多时间点、免打扰、去重齐全。
- 非目标：不按任何游戏周常进度判定；不改推送通道；不做 UI 花哨交互；不碰周报。

## 4. 核心设计

### 4.1 配置字段（core/config.py，app 段）
- `weekly_reminder_enabled: bool = False`（**默认关闭**）
- `weekly_reminder_times: List[str] = []`（独立时间点，HH:MM，≤5，去重保序；空=不按独立点推，仅随日常）
- 解析：复用 `_parse_check_times` 的时间校验思路写 `_parse_weekly_reminder_times`（非法抛 ConfigError，与 check_times 同纪律）；布尔走 `_parse_bool(..., default=False)`；`to_dict` 回写两字段。
- **默认关闭落点**：DEFAULT_CONFIG 两字段取 False/[]；dataclass default False/[]；**daemon 读取侧显式取 False**——绝不套用 `_coerce_bool` 的「缺省 True」惯例（老用户 config 缺键时保持关闭）。

### 4.2 独立时间点推送（daemon.py）
- 新 state 键 `logs/.last_weekly_reminder`（**不复用 `.last_weekly`**——那是周报的），沿用 `fired` 账本范式（`.last_run` 的 load/save + fsync + 裁剪）。
- 新槽位判定纯函数 `weekly_slots_due(now, times, state, tolerance, catch_up)`：仿 `pending_slots`，槽位键 `YYYY-MM-DD HH:MM|weekly`；早到容差、catch_up、跨零点补发同 check_times；去重靠 `state["fired"][slot]`。
- 文案纯函数 `weekly_reminder_body()` → 固定一句「该清周常了。」（无游戏数据、无变量、无情绪；文案克制）。
- 免打扰：`_quiet_now()` 窗内跳过且**不落 state**（窗后补发），仿 `daemon.py:788/1200`。
- `_tick()` 里在 manual dailies 之后加一段 `if enabled: 检查 weekly slots → 推送 → 记账`；入口函数 enabled=False 直接 return（不调度、不推、不占 state）。

### 4.3 随日常提醒加一句（main.py + analyzer.py）
- `main.py` 在 build_report 前，若 `weekly_reminder_enabled` 且当天该随日常推（去重键 `weekly|daily|YYYY-MM-DD`，每天一次），传 `weekly_line=True` 给 `build_report`。
- `core/analyzer.py` `DailyReport` 增字段 `weekly_line: bool`；`to_push_payload()` 在活动提醒之后、return 之前（`:266-272`）追加一行「· 该清周常了」。
- 与独立时间点推送**各自独立去重**（随日常每天一次 vs 独立点每点一次），避免同一时刻双推——若撞点，以独立点为准、随日常跳过（plan 细化）。

### 4.4 设置 UI（ui/index.html + ui/app.js + login_ui.py）
- 在「定时与状态」页设置卡新增抽屉「周常提醒」（参照 B11 免打扰 details 范式）：
  - 开关（嵌 summary，遵守「开关不能塞回 summary 被展开误拨」的历史坑——实际是**开关单独一行、抽屉展开只显示时间点**，见 index.html:563-565 决策：开关嵌 summary 会误触，本项开关放 details 内的 set-item 首行）
  - 多时刻列表（复用 df-times 控件：每行 time + ×，＋添加，最多 5）
- `login_ui.py`：`/api/schedule` GET 返回带 `weekly_reminder_enabled/times`；POST 保存（复用 `_normalize_times`，≤5）；`schedule_status` 暴露字段。
- `ui/app.js`：`renderSchedule` 渲染开关+时刻 chips；save/新增/删除事件走现有时刻委托范式。

## 5. 测试策略

新建 `tests/rl_test_weekly_unified.py`（纯函数 + 静态守卫）：
- 文案纯函数恒返回「该清周常了。」
- 多时间点 due 判定：早到容差内触发/超过不触发/catch_up 补发/跨零点补发/同槽不重发/状态丢失重发
- 随日常每天一次去重；免打扰窗内跳过不落 state；enabled=False 全链路不触发
- config 往返（默认 False/[]、非法时间抛错、≤5 去重）
- UI 静态守卫（新字段/抽屉/时刻控件存在）+ `node --check ui/app.js`
- `qa/run.py` 全绿；改 core/daemon/login_ui 后 `_dev_sync_engine.py` + 重启真实例验证。

## 6. 验收标准

- 新用户默认关闭、无任何周常推送；开启后到点推「该清周常了。」；日常推送正文带一句（每天一次）；多时间点各自独立；免打扰窗内静默、窗后补发；无重复推送。
- 不动版本号、不发版。

## 7. 风险与裁决记录

- **风险 A**：默认关闭与项目 `_coerce_bool` 缺省开启惯例冲突 → 裁决：读取侧显式 False，老配置缺键保持关闭（用户明确要求）。
- **风险 B**：独立点与随日常撞点双推 → 裁决：撞点以独立点为准、随日常跳过（plan 细化判定）。
- **风险 C**：state 键与周报混用 → 裁决：新开 `.last_weekly_reminder`，绝不复用 `.last_weekly`。
- **风险 D**：开关嵌 summary 误触（历史坑 index.html:563-565）→ 裁决：开关放 details 内首行，不嵌 summary。

## 8. 依赖与顺序

独立于 #11/#15；涉及后端契约与调度，风险最高，建议三项里最后做、单独一批。原 `2026-11-26-weekly-reminder.md` 作废（本 spec 取代）。
