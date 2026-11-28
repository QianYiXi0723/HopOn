# 设置页排序（#15）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 「定时与状态」页「设置」卡内 `.rule-list` 10 项按使用频率静态重排（用户已确认顺序）。

**Architecture:** 纯 `ui/index.html` DOM 顺序调整；id/class/data-tip/innerHTML 原样搬运，不改 `ui/app.js`（全按 getElementById 取节点，顺序无关）、不动 CSS、不动 makeSortable。

**Tech Stack:** HTML 静态重排、静态守卫 `tests/rl_test_settings_order.py`、`node --check`、`qa/run.py`。

**Spec:** `docs/superpowers/specs/2026-11-27-settings-order-design.md`（范围纠正后：仅限设置卡 .rule-list 10 项）

## Global Constraints
- 范围**仅限** `ui/index.html:533`「设置」卡内 `.rule-list`（`:539-773`）10 项；A 卡「提醒时间点」（`:498-530`）与账号页（`:174-492`）**不动**。
- 用户确认的目标顺序（每项 id）：`acc-dailies` → `mobile-card` → `acc-resource` → `acc-alwaysnotify` → `acc-activity` → `acc-quiet` → `acc-bgrefresh` → `acc-catchup` → `acc-autostart` → `acc-av`。
- 每项整块（含注释/data-tip/innerHTML）原样搬运，不改任何字符；`563-565` 关于「开关不嵌 summary」的注释块随 `acc-autostart` 一起搬。
- 硬约束：B10 `#dailies-list` 容器不可拆；`acc-resource` 8 个 `resin-<gid>` 保持整块；`mobile-card` 开关+验证码同抽屉。
- 改 `ui/` 后必须 `python _dev_sync_engine.py`；commit 一个主题；动代码前 `.bak`。

## Review Focus
- **输入：老用户记住的项位置变了** → 用户已明确要重排，接受适应成本；验证功能不变。
- **输入：拖拽自定义提醒行** → `acc-dailies` 整块搬到首位后 `#dailies-list` 仍可拖（rl-order-dailies）→ Task 2 真机。
- **输入：展开任一项开关** → DOM 顺序变化不影响 getElementById 绑定 → Task 2 真机。
- **输入：rl_check 标签配平/MUST_EXIST_IDS** → id 全保留、顺序无关 → Task 1 门禁。
- **输入：范围外 A 卡/账号页** → 不得被误改 → Task 1 静态守卫断言其顺序未变。

---

### Task 1: 静态守卫测试（先写失败）

**Files:**
- Create: `tests/rl_test_settings_order.py`

**Interfaces:**
- Consumes: `ui/index.html` 文本
- Produces: 无（纯守卫）

- [ ] **Step 1: 写失败测试**

```python
# tests/rl_test_settings_order.py
from pathlib import Path
import re
HTML = (Path(__file__).resolve().parent.parent / "ui" / "index.html").read_text(encoding="utf-8")

def check(name, ok):
    print(("  PASS  " if ok else "  FAIL  ") + name)
    return ok

fails = 0
def t(name, ok):
    global fails
    if not check(name, ok): fails += 1

rule = HTML[HTML.find('<div class="rule-list">'):HTML.find('</div><!-- /rule-list -->')]
ids = ['acc-dailies','mobile-card','acc-resource','acc-alwaysnotify',
       'acc-activity','acc-quiet','acc-bgrefresh','acc-catchup','acc-autostart','acc-av']
pos = [rule.find('id="' + i + '"') for i in ids]
t('T-Order 10项全部在rule-list内', all(p >= 0 for p in pos))
t('T-Order 目标顺序', pos == sorted(pos), f'实际pos={pos}')
t('T-Scope 账号页券证仍在原处',
  HTML.find('id="acc-monitor"') < HTML.find('id="tab-schedule"'))
t('T-Scope 提醒时间点卡在设置卡之前',
  HTML.find('class="card card--times sch-times"') < HTML.find('class="card card--rules set-card"'))
t('T-Intact dailies-list容器在', '<div id="dailies-list">' in rule)
t('T-Intact 8个resin阈值在', all(('id="resin-'+g+'"') in rule for g in ['genshin','starrail','zzz','bh3','arknights','endfield','wuwa','pgr']))

print(f'\n[结论] {7-fails}/7 通过')
raise SystemExit(1 if fails else 0)
```

- [ ] **Step 2: 跑测试确认失败**

Run: `python tests/rl_test_settings_order.py`
Expected: FAIL（T-Order 目标顺序，RED）

- [ ] **Step 3: 重排 DOM（按 id 整块搬移）**

操作手法（避免手抄 240 行）：在 `ui/index.html` 上用离线脚本按 id 切块重排——
1. 备份 `ui/index.html.bak-settings-order`。
2. 用 Python 脚本：定位 `<div class="rule-list">`(`:539`) 与 `</div><!-- /rule-list -->`(`:773`) 之间内容；按顶层 10 个子块的 `id="<name>"`（每个块是 `<details class="set-item" id="X">...</details>` 或 `<div class="set-item set-item--flat" id="X">...</div>`，注意 `acc-autostart` 前带 `563-565` 三行注释要一并计入该块；`acc-av` 内含 3 个嵌套 `<details class="av-steps">` 不可误切）；切出 10 块全文；按 Global Constraints 的目标顺序 join，写回 `rule-list` 内。
3. 校验：切块前后每块文本逐字相同（除顺序）、10 个 id 全在、标签配平（`<details>`/`</details>` 计数相等）。
4. 删 `.bak`。

- [ ] **Step 4: 跑测试确认通过**

Run: `python tests/rl_test_settings_order.py` 且 `node --check ui/app.js`
Expected: `7/7 通过`、node 无输出（GREEN）

- [ ] **Step 5: 提交**

```bash
git add ui/index.html tests/rl_test_settings_order.py
git commit -m "feat(ui): 设置卡10项按使用频率静态重排"
```

---

### Task 2: 门禁、镜像与真机验收

**Files:**
- Modify: `engine/ui/`（由 `_dev_sync_engine.py` 生成，不手改）

- [ ] **Step 1: node 语法检查** — `node --check ui/app.js`，Expected 无输出
- [ ] **Step 2: 同步镜像** — `python _dev_sync_engine.py`，Expected engine/ui/index.html 同步
- [ ] **Step 3: 全量门禁** — `$env:PYTHONIOENCODING='utf-8'; python qa/run.py`，Expected L0/L1/L2.5/L3 全绿（L2 若因 8765 外部实例红按既有 ruling 记录）
- [ ] **Step 4: 真机验收（临时端口 18765，AI 自主）**

打开「定时与状态」页设置卡，列「操作/预期/实测」三列：
1. 设置卡 10 项顺序 = 目标顺序（自定义提醒在最上、杀软自检在最下）；
2. 展开「自定义提醒」→ `#dailies-list` 行可拖、勾选正常；
3. 展开「体力溢出提醒」→ 8 个阈值输入框按游戏对应、保存正常；
4. 拨「手机连接」开关 → 状态变化、验证码显示正常；
5. A 卡「提醒时间点+守护进程」与账号页顺序未变。
验完 `Stop-Process` 清场。
