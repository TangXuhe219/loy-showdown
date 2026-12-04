//! `battle_truth` —— 对局真相状态机（**ADR-260 单一真相源**，P1~P3 落地）。
//!
//! ## 为什么存在（与 round_assembly 同一根因链，域不同）
//!
//! 「谁在名单 / 谁在场上 / 谁死了 / 每回合何时开始」是**游戏语义**（L1-018），却长期
//! 长在 TS 消费层 `protocolTruthFeed.ts`（7.5k 行）的 **10 本散落账本**（clusterToName /
//! activePetOverride / lastCastPetBySide / protocolDeaths / hpByNameAll / creatureActive …）
//! 与 **406 道闸门**里：每个历史 bug 修成一道闸，闸与闸互相打架（2026-11-02 实机：
//! 「协议存活否决引擎假阵亡」闸反杀死亡原子 ⇒ 200s 阵亡漏显；星星眼↔怖哭菇别名
//! 一局刷 714 条差异；R26/R27 回合错位）。本模块把这些域的**真相归约**收进一个
//! 确定性 reducer：一宠一本账、一侧一个 active、死亡原子>HP、回合按 0x131a turn
//! 主键——冲突不选边，显式 `confirmed=false`（显示层显「未确认」，L1-019）。
//!
//! ## 仲裁规则（唯一实现，禁止在消费端复刻）
//!
//! - **roster**：0x3bc 首发打底 → 0x132c 物种行覆盖（entity/cluster 锚）→ 0x1316
//!   creature 物种名并入。侧别 = 0x1316 实体分块 join（缺席 ⇒ 该行 `side_unassigned`）。
//! - **active**（每侧）：**只认协议**（L1-020：视觉权级 = 零）：`RoundCreatures.on_field(f70 已知)`
//!   （多只取 enter_index 唯一最大）> `Switch(et=13 to_cluster→roster)` >
//!   `Cast(actor_slot→roster cluster)`。视觉技能栏只写 `vision_conflicts` 作冲突提示，
//!   不参与仲裁、不写任何字段。死亡立即清位。
//! - **alive**：`Death`（et=7/dead_info，cluster 或名解析到 roster 宠）= **终态**，
//!   同时 HP 归零；此后 `HpObserved(hp>0)` 不复活（记 `revive_suspect`，冲突显性化）。
//!   `HpObserved(hp==0)` 单独可判死（`dead_by_hp`），但**弱于** Death 终态。
//! - **turns**：0x131a turn 观测构建回合时间区间 `[first_seen_usec, next_turn_first_usec)`；
//!   `turn_at(usec)` = 晚到行归位的主键查询（**取代 3s/6s 时间窗启发式**）。
//! - **skill_face**（一宠一本账，P2）：`f12 carried(≥2)` > `f25 equipped(==4)` >
//!   `et35 SkillBar(≥4)` > `dynamic(≥4)`；<4 技残面只留档不覆盖。视觉不入账。
//!   键 = cluster（roster 提供 cluster→entity→name）。
//!
//! ## 决策/执行分离
//!
//! 本模块只产出**快照**（`BattleTruth::snapshot_json`）；行文文本、人工修正、横幅仲裁
//! 等显示层关注点留在 TS（对快照行操作，不参与真相归约）。视觉链（P3）只经
//! `on_vision_conflict` 写冲突账本——错识别只留痕，永不直写显示态/任何字段。
//!
//! 合规：✅ L1-003（语义下沉）/ L1-016（真相唯一实现）/ L1-018（游戏语义=Rust）/
//! L1-019（冲突→未确认，不选边）/ L2-004（纯函数，脱离平台单测）。

use std::collections::HashMap;

use serde::Serialize;

/// 侧别（消费面字符串与既有契约一致）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    My,
    Enemy,
}

impl Side {
    fn other(self) -> Side {
        match self {
            Side::My => Side::Enemy,
            Side::Enemy => Side::My,
        }
    }
    fn key(self) -> &'static str {
        match self {
            Side::My => "my",
            Side::Enemy => "enemy",
        }
    }
}

/// 一只宠的稳定身份（cluster 为协议簇锚；entity 为实例锚；两者都可在帧间缺席）。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PetRef {
    pub name: String,
    pub form: String,
    pub cluster: u64,
    pub entity: u64,
    /// ADR-444 D1.2：名单槽提示（0..5；0x1316 cluster_id / 0x131a 簇段地板解出）。
    /// 只作「该行应落哪个槽」的提示，不是身份；冲突时不能覆盖既有 identity。
    pub slot_hint: Option<u8>,
    /// ADR-444 D1.1：名字别名（0x3bc 昵称 ↔ 0x132c 物种名等），仅用于**唯一**匹配已有行。
    pub aliases: Vec<String>,
    /// ADR-454 D5：侧别来源（`init` / `creature` / `round` / `roster` / `prior`；
    /// 空 = 来源未知，不写）。
    pub side_source: &'static str,
}

/// ADR-454 D2：`0x1316` 逐槽事实（一槽一条；侧别由所属切片决定，不在结构里）。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SlotSnap {
    /// 槽序 0..5（由 `petId` 段内偏移得到；越界 = 6 ⇒ 不锚）。
    pub slot: u8,
    /// 帧内 `petId`（证据；不参与键）。
    pub pet_id: u64,
    /// 战斗实例锚（`PetData.f1`；0 = 缺失）。
    pub entity: u64,
    /// 帧内名字（可空）。
    pub name: String,
    /// `BattleInsidePetInfo.conf_id`（形态级/随机位伪形态）。
    pub conf_id: u64,
    /// 图鉴级 conf。
    pub base_conf_id: u64,
}

/// ADR-444 D1.2：主阵容 / 供给（狂欢开始随机宠）/ 随机位。只有 main 占 0..5 主槽。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PetRole {
    #[default]
    Main,
    Supply,
    Random,
}

/// 帧级快照里的单只宠（roster 行）。
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PetRow {
    pub name: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub form: String,
    #[serde(skip_serializing_if = "is_zero")]
    pub cluster: u64,
    #[serde(skip_serializing_if = "is_zero")]
    pub entity: u64,
    /// ADR-260：0x1316 实体分块缺席 ⇒ 暂不知归属（不猜；等下一帧或 roster playerId join）。
    #[serde(skip_serializing_if = "option_is_none")]
    pub side: Option<Side>,
    /// ADR-454 D5：侧别来源（`init` / `creature` / `round` / `roster` / `prior`）。
    #[serde(skip_serializing_if = "option_is_none")]
    pub side_source: Option<&'static str>,
    /// ADR-444 D1.2：主阵容槽位（0..5）；None = 未锚定/供给/随机位（不进主面板）。
    #[serde(skip_serializing_if = "option_is_none")]
    pub slot: Option<u8>,
    /// ADR-444 D1.2：行角色（main 才占主槽）。
    #[serde(default)]
    pub role: PetRole,
}

fn is_zero(v: &u64) -> bool {
    *v == 0
}
fn option_is_none<T>(v: &Option<T>) -> bool {
    v.is_none()
}

/// 出战位证据（**只含协议**；L1-020 视觉零权级，不进此枚举）。
#[derive(Debug, Clone)]
enum ActiveEvidence {
    /// 0x131a creature：f70 已知的 on_field（enter_index 唯一最大者）。
    OnField { pet: PetRef, enter_index: Option<u64>, at: u64 },
    /// et=13 换人（to_cluster → roster 宠）。
    Switch { pet: PetRef, at: u64 },
    /// et=1 施放 actorSlot（簇）→ roster 宠（最弱证据）。
    Cast { pet: PetRef, at: u64 },
}

impl ActiveEvidence {
    fn at(&self) -> u64 {
        match self {
            ActiveEvidence::OnField { at, .. }
            | ActiveEvidence::Switch { at, .. }
            | ActiveEvidence::Cast { at, .. } => *at,
        }
    }
    /// 证据类型优先级（数值大者优先；同刻按类型定序）。
    fn rank(&self) -> u8 {
        match self {
            ActiveEvidence::OnField { .. } => 4,
            ActiveEvidence::Switch { .. } => 3,
            ActiveEvidence::Cast { .. } => 2,
        }
    }
    fn pet(&self) -> &PetRef {
        match self {
            ActiveEvidence::OnField { pet, .. }
            | ActiveEvidence::Switch { pet, .. }
            | ActiveEvidence::Cast { pet, .. } => pet,
        }
    }
}

/// 每侧 active 仲裁结果（快照消费面）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveState {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub pet: String,
    /// 证据不足/冲突（消费端必须显「未确认」，不得当场上渲染技能/伤害/合法动作）。
    pub confirmed: bool,
    pub source: &'static str,
    /// ADR-444 D1.4：名单槽（0..5）；供给/随机/未锚定 ⇒ None（不作为主焦点）。
    #[serde(skip_serializing_if = "option_is_none")]
    pub slot: Option<u8>,
    #[serde(skip_serializing_if = "option_is_none")]
    pub entity: Option<u64>,
    #[serde(skip_serializing_if = "option_is_none")]
    pub cluster: Option<u64>,
    /// 证据类型（on_field/switch/cast/vision_skill_bar/none）。
    pub evidence: &'static str,
    /// 证据时刻（usec；0 = 未知）。
    pub at_usec: u64,
    /// 未确认原因（机读；None = 已确认）。
    #[serde(skip_serializing_if = "option_is_none")]
    pub reason: Option<&'static str>,
    /// 供给/随机位命中（slot 为空时区分「未锚定」与「非主阵容」）。
    #[serde(skip_serializing_if = "is_false")]
    pub non_main: bool,
}

/// 单槽技能 provenance（ADR-452 S3）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillSlotFact {
    /// 槽序 0..3（4 技）；动态/7 技按面序 0..6。
    pub slot: u8,
    pub skill_id: u64,
    /// `f12` / `f25` / `et35` / `dynamic` / `imported` / `inferred` / `prior`。
    pub source: &'static str,
    pub confirmed: bool,
}

/// 技能面账本条目（一宠一本账；P2）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillFace {
    /// ADR-454 D4：归属侧（账本键 `(side, cluster)` 的一半；快照消费端必须按它过滤）。
    pub side: Side,
    pub pet: String,
    pub cluster: u64,
    pub ids: Vec<u64>,
    pub source: &'static str,
    /// `f12/f25/et35/dynamic(≥4)` 为确认；`prior/inferred` 为推测；视觉不入账。
    pub confirmed: bool,
    /// ADR-452 S3：逐槽 provenance（与 `ids` 同长同序）。
    pub slots: Vec<SkillSlotFact>,
}

/// 回合时间区间（晚到行 `turn_at` 归位主键）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnInterval {
    pub turn: u32,
    pub first_seen_usec: u64,
    pub next_first_seen_usec: Option<u64>,
}

/// 死亡判定记录。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeathRecord {
    pub pet: String,
    pub side: Side,
    /// `death_atom`（et=7/dead_info 终态）> `hp_zero`（HP=0 弱判）。
    pub kind: &'static str,
    /// ADR-260：死亡后仍观测到 hp>0 ⇒ 显性冲突（不复活，留痕）。
    #[serde(skip_serializing_if = "is_false")]
    pub revive_suspect: bool,
    #[serde(skip_serializing_if = "option_is_none")]
    pub hp: Option<i64>,
    #[serde(skip_serializing_if = "option_is_none")]
    pub hp_max: Option<i64>,
}

/// 视觉冲突记录（L1-020：视觉权级 = 零——只做冲突检测，不写任何字段）。
///
/// 消费端只可用它提示「这里可能不对」并留痕；**禁止**据此改 active/hp/fainted/roster/skills。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisionConflict {
    /// 冲突字段（如 `active` / `active_name` / `hp` / `fainted` / `skill_face`）。
    pub field: String,
    pub side: Side,
    /// 视觉给出的候选值（只作对照，不入真值）。
    #[serde(skip_serializing_if = "String::is_empty")]
    pub proposed: String,
    /// 证据摘要（matched/total、来源帧等）。
    #[serde(skip_serializing_if = "String::is_empty")]
    pub detail: String,
    pub at_usec: u64,
}

/// 一帧 dead_info 的原始死亡证据（ADR-453 D4）。
///
/// 实测 `f1 = killer`、`f2 = dead`；死者恒为 `dead_id`，`killer_id` 只作诊断。
/// `owner_id` 与 `target_side` 只用于**校验**死者侧别/簇段，不参与选字段。
/// 校验不通过 ⇒ 只记 `deathUnconfirmed`，不写 `deaths`/HP/lives（L1-019）。
#[derive(Debug, Clone, Default)]
pub struct DeathEvidence {
    /// f1：击杀者宠物 id（0 = 缺失）。
    pub killer_id: u64,
    /// f2：阵亡者宠物 id（0 = 缺失）。
    pub dead_id: u64,
    /// 阵亡者归属玩家 id（f12.f1.f1；只作校验）。
    pub owner_id: Option<u64>,
    /// 消费端判定出的我方 playerId（与 owner_id 比对校验侧别）。
    pub my_player_id: Option<u64>,
    /// 阵亡方簇段枚举（1 = 低簇 1..6，401 = 高簇 401..406；只作校验）。
    pub target_side: Option<u64>,
    /// 死亡类型（实测恒 0；如实透传）。
    pub dead_type: u64,
    pub at_usec: u64,
}

/// 死亡身份二义（判别器不足/候选冲突）——只留痕，不写 `deaths`。
///
/// JSON 字段沿用 `myId/enemyId` 以兼容旧 TS 日志（值语义：enemyId=f1/killer，
/// myId=f2/dead）；新代码读 `killerId/deadId`（见 `death_unconfirmed_json` 扩展）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeathAmbiguity {
    #[serde(rename = "enemyId")]
    pub killer_id: u64,
    #[serde(rename = "myId")]
    pub dead_id: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_side: Option<u64>,
    /// 拒绝原因码（机器可判）：dead_id_missing / row_missing / side_unknown /
    /// owner_side_mismatch / target_segment_mismatch。
    pub reason: String,
    pub at_usec: u64,
}

/// 死亡证据处理结果（宿主层日志用；ADR-453 D10）。
#[derive(Debug, Clone, PartialEq)]
pub enum DeathOutcome {
    Registered { side: Side, pet: String, cluster: u64 },
    Unconfirmed { reason: &'static str },
}

fn is_false(v: &bool) -> bool {
    !*v
}

/// 一行逐回合事实（ADR-333 P2 的**采集侧**投影，`BattleTruth::turn_fact` 产出）。
///
/// 与契约（`battle-core::replay_facts`）的分工：本类型承载**累计**账本（`dead` = 累计阵亡），
/// 契约承载**增量**（`deaths` = 本回合新增）；做差单点在 `ReplayFacts::ingest_snapshot`，
/// 各宿主不各写一份 diff（L1-016）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TurnFactRow {
    pub turn: u32,
    /// 我方在场槽位（0..=5；未确认 / 名字不在 roster ⇒ `None`，不猜 0 号位）。
    pub my_on_field: Option<u8>,
    /// 敌方在场槽位（同上）。
    pub enemy_on_field: Option<u8>,
    /// 当前 HP 账（槽位 = 侧内 roster 序）。
    pub hp: Vec<(Side, u8, i32)>,
    /// **累计**阵亡槽位（增量由 `ReplayFacts::ingest_snapshot` 做差）。
    pub dead: Vec<(Side, u8)>,
    /// ADR-444 D1.2：未锚定行（slot=None；训练/回放侧通道，不含主槽语义）。
    pub unanchored: Vec<(Side, String, u64, u64)>,
}

