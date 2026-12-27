// 共享快照 DTO + 战斗状态组装（AI 军师 / 本地对战会话共用前端）
//
// 历史：ffi（ai_bridge 模块）与 wasm（battle_session 前半部）各自维护
// SnapBattle 快照 DTO 与 build_state 组装逻辑，字段集已按各自前端方言演进
// （ffi 独有 base_stats / 侧级 resonance_magic+current_idx；wasm 独有
// ball_type / leader_form_infos / has_branch_evolution / 战斗级
// my_resonance_magic 等字段）。本模块以**字段超集 + serde default** 统一：
// - 两端既有快照 JSON 逐字段解析结果不变（缺省键 → None/false/0，serde 忽略
//   既有端不认识的键，两端方言互不破坏）
// - 组装逻辑单点实现（L1-018 初始能量/上限/初始生命百分比派生只此一处），
//   平台差异经回退链吸收：战斗级键（wasm 方言）优先、侧级键（ffi 方言）兜底，
//   各端快照只含本端键 → 回退结果与各自历史行为逐位一致
// - 会话序列化 / step 协议已实质分叉（ffi ParsedAction 暂停协议 vs wasm
//   resolve_* 交互协议），**不在本模块收敛**，保留各端（AD-2 / AD-4.1）
//
// [L1-018] 能量规则唯一真相源 = TraitRegistry：初始能量 = 上限满能量入场；
// 特性覆写（地脉初始 0 / 多人宿舍上限 999 / 盘根木初始 HP 10%）由引擎查表派生，
// 快照入参不接收规则结果值（energy / energy_cap）。

use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_event::BattleEvent;
use battle_core::models::battle_pet_spec::BattlePetSpec;
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::battle_state::{BattleSide, BattleState};
use battle_core::models::battle_team_spec::BattleTeamSpec;
use battle_core::models::pet_battle_state::PetBattleState;

/// 技能快照。
///
/// 技能**判定字段**（`max_hits` ~ `is_common`，2026-09-21 补齐）：这些字段由
/// `BattleSkillSpec` 驱动引擎机制（蓄力 / 连击 / 打断 / 迸发 / 应对 / 迅捷），
/// 此前本 DTO 只收 6 个基础字段且 serde 默认忽略未知键 → 客户端即便上报也**静默丢弃**，
/// 本地对战（Web/Windows 经 WASM、Android 经 FFI 含悬浮助手）恒按「无标记技能」结算
/// （用户实证：蓄力技能一回合直接释放）。现与原 `SkillSpec`（在线对战契约
/// `battle-protocol::models::skill_spec`）逐字段对齐，全部 `#[serde(default)]`
/// 保持旧客户端兼容（缺键 → 与原行为逐位一致）。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SnapSkill {
    pub name: String,
    pub power: i32,
    #[serde(rename = "type")]
    pub type_: String,
    pub category: String,
    #[serde(default)]
    pub priority: i32,
    #[serde(default)]
    pub energy_cost: i32,
    /// 最大连击数（None = 非连击技能）。
    #[serde(default)]
    pub max_hits: Option<i32>,
    /// 是否有附加效果。
    #[serde(default)]
    pub has_additional_effects: bool,
    /// 传动值。
    #[serde(default)]
    pub transmission: i32,
    /// 是否有迸发效果。
    #[serde(default)]
    pub has_burst: bool,
    /// 应对类型（"none" / "counter_attack" / "counter_defense" / "counter_status"）。
    #[serde(default)]
    pub counter_type: String,
    /// 是否为连击技能。
    #[serde(default)]
    pub is_combo: bool,
    /// 是否为打断技能。
    #[serde(default)]
    pub is_interrupt: bool,
    /// 是否为蓄力技能（需先蓄力 1 回合，下回合释放）。
    #[serde(default)]
    pub is_charge_skill: bool,
    /// 是否为迅捷技能。
    #[serde(default)]
    pub is_swift: bool,
    /// 是否为通用技能。
    #[serde(default)]
    pub is_common: bool,
    /// 巧变范围（2026-09-21 新增）：`{type, category, special}`，缺省 null = 非巧变技能。
    ///
    /// 形状与 `skills.qiao_bian_scope` 列（JSON 字符串）/ 数据包
    /// `skills.json.qiao_bian_scope` 对象 / 在线协议 `SkillSpec.qiao_bian_scope` 一致，
    /// 直接复用引擎模型 `battle_core::QiaoBianScope`（serde 字段全 `#[serde(default)]`，
    /// 旧客户端缺键 → None，与原行为一致）。
    #[serde(default)]
    pub qiao_bian_scope: Option<battle_core::models::qiao_bian_scope::QiaoBianScope>,
    /// 技能自带冷却（面板回合数；0/缺省 = 无自带冷却）。
    ///
    /// 数据源 `skills.self_cooldown` → 数据包 `skills.json.self_cooldown`（2026-09-25 新增）。
    /// 缺键 → 0，与原行为逐位一致。
    #[serde(default)]
    pub self_cooldown: i32,
}

/// 六项**种族值**（未乘个体值/性格的原始值）。
///
/// 仅浮窗伤害范围枚举消费（ffi 方言）：受击方（敌方）真实 IV×性格 未知时，引擎以
/// 种族值 + 等级重算各配置组合的实际六维（
/// `battle_core::engine::battle_engine::enumerate_defender_stat_variants`）。
/// **不注入**则整块缺省（全 0）→ 范围枚举回退旧变体通道，不 panic。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SnapBaseStats {
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
}

/// 分支进化首领形态信息快照（wasm 方言；进化方向弹窗卡片：形态名 + 特性名 + 属性标签；
/// 对齐 Flutter DevolutionStage；退化链数据缺失时为空，前端兜底 leader_forms 名称）。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SnapLeaderFormInfo {
    /// 首领形态展示名（如"圣光迪莫"）。
    #[serde(default)]
    pub name: String,
    /// 首领形态特性名（缺失时 null）。
    #[serde(default)]
    pub trait_name: Option<String>,
    /// 首领形态属性列表（1~2 个）。
    #[serde(default)]
    pub types: Vec<String>,
    /// 首领形态种族值六维（图鉴 base_stats；首领化面板重算用；缺省 = 旧快照不换面板）。
    #[serde(default)]
    pub base_stats: Option<SnapBaseStats>,
}

/// 精灵快照（ffi / wasm 两方言的**字段超集**；全部扩展字段 `#[serde(default)]`，
/// 既有快照 JSON 解析结果逐字段不变）。
/// 退化链中的一阶形态（快照方言，镜像引擎 `battle_core` DevolutionStage）。
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct SnapDevolutionStage {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub trait_name: Option<String>,
    #[serde(default)]
    pub hp: i32,
    #[serde(default)]
    pub attack: i32,
    #[serde(default)]
    pub magic_attack: i32,
    #[serde(default)]
    pub defense: i32,
    #[serde(default)]
    pub magic_defense: i32,
    #[serde(default)]
    pub speed: i32,
}

