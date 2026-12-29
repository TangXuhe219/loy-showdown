//! ADR-114 P1 · 对局 creature 块解封：`0x1316` 阵容快照 / `0x131a` 回合观测 → 形态级身份。
//!
//! ---------------------------------------------------------------------------
//! 为什么存在（ADR-114 §1）
//! ---------------------------------------------------------------------------
//!
//! 悬浮助手开局对敌方只有**名字**（`lineup.rs` 只抽 `f6.<side>.2.2.3`），名字查表是
//! U+200B 脏名 / 同名形态串档等事故的根源。P0 取证（2026-10-14，3 局可解密 613 采样，
//! `docs/协议取证_ADR-114_P0_1316形态id与creature块_20261014.md`）定案：
//!
//! - creature 消息 `f1 = entity_id`（实例稳定锚，与 `0x132c f4` 同值；簇绑定
//!   `entity_id ↔ 132c f39` 实测 100%）；
//! - creature 消息 `f2 = form_conf`（**形态级配置 id**，与 `0x132c f11` 同空间同值，
//!   613/613；ADR-091 债1 随之销账：f11=形态级 / f12=图鉴页级）；
//! - `0x131a` 每帧同时含**我方出战** wrapper 与**敌方完整 6 只** wrapper（82/82 帧）；
//! - 敌侧 creature 不带六维（492/492），我方带 `f14` 六维块（82/82）。
//!
//! ---------------------------------------------------------------------------
//! 字段与路径锚（实测；改锚须先过 `battle_creatures_real_frame.rs` 真实帧回归）
//! ---------------------------------------------------------------------------
//!
//! ```text
//! creature 消息（与 0x0102/`creature.rs` 同构——V36 认知来源 rkpp，本仓独立实现）
//!   ├ f1  (varint)   ★entity_id（实例锚）
//!   ├ f2  (varint)   ★form_conf（形态级配置 id）
//!   ├ f3  (bytes)    ★名字（严格 UTF-8；displayed 昵称即画面校准真值——ADR-114 D3 口径）
//!   ├ f6  (varint×N)  属性 type id 列表
//!   ├ f10 (varint)    等级
//!   ├ f14 (bytes)     六维块（我方侧实测带：f1..f6 子块各含 f1=base/f3=calc/f6=bonus）
//!   └ f15 (varint)   ★图鉴 conf（= 0x132c f12 空间 = pets.json game_base_conf_id；
//!                     ADR-217 两局实测：`f2==132c f11` 12/12、`f15==132c f12` 12/12，
//!                     改名不影响——形态级身份主通道）
//!
//! wrapper 消息（131a / 1316 镜像块；rkpp state_wrapper 同构）
//!   ├ f1 (bytes)  state 块——动态技能栏 f8/f73 子块（f39=技能 id、f25=槽位）
//!   └ f2 (bytes)  ★creature 消息
//!
//! 1316 路径：f6.5(我).2.2 / f6.6(敌，实测残缺).2.2 / f6.20.3.2(敌镜像块，实测完整 6 只)
//! 131a 路径：f3.f2[].f44[].3.f2[](我方出战) / f3.f2[].f44[].8.f3[N].f2[](敌方 6 只，N=1..6)
//!            —— 敌方列表位置序 N 与簇 401..406 对应（3 局一致；弱证据，仅作回落，主锚=entity_id）
//! ```
//!
//! ---------------------------------------------------------------------------
//! 纪律
//! ---------------------------------------------------------------------------
//!
//! - **不猜不兜底（L1-019）**：三锚（entity/form_conf/名字）任一缺失 ⇒ 整条如实丢弃并计数，
//!   绝不产出半猜身份；锚路径未命中 ⇒ 空列表 + note，不是失败；
//! - **`f15` 不是锚**：缺失时照常产出（`conf_id = None`），消费端退回 `form_conf` 种子 / 名字；
//! - **原始透传**：`entity_id`/`form_conf`/`level` 不做值域裁剪（消费端自行校验）；
//! - 复用 `wire_walk` 唯一走查与 `lineup::children`（L2-011）；非热路径（每局数帧），
//!   按 `lineup.rs` 同款清晰优先（L1-015 豁免说明）；
//! - 生产路径零 `unwrap`（`core/` 全仓同律）。
//!
//! 合规：✅ 符合 L1-001（纯逻辑层）、L1-016（身份锚单点收敛）、L1-019（不猜/显式丢弃）、
//! L2-008（单组件专注）、L2-011（复用唯一走查）、L2-015（零 panic）。

use crate::creature::StatValue;
use crate::lineup::{children, printable_name, LINEUP_MSG_TYPE};
use crate::turn::TURN_MSG_TYPE;
use crate::wire_walk::{walk_proto, WireValue};
use crate::{WIRE_LENGTH_DELIMITED, WIRE_VARINT};

// ---- 字段号锚（实测；改锚须同步模块头路径图与真实帧回归）----

/// creature `f1`：entity_id（实例锚 = 132c f4 空间）。
const CREATURE_FIELD_ENTITY: u32 = 1;
/// creature `f2`：form_conf（形态级配置 id = 132c f11 空间）。
const CREATURE_FIELD_FORM_CONF: u32 = 2;
/// creature `f3`：名字（严格 UTF-8）。
const CREATURE_FIELD_NAME: u32 = 3;
/// creature `f6`：属性 type id（重复）。
const CREATURE_FIELD_TYPES: u32 = 6;
/// creature `f10`：等级。
const CREATURE_FIELD_LEVEL: u32 = 10;
/// creature `f14`：六维块（我方侧）。
const CREATURE_FIELD_STATS: u32 = 14;
/// creature `f15`：**图鉴 conf**（= `0x132c` `f12` 同空间 = pets.json `game_base_conf_id`）。
///
/// ADR-217 取证（2026-10-29 两局完整 pcap + 两枚真实帧 fixture）：同局按 entity 联表
/// `f2 == 132c f11` 12/12、`f15 == 132c f12` 12/12；**改名不影响该字段**（实测 3 只改名宠
/// 全部解出真身），且 `f11` 的共享占位值（1007 / 20000000）由 `f15` 区分。双方在 `0x1316`
/// 开局即带 ⇒ 形态级身份不必等 0x132c 结算帧、也不必靠 form_conf 32 条种子表。
const CREATURE_FIELD_CONF: u32 = 15;

/// wrapper `f1`：state 块（动态技能栏宿主）。
const WRAPPER_FIELD_STATE: u32 = 1;
/// wrapper `f2`：creature 消息。
const WRAPPER_FIELD_CREATURE: u32 = 2;
/// state 块内动态技能栏字段（重复出现）。
const STATE_FIELD_DYNAMIC_SKILLS: [u32; 2] = [8, 73];
/// state.f2 = **`pos`（场上位次，官方 proto 名）**。
///
/// 2026-11-01 校正（来源：同类工具 APK 内置官方 schema `BattleInsidePetInfo.f2 = "pos"`）：
/// 旧注释把它叫「在场标记」，语义可用（首发位 = 1、场下 = -1/u64::MAX）但**字段名错**。
/// raw_0009 实测：出战魔力猫 pos=1、其余 5 只全 -1。
const STATE_FIELD_POS: u32 = 2;
/// state.f1 = **cluster_id（簇号 1..=9999）**——与 `buff_state::extract_pet_buffs` 的
/// `pet_id`（`BattleInsidePetInfo.f1`）同一键空间（实机 401..406 / 我方 1..9）。
///
/// 为什么需要（RM-ARCH-007 探针 #2，2026-11-10）：**creature ↔ 协议 buff 快照的唯一天然
/// 连接键**。此前两侧只有 entity_id / 名字，buff 账本的 `pet_id` 无法回连到精灵 ⇒
/// 「层数类」状态探针（降级层、印记、能耗减少…）都做不了。补上后按
/// cluster 精确对齐（**不按列表顺序猜**，L1-019）。
const STATE_FIELD_CLUSTER: u32 = 1;
/// state.f70 = **`is_entered`（是否已上场，bool）**——官方在场布尔位，比 pos 更直接
/// （2026-11-01 由官方 schema 发现，此前未解析）。
const STATE_FIELD_IS_ENTERED: u32 = 70;
/// state.f27 = `enter_index`（入场顺序）——换人先后可读。
const STATE_FIELD_ENTER_INDEX: u32 = 27;
/// state.f91 = **当前有效等级**（ADR-338，2026-11-10 三局 46 点验证）：
/// 逐只逐帧下发、通用字段（非冥古龙专属，普通精灵恒 60）；随降级逐档下移
/// （99→89→…→9），**下限钳 1**（层 10 起恒 1）。`creature.f10` 恒为基础等级，
/// 战斗内等级必须读本字段（协议一级真值，CORR-BATTLE-066 D4）。
/// 取证：`docs/协议取证_冥古龙等级系buff_20261110.md` 续节。
const STATE_FIELD_LEVEL: u32 = 91;
/// state.f35 = **`charging_skill_id`**（蓄力中的技能 id；0/缺失 = 未在蓄力）。
///
/// 来源：`BattleInsidePetInfo` 官方 schema（transport，`.Next.SkillState` 同源）；
/// 0x131a state 块内字段。当前解析面只透传，不据此猜蓄力技能名
/// （技能 id → 名字由消费端既有名字表解析；映射失败显式降级）。
const STATE_FIELD_CHARGING_SKILL_ID: u32 = 35;
/// **`PetData.f12` = `skill`（PetSkillInfo）** —— 每只宠**自己的技能表**（**在 creature 上，
/// 不在 state 上**：2026-11-02 经 `青空对战助手` 内置 `all.pb` FileDescriptorSet 核对，
/// `BattleInsidePetInfo` 无 #11/#12 字段）。
///
/// `PetSkillInfo.skill_data[]`（`PetSkillData`）带 `id`(f1) / `is_equipped`(f4) / `pos`(f5)
/// ⇒ **携带面按「这一只」直接读**，不需要按簇/名字猜（根治「B 的技能附加到 A」）。
const CREATURE_FIELD_SKILL_INFO: u32 = 12;
/// `PetSkillInfo.skill_data[]`（repeated `PetSkillData`）。
const SKILL_INFO_FIELD_DATA: u32 = 1;
/// `PetSkillData.id`。
const SKILL_DATA_FIELD_ID: u32 = 1;
/// `PetSkillData.is_equipped`（= 携带）。
const SKILL_DATA_FIELD_EQUIPPED: u32 = 4;
/// `PetSkillData.pos`（槽位序）。
const SKILL_DATA_FIELD_POS: u32 = 5;
/// **creature `f47` = blood_id（血脉，逐只）**——ADR-313 P1 真实帧实测（2026-11-05 实机协议采集
/// 34 帧、双方每只 100% 命中；与 `pet_box::PET_BLOOD` / `wild_encounter::CREATURE_BLOOD`
/// 同一个字段）。id → 系别走 `lineup_code::tables`，本模块不另存表。
const CREATURE_FIELD_BLOOD: u32 = 47;
/// **state（BattleInsidePetInfo）`f6` = `battle_attr`（repeated int32）** —— 战斗内有效六维/
/// 血量来源（同类工具「洛克PVP助手」用它出敌方六维与 HP）。索引口径按同类工具实现为
/// `[1..6]` 六维、`[1]` 最大 HP、`[25]` 当前 HP；**该口径未经我方实测确认**，故这里只做
/// 原始数组透传（L1-019：不猜语义），消费端消费前须先取证。
const STATE_FIELD_BATTLE_ATTR: u32 = 6;
/// PetData.f7 = **`nature`（性格）**、f22 = **`seed`（个体值种子）**、f13 = `ability`、
/// f12 = `skill`——2026-11-01 由官方 schema 发现；是否对**敌侧**下发待实机取证（服务端
/// 常只对自己的宠下发明细），故只作「存在性」透传，不直接当敌侧配置真值（L1-019）。
const CREATURE_FIELD_NATURE: u32 = 7;
/// `PetData.f56` = **changed_nature_pos**（性格修改道具覆盖的 + 属性；非 PERCENT `1..=6` =
/// hp/attack/magicAttack/defense/magicDefense/speed，`0` = 无覆盖；官方 schema，2026-12-14 实测）。
///
/// 有效性格 = `nature`（f7）+ f56/f57 覆盖（= lineup-code `resolve_effective_nature_id` 口径，
/// 表不在本模块另写）。474 局双视角 5688 只己侧宠按此算出的 ± 对与 `battle_attr/f14` 观测
/// **930/930=100%** 一致；不读覆盖时 down 仅 56%（`docs/data/双视角六维拟合数据盘点_20261214.md` §7.2）。
/// **只己侧（viewer 的 my 侧）带**（与 f14 同侧）——敌侧缺此二字段，有效性格须当未知维（L1-019）。
const CREATURE_FIELD_NATURE_POS: u32 = 56;
/// `PetData.f57` = **changed_nature_neg**（性格修改道具覆盖的 - 属性；语义/取值同 f56）。
const CREATURE_FIELD_NATURE_NEG: u32 = 57;
const CREATURE_FIELD_SEED: u32 = 22;
const CREATURE_FIELD_ABILITY: u32 = 13;
const CREATURE_FIELD_SKILL: u32 = 12;
/// 动态技能子块：技能 id（f39）/ 槽位（f25）。
const DYNAMIC_FIELD_SKILL_ID: u32 = 39;
const DYNAMIC_FIELD_SLOT: u32 = 25;

