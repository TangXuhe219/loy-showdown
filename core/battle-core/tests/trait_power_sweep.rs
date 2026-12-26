//! 特性威力三通道全量扫描（RM-ARCH-006 · ADR-315 的「广度」层）
//!
//! # 为什么存在
//!
//! 伤害计算器的特性威力通道接通后，广度原本靠 `tests/trait_stat_channels.rs` 的
//! 逐特性手写用例撑着（7 个 `#[test]`）。手写用例的天花板很低：
//! 模块注释自己写着「只取 `get_power_modifier` 会静默漏掉另外 24 个特性」，
//! 历史上真的出过「11 个特性静默失效」。2026-11-10 用户判定逐精灵实机验算
//! ROI 太低（覆盖不了所有精灵），广度改由本文件承担：**枚举一次，永久覆盖**。
//!
//! # 枚举源（禁止第二真相源，L1-016）
//!
//! - **特性清单** = `TraitRegistry::registered_names()`（引擎按名注册的真实配置表）。
//!   测试内**不写任何特性清单**——那张表只能有一份，在
//!   `abilities/trait_power_query.rs::TRAIT_POWER_REQUIREMENTS`。
//! - **声明**（哪些特性有威力通道、各自需要什么上下文）= `TRAIT_POWER_REQUIREMENTS`。
//! - **技能探针** = 仓库内真实技能配置表 `assets/seed_data/skills.json`
//!   （608 个技能名 / 609 条去重（名,系别,能耗,附加效果,是否攻击）组合）。
//!   用它而不是自造几条假技能，是因为「能耗 1 / 能耗 >3 / 非本系 / 指定技能名」
//!   等触发条件只有真实数据才自然覆盖（例如换碟只对「音波弹/音爆/金属噪音/午夜噪音」
//!   生效，手造夹具永远撞不上）。
//!
//! # 上下文构造（元数据驱动，禁止逐特性分支）
//!
//! [`apply_field`] 是唯一的「上下文项 → 规范取值」表，`match` **不带 `_` 兜底**：
//! `TraitContextField` 新增变体时编译器在该处报错，强制先定义取值，
//! 防止扫描静默漏项（L1-019）。特性需要哪些字段完全由声明表决定，本文件没有任何
//! 「if 特性名 == ...」的判定分支（[`BUFF_KEY_FIXTURES`] 只负责把上下文填饱，
//! 见下）。
//!
//! # 运行成本
//!
//! 反证方向 = 221 个未声明特性 × 609 探针 × 2 档极性 ≈ **27 万次查询**，
//! debug 下约 12~17s（并行会话抢 CPU 时会到 25s+）。若将来要缩：
//! 先砍 [`SKILL_PROBE_FLOOR`] 之上的探针维度，别删极性档（那是「绒粉星光 vs
//! 月光审判」这类互斥条件的唯一覆盖手段）。
//!
//! # 断言
//!
//! ① 声明了威力加成的特性，任一探针下三通道至少一个非零（否则判「静默失效」并点名）；
//! ② 未声明的特性，三通道在**全字段上下文** × 全部探针 × 布尔极性两档下恒为 0
//!    （防止「实现了威力通道却忘了登记」——那会让计算器少算且无人发现）；
//! ③ `TraitContextField::Unsupported` 登记的两条（变形活画 / 冰雪魂魄）必须
//!    `determinate = false` + `missing = ["unsupported"]` + 三通道 0：
//!    「无法判定」与「不生效」在类型层就是两回事，不能呈现成后者；
//! ④ 覆盖下限：已注册特性数与技能探针数低于基线即失败（配置被清空 / 数据文件读空
//!    会立刻红，而不是「0 个特性也全绿」）。
//!
//! # 已知探针边界（显式登记，不假装全知）
//!
//! - `TraitPowerQuery::skill_is_attack` 是布尔量，真实技能的 `physical`/`magical`
//!   在这里都折叠成攻击技能；若未来有特性区分物攻/魔攻，本扫描覆盖不到（需要先扩
//!   公开查询契约，而不是在测试里造第二套判定）。
//! - 增益层数键由各特性实现私有持有（如 `ZhengQiGeMingTrait::STACKS_KEY`），
//!   外部无法枚举，故用 [`BUFF_KEY_FIXTURES`]「夹具键」补齐；夹具受
//!   [`buff_key_fixtures_have_no_stale_entries`] 守卫，不会静默变陈旧。
//!
//! ✅ 符合 L1-016（清单单点）、L1-018（数值真源 = 引擎特性实现）、
//!    L1-019（不可判定 ≠ 不生效）、L2-004（脱离平台单测）

