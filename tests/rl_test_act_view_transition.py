# -*- coding: utf-8 -*-
"""活动视图切换过渡（2026-11-29，用户要求）。

现状：点「按时间 / 按游戏」瞬间整体换掉 DOM，卡片跳变，视觉生硬。
诉求：切过去时卡片淡入浮现，别硬跳。

**采纳轻量方案**（对照狛荷屋 tab-glider 的评估结论）：对方用全局
MutationObserver 拦截 + 底板滑动 + 逐卡错峰（~90 行），对 HopOn 这个
零框架 app.js 是额外复杂度，且收益主要来自"没有跳变"而非"底板滑动"。
这里只给 .act-grid 加 160ms 淡入，几行 CSS 拿到八成效果。

**必须遵守的两条既有纪律**：
① `prefers-reduced-motion: reduce` 下必须关掉（无障碍，全项目已有多处先例）；
② 动效只做程度不抢戏——工具存在感越低越好。

用法：python tests/rl_test_act_view_transition.py    （0 = 通过）
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
CSS = (BASE / "ui" / "style.css").read_text(encoding="utf-8")
APP_JS = (BASE / "ui" / "app.js").read_text(encoding="utf-8")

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
    # 1) 有淡入动画定义
    has_kf = "act-view-in" in CSS
    check("T1 定义淡入 keyframes", has_kf, "未找到 act-view-in")

    # 2) 有对应的触发类
    has_cls = re.search(r"\.act-view-enter", CSS) is not None
    check("T2 有触发类样式", has_cls, "未找到 .act-view-enter")

    # 3) prefers-reduced-motion 下必须关掉
    if has_cls:
        m = re.search(
            r"@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{(?:[^{}]|\{[^{}]*\})*act-view-enter",
            CSS, re.S)
        check("T3 减少动效时关闭", m is not None,
              "缺少 prefers-reduced-motion 保护")

    # 4) JS 在视图切换后触发该类
    check("T4 切换后触发动画", "act-view-enter" in APP_JS,
          "app.js 未引用 act-view-enter")

    # 5) 动画时长克制（150~500ms），别拖沓
    # 注意：必须精确抓 `animation: <name> <duration>` 这一条简写，
    # 不能贪心匹配整块——`animation-delay: 0ms` 也含 "ms"，会误抓到 0。
    # 2026-11-30：用户反馈「没感觉」，从 160ms 加强到 220ms（原值太弱人眼无感）。
    m2 = re.search(r"animation:\s*act-view-in\s+(\d+)ms", CSS)
    check("T5 时长克制", m2 is not None and 150 <= int(m2.group(1)) <= 500,
          f"{m2.group(1)}ms" if m2 else "未找到 animation 简写")

    # 7) 摘类延时必须 > 动画总时长（时长 + 最大错峰），否则尾部被截断
    if m2:
        dur = int(m2.group(1))
        delays = [int(d) for d in re.findall(r"act-view-enter[^}]*?animation-delay:\s*(\d+)ms", CSS)]
        max_delay = max(delays) if delays else 0
        need = dur + max_delay
        m_js = re.search(r"act-view-enter'\)\s*;\s*setTimeout\([^,]+,\s*(\d+)\s*\)", APP_JS)
        if not m_js:
            m_js = re.search(r"setTimeout\(function\(\)\s*\{\s*grid\.classList\.remove\('act-view-enter'\)[^}]*\},\s*(\d+)", APP_JS)
        clear_ms = int(m_js.group(1)) if m_js else 0
        check("T7 摘类延时不截断动画", clear_ms > need,
              f"延时 {clear_ms}ms 应 > 动画总时长 {need}ms（{dur}+{max_delay}）")

    # 6) 动画只改透明度/位移，不改布局属性（避免重排卡顿）
    if has_kf:
        kf = CSS[CSS.index("@keyframes act-view-in"):]
        kf = kf[:kf.index("}\n") + 40] if "}\n" in kf else kf[:600]
        bad = [p for p in ("width", "height", "margin", "padding") if re.search(rf"\b{p}\s*:", kf)]
        check("T6 不触发布局重排", not bad, f"含布局属性 {bad}")


if __name__ == "__main__":
    run()
    print(f"\n[结论] {PASS}/{PASS + FAIL} 通过")
    sys.exit(1 if FAIL else 0)
