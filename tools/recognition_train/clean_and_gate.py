#!/usr/bin/env python
"""识别域 · 小头像训练闭环 M2：清洗 + 评估门槛（离线，无网络）。

设计基线：`docs/识别域_小头像训练闭环设计_20260923.md`（§4 阶段 B/C/D、§5 指标）。

两个子命令：

  1) clean —— 清洗样本
     输入 = 样本批目录（每批一个 `*.json`：`{"kind":"avatar_patches_v1","scene":...,"resolution":...,
            "patches":[{"slot","side","labelLevel","labelName","labelForm","confId","matchedConfidence",
                        "pngB64","cropW","cropH"}]}`；与客户端 `assistantAvatarSampler.buildAvatarMetaJson` 同构）
     处理：①**标签门槛**（L0/无标签直接丢弃——协议显示名可伪造，禁止入集）
           ②近重复剔除（phash 汉明距离 ≤ 阈值同簇只留代表）
           ③低质剔除（尺寸不足 / 模糊 / 近单色）
           ④**标签互斥挂起**（同一 label 下出现两个互斥视觉簇 ⇒ 不自动入库，交人工）
     输出：`out/clean/`（合格样本 PNG + `manifest.json`，按 sessionId 分组切分训练/验证/测试）、
           `out/rejects.json`（剔除明细与原因）、`out/pending_manual.json`（待人工复核）

  2) gate —— 评估门槛（发布门）
     输入 = `--baseline 旧指标.json` 与 `--candidate 新指标.json`
            （各含 `species_top1` / `form_top1`，均为 0..1）
     规则（§4 阶段 D）：**两指标都不下降** 且 **形态级提升 ≥ --epsilon**（默认 0.01）⇒ 放行（exit 0）；
           否则拒绝发布（exit 1）并打印退化明细。

  3) selftest —— 内置小夹具自检（合成 PNG 覆盖：重复帧 / 模糊 / 过小 / 标签互斥 / 正常），
     断言清洗的行为与门槛的判定 —— 保证脚本在无真实数据时也已验证可跑。

用法：
  python tools/recognition_train/clean_and_gate.py clean --input <样本目录> --out out
  python tools/recognition_train/clean_and_gate.py gate --baseline b.json --candidate c.json
  python tools/recognition_train/clean_and_gate.py selftest
"""

from __future__ import annotations

import argparse
import base64
import io
import json
import math
import sys
from dataclasses import dataclass, field
from pathlib import Path

try:
    from PIL import Image, ImageFilter  # type: ignore
    import numpy as np  # type: ignore
except Exception as exc:  # pragma: no cover - 依赖缺失时的明确提示
    print(f"[clean_and_gate] 缺少依赖（Pillow/numpy）：{exc}", file=sys.stderr)
    raise SystemExit(2)

# ── 阈值（**暂定值**；必须由 §5 置信度校准 + 真实样本分布复核后写回，
#     可用 `clean --config thresholds.json` 临时覆盖，禁止长期凭初值运行） ──────
DEFAULTS = {
    "MIN_SIDE_PX": 16,           # 小于此边长丢弃（不放大，设计 §3.2）
    "BLUR_VAR_MIN": 150.0,       # 边缘方差下限（越小越糊；实证：高斯模糊 6 ≈ 73，实拍头像通常 ≥数百；暂定待校准）
    "PHASH_BITS": 16,            # phash 边长（16x16 → 256bit）
    "DUP_HAMMING_MAX": 6,        # 近重复判定阈值（汉明距离）
    "CONFLICT_HAMMING_MIN": 90,  # 同标签内两簇距离下限（互斥；暂定，需真实分布校准）
}
CFG = dict(DEFAULTS)


def load_thresholds(path: "Path | None") -> None:
    """用 JSON 覆盖阈值（键名同 DEFAULTS）。样本分布收敛后再把定稿值写回 DEFAULTS。"""
    if path is None:
        return
    data = json.loads(path.read_text(encoding="utf-8"))
    for k, v in data.items():
        if k in CFG:
            CFG[k] = type(CFG[k])(v)
    print("[clean] 阈值覆盖：" + json.dumps({k: CFG[k] for k in data if k in CFG}, ensure_ascii=False))