/// 对局真相状态机（事件进、快照出；纯内存，无 IO）。
#[derive(Debug, Clone, Default)]
pub struct BattleTruth {
    epoch: u64,
    /// ADR-452 S2-b：真相版本（每次写入口 +1；快照 inputHash / 派生缓存失效键）。
    version: u64,
    /// roster 行（按插入序 = 0x3bc/0x132c 槽序；name 为当前有效名）。
    pets: Vec<PetRow>,
    /// ADR-453 D1：`(side, cluster) → pets 下标`。侧别未知的行不入此表，
    /// 等 0x1316/0x131a/0x132c playerId 补侧后再锚；禁止裸 cluster 全局键。
    by_cluster: HashMap<(Side, u64), usize>,
    /// entity → pets 下标（0x1316/0x131a 并入时更新）。
    by_entity: HashMap<u64, usize>,
    /// 0x1316 实体分块：侧别已知实体集合（join roster 用）。
    side_entities: HashMap<u64, Side>,
    active: [Option<ActiveEvidence>; 2],
    deaths: Vec<DeathRecord>,
    /// 死宠名集合（终态；键 = side|name）。
    dead_keys: std::collections::HashSet<(Side, String)>,
    /// HP 账（键 = side|name；死亡登记点归零——P0-2 语义单源化）。
    hp: HashMap<(Side, String), (i64, i64)>,
    /// 0x131a turn 观测（首个到达 usec）。
    turn_first_seen: Vec<TurnInterval>,
    last_turn: Option<u32>,
    /// 技能面账本（键 = `(Side, cluster)`；ADR-454 D4：同名双宠不得串面）。
    skill_faces: HashMap<(Side, u64), SkillFace>,
    /// ADR-454 D4：技能面写入口的跨侧拒绝计数（快照 `sideAudit.faceSideRejects`）。
    face_side_rejects: u32,
    /// ADR-454 D4/D7：宿主判定的我方 playerId（技能面归属解析用；不替代身份主键）。
    my_player_id: Option<u64>,
    /// ADR-454 D5：该 playerId 的证据来源（badge/explicit_1316/pairs/...；只读快照透出）。
    side_source: Option<&'static str>,
    /// ADR-444 D1.1/D1.2：身份/槽位冲突留痕（有界；只读快照透出）。
    conflicts: Vec<String>,
    /// L1-020：视觉冲突账本（有界；只读快照透出，不参与任何字段仲裁）。
    vision_conflicts: Vec<VisionConflict>,
    /// ADR-452 S2-a：死亡身份二义账本（有界；只读快照透出，不写 deaths）。
    death_unconfirmed: Vec<DeathAmbiguity>,
    /// ADR-444 D1.4：最近一次确认的出战槽（0..5；冲突时降级为 confirmed=false 的沿用值）。
    last_confirmed_slot: [Option<u8>; 2],
}

impl BattleTruth {
    pub fn new() -> Self {
        Self::default()
    }

    /// ADR-452 S2-b：真相版本（单调；每次写入口 +1）。
    pub fn version(&self) -> u64 {
        self.version
    }

    pub fn epoch(&self) -> u64 {
        self.epoch
    }

    pub fn current_turn(&self) -> Option<u32> {
        self.last_turn
    }

    fn bump(&mut self) {
        self.version = self.version.wrapping_add(1);
    }

    /// ADR-452 S2-b：**内容哈希**（FNV-1a；只覆盖派生输入，不含冲突/视觉账本）。
    ///
    /// 与 `version` 的分工：version 是写计数（事件/诊断）；inputHash 是内容键
    /// （S4 派生缓存用——同值重复帧不会失效）。
    fn content_hash(&self) -> u64 {
        let mut h = FNV_OFFSET;
        let side_code = |side: Option<Side>| match side {
            Some(Side::My) => 0u64,
            Some(Side::Enemy) => 1,
            None => 2,
        };
        let role_code = |role: PetRole| match role {
            PetRole::Main => 0u64,
            PetRole::Supply => 1,
            PetRole::Random => 2,
        };
        fnv_u64(&mut h, self.epoch);
        fnv_u64(&mut h, self.last_turn.unwrap_or(0) as u64);
        fnv_u64(&mut h, self.my_player_id.unwrap_or(0));
        fnv_str(&mut h, self.side_source.unwrap_or(""));
        for p in &self.pets {
            fnv_str(&mut h, &p.name);
            fnv_str(&mut h, &p.form);
            fnv_u64(&mut h, p.cluster);
            fnv_u64(&mut h, p.entity);
            fnv_u64(&mut h, side_code(p.side));
            fnv_u64(&mut h, p.slot.map(|x| x as u64).unwrap_or(999));
            fnv_u64(&mut h, role_code(p.role));
        }
        for idx in 0..2 {
            if let Some(ev) = &self.active[idx] {
                fnv_str(&mut h, &ev.pet().name);
                fnv_u64(&mut h, ev.at());
                fnv_u64(&mut h, ev.rank() as u64);
            }
        }
        for d in &self.deaths {
            fnv_str(&mut h, &d.pet);
            fnv_u64(&mut h, side_code(Some(d.side)));
            fnv_str(&mut h, d.kind);
            fnv_u64(&mut h, d.hp.unwrap_or(i64::MIN) as u64);
        }
        let mut hp: Vec<(&(Side, String), &(i64, i64))> = self.hp.iter().collect();
        hp.sort_by_key(|((side, name), _)| (side_index(*side), name.clone()));
        for ((side, name), (value, max)) in hp {
            fnv_u64(&mut h, side_index(*side) as u64);
            fnv_str(&mut h, name);
            fnv_u64(&mut h, *value as u64);
            fnv_u64(&mut h, *max as u64);
        }
        for t in &self.turn_first_seen {
            fnv_u64(&mut h, t.turn as u64);
            fnv_u64(&mut h, t.first_seen_usec);
            fnv_u64(&mut h, t.next_first_seen_usec.unwrap_or(0));
        }
        let mut faces: Vec<&SkillFace> = self.skill_faces.values().collect();
        faces.sort_by_key(|f| (side_index(f.side), f.cluster));
        for f in faces {
            fnv_u64(&mut h, side_index(f.side) as u64);
            fnv_u64(&mut h, f.cluster);
            fnv_str(&mut h, &f.pet);
            for id in &f.ids {
                fnv_u64(&mut h, *id);
            }
            fnv_str(&mut h, f.source);
            fnv_u64(&mut h, f.confirmed as u64);
        }
        h
    }

    /// 新对局（0x3bc）：epoch 推进、真相全清、双侧名单硬复位。
    ///
    /// ADR-444 D1.2：只有当名单**恰好 6 名**时才按槽序建槽（0x3bc 完整名单）；
    /// 不足 6 名时行 `slot=None`（未锚定），等 0x1316/0x131a/0x132c 槽证据再落槽。
    pub fn new_battle(&mut self, epoch: u64, my: &[String], enemy: &[String]) {
        self.reset_all();
        self.epoch = epoch;
        self.bump();
        for (i, name) in my.iter().enumerate() {
            let slot_hint = if my.len() == 6 && i < 6 { Some(i as u8) } else { None };
            self.upsert_pet(
                PetRef { name: name.clone(), slot_hint, ..Default::default() },
                Some(Side::My),
            );
        }
        for (i, name) in enemy.iter().enumerate() {
            let slot_hint = if enemy.len() == 6 && i < 6 { Some(i as u8) } else { None };
            self.upsert_pet(
                PetRef { name: name.clone(), slot_hint, ..Default::default() },
                Some(Side::Enemy),
            );
        }
    }

    /// ADR-453 D1：按 `(side, cluster)` 取 roster 行（canonical；缺 ⇒ None，不猜）。
    pub fn pet_by_cluster_side(&self, side: Side, cluster: u64) -> Option<&PetRow> {
        self.by_cluster
            .get(&(side, cluster))
            .and_then(|&i| self.pets.get(i))
    }

    /// ADR-454 D4：宿主判定的我方 playerId（技能面归属解析用；`0`/None = 未判定）。
    pub fn set_my_player_id(&mut self, my_player_id: Option<u64>) {
        self.set_identity(my_player_id, None);
    }

    /// ADR-454 D5：playerId + 证据来源（身份判定单点写入；快照 `sideAudit` 透出）。
    pub fn set_identity(&mut self, my_player_id: Option<u64>, side_source: Option<&'static str>) {
        let pid = my_player_id.filter(|p| *p != 0);
        if self.my_player_id != pid || self.side_source != side_source {
            self.my_player_id = pid;
            self.side_source = side_source.filter(|s| !s.is_empty());
            self.bump();
        }
    }

    pub fn my_player_id(&self) -> Option<u64> {
        self.my_player_id
    }

    /// ADR-454 D4：`(side, cluster)` 技能面查询（唯一合法入口；裸 cluster 不查面）。
    pub fn skill_face(&self, side: Side, cluster: u64) -> Option<&SkillFace> {
        self.skill_faces.get(&(side, cluster))
    }

    /// 该 cluster 在本局是否**唯一归属**某一侧（两侧都登记 ⇒ None，不猜）。
    fn side_of_cluster_exact(&self, cluster: u64) -> Option<Side> {
        if cluster == 0 {
            return None;
        }
        let my = self.by_cluster.contains_key(&(Side::My, cluster));
        let enemy = self.by_cluster.contains_key(&(Side::Enemy, cluster));
        match (my, enemy) {
            (true, false) => Some(Side::My),
            (false, true) => Some(Side::Enemy),
            _ => None,
        }
    }

    /// ADR-453 D1：裸 cluster 查询仅作迁移期兼容——两侧都命中且不是同一行 ⇒ None。
    /// 新代码必须用 [`Self::pet_by_cluster_side`]；本函数不得用于死亡/HP/active 结算。
    pub fn pet_by_cluster(&self, cluster: u64) -> Option<&PetRow> {
        match self.cluster_index_unique(cluster) {
            Some(i) => self.pets.get(i),
            None => None,
        }
    }

    /// 当前出战简报 `(name, cluster)`（宿主日志/诊断用；只读）。
    pub fn active_brief(&self, side: Side) -> Option<(String, u64)> {
        self.active[side_index(side)]
            .as_ref()
            .map(|e| (e.pet().name.clone(), e.pet().cluster))
    }

    /// 裸 cluster 的唯一命中（两侧各最多一行；同一行可同时被两侧索引时仍算唯一）。
    fn cluster_index_unique(&self, cluster: u64) -> Option<usize> {
        let a = self.by_cluster.get(&(Side::My, cluster)).copied();
        let b = self.by_cluster.get(&(Side::Enemy, cluster)).copied();
        match (a, b) {
            (Some(x), None) | (None, Some(x)) => Some(x),
            (Some(x), Some(y)) if x == y => Some(x),
            _ => None,
        }
    }

    /// ADR-444 D4.1：按实例锚取 roster 行。
    pub fn pet_by_entity(&self, entity: u64) -> Option<&PetRow> {
        if entity == 0 {
            return None;
        }
        self.by_entity.get(&entity).and_then(|&i| self.pets.get(i))
    }

    /// ADR-444 D4.2：按「侧 + 名单槽」取行（呈现层当前对位；供给/随机位无主槽 ⇒ None）。
    pub fn pet_by_side_slot(&self, side: Side, slot: u8) -> Option<&PetRow> {
        self.pets
            .iter()
            .find(|p| p.side == Some(side) && p.slot == Some(slot) && p.role == PetRole::Main)
    }

    /// 死宠终态（键 = 侧|当前有效名；仅协议死亡台账，不读 HP 弱判）。
    pub fn is_dead(&self, side: Side, name: &str) -> bool {
        self.dead_keys.contains(&(side, name.to_string()))
    }

    fn reset_all(&mut self) {        self.version = 0;
        self.pets.clear();
        self.by_cluster.clear();
        self.by_entity.clear();
        self.side_entities.clear();
        self.active = [None, None];
        self.deaths.clear();
        self.dead_keys.clear();
        self.hp.clear();
        self.turn_first_seen.clear();
        self.last_turn = None;
        self.skill_faces.clear();
        self.face_side_rejects = 0;
        self.my_player_id = None;
        self.side_source = None;
        self.conflicts.clear();
        self.vision_conflicts.clear();
        self.death_unconfirmed.clear();
        self.last_confirmed_slot = [None, None];
    }

    /// 宿主层 roster 覆盖入口（0x132c 行：name/cluster/entity；side 由既有锚 join）。
    ///
    /// ADR-444 D1.2：0x132c 的 cluster 本身就是槽证据（1..6 / 401..406 ⇒ 0..5），
    /// 这里自动解出 slot_hint；供给/随机段（7..9/407..409）不解槽。
    pub fn upsert_pet_ref(&mut self, name: String, cluster: u64, entity: u64) {
        let slot_hint = match cluster {
            1..=6 => Some((cluster - 1) as u8),
            401..=406 => Some((cluster - 401) as u8),
            _ => None,
        };
        self.upsert_pet_ref_slot(name, cluster, entity, slot_hint);
    }

    /// ADR-444 D1.2：带槽提示的 roster 覆盖入口（0x1316/0x132c 行）。
    pub fn upsert_pet_ref_slot(
        &mut self,
        name: String,
        cluster: u64,
        entity: u64,
        slot_hint: Option<u8>,
    ) {
        self.upsert_pet(
            PetRef {
                name,
                cluster,
                entity,
                form: String::new(),
                slot_hint,
                aliases: Vec::new(),
                side_source: "",
            },
            None,
        );
    }

    /// ADR-453 D2：roster 行带 playerId 时按侧写入（宿主 `resolve_my_player_id` 已判定）。
    pub fn upsert_pet_ref_sided(
        &mut self,
        name: String,
        cluster: u64,
        entity: u64,
        slot_hint: Option<u8>,
        side: Option<Side>,
        side_source: &'static str,
    ) {
        self.upsert_pet(
            PetRef {
                name,
                cluster,
                entity,
                form: String::new(),
                slot_hint,
                aliases: Vec::new(),
                side_source,
            },
            side,
        );
    }

    fn record_conflict(&mut self, msg: String) {
        self.bump();
        // 有界留痕（只读快照透出；防长局膨胀）。
        if self.conflicts.len() >= 32 {
            self.conflicts.remove(0);
        }
        self.conflicts.push(msg);
    }

