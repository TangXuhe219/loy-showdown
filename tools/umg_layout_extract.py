"""UMG 布局抽取器（ADR-223 D6 落地 · 2026-10-31）。

输入：`D:/pak_unpack_test/umg_export/json/<Widget>.uapi.json`（UAssetAPI 1.1.0 SerializeJson
全量属性转储，spike 已产）。输出：
  1. `tools/_staging/umg_layout/<Widget>.layout.json` —— 逐槽绝对矩形（**比例**，相对
     1920x1080 设计视口），含 parent/child/class 链与原始 Offsets/Anchors 留痕；
  2. `tools/_staging/umg_layout/review.html` —— 全部目标控件叠一张 16:9 画布的**对账页**
     （截游戏图后并读即可核对像素级一致性，D6.1 对账表的机器侧半张）。

几何口径（UE4 UMG CanvasPanelSlot.LayoutData）：
  - Anchors min/max 缺省 = (0,0)/(0,0)（点锚）；Alignment 缺省 = (0,0)；
  - 点锚（min==max）：pos = anchor*parent + (Left,Top) - Alignment*size；
    size = (Right,Bottom)；
  - 拉伸锚：left edge = anchor_min*parent + Left；right edge = anchor_max*parent + Right；
    size = right-left（同 Y）；此形态 UE 忽略 Alignment。两种都算，点锚为该游戏主流。
父尺寸链：槽位 Parent=画布 export 索引；画布自身又挂在别的槽上 ⇒ 自根向下解析；
根（Parent 指向 UserWidget 自身/无效）= 1920x1080（同类工具 referenceHeight 同源；NRCSafeZone
引起的内缩先忽略，对账页上量偏差再补）。

用法：python tools/umg_layout_extract.py            # 全部战斗相关目标
      python tools/umg_layout_extract.py --only UMG_Battle_HPBar
"""
from __future__ import annotations

import argparse
import json
import math
import re
from pathlib import Path

SRC_DIR = Path(r"D:\pak_unpack_test\umg_export\json")
OUT_DIR = Path(r"D:\VScodeWorkspace\loy_showdown\tools\_staging\umg_layout")
DESIGN_W, DESIGN_H = 1920.0, 1080.0
TARGETS = [
    "UMG_BattleMainWindow", "UMG_Battle_HP", "UMG_Battle_HP1", "UMG_Battle_HP2",
    "UMG_Battle_HPBar", "UMG_Battle_Operate", "UMG_PVP_Prepare", "UMG_PVP_PreparePetItem",
    # 2026-11-14：技能栏（视觉对拍要逐技能槽 ROI；此前未纳入）
    "UMG_Battle_SKill_List", "UMG_Battle_Skill_Item", "UMG_Battle_Skill_ItemList",
]


def _num(v):
    """属性值节点 → float（FloatProperty/DoubleProperty 的 Value 字段或裸数字）。"""
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, dict):
        for k in ("Value", "ParsedValue", "ValueDouble"):
            if k in v:
                return _num(v[k])
    return None


def _struct_list(data):
    """Export.Data（StructPropertyData 数组）→ [(name, value), ...]。"""
    out = []
    if isinstance(data, list):
        for item in data:
            if isinstance(item, dict) and "Name" in item:
                out.append((str(item["Name"]), item.get("Value")))
    return out


def _margin(value):
    """Offsets/Margin 结构（[{Left:x},{Top:y},...] 或 Margin dict）→ (l,t,r,b)。"""
    if isinstance(value, list):
        # 元素形如 {"Name":"Left","Value":5}（UAssetAPI 结构数组口径）——键在 Name。
        m = {}
        for e in value:
            if isinstance(e, dict):
                nm = str(e.get("Name", ""))
                if nm in ("Left", "Top", "Right", "Bottom"):
                    m[nm] = _num(e) or 0.0
        return (m.get("Left", 0.0), m.get("Top", 0.0), m.get("Right", 0.0), m.get("Bottom", 0.0))
    if isinstance(value, dict):
        return tuple(_num(value.get(k)) or 0.0 for k in ("Left", "Top", "Right", "Bottom"))
    return (0.0, 0.0, 0.0, 0.0)


