//! 身份锚点（勿以拼音文件名猜特性名）：官方名「游戏的本质」。
//! 来源：S5 爆料图鉴·滴溜豚家族（滴溜豚/滴廿豚），2026-10-27 用户核对定稿
//! （`docs/data/S5赛季图鉴_技能特性_解析草稿_20261027.md` §11）。
//! 官方文本：「入场时随机获得1~6点（一阶）/1~20点（二阶），在场时双方根据
//! 点数获得不同效果。」
//!
//! 实现（ADR-303 · 2026-11-07 效果表落码，取代 ADR-202 B1 白板骨架）：
//! - **掷骰**：入场（`on_switch_in`）按官方文本掷点，确定性伪随机
//!   （CORR-BATTLE-001，`pseudo_seed`）写入 `trait_buffs["游戏的本质_点数"]`
//!   并经 [`crate::engine::switch_phase_resolver`] 的 `on_switch_in` 分发器
//!   upsert 进全局骰子账本 [`crate::models::battle_state::BattleState::dice_effects`]；
//!   每次入场重掷（官方「入场时」语义）。
//! - **效果表**：点数 → 效果单一真相源 = [`crate::models::dice_effect`]
//!   （社区实测二手口径，2026-11-07 用户转交；数值债见 DBT-DATA-072）。
//! - **归属模型**（推定，[TODO·ADR-303] 待实机验证）：面板/技能修正类 =
//!   双方在场精灵（查询型经账本读取，Weather 同构）；异常状态类 = 对手；
//!   大失败/大成功按文本定向。
//! - **持续与清除**：对手切人清空账本（分发器统一处理）、holder 离场/阵亡
//!   不清除（社区口径「增益只随对手切人才消失，滴廿豚离开不会消失」）；
//!   效果不重挂，等 holder 重新入场重掷。
//! - **回合末效果**（一阶 1 点；二阶 1/6/10/11/19/20 点）：由
//!   [`crate::engine::turn_end_phase_resolver`] 在全局清理前调用
//!   [`Self::apply_turn_end_effects`]（每回合一次，幂等闸防暂停恢复重入）。
//! - **行动后效果**（二阶 3/7 点）：由 [`crate::engine::skill_phase_resolver`]
//!   在「自己使用技能后」广播点调用 [`Self::apply_action_after_effects`]。
//!
//! 阶段判别权威口径 = `trait_uid`（ADR-262），形态名含「廿」为兜底
//! （见 [`crate::models::dice_effect::stage_of`]）。
use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::engine::battle_engine::BattleEngine;
use crate::models::battle_event::BattleEvent;
use crate::models::battle_state::BattleState;
use crate::models::dice_effect::{self, DiceFieldEffect};
use crate::models::status_effect::StatusType;
use crate::models::team_mark::MarkType;

pub struct YouXiDeBenZhiTrait;

impl YouXiDeBenZhiTrait {
    /// 点数存储 key。
    pub const POINTS_KEY: &'static str = "游戏的本质_点数";
    /// 伪随机盐（同回合同站位重掷可复现，CORR-BATTLE-001 确定性要求）。
    pub const SEED_SALT: u64 = 0x5951_5A43;
    /// 特性展示名（事件/日志用）。
    pub const TRAIT_NAME: &'static str = "游戏的本质";

    /// 按形态判阶段（uid 优先、名字兜底；见 dice_effect::stage_of）。
    pub fn stage_of(pet_name: &str, trait_uid: Option<&str>) -> u8 {
        dice_effect::stage_of(pet_name, trait_uid)
    }
}

