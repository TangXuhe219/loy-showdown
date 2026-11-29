"""引擎「半接线」审计工具（DBT-ENGINE-008 口径 · 可重复执行）。

用途
----
本项目反复出现同一类根因：**机制只落了一半**（写侧存在、读侧缺失），例如
`incoming_damage_multiplier_this_turn`（防御技能减伤写了没人读）、
`pending_skill_usage_bonus_next_turn`（使用次数+1 只写不读）、
`trait_buffs` 累积型特性无属性消费方、`SkillEffect::get_extra_use_count`
无调用点。本工具把这类缺陷做成可重复扫描，供每轮收口与评审复核。

六张检查表
---------
A. 只写不读的状态字段（`PetBattleState` / `PhaseContext`）
   写 = `field:` / `field =`；读 = `.field`；测试/生产分别计数。
B. 无引擎调用点的钩子（`SkillEffect` / `AbilityHooks` / `Trait`）
   全 core 生产代码（剔除 tests 与 `#[cfg(test)]`、剔除定义文件）内 `.<hook>(` 计数。
C. 规则型数据列是否被规则层（battle-core）消费（`skills` / `pet_forms` / `traits`）
D. 注册表 ↔ 种子数据对账（技能无实现 / 死注册 / 空壳特性）
E. 特性身份锚点（拼音文件 ↔ 官方名 ↔ trait_uid 三方对账 + 文件头锚点）
   背景：特性文件以拼音命名（`yin_you_zhi_xian_trait.rs`），拼音是多对一的
   （音幽/吟游/因由…），把文件名当权威必然出谐音错误（2026-09-21「吟游之弦」
   被误判死注册、Dart `sa_tuo_yi_ti` 实为「扫拖一体」即此）。权威锚点 =
   种子库 `traits.name` + `trait_uid`；本表机械校验三方一致并输出反查映射表。
F. 技能身份锚点（拼音文件 ↔ 官方名 ↔ skill_uid 三方对账 + 文件头锚点 + 图标同音冲突）
   E 的技能侧同构平移（2026-09-23）：`skill_effects/` 文件同样以拼音命名
   （`chi_ren_skill_effect.rs` 实为「翅刃」，猜「吃人」即错），`generate_skill_icon_phash.py`
   还留有「由技能名拼音推导图标文件名」的猜测兜底。硬缺陷 = 白名单外死注册 /
   重复注册 / 锚点义务文件缺官方名锚点 / skill_uid 空或重复。白名单
   `SKILL_DEAD_REG_OK` 是数据债台账 DBT-ENGINE-008 追加批次已定性「有意保留」的
   库外注册（聚能/愿力冲击/富养），勿删——未经核实删库外注册就是「吟游之弦」误删重演。

用法
----
    python tools/audit_engine_wiring.py            # 全量六张表
    python tools/audit_engine_wiring.py --only A   # 只看某张表
    python tools/audit_engine_wiring.py --only E --strict   # 特性身份锚点硬闸
    python tools/audit_engine_wiring.py --only F --strict   # 技能身份锚点硬闸
        # 硬闸模式（checkpoint 挂钩用）：E / F 检查命中死注册 / 重复注册 /
        # 文件头缺官方名锚点 → 退出码 1（「未注册」为告警不阻断——数据先行
        # 流程允许库内先有技能/特性、引擎后注册；正模标本为已知引擎内实现）。

退出码：默认恒为 0（审计工具，不阻断）；--strict 且 E / F 检查命中硬缺陷 → 1。
"""
import argparse
import io
import os
import re
import sqlite3
import sys

sys.stdout.reconfigure(encoding="utf-8")

CORE = "core"
SEED_RUST = "assets/seed_data/seed_rust.db"
SKIP_COLS = {
    "id", "skill_uid", "form_uid", "trait_uid", "trait_id", "packet_form_id",
    "game_skill_id", "game_pet_id", "game_form_id", "semantic_form_id",
}


