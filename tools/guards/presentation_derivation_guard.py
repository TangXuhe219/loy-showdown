#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""呈现层推导守卫闸（ADR-351 D5① · P3 Batch D-1 · RM-ARCH-016）。

## 为什么需要

ADR-351 已把显示语义（速度区间文本 / 伤害折算 / HP 拼串 / 占位名单 / 配置推断行 /
军师行）下沉 Rust `PanelSnapshot/v2`（`panel_truth.rs` + `panel_display.rs`），
端上渲染文件只许**排版 / 布局 / 交互**（L1-003 收紧为「呈现层无语义推导」）。
P3 Batch C 已完成消费迁移并删除本地副本；但没有机械拦截点 ⇒ 平行推导会被无声加回
（历史形态：局12 A 档过期占位表、四份伤害折算副本、enemySpeedRange 双份）。
本闸把「渲染层新增语义推导」变成退出非零的谓词。

## 管控范围

- **controlled**（8 个渲染层文件，违规即 FAIL）：
  Windows `desktop-app/src/overlay/{OverlayRoot,InferencePage,BattleHud,SkillPoolWindow}.tsx?`
  + `overlay/hudLayout.ts` + `pages/SettingsPage.tsx`（初版清单写 overlay/SettingsPage.tsx，
  勘察后实际位于 pages/，已校准）；Android `overlay/hud/HudController.kt` +
  `overlay/BattleOverlayWindow.kt`。
- **watch**（2 个登记在案的 B7 薄壳，同样扫描、存量豁免）：`lib/skillNameGuards.ts`、
  `overlay/SkillNameGuards.kt`——不在管控清单，但往壳里**加新规则模式**（第二张占位表、
  新 isPlaceholder* 函数）必须能被拦（ADR-351 B7 收敛路径登记于两文件头）。
- **明确不扫**：`overlay/panelSnapshot.ts`（允许的快照消费视图模块）、
  Rust `core/`（语义的唯一真相源）。

## 禁止模式（六条规则，按 ADR-351 表A/表B 漂移史校准）

| 规则 id | 语义来源 | 形态 |
|---|---|---|
| damage-pct-abs | 表A A4 / 表B B3（四份折算副本史） | 同函数体内 `hpPct` 行参与 `*` `/` 算术且体内出现 `mostLikely` |
| hp-max-arithmetic | 表A A4 / 表B B3 | 行内 `*`/`/` 的操作数是 hpMax/maxHp 族 token（含 `/ side.hpMax`、`/ myHpMax` 接收者/局部变量形态） |
| speed-range-text | 表A A7 / 表B B2（双份 enemySpeedRange 史） | `enemyObsMin/Max`、`enemyTheoryMin/Max` 参与字符串拼接（行含 `~` 或模板 `${`） |
| placeholder-set | 表A A5 / 表B B7（A 档过期占位表史） | `new Set(`/`setOf(`/`listOf(` 锚行起 15 行窗口内含 撞击/聚能/赋予效果用技能/文本待补充/？？？ 任一 |
| frozen-hp-concat | 表B B5 | `层冻结` 参与拼串（行含 `${` 或 `+`） |
| derivation-fn-def | 表A A7/A13、表B B2/B3/B5/B7 通用 | 新定义函数名含 damageRange/speedRange/hpLine/frozenLayers/isPlaceholder 词干（import/注释行除外） |

## allowlist（tools/guards/presentation_derivation_allowlist.json）

现存合法命中逐条登记（file + rule + function 或 line_contains + reason）。
命中豁免条件 = 文件相同 ∧ 规则相同（或 `*`）∧（函数名匹配 或 行内容包含 line_contains）。
**注释行与含「ADR-351」的墓碑行一律跳过**（迁移说明常含被删符号名）。
更新走 `--update-allowlist`（显式收录，自动条目 reason 标注待人工补写），默认只读。

