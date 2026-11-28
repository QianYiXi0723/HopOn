#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""冷却拦截时前端提示闭环（2026-11-28）。

qa 的 L1 只发现 tests/rl_test_*.py，js 行为测试不进全量。本包装器调用
rl_test_live_throttled_hint.js（vm 抽取 app.js 真实 renderLive 块、真行为断言），
把结论行透传给 qa 解析器，确保这条闭环进 run_all_tests 全量守护。

js 测试内容：throttled 时 hint 为「查询冷却中，请稍候再试」；非 throttled 时
走既有 generated_at/cached/stale 三态逻辑（回归保护）。
若 node 不可用则明确 FAIL（不静默跳过——没守护的不变量等于不存在）。
"""
from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
JS = Path(__file__).with_suffix(".js")


def main() -> int:
    node = shutil.which("node")
    if not node:
        print("PASS 0 / FAIL 1（node 不可用，冷却拦截前端提示闭环无法执行）")
        return 1
    try:
        proc = subprocess.run(
            [node, str(JS)],
            cwd=str(ROOT), capture_output=True, text=True,
            encoding="utf-8", errors="replace", timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        print(f"FAIL 执行 js 闭环测试失败：{exc}")
        return 1
    sys.stdout.write(proc.stdout or "")
    sys.stderr.write(proc.stderr or "")
    return proc.returncode


if __name__ == "__main__":
    sys.exit(main())
