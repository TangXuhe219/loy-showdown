//! `gamescript_eval`：ADR-466 S3 批3 三臂标注局产出 CLI（**不含信念侧评估**——主会话批4）。
//!
//! ```text
//! cargo run -p self-play --bin gamescript_eval -- \
//!   --games 4 --seed 20261212 --arm skeleton --out docs/evals/gamescript
//! ```
//!
//! - 剧本方（side 0）固定 `snow_corpus` 六槽（构建照抄 ai_bench 对 snow_corpus 的路径：
//!   `PoolConfig` 池配置 → `ai_bench::build_team`，含 resonance_magic=进化之力、leader_forms）；
//!   对手（side 1）= `--side1-team`（默认 `corpus_control` 规则 AI H0 对照，S3 验收口径
//!   不变；传 `snow_corpus` = 镜像对局——同阵容对消，side0 胜率差只反映计划/执行差异，
//!   「阵容强 vs 计划强」分离实验入口；结论须对照 rule-vs-rule 基线校准 side0 固有优势）。
//! - 臂（--arm）：
//!   - `skeleton`：side0 挂 [battle_ai::gamescript_agent::GamescriptAgent]
//!     （authored_snow_v1；事件源 = 引擎折叠器）；
//!   - `rule`：side0 规则 AI（H0 对照）；
//!   - `archetype_t1`：side0 挂既有 ArchetypeAgent（T1 模板开局，错剧本对照）。
//!   - `teamcard`：side0 挂同一 GamescriptAgent，骨架来源 = `--team-card` 的
//!     `team_gamescript/v1` 队卡（goal 名/自由文本归一 + member.form_id 缺省解析，
//!     降级 warning 逐行 stderr `[teamcard]` 并登记进 summary.gaps.identity）。
//! - 产物（<out>/ 下）：
//!   - `games_<arm>.jsonl`：逐局**追加式**。首行 = 队伍身份行（header，含每槽
//!     name/family_id/form_id/game_base_conf_id/instance_id——批4 由此独立重构指纹与
//!     member→槽映射）；随后 turns 行（逐回合双方动作 kind/桶/技能 id/合法集）与
//!     result 行（胜负/end_reason/parser transitions/fail 回退/skipped/gaps）。
//!   - `summary.json`：局数/平均回合/各步完成率/fail 回退率/胜率 + 缺口登记。
//!
//! 已知口径（summary.gaps.note 同步登记）：
//! - 协议天气 id 映射未定（DBT-DATA-091②）→ 天气事件跳过、setup_weather 恒 Unknown 预期；
//! - 冻结族效果 id（20580010）不在任何绑定类 → 谓词不命中；
//! - 状态/能量差分按「决策点快照差」归上一回合口径；
//! - 决策时合法集仅 skeleton 臂（执行器自身记录）有；其余臂该字段 = null（不猜）。
//!
//! 退出码：0 = 全部局跑完且文件落盘成功；非 0 = 构建/运行失败。

use std::path::PathBuf;

use clap::Parser;

#[derive(Debug, Parser)]
#[command(
    name = "gamescript_eval",
    about = "ADR-466 S3 批3：authored 骨架预设AI执行器三臂标注局产出（无信念侧评估）",
    version
)]
struct Args {
    /// 每臂对局数。
    #[arg(long, default_value_t = 4)]
    games: usize,

    /// 基准种子（逐局 `game_seed(seed, g)` 派生，与线程无关）。
    #[arg(long, default_value_t = 20261212)]
    seed: u32,

    /// 受测臂：skeleton（预设AI执行器）/ rule（H0 规则对照）/ archetype_t1（错剧本对照）
    /// / teamcard（队卡 `team_gamescript/v1` 适配后同一执行器）。
    #[arg(long, default_value = "skeleton")]
    arm: String,

    /// 输出目录（相对仓库根）。
    #[arg(long, default_value = "docs/evals/gamescript")]
    out: PathBuf,

    /// 种子库路径覆写（缺省取池配置 `db`）。
    #[arg(long)]
    db: Option<PathBuf>,

    /// 池配置 JSON（snow_corpus / corpus_control 队伍定义来源）。
    #[arg(long, default_value = "docs/evals/ai-bench/pool_v1.json")]
    config: PathBuf,

    /// side1（对手）队伍池 id；默认 corpus_control（S3 验收口径不变）。
    /// 传 `snow_corpus` = 镜像对局：同阵容对消，side0 胜率差只反映计划/执行差异。
    #[arg(long, default_value = "corpus_control")]
    side1_team: String,

    /// authored 骨架库（默认 seed_data 下的 gamescript_authored_v1.json）。
    #[arg(long, default_value = "assets/seed_data/gamescript_authored_v1.json")]
    authored: PathBuf,

    /// mined 剧本库（`mined_e<idx>_v<variant>` 骨架用；默认 seed_data/gamescript_library.json）。
    #[arg(long, default_value = "assets/seed_data/gamescript_library.json")]
    library: PathBuf,

    /// 骨架 id（authored id 或 mined_e<idx>_v<variant>；teamcard 臂忽略）。
    #[arg(long, default_value = "authored_snow_v1")]
    skeleton: String,

    /// 队卡（team_gamescript/v1）适配输入：{id,name,fingerprint,member_forms?,gamescript:{schema,vocab_version?,steps}}。
    /// 传此参数时必须 `--arm teamcard`。
    #[arg(long)]
    team_card: Option<PathBuf>,
}

fn main() {
    #[cfg(feature = "sqlite")]
    {
        match real_main() {
            Ok(code) => std::process::exit(code),
            Err(e) => {
                eprintln!("gamescript_eval 失败: {e:#}");
                std::process::exit(1);
            }
        }
    }
    #[cfg(not(feature = "sqlite"))]
    {
        eprintln!("gamescript_eval 需要 sqlite feature（种子库队伍构建）；用 -p self-play 默认特性重试");
        std::process::exit(2);
    }
}

/// 单槽队伍身份（JSONL header 行；批4 由此独立重构指纹与映射）。
#[derive(Debug, Clone, serde::Serialize)]
struct SlotIdentity {
    slot: usize,
    name: String,
    /// pets.json pet.id（= pokedex_no）；构建路径拿不到时为 null（禁猜）。
    family_id: Option<i64>,
    /// pets.json forms[].id；同上。
    form_id: Option<i64>,
    /// pets.json forms[].game_base_conf_id（六槽指纹口径）；同上。
    game_base_conf_id: Option<i64>,
    /// 引擎 PetBattleState.instance_id（= 槽位+1，双侧同为 1..6；side 字段消歧）。
    instance_id: i32,
}

