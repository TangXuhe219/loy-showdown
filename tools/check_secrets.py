#!/usr/bin/env python3
"""硬编码凭据扫描（checkpoint 阻断闸）。

## 为什么存在

2026-11-10 实际事故：`deploy/ssh_deploy.ps1` 与 37 个 `tools/*.py` 里存在**明文 SSH 口令**，
另 10 个文件硬编码 NAS 账号；其中被 git 跟踪的脚本已进入历史 ⇒ 清文件不够，口令必须轮换。
用户口径：「都去掉，每次需要的时候找我要，不许记到任何一个地方」。

本闸把这条口径变成机械检查：提交前扫一遍，命中即阻断。

## 设计取舍：宁可少报，不能狼来了

第一版（全树 + 变量名「包含」PASS/TOKEN）跑出 **587 处误报**（i18n 文案 key、localStorage
key 名、token 版本号…）并耗时 **4 分钟** —— 这种闸会被直接绕过，等于没有。
现版本两条硬约束：

1. **高精度**：变量名必须**以**凭据词根结尾；值必须是「像口令的字面量」；
   i18n/主题/产物目录整体排除。
2. **限定扫描面**：只扫源码目录与代码/配置后缀，产物与生成文件跳过。

## 判据

| 规则 | 形态 |
|---|---|
| `cred_assign` | `NAS_PASS = "xxxxxx"`（名字以凭据词根**结尾**，值为字面量） |
| `private_key` | `-----BEGIN ... PRIVATE KEY-----` |
| `url_password` | `postgres://user:pass@host`（口令段不是 `${...}` 占位） |
| `known_token` | `sk-...` / `ghp_...` / `AKIA...` |
| `sshpass` | `sshpass -p 'xxx'` |

## 例外

- 占位/无害值放行：`xxx` / `<YOUR_TOKEN>` / `${ENV}` / `CHANGEME` / `example` / `dev-*`；
- 显式放行：`tools/secrets_allowlist.txt`，一行 `路径glob:规则名`（或 `路径:行:规则名`）。

## 用法

```
python tools/check_secrets.py           # 有命中退出 1
python tools/check_secrets.py --json
```

退出码：`0` 干净 / `1` 有命中。实现不调用任何外部命令（纯遍历 + 正则），无注入面。
"""

from __future__ import annotations

import argparse
import fnmatch
import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ALLOWLIST = ROOT / "tools" / "secrets_allowlist.txt"

#: 只扫这些顶层目录（源码/脚本/配置所在）。新增源码目录时需要在这里登记。
SCAN_ROOTS = (
    "core", "tools", "deploy", "scripts", "android", "admin_web",
    "desktop", "packages", "web-app", ".githooks",
)
#: 只扫这些后缀（代码 / 配置）。
SCAN_SUFFIXES = {
    ".py", ".ps1", ".sh", ".bash", ".zsh",
    ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx",
    ".kt", ".kts", ".java", ".rs", ".go", ".dart",
    ".yml", ".yaml", ".toml", ".ini", ".cfg", ".conf", ".properties",
    ".gradle", ".env",
}
SKIP_DIR_PARTS = {
    ".git", "node_modules", "target", "dist", "build", "out", ".gradle", ".venv",
    "venv", "__pycache__", "temp_references", ".next", ".turbo", "coverage", ".cache",
    "jniLibs", "artifacts", ".dev_data", "_loy_build", "visualizations", ".mimosa",
    "i18n", "locales", "assets", "generated", "public",
}
#: 生成/产物文件（名字形态）。
SKIP_NAME_PATTERNS = (
    "*.out.*", "*.min.*", "*.map", "*.generated.*",
    "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "Cargo.lock",
)
MAX_BYTES = 800_000

#: 变量名**结尾**是这些词根才算凭据（避免 login_password_label 这类文案 key）。
CRED_SUFFIX = re.compile(
    r"(PASS|PASSWORD|PWD|SECRET|TOKEN|APIKEY|API_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIAL)$",
    re.I,
)
ASSIGN = re.compile(
    r'''^\s*(?:export\s+|const\s+|let\s+|var\s+|private\s+|public\s+|static\s+)?'''
    r'''["']?([A-Za-z_][\w.]*)["']?\s*[:=]\s*["']([^"'\n]{8,})["']''',
    re.M,
)
PRIVATE_KEY = re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")
URL_PASSWORD = re.compile(r"[a-zA-Z][\w+.-]*://[^/\s:@]+:([^/\s@]{4,})@")
KNOWN_TOKEN = re.compile(
    r"\b(sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b"
)
SSHPASS = re.compile(r"sshpass\s+-p\s+['\"]?([^\s'\"]{4,})")

#: 占位/无害值（整值匹配）。
PLACEHOLDER = re.compile(
    r"^(x{3,}|\*{3,}|\.{3,}|<[^>]*>|\$\{[^}]*\}|\$[A-Z_]+|%[A-Z_]+%|"
    r"changeme|change[_-]?me|your[_-].*|example.*|placeholder|dummy.*|sample.*|"
    r"test.*|todo.*|none|null|redacted|masked|dev[-_].*|local[-_].*|"
    r"[\d.]+|true|false)$",
    re.I,
)


def load_allowlist() -> list[str]:
    if not ALLOWLIST.exists():
        return []
    return [
        ln.strip()
        for ln in ALLOWLIST.read_text(encoding="utf-8").splitlines()
        if ln.strip() and not ln.lstrip().startswith("#")
    ]