use std::collections::{BTreeSet, HashMap};
use std::path::Path;

// 缺夹具显式跳过（公开仓导出策略剥除 assets/seed_data 游戏数据表，见 tools/test_support/fixture_gate.rs）。
#[path = "../../../tools/test_support/fixture_gate.rs"]
mod fixture_gate;

use battle_core::abilities::trait_power_query::{
    query_trait_power, TraitContextField, TraitPowerQuery, TraitPowerResult,
    TRAIT_POWER_REQUIREMENTS,
};
use battle_core::abilities::trait_registry_singleton;

/// 已注册特性数量下限（2026-11-10 实测 258 个去重注册名，向下取整到十位）。
///
/// 配置或注册被清空 / 枚举入口被改坏时，这里立刻红——防止「扫描到 0 个特性」的
/// 假绿（L1-019）。
const REGISTERED_TRAIT_FLOOR: usize = 250;

/// 技能探针数量下限（2026-11-10 实测 609 条去重组合，向下取整到十位）。
const SKILL_PROBE_FLOOR: usize = 600;

/// 一条真实技能探针：只取特性威力判定真正会读的字段。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
struct SkillProbe {
    name: String,
    ty: String,
    energy_cost: i32,
    has_additional_effects: bool,
    is_attack: bool,
}

/// 读取仓库内真实技能配置表并去重（同一技能的不同 id 收成一条）。
/// 缺表显式跳过（返回 None，调用方直接 return）：本测试要求真实配置、禁止退化成自造夹具，
/// 但「缺文件跳过」≠「自造数据」——公开仓导出策略剥除 seed_data，跳过行带 [fixture-skip] 标记。
fn skill_probes() -> Option<Vec<SkillProbe>> {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../assets/seed_data/skills.json"
    );
    let raw = fixture_gate::read_text_or_skip(Path::new(path))?;
    let json: serde_json::Value = serde_json::from_str(&raw)
        .unwrap_or_else(|e| panic!("技能配置表 {path} 解析失败: {e}"));
    let rows = json["skills"]
        .as_array()
        .unwrap_or_else(|| panic!("{path} 缺少 skills 数组"));

    let mut seen = BTreeSet::new();
    let mut probes = Vec::new();
    for row in rows {
        let name = row["name"].as_str().unwrap_or_default().to_string();
        if name.is_empty() {
            continue;
        }
        let category = row["category"].as_str().unwrap_or_default();
        let probe = SkillProbe {
            name,
            ty: row["type"].as_str().unwrap_or_default().to_string(),
            energy_cost: row["cost"]["base"].as_i64().unwrap_or(0) as i32,
            has_additional_effects: row["has_additional_effects"]
                .as_bool()
                .unwrap_or(false),
            // 与引擎 `BattleSkillSpec::is_attack()` 同口径（physical / magical）
            is_attack: category == "physical" || category == "magical",
        };
        if seen.insert(probe.clone()) {
            probes.push(probe);
        }
    }

    assert!(
        probes.len() >= SKILL_PROBE_FLOOR,
        "技能探针只拿到 {} 条（下限 {}）——配置表被清空或结构变更？",
        probes.len(),
        SKILL_PROBE_FLOOR
    );
    Some(probes)
}

/// 全 18 系别（取 `damage_core::ElementType::ALL`，不在此另抄一份系别表）。
fn all_type_names() -> Vec<String> {
    damage_core::ElementType::ALL
        .iter()
        .map(|t| t.name().to_string())
        .collect()
}

/// 与特性无关的上下文常量（全量扫描要跑 ~27 万次查询，只算一次，避免每次重建）。
struct ContextFixture {
    all_types: Vec<String>,
    enemy_costs: Vec<i32>,
    enemy_types: Vec<String>,
}

impl ContextFixture {
    fn new() -> Self {
        let all_types = all_type_names();
        // 敌方 4 个技能：能耗非零且互不相同、系别互不相同
        let enemy_types = all_types[..4].to_vec();
        Self {
            all_types,
            enemy_costs: vec![1, 2, 3, 4],
            enemy_types,
        }
    }
}

