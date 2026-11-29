//! 回合动态空白行排查（用户 2026-11-11 截图：阶段头/事件行大量空白、
//! 「未知精灵 -0」「共鸣魔法 ()」）。只读序列化事件流，找退化形状。

use battle_core::models::battle_pet_spec::PetStatsSpec;
use battle_core::{
    BattleAction, BattleEngine, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState,
    BattleTeamSpec, PetBattleState,
};

fn engine() -> BattleEngine {
    BattleEngine::new(None, None, |_a, _b| 1.0)
}

fn skill(name: &str, ty: &str) -> BattleSkillSpec {
    BattleSkillSpec {
        id: name.to_string(),
        name: name.to_string(),
        power: 40,
        r#type: ty.to_string(),
        category: "physical".to_string(),
        energy_cost: 1,
        counter_type: "none".to_string(),
        ..Default::default()
    }
}

#[test]
fn print_events_for_two_turns() {
    let stats = PetStatsSpec {
        hp: 900,
        attack: 100,
        magic_attack: 100,
        defense: 100,
        magic_defense: 100,
        speed: 100,
    };
    let mk = |id: &str, name: &str, skills: Vec<BattleSkillSpec>| {
        let spec = BattlePetSpec {
            id: id.to_string(),
            name: name.to_string(),
            types: vec!["normal".to_string()],
            level: 50,
            skills,
            stats,
            base_stats: stats,
            ..Default::default()
        };
        (spec.clone(), PetBattleState::new(spec, 1, 900, 10, 10))
    };
    let (s0, p0) = mk("p1_0", "机幕方舟", vec![skill("撞击", "normal"), skill("聚能", "normal")]);
    let (s1, p1) = mk("p2_0", "古啦多", vec![skill("敌撞", "normal")]);
    let side0 = BattleSide::new(
        BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![s0], ..Default::default() },
        vec![p0],
    );
    let side1 = BattleSide::new(
        BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![s1], ..Default::default() },
        vec![p1],
    );
    let mut state = BattleState::new(vec![side0, side1]);
    let engine = engine();

    // 开局回合前传动（新链路，含其产生的早期事件）
    engine.apply_opening_transmission(&mut state);
    let act = |i: usize| BattleAction::UseSkill {
        skill_index: i,
        use_resonance: false,
        skill_choice: None,
    };

    for turn in 1..=2 {
        engine.execute_pre_action(&mut state);
        engine.execute_turn(&mut state, act(0), act(0));
        println!("── turn {turn} ──");
        for (idx, e) in state.events.iter().enumerate() {
            let text = format!("{e:?}");
            let suspect = text.contains("(\"" ) || text.len() < 40;
            println!(
                "{idx:03} {} {}",
                if suspect { "[SUSPECT]" } else { "" },
                &text[..text.len().min(200)]
            );
        }
        // 回合末清空事件（模拟快照切片口径）：下一回合只看新增
        state.events.clear();
        state.event_phases.clear();
    }
}
