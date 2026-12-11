#!/usr/bin/env python3
"""测试夹具清单闸（缺夹具 = 红 · 公开仓剥除口径单源）。

背景：公开仓导出策略剥离 `tests/fixtures`、`tests/golden` 与游戏数据表
（tools/opensource/sync_public.py STRIP_GLOBS / ADR-248 L3），公开 clone 跑
`cargo test` 必然缺夹具。缺夹具的测试统一「显式跳过」（tools/test_support/
fixture_gate.rs 打 [fixture-skip] 标记），本脚本的清单是「测试 → 夹具」矩阵的
单一真相源：

- `--check`（默认）：①清单内夹具私有仓必须齐全（缺 = 红，防误删后测试静默跳过腐烂）；
  ②消费者必须仍在引用对应夹具文件名（防改名漂移）；③扫描 core 测试/源码里的夹具
  引用，命中文件必须已在清单消费者里（防新增夹具依赖不入账）；④随公开仓出货的
  消费者必须带 fixture_gate 跳过接线（防公开仓 cargo test 常红）。
- `--list`：打印矩阵与「公开仓将跳过哪些测试」清单（跳过可计数性的来源）。
- `--pack <out.zip>`：按 `pack: true` 条目生成协作夹具补丁包（README + SHA256SUMS）。
- `--public-stage <dir>`：对照公开仓导出树校验「该没的没、该有的有」——能抓住
  剥离配置失效（例：`stage_c_double_source*` 无 `*/` 前缀的基名剥离 bug）。

用法：
    python -I tools/guards/check_test_fixtures.py --check
    python -I tools/guards/check_test_fixtures.py --list
    python -I tools/guards/check_test_fixtures.py --pack docs/collab/test_fixtures_<date>.zip
    python -I tools/guards/check_test_fixtures.py --check --public-stage ../_loy_public_stage

退出码：0 通过 / 1 违规 / 2 用法错误。
"""

from __future__ import annotations

import argparse
import hashlib
import re
import sys
import zipfile
from datetime import date
from pathlib import Path

TAG = "[fixtures]"
ROOT = Path(__file__).resolve().parents[2]