/// 增益层数夹具键：impl 用**私有常量**做键、外部无法推导的特性，在此显式登记。
///
/// 真源仍是各自实现里的常量；本表只回答「怎样把标准上下文填饱」，
/// **不是**特性威力清单（是否具备威力通道只由 `TRAIT_POWER_REQUIREMENTS` 决定）。
/// 陈旧条目由 [`buff_key_fixtures_have_no_stale_entries`] 守卫。
const BUFF_KEY_FIXTURES: &[(&str, &str)] = &[
    // 蒸汽革命：ZhengQiGeMingTrait::STACKS_KEY（私有 camelCase 键，无法从特性名推得）
    ("蒸汽革命", "zhengQiGeMingStacks"),
];

/// 某特性的增益层数候选：特性名本身 + 通用后缀 + 夹具键。
///
/// 后缀来源：契约的形状用 `"{名}-威力"`、光度换算用 `"{名}_light_power"`；
/// 其余累积型特性一律以特性名为键。
fn buff_stacks(trait_name: &str) -> HashMap<String, i32> {
    const STACKS: i32 = 3;
    let mut buffs = HashMap::new();
    buffs.insert(trait_name.to_string(), STACKS);
    for suffix in ["-威力", "_light_power"] {
        buffs.insert(format!("{trait_name}{suffix}"), STACKS);
    }
    for (name, key) in BUFF_KEY_FIXTURES {
        if *name == trait_name {
            buffs.insert((*key).to_string(), STACKS);
        }
    }
    buffs
}

/// 上下文项 → 规范取值（**唯一**的字段取值表）。
///
/// `match` 故意不留 `_` 兜底：`TraitContextField` 新增变体时这里编译失败，
/// 强制定义规范取值，避免「新上下文项永远没人喂」的静默漏测（L1-019）。
fn apply_field(
    query: &mut TraitPowerQuery,
    field: TraitContextField,
    bool_on: bool,
    fixture: &ContextFixture,
    buffs: &HashMap<String, i32>,
) {
    match field {
        TraitContextField::SelfMovesFirst => query.self_moves_first = Some(bool_on),
        // 上回合双方用过全部系别 → 火系（热成像）/ 翼系（冷光源）都被覆盖
        TraitContextField::LastTurnUsedSkillTypes => {
            query.last_turn_used_skill_types = Some(fixture.all_types.clone())
        }
        // 携带全部系别 → 冰系数（冻土）/ 槽位对齐（向心力）都被覆盖
        TraitContextField::SelfCarriedSkillTypes => {
            query.self_carried_skill_types = Some(fixture.all_types.clone())
        }
        // 敌方 4 个技能、能耗非零且互不相同 → 冰钻（总能耗）/ 烈冰钻（逐技能能耗）
        TraitContextField::EnemyCarriedEnergyCosts => {
            query.enemy_carried_energy_costs = Some(fixture.enemy_costs.clone())
        }
        // 与上面能耗逐位对齐、系别互不相同 → 血型吸引（敌方系别种数）
        TraitContextField::EnemyCarriedSkillTypes => {
            query.enemy_carried_skill_types = Some(fixture.enemy_types.clone())
        }
        // 血脉两档互斥（PR #503 后按血脉判定）：on = 异系属性血脉（绒粉星光成立）、
        // off = 首领血脉（月光审判成立）——这是这对互斥条件的唯一覆盖手段，别删极性档。
        TraitContextField::EnemyBloodline => {
            query.enemy_bloodline = Some(
                if bool_on { "type:fire" } else { "leader" }.to_string(),
            )
        }
        TraitContextField::EnemyMeteorStacks => query.enemy_meteor_stacks = Some(3),
        TraitContextField::SelfTraitBuffStacks => {
            query.self_trait_buff_stacks = Some(buffs.clone())
        }
        // 槽位 0 ↔ 被评估技能 id `carried_0`（见 TraitPowerQuery::carried_skill_id）
        TraitContextField::SkillSlotIndex => query.skill_slot_index = Some(0),
        TraitContextField::SelfBurstActive => query.self_burst_active = Some(bool_on),
        // 静态上下文**永远**不填充：这是契约本身（不可判定 → 转人工），不是漏项。
        TraitContextField::Unsupported => {}
    }
}

