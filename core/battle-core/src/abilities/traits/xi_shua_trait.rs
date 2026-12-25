use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 戏耍 — 任意回复转为对敌方等量直接伤害（按实际回复量，不计算溢出）。
///
/// 描述（用户确认 2026-07-25 更新）：
/// "自己无法回复生命，而是将回复生命变为敌方扣除等量生命
/// （仅包含实际回复的生命，不再计算溢出的部分）。"
///
/// 实际效果（对齐 Dart `XiShuaTrait`）：
/// - 拦截**所有来源**的回复（技能回复、特性回复、印记回复、吸血等）——
///   覆写 [Trait::on_before_heal]（2026-07-25 阶段5 从 on_before_life_steal_heal
///   迁移到 on_before_heal，扩展拦截范围）
/// - 把本应当回复的血量转为对敌方造等量伤害
/// - 敌方扣血量 = 实际回复量（min(incoming, max_hp - current_hp)），不计算溢出
/// - 敌方扣血为直接扣血（纯伤害），共用生命扣减，
///   不触发偏振减免、不触发受击特性（如刺肤反击）、不算作"攻击"
/// - 返回 true 阻止自身回复（heal 返回 0，不修改 current_hp）
pub struct XiShuaTrait;
impl Trait for XiShuaTrait {
    /// 通用回复前拦截：任意 heal 调用前触发。
    fn on_before_heal(&self, state: &mut BattleState, side_idx: usize, incoming_amount: i32) -> bool {
        let pet_name = state.sides[side_idx].current_pet().spec.name.clone();
        let opponent_idx = 1 - side_idx;
        // 防御性检查：敌方已阵亡时不触发（理论上不会，因为阵亡后会被换人）
        if state.sides[opponent_idx].current_pet().fainted {
            return false;
        }
        // 计算实际回复量（封顶为 maxHp - currentHp，"不计算溢出的部分"）
        let pet = state.sides[side_idx].current_pet();
        let heal_cap = pet.max_hp - pet.current_hp;
        let actual_heal = if incoming_amount < heal_cap {
            incoming_amount
        } else {
            heal_cap
        };
        // 已满血或溢出（actual_heal <= 0）：阻止回复但不扣敌
        if actual_heal <= 0 {
            state.add_log(format!(
                "    [戏耍] {} 已满血，回复转为伤害但无实际回复量，敌方不受伤害",
                pet_name
            ));
            return true;
        }
        // 对敌方造成直接伤害（纯伤害，共用生命扣减）
        // 不触发偏振减免、不触发受击特性、不算作"攻击"
        let opponent_name = state.sides[opponent_idx].current_pet().spec.name.clone();
        let opponent = state.sides[opponent_idx].current_pet_mut();
        let actual_damage = opponent.take_damage(actual_heal);
        let fainted = opponent.fainted;
        let opp_hp = opponent.current_hp;
        let opp_max_hp = opponent.max_hp;
        // 结束对 opponent 的可变借用后再写日志
        if fainted {
            state.add_log(format!(
                "    [戏耍] 回复转为直接伤害，敌方 {} 受到 {} 点直接伤害并阵亡！",
                opponent_name, actual_damage
            ));
        } else {
            state.add_log(format!(
                "    [戏耍] 回复转为直接伤害，敌方 {} 受到 {} 点直接伤害（HP:{}/{}）",
                opponent_name, actual_damage, opp_hp, opp_max_hp
            ));
        }
        // 返回 true 阻止自身回复
        true
    }

    fn on_before_life_steal_heal(&self, _state: &BattleState, _side_idx: usize, _incoming_amount: i32) -> bool {
        // 旧钩子保留为空实现（向后兼容）：戏耍已迁移到 on_before_heal，
        // 拦截所有来源回复（含吸血）。
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::pet_battle_state::PetBattleState;

    /// 构造测试状态：侧 0 持有戏耍（可回复 60），侧 1 满血 100。
    fn make_state(side0_hp: i32, side1_hp: i32) -> BattleState {
        let make_pet = |name: &str, trait_name: &str, hp: i32| PetBattleState {
            spec: crate::models::battle_pet_spec::BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                trait_name: Some(trait_name.to_string()),
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 100,
            current_hp: hp,
            ..Default::default()
        };
        BattleState {
            sides: vec![
                crate::models::battle_state::BattleSide {
                    pets: vec![make_pet("己方", "戏耍", side0_hp)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                crate::models::battle_state::BattleSide {
                    pets: vec![make_pet("敌方", "无", side1_hp)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        }
    }

    /// 戏耍：拦截回复，转为对敌方等量直接伤害（按实际回复量）。
    #[test]
    fn test_xi_shua_intercepts_heal_and_damages_opponent() {
        let mut state = make_state(40, 80);
        let t = XiShuaTrait;
        // 回复 30 → 实际回复量 min(30, 100-40)=30 → 敌方 -30
        let blocked = t.on_before_heal(&mut state, 0, 30);
        assert!(blocked, "戏耍应拦截回复");
        assert_eq!(state.sides[0].current_pet().current_hp, 40, "自身不应回复");
        assert_eq!(state.sides[1].current_pet().current_hp, 50, "敌方应被扣 30");
    }

    /// 戏耍：溢出部分不计算——回复量超过可回复上限时，敌方只扣实际回复量。
    #[test]
    fn test_xi_shua_uses_actual_heal_not_incoming() {
        let mut state = make_state(90, 80);
        let t = XiShuaTrait;
        // 回复 30，但实际回复量 min(30, 100-90)=10 → 敌方 -10
        let blocked = t.on_before_heal(&mut state, 0, 30);
        assert!(blocked);
        assert_eq!(state.sides[0].current_pet().current_hp, 90, "自身不应回复");
        assert_eq!(state.sides[1].current_pet().current_hp, 70, "敌方应只被扣 10");
    }

    /// 戏耍：已满血时阻止回复但不扣敌。
    #[test]
    fn test_xi_shua_full_hp_no_damage() {
        let mut state = make_state(100, 80);
        let t = XiShuaTrait;
        let blocked = t.on_before_heal(&mut state, 0, 30);
        assert!(blocked, "满血也应阻止回复");
        assert_eq!(state.sides[0].current_pet().current_hp, 100);
        assert_eq!(state.sides[1].current_pet().current_hp, 80, "无实际回复量，敌方不受伤害");
    }

    /// 戏耍：敌方 HP 归 0 时标记阵亡。
    #[test]
    fn test_xi_shua_can_faint_opponent() {
        let mut state = make_state(40, 20);
        let t = XiShuaTrait;
        // 回复 30 → 实际回复量 30 → 敌方 20 - 30 = 0 → 阵亡
        let blocked = t.on_before_heal(&mut state, 0, 30);
        assert!(blocked);
        assert_eq!(state.sides[1].current_pet().current_hp, 0);
        assert!(state.sides[1].current_pet().fainted);
    }

    #[test]
    fn blood_guard_survives_converted_healing_until_turn_end() {
        let mut state = make_state(40, 15);
        state.sides[1].current_pet_mut().blood_guard_this_turn = true;
        assert!(XiShuaTrait.on_before_heal(&mut state, 0, 30));
        let target = state.sides[1].current_pet_mut();
        assert_eq!(target.current_hp, 0);
        assert!(target.is_alive());
        assert_eq!(target.take_damage(5), 0);
        assert!(!target.fainted);
        assert_eq!(state.sides[0].current_pet().current_hp, 40);
    }
}
