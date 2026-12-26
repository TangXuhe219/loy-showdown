use super::battle_skill_spec::BattleSkillSpec;

/// 退化链中的一阶形态（萌化/进化之力形态链，DBT-ENGINE-008 退化链专项）。
///
/// 对应 Dart `DevolutionStage`：链从**基础形态**到首领形态**前一位**逐阶排列
/// （首领形态不在链中，由 has_leader_form / leader_* 字段承载）。
/// 每阶携带名称 / 特性 / 六维——退化/进化时引擎据此切换形态表现。
#[derive(Debug, Default, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct DevolutionStage {
    /// 形态名（如"喵呜"；None = 名称不变，沿用链首/spec 名）。
    #[serde(default)]
    pub name: Option<String>,
    /// 该形态的特性名（None = 特性不变）。
    #[serde(default)]
    pub trait_name: Option<String>,
    /// 六维：HP。
    #[serde(default)]
    pub hp: i32,
    /// 六维：物攻。
    #[serde(default)]
    pub attack: i32,
    /// 六维：魔攻。
    #[serde(default)]
    pub magic_attack: i32,
    /// 六维：物防。
    #[serde(default)]
    pub defense: i32,
    /// 六维：魔防。
    #[serde(default)]
    pub magic_defense: i32,
    /// 六维：速度。
    #[serde(default)]
    pub speed: i32,
}

/// 分支进化首领形态信息（进化方向弹窗展示用）。
///
/// 对应 Dart `DevolutionStage` 的 name/traitName/types（进化方向弹窗卡片：
/// 形态名 + 特性名 + 属性标签）。引擎侧退化链数据缺失时为空，UI 兜底
/// [BattlePetSpec::leader_forms]（仅方向名）。
/// 正向进化目标形态（"腾挪/保卫/好象坏象"等直接进化型特性用）。
///
/// 对应 Dart `BattlePetSpec.evolutionForm`（复用 DevolutionStage 类型）+
/// `evolutionTraitName`：与退化链方向相反——描述当前形态**向前跃迁**到的目标
///（如棋棋 → 棋绮后，非首领形态）。引擎经
/// [crate::models::pet_battle_state::PetBattleState::transform_to_evolution_form]
/// 切换种族值/属性/名称/特性并重算 maxHp。
///
/// 数据来源（客户端派生，对齐 Dart mapper 设计注释）：家族形态链中
/// 当前形态的**下一阶非首领形态**（按 evolutionStage 排序）；已是最终形态 → None。
#[derive(Debug, Default, Clone, serde::Serialize, serde::Deserialize)]
pub struct EvolutionForm {
    /// 目标形态名（如"棋绮后（黑子）"）。
    pub name: String,
    /// 目标形态特性名（如"渗透"；None = 特性不变）。
    pub trait_name: Option<String>,
    /// 目标形态属性列表（1~2 个，ElementType.name）。
    pub types: Vec<String>,
    /// 目标形态种族值六维（重算 maxHp 与伤害计算用）。
    pub stats: DevolutionStage,
}

#[derive(Debug, Default, Clone, serde::Serialize, serde::Deserialize)]
pub struct LeaderFormInfo {
    /// 首领形态展示名（如"圣光迪莫"）。
    pub name: String,
    /// 首领形态特性名（如"地脉馈赠"；缺失时 null）。
    pub trait_name: Option<String>,
    /// 首领形态属性列表（1~2 个，ElementType.name）。
    pub types: Vec<String>,
    /// 首领形态种族值六维（客户端图鉴 base_stats；首领化时按同个体/性格重算面板用）。
    /// 缺省 None = 旧快照/数据缺失（仅切特性/名称，不换面板）。
    #[serde(default)]
    pub base_stats: Option<PetStatsSpec>,
}

