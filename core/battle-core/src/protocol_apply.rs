//! 协议真值应用核心（**ADR-329 阶段 1a**）。
//!
//! ## 这个模块解决什么
//!
//! 引擎侧的「协议真值 → `BattleState`」逻辑此前有**两份分叉实现**
//! （`ffi::battle_session` 2735 行 / `wasm::battle_session` 3505 行，
//! 相对差异 +2662/−1892），闸 1 的引擎比对无法复用其中任何一份而不造第三份真相。
//!
//! 本模块只承接其中的 **A 桶（真值核心）**：回合 / 在场 / HP / 阵亡 / 技能面。
//! B 桶（敌方预测、伤害预览、建议、AI 交互）与 C 桶（日志、上传、特征编码）
//! **不属于这里**，继续留在各端（ADR-329 §2.1）。
//!
//! ## 设计约束
//!
//! - **无全局状态**：session 是显式值，调用方持有；
//! - **无 IO**：不读文件、不写日志、不碰网络；
//! - **写入口枚举化**：只有 [`ProtocolSession::start`] 与 [`ProtocolSession::apply_turn`]
//!   能改状态；其余全是只读查询；
//! - **幂等**：同一回合、同一内容的 `TurnFacts` 重复应用 ⇒ `DuplicateFrame` 跳过，状态不变
//!   （采集端每批都会重解历史帧，不去重会重复计数）；
//! - **如实缺口**：未观测的槽位/技能面返回 [`Truth::Unknown`] + 原因，不用默认值冒充。
//!
//! ## 当前实现边界
//!
//! - **线形真值写入（1b，本文件下半部）**：`TruthFrame` / `apply_truth_frame` 是
//!   「协议/前端已解析的行真值 → `BattleState`」的**单一实现**，FFI 与 WASM 都调它；
//!   语义与 FFI 侧历史实现逐条等价（槽位 1-based、占位跳过、阵亡按特性扣命并计账、
//!   hp/hpMax/energy/level/name 写入、胜负三态回正、出战位切格守卫）。
//! - 1a 的 `ProtocolSession`（静态初始化 + 逐回合事实应用 + 六域快照）保留给闸 1；
//!   它**不驱动引擎推进**，只保证可信状态可被构造与比较；
//! - `energy` / 特性 / buff 不在六域内，六域模型不建模（避免在核心复制规则数值——L1-018）；
//! - 不解析协议字节：入参是**已解析的事实**，解析仍由 `protocol-wire` 负责。

use std::collections::BTreeMap;

use crate::calibration::StatStageStash;
use crate::models::battle_state::{BattleSide, BattleState};
use crate::models::battle_pet_spec::BattlePetSpec;
use crate::models::battle_team_spec::BattleTeamSpec;
use crate::models::pet_battle_state::PetBattleState;

/// 快照 schema 标识（跨端/跨工具契约；改语义需升版本）。
pub const SCHEMA: &str = "protocol_apply/v1";

/// 对局侧别。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Side {
    My,
    Enemy,
}

impl Side {
    fn index(self) -> usize {
        match self {
            Side::My => 0,
            Side::Enemy => 1,
        }
    }
}

/// 一行精灵真值（来自协议，不是推断）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PetTruth {
    /// 展示名（协议给的形态名；空 = 身份未确定）。
    pub name: String,
    /// 形态稳定 id（`form_uid`；None = 未知，不猜）。
    pub form_uid: Option<String>,
    /// 最大生命（协议 hpMax）。
    pub max_hp: i32,
    /// 携带技能名（空 = 技能面未观测）。
    pub skills: Vec<String>,
}

/// 开局静态真值。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ProtocolInit {
    pub my: Vec<PetTruth>,
    pub enemy: Vec<PetTruth>,
    /// 开局在场槽（0-based；None = 未观测）。
    pub my_on_field: Option<usize>,
    pub enemy_on_field: Option<usize>,
}

/// 一回合观测到的事实（缺的字段就是没观测到，不是 0）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TurnFacts {
    /// 回合号；<= 0 视为未观测。
    pub turn: i32,
    pub my_on_field: Option<usize>,
    pub enemy_on_field: Option<usize>,
    /// 本回合观测到的 HP（槽位 → 当前值）。
    pub hp: Vec<(Side, usize, i32)>,
    /// 本回合观测到的阵亡槽位。
    pub deaths: Vec<(Side, usize)>,
}

/// 跳过原因（**逐条如实上报**，供闸 1 判 A 类不变量）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SkipReason {
    /// 回合号回退：会话被判重开，后续归属全错。
    TurnRegressed { from: i32, to: i32 },
    /// 同一回合同一内容被重复应用（采集端重解历史帧的常态）。
    DuplicateFrame { turn: i32 },
    /// 槽位越界（协议给了超出现有队伍的索引）。
    SlotOutOfRange { side: Side, slot: usize },
}

/// 实际写入的字段。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Applied {
    Turn(i32),
    OnField { side: Side, slot: usize },
    Hp { side: Side, slot: usize, hp: i32 },
    Death { side: Side, slot: usize },
}

/// 单次应用的收据。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ApplyReceipt {
    pub applied: Vec<Applied>,
    pub skipped: Vec<SkipReason>,
}

impl ApplyReceipt {
    /// 什么都没写（全部跳过）。
    pub fn is_noop(&self) -> bool {
        self.applied.is_empty()
    }
}

/// 三态真值：已知 / 未知（带原因）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Truth<T> {
    Known(T),
    Unknown(&'static str),
}

impl<T> Truth<T> {
    pub fn known(&self) -> Option<&T> {
        match self {
            Truth::Known(v) => Some(v),
            Truth::Unknown(_) => None,
        }
    }

    pub fn reason(&self) -> Option<&'static str> {
        match self {
            Truth::Known(_) => None,
            Truth::Unknown(r) => Some(r),
        }
    }
}

/// 一行 HP 真值。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HpTruth {
    pub side: Side,
    pub slot: usize,
    pub hp: i32,
    pub hp_max: i32,
}

/// 技能面真值。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SkillFaceTruth {
    /// 该槽已观测到携带技能。
    Known { side: Side, slot: usize, skills: Vec<String> },
    /// 未观测到（协议不给 / 该槽尚未出现）。
    Unknown(&'static str),
}

/// 六域快照（闸 1 的比对输入）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TruthSnapshot {
    pub turn: Truth<i32>,
    pub my_on_field: Truth<usize>,
    pub enemy_on_field: Truth<usize>,
    /// 观测到的 HP 行（按侧别/槽位升序）。
    pub hp: Vec<HpTruth>,
    /// 已确认阵亡的槽位（按侧别/槽位升序）。
    pub deaths: Vec<(Side, usize)>,
    /// 每个槽位的技能面（未观测的给 Unknown）。
    pub skill_face: Vec<SkillFaceTruth>,
}

impl TruthSnapshot {
    /// 机读快照（闸 1 报告 / 离线比对；键名稳定，改语义需升 [`SCHEMA`]）。
    pub fn to_json(&self) -> serde_json::Value {
        fn truth<T: serde::Serialize>(t: &Truth<T>) -> serde_json::Value {
            match t {
                Truth::Known(v) => serde_json::json!({ "status": "known", "value": v }),
                Truth::Unknown(reason) => {
                    serde_json::json!({ "status": "unknown", "reason": reason })
                }
            }
        }
        let side_str = |s: Side| match s {
            Side::My => "my",
            Side::Enemy => "enemy",
        };
        serde_json::json!({
            "schema": SCHEMA,
            "turn": truth(&self.turn),
            "myOnField": truth(&self.my_on_field),
            "enemyOnField": truth(&self.enemy_on_field),
            "hp": self.hp.iter().map(|h| serde_json::json!({
                "side": side_str(h.side),
                "slot": h.slot,
                "hp": h.hp,
                "hpMax": h.hp_max,
            })).collect::<Vec<_>>(),
            "deaths": self.deaths.iter().map(|(s, slot)| serde_json::json!({
                "side": side_str(*s),
                "slot": slot,
            })).collect::<Vec<_>>(),
            "skillFace": self.skill_face.iter().map(|f| match f {
                SkillFaceTruth::Known { side, slot, skills } => serde_json::json!({
                    "status": "known",
                    "side": side_str(*side),
                    "slot": slot,
                    "skills": skills,
                }),
                SkillFaceTruth::Unknown(reason) => serde_json::json!({
                    "status": "unknown",
                    "reason": reason,
                }),
            }).collect::<Vec<_>>(),
        })
    }
}

/// 六域快照的**单一构造**（`ProtocolSession` 与闸 1 离线入口共用）。
///
/// `my_index` = 我方在 `state.sides` 中的下标（0 或 1）——协议载荷的 `myIndex` 可能为 1，
/// 「My/Enemy」的标签必须由它决定，不能默认 sides[0] 就是我方。
///
/// `deaths` 由调用方给：会话用「逐回合累计」（幂等去重），直接读引擎状态时用
/// [`deaths_from_state`]（`pet.fainted` 即权威阵亡位）。
fn build_snapshot(state: &BattleState, my_index: usize, deaths: &[(Side, usize)]) -> TruthSnapshot {
    let my_index = my_index.min(1);
    let turn = if state.turn > 0 {
        Truth::Known(state.turn)
    } else {
        Truth::Unknown("turn_unavailable")
    };
    let pairs = [(Side::My, my_index), (Side::Enemy, 1 - my_index)];

    let mut hp = Vec::new();
    let mut skill_face = Vec::new();
    for (side, idx) in pairs {
        let Some(sd) = state.sides.get(idx) else { continue };
        for (slot, pet) in sd.pets.iter().enumerate() {
            if pet.max_hp > 0 {
                hp.push(HpTruth {
                    side,
                    slot,
                    hp: pet.current_hp,
                    hp_max: pet.max_hp,
                });
            }
            if pet.spec.skills.is_empty() {
                skill_face.push(SkillFaceTruth::Unknown("skill_face_unavailable"));
            } else {
                skill_face.push(SkillFaceTruth::Known {
                    side,
                    slot,
                    skills: pet.spec.skills.iter().map(|s| s.name.clone()).collect(),
                });
            }
        }
    }

    let on_field = |side: Side, idx: usize| {
        state
            .sides
            .get(idx)
            .map(|sd| on_field_truth(sd, side))
            .unwrap_or(Truth::Unknown("side_absent"))
    };

    TruthSnapshot {
        turn,
        my_on_field: on_field(Side::My, my_index),
        enemy_on_field: on_field(Side::Enemy, 1 - my_index),
        hp,
        deaths: deaths.to_vec(),
        skill_face,
    }
}

/// 引擎状态 → 六域快照（阵亡域取 `pet.fainted`）。`my_index` = 我方在 `sides` 的下标。
pub fn snapshot_of_state(state: &BattleState, my_index: usize) -> TruthSnapshot {
    build_snapshot(state, my_index, &deaths_from_state(state, my_index))
}

/// 从 `BattleState` 取阵亡槽位（`pet.fainted` 为引擎权威阵亡位）。
pub fn deaths_from_state(state: &BattleState, my_index: usize) -> Vec<(Side, usize)> {
    let my_index = my_index.min(1);
    let mut out = Vec::new();
    for (side, idx) in [(Side::My, my_index), (Side::Enemy, 1 - my_index)] {
        let Some(sd) = state.sides.get(idx) else { continue };
        for (slot, pet) in sd.pets.iter().enumerate() {
            if pet.fainted {
                out.push((side, slot));
            }
        }
    }
    out.sort();
    out
}

/// 闸 1 语料入口：**首帧即静态名单**（行数 = 槽数；`hpMax` 为初始 HP）。
///
/// 行按 `slot` 排序后建侧（无 `slot` 的行排末尾，保持出现顺序）；`activeSlots` 作为开局在场位。
pub fn init_state_from_frame(frame: &TruthFrame) -> BattleState {
    let truths = |rows: &[TruthRow]| -> (Vec<PetTruth>, Option<usize>) {
        let mut sorted: Vec<&TruthRow> = rows.iter().collect();
        sorted.sort_by_key(|r| r.slot.unwrap_or(usize::MAX));
        (
            sorted
                .iter()
                .map(|r| PetTruth {
                    name: r.name.clone().unwrap_or_default(),
                    form_uid: None,
                    max_hp: r.hp_max.unwrap_or(0),
                    skills: Vec::new(),
                })
                .collect(),
            None,
        )
    };
    let (my, _) = truths(&frame.my);
    let (enemy, _) = truths(&frame.enemy);
    let my_on_field = frame.my_active.map(|s| s - 1).filter(|i| *i < my.len());
    let enemy_on_field = frame
        .enemy_active
        .map(|s| s - 1)
        .filter(|i| *i < enemy.len());
    // `myIndex` 决定我方落在 sides 的哪一格（协议载荷可能以 1 表示我方）。
    let my_side = build_side(0, &my, my_on_field);
    let enemy_side = build_side(1, &enemy, enemy_on_field);
    let mut state = BattleState::default();
    state.sides = if frame.my_index.min(1) == 0 {
        vec![my_side, enemy_side]
    } else {
        vec![enemy_side, my_side]
    };
    state
}

/// 协议真值会话：显式持有 `BattleState`，无全局、无 IO。
#[derive(Debug, Clone)]
pub struct ProtocolSession {
    state: BattleState,
    /// 已应用过的回合号（-1 = 尚未应用）。
    last_turn: i32,
    /// 上一帧事实摘要（幂等判定用）。
    last_digest: Option<u64>,
    /// 已确认阵亡的槽位。
    deaths: Vec<(Side, usize)>,
}

