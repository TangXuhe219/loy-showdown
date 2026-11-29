#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
gen_tokens.py — 设计令牌多端产物生成器（L1-008 单一真相源收敛，ADR-046）

单一真相源：packages/design-tokens/tokens.json
生成产物（全部幂等、无时间戳，可反复重跑）：
  1. packages/design-tokens/tokens.css                     —— CSS 变量（--loy-* 命名）：颜色 +
                                                              非颜色（圆角/阴影/动效/字体族，ADR-274 P0）
  2. web-app / desktop-app index.html                      —— 主题变量块标记区注入
                                                              （首帧防闪要求内联，故不走 <link>）
  3. desktop/web/packages/shared-ui/src/theme/tokens.generated.ts —— TS 数据镜像（全组）
  4. android/core/ui/.../theme/Tokens.kt                   —— Android Compose 令牌
  5. packages/design-tokens/generated/Tokens.ets           —— 鸿蒙 ArkTS 令牌（鸿蒙工程落地后随包取用）
  6. shared-ui/src/theme/builtinThemes.generated.ts        —— 内置主题包聚合（ADR-274）
  7. web-app / desktop-app index.html                      —— theme-boot 首帧块（读快照写变量）

用法：
  python tools/gen_tokens.py           # 生成/刷新全部产物
  python tools/gen_tokens.py --check   # 只校验产物是否过期（CI / checkpoint 用，过期 exit 1）

设计约定：
  - 颜色跨端经 CSS 变量 / Kotlin Color 常量双轨；TS 侧 var() 引用 + 浅色兜底；
  - colorsDark 缺键（如 traitActive 系挂账项）时 CSS 暗块省略该键（回落 :root 浅色值），
    Kotlin 侧同样不生成暗色常量；
  - 非颜色组（间距/圆角/字号等）在 Web 经 TS 数据、在 Android 经 Kotlin 对象消费；
    tokens.css 只含颜色变量，不生成注定无消费方的死变量（媒体查询用不了 CSS 变量等）。
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
TOKENS_JSON = REPO / "packages" / "design-tokens" / "tokens.json"
TOKENS_CSS = REPO / "packages" / "design-tokens" / "tokens.css"
TOKENS_ETS = REPO / "packages" / "design-tokens" / "generated" / "Tokens.ets"
TS_OUT = REPO / "desktop" / "web" / "packages" / "shared-ui" / "src" / "theme" / "tokens.generated.ts"
THEMES_DIR = REPO / "packages" / "design-tokens" / "themes"
TS_THEMES_OUT = REPO / "desktop" / "web" / "packages" / "shared-ui" / "src" / "theme" / "builtinThemes.generated.ts"
KT_THEMES_OUT = REPO / "android" / "core" / "ui" / "src" / "main" / "java" / "com" / "loyshowdown" / "core" / "ui" / "theme" / "BuiltinThemes.kt"
# 内置主题包原文（Android assets）：供「另存为副本」读取，避免 Kotlin 侧反向序列化丢字段
KT_THEMES_ASSETS = REPO / "android" / "app" / "src" / "main" / "assets" / "themes"
KT_OUT = REPO / "android" / "core" / "ui" / "src" / "main" / "java" / "com" / "loyshowdown" / "core" / "ui" / "theme" / "Tokens.kt"
HTML_TARGETS = [
    REPO / "desktop" / "web" / "packages" / "web-app" / "index.html",
    REPO / "desktop" / "web" / "packages" / "desktop-app" / "index.html",
]

BEGIN_MARK = "/* \u2550\u2550\u2550 tokens:BEGIN\uff08tools/gen_tokens.py \u81ea\u52a8\u751f\u6210\uff0c\u52ff\u624b\u6539\uff1b\u6539 tokens.json \u540e\u91cd\u8dd1\u751f\u6210\u5668\uff09\u2550\u2550\u2550 */"
END_MARK = "/* \u2550\u2550\u2550 tokens:END \u2550\u2550\u2550 */"

# JSON 键 → (CSS 变量名, TS 键名)。TS 键保留既有别名（text/border 系历史命名，134+ 文件消费，禁止破坏性改名）。
CSS_MAP: list[tuple[str, str, str]] = [
    ("primary", "--loy-primary", "primary"),
    ("primaryHover", "--loy-primary-hover", "primaryHover"),
    ("primarySoft", "--loy-primary-soft", "primarySoft"),
    ("secondary", "--loy-secondary", "secondary"),
    ("accent", "--loy-accent", "accent"),
    ("onPrimary", "--loy-on-primary", "onPrimary"),
    ("background", "--loy-bg", "background"),
    ("backgroundSecondary", "--loy-bg-2", "backgroundSecondary"),
    ("surface", "--loy-surface", "surface"),
    ("surfaceSecondary", "--loy-surface-2", "surfaceSecondary"),
    ("surfaceSecondaryStrong", "--loy-surface-3", "surfaceSecondaryStrong"),
    ("navBackground", "--loy-nav-bg", "navBackground"),
    ("textPrimary", "--loy-text", "text"),
    ("textSecondary", "--loy-text-2", "textSecondary"),
    ("textTertiary", "--loy-text-3", "textTertiary"),
    ("textFourth", "--loy-text-4", "textFourth"),
    ("divider", "--loy-border", "border"),
    ("dividerStrong", "--loy-border-strong", "borderStrong"),
    ("warning", "--loy-warning", "warning"),
    ("warningBg", "--loy-warning-bg", "warningBg"),
    ("warningBorder", "--loy-warning-border", "warningBorder"),
    ("error", "--loy-error", "error"),
    ("errorBg", "--loy-error-bg", "errorBg"),
    ("errorBorder", "--loy-error-border", "errorBorder"),
    ("success", "--loy-success", "success"),
    ("info", "--loy-info", "info"),
    ("traitActive", "--loy-trait-active", "traitActive"),
    ("traitActiveBg", "--loy-trait-active-bg", "traitActiveBg"),
    ("markClear", "--loy-mark-clear", "markClear"),
]

TYPE_ORDER = [
    "normal", "grass", "fire", "water", "light", "ground", "ice", "dragon",
    "electric", "poison", "bug", "fighting", "flying", "cute", "ghost",
    "dark", "machine", "phantom",
]
TYPE_ZH = {
    "normal": "普通", "grass": "草", "fire": "火", "water": "水", "light": "光",
    "ground": "地", "ice": "冰", "dragon": "龙", "electric": "电", "poison": "毒",
    "bug": "虫", "fighting": "武", "flying": "翼", "cute": "萌", "ghost": "幽",
    "dark": "恶", "machine": "机械", "phantom": "幻",
}

RGBA_RE = re.compile(r"^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$")
HEX_RE = re.compile(r"^#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?$")  # #RRGGBB / #AARRGGBB（Android alpha 前置序，ADR-072）


def parse_color(value: str) -> tuple[int, int, int, float]:
    """'#RRGGBB' / '#AARRGGBB'（Android alpha 前置序，ADR-072）/ 'rgba(r,g,b,a)' → (r, g, b, alpha)。"""
    m = RGBA_RE.match(value.replace(" ", ""))
    if m:
        return int(m.group(1)), int(m.group(2)), int(m.group(3)), float(m.group(4))
    m2 = HEX_RE.match(value.strip())
    if m2:
        h = m2.group(0)
        if len(h) == 9:  # #AARRGGBB
            return int(h[3:5], 16), int(h[5:7], 16), int(h[7:9], 16), int(h[1:3], 16) / 255.0
        return int(h[1:3], 16), int(h[3:5], 16), int(h[5:7], 16), 1.0
    raise ValueError(f"无法解析颜色值: {value}")


