/// 天气类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Weather {
    /// 无天气。
    None,
    /// 雪天：场上精灵每回合获得 2 层冻结。
    Snow,
    /// 沙暴：地系技能能耗减半。
    Sandstorm,
    /// 雨天：水系技能威力 +75%。
    Rain,
    /// 雷鸣：双方每回合结束获得 1 层引电（官方现行 desc_3021，DBT-ENGINE-010；
    /// 电系免疫爆发伤害但仍累积/消耗）。
    Thunder,
}