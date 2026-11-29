#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
USS 比较器（Android ↔ Flutter UI 快照差异分析）。

依据：temp_references/docs/Android_Flutter_UI对比格式规范.md（§5.4 / §7）
输入：两端各自采集的 USS JSON（Flutter / Android 采集器产出）
输出：差异报告 JSON（机器可读）+ Markdown（人读，Git diff 友好）

当前实现效果（v1）：
- 流程：读两端 USS → 结构校验（轻量 + 可选 jsonschema）→ 节点匹配
  （§4.1：显式 key → 路径 → 结构相似度贪心，阈值默认 0.7）→ 属性 diff
  （§4.2/§4.3，token/raw/hybrid 三模式）→ 严重度分级（§4.4）→ 报告（§4.5）
- 缺失值规则（§4.3）：一端属性为 null 视为「未采集」，不构成差异，仅计入
  missingOn 统计（如 Android v1 的 visual 全为 null，不会误报为色差）
- 纯 Python 标准库（json），无第三方依赖；jsonschema 可用时自动启用完整校验

用法：
  python tools/ui_compare/ui_compare.py \
    --baseline snapshots/flutter/pet_detail.uss.json \
    --target   snapshots/android/pet_detail.uss.json \
    --mode hybrid --tolerance 1 \
    --out reports/pet_detail.diff.json \
    --report-md reports/pet_detail.diff.md
"""

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

SCHEMA_VERSION = "1.0.0"

# 与 packages/design-tokens/ui-spec.schema.json 的 role 枚举保持一致（§3.4.1）。
ROLE_ENUM = {
    "page", "app_bar", "nav_bar", "tab_bar", "tab_item", "search_field",
    "text_field", "text", "button", "icon_button", "chip", "container",
    "card", "list", "list_item", "grid", "grid_item", "image", "avatar",
    "icon", "badge", "divider", "switch", "checkbox", "radio", "slider",
    "progress", "skeleton", "empty_state", "dialog", "bottom_sheet",
    "dropdown", "tooltip", "stepper", "radar_chart", "stat_bar", "selector",
}

# 页面级/组件级默认几何容差（dp），--tolerance 可覆盖（§4.3）。
DEFAULT_TOLERANCE = {"page": 1.0, "component": 0.5}
MATCH_THRESHOLD = 0.7

# 字体族等价组（§3.7）：同组视为一致，避免跨平台字体名差异误报。
FONT_GROUPS = [
    {"system-ui", "sans-serif", "roboto", "harmonyos sans", "harmonyos sans sc"},
]


def log(msg: str) -> None:
    print(f"[ui_compare] {msg}", file=sys.stderr)


# ─────────────────────────────────────────────────────────────────────────
# 工具函数
# ─────────────────────────────────────────────────────────────────────────

def load_json(path: str):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def nget(node, *keys, default=None):
    """沿键链取值；任一环节缺失/非 dict 返回 default。"""
    cur = node
    for k in keys:
        if not isinstance(cur, dict):
            return default
        cur = cur.get(k)
        if cur is None:
            return default
    return cur


def num(v):
    if v is None:
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def norm_color(v):
    """颜色归一化为 8 位 #AARRGGBB 大写；无法解析返回 None。"""
    if v is None:
        return None
    s = str(v).strip().upper()
    if not s.startswith("#"):
        return None
    s = s[1:]
    if len(s) == 6:
        s = "FF" + s
    if len(s) != 8:
        return None
    return "#" + s


def norm_font(v):
    """字体族归一化（小写去引号），供等价组比较。"""
    if v is None:
        return None
    return str(v).strip().lower().replace("'", "").replace('"', "")


def font_group(font):
    for group in FONT_GROUPS:
        if font in group:
            return "system_default"
    return None


# ─────────────────────────────────────────────────────────────────────────
# 校验（§ 结构校验：轻量内置 + 可选 jsonschema）
# ─────────────────────────────────────────────────────────────────────────

