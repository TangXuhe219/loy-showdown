//! 引擎夹具（DBT-ML-009 收敛路径）：模板执行器 vs 规则 AI 的**真实引擎对局**
//! → 逐回合动作桶 → 批次计数（供 battle-ai 同构统计量消费）。
//!
//! 实际实现效果：
//! - [TemplateAgent]：单实现参数集（模板/变体或复合 A→B@t）——每回合按当前阶段
//!   桶权重采样一个桶，再从 `LegalActionGenerator` 的合法动作里挑同桶动作（空桶
//!   回退全体随机）；相位推进复用 `Hypothesis::advance_at`（与信念层同构）；
//! - [run_engine_fixture]：走**真实 runner**（`run_game`，含引擎 pre_action/
//!   execute_turn/暂停恢复），从 `GameOutcome.rows` 提取剧本方（side 0）的
//!   `chosen_skill` → 桶 → 按 k 切批；
//! - 夹具 = 剧本方模板执行器 vs 我方规则 AI（`SelfPlayAgent::rule`）——H0 剧本
//!   可控；OOD 可用非模板行为（如规则 AI 对规则 AI）对照，属后续批。
//!
//! 边界：本模块只产批次序列；统计量/信念更新在 battle-ai（同构复用）。
//! 需要 DB 采样队伍（`SourcedSide`）由调用方提供——本模块不做 IO。

use std::collections::{BTreeMap, HashMap};

use battle_ai::perception::intent::{
    action_bucket, default_sequences, masked_pi_phase, ActionBucket, Hypothesis,
    HypothesisInstantiation, ObservedAction, PhaseSegment, SkillBucketTable, TemplateKind,
    TemplateVariant, BUCKET_COUNT, REFILL_BASE,
};
use battle_ai::rng::SimpleRng;
use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::battle_state::BattleState;

use crate::recorder::TurnRecorder;
use crate::runner::{default_type_resolver, run_game, SelfPlayAgent};
use crate::sampler::SourcedSide;

/// 模板执行器 Agent（单实现 + 参数集；禁入强度闸，ADR-138 AD-7）。
///
/// 相位按**回合号 / k** 推进（与信念层批次口径同构）；一回合内重选技能不重复
/// 推进相位。动作日志记**实际动作**的桶（重选后取该回合最后一次搜索结果）。
pub struct TemplateAgent {
    hyp: Hypothesis,
    /// 批次长度 k（相位推进粒度）
    batch_len: u32,
    /// 上次搜索时的回合号（同回合重选不推进相位）
    last_turn: i32,
    /// 是否用均匀桶分布（OOD 对照臂；不读模板相位）
    uniform: bool,
    /// 实际动作流（回合号, 桶, 该回合合法桶集, 技能名）——同回合多条时取最后一条
    action_log: Vec<(i32, ActionBucket, [bool; BUCKET_COUNT], Option<String>)>,
    table: SkillBucketTable,
}

impl TemplateAgent {
    /// 纯模板执行器。
    pub fn new(template: TemplateKind, variant: TemplateVariant) -> Self {
        Self {
            hyp: Hypothesis::from_template(1, template, variant, 1.0),
            batch_len: 3,
            last_turn: 0,
            uniform: false,
            action_log: Vec::new(),
            table: SkillBucketTable::embedded(),
        }
    }

    /// 自定义阶段序列执行器（研究用：尾部去收敛候选等；模板/变体仅作标注）。
    pub fn with_phases(
        template: TemplateKind,
        variant: TemplateVariant,
        phase_seq: Vec<PhaseSegment>,
    ) -> Self {
        Self {
            hyp: Hypothesis::new(1, template, variant, phase_seq, 1.0),
            batch_len: 3,
            last_turn: 0,
            uniform: false,
            action_log: Vec::new(),
            table: SkillBucketTable::embedded(),
        }
    }