impl Trait for YouXiDeBenZhiTrait {
    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        pet_idx: usize,
        _entry_type: EntryType,
    ) {
        let form_name = ctx.get_pet_name(side_idx, pet_idx).unwrap_or_default();
        let stage = Self::stage_of(&form_name, None);
        let max = dice_effect::max_points(stage);
        let roll =
            (ctx.pseudo_seed(Self::SEED_SALT ^ side_idx as u64 ^ ((pet_idx as u64) << 8)) % max) as i32 + 1;
        ctx.add_trait_buff(side_idx, Self::POINTS_KEY, roll);
        // 账本 upsert 由 on_switch_in 分发器统一处理（读 POINTS_KEY + spec.trait_uid）；
        // 此处仅落点数与日志（效果描述见 dice_effect::effect_brief）。
        ctx.add_log(format!(
            "  [{}] 入场掷骰：{roll}/{} —— {}",
            Self::TRAIT_NAME,
            max,
            dice_effect::effect_brief_with_rules(ctx.battle_rules(), stage, roll)
        ));
    }
}

impl YouXiDeBenZhiTrait {
    /// 回合末骰子效果（全局步骤，由 turn_end_phase_resolver 在 global_cleanup 前
    /// 调用，**每回合至多一次**）。
    ///
    /// 返回 `true` = 触发阵亡暂停（恢复点已写入，调用方直接透传）。
    /// 幂等闸 [`crate::models::battle_state::BattleState::dice_turn_end_applied_turn`]
    /// 防暂停-恢复重入重复结算。**陨落抑制（turn_end_trigger_count == 0）由
    /// 调用方（turn_end_phase_resolver）前置判定**——本函数只对「有账本且本回合
    /// 未应用」负责，便于测试直调。
    pub fn apply_turn_end_effects(state: &mut BattleState, engine: &BattleEngine) -> bool {
        if state.dice_turn_end_applied_turn == Some(state.turn) || state.dice_effects.is_empty() {
            return false;
        }
        state.dice_turn_end_applied_turn = Some(state.turn);

        // 快照条目：应用过程不改账本（清除只发生在对手切人）。
        let entries: Vec<DiceFieldEffect> = state.dice_effects.clone();
        for entry in entries {
            if !dice_effect::is_turn_end_effect(entry.stage, entry.roll) {
                continue;
            }
            let holder_id = state
                .sides
                .get(entry.holder_side)
                .and_then(|s| s.pets.get(entry.holder_pet_idx))
                .map(|p| p.spec.id.clone())
                .unwrap_or_default();
            let opp = state.opponent_index(entry.holder_side);
            match (entry.stage, entry.roll) {
                // 一阶 1 点 / 二阶 11 点：回合结束场上所有精灵回复 10% 生命
                (dice_effect::STAGE1, 1) | (dice_effect::STAGE2, 11) => {
                    for side in 0..2 {
                        Self::turn_end_heal(state, engine, side, engine.rules().param_f64(114, 0.10), &entry);
                    }
                }
                // 二阶 1 点 大失败：自己减 20% 血 2 能量，对手回 10% 血 1 能量
                (dice_effect::STAGE2, 1) => {
                    Self::turn_end_damage(state, entry.holder_side, engine.rules().param_f64(115, 0.20), &entry);
                    Self::turn_end_lose_energy(state, entry.holder_side, engine.rules().param_i32(421, 2));
                    Self::turn_end_heal(state, engine, opp, engine.rules().param_f64(116, 0.10), &entry);
                    Self::turn_end_gain_energy(state, opp, engine.rules().param_i32(501, 1));
                }
                // 二阶 6 点 冰：回合结束对手 2 冻结
                (dice_effect::STAGE2, 6) => {
                    if !state.sides[opp].current_pet().fainted {
                        crate::engine::effect_context::apply_status_checked(
                            state,
                            opp,
                            StatusType::Freeze,
                            engine.rules().param_i32(729, 2),
                        );
                        state.add_log(format!("  [{}] 冰点数：{} 获得 {v0} 层冻结",
                            Self::TRAIT_NAME,
                            state.sides[opp].current_pet().spec.name,
                v0 = engine.rules().param_i32(729, 2)));
                        Self::emit_effect_event(state, &holder_id, &format!("回合结束对手+{}冻结", engine.rules().param_i32(729, 2)));
                    }
                }
                // 二阶 10 点 幽：回合结束双方在场精灵失去 2 能量
                (dice_effect::STAGE2, 10) => {
                    for side in 0..2 {
                        Self::turn_end_lose_energy(state, side, engine.rules().param_i32(422, 2));
                    }
                    state.add_log(format!("  [{}] 幽点数：双方在场精灵失去 {v0} 能量",
                        Self::TRAIT_NAME,
                v0 = engine.rules().param_i32(422, 2)));
                    Self::emit_effect_event(state, &holder_id, &format!("回合结束双方-{}能量", engine.rules().param_i32(422, 2)));
                }
                // 二阶 19 点 幻：回合结束敌方获得 2 层星陨印记
                (dice_effect::STAGE2, 19) => {
                    state.apply_mark(opp, MarkType::Meteor, engine.rules().param_i32(730, 2));
                    state.add_log(format!("  [{}] 幻点数：{} 获得 {v0} 层星陨印记",
                        Self::TRAIT_NAME,
                        state.sides[opp].player_name(),
                v0 = engine.rules().param_i32(730, 2)));
                    Self::emit_effect_event(state, &holder_id, &format!("回合结束敌方+{}星陨", engine.rules().param_i32(730, 2)));
                }
                // 二阶 20 点 大成功：自己回 20% 血 2 能量，对手扣 10% 血 1 能量
                (dice_effect::STAGE2, 20) => {
                    Self::turn_end_heal(state, engine, entry.holder_side, engine.rules().param_f64(117, 0.20), &entry);
                    Self::turn_end_gain_energy(state, entry.holder_side, engine.rules().param_i32(423, 2));
                    Self::turn_end_damage(state, opp, engine.rules().param_f64(118, 0.10), &entry);
                    Self::turn_end_lose_energy(state, opp, engine.rules().param_i32(502, 1));
                }
                _ => {}
            }
            // 阵亡处理（大失败/大成功的百分比伤害可致死）：对齐回合末侧步骤，
            // process_faints 暂停时记录恢复点（全局步骤无迭代语义 → 恢复点置
            // resume_step=2 且迭代到最后一位，恢复时跳过双方侧步骤；新精灵
            // skip_new_pet_to_end 对齐 ②③ 内暂停语义，防重复结算）。
            let fainted: Vec<usize> = (0..2)
                .filter(|&s| state.sides[s].current_pet().fainted)
                .collect();
            if !fainted.is_empty() {
                if engine.faint_handler.process_faints(state, &fainted) {
                    if state.pending_switch.is_some() {
                        state.turn_resume_step = 2;
                        state.turn_end_loop_iteration =
                            state.turn_end_trigger_count.saturating_sub(1);
                        if let Some(req) = state.pending_switch.as_mut() {
                            req.skip_new_pet_to_end = true;
                        }
                    }
                    return true;
                }
            }
        }
        false
    }

