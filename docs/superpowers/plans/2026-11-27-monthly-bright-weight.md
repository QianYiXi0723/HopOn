# 月报变亮加权（#11）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 月报总表变亮改为「游戏为主体 + 自定义提醒完成率封顶 1 档」，与自定义条目数解耦。

**Architecture:** 纯前端 `ui/app.js` 月报总表分支；把档位计算抽成纯函数 `monthBrightLevel(games, dayGames)` 供 GUI 与测试共用；不动后端（数据链已通，`cd:` 伪游戏已在 `payload.games`）。

**Tech Stack:** 零框架原生 JS、静态守卫 `tests/rl_test_month_bright.py` + node 行为断言、`qa/run.py` 门禁。

**Spec:** `docs/superpowers/specs/2026-11-27-monthly-bright-weight-design.md`（含用户纠正后的口径：自定义完成率封顶 1 档）

## Global Constraints
- 口径（spec §3）：`score = gameDone + (cdTotal>0 ? cdDone/cdTotal : 0)`，`lv = clamp(round(score), 0, min(8, gameTotal))`；**自定义贡献封顶 1 档、与条目数无关**。
- `total`/图例档数只数真游戏（排除 `cd:`）；tip 仍显示真实游戏完成数 `完成 X/Y`，自定义不写进 X/Y。
- 不改后端 `login_ui.py`/`core/history.py`、不动 `ui/style.css` 色梯、不动图例结构。
- 改 `ui/` 后必须 `python _dev_sync_engine.py`。
- 每个 commit 一个主题，严禁 `git add -A`；动代码前 `.bak` 备份；测试只许加文件不许改旧断言迁就结果。

## Review Focus
- **输入：20 个自定义提醒全完成、0 游戏完成** → 期望 1 档（绝不全亮）→ Task 1 测试 `test_all_custom_capped`。
- **输入：8 游戏全完成 + 20 自定义全完成** → 期望 clamp 到 8（不超）→ Task 1 `test_games_plus_many_custom`。
- **输入：4 游戏完成 + 20 自定义全完成** → 期望 5 档 → Task 1 `test_partial_games_plus_custom`。
- **输入：自定义 20 个只完成 10 个** → 期望 +0.5 → Task 1 `test_custom_half_rate`。
- **输入：无自定义项（cdTotal=0）** → 期望 score=gameDone，零回归 → Task 1 `test_no_custom_regression`。

---

### Task 1: 抽纯函数 monthBrightLevel + 测试

**Files:**
- Modify: `ui/app.js`（月报总表分支 `:5470-5511` 附近新增纯函数）
- Create: `tests/rl_test_month_bright.py`

**Interfaces:**
- Consumes: `d.games`（每项 `game`、`game_name`）、`row.games[gid].{known,finished}`（现成数据契约）
- Produces: `monthBrightLevel(games, dayGames) -> {lv, levelCount, done, total}`，`games` 为 `d.games` 数组，`dayGames` 为 `row.games` 对象

- [ ] **Step 1: 写失败测试**

