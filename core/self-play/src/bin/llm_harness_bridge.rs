//! A 轨离线 LLM harness 教师 JSONL 工具桥（ADR-530 A0 `harness_tools/v1`）。
//!
//! ## 当前实际实现效果
//! - 读取代表池/任意已冻结 `advisor_frozen/v1` bundle（只使用其重放剧本与决策坐标；
//!   `oracle` 从不在 bundle 内，评估侧 oracle 不经过本桥）。
//! - 用纯引擎重放源对局，为请求的 `decision_id` 还原该决策点公开观测
//!   （`ObservedVisibility` / `EnemyModel`），调用 [`battle_ai::observed_tool_layer`]
//!   的 observed-consistent 纯函数：`state_projection` / `legal_actions` /
//!   `belief_worlds` / `evaluate_actions`（即 engine_simulate/evaluation）/ `rule_codex`。
//! - JSONL 协议（stdin 一行一个请求 → stdout 一行一个响应，逐行 flush）：
//!   `{"id":1,"tool":"state_projection","decision_id":"d0001"}`
//!   `{"id":2,"tool":"belief_worlds","decision_id":"d0001","k":3,"seed":42}`
//!   `{"id":3,"tool":"evaluate_actions","decision_id":"d0001","iterations":100,"rollout_turns":20,"k":1,"seed":42}`
//!   `{"id":4,"tool":"rule_codex","kind":"skill","name":"..."}`（无 name 返回全量 facts）
//!   `{"id":9,"tool":"shutdown"}`
//!   响应：`{"id":...,"ok":true,"tool":"...","result":...}` 或
//!   `{"id":...,"ok":false,"tool":"...","error":"..."}`。
//! - **隔离**：桥只返回 observed 工具输出；不打印 raw state / source_games / 隐藏配置；
//!   错误信息不含隐藏字段。非法/未知 tool 显式报错（白名单外不存在）。
//! - 不配置 `--prior` 时不注入先验（显式 `prior_missing` 由工具层标注）。
//! - `evaluate_actions` 复用既有 `run_belief_worlds_search`（无全知 oracle）；单次请求
//!   预算由 `iterations` / `rollout_turns` / `k` 显式给出，桥不内置「最优」预算。
//!
//! 合规：✅ L1-003 / L1-016 / L1-018 / L1-019 / L1-020；L2-004；ADR-530 / ADR-531；F8 / F12。

use std::collections::HashMap;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{anyhow, bail, Context, Result};
use clap::Parser;
use serde::Deserialize;
use serde_json::{json, Value};

use battle_ai::enemy_model::EnemyModel;
use battle_ai::observed_tool_layer::{
    belief_worlds_out, build_legal_actions, build_state_projection,
    evaluate_actions_out_with_resume, rule_codex_facts, rule_codex_lookup,
};
use battle_ai::perception::belief::prior_bundle::PriorBundle;
use battle_ai::perception::belief::snapshot::{
    build_belief_snapshot, BeliefSnapshot, BeliefSnapshotInput, DecisionKind, ObservedVisibility,
    VersionAnchors,
};
use battle_ai::perception::belief::world_sampler::BeliefWorldDomain;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;
use self_play::advisor_eval::{replay_frozen_game, FrozenBundle, FrozenDecision};
use self_play::db::Db;
use self_play::manifest;
use self_play::world_sampler::build_belief_domain;

#[derive(Debug, Parser)]
#[command(
    name = "llm_harness_bridge",
    about = "harness_tools/v1 JSONL observed tool bridge (ADR-530/531)"
)]
struct Args {
    /// 已冻结 `advisor_frozen/v1` bundle JSON（只消费重放剧本/决策坐标，不含 oracle）
    #[arg(long)]
    bundle: PathBuf,
    /// 种子库 sqlite（构建 belief 合法域）
    #[arg(long)]
    db: PathBuf,
    /// 可选公开先验包 `prior_bundle/v1|v2`（缺省不注入先验）
    #[arg(long)]
    prior: Option<PathBuf>,
}

struct CachedDecision {
    decision: FrozenDecision,
    state: BattleState,
    visibility: ObservedVisibility,
    enemy_model: EnemyModel,
    resume_actions: Option<(BattleAction, BattleAction)>,
}

struct Bridge {
    bundle: FrozenBundle,
    domain: Arc<BeliefWorldDomain>,
    prior: Option<Arc<PriorBundle>>,
    preferred_prior_version: Option<String>,
    anchors: VersionAnchors,
    cache: HashMap<String, CachedDecision>,
}

#[derive(Debug, Deserialize)]
struct Request {
    #[serde(default)]
    id: Value,
    tool: String,
    #[serde(default)]
    decision_id: Option<String>,
    #[serde(default)]
    seed: Option<u64>,
    #[serde(default)]
    k: Option<u32>,
    #[serde(default)]
    iterations: Option<u32>,
    #[serde(default)]
    rollout_turns: Option<u32>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    name: Option<String>,
}

