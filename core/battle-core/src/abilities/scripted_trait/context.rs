//! 求值上下文构建（对齐 Dart scripted_trait/condition_context.dart）。
//!
//! 把 battle-core 战斗状态（BattleState / PetBattleState / BattleSkillSpec）转换为
//! condition_evaluator 可访问的 JSON 上下文。字段分组：
//! - `state`：turn / weather
//! - `self`：hp / max_hp / energy / fainted / is_leader_transformed /
//!   is_evolution_transformed / trait_name / types / moe_stacks / name / is_alive
//! - `skill`：name / type / category / power / energy_cost / priority /
//!   is_attack / is_defense / is_status / is_combo / is_charge_skill
//! - `event`：由各 hook 传入（source / incoming_damage / stat / original_modifier 等）
//! - `opponent`：与 self 同构（仅双方型 hook 提供）

use serde_json::{Value, json};

use crate::models::{BattleSkillSpec, BattleState, PetBattleState, Weather};

/// 天气枚举 → 字符串（对齐 Dart Weather 取值：none/snow/sandstorm/rain）。
fn weather_to_str(w: &Weather) -> &'static str {
    match w {
        Weather::None => "none",
        Weather::Snow => "snow",
        Weather::Sandstorm => "sandstorm",
        Weather::Rain => "rain",
        Weather::Thunder => "thunder",
        Weather::Dreamland => "dreamland",
    }
}

/// 精灵状态 → JSON。
pub fn pet_to_json(pet: &PetBattleState) -> Value {
    json!({
        "hp": pet.current_hp,
        "max_hp": pet.max_hp,
        "energy": pet.energy,
        "fainted": pet.fainted,
        "is_leader_transformed": pet.is_leader_transformed,
        "is_evolution_transformed": pet.is_evolution_transformed,
        "trait_name": pet.spec.trait_name,
        "types": pet.spec.types,
        "moe_stacks": pet.moe_stacks,
        "name": pet.spec.name,
        "is_alive": !pet.fainted,
    })
}

/// 技能 → JSON。
pub fn skill_to_json(skill: &BattleSkillSpec) -> Value {
    json!({
        "name": skill.name,
        "type": skill.r#type,
        "category": skill.category,
        "power": skill.power,
        "energy_cost": skill.energy_cost,
        "priority": skill.priority,
        "is_attack": matches!(skill.category.as_str(), "physical" | "magical"),
        "is_defense": skill.category == "defense",
        "is_status": skill.category == "status",
        "is_combo": skill.is_combo,
        "is_charge_skill": skill.is_charge_skill,
    })
}

/// 基础上下文（state + self；双方型 hook 用 [with_opponent] 补 opponent）。
pub fn base_context(state: &BattleState, side_idx: usize) -> Value {
    let pet = state.sides[side_idx].current_pet();
    json!({
        "state": {
            "turn": state.turn,
            "weather": weather_to_str(&state.weather),
        },
        "self": pet_to_json(pet),
    })
}

/// 在基础上下文上追加 opponent（对方同构字段）。
pub fn with_opponent(mut base: Value, state: &BattleState, opponent_side_idx: usize) -> Value {
    let opponent = state.sides[opponent_side_idx].current_pet();
    base.as_object_mut()
        .expect("base context is object")
        .insert("opponent".to_string(), pet_to_json(opponent));
    base
}

/// 在上下文上追加 skill / event 分组（各 hook 按需提供）。
pub fn with_skill_and_event(
    mut base: Value,
    skill: Option<&BattleSkillSpec>,
    event: Option<Value>,
) -> Value {
    let obj = base.as_object_mut().expect("base context is object");
    if let Some(skill) = skill {
        obj.insert("skill".to_string(), skill_to_json(skill));
    }
    if let Some(event) = event {
        obj.insert("event".to_string(), event);
    }
    base
}