def load_sources():
    src = {}
    for r, _, fs in os.walk(CORE):
        for f in fs:
            if f.endswith(".rs"):
                p = os.path.join(r, f).replace(os.sep, "/")
                src[p] = io.open(p, encoding="utf-8", errors="replace").read()
    return src


def prod_only(text: str) -> str:
    i = text.find("#[cfg(test)]")
    return text[:i] if i >= 0 else text


def is_test_path(p: str) -> bool:
    return "/tests/" in p or p.endswith("test_helpers.rs")


def check_a_dead_fields(src) -> None:
    print("===== A. 只写不读的状态字段 =====")
    # 归属修正（2026-09-21）：battle_state.rs 实际包含 BattleState / BattleSide /
    # PendingSwitchRequest / PhaseContext 多个结构体，字段按 declaration 所在 struct
    # 真实归属标注（此前全部误归 PhaseContext，把 BattleState 级已接线字段误报为死字段）。
    targets = {
        "BattleState/BattleSide": ["core/battle-core/src/models/battle_state.rs"],
        "PetBattleState": ["core/battle-core/src/models/pet_battle_state.rs"],
    }
    hits = 0
    for struct, paths in targets.items():
        fields = set()
        for p in paths:
            t = src.get(p, "")
            fields |= set(re.findall(r"\n    pub ([a-z_0-9]+):", t))
        for field in sorted(fields):
            w = r = tr = 0
            for p, raw in src.items():
                text = raw if is_test_path(p) else prod_only(raw)
                if not text:
                    continue
                writes = len(re.findall(r"[.\s{,(]%s\s*[:=][^:=]" % re.escape(field), text))
                # 读判定（2026-09-21 修正）：旧式 `(?!\s*[:=])` 把 `==` 比较也误杀
                # （dragon_mark_applied_turn 在 skill_phase_resolver 的
                # `== Some(turn)` 抑制判定被漏数 → 假阳性"只写不读"）。
                # 现只排除 结构体初始化 `field:`（非 match arm 的 `::`/`=>`）
                # 与 真赋值 `field =`（`==`/`=>` 放行为读）。
                reads = len(re.findall(r"\.%s\b(?!\s*:[^:])(?!\s*=[^=])" % re.escape(field), text))
                if is_test_path(p):
                    w, tr = w + writes, tr + reads
                else:
                    w, r = w + writes, r + reads
            if w > 0 and r == 0 and tr == 0:
                print(f"  {struct}.{field}: 写 {w} 读 0（仅测试读 {tr}）")
                hits += 1
            elif w == 0 and r == 0 and tr == 0:
                print(f"  {struct}.{field}: 未使用（读写皆 0）")
                hits += 1
    print(f"  命中 {hits}（需逐条判定：补消费端 or 删字段）\n")


def check_b_dead_hooks(src) -> None:
    print("===== B. 无引擎调用点的钩子 =====")
    total = 0
    # 白名单：包裹器钩子（直通默认实现）。引擎经**等效预查询路径**消费其语义：
    # - with_life_steal_interception → settle_life_steal 先查 on_before_life_steal_heal
    # - with_moe_interception → EffectContext::add_moe_stacks 查 on_before_moe_gain
    # 包裹器保留为兼容面（Dart 签名对齐），不算缺口。
    WRAPPER_OK = {
        "with_life_steal_interception",
        "with_moe_interception",
        "with_energy_and_heal_callback",
    }
    for trait_file, name in [
        ("core/battle-core/src/abilities/skill_effect.rs", "SkillEffect"),
        ("core/battle-core/src/abilities/ability_hooks.rs", "AbilityHooks"),
        ("core/battle-core/src/abilities/trait.rs", "Trait"),
    ]:
        defs = prod_only(src.get(trait_file, ""))
        methods = sorted(set(re.findall(r"\n    fn ([a-z_0-9]+)\(", defs)))
        dead = []
        for m in methods:
            calls = 0
            for p, t in src.items():
                if is_test_path(p) or p == trait_file:
                    continue
                calls += len(re.findall(r"\.%s\(" % re.escape(m), prod_only(t)))
            if calls == 0 and m not in WRAPPER_OK:
                dead.append(m)
        print(f"  {name}: 钩子 {len(methods)} 个，无调用点 {len(dead)}")
        for m in dead:
            print(f"    - {m}")
        total += len(dead)
    print(f"  命中 {total}（覆写它们的技能/特性 = 静默失效；包裹器白名单见函数头 WRAPPER_OK）\n")