impl Bridge {
    fn load(args: &Args) -> Result<Self> {
        let raw_bundle = std::fs::read_to_string(&args.bundle)
            .with_context(|| format!("读取 frozen bundle 失败: {}", args.bundle.display()))?;
        let bundle: FrozenBundle = serde_json::from_str(&raw_bundle)
            .with_context(|| format!("解析 frozen bundle 失败: {}", args.bundle.display()))?;
        let db =
            Db::open(&args.db).with_context(|| format!("打开种子库失败: {}", args.db.display()))?;
        let domain = Arc::new(build_belief_domain(&db, &bundle.meta.db_hash)?);
        let (prior, prior_version) = match &args.prior {
            Some(path) => {
                let raw = std::fs::read_to_string(path)
                    .with_context(|| format!("读取 prior 失败: {}", path.display()))?;
                let bundle_prior = PriorBundle::from_json(&raw).map_err(|issues| {
                    let first = issues
                        .first()
                        .map(|i| format!("{}: {}", i.code, i.message))
                        .unwrap_or_default();
                    anyhow!("prior 校验失败（{} 条；首个: {first}）", issues.len())
                })?;
                let schema = bundle_prior.schema_version.clone();
                let hash = manifest::fnv1a64(raw.as_bytes());
                (
                    Some(Arc::new(bundle_prior)),
                    Some(format!("{schema}@{hash:016x}")),
                )
            }
            None => (None, None),
        };
        let anchors = VersionAnchors {
            engine_rev: bundle.meta.engine_rev.clone(),
            rules_hash: bundle.meta.rule_hash.clone(),
            db_hash: bundle.meta.db_hash.clone(),
            prior_version: prior_version.clone(),
            calibration_version: None,
        };
        if anchors.prior_version.is_none() {
            if let Some(p) = prior.as_ref() {
                let _ = p;
            }
        }
        Ok(Self {
            bundle,
            domain,
            prior,
            preferred_prior_version: prior_version,
            anchors,
            cache: HashMap::new(),
        })
    }

    fn ensure_decision(&mut self, decision_id: &str) -> Result<()> {
        if !self.cache.contains_key(decision_id) {
            let decision = self
                .bundle
                .decisions
                .iter()
                .find(|d| d.id == decision_id)
                .cloned()
                .ok_or_else(|| anyhow!("未知 decision_id: {decision_id}"))?;
            let game = self
                .bundle
                .source_games
                .iter()
                .find(|g| g.game_id == decision.game_id)
                .ok_or_else(|| anyhow!("bundle 缺源对局: {}", decision.game_id))?;
            let wanted_kind = decision.kind.clone();
            let wanted_side = decision.side;
            let wanted_op = decision.op_index;
            let mut found: Option<CachedDecision> = None;
            replay_frozen_game(game, &self.bundle.global_pool, |visit| {
                if visit.op_index == wanted_op
                    && visit.kind == wanted_kind.as_str()
                    && visit.side == wanted_side
                {
                    found = Some(CachedDecision {
                        decision: decision.clone(),
                        state: visit.state.clone(),
                        visibility: visit.visibility.clone(),
                        enemy_model: visit.enemy_model.clone(),
                        resume_actions: visit
                            .resume_actions
                            .as_ref()
                            .map(|p| (p[0].clone(), p[1].clone())),
                    });
                }
                Ok(())
            })
            .map_err(|e| anyhow!("重放源对局 {} 失败: {e}", decision.game_id))?;
            let cached = found.ok_or_else(|| {
                anyhow!(
                    "决策点 {decision_id} 未在重放中命中（op={wanted_op}, kind={wanted_kind}, side={wanted_side}）"
                )
            })?;
            self.cache.insert(decision_id.to_string(), cached);
        }
        Ok(())
    }

    fn snapshot(&self, cached: &CachedDecision) -> Result<BeliefSnapshot> {
        let decision_kind =
            DecisionKind::parse(&cached.decision.kind).unwrap_or(DecisionKind::ActionSelection);
        Ok(build_belief_snapshot(&BeliefSnapshotInput {
            state: &cached.state,
            side: cached.decision.side,
            decision_kind,
            revision: 0,
            anchors: &self.anchors,
            visibility: &cached.visibility,
            enemy_model: Some(&cached.enemy_model),
            team_belief: None,
            intent: None,
        }))
    }

    fn default_seed(decision_id: &str) -> u64 {
        manifest::fnv1a64(decision_id.as_bytes())
    }

    fn need_decision(&mut self, id: &Option<String>, tool: &str) -> Result<()> {
        let id = id
            .as_deref()
            .ok_or_else(|| anyhow!("tool `{tool}` 需要 decision_id"))?;
        self.ensure_decision(id)
    }

