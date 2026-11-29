#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""战斗效果图标导入：按官方 PaperSprite 帧表从图集确定性裁切（2026-10-26 重写）。

历史：本文件原为 `BuffIcon.webp` 的连通域猜测切图器（依赖已失传的
`confirmed_matches.json` 人工对表）。2026-10-26 起改为**官方帧表裁切**（ADR-199 §2.8）：

  - `BUFF_CONF.icon = PaperSprite'.../BuffIcon/Frames/<stem>_png'` = 官方 buff id → 帧；
  - 天气 / buff 类型徽章 → `Combat` 图集（`WEATHER_CONF` / `BUFF_TYPE`）；
  - NrcUnpack 已导出 `Frames/<stem>_png.json`（BakedSourceUV/Dimension 像素矩形）与
    `Textures/<atlas>.png`（BC7 → RGBA，alpha 完整）⇒ 按矩形裁切，不再做像素猜测。

产物（stage → 人工审核 → promote）：
  - `assets/icons/effects/{frame_<stem>,weather_<id>,type_<id>}.png`
  - `assets/icons/effects/manifest.json`
  - `desktop/web/packages/web-app/src/data/effectIconMap.generated.ts`
  - `tools/_audit_out/data-package_icon_import_report.json`

审核页为什么按「buff 名」分组：**id → 帧**是游戏配置字段（非本工具推断），人能判断的只有
「这张图配这些名字合不合理」——`review_by_name.html` 以「帧 → 引用它的 buff 名」呈现，
不需要记 id（用户 2026-10-26 口径）。

用法：
    python tools/cut_buff_icons.py --dry-run [--parsed DIR]
    python tools/cut_buff_icons.py --stage
    python tools/cut_buff_icons.py --promote    # 人工过目后晋级（删文件 = 否决）
    python tools/cut_buff_icons.py --execute    # 跳过审核（慎用）

