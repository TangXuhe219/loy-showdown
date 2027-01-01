//! 引擎事件 → `GamescriptEvent` 折叠器（ADR-466 S3 批3 · D8 执行器事件源）。
//!
//! ## 当前实际实现效果
//! - 输入：[BattleState] 引用（决策点最新状态）+ 累积 [BattleEvent] 数组（幂等游标，
//!   调用方传全量、本适配器只消费 `cursor..`）；产出 battle-core
//!   [GamescriptEvent] 流喂入内部 [GamescriptParser]；
//! - **集群空间约定**（parser 要求 members/opponents 不相交；instance_id 双侧同为
//!   槽位+1，直接混用会使 holder 判定翻转——gamescript.rs ADR-454 注）：
//!   剧本执行方（side 0）集群 = `PetBattleState.instance_id`（= 槽位+1，1..6），
//!   对手方（side 1）集群 = `instance_id + 400`（401..406，协议惯例空间）。
//!   JSONL 侧对对手引用统一换算回 instance_id（cluster-400）；
//! - **事件 id 解析**：引擎事件携带 `spec.id`（= `"{精灵名}_{槽位}"`，snapshot
//!   build_pet 单点格式），按当轮 state 重建 spec.id → (side, 集群) 映射；
//!   攻/防双方恒为结算时刻双方在场精灵（skill_phase_resolver 单点语义），
//!   歧义（镜像同名）→ 记 unresolved 缺口**跳过不猜**（L1-019）；
//! - **天气事件跳过**（协议天气 id 映射未定 = DBT-DATA-091② 既有债；禁造 id 或喂
//!   WeatherSet——setup_weather 谓词恒 Unknown 是预期，报告登记）；
//! - **EffectDelta**：status_effects 快照差（每回合 diff 出 stacks 变化的
//!   (effect, target)）；StatusType → 协议效果 id 用 [status_representative_id]
//!   （来源 = battle-core `protocol_apply::status_type_of_protocol_buff` 的已验证
//!   反演，单测锁定），无已验证映射的状态（寄生/眩晕/麻痹）记缺口跳过；
//! - **Energy**：能量快照差（引擎无能量事件）；场末 flush 无 state 时不产
//!   能量/状态差（记缺口）；
//! - **在场差分（主动换人补账）**：引擎只在**强制换人**（faint_handler 单点）产
//!   `Switch` 事件，主动换人（switch_phase_resolver）无事件 → 以 current_idx 差分补
//!   `SwitchIn`（归上一回合语境；强制换人已由事件喂过，parser 幂等不产生重复转移）；
//! - **道具**：`BattleEvent::Resonance`（resonance_type = 归一化键）→
//!   `ResonanceItem{item: 中文名, member}`（键→名映射 = `resonance_type_key`
//!   归一化表的已验证反演：evolution_power→进化之力 / willpower_enhance→愿力强化 /
//!   photosynthesis_heal→光合治愈；未知键记缺口跳过）；
//! - **回合边界**：以最后一条 `PhaseStart{phase_code == "1.5"}`（复活扫描 =
//!   execute_pre_action 首阶段，pre_turn_phase_resolver 单点）为新回合起点，
//!   边界前的积压事件归上一回合、边界后喂 `TurnStart{state.turn}`（runner 决策点
//!   state.turn 已含本次 pre_action；execute 内回合号不变、回合末 +1）。
//!
//! 边界：本模块只折叠，不做任何判定（完成/失效判定全在 parser；L1-016）。

use std::collections::{HashMap, HashSet};

use battle_ai::gamescript_agent::GamescriptEventSource;
use battle_core::gamescript::{
    ClusterId, EffectBindings, GamescriptEvent, GamescriptParser,
};
use battle_core::models::battle_event::BattleEvent;
use battle_core::models::battle_state::BattleState;
use battle_core::models::status_effect::StatusType;

type IdMap = HashMap<String, Vec<(usize, ClusterId)>>;

/// 侧内槽位 → 集群（执行方 = instance_id 原值；对手方 = instance_id + 400）。
fn cluster_of(side: usize, instance_id: i32) -> ClusterId {
    if side == 0 {
        instance_id as ClusterId
    } else {
        instance_id as ClusterId + 400
    }
}