def kotlin_color(value: str) -> str:
    r, g, b, a = parse_color(value)
    alpha = int(a * 255 + 0.5)
    return f"0x{alpha:02X}{r:02X}{g:02X}{b:02X}"


def pascal(key: str) -> str:
    return key[0].upper() + key[1:]


def load_tokens() -> dict:
    with open(TOKENS_JSON, encoding="utf-8") as f:
        return json.load(f)


# ── animation 组令牌分派（L1-016：按 type 而非键名前缀判断，新键无需改多处）──
ANIM_KINDS = ("duration", "easing", "px", "number")


def anim_kind(tok: dict) -> str:
    """animation 组令牌种类。未知 type 按 number 兜底（不静默产出错误单位）。"""
    kind = tok.get("type")
    return kind if kind in ANIM_KINDS else "number"


def anim_css_name(key: str, kind: str) -> str:
    """animation 令牌 → CSS 变量名（语义名，去 duration/easing 前缀）。"""
    if kind == "duration":
        return f"--loy-dur-{key.replace('duration', '').lower()}"
    if kind == "easing":
        return "--loy-ease" if key == "easing" else f"--loy-ease-{key.replace('easing', '').lower()}"
    return "--loy-motion-" + re.sub(r"([A-Z])", r"-\1", key).lower()


def _kebab(key: str) -> str:
    return re.sub(r"([A-Z])", r"-\1", key).lower()


def iter_anim(tokens: dict):
    """遍历 animation 组，展开一层嵌套子组（ADR-336 起支持 `animation.battle`）。

    yield (group, key, tok, css_name, ts_key)：
    - 扁平键：group="" / css_name 走原规则 / ts_key = key 去 duration 前缀小写；
    - 子组键：group="battle" / css_name 带组前缀（`--loy-dur-battle-float`）/
      ts_key = `<group><Key首字母大写>`（供 TS 侧 `battleMotion` 取用）。

    子组里未知 type 同样按 number 兜底（不静默产出错误单位）。
    """
    for k, tok in tokens["animation"].items():
        if isinstance(tok, dict) and "type" not in tok and "value" not in tok:
            # 子组（如 battle）：逐项展开，组名进变量名与 TS 键
            for sub_k, sub_tok in tok.items():
                if not isinstance(sub_tok, dict) or "value" not in sub_tok:
                    # 子组内的 "description" 等非令牌条目跳过（与扁平层同样处理）
                    continue
                kind = anim_kind(sub_tok)
                base = _kebab(sub_k)
                if kind == "duration":
                    css = f"--loy-dur-{k}-{base}"
                elif kind == "easing":
                    css = f"--loy-ease-{k}-{base}"
                else:
                    css = f"--loy-motion-{k}-{base}"
                yield k, sub_k, sub_tok, css, f"{k}{sub_k[0].upper()}{sub_k[1:]}"
            continue
        kind = anim_kind(tok)
        yield "", k, tok, anim_css_name(k, kind), k.replace("duration", "").lower()


# ── CSS ────────────────────────────────────────────────────────────────────

def css_color_block(selector: str, group: dict, indent: str) -> list[str]:
    lines = [f"{indent}{selector} {{"]
    for json_key, css_var, _ts in CSS_MAP:
        if json_key in group:
            lines.append(f"{indent}  {css_var}: {group[json_key]['value']};")
    return lines


def css_payload(indent: str = "") -> str:
    tokens = load_tokens()
    out: list[str] = []
    out += css_color_block(":root", tokens["colors"], indent)
    out.append(indent + "}")
    out.append("")
    out += css_color_block("[data-theme='dark']", tokens["colorsDark"], indent)
    # colorsDark 缺键说明（挂账项回落 :root 浅色值）
    missing = [k for k, _c, _t in CSS_MAP if k not in tokens["colorsDark"] and k != "type"]
    if missing:
        out.append(indent + "/* 注：以下键暂无暗色档（挂账待主控裁决），暗色下回落 :root 浅色值：")
        out.append(indent + "   " + ", ".join(missing) + " */")
    out.append(indent + "}")
    # ── 非颜色变量（ADR-274 P0：圆角 / 阴影 / 动效 / 字体族 变量化，主题才能换「形」而非只换色）──
    out.append("")
    out.append(indent + "/* 非颜色变量：主题包可覆盖（圆角倍率 / 阴影 / 动效倍率 / 字体族档）*/")
    out.append(indent + ":root {")
    for k, tok in tokens["borderRadius"].items():
        if k == "description":
            continue
        out.append(f"{indent}  --loy-radius-{k}: {tok['value']}px;")
    for k, tok in tokens["shadows"].items():
        out.append(f"{indent}  --loy-shadow-{k}: {tok['value']};")
    for _g, k, tok, css_name, _ts in iter_anim(tokens):
        kind = anim_kind(tok)
        if kind == "duration":
            out.append(f"{indent}  {css_name}: {tok['value']}ms;")
        elif kind == "px":
            out.append(f"{indent}  {css_name}: {tok['value']}px;")
        else:
            out.append(f"{indent}  {css_name}: {tok['value']};")
    out.append(f"{indent}  --loy-font-family: {tokens['typography']['fontFamily']['value']};")
    out.append(indent + "}")
    return "\n".join(out) + "\n"


def gen_tokens_css() -> str:
    tokens = load_tokens()
    header = (
        "/*\n"
        f" * tokens.css — 由 tools/gen_tokens.py 从 tokens.json (v{tokens['version']}) 生成，禁止手改。\n"
        " * 单一真相源：packages/design-tokens/tokens.json；改视觉 → 先改 tokens.json → 重跑生成器。\n"
        " * 变量命名 --loy-*：与运行时消费命名（shared-ui tokens.ts / index.html）一致。\n"
        " * 本文件只含颜色变量（主题切换必需）；间距/圆角/字号等经 tokens.generated.ts / Tokens.kt 消费。\n"
        " * Web 宿主 index.html 内联同源块（首帧防闪），本文件为规范产物与未来 <link> 接入预留。\n"
        " */\n"
    )
    return header + "\n" + css_payload()


# ── index.html 标记区注入 ────────────────────────────────────────────────────

def gen_html_inline_block() -> str:
    return BEGIN_MARK + "\n" + css_payload("      ") + "      " + END_MARK


def apply_to_html(path: Path, check: bool) -> str | None:
    """在 BEGIN/END 标记间写入生成块。返回新内容；标记缺失时抛错。"""
    src = path.read_text(encoding="utf-8")
    if BEGIN_MARK not in src or END_MARK not in src:
        raise RuntimeError(f"{path.name} 缺少 tokens:BEGIN/END 标记区，请先手工植入标记（见 ADR-046）")
    pattern = re.compile(re.escape(BEGIN_MARK) + r".*?" + re.escape(END_MARK), re.DOTALL)
    new = pattern.sub(lambda _: gen_html_inline_block(), src, count=1)
    return new


# ── TypeScript（shared-ui tokens.generated.ts）──────────────────────────────

def ts_val(v) -> str:
    if isinstance(v, str):
        return "'" + v.replace("\\", "\\\\").replace("'", "\\'") + "'"
    return json.dumps(v, ensure_ascii=False)