/// 1316：顶层实体块（f6）。
const LINEUP_FIELD_ENTITY_BLOCK: u32 = 6;
/// 1316：我方侧（f6.5）/ 敌方侧（f6.6）/ 敌镜像块（f6.20，实测完整 6 只）。
const LINEUP_FIELD_MY_SIDE_BLOCK: u32 = 5;
const LINEUP_FIELD_ENEMY_SIDE_BLOCK: u32 = 6;
const LINEUP_FIELD_ENEMY_MIRROR_BLOCK: u32 = 20;
/// 1316 侧块内：精灵列表容器（.2）→ 单只精灵（.2）。
const LINEUP_FIELD_MEMBER_LIST: u32 = 2;
const LINEUP_FIELD_MEMBER: u32 = 2;
/// 镜像块内：wrapper 列表（`f6.20.3[N]`，每条 f1=state、f2=creature——取证路径 `.6.20.3.2`）。
const LINEUP_FIELD_MIRROR_WRAPPER: u32 = 3;

/// 131a：根 `f3` → `f2[]` 条目 → `f44[]`。
const ROUND_FIELD_ROOT: u32 = 3;
const ROUND_FIELD_ITEM: u32 = 2;
const ROUND_FIELD_POOL: u32 = 44;
/// `f44` 内：我方出战 wrapper 容器（.3）/ 敌方 wrapper 列表容器（.8）。
const ROUND_FIELD_MY_CONTAINER: u32 = 3;
const ROUND_FIELD_ENEMY_CONTAINER: u32 = 8;

// ---- 结果结构 ----

/// `PetSkillRoundData` 回合态字段（官方 schema，2026-11-10）：
/// `f2 state`（技能状态枚举）/ `f4 cast_cnt`（本场次数）/ `f9 cost_energy`（当前能耗）/
/// `f28 cd_round`（剩余冷却回合）/ `f33 disable_conf_dam_type`（禁用配置伤害类型）。
/// 这些是「**现在能不能用、还要等几回合、用了几次**」的协议真值——此前只读 id/pos。
const SKILL_ROUND_FIELD_STATE: u32 = 2;
const SKILL_ROUND_FIELD_CAST_CNT: u32 = 4;
const SKILL_ROUND_FIELD_COST_ENERGY: u32 = 9;
const SKILL_ROUND_FIELD_CD_ROUND: u32 = 28;
const SKILL_ROUND_FIELD_DISABLE_DAM_TYPE: u32 = 33;
/// `f26 damage_params[]`（`DamageParam{pet_id f1, damage_param f2}`）——**伤害乘区百分数**
/// （实测 100=1.0 / 125=本系 1.25 / 68=被减免；语义未取证，只透传）。
const SKILL_ROUND_FIELD_DAMAGE_PARAMS: u32 = 26;
/// `f27 restraint_types[]`（`RestraintType{pet_id f1, restraint_type f2}`）——克制关系原值
/// （实测 0 / 1 / -1；语义未取证，只透传）。
const SKILL_ROUND_FIELD_RESTRAINT_TYPES: u32 = 27;

/// `DamageParam` 单条（pet_id + 百分数）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DamageParamEntry {
    /// f1：pet_id（该参数适用的精灵簇）。
    pub pet_id: Option<u64>,
    /// f2：damage_param（百分数；100 = 1.0）。
    pub damage_param: Option<i64>,
}

/// `RestraintType` 单条（pet_id + 克制原值）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RestraintEntry {
    /// f1：pet_id。
    pub pet_id: Option<u64>,
    /// f2：restraint_type（0/1/-1 实测；语义未取证）。
    pub restraint_type: Option<i64>,
}

/// 动态技能栏条目（愿力冲击替换技等；state 块 f8/f73）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DynamicSkillEntry {
    /// 技能 id（f39；如愿力冲击系别变体 77000xx——P0 取证 132c 实测可辨识）。
    pub skill_id: u64,
    /// 槽位（f25；缺失为 `None`，不猜）。
    pub slot: Option<u64>,
    /// f2 `state`（官方 `SkillState` 枚举原值；`None` = 帧内无该字段）。**原样透传不解释**。
    pub state: Option<u64>,
    /// f4 `cast_cnt`（本场使用次数）。
    pub cast_cnt: Option<u64>,
    /// f9 `cost_energy`（当前能耗，已计修正后的值）。
    pub cost_energy: Option<u64>,
    /// f28 `cd_round`（**剩余冷却回合**；0/缺失 = 无冷却）。
    pub cd_round: Option<u64>,
    /// f33 `disable_conf_dam_type`（bool：禁用配置伤害类型）。
    pub disable_conf_dam_type: Option<bool>,
    /// f26 `damage_params[]`（伤害乘区百分数；**语义未取证，只透传**）。
    pub damage_params: Vec<DamageParamEntry>,
    /// f27 `restraint_types[]`（克制原值；**语义未取证，只透传**）。
    pub restraint_types: Vec<RestraintEntry>,
}

/// 对局 creature 形态级身份（ADR-114 A1 主交付的协议侧数据面）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BattleCreature {
    /// 实例稳定锚（跨 1316/131a/132c/1324 同值；簇绑定 `entity_id ↔ 132c f39`，P0 实测 100%）。
    pub entity_id: u64,
    /// 形态级配置 id（= 132c f11 空间；**非** rkpp pet 表实例 id、**非** f12 图鉴页 id）。
    pub form_conf: u64,
    /// 图鉴 conf（`f15`；= `0x132c f12` 空间 = pets.json `game_base_conf_id`）。
    ///
    /// ADR-217：形态级身份主通道——改名改不掉、双方开局即达；`None` = 帧内无该字段
    /// （非解析失败），消费端退回 `form_conf` 种子映射 / 帧内名字。
    pub conf_id: Option<u64>,
    /// 名字（画面呈现的昵称——视觉校准真值，ADR-114 D3 口径：长期保留）。
    pub name: String,
    /// 等级（f10；原始透传）。
    pub level: Option<u64>,
    /// 属性 type id 列表（f6 重复；原始透传）。
    pub types: Vec<u64>,
    /// 六维块（f14；**我方侧实测带、敌侧实测不带**——`None` = 帧内无此数据，非解析失败）。
    pub stats: Option<Vec<StatValue>>,
    /// 动态技能栏（wrapper state f8/f73）。**P1 真实帧实测可见**（1400 局椰浆布丁 7 条，
    /// 含槽位 0..13；愿力冲击系别变体 77000xx 命中此栏——待愿力局实机验证）。
    pub dynamic_skills: Vec<DynamicSkillEntry>,
    /// state.f35 `charging_skill_id`（蓄力中的技能 id；`None` = 无 state 块 /
    /// 未观测；`Some(0)` = state 块已观测且不在蓄力）。
    pub charging_skill_id: Option<u64>,
    /// **在场**（派生值）——消费端判「谁在场上」的唯一入口。
    ///
    /// **ADR-258（2026-11-02 实机）**：`state.f70 is_entered` 存在时**只认它**；
    /// `pos == 1` 仅在 f70 缺失的旧帧作兜底。旧实现无条件 `is_entered || pos == 1`
    /// 会把「队伍首发位（pos=1）」误判为在场——实机本局实际在场为溯源钟，却把
    /// pos=1 的迪莫当成出战，导致技能面/伤害/军师全链错位。
    pub on_field: bool,
    /// `state.f2` = **pos（场上位次）**：1 = 首发位；-1（u64::MAX）= 场下；`None` = 帧内无字段。
    pub pos: Option<i64>,
    /// `state.f70` = **is_entered**（官方在场布尔位；0x1316 起即可能为 true）。
    pub is_entered: bool,
    /// `state.f70` **字段是否存在**——区分「明确 false」与「帧内无该字段」。
    /// 只有 `false` 时才允许 `pos == 1` 兜底（见 `on_field`）。
    pub is_entered_known: bool,
    /// `state.f27` = enter_index（入场顺序）。
    pub enter_index: Option<u64>,
    /// `state.f91` = **当前有效等级**（ADR-338；战斗内等级真值——降级/升级实时反映，
    /// 普通精灵恒 60；`level`（f10）是基础等级，开局后不随战斗内等级变化）。
    /// `None` = 帧内无该字段（不猜）。
    pub live_level: Option<u64>,
    /// `state.f1` = **cluster_id（簇号 1..=9999）**——与协议 buff 快照
    /// （`buff_state::extract_pet_buffs` 的 `pet_id`）同一键空间，是 creature ↔ buff
    /// 账本的唯一连接键（RM-ARCH-007 状态型探针）。`None` = 帧内无该字段（不猜）。
    pub cluster_id: Option<u64>,
    /// `PetData.f7` = nature（性格 id）。`None` = 帧内无该字段（敌侧常见）。
    pub nature: Option<u64>,
    /// `PetData.f56` = changed_nature_pos（性格修改道具覆盖的 + 属性，非 PERCENT 1..=6；
    /// `0` = 无覆盖）。原始透传；语义解析走 lineup-code `resolve_effective_nature_id`。
    /// `None` = 帧内无该字段（敌侧实测无——与 f14 同侧，只有己侧带）。
    pub nature_pos_attr: Option<u64>,
    /// `PetData.f57` = changed_nature_neg（性格修改道具覆盖的 - 属性，非 PERCENT 1..=6；
    /// `0` = 无覆盖）。`None` = 帧内无该字段（敌侧实测无）。
    pub nature_neg_attr: Option<u64>,
    /// `PetData.f22` = seed（个体值种子）。`None` = 帧内无。
    pub seed: Option<u64>,
    /// `PetData.f13` ability 块是否存在（特性明细是否下发）。
    ///
    /// 注意：**存在 ≠ 已解析**——块内字段语义尚未取证（DBT-PROTO-074），本字段只表达「帧内
    /// 有这个块」。敌侧是否同样下发是实机问题（2026-11-01 官方 schema 发现，用户 2026-11-10
    /// 口径：敌侧同样有），**不得**据此认为敌侧特性不可读。
    pub has_ability: bool,
    /// `PetData.f13` ability 块**原始字节**（未解释；供一次实机 dump 定字段映射）。
    ///
    /// 为什么不直接解：块内层字段号与取值域未经取证，按猜测解析会把「特性 id」错当别的量
    /// （L1-019）。原始透传 + 诊断日志 = 一局真实帧即可定案（沿用 `battle_attr` 同法）。
    pub ability_raw: Option<Vec<u8>>,
    /// `PetData.f12` skill 块是否存在（技能面是否下发）。
    pub has_skill: bool,
    /// `state.f6 battle_attr`（原始 int32 数组，语义待我方实测确认；空 = 帧内无）。
    pub battle_attr: Vec<i64>,
    /// **该宠自己的携带技能 id 序列**（`PetData.f12 PetSkillInfo.skill_data[]` 里
    /// `is_equipped=true` 的项，按 `pos` 升序）。
    ///
    /// 空 = 帧内无该字段/无可装备项 ⇒ 消费端回落既有簇面推断（不猜）。
    pub carried_skill_ids: Vec<u64>,
    /// **技能表全量 id**（`f12` 全部条目；含未装备）。
    ///
    /// 2026-11-08 首发帧实测：`0x3bc` 成员块的 29 条技能 `is_equipped` 全为 0（尚未装备），
    /// 因此 `carried_skill_ids` 在首发帧为空；技能**池**（本字段）才是这一时点可用的真值。
    /// 携带面仍以 `0x131a skill_pools.equippedIds` 为准（回合 1 起）。
    pub skill_pool_ids: Vec<u64>,
    /// **血脉 id（`f47`，逐只）**——ADR-313 P1：真实帧实测双方每只每帧都带，
    /// 同 entity 跨帧恒定、同物种不同个体可不同（逐只而非物种静态）。
    /// `None` = 帧内无该字段（不猜）。
    ///
    /// ⚠ **呈现边界（ADR-313 D5）**：敌方血脉属「对局内可读、正常游戏不可提前知」，
    /// **禁止写入任何呈现字段**，只允许进统计/语料。
    pub blood_id: Option<u64>,
    /// 血脉 id → 属性系别英文名（`lineup_code::tables` 单一真相源；`None` = 表外/无血脉）。
    pub blood_element: Option<&'static str>,
}