def check_c_unused_columns() -> None:
    print("===== C. 规则层（battle-core）未消费的数据列 =====")
    if not os.path.exists(SEED_RUST):
        print("  跳过：未找到 seed_rust.db\n")
        return
    db = sqlite3.connect(SEED_RUST)
    bc = []
    for r, _, fs in os.walk("core/battle-core"):
        for f in fs:
            if f.endswith(".rs"):
                p = os.path.join(r, f).replace(os.sep, "/")
                if "/tests/" in p:
                    continue
                bc.append(prod_only(io.open(p, encoding="utf-8", errors="replace").read()))
    layer = "\n".join(bc)
    cols_by_table = {
        "skills": [r[1] for r in db.execute("PRAGMA table_info(skills)")],
        "pet_forms": [r[1] for r in db.execute("PRAGMA table_info(pet_forms)")],
        "traits": [r[1] for r in db.execute("PRAGMA table_info(traits)")],
    }
    for table, cols in cols_by_table.items():
        unused = [c for c in cols if c not in SKIP_COLS and not re.search(r"\b%s\b" % re.escape(c), layer)]
        print(f"  {table}: 共 {len(cols)} 列，未消费 {len(unused)} → {', '.join(unused)}")
    print("  提示：未消费列需区分「元数据/展示」（无需消费）与「规则值」（真缺口）\n")


def check_d_registry_vs_data() -> None:
    print("===== D. 注册表 ↔ 种子数据对账 =====")
    if not os.path.exists(SEED_RUST):
        print("  跳过：未找到 seed_rust.db\n")
        return
    db = sqlite3.connect(SEED_RUST)
    # schema 自检（2026-09-21 教训固化）：seed_rust.db 与 seed.db 同名表不同列
    # （traits: name vs trait_name），查询前先校验列存在，禁止凭记忆写列名。
    skill_cols = {r[1] for r in db.execute("PRAGMA table_info(skills)")}
    trait_cols = {r[1] for r in db.execute("PRAGMA table_info(traits)")}
    if "name" not in skill_cols or "name" not in trait_cols:
        print("  ⚠️ schema 不符：skills/traits 缺 `name` 列（schema 可能变更，人工核对）\n")
        return
    reg = io.open("core/battle-core/src/abilities/skill_effect_registry.rs", encoding="utf-8", errors="replace").read()
    handler = io.open("core/battle-core/src/engine/skill_effect_handler.rs", encoding="utf-8", errors="replace").read()
    inline = set(re.findall(r'^\s*"([^"]+)"\s*=>', handler, re.M))
    reg = prod_only(reg)
    names = [r[0] for r in db.execute("select name from skills")]
    reg_decoded = {decode_rust_escapes(m) for m in re.findall(r'reg\.register\("([^"]+)"', reg)}
    no_impl = sorted(n for n in names if n not in reg_decoded and n not in inline)
    reg_names = reg_decoded
    print(f"  技能：种子库 {len(names)}｜无注册效果且无内联实现 {len(no_impl)}")
    print(f"    无实现 → {', '.join(no_impl[:40]) if no_impl else '（无）'}")
    print(f"    死注册 → {', '.join(sorted(reg_names - set(names))[:20]) or '（无）'}")
    print("    注：纯连击/蓄力技能由数据（max_hits / is_charge_skill）驱动，不算缺口")
    treg = prod_only(io.open("core/battle-core/src/abilities/trait_registry.rs", encoding="utf-8", errors="replace").read())
    trait_names = [r[0] for r in db.execute("select distinct name from traits")]
    treg_names = {decode_rust_escapes(m) for m in re.findall(r'reg\.register\("([^"]+)"', treg)}
    print(f"  特性：种子库 {len(trait_names)}｜未注册 {len(set(trait_names) - treg_names)}｜死注册 {len(treg_names - set(trait_names))}")
    miss = sorted(set(trait_names) - treg_names)
    if miss:
        print(f"    未注册 → {', '.join(miss[:20])}")
    trait_dir = "core/battle-core/src/abilities/traits"
    empty = []
    for f in sorted(os.listdir(trait_dir)):
        if not f.endswith(".rs"):
            continue
        t = io.open(os.path.join(trait_dir, f), encoding="utf-8", errors="replace").read()
        if "impl Trait for" not in t:
            continue
        body = t[t.find("impl Trait for"):]
        if not re.findall(r"\n    fn [a-z_0-9]+\(", body):
            empty.append(f[:-3])
    print(f"  空壳特性（impl Trait 内无钩子覆写）{len(empty)} → {', '.join(empty) if empty else '（无）'}\n")


