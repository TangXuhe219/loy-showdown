//! 悬浮助手 · 离线会话回放（M0 · 0-1，Rust 侧「会话推进」断言）
//!
//! 用途
//! ----
//! 消费 `tools/replay_session.py` 产出的回放输入产物（`<session>.replay.ndjson`），
//! 用 `battle-core` 引擎驱动会话推进，产出 `<session>.sequence.ndjson`
//! （`sequence` 逐帧记录 + `summary` 汇总），并断言：
//!   * 回合号单调不减；
//!   * 序列长度与帧数一致；
//!   * 每帧状态快照自洽（HP / 能量 / 索引 / turn 不越界）。
//!
//! 为什么在这里而不是 Python 侧
//! ----------------------------
//! 回合推进逻辑**唯一落点**是 Rust Core（L1-003 业务下沉 / L2-004 可脱离平台单测）；
//! Python 侧只做识别断言与产物写读，**不复制**任何回合推进实现。
//!
//! 调用契约（由 `tools/replay_session.py::run_rust_session` 注入）
//! -------------------------------------------------------------
//!   cwd      = <repo>/core
//!   命令      = cargo test -p battle-core --test session_replay --offline -- --nocapture
//!   环境变量  = LOY_REPLAY_INPUT（回放输入 .replay.ndjson 绝对路径）
//!               LOY_REPLAY_OUT  （输出目录绝对路径）
//!   产出      = <LOY_REPLAY_OUT>/<session_id>.sequence.ndjson
//!
//! 当前实际实现效果（务必按此理解，勿过度解读）
//! ------------------------------------------
//! * 会话以**首帧识别结果**播种（my/enemy pet_name → 精灵规格），随后**每帧推进 1 个引擎回合**；
//!   帧只是驱动节拍，**不等于**战斗回合（识别侧无回合号真值）。
//! * 首帧之后各帧的 pet_name 变化**仅作观察记录**，不重建会话——`pet_name` 逐帧抖动属已知噪声
//!   （见 `tools/replay_session.py` 口径），不作为断言对象。
//! * 回放输入仅 **1 份 session / 58 帧**，样本量极小 → M0 只承诺「跑通 + 可断言」，
//!   **产物不具备统计意义**，不得据此宣称指标；M1 统一采集后持续扩样本。
//! * 断言口径（M0 收窄）：`scene_type` + `pet_name` + `turn` 计数；**事件种类**断言留到 M3
//!   （`kind_map.json` confirmed 之后）再收紧——故本文件只**记录** `event_kinds`，不对其取值下断言。
//! * 未设置 `LOY_REPLAY_INPUT` 时**打印提示并跳过**（保证 `cargo test -p battle-core` 依旧全绿）；
//!   一旦设置了 `LOY_REPLAY_INPUT` 就要求 `LOY_REPLAY_OUT` 同步存在，缺失即 panic（L1-019 不静默降级）。
//!
//! 已知限制（显式标注，L2-014）
//! --------------------------
//! * `BattlePetSpec.form_id` 恒 0（ADR-030），不可作判定依据；
//! * 本阶段不消费 G6 端到端匹配率（离线路径 `detail.pet` 恒 null，属 M3 项）。
//!
//! ✅ 符合 L1-003（业务下沉 Rust Core）、L1-012（契约同名同义）、L1-015（离线批量）、
//!    L2-004（可脱离平台单测）、L2-014（已知限制显式标注）、L1-019（缺口不静默）

use std::collections::BTreeSet;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

use battle_core::models::BattleEvent;
use battle_core::{
    BattleAction, BattleEngine, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState,
    BattleTeamSpec, PetBattleState,
};

/// 与 `tools/replay_session.py` 保持一致的产物 schema 版本。
const SCHEMA_VERSION: i32 = 1;

/// 回合内暂停恢复的最大迭代次数（对齐 `estimator::MAX_RESUME_ITERATIONS`，防病态状态死循环）。
const MAX_RESUME_ITERATIONS: i32 = 20;

/// 属性克制解析器：恒 1.0（不做克制加权），保证结果可预期、可复现。
///
/// `TypeEffectivenessResolverFn` 是裸函数指针（`battle_engine.rs:20`），故直接用具名 fn。
fn type_resolver(_attack: &str, _defenders: &[String]) -> f64 {
    1.0
}