impl BattleCreature {
    /// 有效性格 id = `nature(f7)` + `nature_pos_attr(f56)` / `nature_neg_attr(f57)` 覆盖
    /// （语义单源 = lineup-code `resolve_effective_nature_id`，本函数只做 Option 收窄）。
    ///
    /// 三字段齐才给值：敌侧 PetData 不带 f56/f57 ⇒ `None`（不拿原始 nature 冒充有效性格，
    /// L1-019）。2026-12-14 实测：474 局双视角 5688 只己侧宠按此口径算出的 ± 对与
    /// `battle_attr/f14` 观测 930/930=100% 一致（见数据卡 §7.2）。
    pub fn effective_nature_id(&self) -> Option<i32> {
        let nature = i32::try_from(self.nature?).ok()?;
        let pos = i32::try_from(self.nature_pos_attr?).ok()?;
        let neg = i32::try_from(self.nature_neg_attr?).ok()?;
        loy_showdown_lineup_code::tables::resolve_effective_nature_id(nature, pos, neg)
    }

    /// camelCase JSON 消费面（与 `creature.rs`/`battle_roster.rs` 契约风格一致；只增不改）。
    fn to_json_value(&self) -> serde_json::Value {
        serde_json::json!({
            "entityId": self.entity_id,
            "formConf": self.form_conf,
            "confId": self.conf_id,
            "name": self.name,
            "level": self.level,
            "types": self.types,
            "stats": self.stats.as_ref().map(|dims| dims.iter().map(|d| serde_json::json!({
                "base": d.base, "calc": d.calc, "bonus": d.bonus, "total": d.total,
                // ADR-405 D2：个体值协议真值入口（我方 f14 才有）。
                "talent": d.talent, "talentAdd": d.talent_add,
            })).collect::<Vec<_>>()),
            "chargingSkillId": self.charging_skill_id,
            "dynamicSkills": self.dynamic_skills.iter().map(|s| serde_json::json!({
                "skillId": s.skill_id, "slot": s.slot,
                // 2026-11-10：回合态（skills 可用性真值；缺失不下发该键语义靠 None）
                "state": s.state,
                "castCnt": s.cast_cnt,
                "costEnergy": s.cost_energy,
                "cdRound": s.cd_round,
                "disableConfDamType": s.disable_conf_dam_type,
                // 伤害乘区/克制（语义未取证，只透传；伤害探针用它做假设检验）
                "damageParams": s.damage_params.iter().map(|d| serde_json::json!({
                    "petId": d.pet_id, "damageParam": d.damage_param,
                })).collect::<Vec<_>>(),
                "restraintTypes": s.restraint_types.iter().map(|r| serde_json::json!({
                    "petId": r.pet_id, "restraintType": r.restraint_type,
                })).collect::<Vec<_>>(),
            })).collect::<Vec<_>>(),
            "onField": self.on_field,
            "isEntered": self.is_entered,
            "isEnteredKnown": self.is_entered_known,
            "pos": self.pos,
            // RM-ARCH-007：簇号（state.f1；与协议 buff 账本 `petId` 同键，探针连接键）。
            "clusterId": self.cluster_id,
            // ADR-338：当前有效等级（state.f91；`level` 为基础等级 f10）。
            "liveLevel": self.live_level,
            // ADR-313 P1：逐只血脉（id + 系别英文名，`None` = 帧内无/表外）。
            // ⚠ 敌方侧消费方不得写入呈现字段（D5 红线），只允许统计/语料。
            "bloodId": self.blood_id,
            "bloodElement": self.blood_element,
            // ADR-405 D2/D6：配置面其余可得字段（Android JSON 读面的唯一入口——
            // `CreatureSlot` record 不扩，避免 UniFFI 绑定与 .so 必须同批重生成）。
            "nature": self.nature,
            // 2026-12-14：性格修改道具覆盖 ±（f56/f57；只己侧带）——有效性格的另半边。
            "naturePosAttr": self.nature_pos_attr,
            "natureNegAttr": self.nature_neg_attr,
            "seed": self.seed,
            "hasAbility": self.has_ability,
            "carriedSkillIds": self.carried_skill_ids,
            "skillPoolIds": self.skill_pool_ids,
        })
    }
}

/// `0x1316` creature → 白名单 `[["名","形态名"],...]`，按 `init_slots` 的初始槽序输出。
///
/// 2026-12-23：0x1316 wrapper 帧内顺序是揭示序（实机当前出战神 `咔咔鸟` 在首位：
/// `咔咔鸟/古卷/音速犬/…`），而 `init_slots.slot_index`（petId 段内偏移）才是 0x3bc 槽序
/// （与簇号/`decodeClusterSlot` 同空间）。按帧内序写 `SEED_CACHE` 会让 TS 名单整体旋转
/// ⇒ 音速犬（actorSlot=2）被归到古卷执政官、速度线/焦点按 activeSlot 高亮错宠。
/// `slots` 缺席/未命中时按原顺序兜底（不猜槽）；无名块（敌名隐藏）不进白名单（ADR-356）。
pub fn whitelist_pairs_json_by_slot(
    creatures: &[BattleCreature],
    slots: &[crate::battle_init_slots::InitSlot],
) -> String {
    let form_of = |c: &BattleCreature| -> String {
        form_conf_meta(c.form_conf)
            .and_then(|m| m.form_name.clone())
            .unwrap_or_default()
    };
    let mut pairs: Vec<(String, String)> = Vec::new();
    let mut used = vec![false; creatures.len()];
    let mut ordered_slots: Vec<&crate::battle_init_slots::InitSlot> = slots.iter().collect();
    ordered_slots.sort_by_key(|s| s.slot_index);
    for s in ordered_slots {
        // 槽 ↔ creature：实体锚优先（0x1316 双源同帧同值），其次簇号/名字命中。
        let idx = creatures.iter().enumerate().position(|(i, c)| {
            !used[i]
                && ((s.entity != 0 && c.entity_id == s.entity)
                    || (s.pet_id != 0 && c.cluster_id == Some(s.pet_id))
                    || (!s.name.trim().is_empty() && c.name == s.name))
        });
        if let Some(i) = idx {
            used[i] = true;
            let c = &creatures[i];
            let name = if !s.name.trim().is_empty() {
                s.name.clone()
            } else {
                c.name.clone()
            };
            if !name.trim().is_empty() {
                pairs.push((name, form_of(c)));
            }
        } else if !s.name.trim().is_empty() {
            pairs.push((s.name.clone(), String::new()));
        }
    }
    // 未命中槽的 creature（接口异常/旧帧缺 slot）按原顺序补齐，不丢已解析事实。
    for (i, c) in creatures.iter().enumerate() {
        if used[i] || c.name.trim().is_empty() {
            continue;
        }
        pairs.push((c.name.clone(), form_of(c)));
    }
    serde_json::to_string(&pairs).unwrap_or_else(|_| "[]".to_string())
}

/// `0x1316` 阵容快照的形态级抽取结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LineupCreatures {
    /// 载荷是否为 `0x1316`；`false` 时其余字段为空值（见 `note`）。
    pub applicable: bool,
    /// 我方阵容（`f6.5.2.2`，按帧内出现序）。
    pub my: Vec<BattleCreature>,
    /// 敌方阵容（`f6.6.2.2` 主源 + `f6.20.3.2` 镜像补全，按 entity_id 去重——f6.6 实测残缺）。
    pub enemy: Vec<BattleCreature>,
    /// 三锚不全被丢弃的条数（如实计数，不静默）。
    pub dropped: usize,
    /// 机械说明：不适用原因 / 走查停点 / 丢弃；一切正常时为空串。
    pub note: String,
}

/// `0x131a` 回合观测的 creature 抽取结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoundCreatures {
    /// 载荷是否为 `0x131a`；`false` 时其余字段为空值（见 `note`）。
    pub applicable: bool,
    /// 我方出战 creature（`f3.f2[].f44[].3.f2[]`；带六维块）。
    pub my_on_field: Vec<BattleCreature>,
    /// 敌方完整列表（`f3.f2[].f44[].8.f3[N].f2[]`，N=1..6 按簇序；**含未出场**）。
    pub enemy: Vec<BattleCreature>,
    /// 三锚不全被丢弃的条数。
    pub dropped: usize,
    /// 机械说明。
    pub note: String,
}

