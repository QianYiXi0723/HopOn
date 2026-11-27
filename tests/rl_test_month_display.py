# -*- coding: utf-8 -*-
"""月报展示守卫（2026-11-27 #11）：去颜色、格子写游戏完成数（显示即实际）。

用法：python tests/rl_test_month_display.py    （0 = 通过）
"""
from __future__ import annotations
import re, json, subprocess
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
APP = (BASE / 'ui' / 'app.js').read_text(encoding='utf-8')
CSS = (BASE / 'ui' / 'style.css').read_text(encoding='utf-8')

PASS = 0
FAIL = 0


def check(name, ok):
    global PASS, FAIL
    if ok:
        PASS += 1
        print(f"  PASS  {name}")
    else:
        FAIL += 1
        print(f"  FAIL  {name}")


def run():
    # ---- Task 1 ----
    check('test_no_color_css', not re.search(r'\.mc-l\d\s*\{', CSS))
    check('test_no_color_js', "'mc-l'" not in APP and '"mc-l"' not in APP)
    modal = APP[APP.find('function renderMonthModal'):APP.find('function renderMonthModal') + 5000]
    check('test_digit_elements', '<em>' in modal)
    start = APP.find('function monthDone(')
    end = APP.find('function renderMonthModal', start)
    fn = APP[start:end].strip() if start >= 0 and end > start else ''
    check('test_month_done_exists', 'function monthDone(' in fn)
    if fn:
        def execute(games, dayGames):
            js = fn + '\nconsole.log(JSON.stringify(monthDone(' + json.dumps(games) + ',' + json.dumps(dayGames) + ')));'
            return json.loads(subprocess.check_output(['node', '-e', js], text=True))
        games = [{'game': f'g{i}'} for i in range(8)] + [{'game': f'cd:{i}'} for i in range(20)]
        day = {f'g{i}': {'known': True, 'finished': True} for i in range(3)}
        day.update({f'cd:{i}': {'known': True, 'finished': True} for i in range(20)})
        check('test_exclude_cd', execute(games, day) == {'done': 3, 'total': 8})

    # ---- Task 2 ----
    check('test_tip_matches',
          'const b = monthDone(d.games, row.games || {});' in APP and
          "const done = b.done, total = b.total;" in APP and
          "'完成 ' + done + '/' + total" in APP)

    # ---- Task 3: 完成数固定绿（日期保持中性灰），两行行高留白 ----
    check('test_count_green',
          re.search(r'\.mc-day em\{[^}]*color:var\(--ok\)', CSS) is not None)
    check('test_date_neutral',
          re.search(r'\.mc-day span\{line-height:12px\}', CSS) is not None)
    check('test_count_line_height',
          re.search(r'\.mc-day em\{[^}]*line-height:11px', CSS) is not None)


if __name__ == '__main__':
    run()
    print(f"\n[结论] {PASS}/{PASS + FAIL} 通过")
    raise SystemExit(1 if FAIL else 0)
