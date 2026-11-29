//! StateEncoder v8-3008 编码耗时黑盒分解（ADR-224 P2 剖析工具）。
//!
//! 方法：从最小状态开始逐部件叠加（技能/后备宠/buff/印记/技能池/观测滤镜），
//! 各档增量即该部件的编码成本——零侵入编码器，定位 500µs 级热点归属。
//!
//! 运行：cargo run -p battle-core --release --example encode_profile

use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::battle_state::{BattleSide, BattleState};
use battle_core::models::pet_battle_state::PetBattleState;
use battle_core::state_encoder::StateEncoder;
use std::time::Instant;

fn mk_pet(id: &str, skills: usize, buffs: usize) -> PetBattleState {
    let mut pet = PetBattleState {
        spec: BattlePetSpec {
            id: id.into(),
            name: id.into(),
            types: vec!["fire".into(), "water".into()],
            skills: (1..=skills)
                .map(|k| BattleSkillSpec {
                    name: format!("技能{k}"),
                    power: 60 + k as i32 * 10,
                    category: "physical".into(),
                    r#type: "normal".into(),
                    priority: (k as i32 % 3) - 1,
                    energy_cost: (k as i32 % 4),
                    max_hits: if k % 2 == 0 { Some(k as i32) } else { None },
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
            ..Default::default()
        },
        instance_id: id.to_string().parse().unwrap_or(1),
        max_hp: 500,
        current_hp: 480,
        energy: 7,
        energy_cap: 10,
        ..Default::default()
    };
    for i in 0..buffs {
        pet.buffs.insert(
            battle_core::models::buff::BuffKey::Positive {
                positive_type: match i % 5 {
                    0 => battle_core::models::buff::PositiveBuffType::AttackUp,
                    1 => battle_core::models::buff::PositiveBuffType::DefenseUp,
                    2 => battle_core::models::buff::PositiveBuffType::SpeedUp,
                    3 => battle_core::models::buff::PositiveBuffType::PowerUp,
                    _ => battle_core::models::buff::PositiveBuffType::Vampirism,
                },
                halved: false,
                per_stack_value: 0,
                element_type: None,
                only_attack: false,
                source: None,
                from_trait: false,
            },
            battle_core::models::buff::BuffEntry {
                stacks: (i % 4 + 1) as i32,
                polarity: battle_core::models::buff::BuffPolarity::Positive,
                parasite_source: None,
                duration: Some(3),
            },
        );
        pet.status_effects.push(battle_core::models::status_effect::StatusEffect {
            r#type: match i % 3 {
                0 => battle_core::models::status_effect::StatusType::Poison,
                1 => battle_core::models::status_effect::StatusType::Burn,
                _ => battle_core::models::status_effect::StatusType::Freeze,
            },
            stacks: (i % 3 + 1) as i32,
            ..Default::default()
        });
    }
    pet
}

fn state(pets: usize, skills: usize, buffs: usize, pools: bool) -> BattleState {
    let side = |prefix: &str| BattleSide {
        pets: (0..pets).map(|i| mk_pet(&format!("{prefix}{i}"), skills, buffs)).collect(),
        current_idx: 0,
        lives: 2,
        ..Default::default()
    };
    let mut st = BattleState {
        sides: vec![side("a"), side("b")],
        turn: 12,
        ..Default::default()
    };
    if pools {
        st.skill_pools.insert(
            "a0".into(),
            (0..30)
                .map(|k| BattleSkillSpec {
                    name: format!("池技能{k}"),
                    power: 40 + k,
                    category: if k % 2 == 0 { "physical".into() } else { "magic".into() },
                    r#type: "fire".into(),
                    ..Default::default()
                })
                .collect(),
        );
        st.global_skill_pool.insert(
            "b0".into(),
            BattleSkillSpec {
                name: "全局技能0".into(),
                power: 40,
                category: "physical".into(),
                r#type: "water".into(),
                ..Default::default()
            },
        );
    }
    st
}

fn bench(label: &str, st: &BattleState) {
    StateEncoder.encode(st, 0);
    let n = 400;
    let t = Instant::now();
    for _ in 0..n {
        std::hint::black_box(StateEncoder.encode(st, 0));
    }
    let per = t.elapsed().as_secs_f64() / n as f64 * 1e6;
    println!("{label:<44} {per:>8.1} µs/次");
}

fn main() {
    println!("== ADR-224 P2 · StateEncoder v8-3008 黑盒分解 ==");
    bench("1v1 无技能 无buff 无池", &state(1, 0, 0, false));
    bench("1v1 4技能", &state(1, 4, 0, false));
    bench("1v1 4技能 每宠5buff", &state(1, 4, 5, false));
    bench("3v3 无技能", &state(3, 0, 0, false));
    bench("3v3 4技能", &state(3, 4, 0, false));
    bench("3v3 4技能 每宠5buff", &state(3, 4, 5, false));
    bench("3v3 4技能 +技能池(30×2)", &state(3, 4, 0, true));
    bench("3v3 4技能 buff +池 全量", &state(3, 4, 5, true));
}
