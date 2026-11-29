pub mod ball_type;
pub mod battle_action;
pub mod battle_event;
pub mod battle_pet_spec;
pub mod battle_skill_spec;
pub mod battle_state;
pub mod battle_team_spec;
pub mod buff;
pub mod buff_entry;
pub mod common_skill;
pub mod counter_type;
pub mod damage_result;
/// 伤害推演（ADR-334）：公式输入 + 分步 + 通道归因，可选出参供战报/PVE 预览导出。
pub mod damage_derivation;
pub mod devotion_type;
pub mod dice_effect;
pub mod match_format;
pub mod pet_battle_state;
pub mod phase_context;
pub mod qiao_bian_scope;
pub mod skill_choice;
pub mod snapshot;
pub mod skill_override;
pub mod status_effect;
pub mod team_mark;

pub use ball_type::BallType;
pub use battle_action::BattleAction;
pub use battle_event::BattleEvent;
pub use battle_pet_spec::BattlePetSpec;
pub use battle_skill_spec::BattleSkillSpec;
pub use battle_state::{BattleSide, BattleState, InheritedSwitchInBuff, PendingEvolutionDirection, PendingSwitchRequest, TurnPhase, Weather};
pub use battle_team_spec::BattleTeamSpec;
pub use buff::{BuffEntry, BuffKey};
pub use counter_type::CounterType;
pub use damage_result::DamageResult;
pub use devotion_type::DevotionType;
pub use dice_effect::DiceFieldEffect;
pub use match_format::{
    GameTurnMode, DRAFT3V3_LIVES, FRIENDLY_MAX_TURNS, MatchFormat, RANKED_MAX_TURNS, RULE_MAX_TURNS,
};
pub use pet_battle_state::{PetBattleState, SkillFaceSource};
pub use phase_context::PhaseContext;
pub use qiao_bian_scope::QiaoBianScope;
pub use skill_choice::SkillChoice;
pub use skill_override::SkillOverride;
pub use status_effect::{StatusEffect, StatusType};
pub use team_mark::{MarkCategory, MarkType, TeamMark};