impl ProtocolSession {
    /// 以静态真值开一局。
    ///
    /// `init` 里没有的槽位不会凭空补占位——**缺就是缺**，在快照里表现为 Unknown。
    pub fn start(init: &ProtocolInit) -> (Self, ApplyReceipt) {
        let my = build_side(0, &init.my, init.my_on_field);
        let enemy = build_side(1, &init.enemy, init.enemy_on_field);
        let mut state = BattleState::default();
        state.sides = vec![my, enemy];
        let mut receipt = ApplyReceipt::default();
        if let Some(slot) = init.my_on_field {
            receipt.applied.push(Applied::OnField { side: Side::My, slot });
        }
        if let Some(slot) = init.enemy_on_field {
            receipt.applied.push(Applied::OnField { side: Side::Enemy, slot });
        }
        (
            Self {
                state,
                last_turn: -1,
                last_digest: None,
                deaths: Vec::new(),
            },
            receipt,
        )
    }

    /// 应用一回合观测。返回本条事实真正写入了什么、跳过了什么。
    pub fn apply_turn(&mut self, facts: &TurnFacts) -> ApplyReceipt {
        let mut receipt = ApplyReceipt::default();
        let digest = digest_of(facts);
        if self.last_digest == Some(digest) {
            receipt.skipped.push(SkipReason::DuplicateFrame { turn: facts.turn });
            return receipt;
        }

        // 回合号：允许相等（同一回合的补充观测），不允许回退。
        if facts.turn > 0 {
            if facts.turn < self.last_turn {
                receipt.skipped.push(SkipReason::TurnRegressed {
                    from: self.last_turn,
                    to: facts.turn,
                });
                return receipt;
            }
            if facts.turn > self.last_turn {
                self.state.turn = facts.turn;
                self.state.natural_round = facts.turn;
                self.last_turn = facts.turn;
                receipt.applied.push(Applied::Turn(facts.turn));
            }
        }

        for (side, slot) in [(Side::My, facts.my_on_field), (Side::Enemy, facts.enemy_on_field)] {
            if let Some(slot) = slot {
                if self.side(side).pets.get(slot).is_some() {
                    self.side_mut(side).current_idx = slot;
                    receipt.applied.push(Applied::OnField { side, slot });
                } else {
                    receipt.skipped.push(SkipReason::SlotOutOfRange { side, slot });
                }
            }
        }

        for &(side, slot, hp) in &facts.hp {
            match self.side_mut(side).pets.get_mut(slot) {
                Some(pet) => {
                    pet.current_hp = hp;
                    if hp <= 0 && !self.deaths.contains(&(side, slot)) {
                        self.deaths.push((side, slot));
                        self.deaths.sort();
                        receipt.applied.push(Applied::Death { side, slot });
                    }
                    receipt.applied.push(Applied::Hp { side, slot, hp });
                }
                None => receipt.skipped.push(SkipReason::SlotOutOfRange { side, slot }),
            }
        }

        for &(side, slot) in &facts.deaths {
            if self.side(side).pets.get(slot).is_none() {
                receipt.skipped.push(SkipReason::SlotOutOfRange { side, slot });
                continue;
            }
            if !self.deaths.contains(&(side, slot)) {
                self.deaths.push((side, slot));
                self.deaths.sort();
                receipt.applied.push(Applied::Death { side, slot });
            }
        }

        self.last_digest = Some(digest);
        receipt
    }

    /// 只读状态（引擎比对与 UI 共用同一份）。
    pub fn state(&self) -> &BattleState {
        &self.state
    }

    /// 六域快照。未观测项一律 `Unknown(reason)`，**不用默认值冒充**。
    ///
    /// 会话以 `[my, enemy]` 建侧（见 [`ProtocolSession::start`]）⇒ `my_index = 0`。
    pub fn truth_snapshot(&self) -> TruthSnapshot {
        build_snapshot(&self.state, 0, &self.deaths)
    }

    fn side(&self, side: Side) -> &BattleSide {
        &self.state.sides[side.index()]
    }

    fn side_mut(&mut self, side: Side) -> &mut BattleSide {
        &mut self.state.sides[side.index()]
    }
}

/// 在场真值：当前索引存在且该槽有精灵 ⇒ Known，否则 Unknown。
fn on_field_truth(side: &BattleSide, _side: Side) -> Truth<usize> {
    let idx = side.current_idx;
    if side.pets.get(idx).is_some() {
        Truth::Known(idx)
    } else {
        Truth::Unknown("active_unconfirmed")
    }
}

/// 把一行真值构造成 `PetBattleState`。缺的字段保持默认并靠快照如实暴露。
fn build_side(_index: usize, pets: &[PetTruth], on_field: Option<usize>) -> BattleSide {
    let mut built: Vec<PetBattleState> = pets
        .iter()
        .enumerate()
        .map(|(i, p)| PetBattleState {
            spec: BattlePetSpec {
                id: format!("slot{i}"),
                form_uid: p.form_uid.clone(),
                name: p.name.clone(),
                skills: p
                    .skills
                    .iter()
                    .map(|name| crate::models::battle_skill_spec::BattleSkillSpec {
                        name: name.clone(),
                        ..Default::default()
                    })
                    .collect(),
                ..Default::default()
            },
            instance_id: i as i32,
            max_hp: p.max_hp,
            current_hp: p.max_hp,
            ..Default::default()
        })
        .collect();
    built.sort_by_key(|p| p.instance_id);

    let current_idx = match on_field {
        Some(i) if i < built.len() => i,
        _ => 0,
    };
    BattleSide {
        team_spec: BattleTeamSpec {
            player_id: String::new(),
            player_name: String::new(),
            pets: built.iter().map(|p| p.spec.clone()).collect(),
            resonance_magic: None,
        },
        pets: built,
        current_idx,
        lives: 4,
        ..Default::default()
    }
}

/// 帧内容摘要（幂等键）：回合 + 在场 + HP + 阵亡，与顺序无关。
fn digest_of(facts: &TurnFacts) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    facts.turn.hash(&mut hasher);
    facts.my_on_field.hash(&mut hasher);
    facts.enemy_on_field.hash(&mut hasher);
    let mut hp: BTreeMap<(u8, usize), i32> = BTreeMap::new();
    for &(side, slot, v) in &facts.hp {
        hp.insert((side.index() as u8, slot), v);
    }
    for (k, v) in hp {
        k.hash(&mut hasher);
        v.hash(&mut hasher);
    }
    let mut deaths: Vec<(u8, usize)> = facts
        .deaths
        .iter()
        .map(|&(s, slot)| (s.index() as u8, slot))
        .collect();
    deaths.sort();
    deaths.hash(&mut hasher);
    hasher.finish()
}

// ══════════════════════════════════════════════════════════════════════════════
// 线形真值写入（ADR-329 · 1b）：协议行 → `BattleState` 的单一实现
// ══════════════════════════════════════════════════════════════════════════════
//
// 这段代码**整体搬迁自** `core/ffi/src/lib.rs :: battle_session::apply_protocol_truth_in`
// （ADR-329 §2.1 A 桶）。搬迁时保持语义逐条不变，只把「读 JSON」与「写状态」分开：
// 边界层仍可自己解析/预算，核心负责判定与写入。wasm 侧同名字段（hp/hpMax/energy/
// level/fainted 与胜负回正）后续按同一函数接入；wasm 独有的改名台账/实体锚/印记/
// 吸血/效果映射属 B/C 桶，继续留在 wasm（ADR-329 §1c 登记差异表）。

/// 协议 `SkillState` 枚举（来源：官方 transport schema `.Next.SkillState`）：
/// 1=READY / 2=IN_CD / 8=LACK_ENERGY 等。本模块只消费 READY / IN_CD 两态做冷却重锚；
/// 其余状态不推断冷却（保留引擎既有值，避免把能量不足/禁用误当可释放）。
pub const SKILL_STATE_READY: i32 = 1;
pub const SKILL_STATE_IN_CD: i32 = 2;

/// 单条技能回合态观测（协议动态技能栏 f2/f28 + 技能 id/name 解析结果）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TruthSkillRuntimeSkill {
    /// 引擎技能名（由边界层用图鉴/别名名单点解析；缺省 = 未解析，不猜）。
    pub name: Option<String>,
    /// 协议技能 id（留痕/诊断；不参与引擎匹配）。
    pub skill_id: Option<u64>,
    /// 协议 `SkillState`（1=READY / 2=IN_CD / …）；缺省 = 未观测该字段。
    pub state: Option<i32>,
    /// 协议 `cd_round` 原值（**当前只留痕，不消费**：语义/回合口径未经取证，禁止当
    /// 剩余回合数写入引擎——L1-019）。
    pub cd_round: Option<i32>,
}

/// 一行真值里的技能回合态观测（冷却可用性 + 蓄力技能）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TruthSkillRuntime {
    /// 该行带技能回合态观测（哪怕列表为空/未蓄力）。
    pub observed: bool,
    /// `state.f35 charging_skill_id`：`Some(0)` = 已观测未蓄力；`Some(id)` = 蓄力中；
    /// `None` = 字段未观测（不猜）。
    pub charging_skill_id: Option<u64>,
    /// 蓄力技能名（由边界层按 id 解析；`None` = 未解析/未蓄力）。
    pub charging_skill_name: Option<String>,
    /// 动态技能栏条目（冷却可用性观测）。
    pub skills: Vec<TruthSkillRuntimeSkill>,
}

/// 一次真值注入对某宠技能回合态（冷却/蓄力）的覆盖标记（ADR-459 P2-1）。
///
/// - `observed=false`：最近一次对该宠的真值注入未带技能回合态（旧壳/协议缺口）；
///   军师在引擎存在冷却/蓄力时须返回 `state_incomplete`（禁止用回合号追平冒充补齐）。
/// - `cooldown_missing` / `charging_missing`：观测到了但存在无法映射/缺失字段；
///   同样按该决策点降级，直到后续真值真正覆盖。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SkillRuntimeTruth {
    pub observed: bool,
    pub cooldown_missing: bool,
    pub charging_missing: bool,
}

/// 会话级技能回合态覆盖表：`[side] → pet_idx → 状态`（不写入规则态/序列化快照）。
pub type RuntimeTruthTable = [std::collections::BTreeMap<usize, SkillRuntimeTruth>; 2];

/// 一行协议真值（已解析；字段 `None` = 该键未观测，**不是 0**）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TruthRow {
    /// 名单槽位（**1-based**，协议口径；`None`/0 = 未给槽位）。
    pub slot: Option<usize>,
    /// 行下标（**0-based**，前端播种的槽位映射；wasm 侧与 `slotMaps` 同源）。
    pub index: Option<usize>,
    /// 协议实例 id（ADR-178 身份键；`None` = 该帧未带实体锚）。
    pub entity_id: Option<u64>,
    /// 展示名；空 = 未观测。
    pub name: Option<String>,
    pub hp: Option<i32>,
    pub hp_max: Option<i32>,
    pub energy: Option<i32>,
    /// 当前有效等级（ADR-338 `0x131a state.f91`）；`Some(<=0)` 视为未观测。
    pub level: Option<i32>,
    pub fainted: Option<bool>,
    /// 特性名（协议 `traitName`；`None` = 本行未观测）。
    pub trait_name: Option<String>,
    /// 行级协议效果账（ADR-429 批 2；空 = 本行无效果观测）。键名与 wasm 现行契约一致
    /// （`effects: [{id, stacks, name}]`）。
    pub effects: Vec<crate::protocol_effects::ProtocolEffect>,
    /// ADR-459 P2-1：技能回合态真值（冷却可用性 + 蓄力）。缺省 = 未观测（旧载荷兼容）。
    pub skill_runtime: TruthSkillRuntime,
}

/// 一帧真值（两侧行 + 出战位）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TruthFrame {
    /// 我方在 `state.sides` 中的下标（0 或 1；另一侧视为敌方）。
    pub my_index: usize,
    /// 回合号（可选；**当前 ffi/wasm 载荷不带此键**，闸 1 语料可显式提供）。
    /// 只允许**前进**（`> state.turn` 才写），回退不覆盖——与 1a 会话口径一致。
    pub turn: Option<i32>,
    pub my: Vec<TruthRow>,
    pub enemy: Vec<TruthRow>,
    /// 出战位（**1-based** 名单槽）；`None` = 本帧未观测。
    pub my_active: Option<usize>,
    pub enemy_active: Option<usize>,
    /// 顶层天气真值（ADR-429 批 2）：`(weather_key, expireRound)`。键 =
    /// `protocol_wire::buff_state::weather_key` 产物（`none|rain|snow|sandstorm|thunder`）；
    /// 未建模键由 [`crate::protocol_effects::apply_weather_truth`] 拒写（不猜）。
    pub weather: Option<(String, Option<i64>)>,
}