安全：写盘目标根为字面量常量（启动校验与仓库一致），批量写入经内存 ZIP 数据提取到固定根
（成员名逐条白名单校验，不拼接任意路径）；读数据提取目录只读且做根内校验。
"""
from __future__ import annotations

import argparse
import collections
import hashlib
import io
import json
import os
import re
import shutil
import sys
import zipfile
from datetime import datetime, timezone

from PIL import Image

HERE = os.path.realpath(os.path.dirname(os.path.abspath(__file__)))
PROJ = os.path.realpath(os.path.dirname(HERE))
DEFAULT_PARSED = r"D:\pak_unpack_test\parsed"

STAGE_ROOT = os.path.realpath(r"D:\VScodeWorkspace\loy_showdown\tools\_staging\icon_effects")
OUT_DIR = os.path.realpath(r"D:\VScodeWorkspace\loy_showdown\assets\icons\effects")
REPORT_DIR = os.path.realpath(r"D:\VScodeWorkspace\loy_showdown\tools\_audit_out")
WEB_TS_DIR = os.path.realpath(
    r"D:\VScodeWorkspace\loy_showdown\desktop\web\packages\web-app\src\data"
)
REPORT_NAME = "data-package_icon_import_report.json"
WEB_TS_NAME = "effectIconMap.generated.ts"
WEB_TS_OUT = os.path.join(WEB_TS_DIR, WEB_TS_NAME)

CONF_REL = "NRC/Content/ScriptC/Data/Bin/BinDataCompressed"
BUFFICON_REL = "NRC/Content/NewRoco/Modules/System/Common/Icon/BuffIcon"
COMBAT_REL = "NRC/Content/NewRoco/Modules/System/BattleUI/Raw/Atlas/Combat"

FRAME_RE = re.compile(r"Frames/([0-9A-Za-z_]+)_png[.'\"]")
MEMBER_RE = re.compile(r"^[A-Za-z0-9_.-]+\.(png|json|html|ts)$")
STEM_RE = re.compile(r"^[0-9A-Za-z_]+$")

# 人工确认的「占位 / 通用」帧（2026-10-26 用户核对 免疫、恶魔的晚宴 后新增）：
# 这些帧的图**不代表具体 buff 语义**，不写入 BUFF_EFFECT_ICON（前端回落类别/文字）。
# 维护方式：全量校准时逐帧看图，把「明显是问号/通用兜底」的帧加进来并写原因（L1-019 显性化）。
PLACEHOLDER_FRAMES: dict[str, str] = {
    "800019": "通用兜底图标（被 202 个不同名字 / 1345 行引用；黄底双箭头）",
    "810036": "问号占位图标（免疫 / 作弊？ / 吃坏肚子 / 噩梦污染 共用，语义无关）",
}


def _assert_roots_match_repo() -> None:
    expected = {
        "STAGE_ROOT": os.path.realpath(os.path.join(HERE, "_staging", "icon_effects")),
        "OUT_DIR": os.path.realpath(os.path.join(PROJ, "assets", "icons", "effects")),
        "REPORT_DIR": os.path.realpath(os.path.join(HERE, "_audit_out")),
        "WEB_TS_DIR": os.path.realpath(
            os.path.join(PROJ, "desktop", "web", "packages", "web-app", "src", "data")
        ),
    }
    actual = {"STAGE_ROOT": STAGE_ROOT, "OUT_DIR": OUT_DIR,
              "REPORT_DIR": REPORT_DIR, "WEB_TS_DIR": WEB_TS_DIR}
    for key, path in expected.items():
        if actual[key] != path:
            raise SystemExit(f"写盘常量与仓库不一致：{key}={actual[key]} != {path}；请更新顶部常量")


def _member_name(name: str) -> str:
    if (not name or name in (".", "..") or name != os.path.basename(name)
            or "/" in name or "\\" in name or ".." in name or "\x00" in name
            or not MEMBER_RE.match(name)):
        raise ValueError(f"非法成员名: {name!r}")
    return name


def _zip_extract(root: str, files: dict[str, bytes]) -> None:
    """批量写：内存 ZIP → 固定根数据提取（成员名逐条白名单）。"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, data in files.items():
            zf.writestr(_member_name(name), data)
    buf.seek(0)
    with zipfile.ZipFile(buf) as zf:
        zf.extractall(root)


# ── 读（只读；根内校验）──────────────────────────────────────────

def read_json_in(parsed_root: str, rel: str) -> dict:
    root = os.path.realpath(parsed_root)
    dst = os.path.realpath(os.path.join(root, rel))
    if not dst.startswith(root + os.sep):
        raise ValueError(f"路径越界: {rel!r}")
    with open(dst, encoding="utf-8") as f:
        return json.load(f)


def read_stage(name: str) -> str | None:
    dst = os.path.realpath(os.path.join(STAGE_ROOT, _member_name(name)))
    if not dst.startswith(STAGE_ROOT + os.sep) or not os.path.isfile(dst):
        return None
    with open(dst, encoding="utf-8") as f:
        return f.read()


def staged_exists(name: str) -> bool:
    try:
        dst = os.path.realpath(os.path.join(STAGE_ROOT, _member_name(name)))
    except ValueError:
        return False
    return dst.startswith(STAGE_ROOT + os.sep) and os.path.isfile(dst)


# ── 配置 / 帧表解析 ──────────────────────────────────────────────

def load_rows(rows) -> dict:
    if isinstance(rows, dict) and "RocoDataRows" in rows:
        rows = rows["RocoDataRows"]
    if isinstance(rows, list):
        return {str(r.get("id")): r for r in rows if isinstance(r, dict)}
    if isinstance(rows, dict):
        return {str(k): v for k, v in rows.items() if isinstance(v, dict)}
    return {}


def frame_stem(icon_ref) -> str | None:
    if not isinstance(icon_ref, str):
        return None
    m = FRAME_RE.search(icon_ref)
    return m.group(1) if m else None


