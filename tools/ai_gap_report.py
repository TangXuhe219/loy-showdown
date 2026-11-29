#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AI 能力缺口报告生成器（ADR-126 C 层半自动闭环，2026-10-15）。

用途：一键拉取生产能力缺口台账 → 生成 markdown 报告（按类别分组、组内按命中频次降序），
作为「补能力」的开发输入。发布批前跑一次即可；**不自动生成代码补丁**（红线：
自动改生产代码风险不可控，闭环 = 系统记账 → 本报告 → 人出补丁 → 人审 → 部署）。

凭据（不落盘，环境变量注入）：
    LOY_ADMIN_USER / LOY_ADMIN_PASS   # admin 账号（脚本自动登录换 JWT）
    或 LOY_ADMIN_JWT                  # 直接给 token（优先）

用法：
    python tools/ai_gap_report.py                          # 生产 https://loyshowdown.com
    python tools/ai_gap_report.py --server http://localhost:8787   # 本地调试（仅白名单主机）
    python tools/ai_gap_report.py --out gap_report_20261015.md     # 仅文件名，落 docs/ai_gaps/

安全边界（本脚本为运维工具，输入来自命令行 / 环境变量）：
- **仅允许 http/https 协议**；主机必须命中白名单（生产域名）或本地调试地址
  （localhost / 127.0.0.1 / ::1）；链路本地 / 保留 / 私网地址一律拒绝——防 SSRF 误用。
- **输出 = 固定目录 `docs/ai_gaps/` + 单段净文件名**（`--out` 只接受不含分隔符与 `..`
  的文件名，目录部分由脚本拼装、`Path.resolve()` 后前缀校验）——防路径穿越。
