//! 赛前 LLM 军师讲解上下文（ADR-071 S1 · ContextBuilder 赛前链）。
//!
//! 与 [`assistant_suggest_lead`] 同一条种子库组装链（敌方白名单 → 种子库默认
//! 补全 = L1-019 显式近似），把两侧阵容转成 [`battle_ai::llm_context`] 的
//! B 块切片，E 块透传 `suggest_lead` 的规划结果，产出开箱即用的
//! `system_prompt` / `user_prompt` 文档 JSON。仅做组装，不做决策（F8）。
//!
//! provenance 口径：我方 = Engine（队伍带入真实配置）；敌方 = SeedDefault
//! （推测·默认补全，与 suggest_lead 同债登记）。

use std::collections::BTreeMap;
use std::path::Path;

use battle_ai::llm_context::{
    build_context, Chain, LlmContextRequest, Mode, PetSlice, Provenance, SkillSlice, StatsSlice,
};
use self_play::db::{Db, GameData};
use self_play::sampler::TeamsFileEntry;
use tauri::AppHandle;

/// 赛前讲解上下文（ADR-071 S1）。
///
/// [my_team_json]：队伍带入完整配置（`TeamsFileEntry` 快照，同 `suggest_lead`）；
/// [enemy_names_json]：敌方识别白名单 `[[pet_name, form_name], …]`；
/// [lead_suggestion_json]：`suggest_lead` 返回的 suggestion 对象（E 块透传，可空）；
/// [opponent_prior_json]：对手历史先验对象（F 块，可空）；
/// [popular_json]：热门配置 `{ 精灵名: {…} }`（环境统计先验，可空）。
#[tauri::command]
pub async fn assistant_advisor_context_pregame(
    app: AppHandle,
    my_team_json: String,
    enemy_names_json: String,
    db_path: String,
    lead_suggestion_json: Option<String>,
    opponent_prior_json: Option<String>,
    popular_json: Option<String>,
) -> Result<String, String> {
    let _ = app;
    // 种子库读取为阻塞 IO，放阻塞线程（对齐 recognize_lineup_v2 / suggest_lead 惯例）
    tauri::async_runtime::spawn_blocking(move || {
        pregame_context_impl(
            &my_team_json,
            &enemy_names_json,
            &db_path,
            lead_suggestion_json.as_deref(),
            opponent_prior_json.as_deref(),
            popular_json.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("上下文组装任务失败: {e}"))?
}

fn pregame_context_impl(
    my_team_json: &str,
    enemy_names_json: &str,
    db_path: &str,
    lead_suggestion_json: Option<&str>,
    opponent_prior_json: Option<&str>,
    popular_json: Option<&str>,
) -> Result<String, String> {
    let db = Db::open(std::path::Path::new(db_path))
        .map_err(|e| format!("打开种子库失败: {e}"))?;
    let game_data = GameData::load(&db).map_err(|e| format!("加载种子库数据失败: {e}"))?;

    // 我方：完整配置（真实带入）。同步保留原始 JSON 里的 form_name（SnapPet
    // 不承载，镜像 Value 提取；缺省 None 不阻塞）。
    let my_entry: TeamsFileEntry = serde_json::from_str(my_team_json)
        .map_err(|e| format!("我方阵容 JSON 解析失败: {e}"))?;
    let my_raw: serde_json::Value = serde_json::from_str(my_team_json)
        .map_err(|e| format!("我方阵容 JSON 解析失败: {e}"))?;
    let form_name_of = |idx: usize| {
        my_raw["pets"]
            .get(idx)
            .and_then(|p| p["form_name"].as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
    };
    let popular_map: Option<serde_json::Value> = popular_json
        .map(|s| serde_json::from_str(s))
        .transpose()
        .map_err(|e| format!("热门配置 JSON 解析失败: {e}"))?;
    let popular_of = |name: &str| -> Option<serde_json::Value> {
        popular_map.as_ref().and_then(|m| m.get(name).cloned())
    };

    let my_team: Vec<PetSlice> = my_entry
        .pets
        .iter()
        .enumerate()
        .map(|(idx, p)| PetSlice {
            name: p.name.clone(),
            form_name: form_name_of(idx),
            types: p.types.clone(),
            trait_name: p.trait_name.clone(),
            base_stats: StatsSlice {
                hp: p.hp,
                attack: p.attack,
                magic_attack: p.magic_attack,
                defense: p.defense,
                magic_defense: p.magic_defense,
                speed: p.speed,
            },
            config_source: Provenance::Engine,
            skills: p
                .skills
                .iter()
                .map(|s| SkillSlice {
                    name: s.name.clone(),
                    type_: s.type_.clone(),
                    power: s.power,
                    energy_cost: s.energy_cost,
                    priority: s.priority,
                    transmission: s.transmission,
                    has_additional_effects: s.has_additional_effects,
                    material: None,
                })
                .collect(),
            popular: popular_of(&p.name),
            prior_skills: None,
        })
        .collect();

    // 敌方：识别白名单 → 种子库默认补全（与 suggest_lead 同一查找口径）。
    let names: Vec<(String, String)> = serde_json::from_str(enemy_names_json)
        .map_err(|e| format!("敌方名单 JSON 解析失败: {e}"))?;
    let mut enemy_team = Vec::with_capacity(names.len());
    for (pet_name, form_name) in &names {
        let form = game_data
            .candidates
            .iter()
            .find(|f| &f.pet_name == pet_name && &f.form_name == form_name)
            .or_else(|| game_data.candidates.iter().find(|f| &f.pet_name == pet_name));
        let Some(f) = form else {
            return Err(format!("敌方精灵未在种子库命中: {pet_name}/{form_name}"));
        };
        let types: Vec<String> = [f.primary_type.as_deref(), f.secondary_type.as_deref()]
            .into_iter()
            .flatten()
            .filter(|t| !t.is_empty())
            .map(|t| t.to_string())
            .collect();
        let stats = StatsSlice {
            hp: f.hp as i32,
            attack: f.attack as i32,
            magic_attack: f.magic_attack as i32,
            defense: f.defense as i32,
            magic_defense: f.magic_defense as i32,
            speed: f.speed as i32,
        };
        enemy_team.push(PetSlice {
            name: f.pet_name.clone(),
            form_name: Some(f.form_name.clone()),
            types,
            trait_name: f.trait_name.clone(),
            base_stats: stats,
            config_source: Provenance::SeedDefault,
            skills: Vec::new(),
            popular: popular_of(&f.pet_name),
            prior_skills: None,
        });
    }

    let engine_eval = lead_suggestion_json
        .map(|s| serde_json::from_str::<serde_json::Value>(s))
        .transpose()
        .map_err(|e| format!("首发建议 JSON 解析失败: {e}"))?;
    let opponent_prior = opponent_prior_json
        .map(|s| serde_json::from_str::<serde_json::Value>(s))
        .transpose()
        .map_err(|e| format!("对手先验 JSON 解析失败: {e}"))?;

    // ADR-463 S5c：标签是检索/角色提示（自动/派生/社区），随种子数据目录读取；
    // 缺资产 = 空表（显式降级，不影响上下文组装）。
    let (trait_tags, skill_tags) = load_tag_maps(db_path);

    let req = LlmContextRequest {
        chain: Chain::Pregame,
        mode: Mode::Explain,
        my_team,
        enemy_team,
        dynamic: None,
        history: Vec::new(),
        history_source: None,
        engine_eval,
        fact_layer: None,
        prior_layer: None,
        opponent_prior,
        // RM-LINEUP-007 B：赛前链无局内计划块（不传 my_gamescript；缺省不渲染）。
        plan: None,
        // ADR-487 Batch C：赛前链暂无信念快照（缺省不渲染）。
        belief_snapshot: None,
        // 规范化材料 S2 注入；S1 空表 = B 块显式「未收录」标注（禁官方文本回落）。
        trait_materials: BTreeMap::new(),
        skill_materials: BTreeMap::new(),
        trait_tags,
        skill_tags,
        // F-99（2026-10-16 文档瘦身）：赛前链无「在场宠」概念（无动态局面）——空名单 =
        // 全量材料（向后兼容路径，LlmContextRequest 的 serde 缺省语义）。
        active_pet_names: Vec::new(),
    };
    let doc = build_context(&req);
    serde_json::to_string(&doc).map_err(|e| format!("序列化失败: {e}"))
}

/// ADR-463 S5c：从种子数据目录读标签三资产，产出「名 → 紧凑标签文本」（每项最多 4 个）。
///
/// 缺文件 / 解析失败 = 空表（显式降级，不阻断上下文组装；L1-019）。
fn load_tag_maps(db_path: &str) -> (BTreeMap<String, String>, BTreeMap<String, String>) {
    let Some(dir) = Path::new(db_path).parent() else {
        return (BTreeMap::new(), BTreeMap::new());
    };
    let vocab: BTreeMap<String, String> = std::fs::read_to_string(dir.join("tag_vocab.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|v| v.get("tags").and_then(|t| t.as_array()).cloned())
        .map(|arr| {
            arr.iter()
                .filter_map(|e| {
                    Some((
                        e.get("id")?.as_str()?.to_string(),
                        e.get("name")?.as_str()?.to_string(),
                    ))
                })
                .collect()
        })
        .unwrap_or_default();
    let mut trait_tags = BTreeMap::new();
    let mut skill_tags = BTreeMap::new();
    collect_tag_map(&dir.join("trait_tags.json"), &vocab, &mut trait_tags);
    collect_tag_map(&dir.join("skill_tags.json"), &vocab, &mut skill_tags);
    (trait_tags, skill_tags)
}

/// 解析一份 `*_tags.json` 的 `tags` 段 → 名 →「名称[来源]」串（最多 4 个）。
fn collect_tag_map(path: &Path, vocab: &BTreeMap<String, String>, out: &mut BTreeMap<String, String>) {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return;
    };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return;
    };
    let Some(arr) = v.get("tags").and_then(|t| t.as_array()) else {
        return;
    };
    for e in arr {
        let Some(name) = e.get("name").and_then(|n| n.as_str()) else {
            continue;
        };
        let Some(tags) = e.get("tags").and_then(|t| t.as_array()) else {
            continue;
        };
        let parts: Vec<String> = tags
            .iter()
            .take(4)
            .filter_map(|t| {
                let id = t.get("id")?.as_str()?;
                let source = t.get("source").and_then(|s| s.as_str()).unwrap_or("");
                let label = match source {
                    "auto" => "自动",
                    "derived" => "派生",
                    "community" => "社区",
                    other => other,
                };
                let tag_name = vocab.get(id).map(String::as_str).unwrap_or(id);
                Some(format!("{tag_name}[{label}]"))
            })
            .collect();
        if !parts.is_empty() {
            out.insert(name.to_string(), parts.join("、"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 端到端（真实种子库）：同 suggest_lead 质变对组装，断言分块与 provenance。
    #[test]
    fn pregame_context_full_chain_with_seed_db() {
        let db_path = "../../.dev_data/loy_showdown.sqlite";
        if !std::path::Path::new(db_path).exists() {
            eprintln!("跳过：种子库不存在");
            return;
        }
        let pool: Vec<serde_json::Value> = serde_json::from_str(
            &std::fs::read_to_string("../../tools/ml/training_data/review/lineups_v1.json")
                .unwrap(),
        )
        .unwrap();
        let my_team_json = serde_json::to_string(&pool[1]).unwrap();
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
        // E 块：模拟 suggest_lead 输出透传。
        let lead = serde_json::json!({ "best_order": [4, 0, 1, 2, 3, 5], "delta": 1.0 });

        let out = pregame_context_impl(
            &my_team_json,
            &enemy_names_json,
            db_path,
            Some(&lead.to_string()),
            None,
            None,
        )
        .unwrap_or_else(|e| panic!("赛前上下文组装失败: {e}"));

        let doc: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(doc["schema_version"], 1);
        assert_eq!(doc["chain"], "pregame");
        assert_eq!(doc["mode"], "explain");
        // A 块 = rule_export 锁定数据。
        assert_eq!(doc["blocks"]["rule"]["flow"].as_array().unwrap().len(), 9);
        // provenance：我方 engine / 敌方 seed_default。
        let my = doc["blocks"]["pokedex"]["my"].as_array().unwrap();
        let enemy = doc["blocks"]["pokedex"]["enemy"].as_array().unwrap();
        assert_eq!(my.len(), 6);
        assert_eq!(enemy.len(), 6);
        assert!(my.iter().all(|p| p["config_source"] == "engine"));
        assert!(enemy.iter().all(|p| p["config_source"] == "seed_default"));
        // 敌方 B 块切片缺技能面（种子库默认技能池未带）→ 诚实呈现（无 skills 键内容）。
        // E 块透传。
        assert_eq!(doc["blocks"]["engine_eval"]["delta"], 1.0);
        // 提示词：推测标注显式 + 赛前任务指令 + 材料未收录。
        let user = doc["user_prompt"].as_str().unwrap();
        assert!(user.contains("推测·默认配置"));
        assert!(user.contains("开局应警惕"));
        // S2 后池内真实特性/技能均有材料 → 断言材料渲染路径而非未收录。
        assert!(user.contains("；效果："));
        assert!(!user.contains("【动态局面】"), "赛前链不得含 C 块");
    }
}

/// 深度档偏好记录落库（ADR-071 S3 · ADR-059 DPO 供数；仅悬浮助手域，CORR-BATTLE-006）。
///
/// 单行 JSON 追加写入 `<app_data>/assistant_preferences.jsonl`；写入前校验 JSON
/// 合法性（防脏行），含 `has_seed_default` provenance 标记（近似样本不进 gold）。
#[tauri::command]
pub fn assistant_log_preference(_app: AppHandle, record_json: String) -> Result<String, String> {
    use std::io::Write;
    crate::storage::ensure_writable()?;
    let v: serde_json::Value = serde_json::from_str(&record_json)
        .map_err(|e| format!("偏好记录 JSON 非法: {e}"))?;
    let dir = crate::storage::data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建数据目录失败: {e}"))?;
    let path = dir.join("assistant_preferences.jsonl");
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("打开偏好日志失败: {e}"))?;
    writeln!(f, "{}", serde_json::to_string(&v).map_err(|e| format!("序列化失败: {e}"))?)
        .map_err(|e| format!("写入偏好日志失败: {e}"))?;
    Ok(path.to_string_lossy().to_string())
}

/// 敌方名单 → form_uid/种族值解析（ADR-071 S4 · popular_builds 取数前置）。
///
/// 输入 `[names_json]` = 浮窗敌方名单（`[activeName, ...switchPetNames]`）；
/// 种子库路径宿主内解析（打包资源 → dev .dev_data 兜底），按
/// 「精确(名+形态具名)→按名首个」查找（与 suggest_lead 同一口径）。
/// 输出 `[{name, form_uid, base_stats{...}}]`（顺序与输入一致；未命中项缺 form_uid）。
#[tauri::command]
pub fn resolve_form_identity(app: AppHandle, names_json: String) -> Result<String, String> {
    use self_play::db::{Db, GameData};

    let names: Vec<String> =
        serde_json::from_str(&names_json).map_err(|e| format!("名单 JSON 解析失败: {e}"))?;
    let db_path = resolve_seed_db_path(&app)?;
    let db = Db::open(std::path::Path::new(&db_path))
        .map_err(|e| format!("打开种子库失败: {e}"))?;
    let game_data = GameData::load(&db).map_err(|e| format!("加载种子库数据失败: {e}"))?;

    let mut out = Vec::with_capacity(names.len());
    for name in &names {
        let hit = game_data
            .candidates
            .iter()
            .find(|f| &f.pet_name == name)
            .or_else(|| {
                // 名单名可能带形态后缀（视觉链「名（形态）」），退而 contains 匹配
                game_data
                    .candidates
                    .iter()
                    .find(|f| name.contains(&f.pet_name))
            });
        out.push(match hit {
            Some(f) => serde_json::json!({
                "name": name,
                "pet_name": f.pet_name,
                "form_name": f.form_name,
                "form_uid": f.form_uid,
                "base_stats": {
                    "hp": f.hp, "attack": f.attack,
                    "magic_attack": f.magic_attack, "defense": f.defense,
                    "magic_defense": f.magic_defense, "speed": f.speed,
                },
            }),
            None => serde_json::json!({ "name": name }),
        });
    }
    serde_json::to_string(&out).map_err(|e| format!("序列化失败: {e}"))
}

/// 种子库路径解析：打包资源 → dev `.dev_data/loy_showdown.sqlite`。
fn resolve_seed_db_path(app: &AppHandle) -> Result<String, String> {
    use tauri::Manager;

    // ADR-256 P3：热更库优先（与 Android ensureSeedDb 热更分支同口径）。
    // 2026-11-05 修订（CORR-RELEASE-011）：热更判据收敛到
    // `data_pack_updater::adopt_pending` 单点——boot 期（tauri setup）与本命令期
    // 共用同一决策，禁止复制判据（L1-016）；先验包装载也在该点内完成。
    if let Some(hotfix) = crate::data_pack_updater::adopt_pending(app) {
        return Ok(hotfix.to_string_lossy().to_string());
    }

    if let Ok(dir) = app.path().resource_dir() {
        let p = dir.join("assets").join("seed_data").join("seed_rust.db");
        if p.exists() {
            // 内置库生效 → 记录 applied 为内置版本（防残留 hotfix 键误判「待重启」）
            if let Some(builtin) = crate::data_pack_updater::builtin_build_id(app) {
                crate::data_pack_updater::mark_applied(app, &builtin);
            }
            // ADR-264 D4：内置包同样可带先验包（随安装包分发），同口径装载一次。
            crate::data_pack_updater::install_prior_from_pack(app);
            return Ok(p.to_string_lossy().to_string());
        }
    }
    let dev = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../.dev_data/loy_showdown.sqlite");
    if dev.exists() {
        return Ok(dev.to_string_lossy().to_string());
    }
    Err("种子库不存在（打包资源与 dev 路径均未命中）".to_string())
}
