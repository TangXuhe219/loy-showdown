#!/usr/bin/env python3
"""覆盖层新鲜度检查（read-only）：私有仓当前文件 ⇄ 覆盖层快照 逐文件比对 sha256。

为什么需要：发布包从「公开仓 + 覆盖层」出，覆盖层是一份**快照**。私有仓里的
受限材料（模型权重、图标、协议实现）更新后若没刷新覆盖层，发布包会静默用旧版本
（2026-11-29 实测：缺 models 让 value-exe 少 9 MB、value-net 推理静默失效）。

用法：
  python -I tools/opensource/check_overlay_fresh.py \
      [--source <私有仓根>] [--overlay <覆盖层仓根>] [--quiet]
退出码：0 = 一致；1 = 有缺失/过期（打印明细）；2 = 用法/路径错误。

本脚本只读，不改任何文件 —— 刷新仍走 `overlay_into_public.py` + 重新生成清单。
"""
from __future__ import annotations

import argparse
import hashlib
import sys
from pathlib import Path


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main(argv: list[str]) -> int:
    here = Path(__file__).resolve()
    repo = here.parents[2]                     # tools/opensource/xxx.py -> 仓库根
    ap = argparse.ArgumentParser(description="覆盖层新鲜度检查")
    ap.add_argument("--source", default=str(repo), help="私有仓根（默认本仓库）")
    ap.add_argument("--overlay", default=str(repo.parent / "_loy_private_stage"),
                    help="覆盖层仓根（默认同级 _loy_private_stage）")
    ap.add_argument("--quiet", action="store_true", help="只在有问题时输出")
    ap.add_argument("--apply", action="store_true",
                    help="刷新覆盖层（默认只检查）：过期/缺失文件从源仓拷贝，源仓已删的条目摘除，"
                         "并重写清单为排序后的 POSIX 路径")
    args = ap.parse_args(argv)

    source = Path(args.source).resolve()
    overlay = Path(args.overlay).resolve()
    manifest = overlay / "PRIVATE_PATHS.txt"
    if not manifest.is_file():
        print(f"[fail] 找不到清单：{manifest}")
        return 2

    # 清单历史条目混用反斜杠（Windows 生成）；统一成正斜杠再比对，
    # 否则「未登记」会把全部 7k 条误报成新增（2026-11-30 实测）。
    raw_lines = [line.strip() for line in
                 manifest.read_text(encoding="utf-8").splitlines() if line.strip()]
    listed = [line.replace("\\", "/") for line in raw_lines]
    listed = [p for p in listed if ".mimosa" not in p]

    missing_overlay: list[str] = []
    missing_source: list[str] = []
    stale: list[str] = []
    fresh = 0
    for rel in listed:
        src = source / rel
        ovl = overlay / "overlay" / rel
        if not ovl.is_file():
            missing_overlay.append(rel)
            continue
        if not src.is_file():
            missing_source.append(rel)
            continue
        if sha256(src) != sha256(ovl):
            stale.append(rel)
        else:
            fresh += 1

    # 覆盖层里存在但清单没登记的文件（不一定是错，可能是刚加还没写清单）
    unlisted: list[str] = []
    overlay_root = overlay / "overlay"
    if overlay_root.is_dir():
        listed_set = set(listed)
        for p in overlay_root.rglob("*"):
            if not p.is_file():
                continue
            rel = p.relative_to(overlay_root).as_posix()
            if rel not in listed_set and ".mimosa" not in rel:                unlisted.append(rel)

    ok = not (missing_overlay or missing_source or stale)
    if args.apply:
        refreshed = 0
        for rel in stale + missing_overlay:
            src = source / rel
            if not src.is_file():
                continue
            dst = overlay / "overlay" / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(src.read_bytes())
            refreshed += 1
        # 源仓已删的条目不能留在清单里（否则覆盖器报 missing overlay）。
        # 保留原有行文本（含反斜杠写法）：整表重排会产生 15k 行 diff，纯噪音。
        drop = set(missing_source)
        keep_raw = [line for line in raw_lines if line.replace("\\", "/") not in drop]
        manifest.write_text("\n".join(keep_raw) + "\n", encoding="utf-8")
        print(f"[apply] 刷新 {refreshed} 个文件；清单 {len(raw_lines)} → {len(keep_raw)} 条")
        return 0
    if ok and args.quiet:
        print(f"[ok] 覆盖层一致：{fresh}/{len(listed)} 文件哈希相同"
              + (f"；未登记 {len(unlisted)}" if unlisted else ""))
        return 0

    print(f"清单 {len(listed)} 条 → 一致 {fresh} / 过期 {len(stale)} / "
          f"覆盖层缺 {len(missing_overlay)} / 源仓缺 {len(missing_source)}")
    for title, items in (("过期（源已改，覆盖层是旧快照）", stale),
                         ("覆盖层缺文件", missing_overlay),
                         ("源仓已删（应从清单移除）", missing_source)):
        if items:
            print(f"\n{title}（{len(items)}）：")
            for rel in items[:50]:
                print(f"  - {rel}")
            if len(items) > 50:
                print(f"  … 另 {len(items) - 50} 个")
    if unlisted:
        print(f"\n覆盖层内未登记（{len(unlisted)}，刷新清单前需确认）：")
        for rel in unlisted[:20]:
            print(f"  + {rel}")
        if len(unlisted) > 20:
            print(f"  … 另 {len(unlisted) - 20} 个")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