def validate_uss(uss, path):
    """轻量结构校验，返回问题列表（不阻断，仅告警）。"""
    issues = []
    meta = uss.get("meta") or {}
    for field in ("platform", "screen", "granularity", "viewport", "captureSource"):
        if field not in meta:
            issues.append(f"{path}: meta 缺少字段 {field}")
    if "root" not in uss:
        issues.append(f"{path}: 缺少 root 节点")
        return issues
    if meta.get("granularity") not in ("page", "component"):
        issues.append(f"{path}: meta.granularity 应为 page/component")
    viewport = meta.get("viewport") or {}
    for field in ("width", "height", "density"):
        if field not in viewport:
            issues.append(f"{path}: viewport 缺少字段 {field}")

    def walk(node, p):
        role = node.get("role")
        if role is not None and role not in ROLE_ENUM:
            issues.append(f"{path}: 未知 role '{role}' @ {p}（需同步 Schema 与规范 §3.4.1）")
        loc = node.get("locator")
        if not isinstance(loc, dict) or not loc.get("path"):
            issues.append(f"{path}: 节点缺 locator.path @ {p}")
        geo = node.get("geometry")
        if not isinstance(geo, dict) or "rect" not in geo:
            issues.append(f"{path}: 节点缺 geometry.rect @ {p}")
        for i, c in enumerate(node.get("children") or []):
            walk(c, f"{p}/{i}")

    walk(uss["root"], "root")
    return issues


def validate_with_schema(uss, schema_path):
    """jsonschema 可用时做完整校验；不可用时返回 None（调用方回退轻量校验）。"""
    try:
        import jsonschema  # 可选依赖
    except ImportError:
        return None
    schema = load_json(schema_path)
    validator = jsonschema.Draft7Validator(schema)
    errors = [f"{schema_path}: {e.message}" for e in validator.iter_errors(uss)]
    return errors


# ─────────────────────────────────────────────────────────────────────────
# 节点收集与匹配（§4.1）
# ─────────────────────────────────────────────────────────────────────────

def collect(root):
    """BFS 收集全部节点，返回 [(node, path)]。"""
    out = []
    queue = [root]
    while queue:
        n = queue.pop(0)
        out.append(n)
        queue.extend(n.get("children") or [])
    return out


def key_of(node):
    return nget(node, "locator", "key")


def path_of(node):
    return nget(node, "locator", "path")


def rel_rect(node):
    r = nget(node, "geometry", "relative")
    if not isinstance(r, dict):
        return None
    x, y = num(r.get("x")), num(r.get("y"))
    w, h = num(r.get("w")), num(r.get("h"))
    if None in (x, y, w, h):
        return None
    return (x, y, w, h)


def overlap(a, b):
    """相对矩形 IoU，用于几何相似度。"""
    if a is None or b is None:
        return 0.0
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    ix = max(0.0, min(ax + aw, bx + bw) - max(ax, bx))
    iy = max(0.0, min(ay + ah, by + bh) - max(ay, by))
    inter = ix * iy
    union = aw * ah + bw * bh - inter
    if union <= 0:
        return 0.0
    return inter / union


def text_of(node):
    c = nget(node, "text", "content")
    if c is None:
        return None
    s = str(c)
    return None if not s.strip() else s


def text_sim(a, b):
    if a is None or b is None:
        return 0.0
    if a == b:
        return 1.0
    if a in b or b in a:
        return 0.8
    return 0.0


def compat_role(ra, rb):
    if ra == rb:
        return True
    # 容器类角色可跨匹配（语义树合并导致两端粒度不同）。
    if {ra, rb} <= {"container", "card", "list", "grid", "list_item", "grid_item"}:
        return True
    # 可交互容器等价（2026-08-20）：Android 端 clickable 卡片在未合并语义树中
    # 产出 button，Flutter 端对应 card——视为等价容器，避免角色不对称噪音。
    if {ra, rb} == {"button", "card"}:
        return True
    # 图标/图片等价（2026-08-20）：两端对同一视觉元素产出角色不同
    # （Android 语义 ContentDescription → icon，Flutter Image → image）。
    if {ra, rb} == {"icon", "image"}:
        return True
    return False


def match_score(a, b):
    """结构相似度：role(0.4) + 几何重叠(0.35) + 文本相似(0.25)。"""
    s = 0.0
    ra, rb = nget(a, "role"), nget(b, "role")
    if ra == rb:
        s += 0.4
    elif compat_role(ra, rb):
        s += 0.2
    s += 0.35 * overlap(rel_rect(a), rel_rect(b))
    ta, tb = text_of(a), text_of(b)
    if ta is not None and tb is not None:
        s += 0.25 * text_sim(ta, tb)
    elif ta is None and tb is None:
        s += 0.125  # 双方均无文本：中性分，避免仅凭 role 配对
    return s