## 用法

  python -I tools/guards/presentation_derivation_guard.py --check            # 只读扫描（默认动作）
  python -I tools/guards/presentation_derivation_guard.py --update-allowlist # 收录当前命中（须补 reason）

退出码：0 = 通过；2 = 违规（新推导 / 管控文件缺失 / allowlist 损坏）；1 = 用法或内部错误。
自测：python tools/guards/presentation_derivation_guard_selftest.py
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_ALLOWLIST = Path(__file__).resolve().parent / "presentation_derivation_allowlist.json"

TAG = "[presentation-guard]"

# ── 管控范围（渲染层；改名/删除须同步本清单——缺失即 FAIL，防检测面静默缩水）──
CONTROLLED_FILES = [
    "desktop/web/packages/desktop-app/src/overlay/OverlayRoot.tsx",
    "desktop/web/packages/desktop-app/src/overlay/InferencePage.tsx",
    "desktop/web/packages/desktop-app/src/overlay/BattleHud.tsx",
    "desktop/web/packages/desktop-app/src/overlay/hudLayout.ts",
    "desktop/web/packages/desktop-app/src/overlay/SkillPoolWindow.tsx",
    # 初版清单写 overlay/SettingsPage.tsx；勘察实际位于 pages/（2026-11-17 校准）
    "desktop/web/packages/desktop-app/src/pages/SettingsPage.tsx",
    "android/app/src/main/kotlin/com/loyshowdown/app/overlay/hud/HudController.kt",
    "android/app/src/main/kotlin/com/loyshowdown/app/overlay/BattleOverlayWindow.kt",
]
# 登记在案的 B7 薄壳：扫描同样六条规则，存量豁免走 allowlist（ADR-351 P3 Batch B）。
WATCH_FILES = [
    "desktop/web/packages/desktop-app/src/lib/skillNameGuards.ts",
    "android/app/src/main/kotlin/com/loyshowdown/app/overlay/SkillNameGuards.kt",
]
SCOPED_FILES = CONTROLLED_FILES + WATCH_FILES

TOMBSTONE_MARK = "ADR-351"  # 含此标记的行 = 迁移墓碑/说明，一律跳过

# ── 规则正则 ──────────────────────────────────────────────────────────────
RE_HPPCT_LINE = re.compile(r"\bhpPct\b")            # code 视图（字符串已抹除）
RE_MOST_LIKELY = re.compile(r"\bmostLikely\b")
RE_ARITH = re.compile(r"[*/]")
RE_HPMAX_OPERAND = re.compile(r"[*/]\s*[\w$.]*(?:hpmax|maxhp)\b"
                              r"|[\w$.]*(?:hpmax|maxhp)\b\s*/\s*100\b"
                              r"|100\s*[*/]\s*[\w$.]*(?:hpmax|maxhp)\b", re.I)
RE_SPEED_TOKEN = re.compile(r"\b(?:enemyObsMin|enemyObsMax|enemyTheoryMin|enemyTheoryMax)\b")
RE_CONCAT_MARK = re.compile(r"~|\$\{")
RE_SET_ANCHOR = re.compile(r"\bnew\s+Set\s*\(|\bsetOf\s*\(|\blistOf\s*\(")
RE_PLACEHOLDER_NAME = re.compile(r"撞击|聚能|赋予效果用技能|文本待补充|？？？")
RE_FROZEN_TEXT = re.compile(r"层冻结")
RE_DEF_STEM = re.compile(r"\b(?:damagerange|speedrange|hpline|frozenlayers|isplaceholder)", re.I)
RE_IMPORT_LINE = re.compile(r"^\s*(?:import\b|from\b|package\b)")

# 函数定义行（TS/TSX 与 Kotlin；用于 P5 与函数粒度豁免 / P1a 同函数体判定）
TS_DEF_RES = [
    re.compile(r"^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)"),
    re.compile(r"^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?="
               r"\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)"),
]
KT_DEF_RES = [
    re.compile(r"^\s*(?:(?:private|internal|public|protected|open|override|suspend|inline|operator|infix)\s+)*"
               r"fun\s+([A-Za-z_][\w]*)"),
]