# 字段语义：
#   fixture         夹具路径（仓库相对）
#   consumers       读取该夹具的源码（仓库相对）；其一须含 fixture 文件名（防漂移）
#   doc_refs        仅文档/注释引用该夹具的源码（漂移检查照做，不要求跳过接线）
#   in_public       公开仓导出树里应否存在：absent / present
#   consumer_public 消费者在公开仓的形态：
#                   shipped-skip（随仓出货，缺夹具显式跳过）/ stripped（整文件剥离）/
#                   self-generate（缺文件自动生成）/ feature-gated（特性门后随仓出货）/
#                   shipped（随仓出货且夹具也在）/ private-only（私有仓整目录不出货）
#   pack            是否进协作夹具补丁包（默认 false；游戏数值表/采集证据一律 false）
#   note            口径备注
FIXTURES: list[dict] = [
    # ── battle-core ──────────────────────────────────────────────
    {
        "fixture": "core/battle-core/tests/golden/k0_damage_parity.json",
        "consumers": ["core/battle-core/tests/k0_damage_parity.rs"],
        "in_public": "absent",
        "consumer_public": "shipped-skip",
        "pack": True,
        "note": "k0 伤害公式 JS 原件对拍快照（3026 例，seed 20261128；与 collab formula_cases.jsonl 同源）",
    },
    {
        "fixture": "core/battle-core/tests/golden/state_encoder_v8_golden.json",
        "consumers": ["core/battle-core/tests/state_encoder_golden.rs"],
        "in_public": "absent",
        "consumer_public": "self-generate",
        "pack": False,
        "note": "缺文件测试自动生成并落盘，无需下发",
    },
    # ── 游戏数据表（seed_data，ADR-248 L3，默认不随协作包下发）────
    {
        "fixture": "assets/seed_data/skills.json",
        "consumers": [
            "core/battle-core/tests/trait_power_sweep.rs",
            "core/lineup-analysis/tests/analysis_fixture.rs",
        ],
        "in_public": "absent",
        "consumer_public": "shipped-skip",
        "pack": False,
        "note": "游戏技能数值表（L3）；是否给协作方待用户拍板，默认不给",
    },
    {
        "fixture": "assets/seed_data/pets.json",
        "consumers": ["core/lineup-analysis/tests/analysis_fixture.rs"],
        "in_public": "absent",
        "consumer_public": "shipped-skip",
        "pack": False,
        "note": "游戏图鉴数值表（L3）；同 skills.json 口径",
    },
    {
        "fixture": "assets/seed_data/gamescript_authored_v1.json",
        "consumers": ["core/battle-ai/tests/authored_dual_parser_equivalence.rs"],
        "in_public": "absent",
        "consumer_public": "shipped-skip",
        "pack": False,
        "note": "authored 手工骨架库（ADR-466 D8；game id 派生=L3 同 skills.json 口径，缺夹具显式跳过）。"
                "公开 PR 随 S3 收口补时须拍板资产随行口径：skeleton.rs include_str 依赖 library/vocab/authored 同题",
    },
    # ── damage-core ──────────────────────────────────────────────
    {
        "fixture": "core/damage-core/tests/fixtures/stat_f32_audit.json",
        "consumers": ["core/damage-core/tests/stat_f32_audit.rs"],
        "doc_refs": ["core/damage-core/src/cultivation.rs"],
        "in_public": "absent",
        "consumer_public": "shipped-skip",
        "pack": True,
        "note": "属性 f32 舍入金标准（846 行，公开分页端点蒸馏）",
    },
    {
        "fixture": "core/damage-core/tests/fixtures/stat_panel_corpus.json",
        "consumers": ["core/damage-core/tests/stat_panel_corpus.rs"],
        "in_public": "absent",
        "consumer_public": "shipped-skip",
        "pack": True,
        "note": "属性面板实机语料（126 点，带 known_deviations）",
    },
    # ── battle-ai ────────────────────────────────────────────────
    {
        "fixture": "core/battle-ai/tests/fixtures/value_net_parity.json",
        "consumers": ["core/battle-ai/tests/value_net_parity.rs"],
        "in_public": "absent",
        "consumer_public": "feature-gated",
        "pack": False,
        "note": "onnxruntime 对拍夹具；另有 ONNX 模型硬前置（feature value-net）",
    },
    {
        "fixture": "core/battle-ai/tests/fixtures/digit_template_index.json",
        "consumers": ["core/battle-ai/tests/digit_integration.rs"],
        "in_public": "absent",
        "consumer_public": "shipped-skip",
        "pack": False,
        "note": "OCR 数字模板索引（识别标定派生）",
    },
    {
        "fixture": "core/battle-ai/tests/fixtures/digit_templates.bin",
        "consumers": ["core/battle-ai/tests/digit_integration.rs"],
        "in_public": "absent",
        "consumer_public": "shipped-skip",
        "pack": False,
        "note": "OCR 数字模板二进制（识别标定派生）",
    },
    {
        "fixture": "core/battle-ai/tests/fixtures/prior_bundle_export_v1.json",
        "consumers": ["core/battle-ai/tests/prior_bundle_contract.rs"],
        "in_public": "absent",
        "consumer_public": "shipped-skip",
        "pack": False,
        "note": "先验导出契约夹具（tools/export_prior_bundle.py 生成）",
    },
    {
        "fixture": "core/battle-ai/tests/fixtures/yiwofeng_gray32.bin",
        "consumers": ["core/battle-ai/src/image_recognition/phash_matcher.rs"],
        "in_public": "absent",
        "consumer_public": "shipped-skip",
        "pack": False,
        "note": "pHash 参考灰度（真实立绘派生，识别标定）",
    },
    {
        "fixture": "core/battle-ai/tests/fixtures/hp_330_330.raw",
        "consumers": ["core/battle-ai/tests/digit_integration.rs"],
        "in_public": "present",
        "consumer_public": "shipped",
        "pack": False,
        "note": "真机 HP 条 raw（合成脱敏，随公开仓出货）",
    },
    {
        "fixture": "core/battle-ai/tests/fixtures/synthetic_330330.raw",
        "consumers": ["core/battle-ai/tests/digit_integration.rs"],
        "in_public": "present",
        "consumer_public": "shipped",
        "pack": False,
        "note": "受控合成 raw（随公开仓出货）",
    },
    # ── content-render（Rust/TS 共享语料，随公开仓出货）────────────
    {
        "fixture": "core/content-render/fixtures/cases.json",
        "consumers": ["core/content-render/tests/parity_test.rs"],
        "in_public": "present",
        "consumer_public": "shipped",
        "pack": False,
        "note": "delta/plain 对拍共享语料（非游戏数据）",
    },
    # ── protocol-wire（消费者整文件剥离；真实采集帧不下发）─────────
    {
        "fixture": "core/protocol-wire/tests/fixtures/stage_c_synthetic.ndjson",
        "consumers": ["core/protocol-wire/tests/stage_c_double_source.rs"],
        "in_public": "absent",
        "consumer_public": "stripped",
        "pack": False,
        "note": "合成 BE21 双源轮；消费者在 STRIP_GLOBS 内整文件剥离",
    },
    {
        "fixture": "core/protocol-wire/tests/fixtures/1316_lineup_20260921_1400.bin",
        "consumers": ["core/protocol-wire/tests/battle_creatures_real_frame.rs"],
        "in_public": "absent",
        "consumer_public": "stripped",
        "pack": False,
        "note": "真实协议帧（采集证据，L3）",
    },
    {
        "fixture": "core/protocol-wire/tests/fixtures/131a_round_20260921_1400.bin",
        "consumers": ["core/protocol-wire/tests/battle_creatures_real_frame.rs"],
        "in_public": "absent",
        "consumer_public": "stripped",
        "pack": False,
        "note": "真实协议帧（采集证据，L3）",
    },
    {
        "fixture": "core/protocol-wire/tests/fixtures/131a_round_20261117_enemy_reveal.bin",
        "consumers": ["core/protocol-wire/tests/battle_creatures_real_frame.rs"],
        "in_public": "absent",
        "consumer_public": "stripped",
        "pack": False,
        "note": "真实协议帧（采集证据，L3）",
    },
    {
        "fixture": "core/protocol-wire/tests/fixtures/132c_pvp_settle_20261007_0227.bin",
        "consumers": [
            "core/protocol-wire/tests/roster_pvp_settle_real_frame.rs",
            "core/battle-server/src/services/skill_map.rs",
        ],
        "in_public": "absent",
        "consumer_public": "stripped",
        "pack": False,
        "note": "真实协议帧（采集证据，L3）；skill_map 为私有仓内嵌消费",
    },
    {
        "fixture": "core/protocol-wire/tests/fixtures/wild_1316_normal.bin",
        "consumers": [
            "core/protocol-wire/tests/wild_size_percent_real_frame.rs",
            "core/protocol-wire/tests/wild_encounter_real_frame.rs",
        ],
        "in_public": "absent",
        "consumer_public": "stripped",
        "pack": False,
        "note": "真实协议帧（采集证据，L3）",
    },
    {
        "fixture": "core/protocol-wire/tests/fixtures/wild_1316_encounter.bin",
        "consumers": ["core/protocol-wire/tests/wild_encounter_real_frame.rs"],
        "in_public": "absent",
        "consumer_public": "stripped",
        "pack": False,
        "note": "真实协议帧（采集证据，L3）",
    },
    {
        "fixture": "core/protocol-wire/tests/fixtures/wild_131a_encounter_revealed.bin",
        "consumers": [
            "core/protocol-wire/tests/wild_size_percent_real_frame.rs",
            "core/protocol-wire/tests/wild_encounter_real_frame.rs",
        ],
        "in_public": "absent",
        "consumer_public": "stripped",
        "pack": False,
        "note": "真实协议帧（采集证据，L3）",
    },
    {
        "fixture": "core/protocol-wire/tests/fixtures/panel_input_early_battle.json",
        "consumers": ["core/protocol-wire/tests/panel_truth_replay.rs"],
        "in_public": "absent",
        "consumer_public": "stripped",
        "pack": False,
        "note": "面板真值回放输入（真实对局派生）",
    },
    {
        "fixture": "core/protocol-wire/tests/fixtures/panel_snapshot_early_battle.golden.json",
        "consumers": ["core/protocol-wire/tests/panel_truth_replay.rs"],
        "in_public": "absent",
        "consumer_public": "stripped",
        "pack": False,
        "note": "面板快照金标准（真实对局派生）",
    },
    {
        "fixture": "core/protocol-wire/tests/data/pet_box_0102.bin",
        "consumers": ["core/protocol-wire/tests/pet_box_real_frame.rs"],
        "in_public": "absent",
        "consumer_public": "stripped",
        "pack": False,
        "note": "真实协议帧（采集证据，L3）",
    },
    {
        "fixture": "core/protocol-wire/tests/data/pet_box_1346.bin",
        "consumers": ["core/protocol-wire/tests/pet_box_real_frame.rs"],
        "in_public": "absent",
        "consumer_public": "stripped",
        "pack": False,
        "note": "真实协议帧（采集证据，L3）",
    },
    {
        "fixture": "core/protocol-wire/tests/data/pet_box_1346_p1.bin",
        "consumers": ["core/protocol-wire/tests/pet_box_real_frame.rs"],
        "in_public": "absent",
        "consumer_public": "stripped",
        "pack": False,
        "note": "真实协议帧（采集证据，L3）",
    },
    {
        "fixture": "core/protocol-wire/tests/data/pet_box_0102_bag.bin",
        "consumers": ["core/protocol-wire/tests/pet_box_real_frame.rs"],
        "in_public": "absent",
        "consumer_public": "stripped",
        "pack": False,
        "note": "真实协议帧（采集证据，L3）",
    },
    {
        "fixture": "core/protocol-wire/tests/fixtures/placeholder_skill_names.json",
        "consumers": ["core/protocol-wire/src/placeholder_skills.rs"],
        "in_public": "present",
        "consumer_public": "shipped",
        "pack": False,
        "note": "公开仓合成占位技能名单（PUBLIC_ONLY_KEEP，真实名单被剥离）",
    },
    # ── battle-server（整目录私有）────────────────────────────────
    {
        "fixture": "core/battle-server/tests/fixtures/ai_tiered_eval.json",
        "consumers": ["core/battle-server/tests/ai_tiered_eval.rs"],
        "in_public": "absent",
        "consumer_public": "private-only",
        "pack": False,
        "note": "battle-server 整目录不出货",
    },
]

