# -*- coding: utf-8 -*-
"""同步卡片顺序弹窗三按钮等宽守卫（2026-11-26）。

根因：.row3 默认两列（1fr auto），3 个按钮塞进去 → 2+1 换行且大小不一。
修法：弹窗加专属 class + .row3 三列平分。

用法：python tests/rl_test_sync_buttons.py    （0 = 通过）
"""
from __future__ import annotations

import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
CSS = (BASE / "ui" / "style.css").read_text(encoding="utf-8")
HTML = (BASE / "ui" / "index.html").read_text(encoding="utf-8")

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
    check('T-BtnSync 同步弹窗 modal 带专属 class',
          'class="modal modal--sync-order"' in HTML)
    check('T-BtnSync 三按钮等宽平分',
          '.modal--sync-order .row3{grid-template-columns:repeat(3,1fr)}' in CSS)


if __name__ == "__main__":
    run()
    print(f"\n[结论] {PASS}/{PASS + FAIL} 通过")
    sys.exit(1 if FAIL else 0)
