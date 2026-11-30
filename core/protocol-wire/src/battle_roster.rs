//! `0x132c`（对局开局全量快照）→ 双方 12 只名单 + HP + 簇 id 抽取
//! （V19 决定性修复 · 2026-09-23 真实帧走查定案）。
//!
//! ---------------------------------------------------------------------------
//! 字段路径（`%TEMP%/loy_132c_frame.bin` 真实帧 2224B 走查；12 条 f8 全部 exact）
//! ---------------------------------------------------------------------------
//!
//! ```text
//! 帧体
//! └ f1 (bytes)                     主容器
//!   └ f1.8 (bytes, **重复**；PVP 终局实测 15 = 12 战斗位 + 3 展示位)   精灵条目
//!     ├ .2  (varint)               ★存活态（BATTLE_MONSTER_RESULT_TYPE：0=阵亡 1=被捕捉 2=逃跑 3=存活）
//!     ├ .3  (varint)               ★等级
//!     ├ .4  (varint)               ★实体 id（如 2181046770）
//!     ├ .10 (varint)               ★实际出场（battled；0=注册未出战，如整局坐板凳的替补）
//!     ├ .11 (varint)               ★formConfId（schema 名 conf_id；原始透传，语义待定案〔ADR-091 债1〕）
//!     ├ .12 (varint)               ★配置 id（game_base_conf_id → 图鉴映射名字！形态级，既有定案）
//!     ├ .13 (varint)               ★玩家/队伍 id（敌 839617315 / 我 604988215——判我方组）
//!     ├ .19 (varint)               ★当前 HP
//!     ├ .20 (varint)               ★最大 HP
//!     └ .39 (varint)               ★簇 id（低簇 1..6 = 先手方 / 高簇 401..406 = 后手方；展示位 407..）
//!   └ f1.5 (bytes)                 PvpModeCtl → .5 MatchSuccInfo[]（.1=uin .5=段位星）
//!   └ f1.35 (bytes)                共鸣魔法使用块（MagicUsedInfo）
//! ```
//!
//! **展示位合成实体**（2026-10-07 实机：机幕方舟局内随机形态候选 3 只）：`f4 == f11` 且
//! `battled=0`、簇 id 407..409——`is_display_only()` 一行判别，统计消费端一律排除（ADR-091 §1.2）。
//!
//! **名字经 `f12(confId)` 映射图鉴 `game_base_conf_id → petName（formName）`**：实测
//! 3259=冰钻布鲁斯、3005=水灵、3117=彩蝶鲨、3612=古卷执政官、3557=棋绮后（黑子）、
//! 3507=鳗尾兽，与游戏画面逐只一致（该帧**不含名字**——f26/f27 在早期语料有、当前为空）。
//!
//! **0x1324 dead_info 的簇 id 即 f8.f39 同体系** ⇒ 死讯 `deadId` 经 `pet_of_cluster`
//! 查 `confId` 即得精灵名与槽位（侧别由 f13 玩家 id 分组判定）——DBT-PROTO-011 终极收敛。
//!
//! 纪律（同 faint/lineup）：只认实测锚点；非 varint / 缺簇 id / 缺配置 id 一律丢弃计数；
//! 复用 `wire_walk::walk_proto` 唯一走查实现（L2-011）；生产路径零 `unwrap`（L2-015）。
//!
//! 合规：✅ 符合 L1-001（纯逻辑层零平台依赖）、L1-016/L2-011（唯一走查实现复用）、
//! L1-019（不猜 / 不静默）、L2-008（单组件专注）、L2-015（零 panic）。

use crate::lineup::children;
use crate::wire_walk::{walk_proto, WireValue, WIRE_LENGTH_DELIMITED, WIRE_VARINT};

/// `0x132c`（十进制 4908，s2c）——对局开局全量快照帧。
pub const ROSTER_MSG_TYPE: u16 = 0x132c;

const ROSTER_FIELD_CMD: u32 = 1;
const ROSTER_FIELD_PET: u32 = 8;
/// 存活态（BATTLE_MONSTER_RESULT_TYPE：0=阵亡 1=被捕捉 2=逃跑 3=存活）。
const PET_FIELD_STATE: u32 = 2;
/// 等级。
const PET_FIELD_LEVEL: u32 = 3;
/// 实体 id。
const PET_FIELD_ENTITY: u32 = 4;
/// 实际出场（battled ≠ 0）。
const PET_FIELD_BATTLED: u32 = 10;
/// formConfId（schema 名 conf_id；语义待定案——ADR-091 §3 债1，原值透传）。
const PET_FIELD_FORM: u32 = 11;
/// 配置 id（game_base_conf_id；图鉴映射名字的唯一键，形态级既有定案）。
const PET_FIELD_CONF: u32 = 12;
/// 玩家/队伍 id（同组同值；判我方组用）。
const PET_FIELD_PLAYER: u32 = 13;
/// 当前 HP。
const PET_FIELD_HP: u32 = 19;
/// 最大 HP。
const PET_FIELD_HP_MAX: u32 = 20;
/// 簇 id（与 0x1324 dead_info 同体系：低簇 1..6 / 高簇 401..406；展示位 407..）。
const PET_FIELD_CLUSTER: u32 = 39;
/// 每只精灵的**使用汇总**（`f8[].f30[]`，repeated `{id,count}`；ADR-405 D1）。
///
/// 2026-11-24 真实帧实测（`132c_pvp_settle_20261007_0227.bin` + 本机十余局账本）：
/// 条目 = 子消息 `f1=id`(varint) + `f2=count`(varint)；id 空间**混合**（7xxxxxx 技能 /
/// 20xxxx 特性效果 / 77xxxxx 愿力变体），**不做 ×100 归一**（值已是归一后形态）。
/// 展示位合成实体（簇 407..409）恒无本字段。ADR-313 口径 = 「本场使用过的技能/效果」。
const PET_FIELD_USED_SKILLS: u32 = 30;
/// 使用汇总条目内：id。
const USED_FIELD_ID: u32 = 1;
/// 使用汇总条目内：次数。
const USED_FIELD_COUNT: u32 = 2;
/// 单只使用汇总条目上限（防御性；实测单只 ≤ 8 条，超出裁剪）。
const MAX_USED_SKILLS_PER_PET: usize = 32;
/// 共鸣魔法块字段号（`f1.f35`）。
const ROSTER_FIELD_MAGIC: u32 = 35;
/// 对局玩家块（`f1.f30`：实测 `f7` = 客户端玩家 uin、`f8` = 对手 uin）。
///
/// 锚定证据（2026-11-30，107 局语料 106/106，1 局缺 0x1316）：`f30.f7` 与 `0x1316`
/// 我方 team 的 `pet.player_id` 完全一致 ⇒ 用它把 `f35` 共鸣携带归到正确一侧。
const ROSTER_FIELD_PLAYERS: u32 = 30;
/// `f30.f7` = 客户端玩家 uin。
const PLAYERS_FIELD_CLIENT_UIN: u32 = 7;
/// PvpModeCtl（`f1.f5`；match_infos 在其 .5）。
const ROSTER_FIELD_PVP_MODE: u32 = 5;
/// MatchSuccInfo（`f1.f5.f5[]`）。
const PVP_FIELD_MATCH_INFOS: u32 = 5;
/// MatchSuccInfo.f1 = uin。
const MATCH_FIELD_UIN: u32 = 1;
/// MatchSuccInfo.f5 = 段位星（2026-10-07 实证 118/118；2026-11-10 alt 12→14→15→16→18→19 链验证）。
const MATCH_FIELD_STAR: u32 = 5;
/// 顶层 f22 = PvpRankSettleInfo（我方赛前/赛后 星/名次/胜点；同行 schema 定名）。
const ROSTER_FIELD_RANK_SETTLE: u32 = 22;
/// PvpModeCtl.f3 = matched（2026-11-10 实测：真人排位 >0；好友/PVE/AI = 0）。
const PVP_FIELD_MATCHED: u32 = 3;
/// BattleSettleInfo.f3 = real_pve（1 = 对手是 AI / PVE；**不等于**模式是 PVE 剧情）。
const SETTLE_FIELD_REAL_PVE: u32 = 3;
/// BattleSettleInfo.f7 = battle_conf_id（340005 排位 / 307001 非排位 PVP / 其他 PVE 等）。
const SETTLE_FIELD_CONF_ID: u32 = 7;
/// 顶层 f25 = last_pvp_battle_type（3 = AI 对手；2026-11-10 实测）。
const TOP_FIELD_LAST_PVP_BATTLE_TYPE: u32 = 25;
/// 顶层 f26 = last_pvp_battle_ai_desc（`1|pvp_main_agent.tflite` = AI 对手）。
const TOP_FIELD_LAST_PVP_BATTLE_AI_DESC: u32 = 26;
/// PvpRankSettleInfo 字段号（1/2 star、3/4 order、5/6 master_score、7/8 加成星）。
const RANK_SETTLE_OLD_STAR: u32 = 1;
const RANK_SETTLE_NEW_STAR: u32 = 2;
const RANK_SETTLE_OLD_ORDER: u32 = 3;
const RANK_SETTLE_NEW_ORDER: u32 = 4;
const RANK_SETTLE_OLD_SCORE: u32 = 5;
const RANK_SETTLE_NEW_SCORE: u32 = 6;
const RANK_SETTLE_WIN_STREAK_ADD: u32 = 7;
const RANK_SETTLE_RANDOM_PET_ADD: u32 = 8;
/// 技能使用汇总块（`f1.f11[]`，SkillRecord，按 uin 聚合；ADR-091 §1.3 字段清单）。
const ROSTER_FIELD_SKILL_USAGE: u32 = 11;
/// 效果使用汇总块（`f1.f12[]`，EffectRecord，按 uin 聚合）。
const ROSTER_FIELD_EFFECT_USAGE: u32 = 12;
/// 使用汇总条目内 uin 字段号（`f1`；其余 varint = 计数器原值）。
const USAGE_FIELD_UIN: u32 = 1;
/// 单块条目上限（防御性：实机 16 回合局 = 37/24 条；超出裁剪并留痕）。
const MAX_USAGE_ENTRIES: usize = 256;

