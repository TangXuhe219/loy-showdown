//! 语料侧回放分类器（**RM 线 1a 层二 · ADR-467**）：`battle_session_replay/v1` 逐局
//! 判定「可严格重放（输入完整）/ 不可（缺哪些字段）」。
//!
//! ## 为什么需要它
//!
//! 层一（`self-play` 逐帧回放闸）证明「输入完整 ⇒ 同输入同输出」；层二回答
//! **既有协议语料离这个前提还差什么**——为 ADR-434 证明链给出「输入补全到什么
//! 程度就能开严格闸」的机器判据。
//!
//! ## 判定口径（机械、只看包本身）
//!
//! - `strictReplayable`：**每回合** `comparable.ok == true`（输入 + 测量 + 观测三者齐）；
//! - `countDomainReplayable`：每回合 `comparable.count_domain_ok == true`（计数域可判，
//!   伤害数值域仍不可判）；
//! - `notReplayable`：其余（逐回合缺口见 `missing` / `reasons`）。
//!
//! `missing` = **字段级缺口计数**（缺一次记一次），键是机器可检索的字段路径
//! （如 `pet.stats` / `turn.action.enemy` / `turn.observed.hp`），注释里给中文含义。
//! `reasons` = `comparable.reasons` 直方（构建器的近似登记，原样计数）。
//!
//! ## 边界
//!
//! 只读契约包，不驱动引擎、不重试解析（L1-019：缺字段如实计数，不猜不静默）。

use std::collections::BTreeMap;

use battle_record::session_replay::{SessionReplay, TypeChart};
use serde::Serialize;

/// 分类结论（三档；序列化为 snake_case）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    /// 每回合输入 + 测量 + 观测齐备 ⇒ 允许开严格逐帧闸。
    StrictReplayable,
    /// 计数域可判（段数/层数/顺序），伤害数值域仍不可判。
    CountDomainReplayable,
    /// 存在阻断级缺口（输入/观测不全）。
    NotReplayable,
}

/// 单局分类结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionClassification {
    pub battle_id: String,
    pub turns: usize,
    pub strict_turns: usize,
    pub count_domain_turns: usize,
    pub input_complete_turns: usize,
    pub measurement_complete_turns: usize,
    pub observations_complete_turns: usize,
    pub verdict: Verdict,
    /// 字段路径 → 缺失次数。
    pub missing: BTreeMap<String, u64>,
    /// `comparable.reasons` → 出现次数。
    pub reasons: BTreeMap<String, u64>,
}

/// 语料级汇总。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorpusClassification {
    pub schema: String,
    pub sessions_total: usize,
    pub strict_replayable: usize,
    pub count_domain_replayable: usize,
    pub not_replayable: usize,
    /// 字段路径 → **缺该字段的局数**（不是次数；跨局可比）。
    pub missing_sessions: BTreeMap<String, u64>,
    /// 字段路径 → 缺失总次数（回合/槽位级累计）。
    pub missing_hits: BTreeMap<String, u64>,
    /// 回合级 reason → 总次数。
    pub reason_hits: BTreeMap<String, u64>,
    pub sessions: Vec<SessionClassification>,
}

pub const SCHEMA: &str = "replay_corpus_classification/v1";

/// 字段路径常量（机器可检索；变更即改语义，需同步报告消费方）。
pub mod field {
    pub const MEASUREMENT_STATS_NOT_INJECTED: &str = "measurement.statsInjected=false";
    pub const MEASUREMENT_TYPE_CHART_NEUTRAL: &str = "measurement.typeChart=neutral";
    pub const MEASUREMENT_ENERGY_INIT_DEFAULT: &str = "measurement.energyInit=default10";
    pub const INITIAL_MY_ON_FIELD: &str = "initial.myOnField";
    pub const INITIAL_ENEMY_ON_FIELD: &str = "initial.enemyOnField";
    pub const PET_STATS: &str = "pet.stats";
    pub const PET_BASE_STATS: &str = "pet.baseStats";
    pub const PET_TYPES: &str = "pet.types";
    pub const PET_CLUSTER: &str = "pet.cluster";
    pub const PET_MAX_HP: &str = "pet.maxHp";
    pub const PET_LEVEL: &str = "pet.level";
    pub const PET_SKILLS: &str = "pet.skills";
    pub const PET_SKILL_ID: &str = "pet.skills[].id";
    pub const PET_TRAIT_NAME: &str = "pet.traitName";
    pub const TURN_ACTION_MY: &str = "turn.action.my";
    pub const TURN_ACTION_ENEMY: &str = "turn.action.enemy";
    pub const TURN_ACTION_SKILL_ID: &str = "turn.action.skillId";
    pub const TURN_OBSERVED_MY_ON_FIELD: &str = "turn.observed.myOnField";
    pub const TURN_OBSERVED_ENEMY_ON_FIELD: &str = "turn.observed.enemyOnField";
    pub const TURN_OBSERVED_HP: &str = "turn.observed.hp";
    pub const TURN_OBSERVED_EFFECTS: &str = "turn.observed.effectsBeforeTurn";
    pub const TURN_OBSERVED_ENERGY: &str = "turn.observed.energyBeforeTurn";
}

