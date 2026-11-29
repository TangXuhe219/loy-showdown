#!/usr/bin/env python
"""探针发现落盘与处置（RM-ARCH-007 · 防「检测了但没人管」的黑洞）。

## 为什么存在

回放闸的探针（`core/protocol-wire/src/probe_rules.rs`）只把发现 `println!` 到 stdout
——落在临时报告里，下一局就被覆盖。对照既有教训：`client_error_reports` 表没有处置
状态字段（只采集、无人处置）⇒ 采集越多越像黑洞；`diagnostic_reports` 有
pending/in_progress/closed 状态机，才谈得上闭环。

本工具补齐开发机侧的三件：
1. **落盘**：findings 进 `docs/probe/findings.jsonl`（append-only，入库可 diff）；
2. **去重**：按**机制指纹**（探针名 + 分类 + 涉及的技能/规则签名）聚合，不是按帧号
   ——同一缺陷打十局只算一条，`seen_count` 累加；
3. **可处置**：状态机 `open → triaged → fixed / wontfix`，`--check` 对超期 open 报错
   （老化告警），避免「登记完就忘」。

## 用法

    # 1) 吃一份回放闸报告（stdin 或 --report <path>；探针节点自动定位）
    python tools/probe/ingest.py --report _tmp_corpus/gate_report.json

    # 2) 看当前未处置清单（按分类/机制聚合，含首次/最近出现与局数）
    python tools/probe/ingest.py --report-list

    # 3) 处置（人工判定后）
    python tools/probe/ingest.py --set-status <fp> triaged --note "确认是减耗修正场，归 DBT-ENGINE-0xx"
    python tools/probe/ingest.py --set-status <fp> fixed --note "ADR-3xx 修复，commit abc123"

    # 4) 老化闸（挂 checkpoint / CI）：open 超过 --max-age-days 即非零退出
    python tools/probe/ingest.py --check --max-age-days 14

## 口径（L1-019 不静默）

- `probe_inconclusive` **照样落盘**：它是「协议不可判」的事实，未来有了修正场数据源要
  回头处理——不落盘等于永久丢弃。
- 指纹不含 `seq` / 时间 / 局 id：换局重复出现应聚合同一条，而不是制造新条目。
- 状态变更 append 事件行（不改历史行），`--report-list` 取每指纹最新事件。
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
LEDGER = REPO / "docs" / "probe" / "findings.jsonl"

CLASSIFICATIONS = (
    "engine_rule_violation",
    "protocol_field_missing",
    "data_mapping_error",
    "probe_inconclusive",
)
STATUSES = ("open", "triaged", "fixed", "wontfix")


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def fingerprint(probe: str, finding: dict) -> str:
    """机制指纹：探针 + 分类 + 机制签名（技能/规则），**不含** seq/局/时间。"""
    obs = finding.get("observed") or {}
    exp = finding.get("expected") or {}
    sig = "|".join(
        str(x)
        for x in (
            probe,
            finding.get("classification", ""),
            obs.get("skill") or finding.get("skill") or "",
            obs.get("skill_name") or "",
            exp.get("declared_cost") if exp.get("declared_cost") is not None else "",
            finding.get("target") or "",
        )
    )
    return hashlib.sha256(sig.encode("utf-8")).hexdigest()[:16]


def iter_findings(report: dict):
    """遍历报告里的全部探针发现（兼容单局/多局/仅 summary 三种形态）。"""
    games = report.get("games")
    if isinstance(games, list):
        for g in games:
            probes = g.get("probes") or {}
            for name in ("energy_cost_consistency", "damage_hp_differential"):
                block = probes.get(name) or {}
                for f in block.get("findings") or []:
                    yield g.get("game_uid") or g.get("dir") or "?", name, f
    probes = report.get("probes") or {}
    for name in ("energy_cost_consistency", "damage_hp_differential"):
        block = probes.get(name) or {}
        for f in block.get("findings") or []:
            yield "?", name, f


def load_ledger() -> list[dict]:
    if not LEDGER.is_file():
        return []
    out = []
    with io.open(LEDGER, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                out.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    return out


def append_rows(rows: list[dict]) -> None:
    LEDGER.parent.mkdir(parents=True, exist_ok=True)
    with io.open(LEDGER, "a", encoding="utf-8", newline="\n") as fh:
        for r in rows:
            fh.write(json.dumps(r, ensure_ascii=False, sort_keys=True) + "\n")


def latest_state(rows: list[dict]) -> dict[str, dict]:
    """每指纹的最新状态（事件行 append-only；status 事件覆盖初始 open）。"""
    state: dict[str, dict] = {}
    for r in rows:
        fp = r.get("fp")
        if not fp:
            continue
        cur = state.setdefault(fp, {"fp": fp, "status": "open", "seen_count": 0})
        for k in ("probe", "classification", "summary", "skill", "skill_name", "first_seen", "last_seen"):
            if r.get(k) is not None:
                cur.setdefault(k, r[k])
        # 「首次」保留最早的值
        if r.get("first_seen") and (cur.get("first_seen") is None or r["first_seen"] < cur["first_seen"]):
            cur["first_seen"] = r["first_seen"]
        if r.get("last_seen") and (cur.get("last_seen") is None or r["last_seen"] > cur["last_seen"]):
            cur["last_seen"] = r["last_seen"]
        if r.get("kind") == "finding":
            cur["seen_count"] = cur.get("seen_count", 0) + int(r.get("count", 1))
            if r.get("evidence"):
                cur["evidence"] = r["evidence"]
        elif r.get("kind") == "status":
            new = r.get("status")
            if new in STATUSES:
                cur["status"] = new
            if r.get("note"):
                cur["status_note"] = r["note"]
            if r.get("at"):
                cur["status_at"] = r["at"]
    return state


def cmd_ingest(report_path: str | None) -> int:
    raw = sys.stdin.read() if not report_path else io.open(report_path, encoding="utf-8").read()
    try:
        report = json.loads(raw)
    except json.JSONDecodeError as exc:
        sys.stderr.write(f"报告不是合法 JSON：{exc}\n")
        return 2

    at = now_iso()
    rows: list[dict] = []
    seen: dict[str, dict] = {}
    games: set[str] = set()
    for game_uid, probe, f in iter_findings(report):
        games.add(game_uid)
        fp = fingerprint(probe, f)
        row = seen.get(fp)
        if row is None:
            obs = f.get("observed") or {}
            row = {
                "kind": "finding",
                "fp": fp,
                "probe": probe,
                "classification": f.get("classification"),
                "summary": (f.get("detail") or "")[:400],
                "skill": obs.get("skill"),
                "skill_name": obs.get("skill_name"),
                "first_seen": at,
                "last_seen": at,
                "count": 0,
                "evidence": {"game_uid": game_uid, "seq": f.get("seq")},
            }
            seen[fp] = row
            rows.append(row)
        row["count"] += 1
        row["last_seen"] = at

    if not rows:
        print("报告里没有探针发现（可能是 A 类不变量报告或空语料）")
        return 0

    append_rows(rows)
    by_class: dict[str, int] = {}
    for r in rows:
        by_class[r["classification"] or "?"] = by_class.get(r["classification"] or "?", 0) + r["count"]
    print(f"落盘 {len(rows)} 条机制指纹（原始发现 {sum(r['count'] for r in rows)} 条，"
          f"{len(games)} 局）→ {LEDGER.relative_to(REPO)}")
    for c in CLASSIFICATIONS:
        if by_class.get(c):
            print(f"  {c}: {by_class[c]}")
    return 0


def cmd_list() -> int:
    state = latest_state(load_ledger())
    if not state:
        print("账本为空（先跑 ingest）")
        return 0
    order = {"engine_rule_violation": 0, "protocol_field_missing": 1, "data_mapping_error": 2, "probe_inconclusive": 3}
    rows = sorted(state.values(), key=lambda r: (order.get(r.get("classification") or "", 9), -(r.get("seen_count") or 0)))
    counts: dict[str, int] = {}
    print(f"{'fp':16} {'status':9} {'class':22} {'seen':>5}  {'skill':24} 首次")
    for r in rows:
        counts[r.get("status", "open")] = counts.get(r.get("status", "open"), 0) + 1
        skill = f'{r.get("skill_name") or "-"}({r.get("skill") or "-"})'[:24]
        print(f'{r["fp"]:16} {r.get("status","open"):9} {(r.get("classification") or "?"):22} '
              f'{r.get("seen_count",0):5}  {skill:24} {(r.get("first_seen") or "")[:16]}')
    print("\n状态汇总：" + " / ".join(f"{k}={v}" for k, v in sorted(counts.items())))
    return 0


def cmd_set_status(fp: str, status: str, note: str | None) -> int:
    if status not in STATUSES:
        sys.stderr.write(f"非法状态 {status}（合法：{'/'.join(STATUSES)}）\n")
        return 2
    state = latest_state(load_ledger())
    if fp not in state:
        sys.stderr.write(f"未知指纹 {fp}（先 --report-list 查）\n")
        return 2
    append_rows([{"kind": "status", "fp": fp, "status": status, "note": note, "at": now_iso()}])
    print(f"{fp} → {status}" + (f"（{note}）" if note else ""))
    return 0


def cmd_check(max_age_days: int) -> int:
    state = latest_state(load_ledger())
    open_rows = [r for r in state.values() if r.get("status") in ("open", "triaged")]
    if not open_rows:
        print("探针账本：无未处置发现")
        return 0
    cutoff = now_iso()[:10]
    limit = (datetime.now(timezone.utc).astimezone() - timedelta(days=max_age_days)).date().isoformat()
    stale = [r for r in open_rows if (r.get("first_seen") or cutoff)[:10] <= limit]
    if stale:
        print(f"探针账本：{len(stale)} 条未处置发现超过 {max_age_days} 天（黑洞风险）")
        for r in sorted(stale, key=lambda x: x.get("first_seen") or "")[:10]:
            print(f'  {r["fp"]}  {(r.get("classification") or "?")}  {r.get("skill_name") or "-"}  首次 {(r.get("first_seen") or "")[:10]}')
        print("处置：确认后 --set-status <fp> triaged|fixed|wontfix --note ...")
        return 1
    print(f"探针账本：{len(open_rows)} 条未处置，均未超过 {max_age_days} 天")
    return 0


def _admin_creds() -> tuple[dict[str, str]] | None:
    """与 `tools/errors/triage.py` 同源的三级凭据回退（不新造一套）。"""
    token = os.environ.get("LOY_ADMIN_TOKEN", "").strip()
    user = os.environ.get("LOY_ADMIN_USER", "").strip()
    pwd = os.environ.get("LOY_ADMIN_PASSWORD", "").strip()
    if not (token or (user and pwd)):
        env_file = REPO / "deploy" / "_admin_creds.env"
        if env_file.is_file():
            vals: dict[str, str] = {}
            for line in io.open(env_file, encoding="utf-8"):
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                vals[k.strip()] = v.strip().strip('"').strip("'")
            token = token or vals.get("LOY_ADMIN_TOKEN", "")
            user = user or vals.get("LOY_ADMIN_USER", "")
            pwd = pwd or vals.get("LOY_ADMIN_PASSWORD", "")
    if not (token or (user and pwd)):
        return None
    return {"token": token, "user": user, "password": pwd}


LEVEL_OF = {
    "engine_rule_violation": "error",
    "protocol_field_missing": "warning",
    "data_mapping_error": "warning",
    "probe_inconclusive": "info",
}

#: 允许的上报主机（防 SSRF：只认自家域名 + 显式本地回环调试）。
ALLOWED_HOSTS = ("loyshowdown.com", "localhost", "127.0.0.1", "::1")


def validate_base(url: str) -> str:
    """校验上报基址（协议 / 主机白名单 / 解析后 IP 边界）。

    安全口径（Mimosa/评审共同要求）：只允许 https 到自家域名，或 http 到显式本地回环
    （联调用）；解析出的 IP 若属私网/环回/链路本地（非本地回环白名单）一律拒绝；
    调用方另需禁用重定向（见 `_no_redirect_opener`）。
    """
    import ipaddress
    import socket
    import urllib.parse

    u = urllib.parse.urlsplit(url)
    host = (u.hostname or "").lower()
    if not host or not any(host == h or host.endswith("." + h) for h in ALLOWED_HOSTS):
        raise ValueError(f"上报基址主机不在白名单：{host!r}（允许 {ALLOWED_HOSTS}）")
    is_loopback_name = host in ("localhost", "127.0.0.1", "::1")
    if u.scheme != "https" and not (u.scheme == "http" and is_loopback_name):
        raise ValueError(f"上报基址协议不允许：{u.scheme!r}（仅 https，或本地回环 http）")
    try:
        infos = socket.getaddrinfo(host, u.port or (443 if u.scheme == "https" else 80))
    except OSError as exc:
        raise ValueError(f"上报基址解析失败：{host}（{exc}）") from exc
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            if not (is_loopback_name and ip.is_loopback):
                raise ValueError(f"上报基址解析到受限地址：{ip}（主机 {host}）")
    return f"{u.scheme}://{u.netloc}{u.path}".rstrip("/")


def _no_redirect_opener():
    """禁重定向的 opener（防 30x 跳到内网/元数据地址）。"""
    import urllib.request

    class _Block(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D102,ANN001
            raise urllib.error.HTTPError(req.full_url, code, "重定向被拒绝（安全策略）", headers, fp)

    return urllib.request.build_opener(_Block)


def to_payload(rows: list[dict]) -> list[dict]:
    """账本聚合行 → `POST /diagnostics/reports` 条目（契约见服务端 submit_batch：
    fingerprint/event/summary 必填；单批上限 50）。"""
    out = []
    for r in rows:
        cls = r.get("classification") or "probe_inconclusive"
        skill = r.get("skill")
        name = r.get("skill_name") or ""
        summary = (
            f"探针 {r.get('probe')} · {cls} · 技能 {name or skill or '-'}"
            f"（seen={r.get('seen_count', 0)}，首次 {(r.get('first_seen') or '')[:10]}）"
        )
        out.append(
            {
                "fingerprint": f"probe:{r['fp']}",
                "event": f"probe.{r.get('probe')}",
                "level": LEVEL_OF.get(cls, "warning"),
                "summary": summary[:2000],
                "platform": "windows",
                "context": {
                    "source": "probe_ingest",
                    "schema": "probe_finding/v1",
                    "fp": r["fp"],
                    "probe": r.get("probe"),
                    "classification": cls,
                    "skill": skill,
                    "skill_name": name or None,
                    "seen_count": r.get("seen_count", 0),
                    "first_seen": r.get("first_seen"),
                    "last_seen": r.get("last_seen"),
                },
            }
        )
    return out


def cmd_push(dry_run: bool, include_inconclusive: bool) -> int:
    state = latest_state(load_ledger())
    rows = [r for r in state.values() if r.get("status") == "open"]
    if not include_inconclusive:
        rows = [r for r in rows if r.get("classification") != "probe_inconclusive"]
    if not rows:
        print("没有待上报的 open 发现（先 ingest，或用 --include-inconclusive）")
        return 0
    payload = to_payload(rows)
    if dry_run:
        print(f"[dry-run] {len(payload)} 条将上报到 POST /diagnostics/reports：")
        print(json.dumps(payload[:3], ensure_ascii=False, indent=1))
        if len(payload) > 3:
            print(f"  … 其余 {len(payload) - 3} 条同形")
        return 0
    creds = _admin_creds()
    if creds is None:
        sys.stderr.write(
            "缺凭据：LOY_ADMIN_TOKEN，或 LOY_ADMIN_USER + LOY_ADMIN_PASSWORD，"
            "或 deploy/_admin_creds.env（同 tools/errors/triage.py 口径）\n"
        )
        return 2
    import urllib.error
    import urllib.request

    try:
        base = validate_base(os.environ.get("LOY_API_BASE", "https://loyshowdown.com/api"))
    except ValueError as exc:
        sys.stderr.write(f"上报基址被拒：{exc}\n")
        return 2
    opener = _no_redirect_opener()
    try:
        req = urllib.request.Request(
            base + "/auth/login",
            data=json.dumps({"username": creds["user"], "password": creds["password"]}).encode(),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with opener.open(req, timeout=15) as resp:
            body = json.load(resp)
        # 服务端 /auth/login 返回 `access_token`（另有 refresh_token/account/player）；
        # 兼容旧口径的 `token` 键，两者都认。
        token = body.get("access_token") or body.get("token") or ""
        if not token:
            sys.stderr.write(f"登录未返回 token（返回键：{sorted(body.keys())}）\n")
            return 2
        total = 0
        for i in range(0, len(payload), 50):  # 服务端单批上限 50
            batch = payload[i:i + 50]
            req = urllib.request.Request(
                base + "/diagnostics/reports",
                data=json.dumps(batch).encode(),
                headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"},
                method="POST",
            )
            with opener.open(req, timeout=20) as resp:
                body = json.load(resp)
            total += int(body.get("accepted", 0)) + int(body.get("aggregated", 0))
            print(f"  批 {i // 50 + 1}：accepted={body.get('accepted')} aggregated={body.get('aggregated')}")
        print(f"上报完成：{total} 条进入服务端诊断汇总（管理端 /admin/diagnostics 可筛 probe.*）")
        return 0
    except Exception as exc:  # noqa: BLE001 —— 网络/服务端异常统一归 3
        sys.stderr.write(f"上报失败：{exc}\n")
        return 3


def self_test() -> int:
    """三条：指纹去重 / 状态机 / 老化判定（构造样例，不碰真实账本）。"""
    f1 = {"classification": "probe_inconclusive", "observed": {"skill": 7070290, "skill_name": "相位移动"}, "seq": 297}
    f2 = dict(f1, seq=1999)  # 同机制、不同帧 ⇒ 同指纹
    f3 = {"classification": "data_mapping_error", "observed": {"skill": 999999, "skill_name": "?"}, "seq": 12}
    a, b, c = fingerprint("energy_cost_consistency", f1), fingerprint("energy_cost_consistency", f2), fingerprint("energy_cost_consistency", f3)
    assert a == b, "同机制不同帧应同指纹"
    assert a != c, "不同机制应不同指纹"
    assert fingerprint("energy_cost_consistency", f1) != fingerprint("damage_hp_differential", f1), "探针名须入指纹"
    rows = [
        {"kind": "finding", "fp": a, "probe": "energy_cost_consistency", "classification": "probe_inconclusive",
         "first_seen": "2026-01-01T00:00:00+08:00", "last_seen": "2026-01-01T00:00:00+08:00", "count": 2},
        {"kind": "status", "fp": a, "status": "triaged", "note": "t", "at": "2026-01-02T00:00:00+08:00"},
    ]
    st = latest_state(rows)
    assert st[a]["status"] == "triaged" and st[a]["seen_count"] == 2, "状态机/计数"
    # SSRF 边界（Mimosa 要求）：白名单外主机 / 公网明文 http / 元数据地址 / 非 http(s) 一律拒绝
    for url in (
        "https://evil.example.com/api",
        "http://loyshowdown.com/api",
        "https://169.254.169.254/latest",
        "file:///etc/passwd",
    ):
        try:
            validate_base(url)
        except ValueError:
            continue
        raise AssertionError(f"应当拒绝的基址被放行：{url}")
    assert validate_base("https://loyshowdown.com/api") == "https://loyshowdown.com/api"
    print("self-test: 4/4 passed（含 SSRF 白名单 4 负例）")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="探针发现落盘与处置（RM-ARCH-007）")
    ap.add_argument("--report", help="回放闸报告 JSON 路径（缺省读 stdin）")
    ap.add_argument("--report-list", action="store_true", help="列出账本聚合视图")
    ap.add_argument("--set-status", nargs=2, metavar=("FP", "STATUS"), help="处置某条发现")
    ap.add_argument("--note", help="处置备注（与 --set-status 同用）")
    ap.add_argument("--check", action="store_true", help="老化闸：open/triaged 超期即非零退出")
    ap.add_argument("--max-age-days", type=int, default=14)
    ap.add_argument("--push", action="store_true", help="把 open 发现上报到服务端 /diagnostics/reports")
    ap.add_argument("--dry-run", action="store_true", help="与 --push 同用：只打印 payload，不联网")
    ap.add_argument("--include-inconclusive", action="store_true", help="--push 时也上报不可判类")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()

    if args.self_test:
        return self_test()
    if args.set_status:
        return cmd_set_status(args.set_status[0], args.set_status[1], args.note)
    if args.report_list:
        return cmd_list()
    if args.check:
        return cmd_check(args.max_age_days)
    if args.push:
        return cmd_push(args.dry_run, args.include_inconclusive)
    return cmd_ingest(args.report)


if __name__ == "__main__":
    sys.exit(main())
