use std::collections::{HashMap, HashSet};

use super::battle_pet_spec::BattlePetSpec;
use super::battle_skill_spec::BattleSkillSpec;
use super::buff::{BuffEntry, BuffKey, BuffPolarity, BuffType, PositiveBuffType};
use super::skill_choice::SkillChoice;
use super::skill_override::SkillOverride;
use super::status_effect::{StatusEffect, StatusType};

/// 技能面可信度（ADR-263）：区分「真携带面」与「推测面」。
///
/// 背景：`runtime_skills() = carried_skills_override ?? spec.skills` 让图鉴前 7 / 使用率 /
/// 默认配装与真实携带面**同形同权**，军师直接从该面枚举候选 ⇒ 会推荐本局没带的技。
/// 本枚举把「这面是猜的」变成引擎可判事实，决策层据此硬闸（不再由 TS 侧布尔推断）。
///
/// - `Carried`：真值面（协议 f12/f25/动态栏、带入配置、训练既定配置）；
/// - `Assumed`：推测面（**只可展示 / 对手推演，不得作为我方决策候选**）。
///
/// 缺省 `Carried`：训练 / 自博弈 / 既有构造零行为变化（ADR-257「与训练批次隔离」）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
pub enum SkillFaceSource {
    #[default]
    Carried,
    Assumed,
}

impl SkillFaceSource {
    /// 快照/日志口径：`"assumed"` 之外一律视为真值（旧客户端缺键 = carried）。
    pub fn from_snapshot(v: Option<&str>) -> Self {
        match v.map(str::trim) {
            Some("assumed") => Self::Assumed,
            _ => Self::Carried,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Carried => "carried",
            Self::Assumed => "assumed",
        }
    }

    pub fn is_calibrated(&self) -> bool {
        matches!(self, Self::Carried)
    }
}

/// 精灵运行时状态（可变）。
///
/// 与静态规格 [BattlePetSpec] 不同，这里承载战斗中持续变化的字段：
/// HP、能量、能力等级、状态效果、特性增益、首领化标记、萌化退化层数。
#[derive(Debug, Default, Clone, serde::Serialize, serde::Deserialize)]
pub struct PetBattleState {
    /// Runtime-only reference. Reattach through BattleEngine after decoding a snapshot.
    #[serde(skip)]
    pub parameter_source: Option<std::sync::Arc<crate::balance::BattleRules>>,
    /// 静态规格（不可变）。
    pub spec: BattlePetSpec,
    /// 实例唯一 ID（运行时标识）。
    pub instance_id: i32,
    /// 最大 HP。
    pub max_hp: i32,
    /// 当前 HP。
    pub current_hp: i32,
    /// 当前能量。
    pub energy: i32,
    /// 能量上限（默认10）。
    pub energy_cap: i32,
    /// 光合治愈持续回复剩余回合数（2026-09-02 官方改版：共鸣阶段使用时置 3，
    /// 每回合结束回复 15% maxHp 并递减；精灵级，换下场经 clear_trait_buffs 清除）。
    pub photosynthesis_hot_turns: i32,
    /// 是否为「未确定占位槽」（首发面板按 6 槽预留，随机/空槽尚未确定精灵）。
    ///
    /// 语义（2026-09-10 悬浮助手对局补槽）：占位仅用于槽位序号对齐，
    /// **不参与任何战斗计算**——不作为换人/AI 动作目标、不计入后备特征
    /// （[crate::state_encoder]）、不计入存活判定与判负；对局中经 FFI
    /// `battle_upsert_side_pet` 原位替换为确定精灵后置 `false`，即恢复正常参战。
    pub is_placeholder: bool,
    /// 状态效果列表。
    pub status_effects: Vec<StatusEffect>,
    /// 是否濒死。
    pub fainted: bool,
    /// 力竭时的回合号。
    pub fainted_turn: Option<i32>,
    /// 死亡回合（issue #187 后续 · `death_round` 感知恢复；引擎维护，**不属于规则字段**）。
    ///
    /// = 该宠最近一次「活→死」发生时的引擎回合号（`BattleState::turn`；协议真值注入
    /// 判死时记载荷回合号）。仅 `battle_apply_protocol_truth` 的 structural 回灌读取：
    /// 协议行说活着（`fainted=false`）而引擎仍记着死亡时，`death_round <= 载荷 turn`
    /// （死亡落在真值覆盖窗口内 ⇒ 引擎假杀，如 F-136；含同拍死亡等值放行）才恢复该行
    /// hp 并解除阵亡；死亡回合晚于窗口（`death_round > 载荷 turn` = 引擎超推/载荷滞后）
    /// 保持死亡。
    /// 与 `fainted_turn`（力竭/复活特性专用，不改其语义）分开；不进入序列化契约
    /// （`serde(skip)`：指纹/快照/存档结构不变）。
    #[serde(skip)]
    pub death_round: Option<i32>,
    /// 命格计账标记（2026-10-15 命格双杀根修）：同一死亡会被「协议注入链」（wasm
    /// `battle_apply_protocol_truth`）与引擎 `process_faints` 各触发一次——谁先把
    /// `fainted` 置 true 谁扣命格并置本标记，后到者跳过扣减（单一计账点）；
    /// 复活（fainted=false）时同位清零。
    pub faint_accounted: bool,
    /// 是否已首领化。
    pub is_leader_transformed: bool,
    /// 是否已通过特性触发正向进化。
    pub is_evolution_transformed: bool,
    /// 是否处于隐藏状态。
    pub is_concealed: bool,
    /// 是否处于伪装状态。
    pub is_disguised: bool,
    /// 队友（不含自己）的系别集合。
    pub teammate_types: HashSet<String>,
    /// 特性增益映射。
    pub trait_buffs: HashMap<String, i32>,
    /// 增益减益效果映射。
    #[serde(default, with="super::buff::json_buffs")]
    pub buffs: HashMap<BuffKey, BuffEntry>,
    /// 永久增益减益效果映射（换人不清除）。
    #[serde(default, with="super::buff::json_buffs")]
    pub permanent_buffs: HashMap<BuffKey, BuffEntry>,
    /// 永久减益效果映射（换人不清除）。
    #[serde(default, with="super::buff::json_buffs")]
    pub permanent_debuffs: HashMap<BuffKey, BuffEntry>,
    /// 萌化层数（退化层数）。
    pub moe_stacks: i32,
    #[serde(default)]
    pub induction_stacks: i32,
    /// 冻结触发的全技能能耗修正（本回合，ADR-108 P0-1）。
    ///
    /// 语义（用户 2026-10-13 三轮裁定）：持有「捉迷藏/抓到你了」的一方每次**使敌方
    /// 获得冻结**（施加事件）时，受方全技能能耗 +1（固定值，不按层数叠加）；
    /// 仅持有者方技能/特性直接施加触发（天气施加不触发）。回合作用域：回合末清零、
    /// 换下场清零（「能耗不存续」）；冻结层数自身的存续不受影响（冻结机制规则）。
    pub freeze_energy_cost_delta_this_turn: i32,
    /// 是否从首领化形态退化为普通形态后仍保留首领特性。
    pub retains_leader_traits: bool,
    /// 当前在退化链中的索引位置。
    pub evolution_stage_index: Option<i32>,
    /// 本精灵本场战斗中曾经到达过的最高 evolutionStageIndex。
    pub max_evolution_stage_reached: Option<i32>,
    /// 退化后特性锁定标记。
    pub trait_locked: bool,
    /// 由"夺目"等特性在战斗中额外授予的技能列表。
    pub extra_skills: Vec<BattleSkillSpec>,
    /// "夺目"等特性是否已为该精灵授予额外技能。
    pub extra_skills_granted: bool,
    /// 技能槽位顺序。
    pub skill_slot_order: Vec<i32>,
    /// "机械变式"特性的累积能耗减免映射。
    pub mechanical_variant_reduction: HashMap<String, i32>,
    /// 技能冷却**剩余不可用回合数**映射（键 = **技能名**）。
    ///
    /// 键口径（用户 2026-09-25 裁定）：按**技能身份**而非槽位索引——传动
    /// （`skill_slot_order` 重排）会改变技能位置，若按槽位记录则冷却需随位置
    /// 迁移，徒增复杂度。
    ///
    /// 计时口径（同裁定）：「a 回合施加 N 回合冷却 ⇒ 第 a+N+1 回合才可用」，
    /// 即本值 N = 施加回合之后连续不可用的回合数；施加回合末的 tick 跳过
    ///（见 [Self::cooldowns_applied_this_turn]），之后每回合末递减、归零移除。
    ///
    /// 叠加口径（同裁定）：**默认累加**（威慑+上锁 = 3 回合；一意孤行+威慑 =
    /// 1+N）。冷却**场下不清除、继续计时**（换人保留）。
    pub skill_cooldowns: HashMap<String, i32>,
    /// 本回合新施加冷却的技能名集合（施加回合末 tick 跳过，避免 off-by-one；
    /// 回合末清理时清空）。
    pub cooldowns_applied_this_turn: HashSet<String>,
    /// 技能永久覆写值映射。
    pub skill_overrides: HashMap<String, SkillOverride>,
    /// 本精灵本场战斗中已触发过迸发的技能名称集合。
    pub triggered_burst_skill_names: HashSet<String>,
    /// 技能使用次数映射。
    pub skill_use_counts: HashMap<String, i32>,
    /// 选择技能的明/暗使用次数历史。
    pub skill_choice_history: HashMap<String, HashMap<SkillChoice, i32>>,
    /// 选择技能累计使用次数。
    pub choice_skill_use_count: i32,
    // （原 choice_skill_cooldowns 已并入 skill_cooldowns——同键空间=技能名，
    //   使「一意孤行 + 威慑」天然叠加，用户 2026-09-25 裁定口径）
    /// 蓄力中技能的索引。
    pub charging_skill_index: Option<i32>,
    /// 怨力打击蓄力期间累积的敌方技能最终威力总和。
    pub charged_enemy_power_accumulated: Option<i32>,
    /// 感电离场次数。
    pub gan_dian_leave_count: i32,
    /// 是否已完成首次入场。
    pub has_initially_entered: bool,
    /// 永久威力加成。
    pub persistent_power_bonuses: HashMap<String, i32>,
    /// 永久技能替换。
    pub permanent_skill_replacements: Option<HashMap<i32, BattleSkillSpec>>,
    /// **整场技能替换（身份键,2026-09-25 用户口径）**：key = 技能名,value = 替换后的技能。
    ///
    /// 与 `permanent_skill_replacements`（槽位键）的区别：传动（1.8 技能传动）会
    /// 移动技能位置,槽位键的替换会漂移到别的技能上；身份键替换**跟着技能本身走**
    /// （技能移到哪个槽位,该槽位就显示替换后的技能）。语义载体:
    /// 「透镜实验」暗分支（被应对技能变为「透射」,整场持续,DBT-ENGINE-016）。
    /// 消费点 = [`Self::runtime_skills`]（合法动作枚举 / 结算解析 / 状态导出的单一入口）。
    pub permanent_skill_name_replacements: HashMap<String, BattleSkillSpec>,
    /// 本回合技能变形。
    #[serde(default)]
    pub vacant_morph_slots: u32,
    #[serde(default)]
    pub vacant_qiao_slots: u32,
    pub skill_morphs: Option<HashMap<i32, BattleSkillSpec>>,
    /// 上回合变形后的技能名。
    pub last_morph_skill_name: Option<String>,
    /// 记录精灵通过 checkSwift 触发过的迅捷技能名。
    pub released_swift_skill_names: HashSet<String>,
    // Only copied/granted skills need a snapshot. Native skills already live in spec.
    // （随 `BattleState` 进 postcard 快照：空 Vec 也须写出长度，不得 `skip_serializing_if` 省略。）
    #[serde(default)]
    pub swift_guest_skills: Vec<(usize, BattleSkillSpec)>,
    /// **永久**获得迅捷的技能名（起飞加速 / 相争「本场战斗首次使用的技能获得迅捷」）。
    ///
    /// 用户 2026-11-07 口径：首次**使用**过该技能后整场带迅捷，之后每次主动换入
    /// 都可被 `check_swift` 自动释放（可多次，释放不消费）。
    /// 独立于 `skill_overrides` 存放：`skill_overrides` 在换人下场时整体清空
    /// （`clear_switch_clearable_statuses` / `clear_trait_buffs`），而风隐这类
    /// 「授予后当场把自己换下场」的技能要求标记跨换人存活 ⇒ 与
    /// [`Self::permanent_skill_name_replacements`] 同属「整场技能身份」层。
    pub permanent_swift_skill_names: HashSet<String>,
    /// 疾风连袭使用次数。
    pub ji_feng_lian_xi_use_count: i32,
    /// 翼系技能使用计数。
    pub wing_skill_use_count: i32,
    /// 是否曾经入场过（任意入场类型，ADR-042 基建）。
    ///
    /// 由 `TraitAwareHooks::on_switch_in` 在特性分发**之后**统一置位
    /// （供「首次入场」类特性判定，如结晶水——首个入场事件时该标志仍为 false）。
    /// 引擎级字段，跨换人持久，不受 trait_buffs 换人清空影响。
    pub ever_entered_battle: bool,
    /// 累计传动消耗（ADR-042 基建，风速仪「每累计传动 8」用）。
    ///
    /// 由 pre_turn_phase_resolver 传动结算后按本回合计算的初始传动值总和累加；
    /// 由特性经 `EffectContext::drain_transmission_marks` 按 8:1 兑换为风起印记，
    /// 余数保留。
    pub transmission_consumed: i32,
    /// 叠加窃取的特性名列表（CORR-BATTLE-004，铭记于月亮用）。
    ///
    /// 与主特性（spec.trait_name）**并存同时生效**；由特性经
    /// `EffectContext::add_stolen_trait` 追加（同名去重），跨换人持久。
    pub stolen_trait_names: Vec<String>,
    /// 待触发的幻系附加伤害倍率（ADR-042 基建，重组用）：None=无；Some(m)=下次攻击
    /// 附加 m 倍主段实际伤害的幻系直接伤害；跨回合顺延，攻击结算后消费。
    pub pending_phantom_rider: Option<f64>,
    /// 搜刮特性累积层数。
    pub sao_gua_stacks: i32,
    /// 巧变变形状态。
    pub qiao_bian_morphs: Option<HashMap<i32, BattleSkillSpec>>,
    /// 携带技能列表覆盖。
    pub carried_skills_override: Option<Vec<BattleSkillSpec>>,
    /// 技能面可信度（ADR-263）：`Assumed` = 图鉴/使用率推测面，决策层必须停发。
    ///
    /// 只由两处迁移：①播种声明（`SnapPet.skill_face_source`）；②整面真值写入
    /// （`set_carried_skills` ⇒ `Carried`）。逐槽写入不改变本状态（单槽不证明整面为真）。
    pub skill_face_source: SkillFaceSource,
    /// 本回合回复量。
    pub healed_this_turn: i32,
    #[serde(default)]
    pub actual_healing_total: i32,
    #[serde(default)]
    pub charge_starts: i32,
    #[serde(default)]
    pub inflicted_stat_drops: i32,
    #[serde(default)]
    pub reboot_until: Option<i32>,
    #[serde(default)]
    pub reboot_last: Option<i32>,
    /// 迸发入场回合号。
    pub burst_entry_turn: i32,
    /// 下次攻击威力倍率。
    pub next_attack_power_multiplier: Option<f64>,
    /// 下次攻击固定威力加成。
    pub next_attack_power_flat_bonus: Option<i32>,
    /// 下次攻击是否额外释放一次。
    pub next_attack_extra_burst: bool,
    /// 下次攻击技能能耗变化。
    pub next_attack_cost_delta: Option<i32>,
    /// 下次使用的技能能耗变化。
    pub next_skill_cost_delta: Option<i32>,
    /// 下回合能量回复减少量（入梦）。
    ///
    /// 敌方获得入梦标记后，其下回合内所有 [Self::gain_energy] 入口的
    /// 回复量均扣减该值（最小到 0，不扣已积累的能量）。由回合末全局清理
    /// 执行"待生效 → 生效"提升并自动清除（一次性）：
    /// - 施加回合（入梦技能释放时）写入 [Self::pending_energy_recovery_delta_next_turn]；
    /// - 回合末提升到本字段，在敌方下回合（技能即时回复/聚能/光合印记等）生效；
    /// - 下回合结束再次回合末清理时赋值 0 自动清除。
    /// 换人时由 [Self::clear_default_buffs] 重置。
    pub next_turn_energy_recovery_delta: i32,
    /// 入梦"下回合能量回复减少量"待生效值（施加回合写入，回合末提升为
    /// [Self::next_turn_energy_recovery_delta]，使效果在敌方下回合生效）。
    pub pending_energy_recovery_delta_next_turn: i32,
    /// 本回合受到伤害的减伤倍率。
    pub incoming_damage_multiplier_this_turn: Option<f64>,
    /// 「减免的伤害转为回复」（无畏之心）：本回合受击时把被减免部分回复自身。
    ///
    /// 由技能效果在应对成功时置位；消费点 = 主伤害应用处（回合级，回合末清零/换人清除）。
    pub reduction_to_heal_this_turn: bool,
    /// 「受击后对敌方造成反击伤害」（听桥/硬门）：(威力, 系别, 类别)。
    ///
    /// 由技能效果在应对成功时置位；消费点 = 主伤害应用处（一次性，结算后清空）。
    pub counter_damage_on_hit: Option<(i32, String, String)>,
    /// 本回合待执行的额外传动次数。
    pub extra_transmission_this_turn: i32,
    /// 额外传动触发技能的当前号位。
    pub extra_transmission_position: i32,
    /// 应对成功后是否需要脱离战场。
    pub pending_switch_out: bool,
    /// 安可特性"待处理瞬时脱离+返场"标记。
    pub pending_an_ke_switch: bool,
    /// 紧急脱离标志。
    pub pending_switch_out_is_emergency: bool,
    /// 本回合是否可清除眩晕。
    pub stun_clear_eligible_this_turn: bool,
    /// 本回合受到致命伤害时是否保留 1 HP。
    pub retain_hp_this_turn: bool,
    /// 血气应对成功后允许生命为零，回合末统一解除。
    #[serde(default)]
    pub blood_guard_this_turn: bool,
    /// 下次技能是否无需蓄力。
    pub next_skill_no_charge: bool,
    /// 待消费的免蓄力标志。
    pub pending_no_charge_next_skill: bool,
    /// 已使用的不同火系技能ID集合。
    pub used_fire_skill_ids: HashSet<String>,
    /// 已使用的不同冰系技能ID集合。
    pub used_ice_skill_ids: HashSet<String>,
    /// 下次行动的先手加值。
    pub pending_priority_delta: i32,
    /// 是否处于"标记式脱离"状态。
    pub is_off_field: bool,
    /// 本回合末是否待返场。
    pub pending_return_this_turn: bool,
    /// 分离式脱离待执行标记（技能效果置位，技能阶段步骤 9.6 消费）。
    ///
    /// 语义（对齐 Dart `pendingDetachedSwitchOut`）：过载回路/集中/踏雷等技能在
    /// 效果结算中置位；引擎在本回合技能阶段末检测并执行**完整下场阶段**
    ///（清非永久 + 全部下场钩子，保留 skillOverrides）。
    pub pending_detached_switch_out: bool,
    /// 分离式返场需走完整入场流程（下场阶段设置；回合末消费）。
    ///
    /// 语义（对齐 Dart `pendingDetachedSwitchIn`）：true = 完整入场
    ///（onSwitchIn / 入场印记 / _activeSwitchEntry / burstEntryTurn / invokeInitialEntry）；
    /// false = 简单返场（仅清标记 + 日志）。
    pub pending_detached_switch_in: bool,
    /// 下回合待额外释放的技能索引。
    pub pending_extra_skill_next_turn: Option<i32>,
    /// 下回合是否额外释放一次所选技能。
    pub pending_extra_cast_next_turn: bool,
    /// "下回合所选技能使用次数+N"待执行标记。
    pub pending_skill_usage_bonus_next_turn: i32,
    /// 禁足剩余回合数。
    pub switch_lock_turns: i32,
    /// 战斗内等级运行时覆写（ADR-202 B3 → ADR-338 ② 永久加成通道：恶龙的奢望
    /// 首次入场 +39 / 荒芜之噬击败 +20 / 圣龙系特性写入）。None = 未被战斗内效果
    /// 改写，按 spec.level 参战。**非增益**——不进 buffs 表，不参与驱散/交换
    /// （实测：+39/+20 不可驱散不可被欺诈契约换走）。换人不清除（等级随精灵个体）。
    pub level_override: Option<i32>,
    /// 降级层数（ADR-338 ③：恶龙的奢望「回合结束时等级-10」＝每层 −10 级；
    /// 在场每回合末 +1 层，**换人不清除、场下不增长**——协议一手）。
    ///
    /// **ADR-344 修订（2026-11-14，官方修复后）**：官方把 `23032730` 的
    /// `buff_type` 由 2（减益）改为 3（增益桶）——降级**不再按减益处理**。
    /// 因此**任何减益管线都不再触碰本字段**：洗礼/生日蛋糕/清洗/除厄不驱散、
    /// 欺诈契约不交换、灰色肖像不加层、孤傲不继承、减益翻倍不翻倍、
    /// 清洗能耗不计层。层数只由特性回合末 +1（及荒芜之噬等显式等级通道）驱动。
    pub level_down_stacks: i32,
    /// 协议等级真值（ADR-338 ①：`0x131a state.f91` 当前有效等级，逐只逐帧）。
    /// Some 时压过引擎规则通道（②③），`battle_level()` 直接取它（协议一级真值，
    /// 用户 2026-11-10 拍板 CORR-BATTLE-066）；None = 协议未驱动（本地对战/自对弈/
    /// 计算器），走 ②③。由 wasm/ffi 真值注入写入，不参与引擎规则结算。
    pub level_truth: Option<i32>,
    /// 本场累计消耗能量（逐宠，ADR-305「碎银」）：技能施放实际扣除量累加，
    /// **换人不重置**（用户 2026-11-10 裁定：「计数主体数的是这只精灵，换下场后
    /// 再上场消耗能量继续计数」）；消费方 = 碎银技能效果（每满 10 点触发一次
    /// 本技能能耗永久 -5）。与 `BattleState.total_energy_spent`（全场累计，
    /// 整点报时消费）区分：本字段是**逐宠**口径。
    pub cumulative_energy_spent: i32,
    /// 下回合末延迟回复能量（ADR-305「冥暗诅咒」）：>0 时在回合末步骤回复并清零
    /// （经 `gain_energy` 钳上限）；施加回合写入，敌方下回合末生效。
    /// 换人清除（`clear_default_buffs` 同口 reset）。
    pub delayed_gain_energy: i32,
    /// 上回合是否使用了防御技能。
    pub used_defense_last_turn: bool,
    /// 下回合是否豁免防御技能共享冷却。
    pub defense_override_next_turn: bool,
    /// 是否自上次使用排气以来受到过抵抗伤害。
    pub resisted_since_last_reset: bool,
    /// 本精灵在本场战斗中首次使用的技能索引。
    pub first_used_skill_index: Option<i32>,
    /// 当前激活的技能替换。
    pub skill_replacements: Option<HashMap<i32, BattleSkillSpec>>,
    /// 下回合生效的技能替换。
    pub pending_skill_replacements: Option<HashMap<i32, BattleSkillSpec>>,
    /// 是否为"狂欢开始"特性变化出的随机精灵。
    pub is_random_pet: bool,
    /// 随机精灵的来源持有者索引。
    pub random_pet_source_idx: Option<usize>,
    /// "狂欢开始"持有者是否已生成随机精灵。
    pub random_pets_generated: bool,
    /// 状态免疫集合。
    pub immune_statuses: HashSet<StatusType>,
    /// 行动后/回合末脱离（CORR-BATTLE-012 批D接线，对齐 Dart processForceSwitch
    /// 各调用点参数差异）：Some((trigger_full_entry, skip_new_pet_to_end,
    /// clears_stun_eligibility))。由接线点写入，consume_pending_switch_out
    /// 读取后清除（None = 默认：状态脱离语义 trigger_full_entry=!is_emergency）。
    pub pending_force_switch_opts: Option<(bool, bool, bool)>,
    /// 技能激活标记集合。
    pub active_skill_marks: HashSet<String>,
}

