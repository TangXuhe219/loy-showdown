# -*- coding: utf-8 -*-
"""Step B 迁移脚本：把共享仓库/ServerConfig/TempLineupStore 下沉 :core:data
并批量重定向全仓 import。仅用显式 UTF-8 读写，杜绝 mojibake（git-safety 红线）。
用法：python stepb_migrate.py
"""
import pathlib

ROOT = pathlib.Path(r"d:\VSCodeWorkspace\loy_showdown\android")

# 全局精确替换（仅三个已知模式，避免误伤仍留在 app 的 SettingsDataStore 等）
REPLACEMENTS = [
    ("com.loyshowdown.app.data.repository", "com.loyshowdown.core.data.repository"),
    ("com.loyshowdown.app.data.constants.ServerConfig", "com.loyshowdown.core.data.constants.ServerConfig"),
    ("com.loyshowdown.app.data.TempLineupStore", "com.loyshowdown.core.data.TempLineupStore"),
]

CORE = ROOT / "core/data/src/main/java/com/loyshowdown/core/data"
REPO_DIR = CORE / "repository"
SERVER = CORE / "constants/ServerConfig.kt"
TEMPST = CORE / "TempLineupStore.kt"


def read(p):
    return p.read_text(encoding="utf-8")


def write(p, s):
    p.write_text(s, encoding="utf-8")


def main():
    changed = 0
    # 1) 全局替换所有 .kt（app + core + feature，含 app/src/test）
    for p in ROOT.rglob("*.kt"):
        if not p.is_file():
            continue
        s = read(p)
        orig = s
        for old, new in REPLACEMENTS:
            s = s.replace(old, new)
        if s != orig:
            write(p, s)
            changed += 1
            print("G ", p.relative_to(ROOT))

    # 2) 下沉仓库：去 internal（顶层类需 public 使 app/feature 跨模块可见）
    for p in REPO_DIR.glob("*.kt"):
        s = read(p)
        if "package com.loyshowdown.core.data.repository" not in s:
            print("WARN package mismatch:", p.name)
        ns = s.replace("internal class ", "class ")
        if ns != s:
            write(p, ns)
            print("I(repo-minify)", p.name)

    # 3) ServerConfig：package + internal object + BuildConfig(自身模块 DEBUG)
    s = read(SERVER)
    s = s.replace("package com.loyshowdown.app.data.constants", "package com.loyshowdown.core.data.constants")
    s = s.replace("internal object ServerConfig", "object ServerConfig")
    s = s.replace("com.loyshowdown.app.BuildConfig.DEBUG", "BuildConfig.DEBUG")
    if "import com.loyshowdown.core.data.BuildConfig" not in s:
        s = s.replace(
            "package com.loyshowdown.core.data.constants",
            "package com.loyshowdown.core.data.constants\n\nimport com.loyshowdown.core.data.BuildConfig",
            1,
        )
    write(SERVER, s)
    print("I ServerConfig")

    # 4) TempLineupStore：package + internal class
    s = read(TEMPST)
    s = s.replace("package com.loyshowdown.app.data", "package com.loyshowdown.core.data")
    s = s.replace("internal class TempLineupStore", "class TempLineupStore")
    write(TEMPST, s)
    print("I TempLineupStore")

    # 5) 校验 mojibake
    bad = [p.relative_to(ROOT).as_posix() for p in ROOT.rglob("*.kt") if p.is_file() and "\ufffd" in read(p)]
    if bad:
        print("MOJIBAKE detected:", bad)
    else:
        print("No mojibake introduced.")
    print("Files changed (global):", changed)


if __name__ == "__main__":
    main()