    fn slot_owner(&self, side: Side, slot: u8) -> Option<usize> {
        self.pets
            .iter()
            .position(|p| p.side == Some(side) && p.slot == Some(slot))
    }

    /// 名字/别名唯一命中（多命中 ⇒ None，不猜；side=None 时双侧找）。
    fn find_by_name_unique(&self, side: Option<Side>, names: &[String]) -> Option<usize> {
        let mut hits = self
            .pets
            .iter()
            .enumerate()
            .filter(|(_, p)| {
                side.map_or(true, |s| p.side == Some(s))
                    && names.iter().any(|n| !n.is_empty() && p.name == *n)
            })
            .map(|(i, _)| i);
        let first = hits.next()?;
        if hits.next().is_some() {
            None
        } else {
            Some(first)
        }
    }

    fn upsert_pet(&mut self, r: PetRef, side: Option<Side>) {
        self.bump();
        // ADR-444 D1.1：双锚独立查行；两锚指向不同行 ⇒ 不合并、留痕、保留原绑定。
        let names: Vec<String> = std::iter::once(r.name.clone())
            .chain(r.aliases.iter().cloned())
            .filter(|n| !n.is_empty())
            .collect();
        // ADR-444 D1.2：cluster 本身是槽证据（1..6 / 401..406 ⇒ 0..5）；显式 slot_hint 优先。
        let slot_hint = r.slot_hint.or(match r.cluster {
            1..=6 => Some((r.cluster - 1) as u8),
            401..=406 => Some((r.cluster - 401) as u8),
            _ => None,
        });
        let ic = if r.cluster != 0 {
            match side {
                Some(s) => self.by_cluster.get(&(s, r.cluster)).copied(),
                // 侧别未知：只在「两侧唯一同一行」时命中；歧义 ⇒ None（fail-closed）。
                None => self.cluster_index_unique(r.cluster),
            }
        } else {
            None
        };
        let ie = if r.entity != 0 { self.by_entity.get(&r.entity).copied() } else { None };
        let anchor_conflict = matches!((ic, ie), (Some(a), Some(b)) if a != b);
        let mut idx = match (ic, ie) {
            (Some(a), Some(b)) if a != b => {
                self.record_conflict(format!(
                    "identity_conflict cluster={} entity={} rows={a}/{b}",
                    r.cluster, r.entity
                ));
                // 冲突时不选边：只允许按 slot_hint 空锚行 / 名字唯一命中更新显示名。
                side.and_then(|s| {
                    slot_hint
                        .and_then(|slot| self.slot_owner(s, slot))
                        .filter(|&i| self.pets[i].cluster == 0 && self.pets[i].entity == 0)
                })
                .or_else(|| self.find_by_name_unique(side, &names))
            }
            (Some(a), _) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        };
        if idx.is_none() {
            // slot_hint 命中「该槽已有行且两锚皆空」⇒ 更新该行（0x132c 首绑/昵称→物种名）。
            if let (Some(s), Some(slot)) = (side, slot_hint) {
                if slot < 6 {
                    if let Some(i) = self.slot_owner(s, slot) {
                        if self.pets[i].cluster == 0 && self.pets[i].entity == 0 {
                            idx = Some(i);
                        }
                    }
                }
            }
        }
        if idx.is_none() {
            // 名字/别名唯一命中仅允许落到**纯名字行**（两锚皆空）：
            // - 0x132c 首绑时把 0x3bc 昵称行接上锚；
            // - 带锚的新 identity 不会与同名的另一只合并（ADR-444 D1.1）。
            if let Some(i) = self.find_by_name_unique(side, &names) {
                if self.pets[i].cluster == 0 && self.pets[i].entity == 0 {
                    idx = Some(i);
                }
            }
        }
        match idx {
            Some(i) => {
                let p_side = side.or(self.pets[i].side);
                let old_cluster = self.pets[i].cluster;
                let old_side = self.pets[i].side;
                let cur_slot = self.pets[i].slot;
                {
                    let p = &mut self.pets[i];
                    if !r.name.is_empty() {
                        p.name = r.name.clone();
                    }
                    if !r.form.is_empty() {
                        p.form = r.form.clone();
                    }
                    if side.is_some() {
                        p.side = side;
                        if !r.side_source.is_empty() {
                            p.side_source = Some(r.side_source);
                        }
                    }
                    if !anchor_conflict {
                        if r.cluster != 0 {
                            // ADR-453 D1：换簇时先删旧键（禁止旧键残留指向同一行）。
                            if old_cluster != 0
                                && (old_side != p_side || old_cluster != r.cluster)
                            {
                                if let Some(s) = old_side {
                                    if self.by_cluster.get(&(s, old_cluster)) == Some(&i) {
                                        self.by_cluster.remove(&(s, old_cluster));
                                    }
                                }
                            }
                            p.cluster = r.cluster;
                            if let Some(s) = p_side {
                                self.by_cluster.insert((s, r.cluster), i);
                            }
                        }
                        if r.entity != 0 {
                            p.entity = r.entity;
                            self.by_entity.insert(r.entity, i);
                        }
                    }
                }
                // ADR-444 D1.2：槽位只按有证据的 slot_hint 赋值；同槽冲突不覆盖。
                if !anchor_conflict {
                    if let (Some(s), Some(hint)) = (p_side, slot_hint) {
                        if hint < 6 {
                            match cur_slot {
                                Some(cur) if cur == hint => {}
                                Some(cur) => {
                                    self.record_conflict(format!(
                                        "slot_kept side={:?} slot={} cur={} name={}",
                                        s, hint, cur, self.pets[i].name
                                    ));
                                }
                                None => {
                                    if let Some(other) = self.slot_owner(s, hint) {
                                        if other != i {
                                            self.record_conflict(format!(
                                                "slot_conflict side={:?} slot={} rows={i}/{other}",
                                                s, hint
                                            ));
                                        }
                                    } else {
                                        self.pets[i].slot = Some(hint);
                                        self.pets[i].role = PetRole::Main;
                                    }
                                }
                            }
                        }
                    }
                } else {
                    self.record_conflict(format!(
                        "anchor_kept name={} cluster={} entity={}",
                        r.name, r.cluster, r.entity
                    ));
                }
            }
            None => {
                let mut slot = None;
                let mut role = PetRole::Main;
                if let (Some(s), Some(hint)) = (side, slot_hint) {
                    if hint < 6 {
                        if self.slot_owner(s, hint).is_none() {
                            slot = Some(hint);
                        } else {
                            self.record_conflict(format!(
                                "slot_conflict insert side={:?} slot={} name={}",
                                s, hint, r.name
                            ));
                            role = PetRole::Main;
                        }
                    }
                }
                let i = self.pets.len();
                self.pets.push(PetRow {
                    name: r.name.clone(),
                    form: r.form.clone(),
                    cluster: r.cluster,
                    entity: r.entity,
                    side,
                    side_source: if side.is_some() && !r.side_source.is_empty() {
                        Some(r.side_source)
                    } else {
                        None
                    },
                    slot,
                    role,
                });
                // 侧别未知的行暂不入 cluster 索引；等 side 证据到达后由 update 分支补锚。
                if r.cluster != 0 {
                    if let Some(s) = side {
                        self.by_cluster.insert((s, r.cluster), i);
                    }
                }
                if r.entity != 0 {
                    self.by_entity.insert(r.entity, i);
                }
            }
        }
        // ADR-444 D1.4：槽锚/身份变化后刷新最近确认槽（冲突降级沿用）。
        self.refresh_last_confirmed();
    }

    fn side_of_cluster(&self, cluster: u64) -> Option<Side> {
        self.pet_by_cluster(cluster).and_then(|p| p.side)
    }

    fn resolve_side(&self, cluster: u64, entity: u64) -> Option<Side> {
        if let Some(side) = self.side_of_cluster(cluster) {
            return Some(side);
        }
        if entity != 0 {
            if let Some(side) = self.side_entities.get(&entity) {
                return Some(*side);
            }
        }
        None
    }

    /// 0x1316 阵容：双侧实体分块（side join 的主源）+ 物种名并入。
    pub fn on_creatures(&mut self, my: &[CreatureSnap], enemy: &[CreatureSnap]) {
        for (list, side) in [(my, Side::My), (enemy, Side::Enemy)] {
            for c in list {
                self.side_entities.insert(c.entity, side);
                let mut aliases = vec![c.species.clone(), c.name.clone()];
                aliases.retain(|n| !n.is_empty());
                self.upsert_pet(
                    PetRef {
                        name: c.species_or_name(),
                        form: String::new(),
                        cluster: c.cluster_hint,
                        entity: c.entity,
                        slot_hint: c.slot_hint,
                        aliases,
                        side_source: "creature",
                    },
                    Some(side),
                );
                // 0x1316 同 wrapper 带 f70 在场位 ⇒ 出战证据。
                if c.on_field {
                    let mut aliases = vec![c.species.clone(), c.name.clone()];
                    aliases.retain(|n| !n.is_empty());
                    self.push_active_evidence(
                        side,
                        ActiveEvidence::OnField {
                            pet: PetRef {
                                name: c.species_or_name(),
                                cluster: c.cluster_hint,
                                entity: c.entity,
                                form: String::new(),
                                slot_hint: c.slot_hint,
                                aliases,
                                side_source: "",
                            },
                            enter_index: c.enter_index,
                            at: c.at,
                        },
                    );
                }
            }
        }
    }

    /// ADR-454 D2：`0x1316` 逐槽事实 → 6 槽锚定（`petId` 段内偏移 = 槽序）。
    ///
    /// 本帧**不合成 cluster**（ADR-453 D3 继续有效）：行以 `entity` 为实例锚、`slot` 为槽锚，
    /// `cluster` 留 0，等 `0x131a` / `0x132c` 按 `entity` join 回填。侧别只认帧侧块
    /// （`my`/`enemy` 两个切片），**禁止**由 `pet_id` 段推断（段基每局随机，ADR-454 §1.3）。
    pub fn on_init_slots(&mut self, my: &[SlotSnap], enemy: &[SlotSnap]) {
        for (list, side) in [(my, Side::My), (enemy, Side::Enemy)] {
            for s in list {
                // 越界槽（含 slot_index_of 的 6 哨兵）⇒ 如实拒绝，不饱和到 0。
                if s.slot >= 6 {
                    self.record_conflict(format!(
                        "init_slot_out_of_range side={side:?} pet_id={} slot={}",
                        s.pet_id, s.slot
                    ));
                    continue;
                }
                if s.entity == 0 && s.name.is_empty() {
                    self.record_conflict(format!(
                        "init_slot_no_identity side={side:?} pet_id={} slot={}",
                        s.pet_id, s.slot
                    ));
                    continue;
                }
                self.upsert_pet(
                    PetRef {
                        name: s.name.clone(),
                        form: String::new(),
                        cluster: 0,
                        entity: s.entity,
                        slot_hint: Some(s.slot),
                        aliases: Vec::new(),
                        side_source: "init",
                    },
                    Some(side),
                );
            }
        }
        // 段一致性审计：两侧不得共用同一段基（同段 ⇒ 键空间会撞，数据异常而非正常局）。
        let seg = |list: &[SlotSnap]| -> Option<u64> {
            list.iter()
                .filter_map(|s| segment_of_pet_id(s.pet_id))
                .next()
        };
        if let (Some(a), Some(b)) = (seg(my), seg(enemy)) {
            if a == b {
                self.record_conflict(format!(
                    "init_slot_segment_collision my={a} enemy={b}（两侧共用段基）"
                ));
            }
        }
    }

    /// 宿主侧审计留痕（ADR-454 D3：`0x3bc` 顺序 vs `0x1316` 槽序的 `form_conf` 比对）。
    pub fn note_conflict(&mut self, msg: String) {
        self.record_conflict(msg);
    }

    /// 0x131a 回合观测：出战 creature（**整队列表——只认 on_field**）+ HP（battle_attr）。
    pub fn on_round_creatures(&mut self, my_on_field: &[CreatureSnap], enemy: &[CreatureSnap], at: u64) {
        for (list, side) in [(my_on_field, Side::My), (enemy, Side::Enemy)] {
            for c in list {
                let mut aliases = vec![c.species.clone(), c.name.clone()];
                aliases.retain(|n| !n.is_empty());
                self.upsert_pet(
                    PetRef {
                        name: c.species_or_name(),
                        form: String::new(),
                        cluster: c.cluster_hint,
                        entity: c.entity,
                        slot_hint: c.slot_hint,
                        aliases,
                        side_source: "round",
                    },
                    Some(side),
                );
            }
            let on: Vec<&CreatureSnap> = list.iter().filter(|c| c.on_field).collect();
            // 多只 on_field：取 enter_index 唯一最大（最近入场）；并列/缺失 ⇒ 不猜（冲突留原证据）。
            let pick = pick_recent_enter(&on);
            if let Some(c) = pick {
                let mut aliases = vec![c.species.clone(), c.name.clone()];
                aliases.retain(|n| !n.is_empty());
                self.push_active_evidence(
                    side,
                    ActiveEvidence::OnField {
                        pet: PetRef {
                            name: c.species_or_name(),
                            cluster: c.cluster_hint,
                            entity: c.entity,
                            form: String::new(),
                            slot_hint: c.slot_hint,
                            aliases,
                            side_source: "",
                        },
                        enter_index: c.enter_index,
                        at,
                    },
                );
            }
            for c in list {
                if c.hp_max > 0 {
                    self.note_hp(side, &c.species_or_name(), c.hp, c.hp_max);
                }
                // f12 携带面（≥2 技确认）——账本只升不降（f12 是「这一只」最高权威）。
                if c.carried.len() >= 2 && c.cluster_hint != 0 {
                    self.upsert_face(side, c.cluster_hint, &c.species_or_name(), c.carried.clone(), "f12", true);
                }
                // 动态栏（≥4 才确认；<4 残面只留档不覆盖——ADR-258 D3 单源化）。
                if c.dynamic.len() >= 4 && c.cluster_hint != 0 {
                    self.upsert_face(side, c.cluster_hint, &c.species_or_name(), c.dynamic.clone(), "dynamic", true);
                }
            }
        }
    }

    /// 0x131a 技能池（f25 槽 1..4 携带面）。
    pub fn on_skill_pools(&mut self, pools: &[PoolSnap]) {
        for p in pools {
            if p.equipped.len() != 4 {
                continue;
            }
            // ADR-454 D4：面归属只认证据——行侧（canonical）优先；无行时用本局 playerId 对号。
            // 都无 ⇒ 跳过并留痕（不写裸 cluster 面，避免同名/冲突串侧）。
            let side = self.side_of_cluster_exact(p.cluster).or_else(|| {
                match (self.my_player_id, p.player_id) {
                    (Some(my), pid) if pid != 0 => {
                        Some(if pid == my { Side::My } else { Side::Enemy })
                    }
                    _ => None,
                }
            });
            let Some(side) = side else {
                self.record_conflict(format!(
                    "face_side_unknown cluster={} player_id={} source=f25",
                    p.cluster, p.player_id
                ));
                continue;
            };
            let name = self
                .pet_by_cluster_side(side, p.cluster)
                .map(|r| r.name.clone())
                .unwrap_or_default();
            self.upsert_face(side, p.cluster, &name, p.equipped.clone(), "f25", true);
        }
    }