/// 回放输入中的一帧（识别侧产物）。
struct Frame {
    frame_index: usize,
    t_ms: Option<i64>,
    trigger: Option<String>,
    scene_type: Option<String>,
    my_pet_name: Option<String>,
    enemy_pet_name: Option<String>,
    recognition_event_kinds: Vec<String>,
}

impl Frame {
    fn from_value(obj: &serde_json::Value, fallback_index: usize) -> Self {
        let text = |key: &str| {
            obj.get(key)
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
        };
        let recognition_event_kinds = obj
            .get("recognition_event_kinds")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        Self {
            frame_index: obj
                .get("frame_index")
                .and_then(|v| v.as_u64())
                .map(|n| n as usize)
                .unwrap_or(fallback_index),
            t_ms: obj.get("t_ms").and_then(|v| v.as_i64()),
            trigger: text("trigger"),
            scene_type: text("scene_type"),
            my_pet_name: text("my_pet_name"),
            enemy_pet_name: text("enemy_pet_name"),
            recognition_event_kinds,
        }
    }
}

/// 读回放输入产物，返回 `(session_id, frames)`。输入非法返回 `Err`（调用方 panic，不静默降级）。
fn read_replay(path: &Path) -> Result<(String, Vec<Frame>), String> {
    let text = fs::read_to_string(path)
        .map_err(|e| format!("读取回放输入失败：{}：{e}", path.display()))?;
    let mut session_id: Option<String> = None;
    let mut declared_frames: Option<usize> = None;
    let mut frames: Vec<Frame> = Vec::new();

    for (lineno, raw) in text.lines().enumerate() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        let obj: serde_json::Value = serde_json::from_str(line)
            .map_err(|e| format!("{}:{} 非法 JSON：{e}", path.display(), lineno + 1))?;
        match obj.get("kind").and_then(|v| v.as_str()) {
            Some("session_header") => {
                session_id = obj
                    .get("session_id")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                declared_frames = obj
                    .get("frame_count")
                    .and_then(|v| v.as_u64())
                    .map(|n| n as usize);
            }
            Some("frame") => frames.push(Frame::from_value(&obj, frames.len())),
            other => {
                return Err(format!(
                    "{}:{} 未知记录 kind={:?}（仅支持 session_header / frame）",
                    path.display(),
                    lineno + 1,
                    other
                ))
            }
        }
    }

    let session_id = session_id.ok_or_else(|| format!("{} 缺少 session_header 头记录", path.display()))?;
    if frames.is_empty() {
        return Err(format!("{} 无 frame 记录", path.display()));
    }
    if let Some(declared) = declared_frames {
        if declared != frames.len() {
            return Err(format!(
                "{} frame_count={} 与实际帧数 {} 不一致",
                path.display(),
                declared,
                frames.len()
            ));
        }
    }
    Ok((session_id, frames))
}

/// 由识别到的精灵名构造一方（1 只在场精灵 + 1 个确定性攻击技能）。
///
/// 复用公开构造器（`BattleSide::new` / `PetBattleState::new`）——`test_helpers` 为
/// `#[cfg(test)] pub(crate)`，集成测试（外部 crate）不可见。
fn build_side(idx: i32, pet_name: &str) -> BattleSide {
    let spec = BattlePetSpec {
        id: format!("replay_pet_{idx}"),
        name: pet_name.to_string(),
        types: vec!["normal".to_string()],
        skills: vec![BattleSkillSpec {
            id: format!("replay_skill_{idx}"),
            name: "测试技能".to_string(),
            power: 40,
            r#type: "normal".to_string(),
            category: "physical".to_string(),
            energy_cost: 2,
            ..Default::default()
        }],
        ..Default::default()
    };
    let team_spec = BattleTeamSpec {
        player_id: format!("replay_player_{idx}"),
        player_name: format!("回放方{idx}"),
        pets: vec![spec.clone()],
        resonance_magic: None,
    };
    let pet = PetBattleState::new(spec, idx, 100, 10, 10);
    BattleSide::new(team_spec, vec![pet])
}