/// 声明表中出现过的全部上下文项（= 全字段上下文，供未声明特性做最大力度反证）。
///
/// 从声明表求并集，而不是另写一份枚举清单：新增上下文项只要进声明表就自动纳入。
fn maximal_fields() -> Vec<TraitContextField> {
    let mut out: Vec<TraitContextField> = Vec::new();
    for (_, fields) in TRAIT_POWER_REQUIREMENTS {
        for field in *fields {
            if *field != TraitContextField::Unsupported && !out.contains(field) {
                out.push(*field);
            }
        }
    }
    out
}

fn build_query(
    trait_name: &str,
    probe: &SkillProbe,
    fields: &[TraitContextField],
    bool_on: bool,
    fixture: &ContextFixture,
    buffs: &HashMap<String, i32>,
) -> TraitPowerQuery {
    let mut query = TraitPowerQuery {
        trait_name: trait_name.to_string(),
        skill_name: probe.name.clone(),
        skill_type: probe.ty.clone(),
        skill_energy_cost: probe.energy_cost,
        skill_is_attack: probe.is_attack,
        skill_has_additional_effects: probe.has_additional_effects,
        // 自身单系普通：让「非本系技能」类特性（涂鸦/夺目/目空）有可命中的探针
        self_types: vec!["normal".to_string()],
        ..Default::default()
    };
    for field in fields {
        apply_field(&mut query, *field, bool_on, fixture, buffs);
    }
    query
}

/// 一条命中记录：布尔极性 + 技能探针 + 三通道读数。
struct Firing {
    bool_on: bool,
    probe: SkillProbe,
    result: TraitPowerResult,
}

impl Firing {
    fn describe(&self) -> String {
        let r = &self.result;
        format!(
            "布尔档={} 技能={}({}/能耗{}) ⇒ power_percent={} power_percent_delta={} fixed_power={}",
            if self.bool_on { "on" } else { "off" },
            self.probe.name,
            self.probe.ty,
            self.probe.energy_cost,
            r.power_percent,
            r.power_percent_delta,
            r.fixed_power,
        )
    }
}

/// 声明方向：任一探针下三通道非零即算「通道接通」；返回首个命中。
fn first_firing(
    trait_name: &str,
    fields: &[TraitContextField],
    probes: &[SkillProbe],
    fixture: &ContextFixture,
) -> Option<Firing> {
    let buffs = buff_stacks(trait_name);
    for bool_on in [true, false] {
        for probe in probes {
            let query = build_query(trait_name, probe, fields, bool_on, fixture, &buffs);
            let result = query_trait_power(&query);
            if !result.determinate {
                // 声明方向必须可判定；不可判定由调用方单独报（Unsupported 除外）
                continue;
            }
            if !result.is_zero() {
                return Some(Firing {
                    bool_on,
                    probe: probe.clone(),
                    result,
                });
            }
        }
    }
    None
}

/// 反证方向：未声明特性在「全字段上下文 × 全部探针 × 布尔极性两档」下必须恒为 0。
fn first_spurious_firing(trait_name: &str, probes: &[SkillProbe]) -> Option<Firing> {
    let fields = maximal_fields();
    let fixture = ContextFixture::new();
    let buffs = buff_stacks(trait_name);
    for bool_on in [true, false] {
        for probe in probes {
            let query = build_query(trait_name, probe, &fields, bool_on, &fixture, &buffs);
            let result = query_trait_power(&query);
            if !result.is_zero() {
                return Some(Firing {
                    bool_on,
                    probe: probe.clone(),
                    result,
                });
            }
        }
    }
    None
}