# ---------------------------------------------------------------------------
# 源码净化：跨行状态机产出两个视图（行数与原文一致）
#   code_view —— 注释与字符串字面量全部抹除（花括号深度 / 定义识别 / P1 算术）
#   text_view —— 只抹注释，保留字符串/模板内容（P2/P3/P4 文本形态）
# ---------------------------------------------------------------------------
def _sanitize(text: str) -> tuple[list[str], list[str]]:
    code, keep = [], []          # keep = text_view（注释抹除、字符串保留）
    cbuf, kbuf = [], []
    state = "code"
    escape = False
    i, n = 0, len(text)
    while i < n:
        c = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if c == "\n":
            for buf in (cbuf, kbuf):
                buf.append("\n")
            code.append("".join(cbuf)); cbuf = []
            keep.append("".join(kbuf)); kbuf = []
            if state == "line_comment":
                state = "code"
            i += 1
            continue
        if state == "code":
            if c == "/" and nxt == "/":
                state = "line_comment"
                cbuf.append("  "); kbuf.append("  "); i += 2; continue
            if c == "/" and nxt == "*":
                state = "block_comment"
                cbuf.append("  "); kbuf.append("  "); i += 2; continue
            if c in ("'", '"', "`"):
                state = {"'": "sq", '"': "dq", "`": "tpl"}[c]
                escape = False
                cbuf.append(" "); kbuf.append(c); i += 1; continue
            cbuf.append(c); kbuf.append(c); i += 1; continue
        if state == "line_comment":
            cbuf.append(" "); kbuf.append(" "); i += 1; continue
        if state == "block_comment":
            if c == "*" and nxt == "/":
                cbuf.append("  "); kbuf.append("  "); state = "code"; i += 2; continue
            cbuf.append(" "); kbuf.append(" "); i += 1; continue
        # 字符串内部：code_view 抹除（模板内 ${...} 视为自平衡，整段抹除不影响深度）
        if escape:
            escape = False
        elif c == "\\":
            escape = True
        elif (state == "sq" and c == "'") or (state == "dq" and c == '"') or (state == "tpl" and c == "`"):
            state = "code"
            cbuf.append(" "); kbuf.append(c); i += 1; continue
        cbuf.append(" "); kbuf.append(c); i += 1; continue
    if cbuf or kbuf:
        code.append("".join(cbuf)); keep.append("".join(kbuf))
    if not code:
        code, keep = [""], [""]
    return code, keep


def _function_map(code_lines: list[str], def_res: list[re.Pattern]) -> list[str | None]:
    """每行的最内层活跃函数名（花括号深度启发式；够用于豁免匹配与同函数体判定）。

    已知偏差（接受）：Kotlin 多行头局部 fun 与跨行箭头函数的归层可能失准——
    仅影响 fn 归属展示与函数粒度豁免的匹配精度，不影响命中检测本身；
    表达式体（`fun f() = expr` / `const f = x => x`，行含 `=` 且无 `{`）不入栈。
    """
    result: list[str | None] = [None] * len(code_lines)
    stack: list[tuple[str, int]] = []  # (name, 定义行结束时的深度)
    depth = 0
    for idx, ln in enumerate(code_lines):
        delta = ln.count("{") - ln.count("}")
        defined: str | None = None
        if not RE_IMPORT_LINE.match(ln):
            for dr in def_res:
                m = dr.match(ln)
                if m:
                    defined = m.group(1)
                    break
        if defined and not ("=" in ln and "{" not in ln):
            stack.append((defined, depth + delta))
        elif defined:
            defined = None  # 表达式体：不作用域化后续行
        depth += delta
        while stack and depth < stack[-1][1]:
            stack.pop()
        if stack:
            result[idx] = stack[-1][0]
        if defined:  # 表达式体定义行自身归它自己（P5 豁免用）
            result[idx] = defined
    return result


