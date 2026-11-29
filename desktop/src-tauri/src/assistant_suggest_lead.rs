//! 赛前首发剧本建议（ADR-068 β③ · 军师「敌方首发 X → 建议首发槽 N」）。
//!
//! 悬浮助手识别敌方阵容（`[[pet_name, form_name], …]` 白名单）后，以种子库
//! 默认配置补全敌方阵容（敌方养成不可知——L1-019 显式近似：偏差来源/收敛路径
//! 见登记），现场引擎接地贪心规划我方出场序，返回 [`LeadSuggestion`] JSON。
//!
//! 口径注记：
//! - 我方阵容 = 队伍带入的完整配置（个体/性格/技能面真实）；
//! - 敌方阵容 = 种子库 FormRow 默认兜底（种族值/主形态默认技能面；缺个体/性格/
//!   血脉）→ 规划结论的胜率绝对值偏乐观，**出场序的相对推荐方向仍可用**
//!   （首发避克的判定主要依赖类型克制与种族值，不依赖敌方养成细节）。

use serde::Serialize;
use tauri::AppHandle;

use self_play::kill_graph::{self, EnginePlanConfig, LeadSuggestion};
use self_play::sampler::{sourced_from_entry, TeamsFileEntry};

#[derive(Debug, Serialize)]
pub struct SuggestLeadResponse {
    pub suggestion: LeadSuggestion,
    /// 敌方按种子库默认配置补全时命中的槽位数（0~6；低于 6 = 部分未识别，
    /// 未识别槽以随机候选形态兜底，结论置信度随命中数下降）。
    pub enemy_matched: usize,
    pub enemy_total: usize,
}

/// 识别引擎同款错误形态（字符串），前端零适配成本。
#[tauri::command]
pub async fn suggest_lead(
    app: AppHandle,
    my_team_json: String,
    enemy_names_json: String,
    db_path: String,
    seed: u32,
) -> Result<String, String> {
    // 阻塞规划（数秒级）放阻塞线程，避免占满 async 运行时（对齐 recognize_lineup_v2 惯例）
    tauri::async_runtime::spawn_blocking(move || suggest_lead_impl(&my_team_json, &enemy_names_json, &db_path, seed))
        .await
        .map_err(|e| format!("规划任务失败: {e}"))?
}

