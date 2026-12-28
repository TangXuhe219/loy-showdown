//! 状态结算预览（ADR-456 P0 · 只读单点）。
//!
//! 给定某侧**当前在场精灵** + 显式状态层数（协议真值覆盖），预览本回合末的：
//! - DoT 逐项伤害（中毒印记 / 中毒 / 寄生 / 灼烧）与合计；
//! - 冻结死亡线（当前层数 / 雪天 +2 后）；
//! - 免疫来源（冰系属性 / 特性赋予）与环天顶弧替换（星陨印记）。
//!
//! **不写回任何状态**（ADR-452 E 层）：所有伤害只读引擎公式 + 只读状态快照。
//! 公式单点 = [`crate::engine::turn_end_phase_resolver`] 的
//! `poison_tick_damage` / `burn_tick_damage` / `parasite_tick_damage`，
//! 本模块**不得**复制公式（L1-016 单一真相源）。
//!
//! ✅ 符合 L1-003 / L1-016 / L1-018（数值规则下沉引擎、单一实现）。

use serde::{Deserialize, Serialize};

use crate::abilities::ability_hooks::DamageSource;
use crate::engine::battle_engine::BattleEngine;
use crate::engine::turn_end_phase_resolver::{
    burn_tick_damage, parasite_tick_damage, poison_tick_damage,
};
use crate::models::battle_state::{BattleState, Weather};
use crate::models::status_effect::StatusType;
use crate::models::team_mark::MarkType;

/// 显式状态层数（协议真值覆盖）。
///
/// 字段为 `Some(n)` 时覆盖引擎当前账；`None` 时读引擎账
/// （毒印走 `state.sides[i].stacks_of(MarkType::Poison)`，其余走
/// `current_pet().status_stacks(StatusType::X)`）。
/// 负值按 0 处理（不产生「负伤害」这种非法预览）。
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusStacksInput {
    pub poison: Option<i32>,
    pub poison_mark: Option<i32>,
    pub burn: Option<i32>,
    pub parasite: Option<i32>,
    pub freeze: Option<i32>,
}

/// 单项 DoT 预览。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusTickPreview {
    /// "poisonMark" | "poison" | "parasite" | "burn"
    pub kind: &'static str,
    pub stacks: i32,
    /// 单次 tick 伤害（不含实际 HP 钳制；HP 不足时实际扣血更少）。
    pub per_tick: i32,
    /// 每 1 层伤害（同克制/减免/取整口径）——前端用 `新增层数 × perLayer × ticks`
    /// 估算本次施放增量，避免在展示层复制公式。
    pub per_layer: i32,
    pub ticks: i32,
    pub total: i32,
}

/// 冻结预览。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FreezePreview {
    pub stacks: i32,
    /// 当前层数下的死亡线：`max_hp × stacks × 5 / 100`
    /// （与 [`crate::models::pet_battle_state::PetBattleState::freeze_death_floor`] 同式）。
    pub line_now: i32,
    pub immune: bool,
    /// "type:ice" / "trait" / "type+trait"；不免疫 = null。
    pub immune_source: Option<String>,
    /// 雪天 +2；被免疫 / 环天顶弧替换 = 0。
    pub weather_add: i32,
    /// 环天顶弧替换的星陨印记层数（0 = 未替换）。
    pub weather_replaced_by_meteor: i32,
    /// 天气加成后的死亡线：`max_hp × (stacks + weather_add) × 5 / 100`。
    pub line_after_weather: i32,
    /// 每 1 层死亡线：`max_hp × 5 / 100`（与 `freeze_death_floor` 同式）——
    /// 前端用 `perLayer × 层数` 估算新增冻结后的死线，避免复制 5% 公式。
    pub per_layer: i32,
}

/// 状态结算预览结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusSettlementPreview {
    pub ok: bool,
    /// "my" | "enemy"（相对 `home_side_idx`）。
    pub side: String,
    pub hp: i32,
    pub max_hp: i32,
    pub fainted: bool,
    pub statuses: Vec<StatusTickPreview>,
    pub tick_total: i32,
    /// 灼烧结算后的层数（`stacks / 2`，向下取整）。
    pub burn_decay_to: i32,
    pub freeze: FreezePreview,
    /// 天气 Debug 名：None/Snow/Sandstorm/Rain/Thunder/Dreamland。
    pub weather: String,
    pub weather_turns: i32,
    pub assumptions: Vec<String>,
    /// 失败原因（仅 `ok == false` 时出现）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// 预览某侧当前在场精灵的本回合末状态结算（只读）。
