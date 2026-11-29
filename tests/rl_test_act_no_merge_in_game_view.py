# -*- coding: utf-8 -*-
"""按游戏视图下不得出现跨游戏合并卡（2026-11-30 用户截图指出，corrected）。

用户原话：「**已经按游戏筛选了，就不要再放合并卡了**」。

**根因**：合并分桶 key 是 `'m:' + ceil(hours_left)`，**不含游戏维度**
（代码注释写明是 2026-11-09 的需求）。实测撞桶：
  · m:3  原神·压力方块 + 星铁·取象为文 + 绝区零×2 → 4 项跨 3 款游戏
  · m:27 绝区零·决战于黎明之前 + 原神·幻想真境剧诗 → 2 项跨 2 款游戏
于是「按游戏」分组里冒出「H 3 款游戏」「H 2 款游戏」这种卡。

**为什么必须分视图区别对待**：
  · 「按时间」视图——合并有意义：同一小时到期的并成一张，一眼看完这批要打什么；
  · 「按游戏」视图——按定义就是按游戏分，跨游戏合并**直接违背这个模式本身的目的**，
    而且合并卡没有游戏归属，塞进任何一组的组头下都是错的。

用法：python tests/rl_test_act_no_merge_in_game_view.py    （0 = 通过）
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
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
    # 1) 必须存在视图模式判断参与合并逻辑
    idx = APP_JS.find("const mergeBuckets")
    check("T1 找到合并分桶代码", idx >= 0)
    if idx < 0:
        return

    # 取合并逻辑前后一段
    seg = APP_JS[max(0, idx - 900): idx + 1400]

    # 2) 合并逻辑必须感知 actViewMode()
    check("T2 合并逻辑感知视图模式", "actViewMode()" in seg,
          "分桶处未判断当前是 time 还是 game 视图")

    # 3) 按游戏视图下不合并：出现 actViewMode() === 'game' 之类的判断
    has_game_guard = bool(re.search(r"actViewMode\(\)\s*===\s*'game'", seg))
    check("T3 有 game 视图的分支判断", has_game_guard, "未见 actViewMode()==='game'")

    # 4) 该判断必须用于「跳过合并」（而不是仅仅存在）
    #    合理写法：bucket 计算里加 !isGameView 条件，或 game 视图下 bucket 恒为 null
    guard_used = bool(re.search(
        r"(?:!isGameView|isGameView\s*\?|actViewMode\(\)\s*!==\s*'game')[^;]{0,200}"
        r"(?:bucket|null|mergeBuckets)",
        seg, re.S)) or bool(re.search(
        r"bucket\s*=[^;]{0,160}actViewMode\(\)\s*!==\s*'game'", seg, re.S))
    check("T4 判断真的用于禁用合并", guard_used,
          "actViewMode 判断存在但未参与 bucket 计算")

    # 5) 「按时间」视图的合并必须保留（不能一刀切删掉）
    check("T5 时间视图合并逻辑保留", "buildMergedItem" in APP_JS,
          "buildMergedItem 被删——时间视图仍需合并")


if __name__ == "__main__":
    run()
    print(f"\n[结论] {PASS}/{PASS + FAIL} 通过")
    sys.exit(1 if FAIL else 0)
