#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""本机报错巡检（ADR-319）——经管理端 HTTP API 取数，供 Agent / 发版闸消费。

与服务端 `deploy/scripts/error_digest.py` 的关系：
- 两者是**同一份摘要逻辑的两个取数适配器**（`digest_core.py`）；
- 服务端走 psql（零新凭据，每天推企微）；本机走 admin API（按需/checkpoint/发版闸）。

实际实现效果（2026-11-09）：
- 凭据来源优先级：环境变量 `LOY_ADMIN_TOKEN`，或 `LOY_ADMIN_USER` + `LOY_ADMIN_PASSWORD`；
  都没有时读 `deploy/_admin_creds.env`（已 gitignore，格式 KEY=VALUE，不覆盖已有环境变量）。
- 只读：仅 `POST /auth/login` 与两个 GET 列表接口，不写任何服务端状态。
- 退出码：0 无未处理 error（或非 --check 模式正常输出）；1 有未处理 error；
  2 配置/凭据缺失；3 网络或服务端异常。`verify.py` 依赖 2/3 → UNVERIFIED 的映射。
- 输出：默认打印 markdown 摘要，并写 `tools/errors/out/latest.{md,json}`（已 gitignore）。

用法：
    python tools/errors/triage.py                 # 打印摘要
    python tools/errors/triage.py --check         # 发版闸语义（exit 0/1/2/3）
    python tools/errors/triage.py --json          # 机器可读
    python tools/errors/triage.py --checkpoint    # checkpoint 静默模式（仅异常时出声）
    python -I tools/errors/triage.py --self-test  # 内置夹具自检（不联网）
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Optional

REPO_ROOT = Path(__file__).resolve().parents[2]
# 同目录直接导入（不加 __init__.py，避免 tools/ 下出现包结构变化）。
sys.path.insert(0, str(REPO_ROOT / "tools" / "errors"))
import digest_core  # noqa: E402

# 复用既有的 SSRF 防护（官方域名白名单 / 禁重定向 / 解析后 IP 校验），不复制实现。
sys.path.insert(0, str(REPO_ROOT / "tools"))
from pull_assistant_reports import validate_base_url  # noqa: E402

DEFAULT_BASE_URL = "https://admin.loyshowdown.com/api"
CREDS_FILE = REPO_ROOT / "deploy" / "_admin_creds.env"
OUT_DIR = REPO_ROOT / "tools" / "errors" / "out"

# Windows GBK 控制台遇到 emoji 会抛 UnicodeEncodeError（实测 🆕 直接崩），
# 统一把不可编码字符降级为替换字符：巡检不能因「打印」而失败，落盘/企微内容仍是完整 UTF-8。
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(errors="replace")
    except (AttributeError, ValueError):
        pass

# 分页上限：单页 200，服务端钳制 [1,200]。
PAGE_SIZE = 200
MAX_ANON_PAGES = 10
MAX_DIAG_PAGES = 10

# 退出码（--check 语义；2/3 在 verify.py 里映射为 UNVERIFIED）。
EXIT_OK = 0
EXIT_UNHANDLED = 1
EXIT_CONFIG = 2
EXIT_NETWORK = 3


class TriageError(Exception):
    """带退出码的业务错误（避免各处 sys.exit 散落）。"""

    def __init__(self, message: str, code: int = EXIT_NETWORK) -> None:
        super().__init__(message)
        self.code = code


# ─────────────────────────── 已知问题标注 ───────────────────────────

KNOWN_ISSUES_FILE = REPO_ROOT / "tools" / "errors" / "known_issues.json"


def load_known_issues(path: Optional[Path] = None) -> list[dict[str, Any]]:
    """读已知问题表（`known_issues.json`）；缺失/损坏 ⇒ 空表（不阻断巡检）。"""
    target = path or KNOWN_ISSUES_FILE
    if not target.is_file():
        return []
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return []
    issues = data.get("issues")
    return [i for i in issues if isinstance(i, dict)] if isinstance(issues, list) else []