/// 由首帧识别结果播种一局会话（`current_idx=0` / `lives=4` / `turn=1`，由公开构造器保证）。
fn build_state(my_pet_name: &str, enemy_pet_name: &str) -> BattleState {
    BattleState::new(vec![
        build_side(0, my_pet_name),
        build_side(1, enemy_pet_name),
    ])
}

/// 处理「阵亡-换人」暂停：默认选该侧第一个存活替补（对齐 `estimator::handle_paused_switch`）。
/// 返回 true 表示本次处理了暂停（调用方需重跑当前阶段）。
fn handle_paused_switch(state: &mut BattleState) -> bool {
    let Some(req) = state.pending_switch.as_mut() else {
        return false;
    };
    if req.choice.is_some() {
        return false;
    }
    let choice = req.alive_indices.first().copied().unwrap_or(0);
    req.choice = Some(choice);
    true
}

/// 取该侧「第一个可用攻击技能」行动；无可用攻击技能时用「聚能」（对齐 `estimator::first_attack_action`）。
fn first_attack_action(state: &BattleState, side_idx: usize) -> Option<BattleAction> {
    let pet = state.sides.get(side_idx)?.current_pet();
    let skills = &pet.spec.skills;
    if skills.is_empty() {
        return None;
    }
    for (i, skill) in skills.iter().enumerate() {
        let is_attack = skill.category == "physical" || skill.category == "magical";
        if is_attack && pet.energy >= skill.energy_cost {
            return Some(BattleAction::UseSkill {
                skill_index: i,
                use_resonance: false,
                skill_choice: None,
            });
        }
    }
    let index = skills
        .iter()
        .position(|s| s.name == "聚能")
        .unwrap_or(skills.len() - 1);
    Some(BattleAction::UseSkill {
        skill_index: index,
        use_resonance: false,
        skill_choice: None,
    })
}

/// 推进 1 个引擎回合（推进循环照 `estimator::SimulatedEstimator::simulate`）。
/// 返回 true 表示本帧发生了推进动作（含「阵亡-换人暂停」处理，不消耗回合数）。
fn run_one_turn(engine: &BattleEngine, state: &mut BattleState) -> bool {
    if engine.execute_pre_action(state) {
        return false;
    }
    if handle_paused_switch(state) {
        return true;
    }

    let Some(action0) = first_attack_action(state, 0) else {
        return false;
    };
    let Some(action1) = first_attack_action(state, 1) else {
        return false;
    };
    let mut winner = engine.execute_turn(state, action0.clone(), action1.clone());

    // 回合内暂停恢复循环：换人 / 技能重选（首领化夺目） / 分支进化方向 → 处理后重放本回合
    let mut guard = 0;
    while winner.is_none() && state.winner.is_none() {
        guard += 1;
        if guard > MAX_RESUME_ITERATIONS {
            // 病态状态（暂停反复产生）：中止本帧推进，保留当前状态（不静默丢帧）
            eprintln!("[警告] 暂停恢复超过上限 {MAX_RESUME_ITERATIONS}，本帧提前收束");
            break;
        }
        if handle_paused_switch(state) {
            winner = engine.execute_turn(state, action0.clone(), action1.clone());
            continue;
        }
        if state.needs_skill_reselection {
            winner = engine.execute_turn(state, action0.clone(), action1.clone());
            continue;
        }
        let need_evolution_choice = state
            .pending_evolution_direction
            .as_ref()
            .map(|d| d.choice.is_none())
            .unwrap_or(false);
        if need_evolution_choice {
            if let Some(d) = state.pending_evolution_direction.as_mut() {
                d.choice = Some(0);
            }
            winner = engine.execute_turn(state, action0.clone(), action1.clone());
            continue;
        }
        break;
    }
    let _ = winner;
    true
}