/// `effective_stats` / `effective_damage_base` 共用的中间拆分（DBT-ENGINE-052）。
/// 六个因子保持与旧算术相同的相乘顺序，保证 `effective_stats` 取整结果逐位不变。
struct EffectiveStatParts {
    base: damage_core::PetStats,
    attack_mult: f64,
    physical_attack_mult: f64,
    magic_attack_mult: f64,
    defense_mult: f64,
    physical_defense_mult: f64,
    magic_defense_mult: f64,
    /// 四通道净增量（0.10×层数 + 条件加成，未做正/负映射）；供伤害公式按
    /// `calculate_attack_defense_rank_modifier` 拆成提升/降低率。
    physical_attack_delta: f64,
    magic_attack_delta: f64,
    physical_defense_delta: f64,
    magic_defense_delta: f64,
    speed: i32,
}

/// 伤害入口用的四通道倍率（DBT-ENGINE-052）：游戏把能力等级/条件加成倍率作为**不取整**
/// 修饰符乘进伤害公式。`attack` 等已合并双攻/双防条件通道与能力等级单侧通道（ADR-565 起
/// 同一通道净加法合并，不再把双攻条件与物攻等级分成两个相乘倍率）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EffectiveDamageMultipliers {
    pub attack: f64,
    pub magic_attack: f64,
    pub defense: f64,
    pub magic_defense: f64,
    /// 正/负增量拆分（`calculate_attack_defense_rank_modifier` 的分子/分母通道）：
    /// 攻方提升 + 守方降低进分子，攻方降低 + 守方提升进分母。
    pub attack_increase: f64,
    pub attack_decrease: f64,
    pub magic_attack_increase: f64,
    pub magic_attack_decrease: f64,
    pub defense_increase: f64,
    pub defense_decrease: f64,
    pub magic_defense_increase: f64,
    pub magic_defense_decrease: f64,
}

impl PetBattleState {
    #[inline]
    pub fn vacant_morph(&self, slot: usize) -> bool {
        (self.vacant_morph_slots | self.vacant_qiao_slots) & 1u32.checked_shl(slot as u32).unwrap_or(0) != 0
            && !self.skill_replacements.as_ref().is_some_and(|m| m.contains_key(&(slot as i32)))
    }

    pub fn debuff_layers(&self) -> i32 {
        let numeric: i32 = self.buffs.values().chain(self.permanent_buffs.values())
            .filter(|e| e.polarity == BuffPolarity::Negative)
            .chain(self.permanent_debuffs.values()).map(|e| e.stacks.abs()).sum();
        numeric + self.status_effects.iter().map(|s| s.stacks.max(0)).sum::<i32>()
            + self.moe_stacks + self.induction_stacks + i32::from(self.switch_lock_turns > 0)
    }

    /// 是否存活。
    pub fn is_alive(&self) -> bool {
        !self.fainted && (self.current_hp > 0 || self.blood_guard_this_turn)
    }

    /// 是否可作为战斗主体「参战」（存活且非未确定占位槽）。
    ///
    /// 与 [Self::is_alive] 的区别：占位槽（[Self::is_placeholder]）语义上
    /// 尚未确定精灵，仅占槽位对齐，禁止参与换人 / AI 动作 / 后备特征 / 存活统计。
    /// 所有「是否可用作战斗目标」的闸门应使用本方法而非 `is_alive`。
    pub fn is_active_combatant(&self) -> bool {
        !self.is_placeholder && self.is_alive()
    }

    /// 承受伤害，返回实际扣减量。
    pub fn take_damage(&mut self, amount: i32) -> i32 {
        if amount <= 0 || self.fainted {
            return 0;
        }
        // 保留1HP机制
        if self.retain_hp_this_turn && amount >= self.current_hp && self.current_hp > self.parameter_rules().param_i32(527, 1) {
            let actual = self.current_hp - self.parameter_rules().param_i32(527, 1);
            self.current_hp = self.parameter_rules().param_i32(527, 1);
            return actual;
        }
        let actual = if amount < self.current_hp { amount } else { self.current_hp };
        self.current_hp -= actual;
        if self.current_hp <= 0 {
            self.current_hp = 0;
            self.fainted = !self.blood_guard_this_turn;
        }
        actual
    }

    /// Resolve the two adjacent carried slots without allocating runtime skill vectors.
    pub fn neighbor_bonus(&self, index: usize, source: &str, base: i32, per_use: i32) -> i32 {
        let order = &self.skill_slot_order;
        let n = order.len().min(4);
        if n < 2 || index >= n { return 0; }
        let Some(pos) = order[..n].iter().position(|&k| k as usize == index) else { return 0; };
        let mut sum = 0;
        for slot in [(pos+n-1)%n, (pos+1)%n].into_iter().take(if n == 2 { 1 } else { 2 }) {
            if self.action_skill_ref(order[slot] as usize).is_some_and(|m| m.dynamic_neighbors && m.name == source) {
                sum += base + per_use * self.skill_use_counts.get(source).copied().unwrap_or(0);
            }
        }
        sum
    }

    pub fn remember_swift(&mut self, slot: usize, skill: &BattleSkillSpec) {
        if !self.released_swift_skill_names.contains(&skill.name) {
            self.released_swift_skill_names.insert(skill.name.clone());
        }
        if !self.spec.skills.iter().any(|s| s.name == skill.name)
            && !self.swift_guest_skills.iter().any(|(_,s)| s.name == skill.name) {
            self.swift_guest_skills.push((slot, skill.clone()));
        }
    }

    // Stable native order, then guest skills by first use. Never iterate a HashSet for replay.
    pub fn swift_history(&self) -> impl Iterator<Item=(usize, &BattleSkillSpec)> {
        self.spec.skills.iter().enumerate()
            .filter(|(i,s)| !self.spec.skills[..*i].iter().any(|prior| prior.name == s.name))
            .chain(self.swift_guest_skills.iter().map(|(i,s)| (*i,s)))
            .filter(|(_,s)| s.name != "疾风连袭" && self.released_swift_skill_names.contains(&s.name))
    }

    /// 回复 HP，返回实际回复量。
    pub fn heal(&mut self, amount: i32) -> i32 {
        if amount <= 0 || self.fainted {
            return 0;
        }
        if self.trait_buffs.contains_key("伪造账单") {
            self.take_damage(amount.saturating_mul(self.parameter_rules().param_i32(857, 2)));
            return 0;
        }
        let actual = if (self.max_hp - self.current_hp) < amount {
            self.max_hp - self.current_hp
        } else {
            amount
        };
        self.current_hp += actual;
        self.healed_this_turn += actual;
        self.actual_healing_total += actual.max(0);
        actual
    }

    /// 计算实时有效属性（基础六维 × 能力等级 buffs × 条件被动加成）。
    ///
    /// 对齐 Dart 端 [PetBattleState.toPetStats] 的 buff 聚合语义，供
    /// 伤害计算使用「实时属性快照」——连击逐段结算时，每段之间 buffs
    /// 变化（如嗜痛双攻+40%）会反映到下一段伤害与反击伤害上。
    ///
    /// 聚合规则：
    /// - 基础属性：`spec.stats`（FFI 快照注入的六维实际属性）
    /// - 能力等级 buffs（[BuffKey::Typed]）：每层 ±10%（正=增益，负=减益）
    ///   * [BuffType::Attack] → 物攻通道（仅物攻）
    ///   * [BuffType::MagicAttack] → 魔攻通道（仅魔攻）
    ///   * [BuffType::Defense] → 物防通道（仅物防）
    ///   * [BuffType::MagicDefense] → 魔防通道（仅魔防）
    ///   * [BuffType::Speed] → 速度**固定值**通道（±10/层，halved 减半；
    ///     不走百分比乘区，对齐 Dart _buffSpeedFlatDelta）
    /// - 条件被动加成：[conditional_stat_bonus] 回调，按通道查询特性
    ///   倍率（'attack'/'physicalAttack'/'magicAttack'/'defense'/
    ///   'physicalDefense'/'magicDefense'/'speed'），调用方注入
    ///   （引擎通过 [AbilityHooks::get_conditional_stat_bonus] 查询）
    ///
    /// 攻/防**所有通道**同一口径：先合并能力等级与条件加成得净修正，净修正 ≥ 0 用 1+net，
    /// 负净修正 -p 用 1/(1+p)（2026-12-19 起攻方负层数也走倒数，此前攻方误用线性）。
    /// 注意：本函数把倍率结果**取整成整数属性**；游戏的伤害公式对能力等级倍率不取整
    /// （双视角语料 66:0 裁决，登记 DBT-ENGINE-052），伤害入口的精确对齐另行处理。
    ///
    /// 双攻/双防通道说明（对齐 Dart）：
    /// - 'attack' 通道同时影响物攻+魔攻（如恶魔的晚宴双攻+50%）
    /// - 'physicalAttack' 通道仅影响物攻（如贪得无厌溢出转化）
    /// - 'magicAttack' 通道仅影响魔攻（如扫荡）
    /// - 'defense' 通道同时影响物防+魔防
    /// - 'physicalDefense' / 'magicDefense' 通道分别仅影响物防/魔防
    ///
    /// 最终属性 clamp 到 ≥1，避免 damage-core 校验失败（与 Dart 一致）。
    /// 按**当前战斗等级**重算六维（ADR-340 / DBT-ENGINE-046 / **ADR-383**）。
    ///
    /// **两条路径**：
    /// ① `spec.ivs` 已知（本地队伍 / 导入配置）→ `base + 公式个体 + 性格 + PVP 培养`
    ///    在目标等级**全量重算**（精确，个体贡献随 `(L+50)` 一起放大）；
    /// ② IV 未知（协议观测 / 旧快照）→ 下面的 60 级面板等比缩放（±1~几点误差）。
    ///
    /// 为什么需要：官方属性公式含等级（非HP `core/200×(L+50)+10`、HP `core/100×(L+25)+L+10`），
    /// 等级下降时光靠伤害系数无法复现实测（冥古龙 L69→L29 实测 66→2，只算系数得 37）。
    ///
    /// **做法 = 官方公式的代数反解（比值缩放）**：
    /// 面板 = `round(before(L) × 性格) + 成长`，其中 `before(L)` 对 core 是线性的。
    /// 于是 `before(L2)` 可由 `before(L1)` 按 `(L2+k)/(L1+k)` 缩放得到——**性格因子在两侧同乘、
    /// 近似抵消**，无需知道 IV / 性格 / 种族值即可换算（这也是敌方可用该通道的原因）。
    ///
    /// 误差来源（登记 DBT-ENGINE-046）：①面板已取整（±1）；②性格因子与常数项 `10`/`L+10`
    /// 相乘后在比值里不完全抵消（60→1 级约 ±5 点）。方向与量级正确，绝对值可能差几点。
    ///
    /// 返回 `None` 表示**不需要重算**（`battle_level == spec.level`）。
    pub fn stats_at_battle_level(&self) -> Option<damage_core::PetStats> {
        use damage_core::cultivation::growth_bonus;
        use damage_core::{PetStats, StatType};

        let target = self.battle_level();
        if target == self.spec.level {
            return None;
        }
        // 圣龙的心愿「入场前等级+2」只抬战斗等级（等级系数/守护阈值），不重算六维
        // 面板：144236 T24 为梦想兜底入场 60→84，观测伤害按 60 级防御 219 结算
        // （引擎按 84 级重算 254 → 252 vs 观测 293 精确反推 219）。
        if self.spec.trait_name.as_deref() == Some("圣龙的心愿") {
            return None;
        }
        // 基础等级非法（合成夹具常为 0 / 未注入）⇒ 无法换算（不猜）。
        if self.spec.level < Self::LEVEL_MIN {
            return None;
        }
        // 种族值未注入（合成夹具/旧快照）⇒ **不重算**：此时无法确认面板确实按官方公式生成，
        // 强行缩放会把夹具数据也改掉（DBT-ENGINE-046 残余②）。真实快照均带 race。
        let race = &self.spec.base_stats;
        if [
            race.hp,
            race.attack,
            race.magic_attack,
            race.defense,
            race.magic_defense,
            race.speed,
        ]
        .iter()
        .any(|v| *v <= 0)
        {
            return None;
        }
        // ADR-383：公式个体已知 → 按目标等级**全量重算**（base + IV + 性格 + PVP 培养），
        // 这才是游戏的真实属性公式；面板等比缩放只作未知 IV 的回退。
        if let Some(ivs) = &self.spec.ivs {
            let iv_values = [ivs.hp, ivs.attack, ivs.magic_attack, ivs.defense, ivs.magic_defense, ivs.speed];
            if iv_values.iter().all(|v| (0..=60).contains(v)) {
                let base = damage_core::PetBaseStats::new(
                    race.hp,
                    race.attack,
                    race.magic_attack,
                    race.defense,
                    race.magic_defense,
                    race.speed,
                );
                let formula_ivs = damage_core::IndividualValues::new(
                    ivs.hp,
                    ivs.attack,
                    ivs.magic_attack,
                    ivs.defense,
                    ivs.magic_defense,
                    ivs.speed,
                );
                let nature = damage_core::parse_nature_modifier(self.spec.nature_name.as_deref());
                let mut cultivation = self.parameter_rules().pvp_cultivation();
                cultivation.level = target;
                return Some(damage_core::calculate_pet_stats_with_formula(self.parameter_rules().stat_formula(),
                    &base,
                    &formula_ivs,
                    &nature,
                    cultivation,
                    damage_core::RoundingMode::Normal,
                ));
            }
        }
        // 成长项按 PVP 标准（与快照面板同口径；突破/成长属配置，不随战斗内等级变化）。
        let cultivation = self.parameter_rules().pvp_cultivation();
        let from = self.spec.level as f64;
        let to = target as f64;
        let panel = &self.spec.stats;

        // 非 HP：before = core/200×(L+50)+10 ；HP：before = core/100×(L+25)+L+10。
        let scale = |value: i32, stat: StatType, is_hp: bool| -> i32 {
            let growth = growth_bonus(stat, cultivation.growth_level) as f64;
            let pre = value as f64 - growth; // = before(L1) × 性格
            let pre2 = if is_hp {
                // 减去等级与常数项（乘性格前），按 (L+25) 缩放，再加回目标等级的对应项。
                let tail = from + self.parameter_rules().param_f64(247, 10.0);
                (pre - tail) * ((to + self.parameter_rules().param_f64(245, 25.0)) / (from + self.parameter_rules().param_f64(245, 25.0))) + (to + self.parameter_rules().param_f64(247, 10.0))
            } else {
                let tail = self.parameter_rules().param_f64(247, 10.0);
                (pre - tail) * ((to + self.parameter_rules().param_f64(246, 50.0)) / (from + self.parameter_rules().param_f64(246, 50.0))) + tail
            };
            let out = (pre2 + growth).round() as i32;
            out.max(1)
        };

        Some(PetStats::new(
            scale(panel.hp, StatType::Hp, true),
            scale(panel.attack, StatType::Attack, false),
            scale(panel.magic_attack, StatType::MagicAttack, false),
            scale(panel.defense, StatType::Defense, false),
            scale(panel.magic_defense, StatType::MagicDefense, false),
            scale(panel.speed, StatType::Speed, false),
        ))
    }

    /// 有效属性「基数 + 通道倍率」中间拆分（DBT-ENGINE-052）：`effective_stats`（取整整数口径）
    /// 与 `effective_damage_base`（伤害不取整口径）共用同一份基数与倍率算术。
    fn effective_stat_parts(
        &self,
        conditional_stat_bonus: &dyn Fn(&str) -> f64,
    ) -> EffectiveStatParts {
        self.effective_stat_parts_mode(conditional_stat_bonus, false)
    }

    fn effective_stat_parts_mode(
        &self,
        conditional_stat_bonus: &dyn Fn(&str) -> f64,
        linear_negative: bool,
    ) -> EffectiveStatParts {
        use damage_core::PetStats;
        use super::buff::{speed_stage_flat_delta, BuffType, NegativeBuffType, PositiveBuffType};

        // ADR-340 / DBT-ENGINE-046：等级变化时按官方属性公式**重算六维**（等级经六维与等级
        // 系数两处进入伤害；此前只接系数 ⇒ 高估降级精灵输出、低估其受伤）。等级未变 ⇒ None。
        let base: PetStats = match self.stats_at_battle_level() {
            Some(stats) => stats,
            None => PetStats::new(
                self.spec.stats.hp,
                self.spec.stats.attack,
                self.spec.stats.magic_attack,
                self.spec.stats.defense,
                self.spec.stats.magic_defense,
                self.spec.stats.speed,
            ),
        };

        // 通道**净层数**（整数累加）。审计 P1-确定性修复：每条 buff 对通道的贡献
        // 恒为 ±0.10×整数层 ⇒ 先按通道整数求和、再一次乘 0.10，聚合结果与
        // HashMap 迭代序完全无关（此前 f64 逐项累加在多 buff 叠加落 IEEE 舍入
        // 边界时可随迭代序差 1 点属性）。
        let mut phys_atk_stacks: i64 = 0; // 仅物攻（含 Typed Attack / Positive AttackUp）
        let mut magic_atk_stacks: i64 = 0; // 仅魔攻
        let mut phys_def_stacks: i64 = 0; // 仅物防
        let mut magic_def_stacks: i64 = 0; // 仅魔防
        let mut spd_mult = 1.0; // 速度百分比（仅条件被动 'speed' 通道）
        // 速度能力等级固定值通道（±10/层，对齐 Dart _buffSpeedFlatDelta）。
        // P0-2 修复：此前误接入 ±10% 百分比乘区——速度 300、+3 层时
        // Dart=330，旧 Rust=390，出手顺序与速度差技能（闪击/鸣沙陷阱）判定全部偏移。
        let mut speed_stage_flat: i64 = 0;

        // 遍历 buffs + permanent_buffs + permanent_debuffs（同一聚合规则）
        let mut apply_entry = |key: &BuffKey, stacks: i32| {
            let s = stacks as i64; // 每层 ±1 净层数（乘 0.10 于循环后一次完成）
            match key {
                BuffKey::Typed { buff_type: BuffType::Attack, .. }
                | BuffKey::Positive { positive_type: PositiveBuffType::AttackUp, .. } => {
                    phys_atk_stacks += s;
                }
                BuffKey::Typed { buff_type: BuffType::MagicAttack, .. }
                | BuffKey::Positive { positive_type: PositiveBuffType::MagicAttackUp, .. } => {
                    magic_atk_stacks += s;
                }
                BuffKey::Typed { buff_type: BuffType::Defense, .. }
                | BuffKey::Positive { positive_type: PositiveBuffType::DefenseUp, .. } => {
                    phys_def_stacks += s;
                }
                BuffKey::Typed { buff_type: BuffType::MagicDefense, .. }
                | BuffKey::Positive {
                    positive_type: PositiveBuffType::MagicDefenseUp,
                    ..
                } => {
                    magic_def_stacks += s;
                }
                // 速度：固定值 +10/层（halved 时减半——棱镜球/绝缘球，~/ 语义=向零截断）
                BuffKey::Typed { buff_type: BuffType::Speed, halved, .. }
                | BuffKey::Positive { positive_type: PositiveBuffType::SpeedUp, halved, .. } => {
                    // B2-12/13：每层固定值→槽 846（legacy 10）、减半除数→槽 856（legacy 2），
                    // legacy 下与 speed_stage_flat_delta 单点恒等（ADR-588）。
                    let delta = (self.parameter_rules().param_i32(846, 10) as i64) * stacks as i64;
                    speed_stage_flat += if *halved { delta / (self.parameter_rules().param_i32(856, 2) as i64) } else { delta };
                }
                BuffKey::Negative {
                    negative_type: NegativeBuffType::AttackDown,
                    ..
                } => {
                    phys_atk_stacks -= s;
                }
                BuffKey::Negative {
                    negative_type: NegativeBuffType::MagicAttackDown,
                    ..
                } => {
                    magic_atk_stacks -= s;
                }
                BuffKey::Negative {
                    negative_type: NegativeBuffType::DefenseDown,
                    ..
                } => {
                    phys_def_stacks -= s;
                }
                BuffKey::Negative {
                    negative_type: NegativeBuffType::MagicDefenseDown,
                    ..
                } => {
                    magic_def_stacks -= s;
                }
                BuffKey::Negative {
                    negative_type: NegativeBuffType::SpeedDown,
                    ..
                } => {
                    // 速度减益：固定值 -10/层（对齐 Dart，无 halved 通道）
                    // B2-13：速度减益同走槽 846（legacy 10，无 halved 通道）。
                    speed_stage_flat -= (self.parameter_rules().param_i32(846, 10) as i64) * stacks as i64;
                }
                _ => {}
            }
        };
        for (key, entry) in self.buffs.iter() {
            apply_entry(key, entry.stacks);
        }
        for (key, entry) in self.permanent_buffs.iter() {
            apply_entry(key, entry.stacks);
        }
        for (key, entry) in self.permanent_debuffs.iter() {
            apply_entry(key, entry.stacks);
        }

        // 通道倍率（攻/防**同一口径**，2026-12-19 双视角语料裁决）：
        //   净增量 net = 0.10×层数 + 条件加成（同通道加法，一次乘 0.10，无逐项舍入）；
        //   net ≥ 0 ⇒ 线性 1 + net；net < 0 ⇒ 倒数 1 / (1 − net)。
        // 攻方旧实现对负层数用线性（−5 层 = ×0.5），与游戏客户端公式（k0
        // `attackModifierPercent` 负值 = `1/(1+|p|/100)`）、信念反解
        // `calculate_attack_defense_rank_modifier`（降幅进分母）都不一致：语料里攻方带
        // 负层数的伤害行 29 行（全部同时带未建模效果），线性 0/29 命中、倒数 15/29 精确命中。
        // 正层数 / 正向条件加成的算术顺序未变（与旧实现逐位一致）。
        // ADR-153：特性条件加成（双攻/双防通用键）与能力等级（单侧键）在**同一通道
        // 加法合并**后再过一次正/负映射；旧实现把双攻通道与物攻通道分别算倍率再相乘，
        // 导致「渗透 + 物攻等级提升」等组合被算成 (1+0.8)×(1+0.8)=3.24 而非 2.6。
        let stat_net_delta = |stacks: i64, stats: &[&str]| -> f64 {
            let buff_delta = self.parameter_rules().param_f64(177, 0.10) * stacks as f64;
            let conditional_delta: f64 = stats.iter().map(|stat| conditional_stat_bonus(stat)).sum();
            buff_delta + conditional_delta
        };
        let multiplier_from_delta = |net_delta: f64| -> f64 {
            if net_delta < 0.0 && !linear_negative {
                1.0 / (1.0 - net_delta)
            } else {
                1.0 + net_delta
            }
        };
        let atk_mult = 1.0; // 双攻条件通道已并入 physicalAttack / magicAttack 合并键
        let phys_atk_delta = stat_net_delta(phys_atk_stacks, &["physicalAttack", "attack"]);
        let magic_atk_delta = stat_net_delta(magic_atk_stacks, &["magicAttack", "attack"]);
        let phys_atk_mult = multiplier_from_delta(phys_atk_delta);
        let magic_atk_mult = multiplier_from_delta(magic_atk_delta);
        spd_mult += conditional_stat_bonus("speed");
        let def_mult = 1.0; // 双防条件通道已并入 physicalDefense / magicDefense 合并键
        let phys_def_delta = stat_net_delta(phys_def_stacks, &["physicalDefense", "defense"]);
        let magic_def_delta = stat_net_delta(magic_def_stacks, &["magicDefense", "defense"]);
        let phys_def_mult = multiplier_from_delta(phys_def_delta);
        let magic_def_mult = multiplier_from_delta(magic_def_delta);

        // 速度固定值通道 1（"契约的形状"咕噜球：绝缘球 +50 / 淘沙球对手 -40；无该标记时为 0）
        let speed_flat = self.trait_buffs.get("契约的形状-speedFlat").copied().unwrap_or(0);
        // 速度固定值通道 2（特性增益，对齐 Dart _traitBuffSpeedFlatDelta：
        // 预警/先知/哨兵 +50/层、变形活画 +5/层；换人清除，不可被"清除增益"清除）
        // + 烈冰钻_速度（ADR-304，+75/层，圣冠布鲁斯：敌方携带总能耗>15，分发器刷新）
        let trait_speed_flat: i64 = self
            .trait_buffs
            .iter()
            .map(|(k, &v)| match k.as_str() {
                "预警" | "先知" | "哨兵" => (self.parameter_rules().param_i32(460, 50) as i64) * v as i64,
                "变形活画" => (self.parameter_rules().param_i32(850, 5) as i64) * v as i64,
                "烈冰钻_速度" => (self.parameter_rules().param_i32(847, 75) as i64) * v as i64,
                _ => 0,
            })
            .sum();
        // 速度 = 基础 × 百分比（条件被动 'speed' 通道）+ 固定值通道合计。
        // 对齐 Dart L3362-3365：`(speed × traitSpdMult + traitSpdFlat + statSpdFlat)
        // .clamp(1, 1<<31).toInt()`——先乘后加、整体截断、clamp ≥1 防除零。
        let speed_value = ((base.speed as f64 * spd_mult)
            + (speed_flat as i64 + trait_speed_flat + speed_stage_flat) as f64)
            .trunc()
            .max(1.0) as i32;
        EffectiveStatParts {
            base,
            attack_mult: atk_mult,
            physical_attack_mult: phys_atk_mult,
            magic_attack_mult: magic_atk_mult,
            defense_mult: def_mult,
            physical_defense_mult: phys_def_mult,
            magic_defense_mult: magic_def_mult,
            physical_attack_delta: phys_atk_delta,
            magic_attack_delta: magic_atk_delta,
            physical_defense_delta: phys_def_delta,
            magic_defense_delta: magic_def_delta,
            speed: speed_value,
        }
    }