def load_frame_rect(frame_json_path: str):
    if not os.path.isfile(frame_json_path):
        return None
    with open(frame_json_path, encoding="utf-8") as f:
        entries = json.load(f)
    if not isinstance(entries, list):
        return None
    for entry in entries:
        if not isinstance(entry, dict) or entry.get("Type") != "PaperSprite":
            continue
        props = entry.get("Properties") or {}
        uv, dim = props.get("BakedSourceUV") or {}, props.get("BakedSourceDimension") or {}
        try:
            x, y = float(uv["X"]), float(uv["Y"])
            w, h = float(dim["X"]), float(dim["Y"])
        except (KeyError, TypeError, ValueError):
            return None
        if w <= 0 or h <= 0:
            return None
        return (int(round(x)), int(round(y)), int(round(w)), int(round(h)))
    return None


def crop_frame(atlas: Image.Image, rect):
    x, y, w, h = rect
    if x < 0 or y < 0 or x + w > atlas.width or y + h > atlas.height:
        return None
    return atlas.crop((x, y, x + w, y + h)).convert("RGBA")


def alpha_stats(img: Image.Image) -> dict:
    values = list(img.getchannel("A").getdata())
    total = len(values) or 1
    corners = [img.getchannel("A").getpixel(p) for p in (
        (0, 0), (img.width - 1, 0), (0, img.height - 1), (img.width - 1, img.height - 1)
    )]
    return {"transparent_ratio": round(sum(1 for v in values if v == 0) / total, 4),
            "corner_alpha": corners}


def png_bytes(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def collect_targets(parsed: str) -> dict:
    buff_conf = load_rows(read_json_in(parsed, CONF_REL + "/BUFF_CONF.json"))
    weather_conf = load_rows(read_json_in(parsed, CONF_REL + "/WEATHER_CONF.json"))
    buff_type_conf = load_rows(read_json_in(parsed, CONF_REL + "/BUFF_TYPE.json"))
    parsed_root = os.path.realpath(parsed)
    bufficon_root = os.path.realpath(os.path.join(parsed_root, *BUFFICON_REL.split("/")))
    combat_root = os.path.realpath(os.path.join(parsed_root, *COMBAT_REL.split("/")))

    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "parsed_root": parsed_root,
        "buff_conf_rows": len(buff_conf),
        "buff_rows_with_icon": 0,
        "buff_rows_without_icon": 0,
        "frames_referenced": 0,
        "frames_cropped": 0,
        "frames_missing_rect": [],
        "frames_out_of_bounds": [],
        "frames_fully_transparent": [],
        "combat_atlas_present": os.path.isfile(os.path.join(combat_root, "Textures", "Combat.png")),
        "weather_icons": 0,
        "type_icons": 0,
        "anomalies": [],
    }

    buff_to_frame: dict[str, str] = {}
    frame_refs: dict[str, int] = {}
    for buff_id, row in buff_conf.items():
        stem = frame_stem(row.get("icon"))
        if not stem:
            report["buff_rows_without_icon"] += 1
            continue
        report["buff_rows_with_icon"] += 1
        buff_to_frame[buff_id] = stem
        frame_refs[stem] = frame_refs.get(stem, 0) + 1
    report["frames_referenced"] = len(frame_refs)

    weather_targets = {}
    for wid, row in weather_conf.items():
        stem = frame_stem(row.get("show_icon")) or frame_stem(row.get("icon"))
        if stem:
            weather_targets[wid] = stem
    type_targets = {}
    for tid, row in buff_type_conf.items():
        stem = frame_stem(row.get("buff_type_icon"))
        if stem:
            type_targets[tid] = stem
        elif row.get("buff_type_icon"):
            report["anomalies"].append({"kind": "buff_type_icon_not_combat_frame",
                                        "id": tid, "value": row.get("buff_type_icon")})

    return {"report": report, "buff_conf": buff_conf, "buff_to_frame": buff_to_frame,
            "frame_refs": frame_refs, "weather_targets": weather_targets,
            "type_targets": type_targets, "bufficon_root": bufficon_root,
            "combat_root": combat_root}