/// 单只精灵的**使用汇总**条目（`0x132c f8[].f30[]`；ADR-405 D1）。
///
/// `id` 空间混合（技能 7xxxxxx / 特性效果 20xxxx / 愿力变体 77xxxxx），**原值透传**，
/// 消费端按各自表解析；未知 id 不得丢弃（未知也是事实）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct UsedSkill {
    /// 使用对象 id（原值，未归一）。
    pub id: u64,
    /// 本场次数（协议原值；0 = 帧内无该字段）。
    pub count: u64,
}

/// 单只精灵全名单条目（2026-09-23 真实帧字段；2026-10-07 ADR-091 扩展）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RosterPet {
    /// 簇 id（0x1324 dead_info 的 deadId/killerId 同体系）。
    pub cluster_id: u64,
    /// 实体 id。
    pub entity_id: u64,
    /// 配置 id（→ 图鉴 game_base_conf_id 映射名字；消费端映射；**统计身份键**）。
    pub conf_id: u64,
    /// formConfId（f11 原始透传；语义待定案，统计禁用作身份键——ADR-091 §3 债1）。
    pub form_conf_id: u64,
    /// 玩家/队伍 id（同组同值）。
    pub player_id: u64,
    /// 等级。
    pub level: u64,
    /// 存活态（0=阵亡 1=被捕捉 2=逃跑 3=存活）。
    pub state: u64,
    /// 实际出场（出场率分子口径——注册未出战 = false）。
    pub battled: bool,
    /// 当前 HP。
    pub hp: u64,
    /// 最大 HP。
    pub hp_max: u64,
    /// 本场使用汇总（`f30[]`，含技能/特性效果/愿力变体；ADR-405 D1）。
    ///
    /// 空 = 帧内无该字段（未使用任何东西 / 展示位合成实体），不猜。
    pub used_skills: Vec<UsedSkill>,
}

impl RosterPet {
    /// 展示位合成实体（机幕方舟类变身候选；2026-10-07 实证 `f4 == f11` 且 `battled=0`）。
    /// 统计消费端对 `true` 一律排除（ADR-091 §1.2）。
    pub fn is_display_only(&self) -> bool {
        self.form_conf_id != 0 && self.entity_id == self.form_conf_id
    }

    /// 结算存活（state=3）。
    pub fn is_alive(&self) -> bool {
        self.state == 3
    }
}

/// 单条 `f30` 使用汇总子消息 → [`UsedSkill`]（`f1=id` / `f2=count`）。
///
/// 无 `f1` ⇒ 不产出（id 是唯一必要锚，缺了就是空条目，L1-019 不猜）。
fn parse_used_skill(raw: &[u8]) -> Option<UsedSkill> {
    let walk = walk_proto(raw, 0, raw.len()).ok()?;
    let mut id: Option<u64> = None;
    let mut count = 0u64;
    for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
        if field.1 != WIRE_VARINT {
            continue;
        }
        let WireValue::Varint(n) = value else {
            continue;
        };
        let n = u64::try_from(*n).unwrap_or(0);
        match field.0 {
            USED_FIELD_ID => id = Some(n),
            USED_FIELD_COUNT => count = n,
            _ => {}
        }
    }
    id.map(|id| UsedSkill { id, count })
}

/// 一帧 `0x132c` 的抽取结果。
/// MatchSuccInfo 原值条目（ADR-119 §2.1：每玩家一条；两局实证 13 字段清单见 ADR-119）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PvpMatchSuccRaw {
    /// `f1` = 玩家 uin（已定案）。
    pub uin: u64,
    /// 其余 varint 字段原值（字段号升序；**仅帧内实际出现的字段**——缺席 ≠ 0，不补零）。
    /// 语义（2026-11-10 同行 schema + 实帧确认）：f5 = pvp_rank_star、
    /// f9 = pvp_rank_order、f11 = pvp_rank_master_score、f12 = pvp_rank_season_max_star、
    /// f7 = pve_battle_conf_id、f8 = win_streak、f10 = lose_streak。
    /// **低段 f9/f11 恒 0；大师段 f9/f11 非零语义仍待 Phase 0b 实账号对照**。
    pub raw: Vec<(u32, u64)>,
}

impl PvpMatchSuccRaw {
    /// 按字段号取原值（缺席 ⇒ `None`，不补零）。
    pub fn field(&self, no: u32) -> Option<u64> {
        self.raw.iter().find(|(n, _)| *n == no).map(|(_, v)| *v)
    }
    /// f5 = 当前段位星（赛前值；alt 链 12→14→15→16→18→19 验证）。
    pub fn star(&self) -> Option<u64> {
        self.field(MATCH_FIELD_STAR)
    }
    /// f9 = 全服名次（低段 0；大师段非零，Phase 0b 待验）。
    pub fn rank_order(&self) -> Option<u64> {
        self.field(9)
    }
    /// f11 = 大师胜点（低段 0；Phase 0b 待验）。
    pub fn master_score(&self) -> Option<u64> {
        self.field(11)
    }
    /// f12 = 赛季最高星（**赛前值**；当前赛季最高取 `max(f12, f22.new_star)`）。
    pub fn season_max_star(&self) -> Option<u64> {
        self.field(12)
    }
    /// f7 = PVE 关卡配置 id（>0 ⇒ PVE 剧情；0 ⇒ 非 PVE 关卡）。
    pub fn pve_battle_conf_id(&self) -> Option<u64> {
        self.field(7)
    }
}