def _anchors(value):
    """Anchors 结构 → (minx,miny,maxx,maxy)，缺省全 0（点锚左上）。"""
    if value is None:
        return (0.0, 0.0, 0.0, 0.0)
    if isinstance(value, list):
        # 元素 {"Name":"Minimum","Value":[{Name:"X",Value:f},...]}（同上口径）。
        d = {}
        for e in value:
            if isinstance(e, dict):
                nm = str(e.get("Name", ""))
                if nm in ("Minimum", "Maximum"):
                    pt = e.get("Value")
                    xy = {}
                    if isinstance(pt, list):
                        for c in pt:
                            if isinstance(c, dict):
                                ax = str(c.get("Name", ""))
                                if ax in ("X", "Y"):
                                    xy[ax] = _num(c) or 0.0
                    elif isinstance(pt, dict):
                        for ax in ("X", "Y"):
                            if ax in pt:
                                xy[ax] = _num(pt[ax]) or 0.0
                    d[nm] = (xy.get("X", 0.0), xy.get("Y", 0.0))
        mn = d.get("Minimum", (0.0, 0.0))
        mx = d.get("Maximum", (0.0, 0.0))
        return (mn[0], mn[1], mx[0], mx[1])
    if isinstance(value, dict):
        mn, mx = value.get("Minimum"), value.get("Maximum")
        get = lambda p, k: (_num(p.get(k)) or 0.0) if isinstance(p, dict) else 0.0
        return (get(mn, "X"), get(mn, "Y"), get(mx, "X"), get(mx, "Y"))
    return (0.0, 0.0, 0.0, 0.0)


def _vec2(value):
    """X/Y 二元结构（Alignment/Pivot/Translation）→ (x,y)，缺省 (0,0)。

    UAssetAPI 口径与 Anchors 内层一致：`[{"Name":"X","Value":0.5},{"Name":"Y","Value":0.5}]`
    或 `{"X":0.5,"Y":0.5}`（部分导子只给裸值表）。
    """
    if value is None:
        return (0.0, 0.0)
    if isinstance(value, list):
        d = {}
        for e in value:
            if isinstance(e, dict) and str(e.get("Name", "")) in ("X", "Y"):
                d[str(e["Name"])] = _num(e) or 0.0
        return (d.get("X", 0.0), d.get("Y", 0.0))
    if isinstance(value, dict):
        if "X" in value or "Y" in value:
            return (_num(value.get("X")) or 0.0, _num(value.get("Y")) or 0.0)
        v = value.get("Value")
        if isinstance(v, list):
            return _vec2(v)
    return (0.0, 0.0)


def class_of(exp, exports):
    t = str(exp.get("$type", ""))
    m = re.search(r"\.([A-Za-z0-9_]+)Export", t) or re.search(r"([A-Za-z0-9_]+Export)", t)
    if m:
        return m.group(1)[: -len("Export")] or "Normal"
    return t.split(",")[-1].strip() if t else "?"


