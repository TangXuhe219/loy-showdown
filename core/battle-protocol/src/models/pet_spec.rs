use super::skill_spec::SkillSpec;
use serde::{Deserialize, Serialize};

/// 萌化退化链中的一个形态阶段（协议层简单结构）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DevolutionStageSpec {
    pub name: Option<String>,
    pub trait_name: Option<String>,
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
    pub type1: String,
    pub type2: Option<String>,
}

#[allow(dead_code)]
fn default_type() -> String {
    "normal".to_string()
}

/// 首领形态种族值（协议层简单结构）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LeaderBaseStatsSpec {
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
}

/// 分支进化首领形态规格（协议层）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LeaderFormSpec {
    pub name: String,
    pub base_stats: LeaderBaseStatsSpec,
    pub type1: String,
    pub type2: Option<String>,
    pub trait_name: Option<String>,
    pub token_icon_path: Option<String>,
}

/// 进化方向卡片规格（会话W 2026-09-08 新增；对齐引擎 LeaderFormInfo：
/// 形态名 + 特性 + 属性，与互搏页 EvolutionDirectionModal 同口径）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EvolutionDirectionSpec {
    pub name: String,
    pub trait_name: Option<String>,
    pub types: Vec<String>,
}

/// 精灵规格。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PetSpec {
    pub id: String,
    pub name: String,
    pub form_name: Option<String>,
    pub max_hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
    pub type1: String,
    pub type2: Option<String>,
    pub nature_name: Option<String>,
    pub trait_name: Option<String>,
    pub leader_trait_name: Option<String>,
    pub leader_name: Option<String>,
    pub leader_base_stats: Option<LeaderBaseStatsSpec>,
    pub bloodline_type: Option<String>,
    /// 体重（kg，官方区间中值；体重挡位技能消费；缺省 None = 降级基础威力）。
    #[serde(default)]
    pub weight: Option<f64>,
    /// 正向进化目标形态（腾挪/保卫/好象坏象 消费；缺省 None = 无）。
    /// 结构复用 [DevolutionStageSpec]（name/trait_name/六维/type1/type2）——
    /// 与 Dart「复用 DevolutionStage 类型」同设计。
    #[serde(default)]
    pub evolution_form: Option<DevolutionStageSpec>,
    pub bloodline_element: Option<String>,
    pub devolution_chain: Option<Vec<DevolutionStageSpec>>,
    pub initial_evolution_index: Option<i32>,
    pub ball_type: Option<String>,
    pub leader_forms: Option<Vec<LeaderFormSpec>>,
    pub skills: Vec<SkillSpec>,
    /// **可学习技能池**（ADR-294 AD-6）：复写/取念/借用的候选来源 + 夺目授予候选。
    ///
    /// 可选字段：旧客户端不传 → 空 → 引擎回退携带面（行为与今天一致）。
    /// 客户端有学习面数据时应传，否则联机对战里变形技抽不到技能（显式回退，不静默）。
    #[serde(default)]
    pub skill_pool: Vec<SkillSpec>,
}

/// 预览六维（E8 敌方完整预览；对齐引擎 PetStatsSpec）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PreviewStatsSpec {
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
}

/// 预览技能行（E8；对齐 Web ReadyPetSkillPreview 口径，cost = 能量消耗）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PreviewSkillSpec {
    pub name: String,
    pub r#type: String,
    pub power: i32,
    pub category: String,
    pub cost: i32,
}

/// 精灵预览规格（仅含可见字段）。
///
/// E8（2026-09-08）：扩 stats/skills/trait_name/level 完整预览（加法字段 +
/// `#[serde(default)]`，旧 JSON 照常反序列化；旧客户端对未知字段默认忽略）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PetPreviewSpec {
    pub name: String,
    pub form_name: Option<String>,
    pub type1: String,
    pub type2: Option<String>,
    #[serde(default)]
    pub stats: Option<PreviewStatsSpec>,
    #[serde(default)]
    pub skills: Vec<PreviewSkillSpec>,
    #[serde(default)]
    pub trait_name: Option<String>,
    #[serde(default)]
    pub level: Option<i32>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::team_spec::TeamSpec;

    /// 带退化链的 TeamSpec 反序列化回归（2026-09-21 P0）：
    /// `DevolutionStageSpec.type1: String` 无 serde default，客户端链阶缺
    /// type1/type2 时整个 TeamSpec 被拒（missing field `type1`），
    /// 建房/排队/挑战全部失败。本测试锁定契约：链阶必须带属性字段。
    fn team_json_with_chain(stage: &str) -> String {
        format!(
            r#"{{
                "name": "t", "resonance_magic": null,
                "pets": [{{
                    "id": "a-0", "name": "喵呜", "form_name": null,
                    "max_hp": 60, "attack": 60, "magic_attack": 60,
                    "defense": 60, "magic_defense": 60, "speed": 60,
                    "type1": "normal", "type2": null,
                    "nature_name": null, "trait_name": null,
                    "leader_trait_name": null, "leader_name": null,
                    "leader_base_stats": null,
                    "bloodline_type": null, "bloodline_element": null,
                    "devolution_chain": [{stage}],
                    "initial_evolution_index": 0,
                    "ball_type": null, "leader_forms": null,
                    "skills": []
                }}]
            }}"#
        )
    }

    #[test]
    fn devolution_chain_with_types_deserializes() {
        let stage = r#"{"name": "喵呜", "trait_name": null, "hp": 40, "attack": 40,
            "magic_attack": 40, "defense": 40, "magic_defense": 40, "speed": 40,
            "type1": "normal", "type2": null}"#;
        let team: TeamSpec = serde_json::from_str(&team_json_with_chain(stage)).unwrap();
        let chain = team.pets[0].devolution_chain.as_ref().unwrap();
        assert_eq!(chain.len(), 1);
        assert_eq!(chain[0].type1, "normal");
        assert_eq!(chain[0].type2, None);
    }

    #[test]
    fn devolution_chain_missing_type1_is_rejected() {
        let stage = r#"{"name": "喵呜", "trait_name": null, "hp": 40, "attack": 40,
            "magic_attack": 40, "defense": 40, "magic_defense": 40, "speed": 40}"#;
        let r: Result<TeamSpec, _> = serde_json::from_str(&team_json_with_chain(stage));
        assert!(r.is_err(), "链阶缺 type1 必须被拒：这是客户端契约红线的反向锁定");
    }
}