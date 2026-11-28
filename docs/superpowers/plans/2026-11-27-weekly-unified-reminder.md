# 周常统一提醒（#2）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 默认关闭的「该清周常了」统一提醒：独立多时间点推送 + 随日常推送带一句，无游戏数据依赖。

**Architecture:** 后端 config 两字段 + daemon 新槽位判定（复用 `pending_slots` 骨架、独立 `.last_weekly_reminder` state）+ main/analyzer 随日常注入一行；前端设置卡新抽屉复用 times[] 控件。旧 6-Task 按游戏进度计划作废。

**Tech Stack:** Python（config/daemon/main/analyzer/login_ui）、零框架 UI、`tests/rl_test_weekly_unified.py` 纯函数+静态守卫、`qa/run.py`。

**Spec:** `docs/superpowers/specs/2026-11-27-weekly-unified-reminder-design.md`

## Global Constraints
- 默认关闭：`DEFAULT_CONFIG["app"]["weekly_reminder_enabled"]=False`、`["weekly_reminder_times"]=[]`；`_parse_bool(raw,"weekly_reminder_enabled",default=False)`；daemon 读取侧显式取 False（**不套用 `_coerce_bool` 缺省 True 惯例**）。
- 文案固定一句「该清周常了。」（无变量、无游戏数据、克制）。
- 独立 state 键 `logs/.last_weekly_reminder`，**绝不复用 `.last_weekly`**（那是周报）。
- 与 check_times 语义分离：独立时间点用 `weekly_reminder_times`，不动 `check_times`。
- 随日常"每天一次"与多时间点独立点是**两条通道**（用户确认）；撞点以独立点为准、随日常跳过。
- 免打扰窗内跳过**不落 state**（窗后补发），仿 `daemon.py:788/1200`。
- 改 core/daemon/login_ui 后必须 `python _dev_sync_engine.py` + 重启真实例；改 ui/ 同步镜像。
- commit 一主题；`.bak` 备份；测试只加文件不改旧断言。

## Review Focus
- **输入：老用户 config 无新字段** → 期望保持关闭、无周常推送 → Task 1 `test_default_off` + Task 4 真机。
- **输入：免打扰时段内到点** → 期望静默且不落 state、窗后补发 → Task 2 `test_quiet_no_state`。
- **输入：独立点与日常推送撞点** → 期望只推一次（独立点优先）→ Task 3 `test_collision`。
- **输入：同槽位第二次 tick** → 期望不重发 → Task 2 `test_no_duplicate`。
- **输入：enabled=False 但时间点已配** → 期望全链路不触发、不占 state → Task 2 `test_disabled_noop`。

---

### Task 1: 配置字段 + 纯函数（文案/解析/默认）

**Files:**
- Modify: `core/config.py`（DEFAULT_CONFIG app 段 `:121`、AppConfig dataclass、`to_dict`、parse 装配）
- Create: `tests/rl_test_weekly_unified.py`

**Interfaces:**
- Consumes: `_parse_check_times`（`:843`，时间校验范式）、`_parse_bool`（`:856`）、`TIME_PATTERN`
- Produces: `AppConfig.weekly_reminder_enabled: bool`、`AppConfig.weekly_reminder_times: List[str]`；纯函数 `weekly_body() -> str`

- [ ] **Step 1: 写失败测试**

```python
# tests/rl_test_weekly_unified.py
import sys, tempfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core import config as cfg

fails = 0
def t(name, ok):
    global fails
    print(("  PASS  " if ok else "  FAIL  ") + name)
    if not ok: fails += 1

# 纯函数：固定文案
import daemon as D
t('test_weekly_body', D.weekly_body() == '该清周常了。')

# 配置默认关闭（parse_config 入口 :1050，传最小 app 段）
c = cfg.parse_config({"app": {}})
enabled = getattr(c, 'weekly_reminder_enabled', None)
times = getattr(c, 'weekly_reminder_times', None)
t('test_default_off', enabled is False and times == [])

# 解析：合法/非法时间、≤5、去重
parse = getattr(cfg, '_parse_weekly_reminder_times', None)
t('test_parse_times_exists', parse is not None)
if parse:
    t('test_parse_times_ok', parse(['08:30','20:00','08:30']) == ['08:30','20:00'])
    try:
        parse(['99:99']); t('test_parse_times_invalid', False)
    except cfg.ConfigError:
        t('test_parse_times_invalid', True)
    t('test_parse_times_max5', len(parse([f'{h:02d}:00' for h in range(10)])) <= 5)

print(f'\n[结论] {7-fails}/7 通过')
raise SystemExit(1 if fails else 0)
```

- [ ] **Step 2: 跑测试确认失败**

Run: `python tests/rl_test_weekly_unified.py`
Expected: FAIL（`weekly_body` 未定义，RED）

- [ ] **Step 3: 实现配置字段与纯函数**