/// 从对局状态派生剧本双方集群空间（RM-AI-031 里程碑接线：wasm 会话构造
/// [EngineEventAdapter] 的 members/opponents 单点——集群惯例不得第二处实现）。
/// side 0 = 剧本执行方（我方），side 1 = 对手方；双侧宠各按槽位 +1 入空间。
pub fn cluster_spaces_from_state(
    state: &BattleState,
) -> (std::collections::HashSet<ClusterId>, std::collections::HashSet<ClusterId>) {
    let mut members = std::collections::HashSet::new();
    let mut opponents = std::collections::HashSet::new();
    for (side, s) in state.sides.iter().enumerate() {
        for (slot, _pet) in s.pets.iter().enumerate() {
            let c = cluster_of(side, slot as i32 + 1);
            if side == 0 {
                members.insert(c);
            } else {
                opponents.insert(c);
            }
        }
    }
    (members, opponents)
}

/// StatusType 确定性排序键（枚举无 Ord；快照 diff 顺序稳定用）。
fn status_rank(t: StatusType) -> u8 {
    match t {
        StatusType::Poison => 0,
        StatusType::Burn => 1,
        StatusType::Freeze => 2,
        StatusType::Parasite => 3,
        StatusType::Stun => 4,
        StatusType::Paralysis => 5,
    }
}

/// StatusType → 协议效果 id（代表值）。///
/// 已验证来源 = battle-core `protocol_apply::status_type_of_protocol_buff`
/// （ADR-401 批B-2「状态系」映射单点，配置原文依据）反演：
/// `2007001x → Poison` / `2007002x → Burn` / `2058001x → Freeze`，取族基 id。
/// 冻结族（20580010）当前**不在任何绑定类**（bindings 状态伤害类无 2058 段）——
/// 照实喂入（真 id），谓词不命中即为 False，缺口登记不造 id。无映射返回 None。
fn status_representative_id(t: StatusType) -> Option<u32> {
    match t {
        StatusType::Poison => Some(20070010),
        StatusType::Burn => Some(20070020),
        StatusType::Freeze => Some(20580010),
        StatusType::Parasite | StatusType::Stun | StatusType::Paralysis => None,
    }
}

/// 共鸣魔法归一化键 → 道具中文名（`resonance_type_key` 归一化表反演，同源验证；
/// bindings.leader_items = 语料 resonance.name 全集，谓词按名匹配）。
fn resonance_item_name(key: &str) -> Option<&'static str> {
    match key {
        "evolution_power" => Some("进化之力"),
        "willpower_enhance" => Some("愿力强化"),
        "photosynthesis_heal" => Some("光合治愈"),
        _ => None,
    }
}

/// 观测缺口台账（报告登记用；只计数不猜）。
#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct AdapterGaps {
    /// 事件 id 无法唯一解析（镜像同名等）而跳过的事件数。
    pub unresolved_ids: u32,
    /// 天气事件跳过数（id 映射未定，DBT-DATA-091②）。
    pub weather_skipped: u32,
    /// 无已验证 StatusType→效果 id 映射而跳过的状态差异数。
    pub status_unmapped: u32,
    /// 未知共鸣类型键跳过数。
    pub resonance_unknown: u32,
    /// player_id 非惯用（"p1"/"p2"）而跳过的事件数。
    pub unknown_player: u32,
    /// 场末 flush 无 state 时跳过的能量/状态差分批次数。
    pub final_diff_skipped: u32,
    /// Cast 技能 id 占位次数（skill_id 非数值且无 name→ref 映射；parser 不消费 Cast.skill）。
    pub cast_skill_placeholder: u32,
}

/// 引擎事件折叠器（实现 [GamescriptEventSource]，供 GamescriptAgent 挂载）。
pub struct EngineEventAdapter {
    parser: GamescriptParser,
    /// 已消费的 events 长度游标（调用方传全量数组，本适配器只看 `cursor..`）。
    cursor: usize,
    /// 是否已用 state 初始化在场/快照（首次 ingest 时）。
    inited: bool,
    /// 双侧在场集群（事件序内随 Switch/攻防事件更新；Resonance 归属用它）。
    on_field: [Option<ClusterId>; 2],
    /// 能量快照（集群 → energy）。
    energy_snap: HashMap<ClusterId, i32>,
    /// 状态快照（集群 → [(StatusType, 总层数)]）。
    status_snap: HashMap<ClusterId, Vec<(StatusType, i32)>>,
    /// 技能名 → 协议 id（Cast 折叠的 skill 字段用；空 = 占位 0 并计数）。
    skill_refs: HashMap<String, u64>,
    /// 最近一次 ingest 的 id 映射缓存（spec.id 稳定；场末 flush 无 state 时复用）。
    id_map_cache: Option<IdMap>,
    pub gaps: AdapterGaps,
}

