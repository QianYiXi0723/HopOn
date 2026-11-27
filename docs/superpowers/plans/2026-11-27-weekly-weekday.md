# 周常提醒按星期几定时 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把周常提醒从每天 HH:MM 改为按星期几+时间定时，默认周日 18:00，删除随日常带一句。

**Architecture:** 保持 `weekly_reminder_times` 为 `List[str]`，元素从 `"18:00"` 改为 `"<wd>|<HH:MM>"`（wd 0=周一..6=周日，对齐 Python weekday()）。改解析函数（`_parse_weekly_reminder_times`）、新增调度判定（`weekly_slot_due`）、删随日常链路（main.py + analyzer）、改 UI（星期下拉 + chip 显示）。补发不跨周、默认值前端预填。

**Tech Stack:** Python（core/config.py、daemon.py、main.py、core/analyzer.py、login_ui.py），原生 JS（ui/app.js）、HTML（ui/index.html），测试 `tests/rl_test_*.py`（qa/run.py 自动发现）。

**Spec:** `docs/superpowers/specs/2026-11-27-weekly-weekday-design.md`

## Global Constraints

- 时间点格式 `"<wd>|<HH:MM>"`，wd 0=周一…6=周日；最多 5 个；去重；按 `(wd, hm)` 排序。
- 默认常量 `DEFAULT_WEEKLY_REMINDER_TIMES = ["6|18:00"]`（周日 18:00）；功能 `weekly_reminder_enabled` 默认 `False`。
- 老格式裸 `"18:00"` 直接重置为 `["6|18:00"]`（用户拍板，不保留老值）。
- 补发不跨周：周日过点且超窗口 → 等下周日，不周一补。
- 默认值前端预填：开关打开且列表空时，前端填 `6|18:00` 并保存。
- 去重键带 `|weekly` 后缀并与巡检/周报账本隔离；带日期，一周只在该周几触发一次。
- 不改版本号、不建 tag、不发版；改动进 `feat/manual-dailies`。
- 改完 `core/*` / `login_ui.py` / `ui/*` 必须跑 `python _dev_sync_engine.py` 同步 engine 镜像。
- 测试只许加文件、不许改旧断言迁就结果（除非功能被明确要求删除，此时改断言守护新事实）。
- 验证唯一可靠：`python qa/run.py` 全绿（L0/L1/L2/L2.5）。

## Review Focus

- **周三 09:00 的提醒不能在周日 09:00 推**（weekday 匹配错）：Task 2 的 `weekly_slot_due` 周三/周日交叉测试钉死。
- **周日 18:00 过点超窗口不能在周一补发**（补发跨周）：Task 2 跨周测试钉死。
- **老配置 `["18:00"]` 加载后不会每天 18:00 推**（迁移错）：Task 1 解析测试 + Task 2 用迁移后值断言。
- **开关打开时空列表用户看不到任何时间点**（前端没预填）：Task 4 UI 测试钉死预填 `6|18:00`。
- **删随日常链路后日常推送不再带「该清周常了」**（漏删）：Task 3 测试断言 main.py 无 weekly_line、analyzer 无该行。

---

### Task 1: 配置层时间格式改造

**Files:**
- Modify: `core/config.py:124-126`（default_config）、`core/config.py:724-725`（dataclass 字段保持 List[str]）、`core/config.py:864-881`（`_parse_weekly_reminder_times`）
- Test: `tests/rl_test_weekly_unified.py`（追加用例）

**Interfaces:**
- Consumes: `TIME_PATTERN`（config.py 已存在）、`ConfigError`。
- Produces: `DEFAULT_WEEKLY_REMINDER_TIMES = ["6|18:00"]`；`_parse_weekly_reminder_times(raw)` 返回合规 `List[str]`（元素 `"wd|HH:MM"`）。

- [ ] **Step 1: 写失败测试**（tests/rl_test_weekly_unified.py 追加）