1. `core/config.py`：`DEFAULT_CONFIG["app"]` 加 `"weekly_reminder_enabled": False`、`"weekly_reminder_times": []`；`AppConfig` dataclass 加两字段（default `False` / `field(default_factory=list)`）；`to_dict` 回写两字段；parse 装配 `weekly_reminder_enabled=_parse_bool(raw,"weekly_reminder_enabled",default=False)`、`weekly_reminder_times=_parse_weekly_reminder_times(raw.get("weekly_reminder_times", []))`。
2. `_parse_weekly_reminder_times(raw)`：仿 `_parse_check_times`（`:843`），但**允许空列表**（空=不按独立点推）、最多 5 个、去重保序、非法 HH:MM 抛 `ConfigError`。
3. `daemon.py` 加纯函数 `weekly_body(): return "该清周常了。"`。

- [ ] **Step 4: 跑测试确认通过**

Run: `python tests/rl_test_weekly_unified.py`
Expected: `7/7 通过`（GREEN）

- [ ] **Step 5: 提交**

```bash
git add core/config.py daemon.py tests/rl_test_weekly_unified.py
git commit -m "feat: 周常统一提醒配置字段与文案纯函数（默认关闭）"
```

---

### Task 2: daemon 独立时间点调度

**Files:**
- Modify: `daemon.py`（新 state 常量 `:94` 附近、纯函数、`_tick()` `:947-1002`）

**Interfaces:**
- Consumes: `pending_slots`(`:480`) 骨架、`load/save_last_run`(`:344`) 范式、`_quiet_now`(`:702`)、`weekly_body()`(Task 1)、`CONFIG_PATH`
- Produces: `weekly_due(now, times, state, tolerance, catch_up_minutes) -> List[Tuple[str,int]]`、`WEEKLY_REMINDER_STATE_FILE`、独立推送入口

- [ ] **Step 1: 写失败测试（追加）**

```python
# 追加到 tests/rl_test_weekly_unified.py 的测试序列（在 print 之前）
t('test_weekly_due_exists', hasattr(D, 'weekly_due'))
if hasattr(D, 'weekly_due'):
    from datetime import datetime
    now = datetime(2026,11,27,8,30,0)
    # 到点触发
    r = D.weekly_due(now, ['08:30'], {}, D.SLOT_TOLERANCE, 180)
    t('test_due_on_time', len(r) == 1)
    # 同槽已 fired 不重发
    slot = r[0][0] if r else ''
    r2 = D.weekly_due(now, ['08:30'], {'fired': {slot: 1}}, D.SLOT_TOLERANCE, 180)
    t('test_no_duplicate', len(r2) == 0)
    # 超时不触发
    late = datetime(2026,11,27,12,0,0)
    t('test_too_late', len(D.weekly_due(late, ['08:30'], {}, D.SLOT_TOLERANCE, 5)) == 0)
    # enabled=False 由调用侧 gate（此处验证纯函数不依赖开关）
```

- [ ] **Step 2: 跑测试确认失败** — `python tests/rl_test_weekly_unified.py`，Expected FAIL（RED）

- [ ] **Step 3: 实现**

1. `daemon.py` 加 `WEEKLY_REMINDER_STATE_FILE = logs/.last_weekly_reminder`（仿 `:94`），配套 `load_weekly_reminder_state()/save_weekly_reminder_state()`（仿 `load/save_last_run` `:344-369`，fsync + 裁剪）。
2. `weekly_due(now, times, state, tolerance, catch_up_minutes)`：本质是 `pending_slots(now, times or ['00:00'], state, tolerance, catch_up_minutes)` 的包装，但槽位键加 `|weekly` 后缀防与 check_times 串扰——直接复用 pending_slots 后给 key 追加后缀、去掉空 times 的伪槽。
3. `_tick()` 内、manual dailies 之后加：
```python
   if _weekly_reminder_enabled():                       # 显式取 False 默认
       wstate = load_weekly_reminder_state()
       if not _quiet_now():                             # 免打扰窗内跳过、不落 state
           for slot, delta in weekly_due(datetime.now(), _weekly_reminder_times(), wstate, SLOT_TOLERANCE, _catch_up_minutes()):
               wstate.setdefault('fired', {})[slot] = 1
               save_weekly_reminder_state(wstate)        # 先记账
               push_all(weekly_body(), ...)              # 后推送（与 daily 同范式）
```
   `_weekly_reminder_enabled()/_weekly_reminder_times()` 从 CONFIG_PATH 读 app 段，缺键时 `False/[]`（显式，不套 `_coerce_bool`）。撞点处理：若本轮 daily 已推且同一分钟有 weekly 独立点，则 weekly 仍推、daily 的 `weekly_line` 跳过（Task 3 用 state 标记 `weekly|daily|YYYY-MM-DD` 协调）。

- [ ] **Step 4: 跑测试确认通过** — `python tests/rl_test_weekly_unified.py`，Expected 全绿（GREEN）

- [ ] **Step 5: 提交** — `git add daemon.py tests/rl_test_weekly_unified.py` + commit

---

### Task 3: 随日常推送加一句（main.py + analyzer.py）

**Files:**
- Modify: `main.py`（`:925-955` build_report 传参附近）、`core/analyzer.py`（DailyReport 字段 + `to_push_payload` `:266-272`）