    /// 有效属性（取整整数口径）：速度 / 展示 / 条件判断用。攻击 / 魔攻 / 物防 / 魔防 =
    /// 「基数 × 通道倍率」取整（clamp ≥1）——与原实现逐位一致。
    pub fn effective_stats(
        &self,
        conditional_stat_bonus: &dyn Fn(&str) -> f64,
    ) -> damage_core::PetStats {
        use damage_core::PetStats;
        let p = self.effective_stat_parts(conditional_stat_bonus);
        // 聚合倍率：双攻/双防条件通道已并入单侧通道净加法合并，clamp ≥1 防除零
        let clamp_pos = |v: f64| v.max(1.0).round() as i32;
        PetStats::new(
            self.max_hp,
            clamp_pos(p.base.attack as f64 * p.attack_mult * p.physical_attack_mult),
            clamp_pos(p.base.magic_attack as f64 * p.attack_mult * p.magic_attack_mult),
            clamp_pos(p.base.defense as f64 * p.defense_mult * p.physical_defense_mult),
            clamp_pos(p.base.magic_defense as f64 * p.defense_mult * p.magic_defense_mult),
            p.speed,
        )
    }

    /// ADR-571 D32：条件类技能（鸣沙陷阱/闪击）比较双方有效属性时，负向能力等级
    /// 按**线性** `base × (1 + 0.1×层数)` 计入（而非伤害乘区的倒数口径）。
    ///
    /// 证据：257586 T18 鸣沙陷阱 攻击方 406 物防 183×1.6(渗透+12层)=292，
    /// 守方 3 物防 175 带 20010070:8（物防 -8 层）→ 线性 175×0.2=35，差 257
    /// → 档位 +130 → 威力 190 → 伤害 1450 与观测精确；倒数口径得 97，差 195
    /// → 档位 +110 → 威力 170 → 引擎 1297 偏差。伤害公式本身仍走
    /// `effective_damage_base` + rank_modifier（不受此方法影响）。
    pub fn effective_stats_linear_negative(
        &self,
        conditional_stat_bonus: &dyn Fn(&str) -> f64,
    ) -> damage_core::PetStats {
        use damage_core::PetStats;
        let p = self.effective_stat_parts_mode(conditional_stat_bonus, true);
        let clamp_pos = |v: f64| v.max(1.0).round() as i32;
        PetStats::new(
            self.max_hp,
            clamp_pos(p.base.attack as f64 * p.attack_mult * p.physical_attack_mult),
            clamp_pos(p.base.magic_attack as f64 * p.attack_mult * p.magic_attack_mult),
            clamp_pos(p.base.defense as f64 * p.defense_mult * p.physical_defense_mult),
            clamp_pos(p.base.magic_defense as f64 * p.defense_mult * p.magic_defense_mult),
            p.speed,
        )
    }

    /// 伤害入口用（DBT-ENGINE-052）：返回**未乘倍率**的整数面板 + 四通道倍率。
    ///
    /// 游戏把能力等级 / 条件加成倍率当作**不取整**修饰符乘进伤害公式：语料对账里
    /// 「等级作 k0 不取整修饰符」vs「取整成整数属性」两变体预测不同的 119 / 1,521 行
    /// （7.8%）中「只有不取整命中」:「只有取整命中」= 66 : 0。调用方把返回的 `base`
    /// （hp = max_hp；攻 / 魔攻 / 防 / 魔防 = 未乘倍率的面板且 ≥1；speed = 有效速度，伤害公式不消费）
    /// 直接喂 `damage_core::calculate_damage`，并把对应通道倍率之比放进
    /// `BattleContext.attack_defense_rank_modifier`（攻方倍率 ÷ 守方倍率），与
    /// `effective_stats` 取整口径并存（速度 / 展示 / 条件判断仍用后者）。
    pub fn effective_damage_base(
        &self,
        conditional_stat_bonus: &dyn Fn(&str) -> f64,
    ) -> (damage_core::PetStats, EffectiveDamageMultipliers) {
        use damage_core::PetStats;
        let p = self.effective_stat_parts(conditional_stat_bonus);
        let base = PetStats::new(
            self.max_hp,
            p.base.attack.max(1),
            p.base.magic_attack.max(1),
            p.base.defense.max(1),
            p.base.magic_defense.max(1),
            p.speed,
        );
        let split = |delta: f64| -> (f64, f64) {
            if delta >= 0.0 { (delta, 0.0) } else { (0.0, -delta) }
        };
        let (phys_atk_inc, phys_atk_dec) = split(p.physical_attack_delta);
        let (magic_atk_inc, magic_atk_dec) = split(p.magic_attack_delta);
        let (phys_def_inc, phys_def_dec) = split(p.physical_defense_delta);
        let (magic_def_inc, magic_def_dec) = split(p.magic_defense_delta);
        let mult = EffectiveDamageMultipliers {
            attack: p.attack_mult * p.physical_attack_mult,
            magic_attack: p.attack_mult * p.magic_attack_mult,
            defense: p.defense_mult * p.physical_defense_mult,
            magic_defense: p.defense_mult * p.magic_defense_mult,
            attack_increase: phys_atk_inc,
            attack_decrease: phys_atk_dec,
            magic_attack_increase: magic_atk_inc,
            magic_attack_decrease: magic_atk_dec,
            defense_increase: phys_def_inc,
            defense_decrease: phys_def_dec,
            magic_defense_increase: magic_def_inc,
            magic_defense_decrease: magic_def_dec,
        };
        (base, mult)
    }

    /// 查询特性吸血率（trait_buffs 标记聚合，对齐 Dart lifeStealRate）。
    ///
    /// 当前支持的吸血来源：
    /// - "渴求"：每层 50% 吸血（onSwitchIn 写入 traitBuffs['渴求']=1）
    /// - "贪得无厌"：每层 50% 吸血（onSwitchIn 写入 traitBuffs['贪得无厌']=1）
    /// - "契约的形状-暗星球"：30% 吸血（整数百分比，暗星球/棱镜减半 15%）
    /// - 能力等级 buff 通道的吸血（[BuffType::Vampirism] / [PositiveBuffType::Vampirism]）：
    ///   每层 +10%，如「稀兽花宝-恶血脉」（5 层 = 50%）、"贪婪"/"等价交换"类技能
    ///   （对齐 Dart lifeStealRate 第 2 来源 `_buffLifeStealRate`）。
    ///
    /// 引擎在技能伤害结算后按此倍率回复生命；"贪得无厌"通过
    /// [Trait::on_healed] 将溢出回复转化为物攻加成（段间实时生效）。
    pub fn life_steal_rate(&self) -> f64 {
        let mut rate = 0.0;
        if let Some(&stacks) = self.trait_buffs.get("渴求") {
            rate += self.parameter_rules().param_f64(248, 0.5) * stacks as f64;
        }
        if let Some(&stacks) = self.trait_buffs.get("贪得无厌") {
            rate += self.parameter_rules().param_f64(256, 0.5) * stacks as f64;
        }
        if let Some(&percent) = self.trait_buffs.get("契约的形状-暗星球") {
            rate += percent as f64 / 100.0;
        }
        // 「贪婪」类技能通道(每层 10%;贪婪 = 10 层 = 100%)
        // 2026-09-24 修复:此前「贪婪」键无任何消费方,效果从未生效(CORR-BATTLE-011)
        if let Some(&stacks) = self.trait_buffs.get("贪婪") {
            rate += self.parameter_rules().param_f64(253, 0.10) * stacks as f64;
        }
        // 能力等级 buff 通道（buffs + 常驻增/减益三表，与 effective_stats 同遍历口径）
        for (key, entry) in self
            .buffs
            .iter()
            .chain(self.permanent_buffs.iter())
            .chain(self.permanent_debuffs.iter())
        {
            if matches!(
                key,
                BuffKey::Typed { buff_type: BuffType::Vampirism, .. }
                    | BuffKey::Positive { positive_type: PositiveBuffType::Vampirism, .. }
            ) {
                rate += self.parameter_rules().param_f64(254, 0.10) * entry.stacks as f64;
            }
        }
        rate
    }

    /// 冻结死亡线（CORR-BATTLE-011 补充语义）：冻结 N 层 = 死亡线抬升至
    /// maxHP × N × 5%，**HP 低于线即直接阵亡**（两检查点：获得冻结时 /
    /// 被攻击技能打到线下）；等效扣除 N×5% 有效血池。10 层 = 线 50%。
    pub fn freeze_death_floor(&self) -> i32 {
        let stacks: i32 = self
            .status_effects
            .iter()
            .filter(|s| s.r#type == crate::models::status_effect::StatusType::Freeze)
            .map(|s| s.stacks)
            .sum();
        self.parameter_rules().freeze_line(self.max_hp, stacks)
    }

    /// buff 类固定威力加成（对齐 Dart powerFlatDelta）。
    ///
    /// 来源：`persistent_power_bonuses` 中与技能名关联的固定威力加成。
    pub fn power_flat_delta(&self, skill: &BattleSkillSpec) -> i32 {
        self.persistent_power_bonuses
            .get(&skill.name)
            .copied()
            .unwrap_or(0)
    }

    /// 能力等级「威力」buff 的固定值加成（对齐 Dart `powerFlatDelta(skill)` 第二来源
    /// `_buffPowerFlatDelta`）。
    ///
    /// 聚合 buffs + permanent_buffs + permanent_debuffs 三表：
    /// - `Typed { Power }`：每层 +10 威力（有符号；`halved` 时减半——棱镜球）
    /// - `Positive { PowerUp }`：每层 +10 威力（如「稀兽花宝-普通血脉」4 层 = +40）
    /// - `Negative { PowerDown }`：每层 -10 威力（如"力量吞噬"）
    ///
    /// 消费点：技能伤害结算的 `totalFixedPower`（[crate::engine::skill_phase_resolver]）。
    pub fn buff_power_flat_delta(&self) -> i32 {
        let mut total = 0;
        for (key, entry) in self
            .buffs
            .iter()
            .chain(self.permanent_buffs.iter())
            .chain(self.permanent_debuffs.iter())
        {
            let per_stack = self.parameter_rules().param_i32(845, 10) * entry.stacks;
            total += match key {
                BuffKey::Typed { buff_type: BuffType::Power, halved, .. } => {
                    if *halved { per_stack / self.parameter_rules().param_i32(856, 2) } else { per_stack }
                }
                BuffKey::Positive { positive_type: PositiveBuffType::PowerUp, halved, .. } => {
                    if *halved { per_stack / self.parameter_rules().param_i32(856, 2) } else { per_stack }
                }
                BuffKey::Negative { negative_type: super::buff::NegativeBuffType::PowerDown, .. } => {
                    // 减益条目的 stacks 本身为负（apply_buff 有符号叠加），
                    // 保证「-10/层」语义不因符号二次翻转。
                    per_stack
                }
                _ => 0,
            };
        }
        total
    }

    /// 能力等级/常驻增益中的**技能威力百分比**（对齐 Dart `_buffPowerPercentDelta`）。
    ///
    /// 聚合 buffs + permanent_buffs + permanent_debuffs 三表：
    /// - `Positive { PowerUpPercent, per_stack_value, element_type }`：
    ///   `per_stack_value × stacks / 100`，[element_type] 非空时仅对同系别技能生效
    ///   （None = 全技能）。
    ///
    /// 消费点：技能伤害结算的 `powerPercentDelta`（[crate::engine::skill_phase_resolver]）。
    /// 官方文本用例：「放晴」光系技能威力永久+50%（5 层 × 10%）。
    ///
    /// **协议快照去重**（ADR-561 续修）：同一 `(系别, 每层百分比)` 的
    /// `PowerUpPercent` 既可能由引擎技能效果写入（放晴/点亮 source=None），又由
    /// 协议快照 `20230900` 写入（source=Some("protocol")）；两者描述同一份游戏
    /// 增益，相加会双计（实测 389162 虹光冲击 300 vs 观测 224）。同组同时存在
    /// 时取两来源合计的较大值（协议滞后时保住引擎已累计值），不叠加。
    pub fn buff_power_percent_delta(&self, skill: &BattleSkillSpec) -> f64 {
        let mut by_source: HashMap<(&str, i32), (f64, f64)> = HashMap::new();
        for (key, entry) in self
            .buffs
            .iter()
            .chain(self.permanent_buffs.iter())
            .chain(self.permanent_debuffs.iter())
        {
            if let BuffKey::Positive {
                positive_type: PositiveBuffType::PowerUpPercent,
                per_stack_value,
                element_type,
                source,
                ..
            } = key
            {
                if let Some(element) = element_type {
                    if element != &skill.r#type {
                        continue;
                    }
                }
                let group = (element_type.as_deref().unwrap_or(""), *per_stack_value);
                let bucket = by_source.entry(group).or_insert((0.0, 0.0));
                let value = (*per_stack_value * entry.stacks) as f64 / 100.0;
                if source.as_deref() == Some("protocol") {
                    bucket.0 += value;
                } else {
                    bucket.1 += value;
                }
            }
        }
        by_source
            .values()
            .map(|(protocol, engine)| {
                if *protocol > 0.0 && *engine > 0.0 {
                    protocol.max(*engine)
                } else {
                    protocol + engine
                }
            })
            .sum()
    }

    /// **增益层数**（官方术语 `desc_1012` 单点口径）。
    ///
    /// 官方定义：「增加属性、技能威力、连击数，以及降低能耗、吸血、过载等效果。
    /// （不包括类型为"印记"、"特性"、"其他"的效果）」
    ///
    /// **「特性增益」不算「增益 buff」**（用户 2026-11-10 裁定）：
    /// 特性自己给的数值（专注力/爆燃/蓄电池/渴求…，以及变形活画的**增伤部分**）
    /// 是**特性增益**——不是 buff，**不进本函数**；只有真实下发的 buff 才计层。
    ///
    /// 引擎通道映射（每条都有生产写入方，禁止写"表里有、没人写"的死通道）：
    /// - `buffs` / `permanent_buffs` 的**正向**条目层数：能力等级（物攻/魔攻/物防/魔防/速度）、
    ///   技能威力（`Power` / `PowerUp`）、吸血（`Vampirism`）——由 `apply_buff` 与特性
    ///   通用增益通道写入；
    /// - `trait_buffs["hitCount"]` 正向层数：**连击数**（热身运动 +3 / 暴风眼 / 袭兽花宝…；
    ///   协议 20450010 `buff_type=3`）；
    /// - `trait_buffs["hitCountDouble"]` 层数：连击翻倍（暴风眼；协议 20450031 亦为增益类）；
    /// - `trait_buffs["costReduction"]` 正向层数：**降低能耗**（折射 / 赤子之心 / 水血脉…）；
    /// - `trait_buffs["变形活画"]` 层数：变形活画的速度部分是**普通增益 buff**（用户
    ///   2026-11-10 裁定；协议 buff `20630080`「变形活画」`buff_type=3`，
    ///   `trait_sources(200243) → 20630080`），**层数 = N**（与其他 buff 同构：每层 +5 速度，
    ///   每回合按敌方当时增益层数**重新赋值**、回合末清除、可被「清除增益」驱散）。
    ///
    /// **不计入**（各自原因，禁止"看起来像"就加）：
    /// - 负向条目（`BuffPolarity::Negative` / 负层数）= **减益**，不是增益；
    /// - 异常状态（毒/灼烧/冻结/寄生/眩晕）与印记（`moe_stacks` / `mark` / 队伍印记）= 印记/其他；
    /// - **特性私有累积层数**（专注力/爆燃/蓄电池/渴求…）= 特性增益，不是 buff
    ///   （2026-11-10 用户裁定；协议里同名 `buff_type=3` 条目**不代表**它是增益 buff，
    ///   以用户裁定为准，见 DBT-ENGINE-045）；
    /// - 变形活画的**增伤部分**同样是特性增益（不产生 buff 条目、不计层）；
    /// - 内部标记（`_` 前缀 / `*_已触发` / `nextSkillCostDelta` 等瞬态指令）。
    ///
    /// 消费方：[`crate::abilities::traits::bian_xing_huo_hua_trait`]（威力 +10%/层、速度 +5/层）。
    pub fn gain_layer_stacks(&self) -> i32 {
        self.gain_layer_stacks_base() + self.gain_layer_stacks_trait_speed()
    }

    /// 增益层数中**不含变形活画速度 buff** 的部分（基础增益层）。
    ///
    /// 单独拆出供特性速度通道使用：速度层由「敌方基础层」推导，若再把自己/对方的
    /// 速度层算回输入会形成自引用（ADR-339 D2）。`gain_layer_stacks()` = 本函数 + 速度层。
    pub fn gain_layer_stacks_base(&self) -> i32 {
        let buff_layers: i32 = self
            .buffs
            .iter()
            .chain(self.permanent_buffs.iter())
            .filter(|(_, entry)| {
                entry.stacks > 0 && !matches!(entry.polarity, BuffPolarity::Negative)
            })
            .map(|(_, entry)| entry.stacks)
            .sum();
        let positive = |key: &str| self.trait_buffs.get(key).copied().unwrap_or(0).max(0);
        buff_layers
            + positive("hitCount")
            + positive("hitCountDouble")
            + positive("costReduction")
    }

    /// 变形活画速度增益层数（协议 `20630080`，`buff_type=3` 普通增益；每层 +5 速度）。
    pub fn gain_layer_stacks_trait_speed(&self) -> i32 {
        self.trait_buffs.get("变形活画").copied().unwrap_or(0).max(0)
    }

    /// skillOverrides 永久威力变化（对齐 Dart skillPowerDelta）。
    ///
    /// 来源：`skill_overrides` 中与技能名关联的 [SkillOverride::power_delta]。
    pub fn skill_power_delta(&self, skill: &BattleSkillSpec) -> i32 {
        self.skill_overrides
            .get(&skill.name)
            .map(|o| o.power_delta)
            .unwrap_or(0)
    }

