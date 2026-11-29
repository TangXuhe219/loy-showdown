#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""React hook 顺序检测器（React #310 类缺陷回归门 · ADR-061）。

静态扫描 desktop/web/packages/{web-app,desktop-app,shared-ui}/src 下的 TS/TSX，
抓「**同一个组件/自定义 hook 内，在 guaranteed early-return 之后又声明 hook**」——
这是 React 不变式 #310「Rendered more hooks than during the previous render」的根因：
早退分支下 hook 数少、正常分支下 hook 数多，同一实例两次渲染 hook 数不等即抛错，
被路由级 ErrorBoundary 接住 → 整页「页面出错了，请重载重试」。

    python tools/kb/check_react_hook_order.py             # 扫描 + 打印结果
    python tools/kb/check_react_hook_order.py --check      # 回归门：有命中则退出码 1（无命中静默）
    python tools/kb/check_react_hook_order.py --self-test  # 用内置正/反用例自检检测器本身
    git show HEAD:path/to/File.tsx | python tools/kb/check_react_hook_order.py -   # 扫 stdin（历史版本取证）

**基线恒为 0**（全仓当前零命中，见 ADR-061 落地记录）：本门不禁旧、只禁新增，
命中即必须修——不是加白名单。检测口径不准 → 修本脚本，禁止手改结论。

检测口径（v1，静态文本 + 括号配平，不做类型推导 / 不做完整 CFG）：
  1. 以 `function Name(...) {` 与「以 `=> {` 结尾的箭头函数体」为候选容器（函数体起点）；
  2. 函数体顶层（深度 1）逐语句扫描：`if` 语句块内含 `return` → 记为该容器的早退点；
  3. 早退点之后，函数体顶层再出现 `useXxx(` 形态的 hook 调用 → 命中（每个容器报首个命中）。
  一个容器只报一次（首个命中），避免同一根因刷屏。

已知边界（v1）：
  - 只做括号配平与正则，不解析 JSX 表达式内的语句；hook 写在 `{cond ? useX() : null}`
    这类表达式内不识别（React 本身也不允许，属 eslint 管辖）；
  - `/* */` 块注释内的花括号会干扰配平（本仓源码未触发，命中可疑时先人工确认）；
  - 三元/短路内的 `return` 不计早退（口径：只有 `if` 语句块被视为 guaranteed early-return）；
  - 本门是**补充**而非 eslint-plugin-react-hooks 的替代：工作区当前无 eslint（web-app
    `lint` 仅 `tsc --noEmit`），本门用于把该类缺陷钉在 0；接入 eslint 后本门可降级为双保险。

✅ 符合 L1-016（隔离变化点·收敛不变量）、L2-004（可脱离平台独立验证）、L3-001（自动化验证）；
   工具脚本层，仅读源码（L1-013 不涉及 IO 越界）
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
PACKAGES = [
    ("web-app", Path("desktop/web/packages/web-app/src")),
    ("desktop-app", Path("desktop/web/packages/desktop-app/src")),
    ("shared-ui", Path("desktop/web/packages/shared-ui/src")),
]

HOOK_RE = re.compile(r"(?<![\w.])use[A-Z]\w*\s*\(")
DECL_RE = re.compile(r"(export\s+)?(default\s+)?(async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(")
ARROW_RE = re.compile(r"=>\s*\{\s*$")


def strip_line(code: str) -> str:
    """去行注释与字符串字面量（避免字符串里的 `{`/`}` 干扰括号配平）。"""
    code = re.sub(r"//.*$", "", code)
    code = re.sub(r"'(?:[^'\\]|\\.)*'", "''", code)
    code = re.sub(r'"(?:[^"\\]|\\.)*"', '""', code)
    code = re.sub(r"`(?:[^`\\]|\\.)*`", "``", code)
    return code


def brace_delta(code: str) -> int:
    c = strip_line(code)
    return c.count("{") - c.count("}")


def container_starts(lines: list[str]):
    """候选容器起点：(行下标, 展示标签)。覆盖函数声明与箭头函数体。"""
    for i, line in enumerate(lines):
        if DECL_RE.match(line):
            yield i, line.strip()[:70]
        elif ARROW_RE.search(line) and "=>" in line:
            yield i, line.strip()[:70]


