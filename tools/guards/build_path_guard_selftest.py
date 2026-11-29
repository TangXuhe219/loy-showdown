# -*- coding: utf-8 -*-
"""`build_path_guard.py` 自测（拦 / 放 / 绕过三态）。

用法：python tools/guards/build_path_guard_selftest.py
门禁：退出码 0 = 全通过（可挂 checkpoint 或 CI）。
"""
import json
import os
import subprocess
import sys

GUARD = os.path.join(os.path.dirname(os.path.abspath(__file__)), "build_path_guard.py")

CASES = [
    # (命令, 期望 exit)  2 = 拦截，0 = 放行
    ("CARGO_TARGET_DIR=D:/x/tauri_target2 cargo build --release", 2),
    ("mkdir -p D:/LoyBuild/adr306_x && cp a.exe D:/LoyBuild/", 2),
    ("cd desktop/src-tauri && cargo build --release", 2),
    ("cp build/loy.exe D:/SomeNewDir/loy.exe", 2),
    ("cargo test -p protocol-wire --lib", 0),
    ("pnpm build", 0),
    ("python tools/build_branch.py --ref master", 0),
    ("git status --short", 0),
    ("adb devices", 0),
]


def run(cmd: str, env_extra: dict | None = None) -> int:
    env = dict(os.environ)
    env.pop("LOY_ALLOW_ADHOC_BUILD", None)
    if env_extra:
        env.update(env_extra)
    payload = json.dumps({"tool_name": "Bash", "tool_input": {"command": cmd}})
    p = subprocess.run(
        [sys.executable, GUARD], input=payload.encode("utf-8"), capture_output=True, env=env
    )
    return p.returncode


def main() -> int:
    bad = 0
    for cmd, want in CASES:
        got = run(cmd)
        ok = got == want
        print(("ok  " if ok else "FAIL") + f"  exit={got} want={want}  {cmd}")
        bad += 0 if ok else 1
    bypass = run("CARGO_TARGET_DIR=D:/x/tauri_target2 cargo build", {"LOY_ALLOW_ADHOC_BUILD": "1"})
    ok = bypass == 0
    print(("ok  " if ok else "FAIL") + f"  exit={bypass} want=0  [绕过开关]")
    bad += 0 if ok else 1
    print("SELFTEST", "PASS" if bad == 0 else f"FAIL({bad})")
    return 0 if bad == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
