#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""自动化心跳告警（RM-OPS-007 · 鲁棒性体检 M1/M3 收口）。

为什么要有（2026-11-14 体检结论）：
  bwiki 计划任务 10-28 后静默 17 天无人发现（M3）；43 个 commit 已构建零发布
  同样无任何告警（M1）。自动化的死法都是静默的——本命令把「停摆」变成
  一个可机械判定的退出码 + 一条显式告警。

两类检查：
  A. 心跳痕迹（M3）：定时/守卫自动化的 last-run 痕迹文件超过上限 → 告警。
     - bwiki-training-ref：tools/bwiki_update.log（每周一 04:30，ADR-093）
     - error-digest：tools/errors/out/latest.json (每天 19:30，ADR-319)
     痕迹缺失 = 从未跑过，同样告警（不是 OK）。
  B. 构建停滞（M1）：扫描 _loy_build/artifacts/*/BUILD_INFO.json，
     「已构建、未出现在 deploy/releases/、且构建于最近一次发版之后」的产物
     超过 N 天（默认 3）→ 告警。发版之前的旧 artifact 不算（防陈旧噪音）。

告警渠道（诚实声明，不伪造送达）：
  1. 退出码 1 + 控制台（人跑的时候看得见）；
  2. tools/heartbeat.log（计划任务重定向落盘）；
  3. 可选企微 webhook：设 `LOY_HEARTBEAT_WEBHOOK_URL` 后自动推送；
     未设置时**明说**「告警仅落本机」，不假装已喊到人。
  建议接法：本命令由计划任务每日 09:10 跑（tools/release/register_loy_scheduled_tasks.cmd），
  且挂在已有的每天 19:30 ZCode 报错巡检汇报里一起报——两条独立触发互为看门狗。

已知边界（显式登记）：心跳自身停摆没人盯它——缓解 = 上述双触发 + 停摆时
  计划任务弹窗。若两者都死，只能靠人跑一次本命令兜底。

用法：
  python tools/release/heartbeat.py                     # 常规检查
  python tools/release/heartbeat.py --json              # 机器可读
  python tools/release/heartbeat.py --max-build-age-days 5
  python tools/release/heartbeat.py --selftest          # 负例自证（临时目录夹具）

✅ 符合 L1-019（停摆必须报，痕迹缺失≠健康；webhook 未配置就明说）、
   L1-016（心跳定义一处，供计划任务与 ZCode cron 共同消费）。
"""
from __future__ import annotations

import argparse
import ipaddress
import json
import os
import socket
import sys
import tempfile
import urllib.parse
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_ARTIFACTS_ROOT = Path(r"D:\VScodeWorkspace\_loy_build\artifacts")

# 心跳痕迹看板：name → (痕迹路径, 上限小时, 调度描述)
WATCHES: tuple[tuple[str, str, float, str], ...] = (
    ("bwiki-training-ref", "tools/bwiki_update.log", 9 * 24.0, "每周一 04:30（ADR-093）"),
    ("error-digest", "tools/errors/out/latest.json", 26.0, "每天 19:30 ZCode 巡检（ADR-319）"),
)

# webhook 安全边界：仅 https 公网地址（Mimosa SSRF 红线：拒私网/环回/链路本地/保留段）
WEBHOOK_ALLOWED_SCHEMES = frozenset({"https"})


@dataclass
class WatchResult:
    name: str
    trace: str
    ok: bool
    age_hours: float | None  # None = 痕迹不存在
    max_age_hours: float
    schedule: str


@dataclass
class PendingBuild:
    label: str
    commit7: str
    version: str
    age_days: float
    released: bool
    pending: bool  # 构建于最近一次发版之后且未出现在任何发版记录


def check_watch(name: str, rel_path: str, max_age_hours: float, schedule: str,
                repo_root: Path, now: datetime) -> WatchResult:
    path = repo_root / rel_path
    if not path.exists():
        return WatchResult(name, rel_path, ok=False, age_hours=None,
                           max_age_hours=max_age_hours, schedule=schedule)
    age_hours = (now - datetime.fromtimestamp(path.stat().st_mtime).astimezone()).total_seconds() / 3600.0
    return WatchResult(name, rel_path, ok=age_hours <= max_age_hours, age_hours=age_hours,
                       max_age_hours=max_age_hours, schedule=schedule)


def load_release_context(releases_dir: Path) -> tuple[str, datetime | None]:
    """返回 (全部发版记录文本拼接, 最新发版记录日期)。"""
    texts: list[str] = []
    newest: datetime | None = None
    if releases_dir.is_dir():
        for f in sorted(releases_dir.glob("*.json")):
            try:
                texts.append(f.read_text(encoding="utf-8", errors="replace"))
            except OSError:
                continue
            digits = f.name[:8]
            if digits.isdigit():
                d = datetime.strptime(digits, "%Y%m%d").astimezone()  # 按本地时区转 aware，统一比较
                if newest is None or d > newest:
                    newest = d
    return "\n".join(texts), newest


def _parse_built_at(raw: str, now: datetime) -> datetime | None:
    try:
        built = datetime.fromisoformat(raw)
    except (ValueError, TypeError):
        return None
    if built.tzinfo is None:
        built = built.astimezone(now.tzinfo) if now.tzinfo else built
    return built


def check_build_stuck(artifacts_root: Path, releases_dir: Path, now: datetime) -> tuple[
        list[PendingBuild], str]:
    """扫描 artifacts：返回 (产物清单, 备注)。告警条件由 pending_alerts 判。"""
    releases_text, newest_release = load_release_context(releases_dir)
    note = ""
    if not artifacts_root.is_dir():
        return [], f"artifacts 目录不存在（{artifacts_root}），构建停滞检查跳过"
    if newest_release is None:
        note = "deploy/releases/ 无发版记录：所有已构建产物均按待发版计"
        newest_release = datetime.fromtimestamp(0, tz=now.tzinfo)

    pending: list[PendingBuild] = []
    for info in sorted(artifacts_root.glob("*/BUILD_INFO.json")):
        try:
            data = json.loads(info.read_text(encoding="utf-8", errors="replace"))
        except (OSError, json.JSONDecodeError):
            continue
        commit = str(data.get("commit") or "")
        built_at = _parse_built_at(str(data.get("built_at") or ""), now)
        if not commit or built_at is None:
            continue
        commit7 = commit[:7]
        raw_version = data.get("version")
        if isinstance(raw_version, dict):
            version = str(raw_version.get("versionName") or "?")
        elif raw_version:
            version = str(raw_version)
        else:
            version = "?"
        released = commit7 in releases_text
        age_days = (now - built_at).total_seconds() / 86400.0
        is_pending = not released and built_at >= newest_release
        pending.append(PendingBuild(
            label=info.parent.name, commit7=commit7, version=version,
            age_days=age_days, released=released, pending=is_pending,
        ))
    return pending, note


