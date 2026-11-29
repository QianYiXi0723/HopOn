# -*- coding: utf-8 -*-
"""活动卡类型标签（2026-11-29，对标狛荷屋 home-cat-pill）。

后端 Activity.kind 真实只有两档：act（限时活动，22 条）/ challenge
（固定挑战：深渊·剧诗·混沌回忆，7 条）。后者**周期性重置**，
和「限时活动」是两种东西——玩家对它的心态完全不同（打不过就是打不过，
不是没做完），值得在卡面标出来。

**只给 challenge 打标签**：act 是默认态，22 张卡全挂「活动」胶囊是纯噪音。
标签要承载真信息，不装饰。

用法：python tests/rl_test_act_kind_badge.py    （0 = 通过）
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
APP_JS = (BASE / "ui" / "app.js").read_text(encoding="utf-8")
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
    # 1) 存在类型标签渲染函数或内联逻辑
    has_fn = "actKindBadge" in APP_JS
    check("T1 有类型标签渲染逻辑", has_fn, "未找到 actKindBadge")

    if has_fn:
        # 2) 只认 challenge，不认 act
        seg = APP_JS[APP_JS.index("function actKindBadge"):]
        seg = seg[:seg.index("\n}") + 2] if "\n}" in seg else seg[:600]
        check("T2 challenge 出标签", "challenge" in seg, seg[:160])
        check("T3 标签文案是挑战", "挑战" in seg, seg[:160])

    # 4) 卡头确实插入了标签
    check("T4 卡头插入标签", "actKindBadge(it)" in APP_JS)

    # 5) CSS 有对应样式类
    check("T5 有 act-kind 样式", re.search(r"\.act-kind[^-]", CSS) is not None)

    # 6) 标签不许用 border 做 Hover（项目纪律）
    m = re.search(r"\.act-kind\{[^}]*\}", CSS)
    if m:
        check("T6 标签样式存在且无裸 border", "border:" not in m.group(0) or "border-radius" in m.group(0),
              m.group(0)[:120])


if __name__ == "__main__":
    run()
    print(f"\n[结论] {PASS}/{PASS + FAIL} 通过")
    sys.exit(1 if FAIL else 0)