def match_nodes(baseline, target, threshold):
    """
    三级匹配（§4.1）：显式 key → 路径 → 结构相似度贪心。

    @return (matches, flutter_only, android_only)
            matches: [(baseline_node, target_node)]
    """
    used_a, used_b = set(), set()
    matches = []

    # 1) 显式 key 匹配
    by_key_b = {}
    for j, nb in enumerate(target):
        k = key_of(nb)
        if k is not None:
            by_key_b.setdefault(str(k), []).append(j)
    for i, na in enumerate(baseline):
        k = key_of(na)
        if k is None:
            continue
        cand = by_key_b.get(str(k))
        if cand:
            j = cand.pop(0)
            if not cand:
                del by_key_b[str(k)]
            used_a.add(i)
            used_b.add(j)
            matches.append((na, target[j]))

    # 2) 路径匹配（无 key 且两端路径逐段一致）
    by_path_b = {}
    for j, nb in enumerate(target):
        if j in used_b:
            continue
        p = path_of(nb)
        if p:
            by_path_b.setdefault(p, []).append(j)
    for i, na in enumerate(baseline):
        if i in used_a:
            continue
        p = path_of(na)
        cand = by_path_b.get(p) if p else None
        if cand:
            j = cand.pop(0)
            if not cand:
                del by_path_b[p]
            used_a.add(i)
            used_b.add(j)
            matches.append((na, target[j]))

    # 3) 结构相似度贪心（BFS 顺序遍历 baseline，逐个选最优未匹配 target）
    pool_b = [j for j in range(len(target)) if j not in used_b]
    for i, na in enumerate(baseline):
        if i in used_a:
            continue
        best_j, best_s = -1, threshold
        for j in pool_b:
            s = match_score(na, target[j])
            if s > best_s:
                best_s, best_j = s, j
        if best_j >= 0:
            used_a.add(i)
            pool_b.remove(best_j)
            matches.append((na, target[best_j]))

    flutter_only = [baseline[i] for i in range(len(baseline)) if i not in used_a]
    android_only = [target[j] for j in pool_b]
    return matches, flutter_only, android_only


# ─────────────────────────────────────────────────────────────────────────
# 属性 diff（§4.2 / §4.3）
# ─────────────────────────────────────────────────────────────────────────