// ---- 抽取入口 ----

/// 从 `0x1316` 帧体抽出双方形态级阵容（entity_id + form_conf + 名字）。
///
/// `msg_type` 非 `0x1316` ⇒ `applicable = false` 空结果（不适用是事实，不是失败）。
pub fn extract_lineup_creatures(payload: &[u8], msg_type: Option<u16>) -> LineupCreatures {
    if msg_type != Some(LINEUP_MSG_TYPE) {
        return LineupCreatures {
            applicable: false,
            my: Vec::new(),
            enemy: Vec::new(),
            dropped: 0,
            note: format!("非 0x1316（msg_type={msg_type:?}）⇒ 不适用"),
        };
    }
    let mut out = LineupCreatures {
        applicable: true,
        my: Vec::new(),
        enemy: Vec::new(),
        dropped: 0,
        note: String::new(),
    };
    let walk = match walk_proto(payload, 0, payload.len()) {
        Ok(walk) => walk,
        Err(err) => {
            out.note = format!("载荷走查失败: {err}");
            return out;
        }
    };
    if !walk.exact() {
        out.note = format!("载荷走查未收尾: {}", walk.reason);
    }
    // DBT-PROTO-085（2026-11-27）：成员判据走 `parse_lineup_member`（允许 name 空），
    // 子块取法保持严格 `children`（不走容错续走——实测续走救不回块，真因是名字判据）。
    let mut unnamed = 0usize;
    for entity in top_children(payload, LINEUP_FIELD_ENTITY_BLOCK) {
        for side in children(&entity, LINEUP_FIELD_MY_SIDE_BLOCK) {
            out.my
                .extend(creatures_from_side_list(&side, &mut out.dropped, &mut unnamed));
        }
        let mut seen = out.enemy.iter().map(|c| c.entity_id).collect::<Vec<_>>();
        for side in children(&entity, LINEUP_FIELD_ENEMY_SIDE_BLOCK) {
            for creature in creatures_from_side_list(&side, &mut out.dropped, &mut unnamed) {
                seen.push(creature.entity_id);
                out.enemy.push(creature);
            }
        }
        for mirror in children(&entity, LINEUP_FIELD_ENEMY_MIRROR_BLOCK) {
            for wrapper in children(&mirror, LINEUP_FIELD_MIRROR_WRAPPER) {
                for creature in wrapper_creatures(&wrapper, &mut out.dropped, true) {
                    if !seen.contains(&creature.entity_id) {
                        seen.push(creature.entity_id);
                        out.enemy.push(creature);
                    }
                }
            }
        }
    }
    if out.dropped > 0 {
        append_note(&mut out.note, &format!("丢弃 {} 条三锚不全的 creature", out.dropped));
    }
    if unnamed > 0 {
        // L1-019：空名字块（未上场槽）已保留——这是 DBT-PROTO-085 的修复点，必须可见。
        append_note(
            &mut out.note,
            &format!("保留 {unnamed} 条空名字 creature（未上场槽，DBT-PROTO-085）"),
        );
    }
    out
}

/// 从 `0x131a` 帧体抽出我方出战与敌方完整列表的 creature。
///
/// `msg_type` 非 `0x131a` ⇒ `applicable = false` 空结果。
pub fn extract_round_creatures(payload: &[u8], msg_type: Option<u16>) -> RoundCreatures {
    extract_round_creatures_impl(payload, msg_type, true)
}

/// 同 [`extract_round_creatures`]，但**保留帧内名字为空的块**（`require_name=false`）。
///
/// 为什么需要（RM-ARCH-007 状态型探针，2026-11-10 实测）：`0x131a` 里**敌方尚未揭示**
/// 的精灵 `f3` 名字是空串（取证实例：冥古龙 entity=605 在多层降级期间名字一直为空），
/// 严格口径按「三锚不全」丢弃 ⇒ 整只精灵在数据面消失。对**呈现**来说这是对的（没有
/// 可显示名字），但对**状态探针/统计分析**是丢样本：`entity_id + form_conf + f15`
/// 三锚仍在，等级 `f91` 也仍在下发。
///
/// 纪律：既有 [extract_round_creatures] 语义**不变**（呈现侧继续只用有名字的块）；
/// 本函数只给探针/质量工具用，调用方必须自己处理空名字（不得据此推断身份，L1-019）。
pub fn extract_round_creatures_including_unnamed(
    payload: &[u8],
    msg_type: Option<u16>,
) -> RoundCreatures {
    extract_round_creatures_impl(payload, msg_type, false)
}

fn extract_round_creatures_impl(
    payload: &[u8],
    msg_type: Option<u16>,
    require_name: bool,
) -> RoundCreatures {
    if msg_type != Some(TURN_MSG_TYPE) {
        return RoundCreatures {
            applicable: false,
            my_on_field: Vec::new(),
            enemy: Vec::new(),
            dropped: 0,
            note: format!("非 0x131a（msg_type={msg_type:?}）⇒ 不适用"),
        };
    }
    let mut out = RoundCreatures {
        applicable: true,
        my_on_field: Vec::new(),
        enemy: Vec::new(),
        dropped: 0,
        note: String::new(),
    };
    let walk = match walk_proto(payload, 0, payload.len()) {
        Ok(walk) => walk,
        Err(err) => {
            out.note = format!("载荷走查失败: {err}");
            return out;
        }
    };
    if !walk.exact() {
        out.note = format!("载荷走查未收尾: {}", walk.reason);
    }
    for root in top_children(payload, ROUND_FIELD_ROOT) {
        for item in children(&root, ROUND_FIELD_ITEM) {
            for pool in children(&item, ROUND_FIELD_POOL) {
                for wrapper in children(&pool, ROUND_FIELD_MY_CONTAINER) {
                    out.my_on_field
                        .extend(wrapper_creatures(&wrapper, &mut out.dropped, require_name));
                }
                for container in children(&pool, ROUND_FIELD_ENEMY_CONTAINER) {
                    for wrapper in children(&container, ROUND_FIELD_MY_CONTAINER) {
                        out.enemy
                            .extend(wrapper_creatures(&wrapper, &mut out.dropped, require_name));
                    }
                }
            }
        }
    }
    if out.dropped > 0 {
        append_note(&mut out.note, &format!("丢弃 {} 条三锚不全的 creature", out.dropped));
    }
    out
}

// ---- 内部走查 ----

/// 顶层指定字段（wire=2）子块（`children` 需先走查一层，此处直接对原始载荷取顶层）。
fn top_children(payload: &[u8], field_no: u32) -> Vec<Vec<u8>> {
    children(payload, field_no)
}

/// 1316 侧块：`.<2>` 列表容器 → `.<2>` 单只 creature（与 `lineup.rs` 同构路径）。
///
/// 成员判据用 [`parse_lineup_member`]（**DBT-PROTO-085**：允许 name 空），
/// 与严格的 `parse_creature`（round/呈现侧，ADR-338）分开。
/// 注意：本帧型（2026-09-21 fixture）成员块**不带 cluster**；真实 cluster 由
/// 0x131a creature `state.f1` 提供（ADR-453 D3），不得在此合成。
fn creatures_from_side_list(
    side: &[u8],
    dropped: &mut usize,
    unnamed: &mut usize,
) -> Vec<BattleCreature> {
    let mut out = Vec::new();
    for list in children(side, LINEUP_FIELD_MEMBER_LIST) {
        for member in children(&list, LINEUP_FIELD_MEMBER) {
            match parse_lineup_member(&member) {
                Some((creature, was_unnamed)) => {
                    if was_unnamed {
                        *unnamed += 1;
                    }
                    out.push(creature);
                }
                None => *dropped += 1,
            }
        }
    }
    out
}

/// 阵容成员解析（**DBT-PROTO-085**，2026-11-27）：`0x1316` 专用口径。
///
/// 实测真因：**未上场槽的 `f3`（名字）存在但长度为 0** ⇒ `printable_name` 返回 `None` ⇒
/// 严格口径 `name?` 把整只丢掉，于是被观战方 6 只只解析出 0~5 只（最极端一局 my=0、
/// 同侧 `dropped` 达 12）。
///
/// 本函数判据：
/// - `entity_id` **必须有**（与 `0x132c` roster 匹配的唯一锚）；
/// - `name` **允许为空**（空名字是协议事实：未上场槽不下发名字）；
/// - 必须至少有一个**形态锚**（`form_conf > 0` 或 `conf > 0`），否则仍判非 creature。
///
/// 返回 `(creature, 是否无名)`；无名计数由调用方写进 `note`（L1-019 可见）。
/// **不用于** `0x131a` 敌方呈现面——那里保持 ADR-338「不认无名块」。
fn parse_lineup_member(member: &[u8]) -> Option<(BattleCreature, bool)> {
    let creature = parse_creature_relaxed(member, false)?;
    if creature.entity_id == 0 {
        return None;
    }
    if creature.form_conf == 0 && creature.conf_id.unwrap_or(0) == 0 {
        return None;
    }
    let unnamed = creature.name.is_empty();
    Some((creature, unnamed))
}

/// **成员块列表 → creature**（0x3bc 首发帧 `f1.f7[]`；每块 = wrapper{f1=pos, f2=PetData}）。
///
/// 2026-11-08 实机定案：`0x3bc` 的 6 个成员块与 `0x1316/0x131a` 的 `BattleInsidePetInfo`
/// **同构**（同一套 `PetData` 字段：f2 形态/f7 性格/f10 等级/f12 技能/f13 特性/f14 六维/
/// f15 图鉴 conf/f22 种子/f47 血脉）⇒ **首发界面就能读到性格/个体/特性/技能/面板**，
/// 不必等 0x132c（旧实现只读名字 f3，随机位名字空 ⇒ 整块丢弃，是本轮报障真因）。
///
/// 纪律：单块解析失败只计数、不影响其余块（不猜，L1-019）。
pub fn extract_creatures_from_members(members: &[Vec<u8>]) -> (Vec<BattleCreature>, usize) {
    let mut out = Vec::new();
    let mut dropped = 0usize;
    for member in members {
        // wrapper f2 = PetData（与 `wrapper_creatures` 同路径；f1=state 此处不必解）。
        let pets = children(member, WRAPPER_FIELD_CREATURE);
        if pets.is_empty() {
            dropped += 1;
            continue;
        }
        for pet in pets {
            // 首发帧：名字可为空（随机位占位），不得因此丢块。
            match parse_creature_relaxed(&pet, false) {
                Some(c) => out.push(c),
                None => dropped += 1,
            }
        }
    }
    (out, dropped)
}

