# -*- coding: utf-8 -*-
"""统一查询冷却 + 巡查间隔约束 + 回满复核移除（2026-11-28 用户拍板）。

用户决策：
- 方向1：删掉「体力回满复核」到点全量刷新（绕过 /api/live 90s 护栏、撞巡查
  形成高频查询，有风控隐患）；溢出提醒只在巡查/实时查询顺带看到 ≥ 阈值时触发。
- 统一冷却 300 秒（5 分钟）：所有真实查询入口都吃，唯独「定时巡查到点那一轮」
  豁免；绑定后验证探针豁免（手动一次性要即时反馈）。
- 巡查间隔约束：相邻时间点 < 1 小时拒绝保存并提示风控，不写在界面上。

沙箱纪律：HOPON_USER_DIR 指向临时目录，零网络。daemon/main 的移除用源码文本
断言（不启动守护进程）；冷却账本与间隔约束用真实模块函数 + 临时目录。
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import time
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE))

_SANDBOX = tempfile.mkdtemp(prefix="rl_qcool_")
os.environ["HOPON_USER_DIR"] = _SANDBOX

PASS = 0
FAIL = 0


def check(name: str, cond: bool, detail: str = "") -> None:
    global PASS, FAIL
    if cond:
        PASS += 1
        print("PASS " + name)
    else:
        FAIL += 1
        print("FAIL " + name + ("  | " + str(detail) if detail else ""))


def run() -> int:
    # ---------- 1. 统一冷却账本 ----------
    import core.query_cooldown as qc

    check("C0 冷却常量=300 秒", qc.COOLDOWN_SECONDS == 300, qc.COOLDOWN_SECONDS)

    qc.reset()

    # 首次：全部放行
    allowed = qc.allowed(["genshin", "starrail"])
    check("C1 首次全部放行", allowed == ["genshin", "starrail"], allowed)
    qc.mark(allowed)

    # 紧接第二次：全部被拦
    check("C2 冷却内全部拦截", qc.allowed(["genshin", "starrail"]) == [],
          qc.allowed(["genshin", "starrail"]))

    # 不同 gid 互不影响：干净账本里只 mark genshin，starrail 应放行
    qc.reset()
    qc.mark(["genshin"])
    check("C2b 未查过的 gid 不受影响",
          qc.allowed(["starrail"]) == ["starrail"], qc.allowed(["starrail"]))
    # 重新 mark 两款，验证 300 秒边界
    qc.reset()
    qc.mark(["genshin", "starrail"])

    # 拨回 301 秒：放行（真值在磁盘）
    ledger = json.loads(qc._path().read_text(encoding="utf-8"))
    for g in ledger:
        ledger[g] = time.time() - 301
    qc._path().write_text(json.dumps(ledger), encoding="utf-8")
    check("C3 超过 300 秒放行",
          qc.allowed(["genshin", "starrail"]) == ["genshin", "starrail"],
          qc.allowed(["genshin", "starrail"]))

    # C5b collect_statuses：巡查（respect_cooldown=False）不被拦，但查完仍记账
    import main as main_mod
    from core.config import AccountConfig, AppConfig
    from core.models import GameStatus
    qc.reset()
    saved_query = main_mod._query_account
    try:
        main_mod._query_account = lambda acc, provider: GameStatus(
            game_id=acc.game, game_name=acc.game, nickname="n")
        cfg = AppConfig(accounts=[AccountConfig(game="genshin", credential={})])
        cfg.query.provider = "miyoushe"
        main_mod.collect_statuses(cfg)  # respect_cooldown=False 默认（巡查豁免过滤）
        check("C5b 巡查查完也记账（挡紧随的手动刷新）",
              qc.allowed(["genshin"]) == [], qc.allowed(["genshin"]))
    finally:
        main_mod._query_account = saved_query

    # 跨进程：账本落盘，重新加载后仍生效（无内存镜像，每次纯读盘）
    qc.reset()
    qc.mark(["genshin"])
    check("C6 账本落盘可被新进程读回", qc.allowed(["genshin"]) == [],
          qc.allowed(["genshin"]))

    # ---------- 2. 巡查间隔约束 ----------
    import login_ui

    ok_times = ["02:00", "13:00", "18:00", "22:00", "23:59"]
    try:
        result = login_ui._normalize_times(ok_times)
        check("S1 间隔≥1h 正常通过", result == ok_times, result)
    except ValueError as exc:
        check("S1 间隔≥1h 正常通过", False, str(exc))

    try:
        login_ui._normalize_times(["02:00", "02:30"])
        check("S2 间隔<1h 被拒绝", False, "未抛异常")
    except ValueError as exc:
        check("S2 间隔<1h 被拒绝", "1 小时" in str(exc) and "风控" in str(exc),
              str(exc))

    try:
        login_ui._normalize_times(["02:00", "13:00", "13:30"])
        check("S3 部分间隔<1h 也被拒绝", False, "未抛异常")
    except ValueError as exc:
        check("S3 部分间隔<1h 也被拒绝", "风控" in str(exc), str(exc))

    # ---------- 3. 回满复核移除（源码文本断言） ----------
    daemon_src = (BASE / "daemon.py").read_text(encoding="utf-8")
    main_src = (BASE / "main.py").read_text(encoding="utf-8")
    check("R1 daemon._loop 不再调用回满复核",
          "_check_resin_watch()  # ⭐" not in daemon_src
          and "_check_resin_watch()" not in daemon_src.split("def _loop(")[1].split("def ")[0],
          "still triggered in _loop")
    check("R2 main.run_once 不再写回满预测",
          "_record_resin_watch(" not in main_src.split("def run_once(")[1].split("def ")[0],
          "still writing predictions in run_once")

    print(f"\n== {PASS}/{PASS + FAIL} 通过 ==")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(run())
