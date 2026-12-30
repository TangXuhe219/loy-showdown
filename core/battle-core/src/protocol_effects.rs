//! 协议效果真值 → 引擎状态的**单点应用**（ADR-429 批 2）。
//!
//! ## 为什么存在
//!
//! 「协议 buff 账 → 引擎」的注入逻辑此前只在 wasm 侧长成（`core/wasm/src/lib.rs`
//! 效果注入块：特性层 / 状态系 / 能力等级 / 能耗族 / 吸血 / 湿印记），ffi（Android）
//! 是窄口径——同一份协议数据在两端进引擎的结果不同。本模块把它抽到 battle-core
//! 单点（参照 [`crate::belief_observation`] 的 ADR-404 收敛先例），两端共用一份。
//!
//! ## 口径（逐句保留 wasm 实现语义）
//!
//! - **协议恒高于视觉**（CORR-BATTLE-045）：本模块只消费协议效果账；
//! - **快照重建**：协议账是权威快照——先清引擎内同源状态（我方 Typed 能力等级 /
//!   已注册特性层）再按协议写回（幂等）；
//! - **敌方能力等级不写引擎**（防双计：敌方等级由观测 `enemy_stages` 显式入反解，
//!   ADR-170 P1 口径）：丢弃点旁路把净层数经回执 `enemy_stat_stages` 交给调用方暂存
//!   会话账本 [`crate::calibration::EnemyStatStageLedger`]；仅军师搜索前在 state
//!   **克隆**上由 [`seed_enemy_stat_stages`] 种子，会话态敌方 buffs 保持恒空；
//! - **未映射族如实留痕**（L1-019）：返回 unmapped 明细，调用方记账，禁静默丢弃；
//! - 只写状态，不算数值：tick（中毒 3%/灼烧 2%·衰减半/冻毙线）与免疫判定走引擎
//!   既有实现（CORR-BATTLE-011/012），禁止在此复制公式（L1-018）。
//!
//! ## 天气
//!
//! 协议账本已解析天气（`protocol_wire::buff_state::WeatherState`：rain/snow/sandstorm/
//! thunder + expireRound），但引擎会话此前只有人工校准通道。[`apply_weather_truth`]
//! 补协议 → 引擎自动注入；未建模键（如 dreamland）不写不猜。

use crate::models::buff::{BuffEntry, BuffKey, BuffPolarity, BuffType};
use crate::models::pet_battle_state::PetBattleState;
use crate::models::status_effect::{StatusEffect, StatusType};
use crate::models::team_mark::{MarkType, TeamMark};
use crate::protocol_apply::status_type_of_protocol_buff;

/// 毒印族（队伍级印记；`20070011/12` = 中毒印记及其变体）。
///
/// **单点**：驱动器注入（按簇→侧聚合）与边界探针（最新写入跟踪）共用，
/// 禁各处另抄 id 清单。
pub fn is_poison_mark(id: u64) -> bool {
    matches!(id, 20070011 | 20070012)
}

/// 协议效果 id → 引擎队伍级印记（`MarkType`）。
///
/// 单点清单：id 取自 `protocol_wire::effect_names_generated` 中名称含「印记」的
/// 协议 buff 族（`buff_meta` `buff_type=4` / `groupsigns` 含 26 的印记族）；只列
/// 协议与引擎都有对应物且名称一一对应的 id，未列出的继续 unmapped 留痕（L1-019）。
/// 印记是**队伍级**状态：调用方按侧聚合（最新写入 / 取最大）后写 `BattleSide`，
/// 不在单宠 `apply_effects_to_pet` 里写（该函数没有侧上下文）。
pub fn protocol_mark_type(id: u64) -> Option<MarkType> {
    Some(match id {
        20070011 | 20070012 => MarkType::Poison,
        20010090 | 20010092 => MarkType::Slow,
        20170011 | 20170012 => MarkType::Photo,
        20210040 | 20210042 => MarkType::Wind,
        20210060 | 20210061 => MarkType::Charge,
        20230020 | 20230021 | 20230022 => MarkType::Attack,
        20320070 | 20320071 => MarkType::Wet,
        20490020 | 20490021 => MarkType::Spirit,
        20490030 | 20490031 => MarkType::Thorn,
        // ADR-571 D31：暗涌印记 mark 本体（20490390/20490391）——此前未映射，
        // 侧级 DarkSurge 层数恒 0，离场结算逻辑永不触发。随机结果由协议
        // 观测 `_obs_roll_*` 覆盖（见 OBS_RANDOM_STAT_ROLL_PREFIX）。
        20490390 | 20490391 => MarkType::DarkSurge,
        20530070 | 20530071 => MarkType::Dragon,
        20930080 | 20930081 => MarkType::Electric,
        20940010 | 20940011 => MarkType::Meteor,
        _ => return None,
    })
}

/// 引擎队伍级印记全集（快照重建时清旧用；与 [`protocol_mark_type`] 的覆盖范围一致）。
pub const ALL_TEAM_MARK_TYPES: &[MarkType] = &[
    MarkType::Wet,
    MarkType::Dragon,
    MarkType::Charge,
    MarkType::Wind,
    MarkType::Electric,
    MarkType::Photo,
    MarkType::Attack,
    MarkType::Sprout,
    MarkType::Slow,
    MarkType::Spirit,
    MarkType::Meteor,
    MarkType::Poison,
    MarkType::Thorn,
    MarkType::ElectricInduction,
    MarkType::DarkSurge,
];

/// 协议 trait buff 层数 → 引擎 `trait_buffs` 层数换算（2026-12-24 初版，2026-12-26 修正）。
///
/// ## 为什么需要
///
/// 协议 `stackResult` 的单位**因特性而异**（以实机协议采集为准，不能只看官方百分比）：
/// - **10% 单位族**：协议层数按每层 10% 累加（`buff_meta` value=1000 万分位）——
///   爆燃每次火系技能 +3 层（=+30%）、专注力入场 10 层（=+100%）、助燃 +2 层（=+20%）、
///   全神贯注 10→8→6→4→2、恶魔的晚宴 +5 层（=+50%）；而引擎 `trait_buffs` 按
///   「特性一次触发/固定份数 = 1 层」记账（爆燃 1 层 ×30%、专注力 5 层 ×20%）。
///   直接把协议层数写进 `trait_buffs` 会把 3 层爆燃（+30%）当成 3×30%=+90%
///   （实机锚：2026-12-24 烈火战神 吹火 173/190/1516/505 对拍）。
/// - **触发次数族**：协议层数本身就是「触发次数」（每触发 +1）——蓄电池 1→2→3→4→5、
///   超级电池 1→2→3（见 `docs/verify/evidence/machine/replay-panel_*.log` 的
///   `[效果·印记] 波普鹿 #20011250 超级电池 stack=1/2/3`）、指挥家 1→2、最好的伙伴 1..5、
///   鼓气 1..8、三鼓作气 1..3、图书守卫者 1。这类特性**不得再做除法**：旧表把
///   蓄电池 3:1 / 超级电池 4:1（误按 +30%/+40% ÷ 10% 推断）会把第 2/3 次入场的
///   超级电池层数压回 1 层（+40% 而不是 +80%/+120%），实机面板/引擎伤害系统性低估
///   波普鹿电弧伤害直至被击杀（2026-12-26 实机反馈）。
///
/// ## 口径
///
/// 表内只列**协议层数 = 10% 单位**（或经语料确认需换算）的特性，`divisor = 协议层数 ÷ 引擎层数`
/// （四舍五入，最小 1）；缺省 1（触发次数族 / 同单位：渗透 5%/层、虫群鼓舞 10%/层等）。
/// 新增特性入表前必须用实机/回放语料的协议 stack 递增序列核对单位，禁止仅按
/// `BONUS_PER_STACK` 反推。
pub const PROTOCOL_TRAIT_STACK_DIVISOR: &[(&str, i32)] = &[
    // 协议 10% 单位（已对拍）：
    ("专注力", 2),     // 协议 10 层/次（+100%）→ 引擎 5 层 ×20%
    ("全神贯注", 2),   // 协议 10 层/次（+100%）→ 引擎 5 层 ×20%
    ("助燃", 2),       // 协议 +2 层/次（+20%）→ 引擎 1 层 ×20%
    ("爆燃", 3),       // 协议 +3 层/次（+30%）→ 引擎 1 层 ×30%
    ("恶魔的晚宴", 5), // 协议 +5 层/次（+50%）→ 引擎 1 层 ×50%
    ("先知", 5),       // 协议 +5 层/次（+50%）→ 引擎 1 层 ×50%（语料未覆盖，保留旧口径）
    ("身经百练", 2),   // 协议 4/6 层 = 2/3 次应对（每层 10%，特性 +20%/次；ADR-561 实证）
    // 以下特性协议层数 = 触发次数，与引擎同单位（缺省 divisor=1，**禁止入表**）：
    // 蓄电池（1/次）、指挥家（1/次）、超级电池（1/次）、最好的伙伴（1/次）、
    // 鼓气（1/次）、三鼓作气（1/次）、图书守卫者（1）、渗透（1 层 = 5%）。
];

/// 查协议层数除数（未知特性/同单位 ⇒ 1）。
pub fn protocol_trait_stack_divisor(name: &str) -> i32 {
    PROTOCOL_TRAIT_STACK_DIVISOR
        .iter()
        .find(|(n, _)| *n == name)
        .map(|(_, d)| *d)
        .unwrap_or(1)
}

/// 把协议 trait buff 层数换算为引擎 `trait_buffs` 单位（见
/// [`PROTOCOL_TRAIT_STACK_DIVISOR`]）：`stacks <= 0` 原样回 0；`divisor > 1` 时
/// 四舍五入并保留至少 1 层（协议给了正值即表示效果生效）。
pub fn protocol_trait_stacks_to_engine(name: &str, protocol_stacks: i32) -> i32 {
    trait_stacks_with_rules(&crate::balance::BattleRules::UPSTREAM, name, protocol_stacks)
}

fn trait_stacks_with_rules(rules: &crate::balance::BattleRules, name: &str, protocol_stacks: i32) -> i32 {
    let slot = match name {
        "专注力" => 928,
        "全神贯注" => 929,
        "助燃" => 930,
        "爆燃" => 931,
        "恶魔的晚宴" => 932,
        "先知" => 933,
        "身经百练" => 934,
        _ => return protocol_stacks,
    };
    let divisor = rules.param_i32(slot, protocol_trait_stack_divisor(name));
    if protocol_stacks <= 0 || divisor <= 1 {
        return protocol_stacks;
    }
    ((protocol_stacks as f64) / (divisor as f64))
        .round()
        .max(1.0) as i32
}