    /// 使用率/常见配装先验（ADR-452 S3；L 层静态输入，`confirmed=false`）。
    ///
    /// 只填空：任何 `observed/inferred` 面都压过 prior（见 `upsert_face` 权威序）。
    /// ADR-454 D4：先验必须先解析出唯一侧；侧别未知 ⇒ 跳过（prior 不制造新面）。
    pub fn on_skill_prior(&mut self, cluster: u64, pet: &str, ids: &[u64]) {
        let Some(side) = self.side_of_cluster_exact(cluster) else {
            self.record_conflict(format!(
                "face_side_unknown cluster={cluster} source=prior name={pet}"
            ));
            return;
        };
        self.upsert_face(side, cluster, pet, ids.to_vec(), "prior", false);
    }

    /// et=35/20 技能栏（pet_id = 簇 id；<4 残面只留档）。
    pub fn on_skill_bar(&mut self, cluster: u64, ids: &[u64]) {
        if ids.len() < 4 {
            return; // 残面：不覆盖（ADR-258 D3）
        }
        let Some(side) = self.side_of_cluster_exact(cluster) else {
            self.record_conflict(format!(
                "face_side_unknown cluster={cluster} source=et35"
            ));
            return;
        };
        let name = self
            .pet_by_cluster_side(side, cluster)
            .map(|p| p.name.clone())
            .unwrap_or_default();
        self.upsert_face(side, cluster, &name, ids.to_vec(), "et35", true);
    }

    /// et=13 换人。
    pub fn on_switch(&mut self, from_cluster: u64, to_cluster: u64, at: u64) {
        let Some(side) = self
            .side_of_cluster_exact(from_cluster)
            .or_else(|| self.side_of_cluster_exact(to_cluster))
        else {
            return;
        };
        if let Some(p) = self.pet_by_cluster_side(side, to_cluster) {
            let pet = PetRef {
                name: p.name.clone(),
                cluster: to_cluster,
                entity: p.entity,
                form: p.form.clone(),
                slot_hint: p.slot,
                aliases: Vec::new(),
                side_source: "",
            };
            self.push_active_evidence(side, ActiveEvidence::Switch { pet, at });
        }
    }

    /// et=1 施放（actor_slot = 簇 id；最弱证据）。
    pub fn on_cast(&mut self, actor_slot: u64, at: u64) {
        let Some(side) = self.side_of_cluster_exact(actor_slot) else {
            return;
        };
        if let Some(p) = self.pet_by_cluster_side(side, actor_slot) {
            let pet = PetRef {
                name: p.name.clone(),
                cluster: actor_slot,
                entity: p.entity,
                form: p.form.clone(),
                slot_hint: p.slot,
                aliases: Vec::new(),
                side_source: "",
            };
            self.push_active_evidence(side, ActiveEvidence::Cast { pet, at });
        }
    }

    /// et=7 / dead_info 死亡原子（终态；cluster 优先、名兜底）。
    pub fn on_death(&mut self, cluster: u64, name: &str, at: u64) {
        let (side, pet_name) = match (cluster, self.pet_by_cluster(cluster), !name.is_empty()) {
            (0, _, true) => {
                // 名兜底：双侧找该名（唯一命中才认；镜像局同名不猜）。
                let hits: Vec<(Side, String)> = self
                    .pets
                    .iter()
                    .filter(|p| p.side.is_some() && p.name == name)
                    .map(|p| (p.side.unwrap(), p.name.clone()))
                    .collect();
                if hits.len() != 1 {
                    return;
                }
                hits[0].clone()
            }
            (_, Some(p), _) => {
                let Some(side) = p.side else { return };
                (side, p.name.clone())
            }
            _ => return,
        };
        self.push_death(side, &pet_name, at);
    }

    /// 死亡原子写入（终态；侧别/名字已解析）。所有死亡入口最终都走这里。
    fn push_death(&mut self, side: Side, pet_name: &str, at: u64) {
        let key = (side, pet_name.to_string());
        self.bump();
        if !self.dead_keys.contains(&key) {
            self.dead_keys.insert(key.clone());
            self.deaths.push(DeathRecord {
                pet: pet_name.to_string(),
                side,
                kind: "death_atom",
                revive_suspect: false,
                hp: Some(0),
                hp_max: self.hp.get(&key).map(|(_, m)| *m),
            });
        }
        // 死亡原子 > HP：登记点归零（P0-2 单源化）。
        if let Some(prev) = self.hp.get_mut(&key) {
            prev.0 = 0;
        } else {
            self.hp.insert(key, (0, 0));
        }
        // active == 死者 ⇒ 立即清位。
        let idx = side_index(side);
        if let Some(ev) = &self.active[idx] {
            if ev.pet().name == pet_name {
                self.active[idx] = None;
            }
        }
        let _ = at;
    }

    /// dead_info **原始证据**入口（ADR-452 S2-a）：先判别唯一死者，再登记。
    ///
    /// 死者恒为 `dead_id`（f2）；`killer_id` 只作诊断，不参与选死者。
    ///
    /// 校验（缺失即降级，不猜）：
    /// 1. `owner_id` + `my_player_id` 都有 ⇒ roster 行侧别必须与归属侧一致；
    /// 2. `target_side`（1/401 簇段）有 ⇒ `dead_id` 必须落在该簇段；
    /// 3. 无任何判别器 ⇒ roster 行侧别必须已知。
    /// 任一校验失败/簇不在 roster/侧别未知 ⇒ 只记 `death_unconfirmed`，**不写 deaths**。
    pub fn on_death_evidence(&mut self, ev: DeathEvidence) -> DeathOutcome {
        let Some(cluster) = self.resolve_death_cluster(&ev) else {
            return self.reject_death(&ev, "dead_id_missing");
        };
        // owner 已知时直接按侧取行（canonical）；未知时退唯一匹配（两侧撞号 ⇒ None）。
        let preferred = match (
            ev.owner_id.filter(|o| *o != 0),
            ev.my_player_id.filter(|p| *p != 0),
        ) {
            (Some(owner), Some(pid)) => Some(if owner == pid { Side::My } else { Side::Enemy }),
            _ => None,
        };
        let row = match preferred {
            Some(s) => self.pet_by_cluster_side(s, cluster),
            None => self.pet_by_cluster(cluster),
        };
        let Some(row) = row else {
            return self.reject_death(&ev, "row_missing");
        };
        let Some(row_side) = row.side else {
            return self.reject_death(&ev, "side_unknown");
        };
        // ① owner 校验侧别：归属已知时，roster 行侧别必须一致。
        if let Some(expected) = preferred {
            if row_side != expected {
                return self.reject_death(&ev, "owner_side_mismatch");
            }
        }
        // ② target_side 校验簇段：1 = 低簇 1..6，401 = 高簇 401..406。
        if let Some(target) = ev.target_side.filter(|t| *t > 0) {
            let seg = if target >= 400 { 401 } else { 1 };
            if cluster_segment(cluster) != seg {
                return self.reject_death(&ev, "target_segment_mismatch");
            }
        }
        match self.on_death_side(row_side, cluster, "", ev.at_usec) {
            Some(pet) => DeathOutcome::Registered { side: row_side, pet, cluster },
            None => self.reject_death(&ev, "pet_name_missing"),
        }
    }

    /// 侧别已知的死亡登记（canonical）。`on_death` 是裸 cluster 兼容入口。
    /// 返回登记后的 pet 名；解析失败 ⇒ None（已留痕）。
    fn on_death_side(&mut self, side: Side, cluster: u64, name: &str, at: u64) -> Option<String> {
        let pet_name = self
            .pet_by_cluster_side(side, cluster)
            .map(|p| p.name.clone())
            .filter(|n| !n.is_empty())
            .or_else(|| (!name.is_empty()).then(|| name.to_string()));
        let Some(pet_name) = pet_name else {
            self.record_conflict(format!(
                "death_unresolved side={:?} cluster={}",
                side, cluster
            ));
            return None;
        };
        self.push_death(side, &pet_name, at);
        Some(pet_name)
    }

    /// f2（dead）是唯一候选；f1（killer）永不作为死者。
    /// 解析失败（0/重复帧缺值）⇒ None，由调用方记 ambiguity。
    fn resolve_death_cluster(&self, ev: &DeathEvidence) -> Option<u64> {
        (ev.dead_id != 0).then_some(ev.dead_id)
    }

    /// 拒绝登记：只留痕 + 返回原因码（不写 deaths/HP/lives）。
    fn reject_death(&mut self, ev: &DeathEvidence, reason: &'static str) -> DeathOutcome {
        self.bump();
        if self.death_unconfirmed.len() >= 32 {
            self.death_unconfirmed.remove(0);
        }
        self.death_unconfirmed.push(DeathAmbiguity {
            killer_id: ev.killer_id,
            dead_id: ev.dead_id,
            owner_id: ev.owner_id,
            target_side: ev.target_side,
            reason: reason.to_string(),
            at_usec: ev.at_usec,
        });
        self.record_conflict(format!(
            "death_unconfirmed reason={} killer={} dead={} owner={:?} target_side={:?}",
            reason, ev.killer_id, ev.dead_id, ev.owner_id, ev.target_side
        ));
        DeathOutcome::Unconfirmed { reason }
    }

    /// 0x1324/0x130c 的 HP 观测（簇 id + hp_after；ADR-452 S2-c）。
    ///
    /// 簇→roster 行解析失败/侧别未知 ⇒ 不写（不猜）；hp_max 缺失时沿用已登记的 max。
    pub fn on_hp_observed(&mut self, cluster: u64, hp: i64, hp_max: Option<i64>, at: u64) {
        let Some(p) = self.pet_by_cluster(cluster) else {
            return;
        };
        let Some(side) = p.side else {
            return;
        };
        let name = p.name.clone();
        let max = hp_max
            .filter(|m| *m > 0)
            .or_else(|| self.hp.get(&(side, name.clone())).map(|(_, m)| *m))
            .unwrap_or(0);
        if max > 0 {
            self.note_hp(side, &name, hp, max);
        }
        let _ = at;
    }

    /// HP 观测（battle_attr[1]/[25] 等）。死亡终态不复活（revive_suspect 显性化）。
    pub fn note_hp(&mut self, side: Side, name: &str, hp: i64, hp_max: i64) {
        if name.is_empty() || hp_max <= 0 {
            return;
        }
        self.bump();
        let key = (side, name.to_string());
        if self.dead_keys.contains(&key) {
            if hp > 0 {
                if let Some(rec) = self
                    .deaths
                    .iter_mut()
                    .find(|r| r.side == side && r.pet == name && r.kind == "death_atom")
                {
                    rec.revive_suspect = true;
                }
            }
            return; // 终态：不回写
        }
        self.hp.insert(key, (hp, hp_max));
        if hp <= 0 {
            self.dead_keys.insert((side, name.to_string()));
            self.deaths.push(DeathRecord {
                pet: name.to_string(),
                side,
                kind: "hp_zero",
                revive_suspect: false,
                hp: Some(hp),
                hp_max: Some(hp_max),
            });
            let idx = side_index(side);
            if let Some(ev) = &self.active[idx] {
                if ev.pet().name == name {
                    self.active[idx] = None;
                }
            }
        }
    }

    /// 0x131a turn 观测（回合时间区间主键）。
    pub fn on_turn(&mut self, turn: u32, at_usec: u64) {
        if self.last_turn == Some(turn) {
            if let Some(last) = self.turn_first_seen.last_mut() {
                // 同 turn 重复到达 = 双方各确认一次；区间起点不变。
                let _ = last;
            }
            return;
        }
        if let Some(prev_turn) = self.last_turn {
            if turn <= prev_turn {
                return; // 回退/乱序不采信
            }
            // 先闭**真上一回合**的区间右端（空回合 push 后 last_mut 会指到空回合）。
            if let Some(last) = self.turn_first_seen.last_mut() {
                last.next_first_seen_usec = Some(at_usec);
            }
            // 跳号 ⇒ 中间空回合留痕（零宽区间 [now, now)，无动作行）。
            for t in (prev_turn + 1)..turn {
                self.turn_first_seen.push(TurnInterval {
                    turn: t,
                    first_seen_usec: at_usec,
                    next_first_seen_usec: Some(at_usec),
                });
            }
        }
        self.turn_first_seen.push(TurnInterval {
            turn,
            first_seen_usec: at_usec,
            next_first_seen_usec: None,
        });
        self.last_turn = Some(turn);
        self.bump();
    }

    /// 视觉技能栏证据（P3 通道；TS `identifyActivePetFromSkillBar` 唯一匹配后上报）。
    ///
    /// **L1-020：视觉权级 = 零**——这里只记冲突（`visionConflicts`），绝不写 active。
    /// <3/4 不构成可用证据，连冲突也不记（不制造噪声）。
    pub fn on_vision_skill_bar(&mut self, side: Side, pet: &str, matched: u8, total: u8, at: u64) {
        if matched < 3 || matched < total.saturating_sub(1) {
            return; // <3/4 不构成证据（不猜）
        }
        self.record_vision_conflict(
            side,
            "active",
            pet,
            format!("skill_bar matched {matched}/{total}"),
            at,
        );
    }

    /// 通用视觉冲突入口（TS 视觉链仅可调用本方法；不得写任何字段）。
    pub fn on_vision_conflict(
        &mut self,
        side: Side,
        field: &str,
        proposed: &str,
        detail: &str,
        at: u64,
    ) {
        self.record_vision_conflict(side, field, proposed, detail.to_string(), at);
    }

    fn record_vision_conflict(
        &mut self,
        side: Side,
        field: &str,
        proposed: &str,
        detail: String,
        at: u64,
    ) {
        self.bump();
        // 有界留痕（只读快照透出；防长局膨胀）。
        if self.vision_conflicts.len() >= 32 {
            self.vision_conflicts.remove(0);
        }
        self.vision_conflicts.push(VisionConflict {
            field: field.to_string(),
            side,
            proposed: proposed.to_string(),
            detail,
            at_usec: at,
        });
    }

    fn push_active_evidence(&mut self, side: Side, ev: ActiveEvidence) {
        let idx = side_index(side);
        // 2026-11-04 实机（ADR-264 验收局）：终局面板仍显「迷迷箱怪@0/456 命0」。
        // 根因 = 这里只判「**旧**证据宠已死 ⇒ 让位」，没判「**新**证据宠已死」：
        // 死亡原子把 active 清空后，下一帧 0x1316/0x131a 的 wrapper 若仍带
        // `on_field=true`（死亡同帧/滞后一帧），会被 `None => set` 无条件写回 ⇒
        // 已死宠复活成出战。死者的任何在场证据都不成立（终态不回滚，L1-019）。
        if self.dead_keys.contains(&(side, ev.pet().name.clone())) {
            return;
        }
        self.bump();
        match &self.active[idx] {
            Some(cur) => {
                // 时间近者胜；同刻按类型优先级。**旧证据宠已死 ⇒ 无条件让位**。
                let cur_dead = self.dead_keys.contains(&(side, cur.pet().name.clone()));
                let replace = cur_dead
                    || ev.at() > cur.at()
                    || (ev.at() == cur.at() && ev.rank() > cur.rank());
                if replace {
                    self.active[idx] = Some(ev);
                }
            }
            None => self.active[idx] = Some(ev),
        }
        // ADR-444 D1.4：最近确认槽刷新（冲突降级沿用）。
        self.refresh_last_confirmed();
    }

