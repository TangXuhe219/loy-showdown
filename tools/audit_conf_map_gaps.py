#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""形态 conf 映射缺口巡检 + 未识别 conf 的协议名候选提取（ADR-321 P1.5/P4）。

回答两个问题：
1. **缺口有多大**：线上公开统计里出现、但本地 `conf_form_map.json` 没有的 conf 有哪些，
   影响面多少（局数 / 账号数 / 阵容行）。
2. **这些 conf 叫什么**：客户端上传的 payload 逐槽带 `confId` + `name`（Android
   `PvpRecordUploader` 实证），把 payload 转储从 stdin 喂进来即可捞出候选名，供人工核对
   （视觉/图鉴仅作核对素材，落库必须人工确认——L1-020 第 3 档禁止自动写入）。

输入（stdin 自动识别两种形状；不接收文件路径参数 ⇒ 无路径穿越面）：
  --api          拉线上 `/api/analytics/pets`（只读公开面；仅白名单主机 + https + 拒绝重定向）
  --stdin-json   从 stdin 读 JSON：
                   · `/analytics/pets` 响应（含 `entries[]`）→ 巡检缺口
                   · payload 转储（数组，或含 `rows/battles`，元素含 `payload_json` 或 `pets[]`）
                     → 提取未识别 conf 的协议名字候选
输出：stdout 表格；`--json` 输出机器可读结果（含 `payloadNameCandidates`），便于管理端导入。
**本工具只读、不写任何文件、不写映射表**。

用法：
    python tools/audit_conf_map_gaps.py --api
    python tools/audit_conf_map_gaps.py --api --strict          # 有缺口即退出码 1（闸）
    python tools/audit_conf_map_gaps.py --print-sql             # 服务器侧导出 payload 的 SQL
    python tools/audit_conf_map_gaps.py --stdin-json < payloads.json
    curl -s "$API" | python tools/audit_conf_map_gaps.py --stdin-json

合规：✅ L1-016（映射单源）/ L1-019（缺口显性、不猜）/ L1-020（视觉不写字段）
"""
from __future__ import annotations

import argparse
import ipaddress
import json
import os
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict

HERE = os.path.dirname(os.path.realpath(__file__))
REPO = os.path.dirname(HERE)
CONF_MAP = os.path.join(REPO, "core", "battle-server", "src", "data", "conf_form_map.json")
SEED_DB = os.path.join(REPO, "assets", "seed_data", "seed_rust.db")
DEFAULT_API = "https://loyshowdown.com/api/analytics/pets?limit=500&time_range=season"
#: 允许的主机白名单（只读公开统计面；禁止内网/任意主机——SSRF 边界）
ALLOWED_HOSTS = {"loyshowdown.com", "www.loyshowdown.com"}

#: 服务器侧导出 payload 的只读 SQL（在生产机执行；`LIMIT` 按需放大）。
SQL = """
SELECT b.battle_id, b.payload_json
FROM pvp_battles b
WHERE b.server_received_at >= now() - interval '60 days'
ORDER BY b.server_received_at DESC
LIMIT 2000;
"""


def load_conf_map() -> set[int]:
    if os.path.commonpath([REPO, os.path.realpath(CONF_MAP)]) != REPO:
        raise SystemExit("映射表路径异常")
    with open(CONF_MAP, encoding="utf-8") as fp:
        doc = json.load(fp)
    return {int(e["conf"]) for e in doc["entries"]}


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """拒绝任何重定向（裸 DNS 校验挡不住 302 到内网）。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401, ANN001
        raise urllib.error.HTTPError(newurl, code, "redirect blocked", headers, fp)


def assert_public_https(url: str) -> None:
    """协议/主机/解析后 IP 三重校验（SSRF 边界）。"""
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != "https":
        raise SystemExit(f"拒绝非 https URL: {url}")
    host = (parsed.hostname or "").lower()
    if host not in ALLOWED_HOSTS:
        raise SystemExit(f"拒绝白名单外主机: {host or '<空>'}（仅允许 {sorted(ALLOWED_HOSTS)}）")
    try:
        infos = socket.getaddrinfo(host, parsed.port or 443, proto=socket.IPPROTO_TCP)
    except socket.gaierror as exc:
        raise SystemExit(f"DNS 解析失败: {host} ({exc})") from exc
    for info in infos:
        addr = ipaddress.ip_address(info[4][0])
        if addr.is_private or addr.is_loopback or addr.is_link_local or addr.is_reserved:
            raise SystemExit(f"拒绝解析到非公网地址: {host} -> {addr}")


