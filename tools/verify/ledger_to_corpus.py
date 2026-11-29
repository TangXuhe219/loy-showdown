#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""账本局 → battle_replay/v1 语料转换器（RM-ARCH-014 · ADR-329 1d-1 语料保全）。

为什么有这个东西
----------------
- 桌面 `battle_ledger`（222 局）只在本机、未入库，**误删即失**（ADR-329 §1d-1 现状）；
- `battle_replay_gate` 的伤害↔HP 差分 / 能耗一致性四分类只吃语料格式（frames.jsonl），
  账本局一直喂不进去（#6a 基线只有 5 局语料样本）。

本工具把账本局的 `raw` 帧（`artifact_kind=proto_region`，头尾已裁）重建成语料帧：
**合成 TGCP 头**（s2c 10B / c2s 14B，msg_type 大端在 [2..4]）+ proto 区 + **合成尾**
（`tsf4g` + 1 字节，trailer_ok=true）。头尾是合成的，**proto 区逐字节来自账本**（带
sha256 校验）；对齐 padding 不需要（明文不走 CBC，解析只按头长切 + 尾长裁）。

近似登记（L1-019）
------------------
- 合成头尾 ≠ 采集原头尾（原头有 seq/杂项字段、原尾最后 1 字节可变）——对回放解析
  无影响（`parse_tgcp_header` 只按方向定长切头），但**语料保真度记 `fidelity:"B"`**、
  `source:"ledger_conversion"`，不冒充采集原语料（A）。
- 账本 `redaction:"token_leaves_removed"` ⇒ meta `redacted:true` 如实带过。

用法
----
    python tools/verify/ledger_to_corpus.py            # 全部账本 → _tmp_corpus_ledger/
    python tools/verify/ledger_to_corpus.py --out 别的目录 --only 有settle的局
产物：`<out>/<ledger_id>/meta.json + frames.jsonl`（目录名用 ledger_id，可溯源）。
退出码：0 成功；2 环境错误。"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
S2C_HEADER_LEN = 10
C2S_HEADER_LEN = 14
TRAILER = b"tsf4g\x00"  # 尾标 5 字节 + 1 合成字节（采集时该字节可变，解析不读它）


def synth_header(msg_type: int, direction: str) -> bytes:
    """合成 TGCP 头：msg_type 大端在 [2..4]，标志 0x55AA 在 [4..6]，其余 0。

    `parse_tgcp_header` 只按方向取固定长度（s2c=10 / c2s=14），头内容除 msg_type 外
    不参与回放解析——合成不引入语义。
    """
    n = S2C_HEADER_LEN if direction == "s2c" else C2S_HEADER_LEN
    head = bytearray(n)
    head[2] = (msg_type >> 8) & 0xFF
    head[3] = msg_type & 0xFF
    head[4] = 0x55
    head[5] = 0xAA
    return bytes(head)


def convert_ledger(ledger_dir: Path, out_root: Path) -> dict:
    name = ledger_dir.name
    ndjson = ledger_dir / f"{name}.ndjson"
    if not ndjson.is_file():
        return {"session": name, "ok": False, "reason": "缺 ndjson"}
    rows = []
    for line in ndjson.read_text(encoding="utf-8", errors="replace").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            r = json.loads(line)
        except json.JSONDecodeError:
            continue
        if r.get("kind") == "raw":
            rows.append(r)
    rows.sort(key=lambda r: r.get("seq") or 0)
    frames = []
    sha_fail = 0
    for r in rows:
        proto_path = ledger_dir / r.get("path", "")
        try:
            proto = proto_path.read_bytes()
        except OSError:
            sha_fail += 1
            continue
        if r.get("sha256"):
            h = hashlib.sha256(proto).hexdigest()
            if h != r["sha256"]:
                sha_fail += 1
                continue
        direction = r.get("direction") or "s2c"
        msg_type = int(r.get("msg_type") or 0)
        plain = synth_header(msg_type, direction) + proto + TRAILER
        frames.append({
            "seq": int(r.get("seq") or 0),
            "t_usec": int(r.get("t_wall_us") or 0),
            "dir": direction,
            "msg_type": msg_type,
            "decrypt": "ok",
            "plain_b64": base64.b64encode(plain).decode("ascii"),
            "trailer_ok": True,
        })
    if not frames:
        return {"session": name, "ok": False, "reason": "无 raw 帧"}
    # game_uid：与语料格式一致（帧内容哈希——合成头参与，仅作目录身份不作物证）
    hasher = hashlib.sha256()
    for f in frames:
        hasher.update(base64.b64decode(f["plain_b64"]))
    uid = hasher.hexdigest()[:32]
    t0 = frames[0]["t_usec"]
    meta = {
        "schema": "battle_replay/v1",
        "game_uid": f"sha256:{uid}",
        "source": "ledger_conversion",
        "fidelity": "B",
        "trust": "observed",
        "holdout": False,
        "frames": len(frames),
        "dropped": 0,
        "started_at": datetime.fromtimestamp(t0 / 1_000_000, tz=timezone.utc).isoformat(),
        "redacted": True,
        "ledger_id": name,
        "note": "proto 区逐字节来自 battle_ledger（sha256 校验）；TGCP 头/尾为合成（解析无关）；"
                "fidelity B = 转换语料，非采集原语料。",
    }
    out_dir = out_root / name
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "frames.jsonl").write_text(
        "\n".join(json.dumps(f, ensure_ascii=False) for f in frames) + "\n", encoding="utf-8")
    (out_dir / "meta.json").write_text(
        json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    return {"session": name, "ok": True, "frames": len(frames), "sha_fail": sha_fail}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="账本局 → battle_replay/v1 语料转换器")
    ap.add_argument("--ledger-root", default=None,
                    help="缺省 %%APPDATA%%/com.loyshowdown.desktop/battle_ledger")
    ap.add_argument("--out", default=str(REPO / "_tmp_corpus"),
                    help="缺省并入 _tmp_corpus/（已 gitignore；目录名=ledger_id 自带溯源）")
    ap.add_argument("--only-settled", action="store_true",
                    help="只转含 settle 行的完整局（对拍样本口径）")
    args = ap.parse_args(argv)

    ledger_root = Path(args.ledger_root) if args.ledger_root else Path(
        os.environ.get("APPDATA", "")) / "com.loyshowdown.desktop" / "battle_ledger"
    if not ledger_root.is_dir():
        print(f"缺账本根：{ledger_root}", file=sys.stderr)
        return 2
    out_root = Path(args.out)
    out_root.mkdir(parents=True, exist_ok=True)

    stats = {"ok": 0, "skip": 0, "fail": 0, "frames": 0, "sha_fail": 0}
    for d in sorted(ledger_root.iterdir()):
        if not d.is_dir() or not (d / f"{d.name}.ndjson").is_file():
            continue
        if args.only_settled:
            text = (d / f"{d.name}.ndjson").read_text(encoding="utf-8", errors="replace")
            if '"settle"' not in text:
                stats["skip"] += 1
                continue
        r = convert_ledger(d, out_root)
        if r["ok"]:
            stats["ok"] += 1
            stats["frames"] += r["frames"]
            stats["sha_fail"] += r["sha_fail"]
        else:
            stats["fail"] += 1
    print(json.dumps({"out": str(out_root), **stats}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
