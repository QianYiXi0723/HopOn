# -*- coding: utf-8 -*-
"""批 D UI 改动守卫（2026-11-26）。

覆盖：
  D6a 日常概览游戏卡可拖动：三处渲染点用 orderGames 应用顺序、卡片带 data-sort-id
  D6b 自定义提醒行可拖动：rl-order-dailies 键 + drag-handle
  D8  实时体力卡可拖动 + 同步确认弹窗 rl-order-live / sync-order-modal

用法：python tests/rl_test_batchD_ui.py    （0 = 通过）
"""
from __future__ import annotations

from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
APP = (BASE / "ui" / "app.js").read_text(encoding="utf-8")
HTML = (BASE / "ui" / "index.html").read_text(encoding="utf-8")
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


def run(stage=2):
    # ---------- Task2 日常卡 ----------
    check('D6a 顺序 helper orderGames 存在', 'function orderGames' in APP)
    check('D6a 日常卡顺序键 rl-order-gcards', 'rl-order-gcards' in APP)
    check('D6a 卡片带 data-sort-id', 'data-sort-id="' in APP)
    check('D6a 重绘后重新绑定 makeSortable', 'bindGcardsSort' in APP)
    import re
    check('D6a .gcard 光标 grab', bool(re.search(r'\.gcard\{[^}]*cursor:grab', CSS)))
    # 2026-11-27 用户裁决：网格拖动改为插入式（shift），其余卡保持相对顺序，不再互换
    gcards = APP[APP.find('function bindGcardsSort'):APP.find('function bindGcardsSort') + 700]
    live = APP[APP.find('function bindLiveSort'):APP.find('function bindLiveSort') + 700]
    check('D-drag 日常概览网格 shift（保持相对顺序）', "mode: 'shift'" in gcards)
    check('D-drag 实时体力网格 shift（保持相对顺序）', "mode: 'shift'" in live)

    if stage >= 3:
        # ---------- Task3 提醒行 ----------
        check('D6b 提醒行顺序键 rl-order-dailies', 'rl-order-dailies' in APP)
        check('D6b 提醒行拖拽手柄 drag-handle', 'drag-handle' in APP)

    if stage >= 4:
        # ---------- Task4 实时卡 ----------
        check('D8 实时卡顺序键 rl-order-live', 'rl-order-live' in APP)
        check('D8 同步确认弹窗 sync-order-modal', 'id="sync-order-modal"' in HTML)

    if stage >= 5:
        # ---------- Final review 修复守卫 ----------
        # F1: ✕/遮罩关闭必须走 cancelSyncOrder（回滚 DOM 且不落库），不能只 closeSyncOrder
        import re as _re
        check('F1 ✕ 关闭走 cancelSyncOrder',
              "if (x) x.addEventListener('click', cancelSyncOrder)" in APP)
        # 定位 sync-order-modal 专属绑定段（在 bindSyncOrderModal IIFE 内）
        bind_block = APP[APP.find('function bindSyncOrderModal'):APP.find("/* ▲▼ 微调")]
        check('F1 遮罩关闭走 cancelSyncOrder',
              "if (e.target === mask) cancelSyncOrder()" in bind_block)
        # F2: _rlSortables 死数组已删除
        check('F2 无 _rlSortables 死数组', '_rlSortables' not in APP)
        # F3: 拖动类名与 CSS 匹配（rl-dragging 有 CSS 规则），且 is-dragging 有视觉反馈
        check('F3 body.rl-dragging 有 CSS', 'body.rl-dragging' in CSS)
        check('F3 gcard.is-dragging 有反馈', '.gcard.is-dragging' in CSS)
        check('F3 live-card.is-dragging 有反馈', '.live-card.is-dragging' in CSS)

    if stage >= 6:
        # ---------- 真机发现的 bug：取消弹窗未回滚 ----------
        # 根因：_finish 只把 finalIds 传出，startIds（拖动前顺序）丢失
        # 修法：onCommit(finalIds, key, startIds) → askSyncOrder 存 startIds → cancelSyncOrder 用它回滚
        check('F4 onCommit 传 startIds', 'opts.onCommit(finalIds, opts.key, startIds)' in APP)
        check('F4 askSyncOrder 接 fromIds', 'function askSyncOrder(ids, fromIds)' in APP)
        check('F4 cancelSyncOrder 用拖动前顺序回滚',
              "reorderDomById(grid, _pendingGcardFrom || [])" in APP)
        # F5: 同步分支必须重排日常卡 DOM（否则与 lsG 不一致）
        yes_block = APP[APP.find('function confirmSyncYes'):APP.find('function confirmSyncNo')]
        check('F5 同步分支重排日常卡 DOM', 'reorderDomById(' in yes_block)

    if stage >= 7:
        # ---------- 合并网格 ----------
        check('M1 统一顺序键 rl-order-overview', 'rl-order-overview' in APP)
        check('M1 迁移函数 getOverviewOrder', 'function getOverviewOrder' in APP)
        check('M1 容器合并：manual-group 已移除', 'id="manual-group"' not in HTML)
        check('M2 renderOverview 存在', 'function renderOverview' in APP)
        check('M2 null-safe 取数', "lastHistory && lastHistory.games" in APP and "dlState.items || []" in APP)
        check('M2 dailyCardHtml 带 data-sort-id/kind', 'data-kind="daily"' in APP)
        check('M2 点击委托改 document 级', 'manualGroupEl' not in APP and "document.addEventListener('click'" in APP)
        check('M3 2A 过滤游戏id函数 gameIdsOf', 'function gameIdsOf' in APP)
        yes_block = APP[APP.find('function confirmSyncYes'):APP.find('function confirmSyncNo')]
        no_block = APP[APP.find('function confirmSyncNo'):APP.find('function cancelSyncOrder')]
        check('M3 confirmSyncYes 用 gameIdsOf', 'gameIdsOf(ids)' in yes_block)
        check('M3 confirmSyncNo 写统一键', "saveOrder('rl-order-overview'" in no_block)
        check('M4 getOverviewOrder 为纯函数（首渲染不固化半批顺序）',
              "saveOrder('rl-order-overview'" not in APP[APP.find('function getOverviewOrder'):APP.find('function reorderSwap')])
        # F-review #1: pointer capture 不能吞掉卡内按钮（打卡）的 click
        check('FR1 _onDown 豁免交互元素',
              "e.target.closest('button, input, a, select, textarea')" in APP)
        # F-review #2: renderLive 重绘前跳过（弹窗打开/拖动中/顺序一致）
        check('FR2 renderLive 重绘有守卫',
              "if (!syncOpen && !document.body.classList.contains('rl-dragging')) renderOverview();" in APP)


if __name__ == '__main__':
    import sys
    stage = int(sys.argv[1]) if len(sys.argv) > 1 else 2
    run(stage)
    print(f"\nPASS {PASS} / FAIL {FAIL} (stage {stage})")
    raise SystemExit(1 if FAIL else 0)