/// `0x132c` 顶层 f22 = PvpRankSettleInfo（我方赛前/赛后 星/名次/胜点）。
///
/// 2026-11-10 实帧：alt 12→14→15→16→18→19，old/new 精确对齐；同行 schema 同名字段。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PvpRankSettle {
    pub old_star: Option<u64>,
    pub new_star: Option<u64>,
    pub old_order: Option<u64>,
    pub new_order: Option<u64>,
    pub old_master_score: Option<u64>,
    pub new_master_score: Option<u64>,
    pub win_streak_additional_star: Option<u64>,
    pub random_pet_additional_star: Option<u64>,
}

/// `f1.11` / `f1.12` 使用汇总原值条目（ADR-135 P1：技能 / 效果整局使用，**按 uin 聚合**）。
/// 字段路径知识 = ADR-091 §1.3；**计数器语义未定案 ⇒ 原值透传不命名不猜**（ADR-119 先例）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PvpUsageRaw {
    /// `f1` = 玩家 uin（与 MatchSuccInfo / 名单帧 `f13` 同空间）。
    pub uin: u64,
    /// 其余 varint 字段原值（字段号升序；仅帧内实际出现的字段——缺席 ≠ 0，不补零）。
    /// `f2` = 技能 id（f11）/ 效果 id（f12）候选（id 空间混 6/7 位与 1xxxxxx，待对表命名）。
    pub raw: Vec<(u32, u64)>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct BattleRoster {
    /// 载荷是否为 `0x132c`。
    pub applicable: bool,
    /// 双方精灵条目（帧内顺序；实测恰 12——敌 6 + 我 6，顺序 = 槽位顺序）。
    pub pets: Vec<RosterPet>,
    /// 共鸣魔法 skill_id（`f1.f35.f1`；实测 7010070 = 进化之力，2026-09-23 用户实带验证）。
    pub resonance_magic_skill_id: Option<u64>,
    /// 共鸣魔法 magic_id（`f1.f35.f2`，语义待定）。
    pub resonance_magic_id: Option<u64>,
    /// 客户端玩家 uin（`f1.f30.f7`；`0x1316` 我方 team `pet.player_id` 全量一致 106/106）。
    ///
    /// 用途：`f35` 共鸣携带**只下发客户端己方**，需要本字段才能把携带归到正确一侧（L1-019：
    /// 对手侧协议未给 ⇒ 消费端必须显式留空，不得当成「未携带」）。
    pub client_uin: Option<u64>,
    /// 结算字段（ADR-081：`f1.f6` 命中才置 Some——0x132c = ZoneBattleFinishNotify 结算帧，
    /// 2026-10-03 实机验证 result=68/LOSE_HP、rounds、seconds 与终态名单同帧）。
    pub settle: Option<BattleSettle>,
    /// 双方段位星（`f1.f5.f5[]` MatchSuccInfo：.1=uin .5=star；2026-10-07 实证 118/118。
    /// ADR-091：段位分桶口径数据源；世界局无此块为空）。
    pub pvp_rank_stars: Vec<(u64, u64)>,
    /// MatchSuccInfo 全字段原值（ADR-119：语义未定案字段**原值透传不命名不猜**，
    /// 供「视觉分数 × 协议字段」对表与跨局统计原料；世界局无此块为空）。
    pub pvp_match_roster: Vec<PvpMatchSuccRaw>,
    /// 技能使用汇总（`f1.f11[]`；ADR-135 P1 画像库原料——按 uin 聚合，原值透传）。
    pub pvp_skill_usage: Vec<PvpUsageRaw>,
    /// 效果使用汇总（`f1.f12[]`；同上）。
    pub pvp_effect_usage: Vec<PvpUsageRaw>,
    /// 顶层 f22 = PvpRankSettleInfo（我方赛前/赛后；缺席 = None）。
    pub pvp_rank_settle: Option<PvpRankSettle>,
    /// 顶层 f25 = last_pvp_battle_type（3 = AI）。
    pub last_pvp_battle_type: Option<u64>,
    /// 顶层 f26 = last_pvp_battle_ai_desc（`1|...` = AI 对手）。
    pub last_pvp_battle_ai_desc: Option<String>,
    pub note: String,
}

/// 0x132c 结算字段（字段路径 = `docs/协议对表_参考口径_20261003.md` 实机验证的客观事实；
/// 认知来源 参考口径 `extract_132c_finish`，R-3：仅字段路径知识，实现独立）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct BattleSettle {
    /// 结算码（`f1.f6`；语义见 [`battle_result_name`]）——结算块的存在性判据。
    pub result_code: u64,
    /// 对局总回合数（`f1.f37`；实测与 0x131a 回合观测同值互证）。
    pub rounds: Option<u64>,
    /// 对局时长秒（`f1.f38`）。
    pub seconds: Option<u64>,
    /// 是否投降（`f1.f14` ≠ 0）。
    pub is_surrender: bool,
    /// 逃跑样式（`f1.f10`；语义未定不解释，原值透传）。
    pub escape_style: Option<u64>,
    /// 对局 id（`f1.f19`；实测与 0x131a `f2.f1` 同值——跨帧互证锚点）。
    pub battle_id: Option<u64>,
    /// PVP 闸（`f1.f4 ≠ 0`；2026-10-07 实证 PVP 局 = 1。ADR-091：世界/PVE 局统计排除——
    /// 该位世界局的值待世界局顺手实证，当前只按非零即 PVP 消费）。
    pub real_pvp: bool,
    /// `f1.f3` = real_pve（1 = 对手是 AI / PVE；**不等于**模式是 PVE 剧情——
    /// 低段排位 AI 填充时 `real_pve=1`，星星仍是排位星；2026-11-10 alt 实测）。
    pub real_pve: Option<bool>,
    /// `f1.f7` = battle_conf_id（340005 排位 / 307001 非排位 PVP / 其他 PVE 等）。
    pub battle_conf_id: Option<u64>,
    /// `f1.f5.f3` = matched（真人排位 >0；好友/PVE/AI = 0）。
    pub matched: Option<u64>,
}

/// 结算码 → 语义名（参考口径 码表的知识事实，2026-10-03 实机验证 68=LOSE_HP 与用户实际胜负一致）。
///
/// 未知码返回 `None`（L1-019：不猜）。RUNAWAY 家族的「谁逃」语义方向未定——消费端映射胜负时
/// 未知/逃跑族一律不升格为 win/loss。
pub fn battle_result_name(code: u64) -> Option<&'static str> {
    Some(match code {
        0 => "NULL",
        2 => "WIN",
        4 => "LOSE",
        10 => "MONSTER_RUNAWAY",
        12 => "RUNAWAY",
        18 => "WIN_DEFEAT",
        34 => "WIN_CATCH",
        66 => "WIN_HP",
        68 => "LOSE_HP",
        132 => "MONSTER_ESCAPE",
        260 => "RUNAWAY_ROLE_MAGIC",
        516 => "MONSTER_ESCAPE2",
        _ => return None,
    })
}

/// 使用汇总条目 → JSON 数组（`{"uin":..,"f2":..,"f3":..}`；键 = proto 字段号，原值透传）。
fn usage_rows_json(list: &[PvpUsageRaw]) -> Vec<serde_json::Value> {
    list.iter()
        .map(|u| {
            let mut obj = serde_json::Map::new();
            obj.insert("uin".to_string(), serde_json::json!(u.uin));
            for (no, val) in &u.raw {
                obj.insert(format!("f{no}"), serde_json::json!(val));
            }
            serde_json::Value::Object(obj)
        })
        .collect()
}