    fn upsert_face(&mut self, side: Side, cluster: u64, pet: &str, ids: Vec<u64>, source: &'static str, confirmed: bool) {
        if cluster == 0 || ids.is_empty() {
            return;
        }
        // ADR-454 D4：写入点跨侧真拒绝——该 cluster 已唯一归属另一侧 ⇒ 不写、计数、留痕。
        // （只拒绝「已知归属且不同侧」；cluster 尚无行时以调用方给的帧侧为准。）
        if let Some(known) = self.side_of_cluster_exact(cluster) {
            if known != side {
                self.face_side_rejects = self.face_side_rejects.saturating_add(1);
                self.record_conflict(format!(
                    "face_cross_side_rejected side={side:?} cluster={cluster} known={known:?} pet={pet}"
                ));
                return;
            }
        }
        self.bump();
        let name = if pet.is_empty() {
            self.pet_by_cluster_side(side, cluster)
                .map(|p| p.name.clone())
                .unwrap_or_default()
        } else {
            pet.to_string()
        };
        let slots: Vec<SkillSlotFact> = ids
            .iter()
            .enumerate()
            .map(|(i, id)| SkillSlotFact {
                slot: i as u8,
                skill_id: *id,
                source,
                confirmed,
            })
            .collect();
        let key = (side, cluster);
        match self.skill_faces.get_mut(&key) {
            // 权威序 f12 > f25 > et35 > dynamic > inferred > prior；
            // 已确认面只能被同级或更高权威覆盖；推测面可被任意确认面替换。
            Some(face) => {
                let new_rank = source_rank(source);
                let old_rank = source_rank(face.source);
                let replace = (confirmed && !face.confirmed)
                    || (new_rank >= old_rank && (confirmed || !face.confirmed));
                if replace {
                    face.ids = ids;
                    face.slots = slots;
                    face.source = source;
                    face.confirmed = confirmed;
                    if !name.is_empty() {
                        face.pet = name;
                    }
                }
            }
            None => {
                self.skill_faces.insert(
                    key,
                    SkillFace { side, pet: name, cluster, ids, source, confirmed, slots },
                );
            }
        }
    }

    /// 晚到行归位查询：`usec` 落在哪个协议回合（None = 未知，不猜）。
    pub fn turn_at(&self, usec: u64) -> Option<u32> {
        self.turn_first_seen
            .iter()
            .find(|t| usec >= t.first_seen_usec && t.next_first_seen_usec.map_or(true, |n| usec < n))
            .map(|t| t.turn)
    }

    /// ADR-444 D1.4：出战证据 → roster 行（entity/cluster 双锚；冲突不选边）。
    fn resolve_active_row(&self, side: Side, r: &PetRef) -> (Option<usize>, Option<&'static str>) {
        let side_ok = |i: usize| {
            self.pets
                .get(i)
                .map(|p| p.side == Some(side) || p.side.is_none())
                .unwrap_or(false)
        };
        let er = if r.entity != 0 {
            self.by_entity.get(&r.entity).copied().filter(|&i| side_ok(i))
        } else {
            None
        };
        let cr = if r.cluster != 0 {
            // canonical：先按 (side, cluster)；侧别未知的行再退唯一匹配。
            self.by_cluster
                .get(&(side, r.cluster))
                .copied()
                .or_else(|| self.cluster_index_unique(r.cluster))
                .filter(|&i| side_ok(i))
        } else {
            None
        };
        match (er, cr) {
            (Some(a), Some(b)) if a != b => (None, Some("identity_conflict")),
            (Some(a), _) => (Some(a), None),
            (None, Some(b)) => (Some(b), None),
            (None, None) => {
                let mut names = vec![r.name.clone()];
                names.extend(r.aliases.iter().cloned());
                names.retain(|n| !n.is_empty());
                match self.find_by_name_unique(Some(side), &names) {
                    Some(i) => (Some(i), None),
                    None => (None, Some("unknown_identity")),
                }
            }
        }
    }

    fn active_state(&self, side: Side) -> ActiveState {
        let idx = side_index(side);
        let Some(ev) = self.active[idx].as_ref() else {
            return ActiveState {
                pet: String::new(),
                confirmed: false,
                source: "none",
                slot: None,
                entity: None,
                cluster: None,
                evidence: "none",
                at_usec: 0,
                reason: Some("no_evidence"),
                non_main: false,
            };
        };
        let r = ev.pet();
        let (row_idx, conflict) = self.resolve_active_row(side, r);
        let (mut slot, mut non_main, mut reason, mut confirmed) = (None, false, conflict, conflict.is_none());
        if let Some(i) = row_idx {
            let p = &self.pets[i];
            if p.role == PetRole::Main {
                slot = p.slot;
                if slot.is_none() {
                    // 身份已确认但槽未锚定：名字可用，焦点不按槽；不算冲突。
                    reason = Some("slot_unassigned");
                    confirmed = true;
                }
            } else {
                non_main = true;
                confirmed = true;
            }
        }
        if !confirmed {
            // 冲突降级：沿用最近确认槽（confirmed=false，UI 显「未确认（沿用上次）」）。
            if let Some(last) = self.last_confirmed_slot[idx] {
                slot = Some(last);
            }
        }
        ActiveState {
            pet: r.name.clone(),
            confirmed,
            source: evidence_source(ev),
            slot,
            entity: if r.entity != 0 { Some(r.entity) } else { None },
            cluster: if r.cluster != 0 { Some(r.cluster) } else { None },
            evidence: evidence_source(ev),
            at_usec: ev.at(),
            reason: if confirmed && reason.is_none() { None } else { reason.or(Some("unconfirmed")) },
            non_main,
        }
    }

    /// 最近确认槽刷新（ADR-444 D1.4）：证据/槽锚变化后重算，供冲突降级沿用。
    fn refresh_last_confirmed(&mut self) {
        for (i, side) in [Side::My, Side::Enemy].into_iter().enumerate() {
            let Some(ev) = self.active[i].as_ref() else { continue };
            let r = ev.pet().clone();
            if let (Some(row), None) = self.resolve_active_row(side, &r) {
                if let Some(slot) = self.pets[row].slot {
                    if self.pets[row].role == PetRole::Main {
                        self.last_confirmed_slot[i] = Some(slot);
                    }
                }
            }
        }
    }

    /// 投影当前账本为**一行逐回合事实**（ADR-333 P2；只读、不猜）。
    ///
    /// 槽位 = 该侧在 roster 里的出现序（0 基，与 6 槽界面同序）；`> 5` 或侧别未知的行
    /// **不出现**（宁缺勿错位，L1-019）。`dead` 是**累计**阵亡集合——逐回合增量由
    /// `battle_core::replay_facts::ReplayFacts::ingest_snapshot` 单点做差，避免各宿主
    /// 各写一份 diff（L1-016）。
    pub fn turn_fact(&self, turn: u32) -> TurnFactRow {
        // ADR-444 D1.2：槽位只认 PetRow.slot（不再用 roster 出现序）；未锚定行走 unanchored。
        let mut slots: std::collections::HashMap<(Side, &str), u8> = std::collections::HashMap::new();
        let mut unanchored: Vec<(Side, String, u64, u64)> = Vec::new();
        for pet in &self.pets {
            let Some(side) = pet.side else { continue };
            if let Some(slot) = pet.slot.filter(|s| *s < 6) {
                slots.entry((side, pet.name.as_str())).or_insert(slot);
            } else {
                unanchored.push((side, pet.name.clone(), pet.entity, pet.cluster));
            }
        }
        let slot_of = |side: Side, name: &str| -> Option<u8> {
            slots.get(&(side, name)).copied().filter(|slot| *slot <= 5)
        };
        let mut hp: Vec<(Side, u8, i32)> = self
            .hp
            .iter()
            .filter_map(|((side, name), (value, _))| {
                slot_of(*side, name).map(|slot| (*side, slot, *value as i32))
            })
            .collect();
        hp.sort_by_key(|(side, slot, _)| (side_index(*side), *slot));
        let mut dead: Vec<(Side, u8)> = self
            .dead_keys
            .iter()
            .filter_map(|(side, name)| slot_of(*side, name).map(|slot| (*side, slot)))
            .collect();
        dead.sort_by_key(|(side, slot)| (side_index(*side), *slot));
        // 在场位：active 证据的**已确认槽位**；未确认/槽未锚定 ⇒ None（不猜 0 号位）。
        let on_field = |side: Side| -> Option<u8> {
            let active = self.active_state(side);
            if !active.confirmed || active.pet.is_empty() || active.non_main {
                return None;
            }
            active.slot.filter(|s| *s < 6)
        };
        TurnFactRow {
            turn,
            my_on_field: on_field(Side::My),
            enemy_on_field: on_field(Side::Enemy),
            hp,
            dead,
            unanchored,
        }
    }

    /// 快照（camelCase；含 per-field source/confirmed——TS 纯渲染，显示层不再推导真相）。
    pub fn snapshot_json(&self) -> String {
        self.snapshot_json_at(0)
    }

    /// ADR-454 D9：roster 行（含 `side/slot/sideSource`）——账本 `battle_roster.rows` 用。
    pub fn roster_rows_json(&self) -> String {
        serde_json::to_string(&self.pets).unwrap_or_else(|_| "[]".to_string())
    }

    /// ADR-452 S2-b：带快照时刻的快照（宿主用墙钟 usec；0 = 测试/未知）。
    pub fn snapshot_json_at(&self, snapshot_at_usec: u64) -> String {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Snap<'a> {
            /// 快照契约版本（字段只增不改；S2-b = 3）。
            schema_version: u32,
            /// 真相版本化键（epoch + 单调 version + turn；派生缓存失效用）。
            input_hash: String,
            /// 快照生成时刻（usec；0 = 未知）。
            snapshot_at_usec: u64,
            epoch: u64,
            roster: &'a [PetRow],
            /// ADR-444 D1.2：每侧恒 6 槽视图（空槽 pet=null）；主面板只用它。
            slots: SlotOut<'a>,
            /// ADR-444 D1.2：未锚定行（slot=None；不进 SlotFact，训练/回放侧通道）。
            unanchored: Vec<UnanchoredOut>,
            active: ActiveOut,
            deaths: &'a [DeathRecord],
            hp: Vec<HpOut>,
            turns: &'a [TurnInterval],
            current_turn: Option<u32>,
            skill_faces: Vec<&'a SkillFace>,
            /// L1-020：视觉冲突账本（只读；消费端仅可提示，不得据此改任何字段）。
            vision_conflicts: &'a [VisionConflict],
            /// ADR-452 S2-a：死亡身份二义（只读；不写 deaths）。
            death_unconfirmed: &'a [DeathAmbiguity],
            /// ADR-444 D1.1/D1.2：身份/槽冲突留痕（机读；有界）。
            conflicts: &'a [String],
            /// ADR-454 D9：每局侧别审计（来源/槽锚/同名碰撞/跨侧面拒绝）。
            side_audit: SideAuditOut<'a>,
        }
        #[derive(Serialize)]
        struct ActiveOut {
            my: ActiveState,
            enemy: ActiveState,
        }
        #[derive(Serialize)]
        struct SlotOut<'a> {
            my: [SlotRow<'a>; 6],
            enemy: [SlotRow<'a>; 6],
        }
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct SlotRow<'a> {
            slot: u8,
            pet: Option<&'a PetRow>,
        }
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct UnanchoredOut {
            side: Side,
            name: String,
            #[serde(skip_serializing_if = "is_zero")]
            entity: u64,
            #[serde(skip_serializing_if = "is_zero")]
            cluster: u64,
            role: PetRole,
        }
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct HpOut {
            side: Side,
            pet: String,
            hp: i64,
            hp_max: i64,
        }
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct SameNameOut<'a> {
            name: &'a str,
            my_slot: u8,
            enemy_slot: u8,
        }
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct SideAuditOut<'a> {
            my_player_id: Option<u64>,
            side_source: Option<&'static str>,
            my_slots: u8,
            enemy_slots: u8,
            my_unanchored: u32,
            enemy_unanchored: u32,
            same_name: Vec<SameNameOut<'a>>,
            face_side_rejects: u32,
            slot_conflicts: u32,
        }
        let my_rows = self.slot_rows(Side::My);
        let enemy_rows = self.slot_rows(Side::Enemy);
        // ADR-454 D9：同名碰撞（跨槽；镜像阵容局的直接证据）。
        let mut same_name: Vec<SameNameOut> = Vec::new();
        for (i, m) in my_rows.iter().enumerate() {
            let Some(m) = m else { continue };
            if m.name.is_empty() {
                continue;
            }
            for (j, e) in enemy_rows.iter().enumerate() {
                if let Some(e) = e {
                    if !e.name.is_empty() && e.name == m.name {
                        same_name.push(SameNameOut {
                            name: &m.name,
                            my_slot: i as u8,
                            enemy_slot: j as u8,
                        });
                    }
                }
            }
        }
        let side_audit = SideAuditOut {
            my_player_id: self.my_player_id,
            side_source: self.side_source,
            my_slots: my_rows.iter().filter(|r| r.is_some()).count() as u8,
            enemy_slots: enemy_rows.iter().filter(|r| r.is_some()).count() as u8,
            my_unanchored: self
                .pets
                .iter()
                .filter(|p| p.side == Some(Side::My) && p.slot.is_none())
                .count() as u32,
            enemy_unanchored: self
                .pets
                .iter()
                .filter(|p| p.side == Some(Side::Enemy) && p.slot.is_none())
                .count() as u32,
            same_name,
            face_side_rejects: self.face_side_rejects,
            slot_conflicts: self
                .conflicts
                .iter()
                .filter(|c| {
                    c.contains("slot_conflict")
                        || c.contains("slot_kept")
                        || c.contains("init_slot_conflict")
                        || c.contains("starter_slot_form_mismatch")
                })
                .count() as u32,
        };
        let unanchored = self
            .pets
            .iter()
            .filter(|p| p.side.is_some() && p.slot.is_none())
            .map(|p| UnanchoredOut {
                side: p.side.unwrap_or(Side::My),
                name: p.name.clone(),
                entity: p.entity,
                cluster: p.cluster,
                role: p.role,
            })
            .collect();
        let snap = Snap {
            schema_version: 4,
            input_hash: format!("e{}-h{:016x}", self.epoch, self.content_hash()),
            snapshot_at_usec,
            epoch: self.epoch,
            roster: &self.pets,
            slots: SlotOut {
                my: std::array::from_fn(|i| SlotRow { slot: i as u8, pet: my_rows[i] }),
                enemy: std::array::from_fn(|i| SlotRow { slot: i as u8, pet: enemy_rows[i] }),
            },
            unanchored,
            active: ActiveOut { my: self.active_state(Side::My), enemy: self.active_state(Side::Enemy) },
            deaths: &self.deaths,
            hp: self
                .hp
                .iter()
                .map(|((side, pet), (hp, hp_max))| HpOut {
                    side: *side,
                    pet: pet.clone(),
                    hp: *hp,
                    hp_max: *hp_max,
                })
                .collect(),
            turns: &self.turn_first_seen,
            current_turn: self.last_turn,
            skill_faces: {
                // ADR-454 D4：快照只增不改——条目带 side，顺序按 (side, cluster) 确定。
                let mut faces: Vec<&SkillFace> = self.skill_faces.values().collect();
                faces.sort_by_key(|f| (side_index(f.side), f.cluster));
                faces
            },
            vision_conflicts: &self.vision_conflicts,
            death_unconfirmed: &self.death_unconfirmed,
            conflicts: &self.conflicts,
            side_audit,
        };
        serde_json::to_string(&snap).unwrap_or_else(|_| "{}".to_string())
    }

    /// ADR-444 D1.2：每侧主槽 0..5 的行（空槽 None；同槽多行取首个并留痕由 upsert 负责）。
    fn slot_rows(&self, side: Side) -> [Option<&PetRow>; 6] {
        let mut out: [Option<&PetRow>; 6] = [None; 6];
        for p in &self.pets {
            if p.side != Some(side) || p.role != PetRole::Main {
                continue;
            }
            if let Some(slot) = p.slot {
                let s = slot as usize;
                if s < 6 && out[s].is_none() {
                    out[s] = Some(p);
                }
            }
        }
        out
    }
}