/// 正向进化目标形态（快照方言；对齐引擎 `battle_core` `EvolutionForm`）。
///
/// 结构 = 退化阶段 + 属性（type1/type2）——退化链方言不带属性，而正向进化
/// 需要切换 `spec.types`，故独立结构（设计镜像协议 `DevolutionStageSpec`）。
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct SnapEvolutionForm {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub trait_name: Option<String>,
    /// 目标形态属性（type1 必填，type2 可空）。
    #[serde(default)]
    pub type1: String,
    #[serde(default)]
    pub type2: Option<String>,
    #[serde(default)]
    pub hp: i32,
    #[serde(default)]
    pub attack: i32,
    #[serde(default)]
    pub magic_attack: i32,
    #[serde(default)]
    pub defense: i32,
    #[serde(default)]
    pub magic_defense: i32,
    #[serde(default)]
    pub speed: i32,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SnapPet {
    pub name: String,
    /// 形态稳定 ID（species embedding 查表键 `pet:{form_uid}`,P2/ADR-058 AD-4;
    /// 旧客户端缺省 None → 编码回退类型占位,逐位兼容）。
    #[serde(default)]
    pub form_uid: Option<String>,
    #[serde(default)]
    pub types: Vec<String>,
    /// 特性名（供引擎特性系统消费，可为空）。
    #[serde(default)]
    pub trait_name: Option<String>,
    /// 特性稳定 uid（`traits.trait_uid`，ADR-262 身份口径；同名不同效果特性
    /// 的权威判别键，如「游戏的本质」1~6 / 1~20）。缺省 None = 旧客户端，
    /// 引擎按形态名兜底。
    #[serde(default)]
    pub trait_uid: Option<String>,
    /// 等级（个体配置；缺省 100，与引擎既有默认一致）。
    #[serde(default = "default_level")]
    pub level: i32,
    #[serde(default)]
    pub hp: i32,
    #[serde(default)]
    pub skills: Vec<SnapSkill>,
    /// 技能面可信度（ADR-263）：缺省 = `"carried"`（真值面，旧客户端/训练口径不变）；
    /// `"assumed"` = 图鉴学习面 / PVP 使用率 / 默认配装推测面 —— 只可展示与对手推演，
    /// 决策层（军师 / 军师上下文）见 `assumed` 即停发，禁止据此推荐未携带技能。
    #[serde(default)]
    pub skill_face_source: Option<String>,
    /// B3（2026-10-27 · 审计 B3-1）：可学习技能池（夺目等「授予池」数据源）。
    /// 缺省 None → 引擎回退用 `skills`（携带技）当池 = 授予候选为空（旧行为）。
    /// 客户端从本地图鉴学习面取全量（Android PetRepository.skillsForFormWithMethod）。
    #[serde(default)]
    pub skill_pool: Option<Vec<SnapSkill>>,
    /// 六项属性（种族值/实际属性，供伤害结算与速度判定；缺省 0 = 引擎兜底）。
    #[serde(default)]
    pub attack: i32,
    #[serde(default)]
    pub magic_attack: i32,
    #[serde(default)]
    pub defense: i32,
    #[serde(default)]
    pub magic_defense: i32,
    #[serde(default)]
    pub speed: i32,
    /// 性格名（如 "固执"；供快照回填与展示；引擎结算不直接消费，
    /// 未知配置枚举只消费修正对，不消费名称）。
    #[serde(default)]
    pub nature_name: Option<String>,
    /// 血脉系别（如 "fire"）；首领血脉时为 None。
    #[serde(default)]
    pub bloodline_element: Option<String>,
    /// 血脉类型（"type" = 系别血脉 / "leader" = 首领血脉）；无血脉时 None。
    #[serde(default)]
    pub bloodline_type: Option<String>,
    /// 是否有分支进化（多首领形态 → 进化之力需选择方向，对齐 Flutter hasBranchEvolution）。
    #[serde(default)]
    pub has_branch_evolution: bool,
    /// 分支进化首领形态展示名（进化方向弹窗方向列表；无数据时前端兜底）。
    /// ffi 方言可传 null / 缺省；wasm 方言恒传数组。
    #[serde(default)]
    pub leader_forms: Option<Vec<String>>,
    /// 分支进化首领形态完整信息（wasm 方言；进化方向弹窗卡片用；无数据时空数组）。
    #[serde(default)]
    pub leader_form_infos: Vec<SnapLeaderFormInfo>,
    /// 正向进化目标形态（腾挪/保卫/好象坏象 特性用；客户端从家族链"下一阶非首领形态"派生）。
    /// 缺省 None = 无正向进化型特性（旧客户端行为不变）。
    #[serde(default)]
    pub evolution_form: Option<SnapEvolutionForm>,
    /// 体重（**kg**，引擎挡位口径；官方区间中值，克→kg 由客户端构建器换算）。
    /// 以重制重/吨位压制/砂糖弹球 体重挡位消费；缺省 None → 降级基础威力。
    /// 旧客户端缺省 None 行为不变。
    #[serde(default)]
    pub weight: Option<f64>,
    /// 首领化特性名（单首领形态家族直传；transform_to_leader 特性切换消费）。
    /// 分支进化（多首领形态）可留 None——引擎按玩家所选方向从 leader_form_infos
    /// 取对应形态的特性/名称/属性（对齐 Dart effectiveTraitName）。
    /// 旧客户端缺省 None → 无首领形态数据时行为不变（仅翻标记不切特性）。
    #[serde(default)]
    pub leader_trait_name: Option<String>,
    /// 咕噜球类型（wasm 方言，仅"契约的形状"特性精灵，如 "normal"/"prism"）；无球时 None。
    /// 容错接收：字符串 → 引擎 BallType 枚举（无球/非法值 → None，特性入场不触发）。
    #[serde(default)]
    pub ball_type: Option<String>,
    /// 退化链（DBT-ENGINE-008 退化链专项）：从基础形态到首领形态前一位逐阶排列。
    /// wasm/ffi 方言扩展；旧客户端缺省空 → 无退化链（evolve/retreat 不触发）。
    #[serde(default)]
    pub devolution_chain: Vec<SnapDevolutionStage>,
    /// 初始进化索引（进入战斗时的形态位；缺省 None → 引擎按链末尾懒初始化）。
    #[serde(default)]
    pub initial_evolution_index: Option<i32>,
    /// 是否为「未确定占位槽」（首发面板预留的随机/空槽，对局中才知道真实精灵）。
    ///
    /// 语义（2026-09-10 对局补槽）：占位仅用于**槽位序号对齐**（数组下标 = 面板槽位），
    /// **不参与任何战斗计算**（换人候选 / AI 动作 / 后备特征 / 存活统计均排除，
    /// 见 `PetBattleState::is_placeholder`）。对局中识别到真实精灵后，
    /// 由边界层 `upsert_side_pet` 原位替换为确定精灵，即恢复正常参战。
    /// 缺省 false（旧客户端不受影响）。
    #[serde(default)]
    pub is_placeholder: bool,
    /// 六项种族值（ffi 方言，浮窗伤害范围枚举消费；缺省 None = 未注入，回退单值通道）。
    #[serde(default)]
    pub base_stats: Option<SnapBaseStats>,
    /// 六项**公式个体值**（0~60，与面板同口径；客户端已按星级换算）。
    ///
    /// Some = 已知个体配置（本地队伍 / 已导入配置）；None = 未注入（协议观测 /
    /// 旧客户端）。等级变化时引擎优先用它 + 种族值 + 性格全量重算六维；
    /// None 才回退「60 级面板等比缩放」（ADR-383 / DBT-ENGINE-046）。
    #[serde(default)]
    pub ivs: Option<SnapBaseStats>,
    /// 协议实例锚（ADR-178）：0x1316/0x131a creature `f1` = entity_id（与 0x132c
    /// roster 行 `entity` 同空间，ADR-114 实测簇绑定 100%）。**身份键，非显示属性**——
    /// 桌面镜像会话用它做宠物定位（替代名字模糊匹配）；缺省 None = 协议锚缺席
    /// （旧客户端 / 中盘启动），调用方回落名字链。引擎核心不消费本字段
    /// （实例锚是镜像方言关注点，落在 wasm 会话层，L1-016）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entity_id: Option<u64>,
}

/// 单方快照。
///
/// `resonance_magic` / `current_idx` 为 ffi 方言（侧级）；wasm 方言的同语义字段
/// 在 [SnapBattle] 战斗级（`my_resonance_magic` / `my_current_idx` / ...）。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SnapSide {
    #[serde(default)]
    pub pets: Vec<SnapPet>,
    /// 共鸣魔法名称（"光合治愈"/"愿力强化"/"进化之力"；null = 未携带）。
    #[serde(default)]
    pub resonance_magic: Option<String>,
    /// 当前出战精灵索引（首发）。对齐参考端语义：队伍槽序恒定、首发/换人只改
    /// current_idx（引擎侧 `BattleSide::current_idx`），**快照 pets 顺序即槽位顺序、
    /// 客户端不得把首发移到数组最前**。缺省 None = 0（第 1 只出战，兼容旧客户端）。
    #[serde(default)]
    pub current_idx: Option<i32>,
    /// 该侧初始命格覆写（ADR-113 选秀反制模式：3v3 固定 2 命格）。
    /// 缺省 None = `BattleSide::INITIAL_LIVES`（PVP 默认 4，规则唯一真源 L1-018），
    /// 旧快照/既有模式零迁移；取值 ≤0 视为非法、按缺省回落（防御性，不 panic）。
    #[serde(default)]
    pub lives: Option<i32>,
}

/// 简化战斗快照（AI 军师输入 / 本地对战开局）。
///
/// 共鸣魔法与首发索引支持两方言：wasm 战斗级字段与 ffi 侧级字段并存，
/// 组装时战斗级优先、侧级兜底（各端快照只含本端键 → 行为与各自历史一致）。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SnapBattle {
    pub my: SnapSide,
    pub enemy: SnapSide,
    /// 「狂欢开始」随机精灵池（DBT-ENGINE-008 N 段：Web 从图鉴构建——
    /// 最高阶非首领形态；预构建 6 只 = 双方舟各 3，单舟只取前 3，余量无害）。
    /// 候选培养字段契约（公开仓 issue #522，2026-12-26）：每只候选可带 `ivs`
    /// （六项公式个体值）+ `nature_name` + `base_stats`，生成端一次性随机确定，
    /// 抽取/换入/返场沿用同一个体；缺省 None = 旧快照（等级变化回退面板缩放）。
    /// 「排除传说家族」待图鉴补家族级传说标记后接入（[PENDING·数据]：现状仅技能
    /// learn_method=legend 可判，家族无标记）。
    /// 空 = 无池（特性安全降级：仅克制伤害+25%）。
    #[serde(default)]
    pub random_pet_pool: Vec<SnapPet>,
    /// 我方当前出战精灵索引（首发，wasm 方言）。缺省 None = 0（兼容旧客户端）。
    #[serde(default)]
    pub my_current_idx: Option<i32>,
    /// 敌方当前出战精灵索引（首发，wasm 方言）；语义同上。
    #[serde(default)]
    pub enemy_current_idx: Option<i32>,
    /// 主场方索引（wasm 方言，0=my / 1=enemy，回合末先结算特性与状态效果）；缺省 None（引擎默认）。
    #[serde(default)]
    pub home_side_idx: Option<u8>,
    /// 我方共鸣魔法类型（wasm 方言，"willpower_enhance"/"evolution_power"/"photosynthesis_heal"）；无则 None。
    #[serde(default)]
    pub my_resonance_magic: Option<String>,
    /// 敌方共鸣魔法类型（wasm 方言，同上）；无则 None。
    #[serde(default)]
    pub enemy_resonance_magic: Option<String>,
    /// 对局随机种子（2026-10-05 用户裁定：同速随机=真实随机）。Some = 显式种子
    /// （测试/自对弈/黄金回放，同种子重放逐位一致）；None = 实战局，build_state
    /// 内真实随机播种（不可预测）。CORR-BATTLE-001 修订。
    #[serde(default)]
    pub rng_seed: Option<u64>,
}

/// 快照缺省等级（60 级 = 真实 PVP 平衡口径；2026-10-25 公式 v2 拍板统一，
/// 旧缺省 100 会使未显式传等级的快照——如悬浮助手真实对局链——伤害等级系数
/// 虚高 ~49%；个体配置仍可显式覆写）。
fn default_level() -> i32 {
    damage_core::cultivation::PVP_LEVEL
}

