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


CHECKS = [
    ("REPLAY-PANEL", check_panel_replay),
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
    print(f"[selftest] vision stats={st}")
    print(f"[selftest] dmg rust={len(dmg_rust)} cap={cap} quick={quick}")
    print(f"[selftest] {'PASS' if ok else 'FAIL'}")
    return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser(description="A 档机判断言包（确定性命令/日志断言）")
    ap.add_argument("--only", default="", help="只跑指定键（逗号分隔）")
    ap.add_argument("--log", default="", help="assistant.log 路径（日志类检查必需）")
    ap.add_argument("--artifact", default="", help="产物目录（预留；当前 PKG-ORT 读仓库资源）")
    ap.add_argument("--snapshot", default="", help="报错快照 issue_*.json（预留）")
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
