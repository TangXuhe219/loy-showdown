#!/usr/bin/env python3
"""观战语料工具（ADR-411 M1 · 纯安全部分）——解析 / 合并质检 / 上传。

设备控制（adt 广播/拉帧）不经本脚本：按 Mimosa 写入闸的要求，仓内代码零 subprocess，
adb 控制由操作员/Agent 终端执行（序列见 ADR-411 D2 与本文件开头示例）。

子命令：
  uin     --frames <frames.jsonl>            取 0x1316 双方 uin（剥 TGCP 头后解析）
  merge   --pc <ledger_dir> --frames <f>     双端合并质检（进程内调 analyze_spectate_merge）
  upload  --game-dir <dir> [--token T --api A --meta JSON]   打包 zip 上传 /ledger-uploads
  meta    --game-dir <dir> --uin-json '{"my_uin":..}'        生成上传 meta（调试用）

上传安全边界：仅 https + 主机白名单（loyshowdown.com）+ 禁重定向 + 拒私网/环回字面量；
Bearer 由 --token / LOY_API_TOKEN 提供（禁入库）。

adb 控制序列示例（操作员执行；harvest 构建 + 无障碍已开）：
  adb -s <A> shell am broadcast -f 0x20 -n com.loyshowdown.app/.dev.SpectateCollectReceiver \
      -a com.loyshowdown.app.dev.SPECTATE_COLLECT_START
  adb -s <B> shell am broadcast -f 0x20 -n com.loyshowdown.app/.dev.SpectateCollectReceiver \
      -a com.loyshowdown.app.dev.SPECTATE_COLLECT_TARGET --es uin <对手 uin>
  adb -s <X> exec-out run-as com.loyshowdown.app \
      cat files/battle_replay/<局目录>/frames.jsonl > <本地>.jsonl
"""

from __future__ import annotations

import argparse
import base64
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools" / "protocol"))
import analyze_spectate_merge as merge_mod  # noqa: E402
from analyze_spectate import parse_ids_1316  # noqa: E402
from analyze_spectate_android import strip_tgcp_header  # noqa: E402

GAME_RE = re.compile("^[0-9a-f]{32}$")
ALLOWED_HOSTS = frozenset({"loyshowdown.com", "www.loyshowdown.com"})
PRIVATE_HOST_RE = re.compile(
    "^(127\\.|10\\.|192\\.168\\.|169\\.254\\.|172\\.(1[6-9]|2[0-9]|3[01])\\.)"
)


def _require(cond: bool, msg: str) -> None:
    if not cond:
        raise ValueError(msg)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401
        raise urllib.error.HTTPError(req.full_url, code, "redirect blocked", headers, fp)


# ── 解析：双方 uin ───────────────────────────────────────────────────


