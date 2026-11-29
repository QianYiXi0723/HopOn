# -*- coding: utf-8 -*-
"""合并卡不得冒充单一游戏 / 单一类型（2026-11-29）。

用户真机截图实证：跨游戏合并卡（原神+绝区零+星铁三项）卡头显示
「H 原神」——H logo 已表示"跨游戏"，旁边却写着「原神」，自相矛盾。
根因：actIconHtml 对 cross_game 返回 H logo，但游戏名沿用首项的
it.game_name，两处没同步。

更大的同类隐患：合并卡用 Object.assign({}, first, {...}) 构造，
**所有未显式覆盖的字段都继承首项**。除了游戏名，还有：
  · kind       —— 「原神剧诗(挑战) + 绝区零活动」合并后标「挑战」是误导
  · elapsed_pct—— 多项周期各异，继承首项百分比是假数据（已在上一轮排除）

本轮纪律：**合并卡上任何"单一值"字段都必须显式排除或改写**，
不许默默继承首项。

用法：python tests/rl_test_act_merged_header.py    （0 = 通过）
"""
from __future__ import annotations

import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE))

import core.activities as A  # noqa: E402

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


def _mk(game, game_name, title, kind="act"):
    from datetime import datetime, timedelta
    now = datetime.now()
    return A.Activity(
        game_id=game, game_name=game_name, title=title, kind=kind,
        start=now - timedelta(days=1), end=now + timedelta(days=2),
    ).to_dict()


def run():
    # 后端：to_dict 仍需正常给出 kind / game_name（单卡路径不受影响）
    single = _mk("genshin", "原神", "单人活动", kind="challenge")
    check("T1 单卡 kind 正常", single["kind"] == "challenge", single["kind"])
    check("T2 单卡 game_name 正常", single["game_name"] == "原神", single["game_name"])

    # 前端：合并卡卡头逻辑必须存在且识别 cross_game
    APP_JS = (BASE / "ui" / "app.js").read_text(encoding="utf-8")

    check("T3 有合并卡卡头处理", "actGameHead" in APP_JS,
          "未找到 actGameHead（合并卡卡头未做特殊处理）")

    if "function actGameHead" in APP_JS:
        seg = APP_JS[APP_JS.index("function actGameHead"):]
        seg = seg[:seg.index("\n}") + 2]
        check("T4 卡头认 cross_game", "cross_game" in seg, seg[:200])
        check("T5 卡头给游戏数说法", "款游戏" in seg, seg[:200])

    # 前端：合并卡不得渲染 kind 标签（继承首项会误导）
    idx = APP_JS.find("function actKindBadge")
    check("T6 actKindBadge 存在", idx >= 0)
    if idx >= 0:
        seg2 = APP_JS[idx:idx + 700]
        check("T7 kind 标签排除合并卡", "merged" in seg2,
              "actKindBadge 未排除合并卡——继承首项 kind 会误导：" + seg2[:200])


if __name__ == "__main__":
    run()
    print(f"\n[结论] {PASS}/{PASS + FAIL} 通过")
    sys.exit(1 if FAIL else 0)