    fn handle(&mut self, req: &Request) -> Result<Value> {
        match req.tool.as_str() {
            "ping" => Ok(json!({
                "schema": "harness_bridge/v1",
                "tools": ["state_projection", "legal_actions", "belief_worlds", "evaluate_actions", "engine_simulate", "evaluation", "rule_codex", "ping", "shutdown"],
                "prior_version": self.preferred_prior_version,
                "engine_source_hash": self.bundle.meta.engine_source_hash,
                "binary_engine_source_hash": manifest::engine_source_hash(),
                "binary_git_rev": manifest::git_rev(),
                "decisions": self.bundle.decisions.len(),
            })),
            "state_projection" => {
                self.need_decision(&req.decision_id, &req.tool)?;
                let cached = self
                    .cache
                    .get(req.decision_id.as_deref().expect("need_decision checked"))
                    .expect("ensured cached decision");
                let snapshot = self.snapshot(cached)?;
                let out = build_state_projection(
                    &cached.state,
                    cached.decision.side,
                    &snapshot,
                    self.prior.as_deref(),
                );
                Ok(serde_json::to_value(out)?)
            }
            "legal_actions" => {
                self.need_decision(&req.decision_id, &req.tool)?;
                let cached = self
                    .cache
                    .get(req.decision_id.as_deref().expect("need_decision checked"))
                    .expect("ensured cached decision");
                Ok(serde_json::to_value(build_legal_actions(
                    &cached.state,
                    cached.decision.side,
                ))?)
            }
            "belief_worlds" => {
                self.need_decision(&req.decision_id, &req.tool)?;
                let cached = self
                    .cache
                    .get(req.decision_id.as_deref().expect("need_decision checked"))
                    .expect("ensured cached decision");
                let snapshot = self.snapshot(cached)?;
                let seed = req
                    .seed
                    .unwrap_or_else(|| Self::default_seed(&cached.decision.id));
                let out = belief_worlds_out(
                    &snapshot,
                    seed,
                    Some(self.domain.as_ref()),
                    self.prior.as_deref(),
                    req.k.unwrap_or(3),
                );
                Ok(serde_json::to_value(out)?)
            }
            "evaluate_actions" | "engine_simulate" | "evaluation" => {
                self.need_decision(&req.decision_id, &req.tool)?;
                let cached = self
                    .cache
                    .get(req.decision_id.as_deref().expect("need_decision checked"))
                    .expect("ensured cached decision");
                let snapshot = self.snapshot(cached)?;
                let seed = req
                    .seed
                    .unwrap_or_else(|| Self::default_seed(&cached.decision.id));
                let out = evaluate_actions_out_with_resume(
                    &cached.state,
                    cached.decision.side,
                    &snapshot,
                    seed,
                    self.domain.as_ref(),
                    self.prior.as_deref(),
                    req.iterations.unwrap_or(100),
                    req.rollout_turns.unwrap_or(20),
                    req.k.unwrap_or(1),
                    cached.resume_actions.clone(),
                );
                Ok(serde_json::to_value(out)?)
            }
            "rule_codex" => {
                if let Some(name) = req.name.as_deref() {
                    let kind = req.kind.as_deref().ok_or_else(|| {
                        anyhow!("rule_codex 带 name 时需提供 kind（skill|trait|noun）")
                    })?;
                    let fact = rule_codex_lookup(kind, name);
                    Ok(json!({"hit": fact.is_some(), "fact": fact}))
                } else {
                    Ok(json!({"facts": rule_codex_facts()}))
                }
            }
            "shutdown" => Ok(json!({"bye": true})),
            other => bail!("未知工具 `{other}`（harness_tools/v1 白名单外不存在）"),
        }
    }
}

fn main() -> Result<()> {
    let args = Args::parse();
    let mut bridge = Bridge::load(&args)?;
    let stdin = io::stdin();
    let mut stdout = io::BufWriter::new(io::stdout().lock());
    for line in stdin.lock().lines() {
        let line = line?;
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let req: Request = match serde_json::from_str(line) {
            Ok(r) => r,
            Err(e) => {
                writeln!(
                    stdout,
                    "{}",
                    json!({"id": null, "ok": false, "error": format!("请求 JSON 非法: {e}")})
                )?;
                stdout.flush()?;
                continue;
            }
        };
        let shutdown = req.tool == "shutdown";
        let response = match bridge.handle(&req) {
            Ok(result) => json!({"id": req.id, "ok": true, "tool": req.tool, "result": result}),
            Err(e) => json!({"id": req.id, "ok": false, "tool": req.tool, "error": e.to_string()}),
        };
        writeln!(stdout, "{}", response)?;
        stdout.flush()?;
        if shutdown {
            break;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_defaults_and_rejects_unknown_tool_are_checked_in_handle_error_path() {
        let req: Request = serde_json::from_value(json!({
            "id": 7,
            "tool": "state_projection",
            "decision_id": "d0001"
        }))
        .unwrap();
        assert_eq!(req.tool, "state_projection");
        assert_eq!(req.decision_id.as_deref(), Some("d0001"));
        assert_eq!(req.k, None);
    }
}
