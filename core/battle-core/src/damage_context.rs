//! ADR-444 D5.1：伤害预估上下文内容哈希（单一真相源）。
//!
//! 为什么存在：旧前端缓存以「快照对象引用」为键，`battleStep` 每回合都产生新对象 ⇒
//! 任何一次重推都把双侧逐技预估重算一遍（受击方 IV×性格全枚举 3750 组合/技能，实机
//! 中位数 2106ms）。本函数把「会影响伤害预估的输入」压成一个 u64：输入没变 ⇒ 哈希不变
//! ⇒ 前端可直接复用上次结果。
//!
//! 口径（ADR-444 §D5.1）：
//! - **不含** `current_hp` / `energy`（`preview_skill_damages` 的 hp% 只用 max_hp；
//!   `quick_damage` 带 hp 的缓存继续保留自己的键，不与本哈希混用）；
//! - 含双方 current、每只宠的 stats/能力等级/特性/配置/技能面/覆写/额外技能/变形槽/
//!   状态（buffs/marks/status）/等级真值/首领化/萌化；
//! - 含天气、相位上下文、回合级技能系别/应对事实（条件威力会读）；
//! - 用 `Debug` 表示子结构：HashMap 迭代序不稳定只造成**多余失效**（安全方向），
//!   不会造成错误命中。
//!
//! 性能：O(宠数 × 技能数)，远小于 3750 枚举（实测 <5ms 量级）；快照生成时重算即可，
//! 所有 mutator 无需手工 bump。

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 单只宠的伤害相关上下文（剔除 HP/能量等不影响伤害口径的易变字段）。
fn pet_context(pet: &PetBattleState) -> String {
    let mut p = pet.clone();
    // 口径：hp% 只用 max_hp；current_hp/energy 不入哈希（D5.1）。
    p.current_hp = 0;
    p.energy = 0;
    p.fainted_turn = None;
    p.healed_this_turn = 0;
    format!("{p:?}")
}

/// 伤害预估上下文哈希（进程内缓存键；跨进程/跨版本不承诺稳定）。
pub fn damage_context_hash(state: &BattleState) -> u64 {
    let mut h = DefaultHasher::new();
    // 天气 / 相位 / 回合级条件事实（条件威力、应对、本回合换人/技能系别）。
    format!("{:?}", state.weather).hash(&mut h);
    state.weather_turns.hash(&mut h);
    format!("{:?}", state.phase_context).hash(&mut h);
    state.turn.hash(&mut h);
    state.home_side_idx.hash(&mut h);
    state.used_skill_types_this_turn.iter().collect::<Vec<_>>().sort().hash(&mut h);
    state.switched_in_this_turn.iter().collect::<Vec<_>>().sort().hash(&mut h);
    state.counter_success_side_this_turn.hash(&mut h);
    state.pending_switch.as_ref().map(|p| (p.id, p.side_idx, p.source.clone())).hash(&mut h);
    if let Some(side) = state.sides.first() {
        debug_assert!(!side.pets.is_empty(), "damage_context_hash: empty side");
    }
    for side in &state.sides {
        side.current_idx.hash(&mut h);
        side.lives.hash(&mut h);
        side.resonance_uses_left.hash(&mut h);
        side.resonance_cooldown.hash(&mut h);
        side.skip_to_end.hash(&mut h);
        format!("{:?}", side.team_spec).hash(&mut h);
        format!(
            "{:?}|{:?}|{:?}|{:?}|{:?}|{:?}",
            side.pos_mark,
            side.neg_mark,
            side.extra_pos_marks,
            side.extra_neg_marks,
            side.devotions,
            side.inherited_damage_reduction
        )
        .hash(&mut h);
        for pet in &side.pets {
            pet_context(pet).hash(&mut h);
        }
    }
    h.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::pet_battle_state::PetBattleState;
    use crate::BattleSide;

    fn skill(name: &str, power: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            id: format!("id_{name}"),
            name: name.to_string(),
            power,
            r#type: "fire".to_string(),
            category: "physical".to_string(),
            energy_cost: 1,
            ..Default::default()
        }
    }

    fn pet(name: &str, idx: usize) -> PetBattleState {
        PetBattleState::new(
            BattlePetSpec {
                id: format!("pet_{idx}"),
                name: name.to_string(),
                level: 60,
                types: vec!["fire".to_string()],
                skills: vec![skill("吹火", 40), skill("闪燃", 50)],
                stats: PetStatsSpec::default(),
                base_stats: PetStatsSpec::default(),
                ..Default::default()
            },
            idx as i32,
            100,
            10,
            10,
        )
    }

    fn state() -> BattleState {
        BattleState::new(vec![
            BattleSide { pets: vec![pet("A0", 0), pet("A1", 1)], current_idx: 0, ..Default::default() },
            BattleSide { pets: vec![pet("B0", 2), pet("B1", 3)], current_idx: 0, ..Default::default() },
        ])
    }

    #[test]
    fn hash_changes_with_damage_inputs_and_ignores_hp_energy() {
        let s = state();
        let base = damage_context_hash(&s);

        // HP / 能量变化不入哈希（D5.1：preview hp% 只用 max_hp）。
        let mut hp = s.clone();
        hp.sides[0].pets[0].current_hp = 1;
        hp.sides[0].pets[0].energy = 3;
        assert_eq!(damage_context_hash(&hp), base);

        // 技能威力（技能面）变化 ⇒ 哈希变化。
        let mut power = s.clone();
        power.sides[0].pets[0].spec.skills[0].power = 60;
        assert_ne!(damage_context_hash(&power), base);

        // 额外授予技能（夺目）⇒ 哈希变化。
        let mut extra = s.clone();
        extra.sides[0].pets[0].extra_skills.push(skill("愿力冲击", 80));
        assert_ne!(damage_context_hash(&extra), base);

        // 技能覆写（落雷/吹火永久威力）⇒ 哈希变化。
        let mut ov = s.clone();
        ov.sides[0].pets[0]
            .skill_overrides
            .entry("吹火".to_string())
            .or_default()
            .power_delta = 20;
        assert_ne!(damage_context_hash(&ov), base);

        // 能力等级/伤害 buff ⇒ 哈希变化。
        let mut buff = s.clone();
        buff.sides[0].pets[0].trait_buffs.insert("attack".to_string(), 2);
        assert_ne!(damage_context_hash(&buff), base);

        // 出战位/天气/等级真值 ⇒ 哈希变化。
        let mut active = s.clone();
        active.sides[1].current_idx = 1;
        assert_ne!(damage_context_hash(&active), base);
        let mut weather = s.clone();
        weather.weather = crate::models::battle_state::Weather::Rain;
        assert_ne!(damage_context_hash(&weather), base);
        let mut level = s.clone();
        level.sides[0].pets[0].level_truth = Some(55);
        assert_ne!(damage_context_hash(&level), base);
    }
}
