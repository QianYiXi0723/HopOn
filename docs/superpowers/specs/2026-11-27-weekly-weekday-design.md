# 周常提醒改为「按星期几定时」设计（2026-11-27）

## 1. 背景与问题

用户看周常提醒设置时问「留空是星期日每次都提醒还是只有一次」，并指出两点：
- **语义含糊**：现有文案「可留空=只随日常推送带一句」没说清频率。
- **频率太高**：随日常推送每天带一句「该清周常了」（`main.py:948-977` 用 `weekly|daily|当天` 保证一天一次），用户认为周常不该这么高频。

**现有实现实况**（读代码确认）：
- 独立时间点 `weekly_reminder_times` 是 `List[str]` 的 `HH:MM`，`daemon._check_weekly_reminder`（`daemon.py:1284`）每天在这些时刻推一句，纯 HH:MM 匹配、**没有"周几"概念**——设了 `18:00` 就是每天 18:00 推。
- 留空时独立点不推（`daemon.py:1294` 直接 return），但每天随日常推送带一行（`main.py`），由 analyzer 的 `weekly_line` 渲染。
- 整个功能**默认关闭**（`weekly_reminder_enabled=False`）。

## 2. 目标 / 非目标

**目标**
1. 提醒时间点改为「星期几 + 时间」，每个点指定一个周几，最多 5 个。
2. 开启功能时的**默认时间点是周日 18:00**（一条）。
3. **删除「随日常推送带一句」**链路——周常只在指定周几的指定时刻推，不再每天带。
4. 界面能选周几、显示「周日 18:00」这样的时刻。

**非目标**
- 不改自定义提醒（`core/dailies.py` 的 times[]）的打卡/推送逻辑。
- 不按游戏周常完成进度判断（现有口径「不判断完成情况，纯提醒」保留）。
- 不做多周几（一个时间点选多个星期）——用户明确每点一个周几。

## 3. 数据契约

`weekly_reminder_times` 保持 `List[str]` 类型，元素格式从 `"18:00"` 改为 `"<wd>|<HH:MM>"`：

- `wd`：0=周一 … 5=周六 … 6=周日（对齐 Python `datetime.weekday()`）。
- `HH:MM`：24 小时制，两位时分。
- 例：`"6|18:00"` = 周日 18:00；`"2|09:30"` = 周三 09:30。

**为什么用紧凑字符串而不是 dict 列表**：保持 `List[str]` 类型不变，`models.py` 的 dataclass 字段、`login_ui.py` 的 JSON 读写、序列化链路全部不动，只改解析函数与调度判断。改动面最小（ponytail），语义仍清晰。UI 显示时格式化成「周日 18:00」。

**默认值**：`weekly_reminder_enabled=False` 时 `weekly_reminder_times` 仍是 `[]`（功能关闭，无意义）。用户开启开关时，若时间点为空，UI 预填默认 `6|18:00` 并保存；后端默认常量 `DEFAULT_WEEKLY_REMINDER_TIMES = ["6|18:00"]` 供新配置采用。

## 4. 兼容与迁移

- **老格式 `["18:00"]` 直接重置为 `["6|18:00"]`**（用户拍板）：`_parse_weekly_reminder_times` 遇到不含 `|` 的裸 HH:MM 项，舍弃；若结果为空且原输入非空，回落到默认 `["6|18:00"]`。
- 老的空列表 `[]`（功能从未开过）保持 `[]`，不强行塞默认值——开启时由 UI 预填。
- 升级不需要迁移脚本，解析时即时归一。

## 5. 各层改动

### 5.1 `core/config.py`
- `_parse_weekly_reminder_times`：新格式校验 `^\d\|([01]\d|2[0-3]):[0-5]\d$`（wd 0-6、合法 HH:MM）、≤5、去重、按 `(wd, hm)` 排序。裸 HH:MM 老值按第 4 节处理。
- 新增常量 `DEFAULT_WEEKLY_REMINDER_TIMES = ["6|18:00"]`。
- `default_config` 里 `weekly_reminder_times` 仍为 `[]`（关闭态）。