def extract(widget: str):
    path = SRC_DIR / f"{widget}.uapi.json"
    if not path.exists():
        return None
    d = json.loads(path.read_text(encoding="utf-8"))
    exports = d.get("Exports") or []

    # 索引：槽位（ObjectName 含 CanvasPanelSlot）与名字表
    slots = {}
    names = {}
    for i, e in enumerate(exports):
        if not isinstance(e, dict):
            continue
        nm = str(e.get("ObjectName", ""))
        names[i] = nm
        if "CanvasPanelSlot" in nm:
            slots[i] = e

    # 每个槽：parent(画布 export idx) / content(子 export idx) / layout
    slot_info = {}
    for idx, e in slots.items():
        parent = content = None
        offsets = anchors = alignment = None
        for nm, val in _struct_list(e.get("Data")):
            if nm == "Parent":
                parent = _num(val)
            elif nm == "Content":
                content = _num(val)
            elif nm == "LayoutData":
                # LayoutData → [{Offsets:…},{Anchors:…},{Alignment:…}] 或 dict
                inner = _struct_list(val) if isinstance(val, list) else []
                if not inner and isinstance(val, dict):
                    inner = [(k, v) for k, v in val.items()]
                for k2, v2 in inner:
                    if k2 == "Offsets":
                        offsets = _margin(v2)
                    elif k2 == "Anchors":
                        anchors = _anchors(v2)
                    elif k2 == "Alignment":
                        # ★ 2026-11-14：Alignment 必须保留——UE4 CanvasPanelSlot 点锚定位为
                        # pos = anchor*parent + (Left,Top) - Alignment*size；旧实现丢弃它
                        # ⇒ 居中/右对齐控件整体偏半个或一个自身尺寸（实测出现负坐标、
                        # 跨资产合成错位）。拉伸锚下 UE 忽略 Alignment（见 rect_of_export）。
                        alignment = _vec2(v2)
        if parent is None or content is None:
            continue
        l, t, r, b = offsets or (0.0, 0.0, 0.0, 0.0)
        amin = anchors or (0.0, 0.0, 0.0, 0.0)
        align = alignment or (0.0, 0.0)
        slot_info[idx] = {
            "slot": names.get(idx, f"slot{idx}"),
            "parent": int(parent),
            "content": int(content),
            "child": names.get(int(content), f"exp{int(content)}"),
            "child_class": class_of(exports[int(content)], exports) if int(content) < len(exports) else "?",
            "offsets": [l, t, r, b],
            "anchors": list(amin),
            "alignment": list(align),
        }

    # 自根解析绝对矩形（比例）：rect(exp) 由「挂在哪个槽」决定
    # slot 的 parent 画布的 rect 递归；画布 export 的宿主槽 = content==该画布 的槽
    # content(子 export) → 它挂的槽（子控件矩形由所在槽决定；画布嵌套时同理递归）
    host_slot_of = {}
    for idx, si in slot_info.items():
        host_slot_of[si["content"]] = idx

    def rect_of_export(ei: int, depth=0):
        """export 的绝对矩形（设计像素）；根画布 = 全屏。"""
        if depth > 12:
            return None
        host = host_slot_of.get(ei)
        if host is None:
            return (0.0, 0.0, DESIGN_W, DESIGN_H)  # 根（UserWidget 直挂）
        si = slot_info.get(host)
        if si is None:
            return None
        prect = rect_of_export(si["parent"], depth + 1)
        if prect is None:
            return None
        px, py, pw, ph = prect
        l, t, r, b = si["offsets"]
        a1x, a1y, a2x, a2y = si["anchors"]
        if abs(a2x - a1x) < 1e-6 and abs(a2y - a1y) < 1e-6:
            # 点锚：Right/Bottom = 尺寸；Alignment 决定自身尺寸相对锚点的偏移量
            alx, aly = si.get("alignment") or (0.0, 0.0)
            x = px + a1x * pw + l - alx * r
            y = py + a1y * ph + t - aly * b
            w, h = r, b
        else:
            # 拉伸锚：Right/Bottom = 到 max 锚的边距
            x1 = px + a1x * pw + l
            y1 = py + a1y * ph + t
            x2 = px + a2x * pw + r
            y2 = py + a2y * ph + b
            x, y, w, h = x1, y1, x2 - x1, y2 - y1
        if not all(isinstance(v, (int, float)) and math.isfinite(v) for v in (x, y, w, h)):
            return None
        return (x, y, w, h)

    out = []
    for idx, si in slot_info.items():
        rect = rect_of_export(si["content"])
        prect = rect_of_export(si["parent"])
        # 槽位本身（挂点视图）：在父画布内的比例
        entry = dict(si)
        entry["parent_name"] = names.get(si["parent"], "?")
        entry["rect_px"] = None if rect is None else [round(v, 1) for v in rect]
        entry["rect_ratio"] = None if rect is None else [
            round(rect[0] / DESIGN_W, 5), round(rect[1] / DESIGN_H, 5),
            round(rect[2] / DESIGN_W, 5), round(rect[3] / DESIGN_H, 5),
        ]
        entry["parent_ratio"] = None if prect is None else [
            round(prect[0] / DESIGN_W, 5), round(prect[1] / DESIGN_H, 5),
            round(prect[2] / DESIGN_W, 5), round(prect[3] / DESIGN_H, 5),
        ]
        out.append(entry)
    out.sort(key=lambda e: (e["parent_name"], e["child"]))
    return {"widget": widget, "design": [DESIGN_W, DESIGN_H], "slots": out}