///
/// - `side_idx` 越界 / 该侧无精灵 ⇒ `ok = false`（不 panic）。
/// - `input` 的 `Some` 字段覆盖引擎层数；`None` 用引擎账。
/// - 免疫只拦**新施加**，不清除已有层数（与 `is_immune_to_status` 口径一致）。
pub fn preview_status_settlement(
    state: &BattleState,
    engine: &BattleEngine,
    side_idx: usize,
    input: Option<StatusStacksInput>,
) -> StatusSettlementPreview {
    let home = state.home_side_idx.unwrap_or(0).min(1);
    let side_label = if side_idx == home { "my" } else { "enemy" }.to_string();

    if side_idx >= state.sides.len() || state.sides[side_idx].pets.is_empty() {
        return StatusSettlementPreview {
            ok: false,
            side: side_label,
            hp: 0,
            max_hp: 0,
            fainted: true,
            statuses: Vec::new(),
            tick_total: 0,
            burn_decay_to: 0,
            freeze: FreezePreview {
                stacks: 0,
                line_now: 0,
                immune: false,
                immune_source: None,
                weather_add: 0,
                weather_replaced_by_meteor: 0,
                line_after_weather: 0,
                per_layer: 0,
            },
            weather: format!("{:?}", state.weather),
            weather_turns: state.weather_turns,
            assumptions: vec!["侧索引非法（越界或该侧无精灵），无结算可预览".to_string()],
            reason: Some("bad_side_idx".to_string()),
        };
    }

    let input = input.unwrap_or_default();
    let side = &state.sides[side_idx];
    let pet = side.current_pet();
    let max_hp = pet.max_hp;

    // 层数：显式覆盖优先，否则读引擎账；负值按 0（避免负伤害）。
    let poison_mark = input
        .poison_mark
        .unwrap_or_else(|| side.stacks_of(MarkType::Poison))
        .max(0);
    let poison = input
        .poison
        .unwrap_or_else(|| pet.status_stacks(StatusType::Poison))
        .max(0);
    let burn = input
        .burn
        .unwrap_or_else(|| pet.status_stacks(StatusType::Burn))
        .max(0);
    let parasite = input
        .parasite
        .unwrap_or_else(|| pet.status_stacks(StatusType::Parasite))
        .max(0);
    let freeze_stacks = input
        .freeze
        .unwrap_or_else(|| pet.status_stacks(StatusType::Freeze))
        .max(0);

    // 属性克制 / 受方减免（每项一次读取，供对应 tick 复用）。
    let poison_type_modifier = engine.type_multiplier("poison", &pet.spec.types);
    let poison_incoming = engine.ability_hooks.get_incoming_damage_modifier(
        state,
        side_idx,
        "poison",
        DamageSource::StatusTick,
        0,
    );
    let fire_type_modifier = engine.type_multiplier("fire", &pet.spec.types);
    let fire_incoming = engine.ability_hooks.get_incoming_damage_modifier(
        state,
        side_idx,
        "fire",
        DamageSource::StatusTick,
        0,
    );
    // 寄生：现有实现只查受方减免（attack_type = "grass"），不乘属性克制。
    let grass_incoming = engine.ability_hooks.get_incoming_damage_modifier(
        state,
        side_idx,
        "grass",
        DamageSource::StatusTick,
        0,
    );

    // 中毒 / 毒印各自由 `1 + extra` 控制 tick 次数（独立乘次数）。
    let poison_ticks = engine.rules().poison_base_ticks() + engine
        .ability_hooks
        .get_poison_tick_extra_count(state, side_idx);

    let mut statuses = Vec::new();
    // ADR-470 批3：无条件发射（perLayer 恒有 ⇒ 状态技投影任意目标可算；
    // stacks/total 仍反映当前层数，TS 结算条按 stacks>0 过滤显示）。
    {
        let per_tick =
            poison_tick_damage(engine.rules(), max_hp, poison_mark, poison_type_modifier, poison_incoming);
        statuses.push(StatusTickPreview {
            kind: "poisonMark",
            stacks: poison_mark,
            per_tick,
            per_layer: poison_tick_damage(engine.rules(), max_hp, 1, poison_type_modifier, poison_incoming),
            ticks: poison_ticks,
            total: per_tick * poison_ticks,
        });
    }
    // ADR-470 批3：无条件发射（perLayer 恒有 ⇒ 状态技投影任意目标可算；
    // stacks/total 仍反映当前层数，TS 结算条按 stacks>0 过滤显示）。
    {
        let per_tick = poison_tick_damage(engine.rules(), max_hp, poison, poison_type_modifier, poison_incoming);
        statuses.push(StatusTickPreview {
            kind: "poison",
            stacks: poison,
            per_tick,
            per_layer: poison_tick_damage(engine.rules(), max_hp, 1, poison_type_modifier, poison_incoming),
            ticks: poison_ticks,
            total: per_tick * poison_ticks,
        });
    }
    // ADR-470 批3：无条件发射（perLayer 恒有 ⇒ 状态技投影任意目标可算；
    // stacks/total 仍反映当前层数，TS 结算条按 stacks>0 过滤显示）。
    {
        let per_tick = parasite_tick_damage(engine.rules(), max_hp, parasite, grass_incoming);
        statuses.push(StatusTickPreview {
            kind: "parasite",
            stacks: parasite,
            per_tick,
            per_layer: parasite_tick_damage(engine.rules(), max_hp, 1, grass_incoming),
            ticks: 1,
            total: per_tick,
        });
    }
    // ADR-470 批3：无条件发射（perLayer 恒有 ⇒ 状态技投影任意目标可算；
    // stacks/total 仍反映当前层数，TS 结算条按 stacks>0 过滤显示）。
    {
        let per_tick = burn_tick_damage(engine.rules(), max_hp, burn, fire_type_modifier, fire_incoming);
        statuses.push(StatusTickPreview {
            kind: "burn",
            stacks: burn,
            per_tick,
            per_layer: burn_tick_damage(engine.rules(), max_hp, 1, fire_type_modifier, fire_incoming),
            ticks: 1,
            total: per_tick,
        });
    }
    let tick_total: i32 = statuses.iter().map(|s| s.total).sum();

    // 冻结死亡线：与 PetBattleState::freeze_death_floor 同式（i64 防溢出）；
    // 层数用覆盖后的值，故不能直接调 freeze_death_floor。
    let freeze_line = |stacks: i32| ((max_hp as i64) * (stacks as i64) * (engine.rules().param_i32(812, 5) as i64) / 100) as i32;
    let line_now = freeze_line(freeze_stacks);

    // 免疫来源：属性（冰系）+ 特性赋予（immune_statuses 含 Freeze）。
    let immune_by_type = pet.spec.types.iter().any(|t| t == "ice");
    let immune_by_trait = pet.immune_statuses.contains(&StatusType::Freeze);
    let immune = pet.is_immune_to_status(StatusType::Freeze);
    let immune_source = match (immune_by_type, immune_by_trait) {
        (true, true) => Some("type+trait".to_string()),
        (true, false) => Some("type:ice".to_string()),
        (false, true) => Some("trait".to_string()),
        (false, false) => None,
    };

    // 雪天 +2：仅在场、未阵亡、未脱离、未跳过回合末时生效；
    // 环天顶弧命中 ⇒ 改为星陨印记，冻结加成 0；免疫拦截新施加 ⇒ 0。
    let snow_active = state.weather == Weather::Snow
        && state.weather_turns > 0
        && !pet.fainted
        && !pet.is_off_field
        && !side.skip_to_end;
    let (weather_add, weather_replaced_by_meteor) = if snow_active {
        if let Some(meteor) = engine
            .ability_hooks
            .snow_freeze_replacement_mark_stacks(state, side_idx)
        {
            (0, meteor)
        } else if immune {
            (0, 0)
        } else {
            (engine.rules().snow_freeze_stacks(), 0)
        }
    } else {
        (0, 0)
    };
    let line_after_weather = freeze_line(freeze_stacks + weather_add);

    let mut assumptions = vec![
        "按当前状态结算（假设本回合不下场）".to_string(),
        format!("雪天+{}在回合末冻毙检查前", engine.rules().snow_freeze_stacks()),
        "免疫只拦新施加，不清除已有层数".to_string(),
    ];
    if pet.fainted {
        assumptions.push("当前精灵已阵亡，回合末状态/天气 tick 实际不会执行".to_string());
    }
    if pet.is_off_field {
        assumptions.push("当前精灵处于脱离状态（offField），回合末 tick 实际不会执行".to_string());
    }
    if side.skip_to_end {
        assumptions.push("当前精灵本回合末跳过（skipToEnd），回合末 tick 实际不会执行".to_string());
    }
    if pet.current_hp < tick_total {
        assumptions.push("当前 HP 低于 tick 合计伤害，实际结算会在中途阵亡/钳制".to_string());
    }

    StatusSettlementPreview {
        ok: true,
        side: side_label,
        hp: pet.current_hp,
        max_hp,
        fainted: pet.fainted,
        statuses,
        tick_total,
        burn_decay_to: burn / engine.rules().burn_decay_divisor(),
        freeze: FreezePreview {
            stacks: freeze_stacks,
            line_now,
            immune,
            immune_source,
            weather_add,
            weather_replaced_by_meteor,
            line_after_weather,
            per_layer: freeze_line(1),
        },
        weather: format!("{:?}", state.weather),
        weather_turns: state.weather_turns,
        assumptions,
        reason: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::pet_battle_state::PetBattleState;

    fn make_state(max_hp: i32) -> BattleState {
        let mut sides = Vec::with_capacity(2);
        for side_idx in 0..2 {
            let spec = BattlePetSpec {
                id: format!("pet_{}", side_idx),
                name: format!("测试精灵{}", side_idx),
                types: vec!["normal".to_string()],
                skills: vec![BattleSkillSpec {
                    id: format!("skill_{}", side_idx),
                    name: "撞击".to_string(),
                    power: 40,
                    r#type: "normal".to_string(),
                    category: "physical".to_string(),
                    energy_cost: 2,
                    ..Default::default()
                }],
                ..Default::default()
            };
            let pet = PetBattleState {
                spec,
                instance_id: side_idx as i32,
                max_hp,
                current_hp: max_hp,
                energy: 10,
                energy_cap: 10,
                ..Default::default()
            };
            sides.push(BattleSide {
                pets: vec![pet],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            });
        }
        BattleState {
            sides,
            turn: 1,
            ..Default::default()
        }
    }

    fn make_engine() -> BattleEngine {
        BattleEngine::new(None, None, |_attack_type, _defender_types| 1.0)
    }

    /// 毒 5 层 + 毒印 2 层：per_tick 150 / 60，合计 210
    ///（无额外 tick / 克制 / 减免；任务包数值口径 = 1000 maxHp）。
    #[test]
    fn test_preview_poison_mark_and_status() {
        let mut state = make_state(1000);
        state.sides[0].add_mark(MarkType::Poison, 2);
        state.sides[0].current_pet_mut().add_status(StatusType::Poison, 5);

        let p = preview_status_settlement(&state, &make_engine(), 0, None);
        assert!(p.ok);
        assert_eq!(p.side, "my");
        assert_eq!(p.max_hp, 1000);
        assert_eq!(p.statuses.len(), 4, "{:?}", p.statuses); // ADR-470 批3：恒 4 行

        let mark = &p.statuses[0];
        assert_eq!(mark.kind, "poisonMark");
        assert_eq!(mark.stacks, 2);
        assert_eq!(mark.ticks, 1);
        assert_eq!(mark.per_tick, 60, "3%×1000×2 层");
        assert_eq!(mark.total, 60);

        let status = &p.statuses[1];
        assert_eq!(status.kind, "poison");
        assert_eq!(status.stacks, 5);
        assert_eq!(status.per_tick, 150, "3%×1000×5 层");
        assert_eq!(status.total, 150);

        assert_eq!(p.tick_total, 210);
    }

    /// 灼烧 10 层：per_tick 200，衰减到 5 层（任务包数值口径 = 1000 maxHp）。
    #[test]
    fn test_preview_burn_tick_and_decay() {
        let mut state = make_state(1000);
        state.sides[0].current_pet_mut().add_status(StatusType::Burn, 10);

        let p = preview_status_settlement(&state, &make_engine(), 0, None);
        assert!(p.ok);
        // ADR-470 批3：恒 4 行（零层行也发射 perLayer，供状态技投影任意目标可算）。
        assert_eq!(p.statuses.len(), 4, "{:?}", p.statuses);
        let burn = p
            .statuses
            .iter()
            .find(|s| s.kind == "burn")
            .expect("burn 行必发射");
        assert_eq!(burn.stacks, 10);
        assert_eq!(burn.ticks, 1);
        assert_eq!(burn.per_tick, 200, "2%×1000×10 层");
        assert_eq!(burn.total, 200);
        assert_eq!(p.burn_decay_to, 5);
        assert_eq!(p.tick_total, 200);
    }

    /// 寄生 5 层：per_tick 100（2%×1000×5；无属性克制，仅有受方减免）。
    #[test]
    fn test_preview_parasite_tick() {
        let mut state = make_state(1000);
        state
            .sides[0]
            .current_pet_mut()
            .add_status(StatusType::Parasite, 5);

        let p = preview_status_settlement(&state, &make_engine(), 0, None);
        let parasite = p
            .statuses
            .iter()
            .find(|s| s.kind == "parasite")
            .expect("parasite 行必发射");
        assert_eq!(parasite.stacks, 5);
        assert_eq!(parasite.per_tick, 100, "2%×1000×5 层");
        assert_eq!(parasite.total, 100);
    }

    /// 冻结 6 层（100 HP）：死亡线 30；雪天 +2 ⇒ 40；
    /// 冰系宠免疫 → weather_add=0、死亡线保持 30。
    #[test]
    fn test_preview_freeze_line_and_snow() {
        // 普通系 + 雪天：+2 层
        let mut state = make_state(100);
        state.sides[0].current_pet_mut().add_status(StatusType::Freeze, 6);
        state.weather = Weather::Snow;
        state.weather_turns = 5;

        let p = preview_status_settlement(&state, &make_engine(), 0, None);
        assert_eq!(p.freeze.stacks, 6);
        assert_eq!(p.freeze.line_now, 30, "100×6×5%");
        assert_eq!(p.freeze.weather_add, 2);
        assert_eq!(p.freeze.weather_replaced_by_meteor, 0);
        assert_eq!(p.freeze.line_after_weather, 40, "100×(6+2)×5%");
        assert!(!p.freeze.immune);
        assert_eq!(p.freeze.immune_source, None);

        // 冰系宠：免疫冻结（add_status 会被拦截），用协议真值覆盖提供既有 6 层；
        // 雪天不再 +2 层。
        let mut state = make_state(100);
        state.sides[0].current_pet_mut().spec.types = vec!["ice".to_string()];
        assert!(!state.sides[0].current_pet_mut().add_status(StatusType::Freeze, 6));
        state.weather = Weather::Snow;
        state.weather_turns = 5;

        let input = StatusStacksInput {
            freeze: Some(6),
            ..Default::default()
        };
        let p = preview_status_settlement(&state, &make_engine(), 0, Some(input));
        assert!(p.freeze.immune);
        assert_eq!(p.freeze.immune_source.as_deref(), Some("type:ice"));
        assert_eq!(p.freeze.weather_add, 0);
        assert_eq!(p.freeze.line_now, 30);
        assert_eq!(p.freeze.line_after_weather, 30);
    }

    /// 每层伤害 `perLayer`（100 HP）：毒 3 / 灼烧 2 / 寄生 2；冻结每层死线 5。
    #[test]
    fn test_preview_per_layer() {
        let mut state = make_state(100);
        {
            let pet = state.sides[0].current_pet_mut();
            pet.add_status(StatusType::Poison, 3);
            pet.add_status(StatusType::Burn, 2);
            pet.add_status(StatusType::Parasite, 2);
            pet.add_status(StatusType::Freeze, 1);
        }

        let p = preview_status_settlement(&state, &make_engine(), 0, None);
        let by_kind = |kind: &str| {
            p.statuses
                .iter()
                .find(|s| s.kind == kind)
                .unwrap_or_else(|| panic!("缺少 {}: {:?}", kind, p.statuses))
        };
        assert_eq!(by_kind("poison").per_layer, 3, "3%×100");
        assert_eq!(by_kind("burn").per_layer, 2, "2%×100");
        assert_eq!(by_kind("parasite").per_layer, 2, "2%×100");
        assert_eq!(p.freeze.per_layer, 5, "100×5%");
        assert_eq!(p.freeze.line_now, p.freeze.per_layer * p.freeze.stacks);
    }

    /// 显式覆盖：引擎 0 层、input 给毒 3 层 ⇒ total = 3%×100×3 = 9。
    #[test]
    fn test_preview_explicit_stacks_override() {
        let state = make_state(100);
        assert_eq!(state.sides[0].current_pet().status_stacks(StatusType::Poison), 0);

        let input = StatusStacksInput {
            poison: Some(3),
            ..Default::default()
        };
        let p = preview_status_settlement(&state, &make_engine(), 0, Some(input));
        let poison = p
            .statuses
            .iter()
            .find(|s| s.kind == "poison")
            .expect("poison 行必发射");
        assert_eq!(poison.stacks, 3);
        assert_eq!(poison.total, 9);
        assert_eq!(p.tick_total, 9);
        // 只读：引擎状态不被修改
        assert_eq!(state.sides[0].current_pet().status_stacks(StatusType::Poison), 0);
    }
}