```python
def test_weekly_parse_weekday_format():
    parse = getattr(cfg, '_parse_weekly_reminder_times', None)
    assert parse(["6|18:00", "2|09:30"]) == ["2|09:30", "6|18:00"]  # 按(wd,hm)排序
    assert parse(["6|18:00", "6|18:00"]) == ["6|18:00"]              # 去重
    assert getattr(cfg, 'DEFAULT_WEEKLY_REMINDER_TIMES', None) == ["6|18:00"]

def test_weekly_parse_rejects_bad():
    # 项目测试是纯 rl_test_*.py 脚本，不用 pytest，用 try/except 范式
    for bad in (["7|18:00"], ["6|25:00"], ["6|18:00"] * 6):
        try:
            cfg._parse_weekly_reminder_times(bad)
        except cfg.ConfigError:
            continue
        raise AssertionError(f"应拒绝 {bad}")

def test_weekly_parse_legacy_reset():
    # 老格式裸 HH:MM → 重置为默认周日18点（用户拍板）
    assert cfg._parse_weekly_reminder_times(["18:00"]) == ["6|18:00"]
    assert cfg._parse_weekly_reminder_times([]) == []
```

- [ ] **Step 2: 跑测试确认 RED**

Run: `python tests/rl_test_weekly_unified.py`
Expected: 新增用例 FAIL。

- [ ] **Step 3: 最小实现**

在 config.py 顶部常量区加 `DEFAULT_WEEKLY_REMINDER_TIMES = ["6|18:00"]`。重写 `_parse_weekly_reminder_times`：

```python
_WEEKLY_SLOT_PATTERN = __import__('re').compile(r'^([0-6])\|([01]\d|2[0-3]):[0-5]\d$')

def _parse_weekly_reminder_times(raw):
    """周常提醒（按星期几）：元素 "<wd>|<HH:MM>"，wd 0=周一..6=周日；≤5、去重、按(wd,hm)排序。
    老格式裸 HH:MM 直接重置为默认周日18点（2026-11-27 用户拍板）。"""
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise ConfigError("app.weekly_reminder_times 必须是数组")
    result = []
    for item in raw:
        text = str(item).strip()
        m = _WEEKLY_SLOT_PATTERN.match(text)
        if not m:
            # 老格式裸 HH:MM → 整体重置为默认
            if TIME_PATTERN.match(text):
                return list(DEFAULT_WEEKLY_REMINDER_TIMES)
            raise ConfigError(f'app.weekly_reminder_times 中的 "{text}" 不是合法的 "周几|HH:MM"')
        if text not in result:
            result.append(text)
    if len(result) > 5:
        raise ConfigError("app.weekly_reminder_times 最多 5 个时间点")
    result.sort(key=lambda s: (int(s.split('|')[0]), s.split('|')[1]))
    return result
```

- [ ] **Step 4: 跑测试确认 GREEN**

Run: `python tests/rl_test_weekly_unified.py`
Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add core/config.py tests/rl_test_weekly_unified.py
git commit -m "feat(weekly): 配置层时间格式改周几|HH:MM,默认周日18点,老格式重置"
```

---

### Task 2: 调度层新增 weekday 判定

**Files:**
- Modify: `daemon.py:402-413`（`weekly_reminder_due`）、`daemon.py:1284-1319`（`_check_weekly_reminder` 调用）
- Test: `tests/rl_test_weekly_unified.py`（追加用例）

**Interfaces:**
- Consumes: Task 1 的 `"wd|HH:MM"` 格式；`SLOT_TOLERANCE`、`read_catch_up_minutes()`、`datetime`。
- Produces: `weekly_slot_due(now, times, state, tolerance, catch_up_minutes) -> List[Tuple[str,int]]`，`weekly_reminder_due` 改为委托它；去重键 `"YYYY-MM-DD HH:MM|weekly"`。

- [ ] **Step 1: 写失败测试**

```python
def test_weekly_slot_weekday_match():
    from datetime import datetime
    # 周日 18:00 的槽位
    sun_1800 = datetime(2026, 11, 29, 18, 0, 0)  # 2026-11-29 是周日
    assert any('|weekly' in k for k, _ in D.weekly_slot_due(sun_1800, ["6|18:00"], {}, 30, 0))
    # 周三 18:00 不触发周日槽位
    wed_1800 = datetime(2026, 11, 25, 18, 0, 0)
    assert D.weekly_slot_due(wed_1800, ["6|18:00"], {}, 30, 0) == []

def test_weekly_slot_no_cross_week_catchup():
    from datetime import datetime
    # 周日 18:00 错过，周一 09:00 不补发（即使开大补发窗口）
    mon_0900 = datetime(2026, 11, 30, 9, 0, 0)
    assert D.weekly_slot_due(mon_0900, ["6|18:00"], {}, 30, 60*24) == []