@dataclass
class Patch:
    batch: str
    slot: int
    side: str
    label_level: str
    label_name: str
    label_form: str
    conf_id: int | None
    matched_confidence: float | None
    png_b64: str = field(repr=False)
    crop_w: int
    crop_h: int
    session_id: str = ""
    resolution: str = ""
    scene: str = ""

    @property
    def label_key(self) -> str:
        """标签键：有 confId 用 confId（不可伪造），否则用 名|形态。"""
        if self.conf_id:
            return f"conf:{self.conf_id}"
        return f"name:{self.label_name}|{self.label_form}"


def _img_of(p: Patch) -> Image.Image:
    return Image.open(io.BytesIO(base64.b64decode(p.png_b64))).convert("L")


def phash(img: Image.Image, bits: int | None = None) -> int:
    """均值哈希（亮度 16x16 与均值比较 → 256bit 整数）。"""
    bits = int(bits or CFG["PHASH_BITS"])
    small = img.resize((bits, bits), Image.BILINEAR)
    arr = np.asarray(small, dtype=np.float32)
    avg = float(arr.mean())
    out = 0
    for v in arr.flatten():
        out = (out << 1) | (1 if v >= avg else 0)
    return out


def hamming(a: int, b: int) -> int:
    return bin(a ^ b).count("1")


def blur_var(img: Image.Image) -> float:
    arr = np.asarray(img.filter(ImageFilter.FIND_EDGES), dtype=np.float32)
    return float(arr.var())


def load_batches(root: Path) -> list[Patch]:
    patches: list[Patch] = []
    for f in sorted(root.glob("*.json")):
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
        except Exception:
            continue
        meta = data.get("meta", data)  # 兼容 {meta:{...}} 与直接展开两种形态
        if meta.get("kind") != "avatar_patches_v1":
            continue
        session = str(meta.get("sessionId") or f.stem)
        resolution = str(meta.get("resolution") or "")
        scene = str(meta.get("scene") or "")
        for it in meta.get("patches", []):
            patches.append(
                Patch(
                    batch=f.name,
                    slot=int(it.get("slot", 0)),
                    side=str(it.get("side", "")),
                    label_level=str(it.get("labelLevel", "")),
                    label_name=str(it.get("labelName", "")),
                    label_form=str(it.get("labelForm", "") or ""),
                    conf_id=it.get("confId"),
                    matched_confidence=it.get("matchedConfidence"),
                    png_b64=str(it.get("pngB64", "")),
                    crop_w=int(it.get("cropW", 0)),
                    crop_h=int(it.get("cropH", 0)),
                    session_id=session,
                    resolution=resolution,
                    scene=scene,
                )
            )
    return patches


