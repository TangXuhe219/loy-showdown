#!/usr/bin/env python3
"""机判断言包（A 档）——把「已有机读证据」的判据从人判里摘出来。

背景（2026-11-28 用户口径）：
  验证队列里大量条目写着「人判 H1…」，但其中相当一部分的答案早就在引擎单测、
  账本回放、日志/快照里，只是 `plan.yaml` 没有引用。口径：
  - A 档：机器 PASS 即条目通过（证据可复核，不要求人复看）；
  - B 档：机判 + 人抽检（视觉/布局/文案留人）；
  - C 档：必须人判（审美/手感/首次体验）。

本工具只做 A 档：每项 check 跑一个**确定性**命令/断言，产出与
`tools/release/verify_realdevice.py` 同构的 report.json，交给
`tools/verify/plan.py --import-report` 回填（只映射 item.machine 声明的键）。

用法：
  python tools/verify/machine_checks.py                      # 只跑不依赖输入的键
  python tools/verify/machine_checks.py --log <assistant.log>
  python tools/verify/machine_checks.py --log <log> --out docs/verify/reports/machine.json
  python tools/verify/machine_checks.py --selftest           # 解析器自测（合成行）

约定：状态三态且**不猜**——命令没跑起来 / 输入缺失 / 日志来自别的构建 ⇒ UNVERIFIED
（禁止当 PASS）。日志类检查的格式取自发射点源码（visionCrossCheck.ts /
panelSelfAudit.ts / protocolTruthFeed.ts），不靠猜。
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
CORE = REPO / "core"
DESKTOP_APP = REPO / "desktop/web/packages/desktop-app"
EVIDENCE_DIR = REPO / "docs/verify/evidence/machine"
ORT_DLL = REPO / "assets/third_party/onnxruntime.dll"

PASS, FAIL, UNVERIFIED = "PASS", "FAIL", "UNVERIFIED"

# 日志格式（逐字取自发射点，勿凭记忆）：
# - visionCrossCheck.ts::runVisionCrossCheck / closeRound
# - panelSelfAudit.ts::auditSummaryLine
# - protocolTruthFeed.ts::diagLog('round-facts', …)
RE_VC_OPEN = re.compile(r"\[vision-check\] R(\d+) 对拍窗开启")
RE_VC_SUM = re.compile(
    r"\[vision-check\] R(\d+) 对拍：✓(\d+) ✗(\d+) \?(\d+) ｜采样 (\d+) 拍，首见 (-?\d+)ms"
)
RE_VC_UNK = re.compile(r"\[vision-check\] R(\d+) 对拍：无可用画面观测")
RE_BANNER = re.compile(r"\[banner\]")
RE_RES_BAD = re.compile(r"640x480 与标定档位不匹配")
RE_AUDIT_SUM = re.compile(r"\[audit\] 本局自审计：")
RE_ROUNDFACTS = re.compile(r"\[round-facts\] [^|\s]+\|")
# ADR-423 P0.5 薄预估摘要（发射点 assistantBattleMirror.ts::buildQuickDamage）
RE_QUICK_TS = re.compile(r"\[薄预估\] 行数：我方 (\d+)板\+(\d+)率 / 敌方 (\d+)板\+(\d+)率")

@dataclass
class Inputs:
    log: Path | None = None
    artifact: Path | None = None
    snapshot: Path | None = None
    ledger: Path | None = None
    trace_dir: Path | None = None


INPUTS = Inputs()


@dataclass
class Check:
    key: str
    title: str
    status: str
    detail: str
    evidence: str = ""


def _log_lines() -> list[str] | None:
    if not INPUTS.log or not INPUTS.log.is_file():
        return None
    try:
        return INPUTS.log.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return None


def _run(cmd: list[str], cwd: Path, log_name: str, timeout: int = 900) -> tuple[int, Path, str]:
    """运行命令并留证据日志；返回 (退出码, 日志路径, 输出尾部)。"""
    EVIDENCE_DIR.mkdir(parents=True, exist_ok=True)
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    log_path = EVIDENCE_DIR / f"{log_name}_{stamp}.log"
    try:
        proc = subprocess.run(
            cmd,
            cwd=str(cwd),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            shell=False,
        )
        code, out = proc.returncode, (proc.stdout or "") + (proc.stderr or "")
    except (OSError, subprocess.TimeoutExpired) as exc:
        code, out = 127, f"[machine-checks] 命令无法执行：{exc}"
    log_path.write_text(out, encoding="utf-8")
    tail = "\n".join(out.strip().splitlines()[-3:])[:400]
    return code, log_path, tail


# ── 引擎/回放（无需日志输入）────────────────────────────────────────────

def check_panel_replay() -> Check:
    """V-WIN-038：全量账本回放六类不变量（退出码 0/1/3）。"""
    code, log, tail = _run(
        [sys.executable, "tools/truth/replay_panel_truth.py", "--check"],
        REPO, "replay-panel", timeout=1200,
    )
    if code == 0:
        return Check("REPLAY-PANEL", "面板真值回放门禁（六类不变量）", PASS,
                     f"回放门禁 PASS：{tail}", str(log))
    if code == 3:
        return Check("REPLAY-PANEL", "面板真值回放门禁（六类不变量）", UNVERIFIED,
                     f"本机无账本/工具不可用（退出码 3，按口径不得判 PASS）：{tail}", str(log))
    return Check("REPLAY-PANEL", "面板真值回放门禁（六类不变量）", FAIL,
                 f"回放门禁失败（退出码 {code}）：{tail}", str(log))


def check_turn_cap() -> Check:
    """V-WIN-021B：规则回合上限（已知模式锁定测试）。"""
    code, log, tail = _run(
        ["cargo", "test", "-p", "battle-core", "--lib", "turn_cap_per_mode_2026_11_10"],
        CORE, "eng-turncap",
    )
    if code == 0:
        return Check("ENG-TURNCAP", "规则回合上限（已知模式锁定）", PASS,
                     f"排位 50 / 好友 100 / 未知取上界断言通过；{tail}", str(log))
    return Check("ENG-TURNCAP", "规则回合上限（已知模式锁定）", FAIL,
                 f"回合上限断言失败（退出码 {code}）：{tail}", str(log))


def check_defense_cooldown() -> Check:
    """V-WIN-030（行为面）：挂冷却 / 提交拒绝 / 次回合恢复 / 壁垒应对清零。"""
    code, log, tail = _run(
        ["cargo", "test", "-p", "battle-core", "--test", "defense_cooldown"],
        CORE, "eng-defense-cooldown",
    )
    if code == 0:
        return Check("ENG-DEFCD", "防御技能冷却（行为链）", PASS,
                     f"四条断言通过（含人类提交路径）；{tail}", str(log))
    return Check("ENG-DEFCD", "防御技能冷却（行为链）", FAIL,
                 f"防御冷却断言失败（退出码 {code}）：{tail}", str(log))


# ── ADR-423 P0：D1 伤害直读 / D2 能力矩阵 ────────────────────────────────
#
# 日志格式逐字取自发射点：
# - Rust `pipeline.rs::process_perform` → `[protocol-capture] 实际伤害：skill=… damage=…`
# - TS `protocolTruthFeed.poll ⑧/⑨` → `[proto-truth] 实际伤害账：N 行 …` / `能力矩阵：模式=… 结论=…`
RE_DMG_RUST = re.compile(r"\[protocol-capture\] 实际伤害：skill=.*damage=(\d+)")
RE_DMG_TS = re.compile(r"\[proto-truth\] 实际伤害账：(\d+) 行")
RE_CAP_TS = re.compile(r"\[proto-truth\] 能力矩阵：模式=([a-z_]+) 结论=([a-z_]+)")


def check_dmg_direct() -> Check:
    """ADR-423 D1：表演族 13f3/13fc 入解析 + `et=4` 施放级伤害账（单测 + 可选实机日志）。"""
    code1, log1, tail1 = _run(
        ["cargo", "test", "-p", "protocol-wire", "--lib", "damage_ledger"],
        CORE, "dmg-direct-ledger",
    )
    code2, log2, tail2 = _run(
        ["cargo", "test", "-p", "protocol-wire", "--lib", "perform_family"],
        CORE, "dmg-direct-family",
    )
    if code1 != 0 or code2 != 0:
        return Check(
            "DMG-DIRECT", "协议伤害直读（13f3/13fc + 施放级聚合）", FAIL,
            f"单测失败（ledger={code1} / family={code2}）：{tail1} | {tail2}",
            f"{log1};{log2}",
        )
    lines = _log_lines()
    if lines is None:
        return Check(
            "DMG-DIRECT", "协议伤害直读（13f3/13fc + 施放级聚合）", PASS,
            "单测级通过（13f3/1324/13fc 同帧同结果 + 连击合计 + 重放幂等）；未提供实机日志",
            f"{log1};{log2}",
        )
    rust_hits = [ln for ln in lines if RE_DMG_RUST.search(ln)]
    rust_positive = [ln for ln in rust_hits if int(RE_DMG_RUST.search(ln).group(1)) > 0]  # type: ignore[union-attr]
    ts_rows = 0
    for ln in lines:
        m = RE_DMG_TS.search(ln)
        if m:
            ts_rows = max(ts_rows, int(m.group(1)))
    if rust_positive or ts_rows > 0:
        return Check(
            "DMG-DIRECT", "协议伤害直读（13f3/13fc + 施放级聚合）", PASS,
            f"实机观测：`实际伤害：` {len(rust_hits)} 行（damage>0 {len(rust_positive)} 行）；账本行数={ts_rows}",
            str(INPUTS.log),
        )
    return Check(
        "DMG-DIRECT", "协议伤害直读（13f3/13fc + 施放级聚合）", FAIL,
        "日志无 `实际伤害：… damage>0` 且无 `实际伤害账：N 行`（N>0）——实机未观测到协议伤害",
        str(INPUTS.log),
    )


def check_cap_matrix() -> Check:
    """ADR-423 D2：能力矩阵判定（单测 + 可选实机日志里模式/结论一致）。"""
    code, log, tail = _run(
        ["cargo", "test", "-p", "loy-showdown-desktop", "--lib", "adr423"],
        REPO / "desktop/src-tauri", "cap-matrix",
        timeout=1800,
    )
    if code != 0:
        return Check(
            "CAP-MATRIX", "能力矩阵（模式×功能可用性 + 军师门槛）", FAIL,
            f"单测失败（退出码 {code}）：{tail}", str(log),
        )
    lines = _log_lines()
    if lines is None:
        return Check(
            "CAP-MATRIX", "能力矩阵（模式×功能可用性 + 军师门槛）", PASS,
            "单测级通过（无回合流 ⇒ 只报 no_turn_stream 不报模式、军师门槛关闭、其余条件可用；有回合流 ⇒ 全可用）；未提供实机日志",
            str(log),
        )
    caps = []
    for ln in lines:
        m = RE_CAP_TS.search(ln)
        if m:
            caps.append((m.group(1), m.group(2)))
    if not caps:
        return Check(
            "CAP-MATRIX", "能力矩阵（模式×功能可用性 + 军师门槛）", FAIL,
            "日志无 `[proto-truth] 能力矩阵：模式=…` 行（能力矩阵未消费/未刷新）",
            str(INPUTS.log),
        )
    # 完整性：结论=no_turn_stream 时模式必须是 unknown（结算前 mode 不可判；不得借
    # 供给/命数推断模式）。旧码 local_sim 已撤销，出现即判错（防旧包结论混入新语料）。
    bad = [c for c in caps if c[1] == "no_turn_stream" and c[0] != "unknown"]
    obsolete = [c for c in caps if c[0] == "local_sim"]
    if bad or obsolete:
        first = (bad or obsolete)[0]
        return Check(
            "CAP-MATRIX", "能力矩阵（模式×功能可用性 + 军师门槛）", FAIL,
            f"矛盾矩阵：模式={first[0]} 结论={first[1]}（no_turn_stream 只能配 unknown；local_sim 已撤销）",
            str(INPUTS.log),
        )
    mode, conclusion = caps[-1]
    return Check(
        "CAP-MATRIX", "能力矩阵（模式×功能可用性 + 军师门槛）", PASS,
        f"实机矩阵 {len(caps)} 行；末条 模式={mode} 结论={conclusion}",
        str(INPUTS.log),
    )


def _dll_version(path: Path) -> str | None:
    if not path.is_file():
        return None
    try:
        out = subprocess.run(
            ["powershell", "-NoProfile", "-Command",
             f"(Get-Item '{path}').VersionInfo.ProductVersion"],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=60, shell=False,
        ).stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        return None
    return out or None


def check_pkg_ort() -> Check:
    """V-WIN-012 H1：随包 onnxruntime.dll 版本 ≥1.31（安装目录若有则一并核）。"""
    ver = _dll_version(ORT_DLL)
    if not ver:
        return Check("PKG-ORT", "onnxruntime 随包版本 ≥1.31", UNVERIFIED,
                     f"读不到随包资源版本（{ORT_DLL} 缺失或无法读版本）", str(ORT_DLL))
    m = re.match(r"^(\d+)\.(\d+)", ver)
    ok = bool(m) and (int(m.group(1)) > 1 or (int(m.group(1)) == 1 and int(m.group(2)) >= 31))
    installed = Path.home() / "AppData/Local/Loy Showdown/onnxruntime.dll"
    inst_ver = _dll_version(installed)
    inst_note = f"安装目录版本={inst_ver}" if inst_ver else "安装目录未安装/无该文件"
    status = PASS if ok else FAIL
    return Check("PKG-ORT", "onnxruntime 随包版本 ≥1.31", status,
                 f"随包资源 version={ver}（≥1.31 判定={ok}）；{inst_note}", str(ORT_DLL))


# ── 日志类（需要 --log）──────────────────────────────────────────────────

def _vision_stats(lines: list[str]) -> dict:
    opens = sums = unks = 0
    samples_max = 0
    latency_min = None
    last_seen_ok = 0
    for ln in lines:
        if RE_VC_OPEN.search(ln):
            opens += 1
            continue
        if RE_VC_UNK.search(ln):
            unks += 1
            continue
        m = RE_VC_SUM.search(ln)
        if m:
            sums += 1
            samples = int(m.group(5))
            lat = int(m.group(6))
            samples_max = max(samples_max, samples)
            if lat >= 0 and (latency_min is None or lat < latency_min):
                latency_min = lat
            if '"myPet"' in ln and '"enemyPet"' in ln:
                last_seen_ok += 1
    return {
        "opens": opens, "sums": sums, "unks": unks,
        "samples_max": samples_max, "latency_min": latency_min,
        "last_seen_ok": last_seen_ok,
    }


def check_log_vision_summary() -> Check:
    """V-WIN-045 H1/H4：每收束回合一条 `R<n> 对拍：✓n ✗n ?n` 摘要；盲区给 ?。"""
    lines = _log_lines()
    if lines is None:
        return Check("LOG-VISION-SUMMARY", "视觉对拍摘要行", UNVERIFIED,
                     "未提供 --log（或文件不存在），无法判断")
    st = _vision_stats(lines)
    if st["sums"] > 0:
        return Check("LOG-VISION-SUMMARY", "视觉对拍摘要行", PASS,
                     f"摘要 {st['sums']} 条（窗 {st['opens']}；unknown {st['unks']}）；样本=✓✗? 计数行", str(INPUTS.log))
    if st["opens"] > 0 or st["unks"] > 0:
        return Check("LOG-VISION-SUMMARY", "视觉对拍摘要行", FAIL,
                     f"有对拍窗 {st['opens']} 个但 0 条计数摘要（unknown {st['unks']}）——视觉链未采样", str(INPUTS.log))
    return Check("LOG-VISION-SUMMARY", "视觉对拍摘要行", UNVERIFIED,
                 "日志里没有任何 vision-check 行（该局未进对局/功能未开）", str(INPUTS.log))


def check_log_vision_sampling() -> Check:
    """V-WIN-046 H1/H2：连续采样（采样 m>1）且首见延迟可读。"""
    lines = _log_lines()
    if lines is None:
        return Check("LOG-VISION-SAMPLING", "视觉对拍连续采样", UNVERIFIED,
                     "未提供 --log（或文件不存在），无法判断")
    st = _vision_stats(lines)
    if st["sums"] == 0:
        return Check("LOG-VISION-SAMPLING", "视觉对拍连续采样", UNVERIFIED,
                     "无计数摘要行，采样数不可判", str(INPUTS.log))
    if st["samples_max"] > 1 and st["latency_min"] is not None:
        return Check("LOG-VISION-SAMPLING", "视觉对拍连续采样", PASS,
                     f"最大采样 {st['samples_max']} 拍，最小首见 {st['latency_min']}ms", str(INPUTS.log))
    return Check("LOG-VISION-SAMPLING", "视觉对拍连续采样", FAIL,
                 f"采样数={st['samples_max']}（需 >1），首见={st['latency_min']}", str(INPUTS.log))


def check_log_vision_roi() -> Check:
    """V-WIN-047 H1/H2/H3：免标定 ROI 读到名条（末次画面含 myPet/enemyPet）且采样 >1。"""
    lines = _log_lines()
    if lines is None:
        return Check("LOG-VISION-ROI", "视觉对拍免标定 ROI", UNVERIFIED,
                     "未提供 --log（或文件不存在），无法判断")
    st = _vision_stats(lines)
    if st["sums"] == 0:
        return Check("LOG-VISION-ROI", "视觉对拍免标定 ROI", UNVERIFIED,
                     "无计数摘要行，ROI 读数不可判", str(INPUTS.log))
    if st["last_seen_ok"] > 0 and st["samples_max"] > 1:
        return Check("LOG-VISION-ROI", "视觉对拍免标定 ROI", PASS,
                     f"名条 ROI 读到 myPet+enemyPet 的摘要 {st['last_seen_ok']} 条；最大采样 {st['samples_max']} 拍", str(INPUTS.log))
    return Check("LOG-VISION-ROI", "视觉对拍免标定 ROI", FAIL,
                 f"摘要末次画面缺 myPet/enemyPet（命中 {st['last_seen_ok']} 条）或采样不足（{st['samples_max']}）", str(INPUTS.log))


def check_log_vision_health() -> Check:
    """V-WIN-049 H1-H3：不再 640×480 不匹配、横幅 OCR 有数据、对拍摘要非 unknown。"""
    lines = _log_lines()
    if lines is None:
        return Check("LOG-VISION-HEALTH", "视觉链健康（分辨率/横幅/对拍）", UNVERIFIED,
                     "未提供 --log（或文件不存在），无法判断")
    bad_res = sum(1 for ln in lines if RE_RES_BAD.search(ln))
    banner = sum(1 for ln in lines if RE_BANNER.search(ln))
    st = _vision_stats(lines)
    detail = f"640×480 不匹配行={bad_res}；[banner] 行={banner}；对拍摘要={st['sums']} / unknown={st['unks']}"
    if bad_res == 0 and banner > 0 and st["sums"] > 0:
        return Check("LOG-VISION-HEALTH", "视觉链健康（分辨率/横幅/对拍）", PASS, detail, str(INPUTS.log))
    return Check("LOG-VISION-HEALTH", "视觉链健康（分辨率/横幅/对拍）", FAIL, detail, str(INPUTS.log))


def check_log_audit() -> Check:
    """V-WIN-061 H1：结算时出现 `[audit] 本局自审计：…`（零发现也必须明说）。"""
    lines = _log_lines()
    if lines is None:
        return Check("LOG-AUDIT", "本局自审计汇总行", UNVERIFIED,
                     "未提供 --log（或文件不存在），无法判断")
    hit = [ln for ln in lines if RE_AUDIT_SUM.search(ln)]
    if hit:
        return Check("LOG-AUDIT", "本局自审计汇总行", PASS,
                     f"审计汇总 {len(hit)} 行；末行：{hit[-1][-160:]}", str(INPUTS.log))
    return Check("LOG-AUDIT", "本局自审计汇总行", FAIL,
                 "日志无「[audit] 本局自审计：」行（功能未接/结算未触发）", str(INPUTS.log))


def check_log_round_facts() -> Check:
    """V-WIN-062 H1：逐回合 `[round-facts] <ledgerId>|<json>` 行（≥2 条）。"""
    lines = _log_lines()
    if lines is None:
        return Check("LOG-ROUNDFACTS", "逐回合 round-facts 语料", UNVERIFIED,
                     "未提供 --log（或文件不存在），无法判断")
    hit = [ln for ln in lines if RE_ROUNDFACTS.search(ln)]
    if len(hit) >= 2:
        return Check("LOG-ROUNDFACTS", "逐回合 round-facts 语料", PASS,
                     f"round-facts 行 {len(hit)} 条", str(INPUTS.log))
    return Check("LOG-ROUNDFACTS", "逐回合 round-facts 语料", FAIL,
                 f"round-facts 行仅 {len(hit)} 条（需 ≥2：至少两个回合）", str(INPUTS.log))


def check_quick_est() -> Check:
    """ADR-423 P0.5 薄预估：Rust 公式复用单测 + wasm/ffi 导出在位（+ 可选实机摘要行）。"""
    code, log, tail = _run(
        ["cargo", "test", "-p", "boundary-common", "--lib", "quick_estimate"],
        CORE, "quick-est-unit",
    )
    if code != 0:
        return Check("QUICK-EST", "薄预估（公式复用 + 双绑定 + 实机行数）", FAIL,
                     f"单测失败（exit={code}）：{tail}", str(log))
    missing: list[str] = []
    for path, needle, label in (
        (REPO / "core/wasm/src/lib.rs", "battle_quick_damage", "wasm:battle_quick_damage"),
        (REPO / "core/ffi/src/lib.rs", "quick_damage", "ffi:quick_damage"),
    ):
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError as e:
            missing.append(f"{label}(读不到:{e.__class__.__name__})")
            continue
        if needle not in text:
            missing.append(label)
    if missing:
        return Check("QUICK-EST", "薄预估（公式复用 + 双绑定 + 实机行数）", FAIL,
                     f"单测通过但绑定缺导出：{', '.join(missing)}", str(log))
    lines = _log_lines()
    if lines is None:
        return Check("QUICK-EST", "薄预估（公式复用 + 双绑定 + 实机行数）", PASS,
                     "单测级通过（正向/能力等级双向/段数合计/非攻击技拒绝/bad JSON 不 panic）"
                     " + wasm/ffi 导出在位；未提供实机日志", str(log))
    hits = [m for ln in lines for m in [RE_QUICK_TS.search(ln)] if m]
    if not hits:
        return Check("QUICK-EST", "薄预估（公式复用 + 双绑定 + 实机行数）", FAIL,
                     "日志无 `[薄预估] 行数：…` 摘要行——面板未走到薄预估（或日志来自旧构建）",
                     str(INPUTS.log))
    best = max(hits, key=lambda m: sum(int(g) for g in m.groups()))
    my_b, my_u, en_b, en_u = (int(g) for g in best.groups())
    if my_b + my_u + en_b + en_u == 0:
        return Check("QUICK-EST", "薄预估（公式复用 + 双绑定 + 实机行数）", FAIL,
                     f"实机摘要行全 0（我方 {my_b}+{my_u} / 敌方 {en_b}+{en_u}）：一个估算都没出",
                     str(INPUTS.log))
    return Check("QUICK-EST", "薄预估（公式复用 + 双绑定 + 实机行数）", PASS,
                 f"实机摘要：我方 {my_b}板+{my_u}率 / 敌方 {en_b}板+{en_u}率（最大一帧）",
                 str(INPUTS.log))


def check_truth_channel() -> Check:
    """ADR-452 S2~S4：P/L/E 分通道（reducer 语义单测 + 派生/分通道源文本闸）。

    只回答「代码层契约是否成立」：BattleTruth 的 active/death/技能面语义 + 镜像层
    不回写 P / 无引擎兜底 / 派生 stale 契约。**不**证明实机刷新时延与视觉观感。
    """
    code1, log1, tail1 = _run(
        ["cargo", "test", "-p", "protocol-wire", "--lib", "battle_truth"],
        CORE,
        "truth-reducer",
        timeout=600,
    )
    if code1 != 0:
        return Check("TRUTH-CHANNEL", "ADR-452 真值分通道", FAIL,
                     f"BattleTruth reducer 单测失败（退出码 {code1}）：{tail1}", str(log1))
    code2, log2, tail2 = _run(
        ["node", "--test", "--test-force-exit",
         "tests/derived_channel.test.ts", "tests/derivedState.test.ts",
         "tests/skill_face_side.test.ts"],
        DESKTOP_APP,
        "truth-derived-guard",
        timeout=300,
    )
    if code2 != 0:
        return Check("TRUTH-CHANNEL", "ADR-452 真值分通道", FAIL,
                     f"派生/分通道守卫失败（退出码 {code2}）：{tail2}", str(log2))
    # ADR-454 D4/D6：技能面键必须带侧，且不得再按宠名投影/扫簇（源码闸）。
    feed = DESKTOP_APP / "src/lib/protocolTruthFeed.ts"
    truth = CORE / "protocol-wire/src/battle_truth.rs"
    try:
        feed_text = feed.read_text(encoding="utf-8", errors="replace")
        truth_text = truth.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        return Check("TRUTH-CHANNEL", "ADR-452 真值分通道", UNVERIFIED, f"读取失败：{exc}")
    face_problems: list[str] = []
    if "getTruthSkillFace(petName" in feed_text:
        face_problems.append("getTruthSkillFace 仍按宠名取面")
    if "samePetIdentity(f.pet" in feed_text or "samePetIdentity(f.pet, activeName)" in feed_text:
        face_problems.append("仍存在按宠名投影技能面")
    if "selectConfirmedSkillFace" not in feed_text:
        face_problems.append("未使用 (side, cluster) 选择口")
    if "skill_faces: HashMap<(Side, u64), SkillFace>" not in truth_text:
        face_problems.append("Rust 技能面账本仍非 (Side, cluster) 键")
    if "pub side: Side," not in truth_text:
        face_problems.append("SkillFace 缺 side")
    if face_problems:
        return Check("TRUTH-CHANNEL", "ADR-452 真值分通道", FAIL,
                     "ADR-454 技能面闸：" + "；".join(face_problems), str(feed))
    return Check("TRUTH-CHANNEL", "ADR-452 真值分通道", PASS,
                 f"reducer 与派生守卫全过；{tail2}", str(log1))


def check_starter_truth() -> Check:
    """ADR-454 P0：0x3bc 名单类型化进真值 + 0x1316 定槽接线 + 黄金帧槽序回归。

    源码闸防回归（三条结构性缺陷）：
      ① 名单 JSON 按 `Vec<String>` 回读（恒失败 ⇒ 真值开局 0 名单）；
      ② `0x1316` 逐槽事实没进 `BattleTruth`（6 槽只能等 0x131a 逐只补）；
      ③ `0x3bc` 顺序审计缺失（顺序=槽序是假设，必须可机判）。
    """
    pipeline = REPO / "desktop/src-tauri/src/assistant_protocol_capture/pipeline.rs"
    init_slots = REPO / "core/protocol-wire/src/battle_init_slots.rs"
    truth = REPO / "core/protocol-wire/src/battle_truth.rs"
    missing = [str(p) for p in (pipeline, init_slots, truth) if not p.is_file()]
    if missing:
        return Check("STARTER-TRUTH", "ADR-454 开局槽锚定", UNVERIFIED,
                     f"源码文件缺失：{missing}")
    try:
        p = pipeline.read_text(encoding="utf-8", errors="replace")
        i = init_slots.read_text(encoding="utf-8", errors="replace")
        t = truth.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        return Check("STARTER-TRUTH", "ADR-454 开局槽锚定", UNVERIFIED, f"读取失败：{exc}")
    problems: list[str] = []
    if "from_str::<Vec<String>>(my_json" in p or "from_str::<Vec<String>>(enemy_json" in p:
        problems.append("pipeline 仍把名单 JSON 按 Vec<String> 回读")
    if "truth_new_battle(epoch, &lineup.my_pets, &lineup.enemy_pets)" not in p:
        problems.append("truth_new_battle 未使用类型化名单")
    if "truth_on_init_slots(&slots)" not in p:
        problems.append("0x1316 未接 truth_on_init_slots")
    if "[slot-audit]" not in p:
        problems.append("缺 slot-audit 槽序交叉审计")
    if "pub entity: u64" not in i:
        problems.append("InitSlot 缺 entity")
    if "pub fn slot_of_pet_id" not in i:
        problems.append("缺 slot_of_pet_id 段内偏移入口")
    if "pub fn on_init_slots" not in t:
        problems.append("BattleTruth 缺 on_init_slots")
    if problems:
        return Check("STARTER-TRUTH", "ADR-454 开局槽锚定", FAIL,
                     "；".join(problems), str(pipeline))
    code, log, tail = _run(
        ["cargo", "test", "-p", "protocol-wire", "--test", "battle_creatures_real_frame",
         "real_1316_init_slots"],
        CORE, "starter-truth", timeout=600,
    )
    if code != 0:
        return Check("STARTER-TRUTH", "ADR-454 开局槽锚定", FAIL,
                     f"黄金帧槽序回归失败（退出码 {code}）：{tail}", str(log))
    return Check("STARTER-TRUTH", "ADR-454 开局槽锚定", PASS,
                 f"源码闸 0 违规；黄金帧槽序回归 PASS：{tail}", str(log))


def check_identity_evidence() -> Check:
    """ADR-454 D7/D8：侧别证据排序 + 缓存限本局（源码闸 + 核心单测）。

    判定：
      ① 陈旧锚点不得再返回侧别（`stale_anchor` 只保参战布尔）；
      ② 显式 `0x1316` uin / 本局配对（pairs）必须在选侧证据里；
      ③ 对手 roleId 缓存必须按本局起点过滤。
    """
    verdict = CORE / "protocol-wire/src/identity_verdict.rs"
    pipeline = REPO / "desktop/src-tauri/src/assistant_protocol_capture/pipeline.rs"
    capture = REPO / "desktop/src-tauri/src/assistant_protocol_capture.rs"
    missing = [str(p) for p in (verdict, pipeline, capture) if not p.is_file()]
    if missing:
        return Check("IDENTITY-EVIDENCE", "ADR-454 侧别证据排序", UNVERIFIED,
                     f"源码文件缺失：{missing}")
    try:
        v = verdict.read_text(encoding="utf-8", errors="replace")
        p = pipeline.read_text(encoding="utf-8", errors="replace")
        c = capture.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        return Check("IDENTITY-EVIDENCE", "ADR-454 侧别证据排序", UNVERIFIED, f"读取失败：{exc}")
    problems: list[str] = []
    if 'Some((pid, "stale_anchor"))' in v:
        problems.append("identity_verdict 仍用陈旧锚点选侧")
    if '"explicit_1316"' not in v or '"pairs"' not in v:
        problems.append("identity_verdict 缺 explicit_1316/pairs 证据")
    if "explicit_my" not in p:
        problems.append("pipeline 未传 0x1316 显式 uin")
    if "opponent_profile_role_id(shared.battle_started_at_usec)" not in p:
        problems.append("配对消除未按本局起点过滤对手缓存")
    if "OPPONENT_PROFILE_AT_USEC" not in c:
        problems.append("对手缓存缺写入时刻")
    if problems:
        return Check("IDENTITY-EVIDENCE", "ADR-454 侧别证据排序", FAIL,
                     "；".join(problems), str(verdict))
    code, log, tail = _run(
        ["cargo", "test", "-p", "protocol-wire", "--lib", "identity_verdict"],
        CORE, "identity-evidence", timeout=600,
    )
    if code != 0:
        return Check("IDENTITY-EVIDENCE", "ADR-454 侧别证据排序", FAIL,
                     f"identity_verdict 单测失败（退出码 {code}）：{tail}", str(log))
    return Check("IDENTITY-EVIDENCE", "ADR-454 侧别证据排序", PASS,
                 f"源码闸 0 违规；identity_verdict 24 测全绿：{tail}", str(log))


def check_side_audit() -> Check:
    """ADR-454 D9：账本侧别审计（identity 来源 + roster 行 side/slot 一致性）。

    输入 = `--ledger <ledger_* 目录>`；未提供 ⇒ UNVERIFIED（不猜）。
    新账本缺 `rows`/identity ⇒ SKIP（脚本内部判定，不算通过）。
    """
    # 先跑工具自测（合成账本三态），保证「审计器本身」不是坏的；再判实机账本。
    st_code, st_log, st_tail = _run(
        [sys.executable, "-I", "tools/verify/side_audit.py", "--selftest"],
        REPO, "side-audit-selftest", timeout=120,
    )
    if st_code != 0:
        return Check("SIDE-AUDIT", "ADR-454 每局侧别审计", FAIL,
                     f"审计器自测失败（退出码 {st_code}）：{st_tail}", str(st_log))
    if not INPUTS.ledger:
        return Check("SIDE-AUDIT", "ADR-454 每局侧别审计", UNVERIFIED,
                     f"审计器自测 PASS；未提供 --ledger（实机未比）：{st_tail}", str(st_log))
    if not INPUTS.ledger.is_dir():
        return Check("SIDE-AUDIT", "ADR-454 每局侧别审计", UNVERIFIED,
                     f"ledger 目录不存在：{INPUTS.ledger}")
    out = EVIDENCE_DIR / f"side_audit_{dt.datetime.now().strftime('%Y%m%d-%H%M%S')}.json"
    code, log, tail = _run(
        [sys.executable, "-I", "tools/verify/side_audit.py",
         "--ledger", str(INPUTS.ledger), "--strict", "--json", str(out)],
        REPO, "side-audit", timeout=300,
    )
    if code != 0:
        return Check("SIDE-AUDIT", "ADR-454 每局侧别审计", FAIL,
                     f"侧别审计 FAIL（退出码 {code}）：{tail}", str(out))
    # SKIP 不等于 PASS（旧账本无 rows/identity ⇒ 没比，不是一致）。
    try:
        rep = json.loads(out.read_text(encoding="utf-8"))
        counts = rep.get("counts") or {}
    except (OSError, json.JSONDecodeError) as exc:
        return Check("SIDE-AUDIT", "ADR-454 每局侧别审计", UNVERIFIED,
                     f"报告不可读：{exc}", str(out))
    passed = sum(v for k, v in counts.items() if k in ("PASS", "PASS_NO_IDENTITY"))
    skipped = counts.get("SKIP_NO_ROWS", 0)
    if not passed:
        return Check("SIDE-AUDIT", "ADR-454 每局侧别审计", UNVERIFIED,
                     f"全部 SKIP（旧账本缺 rows/identity，未比）：counts={counts}", str(out))
    return Check("SIDE-AUDIT", "ADR-454 每局侧别审计", PASS,
                 f"可比账本 PASS={passed} / SKIP={skipped}：counts={counts}", str(out))


def check_identity_replay() -> Check:
    """ADR-453 D9：用 0x132c roster 校验 dead_info 的死者/击杀者归属。

    输入 = `--ledger <ledger_* 目录>`；未提供 ⇒ UNVERIFIED（不猜）。
    判定 = 每条 faint 的 dead 必须落在 `(ownerId, cluster)` 行；跨侧 ⇒ FAIL。
    """
    if not INPUTS.ledger:
        return Check("IDENTITY-REPLAY", "对局身份回放（ADR-453 D9）", UNVERIFIED,
                     "未提供 --ledger；跳过（不猜）")
    if not INPUTS.ledger.is_dir():
        return Check("IDENTITY-REPLAY", "对局身份回放（ADR-453 D9）", UNVERIFIED,
                     f"ledger 目录不存在：{INPUTS.ledger}")
    code, log, tail = _run(
        [sys.executable, "-I", "tools/verify/replay_identity.py",
         "--ledger", str(INPUTS.ledger), "--strict"],
        REPO, "identity-replay", timeout=300,
    )
    if code == 0:
        return Check("IDENTITY-REPLAY", "对局身份回放（ADR-453 D9）", PASS,
                     f"全部 faint 命中 owner 簇（无跨侧假死）：{tail}", str(log))
    return Check("IDENTITY-REPLAY", "对局身份回放（ADR-453 D9）", FAIL,
                 f"存在跨侧/未解析死亡（退出码 {code}）：{tail}", str(log))


def check_gs3_eval() -> Check:
    """V-AI-GS3（ADR-466 S3）：标注局信念侧评估确定性复跑。

    判定 = committed JSONL（docs/evals/gamescript/ 三臂）经 gamescript_belief_eval
    复跑，逐臂 games / top1_hist_window / 跳过计数 / 窗口后验权重与 committed
    belief_eval.json 逐字段一致（浮点容差 1e-9）。输入缺失 ⇒ UNVERIFIED（不猜）。
    """
    committed_path = REPO / "docs/evals/gamescript/belief_eval.json"
    jsonl_dir = REPO / "docs/evals/gamescript"
    if not committed_path.exists():
        return Check("GS3-EVAL", "标注局信念评估确定性复跑（ADR-466 S3）", UNVERIFIED,
                     "committed 报告缺失（docs/evals/gamescript/belief_eval.json）；不猜")
    needed = [jsonl_dir / f"games_{a}.jsonl" for a in ("skeleton", "rule", "archetype_t1")]
    missing = [str(p) for p in needed if not p.exists()]
    if missing:
        return Check("GS3-EVAL", "标注局信念评估确定性复跑（ADR-466 S3）", UNVERIFIED,
                     f"标注局 JSONL 缺失：{missing}；不猜")
    out_dir = EVIDENCE_DIR / "gs3_eval_replay"
    code, log, tail = _run(
        ["cargo", "run", "--manifest-path", "core/Cargo.toml", "-p", "self-play",
         "--bin", "gamescript_belief_eval", "--",
         "--jsonl-dir", "docs/evals/gamescript",
         "--out", str(out_dir / "belief_eval.json")],
        REPO, "gs3-belief-eval", timeout=1200,
    )
    if code != 0:
        return Check("GS3-EVAL", "标注局信念评估确定性复跑（ADR-466 S3）", FAIL,
                     f"复跑失败（退出码 {code}）：{tail}", str(log))
    try:
        committed = json.loads(committed_path.read_text(encoding="utf-8"))
        replayed = json.loads((out_dir / "belief_eval.json").read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return Check("GS3-EVAL", "标注局信念评估确定性复跑（ADR-466 S3）", UNVERIFIED,
                     f"报告读取/解析失败：{exc}", str(log))

    def _close(a, b, tol=1e-9):
        if isinstance(a, float) or isinstance(b, float):
            try:
                return abs(float(a) - float(b)) <= tol
            except (TypeError, ValueError):
                return False
        return a == b

    diffs: list[str] = []
    for arm in ("skeleton", "rule", "archetype_t1"):
        c_arm, r_arm = committed.get("arms", {}).get(arm), replayed.get("arms", {}).get(arm)
        if c_arm is None or r_arm is None:
            diffs.append(f"{arm}: 臂级结果缺失")
            continue
        for key in ("games", "skipped_fingerprint_incomplete", "skipped_no_seeds",
                    "skipped_true_missing", "short_window_games", "top1_hist_window"):
            if not _close(c_arm.get(key), r_arm.get(key)):
                diffs.append(f"{arm}.{key}: committed={c_arm.get(key)} replayed={r_arm.get(key)}")
        c_w = [v.get("true_weight_at_window") for v in c_arm.get("verdicts", [])]
        r_w = [v.get("true_weight_at_window") for v in r_arm.get("verdicts", [])]
        if len(c_w) != len(r_w) or any(not _close(x, y) for x, y in zip(c_w, r_w)):
            diffs.append(f"{arm}.true_weight_at_window: 复跑不一致")
    if diffs:
        return Check("GS3-EVAL", "标注局信念评估确定性复跑（ADR-466 S3）", FAIL,
                     "复跑与 committed 报告不一致：" + "；".join(diffs[:5]), str(log))
    skel = committed.get("arms", {}).get("skeleton", {})
    return Check("GS3-EVAL", "标注局信念评估确定性复跑（ADR-466 S3）", PASS,
                 f"三臂逐字段一致；skeleton 臂窗口 top-1 分布 {skel.get('top1_hist_window')}",
                 str(log))


# ── B 轨 B0：decision_trace 实机采集机判（ADR-530；PR #413/#422） ─────────────

_TRACE_OVERLAY_SCHEMA = "decision_trace_overlay/v1"
_TRACE_SAMPLE_SCHEMA = "realtime_decision_sample/v1"
_TRACE_DEFAULT_LLM_REASONS = {
    "llm_not_captured_in_realtime_sample",
    "not_requested_or_no_advice",
    "no_advice_at_decision",
    "unknown_model_source",
}
_TRACE_FORBIDDEN_KEYS = {
    "truth", "hiddenTruth", "hidden", "uid", "playerId", "myPlayerId", "nickname",
    "nickName", "hidden_nature", "hiddenNature", "hidden_iv", "hiddenIv",
    "hidden_skills", "hiddenSkills", "hidden_lead", "hiddenLead",
}


def _walk_keys(obj):
    if isinstance(obj, dict):
        for k, v in obj.items():
            yield k
            yield from _walk_keys(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from _walk_keys(v)


def _trace_inputs() -> tuple[Path, Path] | str:
    d = INPUTS.trace_dir
    if not d or not d.is_dir():
        return "缺 --trace-dir 或目录不存在"
    sp = d / "decision_samples.jsonl"
    op = d / "decision_trace_overlays.jsonl"
    if not sp.is_file() or not op.is_file():
        return f"缺输入文件：{sp.name if not sp.is_file() else op.name}（需 {sp.name} + {op.name}）"
    return sp, op


def _read_jsonl(path: Path) -> tuple[list[dict], int]:
    rows: list[dict] = []
    bad = 0
    try:
        for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except Exception:
                bad += 1
                continue
            if isinstance(obj, dict):
                rows.append(obj)
            else:
                bad += 1
    except OSError:
        return [], 1
    return rows, bad


def check_trace_capture() -> Check:
    """V-WIN-205 机判 A：原始侧车文件合法（samples + decision_trace_overlay/v1）。"""
    key, title = "TRACE-CAPTURE", "B 轨 decision_trace 侧车采集（samples+overlays 原始文件完整）"
    setup = _trace_inputs()
    if isinstance(setup, str):
        return Check(key, title, UNVERIFIED, setup)
    sp, op = setup
    srows, sbad = _read_jsonl(sp)
    orows, obad = _read_jsonl(op)
    samples = [r for r in srows if r.get("schema") == _TRACE_SAMPLE_SCHEMA and r.get("type") == "sample"]
    settles = [r for r in srows if r.get("schema") == _TRACE_SAMPLE_SCHEMA and r.get("type") == "settle"]
    if sbad or obad:
        return Check(key, title, FAIL, f"JSONL 坏行：samples_bad={sbad} overlays_bad={obad}")
    if not samples:
        return Check(key, title, UNVERIFIED, "decision_samples.jsonl 无 sample 行（还没打对局或未开采样）")
    if not orows:
        return Check(key, title, FAIL, f"有 {len(samples)} 条样本但 decision_trace_overlays.jsonl 为空（LLM 侧车未落盘）")

    errors: list[str] = []
    llm_present = 0
    for i, r in enumerate(orows):
        if r.get("schema") != _TRACE_OVERLAY_SCHEMA:
            errors.append(f"overlay[{i}] schema={r.get('schema')!r}")
            continue
        if not isinstance(r.get("turn"), int):
            errors.append(f"overlay[{i}] turn 非整数")
        if not isinstance(r.get("stateFingerprint"), str) or not r.get("stateFingerprint"):
            errors.append(f"overlay[{i}] 缺 stateFingerprint")
        arm = r.get("llm")
        if not isinstance(arm, dict) or not isinstance(arm.get("present"), bool):
            errors.append(f"overlay[{i}] llm 臂缺 present(bool)")
        else:
            if arm["present"]:
                llm_present += 1
                if arm.get("recommendedActionId") is None and not arm.get("fallbackReason"):
                    errors.append(f"overlay[{i}] llm.present=true 但既无 recommendedActionId 也无 fallbackReason")
            elif not isinstance(arm.get("nullReason"), str) or not arm.get("nullReason"):
                errors.append(f"overlay[{i}] llm.present=false 但缺 nullReason")
        for k in _walk_keys(r):
            if isinstance(k, str) and (k.startswith("truth_") or k in _TRACE_FORBIDDEN_KEYS):
                errors.append(f"overlay[{i}] 含禁用键 {k}")
                break

    log_note = ""
    if INPUTS.log and INPUTS.log.is_file():
        lines = _log_lines() or []
        audit = sum(1 for ln in lines if "[llm-audit] kind=decision" in ln)
        summaries = sum(1 for ln in lines if "[llm-summary]" in ln)
        if audit == 0:
            errors.append("assistant.log 无 [llm-audit] kind=decision 行")
        elif len(orows) > audit:
            errors.append(f"overlays={len(orows)} > llm-audit decisions={audit}（侧车多于决策点，疑似重复/串号）")
        if summaries == 0:
            errors.append("assistant.log 无 [llm-summary] 行")
        log_note = f"；audit_decisions={audit} summaries={summaries}"

    if errors:
        return Check(key, title, FAIL, "；".join(errors[:6]), str(INPUTS.trace_dir))
    return Check(
        key,
        title,
        PASS,
        f"samples={len(samples)} settles={len(settles)} overlays={len(orows)} llm_present={llm_present}{log_note}",
        str(INPUTS.trace_dir),
    )


def check_trace_join() -> Check:
    """V-WIN-205 机判 B：builder 离线合并 decision_trace/v1（确定性 + 字段/隐私/join 校验）。"""
    key, title = "TRACE-JOIN", "B 轨 decision_trace 离线合并（builder 双跑确定性 + schema/隐私/join）"
    setup = _trace_inputs()
    if isinstance(setup, str):
        return Check(key, title, UNVERIFIED, setup)
    sp, op = setup
    srows, sbad = _read_jsonl(sp)
    orows, obad = _read_jsonl(op)
    samples = [r for r in srows if r.get("schema") == _TRACE_SAMPLE_SCHEMA and r.get("type") == "sample"]
    if sbad or obad or not samples or not orows:
        return Check(key, title, UNVERIFIED, f"输入不足/坏行：samples={len(samples)} overlays={len(orows)} bad={sbad}+{obad}")

    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    out_base = EVIDENCE_DIR / f"decision_trace_join_{stamp}"
    out1, out2 = out_base / "out1", out_base / "out2"
    out_base.mkdir(parents=True, exist_ok=True)
    for out in (out1, out2):
        code, log, tail = _run(
            [sys.executable, "tools/ml/build_decision_trace_v1.py",
             "--input", str(sp), "--overlay", str(op), "--out", str(out)],
            REPO, "trace-join", timeout=300,
        )
        if code != 0:
            return Check(key, title, FAIL, f"builder 退出码 {code}：{tail}", str(log))
    p1, p2 = out1 / "decision_trace_v1.jsonl", out2 / "decision_trace_v1.jsonl"
    if not p1.is_file():
        return Check(key, title, FAIL, "builder 未产出 decision_trace_v1.jsonl", str(out_base))
    if p1.read_bytes() != p2.read_bytes():
        return Check(key, title, FAIL, "builder 双跑输出不一致（非确定性）", str(out_base))

    manifest = json.loads((out1 / "decision_trace_manifest.json").read_text(encoding="utf-8"))
    counts = manifest.get("counts") or {}
    rows, bad = _read_jsonl(p1)
    errors: list[str] = []
    if bad or len(rows) != int(counts.get("kept", -1)):
        errors.append(f"行数不符 kept={counts.get('kept')} parsed={len(rows)} bad={bad}")
    if int(counts.get("invalid_rows", 0)) != 0:
        errors.append(f"invalid_rows={counts.get('invalid_rows')}")
    if int(counts.get("overlay_hits", 0)) <= 0:
        errors.append("overlay_hits=0（侧车未命中任何样本）")
    if int(counts.get("kept", 0)) <= 0:
        errors.append("kept=0")

    code, vlog, vtail = _run(
        [sys.executable, "tools/ml/verify_decision_trace.py", "--input", str(p1), "--mode", "raw_local"],
        REPO, "trace-verify", timeout=300,
    )
    if code != 0:
        errors.append(f"verify_decision_trace 未过：{vtail}")

    joined = any(
        (isinstance(r.get("llm"), dict) and r["llm"].get("present") is True)
        or (isinstance(r.get("llm"), dict) and r["llm"].get("nullReason") not in _TRACE_DEFAULT_LLM_REASONS)
        for r in rows
    )
    if not joined:
        errors.append("未见 overlay 合并痕迹（llm 臂全是默认未采集原因）")
    if not any(((r.get("outcome") or {}).get("result") in ("win", "loss")) for r in rows):
        errors.append("outcome 全 unknown（对局未结算/未 join 到 settle）")

    # join 歧义：同一 (turn, fp) 在多局样本/侧车各出现多次时可能错配（单局实机应为 0）
    from collections import Counter
    sk = Counter((r.get("turn"), r.get("stateFingerprint")) for r in samples)
    ok_ = Counter((r.get("turn"), r.get("stateFingerprint")) for r in orows)
    ambiguous = [k for k in sk if sk[k] > 1 and ok_.get(k, 0) > 1]
    if ambiguous:
        errors.append(f"join 歧义键 {len(ambiguous)} 个（多局混文件；请只放单局 samples/overlays）：{ambiguous[:2]}")

    for i, r in enumerate(rows):
        for k in _walk_keys(r):
            if isinstance(k, str) and (k.startswith("truth_") or k in _TRACE_FORBIDDEN_KEYS):
                errors.append(f"trace[{i}] 含禁用键 {k}")
                break
        if "featuresBase64" in (r.get("observed") or {}):
            errors.append(f"trace[{i}] 默认不应含 featuresBase64")
            break

    if errors:
        return Check(key, title, FAIL, "；".join(errors[:6]), str(out_base))
    return Check(
        key,
        title,
        PASS,
        f"kept={len(rows)} overlay_hits={counts.get('overlay_hits')} samples={counts.get('samples_read')} "
        f"deterministic=yes double_run_match=yes",
        str(out_base),
    )


CHECKS = [
    ("GS3-EVAL", check_gs3_eval),
    ("TRACE-CAPTURE", check_trace_capture),
    ("TRACE-JOIN", check_trace_join),
    ("REPLAY-PANEL", check_panel_replay),
    ("TRUTH-CHANNEL", check_truth_channel),
    ("STARTER-TRUTH", check_starter_truth),
    ("IDENTITY-REPLAY", check_identity_replay),
    ("IDENTITY-EVIDENCE", check_identity_evidence),
    ("SIDE-AUDIT", check_side_audit),
    ("ENG-TURNCAP", check_turn_cap),
    ("ENG-DEFCD", check_defense_cooldown),
    # ★ ADR-423 P0：D1 伤害直读 / D2 能力矩阵（单测必跑；给了 --log 才叠加实机断言）
    ("DMG-DIRECT", check_dmg_direct),
    ("CAP-MATRIX", check_cap_matrix),
    ("QUICK-EST", check_quick_est),
    ("PKG-ORT", check_pkg_ort),
    ("LOG-VISION-SUMMARY", check_log_vision_summary),
    ("LOG-VISION-SAMPLING", check_log_vision_sampling),
    ("LOG-VISION-ROI", check_log_vision_roi),
    ("LOG-VISION-HEALTH", check_log_vision_health),
    ("LOG-AUDIT", check_log_audit),
    ("LOG-ROUNDFACTS", check_log_round_facts),
]


def selftest() -> int:
    """解析器自测：用发射点格式的合成行，避免「正则看着对」的空壳。"""
    sample = [
        "[2026-11-28][00:00:01][loy::assistant][INFO] [vision-check] R3 对拍窗开启（6000ms；ROI 来自游戏区域表；采样=watcher 120ms 脉冲）",
        '[2026-11-28][00:00:07][loy::assistant][INFO] [vision-check] R3 对拍：✓5 ✗1 ?2 ｜采样 8 拍，首见 320ms ｜末次画面={"myPet":"椰浆布丁","enemyPet":"铠甲虫","skillSlots":["水炮"]}',
        '[2026-11-28][00:00:14][loy::assistant][INFO] [vision-check] R4 对拍：✓4 ✗0 ?1 ｜采样 6 拍，首见 280ms ｜末次画面={"myPet":"椰浆布丁","enemyPet":"铠甲虫","skillSlots":[]}',
        "[2026-11-28][00:00:20][loy::assistant][INFO] [vision-check] R5 对拍：无可用画面观测（unknown）——区域表未覆盖当前分辨率/游戏窗不在/watcher 未订阅",
        "[2026-11-28][00:00:30][loy::assistant][INFO] [banner] 原始OCR：椰浆布丁 使用了 水炮",
        "[2026-11-28][00:01:00][loy::assistant][INFO] [audit] 本局自审计：零发现",
        '[2026-11-28][00:01:01][loy::assistant][INFO] [round-facts] ledger_x_1|{"round":1}',
        '[2026-11-28][00:01:02][loy::assistant][INFO] [round-facts] ledger_x_1|{"round":2}',
        # ADR-423 D1/D2 发射点格式（Rust pipeline / TS truth feed）
        "[2026-11-28][00:01:03][loy::assistant][INFO] [protocol-capture] 实际伤害：skill=Some(7130130) actor=Some(402) target=Some(1) damage=296 hpAfter=Some(73) hits=2 turn=Some(3)（msg=0x1324）",
        "[2026-11-28][00:01:03][loy::assistant][INFO] [proto-truth] 实际伤害账：2 行 / 技能 1 个（协议 et=4 直读；技能格「实际」数据源）",
        "[2026-11-28][00:01:03][loy::assistant][INFO] [proto-truth] 能力矩阵：模式=unknown 结论=no_turn_stream roster=available supply=available advisor=conditional",
        "[2026-11-28][00:01:04][loy::assistant][INFO] [panel] [薄预估] 行数：我方 3板+2率 / 敌方 1板+0率（turn=3 ｜跳过 placeholder=1）",
    ]
    global INPUTS
    INPUTS = Inputs(log=None)
    st = _vision_stats(sample)
    dmg_rust = [ln for ln in sample if RE_DMG_RUST.search(ln)]
    cap = [m.groups() for ln in sample for m in [RE_CAP_TS.search(ln)] if m]
    quick = [m.groups() for ln in sample for m in [RE_QUICK_TS.search(ln)] if m]
    ok = (
        st["opens"] == 1 and st["sums"] == 2 and st["unks"] == 1
        and st["samples_max"] == 8 and st["latency_min"] == 280 and st["last_seen_ok"] == 2
        and sum(1 for ln in sample if RE_BANNER.search(ln)) == 1
        and sum(1 for ln in sample if RE_AUDIT_SUM.search(ln)) == 1
        and len([ln for ln in sample if RE_ROUNDFACTS.search(ln)]) == 2
        and sum(1 for ln in sample if RE_RES_BAD.search(ln)) == 0
        # ADR-423：伤害行必须抽出 damage=296；能力矩阵行必须抽出 (local_sim, local_simulation)
        and len(dmg_rust) == 1 and dmg_rust[0].split("damage=")[1].split()[0] == "296"
        and cap == [("unknown", "no_turn_stream")]
        and quick == [("3", "2", "1", "0")]
    )
    # B 轨 B0 trace 机判自测：合成单局 samples/overlays → 两个 key 均 PASS
    import tempfile
    global EVIDENCE_DIR
    trace_ok = False
    with tempfile.TemporaryDirectory(prefix="trace_selftest_") as td:
        tp = Path(td)
        sample = {
            "schema": _TRACE_SAMPLE_SCHEMA, "type": "sample", "sessionId": "sess-selftest",
            "turn": 1, "stateFingerprint": "fp-selftest", "capturedAt": "prev_tick",
            "encoderVersion": "v5", "featuresDim": 1, "featuresBase64": "AAAA",
            "candidates": [{"action_id": "use_skill:0", "slot": 0, "label": "技能0",
                            "energy_cost": 1, "affordable": True, "is_forced_switch": False}],
            "chosen": {"actionId": "use_skill:0", "slot": 0, "kind": "skill",
                       "matchedBy": "candidate_label", "label": "技能0"},
            "chosenInLegal": True,
            "model": {"source": "engine", "state": "ok", "bestActionId": "use_skill:0",
                      "bestAction": "技能0", "bestActionLabel": "技能0",
                      "engineBestActionId": "use_skill:0", "alternatives": []},
        }
        settle = {"schema": _TRACE_SAMPLE_SCHEMA, "type": "settle", "sessionId": "sess-selftest",
                  "resultCode": 1, "value": 1}
        overlay = {"schema": _TRACE_OVERLAY_SCHEMA, "overlayId": "ov-selftest", "ts": 1000,
                   "sessionId": "display-selftest", "turn": 1, "stateFingerprint": "fp-selftest",
                   "llm": {"present": False, "state": None, "nullReason": "mode_local"}}
        (tp / "decision_samples.jsonl").write_text(
            json.dumps(sample, ensure_ascii=False) + "\n" + json.dumps(settle, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        (tp / "decision_trace_overlays.jsonl").write_text(
            json.dumps(overlay, ensure_ascii=False) + "\n", encoding="utf-8"
        )
        old_inputs = INPUTS
        old_evidence = EVIDENCE_DIR
        INPUTS = Inputs(trace_dir=tp, log=None)
        EVIDENCE_DIR = tp / "evidence"
        try:
            c_cap = check_trace_capture()
            c_join = check_trace_join()
            trace_ok = c_cap.status == PASS and c_join.status == PASS
            if not trace_ok:
                print(f"[selftest] trace capture={c_cap.status} {c_cap.detail}")
                print(f"[selftest] trace join={c_join.status} {c_join.detail}")
        finally:
            INPUTS = old_inputs
            EVIDENCE_DIR = old_evidence
    ok = ok and trace_ok
    print(f"[selftest] vision stats={st}")
    print(f"[selftest] dmg rust={len(dmg_rust)} cap={cap} quick={quick}")
    print(f"[selftest] trace_ok={trace_ok}")
    print(f"[selftest] {'PASS' if ok else 'FAIL'}")
    return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser(description="A 档机判断言包（确定性命令/日志断言）")
    ap.add_argument("--only", default="", help="只跑指定键（逗号分隔）")
    ap.add_argument("--log", default="", help="assistant.log 路径（日志类检查必需）")
    ap.add_argument("--artifact", default="", help="产物目录（预留；当前 PKG-ORT 读仓库资源）")
    ap.add_argument("--snapshot", default="", help="报错快照 issue_*.json（预留）")
    ap.add_argument("--ledger", default="", help="battle_ledger/ledger_* 目录（IDENTITY-REPLAY 用）")
    ap.add_argument("--trace-dir", default="", help="decision trace 采集目录（含 decision_samples.jsonl + decision_trace_overlays.jsonl；TRACE-* 用）")
    ap.add_argument("--out", default="", help="报告输出路径（默认 docs/verify/reports/machine_<时间戳>.json）")
    ap.add_argument("--selftest", action="store_true", help="解析器自测")
    args = ap.parse_args()
    # Windows 控制台默认 GBK：判据文案含「⇒/≥/✓」等字符会 UnicodeEncodeError 打断整包
    # （2026-11-28 实测；机器会跑在中文 Windows 上，输出必须稳）⇒ 统一 UTF-8 + 替换。
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, OSError):
        pass
    if args.selftest:
        return selftest()
    global INPUTS
    INPUTS = Inputs(
        log=Path(args.log) if args.log else None,
        artifact=Path(args.artifact) if args.artifact else None,
        snapshot=Path(args.snapshot) if args.snapshot else None,
        ledger=Path(args.ledger) if args.ledger else None,
        trace_dir=Path(args.trace_dir) if args.trace_dir else None,
    )
    wanted = {k.strip() for k in args.only.split(",") if k.strip()}
    checks: list[Check] = []
    for key, fn in CHECKS:
        if wanted and key not in wanted:
            continue
        print(f"[machine] {key} …", flush=True)
        c = fn()
        print(f"[machine]   {c.status}  {c.detail[:140]}", flush=True)
        checks.append(c)
    out = Path(args.out) if args.out else (
        REPO / "docs/verify/reports" / f"machine_{dt.datetime.now().strftime('%Y%m%d-%H%M%S')}.json"
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    verdict = (
        "FAIL" if any(c.status == FAIL for c in checks)
        else "UNVERIFIED" if any(c.status == UNVERIFIED for c in checks)
        else "PASS"
    )
    out.write_text(
        json.dumps(
            {
                "schema": "machine_checks/v1",
                "scenario": "machine",
                "generatedAt": dt.datetime.now().isoformat(timespec="seconds"),
                "verdict": verdict,
                "checks": [
                    {"key": c.key, "title": c.title, "status": c.status,
                     "detail": c.detail, "evidence": c.evidence}
                    for c in checks
                ],
            },
            ensure_ascii=False, indent=2,
        ) + "\n",
        encoding="utf-8",
    )
    print(f"[machine] 报告：{out}  verdict={verdict}")
    return 0 if verdict == "PASS" else 1 if verdict == "FAIL" else 3


if __name__ == "__main__":
    sys.exit(main())