def render_outputs(targets: dict) -> dict:
    """裁切 + 审核页 + manifest，全部在内存生成，最后一次性 ZIP 落暂存区。"""
    report = targets["report"]
    files: dict[str, bytes] = {}
    frames: dict[str, str] = {}
    frame_refs = targets["frame_refs"]
    bufficon_root = targets["bufficon_root"]

    frames_dir = os.path.join(bufficon_root, "Frames")
    atlas_path = os.path.join(bufficon_root, "Textures", "BuffIcon.png")
    if not os.path.isfile(atlas_path):
        raise SystemExit(f"缺少母图：{atlas_path}（先跑 tools/refresh_assets_from_pak.sh）")
    with open(atlas_path, "rb") as f:
        atlas_sha = hashlib.sha256(f.read()).hexdigest()[:16]
    atlas = Image.open(atlas_path).convert("RGBA")
    report["bufficon_atlas"] = {"width": atlas.width, "height": atlas.height,
                                "sha256_16": atlas_sha}

    for raw_stem in sorted(frame_refs):
        if not STEM_RE.match(raw_stem):
            report["anomalies"].append({"kind": "bad_frame_stem", "stem": raw_stem})
            continue
        rect = load_frame_rect(os.path.join(frames_dir, f"{raw_stem}_png.json"))
        if rect is None:
            report["frames_missing_rect"].append(raw_stem)
            continue
        crop = crop_frame(atlas, rect)
        if crop is None:
            report["frames_out_of_bounds"].append({"stem": raw_stem, "rect": list(rect)})
            continue
        stats = alpha_stats(crop)
        if stats["transparent_ratio"] >= 0.999:
            report["frames_fully_transparent"].append(raw_stem)
            continue
        name = f"frame_{raw_stem}.png"
        files[name] = png_bytes(crop)
        frames[raw_stem] = name
    report["frames_cropped"] = len(frames)

    combat_frames = os.path.join(targets["combat_root"], "Frames")
    combat_png = os.path.join(targets["combat_root"], "Textures", "Combat.png")
    combat_atlas = Image.open(combat_png).convert("RGBA") if os.path.isfile(combat_png) else None

    def crop_combat(kind: str, id_key: str, stem: str) -> None:
        if not re.fullmatch(r"\d{1,6}", id_key) or not STEM_RE.match(stem):
            report["anomalies"].append({"kind": f"{kind}_bad_key", "id": id_key, "stem": stem})
            return
        if combat_atlas is None:
            report["anomalies"].append({"kind": f"{kind}_atlas_missing", "id": id_key, "stem": stem})
            return
        rect = load_frame_rect(os.path.join(combat_frames, f"{stem}_png.json"))
        if rect is None:
            report["anomalies"].append({"kind": f"{kind}_frame_missing", "id": id_key, "stem": stem})
            return
        crop = crop_frame(combat_atlas, rect)
        if crop is None:
            report["anomalies"].append({"kind": f"{kind}_out_of_bounds", "id": id_key, "stem": stem})
            return
        files[f"{kind}_{id_key}.png"] = png_bytes(crop)

    for wid, stem in sorted(targets["weather_targets"].items(), key=lambda kv: int(kv[0])):
        crop_combat("weather", wid, stem)
    for tid, stem in sorted(targets["type_targets"].items(), key=lambda kv: int(kv[0])):
        crop_combat("type", tid, stem)
    report["weather_icons"] = sum(1 for n in files if n.startswith("weather_"))
    report["type_icons"] = sum(1 for n in files if n.startswith("type_"))
    # BUFF_TYPE 官方配置 1(增益)→img_deduction、2(减益)→img_gain（帧名与语义相反）：
    # 记录事实供人工过目核对，不在脚本里改绑（L1-019：不猜）。
    report["anomalies"].append({
        "kind": "buff_type_icon_semantics_check",
        "note": "BUFF_TYPE 1(增益) 指向 img_deduction、2(减益) 指向 img_gain，待人工看图确认",
    })

    # 通用帧识别（2026-10-26 用户质疑「同帧跨语义」后定案）：
    # 被大量不同名字引用的帧 = 游戏兜底/通用图标，**不代表具体语义**（如 800019 被 202 个
    # 不同名字、1345 行引用）。前端不应把它当成某条 buff 的专属图标，应回落类别/文字。
    names_by_frame: dict[str, set[str]] = collections.defaultdict(set)
    for bid, stem in targets["buff_to_frame"].items():
        name = ((targets["buff_conf"].get(bid) or {}).get("name") or "").strip()
        if name:
            names_by_frame[stem].add(name)
    generic_frames = sorted(
        stem for stem in frames
        if len(names_by_frame.get(stem, ())) >= 10 or frame_refs.get(stem, 0) >= 100
    )
    # 人工确认的占位帧并入同一「非语义」集合（附原因，供审核页与管理端展示）。
    placeholder_frames = {stem: reason for stem, reason in PLACEHOLDER_FRAMES.items()
                          if stem in frames}
    generic_frames = sorted(set(generic_frames) | set(placeholder_frames))
    report["generic_frames"] = generic_frames
    report["placeholder_frames"] = placeholder_frames

    manifest = {
        "schema": "effect_icons/v1",
        "generated_at": report["generated_at"],
        "source": {"buff_conf": "BUFF_CONF.json", "bufficon_atlas_sha256_16": atlas_sha,
                   "frame_rects": "BuffIcon/Frames/<stem>_png.json (BakedSourceUV/Dimension)"},
        "frames": frames,
        "buff_to_frame": targets["buff_to_frame"],
        "generic_frames": generic_frames,
        "placeholder_frames": placeholder_frames,
        "weather": {wid: f"weather_{wid}.png" for wid in targets["weather_targets"]
                    if f"weather_{wid}.png" in files},
        "buff_type": {tid: f"type_{tid}.png" for tid in targets["type_targets"]
                      if f"type_{tid}.png" in files},
        "frame_refs": frame_refs,
    }
    files["manifest.json"] = json.dumps(manifest, ensure_ascii=False, indent=1).encode("utf-8")
    files["review_by_name.html"] = render_review_html(targets, manifest).encode("utf-8")

    os.makedirs(STAGE_ROOT, exist_ok=True)
    _zip_extract(STAGE_ROOT, files)
    return {"manifest": manifest, "report": report, "staged": len(files)}