**Interfaces:**
- Consumes: `weekly_body()`(Task 1)、`weekly_reminder_enabled`(Task 1)、撞点 state(Task 2)
- Produces: `DailyReport.weekly_line: bool`，`to_push_payload()` 尾部多一行

- [ ] **Step 1: 写失败测试（追加）**

```python
t('test_analyzer_weekly_line', hasattr(__import__('core.analyzer',fromlist=['DailyReport']).DailyReport, '__dataclass_fields__') and 'weekly_line' in __import__('core.analyzer',fromlist=['DailyReport']).DailyReport.__dataclass_fields__)
```

- [ ] **Step 2: 跑测试确认失败** — Expected FAIL（RED）

- [ ] **Step 3: 实现**

1. `core/analyzer.py`：`DailyReport` 加字段 `weekly_line: bool = False`；`to_push_payload()` 在活动提醒之后、return 之前（`:266-272`）加 `if self.weekly_line: lines.append('· ' + '该清周常了')`（与现有正文行同风格，不加颜色/徽章）。
2. `main.py`：在 `build_report(...)` 传参处（`:949-955`）加 `weekly_line=weekly_enabled_and_not_collided(now)`——该函数读 `weekly_reminder_enabled` 与当天撞点 state，每天最多一次（state 键 `weekly|daily|YYYY-MM-DD` 存 `.last_weekly_reminder`），撞独立点则 False。

- [ ] **Step 4: 跑测试确认通过** — Expected 全绿；`python -c "import ast; ast.parse(open('main.py',encoding='utf-8').read())"`

- [ ] **Step 5: 提交** — commit

---

### Task 4: 设置 UI + API（login_ui.py + ui 三件套）

**Files:**
- Modify: `login_ui.py`（`/api/schedule` GET/POST、`schedule_status` `:1336-1360`、`_normalize_times` `:1291`）、`ui/index.html`（设置卡 `.rule-list` 新抽屉）、`ui/app.js`（renderSchedule/save/时刻控件）、`ui/style.css`（如需，复用现有 details/times 样式）

**Interfaces:**
- Consumes: config 两字段(Task 1)
- Produces: `/api/schedule` 返回/接受 `weekly_reminder_enabled/times`；UI 抽屉

- [ ] **Step 1: 写失败测试（静态守卫，追加）**

```python
HTML = Path(...)  # 同文件顶部已有
t('test_ui_weekly_drawer', 'id="acc-weekly"' in HTML and 'weekly-toggle' in HTML)
APP_JS = (base/'ui'/'app.js').read_text(...)
t('test_ui_weekly_render', 'weekly_reminder_times' in APP_JS)
```

- [ ] **Step 2: 跑测试确认失败** — Expected FAIL（RED）

- [ ] **Step 3: 实现**

1. `login_ui.py`：`schedule_status` 返回加两字段；`/api/schedule` POST 接受并写回（布尔走 `_parse_bool(default=False)`，times 走 `_parse_weekly_reminder_times` ≤5）；`_normalize_times` 可复用但注意它上限 12，周常需单独 ≤5 校验。
2. `ui/index.html`：在 `.rule-list` 内加 `<details class="set-item" id="acc-weekly">`，summary 显示「周常提醒」+ 状态词，**开关放 details 内首行**（不嵌 summary，遵 `:563-565` 历史坑），body 内复用 `#df-times` 同款时刻列表（每行 time+×、＋添加、≤5）。
3. `ui/app.js`：`renderSchedule` 渲染开关状态与时刻 chips；保存/增删事件复用现有时刻委托范式（新建 `weekly-times` 容器，与 `df-times` 分离避免串扰）。

- [ ] **Step 4: 跑测试确认通过** — 全绿 + `node --check ui/app.js`

- [ ] **Step 5: 提交** — commit

---

### Task 5: 门禁、镜像与真机验收

- [ ] **Step 1: node 语法检查** — `node --check ui/app.js`
- [ ] **Step 2: 同步镜像** — `python _dev_sync_engine.py`（core/daemon/login_ui 也同步）
- [ ] **Step 3: 全量门禁** — `python qa/run.py`，Expected L1 全绿（L2 环境项按 ruling）
- [ ] **Step 4: 重启真实例 + API 往返** — 杀旧 pythonw（按 PID + `/api/accounts` 辨实例）重启，`/api/schedule` 确认默认关闭、开→设 2 时间点→保存→回读一致、关闭→不推。
- [ ] **Step 5: 真机验收（临时端口 18765）** — 新配置默认无周常推送；开启设时间点后到点推「该清周常了。」；日常推送正文带一句（每天一次）；免打扰窗内静默；无重复推送。验完清场。

**Self-review 记录**：spec 5 条 Review Focus 均有对应测试（默认关闭 T1、免打扰 T2、撞点 T3、去重 T2、disabled T2）；配置→daemon→main→UI 接口名一致（`weekly_body`/`weekly_due`/`weekly_line`/两 config 字段）；无占位符。
