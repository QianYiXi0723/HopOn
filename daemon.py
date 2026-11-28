#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""常驻守护进程 + 系统托盘。

为什么不再用 Windows 任务计划：
  - 小白配不明白，还得输登录密码；任务计划每次运行还会闪一个黑窗口；
  - 改提醒时间要重装任务。守护进程常驻后，网页里改完立即生效。

工作方式：
  - 每 30 秒醒一次，比对 ``config.json`` 的 ``app.check_times``；
  - 命中时（±1 分钟）跑一轮检查，结果写 ``logs/dailycheck.log``；
  - 每个时间点只在当天触发一次，记录在 ``logs/.last_run``；
  - 单次检查的任何异常都被吞掉写日志，进程不会退出；
  - 右下角托盘常驻：打开控制台 / 立即执行一次 / 退出程序。

资源占用：等待期间是 ``Event.wait``（等价 sleep），CPU 占用 0。

用法：
    python daemon.py                 # 常驻（带托盘）
    python daemon.py --no-tray       # 常驻（无托盘，调试用）
    python daemon.py --once          # 只跑一次就退出（排查问题用）
    python daemon.py --status        # 打印状态 JSON
    python daemon.py --start         # 后台拉起自己（用 pythonw）
    python daemon.py --stop          # 停止正在运行的实例
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import socket as _socket
import subprocess
import sys
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional

# exe 发行版把本文件复制进 engine\ 运行：此时安装根是 engine 的上级。
_BASE = Path(__file__).resolve().parent
BASE_DIR = _BASE.parent if _BASE.name == "engine" else _BASE
# sys.path 保持「代码=本脚本所在树」：engine 发行版导入 engine\ 下的模块。
if str(_BASE) not in sys.path:
    sys.path.insert(0, str(_BASE))

# 数据根与程序根分离（2026-11-05 数据外置）：config/data/logs 落
# %LOCALAPPDATA%\HopOn，卸载程序不会带走凭证与历史。ensure_layout() 幂等，
# 顺带完成旧布局迁移（失败不破坏原文件）。
from core.paths import ensure_layout as _ensure_layout, user_root as _user_root  # noqa: E402

try:
    _LAYOUT = _ensure_layout(allow_migrate=True)
    # 旧版自启键清理（2026-11-06）：改名前注册的 ResinLoop Run 键若残留，
    # 开机会新旧两套同时拉起抢 8765——首启无条件移除（幂等、失败忽略）
    try:
        from core.autostart import cleanup_legacy_autostart

        cleanup_legacy_autostart()
    except Exception:  # noqa: BLE001 - 清理失败绝不挡启动
        pass
except Exception as _exc:  # noqa: BLE001 - 布局失败也要让守护起得来
    print("[paths] 布局初始化失败，退回程序目录：", _exc)
    _LAYOUT = {}

USER_DIR = _user_root()
CONFIG_PATH = USER_DIR / "config.json"
LOGS_DIR = USER_DIR / "logs"

# 开机自启自愈（2026-11-09）：Run 键被安全软件「开机加速」类工具清理时，
# 按配置里的 autostart_desired 意图重写。放启动链最前，键在位越早越好；
# 任何失败都不挡启动。此刻日志系统未就绪，动作结果存全局变量，
# setup_logging 后由 main() 补记一笔。
_AUTOSTART_HEAL_NOTE = ""
try:
    import json as _json

    from core.autostart import self_heal as _autostart_heal

    with open(CONFIG_PATH, "r", encoding="utf-8") as _f:
        _AUTOSTART_HEAL_NOTE = _autostart_heal(
            bool((_json.load(_f).get("app") or {}).get("autostart_desired")))
except Exception:  # noqa: BLE001 - 自愈失败绝不挡启动
    pass

PID_FILE = LOGS_DIR / "daemon.pid"
HEARTBEAT_FILE = LOGS_DIR / "daemon.heartbeat"
RUN_NOW_FLAG = LOGS_DIR / ".run_now"
#: 关机前落盘旗标（2026-11-06）：壳「彻底退出」前由控制台写入，daemon 跑完
#: 一轮 quiet_push 检查后自行删除——控制台端点靠「旗标消失」判断落盘完成
QUIET_RUN_FLAG = LOGS_DIR / ".quiet_run"
LAST_RUN_FILE = LOGS_DIR / ".last_run"
#: 周常统一提醒独立 state 键（#2 2026-11-27）——不复用 .last_weekly（那是周报）
WEEKLY_REMINDER_STATE_FILE = LOGS_DIR / ".last_weekly_reminder"
STOP_FLAG = LOGS_DIR / ".stop"
CONSOLE_PORT = 8765
CONSOLE_URL = f"http://127.0.0.1:{CONSOLE_PORT}/"

#: 轮询间隔（秒）
TICK_SECONDS = 30
#: 时间点提前量（秒）：到点窗口 = [目标时刻 - 30, 目标时刻]，tick 一进窗就开跑。
#: **只允许早到不允许迟到**（2026-11-09 用户裁决：提醒宁可提前绝不推后）；
#: 迟过目标时刻的 tick 落到补发分支（catch_up），兜底语义不变。
#: 窗口宽 = 轮询间隔 → 任何相位下恰好一个 tick 命中，不会双发（fired 账本去重）。
SLOT_TOLERANCE = TICK_SECONDS

#: 日界前落盘班次的默认时刻。04:00 是游戏日界（见 core.history.GAME_DAY_OFFSET），
#: 留 10 分钟余量给查询耗时与网络抖动——晚了就会跨过日界，当天的真实完成
#: 状态取不回来（游戏已清零）。
DEFAULT_DAYEND_REFRESH_AT = "03:50"
#: 错过时间点后的补发窗口（分钟）：0 = 关闭补发
CATCH_UP_MINUTES_DEFAULT = 180
CATCH_UP_MINUTES_MAX = 720
#: 心跳超过这个秒数没更新，就认为进程已经不在了
HEARTBEAT_STALE = 120
#: .last_run 里最多保留多少条历史
LAST_RUN_KEEP = 40

#: Windows 进程创建标志
_DETACHED_PROCESS = 0x00000008
_CREATE_NEW_PROCESS_GROUP = 0x00000200
_CREATE_NO_WINDOW = 0x08000000

logger = logging.getLogger("dailycheck.daemon")


# --------------------------------------------------------------------------- #
# 目录与进程状态
# --------------------------------------------------------------------------- #


def ensure_dirs() -> None:
    LOGS_DIR.mkdir(parents=True, exist_ok=True)


def pid_alive(pid: int) -> bool:
    """判断 PID 是否还活着。

    Windows 上不能用 ``os.kill(pid, 0)`` —— 它会把信号当成终止命令。
    这里走 OpenProcess + GetExitCodeProcess。
    """
    if pid <= 0:
        return False
    if os.name != "nt":
        try:
            os.kill(pid, 0)
        except OSError:
            return False
        return True

    import ctypes

    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    STILL_ACTIVE = 259
    kernel32 = ctypes.windll.kernel32
    handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
    if not handle:
        return False
    try:
        code = ctypes.c_ulong()
        if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
            return False
        return code.value == STILL_ACTIVE
    finally:
        kernel32.CloseHandle(handle)


def read_pid_info() -> Optional[Dict[str, Any]]:
    """读 daemon.pid；兼容"纯数字"的旧格式。"""
    try:
        text = PID_FILE.read_text(encoding="utf-8").strip()
    except OSError:
        return None
    if not text:
        return None
    try:
        data = json.loads(text)
        if isinstance(data, dict) and data.get("pid"):
            return data
    except ValueError:
        pass
    try:
        return {"pid": int(text), "started_at": ""}
    except ValueError:
        return None


def read_pid() -> Optional[int]:
    info = read_pid_info()
    try:
        return int(info["pid"]) if info else None
    except (KeyError, TypeError, ValueError):
        return None


def write_pid() -> None:
    ensure_dirs()
    payload = {
        "pid": os.getpid(),
        "started_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "python": sys.executable,
    }
    PID_FILE.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def clear_state() -> None:
    """清掉 pid / 心跳 / 停止标记。"""
    for path in (PID_FILE, HEARTBEAT_FILE, STOP_FLAG):
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass


def write_heartbeat() -> None:
    try:
        ensure_dirs()
        HEARTBEAT_FILE.write_text(
            json.dumps(
                {
                    "pid": os.getpid(),
                    "at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                    "ts": time.time(),
                },
                ensure_ascii=False,
            )
            + "\n",
            encoding="utf-8",
        )
    except OSError:
        logger.debug("写心跳失败（磁盘只读？）", exc_info=True)


def heartbeat_age() -> Optional[float]:
    try:
        return max(0.0, time.time() - HEARTBEAT_FILE.stat().st_mtime)
    except OSError:
        return None


# --------------------------------------------------------------------------- #
# 配置读取（只读 app.check_times，避免拖慢轮询）
# --------------------------------------------------------------------------- #


def _read_app_section() -> Dict[str, Any]:
    """直接读 config.json 的 app 段（不经过完整解析，避免 30 秒一次的开销）。"""
    try:
        raw = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    app = raw.get("app") if isinstance(raw, dict) else None
    return app if isinstance(app, dict) else {}