def render_review_html(targets: dict, manifest: dict) -> str:
    """审核页：按 buff 名分组（人不需要 id 也能判断图与名是否匹配）。"""
    rows = targets["buff_conf"]
    by_frame: dict[str, list[tuple[str, str]]] = collections.defaultdict(list)
    for bid, stem in targets["buff_to_frame"].items():
        name = ((rows.get(bid) or {}).get("name") or "").strip()
        if name:
            by_frame[stem].append((bid, name))

    def fam(name: str) -> str:
        if "印记" in name or name == "引电":
            return "mark"
        if any(k in name for k in ("中毒", "灼烧", "冻结", "寄生", "眩晕", "麻痹")):
            return "status"
        if any(k in name for k in ("物攻", "魔攻", "物防", "魔防", "速度", "属性", "等级")):
            return "stat"
        return "other"

    key_names = ["中毒印记", "灼烧", "冻结", "寄生", "眩晕", "麻痹", "免疫",
                 "物攻等级提升", "物攻等级降低", "魔攻等级提升", "速度提升",
                 "减速印记", "光合印记", "龙噬印记", "攻击印记", "睡眠", "恶魔的晚宴"]
    by_name: dict[str, list[tuple[str, str]]] = collections.defaultdict(list)
    for stem, lst in by_frame.items():
        for bid, name in lst:
            by_name[name].append((bid, stem))
    key_rows = []
    for name in key_names:
        hits = by_name.get(name) or []
        if not hits:
            key_rows.append(f'<tr><td>{name}</td><td colspan="2">（无该名 / 无图标）</td></tr>')
        for bid, stem in hits[:2]:
            key_rows.append(f'<tr><td>{name}</td><td>{bid}</td>'
                            f'<td><div class="img"><img src="{manifest["frames"][stem]}" alt=""></div></td></tr>')

    generic = set(manifest.get("generic_frames") or [])
    body, generic_body = [], []
    for stem in sorted(by_frame, key=lambda s: -len(by_frame[s])):
        names = by_frame[stem]
        fams = {fam(n) for _, n in names}
        flag = ('<span style="color:#ff8a65">⚠ 跨语义 ' + "/".join(sorted(fams)) + "</span>"
                if len(fams) > 1 else "")
        shown = "、".join(n for _, n in names[:10])
        more = f" …等 {len(names)} 个" if len(names) > 10 else ""
        reason = (manifest.get("placeholder_frames") or {}).get(stem, "")
        reason_html = f'<br><small style="color:#ffb74d">人工标注：{reason}</small>' if reason else ""
        row = (
            f'<tr><td><div class="img"><img loading="lazy" src="{manifest["frames"][stem]}" alt=""></div></td>'
            f'<td>{stem}<br><small>引用 {manifest["frame_refs"].get(stem, 0)}</small></td>'
            f'<td>{shown}{more}<br>{flag}{reason_html}</td></tr>'
        )
        (generic_body if stem in generic else body).append(row)

    return f"""<!DOCTYPE html><html><head><meta charset="utf-8"><title>效果图标映射审核（按名字）</title><style>
body{{font-family:system-ui;background:#1e1e1e;color:#ddd;margin:16px}}
table{{border-collapse:collapse;width:100%;font-size:13px}}
td,th{{border-bottom:1px solid #333;padding:6px;vertical-align:middle}}
th{{text-align:left;color:#9cf}}
.img{{width:64px;height:64px;display:flex;align-items:center;justify-content:center;
background-image:linear-gradient(45deg,#333 25%,transparent 25%),linear-gradient(-45deg,#333 25%,transparent 25%),
linear-gradient(45deg,transparent 75%,#333 75%),linear-gradient(-45deg,transparent 75%,#333 75%);
background-size:10px 10px;background-position:0 0,0 5px,5px -5px,-5px 0}}
.img img{{max-width:100%;max-height:100%;image-rendering:pixelated}}
h2{{margin-top:28px;border-bottom:1px solid #444;padding-bottom:4px}} small{{color:#888}}
</style></head><body>
<h1>效果图标映射审核（不需要记 id）</h1>
<p>像素由官方帧表裁出（已确认无问题）；<b>id → 帧</b>来自游戏配置 <code>BUFF_CONF.icon</code>，不是推断。
只需核对：<b>这张图配它下面的 buff 名是否合理</b>；不合理就把对应 png 删掉（=否决）。</p>
<p><b>关于「同名两个 id」</b>：配置里同名多行很普遍（539 个具名 buff 中 245 个有多行变体，
如 免疫 13 行、眩晕 15 行、狂欢派对 21 行）——每行是不同机制/来源（永久/临时、单体/场地、
PVP/PVE、标记 vs 实际加成），各自带自己的 icon。同名不代表错，按「行」看即可。</p>
<h2>A. 关键语义对照</h2>
<table><tr><th>buff 名</th><th>buff id</th><th>图标</th></tr>{''.join(key_rows)}</table>
<h2>B. 具名帧 → 引用它的 buff 名（{len(body)} 帧）</h2>
<table><tr><th>图标</th><th>帧</th><th>引用名（最多 10 个）</th></tr>{''.join(body)}</table>
<h2>C. 通用帧（{len(generic_body)} 帧，<b>不作为具体 buff 图标</b>）</h2>
<p>被大量不同名字共用（游戏兜底图标），例如 <code>800019</code> 被 202 个名字/1345 行引用。
它们已从 <code>BUFF_EFFECT_ICON</code> 排除；前端应回落类别徽章/文字，而不是把通用图当专属图。</p>
<table><tr><th>图标</th><th>帧</th><th>引用名（最多 10 个）</th></tr>{''.join(generic_body)}</table>
</body></html>"""