```python
# tests/rl_test_month_bright.py
from pathlib import Path
APP = (Path(__file__).resolve().parent.parent / "ui" / "app.js").read_text(encoding="utf-8")

def check(name, ok):
    print(("  PASS  " if ok else "  FAIL  ") + name)
    return ok

fails = 0
def t(name, ok):
    global fails
    if not check(name, ok): fails += 1

# 静态守卫：纯函数存在且口径常量正确
t('T-Fn 纯函数存在', 'function monthBrightLevel' in APP)
body = APP[APP.find('function monthBrightLevel'):APP.find('function monthBrightLevel')+600]
t('T-Fn 自定义封顶逻辑', 'cdDone / cdTotal' in body and 'Math.min(8' in body)
t('T-Fn 排除cd前缀', "indexOf('cd:')" in body)

# node 行为断言：把纯函数本体抽出来 eval
import subprocess, re, json
m = re.search(r'function monthBrightLevel\(games, dayGames\)\s*\{.*?\n  \}', APP, re.S)
assert m, 'monthBrightLevel 函数体未找到'
fn = m.group(0)
def run_case(games, dayGames):
    js = fn + '\nconsole.log(JSON.stringify(monthBrightLevel(' + json.dumps(games) + ',' + json.dumps(dayGames) + ')));'
    out = subprocess.check_output(['node','-e',js], text=True)
    return json.loads(out)

def mk(n, prefix='g'):
    return [{ 'game': f'{prefix}{i}' } for i in range(n)]
def day(games_ids, cd_ids, cd_done=None):
    d = {}
    for g in games_ids: d[g] = {'known':True,'finished':True}
    for i, c in enumerate(cd_ids):
        d[c] = {'known':True,'finished': (cd_done is None) or i < cd_done}
    return d

r = run_case(mk(8) + mk(20,'cd:'), day([f'g{i}' for i in range(8)], [f'cd:{i}' for i in range(20)]))
t('test_games_plus_many_custom', r['lv'] == 8 and r['levelCount'] == 8)
r = run_case(mk(4) + mk(20,'cd:'), day([f'g{i}' for i in range(4)], [f'cd:{i}' for i in range(20)]))
t('test_partial_games_plus_custom', r['lv'] == 5)
r = run_case(mk(20,'cd:'), day([], [f'cd:{i}' for i in range(20)]))
t('test_all_custom_capped', r['lv'] == 1)
r = run_case(mk(20,'cd:'), day([], [f'cd:{i}' for i in range(20)], cd_done=10))
t('test_custom_half_rate', r['lv'] == 1)  # 0.5 round→1
r = run_case(mk(5), day([f'g{i}' for i in range(3)]))
t('test_no_custom_regression', r['lv'] == 3 and r['levelCount'] == 5)

print(f'\n[结论] {9-fails}/9 通过')
raise SystemExit(1 if fails else 0)
```

- [ ] **Step 2: 跑测试确认失败**

Run: `$env:PYTHONIOENCODING='utf-8'; python tests/rl_test_month_bright.py`
Expected: FAIL（`monthBrightLevel 函数体未找到`，RED）

- [ ] **Step 3: 实现纯函数**

在 `ui/app.js` 月报总表分支前（`:5470` 之前）新增：

```js
  /* #11 月报变亮口径（用户 2026-11-27 纠正）：游戏为主体、自定义提醒完成率封顶 1 档，
     与自定义条目数无关。cd: 伪游戏由 login_ui._attach_manual 注入 payload.games。 */
  function monthBrightLevel(games, dayGames){
    let gameTotal = 0, gameDone = 0, cdTotal = 0, cdDone = 0;
    (games || []).forEach(function(g){
      const c = (dayGames || {})[g.game] || {};
      if (String(g.game).indexOf('cd:') === 0) {
        cdTotal += 1;
        if (c.known && c.finished) cdDone += 1;
      } else {
        gameTotal += 1;
        if (c.known && c.finished) gameDone += 1;
      }
    });
    const levelCount = Math.min(8, Math.max(1, gameTotal));
    const score = gameDone + (cdTotal > 0 ? cdDone / cdTotal : 0);
    const lv = Math.min(levelCount, Math.max(0, Math.round(score)));
    return { lv: lv, levelCount: levelCount, done: gameDone, total: gameTotal };
  }
```

- [ ] **Step 4: 跑测试确认通过**

Run: `$env:PYTHONIOENCODING='utf-8'; python tests/rl_test_month_bright.py`
Expected: `9/9 通过`（GREEN）

- [ ] **Step 5: 提交**

```bash
git add ui/app.js tests/rl_test_month_bright.py
git commit -m "feat(ui): 月报变亮抽纯函数——自定义完成率封顶1档"
```

---

### Task 2: renderMonthModal 调用纯函数 + 真机

**Files:**
- Modify: `ui/app.js`（`renderMonthModal` 总表分支 `:5475-5510`）

