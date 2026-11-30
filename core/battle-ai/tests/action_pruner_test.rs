//! ActionPruner 单测（2026-09-25 七组件专项批2：R1-R4 补实后首次有测试）。
//!
//! 覆盖：R1 非法换人剔除、R2 能量充足剔聚能、R3 有伤害技时状态技降权不删除
//! （ADR-298 D3，2026-11-07 起即为排序语义）、R4 严格占优剔除（矩阵后处理）、
//! R5 启发式 Top-N 与索引空间（聚能非槽位 0）。
use battle_ai::action_pruner::ActionPruner;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::battle_state::{BattleSide, BattleState};
use battle_core::models::pet_battle_state::PetBattleState;

fn skill(name: &str, power: i32, category: &str) -> BattleSkillSpec {
    BattleSkillSpec {
        id: format!("id_{name}"),
        name: name.to_string(),
        power,
        r#type: "normal".to_string(),
        category: category.to_string(),
        energy_cost: 2,
        ..Default::default()
    }
}

/// side0：携带 [伤害技, 状态技]，聚能由 runtime_skills 追加（索引 = 2）。
/// side1：单只占位（不参与断言）。
fn make_state(energy: i32) -> BattleState {
    let spec0 = BattlePetSpec {
        id: "p0".to_string(),
        name: "受测精灵".to_string(),
        types: vec!["normal".to_string()],
        level: 60,
        skills: vec![
            skill("撞击", 40, "physical"),
            skill("威吓", 0, "status"),
        ],
        stats: PetStatsSpec { hp: 100, attack: 100, magic_attack: 100, defense: 100, magic_defense: 100, speed: 100 },
        ..Default::default()
    };
    let spec_bench = BattlePetSpec {
        id: "p0b".to_string(),
        name: "阵亡替补".to_string(),
        ..Default::default()
    };
    let spec1 = BattlePetSpec {
        id: "p1".to_string(),
        name: "对手".to_string(),
        types: vec!["normal".to_string()],
        level: 60,
        skills: vec![skill("撞击", 40, "physical")],
        ..Default::default()
    };
    let mut sides = Vec::new();
    // side0：当前精灵 + 一个阵亡替补（供 R1 断言）
    {
        let mut bench = PetBattleState::new(spec_bench, 2, 100, 0, 10);
        bench.current_hp = 0;
        bench.fainted = true;
        sides.push(BattleSide {
            pets: vec![
                {
                    let mut p = PetBattleState::new(spec0, 1, 100, energy, 10);
                    p.current_hp = 80; // 非满血（R5 换人评分用）
                    p
                },
                bench,
            ],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        });
    }
    sides.push(BattleSide {
        pets: vec![PetBattleState::new(spec1, 3, 100, 5, 10)],
        current_idx: 0,
        lives: 4,
        ..Default::default()
    });
    BattleState { sides, turn: 1, ..Default::default() }
}

/// 聚能在 runtime_skills 中的索引 = 携带技能数（非固定 0）——索引空间契约。
#[test]
fn gather_energy_index_is_runtime_len() {
    let state = make_state(3);
    let runtime = state.sides[0].current_pet().runtime_skills();
    let idx = runtime
        .iter()
        .position(|s| s.is_common)
        .expect("runtime 应含通用技能（聚能）");
    assert_eq!(
        idx,
        state.sides[0].current_pet().spec.skills.len(),
        "聚能索引应为携带技能数（runtime 追加位置）"
    );
}

/// R1：阵亡替补的换人动作被剔除（合法动作集收缩）。
#[test]
fn r1_removes_fainted_switch_target() {
    let state = make_state(3);
    let pruner = ActionPruner::new(4, 8.0);
    let actions = vec![
        BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None },
        BattleAction::SwitchPet { pet_index: 1, use_resonance: false }, // 阵亡替补 → 非法
    ];
    let out = pruner.prune_one_side(&state, 0, &actions);
    assert!(
        !out.iter().any(|a| matches!(a, BattleAction::SwitchPet { .. })),
        "R1：阵亡替补换人应被剔除（实际 {:?}）",
        out
    );
    assert!(out.iter().any(|a| matches!(a, BattleAction::UseSkill { .. })), "技能动作保留");
}

