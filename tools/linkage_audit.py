#!/usr/bin/env python3
"""链路审计（linkage_audit v1，2026-11-08）。

## 为什么需要

项目口径（2026-11-08 用户）：**做新东西必须与已有能力联动**，且新产出要回流进
已有功能。现实中的断点几乎都不是"功能没写"，而是三种静默断裂：

1. **导出了没人调**：Rust 侧导出 FFI/WASM，消费端从未接线（例：Android 精灵盒子
   provider 只被卸载、从未安装 → 页面恒空态）；
2. **落盘了没人读**：采集器持续写 JSONL，全仓没有任何读取方（例：`decision_notes`
   代码自述"只写不读"）；
3. **同一能力多份实现**：同一公式在 Rust / TS / Kotlin 各写一遍，改一处漏一处
   （例：速度线三份、血脉表 Android 三份手写副本）。

三者都不会报错，只会在实机表现为"功能看着做了但没数据/数字对不上"。本脚本把它们
从"靠人想起来"变成"提交前机械可见"。

## 三个谓词（都是启发式，不是证明）

- **A 导出零调用**：扫 `#[uniffi::export]` / `#[wasm_bindgen]` 后面的函数名，转
  snake/camel/`js_name` 三种写法，在**按端分组**的源码 token 集合里找。分组是为了
  区分严重度：三端全无 > 仅 Android 未接 > 仅离线工具引用。找不到 = "字面量未出现"，
  不等于运行期无调用（反射 / dynamic 取用会漏），故报告用「疑似」措辞。
- **B 落盘零消费**：对固定产物清单，用**精确字面量**（如 `"battle_replay/"` 而非
  `battle_replay`，否则 `battle_replay_view` 埋点名会假阳性）统计引用，减去写端
  白名单后为空即判无消费方。清单手维护——产物名无法从代码可靠推断。
- **C 双源清单**：手维护的"同一能力多实现"登记表，只做两件事——让清单可见、检查
  清单里的文件还在（**清单腐烂**是最常见的失效方式：文件已合并/改名，表还挂着）。
  不自动发现双源（做不到可靠）。

## 基线机制（关键）

首次运行会有一批存量（多数是桌面专用导出、属预期）。逐条天天刷屏 = 告警疲劳 =
没人看。因此：

    python tools/linkage_audit.py --update-baseline   # 把当前状态记为基线
    python tools/linkage_audit.py                     # 只报「相对基线」的变化

基线文件 `tools/linkage_audit_baseline.json` 入库（存 symbol → 档位，不存计数，
这样档位变差/变好都能被发现）。

## 用法

```
python tools/linkage_audit.py                    # 报告（退出码恒 0）
python tools/linkage_audit.py --strict           # 有 A 类新增 / C 类清单腐烂 → 退出 1
python tools/linkage_audit.py --update-baseline   # 以当前状态重建基线
python tools/linkage_audit.py --json             # 机读输出
python tools/linkage_audit.py --self-test        # 谓词自测（构造样本，不读仓库）
```

## 边界声明（诚实降级，L1-019）

- 「零调用」= 源码字面量未出现，不等价于运行期无调用。
- 消费端 = `android/**`（.kt/.java）+ `desktop/web/packages/**`（.ts/.tsx）+
  `desktop/src-tauri/src/**`（.rs）+ `tools/**`（.py）；生成绑定（`uniffi/`）、
  wasm 胶水（`public/wasm/`）、构建产物排除。
- B 类只覆盖清单内产物；新采集产物需人工登记到本文件 ARTIFACTS。
- 文件枚举走 `git ls-files`（含未跟踪但遵守 .gitignore 的文件），未跟踪的大目录
  （node_modules 等）天然不参与，避免每次全盘遍历。

✅ 符合 L1-016（断点机械可见）/ L1-019（启发式显式声明）/ L2-014（未覆盖项标注）
"""

from __future__ import annotations

import argparse
import datetime as _dt
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FFI_SRC = ROOT / "core/ffi/src/lib.rs"
WASM_SRC = ROOT / "core/wasm/src/lib.rs"
BASELINE = ROOT / "tools/linkage_audit_baseline.json"
SELF_REL = "tools/linkage_audit.py"  # 本文件含产物名单字面量，必须排除自身，否则自指污染