# 属性比较表：attribute / kind / 默认严重度 / 提取器 / 值类型
# 值类型：dp(数值+容差) rel(相对比例+按视口换算容差) num(数值精确)
#         str/bool/bool3(精确) color(归一化+令牌感知) font(等价组) token(令牌字符串)
ATTR_SPECS = [
    ("role", "structure", "P2", lambda n: nget(n, "role"), "str"),
    ("geometry.rect.x", "geometry", "P1", lambda n: num(nget(n, "geometry", "rect", "x")), "dp"),
    ("geometry.rect.y", "geometry", "P1", lambda n: num(nget(n, "geometry", "rect", "y")), "dp"),
    ("geometry.rect.w", "geometry", "P1", lambda n: num(nget(n, "geometry", "rect", "w")), "dp"),
    ("geometry.rect.h", "geometry", "P1", lambda n: num(nget(n, "geometry", "rect", "h")), "dp"),
    ("geometry.relative.x", "geometry", "P1", lambda n: num(nget(n, "geometry", "relative", "x")), "rel"),
    ("geometry.relative.y", "geometry", "P1", lambda n: num(nget(n, "geometry", "relative", "y")), "rel"),
    ("geometry.relative.w", "geometry", "P1", lambda n: num(nget(n, "geometry", "relative", "w")), "rel"),
    ("geometry.relative.h", "geometry", "P1", lambda n: num(nget(n, "geometry", "relative", "h")), "rel"),
    ("layout.direction", "layout", "P0", lambda n: nget(n, "layout", "direction"), "str"),
    ("layout.align", "layout", "P2", lambda n: nget(n, "layout", "align"), "str"),
    ("layout.gap", "layout", "P2", lambda n: num(nget(n, "layout", "gap")), "dp"),
    ("layout.childrenCount", "layout", "P2", lambda n: num(nget(n, "layout", "childrenCount")), "num"),
    ("visual.background.color", "visual", "P1", lambda n: norm_color(nget(n, "visual", "background", "color")), "color"),
    ("visual.border.width", "visual", "P2", lambda n: num(nget(n, "visual", "border", "width")), "dp"),
    ("visual.border.radius", "visual", "P2", lambda n: num(nget(n, "visual", "border", "radius")), "dp"),
    ("visual.border.color", "visual", "P1", lambda n: norm_color(nget(n, "visual", "border", "color")), "color"),
    ("visual.shadow.blur", "visual", "P2", lambda n: num(nget(n, "visual", "shadow", "blur")), "dp"),
    ("visual.shadow.offsetY", "visual", "P2", lambda n: num(nget(n, "visual", "shadow", "offsetY")), "dp"),
    ("text.content", "typography", "P2", text_of, "str"),
    ("text.style.size", "typography", "P1", lambda n: num(nget(n, "text", "style", "size")), "num"),
    ("text.style.weight", "typography", "P1", lambda n: num(nget(n, "text", "style", "weight")), "num"),
    ("text.style.color", "typography", "P1", lambda n: norm_color(nget(n, "text", "style", "color")), "color"),
    ("text.style.textStyleToken", "typography", "P1", lambda n: nget(n, "text", "style", "textStyleToken"), "token"),
    ("text.style.fontFamily", "typography", "P2", lambda n: norm_font(nget(n, "text", "style", "fontFamily")), "font"),
    ("text.style.lineHeight", "typography", "P2", lambda n: num(nget(n, "text", "style", "lineHeight")), "num"),
    ("text.style.align", "typography", "P2", lambda n: nget(n, "text", "style", "align"), "str"),
    ("text.style.letterSpacing", "typography", "P2", lambda n: num(nget(n, "text", "style", "letterSpacing")), "num"),
    ("state.enabled", "state", "P1", lambda n: nget(n, "state", "enabled"), "bool"),
    ("state.selected", "state", "P1", lambda n: nget(n, "state", "selected"), "bool"),
    ("state.focused", "state", "P1", lambda n: nget(n, "state", "focused"), "bool"),
    ("state.checked", "state", "P1", lambda n: nget(n, "state", "checked"), "bool3"),
    ("state.expanded", "state", "P1", lambda n: nget(n, "state", "expanded"), "bool"),
    ("content.source", "content", "P2", lambda n: nget(n, "content", "source"), "str"),
    ("content.size", "content", "P2", lambda n: num(nget(n, "content", "size")), "dp"),
]


def _token_of(node, attribute):
    """取颜色/排版的令牌引用（与 ATTR_SPECS 的 attribute 对应）。"""
    if attribute == "visual.background.color":
        return nget(node, "visual", "background", "token")
    if attribute == "visual.border.color":
        return nget(node, "visual", "border", "token")
    if attribute == "text.style.color":
        return nget(node, "text", "style", "token")
    return None


def _values_equal(mode, vtype, va, vb, tolerance, viewport_dp, attribute, na, nb):
    """
    按比较模式判定两值是否相等（§4.3）。
    @return (equal, note, eff_tolerance) note 用于差异记录说明；
            eff_tolerance 为该属性的有效容差（rel 会换算为视口比例）。
    """
    if vtype == "dp":
        return abs(va - vb) <= tolerance, None, tolerance
    if vtype == "rel":
        # 相对比例容差 = dp 容差 ÷ 对应视口尺寸
        denom = viewport_dp["height"] if attribute.endswith((".y", ".h")) else viewport_dp["width"]
        tol = tolerance / denom if denom else tolerance
        return abs(va - vb) <= tol, None, round(tol, 6)
    if vtype == "num":
        return va == vb, None, 0
    if vtype == "str":
        return va == vb, None, 0
    if vtype in ("bool", "bool3"):
        return va == vb, None, 0
    if vtype == "font":
        ga, gb = font_group(va), font_group(vb)
        if ga is not None and ga == gb:
            return True, "font-equivalent-group", 0
        return va == vb, None, 0
    if vtype == "color":
        ta, tb = _token_of(na, attribute), _token_of(nb, attribute)
        if mode == "token":
            if ta is None or tb is None:
                return None, "missing-token", 0  # 交由调用方按缺失处理
            return ta == tb, f"token {ta} vs {tb}", 0
        if mode == "hybrid" and ta is not None and tb is not None:
            return ta == tb, f"token {ta} vs {tb}", 0
        return va == vb, None, 0
    if vtype == "token":
        return va == vb, None, 0
    return va == vb, None, 0


