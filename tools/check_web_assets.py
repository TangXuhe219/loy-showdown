#!/usr/bin/env python3
"""出包资产闸（ADR-469 D4）：dist 逐项校验 `ASSET_MANIFEST.lst` 登记的运行时资产。

为什么需要（2026-12-12 实机 `nets=cell:0/leaf:0`）：三张价值网 ONNX 与 wasm 胶水是
**运行时 fetch/import 的静态资产**（不进 vite 打包图），任何一项没进 dist，功能都不报错、
只是静默降级——军师 Worker 退化成纯 rollout（实测吞吐 ≈22 模拟/s，判据 ≥1000），
包看起来「能跑」，实际是假绿。出包期把「缺资产」从运行时静默变成构建硬失败。

口径（与 tools/build_branch.py 一致）：
- `--root` = 出包用的 dist 目录（`desktop/web/packages/desktop-app/dist`）；
- `--manifest` 缺省 = 本仓 `desktop/web/packages/desktop-app/public/ASSET_MANIFEST.lst`
  （构建期应显式传 worktree 里的那份——清单属于被构建 commit）；
- 清单一行一个相对路径（`#` 开头为注释，空行忽略）；逐项必须**是文件**（目录不算）。

退出码：0 齐全 / 1 缺项 / 2 清单或根目录缺失（参数错）。

用法：
  python -I tools/check_web_assets.py --root <dist>
  python -I tools/check_web_assets.py --root <dir> --manifest <lst>
  python -I tools/check_web_assets.py --selftest
"""
from __future__ import annotations

import argparse
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
DEFAULT_MANIFEST = REPO / "desktop/web/packages/desktop-app/public/ASSET_MANIFEST.lst"


def read_manifest(path: Path) -> list[str]:
    """读清单 → 相对路径列表（忽略注释/空行；反斜杠归一，容 Windows 手写）。"""
    entries: list[str] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        rel = line.strip()
        if not rel or rel.startswith("#"):
            continue
        entries.append(rel.replace("\\", "/"))
    return entries


def verify(root: Path, manifest: Path) -> tuple[int, list[str]]:
    """校验 root 下清单逐项存在；返回 (退出码, 输出行)。"""
    if not manifest.is_file():
        return 2, [f"[asset-gate] 缺资产清单：{manifest}"]
    if not root.is_dir():
        return 2, [f"[asset-gate] 缺校验根目录：{root}"]
    entries = read_manifest(manifest)
    if not entries:
        return 2, [f"[asset-gate] 资产清单为空：{manifest}"]
    missing = [rel for rel in entries if not (root / rel).is_file()]
    if missing:
        lines = [
            f"[asset-gate] FAIL：{root} 缺 {len(missing)}/{len(entries)} 项资产"
            "（包内将 404，wasm 胶水 / 价值网静默降级 -> 军师纯 rollout）："
        ]
        lines += [f"  - {rel}" for rel in missing]
        lines.append(f"[asset-gate] 清单来源：{manifest}")
        return 1, lines
    return 0, [f"[asset-gate] OK：{len(entries)} 项资产齐全 @ {root}"]


def selftest() -> int:
    """夹具自测：齐全 → 0；删一项 → 1 且列出该项；缺清单 → 2。"""
    with tempfile.TemporaryDirectory(prefix="loy-asset-gate-") as tmp:
        base = Path(tmp)
        root = base / "dist"
        (root / "wasm").mkdir(parents=True)
        (root / "models").mkdir(parents=True)
        entries = [
            "wasm/battle-core.js",
            "wasm/battle-core_bg.wasm",
            "models/value_net_v2_3008_observed_cell.onnx",
        ]
        manifest = base / "ASSET_MANIFEST.lst"
        manifest.write_text("\n".join(entries) + "\n", encoding="utf-8")
        for rel in entries:
            (root / rel).write_bytes(b"fixture")

        code, out = verify(root, manifest)
        if code != 0:
            print("\n".join(out))
            print(f"[asset-gate] selftest FAIL：齐全夹具应 PASS(0)，实得 {code}")
            return 1

        (root / entries[1]).unlink()
        code, out = verify(root, manifest)
        if code != 1 or not any(entries[1] in line for line in out):
            print("\n".join(out))
            print(f"[asset-gate] selftest FAIL：缺一夹具应 FAIL(1) 且列出缺失项，实得 {code}")
            return 1

        code, out = verify(root, base / "no-such.lst")
        if code != 2:
            print("\n".join(out))
            print(f"[asset-gate] selftest FAIL：缺清单应退出 2，实得 {code}")
            return 1

    print("[asset-gate] selftest OK（齐全=0 / 缺一=1 并列出缺失项 / 缺清单=2）")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="出包资产闸（ADR-469 D4）")
    ap.add_argument("--root", default="", help="待校验的 dist 目录（缺省仅用于 --selftest）")
    ap.add_argument("--manifest", default=str(DEFAULT_MANIFEST),
                    help="资产清单（缺省 = desktop-app/public/ASSET_MANIFEST.lst）")
    ap.add_argument("--selftest", action="store_true", help="跑夹具自测（不校验真实 dist）")
    args = ap.parse_args()

    if args.selftest:
        return selftest()
    if not args.root:
        ap.error("需要 --root（或 --selftest）")
    code, lines = verify(Path(args.root).resolve(), Path(args.manifest).resolve())
    print("\n".join(lines))
    return code


if __name__ == "__main__":
    raise SystemExit(main())