```

- [ ] **Step 2: 跑测试确认 RED**

Run: `python tests/rl_test_weekly_unified.py`
Expected: 新增用例 FAIL（`weekly_slot_due` 不存在）。

- [ ] **Step 3: 实现 `weekly_slot_due`**

在 `daemon.py` 的 `weekly_reminder_due` 前新增：

```python
def weekly_slot_due(now, times, state, tolerance, catch_up_minutes):
    """按星期几定时判定（2026-11-27）：元素 "wd|HH:MM"，仅 now.weekday()==wd 才到点。
    去重键带日期+HH:MM+|weekly；补发不跨周（只在 wd 当天及当天窗口内）。纯函数。
    """
    current = now
    fired = (state or {}).get("fired") or {}
    today = current.strftime("%Y-%m-%d")
    pending = []
    for text in list(times or []):
        try:
            wd_s, hm = text.split("|")
            wd = int(wd_s)
            hour, minute = (int(p) for p in hm.split(":"))
        except (ValueError, AttributeError):
            continue
        if current.weekday() != wd:
            continue     # 非指定周几：不触发、不补发（不跨周）
        target = current.replace(hour=hour, minute=minute, second=0, microsecond=0)
        delta = int((current - target).total_seconds())
        if not (-tolerance <= delta <= max(int(catch_up_minutes), 0) * 60):
            continue
        key = f"{today} {hm}|weekly"
        if key not in fired:
            pending.append((key, delta))
    return pending
```

把 `weekly_reminder_due` 改为委托 `weekly_slot_due`（保留函数签名以兼容既有调用）：

```python
def weekly_reminder_due(now, times, state, tolerance, catch_up_minutes):
    return weekly_slot_due(now, times, state, tolerance, catch_up_minutes)
```

`_check_weekly_reminder` 无需改（仍传 `times`、`state` 等，签名一致）。

- [ ] **Step 4: 跑测试确认 GREEN**

Run: `python tests/rl_test_weekly_unified.py`
Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add daemon.py tests/rl_test_weekly_unified.py
git commit -m "feat(weekly): 调度加weekday匹配+补发不跨周,去重键带日期"
```

---

### Task 3: 删除「随日常带一句」链路

**Files:**
- Modify: `main.py:948-977`（删整段）、`main.py:986`（build_report 去 weekly_line 参数）、`core/analyzer.py:38`（字段）、`core/analyzer.py:275-278`（渲染）、`core/analyzer.py:390,408`（函数参数）
- Test: `tests/rl_test_weekly_unified.py`、`tests/rl_test_quiet_bypass.py`（相关段改守护新事实）

**Interfaces:**
- Consumes: 无（纯删除）。
- Produces: 日常推送不含「该清周常了」；`DailyReport` 无 `weekly_line` 字段；`build_report` 无 `weekly_line` 参数。

- [ ] **Step 1: 写失败测试**（改现有断言守护删除）

`tests/rl_test_weekly_unified.py` 顶部已有 `ROOT/BASE`、`cfg`、`D`(=daemon) 等读入；追加时用同样的模式读入 main.py 和 analyzer 的 DailyReport：

```python
from pathlib import Path as _Path
import sys as _sys
_ROOT = _Path(__file__).resolve().parent.parent
_sys.path.insert(0, str(_ROOT))
from core.analyzer import DailyReport as _DailyReport
_MAIN = (_ROOT / "main.py").read_text(encoding="utf-8")

def test_weekly_line_removed():
    assert 'weekly_line' not in getattr(_DailyReport, '__dataclass_fields__', {})
    assert '该清周常了' not in _MAIN
```

- [ ] **Step 2: 跑测试确认 RED**

Run: `python tests/rl_test_weekly_unified.py`
Expected: 新用例 FAIL。

- [ ] **Step 3: 删除**

- `main.py`：删 948-977 整段（weekly_line 判定与 state 写入）；**先 `grep -n "build_report" main.py` 找全所有调用点**（不止第 986 行一处），把每处 `weekly_line=weekly_line` 参数去掉。
- `core/analyzer.py`：删 dataclass 的 `weekly_line: bool = False` 字段；删 275-278 的渲染分支；删 `format` 函数签名里的 `weekly_line: bool = False` 参数与传给 `DailyReport` 的地方（390/408 附近）。
- `tests/rl_test_quiet_bypass.py`：若有 weekly_line 相关断言，改为守护"随日常链路不存在"。

- [ ] **Step 4: 跑测试确认 GREEN**

Run: `python tests/rl_test_weekly_unified.py && python tests/rl_test_quiet_bypass.py`
Expected: 全 PASS。