def diff_pair(na, nb, mode, tolerance, viewport_dp):
    """
    对单个匹配节点对做逐属性 diff（§4.2/§4.3）。
    @return (diffs, missing) 两者均为 list。
    """
    diffs, missing = [], []
    for attr, kind, sev, extract, vtype in ATTR_SPECS:
        va, vb = extract(na), extract(nb)

        # 缺失值规则（§4.3）：一端 null = 未采集，不构成差异。
        if va is None or vb is None:
            if va is None and vb is None:
                continue
            missing.append({
                "attribute": attr,
                "missingOn": "flutter" if va is None else "android",
                "flutter": va if va is not None else None,
                "android": vb if vb is not None else None,
            })
            continue

        equal, note, eff_tolerance = _values_equal(
            mode, vtype, va, vb, tolerance, viewport_dp, attr, na, nb)
        if equal is None:
            # token 模式下任一方缺令牌：按缺失处理，不构成差异。
            missing.append({"attribute": attr, "missingOn": "both-token", "flutter": va, "android": vb})
            continue
        if equal:
            continue

        # 粒度噪音降级：layout.direction 一端为 "none"（语义树无法采集布局
        # 方向，Android 端恒为 none）→ P2，避免海量 P0 误报。
        eff_sev = sev
        if attr == "layout.direction" and (
            va == "none" or vb == "none"
        ):
            eff_sev = "P2"
            note = (note or "") + "｜方向未采集(语义树)降级"

        diffs.append({
            "severity": eff_sev,
            "kind": kind,
            "attribute": attr,
            "flutter": {"value": va, "token": _token_of(na, attr)},
            "android": {"value": vb, "token": _token_of(nb, attr)},
            "delta": _delta(va, vb, vtype),
            "tolerance": eff_tolerance,
            "note": note,
        })
    return diffs, missing


def _delta(va, vb, vtype):
    if vtype in ("dp", "rel", "num"):
        if isinstance(va, (int, float)) and isinstance(vb, (int, float)):
            return round(abs(va - vb), 4)
    return None


# 粒度噪音降级（2026-08-20）：Android 合并语义树 vs Flutter RenderObject 树
# 粒度不对称——语义树把容器/卡片/导航等聚合成粗节点，导致大量「仅一端存在」
# 的结构角色失配与 layout.direction=none 误报。这些是格式差异而非真实 UI 差异，
# 按用户决策降级为 P2（信息保留，不刷屏）。
# 注意：真实缺失的「语义叶子节点」（text/button/icon/switch 等）仍按 P0/P1 上报。
STRUCTURAL_ROLES = {
    "page", "container", "card", "list", "grid", "list_item", "grid_item",
    "app_bar", "nav_bar", "tab_bar", "tab_item", "divider", "badge",
}


def structure_diff(node, side, granularity):
    """未匹配节点差异（§4.4：页面级缺失 P0，组件级缺失 P1）。

    降级规则：role 为结构角色（粒度噪音）→ P2。
    """
    sev = "P0" if granularity == "page" else "P1"
    role = nget(node, "role")
    if role in STRUCTURAL_ROLES:
        sev = "P2"
    return {
        "severity": sev,
        "kind": "structure",
        "attribute": "node",
        "flutter": {"value": path_of(node), "token": None} if side == "flutter" else None,
        "android": {"value": path_of(node), "token": None} if side == "android" else None,
        "delta": None,
        "tolerance": 0,
        "note": f"仅 {side} 存在（key={key_of(node)}，role={nget(node, 'role')}）"
                + ("｜结构角色失配降级" if role in STRUCTURAL_ROLES else ""),
    }


# ─────────────────────────────────────────────────────────────────────────
# 报告生成（§4.5）
# ─────────────────────────────────────────────────────────────────────────