impl EngineEventAdapter {
    /// 构造（vocab/bindings 词表单源解析后传入；skill_refs 可空）。
    pub fn new(
        vocab: battle_core::gamescript::GoalVocabFile,
        bindings: EffectBindings,
        members: HashSet<ClusterId>,
        opponents: HashSet<ClusterId>,
        skill_refs: HashMap<String, u64>,
    ) -> Self {
        Self {
            parser: GamescriptParser::new(vocab, bindings, members, opponents),
            cursor: 0,
            inited: false,
            on_field: [None, None],
            energy_snap: HashMap::new(),
            status_snap: HashMap::new(),
            skill_refs,
            id_map_cache: None,
            gaps: AdapterGaps::default(),
        }
    }

    pub fn parser(&self) -> &GamescriptParser {
        &self.parser
    }

    /// 决策点折叠：消费 `events[cursor..]`，按回合边界拆分喂入；再按 state 差分
    /// 补能量/状态快照账。返回本次喂入的 GamescriptEvent 条数。
    pub fn ingest(&mut self, state: &BattleState, events: &[BattleEvent]) -> usize {
        if !self.inited {
            self.init_from_state(state);
        }
        let id_map = build_id_map(state);
        self.id_map_cache = Some(id_map.clone());
        let start = self.cursor.min(events.len());
        let slice = &events[start..];
        let mut fed = 0usize;
        // 回合边界：slice 内最后一条 "1.5"（复活扫描）= 新回合 pre_action 起点。
        let boundary = slice
            .iter()
            .rposition(|e| matches!(e, BattleEvent::PhaseStart { phase_code, .. } if phase_code == "1.5"));
        let (tail, head) = match boundary {
            Some(i) => (&slice[..i], &slice[i..]),
            None => (slice, &slice[slice.len()..]),
        };
        for e in tail {
            fed += self.fold(e, Some(state), &id_map);
        }
        // 状态差分归上一回合（差分内容 = 上一回合 execute 的累计效果落账）。
        fed += self.fold_state_diffs(state);
        // 在场差分（主动换人不产 Switch 事件——switch_phase_resolver 无 add_event；
        // 仅强制换人有事件，faint_handler 单点）：current_idx 变化 → SwitchIn 补账。
        // 归上一回合语境（与状态差分同口径）；强制换人已由事件喂过，parser 幂等无重复转移。
        fed += self.fold_on_field_diffs(state);
        if !head.is_empty() {
            // GamescriptEvent.turn = u32（parser 词表口径）；state.turn 恒 ≥1（引擎单点）
            let turn = state.turn.max(0) as u32;
            self.parser.feed(&GamescriptEvent::TurnStart { turn });
            fed += 1;
            for e in head {
                fed += self.fold(e, Some(state), &id_map);
            }
        }
        self.cursor = events.len();
        fed
    }

    /// 局末 flush：无 state（GameOutcome 只带 events），只折事件类账
    /// （Damage/Switch/Resonance/SkillUsed，id 映射用最近一次 ingest 的缓存）；
    /// 能量/状态差分无法算，记缺口。
    pub fn ingest_final(&mut self, events: &[BattleEvent]) -> usize {
        let start = self.cursor.min(events.len());
        let mut fed = 0usize;
        let id_map = self.id_map_cache.clone().unwrap_or_default();
        for e in &events[start..] {
            fed += self.fold(e, None, &id_map);
        }
        if start < events.len() {
            self.gaps.final_diff_skipped += 1;
        }
        self.cursor = events.len();
        fed
    }

    fn init_from_state(&mut self, state: &BattleState) {
        for (side, s) in state.sides.iter().enumerate() {
            let c = cluster_of(side, s.current_idx as i32 + 1);
            self.on_field[side] = Some(c);
        }
        self.snapshot_state(state);
        self.inited = true;
    }

    /// 在场差分：current_idx 变化 → SwitchIn（主动换人无事件；补账见 ingest 注）。
    fn fold_on_field_diffs(&mut self, state: &BattleState) -> usize {
        let mut fed = 0usize;
        for (side, s) in state.sides.iter().enumerate() {
            let cluster = cluster_of(side, s.current_idx as i32 + 1);
            if self.on_field[side] != Some(cluster) {
                self.on_field[side] = Some(cluster);
                self.parser.feed(&GamescriptEvent::SwitchIn { entering: cluster });
                fed += 1;
            }
        }
        fed
    }