    /// 基础威力倍率（对齐 Dart skillPowerMultiplier）。
    ///
    /// 来源：`skill_overrides` 中与技能名关联的 [SkillOverride::power_multiplier]，
    /// 默认 1.0（无倍率）。
    pub fn skill_power_multiplier(&self, skill: &BattleSkillSpec) -> f64 {
        self.skill_overrides
            .get(&skill.name)
            .map(|o| o.power_multiplier)
            .unwrap_or(1.0)
    }

    /// **技能面被整面重写后，号位序怎么处理**（2026-11-13 局7 P1-3 · 纯函数，FFI/WASM 共用）。
    ///
    /// 背景：`skill_slot_order` 是**相对携带面内部下标**的置换。旧实现在 `set_carried_skills`
    /// 里只按长度 `retain` + 补齐 —— 集合换了但长度不变时，旧排列被原样继承，
    /// 用户看到「明明没有任何传动，技能位置却变了」（实机反馈）。
    ///
    /// 规则（结构事实，非启发式）：
    /// - **名字序列变化**（顺序或成员任意不同）⇒ 旧置换不再有意义，复位自然序 `0..n`；
    /// - **完全一致** ⇒ 保留旧序（只做长度防御性对齐，正常不触发）。
    pub fn rebuilt_slot_order(
        prev_order: &[i32],
        before_names: &[String],
        after_len: usize,
        after_names: &[String],
    ) -> Vec<i32> {
        let changed = before_names.len() != after_names.len()
            || before_names
                .iter()
                .zip(after_names.iter())
                .any(|(a, b)| a != b);
        if changed {
            return (0..after_len as i32).collect();
        }
        let mut order: Vec<i32> = prev_order
            .iter()
            .copied()
            .filter(|i| (*i >= 0) && ((*i as usize) < after_len))
            .collect();
        for idx in order.len()..after_len {
            order.push(idx as i32);
        }
        order
    }

    /// 运行时技能列表 = 携带技能 + 额外技能（对齐 Dart `runtimeSkills`）。
    ///
    /// 分层（2026-09-21 补全 extra_skills 段）：
    /// 1. 携带技能：`carried_skills_override`（过山车 / 隐藏条款覆写）→ `spec.skills` 兜底；
    /// 2. 额外技能：`extra_skills`——**首个是引擎内建的通用技能「聚能」**
    ///    （见 [`crate::models::common_skill`]），其后是「夺目 / 多人宿舍」等授予的候选技能。
    ///
    /// **索引空间**：携带技能 0..n（通常 4），聚能 = n，授予技能 = n+1..。
    /// 客户端状态导出（FFI / WASM 的 `skills` 数组）与合法动作枚举均按此索引空间对齐
    /// （`SkillPhaseResolver::resolve_skill_at` 同源）。
    ///
    /// 仍由调用方处理的叠加（与 Dart 的差异，均为槽位级覆写而非列表级）：
    /// `skill_slot_order` 重排 / `qiao_bian_morphs`（巧变，经 `resolve_skill_at` 消费）。
    /// `permanent_skill_replacements` 与 `skill_morphs` **已在本方法内叠加**（下文）。
    pub fn runtime_skills(&self) -> Vec<BattleSkillSpec> {
        let mut skills = self
            .carried_skills_override
            .clone()
            .unwrap_or_else(|| self.spec.skills.clone());
        // 整场技能替换（身份键,2026-09-25）：按技能名匹配 → 随技能身份走,
        // 不随槽位/传动漂移（DBT-ENGINE-016 透镜实验暗分支）。
        // 仅作用于携带技能段;额外技能（聚能 / 授予技能）不参与替换。
        if !self.permanent_skill_name_replacements.is_empty() {
            for s in skills.iter_mut() {
                if let Some(replaced) = self.permanent_skill_name_replacements.get(&s.name) {
                    *s = replaced.clone();
                }
            }
        }
        // **本回合槽位变形**（复写/取念/借用，CORR-BATTLE-056 / ADR-294 AD-1）：
        // 抽到的技能替换该槽 ⇒ 槽位真值 = 本回合这一格实际能用的技能。
        // 修复前只写不读（`resolve_skill_at` 无该分支、本方法也不叠加）⇒
        // 复写永远占格、抽到的技能从不生效（群内报障「复写抽不到技能」的根因之一）。
        self.apply_skill_morphs(&mut skills);
        skills.extend(self.extra_skills.iter().cloned());
        skills
    }

    /// 把本回合 `skill_morphs`（槽位下标 → 抽到的技能）叠加到**携带技能段**。
    ///
    /// 单一实现（L2-011）：owned/借用两版 `runtime_skills*` 共用同一槽位键语义；
    /// 越界下标（旧快照/数据异常）跳过，不 panic。
    fn apply_skill_morphs(&self, skills: &mut [BattleSkillSpec]) {
        let Some(morphs) = self.skill_morphs.as_ref() else {
            return;
        };
        for (slot, morphed) in morphs {
            if let Ok(idx) = usize::try_from(*slot) {
                if let Some(cell) = skills.get_mut(idx) {
                    *cell = morphed.clone();
                }
            }
        }
    }

    /// 该槽本回合是否处于变形态；返回**变形前**的技能名（复写/取念/借用）。
    ///
    /// 展示层据此打「变形」角标、播放切牌动效（ADR-294 AD-2）。
    pub fn skill_morph_source(&self, slot: usize) -> Option<&str> {
        let morphs = self.skill_morphs.as_ref()?;
        morphs.get(&(slot as i32))?;
        let base: &[BattleSkillSpec] = match &self.carried_skills_override {
            Some(v) => v,
            None => &self.spec.skills,
        };
        base.get(slot).map(|s| s.name.as_str())
    }

    /// 技能面是否为真值面（ADR-263）。
    ///
    /// 决策层（军师 / 军师上下文 / 合法动作标注）必须先查本方法：`false` ⇒ 当前
    /// `runtime_skills()` 是推测（图鉴/使用率），**不得**据此出建议。
    pub fn skill_face_calibrated(&self) -> bool {
        self.skill_face_source.is_calibrated()
    }

    /// 技能面可信度迁移（真值写入 / 播种声明唯一入口）。
    pub fn set_skill_face_source(&mut self, source: SkillFaceSource) {
        self.skill_face_source = source;
    }

    /// 萌化可能只解除首领形态或已到链底。仅低于入场阶位时禁用专属。
    pub(crate) fn blocks_devolved_skill(&self, skill: &BattleSkillSpec) -> bool {
        let Some(stage) = self.evolution_stage_index else { return false };
        let start = self.spec.initial_evolution_index.or_else(|| {
            self.spec.devolution_chain.as_ref()?.len().checked_sub(1).map(|i| i as i32)
        });
        start.is_some_and(|i| stage < i) && skill.is_legendary_exclusive()
    }

    /// Slot overlays in execution order; resonance-only actions are handled by the engine.
    pub fn action_skill_ref(&self, index: usize) -> Option<&BattleSkillSpec> {
        let face = self.carried_skills_override.as_deref().unwrap_or(&self.spec.skills);
        let base = match face.get(index) {
            Some(s) => self.permanent_skill_name_replacements.get(&s.name).unwrap_or(s),
            None => self.extra_skills.get(index - face.len())?,
        };
        let slot = index as i32;
        Some(self.skill_replacements.as_ref().and_then(|m| m.get(&slot))
            .or_else(|| self.skill_morphs.as_ref().and_then(|m| m.get(&slot)))
            .or_else(|| self.qiao_bian_morphs.as_ref().and_then(|m| m.get(&slot)))
            .unwrap_or(base))
    }

    /// [Self::runtime_skills] 的借用形态（ADR-224 P2 编码热路径）：同语义
    /// （整场名替换按引用解析 + 额外技能），**不深克隆**——runtime_skills 每次
    /// 调用克隆全部技能（含 String 名），编码器一次 encode 最多调 ~24 次。
    /// 只读消费方专用；需要持有/修改的调用方仍用 owned 版本。
    pub fn runtime_skills_refs(&self) -> Vec<&BattleSkillSpec> {
        let mut skills: Vec<&BattleSkillSpec> = match &self.carried_skills_override {
            Some(v) => v.iter().collect(),
            None => self.spec.skills.iter().collect(),
        };
        if !self.permanent_skill_name_replacements.is_empty() {
            for s in skills.iter_mut() {
                if let Some(replaced) = self.permanent_skill_name_replacements.get(&s.name) {
                    *s = replaced;
                }
            }
        }
        // 本回合槽位变形（与 owned 版同语义）：直接借用 `skill_morphs` 内的值，
        // 保持「不深克隆」契约（ADR-224 P2 编码热路径）。
        if let Some(morphs) = self.skill_morphs.as_ref() {
            for (slot, morphed) in morphs {
                if let Ok(idx) = usize::try_from(*slot) {
                    if let Some(cell) = skills.get_mut(idx) {
                        *cell = morphed;
                    }
                }
            }
        }
        skills.extend(self.extra_skills.iter());
        skills
    }

    /// 携带技能（不含通用技能与授予技能）——传动 / 槽位位置规则 / 覆写回写
    /// 使用的「已装备技能」子集（保持 `spec.skills` 的槽位语义）。
    pub fn carried_skills(&self) -> Vec<BattleSkillSpec> {
        self.carried_skills_override
            .clone()
            .unwrap_or_else(|| self.spec.skills.clone())
    }

    /// 「夺目 / 多人宿舍」等特性**授予**的额外技能（排除内建通用技能「聚能」）。
    ///
    /// `extra_skills` 自 2026-09-21 起首位恒为聚能，故凡以「extra_skills 非空」
    /// 判断「是否有待重选的授予技能」的地方，一律改用本方法
    /// （否则判断恒真，会把普通回合误判为技能重选暂停）。
    pub fn granted_extra_skills(&self) -> Vec<BattleSkillSpec> {
        self.extra_skills
            .iter()
            .filter(|s| !s.is_common)
            .cloned()
            .collect()
    }

    /// 是否存在待重选的授予技能（等价于 `granted_extra_skills()` 非空）。
    pub fn has_granted_extra_skills(&self) -> bool {
        self.extra_skills.iter().any(|s| !s.is_common)
    }

    pub fn water_wing_discount(&self) -> i32 {
        self.trait_buffs.get("水翼推进")
            .or_else(|| self.trait_buffs.get("水翼飞升"))
            .copied().unwrap_or(0).clamp(0, self.parameter_rules().param_i32(860, 99))
    }

    /// **携带**技能里的 0 能耗数量（「贮藏」消费；单源实现，L1-016）。
    ///
    /// 2026-10-31 用户实机口径：贮藏 = 自己双攻 +50%，**每携带 1 个 0 能耗技能额外 +50%**
    /// （携带 4 技、贮藏本身 2 能耗、其余 3 个 0 能耗 ⇒ 合计 +200%）；「聚能」是引擎通用
    /// 动作（`extra_skills` 首位，固定 0 能耗）**不计入携带面**。
    ///
    /// 为什么只数前 4 槽：桌面侧 `spec.skills` 可能带「进化新增 / 图鉴学习面」追加项
    /// （F-110/F-146 播种最多 7 条；协议携带面回写固定落槽 0..3），而聚能/授予技的合法
    /// 容器是 `extra_skills`（见 `common_skill` 模块头「spec.skills 恒 4 条」）。
    /// 故「携带」= 前 4 槽；追加项不得放大贮藏收益。
    /// 走 [`Self::carried_skills`]（`carried_skills_override` 优先 = 过山车/隐藏条款覆写），
    /// 与传动/槽位规则的「已装备」口径同源。
    pub fn carried_zero_cost_skill_count(&self) -> i32 {
        let discount = self.water_wing_discount();
        self.carried_skills()
            .iter()
            .take(4)
            .filter(|s| s.energy_cost <= discount)
            .count() as i32
    }

    /// 获得能量（不超过 energy_cap）。
    ///
    /// 入梦中心点扣减：若本精灵存在"下回合能量回复减少量"
    /// （[Self::next_turn_energy_recovery_delta]，默认 0），所有能量回复入口
    /// （技能即时回复 / 聚能 / 光合印记等均汇聚到本方法）统一扣减，最小到 0。
    pub fn gain_energy(&mut self, amount: i32) {
        if amount <= 0 {
            return;
        }
        let effective = (amount - self.next_turn_energy_recovery_delta).max(0);
        self.energy = (self.energy + effective).min(self.energy_cap);
    }

    /// 失去能量（不低于 0）。
    pub fn lose_energy(&mut self, amount: i32) -> i32 {
        if amount <= 0 {
            return 0;
        }
        let before = self.energy;
        self.energy = if self.energy > amount { self.energy - amount } else { 0 };
        let actual = before - self.energy;
        // 整点报时等特性按「累计消耗能量」查询（BattleState.total_energy_spent），
        // 该累计由引擎各损耗点调用本方法后自行累加实际扣除量。
        actual
    }

