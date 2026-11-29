#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""PreToolUse 守卫：拦截「自建出包」形态（交付流程规约 §A 的机械兜底）。

判定对象 = Bash 工具的 `command` 字符串。命中以下任一形态 ⇒ exit 2 拦截并给出正确命令：

1. 自建 cargo target 目录（`CARGO_TARGET_DIR=` 指向 `_loy_build` 之外且名字含 target）
2. 把 exe 复制/移动到 `_loy_build` 之外的「新目录」当新版本分发
3. `mkdir` 一个 `LoyBuild` / `adrNNN_` / `*_build` 之类的手工产物目录
4. 在 `desktop/src-tauri` 里直接 `cargo build --release`（不经 build_branch）

放行：`cargo test` / `cargo check` / `pnpm build` / `python tools/build_branch.py` /
读日志、adb、git 等一切正常操作。显式绕过：环境变量 `LOY_ALLOW_ADHOC_BUILD=1`
（或命令内联同赋值）；**只在本该被拦的命令上生效，并写入**
`tools/guards/bypass_log.jsonl`（谁/何时/理由/命中规则/命令摘要，RM-ARCH-011）。
理由建议设 `LOY_ALLOW_ADHOC_BUILD_REASON`，不设则记为「未提供理由」。

为什么用 exit code 而不是 JSON：ZCode 钩子对 stdout JSON 是严格 schema，
exit 2 = 明确 deny，语义最稳（见 zcode-guide/diagnosing-hooks）。