def uins_from_frames(frames_path: Path) -> dict:
    """从 battle_replay/v1 frames.jsonl 取 0x1316 的双方 uin（剥 TGCP 头后解析）。"""
    with frames_path.open(encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue
            if row.get("msg_type") != 0x1316:
                continue
            b64 = row.get("plain_b64") or ""
            if not b64:
                continue
            raw = strip_tgcp_header(base64.b64decode(b64))
            ids = parse_ids_1316(raw)
            if ids.get("my_uin") and ids.get("enemy_uin"):
                return ids
    return {}


def cmd_uin(args) -> int:
    ids = uins_from_frames(Path(args.frames))
    if not ids:
        print("未找到可用 0x1316（帧缺/解析失败）")
        return 1
    print(json.dumps(ids, ensure_ascii=False))
    return 0


# ── 合并质检（进程内，与 analyze_spectate_merge 同实现）────────────────


def run_merge(pc_dir: Path, frames_path: Path) -> dict:
    pc_view, pc_src = merge_mod.load_pc_view(pc_dir)
    with frames_path.open("rb") as fh:
        and_view, and_src = merge_mod.load_android_view(fh)
    rep = merge_mod.merge_report(pc_view, and_view, pc_src, and_src)
    merge_mod.print_report(rep)
    return rep


def cmd_merge(args) -> int:
    rep = run_merge(Path(args.pc), Path(args.frames))
    return 0 if rep.get("ok") else 3


# ── 上传 ─────────────────────────────────────────────────────────────


def _validate_upload_url(api: str) -> str:
    parsed = urllib.parse.urlsplit(api)
    _require(parsed.scheme == "https", "api 必须是 https")
    host = (parsed.hostname or "").lower()
    _require(host in ALLOWED_HOSTS, "api 主机不在白名单")
    _require(not PRIVATE_HOST_RE.match(host), "api 指向私网/环回地址")
    _require(not parsed.port or 1 <= parsed.port <= 65535, "api 端口非法")
    return api.rstrip("/")


def build_upload_meta(game_dir: Path, extra: dict | None = None) -> dict:
    meta = dict(extra or {})
    meta.setdefault("kind", "spectate_corpus")
    meta.setdefault("source", "spectate_collect")
    meta["device_game"] = game_dir.name
    return meta


def cmd_meta(args) -> int:
    game_dir = Path(args.game_dir)
    _require(bool(GAME_RE.match(game_dir.name)), "非法局目录名")
    extra = json.loads(args.uin_json) if args.uin_json else {}
    print(json.dumps(build_upload_meta(game_dir, extra), ensure_ascii=False))
    return 0


def cmd_upload(args) -> int:
    token = args.token or os.environ.get("LOY_API_TOKEN", "")
    if not token:
        print("缺少 Bearer：--token 或 LOY_API_TOKEN")
        return 2
    api = _validate_upload_url(
        args.api or os.environ.get("LOY_API_BASE", "https://loyshowdown.com/api")
    )
    game_dir = Path(args.game_dir)
    _require(bool(GAME_RE.match(game_dir.name)), "非法局目录名")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name in ("frames.jsonl", "meta.json"):
            p = game_dir / name
            if p.exists():
                zf.write(p, arcname=name)
    meta = build_upload_meta(game_dir, json.loads(args.meta) if args.meta else {})

    boundary = "----loycorpus" + str(int(time.time()))
    body = io.BytesIO()

    def field(name: str, data: bytes, filename: str | None = None):
        body.write(("--" + boundary + "\r\n").encode())
        disp = 'form-data; name="' + name + '"'
        if filename:
            disp += '; filename="' + filename + '"'
        body.write(("Content-Disposition: " + disp + "\r\n\r\n").encode())
        body.write(data)
        body.write(b"\r\n")

    field("archive", buf.getvalue(), "corpus.zip")
    field("meta", json.dumps(meta, ensure_ascii=False).encode())
    body.write(("--" + boundary + "--\r\n").encode())

    opener = urllib.request.build_opener(_NoRedirect)
    req = urllib.request.Request(
        api + "/ledger-uploads",
        data=body.getvalue(),
        method="POST",
        headers={
            "Authorization": "Bearer " + token,
            "Content-Type": "multipart/form-data; boundary=" + boundary,
        },
    )
    try:
        with opener.open(req, timeout=60) as resp:
            print("upload ok: %s %s" % (resp.status, resp.read().decode("utf-8", errors="replace")[:300]))
        return 0
    except Exception as exc:  # 显式失败，不静默
        print("upload failed: %s" % exc)
        return 1


def main() -> int:
    ap = argparse.ArgumentParser(description="观战语料工具（解析/合并/上传）")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("uin", help="解析 frames 的双方 uin")
    p.add_argument("--frames", required=True)
    p.set_defaults(fn=cmd_uin)

    p = sub.add_parser("merge", help="双端合并质检")
    p.add_argument("--pc", required=True, help="PC 账本目录")
    p.add_argument("--frames", required=True, help="Android frames.jsonl")
    p.set_defaults(fn=cmd_merge)

    p = sub.add_parser("upload", help="上传语料 zip 到 /ledger-uploads")
    p.add_argument("--game-dir", required=True)
    p.add_argument("--token", default="")
    p.add_argument("--api", default="")
    p.add_argument("--meta", default="")
    p.set_defaults(fn=cmd_upload)

    p = sub.add_parser("meta", help="生成上传 meta")
    p.add_argument("--game-dir", required=True)
    p.add_argument("--uin-json", default="")
    p.set_defaults(fn=cmd_meta)

    args = ap.parse_args()
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