/// **本次扫描的主断言**：全量特性 × 真实技能探针 × 三通道。
#[test]
fn trait_power_three_channel_sweep() {
    let Some(probes) = skill_probes() else { return; }; // 缺表显式跳过（已打 [fixture-skip] 标记）
    let fixture = ContextFixture::new();
    let registry = trait_registry_singleton();
    let mut names = registry.registered_names();
    names.sort_unstable();

    assert!(
        names.len() >= REGISTERED_TRAIT_FLOOR,
        "已注册特性只拿到 {} 个（下限 {}）——注册表被清空或枚举入口损坏？\
         覆盖下限失守时本测试必须红，否则「0 个特性也全绿」（L1-019）",
        names.len(),
        REGISTERED_TRAIT_FLOOR
    );

    let declared: BTreeSet<&str> = TRAIT_POWER_REQUIREMENTS.iter().map(|(n, _)| *n).collect();
    let mut declared_determinate = 0usize;
    let mut unsupported_declared = 0usize;
    let mut silent_failures: Vec<&str> = Vec::new();
    let mut indetermined: Vec<(&str, Vec<String>)> = Vec::new();
    let mut not_registered: Vec<&str> = Vec::new();
    let mut fired_lines: Vec<String> = Vec::new();

    for &(name, fields) in TRAIT_POWER_REQUIREMENTS {
        if registry.resolve(name).is_none() {
            not_registered.push(name);
            continue;
        }

        // 断言③：静态不可判定的两条 —— 永不猜，且不是「不生效」
        if fields.contains(&TraitContextField::Unsupported) {
            unsupported_declared += 1;
            let buffs = buff_stacks(name);
            for bool_on in [true, false] {
                for probe in probes.iter().take(4) {
                    let query =
                        build_query(name, probe, fields, bool_on, &fixture, &buffs);
                    let result = query_trait_power(&query);
                    assert!(
                        !result.determinate,
                        "{name} 属 Unsupported，却被判为可判定：{result:?}"
                    );
                    assert_eq!(
                        result.missing,
                        vec!["unsupported".to_string()],
                        "{name} 的缺失项必须精确上报 unsupported"
                    );
                    assert!(
                        result.is_zero(),
                        "{name} 不可判定时三通道必须强制为 0（不得给出猜测值）"
                    );
                }
            }
            continue;
        }

        declared_determinate += 1;

        // 断言①：声明了加成的特性，三通道至少要有一个真的动起来
        let buffs = buff_stacks(name);
        let first_probe = probes.first().expect("技能探针非空");
        let head_query = build_query(name, first_probe, fields, true, &fixture, &buffs);
        let head = query_trait_power(&head_query);
        if !head.determinate {
            indetermined.push((name, head.missing.clone()));
        }
        match first_firing(name, fields, &probes, &fixture) {
            Some(firing) => fired_lines.push(format!("  {name}: {}", firing.describe())),
            None => silent_failures.push(name),
        }
    }

    // 断言②：没声明的特性不许偷偷加成
    let mut spurious: Vec<String> = Vec::new();
    let mut undeclared_scanned = 0usize;
    for name in &names {
        if declared.contains(name) {
            continue;
        }
        undeclared_scanned += 1;
        if let Some(firing) = first_spurious_firing(name, &probes) {
            spurious.push(format!("  {name}: {}", firing.describe()));
        }
    }

    let with_bonus = declared_determinate - silent_failures.len();
    println!("扫描到 {} 个已注册特性（下限 {}）", names.len(), REGISTERED_TRAIT_FLOOR);
    println!("扫描到 {} 条真实技能探针（下限 {}）", probes.len(), SKILL_PROBE_FLOOR);
    println!(
        "反证方向：{} 个未声明特性 × {} 条探针 × 2 档布尔极性 = {} 次查询",
        undeclared_scanned,
        probes.len(),
        undeclared_scanned * probes.len() * 2
    );
    println!(
        "其中 {} 个有加成（声明可判定 {} 个；Unsupported {} 个；声明失效 {} 个）",
        with_bonus,
        declared_determinate,
        unsupported_declared,
        silent_failures.len()
    );
    println!("静默失效 {} 个", silent_failures.len());
    if !fired_lines.is_empty() {
        println!("—— 有加成的特性（三通道读数）——");
        for line in &fired_lines {
            println!("{line}");
        }
    }

    assert!(
        not_registered.is_empty(),
        "声明表里有未注册的特性（名字打错或实现被删，计算器会静默少算）：{not_registered:?}"
    );
    assert!(
        indetermined.is_empty(),
        "声明的上下文项已全部提供，却仍判为不可判定（声明表与实现漂移）：{indetermined:?}"
    );
    assert!(
        silent_failures.is_empty(),
        "静默失效（声明有威力加成，但任何探针下三通道全 0）：{silent_failures:?}"
    );
    assert!(
        spurious.is_empty(),
        "未在 TRAIT_POWER_REQUIREMENTS 登记却产生威力加成（决定要算进计算器就必须登记）：{spurious:?}"
    );
    assert_eq!(
        unsupported_declared, 2,
        "Unsupported 语义（不可判定 → 转人工）目前只对变形活画 / 冰雪魂魄成立，\
         数量变化说明契约被改过，需同步本断言"
    );
}