# 消费者扫描（防新增夹具依赖不入账）：命中文件必须已在清单 consumers 中。
# tests 目录放宽到 join 风格路径（"fixtures" / "golden" 分段拼接）；src 只抓测试夹具目录引用。
SCAN_TESTS_RE = re.compile(
    r'tests/fixtures|tests/golden|seed_data|"fixtures|"golden'
)
SCAN_SRC_RE = re.compile(r"tests/fixtures|tests/golden")

# 随公开仓出货的消费者形态：源码必须带 fixture_gate 跳过接线。
MUST_HAVE_GATE = {"shipped-skip", "feature-gated"}


def rel(path: Path) -> str:
    return path.relative_to(ROOT).as_posix()


def all_consumers() -> set[str]:
    out: set[str] = set()
    for entry in FIXTURES:
        out.update(entry["consumers"])
        out.update(entry.get("doc_refs", []))
    return out


def check_presence() -> list[str]:
    """① 清单夹具私有仓必须齐全——缺夹具 = 红（提交闸口径）。"""
    bad = []
    for entry in FIXTURES:
        if not (ROOT / entry["fixture"]).is_file():
            bad.append(f"{TAG} FAIL 缺夹具 {entry['fixture']}（{entry['note']}）")
    return bad


def check_drift() -> list[str]:
    """② 消费者必须仍在引用夹具文件名（防改名/搬家漂移）。"""
    bad = []
    for entry in FIXTURES:
        name = Path(entry["fixture"]).name
        for consumer in [*entry["consumers"], *entry.get("doc_refs", [])]:
            path = ROOT / consumer
            if not path.is_file():
                bad.append(f"{TAG} FAIL 消费者不存在 {consumer}（挂 {entry['fixture']}）")
                continue
            if name not in path.read_text(encoding="utf-8", errors="replace"):
                bad.append(
                    f"{TAG} FAIL 漂移 {consumer} 已不引用 {name}（清单需更新）"
                )
    return bad


