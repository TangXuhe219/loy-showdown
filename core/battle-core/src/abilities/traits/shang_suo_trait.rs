//! 身份锚点（勿以拼音文件名猜特性名）：官方名「上锁」，种子库 traits 表。
use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 上锁 — 敌方本回合使用的技能，冷却 1 回合。
///
/// 官方文本（种子库 traits）：「敌方本回合使用的技能，冷却1回合。」
///
/// 实现口径（2026-09-25 实装；此前为空桩）：
/// - 触发：受击后（`on_after_taking_damage_mut`，仅实际技能伤害 > 0，与"刺肤"同时机）
/// - 目标技能 = 本次**打到自己的那个技能**（即攻击方本回合使用的攻击技）
/// - 施加 1 回合冷却，走统一冷却漏斗（键 = 技能名，**累加**语义，用户 2026-09-25
///   裁定）——与威慑/破防/一意孤行同通道，多来源同回合命中同一技能即叠加。
pub struct ShangSuoTrait;

impl ShangSuoTrait {
    /// 冷却回合数（官方文本：1 回合）。
    pub const COOLDOWN_TURNS: i32 = 1;
}

impl Trait for ShangSuoTrait {
    fn on_after_taking_damage_mut(
        &self,
        state: &mut BattleState,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        damage: i32,
        _type_modifier: f64,
        _hit_count: i32,
    ) {
        if damage <= 0 {
            return;
        }
        // 冷却按技能名计入**攻击方**（其本回合使用的技能），累加 + 施加回合标记
        let pet = state.sides[attacker_idx].current_pet_mut();
        let entry = pet.skill_cooldowns.entry(skill.name.clone()).or_insert(0);
        *entry = (*entry + Self::COOLDOWN_TURNS).max(0);
        pet.cooldowns_applied_this_turn.insert(skill.name.clone());
        let attacker_name = pet.spec.name.clone();
        state.add_log(format!(
            "    [上锁] {} 的【{}】冷却{}回合",
            attacker_name,
            skill.name,
            Self::COOLDOWN_TURNS
        ));
    }
}