/// wrapper 消息（f1=state、f2=creature）→ creature（动态技能从 state 提取）。
fn wrapper_creatures(wrapper: &[u8], dropped: &mut usize, require_name: bool) -> Vec<BattleCreature> {
    let mut out = Vec::new();
    for raw in children(wrapper, WRAPPER_FIELD_CREATURE) {
        match parse_creature_relaxed(&raw, require_name) {
            Some(mut creature) => {
                for state in children(wrapper, WRAPPER_FIELD_STATE) {
                    creature.dynamic_skills = parse_dynamic_skills(&state);
                    // state.f35 = charging_skill_id（官方 schema）；state 块存在而字段缺省
                    // ⇒ proto3 默认 0 = 不在蓄力（与「无 state 块」区分，不混为一谈）。
                    creature.charging_skill_id =
                        Some(parse_state_varint(&state, STATE_FIELD_CHARGING_SKILL_ID).unwrap_or(0));
                    // 2026-11-01（官方 schema 校正）：f2 = pos（位次）、f70 = is_entered（在场位）。
                    // **ADR-258（2026-11-02 实机）**：f70 存在时只认它；`pos==1` 仅在 f70
                    // 缺失的旧帧兜底。旧实现无条件 `is_entered || pos==1` 把「队伍首发位」
                    // 误判为在场（实机：实际在场溯源钟，却把 pos=1 的迪莫当出战）。
                    let pos = parse_state_pos(&state);
                    creature.pos = pos;
                    let entered = parse_state_varint(&state, STATE_FIELD_IS_ENTERED);
                    creature.is_entered_known = entered.is_some();
                    creature.is_entered = entered.map(|v| v != 0).unwrap_or(false);
                    creature.enter_index = parse_state_varint(&state, STATE_FIELD_ENTER_INDEX);
                    // ADR-338：当前有效等级（f91）。注意 f10（creature.level）是基础等级。
                    creature.live_level = parse_state_varint(&state, STATE_FIELD_LEVEL);
                    // RM-ARCH-007：簇号（state.f1）——buff 账本连接键。
                    creature.cluster_id = parse_state_varint(&state, STATE_FIELD_CLUSTER);
                    creature.on_field = if creature.is_entered_known {
                        creature.is_entered
                    } else {
                        pos == Some(1)
                    };
                    creature.battle_attr = parse_battle_attr(&state);
                    // 携带技能表在 creature（PetData.f12）上，不在 state 上——见 parse_creature。
                }
                out.push(creature);
            }
            None => *dropped += 1,
        }
    }
    out
}

/// state 块 `f2` → **pos（场上位次，i64）**；缺省 = None（不猜）。
/// 注意：场下编码为 `u64::MAX`，按 i64 解释即 -1。
fn parse_state_pos(state: &[u8]) -> Option<i64> {
    let w = walk_proto(state, 0, state.len()).ok()?;
    for (field, value) in w.fields.iter().zip(w.values.iter()) {
        if field.0 == STATE_FIELD_POS && field.1 == WIRE_VARINT {
            if let WireValue::Varint(n) = value {
                return Some(trunc_u64(*n) as i64);
            }
        }
    }
    None
}

/// `PetSkillInfo`（`PetData.f12`）→ 携带技能 id（`skill_data[]` 里 `is_equipped=true`，按 `pos` 升序）。
///
/// 边界：无 `skill_data` / 无 equipped 项 ⇒ 空（消费端回落簇面，不猜）。
/// `PetSkillInfo` 全部 `skill_data[].id`（含未装备；首发帧技能池口径）。
fn parse_all_skill_ids_from_pet_skill_info(info: &[u8]) -> Vec<u64> {
    let Ok(info_walk) = walk_proto(info, 0, info.len()) else {
        return Vec::new();
    };
    let mut out: Vec<u64> = Vec::new();
    for (f2, v2) in info_walk.fields.iter().zip(info_walk.values.iter()) {
        if f2.0 != SKILL_INFO_FIELD_DATA || f2.1 != WIRE_LENGTH_DELIMITED {
            continue;
        }
        let WireValue::Bytes(entry) = v2 else { continue };
        if let Some(id) = first_varint(entry, SKILL_DATA_FIELD_ID) {
            out.push(id);
        }
    }
    out
}

fn parse_carried_skills_from_pet_skill_info(info: &[u8]) -> Vec<u64> {
    let Ok(info_walk) = walk_proto(info, 0, info.len()) else {
        return Vec::new();
    };
    let mut out: Vec<(u64, u64)> = Vec::new(); // (pos, skill_id)
    for (f2, v2) in info_walk.fields.iter().zip(info_walk.values.iter()) {
        if f2.0 != SKILL_INFO_FIELD_DATA || f2.1 != WIRE_LENGTH_DELIMITED {
            continue;
        }
        let WireValue::Bytes(entry) = v2 else { continue };
        let Ok(ew) = walk_proto(entry, 0, entry.len()) else { continue };
        let mut id: Option<u64> = None;
        let mut equipped = false;
        let mut pos: u64 = 0;
        for (f3, v3) in ew.fields.iter().zip(ew.values.iter()) {
            match (f3.0, v3) {
                (SKILL_DATA_FIELD_ID, WireValue::Varint(n)) if id.is_none() => {
                    id = Some(trunc_u64(*n));
                }
                (SKILL_DATA_FIELD_EQUIPPED, WireValue::Varint(n)) => equipped = *n != 0,
                (SKILL_DATA_FIELD_POS, WireValue::Varint(n)) => pos = trunc_u64(*n),
                _ => {}
            }
        }
        if equipped {
            if let Some(id) = id {
                out.push((pos, id));
            }
        }
    }
    out.sort_by_key(|(pos, _)| *pos);
    out.into_iter().map(|(_, id)| id).collect()
}

/// state `f6 battle_attr`（repeated int32）→ 原始数组（语义未确认，仅透传）。
pub(crate) fn parse_battle_attr(state: &[u8]) -> Vec<i64> {
    let Ok(w) = walk_proto(state, 0, state.len()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (field, value) in w.fields.iter().zip(w.values.iter()) {
        if field.0 == STATE_FIELD_BATTLE_ATTR {
            if let WireValue::Varint(n) = value {
                out.push(trunc_u64(*n) as i64);
            }
        }
    }
    out
}

/// state 块指定字段的 varint 值。
fn parse_state_varint(state: &[u8], want: u32) -> Option<u64> {
    let w = walk_proto(state, 0, state.len()).ok()?;
    for (field, value) in w.fields.iter().zip(w.values.iter()) {
        if field.0 == want && field.1 == WIRE_VARINT {
            if let WireValue::Varint(n) = value {
                return Some(trunc_u64(*n));
            }
        }
    }
    None
}

/// state 块 f8/f73 子块 → 动态技能条目（f39 技能 id + f25 槽位）。
fn parse_dynamic_skills(state: &[u8]) -> Vec<DynamicSkillEntry> {
    let mut out = Vec::new();
    for field_no in STATE_FIELD_DYNAMIC_SKILLS {
        for entry in children(state, field_no) {
            let skill_id = first_varint(&entry, DYNAMIC_FIELD_SKILL_ID);
            let Some(skill_id) = skill_id else { continue };
            out.push(DynamicSkillEntry {
                skill_id,
                slot: first_varint(&entry, DYNAMIC_FIELD_SLOT),
                state: first_varint(&entry, SKILL_ROUND_FIELD_STATE),
                cast_cnt: first_varint(&entry, SKILL_ROUND_FIELD_CAST_CNT),
                cost_energy: first_varint(&entry, SKILL_ROUND_FIELD_COST_ENERGY),
                cd_round: first_varint(&entry, SKILL_ROUND_FIELD_CD_ROUND),
                disable_conf_dam_type: first_varint(&entry, SKILL_ROUND_FIELD_DISABLE_DAM_TYPE)
                    .map(|v| v != 0),
                damage_params: parse_damage_params(&entry),
                restraint_types: parse_restraint_types(&entry),
            });
        }
    }
    out
}

/// `f26 damage_params[]` → `DamageParamEntry`（`pet_id` 可能缺失，如实 None）。
fn parse_damage_params(entry: &[u8]) -> Vec<DamageParamEntry> {
    let mut out = Vec::new();
    for blk in children(entry, SKILL_ROUND_FIELD_DAMAGE_PARAMS) {
        let Ok(w) = walk_proto(&blk, 0, blk.len()) else { continue };
        let mut pet_id: Option<u64> = None;
        let mut value: Option<i64> = None;
        for (f, v) in w.fields.iter().zip(w.values.iter()) {
            if f.1 != WIRE_VARINT {
                continue;
            }
            let WireValue::Varint(n) = v else { continue };
            let n = u64::try_from(*n).unwrap_or(0);
            match f.0 {
                1 if pet_id.is_none() => pet_id = Some(n),
                2 if value.is_none() => value = Some(n as i64),
                _ => {}
            }
        }
        if pet_id.is_some() || value.is_some() {
            out.push(DamageParamEntry { pet_id, damage_param: value });
        }
    }
    out
}

/// `f27 restraint_types[]` → `RestraintEntry`。
fn parse_restraint_types(entry: &[u8]) -> Vec<RestraintEntry> {
    let mut out = Vec::new();
    for blk in children(entry, SKILL_ROUND_FIELD_RESTRAINT_TYPES) {
        let Ok(w) = walk_proto(&blk, 0, blk.len()) else { continue };
        let mut pet_id: Option<u64> = None;
        let mut value: Option<i64> = None;
        for (f, v) in w.fields.iter().zip(w.values.iter()) {
            if f.1 != WIRE_VARINT {
                continue;
            }
            let WireValue::Varint(n) = v else { continue };
            let n = u64::try_from(*n).unwrap_or(0);
            match f.0 {
                1 if pet_id.is_none() => pet_id = Some(n),
                // 有符号：-1(u64::MAX) 按 i64 还原
                2 if value.is_none() => value = Some(n as i64),
                _ => {}
            }
        }
        if pet_id.is_some() || value.is_some() {
            out.push(RestraintEntry { pet_id, restraint_type: value });
        }
    }
    out
}

/// creature 消息解析：三锚（entity/form_conf/名字）任一缺失 ⇒ `None`（如实丢弃，不猜）。
fn parse_creature(member: &[u8]) -> Option<BattleCreature> {
    // 1316/131a 口径：entity/form_conf/name 三者缺一即视为「不是 creature 块」。
    parse_creature_relaxed(member, true)
}

/// `require_name=false` = 首发帧口径（2026-11-08）：随机位的 `name` 长度 0、
/// `form_conf` 可能为共享占位，但 conf/entity/等级/技能/六维仍有效 ⇒ 不得因缺名丢弃。
fn parse_creature_relaxed(member: &[u8], require_name: bool) -> Option<BattleCreature> {
    let walk = walk_proto(member, 0, member.len()).ok()?;
    let mut entity_id: Option<u64> = None;
    let mut form_conf: Option<u64> = None;
    let mut conf_id: Option<u64> = None;
    let mut name: Option<String> = None;
    let mut level: Option<u64> = None;
    let mut types: Vec<u64> = Vec::new();
    let mut nature: Option<u64> = None;
    let mut nature_pos_attr: Option<u64> = None;
    let mut nature_neg_attr: Option<u64> = None;
    let mut seed: Option<u64> = None;
    let mut has_ability = false;
    let mut ability_raw: Option<Vec<u8>> = None;
    let mut has_skill = false;
    let mut carried_skill_ids: Vec<u64> = Vec::new();
    let mut skill_pool_ids: Vec<u64> = Vec::new();
    let mut blood_id: Option<u64> = None;
    for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
        match (field.0, value) {
            (CREATURE_FIELD_BLOOD, WireValue::Varint(n)) if blood_id.is_none() => {
                blood_id = Some(trunc_u64(*n));
            }
            (CREATURE_FIELD_NATURE, WireValue::Varint(n)) if nature.is_none() => {
                nature = Some(trunc_u64(*n));
            }
            (CREATURE_FIELD_NATURE_POS, WireValue::Varint(n)) if nature_pos_attr.is_none() => {
                nature_pos_attr = Some(trunc_u64(*n));
            }
            (CREATURE_FIELD_NATURE_NEG, WireValue::Varint(n)) if nature_neg_attr.is_none() => {
                nature_neg_attr = Some(trunc_u64(*n));
            }
            (CREATURE_FIELD_SEED, WireValue::Varint(n)) if seed.is_none() => {
                seed = Some(trunc_u64(*n));
            }
            (CREATURE_FIELD_ABILITY, WireValue::Bytes(raw)) => {
                has_ability = true;
                if ability_raw.is_none() {
                    ability_raw = Some(raw.clone());
                }
            }
            (CREATURE_FIELD_SKILL, WireValue::Bytes(raw)) => {
                has_skill = true;
                carried_skill_ids = parse_carried_skills_from_pet_skill_info(raw);
                skill_pool_ids = parse_all_skill_ids_from_pet_skill_info(raw);
            }
            (CREATURE_FIELD_ENTITY, WireValue::Varint(n)) if entity_id.is_none() => {
                entity_id = Some(trunc_u64(*n));
            }
            (CREATURE_FIELD_FORM_CONF, WireValue::Varint(n)) if form_conf.is_none() => {
                form_conf = Some(trunc_u64(*n));
            }
            (CREATURE_FIELD_CONF, WireValue::Varint(n)) if conf_id.is_none() => {
                conf_id = Some(trunc_u64(*n));
            }
            (CREATURE_FIELD_NAME, WireValue::Bytes(raw)) if name.is_none() => {
                name = printable_name(raw);
            }
            (CREATURE_FIELD_LEVEL, WireValue::Varint(n)) if level.is_none() => {
                level = Some(trunc_u64(*n));
            }
            (CREATURE_FIELD_TYPES, WireValue::Varint(n)) => types.push(trunc_u64(*n)),
            _ => {}
        }
    }
    // 严格口径（1316/131a）：entity/name 缺一即非 creature 块（ADR-338：呈现侧不认无名块）；
    // 首发口径（0x3bc 成员块）：两者都可缺（随机位无名、离线夹具可能不含 entity）。
    //
    // **DBT-PROTO-085（2026-11-27）不在本函数修**：阵容解析另有入口
    // （`parse_lineup_member`，允许 name 空但要求 entity+形态锚），保持本函数语义不变。
    let entity_id = if require_name { entity_id? } else { entity_id.unwrap_or(0) };
    let name = if require_name { name? } else { name.unwrap_or_default() };
    Some(BattleCreature {
        entity_id,
        form_conf: form_conf.unwrap_or(0),
        conf_id,
        name,
        level,
        types,
        stats: parse_stats(member),
        dynamic_skills: Vec::new(),
        charging_skill_id: None,
        on_field: false,
        pos: None,
        carried_skill_ids,
        skill_pool_ids,
        is_entered: false,
        is_entered_known: false,
        enter_index: None,
        live_level: None,
        cluster_id: None,
        nature,
        nature_pos_attr,
        nature_neg_attr,
        seed,
        has_ability,
        ability_raw,
        has_skill,
        battle_attr: Vec::new(),
        // 血脉：id → 系别走 lineup-code 单一表（表外/无血脉 ⇒ None，不猜）。
        blood_element: blood_id
            .and_then(|id| u32::try_from(id).ok())
            .and_then(|id| {
                loy_showdown_lineup_code::tables::blood_id_to_element(id as i32)
            }),
        blood_id,
    })
}