    /// 均匀桶执行器（OOD 对照臂：无阶段结构）。
    pub fn uniform() -> Self {
        let mut a = Self::new(TemplateKind::T1, TemplateVariant::Default);
        a.uniform = true;
        a
    }

    pub fn with_batch_len(mut self, k: u32) -> Self {
        self.batch_len = k.max(1);
        self
    }

    /// 复合执行器：A 全序列 → switch_after 批后走 B 全序列。
    pub fn composite(from: TemplateKind, to: TemplateKind, switch_after: u32) -> Self {
        let mut segs: Vec<PhaseSegment> = default_sequences(from)[0]
            .iter()
            .map(|p| PhaseSegment { source: from, phase: *p })
            .collect();
        let boundary = segs.len();
        for &p in default_sequences(to)[0] {
            segs.push(PhaseSegment { source: to, phase: p });
        }
        let inst = HypothesisInstantiation {
            switch_after: Some(switch_after),
            switch_at_segment: Some(boundary),
            ..Default::default()
        };
        let mut hyp = Hypothesis::new(1, from, TemplateVariant::Default, segs, 1.0).with_instantiation(inst);
        hyp.advance_at(0);
        Self { hyp, batch_len: 3, last_turn: 0, uniform: false, action_log: Vec::new(), table: SkillBucketTable::embedded() }
    }

    pub fn table(&self) -> &SkillBucketTable {
        &self.table
    }

    /// 已执行动作流（按回合去重：同回合重选只保留最后一次）。
    pub fn executed_actions(&self) -> Vec<ObservedAction> {
        let mut out = Vec::new();
        for (i, (turn, bucket, available, _)) in self.action_log.iter().enumerate() {
            let same_turn_after = self.action_log.get(i + 1).map(|(t, _, _, _)| t == turn).unwrap_or(false);
            if !same_turn_after {
                out.push(ObservedAction { bucket: *bucket, available: *available });
            }
        }
        out
    }

    /// A10（其他）内部构成：已执行动作中技能名计数（DBT-ML-010 残留拆分）。
    pub fn a10_breakdown(&self) -> BTreeMap<String, u32> {
        let mut out: BTreeMap<String, u32> = BTreeMap::new();
        for (i, (turn, bucket, _, name)) in self.action_log.iter().enumerate() {
            let same_turn_after = self.action_log.get(i + 1).map(|(t, _, _, _)| t == turn).unwrap_or(false);
            if same_turn_after || *bucket != ActionBucket::Other {
                continue;
            }
            let key = name.clone().unwrap_or_else(|| "未命名".to_string());
            *out.entry(key).or_default() += 1;
        }
        out
    }

    pub fn into_executed_actions(self) -> Vec<ObservedAction> {
        self.executed_actions()
    }