def check_unlisted() -> list[str]:
    """③ 扫描 core 里新出现的夹具引用，命中文件必须已入清单消费者。"""
    known = all_consumers()
    bad = []
    for src in sorted((ROOT / "core").rglob("*.rs")):
        if "target" in src.parts:
            continue
        r = rel(src)
        try:
            text = src.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        is_tests = "/tests/" in f"/{r}"
        pattern = SCAN_TESTS_RE if is_tests else SCAN_SRC_RE
        if pattern.search(text) and r not in known:
            bad.append(
                f"{TAG} FAIL 未入账 {r} 引用了夹具类路径但不在清单 consumers 里"
                "（补 check_test_fixtures.py 清单或改引用）"
            )
    return bad


def check_skip_hygiene() -> list[str]:
    """④ 随公开仓出货的消费者必须带 fixture_gate 跳过接线。"""
    bad = []
    for entry in FIXTURES:
        if entry["consumer_public"] not in MUST_HAVE_GATE:
            continue
        for consumer in entry["consumers"]:
            path = ROOT / consumer
            if not path.is_file():
                continue  # ② 已报
            if "fixture_gate" not in path.read_text(encoding="utf-8", errors="replace"):
                bad.append(
                    f"{TAG} FAIL 缺跳过接线 {consumer}（应经 tools/test_support/fixture_gate.rs "
                    "显式跳过，禁止公开仓 cargo test 常红）"
                )
    return bad