#[derive(Debug, Clone, serde::Serialize)]
struct HeaderSide {
    side: usize,
    label: String,
    slots: Vec<SlotIdentity>,
}

#[cfg(feature = "sqlite")]
mod run {
    use std::collections::{HashMap, HashSet};
    use std::path::{Path, PathBuf};

    use anyhow::Context;
    use battle_ai::perception::intent::{SkillBucketTable, TemplateKind, TemplateVariant};
    use battle_ai::rng::SimpleRng;
    use battle_core::gamescript::{
        ClusterId, EffectBindings, GoalTransition, GoalVocabFile, TransitionKind,
    };
    use battle_core::models::battle_action::BattleAction;
    use battle_core::models::battle_event::BattleEvent;
    use self_play::ai_bench::{self, PoolConfig};
    use self_play::db::{Db, GameData};
    use self_play::gamescript_event_adapter::EngineEventAdapter;
    use self_play::intent_engine_fixture::TemplateAgent;
    use self_play::recorder::TurnRecorder;
    use self_play::replay_gate::TracedGame;
    use self_play::runner::{
        default_type_resolver, game_seed, run_game_traced, ArchetypeAgent, SelfPlayAgent,
    };

    use super::{Args, HeaderSide, SlotIdentity};

    pub(super) fn run(args: &Args) -> anyhow::Result<i32> {
        // ── 输入解析（照抄 ai_bench 的仓库根口径）──
        let config_path = ai_bench::resolve_input(&args.config);
        let cfg_bytes = std::fs::read(&config_path)
            .with_context(|| format!("读取池配置失败: {}", config_path.display()))?;
        let pool = PoolConfig::from_slice(&cfg_bytes)
            .with_context(|| format!("池配置校验失败: {}", config_path.display()))?;
        let db_path = ai_bench::resolve_input(
            &args
                .db
                .clone()
                .or_else(|| pool.db.as_ref().map(PathBuf::from))
                .unwrap_or_else(|| PathBuf::from(".dev_data/loy_showdown.sqlite")),
        );
        let out_dir = if args.out.is_absolute() {
            args.out.clone()
        } else {
            ai_bench::repo_root().join(&args.out)
        };
        let authored_path = ai_bench::resolve_input(&args.authored);
        let team_card_path = args
            .team_card
            .as_ref()
            .map(|p| ai_bench::resolve_input(p));

        // ── 队伍构建（ai_bench 单一路径，禁另造队伍口径）──
        let db = Db::open(Path::new(&db_path))
            .with_context(|| format!("打开种子库失败: {}", db_path.display()))?;
        let team_def = |id: &str| -> anyhow::Result<_> {
            pool.teams
                .iter()
                .find(|t| t.id == id)
                .cloned()
                .ok_or_else(|| anyhow::anyhow!("池配置缺队伍 {id}"))
        };
        let snow = ai_bench::build_team(&team_def("snow_corpus")?, &db)?;
        let ctrl = ai_bench::build_team(&team_def(&args.side1_team)?, &db)?;
        let data = GameData::load(&db)?;

        // ── 身份表：pets.json（form_uid → family/form/conf id；缺 = null + 登记，禁猜）──
        let pets_json_path = ai_bench::resolve_input(Path::new("assets/seed_data/pets.json"));
        let identity_by_form_uid = load_identity_map(&pets_json_path);
        let mut identity_gaps: Vec<String> = Vec::new();
        let snow_header = header_side(0, &snow.label, &snow.pets, &identity_by_form_uid, &mut identity_gaps);
        let ctrl_header = header_side(1, &ctrl.label, &ctrl.pets, &identity_by_form_uid, &mut identity_gaps);

        // ── skill ref 解析表（skills.json：协议 id ↔ 技能名；seed 路径 spec.id=名）──
        let skills_json_path = ai_bench::resolve_input(Path::new("assets/seed_data/skills.json"));
        let (skill_names, skill_refs) = load_skill_maps(&skills_json_path)
            .with_context(|| format!("解析技能表失败: {}", skills_json_path.display()))?;

        // ── 词表/绑定（battle-core 反序列化形态直读 seed 资产；禁手改）──
        let vocab_path =
            ai_bench::resolve_input(Path::new("assets/seed_data/gamescript_goal_vocab.json"));
        let bindings_path =
            ai_bench::resolve_input(Path::new("assets/seed_data/gamescript_effect_bindings.json"));
        let vocab: GoalVocabFile = serde_json::from_str(
            &std::fs::read_to_string(&vocab_path)
                .with_context(|| format!("读取词表失败: {}", vocab_path.display()))?,
        )?;
        let bindings: EffectBindings = serde_json::from_str(
            &std::fs::read_to_string(&bindings_path)
                .with_context(|| format!("读取绑定表失败: {}", bindings_path.display()))?,
        )?;
        let vocab_version = vocab.vocab_version.clone();
        // RM-AI-031 评估切片分层（ADR-593 D9）：goal id → goal_type（缺省/未知 = achieve）。
        let goal_types: HashMap<String, String> = vocab
            .goals
            .iter()
            .map(|g| {
                let t = match g.goal_type_or_default() {
                    battle_core::gamescript::GoalType::Maintain => "maintain",
                    battle_core::gamescript::GoalType::Deny => "deny",
                    battle_core::gamescript::GoalType::Achieve => "achieve",
                };
                (g.id.clone(), t.to_string())
            })
            .collect();
        // RM-AI-031 互斥翻车 strict_order 判定：goal id → priority（词表缺省 = 0 等权）。
        let goal_priorities: HashMap<String, i32> =
            vocab.goals.iter().map(|g| (g.id.clone(), g.priority)).collect();

        // ── 骨架来源：authored 库（其余臂）或队卡适配（teamcard 臂）──
        let teamcard_arm = args.arm == "teamcard";
        if teamcard_arm {
            // 复核 W1：--authored 在 teamcard 下不生效，显式提示而非静默忽略。
            eprintln!("[teamcard] 注：--authored 在 teamcard 臂下不生效（骨架来源 = --team-card）");
        }
        let (skeleton, card_warnings, warning_prefix) = if teamcard_arm {
            let card_path = team_card_path
                .as_ref()
                .ok_or_else(|| anyhow::anyhow!("--arm teamcard 必须配 --team-card <队卡 JSON>"))?;
            let bytes = std::fs::read(card_path)
                .with_context(|| format!("读取队卡失败: {}", card_path.display()))?;
            let mut card: battle_ai::gamescript_agent::TeamCardFile =
                serde_json::from_slice(&bytes)
                    .with_context(|| format!("队卡 JSON 解析失败: {}", card_path.display()))?;
            // `member.form_id` 缺省解析表（family_id → form_id）：由本 CLI（调用方）从
            // 评测队伍六槽补齐；队卡内显式条目优先，不覆盖（禁猜）。
            // 同 family 多 form 同时在场时 family_id 无法唯一反推 → 记歧义、不填。
            let mut forms_by_family: std::collections::HashMap<i64, Option<i64>> =
                std::collections::HashMap::new();
            for slot in &snow_header.slots {
                if let (Some(family_id), Some(form_id)) = (slot.family_id, slot.form_id) {
                    match forms_by_family.get_mut(&family_id) {
                        None => {
                            forms_by_family.insert(family_id, Some(form_id));
                        }
                        Some(existing) => {
                            if matches!(*existing, Some(f) if f != form_id) {
                                *existing = None;
                            }
                        }
                    }
                }
            }
            for (family_id, form_id) in forms_by_family {
                match form_id {
                    Some(form_id) => {
                        card.member_forms.entry(family_id).or_insert(form_id);
                    }
                    None => identity_gaps
                        .push(format!("team_card_member_form_ambiguous:{family_id}")),
                }
            }
            let conv = battle_ai::gamescript_agent::skeleton_from_team_card(&card, &vocab)
                .map_err(anyhow::Error::msg)?;
            for w in &conv.warnings {
                eprintln!("[teamcard] {w}");
            }
            (conv.skeleton, conv.warnings, "team_card")
        } else if battle_ai::gamescript_agent::parse_mined_skeleton_id(&args.skeleton).is_some() {
            let library_path = ai_bench::resolve_input(&args.library);
            let conv = battle_ai::gamescript_agent::load_mined_skeleton(
                &library_path,
                &args.skeleton,
            )
            .map_err(anyhow::Error::msg)?;
            for w in &conv.warnings {
                eprintln!("[mined] {w}");
            }
            (conv.skeleton, conv.warnings, "mined")
        } else {
            (
                battle_ai::gamescript_agent::load_authored_skeleton(
                    &authored_path,
                    &args.skeleton,
                )
                .map_err(anyhow::Error::msg)?,
                Vec::new(),
                "authored",
            )
        };
        for w in &card_warnings {
            identity_gaps.push(format!("{warning_prefix}:{w}"));
        }
        if skeleton.vocab_version != vocab_version {
            anyhow::bail!(
                "骨架 vocab_version {} ≠ 词表 {vocab_version}（ADR-466 D1 单源约束）",
                skeleton.vocab_version
            );
        }
        let conf_by_slot: Vec<Option<i64>> =
            snow_header.slots.iter().map(|s| s.game_base_conf_id).collect();
        let mut fingerprint_sorted = skeleton.fingerprint.clone();
        fingerprint_sorted.sort();
        let mut built_sorted = conf_by_slot
            .iter()
            .filter_map(|c| *c)
            .collect::<Vec<i64>>();
        built_sorted.sort();
        if teamcard_arm && fingerprint_sorted.is_empty() {
            // 队卡未带指纹：显式降级（登记缺口后继续），不拿空多集冒充匹配。
            identity_gaps.push("team_card_fingerprint_missing".to_string());
        } else if fingerprint_sorted != built_sorted {
            if teamcard_arm {
                // 队卡不属于评测队伍 → 跑出来的数字无意义，直接拒跑。
                anyhow::bail!(
                    "队卡指纹 {fingerprint_sorted:?} ≠ 构建队 conf 多集 {built_sorted:?}\
                     （队卡不属于评测队伍，数字无意义）"
                );
            }
            identity_gaps.push(format!(
                "骨架指纹 {fingerprint_sorted:?} ≠ 构建队 conf 多集 {built_sorted:?}（身份表缺口或队变动）"
            ));
        }
        let mut slot_map: Vec<(i64, i64, usize)> = Vec::new();
        for step in &skeleton.steps {
            if let Some(m) = step.member {
                match snow_header.slots.iter().position(|s| {
                    s.family_id == Some(m.family_id) && s.form_id == Some(m.form_id)
                }) {
                    Some(pos) => slot_map.push((m.family_id, m.form_id, pos)),
                    None if teamcard_arm => {
                        // 队卡成员不在构建队：登记缺口并继续（该步 switch_in 会由
                        // agent 记 switch_no_member/member_not_in_team 显式跳过）。
                        identity_gaps.push(format!(
                            "team_card_member_not_in_team:{}/{}",
                            m.family_id, m.form_id
                        ));
                    }
                    None => anyhow::bail!(
                        "骨架步 member {}/{} 不在 snow_corpus 六槽（身份表缺失或队变动）",
                        m.family_id,
                        m.form_id
                    ),
                }
            }
        }

        std::fs::create_dir_all(&out_dir)?;
        let jsonl_path = out_dir.join(format!("games_{}.jsonl", args.arm));
        // 追加式逐局一行：本批口径 = 本轮运行覆盖旧同臂文件（防跨 seed 混线），逐局追加。
        std::fs::write(&jsonl_path, "")?;

        // 集群空间（adapter 约定）：执行方 1..=6，对手方 401..=406。
        let members: HashSet<ClusterId> = (1..=6).collect();
        let opponents: HashSet<ClusterId> = (401..=406).collect();

        for g in 0..args.games {
            let mut rng = SimpleRng::from_seed(game_seed(args.seed, g as u64));
            let mut rec = TurnRecorder::benchmark();

            // 对手 = --side1-team 队伍的规则 AI（默认 corpus_control H0 对照；镜像消融传 snow_corpus）。
            let mut a1 = SelfPlayAgent::rule(default_type_resolver);
            let mut a0 = match args.arm.as_str() {
                "rule" => SelfPlayAgent::rule(default_type_resolver),
                "archetype_t1" => SelfPlayAgent::Archetype(Box::new(ArchetypeAgent::new(
                    TemplateAgent::new(TemplateKind::T1, TemplateVariant::Default).with_batch_len(3),
                    6,
                ))),
                _ => {
                    // skeleton / teamcard：同一执行器（骨架来源已在上方按臂分流；
                    // teamcard 只是骨架适配通道不同），每局全新执行器（parser/推进状态按局隔离）。
                    let adapter = EngineEventAdapter::new(
                        vocab.clone(),
                        bindings.clone(),
                        members.clone(),
                        opponents.clone(),
                        skill_refs.clone(),
                    );
                    let agent = battle_ai::gamescript_agent::GamescriptAgent::new(
                        skeleton.clone(),
                        slot_map.clone(),
                        skill_names.clone(),
                        Box::new(adapter),
                    );
                    SelfPlayAgent::Gamescript(Box::new(agent))
                }
            };

            // 同一条执行路径 + 轨迹收集（traced 不改变对局；首 turn-op = 决策动作对）。
            let (outcome, traced) = run_game_traced(
                g, &snow.sourced, &ctrl.sourced, &data.global_skill_pool, &mut rng, &mut rec,
                &mut a0, &mut a1,
            );

            // ── 剧本方标注（skeleton 臂）──
            let mut annotation_json = serde_json::Value::Null;
            let mut decision_rows: Vec<battle_ai::gamescript_agent::DecisionRecord> = Vec::new();
            if let SelfPlayAgent::Gamescript(agent) = &mut a0 {
                // 局末 flush：最后一回合的引擎事件折进 parser（无 state，差分记缺口）。
                agent.flush_final(&outcome.events);
                let ann = agent.annotation();
                decision_rows = agent.decision_log().to_vec();
                annotation_json = serde_json::to_value(&ann)?;
            }

            // ── 逐回合双方动作（traced 首 turn-op + 事件交叉标注技能名/id/在场实例）──
            let turns_row = build_turn_rows(
                &traced,
                &outcome.events,
                (&snow_header, &ctrl_header),
                &decision_rows,
                &skill_refs,
            );

            // ── JSONL：header 行 + turns 行 + result 行 ──
            let header = serde_json::json!({
                "type": "teams",
                "game": g,
                "seed": args.seed,
                "arm": args.arm,
                "vocab_version": vocab_version,
                "fingerprint": fingerprint_sorted,
                "sides": [&snow_header, &ctrl_header],
            });
            let result = serde_json::json!({
                "type": "result",
                "game": g,
                "seed": args.seed,
                "arm": args.arm,
                "end_reason": outcome.end_reason,
                "winner_idx": outcome.winner_idx,
                "total_turns": outcome.total_turns,
                "side0_won": outcome.winner_idx == 0,
                "annotation": annotation_json,
                "identity_gaps": identity_gaps,
            });
            append_jsonl(&jsonl_path, &[header, turns_row, result])?;

            println!(
                "[game {g}] arm={} winner={} end={} turns={}",
                args.arm, outcome.winner_idx, outcome.end_reason, outcome.total_turns
            );
        }

        // ── summary.json（本臂口径；从 JSONL result 行单源聚合）──
        write_summary(
            &out_dir,
            &jsonl_path,
            args,
            &vocab_version,
            &identity_gaps,
            &goal_types,
            &goal_priorities,
        )?;
        println!("JSONL: {}", jsonl_path.display());
        println!("summary: {}", out_dir.join("summary.json").display());
        Ok(0)
    }

