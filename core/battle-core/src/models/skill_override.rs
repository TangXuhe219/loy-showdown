/// 技能永久覆写值。
///
/// 对应 Dart 端的 [SkillOverride]，存储技能在战斗中产生的永久效果。
#[derive(Debug, Clone)]
pub struct SkillOverride {
    /// 能耗永久变化量（正=增加，负=减少）。
    pub cost_delta: i32,
    /// 威力永久变化量。
    pub power_delta: i32,
    /// 基础威力倍率（默认 1.0）。
    pub power_multiplier: f64,
    /// 连击次数变化量。
    pub hit_count_delta: i32,
    /// 应对成功产生的能耗减免（使用后重置为 0）。
    pub counter_cost_delta: i32,
    /// 定时能耗覆写（3回合限制等）。
    pub timed_cost_delta: i32,
    /// 剩余持续回合数（None = 永久）。
    pub duration: Option<i32>,
    /// 命中时附加的状态效果。
    pub additional_status_on_hit: Option<(String, i32)>,
    /// 本回合是否透射（无视抵抗，typeModifier 下限提升至 1.0）。一次性标记。
    pub is_pierce_this_turn: bool,
    /// 入场待结算标记（落雷专用）。
    ///
    /// 对应 Dart [SkillOverride.pendingEntryBonus]：入场时置 true（不叠加威力），
    /// 下场时检查并清除，同时叠加 powerDelta。
    pub pending_entry_bonus: bool,
    /// 技能被授予迅捷（ADR-042 基建：惊鸿一瞥/月影交错「获得迅捷」用）。
    ///
    /// 一次性：主动换人入场时由 check_swift 消费（对齐 is_swift 技能语义）。
    pub is_swift_granted: bool,
}

impl SkillOverride {
    /// 创建新的空覆写。
    pub fn new() -> Self {
        Self {
            cost_delta: 0,
            power_delta: 0,
            power_multiplier: 1.0,
            hit_count_delta: 0,
            counter_cost_delta: 0,
            timed_cost_delta: 0,
            duration: None,
            additional_status_on_hit: None,
            is_pierce_this_turn: false,
            pending_entry_bonus: false,
            is_swift_granted: false,
        }
    }

    /// 递减 duration（定时效果过期）。
    pub fn tick(&mut self) {
        if let Some(d) = self.duration {
            if d > 1 {
                self.duration = Some(d - 1);
            } else {
                // duration == 1：过期，清空 timedCostDelta 和 duration
                self.timed_cost_delta = 0;
                self.duration = None;
            }
        }
    }
}

impl Default for SkillOverride {
    fn default() -> Self {
        Self::new()
    }
}