impl TruthFrame {
    /// 从边界层 JSON 解析（键名与历史 ffi/wasm 契约一致；缺键 = 未观测）。
    pub fn from_json(v: &serde_json::Value) -> Self {
        let my_index = v
            .get("myIndex")
            .and_then(|x| x.as_u64())
            .unwrap_or(0)
            .min(1) as usize;
        let rows = |key: &str| -> Vec<TruthRow> {
            v.get("sides")
                .and_then(|s| s.get(key))
                .and_then(|x| x.as_array())
                .map(|arr| arr.iter().map(TruthRow::from_json).collect())
                .unwrap_or_default()
        };
        let active = |key: &str| -> Option<usize> {
            v.get("activeSlots")
                .and_then(|s| s.get(key))
                .and_then(|x| x.as_u64())
                .filter(|&s| s > 0)
                .map(|s| s as usize)
        };
        Self {
            my_index,
            turn: v.get("turn").and_then(|x| x.as_i64()).map(|t| t as i32).filter(|&t| t > 0),
            my: rows("my"),
            enemy: rows("enemy"),
            my_active: active("my"),
            enemy_active: active("enemy"),
            weather: v.get("weather").and_then(|w| {
                let key = w.get("key").and_then(|x| x.as_str())?.to_string();
                let expire = w.get("expireRound").and_then(|x| x.as_i64());
                Some((key, expire))
            }),
        }
    }
}

impl TruthRow {
    /// 从边界层 JSON 行解析（键名与历史 ffi/wasm 契约一致；缺键 = 未观测）。
    pub fn from_json(row: &serde_json::Value) -> Self {
        let i32_of = |k: &str| row.get(k).and_then(|x| x.as_i64()).map(|v| v as i32);
        Self {
            slot: row
                .get("slot")
                .and_then(|x| x.as_u64())
                .filter(|&s| s > 0)
                .map(|s| s as usize),
            index: row.get("index").and_then(|x| x.as_u64()).map(|i| i as usize),
            entity_id: row.get("entityId").and_then(|x| x.as_u64()),
            name: row
                .get("name")
                .and_then(|x| x.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            hp: i32_of("hp"),
            hp_max: i32_of("hpMax"),
            energy: i32_of("energy"),
            level: i32_of("level"),
            fainted: row.get("fainted").and_then(|x| x.as_bool()),
            trait_name: row
                .get("traitName")
                .and_then(|x| x.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            effects: row
                .get("effects")
                .and_then(|x| x.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|e| {
                            let id = e.get("id").and_then(|x| x.as_u64())?;
                            let stacks =
                                e.get("stacks").and_then(|x| x.as_i64()).unwrap_or(1) as i32;
                            let name = e
                                .get("name")
                                .and_then(|x| x.as_str())
                                .filter(|s| !s.is_empty())
                                .map(|s| s.to_string());
                            Some(crate::protocol_effects::ProtocolEffect { id, stacks, name })
                        })
                        .collect()
                })
                .unwrap_or_default(),
            skill_runtime: parse_skill_runtime(row.get("skillRuntime")),
        }
    }
}

/// 解析 `skillRuntime` 对象（缺省/null ⇒ observed=false；**不猜**）。
fn parse_skill_runtime(v: Option<&serde_json::Value>) -> TruthSkillRuntime {
    let Some(obj) = v.and_then(|x| x.as_object()) else {
        return TruthSkillRuntime::default();
    };
    let observed = obj.get("observed").and_then(|x| x.as_bool()).unwrap_or(false);
    if !observed {
        return TruthSkillRuntime::default();
    }
    let charging_skill_id = obj.get("chargingSkillId").and_then(|x| x.as_u64());
    let charging_skill_name = obj
        .get("chargingSkillName")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let skills = obj
        .get("skills")
        .and_then(|x| x.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|e| {
                    let name = e
                        .get("name")
                        .and_then(|x| x.as_str())
                        .filter(|s| !s.is_empty())
                        .map(|s| s.to_string());
                    let skill_id = e.get("skillId").and_then(|x| x.as_u64());
                    let state = e.get("state").and_then(|x| x.as_i64()).map(|v| v as i32);
                    let cd_round = e.get("cdRound").and_then(|x| x.as_i64()).map(|v| v as i32);
                    if name.is_none() && skill_id.is_none() {
                        return None;
                    }
                    Some(TruthSkillRuntimeSkill {
                        name,
                        skill_id,
                        state,
                        cd_round,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    TruthSkillRuntime {
        observed: true,
        charging_skill_id,
        charging_skill_name,
        skills,
    }
}

// ── 身份解析（ADR-329 §5.2 D1）：行 → 引擎槽位，单一实现 ────────────────────────
//
// 两个边界层对「这一行是哪只宠」的口径不同（ADR-329 §5.3 D1）：
// - ffi：只认协议 `slot`（1-based）——Android 采集载荷只带槽位；
// - wasm：实体锚 > 名字（改名台账 / 精确 / 唯一包含）> 行下标——桌面端载荷带 `entityId`。
//
// 收敛口径：**同一个解析器**，差异由「调用方提供哪些键」表达（不传名字 = 不走名字链），
// 不再各写一套。`slot`/`index`/`name` 三者的优先级顺序与 wasm 历史实现逐条一致。

/// 实体锚表：`(side_idx, 引擎槽位) → 协议实例 id`（ADR-178）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EntityAnchors {
    map: std::collections::HashMap<(usize, usize), u64>,
}

impl EntityAnchors {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn get(&self, side: usize, slot: usize) -> Option<u64> {
        self.map.get(&(side, slot)).copied()
    }

    /// 只读视图（供 [`resolve_row`] 直接消费，不复制）。
    pub fn as_map(&self) -> &std::collections::HashMap<(usize, usize), u64> {
        &self.map
    }

    /// 绑定（幂等）；同槽已有**不同**实体时返回 `false`（冲突不覆盖，由调用方计数）。
    pub fn bind(&mut self, side: usize, slot: usize, entity: u64) -> bool {
        match self.map.get(&(side, slot)) {
            Some(&bound) if bound != entity => false,
            _ => {
                self.map.insert((side, slot), entity);
                true
            }
        }
    }

    pub fn unbind(&mut self, side: usize, slot: usize) {
        self.map.remove(&(side, slot));
    }

    pub fn len(&self) -> usize {
        self.map.len()
    }

    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }
}

/// 行携带的定位键（`None` = 该键未观测；**调用方不传名字 = 不走名字链**）。
#[derive(Debug, Clone, Copy, Default)]
pub struct RowKey<'a> {
    pub entity_id: Option<u64>,
    /// 1-based 名单槽位。
    pub slot: Option<usize>,
    /// 0-based 行下标。
    pub index: Option<usize>,
    pub name: Option<&'a str>,
}

impl<'a> RowKey<'a> {
    /// ffi 口径：只给槽位（名字仅用于展示名写入，不作定位键）。
    pub fn slot_only(slot: Option<usize>) -> Self {
        Self {
            slot,
            ..Default::default()
        }
    }
}

/// 命中路径（回执留痕用；便于闸 1 判断「这条是按身份还是按名字对上的」）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResolvedVia {
    Entity,
    Slot,
    Index,
    /// 会话改名台账命中（同实例改名 ≠ 换人）。
    Alias,
    NameExact,
    /// 互含匹配**唯一才认**（歧义不猜）。
    NameContained,
}

/// 无法定位的原因（**逐条如实上报**，不静默丢行）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnboundReason {
    /// 行没带任何定位键。
    NoIdentityKey,
    /// 槽位/行下标越界（协议给了不存在的槽）。
    OutOfRange,
    /// 名字互含匹配到多只（歧义 ⇒ 不猜）。
    NameAmbiguous,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RowResolution {
    Resolved { slot: usize, via: ResolvedVia },
    Unbound(UnboundReason),
}

/// 解析过程的副作用收据（锚回填 / 冲突）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ResolveReceipt {
    /// 实体锚精确命中（该行按身份对上了）。
    pub entity_row_hit: bool,
    /// 该行带来的**新锚**（目标槽此前无锚；调用方负责写入 [`EntityAnchors`]）。
    pub backfill: Option<u64>,
    /// 实体锚与名字链打架（实体胜，计数留痕）。
    pub entity_conflict: bool,
}

/// 行 → 引擎槽位（**单一实现**；无全局、无 IO）。
///
/// 优先级（与 wasm 历史实现逐条一致）：实体锚 → 名字（台账/精确/唯一包含）→ 行下标 → 槽位；
/// 名字命中的槽已绑**别的**实体、而行下标槽未绑 ⇒ 改道行下标槽（同名双宠分流）。
/// `pending` 是本拍尚未写回锚表的绑定（`((side, slot), entity)`），查询时**排在锚表之后**
/// （与历史 `entity_at` 同序：表内命中优先于本拍新绑）。
pub fn resolve_row(
    side: usize,
    pets: &[PetBattleState],
    anchors: &std::collections::HashMap<(usize, usize), u64>,
    pending: &[((usize, usize), u64)],
    aliases: &std::collections::HashMap<(usize, String), usize>,
    key: &RowKey<'_>,
) -> (RowResolution, ResolveReceipt) {
    let mut receipt = ResolveReceipt::default();
    let anchor_of = |idx: usize| -> Option<u64> { entity_at(anchors, pending, side, idx) };

    let entity_idx = key
        .entity_id
        .and_then(|e| (0..pets.len()).find(|&i| anchor_of(i) == Some(e)));
    receipt.entity_row_hit = entity_idx.is_some();

    let mut named = key
        .name
        .and_then(|n| find_by_name(pets, aliases, side, n));
    if let (Some((n, _)), None, Some(ri)) = (named, entity_idx, key.index) {
        if ri < pets.len() {
            let name_bound = anchor_of(n);
            let ri_bound = anchor_of(ri);
            if name_bound.is_some() && name_bound != key.entity_id && ri_bound.is_none() {
                receipt.entity_conflict = true;
                named = Some((ri, ResolvedVia::Index));
            }
        }
    }

    let resolved = if let Some(i) = entity_idx {
        Some((i, ResolvedVia::Entity))
    } else if let Some((i, via)) = named {
        Some((i, via))
    } else if let Some(ri) = key.index.filter(|&i| i < pets.len()) {
        Some((ri, ResolvedVia::Index))
    } else if let Some(s) = key.slot {
        // 协议槽位是 1-based：`s-1` 才是引擎下标。
        if s >= 1 && s <= pets.len() {
            Some((s - 1, ResolvedVia::Slot))
        } else {
            None
        }
    } else {
        None
    };

    let Some((slot, via)) = resolved else {
        let reason = if key.slot.is_some() || key.index.is_some() {
            // 给了槽位/行下标但对不上现有队伍（越界）。
            UnboundReason::OutOfRange
        } else if key.name.is_some() {
            // 只有名字，且台账/精确/唯一包含都没命中（含互含歧义）。
            UnboundReason::NameAmbiguous
        } else {
            UnboundReason::NoIdentityKey
        };
        return (RowResolution::Unbound(reason), receipt);
    };

    // 锚回填：行带实体、目标槽此前无锚 ⇒ 交回调用方登记（冲突只计数不覆盖）。
    if let Some(e) = key.entity_id {
        match anchor_of(slot) {
            Some(bound) if bound == e => {}
            Some(_) => receipt.entity_conflict = true,
            None => receipt.backfill = Some(e),
        }
    }
    (RowResolution::Resolved { slot, via }, receipt)
}

/// 名字 → 槽位（台账 → 精确 → 互含唯一）。与 wasm 历史 `find_by_name` 逐条一致。
///
/// 供边界层的**非真值写入**场景复用（击杀方特性按名定位、出战名解析）——
/// 这些查询与行解析必须同一套规则，否则「按名修 HP」与「按名认击杀方」会各走一套（L1-016）。
pub fn find_pet_by_name(
    pets: &[PetBattleState],
    aliases: &std::collections::HashMap<(usize, String), usize>,
    side: usize,
    name: &str,
) -> Option<usize> {
    find_by_name(pets, aliases, side, name).map(|(i, _)| i)
}

/// 实体锚查询：先查已存表，再查**本拍待回填**（与 wasm 历史 `entity_at` 同序）。
pub fn entity_at(
    anchors: &std::collections::HashMap<(usize, usize), u64>,
    pending: &[((usize, usize), u64)],
    side: usize,
    idx: usize,
) -> Option<u64> {
    anchors.get(&(side, idx)).copied().or_else(|| {
        pending
            .iter()
            .find(|((s, i), _)| *s == side && *i == idx)
            .map(|(_, e)| *e)
    })
}

/// 名字 → 槽位（内部版，带命中路径）。
fn find_by_name(
    pets: &[PetBattleState],
    aliases: &std::collections::HashMap<(usize, String), usize>,
    side: usize,
    name: &str,
) -> Option<(usize, ResolvedVia)> {
    if let Some(&i) = aliases.get(&(side, name.to_string())) {
        if i < pets.len() {
            return Some((i, ResolvedVia::Alias));
        }
    }
    if let Some(i) = pets.iter().position(|p| p.spec.name == name) {
        return Some((i, ResolvedVia::NameExact));
    }
    let mut found: Option<usize> = None;
    for (i, p) in pets.iter().enumerate() {
        let pn = p.spec.name.as_str();
        if !name.is_empty() && !pn.is_empty() && (pn.contains(name) || name.contains(pn)) {
            if found.is_some() {
                return None;
            }
            found = Some(i);
        }
    }
    found.map(|i| (i, ResolvedVia::NameContained))
}