def scan_source(text: str):
    """返回 [{start, label, early_return, hook_line, hook, code}]（1-based 行号）。"""
    lines = text.splitlines()
    findings = []
    seen: set[int] = set()
    for start, label in container_starts(lines):
        if start in seen:
            continue
        seen.add(start)
        depth = brace_delta(lines[start])
        if depth <= 0:
            continue  # 单行签名 / 非块体，跳过
        early = None
        i = start + 1
        while i < len(lines):
            raw = lines[i]
            code = strip_line(raw).rstrip()
            if depth == 1:
                stripped = code.strip()
                if early is None and re.match(r"if\s*\(", stripped):
                    # 配平整条 if 语句，块内含 return 才算早退
                    level = 0
                    block = []
                    j = i
                    while j < len(lines):
                        c = strip_line(lines[j])
                        block.append(c)
                        level += c.count("{") - c.count("}")
                        if level <= 0:
                            break
                        j += 1
                    if re.search(r"\breturn\b", "\n".join(block)):
                        early = i + 1
                m = HOOK_RE.search(code)
                if m and early is not None:
                    findings.append(
                        {
                            "start": start + 1,
                            "label": label,
                            "early_return": early,
                            "hook_line": i + 1,
                            "hook": m.group(0),
                            "code": raw.strip()[:100],
                        }
                    )
                    break
            depth += brace_delta(raw)
            i += 1
            if depth <= 0:
                break
    return findings


def iter_files():
    for _pkg, rel in PACKAGES:
        base = REPO / rel
        if not base.is_dir():
            continue
        for p in sorted(base.rglob("*.tsx")) + sorted(base.rglob("*.ts")):
            if "node_modules" in p.parts:
                continue
            yield p


def report(hits_by_file: dict[str, list[dict]]) -> int:
    total = sum(len(v) for v in hits_by_file.values())
    if not total:
        print("hook 顺序检查：0 命中（全仓无「早退之后声明 hook」）")
        return 0
    print(f"hook 顺序检查：{total} 处命中（React #310 类缺陷）\n")
    for f, hits in hits_by_file.items():
        print(f"!! {f}")
        for h in hits:
            print(
                f"     容器@L{h['start']} `{h['label']}`\n"
                f"       早退@L{h['early_return']} → hook@L{h['hook_line']} `{h['hook']}` | {h['code']}"
            )
        print("     修法：hook 上移到早退之前；或按 ADR-061 拆「加载器（空态早退）＋ 视图（数据非空契约）」")
    return total


def self_test() -> int:
    bad = """
const Foo = ({ ready }) => {
  const [a, setA] = useState(false);
  if (!ready) {
    return <div>loading</div>;
  }
  const [b, setB] = useState(1);
  useEffect(() => {}, []);
  return <div>{a}{b}</div>;
};
"""
    good = """
export default function Page() {
  const [team, setTeam] = useState(null);
  useEffect(() => { setTeam(load()); }, []);
  if (!team) {
    return <div>empty</div>;
  }
  return <View team={team} />;
}
"""
    bad_hits = scan_source(bad)
    good_hits = scan_source(good)
    ok = len(bad_hits) == 1 and not good_hits
    print(
        f"self-test：反用例命中 {len(bad_hits)}（期望 1）· 正用例命中 {len(good_hits)}（期望 0）"
        f" → {'PASS' if ok else 'FAIL'}"
    )
    return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser(description="React hook 顺序检测（React #310 类缺陷回归门）")
    ap.add_argument("path", nargs="?", help="单文件路径；`-` 表示从 stdin 读取（历史版本取证）")
    ap.add_argument("--check", action="store_true", help="回归门：有命中则退出码 1（无命中静默）")
    ap.add_argument("--self-test", action="store_true", help="用内置正/反用例自检检测器本身")
    args = ap.parse_args()

    if args.self_test:
        return self_test()

    if args.path == "-":
        hits = scan_source(sys.stdin.read())
        hits_by_file = {"<stdin>": hits} if hits else {}
    elif args.path:
        p = Path(args.path)
        hits = scan_source(p.read_text(encoding="utf-8"))
        hits_by_file = {str(p): hits} if hits else {}
    else:
        hits_by_file = {}
        scanned = 0
        for p in iter_files():
            scanned += 1
            hits = scan_source(p.read_text(encoding="utf-8", errors="replace"))
            if hits:
                hits_by_file[str(p.relative_to(REPO)).replace("\\", "/")] = hits
        total = sum(len(v) for v in hits_by_file.values())
        if args.check:
            if not total:
                return 0  # 回归门：无命中静默通过
            report(hits_by_file)
            print(f"\n扫描 {scanned} 个文件")
            return 1
        report(hits_by_file)
        print(f"\n扫描 {scanned} 个文件")
        return 0

    total = report(hits_by_file)
    return 1 if (args.check and total) else 0


if __name__ == "__main__":
    sys.exit(main())