fn side_index(side: Side) -> usize {
    match side {
        Side::My => 0,
        Side::Enemy => 1,
    }
}

/// 簇段（1 = 低簇 1..6；401 = 高簇 401..406）——dead_info `target_side` 同空间。
fn cluster_segment(cluster: u64) -> u64 {
    if cluster >= 400 {
        401
    } else {
        1
    }
}

/// `petId` 段基（1 / 401）；越界 ⇒ None（ADR-454：段基不是侧别，仅作一致性审计）。
fn segment_of_pet_id(pet_id: u64) -> Option<u64> {
    match pet_id {
        1..=6 => Some(1),
        401..=406 => Some(401),
        _ => None,
    }
}

/// FNV-1a 64（content_hash 用；只求确定/稳定，不作密码学用途）。
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;

fn fnv_str(h: &mut u64, value: &str) {
    for b in value.as_bytes() {
        *h ^= *b as u64;
        *h = h.wrapping_mul(FNV_PRIME);
    }
}

fn fnv_u64(h: &mut u64, value: u64) {
    for b in value.to_le_bytes() {
        *h ^= b as u64;
        *h = h.wrapping_mul(FNV_PRIME);
    }
}

fn evidence_source(ev: &ActiveEvidence) -> &'static str {
    match ev {
        ActiveEvidence::OnField { .. } => "on_field",
        ActiveEvidence::Switch { .. } => "switch",
        ActiveEvidence::Cast { .. } => "cast",
    }
}

fn source_rank(source: &str) -> u8 {
    match source {
        "f12" => 5,
        "f25" => 4,
        "et35" => 3,
        "dynamic" => 2,
        "inferred" => 1,
        "prior" => 0,
        _ => 0,
    }
}

fn pick_recent_enter<'a>(on: &[&'a CreatureSnap]) -> Option<&'a CreatureSnap> {
    if on.is_empty() {
        return None;
    }
    if on.len() == 1 {
        return Some(on[0]);
    }
    let max = on.iter().map(|c| c.enter_index.unwrap_or(0)).max()?;
    let hits: Vec<&&CreatureSnap> = on.iter().filter(|c| c.enter_index.unwrap_or(0) == max).collect();
    (hits.len() == 1).then_some(*hits[0])
}

/// creature 帧快照（pipeline 适配层构造；含 ADR-258 语义字段）。
#[derive(Debug, Clone, Default)]
pub struct CreatureSnap {
    /// 物种名（petName 种子联立优先；缺席回落帧内名）。
    pub species: String,
    /// 帧内名（昵称）。
    pub name: String,
    pub entity: u64,
    /// 簇锚（0x131a 敌列表按下标可推；缺席 = 0）。
    pub cluster_hint: u64,
    /// ADR-444 D1.2：名单槽提示（0x1316 cluster_id 段地板 / 0x131a 簇段地板解出；None = 未知）。
    pub slot_hint: Option<u8>,
    pub on_field: bool,
    pub enter_index: Option<u64>,
    pub carried: Vec<u64>,
    pub dynamic: Vec<u64>,
    pub hp: i64,
    pub hp_max: i64,
    pub at: u64,
}

impl CreatureSnap {
    fn species_or_name(&self) -> String {
        if !self.species.is_empty() {
            self.species.clone()
        } else {
            self.name.clone()
        }
    }
}

/// 0x131a 技能池帧快照。
#[derive(Debug, Clone)]
pub struct PoolSnap {
    pub cluster: u64,
    pub player_id: u64,
    pub skill_ids: Vec<u64>,
    pub equipped: Vec<u64>,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk() -> BattleTruth {
        let mut bt = BattleTruth::new();
        bt.new_battle(
            1,
            &["迪莫".into(), "溯源钟".into(), "罗隐".into()],
            &["水灵".into(), "彩蝶鲨".into()],
        );
        // 0x1316：双侧实体分块（side join）。
        bt.on_creatures(
            &[CreatureSnap { species: "迪莫".into(), entity: 101, ..Default::default() }],
            &[CreatureSnap { species: "水灵".into(), entity: 201, ..Default::default() }],
        );
        // 0x132c：cluster 锚（my=1.., enemy=401..）。
        bt.upsert_pet(PetRef { name: "迪莫".into(), cluster: 1, entity: 101, form: String::new(), ..Default::default() }, Some(Side::My));
        bt.upsert_pet(PetRef { name: "溯源钟".into(), cluster: 2, entity: 102, form: String::new(), ..Default::default() }, Some(Side::My));
        bt.upsert_pet(PetRef { name: "水灵".into(), cluster: 401, entity: 201, form: String::new(), ..Default::default() }, Some(Side::Enemy));
        bt
    }

    /// ADR-258 核心：pos==1 首发位不当在场——f70 已知时只认 f70。
    #[test]
    fn active_uses_on_field_not_list_order() {
        let mut bt = mk();
        // 0x131a 整队列表：迪莫 on_field=false、溯源钟 on_field=true ⇒ active=溯源钟。
        bt.on_round_creatures(
            &[
                CreatureSnap { species: "迪莫".into(), entity: 101, on_field: false, ..Default::default() },
                CreatureSnap { species: "溯源钟".into(), entity: 102, on_field: true, enter_index: Some(2), ..Default::default() },
            ],
            &[],
            1_000,
        );
        let s = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        assert_eq!(s["active"]["my"]["pet"], "溯源钟");
        assert_eq!(s["active"]["my"]["source"], "on_field");
        assert_eq!(s["active"]["my"]["confirmed"], true);
    }

    /// ADR-264 验收局回归（2026-11-04）：**死者的在场证据不得复活其出战位**。
    ///
    /// 实机形态：迷迷箱怪死亡 → active 清空；下一帧 wrapper 仍带 `on_field=true`
    /// ⇒ 旧实现 `None => set` 把它写回 ⇒ 终局面板「迷迷箱怪@0/456 命0」仍挂场上。
    #[test]
    fn dead_pet_cannot_reclaim_active() {
        let mut bt = mk();
        // 迪莫上场（on_field 真值）。
        bt.on_round_creatures(
            &[CreatureSnap { species: "迪莫".into(), entity: 101, on_field: true, enter_index: Some(1), ..Default::default() }],
            &[],
            1_000,
        );
        // 死亡原子（按簇 1）⇒ 出战位清空。
        bt.on_death(1, "", 2_000);
        let s = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        assert!(
            s["active"]["my"]["pet"].as_str().unwrap_or("").is_empty(),
            "死亡后出战位必须清空，实际={}",
            s["active"]["my"]["pet"]
        );
        // 滞后一帧的 wrapper 仍报 on_field=true：不得复活。
        bt.on_round_creatures(
            &[CreatureSnap { species: "迪莫".into(), entity: 101, on_field: true, enter_index: Some(1), ..Default::default() }],
            &[],
            3_000,
        );
        let s2 = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        assert!(
            s2["active"]["my"]["pet"].as_str().unwrap_or("").is_empty(),
            "死者不得重新成为出战，实际={}",
            s2["active"]["my"]["pet"]
        );
    }

    /// 死亡原子>HP：登记即死 + HP 归零；此后 hp>0 不复活（revive_suspect）。
    #[test]
    fn death_atom_is_final_and_zeroes_hp() {
        let mut bt = mk();
        bt.note_hp(Side::My, "迪莫", 425, 425);
        bt.on_death(1, "", 2_000); // cluster=1 → 迪莫
        bt.note_hp(Side::My, "迪莫", 300, 425); // 死后仍到 hp>0（协议滞后）
        let s = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        let deaths = s["deaths"].as_array().unwrap();
        assert_eq!(deaths.len(), 1);
        assert_eq!(deaths[0]["pet"], "迪莫");
        assert_eq!(deaths[0]["kind"], "death_atom");
        assert_eq!(deaths[0]["reviveSuspect"], true);
        // hp 仍是死亡登记点的 0（终态不回写）。
        let hp = s["hp"].as_array().unwrap();
        let dimo = hp.iter().find(|h| h["pet"] == "迪莫").unwrap();
        assert_eq!(dimo["hp"], 0);
    }

    /// ADR-453 D4：死者恒为 f2(dead_id)，owner 只校验侧别；R3 方向（我方击杀敌方）必须对。
    #[test]
    fn death_evidence_dead_id_is_the_only_death_candidate() {
        let my_pid = 604_988_215u64;
        // owner=我 ⇒ dead_id=1（迪莫）死；killer_id=401（水灵）不得死。
        let mut bt = mk();
        bt.on_death_evidence(DeathEvidence {
            killer_id: 401,
            dead_id: 1,
            owner_id: Some(my_pid),
            my_player_id: Some(my_pid),
            target_side: None,
            dead_type: 0,
            at_usec: 2_000,
        });
        let s = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        let deaths = s["deaths"].as_array().unwrap();
        assert_eq!(deaths.len(), 1, "owner 已知只能登记一只死亡");
        assert_eq!(deaths[0]["pet"], "迪莫");
        assert_eq!(deaths[0]["side"], "my");
        assert!(s["deathUnconfirmed"].as_array().unwrap().is_empty());

        // R3 方向：killer=我方(401)、dead=敌方(1? 用 401 空间) —— 这里用 mk 的敌 401。
        let mut bt2 = mk();
        bt2.on_death_evidence(DeathEvidence {
            killer_id: 1,
            dead_id: 401,
            owner_id: Some(999),
            my_player_id: Some(my_pid),
            target_side: None,
            dead_type: 0,
            at_usec: 2_001,
        });
        let s2 = serde_json::from_str::<serde_json::Value>(&bt2.snapshot_json()).unwrap();
        let deaths2 = s2["deaths"].as_array().unwrap();
        assert_eq!(deaths2.len(), 1);
        assert_eq!(deaths2[0]["pet"], "水灵");
        assert_eq!(deaths2[0]["side"], "enemy");
    }

    /// ADR-453 D4：dead_id=0 ⇒ 二义；不再要求 owner 才登记（f2 本身就是死者）。
    #[test]
    fn death_evidence_zero_dead_is_ambiguous() {
        let mut bt = mk();
        bt.on_death_evidence(DeathEvidence {
            killer_id: 401,
            dead_id: 0,
            owner_id: None,
            my_player_id: None,
            target_side: None,
            dead_type: 0,
            at_usec: 3_000,
        });
        let s = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        assert!(s["deaths"].as_array().unwrap().is_empty(), "dead_id 缺失不得登记死亡");
        assert_eq!(s["deathUnconfirmed"].as_array().unwrap().len(), 1);
        assert!(s["conflicts"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c.as_str().unwrap_or("").starts_with("death_unconfirmed")));
    }

    /// ADR-453 D4：target_side 只校验簇段；dead_id 与段不匹配 ⇒ 不写死亡。
    #[test]
    fn death_evidence_target_side_validates_dead_id_segment() {
        // target_side=401 + dead_id=401（高簇）⇒ 水灵。
        let mut bt = mk();
        bt.on_death_evidence(DeathEvidence {
            killer_id: 1,
            dead_id: 401,
            owner_id: None,
            my_player_id: None,
            target_side: Some(401),
            dead_type: 0,
            at_usec: 4_000,
        });
        let s = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        let deaths = s["deaths"].as_array().unwrap();
        assert_eq!(deaths.len(), 1);
        assert_eq!(deaths[0]["pet"], "水灵");

        // target_side=1 + dead_id=1（低簇）⇒ 迪莫。
        let mut bt2 = mk();
        bt2.on_death_evidence(DeathEvidence {
            killer_id: 401,
            dead_id: 1,
            owner_id: None,
            my_player_id: None,
            target_side: Some(1),
            dead_type: 0,
            at_usec: 4_001,
        });
        let s2 = serde_json::from_str::<serde_json::Value>(&bt2.snapshot_json()).unwrap();
        assert_eq!(s2["deaths"].as_array().unwrap()[0]["pet"], "迪莫");

        // target_side=401 + dead_id=1（段不匹配）⇒ 不写死亡。
        let mut bt3 = mk();
        bt3.on_death_evidence(DeathEvidence {
            killer_id: 401,
            dead_id: 1,
            owner_id: None,
            my_player_id: None,
            target_side: Some(401),
            dead_type: 0,
            at_usec: 4_002,
        });
        let s3 = serde_json::from_str::<serde_json::Value>(&bt3.snapshot_json()).unwrap();
        assert!(s3["deaths"].as_array().unwrap().is_empty());
        assert_eq!(s3["deathUnconfirmed"].as_array().unwrap().len(), 1);
    }

    /// ADR-453 D4：owner 与 roster 行侧别不一致 ⇒ 不写死亡（不许把击杀者登记成死者）。
    #[test]
    fn death_evidence_owner_side_mismatch_is_rejected() {
        let my_pid = 604_988_215u64;
        let mut bt = mk();
        bt.on_death_evidence(DeathEvidence {
            killer_id: 1,
            dead_id: 401,
            owner_id: Some(my_pid), // 声称我方死，但 401 是敌方行
            my_player_id: Some(my_pid),
            target_side: None,
            dead_type: 0,
            at_usec: 5_000,
        });
        let s = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        assert!(s["deaths"].as_array().unwrap().is_empty());
        assert_eq!(s["deathUnconfirmed"].as_array().unwrap().len(), 1);
    }

