#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""发版前置单命令（RM-OPS-007 · 鲁棒性体检 M4「有挂没消费者」收口）。

为什么要有（2026-11-14 体检结论）：
  `impact.py --check` / `gen_release_views.py --check` / `plan.py --selftest` /
  `verify.py` 旗标齐全但**全仓零调用方**——每个人只记得跑其中一条（甚至一条都不跑），
  发版漏项全靠人脑。本命令把 AGENTS.md §6.7 要求的「发版前置」串成一次调用、
  一个退出码：任何一步不过 → 非零退出，不许「应该没问题」。

步骤（顺序执行、全部执行、汇总退出；不 fail-fast，一次看全所有红）：
  1. impact    `impact.py --check`            未归类 / 缺 trailer 非零退出（0=全归类）
  2. verify    `verify.py`                    0 全过 / 2 有 FAIL / 3 仅 UNVERIFIED / 4 配置错误
  3. views     `gen_release_views.py --check` 生成产物过期 exit 1（处置：跑一次生成器）
  4. selftest  `plan.py --selftest`           验证队列分组器负例自测

退出码语义（本命令）：
  0 = 全部通过（WARN 不阻断）
  1 = 任一步 FAIL
  2 = 用法错误

severity 规则：仅 verify 的 exit 3（只有 UNVERIFIED、无 FAIL）降为 WARN 不阻断——
  AGENTS.md §6.7 原文「UNVERIFIED 项人工确认」，确认动作是人，不是命令；
  其余步骤任何非零都是 FAIL。verify 的 exit 2（有 FAIL）必须先处理，硬阻断。

用法：
  python tools/release/preflight.py                # 四步全跑，汇总报告
  python tools/release/preflight.py --list         # 只列步骤定义
  python tools/release/preflight.py --skip views   # 跳过某步（如已重新生成产物后复跑）
  python tools/release/preflight.py --verbose      # 打印每步完整输出
  python tools/release/preflight.py --selftest     # 负例自证（注入假步骤验证 exit 闸生效）

✅ 符合 L1-016（一处接线，不复制四条命令的语义）、L1-019（红必须报红，
   UNVERIFIED 显式要求人工确认而非静默放行）、交付流程 §6.7（发版前置强制）。
