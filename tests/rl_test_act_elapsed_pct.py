# -*- coding: utf-8 -*-
"""活动周期进度（2026-11-29，对标狛荷屋 home-progress）。

活动卡现在只有「剩 9 小时 57 分」这一个时间维度——用户看不出这活动是
刚开始还是已经走到尾声。补一维「周期已走过多少」：贴卡底 2px 条。

**口径纪律**：百分比必须由后端算。前端 actCardHtml 有明写红线
「档位只认后端 hours_left，绝不前端估时间」，周期进度同理，
与 hours_left 同源同帧，避免前端时钟偏差导致两个数字互相矛盾。

start 缺失时（接口偶尔不给时间）返回 None，前端不画——绝不猜。

用法：python tests/rl_test_act_elapsed_pct.py    （0 = 通过）
"""
from __future__ import annotations

import sys
from datetime import datetime, timedelta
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


def _act(start, end):
    return A.Activity(
        game_id="genshin", game_name="原神", title="测试活动",
        start=start, end=end,
    )


def run():
    now = datetime.now()

    # 1) 正好过半 → 50% 附近
    d = _act(now - timedelta(days=5), now + timedelta(days=5)).to_dict()
    pct = d.get("elapsed_pct")
    check("T1 半程约 50%", pct is not None and 49.0 <= pct <= 51.0, f"elapsed_pct={pct}")
    check("T2 字段是数字", isinstance(pct, (int, float)), f"type={type(pct).__name__}")

    # 3) 刚开始 → 接近 0
    d2 = _act(now - timedelta(hours=1), now + timedelta(days=30)).to_dict()
    check("T3 刚开接近 0%",
          d2["elapsed_pct"] is not None and d2["elapsed_pct"] < 1.0,
          f"elapsed_pct={d2['elapsed_pct']}")

    # 4) 快结束 → 接近 100
    d3 = _act(now - timedelta(days=30), now + timedelta(hours=1)).to_dict()
    check("T4 将结束接近 100%",
          d3["elapsed_pct"] is not None and d3["elapsed_pct"] > 99.0,
          f"elapsed_pct={d3['elapsed_pct']}")

    # 5) 已过期 → 钳到 100，不越界
    d4 = _act(now - timedelta(days=10), now - timedelta(days=1)).to_dict()
    check("T5 已过期钳 100%", d4["elapsed_pct"] <= 100.0, f"elapsed_pct={d4['elapsed_pct']}")

    # 6) start 缺失 → None，绝不猜（前端据此不画）
    d5 = _act(None, now + timedelta(days=3)).to_dict()
    check("T6 start 缺失返回 None", d5.get("elapsed_pct") is None, f"elapsed_pct={d5.get('elapsed_pct')}")

    # 7) end 缺失 → None
    d6 = _act(now - timedelta(days=1), None).to_dict()
    check("T7 end 缺失返回 None", d6.get("elapsed_pct") is None, f"elapsed_pct={d6.get('elapsed_pct')}")

    # 8) start == end（零跨度）→ 不除零
    try:
        d7 = _act(now, now).to_dict()
        check("T8 零跨度不崩", True, f"elapsed_pct={d7.get('elapsed_pct')}")
    except ZeroDivisionError:
        check("T8 零跨度不崩", False, "ZeroDivisionError")

    # 9) hours_left 老字段仍在（不破坏既有前端）
    check("T9 hours_left 保留", "hours_left" in d and isinstance(d["hours_left"], (int, float)))


if __name__ == "__main__":
    run()
    print(f"\n[结论] {PASS}/{PASS + FAIL} 通过")
    sys.exit(1 if FAIL else 0)