/// R2：能量充足（≥ 阈值或满上限）→ 聚能动作被剔除；能量不足 → 保留。
#[test]
fn r2_removes_gather_when_energy_saturated() {
    let pruner = ActionPruner::new(4, 8.0);
    // 能量 9（≥ 阈值 8）：聚能被剔
    let state_hi = make_state(9);
    let gather_idx = state_hi.sides[0].current_pet().spec.skills.len();
    let actions = vec![
        BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None },
        BattleAction::UseSkill { skill_index: gather_idx, use_resonance: false, skill_choice: None },
    ];
    let out_hi = pruner.prune_one_side(&state_hi, 0, &actions);
    assert!(
        !out_hi.iter().any(|a| matches!(a, BattleAction::UseSkill { skill_index, .. } if *skill_index == gather_idx)),
        "R2：能量充足时聚能应被剔除"
    );

    // 能量 3（< 阈值）：聚能保留
    let state_lo = make_state(3);
    let out_lo = pruner.prune_one_side(&state_lo, 0, &actions);
    assert!(
        out_lo.iter().any(|a| matches!(a, BattleAction::UseSkill { skill_index, .. } if *skill_index == gather_idx)),
        "R2：能量不足时聚能应保留（实际 {:?}）",
        out_lo
    );
}

/// R3：有伤害技能时纯状态技被剔除。
/// R3：有伤害技能时纯状态技**降权不删除**（ADR-298 D3，2026-11-07 起）。
///
/// 旧断言（`out.len() == 1`，删除语义）自 ADR-298 P2「裁剪降权」落地后即失效：
/// 现行为是**数量守恒 + 排序**——伤害技在前、纯状态技排尾，由 R5 超限时优先淘汰
/// （DBT-ML-014 ③：直接删除会让 teacher 候选掩码永不含「叠增益」）。
#[test]
fn r3_demotes_status_when_damage_available() {
    let state = make_state(3); // 能量不足，避免 R2 干扰
    let pruner = ActionPruner::new(4, 8.0);
    let actions = vec![
        BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None }, // 撞击（伤害）
        BattleAction::UseSkill { skill_index: 1, use_resonance: false, skill_choice: None }, // 威吓（状态）
    ];
    let out = pruner.prune_one_side(&state, 0, &actions);
    assert_eq!(out.len(), 2, "R3 只降权不删除：数量守恒（实际 {:?}）", out);
    assert!(
        matches!(&out[0], BattleAction::UseSkill { skill_index, .. } if *skill_index == 0),
        "伤害技应排在前面（实际 {:?}）",
        out
    );
    assert!(
        matches!(&out[1], BattleAction::UseSkill { skill_index, .. } if *skill_index == 1),
        "纯状态技降权到尾部而非删除（实际 {:?}）",
        out
    );
}

/// R4：严格占优剔除（矩阵后处理）——B 全列 ≥ A 且至少一列严格 → A 被剔。
#[test]
fn r4_prunes_strictly_dominated() {
    let a = BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None };
    let b = BattleAction::UseSkill { skill_index: 1, use_resonance: false, skill_choice: None };
    let c = BattleAction::UseSkill { skill_index: 2, use_resonance: false, skill_choice: None };
    // A=[0.2,0.2] 被 B=[0.5,0.6] 严格占优；C=[0.9,0.1] 不被占优（列1更差）
    let values = vec![vec![0.2, 0.2], vec![0.5, 0.6], vec![0.9, 0.1]];
    let actions = vec![a, b, c];
    let kept = ActionPruner::prune_dominated(&values, &actions);
    let idxs: Vec<usize> = kept.iter().map(|(i, _)| *i).collect();
    assert!(!idxs.contains(&0), "R4：严格占优动作应被剔除（实际 {:?}）", idxs);
    assert!(idxs.contains(&1) && idxs.contains(&2), "非占优动作保留");
}

/// R4 边界：全同分（无严格占优）→ 不剔除任何动作（防止清空）。
#[test]
fn r4_keeps_all_when_ties() {
    let actions: Vec<BattleAction> = (0..3)
        .map(|i| BattleAction::UseSkill { skill_index: i, use_resonance: false, skill_choice: None })
        .collect();
    let values = vec![vec![0.5, 0.5]; 3];
    let kept = ActionPruner::prune_dominated(&values, &actions);
    assert_eq!(kept.len(), 3, "全同分应全部保留");
}

/// R5：超限时按启发式保留 Top-N，且高威力技能优先于低威力（索引空间已修正）。
#[test]
fn r5_keeps_top_n_by_real_power() {
    let mut state = make_state(3);
    // 让携带技能为 [低威力, 高威力]，聚能索引 = 2
    {
        let pet = state.sides[0].current_pet_mut();
        pet.spec.skills = vec![skill("轻击", 20, "physical"), skill("重击", 120, "physical")];
    }
    let pruner = ActionPruner::new(1, 8.0);
    let actions = vec![
        BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None }, // 轻击
        BattleAction::UseSkill { skill_index: 1, use_resonance: false, skill_choice: None }, // 重击
    ];
    let out = pruner.prune_one_side(&state, 0, &actions);
    assert_eq!(out.len(), 1);
    assert!(
        matches!(&out[0], BattleAction::UseSkill { skill_index, .. } if *skill_index == 1),
        "R5：应保留高威力技能（实际 {:?}）",
        out
    );
}
