# 月报展示（#11）Implementation Plan — 去颜色、格子写数字

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 月报总表去掉 8 档颜色深浅，格子写日期 + 游戏完成数 `X/Y`（显示即实际，自定义不进数字）。

**Architecture:** 纯 `ui/app.js`（`renderMonthModal` 总表分支）+ `ui/style.css`（删色阶、`.mc-day` 容两行）；抽纯函数 `monthDone(games, dayGames)` 供 GUI 与测试共用；后端数据链不动。

**Tech Stack:** 零框架原生 JS/CSS、静态守卫 + node 行为断言 `tests/rl_test_month_display.py`、`qa/run.py`。

**Spec:** `docs/superpowers/specs/2026-11-27-monthly-bright-weight-design.md`（含三次决策脉络与对标，最终方案 A）

## Global Constraints
- 格子数字 `X/Y`：X=当天完成且已知的真游戏数、Y=当天启用的真游戏数，**排除 `cd:`**。
- 所有格子统一底色 `var(--subtle)`，**删 `.mc-l0..mc-l8` 8 条色阶**；`today` 的 `box-shadow inset` 边框保留。
- 完成数灰字（`var(--text-secondary)`），不因完成情况变色（避免重新引入颜色口径）。
- tip `完成 X/Y｜长按补录` 与格子数字同源；图例删色块，改 hint 文案。
- 自定义提醒不进数字（明细弹窗可看）；`#monthday-modal` 数据源已含 `cd:`，确认后不动。
- 改 `ui/` 后必须 `python _dev_sync_engine.py`；一个 commit 一主题；`.bak` 备份；测试只加文件不改旧断言。

## Review Focus
- **输入：20 个自定义全完成、0 游戏完成** → 期望格子 `0/Y`、无颜色 → Task 1 `test_exclude_cd`。
- **输入：完成数 X/Y 与 tip** → 期望完全一致（同源）→ Task 2 `test_tip_matches`。
- **输入：老样式残留 mc-l 类名** → 期望 CSS/JS 均无 `mc-l` → Task 1 `test_no_color`。
- **输入：明细弹窗看自定义** → 期望 `cd:` 行仍在（数据源已含）→ Task 3 真机。
- **输入：today/future/blank 格** → 期望边框/透明度保持、仅换内容 → Task 3 真机。

---

### Task 1: 纯函数 + 去色 CSS + 测试

**Files:**
- Modify: `ui/style.css`（`:1544-1562` 色阶删除、`.mc-day` 两行化）
- Create: `tests/rl_test_month_display.py`

**Interfaces:**
- Consumes: `d.games`（`game` 字段）、`row.games[gid].{known,finished}`（现成契约）
- Produces: `monthDone(games, dayGames) -> {done, total}`

- [ ] **Step 1: 写失败测试**

```python
from pathlib import Path
import re, json, subprocess
BASE = Path(__file__).resolve().parent.parent
APP = (BASE/'ui'/'app.js').read_text(encoding='utf-8')
CSS = (BASE/'ui'/'style.css').read_text(encoding='utf-8')
fails=0
def t(name, ok):
    global fails
    print(("  PASS  " if ok else "  FAIL  ")+name)
    if not ok: fails+=1

t('test_no_color_css', not re.search(r'\.mc-l\d\s*\{', CSS))
t('test_no_color_js', "'mc-l'" not in APP and '"mc-l"' not in APP)
t('test_digit_elements', '<em>' in APP[APP.find('function renderMonthModal'):APP.find('function renderMonthModal')+4000])

m = re.search(r'function monthDone\(games, dayGames\)\s*\{.*?\n  \}', APP, re.S)
t('test_month_done_exists', m is not None)
if m:
    fn=m.group(0)
    def run(games, dayGames):
        js = fn+'\nconsole.log(JSON.stringify(monthDone('+json.dumps(games)+','+json.dumps(dayGames)+')));'
        return json.loads(subprocess.check_output(['node','-e',js],text=True))
    games=[{'game':f'g{i}'} for i in range(8)]+[{'game':f'cd:{i}'} for i in range(20)]
    day={f'g{i}':{'known':True,'finished':True} for i in range(3)}
    day.update({f'cd:{i}':{'known':True,'finished':True} for i in range(20)})
    r=run(games,day)
    t('test_exclude_cd', r=={'done':3,'total':8})

print(f'\n[结论] {5-fails}/5 通过')
raise SystemExit(1 if fails else 0)
```