/// 协议效果 id → 引擎特性层数键（缺显示名但语料可定名的特性累积 buff）。
///
/// 单点映射（L1-016）：仅列入「效果 id 专属某已注册特性 + 层数=引擎触发次数」的条目，
/// 其余未知 id 继续走 unmapped 留痕不猜（L1-019）。
pub fn protocol_trait_buff_name(id: u64) -> Option<&'static str> {
    match id {
        2001_0898 => Some("猫精灵的礼物"),
        // 20010059「合拍」（官配 BUFF_CONF desc=物攻和物防永久+10%/层）：
        // 与 HePaiTrait::STAT_BONUS_PER_MATCH 同单位（每层 10%），写 trait_buffs 后
        // 由特性条件通道同时作用于物攻/物防（两侧都生效）。旧实现把它当物防能力
        // 等级且只写我方，既漏攻方 +70% 又把合拍标记 21480010 当 1 层（121456 T7/T36）。
        2001_0059 => Some("合拍"),
        // 20011588「和弦共振」协议层数 = 双方场上不同印记种数（官方 desc=
        // 魔攻+50%/种）；引擎 MarkType 枚举把 20490020/21 同归 Spirit 会少数 1 种
        //（123387 T18-T20 层数 6 vs 动态 5），由协议层数覆盖取 max。
        2001_1588 => Some("和弦共振"),
        // 20340060「冰钻」：协议标记层数 = 敌方携带技能当前总能耗（经能耗减免后的
        // 权威值；363495 T3 从14降到7，对应伤害542 vs 引擎按原始14的767）。
        // 写在敌方宠 trait_buffs，BingZuanTrait 优先读取。
        2034_0060 => Some("冰钻"),
        2023_0790 => Some("拨浪鼓"),
        _ => None,
    }
}

/// 一条协议效果观测（来自 buff 状态账：id + 层数 + 可选名）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProtocolEffect {
    pub id: u64,
    /// 协议层数（buff 账 add_max 口径；允许两位数——CORR-BATTLE-031 实测 19 层为真实协议值，
    /// 双视角语料最大 92 层；应用侧钳 1..=99，不再沿用 wasm 历史 1..=9 截断）。
    pub stacks: i32,
    /// 协议声明的显示名（命中已注册特性 ⇒ 写 trait_buffs）。
    pub name: Option<String>,
}

/// 单宠效果应用回执（逐项计数，禁静默；L1-019）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PetEffectReceipt {
    pub applied: usize,
    pub unmapped: usize,
    /// 未映射明细 `(id, stacks)`（调用方落诊断账）。
    pub unmapped_ids: Vec<(u64, i32)>,
    /// 湿印记层数（侧级聚合后由 [`apply_wet_mark`] 写队伍印记）。
    pub wet_stacks: i32,
    /// 中毒印记层数（`20070011/12` 毒印族；队伍级，侧级聚合后由
    /// [`apply_poison_mark`] 写 `MarkType::Poison`——不再混写为精灵级中毒状态）。
    pub poison_mark_stacks: i32,
    /// 吸血层数（>0 = 已写协议键；调用方据此维护跨帧清旧台账，如 wasm
    /// `protocol_vampirism` 会话表）。帧内重复条目取最大。
    pub lifesteal_layers: i32,
    /// ADR-588：敌方能力等级净层数明细 `(维度, 净层数)`（攻/魔攻/防/魔防/速；净 0 已剔除）。
    ///
    /// **不写引擎**（防双计）：`is_my_side=true` 时恒空；敌方侧由调用方暂存会话账本
    /// [`crate::calibration::EnemyStatStageLedger`]，仅搜索根克隆种子时消费。
    pub enemy_stat_stages: Vec<(BuffType, i32)>,
}

/// ADR-571 D31：协议观测的随机属性增减结果覆盖键前缀。
///
/// 回放驱动器把本回合协议明确记录的随机源结果（暗涌印记 20490390 tick /
/// 叠加态 21460290）按目标簇写成 `{prefix}{attr}`（值 = 带符号层数），随机
/// 消费者优先消费观测值并移除键；缺失才回退引擎伪随机（旧包兼容）。
pub const OBS_RANDOM_STAT_ROLL_PREFIX: &str = "_obs_roll_";

/// 协议效果 id → 引擎能力等级（BuffType ± 层向）。**单点**（自 wasm
/// `battle_session::protocol_stat_stage_buff` 迁入，2001xxxx 族）。
pub fn protocol_stat_stage_buff(id: u64) -> Option<(BuffType, i32)> {
    Some(match id {
        20010010 | 20010013 | 20010017 => (BuffType::Attack, 1),
        20010020 | 20010022 | 20010024 => (BuffType::MagicAttack, 1),
        20010030 | 20010031 | 20010033 | 20010037 => (BuffType::Attack, -1),
        20010040 | 20010041 | 20010042 | 20010043 => (BuffType::MagicAttack, -1),
        // 20010059 已移出能力等级族：官配 BUFF_CONF 名「合拍」、desc 物攻和物防
        // 永久+10%/层（buff_base_ids 2001001/2001005 双攻防百分比），改走 trait_buffs
        // 「合拍」通道（见 protocol_trait_buff_name）。
        20010050 | 20010051 | 20010055 | 20010057 => (BuffType::Defense, 1),
        20010060 | 20010061 | 20010062 => (BuffType::MagicDefense, 1),
        20010070 | 20010071 | 20010072 => (BuffType::Defense, -1),
        20010080 | 20010081 | 20010082 => (BuffType::MagicDefense, -1),
        20010330 => (BuffType::Speed, 1),
        // 速度族（buff_meta `stat=5, percent=false, value=±10`，与引擎 Speed 固定 ±10/层
        // 同单位；名称「速度提升/降低」非注册特性，不走 trait_buffs）。
        20010100 | 20010102 | 20010104 | 20010105 => (BuffType::Speed, 1),
        20010091 | 20010093 => (BuffType::Speed, -1),
        // 固定威力族（2023044x「伤害增加」/20230449「剪影」：外部配置
        // desc=技能威力+10；引擎 Typed Power 每层固定 +10 威力，消费点
        // `buff_power_flat_delta`）。257586 T6 双星/T7 撞鬼 20230449:2 差 +20 威力。
        20230440 | 20230444 | 20230449 => (BuffType::Power, 1),
        20010420 => (BuffType::Attack, 1),
        20010580 => (BuffType::Defense, 1),
        _ => return None,
    })
}

/// 协议效果 id → 全技能「威力百分比」增益（每层百分比，单位 %）。
///
/// 单点口径与 `belief_observation::observed_effect_power_percent` 对齐（避免观测侧/回放侧
/// 两套映射；该函数仍保留给观测候选反解）：
/// - `20231140`「威力提升50%」：每层 +50%（如应对！地刺前施加）；
/// - `21080110..=21080114`（威力+10/+80/+50/+100 族）：每层 +10%（实测 stack=10 → +100%）。
/// 其余 id 不猜，继续走 unmapped 留痕（L1-019）。
pub fn protocol_power_percent_buff(id: u64) -> Option<i32> {
    protocol_power_percent_effect(id).map(|(per_stack, _)| per_stack)
}

/// 协议效果 id → 全技能/限定系别威力百分比增益 `(每层百分比, 限定系别)`。
///
/// 限定系别与引擎 `BuffKey::Positive { PowerUpPercent, element_type }` 同口径；
/// `20230900`（外部配置 desc=光系技能威力永久+10%）→ `("light", 10%)`。
pub fn protocol_power_percent_effect(id: u64) -> Option<(i32, Option<&'static str>)> {
    power_effect_with_rules(&crate::balance::BattleRules::UPSTREAM, id)
}

pub(crate) fn power_effect_with_rules(
    rules: &crate::balance::BattleRules, id: u64,
) -> Option<(i32, Option<&'static str>)> {
    match id {
        20231140 => Some((rules.param_i32(935, 50), None)),
        21080110..=21080114 => Some((rules.param_i32(936, 10), None)),
        20230900 => Some((rules.param_i32(937, 10), Some("light"))),
        _ => None,
    }
}