    /// pets.json → form_uid → (family_id, form_id, game_base_conf_id?)（只读，缺 = None）。
    fn load_identity_map(path: &Path) -> HashMap<String, (i64, i64, Option<i64>)> {
        let mut out = HashMap::new();
        let Ok(content) = std::fs::read_to_string(path) else {
            return out;
        };
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&content) else {
            return out;
        };
        let Some(pets) = v["pets"].as_array() else { return out };
        for p in pets {
            let family = p["id"].as_i64();
            let Some(forms) = p["forms"].as_array() else { continue };
            for f in forms {
                let Some(uid) = f["form_uid"].as_str() else { continue };
                out.insert(
                    uid.to_string(),
                    (
                        family.unwrap_or_default(),
                        f["id"].as_i64().unwrap_or_default(),
                        f["game_base_conf_id"].as_i64(),
                    ),
                );
            }
        }
        out
    }

    /// BuiltTeam 六槽 → header 身份行（缺身份 = null + 缺口登记，禁猜）。
    fn header_side(
        side: usize,
        label: &str,
        pets: &[boundary_common::snapshot::SnapPet],
        identity: &HashMap<String, (i64, i64, Option<i64>)>,
        gaps: &mut Vec<String>,
    ) -> HeaderSide {
        let slots = pets
            .iter()
            .enumerate()
            .map(|(slot, p)| {
                let id = p.form_uid.as_deref().and_then(|u| identity.get(u));
                if id.is_none() {
                    gaps.push(format!(
                        "side{side} slot{slot} `{}`：pets.json 无 form_uid `{:?}` 记录 → family/form/conf 填 null",
                        p.name, p.form_uid
                    ));
                }
                SlotIdentity {
                    slot,
                    name: p.name.clone(),
                    family_id: id.map(|x| x.0),
                    form_id: id.map(|x| x.1),
                    game_base_conf_id: id.and_then(|x| x.2),
                    instance_id: slot as i32 + 1,
                }
            })
            .collect();
        HeaderSide { side, label: label.to_string(), slots }
    }

    /// skills.json → (协议 id→名, 名→协议 id)。
    fn load_skill_maps(path: &Path) -> anyhow::Result<(HashMap<u64, String>, HashMap<String, u64>)> {
        let content = std::fs::read_to_string(path)?;
        let v: serde_json::Value = serde_json::from_str(&content)?;
        let mut by_id = HashMap::new();
        let mut by_name = HashMap::new();
        for s in v["skills"].as_array().into_iter().flatten() {
            let (Some(id), Some(name)) = (s["id"].as_u64(), s["name"].as_str()) else { continue };
            by_id.insert(id, name.to_string());
            by_name.insert(name.to_string(), id);
        }
        Ok((by_id, by_name))
    }

    /// 追加式写 JSONL（逐行一行）。
    fn append_jsonl(path: &Path, lines: &[serde_json::Value]) -> anyhow::Result<()> {
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
        for l in lines {
            writeln!(f, "{l}")?;
        }
        Ok(())
    }

    /// 逐回合行：traced 首 turn-op 决策动作 + 事件交叉标注（技能名/id、在场实例）。
    fn build_turn_rows(
        traced: &TracedGame,
        events: &[BattleEvent],
        headers: (&HeaderSide, &HeaderSide),
        decision_rows: &[battle_ai::gamescript_agent::DecisionRecord],
        skill_refs: &HashMap<String, u64>,
    ) -> serde_json::Value {
        // spec.id（"{名}_{槽}"，build_pet 单点；首领化不改 spec.id）→ (side, instance)。
        let mut slot_by_spec: HashMap<String, (usize, i32)> = HashMap::new();
        for h in [headers.0, headers.1] {
            for s in &h.slots {
                slot_by_spec.insert(format!("{}_{}", s.name, s.slot), (h.side, s.instance_id));
            }
        }
        // 事件按 "1.5"（复活扫描 = pre_action 首阶段）分段：段 i（i≥1）= 回合 i 的事件；
        // 段 0 = 首回合前的杂项（通常空）。
        let mut segments: Vec<Vec<&BattleEvent>> = vec![Vec::new()];
        for e in events {
            if matches!(e, BattleEvent::PhaseStart { phase_code, .. } if phase_code == "1.5") {
                segments.push(Vec::new());
            }
            segments.last_mut().unwrap().push(e);
        }

        // 首 turn-op：`frame.turn` 是 execute 后的回合号（引擎回合末 +1；终局提前返回
        // 不递增）→ 不可直接作键。改用 op 序分组：每次循环 = pre_action op + 其后 1..n 个
        // turn op（暂停恢复同回合多次 execute 不夹 pre_action）⇒ 第 k 组首 op = 回合 k 的
        // 决策动作对。
        let mut first_op_by_turn: HashMap<i32, &self_play::replay_gate::TracedOp> = HashMap::new();
        let mut pre_count = 0usize;
        for op in &traced.ops {
            if op.frame.op == "pre_action" {
                pre_count += 1;
                continue;
            }
            if op.frame.op == "turn" {
                // 组内首条 = 初始 execute；后续（恢复重执行）不覆盖。
                first_op_by_turn.entry(pre_count as i32).or_insert(op);
            }
        }
        // 剧本方决策日志按回合索引（skeleton 臂专用：kind/步/桶/合法集）。
        // 同回合多条（skipped 后发出）取最后一条 = 实际执行动作（TemplateAgent 同口径）。
        let mut decision_by_turn: HashMap<i32, &battle_ai::gamescript_agent::DecisionRecord> =
            HashMap::new();
        for r in decision_rows {
            decision_by_turn.insert(r.turn, r);
        }

        let table = SkillBucketTable::embedded();
        let mut current: [i32; 2] = [1, 1]; // 决策时刻在场实例（跨回合跟踪）
        let mut turn_rows = Vec::new();
        for (seg_idx, seg) in segments.iter().enumerate().skip(1) {
            let turn = seg_idx as i32;
            // 决策时刻在场 = 本段事件处理前快照（事件序内的换人更新不回溯本行）。
            let before = current;
            let op = first_op_by_turn.get(&turn).copied();

            // 事件交叉：首次施放（技能名/id）、换人更新在场。
            let mut cast: [Option<(String, Option<u64>)>; 2] = [None, None];
            for e in seg {
                match e {
                    BattleEvent::Damage { attacker_id, skill_id, skill_name, .. } => {
                        if let Some(&(s, _)) = slot_by_spec.get(attacker_id.as_str()) {
                            if cast[s].is_none() {
                                let id = skill_id
                                    .parse::<u64>()
                                    .ok()
                                    .or_else(|| skill_refs.get(skill_name).copied());
                                cast[s] = Some((skill_name.clone(), id));
                            }
                            current[s] = slot_by_spec[attacker_id.as_str()].1;
                        }
                    }
                    BattleEvent::SkillUsed { player_id, skill_id, skill_name, .. } => {
                        let s = match player_id.as_str() {
                            "p1" => 0,
                            "p2" => 1,
                            _ => continue,
                        };
                        if cast[s].is_none() {
                            let id = skill_id
                                .parse::<u64>()
                                .ok()
                                .or_else(|| skill_refs.get(skill_name).copied());
                            cast[s] = Some((skill_name.clone(), id));
                        }
                    }
                    BattleEvent::Switch { player_id, new_pet_id, .. } => {
                        let s = match player_id.as_str() {
                            "p1" => 0,
                            "p2" => 1,
                            _ => continue,
                        };
                        if let Some(&(side, inst)) = slot_by_spec.get(new_pet_id.as_str()) {
                            if side == s {
                                current[s] = inst;
                            }
                        }
                    }
                    _ => {}
                }
            }

            let mut actions = Vec::new();
            for side in 0..2usize {
                // skeleton 臂 side0：执行器决策记录权威（kind/步/桶/合法集/在场实例）。
                let record = (side == 0).then(|| decision_by_turn.get(&turn)).flatten();
                let traced_action = op.and_then(|o| o.actions.as_ref()).map(|a| &a[side]);
                let (kind, skill_name, skill_id, bucket, step_index, legal_available);
                if let Some(r) = record {
                    kind = r.kind.to_string();
                    skill_name = r.skill_name.clone();
                    skill_id = r.skill_id;
                    bucket = r.bucket.map(|b| format!("A{}", b.index() + 1));
                    step_index = r.step_index;
                    legal_available = Some(
                        r.available
                            .iter()
                            .enumerate()
                            .filter(|(_, ok)| **ok)
                            .map(|(i, _)| format!("A{}", i + 1))
                            .collect::<Vec<_>>(),
                    );
                    current[0] = r.actor_instance_id;
                } else {
                    kind = match traced_action {
                        Some(BattleAction::UseSkill { .. }) => "skill".to_string(),
                        Some(BattleAction::SwitchPet { .. }) => "switch".to_string(),
                        Some(BattleAction::ResonanceOnly) => "resonance_item".to_string(),
                        Some(BattleAction::Wait) => "wait".to_string(),
                        None => "none_observed".to_string(),
                    };
                    skill_name = cast[side].as_ref().map(|(n, _)| n.clone());
                    skill_id = cast[side].as_ref().and_then(|(_, i)| *i);
                    bucket = match traced_action {
                        Some(BattleAction::SwitchPet { .. }) => Some("A9".to_string()),
                        Some(BattleAction::UseSkill { .. }) => {
                            skill_name.as_ref().map(|n| {
                                format!("A{}", table.resolve("", None, Some(n)).index() + 1)
                            })
                        }
                        _ => None,
                    };
                    step_index = None;
                    // 决策时合法集非执行器不可得（不猜，登记口径）。
                    legal_available = None;
                    if let Some(BattleAction::SwitchPet { pet_index, .. }) = traced_action {
                        current[side] = *pet_index as i32 + 1;
                    }
                }
                actions.push(serde_json::json!({
                    "side": side,
                    "actor_instance_id": before[side],
                    "kind": kind,
                    "skill_id": skill_id,
                    "skill_name": skill_name,
                    "bucket": bucket,
                    "step_index": step_index,
                    "legal_available": legal_available,
                }));
            }
            turn_rows.push(serde_json::json!({ "turn": turn, "actions": actions }));
        }
        serde_json::json!({ "type": "turns", "turn_rows": turn_rows })
    }

    /// summary.json（本臂口径；从 JSONL result 行单源聚合）。
    fn write_summary(
        out_dir: &Path,
        jsonl_path: &Path,
        args: &Args,
        vocab_version: &str,
        identity_gaps: &[String],
        goal_types: &HashMap<String, String>,
        goal_priorities: &HashMap<String, i32>,
    ) -> anyhow::Result<()> {
        let content = std::fs::read_to_string(jsonl_path)?;
        let mut games = 0u32;
        let mut wins = 0u32;
        let mut total_turns = 0u64;
        let mut step_done: HashMap<String, (u32, u32)> = HashMap::new();
        let mut goal_done: HashMap<String, (u32, u32)> = HashMap::new();
        let mut fail_fallback_games = 0u32;
        let mut unverified_totals: HashMap<String, u32> = HashMap::new();
        let mut gap_counts: HashMap<String, u32> = HashMap::new();
        // RM-AI-031 目标条件评估切片（consume result 行 annotation.goal_transitions）：
        // 达成代价 v1 = 每局每 goal 首次 Completed 的 turn（达成回合数口径）；
        // 互斥翻车 = on_conflict strict_order 判定（单词表 priority；缺省等权 0）。
        let mut completion_turns: HashMap<String, Vec<u32>> = HashMap::new();
        let mut goal_conflict_games = 0u32;
        let mut conflict_pair_games: HashMap<(String, String), u32> = HashMap::new();
        // RM-AI-031 资源消耗型达成代价 v2：goal Completed 时资源账本快照
        // （my_energy / my_lives / my_hp_pct / my_resonance_uses_left）。
        let mut cost_energy: HashMap<String, Vec<f64>> = HashMap::new();
        let mut cost_lives: HashMap<String, Vec<f64>> = HashMap::new();
        let mut cost_hp_pct: HashMap<String, Vec<f64>> = HashMap::new();
        let mut cost_resonance: HashMap<String, Vec<f64>> = HashMap::new();
        for line in content.lines() {
            let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else { continue };
            if v["type"] != "result" {
                continue;
            }
            games += 1;
            if v["winner_idx"] == 0 {
                wins += 1;
            }
            total_turns += v["total_turns"].as_u64().unwrap_or(0);
            let ann = &v["annotation"];
            if ann["fail_triggers"].as_array().map(|a| !a.is_empty()).unwrap_or(false) {
                fail_fallback_games += 1;
            }
            // 谓词完成口径：该 goal 出现过 Completed 转移（parser 效果落账判定）。
            let completed_goals: Vec<&str> = ann["goal_transitions"]
                .as_array()
                .map(|ts| {
                    ts.iter()
                        .filter(|t| t["kind"] == "completed")
                        .filter_map(|t| t["goal"].as_str())
                        .collect()
                })
                .unwrap_or_default();
            // RM-AI-031 目标条件评估切片：达成代价（首次 Completed 的 turn）+
            // 互斥翻车 strict_order 判定（goal_layer::goal_conflict_pairs）。
            if let Some(ts) = ann["goal_transitions"].as_array() {
                let mut seen_goals: std::collections::HashSet<&str> =
                    std::collections::HashSet::new();
                let mut transitions: Vec<GoalTransition> = Vec::new();
                for t in ts {
                    let turn = t["turn"].as_u64().unwrap_or(0) as u32;
                    let Some(goal) = t["goal"].as_str() else { continue };
                    match t["kind"].as_str() {
                        Some("completed") => {
                            transitions.push(GoalTransition {
                                goal: goal.to_string(),
                                kind: TransitionKind::Completed,
                                turn,
                                actor: None,
                            });
                            if seen_goals.insert(goal) {
                                completion_turns
                                    .entry(goal.to_string())
                                    .or_default()
                                    .push(turn);
                            }
                        }
                        Some("lost") => transitions.push(GoalTransition {
                            goal: goal.to_string(),
                            kind: TransitionKind::Lost,
                            turn,
                            actor: None,
                        }),
                        _ => {}
                    }
                }
                let pairs =
                    battle_ai::goal_layer::goal_conflict_pairs(&transitions, goal_priorities);
                if !pairs.is_empty() {
                    goal_conflict_games += 1;
                    for p in pairs {
                        *conflict_pair_games.entry(p).or_insert(0) += 1;
                    }
                }
            }
            // RM-AI-031 资源消耗型达成代价 v2：annotation.goal_cost_evidence 达成时资源快照。
            if let Some(rows) = ann["goal_cost_evidence"].as_array() {
                for r in rows {
                    let Some(g) = r["goal"].as_str() else { continue };
                    if let Some(e) = r["ledger"]["my_energy"].as_f64() {
                        cost_energy.entry(g.to_string()).or_default().push(e);
                    }
                    if let Some(l) = r["ledger"]["my_lives"].as_f64() {
                        cost_lives.entry(g.to_string()).or_default().push(l);
                    }
                    if let Some(h) = r["ledger"]["my_hp_pct"].as_f64() {
                        cost_hp_pct.entry(g.to_string()).or_default().push(h);
                    }
                    if let Some(c) = r["ledger"]["my_resonance_uses_left"].as_f64() {
                        cost_resonance.entry(g.to_string()).or_default().push(c);
                    }
                }
            }
            for key in ann["unverified"].as_object().into_iter().flatten() {
                if let Some(goal) = key.0.split('|').next() {
                    *unverified_totals.entry(goal.to_string()).or_default() +=
                        key.1.as_u64().unwrap_or(0) as u32;
                }
            }
            if let Some(gaps) = ann["source_gaps"].as_object() {
                for (k, val) in gaps {
                    *gap_counts.entry(k.clone()).or_default() += val.as_u64().unwrap_or(0) as u32;
                }
            }
            // 各步动作发出率：步 actions 全部合法发出（游标走完步进口径；非完成判定）。
            if let Some(prog) = ann["step_progress"].as_array() {
                for s in prog {
                    let goal = s["goal"].as_str().unwrap_or("?").to_string();
                    let total = s["actions_total"].as_u64().unwrap_or(0);
                    let emitted = s["actions_emitted"].as_u64().unwrap_or(0);
                    let e = step_done.entry(goal.clone()).or_insert((0, 0));
                    e.1 += 1;
                    if total > 0 && emitted >= total {
                        e.0 += 1;
                    }
                    let g = goal_done.entry(goal.clone()).or_insert((0, 0));
                    g.1 += 1;
                    if completed_goals.contains(&goal.as_str()) {
                        g.0 += 1;
                    }
                }
            }
        }
        let n = games.max(1) as f64;
        // RM-AI-031 评估切片按 goal_type 分层（ADR-593 D9）：goal_done 汇总到类型维度。
        let mut by_type: HashMap<String, (u32, u32)> = HashMap::new();
        for (goal, (done, total)) in &goal_done {
            let t = goal_types
                .get(goal)
                .cloned()
                .unwrap_or_else(|| "achieve".to_string());
            let e = by_type.entry(t).or_insert((0, 0));
            e.0 += done;
            e.1 += total;
        }
        // RM-AI-031 资源消耗型达成代价 v2：均值 or null（无样本显式 null 不编）。
        let mean_or_null = |v: Option<&Vec<f64>>| -> serde_json::Value {
            match v {
                Some(xs) if !xs.is_empty() => {
                    serde_json::json!(xs.iter().sum::<f64>() / xs.len() as f64)
                }
                _ => serde_json::Value::Null,
            }
        };
        let summary = serde_json::json!({
            "arm": args.arm,
            "side1_team": args.side1_team,
            "seed": args.seed,
            "games": games,
            "avg_turns": total_turns as f64 / n,
            "win_rate_side0": wins as f64 / n,
            "fail_fallback_rate": fail_fallback_games as f64 / n,
            // 各 goal 谓词完成率（parser transitions 的 Completed 流；效果落账口径——
            // 禁以「动作发出」冒充完成，ADR-466 D8 / L1-019）。
            "goal_completion": goal_done.iter().map(|(goal, (done, total))|
                serde_json::json!({"goal": goal, "goal_type": goal_types.get(goal).map(String::as_str).unwrap_or("achieve"), "completed_games": done, "games": total}))
                .collect::<Vec<_>>(),
            // 按 goal_type 分层聚合（ADR-593 D9；achieve/maintain/deny 三档）。
            "goal_completion_by_type": by_type.iter().map(|(t, (done, total))|
                serde_json::json!({"goal_type": t, "completed_games": done, "games": total}))
                .collect::<Vec<_>>(),
            // 步动作发出率（执行器推进口径 = 游标走完；**不是完成判定**，仅供核对执行轨迹）。
            "step_emission": step_done.iter().map(|(goal, (done, total))|
                serde_json::json!({"goal": goal, "all_emitted_games": done, "games": total}))
                .collect::<Vec<_>>(),
            // RM-AI-031 目标条件评估切片：达成代价 v1（达成回合数口径——每局首次
            // Completed 的 turn 均值）与互斥翻车（on_conflict strict_order 判定）。
            "goal_cost": completion_turns.iter().map(|(goal, turns)| {
                let mean = turns.iter().sum::<u32>() as f64 / turns.len().max(1) as f64;
                serde_json::json!({"goal": goal, "goal_type": goal_types.get(goal).map(String::as_str).unwrap_or("achieve"), "games_completed": turns.len(), "mean_completion_turn": mean,
                    // RM-AI-031 资源消耗型达成代价 v2：达成时资源快照均值
                    // （my_energy / my_lives / my_hp_pct / my_resonance_uses_left；无样本 null）。
                    "mean_my_energy_at_completion": mean_or_null(cost_energy.get(goal)),
                    "mean_my_lives_at_completion": mean_or_null(cost_lives.get(goal)),
                    "mean_my_hp_pct_at_completion": mean_or_null(cost_hp_pct.get(goal)),
                    "mean_my_resonance_uses_left_at_completion": mean_or_null(cost_resonance.get(goal))})
            }).collect::<Vec<_>>(),
            "goal_conflict_games": goal_conflict_games,
            "goal_conflict_rate": goal_conflict_games as f64 / n,
            // RM-AI-031 互斥翻车对分布（on_conflict strict_order；按 lost/completed 对计数）。
            "goal_conflict_pairs": conflict_pair_games.iter().map(|((lost, completed), games)|
                serde_json::json!({"lost_goal": lost, "completed_goal": completed, "games": games}))
                .collect::<Vec<_>>(),
            "vocab_version": vocab_version,
            "gaps": {
                "identity": identity_gaps,
                "adapter_gap_counts": gap_counts,
                "unverified_goals": unverified_totals,
                "note": "①天 weather id 映射未定（DBT-DATA-091②）→ weather_skipped、setup_weather 恒 Unknown 属预期；②冻结族 20580010 不在任何绑定类；③状态/能量/在场差分按决策点快照差归上一回合；④决策时合法集仅 skeleton 臂有（其余臂 null，不猜）；⑤goal_completion = parser 谓词转移口径，step_emission 仅动作发出口径（二者不等价）；⑥goal_cost 达成代价 v1 = 达成回合数口径（首次 Completed 的 turn 均值；资源消耗型 v2 见 ⑨）；⑦goal_conflict_games 互斥翻车 = on_conflict strict_order 判定（同回合不同目标：Lost 优先级 ≥ Completed 优先级 ⇒ 翻车；词表 priority 缺省等权 0 ⇒ 退化为 Completed+Lost 并存代理，不计同 goal 失守再达成）；goal_conflict_pairs = 翻车对分布；⑧goal_completion_by_type 按 goal_type 分层（ADR-593 D9；缺省/未知=achieve）；⑨goal_cost 的 mean_my_energy_at_completion/mean_my_lives_at_completion/mean_my_hp_pct_at_completion/mean_my_resonance_uses_left_at_completion = 资源消耗型达成代价 v2（达成时 ResourceLedger 快照；近似口径：取 Completed 被观测到的下一个决策点 state，可能含回合初回能微偏；无样本 null）",
            },
        });
        std::fs::write(out_dir.join("summary.json"), serde_json::to_string_pretty(&summary)?)?;
        Ok(())
    }
}