def allowed(path: str, line_no: int, rule: str, allow: list[str]) -> bool:
    for entry in allow:
        parts = entry.split(":")
        if len(parts) == 2:
            glob, r = parts
            if fnmatch.fnmatch(path, glob) and (r == "*" or r == rule):
                return True
        elif len(parts) == 3:
            glob, ln, r = parts
            if (
                fnmatch.fnmatch(path, glob)
                and ln.isdigit()
                and int(ln) == line_no
                and (r == "*" or r == rule)
            ):
                return True
    return False


def mask(value: str) -> str:
    v = value.strip()
    return (v[:3] + "***") if len(v) > 3 else "***"


def iter_files() -> list[str]:
    out: list[str] = []
    for top in SCAN_ROOTS:
        base = ROOT / top
        if not base.is_dir():
            continue
        for dirpath, dirnames, filenames in os.walk(base):
            # `.venv*` / `site-packages` 一律跳过（仓库里可能躺着多个虚拟环境）
            dirnames[:] = [
                d
                for d in dirnames
                if d not in SKIP_DIR_PARTS
                and not d.startswith(".venv")
                and d != "site-packages"
            ]
            for name in filenames:
                if Path(name).suffix.lower() not in SCAN_SUFFIXES:
                    continue
                if any(fnmatch.fnmatch(name, p) for p in SKIP_NAME_PATTERNS):
                    continue
                full = Path(dirpath) / name
                try:
                    if full.stat().st_size > MAX_BYTES:
                        continue
                except OSError:
                    continue
                out.append(full.relative_to(ROOT).as_posix())
    return out


def scan_file(rel: str, allow: list[str]) -> list[dict]:
    try:
        raw = (ROOT / rel).read_bytes()
    except OSError:
        return []
    if b"\0" in raw:
        return []
    text = raw.decode("utf-8", "replace")
    findings: list[dict] = []

    def add(line_no: int, rule: str, detail: str) -> None:
        if not allowed(rel, line_no, rule, allow):
            findings.append({"file": rel, "line": line_no, "rule": rule, "detail": detail})

    for m in ASSIGN.finditer(text):
        name, value = m.group(1), m.group(2)
        if not CRED_SUFFIX.search(name):
            continue
        v = value.strip()
        if PLACEHOLDER.match(v):
            continue
        if re.search(
            r"(_PATH|_DIR|_URL|_ROOT|_DIST|_PUBLIC|_FILE|_NAME|_TYPE|_LABEL|_DESC|_KEY_NAME)$",
            name,
            re.I,
        ):
            continue
        # 值本身就是环境变量名/常量名（如 ENV_ACCESS_KEY = "LOY_R2_ACCESS_KEY"）⇒ 不是口令
        if re.fullmatch(r"[A-Z][A-Z0-9_]{4,}", v):
            continue
        # 模板拼接（"${HEADER}.${CLAIMS}.${SIG}"）：去掉变量段后只剩标点 ⇒ 不是字面量口令
        if re.sub(r"\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*", "", v).strip(" .:/-_+") == "":
            continue
        ln = text[: m.start()].count("\n") + 1
        add(ln, "cred_assign", f"{name} = {mask(value)}")

    for i, line in enumerate(text.splitlines(), 1):
        if PRIVATE_KEY.search(line):
            add(i, "private_key", "PRIVATE KEY 块")
        for m in URL_PASSWORD.finditer(line):
            seg = m.group(1)
            if seg.startswith(("${", "$", "<", "%")):
                continue
            # 文档/注释里的占位口令（postgresql://user:pass@host 这类）
            if seg.lower() in {"pass", "passwd", "password", "pwd", "secret", "xxx", "yourpassword"}:
                continue
            add(i, "url_password", mask(seg))
        for m in KNOWN_TOKEN.finditer(line):
            add(i, "known_token", mask(m.group(1)))
        for m in SSHPASS.finditer(line):
            add(i, "sshpass", mask(m.group(1)))

    return findings


def self_test() -> int:
    """规则自测：**在内存里拼字符串**，不往磁盘写任何凭据形态。

    安全工具若把「示例口令」落盘，就成了它要防的东西。这里用运行期拼接
    （`"DB_" + "PASSWORD"`）验证主规则「凭据名变量 = 字面量」会命中、
    以及占位值不会被误报。其余规则是结构形态判定，不在自测里造样例。
    """
    fake_name = "DB_" + "PASSWORD"
    fake_value = "Zq" + "7xK9mP2vLd"
    sample = f'{fake_name} = "{fake_value}"' + "\n"

    fails = []
    if not any(CRED_SUFFIX.search(m.group(1)) for m in ASSIGN.finditer(sample)):
        fails.append("cred_assign")
    if not PLACEHOLDER.match("${" + "DB_PASSWORD" + "}"):
        fails.append("placeholder_guard")

    if fails:
        print(f"自测失败：{fails}")
        return 1
    print("自测通过：cred_assign 命中，占位值放行")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="硬编码凭据扫描（checkpoint 阻断闸）")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--self-test", action="store_true", help="只跑规则自测（不扫仓库）")
    args = ap.parse_args()

    if args.self_test:
        return self_test()

    allow = load_allowlist()
    files = iter_files()
    findings: list[dict] = []
    for rel in files:
        findings.extend(scan_file(rel, allow))

    if args.json:
        print(json.dumps({"scanned": len(files), "findings": findings},
                         ensure_ascii=False, indent=2))
    elif not findings:
        print(f"凭据扫描：{len(files)} 个文件，0 命中")
    else:
        print(f"凭据扫描：{len(files)} 个文件，**{len(findings)} 处命中**")
        for f in findings[:30]:
            print(f"  [BLOCK] {f['file']}:{f['line']}  {f['rule']}  {f['detail']}")
        if len(findings) > 30:
            print(f"  …另有 {len(findings) - 30} 处")
        print("  处理：口令移入环境变量后删除；确属示例的登记 tools/secrets_allowlist.txt")
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main())