### 5.2 `daemon.py`
- 新增纯函数 `weekly_slot_due(now, times, state, tolerance, catch_up_minutes)`：
  - 对每个 `"wd|hm"`，只有 `now.weekday() == wd` 时才判到点/补发（窗口逻辑同 `pending_slots`：`[-tolerance, +catch_up]`）。
  - 去重键 `"YYYY-MM-DD HH:MM|weekly"`（带日期，一周只在那个周几触发一次；跨周同 wd 是另一天，键不同）。
  - 迟过目标超出补发窗口当天不再触发（不跨到下一周）。
- `weekly_reminder_due` 改为调用 `weekly_slot_due`（或就地扩展），保留 `|weekly` 后缀与巡检/周报账本隔离。
- `_check_weekly_reminder` 调用新判定，其余推送逻辑不变。

### 5.3 `main.py`
- **删除 948-977 整段**（随日常带一句的 `weekly_line` 判定与 state 写入）。
- `build_report(..., weekly_line=...)` 调用处去掉 `weekly_line` 参数（或传 False；按 `analyzer.py` 是否还保留字段决定，见 5.5）。

### 5.4 `login_ui.py`
- `save_weekly_reminder` 的 `times` 交给新的 `_parse_weekly_reminder_times`，格式校验自动生效；无需其他改动。

### 5.5 `core/analyzer.py`
- `DailyReport.weekly_line` 字段与渲染的「· 该清周常了」行：随日常链路删除后成为死代码。**移除**字段与渲染分支（连带 `format` 的 `weekly_line` 参数），测试 `rl_test_weekly_unified.py::test_analyzer_weekly_line` 同步改。

### 5.6 UI（`ui/index.html` + `ui/app.js`）
- 周常抽屉（`index.html:782-787`）：
  - 文案改为「提醒时刻（最多 5 个，按星期几定时）：」。
  - 新增星期几下拉 `<select id="weekly-new-weekday">`（周一…周日，默认周日）。
  - 时间输入默认 `18:00`。
  - chip 显示「周日 18:00」；删除按钮沿用现有委托。
- `app.js` 的 `weekly-times` 渲染/保存：解析 `"wd|hm"` 成显示文本；添加时把选中的 wd 与 hm 拼成 `"wd|hm"` 提交。
- 开关打开时若列表为空，预填默认 `6|18:00`（前端或后端二选一，实现时定；倾向前端预填+保存，所见即所得）。

## 6. 测试策略

- `tests/rl_test_weekly_unified.py`：
  - 新格式解析合法/非法（wd 越界、HH:MM 非法、>5、去重、排序）。
  - 老格式 `["18:00"]` → 重置为 `["6|18:00"]`。
  - `weekly_slot_due`：周三设的周日在周三不触发、周日触发；补发窗口内/外；跨周同 wd 是不同键。
  - 确认默认常量 = `["6|18:00"]`。
  - `test_analyzer_weekly_line` 改为断言字段已移除（或改测别的）。
- `tests/rl_test_batchB_tips.py` / UI 守卫：周常抽屉新增 weekday 下拉、文案更新。
- `main.py` 随日常链路删除：`rl_test_quiet_bypass.py` 里相关 `weekly_line` 段同步。
- qa 全量 L0/L1/L2 绿。

## 7. 风险与注意

- **去重键带日期**：`fired` 账本会随周累积（每周一条），`.last_weekly_reminder` 文件大小可忽略；现有 `_prune` 若按 period 清理需兼容新键格式。
- **补发不跨周**：周日 18:00 错过且超过补发窗口 → 不补到周一，等下周日。**用户已确认**（2026-11-27）。这符合「按周几定时」语义。
- **版本号**：不改版本号、不建 tag、不发版（沿用用户"攒着发"偏好，改动先进 feat/manual-dailies）。

## 8. 已确认决策（2026-11-27 用户拍板）

- 补发不跨周：周日错过且超窗口 → 等下周日，不周一补。
- 默认值前端预填：用户打开开关且时间点为空时，前端预填 `6|18:00` 并保存，所见即所得。
- 其余已定：默认周日 18:00、删除随日常带一句、每点一个周几、老格式直接重置为周日 18:00（见第 2/4 节）。