def pending_alerts(pending: list[PendingBuild], max_age_days: float) -> list[PendingBuild]:
    return [p for p in pending if p.pending and p.age_days > max_age_days]


def validate_webhook_url(url: str) -> tuple[bool, str]:
    """SSRF 红线：仅 https、域名可解析、解析结果全部落在公网单播段。"""
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in WEBHOOK_ALLOWED_SCHEMES:
        return False, f"协议必须是 https（收到 {parsed.scheme or '空'}）"
    host = parsed.hostname
    if not host:
        return False, "缺少主机名"
    try:
        infos = socket.getaddrinfo(host, parsed.port or 443, type=socket.SOCK_STREAM)
    except OSError as exc:
        return False, f"域名解析失败：{exc}"
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved
                or ip.is_multicast or ip.is_unspecified):
            return False, f"目标解析到非公网地址（{ip}），拒绝发送"
    return True, host


def send_webhook(url: str, content: str) -> tuple[bool, str]:
    """企微 bot markdown；失败不抛——webhook 死了不能把「有告警」变成「没告警」。

    发送前即时校验 SSRF 边界（解析结果拒绝私网段）。残余风险（DNS rebinding 的
    解析-连接间隙）显式登记：目标为运营者配置的固定 webhook，非用户输入，
    且校验与请求间隔毫秒级，接受该窗口。
    """
    ok, detail = validate_webhook_url(url)
    if not ok:
        return False, f"URL 未过 SSRF 校验：{detail}"

    class _NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):  # noqa: ANN002, ANN003
            return None

    body = json.dumps({"msgtype": "markdown", "markdown": {"content": content}}).encode("utf-8")
    try:
        opener = urllib.request.build_opener(_NoRedirect)
        req = urllib.request.Request(url, data=body,
                                     headers={"Content-Type": "application/json"})
        with opener.open(req, timeout=10) as resp:
            return 200 <= resp.status < 300, f"HTTP {resp.status}"
    except Exception as exc:  # noqa: BLE001 —— 任何失败都只降级为「送达失败」
        return False, str(exc)


def collect(repo_root: Path, artifacts_root: Path, releases_dir: Path,
            max_age_days: float, now: datetime) -> dict:
    watches = [check_watch(n, p, m, s, repo_root, now) for n, p, m, s in WATCHES]
    pending, note = check_build_stuck(artifacts_root, releases_dir, now)
    alerts = pending_alerts(pending, max_age_days)
    return {
        "now": now.isoformat(timespec="seconds"),
        "watches": [w.__dict__ for w in watches],
        "builds": [p.__dict__ for p in pending],
        "build_note": note,
        "alerts": [w.name for w in watches if not w.ok] + [p.label for p in alerts],
    }