fn suggest_lead_impl(
    my_team_json: &str,
    enemy_names_json: &str,
    db_path: &str,
    seed: u32,
) -> Result<String, String> {
    let db = self_play::db::Db::open(std::path::Path::new(db_path))
        .map_err(|e| format!("打开种子库失败: {e}"))?;
    let game_data = self_play::db::GameData::load(&db)
        .map_err(|e| format!("加载种子库数据失败: {e}"))?;

    // 我方：队伍带入的完整配置
    let my_entry: TeamsFileEntry = serde_json::from_str(my_team_json)
        .map_err(|e| format!("我方阵容 JSON 解析失败: {e}"))?;

    // 敌方：识别白名单 [[pet_name, form_name], …] → 种子库默认配置补全
    let names: Vec<(String, String)> = serde_json::from_str(enemy_names_json)
        .map_err(|e| format!("敌方名单 JSON 解析失败: {e}"))?;
    let mut enemy_pets = Vec::with_capacity(names.len());
    let mut matched = 0usize;
    for (pet_name, form_name) in &names {
        // 精确（名字+形态具名）优先，失败按名字取首个（悬浮助手白名单与种子库同名同源）
        let form = game_data
            .candidates
            .iter()
            .find(|f| &f.pet_name == pet_name && &f.form_name == form_name)
            .or_else(|| {
                game_data
                    .candidates
                    .iter()
                    .find(|f| &f.pet_name == pet_name)
            });
        match form {
            Some(f) => {
                matched += 1;
                let family: &[self_play::db::FormRow] = game_data
                    .family_by_pokedex
                    .get(&f.pokedex_no)
                    .map(|v| v.as_slice())
                    .unwrap_or(&[]);
                let skills = game_data
                    .pools_by_form
                    .get(&f.form_uid)
                    .cloned()
                    .unwrap_or_default()
                    .into_iter()
                    .map(|s| self_play::convert::skill_row_to_snap(&s))
                    .collect();
                enemy_pets.push(self_play::convert::form_to_snap_pet(f, skills, family));
            }
            None => {
                return Err(format!("敌方精灵未在种子库命中: {pet_name}/{form_name}"));
            }
        }
    }

    let my_side = sourced_from_entry(my_entry).map_err(|e| format!("我方阵容构建失败: {e}"))?;
    let enemy_entry = TeamsFileEntry {
        source: "plaza".to_string(),
        pets: enemy_pets,
        resonance_magic: None,
        label: Some("敌方(识别补全)".to_string()),
        targets: None,
    };
    let enemy_side = sourced_from_entry(enemy_entry).map_err(|e| format!("敌方阵容构建失败: {e}"))?;

    let cfg = EnginePlanConfig {
        seed,
        threads: 1,
        eval_seeds: 10,
    };
    let suggestion: LeadSuggestion =
        kill_graph::suggest_lead(&my_side, &enemy_side, &game_data.global_skill_pool, &cfg);

    let resp = SuggestLeadResponse {
        suggestion,
        enemy_matched: matched,
        enemy_total: names.len(),
    };
    serde_json::to_string(&resp).map_err(|e| format!("序列化失败: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 端到端（真实种子库）：已知质变对（覆盖队02 vs 覆盖队05，kg_full 报告
    /// lead_slot=4 / slot 0% → best 100%）经「名字白名单 → 种子库补全 → 规划」
    /// 全链路应复现首发建议。
    #[test]
    fn suggest_lead_full_chain_with_seed_db() {
        let db_path = "../../.dev_data/loy_showdown.sqlite";
        if !std::path::Path::new(db_path).exists() {
            eprintln!("跳过：种子库不存在");
            return;
        }
        // 我方 = 覆盖队02 完整快照（从 60 队池取，与 kg_full 离线报告同源）
        let pool: Vec<serde_json::Value> = serde_json::from_str(
            &std::fs::read_to_string("../../tools/ml/training_data/review/lineups_v1.json").unwrap(),
        )
        .unwrap();
        let my_team_json = serde_json::to_string(&pool[1]).unwrap();
        // 敌方 = 覆盖队05 的 6 只名字白名单（模拟悬浮助手识别输出）
        let enemy_names: Vec<(String, String)> = pool[4]["pets"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| {
                (
                    p["name"].as_str().unwrap().to_string(),
                    p["form_name"].as_str().unwrap_or("").to_string(),
                )
            })
            .collect();
        let enemy_names_json = serde_json::to_string(&enemy_names).unwrap();

        let resp = suggest_lead_impl(&my_team_json, &enemy_names_json, db_path, 424242)
            .unwrap_or_else(|e| panic!("suggest_lead 失败: {e}"));
        let v: serde_json::Value = serde_json::from_str(&resp).unwrap();
        assert_eq!(v["enemy_matched"], 6, "敌方 6 槽应全部命中种子库");
        let order = v["suggestion"]["best_order"].as_array().unwrap();
        assert_eq!(order.len(), 6, "出场序应覆盖 6 槽");
        let delta = v["suggestion"]["delta"].as_f64().unwrap();
        assert!((-1.0..=1.0).contains(&delta), "Δ 应在合法区间（实际 {delta}）");
        // 注：不在此断言与 kg_full 离线报告一致——本测试敌方 = 种子库默认配置
        // （非离线的真实快照），配置不同结果不可对照；离线复现已由
        // `core/wasm/verify_suggest_lead.mjs`（同配置对照）覆盖。
    }
}