**Interfaces:**
- Consumes: Task 1 的 `monthBrightLevel(games, dayGames) -> {lv, levelCount, done, total}`
- Produces: 月报总表色块类名 `mc-l{lv}`、图例档数 `levelCount`

- [ ] **Step 1: 写失败测试（静态接线断言）**

追加到 `tests/rl_test_month_bright.py` 的 `run` 前：

```python
t('T-Wire renderMonthModal 调用纯函数',
  'monthBrightLevel(d.games, row.games || {})' in APP)
t('T-Wire tip 用纯函数的 done/total',
  "const b = monthBrightLevel(d.games, row.games || {});" in APP)
```

- [ ] **Step 2: 跑测试确认失败**

Run: `python tests/rl_test_month_bright.py`
Expected: FAIL（T-Wire 两条，RED）

- [ ] **Step 3: 改 renderMonthModal 总表分支**

把 `ui/app.js:5475-5501` 的 `total/levels/done/lv/tip` 计算替换为：

```js
    const sample = monthBrightLevel(d.games, d.days[0] ? (d.days[0].games || {}) : {});
    const total = sample.total;
    const levels = sample.levelCount;
    let html = '<div class="mc-grid">';
    ['一', '二', '三', '四', '五', '六', '日'].forEach(function(w){
      html += '<div class="mc-wd">' + w + '</div>';
    });
    for (let i = 0; i < lead; i++) html += '<div class="mc-day blank"></div>';
    d.days.forEach(function(row){
      if (row.future) {
        html += '<div class="mc-day future" title="还没到"></div>';
        return;
      }
      const b = monthBrightLevel(d.games, row.games || {});
      const tip = '完成 ' + b.done + '/' + b.total + '｜长按补录';
      html += '<div class="mc-day mc-open mc-l' + b.lv + (row.is_today ? ' today' : '') +
        '" data-mc-date="' + escHtml(row.date) +
        '" data-tip="' + escHtml(tip) + '"><span>' + Number(String(row.date).slice(-2)) + '</span></div>';
    });
```

注意：删掉原 `const lead = wdMap[...]` 保留（`lead` 在 `:5474` 定义，仍在用）；删掉旧 `total/levels/done/lv/tip` 的 5 处定义（`:5475,5477,5488-5495,5498`），换成本段。`html` 初始化与 `wd` 循环、`blank` 补齐、图例（`:5503-5510`）保持原位。

- [ ] **Step 4: 跑测试 + 语法检查**

Run: `python tests/rl_test_month_bright.py` 且 `node --check ui/app.js`
Expected: 全绿、node 无输出

- [ ] **Step 5: 提交**

```bash
git add ui/app.js tests/rl_test_month_bright.py
git commit -m "feat(ui): renderMonthModal 使用加权档位，tip显示真实游戏完成数"
```

---

### Task 3: 门禁、镜像与真机验收

**Files:**
- Modify: `engine/ui/`（由 `_dev_sync_engine.py` 生成，不手改）

- [ ] **Step 1: node 语法检查** — `node --check ui/app.js`，Expected 无输出
- [ ] **Step 2: 同步镜像** — `python _dev_sync_engine.py`，Expected engine/ui/app.js 同步
- [ ] **Step 3: 全量门禁** — `$env:PYTHONIOENCODING='utf-8'; python qa/run.py`，Expected 全绿（若 L2 因 8765 外部实例红，按既有 ruling 记录环境项、L1 需全绿）
- [ ] **Step 4: 真机验收（临时端口，用户已授权 AI 自主真机）**

用工作树引擎在 18765 起实例（8765 安装版占用、8766 手机配对占用），打开月报总表，列「操作/预期/实测」三列：
1. 找自定义提醒多的用户 → 不再「每天都全亮」；
2. 悬浮格 → tip 显示真实游戏完成数（如 `完成 6/8`），不含自定义；
3. 图例档数 = 游戏数（≤8），不随自定义数增长。
验完 `Stop-Process` 清场。