def gen_ts() -> str:
    tokens = load_tokens()
    L: list[str] = []
    L.append("/**")
    L.append(" * tokens.generated.ts — 由 tools/gen_tokens.py 从 tokens.json "
             f"(v{tokens['version']}) 生成，禁止手改。")
    L.append(" * 改视觉 → 先改 packages/design-tokens/tokens.json → 重跑生成器。")
    L.append(" * 手写层（tint 工具 / 别名说明）在 tokens.ts，消费方导入路径不变。")
    L.append(" */")
    L.append("")
    L.append(f"export const tokensVersion = '{tokens['version']}';")
    L.append("")

    # colors
    L.append("export const colors = {")
    for json_key, css_var, ts_key in CSS_MAP:
        if json_key not in tokens["colors"]:
            continue
        light = tokens["colors"][json_key]["value"]
        L.append(f"  {ts_key}: 'var({css_var}, {light})',")
    L.append("  type: {")
    for t in TYPE_ORDER:
        L.append(f"    {t}: '{tokens['colors']['type'][t]['value']}',")
    L.append("  },")
    L.append("} as const;")
    L.append("")

    # 暗色静态镜像（程序化消费：typeColors 暗档、canvas 绘制等，非 CSS 变量）
    L.append("/** 暗色调色板静态镜像（tokens.json `colorsDark`，原始值无 var()）：程序化消费专用")
    L.append(" *  （暗色属性色、canvas 按主题绘制等）。缺键（挂账项）不生成。 */")
    L.append("export const colorsDark = {")
    for json_key, _c, ts_key in CSS_MAP:
        if json_key in tokens["colorsDark"]:
            L.append(f"  {ts_key}: '{tokens['colorsDark'][json_key]['value']}',")
    L.append("  type: {")
    for t in TYPE_ORDER:
        L.append(f"    {t}: '{tokens['colorsDark']['type'][t]['value']}',")
    L.append("  },")
    L.append("} as const;")
    L.append("")

    # 浅色静态镜像（canvas 2D / clipboard DOM 注入等 CSS 变量不可达场景）
    L.append("/** 浅色调色板静态镜像（tokens.json `colors` 原始值，无 var() 包装）：canvas 2D、")
    L.append(" *  clipboard 注入 DOM 等 CSS 变量不可达场景专用；普通 DOM 样式请用 colors（随主题切换）。 */")
    L.append("export const colorsStatic = {")
    for json_key, _c, ts_key in CSS_MAP:
        if json_key in tokens["colors"]:
            L.append(f"  {ts_key}: '{tokens['colors'][json_key]['value']}',")
    L.append("} as const;")
    L.append("")

    # 数值/字符串扁平组
    flat_groups = [
        ("spacing", "间距（Flutter Spacing 4vp 基线网格）"),
        ("borderRadius", "圆角（Flutter AppRadius / M3 Expressive）"),
        ("shadows", "阴影（v1.4 卡片无框线 + 浅窄阴影）"),
        ("animation", "动效时长与缓动"),
        ("icon", "图标几何（HarmonyOS HarmonyIconMetrics）"),
        ("dimensions", "组件/布局尺寸（含 HarmonyOS 指南约束值）"),
        ("breakpoints", "响应式断点（各端禁用硬编码断点数值）"),
        ("sectionLabel", "章节标题（顶部分隔粗线 + 上内距 + 专用字号档；Web PanelLabel 与 Android 共用）"),
        ("brandTitle", "品牌主标题（首页大标题字号/字重/字距；Web 与 Android 共用）"),
        ("controlDropdown", "下拉筛选控件（触发框内边距/圆角/字号/最小宽/描边；Web Dropdown 与 Android FilterDropdown 共用）"),
        ("cardGrid", "精灵网格/卡片令牌（列数按断点分级 + cqi 流式字号）"),
        ("teamCard", "配队编辑页精灵卡令牌（列数 3/2/1 + 技能能耗角标；ADR-380）"),
        ("teamMagicRow", "配队编辑页共鸣魔法行令牌（ADR-380）"),
        ("costChart", "技能检查卡费用分布柱状图令牌（ADR-380）"),
        ("peekPanel", "队伍检查卡 peek/pin 浮层令牌（ADR-380）"),
        ("listCard", "多条件结果列表卡令牌（主卡 + 特性/技能子卡）"),
        ("toolbar", "图鉴工具栏按钮令牌"),
        ("speedTier", "速度线五档分级色（low 档消费方引 colors.primary，勿写死）"),
        ("battleState", "战斗语义状态色（固定不随主题；双端散落硬编码收敛，分歧项见 tokens.json 组说明）"),
        ("typeBackground", "18 系属性浅色背景 + 暗色 chip 底（手工移植实色，非可推导合成）"),
        ("ranking", "排名/奖牌语义色（数据可视化域，对齐 Flutter _medalColors）"),
        ("overlay", "浮窗域语义色（压在游戏上的独立深色视觉语境，固定不随主题）"),
    ]
    for gname, gdesc in flat_groups:
        g = tokens[gname]
        L.append(f"/** {gdesc}（tokens.json `{gname}`）。 */")
        L.append(f"export const {gname} = {{")
        for k, tok in g.items():
            if k == "description":
                continue
            if gname == "borderRadius":
                # ADR-274 P0：圆角改 var()（47 处消费全为 CSS 直赋值，无算术依赖）→ 支持 radiusScale
                L.append(f"  {k}: 'var(--loy-radius-{k}, {tok['value']}px)',")
            elif gname == "shadows":
                L.append(f"  {k}: 'var(--loy-shadow-{k}, {tok['value']})',")
            elif gname == "animation":
                if isinstance(tok, dict) and "value" not in tok:
                    # 子组（如 `animation.battle`，ADR-336）：在此产嵌套对象，
                    # 成员名去组前缀（floatDuration），保持消费方写法 `animation.battle.floatDuration`。
                    L.append(f"  {k}: {{")
                    for sub_k, sub_tok in tok.items():
                        if not isinstance(sub_tok, dict) or "value" not in sub_tok:
                            continue
                        sub_kind = anim_kind(sub_tok)
                        base = _kebab(sub_k)
                        if sub_kind == "duration":
                            css = f"--loy-dur-{k}-{base}"
                            L.append(f"    {sub_k}: 'var({css}, {sub_tok['value']}ms)',")
                        elif sub_kind == "easing":
                            css = f"--loy-ease-{k}-{base}"
                            L.append(f"    {sub_k}: 'var({css}, {sub_tok['value']})',")
                        elif sub_kind == "px":
                            css = f"--loy-motion-{k}-{base}"
                            L.append(f"    {sub_k}: 'var({css}, {sub_tok['value']}px)',")
                        else:
                            css = f"--loy-motion-{k}-{base}"
                            L.append(f"    {sub_k}: 'var({css}, {sub_tok['value']})',")
                    L.append("  },")
                    continue
                kind = anim_kind(tok)
                name = anim_css_name(k, kind)
                if kind == "duration":
                    L.append(f"  {k}: 'var({name}, {tok['value']}ms)',")
                elif kind == "easing":
                    L.append(f"  {k}: 'var({name}, {tok['value']})',")
                else:
                    # px / number 供 TS 侧算术拼接（如 translateY(-${liftHover}px)），必须裸值，不能包 var()
                    L.append(f"  {k}: {ts_val(tok['value'])},")
            else:
                L.append(f"  {k}: {ts_val(tok['value'])},")
        L.append("} as const;")
        L.append("")

    # typography
    ty = tokens["typography"]
    L.append("/** 排版（tokens.json `typography`，HarmonyOS Sans 回退链 + 完整层级）。 */")
    L.append("export const typography = {")
    # ADR-274 P0：字体族改 var()（支持 fontFamily 档）；回退值内仍带引号，故该行用双引号包裹
    _ff = ty['fontFamily']['value'].replace('"', '\\"')
    L.append(f'  fontFamily: "var(--loy-font-family, {_ff})",')
    for k, tok in ty.items():
        # letterSpacing 为标量组（非 fontSize 形状），单独成子对象输出（见下方）
        if k in ("fontFamily", "letterSpacing"):
            continue
        v = tok["value"]
        L.append(f"  {k}: {{ fontSize: {v['fontSize']}, fontWeight: {v['fontWeight']}, lineHeight: {v['lineHeight']} }} as const,")
    if isinstance(ty.get("letterSpacing"), dict):
        parts = ", ".join(f"{k}: {tok['value']}" for k, tok in ty["letterSpacing"].items() if k != "description")
        L.append(f"  letterSpacing: {{ {parts} }} as const,")
    L.append("} as const;")
    L.append("")

    # 类型别名（shadows 沿用旧手写层单数别名 ShadowTokens，其余按组名 Pascal）
    L.append("export type ColorTokens = typeof colors;")
    L.append("export type ColorsDarkTokens = typeof colorsDark;")
    L.append("export type ColorsStaticTokens = typeof colorsStatic;")
    for gname, _ in flat_groups:
        alias = "ShadowTokens" if gname == "shadows" else f"{pascal(gname)}Tokens"
        L.append(f"export type {alias} = typeof {gname};")
    L.append("export type TypographyTokens = typeof typography;")
    L += theme_base_lines(tokens)
    return "\n".join(L) + "\n"