def render_ts(manifest: dict) -> str:
    lines = [
        "// 自动生成（tools/cut_buff_icons.py）——**勿手改**。",
        "// 源：BUFF_CONF.icon → BuffIcon/Frames PaperSprite 帧表 → 图集裁切（ADR-199 §2.8）。",
        f"// 生成时间：{manifest['generated_at']}",
        "",
        "/** buff id → 效果图标文件名（`assets/icons/effects/<file>`；无官方图标 = 不在表内）。",
        " *  通用帧（`GENERIC_EFFECT_FRAMES`）已被排除：它们被大量不同名字共用（游戏兜底图标），",
        " *  显示成某条 buff 的专属图标会误导（用户 2026-10-26 质疑 免疫/恶魔的晚宴 后定案）。 */",
        "export const BUFF_EFFECT_ICON: ReadonlyMap<number, string> = new Map([",
    ]
    generic = set(manifest.get("generic_frames") or [])
    for buff_id in sorted(manifest["buff_to_frame"], key=lambda x: int(x)):
        stem = manifest["buff_to_frame"][buff_id]
        rel = manifest["frames"].get(stem)
        if rel and stem not in generic:
            lines.append(f"  [{buff_id}, {json.dumps(rel)}],")
    lines.append("]);")
    lines.append("")
    lines.append("/** 通用帧（不作为具体 buff 图标；前端应回落类别/文字）。 */")
    lines.append("export const GENERIC_EFFECT_FRAMES: ReadonlySet<string> = new Set([")
    for stem in sorted(generic):
        lines.append(f"  {json.dumps(stem)},")
    lines.append("]);")
    lines.append("")
    lines.append("/** 天气 id（WeatherType）→ 图标文件名。 */")
    lines.append("export const WEATHER_ICON: ReadonlyMap<number, string> = new Map([")
    for wid in sorted(manifest["weather"], key=lambda x: int(x)):
        lines.append(f"  [{wid}, {json.dumps(manifest['weather'][wid])}],")
    lines.append("]);")
    lines.append("")
    lines.append("/** buff_type（1..5）→ 类型徽章文件名。 */")
    lines.append("export const BUFF_TYPE_ICON: ReadonlyMap<number, string> = new Map([")
    for tid in sorted(manifest["buff_type"], key=lambda x: int(x)):
        lines.append(f"  [{tid}, {json.dumps(manifest['buff_type'][tid])}],")
    lines.append("]);")
    lines.append("")
    return "\n".join(lines)


