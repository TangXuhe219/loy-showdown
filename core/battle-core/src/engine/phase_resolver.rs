// PhaseResolver 已废弃。
//
// 原先 PhaseResolver 持有 &BattleEngine 引用并通过 unsafe 获取 &mut BattleState，
// 违反了 Rust 借用规则。重构后各阶段解析器改为 stateless struct，
// 方法签名统一为 fn(state: &mut BattleState, engine: &BattleEngine, ...)，
// 由调用方（BattleEngine）传入 state 可变引用。
//
// 参见各具体解析器：PreTurnPhaseResolver、ResonancePhaseResolver、
// SwitchPhaseResolver、SkillPhaseResolver、TurnEndPhaseResolver。