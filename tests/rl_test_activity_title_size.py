# -*- coding: utf-8 -*-
"""活动卡活动名字号守卫（2026-11-27）：活动标题 .acard-title-txt 加大，
游戏名 .act-name 与 hero 卡规格不动。

用法：python tests/rl_test_activity_title_size.py    （0 = 通过）
"""
from __future__ import annotations
import re
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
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
    m = re.search(r'\.acard-title-txt\{[^}]*font-size:([\d.]+)em', CSS)
    size = float(m.group(1)) if m else 0
    check('test_title_enlarged', size >= 1.25)          # 原 1.05em，加大到 ≥1.25em
    check('test_hero_kept',
          re.search(r'\.acard\.hero \.acard-title-txt\{font-size:1\.5em', CSS) is not None)
    # 游戏名字号未被改动（无独立 font-size，继承 .acard 12px）
    check('test_game_name_untouched',
          '.acard-top .act-name{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' in CSS)


if __name__ == '__main__':
    run()
    print(f"\n[结论] {PASS}/{PASS + FAIL} 通过")
    raise SystemExit(1 if FAIL else 0)
