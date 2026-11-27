# -*- coding: utf-8 -*-
"""周常统一提醒守卫（2026-11-27 #2）。

用法：python tests/rl_test_weekly_unified.py    （0 = 通过）
"""
from __future__ import annotations
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import config as cfg
import daemon as D

PASS = 0
FAIL = 0


def check(name, ok):
    global PASS, FAIL
    if ok:
        PASS += 1
        print(f"  PASS  {name}")
    else:
        FAIL += 1
        print(f"  FAIL  {name}")


def run():
    # ---- Task 1: 文案纯函数 + 配置默认/解析 ----
    check('test_weekly_body', hasattr(D, 'weekly_body') and D.weekly_body() == '该清周常了。')
    c = cfg.parse_config({"app": {}})
    check('test_default_off',
          getattr(c, 'weekly_reminder_enabled', None) is False and
          getattr(c, 'weekly_reminder_times', None) == [])
    parse = getattr(cfg, '_parse_weekly_reminder_times', None)
    check('test_parse_times_exists', parse is not None)
    if parse:
        # 2026-11-27 改按星期几定时：元素 "<wd>|<HH:MM>"，wd 0=周一..6=周日
        check('test_parse_times_ok', parse(['6|18:00', '2|09:30', '6|18:00']) == ['2|09:30', '6|18:00'])
        # 按 (wd, hm) 排序，不按添加顺序
        check('test_parse_times_sorted', parse(['6|18:00', '0|20:00', '3|08:00']) == ['0|20:00', '3|08:00', '6|18:00'])
        check('test_default_weekly_times', getattr(cfg, 'DEFAULT_WEEKLY_REMINDER_TIMES', None) == ['6|18:00'])
        # 老格式裸 HH:MM 直接重置为默认周日18点（用户拍板）
        check('test_parse_legacy_reset', parse(['18:00']) == ['6|18:00'])
        try:
            parse(['7|18:00'])  # wd 越界
            check('test_parse_times_invalid', False)
        except cfg.ConfigError:
            check('test_parse_times_invalid', True)
        try:
            parse([f'{wd}|18:00' for wd in range(7)])  # 7 个不同项 > 5
            check('test_parse_times_max5', False)
        except cfg.ConfigError:
            check('test_parse_times_max5', True)

    # ---- Task 2: daemon 按星期几定时调度 ----
    from datetime import datetime
    check('test_weekly_due_exists', hasattr(D, 'weekly_reminder_due'))
    check('test_weekly_slot_due_exists', hasattr(D, 'weekly_slot_due'))
    if hasattr(D, 'weekly_slot_due'):
        # 2026-11-27 是周五(4)；2026-11-29 是周日(6)
        fri_0830 = datetime(2026, 11, 27, 8, 30, 0)
        sun_1800 = datetime(2026, 11, 29, 18, 0, 0)
        # 周日 18:00 的槽位：周日触发、周五不触发
        r = D.weekly_slot_due(sun_1800, ['6|18:00'], {}, D.SLOT_TOLERANCE, 180)
        check('test_weekly_due_on_right_day', len(r) == 1)
        check('test_weekly_not_on_wrong_day',
              D.weekly_slot_due(fri_0830, ['6|18:00'], {}, D.SLOT_TOLERANCE, 180) == [])
        slot = r[0][0] if r else ''
        check('test_weekly_slot_key_has_weekly', '|weekly' in slot)
        # 去重
        r2 = D.weekly_slot_due(sun_1800, ['6|18:00'], {'fired': {slot: 1}}, D.SLOT_TOLERANCE, 180)
        check('test_weekly_no_duplicate', len(r2) == 0)
        # 补发不跨周：周一 09:00 不补周日的点（即使开大窗口）
        mon_0900 = datetime(2026, 11, 30, 9, 0, 0)
        check('test_weekly_no_cross_week_catchup',
              D.weekly_slot_due(mon_0900, ['6|18:00'], {}, D.SLOT_TOLERANCE, 60 * 24) == [])

    # ---- Task 3: 随日常带一句链路已删除（2026-11-27 用户裁决：周常不该高频） ----
    from core.analyzer import DailyReport
    check('test_analyzer_weekly_line_removed', 'weekly_line' not in getattr(DailyReport, '__dataclass_fields__', {}))
    _main = (Path(__file__).resolve().parents[1] / 'main.py').read_text(encoding='utf-8')
    check('test_main_no_weekly_line', 'weekly_line' not in _main and '该清周常了' not in _main)

    # ---- Task 4: UI 静态守卫 ----
    base = Path(__file__).resolve().parent.parent
    html = (base / 'ui' / 'index.html').read_text(encoding='utf-8')
    js = (base / 'ui' / 'app.js').read_text(encoding='utf-8')
    check('test_ui_weekly_drawer', 'id="acc-weekly"' in html and 'weekly-toggle' in html)
    check('test_ui_weekly_render', 'weekly_reminder_times' in js)
    # 开关必须在 summary 的 set-end 里（与其他设置项一致），不在抽屉内的 flat 子项
    wk = html[html.find('<details class="set-item" id="acc-weekly">'):html.find('</details>', html.find('id="acc-weekly"'))]
    summary = wk[:wk.find('</summary>')]
    check('test_toggle_in_summary', 'weekly-toggle' in summary and 'set-end' in summary)
    check('test_toggle_not_in_body', 'weekly-toggle' not in wk[wk.find('<div class="set-body">'):])

    # ---- 2026-11-27：随日常带一句链路已删除，改守护"不存在"（quiet_push 门卫/前瞻撞点随之移除）----
    main_src = (base / 'main.py').read_text(encoding='utf-8')
    check('test_quiet_push_guard_removed', 'weekly|daily|' not in main_src)
    check('test_collision_lookahead_removed', 'now_hm' not in main_src)

    # ---- 2026-11-27 bug 修复：kind 显式路由（避免周常POST误走check_times报"times 必须是数组"）----
    login_src = (base / 'login_ui.py').read_text(encoding='utf-8')
    sched_seg = login_src[login_src.find('if path == "/api/schedule"'):login_src.find('if path == "/api/bg_refresh"')]
    check('test_backend_kind_route', "payload.get('kind') == 'weekly'" in sched_seg)
    check('test_backend_kind_compatible',
          'payload.get("kind") == "weekly"' in sched_seg or "'weekly_reminder_times' in payload" in sched_seg)
    # 前端：唯一 POST 入口 saveWeekly 带 kind:'weekly'，三处操作都走它（不再各自 postJSON）
    sw = js[js.find('async function saveWeekly('):js.find('async function addTime(')]
    check('test_frontend_kind_in_saveWeekly', "kind: 'weekly'" in sw)
    # 开关 change 现在带前端预填逻辑（6|18:00），但依然只走 saveWeekly
    check('test_frontend_all_via_saveWeekly',
          "addEventListener('change'" in js and "saveWeekly()" in js and
          js.count('saveWeekly(') >= 3 and
          'postJSON(\'/api/schedule\', {\n      weekly_reminder_enabled' not in js)


if __name__ == '__main__':
    run()
    print(f"\n[结论] {PASS}/{PASS + FAIL} 通过")
    raise SystemExit(1 if FAIL else 0)
