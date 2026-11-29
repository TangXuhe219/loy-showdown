use crate::abilities::r#trait::Trait;
use crate::abilities::rule_capability::RuleCapability;
use crate::models::pet_battle_state::PetBattleState;

/// 虫群突袭 — 队伍中每有1只其他虫系精灵，双攻+15%。
///
/// ⚠️ 官方文本写「攻防速+15%」，当前引擎实现只返回 `attack` 通道；
/// 这是已知的引擎/文本差异，规则能力按**实际实现**导出为 `attack`，
/// 待用户裁定后再改结算（不在分析层擅自补 defense/speed）。
pub struct ChongQunTuXiTrait;
impl Trait for ChongQunTuXiTrait {
    fn rule_capabilities(&self) -> Vec<RuleCapability> {
        vec![RuleCapability::TeamTypeScaling {
            element: "bug".to_string(),
            per_ally: 0.15,
            channels: vec!["attack".to_string()],
        }]
    }

    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        if stat != "attack" { return 0.0; }
        let bug_count = pet.teammate_types.iter().filter(|t| *t == "bug").count();
        bug_count as f64 * 0.15
    }
}