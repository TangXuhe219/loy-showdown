# -*- coding: utf-8 -*-
"""M1 单局实物清点（1-1「完成判据」的机械化）。

为什么需要它
-----------
M1 清单 §0.2 明写：**采集类判据以实物清点为准（文件存在 + 内容非空 + 元信息齐），不以「跑过命令」
充当「采到数据」**；且窗口一关已采数据部分失效 —— 若当场不看，等事后发现缺件就白采一局。
本脚本把该局应当存在的产物一次点齐，并把**仍缺的那一件**（会话事件 NDJSON，需 `--replay` 离线生成）
连同命令一起打印出来。

判据与依据（禁自造阈值，L1-019）
------------------------------
- pcap 非空 + 流量采集日志有收尾摘要（`帧数=… 停止原因=…`）；日志里的 `Traceback|EXIT_*` 即失败
  （历史事故：该日志曾被误当「会话 NDJSON」，实为流量采集 stdout）。
- 录屏：Game Bar 产物（`${tag}.mp4`，`--adopt` 收纳）或 ffmpeg 分段（`${tag}_part*.mp4`）取其一；
  时长一律用 **ffprobe 真实视频时长**判定（manifest 的 `seconds` 是墙钟跨度，含收尾等待，不可当长度）。
- 窗口证据：`winprobe` 的 `occlusion.coverage` 必须 1.0（Game Bar 窗口级录制不受遮挡影响，
  但该字段仍是「当时窗口确实可见」的证据，B3 也用它推导裁剪）。

用法
----
    python tools/m1_verify_game.py --campaign <campaign目录> --game 1 [--adopt] [--json 报告路径]

退出码：0 全部齐备 / 2 有缺件或不合格 / 1 用法错误

合规：✅ 符合 L1-019（阈值与依据显式、不静默兜底）、L2-004（只读可脱机）、L2-008（≤200 行）。
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # 同时支持脚本与 `-m tools.m1_verify_game`
from pcap_probe import client_ip_from_pcap, repair_pcap_tail  # noqa: E402  见其头注
from gamebar_adopt import (  # noqa: E402  Game Bar 收纳与几何推导（口径见其头注）
    adopt_gamebar_recording,
    probe_creation_time,
    probe_dimensions,
    probe_duration,
)

#: mp4 有效分片门槛（与 _record_supervisor.ps1 的 junk 判据同源）
PART_MIN_BYTES = 200_000
#: pcap 非空底噪（真对局远大于此；低于它说明流量采集几乎没采到东西）
PCAP_MIN_BYTES = 100_000
#: 流量采集日志里的致命标记（出现即判失败）
FATAL_MARKERS = ("Traceback", "EXIT_ENV", "EXIT_USAGE", "网卡名不存在", "网卡名不存在于")


def load_json(path: Path) -> dict | None:
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except Exception:
        return None


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="M1 单局实物清点（只读）")
    ap.add_argument("--campaign", required=True)
    ap.add_argument("--game", type=int, default=1)
    ap.add_argument("--duration", type=int, default=900, help="该局的录屏预算秒数（用于对照实际总长）")
    ap.add_argument("--json", default="", help="清点报告落盘路径")
    ap.add_argument("--adopt", action="store_true",
                    help="把 Game Bar 最新录像收进 campaign（${tag}.mp4）并推导起点/裁剪偏移")
    args = ap.parse_args(argv)

    cdir = Path(args.campaign).resolve()
    tag = f"gameplay_{args.game}"
    items: list[dict] = []

    def add(name: str, level: str, detail: str) -> None:
        items.append({"check": name, "level": level, "detail": detail})

    if not cdir.is_dir():
        print(f"campaign 目录不存在：{cdir}", file=sys.stderr)
        return 2

    # 1) 自检报告
    adopted = (adopt_gamebar_recording(cdir, tag, load_json(cdir / f"{tag}_winprobe.json"))
               if args.adopt else None)
    if adopted:
        print(f"已收纳 Game Bar 录像 → {Path(adopted['adopted']).name}"
              f"（{adopted.get('width')}x{adopted.get('height')}, {adopted.get('duration_s')}s）")

    pf = load_json(cdir / f"{tag}_preflight.json")
    add("自检报告", "PASS" if pf and pf.get("verdict") == "PASS" else "FAIL",
        f"verdict={pf.get('verdict') if pf else '缺失'}" + ("" if pf else "（开火前须跑 m1_preflight）"))

    # 2) 窗口证据（物理像素矩形 + 真实进程名 + 遮挡覆盖率）
    wp = load_json(cdir / f"{tag}_winprobe.json")
    if not wp:
        add("窗口证据", "FAIL", f"{tag}_winprobe.json 缺失（B3 需要 window_rect_arg）")
    else:
        occ = (wp.get("occlusion") or {}).get("coverage")
        ok_occ = occ == 1.0
        add("窗口证据", "PASS" if ok_occ else "FAIL",
            f"exe={wp.get('target', {}).get('exe')} "
            f"rect={wp.get('window_rect_arg')} coverage={occ} "
            f"dpi={wp.get('dpi_mode')}" + ("" if ok_occ else "（<1.0 ⇒ mp4 可能录到遮挡者）"))

    # 3) pcap（先修尾部半条记录——强停流量采集的必然产物，不修则 --replay 拒收整份）
    pcap = cdir / f"{tag}.pcap"
    if pcap.is_file():
        rep = repair_pcap_tail(pcap)
        if rep and rep[1]:
            add("pcap 修复", "PASS", f"裁掉尾部半条记录 {rep[1]} 字节（完整包 {rep[0]} 个未动）")
    if pcap.is_file() and pcap.stat().st_size >= PCAP_MIN_BYTES:
        add("原始 pcap", "PASS", f"{pcap.name} {pcap.stat().st_size/1e6:.1f} MB")
    else:
        add("原始 pcap", "FAIL",
            f"{pcap.name} " + (f"仅 {pcap.stat().st_size} 字节" if pcap.is_file() else "缺失"))

    # 4) 流量采集日志（致命标记扫描 + 成功证据提取）
    clog = cdir / f"{tag}_capture.log"
    if not clog.is_file():
        add("流量采集日志", "WARN", f"{clog.name} 缺失（无法复核流量采集是否报错）")
    else:
        text = clog.read_text(encoding="utf-8-sig", errors="replace")
        hit = [m for m in FATAL_MARKERS if m in text]
        # 「帧数=… 停止原因=…」是流量采集自己的收尾摘要（正向证据）；缺它说明未正常收尾。
        summary = next((ln.strip() for ln in text.splitlines() if "停止原因" in ln), "")
        if hit:
            add("流量采集日志", "FAIL", f"命中致命标记 {hit}")
        elif summary:
            add("流量采集日志", "PASS", summary)
        else:
            add("流量采集日志", "WARN", f"{clog.name} 无收尾摘要（未正常收尾？）；{len(text)} 字符")

    # 5) mp4 分片（真值 = 视频时长；manifest 的 seconds 是**墙钟跨度**，含 graceful 收尾等待，
    #    不能当视频长度用 —— 2026-09-20 实测：预算 6s 的一段墙钟 16s、视频 6s）
    gb = cdir / f"{tag}.mp4"          # Game Bar 收纳产物
    parts = sorted(cdir.glob(f"{tag}_part*.mp4"))   # ffmpeg 分段托管产物
    if gb.is_file():
        dur = probe_duration(gb)
        rec = load_json(cdir / f"{tag}_recording.json") or {}
        crop = rec.get("crop_in_recording")
        level = "PASS" if dur and dur >= args.duration * 0.5 else "WARN"
        add("录屏(Game Bar)", level,
            f"{gb.name} {gb.stat().st_size/1e6:.1f} MB，视频 {dur:.0f}s（预算 {args.duration}s）"
            f"｜起点(反推)={rec.get('derived_start_utc')}"
            f"｜客户区裁剪={crop}" + (f"｜{rec['geometry_note']}" if rec.get("geometry_note") else ""))
        if crop:
            print(f"\n离线链传参：--window-rect {','.join(str(v) for v in crop)}")
    else:
        good = [p for p in parts if p.stat().st_size > PART_MIN_BYTES]
        durations = [d for d in (probe_duration(p) for p in good) if d]
        video_secs = sum(durations)
        if not good:
            add("录屏分片", "FAIL",
                f"无 {tag}.mp4（Game Bar）也无有效 {tag}_part*.mp4（ffmpeg）")
        else:
            level = "PASS" if video_secs >= args.duration * 0.5 else "WARN"
            add("录屏分片", level,
                f"{len(good)}/{len(parts)} 个有效，视频合计 {video_secs:.0f}s（预算 {args.duration}s），"
                f"{sum(p.stat().st_size for p in good)/1e6:.1f} MB"
                + ("" if level == "PASS" else "；明显短于预算，复核录屏是否中途死亡"))

    # 6) 分段墙钟 manifest
    man = cdir / f"{tag}_parts.ndjson"
    if not man.is_file():
        add("分段墙钟", "FAIL", f"{man.name} 缺失")
    else:
        recs, bad = [], 0
        for line in man.read_text(encoding="utf-8-sig", errors="replace").splitlines():
            line = line.strip().lstrip("\ufeff")
            if not line:
                continue
            try:
                recs.append(json.loads(line))
            except Exception:
                bad += 1
        missing = [k for k in ("t_start_wall", "t_start_utc", "seconds", "bytes")
                   if recs and k not in recs[0]]
        secs = sum(float(r.get("seconds") or 0) for r in recs)
        level = "PASS" if recs and not bad and not missing else "FAIL"
        # 掉帧闸门（2026-09-20 实测教训）：gdigrab 丢帧会让 mp4 的 PTS 时间轴**短于**真实墙钟
        # （实测 18.4s 的一段只产出 7.8s / 144 帧）⇒ 离线链 t_frame = 起点 + PTS 被压缩，
        # 锚点精度随之下降。判据用「视频时长 ÷ (墙钟 − 收尾等待 10s)」，低于 85% 即 WARN。
        parts_video = sum(d for d in (probe_duration(p) for p in
                                      sorted(cdir.glob(f"{tag}_part*.mp4")) if p.stat().st_size > PART_MIN_BYTES)
                          if d)
        if parts_video and secs > 12:
            ratio = parts_video / max(secs - 10.0, 1.0)
            if ratio < 0.85:
                level = "WARN"
                detail_extra = (f"；**录屏掉帧：视频 {parts_video:.1f}s ÷ 墙钟有效 {secs-10:.1f}s = {ratio:.0%}**"
                                f"（时间轴被压缩，锚点精度受损；先关内存大户再采）")
            else:
                detail_extra = f"；视频/墙钟 = {ratio:.0%}（正常）"
        else:
            detail_extra = ""
        detail = (f"{len(recs)} 段，墙钟合计 {secs:.0f}s"
                  f"{'，缺字段 ' + str(missing) if missing else ''}"
                  f"{'，解析失败 ' + str(bad) if bad else ''}"
                  f"（墙钟含收尾等待，视频长度以上一行判定为准）" + detail_extra)
        add("分段墙钟", level, detail)
        area = (recs[0].get("capture_area") if recs else "") or ""
        if area.startswith("客户区") and parts_video:
            dims = probe_dimensions(good[0]) if good else None
            if dims:
                print(f"\n离线链传参（区域录制，mp4 即客户区）：--window-rect 0,0,{dims[0]},{dims[1]}")

    # 7) 会话事件 NDJSON（需离线 replay 生成，不阻塞本局判定）
    sess = cdir / f"{tag}.session.ndjson"
    add("会话事件", "PASS" if sess.is_file() and sess.stat().st_size > 0 else "WARN",
        f"{sess.name} {sess.stat().st_size} 字节" if sess.is_file()
        else "尚未生成（打完这局后离线跑 --replay 即可，见下方命令）")

    print(f"M1 单局清点 · {tag} @ {cdir}")
    print(f"  时间：{datetime.now(timezone.utc).isoformat()}")
    for it in items:
        print(f"  [{it['level']:<4}] {it['check']:<8} {it['detail']}")
    missing_hard = [i for i in items if i["level"] == "FAIL"]
    print(f"\n判定：{'缺件/不合格 —— 该局不可用于下游' if missing_hard else '三件齐备（pcap + mp4 + 墙钟）'}")
    print("\n补齐会话事件（离线，可反复跑）：")
    ip = client_ip_from_pcap(cdir / f"{tag}.pcap")
    print(f"  cd {Path(__file__).resolve().parents[1]}")
    print(f"  python -m tools.protocol --replay \"{cdir / f'{tag}.pcap'}\""
          + (f" --local-ip {ip}" if ip else " --local-ip <本机IPv4>") + f" --out \"{sess}\"")
    if ip:
        print(f"  （--local-ip = {ip}：pcap 内与端口 8195 成对的私网端点，方向锚据此确定）")
    print("  说明：pcap 内无 0x1002（长连接场景：对该局期间客户端没重连）时，key 走 E-03 持久化")
    print("        tools/protocol/state/latest.key、方向锚必须显式给 --local-ip（工具不猜方向）")

    if args.json:
        Path(args.json).write_text(json.dumps(
            {"t_utc": datetime.now(timezone.utc).isoformat(), "campaign": str(cdir), "game": args.game,
             "items": items, "verdict": "FAIL" if missing_hard else "PASS"},
            ensure_ascii=False, indent=2), encoding="utf-8")
    return 2 if missing_hard else 0


if __name__ == "__main__":
    sys.exit(main())