def decode_rust_escapes(s: str) -> str:
    """把 Rust 字符串字面量里的 \\u{XXXX} 转义解码为真实字符
    （如 \\u{201C} → “）；注册表对全角引号用转义书写，直接比对会误报死注册。"""
    return re.sub(r"\\u\{([0-9a-fA-F]+)\}", lambda m: chr(int(m.group(1), 16)), s)


TRAIT_DIR = "core/battle-core/src/abilities/traits"
HEADER_ANCHOR_LINES = 25  # 文件头注释窗口：官方中文名必须出现在前 N 行
# no_trait.rs = 未注册名的回退占位实现（非拼音命名的具体特性），不参与锚点检查
ANCHOR_WHITELIST_FILES = {"no_trait.rs"}

SKILL_EFFECT_DIR = "core/battle-core/src/abilities/skill_effects"
# 锚点义务阈值：承载注册名 ≤ 此值的文件须做文件头官方名锚点（专属文件——含全部
# 拼音命名文件，即谐音误读面）；超过此值的合集/机制文件（remaining_* / defense_* /
# s4_* 等，单文件可承载 90+ 名）豁免——其结构体↔官方名绑定就在注册行同处，
# 身份走注册表 + F 反查表。
SKILL_ANCHOR_MAX_NAMES = 8
# 库外注册白名单（数据债台账 DBT-ENGINE-008 追加批次 2026-09-21 已定性「有意保留」；
# 2026-10-29 清账追加 S5 爆料预落地项：引擎按爆料文本先行实现，BWIKI 种子库未收录，
# S5 上线后自动转正、届时移除对应条目）。判死注册前先核实来历——「吟游之弦」
# 被误删正是没核实就动手的教训。
SKILL_DEAD_REG_OK = {
    "聚能": "引擎内建共享状态技能（common_skill.rs 注入并标 is_common，非数据表行）",
    "愿力冲击": "共鸣魔法「点燃」运行时技能栏替换目标（resonance_magics.json），非图鉴技能",
    "富养": "「富养化」的有意保留别名（同一 FuYangHuaSkillEffect 实现）",
    # ── S5 爆料预落地：2026-11-02 正式数据入库后清账 ──
    # S5 名单经 Bwiki 收录进种子库（27 形态 / 28 技能），B2/B3 批 19 条技能注册
    # 已与种子库技能名对上，故从白名单移除——留着会掩盖真死注册。
    # 唯一保留「惊蛰」：正式名已确认为「夏蛰」（XiaZheSkillEffect 已注册且命中），
    # 「惊蛰」为爆料期旧名、引擎内无对应种子行，属库外注册，留待后续决定删/别名。
    "惊蛰": "S5 爆料期旧名（正式名=夏蛰，XiaZheSkillEffect 已注册）；旧名注册保留，无种子行",
    # ── 眩晕回合强制空动作（2026-10-31，ae1211ea6）──
    "等待": "眩晕回合强制空动作 7000012（pak 表确有该行，0 能耗无效果，复用 NoSkillEffect）",
}

