# -*- coding: utf-8 -*-
"""设置卡10项静态重排守卫（2026-11-27 #15）。

用法：python tests/rl_test_settings_order.py    （0 = 通过）
"""
from __future__ import annotations
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
HTML = (BASE / 'ui' / 'index.html').read_text(encoding='utf-8')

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
    rule = HTML[HTML.find('<div class="rule-list">'):HTML.find('</div><!-- /rule-list -->')]
    ids = ['acc-dailies', 'mobile-card', 'acc-resource', 'acc-alwaysnotify',
           'acc-activity', 'acc-quiet', 'acc-bgrefresh', 'acc-catchup',
           'acc-autostart', 'acc-av']
    pos = [rule.find('id="' + i + '"') for i in ids]
    check('T-Order 10项全部在rule-list内', all(p >= 0 for p in pos))
    check('T-Order 目标顺序', pos == sorted(pos), )
    check('T-Scope 账号页券证仍在原处',
          HTML.find('id="acc-monitor"') < HTML.find('id="tab-schedule"'))
    check('T-Scope 提醒时间点卡在设置卡之前',
          HTML.find('class="card card--times sch-times"') < HTML.find('class="card card--rules set-card"'))
    check('T-Intact dailies-list容器在', '<div id="dailies-list">' in rule)
    check('T-Intact 8个resin阈值在',
          all(('id="resin-' + g + '"') in rule
              for g in ['genshin', 'starrail', 'zzz', 'bh3', 'arknights', 'endfield', 'wuwa', 'pgr']))


if __name__ == '__main__':
    run()
    print(f'\n[结论] {PASS}/{PASS + FAIL} 通过')
    raise SystemExit(1 if FAIL else 0)
