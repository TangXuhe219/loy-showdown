//! A 轨离线整局 LLM harness 代理（A1 P-G2 可行性；Rust ↔ Python JSONL）。
//!
//! ## 当前实际实现效果
//! - 供 `llm_harness_game` 在**无头整局**里把侧 0 的每个决策（action_selection /
//!   forced_switch，含技能脱离的暂停补位）交给 `tools/llm_harness/game_worker.py`
//!   （真实 LLM + 白名单工具）；侧 1 为规则/人类克隆/配对搜索基线。
//! - 观测口径与 `llm_harness_bridge` 相同：只通过 `battle_ai::observed_tool_layer`
//!   暴露 `state_projection / legal_actions / belief_worlds / evaluate_actions /
//!   rule_codex`；快照由 `BeliefObservationTracker` 的公开观测构建，不读隐藏真值。
//! - 通讯：父进程（Rust）向 worker stdin 写 `decision`；worker 需要工具时回写
//!   `tool` 请求，Rust 回 `tool_result`；worker 最终回 `choose`（action_id）。
//!   `action_id` 必须命中引擎合法动作，否则报错（由 runner 隔离为 engine_error）。
//! - **不**改引擎/规则/默认产品路径；不把 API key 写入轨迹/日志；worker 从环境变量
//!   读取 BYOK 配置。
//!
//! 合规：✅ L1-003 / L1-012 / L1-016 / L1-018 / L1-019 / L1-020；ADR-530 / ADR-531。

use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::Arc;

use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};

use battle_ai::deep_advisor::action_id_for;
use battle_ai::observed_tool_layer::{
    belief_worlds_out, build_legal_actions, build_state_projection,
    evaluate_actions_out_with_resume, rule_codex_facts, rule_codex_lookup,
};
use battle_ai::perception::belief::prior_bundle::PriorBundle;
use battle_ai::perception::belief::snapshot::{
    build_belief_snapshot, BeliefSnapshot, BeliefSnapshotInput, DecisionKind, VersionAnchors,
};
use battle_ai::perception::belief::world_sampler::BeliefWorldDomain;
use battle_ai::perception::belief::world_search::{
    BeliefObservationTracker, BeliefVisibilityPolicy,
};
use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;

/// 整局 harness worker 启动配置（路径/日志由调用方显式给出；BYOK 走环境变量）。
#[derive(Debug, Clone)]
pub struct LlmHarnessAgentConfig {
    pub worker_path: PathBuf,
    pub prompt_path: PathBuf,
    pub log_path: PathBuf,
    pub api_key_env: String,
    pub domain: Arc<BeliefWorldDomain>,
    pub prior: Option<Arc<PriorBundle>>,
    pub prior_version: Option<String>,
    pub anchors: VersionAnchors,
    pub game_id: String,
}

/// 整局 LLM harness 代理。
pub struct LlmHarnessAgent {
    cfg: LlmHarnessAgentConfig,
    tracker: BeliefObservationTracker,
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    base_seed: u64,
    decision_counter: u64,
}

struct DecisionContext {
    decision_id: String,
    kind: DecisionKind,
    state: BattleState,
    side_idx: usize,
    snapshot: BeliefSnapshot,
    resume: Option<(BattleAction, BattleAction)>,
    legal_pairs: Vec<(String, BattleAction)>,
}