    /// 行动后骰子效果（由 skill_phase_resolver 在「自己使用技能后」广播点调用；
    /// 二阶 3 点 火 = 对手 +6 灼烧、7 点 毒 = 对手 +2 中毒）。
    ///
    /// 归属模型：状态类给对手；触发主体 = holder 每次行动
    /// （[TODO·ADR-303] 待实机验证）。账本条目才是激活判据（对手切人清除后
    /// 即便 holder 仍在场也不再触发）。
    pub fn apply_action_after_effects(state: &mut BattleState, actor_idx: usize) {
        let pet_idx = state.sides[actor_idx].current_idx;
        let Some(entry) = state
            .dice_effects
            .iter()
            .find(|e| e.holder_side == actor_idx && e.holder_pet_idx == pet_idx)
            .cloned()
        else {
            return;
        };
        if !dice_effect::is_action_after_effect(entry.stage, entry.roll) {
            return;
        }
        let opp = state.opponent_index(actor_idx);
        if state.sides[opp].current_pet().fainted {
            return;
        }
        let holder_id = state
            .sides
            .get(entry.holder_side)
            .and_then(|s| s.pets.get(entry.holder_pet_idx))
            .map(|p| p.spec.id.clone())
            .unwrap_or_default();
        match entry.roll {
            3 => {
                let count = state.rules_for_side(actor_idx).param_i32(915, 6);
                crate::engine::effect_context::apply_status_checked(
                    state,
                    opp,
                    StatusType::Burn,
                    count,
                );
                state.add_log(format!(
                    "  [{}] 火点数：{} 获得 {count} 层灼烧",
                    Self::TRAIT_NAME,
                    state.sides[opp].current_pet().spec.name
                ));
                Self::emit_effect_event(state, &holder_id, &format!("行动后对手+{count}灼烧"));
            }
            7 => {
                let count = state.rules_for_side(actor_idx).param_i32(916, 2);
                crate::engine::effect_context::apply_status_checked(
                    state,
                    opp,
                    StatusType::Poison,
                    count,
                );
                state.add_log(format!(
                    "  [{}] 毒点数：{} 获得 {count} 层中毒",
                    Self::TRAIT_NAME,
                    state.sides[opp].current_pet().spec.name
                ));
                Self::emit_effect_event(state, &holder_id, &format!("行动后对手+{count}中毒"));
            }
            _ => {}
        }
    }