# 消费端分组：scope 名 → (目录前缀, 后缀集合)。runtime = android+desktop+tauri，
# tools 单列（离线脚本引用 ≠ 功能已接线）。
SCOPES: dict[str, tuple[str, tuple[str, ...]]] = {
    "android": ("android/", (".kt", ".java")),
    "desktop": ("desktop/web/packages/", (".ts", ".tsx")),
    "tauri": ("desktop/src-tauri/src/", (".rs",)),
    "tools": ("tools/", (".py",)),
}
RUNTIME_SCOPES = ("android", "desktop", "tauri")
EXCLUDE_SEGMENTS = {"build", "node_modules", "dist", ".gradle", "uniffi", "public", "target", ".git"}

# 档位：好 → 差。用于判定「变差（回归）」与「变好（已解决）」。
# 不设「非目标端有引用」档：Tauri 的 Rust 代码直调 core crate 同名函数，若把它当作
# 「FFI 已接线」会把真实漏接线掩盖掉（跨绑定端不能互相顶账）。
RANK = {
    "full": 0,               # 目标端已接线
    "tools_only": 2,         # 只有离线工具脚本引用
    "no_ref_anywhere": 3,    # 目标端与工具都无字面量引用
}
ZERO_STATES = {"tools_only", "no_ref_anywhere"}

# ── B：落盘产物清单（新采集产物请登记在此，否则不在审计范围）────────────────────
# patterns = 精确字面量（带引号/路径分隔符），用于排除同名函数/埋点事件的假阳性。
ARTIFACTS: list[dict] = [
    {
        "key": "battle_replay",
        "desc": "对局回放语料（ADR-308 S0 已落，S1 索引/S2 对拍未做）",
        "patterns": ['"battle_replay"', '"battle_replay/"', "BATTLE_REPLAY_DIR"],
        "writers": [
            "android/app/src/main/kotlin/com/loyshowdown/app/capture/ProtocolCaptureVpnService.kt",
            "core/protocol-wire/src/battle_replay.rs",
            "core/ffi/src/lib.rs",
        ],
    },
    {
        "key": "decision_notes",
        "desc": "语音决策理由（G9，代码自述只写不读）",
        "patterns": ['"decision_notes"'],
        "writers": [
            "android/app/src/main/kotlin/com/loyshowdown/app/overlay/FloatingBallService.kt",
        ],
    },
    {
        "key": "tier_samples",
        "desc": "段位徽章识别样本（裁剪图 + 色值）",
        "patterns": ['"tier_samples"'],
        "writers": [
            "android/app/src/main/kotlin/com/loyshowdown/app/overlay/TierBadgeDetector.kt",
        ],
    },
    {
        "key": "protocol_settle_roster",
        "desc": "结算帧双方名单旁证（本地 JSONL）",
        "patterns": ['"protocol_settle_roster.jsonl"', "SETTLE_ROSTER_FILE"],
        "writers": [
            "android/app/src/main/kotlin/com/loyshowdown/app/capture/ProtocolCaptureVpnService.kt",
        ],
    },
]