impl Default for SessionClassification {
    fn default() -> Self {
        Self {
            battle_id: String::new(),
            turns: 0,
            strict_turns: 0,
            count_domain_turns: 0,
            input_complete_turns: 0,
            measurement_complete_turns: 0,
            observations_complete_turns: 0,
            verdict: Verdict::NotReplayable,
            missing: BTreeMap::new(),
            reasons: BTreeMap::new(),
        }
    }
}

impl SessionClassification {
    fn note(&mut self, field: &str) {
        *self.missing.entry(field.to_string()).or_insert(0) += 1;
    }
}

/// 单局分类（纯函数）。
pub fn classify(replay: &SessionReplay) -> SessionClassification {
    let mut out = SessionClassification {
        battle_id: replay.meta.battle_id.clone(),
        turns: replay.turns.len(),
        ..Default::default()
    };

    // 测量近似（全局生效一次）。
    if !replay.measurement.stats_injected {
        out.note(field::MEASUREMENT_STATS_NOT_INJECTED);
    }
    if replay.measurement.type_chart == TypeChart::Neutral {
        out.note(field::MEASUREMENT_TYPE_CHART_NEUTRAL);
    }
    if matches!(
        replay.measurement.energy_init,
        battle_record::session_replay::EnergyInit::Default10
    ) {
        out.note(field::MEASUREMENT_ENERGY_INIT_DEFAULT);
    }
    if replay.initial.my_on_field.is_none() {
        out.note(field::INITIAL_MY_ON_FIELD);
    }
    if replay.initial.enemy_on_field.is_none() {
        out.note(field::INITIAL_ENEMY_ON_FIELD);
    }

    // 静态种子缺口（每槽一次）。
    for side in &replay.sides {
        for pet in &side.pets {
            if pet.stats.is_none() {
                out.note(field::PET_STATS);
            }
            if pet.base_stats.is_none() {
                out.note(field::PET_BASE_STATS);
            }
            if pet.types.is_empty() {
                out.note(field::PET_TYPES);
            }
            if pet.cluster.is_none() {
                out.note(field::PET_CLUSTER);
            }
            if pet.max_hp.is_none() {
                out.note(field::PET_MAX_HP);
            }
            if pet.level.is_none() {
                out.note(field::PET_LEVEL);
            }
            if pet.skills.is_empty() {
                out.note(field::PET_SKILLS);
            }
            for skill in &pet.skills {
                if skill.id.is_none() {
                    out.note(field::PET_SKILL_ID);
                }
            }
            if pet.trait_name.is_none() {
                out.note(field::PET_TRAIT_NAME);
            }
        }
    }

    // 逐回合缺口 + 三档可比计数。
    for turn in &replay.turns {
        if turn.comparable.ok {
            out.strict_turns += 1;
        }
        if turn.comparable.count_domain_ok {
            out.count_domain_turns += 1;
        }
        if turn.comparable.input_complete {
            out.input_complete_turns += 1;
        }
        if turn.comparable.measurement_complete {
            out.measurement_complete_turns += 1;
        }
        if turn.comparable.observations_complete {
            out.observations_complete_turns += 1;
        }
        if turn.actions[0].is_none() {
            out.note(field::TURN_ACTION_MY);
        }
        if turn.actions[1].is_none() {
            out.note(field::TURN_ACTION_ENEMY);
        }
        for action in turn.actions.iter().flatten() {
            if action.skill_id.is_none()
                && matches!(action.kind, battle_record::session_replay::ActionKind::Cast)
            {
                out.note(field::TURN_ACTION_SKILL_ID);
            }
        }
        if turn.observed.my_on_field.is_none() {
            out.note(field::TURN_OBSERVED_MY_ON_FIELD);
        }
        if turn.observed.enemy_on_field.is_none() {
            out.note(field::TURN_OBSERVED_ENEMY_ON_FIELD);
        }
        if turn.observed.hp.is_empty() {
            out.note(field::TURN_OBSERVED_HP);
        }
        if turn.observed.effects_before_turn.is_none() {
            out.note(field::TURN_OBSERVED_EFFECTS);
        }
        if turn.observed.energy_before_turn.is_none() {
            out.note(field::TURN_OBSERVED_ENERGY);
        }
        for reason in &turn.comparable.reasons {
            *out.reasons.entry(reason.clone()).or_insert(0) += 1;
        }
    }

    // 一致性守卫：**包自称完整但内容缺席**时不得判严格可重放（「trust but verify」）。
    // 例：`input_complete=true` 却某侧无动作、`observations_complete=true` 却在场/HP 缺，
    // `stats_injected=true` 却某槽无六维。这类矛盾只降级判定，不修改包（L1-019 不静默）。
    let input_contradiction = replay.turns.iter().any(|turn| {
        turn.comparable.input_complete && (turn.actions[0].is_none() || turn.actions[1].is_none())
    });
    let observ_contradiction = replay.turns.iter().any(|turn| {
        turn.comparable.observations_complete
            && (turn.observed.my_on_field.is_none()
                || turn.observed.enemy_on_field.is_none()
                || turn.observed.hp.is_empty())
    });
    let measurement_contradiction = replay.measurement.stats_injected
        && replay
            .sides
            .iter()
            .flat_map(|side| side.pets.iter())
            .any(|pet| pet.stats.is_none());

    out.verdict = if out.turns == 0 {
        Verdict::NotReplayable
    } else if out.strict_turns == out.turns
        && !measurement_contradiction
        && !input_contradiction
        && !observ_contradiction
    {
        Verdict::StrictReplayable
    } else if out.count_domain_turns == out.turns && !input_contradiction {
        Verdict::CountDomainReplayable
    } else {
        Verdict::NotReplayable
    };
    out
}