# ── 主题基座 + 变量映射（ADR-274：resolveTheme / applyThemeVars 的数据源）────────

def theme_base_lines(tokens: dict) -> list[str]:
    """生成 themeBase（tokens.json 原始值，键名与 tokens.json 一致）与 themeCssVars 映射。

    键名刻意沿用 tokens.json 的 JSON 键（textPrimary / divider / …），因为主题包
    JSON 与它 1:1；CSS 变量名经 themeCssVars 单点映射，避免两套命名各写一遍。
    """
    L: list[str] = [""]
    L.append("/** 主题基座（tokens.json 原始值 + 双模式）：供 resolveTheme 解析使用。")
    L.append(" *  键名与 tokens.json 一致（与主题包 JSON 1:1）；业务代码勿直读，一律用上方 var() 版本。 */")
    L.append("export const themeBase = {")
    L.append("  colors: {")
    for mode, group in (("light", tokens["colors"]), ("dark", tokens["colorsDark"])):
        L.append(f"    {mode}: {{")
        for json_key, _css, _ts in CSS_MAP:
            if json_key not in tokens["colors"]:
                continue
            val = group[json_key]["value"] if json_key in group else tokens["colors"][json_key]["value"]
            L.append(f"      {json_key}: '{val}',")
        L.append("    },")
    L.append("  },")
    L.append("  shadows: {")
    for mode in ("light", "dark"):
        L.append(f"    {mode}: {{")
        for k, tok in tokens["shadows"].items():
            L.append(f"      {k}: '{tok['value']}',")
        L.append("    },")
    L.append("  },")
    L.append("  radius: {")
    for k, tok in tokens["borderRadius"].items():
        if k == "description":
            continue
        L.append(f"    {k}: {tok['value']},")
    L.append("  },")
    L.append("  durations: {")
    for g, k, tok, _css, _ts in iter_anim(tokens):
        if g:
            continue
        if anim_kind(tok) != "duration":
            continue
        L.append(f"    {k.replace('duration', '').lower()}: {tok['value']},")
    L.append("  },")
    L.append(f"  fontFamily: {ts_val(tokens['typography']['fontFamily']['value'])},")
    L.append(f"  easing: {ts_val(tokens['animation']['easing']['value'])},")
    L.append("} as const;")
    L.append("")
    L.append("/** JSON 令牌键 → CSS 变量名（唯一映射；主题覆盖值经此写入变量层）。 */")
    L.append("export const themeCssVars = {")
    L.append("  colors: {")
    for json_key, css_var, _ts in CSS_MAP:
        L.append(f"    {json_key}: '{css_var}',")
    L.append("  },")
    L.append("  shadows: {")
    for k in tokens["shadows"]:
        L.append(f"    {k}: '--loy-shadow-{k}',")
    L.append("  },")
    L.append("  radius: {")
    for k in tokens["borderRadius"]:
        if k == "description":
            continue
        L.append(f"    {k}: '--loy-radius-{k}',")
    L.append("  },")
    L.append("  durations: {")
    for k, tok in tokens["animation"].items():
        if anim_kind(tok) != "duration":
            continue
        name = k.replace("duration", "").lower()
        L.append(f"    {name}: '--loy-dur-{name}',")
    L.append("  },")
    L.append("  fontFamily: '--loy-font-family',")
    L.append("  easing: '--loy-ease',")
    L.append("} as const;")
    return L


# ── 内置主题包（ADR-274）────────────────────────────────────────────────────

def gen_builtin_themes_ts() -> str:
    """把 packages/design-tokens/themes 目录下的 theme.json 打包为 shared-ui 生成产物。

    源文件是主题作者可读的 JSON；本产物只做「聚合 + 类型」，不做任何值改写，
    保证「源 → 产物」逐字节等价（--check 可校验过期）。
    """
    L: list[str] = []
    files = sorted(THEMES_DIR.glob("*.theme.json"))
    L.append("/**")
    L.append(" * builtinThemes.generated.ts — 由 tools/gen_tokens.py 从")
    L.append(" * packages/design-tokens/themes 目录下的 theme.json 聚合生成，禁止手改。")
    L.append(" * 新增/修改内置主题 → 改 themes/ 下的源文件 → 重跑生成器。")
    L.append(" */")
    L.append("import type { ThemePack } from './themeTypes';")
    L.append("")
    L.append("export const builtinThemes = [")
    for f in files:
        with open(f, encoding="utf-8") as fh:
            pack = json.load(fh)
        body = json.dumps(pack, ensure_ascii=False, indent=2)
        body = "\n".join("  " + line for line in body.split("\n"))
        L.append(body + ",")
    L.append("] as unknown as readonly ThemePack[];")
    L.append("")
    L.append("export const builtinThemeIds: readonly string[] = builtinThemes.map((t) => t.id);")
    L.append("")
    # accent 受控调色板（P2 参数化自定义；用户不可自由输入色值）
    accents_path = THEMES_DIR / "accent-presets.json"
    L.append("/** 受控 accent 调色板（themes/accent-presets.json）：全部候选已过「择优文字 ≥ 4.5:1」。 */")
    if accents_path.exists():
        presets = json.loads(accents_path.read_text(encoding="utf-8")).get("presets", [])
        L.append("export const accentPresets = ")
        L.append(json.dumps(presets, ensure_ascii=False, indent=2) + " as const;")
    else:
        L.append("export const accentPresets = [] as const;")
    return "\n".join(L) + "\n"


# ── index.html 首帧主题 boot 块（ADR-274 §4.3）───────────────────────────────

BOOT_BEGIN = "      /* \u2550\u2550\u2550 theme-boot:BEGIN\uff08tools/gen_tokens.py \u81ea\u52a8\u751f\u6210\uff0c\u52ff\u624b\u6539\uff09\u2550\u2550\u2550 */"
BOOT_END = "      /* \u2550\u2550\u2550 theme-boot:END \u2550\u2550\u2550 */"