/// 事件 → 稳定字符串 kind（供序列产物记录；M0 只记录不断言种类）。
fn event_kind(event: &BattleEvent) -> &'static str {
    match event {
        BattleEvent::PhaseStart { .. } => "phase_start",
        BattleEvent::Damage { .. } => "damage",
        BattleEvent::SettlementEnergy { .. } => "settlement_energy",
        BattleEvent::Healing { .. } => "healing",
        BattleEvent::Faint { .. } => "faint",
        BattleEvent::Revive { .. } => "revive",
        BattleEvent::Switch { .. } => "switch",
        BattleEvent::Resonance { .. } => "resonance",
        BattleEvent::LeaderTransform { .. } => "leader_transform",
        BattleEvent::FormTransform { .. } => "form_transform",
        BattleEvent::StatusApplied { .. } => "status_applied",
        BattleEvent::StatusTick { .. } => "status_tick",
        BattleEvent::StatusCleared { .. } => "status_cleared",
        BattleEvent::WeatherChanged { .. } => "weather_changed",
        BattleEvent::MarkApplied { .. } => "mark_applied",
        BattleEvent::MarkConsumed { .. } => "mark_consumed",
        BattleEvent::StatStageChanged { .. } => "stat_stage_changed",
        BattleEvent::TraitTriggered { .. } => "trait_triggered",
        // 骰子事件（「游戏的本质」S5，ADR-301）
        BattleEvent::DiceRolled { .. } => "dice_rolled",
        BattleEvent::DiceEffectsCleared { .. } => "dice_effects_cleared",
        BattleEvent::SkillUsed { .. } => "skill_used",
    }
}

/// 状态快照自洽断言：side 数 / 精灵存在 / current_idx 不越界 / HP 与能量在界内 / turn ≥ 1。
fn assert_snapshot(state: &BattleState, frame_index: usize) {
    assert_eq!(state.sides.len(), 2, "frame {frame_index}: side 数必须为 2");
    for (idx, side) in state.sides.iter().enumerate() {
        assert!(!side.pets.is_empty(), "frame {frame_index}: side {idx} 无精灵");
        assert!(
            side.current_idx < side.pets.len(),
            "frame {frame_index}: side {idx} current_idx {} 越界（pets={}）",
            side.current_idx,
            side.pets.len()
        );
        let pet = side.current_pet();
        assert!(
            pet.current_hp >= 0 && pet.current_hp <= pet.max_hp,
            "frame {frame_index}: side {idx} HP 越界 {} / {}",
            pet.current_hp,
            pet.max_hp
        );
        assert!(
            pet.energy >= 0 && pet.energy <= pet.energy_cap,
            "frame {frame_index}: side {idx} 能量越界 {} / {}",
            pet.energy,
            pet.energy_cap
        );
    }
    assert!(state.turn >= 1, "frame {frame_index}: turn 必须 ≥ 1");
}