/// `f14` 六维块 → 六维（f1..f6 子块各含 f1=base/f3=calc/f6=bonus）；任一维缺失 ⇒ `None`
/// （敌侧实测无此块；我方实测全六维——部分块不产出半套，L1-019）。
fn parse_stats(member: &[u8]) -> Option<Vec<StatValue>> {
    let block = children(member, CREATURE_FIELD_STATS).into_iter().next()?;
    let mut dims = Vec::with_capacity(6);
    for dim in 1..=6u32 {
        let sub = children(&block, dim).into_iter().next()?;
        let base = first_varint(&sub, 1)?;
        let calc = first_varint(&sub, 3)?;
        let bonus = first_varint(&sub, 6)?;
        // 2026-11-02：官方 schema —— f2 = talent（个体值）、f7 = talent_add_value（可为负）。
        let talent = first_varint(&sub, 2).unwrap_or(0);
        let talent_add = first_varint(&sub, 7).map(|v| v as i64).unwrap_or(0);
        dims.push(StatValue { base, calc, bonus, total: calc + bonus, talent, talent_add });
    }
    Some(dims)
}

/// 首个指定字段 varint（无 ⇒ `None`）。
pub(crate) fn first_varint(block: &[u8], field_no: u32) -> Option<u64> {
    let walk = walk_proto(block, 0, block.len()).ok()?;
    for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
        if field.0 == field_no {
            if let WireValue::Varint(n) = value {
                return Some(trunc_u64(*n));
            }
        }
    }
    None
}

/// u128 → u64 截断（varint 走查以 u128 承载；实体 id 实测 64 位内，超出即如实截断）。
pub(crate) fn trunc_u64(n: u128) -> u64 {
    n as u64
}

fn append_note(note: &mut String, extra: &str) {
    if note.is_empty() {
        note.push_str(extra);
    } else {
        note.push_str("；");
        note.push_str(extra);
    }
}

// ---- JSON 消费面（P3 接线用；契约只增不改）----

/// `LineupCreatures` → JSON（camelCase；`{"applicable":..,"my":[..],"enemy":[..],"dropped":..,"note":..}`）。
pub fn lineup_creatures_json(result: &LineupCreatures) -> String {
    serde_json::json!({
        "applicable": result.applicable,
        "my": result.my.iter().map(|c| c.to_json_value()).collect::<Vec<_>>(),
        "enemy": result.enemy.iter().map(|c| c.to_json_value()).collect::<Vec<_>>(),
        "dropped": result.dropped,
        "note": result.note,
    })
    .to_string()
}

/// `RoundCreatures` → JSON（同上风格；`myOnField`/`enemy`）。
pub fn round_creatures_json(result: &RoundCreatures) -> String {
    serde_json::json!({
        "applicable": result.applicable,
        "myOnField": result.my_on_field.iter().map(|c| c.to_json_value()).collect::<Vec<_>>(),
        "enemy": result.enemy.iter().map(|c| c.to_json_value()).collect::<Vec<_>>(),
        "dropped": result.dropped,
        "note": result.note,
    })
    .to_string()
}

// ===========================================================================
// P2 · form_conf 种子映射 + 愿力冲击变体事实（ADR-114 §3.2）
// ===========================================================================

/// 种子表（离线采收：4 局实机 132c 帧——20261007 fixture + 20260921 三局 pcap，
/// 生成器 `tools/protocol/gen_form_conf_seed.py`；重跑即随新的协议采集增长）。
const FORM_CONF_SEED_JSON: &str = include_str!("../data/form_conf_seed.json");

/// `form_conf`（f11 / creature `.2`）→ 图鉴页 `conf`（f12）+ 标签。
///
/// **边界（实测 20261014，L1-019 如实登记）**：
/// - f11 对**共享占位值**（实测 `1007`/`20000000`：多只不同种族宠物共用同一 f11）
///   不具形态区分度——生成器已将其归入 `ambiguous` 段**不入表**；本查询返回 `None`
///   ⇒ 消费端走名字回落（ADR-114 D3 口径）；
/// - 种子只覆盖已取流对局中出现过的形态（当前 32 条），未命中 ≠ 未知形态，同为名字回落；
/// - 运行时增长：消费端可随每局 132c 的 f11↔f12 对自增缓存（P3 接线），种子表仅冷启动底座。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FormConfMeta {
    /// 形态级配置 id（= creature `.2` / 132c f11）。
    pub form_conf: u64,
    /// 图鉴页 id（= 132c f12 = 本仓 pets.json `game_base_conf_id` 空间）。
    pub conf: u64,
    /// 宠物名（pets.json 联立；`None` = 图鉴未标注——事实仍收录）。
    pub pet_name: Option<String>,
    /// 形态名（同上；单形态宠物为 `None`）。
    pub form_name: Option<String>,
}

static FORM_CONF_SEED: std::sync::OnceLock<Vec<FormConfMeta>> = std::sync::OnceLock::new();