/// SnapSkill → 引擎技能规格（E1 假设技能预览也需要：候选技能不在 runtime_skills
/// 里，必须从外部 JSON 构造后走同一条引擎伤害路径）。pub 供 wasm/ffi 边界复用。
pub fn to_skill_spec(s: &SnapSkill) -> BattleSkillSpec {
    BattleSkillSpec {
        id: s.name.clone(),
        name: s.name.clone(),
        power: s.power,
        r#type: s.type_.clone(),
        category: s.category.clone(),
        priority: s.priority,
        energy_cost: s.energy_cost,
        // 技能判定字段（引擎机制依赖；缺省值与原行为一致，见 SnapSkill 注释）
        max_hits: s.max_hits,
        has_additional_effects: s.has_additional_effects,
        transmission: s.transmission,
        has_burst: s.has_burst,
        counter_power_preapplied: false,
        counter_type: s.counter_type.clone(),
        is_combo: s.is_combo,
        is_interrupt: s.is_interrupt,
        is_charge_skill: s.is_charge_skill,
        is_swift: s.is_swift,
        is_common: s.is_common,
        qiao_bian_scope: s.qiao_bian_scope.clone(),
        self_cooldown: s.self_cooldown,
        // PR #492 新增的数据管线标志（传说专属排除 / 相邻槽加成）；SnapSkill 契约未携带，缺省 false。
        dynamic_neighbors: false,
        legendary_exclusive: false,
    }
}

/// 快照 → (静态规格列表, 运行时精灵列表)。
///
/// **数组下标 = 首发面板槽位序号**（占位保位语义，2026-09-10 对局补槽）：
/// 面板按 6 槽下发，尚未确定的随机/空槽以 `is_placeholder` 占位下发；引擎侧
/// 数组长度与槽序恒定，对局中识别到真实精灵后经边界层 `upsert_side_pet` 原位替换。
pub fn to_specs(
    pets: &[SnapPet],
    registry: &battle_core::abilities::TraitRegistry,
) -> (Vec<BattlePetSpec>, Vec<PetBattleState>) {
    let mut specs = Vec::with_capacity(pets.len());
    let mut states = Vec::with_capacity(pets.len());
    for (i, p) in pets.iter().enumerate() {
        let (spec, state) = build_pet(p, i, registry);
        specs.push(spec);
        states.push(state);
    }
    (specs, states)
}

/// 单个快照精灵 → (静态规格, 运行时精灵)。`slot_idx` = 引擎侧槽位下标。
///
/// 开局初始化（[to_specs]）与对局中补槽（边界层 `upsert_side_pet`）共用本函数，
/// 保证两条路径的初始值派生完全一致（L2-011：避免两处重复搭建）。
pub fn build_pet(
    p: &SnapPet,
    slot_idx: usize,
    registry: &battle_core::abilities::TraitRegistry,
) -> (BattlePetSpec, PetBattleState) {
    let i = slot_idx;
    let spec = BattlePetSpec {
        id: format!("{}_{}", p.name, i),
        form_uid: p.form_uid.clone(),
        // 快照方言无形态显示名字段（本地对战预览走客户端合成，不经此字段）。
        form_name: None,
        name: p.name.clone(),
        types: p.types.clone(),
        level: p.level,
        trait_name: p.trait_name.clone(),
        // 特性 uid（ADR-262 身份口径）：同名不同效果特性判别键透传（缺省 None → 引擎兜底）
        trait_uid: p.trait_uid.clone(),
        nature_name: p.nature_name.clone(),
        // 血脉（血脉技能门控 + 愿力强化/进化之力共鸣魔法依赖）
        bloodline_element: p.bloodline_element.clone(),
        bloodline_type: p.bloodline_type.clone(),
        // 分支进化（进化方向弹窗依赖：多首领形态 → 进化之力暂停选择方向）。
        // leader_forms 保持 Option 原样透传（None 与 Some(空) 引擎行为等价：
        // 进化暂停由 has_branch_evolution 门控，方向名消费处 unwrap_or_default）。
        has_branch_evolution: p.has_branch_evolution,
        // has_leader_form：家族存在首领形态（leader_forms 非空）→ 进化之力可实际首领化。
        // 此前恒 false（快照未承载）⇒ transform_to_leader 早退，进化之力无效果。
        has_leader_form: p.leader_forms.as_ref().map(|l| !l.is_empty()).unwrap_or(false),
        leader_forms: p.leader_forms.clone(),
        leader_form_infos: p
            .leader_form_infos
            .iter()
            .map(|f| battle_core::models::battle_pet_spec::LeaderFormInfo {
                name: f.name.clone(),
                trait_name: f.trait_name.clone(),
                types: f.types.clone(),
                base_stats: f.base_stats.as_ref().map(|b| {
                    battle_core::models::battle_pet_spec::PetStatsSpec {
                        hp: b.hp,
                        attack: b.attack,
                        magic_attack: b.magic_attack,
                        defense: b.defense,
                        magic_defense: b.magic_defense,
                        speed: b.speed,
                    }
                }),
            })
            .collect(),
        // 首领化特性名（transform_to_leader 特性切换；分支进化按方向从 infos 取）。
        // 此前快照方言未承载 ⇒ build_pet 恒 None ⇒ 本地对战首领化只翻标记不切特性。
        leader_trait_name: p.leader_trait_name.clone(),
        // 体重（kg）：体重挡位技能数据源（审计 P1 管线）
        weight: p.weight,
        // 正向进化目标形态（腾挪/保卫/好象坏象 特性触发源）
        evolution_form: p.evolution_form.as_ref().map(|f| {
            let mut types = Vec::new();
            if !f.type1.is_empty() {
                types.push(f.type1.clone());
            }
            if let Some(t2) = &f.type2 {
                types.push(t2.clone());
            }
            battle_core::models::battle_pet_spec::EvolutionForm {
                name: f.name.clone(),
                trait_name: f.trait_name.clone(),
                types,
                stats: battle_core::models::battle_pet_spec::DevolutionStage {
                    name: Some(f.name.clone()),
                    trait_name: f.trait_name.clone(),
                    hp: f.hp,
                    attack: f.attack,
                    magic_attack: f.magic_attack,
                    defense: f.defense,
                    magic_defense: f.magic_defense,
                    speed: f.speed,
                },
            }
        }),
        // 咕噜球（契约的形状入场效果）：字符串 → 引擎 BallType 枚举
        //（无球/非法值 → None，特性入场不触发）
        ball_type: p
            .ball_type
            .as_deref()
            .map(battle_core::models::ball_type::BallType::from),
        skills: p.skills.iter().map(to_skill_spec).collect(),
        // 可学习技能池（ADR-294 AD-6）：变形技（复写/取念/借用）与「夺目」授予的
        // 候选来源。缺省空 → `BattleState::new` 回退携带面（旧客户端语义不变）。
        skill_pool: p
            .skill_pool
            .as_ref()
            .map(|v| v.iter().map(to_skill_spec).collect())
            .unwrap_or_default(),
        // 退化链（DBT-ENGINE-008 退化链专项）：快照方言 → 引擎模型；
        // 空 = 无退化链（evolve/retreat 不触发）。
        devolution_chain: if p.devolution_chain.is_empty() {
            None
        } else {
            Some(
                p.devolution_chain
                    .iter()
                    .map(|s| battle_core::models::battle_pet_spec::DevolutionStage {
                        name: s.name.clone(),
                        trait_name: s.trait_name.clone(),
                        hp: s.hp,
                        attack: s.attack,
                        magic_attack: s.magic_attack,
                        defense: s.defense,
                        magic_defense: s.magic_defense,
                        speed: s.speed,
                    })
                    .collect(),
            )
        },
        initial_evolution_index: p.initial_evolution_index,
        // 六项属性注入（伤害结算/速度判定用；0 = 引擎兜底，与军师旧快照兼容）
        stats: battle_core::models::battle_pet_spec::PetStatsSpec {
            hp: p.hp,
            attack: p.attack,
            magic_attack: p.magic_attack,
            defense: p.defense,
            magic_defense: p.magic_defense,
            speed: p.speed,
        },
        // 六项**种族值**（浮窗伤害范围枚举用；缺省全 0 = 未注入 → 引擎回退单值通道）
        base_stats: p
            .base_stats
            .as_ref()
            .map(|b| battle_core::models::battle_pet_spec::PetStatsSpec {
                hp: b.hp,
                attack: b.attack,
                magic_attack: b.magic_attack,
                defense: b.defense,
                magic_defense: b.magic_defense,
                speed: b.speed,
            })
            .unwrap_or_default(),
        // 六项**公式个体值**（ADR-383：等级变化时全量重算六维；None = 回退面板缩放）
        ivs: p
            .ivs
            .as_ref()
            .map(|v| battle_core::models::battle_pet_spec::PetStatsSpec {
                hp: v.hp,
                attack: v.attack,
                magic_attack: v.magic_attack,
                defense: v.defense,
                magic_defense: v.magic_defense,
                speed: v.speed,
            }),
        ..Default::default()
    };
    let trait_name = p.trait_name.as_deref();
    let mut state = PetBattleState::new(
        spec.clone(),
        i as i32 + 1,
        p.hp.max(1),
        registry.initial_energy_for(trait_name),
        registry.energy_cap_for(trait_name),
    );
    // 初始生命百分比（特性覆写：盘根木 10%；默认 1.0 时保持 PetBattleState::new 满血语义）。
    let hp_percent = registry.initial_hp_percent_for(trait_name);
    if hp_percent < 1.0 {
        state.current_hp = ((p.hp.max(1) as f64) * hp_percent).round() as i32;
    }
    // 占位槽（首发面板预留的随机/空槽）：仅用于槽位序号对齐，不参与任何战斗
    // 计算；对局中经边界层 `upsert_side_pet` 原位替换为确定精灵后置 false。
    state.is_placeholder = p.is_placeholder;
    // ADR-263：技能面可信度随播种声明（缺省 carried = 旧客户端/训练口径不变）。
    state.skill_face_source =
        battle_core::models::SkillFaceSource::from_snapshot(p.skill_face_source.as_deref());
    (spec, state)
}

