"""M1 录屏自动挂载轮询器（L-9 整改 · 2026-09-21）。

背景：2026-09-21 14:00 局录屏整场未挂载（bash 内联轮询器整场 rc≠0 且无逐次留痕，
无法事后定位）。本脚本取代该内联形态，三条整改：
1. **每次探测留痕**：逐次把 win_probe 结果（rc / rect / 遮挡者）写轮询日志（不抽样）；
2. **子进程超时**：单次 win_probe 最多 60s（防对提权游戏窗的 API 卡死拖垮整个轮询）；
3. **遮挡降级**：连续 `--allow-occluded-after` 秒仍是 rc=3（窗在但被遮挡）⇒ 带告警照常挂载
   ——「可能被遮挡的录屏」好过「没有录屏」（14:00 局因此颗粒无收）；rc=2（窗不在）不降级。

用法（通常由 `_live_prep.ps1` 编排调用，也可手跑）：
    python tools/m1_record_autolaunch.py --campaign <dir> [--game-num 1] [--duration 3600]
        [--process NRC-Win64-Shipping] [--max-wait-sec 3600] [--allow-occluded-after 180]

挂载 = 启动 `_record_supervisor.ps1`（阻塞至 flag/deadline 结束，本脚本随之返回）。
退出码：0 正常结束（挂载过或等待期被停）；2 参数/环境错误。

合规：✅ 符合 L1-019（逐次留痕不静默）、L2-008（单文件专注）、工具脚本规范（UTF-8、日志落盘）。
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
WIN_PROBE = REPO / "tools" / "win_probe.py"
SUPERVISOR = REPO / "tools" / "_record_supervisor.ps1"
PROBE_TIMEOUT_SEC = 60


def now_utc() -> str:
    return datetime.now(timezone.utc).strftime("%H:%M:%S")


def log(poll_log: Path, message: str) -> None:
    """逐次留痕（stdout + 轮询日志双写；不抽样——14:00 局的教训）。"""
    line = f"[{now_utc()}] {message}"
    print(line, flush=True)
    with poll_log.open("a", encoding="utf-8") as fh:
        fh.write(line + "\n")


def probe_once(process: str, evidence: Path) -> tuple[int, dict]:
    """单次 win_probe（带超时 + JSON 留痕）；超时/崩溃按 rc=-1 承载不中止轮询。"""
    try:
        proc = subprocess.run(
            [sys.executable, str(WIN_PROBE), "--process", process, "--json", str(evidence)],
            capture_output=True,
            text=True,
            timeout=PROBE_TIMEOUT_SEC,
            cwd=str(REPO),
        )
    except subprocess.TimeoutExpired:
        return -1, {}
    record: dict = {}
    if evidence.exists():
        try:
            record = json.loads(evidence.read_text(encoding="utf-8"))
        except Exception:
            record = {}
    return proc.returncode, record


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="M1 录屏自动挂载轮询器（逐次留痕 + 超时 + 遮挡降级）")
    parser.add_argument("--campaign", required=True, help="campaign 目录（产物与轮询日志落此）")
    parser.add_argument("--game-num", type=int, default=1)
    parser.add_argument("--duration", type=int, default=3600, help="录屏预算秒（传给 supervisor）")
    parser.add_argument("--process", default="NRC-Win64-Shipping")
    parser.add_argument("--max-wait-sec", type=int, default=3600, help="等待游戏窗的最长秒数")
    parser.add_argument("--poll-interval", type=int, default=15)
    parser.add_argument("--allow-occluded-after", type=int, default=180,
                        help="连续遮挡超过该秒数 ⇒ 带告警照常挂载（rc=2 窗不在不适用）")
    args = parser.parse_args(argv)

    if not WIN_PROBE.exists() or not SUPERVISOR.exists():
        print(f"[环境错误] 依赖缺失：{WIN_PROBE} / {SUPERVISOR}", file=sys.stderr)
        return 2

    campaign = Path(args.campaign)
    campaign.mkdir(parents=True, exist_ok=True)
    poll_log = campaign / f"gameplay_{args.game_num}_poller.log"
    evidence = campaign / f"gameplay_{args.game_num}_winprobe.json"
    tag = f"gameplay_{args.game_num}"
    log(poll_log, f"轮询器启动：process={args.process} 等待上限={args.max_wait_sec}s "
                  f"遮挡降级={args.allow_occluded_after}s")

    started = time.monotonic()
    occluded_since: float | None = None
    while (time.monotonic() - started) < args.max_wait_sec:
        rc, record = probe_once(args.process, evidence)
        rect = str(record.get("window_rect_arg", ""))
        if rc == 0 and rect:
            log(poll_log, f"游戏窗就绪(无遮挡) rect={rect} → 挂载 supervisor")
            subprocess.run([
                "powershell", "-ExecutionPolicy", "Bypass",
                "-File", str(SUPERVISOR),
                "-GameNum", str(args.game_num),
                "-Duration", str(args.duration),
                "-CampaignDir", str(campaign),
                "-CropRect", rect,
            ])
            log(poll_log, "supervisor 结束，轮询器退出")
            return 0
        if rc == 3:
            # 窗在但被遮挡：记遮挡者，连续超阈值即降级挂载（可能被遮挡的录屏好过没有）
            occluders = record.get("occluders") or record.get("occluder_windows") or []
            if occluded_since is None:
                occluded_since = time.monotonic()
            waited = time.monotonic() - occluded_since
            log(poll_log, f"窗被遮挡 rc=3 已持续 {waited:.0f}s rect={rect} 遮挡者={occluders}")
            if waited >= args.allow_occluded_after and rect:
                log(poll_log, f"遮挡降级触发（>{args.allow_occluded_after}s）→ 带告警照常挂载")
                print(f"[告警] 录屏挂载时游戏窗可能仍被遮挡（rect={rect}）", flush=True)
                subprocess.run([
                    "powershell", "-ExecutionPolicy", "Bypass",
                    "-File", str(SUPERVISOR),
                    "-GameNum", str(args.game_num),
                    "-Duration", str(args.duration),
                    "-CampaignDir", str(campaign),
                    "-CropRect", rect,
                ])
                log(poll_log, "supervisor 结束，轮询器退出")
                return 0
        else:
            # rc=2 窗不在 / rc=-1 探测超时：重置遮挡计时，继续等
            occluded_since = None
            log(poll_log, f"等待游戏窗 rc={rc}（窗不在或探测超时）")
        time.sleep(args.poll_interval)
    log(poll_log, f"等待超时（{args.max_wait_sec}s）——本轮未挂载录屏")
    return 0


if __name__ == "__main__":
    sys.exit(main())