BOOT_BODY = r"""
      /**
       * 首帧主题应用（ADR-274 §4.3）：读上次解析快照 → 写 :root 变量 → 定 data-theme。
       * 只做「读 localStorage + 写变量」，不解析主题包、不构建对象树（L1-009）。
       * 快照缺失/非法时静默跳过，由上方内联令牌块（默认主题）兜底，绝不阻塞渲染。
       *
       * ADR-385 宿主深浅色：原生壳会把系统 colorScheme 写入
       * `window.__LOY_HOST_COLOR_SCHEME__`（手写首帧脚本先于本块执行）。
       * 若用户偏好 system 且快照 mode 与宿主不一致，**跳过旧快照**，
       * 保留手写脚本已落的 data-theme，避免「先暗后亮」闪一帧。
       */
      (function () {
        try {
          var raw = window.localStorage && localStorage.getItem('loy.theme.snapshot');
          if (!raw) return;
          var snap = JSON.parse(raw);
          if (!snap || !snap.vars) return;
          var pref = null;
          try {
            var sel = window.localStorage && localStorage.getItem('loy.theme.v2');
            if (sel) {
              var parsed = JSON.parse(sel);
              if (parsed && parsed.mode) pref = parsed.mode;
            }
          } catch (e1) { /* 坏数据：回落旧键 */ }
          if (!pref) pref = window.localStorage && localStorage.getItem('loy_web_theme_mode');
          var hostScheme = window.__LOY_HOST_COLOR_SCHEME__;
          if (pref === 'system' && (hostScheme === 'light' || hostScheme === 'dark') &&
              snap.mode !== hostScheme) {
            return; // 旧快照与宿主深浅色不一致：交给手写脚本的首帧结果
          }
          var css = ':root{';
          for (var k in snap.vars) {
            if (!Object.prototype.hasOwnProperty.call(snap.vars, k)) continue;
            if (!/^--loy-[a-z0-9-]+$/.test(k)) continue;
            var v = String(snap.vars[k]);
            if (/[;{}<>\\]/.test(v)) continue;
            css += k + ':' + v + ';';
          }
          css += '}';
          var st = document.createElement('style');
          st.id = 'loy-theme-vars';
          st.textContent = css;
          document.head.appendChild(st);
          if (snap.mode === 'light' || snap.mode === 'dark') {
            document.documentElement.setAttribute('data-theme', snap.mode);
          }
        } catch (e) {
          /* 首帧主题失败不阻塞渲染 */
        }
      })();
"""

BOOT_SCRIPT_OPEN = "    <script>\n"
BOOT_SCRIPT_CLOSE = "\n    </script>\n"


def gen_boot_block() -> str:
    return BOOT_BEGIN + BOOT_BODY + BOOT_END


def apply_boot_to_html(path: Path) -> str:
    """写入/更新首帧 boot 块；标记缺失时在 </head> 前植入 <script> 容器。"""
    src = path.read_text(encoding="utf-8")
    block = gen_boot_block()
    if BOOT_BEGIN in src and BOOT_END in src:
        pattern = re.compile(re.escape(BOOT_BEGIN) + r".*?" + re.escape(BOOT_END), re.DOTALL)
        return pattern.sub(lambda _: block, src, count=1)
    head_close = src.find("  </head>")
    if head_close < 0:
        head_close = src.find("</head>")
    if head_close < 0:
        raise RuntimeError(f"{path.name} 找不到 </head>，无法植入 theme-boot 块")
    container = BOOT_SCRIPT_OPEN + block + BOOT_SCRIPT_CLOSE
    return src[:head_close] + container + src[head_close:]


# ── Kotlin 内置主题包（ADR-274 P1-Android）────────────────────────────────

def gen_kt_themes() -> str:
    """主题包 → Kotlin 数据（与 TS builtinThemes 同源：同 JSON、稀疏覆盖、逐值不改写）。

    只生成**数据**，解析在 core/ui `ThemeRegistry`（纯函数，可 JVM 单测）。
    阴影与字体族档不进入 Android（阴影走 elevation 模型、字体档 PENDING，见 ADR-274 §9.7）。
    """
    L: list[str] = []
    L.append("package com.loyshowdown.core.ui.theme")
    L.append("")
    L.append("import androidx.compose.ui.graphics.Color")
    L.append("")
    L.append("/**")
    L.append(" * 内置主题包（Android 消费产物）。")
    L.append(" *")
    L.append(" * ⚠️ 本文件由 tools/gen_tokens.py 从 packages/design-tokens/themes 目录下的 theme.json 生成，禁止手改；")
    L.append(" * 改主题 → 改 themes/ 源文件 → 重跑生成器（ADR-274 / L1-008）。")
    L.append(" * 颜色为**稀疏覆盖**（只含与 Tokens 基底不同的键），解析见 ThemeRegistry.resolve。")
    L.append(" */")
    L.append("object BuiltinThemes {")
    L.append("    val all: List<ThemePackData> = listOf(")
    for f in sorted(THEMES_DIR.glob("*.theme.json")):
        with open(f, encoding="utf-8") as fh:
            pack = json.load(fh)
        name = pack.get("name", {})
        zh = name.get("zh-CN", pack["id"])
        en = name.get("en", zh)
        visual = pack.get("visual", {}) or {}
        radius = visual.get("radiusScale", 1.0)
        motion = visual.get("motionScale", 1.0)
        L.append("        ThemePackData(")
        L.append(f"            id = {json.dumps(pack['id'], ensure_ascii=False)},")
        L.append(f"            nameZh = {json.dumps(zh, ensure_ascii=False)},")
        L.append(f"            nameEn = {json.dumps(en, ensure_ascii=False)},")
        for mode, is_dark in (("light", False), ("dark", True)):
            colors = (pack.get("modes", {}).get(mode, {}) or {}).get("colors", {}) or {}
            prop = "darkColors" if is_dark else "lightColors"
            if not colors:
                L.append(f"            {prop} = emptyMap(),")
                continue
            L.append(f"            {prop} = mapOf(")
            for key, value in colors.items():
                L.append(f'                "{key}" to Color({kotlin_color(value)}),')
            L.append("            ),")
        L.append(f"            radiusScale = {radius}f,")
        L.append(f"            motionScale = {motion}f,")
        L.append(f"            fontFamily = {json.dumps(visual.get('fontFamily', 'harmony'), ensure_ascii=False)},")
        L.append("        ),")
    L.append("    )")
    L.append("")
    L.append("    val byId: Map<String, ThemePackData> = all.associateBy { it.id }")
    L.append("")
    L.append("    /** 默认主题（与 tokens.json 逐键一致 ⇒ 升级零视觉变化）。 */")
    L.append('    val Default: ThemePackData = byId["builtin.mist"] ?: all.first()')
    L.append("")
    L.append("    /** 允许出现在主题包里的颜色键（= tokens.json colors 的 JSON 键，28 个）。 */")
    L.append("    val validColorKeys: Set<String> = setOf(")
    keys = [k for k, _c, _t in CSS_MAP if k in json.load(open(TOKENS_JSON, encoding="utf-8"))["colors"]]
    for i in range(0, len(keys), 6):
        L.append("        " + ", ".join(f'"{k}"' for k in keys[i:i + 6]) + ",")
    L.append("    )")
    L.append("")
    L.append("    /** 允许出现在主题包里的阴影键（= tokens.json shadows）。 */")
    L.append("    val validShadowKeys: Set<String> = setOf(")
    sk = list(json.load(open(TOKENS_JSON, encoding="utf-8"))["shadows"].keys())
    for i in range(0, len(sk), 6):
        L.append("        " + ", ".join(f'"{k}"' for k in sk[i:i + 6]) + ",")
    L.append("    )")
    L.append("}")
    return "\n".join(L) + "\n"


# ── Kotlin（Android Tokens.kt）─────────────────────────────────────────────