def promote() -> dict:
    raw = read_stage("manifest.json")
    if raw is None:
        raise SystemExit("暂存区无 manifest.json：先 --stage")
    manifest = json.loads(raw)
    os.makedirs(OUT_DIR, exist_ok=True)
    # 整树复制（暂存区里被删的文件自然不会被复制 = 否决生效）。
    shutil.copytree(STAGE_ROOT, OUT_DIR, dirs_exist_ok=True)

    vetoed = [rel for rel in manifest["frames"].values() if not staged_exists(rel)]
    manifest["frames"] = {s: r for s, r in manifest["frames"].items() if r not in vetoed}
    manifest["buff_to_frame"] = {b: s for b, s in manifest["buff_to_frame"].items()
                                 if s in manifest["frames"]}
    manifest["weather"] = {w: r for w, r in manifest["weather"].items() if staged_exists(r)}
    manifest["buff_type"] = {t: r for t, r in manifest["buff_type"].items() if staged_exists(r)}

    _zip_extract(OUT_DIR, {
        "manifest.json": json.dumps(manifest, ensure_ascii=False, indent=1).encode("utf-8"),
    })
    _zip_extract(WEB_TS_DIR, {WEB_TS_NAME: render_ts(manifest).encode("utf-8")})
    return {"vetoed": vetoed,
            "buff_entries": len(manifest["buff_to_frame"]), "frames": len(manifest["frames"]),
            "weather": len(manifest["weather"]), "buff_type": len(manifest["buff_type"]),
            "out_dir": OUT_DIR, "ts_out": WEB_TS_OUT}


