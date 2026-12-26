//! DB 行 → 引擎/边界层 DTO 转换（Dart `pet_form_spec_converter.dart` 语义移植）。
//!
//! 技能字段映射对齐 Dart `skillRowToSpec`；一处有意增强：`is_swift` 直取
//! 种子库列（Dart 当时本地 DB 无该列硬编码 false，本仓 `skills.is_swift` 已存在）。

use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::qiao_bian_scope::QiaoBianScope;
use boundary_common::snapshot::{SnapBaseStats, SnapDevolutionStage, SnapPet, SnapSkill};

use crate::db::{FormRow, SkillRow};

/// `skills` 行 → 技能快照（自对弈随机抽选的携带技能）。
pub fn skill_row_to_snap(s: &SkillRow) -> SnapSkill {
    SnapSkill {
        name: s.name.clone(),
        power: s.power_value.unwrap_or(0) as i32,
        type_: s.type_name.clone().unwrap_or_default(),
        category: s.category.clone().unwrap_or_default(),
        priority: s.priority.unwrap_or(0) as i32,
        energy_cost: s.cost_base.unwrap_or(0) as i32,
        max_hits: s.max_hits.map(|v| v as i32),
        has_additional_effects: s.has_effects.unwrap_or(0) == 1,
        transmission: s.transmission.unwrap_or(0) as i32,
        has_burst: s.has_burst.unwrap_or(0) == 1,
        counter_type: s.counter_type.clone().unwrap_or_else(|| "none".into()),
        is_combo: s.is_combo.unwrap_or(0) == 1,
        is_interrupt: s.is_interrupt.unwrap_or(0) == 1,
        is_charge_skill: s.is_charge_skill.unwrap_or(0) == 1,
        is_swift: s.is_swift.unwrap_or(0) == 1,
        is_common: s.is_common.unwrap_or(0) == 1,
        qiao_bian_scope: parse_qiao_bian_scope(s.qiao_bian_scope.as_deref()),
        self_cooldown: s.self_cooldown.unwrap_or(0) as i32,
    }
}

/// `skills` 行 → 引擎技能规格（「夺目」技能池 / 「巧变」全局池用）。
pub fn skill_row_to_spec(s: &SkillRow) -> BattleSkillSpec {
    snap_skill_to_spec(&skill_row_to_snap(s))
}

/// 技能快照 → 引擎技能规格（与 `boundary_common::to_skill_spec` 同构——
/// 该函数为私有，此处保持字段级一致；快照队伍的携带技能也走本转换）。
pub fn snap_skill_to_spec(s: &SnapSkill) -> BattleSkillSpec {
    BattleSkillSpec {
        id: s.name.clone(),
        name: s.name.clone(),
        power: s.power,
        r#type: s.type_.clone(),
        category: s.category.clone(),
        priority: s.priority,
        energy_cost: s.energy_cost,
        max_hits: s.max_hits,
        has_additional_effects: s.has_additional_effects,
        transmission: s.transmission,
        has_burst: s.has_burst,
        counter_type: s.counter_type.clone(),
        is_combo: s.is_combo,
        is_interrupt: s.is_interrupt,
        is_charge_skill: s.is_charge_skill,
        is_swift: s.is_swift,
        is_common: s.is_common,
        qiao_bian_scope: s.qiao_bian_scope.clone(),
        self_cooldown: s.self_cooldown,
        dynamic_neighbors: Default::default(),
        legendary_exclusive: Default::default(),
    }
}

/// `skills.qiao_bian_scope` JSON 字符串 → 引擎结构（解析失败安全降级 None，
/// 对齐 Dart `_parseQiaoBianScope`）。
fn parse_qiao_bian_scope(json: Option<&str>) -> Option<QiaoBianScope> {
    let json = json?.trim();
    if json.is_empty() {
        return None;
    }
    serde_json::from_str(json).ok()
}