def read_check_times() -> List[str]:
    """直接读 config.json 的时间点，改完无需重启即生效。"""
    result: List[str] = []
    for item in _read_app_section().get("check_times") or []:
        text = str(item).strip()
        try:
            hour, minute = (int(part) for part in text.split(":"))
        except ValueError:
            continue
        if 0 <= hour <= 23 and 0 <= minute <= 59 and text not in result:
            result.append(text)
    return sorted(result)


def read_catch_up_enabled() -> bool:
    """补发总开关：没配这个字段时按开启处理（兼容老配置）。

    关掉后 catch_up_minutes 的数值原样保留，重新打开即恢复窗口。
    """
    value = _read_app_section().get("catch_up_enabled")
    if value is None or (isinstance(value, str) and not value.strip()):
        return True
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() not in ("0", "false", "no", "off", "关", "关闭")


def read_catch_up_minutes() -> int:
    """补发窗口（分钟）：休眠 / 关机错过时间点后，醒来立刻补跑一次。

    0 或负数 = 关闭补发；没配这个字段时按默认 180 分钟处理。
    总开关 catch_up_enabled 为 false 时直接返回 0，补发逻辑自然整体失效。
    """
    if not read_catch_up_enabled():
        return 0
    try:
        value = int(_read_app_section().get("catch_up_minutes"))
    except (TypeError, ValueError):
        return CATCH_UP_MINUTES_DEFAULT
    if value < 0:
        return 0
    return min(value, CATCH_UP_MINUTES_MAX)


def next_run_text(check_times: Optional[List[str]] = None) -> str:
    from core.config import next_check_time

    times = check_times if check_times is not None else read_check_times()
    target = next_check_time(times)
    return target.strftime("%Y-%m-%d %H:%M") if target else ""


def status() -> Dict[str, Any]:
    """守护进程状态：给网页「定时与状态」用，也给 --status 用。"""
    info = read_pid_info() or {}
    pid = read_pid()
    alive = bool(pid and pid_alive(pid))
    age = heartbeat_age()
    running = alive and age is not None and age <= HEARTBEAT_STALE

    state = load_last_run()
    times = read_check_times()

    return {
        "running": running,
        "pid": pid,
        "alive": alive,
        "started_at": info.get("started_at", ""),
        "heartbeat_age": round(age, 1) if age is not None else None,
        "check_times": times,
        "catch_up_minutes": read_catch_up_minutes(),
        "catch_up_enabled": read_catch_up_enabled(),
        "next_run": next_run_text(times) if times else "",
        "last_run": {
            "slot": state.get("last_slot", ""),
            "at": state.get("last_at", ""),
            "exit": state.get("last_exit"),
        },
    }


# --------------------------------------------------------------------------- #
# 防重复触发
# --------------------------------------------------------------------------- #


def load_last_run() -> Dict[str, Any]:
    try:
        data = json.loads(LAST_RUN_FILE.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("fired"), dict):
            return data
    except (OSError, ValueError):
        pass
    return {"fired": {}}


def save_last_run(state: Dict[str, Any]) -> None:
    ensure_dirs()
    fired = state.setdefault("fired", {})
    if len(fired) > LAST_RUN_KEEP:
        keep = sorted(fired.items(), key=lambda kv: str(kv[1]))[-LAST_RUN_KEEP:]
        state["fired"] = dict(keep)

    tmp = LAST_RUN_FILE.with_name(LAST_RUN_FILE.name + ".tmp")
    try:
        with open(tmp, "w", encoding="utf-8") as handle:
            handle.write(json.dumps(state, ensure_ascii=False, indent=2) + "\n")
            handle.flush()
            os.fsync(handle.fileno())   # 耐久线（#6①补全）
        os.replace(tmp, LAST_RUN_FILE)
    except OSError:
        logger.warning("写 %s 失败，本轮防重复记录可能丢失", LAST_RUN_FILE.name)


def load_weekly_reminder_state() -> Dict[str, Any]:
    """周常统一提醒去重账本（#2 2026-11-27），独立于 .last_run / .last_weekly。"""
    try:
        data = json.loads(WEEKLY_REMINDER_STATE_FILE.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("fired"), dict):
            return data
    except (OSError, ValueError):
        pass
    return {"fired": {}}


