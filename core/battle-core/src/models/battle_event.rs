/// 战斗事件枚举。
///
/// 引擎在 6 个阶段产出的事件，服务端在回合结算后下发给客户端。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub enum BattleEvent {
    SettlementEnergy { pet_id: String, source: String, amount: i32 },
    /// Internal accounting only. Emit at the HP write, before on_healed callbacks.
    Healing { pet_id: String, source: String, amount: i32 },
    /// 阶段开始事件。
    PhaseStart {
        phase_code: String,
        phase_label: String,
    },
    /// 伤害结算事件。
    ///
    /// `derivation`（ADR-334，2026-11-10 新增）：伤害推演（公式输入 + 分步 + 通道归因）。
    /// 仅在采集开启的主伤害结算上填充；AI/rollout 等热路径为 `None`。
    /// 序列化时空值不产键（`snapshot::battle_event_to_json`），旧消费方无需改。
    Damage {
        attacker_id: String,
        defender_id: String,
        skill_id: String,
        skill_name: String,
        damage: i32,
        defender_hp_after: i32,
        hit_count: i32,
        is_counter_success: bool,
        /// ADR-373：被应对技能的类别（`physical/magical/status/defense`）。
        /// 仅应对成功方的事件填充；被应对方/反击事件为 None。
        /// **不参与任何判定**，只供客户端编排「被应对动作先出→30% 应对动作插入」。
        countered_skill_category: Option<String>,
        /// 伤害推演（可选；**不参与任何判定**，只供呈现）。
        derivation: Option<Box<crate::models::damage_derivation::DamageDerivation>>,
    },
    /// 精灵倒下事件。
    Faint {
        player_id: String,
        pet_id: String,
    },
    /// 精灵复活事件。
    Revive {
        player_id: String,
        pet_id: String,
        hp_after: i32,
    },
    /// 换人事件。
    Switch {
        player_id: String,
        old_pet_id: String,
        new_pet_id: String,
    },
    /// 共鸣魔法触发事件。
    Resonance {
        player_id: String,
        resonance_type: String,
    },
    /// 首领化事件。
    LeaderTransform {
        player_id: String,
        pet_id: String,
    },
    /// 形态转化事件。
    FormTransform {
        player_id: String,
        pet_id: String,
    },
    /// 状态效果附加事件。
    StatusApplied {
        pet_id: String,
        status_type: String,
        stacks: i32,
    },
    /// 状态效果 tick 事件。
    StatusTick {
        pet_id: String,
        status_type: String,
        damage: i32,
    },
    /// 状态效果清除事件。
    StatusCleared {
        pet_id: String,
    },
    /// 天气变化事件。
    WeatherChanged {
        weather: String,
        turns: i32,
    },
    /// 队伍印记附加事件。
    MarkApplied {
        player_id: String,
        mark_type: String,
        stacks: i32,
    },
    /// 队伍印记消耗事件。
    MarkConsumed {
        player_id: String,
        mark_type: String,
        stacks: i32,
    },
    /// 能力等级变化事件。
    StatStageChanged {
        pet_id: String,
        stat_name: String,
        delta: i32,
    },
    /// 特性触发事件。
    TraitTriggered {
        pet_id: String,
        trait_name: String,
        effect_brief: String,
    },
    /// 骰子掷点事件（「游戏的本质」S5，ADR-303）：holder 入场掷骰生效。
    DiceRolled {
        holder_side: usize,
        holder_pet_id: String,
        roll: i32,
        stage: u8,
    },
    /// 骰子效果清空事件（对手切人消散；镜像对局各清对方）。
    DiceEffectsCleared {
        switching_side: usize,
        cleared: usize,
    },
    /// 非攻击技能使用事件。
    SkillUsed {
        player_id: String,
        pet_id: String,
        skill_id: String,
        skill_name: String,
        category: String,
        is_counter_success: bool,
        /// ADR-373：被应对技能的类别（`physical/magical/status/defense`）。
        /// 仅应对成功方的事件填充；被应对方/反击事件为 None。
        countered_skill_category: Option<String>,
    },
}