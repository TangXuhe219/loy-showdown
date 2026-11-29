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
//! - **active**（每侧）：**协议 > 视觉**（用户口径 2026-11-03；视觉只作协议缺席时的
//!   缺口填补）：`RoundCreatures.on_field(f70 已知)`（多只取 enter_index 唯一最大）>
//!   `Switch(et=13 to_cluster→roster)` > `Cast(actor_slot→roster cluster)` >
//!   `VisionSkillBar(≥3/4)`。协议类证据无条件压过视觉类；死亡立即清位。
//! - **alive**：`Death`（et=7/dead_info，cluster 或名解析到 roster 宠）= **终态**，
//!   同时 HP 归零；此后 `HpObserved(hp>0)` 不复活（记 `revive_suspect`，冲突显性化）。
//!   `HpObserved(hp==0)` 单独可判死（`dead_by_hp`），但**弱于** Death 终态。
//! - **turns**：0x131a turn 观测构建回合时间区间 `[first_seen_usec, next_turn_first_usec)`；
//!   `turn_at(usec)` = 晚到行归位的主键查询（**取代 3s/6s 时间窗启发式**）。
//! - **skill_face**（一宠一本账，P2）：`f12 carried(≥2)` > `f25 equipped(==4)` >
//!   `et35 SkillBar(≥4)` > `dynamic(≥4)` > `VisionSkillBar(≥3/4, 30s)`；<4 技残面
//!   只留档不覆盖。键 = cluster（roster 提供 cluster→entity→name）。
//!
//! ## 决策/执行分离
//!
//! 本模块只产出**快照**（`BattleTruth::snapshot_json`）；行文文本、人工修正、横幅仲裁
//! 等显示层关注点留在 TS（对快照行操作，不参与真相归约）。视觉链（P3）经
//! `TruthEvent::VisionSkillBar` 降级为**证据**——错识别只降置信度，永不直写显示态。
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
}

fn is_zero(v: &u64) -> bool {
    *v == 0
}
fn option_is_none<T>(v: &Option<T>) -> bool {
    v.is_none()
}

/// 出战位证据（时间近者优先；同级按类型优先级，见模块注释）。
#[derive(Debug, Clone)]
enum ActiveEvidence {
    /// 0x131a creature：f70 已知的 on_field（enter_index 唯一最大者）。
    OnField { pet: PetRef, enter_index: Option<u64>, at: u64 },
    /// et=13 换人（to_cluster → roster 宠）。
    Switch { pet: PetRef, at: u64 },
    /// et=1 施放 actorSlot（簇）→ roster 宠（最弱证据）。
    Cast { pet: PetRef, at: u64 },
    /// 视觉技能栏 4 技唯一匹配（P3 证据通道；30s 时效）。
    VisionSkillBar { pet: PetRef, matched: u8, total: u8, at: u64 },
}

impl ActiveEvidence {
    fn at(&self) -> u64 {
        match self {
            ActiveEvidence::OnField { at, .. }
            | ActiveEvidence::Switch { at, .. }
            | ActiveEvidence::Cast { at, .. }
            | ActiveEvidence::VisionSkillBar { at, .. } => *at,
        }
    }
    /// 证据类型优先级（**用户口径 2026-11-03：协议 > 视觉**——协议帧是最高真值，
    /// 视觉技能栏只在协议缺席时填补缺口；数值大者优先）。
    fn rank(&self) -> u8 {
        match self {
            ActiveEvidence::OnField { .. } => 4,
            ActiveEvidence::Switch { .. } => 3,
            ActiveEvidence::Cast { .. } => 2,
            ActiveEvidence::VisionSkillBar { .. } => 1,
        }
    }
    fn is_vision(&self) -> bool {
        matches!(self, ActiveEvidence::VisionSkillBar { .. })
    }
    fn pet(&self) -> &PetRef {
        match self {
            ActiveEvidence::OnField { pet, .. }
            | ActiveEvidence::Switch { pet, .. }
            | ActiveEvidence::Cast { pet, .. }
            | ActiveEvidence::VisionSkillBar { pet, .. } => pet,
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
}

/// 技能面账本条目（一宠一本账；P2）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillFace {
    pub pet: String,
    pub cluster: u64,
    pub ids: Vec<u64>,
    pub source: &'static str,
    /// `f12/f25/et35/dynamic(≥4)` 为确认；`vision(≥3/4)` 30s 时效内确认。
    pub confirmed: bool,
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
}

/// 对局真相状态机（事件进、快照出；纯内存，无 IO）。
#[derive(Debug, Default)]
pub struct BattleTruth {
    epoch: u64,
    /// roster 行（按插入序 = 0x3bc/0x132c 槽序；name 为当前有效名）。
    pets: Vec<PetRow>,
    /// cluster → pets 下标（0x132c 覆盖时更新）。
    by_cluster: HashMap<u64, usize>,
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
    /// 技能面账本（键 = cluster）。
    skill_faces: HashMap<u64, SkillFace>,
}

impl BattleTruth {
    pub fn new() -> Self {
        Self::default()
    }