def _function_body(code_lines: list[str], fn_map: list[str | None], idx: int) -> list[str]:
    """与 idx 行同函数体（同名最内层函数）的 code 行集合。"""
    fn = fn_map[idx]
    if fn is None:
        return [code_lines[idx]]
    return [ln for j, ln in enumerate(code_lines) if fn_map[j] == fn]


class Hit(dict):
    """一次规则命中（dict 便于 json 序列化）。"""

    def __init__(self, file: str, line: int, rule: str, snippet: str, function: str | None):
        super().__init__(file=file, line=line, rule=rule,
                         snippet=snippet.strip()[:120], function=function)


def scan_file(root: Path, rel: str) -> tuple[list[Hit], list[str]]:
    """返回 (命中清单, 异常清单)。"""
    path = root / rel
    hits: list[Hit] = []
    notes: list[str] = []
    try:
        raw = path.read_text(encoding="utf-8", errors="replace")
    except OSError as e:
        return [], [f"{rel}: 读取失败 {e}"]
    raw_lines = raw.splitlines()
    code_view, text_view = _sanitize(raw)
    def_res = KT_DEF_RES if rel.endswith(".kt") else TS_DEF_RES
    fn_map = _function_map(code_view, def_res)

    for idx in range(len(raw_lines)):
        raw_ln, code_ln, text_ln = raw_lines[idx], code_view[idx], text_view[idx]
        line_no = idx + 1
        # 墓碑/注释/空行跳过：含 ADR-351 的行、text_view 全空白行（纯注释/纯空行）
        if TOMBSTONE_MARK in raw_ln or not text_ln.strip():
            continue
        is_import = bool(RE_IMPORT_LINE.match(code_ln))

        # P1b/c/d hp-max-arithmetic：算术操作数是 hpMax/maxHp 族 token
        if RE_ARITH.search(code_ln) and RE_HPMAX_OPERAND.search(code_ln):
            hits.append(Hit(rel, line_no, "hp-max-arithmetic", raw_ln, fn_map[idx]))
            continue

        # P1a damage-pct-abs：hpPct 行有算术，且同函数体出现 mostLikely
        if (not is_import and RE_HPPCT_LINE.search(code_ln) and RE_ARITH.search(code_ln)
                and any(RE_MOST_LIKELY.search(b) for b in _function_body(code_view, fn_map, idx))):
            hits.append(Hit(rel, line_no, "damage-pct-abs", raw_ln, fn_map[idx]))
            continue

        # P2 speed-range-text：obs/theory token 参与区间拼串
        if RE_SPEED_TOKEN.search(text_ln) and RE_CONCAT_MARK.search(text_ln):
            hits.append(Hit(rel, line_no, "speed-range-text", raw_ln, fn_map[idx]))
            continue

        # P3 placeholder-set：Set/setOf/listOf 锚行起窗口内含占位名
        if RE_SET_ANCHOR.search(text_ln):
            window = text_view[idx: idx + 15]
            if any(RE_PLACEHOLDER_NAME.search(w) for w in window):
                hits.append(Hit(rel, line_no, "placeholder-set", raw_ln, fn_map[idx]))
                continue

        # P4 frozen-hp-concat：`层冻结` 参与拼串
        if RE_FROZEN_TEXT.search(text_ln) and RE_CONCAT_MARK.search(text_ln):
            hits.append(Hit(rel, line_no, "frozen-hp-concat", raw_ln, fn_map[idx]))
            continue

        # P5 derivation-fn-def：新定义推导函数名（import 行除外）
        if not is_import:
            for dr in def_res:
                m = dr.match(code_ln)
                if m and RE_DEF_STEM.search(m.group(1)):
                    hits.append(Hit(rel, line_no, "derivation-fn-def", raw_ln, fn_map[idx]))
                    break
    return hits, notes


