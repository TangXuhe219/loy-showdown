# -*- coding: utf-8 -*-
"""开录前窗口自检探针（M1 1-1 · A.0 自检扩展项）——2243 事故防复发 + W-8 进程名实测。

为什么需要它（两条实证事故 / 欠账）
----------------------------------
1. **campaign_20260916_2243**：游戏窗被 IDE 遮挡、且位置 ≠ `--window-rect` 默认值。离线链的
   gdigrab 抓的是**屏幕**（desktop 帧），于是录到的是遮挡者画面 —— 全场录屏对 B3 链（横幅 OCR）
   不可用，而**开录当时无任何提示**，直到事后对账才发现（整场白采）。
2. **W-8（线 B2 规范 §7 登记）**：默认目标进程名 `NRC-Win64-Shipping` **从未真机实测**；且
   `lib.rs::process_exe_name` 注释记有陷阱 —— xcap `app_name()` 取的是文件版本资源 `FileDescription`
   （实测中文显示名「洛克王国：世界」），窗口标题**同样**是中文显示名 ⇒ 只按默认进程名比对
   `app_name`+`title` 两路**永远匹配不到**该窗口，只有第三路（exe 映像基名）能命中。
   本探针把「当次真实存在的名字」落成 JSON 证据。

口径（禁近似，L1-019）
--------------------
- **物理像素**：平台层先设 Per-Monitor-V2 DPI 再取矩形（见 `win_probe_win32.py` 头注；本机实测
  DPI 未感知宿主读到 2560x1440、PMv2 读到 3840x2160，同一块屏 —— 用错坐标系即整链偏移）。
- **遮挡 = 屏幕可见性**：客户区内网格采样 `WindowFromPoint` → 根窗口比对，语义 = 「用户在屏幕上
  点这个位置会点到谁」。它服务**离线 mp4**（gdigrab 抓屏，遮挡即污染）；**在线链不受此约束**
  （`lib.rs::capture_window` 走 WGC 窗口级抓帧，遮挡免疫）—— 两者不可互替（codereview §10.5）。
- **只报事实、不改环境**（不置前、不移动窗口）。
- 给出的矩形是**当次真值**，须显式传给 `tools.visual_event_chain_pc --window-rect x,y,w,h`：
  B3 默认值系 2026-09-17 在 3840x2160 桌面量测，换分辨率/窗口位置后**禁止沿用**（L1-019）。

用法
----
    python tools/win_probe.py --list                          # 列全部可见顶层窗口（找候选名）
    python tools/win_probe.py --process NRC-Win64-Shipping [--json out.json] [--samples 5]

退出码：0 命中且未被遮挡 / 3 命中但被遮挡 / 2 未命中 / 1 用法错误

合规：✅ 符合 L1-019（口径与近似显式、不静默兜底）、L2-004（只读、可脱机）、
      L2-008（入口与平台层分文件，各 ≤200 行）、零第三方依赖。
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # 同时支持脚本与 `-m tools.win_probe` 两种入口
from win_probe_win32 import (  # noqa: E402  平台绑定层（口径见其头注）
    WindowInfo,
    enable_dpi_awareness,
    enumerate_windows,
    root_of,
    window_exe,
    window_title,
    user32,
    wintypes,
)


def occlusion_probe(target: WindowInfo, samples: int) -> dict:
    """客户区内网格采样：命中根窗口 == 目标 ⇒ 该点未被遮挡。"""
    cw, ch = target.client_size
    ox, oy = target.client_origin
    if cw <= 0 or ch <= 0:
        return {"sampled": 0, "visible": 0, "coverage": None, "occluders": [], "note": "客户区为空"}
    target_root = root_of(target.hwnd)
    visible, sampled, occluders = 0, 0, {}
    for iy in range(samples):
        for ix in range(samples):
            x = ox + int((ix + 1) * cw / (samples + 1))
            y = oy + int((iy + 1) * ch / (samples + 1))
            sampled += 1
            hit = user32.WindowFromPoint(wintypes.POINT(x, y))
            if not hit:
                continue
            hit_root = root_of(hit)
            if hit_root == target_root:
                visible += 1
            elif str(hit_root) not in occluders:
                occluders[str(hit_root)] = {
                    "hwnd": int(hit_root),
                    "exe": window_exe(hit_root),
                    "title": window_title(hit_root),
                }
    return {
        "sampled": sampled,
        "visible": visible,
        "coverage": round(visible / sampled, 4) if sampled else None,
        "occluders": sorted(occluders.values(), key=lambda o: o["hwnd"]),
    }


def normalize(name: str) -> str:
    lower = name.strip().lower()
    return lower[:-4] if lower.endswith(".exe") else lower


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="开录前窗口自检探针（物理像素 / 遮挡采样）")
    parser.add_argument("--process", default="", help="目标进程映像名（大小写不敏感，可省 .exe）")
    parser.add_argument("--list", action="store_true", help="列出全部可见顶层窗口后退出")
    parser.add_argument("--json", default="", help="把结果写入该 JSON 文件（证据留痕）")
    parser.add_argument("--samples", type=int, default=5, help="遮挡采样网格边长（默认 5 ⇒ 25 点）")
    args = parser.parse_args(argv)

    if not args.list and not args.process:
        parser.error("需给 --process，或用 --list 列窗口")

    dpi_mode = enable_dpi_awareness()
    windows = enumerate_windows()

    if args.list:
        for w in sorted(windows, key=lambda w: -w.client_size[0] * w.client_size[1]):
            print(f"{w.exe:<28} client={w.client_size[0]}x{w.client_size[1]} "
                  f"origin=({w.client_origin[0]},{w.client_origin[1]}) "
                  f"win={w.win_rect[2]}x{w.win_rect[3]}@{w.win_rect[0]},{w.win_rect[1]} "
                  f"min={w.minimized} title={w.title!r}")
        return 0

    # 三路 contains（与 lib.rs::capture_window 口径一致，L1-016 收敛）：exe 映像名 / 窗口标题；
    # 精确 exe 命中优先（避免把标题里含同名的无关窗口当目标），再按客户区取最大。
    want = normalize(args.process)
    exact = [w for w in windows if normalize(w.exe) == want]
    by_exe = [w for w in windows if want and want in normalize(w.exe)]
    by_title = [w for w in windows if want and want in w.title.lower()]
    candidates = exact or by_exe or by_title
    if not candidates:
        print(f"未命中：无 exe 映像名 / 窗口标题含 {args.process!r} 的可见顶层窗口", file=sys.stderr)
        print("提示：用 --list 找真实进程名/标题（W-8：禁臆造目标进程名）", file=sys.stderr)
        return 2
    match_kind = "exe_exact" if exact else ("exe_contains" if by_exe else "title_contains_only")

    usable = [w for w in candidates if not w.minimized and not w.iconified and w.client_size[0] > 0]
    target = max(usable or candidates, key=lambda w: w.client_size[0] * w.client_size[1])
    occ = occlusion_probe(target, max(1, args.samples))
    coverage = occ["coverage"]
    occluded = coverage is None or coverage < 1.0

    record = {
        "probe_version": 1,
        "t_probe_utc": datetime.now(timezone.utc).isoformat(),
        "t_probe_local_posix": time.time(),
        "dpi_mode": dpi_mode,
        "process_filter": args.process,
        "match_kind": match_kind,
        "candidates": [{"exe": w.exe, "title": w.title, "hwnd": w.hwnd,
                        "client_size": list(w.client_size), "minimized": w.minimized}
                       for w in candidates],
        "target": asdict(target),
        "occlusion": occ,
        "occluded": occluded,
        "window_rect_arg": ",".join(str(v) for v in
                                    (target.client_origin[0], target.client_origin[1],
                                     target.client_size[0], target.client_size[1])),
    }
    if args.json:
        json_path = Path(args.json)
        json_path.parent.mkdir(parents=True, exist_ok=True)  # campaign 目录可能尚未创建
        with json_path.open("w", encoding="utf-8") as fh:
            json.dump(record, fh, ensure_ascii=False, indent=2)

    print(f"命中 {len(candidates)} 个窗口（match_kind={match_kind}），取客户区最大者：")
    print(f"  exe={target.exe} pid={target.pid} title={target.title!r} 最小化={target.minimized}")
    print(f"  客户区={target.client_size[0]}x{target.client_size[1]} "
          f"@屏幕({target.client_origin[0]},{target.client_origin[1]})"
          f"  → 档位键 {target.client_size[0]}x{target.client_size[1]}（物理像素，已 PMv2）")
    print(f"  遮挡采样：{occ['visible']}/{occ['sampled']} 点可见（coverage={coverage}）")
    print(f"  B3 传参：--window-rect {record['window_rect_arg']}")
    sys.stdout.flush()  # 先出摘要，再出告警（stderr 无缓冲，否则会跑到摘要前面）
    if match_kind == "title_contains_only":
        print("  ⚠ 仅标题命中、exe 映像名不含该词 —— 可能不是目标进程，请用 --list 核对",
              file=sys.stderr)
    if occluded:
        print("  ⚠ 被遮挡 —— 离线 mp4（gdigrab 抓屏）会录到遮挡者画面；请先置前游戏窗口再开录"
              "（在线链 WGC 不受影响，两者不可互替）", file=sys.stderr)
        for o in occ["occluders"]:
            print(f"     遮挡者 hwnd={o['hwnd']} exe={o['exe']} title={o['title']!r}", file=sys.stderr)
    return 3 if occluded else 0


if __name__ == "__main__":
    sys.exit(main())