    /// R3 回归：我方高簇击杀者 404 + 敌方低簇死者 3 ⇒ 只能登记敌方 3。
    #[test]
    fn death_evidence_r3_killer_is_not_dead() {
        let my_pid = 604_988_215u64;
        let mut bt = BattleTruth::new();
        bt.new_battle(1, &[], &[]);
        bt.upsert_pet(
            PetRef { name: "陨星虫".into(), cluster: 404, entity: 4040, ..Default::default() },
            Some(Side::My),
        );
        bt.upsert_pet(
            PetRef { name: "炽心勇狮".into(), cluster: 3, entity: 30, ..Default::default() },
            Some(Side::Enemy),
        );
        bt.on_death_evidence(DeathEvidence {
            killer_id: 404,
            dead_id: 3,
            owner_id: Some(999),
            my_player_id: Some(my_pid),
            target_side: None,
            dead_type: 0,
            at_usec: 6_000,
        });
        let s = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        let deaths = s["deaths"].as_array().unwrap();
        assert_eq!(deaths.len(), 1);
        assert_eq!(deaths[0]["pet"], "炽心勇狮");
        assert_eq!(deaths[0]["side"], "enemy");
    }

    /// ADR-453 D1：两侧簇号撞号时，死亡必须按 owner 选中的侧取行（旧局海枝枝反例）。
    #[test]
    fn death_evidence_side_keyed_cluster_does_not_cross_sides() {
        let my_pid = 604_988_215u64;
        let mut bt = BattleTruth::new();
        bt.new_battle(1, &[], &[]);
        bt.upsert_pet(
            PetRef { name: "恶魔红钻".into(), cluster: 403, entity: 4030, ..Default::default() },
            Some(Side::My),
        );
        // 最坏情况：敌方同编号簇 403 也存在（历史合成/其它模式）。
        bt.upsert_pet(
            PetRef { name: "海枝枝".into(), cluster: 403, entity: 4031, ..Default::default() },
            Some(Side::Enemy),
        );
        bt.on_death_evidence(DeathEvidence {
            killer_id: 4,
            dead_id: 403,
            owner_id: Some(my_pid),
            my_player_id: Some(my_pid),
            target_side: None,
            dead_type: 0,
            at_usec: 7_000,
        });
        let s = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        let deaths = s["deaths"].as_array().unwrap();
        assert_eq!(deaths.len(), 1);
        assert_eq!(deaths[0]["pet"], "恶魔红钻");
        assert_eq!(deaths[0]["side"], "my");
        assert!(
            deaths.iter().all(|d| d["pet"] != "海枝枝"),
            "不得跨侧登记敌方海枝枝"
        );
    }

    /// 死亡清 active；et=13 换人接管。
    #[test]
    fn death_clears_active_then_switch_takes_over() {
        let mut bt = mk();
        bt.on_round_creatures(
            &[CreatureSnap { species: "迪莫".into(), entity: 101, on_field: true, ..Default::default() }],
            &[],
            1_000,
        );
        assert_eq!(bt.active_state(Side::My).pet, "迪莫");
        bt.on_death(1, "", 2_000);
        assert_eq!(bt.active_state(Side::My).pet, ""); // 清位
        bt.on_switch(1, 2, 3_000); // 迪莫→溯源钟
        let s = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        assert_eq!(s["active"]["my"]["pet"], "溯源钟");
        assert_eq!(s["active"]["my"]["source"], "switch");
    }

    /// 回合时间区间：turn_at 是晚到行归位主键（取代 3s/6s 窗口）。
    #[test]
    fn turn_intervals_key_late_rows() {
        let mut bt = mk();
        bt.on_turn(1, 1_000_000);
        bt.on_turn(2, 5_000_000);
        bt.on_turn(3, 9_000_000);
        assert_eq!(bt.turn_at(4_500_000), Some(1)); // R1 期内晚到
        assert_eq!(bt.turn_at(8_999_999), Some(2));
        assert_eq!(bt.turn_at(9_000_000), Some(3));
        assert_eq!(bt.turn_at(500_000), None); // 首回合前：未知（不猜）
        // 跳号留空回合：4/5 为零宽空区间；11.5ms 仍属 turn3 拥有的 [9,12)（6 于 12ms 观测）。
        bt.on_turn(6, 12_000_000);
        assert_eq!(bt.turn_at(11_500_000), Some(3));
        assert_eq!(bt.turn_at(12_000_000), Some(6));
        assert_eq!(bt.turn_at(13_000_000), Some(6));
    }

    /// 技能面一宠一本账：f12 最高权威；et35 残面(<4)不覆盖；f25 覆盖 dynamic。
    #[test]
    fn skill_face_single_ledger_priority() {
        let mut bt = mk();
        bt.upsert_face(Side::My, 1, "迪莫", vec![7060130, 7050360, 7030440, 7020840], "dynamic", true);
        bt.on_skill_bar(1, &[7060130, 7050360, 7030440, 7020840, 7080320]); // et35 5技
        bt.upsert_face(Side::My, 1, "迪莫", vec![7060130, 7050360, 7030440, 7020840], "f25", true); // f25 4技
        // et35 残面 <4：不覆盖。
        bt.on_skill_bar(1, &[7060130, 7050360]);
        let s = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        let faces = s["skillFaces"].as_array().unwrap();
        let f = faces.iter().find(|f| f["cluster"] == 1).unwrap();
        assert_eq!(f["source"], "f25"); // f25 覆盖了 et35/dynamic（高权威）
        assert_eq!(f["ids"].as_array().unwrap().len(), 4);
        assert_eq!(f["side"], "my", "ADR-454：快照面必须带侧");
    }

    /// ADR-454 D4：同名双宠两侧各一本账——按 `(side, cluster)` 查，永不串侧。
    #[test]
    fn skill_face_side_isolation_same_name() {
        let mut bt = mk();
        bt.upsert_face(Side::My, 1, "花衣蝶", vec![7700003, 7130330, 7130130, 7130320], "f12", true);
        bt.upsert_face(
            Side::Enemy,
            401,
            "花衣蝶",
            vec![7130110, 7130320, 7150150, 7150270],
            "f12",
            true,
        );
        assert_eq!(
            bt.skill_face(Side::My, 1).map(|f| f.ids.clone()),
            Some(vec![7700003, 7130330, 7130130, 7130320])
        );
        assert_eq!(
            bt.skill_face(Side::Enemy, 401).map(|f| f.ids.clone()),
            Some(vec![7130110, 7130320, 7150150, 7150270])
        );
        // 跨侧键查不到（不按名字回落）。
        assert!(bt.skill_face(Side::Enemy, 1).is_none());
        assert!(bt.skill_face(Side::My, 401).is_none());

        let s = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        let faces = s["skillFaces"].as_array().unwrap();
        assert_eq!(faces.len(), 2);
        assert_eq!(faces[0]["side"], "my");
        assert_eq!(faces[1]["side"], "enemy");
    }

    /// ADR-454 D4：该簇已唯一归属另一侧 ⇒ 写入点真拒绝（计数 + 留痕，不写面）。
    #[test]
    fn skill_face_cross_side_write_rejected() {
        let mut bt = mk(); // (My, 1) 已有迪莫
        bt.upsert_face(Side::Enemy, 1, "花衣蝶", vec![7000001, 7000002, 7000003, 7000004], "f12", true);
        assert!(bt.skill_face(Side::Enemy, 1).is_none());
        assert!(bt.skill_face(Side::My, 1).is_none() || bt.skill_face(Side::My, 1).unwrap().pet == "迪莫");
        assert_eq!(bt.face_side_rejects, 1);
        assert!(bt.conflicts.iter().any(|c| c.contains("face_cross_side_rejected")));
    }

    /// ADR-454 D4：池面无行时用「本局 playerId」对号；两侧都可解析，未知则跳过。
    #[test]
    fn skill_face_pool_side_from_player_id() {
        let mut bt = BattleTruth::new();
        bt.new_battle(1, &[], &[]);
        bt.set_my_player_id(Some(604_988_215));
        bt.on_skill_pools(&[
            PoolSnap { cluster: 3, player_id: 604_988_215, skill_ids: vec![], equipped: vec![7000001, 7000002, 7000003, 7000004] },
            PoolSnap { cluster: 5, player_id: 336_254_564, skill_ids: vec![], equipped: vec![7100001, 7100002, 7100003, 7100004] },
        ]);
        assert!(bt.skill_face(Side::My, 3).is_some());
        assert!(bt.skill_face(Side::Enemy, 5).is_some());
        // 无 playerId 且无行 ⇒ 不猜。
        bt.on_skill_pools(&[PoolSnap { cluster: 7, player_id: 0, skill_ids: vec![], equipped: vec![7000001, 7000002, 7000003, 7000004] }]);
        assert!(bt.skill_face(Side::My, 7).is_none() && bt.skill_face(Side::Enemy, 7).is_none());
    }

    /// ADR-454 D4：prior 侧别未知 ⇒ 跳过（prior 不制造新面）。
    #[test]
    fn skill_face_prior_unknown_side_skipped() {
        let mut bt = BattleTruth::new();
        bt.on_skill_prior(77, "迪莫", &[7000001, 7000002, 7000003, 7000004]);
        assert!(bt.skill_face(Side::My, 77).is_none() && bt.skill_face(Side::Enemy, 77).is_none());
        assert!(bt.conflicts.iter().any(|c| c.contains("face_side_unknown")));
    }

    /// ADR-452 S3：prior 只填空，observed 覆盖 prior；slots 逐槽带 provenance。
    #[test]
    fn skill_prior_never_overrides_observed() {
        let mut bt = mk();
        bt.on_skill_prior(1, "迪莫", &[7000001, 7000002, 7000003, 7000004]);
        let s1 = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        let f1 = s1["skillFaces"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["cluster"] == 1)
            .unwrap();
        assert_eq!(f1["source"], "prior");
        assert_eq!(f1["confirmed"], false);
        assert_eq!(f1["slots"].as_array().unwrap().len(), 4);

        // observed f25 覆盖 prior（且 slots 全标 f25/confirmed）。
        bt.on_skill_pools(&[PoolSnap {
            cluster: 1,
            player_id: 7,
            skill_ids: vec![],
            equipped: vec![7060130, 7050360, 7030440, 7020840],
        }]);
        let s2 = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        let f2 = s2["skillFaces"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["cluster"] == 1)
            .unwrap();
        assert_eq!(f2["source"], "f25");
        assert_eq!(f2["confirmed"], true);
        assert!(f2["slots"]
            .as_array()
            .unwrap()
            .iter()
            .all(|s| s["source"] == "f25" && s["confirmed"] == true));

        // prior 随后到达不得覆盖 observed。
        bt.on_skill_prior(1, "迪莫", &[7000005, 7000006, 7000007, 7000008]);
        let s3 = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        let f3 = s3["skillFaces"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["cluster"] == 1)
            .unwrap();
        assert_eq!(f3["source"], "f25", "prior 不得覆盖 observed");
        assert_eq!(f3["ids"][0], 7060130);
    }