    /// 一回合决策：阶段权重 → 采样桶 → 同桶合法动作随机。
    pub fn search(
        &mut self,
        state: &BattleState,
        side_idx: usize,
        rng: &mut SimpleRng,
    ) -> Option<BattleAction> {
        let turn = state.turn;
        if turn != self.last_turn {
            self.last_turn = turn;
            let batch_idx = ((turn.max(1) - 1) / self.batch_len.max(1) as i32) as usize;
            self.hyp.advance_at(batch_idx);
        }
        let actions = LegalActionGenerator.generate_actions(state, side_idx);
        if actions.is_empty() {
            return None;
        }
        let action_buckets: Vec<ActionBucket> = actions
            .iter()
            .map(|a| action_bucket(state, side_idx, a, &self.table))
            .collect();
        let mut available = [false; BUCKET_COUNT];
        for b in &action_buckets {
            available[b.index()] = true;
        }
        let avail_indices: Vec<usize> = (0..BUCKET_COUNT).filter(|i| available[*i]).collect();
        if avail_indices.is_empty() {
            return None;
        }
        // 执行器策略与似然同口径（masked_pi_phase）：有偏好动作可做时
        // = (1−base)·偏好 + base·聚能；无偏好可用时 = 合法集均匀（聚能不独占）。
        let q = if self.uniform {
            [1.0 / BUCKET_COUNT as f64; BUCKET_COUNT]
        } else {
            masked_pi_phase(
                &self.hyp.current_phase().preference_weights(),
                &available,
                REFILL_BASE,
            )
        };
        let r = rng.next_f64();
        let mut acc = 0.0;
        let mut target = None;
        for (i, w) in q.iter().enumerate() {
            acc += *w;
            if r < acc {
                target = Some(i);
                break;
            }
        }
        let target = target.unwrap_or_else(|| avail_indices[rng.gen_index(avail_indices.len())]);
        let pool: Vec<&BattleAction> = actions
            .iter()
            .zip(action_buckets.iter())
            .filter(|(_, b)| b.index() == target)
            .map(|(a, _)| a)
            .collect();
        let chosen = if pool.is_empty() {
            actions[rng.gen_index(actions.len())].clone()
        } else {
            pool[rng.gen_index(pool.len())].clone()
        };
        let bucket = action_bucket(state, side_idx, &chosen, &self.table);
        let skill_name = match &chosen {
            BattleAction::UseSkill { skill_index, .. } => state.sides.get(side_idx).and_then(|side| {
                let skills = side.current_pet().runtime_skills();
                skills.get(*skill_index as usize).map(|s| s.name.clone())
            }),
            BattleAction::ResonanceOnly => Some("共鸣魔法".to_string()),
            BattleAction::SwitchPet { .. } => None,
            // 等待（眩晕时的空动作）：无技能名。
            BattleAction::Wait => None,
        };
        self.action_log.push((turn, bucket, available, skill_name));
        Some(chosen)
    }
}

/// 引擎夹具配置。
#[derive(Debug, Clone)]
pub struct EngineFixtureConfig {
    /// 批次长度（k 回合一批）
    pub k: u32,
    /// 最多保留批次数
    pub max_batches: usize,
    pub seed: u32,
}

impl Default for EngineFixtureConfig {
    fn default() -> Self {
        Self { k: 3, max_batches: 12, seed: 42 }
    }
}

/// 引擎夹具输出（剧本方动作桶批次序列 + 逐动作合法集）。
#[derive(Debug, Clone)]
pub struct EngineFixtureOutput {
    pub batches: Vec<[u32; BUCKET_COUNT]>,
    /// 逐动作（带合法集）批次——供 `calibration::trace_observed`
    pub observed: Vec<Vec<ObservedAction>>,
    /// A10 内部构成（已执行动作的技能名计数）
    pub a10_breakdown: BTreeMap<String, u32>,
    pub end_reason: String,
    pub turns: usize,
}

/// 从 CSV 行提取剧本方（side 0）动作桶并按 k 切批。
///
/// 行格式（`CSV_META_COLUMNS`）：game_index,turn,side_idx,winner_idx,end_reason,label,chosen_skill,...
/// 仅统计非空 `chosen_skill`（换人/共鸣动作技能名为空——换人另行计入？P0 简化：
/// 换人动作在 `chosen_skill` 为空且 `final_skill` 空时不可辨，先从技能动作统计，
/// 债务登记：换人桶需按动作列扩展，见 DBT-ML-009）。
pub fn buckets_from_rows(rows: &[String], k: u32, table: &SkillBucketTable) -> Vec<[u32; BUCKET_COUNT]> {
    let k = k.max(1) as usize;
    let mut buckets: Vec<ActionBucket> = Vec::new();
    for row in rows {
        let fields = split_csv_row(row);
        if fields.len() < 7 {
            continue;
        }
        let side = fields[2].parse::<usize>().unwrap_or(1);
        if side != 0 {
            continue;
        }
        let skill = &fields[6];
        if skill.is_empty() {
            continue;
        }
        buckets.push(table.resolve("", None, Some(skill)));
    }
    buckets
        .chunks(k)
        .map(|chunk| {
            let mut counts = [0u32; BUCKET_COUNT];
            for b in chunk {
                counts[b.index()] += 1;
            }
            counts
        })
        .collect()
}