def gen_kt() -> str:
    tokens = load_tokens()
    L: list[str] = []
    L.append("package com.loyshowdown.core.ui.theme")
    L.append("")
    L.append("import androidx.compose.ui.graphics.Color")
    L.append("import androidx.compose.ui.unit.dp")
    L.append("import androidx.compose.ui.unit.Dp")
    L.append("import androidx.compose.ui.unit.sp")
    L.append("import androidx.compose.ui.unit.TextUnit")
    L.append("")
    L.append("/**")
    L.append(" * 设计令牌（Design Tokens）—— Android (Compose) 消费产物。")
    L.append(" *")
    L.append(f" * \u26a0\ufe0f 本文件由 tools/gen_tokens.py 从 packages/design-tokens/tokens.json (v{tokens['version']}) 自动生成，")
    L.append(" * 禁止手改；改视觉 → 先改 tokens.json → 重跑生成器（ADR-046，L1-007/L1-008）。")
    L.append(" * 3 色约束（60-30-10）沿用；18 系属性色仅限数据可视化/属性标识场景，UI 界面装饰禁止消费。")
    L.append(" */")
    L.append("object Tokens {")
    L.append("")

    # Colors（浅色）
    L.append("    // ── 色彩令牌（tokens.json -> colors，浅色基准）──────────────────")
    L.append("    object Colors {")
    for json_key, _c, _t in CSS_MAP:
        if json_key not in tokens["colors"]:
            continue
        tok = tokens["colors"][json_key]
        L.append(f"        val {pascal(json_key)} = Color({kotlin_color(tok['value'])})"
                 f"{' ' * max(1, 30 - len(pascal(json_key)) - 11)}// {tok.get('description', json_key).split('。')[0]}")
    L.append("    }")
    L.append("")

    # ColorsDark
    L.append("    // ── 暗色令牌（tokens.json -> colorsDark）────────────────────────")
    L.append("    // 与 Colors 逐项对齐；colorsDark 缺键（挂账项）不生成暗常量，消费方沿用浅色。")
    L.append("    object ColorsDark {")
    for json_key, _c, _t in CSS_MAP:
        if json_key not in tokens["colorsDark"]:
            continue
        tok = tokens["colorsDark"][json_key]
        L.append(f"        val {pascal(json_key)} = Color({kotlin_color(tok['value'])})"
                 f"{' ' * max(1, 30 - len(pascal(json_key)) - 11)}// {tok.get('description', json_key).split('。')[0]}")
    L.append("    }")
    L.append("")

    # Type（浅色 + 中文名映射）
    L.append("    // ── 18 系属性色（tokens.json -> colors.type，Flutter typeBrandColors）──")
    L.append("    // ⚠️ 仅限数据可视化/属性标识场景（头像、图表、属性标签），UI 界面装饰禁止消费。")
    L.append("    object Type {")
    for t in TYPE_ORDER:
        v = tokens["colors"]["type"][t]["value"]
        L.append(f"        val {pascal(t)} = Color({kotlin_color(v)}){' ' * max(1, 26 - len(t))}// {TYPE_ZH[t]}")
    L.append("")
    L.append("        /** 英文名 → 中文名映射（权威来源：种子库 types.name_zh，非 tokens.json）。 */")
    L.append("        val zhNames = mapOf(")
    pairs = [f'"{t}" to "{TYPE_ZH[t]}"' for t in TYPE_ORDER]
    for i in range(0, len(pairs), 4):
        L.append("            " + ", ".join(pairs[i:i + 4]) + ",")
    L.append("        )")
    L.append("")
    L.append("        /** 全部属性名（英文，遍历用）。 */")
    L.append("        val allNames: List<String> = listOf(")
    for i in range(0, len(TYPE_ORDER), 6):
        L.append("            " + ", ".join(f'"{t}"' for t in TYPE_ORDER[i:i + 6]) + ",")
    L.append("        )")
    L.append("")
    L.append("        /** 全部属性名（中文，与 allNames 顺序一致）。 */")
    L.append("        val allChineseNames: List<String> = allNames.mapNotNull { zhNames[it] }")
    L.append("")
    L.append("        /** 根据属性英文名返回品牌色；未知属性返回 Normal 兜底。 */")
    L.append("        fun fromName(name: String): Color = when (name.lowercase()) {")
    for i in range(0, len(TYPE_ORDER), 4):
        branches = " ".join(f'"{t}" -> {pascal(t)};' for t in TYPE_ORDER[i:i + 4])
        L.append("            " + branches)
    L.append("            else -> Normal")
    L.append("        }")
    L.append("    }")
    L.append("")

    # TypeDark
    L.append("    // ── 18 系属性色暗色版（tokens.json -> colorsDark.type，提亮 L+12-15%）──")
    L.append("    // 暗色属性标识消费方经 Tokens.TypeDark 取值（浅色侧仍走 Tokens.Type）。")
    L.append("    object TypeDark {")
    for t in TYPE_ORDER:
        v = tokens["colorsDark"]["type"][t]["value"]
        L.append(f"        val {pascal(t)} = Color({kotlin_color(v)}){' ' * max(1, 26 - len(t))}// {TYPE_ZH[t]}")
    L.append("    }")
    L.append("")

    # Spacing / Radius
    for gname, header, keyfmt in [
        ("spacing", "间距令牌（tokens.json -> spacing，单位 dp）", lambda k: pascal(k)),
        ("borderRadius", "圆角令牌（tokens.json -> borderRadius，单位 dp）", lambda k: pascal(k)),
    ]:
        g = tokens[gname]
        L.append(f"    // ── {header} ──────────────────────")
        L.append(f"    object {pascal(gname) if gname != 'borderRadius' else 'Radius'} {{")
        for k, tok in g.items():
            L.append(f"        val {keyfmt(k)}: Dp = {tok['value']}.dp")
        L.append("    }")
        L.append("")

    # Text
    ty = tokens["typography"]
    L.append("    // ── 文字令牌（tokens.json -> typography，字号单位 sp）──────────────")
    L.append("    object Text {")
    L.append("        // 权威字体回退链（tokens.json typography.fontFamily）；")
    L.append("        // 实际挂载见 Theme.kt HarmonyFontFamily（res/font 三个 ttf 随包分发）。")
    L.append(f"        const val FontFamily: String = \"{ty['fontFamily']['value']}\"")
    for k, tok in ty.items():
        # letterSpacing 为标量组（非 fontSize 形状），见下方 LetterSpacing 子对象
        if k in ("fontFamily", "letterSpacing"):
            continue
        p = pascal(k)
        v = tok["value"]
        L.append(f"        val {p}Size: TextUnit = {v['fontSize']}.sp")
        L.append(f"        const val {p}Weight: Int = {v['fontWeight']}")
        L.append(f"        const val {p}LineHeight: Float = {v['lineHeight']}f")
    if isinstance(ty.get("letterSpacing"), dict):
        # 字距令牌（2026-10-28 B5：收编 Compose letterSpacing 字面量为单一真相源）
        L.append("        // ── 字距令牌（tokens.json typography.letterSpacing，单位 sp）────")
        L.append("        object LetterSpacing {")
        for k, tok in ty["letterSpacing"].items():
            if k == "description":
                continue
            v = float(tok["value"])
            lit = f"({v})" if v < 0 else f"{v}"
            L.append(f"            val {pascal(k)}: TextUnit = {lit}.sp")
        L.append("        }")
    L.append("    }")
    L.append("")

    # Shadows（解析 "x y blur rgba(...)"，x/y/blur 均为数字，rgba 为一个 token）
    L.append("    // ── 阴影令牌（tokens.json -> shadows，解析为 offset/blur/alpha）────")
    L.append("    object Shadows {")
    for k, tok in tokens["shadows"].items():
        parts = tok["value"].split()
        nums = [p for p in parts if not p.startswith("rgba")]
        if len(nums) != 3:
            raise ValueError(f"阴影值无法解析为 x y blur：{tok['value']}")
        ox, oy, blur = (int(float(n.rstrip("px"))) for n in nums)
        alpha = float(RGBA_RE.match(parts[-1].replace(" ", "")).group(4))
        p = pascal(k)
        # 兼容旧手写层命名：x=0 或 x=y 时保留单一 {P}Offset；一律增发 OffsetX/OffsetY
        if ox == oy:
            L.append(f"        val {p}Offset: Dp = {ox}.dp")
        elif ox == 0:
            L.append(f"        val {p}Offset: Dp = {oy}.dp")
        L.append(f"        val {p}OffsetX: Dp = {ox}.dp")
        L.append(f"        val {p}OffsetY: Dp = {oy}.dp")
        L.append(f"        val {p}Blur: Dp = {blur}.dp")
        L.append(f"        const val {p}Alpha: Float = {alpha}f")
        L.append(f"        val {p}Color: Color = Color(0xFF000000)")
    L.append("    }")
    L.append("")

    # Card（平台派生档，非 tokens.json 直接键）
    L.append("    // ── 卡片抬升（自 shadows.card 派生的 Compose elevation 档，非 tokens.json 直接键）──")
    L.append("    object Card {")
    L.append("        /** 卡片默认抬升（dp）：浅窄阴影档。 */")
    L.append("        val Elevation: Dp = 2.dp")
    L.append("        /** 卡片按压态抬升（dp）。 */")
    L.append("        val ElevationPressed: Dp = 3.dp")
    L.append("    }")
    L.append("")

    # Anim
    L.append("    // ── 动画令牌（tokens.json -> animation）───────────────────────────")
    L.append("    object Anim {")
    for k, tok in tokens["animation"].items():
        if isinstance(tok, dict) and "value" not in tok:
            # 子组（如 `animation.battle`，ADR-336）：下面单独产出嵌套 object，此处跳过
            continue
        kind = anim_kind(tok)
        if kind == "duration":
            L.append(f"        const val Duration{pascal(k.replace('duration', ''))}Ms = {tok['value']}")
        elif kind == "easing":
            nm = "EasingName" if k == "easing" else "Easing" + pascal(k.replace("easing", ""))
            L.append(f'        const val {nm}: String = "{tok["value"]}"')
        elif kind == "px":
            # Dp 不是编译期常量（const 只允许基本类型/String）→ 用 val
            L.append(f"        val {pascal(k)}: Dp = {tok['value']}.dp")
        else:
            L.append(f"        const val {pascal(k)}: Float = {tok['value']}f")
    L.append("    }")
    # ADR-336：战斗动效子组（animation.battle）→ Kotlin `Anim.Battle`，Android 对战动效消费。
    battle_group = tokens["animation"].get("battle")
    if isinstance(battle_group, dict):
        L.append("")
        L.append("    // ── 战斗动效令牌（tokens.json -> animation.battle，ADR-336）──────")
        L.append("    object Battle {")
        for k, tok in battle_group.items():
            if not isinstance(tok, dict) or "value" not in tok:
                continue
            kind = anim_kind(tok)
            if kind == "duration":
                L.append(f"        const val {pascal(k)}Ms = {tok['value']}")
            elif kind == "easing":
                L.append(f'        const val {pascal(k)}: String = "{tok["value"]}"')
            elif kind == "px":
                L.append(f"        val {pascal(k)}: Dp = {tok['value']}.dp")
            else:
                L.append(f"        const val {pascal(k)}: Float = {tok['value']}f")
        L.append("    }")
    L.append("")

    # Icon / Dimensions / Breakpoints / CardGrid / ListCard / Toolbar（Dp + Int + TextUnit 混合）
    def emit_dim_group(obj_name: str, gname: str, header: str, int_keys: set[str] = frozenset()):
        g = tokens[gname]
        L.append(f"    // ── {header} ──────────────────────")
        L.append(f"    object {obj_name} {{")
        for k, tok in g.items():
            if k == "description":
                continue
            if tok["type"] == "fluidType":
                L.append(f"        // {k} = '{tok['value']}'（cqi 流式字号，Web 专用；Compose 侧按卡宽自行 clamp）")
            elif k in int_keys:
                L.append(f"        const val {pascal(k)}: Int = {tok['value']}")
            elif k.endswith("FontSize"):
                # 2026-11-03 修正：*FontSize 令牌此前被生成为 Dp（如 toolbar.clearBtnFontSize = 14.dp），
                # 消费方传给 fontSize/sp 参数时类型不匹配（TextUnit 期望）。字号一律输出 sp。
                L.append(f"        val {pascal(k)}: TextUnit = {tok['value']}.sp")
            else:
                L.append(f"        val {pascal(k)}: Dp = {tok['value']}.dp")
        L.append("    }")
        L.append("")

    emit_dim_group("Icon", "icon", "图标几何令牌（tokens.json -> icon）")
    emit_dim_group("Dimensions", "dimensions", "组件/布局尺寸令牌（tokens.json -> dimensions）")
    emit_dim_group("Breakpoints", "breakpoints", "响应式断点令牌（tokens.json -> breakpoints）")
    # SectionLabel（tokens.json -> sectionLabel）：字号/字距为 sp 而非 dp，单独生成（v1.6）
    _sl = tokens["sectionLabel"]
    L.append("    // ── 章节标题令牌（tokens.json -> sectionLabel） ──────────────────────")
    L.append("    // 两端共用：Web PanelLabel（1.5px 顶线 + 16 上内距 + 22/600/-0.3）与 Android 消费同组。")
    L.append("    object SectionLabel {")
    L.append(f"        val TopBorderWidth: Dp = {_sl['topBorderWidth']['value']}.dp")
    L.append(f"        val PaddingTop: Dp = {_sl['paddingTop']['value']}.dp")
    L.append(f"        val FontSize: TextUnit = {_sl['fontSize']['value']}.sp")
    L.append(f"        const val FontWeight: Int = {_sl['fontWeight']['value']}")
    L.append(f"        val LetterSpacing: TextUnit = ({_sl['letterSpacing']['value']}).sp")
    L.append("    }")
    L.append("")
    # BrandTitle（tokens.json -> brandTitle）：字号/字距为 sp（v1.6）
    _bt = tokens["brandTitle"]
    L.append("    // ── 品牌主标题令牌（tokens.json -> brandTitle） ──────────────────────")
    L.append("    object BrandTitle {")
    L.append(f"        val FontSize: TextUnit = {_bt['fontSize']['value']}.sp")
    L.append(f"        const val FontWeight: Int = {_bt['fontWeight']['value']}")
    L.append(f"        val LetterSpacing: TextUnit = ({_bt['letterSpacing']['value']}).sp")
    L.append("    }")
    L.append("")
    # ControlDropdown（tokens.json -> controlDropdown）：字号为 sp，其余 Dp（v1.6）
    _cd = tokens["controlDropdown"]
    L.append("    // ── 下拉筛选控件令牌（tokens.json -> controlDropdown） ────────────────")
    L.append("    // 两端共用：Web shared-ui Dropdown trigger 与 Android FilterDropdown 同源。")
    L.append("    object ControlDropdown {")
    for _k in (
        "compactPaddingTop", "compactPaddingBottom", "compactPaddingStart",
        "compactPaddingEnd", "compactRadius", "compactMinWidth",
        "borderWidth", "labelGap",
    ):
        L.append(f"        val {pascal(_k)}: Dp = {_cd[_k]['value']}.dp")
    L.append(f"        val CompactFontSize: TextUnit = {_cd['compactFontSize']['value']}.sp")
    L.append(f"        val LabelFontSize: TextUnit = {_cd['labelFontSize']['value']}.sp")
    L.append("    }")
    L.append("")
    emit_dim_group("CardGrid", "cardGrid", "精灵网格/卡片令牌（tokens.json -> cardGrid）",
                   int_keys={"columnsCompact", "columnsMedium", "columnsExpanded", "columnsWide"})
    emit_dim_group("ListCard", "listCard", "多条件结果列表卡令牌（tokens.json -> listCard）")
    emit_dim_group("Toolbar", "toolbar", "图鉴工具栏按钮令牌（tokens.json -> toolbar）")

    # SpeedTier（颜色组：固定语义色板，不随主题切换；low 档消费方引 Colors.Primary）
    L.append("    // ── 速度线五档分级色（tokens.json -> speedTier，不随主题切换）─────")
    L.append("    object SpeedTier {")
    for k, tok in tokens["speedTier"].items():
        if not isinstance(tok, dict):
            continue
        if k == "low":
            L.append("        // low：跟随主色（消费 Tokens.Colors.Primary 随主题，勿写死独立蓝）")
        else:
            L.append(f"        val {pascal(k)} = Color({kotlin_color(tok['value'])})")
    L.append("    }")
    L.append("")

    # BattleState（战斗语义状态色：双端散落硬编码收敛，固定不随主题切换）
    L.append("    // ── 战斗语义状态色（tokens.json -> battleState，固定不随主题切换）──")
    L.append("    // 双端 Material 系散落硬编码收敛（ADR-046 §五）；跨端分歧项（治疗/能量/麻痹/克制）")
    L.append("    // 挂账未收敛，见 tokens.json battleState 组说明。")
    L.append("    object BattleState {")
    # 键序直接从 tokens.json 读取（此前是硬编码列表：新增 battleState 键会被静默漏生成，
    # v1.16 加 weak/resist 时踩到 —— 改为数据驱动，杜绝同源漂移）
    for k, tok in tokens["battleState"].items():
        if not isinstance(tok, dict):
            continue
        desc = tok.get("description", k).split("：")[0].split("（")[0]
        L.append(f"        val {pascal(k)} = Color({kotlin_color(tok['value'])}){' ' * max(1, 32 - len(k))}// {desc}")
    L.append("    }")
    L.append("")

    # TypeBackground（属性浅色背景：手工移植实色，非可推导合成值）
    L.append("    // ── 属性浅色背景 + 暗色 chip 底（tokens.json -> typeBackground）────")
    L.append("    // 手工移植自 Flutter typeSurfaceColors 的独立实色（非 type 色 8% 叠白推导值）。")
    L.append("    object TypeBackground {")
    for k, tok in tokens["typeBackground"].items():
        if not isinstance(tok, dict):
            continue
        L.append(f"        val {pascal(k)} = Color({kotlin_color(tok['value'])})")
    L.append("    }")
    L.append("")

    # Ranking（排名/奖牌语义色：数据可视化域，对齐 Flutter _medalColors，固定不随主题切换）
    L.append("    // ── 排名/奖牌语义色（tokens.json -> ranking，数据可视化域）──────")
    L.append("    object Ranking {")
    for k, tok in tokens["ranking"].items():
        if not isinstance(tok, dict):
            continue
        L.append(f"        val {pascal(k)} = Color({kotlin_color(tok['value'])})")
    L.append("    }")
    L.append("")

    # Overlay（浮窗域语义色：独立深色视觉语境，固定不随主题切换）
    L.append("    // ── 浮窗域语义色（tokens.json -> overlay，固定不随主题切换）────")
    L.append("    object Overlay {")
    for k, tok in tokens["overlay"].items():
        if not isinstance(tok, dict):
            continue
        L.append(f"        val {pascal(k)} = Color({kotlin_color(tok['value'])})")
    L.append("    }")
    L.append("")

    L.append("}")
    return "\n".join(L) + "\n"