合规：✅ 只读 stdin、无网络；唯一副作用 = 真发生绕过时追加一行痕迹日志。
"""
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

ALLOW_ENV = "LOY_ALLOW_ADHOC_BUILD"
#: 绕过理由（可选，但写入痕迹时建议给）：tools/guards/bypass_log.jsonl 的 reason 字段。
REASON_ENV = "LOY_ALLOW_ADHOC_BUILD_REASON"
BYPASS_LOG_REL = Path("tools") / "guards" / "bypass_log.jsonl"
REASON = (
    "【交付流程规约 §A】检测到自建出包形态，已拦截。\n"
    "本项目出包只允许统一构建：\n"
    "  python tools/build_branch.py --ref <分支或commit>\n"
    "产物落 D:/VScodeWorkspace/_loy_build/artifacts/<版本>_<commit7>_<时间戳>/（自带 BUILD_INFO）。\n"
    "验证请按 docs/verify/generated/远征_<车>.md 的「站」组织（一次装包验多条）。\n"
    "确需临时绕过：设 LOY_ALLOW_ADHOC_BUILD=1 并在交付说明写明理由。"
)


def is_ad_hoc(command: str, ignore_env: bool = False) -> str:
    """返回命中的规则名（空串 = 放行）。

    `ignore_env=True` 时不认命令内联的 `LOY_ALLOW_ADHOC_BUILD=1`：用于回答
    「这条命令本来会被拦吗」——只有本来会被拦的绕过才值得留痕（否则每条 Bash 都写一行）。
    """
    cmd = command or ""

    # 环境变量绕过（命令内联形态）
    if not ignore_env and re.search(r"\bLOY_ALLOW_ADHOC_BUILD\s*=\s*1\b", cmd):
        return ""

    # 1) 自建 cargo target 目录（统一构建用 _loy_build/cargo-target）
    m = re.search(r"CARGO_TARGET_DIR\s*=\s*([^\s;&|]+)", cmd)
    if m and "_loy_build" not in m.group(1):
        return "custom-cargo-target"

    # 2) mkdir 手工产物目录
    if re.search(r"\bmkdir\b[^\n]*", cmd):
        for pat in (r"LoyBuild", r"/LoyBuild", r"adr\d{2,4}[_-]", r"[\\/]_?loy_build_release", r"[\\/]build_out[\\/]"):
            if re.search(pat, cmd):
                return "manual-artifact-dir"

    # 3) 复制 exe/dll/assets 到非 _loy_build 的「自建目录」
    if re.search(r"\b(cp|copy|Copy-Item|robocopy)\b", cmd, re.I):
        if re.search(r"\.exe\b", cmd, re.I) and "_loy_build" not in cmd:
            # 允许：构建脚本内部、备份、安装包路径
            if not re.search(r"(install|backup|\.bak|Downloads|_loy_build)", cmd, re.I):
                return "copy-exe-elsewhere"

    # 4) 在 desktop/src-tauri 直接 release 构建（不经统一构建）
    if re.search(r"desktop[\\/]src-tauri", cmd, re.I) and re.search(
        r"cargo\s+build[^\n]*--release", cmd, re.I
    ):
        return "direct-src-tauri-release-build"

    return ""


def _repo_root() -> Path:
    """定位仓库根：优先 ZCODE_PROJECT_DIR，其次 git toplevel，最后 cwd 向上找 .git。"""
    cand = os.environ.get("ZCODE_PROJECT_DIR")
    if cand and (Path(cand) / ".git").exists():
        return Path(cand)
    try:
        r = subprocess.run(
            ["git", "rev-parse", "--show-toplevel"],
            capture_output=True, text=True, timeout=5, check=False,
        )
        if r.returncode == 0 and r.stdout.strip():
            return Path(r.stdout.strip())
    except Exception:
        pass
    p = Path.cwd()
    for cur in (p, *p.parents):
        if (cur / ".git").exists():
            return cur
    return p


def _record_bypass(rule: str, command: str, source: str) -> None:
    """绕过留痕（RM-ARCH-011）：谁 / 何时 / 理由 / 命中规则 / 命令摘要。

    **只在本该被拦的命令被放行时**写一行；任何异常都不影响守卫结果（放行优先）。
    """
    try:
        reason = os.environ.get(REASON_ENV, "").strip() or "未提供理由（建议设 LOY_ALLOW_ADHOC_BUILD_REASON）"
        p = _repo_root()
        try:
            import getpass
            user = getpass.getuser()
        except Exception:
            user = "?"
        try:
            import socket
            host = socket.gethostname()
        except Exception:
            host = "?"
        rec = {
            "ts": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "gate": "build_path_guard",
            "reason": reason,
            "who": f"{os.environ.get('GIT_AUTHOR_NAME') or ''} | os:{user}@{host}".lstrip(" |"),
            "cwd": str(Path.cwd()),
            "source": source,
            "rule": rule,
            "command": command[:300],
        }
        log = Path(os.environ["LOY_BYPASS_LOG"]) if os.environ.get("LOY_BYPASS_LOG") else (p / BYPASS_LOG_REL)
        log.parent.mkdir(parents=True, exist_ok=True)
        with log.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
        sys.stderr.write(f"[build_path_guard] 绕过已留痕：{log}（规则 {rule}）\n")
    except Exception:
        pass


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except Exception:
        payload = None  # 读不到输入 ⇒ 放行（不打断）
    command = ""
    if isinstance(payload, dict) and (payload.get("tool_name") or "") == "Bash":
        command = (payload.get("tool_input") or {}).get("command") or ""
    if not command and not payload:
        return 0

    hit_without_env = is_ad_hoc(command, ignore_env=True) if command else ""
    env_bypass = os.environ.get(ALLOW_ENV) == "1"
    inline_bypass = bool(re.search(r"\bLOY_ALLOW_ADHOC_BUILD\s*=\s*1\b", command))
    if env_bypass or inline_bypass:
        # 只有「本来会被拦」的绕过才留痕，避免每条 Bash 都写一行
        if hit_without_env:
            _record_bypass(
                hit_without_env,
                command,
                "env:LOY_ALLOW_ADHOC_BUILD" if env_bypass else "inline:LOY_ALLOW_ADHOC_BUILD",
            )
        return 0

    if not hit_without_env:
        return 0
    sys.stderr.write(f"{REASON}\n命中规则：{hit_without_env}\n命令：{command[:200]}\n")
    return 2


if __name__ == "__main__":
    sys.exit(main())