impl LlmHarnessAgent {
    pub fn new(cfg: LlmHarnessAgentConfig) -> Result<Self> {
        let mut child = Command::new("python")
            .arg(&cfg.worker_path)
            .arg("--prompt")
            .arg(&cfg.prompt_path)
            .arg("--log")
            .arg(&cfg.log_path)
            .arg("--api-key-env")
            .arg(&cfg.api_key_env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .context("启动 LLM harness worker 失败（需要 PATH 中有 python）")?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| anyhow!("LLM harness worker stdin 不可用"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| anyhow!("LLM harness worker stdout 不可用"))?;
        Ok(Self {
            cfg,
            tracker: BeliefObservationTracker::new(BeliefVisibilityPolicy::ProtocolRoster),
            child,
            stdin,
            stdout: BufReader::new(stdout),
            base_seed: 0,
            decision_counter: 0,
        })
    }

    pub fn set_seed(&mut self, seed: u64) {
        self.base_seed = seed;
    }

    pub fn observe_opponent_action(&mut self, action: &BattleAction) {
        self.tracker.observe_opponent_action(action);
    }

    pub fn observe_opponent_cast(&mut self, slot: usize, face_index: usize, skill_name: &str) {
        self.tracker.observe_cast(slot, face_index, skill_name);
    }

    fn write_json(&mut self, value: &Value) -> Result<()> {
        let mut buf = serde_json::to_string(value)?;
        buf.push('\n');
        self.stdin
            .write_all(buf.as_bytes())
            .context("写 LLM harness worker stdin 失败")?;
        self.stdin
            .flush()
            .context("flush LLM harness worker stdin 失败")?;
        Ok(())
    }

    fn read_json(&mut self) -> Result<Value> {
        let mut line = String::new();
        let n = self
            .stdout
            .read_line(&mut line)
            .context("读 LLM harness worker stdout 失败")?;
        if n == 0 {
            bail!("LLM harness worker 意外退出（stdout EOF）");
        }
        serde_json::from_str(line.trim()).context("LLM harness worker 输出 JSON 非法")
    }

    fn build_snapshot(
        &mut self,
        state: &BattleState,
        side_idx: usize,
        kind: DecisionKind,
    ) -> BeliefSnapshot {
        self.tracker.observe_state(state, side_idx);
        let visibility = self.tracker.visibility();
        let enemy_model = self.tracker.enemy_model();
        build_belief_snapshot(&BeliefSnapshotInput {
            state,
            side: side_idx,
            decision_kind: kind,
            revision: 0,
            anchors: &self.cfg.anchors,
            visibility: &visibility,
            enemy_model: Some(enemy_model),
            team_belief: None,
            intent: None,
        })
    }

    fn handle_tool(&self, ctx: &DecisionContext, tool: &str, args: &Value) -> Result<Value> {
        let seed = args.get("seed").and_then(Value::as_u64).unwrap_or(0);
        match tool {
            "state_projection" => Ok(serde_json::to_value(build_state_projection(
                &ctx.state,
                ctx.side_idx,
                &ctx.snapshot,
                self.cfg.prior.as_deref(),
            ))?),
            "legal_actions" => Ok(serde_json::to_value(build_legal_actions(
                &ctx.state,
                ctx.side_idx,
            ))?),
            "belief_worlds" => {
                let k = args.get("k").and_then(Value::as_u64).unwrap_or(3) as u32;
                Ok(serde_json::to_value(belief_worlds_out(
                    &ctx.snapshot,
                    seed,
                    Some(self.cfg.domain.as_ref()),
                    self.cfg.prior.as_deref(),
                    k,
                ))?)
            }
            "evaluate_actions" | "engine_simulate" | "evaluation" => {
                let iterations = args
                    .get("iterations")
                    .and_then(Value::as_u64)
                    .unwrap_or(100) as u32;
                let rollout_turns = args
                    .get("rollout_turns")
                    .and_then(Value::as_u64)
                    .unwrap_or(20) as u32;
                let k = args.get("k").and_then(Value::as_u64).unwrap_or(1) as u32;
                Ok(serde_json::to_value(evaluate_actions_out_with_resume(
                    &ctx.state,
                    ctx.side_idx,
                    &ctx.snapshot,
                    seed,
                    self.cfg.domain.as_ref(),
                    self.cfg.prior.as_deref(),
                    iterations,
                    rollout_turns,
                    k,
                    ctx.resume.clone(),
                ))?)
            }
            "rule_codex" => {
                if let Some(name) = args.get("name").and_then(Value::as_str) {
                    let kind = args
                        .get("kind")
                        .and_then(Value::as_str)
                        .ok_or_else(|| anyhow!("rule_codex 带 name 时需提供 kind"))?;
                    let fact = rule_codex_lookup(kind, name);
                    Ok(json!({"hit": fact.is_some(), "fact": fact}))
                } else {
                    Ok(json!({"facts": rule_codex_facts()}))
                }
            }
            "ping" => Ok(json!({
                "schema": "harness_bridge/v1",
                "prior_version": self.cfg.prior_version,
                "engine_source_hash": self.cfg.anchors.engine_rev,
                "binary_engine_source_hash": crate::manifest::engine_source_hash(),
            })),
            other => bail!("未知工具 `{other}`（harness_tools/v1 白名单外不存在）"),
        }
    }

    fn decide(
        &mut self,
        state: &BattleState,
        side_idx: usize,
        kind: DecisionKind,
        resume: Option<(BattleAction, BattleAction)>,
    ) -> Result<Option<BattleAction>> {
        self.decision_counter += 1;
        let decision_id = format!("{}_d{:04}", self.cfg.game_id, self.decision_counter);
        let snapshot = self.build_snapshot(state, side_idx, kind);
        let legal_pairs: Vec<(String, BattleAction)> = LegalActionGenerator
            .generate_actions(state, side_idx)
            .into_iter()
            .map(|a| (action_id_for(&a), a))
            .collect();
        let legal_ids: Vec<&str> = legal_pairs.iter().map(|(id, _)| id.as_str()).collect();
        let kind_str = match kind {
            DecisionKind::ActionSelection => "action_selection",
            DecisionKind::ForcedSwitch => "forced_switch",
        };
        let msg = json!({
            "type": "decision",
            "decision_id": decision_id,
            "decision_kind": kind_str,
            "turn": state.turn,
            "side": side_idx,
            "base_seed": self.base_seed,
            "legal_actions": legal_ids,
            "has_resume": resume.is_some(),
        });
        self.write_json(&msg)?;
        let ctx = DecisionContext {
            decision_id: decision_id.clone(),
            kind,
            state: state.clone(),
            side_idx,
            snapshot,
            resume,
            legal_pairs,
        };
        loop {
            let msg = self.read_json()?;
            match msg.get("type").and_then(Value::as_str) {
                Some("tool") => {
                    let tool = msg
                        .get("tool")
                        .and_then(Value::as_str)
                        .ok_or_else(|| anyhow!("tool 消息缺 tool"))?;
                    let req_id = msg.get("id").cloned().unwrap_or(Value::Null);
                    let args = msg.get("args").cloned().unwrap_or_else(|| json!({}));
                    match self.handle_tool(&ctx, tool, &args) {
                        Ok(result) => {
                            self.write_json(&json!({
                                "type": "tool_result",
                                "id": req_id,
                                "ok": true,
                                "result": result,
                            }))?;
                        }
                        Err(e) => {
                            self.write_json(&json!({
                                "type": "tool_result",
                                "id": req_id,
                                "ok": false,
                                "error": e.to_string(),
                            }))?;
                        }
                    }
                }
                Some("choose") => {
                    let aid = msg.get("action_id").and_then(Value::as_str).unwrap_or("");
                    if let Some((_, action)) = ctx.legal_pairs.iter().find(|(id, _)| id == aid) {
                        return Ok(Some(action.clone()));
                    }
                    bail!(
                        "LLM harness 选择非法动作 `{aid}`（decision_id={decision_id}，legal={:?}）",
                        ctx.legal_pairs
                            .iter()
                            .map(|(id, _)| id.as_str())
                            .collect::<Vec<_>>()
                    );
                }
                other => bail!("LLM harness worker 消息类型未知: {other:?}"),
            }
        }
    }

    pub fn search(&mut self, state: &BattleState, side_idx: usize) -> Option<BattleAction> {
        match self.decide(state, side_idx, DecisionKind::ActionSelection, None) {
            Ok(a) => a,
            Err(e) => {
                eprintln!("[llm_harness] action_selection 失败: {e}");
                panic!("llm_harness agent error: {e}");
            }
        }
    }

    pub fn choose_forced_switch_with_resume(
        &mut self,
        state: &BattleState,
        side_idx: usize,
        alive_indices: &[usize],
        resume: Option<&(BattleAction, BattleAction)>,
    ) -> Option<usize> {
        match self.decide(
            state,
            side_idx,
            DecisionKind::ForcedSwitch,
            resume.cloned(),
        ) {
            Ok(a) => match a {
                Some(BattleAction::SwitchPet { pet_index, .. })
                    if alive_indices.contains(&pet_index) =>
                {
                    Some(pet_index)
                }
                other => {
                    eprintln!(
                        "[llm_harness] forced_switch 返回非候选动作 {other:?}; alive={alive_indices:?}"
                    );
                    panic!("llm_harness forced_switch returned non-candidate action");
                }
            },
            Err(e) => {
                eprintln!("[llm_harness] forced_switch 失败: {e}");
                panic!("llm_harness agent error: {e}");
            }
        }
    }
}

impl Drop for LlmHarnessAgent {
    fn drop(&mut self) {
        let _ = self.write_json(&json!({"type": "shutdown"}));
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

// 保留字段用于协议/诊断（worker 侧已收到 decision_id/kind；不触发 dead_code 噪声）。
impl DecisionContext {
    #[allow(dead_code)]
    fn debug_identity(&self) -> (&str, DecisionKind) {
        (&self.decision_id, self.kind)
    }
}