def match_known_issue(row: dict[str, Any], issues: list[dict[str, Any]]) -> Optional[dict[str, Any]]:
    """按 event 精确 + summary 子串匹配已知问题（两个条件都要命中，不猜）。"""
    event = str(row.get("event") or row.get("event_name") or "")
    summary = str(row.get("message") or row.get("summary") or "")
    for issue in issues:
        m = issue.get("match") or {}
        wanted_event = m.get("event")
        needle = m.get("summary_contains")
        if not wanted_event and not needle:
            continue
        if wanted_event and wanted_event != event:
            continue
        if needle and needle.lower() not in summary.lower():
            continue
        return issue
    return None


def annotate_known_issues(rows: list[dict[str, Any]], issues: list[dict[str, Any]]) -> list[str]:
    """把**全量** pending 诊断行按已知问题归类，返回展示行。

    注意：不能用 digest 里的 `top`（有截断）——那会让「8 条 error」只标注出 3 条，
    剩下的被当成未知，反而制造新的信息缺口。

    目的（防黑洞）：让「已修但未随包发布」与「真未知」分开——否则发版前一次
    1133 条待处理会把真缺陷淹掉，人看一眼数字就关掉了。
    """
    if not issues:
        return []
    buckets: dict[str, int] = {}
    unknown = 0
    for row in rows:
        # 只标 error 级：发版闸的判据口径是「未处理 error」。把 warning 也计入
        # 待归因数会虚高到上千条，反而把真缺陷淹掉（本功能要解决的正是这个）。
        if str(row.get("level") or "") != "error":
            continue
        issue = match_known_issue(row, issues)
        if issue is None:
            unknown += 1
            continue
        buckets[str(issue.get("id"))] = buckets.get(str(issue.get("id")), 0) + 1
    lines: list[str] = []
    for issue_id, count in buckets.items():
        issue = next(i for i in issues if i.get("id") == issue_id)
        fix = issue.get("fix_commit") or "—"
        shipped = issue.get("shipped_in") or []
        state = f"已随包发布（{', '.join(shipped)}）" if shipped else "修复已入库但未随任何包发布"
        lines.append(f"  [已知] {issue_id} ×{count} · 修复 {fix} · {state} · {str(issue.get('note', ''))[:70]}")
    if unknown:
        lines.append(f"  [待归因] {unknown} 条 pending error 未匹配已知问题表（需人工看 stack/版本）")
    return lines


# ─────────────────────────── 凭据与配置 ───────────────────────────


def read_env_file(path: Path) -> dict[str, str]:
    """解析 KEY=VALUE 凭据文件；忽略空行/注释，不展开变量。"""
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key:
            values[key] = value
    return values


def load_config(argv: argparse.Namespace) -> dict[str, str]:
    """解析 base_url / 凭据；缺失一律抛 TriageError(EXIT_CONFIG)。"""
    file_values = read_env_file(CREDS_FILE)

    def pick(*names: str) -> str:
        for name in names:
            value = os.environ.get(name) or file_values.get(name, "")
            if value:
                return value
        return ""

    base_url = (argv.base_url or pick("LOY_API_BASE") or DEFAULT_BASE_URL).strip()
    token = pick("LOY_ADMIN_TOKEN")
    user = pick("LOY_ADMIN_USER")
    password = pick("LOY_ADMIN_PASSWORD")

    if token:
        return {"base_url": base_url, "token": token}
    if user and password:
        return {"base_url": base_url, "user": user, "password": password}
    try:
        creds_display: Any = CREDS_FILE.relative_to(REPO_ROOT)
    except ValueError:
        creds_display = CREDS_FILE
    raise TriageError(
        "缺少管理端凭据：请设置 LOY_ADMIN_TOKEN，或 LOY_ADMIN_USER/LOY_ADMIN_PASSWORD，"
        f"或写入 {creds_display}（见 deploy/_admin_creds.env.example）",
        EXIT_CONFIG,
    )