/// 一次真值写入的收据（**逐项计数，禁静默**；键名沿用 ffi 历史回执契约）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TruthWriteReceipt {
    pub applied: usize,
    /// 本次新记为阵亡（并完成命格计账）的槽数。
    pub faints_accounted: usize,
    pub name_changed: usize,
    pub revived: usize,
    /// 胜负态被清（影子仿真误置自死）。
    pub winner_cleared: usize,
    /// 出战位实际切换次数。
    pub active_set: usize,
    /// 协议等级真值写入次数（ADR-338；值变化才计）。
    pub level_truth_set: usize,
    /// 回合号前进次数（帧带 `turn` 且大于当前值才计；回退不写）。
    pub turn_set: usize,
    /// 协议效果应用条数（ADR-429 批 2；含特性层/状态系/能力等级/能耗/吸血）。
    pub effects_applied: usize,
    /// 协议效果未映射条数（L1-019：如实留痕，禁静默）。
    pub effects_unmapped: usize,
    /// ADR-459 P2-1：技能回合态覆盖更新（side, pet_idx, 状态；会话侧收进覆盖表）。
    pub skill_runtime_updates: Vec<(usize, usize, SkillRuntimeTruth)>,
    /// ADR-588：敌方能力等级净层数暂存更新（side, pet_idx, 净层数；`is_my_side=false` 的行）。
    ///
    /// 每行一条（净层数全 0 = 清本宠旧暂存），会话侧按序喂
    /// [`crate::calibration::EnemyStatStageLedger::record_pet`]；**不写引擎**（防双计）。
    pub enemy_stage_updates: Vec<(usize, usize, StatStageStash)>,
}

impl TruthWriteReceipt {
    /// 历史回执 JSON（键名与 `apply_protocol_live` 既有契约逐字一致，客户端按此解析）。
    pub fn to_legacy_json(&self) -> String {
        serde_json::json!({
            "applied": self.applied,
            "faintsAccounted": self.faints_accounted,
            "nameChanged": self.name_changed,
            "revived": self.revived,
            "winnerCleared": self.winner_cleared,
            "activeSet": self.active_set,
            "levelTruthSet": self.level_truth_set,
        })
        .to_string()
    }
}

/// 单宠标量真值写入的收据（只报「是否有变化」，计数字段由调用方按需累加）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ScalarWriteReceipt {
    /// 等级真值被改写（ADR-338；协议值变化才为 true）。
    pub level_truth_changed: bool,
}

/// 单宠 HP 真值写入（`hpMax` >0 才写、`hp` >=0 才写）。
///
/// 与 [`write_pet_energy_level`] 拆开是因为**两个边界层的历史写入顺序不同**：
/// ffi 是「先落阵亡 → 再写 hp」（hp 覆盖 0），wasm 是「先写 hp → 再落阵亡」（阵亡覆盖 0，
/// 见 ADR-329 §1c 差异表 D3）。共用单元格逻辑、各自保留调用顺序，是本阶段唯一能
/// 既不改变行为、又消灭重复实现的做法。
pub fn write_pet_hp(pet: &mut PetBattleState, row: &TruthRow) {
    if let Some(hp_max) = row.hp_max {
        // 协议 hpMax 是**权威值**（roster 实测上限），直接覆盖引擎快照——
        // 「只抬不降」是显示账本口径（Windows `writeProtocolHp`），不适用于引擎注入。
        if hp_max > 0 {
            pet.max_hp = hp_max;
        }
    }
    if let Some(hp) = row.hp {
        if hp >= 0 {
            pet.current_hp = hp;
        }
    }
}

/// 单宠能量 / 等级真值写入（`energy` >=0 才写并钳到 `energy_cap`；`level` >0 才写）。
pub fn write_pet_energy_level(pet: &mut PetBattleState, row: &TruthRow) -> ScalarWriteReceipt {
    let mut receipt = ScalarWriteReceipt::default();
    if let Some(en) = row.energy {
        if en >= 0 {
            // 能量上限 = 引擎规则单源（L1-018），协议值只做钳制。
            pet.energy = en.min(pet.energy_cap);
        }
    }
    if let Some(lv) = row.level {
        if lv > 0 {
            receipt.level_truth_changed = pet.level_truth != Some(lv);
            pet.level_truth = Some(lv);
        }
    }
    receipt
}

/// 单宠标量真值写入的合并入口（HP + 能量/等级，**FFI 口径**；wasm 按自有顺序分两次调）。
pub fn write_pet_scalars(pet: &mut PetBattleState, row: &TruthRow) -> ScalarWriteReceipt {
    write_pet_hp(pet, row);
    write_pet_energy_level(pet, row)
}

/// 单宠技能回合态真值写入（ADR-459 P2-1）：冷却可用性 + 蓄力。
///
/// 口径（**只重锚可证事实，不猜数值**）：
/// - 协议 `SkillState`（官方枚举）：`1=READY` 清引擎该技能冷却；`2=IN_CD` 确保引擎
///   该技能有冷却（已有值保留，缺失时按引擎规则 `self_cooldown.max(1)` 补最小可用
///   回合数）；其余状态（能量不足/禁用等）不推断冷却。
/// - 协议 `cd_round` **不消费**：实盘语料里它与回合号同量级、语义未经取证，禁止当
///   「剩余冷却回合」写入引擎（L1-019；收敛见数据债）。
/// - 蓄力：`charging_skill_id==0` 清空；`>0` 按技能名解析到 `runtime_skills` 下标；
///   解析不到标记 `charging_missing`（军师据此 `state_incomplete`，不冒充已补齐）。
/// - 任何引擎仍存在但未被 READY/IN_CD 覆盖的冷却项 ⇒ `cooldown_missing`。
pub fn apply_skill_runtime_truth(
    pet: &mut PetBattleState,
    rt: &TruthSkillRuntime,
) -> SkillRuntimeTruth {
    if !rt.observed {
        return SkillRuntimeTruth::default();
    }
    let runtime_skills = pet.runtime_skills();
    let find_idx = |name: &str| -> Option<usize> {
        let base = crate::models::battle_skill_spec::BattleSkillSpec::base_skill_name(name);
        runtime_skills
            .iter()
            .position(|s| s.name == name)
            .or_else(|| runtime_skills.iter().position(|s| s.name == base))
    };
    let mut covered: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut cooldown_missing = false;
    for entry in &rt.skills {
        if entry.state != Some(SKILL_STATE_READY) && entry.state != Some(SKILL_STATE_IN_CD) {
            // 未带/非 READY|IN_CD 状态：不写冷却；若引擎已有该技能冷却，下方按未覆盖判缺。
            continue;
        }
        let Some(name) = entry.name.as_deref() else {
            // READY 未解析名：不写冷却；若引擎尚有该技能冷却，下方未覆盖检查兜底。
            if entry.state == Some(SKILL_STATE_IN_CD) {
                cooldown_missing = true;
            }
            continue;
        };
        let Some(idx) = find_idx(name) else {
            if entry.state == Some(SKILL_STATE_IN_CD) {
                cooldown_missing = true;
            }
            continue;
        };
        let skill_name = runtime_skills[idx].name.clone();
        covered.insert(skill_name.clone());
        if entry.state == Some(SKILL_STATE_READY) {
            pet.skill_cooldowns.remove(&skill_name);
            pet.cooldowns_applied_this_turn.remove(&skill_name);
        } else {
            let already = pet.skill_cooldowns.get(&skill_name).copied().unwrap_or(0) > 0;
            if !already {
                let duration = runtime_skills[idx].self_cooldown.max(1);
                pet.skill_cooldowns.insert(skill_name, duration);
            }
        }
    }
    for (name, turns) in pet.skill_cooldowns.iter() {
        if *turns > 0 && !covered.contains(name) {
            cooldown_missing = true;
            break;
        }
    }
    let charging_missing = match rt.charging_skill_id {
        Some(0) => {
            pet.charging_skill_index = None;
            false
        }
        Some(id) => {
            let idx = rt
                .charging_skill_name
                .as_deref()
                .and_then(&find_idx)
                .or_else(|| {
                    // 协议 f35 可能给技能 uid（如 710038000 = 7100380×100；100368 T7
                    // 画龙点睛），charging_skill_name 解析不到时按 id / id÷100 精确匹配
                    // 运行时技能面（仅当可整除 100 才试归一，不猜）。
                    let mut candidates = vec![id];
                    if id % 100 == 0 {
                        candidates.push(id / 100);
                    }
                    candidates.into_iter().find_map(|cid| {
                        let target_dash = format!("skill_{cid}");
                        let target_plain = cid.to_string();
                        runtime_skills
                            .iter()
                            .position(|s| s.id == target_dash || s.id == target_plain)
                    })
                });
            match idx {
                Some(i) => {
                    pet.charging_skill_index = Some(i as i32);
                    false
                }
                None => {
                    let _ = id;
                    true
                }
            }
        }
        None => true,
    };
    SkillRuntimeTruth {
        observed: true,
        cooldown_missing,
        charging_missing,
    }
}

/// 契约层技能回合态观测（`battle_session_replay`）→ 引擎单点 [apply_skill_runtime_truth]。
///
/// 单点：回放驱动器与 `engine_replay_probe` 内部推演共用，禁止各自复制 `TruthSkillRuntime` 装配。
pub fn apply_skill_runtime_obs(
    pet: &mut PetBattleState,
    row: &battle_record::session_replay::PetSkillRuntimeObs,
) -> SkillRuntimeTruth {
    let rt = TruthSkillRuntime {
        observed: true,
        charging_skill_id: row.charging_skill_id,
        charging_skill_name: row.charging_skill_name.clone(),
        skills: row
            .skills
            .iter()
            .map(|s| TruthSkillRuntimeSkill {
                name: s.name.clone(),
                skill_id: s.skill_id,
                state: s.state,
                cd_round: s.cd_round,
            })
            .collect(),
    };
    let truth = apply_skill_runtime_truth(pet, &rt);
    truth
}

/// ADR-560：协议 skillState 携带真实技能槽位号（f25 slot，1..=4 = 携带技
/// 1..4 号位；12/13 = 特性/通用）。正位宝剑/宝剑王派等号位门禁依赖
/// `skill_slot_order`，旧回放按 bundle 面下标固定，旋转/传动后整片禁错
/// （Table2 trait_skill_slot_disabled）。按协议号位重排携带技，其余面内技能
/// （特性伪技/通用/愿力）按原序附后。
///
/// **调用时机**：必须在 `execute_pre_action`（phase 1.8 技能传动会重算
/// `skill_slot_order`）之后调用，否则协议号位会被传动再转一次；协议回合帧
/// 的号位是已含本轮传动结果的当回合真值。
pub fn apply_skill_slot_order_obs(
    pet: &mut PetBattleState,
    row: &battle_record::session_replay::PetSkillRuntimeObs,
) {
    let bar_len = pet.spec.skills.len().min(4);
    if bar_len < 2 {
        return;
    }
    let mut slot_pairs: Vec<(i32, usize)> = Vec::new();
    for s in &row.skills {
        let Some(slot) = s.slot.filter(|v| (1..=bar_len as i32).contains(v)) else { continue };
        let idx = pet.spec.skills.iter().position(|spec| {
            s.skill_id.is_some_and(|id| {
                spec.id == format!("skill_{id}") || spec.id == id.to_string()
            }) || s.name.as_deref().is_some_and(|name| {
                spec.name == name
                    || crate::models::battle_skill_spec::BattleSkillSpec::base_skill_name(name)
                        == spec.name.as_str()
            })
        });
        if let Some(idx) = idx {
            if !slot_pairs.iter().any(|(_, existing)| *existing == idx) {
                slot_pairs.push((slot, idx));
            }
        }
    }
    // ADR-565：只有协议快照覆盖**完整携带四技**（每号位都观测到）才覆盖号位序；
    // 旧实现 slot_pairs.len()>=2 即把子集按相对顺序压到 0..k-1（如仅观测到 3/4 号位
    // 的钢铁洪流+冰晶坠被压成 1/2 号位），既篡改绝对号位也每回合压掉 1.8 传动结果。
    if slot_pairs.len() == bar_len {
        slot_pairs.sort_by_key(|(slot, _)| *slot);
        let mut order: Vec<i32> = vec![-1; pet.spec.skills.len()];
        for (slot, idx) in &slot_pairs {
            let pos = (*slot - 1) as usize;
            if pos < bar_len {
                order[pos] = *idx as i32;
            }
        }
        let mut rest = Vec::new();
        for idx in 0..pet.spec.skills.len() {
            if !slot_pairs.iter().any(|(_, existing)| *existing == idx) {
                rest.push(idx as i32);
            }
        }
        let mut rest_iter = rest.into_iter();
        for cell in order.iter_mut() {
            if *cell < 0 {
                if let Some(next) = rest_iter.next() {
                    *cell = next;
                }
            }
        }
        for idx in rest_iter {
            order.push(idx);
        }
        if order.len() == pet.spec.skills.len() && order.iter().all(|v| *v >= 0) {
            pet.skill_slot_order = order;
        }
    }
}

