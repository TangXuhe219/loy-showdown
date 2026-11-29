// 共享边界工具函数（元素 / 属性名解析、克制倍率）
//
// 历史：ffi / wasm / team-advisor 三处各自实现同名语义工具，且已发生漂移
// （实勘 2026-09-19：ffi parse_element_type 带 to_lowercase，wasm 不带）。
// 本模块为唯一实现（L1-016 / L2-011）；三处统一取 ffi 语义（超集，更稳健）：
// 非小写入参在 wasm 侧由「未知 → 兜底」变为正常解析（边缘兜底路径对齐 ffi，
// 正常路径——前端恒传小写枚举名——零变化，见 ADR-047 O-1 交付说明）。

/// 属性英文名 → ElementType（未知返回 None；大小写不敏感，取 ffi 侧语义）。
pub fn parse_element_type(name: &str) -> Option<damage_core::ElementType> {
    use damage_core::ElementType::*;
    match name.to_lowercase().as_str() {
        "normal" => Some(Normal),
        "grass" => Some(Grass),
        "fire" => Some(Fire),
        "water" => Some(Water),
        "light" => Some(Light),
        "ground" => Some(Ground),
        "ice" => Some(Ice),
        "dragon" => Some(Dragon),
        "electric" => Some(Electric),
        "poison" => Some(Poison),
        "bug" => Some(Bug),
        "fighting" => Some(Fighting),
        "flying" => Some(Flying),
        "cute" => Some(Cute),
        "ghost" => Some(Ghost),
        "dark" => Some(Dark),
        "machine" => Some(Machine),
        "phantom" => Some(Phantom),
        _ => None,
    }
}

/// 属性英文名 → StatType（未知返回 None，调用方兜底为中性）。
pub fn parse_stat_type(name: &str) -> Option<damage_core::StatType> {
    use damage_core::StatType::*;
    match name {
        "hp" => Some(Hp),
        "attack" => Some(Attack),
        "magic_attack" => Some(MagicAttack),
        "defense" => Some(Defense),
        "magic_defense" => Some(MagicDefense),
        "speed" => Some(Speed),
        _ => None,
    }
}

/// StatType → 属性英文名。
pub fn stat_type_name(s: damage_core::StatType) -> String {
    use damage_core::StatType::*;
    match s {
        Hp => "hp".to_string(),
        Attack => "attack".to_string(),
        MagicAttack => "magic_attack".to_string(),
        Defense => "defense".to_string(),
        MagicDefense => "magic_defense".to_string(),
        Speed => "speed".to_string(),
    }
}

/// 技能分类字符串 → SkillCategory（未知兜底为 Physical，避免 panic）。
pub fn parse_skill_category(name: &str) -> damage_core::SkillCategory {
    match name {
        "magical" => damage_core::SkillCategory::Magical,
        _ => damage_core::SkillCategory::Physical,
    }
}

/// 取整模式字符串 → RoundingMode（未知兜底为 Normal）。
pub fn parse_rounding_mode(name: &str) -> damage_core::RoundingMode {
    match name {
        "floor" => damage_core::RoundingMode::Floor,
        "ceil" => damage_core::RoundingMode::Ceil,
        _ => damage_core::RoundingMode::Normal,
    }
}