"""
import argparse
import ipaddress
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

# 类别 → 中文标题（与 admin_web gapKindLabel 同口径；未知类别原样回显不吞）
KIND_SECTIONS = [
    ("out_of_scope", "无对应工具（新需求 / 新问法）"),
    ("tool_empty", "工具取不到数（数据源缺失 / 参数不足）"),
    ("answer_declined", "能力不足被如实转述（如名单缺排序）"),
]

# 生产主机白名单（本脚本文档化的合法目标；新增环境时显式加行——禁止任意主机）。
ALLOWED_HOSTS = {
    "loyshowdown.com",
    "www.loyshowdown.com",
}
# 本地调试地址（开发机自测用；只放行环回字面量，私网任意地址不放行）。
ALLOWED_LOOPBACK = {"localhost", "127.0.0.1", "::1"}


def validate_server_url(raw: str) -> str:
    """校验并规范化 server URL：协议 http/https + 主机白名单 + 拒绝保留地址（防 SSRF）。"""
    parsed = urllib.parse.urlparse(raw)
    if parsed.scheme not in ("http", "https"):
        raise ValueError(f"仅允许 http/https 协议：{parsed.scheme!r}")
    host = (parsed.hostname or "").lower()
    if not host:
        raise ValueError("URL 缺少主机名")
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        ip = None
    if ip is not None and (ip.is_link_local or ip.is_multicast or ip.is_reserved or (ip.is_private and not ip.is_loopback)):
        raise ValueError(f"禁止访问链路本地 / 保留 / 私网地址：{host}")
    if host not in ALLOWED_HOSTS and host not in ALLOWED_LOOPBACK:
        raise ValueError(
            f"主机不在白名单：{host}（允许：{sorted(ALLOWED_HOSTS | ALLOWED_LOOPBACK)}）"
        )
    return f"{parsed.scheme}://{parsed.netloc}"


def http_json(url: str, *, data: dict | None = None, token: str | None = None, timeout: int = 30) -> dict:
    """GET / POST JSON（POST 用于登录）。URL 由调用方先行经 [validate_server_url] 校验。"""
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    body = json.dumps(data).encode("utf-8") if data is not None else None
    req = urllib.request.Request(url, data=body, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def resolve_token(server: str, jwt_env: str | None) -> str | None:
    """JWT 优先；否则用 admin 账密登录换取；都没有 → None（调用方报错退出）。"""
    if jwt_env:
        return jwt_env
    user = os.environ.get("LOY_ADMIN_USER")
    pw = os.environ.get("LOY_ADMIN_PASS")
    if not user or not pw:
        return None
    body = http_json(f"{server}/auth/login", data={"username": user, "password": pw})
    return body.get("access_token") or body.get("token")


def sanitized_report_name(raw: str | None) -> str:
    """报告文件名净化（防路径穿越）：只保留单段净文件名。

    规则：剥离任何目录成分（`Path(x).name`）、拒绝 `..`、拒绝空名与无 `.md` 后缀的
    异常形态；返回的文件名**不含任何路径分隔符**，供 `allowed_dir / name` 拼装。
    """
    candidate = (raw or f"gap_report_{time.strftime('%Y%m%d')}.md").strip().replace("\\", "/")
    name = Path(candidate).name  # 剥离目录成分（目录分隔符在此彻底消失）
    if not name or name in (".", "..") or ".." in name:
        raise ValueError(f"输出文件名不合法：{raw!r}")
    if not name.endswith(".md"):
        raise ValueError(f"输出文件名必须以 .md 结尾：{name!r}")
    return name


def render_report(gaps: list[dict], server: str) -> str:
    """缺口列表 → markdown 报告（分组 + 频次排序 + 汇总表）。"""
    now = time.strftime("%Y-%m-%d %H:%M")
    lines = [
        f"# AI 能力缺口报告（{now}）",
        "",
        f"> 数据来源：`GET {server}/api/admin/ai/capability-gaps`（ADR-126 自动记账，按归一化问法聚合）。",
        "> 消费方式：按命中次数从高到低补能力（新增工具 / 扩充参数 / 补数据源）；补完在管理端核对复发。",
        "",
        "## 汇总",
        "",
        "| 类别 | 条数 | 命中合计 |",
        "|---|---|---|",
    ]
    total_rows = 0
    total_hits = 0
    for kind, label in KIND_SECTIONS:
        rows = [g for g in gaps if g.get("gap_kind") == kind]
        hits = sum(int(g.get("hit_count", 0)) for g in rows)
        total_rows += len(rows)
        total_hits += hits
        lines.append(f"| {label} | {len(rows)} | {hits} |")
    # 未知类别（服务端未来新增时如实呈现，不吞）
    known = {k for k, _ in KIND_SECTIONS}
    unknown = [g for g in gaps if g.get("gap_kind") not in known]
    if unknown:
        hits = sum(int(g.get("hit_count", 0)) for g in unknown)
        total_rows += len(unknown)
        total_hits += hits
        lines.append(f"| （其他类别） | {len(unknown)} | {hits} |")
    lines.append(f"| **合计** | **{total_rows}** | **{total_hits}** |")
    lines.append("")

    for kind, label in KIND_SECTIONS:
        rows = sorted(
            (g for g in gaps if g.get("gap_kind") == kind),
            key=lambda g: -int(g.get("hit_count", 0)),
        )
        lines.append(f"## {label}")
        lines.append("")
        if not rows:
            lines.append("（无）")
            lines.append("")
            continue
        lines.append("| 命中 | 问法（原始样例） | 路由意图 | 首次 / 最近出现 |")
        lines.append("|---|---|---|---|")
        for g in rows:
            sample = (g.get("sample_question") or g.get("question_norm") or "").replace("|", "\\|")
            first = str(g.get("first_seen_at", ""))[:10]
            last = str(g.get("last_seen_at", ""))[:10]
            lines.append(
                f"| {g.get('hit_count', 0)} | {sample} | `{g.get('intent', '') or '-'}` | {first} / {last} |"
            )
        lines.append("")
    return "\n".join(lines)


def main() -> int:
    ap = argparse.ArgumentParser(description="AI 能力缺口报告（ADR-126）")
    ap.add_argument("--server", default=os.environ.get("LOY_SERVER", "https://loyshowdown.com"))
    ap.add_argument("--limit", type=int, default=200, help="拉取条数（服务端上限 200）")
    ap.add_argument("--out", default=None, help="输出**文件名**（落 docs/ai_gaps/；默认按日期命名）")
    args = ap.parse_args()

    try:
        server = validate_server_url(args.server)
    except ValueError as e:
        print(f"[FAIL] --server 不合法：{e}", file=sys.stderr)
        return 2

    token = resolve_token(server, os.environ.get("LOY_ADMIN_JWT"))
    if not token:
        print("[FAIL] 缺少凭据：请设 LOY_ADMIN_JWT 或 LOY_ADMIN_USER/LOY_ADMIN_PASS", file=sys.stderr)
        return 2
    try:
        resp = http_json(
            f"{server}/api/admin/ai/capability-gaps?limit={args.limit}", token=token
        )
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", errors="replace")[:200]
        print(f"[FAIL] 拉取缺口台账 HTTP {e.code}: {detail}", file=sys.stderr)
        return 2
    gaps = resp.get("gaps", [])
    report = render_report(gaps, server)

    # 输出目录固定 = 仓库 docs/ai_gaps/（目录部分脚本拼装，外部输入只影响净文件名）。
    root = Path(__file__).resolve().parent.parent
    allowed_dir = (root / "docs" / "ai_gaps").resolve()
    try:
        name = sanitized_report_name(args.out)
    except ValueError as e:
        print(f"[FAIL] --out 不合法：{e}", file=sys.stderr)
        return 2
    target = (allowed_dir / name).resolve()
    # 写前最终校验：目标必须仍落在允许目录内（净化 + resolve 后的双保险）。
    if allowed_dir not in target.parents:
        print(f"[FAIL] 输出路径越界（必须位于 {allowed_dir} 内）", file=sys.stderr)
        return 2
    allowed_dir.mkdir(parents=True, exist_ok=True)
    target.write_text(report, encoding="utf-8")
    print(f"[OK] 报告已生成：{target}（{len(gaps)} 条缺口）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
