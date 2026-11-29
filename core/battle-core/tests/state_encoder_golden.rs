//! StateEncoder v8 黄金基线（ADR-224 P2 · 逐字节等价锚）。
//!
//! 用途：P2 编码优化的**逐字节等价断言**——golden 文件记录现行实现的位级输出，
//! 任何性能优化（引擎缓存/借用访问器/单遍 buff 扫描等）必须保持本测试全绿；
//! 有意变更特征口径（新维度/新归一）须 bump `K_ENCODER_VERSION` 走换代流程，
//! 禁止静默改值（L1-019）。
//!
//! 生成/校验：golden 缺失时自动生成并落盘（首次运行后入库）；存在则逐位比对。

use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::battle_state::{BattleSide, BattleState};
use battle_core::models::buff::{BuffEntry, BuffKey, BuffPolarity, PositiveBuffType};
use battle_core::models::pet_battle_state::PetBattleState;
use battle_core::models::status_effect::{StatusEffect, StatusType};
use battle_core::state_encoder::StateEncoder;
use std::path::PathBuf;

/// 确定性 fixture（禁止随机/时间——golden 必须跨运行稳定）。
fn fixture(pets: usize, skills: usize, buffs: usize, pools: bool) -> BattleState {
    let mk = |prefix: &str, idx: usize| {
        let id = format!("{prefix}{idx}");
        let mut pet = PetBattleState {
            spec: BattlePetSpec {
                id: id.clone(),
                name: format!("宠{idx}{prefix}"),
                types: vec!["fire".into(), "water".into()],
                skills: (1..=skills)
                    .map(|k| BattleSkillSpec {
                        name: format!("技能{k}"),
                        power: 60 + k as i32 * 10,
                        category: if k % 2 == 0 { "magic".into() } else { "physical".into() },
                        r#type: match k % 3 {
                            0 => "normal".into(),
                            1 => "fire".into(),
                            _ => "water".into(),
                        },
                        priority: (k as i32 % 3) - 1,
                        energy_cost: k as i32 % 4,
                        max_hits: if k % 2 == 0 { Some(k as i32) } else { None },
                        is_swift: k == 3,
                        ..Default::default()
                    })
                    .collect(),
                stats: PetStatsSpec {
                    hp: 500,
                    attack: 500,
                    magic_attack: 400,
                    defense: 300,
                    magic_defense: 300,
                    speed: 200,
                },
                trait_name: Some(format!("特性{idx}")),
                ..Default::default()
            },
            instance_id: idx as i32 * 10 + if prefix == "a" { 1 } else { 2 },
            max_hp: 500,
            current_hp: 480 - idx as i32 * 30,
            energy: 7,
            energy_cap: 10,
            charging_skill_index: if idx == 1 { Some(2) } else { None },
            moe_stacks: idx as i32,
            ..Default::default()
        };
        for i in 0..buffs {
            pet.buffs.insert(
                BuffKey::Positive {
                    positive_type: match i % 5 {
                        0 => PositiveBuffType::AttackUp,
                        1 => PositiveBuffType::DefenseUp,
                        2 => PositiveBuffType::SpeedUp,
                        3 => PositiveBuffType::PowerUp,
                        _ => PositiveBuffType::Vampirism,
                    },
                    halved: i % 2 == 0,
                    per_stack_value: i as i32,
                    element_type: if i % 3 == 0 { Some("fire".into()) } else { None },
                    only_attack: i % 4 == 0,
                    source: Some(format!("来源{i}")),
                    from_trait: i % 2 == 1,
                },
                BuffEntry {
                    stacks: (i % 4 + 1) as i32,
                    polarity: BuffPolarity::Positive,
                    parasite_source: None,
                    duration: Some(3),
                },
            );
            pet.status_effects.push(StatusEffect {
                r#type: match i % 4 {
                    0 => StatusType::Poison,
                    1 => StatusType::Burn,
                    2 => StatusType::Freeze,
                    _ => StatusType::Stun,
                },
                stacks: (i % 3 + 1) as i32,
                parasited_by: if i % 4 == 3 { Some("a1".into()) } else { None },
            });
            pet.skill_cooldowns.insert(format!("技能{}", i + 1), i as i32 + 1);
        }
        pet
    };
    let mut st = BattleState {
        sides: vec![
            BattleSide { pets: (0..pets).map(|i| mk("a", i)).collect(), current_idx: 0, lives: 2, ..Default::default() },
            BattleSide { pets: (0..pets).map(|i| mk("b", i)).collect(), current_idx: if pets > 1 { 1 } else { 0 }, lives: 1, ..Default::default() },
        ],
        turn: 12,
        ..Default::default()
    };
    if pools {
        st.skill_pools.insert(
            "a0".into(),
            (0..12)
                .map(|k| BattleSkillSpec {
                    name: format!("池技能{k}"),
                    power: 40 + k as i32,
                    category: "physical".into(),
                    r#type: "fire".into(),
                    ..Default::default()
                })
                .collect(),
        );
        st.global_skill_pool.insert(
            "b0".into(),
            BattleSkillSpec { name: "全局技能0".into(), power: 40, category: "physical".into(), r#type: "water".into(), ..Default::default() },
        );
    }
    st
}

/// 位级序列化（f64::to_bits 的 hex——浮点格式化误差零容忍）。
fn bits_hex(features: &[f64]) -> Vec<String> {
    features.iter().map(|v| format!("{:016x}", v.to_bits())).collect()
}

#[test]
fn v8_features_golden_bitexact() {
    let cases: Vec<(&str, BattleState, usize)> = vec![
        ("minimal_1v1", fixture(1, 0, 0, false), 0),
        ("full_3v3_side0", fixture(3, 4, 3, true), 0),
        ("full_3v3_side1", fixture(3, 4, 3, true), 1),
        ("mid_2v2", fixture(2, 2, 1, false), 0),
    ];

    let golden_path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/golden/state_encoder_v8_golden.json");
    let actual: Vec<(String, Vec<String>)> = cases
        .iter()
        .map(|(name, st, side)| ((*name).to_string(), bits_hex(&StateEncoder.encode(st, *side))))
        .collect();

    if !golden_path.exists() {
        std::fs::create_dir_all(golden_path.parent().unwrap()).unwrap();
        std::fs::write(&golden_path, serde_json::to_string_pretty(&actual).unwrap()).unwrap();
        eprintln!(
            "[golden] 基线不存在，已生成 {}（入库后即为逐字节锚）",
            golden_path.display()
        );
        return;
    }
    let golden: Vec<(String, Vec<String>)> =
        serde_json::from_str(&std::fs::read_to_string(&golden_path).unwrap()).unwrap();

    assert_eq!(golden.len(), actual.len(), "用例数变化 = golden 需再生成（须走口径换代流程）");
    for (g, a) in golden.iter().zip(actual.iter()) {
        assert_eq!(g.0, a.0, "用例顺序/名称变化");
        assert_eq!(
            g.1.len(),
            a.1.len(),
            "维度变化（{}）：现行 {} vs golden {} —— 禁止静默改口径，须 bump K_ENCODER_VERSION",
            g.0,
            a.1.len(),
            g.1.len()
        );
        for (i, (gb, ab)) in g.1.iter().zip(a.1.iter()).enumerate() {
            assert_eq!(gb, ab, "用例 {} 第 {i} 维位级漂移（ADR-224 P2 逐字节等价被破坏）", g.0);
        }
    }
}