def render(data: dict, max_age_days: float, artifacts_root: Path) -> str:
    lines = [f"自动化心跳检查（RM-OPS-007）· {data['now']}"]
    for w in data["watches"]:
        if w["age_hours"] is None:
            lines.append(f"[✗] {w['name']:<18} 痕迹不存在 → {w['trace']}（{w['schedule']}）")
            lines.append("    ⚠ 从未跑过或痕迹被删——先确认计划任务还在")
        else:
            mark = "[✓]" if w["ok"] else "[✗]"
            if w["age_hours"] < 48:
                age, unit = w["age_hours"], "小时"
            else:
                age, unit = w["age_hours"] / 24.0, "天"
            lines.append(
                f"{mark} {w['name']:<18} 上次痕迹 {age:.1f} {unit}前"
                f"（上限 {w['max_age_hours']:.0f} 小时 · {w['schedule']}）"
            )
            if not w["ok"]:
                lines.append("    ⚠ 疑似停摆：痕迹超过上限。处置：查 schtasks /TN 注册态与脚本退出码")
    if data["build_note"]:
        lines.append(f"—— 构建停滞（M1）· {data['build_note']} ——")
    else:
        lines.append("—— 构建停滞（M1）——")
    if not artifacts_root.is_dir():
        lines.append(f"[?] artifacts 目录不存在：{artifacts_root}")
    builds = data["builds"]
    if not builds:
        lines.append("[✓] 无「最近一次发版之后」的已构建产物")
    else:
        lines.append(
            f"    扫描 {len(builds)} 个产物：已发版 {sum(1 for b in builds if b['released'])}"
            f" / 待发版 {sum(1 for b in builds if b['pending'])}（上限 {max_age_days:.0f} 天）"
        )
        for b in builds:
            if not b["pending"]:
                continue
            mark = "[✗]" if b["age_days"] > max_age_days else "[!]"
            lines.append(
                f"{mark} {b['label']}（v{b['version']}）已构建 {b['age_days']:.1f} 天未发版"
                f"——commit {b['commit7']}… 不在任何 deploy/releases/ 记录"
            )
        if not any(b["pending"] and b["age_days"] > max_age_days for b in builds):
            lines.append("[✓] 待发版产物均在时限内")
    n_alerts = len(data["alerts"])
    verdict = f"{n_alerts} 条告警 → exit 1" if n_alerts else "全部健康 → exit 0"
    lines.append(f"结论：{verdict}")
    return "\n".join(lines)


# ── --selftest（负例自证：临时目录夹具，不依赖真实仓库状态）────────────────