def check_public_stage(stage: Path) -> list[str]:
    """对照公开仓导出树：夹具该没的没、该有的有；消费者该剥的剥。"""
    bad = []
    if not stage.is_dir():
        return [f"{TAG} FAIL 公开树不存在 {stage}"]
    for entry in FIXTURES:
        target = stage / entry["fixture"]
        if entry["in_public"] == "absent" and target.exists():
            bad.append(f"{TAG} FAIL 公开树泄漏 {entry['fixture']}（导出剥离失效）")
        if entry["in_public"] == "present" and not target.exists():
            bad.append(f"{TAG} FAIL 公开树缺文件 {entry['fixture']}（应随仓出货）")
        for consumer in entry["consumers"]:
            c = stage / consumer
            kind = entry["consumer_public"]
            if kind in {"stripped", "private-only"} and c.exists():
                bad.append(
                    f"{TAG} FAIL 公开树残留 {consumer}（应整文件剥离；"
                    "检查 sync_public.py STRIP_GLOBS 基名匹配）"
                )
            if kind in {"shipped", "shipped-skip", "feature-gated", "self-generate"} and not c.exists():
                bad.append(f"{TAG} FAIL 公开树缺消费者 {consumer}（应随仓出货）")
    return bad


def skip_matrix() -> list[tuple[str, str]]:
    """公开仓 clone 下将显式跳过的（消费者, 夹具）对。"""
    rows = []
    for entry in FIXTURES:
        if entry["in_public"] == "absent" and entry["consumer_public"] in MUST_HAVE_GATE:
            for consumer in entry["consumers"]:
                rows.append((consumer, entry["fixture"]))
    return rows


def print_list() -> None:
    print(f"{TAG} 测试夹具矩阵（清单是单一真相源；私有仓缺任何一行 = 红）")
    for entry in FIXTURES:
        state = "打包" if entry["pack"] else "不下发"
        print(f"  [{entry['in_public']:>7}/{entry['consumer_public']:<13}] {entry['fixture']}  ({state})")
        for consumer in entry["consumers"]:
            print(f"        <- {consumer}")
    print()
    print(f"{TAG} 公开仓 clone 将显式跳过（[fixture-skip]）的测试依赖，共 {len(skip_matrix())} 对：")
    for consumer, fixture in skip_matrix():
        print(f"  {consumer}  ×  {fixture}")