/// 属性克制倍率统一入口（damage-core 全类型表 + 双属性复合规则）。
///
/// 语义 = Dart 参考端 `TypeChart.multiplierAgainst`（用户 2026-09-25 拍板：
/// 双属性复合口径以 Dart/官方为准，Web 展示一致）：
/// - 克制**加法**叠加：1 + 100% × weak 数（双属性双克制 = 3.0 上限）
/// - 抵抗**乘法**叠加：× 50% ^ resist 数（双抗 = 0.25 下限）
/// - 一克制 + 一抵抗 = (1+100%)×50% = 1.0（自然抵消）
/// 单点实现：ffi `element_effectiveness_mult` / wasm `type_multiplier` /
/// `starter_type_resolver` / battle-server 均经本函数（此前取防守方第一属性的
/// 近似口径与 Web 复合展示分裂，审计 P0-8 收敛）。
/// 未知属性不参与聚合（等同无该属性）；防守方全未知/为空 → 1.0。
pub fn type_multiplier(attack_type: &str, defend_types: &[String]) -> f64 {
    let Some(attacker) = parse_element_type(attack_type) else {
        return 1.0;
    };
    let defenders: Vec<damage_core::ElementType> =
        defend_types.iter().filter_map(|t| parse_element_type(t)).collect();
    if defenders.is_empty() {
        return 1.0;
    }
    damage_core::type_chart::full_type_chart().multiplier_against(attacker, &defenders)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_element_type() {
        assert_eq!(parse_element_type("fire"), Some(damage_core::ElementType::Fire));
        assert_eq!(parse_element_type("unknown"), None);
        // 大小写不敏感（ffi 语义超集）
        assert_eq!(parse_element_type("FIRE"), Some(damage_core::ElementType::Fire));
    }

    #[test]
    fn test_parse_rounding_mode_fallback() {
        assert_eq!(parse_rounding_mode("floor"), damage_core::RoundingMode::Floor);
        assert_eq!(parse_rounding_mode("unknown"), damage_core::RoundingMode::Normal);
    }

    #[test]
    fn test_parse_skill_category_fallback() {
        assert_eq!(parse_skill_category("magical"), damage_core::SkillCategory::Magical);
        assert_eq!(parse_skill_category("unknown"), damage_core::SkillCategory::Physical);
    }

    #[test]
    fn test_stat_type_roundtrip() {
        assert_eq!(parse_stat_type("magic_attack"), Some(damage_core::StatType::MagicAttack));
        assert_eq!(stat_type_name(damage_core::StatType::MagicAttack), "magic_attack");
        assert_eq!(parse_stat_type("unknown"), None);
    }

    #[test]
    fn test_type_multiplier_fire_vs_grass() {
        let defends = vec!["grass".to_string()];
        assert!((type_multiplier("fire", &defends) - 2.0).abs() < 1e-10);
        assert!((type_multiplier("unknown", &defends) - 1.0).abs() < 1e-10);
    }

    #[test]
    fn test_type_multiplier_dual_type_composite() {
        // 双属性复合（对齐 Dart multiplierAgainst / Web 展示口径）：
        // 双克制 = 3.0 上限
        let both_weak = vec!["water".to_string(), "ground".to_string()];
        assert!((type_multiplier("grass", &both_weak) - 3.0).abs() < 1e-10);
        // 双抵抗 = 0.25 下限（草/龙防守均抵抗水）
        let both_resist = vec!["grass".to_string(), "dragon".to_string()];
        assert!((type_multiplier("water", &both_resist) - 0.25).abs() < 1e-10);
        // 一克制 + 一抵抗 = 1.0（自然抵消：草被火克、龙抵抗火）
        let cancel = vec!["grass".to_string(), "dragon".to_string()];
        assert!((type_multiplier("fire", &cancel) - 1.0).abs() < 1e-10);
        // 单属性行为不变
        let single = vec!["grass".to_string()];
        assert!((type_multiplier("fire", &single) - 2.0).abs() < 1e-10);
        // 未知属性不参与聚合
        let with_unknown = vec!["grass".to_string(), "unknown".to_string()];
        assert!((type_multiplier("fire", &with_unknown) - 2.0).abs() < 1e-10);
    }

    #[test]
    fn test_web_type_chart_json_matches_engine() {
        // 漂移守卫（审计 P0-7）：Web 展示唯一数据源 type_chart.json 必须
        // 与引擎 full_type_chart 全格一致（缺省 = 1.0，双向闭合）。
        // 此前 光→火 / 机械→机械 / 幻→光 三格漂移，Web 全站克制显示与结算矛盾。
        let manifest = env!("CARGO_MANIFEST_DIR");
        let json_path = std::path::Path::new(manifest)
            .join("../../desktop/web/packages/web-app/public/data/type_chart.json");
        let raw = std::fs::read_to_string(&json_path)
            .expect("type_chart.json 读取失败（Web 展示数据源必须存在）");
        let parsed: serde_json::Value = serde_json::from_str(&raw).expect("type_chart.json 非法 JSON");
        let chart = parsed
            .get("chart")
            .and_then(|c| c.as_object())
            .expect("type_chart.json 缺少顶层 chart 对象");

        let chart_engine = damage_core::type_chart::full_type_chart();
        let eff = |a: damage_core::ElementType, d: damage_core::ElementType| {
            use damage_core::TypeEffectiveness::*;
            match chart_engine.effectiveness_of(a, d) {
                Weak => 2.0,
                Resist => 0.5,
                Normal => 1.0,
            }
        };

        // 1) JSON 中每个条目必须与引擎一致（缺省=1.0，故 1.0 条目视为冗余但允许）
        for (atk_name, defends) in chart {
            let atk = parse_element_type(atk_name)
                .unwrap_or_else(|| panic!("type_chart.json 未知攻击属性: {}", atk_name));
            let defends = defends.as_object().unwrap();
            for (def_name, mult) in defends {
                let def = parse_element_type(def_name)
                    .unwrap_or_else(|| panic!("type_chart.json 未知防守属性: {}", def_name));
                let v = mult.as_f64().expect("倍率必须是数字");
                let expected = eff(atk, def);
                assert_eq!(
                    v, expected,
                    "克制表漂移: {}→{} JSON={} 引擎={}",
                    atk_name, def_name, v, expected
                );
            }
        }

        // 2) 引擎中所有非 1.0 格必须在 JSON 中有对应条目（防止 JSON 缺条目展示成 1.0）
        let types = [
            ("normal", damage_core::ElementType::Normal),
            ("grass", damage_core::ElementType::Grass),
            ("fire", damage_core::ElementType::Fire),
            ("water", damage_core::ElementType::Water),
            ("light", damage_core::ElementType::Light),
            ("ground", damage_core::ElementType::Ground),
            ("ice", damage_core::ElementType::Ice),
            ("dragon", damage_core::ElementType::Dragon),
            ("electric", damage_core::ElementType::Electric),
            ("poison", damage_core::ElementType::Poison),
            ("bug", damage_core::ElementType::Bug),
            ("fighting", damage_core::ElementType::Fighting),
            ("flying", damage_core::ElementType::Flying),
            ("cute", damage_core::ElementType::Cute),
            ("ghost", damage_core::ElementType::Ghost),
            ("dark", damage_core::ElementType::Dark),
            ("machine", damage_core::ElementType::Machine),
            ("phantom", damage_core::ElementType::Phantom),
        ];
        for (atk_name, atk) in types {
            for (def_name, def) in types {
                let expected = eff(atk, def);
                let json_mult = chart
                    .get(atk_name)
                    .and_then(|d| d.get(def_name))
                    .and_then(|m| m.as_f64())
                    .unwrap_or(1.0);
                assert_eq!(
                    json_mult, expected,
                    "克制表缺条目: {}→{} JSON={} 引擎={}（JSON 缺省按 1.0）",
                    atk_name, def_name, json_mult, expected
                );
            }
        }
    }
}
