use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;

/// AI Agent 统一接口。
///
/// 所有 AI 决策器（[MctsAgent] / [IsmctsAgent] / [RuleBasedAgent]）实现此接口，
/// 供客户端本地 AI 对手（对战 / 军师助手）以统一方式调用不同类型的 AI。
///
/// 设计目的：
/// - 低级 AI（规则型）不使用 MCTS，但需要与 MCTS-based AI 共存
/// - 通过接口隔离，调用方无需感知具体 AI 实现类型
/// - 未来新增 AI 类型（如 MLP 估值网络驱动）只需实现此接口
pub trait AiAgent {
    /// 搜索当前状态下的最佳己方动作。
    ///
    /// [state]：当前战斗状态（不会被修改，实现方内部深拷贝）。
    /// [side_idx]：己方索引（0 或 1）。
    ///
    /// 返回最佳 [BattleAction]，或 None（无合法动作时）。
    fn search(&self, state: &BattleState, side_idx: usize) -> Option<BattleAction>;
}