impl BattleRoster {
    /// 簇 id → 条目（0x1324 死讯查询：deadId/killerId → confId/hp/playerId）。
    pub fn pet_of_cluster(&self, cluster_id: u64) -> Option<&RosterPet> {
        self.pets.iter().find(|p| p.cluster_id == cluster_id)
    }

    /// 消费端 JSON（camelCase；ADR-091 只增不改——既有消费端按需取键）：
    /// `[{"cluster":401,"confId":3259,"formConfId":410342,"playerId":604988215,
    ///    "level":60,"state":3,"battled":true,"displayOnly":false,"hp":294,"hpMax":294}, ...]`
    /// —— 记录窗/镜像侧用 confId 映射图鉴名字（gameBaseConfId）；统计侧消费
    /// battled/displayOnly/state（ADR-091 §1.2 口径）。
    pub fn roster_json(&self) -> String {
        let rows: Vec<serde_json::Value> = self
            .pets
            .iter()
            .map(|p| {
                serde_json::json!({
                    "cluster": p.cluster_id,
                    "entity": p.entity_id,
                    "confId": p.conf_id,
                    "formConfId": p.form_conf_id,
                    "playerId": p.player_id,
                    "level": p.level,
                    "state": p.state,
                    "battled": p.battled,
                    "displayOnly": p.is_display_only(),
                    "hp": p.hp,
                    "hpMax": p.hp_max,
                    // ADR-405 D1：每只使用汇总（id 原值 + 次数；空 = 帧内无）。
                    "usedSkills": p.used_skills.iter().map(|u| serde_json::json!({
                        "id": u.id,
                        "count": u.count,
                    })).collect::<Vec<_>>(),
                })
            })
            .collect();
        serde_json::to_string(&rows).unwrap_or_else(|_| "[]".to_string())
    }

    /// 共鸣魔法 JSON（`{"skillId":7010070,"magicId":..}`；None 时 null）。
    pub fn resonance_magic_json(&self) -> String {
        serde_json::json!({
            "skillId": self.resonance_magic_skill_id,
            "magicId": self.resonance_magic_id,
        })
        .to_string()
    }

    /// 结算 JSON（camelCase；`settle = None` 时 `null`——不可得不发，L1-019）：
    /// `{"resultCode":66,"resultName":"WIN_HP","rounds":16,"seconds":484,
    ///   "isSurrender":false,"escapeStyle":null,"battleId":"18118577236222415",
    ///   "realPvp":true,"rankStars":[{"uin":604988215,"star":118}],
    ///   "matchRoster":[{"uin":604988215,"f5":118,"f12":133,...}],
    ///   "skillUsage":[{"uin":604988215,"f2":7190270,...}],"effectUsage":[...]}`
    /// （ADR-091：realPvp 闸 + rankStars 段位星随结算事件下发；
    ///  ADR-119：matchRoster = MatchSuccInfo 全 varint 原值透传，键 = 字段号 `fN`；
    ///  ADR-135 P1：skillUsage/effectUsage = `f1.f11`/`f1.f12` 使用汇总原值透传。）
    pub fn settle_json(&self) -> String {
        let Some(s) = &self.settle else {
            return "null".to_string();
        };
        let stars: Vec<serde_json::Value> = self
            .pvp_rank_stars
            .iter()
            .map(|(uin, star)| serde_json::json!({ "uin": uin, "star": star }))
            .collect();
        let match_roster: Vec<serde_json::Value> = self
            .pvp_match_roster
            .iter()
            .map(|m| {
                let mut obj = serde_json::Map::new();
                obj.insert("uin".to_string(), serde_json::json!(m.uin));
                for (no, val) in &m.raw {
                    obj.insert(format!("f{no}"), serde_json::json!(val));
                }
                serde_json::Value::Object(obj)
            })
            .collect();
        let rank_settle = match &self.pvp_rank_settle {
            Some(r) => serde_json::json!({
                "oldStar": r.old_star,
                "newStar": r.new_star,
                "oldOrder": r.old_order,
                "newOrder": r.new_order,
                "oldMasterScore": r.old_master_score,
                "newMasterScore": r.new_master_score,
                "winStreakAdditionalStar": r.win_streak_additional_star,
                "randomPetAdditionalStar": r.random_pet_additional_star,
            }),
            None => serde_json::Value::Null,
        };
        serde_json::json!({
            "resultCode": s.result_code,
            "resultName": battle_result_name(s.result_code),
            "rounds": s.rounds,
            "seconds": s.seconds,
            "isSurrender": s.is_surrender,
            "escapeStyle": s.escape_style,
            // F-104（battleId 精度丢失）：u64 经 JS `Number` 必丢精度（19 位 > 2^53，实测
            // 真值 2598404597890420310 被舍入成 2598404597890420000 上报）——契约改为
            // **十进制字符串**（消费端字符串直通、服务端双形态兼容；旧客户端 number 不变）。
            "battleId": s.battle_id.map(|v| v.to_string()),
            "realPvp": s.real_pvp,
            // ADR-320 Phase 0c：对局分类（ranked_human/ranked_ai/custom_pvp/pve_story/unknown）。
            "realPve": s.real_pve,
            "battleConfId": s.battle_conf_id,
            "matched": s.matched,
            "lastPvpBattleType": self.last_pvp_battle_type,
            "lastPvpBattleAiDesc": self.last_pvp_battle_ai_desc,
            "matchKind": match_kind_of(self),
            // ADR-320 Phase 0c：我方赛前/赛后 星/名次/胜点（顶层 f22；缺席 = null）。
            "pvpRankSettle": rank_settle,
            "rankStars": stars,
            "matchRoster": match_roster,
            // ADR-135 P1：技能/效果使用汇总（按 uin 聚合；原值透传，计数器语义未定案不猜）。
            "skillUsage": usage_rows_json(&self.pvp_skill_usage),
            "effectUsage": usage_rows_json(&self.pvp_effect_usage),
        })
        .to_string()
    }
}

/// `0x132c` 对局分类（2026-11-10 alt 实帧）：
/// `ai_desc=1|...` → **排位 vs AI**（低段 AI 填充，星星仍是排位星）；
/// `matched>0` → 真人排位；`real_pve` 且无 AI desc → PVE 剧情；
/// `real_pvp` + `matched=0` → 好友/自建；其余 unknown。
fn match_kind_of(out: &BattleRoster) -> &'static str {
    let ai = out
        .last_pvp_battle_ai_desc
        .as_deref()
        .map(|d| d.starts_with("1|"))
        .unwrap_or(false);
    if ai {
        return "ranked_ai";
    }
    let Some(s) = out.settle.as_ref() else {
        return "unknown";
    };
    if s.matched.unwrap_or(0) > 0 {
        return "ranked_human";
    }
    if s.real_pve == Some(true) {
        return "pve_story";
    }
    if s.real_pvp {
        return "custom_pvp";
    }
    "unknown"
}