/// 把一组协议效果应用到单只精灵（**单点**；wasm 历史行为逐句保留）。
///
/// - `is_my_side`：我方才写 Typed 能力等级（敌方由观测通道反解，防双计）；
/// - `on_field`：在场才重建状态层（中毒/灼烧/冻结——离场精灵的快照缺席不代表清除）；
/// - 吸血直接落宠（每层 +10%，消费点 `life_steal_rate`）；湿印记返回给调用方做
///   侧级聚合（一支队伍一个主印记位）。
pub fn apply_effects_to_pet(
    pet: &mut PetBattleState,
    is_my_side: bool,
    on_field: bool,
    effects: &[ProtocolEffect],
) -> PetEffectReceipt {
    let source = pet.parameter_source.clone();
    let rules = source.as_deref().unwrap_or(&crate::balance::BattleRules::UPSTREAM);
    let mut receipt = PetEffectReceipt::default();
    // 快照重建前置清场：我方 Typed 能力等级（影子漂移防残留）+ 已注册特性层
    //（非特性键如「契约的形状-speedFlat」保留）。
    if is_my_side {
        pet.buffs.retain(|k, _| !matches!(k, BuffKey::Typed { .. }));
    }
    // 协议快照重建：清掉上一帧协议写入的威力百分比增益，缺失即清（避免旧增益残留）。
    pet.buffs.retain(|k, _| {
        !matches!(
            k,
            BuffKey::Positive { source: Some(src), .. } if src == "protocol"
        )
    });
    let registry = crate::abilities::trait_registry_singleton();
    // 回合开始特性在 1.9 写入的战术标记（哨兵/预警/先知）不是协议快照特性层：
    // 协议效果注入在其后执行，若按「未下发即清」会把这些刚写入的键清掉，导致
    // 哨兵行动后强制脱离失效（100368 T22 目标错配根因）。其余已注册特性键保持
    // 快照重建（缺席即清）。
    pet.trait_buffs.retain(|k, _| {
        // 哨兵/预警/先知 = 1.9 回合开始写入；噼啪！ = on_switch_in 写入的
        // 「入场后首次行动 +1 次使用」内部标记（协议快照无对应效果名，旧 retain
        // 在下一回合开始把它当已注册特性键清掉 → 离子震荡等首次额外施放丢失）。
        matches!(k.as_str(), "哨兵" | "预警" | "先知" | "噼啪！" | "拨浪鼓")
            || registry.resolve(k).is_none()
    });

    // 状态系（ADR-401 批B-2）：同类型取最大层数，循环后按快照重建。
    let mut status_updates: Vec<(StatusType, i32)> = Vec::new();
    // 吸血层数帧内取最大、循环后单次覆写（对齐 wasm 历史先收后写语义：协议权威，
    // 覆写而非累加——上一帧的额度消失就降，不吃旧值）。
    let mut lifesteal_layers: i32 = 0;
    // 萌化层数（21020040；DBT-ENGINE-054）：帧内取最大，循环后单点同步（见收尾注释）。
    let mut protocol_moe: Option<i32> = None;
    // ADR-588：敌方能力等级净层数（帧内同维累加，净 0 收尾剔除；不写引擎）。
    let mut enemy_stages: Vec<(BuffType, i32)> = Vec::new();
    for eff in effects {
        // 层数上限 99：CORR-BATTLE-031（协议层数可合法两位数，禁宝可梦 ±6/9 先验）+
        // 参照 CORR-BATTLE-087 的 99 层实例（迪莫五形态特性 MAX_STACKS=99）；写入侧
        // 状态系本就 clamp(1, 99)，此处与之下限/上限对齐。双视角语料实测最大 92
        // （20010060 魔防提升）；能力等级实测线性生效（20010010:10 → +100%，:20 → +200%、
        // :25 → +250%），旧 clamp(1, 9) 会把 >9 层截到 9（+90%）造成 effective_stats 偏差。
        let stacks = eff.stacks.clamp(1, 99);
        // 萌化（21020040；DBT-ENGINE-054）：协议层数 = 该精灵当前萌化层数（官方术语表：
        // 退化到上一阶，种族资质相应降低）。循环后统一与引擎 `moe_stacks` 同步：
        // 增 → 沿退化链退化（`apply_devolution_by` 同一逐层口径）；减 / 缺席 → 沿链回升。
        // 不在此处计 applied，由收尾的单点同步统一计数。
        if eff.id == 210_20040 {
            protocol_moe = Some(protocol_moe.map_or(stacks, |v| v.max(stacks)));
            continue;
        }
        // 通用「连击」（20450050）：协议 k 层 = 连击技 +k 段，对应引擎 `hitCount`
        // trait_buff（`derive_hit_count` 同门槛：仅连击技能生效）。协议实证（ADR-434 §5.8）：
        // 施放前持 k 层的 19 次连击技施放全部 = 基础 + k，54 次已知非连击技全部 1 段。
        // 快照权威取 max（与特性层同口径）。同族 20450010 / 20450090 名字也叫「连击」，
        // 但语料没有连击技样本，不映射（留痕不猜）。
        if eff.id == 204_50050 {
            let entry = pet.trait_buffs.entry("hitCount".to_string()).or_insert(0);
            *entry = (*entry).max(stacks);
            receipt.applied += 1;
            continue;
        }
        // 恶魔的晚宴标记（20460040，buff_meta 无属性 delta，add_max=1）不是层数：
        // 实际加成为 20011528（每层双攻+10%，协议 5 层=一次击杀+50%）。旧实现按
        // 同名特性把标记层 1 当 +50% 攻击，导致未击杀时伤害虚高 1.5 倍
        // （374887 T3/T4 下注 633 vs 422 实证）。标记本身跳过，不计层。
        if eff.id == 204_60040 {
            receipt.applied += 1;
            continue;
        }
        // 最好的伙伴激活标记（20350800，与 20010011 同显示名但 groupsigns=[3]）：
        // 不是层数。311152 T4 迪莫仅带 20350800:1 时折射应按无加成 130 结算，
        // 旧实现按同名特性写 +1 层致 157；真实层数由 20010011 承载（T5=1/T6=2）。
        if eff.id == 2035_0800 {
            receipt.applied += 1;
            continue;
        }
        // 合拍激活标记（21480010，buff_base 2148001 引用 20010059、add_max=1）：
        // 也不是层数。121456 T7 仅带标记时引擎按 1 层 +10% 打出 55（观测 50），
        // 真实层数由 20010059 承载（T36=7 → +70%）。
        if eff.id == 21_480_010 {
            receipt.applied += 1;
            continue;
        }
        // 鼓气 / 三鼓作气激活标记（20530080 / 20530090，add_max=1、groupsigns=[3]）：
        // 同样不是层数，真实层数由 20011526 / 20011527（add_max=99）承载。
        // 245468 T3 敌方 401 仅带标记 20530090:1、无 20011527 时，旧实现写
        // trait_buffs["三鼓作气"]=1 → 双防 +20%，友谊满溢 75 vs 观测 91（×1.2）。
        if eff.id == 20_530_080 || eff.id == 20_530_090 {
            receipt.applied += 1;
            continue;
        }
        // 等级提升（23000091，圣龙的心愿等）：协议层数 = 额外等级（每层 +1 级，
        // 如 144236 T24 为梦想兜底 60→80 = stacks 20）。写 level_truth（协议等级真值，
        // 压过 trait 的 level_override 累算——引擎 3 耗计数把有效能耗≠3 的技能也算入，
        // 会得 84 级 → T25 深红龙击 114 vs 观测 110；80 级系数 1.12195→110 精确）。
        if eff.id == 23_000_091 {
            // 基准等级须固定：回放每回合 statsBeforeTurn 会把 spec.level 改成上回合
            // battle_level（已是 base+旧层数），再拿它加 stacks 会逐回合滚成 99。
            let base = *pet
                .trait_buffs
                .entry("_等级提升_base".to_string())
                .or_insert(pet.spec.level.max(1));
            pet.level_truth = Some((base + stacks).clamp(1, 99));
            receipt.applied += 1;
            continue;
        }
        // 搜刮（20011524，`base` 同名效果）：协议层数 = 敌方聚能/换人累计层数，
        // 写入 PetBattleState.sao_gua_stacks（trait 条件魔攻 +20%/层实际读取字段；
        // 旧实现落到同名 trait_buffs 键、trait 不读 ⇒ 协议权威层数没生效）。
        if eff.id == 20_011_524 {
            pet.sao_gua_stacks = pet.sao_gua_stacks.max(stacks);
            receipt.applied += 1;
            continue;
        }
        // 拨浪鼓（20230790）：协议层数是服务端当前累计值（如 270818 T10=6、
        // T14=7、T18=9、T20=9、T26=11）。引擎钩子自行累加会因场下/场上计数
        // 口径偏差（T20 自计 11 vs 协议 9）；快照权威用**覆写**而非 max
        // （270818 T13 需自计+1=7、T20 需协议9回压、T26 协议11恢复）。
        if eff.id == 20_230_790 {
            pet.trait_buffs.insert("拨浪鼓".to_string(), stacks);
            receipt.applied += 1;
            continue;
        }
        // 预警（21300010）协议 buff 只是特性触发标记（buff_base 2130001），
        // **不承载逐回合速度层数**；速度 +50 应由 `YuJingTrait::on_turn_start`
        // 按当回合「敌方技能是否足够击败自己」条件动态挂/清。旧实现把它写成
        // trait_buffs["预警"] 常驻，导致 257586 T11/T12 黑猫速度 170→220 抢手，
        // 蓬绒俯瞰往首 187 反被压后（实际观测 404 连续两回合先手地刺→彗星伤 67）。
        if eff.id == 21_300_010 {
            receipt.applied += 1;
            continue;
        }
        // 有名效果且命中已注册特性 ⇒ trait_buffs 层数（快照权威，max 幂等）。
        // 缺显示名的已知特性累积 buff 先按 id 单点映射。
        let trait_name = protocol_trait_buff_name(eff.id).or(eff.name.as_deref());
        if let Some(nm) = trait_name {
            if registry.resolve(nm).is_some() {
                let engine_stacks = trait_stacks_with_rules(rules, nm, stacks);
                let entry = pet.trait_buffs.entry(nm.to_string()).or_insert(0);
                *entry = (*entry).max(engine_stacks);
                receipt.applied += 1;
                continue;
            }
        }
        // 中毒印记族（20070011/12）：**队伍级**印记，不是精灵级中毒状态（ADR-456 §2.4 /
        // session_replay_driver 同口径）。旧实现落到下方 status_type_of_protocol_buff
        // （id/10=2007001 → Poison）⇒ 印记被写成宠物中毒状态，侧级 `MarkType::Poison`
        // 恒 0 ⇒ 深层侵蚀/扩散侵蚀读印记层数恒 0（毒盾联动在实机引擎里不触发）。
        // 印记本体由调用方侧级聚合后走 [`apply_poison_mark`]。
        if is_poison_mark(eff.id) {
            receipt.poison_mark_stacks = receipt.poison_mark_stacks.max(stacks);
            receipt.applied += 1;
            continue;
        }
        // 威力百分比增益（20231140 / 21080110..14 / 20230900）：协议快照权威覆写
        // （同 key 取最大；注意 source="protocol" 清场会保留 other element keys）。
        if let Some((per_stack, element)) = power_effect_with_rules(rules, eff.id) {
            let key = BuffKey::Positive {
                positive_type: crate::models::buff::PositiveBuffType::PowerUpPercent,
                halved: false,
                per_stack_value: per_stack,
                element_type: element.map(str::to_string),
                only_attack: false,
                source: Some("protocol".to_string()),
                from_trait: false,
            };
            let entry = pet.buffs.entry(key).or_insert_with(|| BuffEntry::positive(0));
            entry.stacks = entry.stacks.max(stacks);
            receipt.applied += 1;
            continue;
        }
        // 状态系三族（中毒/灼烧/冻结）：协议 id → 引擎状态，一跳。
        if let Some(st) = status_type_of_protocol_buff(eff.id) {
            match status_updates.iter_mut().find(|(t, _)| *t == st) {
                Some(e) => e.1 = e.1.max(stacks),
                None => status_updates.push((st, stacks)),
            }
            receipt.applied += 1;
            continue;
        }
        // 23033120「换牙」：官配 BUFF_CONF desc=物攻+50%（base 2001025 参数
        // [29],[0],[5000]），写 Typed Attack +5 层/协议层（引擎 1 层=10%）。
        // 177048 T4/T5 离岸流 58/86 → 观测 87/129 精确 ×1.5。
        if eff.id == 23_033_120 {
            if is_my_side {
                let key = BuffKey::Typed {
                    buff_type: BuffType::Attack,
                    halved: false,
                    source: Some("protocol".to_string()),
                    from_trait: false,
                };
                let entry = pet.buffs.entry(key).or_insert_with(|| BuffEntry {
                    stacks: 0,
                    polarity: BuffPolarity::Positive,
                    parasite_source: None,
                    duration: None,
                });
                entry.stacks = entry.stacks.saturating_add(stacks.saturating_mul(rules.param_i32(938, 5)));
                receipt.applied += 1;
            } else {
                // ADR-588：敌方不写引擎，净层数旁路暂存（搜索根克隆种子）。
                stage_enemy_stat(&mut enemy_stages, BuffType::Attack, 5 * stacks);
            }
            continue;
        }
        // 20011589「草木苏醒时」：官配 BUFF_CONF desc=物攻和魔攻+20%/层
        //（buff_base_ids 2001001×2 + 2001002×2，每项 value=1000 即 10%）。
        // 持有者特性名可能是氧循环/深层氧循环等，不能依赖 trait 条件通道；写双攻
        // Typed 能力等级 2 层/协议层（引擎 1 层=10%），走既有快照清场与属性合并。
        if eff.id == 20_011_589 {
            if is_my_side {
                for buff_type in [BuffType::Attack, BuffType::MagicAttack] {
                    let key = BuffKey::Typed {
                        buff_type,
                        halved: false,
                        source: Some("protocol".to_string()),
                        from_trait: false,
                    };
                    let entry = pet.buffs.entry(key).or_insert_with(|| BuffEntry {
                        stacks: 0,
                        polarity: BuffPolarity::Positive,
                        parasite_source: None,
                        duration: None,
                    });
                    entry.stacks = entry.stacks.saturating_add(stacks.saturating_mul(rules.param_i32(939, 2)));
                }
                receipt.applied += 1;
            } else {
                // ADR-588：敌方不写引擎，双攻净层数旁路暂存。
                for buff_type in [BuffType::Attack, BuffType::MagicAttack] {
                    stage_enemy_stat(&mut enemy_stages, buff_type, 2 * stacks);
                }
            }
            continue;
        }
        // 能力等级族：我方写引擎，敌方绝不写引擎（防双计，ADR-170 P1）——
        // ADR-588：敌方净层数旁路进回执（只收五维能力等级；Power 固定威力不属能力等级）。
        if let Some((buff_type, dir)) = protocol_stat_stage_buff(eff.id) {
            if is_my_side {
                let key = BuffKey::Typed {
                    buff_type,
                    halved: false,
                    source: Some("protocol".to_string()),
                    from_trait: false,
                };
                let entry = pet.buffs.entry(key).or_insert_with(|| BuffEntry {
                    stacks: 0,
                    polarity: BuffPolarity::Positive,
                    parasite_source: None,
                    duration: None,
                });
                entry.stacks += dir * stacks;
                receipt.applied += 1;
            } else if matches!(
                buff_type,
                BuffType::Attack
                    | BuffType::MagicAttack
                    | BuffType::Defense
                    | BuffType::MagicDefense
                    | BuffType::Speed
            ) {
                stage_enemy_stat(&mut enemy_stages, buff_type, dir * stacks);
            }
            continue;
        }
        let base = eff.id / 10;
        match base {
            // 折射授予/伊雷龙/洄游/水翼等「能耗减少」族（CORR-BATTLE-046②）：
            // 全技能 cost_delta = -层数；不记湿印记（该族实机语义是能耗降低）。
            203_2022 => {
                apply_cost_delta_all_skills(pet, -stacks);
                receipt.applied += 1;
            }
            // 能耗增加族（2032024x「能耗增加」，buff_meta add_des=能耗增加）：全技能
            // cost_delta = +层数（与减少族同覆写口径，协议快照权威）。
            203_2024 => {
                apply_cost_delta_all_skills(pet, stacks);
                receipt.applied += 1;
            }
            // 湿润印记族：能耗 -层数 **且** 记真实队伍印记（偷取类特性需要，
            // wasm 2026-10-18 口径）；印记本体由调用方侧级聚合写（一支一主位）。
            203_2007 => {
                apply_cost_delta_all_skills(pet, -stacks);
                receipt.wet_stacks = receipt.wet_stacks.max(stacks);
                receipt.applied += 1;
            }
            // 吸血族（2054001x，id%10==0 才是吸血；嫁祸 20540011 同 base 不入）：
            // 层数 = 10% 倍数（协议 stacks 即额度，禁写死——2026-10-31 修正口径）。
            // 帧内取最大、循环后单次覆写。
            2_054_001 if eff.id % 10 == 0 => {
                lifesteal_layers = lifesteal_layers.max(stacks);
                receipt.applied += 1;
            }
            // 盛宴 20540012（配置 desc=造成伤害的100%转化为生命；buff_base_ids = 10×
            // 2054001 [1000]，add_max=1）→ 10 个 10% 层 = 100%，与引擎
            // life_steal_rate 的层数×10% 同口径（引擎 ShengYanTrait 吸血 TODO 由协议补齐）。
            2_054_001 if eff.id == 20540012 => {
                lifesteal_layers = lifesteal_layers.max(stacks.saturating_mul(rules.param_i32(940, 10)));
                receipt.applied += 1;
            }
            _ => {
                receipt.unmapped += 1;
                receipt.unmapped_ids.push((eff.id, eff.stacks));
            }
        }
    }

    // 状态层按协议快照重建（仅在场：覆盖洗礼类驱散；离场精灵不清）。
    if on_field {
        for st in [StatusType::Poison, StatusType::Burn, StatusType::Freeze] {
            pet.status_effects.retain(|s| s.r#type != st);
        }
        for (st, stacks) in status_updates {
            pet.status_effects.push(StatusEffect {
                r#type: st,
                stacks: stacks.clamp(1, 99),
                parasited_by: None,
            });
        }
    }
    // 吸血：循环后单次覆写（先清后建的帧语义由调用方预清承担——wasm kept_vamp /
    // Android 每帧行级重建；此处覆写保证协议权威降额不吃旧值）。
    if lifesteal_layers > 0 {
        pet.buffs.insert(
            BuffKey::Typed {
                buff_type: BuffType::Vampirism,
                halved: false,
                source: Some("protocol".to_string()),
                from_trait: false,
            },
            BuffEntry::positive(lifesteal_layers),
        );
        receipt.lifesteal_layers = lifesteal_layers;
    }
    // 萌化层数快照重建（21020040；DBT-ENGINE-054）：协议效果账按口径为「当前生效效果全量」——
    // 本帧无 21020040 ⇒ 目标 0（解除萌化 / 效果消失时沿链回升）。**下场不会消失**（官方术语表 /
    // CORR-BATTLE-020）——换下保留依赖协议帧仍把 21020040 留在该宠效果账（前端 clearEffectsOnSwitch
    // 只移印记），本函数不另做换人特判。与引擎 `moe_stacks` 差量同步（`sync_moe_stacks_from_protocol`：
    // 增 → 沿退化链、减 → 沿链回升；不重算 maxHp）。
    if protocol_moe.is_some() {
        receipt.applied += 1;
    }
    pet.sync_moe_stacks_from_protocol(protocol_moe.unwrap_or(0));
    // ADR-588：敌方能力等级净层数（帧内同维累加后净 0 剔除）随回执交调用方暂存。
    enemy_stages.retain(|(_, delta)| *delta != 0);
    receipt.enemy_stat_stages = enemy_stages;
    receipt
}

/// ADR-588：把一条敌方能力等级增量计入帧内净层数（同维累加，不写引擎）。
fn stage_enemy_stat(stages: &mut Vec<(BuffType, i32)>, buff_type: BuffType, delta: i32) {
    if delta == 0 {
        return;
    }
    if let Some((_, current)) = stages.iter_mut().find(|(t, _)| *t == buff_type) {
        *current += delta;
    } else {
        stages.push((buff_type, delta));
    }
}

/// ADR-588（军师敌方能力等级增益注入）：把暂存账本的敌方净层数种子进搜索用 state 克隆。
///
/// 与 [`apply_effects_to_pet`] 并列的 battle-core 单点：同一 `BuffKey::Typed` /
/// `source="protocol"` 键空间（攻/防每层 ±10%，速度固定 ±10/层走
/// `speed_stage_flat`）。
///
/// - **只改传入的克隆**：会话态 `sess.state` 敌方 buffs 必须保持恒空（防双计红线：
///   `observe_enemy_event` / belief 反解链路与 `enemy_stages` 再乘）；
/// - **幂等**：先清该宠 `source="protocol"` 的五维能力等级 Typed 键再写净层数，重复种子
///   不叠加（不清同源的其他 Typed，如敌方已直接入引擎的吸血 `Vampirism` 键）；
/// - **只种有效敌方宠**：按 `PetBattleState::is_active_combatant()` 语义过滤
///   （存活且非未确定占位槽）；阵亡 / 占位槽不种（它们不会行动也不作伤害目标）。
///   在场与存活后备敌宠都会种——后备可被换上场参战，其协议档位应随之一并进入搜索。
pub fn seed_enemy_stat_stages(
    state: &mut crate::models::battle_state::BattleState,
    ledger: &crate::calibration::EnemyStatStageLedger,
) {
    for side_idx in 0..2 {
        let Some(cells) = ledger.sides.get(side_idx) else {
            continue;
        };
        for (slot, stash) in cells.iter().enumerate() {
            let Some(stages) = stash else {
                continue;
            };
            let Some(pet) = state
                .sides
                .get_mut(side_idx)
                .and_then(|side| side.pets.get_mut(slot))
            else {
                continue;
            };
            if !pet.is_active_combatant() {
                continue;
            }
            // 幂等前置清场：只清本账本管理的五维能力等级（防重复种子叠加 / 残留），
            // 保留同源其他 Typed（如敌方直接写入引擎的吸血 Vampirism，避免种子误删）。
            pet.buffs.retain(|k, _| {
                !matches!(
                    k,
                    BuffKey::Typed { buff_type, source: Some(src), .. }
                        if src == "protocol"
                            && matches!(
                                buff_type,
                                BuffType::Attack
                                    | BuffType::MagicAttack
                                    | BuffType::Defense
                                    | BuffType::MagicDefense
                                    | BuffType::Speed
                            )
                )
            });
            for (buff_type, stacks) in stages.entries() {
                if stacks == 0 {
                    continue;
                }
                pet.buffs.insert(
                    BuffKey::Typed {
                        buff_type,
                        halved: false,
                        source: Some("protocol".to_string()),
                        from_trait: false,
                    },
                    BuffEntry::positive(stacks),
                );
            }
        }
    }
}

/// 全技能能耗修正（能耗族共用；覆写为协议权威、幂等）。
fn apply_cost_delta_all_skills(pet: &mut PetBattleState, delta: i32) {
    let names: Vec<String> = pet.spec.skills.iter().map(|s| s.name.clone()).collect();
    for name in names {
        let entry = pet.skill_overrides.entry(name).or_default();
        entry.cost_delta = delta;
    }
}

/// 湿印记 → 队伍主印记位（侧级；一支一主位）。返回是否有变更（计数用）。
///
/// 协议观测 > 0 ⇒ 写/更新真实印记（偷取类特性需要真实印记才能仿真「被偷」）；
/// = 0 且当前是湿印记 ⇒ 清（被偷/消耗）；其他类型印记不覆盖（未映射族不猜）。
pub fn apply_wet_mark(side: &mut crate::models::battle_state::BattleSide, wet_stacks: i32) -> bool {
    let wet_is_current = side
        .pos_mark
        .as_ref()
        .map(|m| m.r#type == MarkType::Wet)
        .unwrap_or(false);
    if wet_stacks > 0 {
        let cur = side
            .pos_mark
            .as_ref()
            .filter(|m| m.r#type == MarkType::Wet)
            .map(|m| m.stacks);
        if cur != Some(wet_stacks) {
            side.pos_mark = Some(TeamMark {
                r#type: MarkType::Wet,
                stacks: wet_stacks,
            });
            return true;
        }
    } else if wet_is_current {
        side.pos_mark = None;
        return true;
    }
    false
}

/// 中毒印记 → 侧级负印记位（队伍级；与精灵级 `StatusType::Poison` 分离）。
///
/// 返回是否有变更（计数用）。`stacks <= 0` 且当前是毒印 ⇒ 清；其他负印记不覆盖
///（毒印落到 `extra_neg_marks` 共存，不顶掉主负印记）。与回放驱动器
/// `session_replay_driver::inject_effects` 的覆盖口径一致（协议快照权威）。
pub fn apply_poison_mark(side: &mut crate::models::battle_state::BattleSide, stacks: i32) -> bool {
    let target = stacks.clamp(0, 99);
    if side.stacks_of(MarkType::Poison) == target {
        return false;
    }
    let primary_is_other_neg = side
        .neg_mark
        .as_ref()
        .is_some_and(|m| m.r#type != MarkType::Poison);
    side.clear_mark(MarkType::Poison);
    if target > 0 {
        if primary_is_other_neg {
            side.extra_neg_marks.push(TeamMark {
                r#type: MarkType::Poison,
                stacks: target,
            });
        } else {
            side.add_mark(MarkType::Poison, target);
        }
    }
    true
}

/// 协议天气真值 → 引擎（ADR-429 批 2；两端此前只有人工校准通道）。
///
/// `key` = `protocol_wire::buff_state::weather_key` 的产物（`none|rain|snow|sandstorm|
/// thunder`）；未建模键（None / dreamland 等）返回 false 不写（不猜，L1-019）。
/// `expire_round` 缺省时回合数写 0（回合衰减由引擎结算推进，真值只定当前态）。
pub fn apply_weather_truth(
    state: &mut crate::models::battle_state::BattleState,
    key: &str,
    expire_round: Option<i64>,
) -> bool {
    use crate::models::battle_state::Weather;
    let weather = match key {
        "none" => Weather::None,
        "rain" => Weather::Rain,
        "snow" => Weather::Snow,
        "sandstorm" => Weather::Sandstorm,
        "thunder" => Weather::Thunder,
        _ => return false,
    };
    state.weather = weather;
    state.weather_turns = expire_round.unwrap_or(0).max(0) as i32;
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_skill_spec::BattleSkillSpec;

    fn pet_with_skills(names: &[&str]) -> PetBattleState {
        let mut p = PetBattleState::default();
        p.spec.skills = names
            .iter()
            .map(|n| BattleSkillSpec {
                name: n.to_string(),
                ..Default::default()
            })
            .collect();
        p
    }

    fn eff(id: u64, stacks: i32) -> ProtocolEffect {
        ProtocolEffect {
            id,
            stacks,
            name: None,
        }
    }

    /// 通用「连击」20450050 → hitCount（协议 k 层 = 连击技 +k 段）；快照权威取 max。
    /// 同族 20450090 无实证不映射（留痕）；有名且命中已注册特性的效果（如 咔咔冲刺）
    /// 走 trait_buffs[特性名] 既有路径——回放驱动器此前恒传无名，这条路径从未生效。
    #[test]
    fn generic_combo_buff_maps_to_hit_count() {
        let mut p = pet_with_skills(&["撞击"]);
        let r = apply_effects_to_pet(&mut p, true, true, &[eff(20450050, 3)]);
        assert_eq!(r.applied, 1);
        assert_eq!(p.trait_buffs.get("hitCount"), Some(&3));
        // 引擎自建值更高时不降（max 幂等，与特性层同口径）
        apply_effects_to_pet(&mut p, true, true, &[eff(20450050, 2)]);
        assert_eq!(p.trait_buffs.get("hitCount"), Some(&3));
        // 20450090：未映射留痕
        let r = apply_effects_to_pet(&mut p, true, true, &[eff(20450090, 2)]);
        assert_eq!(r.unmapped, 1);
        assert_eq!(r.unmapped_ids, vec![(20450090, 2)]);
        // 有名效果命中已注册特性 ⇒ trait_buffs[特性名]
        let named = ProtocolEffect {
            id: 20450052,
            stacks: 1,
            name: Some("咔咔冲刺".to_string()),
        };
        let r = apply_effects_to_pet(&mut p, true, true, &[named]);
        assert_eq!(r.applied, 1);
        assert_eq!(p.trait_buffs.get("咔咔冲刺"), Some(&1));
    }

    /// 状态系三族：在场重建、同类型取最大层、快照缺席即清除。
    #[test]
    fn status_families_rebuild_on_field() {
        let mut p = pet_with_skills(&["撞击"]);
        let r1 = apply_effects_to_pet(&mut p, true, true, &[eff(20070010, 3), eff(20070020, 1)]);
        assert_eq!(r1.applied, 2);
        assert_eq!(
            p.status_effects
                .iter()
                .find(|s| s.r#type == StatusType::Poison)
                .map(|s| s.stacks),
            Some(3)
        );
        assert_eq!(
            p.status_effects
                .iter()
                .find(|s| s.r#type == StatusType::Burn)
                .map(|s| s.stacks),
            Some(1)
        );
        // 同帧重复条目取最大层；且本帧快照不带灼烧 ⇒ 灼烧被清除（在场快照重建语义）。
        let r2 = apply_effects_to_pet(&mut p, true, true, &[eff(20070010, 5), eff(20070010, 2)]);
        assert_eq!(r2.applied, 2);
        assert_eq!(
            p.status_effects
                .iter()
                .find(|s| s.r#type == StatusType::Poison)
                .map(|s| s.stacks),
            Some(5),
            "同帧同类取最大"
        );
        assert!(
            !p.status_effects.iter().any(|s| s.r#type == StatusType::Burn),
            "快照缺席 = 清除（在场）"
        );
    }

    /// 2026-12-25：协议中毒印记（`20070011/12`）与精灵级中毒状态分离——
    /// 单点只回 receipt.poison_mark_stacks（侧级聚合写 `MarkType::Poison`），
    /// 不再伪装成宠物 `StatusType::Poison`（否则深层侵蚀/扩散侵蚀读印记恒 0）。
    #[test]
    fn poison_mark_family_routes_to_side_mark_not_pet_status() {
        let mut p = pet_with_skills(&["撞击"]);
        let r = apply_effects_to_pet(&mut p, false, true, &[eff(20070011, 5), eff(20070012, 2)]);
        assert_eq!(r.poison_mark_stacks, 5, "毒印族帧内取最大");
        assert_eq!(r.applied, 2);
        assert_eq!(r.unmapped, 0);
        assert!(
            !p.status_effects.iter().any(|s| s.r#type == StatusType::Poison),
            "毒印不得写成精灵级中毒状态"
        );

        let mut side = crate::models::battle_state::BattleSide::default();
        assert!(apply_poison_mark(&mut side, 5));
        assert_eq!(side.stacks_of(MarkType::Poison), 5);
        assert!(!apply_poison_mark(&mut side, 5), "同值幂等");
        assert!(apply_poison_mark(&mut side, 0), "归零清印记");
        assert_eq!(side.stacks_of(MarkType::Poison), 0);

        // 其他负印记不被覆盖（共存到 extra_neg_marks）。
        side.neg_mark = Some(TeamMark {
            r#type: MarkType::Slow,
            stacks: 2,
        });
        assert!(apply_poison_mark(&mut side, 3));
        assert_eq!(side.neg_mark.as_ref().map(|m| (m.r#type, m.stacks)), Some((MarkType::Slow, 2)));
        assert_eq!(side.stacks_of(MarkType::Poison), 3);
    }

    /// 离场精灵不重建状态层（快照缺席 ≠ 清除）。
    #[test]
    fn off_field_status_layer_untouched() {
        let mut p = pet_with_skills(&["撞击"]);
        let _ = apply_effects_to_pet(&mut p, true, true, &[eff(20070010, 2)]);
        assert_eq!(p.status_effects.len(), 1);
        let _ = apply_effects_to_pet(&mut p, true, false, &[]);
        assert_eq!(
            p.status_effects.len(),
            1,
            "离场：空快照不清状态（换人保留层数）"
        );
    }

    /// 两位数层数不再被截到 9：能力等级 10 层 = +100%（effective_stats 同步生效），
    /// 状态/连击层数保留协议原值；上限 99（>99 截 99）。
    #[test]
    fn protocol_stacks_above_nine_are_preserved() {
        let mut p = pet_with_skills(&["撞击"]);
        p.spec.stats.hp = 400;
        p.spec.stats.attack = 200;
        p.max_hp = 400;
        let r = apply_effects_to_pet(&mut p, true, true, &[eff(20010010, 10)]);
        assert_eq!(r.applied, 1);
        assert_eq!(
            p.effective_stats(&|_| 0.0).attack,
            400,
            "物攻 +10 层 = +100%（旧 clamp(1,9) 只到 +90%）"
        );
        // 上限 99：150 层截 99（effective_stats 线性 +990%）。
        let _ = apply_effects_to_pet(&mut p, true, true, &[eff(20010010, 150)]);
        assert_eq!(p.effective_stats(&|_| 0.0).attack, 2180, "150 层截 99 层（200×10.9）");

        // 状态层数保留两位数（旧 clamp 9 会把 40 层中毒截成 9 层）。
        let mut q = pet_with_skills(&["撞击"]);
        let r = apply_effects_to_pet(&mut q, true, true, &[eff(20070010, 40)]);
        assert_eq!(r.applied, 1);
        assert_eq!(
            q.status_effects
                .iter()
                .find(|s| s.r#type == StatusType::Poison)
                .map(|s| s.stacks),
            Some(40)
        );

        // 连击 hitCount 同样保留 12 层（不再截 9）。
        let mut c = pet_with_skills(&["撞击"]);
        let r = apply_effects_to_pet(&mut c, true, true, &[eff(20450050, 12)]);
        assert_eq!(r.applied, 1);
        assert_eq!(c.trait_buffs.get("hitCount"), Some(&12));

        // 湿地/能耗减少族 + 吸血族同样保留 >9 层（消费点已核查：能耗非负钳低、吸血经
        // heal 漏斗）；只截 9 会让回放能耗/吸血与协议不符。
        let mut e = pet_with_skills(&["水柱"]);
        let r = apply_effects_to_pet(&mut e, true, true, &[eff(20320070, 12), eff(20540010, 12)]);
        assert_eq!(r.applied, 2);
        assert_eq!(r.wet_stacks, 12);
        assert_eq!(e.skill_overrides.get("水柱").map(|o| o.cost_delta), Some(-12));
        let vamp = e.buffs.get(&BuffKey::Typed {
            buff_type: BuffType::Vampirism,
            halved: false,
            source: Some("protocol".to_string()),
            from_trait: false,
        });
        assert_eq!(vamp.map(|e| e.stacks), Some(12), "吸血 12 层 = 120%（不再截 9）");
    }

    /// 能力等级：我方写入、敌方跳过（防双计）、方向与层数正确、快照重建幂等。
    #[test]
    fn stat_stages_my_side_only() {
        let mut mine = pet_with_skills(&["撞击"]);
        let r = apply_effects_to_pet(&mut mine, true, true, &[eff(20010010, 2), eff(20010030, 1)]);
        assert_eq!(r.applied, 2);
        let atk = mine.buffs.get(&BuffKey::Typed {
            buff_type: BuffType::Attack,
            halved: false,
            source: Some("protocol".to_string()),
            from_trait: false,
        });
        assert_eq!(atk.map(|e| e.stacks), Some(1), "+2 −1 = +1（同键累加）");

        let mut foe = pet_with_skills(&["撞击"]);
        let r2 = apply_effects_to_pet(&mut foe, false, true, &[eff(20010010, 2)]);
        assert_eq!(r2.applied, 0, "敌方能力等级不经真值注入（观测反解通道）");
        assert!(foe.buffs.is_empty());
        // 重复应用不叠层（我方 Typed 先清后写）。
        let _ = apply_effects_to_pet(&mut mine, true, true, &[eff(20010010, 2)]);
        assert_eq!(
            mine
                .buffs
                .get(&BuffKey::Typed {
                    buff_type: BuffType::Attack,
                    halved: false,
                    source: Some("protocol".to_string()),
                    from_trait: false,
                })
                .map(|e| e.stacks),
            Some(2),
            "快照重建：先清后写，不残留不叠层"
        );
    }

    fn typed_protocol_key(buff_type: BuffType) -> BuffKey {
        BuffKey::Typed {
            buff_type,
            halved: false,
            source: Some("protocol".to_string()),
            from_trait: false,
        }
    }

    /// ADR-588：双侧 effects——我方照旧入引擎 Typed，敌方不写引擎只进回执暂存；
    /// 净层数按同维累加、净 0 剔除，双攻扩展族（换牙/草木苏醒时）同口径暂存。
    #[test]
    fn enemy_stat_stages_stage_into_ledger_not_engine() {
        use crate::calibration::{EnemyStatStageLedger, StatStageStash};
        use crate::test_helpers::test_helpers::create_test_battle_state;

        let mut state = create_test_battle_state();
        // 我方：物攻 +2、物攻 -1 = 净 +1（照旧写引擎，不产出敌方暂存）
        let mine = &mut state.sides[0].pets[0];
        let r_my = apply_effects_to_pet(mine, true, true, &[eff(20010010, 2), eff(20010030, 1)]);
        assert_eq!(r_my.applied, 2);
        assert!(r_my.enemy_stat_stages.is_empty(), "我方侧不产出敌方暂存");
        assert_eq!(
            mine.buffs.get(&typed_protocol_key(BuffType::Attack)).map(|e| e.stacks),
            Some(1)
        );

        // 敌方：物防 -2、速度 +3 -1 = +2（不写引擎 buffs，进回执暂存）
        let foe = &mut state.sides[1].pets[0];
        let r_foe = apply_effects_to_pet(
            foe,
            false,
            true,
            &[eff(20010070, 2), eff(20010100, 3), eff(20010091, 1)],
        );
        assert_eq!(r_foe.applied, 0, "敌方能力等级不写引擎、不计 applied");
        assert_eq!(r_foe.unmapped, 0, "已映射能力等级不落 unmapped");
        assert!(foe.buffs.is_empty(), "敌方引擎态 buffs 恒空");
        assert_eq!(
            r_foe.enemy_stat_stages,
            vec![(BuffType::Defense, -2), (BuffType::Speed, 2)]
        );

        // 会话账本落账（快照清写）：同 (side, slot) 覆盖而非叠加
        let mut ledger = EnemyStatStageLedger::default();
        ledger.record_pet(1, 0, StatStageStash::from_entries(&r_foe.enemy_stat_stages));
        let stash = ledger.get(1, 0).expect("敌方账本已落账");
        assert_eq!((stash.defense, stash.speed), (-2, 2));
        assert_eq!(stash.attack, 0);
        assert!(ledger.get(0, 0).is_none(), "我方不落敌账");

        // 下一帧同宠净 0（+2 −2）⇒ 净层数剔除、账本清旧
        let r_zero = apply_effects_to_pet(foe, false, true, &[eff(20010010, 2), eff(20010030, 2)]);
        assert!(r_zero.enemy_stat_stages.is_empty(), "净 0 剔除");
        ledger.record_pet(1, 0, StatStageStash::from_entries(&r_zero.enemy_stat_stages));
        assert!(ledger.get(1, 0).is_none(), "净 0 快照清旧");

        // 双攻扩展族（换牙 23033120 Attack +5/层；草木苏醒时 20011589 双攻 +2/层）敌方同样暂存
        let r_ext = apply_effects_to_pet(foe, false, true, &[eff(23033120, 1), eff(20011589, 1)]);
        assert_eq!(
            r_ext.enemy_stat_stages,
            vec![(BuffType::Attack, 7), (BuffType::MagicAttack, 2)]
        );
        assert!(foe.buffs.is_empty(), "扩展族敌方也不写引擎");
        // Power 固定威力不属五维能力等级，敌方不暂存
        let r_power = apply_effects_to_pet(foe, false, true, &[eff(20230440, 2)]);
        assert!(r_power.enemy_stat_stages.is_empty());
    }

    /// ADR-588：种子函数幂等（先清 source="protocol" Typed 再写）、速度阶走固定值通道
    /// （±10/层）、只种有效敌方宠（阵亡/占位不种）、只改传入克隆。
    #[test]
    fn seed_enemy_stat_stages_is_idempotent_with_fixed_speed_stage() {
        use crate::calibration::{EnemyStatStageLedger, StatStageStash};
        use crate::test_helpers::test_helpers::create_test_battle_state;

        let mut state = create_test_battle_state();
        state.sides[1].pets[0].spec.stats.speed = 100;
        // 追加阵亡敌宠 + 占位敌宠，验证 is_active_combatant 过滤
        let mut dead = state.sides[1].pets[0].clone();
        dead.fainted = true;
        dead.current_hp = 0;
        state.sides[1].pets.push(dead);
        let mut placeholder = state.sides[1].pets[0].clone();
        placeholder.is_placeholder = true;
        state.sides[1].pets.push(placeholder);
        let base_speed = state.sides[1].pets[0].effective_stats(&|_| 0.0).speed;
        assert_eq!(base_speed, 100);

        let mut ledger = EnemyStatStageLedger::default();
        ledger.record_pet(
            1,
            0,
            StatStageStash {
                attack: 2,
                magic_attack: -1,
                defense: 3,
                magic_defense: -2,
                speed: 2,
            },
        );
        ledger.record_pet(1, 1, StatStageStash { attack: 4, ..Default::default() });
        ledger.record_pet(1, 2, StatStageStash { attack: 9, ..Default::default() });

        // 预置残留 source="protocol" Typed（模拟旧种子），验证先清后写；
        // 同源吸血 Typed（敌方直接入引擎）不得被能力等级种子清掉。
        state.sides[1].pets[0]
            .buffs
            .insert(typed_protocol_key(BuffType::Attack), BuffEntry::positive(99));
        state.sides[1].pets[0]
            .buffs
            .insert(typed_protocol_key(BuffType::Vampirism), BuffEntry::positive(4));
        seed_enemy_stat_stages(&mut state, &ledger);
        let foe = &state.sides[1].pets[0];
        assert_eq!(
            foe.buffs.get(&typed_protocol_key(BuffType::Attack)).map(|e| e.stacks),
            Some(2),
            "先清 99 层残留再写净层"
        );
        assert_eq!(
            foe.buffs.get(&typed_protocol_key(BuffType::MagicAttack)).map(|e| e.stacks),
            Some(-1)
        );
        assert_eq!(
            foe.buffs.get(&typed_protocol_key(BuffType::Defense)).map(|e| e.stacks),
            Some(3)
        );
        assert_eq!(
            foe.buffs.get(&typed_protocol_key(BuffType::MagicDefense)).map(|e| e.stacks),
            Some(-2)
        );
        assert_eq!(
            foe.buffs.get(&typed_protocol_key(BuffType::Speed)).map(|e| e.stacks),
            Some(2)
        );
        assert_eq!(
            foe.effective_stats(&|_| 0.0).speed,
            base_speed + 20,
            "速度 2 层 = 固定 +20（±10/层，非百分比）"
        );
        assert_eq!(
            foe.buffs.get(&typed_protocol_key(BuffType::Vampirism)).map(|e| e.stacks),
            Some(4),
            "同源吸血 Typed 不被五维能力等级清场误删"
        );
        assert!(state.sides[1].pets[1].buffs.is_empty(), "阵亡敌宠不种子");
        assert!(state.sides[1].pets[2].buffs.is_empty(), "占位敌宠不种子");
        assert!(state.sides[0].pets[0].buffs.is_empty(), "我方宠不种子");

        // 幂等：重复种子不叠加（五维键唯一，速度仍为 +20）
        seed_enemy_stat_stages(&mut state, &ledger);
        let again = &state.sides[1].pets[0];
        let capability_typed_count = again
            .buffs
            .keys()
            .filter(|k| {
                matches!(
                    k,
                    BuffKey::Typed { buff_type, source: Some(s), .. }
                        if s == "protocol"
                            && matches!(
                                buff_type,
                                BuffType::Attack
                                    | BuffType::MagicAttack
                                    | BuffType::Defense
                                    | BuffType::MagicDefense
                                    | BuffType::Speed
                            )
                )
            })
            .count();
        assert_eq!(capability_typed_count, 5, "五维键唯一，不叠层");
        assert_eq!(
            again.buffs.get(&typed_protocol_key(BuffType::Attack)).map(|e| e.stacks),
            Some(2)
        );
        assert_eq!(
            again.effective_stats(&|_| 0.0).speed,
            base_speed + 20
        );
    }

    /// 能耗族两 base + 湿印记侧级聚合 + 吸血层数=额度。
    #[test]
    fn cost_wet_and_lifesteal_families() {
        let mut p = pet_with_skills(&["水柱", "冰锥"]);
        let r = apply_effects_to_pet(&mut p, true, true, &[eff(20320070, 2), eff(20540010, 3)]);
        assert_eq!(r.applied, 2);
        assert_eq!(r.wet_stacks, 2);
        for name in ["水柱", "冰锥"] {
            assert_eq!(
                p.skill_overrides.get(name).map(|o| o.cost_delta),
                Some(-2),
                "{name} 能耗 −2"
            );
        }
        let vamp = p.buffs.get(&BuffKey::Typed {
            buff_type: BuffType::Vampirism,
            halved: false,
            source: Some("protocol".to_string()),
            from_trait: false,
        });
        assert_eq!(vamp.map(|e| e.stacks), Some(3), "吸血 3 层 = 30%（层数即额度）");

        // 嫁祸 20540011 同 base 但 id%10!=0 ⇒ 未映射留痕。
        let mut q = pet_with_skills(&["撞击"]);
        let r2 = apply_effects_to_pet(&mut q, true, true, &[eff(20540011, 1)]);
        assert_eq!(r2.unmapped, 1);
        assert_eq!(r2.unmapped_ids, vec![(20540011, 1)]);
    }

    /// 盛宴 20540012：配置 10×10% = 100% 吸血（层数 1 → 引擎 10 层），不再 unmapped。
    #[test]
    fn feast_lifesteal_maps_to_ten_layers() {
        let mut p = pet_with_skills(&["撞击"]);
        let r = apply_effects_to_pet(&mut p, true, true, &[eff(20540012, 1)]);
        assert_eq!(r.unmapped, 0);
        assert_eq!(r.lifesteal_layers, 10);
        assert!((p.life_steal_rate() - 1.0).abs() < 1e-9, "盛宴 = 100% 吸血");
    }

    /// 湿印记侧级写/清；非湿印记不覆盖。
    #[test]
    fn wet_mark_side_level() {
        let mut side = crate::models::battle_state::BattleSide::default();
        assert!(apply_wet_mark(&mut side, 2));
        assert_eq!(
            side.pos_mark.as_ref().map(|m| (m.r#type, m.stacks)),
            Some((MarkType::Wet, 2))
        );
        assert!(!apply_wet_mark(&mut side, 2), "同值幂等");
        assert!(apply_wet_mark(&mut side, 0), "归零清印记");
        assert!(side.pos_mark.is_none());
        // 非湿印记不被覆盖。
        side.pos_mark = Some(TeamMark {
            r#type: MarkType::Dragon,
            stacks: 1,
        });
        assert!(!apply_wet_mark(&mut side, 0), "其他印记类型不动");
    }

    /// 天气：五键写入 + 回合数；未建模键不写。
    #[test]
    fn weather_truth_mapping() {
        use crate::models::battle_state::Weather;
        let mut st = crate::models::battle_state::BattleState::default();
        assert!(apply_weather_truth(&mut st, "rain", Some(50)));
        assert_eq!(st.weather, Weather::Rain);
        assert_eq!(st.weather_turns, 50);
        assert!(apply_weather_truth(&mut st, "thunder", None));
        assert_eq!(st.weather, Weather::Thunder);
        assert_eq!(st.weather_turns, 0, "缺省回合数写 0");
        assert!(!apply_weather_truth(&mut st, "dreamland", None), "未建模键不写");
        assert_eq!(st.weather, Weather::Thunder, "未写入 = 保持");
        assert!(apply_weather_truth(&mut st, "none", None));
        assert_eq!(st.weather, Weather::None);
    }

    /// 有名效果命中已注册特性 ⇒ trait_buffs（max 幂等）。
    #[test]
    fn named_trait_effect_writes_trait_buffs() {
        let mut p = pet_with_skills(&["撞击"]);
        // 「不死鸟」为引擎既有注册特性（trait_registry 注册名）。
        let name = "不死鸟";
        assert!(
            crate::abilities::trait_registry_singleton().resolve(name).is_some(),
            "测试前提：{name} 已注册"
        );
        let e = ProtocolEffect {
            id: 999999999,
            stacks: 2,
            name: Some(name.to_string()),
        };
        let r = apply_effects_to_pet(&mut p, true, true, &[e.clone(), e]);
        assert_eq!(r.applied, 2);
        assert_eq!(p.trait_buffs.get(name), Some(&2), "max 幂等不叠层");
    }

    /// 20010059「合拍」= 特性层数（物攻/物防 +10%/层），21480010 只是激活标记。
    #[test]
    fn he_pai_stacks_map_to_trait_and_marker_is_skipped() {
        let reg = crate::abilities::trait_registry_singleton();
        let mut p = pet_with_skills(&["撞击"]);
        p.spec.trait_name = Some("合拍".into());
        let r = apply_effects_to_pet(
            &mut p,
            true,
            true,
            &[
                ProtocolEffect { id: 20010059, stacks: 7, name: None },
                ProtocolEffect { id: 21480010, stacks: 1, name: None },
            ],
        );
        assert_eq!(r.applied, 2);
        assert_eq!(p.trait_buffs.get("合拍"), Some(&7), "按协议层数记录特性层");
        assert_eq!(protocol_stat_stage_buff(20010059), None, "不再是能力等级");
        let he_pai = reg.resolve("合拍").expect("合拍已注册");
        let empty_state = crate::models::battle_state::BattleState::default();
        assert!(
            (he_pai.get_conditional_stat_bonus_with_state(&empty_state, 0, &p, "physicalAttack")
                - 0.7)
                .abs()
                < 1e-9,
            "物攻 +70%"
        );
        assert!(
            (he_pai.get_conditional_stat_bonus_with_state(&empty_state, 0, &p, "physicalDefense")
                - 0.7)
                .abs()
                < 1e-9,
            "物防 +70%"
        );
        let mut q = pet_with_skills(&["撞击"]);
        q.spec.trait_name = Some("合拍".into());
        let r2 = apply_effects_to_pet(
            &mut q,
            true,
            true,
            &[ProtocolEffect { id: 21480010, stacks: 1, name: None }],
        );
        assert_eq!(r2.applied, 1, "标记消费但不写层");
        assert!(q.trait_buffs.get("合拍").copied().unwrap_or(0) == 0, "仅标记不加层");
    }

    /// 23033120「换牙」：物攻 +50% → Typed Attack +5 层/协议层。
    #[test]
    fn huan_ya_buff_adds_five_attack_stacks() {
        let mut p = pet_with_skills(&["离岸流"]);
        let r = apply_effects_to_pet(
            &mut p,
            true,
            true,
            &[ProtocolEffect { id: 23033120, stacks: 1, name: None }],
        );
        assert_eq!(r.applied, 1);
        let key = BuffKey::Typed {
            buff_type: BuffType::Attack,
            halved: false,
            source: Some("protocol".to_string()),
            from_trait: false,
        };
        assert_eq!(p.buffs.get(&key).map(|e| e.stacks), Some(5));
    }

    /// 20011589「草木苏醒时」：每层物攻/魔攻 +20% → 双攻 Typed 各 +2 层/协议层。
    #[test]
    fn cao_mu_su_xing_buff_adds_both_attack_channels() {
        let mut p = pet_with_skills(&["藤绞"]);
        let r = apply_effects_to_pet(
            &mut p,
            true,
            true,
            &[ProtocolEffect { id: 20011589, stacks: 4, name: None }],
        );
        assert_eq!(r.applied, 1);
        let attr_key = BuffKey::Typed {
            buff_type: BuffType::Attack,
            halved: false,
            source: Some("protocol".to_string()),
            from_trait: false,
        };
        let magic_key = BuffKey::Typed {
            buff_type: BuffType::MagicAttack,
            halved: false,
            source: Some("protocol".to_string()),
            from_trait: false,
        };
        assert_eq!(p.buffs.get(&attr_key).map(|e| e.stacks), Some(8));
        assert_eq!(p.buffs.get(&magic_key).map(|e| e.stacks), Some(8));
        // 快照权威：下一次快照只给 2 层时旧 buff 被清场重建为 4。
        apply_effects_to_pet(
            &mut p,
            true,
            true,
            &[ProtocolEffect { id: 20011589, stacks: 2, name: None }],
        );
        assert_eq!(p.buffs.get(&attr_key).map(|e| e.stacks), Some(4));
        assert_eq!(p.buffs.get(&magic_key).map(|e| e.stacks), Some(4));
        // 缺席快照清除（T21 攻击后重置）。
        apply_effects_to_pet(&mut p, true, true, &[]);
        assert!(p.buffs.get(&attr_key).is_none());
    }

    /// 协议 trait buff 层数单位（每层 10%）→ 引擎 trait_buffs 单位换算。
    ///
    /// 实机锚（2026-12-24 烈火战神 吹火 173/190/1516/505 对拍）：爆燃协议 3 层 = +30%，
    /// 引擎 1 层 × 0.30；若按 3 层直写会算成 +90%，第二次吹火预估偏高约 50%。
    #[test]
    fn protocol_trait_stack_units_are_normalized() {
        let reg = crate::abilities::trait_registry_singleton();
        // 爆燃：协议 3 层 (+30%) → 引擎 1 层；6 层 → 2 层
        let mut p = pet_with_skills(&["吹火"]);
        p.spec.trait_name = Some("爆燃".into());
        let burn3 = ProtocolEffect {
            id: 20011522,
            stacks: 3,
            name: Some("爆燃".into()),
        };
        let r = apply_effects_to_pet(&mut p, false, true, &[burn3]);
        assert_eq!(r.applied, 1);
        assert_eq!(p.trait_buffs.get("爆燃"), Some(&1), "协议 3 层 = 引擎 1 层");
        let bonus = reg.conditional_stat_bonus_for(Some("爆燃"), &p, "attack");
        assert!((bonus - 0.30).abs() < 1e-9, "爆燃 3 协议层 = 双攻 +30%，实际 {bonus}");
        let burn6 = ProtocolEffect {
            id: 20011522,
            stacks: 6,
            name: Some("爆燃".into()),
        };
        apply_effects_to_pet(&mut p, false, true, &[burn6]);
        assert_eq!(p.trait_buffs.get("爆燃"), Some(&2), "协议 6 层 = 引擎 2 层");
        // 专注力：协议 10 层 (+100%) → 引擎 5 层 (× 20%)
        let mut q = pet_with_skills(&["撞击"]);
        q.spec.trait_name = Some("专注力".into());
        let focus = ProtocolEffect {
            id: 20010014,
            stacks: 10,
            name: Some("专注力".into()),
        };
        apply_effects_to_pet(&mut q, false, true, &[focus]);
        assert_eq!(q.trait_buffs.get("专注力"), Some(&5), "协议 10 层 = 引擎 5 层");
        let focus_bonus = reg.conditional_stat_bonus_for(Some("专注力"), &q, "physicalAttack");
        assert!(
            (focus_bonus - 1.0).abs() < 1e-9,
            "专注力 10 协议层 = 物攻 +100%，实际 {focus_bonus}"
        );
        // 同单位（渗透协议每层 5%）不做换算
        let mut s = pet_with_skills(&["撞击"]);
        s.spec.trait_name = Some("渗透".into());
        let shen = ProtocolEffect {
            id: 20010012,
            stacks: 1,
            name: Some("渗透".into()),
        };
        apply_effects_to_pet(&mut s, false, true, &[shen]);
        assert_eq!(s.trait_buffs.get("渗透"), Some(&1), "渗透协议层与引擎同单位");
    }

    /// 2026-12-26 实机反馈（波普鹿超级电池）：协议层数 = 触发次数的特性不得做除法。
    ///
    /// 实机锚：回放日志 `[效果·印记] 波普鹿 #20011250 超级电池 stack=1 → 2 → 3`，
    /// 即每入场 1 次 +1 层；官方文本「每入场1次，获得双攻永久+40%」。
    /// 旧表按 +40% ÷ 10% = 4 做除数，会把第 2/3 次入场的 2/3 层压成 1 层（+40%），
    /// 面板/引擎对电弧等技能伤害系统性低估。
    #[test]
    fn protocol_trigger_count_traits_are_not_divided() {
        let reg = crate::abilities::trait_registry_singleton();
        let mut p = pet_with_skills(&["电弧"]);
        p.spec.trait_name = Some("超级电池".into());
        for stacks in 1..=3 {
            let e = ProtocolEffect {
                id: 20011250,
                stacks,
                name: Some("超级电池".into()),
            };
            apply_effects_to_pet(&mut p, false, true, &[e]);
            assert_eq!(
                p.trait_buffs.get("超级电池"),
                Some(&stacks),
                "超级电池协议 {stacks} 层 = 引擎 {stacks} 层（触发次数单位）"
            );
            let bonus = reg.conditional_stat_bonus_for(Some("超级电池"), &p, "attack");
            assert!(
                (bonus - 0.40 * stacks as f64).abs() < 1e-9,
                "超级电池 {stacks} 层应双攻 +{}%，实际 {bonus}",
                40 * stacks
            );
        }
        // 同类触发次数族：蓄电池 / 指挥家 / 最好的伙伴 / 鼓气 / 三鼓作气 / 图书守卫者。
        let cases: &[(&str, u64, i32, f64)] = &[
            ("蓄电池", 20011010, 2, 0.60),
            ("指挥家", 20011523, 2, 0.60),
            ("最好的伙伴", 20010011, 3, 0.60),
            ("鼓气", 20011526, 2, 0.40),
            ("三鼓作气", 20011527, 2, 0.40),
            ("图书守卫者", 20011531, 1, 1.00),
        ];
        for &(name, id, stacks, expect_attack_bonus) in cases {
            let mut q = pet_with_skills(&["撞击"]);
            q.spec.trait_name = Some(name.to_string());
            let e = ProtocolEffect {
                id,
                stacks,
                name: Some(name.to_string()),
            };
            apply_effects_to_pet(&mut q, false, true, &[e]);
            assert_eq!(
                q.trait_buffs.get(name),
                Some(&stacks),
                "{name} 协议 {stacks} 层应原样入引擎（触发次数单位）"
            );
            let bonus = reg.conditional_stat_bonus_for(Some(name), &q, "attack");
            assert!(
                (bonus - expect_attack_bonus).abs() < 1e-9,
                "{name} {stacks} 层双攻应 +{expect_attack_bonus}，实际 {bonus}"
            );
        }
    }

    /// 萌化（21020040；DBT-ENGINE-054）：协议层数 = 该精灵萌化层数 → `moe_stacks` 与
    /// 沿退化链的六维回落；缺席即回升（快照重建）。不改 `max_hp`（协议 hpMax 权威）。
    #[test]
    fn meng_hua_effect_degrades_stats_and_restores() {
        use crate::models::battle_pet_spec::{BattlePetSpec, DevolutionStage, PetStatsSpec};
        let stage = |name: &str, v: i32| DevolutionStage {
            name: Some(name.to_string()),
            trait_name: None,
            hp: v,
            attack: v,
            magic_attack: v,
            defense: v,
            magic_defense: v,
            speed: v,
        };
        let mut p = PetBattleState::new(
            BattlePetSpec {
                id: "p0".to_string(),
                name: "测试精灵".to_string(),
                level: 60,
                stats: PetStatsSpec {
                    hp: 120,
                    attack: 120,
                    magic_attack: 120,
                    defense: 120,
                    magic_defense: 120,
                    speed: 120,
                },
                devolution_chain: Some(vec![stage("幼年", 60), stage("成年", 120)]),
                initial_evolution_index: Some(1),
                ..Default::default()
            },
            0,
            300,
            10,
            10,
        );
        let max_hp_before = p.max_hp;
        let r = apply_effects_to_pet(&mut p, false, true, &[eff(21020040, 1)]);
        assert_eq!(r.applied, 1);
        assert_eq!(r.unmapped, 0, "21020040 不再是未映射");
        assert_eq!(p.moe_stacks, 1);
        assert_eq!(p.spec.stats.attack, 60, "1 层萌化退到上一阶（60 攻）");
        assert_eq!(p.spec.name, "幼年");
        assert_eq!(p.max_hp, max_hp_before, "协议口径不重算 max_hp（协议 hpMax 权威）");
        // 同一帧再同步同一层：幂等
        let r = apply_effects_to_pet(&mut p, false, true, &[eff(21020040, 1)]);
        assert_eq!(r.applied, 1);
        assert_eq!(p.spec.stats.attack, 60);
        // 快照缺席 ⇒ 解除萌化，沿链回升
        let r = apply_effects_to_pet(&mut p, false, true, &[]);
        assert_eq!(r.applied, 0);
        assert_eq!(p.moe_stacks, 0);
        assert_eq!(p.spec.stats.attack, 120, "回升到原阶");
        assert_eq!(p.spec.name, "成年");
        // 帧内多条 21020040：取最大层数（不累加）；超链长按可退步数止步。
        let r = apply_effects_to_pet(&mut p, false, true, &[eff(21020040, 1), eff(21020040, 2)]);
        assert_eq!(r.applied, 1);
        assert_eq!(p.moe_stacks, 2, "帧内取 max（1+2 不累加成 3）");
        assert_eq!(p.spec.stats.attack, 60, "2 阶链退到链底后止步");
    }

    /// 速度族用引擎 Speed 固定 ±10/层（buff_meta 速度值 10 与引擎同单位）；非注册
    /// 特性的「速度提升/降低」不再落 unmapped。
    #[test]
    fn speed_stat_buffs_map_to_speed_stage() {
        let mut p = pet_with_skills(&["撞击"]);
        let r = apply_effects_to_pet(
            &mut p,
            true,
            true,
            &[eff(20010100, 2), eff(20010091, 1)],
        );
        assert_eq!(r.unmapped, 0);
        assert_eq!(r.unmapped_ids, Vec::<(u64, i32)>::new());
        let speed = p.buffs.get(&BuffKey::Typed {
            buff_type: BuffType::Speed,
            halved: false,
            source: Some("protocol".to_string()),
            from_trait: false,
        });
        assert_eq!(speed.map(|e| e.stacks), Some(1), "+2 速度 −1 速度 = +1 层");
        let stats = p.effective_stats(&|_| 0.0);
        assert_eq!(stats.speed, p.spec.stats.speed + 10, "Speed 1 层 = 固定 +10");
    }

    /// 能耗增加族：cost_delta = +stacks（与能耗减少族同一覆写口径）。
    #[test]
    fn cost_increase_maps_to_positive_cost_delta() {
        let mut p = pet_with_skills(&["水柱", "撞击"]);
        let r = apply_effects_to_pet(&mut p, true, true, &[eff(20320240, 2)]);
        assert_eq!(r.unmapped, 0);
        for name in ["水柱", "撞击"] {
            assert_eq!(
                p.skill_overrides.get(name).map(|o| o.cost_delta),
                Some(2),
                "{name} 能耗 +2"
            );
        }
    }

    /// 威力百分比增益（与 belief_observation::observed_effect_power_percent 同口径）：
    /// 写入 PowerUpPercent 协议键，快照缺席即清。
    #[test]
    fn power_percent_buffs_write_protocol_positive_key() {
        let mut p = pet_with_skills(&["撞击"]);
        let r = apply_effects_to_pet(
            &mut p,
            true,
            true,
            &[eff(20231140, 1), eff(21080114, 10)],
        );
        assert_eq!(r.applied, 2);
        assert_eq!(r.unmapped, 0);
        let mut total = 0.0;
        for (key, entry) in &p.buffs {
            if let BuffKey::Positive {
                positive_type: crate::models::buff::PositiveBuffType::PowerUpPercent,
                per_stack_value,
                source: Some(source),
                ..
            } = key
            {
                assert_eq!(source, "protocol");
                total += (*per_stack_value * entry.stacks) as f64 / 100.0;
            }
        }
        assert!((total - 1.5).abs() < 1e-9, "50% + 10×10% = 150%，实际 {total}");
        // 下一帧无这两条 ⇒ 协议键清空
        let _ = apply_effects_to_pet(&mut p, true, true, &[]);
        assert!(!p.buffs.keys().any(|k| matches!(
            k,
            BuffKey::Positive { source: Some(s), .. } if s == "protocol"
        )), "协议威力增益快照缺席即清");
    }

    /// 固定威力族（20230440/44）与限定系别威力%（20230900）映射。
    #[test]
    fn power_flat_and_element_percent_buffs_map() {
        let mut p = pet_with_skills(&["耀光"]);
        let r = apply_effects_to_pet(
            &mut p,
            true,
            true,
            &[eff(20230440, 2), eff(20230900, 1)],
        );
        assert_eq!(r.unmapped, 0);
        let mut power_stacks = 0;
        for (key, entry) in &p.buffs {
            if let BuffKey::Typed { buff_type: BuffType::Power, source: Some(s), .. } = key {
                assert_eq!(s, "protocol");
                power_stacks += entry.stacks;
            }
        }
        assert_eq!(power_stacks, 2, "威力+10 两层 = Typed Power 2 层");
        assert_eq!(p.buff_power_flat_delta(), 20, "固定威力 +20");
        // 剪影（20230449）同「技能威力+10」每层固定 +10（257586 T6/T7 双星/撞鬼）。
        let mut q = pet_with_skills(&["双星"]);
        apply_effects_to_pet(&mut q, true, true, &[eff(20230449, 2)]);
        assert_eq!(q.buff_power_flat_delta(), 20, "剪影两层 = 固定威力 +20");
        // 元素限定：仅光系技能吃到 +10%
        let light = BattleSkillSpec { name: "耀光".into(), r#type: "light".into(), ..Default::default() };
        let fire = BattleSkillSpec { name: "火焰".into(), r#type: "fire".into(), ..Default::default() };
        assert!((p.buff_power_percent_delta(&light) - 0.1).abs() < 1e-9);
        assert!((p.buff_power_percent_delta(&fire)).abs() < 1e-9);
    }

    /// 印记 id → MarkType 清单（协议与引擎同名对应；不在名单不猜）。
    #[test]
    fn protocol_mark_type_covers_known_mark_families() {
        assert_eq!(protocol_mark_type(20070011), Some(MarkType::Poison));
        assert_eq!(protocol_mark_type(20320070), Some(MarkType::Wet));
        assert_eq!(protocol_mark_type(20010090), Some(MarkType::Slow));
        assert_eq!(protocol_mark_type(20170011), Some(MarkType::Photo));
        assert_eq!(protocol_mark_type(20490030), Some(MarkType::Thorn));
        assert_eq!(protocol_mark_type(20530070), Some(MarkType::Dragon));
        assert_eq!(protocol_mark_type(20940010), Some(MarkType::Meteor));
        assert_eq!(protocol_mark_type(20490020), Some(MarkType::Spirit));
        assert_eq!(protocol_mark_type(20170880), None, "未列入名单仍不猜");
    }

    /// ADR-561：身经百练协议层数按 10% 单位（4/6 层 = 2/3 次应对，特性 +20%/次）；
    /// 触发次数族（蓄电池等）不得被误除。
    #[test]
    fn shen_jing_bai_lian_protocol_stacks_use_ten_percent_units() {
        assert_eq!(protocol_trait_stack_divisor("身经百练"), 2);
        assert_eq!(protocol_trait_stacks_to_engine("身经百练", 4), 2);
        assert_eq!(protocol_trait_stacks_to_engine("身经百练", 6), 3);
        assert_eq!(protocol_trait_stack_divisor("蓄电池"), 1);
        assert_eq!(protocol_trait_stacks_to_engine("蓄电池", 3), 3);
    }

    /// ADR-563：回合开始 1.9 写入的战术标记（哨兵/预警/先知）不被协议效果快照
    /// 的 trait_buffs 重建清掉；普通已注册特性键仍按快照缺席即清。
    /// 等级提升（23000091）：协议层数=额外等级写 level_truth，且基准等级固定不滚动。
    #[test]
    fn level_gain_buff_writes_level_truth_with_stable_base() {
        let mut p = pet_with_skills(&["撞击"]);
        p.spec.level = 60;
        let _ = apply_effects_to_pet(&mut p, true, true, &[eff(23000091, 20)]);
        assert_eq!(p.level_truth, Some(80));
        // 模拟回放 statsBeforeTurn 把 spec.level 改成当前 battle_level 后再注入。
        p.spec.level = 80;
        let _ = apply_effects_to_pet(&mut p, true, true, &[eff(23000091, 20)]);
        assert_eq!(p.level_truth, Some(80), "同一层数不得叠加成 100");
        let _ = apply_effects_to_pet(&mut p, true, true, &[eff(23000091, 22)]);
        assert_eq!(p.level_truth, Some(82), "基准 60 + 22 = 82");
    }

    /// 鼓气/三鼓作气激活标记（20530080/20530090）不是层数，不写 trait_buffs。
    #[test]
    fn activation_markers_for_gu_qi_are_skipped() {
        let mut p = pet_with_skills(&["撞击"]);
        let marker = |id: u64| ProtocolEffect {
            id,
            stacks: 1,
            name: Some("三鼓作气".to_string()),
        };
        let _ = apply_effects_to_pet(&mut p, true, true, &[marker(20530090)]);
        assert!(!p.trait_buffs.contains_key("三鼓作气"));
        let _ = apply_effects_to_pet(&mut p, true, true, &[marker(20530080)]);
        assert!(!p.trait_buffs.contains_key("三鼓作气"));
    }

    #[test]
    fn effects_snapshot_preserves_turn_start_sentinel_markers() {
        let mut p = pet_with_skills(&["撞击"]);
        p.trait_buffs.insert("哨兵".to_string(), 1);
        p.trait_buffs.insert("预警".to_string(), 1);
        p.trait_buffs.insert("先知".to_string(), 1);
        p.trait_buffs.insert("专注力".to_string(), 5);
        let _ = apply_effects_to_pet(&mut p, true, true, &[]);
        assert_eq!(p.trait_buffs.get("哨兵"), Some(&1));
        assert_eq!(p.trait_buffs.get("预警"), Some(&1));
        assert_eq!(p.trait_buffs.get("先知"), Some(&1));
        assert!(!p.trait_buffs.contains_key("专注力"), "普通特性键快照缺席即清");
    }
}