"""
from __future__ import annotations

import argparse
import subprocess
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
TAG = "[preflight]"

# verify.py 的「仅 UNVERIFIED」退出码——人工确认项，WARN 不阻断（其余非零一律 FAIL）
VERIFY_UNVERIFIED_ONLY = 3


@dataclass(frozen=True)
class Step:
    key: str
    title: str
    argv: tuple[str, ...]  # 相对 repo root 的脚本与参数（不含 python 解释器）
    warn_exit_codes: frozenset[int] = frozenset()


STEPS: tuple[Step, ...] = (
    Step(
        "impact",
        "发布影响清单：未归类 / 缺 trailer / 工作区未提交部署文件",
        ("tools/release/impact.py", "--check"),
    ),
    Step(
        "verify",
        "部署验证谓词（PASS/FAIL/UNVERIFIED）",
        ("tools/release/verify.py",),
        warn_exit_codes=frozenset({VERIFY_UNVERIFIED_ONLY}),
    ),
    Step(
        "views",
        "发布视图产物新鲜度（docs/deploy/generated/）",
        ("tools/release/gen_release_views.py", "--check"),
    ),
    Step(
        "selftest",
        "验证队列分组器负例自测",
        ("tools/verify/plan.py", "--selftest"),
    ),
)


@dataclass
class StepResult:
    step: Step
    exit_code: int
    duration_s: float
    output: str = ""
    error: str = ""


@dataclass
class Report:
    results: list[StepResult] = field(default_factory=list)

    @property
    def failures(self) -> list[StepResult]:
        return [r for r in self.results if severity(r) == "FAIL"]

    @property
    def warnings(self) -> list[StepResult]:
        return [r for r in self.results if severity(r) == "WARN"]

    @property
    def ok(self) -> bool:
        return not self.failures


def severity(result: StepResult) -> str:
    if result.exit_code == 0:
        return "PASS"
    if result.exit_code in result.step.warn_exit_codes:
        return "WARN"
    return "FAIL"


def run_step(step: Step, repo_root: Path) -> StepResult:
    """跑单步：-X utf8 强制子进程 UTF-8（GBK 控制台会把 ⇒ 等字符打崩成假红）。"""
    started = time.monotonic()
    try:
        proc = subprocess.run(
            [sys.executable, "-X", "utf8", *step.argv],
            cwd=repo_root,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=600,
        )
        output = (proc.stdout or "") + (proc.stderr or "")
        return StepResult(step, proc.returncode, time.monotonic() - started, output=output)
    except subprocess.TimeoutExpired:
        return StepResult(step, -1, time.monotonic() - started, error="子进程超时（600s）")
    except OSError as exc:
        return StepResult(step, -1, time.monotonic() - started, error=str(exc))


def run_all(steps: tuple[Step, ...], repo_root: Path) -> Report:
    report = Report()
    for step in steps:
        report.results.append(run_step(step, repo_root))
    return report


def render(report: Report, verbose: bool) -> str:
    lines: list[str] = []
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    lines.append(f"发版前置检查（RM-OPS-007）· {now}")
    for r in report.results:
        mark = {"PASS": "[✓]", "WARN": "[!]", "FAIL": "[✗]"}[severity(r)]
        argv = " ".join(r.step.argv)
        lines.append(f"{mark} {r.step.key:<9} exit={r.exit_code:<3} {r.duration_s:5.1f}s  {argv}")
        lines.append(f"    {r.step.title}")
        if r.error:
            lines.append(f"    ⚠ {r.error}")
        elif severity(r) != "PASS":
            tail = r.output.strip().splitlines()
            shown = tail if verbose else tail[-8:]
            for line in shown:
                lines.append(f"    | {line}")
        elif verbose:
            for line in r.output.strip().splitlines():
                lines.append(f"    | {line}")
    total = len(report.results)
    verdict = (
        "发版前置就绪（exit 0）"
        if report.ok
        else f"发版前置未就绪（exit 1）——先处理 {len(report.failures)} 项 FAIL"
    )
    lines.append(
        f"结论：{total} 步 · PASS {total - len(report.failures) - len(report.warnings)}"
        f" / WARN {len(report.warnings)} / FAIL {len(report.failures)} → {verdict}"
    )
    if report.warnings:
        for r in report.warnings:
            lines.append(f"  ⚠ WARN {r.step.key}: 非零退出 {r.exit_code}（该码=仅 UNVERIFIED，须人工确认后放行）")
    return "\n".join(lines)


# ── --selftest（负例自证：证明 exit 闸真的会咬）────────────────────────────

def selftest() -> int:
    """注入假步骤验证三件事：非零→FAIL、WARN 码→WARN 不阻断、全零→exit 0。

    不依赖仓库任何真实状态（全用 python -c 假命令），可在任意工作区状态跑。
    """
    cases: tuple[Step, ...] = (
        Step("fake-fail", "注入的必败步骤", ("-c", "raise SystemExit(2)")),
        Step("fake-warn", "注入的 WARN 码步骤", ("-c", "raise SystemExit(3)"),
             warn_exit_codes=frozenset({3})),
        Step("fake-ok", "注入的必过步骤", ("-c", "pass")),
    )
    report = run_all(cases, REPO_ROOT)
    checks = (
        (severity(report.results[0]) == "FAIL", "非零步骤必须判 FAIL"),
        (severity(report.results[1]) == "WARN", "WARN 码步骤必须降级 WARN"),
        (severity(report.results[2]) == "PASS", "exit 0 必须判 PASS"),
        (not report.ok, "含 FAIL 时整体必须判未就绪"),
        (len(report.failures) == 1 and len(report.warnings) == 1, "WARN 单独计入，不与 FAIL 混算"),
    )
    passed = 0
    for ok, name in checks:
        print(f"{'[ok]  ' if ok else '[FAIL]'} {name}")
        passed += ok
    # 边界：全绿报告必须 exit 0（复用 render，不打印，只验判定）
    all_ok = Report([StepResult(STEPS[0], 0, 0.0)])
    ok2 = all_ok.ok and severity(all_ok.results[0]) == "PASS"
    print(f"{'[ok]  ' if ok2 else '[FAIL]'} 全绿报告判就绪")
    passed += ok2
    print(f"selftest {passed}/{len(checks) + 1}")
    return 0 if passed == len(checks) + 1 else 1


def main(argv: list[str] | None = None) -> int:
    # GBK 控制台兜底：本命令输出含 ✓/✗/中文，崩在编码上就成了假红（L1-019）
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[union-attr]
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[union-attr]
    except Exception:
        pass

    parser = argparse.ArgumentParser(description="发版前置单命令（四步串检，一个退出码）")
    parser.add_argument("--list", action="store_true", help="只列步骤定义")
    parser.add_argument("--skip", action="append", default=[], metavar="KEY", help="跳过某步（可重复）")
    parser.add_argument("--verbose", action="store_true", help="打印每步完整输出")
    parser.add_argument("--selftest", action="store_true", help="负例自证（注入假步骤验证 exit 闸）")
    args = parser.parse_args(argv)

    if args.selftest:
        return selftest()
    if args.list:
        print(f"{TAG} 共 {len(STEPS)} 步：")
        for s in STEPS:
            warn = f"（exit {sorted(s.warn_exit_codes)}=WARN 不阻断）" if s.warn_exit_codes else ""
            print(f"  {s.key:<9} {' '.join(s.argv)}  {s.title}{warn}")
        return 0

    unknown = [k for k in args.skip if k not in {s.key for s in STEPS}]
    if unknown:
        print(f"{TAG} --skip 未知步骤：{unknown}（可用：{', '.join(s.key for s in STEPS)}）")
        return 2

    steps = tuple(s for s in STEPS if s.key not in args.skip)
    if not steps:
        print(f"{TAG} 全部步骤被 --skip，无事可做")
        return 2

    report = run_all(steps, REPO_ROOT)
    print(render(report, args.verbose))
    return 0 if report.ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