# 特性侧库外注册白名单：2026-11-02 S5 正式数据经 Bwiki 收录进种子库
# （13 条特性，含 B1/B3 批全部 11 条），11 条爆料预落地注册已与种子库特质名
# 对上、从「死注册」消失，故整表清空。留着会掩盖真死注册；后续如再出现
# 有意保留的库外注册，再按「先核实来历」纪律逐条登记（吟游之弦教训）。
TRAIT_DEAD_REG_OK = {}


def check_e_trait_identity_anchors() -> bool:
    """E 检查；返回是否存在硬缺陷（死注册 / 重复注册 / 文件头缺锚点）。

    「未注册」（库有注册无）只打印不计入硬缺陷：数据先行流程允许特性先入库、
    引擎后补注册（回退 NoTrait 空实现为已知安全态）；正模标本（引擎内按名
    实现即生效）为已登记的合法例外。
    """
    print("===== E. 特性身份锚点（拼音文件 ↔ 官方名 ↔ trait_uid）=====")
    if not os.path.exists(SEED_RUST):
        print("  跳过：未找到 seed_rust.db\n")
        return False
    db = sqlite3.connect(SEED_RUST)
    trait_cols = {r[1] for r in db.execute("PRAGMA table_info(traits)")}
    if "name" not in trait_cols or "trait_uid" not in trait_cols:
        print("  ⚠️ schema 不符：traits 缺 `name`/`trait_uid` 列\n")
        return

    reg_src = prod_only(io.open("core/battle-core/src/abilities/trait_registry.rs", encoding="utf-8", errors="replace").read())
    # 注册行：官方名 → 结构体名（解码 \u{...} 转义后比对）
    name_to_struct = {
        decode_rust_escapes(n): s
        for n, s in re.findall(r'reg\.register\("([^"]+)",\s*Box::new\(super::(\w+)\)\)', reg_src)
    }
    all_reg = [decode_rust_escapes(n) for n in re.findall(r'reg\.register\("([^"]+)"', reg_src)]
    dup_names = [n for n in set(all_reg) if all_reg.count(n) > 1]

    mod_src = io.open(os.path.join(TRAIT_DIR, "mod.rs"), encoding="utf-8", errors="replace").read()
    # 导出行：结构体名 → 文件 stem（拼音文件名）
    struct_to_file = {s: f for f, s in re.findall(r"pub use (\w+)_trait::(\w+);", mod_src)}

    db_names = {r[0]: r[1] for r in db.execute("select name, trait_uid from traits")}

    dead = sorted(set(name_to_struct) - set(db_names))
    missing = sorted(set(db_names) - set(name_to_struct))
    # 白名单（S5 爆料预落地等已定性项）不计硬缺陷，但单列打印保持可见性
    dead_unlisted = [n for n in dead if n not in TRAIT_DEAD_REG_OK]
    dead_whitelisted = [n for n in dead if n in TRAIT_DEAD_REG_OK]
    print(f"  注册 {len(name_to_struct)}｜种子库 {len(db_names)}｜死注册 {len(dead_unlisted) if dead_unlisted else 0}"
          f"（白名单内 {len(dead_whitelisted)}）｜未注册 {len(missing)}")
    if dead_unlisted:
        print(f"    死注册（注册名不在种子库 → 疑似谐音/改名残留，须逐个核实处置）→ {', '.join(dead_unlisted)}")
    if dead_whitelisted:
        print(f"    白名单库外注册（已定性保留，见 TRAIT_DEAD_REG_OK）→ {', '.join(dead_whitelisted)}")
    if missing:
        print(f"    未注册（种子库有、注册表无 → 引擎回退 NoTrait 空实现）→ {', '.join(missing)}")
    if dup_names:
        print(f"    ⚠️ 重复注册 → {', '.join(sorted(dup_names))}")

    # 反查映射表 + 文件头锚点检查：拼音文件必须在前 N 行写明官方中文名
    rows, no_anchor = [], []
    for name in sorted(name_to_struct):
        struct = name_to_struct[name]
        file_stem = struct_to_file.get(struct)
        if not file_stem:
            rows.append((name, db_names.get(name, "?"), struct, "??（mod.rs 无导出行）"))
            continue
        uid = db_names.get(name, "?")
        rows.append((f"{file_stem}_trait.rs", struct, name, uid))
        file_name = f"{file_stem}_trait.rs"
        if file_name in ANCHOR_WHITELIST_FILES:
            continue
        path = os.path.join(TRAIT_DIR, file_name)
        if not os.path.exists(path):
            no_anchor.append((struct, name, f"（文件缺失 {path}）"))
            continue
        head = "".join(io.open(path, encoding="utf-8", errors="replace").readlines()[:HEADER_ANCHOR_LINES])
        if name not in head:
            no_anchor.append((struct, name, file_name))

    print(f"  文件头锚点缺失（前 {HEADER_ANCHOR_LINES} 行未写官方名 → 谐音误读高风险）{len(no_anchor)} 个")
    for struct, name, where in sorted(no_anchor, key=lambda x: x[2]):
        print(f"    {name}（{struct}）→ {where}")
    print("\n  ── 反查映射表（拼音文件 → 官方名 → trait_uid；查名先查此表，勿猜拼音）──")
    for file, struct, name, uid in rows:
        print(f"    {file:<44} {struct:<34} {name:<14} uid={uid}")
    print()
    return bool(dead_unlisted) or bool(dup_names) or bool(no_anchor)