def write_report(report: dict) -> str:
    os.makedirs(REPORT_DIR, exist_ok=True)
    _zip_extract(REPORT_DIR, {
        REPORT_NAME: json.dumps(report, ensure_ascii=False, indent=1).encode("utf-8"),
    })
    return os.path.join(REPORT_DIR, REPORT_NAME)


def main() -> int:
    _assert_roots_match_repo()
    ap = argparse.ArgumentParser(description="官方图集帧表 → 战斗效果图标（确定性裁切）")
    ap.add_argument("--parsed", default=DEFAULT_PARSED, help="NrcUnpack 数据提取根目录")
    ap.add_argument("--dry-run", action="store_true", help="只统计，不落盘")
    ap.add_argument("--stage", action="store_true", help="落暂存区 + review_by_name.html（推荐）")
    ap.add_argument("--promote", action="store_true", help="审核后晋级进资产库")
    ap.add_argument("--execute", action="store_true", help="跳过人工审核，直接晋级（慎用）")
    args = ap.parse_args()
    if sum(1 for m in (args.dry_run, args.stage, args.promote, args.execute) if m) != 1:
        ap.error("四选一：--dry-run / --stage / --promote / --execute")

    if args.promote:
        print(json.dumps(promote(), ensure_ascii=False, indent=1))
        return 0

    targets = collect_targets(os.path.realpath(args.parsed))
    report = targets["report"]
    if args.dry_run:
        report["mode"] = "dry-run"
        print(write_report(report))
        print(json.dumps({"buff_rows_with_icon": report["buff_rows_with_icon"],
                          "frames_referenced": report["frames_referenced"],
                          "combat_atlas_present": report["combat_atlas_present"],
                          "weather_targets": len(targets["weather_targets"]),
                          "type_targets": len(targets["type_targets"])},
                         ensure_ascii=False, indent=1))
        return 0

    if os.path.isdir(STAGE_ROOT):
        shutil.rmtree(STAGE_ROOT)
    result = render_outputs(targets)
    report = result["report"]
    report.update({"mode": "stage", "stage_dir": STAGE_ROOT,
                   "review_html": os.path.join(STAGE_ROOT, "review_by_name.html")})
    report_path = write_report(report)
    print(json.dumps({"mode": "stage", "frames_cropped": report["frames_cropped"],
                      "weather_icons": report["weather_icons"],
                      "type_icons": report["type_icons"],
                      "missing_rect": report["frames_missing_rect"],
                      "combat_atlas_present": report["combat_atlas_present"],
                      "staged_files": result["staged"],
                      "review": os.path.join(STAGE_ROOT, "review_by_name.html"),
                      "report": report_path}, ensure_ascii=False, indent=1))
    if args.execute:
        print(json.dumps(promote(), ensure_ascii=False, indent=1))
    else:
        print("下一步：看 review_by_name.html（按名字核对；删 png = 否决），确认后 --promote")
    return 0


if __name__ == "__main__":
    sys.exit(main())