- [ ] **Step 2: 跑测试确认失败** — `python tests/rl_test_month_display.py`，Expected FAIL（RED）

- [ ] **Step 3: 实现**

1. `ui/app.js` 在 `renderMonthModal` 前加纯函数：
```js
  /* #11 月报格子数字：只数真游戏（排除 cd: 伪游戏），显示即实际 */
  function monthDone(games, dayGames){
    let done = 0, total = 0;
    (games || []).forEach(function(g){
      if (String(g.game).indexOf('cd:') === 0) return;
      total += 1;
      const c = (dayGames || {})[g.game] || {};
      if (c.known && c.finished) done += 1;
    });
    return { done: done, total: total };
  }
```
2. `ui/style.css`：删 `:1552-1561` 的 `.mc-l0..mc-l8` 九条；改 `.mc-day` 为 `flex-direction:column;gap:1px` 容纳两行，新增 `.mc-day em{font-style:normal;font-size:10px;color:var(--text-secondary)}`；`.mc-day.today` 的 inset 边框保留。

- [ ] **Step 4: 跑测试确认通过** — `python tests/rl_test_month_display.py` 且 `node --check ui/app.js`，Expected 全绿

- [ ] **Step 5: 提交** — `git add ui/app.js ui/style.css tests/rl_test_month_display.py` + commit

---

### Task 2: renderMonthModal 写数字 + tip 同源

**Files:**
- Modify: `ui/app.js`（`renderMonthModal` 总表分支 `:5470-5511`）

**Interfaces:**
- Consumes: Task 1 的 `monthDone(games, dayGames) -> {done, total}`
- Produces: 格子内 `<em>X/Y</em>` 与 `data-tip="完成 X/Y｜长按补录"`

- [ ] **Step 1: 写失败测试（追加）**

```python
t('test_tip_matches', "const b = monthDone(d.games, row.games || {});" in APP and "'完成 ' + b.done + '/' + b.total" in APP)
```

- [ ] **Step 2: 跑测试确认失败** — Expected FAIL（RED）

- [ ] **Step 3: 改总表分支**

把 `:5475-5501` 的 `total/levels/done/lv/mc-l/tip` 计算替换为（保留 `lead` 与周标题循环）：

```js
    d.days.forEach(function(row){
      if (row.future) {
        html += '<div class="mc-day future" title="还没到"></div>';
        return;
      }
      const b = monthDone(d.games, row.games || {});
      const tip = '完成 ' + b.done + '/' + b.total + '｜长按补录';
      html += '<div class="mc-day mc-open' + (row.is_today ? ' today' : '') +
        '" data-mc-date="' + escHtml(row.date) +
        '" data-tip="' + escHtml(tip) + '"><span>' + Number(String(row.date).slice(-2)) +
        '</span><em>' + b.done + '/' + b.total + '</em></div>';
    });
```

图例（`:5505-5510`）把 `legendCells` 色块循环删掉，改为：
```js
    body = '<div class="month-scroll">' + html + '</div>' +
      '<div class="hint">日期下方数字 = 当天完成的游戏数 / 游戏总数</div>';
```

- [ ] **Step 4: 跑测试 + 语法检查** — 全绿 + `node --check ui/app.js`
- [ ] **Step 5: 提交** — commit

---

### Task 3: 门禁、镜像与真机验收

- [ ] **Step 1: node 检查** — `node --check ui/app.js`
- [ ] **Step 2: 同步镜像** — `python _dev_sync_engine.py`
- [ ] **Step 3: 全量门禁** — `python qa/run.py`（L1 全绿；L2 环境项按既有 ruling）
- [ ] **Step 4: 真机验收（临时端口 18765，AI 自主）** — 列「操作/预期/实测」：
  1. 月报总表格子显示日期 + `X/Y` 数字、无颜色深浅；
  2. 悬浮 tip 数字与格子一致；
  3. 自定义提醒多的用户格子数字不受影响（只算游戏）；
  4. 长按格子 → 明细弹窗仍能看到自定义提醒的完成状态（`cd:` 行）；
  5. today 格边框、future 格半透明保持。
  验完 `Stop-Process` 清场。

**Self-review**：spec 5 条 Review Focus 均有测试/真机对应；`monthDone` 接口 Task1→Task2 一致；删色阶 CSS 与 JS `mc-l` 同步；无占位符。