def check_f_skill_identity_anchors() -> bool:
    """F 检查（技能身份锚点 + 图标同音冲突）；返回是否存在硬缺陷。

    硬缺陷 = 白名单外死注册 / 重复注册 / 锚点义务文件缺官方名锚点 / skill_uid 空或重复。
    「未注册」（库有注册无）只打印：纯伤害 / 连击 / 蓄力技能由数据驱动，无效果实现属正常。
    F2（图标拼音兜底）只告警不阻断：同音冲突属近似债（L1-019 登记），不是身份硬错误。
    """
    print("===== F. 技能身份锚点（拼音文件 ↔ 官方名 ↔ skill_uid）=====")
    if not os.path.exists(SEED_RUST):
        print("  跳过：未找到 seed_rust.db\n")
        return False
    db = sqlite3.connect(SEED_RUST)
    skill_cols = {r[1] for r in db.execute("PRAGMA table_info(skills)")}
    if "name" not in skill_cols or "skill_uid" not in skill_cols:
        print("  ⚠️ schema 不符：skills 缺 `name`/`skill_uid` 列\n")
        return False

    reg_src = prod_only(io.open("core/battle-core/src/abilities/skill_effect_registry.rs",
                                encoding="utf-8", errors="replace").read())
    pairs = [
        (decode_rust_escapes(n), mod, st)
        for n, mod, st in re.findall(
            r'reg\.register\(\s*"([^"]+)"\s*,\s*Box::new\(super::skill_effects::(?:(\w+)::)?(\w+)', reg_src)
    ]
    unparsed = len(re.findall(r"reg\.register\(", reg_src)) - len(pairs)
    if unparsed:
        print(f"  ⚠️ {unparsed} 条注册未被解析正则覆盖（注册写法有变？手工核对 name→结构体）")

    # 结构体 → 文件 stem：声明处扫描为准，mod.rs 再导出作消歧（同名结构体可存于多文件）
    st2files = {}
    for f in sorted(os.listdir(SKILL_EFFECT_DIR)):
        if f.endswith(".rs"):
            t = io.open(os.path.join(SKILL_EFFECT_DIR, f), encoding="utf-8", errors="replace").read()
            for s in re.findall(r"pub struct (\w+)", t):
                st2files.setdefault(s, []).append(f[:-3])
    mod_src = io.open(os.path.join(SKILL_EFFECT_DIR, "mod.rs"), encoding="utf-8", errors="replace").read()
    reexport = {s: m for m, s in re.findall(r"pub use (\w+)::(\w+);", mod_src)}

    uid_by_name = {}
    for n, u in db.execute("select name, skill_uid from skills"):
        uid_by_name.setdefault(n, []).append(u)

    reg_names = [n for n, _, _ in pairs]
    dup_names = sorted({n for n in reg_names if reg_names.count(n) > 1})
    dead = sorted({n for n in reg_names if n not in uid_by_name and n not in SKILL_DEAD_REG_OK})
    dead_ok = sorted({n for n in reg_names if n not in uid_by_name and n in SKILL_DEAD_REG_OK})
    missing = sorted(set(uid_by_name) - set(reg_names))
    print(f"  注册 {len(reg_names)}｜种子库 {len(uid_by_name)}｜死注册 {len(dead)}｜重复注册 {len(dup_names)}")
    if dead:
        print(f"    死注册（不在种子库且不在白名单 → 疑似谐音/改名残留，须逐个核实处置）→ {', '.join(dead)}")
    for n in dead_ok:
        print(f"    死注册白名单（有意保留，勿删）→ {n}：{SKILL_DEAD_REG_OK[n]}")
    if dup_names:
        print(f"    ⚠️ 重复注册 → {', '.join(dup_names)}")
    print(f"    未注册 {len(missing)}（库有注册无 → 数据驱动技能属正常，明细见 D）")

    all_uids = [u for us in uid_by_name.values() for u in us]
    null_uid = sorted(n for n, us in uid_by_name.items() if any(not u for u in us))
    dup_uid = sorted({u for u in all_uids if u and all_uids.count(u) > 1})
    if null_uid or dup_uid:
        print(f"  ⚠️ skill_uid 健康：空 {len(null_uid)}｜重复 {len(dup_uid)}")
        if null_uid:
            print(f"    空 uid → {', '.join(null_uid[:10])}")
        if dup_uid:
            print(f"    重复 uid → {', '.join(dup_uid[:10])}")

    names_by_file = {}
    rows = []
    for name, mod, st in pairs:
        files = st2files.get(st, [])
        if mod:
            stem = mod
        elif st in reexport:
            stem = reexport[st]
        elif len(files) == 1:
            stem = files[0]
        else:
            stem = None
            print(f"    ⚠️ 无法定位结构体文件（锚点不可校验）→ {name}（{mod or ''}::{st}）")
        uid = "、".join(uid_by_name.get(name, [])) or "（库外·白名单）"
        rows.append((stem or "??", st, name, uid))
        if stem:
            names_by_file.setdefault(stem, []).append(name)

    no_anchor = []
    exempt = []
    for stem, names in sorted(names_by_file.items()):
        uniq = sorted(set(names))
        if len(uniq) > SKILL_ANCHOR_MAX_NAMES:
            exempt.append(stem)
            continue
        path = os.path.join(SKILL_EFFECT_DIR, stem + ".rs")
        if not os.path.exists(path):
            no_anchor.append((stem, "?", f"（文件缺失 {path}）"))
            continue
        head = "".join(io.open(path, encoding="utf-8", errors="replace").readlines()[:HEADER_ANCHOR_LINES])
        for n in uniq:
            # 带「」定界比对，防「花火」被「花火弹」子串假阳性放行
            if f"「{n}」" not in head:
                no_anchor.append((stem, n, stem + ".rs"))
    print(f"  锚点义务文件（承载注册名 ≤ {SKILL_ANCHOR_MAX_NAMES}）{len(names_by_file) - len(exempt)}"
          f"｜合集豁免 {len(exempt)} → {', '.join(exempt)}")
    print(f"  文件头锚点缺失（前 {HEADER_ANCHOR_LINES} 行未写「官方名」→ 谐音误读高风险）{len(no_anchor)} 个")
    for stem, name, where in sorted(no_anchor):
        print(f"    {name} → {where}")

    print("\n  ── 反查映射表（拼音文件 → 结构体 → 官方名 → skill_uid；查名先查此表，勿猜拼音）──")
    for stem, st, name, uid in sorted(rows):
        print(f"    {stem + '.rs':<42} {st:<40} {name:<14} uid={uid}")

    print("\n  ── F2. 技能图标拼音兜底（JN_{拼音}.png 推导 = 近似，L1-019 登记）──")
    total = sum(len(us) for us in uid_by_name.values())
    if "icon_path" in skill_cols:
        icon_filled = db.execute(
            "select count(*) from skills where icon_path is not null and icon_path != ''").fetchone()[0]
        print(f"  icon_path 填充 {icon_filled}/{total}；空缺者在 generate_skill_icon_phash.py 走「拼音推导」第 3 级猜测")
    multi = {n: us for n, us in uid_by_name.items() if len(us) > 1}
    if multi:
        print(f"  同名多行（name→uid 非单射，锚点/反查表并列全部 uid）{len(multi)} → {', '.join(sorted(multi))}")
    try:
        from pypinyin import lazy_pinyin, Style

        def norm_pinyin(text):
            # 与 tools/bwiki_common.py normalize_pinyin 同约定（无分隔符、小写）
            return "".join(lazy_pinyin(text, style=Style.NORMAL)).lower()

        der = {}
        for n in uid_by_name:
            der.setdefault("JN_%s.png" % norm_pinyin(n), set()).add(n)
        coll = {k: sorted(v) for k, v in der.items() if len(v) > 1}
        print(f"  同音冲突（不同官方名 → 同推导图标文件，phash 特征库不可区分）{len(coll)} 组")
        for k, v in sorted(coll.items()):
            print(f"    {k} ← {'、'.join(v)}")
    except ImportError:
        print("  （pypinyin 未安装，跳过同音冲突检测）")
    print()
    return bool(dead) or bool(dup_names) or bool(no_anchor) or bool(null_uid) or bool(dup_uid)


