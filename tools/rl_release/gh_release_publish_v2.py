# -*- coding: utf-8 -*-
"""建 GitHub Release 并上传 dist 产物（token 走 git credential，不写死）。

用法：python tools/rl_release/gh_release_publish_v2.py 2.7.3.1
"""
from __future__ import annotations

import json
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent.parent
REPO = "QianYiXi0723/HopOn"
API = "https://api.github.com"
UA = "HopOnRelease/1.0"


def token() -> str:
    out = subprocess.run(
        ["git", "credential", "fill"],
        input="protocol=https\nhost=github.com\n\n",
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    ).stdout
    for line in out.splitlines():
        if line.startswith("password="):
            return line.split("=", 1)[1].strip()
    raise SystemExit("[FATAL] 取不到 token")


def main(ver: str) -> int:
    hdr = {
        "Authorization": "token " + token(),
        "Accept": "application/vnd.github+json",
        "User-Agent": UA,
        "X-GitHub-Api-Version": "2022-11-28",
    }

    def req(method, url, data=None, headers=None):
        h = dict(hdr)
        if headers:
            h.update(headers)
        r = urllib.request.Request(url, data=data, headers=h, method=method)
        try:
            with urllib.request.urlopen(r, timeout=180) as resp:
                body = resp.read()
                return resp.status, (json.loads(body) if body else None)
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode("utf-8", "replace")

    notes_path = BASE / "tools" / "rl_release" / "notes" / f"v{ver}.md"
    notes = notes_path.read_text(encoding="utf-8") if notes_path.exists() else f"HopOn v{ver}"

    st, rel = req("GET", f"{API}/repos/{REPO}/releases/tags/v{ver}")
    if st == 200 and isinstance(rel, dict):
        print(f"[INFO] Release 已存在 id={rel['id']}")
    else:
        payload = json.dumps({"tag_name": f"v{ver}", "name": f"v{ver}", "body": notes,
                              "draft": False, "prerelease": False}).encode()
        st, rel = req("POST", f"{API}/repos/{REPO}/releases", data=payload,
                      headers={"Content-Type": "application/json"})
        if st not in (200, 201):
            print(f"[FATAL] 建 Release 失败 {st}: {rel}")
            return 1
        print(f"[OK] Release 创建 id={rel['id']}")

    upload = rel["upload_url"].split("{")[0]
    have = {a["name"] for a in rel.get("assets", [])}
    for name in (f"HopOn_v{ver}_Setup.exe", f"HopOn_v{ver}_Windows_x64.zip",
                 f"SHA256SUMS_v{ver}.txt", "SHA256SUMS.txt"):
        p = BASE / "dist" / name
        if not p.exists():
            print(f"[WARN] 缺 {name}")
            continue
        if name in have:
            print(f"[SKIP] {name} 已存在")
            continue
        data = p.read_bytes()
        url = f"{upload}?name={urllib.parse.quote(name)}"
        for attempt in range(3):
            st, body = req("POST", url, data=data,
                           headers={"Content-Type": "application/octet-stream"})
            if st in (200, 201):
                print(f"[OK] 上传 {name} ({len(data)//1024} KB)")
                break
            print(f"[RETRY {attempt+1}] {name} -> {st}")
            time.sleep(3)
        else:
            print(f"[FAIL] {name}")

    st, rel = req("GET", f"{API}/repos/{REPO}/releases/tags/v{ver}")
    if st == 200 and isinstance(rel, dict):
        print(f"\n=== 验收 draft={rel['draft']} tag={rel['tag_name']} ===")
        for a in rel.get("assets", []):
            print(f"  {a['name']:<40} {a['state']:<10} {a['size']} bytes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1] if len(sys.argv) > 1 else "2.7.3.1"))
