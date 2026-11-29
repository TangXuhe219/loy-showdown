# -*- coding: utf-8 -*-
"""M1 开火前自检（A.0 清单的机械化版本）——**只读，不启动任何采集**。

为什么需要一条命令
----------------
M1 是「一次窗口、四路产出」的采集战役：窗口一关（游戏版本更新 / 环境变化）已采数据部分失效。
而 A.0 的自检项散在文档里、靠人逐条敲命令，历史上已经踩过的坑包括：**产物混档**
（默认 CampaignDir 陈旧，两场落进同一目录）、**磁盘写满**（曾触发构建静默失败）、
**几何口径错**（DPI 未感知量矩形 ⇒ 与 gdigrab 物理像素不是同一坐标系）、
**游戏窗被遮挡 / 位置≠rect**（campaign_20260916_2243 整场录屏报废，事后才发现）。
本脚本把「数据驱动 + 机器可核验」的自检项一次跑完，并把开火命令直接打印出来（防手工敲错）。

分级
----
- **FAIL（阻塞）**：命中即不得开火（退出码 2）。
- **WARN**：不阻塞，但须人工确认（退出码 0）。
- 每项都落进 JSON 报告，供事后复核（`--json`；不写则只打印）。

口径（L1-019 禁静默）
--------------------
- 磁盘预估按**实测码率**（3840x2160/30fps/crf23/ultrafast ≈ 1.3 MB/s）折算；分辨率或参数变化时失效。
- 内存水位按 **D-02 实证**：上次采集「提交内存 46.3GB > 物理 31.9GB」⇒ 硬缺页 237× ⇒ 录屏掉到
  13~17fps ⇒ 离线链时间轴受压缩。故开火前查提交水位，超物理即 WARN（实际丢帧率由清点脚本量）。
- 游戏窗复用 `tools/win_probe.py`（同口径，禁另写量测）；探针缺失报 FAIL，禁以「未检查」充当「通过」。
- 本脚本**不改环境**（不置前窗口、不建目录、不起进程）。

用法
----
    python tools/m1_preflight.py --campaign tools/protocol/state/campaign_YYYYMMDD_HHMM --game 1
    python tools/m1_preflight.py --check-env-only        # 没开游戏时的环境侧自检

退出码：0 通过（可带 WARN）/ 2 有阻塞项 / 1 用法错误

合规：✅ 符合 L1-019（口径与依据显式、不静默兜底）、L2-004（只读可脱机）、
      L2-008（单文件 ≤200 行）、零第三方依赖。
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from win_probe_win32 import memory_watermark_gb  # noqa: E402  平台层（口径见其头注）

REPO_ROOT = Path(__file__).resolve().parents[1]
PROBE = REPO_ROOT / "tools" / "win_probe.py"
#: 实测码率（2026-09-17 campaign，3840x2160 / 30fps / crf23 / ultrafast）：1.3 MB/s
MEASURED_BYTES_PER_SEC = 1_300_000
#: 单场预算秒数（1-1 手册：整局含 starter_select → battle → result）
SECONDS_PER_GAME = 900
#: 录一局要留的余量倍数（part 重启、重录、杂项）
DISK_SAFETY_FACTOR = 2.5
#: 单场需要的最小剩余空间（GB，含安全倍数）
MIN_FREE_GB = round(MEASURED_BYTES_PER_SEC * SECONDS_PER_GAME * DISK_SAFETY_FACTOR / 1e9, 1)


class Result:
    def __init__(self) -> None:
        self.items: list[dict] = []

    def add(self, name: str, level: str, detail: str) -> None:
        self.items.append({"check": name, "level": level, "detail": detail})

    @property
    def failed(self) -> bool:
        return any(i["level"] == "FAIL" for i in self.items)


def run(cmd: list[str], timeout: int = 60) -> tuple[int, str]:
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=timeout, cwd=str(REPO_ROOT))
        return p.returncode, (p.stdout or "") + (p.stderr or "")
    except FileNotFoundError:
        return 127, f"未找到可执行文件：{cmd[0]}"
    except subprocess.TimeoutExpired:
        return 124, f"超时（{timeout}s）：{' '.join(cmd)}"


def check_toolchain(res: Result) -> None:
    for exe in ("ffmpeg", "ffprobe", "python"):
        path = shutil.which(exe)
        res.add(f"工具链 {exe}", "PASS" if path else "FAIL",
                path or "不在 PATH 中（M1 全链依赖）")
    code, out = run(["ffmpeg", "-hide_banner", "-devices"])
    gdigrab = "gdigrab" in out
    res.add("录屏设备 gdigrab", "PASS" if gdigrab else "FAIL",
            "可用的桌面抓屏设备" if gdigrab else "ffmpeg 不含 gdigrab（A.0 d 项：录屏工具不可用）")


def check_capture_iface(res: Result) -> None:
    code, out = run([sys.executable, "-m", "tools.protocol", "--show-default-iface"],
                    timeout=90)
    ok = code == 0 and ("NPF" in out or "iface" in out.lower())
    res.add("流量采集默认网卡", "PASS" if ok else "FAIL",
            out.strip().splitlines()[-1] if out.strip() else f"退出码 {code}")


def check_disk(res: Result, campaign: Path | None) -> None:
    target = campaign if campaign and campaign.drive else REPO_ROOT
    free_gb = shutil.disk_usage(target).free / 1e9
    level = "PASS" if free_gb >= MIN_FREE_GB else "FAIL"
    res.add("磁盘余量", level,
            f"{free_gb:.1f} GB 可用，单场含安全倍数需 {MIN_FREE_GB} GB"
            f"（依据：实测 {MEASURED_BYTES_PER_SEC/1e6:.1f} MB/s × {SECONDS_PER_GAME}s × {DISK_SAFETY_FACTOR}）")


def check_memory(res: Result) -> None:
    """提交水位 vs 物理内存（D-02 根因闸门）；实现体在平台层 win_probe_win32。"""
    wm = memory_watermark_gb()
    if wm is None:
        res.add("内存水位", "WARN", "无法读取（GlobalMemoryStatusEx 失败）")
        return
    committed, phys = wm
    level = "PASS" if committed <= phys else "WARN"
    res.add("内存水位", level,
            f"提交 {committed:.1f} GB / 物理 {phys:.1f} GB" +
            ("（提交超物理 ⇒ 采集期硬缺页、录屏掉帧；先关掉占内存的应用）" if level == "WARN" else "（未超物理）"))


def check_campaign(res: Result, campaign: Path | None, game: int) -> None:
    if campaign is None:
        res.add("campaign 目录", "WARN", "未指定 --campaign（开火必须指定，防混档）")
        return
    tag = f"gameplay_{game}"
    # 只把**数据产物**算作「既有」（pcap / 录像 / 会话事件 / 分段 manifest）——自检与探针自己写的
    # 证据文件（*_preflight.json / *_winprobe.json / *_capture.log / *_recording.json）不得计入，
    # 否则第二次开火会被自己上一次的证据拦住（2026-09-20 实操踩到；supervisor 侧同款缺陷已修）。
    # 注意：**不含 `${tag}.pcap`** —— 本流程的流量采集是「会话级」的，pcap 在整段采集期间一直打开并增长，
    # 把它算作「既有数据」会让同一场的中途自检自我误报（2026-09-20 实操踩到）。
    data_globs = (f"{tag}.mp4", f"{tag}.session.ndjson",
                  f"{tag}_part*.mp4", f"{tag}_parts.ndjson")
    existing = sorted({p.name for g in data_globs for p in campaign.glob(g)}) if campaign.exists() else []
    if existing:
        res.add("campaign 目录", "FAIL",
                f"{campaign} 已有 {len(existing)} 个 {tag}* 产物（{existing[0]} ...）——防混档")
    else:
        res.add("campaign 目录", "PASS",
                f"{campaign}（{tag} 无既有产物）" + ("" if campaign.exists() else "，尚不存在（开火时创建）"))


def check_game_window(res: Result, process: str, check_env_only: bool, probe_json: Path | None) -> None:
    if check_env_only:
        res.add("游戏窗口", "WARN", "--check-env-only：跳过（开火前必须单独跑一次）")
        return
    if not PROBE.exists():
        res.add("游戏窗口", "FAIL", f"探针缺失 {PROBE}（禁以「未检查」充当「通过」）")
        return
    cmd = [sys.executable, str(PROBE), "--process", process]
    if probe_json:
        cmd += ["--json", str(probe_json)]
    code, out = run(cmd)
    if code == 2:
        res.add("游戏窗口", "FAIL", f"未找到 {process} 的可见窗口（游戏未启动 / 进程名不符，"
                                    f"用 `python tools/win_probe.py --list` 核对；W-8 禁臆造进程名）")
        return
    summary = " | ".join(line.strip() for line in out.splitlines()
                         if line.strip() and not line.startswith("  ⚠"))
    res.add("游戏窗口", "FAIL" if code == 3 else "PASS",
            summary + ("｜被遮挡：离线 mp4 会录到遮挡者画面，先置前游戏窗口" if code == 3 else ""))


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="M1 开火前自检（只读）")
    ap.add_argument("--campaign", default="", help="本场 campaign 目录（防混档 + 磁盘检查落点）")
    ap.add_argument("--game", type=int, default=1, help="本场序号（tag = gameplay_<N>）")
    ap.add_argument("--process", default="NRC-Win64-Shipping", help="游戏进程映像名")
    ap.add_argument("--check-env-only", action="store_true", help="跳过游戏窗口检查（游戏未开时）")
    ap.add_argument("--json", default="", help="自检报告落盘路径")
    args = ap.parse_args(argv)

    campaign = (REPO_ROOT / args.campaign).resolve() if args.campaign else None
    if campaign is None and not args.check_env_only:
        ap.error("开火前自检必须给 --campaign（或显式 --check-env-only）")

    probe_json = (campaign / f"gameplay_{args.game}_winprobe.json") if campaign else None
    res = Result()
    check_toolchain(res)
    check_capture_iface(res)
    check_disk(res, campaign)
    check_memory(res)
    check_campaign(res, campaign, args.game)
    check_game_window(res, args.process, args.check_env_only, probe_json)

    print(f"M1 开火前自检 · {datetime.now(timezone.utc).isoformat()}")
    for item in res.items:
        print(f"  [{item['level']:<4}] {item['check']:<18} {item['detail']}")
    if campaign:
        print("\n开火（顺序已锁在脚本里：自检 → 流量采集 → 录屏托管，勿手工拆开执行）：")
        print(f"  powershell -ExecutionPolicy Bypass -File tools/_m1_fire.ps1"
              f" -Campaign \"{campaign}\" -GameNum {args.game} -Duration {SECONDS_PER_GAME}")
        print("打完一局后：")
        print(f"  停录屏： New-Item -ItemType File \"{campaign}\\stop_gameplay_{args.game}.flag\" -Force")
        print(f"  清点（等提权窗口自行关闭、pcap 收尾后）："
              f" python tools/m1_verify_game.py --campaign \"{campaign}\" --game {args.game}")

    if args.json:
        report = {"t_utc": datetime.now(timezone.utc).isoformat(), "campaign": str(campaign) if campaign else "",
                  "game": args.game, "process": args.process, "items": res.items,
                  "verdict": "FAIL" if res.failed else "PASS", "disk_min_free_gb": MIN_FREE_GB}
        Path(args.json).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n判定：{'有阻塞项（禁止开火）' if res.failed else '通过'}")
    return 2 if res.failed else 0


if __name__ == "__main__":
    sys.exit(main())