    /// 刷新能量/状态快照并喂差分账（Energy / EffectDelta）。
    fn fold_state_diffs(&mut self, state: &BattleState) -> usize {
        let mut fed = 0usize;
        for (side, s) in state.sides.iter().enumerate() {
            for (slot, pet) in s.pets.iter().enumerate() {
                let cluster = cluster_of(side, pet.instance_id);
                // 能量差
                let prev_e = self.energy_snap.insert(cluster, pet.energy);
                if prev_e != Some(pet.energy) {
                    self.parser.feed(&GamescriptEvent::Energy {
                        member: cluster,
                        energy_after: pet.energy,
                    });
                    fed += 1;
                }
                // 状态差（按 StatusType 总层数）
                let mut now: Vec<(StatusType, i32)> = pet
                    .status_effects
                    .iter()
                    .map(|se| (se.r#type, se.stacks))
                    .collect();
                now.sort_by_key(|(t, _)| status_rank(*t));
                let prev = self.status_snap.insert(cluster, now.clone());
                let prev_map: HashMap<StatusType, i32> = prev
                    .unwrap_or_default()
                    .into_iter()
                    .collect();
                let now_map: HashMap<StatusType, i32> = now.into_iter().collect();
                let mut keys: Vec<StatusType> = prev_map.keys().chain(now_map.keys()).copied().collect();
                keys.sort_by_key(|t| status_rank(*t));
                keys.dedup();
                for t in keys {
                    let old = prev_map.get(&t).copied().unwrap_or(0);
                    let new = now_map.get(&t).copied().unwrap_or(0);
                    if old == new {
                        continue;
                    }
                    match status_representative_id(t) {
                        Some(effect) => {
                            self.parser.feed(&GamescriptEvent::EffectDelta {
                                effect,
                                target: cluster,
                                stacks_after: new,
                            });
                            fed += 1;
                        }
                        None => self.gaps.status_unmapped += 1,
                    }
                }
            }
        }
        fed
    }

    fn snapshot_state(&mut self, state: &BattleState) {
        for (side, s) in state.sides.iter().enumerate() {
            for pet in &s.pets {
                let cluster = cluster_of(side, pet.instance_id);
                self.energy_snap.insert(cluster, pet.energy);
                let mut now: Vec<(StatusType, i32)> = pet
                    .status_effects
                    .iter()
                    .map(|se| (se.r#type, se.stacks))
                    .collect();
                now.sort_by_key(|(t, _)| status_rank(*t));
                self.status_snap.insert(cluster, now);
            }
        }
    }

    /// 单事件折叠；`state` = None 表示场末 flush（无差分语境）。
    fn fold(
        &mut self,
        ev: &BattleEvent,
        state: Option<&BattleState>,
        id_map: &HashMap<String, Vec<(usize, ClusterId)>>,
    ) -> usize {
        match ev {
            BattleEvent::PhaseStart { .. } => 0,
            BattleEvent::WeatherChanged { .. } => {
                // 天气 id 映射未定（DBT-DATA-091②）：跳过不猜，setup_weather 恒 Unknown 属预期。
                self.gaps.weather_skipped += 1;
                0
            }
            BattleEvent::Switch { player_id, new_pet_id, .. } => {
                let Some(side) = side_of_player(player_id) else {
                    self.gaps.unknown_player += 1;
                    return 0;
                };
                match resolve_on_side(id_map, new_pet_id, side) {
                    Some(cluster) => {
                        self.on_field[side] = Some(cluster);
                        self.parser.feed(&GamescriptEvent::SwitchIn { entering: cluster });
                        1
                    }
                    None => {
                        self.gaps.unresolved_ids += 1;
                        0
                    }
                }
            }
            BattleEvent::SkillUsed { player_id, pet_id, skill_id, skill_name, .. } => {
                let Some(side) = side_of_player(player_id) else {
                    self.gaps.unknown_player += 1;
                    return 0;
                };
                let Some(actor) = resolve_on_side(id_map, pet_id, side) else {
                    self.gaps.unresolved_ids += 1;
                    return 0;
                };
                self.on_field[side] = Some(actor);
                let skill = cast_skill_id(skill_id, skill_name, &self.skill_refs, &mut self.gaps);
                self.parser.feed(&GamescriptEvent::Cast { actor, skill });
                1
            }
            BattleEvent::Damage { attacker_id, defender_id, skill_id, skill_name, defender_hp_after, .. } => {
                // 攻/防双方恒为结算时刻双方在场精灵（skill_phase_resolver 单点）；
                // 先解析攻方（候选须命中某侧在场集群），防方取异侧唯一候选。
                let attacker = resolve_on_field(id_map, attacker_id, &self.on_field);
                let attacker_side = attacker.map(side_of_cluster);
                let defender = attacker_side.and_then(|aside| {
                    let cands = id_map.get(defender_id)?;
                    let filtered: Vec<ClusterId> = cands
                        .iter()
                        .filter(|(s, _)| *s != aside)
                        .map(|(_, c)| *c)
                        .collect();
                    if filtered.len() == 1 {
                        Some(filtered[0])
                    } else {
                        None
                    }
                });
                match (attacker, defender) {
                    (Some(a), Some(d)) => {
                        self.on_field[side_of_cluster(a)] = Some(a);
                        self.on_field[side_of_cluster(d)] = Some(d);
                        let skill = cast_skill_id(skill_id, skill_name, &self.skill_refs, &mut self.gaps);
                        self.parser.feed(&GamescriptEvent::Cast { actor: a, skill });
                        self.parser.feed(&GamescriptEvent::Damage {
                            source: a,
                            target: d,
                            target_hp_after: Some(*defender_hp_after as i64),
                        });
                        2
                    }
                    _ => {
                        self.gaps.unresolved_ids += 1;
                        0
                    }
                }
            }
            BattleEvent::Resonance { player_id, resonance_type } => {
                let Some(side) = side_of_player(player_id) else {
                    self.gaps.unknown_player += 1;
                    return 0;
                };
                let Some(member) = self.on_field[side] else {
                    self.gaps.unresolved_ids += 1;
                    return 0;
                };
                match resonance_item_name(resonance_type) {
                    Some(item) => {
                        self.parser.feed(&GamescriptEvent::ResonanceItem {
                            item: item.to_string(),
                            member,
                        });
                        1
                    }
                    None => {
                        self.gaps.resonance_unknown += 1;
                        0
                    }
                }
            }
            // 阵亡/状态/首领化/形态等事件：阵亡经 Damage hp<=0 覆盖（parser 口径），
            // 状态经快照差覆盖；无对应 GamescriptEvent 通道的按观测缺口外不产事件。
            BattleEvent::Faint { .. }
            | BattleEvent::Revive { .. }
            | BattleEvent::LeaderTransform { .. }
            | BattleEvent::FormTransform { .. }
            | BattleEvent::StatusApplied { .. }
            | BattleEvent::StatusTick { .. }
            | BattleEvent::StatusCleared { .. }
            | BattleEvent::MarkApplied { .. }
            | BattleEvent::MarkConsumed { .. }
            | BattleEvent::StatStageChanged { .. }
            | BattleEvent::TraitTriggered { .. }
            | BattleEvent::DiceRolled { .. }
            | BattleEvent::DiceEffectsCleared { .. }
            | BattleEvent::SettlementEnergy { .. }
            | BattleEvent::Healing { .. } => {
                let _ = state;
                0
            }
        }
    }
}

impl GamescriptEventSource for EngineEventAdapter {
    fn poll(&mut self, state: &BattleState) -> usize {
        self.ingest(state, &state.events)
    }
    fn parser(&self) -> &GamescriptParser {
        &self.parser
    }
    fn flush_final(&mut self, events: &[BattleEvent]) -> usize {
        self.ingest_final(events)
    }
    fn gaps_summary(&self) -> serde_json::Value {
        serde_json::to_value(&self.gaps).unwrap_or(serde_json::Value::Null)
    }
}

/// player_id → side（build_state 单点："p1"=side0 / "p2"=side1）。
fn side_of_player(player_id: &str) -> Option<usize> {
    match player_id {
        "p1" => Some(0),
        "p2" => Some(1),
        _ => None,
    }
}

/// 集群 → side（401+ = 对手方惯例空间）。
fn side_of_cluster(c: ClusterId) -> usize {
    if c > 400 { 1 } else { 0 }
}

/// 当轮 state → spec.id → [(side, 集群)]（spec.id 在 build_pet 单点 = "{名}_{槽}"，
/// 首领化只改 spec.name 不改 spec.id，故映射稳定）。
fn build_id_map(state: &BattleState) -> HashMap<String, Vec<(usize, ClusterId)>> {
    let mut out: HashMap<String, Vec<(usize, ClusterId)>> = HashMap::new();
    for (side, s) in state.sides.iter().enumerate() {
        for pet in &s.pets {
            let c = cluster_of(side, pet.instance_id);
            out.entry(pet.spec.id.clone()).or_default().push((side, c));
        }
    }
    out
}

/// 单侧解析：id 在该侧的候选唯一 → 集群；否则 None。
fn resolve_on_side(
    id_map: &HashMap<String, Vec<(usize, ClusterId)>>,
    id: &str,
    side: usize,
) -> Option<ClusterId> {
    let cands = id_map.get(id)?;
    let matched: Vec<ClusterId> = cands.iter().filter(|(s, _)| *s == side).map(|(_, c)| *c).collect();
    if matched.len() == 1 {
        Some(matched[0])
    } else {
        None
    }
}

/// 在场约束解析：候选中恰有一个命中当前在场集群 → 该集群（攻方恒在场）。
fn resolve_on_field(
    id_map: &HashMap<String, Vec<(usize, ClusterId)>>,
    id: &str,
    on_field: &[Option<ClusterId>; 2],
) -> Option<ClusterId> {
    let cands = id_map.get(id)?;
    let hits: Vec<ClusterId> = cands
        .iter()
        .filter(|(_, c)| Some(*c) == on_field[0] || Some(*c) == on_field[1])
        .map(|(_, c)| *c)
        .collect();
    if hits.len() == 1 {
        Some(hits[0])
    } else if cands.len() == 1 {
        Some(cands[0].1)
    } else {
        None
    }
}

/// Cast.skill 解析：数值 id 直取；技能名 → 协议 id 映射；都无 → 占位 0（parser
/// 不消费 Cast.skill，占位计数登记，不猜数值 id）。
fn cast_skill_id(
    skill_id: &str,
    skill_name: &str,
    skill_refs: &HashMap<String, u64>,
    gaps: &mut AdapterGaps,
) -> u32 {
    if let Ok(v) = skill_id.parse::<u32>() {
        return v;
    }
    if let Some(v) = skill_refs.get(skill_name) {
        return *v as u32;
    }
    gaps.cast_skill_placeholder += 1;
    0
}

// 便于外部（bin）做集群→instance 换算的公开小工具。
pub fn instance_of_cluster(c: ClusterId) -> i32 {
    if c > 400 { (c - 400) as i32 } else { c as i32 }
}

// ─────────────────────────────────────────────────────────────────────────────
// 测试（合成 BattleState + 合成事件；判定覆盖在 battle-core gamescript.rs）
// ─────────────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::gamescript::GoalVocabFile;
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::pet_battle_state::PetBattleState;
    use serde_json::json;

    fn pet(name: &str, slot: usize) -> PetBattleState {
        let mut spec = BattlePetSpec::default();
        spec.id = format!("{name}_{slot}");
        spec.name = name.to_string();
        PetBattleState::new(spec, slot as i32 + 1, 100, 10, 10)
    }

    fn two_side_state() -> BattleState {
        let mut s0 = battle_core::models::battle_state::BattleSide::default();
        s0.pets = vec![pet("雪影娃娃", 0), pet("饮雪狂兽", 1)];
        let mut s1 = battle_core::models::battle_state::BattleSide::default();
        s1.pets = vec![pet("迪莫", 0), pet("罗隐", 1)];
        BattleState {
            sides: vec![s0, s1],
            ..Default::default()
        }
    }

    fn vocab() -> GoalVocabFile {
        GoalVocabFile {
            vocab_version: "test".into(),
            goals: vec![battle_core::gamescript::GoalEntry {
                id: "sweep".into(),
                name: "s".into(),
                priority: 0,
                goal_type: String::new(),
                predicate: json!({
                    "complete": {"all_of": [{"kind": "actor_on_field"}, {"kind": "damage_by_actor", "min_hits": 1}]},
                    "fail": {"any_of": [{"kind": "actor_dead"}]}
                }),
                phi: None,
            }],
        }
    }

    fn bindings() -> EffectBindings {
        EffectBindings::default()
    }

    fn make(vocab_file: GoalVocabFile) -> EngineEventAdapter {
        EngineEventAdapter::new(
            vocab_file,
            bindings(),
            HashSet::from([1, 2]),
            HashSet::from([401, 402]),
            HashMap::new(),
        )
    }

    /// 最小折叠例：Damage 事件 → Cast + Damage 两条 GamescriptEvent，攻守集群
    /// 分别落执行方/对手方空间，sweep 完成。
    #[test]
    fn damage_folds_to_cast_and_damage_and_completes_sweep() {
        let mut ad = make(vocab());
        let mut state = two_side_state();
        // 预置一次 TurnStart（边界逻辑：无 "1.5" 事件则先喂积压再 TurnStart）
        let events = vec![
            BattleEvent::PhaseStart { phase_code: "1.5".into(), phase_label: "1.5 复活扫描".into() },
            BattleEvent::Damage {
                attacker_id: "雪影娃娃_0".into(),
                defender_id: "迪莫_0".into(),
                skill_id: "暴风雪".into(),
                skill_name: "暴风雪".into(),
                damage: 30,
                defender_hp_after: 70,
                hit_count: 1,
                is_counter_success: false,
                countered_skill_category: None,
                derivation: None,
            },
        ];
        state.turn = 1;
        let fed = ad.ingest(&state, &events);
        assert!(fed >= 3, "应至少喂 TurnStart+Cast+Damage，实际 {fed}");
        let parsed = ad.parser().clone().finish();
        assert!(
            parsed.satisfied_goals.contains(&"sweep".to_string()),
            "sweep 应完成（执行方在场+造成伤害）: {:?}",
            parsed
        );
        assert!(parsed.hp_observed);
    }

    /// 天气事件跳过（禁造 id）：WeatherChanged 不喂 WeatherSet，谓词保持 Unknown。
    #[test]
    fn weather_events_are_skipped_not_fed() {
        let mut ad = make(vocab());
        let mut state = two_side_state();
        state.turn = 1;
        let events = vec![
            BattleEvent::PhaseStart { phase_code: "1.5".into(), phase_label: "1.5".into() },
            BattleEvent::WeatherChanged { weather: "snow".into(), turns: 8 },
        ];
        ad.ingest(&state, &events);
        assert_eq!(ad.gaps.weather_skipped, 1);
        // TurnStart 已喂（evaluate 触发）→ sweep 完成谓词因无天气观测 = Unknown（unverified）
        assert!(ad.parser().clone().finish().unverified.keys().any(|k| k.starts_with("sweep|")));
        assert!(ad.parser().clone().finish().transitions.is_empty());
    }

    /// Switch 事件按 player_id 定侧：side1 换人不改执行方在场。
    #[test]
    fn switch_resolves_side_and_updates_on_field() {
        let mut ad = make(vocab());
        let mut state = two_side_state();
        let events = vec![
            BattleEvent::PhaseStart { phase_code: "1.5".into(), phase_label: "1.5".into() },
            BattleEvent::Switch {
                player_id: "p2".into(),
                old_pet_id: "迪莫_0".into(),
                new_pet_id: "罗隐_1".into(),
            },
        ];
        state.turn = 2;
        ad.ingest(&state, &events);
        // 对手方换入 402；执行方在场不受影响 → damage_by_actor 仍无 hit
        let parsed = ad.parser().clone().finish();
        assert!(!parsed.satisfied_goals.contains(&"sweep".to_string()));
        assert!(parsed.unverified.keys().any(|k| k.starts_with("sweep|")));
    }

    /// 主动换人补账：current_idx 变化无 Switch 事件 → SwitchIn 差分喂入（pivot 可判）。
    #[test]
    fn voluntary_switch_folded_from_current_idx_diff() {
        let mut ad = make(vocab());
        let mut state = two_side_state();
        state.turn = 1;
        let pre = vec![BattleEvent::PhaseStart {
            phase_code: "1.5".into(),
            phase_label: "1.5".into(),
        }];
        ad.ingest(&state, &pre);
        // 下一决策点：side0 主动换人（current_idx 0→1，无 Switch 事件）
        state.sides[0].current_idx = 1;
        state.turn = 2;
        let fed = ad.ingest(&state, &pre);
        assert!(fed >= 1, "应喂 TurnStart+SwitchIn，实际 {fed}");
        // 换入后造成伤害 → sweep 完成（actor_on_field + damage_by_actor 双条件）
        // （unverified 是累计计数器，不清历史；完成判定看 transitions）。
        let mut events = pre.clone();
        events.push(BattleEvent::Damage {
            attacker_id: "饮雪狂兽_1".into(),
            defender_id: "罗隐_1".into(),
            skill_id: "冰雹".into(),
            skill_name: "冰雹".into(),
            damage: 10,
            defender_hp_after: 90,
            hit_count: 1,
            is_counter_success: false,
            countered_skill_category: None,
            derivation: None,
        });
        let fed2 = ad.ingest(&state, &events);
        assert!(fed2 >= 2, "应喂 Cast+Damage，实际 {fed2}");
        let parsed = ad.parser().clone().finish();
        assert!(
            parsed
                .satisfied_goals
                .contains(&"sweep".to_string()),
            "换入差分+伤害应使 sweep 完成: {:?}",
            parsed
        );
        assert!(
            parsed.transitions.iter().any(|t| t.goal == "sweep"
                && t.kind == battle_core::gamescript::TransitionKind::Completed
                && t.actor == Some(2)),
            "sweep 归属应为换入后的集群 2: {:?}",
            parsed.transitions
        );
    }

    /// Resonance 键 → 道具名（进化之力），喂 ResonanceItem。
    #[test]
    fn resonance_folds_to_item_name() {
        let mut ad = make(vocab());
        let state = two_side_state();
        let events = vec![BattleEvent::Resonance {
            player_id: "p1".into(),
            resonance_type: "evolution_power".into(),
        }];
        ad.ingest(&state, &events);
        assert_eq!(ad.gaps.resonance_unknown, 0);
        // 首次 ingest 初始化在场 = side0 current_idx 0 → 集群 1
        // （ResonanceItem 已喂，parser 内 leader_members 命中——经 finish 不可直接查，
        //  用带 leader_items 的谓词验证）
        let v = GoalVocabFile {
            vocab_version: "test".into(),
            goals: vec![battle_core::gamescript::GoalEntry {
                id: "lead".into(),
                name: "l".into(),
                priority: 0,
                goal_type: String::new(),
                predicate: json!({
                    "complete": {"all_of": [{"kind": "effect_on", "effect": "<首领化特性效果>", "holder": "executor_actor", "min_stacks": 1}]},
                    "fail": {"any_of": [{"kind": "actor_dead"}]}
                }),
                phi: None,
            }],
        };
        let b = EffectBindings {
            leader_items: vec!["进化之力".into()],
            ..Default::default()
        };
        let mut ad2 = EngineEventAdapter::new(v, b, HashSet::from([1, 2]), HashSet::from([401, 402]), HashMap::new());
        ad2.ingest(&state, &events);
        let parsed = ad2.parser().clone().finish();
        assert!(
            parsed.satisfied_goals.contains(&"lead".to_string()),
            "首领化道具应落账: {:?}",
            parsed
        );
    }

    /// status_representative_id 与 protocol_apply 单点映射互锁（反演验证）。
    #[test]
    fn status_id_inversion_matches_protocol_apply() {
        use battle_core::protocol_apply::status_type_of_protocol_buff;
        for (id, t) in [
            (20070010u32, StatusType::Poison),
            (20070020, StatusType::Burn),
            (20580010, StatusType::Freeze),
        ] {
            assert_eq!(status_type_of_protocol_buff(id as u64), Some(t));
            assert_eq!(status_representative_id(t), Some(id));
        }
        assert_eq!(status_representative_id(StatusType::Parasite), None);
    }

    /// 场末 flush：无 state，事件照折（id 映射用决策点缓存）、差分记缺口。
    /// 游标契约：ingest/poll/flush_final 收到的是**同一全局事件数组**（前缀稳定）。
    #[test]
    fn final_flush_folds_events_and_records_gap() {
        let mut ad = make(vocab());
        let mut state = two_side_state();
        state.turn = 1;
        // 全局事件数组：决策点时只有 pre_action；局末补上最后一回合的 execute 事件。
        let mut events = vec![BattleEvent::PhaseStart {
            phase_code: "1.5".into(),
            phase_label: "1.5".into(),
        }];
        ad.ingest(&state, &events); // 决策点：TurnStart 已喂，cursor = 1
        events.push(BattleEvent::Damage {
            attacker_id: "雪影娃娃_0".into(),
            defender_id: "迪莫_0".into(),
            skill_id: "冰雹".into(),
            skill_name: "冰雹".into(),
            damage: 20,
            defender_hp_after: 80,
            hit_count: 1,
            is_counter_success: false,
            countered_skill_category: None,
            derivation: None,
        });
        let fed = ad.ingest_final(&events); // 局末：折残余 [Damage]
        assert!(fed >= 2, "flush 应折叠 Cast+Damage，实际 {fed}");
        assert_eq!(ad.gaps.final_diff_skipped, 1);
        let parsed = ad.parser().clone().finish();
        assert!(parsed.satisfied_goals.contains(&"sweep".to_string()));
    }
}