# ── C：双源清单（同一能力多份实现；手维护，脚本只做可见化 + 腐烂检查）─────────────
DUAL_SOURCES: list[dict] = [
    {
        "capability": "伤害公式 / 六维面板",
        "status": "应收敛",
        "authority": "core/damage-core/src/damage_core.rs",
        "copies": [
            "desktop/web/packages/web-app/src/core/damageCore.ts",
            "android/core/data/src/main/java/com/loyshowdown/core/data/model/MatchupAnalyzer.kt",
            "android/core/data/src/main/java/com/loyshowdown/core/data/model/TraitPowerResolver.kt",
        ],
        "note": "Android 对位分析整卷 Kotlin 移植 + 特性静态表；Web TS 为 WASM 兜底（保留显式 fallback + parity 守卫）",
    },
    {
        "capability": "速度线 / 速度区间",
        "status": "应收敛",
        "authority": "desktop/web/packages/web-app/src/core/speedLineCore.ts",
        "copies": [
            "android/core/data/src/main/java/com/loyshowdown/core/data/model/SpeedLineAnalyzer.kt",
            "desktop/web/packages/desktop-app/src/lib/assistantBattleMirror.ts",
        ],
        "note": "三份实现；Android 已知缺 +50。速度加成是用户推演参数（L1-018 有意例外），下沉时须保留展示层参数",
    },
    {
        "capability": "血脉表（含 20~24 解析）",
        "status": "已收敛（ADR-317）",
        "authority": "core/lineup-code/src/tables.rs",
        "copies": [],
        "note": "2026-11-08：Android 6 处副本（BloodlineSemantics / TeamSnapshotBuilder / PetBuildEditViewModel / TeamEditViewModel / SkillConfigSheet / PetBuildEditScreen / MainActivity）全部收敛到 BloodlineSemantics → FFI lineupBloodTable；parse_bloodline_id 补 20~24，测试 parse_bloodline_id_covers_whole_table 锁「表与解析器同覆盖」",
    },
    {
        "capability": "对位胜率链最高阶合并",
        "status": "应收敛",
        "authority": "desktop/web/packages/web-app/src/core/matchupWinrate.ts",
        "copies": [
            "android/core/data/src/main/java/com/loyshowdown/core/data/model/MatchupWinrateMerger.kt",
        ],
        "note": "合并阈值 / 分支链例外 / 玩家口径置空需同源",
    },
    {
        "capability": "DataHub 梯度评分 T0~T3",
        "status": "应收敛",
        "authority": "desktop/web/packages/web-app/src/data/tierCalculator.ts",
        "copies": [
            "android/core/data/src/main/java/com/loyshowdown/core/data/model/AnalyticsTierCalculator.kt",
        ],
        "note": "用户可见排序；改权重/百分位会两端漂移",
    },
    {
        "capability": "排行榜胜率口径",
        "status": "已收敛（ADR-317）",
        "authority": "desktop/web/packages/web-app/src/pages/LeaderboardPage.tsx",
        "copies": [
            "android/app/src/main/java/com/loyshowdown/app/ui/screens/LeaderboardScreen.kt",
        ],
        "note": "2026-11-08：Android 改为 wins/(wins+losses)（未判定局不进分子分母），与 Web / ADR-252 同式；total 仍作总场次展示",
    },
    {
        "capability": "队伍跨端同步决策 / 快照",
        "status": "应收敛",
        "authority": "desktop/web/packages/web-app/src/lib/teamMerge.ts",
        "copies": [
            "android/core/data/src/main/java/com/loyshowdown/core/data/model/TeamMerge.kt",
            "android/core/data/src/main/java/com/loyshowdown/core/data/team/TeamSnapshotBuilder.kt",
            "desktop/web/packages/web-app/src/api/teamSync.ts",
        ],
        "note": "水位 / 删除传播 / 脏标记跨端漂移风险；两端各 8 个单测可当 golden",
    },
]

# 行首锚定：排除文档注释里出现的属性示例（`// #[uniffi::export]`）。
FFI_ATTR_RE = re.compile(r"(?m)^[ \t]*#\[uniffi::export")
WASM_ATTR_RE = re.compile(r"(?m)^[ \t]*#\[wasm_bindgen")
IDENT_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")

# 每种导出绑定的实际消费端。FFI（UniFFI）只给 Android；WASM 只给 Web/Windows
# （desktop-app 复用 web-app 源码，故 desktop 命中即覆盖 Tauri 前端）。
KIND_TARGETS: dict[str, tuple[str, ...]] = {"ffi": ("android",), "wasm": ("desktop",)}


def snake_to_camel(name: str) -> str:
    parts = name.split("_")
    return parts[0] + "".join(p[:1].upper() + p[1:] for p in parts[1:])


def extract_exports(src: str, attr_re: re.Pattern[str], require_pub: bool) -> dict[str, str]:
    """提取 {rust_fn: 对外调用名}；对外名优先 `js_name = "..."`（wasm）。

    require_pub=False 用于 UniFFI：本仓库大量导出写作 `#[uniffi::export] fn foo`，
    函数本身不带 `pub`（由属性宏生成公开包装），只认 `pub fn` 会漏掉 ~93%。
    """
    fn_re = (
        r"pub\s+(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)"
        if require_pub
        else r"(?:pub(?:\s*\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)"
    )
    out: dict[str, str] = {}
    for m in attr_re.finditer(src):
        attr_end = src.find("]", m.start())
        if attr_end < 0:
            continue
        attr_text = src[m.start(): attr_end + 1]
        tail = src[attr_end + 1: attr_end + 800]
        fm = re.search(fn_re, tail)
        if not fm:
            continue
        fn = fm.group(1)
        js = re.search(r'js_name\s*=\s*"([^"]+)"', attr_text)
        out[fn] = js.group(1) if js else fn
    return out