# ── ArkTS（鸿蒙预留）───────────────────────────────────────────────────────

def gen_ets() -> str:
    tokens = load_tokens()
    L: list[str] = []
    L.append("/**")
    L.append(" * Tokens.ets — 鸿蒙 (ArkTS) 消费产物")
    L.append(f" * 由 tools/gen_tokens.py 从 packages/design-tokens/tokens.json (v{tokens['version']}) 生成，禁止手改。")
    L.append(" * 鸿蒙工程落地后随构建复制到 harmony commons/constants/（temp_references 鸿蒙总清单 D3）。")
    L.append(" */")
    L.append("export class Tokens {")
    for json_key, _c, _t in CSS_MAP:
        if json_key not in tokens["colors"]:
            continue
        L.append(f"  static readonly {json_key[0].upper() + json_key[1:]}: string = '{tokens['colors'][json_key]['value']}';")
    L.append("")
    for json_key, _c, _t in CSS_MAP:
        if json_key not in tokens["colorsDark"]:
            continue
        L.append(f"  static readonly Dark{pascal(json_key)}: string = '{tokens['colorsDark'][json_key]['value']}';")
    L.append("")
    for gname in ["spacing", "borderRadius", "icon", "dimensions", "breakpoints"]:
        for k, tok in tokens[gname].items():
            if not isinstance(tok, dict):
                continue  # 组级 description 字符串
            L.append(f"  static readonly {pascal(gname)}_{pascal(k)}: number = {tok['value']};")
    L.append("}")
    return "\n".join(L) + "\n"


