//! 技能表合并（seed / 官方 game_conf / 1.112.0.143 增量 supplement）——单点（ADR-481 D1）。
//!
//! 口径与 `battle_replay_gate` 既有实现一致（逻辑自此平移，两处消费禁止再各写一份）：
//! **seed 优先**（既有 id 的 name/cost/type 等保持），官方表与 supplement 只补缺失 id。
//! 补缺行随行透传 `type / category / power / priority / cd`（gate 只消费 id/name/cost，
//! 多字段无副作用；探针技能表据此填 `BattleSkillSpec`）。supplement 行只带
//! name/energyCost/typeNum/desc——缺省字段如实缺，不猜（L1-019）。

/// 合并一张「id → 行」补缺表进 `skills` 数组（id 已存在则跳过）。
pub fn merge_skill_rows(
    skills: &mut Vec<serde_json::Value>,
    ids: &mut std::collections::HashSet<u64>,
    map: &serde_json::Map<String, serde_json::Value>,
) {
    for (key, row) in map {
        let Ok(id) = key.parse::<u64>() else { continue };
        if !ids.insert(id) {
            continue;
        }
        let name = row.get("name").cloned().unwrap_or(serde_json::Value::Null);
        let cost = match row.get("energyCost").and_then(|v| v.as_i64()) {
            Some(base) => serde_json::json!({"base": base, "turn_reduction": 0}),
            None => serde_json::Value::Null,
        };
        let mut out = serde_json::json!({"id": id, "name": name, "cost": cost});
        // 字段透传：探针 load_skill_specs 用来填 type/category/power/priority（ADR-481 D1）。
        for field in ["type", "category", "power", "priority", "cd"] {
            if let Some(v) = row.get(field) {
                out[field] = v.clone();
            }
        }
        skills.push(out);
    }
}

/// 合并 seed 表 + 官方技能表 + 增量 supplement（文本进文本出；解析失败返回 Err）。
pub fn merge_skill_tables_with_supplement(
    seed_text: &str,
    game_text: &str,
    supplement_text: Option<&str>,
) -> Result<String, String> {
    let seed: serde_json::Value =
        serde_json::from_str(seed_text).map_err(|e| format!("skills.json 解析失败: {e}"))?;
    let game: serde_json::Value = serde_json::from_str(game_text)
        .map_err(|e| format!("skills_game_conf.json 解析失败: {e}"))?;
    let mut skills: Vec<serde_json::Value> = seed
        .get("skills")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut ids: std::collections::HashSet<u64> = skills
        .iter()
        .filter_map(|v| v.get("id").and_then(|x| x.as_u64()))
        .collect();
    if let Some(map) = game.get("skills").and_then(|v| v.as_object()) {
        merge_skill_rows(&mut skills, &mut ids, map);
    }
    if let Some(text) = supplement_text {
        let supp: serde_json::Value = serde_json::from_str(text)
            .map_err(|e| format!("skills_game_conf_143_supplement.json 解析失败: {e}"))?;
        if let Some(map) = supp.get("skills").and_then(|v| v.as_object()) {
            merge_skill_rows(&mut skills, &mut ids, map);
        }
    }
    Ok(serde_json::json!({"skills": skills}).to_string())
}

/// 合并 seed 表与官方技能表（无 supplement）。
pub fn merge_skill_tables(seed_text: &str, game_text: &str) -> Result<String, String> {
    merge_skill_tables_with_supplement(seed_text, game_text, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merge_keeps_seed_and_fills_missing_with_translated_fields() {
        let seed = r#"{"skills":[{"id":1,"name":"甲","cost":{"base":2},"type":"fire","category":"physical","power":50}]}"#;
        let game = r#"{"skills":{"1":{"name":"甲改","energyCost":9,"power":99},"2":{"name":"乙","type":"water","category":"magical","power":30,"energyCost":1,"priority":1}}}"#;
        let supp = r#"{"skills":{"3":{"name":"丙","energyCost":0}}}"#;
        let merged = merge_skill_tables_with_supplement(seed, game, Some(supp)).unwrap();
        let v: serde_json::Value = serde_json::from_str(&merged).unwrap();
        let rows = v["skills"].as_array().unwrap();
        assert_eq!(rows.len(), 3);
        // seed 优先：id 1 不被官方表覆盖。
        assert_eq!(rows[0]["name"], "甲");
        assert_eq!(rows[0]["power"], 50);
        // 缺失 id 由官方表补齐并透传字段。
        assert_eq!(rows[1]["name"], "乙");
        assert_eq!(rows[1]["priority"], 1);
        assert_eq!(rows[1]["category"], "magical");
        // supplement 只带 name/energyCost。
        assert_eq!(rows[2]["name"], "丙");
        assert!(rows[2].get("power").is_none());
    }

    #[test]
    fn merge_without_supplement_matches_wrapper() {
        let seed = r#"{"skills":[]}"#;
        let game = r#"{"skills":{"7":{"name":"丁","energyCost":3}}}"#;
        let a = merge_skill_tables(seed, game).unwrap();
        let b = merge_skill_tables_with_supplement(seed, game, None).unwrap();
        assert_eq!(a, b);
    }
}