def selftest() -> int:
    now = datetime.now(timezone.utc)


    def iso(days_ago: float) -> str:
        return (now - timedelta(days=days_ago)).isoformat()

    checks: list[tuple[bool, str]] = []

    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)

        # —— 心跳痕迹：新鲜 / 停摆 / 缺失 ——
        fresh = root / "fresh.log"
        fresh.write_text("ok", encoding="utf-8")
        os.utime(fresh, (now.timestamp(), now.timestamp()))
        stale = root / "stale.log"
        stale.write_text("old", encoding="utf-8")
        old_ts = now.timestamp() - 30 * 3600
        os.utime(stale, (old_ts, old_ts))
        r_fresh = check_watch("fresh", "fresh.log", 26.0, "t", root, now)
        r_stale = check_watch("stale", "stale.log", 26.0, "t", root, now)
        r_missing = check_watch("missing", "nope.log", 26.0, "t", root, now)
        checks += [
            (r_fresh.ok, "新鲜痕迹（0h < 26h）必须判 OK"),
            (not r_stale.ok and r_stale.age_hours is not None and r_stale.age_hours > 26,
             "30h 痕迹超 26h 上限必须告警"),
            (not r_missing.ok and r_missing.age_hours is None,
             "痕迹缺失必须告警（缺失≠健康）"),
        ]

        # —— 构建停滞：最新发版记录 6 天前；三件产物 ——
        releases = root / "releases"
        releases.mkdir()
        (releases / f"{(now - timedelta(days=6)).strftime('%Y%m%d')}-test.json").write_text(
            json.dumps({"note": "不含目标 commit"}), encoding="utf-8")
        art = root / "art"
        art.mkdir()
        commit = "cafef00d" + "0" * 32
        for name, built_days, commit7 in (
                ("stuck", 5.0, "cafef00"),      # 5 天前构建、未发版 → pending + 告警
                ("rel", 5.0, "deadbee"),        # 5 天前构建、commit 在发版记录 → 不告警
                ("old", 10.0, "oldbuild"),      # 10 天前构建、早于最新发版 → 不判 pending
        ):
            d = art / f"9.9.9_{name}_{built_days:.0f}d"
            d.mkdir()
            (d / "BUILD_INFO.json").write_text(json.dumps({
                "built_at": iso(built_days),
                "commit": commit7 + "0" * 33,
                "version": {"versionName": "9.9.9"},
            }), encoding="utf-8")
            if name == "rel":
                # 注意：发版记录日期必须早于 stuck 产物（now-5d），否则会把 pending 判定遮蔽掉
                (releases / f"{(now - timedelta(days=6)).strftime('%Y%m%d')}-rel.json").write_text(
                    json.dumps({"build_commit": commit7 + "0" * 33}), encoding="utf-8")

        pending, note = check_build_stuck(art, releases, now)
        stuck = next((p for p in pending if p.commit7.startswith("cafef00")), None)
        released_one = next((p for p in pending if p.commit7.startswith("deadbee")), None)
        old_one = next((p for p in pending if p.commit7.startswith("oldbuil")), None)
        alerts = pending_alerts(pending, 3.0)
        checks += [
            (note == "", "正常 releases 目录不应产生备注"),
            (stuck is not None and stuck.pending and not stuck.released,
             "5 天前构建未发版必须判 pending"),
            (stuck is not None and stuck in alerts,
             "5 天 > 3 天上限必须进告警"),
            (released_one is not None and released_one.released and released_one not in alerts,
             "commit 出现在发版记录 → 已发版，不告警"),
            (old_one is not None and not old_one.pending and old_one not in alerts,
             "发版之前的旧产物不判 pending（防陈旧噪音）"),
        ]

        # —— SSRF 边界：内网/环回/非 https 必须拒绝 ——
        checks += [
            (not validate_webhook_url("http://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x")[0],
             "webhook 非 https 必须拒绝"),
            (not validate_webhook_url("https://127.0.0.1/cgi-bin/webhook/send")[0],
             "webhook 环回地址必须拒绝"),
            (not validate_webhook_url("https://192.168.1.2/webhook")[0],
             "webhook 私网地址必须拒绝"),
        ]
        try:
            socket.getaddrinfo("qyapi.weixin.qq.com", 443, type=socket.SOCK_STREAM)
            dns_ok = True
        except OSError:
            dns_ok = False
        if dns_ok:
            checks.append((validate_webhook_url(
                "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x")[0],
                "企微公网域名必须放行"))
        else:
            print("[skip] 企微公网域名放行用例：DNS 不可用，跳过（不影响判定）")

    for ok, name in checks:
        print(f"{'[ok]  ' if ok else '[FAIL]'} {name}")
    passed = sum(1 for ok, _ in checks if ok)
    print(f"selftest {passed}/{len(checks)}")
    return 0 if passed == len(checks) else 1


def main(argv: list[str] | None = None) -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[union-attr]
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[union-attr]
    except Exception:
        pass

    parser = argparse.ArgumentParser(description="自动化心跳告警（痕迹停摆 + 构建停滞）")
    parser.add_argument("--json", action="store_true", help="机器可读输出")
    parser.add_argument("--max-build-age-days", type=float, default=3.0,
                        help="「已构建未发版」告警天数上限（默认 3）")
    parser.add_argument("--artifacts-root", default=None,
                        help="构建产物根目录（默认 LOY_ARTIFACTS_DIR 环境变量，再默认 D:/VScodeWorkspace/_loy_build/artifacts）")
    parser.add_argument("--releases-dir", default=None,
                        help="发版记录目录（默认 <repo>/deploy/releases）")
    parser.add_argument("--selftest", action="store_true", help="负例自证（临时目录夹具）")
    args = parser.parse_args(argv)

    if args.selftest:
        return selftest()

    artifacts_root = Path(args.artifacts_root or os.environ.get("LOY_ARTIFACTS_DIR")
                          or DEFAULT_ARTIFACTS_ROOT)
    releases_dir = Path(args.releases_dir) if args.releases_dir else REPO_ROOT / "deploy" / "releases"

    data = collect(REPO_ROOT, artifacts_root, releases_dir, args.max_build_age_days,
                   datetime.now().astimezone())

    if args.json:
        print(json.dumps(data, ensure_ascii=False, indent=1))
    else:
        print(render(data, args.max_build_age_days, artifacts_root))

    webhook = os.environ.get("LOY_HEARTBEAT_WEBHOOK_URL", "").strip()
    if data["alerts"]:
        if webhook:
            ok, detail = send_webhook(
                webhook, f"**loy heartbeat 告警**\n{render(data, args.max_build_age_days, artifacts_root)}")
            if not args.json:
                print(f"webhook {'已送达' if ok else '送达失败'}（{detail}）")
        elif not args.json:
            print("未配置 LOY_HEARTBEAT_WEBHOOK_URL：告警仅落本机（控制台 + tools/heartbeat.log），未送达企微")
    return 1 if data["alerts"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