/// 从 `0x132c` 帧体（已解密业务载荷的 proto 区）抽取 12 只名单 + HP + 簇 id。
///
/// `msg_type` 非 `0x132c` ⇒ 返回 `applicable = false`（**不报错**：不适用是事实，不是失败）。
pub fn extract_battle_roster(payload: &[u8], msg_type: Option<u16>) -> BattleRoster {
    if msg_type != Some(ROSTER_MSG_TYPE) {
        return BattleRoster::default();
    }
    let mut out = BattleRoster {
        applicable: true,
        ..Default::default()
    };
    let walk = match walk_proto(payload, 0, payload.len()) {
        Ok(w) => w,
        Err(err) => {
            out.note = format!("载荷走查失败: {err}");
            return out;
        }
    };
    // f1 容器（取最后一个，同 starter 口径）。
    let mut cmd: Option<Vec<u8>> = None;
    for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
        if field.0 == ROSTER_FIELD_CMD && field.1 == WIRE_LENGTH_DELIMITED {
            if let WireValue::Bytes(b) = value {
                cmd = Some(b.clone());
            }
        }
    }
    let Some(cmd) = cmd else {
        out.note = "顶层 f1 未命中".to_string();
        return out;
    };

    // ADR-320 Phase 0c（2026-11-10）：顶层 f22 / f25 / f26——天梯解析的前置字段。
    // f22 = 我方赛前/赛后 星/名次/胜点；f25/f26 = 排位 vs AI 的硬标记（`1|...` = AI）。
    for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
        match (field.0, field.1) {
            (ROSTER_FIELD_RANK_SETTLE, WIRE_LENGTH_DELIMITED) => {
                let WireValue::Bytes(raw) = value else { continue };
                let Ok(sw) = walk_proto(raw, 0, raw.len()) else {
                    continue;
                };
                let mut settle = PvpRankSettle::default();
                for (f, v) in sw.fields.iter().zip(sw.values.iter()) {
                    if f.1 != WIRE_VARINT {
                        continue;
                    }
                    let WireValue::Varint(n) = v else { continue };
                    let n = u64::try_from(*n).unwrap_or(0);
                    match f.0 {
                        RANK_SETTLE_OLD_STAR => settle.old_star = Some(n),
                        RANK_SETTLE_NEW_STAR => settle.new_star = Some(n),
                        RANK_SETTLE_OLD_ORDER => settle.old_order = Some(n),
                        RANK_SETTLE_NEW_ORDER => settle.new_order = Some(n),
                        RANK_SETTLE_OLD_SCORE => settle.old_master_score = Some(n),
                        RANK_SETTLE_NEW_SCORE => settle.new_master_score = Some(n),
                        RANK_SETTLE_WIN_STREAK_ADD => settle.win_streak_additional_star = Some(n),
                        RANK_SETTLE_RANDOM_PET_ADD => settle.random_pet_additional_star = Some(n),
                        _ => {}
                    }
                }
                out.pvp_rank_settle = Some(settle);
            }
            (TOP_FIELD_LAST_PVP_BATTLE_TYPE, WIRE_VARINT) => {
                let WireValue::Varint(n) = value else { continue };
                out.last_pvp_battle_type = Some(u64::try_from(*n).unwrap_or(0));
            }
            (TOP_FIELD_LAST_PVP_BATTLE_AI_DESC, WIRE_LENGTH_DELIMITED) => {
                let WireValue::Bytes(raw) = value else { continue };
                if let Ok(text) = std::str::from_utf8(raw) {
                    if !text.is_empty() {
                        out.last_pvp_battle_ai_desc = Some(text.to_string());
                    }
                }
            }
            _ => {}
        }
    }

    let mut dropped = 0usize;
    for pet_raw in children(&cmd, ROSTER_FIELD_PET) {
        let pw = match walk_proto(&pet_raw, 0, pet_raw.len()) {
            Ok(w) => w,
            Err(_) => {
                dropped += 1;
                continue;
            }
        };
        let mut entity_id = 0u64;
        let mut conf_id = 0u64;
        let mut form_conf_id = 0u64;
        let mut player_id = 0u64;
        let mut cluster_id = 0u64;
        let mut level = 0u64;
        let mut state = 0u64;
        let mut battled = 0u64;
        let mut hp = 0u64;
        let mut hp_max = 0u64;
        let mut used_skills: Vec<UsedSkill> = Vec::new();
        for (field, value) in pw.fields.iter().zip(pw.values.iter()) {
            // f30 = repeated 使用汇总子消息（length-delimited；ADR-405 D1）。
            if field.0 == PET_FIELD_USED_SKILLS && field.1 == WIRE_LENGTH_DELIMITED {
                if let WireValue::Bytes(entry) = value {
                    if used_skills.len() < MAX_USED_SKILLS_PER_PET {
                        if let Some(used) = parse_used_skill(entry) {
                            used_skills.push(used);
                        }
                    }
                }
                continue;
            }
            if field.1 != WIRE_VARINT {
                continue;
            }
            let WireValue::Varint(n) = value else {
                continue;
            };
            let n = u64::try_from(*n).unwrap_or(0);
            match field.0 {
                PET_FIELD_ENTITY => entity_id = n,
                PET_FIELD_CONF => conf_id = n,
                PET_FIELD_FORM => form_conf_id = n,
                PET_FIELD_PLAYER => player_id = n,
                PET_FIELD_CLUSTER => cluster_id = n,
                PET_FIELD_LEVEL => level = n,
                PET_FIELD_STATE => state = n,
                PET_FIELD_BATTLED => battled = n,
                PET_FIELD_HP => hp = n,
                PET_FIELD_HP_MAX => hp_max = n,
                _ => {}
            }
        }
        // 有效性：簇 id 与配置 id 必须有（名字映射与死讯查询都依赖）。
        if cluster_id == 0 || conf_id == 0 {
            dropped += 1;
            continue;
        }
        out.pets.push(RosterPet {
            cluster_id,
            entity_id,
            conf_id,
            form_conf_id,
            player_id,
            level,
            state,
            battled: battled != 0,
            hp,
            hp_max,
            used_skills,
        });
    }
    // V28：共鸣魔法（`f1.f35`：f1=skill_id、f2=magic_id）。
    for magic_raw in children(&cmd, ROSTER_FIELD_MAGIC) {
        let Ok(mw) = walk_proto(&magic_raw, 0, magic_raw.len()) else {
            continue;
        };
        for (field, value) in mw.fields.iter().zip(mw.values.iter()) {
            if field.1 != WIRE_VARINT {
                continue;
            }
            let WireValue::Varint(n) = value else {
                continue;
            };
            let n = u64::try_from(*n).unwrap_or(0);
            match field.0 {
                1 => out.resonance_magic_skill_id = Some(n),
                2 => out.resonance_magic_id = Some(n),
                _ => {}
            }
        }
    }
    // f30 = 对局玩家块：`f7` = 客户端玩家 uin（锚定见 `PLAYERS_FIELD_CLIENT_UIN` 注释）——
    // 用于把 f35 共鸣携带归到正确一侧；缺块 = None（不猜侧别）。
    for players_raw in children(&cmd, ROSTER_FIELD_PLAYERS) {
        let Ok(pw) = walk_proto(&players_raw, 0, players_raw.len()) else {
            continue;
        };
        for (field, value) in pw.fields.iter().zip(pw.values.iter()) {
            if field.1 != WIRE_VARINT || field.0 != PLAYERS_FIELD_CLIENT_UIN {
                continue;
            }
            let WireValue::Varint(n) = value else {
                continue;
            };
            out.client_uin = Some(u64::try_from(*n).unwrap_or(0));
        }
    }
    // ADR-081：结算字段（cmd 顶层 varint——f6 字段存在才算结算块；f6=0(NULL) 也是合法码值，
    // 存在性以「字段出现」判，不以值判，L1-019）。
    let mut usage_capped = false;
    if let Ok(cw) = walk_proto(&cmd, 0, cmd.len()) {
        let mut s = BattleSettle::default();
        let mut has_result_field = false;
        for (field, value) in cw.fields.iter().zip(cw.values.iter()) {
            if field.1 != WIRE_VARINT {
                continue;
            }
            let WireValue::Varint(n) = value else {
                continue;
            };
            let n = u64::try_from(*n).unwrap_or(0);
            match field.0 {
                6 => {
                    has_result_field = true;
                    s.result_code = n;
                }
                4 => s.real_pvp = n != 0,
                3 => s.real_pve = Some(n != 0),
                7 => s.battle_conf_id = Some(n),
                10 => s.escape_style = Some(n),
                14 => s.is_surrender = n != 0,
                19 => s.battle_id = Some(n),
                37 => s.rounds = Some(n),
                38 => s.seconds = Some(n),
                _ => {}
            }
        }
        if has_result_field {
            out.settle = Some(s);
        }
        // f6 缺失 ⇒ 不置 settle：该 0x132c 推送不含结算块（非终局形态，不猜）。

        // ADR-091：双方段位星（`f1.f5` PvpModeCtl → .5 MatchSuccInfo[]：.1=uin .5=star）。
        // ADR-119：全 varint 字段原值透传（语义未定案字段不命名不猜，字段号为键）。
        let mut matched: Option<u64> = None;
        for mode_raw in children(&cmd, ROSTER_FIELD_PVP_MODE) {
            if matched.is_none() {
                if let Ok(mw) = walk_proto(&mode_raw, 0, mode_raw.len()) {
                    for (field, value) in mw.fields.iter().zip(mw.values.iter()) {
                        if field.0 == PVP_FIELD_MATCHED && field.1 == WIRE_VARINT {
                            if let WireValue::Varint(n) = value {
                                matched = Some(u64::try_from(*n).unwrap_or(0));
                            }
                        }
                    }
                }
            }
            for mi_raw in children(&mode_raw, PVP_FIELD_MATCH_INFOS) {
                let Ok(mw) = walk_proto(&mi_raw, 0, mi_raw.len()) else {
                    continue;
                };
                let mut uin = 0u64;
                let mut star = 0u64;
                let mut raw: Vec<(u32, u64)> = Vec::new();
                for (field, value) in mw.fields.iter().zip(mw.values.iter()) {
                    if field.1 != WIRE_VARINT {
                        continue;
                    }
                    let WireValue::Varint(n) = value else {
                        continue;
                    };
                    let n = u64::try_from(*n).unwrap_or(0);
                    match field.0 {
                        MATCH_FIELD_UIN => uin = n,
                        MATCH_FIELD_STAR => star = n,
                        _ => {}
                    }
                    // uin（f1）已有具名别名，raw 不重复；其余字段原值全收。
                    if field.0 != MATCH_FIELD_UIN {
                        raw.push((field.0, n));
                    }
                }
                if uin != 0 {
                    raw.sort_by_key(|(no, _)| *no);
                    out.pvp_rank_stars.push((uin, star));
                    out.pvp_match_roster.push(PvpMatchSuccRaw { uin, raw });
                }
            }
        }

        if let Some(s) = out.settle.as_mut() {
            s.matched = matched;
        }

        // ADR-135 P1（2026-10-16 真实帧取证，ADR-091 §1.3 字段清单）：技能 / 效果使用汇总
        // （`f1.f11` / `f1.f12`）——按 uin 聚合的整局使用记录 = 画像库原料；计数器语义未定案
        // ⇒ 原值透传（同 ADR-119 纪律，不命名不猜）。
        for (block_no, target) in [
            (ROSTER_FIELD_SKILL_USAGE, &mut out.pvp_skill_usage),
            (ROSTER_FIELD_EFFECT_USAGE, &mut out.pvp_effect_usage),
        ] {
            for entry_raw in children(&cmd, block_no) {
                if target.len() >= MAX_USAGE_ENTRIES {
                    usage_capped = true;
                    break;
                }
                let Ok(ew) = walk_proto(&entry_raw, 0, entry_raw.len()) else {
                    continue;
                };
                let mut uin = 0u64;
                let mut raw: Vec<(u32, u64)> = Vec::new();
                for (field, value) in ew.fields.iter().zip(ew.values.iter()) {
                    if field.1 != WIRE_VARINT {
                        continue;
                    }
                    let WireValue::Varint(n) = value else {
                        continue;
                    };
                    let n = u64::try_from(*n).unwrap_or(0);
                    if field.0 == USAGE_FIELD_UIN {
                        uin = n;
                    } else {
                        raw.push((field.0, n));
                    }
                }
                // uin 缺失 = 归属不可定 ⇒ 丢弃（不猜；同 matchRoster 判据）。
                if uin != 0 {
                    raw.sort_by_key(|(no, _)| *no);
                    target.push(PvpUsageRaw { uin, raw });
                }
            }
        }
    }
    if dropped > 0 {
        out.note = format!("丢弃 {dropped} 条不完整精灵条目");
    }
    if usage_capped {
        if out.note.is_empty() {
            out.note = format!("使用汇总超上限裁剪（上限 {MAX_USAGE_ENTRIES}/块）");
        } else {
            out.note.push_str(&format!("；使用汇总超上限裁剪（上限 {MAX_USAGE_ENTRIES}/块）"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn varint(no: u32, v: u64) -> Vec<u8> {
        let mut out = tag(no, WIRE_VARINT);
        let mut v = v;
        loop {
            let b = (v & 0x7F) as u8;
            v >>= 7;
            if v == 0 {
                out.push(b);
                break;
            }
            out.push(b | 0x80);
        }
        out
    }

    /// tag 编码（field_no ≥ 16 时 tag ≥ 128，须 varint 多字节——2026-09-22 踩坑）。
    fn tag(no: u32, wire: u8) -> Vec<u8> {
        let mut v = ((no << 3) | wire as u32) as u64;
        let mut out = Vec::new();
        loop {
            let b = (v & 0x7F) as u8;
            v >>= 7;
            if v == 0 {
                out.push(b);
                break;
            }
            out.push(b | 0x80);
        }
        out
    }

    fn bytes(no: u32, body: &[u8]) -> Vec<u8> {
        let mut out = tag(no, WIRE_LENGTH_DELIMITED);
        let mut len = body.len();
        loop {
            let b = (len & 0x7F) as u8;
            len >>= 7;
            if len == 0 {
                out.push(b);
                break;
            }
            out.push(b | 0x80);
        }
        out.extend_from_slice(body);
        out
    }

    #[test]
    fn synthetic_roster_roundtrip() {
        let pet_a = [
            varint(PET_FIELD_ENTITY, 2181046770),
            varint(PET_FIELD_CONF, 3259),
            varint(PET_FIELD_PLAYER, 604988215),
            varint(PET_FIELD_HP, 294),
            varint(PET_FIELD_HP_MAX, 294),
            varint(PET_FIELD_CLUSTER, 401),
        ]
        .concat();
        let pet_b = [
            varint(PET_FIELD_ENTITY, 30626),
            varint(PET_FIELD_CONF, 3077),
            varint(PET_FIELD_PLAYER, 839617315),
            varint(PET_FIELD_HP, 480),
            varint(PET_FIELD_HP_MAX, 480),
            varint(PET_FIELD_CLUSTER, 1),
        ]
        .concat();
        let cmd = [
            bytes(ROSTER_FIELD_PET, &pet_a),
            bytes(ROSTER_FIELD_PET, &pet_b),
        ]
        .concat();
        let frame = bytes(ROSTER_FIELD_CMD, &cmd);
        let roster = extract_battle_roster(&frame, Some(ROSTER_MSG_TYPE));
        assert_eq!(roster.pets.len(), 2);
        assert_eq!(roster.pets[0].conf_id, 3259);
        assert_eq!(roster.pets[0].cluster_id, 401);
        assert_eq!(roster.pets[0].hp, 294);
        assert_eq!(roster.pet_of_cluster(1).map(|p| p.conf_id), Some(3077));
        assert_eq!(roster.pet_of_cluster(999), None);
        assert!(roster.roster_json().contains("confId"));
    }

    /// 2026-11-30：`f30.f7` = 客户端玩家 uin（锚定 0x1316 我方 team），与 `f35` 携带同帧解析。
    #[test]
    fn client_uin_and_resonance_carry_roundtrip() {
        let players = [
            varint(PLAYERS_FIELD_CLIENT_UIN, 604988215),
            varint(8, 940983336),
        ]
        .concat();
        let magic = [varint(1, 7_010_070), varint(2, 1)].concat();
        let cmd = [
            bytes(ROSTER_FIELD_PLAYERS, &players),
            bytes(ROSTER_FIELD_MAGIC, &magic),
        ]
        .concat();
        let frame = bytes(ROSTER_FIELD_CMD, &cmd);
        let roster = extract_battle_roster(&frame, Some(ROSTER_MSG_TYPE));
        assert_eq!(roster.client_uin, Some(604988215));
        assert_eq!(roster.resonance_magic_skill_id, Some(7_010_070));
        assert_eq!(roster.resonance_magic_id, Some(1));
    }

    #[test]
    fn wrong_type_not_applicable() {
        let r = extract_battle_roster(&[0x08, 0x01], Some(0x1316));
        assert!(!r.applicable);
        assert!(r.pets.is_empty());
    }

    #[test]
    fn incomplete_entry_dropped() {
        // 缺 conf_id（只有 cluster/entity）⇒ 丢弃计数（不猜）。
        let pet = [varint(PET_FIELD_ENTITY, 42), varint(PET_FIELD_CLUSTER, 1)].concat();
        let cmd = bytes(ROSTER_FIELD_PET, &pet);
        let frame = bytes(ROSTER_FIELD_CMD, &cmd);
        let roster = extract_battle_roster(&frame, Some(ROSTER_MSG_TYPE));
        assert!(roster.pets.is_empty());
        assert!(roster.note.contains("丢弃"));
    }

    /// ADR-081：结算字段往返——2026-10-03 第三局实机帧（3824B）的实测值做合成回归
    /// （result=68/LOSE_HP、rounds=13、seconds=526、battle_id 与 0x131a 同值）。
    #[test]
    fn settle_fields_roundtrip() {
        let pet = [
            varint(PET_FIELD_ENTITY, 2181046775),
            varint(PET_FIELD_CONF, 3141),
            varint(PET_FIELD_PLAYER, 604988215),
            varint(PET_FIELD_HP, 0),
            varint(PET_FIELD_HP_MAX, 514),
            varint(PET_FIELD_CLUSTER, 401),
        ]
        .concat();
        let cmd = [
            bytes(ROSTER_FIELD_PET, &pet),
            varint(6, 68),
            varint(37, 13),
            varint(38, 526),
            varint(19, 18118577236222415),
        ]
        .concat();
        let frame = bytes(ROSTER_FIELD_CMD, &cmd);
        let roster = extract_battle_roster(&frame, Some(ROSTER_MSG_TYPE));
        let s = roster.settle.as_ref().expect("f6 存在 ⇒ settle 必置");
        assert_eq!(s.result_code, 68);
        assert_eq!(battle_result_name(68), Some("LOSE_HP"));
        assert_eq!(s.rounds, Some(13));
        assert_eq!(s.seconds, Some(526));
        assert_eq!(s.battle_id, Some(18118577236222415));
        assert!(!s.is_surrender);
        assert!(roster.settle_json().contains("\"resultName\":\"LOSE_HP\""));
        // 名单与结算同帧共存（一次走查两用）。
        assert_eq!(roster.pets.len(), 1);
    }

    /// f6 缺失（非终局推送形态）⇒ settle 不置、settle_json = null（不猜，L1-019）。
    #[test]
    fn settle_absent_without_result_field() {
        let pet = [
            varint(PET_FIELD_CONF, 3141),
            varint(PET_FIELD_CLUSTER, 401),
        ]
        .concat();
        let cmd = [bytes(ROSTER_FIELD_PET, &pet), varint(37, 7)].concat();
        let frame = bytes(ROSTER_FIELD_CMD, &cmd);
        let roster = extract_battle_roster(&frame, Some(ROSTER_MSG_TYPE));
        assert!(roster.settle.is_none());
        assert_eq!(roster.settle_json(), "null");
    }

    /// ADR-091（2026-10-07 02:27 实机帧实测值合成回归）：
    /// - form/level/state/battled 透传（厉毒修萝：f11=410415 f12=3420 f10=1 state=3）；
    /// - 展示位合成实体（机幕方舟随机形态：f4==f11=2003513、battled=0、簇 407）⇒
    ///   `is_display_only()` 判别（统计排除规则）；
    /// - 注册未出战（离心舞者：f4=84145 ≠ f11、battled=0）⇒ 非 display_only；
    /// - PVP 闸（f4=1 ⇒ real_pvp）与双方段位星（f1.f5.f5[]：118/118）。
    #[test]
    fn adr091_fields_roundtrip() {
        let battler = [
            varint(PET_FIELD_STATE, 3),
            varint(PET_FIELD_LEVEL, 60),
            varint(PET_FIELD_ENTITY, 2589),
            varint(PET_FIELD_BATTLED, 1),
            varint(PET_FIELD_FORM, 410415),
            varint(PET_FIELD_CONF, 3420),
            varint(PET_FIELD_PLAYER, 604988215),
            varint(PET_FIELD_CLUSTER, 402),
        ]
        .concat();
        let bench = [
            varint(PET_FIELD_STATE, 3),
            varint(PET_FIELD_LEVEL, 60),
            varint(PET_FIELD_ENTITY, 84145),
            varint(PET_FIELD_BATTLED, 0),
            varint(PET_FIELD_FORM, 410714),
            varint(PET_FIELD_CONF, 3719),
            varint(PET_FIELD_PLAYER, 671505895),
            varint(PET_FIELD_CLUSTER, 2),
        ]
        .concat();
        let display_only = [
            varint(PET_FIELD_STATE, 3),
            varint(PET_FIELD_LEVEL, 60),
            varint(PET_FIELD_ENTITY, 2003513),
            varint(PET_FIELD_BATTLED, 0),
            varint(PET_FIELD_FORM, 2003513),
            varint(PET_FIELD_CONF, 3513),
            varint(PET_FIELD_PLAYER, 604988215),
            varint(PET_FIELD_CLUSTER, 407),
        ]
        .concat();
        // ADR-119：未定案字段（f2/f12）原值透传回归——只收帧内出现字段，缺席不补零。
        let match_me = [
            varint(MATCH_FIELD_UIN, 604988215),
            varint(2, 147119409886),
            varint(MATCH_FIELD_STAR, 118),
            varint(12, 133),
        ]
        .concat();
        let match_foe = [
            varint(MATCH_FIELD_UIN, 671505895),
            varint(MATCH_FIELD_STAR, 118),
            varint(12, 125),
        ]
        .concat();
        let pvp_mode = [
            bytes(PVP_FIELD_MATCH_INFOS, &match_me),
            bytes(PVP_FIELD_MATCH_INFOS, &match_foe),
        ]
        .concat();
        let cmd = [
            bytes(ROSTER_FIELD_PET, &battler),
            bytes(ROSTER_FIELD_PET, &bench),
            bytes(ROSTER_FIELD_PET, &display_only),
            bytes(ROSTER_FIELD_PVP_MODE, &pvp_mode),
            varint(4, 1),
            varint(6, 66),
            varint(37, 16),
            varint(38, 484),
        ]
        .concat();
        let frame = bytes(ROSTER_FIELD_CMD, &cmd);
        let roster = extract_battle_roster(&frame, Some(ROSTER_MSG_TYPE));
        assert_eq!(roster.pets.len(), 3);

        let b = &roster.pets[0];
        assert_eq!((b.conf_id, b.form_conf_id, b.level, b.state, b.battled), (3420, 410415, 60, 3, true));
        assert!(b.is_alive());
        assert!(!b.is_display_only());

        // 注册未出战：battled=false 但非合成实体。
        let bench_pet = &roster.pets[1];
        assert!(!bench_pet.battled);
        assert!(!bench_pet.is_display_only());

        // 展示位合成实体：f4 == f11 ⇒ display_only（统计排除）。
        let disp = &roster.pets[2];
        assert!(!disp.battled);
        assert!(disp.is_display_only());
        assert_eq!(disp.cluster_id, 407);

        // PVP 闸 + 段位星。
        let s = roster.settle.as_ref().expect("f6=66 ⇒ settle");
        assert_eq!(s.result_code, 66);
        assert!(s.real_pvp);
        assert_eq!(roster.pvp_rank_stars, vec![(604988215, 118), (671505895, 118)]);

        // ADR-119：matchRoster 全 varint 原值透传（字段号升序；uin 不入 raw）。
        let me = roster
            .pvp_match_roster
            .iter()
            .find(|m| m.uin == 604988215)
            .expect("me");
        assert_eq!(me.raw, vec![(2, 147119409886), (5, 118), (12, 133)]);
        let foe = roster
            .pvp_match_roster
            .iter()
            .find(|m| m.uin == 671505895)
            .expect("foe");
        assert_eq!(foe.raw, vec![(5, 118), (12, 125)]);

        let json = roster.settle_json();
        assert!(json.contains("\"realPvp\":true"));
        assert!(json.contains("\"star\":118"));
        assert!(json.contains("\"matchRoster\""));
        assert!(json.contains("\"f12\":133"));
        let rjson = roster.roster_json();
        assert!(rjson.contains("\"displayOnly\":true"));
        assert!(rjson.contains("\"battled\":false"));
    }

    /// ADR-320 Phase 0c：f22 + AI 标记（2026-11-10 alt 实帧形态）。
    #[test]
    fn adr320_rank_settle_and_ranked_ai() {
        let mi = [
            varint(1, 907128850),
            varint(5, 15),
            varint(9, 0),
            varint(11, 0),
            varint(12, 15),
        ]
        .concat();
        let pvp_mode = [varint(1, 6), varint(3, 0), bytes(5, &mi)].concat();
        let settle = [
            varint(3, 1), // real_pve（AI 对手，不等于 PVE 剧情）
            varint(4, 0), // real_pvp
            bytes(5, &pvp_mode),
            varint(6, 66),
            varint(7, 340005),
        ]
        .concat();
        let f22 = [varint(1, 15), varint(2, 16), varint(3, 0), varint(4, 0)].concat();
        let payload = [
            bytes(ROSTER_FIELD_CMD, &settle),
            bytes(ROSTER_FIELD_RANK_SETTLE, &f22),
            varint(TOP_FIELD_LAST_PVP_BATTLE_TYPE, 3),
            bytes(TOP_FIELD_LAST_PVP_BATTLE_AI_DESC, b"1|pvp_main_agent.tflite"),
        ]
        .concat();
        let roster = extract_battle_roster(&payload, Some(ROSTER_MSG_TYPE));
        let s = roster.settle.as_ref().expect("settle");
        assert_eq!(s.real_pve, Some(true));
        assert!(!s.real_pvp);
        assert_eq!(s.battle_conf_id, Some(340005));
        assert_eq!(s.matched, Some(0));
        assert_eq!(roster.last_pvp_battle_type, Some(3));
        assert_eq!(
            roster.last_pvp_battle_ai_desc.as_deref(),
            Some("1|pvp_main_agent.tflite")
        );
        let rs = roster.pvp_rank_settle.as_ref().expect("f22");
        assert_eq!(rs.old_star, Some(15));
        assert_eq!(rs.new_star, Some(16));
        assert_eq!(roster.pvp_match_roster.len(), 1);
        assert_eq!(roster.pvp_match_roster[0].star(), Some(15));
        assert_eq!(roster.pvp_match_roster[0].rank_order(), Some(0));
        assert_eq!(roster.pvp_match_roster[0].season_max_star(), Some(15));
        let json = roster.settle_json();
        assert!(json.contains("\"matchKind\":\"ranked_ai\""));
        assert!(json.contains("\"pvpRankSettle\""));
        assert!(json.contains("\"lastPvpBattleAiDesc\":\"1|pvp_main_agent.tflite\""));
    }

    /// PVP 闸负例：f4 缺失/为 0 ⇒ real_pvp=false（世界局形态；值 0 待世界局实证）。
    #[test]
    fn adr091_real_pvp_gate_absent() {
        let pet = [
            varint(PET_FIELD_CONF, 3141),
            varint(PET_FIELD_CLUSTER, 401),
        ]
        .concat();
        let cmd = [bytes(ROSTER_FIELD_PET, &pet), varint(6, 2)].concat();
        let frame = bytes(ROSTER_FIELD_CMD, &cmd);
        let roster = extract_battle_roster(&frame, Some(ROSTER_MSG_TYPE));
        let s = roster.settle.expect("f6=2 ⇒ settle");
        assert!(!s.real_pvp);
        assert!(roster.pvp_rank_stars.is_empty());
        assert!(roster.pvp_match_roster.is_empty());
    }

    /// ADR-405 D1：`f8[].f30[]` 每只使用汇总（id 原值 + 次数）。
    ///
    /// 锁三件事：①两条 entry 逐条解析；②id **不做 ×100 归一**（7150300 不是 71503）；
    /// ③无 f30 的宠物为空（不猜）。
    #[test]
    fn adr405_per_pet_used_skills() {
        let used = |id: u64, count: u64| {
            bytes(PET_FIELD_USED_SKILLS, &[varint(USED_FIELD_ID, id), varint(USED_FIELD_COUNT, count)].concat())
        };
        let pet_with = [
            varint(PET_FIELD_CONF, 3141),
            varint(PET_FIELD_CLUSTER, 1),
            used(200178, 1),
            used(7150300, 2),
        ]
        .concat();
        let pet_without = [
            varint(PET_FIELD_CONF, 3006),
            varint(PET_FIELD_CLUSTER, 2),
        ]
        .concat();
        let cmd = [
            bytes(ROSTER_FIELD_PET, &pet_with),
            bytes(ROSTER_FIELD_PET, &pet_without),
        ]
        .concat();
        let frame = bytes(ROSTER_FIELD_CMD, &cmd);
        let roster = extract_battle_roster(&frame, Some(ROSTER_MSG_TYPE));
        assert_eq!(roster.pets.len(), 2);
        let p1 = &roster.pets[0];
        assert_eq!(p1.used_skills.len(), 2);
        assert_eq!(p1.used_skills[0], UsedSkill { id: 200178, count: 1 });
        assert_eq!(p1.used_skills[1], UsedSkill { id: 7150300, count: 2 });
        assert!(roster.pets[1].used_skills.is_empty());
        let json = roster.roster_json();
        let parsed: serde_json::Value = serde_json::from_str(&json).expect("roster_json 合法 JSON");
        let rows = parsed.as_array().expect("数组");
        assert_eq!(rows[0]["usedSkills"][0]["id"], 200178);
        assert_eq!(rows[0]["usedSkills"][0]["count"], 1);
        assert_eq!(rows[0]["usedSkills"][1]["id"], 7150300);
        assert_eq!(rows[1]["usedSkills"].as_array().map(|a| a.len()), Some(0));
    }
}