def build_report(uss_a, uss_b, matches, only_a, only_b, mode, tolerance, granularity):
    nodes_a, nodes_b = collect(uss_a["root"]), collect(uss_b["root"])
    viewport_a = uss_a.get("meta", {}).get("viewport", {})
    width_dp = num(viewport_a.get("width")) / num(viewport_a.get("density")) \
        if num(viewport_a.get("width")) and num(viewport_a.get("density")) else 1.0
    height_dp = num(viewport_a.get("height")) / num(viewport_a.get("density")) \
        if num(viewport_a.get("height")) and num(viewport_a.get("density")) else 1.0
    viewport_dp = {"width": width_dp, "height": height_dp}

    diffs, missing = [], []
    for na, nb in matches:
        d, m = diff_pair(na, nb, mode, tolerance, viewport_dp)
        diffs.extend(d)
        missing.extend(m)
    for n in only_a:
        diffs.append(structure_diff(n, "flutter", granularity))
    for n in only_b:
        diffs.append(structure_diff(n, "android", granularity))

    p0 = sum(1 for d in diffs if d["severity"] == "P0")
    p1 = sum(1 for d in diffs if d["severity"] == "P1")
    p2 = sum(1 for d in diffs if d["severity"] == "P2")
    missing_on = {
        "flutter": sum(1 for m in missing if m["missingOn"] == "flutter"),
        "android": sum(1 for m in missing if m["missingOn"] == "android"),
    }

    report = {
        "schemaVersion": SCHEMA_VERSION,
        "comparedAt": datetime.now(timezone.utc).isoformat(),
        "baseline": {"platform": uss_a.get("meta", {}).get("platform"), "screen": uss_a.get("meta", {}).get("screen")},
        "target": {"platform": uss_b.get("meta", {}).get("platform"), "screen": uss_b.get("meta", {}).get("screen")},
        "mode": mode,
        "toleranceDp": tolerance,
        "granularity": granularity,
        "summary": {
            "totalNodes": {"flutter": len(nodes_a), "android": len(nodes_b)},
            "matched": len(matches),
            "flutterOnly": len(only_a),
            "androidOnly": len(only_b),
            "p0": p0,
            "p1": p1,
            "p2": p2,
            "missingOn": missing_on,
        },
        "missing": missing[:200],  # 未采集明细（上限防爆）
        "differences": diffs,
    }
    return report


def node_label(node):
    key = key_of(node)
    return f"{nget(node, 'role')}@{path_of(node)}" + (f"（key={key}）" if key else "")


def write_markdown(report, out_path):
    lines = []
    a, b = report["baseline"], report["target"]
    s = report["summary"]
    lines.append(f"# UI 对比报告：{a.get('screen')}（{a.get('platform')} ↔ {b.get('platform')}）\n")
    lines.append(f"- 模式：`{report['mode']}` ｜ 容差：{report['toleranceDp']}dp ｜ 粒度：{report['granularity']}")
    lines.append(f"- 对比时间：{report['comparedAt']}\n")
    lines.append("## 摘要\n")
    lines.append(f"| 指标 | 值 |")
    lines.append(f"|---|---|")
    lines.append(f"| 节点总数 | Flutter **{s['totalNodes']['flutter']}** / Android **{s['totalNodes']['android']}** |")
    lines.append(f"| 匹配 | **{s['matched']}** |")
    lines.append(f"| 仅 Flutter 有 | **{s['flutterOnly']}** |")
    lines.append(f"| 仅 Android 有 | **{s['androidOnly']}** |")
    lines.append(f"| P0 阻断 | **{s['p0']}** |")
    lines.append(f"| P1 重要 | **{s['p1']}** |")
    lines.append(f"| P2 建议 | **{s['p2']}** |")
    lines.append(f"| 未采集(missingOn) | Flutter {s['missingOn']['flutter']} / Android {s['missingOn']['android']} |")
    lines.append("")

    for sev, title in (("P0", "P0 阻断（必须修复）"), ("P1", "P1 重要（优先修复）"), ("P2", "P2 建议（按需修复）")):
        group = [d for d in report["differences"] if d["severity"] == sev]
        lines.append(f"## {title}（{len(group)}）\n")
        if not group:
            lines.append("无。\n")
            continue
        for d in group:
            fv = d["flutter"]
            av = d["android"]
            fv_s = f"{fv['value']}" if fv and fv.get("value") is not None else ("未采集" if not fv else "—")
            av_s = f"{av['value']}" if av and av.get("value") is not None else ("未采集" if not av else "—")
            delta = f"（delta {d['delta']}，容差 {d['tolerance']}）" if d.get("delta") is not None else ""
            note = f" ｜ {d['note']}" if d.get("note") else ""
            lines.append(f"- **[{d['kind']}]** `{d['attribute']}` ｜ Flutter **{fv_s}** → Android **{av_s}**{delta}{note}")
        lines.append("")

    lines.append("## 未采集属性（missingOn，不构成差异）\n")
    if not report["missing"]:
        lines.append("无。")
    else:
        for m in report["missing"][:50]:
            lines.append(f"- `{m['attribute']}`：{m['missingOn']}")
    lines.append("")
    lines.append("> 生成自 `tools/ui_compare/ui_compare.py`（规范 §5.4）。")

    with open(out_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))