# ─────────────────────────── HTTP ───────────────────────────


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """禁止跟随重定向（防被 302 引到内网/元数据地址）。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def _request_json(
    url: str,
    *,
    token: str = "",
    payload: Optional[dict[str, Any]] = None,
    timeout: float = 15.0,
) -> dict[str, Any]:
    """发一次请求并解析 JSON；网络/HTTP 异常统一转 TriageError。"""
    data = None
    # 2026-11-22：Cloudflare 对 urllib 默认 UA（Python-urllib/x.y）直接 403 Error 1010，
    # 与凭据无关；固定一个普通客户端 UA，避免巡检被 WAF 误杀（ADR-319）。
    headers = {
        "Accept": "application/json",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) LoyTriage/1.0",
    }
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = f"Bearer {token}"

    request = urllib.request.Request(url, data=data, headers=headers)
    try:
        with _OPENER.open(request, timeout=timeout) as response:
            body = response.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            detail = exc.read().decode("utf-8", errors="replace")[:200]
        except Exception:  # noqa: BLE001 — 只求可读证据
            detail = ""
        if exc.code in (401, 403):
            raise TriageError(
                f"鉴权失败 HTTP {exc.code}：token 无效/过期，或账号不是 admin/maintainer。{detail}",
                EXIT_CONFIG,
            ) from exc
        raise TriageError(f"HTTP {exc.code}：{url} {detail}", EXIT_NETWORK) from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise TriageError(f"网络不可达：{url}（{exc}）", EXIT_NETWORK) from exc

    try:
        parsed = json.loads(body)
    except ValueError as exc:
        raise TriageError(f"响应不是合法 JSON：{url}", EXIT_NETWORK) from exc
    if not isinstance(parsed, dict):
        raise TriageError(f"响应结构非对象：{url}", EXIT_NETWORK)
    return parsed


def login(base_url: str, user: str, password: str) -> str:
    """用户名+密码换 access token（15 分钟有效，单次运行足够）。"""
    payload = {"username": user, "password": password}
    body = _request_json(f"{base_url}/auth/login", payload=payload)
    token = str(body.get("access_token") or "")
    if not token:
        raise TriageError("登录响应缺少 access_token", EXIT_NETWORK)
    return token


def api_get(
    base_url: str, token: str, path: str, params: dict[str, Any]
) -> dict[str, Any]:
    query = urllib.parse.urlencode({k: v for k, v in params.items() if v not in (None, "")})
    return _request_json(f"{base_url}{path}?{query}", token=token)


# ─────────────────────────── 取数 ───────────────────────────


def fetch_anonymous(
    window_start: datetime,
    *,
    fetch_page: Callable[[int], dict[str, Any]],
    page_size: int = PAGE_SIZE,
) -> tuple[list[dict[str, Any]], bool]:
    """按 last_seen_at 倒序翻页，取窗口内的匿名错误行。

    服务端 `/admin/client-errors` **没有 since 参数**，只能倒序翻页到越界为止；
    故用 `fetch_page` 注入以便自检，真实实现见 `run()` 里的闭包。
    """
    rows: list[dict[str, Any]] = []
    truncated = False
    for page in range(1, MAX_ANON_PAGES + 1):
        body = fetch_page(page)
        items = body.get("items") or []
        if not isinstance(items, list) or not items:
            return rows, truncated
        stop = False
        for item in items:
            last_seen = digest_core.parse_ts(item.get("last_seen_at"))
            if last_seen is None or last_seen < window_start:
                # 倒序排列：第一条越界即说明后续全部越界。
                stop = True
                break
            rows.append(item)
        if stop:
            return rows, truncated
        if len(items) < page_size:
            return rows, truncated
    # 翻到上限仍有窗口内数据 ⇒ 本次统计为截断口径（显式披露）。
    truncated = True
    return rows, truncated


def fetch_diagnostics(
    since: datetime,
    *,
    fetch_page: Callable[[int], dict[str, Any]],
    page_size: int = PAGE_SIZE,
) -> tuple[list[dict[str, Any]], bool]:
    """取 `status=pending` 且 `last_seen_at >= since` 的诊断行（支持 since 参数）。"""
    rows: list[dict[str, Any]] = []
    truncated = False
    for page in range(1, MAX_DIAG_PAGES + 1):
        body = fetch_page(page)
        items = body.get("items") or []
        if not isinstance(items, list) or not items:
            return rows, truncated
        rows.extend(items)
        if len(items) < page_size:
            return rows, truncated
    truncated = True
    return rows, truncated


# ─────────────────────────── 摘要 ───────────────────────────


def build_digest(
    anon_rows: list[dict[str, Any]],
    diag_rows: list[dict[str, Any]],
    *,
    now: datetime,
    window_hours: int,
    max_age_days: int,
    anon_truncated: bool,
    diag_truncated: bool,
) -> dict[str, Any]:
    return digest_core.summarize(
        anon_rows,
        diag_rows,
        now=now,
        window_hours=window_hours,
        max_age_days=max_age_days,
        anonymous_truncated=anon_truncated,
        diagnostics_truncated=diag_truncated,
    )


def write_outputs(digest: dict[str, Any], out_dir: Path = OUT_DIR) -> tuple[Path, Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    md_path = out_dir / "latest.md"
    json_path = out_dir / "latest.json"
    md_path.write_text(digest_core.render_markdown(digest), encoding="utf-8")
    json_path.write_text(digest_core.render_json(digest), encoding="utf-8")
    return md_path, json_path


# ─────────────────────────── CLI ───────────────────────────


def run(argv: argparse.Namespace) -> int:
    config = load_config(argv)
    base_url = validate_base_url(config["base_url"], argv.allow_local)

    token = config.get("token") or login(base_url, config["user"], config["password"])
    now = datetime.now(timezone.utc)
    window_start = now - timedelta(hours=argv.window)
    gate_since = now - timedelta(days=argv.max_age_days)

    anon_rows, anon_truncated = fetch_anonymous(
        window_start,
        fetch_page=lambda page: api_get(
            base_url,
            token,
            "/admin/client-errors",
            {"page": page, "page_size": PAGE_SIZE},
        ),
    )
    diag_rows, diag_truncated = fetch_diagnostics(
        gate_since,
        fetch_page=lambda page: api_get(
            base_url,
            token,
            "/admin/diagnostics",
            {
                "status": "pending",
                "since": gate_since.replace(microsecond=0).isoformat(),
                "page": page,
                "page_size": PAGE_SIZE,
            },
        ),
    )

    digest = build_digest(
        anon_rows,
        diag_rows,
        now=now,
        window_hours=argv.window,
        max_age_days=argv.max_age_days,
        anon_truncated=anon_truncated,
        diag_truncated=diag_truncated,
    )
    md_path, json_path = write_outputs(digest)

    verdict = digest["verdict"]
    compact = digest_core.render_compact(digest)

    if argv.json:
        print(digest_core.render_json(digest))
    elif argv.checkpoint:
        # 只在「有新增指纹」或「闸会失败」时出声，其余静默（checkpoint 不刷屏）。
        if verdict["status"] == "fail" or digest["anonymous"]["new_fingerprints"] > 0:
            print(f"[报错巡检] {compact}")
            for row in digest["anonymous"]["top"][:3]:
                if row.get("is_new"):
                    print(f"  🆕 [{row['level']}] {row['event']} ×{row['count']} · {row['message']}")
    elif argv.check:
        print(compact)
        known_lines = annotate_known_issues(diag_rows, load_known_issues())
        for line in known_lines:
            print(line)
        print(f"（明细：{md_path.relative_to(REPO_ROOT)}）")
    else:
        print(digest_core.render_markdown(digest))
        known_lines = annotate_known_issues(diag_rows, load_known_issues())
        if known_lines:
            print("\n已知问题标注：")
            for line in known_lines:
                print(line)
        print(f"\n明细已写入 {md_path.relative_to(REPO_ROOT)} / {json_path.name}")

    if argv.check:
        return EXIT_UNHANDLED if verdict["status"] == "fail" else EXIT_OK
    return EXIT_OK


def self_test() -> int:
    """夹具自检：凭据解析、翻页停止条件、闸到退出码的映射（不联网）。"""
    failures: list[str] = []

    def check(name: str, condition: bool) -> None:
        if not condition:
            failures.append(name)

    # 1) 凭据文件解析（注释/空行/引号）
    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        creds = Path(tmp) / "c.env"
        creds.write_text(
            "# comment\n\nLOY_ADMIN_USER=bot\nLOY_ADMIN_PASSWORD='p=w'\nLOY_API_BASE=\"https://x/api\"\n",
            encoding="utf-8",
        )
        values = read_env_file(creds)
        check("creds.user", values.get("LOY_ADMIN_USER") == "bot")
        check("creds.quoted", values.get("LOY_ADMIN_PASSWORD") == "p=w")
        check("creds.base", values.get("LOY_API_BASE") == "https://x/api")

    # 2) 匿名翻页：越界即停（第 2 页首条已出窗口，不再请求第 3 页）
    now = datetime(2026, 11, 9, 1, 10, tzinfo=timezone.utc)
    window_start = now - timedelta(hours=24)
    calls: list[int] = []

    def fake_anon(page: int) -> dict[str, Any]:
        calls.append(page)
        if page == 1:
            return {
                "items": [
                    {"fingerprint": "a", "last_seen_at": "2026-11-09T00:30:00+00:00", "report_count": 1},
                    {"fingerprint": "b", "last_seen_at": "2026-11-08T23:00:00+00:00", "report_count": 1},
                ]
            }
        return {
            "items": [
                {"fingerprint": "old", "last_seen_at": "2026-11-07T00:00:00+00:00", "report_count": 1}
            ]
        }

    rows, truncated = fetch_anonymous(window_start, fetch_page=fake_anon, page_size=2)
    check("anon.rows=2", len(rows) == 2)
    check("anon.stop", calls == [1, 2])
    check("anon.not-truncated", truncated is False)

    # 3) 诊断翻页：不满一页即停
    diag_calls: list[int] = []

    def fake_diag(page: int) -> dict[str, Any]:
        diag_calls.append(page)
        return {
            "items": [
                {
                    "id": "d1",
                    "fingerprint": "f",
                    "level": "error",
                    "status": "pending",
                    "summary": "s",
                    "report_count": 1,
                    "first_seen_at": "2026-11-09T00:00:00+00:00",
                    "last_seen_at": "2026-11-09T00:00:00+00:00",
                }
            ]
        }

    diag_rows, diag_truncated = fetch_diagnostics(window_start, fetch_page=fake_diag, page_size=2)
    check("diag.rows=1", len(diag_rows) == 1)
    check("diag.stop", diag_calls == [1])
    check("diag.not-truncated", diag_truncated is False)

    # 4) 闸 → 退出码映射
    digest_fail = build_digest(
        [],
        diag_rows,
        now=now,
        window_hours=24,
        max_age_days=14,
        anon_truncated=False,
        diag_truncated=False,
    )
    check("gate.fail", digest_fail["verdict"]["status"] == "fail")
    check("gate.exit=1", (EXIT_UNHANDLED if digest_fail["verdict"]["status"] == "fail" else EXIT_OK) == 1)

    # 5) 缺凭据 → EXIT_CONFIG（构造空配置）
    original_env = {k: os.environ.pop(k, "") for k in ("LOY_ADMIN_TOKEN", "LOY_ADMIN_USER", "LOY_ADMIN_PASSWORD")}
    original_creds = CREDS_FILE
    try:
        globals()["CREDS_FILE"] = Path("__no_such_creds_file__")
        try:
            load_config(argparse.Namespace(base_url=""))
            check("config.missing-raises", False)
        except TriageError as exc:
            check("config.missing-code", exc.code == EXIT_CONFIG)
    finally:
        globals()["CREDS_FILE"] = original_creds
        for key, value in original_env.items():
            if value:
                os.environ[key] = value

    if failures:
        print(f"self-test FAILED：{len(failures)} 项")
        for name in failures:
            print(f"  - {name}")
        return 1
    print("self-test: 5/5 groups passed")
    return 0


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="客户端报错巡检（ADR-319）")
    parser.add_argument("--base-url", default="", help=f"管理端 API 根（默认 {DEFAULT_BASE_URL}）")
    parser.add_argument("--window", type=int, default=24, help="观察窗口小时数（默认 24）")
    parser.add_argument("--max-age-days", type=int, default=14, help="闸判定回看天数（默认 14）")
    parser.add_argument("--check", action="store_true", help="发版闸语义（exit 0/1/2/3）")
    parser.add_argument("--checkpoint", action="store_true", help="checkpoint 静默模式")
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    parser.add_argument("--allow-local", action="store_true", help="允许 loopback 目标（本机调试）")
    parser.add_argument("--self-test", action="store_true", help="内置夹具自检（不联网）")
    return parser.parse_args(argv)


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    if args.self_test:
        # 先跑共享核心的自检，再跑本脚本的适配器自检。
        core_code = digest_core.self_test()
        return core_code or self_test()
    try:
        return run(args)
    except TriageError as exc:
        print(f"[报错巡检] {exc}", file=sys.stderr)
        return exc.code
    except SystemExit as exc:  # validate_base_url 的显式拒绝
        print(f"[报错巡检] {exc}", file=sys.stderr)
        return EXIT_CONFIG


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
