pub mod battle_engine;
pub mod effect_context;
pub mod faint_handler;
pub mod skill_effect_handler;
pub mod legal_action_generator;
pub mod mark_effect_resolver;
pub mod phase_resolver;
pub mod pseudo_random;
pub mod pre_turn_phase_resolver;
pub mod resonance_phase_resolver;
pub mod skill_phase_resolver;
pub mod skill_preview_calculator;
pub mod starfall_preview;
pub mod switch_phase_resolver;
pub mod transmission_calculator;
pub mod turn_end_phase_resolver;
pub mod type_effectiveness_resolver;

pub use battle_engine::BattleEngine;
pub use effect_context::{EffectContext, EngineContext};
pub use faint_handler::FaintHandler;
pub use legal_action_generator::LegalActionGenerator;
pub use mark_effect_resolver::MarkEffectResolver;
// PhaseResolver 已废弃，各阶段解析器改为 stateless struct
pub use pre_turn_phase_resolver::PreTurnPhaseResolver;
pub use resonance_phase_resolver::{
    resonance_max_uses, resonance_type_key, resonance_willpower_strike,
    resonance_wish_strike_index, runtime_skills_for_side, ResonancePhaseResolver,
    RESONANCE_WISH_STRIKE_ID,
};
pub use skill_phase_resolver::SkillPhaseResolver;
pub use skill_preview_calculator::SkillPreviewCalculator;
pub use switch_phase_resolver::SwitchPhaseResolver;
pub use transmission_calculator::TransmissionCalculator;
pub use turn_end_phase_resolver::TurnEndPhaseResolver;
pub use type_effectiveness_resolver::TypeEffectivenessResolver;