/// 组装最小 BattleState（自行新建规则注册表）；并以双方技能预填技能池（防引擎查找失败）。
///
/// 供**一次性推理**入口使用（如 AI 军师单次快照 → 建议，无会话）。
/// 实战会话请用 [build_state_with_registry]，把注册表存入会话整场复用（L1-015）。

/// 实战局随机种子（2026-10-05 CORR-BATTLE-001 修订：对局种子驱动随机）。
///
/// 熵源 = 当前时间纳秒 × 进程内建局计数器（AtomicU64 单调递增）× process::id
/// ——玩家不可知（无法读取服务/客户端的精确调用时刻与内部计数），实践不可预测。
/// 浏览器 wasm 环境时钟精度可能被降级（防时序侧信道），计数器与 pid 仍保跨局分歧；
/// 需更强熵时由绑定层经 `SnapBattle.rng_seed` 注入 JS `crypto.getRandomValues`。
pub fn random_battle_seed() -> u64 {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    // web_time：wasm 裸目标 std SystemTime::now 为 unimplemented（performance.now 替身）
    let nanos = web_time::SystemTime::now()
        .duration_since(web_time::SystemTime::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let c = COUNTER.fetch_add(1, Ordering::Relaxed) as u64;
    // wasm 裸目标无进程 API（std::process::id 为 unimplemented!）——native 专属熵，
    // wasm 靠纳秒（可能降精度）+ 计数器；更强熵走绑定层 rng_seed 注入（见 doc 注释）。
    #[cfg(not(target_arch = "wasm32"))]
    let pid = std::process::id() as u64;
    #[cfg(target_arch = "wasm32")]
    let pid = 0x5EED_C0DE;
    nanos
        .wrapping_mul(0x9E37_79B9_7F4A_7C15)
        .wrapping_add(c.wrapping_mul(0xBF58_476D_1CE4_E5B9))
        .wrapping_add(pid)
}

pub fn build_state(snap: &SnapBattle) -> BattleState {
    let registry = battle_core::abilities::TraitRegistry::default_registry();
    build_state_with_registry(snap, &registry)
}

/// 组装最小 BattleState（复用调用方传入的规则注册表）；并以双方技能预填技能池。
///
/// [L1-015] `default_registry` 开销非零：实战会话（`battle_start`）开局构建一次
/// 并存入会话，对局中补槽（`upsert_side_pet`）复用同一实例派生新精灵的初始能量 /
/// 能量上限 / 初始生命百分比（L1-018 数值规则单一真相源）。
///
/// 方言回退链（各端快照只含本端键 → 与各自历史行为逐位一致）：
/// - 共鸣魔法：战斗级 `my_resonance_magic`（wasm）优先，侧级 `my.resonance_magic`（ffi）兜底；
/// - 首发索引：战斗级 `my_current_idx` 优先，侧级 `my.current_idx` 兜底；
/// - 主场方：仅 wasm 方言携带（ffi 快照无此键 → None，引擎默认，与 ffi 历史一致）。
pub fn build_state_with_registry(
    snap: &SnapBattle,
    registry: &battle_core::abilities::TraitRegistry,
) -> BattleState {
    let (my_specs, my_states) = to_specs(&snap.my.pets, registry);
    let (en_specs, en_states) = to_specs(&snap.enemy.pets, registry);
    let mut side0 = BattleSide::new(
        BattleTeamSpec {
            player_id: "p1".into(),
            player_name: "p1".into(),
            pets: my_specs,
            resonance_magic: snap
                .my_resonance_magic
                .clone()
                .or_else(|| snap.my.resonance_magic.clone()),
            ..Default::default()
        },
        my_states,
    );
    let mut side1 = BattleSide::new(
        BattleTeamSpec {
            player_id: "p2".into(),
            player_name: "p2".into(),
            pets: en_specs,
            resonance_magic: snap
                .enemy_resonance_magic
                .clone()
                .or_else(|| snap.enemy.resonance_magic.clone()),
            ..Default::default()
        },
        en_states,
    );
    // 命格覆写（ADR-113 选秀反制 3v3 固定 2 命格）：缺省/非正值回落 INITIAL_LIVES
    // （默认 4），覆写不改变判负语义（faint_handler 读实例字段，天然生效）。
    if let Some(l) = snap.my.lives {
        if l > 0 {
            side0.lives = l;
        }
    }
    if let Some(l) = snap.enemy.lives {
        if l > 0 {
            side1.lives = l;
        }
    }
    let mut state = BattleState::new(vec![side0, side1]);
    // 对局随机播种（CORR-BATTLE-001 修订 v3）：显式种子=复现通道（测试/自对弈/回放）；
    // 缺省=真实随机（实战同速先后手不可预测，对齐游戏客户端）。
    state.rng_seed = snap.rng_seed.unwrap_or_else(random_battle_seed);
    // 「狂欢开始」随机精灵池：预构建为 PetBattleState（中性入场），触发时由
    // EffectContext::take_carnival_random_pets 取用并入队（DBT-ENGINE-008 N 段）。
    state.random_pet_pool = to_specs(&snap.random_pet_pool, registry)
        .1
        .into_iter()
        .enumerate()
        .map(|(i, mut ps)| {
            ps.instance_id += 1000 + i as i32;
            ps
        })
        .collect();
    // 当前出战索引（首发）：快照按队伍槽序下发，current_idx 由 build_state 注入
    // （默认 0 兼容旧端）；引擎换人只改 current_idx、数组永不移位（对齐参考端语义）。
    for (side_idx, want) in [
        (0usize, snap.my_current_idx.or(snap.my.current_idx)),
        (1, snap.enemy_current_idx.or(snap.enemy.current_idx)),
    ] {
        if let Some(idx) = want {
            if idx >= 0 && (idx as usize) < state.sides[side_idx].pets.len() {
                state.sides[side_idx].current_idx = idx as usize;
            }
        }
    }
    // 主场方（左右互搏 setup 阶段选择；回合末先结算特性与状态效果）
    if let Some(home) = snap.home_side_idx {
        state.home_side_idx = Some((home % 2) as usize);
    }
    // B3（2026-10-27）：快照显式技能池 → `spec.skill_pool`（`build_pet` 已灌），
    // 由 `BattleState::new` 单点写 `state.skill_pools`（ADR-294 AD-6，去除此处重复写入）。
    // 未携带 skill_pool 的旧客户端 → 空池 → 引擎回退携带技（旧行为）。
    // 下面只补全局技能池（按名替换 / 通用变形技能的查找面）。
    for side_idx in 0..2 {
        for pet in &state.sides[side_idx].pets {
            for s in &pet.spec.skills {
                state.global_skill_pool.insert(s.name.clone(), s.clone());
            }
        }
    }
    state
}

/// BattleAction → JSON（供 Kotlin / 前端消费）。
///
/// `emit_skill_choice`：ffi 契约恒输出 `skill_choice` 键（None → null）；
/// wasm 契约不输出该键。两形态各自与历史输出逐字节一致（AD-4.1）。
/// BattleEvent → JSON（对齐 battle-server wire 契约的 kind 命名与 payload 字段）。
///
/// 单点实现（L2-011）：ffi `battle_event_to_json` 与 wasm `finish_json.events`
/// 共用本函数，禁止各自复制（此前 wasm 缺失 ⇒ Web 结构化战报永不达，审计 P1）。
pub fn battle_event_to_json(e: &BattleEvent) -> serde_json::Value {
    use battle_core::models::battle_event::BattleEvent as BE;
    match e {
        BE::PhaseStart { phase_code, phase_label } => serde_json::json!({
            "kind": "phase_start",
            "phase_code": phase_code,
            "phase_label": phase_label,
        }),
        BE::Damage {
            attacker_id,
            defender_id,
            skill_id,
            skill_name,
            damage,
            defender_hp_after,
            hit_count,
            is_counter_success,
            countered_skill_category,
            derivation,
        } => {
            let mut v = serde_json::json!({
                "kind": "damage",
                "attacker_id": attacker_id,
                "defender_id": defender_id,
                "skill_id": skill_id,
                "skill_name": skill_name,
                "damage": damage,
                "defender_hp_after": defender_hp_after,
                "hit_count": hit_count,
                "is_counter_success": is_counter_success,
            });
            // ADR-373：被应对技能类别（仅应对成功方；空值不产键，旧消费方形状不变）。
            if let Some(c) = countered_skill_category {
                if let Some(obj) = v.as_object_mut() {
                    obj.insert("countered_skill_category".to_string(), serde_json::json!(c));
                }
            }
            // ADR-334：推演仅在采集到时产键（空值不产键 ⇒ 旧消费方与未采集路径形状不变）。
            if let Some(d) = derivation {
                if let (Some(obj), Ok(dv)) = (v.as_object_mut(), serde_json::to_value(d.as_ref())) {
                    obj.insert("derivation".to_string(), dv);
                }
            }
            v
        }
        BE::Faint { player_id, pet_id } => serde_json::json!({
            "kind": "faint", "player_id": player_id, "pet_id": pet_id,
        }),
        BE::Revive { player_id, pet_id, hp_after } => serde_json::json!({
            "kind": "revive", "player_id": player_id, "pet_id": pet_id, "hp_after": hp_after,
        }),
        BE::Switch { player_id, old_pet_id, new_pet_id } => serde_json::json!({
            "kind": "switch",
            "player_id": player_id,
            "old_pet_id": old_pet_id,
            "new_pet_id": new_pet_id,
        }),
        BE::Resonance { player_id, resonance_type } => serde_json::json!({
            "kind": "resonance", "player_id": player_id, "resonance_type": resonance_type,
        }),
        BE::LeaderTransform { player_id, pet_id } => serde_json::json!({
            "kind": "leader_transform", "player_id": player_id, "pet_id": pet_id,
        }),
        BE::FormTransform { player_id, pet_id } => serde_json::json!({
            "kind": "form_transform", "player_id": player_id, "pet_id": pet_id,
        }),
        BE::StatusApplied { pet_id, status_type, stacks } => serde_json::json!({
            "kind": "status_applied", "pet_id": pet_id, "status_type": status_type, "stacks": stacks,
        }),
        BE::StatusTick { pet_id, status_type, damage } => serde_json::json!({
            "kind": "status_tick", "pet_id": pet_id, "status_type": status_type, "damage": damage,
        }),
        BE::StatusCleared { pet_id } => serde_json::json!({
            "kind": "status_cleared", "pet_id": pet_id,
        }),
        BE::WeatherChanged { weather, turns } => serde_json::json!({
            "kind": "weather_changed", "weather": weather, "turns": turns,
        }),
        BE::MarkApplied { player_id, mark_type, stacks } => serde_json::json!({
            "kind": "mark_applied", "player_id": player_id, "mark_type": mark_type, "stacks": stacks,
        }),
        BE::MarkConsumed { player_id, mark_type, stacks } => serde_json::json!({
            "kind": "mark_consumed", "player_id": player_id, "mark_type": mark_type, "stacks": stacks,
        }),
        BE::StatStageChanged { pet_id, stat_name, delta } => serde_json::json!({
            "kind": "stat_stage_changed", "pet_id": pet_id, "stat_name": stat_name, "delta": delta,
        }),
        BE::TraitTriggered { pet_id, trait_name, effect_brief } => serde_json::json!({
            "kind": "trait_triggered", "pet_id": pet_id, "trait_name": trait_name, "effect_brief": effect_brief,
        }),
        BE::SkillUsed {
            player_id,
            pet_id,
            skill_id,
            skill_name,
            category,
            is_counter_success,
            countered_skill_category,
        } => {
            let mut v = serde_json::json!({
                "kind": "skill_used",
                "player_id": player_id,
                "pet_id": pet_id,
                "skill_id": skill_id,
                "skill_name": skill_name,
                "category": category,
                "is_counter_success": is_counter_success,
            });
            // ADR-373：被应对技能类别（仅应对成功方；空值不产键）。
            if let Some(c) = countered_skill_category {
                if let Some(obj) = v.as_object_mut() {
                    obj.insert("countered_skill_category".to_string(), serde_json::json!(c));
                }
            }
            v
        }
        // 「游戏的本质」骰子事件（S5，ADR-303）：掷点 / 对手切人消散。
        BE::DiceRolled { holder_side, holder_pet_id, roll, stage } => serde_json::json!({
            "kind": "dice_rolled",
            "holder_side": holder_side,
            "holder_pet_id": holder_pet_id,
            "roll": roll,
            "stage": stage,
        }),
        BE::DiceEffectsCleared { switching_side, cleared } => serde_json::json!({
            "kind": "dice_effects_cleared",
            "switching_side": switching_side,
            "cleared": cleared,
        }),
        // 2026-12-25：回合结算能源/治疗事件（与 battle-core session_replay kind 命名对齐）。
        BE::SettlementEnergy { pet_id, source, amount } => serde_json::json!({
            "kind": "settlement_energy",
            "pet_id": pet_id,
            "source": source,
            "amount": amount,
        }),
        BE::Healing { pet_id, source, amount } => serde_json::json!({
            "kind": "healing",
            "pet_id": pet_id,
            "source": source,
            "amount": amount,
        }),
    }
}

pub fn battle_action_to_json(a: &BattleAction, emit_skill_choice: bool) -> serde_json::Value {
    match a {
        BattleAction::UseSkill {
            skill_index,
            use_resonance,
            skill_choice,
        } => {
            if emit_skill_choice {
                serde_json::json!({
                    "type": "use_skill",
                    "skill_index": skill_index,
                    "use_resonance": use_resonance,
                    "skill_choice": skill_choice.map(|c| c.to_string()),
                })
            } else {
                serde_json::json!({
                    "type": "use_skill",
                    "skill_index": skill_index,
                    "use_resonance": use_resonance,
                })
            }
        }
        BattleAction::SwitchPet {
            pet_index,
            use_resonance,
        } => serde_json::json!({
            "type": "switch_pet",
            "pet_index": pet_index,
            "use_resonance": use_resonance,
        }),
        BattleAction::ResonanceOnly => serde_json::json!({ "type": "resonance_only" }),
        // 等待（眩晕时的空动作）：与 FFI / WASM 的 `action_from_json` 对称形状
        // `{"type":"wait"}`（无参数）。
        BattleAction::Wait => serde_json::json!({ "type": "wait" }),
    }
}

/// 难度档字符串 → [AiGrade]（`grade_config` 与 rollout 策略共用单点，禁止各自 match）。
///
/// ADR-453 D11：未知/空档位缺省 Standard（用户 2026-12-03 拍板）；Free 只作显式降级。
fn parse_grade(grade: &str) -> battle_ai::ai_config::AiGrade {
    match grade {
        "Elite" => battle_ai::ai_config::AiGrade::Elite,
        "Free" => battle_ai::ai_config::AiGrade::Free,
        _ => battle_ai::ai_config::AiGrade::Standard,
    }
}

/// 算力预算：Free / Standard / Elite → (时间预算 ms, 最大 rollout 回合数)。
pub fn grade_config(grade: &str) -> (u64, u32) {
    // 单点真相源 = battle_ai::ai_config::AiConfig 三档预设（2026-09-25 批3 收编；
    // 数值与历史硬编码逐值一致，行为零变更）。
    let config = battle_ai::ai_config::AiConfig::for_grade(parse_grade(grade));
    (config.time_limit_ms, config.max_rollout_turns)
}

/// 该难度档是否给军师 MCTS 挂启发式 rollout（ADR-298 D5）。
///
/// 口径与 [grade_config] 同源（`AiConfig::use_heuristic_rollout`）：
/// Standard/Elite = true，Free = false。军师侧构造 `AdvisorTimeConfig` 时消费，
/// 禁止在 FFI / WASM 各自写档位字符串。
pub fn grade_uses_heuristic_rollout(grade: &str) -> bool {
    battle_ai::ai_config::AiConfig::for_grade(parse_grade(grade)).use_heuristic_rollout
}

/// 技能是否为「明暗分支选择」技能（查询全局技能效果注册表）。
///
/// 供前端操作面板决定是否为该技能展示明/暗分支选择（对齐 Flutter
/// SkillEffectRegistry.resolve(name).isChoiceSkill）。
///
/// ⚠️ 仅覆盖**固有**选择技能（按技能名静态查询）；「这只精灵的这个技能因特性
/// 而有明暗」（A 类授予，如长久保存制法给聚能加暗分支）请用
/// [`skill_choice_pair`]（ADR-371 后弹面板判定的唯一依据是快照 `choices` 键）。
pub fn is_choice_skill(skill_name: &str) -> bool {
    battle_core::abilities::SkillEffectRegistry::default_registry()
        .resolve(skill_name)
        .map(|e| e.is_choice_skill())
        .unwrap_or(false)
}

/// [`skill_choice_pair`] 的产物：`choices` 为空 = 该技能（对该精灵）无明暗选择。
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct SkillChoicePair {
    /// 分支集合（`["light","dark"]` 或空；数组形态与 wire `LegalSkillChoice.choices` 对齐）。
    pub choices: Vec<&'static str>,
    /// 明分支效果描述（固有 → 注册表；授予 → 特性文案；无分支 → None）。
    pub light_description: Option<String>,
    /// 暗分支效果描述。
    pub dark_description: Option<String>,
}

const LIGHT_DARK: [&str; 2] = ["light", "dark"];

/// 无授予查询的 hooks（全默认空实现）：[`skill_choice_pair`] 传它 = 只做**固有**
/// 判定。快照侧**场下精灵**用（授予只对当前出战精灵有意义，见函数文档）；
/// AbilityHooks 全方法默认空体，空 impl 即合法。
pub struct NoGrantHooks;
impl battle_core::abilities::AbilityHooks for NoGrantHooks {}

/// 某侧精灵的某技能是否有明/暗分支选择——**两级判定唯一实现**（ADR-371）。
///
/// 判定顺序与 `LegalActionGenerator` / battle-server `legal_choices` 原内联逻辑一致
/// （L1-016：wire 与快照均委托本函数，禁止再各写一份）：
/// ① 固有选择技能（`SkillEffect.is_choice_skill`，描述走 `get_choice_description`）
///    ——固有优先，避免固有 + 授予叠加产出 4 变体；
/// ② A 类特性授予（`AbilityHooks::get_granted_skill_choice`，如「长久保存制法」
///    给聚能授予暗分支偷能）——**按 state 查询**，能表达静态按名查询做不到的
///    「该精灵因特性而有明暗」。
/// 都无 ⇒ `choices` 为空。
///
/// [hooks] 传 `TraitAwareHooks` 时按 `side_idx` 解析**当前出战精灵**特性（含
/// 铭记于月亮偷取的组合特性）；因此**授予分支只对当前出战精灵有意义**——
/// 快照侧对场下精灵只做固有查询（行动只发生在出战精灵上；换人后快照重算自动更新）。
///
/// [effect_registry]/[hooks] 由调用方注入（wire 传 engine 的注册表与 hooks，
/// state_json 传快照级实例），与各自改造前行为等价。
pub fn skill_choice_pair(
    state: &BattleState,
    side_idx: usize,
    skill: &BattleSkillSpec,
    effect_registry: &battle_core::abilities::SkillEffectRegistry,
    hooks: &dyn battle_core::abilities::AbilityHooks,
) -> SkillChoicePair {
    use battle_core::models::skill_choice::SkillChoice;
    // ① 固有选择技能 → 描述来自 SkillEffect。
    if let Some(effect) = effect_registry.resolve(&skill.name) {
        if effect.is_choice_skill() {
            return SkillChoicePair {
                choices: LIGHT_DARK.to_vec(),
                light_description: effect.get_choice_description(SkillChoice::Light),
                dark_description: effect.get_choice_description(SkillChoice::Dark),
            };
        }
    }
    // ② A 类特性附加选择 → 描述来自 SkillChoiceGrant。
    if let Some(grant) = hooks.get_granted_skill_choice(state, side_idx, skill) {
        return SkillChoicePair {
            choices: LIGHT_DARK.to_vec(),
            light_description: Some(grant.light_description),
            dark_description: Some(grant.dark_description),
        };
    }
    SkillChoicePair::default()
}

/// MCTS 无从生成可用回合动作（对局已分胜负 / 引擎暂停等待玩家输入）。
pub fn paused_awaiting_input(state: &BattleState) -> bool {
    if state.winner.is_some() {
        return true;
    }
    if state.pending_switch.as_ref().is_some_and(|p| p.choice.is_none()) {
        return true;
    }
    if state
        .pending_evolution_direction
        .as_ref()
        .is_some_and(|p| p.choice.is_none())
    {
        return true;
    }
    if state.needs_skill_reselection || state.pause_after_resonance {
        return true;
    }
    false
}

/// 兜底动作（技能池首个威力 > 0 的技能；无则共鸣）。
pub fn generate_fallback_action(state: &BattleState, side_idx: usize) -> BattleAction {
    let side = &state.sides[side_idx];
    let pet = &side.current_pet();
    let skills = &pet.spec.skills;
    for (i, s) in skills.iter().enumerate() {
        if s.power > 0 {
            return BattleAction::UseSkill {
                skill_index: i,
                use_resonance: false,
                skill_choice: None,
            };
        }
    }
    BattleAction::ResonanceOnly
}

#[cfg(test)]
mod tests {
    use super::*;

    /// [L1-018] 特性覆写能量规则：地脉初始 0 / 多人宿舍上限 999 / 盘根木 HP 10%
    /// （快照组装单点实现的回归锚，迁移自 ffi ai_bridge 测试）。
    #[test]
    fn energy_rules_from_trait_registry() {
        let json = r#"{
            "my": {
                "pets": [
                    {"name": "地脉精灵", "types": ["earth"], "hp": 200, "trait_name": "地脉",
                     "skills": [{"name": "聚能", "power": 0, "type": "normal", "category": "status"}]},
                    {"name": "盘根木精灵", "types": ["grass"], "hp": 200, "trait_name": "盘根木",
                     "skills": [{"name": "聚能", "power": 0, "type": "normal", "category": "status"}]},
                    {"name": "无特性精灵", "types": ["normal"], "hp": 150,
                     "skills": [{"name": "聚能", "power": 0, "type": "normal", "category": "status"}]},
                    {"name": "宿舍精灵", "types": ["normal"], "hp": 180, "trait_name": "多人宿舍",
                     "skills": [{"name": "聚能", "power": 0, "type": "normal", "category": "status"}]}
                ]
            },
            "enemy": {
                "pets": [{"name": "水灵B", "types": ["water"], "hp": 160,
                    "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical"}]}]
            }
        }"#;
        let snap: SnapBattle = serde_json::from_str(json).expect("快照合法");
        let state = build_state(&snap);
        let pets = &state.sides[0].pets;
        // 地脉：初始能量 0，能量上限默认 10，满血
        assert_eq!(pets[0].energy, 0, "地脉初始能量应为 0");
        assert_eq!(pets[0].energy_cap, 10, "地脉能量上限应为默认 10");
        assert_eq!(pets[0].current_hp, 200, "地脉应满血入场");
        // 盘根木：初始 HP 10%（200 × 0.1 = 20），能量规则保持默认 10/10
        assert_eq!(pets[1].current_hp, 20, "盘根木初始 HP 应为 10%（20/200）");
        assert_eq!(pets[1].energy, 10, "盘根木初始能量应为默认 10");
        assert_eq!(pets[1].energy_cap, 10, "盘根木能量上限应为默认 10");
        // 无特性：默认 10/10 满血入场
        assert_eq!(pets[2].energy, 10, "无特性初始能量应为默认 10");
        assert_eq!(pets[2].energy_cap, 10, "无特性能量上限应为默认 10");
        assert_eq!(pets[2].current_hp, 150, "无特性应满血入场");
        // 多人宿舍：上限 999；初始能量保持默认 10（Flutter 参考端语义：
        // energy = initialEnergyFor 默认 10，非 cap；上限 999 供入场后累积）。
        assert_eq!(pets[3].energy_cap, 999, "多人宿舍能量上限应为 999");
        assert_eq!(pets[3].energy, 10, "多人宿舍初始能量应为默认 10（上限 999 供后续累积）");
    }

    /// [首发契约 2026-09-03] 快照侧级 current_idx 指定首发：pets 数组保持队伍槽序；
    /// 缺省 / 越界 current_idx 回退 0（迁移自 ffi ai_bridge 测试）。
    #[test]
    fn side_current_idx_sets_starter_without_reordering() {
        let json = r#"{
            "my": {
                "current_idx": 1,
                "pets": [
                    {"name": "宠物A", "types": ["normal"], "hp": 150, "skills": []},
                    {"name": "宠物B", "types": ["normal"], "hp": 160, "skills": []},
                    {"name": "宠物C", "types": ["normal"], "hp": 170, "skills": []}
                ]
            },
            "enemy": {
                "pets": [{"name": "敌方甲", "types": ["water"], "hp": 160, "skills": []}]
            }
        }"#;
        let snap: SnapBattle = serde_json::from_str(json).expect("快照合法");
        let state = build_state(&snap);
        assert_eq!(state.sides[0].current_idx, 1, "指定首发 current_idx=1 应生效（宠物B 出战）");
        assert_eq!(
            state.sides[0].pets[0].spec.name, "宠物A",
            "pets 数组应保持队伍槽序，不得把首发移到最前"
        );
        assert_eq!(state.sides[0].pets[1].spec.name, "宠物B");
        assert_eq!(state.sides[1].current_idx, 0, "缺省 current_idx → 0（第 1 只出战）");
        // 越界索引宽容回退 0（不 panic），保持旧客户端兼容
        let bad = r#"{
            "my": {"current_idx": 9, "pets": [{"name": "宠物A", "types": ["normal"], "hp": 150, "skills": []}]},
            "enemy": {"pets": []}
        }"#;
        let snap: SnapBattle = serde_json::from_str(bad).expect("快照合法");
        let state = build_state(&snap);
        assert_eq!(state.sides[0].current_idx, 0, "越界 current_idx 应回退 0");
    }

    /// [ADR-113] 命格快照覆写：`lives` 显式正值覆写该侧初始命格；缺省 / 非正值
    /// 回落 `INITIAL_LIVES`（4）——旧快照零迁移，选秀模式 3v3 固定 2 命格走本通道。
    #[test]
    fn side_lives_override_and_default_fallback() {
        let json = r#"{
            "my": {"lives": 2, "pets": [
                {"name": "宠物A", "types": ["normal"], "hp": 150, "skills": []},
                {"name": "宠物B", "types": ["fire"], "hp": 160, "skills": []},
                {"name": "宠物C", "types": ["water"], "hp": 170, "skills": []}
            ]},
            "enemy": {"pets": [{"name": "敌方甲", "types": ["grass"], "hp": 160, "skills": []}]}
        }"#;
        let snap: SnapBattle = serde_json::from_str(json).expect("快照合法");
        let state = build_state(&snap);
        assert_eq!(state.sides[0].lives, 2, "my.lives=2 应覆写初始命格（选秀 3v3 口径）");
        assert_eq!(state.sides[1].lives, 4, "enemy 未传 lives 应回落 INITIAL_LIVES=4");
        // 非正值防御性回落（不 panic）
        let bad = r#"{
            "my": {"lives": 0, "pets": [{"name": "宠物A", "types": ["normal"], "hp": 150, "skills": []}]},
            "enemy": {"lives": -1, "pets": [{"name": "敌方甲", "types": ["grass"], "hp": 160, "skills": []}]}
        }"#;
        let snap: SnapBattle = serde_json::from_str(bad).expect("快照合法");
        let state = build_state(&snap);
        assert_eq!(state.sides[0].lives, 4, "lives=0 非法值应回落 4");
        assert_eq!(state.sides[1].lives, 4, "lives=-1 非法值应回落 4");
    }

    /// [ADR-113] 2 命格判负边界（引擎级）：lives=2 的侧第 1 次阵亡不判负（自动换人），
    /// 第 2 次阵亡 lives 归 0 即判负——faint_handler 读实例字段，覆写值全程生效。
    #[test]
    fn two_lives_side_loses_on_second_faint() {
        let json = r#"{
            "my": {"lives": 2, "pets": [
                {"name": "宠物A", "types": ["normal"], "hp": 150, "skills": []},
                {"name": "宠物B", "types": ["fire"], "hp": 160, "skills": []},
                {"name": "宠物C", "types": ["water"], "hp": 170, "skills": []}
            ]},
            "enemy": {"pets": [{"name": "敌方甲", "types": ["grass"], "hp": 160, "skills": []}]}
        }"#;
        let snap: SnapBattle = serde_json::from_str(json).expect("快照合法");
        let mut state = build_state(&snap);
        let handler = battle_core::engine::faint_handler::FaintHandler::default();

        // 第 1 只阵亡：lives 2→1，不判负，auto_switch 换到下一只存活
        state.sides[0].pets[0].fainted = true;
        handler.process_faints(&mut state, &[0]);
        assert_eq!(state.sides[0].lives, 1, "第 1 次阵亡后 lives 应为 1");
        assert!(state.winner.is_none(), "lives=1 不判负");
        assert_eq!(state.sides[0].current_idx, 1, "auto_switch 应换到第一只存活（宠物B）");

        // 第 2 只（当前出战）阵亡：lives 1→0 → 判负
        state.sides[0].pets[1].fainted = true;
        handler.process_faints(&mut state, &[0]);
        assert_eq!(state.sides[0].lives, 0, "第 2 次阵亡后 lives 应归 0");
        assert_eq!(state.winner, Some(1), "2 命格=阵亡 2 只即判负，胜者应为敌方侧");
    }

    /// ADR-263：快照 `skill_face_source` 契约——缺省 = 真值面（旧客户端/训练不变），
    /// `"assumed"` = 推测面（军师硬闸据此停发）。
    #[test]
    fn skill_face_source_contract_default_and_assumed() {
        let carried: SnapBattle = serde_json::from_str(
            r#"{
                "my": {"pets": [{"name": "A", "types": ["normal"], "hp": 100, "skills": []}]},
                "enemy": {"pets": [{"name": "B", "types": ["normal"], "hp": 100, "skills": []}]}
            }"#,
        )
        .expect("快照合法");
        let state = build_state(&carried);
        assert!(
            state.sides[0].pets[0].skill_face_calibrated(),
            "缺键 ⇒ 真值面（旧客户端行为不变）"
        );

        let assumed: SnapBattle = serde_json::from_str(
            r#"{
                "my": {"pets": [{"name": "A", "types": ["normal"], "hp": 100, "skills": [],
                                 "skill_face_source": "assumed"}]},
                "enemy": {"pets": [{"name": "B", "types": ["normal"], "hp": 100, "skills": []}]}
            }"#,
        )
        .expect("快照合法");
        let state = build_state(&assumed);
        assert!(
            !state.sides[0].pets[0].skill_face_calibrated(),
            "assumed ⇒ 推测面，决策层必须停发"
        );
        // 单侧声明不改对侧（敌方仍为真值面，对手建模不受影响）。
        assert!(state.sides[1].pets[0].skill_face_calibrated());
    }

    /// 方言回退链：wasm 战斗级键（my_resonance_magic / my_current_idx /
    /// home_side_idx）与 ffi 侧级键（my.resonance_magic / my.current_idx）
    /// 各自生效；两者并存时战斗级优先（实际各端只发本端键，并存仅防御性）。
    #[test]
    fn dialect_fallback_chain_resonance_and_current_idx() {
        // wasm 方言：战斗级键
        let wasm_dialect = r#"{
            "my": {"pets": [{"name": "A", "types": ["normal"], "hp": 100, "skills": []}]},
            "enemy": {"pets": [{"name": "B", "types": ["normal"], "hp": 100, "skills": []}]},
            "my_current_idx": 0,
            "my_resonance_magic": "willpower_enhance",
            "home_side_idx": 1
        }"#;
        let snap: SnapBattle = serde_json::from_str(wasm_dialect).expect("wasm 快照合法");
        let state = build_state(&snap);
        assert_eq!(
            state.sides[0].team_spec.resonance_magic.as_deref(),
            Some("willpower_enhance"),
            "wasm 战斗级共鸣魔法应生效"
        );
        assert_eq!(state.home_side_idx, Some(1), "wasm 主场方应生效");

        // ffi 方言：侧级键
        let ffi_dialect = r#"{
            "my": {"resonance_magic": "光合治愈", "pets": [{"name": "A", "types": ["normal"], "hp": 100, "skills": []}]},
            "enemy": {"pets": [{"name": "B", "types": ["normal"], "hp": 100, "skills": []}]}
        }"#;
        let snap: SnapBattle = serde_json::from_str(ffi_dialect).expect("ffi 快照合法");
        let state = build_state(&snap);
        assert_eq!(
            state.sides[0].team_spec.resonance_magic.as_deref(),
            Some("光合治愈"),
            "ffi 侧级共鸣魔法应生效"
        );
        assert_eq!(state.home_side_idx, None, "ffi 快照无主场方键 → 引擎默认");
    }

    /// wasm 方言扩展字段：ball_type / leader_form_infos / has_branch_evolution
    /// 经超集快照正确映射进 spec（进化暂停门控 + 展示数据齐备）。
    #[test]
    fn wasm_extension_fields_map_into_spec() {
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫", "types": ["light"], "hp": 150,
                "has_branch_evolution": true,
                "leader_forms": ["圣光迪莫", "暗黑迪莫"],
                "leader_form_infos": [{"name": "圣光迪莫", "trait_name": "光之守护", "types": ["light"],
                    "base_stats": {"hp": 120, "attack": 90, "magic_attack": 110, "defense": 80, "magic_defense": 95, "speed": 100}}],
                "ball_type": "prism",
                "skills": [{"name": "光之冲击", "power": 90, "type": "light", "category": "magical"}]
            }]},
            "enemy": {"pets": [{"name": "B", "types": ["normal"], "hp": 100, "skills": []}]}
        }"#;
        let snap: SnapBattle = serde_json::from_str(json).expect("快照合法");
        let state = build_state(&snap);
        let spec = &state.sides[0].pets[0].spec;
        assert!(spec.has_branch_evolution);
        assert_eq!(
            spec.leader_forms.as_deref(),
            Some(&["圣光迪莫".to_string(), "暗黑迪莫".to_string()][..]),
            "leader_forms 应透传"
        );
        assert_eq!(spec.leader_form_infos.len(), 1, "leader_form_infos 应映射");
        assert_eq!(spec.leader_form_infos[0].name, "圣光迪莫");
        let bs = spec.leader_form_infos[0]
            .base_stats
            .expect("首领形态 base_stats 应透传（ADR-484）");
        assert_eq!((bs.hp, bs.attack, bs.magic_attack, bs.defense, bs.magic_defense, bs.speed),
                   (120, 90, 110, 80, 95, 100));
        assert!(spec.ball_type.is_some(), "ball_type 应映射为 BallType 枚举");
    }

    /// battle_action_to_json 双契约形态：emit=true 恒含 skill_choice 键（null 兜底），
    /// emit=false 不含该键（各自与历史输出逐字节一致）。
    #[test]
    fn battle_action_json_dual_contract() {
        let a = BattleAction::UseSkill {
            skill_index: 2,
            use_resonance: false,
            skill_choice: None,
        };
        let with_flag = battle_action_to_json(&a, true);
        assert!(with_flag.get("skill_choice").is_some(), "ffi 形态应含 skill_choice 键");
        assert!(with_flag["skill_choice"].is_null());
        let without_flag = battle_action_to_json(&a, false);
        assert!(without_flag.get("skill_choice").is_none(), "wasm 形态不应含 skill_choice 键");

        let sw = BattleAction::SwitchPet { pet_index: 1, use_resonance: true };
        let v = battle_action_to_json(&sw, true);
        assert_eq!(v["type"], "switch_pet");
        assert_eq!(v["pet_index"], 1);

        let ro = battle_action_to_json(&BattleAction::ResonanceOnly, false);
        assert_eq!(ro["type"], "resonance_only");
    }

    /// 技能判定字段透传（2026-09-21 修复）：客户端上报的蓄力 / 连击 / 打断 / 迸发 /
    /// 迅捷 / 传动 / 应对类型必须进入 `BattleSkillSpec`，否则本地对战（WASM/FFI）
    /// 恒按无标记技能结算（用户实证：蓄力技能一回合直接释放）。
    ///
    /// 反向锚：缺键（旧客户端）→ 与原行为逐位一致（各字段默认值）。
    #[test]
    fn skill_flags_map_into_spec() {
        let json = r#"{
            "my": {"pets": [{
                "name": "甲", "types": ["dragon"], "hp": 300,
                "skills": [
                    {"name": "升龙咆哮", "power": 90, "type": "dragon", "category": "magical",
                     "priority": 0, "energy_cost": 3, "is_charge_skill": true},
                    {"name": "叠浪", "power": 30, "type": "water", "category": "physical",
                     "priority": 1, "energy_cost": 3, "max_hits": 3, "is_combo": true,
                     "counter_type": "counter_status", "has_additional_effects": true,
                     "transmission": 2, "has_burst": true, "is_interrupt": true,
                     "is_swift": true, "is_common": true,
                     "qiao_bian_scope": {"type": "water", "category": "attack"}}
                ]
            }]},
            "enemy": {"pets": [{"name": "乙", "types": ["normal"], "hp": 100, "skills": []}]}
        }"#;
        let snap: SnapBattle = serde_json::from_str(json).expect("快照合法");
        let state = build_state(&snap);
        let skills = &state.sides[0].pets[0].spec.skills;

        assert!(skills[0].is_charge_skill, "蓄力标记应透传（本地对战蓄力机制依赖）");
        assert!(!skills[0].is_combo, "未上报的标记应保持 false");

        assert_eq!(skills[1].max_hits, Some(3), "连击数应透传");
        assert!(skills[1].is_combo, "连击标记应透传");
        assert!(skills[1].has_additional_effects);
        assert_eq!(skills[1].transmission, 2, "传动值应透传");
        assert!(skills[1].has_burst, "迸发标记应透传");
        assert!(skills[1].is_interrupt, "打断标记应透传");
        assert!(skills[1].is_swift, "迅捷标记应透传");
        assert!(skills[1].is_common);
        assert_eq!(skills[1].counter_type, "counter_status", "应对类型应透传");
        let scope = skills[1]
            .qiao_bian_scope
            .as_ref()
            .expect("巧变范围应透传（巧变变形机制依赖）");
        assert_eq!(scope.r#type.as_deref(), Some("water"));
        assert_eq!(scope.category.as_deref(), Some("attack"));
        assert!(scope.special.is_none());
        assert!(
            skills[0].qiao_bian_scope.is_none(),
            "未上报 qiao_bian_scope 的技能应为 None（非巧变技能）"
        );
    }

    /// 技能自带冷却（`skills.self_cooldown` → `BattleSkillSpec.self_cooldown`）必须透传，
    /// 否则本地对战（WASM/FFI，含悬浮助手）释放入梦后不进冷却（技能自带冷却整体失效）。
    /// 反向锚：缺键（旧客户端 / 未声明自带冷却的技能）→ 0，与原行为逐位一致。
    #[test]
    fn self_cooldown_maps_into_spec() {
        let json = r#"{
            "my": {"pets": [{
                "name": "甲", "types": ["ghost"], "hp": 300,
                "skills": [
                    {"name": "入梦", "power": 0, "type": "ghost", "category": "status",
                     "priority": 0, "energy_cost": 5, "self_cooldown": 2},
                    {"name": "背袭", "power": 50, "type": "ghost", "category": "magical",
                     "priority": 0, "energy_cost": 2}
                ]
            }]},
            "enemy": {"pets": [{"name": "乙", "types": ["normal"], "hp": 100, "skills": []}]}
        }"#;
        let snap: SnapBattle = serde_json::from_str(json).expect("快照合法");
        let state = build_state(&snap);
        let skills = &state.sides[0].pets[0].spec.skills;

        assert_eq!(skills[0].self_cooldown, 2, "技能自带冷却应透传（入梦 = 2 回合）");
        assert_eq!(skills[1].self_cooldown, 0, "未上报该字段的技能应为 0（无自带冷却）");
    }

    /// [ADR-371] 明暗两级判定单源：固有（振翅）恒有；聚能仅在有授予特性
    /// （长久保存制法）的精灵上才有明暗——这正是「按技能名静态查询」覆盖不到的场景。
    #[test]
    fn skill_choice_pair_inherent_and_granted() {
        use battle_core::abilities::{SkillEffectRegistry, TraitAwareHooks, TraitRegistry};

        let json = r#"{
            "my": {"pets": [{
                "name": "半朽蜜果灵", "types": ["grass"], "hp": 200,
                "trait_name": "长久保存制法",
                "skills": [
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status"},
                    {"name": "振翅", "power": 40, "type": "wind", "category": "physical"}
                ]
            }]},
            "enemy": {"pets": [{"name": "水灵B", "types": ["water"], "hp": 160,
                "skills": [{"name": "聚能", "power": 0, "type": "normal", "category": "status"}]}]}
        }"#;
        let snap: SnapBattle = serde_json::from_str(json).expect("快照合法");
        let state = build_state(&snap);
        let effect_registry = SkillEffectRegistry::default_registry();
        let hooks = TraitAwareHooks::new(TraitRegistry::default_registry());
        let pair = |side_idx: usize, name: &str| {
            let skill = state.sides[side_idx]
                .current_pet()
                .spec
                .skills
                .iter()
                .find(|s| s.name == name)
                .expect("技能在携带面");
            skill_choice_pair(&state, side_idx, skill, &effect_registry, &hooks)
        };

        // ① 固有选择技能（振翅）：明暗恒有，描述来自效果注册表（与精灵特性无关）。
        let inherent = pair(0, "振翅");
        assert_eq!(inherent.choices, vec!["light", "dark"], "固有选择技能恒有明暗");
        assert!(inherent.light_description.is_some() || inherent.dark_description.is_some(),
            "固有分支描述应来自注册表 get_choice_description");

        // ② 授予：长久保存制法的聚能 ⇒ 明暗 + 暗分支偷能文案。
        let granted = pair(0, "聚能");
        assert_eq!(granted.choices, vec!["light", "dark"], "授予特性给聚能加明暗");
        let dark = granted.dark_description.expect("暗分支描述来自 SkillChoiceGrant");
        assert!(dark.contains("偷取"), "暗分支文案应为偷能（实际：{dark}）");

        // ③ 同一个「聚能」，无授予特性的对侧精灵 ⇒ 无明暗（静态按名查询无法区分）。
        let plain = pair(1, "聚能");
        assert!(plain.choices.is_empty(), "无授予特性时聚能无明暗");
        assert_eq!(plain, SkillChoicePair::default(), "无分支时描述均为 None");
    }

    /// [issue #522 契约 2026-12-26] 旧快照无 `random_pet_pool` 键 → 缺省空池，
    /// 解析与 build_state 行为不变（serde default 兼容）。
    #[test]
    fn random_pet_pool_missing_defaults_empty() {
        let json = r#"{
            "my": {"pets": [{"name": "宠物A", "types": ["normal"], "hp": 150, "skills": []}]},
            "enemy": {"pets": [{"name": "敌方甲", "types": ["water"], "hp": 160, "skills": []}]}
        }"#;
        let snap: SnapBattle = serde_json::from_str(json).expect("快照合法");
        assert!(snap.random_pet_pool.is_empty(), "无池键 → 空池");
        let state = build_state(&snap);
        assert!(state.random_pet_pool.is_empty(), "build_state 空池缺省");
    }

    /// [issue #522 契约 2026-12-26] 池候选携带培养字段（ivs/nature_name/base_stats）：
    /// serde 解析存活 + JSON 往返不丢（守卫 CORR-BATTLE-099 第 8 点序列化面回归）+
    /// build_state 经与普通精灵同一条 build_pet 通道透传 spec；旧形态候选（无培养
    /// 字段）→ spec.ivs None，等级变化走面板缩放回退，零迁移。
    #[test]
    fn random_pet_pool_candidates_carry_culture_fields() {
        let json = r#"{
            "my": {"pets": [{"name": "方舟持有者", "types": ["normal"], "hp": 200,
                "trait_name": "狂欢开始",
                "skills": [{"name": "撞击", "power": 40, "type": "normal", "category": "physical"}]}]},
            "enemy": {"pets": [{"name": "敌方甲", "types": ["water"], "hp": 160, "skills": []}]},
            "random_pet_pool": [
                {"name": "随机甲", "types": ["fire"], "level": 60, "trait_name": "引燃",
                 "nature_name": "固执 物攻+ 魔攻-",
                 "hp": 300, "attack": 120, "magic_attack": 80, "defense": 90, "magic_defense": 85, "speed": 100,
                 "base_stats": {"hp": 90, "attack": 73, "magic_attack": 60, "defense": 65, "magic_defense": 62, "speed": 70},
                 "ivs": {"hp": 42, "attack": 60, "magic_attack": 0, "defense": 48, "magic_defense": 54, "speed": 42},
                 "skills": [{"name": "火花", "power": 40, "type": "fire", "category": "magical"}]},
                {"name": "随机乙", "types": ["water"], "hp": 280,
                 "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical"}]}
            ]
        }"#;
        let snap: SnapBattle = serde_json::from_str(json).expect("快照合法");
        assert_eq!(snap.random_pet_pool.len(), 2, "候选 1 带培养字段 / 候选 2 旧形态");
        // JSON 往返：培养字段不得被序列化面丢弃
        let round: SnapBattle =
            serde_json::from_str(&serde_json::to_string(&snap).expect("序列化")).expect("往返解析");
        for s in [&snap, &round] {
            let pet = &s.random_pet_pool[0];
            assert_eq!(pet.nature_name.as_deref(), Some("固执 物攻+ 魔攻-"));
            let ivs = pet.ivs.as_ref().expect("候选应携带公式个体值");
            assert_eq!(
                (ivs.hp, ivs.attack, ivs.magic_attack, ivs.defense, ivs.magic_defense, ivs.speed),
                (42, 60, 0, 48, 54, 42)
            );
            let base = pet.base_stats.as_ref().expect("候选应携带种族值");
            assert_eq!(
                (base.hp, base.attack, base.magic_attack, base.defense, base.magic_defense, base.speed),
                (90, 73, 60, 65, 62, 70)
            );
        }
        // build_state：池候选与普通精灵同一条 build_pet 通道，培养字段透传 spec
        let state = build_state(&snap);
        assert_eq!(state.random_pet_pool.len(), 2);
        let spec = &state.random_pet_pool[0].spec;
        assert_eq!(spec.nature_name.as_deref(), Some("固执 物攻+ 魔攻-"));
        let spec_ivs = spec.ivs.as_ref().expect("spec 应携带个体值");
        assert_eq!(
            (spec_ivs.hp, spec_ivs.attack, spec_ivs.magic_attack, spec_ivs.defense, spec_ivs.magic_defense, spec_ivs.speed),
            (42, 60, 0, 48, 54, 42)
        );
        assert_eq!(
            (spec.base_stats.hp, spec.base_stats.attack, spec.base_stats.magic_attack,
             spec.base_stats.defense, spec.base_stats.magic_defense, spec.base_stats.speed),
            (90, 73, 60, 65, 62, 70),
            "种族值透传（等级重算与伤害预估依赖）"
        );
        // 旧形态候选：无培养字段 → None（等级变化回退面板缩放，行为不变）
        let legacy = &state.random_pet_pool[1];
        assert!(legacy.spec.ivs.is_none(), "旧候选无 ivs → None");
        assert!(legacy.spec.nature_name.is_none(), "旧候选无性格 → None");
    }
}