/// 应用一帧真值到 `BattleState`（A 桶单一实现；无全局、无 IO）。
///
/// 写入顺序刻意与历史 ffi 实现一致（阵亡判定 → 标量 → 胜负回正 → 出战位），
/// 因为顺序本身是语义：先落阵亡再切出战位，可避免切到本帧刚被判定阵亡的槽。
pub fn apply_truth_frame(state: &mut BattleState, frame: &TruthFrame) -> TruthWriteReceipt {
    let mut receipt = TruthWriteReceipt::default();
    let my_idx = frame.my_index.min(1);
    // 回合号：只前进不后退（与 1a 会话口径一致；`natural_round` 归引擎，不在此覆盖）。
    if let Some(t) = frame.turn {
        if t > state.turn {
            state.turn = t;
            receipt.turn_set += 1;
        }
    }
    // issue #187 后续：真值判死/复活时维护 `PetBattleState::death_round`（与 wasm
    // `apply_protocol_truth_in` 同口径；本函数是 ffi 全量路径，无 structural 分支）。
    let death_round_now = state.turn;
    // ffi 口径：锚表为空、别名表为空，且**不传名字**（名字只作展示名写入；
    // 按名定位是 wasm 口径，混用会改 Android 行为）。
    let anchors = EntityAnchors::new();
    let aliases = std::collections::HashMap::new();
    for (rows, side_idx) in [(&frame.my, my_idx), (&frame.enemy, 1 - my_idx)] {
        let Some(side) = state.sides.get_mut(side_idx) else {
            continue;
        };
        // 出战位在本函数末尾才写 ⇒ 行处理期间的「在场」判定用进入侧时的当前位。
        let side_current_idx = side.current_idx;
        // 湿印记侧级聚合（ADR-429 批 2）：任一行带湿族效果即触写/清队伍主印记位。
        let mut side_wet: i32 = 0;
        let mut side_wet_touched = false;
        // 中毒印记侧级聚合（2026-12-25）：毒印族 20070011/12 由 receipt 返回，
        // 侧级写 `MarkType::Poison`（不再作为宠物级中毒状态）。
        let mut side_poison_mark: i32 = 0;
        let mut side_poison_mark_touched = false;
        for row in rows {
            // 身份解析（ADR-329 D1 单一实现）：只为拿到引擎槽位。
            let key = RowKey {
                entity_id: row.entity_id,
                slot: row.slot,
                index: row.index,
                name: None,
            };
            let (resolution, _) = resolve_row(
                side_idx,
                &side.pets,
                anchors.as_map(),
                &[],
                &aliases,
                &key,
            );
            let RowResolution::Resolved { slot: pet_idx, .. } = resolution else {
                continue;
            };
            if pet_idx >= side.pets.len() {
                continue;
            }
            // 占位槽（未确定精灵）不接收真值——写入会把「未知」变成假具体值。
            if side.pets[pet_idx].is_placeholder {
                continue;
            }
            let trait_name = side.pets[pet_idx].spec.trait_name.clone();
            let side_lives = side.lives;
            let mut faint_now = false;
            let mut revive_now = false;
            if let Some(fainted) = row.fainted {
                if fainted != side.pets[pet_idx].fainted {
                    if fainted {
                        faint_now = true;
                    } else {
                        revive_now = true;
                    }
                }
            }
            if faint_now {
                // 击杀方特性未知（协议 roster 不含特性）⇒ killer_trait=None，
                // 但 killed_by_opponent_pet=true（「被敌方击败」类额外扣仍生效）。
                let loss = crate::abilities::trait_registry::lives_loss_on_faint_by_traits(
                    trait_name.as_deref(),
                    None,
                    true,
                    side_lives,
                );
                if loss > 0 {
                    side.lives = (side.lives - loss).max(0);
                }
                let pet = &mut side.pets[pet_idx];
                pet.fainted = true;
                pet.current_hp = 0;
                // 单一计账点：引擎 faint_handler 见本标记跳过二次扣减（ADR-132 双杀根修）。
                pet.faint_accounted = true;
                pet.death_round = Some(death_round_now);
                receipt.faints_accounted += 1;
            } else if revive_now {
                let pet = &mut side.pets[pet_idx];
                pet.fainted = false;
                pet.faint_accounted = false;
                pet.death_round = None;
                receipt.revived += 1;
            }
            let pet = &mut side.pets[pet_idx];
            let scalars = write_pet_scalars(pet, row);
            if scalars.level_truth_changed {
                receipt.level_truth_set += 1;
            }
            if let Some(name) = &row.name {
                if pet.spec.name != *name {
                    pet.spec.name = name.clone();
                    receipt.name_changed += 1;
                }
            }
            // ADR-429 批 2：行级效果账 → 引擎（单点 = protocol_effects；空账不动）。
            // 在场判定取**本帧出战位写入前**的引擎当前位（出战位在行处理之后才切）。
            let mut row_enemy_stash = StatStageStash::default();
            if !row.effects.is_empty() {
                let on_field = side_current_idx == pet_idx;
                let eff_receipt = crate::protocol_effects::apply_effects_to_pet(
                    pet,
                    side_idx == my_idx,
                    on_field,
                    &row.effects,
                );
                receipt.effects_applied += eff_receipt.applied;
                receipt.effects_unmapped += eff_receipt.unmapped;
                side_wet = side_wet.max(eff_receipt.wet_stacks);
                side_wet_touched = true;
                side_poison_mark = side_poison_mark.max(eff_receipt.poison_mark_stacks);
                side_poison_mark_touched = true;
                // ADR-588：敌方能力等级净层数旁路暂存（不写引擎；我方侧恒空）。
                row_enemy_stash =
                    StatStageStash::from_entries(&eff_receipt.enemy_stat_stages);
            } else {
                // 萌化层数快照重建（DBT-ENGINE-054）：本行无效果账 ⇒ 视同协议效果全量为空
                // ⇒ 萌化目标 0（解除萌化 / 上次带层本帧消失 ⇒ 沿链回升）。
                pet.sync_moe_stacks_from_protocol(0);
            }
            // ADR-588：敌方每行一条暂存更新（全 0 = 清旧，快照幂等语义同我方 Typed）。
            if side_idx != my_idx {
                receipt.enemy_stage_updates.push((side_idx, pet_idx, row_enemy_stash));
            }
            // ADR-459 P2-1：技能回合态（冷却/蓄力）真值重锚 + 覆盖标记。
            let runtime_truth = apply_skill_runtime_truth(pet, &row.skill_runtime);
            receipt
                .skill_runtime_updates
                .push((side_idx, pet_idx, runtime_truth));
            receipt.applied += 1;
        }
        // 湿印记侧级聚合（一支一主位；0 且当前为湿 ⇒ 清）。
        if side_wet_touched {
            crate::protocol_effects::apply_wet_mark(side, side_wet);
        }
        // 中毒印记侧级聚合（队伍级负印记；快照权威，0 ⇒ 清）。
        if side_poison_mark_touched {
            crate::protocol_effects::apply_poison_mark(side, side_poison_mark);
        }
    }

    receipt.winner_cleared = adjust_winner(state);

    // 出战位真值（ADR-183 批5）：放在行处理**之后**（先落 HP/阵亡，再切出战位）。
    if let Some(slot) = frame.my_active {
        if apply_active_slot(state, my_idx, slot - 1) {
            receipt.active_set += 1;
        }
    }
    if let Some(slot) = frame.enemy_active {
        if apply_active_slot(state, 1 - my_idx, slot - 1) {
            receipt.active_set += 1;
        }
    }
    // 顶层天气真值（ADR-429 批 2；未建模键单点拒写，不猜）。
    if let Some((key, expire)) = &frame.weather {
        crate::protocol_effects::apply_weather_truth(state, key, *expire);
    }
    receipt
}

/// 与 [`apply_truth_frame`] 同义，但在「存活旧宠 → 存活新宠」的出战位切换后补齐引擎
/// 换人阶段钩子（`invoke_initial_entry` 落雷 +40、孤傲/下黑手对手响应、`_activeSwitchEntry`
/// 等）。2026-12-25 定因：`apply_active_slot` 只改 `current_idx`，FFI live 真值路径因此
/// 丢失全部换人阶段钩子；wasm 侧同理另有独立注入路径。
///
/// 只在旧宠**未阵亡**时补主动换人钩子；阵亡换入仍由既有阵亡换人链路（entryType=Faint）
/// 负责，不在此重复触发。
pub fn apply_truth_frame_with_switch_hooks(
    state: &mut BattleState,
    engine: &crate::engine::battle_engine::BattleEngine,
    frame: &TruthFrame,
) -> TruthWriteReceipt {
    let my_idx = frame.my_index.min(1);
    let sides = [my_idx, 1 - my_idx];
    let before: Vec<Option<(usize, bool)>> = sides
        .iter()
        .map(|&side| {
            state.sides.get(side).map(|s| {
                let idx = s.current_idx;
                let fainted = s.pets.get(idx).map(|p| p.fainted).unwrap_or(true);
                (idx, fainted)
            })
        })
        .collect();
    let receipt = apply_truth_frame(state, frame);
    let mut switches: Vec<(usize, usize, usize)> = Vec::new();
    for (i, &side) in sides.iter().enumerate() {
        let Some((old_idx, old_fainted)) = before[i] else {
            continue;
        };
        let Some(s) = state.sides.get(side) else {
            continue;
        };
        if s.current_idx == old_idx || old_fainted {
            continue;
        }
        let new_idx = s.current_idx;
        let new_alive = s
            .pets
            .get(new_idx)
            .is_some_and(|p| !p.fainted && !p.is_placeholder);
        if new_alive {
            switches.push((side, old_idx, new_idx));
        }
    }
    if !switches.is_empty() {
        crate::protocol_switch::apply_protocol_active_switches(state, engine, &switches);
    }
    receipt
}

/// 便捷入口：JSON → 解析 → 应用（边界层一行委托即可，避免各自重解契约）。
pub fn apply_truth_wire(state: &mut BattleState, v: &serde_json::Value) -> TruthWriteReceipt {
    apply_truth_frame(state, &TruthFrame::from_json(v))
}

/// 胜负态按协议真值回正（三态判据单点 = [`crate::truth_winner`]）。
///
/// 返回 `1` 表示清除了既有 winner（影子仿真自死会置 winner ⇒ 引擎冻结）。
pub fn adjust_winner(state: &mut BattleState) -> usize {
    use crate::truth_winner::{decide_winner_adjustment, side_alive_state, WinnerAdjustment};
    let state_of = |s: usize| {
        state.sides.get(s).map(|sd| {
            side_alive_state(sd.pets.iter().map(|p| (p.fainted, p.is_placeholder)))
        })
    };
    let (Some(st0), Some(st1)) = (state_of(0), state_of(1)) else {
        return 0;
    };
    match decide_winner_adjustment(st0, st1) {
        WinnerAdjustment::Clear => {
            if state.winner.is_some() {
                state.winner = None;
                1
            } else {
                0
            }
        }
        WinnerAdjustment::Set(w) => {
            if state.winner != Some(w) {
                state.winner = Some(w);
            }
            0
        }
        WinnerAdjustment::Keep => 0,
    }
}

/// 切出战位（0-based 引擎下标）。非法/占位/已阵亡槽**不切**（返回 `false`）。
///
/// 守卫口径与历史 ffi 实现一致；wasm 侧「显式协议出战名一律生效（含阵亡卡面）」
/// 是**已登记的差异**（ADR-329 §1c 差异表），不在本函数内二选一。
pub fn apply_active_slot(state: &mut BattleState, side_idx: usize, idx: usize) -> bool {
    let Some(side) = state.sides.get_mut(side_idx) else {
        return false;
    };
    if idx >= side.pets.len() || side.pets[idx].is_placeholder || side.pets[idx].fainted {
        return false;
    }
    if side.current_idx == idx {
        return false;
    }
    side.current_idx = idx;
    true
}