pub fn buckets_from_actions(actions: &[ObservedAction], k: u32) -> Vec<[u32; BUCKET_COUNT]> {
    let k = k.max(1) as usize;
    actions
        .chunks(k)
        .map(|chunk| {
            let mut counts = [0u32; BUCKET_COUNT];
            for a in chunk {
                counts[a.bucket.index()] += 1;
            }
            counts
        })
        .collect()
}

/// 极简 CSV 字段切分（支持双引号包裹与转义 `""`）。
fn split_csv_row(row: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut chars = row.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '"' if in_quotes => {
                if chars.peek() == Some(&'"') {
                    cur.push('"');
                    let _ = chars.next();
                } else {
                    in_quotes = false;
                }
            }
            '"' => in_quotes = true,
            ',' if !in_quotes => out.push(std::mem::take(&mut cur)),
            _ => cur.push(ch),
        }
    }
    out.push(cur);
    out
}

/// 跑一局真实引擎夹具：剧本方 = 模板执行器（side 0），我方 = 规则 AI（side 1）。
///
/// 批次序列取**模板执行器的实际动作日志**（含主动换人 A9；不含阵亡强制换人——
/// 强制换人由引擎暂停恢复路径产生，不是剧本方策略选择）。CSV 行提取
/// （[buckets_from_rows]）保留给真实协议痕迹/对局回放等无 agent 日志的场景。
pub fn run_engine_fixture(
    game_index: usize,
    scripted: &SourcedSide,
    other: &SourcedSide,
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    agent: TemplateAgent,
    cfg: &EngineFixtureConfig,
) -> EngineFixtureOutput {
    let mut rng = SimpleRng::from_seed(cfg.seed);
    let mut rec = TurnRecorder::new();
    let mut a0 = SelfPlayAgent::Template(Box::new(agent));
    let mut a1 = SelfPlayAgent::rule(default_type_resolver);
    let outcome = run_game(
        game_index,
        scripted,
        other,
        global_skill_pool,
        &mut rng,
        &mut rec,
        &mut a0,
        &mut a1,
        None,
    );
    let a10_breakdown = match &a0 {
        SelfPlayAgent::Template(t) => t.a10_breakdown(),
        _ => BTreeMap::new(),
    };
    let actions = match a0 {
        SelfPlayAgent::Template(t) => t.into_executed_actions(),
        _ => Vec::new(),
    };
    let observed: Vec<Vec<ObservedAction>> = actions
        .chunks(cfg.k.max(1) as usize)
        .map(|c| c.to_vec())
        .take(cfg.max_batches)
        .collect();
    let batches = buckets_from_actions(&actions, cfg.k)
        .into_iter()
        .take(cfg.max_batches)
        .collect();
    EngineFixtureOutput {
        batches,
        observed,
        a10_breakdown,
        end_reason: outcome.end_reason,
        turns: outcome.total_turns.max(0) as usize,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csv_split_handles_quotes() {
        let row = r#"1,2,0,1,lives_depleted,1.0,"技能,甲",,,"#;
        let f = split_csv_row(row);
        assert_eq!(f[6], "技能,甲");
        assert_eq!(f[2], "0");
        let escaped = r#"1,2,0,1,x,1.0,"技能""乙",,,"#;
        assert_eq!(split_csv_row(escaped)[6], "技能\"乙");
    }

    #[test]
    fn buckets_from_rows_chunks_and_filters_side() {
        let table = SkillBucketTable::embedded();
        // 构造 5 行 side0 技能动作 + 1 行 side1（应被过滤）+ 1 行空技能（应跳过）
        let mut rows = Vec::new();
        for turn in 1..=5 {
            rows.push(format!("1,{turn},0,1,lives_depleted,1.0,过山车,,,,,,"));
        }
        rows.push("1,6,1,1,lives_depleted,0.0,过山车,,,,,,".to_string());
        rows.push("1,7,0,1,lives_depleted,1.0,,,,,,,,".to_string());
        let batches = buckets_from_rows(&rows, 3, &table);
        assert_eq!(batches.len(), 2, "5 个动作 / k=3 ⇒ 2 批");
        assert_eq!(batches[0].iter().sum::<u32>(), 3);
        assert_eq!(batches[1].iter().sum::<u32>(), 2);
        assert_eq!(batches[0][ActionBucket::SetupBucket.index()], 3, "过山车 → A4");
    }

    #[test]
    fn executed_actions_keeps_last_search_per_turn() {
        let available = [true; BUCKET_COUNT];
        let mut a = TemplateAgent::new(TemplateKind::T1, TemplateVariant::Default);
        a.action_log = vec![
            (1, ActionBucket::HighDamage, available, None),
            (2, ActionBucket::SetupBucket, available, None),
            (2, ActionBucket::Swift, available, None),
            (3, ActionBucket::Other, available, None),
        ];
        let got: Vec<ActionBucket> = a.executed_actions().iter().map(|o| o.bucket).collect();
        assert_eq!(
            got,
            vec![ActionBucket::HighDamage, ActionBucket::Swift, ActionBucket::Other]
        );
    }

    #[test]
    fn a10_breakdown_counts_only_executed_actions() {
        let available = [true; BUCKET_COUNT];
        let mut a = TemplateAgent::new(TemplateKind::T1, TemplateVariant::Default);
        a.action_log = vec![
            (1, ActionBucket::Other, available, Some("聚能".into())),
            (2, ActionBucket::Other, available, Some("过山车".into())),
            (2, ActionBucket::Other, available, Some("聚能".into())), // 重选：只算最后一条
            (3, ActionBucket::HighDamage, available, Some("撞击".into())), // 非 A10 不计
        ];
        let m = a.a10_breakdown();
        assert_eq!(m.get("聚能"), Some(&2), "回合 1 + 回合 2 重选后的实际动作");
        assert_eq!(m.get("过山车"), None, "被重选覆盖的搜索不计");
    }

    #[test]
    fn buckets_from_actions_chunks_with_partial_tail() {
        let actions = vec![
            ObservedAction::unconstrained(ActionBucket::HighDamage),
            ObservedAction::unconstrained(ActionBucket::HighDamage),
            ObservedAction::unconstrained(ActionBucket::SwitchPet),
            ObservedAction::unconstrained(ActionBucket::Other),
        ];
        let batches = buckets_from_actions(&actions, 3);
        assert_eq!(batches.len(), 2);
        assert_eq!(batches[0][0], 2);
        assert_eq!(batches[0][ActionBucket::SwitchPet.index()], 1);
        assert_eq!(batches[1].iter().sum::<u32>(), 1);
    }

    #[test]
    fn template_agent_samples_only_legal_buckets() {
        // 不跑引擎（需 DB 队伍）；锁相位结构：T2b 首回合相位 = Φ9、复合切换后 = B 首相位
        let mut a = TemplateAgent::new(TemplateKind::T2, TemplateVariant::B);
        a.hyp.advance_at(0);
        assert_eq!(a.hyp.current_phase().code(), "Φ9");
        let mut c = TemplateAgent::composite(TemplateKind::T1, TemplateKind::T3, 2);
        c.hyp.advance_at(0);
        assert_eq!(c.hyp.current_phase().code(), "Φ9", "T1 首相位");
        c.hyp.advance_at(2);
        assert_eq!(c.hyp.current_phase().code(), "Φ3", "切换后进 T3 首相位");
    }
}
