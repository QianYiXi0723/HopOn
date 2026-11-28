# -*- coding: utf-8 -*-
"""统一查询冷却账本（2026-11-28 用户拍板）。

所有真实查询入口（实时查询 / 后台静默刷新 / 手动 / 托盘 / 日界落盘 / 巡查）
共用一份落盘账本 ``data/query_cooldown.json``（{gid: last_query_epoch}），
跨进程共享（daemon 与控制台是两个进程）。「定时巡查到点那轮」与「绑定后验证
探针」豁免被冷却拦住，但仍会记账。

与项目既有 ``login_ui._live_risk_*`` 风控退避账本同构：读盘取最新→合并写回，
mkstemp + os.replace 原子写；写失败只影响限频精度，不影响查询本身。
冷却窗口 300 秒（对标 genshin-dailynote-helper 15~30 分钟的保守下限，用于
挡扎堆；正常轮询节奏远大于它）。
"""
from __future__ import annotations

import json
import os
import tempfile
import time
from pathlib import Path
from typing import Dict, List

from .paths import user_root

#: 两次真实查询的最小间隔（秒）。用户定 5 分钟。
COOLDOWN_SECONDS = 300


def _path() -> Path:
    return user_root() / "data" / "query_cooldown.json"


def _load() -> Dict[str, float]:
    try:
        data = json.loads(_path().read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return {str(k): float(v) for k, v in data.items()}
    except (OSError, ValueError, TypeError):
        pass
    return {}


def _save(ledger: Dict[str, float]) -> None:
    path = _path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=".qcool-", suffix=".tmp", dir=str(path.parent))
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(ledger, f, ensure_ascii=False)
        os.replace(tmp, path)
    except OSError:
        pass  # 记账失败只影响限频精度，不影响查询本身


def reset() -> None:
    """清空账本（测试夹具用）。"""
    _save({})


def allowed(gids: List[str]) -> List[str]:
    """返回本轮允许查询的 gid（距上次真实查询已满 300 秒的）。"""
    ledger = _load()
    now = time.time()
    return [g for g in gids if now - float(ledger.get(g, 0.0)) >= COOLDOWN_SECONDS]


def mark(gids: List[str]) -> None:
    """把 gids 记为「刚查过」（成功失败都记——护栏保护的是打接口这个动作）。"""
    if not gids:
        return
    ledger = _load()
    now = time.time()
    for g in gids:
        ledger[str(g)] = now
    _save(ledger)