/// `pet_forms` 行 → 精灵快照。
///
/// 六维直接取种族值（Dart `petFormRowToSpec` 同口径：自对弈随机队伍不走
/// 个体值/性格折算）；退化链 = 同 pokedex_no 的非 leader 形态按
/// `evolution_stage` 升序取 ≤ 当前形态阶（Dart `buildDevolutionChain`），
/// 链长 ≤ 1 视为不可退化（空链）。
pub fn form_to_snap_pet(form: &FormRow, skills: Vec<SnapSkill>, family: &[FormRow]) -> SnapPet {
    let mut types = Vec::new();
    if let Some(t) = form.primary_type.as_deref().filter(|t| !t.is_empty()) {
        types.push(t.to_string());
    }
    if let Some(t) = form.secondary_type.as_deref().filter(|t| !t.is_empty()) {
        types.push(t.to_string());
    }

    let current_stage = form.evolution_stage.unwrap_or(1);
    let mut chain: Vec<&FormRow> = family
        .iter()
        .filter(|f| f.evolution_stage.unwrap_or(1) <= current_stage)
        .collect();
    chain.sort_by_key(|f| (f.evolution_stage.unwrap_or(1), f.form_uid.clone()));
    let devolution_chain: Vec<SnapDevolutionStage> = if chain.len() > 1 {
        chain
            .iter()
            .map(|f| SnapDevolutionStage {
                name: Some(stage_display_name(f)),
                trait_name: f.trait_name.clone(),
                hp: f.hp as i32,
                attack: f.attack as i32,
                magic_attack: f.magic_attack as i32,
                defense: f.defense as i32,
                magic_defense: f.magic_defense as i32,
                speed: f.speed as i32,
            })
            .collect()
    } else {
        Vec::new()
    };

    SnapPet {
        name: form.pet_name.clone(),
        form_uid: Some(form.form_uid.clone()),
        types,
        trait_name: form.trait_name.clone(),
        // 特性 uid（ADR-262/301）：自对弈快照库 FormRow 未带 trait_uid 列
        // （训练环境按形态名兜底，「滴廿豚」名判别正确）；uid 列入库时补。
        trait_uid: None,
        // 自对弈随机队伍不建模首领化（快照新字段缺省 None = 旧行为）
        leader_trait_name: None,
        // 自对弈随机队伍无体重数据（None = 体重技降级基础威力）
        weight: None,
        // 自对弈随机队伍无正向进化目标（None = 腾挪/保卫/好象坏象不触发）
        evolution_form: None,
        // 等级口径统一 60（2026-10-25 公式 v2 拍板）：与真实 PVP 同口径；
        // 本变更即训练环境变更，engine_rule_hash（源码指纹）随之变化，
        // P0 闸按设计拒旧批，新批须在新指纹下重新生成
        level: damage_core::cultivation::PVP_LEVEL,
        hp: form.hp as i32,
        skills,
        // ADR-263：自对弈的技能面 = 采样出的既定配置（真值面），不参与军师硬闸。
        skill_face_source: None,
        skill_pool: None,
        attack: form.attack as i32,
        magic_attack: form.magic_attack as i32,
        defense: form.defense as i32,
        magic_defense: form.magic_defense as i32,
        speed: form.speed as i32,
        nature_name: None,
        bloodline_element: None,
        bloodline_type: None,
        has_branch_evolution: false,
        leader_forms: None,
        leader_form_infos: Vec::new(),
        ball_type: None,
        devolution_chain,
        initial_evolution_index: None,
        is_placeholder: false,
        // 自对弈无协议实例锚（ADR-178；None = 名字链回落，行为不变）
        entity_id: None,
        base_stats: Some(SnapBaseStats {
            hp: form.hp as i32,
            attack: form.attack as i32,
            magic_attack: form.magic_attack as i32,
            defense: form.defense as i32,
            magic_defense: form.magic_defense as i32,
            speed: form.speed as i32,
        }),
        // 自对弈随机队伍不建模公式个体（None = 等级变化回退面板缩放，旧行为）
        ivs: None,
    }
}

fn stage_display_name(f: &FormRow) -> String {
    if f.form_name.is_empty() {
        f.pet_name.clone()
    } else {
        f.form_name.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_form(pokedex_no: i64, uid: &str, stage: i64, name: &str) -> FormRow {
        FormRow {
            form_uid: uid.into(),
            pet_name: name.into(),
            form_name: "平常的样子".into(),
            pokedex_no,
            form_type: "default".into(),
            evolution_stage: Some(stage),
            primary_type: Some("grass".into()),
            secondary_type: None,
            trait_name: Some("茂盛".into()),
            hp: 65,
            attack: 66,
            magic_attack: 66,
            defense: 49,
            magic_defense: 91,
            speed: 33,
        }
    }

    #[test]
    fn qiao_bian_scope_parses_and_degrades() {
        let mut row = SkillRow {
            name: "巧变术".into(),
            type_name: Some("normal".into()),
            category: Some("status".into()),
            cost_base: Some(10),
            power_value: None,
            priority: None,
            max_hits: None,
            has_effects: None,
            transmission: None,
            has_burst: None,
            counter_type: None,
            is_combo: None,
            is_interrupt: None,
            is_charge_skill: None,
            is_swift: None,
            is_common: None,
            qiao_bian_scope: Some(r#"{"type":"flying"}"#.into()),
            self_cooldown: None,
        };
        let snap = skill_row_to_snap(&row);
        assert!(snap.qiao_bian_scope.is_some());
        // 坏 JSON 安全降级
        row.qiao_bian_scope = Some("{bad".into());
        assert!(skill_row_to_snap(&row).qiao_bian_scope.is_none());
        row.qiao_bian_scope = None;
        assert!(skill_row_to_snap(&row).qiao_bian_scope.is_none());
    }

    #[test]
    fn devolution_chain_built_from_family() {
        let cur = sample_form(7, "a2", 2, "二号");
        let family = vec![
            sample_form(7, "a1", 1, "一号"),
            sample_form(7, "a2", 2, "二号"),
        ];
        let pet = form_to_snap_pet(&cur, vec![], &family);
        assert_eq!(pet.devolution_chain.len(), 2); // 1 阶 + 2 阶自身
        // 单形态家族 → 空链（不可退化）
        let alone = form_to_snap_pet(&cur, vec![], &[cur.clone()]);
        assert!(alone.devolution_chain.is_empty());
        // 高阶形态不入链
        let mut high = sample_form(7, "a3", 3, "三号");
        high.form_type = "default".into();
        let fam3 = vec![family[0].clone(), family[1].clone(), high];
        let pet2 = form_to_snap_pet(&cur, vec![], &fam3);
        assert_eq!(pet2.devolution_chain.len(), 2);
    }
}