    /// 视觉技能栏（L1-020 零权级，ADR-452 S1）：只记 `visionConflicts`，绝不写 active。
    #[test]
    fn vision_skill_bar_is_conflict_only() {
        // ① 协议在场证据存在 ⇒ 视觉只留冲突，不影响 active。
        let mut bt = mk();
        bt.on_round_creatures(
            &[CreatureSnap { species: "迪莫".into(), entity: 101, on_field: true, ..Default::default() }],
            &[],
            1_000,
        );
        bt.on_vision_skill_bar(Side::My, "溯源钟", 4, 4, 2_000);
        let s = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        assert_eq!(s["active"]["my"]["pet"], "迪莫", "协议 on_field 不受视觉影响");
        assert_eq!(s["active"]["my"]["source"], "on_field");

        // ② 协议缺席 ⇒ 视觉**不得**填补 active；只进 visionConflicts。
        let mut bt2 = mk();
        bt2.on_vision_skill_bar(Side::My, "溯源钟", 4, 4, 2_000);
        let s2 = serde_json::from_str::<serde_json::Value>(&bt2.snapshot_json()).unwrap();
        assert_eq!(
            s2["active"]["my"]["pet"].as_str().unwrap_or(""),
            "",
            "视觉零权级：协议缺席 = 未判定"
        );
        assert_eq!(s2["active"]["my"]["confirmed"], false);
        assert_eq!(s2["active"]["my"]["source"], "none");
        let conflicts = s2["visionConflicts"].as_array().unwrap();
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0]["field"], "active");
        assert_eq!(conflicts[0]["side"], "my");
        assert_eq!(conflicts[0]["proposed"], "溯源钟");

        // ③ <3/4：连冲突也不记（不制造噪声）。
        let mut bt3 = mk();
        bt3.on_vision_skill_bar(Side::My, "罗隐", 2, 4, 3_000);
        assert_eq!(bt3.active_state(Side::My).pet, "");
        let s3 = serde_json::from_str::<serde_json::Value>(&bt3.snapshot_json()).unwrap();
        assert!(s3["visionConflicts"].as_array().unwrap().is_empty());

        // ④ 协议证据在后到达 ⇒ 立即接管；视觉冲突记录保留供对账。
        let mut bt4 = mk();
        bt4.on_vision_skill_bar(Side::My, "罗隐", 4, 4, 1_000);
        bt4.on_round_creatures(
            &[CreatureSnap { species: "迪莫".into(), entity: 101, on_field: true, ..Default::default() }],
            &[],
            5_000,
        );
        assert_eq!(bt4.active_state(Side::My).pet, "迪莫");
        let s4 = serde_json::from_str::<serde_json::Value>(&bt4.snapshot_json()).unwrap();
        assert_eq!(s4["visionConflicts"].as_array().unwrap().len(), 1);
    }

    /// 通用视觉冲突入口：任意字段只留痕，不改任何字段。
    #[test]
    fn vision_conflict_never_writes_fields() {
        let mut bt = mk();
        bt.note_hp(Side::My, "迪莫", 425, 425);
        let before = bt.snapshot_json();
        bt.on_vision_conflict(Side::My, "hp", "999", "ocr", 9_000);
        bt.on_vision_conflict(Side::My, "fainted", "水灵", "banner", 9_001);
        let after = bt.snapshot_json();
        let b: serde_json::Value = serde_json::from_str(&before).unwrap();
        let a: serde_json::Value = serde_json::from_str(&after).unwrap();
        assert_eq!(b["hp"], a["hp"], "视觉不得改 HP");
        assert_eq!(b["deaths"], a["deaths"], "视觉不得改阵亡");
        assert_eq!(b["active"], a["active"], "视觉不得改出战");
        assert_eq!(a["visionConflicts"].as_array().unwrap().len(), 2);
    }

    /// ADR-452 S2-b：快照带 schemaVersion/inputHash/snapshotAtUsec；写入后 inputHash 必变。
    #[test]
    fn snapshot_version_hash_tracks_mutations() {
        let mut bt = mk();
        let s1: serde_json::Value =
            serde_json::from_str(&bt.snapshot_json_at(1_234_567)).unwrap();
        assert_eq!(s1["schemaVersion"], 4);
        assert_eq!(s1["snapshotAtUsec"], 1_234_567u64);
        let h1 = s1["inputHash"].as_str().unwrap_or("").to_string();
        assert!(h1.starts_with("e1-h"), "inputHash 应含 epoch/内容哈希: {h1}");
        let v1 = bt.version();

        bt.note_hp(Side::My, "迪莫", 300, 425);
        let s2: serde_json::Value = serde_json::from_str(&bt.snapshot_json()).unwrap();
        let h2 = s2["inputHash"].as_str().unwrap_or("").to_string();
        assert_ne!(h1, h2, "truth 写入后 inputHash 必须变化");
        assert!(bt.version() > v1, "version 单调递增");
        assert_eq!(s2["snapshotAtUsec"], 0, "无显式时刻 = 0（不伪造时钟）");
    }

    /// ADR-333 P2：逐回合事实投影——槽位按侧内 roster 序、HP 账、累计阵亡、在场位。
    ///
    /// 只读投影，不改账本（同一快照重复调用结果一致）。
    #[test]
    fn turn_fact_projects_slots_hp_and_cumulative_dead() {
        let mut bt = mk();
        // 0x131a 在场证据（on_field + enter_index）——`on_creatures` 只建 roster，不设在场位。
        bt.on_round_creatures(
            &[CreatureSnap {
                species: "迪莫".into(),
                entity: 101,
                on_field: true,
                enter_index: Some(1),
                ..Default::default()
            }],
            &[CreatureSnap {
                species: "水灵".into(),
                entity: 201,
                on_field: true,
                enter_index: Some(1),
                ..Default::default()
            }],
            1_000,
        );
        // 我方 2 号位阵亡（名兜底唯一命中）。
        bt.on_death(0, "溯源钟", 1_000);
        let fact = bt.turn_fact(7);
        assert_eq!(fact.turn, 7);
        assert_eq!(fact.my_on_field, Some(0), "迪莫 = 我方 roster 首现 ⇒ 0 号位");
        assert_eq!(fact.enemy_on_field, Some(0), "水灵 = 敌方 roster 首现 ⇒ 0 号位");
        assert!(
            fact.dead.contains(&(Side::My, 1)),
            "溯源钟是第 2 只 ⇒ 槽位 1，实际 {:?}",
            fact.dead
        );
        // HP 账只出 roster 内的行，槽位不越界。
        assert!(fact.hp.iter().all(|(_, slot, _)| *slot <= 5));
        // 只读：再取一次结果相同。
        assert_eq!(bt.turn_fact(7), fact);
        // 未确认在场 ⇒ None（不猜 0 号位）。
        let empty = BattleTruth::new().turn_fact(1);
        assert_eq!(empty.my_on_field, None);
        assert_eq!(empty.enemy_on_field, None);
        assert!(empty.hp.is_empty() && empty.dead.is_empty());
    }

    /// ADR-444 D1.2：部分 0x3bc（2 名）+ 0x1316 cluster/slot 提示 ⇒ 6 槽正确、未锚定进 unanchored。
    #[test]
    fn partial_starter_then_six_slot_anchor() {
        let mut bt = BattleTruth::new();
        bt.new_battle(1, &[], &["海豹船长".into(), "魔力猫".into()]);
        let enemy: Vec<CreatureSnap> = (0..6)
            .map(|i| CreatureSnap {
                species: format!("E{i}"),
                entity: 500 + i as u64,
                cluster_hint: 401 + i as u64,
                slot_hint: Some(i as u8),
                on_field: i == 2,
                ..Default::default()
            })
            .collect();
        bt.on_creatures(&[], &enemy);
        let rows = bt.slot_rows(Side::Enemy);
        for i in 0..6 {
            assert_eq!(rows[i].map(|p| p.name.as_str()), Some(format!("E{i}").as_str()), "槽{i}");
        }
        let active = bt.active_state(Side::Enemy);
        assert!(active.confirmed);
        assert_eq!(active.slot, Some(2));
        assert_eq!(active.pet, "E2");
        // 原始 2 名（未锚定）仍在 unanchored，不占主槽。
        let fact = bt.turn_fact(1);
        assert!(fact.unanchored.iter().any(|(s, n, _, _)| *s == Side::Enemy && n == "海豹船长"));
    }

    /// ADR-454 D2：`0x3bc` 6+6 后 `0x1316` 逐槽 → 双侧 6/6；entity 供 `0x131a` join。
    #[test]
    fn init_slots_anchor_all_six_slots() {
        let mut bt = BattleTruth::new();
        let my_names: Vec<String> = (0..6).map(|i| format!("A{i}")).collect();
        let enemy_names: Vec<String> = (0..6).map(|i| format!("B{i}")).collect();
        bt.new_battle(1, &my_names, &enemy_names);
        let my: Vec<SlotSnap> = (0..6)
            .map(|i| SlotSnap {
                slot: i as u8,
                pet_id: 401 + i as u64,
                entity: 900 + i as u64,
                name: format!("A{i}"),
                conf_id: 1000 + i as u64,
                base_conf_id: 2000 + i as u64,
            })
            .collect();
        let enemy: Vec<SlotSnap> = (0..6)
            .map(|i| SlotSnap {
                slot: i as u8,
                pet_id: 1 + i as u64,
                entity: 500 + i as u64,
                name: format!("B{i}"),
                conf_id: 3000 + i as u64,
                base_conf_id: 4000 + i as u64,
            })
            .collect();
        bt.on_init_slots(&my, &enemy);

        for side in [Side::My, Side::Enemy] {
            let rows = bt.slot_rows(side);
            for i in 0..6 {
                let row = rows[i].unwrap_or_else(|| panic!("{side:?} 槽{i} 未锚定"));
                let want = if side == Side::My { format!("A{i}") } else { format!("B{i}") };
                assert_eq!(row.name, want, "{side:?} 槽{i} 名字");
                assert_eq!(row.side, Some(side));
                assert_eq!(row.cluster, 0, "0x1316 不合成 cluster");
            }
        }
        // entity 作实例锚：0x131a 到达后按 entity join 回填 cluster，槽不变。
        bt.on_round_creatures(
            &[CreatureSnap {
                species: "A0".into(),
                entity: 900,
                cluster_hint: 401,
                slot_hint: Some(0),
                on_field: true,
                ..Default::default()
            }],
            &[],
            10,
        );
        let row = bt.slot_rows(Side::My)[0].expect("槽0");
        assert_eq!(row.cluster, 401, "按 entity join 回填真实簇");
        assert_eq!(row.slot, Some(0));
    }

    /// 没有 `0x3bc`（观战/断线）也能只靠 `0x1316` 建 6 槽（侧别来自帧侧块）。
    #[test]
    fn init_slots_alone_anchor_six_slots() {
        let mut bt = BattleTruth::new();
        let my: Vec<SlotSnap> = (0..6)
            .map(|i| SlotSnap {
                slot: i as u8,
                pet_id: 1 + i as u64,
                entity: 700 + i as u64,
                name: format!("M{i}"),
                conf_id: 0,
                base_conf_id: 0,
            })
            .collect();
        bt.on_init_slots(&my, &[]);
        let rows = bt.slot_rows(Side::My);
        for i in 0..6 {
            assert_eq!(rows[i].map(|p| p.name.as_str()), Some(format!("M{i}").as_str()));
        }
    }

    /// 越界槽（哨兵 6）如实拒绝，不饱和到 0；留痕进 conflicts。
    #[test]
    fn init_slots_out_of_range_is_rejected_with_conflict() {
        let mut bt = BattleTruth::new();
        bt.on_init_slots(
            &[SlotSnap { slot: 6, pet_id: 407, entity: 1, name: "X".into(), ..Default::default() }],
            &[],
        );
        assert!(bt.slot_rows(Side::My).iter().all(|r| r.is_none()));
        assert!(bt.conflicts.iter().any(|c| c.contains("init_slot_out_of_range")));
    }

    /// 两侧共用同一段基 = 键空间异常，必须留痕（段基不是侧别，不能靠段判侧）。
    #[test]
    fn init_slots_segment_collision_is_recorded() {
        let mut bt = BattleTruth::new();
        let my = vec![SlotSnap { slot: 0, pet_id: 1, entity: 1, name: "A".into(), ..Default::default() }];
        let enemy = vec![SlotSnap { slot: 0, pet_id: 2, entity: 2, name: "B".into(), ..Default::default() }];
        bt.on_init_slots(&my, &enemy);
        assert!(bt
            .conflicts
            .iter()
            .any(|c| c.contains("init_slot_segment_collision")));
    }

    /// 宿主审计口：`note_conflict` 的留痕必须出现在快照 `conflicts`（机判可读）。
    #[test]
    fn note_conflict_surfaces_in_snapshot() {
        let mut bt = BattleTruth::new();
        bt.note_conflict("starter_slot_form_mismatch slot=2".into());
        let snap: serde_json::Value = serde_json::from_str(&bt.snapshot_json()).expect("snapshot json");
        let conflicts = snap["conflicts"].as_array().expect("conflicts array");
        assert!(conflicts
            .iter()
            .any(|v| v.as_str().unwrap_or("").contains("starter_slot_form_mismatch")));
    }

    /// ADR-454 D9：`sideAudit` 随快照透出（身份来源/槽锚/同名碰撞/跨侧拒绝）。
    #[test]
    fn side_audit_reports_sources_and_same_name_collisions() {
        let mut bt = BattleTruth::new();
        let my_names: Vec<String> = ["花衣蝶", "A1", "A2", "A3", "A4", "A5"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let enemy_names: Vec<String> = ["花衣蝶", "B1", "B2", "B3", "B4", "B5"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        bt.new_battle(1, &my_names, &enemy_names);
        let my: Vec<SlotSnap> = (0..6)
            .map(|i| SlotSnap {
                slot: i as u8,
                pet_id: 401 + i as u64,
                entity: 900 + i as u64,
                name: my_names[i].clone(),
                conf_id: 300_000 + i as u64,
                base_conf_id: 0,
            })
            .collect();
        let enemy: Vec<SlotSnap> = (0..6)
            .map(|i| SlotSnap {
                slot: i as u8,
                pet_id: 1 + i as u64,
                entity: 500 + i as u64,
                name: enemy_names[i].clone(),
                conf_id: 400_000 + i as u64,
                base_conf_id: 0,
            })
            .collect();
        bt.on_init_slots(&my, &enemy);
        bt.set_identity(Some(604_988_215), Some("explicit_1316"));

        let s = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        let audit = &s["sideAudit"];
        assert_eq!(audit["myPlayerId"], 604_988_215u64);
        assert_eq!(audit["sideSource"], "explicit_1316");
        assert_eq!(audit["mySlots"], 6);
        assert_eq!(audit["enemySlots"], 6);
        assert_eq!(audit["myUnanchored"], 0);
        assert_eq!(audit["enemyUnanchored"], 0);
        let same = audit["sameName"].as_array().unwrap();
        assert_eq!(same.len(), 1);
        assert_eq!(same[0]["name"], "花衣蝶");
        assert_eq!(same[0]["mySlot"], 0);
        assert_eq!(same[0]["enemySlot"], 0);
        // 行级来源：init 锚定的行必须带 sideSource。
        let row = bt.slot_rows(Side::My)[0].expect("槽0");
        assert_eq!(row.side_source, Some("init"));
    }

    /// ADR-444 D1.1：同 baseSpecies 两个不同 entity 不得合并；锚冲突不迁移。
    #[test]
    fn same_species_distinct_entities_are_not_merged() {        let mut bt = BattleTruth::new();
        bt.new_battle(1, &[], &[]);
        bt.upsert_pet(
            PetRef { name: "火神".into(), cluster: 401, entity: 101, slot_hint: Some(0), ..Default::default() },
            Some(Side::Enemy),
        );
        bt.upsert_pet(
            PetRef { name: "火神".into(), cluster: 402, entity: 102, slot_hint: Some(1), ..Default::default() },
            Some(Side::Enemy),
        );
        let rows = bt.slot_rows(Side::Enemy);
        assert_eq!(rows[0].map(|p| p.entity), Some(101));
        assert_eq!(rows[1].map(|p| p.entity), Some(102));
        // 两个不同 entity 已各占一行，不被 name 合并。
        assert_eq!(bt.pets.iter().filter(|p| p.name == "火神").count(), 2);
    }

    /// ADR-444 D1.1：0x132c 昵称→物种名首绑只更新一行（slot_hint 空锚行），不新增第二行。
    #[test]
    fn nickname_to_species_first_bind_updates_one_row() {
        let mut bt = BattleTruth::new();
        bt.new_battle(1, &[], &["小海豹".into()]);
        bt.upsert_pet(
            PetRef {
                name: "海豹船长".into(),
                cluster: 401,
                entity: 201,
                slot_hint: Some(0),
                aliases: vec!["小海豹".into()],
                ..Default::default()
            },
            Some(Side::Enemy),
        );
        assert_eq!(bt.pets.iter().filter(|p| p.side == Some(Side::Enemy)).count(), 1);
        assert_eq!(bt.slot_rows(Side::Enemy)[0].map(|p| p.name.as_str()), Some("海豹船长"));
    }

    /// ADR-444 D1.4：entity/cluster 冲突不选边；沿用 last_confirmed 槽且 confirmed=false。
    #[test]
    fn active_identity_conflict_falls_back_to_last_confirmed() {
        let mut bt = BattleTruth::new();
        // 两行：A(cluster1/entity101) 与 B(cluster2/entity102)。
        bt.upsert_pet(
            PetRef { name: "A".into(), cluster: 1, entity: 101, slot_hint: Some(0), ..Default::default() },
            Some(Side::My),
        );
        bt.upsert_pet(
            PetRef { name: "B".into(), cluster: 2, entity: 102, slot_hint: Some(1), ..Default::default() },
            Some(Side::My),
        );
        // 先确认 A 出战。
        bt.on_creatures(&[CreatureSnap { species: "A".into(), entity: 101, cluster_hint: 1, slot_hint: Some(0), on_field: true, ..Default::default() }], &[]);
        assert_eq!(bt.active_state(Side::My).slot, Some(0));
        // 冲突证据：cluster 指向 A、entity 指向 B。
        bt.on_round_creatures(
            &[CreatureSnap { species: "A".into(), entity: 102, cluster_hint: 1, slot_hint: Some(0), on_field: true, ..Default::default() }],
            &[],
            10,
        );
        let st = bt.active_state(Side::My);
        assert!(!st.confirmed, "冲突必须 unconfirmed");
        assert_eq!(st.slot, Some(0), "沿用 last_confirmed 槽");
        assert_eq!(st.reason, Some("identity_conflict"));
    }
}