def pack_readme(entries: list[dict], stamp: str) -> str:
    rows = "\n".join(
        f"| `{e['fixture']}` | {e['note']} |" for e in entries
    )
    return f"""# 测试夹具补丁包（test_fixtures_{stamp}）

> 补给对象：公开仓的本地 clone（导出策略剥离测试夹具/金标准，属有意为之，
> 见仓内 tools/opensource/public_manifest.yaml 边界纪律）。数据口径与
> damage_dataset 系列一致，按协作信既有条款使用。

## 1. 为什么公开仓里没有这些文件

公开仓导出策略**有意剥除**全部测试夹具与金标准（`tools/opensource/sync_public.py`
STRIP_GLOBS：`*/tests/fixtures/*`、`*/tests/golden/*`；受限物料不得以「测试
fixture」形式绕过）。因此公开 clone 跑 `cargo test` 时，依赖夹具的集成测试显式跳过
（[fixture-skip] 标记）。

## 2. 本包内容（解压到 clone 根目录，路径即仓内相对路径）

{rows}

校验：`sha256sum -c SHA256SUMS`（在解压根目录执行）。

## 3. 已知后续缺口（预答）

- `assets/seed_data/skills.json` / `pets.json`（游戏数值表）不在本包——是否随协作
  范围下发待定；未下发前 trait_power_sweep / analysis_fixture 显式跳过。
- battle-ai 的 value_net / OCR 模板类夹具不在本包（超出当前 damage-core /
  battle-core 范围）；需要时另发。
- `state_encoder_v8_golden.json` 不需要：对应测试缺文件自动生成。
- 真实协议帧（.bin）类采集证据不在本包范围。
"""


def build_pack(out: Path) -> int:
    entries = [e for e in FIXTURES if e["pack"]]
    missing = [e["fixture"] for e in entries if not (ROOT / e["fixture"]).is_file()]
    if missing:
        print(f"{TAG} FAIL 打包前缺夹具: {missing}")
        return 1
    stamp = date.today().strftime("%Y%m%d")
    sums = []
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for entry in entries:
            src = ROOT / entry["fixture"]
            z.write(src, entry["fixture"])
            digest = hashlib.sha256(src.read_bytes()).hexdigest()
            sums.append(f"{digest}  {entry['fixture']}")
        readme = pack_readme(entries, stamp)
        z.writestr("README.md", readme)
        sums.append(
            hashlib.sha256(readme.encode("utf-8")).hexdigest() + "  README.md"
        )
        z.writestr("SHA256SUMS", "\n".join(sums) + "\n")
    print(f"{TAG} OK 打包 {out}（{out.stat().st_size} bytes，{len(entries)} 份夹具）")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--check", action="store_true", help="清单体检（默认）")
    ap.add_argument("--list", action="store_true", help="打印矩阵与跳过清单")
    ap.add_argument("--pack", metavar="OUT.ZIP", help="生成协作夹具补丁包")
    ap.add_argument(
        "--public-stage",
        metavar="DIR",
        help="对照公开仓导出树校验剥离/出货状态",
    )
    args = ap.parse_args()

    if args.pack:
        return build_pack(Path(args.pack))
    if args.list:
        print_list()
        return 0

    # 默认 = --check
    bad = check_presence() + check_drift() + check_unlisted() + check_skip_hygiene()
    if args.public_stage:
        bad += check_public_stage(Path(args.public_stage))
    for line in bad:
        print(line)
    if bad:
        print(f"{TAG} FAIL 共 {len(bad)} 项（矩阵见 --list；新增依赖请补清单）")
        return 1
    print(f"{TAG} OK 清单 {len(FIXTURES)} 项夹具齐全且无漂移")
    return 0


if __name__ == "__main__":
    sys.exit(main())
