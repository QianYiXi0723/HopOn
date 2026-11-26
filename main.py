#!/usr/bin/env python3
"""游戏每日任务未完成提醒 —— 主流程入口（第 1 阶段：mock 数据源）。

流程：加载配置 -> 逐账号查询（mock）-> 汇总判断 -> 按测试模式决定是否推送
-> 写日志 -> 按退出码退出。不签到、不改任何游戏数据，只读 + 提醒。

用法：
    python main.py --init            # 首次运行，生成 config.json
    python main.py                   # 正常检查（按配置里的 test_mode）
    python main.py --force-alert     # 临时强制推送，验证 Bark 是否通
    python main.py --force-silent    # 临时强制静默，只看日志
    python main.py --dry-run         # 跑完整流程但不真的发请求

退出码：
    0 成功（推不推送都算成功）
    1 配置错误
    2 所有账号查询失败
    3 需要推送但全部通道推送失败
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
import time
from pathlib import Path
from typing import List, Optional

# engine 发行版布局锚点修复，判据与 core.paths.app_root 一致（见彼处注释）
_BASE = Path(__file__).resolve().parent
BASE_DIR = _BASE.parent if _BASE.name == "engine" else _BASE
# sys.path 保持「代码=本脚本所在树」：engine 发行版导入 engine\ 下的模块。
if str(_BASE) not in sys.path:
    sys.path.insert(0, str(_BASE))

# 数据根与程序根分离（2026-11-05 数据外置）：config/data/logs 落
# %LOCALAPPDATA%\HopOn。ensure_layout() 幂等，顺带完成旧布局迁移。
from core.paths import ensure_layout as _ensure_layout, user_root as _user_root  # noqa: E402

try:
    _LAYOUT = _ensure_layout(allow_migrate=True)
except Exception as _exc:  # noqa: BLE001
    print("[paths] 布局初始化失败，退回程序目录：", _exc)
    _LAYOUT = {}

USER_DIR = _user_root()

from core.analyzer import build_report
from core.config import (
    TEST_MODE_FORCE_ALERT,
    TEST_MODE_FORCE_SILENT,
    AppConfig,
    ConfigError,
    create_default_config,
    load_config,
    next_check_time,
)
from core.logger import setup_logger
from core.models import GameStatus
from core.notifier import build_notifiers, in_quiet_window, push_all, should_push
from core.querier import UnknownProviderError, StaleSnapshotError, get_querier

DEFAULT_CONFIG_NAME = "config.json"


# --------------------------------------------------------------------------- #
# 小工具
# --------------------------------------------------------------------------- #


def resolve_path(raw: str) -> Path:
    """相对路径按**用户数据根**解析，保证在任意 cwd 下都能跑。

    2026-11-05 数据外置后，相对路径的语义基准从「程序目录」改为
    「数据目录」——``--config other.json`` 应该指向 %LOCALAPPDATA%\\HopOn
    下的配置文件，而不是程序安装目录里的（那里现在只有代码）。
    """
    path = Path(raw).expanduser()
    return path if path.is_absolute() else (USER_DIR / path)


def _safe_console(text: str = "") -> None:
    """控制台输出，遇到编码不支持的字符也不至于崩掉。"""
    try:
        print(text)
    except UnicodeEncodeError:
        enc = sys.stdout.encoding or "utf-8"
        print(text.encode(enc, errors="replace").decode(enc, errors="replace"))


def _print_error(text: str) -> None:
    """红色错误输出（Windows 10+ 终端支持 ANSI；不支持时退回普通输出）。"""
    try:
        print(f"\033[91m{text}\033[0m")
    except Exception:  # pragma: no cover
        _safe_console(text)


def _apply_mihoyo_query_config(config: AppConfig) -> None:
    """把 query.proxy / mihoyo_device_mode 下发给米游社访问层。

    必须在任何米游社请求之前调用：getFp 按出口 IP 签发指纹，代理若只在
    dailyNote 生效而 getFp 直连，拿到的仍是本机 IP 的黑指纹，等于没换。
    """
    from core import mihoyo_api
    from core.querier import set_mihoyo_task_scope

    mihoyo_api.set_proxy(config.query.proxy)
    mihoyo_api.set_device_mode(config.query.mihoyo_device_mode)
    set_mihoyo_task_scope(config.query.mihoyo_task_scope)


def _validate_skland_token(token: str) -> str:
    """校验登录 token 格式，返回 '' 表示通过，否则返回错误原因。

    约束来自真实接口实测（2026-10-26）：
      - `/user/oauth2/v2/grant` 的 GrantV2Req.token 有 max=128 长度校验
        （128 通过，129 起返回 `failed on the 'max' tag`）；
      - 正确 token 是 token_by_scan_code 返回的登录 token：40~100 字符、
        纯 base64 字符集、不以 eyJ 开头；
      - eyJ 开头是网页端 JWT（旧版流程误换的"长 token"），必然超长被拒。
    """
    from core.skland_api import MAX_TOKEN_LEN

    token = (token or "").strip()
    if not token:
        return "登录接口返回空 token"
    if any(ch.isspace() for ch in token):
        return f"token 中间含空白字符（长度 {len(token)}），疑似格式污染"
    if token.startswith("eyJ"):
        return (
            f"token 以 eyJ 开头（JWT，长度 {len(token)}），这是网页端 token，"
            "skland 换票接口只接受登录短 token"
        )
    if len(token) > MAX_TOKEN_LEN:
        return (
            f"token 长度 {len(token)} 超过接口上限 {MAX_TOKEN_LEN}（GrantV2Req.token max 校验），"
            "疑似取到了错误的长 token"
        )
    if len(token) < 16:
        return f"token 过短（长度 {len(token)}），不像是有效的登录 token"
    return ""


# --------------------------------------------------------------------------- #
# 子命令实现
# --------------------------------------------------------------------------- #


def cmd_login_skland(config_path: Path, game: str) -> int:
    """扫码登录鹰角通行证，把拿到的长期 Token 写回 config.json 的游戏节点。

    一次扫码：扫一次就写完本次要更新的全部游戏（game="both" 时两款一起写）。
    """
    import json

    from core.hypergryph_login import HypergryphLoginError, run_qr_login

    games = ["arknights", "endfield"] if game == "both" else [game]
    scope = "、".join(games)

    _safe_console("=" * 60)
    _safe_console(f"鹰角通行证扫码登录 -> {scope}")
    _safe_console("=" * 60)
    try:
        result = run_qr_login()
    except HypergryphLoginError as exc:
        _safe_console(f"[登录失败] {scope}：{exc}")
        return 1
    except KeyboardInterrupt:
        _safe_console("\n已中断")
        return 130

    token = (result["token"] or "").strip()
    _safe_console(f"登录成功！Token：长度 {len(token)}，前缀 {token[:10]!r}")

    # ---- 写入前的硬校验（格式不对绝不落盘） ---- #
    problem = _validate_skland_token(token)
    if problem:
        _print_error("登录接口获取 Token 异常，请检查源码：")
        _print_error(f"  - {problem}")
        _print_error(f"  - 实际长度={len(token)}，前缀={token[:16]!r}")
        _print_error("  - 已中止，未写入 config.json")
        return 1

    # ---- 语义预检：真的能过 grant 校验才写 ---- #
    from core.skland_api import verify_ark_token

    _safe_console("正在向鹰角 grant 接口验证 token 有效性...")
    check = verify_ark_token(token)
    if not check.get("ok"):
        _print_error("登录接口获取 Token 异常，请检查源码：")
        _print_error(f"  - {check.get('error')}")
        _print_error(f"  - token 长度={len(token)}，前缀={token[:16]!r}")
        _print_error("  - 已中止，未写入 config.json")
        return 1
    _safe_console("      验证通过（grant 返回 status=0）")

    # 一次扫码的结果写进本次涉及的全部游戏节点
    try:
        raw = json.loads(config_path.read_text(encoding="utf-8"))
        written: List[str] = []
        missing: List[str] = []
        for target in games:
            hit = False
            for account in raw.get("accounts", []):
                if account.get("game") == target:
                    account.setdefault("credential", {})["token"] = token
                    hit = True
                    break
            (written if hit else missing).append(target)
        if not written:
            _safe_console(f"config.json 里没有 {'、'.join(missing)} 账号节点，Token 未写入")
            return 1
        # 同上：模板的 provider=mock 会让人误以为在查真实数据，登录成功后切走。
        query_node = raw.setdefault("query", {})
        if str(query_node.get("provider", "")).strip().lower() == "mock":
            query_node["provider"] = "miyoushe"
            _safe_console("已自动把 query.provider 从 mock 切到 miyoushe（否则查的是模拟数据）")
        _atomic_write_json(config_path, raw)
        for target in written:
            # 清掉该游戏的旧 cred 缓存，强制下次用新 token 重新换取
            (USER_DIR / "logs" / f"skland_cred_{target}.json").unlink(missing_ok=True)
        _safe_console(
            f"已写入 config.json 的 {'、'.join(written)} 节点，下次运行自动生效"
        )
        if missing:
            _safe_console(f"[提示] 没有对应账号节点，未写入：{'、'.join(missing)}")
    except (OSError, ValueError) as exc:
        _print_error(f"[配置写入失败] {exc}")
        _safe_console("请手动把下面的 Token 填到 config.json 对应游戏的 credential.token：")
        _safe_console(token)
        return 1

    return 0


def cmd_login_mihoyo(config_path: Path, proxy: Optional[str] = None) -> int:
    """米游社扫码登录：手机米游社 App 扫码，自动写入 Cookie 并绑定设备。

    一次扫码把该账号的 Cookie 写入原神 / 崩铁 / 绝区零三款游戏，
    并自动把 query.mihoyo_enabled 改回 true。
    """
    import json

    from core.mihoyo_login import MiyousheLoginError, run_qr_login

    _safe_console("=" * 60)
    _safe_console("米游社扫码登录（原神 / 崩铁 / 绝区零）")
    _safe_console("=" * 60)

    # 先下发代理：扫码登录的出口 IP 应与后续查询一致，否则"登录设备"和
    # "查询设备"处在两个网络环境下，服务端仍会判定异常。
    try:
        _login_config = load_config(config_path, auto_create=False)
        if proxy is not None:
            _login_config.query.proxy = str(proxy).strip()
        setup_logger(_login_config.logging, base_dir=USER_DIR)
        _apply_mihoyo_query_config(_login_config)
    except ConfigError as exc:
        _safe_console(f"[配置错误] {exc}")
        return 1

    try:
        result = run_qr_login()
    except MiyousheLoginError as exc:
        _safe_console(f"[登录失败] {exc}")
        return 1
    except KeyboardInterrupt:
        _safe_console("\n已中断")
        return 130

    try:
        raw = json.loads(config_path.read_text(encoding="utf-8"))
        updated: List[str] = []
        for account in raw.get("accounts", []):
            if account.get("game") in ("genshin", "starrail", "zzz"):
                credential = account.setdefault("credential", {})
                credential["cookie"] = result["cookie"]
                # 清掉可能残留的旧分字段，避免覆盖整串 cookie 的正确值
                credential.pop("ltuid", None)
                credential.pop("ltoken", None)
                updated.append(str(account.get("nickname") or account.get("game")))
        if not updated:
            _safe_console("config.json 里没有米游社三款游戏的账号节点，Cookie 未写入")
            return 1

        query_node = raw.setdefault("query", {})
        query_node["mihoyo_enabled"] = True
        # 模板配置默认 provider=mock（演示数据）。既然扫码登录了真实账号，
        # 就顺手切到 miyoushe，避免"登录成功却还在看模拟数据"的假象。
        switched = False
        if str(query_node.get("provider", "")).strip().lower() == "mock":
            query_node["provider"] = "miyoushe"
            switched = True
        _atomic_write_json(config_path, raw)
    except (OSError, ValueError) as exc:
        _safe_console(f"[配置写入失败] {exc}")
        _safe_console("请手动把下面的 Cookie 填到三款游戏的 credential.cookie：")
        _safe_console(result["cookie"])
        return 1

    _safe_console(f"已写入 config.json（账号：{'、'.join(updated)}）")
    _safe_console(f"设备已绑定：device_id={result['device_id'][:8]}…（三款游戏共用）")
    _safe_console("已自动把 query.mihoyo_enabled 改回 true")
    if switched:
        _safe_console("已自动把 query.provider 从 mock 切到 miyoushe（否则查的是模拟数据）")
    _safe_console("下一步建议：python main.py --dry-run --debug 验证是否还报 5003")
    return 0


def cmd_probe_mihoyo(config_path: Path, debug: bool = False, proxy: Optional[str] = None) -> int:
    """米游社链路探针：出口 IP -> getFp -> deviceLogin/saveDevice -> dailyNote。

    专为"换代理试 IP"设计：一次跑完就能看清
      1) 代理是否真的生效（出口 IP）；
      2) 新 IP 签发的 device_fp 是什么（和旧的 38d7f191… 对比）；
      3) 设备注册是否成功；
      4) 带设备头（auto）与不带设备头（gs）两种请求各自的 retcode。
    """
    from core import mihoyo_api as m

    try:
        config = load_config(config_path, auto_create=False)
    except ConfigError as exc:
        _safe_console(f"[配置错误] {exc}")
        return 1
    if proxy is not None:
        config.query.proxy = str(proxy).strip()
    if debug:
        config.logging.level = "DEBUG"
    setup_logger(config.logging, base_dir=USER_DIR)
    _apply_mihoyo_query_config(config)

    _safe_console("=" * 66)
    _safe_console("米游社查询链路探针（只读：getFp / 设备注册 / dailyNote）")
    _safe_console("=" * 66)
    _safe_console(f"代理      ：{config.query.proxy or '直连'}")
    _safe_console(f"设备模式  ：{config.query.mihoyo_device_mode}（auto=GsCore 式 + 风控重试）")

    # 未显式配置代理时，requests 会自动沿用系统 HTTP(S)_PROXY。
    # 这时"直连"其实也走了代理，出口 IP 不变，getFp 自然还是同一个指纹。
    if not config.query.proxy:
        import os

        env_proxy = (
            os.environ.get("HTTPS_PROXY")
            or os.environ.get("https_proxy")
            or os.environ.get("HTTP_PROXY")
            or os.environ.get("http_proxy")
        )
        if env_proxy:
            _safe_console(
                f"系统代理  ：{env_proxy}（未配 query.proxy，requests 会自动沿用，"
                "出口 IP 不会变）"
            )

    # 1) 出口 IP（确认代理真的生效）
    try:
        import requests

        resp = requests.get(
            "https://api.ipify.org",
            params={"format": "json"},
            proxies=m._proxies(),
            timeout=8,
        )
        _safe_console(f"出口 IP   ：{resp.json().get('ip') or resp.text[:40]}")
    except Exception as exc:
        _safe_console(f"出口 IP   ：获取失败（{exc}）——代理可能不可用")

    accounts = [a for a in config.enabled_accounts if a.game in ("genshin", "starrail", "zzz")]
    if not accounts:
        _safe_console("没有任何启用的米游社账号（被 enabled=false 或 mihoyo_enabled=false 跳过）")
        return 1
    account = accounts[0]
    try:
        ltuid, ltoken, uid, server, cookie = m.extract_credentials(account)
    except Exception as exc:
        _safe_console(f"凭证读取失败：{exc}")
        return 1

    fields = "、".join(sorted(m.parse_cookie_string(cookie))) or "ltuid/ltoken"
    _safe_console(f"测试账号  ：{account.game_name}（uid={uid}，server={server}）")
    _safe_console(f"Cookie 字段：{fields}")
    if "cookie_token=" not in cookie:
        _safe_console(
            "提示      ：当前 Cookie 只有 ltuid/ltoken，缺少 cookie_token。"
            "GsCore 用户通常带此字段；建议跑 --login-mihoyo 重新扫码（新版会保留 v2 字段）"
        )

    # 2) getFp（按当前出口 IP 签发）
    device_id, device_fp, _ua = m._get_device_info(account.game)
    _safe_console(f"device_id ：{device_id}")
    _safe_console(f"device_fp ：{device_fp}")

    # 3) 设备注册（deviceLogin -> saveDevice）
    try:
        results = m.device_login_and_save(ltuid, ltoken, device_id, device_fp, cookie=cookie)
        login_code = (results.get("login") or {}).get("retcode")
        save_code = (results.get("save") or {}).get("retcode")
        _safe_console(f"设备注册  ：deviceLogin={login_code}，saveDevice={save_code}")
    except Exception as exc:
        _safe_console(f"设备注册  ：异常（{exc}）")

    # 4) dailyNote：生产路径（auto）+ 无设备头对照（gs）
    for mode, label in (("auto", "auto 生产路径"), ("gs", "gs 无设备头对照")):
        try:
            data = m.request_daily_note(
                game_id=account.game,
                ltuid=ltuid,
                ltoken=ltoken,
                uid=uid,
                server=server,
                cookie=cookie,
                mode=mode,
            )
            preview = "，".join(
                f"{key}={data[key]}" for key in list(data)[:4]
            )
            _safe_console(f"[{label}] ✅ retcode=0｜{preview}")
        except Exception as exc:
            _safe_console(f"[{label}] ❌ {exc}")

    _safe_console("-" * 66)
    _safe_console("如果换了代理后 device_fp 仍是 38d7f191…，说明 getFp 没走代理或该 IP 仍是出口 IP。")
    return 0


def cmd_init(config_path: Path) -> int:
    """生成默认配置，已存在则不覆盖。"""
    if config_path.exists():
        _safe_console(f"配置文件已存在，未覆盖：{config_path}")
        return 0
    create_default_config(config_path)
    _safe_console(f"已生成默认配置：{config_path}")
    _safe_console("下一步：填 push.bark.device_key（Bark App 首页那串 Key），再运行 python main.py")
    return 0


#: 凭证失效候选 retcode（数值精确匹配；集合 = 2A 任务书清单的现行口径，禁自行增删）。
#: 不能子串匹配——"retcode=-100" in msg 会把 -10003（DS 盐失效）误判成凭证失效。
_CRED_AUTH_RETCODES = frozenset({10001, -100, 1034, 5003, 10041})
_RETCODE_RE = re.compile(r"retcode=(-?\d+)")


def _atomic_write_json(path: Path, raw: dict) -> None:
    """config.json 的 CLI 写入与 login_ui.save_raw_config 同纪律：mkstemp 唯一临时名
    + os.replace 原子替换。裸 write_text 与控制台保存交错会整文件丢字段，
    写一半被杀则 config.json 成非法 JSON（daemon 调度静默瘫痪）。"""
    fd, tmp_name = tempfile.mkstemp(
        prefix=".config-", suffix=".tmp", dir=str(path.parent)
    )
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(json.dumps(raw, ensure_ascii=False, indent=2) + "\n")
        os.replace(tmp, path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def _query_account(account, provider: str) -> GameStatus:
    """查询单个账号（线程内执行，第二阶段提速的并行单元）。

    失败兜底与原串行版逐字一致：UnknownProviderError / 任意异常都只会
    变成该账号自己的 error GameStatus —— 绝不上抛、绝不影响其它账号。
    """
    import logging

    from core.mihoyo_api import (
        MiyousheAuthError,
        MiyousheNotBoundError,
        MiyousheQueryError,
    )
    from core.skland_api import SklandQueryError
    from core.kuro_api import KuroQueryError

    logger = logging.getLogger("dailycheck.main")
    try:
        querier = get_querier(account.game, provider=provider)
        logger.debug(
            "%s -> 数据源 %s（%s）",
            account.game_name, type(querier).__name__, getattr(querier, "source", "?"),
        )
        return querier.fetch(account)
    except UnknownProviderError as exc:
        logger.error("查询器不可用：%s", exc)
        return GameStatus(
            game_id=account.game,
            game_name=account.game_name,
            nickname=account.nickname,
            error=str(exc),
            cred_kind="other",
        )
    except MiyousheNotBoundError as exc:
        # 凭证有效但账号下没这款游戏的角色：不是失败，不触发凭证告警
        logger.info("%s 未创建角色：%s", account.game_name, exc)
        return GameStatus(
            game_id=account.game,
            game_name=account.game_name,
            nickname=account.nickname,
            no_account=str(exc),
        )
    except MiyousheAuthError as exc:
        logger.error("%s 凭证失效：%s", account.game_name, exc)
        return GameStatus(
            game_id=account.game,
            game_name=account.game_name,
            nickname=account.nickname,
            error=str(exc),
            cred_kind="auth",
        )
    except (MiyousheQueryError, SklandQueryError, KuroQueryError, StaleSnapshotError) as exc:
        # 预期态运维失败（风控拒绝 1034/10041、凭证问题、接口改版提示、快照
        # 过期）：单行 WARNING 不带堆栈——pythonw 下 traceback 无处可看，
        # 留在日志里只是噪音（2026-11-05 P6-6）；未知异常仍走全堆栈兜底。
        logger.warning("%s 查询失败：%s", account.game_name, exc)
        # 凭证失效判定两级（与下方兜底分支同一套规则，只是日志降级）：
        kind = getattr(exc, "cred_kind", None)
        if kind is None:
            m = _RETCODE_RE.search(str(exc))
            kind = "auth" if (m and int(m.group(1)) in _CRED_AUTH_RETCODES) else "other"
        return GameStatus(
            game_id=account.game,
            game_name=account.game_name,
            nickname=account.nickname,
            error=str(exc),
            cred_kind=kind,
        )
    except Exception as exc:  # 兜底，绝不让查询异常打断整轮
        logger.exception("%s 查询异常", account.game_name)
        # 凭证失效判定两级：
        #   1) 异常类自带 cred_kind 属性——森空岛错误文案没有 retcode= 字样，
        #      只靠正则会让方舟/终末地的凭证失效永远判不成 "auth"；
        #   2) retcode 数值精确匹配（米游社 _RetcodeError 路径）。
        # 不能子串匹配——"retcode=-100" in msg 会把 -10003（DS 盐失效）误判成凭证失效
        kind = getattr(exc, "cred_kind", None)
        if kind is None:
            m = _RETCODE_RE.search(str(exc))
            kind = "auth" if (m and int(m.group(1)) in _CRED_AUTH_RETCODES) else "other"
        return GameStatus(
            game_id=account.game,
            game_name=account.game_name,
            nickname=account.nickname,
            error=f"查询异常：{exc}",
            cred_kind=kind,
        )


def collect_statuses(config: AppConfig) -> List[GameStatus]:
    """并行遍历启用账号查询；单个账号失败不影响其它账号。

    第二阶段提速：5 个游戏的网络请求用线程池并行执行（网络密集型，
    GIL 不构成瓶颈），总耗时从"各游戏耗时之和"压到"最慢一个游戏"。
    结果按 accounts 顺序回填 —— 数据结构与顺序和原串行版完全一致。
    """
    import logging

    from concurrent.futures import ThreadPoolExecutor
    from time import monotonic

    from core.config import MIHOYO_GAMES

    logger = logging.getLogger("dailycheck.main")
    accounts = config.enabled_accounts

    # 排查"某个游戏完全没动静"的第一现场：先说清楚这一轮到底查谁、跳过了谁。
    if config.disabled_accounts:
        names = "、".join(a.game_name for a in config.disabled_accounts)
        logger.warning(
            "%d 个账号 enabled=false，本轮不查询：%s"
            "（要参与检查就把 config.json 里该账号的 enabled 改回 true）",
            len(config.disabled_accounts), names,
        )
        _safe_console(f"[已停用] {names}：enabled=false，本轮跳过")

    if not accounts:
        logger.warning("没有任何可查询的账号（accounts 全部被禁用、为空或被米游社开关跳过）")
        return []

    enabled_line = "、".join(
        f"{a.game_name}({a.game})" if a.game != a.game_name else a.game_name
        for a in accounts
    )
    logger.info("启用账号 %d 个：%s", len(accounts), enabled_line)
    _safe_console(f"启用游戏（{len(accounts)}）：{enabled_line}")
    if config.query.provider == "miyoushe" and not config.query.mihoyo_enabled:
        skipped = [a for a in accounts if a.game in MIHOYO_GAMES]
        accounts = [a for a in accounts if a.game not in MIHOYO_GAMES]
        if skipped:
            logger.warning(
                "米游社查询已在配置中禁用（query.mihoyo_enabled=false），跳过：%s",
                "、".join(a.game_name for a in skipped),
            )

    if not accounts:
        logger.warning("没有任何可查询的账号（accounts 全部被禁用、为空或被米游社开关跳过）")
        return []

    logger.info(
        "开始检查：%d 个账号，数据源=%s，测试模式=%s",
        len(accounts),
        config.query.provider,
        config.test_mode,
    )

    for index, account in enumerate(accounts, start=1):
        logger.debug(
            "[%d/%d] 准备查询 %s（game=%s，凭证字段=%s）",
            index, len(accounts), account.game_name, account.game,
            sorted((account.credential or {}).keys()),
        )

    # 并行查询：每个账号一个线程；单账号失败兜底在 _query_account 内闭合，
    # future.result() 永远拿得到 GameStatus（成功或 error 态），不会上抛。
    # 结果按提交顺序收集 —— 与 config 的账号顺序严格一致。
    started = monotonic()
    with ThreadPoolExecutor(
        max_workers=max(1, min(len(accounts), 8)), thread_name_prefix="query"
    ) as pool:
        futures = [
            pool.submit(_query_account, account, config.query.provider)
            for account in accounts
        ]
        results = [future.result() for future in futures]
    elapsed = monotonic() - started
    logger.info("并行查询完成：%d 个账号，耗时 %.1f 秒", len(results), elapsed)

    statuses: List[GameStatus] = []
    # 逐状态日志放回主线程按原顺序补发，日志叙事与串行版完全一致
    for account, status in zip(accounts, results):
        if status.ok and not status.stale and not getattr(status, "tasks", None):
            logger.warning(
                "%s 查询成功但没返回任何日常项（数据源可能改版），明细为空", status.game_name
            )

        level = logging.INFO if status.ok else logging.WARNING
        if not status.ok:
            detail = f"查询失败：{status.error}"
        elif status.no_account:
            detail = f"未创建角色：{status.no_account}"
        elif status.stale:
            detail = f"数据待更新：{status.stale}"
        elif status.finished:
            detail = "全部完成"
        else:
            detail = f"未完成 {len(status.unfinished_tasks)} 项"
        logger.log(
            level,
            "%s(%s) -> %s",
            status.game_name,
            status.display_name,
            detail,
        )
        statuses.append(status)
    return statuses


def _active_notifiers(push_cfg):
    """构建本轮可用通道：滤掉处于回压静默期的通道。静默只影响「是否发送」，
    绝不从 config.push 里删除任何通道。"""
    import logging

    from core import push_guard

    logger = logging.getLogger("dailycheck.main")
    notifiers = build_notifiers(push_cfg)
    active = [n for n in notifiers if not push_guard.is_muted(n.name)]
    if len(active) != len(notifiers):
        logger.warning("推送通道回压：%d/%d 可用", len(active), len(notifiers))
    if not notifiers:
        logger.warning("未配置任何推送通道，本轮不推送")
    return active


#: 昵称刷新的限频记账（logs/.roles_refresh，ltuid → 上次刷新的 time.time()）
_ROLES_REFRESH_TTL = 86400
_ROLES_STATE_PATH = USER_DIR / "logs" / ".roles_refresh"


def _refresh_mihoyo_nicknames(config: AppConfig, statuses: List[GameStatus]) -> None:
    """每日限频刷新米游社三款的昵称——用户在游戏里改名后自动跟上。

    门槛（全部满足才打角色列表接口）：
      - 该账号当天所有米游社查询都成功（风控冷却/查询失败的账号绝不加请求）；
      - 该 ltuid 距上次刷新 >= 24 小时（logs/.roles_refresh 记账）。
    米游社便笺接口本身不带昵称字段，这是与森空岛链路（每轮自带并回写）的
    行为差异根源；本函数用扫码同款的角色列表接口补齐。
    写回前重读 config、只动 nickname 字段再原子替换：daemon 进程没有控制台的
    进程内写锁，靠「新鲜读 + 最小改动」把与控制台保存互踩的窗口压到毫秒级。
    """
    import logging

    logger = logging.getLogger("dailycheck.main")
    from core.mihoyo_api import fetch_game_roles

    miyoushe = ("genshin", "starrail", "zzz")
    try:
        state = json.loads(_ROLES_STATE_PATH.read_text(encoding="utf-8"))
        if not isinstance(state, dict):
            state = {}
    except (OSError, ValueError):
        state = {}
    now = time.time()

    # 按账号聚合本轮查询结果（与 cred_health 同款按游戏序配对）
    buckets: dict = {}
    game_seen: dict = {}
    for status in statuses:
        if status.game_id not in miyoushe:
            continue
        same_game = [acc for acc in config.enabled_accounts if acc.game == status.game_id]
        seen = game_seen.get(status.game_id, 0)
        game_seen[status.game_id] = seen + 1
        acc = same_game[seen] if seen < len(same_game) else None
        if acc is None:
            continue
        try:
            from core.mihoyo_api import extract_credentials
            ltuid, ltoken, _uid, _server, cookie = extract_credentials(acc)
        except Exception:  # noqa: BLE001 - 森空岛/空凭证的账号不在刷新范围
            continue
        bucket = buckets.setdefault(
            str(ltuid), {"ok": True, "ltoken": ltoken, "cookie": cookie, "games": set()}
        )
        bucket["games"].add(status.game_id)
        if status.error:
            bucket["ok"] = False

    cfg_path = Path(config.config_path) if config.config_path else (USER_DIR / "config.json")
    raw = None
    changed = 0
    refreshed_any = False
    for ltuid, bucket in buckets.items():
        if not bucket["ok"]:
            continue
        last = state.get(ltuid)
        if isinstance(last, (int, float)) and (now - float(last)) < _ROLES_REFRESH_TTL:
            continue
        try:
            roles = fetch_game_roles(ltuid, bucket["ltoken"], cookie=bucket["cookie"])
        except Exception as exc:  # noqa: BLE001 - 刷新失败不影响巡检，明天再试
            logger.warning("昵称刷新跳过（角色列表获取失败）：%s", exc)
            continue
        state[ltuid] = now
        refreshed_any = True
        if raw is None:
            raw = json.loads(cfg_path.read_text(encoding="utf-8"))
        for node in raw.get("accounts", []):
            if node.get("game") not in bucket["games"]:
                continue
            cred = node.get("credential") or {}
            # 真实账号的 credential 是 cookie 形状（ltuid 藏在 cookie 里），
            # 兼容直接写 ltuid 字段的测试/手写配置
            node_ltuid = ""
            for part in str(cred.get("cookie") or "").split(";"):
                k, _, v = part.strip().partition("=")
                if k.strip().lower() == "ltuid":
                    node_ltuid = v.strip()
                    break
            if not node_ltuid:
                node_ltuid = str(cred.get("ltuid", "") or "")
            if node_ltuid != ltuid:
                continue
            new_nick = str((roles.get(node.get("game")) or {}).get("nickname") or "").strip()
            if new_nick and new_nick != node.get("nickname"):
                logger.info("%s 昵称已刷新：%s → %s", node.get("game"), node.get("nickname"), new_nick)
                node["nickname"] = new_nick
                changed += 1
    if changed:
        _atomic_write_json(cfg_path, raw)
        logger.info("昵称刷新完成：%d 处更新", changed)
    if refreshed_any:
        # 只在真的刷新过才记账：错误态/限频跳过时连空文件都不留
        try:
            _atomic_write_json(_ROLES_STATE_PATH, state)
        except OSError as exc:
            logger.warning("昵称刷新记账写入失败（明天会重试）：%s", exc)


#: 回满即推的 watch 状态（logs/.resin_watch.json）：main 写预测/标记推送，
#: daemon 的 tick 每 30s 检查一次——预测到点就触发一轮复核巡检
_RESIN_WATCH_PATH = USER_DIR / "logs" / ".resin_watch.json"
_RESIN_WATCH_TTL_HOURS = 48   # 预测超过两天没被触发就作废（数据早过期了）


def _load_resin_watch() -> Dict[str, Any]:
    try:
        state = json.loads(_RESIN_WATCH_PATH.read_text(encoding="utf-8"))
        return state if isinstance(state, dict) else {}
    except (OSError, ValueError):
        return {}


def _record_resin_watch(statuses: List[GameStatus], alert_games: set) -> None:
    """把体力回满预测写进 watch 文件（daemon tick 到点触发复核巡检）。

    只记录「有恢复倒计时且尚未到阈值」的游戏——已到阈值的走当轮预警（即时
    推送，不需要预测）。预测 = now + recover_seconds，随每轮巡检刷新：
    用户中途消耗了体力，预测自动后移，到点复核才不会误报。
    """
    from core.history import game_moment

    today = game_moment().strftime("%Y-%m-%d")
    state = _load_resin_watch()
    predictions = state.get("predictions") if isinstance(state.get("predictions"), dict) else {}
    pushed = state.get("pushed") if isinstance(state.get("pushed"), dict) else {}
    fresh: Dict[str, Any] = {}
    for status in statuses:
        gid = status.game_id
        if gid in alert_games:
            continue   # 本轮已到阈值：当轮预警即时覆盖，不需要预测
        recover = None
        for task in status.tasks:
            if getattr(task, "recover_seconds", None):
                recover = int(task.recover_seconds)
                break
        if not recover or recover <= 0:
            continue   # 已回满 / 没有恢复数据：无预测
        full_epoch = time.time() + recover
        fresh[gid] = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(full_epoch))
    # 上期预测若今天已推送过（跨机制去重），保留 pushed 标记；未推的过期清除
    kept_pushed = {k: v for k, v in pushed.items() if v == today}
    payload = {"predictions": fresh, "pushed": kept_pushed}
    if fresh:
        payload["predictions"] = fresh
    payload["pushed"] = {**kept_pushed, **{g: today for g in (state.get("pushed") or {}) if (state.get("pushed") or {}).get(g) == today}}
    _atomic_write_json(_RESIN_WATCH_PATH, payload)


def _mark_resin_pushed(games: List[str]) -> None:
    """跨机制去重：记录今天已推送过体力提醒（预警或回满）的游戏——
    watcher 今天不再为它们触发复核巡检（防双推）。"""
    from core.history import game_moment

    today = game_moment().strftime("%Y-%m-%d")
    state = _load_resin_watch()
    pushed = state.get("pushed") if isinstance(state.get("pushed"), dict) else {}
    for game in games:
        pushed[str(game)] = today
    state["pushed"] = pushed
    _atomic_write_json(_RESIN_WATCH_PATH, state)


def run_once(config: AppConfig, dry_run: bool = False, quiet_push: bool = False) -> int:
    """跑一轮完整检查：查询 -> 判断 -> 推送 -> 返回退出码。

    命令行（cmd_run）和守护进程（daemon.py）共用这一份逻辑，避免两处行为漂移。

    ``dry_run``：完全演练，不写历史、不推送。
    ``quiet_push``：**照常查询并写入历史，但抑制一切推送**（含凭证提醒）。
    用于「日界前落盘」这类只为取数、不该打扰用户的班次——凌晨 03:59 若
    真发一条「日常未完成」，会把人吵醒；而数据又必须落下，于是拆成两个开关。
    """
    import logging

    logger = logging.getLogger("dailycheck.main")

    # 1) 查询
    statuses = collect_statuses(config)

    # 1.2) 凭证健康记账：成功/失败都记；连续 >=2 次 auth 失败且 24h 内未提醒过 → 独立提醒
    #      key = "<uid>:<game_id>"（与 logs/mihoyo_binding.json 语义对齐）；
    #      米游社取不到 uid 的账号（森空岛/空凭证）退回昵称，再退回序号。
    #      账号配对按下标：collect_statuses 承诺结果按 accounts 顺序回填，
    #      同 game 多账号也各记各的账（字典按 game 折叠会互相覆盖）。
    from core import cred_health, push_guard

    cred_alerts = []
    accounts = config.enabled_accounts
    game_seen: dict = {}
    for idx, status in enumerate(statuses):
        # 按游戏匹配账号，不能按全量下标：collect_statuses 在 mihoyo 被过滤时返回的
        # statuses 比全量 accounts 短，下标会把方舟配到原神的 uid 上。同游戏多账号
        # 按「该游戏内第几次出现」对齐（collect_statuses 过滤保序，两边顺序一致）。
        same_game = [acc for acc in accounts if acc.game == status.game_id]
        seen = game_seen.get(status.game_id, 0)
        game_seen[status.game_id] = seen + 1
        account = same_game[seen] if seen < len(same_game) else None
        key = f"#{idx}:{status.game_id}"
        if account is not None:
            try:
                from core.mihoyo_api import extract_credentials

                _ltuid, _ltoken, uid, _server, _cookie = extract_credentials(account)
                key = f"{uid}:{status.game_id}"
            except Exception:  # noqa: BLE001 - 非米游社凭证取不到 uid，退回昵称兜底
                key = f"{account.nickname or '#' + str(idx)}:{status.game_id}"
        alert = cred_health.record(key, not status.error,
                                   kind=status.cred_kind or ("other" if status.error else ""))
        if alert:
            cred_alerts.append(alert)

    # 1.5) 活动缓存：每天最多真正请求一次（20 小时 TTL），失败沿用旧缓存。
    #      活动列表变化很慢，绝不跟着每轮检查去打接口。
    activity_alerts = []
    activity_start_alerts = []
    if config.activity_alert_enabled:
        try:
            from core import activities

            activities.ensure_fresh()
            # 结束推送三段梯度（2026-11-11 #9）：每档终身一次、迟过的档当场
            # 补发，取代旧「提前 N 天每日可重复」单档——每活动最多三条
            activity_alerts = activities.pending_deadline_alerts(
                tiers=config.activity_deadline_tiers
            )
            # 活动上新提醒（开始后 24h 窗口内首巡检触发，终身只推一次）
            activity_start_alerts = activities.pending_start_alerts()
            # 未勾选的游戏：其活动提醒不进推送（与「不参与巡检并推送」语义一致）
            enabled_ids = {acc.game for acc in config.enabled_accounts}
            activity_alerts = [a for a in activity_alerts if a.game_id in enabled_ids]
            activity_start_alerts = [
                a for a in activity_start_alerts if a.game_id in enabled_ids
            ]
        except Exception as exc:  # noqa: BLE001 - 活动提醒坏了也不能影响日常检查
            logger.warning("读取活动提醒失败（不影响本轮检查）：%s", exc)

    # 1.7) 手动打卡（2026-11-12）：无 API 游戏的日常并入班次推送——
    #      未完成=独立 [未完成] 行；已完成=并入 [已完成] 游戏汇总行（2026-11-13）
    manual_lines = []
    manual_finished = []
    if config.custom_dailies:
        try:
            from core import dailies

            user_dir = config.config_path.parent
            enabled_items = [
                dict(id=d.id, name=d.name, mode=d.mode, time=d.time,
                     reset=d.reset, template=d.template, enabled=d.enabled,
                     days=list(d.days))
                for d in config.custom_dailies
                if d.enabled and d.mode == "merged"   # standalone 有自己的独立时刻
            ]
            # 2026-11-13 用户裁决：未完成手动项=独立 [未完成] 行（与游戏日常
            # 同款前缀）；已完成项=并入游戏 [已完成] 汇总行，不单独成行
            manual_lines, manual_finished = dailies.merged_push_parts(
                enabled_items, user_dir)
        except Exception as exc:  # noqa: BLE001 - 手动打卡坏了不影响本轮检查
            logger.warning("读取手动打卡失败（不影响本轮检查）：%s", exc)

    # 1.8) 周常统一提醒随日常推送带一句（#2 2026-11-27）：每天一次，
    #      撞独立时间点则跳过（独立点已推完整一句，避免同刻双推）。默认关闭。
    weekly_line = False
    # quiet_push（03:50 日界前落盘）不推任何消息——绝不烧掉当天的日常 token，
    # 否则真正会推送的 08:30/20:30 轮次再也带不上这句（review 2026-11-27 修）
    if getattr(config, "weekly_reminder_enabled", False) and not quiet_push:
        try:
            from datetime import datetime as _dt
            from pathlib import Path as _Path
            from daemon import load_weekly_reminder_state, save_weekly_reminder_state

            now_dt = _dt.now()
            today = now_dt.strftime("%Y-%m-%d")
            now_hm = f"{now_dt.hour:02d}:{now_dt.minute:02d}"
            daily_key = "weekly|daily|" + today
            wstate = load_weekly_reminder_state()
            fired = wstate.setdefault("fired", {})
            # 撞点前瞻：本次日常时刻若与任一独立点同刻，让独立点去推、日常跳过。
            # 不能只读已 fired 的 state——_loop 里 _tick（日常）先于 _check_weekly_reminder
            # （独立点）执行，同刻时独立点还没写 state，只读 state 会双推。
            collide_with_times = now_hm in [
                str(t).strip() for t in getattr(config, "weekly_reminder_times", []) or []]
            collided = collide_with_times or any(
                k.startswith(today + " ") and k.endswith("|weekly") for k in fired)
            if daily_key not in fired and not collided:
                weekly_line = True
                fired[daily_key] = _dt.now().strftime("%Y-%m-%dT%H:%M:%S")
                save_weekly_reminder_state(wstate)
        except Exception as exc:  # noqa: BLE001 - 周常提醒坏了不影响本轮检查
            logger.warning("周常提醒随日常判定失败（不影响本轮检查）：%s", exc)

    # 2) 判断（体力溢出预警复用本轮查询结果，不额外发请求）
    report = build_report(
        statuses, config.resource_thresholds,
        activity_alerts=activity_alerts,
        activity_start_alerts=activity_start_alerts,
        manual_lines=manual_lines,
        manual_finished=manual_finished,
        weekly_line=weekly_line,
    )
    # 2.1) 体力回满预测：写进 watch 文件（daemon tick 预测到点 → 复核巡检）。
    #      必须放在 build_report 之后——第二轮实参是「本轮已到预警阈值的游戏」，
    #      那些走当轮预警即时提醒，不需要预测。2026-11-06 实证：原调用从 W2
    #      首日就误传 config，TypeError 被「忽略」兜底吞掉，预测从未写进去过，
    #      回满即推整条链一直是死的。
    if not dry_run:
        try:
            _record_resin_watch(
                statuses, {a.game_id for a in report.resource_alerts}
            )
        except Exception:  # noqa: BLE001 - 预测失败不影响巡检本身
            logger.exception("体力回满预测写入失败（忽略）")
    _safe_console(report.to_console_text())
    logger.info(
        "汇总：总数=%d 已完成=%d 未完成=%d 失败=%d 漏做任务=%d 体力预警=%d 活动提醒=%d",
        len(report.statuses),
        len(report.finished),
        len(report.unfinished),
        len(report.failed),
        report.unfinished_task_count,
        len(report.resource_alerts),
        len(report.activity_alerts),
    )
    for alert in report.resource_alerts:
        logger.info("体力预警：%s", alert.warn_line())
    for alert in report.activity_alerts:
        logger.info("活动提醒：%s", alert.warn_line())

    # 2.5) 落一份历史（dry-run 不算，免得污染统计）
    if not dry_run:
        try:
            from core import history

            history.record(report)
        except Exception as exc:  # noqa: BLE001
            # 存档失败绝不能影响主流程：日志里说一声就好
            logger.warning("写入历史记录失败（不影响本轮检查）：%s", exc)

    # 2.8) 免打扰时段（可跨零点）：窗口内推送顺延——未完成/溢出等触发条件
    #      会自然重现，时段结束后的下一轮巡检自动补推，无需持久化
    quiet_now, quiet_window = False, ""
    if getattr(config.push, "quiet_enabled", False):
        lt = time.localtime()
        quiet_window = f"{config.push.quiet_start}-{config.push.quiet_end}"
        quiet_now = in_quiet_window(
            lt.tm_hour * 60 + lt.tm_min, config.push.quiet_start, config.push.quiet_end
        )
    # quiet_push：本轮只为落盘数据，一律不推送（等价于整段处于免打扰）
    if quiet_push:
        quiet_now = True
        quiet_window = quiet_window or "日界前落盘（不打扰）"

    # 3) 推送决策
    # 「完成也推送」的平安通知只在真查到了账号时才有意义：所有游戏都被关掉
    # （statuses 空）时，0 账号的「全部完成/数据未就绪」是纯噪音，按未开启处理
    # （2026-11-11 用户问及「取消全选」场景时补的护栏）
    alert, reason = should_push(
        config.test_mode,
        report.need_alert,
        len(report.unfinished),
        always_notify=config.push.always_notify and bool(report.statuses),
        overflow_count=len(report.resource_alerts),
        activity_count=(
            len(report.activity_alerts) + len(report.activity_start_alerts)
        ),
        quiet_now=quiet_now,
        quiet_window=quiet_window,
    )
    # quiet_push 是**硬闸**，必须压在 should_push 之后：它的判断顺序里
    # force_alert（测试模式=强制提醒）排在 quiet_now 之前，会绕过免打扰——
    # 一旦用户把测试模式留在强制提醒上，凌晨 03:50 的落盘班次就会把人吵醒。
    # 这一层的语义是「本轮只为落盘」，任何理由都不该突破。
    if quiet_push:
        alert, reason = False, "日界前落盘（只写历史，任何模式都不推送）"
    logger.info("推送决策：%s（%s）", "推送" if alert else "不推送", reason)

    push_results = []
    if alert:
        notifiers = _active_notifiers(config.push)
        if not notifiers:
            logger.warning("所有推送通道均在静默期内，本轮不推送")
        else:
            title, body = report.to_push_payload()
            logger.info("推送标题：%s", title)
            push_results = push_all(notifiers, title, body, dry_run=dry_run)
            for result in push_results:
                logger.info("推送结果 %s", result)
            if not dry_run:
                for result in push_results:
                    muted = push_guard.record(result.channel, result.ok)
                    if muted:
                        logger.warning("[%s] 连续失败 5 次，已静默 6 小时", result.channel)

    # 3.3) 凭证失效提醒：独立于日常推送门槛（不受 should_push 约束）；
    #      dry-run 不真发；通道静默由 _active_notifiers 统一过滤（2B）。
    #      quiet_push 同样抑制——日界前落盘只为取数，不该半夜弹凭证告警。
    if cred_alerts and not dry_run and not quiet_push:
        notifiers = _active_notifiers(config.push)
        if not notifiers:
            logger.warning("所有推送通道均在静默期内，本轮不推送凭证提醒")
        else:
            from core.config import KNOWN_GAMES

            title = "凭证可能失效：" + "、".join(
                KNOWN_GAMES.get(a["game_id"], a["game_id"]) for a in cred_alerts)
            body = "已连续多次查询失败，请到「账号绑定」页重新扫码或更换网络。"
            logger.info("凭证失效提醒：%s", title)
            cred_results = push_all(notifiers, title, body, dry_run=dry_run)
            for result in cred_results:
                logger.info("凭证提醒推送结果 %s", result)
                muted = push_guard.record(result.channel, result.ok)
                if muted:
                    logger.warning("[%s] 连续失败 5 次，已静默 6 小时", result.channel)

    # 3.5) 活动提醒的去重记账：只有真的发出去了才记账，没发成下轮还能再试
    #      toast 是页内本地镜像（恒 ok=True）：远程渠道至少一个成功才算送达；
    #      远程里 skipped（未配置 Key 等）的也没真正尝试过——全部 skipped =
    #      只配页内通知的用户，退回任一成功判定；有真尝试且全挂才重试
    attempts = [r for r in push_results
                if r.channel != "toast" and not getattr(r, "skipped", False)]
    pushed = (any(r.ok for r in attempts) if attempts
              else any(r.ok for r in push_results))
    if alert and push_results and not dry_run and pushed:
        if report.activity_alerts:
            try:
                from core import activities

                activities.mark_tier_notified(report.activity_alerts)
            except Exception as exc:  # noqa: BLE001
                logger.warning("记录活动提醒失败（下次可能重复提醒）：%s", exc)
        if report.activity_start_alerts:
            try:
                from core import activities

                # 上新提醒的 uid 已带 :start 后缀，与结束提醒同表不同名
                activities.mark_notified(report.activity_start_alerts)
            except Exception as exc:  # noqa: BLE001
                logger.warning("记录活动上新提醒失败（下次可能重复提醒）：%s", exc)
        # 3.55) 跨机制去重：本轮体力预警已覆盖的游戏记入 watch 台账——
        #       回满即推的 watcher 今天不再为它们触发复核（防双推）
        try:
            _mark_resin_pushed([a.game_id for a in report.resource_alerts])
        except Exception:  # noqa: BLE001
            logger.exception("体力推送去重标记失败（忽略）")

    # 3.6) 昵称限频刷新：当天查询全成功的账号每 24h 顺带拉一次角色列表，
    #      游戏里改过名自动跟上（best-effort，失败只记日志）
    if not dry_run:
        try:
            _refresh_mihoyo_nicknames(config, statuses)
        except Exception:  # noqa: BLE001 - 纯锦上添花，绝不让它影响退出码
            logger.exception("昵称刷新异常（忽略）")

    # 4) 收尾 + 退出码
    if statuses and all(not status.ok for status in statuses):
        logger.error("所有账号查询失败，请检查凭证或数据源配置")
        logger.info("=" * 56)
        return 2

    if alert and push_results and not any(r.ok for r in push_results):
        if all(r.skipped for r in push_results):
            logger.warning("没有任何通道真正发出消息（配置不全或 dry-run），本次算作已提醒但未送达")
        else:
            logger.error("推送全部失败，请检查网络或 Bark 配置")
            logger.info("=" * 56)
            return 3

    logger.info("本轮检查结束")
    logger.info("=" * 56)
    return 0


def cmd_run(config_path: Path, args: argparse.Namespace) -> int:
    """主流程。"""
    import logging

    try:
        config = load_config(config_path, auto_create=False)
    except ConfigError as exc:
        _safe_console(f"[配置错误] {exc}")
        return 1

    # 命令行 --proxy 优先于配置（只影响本次运行）
    if getattr(args, "proxy", None) is not None:
        config.query.proxy = str(args.proxy).strip()

    # provider=mock（出厂模板/尚未绑定任何账号）＝内置写死的演示数据。
    # 2026-10-30 实测：新机器上这轮"检查"会把假结果写进巡检历史、编进周报
    # 推送出去。daemon 和 /api/live 都已拒绝 mock，CLI 这里同样拒绝；
    # 开发自测请显式加 --mock。
    if (config.query.provider or "mock").strip().lower() == "mock" and not getattr(
        args, "mock", False
    ):
        _safe_console(
            "[拒绝运行] provider=mock：尚未绑定任何账号，跑下去只会产生演示假数据"
            "（写进历史、编进推送）。\n"
            "  请先在「账号绑定」页扫码登录；开发自测请显式加 --mock。"
        )
        return 1

    # 命令行参数临时覆盖测试模式，不写回配置文件
    if args.force_alert:
        config.test_mode = TEST_MODE_FORCE_ALERT
    elif args.force_silent:
        config.test_mode = TEST_MODE_FORCE_SILENT

    # 调试模式：把日志级别临时提到 DEBUG（不写回配置文件）
    if args.debug:
        config.logging.level = "DEBUG"
    logger = setup_logger(config.logging, base_dir=USER_DIR)
    # 代理 / 设备模式必须在任何米游社请求之前下发（getFp 按出口 IP 签发指纹）
    _apply_mihoyo_query_config(config)
    if args.debug:
        logger.info("调试模式已开启：将输出接口原始返回（脱敏后），供核对真实数据来源")
    logger.info("=" * 56)
    logger.info("每日任务检查启动｜配置=%s", config_path.name)
    logger.info(
        "检查时间点：%s｜下次：%s",
        "、".join(config.check_times),
        next_check_time(config.check_times).strftime("%m-%d %H:%M"),
    )
    logger.info("测试模式：%s", config.test_mode_label)
    if args.dry_run:
        logger.info("dry-run 已开启：不会发起真实推送请求")

    return run_once(config, dry_run=args.dry_run)



# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="dailycheck",
        description="游戏每日任务未完成提醒（第 1 阶段：mock 数据 + Bark 推送）",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "示例：\n"
            "  python main.py --init\n"
            "  python main.py\n"
            "  python main.py --force-alert --dry-run\n"
        ),
    )
    parser.add_argument(
        "--config",
        default=DEFAULT_CONFIG_NAME,
        help=f"配置文件路径，默认 {DEFAULT_CONFIG_NAME}（相对项目根目录）",
    )
    parser.add_argument("--init", action="store_true", help="生成默认配置文件后退出")
    parser.add_argument(
        "--login-skland", nargs="?", const="both", default=None,
        choices=("arknights", "endfield", "both"),
        metavar="{arknights|endfield}",
        help="扫码登录鹰角通行证并写入 config.json。可选参数指定游戏："
             "--login-skland arknights / --login-skland endfield /"
             " 不带参数=一次扫码写入两款",
    )
    parser.add_argument(
        "--login-mihoyo", action="store_true",
        help="米游社扫码登录：手机米游社 App 扫码，自动写入三款游戏 Cookie、"
             "绑定设备指纹，并把 mihoyo_enabled 改回 true",
    )
    parser.add_argument(
        "--probe-mihoyo", action="store_true",
        help="米游社链路探针：打印出口 IP / 新签发的 device_fp / 设备注册结果，"
             "并对比带设备头与不带设备头两种请求的 retcode（换代理后先跑这个）",
    )
    parser.add_argument(
        "--proxy", default=None, metavar="URL",
        help="临时覆盖 query.proxy（如 http://127.0.0.1:7890），只对本次运行生效。"
             "换 IP 试风控时用：--probe-mihoyo --proxy http://127.0.0.1:7890",
    )
    mode_group = parser.add_mutually_exclusive_group()
    mode_group.add_argument(
        "--force-alert", action="store_true", help="临时强制提醒（覆盖配置里的 test_mode）"
    )
    mode_group.add_argument(
        "--force-silent", action="store_true", help="临时强制静默（覆盖配置里的 test_mode）"
    )
    parser.add_argument(
        "--dry-run", action="store_true", help="完整跑流程但不真正发推送请求"
    )
    parser.add_argument(
        "--mock", action="store_true",
        help="允许在 provider=mock（尚未绑定任何账号）时运行，查询走内置演示数据。"
             "仅供开发自测；出厂状态下不加这个参数会被拒绝，防止假数据进历史/推送",
    )
    parser.add_argument(
        "--debug", action="store_true",
        help="调试模式：日志级别调到 DEBUG，打印接口原始返回（已脱敏），用于排查数据来源",
    )
    return parser


def main(argv: Optional[List[str]] = None) -> int:
    # 控制台统一 UTF-8，避免 Windows GBK 终端打不出中文
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:  # pragma: no cover
                pass

    args = build_parser().parse_args(argv)
    config_path = resolve_path(args.config)

    try:
        if args.init:
            return cmd_init(config_path)
        if args.login_skland:
            return cmd_login_skland(config_path, args.login_skland)
        if args.login_mihoyo:
            return cmd_login_mihoyo(config_path, proxy=args.proxy)
        if args.probe_mihoyo:
            return cmd_probe_mihoyo(config_path, debug=args.debug, proxy=args.proxy)
        return cmd_run(config_path, args)
    except KeyboardInterrupt:
        _safe_console("\n已中断")
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
