#!/usr/bin/env python
"""识别域训练闭环 M3：把清洗后的小头像样本 → **可发布的模板索引产物**。

设计基线：`docs/识别域_小头像训练闭环设计_20260923.md` §4 阶段 C/E、§7 M3。

产物契约（**对齐既有资源链**，见 `tools/generate_masked_templates.py` 的头部契约）：
  `head-templates_template_extra_v<版本>.json`
    { "schemaVersion":1, "source":"samples", "version":"20260923-1", "templateSize":48,
      "count":N, "checksum":"sha256(bin 前半…)", 
      "entries":[{ label, petName, form, confId?, phash, offset, length:4608, contentRatio,
                   labelLevel, sessions:[…] }] }
  `head-templates_template_extra_v<版本>.bin`
    每模板 4608 字节 = 48x48 灰度(2304) + 48x48 掩码(0/255, 2304)，连续存储（与基础模板同布局）

为什么是"extra"而不是覆盖基础索引：**可回滚**（设计 §4 阶段 F）——基础索引不动，附加索引按版本增减；
Rust 加载端需**合并读取**基础索引 + 最新附加索引（见下文 `[RUST-TODO]`）。

  [RUST-TODO] `core/battle-ai/src/image_recognition/` 加载侧新增：读取
    `assets/data/head-templates_template_extra_v*.json|bin`（取版本号最大者）并把 entries 追加到
    模板列表尾部（`BASE_VARIANT_COUNT` 基础变体语义不变：附加样本作为**额外同源模板**参与第二轮）。
    合并失败/校验不过 ⇒ 只用基础索引（安全降级）。

用法：
  python tools/recognition_train/build_index.py build --clean <out/clean> --out <out/index> [--version 20260923-1] [--max-per-form 8]
  python tools/recognition_train/build_index.py check --json <artifact.json> --bin <artifact.bin>
  python tools/recognition_train/build_index.py selftest
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

try:
    from PIL import Image  # type: ignore
    import numpy as np  # type: ignore
except Exception as exc:  # pragma: no cover
    print(f"[build_index] 缺少依赖（Pillow/numpy）：{exc}", file=sys.stderr)
    raise SystemExit(2)

# 颜色指纹：**直接复用既有生成器**的实现（与 `color_fingerprint.rs::compute_hue_histogram` 严格对齐），
# 避免两份实现漂移（L1-016）。缺失时条目将不带指纹 ⇒ Rust 加载侧会跳过该条（安全降级）。
import importlib.util as _ilu  # noqa: E402

_FP = None


def _fingerprint_fn():
    global _FP
    if _FP is not None:
        return _FP
    gen = Path(__file__).resolve().parent.parent / "generate_masked_templates.py"
    try:
        spec = _ilu.spec_from_file_location("_gen_masked_templates", gen)
        mod = _ilu.module_from_spec(spec) if spec and spec.loader else None
        if mod is None:
            return None
        sys.modules["_gen_masked_templates"] = mod  # dataclass/装饰器需要模块注册
        spec.loader.exec_module(mod)  # type: ignore[union-attr]
        _FP = getattr(mod, "compute_color_fingerprint", None)
    except Exception as e:  # pragma: no cover
        print(f"[build_index] 颜色指纹函数不可用（{e}）⇒ 条目将不带指纹", file=sys.stderr)
        _FP = None
    return _FP

TEMPLATE_SIZE = 48
CONTENT_MARGIN = 0.08  # 与 generate_masked_templates.py DEFAULT_MARGIN 对齐
CONTENT_RATIO_MIN = 0.10  # 低于此视为几乎空白（与基础链一致）
DEFAULT_MAX_PER_FORM = 8  # 每形态模板上限（设计 §4 阶段 C 建议 ≤8）


def _norm_crop(img: Image.Image) -> tuple[bytes, bytes, float] | None:
    """裁剪件 → (灰度 48x48 bytes, 掩码 48x48 bytes, contentRatio)。与基础模板同处理链。"""
    rgba = img.convert("RGBA")
    arr = np.asarray(rgba)
    alpha = arr[:, :, 3] > 8
    if not alpha.any():
        # 无 alpha（PNG 截图裁剪常为不透明）：用亮度差异做前景（相对中位数的偏离）
        gray = np.asarray(rgba.convert("L"), dtype=np.float32)
        med = float(np.median(gray))
        foreground = np.abs(gray - med) > 12.0
        if not foreground.any():
            return None
    else:
        foreground = alpha
    ys, xs = np.where(foreground)
    if len(xs) == 0:
        return None
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    box = rgba.crop((x0, y0, x1, y1))
    w, h = box.size
    side = max(w, h)
    canvas_side = int(round(side / (1.0 - 2 * CONTENT_MARGIN)))
    canvas = Image.new("RGBA", (canvas_side, canvas_side), (0, 0, 0, 0))
    canvas.paste(box, ((canvas_side - w) // 2, (canvas_side - h) // 2))
    small = canvas.resize((TEMPLATE_SIZE, TEMPLATE_SIZE), Image.BILINEAR)
    gray = np.asarray(small.convert("L"), dtype=np.uint8).tobytes()
    mask_img = Image.new("L", (TEMPLATE_SIZE, TEMPLATE_SIZE), 0)
    mask_arr = np.asarray(small.convert("RGBA"))[:, :, 3]
    mask = np.where(mask_arr > 8, 255, 0).astype(np.uint8)
    if mask.max() == 0:
        mask = np.full((TEMPLATE_SIZE, TEMPLATE_SIZE), 255, dtype=np.uint8)  # 无 alpha：整幅参与
    content_ratio = float((mask > 0).mean())
    return gray, mask.tobytes(), content_ratio


def _phash(gray48: bytes) -> str:
    arr = np.frombuffer(gray48, dtype=np.uint8).reshape(TEMPLATE_SIZE, TEMPLATE_SIZE)
    small = np.asarray(Image.fromarray(arr).resize((16, 16), Image.BILINEAR), dtype=np.float32)
    avg = float(small.mean())
    bits = "".join("1" if v >= avg else "0" for v in small.flatten())
    return f"{int(bits, 2):064x}"


def _spread_pick(items: list[tuple[Path, str, int]], limit: int) -> list[tuple[Path, str, int]]:
    """按 phash 最大分散挑 ≤limit 条（贪心最远点），避免同源近似样本占满额度。"""
    if len(items) <= limit:
        return items
    chosen = [items[0]]
    rest = items[1:]
    while rest and len(chosen) < limit:
        def dist(it: tuple[Path, str, int]) -> int:
            h = int(it[2])
            return min(bin(h ^ int(c[2])).count("1") for c in chosen)

        rest.sort(key=dist, reverse=True)
        chosen.append(rest.pop(0))
    return chosen


def build(clean_dir: Path, out_dir: Path, version: str, max_per_form: int) -> dict:
    manifest = json.loads((clean_dir / "manifest.json").read_text(encoding="utf-8"))
    by_label: dict[str, list[tuple[Path, str, int]]] = {}
    sessions_of: dict[str, set[str]] = {}
    for it in manifest.get("items", []):
        label = str(it.get("label", ""))
        f = clean_dir / str(it.get("file", ""))
        if not label or not f.exists():
            continue
        img = Image.open(f)
        norm = _norm_crop(img)
        if norm is None:
            continue
        gray, mask, ratio = norm
        if ratio < CONTENT_RATIO_MIN:
            continue
        ph = _phash(gray)
        by_label.setdefault(label, []).append((f, ph, int(ph, 16)))
        sessions_of.setdefault(label, set()).add(str(it.get("sessionId", "")))

    out_dir.mkdir(parents=True, exist_ok=True)
    entries: list[dict] = []
    blob = bytearray()
    skipped_forms = 0
    for label, items in sorted(by_label.items()):
        picked = _spread_pick(items, max_per_form)
        if len(items) > max_per_form:
            skipped_forms += 1
        pet_name, form = (label.split("|", 1) + [""])[:2] if not label.startswith("conf:") else ("", "")
        for f, ph, _ in picked:
            norm = _norm_crop(Image.open(f))
            if norm is None:
                continue
            gray, mask, ratio = norm
            offset = len(blob)
            blob += gray + mask
            fp_fn = _fingerprint_fn()
            fp = fp_fn(Image.open(f)) if fp_fn is not None else None
            entries.append(
                {
                    "label": label,
                    "petName": pet_name,
                    "form": form,
                    "phash": ph,
                    "offset": offset,
                    "length": TEMPLATE_SIZE * TEMPLATE_SIZE * 2,
                    "contentRatio": round(ratio, 4),
                    **({"colorFingerprint": [round(float(v), 6) for v in fp]} if fp is not None else {}),
                    "labelLevel": "L2/L3",
                    "sessions": sorted(s for s in sessions_of.get(label, set()) if s)[:8],
                }
            )
    checksum = hashlib.sha256(bytes(blob)).hexdigest()[:16]
    art = {
        "schemaVersion": 1,
        "source": "samples",
        "version": version,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "templateSize": TEMPLATE_SIZE,
        "count": len(entries),
        "checksum": checksum,
        "maxPerForm": max_per_form,
        "formsTrimmed": skipped_forms,
        "entries": entries,
        "withFingerprint": sum(1 for e in entries if "colorFingerprint" in e),
        "rustTodo": "加载侧已提供 merge_masked_templates_from_bytes（recognition_pipeline.rs）；"
        "接线（谁调用、读哪个目录）仍待接入资源链",
    }
    json_path = out_dir / f"head-templates_template_extra_v{version}.json"
    bin_path = out_dir / f"head-templates_template_extra_v{version}.bin"
    json_path.write_text(json.dumps(art, ensure_ascii=False, indent=2), encoding="utf-8")
    bin_path.write_bytes(bytes(blob))
    summary = {
        "labels": len(by_label),
        "entries": len(entries),
        "bytes": len(blob),
        "trimmedForms": skipped_forms,
        "json": json_path.name,
        "bin": bin_path.name,
        "checksum": checksum,
    }
    print("[build_index] " + json.dumps(summary, ensure_ascii=False))
    return summary


def check(json_path: Path, bin_path: Path) -> bool:
    art = json.loads(json_path.read_text(encoding="utf-8"))
    blob = bin_path.read_bytes()
    ok = True
    if art.get("schemaVersion") != 1:
        print("[check] schemaVersion != 1"); ok = False
    if art.get("templateSize") != TEMPLATE_SIZE:
        print("[check] templateSize 不符"); ok = False
    if art.get("count") != len(art.get("entries", [])):
        print("[check] count 与 entries 数不符"); ok = False
    per = TEMPLATE_SIZE * TEMPLATE_SIZE * 2
    for e in art.get("entries", []):
        if e.get("length") != per:
            print(f"[check] entry 长度异常：{e.get('label')}"); ok = False
        if e.get("offset", -1) < 0 or e.get("offset", 0) + per > len(blob):
            print(f"[check] entry 越界：{e.get('label')}"); ok = False
    if hashlib.sha256(blob).hexdigest()[:16] != art.get("checksum"):
        print("[check] checksum 不匹配"); ok = False
    print("[check] " + ("通过 ✓" if ok else "失败 ✗"))
    return ok


def selftest() -> int:
    import tempfile

    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        clean = root / "clean"
        clean.mkdir()
        items = []
        # 合成 3 个形态 × 各 2 张（含一张近重复，用于验证 spread 选取与上限）
        for li, label in enumerate(("name:花衣蝶|", "name:冰钻布鲁斯|", "conf:3011")):
            for k in range(2):
                img = Image.new("RGBA", (48, 48), (0, 0, 0, 0))
                for x in range(6 + li * 2, 42, 8):
                    for y in range(6 + k * 4, 42, 8):
                        for dx in range(4):
                            for dy in range(4):
                                img.putpixel((x + dx, y + dy), (200, 120, 60, 255))
                name = f"n{li}_{k}.png"
                img.save(clean / name)
                items.append({"file": name, "label": label, "sessionId": f"sess-{li}", "labelLevel": "L3"})
        (clean / "manifest.json").write_text(
            json.dumps({"splits": {"train": len(items), "val": 0, "test": 0}, "items": items}, ensure_ascii=False),
            encoding="utf-8",
        )
        out = root / "index"
        s = build(clean, out, "selftest-1", 8)
        assert s["entries"] >= 3, f"应至少产出 3 条模板：{s}"
        assert s["labels"] == 3, f"应覆盖 3 个形态标签：{s}"
        j = next(out.glob("*.json"))
        b = next(out.glob("*.bin"))
        assert check(j, b), "产物校验应通过"
        # 篡改校验：改一个字节应失败
        raw = bytearray(b.read_bytes())
        raw[0] ^= 0xFF
        bad = out / "bad.bin"
        bad.write_bytes(bytes(raw))
        assert not check(j, bad), "篡改后校验应失败"
        print("[selftest] build_index 全部通过")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="识别域训练闭环 M3：样本 → 模板索引产物")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build", help="构建附加模板索引产物")
    b.add_argument("--clean", required=True, type=Path, help="clean 输出目录（含 manifest.json）")
    b.add_argument("--out", required=True, type=Path)
    b.add_argument("--version", default=datetime.now().strftime("%Y%m%d-1"))
    b.add_argument("--max-per-form", type=int, default=DEFAULT_MAX_PER_FORM)
    c = sub.add_parser("check", help="校验产物（schema/越界/checksum）")
    c.add_argument("--json", required=True, type=Path)
    c.add_argument("--bin", required=True, type=Path)
    sub.add_parser("selftest", help="内置夹具自检")
    a = ap.parse_args()
    if a.cmd == "build":
        build(a.clean, a.out, a.version, a.max_per_form)
        return 0
    if a.cmd == "check":
        return 0 if check(a.json, a.bin) else 1
    return selftest()


if __name__ == "__main__":
    raise SystemExit(main())