fn form_conf_seed() -> &'static [FormConfMeta] {
    FORM_CONF_SEED.get_or_init(|| {
        let Ok(value) = serde_json::from_str::<serde_json::Value>(FORM_CONF_SEED_JSON) else {
            return Vec::new();
        };
        value
            .get("entries")
            .and_then(|entries| entries.as_array())
            .map(|entries| {
                entries
                    .iter()
                    .filter_map(|entry| {
                        Some(FormConfMeta {
                            form_conf: entry.get("formConf")?.as_u64()?,
                            conf: entry.get("conf")?.as_u64()?,
                            pet_name: entry.get("petName").and_then(|v| v.as_str()).map(str::to_string),
                            form_name: entry.get("formName").and_then(|v| v.as_str()).map(str::to_string),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default()
    })
}

/// 查询 `form_conf` 的种子映射；未命中（含共享占位值）返回 `None`——消费端走名字回落。
pub fn form_conf_meta(form_conf: u64) -> Option<&'static FormConfMeta> {
    form_conf_seed().iter().find(|meta| meta.form_conf == form_conf)
}

/// 种子表全量 JSON（透传生成器原文件，含 `ambiguous` 多义登记段；引导/校验用）。
pub fn form_conf_seed_json() -> String {
    FORM_CONF_SEED_JSON.to_string()
}

/// `conf_id → (宠物名, 形态名, form_type)` 全量映射（**生成物**，勿手改）：
/// `assets/seed_data/pets.json` 全量导出（`tools/protocol/gen_pet_conf_names.py`）。
///
/// 用途（2026-11-02「爵士鹿首领化没记录」）：首领化/进化改的是 `conf_id`（`PetData.f15`），
/// 而 `form_conf_seed` 由本仓协议采集采收、只覆盖见过的形态 ⇒ 未采集到的形态（如波普鹿 5020）
/// 解析不到名字。本表按 `conf_id` 兜底，覆盖全部 575 个形态配置。
const PET_CONF_NAMES_JSON: &str = include_str!("../data/pet_conf_names.json");

/// `conf_id → (pet_name, form_name, form_type)`；未命中 = None（不猜）。
pub fn pet_conf_name(conf: u64) -> Option<(String, Option<String>, String)> {
    static CACHE: std::sync::OnceLock<std::collections::HashMap<u64, (String, Option<String>, String)>> =
        std::sync::OnceLock::new();
    let map = CACHE.get_or_init(|| {
        let mut m = std::collections::HashMap::new();
        let Ok(v) = serde_json::from_str::<serde_json::Value>(PET_CONF_NAMES_JSON) else {
            return m;
        };
        if let Some(obj) = v.as_object() {
            for (k, val) in obj {
                let Ok(conf) = k.parse::<u64>() else { continue };
                let pet = val.get("petName").and_then(|x| x.as_str()).unwrap_or("").to_string();
                let form = val.get("formName").and_then(|x| x.as_str()).map(|s| s.to_string());
                let ft = val.get("formType").and_then(|x| x.as_str()).unwrap_or("default").to_string();
                if !pet.is_empty() {
                    m.insert(conf, (pet, form, ft));
                }
            }
        }
        m
    });
    map.get(&conf).cloned()
}

/// `conf_id → (特性 id, 特性名)`（`pets.json` 形态 `trait` 字段，由
/// `tools/protocol/gen_pet_conf_names.py` 生成进同一张表）。
///
/// 表外 / 产物未带该字段 ⇒ `None`（不猜，L1-019）。
pub fn pet_conf_trait(conf: u64) -> Option<(u64, String)> {
    static CACHE: std::sync::OnceLock<std::collections::HashMap<u64, (u64, String)>> =
        std::sync::OnceLock::new();
    let map = CACHE.get_or_init(|| {
        let mut m = std::collections::HashMap::new();
        let Ok(v) = serde_json::from_str::<serde_json::Value>(PET_CONF_NAMES_JSON) else {
            return m;
        };
        if let Some(obj) = v.as_object() {
            for (k, val) in obj {
                let Ok(conf) = k.parse::<u64>() else { continue };
                let Some(id) = val.get("traitId").and_then(|x| x.as_u64()) else {
                    continue;
                };
                let name = val.get("traitName").and_then(|x| x.as_str()).unwrap_or("");
                if id > 0 && !name.is_empty() {
                    m.insert(conf, (id, name.to_string()));
                }
            }
        }
        m
    });
    map.get(&conf).cloned()
}

/// `conf_id → 本地形态 id`（`pets.json` 形态 `id`，供前端按 (family, formId) 取小头像）。
///
/// 表外 / 产物未带该字段 ⇒ `None`（调用方退回默认形态头像，不猜）。
pub fn pet_conf_form_id(conf: u64) -> Option<u64> {
    static CACHE: std::sync::OnceLock<std::collections::HashMap<u64, u64>> =
        std::sync::OnceLock::new();
    let map = CACHE.get_or_init(|| {
        let mut m = std::collections::HashMap::new();
        let Ok(v) = serde_json::from_str::<serde_json::Value>(PET_CONF_NAMES_JSON) else {
            return m;
        };
        if let Some(obj) = v.as_object() {
            for (k, val) in obj {
                let Ok(conf) = k.parse::<u64>() else { continue };
                if let Some(id) = val.get("formId").and_then(|x| x.as_u64()) {
                    m.insert(conf, id);
                }
            }
        }
        m
    });
    map.get(&conf).copied()
}

/// 形态区间：`conf_id → (身高min, 身高max, 体重min, 体重max)`（协议同单位 cm / g）。
///
/// 来源 = 同表 `pet_conf_names.json`（`pets.json` 生成）。任一维缺失 ⇒ `None`（不猜）。
pub(crate) fn pet_conf_ranges(conf: u64) -> Option<(f64, f64, f64, f64)> {
    static CACHE: std::sync::OnceLock<std::collections::HashMap<u64, (f64, f64, f64, f64)>> =
        std::sync::OnceLock::new();
    let map = CACHE.get_or_init(|| {
        let mut m = std::collections::HashMap::new();
        let Ok(v) = serde_json::from_str::<serde_json::Value>(PET_CONF_NAMES_JSON) else {
            return m;
        };
        if let Some(obj) = v.as_object() {
            for (k, val) in obj {
                let Ok(conf) = k.parse::<u64>() else { continue };
                let num = |key: &str| val.get(key).and_then(|x| x.as_f64());
                if let (Some(a), Some(b), Some(c), Some(d)) =
                    (num("heightMin"), num("heightMax"), num("weightMin"), num("weightMax"))
                {
                    m.insert(conf, (a, b, c, d));
                }
            }
        }
        m
    });
    map.get(&conf).copied()
}

/// 种子定表条数（`ambiguous` 不计）。
pub fn form_conf_seed_len() -> usize {
    form_conf_seed().len()
}

// ---- 愿力冲击变体事实（20261014 双表枚举核验：7700001..19 与 7700101..19 均
//      skill_dam_type 2..20 严格顺排、一系别一变体；核心版威力 80、应对版 200）----
//
// **只出事实不出标签**：`skill_dam_type` → 系别名 的映射归消费层（types.json 侧联立；
// 已校准 15/19 槽，2/7 两槽未定——登记为债，禁猜，L1-019）。

/// 愿力冲击核心变体 id 下界（含）。
pub const WISH_STRIKE_ID_MIN: u64 = 7_700_001;
/// 愿力冲击核心变体 id 上界（含）。
pub const WISH_STRIKE_ID_MAX: u64 = 7_700_019;
/// 应对！愿力冲击变体 id 下界（含）。
pub const WISH_STRIKE_COUNTER_ID_MIN: u64 = 7_700_101;
/// 应对！愿力冲击变体 id 上界（含）。
pub const WISH_STRIKE_COUNTER_ID_MAX: u64 = 7_700_119;

/// 愿力冲击核心变体（7700001..7700019）→ `skill_dam_type`（2..20，一系别一档）。
pub fn wish_strike_dam_type(skill_id: u64) -> Option<u64> {
    (WISH_STRIKE_ID_MIN..=WISH_STRIKE_ID_MAX)
        .contains(&skill_id)
        .then(|| skill_id - WISH_STRIKE_ID_MIN + 2)
}

/// 应对！愿力冲击变体（7700101..7700119，威力 200 版）→ `skill_dam_type`（2..20）。
pub fn wish_strike_counter_dam_type(skill_id: u64) -> Option<u64> {
    (WISH_STRIKE_COUNTER_ID_MIN..=WISH_STRIKE_COUNTER_ID_MAX)
        .contains(&skill_id)
        .then(|| skill_id - WISH_STRIKE_COUNTER_ID_MIN + 2)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn non_target_msg_type_is_not_applicable() {
        let lu = extract_lineup_creatures(&[0x08, 0x01], Some(0x1324));
        assert!(!lu.applicable);
        let rd = extract_round_creatures(&[0x08, 0x01], Some(0x1316));
        assert!(!rd.applicable);
    }

    #[test]
    fn creature_requires_all_three_anchors() {
        // 只有 f2/f3，缺 f1(entity_id) ⇒ 丢弃。
        let member: &[u8] = &[
            0x10, 0x84, 0xA1, 0x19, // f2 varint=410020ish
            0x1A, 0x03, 0xE6, 0xA3, 0x92, // f3 bytes "严"
        ];
        assert!(parse_creature(member).is_none());
    }

    /// ADR-217：`f15`（图鉴 conf）**不是锚**——缺失照常产出（`conf_id = None`），
    /// 消费端退回 `form_conf` 种子 / 帧内名字；存在则原值透传。
    #[test]
    fn conf_id_is_optional_and_verbatim() {
        let mut member = Vec::new();
        push_varint_field(&mut member, CREATURE_FIELD_ENTITY, 723);
        push_varint_field(&mut member, CREATURE_FIELD_FORM_CONF, 410_286);
        push_bytes_field(&mut member, CREATURE_FIELD_NAME, "卡瓦重".as_bytes());
        let no_conf = parse_creature(&member).expect("三锚齐全即产出");
        assert_eq!(no_conf.conf_id, None, "缺 f15 ⇒ None（不猜）");

        push_varint_field(&mut member, CREATURE_FIELD_CONF, 3296);
        let with_conf = parse_creature(&member).expect("三锚齐全即产出");
        assert_eq!(with_conf.conf_id, Some(3296), "f15 原值透传");
        assert_eq!(with_conf.form_conf, 410_286, "form_conf 语义不变");
    }

    /// 性格修改道具覆盖（`PetData.f56/f57` = changed_nature_pos / neg_attr_type，2026-12-14）：
    /// 原值透传，缺字段 = `None`（不猜 0）；有效性格组合走 lineup-code 单一表。
    #[test]
    fn nature_pos_neg_attr_parsed_verbatim() {
        let mut member = Vec::new();
        push_varint_field(&mut member, CREATURE_FIELD_ENTITY, 1001);
        push_varint_field(&mut member, CREATURE_FIELD_FORM_CONF, 410_286);
        push_bytes_field(&mut member, CREATURE_FIELD_NAME, "音速犬".as_bytes());
        push_varint_field(&mut member, CREATURE_FIELD_NATURE, 25);
        let bare = parse_creature(&member).expect("三锚齐全即产出");
        assert_eq!(bare.nature, Some(25));
        assert_eq!(bare.nature_pos_attr, None, "无 f56 ⇒ None（不猜 0）");
        assert_eq!(bare.nature_neg_attr, None, "无 f57 ⇒ None（不猜 0）");
        assert_eq!(bare.effective_nature_id(), None, "缺覆盖字段 ⇒ 有效性格未知（不拿原始 nature 冒充）");

        push_varint_field(&mut member, CREATURE_FIELD_NATURE_POS, 0);
        push_varint_field(&mut member, CREATURE_FIELD_NATURE_NEG, 2);
        let with_attr = parse_creature(&member).expect("三锚齐全即产出");
        assert_eq!(with_attr.nature_pos_attr, Some(0), "f56 原值透传");
        assert_eq!(with_attr.nature_neg_attr, Some(2), "f57 原值透传");
        // 与 lineup-code 同口径：热情 25（speed+ / hp−）+ neg=2（attack）→ 胆小 21。
        assert_eq!(
            loy_showdown_lineup_code::tables::resolve_effective_nature_id(25, 0, 2),
            Some(21)
        );
        assert_eq!(with_attr.effective_nature_id(), Some(21), "有效性格走单一表");
    }

    /// ADR-258（2026-11-02 实机）：`pos==1` 是首发位，不是在场位；f70 存在时只认 f70。
    #[test]
    fn on_field_requires_is_entered_when_f70_present() {
        let mut creature = Vec::new();
        push_varint_field(&mut creature, CREATURE_FIELD_ENTITY, 7);
        push_varint_field(&mut creature, CREATURE_FIELD_FORM_CONF, 410_286);
        push_bytes_field(&mut creature, CREATURE_FIELD_NAME, "迪莫".as_bytes());
        // f2=pos=1（队伍首发位），f70=0（明确不在场）
        let mut state = Vec::new();
        push_varint_field(&mut state, STATE_FIELD_POS, 1);
        push_varint_field(&mut state, STATE_FIELD_IS_ENTERED, 0);
        let mut wrapper = Vec::new();
        push_bytes_field(&mut wrapper, WRAPPER_FIELD_STATE, &state);
        push_bytes_field(&mut wrapper, WRAPPER_FIELD_CREATURE, &creature);
        let mut dropped = 0;
        let out = wrapper_creatures(&wrapper, &mut dropped, true);
        assert_eq!(out.len(), 1);
        assert!(out[0].is_entered_known, "f70 存在 ⇒ known");
        assert!(!out[0].is_entered);
        assert!(!out[0].on_field, "f70=0 + pos=1 ⇒ 不在场（不得用首发位兜底）");
        // 旧帧：无 f70 ⇒ 允许 pos==1 兜底
        let mut legacy_state = Vec::new();
        push_varint_field(&mut legacy_state, STATE_FIELD_POS, 1);
        let mut legacy_wrapper = Vec::new();
        push_bytes_field(&mut legacy_wrapper, WRAPPER_FIELD_STATE, &legacy_state);
        push_bytes_field(&mut legacy_wrapper, WRAPPER_FIELD_CREATURE, &creature);
        let mut dropped2 = 0;
        let legacy = wrapper_creatures(&legacy_wrapper, &mut dropped2, true);
        assert!(!legacy[0].is_entered_known);
        assert!(legacy[0].on_field, "旧帧无 f70 ⇒ pos=1 兜底");
    }

    /// ADR-338：state.f91 = 当前有效等级（f10 是基础等级，两者并存互不覆盖）。
    #[test]
    fn live_level_parsed_from_state_f91() {
        let mut creature = Vec::new();
        push_varint_field(&mut creature, CREATURE_FIELD_ENTITY, 605);
        push_varint_field(&mut creature, CREATURE_FIELD_FORM_CONF, 3_797_002);
        push_bytes_field(&mut creature, CREATURE_FIELD_NAME, "冥古龙".as_bytes());
        push_varint_field(&mut creature, CREATURE_FIELD_LEVEL, 60); // f10 基础等级
        let mut state = Vec::new();
        push_varint_field(&mut state, STATE_FIELD_CLUSTER, 406); // f1 簇号（buff 账本键）
        push_varint_field(&mut state, STATE_FIELD_POS, 1);
        push_varint_field(&mut state, STATE_FIELD_LEVEL, 59); // f91 当前有效（层 4）
        let mut wrapper = Vec::new();
        push_bytes_field(&mut wrapper, WRAPPER_FIELD_STATE, &state);
        push_bytes_field(&mut wrapper, WRAPPER_FIELD_CREATURE, &creature);
        let mut dropped = 0;
        let out = wrapper_creatures(&wrapper, &mut dropped, true);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].level, Some(60), "f10 = 基础等级（恒定）");
        assert_eq!(out[0].live_level, Some(59), "f91 = 当前有效等级");
        assert_eq!(out[0].cluster_id, Some(406), "state.f1 = 簇号（buff 账本连接键）");
        // 无 f91 的帧：None，不猜（不回落 f10——两者语义不同）。
        let mut bare_state = Vec::new();
        push_varint_field(&mut bare_state, STATE_FIELD_POS, 1);
        let mut bare_wrapper = Vec::new();
        push_bytes_field(&mut bare_wrapper, WRAPPER_FIELD_STATE, &bare_state);
        push_bytes_field(&mut bare_wrapper, WRAPPER_FIELD_CREATURE, &creature);
        let mut dropped2 = 0;
        let bare = wrapper_creatures(&bare_wrapper, &mut dropped2, true);
        assert_eq!(bare[0].live_level, None);
    }

    /// state.f35 `charging_skill_id`：有 state 块时缺省记 Some(0)（明确未蓄力）；
    /// 无 state 块记 None（未观测，不混为一谈）。
    #[test]
    fn charging_skill_id_parsed_from_state() {
        let mut creature = Vec::new();
        push_varint_field(&mut creature, CREATURE_FIELD_ENTITY, 605);
        push_varint_field(&mut creature, CREATURE_FIELD_FORM_CONF, 3_797_002);
        push_bytes_field(&mut creature, CREATURE_FIELD_NAME, "迪莫".as_bytes());
        let mut state = Vec::new();
        push_varint_field(&mut state, STATE_FIELD_POS, 1);
        push_varint_field(&mut state, STATE_FIELD_CHARGING_SKILL_ID, 7_700_008);
        let mut wrapper = Vec::new();
        push_bytes_field(&mut wrapper, WRAPPER_FIELD_STATE, &state);
        push_bytes_field(&mut wrapper, WRAPPER_FIELD_CREATURE, &creature);
        let mut dropped = 0;
        let out = wrapper_creatures(&wrapper, &mut dropped, true);
        assert_eq!(out[0].charging_skill_id, Some(7_700_008));

        let mut zero_state = Vec::new();
        push_varint_field(&mut zero_state, STATE_FIELD_POS, 1);
        let mut zero_wrapper = Vec::new();
        push_bytes_field(&mut zero_wrapper, WRAPPER_FIELD_STATE, &zero_state);
        push_bytes_field(&mut zero_wrapper, WRAPPER_FIELD_CREATURE, &creature);
        let mut dropped2 = 0;
        let zero = wrapper_creatures(&zero_wrapper, &mut dropped2, true);
        assert_eq!(zero[0].charging_skill_id, Some(0), "state 块在而 f35 缺省 = proto3 0");

        let mut no_state = Vec::new();
        push_bytes_field(&mut no_state, WRAPPER_FIELD_CREATURE, &creature);
        let mut dropped3 = 0;
        let bare = wrapper_creatures(&no_state, &mut dropped3, true);
        assert_eq!(bare[0].charging_skill_id, None, "无 state 块 ⇒ 未观测");
    }

    #[test]
    fn dynamic_skills_parse_from_state() {
        // state 块：f73 子块内 f39=7700008、f25=1。
        let mut state = Vec::new();
        let mut entry = Vec::new();
        push_varint_field(&mut entry, DYNAMIC_FIELD_SKILL_ID, 7_700_008);
        push_varint_field(&mut entry, DYNAMIC_FIELD_SLOT, 1);
        push_bytes_field(&mut state, 73, &entry);
        let dyns = parse_dynamic_skills(&state);
        assert_eq!(
            dyns,
            vec![DynamicSkillEntry {
                skill_id: 7_700_008,
                slot: Some(1),
                state: None,
                cast_cnt: None,
                cost_energy: None,
                cd_round: None,
                disable_conf_dam_type: None,
                damage_params: Vec::new(),
                restraint_types: Vec::new(),
            }]
        );
    }

    /// ADR-338 / RM-ARCH-007：**敌方未揭示（名字为空）的块**——严格口径丢弃、
    /// `including_unnamed` 保留（探针/统计要样本；呈现侧继续不认无名块）。
    #[test]
    fn including_unnamed_keeps_nameless_blocks_strict_drops_them() {
        // creature：有 entity/form_conf/f91，但**没有 f3 名字**（敌方未揭示实测形态）。
        let mut creature = Vec::new();
        push_varint_field(&mut creature, CREATURE_FIELD_ENTITY, 605);
        push_varint_field(&mut creature, CREATURE_FIELD_FORM_CONF, 3_797_002);
        push_varint_field(&mut creature, CREATURE_FIELD_CONF, 3798);
        push_varint_field(&mut creature, CREATURE_FIELD_LEVEL, 60);
        let mut state = Vec::new();
        push_varint_field(&mut state, STATE_FIELD_POS, 1);
        push_varint_field(&mut state, STATE_FIELD_IS_ENTERED, 1);
        push_varint_field(&mut state, STATE_FIELD_LEVEL, 59);
        let mut wrapper = Vec::new();
        push_bytes_field(&mut wrapper, WRAPPER_FIELD_STATE, &state);
        push_bytes_field(&mut wrapper, WRAPPER_FIELD_CREATURE, &creature);
        // 0x131a：f3 → f2(项) → f44(pool) → f8(敌容器) → f3(wrapper)
        let mut container = Vec::new();
        push_bytes_field(&mut container, ROUND_FIELD_MY_CONTAINER, &wrapper);
        let mut pool = Vec::new();
        push_bytes_field(&mut pool, ROUND_FIELD_ENEMY_CONTAINER, &container);
        let mut item = Vec::new();
        push_bytes_field(&mut item, ROUND_FIELD_POOL, &pool);
        let mut root = Vec::new();
        push_bytes_field(&mut root, ROUND_FIELD_ITEM, &item);
        let mut payload = Vec::new();
        push_bytes_field(&mut payload, ROUND_FIELD_ROOT, &root);

        let strict = extract_round_creatures(&payload, Some(TURN_MSG_TYPE));
        assert!(strict.enemy.is_empty(), "严格口径：无名块整只丢弃");
        assert_eq!(strict.dropped, 1);

        let loose = extract_round_creatures_including_unnamed(&payload, Some(TURN_MSG_TYPE));
        assert_eq!(loose.enemy.len(), 1, "探针口径：无名块保留");
        assert_eq!(loose.enemy[0].entity_id, 605);
        assert_eq!(loose.enemy[0].conf_id, Some(3798));
        assert_eq!(loose.enemy[0].live_level, Some(59), "等级 f91 仍在下发");
        assert!(loose.enemy[0].name.is_empty(), "名字为空如实保留（不猜）");
        assert!(loose.enemy[0].on_field);
    }

    #[test]
    fn form_conf_seed_lookup_and_ambiguous_excluded() {
        // 种子装载：≥ 32 条（4 局实机采收；随协议采集重跑增长——下限防种子文件意外清空）。
        assert!(form_conf_seed_len() >= 32, "种子条数 {}", form_conf_seed_len());
        // 定表命中（1400 局实测值）：卡瓦重 410286 → conf 3296。
        let meta = form_conf_meta(410_286).expect("410286 在种子内");
        assert_eq!((meta.form_conf, meta.conf), (410_286, 3296));
        assert_eq!(meta.pet_name.as_deref(), Some("卡瓦重"));
        // 共享占位值（多只不同种族共用同一 f11）不入表 ⇒ None ⇒ 消费端名字回落。
        assert!(form_conf_meta(1007).is_none(), "1007 多义占位须被排除");
        assert!(form_conf_meta(20_000_000).is_none(), "20000000 多义占位须被排除");
        // ambiguous 段随全量 JSON 透传（消费端可见事实）。
        let raw = form_conf_seed_json();
        assert!(raw.contains("\"ambiguous\""));
    }

    #[test]
    fn wish_variant_facts() {
        // 核心变体 7700001..19 ↔ dam_type 2..20 严格顺排；界外 None。
        assert_eq!(wish_strike_dam_type(7_700_001), Some(2));
        assert_eq!(wish_strike_dam_type(7_700_014), Some(15));
        assert_eq!(wish_strike_dam_type(7_700_019), Some(20));
        assert_eq!(wish_strike_dam_type(7_700_020), None);
        assert_eq!(wish_strike_dam_type(7_010_020), None); // 愿力强化（非冲击变体）
        // 应对版 7700101..19 同构。
        assert_eq!(wish_strike_counter_dam_type(7_700_101), Some(2));
        assert_eq!(wish_strike_counter_dam_type(7_700_119), Some(20));
        assert_eq!(wish_strike_counter_dam_type(7_700_120), None);
    }

    fn push_varint(out: &mut Vec<u8>, mut v: u64) {
        loop {
            let b = (v & 0x7F) as u8;
            v >>= 7;
            if v == 0 {
                out.push(b);
                break;
            }
            out.push(b | 0x80);
        }
    }

    fn push_varint_field(out: &mut Vec<u8>, field_no: u32, value: u64) {
        push_varint(out, ((field_no << 3) | 0) as u64);
        push_varint(out, value);
    }

    fn push_bytes_field(out: &mut Vec<u8>, field_no: u32, body: &[u8]) {
        push_varint(out, ((field_no << 3) | 2) as u64);
        push_varint(out, body.len() as u64);
        out.extend_from_slice(body);
    }
}
