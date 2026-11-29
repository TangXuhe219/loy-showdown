//! 对位单挑诊断探针（ADR-068 P1 人审复核用）。
//!
//! 用法（core/ 目录）：
//!   cargo run --release -p self-play --example duel_probe -- <回放件JSON> <db路径>
//!
//! 构建与 run_game 完全一致的状态，解剖：spec.trait_name / 注册表解析 /
//! ability_hooks 查询 / 能量初始化，并实跑单挑输出完整引擎日志。

use boundary_common::snapshot::{build_state_with_registry, SnapBattle};
use self_play::db::{Db, GameData};
use self_play::recorder::TurnRecorder;
use self_play::runner::{default_type_resolver, game_seed, run_game, SelfPlayAgent};
use self_play::sampler::sourced_from_entry;

#[derive(serde::Deserialize)]
struct ReplayFile {
    base_seed: u32,
    game_index: usize,
    team0: self_play::sampler::TeamsFileEntry,
    team1: self_play::sampler::TeamsFileEntry,
}

fn main() {
    let path = std::env::args().nth(1).expect("用法: duel_probe <回放件JSON> <db>");
    let db_path = std::env::args().nth(2).expect("缺少 db 路径");
    let raw = std::fs::read_to_string(&path).unwrap();
    let rf: ReplayFile = serde_json::from_str(&raw).unwrap();

    let t0 = sourced_from_entry(rf.team0).unwrap();
    let t1 = sourced_from_entry(rf.team1).unwrap();
    let db = Db::open(std::path::Path::new(&db_path)).unwrap();
    let data = GameData::load(&db).unwrap();

    let registry = battle_core::abilities::TraitRegistry::default_registry();
    let snap = SnapBattle {
        my: t0.side.clone(),
        enemy: t1.side.clone(),
        random_pet_pool: Vec::new(),
        my_current_idx: None,
        enemy_current_idx: None,
        home_side_idx: None,
        my_resonance_magic: None,
        enemy_resonance_magic: None,
        rng_seed: Some(42), // 确定性种子（测量工具跨进程可复现）
    };
    let mut state = build_state_with_registry(&snap, &registry);

    // 技能池注入（与 run_game 同序）
    for (side_idx, slot_pools) in [(0usize, &t0.slot_pools), (1usize, &t1.slot_pools)] {
        for (slot, pool) in slot_pools.iter().enumerate() {
            if let Some(pet) = state.sides[side_idx].pets.get(slot) {
                state.skill_pools.insert(pet.spec.id.clone(), pool.clone());
            }
        }
    }
    for (name, spec) in &data.global_skill_pool {
        state.global_skill_pool.insert(name.clone(), spec.clone());
    }

    // ── 解剖 ──
    for side in 0..2 {
        let pet = &state.sides[side].pets[0];
        println!(
            "side{} {} | spec.trait_name={:?} | hp={}/{} | energy={}/{} | types={:?}",
            side,
            pet.spec.name,
            pet.spec.trait_name,
            pet.current_hp,
            pet.max_hp,
            pet.energy,
            pet.energy_cap,
            &pet.spec.types,
        );
    }
    let resolved = registry.resolve("不死鸟");
    println!("registry.resolve(\"不死鸟\") = {}", resolved.is_some());
    let hooks = battle_core::abilities::trait_aware_hooks::TraitAwareHooks::new(
        battle_core::abilities::TraitRegistry::default_registry(),
    );
    let q = battle_core::abilities::ability_hooks::AbilityHooks::retains_hp_on_fatal_damage(
        &hooks, &state, 0,
    );
    println!("hooks.retains_hp_on_fatal_damage(side0) = {}", q);

    // ── 实跑单挑 ──
    let seed = game_seed(rf.base_seed, rf.game_index as u64);
    let mut rng = battle_ai::rng::SimpleRng::from_seed(seed);
    let mut rec = TurnRecorder::new();
    let mut a0 = SelfPlayAgent::rule(default_type_resolver);
    let mut a1 = SelfPlayAgent::rule(default_type_resolver);
    let outcome = run_game(
        rf.game_index,
        &t0,
        &t1,
        &data.global_skill_pool,
        &mut rng,
        &mut rec,
        &mut a0,
        &mut a1,
        None,
    );
    println!("── 单挑实跑：winner={} reason={} turns={} ──", outcome.winner_idx, outcome.end_reason, outcome.total_turns);
    for line in &outcome.log {
        println!("{line}");
    }
}