/// 协议 buff id → 引擎状态类型（ADR-401 批B-2「状态系」映射单点）。
///
/// 依据 = 配置原文（`docs/协议_机制缺口归属审计_20261124.md` §2 族2）：
/// - `2007001x`「中毒」：回合结束受到 3% 生命的毒系伤害（毒系精灵免疫）；
/// - `2007002x`「灼烧」：回合结束 2% 生命火系伤害，层数减半（火系免疫）；
/// - `2058001x`「冻结」：冻结 5% 生命，低于比例则力竭（冰系免疫）。
///
/// **只做「协议 id → 引擎状态」这一跳**：层数 = 协议 buff 账的 `stacks`（add_max 99），
/// 回合末 tick（3%/2%×层、灼烧衰减半）与冻毙线（maxHp×层/20）、系别免疫均走引擎既有
/// 实现（CORR-BATTLE-011/012 的 `apply_side_status_ticks` / `apply_status_checked`），
/// 禁止在此复制公式（L1-018）。
///
/// 未列出的 id ⇒ `None`（不猜；其余机制族走各自批，见审计表 §2 族1/3~6）。
pub fn status_type_of_protocol_buff(id: u64) -> Option<crate::models::status_effect::StatusType> {
    use crate::models::status_effect::StatusType;
    match id / 10 {
        2007001 => Some(StatusType::Poison),
        2007002 => Some(StatusType::Burn),
        2058001 => Some(StatusType::Freeze),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pet(name: &str, hp: i32, skills: &[&str]) -> PetTruth {
        PetTruth {
            name: name.to_string(),
            form_uid: None,
            max_hp: hp,
            skills: skills.iter().map(|s| s.to_string()).collect(),
        }
    }

    fn init_two_vs_two() -> ProtocolInit {
        ProtocolInit {
            my: vec![pet("我方甲", 100, &["撞击"]), pet("我方乙", 90, &[])],
            enemy: vec![pet("敌方甲", 110, &["毒针"])],
            my_on_field: Some(0),
            enemy_on_field: Some(0),
        }
    }

    #[test]
    fn start_builds_state_and_reports_unknowns() {
        let (sess, receipt) = ProtocolSession::start(&init_two_vs_two());
        assert!(!receipt.is_noop());
        let snap = sess.truth_snapshot();
        assert_eq!(snap.turn, Truth::Unknown("turn_unavailable"));
        assert_eq!(snap.my_on_field, Truth::Known(0));
        assert_eq!(snap.enemy_on_field, Truth::Known(0));
        // 我方 2 行 + 敌方 1 行 HP
        assert_eq!(snap.hp.len(), 3);
        // 技能面：我方乙没有技能 ⇒ Unknown，其余 Known
        let unknown: Vec<_> = snap
            .skill_face
            .iter()
            .filter(|f| matches!(f, SkillFaceTruth::Unknown(_)))
            .collect();
        assert_eq!(unknown.len(), 1);
        // 没有阵亡
        assert!(snap.deaths.is_empty());
    }

    #[test]
    fn apply_turn_writes_turn_and_hp() {
        let (mut sess, _) = ProtocolSession::start(&init_two_vs_two());
        let facts = TurnFacts {
            turn: 3,
            my_on_field: None,
            enemy_on_field: None,
            hp: vec![(Side::My, 0, 64), (Side::Enemy, 0, 80)],
            deaths: vec![],
        };
        let receipt = sess.apply_turn(&facts);
        assert!(receipt.skipped.is_empty());
        assert!(receipt.applied.contains(&Applied::Turn(3)));
        let snap = sess.truth_snapshot();
        assert_eq!(snap.turn, Truth::Known(3));
        let my0 = snap
            .hp
            .iter()
            .find(|h| h.side == Side::My && h.slot == 0)
            .expect("我方 0 槽 HP");
        assert_eq!(my0.hp, 64);
        assert_eq!(my0.hp_max, 100);
    }

    #[test]
    fn reapply_same_facts_is_skipped() {
        let (mut sess, _) = ProtocolSession::start(&init_two_vs_two());
        let facts = TurnFacts {
            turn: 3,
            hp: vec![(Side::My, 0, 64)],
            ..Default::default()
        };
        let first = sess.apply_turn(&facts);
        assert!(!first.is_noop());
        let second = sess.apply_turn(&facts);
        assert!(second.is_noop(), "同内容重复应用必须整体跳过");
        assert_eq!(second.skipped, vec![SkipReason::DuplicateFrame { turn: 3 }]);
    }

    #[test]
    fn turn_regression_is_rejected_without_mutation() {
        let (mut sess, _) = ProtocolSession::start(&init_two_vs_two());
        let _ = sess.apply_turn(&TurnFacts { turn: 5, ..Default::default() });
        let receipt = sess.apply_turn(&TurnFacts { turn: 4, ..Default::default() });
        assert!(receipt.is_noop());
        assert_eq!(
            receipt.skipped,
            vec![SkipReason::TurnRegressed { from: 5, to: 4 }]
        );
        assert_eq!(sess.truth_snapshot().turn, Truth::Known(5), "回退不得改状态");
    }

    #[test]
    fn hp_zero_records_death_once() {
        let (mut sess, _) = ProtocolSession::start(&init_two_vs_two());
        let facts = TurnFacts {
            turn: 2,
            hp: vec![(Side::Enemy, 0, 0)],
            ..Default::default()
        };
        let first = sess.apply_turn(&facts);
        assert!(first.applied.contains(&Applied::Death { side: Side::Enemy, slot: 0 }));
        // 下回合再报一次同一阵亡 ⇒ 不重复计入
        let second = sess.apply_turn(&TurnFacts {
            turn: 3,
            deaths: vec![(Side::Enemy, 0)],
            ..Default::default()
        });
        assert!(!second.applied.contains(&Applied::Death { side: Side::Enemy, slot: 0 }));
        assert_eq!(sess.truth_snapshot().deaths, vec![(Side::Enemy, 0)]);
    }

    #[test]
    fn out_of_range_slot_is_reported_not_panicked() {
        let (mut sess, _) = ProtocolSession::start(&init_two_vs_two());
        let receipt = sess.apply_turn(&TurnFacts {
            turn: 2,
            hp: vec![(Side::My, 5, 30)],
            ..Default::default()
        });
        assert_eq!(
            receipt.skipped,
            vec![SkipReason::SlotOutOfRange { side: Side::My, slot: 5 }]
        );
    }

    // ── 线形真值写入（1b）往返测试 ──────────────────────────────────────────

    /// 造一局可直接接收线形真值的引擎状态：双方各 2 只真身（非占位）。
    ///
    /// `energy_cap = 10` 只是**测试夹具**（生产口径的能量上限来自引擎初始化/规则注册表，
    /// L1-018）——设成 0 会让 `energy` 钳制后恒为 0，测不出真值写入。
    fn wire_state() -> BattleState {
        let my = build_side(
            0,
            &[pet("我方甲", 100, &[]), pet("我方乙", 90, &[])],
            Some(0),
        );
        let enemy = build_side(
            1,
            &[pet("敌方甲", 110, &[]), pet("敌方乙", 80, &[])],
            Some(0),
        );
        let mut state = BattleState::default();
        state.sides = vec![my, enemy];
        for side in state.sides.iter_mut() {
            for p in side.pets.iter_mut() {
                p.energy_cap = 10;
            }
        }
        state
    }

    /// 注入 → 读回：标量（hp/hpMax/energy/level/name）全部落到 `BattleState`。
    #[test]
    fn wire_inject_roundtrip_scalars() {
        let mut state = wire_state();
        let v = serde_json::json!({
            "myIndex": 0,
            "sides": {
                "my": [
                    {"slot": 1, "hp": 64, "hpMax": 120, "energy": 3, "level": 55, "name": "我方甲改"},
                    {"slot": 2, "hp": 90}
                ],
                "enemy": [{"slot": 1, "hp": 0, "fainted": true}]
            },
            "activeSlots": {"my": 2}
        });
        let r = apply_truth_wire(&mut state, &v);
        assert_eq!(r.applied, 3, "三行都写入");
        assert_eq!(r.name_changed, 1);
        assert_eq!(r.level_truth_set, 1);
        assert_eq!(r.faints_accounted, 1);
        assert_eq!(r.active_set, 1);

        let me = &state.sides[0].pets[0];
        assert_eq!(me.current_hp, 64);
        assert_eq!(me.max_hp, 120);
        assert_eq!(me.energy, 3);
        assert_eq!(me.level_truth, Some(55), "ADR-338 等级真值必须落到引擎");
        assert_eq!(me.spec.name, "我方甲改");
        assert_eq!(state.sides[0].current_idx, 1, "出战位切到 2 号槽（0-based 1）");

        let foe = &state.sides[1].pets[0];
        assert!(foe.fainted);
        assert_eq!(foe.current_hp, 0, "阵亡先置 0，再被 hp 覆盖也仍是 0");
        assert!(foe.faint_accounted, "单一计账点标记必须置位（ADR-132）");
    }

    /// 重复注入同一帧：数值不变、等级不重复计数（幂等）。
    #[test]
    fn wire_reinject_is_idempotent() {
        let mut state = wire_state();
        let v = serde_json::json!({
            "myIndex": 0,
            "sides": {"my": [{"slot": 1, "hp": 50, "level": 40}]}
        });
        let first = apply_truth_wire(&mut state, &v);
        assert_eq!(first.level_truth_set, 1);
        let second = apply_truth_wire(&mut state, &v);
        assert_eq!(second.applied, 1, "行仍被处理（幂等写入，不重复计数）");
        assert_eq!(second.level_truth_set, 0, "等级值未变化 ⇒ 不再计数");
        assert_eq!(state.sides[0].pets[0].current_hp, 50);
        assert_eq!(state.sides[0].pets[0].level_truth, Some(40));
    }

    /// 占位槽与越界槽**不接收**真值（L1-019：未知不得被写成假具体值）。
    #[test]
    fn wire_skips_placeholder_and_out_of_range() {
        let mut state = wire_state();
        state.sides[1].pets[0].is_placeholder = true;
        let v = serde_json::json!({
            "myIndex": 0,
            "sides": {
                "enemy": [{"slot": 1, "hp": 1, "name": "假名"}],
                "my": [{"slot": 9, "hp": 1}]
            }
        });
        let r = apply_truth_wire(&mut state, &v);
        assert_eq!(r.applied, 0);
        assert_eq!(state.sides[1].pets[0].current_hp, 110, "占位槽 HP 不动");
        assert_eq!(state.sides[1].pets[0].spec.name, "敌方甲");
    }

    /// 胜负回正：敌方全占位（大师以下隐藏局）**不得**判我方胜（报错 61 回归）。
    #[test]
    fn wire_winner_does_not_set_on_unknown_side() {
        let mut state = wire_state();
        for p in state.sides[1].pets.iter_mut() {
            p.is_placeholder = true;
            p.fainted = true;
        }
        let r = apply_truth_wire(&mut state, &serde_json::json!({"myIndex": 0}));
        assert_eq!(r.winner_cleared, 0);
        assert_eq!(state.winner, None, "对手阵容未揭示 ⇒ 禁止判负");
    }

    /// 影子仿真误置 winner（双方仍有存活）⇒ 协议真值清除（引擎冻结根因）。
    #[test]
    fn wire_winner_cleared_when_both_sides_alive() {
        let mut state = wire_state();
        state.winner = Some(1);
        let r = apply_truth_wire(&mut state, &serde_json::json!({"myIndex": 0}));
        assert_eq!(r.winner_cleared, 1);
        assert_eq!(state.winner, None);
    }

    /// 出战位守卫：阵亡槽不切（与 wasm「卡面出战」的差异已登记，不在核心二选一）。
    #[test]
    fn active_slot_guard_skips_fainted() {
        let mut state = wire_state();
        state.sides[0].pets[1].fainted = true;
        assert!(!apply_active_slot(&mut state, 0, 1), "阵亡槽不切");
        assert_eq!(state.sides[0].current_idx, 0);
        state.sides[0].pets[1].fainted = false;
        assert!(apply_active_slot(&mut state, 0, 1));
        assert_eq!(state.sides[0].current_idx, 1);
        assert!(!apply_active_slot(&mut state, 0, 1), "同槽重复切不算变更");
    }

    // ── 身份解析（D1）──────────────────────────────────────────────────────

    fn pets3() -> Vec<PetBattleState> {
        build_side(
            0,
            &[
                pet("甲", 100, &[]),
                pet("乙", 90, &[]),
                pet("丙甲", 80, &[]),
            ],
            Some(0),
        )
        .pets
    }

    fn no_aliases() -> std::collections::HashMap<(usize, String), usize> {
        std::collections::HashMap::new()
    }

    /// 实体锚精确命中：身份键优先于名字/槽位。
    #[test]
    fn resolve_prefers_entity_anchor() {
        let pets = pets3();
        let mut anchors = EntityAnchors::new();
        assert!(anchors.bind(0, 2, 777));
        let (r, rc) = resolve_row(
            0,
            &pets,
                anchors.as_map(),
            &[],
            &no_aliases(),
            &RowKey {
                entity_id: Some(777),
                slot: Some(1), // 槽位指向 0 号，但实体锚指向 2 号 ⇒ 实体胜
                name: Some("甲"),
                index: None,
            },
        );
        assert_eq!(
            r,
            RowResolution::Resolved { slot: 2, via: ResolvedVia::Entity }
        );
        assert!(rc.entity_row_hit);
        assert!(rc.backfill.is_none());
    }

    /// 本拍新增锚（pending）也能命中——不必等写回锚表。
    #[test]
    fn resolve_sees_pending_anchor() {
        let pets = pets3();
        let pending = vec![((0usize, 1usize), 4242u64)];
        let empty = EntityAnchors::new();
        let (r, _) = resolve_row(
            0,
            &pets,
            empty.as_map(),
            &pending,
            &no_aliases(),
            &RowKey {
                entity_id: Some(4242),
                ..Default::default()
            },
        );
        assert_eq!(
            r,
            RowResolution::Resolved { slot: 1, via: ResolvedVia::Entity }
        );
    }

    /// 行带实体但该槽无锚 ⇒ 回填交回调用方（不覆盖别人的锚）。
    #[test]
    fn resolve_reports_backfill_and_conflicts() {
        let pets = pets3();
        let anchors = EntityAnchors::new();
        let (r, rc) = resolve_row(
            0,
            &pets,
                anchors.as_map(),
            &[],
            &no_aliases(),
            &RowKey {
                entity_id: Some(11),
                index: Some(1),
                ..Default::default()
            },
        );
        assert_eq!(
            r,
            RowResolution::Resolved { slot: 1, via: ResolvedVia::Index }
        );
        assert_eq!(rc.backfill, Some(11), "无锚 ⇒ 应交回调用方登记");

        // 该槽已绑别的实体 ⇒ 冲突计数、不覆盖、实体链仍按表走（找不到 = Entity 未命中）
        let mut anchors2 = EntityAnchors::new();
        anchors2.bind(0, 1, 99);
        let (r2, rc2) = resolve_row(
            0,
            &pets,
                anchors2.as_map(),
            &[],
            &no_aliases(),
            &RowKey {
                entity_id: Some(11),
                index: Some(1),
                ..Default::default()
            },
        );
        assert_eq!(
            r2,
            RowResolution::Resolved { slot: 1, via: ResolvedVia::Index }
        );
        assert!(rc2.entity_conflict);
        assert!(rc2.backfill.is_none(), "冲突时不得覆盖已有锚");
    }

    /// 名字链：台账 > 精确 > 唯一包含；互含歧义不猜。
    #[test]
    fn resolve_name_chain_and_ambiguity() {
        let pets = pets3();
        let anchors = EntityAnchors::new();
        let mut aliases = no_aliases();
        aliases.insert((0usize, "旧名".to_string()), 0usize);

        let via = |name: &'static str, aliases: &std::collections::HashMap<(usize, String), usize>| {
            resolve_row(
                0,
                &pets,
                anchors.as_map(),
                &[],
                aliases,
                &RowKey {
                    name: Some(name),
                    ..Default::default()
                },
            )
            .0
        };
        assert_eq!(
            via("旧名", &aliases),
            RowResolution::Resolved { slot: 0, via: ResolvedVia::Alias }
        );
        assert_eq!(
            via("乙", &aliases),
            RowResolution::Resolved { slot: 1, via: ResolvedVia::NameExact }
        );
        // 「丙」只出现在「丙甲」里 ⇒ 唯一包含命中
        assert_eq!(
            via("丙", &aliases),
            RowResolution::Resolved { slot: 2, via: ResolvedVia::NameContained }
        );
        // 「甲」同时精确命中 0 号与互含 2 号（丙甲）——精确优先，不判歧义
        assert_eq!(
            via("甲", &aliases),
            RowResolution::Resolved { slot: 0, via: ResolvedVia::NameExact }
        );
        // 「丁」谁都不含 ⇒ 未绑定
        assert_eq!(
            via("丁", &aliases),
            RowResolution::Unbound(UnboundReason::NameAmbiguous)
        );
    }

    /// 同名双宠分流：名字命中槽已绑别的实体、行下标槽无锚 ⇒ 改道行下标槽。
    #[test]
    fn resolve_redirects_same_name_to_row_index() {
        let pets = pets3();
        let mut anchors = EntityAnchors::new();
        anchors.bind(0, 0, 500); // 0 号已绑实体 500
        let (r, rc) = resolve_row(
            0,
            &pets,
                anchors.as_map(),
            &[],
            &no_aliases(),
            &RowKey {
                entity_id: Some(600),
                index: Some(2),   // 行下标指向 2 号（无锚）
                name: Some("甲"), // 名字精确命中 0 号（已绑 500）
                ..Default::default()
            },
        );
        assert_eq!(
            r,
            RowResolution::Resolved { slot: 2, via: ResolvedVia::Index },
            "名字槽已被别的实体占用 ⇒ 按行下标分流，不写串同名双宠"
        );
        assert!(rc.entity_conflict);
        assert_eq!(rc.backfill, Some(600));
    }

    /// ffi 口径：只给槽位（1-based）；没给槽位 = 无身份键；越界 = OutOfRange。
    #[test]
    fn resolve_slot_only_policy() {
        let pets = pets3();
        let anchors = EntityAnchors::new();
        let run = |slot: Option<usize>| {
            resolve_row(
                0,
                &pets,
                anchors.as_map(),
                &[],
                &no_aliases(),
                &RowKey::slot_only(slot),
            )
            .0
        };
        assert_eq!(
            run(Some(2)),
            RowResolution::Resolved { slot: 1, via: ResolvedVia::Slot }
        );
        assert_eq!(
            run(None),
            RowResolution::Unbound(UnboundReason::NoIdentityKey)
        );
        assert_eq!(
            run(Some(9)),
            RowResolution::Unbound(UnboundReason::OutOfRange)
        );
    }

    // ── 闸 1 离线入口（ADR-329 §2 验收）────────────────────────────────────

    fn row(slot: usize, hp: Option<i32>, hp_max: i32, fainted: Option<bool>) -> TruthRow {
        TruthRow {
            slot: Some(slot),
            hp,
            hp_max: Some(hp_max),
            fainted,
            name: Some(format!("槽{slot}")),
            ..Default::default()
        }
    }

    /// 不朽（骨龙线）协议注入阵亡：照常扣 1 魔力——与引擎 faint_handler 同源
    /// （官方文本「力竭4回合后复活。」无减免；协议链曾与引擎一起漏在这条上，
    /// 2026-12-23 实机报障修，见规则卡 `rule-faint-life-loss`）。
    #[test]
    fn wire_faint_bu_xiu_costs_one_life() {
        let mut state = wire_state();
        state.sides[0].pets[0].spec.name = "寂灭骨龙".to_string();
        state.sides[0].pets[0].spec.trait_name = Some("不朽".to_string());
        let v = serde_json::json!({
            "myIndex": 0,
            "sides": { "my": [ {"slot": 1, "hp": 0, "fainted": true} ] }
        });
        let receipt = apply_truth_wire(&mut state, &v);
        assert_eq!(receipt.faints_accounted, 1, "阵亡转移应计账");
        assert_eq!(
            state.sides[0].lives,
            3,
            "不朽注入阵亡照常扣 1 魔力（基线 4→3）"
        );
        assert!(
            state.sides[0].pets[0].faint_accounted,
            "单一计账点标记置位，防引擎链二次扣减"
        );
    }

    /// ADR-459 P2-1：协议技能回合态（READY/IN_CD + 蓄力）重锚到引擎。
    #[test]
    fn skill_runtime_reanchors_cooldown_and_charging() {
        let mut st = wire_state();
        let skill = |name: &str, defense: bool, self_cd: i32| {
            crate::models::battle_skill_spec::BattleSkillSpec {
                id: name.to_string(),
                name: name.to_string(),
                category: if defense { "defense".to_string() } else { "physical".to_string() },
                self_cooldown: self_cd,
                ..Default::default()
            }
        };
        st.sides[0].pets[0].spec.skills = vec![skill("入梦", false, 2), skill("撞击", false, 0)];
        let mut f = TruthFrame::default();
        let mut r = row(1, Some(100), 100, Some(false));
        r.skill_runtime = TruthSkillRuntime {
            observed: true,
            charging_skill_id: Some(0),
            charging_skill_name: None,
            skills: vec![
                TruthSkillRuntimeSkill {
                    name: Some("入梦".into()),
                    skill_id: Some(1),
                    state: Some(SKILL_STATE_IN_CD),
                    cd_round: Some(99),
                },
                TruthSkillRuntimeSkill {
                    name: Some("撞击".into()),
                    skill_id: Some(2),
                    state: Some(SKILL_STATE_READY),
                    cd_round: Some(0),
                },
            ],
        };
        f.my = vec![r];
        let receipt = apply_truth_frame(&mut st, &f);
        let pet = &st.sides[0].pets[0];
        assert_eq!(pet.skill_cooldowns.get("入梦"), Some(&2), "缺失冷却时按引擎规则 self_cooldown 补");
        assert!(!pet.skill_cooldowns.contains_key("撞击"));
        assert_eq!(pet.charging_skill_index, None);
        assert_eq!(receipt.skill_runtime_updates.len(), 1);
        let rt = receipt.skill_runtime_updates[0].2;
        assert!(rt.observed && !rt.cooldown_missing && !rt.charging_missing, "{rt:?}");

        // 次帧 READY 清冷却；protocol 蓄力 id → 技能名解析到运行时下标。
        f.my[0].skill_runtime.skills[0].state = Some(SKILL_STATE_READY);
        f.my[0].skill_runtime.charging_skill_id = Some(42);
        f.my[0].skill_runtime.charging_skill_name = Some("入梦".into());
        let receipt2 = apply_truth_frame(&mut st, &f);
        let pet = &st.sides[0].pets[0];
        assert!(!pet.skill_cooldowns.contains_key("入梦"), "READY 必须清掉旧冷却");
        assert_eq!(pet.charging_skill_index, Some(0));
        assert!(!receipt2.skill_runtime_updates[0].2.charging_missing);
    }

    /// 观测到但解析不了/缺字段 ⇒ 显式 missing 标记（军师据此 state_incomplete，不猜）。
    #[test]
    fn skill_runtime_missing_flags_unmapped_in_cd_and_charging() {
        let mut st = wire_state();
        let mut f = TruthFrame::default();
        let mut r = row(1, Some(100), 100, Some(false));
        r.skill_runtime = TruthSkillRuntime {
            observed: true,
            charging_skill_id: Some(77),
            charging_skill_name: None,
            skills: vec![TruthSkillRuntimeSkill {
                name: Some("不存在的技能".into()),
                skill_id: Some(9),
                state: Some(SKILL_STATE_IN_CD),
                cd_round: None,
            }],
        };
        f.my = vec![r];
        let receipt = apply_truth_frame(&mut st, &f);
        let rt = receipt.skill_runtime_updates[0].2;
        assert!(rt.observed);
        assert!(rt.cooldown_missing, "IN_CD 技能无法映射必须标记缺失");
        assert!(rt.charging_missing, "蓄力 id 无法解析必须标记缺失");
    }

    /// `skillRuntime` JSON 契约解析：缺省 = 未观测；有值则解析状态/蓄力。
    #[test]
    fn truth_row_parses_skill_runtime_json() {
        let row = serde_json::json!({
            "name": "迪莫",
            "skillRuntime": {
                "observed": true,
                "chargingSkillId": 42,
                "chargingSkillName": "入梦",
                "skills": [
                    {"skillId": 7170300, "name": "入梦", "state": 2, "cdRound": 8}
                ]
            }
        });
        let parsed = TruthRow::from_json(&row);
        assert!(parsed.skill_runtime.observed);
        assert_eq!(parsed.skill_runtime.charging_skill_id, Some(42));
        assert_eq!(parsed.skill_runtime.charging_skill_name.as_deref(), Some("入梦"));
        assert_eq!(parsed.skill_runtime.skills.len(), 1);
        assert_eq!(parsed.skill_runtime.skills[0].state, Some(SKILL_STATE_IN_CD));
        assert_eq!(parsed.skill_runtime.skills[0].cd_round, Some(8));
        let bare = TruthRow::from_json(&serde_json::json!({"name": "迪莫"}));
        assert!(!bare.skill_runtime.observed);
    }

    /// 帧带 `turn` 时只前进不后退（与 1a 会话语义一致）。
    #[test]
    fn frame_turn_advances_only_forward() {
        let mut st = wire_state();
        let mut f = TruthFrame::default();
        f.turn = Some(3);
        assert_eq!(apply_truth_frame(&mut st, &f).turn_set, 1);
        assert_eq!(st.turn, 3);
        assert_eq!(apply_truth_frame(&mut st, &f).turn_set, 0, "同值不重复计");
        f.turn = Some(2);
        assert_eq!(apply_truth_frame(&mut st, &f).turn_set, 0, "回退不写");
        assert_eq!(st.turn, 3);
    }

    /// `myIndex=1` 时 My/Enemy 标签必须跟着换（sides[1] 是我方）。
    #[test]
    fn snapshot_labels_sides_by_my_index() {
        let mut st = wire_state();
        st.sides[0].pets[0].current_hp = 11; // sides[0] = 敌方（myIndex=1）
        st.sides[1].pets[0].current_hp = 22; // sides[1] = 我方
        let snap = snapshot_of_state(&st, 1);
        let my = snap
            .hp
            .iter()
            .find(|h| h.side == Side::My && h.slot == 0)
            .expect("我方 0 槽");
        assert_eq!(my.hp, 22, "My 必须落在 sides[1]");
        let foe = snap
            .hp
            .iter()
            .find(|h| h.side == Side::Enemy && h.slot == 0)
            .expect("敌方 0 槽");
        assert_eq!(foe.hp, 11);
    }

    /// 首帧即名单：行数 = 槽数、`hpMax` 为初始 HP、`activeSlots` 为开局的在场位。
    #[test]
    fn init_state_from_frame_builds_roster() {
        let frame = TruthFrame {
            my_index: 0,
            turn: None,
            my: vec![row(1, Some(70), 100, None), row(2, None, 90, None)],
            enemy: vec![row(1, None, 110, None)],
            my_active: Some(2),
            enemy_active: None,
            weather: None,
        };
        let st = init_state_from_frame(&frame);
        assert_eq!(st.sides[0].pets.len(), 2);
        assert_eq!(st.sides[0].pets[0].max_hp, 100);
        assert_eq!(st.sides[0].pets[0].current_hp, 100, "建侧时当前 HP = 上限");
        assert_eq!(st.sides[0].current_idx, 1, "activeSlots 2 ⇒ 0-based 1");
        assert_eq!(st.sides[1].pets.len(), 1);
    }

    /// 快照 JSON：六域键齐全、Unknown 带原因（下游据此判「没观测到」而不是「是 0」）。
    #[test]
    fn snapshot_json_has_six_domains() {
        let st = init_state_from_frame(&TruthFrame::from_json(&serde_json::json!({
            "myIndex": 0,
            "sides": {"my": [{"slot": 1, "hpMax": 100, "name": "甲", "level": 55}],
                      "enemy": [{"slot": 1, "hpMax": 90, "name": "乙"}]}
        })));
        let mut st = st;
        let mut f = TruthFrame::default();
        f.turn = Some(4);
        apply_truth_frame(&mut st, &f);
        let v = snapshot_of_state(&st, 0).to_json();
        assert_eq!(v["schema"], SCHEMA);
        assert_eq!(v["turn"]["status"], "known");
        assert_eq!(v["turn"]["value"], 4);
        assert_eq!(v["myOnField"]["status"], "known");
        assert_eq!(v["hp"].as_array().map(Vec::len), Some(2));
        assert!(v["deaths"].as_array().unwrap().is_empty());
        // 首帧行没带技能 ⇒ 技能面 Unknown + 原因
        let faces = v["skillFace"].as_array().unwrap();
        assert_eq!(faces.len(), 2);
        assert_eq!(faces[0]["status"], "unknown");
        assert_eq!(faces[0]["reason"], "skill_face_unavailable");
    }

    /// **跨模型一致**：同一组事实分别走 1a 会话（`apply_turn`）与生产线形路径
    ///（`apply_truth_frame`），六域必须一致——否则闸 1 读到的与生产不是同一个世界。
    #[test]
    fn wire_and_session_models_agree_on_shared_domains() {
        let init = ProtocolInit {
            my: vec![pet("甲", 100, &[]), pet("乙", 90, &[])],
            enemy: vec![pet("丙", 110, &[])],
            my_on_field: Some(0),
            enemy_on_field: Some(0),
        };
        let (mut sess, _) = ProtocolSession::start(&init);
        sess.apply_turn(&TurnFacts {
            turn: 3,
            my_on_field: Some(1),
            enemy_on_field: Some(0),
            hp: vec![(Side::My, 0, 40), (Side::Enemy, 0, 0)],
            deaths: vec![(Side::Enemy, 0)],
        });
        let a = sess.truth_snapshot();

        let frame = TruthFrame {
            my_index: 0,
            turn: Some(3),
            my: vec![row(1, Some(40), 100, None), row(2, None, 90, None)],
            enemy: vec![row(1, Some(0), 110, Some(true))],
            my_active: Some(2),
            enemy_active: Some(1),
            weather: None,
        };
        let mut st = init_state_from_frame(&frame);
        apply_truth_frame(&mut st, &frame);
        let b = snapshot_of_state(&st, 0);

        assert_eq!(a.turn, b.turn, "回合域");
        assert_eq!(a.my_on_field, b.my_on_field, "我方在场域");
        assert_eq!(a.enemy_on_field, b.enemy_on_field, "敌方在场域");
        assert_eq!(a.hp, b.hp, "HP 域");
        assert_eq!(a.deaths, b.deaths, "阵亡域");
        assert_eq!(a.skill_face, b.skill_face, "技能面域");
    }

    /// ADR-401 批B-2：状态系映射单点——命中三族（含变体位），其余一律 None（不猜）。
    #[test]
    fn protocol_status_buff_mapping() {
        use crate::models::status_effect::StatusType;
        assert_eq!(status_type_of_protocol_buff(20070010), Some(StatusType::Poison));
        assert_eq!(status_type_of_protocol_buff(20070020), Some(StatusType::Burn));
        assert_eq!(status_type_of_protocol_buff(20580010), Some(StatusType::Freeze));
        // 变体位（id % 10 != 0）同族命中（协议可能下发变体 id）
        assert_eq!(status_type_of_protocol_buff(20070011), Some(StatusType::Poison));
        assert_eq!(status_type_of_protocol_buff(20580011), Some(StatusType::Freeze));
        // 非状态族 ⇒ None（不猜；其余机制族走各自批）
        assert_eq!(status_type_of_protocol_buff(20030390), None);
        assert_eq!(status_type_of_protocol_buff(23000100), None);
        assert_eq!(status_type_of_protocol_buff(20170880), None);
    }

    /// ADR-429 批 2：行级效果 + 顶层天气经线形真值入口落引擎（JSON → BattleState）。
    #[test]
    fn wire_effects_and_weather_into_engine() {
        use crate::models::battle_state::Weather;
        use crate::models::status_effect::StatusType;
        use crate::models::team_mark::MarkType;
        let mut state = wire_state();
        // 能耗覆写按技能名键 ⇒ 夹具先给 0 号宠一个技能（wire_state 默认空技能面）。
        state.sides[0].pets[0].spec.skills = vec![crate::models::battle_skill_spec::BattleSkillSpec {
            name: "撞击".to_string(),
            ..Default::default()
        }];
        let v = serde_json::json!({
            "myIndex": 0,
            "weather": {"key": "rain", "expireRound": 50},
            "sides": {
                "my": [{
                    "slot": 1,
                    "hp": 64,
                    "effects": [
                        {"id": 20070010, "stacks": 2, "name": "中毒"},
                        {"id": 20010010, "stacks": 1},
                        {"id": 20320070, "stacks": 3},
                    ]
                }],
                "enemy": [{
                    "slot": 1,
                    "effects": [
                        {"id": 20010030, "stacks": 2},
                        {"id": 99999999, "stacks": 1, "name": "未知效果"},
                    ]
                }]
            }
        });
        let r = apply_truth_wire(&mut state, &v);
        // 我方：中毒 + 能力等级 + 湿族（含能耗）= 3；敌方：能力等级不入 ⇒ 0；未映射 1。
        assert_eq!(r.effects_applied, 3);
        assert_eq!(r.effects_unmapped, 1, "未知 id 留痕");
        // 天气落引擎。
        assert_eq!(state.weather, Weather::Rain);
        assert_eq!(state.weather_turns, 50);
        // 我方 0 号（在场）：中毒 2 层 + 湿印记（侧级）+ 能耗 -3。
        let me = &state.sides[0].pets[0];
        assert_eq!(
            me.status_effects
                .iter()
                .find(|s| s.r#type == StatusType::Poison)
                .map(|s| s.stacks),
            Some(2)
        );
        assert_eq!(
            me.skill_overrides.get("撞击").map(|o| o.cost_delta),
            Some(-3)
        );
        assert_eq!(
            state.sides[0].pos_mark.as_ref().map(|m| (m.r#type, m.stacks)),
            Some((MarkType::Wet, 3))
        );
        // 敌方 0 号：能力等级未注入（观测反解通道防双计），未映射不动。
        assert!(state.sides[1].pets[0].buffs.is_empty());
        // 未建模天气键不写。
        let v2 = serde_json::json!({"myIndex": 0, "weather": {"key": "dreamland"}});
        let _ = apply_truth_wire(&mut state, &v2);
        assert_eq!(state.weather, Weather::Rain, "未建模键拒写");
    }

    /// ADR-588：wire 行路径敌方能力等级不写引擎，只进回执 `enemy_stage_updates`
    /// （会话侧同一账本单点落账；快照缺席清旧）。
    #[test]
    fn wire_enemy_stat_stages_staged_in_receipt_without_engine_write() {
        use crate::calibration::EnemyStatStageLedger;
        use crate::models::buff::{BuffKey, BuffType};
        let mut state = wire_state();
        let v = serde_json::json!({
            "myIndex": 0,
            "sides": {
                "my": [{
                    "slot": 1,
                    "effects": [{"id": 20010010, "stacks": 2}]
                }],
                "enemy": [{
                    "slot": 1,
                    "effects": [
                        {"id": 20010070, "stacks": 3},
                        {"id": 20010100, "stacks": 2},
                        {"id": 20010091, "stacks": 1}
                    ]
                }]
            }
        });
        let r = apply_truth_wire(&mut state, &v);
        assert_eq!(r.effects_applied, 1, "仅我方能力等级计 applied");
        // 我方照旧入引擎
        let my_typed = BuffKey::Typed {
            buff_type: BuffType::Attack,
            halved: false,
            source: Some("protocol".to_string()),
            from_trait: false,
        };
        assert_eq!(
            state.sides[0].pets[0].buffs.get(&my_typed).map(|e| e.stacks),
            Some(2)
        );
        // 敌方引擎态保持恒空；净层数只进回执暂存更新
        assert!(state.sides[1].pets[0].buffs.is_empty(), "敌方引擎态 buffs 恒空");
        assert_eq!(r.enemy_stage_updates.len(), 1, "敌方行一条暂存更新");
        let (side, slot, stash) = r.enemy_stage_updates[0];
        assert_eq!((side, slot), (1, 0));
        assert_eq!((stash.defense, stash.speed), (-3, 1), "物防 -3、速度 +2−1=+1");

        // 会话侧落账（快照清写）：下一帧该宠无 effects ⇒ 回执全 0 ⇒ 账本清旧
        let mut ledger = EnemyStatStageLedger::default();
        for (s, p, st) in &r.enemy_stage_updates {
            ledger.record_pet(*s, *p, *st);
        }
        assert_eq!(
            ledger.get(1, 0).map(|s| (s.defense, s.speed)),
            Some((-3, 1))
        );
        let v2 = serde_json::json!({
            "myIndex": 0,
            "sides": {"enemy": [{"slot": 1, "hp": 50}]}
        });
        let r2 = apply_truth_wire(&mut state, &v2);
        for (s, p, st) in &r2.enemy_stage_updates {
            ledger.record_pet(*s, *p, *st);
        }
        assert!(ledger.get(1, 0).is_none(), "快照缺席清旧暂存");
    }

    /// 2026-12-25：协议中毒印记（20070011/12）→ 侧级 MarkType::Poison（队伍级），
    /// 不写成精灵级中毒状态；快照随后不含毒印 ⇒ 按快照清除。
    #[test]
    fn wire_poison_mark_routes_to_side_mark_not_pet_status() {
        use crate::models::status_effect::StatusType;
        use crate::models::team_mark::MarkType;
        let mut state = wire_state();
        let v = serde_json::json!({
            "myIndex": 0,
            "sides": {
                "my": [],
                "enemy": [{
                    "slot": 1,
                    "effects": [{"id": 20070011, "stacks": 3, "name": "中毒印记"}]
                }]
            }
        });
        let r = apply_truth_wire(&mut state, &v);
        assert_eq!(r.effects_applied, 1);
        assert_eq!(state.sides[1].stacks_of(MarkType::Poison), 3);
        assert!(
            !state.sides[1].pets[0]
                .status_effects
                .iter()
                .any(|s| s.r#type == StatusType::Poison),
            "毒印不得写成宠物级中毒状态"
        );
        // 下一帧带别的效果（无 20070011/12）⇒ 快照权威清除毒印。
        let v2 = serde_json::json!({
            "myIndex": 0,
            "sides": {
                "my": [],
                "enemy": [{
                    "slot": 1,
                    "effects": [{"id": 20070020, "stacks": 1, "name": "灼烧"}]
                }]
            }
        });
        let _ = apply_truth_wire(&mut state, &v2);
        assert_eq!(state.sides[1].stacks_of(MarkType::Poison), 0);
    }

    /// 2026-12-25：FFI 真值帧切出战位（旧宠存活）必须补跑换人阶段钩子——
    /// 落雷每次入场即时 +40 不得因 apply_active_slot 直切 current_idx 而丢失。
    #[test]
    fn truth_frame_active_switch_runs_entry_hooks() {
        let my = build_side(
            0,
            &[pet("我方甲", 100, &[]), pet("我方乙", 90, &["落雷"])],
            Some(0),
        );
        let enemy = build_side(1, &[pet("敌方甲", 110, &[])], Some(0));
        let mut state = BattleState::default();
        state.sides = vec![my, enemy];
        let engine = crate::engine::battle_engine::BattleEngine::new(None, None, |_a, _b| 1.0);
        let mut frame = TruthFrame::default();
        frame.my_active = Some(2); // 1-based 槽 2 → 引擎下标 1
        let receipt = apply_truth_frame_with_switch_hooks(&mut state, &engine, &frame);
        assert_eq!(receipt.active_set, 1);
        assert_eq!(state.sides[0].current_idx, 1);
        let delta = state.sides[0].pets[1]
            .skill_overrides
            .get("落雷")
            .map(|o| o.power_delta)
            .unwrap_or(0);
        assert_eq!(delta, 40, "FFI 主动换入应补触发落雷入场 +40");
    }

    /// ADR-560/564：协议 skillState 槽位号重锚 `skill_slot_order`（1..=4 携带技号位，
    /// 0/12/13 等非携带位忽略）；只有覆盖完整携带四技的快照才覆盖号位序。
    #[test]
    fn skill_slot_order_obs_reorders_carried_skills_by_protocol_slot() {
        let spec = BattlePetSpec {
            id: "p0".into(),
            name: "甲".into(),
            skills: vec![
                crate::models::battle_skill_spec::BattleSkillSpec { id: "s_a".into(), name: "甲技".into(), ..Default::default() },
                crate::models::battle_skill_spec::BattleSkillSpec { id: "s_b".into(), name: "乙技".into(), ..Default::default() },
                crate::models::battle_skill_spec::BattleSkillSpec { id: "s_c".into(), name: "丙技".into(), ..Default::default() },
                crate::models::battle_skill_spec::BattleSkillSpec { id: "s_d".into(), name: "丁技".into(), ..Default::default() },
                crate::models::battle_skill_spec::BattleSkillSpec { id: "s_t".into(), name: "特性技".into(), ..Default::default() },
            ],
            ..Default::default()
        };
        let mut pet = PetBattleState::new(spec, 0, 300, 10, 10);
        let obs = |name: &str, slot: i32| battle_record::session_replay::SkillStateObs {
            skill_id: None,
            name: Some(name.into()),
            state: None,
            slot: Some(slot),
            cd_round: None,
        };
        let mut row = battle_record::session_replay::PetSkillRuntimeObs {
            side: 0,
            slot: 0,
            skills: vec![
                obs("乙技", 1),
                obs("丙技", 2),
                obs("甲技", 0), // 非携带位 ⇒ 忽略
                obs("特性技", 12), // 特性位 ⇒ 忽略
            ],
            charging_skill_id: None,
            charging_skill_name: None,
        };
        // 快照只观测到 2/4 携带位：不得把子集压成 1/2 号位，保持原序。
        apply_skill_slot_order_obs(&mut pet, &row);
        assert_eq!(pet.skill_slot_order, vec![0, 1, 2, 3, 4]);

        // 覆盖完整携带四技（号位 4=甲技）才按绝对号位重排；特性位 12 忽略并附后。
        row.skills.push(obs("甲技", 4));
        row.skills.push(obs("丁技", 3));
        apply_skill_slot_order_obs(&mut pet, &row);
        assert_eq!(pet.skill_slot_order, vec![1, 2, 3, 0, 4]);
    }
}
