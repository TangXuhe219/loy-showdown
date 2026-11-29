# -*- coding: utf-8 -*-
"""regions 标定档 双份同步工具（仓库源 ↔ 运行时档）。

背景（2026-10-12 事故）：标定页读写都锚定 exe 旁的 assets/config（运行时档），
仓库源码 assets/config 是另一份，两侧独立演化导致「仓库能量修复没到运行时、
运行时标定没回仓库」的双向失 sync。

本工具做两件事：
  1. diff  —— 全量对比两目录所有 regions_*.json 的区域级差异
  2. merge —— 以一侧整档为基底，把另一侧指定区域条目覆盖进来（区域级合并），
             产出合并结果后**同时写回两侧**，两侧立即可 converge

用法：
  # 全量差异报告
  python tools/sync_region_profiles.py diff \\
      --repo-dir assets/config --runtime-dir desktop/src-tauri/target/release/assets/config

  # 区域级合并：runtime 整档为基底 + repo 的 ally 能量两区域覆盖，写回两侧
  python tools/sync_region_profiles.py merge \\
      --repo-dir assets/config --runtime-dir desktop/src-tauri/target/release/assets/config \\
      --file "regions_pc_1_78(2560x1440).json" \\
      --base runtime --overlay-from repo \\
      --regions ally_pet_energy,battle7_ally_pet_energy

合并前自动把两侧原文件备份到 %TEMP%/region_profile_backup/<时间戳>/。
JSON 解析失败 / 区域 id 缺失即报错退出，不写半套。
"""
import argparse
import json
import shutil
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
DEFAULT_REPO_DIR = REPO / "assets" / "config"
DEFAULT_RUNTIME_DIR = REPO / "desktop" / "src-tauri" / "target" / "release" / "assets" / "config"

RATIO_FIELDS = ("left_ratio", "top_ratio", "width_ratio", "height_ratio")


def load_config(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        sys.exit(f"[ERR] 文件不存在: {path}")
    except json.JSONDecodeError as e:
        sys.exit(f"[ERR] JSON 解析失败 {path}: {e}")


def region_diff(a: dict, b: dict) -> dict:
    """区域级 diff：返回 {id: {field: (va, vb)}}（仅列有差异的字段）。"""
    out = {}
    for rid in sorted(set(a) | set(b)):
        ra, rb = a.get(rid), b.get(rid)
        if ra is None or rb is None:
            out[rid] = {"<存在性>": ("仅一侧" if ra else "仅另一侧",)}
            continue
        fields = {
            f: (ra.get(f), rb.get(f))
            for f in RATIO_FIELDS
            if abs((ra.get(f) or 0.0) - (rb.get(f) or 0.0)) >= 1e-6
        }
        if fields:
            out[rid] = fields
    return out


def cmd_diff(args: argparse.Namespace) -> None:
    repo_dir, rt_dir = Path(args.repo_dir), Path(args.runtime_dir)
    names = sorted(set(p.name for p in repo_dir.glob("regions_*.json"))
                   | set(p.name for p in rt_dir.glob("regions_*.json")))
    total_diff_files = 0
    for name in names:
        pa, pb = repo_dir / name, rt_dir / name
        if not pa.exists() or not pb.exists():
            print(f"[只单侧] {name}  repo={'有' if pa.exists() else '无'} runtime={'有' if pb.exists() else '无'}")
            total_diff_files += 1
            continue
        ca, cb = load_config(pa), load_config(pb)
        d = region_diff(ca.get("regions", {}), cb.get("regions", {}))
        if d:
            total_diff_files += 1
            print(f"[不同] {name}: {len(d)} 个区域有差异")
            for rid, fields in d.items():
                for f, (va, vb) in fields.items():
                    print(f"    {rid}.{f}: repo={va} runtime={vb}")
        else:
            print(f"[一致] {name}")
    print(f"\n共 {len(names)} 个档位文件，{total_diff_files} 个有差异/单侧。")


def backup(files: list[Path]) -> Path:
    dst = Path.home() / "AppData" / "Local" / "Temp" / "region_profile_backup" / time.strftime("%Y%m%d_%H%M%S")
    dst.mkdir(parents=True, exist_ok=True)
    for f in files:
        if f.exists():
            shutil.copy2(f, dst / (f.parent.name + "__" + f.name))
    return dst


def cmd_merge(args: argparse.Namespace) -> None:
    repo_dir, rt_dir = Path(args.repo_dir), Path(args.runtime_dir)
    name = args.file
    pa, pb = repo_dir / name, rt_dir / name
    if not pa.exists() or not pb.exists():
        sys.exit(f"[ERR] 两侧文件必须都存在: {pa} / {pb}")
    ca, cb = load_config(pa), load_config(pb)
    ra, rb = ca.get("regions"), cb.get("regions")
    if not isinstance(ra, dict) or not isinstance(rb, dict):
        sys.exit("[ERR] regions 结构不是 dict，拒绝合并")

    src, dst = (ra, rb) if args.overlay_from == "repo" else (rb, ra)
    missing = [rid for rid in args.regions if rid not in src]
    if missing:
        sys.exit(f"[ERR] 覆盖来源侧缺区域 id: {missing}")

    dst.update({rid: json.loads(json.dumps(src[rid])) for rid in args.regions})  # 深拷贝覆盖

    # 两侧统一写回同一份合并结果（coordinate 顶层元数据保留各自基底侧的）
    merged_regions = rb if args.base == "runtime" else ra
    base_cfg = cb if args.base == "runtime" else ca
    base_cfg["regions"] = merged_regions
    text = json.dumps(base_cfg, ensure_ascii=False, indent=2)

    bak = backup([pa, pb])
    pa.write_text(text, encoding="utf-8")
    pb.write_text(text, encoding="utf-8")
    print(f"[OK] 已合并并写回两侧（基底={args.base}，覆盖 {len(args.regions)} 区域: {args.regions}）")
    print(f"[OK] 备份在: {bak}")
    # 复核
    for p in (pa, pb):
        check = load_config(p)
        print(f"[复核] {p}: {len(check['regions'])} 区域, "
              f"ally能量left={check['regions'].get('ally_pet_energy', {}).get('left_ratio')}")


def main() -> None:
    ap = argparse.ArgumentParser(description="regions 标定档双份同步（仓库源 ↔ 运行时档）")
    ap.add_argument("mode", choices=["diff", "merge"])
    ap.add_argument("--repo-dir", default=str(DEFAULT_REPO_DIR))
    ap.add_argument("--runtime-dir", default=str(DEFAULT_RUNTIME_DIR))
    ap.add_argument("--file", help="merge: 档位文件名")
    ap.add_argument("--base", choices=["repo", "runtime"], default="runtime", help="merge: 整档基底侧")
    ap.add_argument("--overlay-from", choices=["repo", "runtime"], default="repo", help="merge: 区域覆盖来源侧")
    ap.add_argument("--regions", help="merge: 逗号分隔的区域 id 列表")
    args = ap.parse_args()

    if args.mode == "diff":
        cmd_diff(args)
    else:
        if not (args.file and args.regions):
            sys.exit("[ERR] merge 需要 --file 与 --regions")
        args.regions = [r.strip() for r in args.regions.split(",") if r.strip()]
        cmd_merge(args)


if __name__ == "__main__":
    main()