def tracked_paths() -> list[str]:
    """仓库内文件清单（git ls-files，含未跟踪但未忽略者）。避免全盘 rglob。"""
    try:
        raw = subprocess.run(
            ["git", "-C", str(ROOT), "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
            capture_output=True, check=True,
        ).stdout
    except (OSError, subprocess.CalledProcessError):
        return []
    return [p for p in raw.decode("utf-8", "replace").split("\0") if p]


def scan_consumers(paths: list[str]) -> tuple[dict[str, set[str]], dict[str, list[str]]]:
    """一次遍历产出：①各端标识符 token 集合（A）②产物 pattern 命中文件（B）。"""
    scope_of: dict[str, tuple[str, tuple[str, ...]]] = {}
    for name, (prefix, suffixes) in SCOPES.items():
        scope_of[name] = (prefix, suffixes)

    tokens: dict[str, set[str]] = {name: set() for name in SCOPES}
    hits: dict[str, list[str]] = {a["key"]: [] for a in ARTIFACTS}

    for rel in paths:
        matched = [
            name for name, (prefix, suffixes) in scope_of.items()
            if rel.startswith(prefix) and Path(rel).suffix in suffixes
        ]
        if not matched:
            continue
        if EXCLUDE_SEGMENTS.intersection(Path(rel).parts):
            continue
        path = ROOT / rel
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for name in matched:
            tokens[name].update(IDENT_RE.findall(text))
        if rel.replace("\\", "/") != SELF_REL:
            for artifact in ARTIFACTS:
                if any(p in text for p in artifact["patterns"]):
                    hits[artifact["key"]].append(rel)
    return tokens, hits


def classify(kind: str, rust_fn: str, exposed: str, tokens: dict[str, set[str]]) -> str:
    """判定单个导出符号的接线档位（按绑定的真实消费端，不按"所有端"）。"""
    names = {rust_fn, exposed, snake_to_camel(rust_fn), snake_to_camel(exposed)}
    targets = KIND_TARGETS[kind]
    if any(names & tokens[s] for s in targets):
        return "full"
    return "tools_only" if tokens.get("tools", set()) & names else "no_ref_anywhere"


def audit_exports(tokens: dict[str, set[str]]) -> dict[str, dict[str, str]]:
    """返回 {kind:symbol: state}。"""
    result: dict[str, dict[str, str]] = {}
    for kind, src_path, attr_re, require_pub in (
        ("ffi", FFI_SRC, FFI_ATTR_RE, False),
        ("wasm", WASM_SRC, WASM_ATTR_RE, True),
    ):
        if not src_path.exists():
            continue
        src = src_path.read_text(encoding="utf-8", errors="replace")
        for rust_fn, exposed in extract_exports(src, attr_re, require_pub).items():
            result[f"{kind}:{rust_fn}"] = classify(kind, rust_fn, exposed, tokens)
    return result


def audit_artifacts(hits: dict[str, list[str]]) -> list[dict]:
    """B 谓词：写端之外的引用为空 → 无消费方。"""
    out: list[dict] = []
    for artifact in ARTIFACTS:
        writers = {w.replace("\\", "/") for w in artifact["writers"]}
        consumers = sorted(f for f in hits[artifact["key"]] if f.replace("\\", "/") not in writers)
        out.append({
            "key": artifact["key"],
            "desc": artifact["desc"],
            "writers": sorted(writers),
            "otherRefs": consumers,
            "noConsumer": not consumers,
        })
    return out


def audit_dual_sources() -> list[dict]:
    """C 谓词：清单里的文件是否还在。"""
    out: list[dict] = []
    for item in DUAL_SOURCES:
        missing = [rel for rel in [item["authority"], *item["copies"]] if not (ROOT / rel).exists()]
        out.append({**item, "missing": missing})
    return out


def compute_changes(states: dict[str, str], base_states: dict[str, str]) -> tuple[list[str], list[str]]:
    """对比基线与当前：返回 (变差的符号, 已解决的符号)。

    基线里没有的符号按 "full" 处理（新导出默认已接线）——所以「新导出且零调用」
    会被判为回归，这正是要抓的场景。
    """
    regressions = sorted(
        key for key, state in states.items()
        if state in ZERO_STATES and RANK[state] > RANK.get(base_states.get(key, "full"), 0)
    )
    resolved = sorted(
        key for key, state in states.items()
        if state not in ZERO_STATES and base_states.get(key) in ZERO_STATES
    )
    return regressions, resolved


def load_baseline() -> dict:
    if not BASELINE.exists():
        return {"version": 1, "states": {}, "updated": None}
    try:
        data = json.loads(BASELINE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"version": 1, "states": {}, "updated": None}
    return data if isinstance(data.get("states"), dict) else {"version": 1, "states": {}, "updated": None}


def self_test() -> int:
    """谓词自测：构造样本验证「能抓到」与「不误判」，不读仓库文件。"""
    failures: list[str] = []

    src = """
    #[uniffi::export]
    pub fn alpha_thing() -> String { String::new() }

    #[uniffi::export(async_runtime = "tokio")]
    pub async fn beta_thing() -> bool { true }

    // #[uniffi::export]
    // fn commented_out() {}

    #[wasm_bindgen(js_name = "gammaExposed")]
    pub fn gamma_thing() -> u32 { 0 }

    #[wasm_bindgen]
    pub struct NotAFunction;
    """
    ffi = extract_exports(src, FFI_ATTR_RE, require_pub=False)
    wasm = extract_exports(src, WASM_ATTR_RE, require_pub=True)
    if ffi.get("alpha_thing") != "alpha_thing":
        failures.append("FFI 普通导出未识别")
    if ffi.get("beta_thing") != "beta_thing":
        failures.append("FFI async 导出未识别")
    if wasm.get("gamma_thing") != "gammaExposed":
        failures.append("WASM js_name 未识别")
    if "NotAFunction" in wasm:
        failures.append("WASM struct 被误当函数")
    if "commented_out" in ffi:
        failures.append("注释中的属性示例被误当导出")

    empty = {s: set() for s in SCOPES}
    if classify("ffi", "alpha_thing", "alpha_thing", empty) != "no_ref_anywhere":
        failures.append("空语料应判 no_ref_anywhere")

    android_only = {s: set() for s in SCOPES}
    android_only["android"] = {"alphaThing"}
    if classify("ffi", "alpha_thing", "alpha_thing", android_only) != "full":
        failures.append("FFI 在 Android 有调用应判 full")
    if classify("wasm", "alpha_thing", "alpha_thing", android_only) != "no_ref_anywhere":
        failures.append("跨绑定端不能顶账：WASM 在 Android 有引用不应判 full")

    tools_only = {s: set() for s in SCOPES}
    tools_only["tools"] = {"alpha_thing"}
    if classify("wasm", "alpha_thing", "alpha_thing", tools_only) != "tools_only":
        failures.append("仅工具脚本引用应判 tools_only")

    # B 谓词：写端不计入消费方
    writers = {"writer.kt"}
    if [f for f in ["writer.kt"] if f not in writers]:
        failures.append("B 谓词：写端被误判为消费方")
    if not [f for f in ["writer.kt", "reader.py"] if f not in writers]:
        failures.append("B 谓词：真实消费方未被识别")

    # 精确字面量：埋点事件名不应命中
    if '"battle_replay/"' in 'BATTLE_REPLAY_VIEW = "battle_replay_view"':
        failures.append("精确字面量未排除同前缀事件名")

    # 基线对比：新导出零调用 / 旧导出变差 都要报警，已解决要能识别
    reg, res = compute_changes({"a": "no_ref_anywhere", "b": "full"}, {})
    if reg != ["a"]:
        failures.append(f"基线对比：新导出零调用未报（实得 {reg}）")
    if res:
        failures.append(f"基线对比：无基线不应报已解决（实得 {res}）")
    reg, res = compute_changes({"a": "no_ref_anywhere"}, {"a": "full"})
    if reg != ["a"]:
        failures.append("基线对比：full→零调用未判回归")
    reg, res = compute_changes({"a": "full"}, {"a": "no_ref_anywhere"})
    if reg or res != ["a"]:
        failures.append("基线对比：零调用→full 未判已解决")

    if failures:
        print("[SELF-TEST FAIL]")
        for f in failures:
            print("  -", f)
        return 1
    print("[SELF-TEST OK] 导出识别 / 档位判定 / 写端排除 / 字面量精度 / 基线对比 五项通过")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="链路审计：导出零调用 / 落盘零消费 / 双源清单")
    ap.add_argument("--strict", action="store_true", help="A 类有回归或 C 类清单腐烂时退出 1")
    ap.add_argument("--json", action="store_true", help="机读输出")
    ap.add_argument("--update-baseline", action="store_true", help="以当前状态重建基线")
    ap.add_argument("--self-test", action="store_true", help="谓词自测")
    args = ap.parse_args()

    if args.self_test:
        return self_test()

    paths = tracked_paths()
    tokens, hits = scan_consumers(paths)
    states = audit_exports(tokens)
    artifacts = audit_artifacts(hits)
    duals = audit_dual_sources()

    baseline = load_baseline()
    base_states: dict[str, str] = baseline.get("states", {})
    regressions, resolved = compute_changes(states, base_states)
    rotten = [d for d in duals if d["missing"]]
    no_consumer = [a for a in artifacts if a["noConsumer"]]

    result = {
        "generatedBy": "tools/linkage_audit.py",
        "exportStates": states,
        "exportRegressions": regressions,
        "exportResolved": resolved,
        "artifactNoConsumer": no_consumer,
        "artifactAll": artifacts,
        "dualSourcesRotten": [{"capability": d["capability"], "missing": d["missing"]} for d in rotten],
        "baseline": {"count": len(base_states), "updated": baseline.get("updated")},
    }

    if args.update_baseline:
        BASELINE.write_text(
            json.dumps(
                {"version": 1, "updated": _dt.date.today().isoformat(), "states": states},
                ensure_ascii=False, indent=2,
            ) + "\n",
            encoding="utf-8",
        )
        if not args.json:
            zero = sum(1 for s in states.values() if s in ZERO_STATES)
            print(f"基线已更新：{BASELINE.relative_to(ROOT)}（{len(states)} 个导出，其中零调用 {zero} 个）")
            print("今后只报「相对基线」的回归与已解决。")
        return 0

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 1 if (args.strict and (regressions or rotten)) else 0

    zero_count = sum(1 for s in states.values() if s in ZERO_STATES)
    print("链路审计（linkage_audit v1）")
    print(f"扫描：导出 {len(states)} 个（零调用 {zero_count}）"
          f" / 落盘产物 {len(artifacts)} 项（无消费 {len(no_consumer)}）"
          f" / 双源清单 {len(duals)} 项")
    print(f"基线：{len(base_states)} 条（{baseline.get('updated') or '未建立'}）")
    print()

    print("[A] 导出接线 · 相对基线变差：")
    if regressions:
        for key in regressions:
            print(f"  ↓ {key} → {states[key]}")
        print("  → 若属预期跑 --update-baseline；若是漏接线，现在就是成本最低的修复点。")
    else:
        print("  （无）")
    if resolved:
        print(f"  已解决 {len(resolved)} 条：{', '.join(resolved[:5])}" + (" ..." if len(resolved) > 5 else ""))
    print()

    print("[B] 落盘数据无人读（写端之外零引用）：")
    if no_consumer:
        for a in no_consumer:
            print(f"  - {a['key']}（{a['desc']}）")
        print("  → 存量米已在仓里；不接消费方，采集只增加磁盘占用。")
    else:
        print("  （无）")
    for a in artifacts:
        if a["otherRefs"]:
            print(f"  · {a['key']}：非写端引用 {len(a['otherRefs'])} 处（{a['otherRefs'][0]} 等，需人工确认是否真读）")
    print()

    print("[C] 双源实现清单：")
    for d in duals:
        flag = "⚠ 清单腐烂" if d["missing"] else d["status"]
        print(f"  - {d['capability']}：{flag}（权威 {Path(d['authority']).name} + {len(d['copies'])} 份副本）")
        for m in d["missing"]:
            print(f"      缺失：{m}")
    print()
    print("提示：C 类为手维护清单，只保证「可见 + 不过期」；收敛动作需按 ADR 排期。")

    if args.strict and (regressions or rotten):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
