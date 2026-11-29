#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""羁绊排行「每日采集」一键入库：harvest 目录 → 快照 JSON → POST /admin/game-rank/ingest。

背景（ADR-384 D2 修订 2026-11-22）：用户决定**先每天抓一次**，观察榜单是否每天变化。
本工具把 PC 侧三步（解码 / 组快照 / 灌库）合成一条命令，手机侧只需导出一次 harvest：

    python tools/rank_harvest_ingest.py --harvest-dir "<导出目录>" \
        [--period 2026-11-23] [--captured-at "2026-11-23T09:00:00+08:00"] \
        [--server http://127.0.0.1:8787] [--token $LOY_ADMIN_TOKEN] [--dry-run]

安全边界（服务端地址不是任意 URL）：
- 只允许 `http://` 访问**本机环回**（127.0.0.1 / localhost / ::1）；
- 非环回必须是 `https://`，且主机在 **`loyshowdown.com` / `*.loyshowdown.com`** 之内；
- 禁止 URL 携带 userinfo、query、fragment；**不跟随重定向**（防 302 跳到别处）。

实现要点：
- 解码复用 `tools/protocol`（TGCP 定界 / protobuf 池 / 宽松解析 + 尾块），**不另写一套**；
- 族系 id = 响应 `key` 的第 3 个 varint（与 Kotlin `familyOf` / `rank_dump` 同口径）；
- 同族系多次响应（末页 tail 补点会重复）→ 取**条目最多**的一条（并列取更晚时间）；
- 快照形状 = `game_rank_snapshot/v1`（与 `docs/data/game_rank_snapshot_20261122.json` 同构）；
- **只读本地文件，不写盘**：默认直接把 JSON POST 给服务端；`--dry-run` 打到 stdout 供检查。

口径（L1-019）：缺族系/空榜原样保留；不补、不猜、不丢数据（按 id 去重只针对重复响应）。

✅ 符合 L1-016（解码/族系解析与既有工具同源）、L1-019（不静默填数）。
"""

from __future__ import annotations

import argparse
import base64
import datetime as _dt
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from tools.protocol import crypto as _crypto  # noqa: E402
from tools.protocol import tgcp as _tgcp  # noqa: E402
from tools.protocol.ladder_semantics_check import field_bytes, first_varint  # noqa: E402
from tools.protocol.rank_dump import (  # noqa: E402
    DEFAULT_OPMAP,
    DEFAULT_PB,
    ProtoPool,
    _parse_lenient,
    load_opmsg,
)

MSG_RANK_LIST = 0x0492
LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1", "[::1]"}
ALLOWED_DOMAIN = "loyshowdown.com"
INGEST_PATH = "/admin/game-rank/ingest"


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """拒绝一切 3xx：POST 目标在发请求前已按白名单校验，重定向会绕过该校验。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401, ANN001
        raise urllib.error.HTTPError(req.full_url, code, f"拒绝重定向到 {newurl}", headers, fp)


def validated_ingest_url(server: str, period: str, captured_at: str) -> str:
    """把 --server 收敛成合法的 ingest URL（协议/主机/形状全部显式校验）。"""
    parts = urllib.parse.urlsplit(server.strip())
    if parts.scheme not in ("http", "https"):
        raise SystemExit(f"[错误] --server 只允许 http/https：{server}")
    if parts.username or parts.password:
        raise SystemExit("[错误] --server 不允许携带用户名/密码")
    if parts.query or parts.fragment:
        raise SystemExit("[错误] --server 不允许 query/fragment")
    host = (parts.hostname or "").lower()
    if not host:
        raise SystemExit(f"[错误] --server 缺少主机：{server}")
    loopback = host in LOOPBACK_HOSTS
    if not loopback:
        if parts.scheme != "https":
            raise SystemExit("[错误] 非本机地址必须用 https")
        if not (host == ALLOWED_DOMAIN or host.endswith("." + ALLOWED_DOMAIN)):
            raise SystemExit(
                f"[错误] 只允许本机环回或 *.{ALLOWED_DOMAIN}，收到：{host}"
            )
    port = parts.port
    if port is not None and not (1 <= port <= 65535):
        raise SystemExit("[错误] 端口非法")
    # 用校验过的片段重建 URL（不拼接原始字符串）
    netloc = host if port is None else f"{host}:{port}"
    query = urllib.parse.urlencode({"period": period, "capturedAt": captured_at})
    return f"{parts.scheme}://{netloc}{INGEST_PATH}?{query}"


def _family_of(body: bytes) -> int | None:
    """响应 body → `key`(field 2) → `field3`：族系 id。"""
    keys = field_bytes(body, 2)
    if not keys:
        return None
    return first_varint(keys[0], 3)


_DATE_PREFIX = __import__("re").compile(r"^(\d{8})_")


def _file_date(path: Path) -> str | None:
    """导出文件名前缀 YYYYMMDD（HarvestReceiver 命名）→ YYYY-MM-DD；解析不出返回 None。"""
    m = _DATE_PREFIX.match(path.name)
    if not m:
        return None
    d = m.group(1)
    return f"{d[0:4]}-{d[4:6]}-{d[6:8]}"


def collect(
    path: Path, *, pb_path: Path, opmap_path: Path, only_date: str | None = None
) -> tuple[dict, dict]:
    """扫 harvest 目录，返回 (families, stats)。families: id -> {view_count, entries, t_usec}

    `only_date` 非空时只吃文件名日期为该日（YYYY-MM-DD）的文件——**禁止把跨天采集混成一天**
    （导出帧的 t_usec 实测为 0，文件名是唯一可靠的日期标记）。
    """
    opmap = load_opmsg(opmap_path)
    pool = ProtoPool(pb_path)
    cls = pool.class_for(opmap.get(MSG_RANK_LIST, "unknown"))
    if cls is None:
        raise SystemExit("[错误] all.pb 里找不到 ZoneGetRankUserListRsp 的 schema")

    families: dict[int, dict] = {}
    stats = {"files": 0, "frames": 0, "decoded": 0, "no_family": 0, "decode_error": 0, "dupes": 0}
    files = sorted(path.glob("*.jsonl"))
    if only_date is not None:
        files = [f for f in files if _file_date(f) == only_date]
        if not files:
            raise SystemExit(f"[错误] 目录里没有 {only_date} 的帧文件（看文件名前缀）")
    for file in files:
        stats["files"] += 1
        for line in file.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            try:
                frame = json.loads(line)
            except json.JSONDecodeError:
                continue
            if int(frame.get("msg_type") or 0) != MSG_RANK_LIST:
                continue
            plain_b64 = frame.get("plain_b64") or ""
            if not plain_b64:
                continue
            stats["frames"] += 1
            try:
                plaintext = base64.b64decode(plain_b64)
            except Exception:
                continue
            _header, payload = _tgcp.parse_tgcp_header(plaintext, frame.get("dir") or "s2c")
            tail = _crypto.TRAILER_TAIL_LEN if frame.get("trailer_ok") else 0
            body = bytes(payload[: len(payload) - tail]) if tail else bytes(payload)
            family_id = _family_of(body)
            if not family_id:
                stats["no_family"] += 1
                continue
            msg, _tail, err = _parse_lenient(cls, body)
            if msg is None:
                stats["decode_error"] += 1
                print(f"[warn] 族系 {family_id} 解码失败：{err}", file=sys.stderr)
                continue
            stats["decoded"] += 1
            entries = []
            for row in msg.rank_user_list:
                info = row.user_info
                base = info.ext_data.base_data if info.HasField("ext_data") else None
                entries.append(
                    {
                        "rank": int(row.rank),
                        "info_id": str(info.info_id) if info.info_id else None,
                        "name": (base.name if base and base.name else None),
                        "level": int(base.level) if base and base.level else None,
                        "score": int(info.score),
                        "sort1": int(info.sort_field1),
                        "sort2": int(info.sort_field2),
                    }
                )
            # 秩按 rank 升序（协议一般已升序；防御式排序，不改数值）
            entries.sort(key=lambda e: e["rank"])
            candidate = {
                "view_count": int(msg.view_count),
                "entries": entries,
                "t_usec": int(frame.get("t_usec") or 0),
            }
            prev = families.get(family_id)
            if prev is not None:
                stats["dupes"] += 1
                # 取条目更全的那条（并列取更晚时间）；tail 补点的空响应不覆盖有效榜
                better = (len(candidate["entries"]), candidate["t_usec"]) > (
                    len(prev["entries"]),
                    prev["t_usec"],
                )
                if better:
                    families[family_id] = candidate
            else:
                families[family_id] = candidate
    return families, stats


def build_snapshot(families: dict) -> dict:
    out = {}
    for fid in sorted(families):
        item = families[fid]
        out[str(fid)] = {"view_count": item["view_count"], "entries": item["entries"]}
    return {
        "schema": "game_rank_snapshot/v1",
        "board": {"rank_type": 6, "rank_id": 100000, "scope": "server"},
        "family_count": len(out),
        "families": out,
    }


def post_ingest(url: str, token: str, payload: dict) -> None:
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        method="POST",
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"},
    )
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(req, timeout=180) as resp:
            body = resp.read().decode("utf-8", "replace")
            print(f"[ingest] HTTP {resp.status} {body}", file=sys.stderr)
    except urllib.error.HTTPError as e:
        print(f"[ingest] HTTP {e.code} {e.read().decode('utf-8', 'replace')}", file=sys.stderr)
        raise SystemExit(1)
    except urllib.error.URLError as e:
        print(f"[ingest] 连接失败：{e}", file=sys.stderr)
        raise SystemExit(1)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--harvest-dir", required=True, help="HarvestReceiver 导出的 *.jsonl 目录")
    ap.add_argument("--period", default=None, help="期次键（默认今天 YYYY-MM-DD）")
    ap.add_argument(
        "--captured-at", default=None, help="采集时间 RFC3339（默认现在，本地时区）"
    )
    ap.add_argument("--server", default=os.environ.get("LOY_SERVER", "http://127.0.0.1:8787"))
    ap.add_argument("--token", default=os.environ.get("LOY_ADMIN_TOKEN", ""))
    ap.add_argument("--pb", type=Path, default=DEFAULT_PB)
    ap.add_argument("--opmap", type=Path, default=DEFAULT_OPMAP)
    ap.add_argument(
        "--date",
        default=None,
        help="只吃该日期（YYYY-MM-DD，按帧文件名前缀）；省略则要求目录内只有一天",
    )
    ap.add_argument("--dry-run", action="store_true", help="只解码并把快照打到 stdout，不 POST")
    args = ap.parse_args(argv)

    root = Path(args.harvest_dir)
    if not root.is_dir():
        print(f"[错误] 目录不存在：{root}", file=sys.stderr)
        return 2

    if args.date is None:
        dates = {d for d in (_file_date(f) for f in root.glob("*.jsonl")) if d}
        if len(dates) > 1:
            raise SystemExit(
                "[错误] 目录内含多天帧（%s），请用 --date 指定其中一天，"
                "禁止把跨天采集混成同一期" % "、".join(sorted(dates))
            )
        if not dates:
            raise SystemExit(
                "[错误] 帧文件名不带 YYYYMMDD_ 前缀，无法判定采集日；请用 --date 明确指定"
            )
    families, stats = collect(
        root, pb_path=args.pb, opmap_path=args.opmap, only_date=args.date
    )
    snapshot = build_snapshot(families)
    entries = sum(len(v["entries"]) for v in families.values())
    empty = sum(1 for v in families.values() if not v["entries"])
    print(
        "[decode] 文件 %(files)d / 帧 %(frames)d / 成功 %(decoded)d / 重复响应 %(dupes)d / "
        "缺族系 %(no_family)d / 解码失败 %(decode_error)d" % stats,
        file=sys.stderr,
    )
    print(
        f"[snapshot] 族系 {len(families)} 个（空榜 {empty}）/ 条目 {entries} 条",
        file=sys.stderr,
    )
    if not families:
        print("[错误] 没有解出任何族系（检查导出目录 / msg 类型）", file=sys.stderr)
        return 1

    if args.dry_run:
        # 显式 UTF-8 字节：中文 Windows 下管道重定向会把 stdout 按 GBK 编码（实测会写坏 JSON）
        sys.stdout.buffer.write(
            (json.dumps(snapshot, ensure_ascii=False) + "\n").encode("utf-8")
        )
        sys.stdout.buffer.flush()
        return 0

    if not args.token:
        print(
            "[错误] 需要 --token 或环境变量 LOY_ADMIN_TOKEN（admin/maintainer）",
            file=sys.stderr,
        )
        return 2
    period = args.period or args.date or _dt.date.today().isoformat()
    captured_at = args.captured_at or _dt.datetime.now().astimezone().isoformat(timespec="seconds")
    url = validated_ingest_url(args.server, period, captured_at)
    post_ingest(url, args.token, snapshot)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
