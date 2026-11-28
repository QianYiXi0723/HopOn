# -*- coding: utf-8 -*-
"""概览卡（游戏+自定义混排）停用项过滤回归（2026-11-29）。
包装 tests/rl_test_dailies_overview.js，让 qa 的 L1 自动发现。
"""
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
JS = ROOT / 'tests' / 'rl_test_dailies_overview.js'


def main() -> int:
    node = shutil.which('node')
    if not node:
        print('PASS 0 / FAIL 1')
        return 1
    proc = subprocess.run([node, str(JS)], capture_output=True,
                          text=True, encoding='utf-8', errors='replace', timeout=60)
    print(proc.stdout)
    if proc.stderr:
        print(proc.stderr, file=sys.stderr)
    return proc.returncode


if __name__ == '__main__':
    sys.exit(main())