def main():
    parser = argparse.ArgumentParser(description="引擎半接线审计（DBT-ENGINE-008）")
    parser.add_argument("--only", choices=["A", "B", "C", "D", "E", "F"], help="只跑某张检查表")
    parser.add_argument("--strict", action="store_true",
                        help="E / F 检查命中硬缺陷（死注册/重复注册/缺锚点/uid 异常）时退出码 1（checkpoint 硬闸用）")
    args = parser.parse_args()
    # A/B 需要全量源码；仅 C/D/E/F 时跳过加载（checkpoint 每次调用，省 IO）
    need_src = args.only in (None, "A", "B")
    src = load_sources() if need_src else {}
    e_hard_fail = f_hard_fail = False
    if args.only in (None, "A"):
        check_a_dead_fields(src)
    if args.only in (None, "B"):
        check_b_dead_hooks(src)
    if args.only in (None, "C"):
        check_c_unused_columns()
    if args.only in (None, "D"):
        check_d_registry_vs_data()
    if args.only in (None, "E"):
        e_hard_fail = check_e_trait_identity_anchors()
    if args.only in (None, "F"):
        f_hard_fail = check_f_skill_identity_anchors()
    if args.strict and (e_hard_fail or f_hard_fail):
        sys.exit(1)


if __name__ == "__main__":
    main()