# ---------------------------------------------------------------------------
# allowlist
# ---------------------------------------------------------------------------
def _validate_entry(entry: dict, idx: int) -> list[str]:
    errs = []
    if not isinstance(entry, dict):
        return [f"entries[{idx}] 不是对象"]
    if not entry.get("file"):
        errs.append(f"entries[{idx}] 缺 file")
    if not entry.get("rule"):
        errs.append(f"entries[{idx}] 缺 rule")
    if not ("function" in entry or "line_contains" in entry):
        errs.append(f"entries[{idx}] 须给出 function 或 line_contains 之一（禁止整文件无差别豁免）")
    if not entry.get("reason"):
        errs.append(f"entries[{idx}] 缺 reason（逐条必须写原因）")
    known = {"*", "damage-pct-abs", "hp-max-arithmetic", "speed-range-text",
             "placeholder-set", "frozen-hp-concat", "derivation-fn-def"}
    if entry.get("rule") and entry["rule"] not in known:
        errs.append(f"entries[{idx}] 未知 rule: {entry['rule']}")
    if entry.get("file") and entry["file"] not in SCOPED_FILES:
        errs.append(f"entries[{idx}] file 不在管控/观察清单内: {entry['file']}")
    return errs


def load_allowlist(path: Path) -> tuple[list[dict], list[str]]:
    if not path.exists():
        return [], [f"allowlist 缺失 {path} -- 先跑: python -I tools/guards/presentation_derivation_guard.py --update-allowlist"]
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as e:
        return [], [f"allowlist 解析失败 {path}: {e}"]
    entries = data.get("entries", [])
    errs: list[str] = []
    if not isinstance(entries, list):
        return [], ["allowlist entries 不是数组"]
    for i, entry in enumerate(entries):
        errs.extend(_validate_entry(entry, i))
    return entries, errs


def is_exempt(hit: Hit, entries: list[dict]) -> bool:
    for e in entries:
        if e.get("file") != hit["file"]:
            continue
        if e.get("rule") not in ("*", hit["rule"]):
            continue
        if "function" in e and e["function"] == hit["function"]:
            return True
        if "line_contains" in e and e["line_contains"] and e["line_contains"] in hit["snippet"]:
            return True
    return False


def run_gate(root: Path, allowlist: Path) -> tuple[int, list[str]]:
    lines: list[str] = []
    entries, load_errs = load_allowlist(allowlist)
    if load_errs:
        for e in load_errs:
            lines.append(f"{TAG} FAIL {e}")
        return 2, lines

    failed = False
    missing = [f for f in SCOPED_FILES if not (root / f).is_file()]
    if missing:
        failed = True
        lines.append(f"{TAG} FAIL 管控/观察文件缺失（改名/删除须同步本闸清单，防检测面静默缩水）：")
        lines.extend(f"    - {m}" for m in missing)

    total_hits = new_hits = 0
    violation_lines: list[str] = []
    for rel in SCOPED_FILES:
        hits, notes = scan_file(root, rel)
        for note in notes:
            lines.append(f"{TAG} WARN {note}")
        for h in hits:
            total_hits += 1
            if not is_exempt(h, entries):
                new_hits += 1
                violation_lines.append(f"    {h['file']}:{h['line']}  [{h['rule']}]  fn={h['function'] or '-'}")
                violation_lines.append(f"      {h['snippet']}")

    exempt = total_hits - new_hits
    if new_hits:
        failed = True
        lines.append(f"{TAG} FAIL 呈现层新增语义推导 {new_hits} 处（ADR-351：显示语义已下沉 Rust PanelSnapshot，渲染层只排版）：")
        lines.extend(violation_lines)
        lines.append(
            f"{TAG} 处置：语义推导下沉 PanelSnapshot（ADR-351，改 core/protocol-wire panel_truth/panel_display）；"
            f"确属排版/布局误报 ⇒ 把该命中登记进 {allowlist.name} 并注明原因（--update-allowlist + 补 reason）。")
    else:
        lines.append(f"{TAG} 渲染层扫描: OK（{len(CONTROLLED_FILES)} 管控 + {len(WATCH_FILES)} 观察文件；"
                     f"命中 {total_hits} 处全部在 allowlist 内，新命中 0）")
    if exempt:
        lines.append(f"{TAG} INFO allowlist 豁免 {exempt} 处存量合法命中")
    return (2 if failed else 0), lines