    /// 查询指定状态效果的层数（无则 0）。
    pub fn status_stacks(&self, status_type: StatusType) -> i32 {
        self.status_effects
            .iter()
            .find(|s| s.r#type == status_type)
            .map(|s| s.stacks)
            .unwrap_or(0)
    }

    /// 施加指定状态效果（累加层数）。返回 `false` = 命中属性免疫被拦截。
    ///
    /// 属性免疫（CORR-BATTLE-003 官方文本「（X系精灵免疫此效果）」；对齐 Dart
    /// `PetBattleState._isImmuneByType`，2026-09-24 CORR-BATTLE-012 接线）：
    /// 毒系免疫中毒 / 火系免疫灼烧 / 冰系免疫冻结 / 草系免疫寄生；
    /// 眩晕/麻痹无属性免疫。按当前 `spec.types` 判定（Rust 萌化退化不切换
    /// types，与 Dart effectiveTypes 的差异属既有口径，不在此扩散）。
    pub fn add_status(&mut self, status_type: StatusType, stacks: i32) -> bool {
        if stacks <= 0 {
            return true;
        }
        if self.is_immune_to_status(status_type) {
            return false;
        }
        if let Some(existing) = self.status_effects.iter_mut().find(|s| s.r#type == status_type) {
            existing.stacks += stacks;
        } else {
            self.status_effects.push(StatusEffect {
                r#type: status_type,
                stacks,
                parasited_by: None,
            });
        }
        true
    }

    /// 扣减指定状态层数（消耗型效果用，如「蚀刻」中毒→中毒印记）。
    ///
    /// 返回实际扣减层数；扣减后层数归零则移除该状态条目。
    /// 与 [Self::add_status] 对称：施加走免疫拦截，扣减不受免疫影响。
    pub fn consume_status_stacks(&mut self, status_type: StatusType, stacks: i32) -> i32 {
        if stacks <= 0 {
            return 0;
        }
        let Some(idx) = self
            .status_effects
            .iter()
            .position(|s| s.r#type == status_type)
        else {
            return 0;
        };
        let consumed = self.status_effects[idx].stacks.min(stacks);
        self.status_effects[idx].stacks -= consumed;
        if self.status_effects[idx].stacks <= 0 {
            self.status_effects.remove(idx);
        }
        consumed
    }

    /// 免疫判定（属性免疫 CORR-BATTLE-012 接线 + 特性赋予免疫 CORR-BATTLE-021 接线）。
    ///
    /// 两层：①特性/入场继承赋予的免疫标记（`immune_statuses`，吉利丁片→冻结 /
    /// 茶多酚→寄生 / 梅拉德反应→灼烧，2026-10-17 前该字段只写不读、免疫空转，本次接线）；
    /// ②属性免疫（对齐 Dart `_isImmuneByType`）：毒系免疫中毒 / 火系免疫灼烧 /
    /// 冰系免疫冻结 / 草系免疫寄生；眩晕/麻痹无属性免疫。
    /// **免疫只拦新施加、不清除已附加层数**（2026-10-17 用户口径：免疫≠清除，
    /// 早期版本「获得免疫即清存量」行为已废弃，禁止回退）。
    pub fn is_immune_to_status(&self, status_type: StatusType) -> bool {
        if self.immune_statuses.contains(&status_type) {
            return true;
        }
        let immune_type = match status_type {
            StatusType::Poison => "poison",
            StatusType::Burn => "fire",
            StatusType::Freeze => "ice",
            StatusType::Parasite => "grass",
            StatusType::Stun | StatusType::Paralysis => return false,
        };
        self.spec.types.iter().any(|t| t == immune_type)
    }

    /// 冻结死亡线检查（CORR-BATTLE-011 补充语义）：HP **低于**线
    /// （层数×5% maxHP）即直接阵亡（置 0 + fainted）。返回是否因越线阵亡。
    /// 三个检查点共用本方法：获得冻结时 / 被攻击技能伤害后 / 回合末冻毙；
    /// `<` 边界与官方文本「低于冻结比例，则力竭」一致（有意区别于 Dart `<=`）。
    pub fn check_freeze_death_line(&mut self) -> bool {
        let floor = self.freeze_death_floor();
        if floor > 0 && self.current_hp > 0 && self.current_hp < floor {
            self.current_hp = 0;
            self.fainted = true;
            return true;
        }
        false
    }

    /// 换人时清除的异常状态（CORR-BATTLE-012 补接，对齐 Dart `clearDebuffs`
    /// + 阶段7.1 存储路由 `_buffMapForKey`）：中毒/灼烧/寄生/麻痹随换人清除；
    /// **冻结/眩晕保留**（Dart 存 permanentDebuffs，换人不清、驱散技可清）。
    /// 队伍印记（MarkType）不受影响。调用方：主动换人下场 / 强制换人下场。
    pub fn clear_switch_clearable_statuses(&mut self) {
        self.induction_stacks = 0;
        self.status_effects
            .retain(|s| matches!(s.r#type, StatusType::Freeze | StatusType::Stun));
    }

    /// 驱散减益全清（洗礼 / 清洗 / 除厄 / 生日蛋糕共用，CORR-BATTLE-021）。
    ///
    /// 实际实现效果：①buffs 只保留正面极性条目（原有语义不变，Negative/
    /// Neutral/Permanent 极性一并移除）；②**清除全部异常状态**（status_effects
    /// 整表：中毒/灼烧/冻结/寄生/眩晕）——2026-10-17 用户裁定「洗礼可主动清除
    /// 冻结」，此前只清 buff 不清状态（Dart clearAllDebuffs 含状态的差异注记）
    /// 为缺口，本次补齐；③**萌化层数归零并回退形态**——2026-10-17 用户口径
    /// 「萌化也可以被洗礼清除」；ADR-148 起萌化会真实改写 spec/六维/maxHp，
    /// 只归零会让精灵卡在低阶形态，故同步 [`Self::restore_to_max_stage`]
    /// （内部按最高阶重算 maxHp；仅萌化层数 > 0 时触发，未退化时不动形态/上限）。
    pub fn keep_only_positive_buffs_and_clear_statuses(&mut self) {
        // 换牙信标（ADR-202 B1）：有实际减益/异常被清时置位
        // `trait_buffs["换牙_减益已驱散"]`，由换牙特性在回合末消费（一次性）。
        // 字符串与 `abilities/traits/huan_ya_trait.rs::DISPELLED_KEY` 互为锚点。
        // ADR-344（2026-11-14）：降级层（恶龙的奢望）**不再算减益**（官方把
        // `23032730` 的 buff_type 由 2 改为 3）⇒ 驱散不清降级、也不计入
        // 「有减益被驱散」标记（换牙等消费方随之不再被它触发）。
        let had_negative = self.buffs.values().any(|e| e.polarity == BuffPolarity::Negative)
            || !self.status_effects.is_empty() || self.switch_lock_turns > 0 || self.moe_stacks > 0 || self.induction_stacks > 0;
        self.induction_stacks = 0;
        self.switch_lock_turns = 0;
        self.buffs.retain(|_, e| e.polarity == BuffPolarity::Positive);
        self.status_effects.clear();
        if self.moe_stacks > 0 {
            self.moe_stacks = 0;
            self.restore_to_max_stage();
        }
        if had_negative {
            self.trait_buffs
                .insert("换牙_减益已驱散".to_string(), 1);
        }
    }

    /// 清除特性增益（换人时调用，对齐 Dart clearTraitBuffs）。
    ///
    /// 清除精灵绑定的一次性/回合级状态，新精灵不继承旧精灵的：
    /// - trait_buffs / buffs（能力等级）/ permanent 相关标记
    /// - 蓄力、迸发历史、技能冷却、技能覆写
    /// - 回合级减伤、脱离标记、免疫状态、激活标记
    ///
    /// [keep_trait_buff] 为 trait_buffs 条目的保留谓词（按条目名判定），
    /// 对齐 Dart `clearTraitBuffs(keepPredicate:)`：引擎传入
    /// [`crate::abilities::AbilityHooks::is_trait_buff_permanent`]，使「永久」类
    /// 累积特性（爆燃 / 蓄电池 / 超级电池 / 指挥家 / 三鼓作气 / 渗透 / 恶魔的晚宴）
    /// 的层数跨换人保留（L1-018 数值规则单一真相源，逐特性见各
    /// `Trait::is_permanent`）。
    ///
    /// 其余字段（buffs 能力等级 / 冷却 / 覆写 / 一次性标记）无条件清除，
    /// 与 Dart 无谓词分支一致。
    /// [keep_skill_overrides]：true = 同一只精灵返场（安可瞬时自换 / 分离式脱离下场）——
    /// 对齐 Dart `clearTraitBuffs(keepSkillOverrides: isInstantSelfSwitch)`：
    /// 保留 `skill_overrides` 与 `pending_skill_usage_bonus_next_turn` /
    /// `pending_extra_*`（"下回合"待消费的一次性字段不应被清除）。
    ///
    /// 注（2026-09-25 对齐修复）：`next_attack_*` 一族一次性字段**不在此清除**
    /// （Dart 活分支 keepPredicate 亦不含它们；官方文本「踏雷：携带的攻击技能
    /// **下回合**获得迸发效果」要求其在下场→返场周期内存活，由下次攻击消费）。
    pub fn clear_trait_buffs(
        &mut self,
        keep_trait_buff: &dyn Fn(&str) -> bool,
        keep_skill_overrides: bool,
    ) {
        // 2026-10-19（赤子之心「永久-2」）：permanentCostReduction 是永久键——
        // 不随换人/阵亡清除；其余 trait buff 按调用方谓词/瞬态语义处理。
        self.trait_buffs
            .retain(|key, _| matches!(key.as_str(), "permanentCostReduction" | "化茧" | "_不死鸟_已用")
                || crate::season6::leaders::persists(key) || keep_trait_buff(key));
        self.buffs.clear();
        // 冻结触发的能耗修正随换下场清零（ADR-108 P0-1：「能耗不存续」；
        // 冻结层数本身换人保留，见 clear_switch_clearable_statuses）
        self.freeze_energy_cost_delta_this_turn = 0;
        // 光合治愈持续回复随换下场清除（2026-09-15 用户口径：换下场即失效，
        // 即使再次上场也不恢复）
        self.photosynthesis_hot_turns = 0;
        // 机械变式减免随换人清空（对齐 Dart clearTraitBuffs）
        self.mechanical_variant_reduction.clear();
        // 技能冷却**不随换人清除**（用户 2026-09-25 口径：场下正常计时，
        // 由回合末 tick 递减；键为技能名，不随传动/槽位变化）
        // skill_overrides：普通换人清瞬态、**永久字段存续**；同一只精灵返场全保留
        // 2026-10-13 CORR-BATTLE-003 双查裁决（官方描述「每次使用其他草系技能后，
        // 本技能威力**永久**+60」= 语义真源）：power_delta / cost_delta 字段文档即
        // 「**永久**变化量」——此前整表 clear 把永久累积随换人抹掉（光能聚集攒层换人
        // 归零 ⇒ 伤害低于实际，用户实测反馈）。改：永久字段换人存续，瞬态字段
        //（应对减免/定时能耗/倍率）照旧清，空条目回收。
        // 2026-12-26 ADR-561 续修：hit_count_delta 同样存续——全部写入方（趁火打劫/
        // 叠势/乘胜追击/孢子爆散/聚盐/灵扰）官方文本均为「永久+X」，119706 厉毒修萝
        // 换下返场后 趁火打劫 应保留击败累计 +2（观测 5 段；旧清理压回 3 段）。
        if !keep_skill_overrides {
            for ov in self.skill_overrides.values_mut() {
                // 保留永久变化量三项；其余瞬态字段（倍率/应对减免/定时能耗/持续回合/
                // 附加状态/透射/入场待结/迅捷授予）复位。
                *ov = SkillOverride {
                    cost_delta: ov.cost_delta,
                    power_delta: ov.power_delta,
                    hit_count_delta: ov.hit_count_delta,
                    ..SkillOverride::new()
                };
            }
            self.skill_overrides.retain(|_, ov| {
                ov.cost_delta != 0 || ov.power_delta != 0 || ov.hit_count_delta != 0
            });
        }
        self.triggered_burst_skill_names.clear();
        // Morph discounts are slot-local, never written to a named override.
        self.vacant_qiao_slots = 0;
        self.qiao_bian_morphs = None;
        // 大冰球/大火球系别技能使用计数随下场清零（对齐 Dart clearTraitBuffs，
        // 审计矩阵#12：充能进度禁止跨离场延续）
        self.used_fire_skill_ids.clear();
        self.used_ice_skill_ids.clear();
        // 镜像反射复制生命周期随换人终结（对齐 Dart clearTraitBuffs；
        // 一次性轮转另有回合末通道，场下 pending 不得跨换人激活）
        self.skill_replacements = None;
        self.pending_skill_replacements = None;
        // 隐匿随离场解除（对齐 Dart clearTraitBuffs，审计矩阵#8）
        self.is_concealed = false;
        self.vacant_morph_slots = 0;
        self.skill_morphs = None;
        self.charging_skill_index = None;
        self.charged_enemy_power_accumulated = None;
        self.burst_entry_turn = -1;
        self.next_attack_power_multiplier = None;
        // next_attack_power_flat_bonus / next_attack_extra_burst / next_attack_cost_delta /
        // next_skill_cost_delta：**换人不清**（对齐 Dart 活分支 keepPredicate 的字段集；
        // 踏雷官方文本要求迸发复制效果存活至下回合攻击时消费——2026-09-25 对齐修复）
        self.incoming_damage_multiplier_this_turn = None;
        self.extra_transmission_this_turn = 0;
        self.extra_transmission_position = -1;
        self.pending_switch_out = false;
        self.pending_switch_out_is_emergency = false;
        // 下回合待消费的一次性字段：普通换人清除；同一只精灵返场保留
        //（对齐 Dart `if (!keepSkillOverrides) {...}` 守卫组）
        if !keep_skill_overrides {
            self.pending_skill_usage_bonus_next_turn = 0;
            self.pending_extra_skill_next_turn = None;
            self.pending_extra_cast_next_turn = false;
        }
        self.pending_an_ke_switch = false;
        self.retain_hp_this_turn = false;
        if self.current_hp > 0 {
            self.blood_guard_this_turn = false;
        }
        self.reduction_to_heal_this_turn = false;
        self.counter_damage_on_hit = None;
        self.next_skill_no_charge = false;
        self.pending_no_charge_next_skill = false;
        self.pending_priority_delta = 0;
        self.is_off_field = false;
        self.pending_return_this_turn = false;
        // 分离式标记随下场清除（对齐 Dart clearTraitBuffs 两分支同清；
        // 下场阶段执行后由 perform_detached_switch_out 重设 in 标记）
        self.pending_detached_switch_out = false;
        self.pending_detached_switch_in = false;
        self.stun_clear_eligible_this_turn = false;
        self.used_defense_last_turn = false;
        self.defense_override_next_turn = false;
        self.immune_statuses.clear();
        self.active_skill_marks.clear();
    }

    /// 清除默认增益减益（换人时调用，对齐 Dart clearDefaultBuffs）。
    ///
    /// buffs.clear() + resisted_since_last_reset = false。
    /// 永久增益（permanent_buffs / permanent_debuffs）保留（换人不消失）。
    /// 入梦能量回复减少量（生效值 + 待生效值）一并重置（新精灵不继承）。
    pub fn clear_default_buffs(&mut self) {
        self.buffs.clear();
        self.resisted_since_last_reset = false;
        self.next_turn_energy_recovery_delta = 0;
        self.pending_energy_recovery_delta_next_turn = 0;
    }

    /// 首领化（对齐 Dart transformToLeader 兼容路径）。
    ///
    /// 设置 is_leader_transformed = true，并将特性切换为首领形态特性
    /// （leader_trait_name）。Rust 端无退化链数据（devolution_chain），
    /// 无法做链式进化；此处实现首领血脉直接首领化的核心语义：
    /// - 特性切换为 leader_trait_name（若存在）
    /// - is_leader_transformed = true
    ///
    /// 返回是否成功首领化（has_leader_form 且未首领化）。
    pub fn transform_to_leader(&mut self) -> bool {
        self.transform_to_leader_with_direction(None)
    }

    /// 首领化（方向感知版）：分支进化按玩家所选方向应用对应首领形态。
    ///
    /// - `direction` = 玩家在进化方向弹窗所选索引；None = 直接首领化（单首领形态）。
    /// - 表现切换对齐 Dart `effectiveTraitName` / `_branchLeaderForm` getter：
    ///   优先取 `leader_form_infos[direction]` 的特性/名称/属性；
    ///   infos 为空时回退顶层 `leader_trait_name`（仅切特性，旧口径）。
    ///   此前快照方言未承载首领特性 ⇒ 本地对战首领化只翻标记不切特性（审计 P0-2）。
    pub fn transform_to_leader_with_direction(&mut self, direction: Option<usize>) -> bool {
        if self.is_leader_transformed || !self.spec.has_leader_form {
            return false;
        }
        // 有退化链时走新架构 evolveUp（链推进 + 最高位追踪 + 首领化）
        if self.spec.devolution_chain.is_some() && self.evolve_up() {
            return true;
        }
        self.apply_leader_form_info(direction)
    }

    // 首领化时迁移已有层数，避免重复计算速度或多发一次回合开始事件。
    fn inherit_warning(&mut self, was_warning: bool) {
        if was_warning && self.is_leader_transformed && self.spec.trait_name.as_deref() == Some("先知") {
            if let Some(n) = self.trait_buffs.remove("预警") {
                if n > 0 {
                    self.trait_buffs.insert("先知".to_owned(), n);
                }
            }
        }
    }

    /// 直接应用首领形态信息（标记/特性/名称/属性/种族值面板）；不走进化链、不触发钩子。
    fn apply_leader_form_info(&mut self, direction: Option<usize>) -> bool {
        let was_warning = self.spec.trait_name.as_deref() == Some("预警");
        self.is_leader_transformed = true;
        let form = {
            let infos = &self.spec.leader_form_infos;
            if infos.is_empty() {
                None
            } else {
                let idx = direction.unwrap_or(0).min(infos.len() - 1);
                Some(infos[idx].clone())
            }
        };
        let leader_base_stats = form.as_ref().and_then(|f| f.base_stats);
        if let Some(form) = form.as_ref() {
            if let Some(t) = &form.trait_name {
                self.spec.trait_name = Some(t.clone());
            }
            self.spec.name = form.name.clone();
            if !form.types.is_empty() {
                self.spec.types = form.types.clone();
            }
        } else if let Some(leader_trait) = self.spec.leader_trait_name.clone() {
            self.spec.trait_name = Some(leader_trait);
        }
        // 首领形态种族值面板：保留同个体/性格（PVP 培养同快照口径），只换 base 重算六维。
        if let Some(bs) = leader_base_stats {
            self.apply_leader_base_stats(&bs);
        }
        self.inherit_warning(was_warning);
        true
    }

    /// 首领形态种族值面板重算（首领化/协议观测首领化共用）。
    ///
    /// - 仅当首领形态种族值合法（各维 > 0）时替换 `spec.base_stats`（脏数据不进入
    ///   「base 已换、面板未换」混合态，后续战斗内等级变化仍按原 base 重算）；
    /// - 仅当 `spec.ivs`（公式个体）有效时才重算 `spec.stats` 面板——与快照面板同口径
    ///   （`calculate_pet_stats_at` + PVP 培养 + 同性格）；旧快照无个体时保持原面板不猜；
    /// - 不重算 `max_hp`（延续「进化之力不重算 maxHp」既有口径）。
    fn apply_leader_base_stats(&mut self, base_stats: &crate::models::battle_pet_spec::PetStatsSpec) {
        let base_vals = [
            base_stats.hp,
            base_stats.attack,
            base_stats.magic_attack,
            base_stats.defense,
            base_stats.magic_defense,
            base_stats.speed,
        ];
        if base_vals.iter().any(|v| *v <= 0) {
            return;
        }
        self.spec.base_stats = *base_stats;
        let Some(ivs) = self.spec.ivs else {
            return;
        };
        let iv_vals = [
            ivs.hp,
            ivs.attack,
            ivs.magic_attack,
            ivs.defense,
            ivs.magic_defense,
            ivs.speed,
        ];
        if iv_vals.iter().any(|v| !(0..=60).contains(v)) {
            return;
        }
        let base = damage_core::PetBaseStats::new(
            base_stats.hp,
            base_stats.attack,
            base_stats.magic_attack,
            base_stats.defense,
            base_stats.magic_defense,
            base_stats.speed,
        );
        let formula_ivs = damage_core::IndividualValues::new(
            ivs.hp,
            ivs.attack,
            ivs.magic_attack,
            ivs.defense,
            ivs.magic_defense,
            ivs.speed,
        );
        let nature = damage_core::parse_nature_modifier(self.spec.nature_name.as_deref());
        let stats = damage_core::calculate_pet_stats_with_formula(self.parameter_rules().stat_formula(),
            &base,
            &formula_ivs,
            &nature,
            self.parameter_rules().pvp_cultivation(),
            damage_core::RoundingMode::Normal,
        );
        self.spec.stats = crate::models::battle_pet_spec::PetStatsSpec {
            hp: stats.hp,
            attack: stats.attack,
            magic_attack: stats.magic_attack,
            defense: stats.defense,
            magic_defense: stats.magic_defense,
            speed: stats.speed,
        };
    }

    /// 协议观测到首领形态特性名时应用首领化（只改形态/特性/属性，不触发入场/首领化钩子）。
    ///
    /// 仅在尚未首领化、且 `trait_name` 命中 `leader_form_infos` 某方向特性名（或无方向信息时
    /// 命中顶层 `leader_trait_name`）才生效；返回是否成功应用。名称/展示由调用方协议改名链负责。
    pub fn apply_observed_leader_form(&mut self, trait_name: &str) -> bool {
        if self.is_leader_transformed || !self.spec.has_leader_form {
            return false;
        }
        let t = trait_name.trim();
        if t.is_empty() {
            return false;
        }
        if let Some(idx) = self
            .spec
            .leader_form_infos
            .iter()
            .position(|f| f.trait_name.as_deref() == Some(t))
        {
            return self.apply_leader_form_info(Some(idx));
        }
        if self.spec.leader_form_infos.is_empty()
            && self.spec.leader_trait_name.as_deref() == Some(t)
        {
            return self.apply_leader_form_info(None);
        }
        false
    }

    /// 正向进化形态跃迁（对齐 Dart `transformToEvolutionForm`）。
    ///
    /// 触发方：腾挪（应对攻击×1）/ 保卫（应对攻击×2）/ 好象坏象（应对状态×1）。
    /// 效果：
    /// - `is_evolution_transformed = true`（每精灵一次；已转化 / 无目标形态 → false）
    /// - 六维切换为 [crate::models::battle_pet_spec::EvolutionForm::stats] 并
    ///   **重算 maxHp**（满个体 + 中性性格，同退化路径；currentHp 保持并钳到新上限）
    /// - 名称 / 属性 / 特性切换为目标形态（特性如"腾挪"→"渗透"，转化后引擎
    ///   不再查询原特性；trait_locked 不参与——该锁属退化语义）
    ///
    /// 注：Dart 经 `effectiveBaseStats` / `effectiveTypes` / `effectiveTraitName`
    /// getter 动态反映，Rust 直接在 spec 上落值（等价且避免全引擎读点改造）。
    pub fn transform_to_evolution_form(&mut self) -> bool {
        if self.is_evolution_transformed {
            return false;
        }
        let Some(form) = self.spec.evolution_form.clone() else {
            return false;
        };
        self.is_evolution_transformed = true;

        // 六维切换 + maxHp 重算（先落 stats 再重算，重算函数读 spec.stats）
        let stage_stats = crate::models::battle_pet_spec::PetStatsSpec {
            hp: form.stats.hp,
            attack: form.stats.attack,
            magic_attack: form.stats.magic_attack,
            defense: form.stats.defense,
            magic_defense: form.stats.magic_defense,
            speed: form.stats.speed,
        };
        self.spec.stats = stage_stats.clone();
        self.recompute_max_hp_from_stats(&stage_stats);

        // 名称 / 属性 / 特性切换（特性 None = 不变）
        self.spec.name = form.name.clone();
        if !form.types.is_empty() {
            self.spec.types = form.types.clone();
        }
        if let Some(t) = &form.trait_name {
            self.spec.trait_name = Some(t.clone());
        }
        true
    }

    /// 进化之力：沿退化链向前走一步（对齐 Dart `evolveUp`）。
    ///
    /// - 无链 / 已在链末尾 → false；
    /// - index + 1，同步更新 max_evolution_stage_reached（取 max）；
    /// - 到达链末尾且 has_leader_form → 置 is_leader_transformed；
    /// - HP 不重算（2026-07-27 用户确认：进化之力不重算 maxHp）；
    /// - 特性切换受 trait_locked 约束（退化后再进化保持原特性）。
    pub fn evolve_up(&mut self) -> bool {
        let was_warning = self.spec.trait_name.as_deref() == Some("预警");
        let Some(chain) = self.spec.devolution_chain.as_ref() else {
            return false;
        };
        if chain.is_empty() {
            return false;
        }
        // 懒初始化：优先 initial_evolution_index，缺省链末尾（对齐 Dart ??=）
        if self.evolution_stage_index.is_none() {
            self.evolution_stage_index =
                Some(self.spec.initial_evolution_index.unwrap_or((chain.len() - 1) as i32));
        }
        let idx = self.evolution_stage_index.unwrap();
        if idx >= chain.len() as i32 - 1 {
            return false;
        }
        let new_idx = idx + 1;
        self.evolution_stage_index = Some(new_idx);
        // 同步"曾到达过的最高形态"（取 max，覆盖退化后再进化场景）
        let max = self.max_evolution_stage_reached.unwrap_or(0).max(new_idx);
        self.max_evolution_stage_reached = Some(max);
        // 到达链末尾且拥有首领形态 → 首领化
        if new_idx == chain.len() as i32 - 1 && self.spec.has_leader_form {
            self.is_leader_transformed = true;
        }
        // 应用新阶表现：特性（受 trait_locked 约束）+ 六维 + 名称。
        // HP 变化不重算 maxHp（2026-07-27 用户确认：进化之力不重算 maxHp）。
        if let Some(stage) = chain.get(new_idx as usize) {
            if !self.trait_locked {
                if let Some(t) = &stage.trait_name {
                    self.spec.trait_name = Some(t.clone());
                }
            }
            let st = &mut self.spec.stats;
            st.attack = stage.attack;
            st.magic_attack = stage.magic_attack;
            st.defense = stage.defense;
            st.magic_defense = stage.magic_defense;
            st.speed = stage.speed;
            if let Some(n) = &stage.name {
                self.spec.name = n.clone();
            }
        }
        self.inherit_warning(was_warning);
        true
    }

    /// 萌化退化：沿退化链后退一步（不低于 0），并置特性锁定。
    ///
    /// 对齐 Dart `addMoe` 退化分支；返回实际退到的 index（未退化返回 None）。
    pub fn retreat_stage(&mut self) -> Option<i32> {
        let chain = self.spec.devolution_chain.as_ref()?;
        if chain.len() < 2 {
            return None;
        }
        let idx = self.evolution_stage_index?;
        if idx <= 0 {
            return None;
        }
        self.evolution_stage_index = Some(idx - 1);
        // 退化时特性不变，锁定（退化后再进化也保持原特性）
        self.trait_locked = true;
        // 应用退后阶六维/名称（特性不动）
        if let Some(stage) = chain.get((idx - 1) as usize) {
            let st = &mut self.spec.stats;
            // hp 必须同步切换：maxHp 重算读的是 spec.stats.hp（种族值），
            // 只改攻防速会让退化后的生命上限维持原形态值。
            st.hp = stage.hp;
            st.attack = stage.attack;
            st.magic_attack = stage.magic_attack;
            st.defense = stage.defense;
            st.magic_defense = stage.magic_defense;
            st.speed = stage.speed;
            if let Some(n) = &stage.name {
                self.spec.name = n.clone();
            }
        }
        Some(idx - 1)
    }

    /// 萌化被完全清除：index 恢复到曾到达过的最高位，并按该阶种族值重算 maxHp。
    ///
    /// 对齐 Dart `removeMoe` 尾段；若最高位是首领形态位且拥有首领形态，
    /// 同时恢复首领化标记并清 retains_leader_traits。
    ///
    /// 生命上限必须随形态一起回退（与 [`Self::apply_devolution_by`] 的退化重算同口径）：
    /// 退化会把 max_hp 压到低阶种族值，只回 index 不重算会让精灵永久带着低阶血量。
    /// `trait_locked` 不重置（对齐 Dart：退化过程中锁定的特性保持锁定）。
    pub fn restore_to_max_stage(&mut self) -> bool {
        let Some(max) = self.max_evolution_stage_reached else {
            return false;
        };
        let Some(chain) = self.spec.devolution_chain.as_ref() else {
            return false;
        };
        if max < 0 || max >= chain.len() as i32 {
            return false;
        }
        self.evolution_stage_index = Some(max);
        // 恢复最高位表现（六维/名称；特性不动——trait_locked 语义）
        if let Some(stage) = chain.get(max as usize) {
            let st = &mut self.spec.stats;
            // hp 同步切换，供随后的 maxHp 重算使用（见函数文档）。
            st.hp = stage.hp;
            st.attack = stage.attack;
            st.magic_attack = stage.magic_attack;
            st.defense = stage.defense;
            st.magic_defense = stage.magic_defense;
            st.speed = stage.speed;
            if let Some(n) = &stage.name {
                self.spec.name = n.clone();
            }
        }
        if max == chain.len() as i32 - 1 && self.spec.has_leader_form {
            self.is_leader_transformed = true;
            self.retains_leader_traits = false;
        }
        self.recompute_max_hp_after_devolution();
        true
    }

    /// 萌化层数上限（动态：从**当前位置**还能被萌化退化的层数）。
    ///
    /// 用户口径（2026-09-21 纠正，权威，覆盖 Dart 编码行为）：
    /// - 3 阶无首领化精灵：最多受 2 层萌化退回到第一阶（链长-1）；
    /// - 有首领化形态的精灵：首层萌化退回首领化**前一形态**（退首领化），
    ///   再被萌化按无首领链继续退化——首领化状态下可用层数 = 链长；
    /// - 无进化链单形态精灵**不受萌化影响**（上限 0）；但其首领化后
    ///   可被萌化退回（上限 1）；
    /// - 「无忧无虑」（菊花梨，单形态）：可被无限萌化——形态不变
    ///   （链长 1，退化钳在 0），层数一直叠加且下场不清除。
    ///
    /// 判定用 `spec.trait_name`：Rust 首领化时已把 `spec.trait_name`
    /// 改写为首领特性（transform_to_leader），即当前有效特性。
    pub fn moe_cap(&self) -> i32 {
        if self.spec.trait_name.as_deref() == Some("无忧无虑") {
            return 999_999;
        }
        match self.spec.devolution_chain.as_ref() {
            Some(chain) => {
                if self.is_leader_transformed {
                    chain.len() as i32
                } else {
                    self.evolution_stage_index
                        .unwrap_or_else(|| self.spec.initial_evolution_index.unwrap_or((chain.len() - 1) as i32))
                        .max(0)
                }
            }
            None => {
                if self.is_leader_transformed {
                    1
                } else {
                    0
                }
            }
        }
    }

    /// 施加萌化的退化执行端：按层数逐层退化并重算生命上限。
    ///
    /// 对齐 Dart `addMoe` 退化分支 + `_applyDevolution`：
    /// - 懒初始化 `evolution_stage_index` / `max_evolution_stage_reached`；
    /// - 首层萌化遇首领化形态：退出首领化（`retains_leader_traits = true`，
    ///   特性保留首领特性——用户口径「首领化被萌化，特性保留首领化的特性，
    ///   数值会变」），index 不动，后续层继续链内退化；
    /// - 其余每层经 [`Self::retreat_stage`]（特性锁定 + 六维/名称切换）；
    /// - 尾段按退化后种族值重算 maxHp（满个体 + 中性性格，对齐 Dart
    ///   `_recomputeMaxHp` 不吃性格修正），`current_hp` 保持原值并钳到新上限。
    pub fn apply_devolution_by(&mut self, steps: i32) {
        if steps <= 0 {
            return;
        }
        self.apply_devolution_steps(steps);
        self.recompute_max_hp_after_devolution();
    }

    /// 退化步进本体（懒初始化 + 逐层退化；**不**重算 maxHp）。
    ///
    /// `apply_devolution_by`（引擎自算路径）与 `sync_moe_stacks_from_protocol`
    /// （协议真值路径；maxHp 以协议 hpMax 为权威，不重算）共用。
    fn apply_devolution_steps(&mut self, steps: i32) {
        if steps <= 0 {
            return;
        }
        // 懒初始化（对齐 Dart addMoe 防御性初始化；正常路径入场已初始化）
        if let Some(chain) = self.spec.devolution_chain.as_ref() {
            let default_idx = self
                .spec
                .initial_evolution_index
                .unwrap_or((chain.len() - 1) as i32);
            if self.evolution_stage_index.is_none() {
                self.evolution_stage_index = Some(default_idx);
            }
            if self.max_evolution_stage_reached.is_none() {
                self.max_evolution_stage_reached = Some(default_idx);
            }
        }
        for _ in 0..steps {
            if self.is_leader_transformed {
                // 首层萌化：退回首领化前一形态（首领特性保留）
                self.is_leader_transformed = false;
                self.retains_leader_traits = true;
                continue;
            }
            if self.retreat_stage().is_none() {
                break;
            }
        }
    }

    /// 沿退化链回升一阶（`sync_moe_stacks_from_protocol` 的层数下降路径）。
    ///
    /// 只切链上六维 / 名称并回填 `evolution_stage_index` / `max_evolution_stage_reached`；
    /// **不**切特性（退化时 `retreat_stage` 已 `trait_locked`，回升保持锁定）、
    /// **不**置 `is_leader_transformed`（首领化状态由协议 / 进化之力通道管）、不重算 maxHp。
    fn restore_stage_one(&mut self) -> bool {
        let Some(chain) = self.spec.devolution_chain.as_ref() else {
            return false;
        };
        if chain.len() < 2 {
            return false;
        }
        let Some(idx) = self.evolution_stage_index else {
            return false;
        };
        let new_idx = idx + 1;
        if new_idx < 0 || new_idx >= chain.len() as i32 {
            return false;
        }
        self.evolution_stage_index = Some(new_idx);
        if let Some(stage) = chain.get(new_idx as usize) {
            let st = &mut self.spec.stats;
            st.hp = stage.hp;
            st.attack = stage.attack;
            st.magic_attack = stage.magic_attack;
            st.defense = stage.defense;
            st.magic_defense = stage.magic_defense;
            st.speed = stage.speed;
            if let Some(n) = &stage.name {
                self.spec.name = n.clone();
            }
        }
        let max = self.max_evolution_stage_reached.unwrap_or(0).max(new_idx);
        self.max_evolution_stage_reached = Some(max);
        true
    }

    /// 协议真值同步萌化层数（DBT-ENGINE-054）：把 `moe_stacks` 幂等地设为 `target`
    /// 并沿退化链调整形态。
    ///
    /// - `target > 当前`：走 `apply_devolution_steps`（逐层退化；首领化首层退出首领化）；
    /// - `target < 当前`：逐层 `restore_stage_one` 回升（解除萌化）；若曾用首层萌化退出
    ///   首领化（`retains_leader_traits` 且已回到链顶），同步还原首领化标记；
    /// - 无链 / 单阶链：只记 `moe_stacks`，六维不动（`moe_cap` 语义；如无忧无虑无限叠层；
    ///   无链首领化精灵只用首层萌化退首领化，回升时还原）；
    /// - **不重算 maxHp**：协议真值写入顺序是「hp/hpMax 先写、效果后应用」（wasm / ffi 同），
    ///   协议 hpMax 是权威值；本函数按链改的是 `spec.stats` 种族值面板（六维），
    ///   `max_hp` 留给协议行 / 既有通道。
    pub fn sync_moe_stacks_from_protocol(&mut self, target: i32) {
        let target = target.max(0);
        let cur = self.moe_stacks.max(0);
        if target == cur {
            return;
        }
        self.moe_stacks = target;
        if target > cur {
            let can_step = self.is_leader_transformed
                || self
                    .spec
                    .devolution_chain
                    .as_ref()
                    .is_some_and(|c| c.len() >= 2);
            if can_step {
                self.apply_devolution_steps(target - cur);
            }
        } else {
            let chain_top = self
                .spec
                .devolution_chain
                .as_ref()
                .map(|c| c.len() as i32 - 1);
            let mut remaining = cur - target;
            while remaining > 0 {
                if self.restore_stage_one() {
                    remaining -= 1;
                    continue;
                }
                // 首领化首层萌化只退首领化标记、不动链索引（见 `apply_devolution_steps`）⇒
                // 回升到链顶时把首领化状态还原（与 `restore_to_max_stage` 同条件；不重算 maxHp）。
                let at_leader_top = self.retains_leader_traits
                    && self.spec.has_leader_form
                    && !self.is_leader_transformed
                    && match chain_top {
                        Some(top) => self.evolution_stage_index == Some(top),
                        None => true,
                    };
                if at_leader_top {
                    self.is_leader_transformed = true;
                    self.retains_leader_traits = false;
                    remaining -= 1;
                    continue;
                }
                break;
            }
        }
        // 协议真值同步不重算 maxHp（与上方文档/既有测试契约一致）：hp/hpMax 是协议
        // 权威行，driver 会在回合末/下回合初整写；在此按链阶面板重算会把
        // `current_hp` 钳到本地面板值（如 101379 T4 协议萌化 1 层把 386→310），
        // 随后协议只抬 max_hp、不回填 current_hp，导致后续伤害误杀。
        // 引擎自算萌化（add_moe_stacks）仍走 apply_devolution_by 的 maxHp 重算。
    }

    /// 退化后重算 maxHp（对齐 Dart `_applyDevolution` → `_recomputeMaxHp`）。
    ///
    /// 满个体 + 中性性格（Dart 调用不传 nature 即中性）；种族值任一项
    /// <= 0 时跳过（数据缺失防御，calculate_pet_stats 内部断言六项 > 0）。
    fn recompute_max_hp_after_devolution(&mut self) {
        if let Some((base, types)) = self.evolution_stage_index
            .and_then(|i| self.spec.stage_bases.get(i as usize))
        {
            self.spec.base_stats.clone_from(base);
            self.spec.types.clone_from(types);
            self.max_hp = self.spec.stats.hp.max(1);
            self.current_hp = self.current_hp.min(self.max_hp);
            return;
        }
        let s = self.spec.stats.clone();
        self.recompute_max_hp_from_stats(&s);
    }

    /// 按给定六维种族值重算 maxHp（满个体 + 中性性格，对齐 Dart `_recomputeMaxHp`）。
    ///
    /// 退化与正向进化（腾挪/保卫/好象坏象）共用；种族值任一项 <= 0 时跳过
    ///（数据缺失防御）。
    fn recompute_max_hp_from_stats(&mut self, s: &crate::models::battle_pet_spec::PetStatsSpec) {
        if s.hp <= 0 || s.attack <= 0 || s.magic_attack <= 0 || s.defense <= 0
            || s.magic_defense <= 0 || s.speed <= 0
        {
            return;
        }
        let base = damage_core::PetBaseStats::new(
            s.hp, s.attack, s.magic_attack, s.defense, s.magic_defense, s.speed,
        );
        let stats = damage_core::calculate_pet_stats_with_formula(
            self.parameter_rules().stat_formula(),
            &base,
            &damage_core::IndividualValues::balanced_max(),
            &damage_core::NatureModifier::neutral(),
            self.parameter_rules().pvp_cultivation(),
            damage_core::RoundingMode::Normal,
        );
        self.max_hp = stats.hp.max(1);
        if self.current_hp > self.max_hp {
            self.current_hp = self.max_hp;
        }
    }

    /// 由静态规格构造一只参战精灵（裁判初始化用）。
    ///
    /// 以满血、`energy`/`energy_cap` 入场；其余运行时字段置为与引擎测试一致的安全默认值。
    /// `skill_slot_order` 依据实际技能数生成（避免硬编码 4 槽导致越界）。
    pub fn new(
        spec: BattlePetSpec,
        instance_id: i32,
        max_hp: i32,
        energy: i32,
        energy_cap: i32,
    ) -> Self {
        let skill_slot_order: Vec<i32> = (0..spec.skills.len() as i32).collect();
        Self {
            spec,
            instance_id,
            max_hp,
            current_hp: max_hp,
            energy,
            energy_cap,
            photosynthesis_hot_turns: 0,
            is_placeholder: false,
            status_effects: Vec::new(),
            fainted: false,
            fainted_turn: None,
            death_round: None,
            faint_accounted: false,
            is_leader_transformed: false,
            is_evolution_transformed: false,
            is_concealed: false,
            is_disguised: false,
            teammate_types: HashSet::new(),
            trait_buffs: HashMap::new(),
            buffs: HashMap::new(),
            permanent_buffs: HashMap::new(),
            permanent_debuffs: HashMap::new(),
            moe_stacks: 0, induction_stacks: 0,
            parameter_source: None,
            freeze_energy_cost_delta_this_turn: 0,
            retains_leader_traits: false,
            evolution_stage_index: None,
            max_evolution_stage_reached: None,
            trait_locked: false,
            // 通用技能注入（2026-09-21）：聚能是所有精灵自带的通用状态技能，
            // 由引擎在精灵战斗状态构造处单点注入（对齐参考端 core 层
            // `_kGatherEnergyCoreSkill` → extraSkills），三端/联机/离线一律生效。
            // 位于 extra_skills 首位 → runtime 索引 = 携带技能数（通常 4）；
            // 不进入 spec.skills（不参与传动与槽位位置规则）。
            extra_skills: vec![crate::models::common_skill::gather_energy_skill()],
            extra_skills_granted: false,
            skill_slot_order,
            mechanical_variant_reduction: HashMap::new(),
            skill_cooldowns: HashMap::new(),
            skill_overrides: HashMap::new(),
            triggered_burst_skill_names: HashSet::new(),
            skill_use_counts: HashMap::new(),
            skill_choice_history: HashMap::new(),
            choice_skill_use_count: 0,
            cooldowns_applied_this_turn: HashSet::new(),
            charging_skill_index: None,
            charged_enemy_power_accumulated: None,
            gan_dian_leave_count: 0,
            has_initially_entered: false,
            persistent_power_bonuses: HashMap::new(),
            permanent_skill_replacements: None,
            permanent_skill_name_replacements: HashMap::new(),
            vacant_morph_slots: 0, vacant_qiao_slots: 0,
            skill_morphs: None,
            last_morph_skill_name: None,
            released_swift_skill_names: HashSet::new(),
            swift_guest_skills: Vec::new(),
            permanent_swift_skill_names: HashSet::new(),
            ji_feng_lian_xi_use_count: 0,
            wing_skill_use_count: 0,
            ever_entered_battle: false,
            transmission_consumed: 0,
            stolen_trait_names: Vec::new(),
            pending_phantom_rider: None,
            sao_gua_stacks: 0,
            qiao_bian_morphs: None,
            carried_skills_override: None,
            // ADR-263：由 `spec` 直接构造的面视为既定配置（真值面）；推测面必须由
            // 播种方显式声明（`SnapPet.skill_face_source = "assumed"`）。
            skill_face_source: SkillFaceSource::Carried,
            healed_this_turn: 0,
            actual_healing_total: 0,
            charge_starts: 0,
            inflicted_stat_drops: 0,
            reboot_until: None,
            reboot_last: None,
            burst_entry_turn: 0,
            next_attack_power_multiplier: None,
            next_attack_power_flat_bonus: None,
            next_attack_extra_burst: false,
            next_attack_cost_delta: None,
            next_skill_cost_delta: None,
            next_turn_energy_recovery_delta: 0,
            pending_energy_recovery_delta_next_turn: 0,
            incoming_damage_multiplier_this_turn: None,
            reduction_to_heal_this_turn: false,
            counter_damage_on_hit: None,
            extra_transmission_this_turn: 0,
            extra_transmission_position: -1,
            pending_switch_out: false,
            pending_an_ke_switch: false,
            pending_switch_out_is_emergency: false,
            stun_clear_eligible_this_turn: false,
            retain_hp_this_turn: false,
            blood_guard_this_turn: false,
            next_skill_no_charge: false,
            pending_no_charge_next_skill: false,
            used_fire_skill_ids: HashSet::new(),
            used_ice_skill_ids: HashSet::new(),
            pending_priority_delta: 0,
            is_off_field: false,
            pending_return_this_turn: false,
            pending_detached_switch_out: false,
            pending_detached_switch_in: false,
            pending_extra_skill_next_turn: None,
            pending_extra_cast_next_turn: false,
            pending_skill_usage_bonus_next_turn: 0,
            switch_lock_turns: 0,
            used_defense_last_turn: false,
            defense_override_next_turn: false,
            resisted_since_last_reset: false,
            first_used_skill_index: None,
            skill_replacements: None,
            pending_skill_replacements: None,
            is_random_pet: false,
            random_pet_source_idx: None,
            random_pets_generated: false,
            immune_statuses: HashSet::new(),
            pending_force_switch_opts: None,
            active_skill_marks: HashSet::new(),
            level_override: None,
            level_down_stacks: 0,
            level_truth: None,
            cumulative_energy_spent: 0,
            delayed_gain_energy: 0,
        }
    }

    /// 降级每层等级数（恶龙的奢望；ADR-338：协议一手每层=一次「等级-10」）。
    pub const LEVEL_PER_DOWN_STACK: i32 = 10;
    /// 战斗内等级下限（协议一手：f91 在层 10 起恒为 1，钳 1 非推断）。
    pub const LEVEL_MIN: i32 = 1;
    /// 战斗内等级上限（**99**）：用户 2026-11-22 阿布实机确认，战斗内加成
    /// （心愿 +2/次、恶龙的奢望 +39 等）实际止于 99；培养等级仍 60。
    /// DBT-ENGINE-044 ① 由此收敛（旧值“暂定 100”作废）。
    pub const LEVEL_MAX: i32 = 99;

    /// 战斗内有效等级（ADR-338 三通道）：
    /// ① `level_truth`（协议 f91）Some 时直接取（钳界内）；
    /// ② 否则 `level_override`（永久加成）或 spec.level，减去 ③ 降级层 ×10，
    /// 钳 [1, 99]。
    pub fn battle_level(&self) -> i32 {
        if let Some(truth) = self.level_truth {
            return truth.clamp(Self::LEVEL_MIN, self.parameter_rules().param_i32(851, Self::LEVEL_MAX));
        }
        let base = self.level_override.unwrap_or(self.spec.level);
        (base - self.parameter_rules().param_i32(852, Self::LEVEL_PER_DOWN_STACK) * self.level_down_stacks)
            .clamp(Self::LEVEL_MIN, self.parameter_rules().param_i32(851, Self::LEVEL_MAX))
    }

    /// 降级层总降幅（等级点数；供显示/日志）。
    pub fn level_down_total(&self) -> i32 {
        self.parameter_rules().param_i32(852, Self::LEVEL_PER_DOWN_STACK) * self.level_down_stacks
    }
}

#[cfg(test)]
mod freeze_death_floor_tests {
    use super::*;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::status_effect::{StatusEffect, StatusType};

    fn pet_with_freeze(max_hp: i32, stacks: i32) -> PetBattleState {
        let mut p = PetBattleState::new(BattlePetSpec::default(), 1, max_hp, 10, 10);
        if stacks > 0 {
            p.status_effects.push(StatusEffect {
                r#type: StatusType::Freeze,
                stacks,
                parasited_by: None,
            });
        }
        p
    }

    #[test]
    fn freeze_floor_is_five_percent_per_stack() {
        // CORR-BATTLE-011 补充语义:每层 5%;冰墙 2 层 = 线 10%;用户示例 10 层 = 线 50%
        assert_eq!(pet_with_freeze(100, 0).freeze_death_floor(), 0);
        assert_eq!(pet_with_freeze(100, 2).freeze_death_floor(), 10);
        assert_eq!(pet_with_freeze(100, 10).freeze_death_floor(), 50);
        assert_eq!(pet_with_freeze(200, 10).freeze_death_floor(), 100);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_pet_spec::{BattlePetSpec, DevolutionStage, PetStatsSpec};
    use crate::models::buff::{BuffEntry, BuffKey, BuffPolarity, BuffType, NegativeBuffType, PositiveBuffType};

    // ── 属性免疫 + 冻结死亡线（CORR-BATTLE-012 / 011 补充）──

    #[test]
    fn type_immunity_blocks_four_statuses() {
        let mut ice_pet = make_pet();
        ice_pet.spec.types = vec!["ice".to_string()];
        assert!(!ice_pet.add_status(StatusType::Freeze, 2), "冰系免疫冻结");
        assert_eq!(ice_pet.status_stacks(StatusType::Freeze), 0);

        let mut fire_pet = make_pet();
        fire_pet.spec.types = vec!["fire".to_string()];
        assert!(!fire_pet.add_status(StatusType::Burn, 1), "火系免疫灼烧");

        let mut poison_pet = make_pet();
        poison_pet.spec.types = vec!["poison".to_string()];
        assert!(!poison_pet.add_status(StatusType::Poison, 1), "毒系免疫中毒");

        let mut grass_pet = make_pet();
        grass_pet.spec.types = vec!["grass".to_string()];
        assert!(!grass_pet.add_status(StatusType::Parasite, 1), "草系免疫寄生");
    }

    /// CORR-BATTLE-021：特性赋予免疫（吉利丁片→冻结/茶多酚→寄生/梅拉德反应→灼烧）
    /// 只拦新施加、**不清除**已附加层数（免疫≠清除；早期版本「获免疫即清存量」
    /// 行为已废弃）。
    #[test]
    fn trait_granted_immunity_blocks_new_application_without_purging() {
        let mut pet = make_pet();
        pet.add_status(StatusType::Freeze, 3);
        pet.immune_statuses.insert(StatusType::Freeze);
        assert!(!pet.add_status(StatusType::Freeze, 2), "免疫应拦截新施加");
        assert_eq!(pet.status_stacks(StatusType::Freeze), 3, "免疫≠清除：存量层数保留");
    }

    /// CORR-BATTLE-021：洗礼/清洗/除厄/生日蛋糕驱散通道——清全部异常状态
    ///（含冻结，2026-10-17 用户裁定）+ 清负面 buff、保留正面 buff + **萌化归零**
    ///（2026-10-17 用户口径「萌化也可以被洗礼清除」，初版误记不受影响）。
    #[test]
    fn keep_only_positive_buffs_and_clear_statuses_clears_all_statuses() {
        let mut pet = make_pet();
        pet.add_status(StatusType::Freeze, 2);
        pet.add_status(StatusType::Poison, 1);
        pet.add_status(StatusType::Stun, 1);
        insert_buff(&mut pet, typed_speed_key(false), 2);
        pet.buffs.insert(
            BuffKey::Negative {
                negative_type: NegativeBuffType::SpeedDown,
                per_stack_value: 1,
                only_attack: false,
            },
            BuffEntry {
                stacks: 1,
                polarity: BuffPolarity::Negative,
                parasite_source: None,
                duration: None,
            },
        );
        pet.moe_stacks = 1;
        pet.keep_only_positive_buffs_and_clear_statuses();
        assert_eq!(pet.status_stacks(StatusType::Freeze), 0, "冻结可被洗礼类驱散");
        assert_eq!(pet.status_stacks(StatusType::Poison), 0);
        assert_eq!(pet.status_stacks(StatusType::Stun), 0);
        assert_eq!(pet.buffs.len(), 1, "只保留正面 buff");
        assert_eq!(pet.moe_stacks, 0, "萌化可被洗礼类驱散清除（CORR-BATTLE-021 修订）");
    }

    /// CORR-BATTLE-024 同族修复：ADR-148 起萌化会真实改写 spec/六维/maxHp，
    /// 洗礼清萌化必须同步回退形态（只归零会卡在低阶形态/低上限）。
    #[test]
    fn dispel_clears_moe_and_restores_form() {
        let mut pet = make_pet();
        pet.spec.devolution_chain = Some(vec![
            DevolutionStage {
                name: Some("幼年".to_string()),
                trait_name: None,
                hp: 60,
                attack: 60,
                magic_attack: 60,
                defense: 60,
                magic_defense: 60,
                speed: 60,
            },
            DevolutionStage {
                name: Some("成年".to_string()),
                trait_name: None,
                hp: 120,
                attack: 120,
                magic_attack: 120,
                defense: 120,
                magic_defense: 120,
                speed: 120,
            },
        ]);
        pet.spec.initial_evolution_index = Some(1);
        pet.spec.stats = PetStatsSpec {
            hp: 120,
            attack: 120,
            magic_attack: 120,
            defense: 120,
            magic_defense: 120,
            speed: 120,
        };
        pet.evolution_stage_index = Some(1);
        pet.max_evolution_stage_reached = Some(1);
        pet.apply_devolution_by(1);
        pet.moe_stacks = 1;
        let devolved_max = pet.max_hp;

        pet.keep_only_positive_buffs_and_clear_statuses();

        assert_eq!(pet.moe_stacks, 0);
        assert_eq!(pet.spec.name, "成年", "形态回到最高阶");
        assert_eq!(pet.spec.stats.attack, 120, "六维回到最高阶");
        assert!(pet.max_hp > devolved_max, "生命上限随形态回升");
    }

    /// DBT-ENGINE-054：首领化精灵的首层萌化只退「首领化标记」、不动链索引
    /// （`apply_devolution_steps` 首层分支）——协议同步解除萌化时必须把首领化还原，
    /// 否则一次萌化会永久丢首领化；无链首领化精灵同样支持退/还原。
    #[test]
    fn sync_moe_stacks_from_protocol_restores_leader_overlay() {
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
        let mut pet = make_pet();
        pet.spec.devolution_chain = Some(vec![stage("幼年", 60), stage("成年", 120)]);
        pet.spec.initial_evolution_index = Some(1);
        pet.spec.has_leader_form = true;
        pet.spec.stats = PetStatsSpec {
            hp: 120,
            attack: 120,
            magic_attack: 120,
            defense: 120,
            magic_defense: 120,
            speed: 120,
        };
        pet.evolution_stage_index = Some(1);
        pet.max_evolution_stage_reached = Some(1);
        pet.is_leader_transformed = true;

        pet.sync_moe_stacks_from_protocol(1);
        assert_eq!(pet.moe_stacks, 1);
        assert!(!pet.is_leader_transformed, "首层萌化退出首领化");
        assert!(pet.retains_leader_traits, "首领特性保留");
        assert_eq!(pet.evolution_stage_index, Some(1), "首领化退层不动链索引");

        pet.sync_moe_stacks_from_protocol(0);
        assert_eq!(pet.moe_stacks, 0);
        assert!(pet.is_leader_transformed, "解除萌化还原首领化");
        assert!(!pet.retains_leader_traits);
        assert_eq!(pet.evolution_stage_index, Some(1));

        // 无链首领化（moe_cap = 1）：同口径只退/还原首领化标记。
        let mut leader_only = make_pet();
        leader_only.spec.has_leader_form = true;
        leader_only.is_leader_transformed = true;
        leader_only.sync_moe_stacks_from_protocol(1);
        assert!(!leader_only.is_leader_transformed && leader_only.retains_leader_traits);
        leader_only.sync_moe_stacks_from_protocol(0);
        assert!(leader_only.is_leader_transformed && !leader_only.retains_leader_traits);
    }

    /// DBT-ENGINE-054：3 阶链逐步退化/回升（2→1→0 逐阶定位，不跳顶）；全程不重算 max_hp。
    #[test]
    fn sync_moe_stacks_from_protocol_walks_three_stage_chain_stepwise() {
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
        let mut pet = make_pet();
        pet.spec.devolution_chain = Some(vec![
            stage("一阶", 60),
            stage("二阶", 90),
            stage("三阶", 120),
        ]);
        pet.spec.initial_evolution_index = Some(2);
        pet.spec.stats = PetStatsSpec {
            hp: 120,
            attack: 120,
            magic_attack: 120,
            defense: 120,
            magic_defense: 120,
            speed: 120,
        };
        pet.evolution_stage_index = Some(2);
        pet.max_evolution_stage_reached = Some(2);
        let max_hp_before = pet.max_hp;

        pet.sync_moe_stacks_from_protocol(2);
        assert_eq!(pet.evolution_stage_index, Some(0));
        assert_eq!(pet.spec.stats.attack, 60);
        assert_eq!(pet.spec.name, "一阶");
        assert_eq!(pet.max_hp, max_hp_before, "协议口径不重算 max_hp");

        pet.sync_moe_stacks_from_protocol(1);
        assert_eq!(pet.evolution_stage_index, Some(1));
        assert_eq!(pet.spec.stats.attack, 90, "2→1 层停在二阶（逐级，不跳顶）");
        assert_eq!(pet.spec.name, "二阶");
        assert_eq!(pet.max_hp, max_hp_before);

        pet.sync_moe_stacks_from_protocol(0);
        assert_eq!(pet.evolution_stage_index, Some(2));
        assert_eq!(pet.spec.stats.attack, 120);
        assert_eq!(pet.max_hp, max_hp_before);
    }

    /// ADR-561：即使 `stage_bases` 非空，协议真值同步也不得按链阶面板重算/钳制 HP
    ///（协议 hp/hpMax 才是权威；旧实现在此把 101379 T4 的 386 钳回 310）。
    #[test]
    fn sync_moe_stacks_from_protocol_does_not_clamp_hp_with_stage_bases() {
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
        let stats = |v: i32| PetStatsSpec {
            hp: v,
            attack: v,
            magic_attack: v,
            defense: v,
            magic_defense: v,
            speed: v,
        };
        let mut pet = make_pet();
        pet.spec.devolution_chain = Some(vec![stage("幼年", 60), stage("成年", 120)]);
        pet.spec.initial_evolution_index = Some(1);
        pet.spec.stage_bases = vec![
            (stats(60), vec!["normal".to_string()]),
            (stats(120), vec!["normal".to_string()]),
        ];
        pet.spec.stats = stats(120);
        pet.evolution_stage_index = Some(1);
        pet.max_evolution_stage_reached = Some(1);
        pet.max_hp = 500;
        pet.current_hp = 400;

        pet.sync_moe_stacks_from_protocol(1);
        assert_eq!(pet.evolution_stage_index, Some(0), "形态按链退化");
        assert_eq!(pet.max_hp, 500, "协议口径不重算 max_hp");
        assert_eq!(pet.current_hp, 400, "不得把协议当前血钳到链阶面板");
    }

    /// CORR-BATTLE-024 边界：复活全清不得改变换人语义——换人仍保留萌化
    /// （CORR-BATTLE-020）、永久增益两表、赤子之心永久减能与永久威力积累。
    #[test]
    fn switch_cleanup_keeps_moe_and_permanent_gains() {
        let mut pet = make_pet();
        pet.moe_stacks = 1;
        pet.permanent_buffs.insert(
            BuffKey::Permanent {
                effect_name: "永久攻击".to_string(),
            },
            BuffEntry::positive(2),
        );
        pet.trait_buffs
            .insert("permanentCostReduction".to_string(), 2);
        let mut ov = SkillOverride::new();
        ov.power_delta = 60;
        pet.skill_overrides.insert("光能聚集".to_string(), ov);

        pet.clear_default_buffs();
        pet.clear_trait_buffs(&|_| false, false);

        assert_eq!(pet.moe_stacks, 1, "换人保留萌化");
        assert_eq!(pet.permanent_buffs.len(), 1, "换人保留永久增益");
        assert_eq!(
            pet.trait_buffs.get("permanentCostReduction"),
            Some(&2),
            "换人保留赤子之心永久减能"
        );
        assert_eq!(
            pet.skill_overrides["光能聚集"].power_delta, 60,
            "换人保留永久威力积累"
        );
    }

    /// 2026-10-13 用户实证（「光能聚集的效果在一局会永久累计，不会清空，换人也不会
    /// 清空」）× CORR-BATTLE-003（官方描述「永久+60」=语义真源）：换人清瞬态、
    /// 永久字段（power_delta/cost_delta/hit_count_delta）存续，空条目回收。
    #[test]
    fn switch_out_keeps_permanent_overrides_clears_transient() {
        let mut pet = make_pet();
        let mut guang = SkillOverride::new();
        guang.cost_delta = -1;
        guang.power_delta = 120; // 攒了 2 层
        guang.power_multiplier = 1.5;
        guang.hit_count_delta = 2; // 临时字段名延续；官方永久连击累积（趁火打劫等）
        guang.counter_cost_delta = 3;
        guang.timed_cost_delta = 4;
        guang.duration = Some(3);
        pet.skill_overrides.insert("光能聚集".to_string(), guang);
        let mut transient = SkillOverride::new();
        transient.counter_cost_delta = 1; // 纯瞬态 ⇒ 换人后整条回收
        transient.power_multiplier = 2.0;
        pet.skill_overrides.insert("瞬态技".to_string(), transient);

        pet.clear_trait_buffs(&|_| false, false);

        let kept = pet.skill_overrides.get("光能聚集").expect("永久条目换人存续");
        assert_eq!(kept.power_delta, 120, "威力永久累积不清（用户实证）");
        assert_eq!(kept.cost_delta, -1, "能耗永久变化存续（字段文档「永久变化量」）");
        assert_eq!(kept.power_multiplier, 1.0, "瞬态倍率清");
        assert_eq!(kept.hit_count_delta, 2, "永久连击累积跨换人存续");
        assert_eq!(kept.counter_cost_delta, 0, "应对减免清");
        assert_eq!(kept.timed_cost_delta, 0, "定时能耗覆写清");
        assert_eq!(kept.duration, None, "定时持续清");
        assert!(
            !pet.skill_overrides.contains_key("瞬态技"),
            "无永久字段的空条目回收"
        );
    }

    /// ADR-561 续修：放晴/点亮引擎自算（source=None）与协议快照 20230900
    /// （source=protocol）描述同一份光系威力 +50%，不得双计成 +100%。
    #[test]
    fn power_percent_buff_dedups_protocol_snapshot_against_engine_permanent() {
        let mut pet = make_pet();
        let key = |source: Option<&str>| BuffKey::Positive {
            positive_type: PositiveBuffType::PowerUpPercent,
            halved: false,
            per_stack_value: 10,
            element_type: Some("light".to_string()),
            only_attack: false,
            source: source.map(str::to_string),
            from_trait: false,
        };
        let light = BattleSkillSpec {
            r#type: "light".to_string(),
            ..Default::default()
        };
        let fire = BattleSkillSpec {
            r#type: "fire".to_string(),
            ..Default::default()
        };

        pet.permanent_buffs.insert(key(None), BuffEntry::positive(5));
        assert!((pet.buff_power_percent_delta(&light) - 0.5).abs() < 1e-9);
        pet.buffs.insert(key(Some("protocol")), BuffEntry::positive(5));
        assert!(
            (pet.buff_power_percent_delta(&light) - 0.5).abs() < 1e-9,
            "同组双来源同一增益取较大值，不叠成 +100%"
        );
        assert_eq!(pet.buff_power_percent_delta(&fire), 0.0, "非光系不受影响");

        // 协议累计更多时以协议为准；引擎累计更多时保住引擎值。
        pet.buffs.insert(key(Some("protocol")), BuffEntry::positive(7));
        assert!((pet.buff_power_percent_delta(&light) - 0.7).abs() < 1e-9);
        pet.permanent_buffs
            .insert(key(None), BuffEntry::positive(10));
        assert!((pet.buff_power_percent_delta(&light) - 1.0).abs() < 1e-9);
    }

    #[test]
    fn no_immunity_for_stun_and_non_matching_types() {
        let mut pet = make_pet();
        assert!(pet.add_status(StatusType::Stun, 1), "眩晕无属性免疫");
        assert!(pet.add_status(StatusType::Freeze, 1), "非冰系可被冻结");
    }

    #[test]
    fn switch_clear_removes_poison_burn_parasite_paralysis_keeps_freeze_stun() {
        let mut pet = make_pet();
        pet.add_status(StatusType::Poison, 2);
        pet.add_status(StatusType::Burn, 1);
        pet.add_status(StatusType::Parasite, 1);
        pet.add_status(StatusType::Paralysis, 1);
        pet.add_status(StatusType::Freeze, 3);
        pet.add_status(StatusType::Stun, 1);
        pet.clear_switch_clearable_statuses();
        assert_eq!(pet.status_stacks(StatusType::Poison), 0, "中毒换人清除");
        assert_eq!(pet.status_stacks(StatusType::Burn), 0, "灼烧换人清除");
        assert_eq!(pet.status_stacks(StatusType::Parasite), 0, "寄生换人清除");
        assert_eq!(pet.status_stacks(StatusType::Paralysis), 0, "麻痹换人清除");
        assert_eq!(pet.status_stacks(StatusType::Freeze), 3, "冻结换人保留");
        assert_eq!(pet.status_stacks(StatusType::Stun), 1, "眩晕换人保留");
    }

    #[test]
    fn freeze_death_line_below_floor_kills() {
        let mut pet = make_pet();
        pet.max_hp = 100;
        pet.current_hp = 40;
        pet.add_status(StatusType::Freeze, 8); // 线 = 40%
        assert!(!pet.check_freeze_death_line(), "40 == 线，「低于」才阵亡");
        assert!(!pet.fainted);

        pet.current_hp = 39;
        assert!(pet.check_freeze_death_line(), "39 < 40 线，直接阵亡");
        assert!(pet.fainted);
        assert_eq!(pet.current_hp, 0);
    }

    /// 构造基础速度 300 的精灵（无 buff / 无特性标记）。
    fn make_pet() -> PetBattleState {
        PetBattleState {
            spec: BattlePetSpec {
                id: "p0".to_string(),
                name: "测试精灵".to_string(),
                types: vec!["normal".to_string()],
                level: 60,
                stats: PetStatsSpec {
                    hp: 100,
                    attack: 100,
                    magic_attack: 100,
                    defense: 100,
                    magic_defense: 100,
                    speed: 300,
                },
                ..Default::default()
            },
            max_hp: 100,
            current_hp: 100,
            ..Default::default()
        }
    }

    fn insert_buff(pet: &mut PetBattleState, key: BuffKey, stacks: i32) {
        pet.buffs.insert(
            key,
            BuffEntry {
                stacks,
                polarity: BuffPolarity::Positive,
                parasite_source: None,
                duration: None,
            },
        );
    }

    #[test]
    fn defense_debuff_uses_reciprocal_in_each_channel() {
        let mut pet = make_pet();
        pet.buffs.insert(
            BuffKey::Typed {
                buff_type: BuffType::Defense,
                halved: false,
                source: None,
                from_trait: false,
            },
            BuffEntry::negative(-8),
        );
        pet.buffs.insert(
            BuffKey::Negative {
                negative_type: NegativeBuffType::MagicDefenseDown,
                per_stack_value: 1,
                only_attack: false,
            },
            BuffEntry::negative(12),
        );

        let stats = pet.effective_stats(&|_| 0.0);
        assert_eq!(stats.defense, 56);
        assert_eq!(stats.magic_defense, 45);
        assert_eq!(stats.attack, 100);
        assert_eq!(stats.magic_attack, 100);
    }

    #[test]
    fn defense_buff_and_debuff_combine_before_applying_the_multiplier() {
        let mut pet = make_pet();
        insert_buff(
            &mut pet,
            BuffKey::Positive {
                positive_type: PositiveBuffType::DefenseUp,
                element_type: None,
                per_stack_value: 1,
                only_attack: false,
                from_trait: false,
                halved: false,
                source: None,
            },
            2,
        );
        let stats = pet.effective_stats(&|stat| match stat {
            "defense" => 0.25,
            "physicalDefense" => -0.7,
            _ => 0.0,
        });
        // ADR-565：双防条件 +25% 与物防单侧条件 -70% / 能力等级 +20% 同一通道净合并
        // = -25% ⇒ 1/1.25 = 0.8；魔防只合并双防条件 +25% ⇒ ×1.25。
        assert_eq!(stats.defense, 80);
        assert_eq!(stats.magic_defense, 125);
    }

    fn typed_attack_key() -> BuffKey {
        BuffKey::Typed { buff_type: BuffType::Attack, halved: false, source: None, from_trait: false }
    }

    /// 攻方负层数与守方**同一口径**（2026-12-19 双视角语料裁决：攻方带负层数的伤害行
    /// 线性 0/29 命中、倒数 15/29 精确命中）：净修正为负时走倒数 1/(1−net)。
    #[test]
    fn attack_debuff_uses_reciprocal_like_defense() {
        let mut pet = make_pet();
        // 物攻 −5 层：100 / 1.5 = 66.7 → 67（旧线性口径 = 50）
        insert_buff(&mut pet, typed_attack_key(), -5);
        // 魔攻 −3 层：100 / 1.3 = 76.9 → 77（旧线性口径 = 70）
        pet.buffs.insert(
            BuffKey::Negative { negative_type: NegativeBuffType::MagicAttackDown, per_stack_value: 1, only_attack: false },
            BuffEntry::negative(3),
        );

        let stats = pet.effective_stats(&|_| 0.0);
        assert_eq!(stats.attack, 67);
        assert_eq!(stats.magic_attack, 77);
        assert_eq!(stats.defense, 100, "攻方减益不串守方通道");
        assert_eq!(stats.magic_defense, 100);
    }

    /// 正层数 / 正向条件加成的算术未变（与旧实现逐位一致）：+2 层 ×1.2；再叠条件 +50% ⇒ ×1.7。
    #[test]
    fn attack_positive_stages_keep_linear_arithmetic() {
        let mut pet = make_pet();
        insert_buff(&mut pet, typed_attack_key(), 2);
        assert_eq!(pet.effective_stats(&|_| 0.0).attack, 120);
        assert_eq!(pet.effective_stats(&|s: &str| if s == "physicalAttack" { 0.5 } else { 0.0 }).attack, 170);
    }

    /// 净修正 = 层数 + 条件加成，**净值为负**才走倒数：
    /// −3 层 + 条件 +20% ⇒ 净 −10% ⇒ ×1/1.1；同一 −3 层 + 条件 +50% ⇒ 净 +20% ⇒ 线性 ×1.2。
    #[test]
    fn attack_net_negative_buff_plus_conditional_uses_reciprocal() {
        let mut pet = make_pet();
        insert_buff(&mut pet, typed_attack_key(), -3);
        assert_eq!(pet.effective_stats(&|s| if s == "physicalAttack" { 0.2 } else { 0.0 }).attack, 91);
        assert_eq!(pet.effective_stats(&|s| if s == "physicalAttack" { 0.5 } else { 0.0 }).attack, 120);
    }

    /// 深度减益（≤ −10 层；双视角语料可见 −10 / −16 / −18 层）：旧线性口径倍率 ≤ 0 ⇒ 被
    /// clamp 成 1 点属性；倒数口径单调收缩（−10 层 ×0.5、−18 层 ×1/2.8）。
    #[test]
    fn attack_deep_debuff_no_longer_collapses_to_one() {
        let mut pet = make_pet();
        insert_buff(&mut pet, typed_attack_key(), -10);
        assert_eq!(pet.effective_stats(&|_| 0.0).attack, 50);
        pet.buffs.clear();
        insert_buff(&mut pet, typed_attack_key(), -18);
        assert_eq!(pet.effective_stats(&|_| 0.0).attack, 36); // 100 / 2.8 = 35.7
    }

    /// DBT-ENGINE-052：伤害口径不取整——`effective_damage_base` 返回未乘倍率面板 + 四通道倍率，
    /// 倍率之比经 `attack_defense_rank_modifier` 进公式。80 攻 × −1 档（72.727，不是取整 73）/
    /// 90 威力 / 80 防 / 60 级 ⇒ 73；先取整成 73 攻的口径会给 74。
    #[test]
    fn damage_base_multiplier_is_unrounded() {
        use damage_core::{BattleContext, RoundingMode, Skill, SkillCategory};
        let mut pet = make_pet();
        pet.spec.stats.attack = 80;
        pet.spec.stats.magic_attack = 80;
        pet.spec.stats.defense = 80;
        pet.spec.stats.magic_defense = 80;
        insert_buff(&mut pet, typed_attack_key(), -1);
        let (base, mult) = pet.effective_damage_base(&|_| 0.0);
        assert_eq!(base.attack, 80, "基数面板不含倍率");
        assert!((mult.attack - 1.0 / 1.1).abs() < 1e-12, "−1 档 = 1/1.1：{}", mult.attack);
        let mut defender = make_pet();
        defender.spec.stats.defense = 80;
        defender.spec.stats.magic_defense = 80;
        let (def_base, def_mult) = defender.effective_damage_base(&|_| 0.0);
        let rank = mult.attack / def_mult.defense;
        let ctx = BattleContext::new(60, 0, 0.0, 0.0, 1.0, 1.0, rank, 1.0, RoundingMode::Normal);
        let skill = Skill::new("t", 90, SkillCategory::Physical);
        let d = damage_core::calculate_damage(&base, &def_base, &skill, &ctx).damage;
        assert_eq!(d, 73, "不取整 ⇒ 73（先取整 73 攻 ⇒ 74）");
        // 对照：旧的口径（effective_stats 取整后的 73 攻）会多 1 点。
        let eff = pet.effective_stats(&|_| 0.0);
        assert_eq!(eff.attack, 73);
        let eff_pet = damage_core::PetStats::new(eff.hp, eff.attack, eff.magic_attack, eff.defense, eff.magic_defense, eff.speed);
        let ctx_flat = BattleContext::new(60, 0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0, RoundingMode::Normal);
        assert_eq!(damage_core::calculate_damage(&eff_pet, &def_base, &skill, &ctx_flat).damage, 74);
    }

    fn typed_speed_key(halved: bool) -> BuffKey {
        BuffKey::Typed { buff_type: BuffType::Speed, halved, source: None, from_trait: false }
    }

    /// P0-2 回归：速度能力等级是 ±10/层**固定值**，不是 ±10% 百分比乘区。
    /// 速度 300、+3 层 → Dart 基准 330（旧 Rust 误算 390）。
    #[test]
    fn speed_stage_is_flat_delta_not_percentage() {
        let mut pet = make_pet();
        insert_buff(&mut pet, typed_speed_key(false), 3);
        let stats = pet.effective_stats(&|_| 0.0);
        assert_eq!(stats.speed, 330, "速度等级 +3 层应为 300 + 3×10 = 330（固定值语义）");
    }

    /// halved（棱镜球/绝缘球减半）：5 层 +50 → 减半 +25（~/ 向零截断）。
    #[test]
    fn speed_stage_halved_floors_half() {
        let mut pet = make_pet();
        insert_buff(&mut pet, typed_speed_key(true), 5);
        let stats = pet.effective_stats(&|_| 0.0);
        assert_eq!(stats.speed, 325, "halved 5 层应为 300 + (5×10)/2 = 325");
    }

    /// 速度减益：-10/层固定值（Negative SpeedDown，无 halved 通道）。
    #[test]
    fn speed_down_is_flat_delta() {
        let mut pet = make_pet();
        pet.buffs.insert(
            BuffKey::Negative { negative_type: NegativeBuffType::SpeedDown, per_stack_value: 1, only_attack: false },
            BuffEntry {
                stacks: 2,
                polarity: BuffPolarity::Negative,
                parasite_source: None,
                duration: None,
            },
        );
        let stats = pet.effective_stats(&|_| 0.0);
        assert_eq!(stats.speed, 280, "速度降 2 层应为 300 - 2×10 = 280");
    }

    /// 增益层数（官方术语 desc_1012）单点口径：能力等级 / 技能威力 / 吸血 / 连击数 /
    /// 连击翻倍 / 降低能耗 全部计入。
    ///
    /// 2026-11-10 用户报障：鸭吉吉用「热身运动」（连击数+3）后，画间沉铁兽「变形活画」
    /// 没收这笔增益——旧实现只数 `enemy.buffs`，连击记在 `trait_buffs["hitCount"]` ⇒ 恒 0。
    #[test]
    fn gain_layer_stacks_counts_declared_channels() {
        let mut pet = make_pet();
        assert_eq!(pet.gain_layer_stacks(), 0, "空状态应为 0 层");

        insert_buff(&mut pet, typed_speed_key(false), 2); // 能力等级 2 层
        insert_buff(
            &mut pet,
            BuffKey::Positive {
                positive_type: PositiveBuffType::PowerUp,
                halved: false,
                per_stack_value: 10,
                element_type: None,
                only_attack: false,
                source: None,
                from_trait: false,
            },
            1, // 技能威力 1 层
        );
        insert_buff(
            &mut pet,
            BuffKey::Typed { buff_type: BuffType::Vampirism, halved: false, source: None, from_trait: false },
            3, // 吸血 3 层
        );
        assert_eq!(pet.gain_layer_stacks(), 6, "能力等级 2 + 威力 1 + 吸血 3");

        pet.trait_buffs.insert("hitCount".into(), 3); // 热身运动：连击数+3
        pet.trait_buffs.insert("hitCountDouble".into(), 1); // 连击翻倍
        pet.trait_buffs.insert("costReduction".into(), 2); // 降低能耗
        assert_eq!(pet.gain_layer_stacks(), 12, "再 +3 连击 +1 翻倍 +2 降能耗");

        // 变形活画的速度部分是真实增益 buff（协议 20630080）⇒ 层数 = N（每层 +5 速度），
        // 与其他 buff 同构；回合末清除、可被驱散（见 ADR-339 D2）。
        pet.trait_buffs.insert("变形活画".into(), 5);
        assert_eq!(pet.gain_layer_stacks(), 17, "变形活画速度 buff 按层数计（+5 层 = +25 速度）");
    }

    /// 增益层数不得被减益 / 印记 / 内部标记污染（减益不算，也不能反向扣）。
    #[test]
    fn gain_layer_stacks_excludes_negative_and_non_buff_channels() {
        let mut pet = make_pet();
        pet.buffs.insert(
            BuffKey::Negative { negative_type: NegativeBuffType::SpeedDown, per_stack_value: 1, only_attack: false },
            BuffEntry {
                stacks: 2,
                polarity: BuffPolarity::Negative,
                parasite_source: None,
                duration: None,
            },
        );
        pet.trait_buffs.insert("hitCount".into(), -3); // 连击数减益（淤泥表皮）
        pet.trait_buffs.insert("costReduction".into(), -1); // 能耗增加
        pet.trait_buffs.insert("_蓄电池_入场标记".into(), 1); // 内部标记
        // 特性增益（专注力/渴求…）：用户 2026-11-10 裁定「不算 buff，是特性增益」⇒ 不计层
        pet.trait_buffs.insert("专注力".into(), 5);
        pet.trait_buffs.insert("渴求".into(), 1);
        pet.moe_stacks = 2; // 萌化（印记类，非增益）
        assert_eq!(pet.gain_layer_stacks(), 0, "减益/印记/内部标记/特性增益一律不计入");
    }

    /// 条件被动 'speed' 通道仍走百分比乘区（对齐 Dart traitSpdMult），
    /// 且与固定值通道叠加（先乘后加）：300×1.2 + 2×10 = 380。
    #[test]
    fn conditional_speed_bonus_stays_percentage_and_sums_with_flat() {
        let mut pet = make_pet();
        insert_buff(&mut pet, typed_speed_key(false), 2);
        let stats = pet.effective_stats(&|stat| if stat == "speed" { 0.2 } else { 0.0 });
        assert_eq!(stats.speed, 380, "应为 300×1.2 + 2×10 = 380（先乘百分比后加固定值）");
    }

    /// 速度固定值减成可能让速度非正，clamp 到最小 1（防 damage-core 除零校验）。
    #[test]
    fn speed_clamps_to_minimum_one() {
        let mut pet = make_pet();
        pet.spec.stats.speed = 5;
        pet.buffs.insert(
            BuffKey::Negative { negative_type: NegativeBuffType::SpeedDown, per_stack_value: 1, only_attack: false },
            BuffEntry {
                stacks: 3,
                polarity: BuffPolarity::Negative,
                parasite_source: None,
                duration: None,
            },
        );
        let stats = pet.effective_stats(&|_| 0.0);
        assert_eq!(stats.speed, 1, "5 - 30 应 clamp 到 1");
    }

    /// 特性固定速度通道（对齐 Dart _traitBuffSpeedFlatDelta：预警 +50/层、变形活画 +5/层）。
    #[test]
    fn trait_speed_flat_channel() {
        let mut pet = make_pet();
        pet.trait_buffs.insert("预警".to_string(), 2);
        pet.trait_buffs.insert("变形活画".to_string(), 3);
        let stats = pet.effective_stats(&|_| 0.0);
        assert_eq!(stats.speed, 415, "300 + 2×50 + 3×5 = 415");
    }

    /// Positive SpeedUp 键与 Typed Speed 键同通道（±10/层，halved 支持）。
    #[test]
    fn positive_speed_up_same_channel() {
        let mut pet = make_pet();
        insert_buff(
            &mut pet,
            BuffKey::Positive {
                positive_type: PositiveBuffType::SpeedUp,
                halved: false,
                per_stack_value: 1,
                element_type: None,
                only_attack: false,
                source: None,
                from_trait: false,
            },
            4,
        );
        let stats = pet.effective_stats(&|_| 0.0);
        assert_eq!(stats.speed, 340, "Positive SpeedUp 4 层应为 300 + 40 = 340");
    }

    /// 能力等级「威力」buff → 固定威力通道（每层 ±10，halved 减半）。
    ///
    /// 对齐 Dart `powerFlatDelta(skill)` 的 `_buffPowerFlatDelta` 来源：
    /// 「稀兽花宝-普通血脉」（4 层 = +40）、「化劲」「力量吞噬」等。
    #[test]
    fn buff_power_flat_delta_reads_power_buffs() {
        let typed_power = |halved: bool| BuffKey::Typed {
            buff_type: BuffType::Power,
            halved,
            source: None,
            from_trait: false,
        };
        let mut pet = make_pet();
        assert_eq!(pet.buff_power_flat_delta(), 0, "无 buff 时 0");

        insert_buff(&mut pet, typed_power(false), 4);
        assert_eq!(pet.buff_power_flat_delta(), 40, "Typed Power 4 层 = +40 固定威力");

        insert_buff(
            &mut pet,
            BuffKey::Positive {
                positive_type: PositiveBuffType::PowerUp,
                halved: false,
                per_stack_value: 10,
                element_type: None,
                only_attack: false,
                source: None,
                from_trait: false,
            },
            2,
        );
        assert_eq!(pet.buff_power_flat_delta(), 60, "PowerUp 2 层再 +20（同类叠层）");

        // 棱镜球减半变体：halved = true → 每层 5
        let mut halved_pet = make_pet();
        insert_buff(&mut halved_pet, typed_power(true), 4);
        assert_eq!(halved_pet.buff_power_flat_delta(), 20, "halved 4 层 = +20（减半）");
    }

    /// 能力等级「吸血」buff → 吸血率通道（每层 +10%）。
    ///
    /// 对齐 Dart `lifeStealRate` 第 2 来源 `_buffLifeStealRate`：
    /// 「稀兽花宝-恶血脉」5 层 = 50%、「贪婪」/「等价交换」等技能同键。
    #[test]
    fn life_steal_rate_reads_vampirism_buffs() {
        let mut pet = make_pet();
        assert_eq!(pet.life_steal_rate(), 0.0, "无来源时 0");

        insert_buff(
            &mut pet,
            BuffKey::Typed {
                buff_type: BuffType::Vampirism,
                halved: false,
                source: None,
                from_trait: false,
            },
            5,
        );
        assert!(
            (pet.life_steal_rate() - 0.5).abs() < 1e-9,
            "Typed Vampirism 5 层 = 50% 吸血，实际 {}",
            pet.life_steal_rate()
        );

        // trait_buffs 通道（渴求 / 贪得无厌）与 buff 通道叠加
        pet.trait_buffs.insert("渴求".to_string(), 1);
        assert!(
            (pet.life_steal_rate() - 1.0).abs() < 1e-9,
            "特性通道 50% + buff 通道 50% = 100%"
        );
    }
}

#[cfg(test)]
mod level_stat_recompute_tests {
    //! ADR-340 / DBT-ENGINE-046：等级变化 ⇒ 六维按官方公式重算（不是只有伤害系数）。
    use super::*;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use damage_core::cultivation::Cultivation;
    use damage_core::{IndividualValues, NatureModifier, RoundingMode, StatType};

    /// 用官方公式在 60 级算出真实面板，再塞回 spec（模拟「导入队伍」的真实输入）。
    fn spec_at_60() -> BattlePetSpec {
        let base = damage_core::PetBaseStats::new(100, 120, 90, 110, 95, 130);
        let ivs = IndividualValues::new(42, 60, 48, 54, 42, 60);
        let nature = NatureModifier::new(Some(StatType::Attack), Some(StatType::MagicAttack));
        let panel = damage_core::calculate_pet_stats_at(
            &base,
            &ivs,
            &nature,
            Cultivation::pvp(),
            RoundingMode::Normal,
        );
        let race = PetStatsSpec {
            hp: 100,
            attack: 120,
            magic_attack: 90,
            defense: 110,
            magic_defense: 95,
            speed: 130,
        };
        let stats = PetStatsSpec {
            hp: panel.hp,
            attack: panel.attack,
            magic_attack: panel.magic_attack,
            defense: panel.defense,
            magic_defense: panel.magic_defense,
            speed: panel.speed,
        };
        BattlePetSpec {
            name: "冥古龙".to_string(),
            level: 60,
            stats,
            base_stats: race,
            ..Default::default()
        }
    }

    fn pet(spec: BattlePetSpec) -> PetBattleState {
        PetBattleState::new(spec, 0, 100, 10, 10)
    }

    #[test]
    fn no_recompute_when_level_unchanged() {
        let p = pet(spec_at_60());
        assert!(
            p.stats_at_battle_level().is_none(),
            "等级未变 ⇒ 不重算（零行为变化）"
        );
    }

    #[test]
    fn level_down_recomputes_stats_downward() {
        let mut p = pet(spec_at_60());
        let panel_60 = p.spec.stats;
        p.level_override = Some(1);
        let recomputed = p
            .stats_at_battle_level()
            .expect("1 级应可重算（race 齐全）");
        assert!(
            recomputed.hp < panel_60.hp,
            "HP 应下降：{} vs {}",
            recomputed.hp,
            panel_60.hp
        );
        assert!(
            recomputed.attack < panel_60.attack,
            "物攻应下降：{} vs {}",
            recomputed.attack,
            panel_60.attack
        );
        assert!(
            recomputed.defense < panel_60.defense,
            "物防应下降（受伤变高）：{} vs {}",
            recomputed.defense,
            panel_60.defense
        );
        assert!(recomputed.speed < panel_60.speed, "速度应下降");
    }

    #[test]
    fn missing_race_does_not_recompute() {
        let mut spec = spec_at_60();
        spec.base_stats = PetStatsSpec::default(); // 种族值未注入
        let mut p = pet(spec);
        p.level_override = Some(10);
        assert!(
            p.stats_at_battle_level().is_none(),
            "race 全 0 ⇒ 不重算（不猜）"
        );
    }

    #[test]
    fn effective_stats_follows_recomputed_panel() {
        let mut p = pet(spec_at_60());
        let at_60 = p.effective_stats(&|_| 0.0);
        p.level_override = Some(1);
        let at_1 = p.effective_stats(&|_| 0.0);
        eprintln!("[dbg] at60={:?} at1={:?}", at_60, at_1);
        assert!(at_1.attack < at_60.attack, "effective_stats 应跟随等级重算");
        assert_eq!(at_1.defense, p.stats_at_battle_level().unwrap().defense);
    }

    fn stats_spec(p: &damage_core::PetStats) -> PetStatsSpec {
        PetStatsSpec {
            hp: p.hp,
            attack: p.attack,
            magic_attack: p.magic_attack,
            defense: p.defense,
            magic_defense: p.magic_defense,
            speed: p.speed,
        }
    }

    /// ADR-383：IV 已知 ⇒ 70 级按官方公式全量重算（个体贡献随等级项放大），
    /// 不是把 60 级面板等比缩放。阿布 70 级物攻：精确 222 vs 面板缩放 223。
    #[test]
    fn exact_iv_recompute_matches_formula_and_differs_from_panel_scaling() {
        let base = damage_core::PetBaseStats::new(126, 105, 45, 122, 80, 100);
        let ivs = IndividualValues::new(60, 60, 60, 60, 60, 60);
        let nature = NatureModifier::neutral();
        let panel = damage_core::calculate_pet_stats_at(
            &base,
            &ivs,
            &nature,
            Cultivation::pvp(),
            RoundingMode::Normal,
        );
        let race = PetStatsSpec {
            hp: 126,
            attack: 105,
            magic_attack: 45,
            defense: 122,
            magic_defense: 80,
            speed: 100,
        };
        let spec = BattlePetSpec {
            name: "阿布".to_string(),
            level: 60,
            stats: stats_spec(&panel),
            base_stats: race,
            ivs: Some(PetStatsSpec {
                hp: 60,
                attack: 60,
                magic_attack: 60,
                defense: 60,
                magic_defense: 60,
                speed: 60,
            }),
            ..Default::default()
        };
        let mut exact_pet = pet(spec);
        exact_pet.level_override = Some(70);
        let exact = exact_pet.stats_at_battle_level().expect("IV 已知应重算");
        let expected = damage_core::calculate_pet_stats_at(
            &base,
            &ivs,
            &nature,
            Cultivation::new(70, damage_core::cultivation::PVP_STANDARD_STAGE),
            RoundingMode::Normal,
        );
        assert_eq!(exact, expected, "与官方公式逐字段一致");
        assert_eq!(exact.attack, 222, "70 级物攻（精确）");

        // 同一面板、IV 缺失 ⇒ 回退等比缩放，差 1 点（DBT-ENGINE-046 残余）。
        let mut fallback_spec = exact_pet.spec.clone();
        fallback_spec.ivs = None;
        let mut fallback_pet = pet(fallback_spec);
        fallback_pet.level_override = Some(70);
        let fallback = fallback_pet.stats_at_battle_level().unwrap();
        assert_eq!(fallback.attack, 223, "面板等比缩放（回退）");
    }

    /// 局7 P1-3 守卫：**技能集合变化 ⇒ 号位序必须复位**。
    /// 反例（实机）：过山车把 A 换成 D，长度仍是 4，旧实现直接继承旧排列
    /// ⇒ 用户看到「没有任何传动，位置却变了」。
    #[test]
    fn slot_order_resets_when_face_changes_same_length() {
        let prev = vec![3, 0, 1, 2]; // 传动后的旧排列
        let before: Vec<String> = ["A", "B", "C", "D"].iter().map(|s| s.to_string()).collect();
        // ① 同长度换一个成员 ⇒ 复位自然序
        let after: Vec<String> = ["A", "B", "C", "E"].iter().map(|s| s.to_string()).collect();
        let got = PetBattleState::rebuilt_slot_order(&prev, &before, 4, &after);
        assert_eq!(got, vec![0, 1, 2, 3], "集合变化必须复位自然序");

        // ② 顺序变化也算变化（同成员不同序）
        let reordered: Vec<String> =
            ["B", "A", "C", "D"].iter().map(|s| s.to_string()).collect();
        let got2 = PetBattleState::rebuilt_slot_order(&prev, &before, 4, &reordered);
        assert_eq!(got2, vec![0, 1, 2, 3]);

        // ③ 完全一致 ⇒ 保留旧置换（不得无故重排）
        let got3 = PetBattleState::rebuilt_slot_order(&prev, &before, 4, &before);
        assert_eq!(got3, vec![3, 0, 1, 2], "面未变时不得重排");

        // ④ 长度变化 ⇒ 复位并按新长度重建
        let longer: Vec<String> = ["A", "B", "C", "D", "E"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let got4 = PetBattleState::rebuilt_slot_order(&prev, &before, 5, &longer);
        assert_eq!(got4, vec![0, 1, 2, 3, 4]);
    }

    /// ADR-484：首领化换首领形态种族值并按同个体/性格重算面板；max_hp 不重算（既有口径）。
    #[test]
    fn leader_transform_recomputes_panel_with_leader_base_stats() {
        use crate::models::battle_pet_spec::{LeaderFormInfo, PetStatsSpec};
        let base = PetStatsSpec {
            hp: 100, attack: 50, magic_attack: 60, defense: 40, magic_defense: 50, speed: 60,
        };
        let leader_base = PetStatsSpec {
            hp: 110, attack: 80, magic_attack: 95, defense: 70, magic_defense: 65, speed: 66,
        };
        let ivs = PetStatsSpec {
            hp: 60, attack: 60, magic_attack: 42, defense: 0, magic_defense: 48, speed: 54,
        };
        let nature_name = "固执 物攻+ 魔攻-";
        let spec = BattlePetSpec {
            name: "基础形态".to_string(),
            types: vec!["water".to_string()],
            trait_name: Some("旧特性".to_string()),
            level: 60,
            nature_name: Some(nature_name.to_string()),
            base_stats: base,
            ivs: Some(ivs),
            has_leader_form: true,
            leader_form_infos: vec![LeaderFormInfo {
                name: "首领形态".to_string(),
                trait_name: Some("新特性".to_string()),
                types: vec!["water".to_string(), "poison".to_string()],
                base_stats: Some(leader_base),
            }],
            ..Default::default()
        };
        let mut pet = PetBattleState::new(spec, 1, 100, 0, 0);
        let old_max_hp = pet.max_hp;
        assert!(pet.transform_to_leader_with_direction(Some(0)));
        assert_eq!(pet.spec.name, "首领形态");
        assert_eq!(pet.spec.trait_name.as_deref(), Some("新特性"));
        assert_eq!(pet.spec.base_stats, leader_base);
        let expected = damage_core::calculate_pet_stats_at(
            &damage_core::PetBaseStats::new(110, 80, 95, 70, 65, 66),
            &damage_core::IndividualValues::new(60, 60, 42, 0, 48, 54),
            &damage_core::parse_nature_modifier(Some(nature_name)),
            damage_core::cultivation::Cultivation::pvp(),
            damage_core::RoundingMode::Normal,
        );
        assert_eq!(
            pet.spec.stats,
            PetStatsSpec {
                hp: expected.hp,
                attack: expected.attack,
                magic_attack: expected.magic_attack,
                defense: expected.defense,
                magic_defense: expected.magic_defense,
                speed: expected.speed,
            },
            "首领形态面板 = 同个体/性格/培养 + 首领种族值"
        );
        assert_eq!(pet.max_hp, old_max_hp, "max_hp 不重算（既有进化之力口径）");
    }

    #[test]
    fn warning_converts_once_on_direct_or_observed_leader_change() {
        for observed in [false, true] {
            let spec = BattlePetSpec {
                trait_name: Some("预警".into()),
                has_leader_form: true,
                leader_trait_name: Some("先知".into()),
                ..Default::default()
            };
            let mut pet = PetBattleState::new(spec, 1, 100, 0, 0);
            pet.trait_buffs.insert("预警".into(), 4);
            assert!(!pet.apply_observed_leader_form("其他"));
            assert_eq!(pet.trait_buffs.get("预警"), Some(&4));
            assert!(if observed { pet.apply_observed_leader_form("先知") } else { pet.transform_to_leader() });
            assert!(!pet.trait_buffs.contains_key("预警"));
            assert!(!pet.transform_to_leader());
            assert_eq!(pet.trait_buffs.get("先知"), Some(&4));
        }
    }

    /// ADR-484：协议观测到首领形态特性名时按方向应用（只命中首领特性才生效，幂等）。
    #[test]
    fn observed_leader_form_applies_only_on_leader_trait_match() {
        use crate::models::battle_pet_spec::{LeaderFormInfo, PetStatsSpec};
        let base = PetStatsSpec {
            hp: 100, attack: 50, magic_attack: 60, defense: 40, magic_defense: 50, speed: 60,
        };
        let leader_base = PetStatsSpec {
            hp: 100, attack: 90, magic_attack: 60, defense: 40, magic_defense: 50, speed: 60,
        };
        let spec = BattlePetSpec {
            name: "基础形态".to_string(),
            trait_name: Some("旧特性".to_string()),
            base_stats: base,
            ivs: Some(PetStatsSpec {
                hp: 60, attack: 60, magic_attack: 60, defense: 60, magic_defense: 60, speed: 60,
            }),
            level: 60,
            has_leader_form: true,
            leader_form_infos: vec![LeaderFormInfo {
                name: "首领形态".to_string(),
                trait_name: Some("溶解腐蚀".to_string()),
                types: vec!["water".to_string(), "poison".to_string()],
                base_stats: Some(leader_base),
            }],
            ..Default::default()
        };
        let mut pet = PetBattleState::new(spec, 1, 100, 0, 0);
        assert!(!pet.apply_observed_leader_form("毫不相关的特性"));
        assert!(!pet.is_leader_transformed);
        assert_eq!(pet.spec.trait_name.as_deref(), Some("旧特性"));
        assert!(pet.apply_observed_leader_form("溶解腐蚀"));
        assert!(pet.is_leader_transformed);
        assert_eq!(pet.spec.trait_name.as_deref(), Some("溶解腐蚀"));
        assert_eq!(pet.spec.base_stats, leader_base);
        assert_eq!(pet.spec.types, vec!["water".to_string(), "poison".to_string()]);
        let attack_after = pet.spec.stats.attack;
        assert!(!pet.apply_observed_leader_form("溶解腐蚀"), "已首领化幂等不重复应用");
        assert_eq!(pet.spec.stats.attack, attack_after);
    }

    /// ADR-484 复核 W：脏首领种族值（任维 ≤0）不进入「base 已换、面板未换」混合态。
    #[test]
    fn invalid_leader_base_stats_keeps_original_base_and_panel() {
        use crate::models::battle_pet_spec::{LeaderFormInfo, PetStatsSpec};
        let base = PetStatsSpec {
            hp: 100, attack: 50, magic_attack: 60, defense: 40, magic_defense: 50, speed: 60,
        };
        let dirty_leader_base = PetStatsSpec {
            hp: 0, attack: 90, magic_attack: 60, defense: 40, magic_defense: 50, speed: 60,
        };
        let spec = BattlePetSpec {
            name: "基础形态".to_string(),
            trait_name: Some("旧特性".to_string()),
            base_stats: base,
            ivs: Some(PetStatsSpec {
                hp: 60, attack: 60, magic_attack: 60, defense: 60, magic_defense: 60, speed: 60,
            }),
            level: 60,
            has_leader_form: true,
            leader_form_infos: vec![LeaderFormInfo {
                name: "首领形态".to_string(),
                trait_name: Some("溶解腐蚀".to_string()),
                types: vec!["water".to_string()],
                base_stats: Some(dirty_leader_base),
            }],
            ..Default::default()
        };
        let mut pet = PetBattleState::new(spec, 1, 100, 0, 0);
        let old_stats = pet.spec.stats;
        assert!(pet.apply_observed_leader_form("溶解腐蚀"));
        assert_eq!(pet.spec.base_stats, base, "脏 base 不替换原种族值");
        assert_eq!(pet.spec.stats, old_stats, "脏 base 不重算面板");
    }
}

impl PetBattleState {
    pub(crate) fn parameter_rules(&self) -> &crate::balance::BattleRules {
        static ORIGINAL: crate::balance::BattleRules = crate::balance::BattleRules::UPSTREAM;
        self.parameter_source.as_deref().unwrap_or(&ORIGINAL)
    }
}
