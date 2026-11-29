# -*- coding: utf-8 -*-
"""按游戏视图不应有英雄卡（2026-11-30 用户裁决，corrected）。

用户原话：「同样是即将结束，原神的就是英雄卡绝区零的不是？统一一下，
**按游戏筛选的时候没有英雄卡**」。

**问题现场**：三个活动剩余时间完全相同（都是「剩 1 小时 3 分」）——
绝区零·怪奇诡屋惊魂记、绝区零·修复吧漂流画集、原神·压力方块粉碎计划。
但 `heroIt` 是**全局只挑一张**（`nearPool.find(actHasContent) || nearPool[0]`），
谁被挑中纯看数组顺序。结果原神拿了英雄卡、绝区零两张都是普通卡。
用户看到的是"同样紧急，凭什么是它"。

**为什么该整条去掉而不是"每组各挑一张"**：
①按游戏视图的主旨是**同游戏内横向比较**，跨游戏比紧迫度本来就不该在这个模式下发生；
②每组一张 2×2 会让每个分组都被一张大卡撑开，页面又长又散，违背「按游戏分区是为了分组清晰」；
③用户明确要求"没有英雄卡"，不该自作主张折衷成"每组一张"。

**按时间视图保留英雄卡**（那里本就是全局按紧迫度排，最紧急一张放大有意义）。

用法：python tests/rl_test_act_no_hero_in_game_view.py    （0 = 通过）
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
APP_JS = (BASE / "ui" / "app.js").read_text(encoding="utf-8")
LINES = APP_JS.split("\n")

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


def find_brace_block(start_idx: int) -> str:
    """从 `if (...)` 的 { 开始，配平取出整个块。"""
    i = APP_JS.find("{", start_idx)
    if i < 0:
        return ""
    depth = 0
    for j in range(i, len(APP_JS)):
        if APP_JS[j] == "{":
            depth += 1
        elif APP_JS[j] == "}":
            depth -= 1
            if depth == 0:
                return APP_JS[i: j + 1]
    return ""


def run():
    # 只看代码行，排除注释干扰
    code_lines = [l for l in LINES
                  if not l.strip().startswith(("//", "*", "/*"))]

    game_calls = [l for l in code_lines if "actCardHtml(" in l and "x === heroIt" in l]
    check("T1 按游戏视图不再按项判英雄", not game_calls,
          f"仍有: {game_calls}")

    # 按游戏分支：定位 if (actViewMode() === 'game') 的块
    gi = APP_JS.find("if (actViewMode() === 'game')")
    check("T2 找到按游戏分支", gi >= 0)
    if gi >= 0:
        block = find_brace_block(gi)
        check("T3 该分支内不出现 heroIt 传 true",
              "x === heroIt" not in block and "actCardHtml(heroIt, true" not in block,
              "块内仍有英雄卡渲染")
        check("T4 该分支内卡片一律 false",
              "actCardHtml(x, false)" in block,
              "未找到 actCardHtml(x, false)")

    # 按时间分支保留英雄
    ti = APP_JS.find("模式 B")
    check("T5 按时间分支存在", ti >= 0)
    if ti >= 0:
        # 模式 B 之后 1200 字符内应有 actCardHtml(heroIt, true
        tail = APP_JS[ti: ti + 1500].replace("\n", "").replace(" ", "")
        check("T6 按时间视图保留英雄卡", "actCardHtml(heroIt,true" in tail,
              "按时间分支丢失英雄卡——不该一刀切")


if __name__ == "__main__":
    run()
    print(f"\n[结论] {PASS}/{PASS + FAIL} 通过")
    sys.exit(1 if FAIL else 0)
