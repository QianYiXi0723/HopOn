# -*- coding: utf-8 -*-
"""活动合并卡悬停守卫（2026-11-27）：点「等 N 项」已展开成员抽屉，
悬停不再重复显示同止成员（用户裁决删悬停详情）。

用法：python tests/rl_test_merged_tip.py    （0 = 通过）
"""
from __future__ import annotations
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
APP = (BASE / 'ui' / 'app.js').read_text(encoding='utf-8')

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
    # 合并卡根节点不再挂 data-tip="同止成员：..."
    check('test_no_member_hover_tip', '同止成员：' not in APP)
    # 成员抽屉仍在（点击「等 N 项」展开的功能保留）
    check('test_member_drawer_kept',
          'toggleMergedMembers' in APP and 'act-merged' in APP and '等 \' + it.merged.length + \' 项' in APP)


if __name__ == '__main__':
    run()
    print(f"\n[结论] {PASS}/{PASS + FAIL} 通过")
    raise SystemExit(1 if FAIL else 0)