    // ── 回合末应用助手（对齐回合末侧步骤的拦截链/事件纪律）──────────────

    /// 回合末回复（走 with_energy_and_heal_callback 拦截链，对齐光合治愈先例）。
    fn turn_end_heal(
        state: &mut BattleState,
        engine: &BattleEngine,
        side_idx: usize,
        ratio: f64,
        entry: &DiceFieldEffect,
    ) {
        if state.sides[side_idx].current_pet().fainted {
            return;
        }
        let amount = (state.sides[side_idx].current_pet().max_hp as f64 * ratio) as i32;
        if amount <= 0 {
            return;
        }
        let mut actual = 0;
        engine
            .ability_hooks
            .with_energy_and_heal_callback(state, side_idx, &mut |st| {
                actual = engine.heal_with_interception(st, side_idx, amount, false);
            });
        if actual > 0 {
            let pet = state.sides[side_idx].current_pet();
            state.add_log(format!(
                "  [{}] 点数 {}：{} 回复 {} HP（{}/{}）",
                Self::TRAIT_NAME,
                entry.roll,
                pet.spec.name,
                actual,
                pet.current_hp,
                pet.max_hp
            ));
            Self::emit_effect_event(state, &holder_id_of(state, entry), &format!("回合结束回复{}HP", actual));
        }
    }

    /// 回合末百分比伤害（直伤，不走属性克制；对齐回合末 tick 口径）。
    fn turn_end_damage(state: &mut BattleState, side_idx: usize, ratio: f64, entry: &DiceFieldEffect) {
        if state.sides[side_idx].current_pet().fainted {
            return;
        }
        let amount = (state.sides[side_idx].current_pet().max_hp as f64 * ratio) as i32;
        if amount <= 0 {
            return;
        }
        let actual = state.sides[side_idx].current_pet_mut().take_damage(amount);
        let pet = state.sides[side_idx].current_pet();
        state.add_log(format!(
            "  [{}] 点数 {}：{} 受到 {} HP 伤害（{}/{}）",
            Self::TRAIT_NAME,
            entry.roll,
            pet.spec.name,
            actual,
            pet.current_hp,
            pet.max_hp
        ));
        Self::emit_effect_event(state, &holder_id_of(state, entry), &format!("回合结束扣除{}HP", actual));
    }

    /// 回合末失去能量（下限 0，实际扣除量计入 total_energy_spent 对齐 lose_energy）。
    fn turn_end_lose_energy(state: &mut BattleState, side_idx: usize, amount: i32) {
        if state.sides[side_idx].current_pet().fainted {
            return;
        }
        let pet = state.sides[side_idx].current_pet_mut();
        let actual = pet.energy.min(amount.max(0));
        pet.energy -= actual;
        state.total_energy_spent += actual;
        if actual > 0 {
            let name = pet.spec.name.clone();
            let left = pet.energy;
            state.add_log(format!(
                "  [{}] {} 失去 {} 能量（剩 {}/{}）",
                Self::TRAIT_NAME,
                name,
                actual,
                left,
                state.sides[side_idx].current_pet().energy_cap
            ));
        }
    }