/// 读回放输入 → 驱动引擎会话推进 → 写 `<out>/<session_id>.sequence.ndjson` → 断言。
#[test]
fn session_replay_drives_engine_and_emits_sequence() {
    let input = match env::var("LOY_REPLAY_INPUT") {
        Ok(value) => value,
        Err(_) => {
            eprintln!("[跳过] 未设置 LOY_REPLAY_INPUT —— 本测试需经 tools/replay_session.py 驱动。");
            eprintln!("       手动运行：LOY_REPLAY_INPUT=<out>/<session>.replay.ndjson \\");
            eprintln!("                 LOY_REPLAY_OUT=<out> \\");
            eprintln!("                 cargo test -p battle-core --test session_replay --offline -- --nocapture");
            return;
        }
    };
    // 已设置输入就必须给出输出目录：缺失即 loud panic（L1-019 不静默降级）
    let out_dir = env::var("LOY_REPLAY_OUT")
        .expect("已设置 LOY_REPLAY_INPUT，则必须同时设置 LOY_REPLAY_OUT（不静默降级）");

    let input_path = PathBuf::from(&input);
    let out_path = PathBuf::from(&out_dir);
    let (session_id, frames) = read_replay(&input_path).expect("回放输入非法，无法驱动会话推进");
    fs::create_dir_all(&out_path).expect("创建回放输出目录失败");

    let engine = BattleEngine::new(None, None, type_resolver);
    let my_seed = frames[0].my_pet_name.clone().unwrap_or_default();
    let enemy_seed = frames[0].enemy_pet_name.clone().unwrap_or_default();
    let mut state = build_state(&my_seed, &enemy_seed);

    println!(
        "[回放] session={session_id} 帧数={} 播种：我方={:?} 敌方={:?}",
        frames.len(),
        my_seed,
        enemy_seed
    );

    let mut records: Vec<serde_json::Value> = Vec::with_capacity(frames.len() + 1);
    let mut prev_turn: Option<i32> = None;
    let mut turns_advanced = 0usize;
    let mut event_total = 0usize;
    let mut scene_types: BTreeSet<String> = BTreeSet::new();
    let mut my_names: BTreeSet<String> = BTreeSet::new();
    let mut enemy_names: BTreeSet<String> = BTreeSet::new();

    for frame in &frames {
        if let Some(s) = frame.scene_type.as_deref() {
            if !s.is_empty() {
                scene_types.insert(s.to_string());
            }
        }
        if let Some(s) = frame.my_pet_name.as_deref() {
            if !s.is_empty() {
                my_names.insert(s.to_string());
            }
        }
        if let Some(s) = frame.enemy_pet_name.as_deref() {
            if !s.is_empty() {
                enemy_names.insert(s.to_string());
            }
        }

        let events_before = state.events.len();
        let advanced = if state.winner.is_none() && state.turn <= BattleEngine::MAX_TURNS {
            run_one_turn(&engine, &mut state)
        } else {
            false
        };
        if advanced {
            turns_advanced += 1;
        }
        let new_events = &state.events[events_before..];
        let kinds: Vec<String> = new_events.iter().map(|e| event_kind(e).to_string()).collect();
        event_total += new_events.len();

        // 每帧状态快照自洽
        assert_snapshot(&state, frame.frame_index);

        // 回合号单调不减
        let turn = state.turn;
        if let Some(prev) = prev_turn {
            assert!(
                turn >= prev,
                "回合号回退：frame {} turn {} < 上一帧 {}",
                frame.frame_index,
                turn,
                prev
            );
        }
        prev_turn = Some(turn);

        records.push(serde_json::json!({
            "kind": "sequence",
            "schema_version": SCHEMA_VERSION,
            "session_id": &session_id,
            "frame_index": frame.frame_index,
            "t_ms": frame.t_ms,
            "trigger": &frame.trigger,
            "scene_type": &frame.scene_type,
            "my_pet_name": &frame.my_pet_name,
            "enemy_pet_name": &frame.enemy_pet_name,
            "recognition_event_kinds": &frame.recognition_event_kinds,
            "turn": turn,
            "advanced": advanced,
            "winner": state.winner,
            "event_count": new_events.len(),
            "event_kinds": kinds,
        }));
    }

    // 序列长度必须与帧数一致（1 帧 = 1 条 sequence 记录）
    assert_eq!(
        records.len(),
        frames.len(),
        "序列长度必须与帧数一致（每帧 1 条 sequence 记录）"
    );
    assert!(turns_advanced > 0, "至少应推进一个引擎回合");

    records.push(serde_json::json!({
        "kind": "summary",
        "schema_version": SCHEMA_VERSION,
        "session_id": &session_id,
        "engine": "battle-core/BattleEngine",
        "frame_count": frames.len(),
        "sequence_count": records.len(),
        "turns_advanced": turns_advanced,
        "final_turn": state.turn,
        "final_winner": state.winner,
        "event_total": event_total,
        "scene_types": scene_types.into_iter().collect::<Vec<_>>(),
        "my_pet_names": my_names.into_iter().collect::<Vec<_>>(),
        "enemy_pet_names": enemy_names.into_iter().collect::<Vec<_>>(),
    }));

    let seq_path = out_path.join(format!("{session_id}.sequence.ndjson"));
    let body = records
        .iter()
        .map(|r| r.to_string())
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&seq_path, format!("{body}\n")).expect("写会话序列产物失败");

    println!(
        "[回放] 推进回合 {}，末回合 {}，事件 {}，胜者 {:?} → {}",
        turns_advanced,
        state.turn,
        event_total,
        state.winner,
        seq_path.display()
    );
    println!("[回放] 注：仅 1 份 session，M0 只验证「跑通 + 可断言」，不具统计意义（M1 扩样本）。");
}