# ─────────────────────────────────────────────────────────────────────────
# 入口
# ─────────────────────────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(
        description="USS 比较器：Android ↔ Flutter UI 快照差异分析（规范 §5.4）")
    parser.add_argument("--baseline", required=True, help="Flutter 端 USS JSON 路径")
    parser.add_argument("--target", required=True, help="Android 端 USS JSON 路径")
    parser.add_argument("--mode", default="hybrid", choices=["token", "raw", "hybrid"],
                        help="比较模式（§4.3），默认 hybrid")
    parser.add_argument("--tolerance", type=float, default=None,
                        help="几何容差（dp），默认按粒度：页面 1.0 / 组件 0.5")
    parser.add_argument("--granularity", choices=["page", "component"], default=None,
                        help="粒度覆盖（默认取 baseline.meta.granularity）")
    parser.add_argument("--threshold", type=float, default=MATCH_THRESHOLD,
                        help="相似度匹配阈值，默认 0.7")
    parser.add_argument("--schema", default=None, help="ui-spec.schema.json 路径（可选，jsonschema 校验）")
    parser.add_argument("--tokens", default=None, help="tokens.json 路径（当前版本未使用，预留）")
    parser.add_argument("--out", default=None, help="差异报告 JSON 输出路径")
    parser.add_argument("--report-md", default=None, help="差异报告 Markdown 输出路径")
    args = parser.parse_args()

    if not Path(args.baseline).exists():
        sys.exit(f"错误：baseline 不存在 {args.baseline}")
    if not Path(args.target).exists():
        sys.exit(f"错误：target 不存在 {args.target}")

    uss_a = load_json(args.baseline)
    uss_b = load_json(args.target)

    # 校验（jsonschema 可用则完整校验，否则轻量内置校验）
    issues = validate_with_schema(uss_a, args.schema) if args.schema else None
    if issues is None:
        issues = validate_uss(uss_a, args.baseline) + validate_uss(uss_b, args.target)
    for i in issues:
        log(f"⚠ {i}")

    granularity = args.granularity or uss_a.get("meta", {}).get("granularity", "page")
    tolerance = args.tolerance if args.tolerance is not None else DEFAULT_TOLERANCE.get(granularity, 1.0)

    nodes_a, nodes_b = collect(uss_a["root"]), collect(uss_b["root"])
    matches, only_a, only_b = match_nodes(nodes_a, nodes_b, args.threshold)

    report = build_report(uss_a, uss_b, matches, only_a, only_b, args.mode, tolerance, granularity)
    s = report["summary"]
    log(f"匹配 {s['matched']} 对；仅 Flutter {s['flutterOnly']}；仅 Android {s['androidOnly']}；"
        f"P0 {s['p0']} / P1 {s['p1']} / P2 {s['p2']}")

    json_text = json.dumps(report, ensure_ascii=False, indent=2)
    if args.out:
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(json_text)
        log(f"JSON 报告已写入 {args.out}")
    else:
        print(json_text)

    if args.report_md:
        Path(args.report_md).parent.mkdir(parents=True, exist_ok=True)
        write_markdown(report, args.report_md)
        log(f"Markdown 报告已写入 {args.report_md}")


if __name__ == "__main__":
    main()
