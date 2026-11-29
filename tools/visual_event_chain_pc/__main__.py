"""Windows 视觉事件离线链 CLI（B3-5；路由 + 退出码语义，域逻辑在各 stage 模块）。

用法（对齐 `tools/protocol/__main__.py` 风格）::

    python -m tools.visual_event_chain_pc --stage1 --video <mp4> --out-dir <dir>
        --t-start-wall <秒> [--step-ms 500] [--full-index] [--frame-cache-dir <dir>]
    python -m tools.visual_event_chain_pc --stage2 --video <mp4> --out-dir <dir>
        [--window-rect x,y,w,h] [--step-ms 500] [--conf-min 0.5] [--blank-std-min 12]
    python -m tools.visual_event_chain_pc --stage3 --out-dir <dir> [--session <id>]
    python -m tools.visual_event_chain_pc --reconcile --out-dir <dir>
        (--protocol-ndjson <session.ndjson> | --verify-out <protocol-verify.txt>)
        [--pair-window-s 10]
    python -m tools.visual_event_chain_pc --anchors --out-dir <dir>
        (--protocol-ndjson <f> | --verify-out <f>) --parts-ndjson <parts.ndjson> [--pair-window-s 10]
    python -m tools.visual_event_chain_pc --all --video <mp4> --out-dir <dir> --t-start-wall <秒>
        [--window-rect x,y,w,h] [--protocol-ndjson <f>|--verify-out <f>] [--parts-ndjson <f>]

退出码：0 = 完成；2 = 输入 / 参数错误；3 = 解码 / 帧钟不可得（`ChainError.exit_code`，
不吞异常、不猜值）。`--window-rect` 默认值 = 实测量测的桌面窗口矩形（外置参数为准，
B3-R1 rect 分级「实测=精确真值无债」）。

合规：✅ 符合 L1-019（错误显式退出码）、L2-008（本文件仅路由，域逻辑 ≤200 行/文件）、
      L3-005（--help 完整）。
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from . import ChainError, EXIT_OK, InputError
from . import anchors_extract, stage1_frames, stage2_ocr, stage3_events, stage4_reconcile
from .regions import parse_window_rect

#: 桌面窗口矩形默认值（实测；`x,y,w,h` 源视频像素坐标）
DEFAULT_WINDOW_RECT = "1832,395,1921,1201"


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m tools.visual_event_chain_pc",
        description="Windows 视觉事件离线链（B3 · ADR-041 五步链：mp4 → 显式 PTS → 窗口/区域裁剪"
                    " → OCR → 横幅事件 → visual_events / 对账 / 锚点）",
    )
    mode = parser.add_argument_group("运行模式（互斥，至少选一）")
    mode.add_argument("--stage1", action="store_true", help="抽帧：建帧索引 + 帧钟审计（B3-1）")
    mode.add_argument("--stage2", action="store_true", help="OCR：窗口/区域裁剪 + 横幅 OCR（B3-2）")
    mode.add_argument("--stage3", action="store_true", help="事件化：横幅解析 → analysis_rec + visual_events（B3-3）")
    mode.add_argument("--reconcile", action="store_true", help="对账：同场 mp4 × pcap 报告（B3-4）")
    mode.add_argument("--anchors", action="store_true", help="锚点：(t_pkt, t_frame) 对提取（B3-6）")
    mode.add_argument("--all", action="store_true", help="单场全链：stage1 → stage2 → stage3（→ 对账/锚点，若给协议输入）")

    common = parser.add_argument_group("公共参数")
    common.add_argument("--video", help="输入 mp4（stage1/2/all 必填）")
    common.add_argument("--out-dir", required=True, help="产物目录（= campaign 内本场子目录或 campaign 根）")
    common.add_argument("--t-start-wall", type=float, help="分片采集起点墙钟（秒，局部 POSIX；stage1 必填）")
    common.add_argument("--step-ms", type=int, default=500, help="哨兵采样间隔（毫秒，默认 500）")
    common.add_argument("--full-index", action="store_true", help="stage1 逐帧全解（默认仅哨兵帧）")
    common.add_argument("--frame-cache-dir", help="帧缓存目录（默认不落盘，见 DEBT_FRAME_CACHE）")
    common.add_argument("--window-rect", default=DEFAULT_WINDOW_RECT,
                        help=f"桌面窗口矩形 x,y,w,h（默认 {DEFAULT_WINDOW_RECT}，实测值）")
    common.add_argument("--conf-min", type=float, default=None, help="OCR 置信门控（0~1；默认 ocr_gate.OCR_CONF_MIN）")
    common.add_argument("--blank-std-min", type=float, default=None, help="空白门控灰度标准差下限（默认 ocr_gate.BLANK_STD_MIN）")
    common.add_argument("--session", help="session id 覆盖（stage3；默认取源视频名）")

    proto = parser.add_argument_group("协议侧输入（reconcile / anchors 二选一）")
    proto.add_argument("--protocol-ndjson", help="tools/protocol --replay 的 session 契约产物（含 t_wall，优先）")
    proto.add_argument("--verify-out", help="tools/protocol_verify 文本输出（解析 t_wall= 命中行）")
    proto.add_argument("--parts-ndjson", help="*_parts.ndjson（A′ 起点对锚的帧钟真值；anchors 必填）")
    proto.add_argument("--pair-window-s", type=float, default=10.0, help="配对窗宽（秒，默认 10）")
    return parser


def _require(args: argparse.Namespace, *names: str) -> None:
    for name in names:
        if getattr(args, name, None) is None:
            raise InputError(f"缺少必填参数 --{name.replace('_', '-')}")


def run(args: argparse.Namespace) -> int:
    """路由到对应 stage（域逻辑全部在各模块，本函数只做参数装配）。"""
    out_dir = Path(args.out_dir)
    step_us = args.step_ms * 1000
    modes = [args.stage1, args.stage2, args.stage3, args.reconcile, args.anchors, args.all]
    if sum(1 for flag in modes if flag) != 1:
        raise InputError("须恰好指定一个运行模式（--stage1/2/3/--reconcile/--anchors/--all）")

    if args.stage1 or args.all:
        _require(args, "video", "t_start_wall")
        stage1_frames.run_stage1(
            Path(args.video), out_dir, t_start_wall_s=args.t_start_wall,
            step_us=step_us, full_index=args.full_index,
            cache_dir=Path(args.frame_cache_dir) if args.frame_cache_dir else None,
        )
    if args.stage2 or args.all:
        _require(args, "video")
        stage2_ocr.run_stage2(
            Path(args.video), out_dir, window_rect=parse_window_rect(args.window_rect),
            step_us=step_us, conf_min=args.conf_min, blank_std_min=args.blank_std_min,
        )
    if args.stage3 or args.all:
        stage3_events.run_stage3(out_dir, session=args.session)
    if args.reconcile:
        stage4_reconcile.run_reconcile(
            out_dir, protocol_ndjson=Path(args.protocol_ndjson) if args.protocol_ndjson else None,
            verify_out=Path(args.verify_out) if args.verify_out else None,
            pair_window_s=args.pair_window_s,
        )
    if args.anchors:
        _require(args, "parts_ndjson")
        anchors_extract.run_anchors(
            out_dir, protocol_ndjson=Path(args.protocol_ndjson) if args.protocol_ndjson else None,
            verify_out=Path(args.verify_out) if args.verify_out else None,
            parts_ndjson=Path(args.parts_ndjson), pair_window_s=args.pair_window_s,
        )
    if args.all and (args.protocol_ndjson or args.verify_out):
        stage4_reconcile.run_reconcile(
            out_dir, protocol_ndjson=Path(args.protocol_ndjson) if args.protocol_ndjson else None,
            verify_out=Path(args.verify_out) if args.verify_out else None,
            pair_window_s=args.pair_window_s,
        )
        if args.parts_ndjson:
            anchors_extract.run_anchors(
                out_dir,
                protocol_ndjson=Path(args.protocol_ndjson) if args.protocol_ndjson else None,
                verify_out=Path(args.verify_out) if args.verify_out else None,
                parts_ndjson=Path(args.parts_ndjson), pair_window_s=args.pair_window_s,
            )
    return EXIT_OK


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return run(args)
    except ChainError as exc:
        print(f"错误（退出码 {exc.exit_code}）：{exc}", file=sys.stderr)
        return exc.exit_code


if __name__ == "__main__":
    sys.exit(main())
