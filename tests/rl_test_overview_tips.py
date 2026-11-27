# -*- coding: utf-8 -*-
"""概览卡悬停弹窗清理 + 右下角打卡提示收进概览 tips（2026-11-27）。

覆盖：
  T-GameCard  游戏卡模板 gameCardHtml 无 data-tip（悬停弹窗删除）
  T-DailyCard 自定义提醒卡模板 dailyCardHtml 无 data-tip
  T-Tips      概览标题问号的 data-tip 含"右下角托盘打卡"提示

用法：python tests/rl_test_overview_tips.py   （0 = 通过）
"""
from __future__ import annotations

import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
APP = (BASE / "ui" / "app.js").read_text(encoding="utf-8")
HTML = (BASE / "ui" / "index.html").read_text(encoding="utf-8")

PASS = 0
FAIL = 0


def check(name, ok, detail=""):
    global PASS, FAIL
    if ok:
        PASS += 1
        print(f"  PASS  {name}")
    else:
        FAIL += 1
        print(f"  FAIL  {name}" + (f"  {detail}" if detail else ""))


def between(start_marker, end_marker):
    s = APP.find(start_marker)
    if s < 0:
        return ""
    e = APP.find(end_marker, s + len(start_marker))
    return APP[s:e] if e > s else APP[s:]


def run():
    # 游戏卡模板（到下一个 function）
    game = between("function gameCardHtml", "function ")
    check('T-GameCard 游戏卡模板无 data-tip',
          game and "data-tip" not in game, "gameCardHtml 区间仍有 data-tip")

    # 自定义提醒卡模板（到下一个 function）
    daily = between("function dailyCardHtml", "function ")
    check('T-DailyCard 自定义提醒卡模板无 data-tip',
          daily and "data-tip" not in daily, "dailyCardHtml 区间仍有 data-tip")

    # 概览问号提示（index.html:122 附近）
    check('T-Tips 概览问号提示含右下角托盘打卡',
          "右下角" in HTML and "托盘" in HTML,
          "index.html 概览 tips 未含右下角托盘打卡提示")


if __name__ == "__main__":
    run()
    print(f"\n{PASS} PASS / {FAIL} FAIL")
    sys.exit(0 if FAIL == 0 else 1)