def review_html(all_out):
    """对账页 v2（2026-10-31 用户反馈重做）：列表钻取式——
    左侧控件列表（搜索/悬停高亮/点击只看），画布一次只画选中目标，工具栏独立不遮挡。"""
    data = {}
    for w in all_out:
        data[w["widget"]] = [
            {
                "n": s_["child"], "c": s_["child_class"],
                "r": s_["rect_ratio"], "px": s_["rect_px"],
            }
            for s_ in w["slots"] if s_["rect_ratio"]
        ]
    tpl = """<!doctype html><meta charset="utf-8"><title>UMG 布局对账 v2</title>
<style>
 body{margin:0;display:flex;height:100vh;background:#1e1e1e;color:#ddd;font:13px system-ui}
 #side{width:330px;display:flex;flex-direction:column;border-right:1px solid #444;background:#181818}
 #widgets{display:flex;flex-wrap:wrap;gap:4px;padding:8px;border-bottom:1px solid #333}
 #widgets button{padding:3px 8px;cursor:pointer;background:#252525;color:#ccc;border:1px solid #444;border-radius:4px}
 #widgets button.on{background:#14532d;border-color:#2f7f4f;color:#bfe8cc}
 #search{margin:8px;padding:5px 8px;background:#222;border:1px solid #444;color:#eee;border-radius:4px}
 #count{padding:0 10px 6px;color:#888;font-size:11px}
 #list{flex:1;overflow:auto}
 .it{padding:4px 10px;cursor:pointer;border-bottom:1px solid #232323}
 .it b{color:#cde3ff;font-weight:600}
 .it small{color:#777;margin-left:6px}
 .it:hover{background:#262626}
 .it.sel{background:#14532d}
 .it.zero{opacity:.45}
 #main{flex:1;display:flex;flex-direction:column;min-width:0}
 #bar{padding:8px 12px;display:flex;gap:16px;align-items:center;background:#181818;border-bottom:1px solid #333;z-index:10;font-size:12px}
 #stage{flex:1;position:relative;margin:12px;background:repeating-conic-gradient(#121212 0 25%,#1a1a1a 0 50%) 0/40px 40px;border:1px solid #444;overflow:hidden}
 .box{position:absolute;border:1px solid rgba(80,160,255,.5);background:rgba(80,160,255,.10)}
 .box .lb{position:absolute;left:2px;top:0;font-size:10px;color:#9cc3ff;text-shadow:0 0 2px #000;white-space:nowrap;pointer-events:none}
 .box.hi{border-color:#ffd24d;background:rgba(255,210,77,.22);z-index:5;box-shadow:0 0 0 2px rgba(255,210,77,.35)}
 .box.dim{opacity:.18}
</style>
<div id="side">
 <div id="widgets"></div>
 <input id="search" placeholder="搜索控件名…">
 <div id="count"></div>
 <div id="list"></div>
</div>
<div id="main">
 <div id="bar">
  <label><input type="checkbox" id="ck-zero"> 显示零尺寸（装饰件）</label>
  <label><input type="checkbox" id="ck-label" checked> 常显名字</label>
  <span id="hint" style="color:#888">点击左侧列表项 = 只看该控件；再次点击还原</span>
 </div>
 <div id="stage"></div>
</div>
<script>
const DATA = __DATA__;
let selW = Object.keys(DATA)[0], iso = -1, hi = -1, q = '';
const $ = id => document.getElementById(id);
function slots(){ return DATA[selW] || []; }
function renderWidgets(){
  $('widgets').innerHTML = Object.keys(DATA).map(w =>
    `<button class="${w===selW?'on':''}" onclick="pickW('${w}')">${w}</button>`).join('');
}
function visible(){
  return slots().filter(s =>
    (s.r[2] > 0 && s.r[3] > 0 || $('ck-zero').checked) &&
    (!q || s.n.toLowerCase().includes(q) || s.c.toLowerCase().includes(q)));
}
function renderList(){
  const v = visible();
  $('count').textContent = `${v.length} / ${slots().length} 项（当前目标）`;
  $('list').innerHTML = v.map((s, i) => {
    const idx = slots().indexOf(s);
    const zero = s.r[2] === 0 || s.r[3] === 0;
    return `<div class="it ${idx===iso?'sel':''} ${zero?'zero':''}" data-i="${idx}"
      onmouseenter="hov(${idx})" onmouseleave="hov(-1)" onclick="pick(${idx})">
      <b>${s.n}</b><small>${s.c} · ${Math.round(s.px[0])},${Math.round(s.px[1])} ${Math.round(s.px[2])}x${Math.round(s.px[3])}</small></div>`;
  }).join('');
}
function renderStage(){
  const showLb = $('ck-label').checked;
  const v = slots();
  $('stage').innerHTML = v.map((s, i) => {
    const zero = s.r[2] === 0 || s.r[3] === 0;
    if (zero && !$('ck-zero').checked) return '';
    const cls = i === iso || i === hi ? 'hi' : (iso >= 0 ? 'dim' : '');
    return `<div class="box ${cls}" style="left:${s.r[0]*100}%;top:${s.r[1]*100}%;width:${Math.max(s.r[2]*100,.35)}%;height:${Math.max(s.r[3]*100,.35)}%">
      ${(showLb || i === hi || i === iso) ? `<span class="lb">${s.n}</span>` : ''}</div>`;
  }).join('');
}
function pickW(w){ selW = w; iso = -1; renderWidgets(); renderList(); renderStage(); }
function pick(i){ iso = (iso === i ? -1 : i); renderList(); renderStage();
  if (iso >= 0) { const s = slots()[i]; $('hint').textContent = `只看：${s.n} @ ${Math.round(s.px[0])},${Math.round(s.px[1])} ${Math.round(s.px[2])}x${Math.round(s.px[3])}（比例 ${s.r.map(x=>x.toFixed(3)).join(', ')}）`; } }
function hov(i){ hi = i; renderStage(); }
$('search').oninput = e => { q = e.target.value.trim().toLowerCase(); renderList(); };
$('ck-zero').onchange = renderStage; $('ck-label').onchange = renderStage;
renderWidgets(); renderList(); renderStage();
</script>"""
    html = tpl.replace("__DATA__", json.dumps(data, ensure_ascii=False))
    return html


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default=None)
    args = ap.parse_args()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    targets = [args.only] if args.only else TARGETS
    all_out = []
    for t in targets:
        r = extract(t)
        if r is None:
            print(f"[skip] {t} 无转储")
            continue
        (OUT_DIR / f"{t}.layout.json").write_text(
            json.dumps(r, ensure_ascii=False, indent=1), encoding="utf-8", newline="\n"
        )
        geo = sum(1 for s in r["slots"] if s["rect_ratio"])
        print(f"[ok] {t}: {len(r['slots'])} 槽，{geo} 有几何")
        all_out.append(r)
    if all_out:
        (OUT_DIR / "review.html").write_text(review_html(all_out), encoding="utf-8", newline="\n")
        print(f"[write] {OUT_DIR / 'review.html'}")


if __name__ == "__main__":
    main()