    /// 回合末回复能量（钳到 energy_cap，对齐 gain_energy）。
    fn turn_end_gain_energy(state: &mut BattleState, side_idx: usize, amount: i32) {
        if state.sides[side_idx].current_pet().fainted {
            return;
        }
        let (name, gained, left, cap) = {
            let pet = state.sides[side_idx].current_pet_mut();
            let before = pet.energy;
            pet.energy = (pet.energy + amount.max(0)).min(pet.energy_cap);
            (pet.spec.name.clone(), pet.energy - before, pet.energy, pet.energy_cap)
        };
        if gained > 0 {
            state.add_log(format!(
                "  [{}] {} 回复 {} 能量（{}/{}）",
                Self::TRAIT_NAME, name, gained, left, cap
            ));
        }
    }

    /// 效果应用事件（复用 TraitTriggered：pet_id = holder，brief = 应用描述）。
    fn emit_effect_event(state: &mut BattleState, holder_id: &str, brief: &str) {
        state.add_event(BattleEvent::TraitTriggered {
            pet_id: holder_id.to_string(),
            trait_name: Self::TRAIT_NAME.to_string(),
            effect_brief: brief.to_string(),
        });
    }
}

/// 账本条目对应的 holder 精灵 id（事件用；holder 不在场也照读 spec）。
fn holder_id_of(state: &BattleState, entry: &DiceFieldEffect) -> String {
    state
        .sides
        .get(entry.holder_side)
        .and_then(|s| s.pets.get(entry.holder_pet_idx))
        .map(|p| p.spec.id.clone())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BattleSide;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::pet_battle_state::PetBattleState;

    fn make_state(form_name: &str) -> BattleState {
        let spec = |name: &str| BattlePetSpec {
            id: name.to_string(),
            name: name.to_string(),
            types: vec!["poison".to_string()],
            level: 60,
            trait_name: Some("游戏的本质".to_string()),
            stats: PetStatsSpec {
                hp: 100,
                attack: 100,
                magic_attack: 100,
                defense: 100,
                magic_defense: 100,
                speed: 100,
            },
            ..Default::default()
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![PetBattleState::new(spec(form_name), 0, 100, 10, 10)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![PetBattleState::new(spec("靶子"), 1, 100, 10, 10)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            turn: 1,
            ..Default::default()
        }
    }

    #[test]
    fn entry_rolls_points_in_range() {
        let mut state = make_state("滴溜豚");
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            YouXiDeBenZhiTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Initial);
        }
        let points = state.sides[0].current_pet().trait_buffs.get(YouXiDeBenZhiTrait::POINTS_KEY).copied();
        let points = points.expect("入场应掷点");
        assert!((1..=6).contains(&points), "一阶点数应在 1~6：{points}");
    }

    #[test]
    fn stage2_form_rolls_up_to_20() {
        let mut state = make_state("滴廿豚");
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            YouXiDeBenZhiTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Active);
        }
        let points = state.sides[0].current_pet().trait_buffs.get(YouXiDeBenZhiTrait::POINTS_KEY).copied();
        let points = points.expect("入场应掷点");
        assert!((1..=20).contains(&points), "二阶点数应在 1~20：{points}");
    }

    #[test]
    fn roll_is_deterministic_for_same_entry() {
        // 同一状态重复入场（重掷）结果可复现（CORR-BATTLE-001 确定性要求）。
        let roll = |form: &'static str| {
            let mut state = make_state(form);
            let mut ctx = EngineContext::new_status(&mut state, 0);
            YouXiDeBenZhiTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Initial);
            state.sides[0].current_pet().trait_buffs[YouXiDeBenZhiTrait::POINTS_KEY]
        };
        assert_eq!(roll("滴溜豚"), roll("滴溜豚"));
    }

    #[test]
    fn turn_end_heal_field_wide_and_idempotent_per_turn() {
        // 一阶 1 点：双方在场各回 10%（100 血 → 回 10）
        let mut state = make_state("滴溜豚");
        state.upsert_dice_effect(DiceFieldEffect {
            holder_side: 0,
            holder_pet_idx: 0,
            roll: 1,
            stage: dice_effect::STAGE1,
        });
        state.sides[0].current_pet_mut().current_hp = 50;
        state.sides[1].current_pet_mut().current_hp = 50;
        let engine = BattleEngine::new(None, None, |_, _| 1.0);
        assert!(!YouXiDeBenZhiTrait::apply_turn_end_effects(&mut state, &engine));
        assert_eq!(state.sides[0].current_pet().current_hp, 60, "己方在场应回 10%");
        assert_eq!(state.sides[1].current_pet().current_hp, 60, "对方在场应回 10%");
        // 幂等闸：同回合重入不重复结算
        assert!(!YouXiDeBenZhiTrait::apply_turn_end_effects(&mut state, &engine));
        assert_eq!(state.sides[0].current_pet().current_hp, 60, "同回合不得重复回复");
    }

    #[test]
    fn turn_end_big_success_is_directional() {
        // 二阶 20 点大成功：自己回 20% +2 能量；对手扣 10% -1 能量
        let mut state = make_state("滴廿豚");
        state.upsert_dice_effect(DiceFieldEffect {
            holder_side: 0,
            holder_pet_idx: 0,
            roll: 20,
            stage: dice_effect::STAGE2,
        });
        state.sides[0].current_pet_mut().current_hp = 50;
        state.sides[1].current_pet_mut().current_hp = 100;
        state.sides[0].current_pet_mut().energy = 0;
        state.sides[1].current_pet_mut().energy = 5;
        let engine = BattleEngine::new(None, None, |_, _| 1.0);
        assert!(!YouXiDeBenZhiTrait::apply_turn_end_effects(&mut state, &engine));
        assert_eq!(state.sides[0].current_pet().current_hp, 70, "自己回 20%");
        assert_eq!(state.sides[0].current_pet().energy, 2, "自己 +2 能量");
        assert_eq!(state.sides[1].current_pet().current_hp, 90, "对手扣 10%");
        assert_eq!(state.sides[1].current_pet().energy, 4, "对手 -1 能量");
    }

    #[test]
    fn action_after_burn_targets_opponent_only() {
        // 二阶 3 点火：holder 行动后对手 +6 灼烧，自己不受
        let mut state = make_state("滴廿豚");
        state.upsert_dice_effect(DiceFieldEffect {
            holder_side: 0,
            holder_pet_idx: 0,
            roll: 3,
            stage: dice_effect::STAGE2,
        });
        YouXiDeBenZhiTrait::apply_action_after_effects(&mut state, 0);
        assert_eq!(
            state.sides[1].current_pet().status_stacks(StatusType::Burn),
            6,
            "对手应得 6 层灼烧"
        );
        assert_eq!(
            state.sides[0].current_pet().status_stacks(StatusType::Burn),
            0,
            "自己不得灼烧"
        );
        // 非 holder 行动不触发
        let mut state2 = make_state("滴廿豚");
        state2.upsert_dice_effect(DiceFieldEffect {
            holder_side: 0,
            holder_pet_idx: 0,
            roll: 3,
            stage: dice_effect::STAGE2,
        });
        YouXiDeBenZhiTrait::apply_action_after_effects(&mut state2, 1);
        assert_eq!(state2.sides[0].current_pet().status_stacks(StatusType::Burn), 0);
        assert_eq!(state2.sides[1].current_pet().status_stacks(StatusType::Burn), 0);
    }

    #[test]
    fn action_after_requires_active_ledger_entry() {
        // 对手切人清除账本后，holder 行动不再触发（激活判据 = 账本而非点数存储）
        let mut state = make_state("滴廿豚");
        state.upsert_dice_effect(DiceFieldEffect {
            holder_side: 0,
            holder_pet_idx: 0,
            roll: 3,
            stage: dice_effect::STAGE2,
        });
        assert_eq!(state.clear_dice_effects_on_opponent_switch(1), 1, "对手(方1)切人应清 holder(方0) 条目");
        YouXiDeBenZhiTrait::apply_action_after_effects(&mut state, 0);
        assert_eq!(state.sides[1].current_pet().status_stacks(StatusType::Burn), 0);
    }
}