- [ ] **Step 5: 提交**

```bash
git add main.py core/analyzer.py tests/rl_test_weekly_unified.py tests/rl_test_quiet_bypass.py
git commit -m "refactor(weekly): 删除随日常推送带一句链路"
```

---

### Task 4: UI 加星期几下拉 + chip 显示

**Files:**
- Modify: `ui/index.html:782-787`、`ui/app.js:1623-1631`（渲染）、`ui/app.js:2667-2672`（读取/保存）、`ui/app.js:2721-2730`（添加）
- Test: `tests/rl_test_batchB_tips.py`（追加 UI 守卫）

**Interfaces:**
- Consumes: Task 1 格式 `"wd|HH:MM"`；后端 `/api/schedule` 返回 `weekly_reminder_times`。
- Produces: `#weekly-new-weekday` 下拉（value 0-6，默认 6）；chip 显示「周日 18:00」；`weeklyTimesFromDom()` 返回 `"wd|HH:MM"` 列表。

- [ ] **Step 1: 写失败测试**

```python
def test_weekly_ui_weekday():
    html = HTML  # ui/index.html
    js = JS      # ui/app.js
    assert 'id="weekly-new-weekday"' in html
    assert '留空=只随日常推送' not in html
    assert 'weekly-new-weekday' in js          # 添加时读取 wd
    assert '周日' in js                        # chip 显示星期
```

- [ ] **Step 2: 跑测试确认 RED**

Run: `python tests/rl_test_batchB_tips.py`
Expected: 新用例 FAIL。

- [ ] **Step 3: 实现 UI**

`ui/index.html`（周常抽屉 782-787）：
- hint 文案改为「提醒时刻（最多 5 个，按星期几定时）：」
- 新增下拉 `<select id="weekly-new-weekday">`，选项「周一..周日」value 0-6，默认选中 value=6（周日）
- 时间 input `value="18:00"`
- 删掉 chip 空态文案「留空=只随日常推送」

`ui/app.js`：
- 加常量 `var WD_LABELS = ['周一','周二','周三','周四','周五','周六','周日'];`
- 渲染（1623-1631）：`wTimes.map(...)` 里把 `"6|18:00"` 解析为 `wd,hm`，chip 文本显示 `WD_LABELS[wd] + ' ' + hm`，`data-weekly-remove` 仍是原始 `"wd|hm"`。
- 读取（2667-2671）：`weeklyTimesFromDom` 的 filter 正则改为 `/^[0-6]|\d{1,2}:\d{2}$/`（匹配 `"6|18:00"`）。
- 添加（2722-2729）：读 `#weekly-new-weekday` 的 value 与 `#weekly-new-time`，拼 `wd + '|' + value`，去重/≤5 判断基于拼接值。
- 前端预填（开关 change 2721）：`saveWeekly()` 内，若 `enabled && times.length===0`，先 `times = ['6|18:00']` 再提交并渲染。

- [ ] **Step 4: 跑测试确认 GREEN**

Run: `python tests/rl_test_batchB_tips.py && node --check ui/app.js`
Expected: 全 PASS、JS 语法无误。

- [ ] **Step 5: 同步 engine 镜像并提交**

```bash
python _dev_sync_engine.py
git add ui/index.html ui/app.js tests/rl_test_batchB_tips.py
git commit -m "feat(weekly): UI加星期下拉+chip显示周日18:00+开关预填默认值"
```

---

### Task 5: 全量验证 + 收尾

**Files:** 无（验证与同步）

**Interfaces:** Consumes: Task 1-4 全部产出。

- [ ] **Step 1: 同步 engine 镜像**

Run: `python _dev_sync_engine.py`
Expected: 输出同步文件清单。

- [ ] **Step 2: 跑 qa 全量**

Run: `python qa/run.py`
Expected: L0 OK、L1 全绿（0 FAIL）、L2/L2.5 OK、退出码 0。

- [ ] **Step 3: 真机/页面核对（如条件允许）**

刷新页面 → 定时与状态 → 周常提醒抽屉：应见星期下拉默认「周日」、时间默认「18:00」；打开开关 → chip 出现「周日 18:00」；添加「周三 09:00」→ chip 两条按周一..日排序。

- [ ] **Step 4: 最终提交（如有同步产生的 diff）**

```bash
git status --short   # 确认无遗漏的 engine 镜像 diff（engine 是 gitignored，应无）
```