def fetch_api(url: str) -> dict:
    assert_public_https(url)
    opener = urllib.request.build_opener(_NoRedirect())
    with opener.open(urllib.request.Request(url, method="GET"), timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def rows_of(doc) -> list:
    """payload 转储 → 行列表（数组 / {rows|battles} / 单条）。"""
    if isinstance(doc, list):
        return doc
    if isinstance(doc, dict):
        return doc.get("rows") or doc.get("battles") or [doc]
    return []


def harvest_payload_evidence(doc, unknown: set[int]) -> dict[int, dict]:
    """从 payload 转储里捞未识别 conf 的证据（只统计，不做任何推断）。

    证据面：协议名（可空）、formConfId（家族/形态编码，形如 `3802002`）、
    等级、最大生命（60 级可作物种体格指纹）、是否实际出场。这些是**人工核对的辅助**，
    不构成自动命名（L1-019/L1-020）。
    """
    names: dict[int, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    form_confs: dict[int, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    hp: dict[int, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    levels: dict[int, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    battled: dict[int, int] = defaultdict(int)
    for row in rows_of(doc):
        payload = (row.get("payload_json") or row.get("payload") or row) if isinstance(row, dict) else row
        if isinstance(payload, str):
            try:
                payload = json.loads(payload)
            except json.JSONDecodeError:
                continue
        for pet in (payload or {}).get("pets") or []:
            if not isinstance(pet, dict):
                continue
            conf = pet.get("confId") or pet.get("conf_id")
            if not isinstance(conf, int) or conf not in unknown:
                continue
            name = (pet.get("name") or "").strip()
            names[conf][name or "<无名字段>"] += 1
            fc = pet.get("formConfId") or pet.get("form_conf_id")
            if isinstance(fc, int):
                form_confs[conf][str(fc)] += 1
            hp_max = pet.get("hpMax") or pet.get("hp_max")
            level = pet.get("level")
            if isinstance(hp_max, int) and isinstance(level, int):
                hp[conf][f"lv{level}@{hp_max}"] += 1
            if isinstance(level, int):
                levels[conf][str(level)] += 1
            if pet.get("battled"):
                battled[conf] += 1
    out: dict[int, dict] = {}
    for conf in names:
        out[conf] = {
            "protocolNames": dict(names[conf]),
            "formConfIds": dict(form_confs.get(conf, {})),
            "levelHpSamples": dict(hp.get(conf, {})),
            "levels": dict(levels.get(conf, {})),
            "battled": battled.get(conf, 0),
        }
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="audit_conf_map_gaps")
    ap.add_argument("--api", action="store_true", help="拉线上 /analytics/pets（公开只读）")
    ap.add_argument("--api-url", default=DEFAULT_API)
    ap.add_argument("--stdin-json", action="store_true", help="从 stdin 读 pets 响应或 payload 转储")
    ap.add_argument("--json", action="store_true", help="输出机器可读 JSON（给管理端导入）")
    ap.add_argument("--suggest", action="store_true", help="把协议名候选对到 seed 物种，列出该物种各形态 conf")
    ap.add_argument("--strict", action="store_true", help="有缺口时退出码 1（发版闸用）")
    ap.add_argument("--print-sql", action="store_true", help="打印服务器侧导出 payload 的 SQL")
    args = ap.parse_args(argv)
    sys.stdout.reconfigure(encoding="utf-8")

    if args.print_sql:
        print(SQL.strip())
        return 0

    known = load_conf_map()
    pet_entries: list[dict] = []
    payload_doc = None
    if args.api:
        pet_entries += list(fetch_api(args.api_url).get("entries") or [])
    if args.stdin_json:
        doc = json.load(sys.stdin)
        if isinstance(doc, dict) and isinstance(doc.get("entries"), list):
            pet_entries += list(doc["entries"])
        else:
            payload_doc = doc
    if not pet_entries and payload_doc is None:
        ap.error("至少给一种输入：--api / --stdin-json")

    gaps = [e for e in pet_entries if isinstance(e.get("conf_id"), int) and e["conf_id"] not in known]
    unknown = {e["conf_id"] for e in gaps}
    candidates: dict[int, dict[str, int]] = {}
    evidence: dict[int, dict] = {}
    if payload_doc is not None:
        evidence = harvest_payload_evidence(payload_doc, unknown or set())
        candidates = {c: e["protocolNames"] for c, e in evidence.items()}

    if args.json:
        print(
            json.dumps(
                {
                    "mapSize": len(known),
                    "gaps": gaps,
                    "payloadNameCandidates": candidates,
                    "payloadEvidence": evidence,
                },
                ensure_ascii=False,
                indent=1,
            )
        )
        return 1 if (args.strict and gaps) else 0

    print(f"映射表条目 {len(known)} 个；输入宠物条目 {len(pet_entries)} 个；未覆盖 conf {len(gaps)} 个")
    for e in sorted(gaps, key=lambda x: x["conf_id"]):
        print(
            f"  conf={e['conf_id']}  局数={e.get('usage_count')}  账号数={e.get('unique_users')}"
            f"  胜率={e.get('win_rate')}  展示名={e.get('pet_name')!r}"
        )
    if payload_doc is not None:
        if candidates:
            print("--- payload 内协议名候选（人工核对用，未写入任何表）")
            for conf, names in sorted(candidates.items()):
                top = ", ".join(f"{n}×{c}" for n, c in sorted(names.items(), key=lambda kv: -kv[1]))
                print(f"  conf={conf}: {top}")
        else:
            print("--- payload 转储里未找到这些 conf 的名字（转储为空或该批帧无名字段）")
        if evidence:
            print("--- payload 内其它证据（人工核对用：家族编码 / 体格 / 是否出场）")
            for conf, e in sorted(evidence.items()):
                fam = ", ".join(f"{k}×{v}" for k, v in sorted(e["formConfIds"].items(), key=lambda kv: -kv[1]))
                hp = ", ".join(f"{k}×{v}" for k, v in sorted(e["levelHpSamples"].items(), key=lambda kv: -kv[1]))
                print(f"  conf={conf}: formConf=[{fam}] 体格=[{hp}] 出场 {e['battled']}")

    if args.suggest and candidates:
        suggestions = suggest_forms(candidates)
        print("--- 候选对表（协议名 → seed 物种 → 该物种形态 conf；仅供人工确认）")
        for conf, rows in sorted(suggestions.items()):
            if not rows:
                print(f"  conf={conf}: 协议名对不上任何物种（可能是玩家改的昵称）⇒ 需同帧小头像人工核对")
                continue
            for species, forms in rows:
                detail = ", ".join(f"{name or '<默认>'}={'未映射' if fc is None else fc}" for name, fc in forms)
                print(f"  conf={conf}: 物种「{species}」→ {detail}")

    if args.strict and gaps:
        return 1
    return 0


def suggest_forms(candidates: dict[int, dict[str, int]]) -> dict[int, list[tuple[str, list[tuple[str, int | None]]]]]:
    """协议名候选 → seed 里同名物种的形态清单（纯查表，不做相似度猜测）。"""
    import sqlite3

    if not os.path.commonpath([REPO, os.path.realpath(SEED_DB)]) == REPO:
        return {}
    conn = sqlite3.connect(SEED_DB)
    try:
        rows = conn.execute(
            "SELECT pet_name, COALESCE(form_name,''), game_pet_id FROM pet_forms "
            "ORDER BY game_pet_id NULLS LAST"
        ).fetchall()
    finally:
        conn.close()
    by_species: dict[str, list[tuple[str, int | None]]] = defaultdict(list)
    for pet, form, conf in rows:
        by_species[str(pet)].append((str(form), int(conf) if conf is not None else None))
    out: dict[int, list[tuple[str, list[tuple[str, int | None]]]]] = {}
    for conf, names in candidates.items():
        hits = [(name, by_species[name]) for name in names if name in by_species]
        out[conf] = hits
    return out


if __name__ == "__main__":
    sys.exit(main())