def save_weekly_reminder_state(state: Dict[str, Any]) -> None:
    ensure_dirs()
    fired = state.setdefault("fired", {})
    if len(fired) > LAST_RUN_KEEP:
        keep = sorted(fired.items(), key=lambda kv: str(kv[1]))[-LAST_RUN_KEEP:]
        state["fired"] = dict(keep)
    tmp = WEEKLY_REMINDER_STATE_FILE.with_name(WEEKLY_REMINDER_STATE_FILE.name + ".tmp")
    try:
        with open(tmp, "w", encoding="utf-8") as handle:
            handle.write(json.dumps(state, ensure_ascii=False, indent=2) + "\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, WEEKLY_REMINDER_STATE_FILE)
    except OSError:
        logger.warning("写 %s 失败，周常提醒去重记录可能丢失", WEEKLY_REMINDER_STATE_FILE.name)


def weekly_slot_due(
    now: datetime,
    times: Optional[List[str]],
    state: Optional[Dict[str, Any]],
    tolerance: int,
    catch_up_minutes: int,
) -> List[Tuple[str, int]]:
    """按星期几定时判定（2026-11-27）：元素 "wd|HH:MM"（wd 0=周一..6=周日），
    仅 now.weekday()==wd 才到点/补发；补发不跨周（非指定日一律不触发）。
    去重键 "YYYY-MM-DD HH:MM|weekly"，带日期、与巡检/周报账本隔离。纯函数。"""
    fired = (state or {}).get("fired") or {}
    today = now.strftime("%Y-%m-%d")
    pending: List[Tuple[str, int]] = []
    for text in list(times or []):
        try:
            wd_s, hm = str(text).strip().split("|")
            wd = int(wd_s)
            hour, minute = (int(p) for p in hm.split(":"))
        except (ValueError, AttributeError):
            continue
        if now.weekday() != wd:
            continue     # 非指定周几：不触发、不补发（不跨周）
        target = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
        delta = int((now - target).total_seconds())
        if not (-tolerance <= delta <= max(int(catch_up_minutes), 0) * 60):
            continue
        key = f"{today} {hm}|weekly"
        if key not in fired:
            pending.append((key, delta))
    return pending


def weekly_reminder_due(
    now: datetime,
    times: Optional[List[str]],
    state: Optional[Dict[str, Any]],
    tolerance: int,
    catch_up_minutes: int,
) -> List[Tuple[str, int]]:
    """周常统一提醒槽位判定：委托 weekly_slot_due（按星期几定时，2026-11-27）。
    保留函数签名兼容既有调用。纯函数，测试注入 now+state。"""
    return weekly_slot_due(now, times, state, tolerance, catch_up_minutes)


def _coerce_bool(raw: Any, fallback: bool) -> bool:
    """把配置里的「像布尔」的值收敛成真布尔；拿不准就用 fallback。

    缺省（None）走 fallback，而不是 False——新增开关默认开启时，
    老配置里根本没有这个键，不能因为"没写"就当作关闭。
    """
    if raw is None:
        return fallback
    if isinstance(raw, bool):
        return raw
    text = str(raw).strip().lower()
    if text in ("1", "true", "yes", "on"):
        return True
    if text in ("0", "false", "no", "off"):
        return False
    return fallback


def read_dayend_refresh() -> bool:
    """是否启用「日界前落盘」。缺省开启（这是修 bug，不是新功能）。

    04:00 是游戏日界，跨过去之后当天的真实完成状态就取不回来了——游戏的
    每日进度会清零，而森空岛给的是"上次登录时的快照"，我们只能看到 0。
    所以在日界前补一次只落盘、不推送的巡检，把"今天到底做没做完"冻进历史。
    """
    section = _read_app_section()
    return _coerce_bool(section.get("dayend_refresh_enabled"), True)


def read_dayend_refresh_at() -> str:
    """日界前那次刷新定在几点，默认 ``03:50``。

    GAME_DAY_OFFSET 是凌晨 4 点，留 10 分钟余量给查询本身的耗时与网络抖动。
    """
    raw = _read_app_section().get("dayend_refresh_at")
    text = str(raw).strip() if raw is not None else ""
    if not text:
        return DEFAULT_DAYEND_REFRESH_AT
    try:
        hour, minute = (int(part) for part in text.split(":"))
    except ValueError:
        logger.warning("config.json 的 dayend_refresh_at 不合法（%r），回退默认值", text)
        return DEFAULT_DAYEND_REFRESH_AT
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        logger.warning("config.json 的 dayend_refresh_at 越界（%r），回退默认值", text)
        return DEFAULT_DAYEND_REFRESH_AT
    if (hour, minute) >= (4, 0):
        # 落点在 04:00 游戏日界或之后：pending_dayend_refresh 的窗口
        # [target, 04:00) 为空，这一班会静默永不触发——几乎必然是配错
        logger.warning(
            "config.json 的 dayend_refresh_at=%s 在 04:00 游戏日界之后，"
            "该班次永远不会触发，回退默认值 %s",
            text, DEFAULT_DAYEND_REFRESH_AT,
        )
        return DEFAULT_DAYEND_REFRESH_AT
    return text


def pending_dayend_refresh(
    now: Optional[datetime] = None,
    state: Optional[Dict[str, Any]] = None,
    tolerance: int = SLOT_TOLERANCE,
) -> Optional[Tuple[str, int]]:
    """日界前那一班（默认 03:50）是否该跑；该跑返回 ``(slot_key, 迟到秒数)``。

    与普通班次的三点不同：

    1. **不参与长补发**。普通班次睡过头可以在 ``catch_up_minutes``（3 小时）内
       补跑，但这一班的意义就是"在 04:00 之前把今天的状态冻下来"——过了日界
       数据已被游戏清零，补跑毫无意义，所以只在 [目标时刻, 日界) 之间补。
    2. **静默推送**（调用方用 ``quiet_push=True``）——凌晨三点半不该弹提醒。
    3. 槽位键仍按普通格式 ``<日期> <时刻>``，复用同一份 ``fired`` 账本防重复。

    归属：03:50 属于「昨日 04:00 起」那个游戏日，``history.record`` 经
    ``game_date_key`` 会自然归到那一天——这正是我们要的"当日最终状态"。
    """
    if not read_dayend_refresh():
        return None

    current = now or datetime.now()
    text = read_dayend_refresh_at()
    try:
        hour, minute = (int(part) for part in text.split(":"))
        if not (0 <= hour <= 23 and 0 <= minute <= 59):
            return None
    except ValueError:
        return None

    dayend = current.replace(hour=4, minute=0, second=0, microsecond=0)
    target = current.replace(hour=hour, minute=minute, second=0, microsecond=0)
    delta = int((current - target).total_seconds())

    # 只认「已经到了目标时刻、且还没跨过 04:00 日界」这段窗口
    if delta < -tolerance:
        return None
    if current >= dayend:
        return None
    if delta > (dayend - target).total_seconds():
        return None

    book = state if state is not None else load_last_run()
    fired = book.get("fired") or {}
    key = f"{current.strftime('%Y-%m-%d')} {text}"
    if key in fired:
        return None
    return (key, delta)


def pending_slots(
    now: Optional[datetime] = None,
    check_times: Optional[List[str]] = None,
    state: Optional[Dict[str, Any]] = None,
    tolerance: int = SLOT_TOLERANCE,
    catch_up_minutes: Optional[int] = None,
) -> List[Tuple[str, int]]:
    """列出该触发的时间点，返回 ``[(slot_key, 偏差秒数), ...]``。

    偏差秒数 = 当前时间 - 目标时间（负 = 提前）：
      * 落在 ``[-tolerance, 0]`` → 正常到点（**只允许早到**，见 SLOT_TOLERANCE）
      * 迟过目标（delta > 0）且仍在 ``catch_up_minutes`` 窗口内 → 补发
        （合盖睡过去醒来的情况）
      * 超过补发窗口 → 当天不再触发

    跨 0 点补发：23:59 这类深夜班次错过后的补发窗口会延续到第二天凌晨
    （23:59 + 180 分钟 = 次日 02:59）。目标时刻按"昨天同刻"重建并计入
    昨天的槽位键，凌晨补跑的检查经 history.record 的游戏日期（04:00 日界）
    自然归属昨天 —— 槽位键与数据归属两边口径一致。
    """
    current = now or datetime.now()
    times = check_times if check_times is not None else read_check_times()
    book = state if state is not None else load_last_run()
    fired = book.get("fired") or {}
    today = current.strftime("%Y-%m-%d")

    if catch_up_minutes is None:
        catch_up_minutes = read_catch_up_minutes()
    catch_up_seconds = max(int(catch_up_minutes), 0) * 60

    pending: List[Tuple[str, int]] = []
    for text in times:
        try:
            hour, minute = (int(part) for part in text.split(":"))
        except ValueError:
            continue
        target = current.replace(hour=hour, minute=minute, second=0, microsecond=0)
        delta = int((current - target).total_seconds())

        if -tolerance <= delta <= 0:
            # 正常到点：**只允许早到**——tick 一进目标前 30 秒就开跑，
            # 迟过目标时刻的 tick 不进这里（落下面的补发分支）。
            # （2026-11-09 用户裁决：提醒宁可提前绝不推后）
            key = f"{today} {text}"
            if key not in fired:
                pending.append((key, delta))
            continue

        if 0 < delta <= catch_up_seconds:
            # 睡过头了：今天的班，只在补发窗口内、且还没跑过时才补一次
            key = f"{today} {text}"
            if key not in fired:
                pending.append((key, delta))
            continue

        # 跨 0 点的补发窗口：昨天的这一班还在窗口里（比如 00:30 补 23:59）
        y_target = target - timedelta(days=1)
        y_delta = int((current - y_target).total_seconds())
        if 0 < y_delta <= catch_up_seconds:
            key = f"{y_target.strftime('%Y-%m-%d')} {text}"
            if key not in fired:
                pending.append((key, y_delta))
    return pending


def due_slots(
    now: Optional[datetime] = None,
    check_times: Optional[List[str]] = None,
    state: Optional[Dict[str, Any]] = None,
    tolerance: int = SLOT_TOLERANCE,
    catch_up_minutes: Optional[int] = None,
) -> List[str]:
    """返回当前应当触发、且今天还没触发过的时间点（形如 ``2026-10-26 08:30``）。"""
    return [
        key
        for key, _delta in pending_slots(
            now=now,
            check_times=check_times,
            state=state,
            tolerance=tolerance,
            catch_up_minutes=catch_up_minutes,
        )
    ]


# --------------------------------------------------------------------------- #
# 每周报告（每周日 21:00 后发送，常开无开关；错过自动补发）
# --------------------------------------------------------------------------- #

WEEKLY_STATE_FILE = LOGS_DIR / ".last_weekly"


SLOT_VERSION = "2"   # 发送槽位口径版本（2026-11-22：周日 21:00 → 周一 04:30，
                     # 统计窗口改自然周对齐游戏日）；state 里版本不符时强制
                     # 重发一次，防口径切换的过渡周静默。


def weekly_slot_monday(now: datetime) -> datetime:
    """最近一个已过去的「周一 04:30」发送槽位锚（该周周一的日期）。

    周一 04:30 之前指上一周的槽位（那时该补发的是上周报告），
    04:30 起切到本周。纯函数，rl_test_weekly 覆盖边界。
    2026-11-22 口径变更：统计窗口=上一完整自然周对齐游戏日（04:00 界），
    发送时机随迁至周一 04:30——上一周最后一个游戏日（周日 04:00~周一
    04:00）此刻刚好结算完毕，报告为完整最终版。
    """
    monday = now.date() - timedelta(days=now.weekday())
    slot = datetime.combine(monday, datetime.min.time()).replace(hour=4, minute=30)
    if now < slot:
        monday -= timedelta(days=7)
    return monday


def weekly_slot_week(now: datetime) -> str:
    """最近一个已过去的「周一 04:30」发送槽位所属的 ISO 周键（如 "2026-W48"）。

    周一 04:30 之前指的是上一周的槽位（那时该补发的是上周报告），
    04:30 起切换到本周。纯函数，rl_test_weekly 覆盖边界。
    """
    iso = weekly_slot_monday(now).isocalendar()
    return f"{iso.year}-W{iso.week:02d}"


def weekly_body() -> str:
    """周常统一提醒正文（#2 2026-11-27）：固定一句、无游戏数据依赖。"""
    return "该清周常了。"


def weekly_due(now: datetime, state: Optional[Dict[str, Any]] = None) -> bool:
    """本周槽位还没发过周报 → True。

    state 里槽位口径版本（slot_version）不符时也发：口径切换的过渡周
    不静默（否则旧 state 恰与新槽位键同值，用户要空等一整周）。
    """
    st = state or {}
    if st.get("slot_version") != SLOT_VERSION:
        return True
    return st.get("week") != weekly_slot_week(now)


def load_weekly_state() -> Dict[str, Any]:
    try:
        data = json.loads(WEEKLY_STATE_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:  # noqa: BLE001 - 状态丢了顶多发一次，不影响主流程
        return {}


def save_weekly_state(state: Dict[str, Any]) -> None:
    """原子落盘；失败只影响去重，不影响守护进程。"""
    try:
        WEEKLY_STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = WEEKLY_STATE_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
        tmp.replace(WEEKLY_STATE_FILE)
    except Exception as exc:  # noqa: BLE001
        logger.warning("写周报状态失败（下周可能重发一次）：%s", exc)


def format_weekly_body(
    digest: Dict[str, Any], prev_digest: Dict[str, Any] | None = None
) -> str:
    """周报正文（纯函数）：「本周：原神 7 天全勤，星铁完成 5 天、漏做 1 次…」。

    ``prev_digest`` 非空时逐游戏附趋势尾巴（较上周 ±N 天）——上一批
    没查到数据的游戏不带尾巴（没有对比基线就不硬凑）。
    """
    prev_done: Dict[str, int] = {}
    if prev_digest:
        for game in prev_digest.get("games") or []:
            # 2026-11-05 修：缺 done_days 时不能默认 0 —— 那会让「上周根本没
            # 查到数据」伪装成「上周 0 天全勤」，凭空算出「较上周 +5 天」的假进步。
            # 没有对比基线就不带趋势尾巴（与 docstring 的承诺一致）。
            raw = game.get("done_days")
            if raw is None:
                continue
            try:
                prev_done[str(game.get("game") or game.get("name") or "?")] = int(raw)
            except (TypeError, ValueError):
                continue
    parts: List[str] = []
    total_days = int(digest.get("days_count", 7))
    for game in digest.get("games") or []:
        if int(game.get("known_days", 0)) <= 0:
            continue  # 整周没查到数据的游戏不进周报
        name = str(game.get("name") or game.get("game") or "?")
        done = int(game.get("done_days", 0))
        missed = int(game.get("missed_days", 0))
        trend = ""
        if str(game.get("game")) in prev_done:
            delta = done - prev_done[str(game.get("game"))]
            if delta:
                trend = f"（较上周 {'+' if delta > 0 else ''}{delta} 天）"
        if done >= total_days and missed == 0:
            parts.append(f"{name} {done} 天全勤{trend}")
        elif missed > 0:
            parts.append(f"{name} 完成 {done} 天、漏做 {missed} 次{trend}")
        else:
            parts.append(f"{name} 完成 {done} 天{trend}")
    if not parts:
        return ""
    missed_any = any(
        int(g.get("missed_days", 0)) > 0 for g in (digest.get("games") or [])
    )
    tail = "有漏做，下周继续加油！" if missed_any else "全部完成，可以安心摆烂了。"
    return "本周：" + "，".join(parts) + "。" + tail


def _has_bound_credential(config) -> bool:
    """启用账号里是否存在任何真实凭证（cookie/token 任一已实际填写）。

    mock 门卫的事实依据：provider 字段可能因旧版升级/手写配置停在 mock，
    但凭证是扫码/粘贴时写入的硬事实——有凭证就该真实查询，没有才是出厂态。
    「已填写」判定单源 = core.config.cred_filled（P6-5 合流）：出厂模板的
    「请填写…」占位符也算非空字符串，旧实现直接 bool() 会把全新安装判成
    「已有凭证」，触发 provider=mock 误报。
    """
    from core.config import cred_filled

    for acc in getattr(config, "enabled_accounts", None) or []:
        cred = getattr(acc, "credential", None) or {}
        if (cred_filled(cred.get("cookie"))
                or cred_filled(cred.get("token"))):
            return True
    return False


def _quiet_now(push_cfg, now: Optional[datetime] = None) -> bool:
    """当前是否落在免打扰窗内（in_quiet_window 同口径，支持跨零点）。

    与 main.py 主链路（run_once 的 quiet_now）同语义：时间串非法一律
    False——配置坏了宁可多打扰也不静默。``now`` 为测试注入口。
    """
    from core.notifier import in_quiet_window

    if not getattr(push_cfg, "quiet_enabled", False):
        return False
    lt = now or datetime.now()
    return in_quiet_window(lt.hour * 60 + lt.minute,
                           push_cfg.quiet_start, push_cfg.quiet_end)


def run_weekly_report() -> bool:
    """组装并发送周报；返回是否有通道真正发成功。任何异常都吞掉写日志。"""
    try:
        from core.config import load_config
        from core import history
        from core.notifier import build_notifiers, push_all

        config = load_config(CONFIG_PATH, auto_create=False)
    except Exception:  # noqa: BLE001
        logger.exception("周报：读取配置失败，本轮跳过")
        return False
    # 与 run_check 同一门卫：出厂 mock 状态下历史里就算有残留数据也是假的，
    # 不该拿去发周报（2026-10-30 实测 mock 假数据被编进周报推出去了）。
    # 2026-10-31 朋友机器实证：provider 字段可能停在 mock 而凭证已经写入
    # （旧版升级残留等）——门卫升级为看凭证事实自愈，不再一刀切空转。
    if (config.query.provider or "mock").strip().lower() == "mock":
        if not _has_bound_credential(config):
            logger.info("周报：尚未绑定任何账号（provider=mock），跳过")
            return False
        logger.warning(
            "周报：provider=mock 但启用账号已有凭证——本轮按 miyoushe 继续"
            "（配置字段疑似未随扫码切换，重扫码或手改 config 可消除本警告）"
        )
        config.query.provider = "miyoushe"
    try:
        # 统计窗口=上一完整自然周（按游戏日 04:00 界对齐，2026-11-22 口径变更）：
        # 发送槽位锚（本周一）-7 天=上周一游戏日键，+6=上周日游戏日键——
        # 显式键范围替代「最近 7 个存在键」切片（漏检一天时旧切片会往前漂移）。
        # prev=再往前一周（上上周），供周报趋势对比。
        slot_mon = weekly_slot_monday(datetime.now())
        last_mon = slot_mon - timedelta(days=7)
        start_key = last_mon.strftime("%Y-%m-%d")
        end_key = (last_mon + timedelta(days=6)).strftime("%Y-%m-%d")
        prev_start = (last_mon - timedelta(days=7)).strftime("%Y-%m-%d")
        prev_end = (last_mon - timedelta(days=1)).strftime("%Y-%m-%d")
        digest = history.weekly_digest(start_key=start_key, end_key=end_key)
        prev = history.weekly_digest(start_key=prev_start, end_key=prev_end)
        body = format_weekly_body(digest, prev)
        if not body:
            logger.info(
                "周报：%s ~ %s 没有任何已检查数据，跳过发送", start_key, end_key)
            return False
        notifiers = build_notifiers(config.push)
        if not notifiers:
            logger.warning("周报：没有可用推送通道（push.channels 为空或 Key 未配置），跳过")
            return False
        results = push_all(notifiers, "📊 HopOn 周报", body, dry_run=False)
        ok_count = sum(1 for r in results if r.ok)
        logger.info("周报已发送（%d/%d 通道成功）：%s", ok_count, len(results), body)
        return ok_count > 0
    except Exception:  # noqa: BLE001 - 周报失败绝不弄死守护进程
        logger.exception("周报发送失败")
        return False


def _maybe_weekly_report() -> None:
    """周报推送入口（_loop 每 30 秒调一次，内部自判周）。

    与每日槽位「先记账、后执行」同一哲学：无论发送成败都落 state，
    防止每 30 秒重试轰炸推送通道；失败详情在日志里，下周槽位自动再试。
    """
    try:
        from core.config import load_config

        now = datetime.now()
        state = load_weekly_state()
        if not weekly_due(now, state):
            return
        # 免打扰窗内安静跳过（不打 INFO，防 30 秒一条刷一整晚）：不落 state，
        # weekly_due 在窗后的 tick 仍为真 → 「错过自动补发」自然延后。跨天窗
        # （如 23:00-08:00）成立：weekly_slot_week 只在下一个周日 21:00 翻周键。
        if _quiet_now(load_config(CONFIG_PATH, auto_create=False).push):
            return
        week_key = weekly_slot_week(now)
        sent = run_weekly_report()
        save_weekly_state({
            "week": week_key,
            "slot_version": SLOT_VERSION,
            "sent_at": now.strftime("%Y-%m-%d %H:%M:%S"),
            "ok": bool(sent),
        })
    except Exception:  # noqa: BLE001 - 兜底：循环自身出问题也不许死
        logger.exception("周报流程异常（已忽略，继续运行）")


# --------------------------------------------------------------------------- #
# 执行一轮检查
# --------------------------------------------------------------------------- #


def setup_logging(console: bool = False) -> None:
    """挂一次日志 handler（守护进程常驻，不重复挂）。"""
    from core.config import LoggingConfig
    from core.logger import setup_logger

    try:
        config = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        logging_cfg = LoggingConfig.from_dict(config.get("logging"))
    except Exception:  # noqa: BLE001 - 配置坏了也要能写日志
        logging_cfg = LoggingConfig()
    setup_logger(logging_cfg, base_dir=USER_DIR, console=console)


#: 一轮检查的进程内重入门闩：调度 / 补发 / 托盘手动 / .run_now 四个线程入口都可能
#: 同时进来（一轮检查 30~90 秒，托盘按钮随时可点）。非阻塞获取——上一轮没跑完就
#: 跳过本次触发：定时槽在 _tick 里「先记账后执行」，跳过不会造成重复触发，而当轮
#: 在跑的那次本身就是完整检查（提醒决策看推送状态不看槽位）；手动触发再点一次即可。
_CHECK_GATE = threading.Lock()


def run_check(reason: str, dry_run: bool = False, quiet_push: bool = False,
              respect_cooldown: bool = False) -> int:
    """跑一轮检查，任何异常都不许冒出去。返回退出码（失败也返回非 0）。

    ``quiet_push=True``：照常查询并写历史，但抑制推送——供「日界前落盘」
    这类只为取数、不该打扰用户的班次使用。
    ``respect_cooldown``：是否吃统一冷却（2026-11-28）。定时巡查 False 豁免，
    手动/托盘/日界落盘 True。

    进程内重入保护见 _CHECK_GATE；CLI --once 是独立进程，不在此闸内。
    """
    if not _CHECK_GATE.acquire(blocking=False):
        logger.warning("上一轮检查尚未结束，本次触发跳过：%s", reason)
        return 0
    try:
        return _run_check_locked(reason, dry_run=dry_run, quiet_push=quiet_push,
                                 respect_cooldown=respect_cooldown)
    finally:
        _CHECK_GATE.release()


def _run_check_locked(
    reason: str, dry_run: bool = False, quiet_push: bool = False,
    respect_cooldown: bool = False
) -> int:
    """run_check 的实体（调用方必须已持 _CHECK_GATE）。"""
    try:
        from core.config import load_config
        from main import _apply_mihoyo_query_config, run_once
    except Exception:  # noqa: BLE001
        logger.exception("导入检查模块失败，跳过本轮")
        return 1

    try:
        config = load_config(CONFIG_PATH, auto_create=False)
    except Exception as exc:  # noqa: BLE001
        logger.error("读取 config.json 失败，本轮跳过：%s", exc)
        return 1

    # 出厂状态（provider=mock）：查出来的全是写死的演示数据。
    # 2026-10-30 实测：新机器首启补跑 20:30 那轮，mock 假数据被写进巡检历史、
    # 还编进周报推了出去（「崩坏：星穹铁道 1 天全勤」——用户根本没绑过号）。
    # 所以出厂态直接跳过：不查询、不写历史、不推送。返回 0 让补发机制把
    # 该时间点记为已处理，避免 30 秒一轮地反复触发。
    # 2026-10-31 朋友机器实证（第二轮护栏）：provider 字段可能停在 mock 而
    # 凭证已经写入（旧版升级残留/手写配置）——原门卫一刀切跳过会让这台机器
    # 永远空转（游戏概览/周报/巡检全空）。升级为看凭证事实自愈：有凭证就按
    # miyoushe 继续本轮（米游社系直连、森空岛系走回退链），大声警告；真正的
    # 出厂态（无任何凭证）维持跳过。provider 字段的持久化修正交给重新扫码。
    if (config.query.provider or "mock").strip().lower() == "mock":
        if not _has_bound_credential(config):
            logger.info("尚未绑定任何账号（provider=mock），本轮巡检跳过：不查询、不写历史、不推送")
            return 0
        logger.warning(
            "provider=mock 但启用账号已有凭证——本轮自愈为 miyoushe 继续巡检"
            "（配置字段疑似未随扫码切换，重扫码或手改 config 可消除本警告）"
        )
        config.query.provider = "miyoushe"

    logger.info("=" * 56)
    logger.info(
        "开始检查｜触发方式=%s｜时间点=%s｜下次=%s",
        reason,
        "、".join(config.check_times),
        next_run_text(config.check_times),
    )
    try:
        _apply_mihoyo_query_config(config)
        code = run_once(config, dry_run=dry_run, quiet_push=quiet_push,
                        respect_cooldown=respect_cooldown)
        logger.info("本轮结束，退出码=%d", code)
        return code
    except Exception:  # noqa: BLE001 - 断网 / 接口改版都不许弄死守护进程
        logger.exception("检查过程异常，守护进程继续运行")
        return 1


# --------------------------------------------------------------------------- #
# 主循环（跑在独立线程里，主线程留给 pystray）
# --------------------------------------------------------------------------- #


def _wait(seconds: float, stop_event: threading.Event) -> str:
    """可中断的休眠。

    返回 ``"run-now"`` = 检测到 .run_now 手动巡检标记（调用方立即跑一轮）；
    返回 ``"quiet-run"`` = 检测到 .quiet_run 关机前落盘标记（调用方跑一轮
    quiet_push 检查后**自行删旗标**——控制台端点靠旗标消失判断完成，故这里
    不能删）；返回 ``""`` = 正常到点 / stop_event 被置位 / STOP_FLAG。
    本质仍是 sleep（CPU 0），拆成 0.5 秒一片：既能马上响应"停止"，
    也能让托盘里的"立即巡检"不用干等 30 秒。
    """
    deadline = time.monotonic() + seconds
    while not stop_event.is_set():
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return ""
        if STOP_FLAG.exists():
            logger.info("检测到停止标记 %s", STOP_FLAG.name)
            # 旗标是一次性消息不是状态：读即消费，防止残留毒化后续拉起
            # （2026-11-06 实证：stop/start 并发竞态留下的 .stop 让两次
            # 新守护在首跳秒退，系统 31 分钟无守护）
            try:
                STOP_FLAG.unlink(missing_ok=True)
            except OSError:
                pass
            stop_event.set()
            return ""
        stop_event.wait(min(0.5, remaining))
        if QUIET_RUN_FLAG.exists():
            # 关机在即：优先于手动巡检（落盘完这轮再响手动也不迟）
            logger.info("收到关机前落盘请求 %s", QUIET_RUN_FLAG.name)
            return "quiet-run"
        if RUN_NOW_FLAG.exists():
            try:
                RUN_NOW_FLAG.unlink()
            except OSError as exc:
                # 删不掉就跳过本轮触发（下个 tick 再试）——照常触发的话标记残留
                # 会以「30 秒 + 一轮检查」的节奏无限重复手动巡检
                logger.warning("手动巡检标记删除失败（%s），本轮跳过等待下个 tick 重试", exc)
                continue
            logger.info("收到立即巡检请求 %s", RUN_NOW_FLAG.name)
            return "run-now"
    return ""


def _tick(stop_event: threading.Event) -> None:
    if STOP_FLAG.exists():
        logger.info("检测到停止标记，准备退出")
        try:
            STOP_FLAG.unlink(missing_ok=True)   # 读即消费（同 _wait）
        except OSError:
            pass
        stop_event.set()
        return

    check_times = read_check_times()
    if not check_times:
        logger.warning("config.json 里没有可用的 app.check_times，本轮不调度")
        return

    state = load_last_run()
    pending = pending_slots(check_times=check_times, state=state)

    # 日界前落盘（03:50，静默推送）：把当天最终状态在 04:00 之前冻进历史。
    # 排在普通班次之前——它有时间窗（Δ到 04:00），错过就再也不会有。
    dayend = pending_dayend_refresh(state=state)
    if dayend is not None:
        pending = [dayend] + pending

    if not pending:
        return

    for slot, late_seconds in pending:
        # 是不是日界前那一班：决定要不要抑制推送。
        # 用「目标时刻 == 配置的 dayend_refresh_at」判定，而不是靠位置——
        # 普通班的补发也可能排在它前面。
        is_dayend = slot.endswith(" " + read_dayend_refresh_at()) and read_dayend_refresh()
        # 先记账、后执行：即便执行途中进程被杀，也不会在下一轮重复推送
        state.setdefault("fired", {})[slot] = datetime.now().strftime("%Y-%m-%dT%H:%M:%S")
        save_last_run(state)
        if is_dayend:
            logger.info("日界前落盘班次 %s：照常查询并写历史，不推送（凌晨不打扰）", slot)
        elif abs(late_seconds) > SLOT_TOLERANCE:
            logger.info(
                "错过了时间点 %s（迟到 %.0f 分钟），现在补发一次检查",
                slot,
                late_seconds / 60.0,
            )
        else:
            logger.info("命中时间点 %s，开始检查", slot)

        label = "日界前落盘" if is_dayend else (
            f"补发 {slot}" if abs(late_seconds) > SLOT_TOLERANCE else f"定时 {slot}"
        )
        code = run_check(label, quiet_push=is_dayend)
        state = load_last_run()
        state["last_slot"] = slot
        state["last_at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        state["last_exit"] = code
        save_last_run(state)
        logger.info("时间点 %s 处理完毕（退出码 %d）", slot, code)

        if stop_event.is_set():
            return


def _check_resin_watch() -> None:
    """⭐ 回满即推 watcher：预测到点的游戏 → 触发一轮复核巡检。

    main.run_once 把体力恢复倒计时写进 logs/.resin_watch.json（每轮刷新，
    用户中途消耗体力预测自动后移）；这里每 30s 检查：预测到点（≤ now+60s，
    给复核请求本身留提前量）且今天还没推过 → run_check("体力回满复核")。

    复核走正常 run_once 全管线：重查 → 判定 → 推送/免打扰顺延都由既有
    逻辑处理；复核后 main 会重写预测（用户消耗则后移，已满则清空由
    当轮预警覆盖）。跨机制去重：当天已推过体力提醒的游戏跳过（main
    在推送成功后写 pushed 标记）。每天每游戏最多一次。
    """
    import json as _json
    from core.history import game_moment

    try:
        state = _json.loads(
            (LOGS_DIR / ".resin_watch.json").read_text(encoding="utf-8")
        )
        if not isinstance(state, dict):
            state = {}
    except (OSError, ValueError):
        return

    today = game_moment().strftime("%Y-%m-%d")
    pushed = state.get("pushed") or {}
    now = datetime.now()
    horizon = now + timedelta(seconds=60)   # 复核请求本身的提前量
    due: List[str] = []
    for game, info in sorted((state.get("predictions") or {}).items()):
        if str(pushed.get(game) or "") == today:
            continue   # 今天已经推过体力提醒（预警或回满），跨机制去重
        if not isinstance(info, dict):
            continue
        try:
            full_at = datetime.fromisoformat(str(info.get("full_at")))
        except ValueError:
            continue
        if full_at <= horizon:
            due.append(game)
    if not due:
        return

    logger.info("体力回满预测到点：%s → 触发复核巡检", "、".join(due))
    run_check("体力回满复核")
    # 复核的 run_once 已重写预测；这里把触发的旧条目清掉防重复触发
    try:
        state = _json.loads(
            (LOGS_DIR / ".resin_watch.json").read_text(encoding="utf-8")
        )
        if isinstance(state, dict):
            predictions = state.get("predictions")
            if isinstance(predictions, dict):
                for game in due:
                    predictions.pop(game, None)
                (LOGS_DIR / ".resin_watch.json").write_text(
                    _json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8"
                )
    except (OSError, ValueError):
        pass  # 清理失败也不致命：pushed 标记仍挡重复推送


def _bg_refresh_tick() -> None:
    """后台静默刷新（2026-11-13 用户拍板）：按游戏族间隔自动更新实时面板。

    米游社/库街区 60 分钟（现役项目 1-2h 惯例）、森空岛 180 分钟（无先例
    档位+自停护栏：任一查询失败该族冷却 6 小时）。只刷实时缓存，不写巡检
    历史、不推送；经 login_ui 的 /api/live?refresh=1&family=——风控冷却/
    启用过滤/缓存合并写全复用（单写者纪律）。调用失败静默跳过，不轰炸。
    """
    import random as _random
    import urllib.request as _uq

    from core.config import (load_config, MIHOYO_GAMES, KURO_GAMES,
                             SKLAND_GAMES, BG_REFRESH_INTERVALS)

    try:
        config = load_config(CONFIG_PATH)
    except Exception:  # noqa: BLE001 - 配置读不出本 tick 直接跳过
        return
    if not config.bg_refresh_enabled:
        return
    enabled = {acc.game for acc in config.enabled_accounts}

    # 巡检邻域（±3 分钟）不刷新：定时轮马上就会全量查，别双打接口
    now = datetime.now()
    now_min = now.hour * 60 + now.minute
    for t in config.check_times:
        try:
            a, b = str(t).split(":")[:2]
            t_min = int(a) * 60 + int(b)
        except (ValueError, IndexError):
            continue
        if abs(now_min - t_min) <= 3:
            return

    state = _bg_state_read()
    last_map = dict(state.get("last") or {})
    skland_cooldown = float((state.get("cooldown_until") or {}).get("skland") or 0)
    # 每款游戏的有效档位：覆盖项（用户单独设的开关/间隔）优先，未覆盖用游戏族默认
    fam_of: Dict[str, str] = {}
    for fam, gl in {"mihoyo": MIHOYO_GAMES, "kuro": KURO_GAMES,
                    "skland": SKLAND_GAMES}.items():
        for gid in gl:
            fam_of[gid] = fam
    overrides = config.bg_refresh_overrides or {}
    due: List[str] = []
    for gid in sorted(enabled):
        fam = fam_of.get(gid)
        if not fam:
            continue
        ov = overrides.get(gid) or {}
        if ov.get("enabled") is False:
            continue   # 用户单独关掉这款的后台刷新
        interval = int(ov.get("interval") or BG_REFRESH_INTERVALS.get(fam, 60)) * 60
        if fam == "skland" and now.timestamp() < skland_cooldown:
            continue   # 自停护栏期内，森空岛系整族跳过
        # 抖动 0~5 分钟打散整点规律性（社区共识：固定节奏喂风控模型）
        due_limit = float(last_map.get(gid) or 0) + interval + _random.randint(0, 300)
        if now.timestamp() < due_limit:
            continue
        due.append(gid)
    if not due:
        return
    failed: Optional[set] = set()
    try:
        ok_resp, failed = _bg_refresh_call(due)
        logger.info("后台刷新：已更新 %s（响应 ok=%s）", "、".join(due), ok_resp)
    except Exception as exc:  # noqa: BLE001 - 控制台没起/网络抖动都算跳过
        logger.debug("后台刷新未完成（下个间隔再试）：%s", exc)
    # 调用即记账（成败都 stamp 本轮 due 游戏；失败的森空岛游戏走族冷却）
    for gid in due:
        last_map[gid] = now.timestamp()
    if failed and any(fam_of.get(g) == "skland" for g in failed):
        state.setdefault("cooldown_until", {})["skland"] = now.timestamp() + 6 * 3600
        logger.warning("后台刷新：森空岛系查询失败，该族冷却 6 小时（护栏自动停）")
    state["last"] = last_map
    _bg_state_write(state)


def _bg_refresh_call(games: List[str]):
    """调 login_ui 点名刷新（风控/过滤/合并写全复用单写者）。

    返回 (响应 ok, 查询失败的游戏 id 集合)——后者供森空岛自停护栏判断。"""
    import urllib.request as _uq

    req = _uq.Request(f"{CONSOLE_URL}api/live?refresh=1&games={','.join(games)}")
    with _uq.urlopen(req, timeout=150) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    games_out = data.get("games") or []
    failed = {str(g.get("game")) for g in games_out
              if isinstance(g, dict) and not g.get("ok")}
    return bool(data.get("ok")), failed


def _bg_state_path() -> Path:
    return Path(USER_DIR) / "data" / "bg_refresh_state.json"


def _bg_state_read() -> Dict[str, Any]:
    try:
        data = json.loads(_bg_state_path().read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return data
    except Exception:  # noqa: BLE001 - 不存在/损坏 = 空账本（首次运行即触发首轮）
        pass
    return {"last": {}, "cooldown_until": {}}


def _bg_state_write(state: Dict[str, Any]) -> None:
    path = _bg_state_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
    except OSError as exc:
        logger.debug("[bg_refresh] 状态写盘失败（忽略）：%s", exc)


def _check_manual_dailies() -> None:
    """手动打卡·独立时刻提醒（2026-11-12）：到点即推、当日一次、做完跳过。

    只早不迟：第一个越过目标的 tick 落地（最迟≈轮询周期）；daemon 停机
    跨过目标的，下次 tick 当场补发（fired 账本按 04:00 日界隔离，跨日自动
    重置）。推送未成功不记账，下个 tick 重试——与活动提醒记账同哲学。
    """
    from core.config import load_config
    from core import dailies

    config = load_config(CONFIG_PATH)
    # 免打扰窗内安静跳过（不打 INFO）：不推、不写 mark_fired——
    # standalone_due 触发窗=[目标-30s, +∞)，不记账就每 tick 重触发，
    # 窗结束后第一个 tick 自然补推（与「只早不迟+迟到走补发」同哲学）
    if _quiet_now(config.push):
        return
    items = [dict(id=d.id, name=d.name, mode=d.mode, time=d.time,
                  times=list(getattr(d, "times", [])),   # 多时刻（2026-11-25）：standalone 一天多次提醒
                  reset=d.reset, template=d.template, enabled=d.enabled,
                  days=list(d.days))
             for d in config.custom_dailies
             if d.enabled and d.mode == "standalone"]
    if not items:
        return
    for it in dailies.standalone_due(items, USER_DIR):
        body = dailies.render_message(it, done=False)   # 到期必未完成（已勾项被过滤）
        try:
            from core.notifier import build_notifiers, push_all

            notifiers = build_notifiers(config.push)
            results = push_all(
                notifiers, dailies.STANDALONE_TITLE, body, dry_run=False
            ) if notifiers else []
            # toast 是页内本地镜像（恒 ok=True），不算「真的发出去」；远程渠道
            # 里 skipped（未配置 Key 等）的也没真正尝试过——全部 skipped = 只配
            # 页内通知的用户，退回任一成功判定；有真尝试且全挂才重试
            attempts = [r for r in results
                        if r.channel != "toast" and not getattr(r, "skipped", False)]
            pushed = (any(r.ok for r in attempts) if attempts
                      else any(r.ok for r in results))
            if pushed:
                dailies.mark_fired(it, USER_DIR)
                logger.info("手动打卡独立提醒已推：%s（%s）", it["name"], it["time"])
            else:
                logger.warning("手动打卡推送未成功（下个 tick 重试）：%s", it["name"])
        except Exception as exc:  # noqa: BLE001
            logger.warning("手动打卡推送异常（下个 tick 重试）：%s", exc)


def _check_weekly_reminder() -> None:
    """周常统一提醒（#2 2026-11-27）：到点推一句「该清周常了」，无游戏数据依赖。
    默认关闭；独立多时间点、独立 state 键；免打扰窗内跳过不落 state（窗后补发）。
    """
    from core.config import load_config

    config = load_config(CONFIG_PATH)
    if not getattr(config, "weekly_reminder_enabled", False):
        return
    times = list(getattr(config, "weekly_reminder_times", []) or [])
    if not times:
        return
    if _quiet_now(config.push):
        return
    state = load_weekly_reminder_state()
    due = weekly_reminder_due(
        datetime.now(), times, state, SLOT_TOLERANCE,
        read_catch_up_minutes() if config.catch_up_enabled else 0)
    if not due:
        return
    try:
        from core.notifier import build_notifiers, push_all

        notifiers = build_notifiers(config.push)
        results = push_all(notifiers, "周常提醒", weekly_body(), dry_run=False) if notifiers else []
        attempts = [r for r in results
                    if r.channel != "toast" and not getattr(r, "skipped", False)]
        pushed = (any(r.ok for r in attempts) if attempts
                  else any(r.ok for r in results))
        if pushed:
            for slot, _ in due:
                state.setdefault("fired", {})[slot] = datetime.now().strftime("%Y-%m-%dT%H:%M:%S")
            save_weekly_reminder_state(state)
            logger.info("周常统一提醒已推（%d 个时间点）", len(due))
        else:
            logger.warning("周常提醒推送未成功（下个 tick 重试）")
    except Exception as exc:  # noqa: BLE001
        logger.warning("周常提醒推送异常（下个 tick 重试）：%s", exc)


def _loop(stop_event: threading.Event) -> None:
    logger.info("轮询线程已启动，间隔 %d 秒", TICK_SECONDS)
    while not stop_event.is_set():
        try:
            _tick(stop_event)
        except Exception:  # noqa: BLE001 - 兜底：循环自身出问题也不许死
            logger.exception("轮询异常（已忽略，继续运行）")
        write_heartbeat()
        _maybe_weekly_report()   # 周日 21:00 后的周度推送（常开，错过自动补发）
        try:
            from core.snapshots import snapshot_daily

            snapshot_daily(USER_DIR)   # 数据快照（#6②）：跨日触发拍一次（幂等）
        except Exception:  # noqa: BLE001 - 快照炸了不许弄死轮询线程
            logger.exception("数据快照异常（已忽略，继续运行）")
        try:
            _check_manual_dailies()   # 手动打卡独立时刻提醒（只早不迟）
        except Exception:  # noqa: BLE001 - 打卡炸了不许弄死轮询线程
            logger.exception("手动打卡独立提醒异常（已忽略，继续运行）")
        try:
            _check_weekly_reminder()   # 周常统一提醒（#2，默认关闭、独立时间点）
        except Exception:  # noqa: BLE001 - 周常提醒炸了不许弄死轮询线程
            logger.exception("周常统一提醒异常（已忽略，继续运行）")
        # ponytail: 2026-11-28 移除「体力回满复核」——它在预测到点时绕过
        #   /api/live 的 90s 护栏全量重查，与巡查撞车形成高频查询，有风控隐患。
        #   溢出提醒退化为「巡查/实时查询顺带看到 ≥ 阈值就推」（方向1，用户拍板）。
        #   _check_resin_watch 函数体保留但不再被调用（上限：确认无旧测试依赖后
        #   可连同 main 的 _record_resin_watch / .resin_watch.json 一起删除）。
        try:
            _bg_refresh_tick()   # 后台静默刷新（按游戏族间隔，总开关在定时页）
        except Exception:  # noqa: BLE001 - 刷新炸了不许弄死轮询线程
            logger.exception("后台静默刷新异常（已忽略，继续运行）")
        signal = _wait(TICK_SECONDS, stop_event)
        if signal == "quiet-run":
            # 关机前落盘：照常查询并写历史、不推送；旗标在检查完成后删除，
            # 控制台的 /api/daemon/quiet-run 靠旗标消失判断落盘完成
            try:
                run_check("关机前落盘", quiet_push=True, respect_cooldown=True)
            finally:
                try:
                    QUIET_RUN_FLAG.unlink(missing_ok=True)
                except OSError:
                    pass   # 删不掉顶多让下次启动多发一轮静默检查，无实害
        elif signal:
            run_check("手动", respect_cooldown=True)
    logger.info("轮询线程已退出")


# --------------------------------------------------------------------------- #
# 托盘
# --------------------------------------------------------------------------- #


def _tray_image():
    """画一个 64x64 的图标（不依赖外部图片文件）。"""
    from PIL import Image, ImageDraw

    size = 64
    image = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle([2, 2, 61, 61], radius=15, fill=(37, 99, 235, 255))
    draw.line([(16, 34), (27, 46), (48, 19)], fill=(255, 255, 255, 255), width=7,
              joint="curve")
    return image


def _console_running() -> bool:
    with _socket.socket(_socket.AF_INET, _socket.SOCK_STREAM) as probe:
        probe.settimeout(0.5)
        return probe.connect_ex(("127.0.0.1", CONSOLE_PORT)) == 0


def _open_console() -> None:
    """托盘「打开控制台」：优先拉起桌面窗口（app.py），失败才退回浏览器。

    以前是起 login_ui.py + 开浏览器；现在双击/托盘都统一到独立窗口，
    免得用户每次还要在浏览器里找标签页。
    """
    try:
        desktop = BASE_DIR / "app.py"
        if desktop.exists():
            logger.info("拉起桌面控制台 app.py")
            spawn([str(pythonw_exe()), str(desktop)], gui=True)
            return

        if not _console_running():
            logger.info("桌面入口不存在，退回拉起 login_ui.py")
            spawn([str(pythonw_exe()), str(BASE_DIR / "login_ui.py")])
            time.sleep(2.0)
        import webbrowser

        webbrowser.open(CONSOLE_URL)
    except Exception:  # noqa: BLE001
        logger.exception("打开控制台失败")


def _run_tray(stop_event: threading.Event, on_ready: Any = None) -> None:
    """阻塞在 pystray 的消息循环里（必须在主线程调用）。

    ``on_ready(icon)`` 在进入循环前回调，用于把 icon 交给监视线程——
    否则 stop_event 被置位时主线程仍卡在 icon.run() 里，进程退不掉。
    """
    import pystray

    def on_open(icon: Any, item: Any) -> None:  # noqa: ARG001
        threading.Thread(target=_open_console, daemon=True).start()

    def on_run(icon: Any, item: Any) -> None:  # noqa: ARG001
        threading.Thread(
            target=lambda: run_check("托盘手动触发", respect_cooldown=True), name="manual-run", daemon=True
        ).start()

    def on_quit(icon: Any, item: Any) -> None:  # noqa: ARG001
        logger.info("托盘选择了退出")
        stop_event.set()
        icon.stop()

    menu = pystray.Menu(
        pystray.MenuItem("打开控制台", on_open, default=True),
        pystray.MenuItem("立即执行一次", on_run),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("退出程序", on_quit),
    )
    icon = pystray.Icon("hopon", _tray_image(), "HopOn · 日常巡查", menu)
    logger.info("托盘图标已创建")
    if on_ready is not None:
        on_ready(icon)
    icon.run()


# --------------------------------------------------------------------------- #
# 进程控制（网页「启动 / 停止」按钮走这里）
# --------------------------------------------------------------------------- #


def pythonw_exe() -> Path:
    """优先用 pythonw.exe：无控制台窗口，双击/后台拉起都不闪黑框。"""
    exe = Path(sys.executable)
    candidate = exe.with_name("pythonw.exe")
    return candidate if candidate.exists() else exe


def spawn(args: List[str], *, gui: bool = False) -> subprocess.Popen:
    """脱离父进程地拉起一个后台进程。

    ``gui=True`` 用于有窗口的程序（app.py）：**不能**带 ``CREATE_NO_WINDOW``。
    那个标志会往 STARTUPINFO 里塞 ``SW_HIDE``，导致 GUI 的首个窗口被隐藏 ——
    表现为进程起来了、端口也在听，但屏幕上看不到窗口（实测踩过）。
    """
    flags = 0
    if os.name == "nt":
        flags = _DETACHED_PROCESS | _CREATE_NEW_PROCESS_GROUP
        if not gui:
            flags |= _CREATE_NO_WINDOW
    return subprocess.Popen(
        args,
        cwd=str(BASE_DIR),
        creationflags=flags,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        close_fds=True,
    )


def start_daemon() -> Dict[str, Any]:
    current = status()
    if current["running"]:
        return {
            "ok": True,
            "already": True,
            "pid": current["pid"],
            "message": f"守护进程已在运行（PID {current['pid']}）",
        }

    # 心跳超时 ≠ 进程没了：一轮慢检查（活动缓存首拉 + 五游戏查询，最坏两分钟上下）
    # 就能让 status() 显示未运行。此时清状态拉新的会造出双守护进程（同槽位双推送、
    # 旧实例从此 UI 停不掉）——先验旧 pid 指向的进程是否真活着，活着就拒绝拉起。
    old_pid = current.get("pid")
    if old_pid and pid_alive(old_pid):
        return {
            "ok": False,
            "message": (
                f"检测到守护进程仍在运行（PID {old_pid}，心跳超时可能只是检查耗时长），"
                "已拒绝重复拉起；确认卡死请先在托盘退出或稍后再试"
            ),
        }

    # 清掉上次异常退出留下的 pid / 心跳，避免误判
    clear_state()
    try:
        # 拉起「与当前 daemon 模块同源」的脚本：engine 发行版=engine\daemon.py，
        # 脚本模式=仓库根 daemon.py。不能写 BASE_DIR/daemon.py —— BASE_DIR 是
        # 数据根，纯发行版的根目录没有 .py（2026-11-05 锚点分离）。
        proc = spawn([str(pythonw_exe()), str(Path(__file__).resolve())])
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "message": f"拉起失败：{exc}"}

    for _ in range(24):  # 最多等 6 秒
        time.sleep(0.25)
        current = status()
        if current["running"]:
            return {
                "ok": True,
                "pid": current["pid"],
                "message": f"守护进程已启动（PID {current['pid']}）",
            }
        if proc.poll() is not None:
            return {
                "ok": False,
                "message": (
                    f"守护进程启动后立即退出（code={proc.returncode}），"
                    "请查看 logs/dailycheck.log"
                ),
            }

    return {"ok": False, "message": "已拉起，但 6 秒内没有心跳，请稍后刷新状态"}


def stop_daemon(timeout: float = 8.0) -> Dict[str, Any]:
    """先温和退出，超时再强杀。返回结果里带 forced 标记。"""
    pid = read_pid()
    if not pid or not pid_alive(pid):
        clear_state()
        return {"ok": True, "already": True, "message": "守护进程未在运行"}

    ensure_dirs()
    try:
        STOP_FLAG.write_text(
            datetime.now().strftime("%Y-%m-%d %H:%M:%S") + "\n", encoding="utf-8"
        )
    except OSError:
        logger.warning("写停止标记失败，将直接强杀")

    deadline = time.time() + timeout
    while time.time() < deadline:
        if not pid_alive(pid):
            break
        time.sleep(0.25)

    forced = False
    if pid_alive(pid):
        logger.info("守护进程未在 %.0f 秒内退出，强制结束 PID %s", timeout, pid)
        try:
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/F"],
                capture_output=True,
                creationflags=_CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
        except Exception:  # noqa: BLE001
            logger.exception("taskkill 调用失败")
        forced = True
        for _ in range(25):
            if not pid_alive(pid):
                break
            time.sleep(0.2)

    alive = pid_alive(pid)
    clear_state()
    if alive:
        return {
            "ok": False,
            "pid": pid,
            "message": f"无法结束 PID {pid}，请在任务管理器里手动结束后重试",
        }
    return {
        "ok": True,
        "pid": pid,
        "forced": forced,
        "message": "已强制结束（来不及正常退出）" if forced else "已停止，内存已释放",
    }


# --------------------------------------------------------------------------- #
# 入口
# --------------------------------------------------------------------------- #


def _second_instance_handoff(reason: str) -> None:
    """第二实例交接（2026-11-11 第一队列 #1）：已有守护在跑时不再静默退。

    模仿 qBittorrent「已在运行→唤起现有实例」的反馈语义：这里没有可唤起的
    原生窗口（控制台是独立进程），于是直接走与托盘「打开控制台」同一条
    _open_console 链路（控制台已在就不再拉第二份）。自启/壳拉起路径经
    start_daemon 的 already 快速通道返回，到不了这里；落到这里的只有
    脚本模式双击与直接拉起。本函数只负责留痕与反馈，绝不碰锁——锁的
    正确性仍由 try_acquire 独立保证。
    """
    try:
        pid = int((read_pid_info() or {}).get("pid") or 0)
    except (TypeError, ValueError):
        pid = 0
    alive = pid > 0 and pid_alive(pid)
    if alive and not _console_running():
        logger.info("第二实例交接：%s（PID %s）——拉起控制台后退出", reason, pid)
        _open_console()
        return
    if alive:
        logger.info(
            "第二实例交接：%s（PID %s）——控制台已在运行，本次直接退出", reason, pid
        )
        return
    logger.warning(
        "第二实例交接：%s，但 PID %s 已无对应进程（疑似锁残留），本次直接退出",
        reason,
        pid,
    )


def run_daemon(use_tray: bool = True) -> int:
    ensure_dirs()
    # 日志先于锁判定：第二实例交接必须发生在 setup_logging 之后才能留痕——
    # 原先日志在锁后才初始化，静默退的分支在日志里什么都没留下。
    setup_logging(console=not use_tray)
    # 单实例终极防线：对 daemon.lock 取非阻塞排它锁并持有到进程死亡——
    # 内核保证被杀时自动释放，不存在陈旧锁（2026-10-31 审计：原「status 检查 →
    # clear_state → write_pid」两步之间存在 TOCTOU，并发拉起可双实例同槽位双推送）。
    # pid/心跳检查保留为 UX 快速通道，正确性以这把锁为准。
    from core.ipc_lock import try_acquire

    daemon_lock_fd = try_acquire(str(USER_DIR / "logs" / "daemon.lock"))
    if daemon_lock_fd is None:
        _second_instance_handoff("daemon.lock 被其它进程持有")
        return 0
    current = status()
    if current["running"]:
        _second_instance_handoff(f"守护进程已在运行（PID {current['pid']}）")
        return 0

    clear_state()
    write_pid()

    # 数据自愈·启动校验（2026-11-11 #6）：主数据 JSON 损坏 → 最新快照回填。
    # 放在班次调度前：恢复完的文件供本轮巡检正常读写；失败绝不挡启动。
    try:
        from core.snapshots import validate_and_recover

        for _item in (validate_and_recover(USER_DIR).get("recovered") or []):
            logger.warning(
                "数据自愈：%s 损坏，已从快照 %s 回填", _item["file"], _item["from"])
    except Exception as _exc:  # noqa: BLE001
        logger.warning("启动数据校验失败（忽略继续）：%s", _exc)

    logger.info("=" * 56)
    logger.info("守护进程启动｜PID=%s｜间隔=%ds", os.getpid(), TICK_SECONDS)
    # 模块级自愈发生在日志系统就绪前（键在位越早越好），这里把结果补记一笔
    if globals().get("_AUTOSTART_HEAL_NOTE"):
        logger.info("开机自启：%s", _AUTOSTART_HEAL_NOTE)
    logger.info("时间点：%s｜下次：%s", "、".join(read_check_times()) or "(未配置)",
                next_run_text() or "-")
    catch_up = read_catch_up_minutes()
    if not read_catch_up_enabled():
        logger.info("补发窗口：已被总开关关闭（catch_up_enabled = false）")
    else:
        logger.info(
            "补发窗口：%s", f"{catch_up} 分钟" if catch_up > 0 else "已关闭（错过就不再补）"
        )
    logger.info("日志：%s", LOGS_DIR / "dailycheck.log")

    stop_event = threading.Event()
    worker = threading.Thread(target=_loop, args=(stop_event,), name="check-loop",
                              daemon=True)
    worker.start()

    write_heartbeat()

    if use_tray:
        def _stop_icon_when_signalled(icon: Any) -> None:
            """监视线程：收到停止信号就收起托盘，让主线程的 icon.run() 返回。"""
            stop_event.wait()
            try:
                icon.stop()
            except Exception:  # noqa: BLE001
                logger.debug("收起托盘图标失败（忽略）", exc_info=True)

        def _hand_over(icon: Any) -> None:
            threading.Thread(
                target=_stop_icon_when_signalled,
                args=(icon,),
                name="tray-watchdog",
                daemon=True,
            ).start()

        try:
            _run_tray(stop_event, on_ready=_hand_over)
        except ImportError:
            logger.warning("未安装 pystray / Pillow，无法显示托盘，转为无界面常驻")
            use_tray = False
        except Exception:  # noqa: BLE001
            logger.exception("托盘启动失败，转为无界面常驻")
            use_tray = False
        else:
            # icon.run() 正常返回只有一种情况：用户点了"退出程序"，或监视线程收起了图标。
            # 若它意外返回却没置位 stop_event，说明托盘环境不可用 —— 不能就此退出，
            # 退回无界面常驻，否则定时提醒会悄悄消失。
            if not stop_event.is_set():
                logger.warning("托盘循环意外返回，转为无界面常驻")
                use_tray = False

    if not use_tray:
        try:
            while not stop_event.is_set():
                time.sleep(0.5)
        except KeyboardInterrupt:
            logger.info("收到 Ctrl+C")
            stop_event.set()

    stop_event.set()
    worker.join(timeout=5)
    clear_state()
    logger.info("守护进程已退出")
    return 0


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        prog="daemon.py",
        description="HopOn · 常驻守护进程（托盘 + 定时检查）",
    )
    parser.add_argument("--once", action="store_true", help="只执行一次检查后退出")
    parser.add_argument(
        "--dry-run", action="store_true", help="配合 --once：跑完整流程但不真的发推送"
    )
    parser.add_argument("--no-tray", action="store_true", help="不显示托盘，前台常驻")
    parser.add_argument("--status", action="store_true", help="打印状态 JSON")
    parser.add_argument("--start", action="store_true", help="后台拉起守护进程")
    parser.add_argument("--stop", action="store_true", help="停止守护进程")
    args = parser.parse_args(argv)

    if args.status:
        print(json.dumps(status(), ensure_ascii=False, indent=2))
        return 0

    if args.start:
        result = start_daemon()
        print(result["message"])
        return 0 if result.get("ok") else 1

    if args.stop:
        result = stop_daemon()
        print(result["message"])
        return 0 if result.get("ok") else 1

    if args.once:
        ensure_dirs()
        setup_logging(console=True)
        code = run_check("命令行 --once", dry_run=args.dry_run)
        return code

    # exe 发行版（engine 布局）托盘由 C# 壳负责，daemon 恒为 headless；
    # 脚本模式保留托盘。判据与 core.paths.app_root 一致。
    _engine_layout = Path(__file__).resolve().parent.name == "engine"
    return run_daemon(use_tray=not args.no_tray and not _engine_layout)


if __name__ == "__main__":
    sys.exit(main())