    /// 新对局（0x3bc）：epoch 推进、真相全清、双侧名单硬复位。
    pub fn new_battle(&mut self, epoch: u64, my: &[String], enemy: &[String]) {
        self.reset_all();
        self.epoch = epoch;
        for name in my {
            self.upsert_pet(PetRef { name: name.clone(), ..Default::default() }, Some(Side::My));
        }
        for name in enemy {
            self.upsert_pet(PetRef { name: name.clone(), ..Default::default() }, Some(Side::Enemy));
        }
    }

    fn reset_all(&mut self) {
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
    }

    /// 宿主层 roster 覆盖入口（0x132c 行：name/cluster/entity；side 由既有锚 join）。
    pub fn upsert_pet_ref(&mut self, name: String, cluster: u64, entity: u64) {
        self.upsert_pet(PetRef { name, cluster, entity, form: String::new() }, None);
    }

    fn upsert_pet(&mut self, r: PetRef, side: Option<Side>) {
        // 命中优先级：cluster > entity > 名字（名字兜底保留槽位，防三锚缺席时丢行）。
        let idx = if r.cluster != 0 {
            self.by_cluster.get(&r.cluster).copied()
        } else if r.entity != 0 {
            self.by_entity.get(&r.entity).copied()
        } else {
            None
        }
        .or_else(|| {
            self.pets.iter().position(|p| !p.name.is_empty() && p.name == r.name)
        });
        match idx {
            Some(i) => {
                let p = &mut self.pets[i];
                if !r.name.is_empty() {
                    p.name = r.name.clone();
                }
                if !r.form.is_empty() {
                    p.form = r.form.clone();
                }
                if r.cluster != 0 {
                    p.cluster = r.cluster;
                    self.by_cluster.insert(r.cluster, i);
                }
                if r.entity != 0 {
                    p.entity = r.entity;
                    self.by_entity.insert(r.entity, i);
                }
                if side.is_some() {
                    p.side = side;
                }
            }
            None => {
                let i = self.pets.len();
                self.pets.push(PetRow {
                    name: r.name.clone(),
                    form: r.form.clone(),
                    cluster: r.cluster,
                    entity: r.entity,
                    side,
                });
                if r.cluster != 0 {
                    self.by_cluster.insert(r.cluster, i);
                }
                if r.entity != 0 {
                    self.by_entity.insert(r.entity, i);
                }
            }
        }
    }