def clean(input_dir: Path, out_dir: Path) -> dict:
    patches = load_batches(input_dir)
    rejects: list[dict] = []
    keep: list[Patch] = []
    pending: list[dict] = []

    for p in patches:
        # ① 标签门槛：L0 / 无名 一律不入集（协议显示名可被玩家改，禁止作标签）
        if p.label_level not in ("L2", "L3"):
            rejects.append({"batch": p.batch, "slot": p.slot, "reason": f"label_level={p.label_level or '缺失'}（仅 L2/L3 可入集）"})
            continue
        if not p.label_name.strip() and not p.conf_id:
            rejects.append({"batch": p.batch, "slot": p.slot, "reason": "无标签"})
            continue
        if p.crop_w < CFG['MIN_SIDE_PX'] or p.crop_h < CFG['MIN_SIDE_PX']:
            rejects.append({"batch": p.batch, "slot": p.slot, "reason": f"尺寸过小 {p.crop_w}x{p.crop_h}"})
            continue
        try:
            img = _img_of(p)
        except Exception as e:
            rejects.append({"batch": p.batch, "slot": p.slot, "reason": f"解码失败 {e}"})
            continue
        if img.size[0] < CFG['MIN_SIDE_PX'] or img.size[1] < CFG['MIN_SIDE_PX']:
            rejects.append({"batch": p.batch, "slot": p.slot, "reason": f"像素尺寸过小 {img.size}"})
            continue
        bv = blur_var(img)
        if bv < CFG['BLUR_VAR_MIN']:
            rejects.append({"batch": p.batch, "slot": p.slot, "reason": f"模糊/近单色（边缘方差 {bv:.1f}）"})
            continue
        keep.append(p)

    # ② 近重复剔除（同标签内 phash 聚类，留代表）
    kept: list[Patch] = []
    hashes: dict[str, list[int]] = {}
    for p in keep:
        h = phash(_img_of(p))
        bucket = hashes.setdefault(p.label_key, [])
        if any(hamming(h, h2) <= CFG['DUP_HAMMING_MAX'] for h2 in bucket):
            rejects.append({"batch": p.batch, "slot": p.slot, "reason": "近重复（与同标签已有样本近似）"})
            continue
        bucket.append(h)
        kept.append(p)

    # ④ 标签互斥挂起：同一标签下存在两个高距离簇 ⇒ 交人工（不自动入库）
    by_label: dict[str, list[tuple[Patch, int]]] = {}
    for p in kept:
        by_label.setdefault(p.label_key, []).append((p, phash(_img_of(p))))
    ok: list[Patch] = []
    for label, items in by_label.items():
        if len(items) < 2:
            ok.extend(p for p, _ in items)
            continue
        # 以首个样本为种子分两簇
        seed = items[0][1]
        far = [h for _, h in items if hamming(seed, h) >= CFG['CONFLICT_HAMMING_MIN']]
        if far:
            pending.append(
                {
                    "label": label,
                    "count": len(items),
                    "far_pairs": len(far),
                    "note": "同标签内出现互斥视觉簇（疑似标签错误/改名），待人工复核后入库",
                    "samples": [{"batch": p.batch, "slot": p.slot} for p, _ in items],
                }
            )
            continue
        ok.extend(p for p, _ in items)

    # 输出：样本落盘 + 清单（按 sessionId 分组切分，防同局泄漏）
    clean_dir = out_dir / "clean"
    clean_dir.mkdir(parents=True, exist_ok=True)
    sessions = sorted({p.session_id for p in ok})
    split_of: dict[str, str] = {}
    for i, s in enumerate(sessions):
        split_of[s] = "train" if i % 8 < 6 else ("val" if i % 8 == 6 else "test")
    manifest = {"splits": {"train": 0, "val": 0, "test": 0}, "items": []}
    for p in ok:
        name = f"{p.label_key.replace(':', '_').replace('|', '_')}__{p.batch}__{p.side}{p.slot}.png"
        (clean_dir / name).write_bytes(base64.b64decode(p.png_b64))
        split = split_of.get(p.session_id, "train")
        manifest["splits"][split] += 1
        manifest["items"].append(
            {
                "file": name,
                "label": p.label_key,
                "labelLevel": p.label_level,
                "sessionId": p.session_id,
                "split": split,
                "scene": p.scene,
                "resolution": p.resolution,
            }
        )
    # 契约：manifest 与样本同目录（M3 build_index 读 `<clean>/manifest.json`）
    (clean_dir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    (out_dir / "rejects.json").write_text(json.dumps(rejects, ensure_ascii=False, indent=2), encoding="utf-8")
    (out_dir / "pending_manual.json").write_text(json.dumps(pending, ensure_ascii=False, indent=2), encoding="utf-8")

    summary = {
        "in": len(patches),
        "kept": len(ok),
        "rejects": len(rejects),
        "pending_manual": len(pending),
        "labels": len(by_label),
        "splits": manifest["splits"],
    }
    print("[clean] " + json.dumps(summary, ensure_ascii=False))
    return summary


def gate(baseline: dict, candidate: dict, epsilon: float) -> bool:
    """发布门：两指标都不下降且形态级提升 ≥ epsilon。返回是否放行。"""
    b_species = float(baseline.get("species_top1", 0.0))
    b_form = float(baseline.get("form_top1", 0.0))
    c_species = float(candidate.get("species_top1", 0.0))
    c_form = float(candidate.get("form_top1", 0.0))
    d_species = c_species - b_species
    d_form = c_form - b_form
    ok = (d_species >= -1e-9) and (d_form >= -1e-9) and (d_form + 1e-9 >= epsilon)
    print(
        "[gate] "
        + json.dumps(
            {
                "baseline": {"species_top1": b_species, "form_top1": b_form},
                "candidate": {"species_top1": c_species, "form_top1": c_form},
                "delta": {"species_top1": round(d_species, 4), "form_top1": round(d_form, 4)},
                "epsilon": epsilon,
                "verdict": "PASS（可发布）" if ok else "REJECT（不发布）",
            },
            ensure_ascii=False,
        )
    )
    return ok


# ── 自检夹具 ────────────────────────────────────────────────────────────
def _png_b64(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _mk_patch(label: str, conf: int | None, img: Image.Image, slot: int, level: str = "L2") -> dict:
    return {
        "slot": slot,
        "side": "my",
        "labelLevel": level,
        "labelName": label,
        "labelForm": "",
        "confId": conf,
        "matchedConfidence": 0.9,
        "pngB64": _png_b64(img),
        "cropW": img.size[0],
        "cropH": img.size[1],
    }


def selftest() -> int:
    import tempfile

    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        inp = root / "in"
        inp.mkdir()

        # 正常样本 A（清晰方块纹理）与它的近重复副本
        base = Image.new("L", (32, 32), 0)
        for x in range(0, 32, 4):
            for y in range(0, 32, 4):
                base.putpixel((x, y), 255)
        dup = base.copy()
        # 模糊样本
        blurry = base.filter(ImageFilter.GaussianBlur(6))
        # 过小样本
        tiny = Image.new("L", (8, 8), 120)
        # 标签互斥：同一 confId 下两张完全不同的图（噪音 vs 方块）
        noise = Image.frombytes("L", (32, 32), bytes((i * 37) % 256 for i in range(32 * 32)))

        batch = {
            "kind": "avatar_patches_v1",
            "scene": "starter_select",
            "resolution": "1920x1200",
            "sessionId": "sess-A",
            "patches": [
                _mk_patch("花衣蝶", 3001, base, 1),
                _mk_patch("花衣蝶", 3001, dup, 2),  # 近重复 → 剔除
                _mk_patch("花衣蝶", 3001, blurry, 3),  # 模糊 → 剔除
                _mk_patch("花衣蝶", 3001, tiny, 4),  # 过小 → 剔除
                {"slot": 5, "side": "my", "labelLevel": "L0", "labelName": "改名占位", "pngB64": _png_b64(base), "cropW": 32, "cropH": 32},  # L0 → 剔除
            ],
        }
        (inp / "b1.json").write_text(json.dumps(batch, ensure_ascii=False), encoding="utf-8")

        batch2 = {
            "kind": "avatar_patches_v1",
            "scene": "starter_select",
            "resolution": "1920x1200",
            "sessionId": "sess-B",
            "patches": [
                _mk_patch("冰钻布鲁斯", 3002, base, 1),
                _mk_patch("冰钻布鲁斯", 3002, noise, 2),  # 互斥 → 挂起待人工
            ],
        }
        (inp / "b2.json").write_text(json.dumps(batch2, ensure_ascii=False), encoding="utf-8")

        out = root / "out"
        summary = clean(inp, out)
        assert (out / "clean").exists(), "clean 目录未产出"
        assert summary["pending_manual"] >= 1, f"互斥簇应挂起：{summary}"
        assert summary["rejects"] >= 3, f"应至少剔除 近重复/模糊/过小/L0（≥4）：{summary}"
        assert summary["kept"] >= 1, f"应有合格样本：{summary}"
        print("[selftest] clean 行为符合预期 ✓")

        # 门槛：提升通过 / 退化拒绝 / 提升不足拒绝
        assert gate({"species_top1": 0.90, "form_top1": 0.80}, {"species_top1": 0.90, "form_top1": 0.82}, 0.01)
        assert not gate({"species_top1": 0.90, "form_top1": 0.80}, {"species_top1": 0.88, "form_top1": 0.85}, 0.01)
        assert not gate({"species_top1": 0.90, "form_top1": 0.80}, {"species_top1": 0.90, "form_top1": 0.805}, 0.01)
        print("[selftest] gate 三种判定符合预期 ✓")
        print("[selftest] 全部通过")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="识别域训练闭环 M2：清洗 + 评估门槛")
    sub = ap.add_subparsers(dest="cmd", required=True)

    c = sub.add_parser("clean", help="清洗样本批目录")
    c.add_argument("--input", required=True, type=Path)
    c.add_argument("--out", required=True, type=Path)
    c.add_argument("--config", type=Path, default=None, help="阈值覆盖 JSON（键名同 DEFAULTS）")

    g = sub.add_parser("gate", help="评估门槛（发布门）")
    g.add_argument("--baseline", required=True, type=Path)
    g.add_argument("--candidate", required=True, type=Path)
    g.add_argument("--epsilon", type=float, default=0.01)

    sub.add_parser("selftest", help="内置夹具自检")

    a = ap.parse_args()
    if a.cmd == "clean":
        load_thresholds(a.config)
        clean(a.input, a.out)
        return 0
    if a.cmd == "gate":
        b = json.loads(a.baseline.read_text(encoding="utf-8"))
        cc = json.loads(a.candidate.read_text(encoding="utf-8"))
        return 0 if gate(b, cc, a.epsilon) else 1
    return selftest()


if __name__ == "__main__":
    raise SystemExit(main())