def update_allowlist(root: Path, allowlist: Path) -> tuple[int, list[str]]:
    lines: list[str] = []
    entries, load_errs = load_allowlist(allowlist)
    hard_errs = [e for e in load_errs if "缺失" not in e and "解析失败" not in e]
    if hard_errs:
        for e in hard_errs:
            lines.append(f"{TAG} FAIL {e}")
        return 2, lines
    if load_errs:
        lines.append(f"{TAG} WARN {load_errs[0]}（将新建）")

    added = 0
    for rel in SCOPED_FILES:
        hits, _ = scan_file(root, rel)
        for h in hits:
            if is_exempt(h, entries):
                continue
            entry: dict = {"file": h["file"], "rule": h["rule"],
                           "reason": "AUTO: --update-allowlist 收录，请补人工原因（为何属于排版/布局/登记薄壳）"}
            if h["rule"] == "derivation-fn-def" and h["snippet"]:
                # P5 命中取定义名做函数粒度豁免
                m = re.search(r"\b(?:function|fun|const|let|var)\s+([A-Za-z_$][\w$]*)", h["snippet"])
                if m:
                    entry["function"] = m.group(1)
                else:
                    entry["line_contains"] = h["snippet"][:60]
            else:
                entry["line_contains"] = h["snippet"][:60]
            entries.append(entry)
            added += 1
            lines.append(f"{TAG} + {h['file']}:{h['line']} [{h['rule']}] -> 待补 reason")

    payload = {
        "version": 1,
        "updated": date.today().isoformat(),
        "note": ("呈现层推导守卫闸（tools/guards/presentation_derivation_guard.py · ADR-351 D5①）存量豁免登记。"
                 "每条必须写 reason；AUTO 条目须补人工原因。新命中默认 FAIL，确属排版/布局才允许登记。"),
        "entries": entries,
    }
    allowlist.parent.mkdir(parents=True, exist_ok=True)
    allowlist.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
                         encoding="utf-8", newline="\n")
    lines.append(f"{TAG} allowlist 已写入 {allowlist}（新增 {added} 条，共 {len(entries)} 条）")
    return 0, lines


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="呈现层推导守卫闸（ADR-351 D5①：渲染层禁止新增语义推导）")
    ap.add_argument("--check", action="store_true", help="只读扫描（默认动作）")
    ap.add_argument("--update-allowlist", action="store_true", help="把当前命中显式收录进 allowlist")
    ap.add_argument("--root", default=None, help="仓库根（默认：脚本所在仓库）")
    ap.add_argument("--allowlist", default=None, help="allowlist 路径（默认：tools/guards/presentation_derivation_allowlist.json）")
    args = ap.parse_args(argv)

    if args.check and args.update_allowlist:
        print(f"{TAG} --check / --update-allowlist 只能选一个", file=sys.stderr)
        return 1

    root = Path(args.root).resolve() if args.root else ROOT
    allowlist = Path(args.allowlist).resolve() if args.allowlist else DEFAULT_ALLOWLIST
    try:  # Windows 控制台默认 GBK，中文/箭头输出会炸；统一 UTF-8（与 git_auto_commit.ps1 的解码端一致）
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except AttributeError:  # pragma: no cover - py<3.7
        pass
    if args.update_allowlist:
        rc, lines = update_allowlist(root, allowlist)
    else:
        rc, lines = run_gate(root, allowlist)
    print("\n".join(lines))
    if rc == 0:
        print(f"{TAG} --check OK" if not args.update_allowlist else f"{TAG} done")
    return rc


if __name__ == "__main__":
    raise SystemExit(main())