/// 精灵静态规格。
///
/// 对应 Dart 端的 [BattlePetSpec]，描述精灵在战斗中的静态属性。
#[derive(Debug, Default, Clone, serde::Serialize, serde::Deserialize)]
pub struct BattlePetSpec {
    /// 精灵唯一 ID。
    pub id: String,
    /// 形态稳定 ID（`pet_forms.form_uid`;预训练 species embedding 的查表键
    /// `pet:{form_uid}`,P2/ADR-058 AD-4。快照方言可缺省 → None,编码回退类型占位）。
    pub form_uid: Option<String>,
    /// 形态显示名（如「雪山附近的样子」）：同名多形态（4×卡瓦重）的**展示级**身份，
    /// 仅透传给 `PetPreviewSpec.form_name` 等展示面（联机对手阵容预览），
    /// 引擎规则/结算不消费（L1-018：非规则值）。协议 `PetSpec.form_name` → `convert_pet`
    /// 灌入；快照方言无此字段 → None（本地对战预览走客户端合成，不经本字段）。
    #[serde(default)]
    pub form_name: Option<String>,
    /// 精灵名称。
    pub name: String,
    /// 精灵属性列表。
    pub types: Vec<String>,
    /// 等级。
    pub level: i32,
    /// 特性名称。
    pub trait_name: Option<String>,
    /// 特性稳定 uid（`traits.trait_uid`，ADR-262 身份口径）：同名不同效果特性的
    /// **权威判别键**（如「游戏的本质」一阶 1~6 / 二阶 1~20 两行）。
    /// 缺省 None = 旧快照/未注入客户端，由特性实现按形态名兜底
    /// （见 [`crate::models::dice_effect::stage_of`]）。
    pub trait_uid: Option<String>,
    /// 携带的技能列表。
    pub skills: Vec<BattleSkillSpec>,
    /// **可学习技能池**（ADR-294 AD-6）：变形技（复写/取念/借用）候选与
    /// 「夺目/多人宿舍」授予候选的来源。空 = 只有携带面（引擎回退 `skills`）。
    ///
    /// 由 [`crate::models::battle_state::BattleState::new`] 单点灌入
    /// `state.skill_pools`；客户端/服务端只负责把观测到的学习面填进来，
    /// 禁止在各端自建候选池（L1-016）。
    pub skill_pool: Vec<BattleSkillSpec>,
    /// 性格名称。
    pub nature_name: Option<String>,
    /// 首领形态特性名称。
    pub leader_trait_name: Option<String>,
    /// 是否有首领形态。
    pub has_leader_form: bool,
    /// 是否有分支进化。
    pub has_branch_evolution: bool,
    /// 初始进化索引。
    pub initial_evolution_index: Option<i32>,
    /// 退化链（萌化/进化之力形态链，DBT-ENGINE-008 退化链专项）：
    /// 从**基础形态**到首领形态**前一位**逐阶排列（首领形态不在链中，
    /// 由 has_leader_form / leader_* 字段承载）。None = 无退化链。
    ///
    /// 数据来源：协议 `PetSpec.devolution_chain`（服务端从种子库 pet_forms
    /// 家族链构建；当前填充端未接，见台账 DBT-ENGINE-008 M 段）。
    pub devolution_chain: Option<Vec<DevolutionStage>>,
    /// 分支进化首领形态展示名列表（对应 Dart `spec.leaderForms` 的 name 集合）。
    ///
    /// 仅供 UI 展示进化方向弹窗（分支进化暂停时填充
    /// [crate::models::battle_state::PendingEvolutionDirection::directions]）。
    /// 引擎侧无退化链/形态名数据时为 None，UI 端自行兜底（如"方向N"或 DB 查询）。
    pub leader_forms: Option<Vec<String>>,
    /// 分支进化首领形态完整信息（进化方向弹窗卡片：形态名 + 特性名 + 属性标签；
    /// 对齐 Dart `DevolutionStage`）。退化链数据缺失时为空，UI 兜底 [Self::leader_forms] 名称。
    pub leader_form_infos: Vec<LeaderFormInfo>,
    /// 自然萌化上限。
    pub natural_moe_cap: i32,
    /// For locally precomputed panels, keep raw stats and elements by stage.
    /// （随 `BattleState` 进 postcard 快照：空 Vec 也须写出长度，不得 `skip_serializing_if` 省略。）
    #[serde(default)]
    pub stage_bases: Vec<(PetStatsSpec, Vec<String>)>,
    /// 血脉系别。
    pub bloodline_element: Option<String>,
    /// 血脉类型。
    pub bloodline_type: Option<String>,
    /// 体重（kg，可空；数据未注入时为 None，体重技能降级用基础威力）。
    pub weight: Option<f64>,
    /// 正向进化目标形态（特性触发 transform_to_evolution_form 用；
    /// None = 该精灵无正向进化型特性）。缺省旧客户端行为不变。
    pub evolution_form: Option<EvolutionForm>,
    /// 咕噜球类型（仅"契约的形状"特性精灵；入场时由 [super::QiYueDeXingZhuangTrait] 施加效果）。
    pub ball_type: Option<crate::models::ball_type::BallType>,
    /// 六项种族值/实际属性（供 damage-core 结算伤害与速度判定）。
    pub stats: PetStatsSpec,
    /// 六项**种族值**（未乘个体值/性格的原始种族值）。
    ///
    /// 仅用于浮窗伤害范围推断：受击方（敌方）真实 IV×性格 未知时，引擎以
    /// [Self::base_stats] + [Self::level] 重算各配置组合的实际六维
    /// （[super::super::engine::battle_engine::enumerate_defender_stat_variants]）。
    /// 未注入时全 0 → 不参与范围枚举（回退单值/旧变体通道）。
    pub base_stats: PetStatsSpec,
    /// 六项**公式个体值**（0~60，与 `stats` 面板同口径；客户端按星级换算后下发）。
    ///
    /// Some = 已知配置（本地队伍/导入配置）→ `battle_level` 变化时按
    /// `base_stats + ivs + nature_name + PVP 培养` 全量重算六维（ADR-383）；
    /// None = 未注入（协议观测/旧客户端）→ 回退 60 级面板等比缩放
    /// （DBT-ENGINE-046 残余③）。
    pub ivs: Option<PetStatsSpec>,
}

/// 六项属性（与 damage-core 的 PetStats 保序对齐）。
///
/// 由种子库 pet_forms 行注入（ai_bridge 快照 → spec），
/// 供 `BattleEngine::calculate_skill_damage` 与先后手速度判定使用。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct PetStatsSpec {
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
}