# ── 主流程 ──────────────────────────────────────────────────────────────────

def write_if_changed(path: Path, content: str, results: list[str], check: bool) -> None:
    if path.exists() and path.read_text(encoding="utf-8") == content:
        results.append(f"  [ok] {path.relative_to(REPO)}")
        return
    if check:
        results.append(f"  [STALE] {path.relative_to(REPO)}")
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(content)
    results.append(f"  [written] {path.relative_to(REPO)}")


def main() -> int:
    check = "--check" in sys.argv
    if not TOKENS_JSON.exists():
        print(f"找不到真相源 {TOKENS_JSON}", file=sys.stderr)
        return 2
    results: list[str] = []
    stale = False

    write_if_changed(TOKENS_CSS, gen_tokens_css(), results, check)
    write_if_changed(TS_OUT, gen_ts(), results, check)
    write_if_changed(TS_THEMES_OUT, gen_builtin_themes_ts(), results, check)
    write_if_changed(KT_THEMES_OUT, gen_kt_themes(), results, check)
    # 内置主题包原文 → Android assets（另存为副本用；原文与 themes/ 逐字节一致）
    for theme_file in sorted(THEMES_DIR.glob("*.theme.json")):
        write_if_changed(
            KT_THEMES_ASSETS / theme_file.name,
            theme_file.read_text(encoding="utf-8"),
            results,
            check,
        )
    write_if_changed(KT_OUT, gen_kt(), results, check)
    write_if_changed(TOKENS_ETS, gen_ets(), results, check)

    for html in HTML_TARGETS:
        new = apply_boot_to_html(html)
        rel = html.relative_to(REPO)
        if html.read_text(encoding="utf-8") == new:
            results.append(f"  [ok] {rel}（theme-boot 块）")
        elif check:
            results.append(f"  [STALE] {rel}（theme-boot 块）")
        else:
            with open(html, "w", encoding="utf-8", newline="\n") as f:
                f.write(new)
            results.append(f"  [written] {rel}（theme-boot 块）")

    for html in HTML_TARGETS:
        new = apply_to_html(html, check)
        if new is None:
            continue
        rel = html.relative_to(REPO)
        if html.read_text(encoding="utf-8") == new:
            results.append(f"  [ok] {rel}（标记区）")
        elif check:
            results.append(f"  [STALE] {rel}（标记区）")
        else:
            with open(html, "w", encoding="utf-8", newline="\n") as f:
                f.write(new)
            results.append(f"  [written] {rel}（标记区）")

    print("\n".join(results))
    if check and any("[STALE]" in r for r in results):
        print("产物过期：请运行 python tools/gen_tokens.py 后提交。", file=sys.stderr)
        stale = True
    return 1 if stale else 0


if __name__ == "__main__":
    sys.exit(main())