    fn pet_by_cluster(&self, cluster: u64) -> Option<&PetRow> {
        self.by_cluster.get(&cluster).map(|&i| &self.pets[i])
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
                self.upsert_pet(
                    PetRef {
                        name: c.species_or_name(),
                        form: String::new(),
                        cluster: 0,
                        entity: c.entity,
                    },
                    Some(side),
                );
                // 0x1316 同 wrapper 带 f70 在场位 ⇒ 出战证据。
                if c.on_field {
                    self.push_active_evidence(
                        side,
                        ActiveEvidence::OnField {
                            pet: PetRef { name: c.species_or_name(), cluster: 0, entity: c.entity, form: String::new() },
                            enter_index: c.enter_index,
                            at: c.at,
                        },
                    );
                }
            }
        }
    }

    /// 0x131a 回合观测：出战 creature（**整队列表——只认 on_field**）+ HP（battle_attr）。
    pub fn on_round_creatures(&mut self, my_on_field: &[CreatureSnap], enemy: &[CreatureSnap], at: u64) {
        for (list, side) in [(my_on_field, Side::My), (enemy, Side::Enemy)] {
            let on: Vec<&CreatureSnap> = list.iter().filter(|c| c.on_field).collect();
            // 多只 on_field：取 enter_index 唯一最大（最近入场）；并列/缺失 ⇒ 不猜（冲突留原证据）。
            let pick = pick_recent_enter(&on);
            if let Some(c) = pick {
                self.push_active_evidence(
                    side,
                    ActiveEvidence::OnField {
                        pet: PetRef { name: c.species_or_name(), cluster: 0, entity: c.entity, form: String::new() },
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
                    self.upsert_face(c.cluster_hint, &c.species_or_name(), c.carried.clone(), "f12", true);
                }
                // 动态栏（≥4 才确认；<4 残面只留档不覆盖——ADR-258 D3 单源化）。
                if c.dynamic.len() >= 4 && c.cluster_hint != 0 {
                    self.upsert_face(c.cluster_hint, &c.species_or_name(), c.dynamic.clone(), "dynamic", true);
                }
            }
        }
    }

    /// 0x131a 技能池（f25 槽 1..4 携带面）。
    pub fn on_skill_pools(&mut self, pools: &[PoolSnap]) {
        for p in pools {
            if p.equipped.len() == 4 {
                let name = self
                    .pet_by_cluster(p.cluster)
                    .map(|r| r.name.clone())
                    .unwrap_or_default();
                self.upsert_face(p.cluster, &name, p.equipped.clone(), "f25", true);
            }
        }
    }

    /// et=35/20 技能栏（pet_id = 簇 id；<4 残面只留档）。
    pub fn on_skill_bar(&mut self, cluster: u64, ids: &[u64]) {
        if ids.len() < 4 {
            return; // 残面：不覆盖（ADR-258 D3）
        }
        let name = self.pet_by_cluster(cluster).map(|p| p.name.clone()).unwrap_or_default();
        self.upsert_face(cluster, &name, ids.to_vec(), "et35", true);
    }

    /// et=13 换人。
    pub fn on_switch(&mut self, from_cluster: u64, to_cluster: u64, at: u64) {
        let Some(side) = self.side_of_cluster(from_cluster).or_else(|| self.side_of_cluster(to_cluster)) else {
            return;
        };
        if let Some(p) = self.pet_by_cluster(to_cluster) {
            let pet = PetRef { name: p.name.clone(), cluster: to_cluster, entity: p.entity, form: p.form.clone() };
            self.push_active_evidence(side, ActiveEvidence::Switch { pet, at });
        }
    }

    /// et=1 施放（actor_slot = 簇 id；最弱证据）。
    pub fn on_cast(&mut self, actor_slot: u64, at: u64) {
        let Some(side) = self.side_of_cluster(actor_slot) else {
            return;
        };
        if let Some(p) = self.pet_by_cluster(actor_slot) {
            let pet = PetRef { name: p.name.clone(), cluster: actor_slot, entity: p.entity, form: p.form.clone() };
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
        let key = (side, pet_name.clone());
        if !self.dead_keys.contains(&key) {
            self.dead_keys.insert(key.clone());
            self.deaths.push(DeathRecord {
                pet: pet_name.clone(),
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

    /// HP 观测（battle_attr[1]/[25] 等）。死亡终态不复活（revive_suspect 显性化）。
    pub fn note_hp(&mut self, side: Side, name: &str, hp: i64, hp_max: i64) {
        if name.is_empty() || hp_max <= 0 {
            return;
        }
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
    }

    /// 视觉技能栏证据（P3 通道；TS `identifyActivePetFromSkillBar` 唯一匹配后上报）。
    pub fn on_vision_skill_bar(&mut self, side: Side, pet: &str, matched: u8, total: u8, at: u64) {
        if matched < 3 || matched < total.saturating_sub(1) {
            return; // <3/4 不构成证据（不猜）
        }
        let ev = ActiveEvidence::VisionSkillBar {
            pet: PetRef { name: pet.to_string(), ..Default::default() },
            matched,
            total,
            at,
        };
        self.push_active_evidence(side, ev);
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
        match &self.active[idx] {
            Some(cur) => {
                // 时间近者胜；同刻按类型优先级。**旧证据宠已死 ⇒ 无条件让位**。
                let cur_dead = self.dead_keys.contains(&(side, cur.pet().name.clone()));
                // 用户口径 2026-11-03：**协议 > 视觉**——协议类证据无条件压过视觉类
                let replace = cur_dead
                    || (!ev.is_vision() && cur.is_vision())
                    || (ev.is_vision() == cur.is_vision()
                        && (ev.at() > cur.at() || (ev.at() == cur.at() && ev.rank() > cur.rank())));
                if replace {
                    self.active[idx] = Some(ev);
                }
            }
            None => self.active[idx] = Some(ev),
        }
    }

    fn upsert_face(&mut self, cluster: u64, pet: &str, ids: Vec<u64>, source: &'static str, confirmed: bool) {
        if cluster == 0 || ids.is_empty() {
            return;
        }
        let name = if pet.is_empty() {
            self.pet_by_cluster(cluster).map(|p| p.name.clone()).unwrap_or_default()
        } else {
            pet.to_string()
        };
        match self.skill_faces.get_mut(&cluster) {
            // 权威序 f12 > f25 > et35 > dynamic > vision：低权威不覆盖高权威。
            Some(face) => {
                if source_rank(source) >= source_rank(face.source) || !face.confirmed {
                    face.ids = ids;
                    face.source = source;
                    face.confirmed = confirmed;
                    if !name.is_empty() {
                        face.pet = name;
                    }
                }
            }
            None => {
                self.skill_faces.insert(
                    cluster,
                    SkillFace { pet: name, cluster, ids, source, confirmed },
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

    fn active_state(&self, side: Side) -> ActiveState {
        let idx = side_index(side);
        match &self.active[idx] {
            Some(ev) => {
                let confirmed = match ev {
                    ActiveEvidence::VisionSkillBar { at, .. } => {
                        // 30s 时效：过期 = 未确认（视觉证据会过期，协议证据不会）。
                        // 快照无时钟：confirmed 由消费端按 `vision_at` 判时效（见下 vision_at 字段）。
                        let _ = at;
                        true
                    }
                    _ => true,
                };
                ActiveState {
                    pet: ev.pet().name.clone(),
                    confirmed,
                    source: evidence_source(ev),
                }
            }
            None => ActiveState { pet: String::new(), confirmed: false, source: "none" },
        }
    }

    /// 投影当前账本为**一行逐回合事实**（ADR-333 P2；只读、不猜）。
    ///
    /// 槽位 = 该侧在 roster 里的出现序（0 基，与 6 槽界面同序）；`> 5` 或侧别未知的行
    /// **不出现**（宁缺勿错位，L1-019）。`dead` 是**累计**阵亡集合——逐回合增量由
    /// `battle_core::replay_facts::ReplayFacts::ingest_snapshot` 单点做差，避免各宿主
    /// 各写一份 diff（L1-016）。
    pub fn turn_fact(&self, turn: u32) -> TurnFactRow {
        // 侧内槽位表：name → slot（同名多行取首个 = roster 首现）。
        let mut slots: std::collections::HashMap<(Side, &str), u8> = std::collections::HashMap::new();
        let mut counters = [0u8, 0u8];
        for pet in &self.pets {
            let Some(side) = pet.side else { continue };
            let idx = side_index(side);
            let slot = counters[idx];
            counters[idx] = counters[idx].saturating_add(1);
            slots.entry((side, pet.name.as_str())).or_insert(slot);
        }
        let slot_of = |side: Side, name: &str| -> Option<u8> {
            slots
                .get(&(side, name))
                .copied()
                .filter(|slot| *slot <= 5)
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
        // 在场位：active 证据的宠名 → 槽位；未确认/名字不在 roster ⇒ None（不猜 0 号位）。
        let on_field = |side: Side| -> Option<u8> {
            let active = self.active_state(side);
            if !active.confirmed || active.pet.is_empty() {
                return None;
            }
            slot_of(side, &active.pet)
        };
        TurnFactRow {
            turn,
            my_on_field: on_field(Side::My),
            enemy_on_field: on_field(Side::Enemy),
            hp,
            dead,
        }
    }

    /// 快照（camelCase；含 per-field source/confirmed——TS 纯渲染，显示层不再推导真相）。
    pub fn snapshot_json(&self) -> String {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Snap<'a> {
            epoch: u64,
            roster: &'a [PetRow],
            active: ActiveOut,
            deaths: &'a [DeathRecord],
            hp: Vec<HpOut>,
            turns: &'a [TurnInterval],
            current_turn: Option<u32>,
            skill_faces: Vec<&'a SkillFace>,
            /// 视觉 active 证据时刻（消费端判 30s 时效用；None = 协议证据/无证据）。
            vision_active_at: [Option<u64>; 2],
        }
        #[derive(Serialize)]
        struct ActiveOut {
            my: ActiveState,
            enemy: ActiveState,
        }
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct HpOut {
            side: Side,
            pet: String,
            hp: i64,
            hp_max: i64,
        }
        let vision_at = |side: Side| -> Option<u64> {
            match &self.active[side_index(side)] {
                Some(ActiveEvidence::VisionSkillBar { at, .. }) => Some(*at),
                _ => None,
            }
        };
        let snap = Snap {
            epoch: self.epoch,
            roster: &self.pets,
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
            skill_faces: self.skill_faces.values().collect(),
            vision_active_at: [vision_at(Side::My), vision_at(Side::Enemy)],
        };
        serde_json::to_string(&snap).unwrap_or_else(|_| "{}".to_string())
    }
}

fn side_index(side: Side) -> usize {
    match side {
        Side::My => 0,
        Side::Enemy => 1,
    }
}

fn evidence_source(ev: &ActiveEvidence) -> &'static str {
    match ev {
        ActiveEvidence::OnField { .. } => "on_field",
        ActiveEvidence::Switch { .. } => "switch",
        ActiveEvidence::Cast { .. } => "cast",
        ActiveEvidence::VisionSkillBar { .. } => "vision_skill_bar",
    }
}

fn source_rank(source: &str) -> u8 {
    match source {
        "f12" => 5,
        "f25" => 4,
        "et35" => 3,
        "dynamic" => 2,
        "vision" => 1,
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
        bt.upsert_pet(PetRef { name: "迪莫".into(), cluster: 1, entity: 101, form: String::new() }, Some(Side::My));
        bt.upsert_pet(PetRef { name: "溯源钟".into(), cluster: 2, entity: 102, form: String::new() }, Some(Side::My));
        bt.upsert_pet(PetRef { name: "水灵".into(), cluster: 401, entity: 201, form: String::new() }, Some(Side::Enemy));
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
        bt.upsert_face(1, "迪莫", vec![7060130, 7050360, 7030440, 7020840], "dynamic", true);
        bt.on_skill_bar(1, &[7060130, 7050360, 7030440, 7020840, 7080320]); // et35 5技
        bt.upsert_face(1, "迪莫", vec![7060130, 7050360, 7030440, 7020840], "f25", true); // f25 4技
        // et35 残面 <4：不覆盖。
        bt.on_skill_bar(1, &[7060130, 7050360]);
        let s = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        let faces = s["skillFaces"].as_array().unwrap();
        let f = faces.iter().find(|f| f["cluster"] == 1).unwrap();
        assert_eq!(f["source"], "f25"); // f25 覆盖了 et35/dynamic（高权威）
        assert_eq!(f["ids"].as_array().unwrap().len(), 4);
    }

    /// 视觉技能栏证据（P3，用户口径 2026-11-03：**协议 > 视觉**）——
    /// 协议已给出 on_field 时视觉不得覆盖；只在协议缺席时填补缺口。
    #[test]
    fn vision_skill_bar_is_evidence() {
        // ① 协议在场证据存在 ⇒ 视觉不覆盖（协议=迪莫，视觉读到溯源钟 ⇒ 仍迪莫）。
        let mut bt = mk();
        bt.on_round_creatures(
            &[CreatureSnap { species: "迪莫".into(), entity: 101, on_field: true, ..Default::default() }],
            &[],
            1_000,
        );
        bt.on_vision_skill_bar(Side::My, "溯源钟", 4, 4, 2_000);
        let s = serde_json::from_str::<serde_json::Value>(&bt.snapshot_json()).unwrap();
        assert_eq!(s["active"]["my"]["pet"], "迪莫", "协议 on_field > 视觉（用户口径）");
        assert_eq!(s["active"]["my"]["source"], "on_field");
        // ② 协议缺席（无 0x131a/换人/施放证据）⇒ 视觉填补。
        let mut bt2 = mk();
        bt2.on_vision_skill_bar(Side::My, "溯源钟", 4, 4, 2_000);
        let s2 = serde_json::from_str::<serde_json::Value>(&bt2.snapshot_json()).unwrap();
        assert_eq!(s2["active"]["my"]["pet"], "溯源钟", "协议缺席 ⇒ 视觉兜底");
        assert_eq!(s2["active"]["my"]["source"], "vision_skill_bar");
        assert_eq!(s2["visionActiveAt"][0], 2_000);
        // ③ <3/4：不构成证据（不猜）。
        let mut bt3 = mk();
        bt3.on_vision_skill_bar(Side::My, "罗隐", 2, 4, 3_000);
        assert_eq!(bt3.active_state(Side::My).pet, "");
        // ④ 协议证据在后到达 ⇒ 立即压过先到的视觉。
        let mut bt4 = mk();
        bt4.on_vision_skill_bar(Side::My, "罗隐", 4, 4, 1_000);
        bt4.on_round_creatures(
            &[CreatureSnap { species: "迪莫".into(), entity: 101, on_field: true, ..Default::default() }],
            &[],
            5_000,
        );
        assert_eq!(bt4.active_state(Side::My).pet, "迪莫");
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
}
