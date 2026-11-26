# -*- coding: utf-8 -*-
"""批 E 活动卡简化 + 同步弹窗按钮统一守卫（2026-11-26）。

覆盖（优化清单 #12 活动卡简化）：
  T-TierSoon  未进入结束提醒窗口的活动卡隐藏三段档位图标（ending_soon 门禁）
  T-Cd/T-Time 始末时间默认折叠，倒计时常驻可点
  T-Ended     无 countdown 时仍原样显示，不空壳
  T-Delegate  点击倒计时只精确匹配 .act-cd-toggle

（同步弹窗按钮统一的守卫在 rl_test_sync_buttons.py）

用法：python tests/rl_test_batchE_ui.py    （0 = 通过）
"""
from __future__ import annotations

import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
APP = (BASE / "ui" / "app.js").read_text(encoding="utf-8")
CSS = (BASE / "ui" / "style.css").read_text(encoding="utf-8")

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


def run():
    # ---- Task 1: 三段图标按 ending_soon 隐藏 ----
    body = APP[APP.find("function actCardHtml"):APP.find("function actProgHtml")]
    check('T-TierSoon actCardHtml 内 ending_soon 三段门禁',
          "if (!it.ending_soon) return '';" in body)

    # ---- Task 2: 始末时间折叠、倒计时常驻可点 ----
    check('T-Cd 倒计时带可点钩子', 'act-cd-toggle' in APP)
    check('T-Time 始末时间折叠区', 'act-time t-detailed' in APP)
    check('T-Ended 无 countdown 时原样显示文案',
          "escHtml(it.countdown || '')" in APP)

    # ---- Task 3: 点击展开 + CSS ----
    check('T-Delegate 委托精确匹配 act-cd-toggle',
          "closest('.act-cd-toggle')" in APP)
    check('T-Css 折叠态与展开态',
          '.acard.time-open .act-time.t-detailed' in CSS and
          '.act-time.t-detailed{max-height:0' in CSS)
    # 最终 review Important：按钮重置不得冲掉 .act-cd 药丸设计（font/padding/background/color）
    toggle_reset = CSS[CSS.find('.act-cd-toggle{'):CSS.find('.act-cd-toggle{')+200]
    toggle_reset = toggle_reset[:toggle_reset.find('}')] if '}' in toggle_reset else toggle_reset
    check('T-Css 按钮重置不覆盖药丸设计',
          'background' not in toggle_reset and 'padding' not in toggle_reset and
          'font:' not in toggle_reset and 'color' not in toggle_reset and
          'appearance:none' in toggle_reset)


if __name__ == "__main__":
    run()
    print(f"\n[结论] {PASS}/{PASS + FAIL} 通过")
    sys.exit(1 if FAIL else 0)