/// 断言③ 的独立版：两条静态不可判定特性必须「灰 = 未知」，不是「灰 = 不生效」。
#[test]
fn unsupported_traits_stay_undetermined() {
    let Some(probes) = skill_probes() else { return; }; // 缺表显式跳过（已打 [fixture-skip] 标记）
    let fixture = ContextFixture::new();
    for &(name, fields) in TRAIT_POWER_REQUIREMENTS {
        if !fields.contains(&TraitContextField::Unsupported) {
            continue;
        }
        let buffs = buff_stacks(name);
        let mut undetermined = 0;
        for probe in &probes {
            let query = build_query(name, probe, fields, true, &fixture, &buffs);
            let result = query_trait_power(&query);
            assert!(!result.determinate, "{name} 必须不可判定：{result:?}");
            assert!(result.known, "{name} 已注册，known 不得为 false");
            assert_eq!(result.missing, vec!["unsupported".to_string()]);
            assert!(result.is_zero());
            undetermined += 1;
        }
        assert_eq!(
            undetermined,
            probes.len(),
            "{name} 的不可判定性必须对任何技能都成立（与技能探针无关）"
        );
    }
}

/// 夹具键守卫：`BUFF_KEY_FIXTURES` 不得出现「已删除 / 未声明」的条目，
/// 也不能悄悄少一条造成覆盖下降。
#[test]
fn buff_key_fixtures_have_no_stale_entries() {
    let registry = trait_registry_singleton();
    let declared: BTreeSet<&str> = TRAIT_POWER_REQUIREMENTS.iter().map(|(n, _)| *n).collect();
    for (name, key) in BUFF_KEY_FIXTURES {
        assert!(
            registry.resolve(name).is_some(),
            "增益层数夹具指向未注册特性「{name}」→ 实现被删，夹具应同步删"
        );
        assert!(
            declared.contains(name),
            "增益层数夹具指向未声明威力的特性「{name}」→ 该条目已无用，应删"
        );
        assert!(!key.is_empty(), "夹具键不得为空：{name}");
    }
}

/// 自检：`apply_field` 对声明表里出现的每个字段都能真正填出「已提供」的上下文。
///
/// 这是本扫描的底座——若某字段的规范取值成了空操作（`satisfied()` 仍判缺失），
/// 那条声明会在扫描里退化成「不可判定」，静默失效就查不出来了（L1-019）。
///
/// 做法：对每个上下文项，找出**声明了它**的特性，喂满该特性的声明要求，
/// 断言查询确实可判定且 `missing` 为空。（不能拿未注册特性做探针——
/// 那条分支会提前返回、`missing` 恒空，断言就变成永真。）
#[test]
fn every_declared_context_field_can_be_satisfied() {
    let probe = SkillProbe {
        name: "撞击".to_string(),
        ty: "normal".to_string(),
        energy_cost: 2,
        has_additional_effects: false,
        is_attack: true,
    };
    let fields = maximal_fields();
    assert!(!fields.is_empty(), "声明表未覆盖任何上下文项？");
    let fixture = ContextFixture::new();

    for field in fields {
        // 声明表是唯一真源：谁需要这个字段就由谁来验证
        let (name, declared_fields) = TRAIT_POWER_REQUIREMENTS
            .iter()
            .find(|(_, declared_fields)| declared_fields.contains(&field))
            .unwrap_or_else(|| panic!("上下文项 {field:?} 没有任何特性声明 → 元数据自相矛盾"));
        let buffs = buff_stacks(name);
        let query = build_query(name, &probe, declared_fields, true, &fixture, &buffs);
        let result = query_trait_power(&query);
        assert!(
            result.known && result.determinate,
            "承载 {field:?} 的特性「{name}」在喂满声明要求后仍不可判定\
             （missing={:?}）——apply_field 对 {field:?} 的规范取值没有真正生效",
            result.missing
        );
        assert!(
            result.missing.is_empty(),
            "特性「{name}」的声明要求已全部提供，missing 却非空：{:?}",
            result.missing
        );
    }
}