#[cfg(feature = "sqlite")]
fn real_main() -> anyhow::Result<i32> {
    let args = Args::parse();
    if !matches!(
        args.arm.as_str(),
        "skeleton" | "rule" | "archetype_t1" | "teamcard"
    ) {
        anyhow::bail!(
            "未知 --arm {}（skeleton|rule|archetype_t1|teamcard）",
            args.arm
        );
    }
    // 队卡与臂必须配套：有 card 必须 teamcard；teamcard 必须有 card。
    match (args.team_card.is_some(), args.arm.as_str()) {
        (true, "teamcard") | (false, "skeleton" | "rule" | "archetype_t1") => {}
        (true, _) => anyhow::bail!(
            "--team-card 只用于 --arm teamcard（当前 --arm {}）",
            args.arm
        ),
        (false, _) => anyhow::bail!("--arm teamcard 必须配 --team-card <队卡 JSON>"),
    }
    run::run(&args)
}

#[cfg(all(test, feature = "sqlite"))]
mod tests {
    use super::*;

    /// 冒烟：skeleton 臂 --games 1 全链路（构建→对局→JSONL/summary 落盘）exit 0。
    /// 需要仓库默认种子库（.dev_data/loy_showdown.sqlite）；产物进临时目录。
    #[test]
    fn smoke_skeleton_one_game_writes_files() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let args = Args {
            games: 1,
            seed: 20261212,
            arm: "skeleton".to_string(),
            out: tmp.path().to_path_buf(),
            db: None,
            config: PathBuf::from("docs/evals/ai-bench/pool_v1.json"),
            side1_team: "corpus_control".to_string(),
            authored: PathBuf::from("assets/seed_data/gamescript_authored_v1.json"),
            library: PathBuf::from("assets/seed_data/gamescript_library.json"),
            skeleton: "authored_snow_v1".to_string(),
            team_card: None,
        };
        let code = run::run(&args).expect("run ok");
        assert_eq!(code, 0);
        let jsonl = tmp.path().join("games_skeleton.jsonl");
        assert!(jsonl.exists(), "JSONL 应落盘");
        let content = std::fs::read_to_string(&jsonl).unwrap();
        let lines: Vec<&str> = content.lines().collect();
        assert!(lines.len() >= 3, "至少 header+turns+result 三行: {lines:?}");
        let header: serde_json::Value = serde_json::from_str(lines[0]).unwrap();
        assert_eq!(header["type"], "teams");
        // header 六槽身份（snow 侧）：conf id 非空（pets.json 有记录）
        let slots = header["sides"][0]["slots"].as_array().unwrap();
        assert_eq!(slots.len(), 6, "snow_corpus 六槽");
        assert!(
            slots.iter().all(|s| s["game_base_conf_id"].is_i64()),
            "六槽 conf id 应可得（禁 null 冒充）: {slots:?}"
        );
        assert!(tmp.path().join("summary.json").exists(), "summary 应落盘");
        // RM-AI-031 目标条件评估切片：summary 必含达成代价与互斥翻车代理键（additive）。
        let summary: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(tmp.path().join("summary.json")).unwrap())
                .unwrap();
        assert!(summary.get("goal_cost").is_some(), "goal_cost 应存在: {summary}");
        assert!(
            summary.get("goal_conflict_games").is_some(),
            "goal_conflict_games 应存在: {summary}"
        );
        assert!(
            summary.get("goal_conflict_pairs").is_some(),
            "goal_conflict_pairs 应存在（strict_order 翻车对分布）: {summary}"
        );
        assert!(
            summary.get("goal_completion_by_type").is_some(),
            "goal_completion_by_type 应存在（ADR-593 D9 分层）: {summary}"
        );
    }

    /// 冒烟：teamcard 臂（队卡 `team_gamescript/v1` 适配）--games 1 全链路 exit 0，
    /// `games_teamcard.jsonl` 落盘且 header type=teams。wrapper 的 steps 取
    /// authored_snow_v1 原样（队卡与 authored steps 同构）。
    #[test]
    fn smoke_teamcard_one_game_writes_files() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let authored_path = self_play::ai_bench::resolve_input(std::path::Path::new(
            "assets/seed_data/gamescript_authored_v1.json",
        ));
        let raw: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&authored_path).unwrap()).unwrap();
        let entry = raw["skeletons"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == "authored_snow_v1")
            .expect("authored_snow_v1 应存在");
        let wrapper = serde_json::json!({
            "id": entry["id"],
            "name": entry["name"],
            "fingerprint": entry["fingerprint"],
            "gamescript": {
                "schema": "team_gamescript/v1",
                "vocab_version": entry["vocab_version"],
                "steps": entry["steps"],
            },
        });
        let card_path = tmp.path().join("team_card.json");
        std::fs::write(&card_path, serde_json::to_string_pretty(&wrapper).unwrap()).unwrap();

        let args = Args {
            games: 1,
            seed: 20261212,
            arm: "teamcard".to_string(),
            out: tmp.path().to_path_buf(),
            db: None,
            config: PathBuf::from("docs/evals/ai-bench/pool_v1.json"),
            side1_team: "corpus_control".to_string(),
            authored: PathBuf::from("assets/seed_data/gamescript_authored_v1.json"),
            library: PathBuf::from("assets/seed_data/gamescript_library.json"),
            skeleton: "authored_snow_v1".to_string(),
            team_card: Some(card_path.clone()),
        };
        let code = run::run(&args).expect("run ok");
        assert_eq!(code, 0);
        let jsonl = tmp.path().join("games_teamcard.jsonl");
        assert!(jsonl.exists(), "队卡臂 JSONL 应落盘: {}", jsonl.display());
        let content = std::fs::read_to_string(&jsonl).unwrap();
        let lines: Vec<&str> = content.lines().collect();
        assert!(lines.len() >= 3, "至少 header+turns+result 三行: {lines:?}");
        let header: serde_json::Value = serde_json::from_str(lines[0]).unwrap();
        assert_eq!(header["type"], "teams");
        assert_eq!(header["arm"], "teamcard");
        assert!(tmp.path().join("summary.json").exists(), "summary 应落盘");
    }
}