/// 语料级汇总（输入 = 逐局分类结果，输出确定序）。
pub fn classify_corpus(mut sessions: Vec<SessionClassification>) -> CorpusClassification {
    sessions.sort_by(|a, b| a.battle_id.cmp(&b.battle_id).then(a.turns.cmp(&b.turns)));
    let mut missing_sessions: BTreeMap<String, u64> = BTreeMap::new();
    let mut missing_hits: BTreeMap<String, u64> = BTreeMap::new();
    let mut reason_hits: BTreeMap<String, u64> = BTreeMap::new();
    for session in &sessions {
        for (field, hits) in &session.missing {
            *missing_sessions.entry(field.clone()).or_insert(0) += 1;
            *missing_hits.entry(field.clone()).or_insert(0) += *hits;
        }
        for (reason, hits) in &session.reasons {
            *reason_hits.entry(reason.clone()).or_insert(0) += *hits;
        }
    }
    let strict_replayable = sessions
        .iter()
        .filter(|s| s.verdict == Verdict::StrictReplayable)
        .count();
    let count_domain_replayable = sessions
        .iter()
        .filter(|s| s.verdict == Verdict::CountDomainReplayable)
        .count();
    let not_replayable = sessions.len() - strict_replayable - count_domain_replayable;
    CorpusClassification {
        schema: SCHEMA.to_string(),
        sessions_total: sessions.len(),
        strict_replayable,
        count_domain_replayable,
        not_replayable,
        missing_sessions,
        missing_hits,
        reason_hits,
        sessions,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_record::session_replay::{
        ActionKind, ActionRecord, Comparable, EnergyInit, HpObs, Initial, Measurement, Meta,
        PetSeed, Provenance, SideSeed, TurnObserved, TurnRecord, TypeChart,
    };

    fn pet(slot: u8, with_stats: bool) -> PetSeed {
        PetSeed {
            slot,
            cluster: Some(slot as u64 + 1),
            name: Some(format!("精灵{slot}")),
            trait_name: Some("特性".into()),
            trait_uid: None,
            level: Some(60),
            max_hp: Some(400),
            skills: vec![battle_record::session_replay::SkillSeed {
                id: Some(7000030),
                name: Some("聚能".into()),
            }],
            types: vec!["normal".into()],
            bloodline_id: None,
            bloodline_type: None,
            bloodline_element: None,
            stats: with_stats.then_some(battle_record::session_replay::Stats6 {
                hp: 400,
                attack: 100,
                magic_attack: 100,
                defense: 100,
                magic_defense: 100,
                speed: 100,
            }),
            base_stats: None,
            devolution_chain: Vec::new(),
            stats_provenance: Provenance::Absent,
            skills_provenance: Provenance::Protocol,
        }
    }

    fn replay(strict: bool) -> SessionReplay {
        let measurement = Measurement {
            stats_injected: strict,
            type_chart: if strict {
                TypeChart::Table
            } else {
                TypeChart::Neutral
            },
            energy_init: if strict {
                EnergyInit::Protocol
            } else {
                EnergyInit::Default10
            },
            registered_approximations: Vec::new(),
        };
        let mut replay = SessionReplay::new(
            Meta {
                battle_id: "b1".into(),
                source: "test".into(),
                fidelity: None,
                captured_at: None,
            },
            measurement,
            [
                SideSeed {
                    pets: vec![pet(0, strict)],
                },
                SideSeed {
                    pets: vec![pet(0, strict)],
                },
            ],
        );
        replay.initial = Initial {
            my_on_field: Some(0),
            enemy_on_field: Some(0),
        };
        let action = Some(ActionRecord {
            kind: ActionKind::Cast,
            actor_slot: Some(0),
            skill_id: Some(7000030),
            skill_name: Some("聚能".into()),
            counter_variant: false,
            to_slot: None,
            swift_skill_id: None,
            skill_choice: None,
            source: Provenance::Observed,
        });
        replay.turns.push(TurnRecord {
            turn: 1,
            actions: [action.clone(), action],
            observed: TurnObserved {
                my_on_field: Some(0),
                enemy_on_field: Some(0),
                hp: vec![HpObs {
                    side: 0,
                    slot: 0,
                    hp: 400,
                }],
                hp_max: Vec::new(),
                deaths: Vec::new(),
                effects_before_turn: Some(Default::default()),
                marks_before_turn: None,
                energy_before_turn: Some(Default::default()),
                weather_before_turn: None,
                skill_states_before_turn: None,
                stats_before_turn: None,
                random_stat_rolls: None,
                first_side: None,
            },
            comparable: Comparable::new(strict, strict, strict, Vec::new()),
        });
        replay
    }

    #[test]
    fn strict_and_blocked_are_distinguished() {
        let mut good = replay(true);
        let class = classify(&good);
        assert_eq!(class.verdict, Verdict::StrictReplayable);
        assert!(class.missing.contains_key(field::PET_BASE_STATS));

        // 包自称 inputComplete 但敌方动作缺席 ⇒ 一致性守卫降级为 not_replayable。
        good.turns[0].actions[1] = None;
        let class = classify(&good);
        assert_eq!(class.verdict, Verdict::NotReplayable);
        assert_eq!(class.missing.get(field::TURN_ACTION_ENEMY), Some(&1));
    }

    #[test]
    fn count_domain_verdict_when_measurement_missing_only() {
        let mut replay = replay(false);
        replay.turns[0].comparable =
            Comparable::new(true, false, true, vec!["stats_not_injected".into()]);
        let class = classify(&replay);
        assert_eq!(class.verdict, Verdict::CountDomainReplayable);
        assert_eq!(class.reasons.get("stats_not_injected"), Some(&1));
        assert!(class
            .missing
            .contains_key(field::MEASUREMENT_STATS_NOT_INJECTED));
        assert!(class
            .missing
            .contains_key(field::MEASUREMENT_TYPE_CHART_NEUTRAL));
        assert!(class
            .missing
            .contains_key(field::MEASUREMENT_ENERGY_INIT_DEFAULT));
    }

    #[test]
    fn corpus_histogram_counts_sessions_not_hits() {
        let a = classify(&replay(true));
        let b = classify(&replay(false));
        let corpus = classify_corpus(vec![a, b]);
        assert_eq!(corpus.sessions_total, 2);
        assert_eq!(corpus.strict_replayable, 1);
        assert_eq!(corpus.not_replayable + corpus.count_domain_replayable, 1);
        // 只有非严格局缺 pet.stats（2 槽 ⇒ hits 2；局数 1）。
        assert_eq!(corpus.missing_sessions.get(field::PET_STATS), Some(&1));
        assert_eq!(corpus.missing_hits.get(field::PET_STATS), Some(&2));
    }
}
