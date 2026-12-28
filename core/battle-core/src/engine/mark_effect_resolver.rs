use crate::models::battle_event::BattleEvent;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::team_mark::MarkType;

/// 印记效果解析器。
///
/// 负责处理队伍印记（正面/负面）的各种效果（对齐 Dart MarkEffectResolver）：
/// - 蓄势印记(charge)：攻击技能威力 +30%/层，攻击技能能耗 +1/层
/// - 风起印记(wind)：先手攻击时威力 +20%/层
/// - 蓄电印记(electric)：攻击技能迸发威力 +10/层（入场当回合）
/// - 攻击印记(attack)：全技能威力 +10%/层
/// - 减速印记(slow)：速度 -10/层
/// - 湿润印记(wet)：全技能能耗 -1/层
/// - 龙噬印记(dragon)：3 费技能后双攻增益（+4 层，含萌芽加成）
/// - 萌芽印记(sprout)：获得正面能力等级增益时额外 +层数
/// - 棘刺印记(thorn)/降灵印记(spirit)/蓄电印记(electric)：入场结算
///   （[Self::apply_switch_in_marks]，仅普通换人与分离式脱离返场）
/// - 暗涌印记(darkSurge)：离场结算（[Self::apply_dark_surge_on_switch_out]，
///   印记常驻不消耗）
/// - 引电(electricInduction，非印记的独立负面效果)：2 层立即爆发
///   （[Self::apply_induction_burst_if_due]）
pub struct MarkEffectResolver;

impl MarkEffectResolver {
    /// 计算技能威力修正（百分比增量 + 固定值增量）。
    ///
    /// 返回 `(power_percent_delta, power_flat_delta)`：
    /// - power_percent_delta：威力百分比增量（如 0.3 = +30%），累加到 powerPercentDelta 通道
    /// - power_flat_delta：威力固定值增量（如 10 = +10），累加到 traitFixedPowerDelta 通道
    ///
    /// [is_first]：是否先手（true=本回合先手方）
    pub fn get_skill_power_modifiers(
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
        is_first: bool,
    ) -> (f64, i32) {
        let source = state.sides[side_idx].pets.get(state.sides[side_idx].current_idx)
            .and_then(|pet| pet.parameter_source.clone());
        static ORIGINAL: crate::balance::BattleRules = crate::balance::BattleRules::UPSTREAM;
        let parameters = source.as_deref().unwrap_or(&ORIGINAL);
        let mut power_percent_delta = 0.0;
        let mut power_flat_delta = 0;

        let is_attack_skill = !skill.is_defense() && !skill.is_status();

        // 蓄势印记：攻击技能威力 +30%/层
        let charge_stacks = state.sides[side_idx].stacks_of(MarkType::Charge);
        if charge_stacks > 0 && is_attack_skill {
            power_percent_delta += parameters.param_f64(249, 0.3) * charge_stacks as f64;
        }

        // 风起印记：先手攻击时威力 +20%/层
        let wind_stacks = state.sides[side_idx].stacks_of(MarkType::Wind);
        if wind_stacks > 0 && is_first && is_attack_skill {
            power_percent_delta += parameters.param_f64(251, 0.2) * wind_stacks as f64;
        }

        // 蓄电印记：攻击技能迸发威力 +10/层（仅精灵入场当回合）
        let electric_stacks = state.sides[side_idx].stacks_of(MarkType::Electric);
        if electric_stacks > 0 && is_attack_skill {
            let entry_turn = state.sides[side_idx]
                .current_pet()
                .trait_buffs
                .get("_electricMarkEntryTurn")
                .copied();
            if entry_turn == Some(state.turn) {
                power_flat_delta += parameters.param_i32(854, 10) * electric_stacks;
            }
        }

        // 攻击印记：全技能威力 +10%/层
        let attack_stacks = state.sides[side_idx].stacks_of(MarkType::Attack);
        if attack_stacks > 0 {
            power_percent_delta += parameters.param_f64(252, 0.1) * attack_stacks as f64;
        }

        (power_percent_delta, power_flat_delta)
    }

    /// 计算技能能耗修正（印记层，非乘区通道）。
    ///
    /// - 蓄势印记：攻击技能能耗 +1/层（官方文本「全攻击技能威力+30%，且能耗+1」，
    ///   与 Dart 同为攻击技门槛、乘区外通道）
    /// - （湿润印记的能耗 -1/层属**乘区通道**：对齐 Dart costChange −wetStacks，
    ///   在 skill_phase_resolver 能耗块内直接结算，不经本方法）
    pub fn get_skill_cost_delta(state: &BattleState, side_idx: usize, skill: &BattleSkillSpec) -> i32 {
        let is_attack_skill = !skill.is_defense() && !skill.is_status();
        let mut delta = 0;
        let charge_stacks = state.sides[side_idx].stacks_of(MarkType::Charge);
        if charge_stacks > 0 && is_attack_skill {
            delta += charge_stacks;
        }
        delta
    }

    /// 获取印记对速度的修正量（减速印记 速度-10/层）。
    pub fn get_speed_delta(state: &BattleState, side_idx: usize) -> i32 {
        let source = state.sides[side_idx].pets.get(state.sides[side_idx].current_idx)
            .and_then(|pet| pet.parameter_source.clone());
        static ORIGINAL: crate::balance::BattleRules = crate::balance::BattleRules::UPSTREAM;
        let parameters = source.as_deref().unwrap_or(&ORIGINAL);
        let slow_stacks = state.sides[side_idx].stacks_of(MarkType::Slow);
        -parameters.param_i32(855, 10) * slow_stacks
    }

    /// 应用龙噬印记的增益效果（3费技能后施加 4 层物攻 + 4 层魔攻增益，
    /// 每层 +10% ⇒ 双攻 +40%；Bwiki 现行文本「获得双攻+40%」2026-09-24 逐字
    /// 核实，静态 DESC_NOTE_CONF 的 +30% 为滞后版本）。
    /// 萌芽印记加成叠加其上（对齐 Dart：萌芽层数加到固定层数上）。
    pub fn apply_dragon_mark_buff(state: &mut BattleState, side_idx: usize) {
        let source = state.sides[side_idx].pets.get(state.sides[side_idx].current_idx)
            .and_then(|pet| pet.parameter_source.clone());
        static ORIGINAL: crate::balance::BattleRules = crate::balance::BattleRules::UPSTREAM;
        let parameters = source.as_deref().unwrap_or(&ORIGINAL);
        use crate::models::buff::{BuffEntry, BuffKey, BuffType, BuffPolarity};
        let sprout_bonus = state.sides[side_idx].stacks_of(MarkType::Sprout);
        let stacks_each = parameters.param_i32(853, 4) + sprout_bonus;
        let pet = &mut state.sides[side_idx].current_pet_mut();
        let atk_key = BuffKey::Typed {
            buff_type: BuffType::Attack,
            halved: false,
            source: None,
            from_trait: false,
        };
        let matk_key = BuffKey::Typed {
            buff_type: BuffType::MagicAttack,
            halved: false,
            source: None,
            from_trait: false,
        };
        let existing_atk = pet.buffs.get(&atk_key).map(|e| e.stacks).unwrap_or(0);
        let existing_matk = pet.buffs.get(&matk_key).map(|e| e.stacks).unwrap_or(0);
        pet.buffs.insert(
            atk_key,
            BuffEntry {
                stacks: existing_atk + stacks_each,
                polarity: BuffPolarity::Positive,
                parasite_source: None,
                duration: None,
            },
        );
        pet.buffs.insert(
            matk_key,
            BuffEntry {
                stacks: existing_matk + stacks_each,
                polarity: BuffPolarity::Positive,
                parasite_source: None,
                duration: None,
            },
        );
        if sprout_bonus > 0 {
            state.add_log(format!(
                "    [萌芽印记] 龙噬增益额外 +{sprout_bonus} 层（双攻各 +{stacks_each} 层）"
            ));
        }
    }

    /// 引电爆发检测（CORR-BATTLE-012 接线，对齐 Dart `_triggerInductionBurst`；
    /// 语义口径 = 用户 2026-07-25 确认）：层数 ≥2 即消耗 2 层并对持有方当前
    /// 精灵造成 25% maxHp 电系伤害（固定值直扣，不走减伤/克制）；电系精灵
    /// 免疫伤害但仍累积/消耗；循环检测支持一次施加多层连爆（4 层 → 2 次）。
    /// 爆发可能致死（take_damage 置 fainted），由调用方所在阶段的标准阵亡
    /// 结算接管。事件口径与 Dart 一致：仅日志，不另发事件。
    pub fn apply_induction_burst_if_due(state: &mut BattleState, side_idx: usize) {
        let source = state.sides[side_idx].pets.get(state.sides[side_idx].current_idx)
            .and_then(|pet| pet.parameter_source.clone());
        static ORIGINAL: crate::balance::BattleRules = crate::balance::BattleRules::UPSTREAM;
        let parameters = source.as_deref().unwrap_or(&ORIGINAL);
        loop {
            let stacks = state.sides[side_idx].stacks_of(MarkType::ElectricInduction);
            if stacks < parameters.param_i32(859, 2) || state.sides[side_idx].current_pet().fainted {
                break;
            }
            state.sides[side_idx].reduce_mark(MarkType::ElectricInduction, parameters.param_i32(859, 2));
            let remaining = state.sides[side_idx].stacks_of(MarkType::ElectricInduction);
            let is_electric = state.sides[side_idx]
                .current_pet()
                .spec
                .types
                .iter()
                .any(|t| t == "electric");
            if is_electric {
                let name = state.sides[side_idx].current_pet().spec.name.clone();
                state.add_log(format!("    [引电爆发] {name} 为电系精灵，免疫伤害（消耗{v0}层引电，剩余 {remaining} 层）",
                v0 = parameters.param_i32(859, 2)));
                continue;
            }
            let (name, max_hp) = {
                let pet = state.sides[side_idx].current_pet();
                (pet.spec.name.clone(), pet.max_hp)
            };
            let damage = ((max_hp as f64) * parameters.param_f64(255, 0.25)).floor() as i32;
            let actual = state.sides[side_idx].current_pet_mut().take_damage(damage);
            state.add_event(BattleEvent::StatusTick {
                pet_id: state.sides[side_idx].current_pet().spec.id.clone(),
                status_type: "electric_induction".into(), damage: actual,
            });
            state.add_log(format!("    [引电爆发] {name} 受到 {actual} 点电系伤害（{v0}% maxHp={max_hp}，消耗{v1}层引电，剩余 {remaining} 层）",
                v0 = ((parameters.param_f64(255, 0.25)) * 100.0).round() as i64,
                v1 = parameters.param_i32(859, 2)));
            if state.sides[side_idx].current_pet().fainted {
                let name = state.sides[side_idx].current_pet().spec.name.clone();
                state.add_log(format!("    [引电爆发] {name} 力竭"));
                break;
            }
        }
    }

    /// 入场印记结算（CORR-BATTLE-012 接线，对齐 Dart `applySwitchInMarks`）。
    ///
    /// 触发面（与 Dart 一致）：普通换人 + 分离式脱离返场（过载回路/集中/踏雷）；
    /// **阵亡换人/强制换人不触发**。包含：
    /// - 棘刺印记(thorn)：入场精灵 -6%×层数 maxHp（直接扣血，不走减伤，可致死）
    /// - 降灵印记(spirit)：入场精灵 -层数 点能量（最低归 0）
    /// - 蓄电印记(electric)：记录入场回合号（迸发威力+10/层的当回合判定）
    ///
    /// 返回 `true` = 棘刺入场伤害致死（由调用方的标准阵亡结算接管）。
    pub fn apply_switch_in_marks(state: &mut BattleState, side_idx: usize) -> bool {
        let source = state.sides[side_idx].pets.get(state.sides[side_idx].current_idx)
            .and_then(|pet| pet.parameter_source.clone());
        static ORIGINAL: crate::balance::BattleRules = crate::balance::BattleRules::UPSTREAM;
        let parameters = source.as_deref().unwrap_or(&ORIGINAL);
        let thorn_stacks = state.sides[side_idx].stacks_of(MarkType::Thorn);
        if thorn_stacks > 0 {
            let (name, pet_id, max_hp) = {
                let pet = state.sides[side_idx].current_pet();
                (pet.spec.name.clone(), pet.spec.id.clone(), pet.max_hp)
            };
            let damage = ((max_hp as f64) * parameters.param_f64(250, 0.06) * thorn_stacks as f64).floor() as i32;
            let actual = state.sides[side_idx].current_pet_mut().take_damage(damage);
            let (hp_now, max_hp) = {
                let pet = state.sides[side_idx].current_pet();
                (pet.current_hp, pet.max_hp)
            };
            state.add_log(format!(
                "  {name} 棘刺印记 -{actual} HP (印记:{thorn_stacks}层, HP:{hp_now}/{max_hp})"
            ));
            state.add_event(BattleEvent::StatusTick {
                pet_id,
                status_type: "thorn".to_string(),
                damage: actual,
            });
            if state.sides[side_idx].current_pet().fainted {
                state.add_log(format!("  {name} 因棘刺印记入场伤害阵亡"));
                return true;
            }
        }

        let spirit_stacks = state.sides[side_idx].stacks_of(MarkType::Spirit);
        if spirit_stacks > 0 {
            let pet = state.sides[side_idx].current_pet_mut();
            let before = pet.energy;
            pet.lose_energy(spirit_stacks);
            let actual_loss = before - pet.energy;
            if actual_loss > 0 {
                let name = pet.spec.name.clone();
                let energy = pet.energy;
                let pet_id = pet.spec.id.clone();
                state.add_event(BattleEvent::SettlementEnergy {
                    pet_id, source: "spirit".into(), amount: -actual_loss,
                });
                state.add_log(format!(
                    "  {name} 降灵印记 -{actual_loss} 能量 (印记:{spirit_stacks}层, 能量:{energy})"
                ));
            }
        }

        let electric_stacks = state.sides[side_idx].stacks_of(MarkType::Electric);
        if electric_stacks > 0 {
            let turn = state.turn;
            state.sides[side_idx]
                .current_pet_mut()
                .trait_buffs
                .insert("_electricMarkEntryTurn".to_string(), turn);
        }

        false
    }

    /// 暗涌印记离场效果（CORR-BATTLE-012 接线，ADR-571 D31 修正随机结构）：
    /// 持有方精灵离场时（主动换人 / 存活强制换人），每 1 层让更换入场的精灵
    /// 获得 5 层随机属性减益——**每层印记的 5 层各自在 5 项属性（物攻/魔攻/
    /// 物防/魔防/速度）中独立随机抽 1 项，可重复累加**（不对 Power 抽取，也
    /// 不是「6 选 5 不重复」）；实测 317345 T6/T18/T25、577157 等语料。
    /// 回放若带协议观测结果（`_obs_roll_*` 带符号层数）则精确消费观测值并
    /// 移除键；缺失才回退确定性伪随机（ADR-058 禁止墙钟/线程随机）。
    /// 印记常驻不消耗，每次离场都按当前层数触发。
    pub fn apply_dark_surge_on_switch_out(
        state: &mut BattleState,
        side_idx: usize,
        new_pet_idx: usize,
    ) {
        let source = state.sides[side_idx].pets.get(state.sides[side_idx].current_idx)
            .and_then(|pet| pet.parameter_source.clone());
        static ORIGINAL: crate::balance::BattleRules = crate::balance::BattleRules::UPSTREAM;
        let parameters = source.as_deref().unwrap_or(&ORIGINAL);
        use crate::engine::pseudo_random::pick_index;
        use crate::models::buff::{BuffEntry, BuffKey, BuffPolarity, BuffType};
        let stacks = state.sides[side_idx].stacks_of(MarkType::DarkSurge);
        if stacks <= 0 {
            return;
        }
        if state.sides[side_idx].pets[new_pet_idx].fainted {
            let name = state.sides[side_idx].pets[new_pet_idx].spec.name.clone();
            state.add_log(format!(
                "  [暗涌印记] {name} 已阵亡，跳过减益（{stacks} 层暗涌印记保留）"
            ));
            return;
        }
        const ATTRS: [(&str, BuffType); 5] = [
            ("attack", BuffType::Attack),
            ("magicAttack", BuffType::MagicAttack),
            ("defense", BuffType::Defense),
            ("magicDefense", BuffType::MagicDefense),
            ("speed", BuffType::Speed),
        ];
        // 协议观测覆盖：按目标精灵身上的 `_obs_roll_*` 精确施加带符号层数。
        let mut observed: Vec<(BuffType, i32)> = Vec::new();
        {
            let pet = &mut state.sides[side_idx].pets[new_pet_idx];
            for (attr, stage) in ATTRS {
                let key = format!(
                    "{}{}",
                    crate::protocol_effects::OBS_RANDOM_STAT_ROLL_PREFIX,
                    attr
                );
                if let Some(delta) = pet.trait_buffs.remove(&key) {
                    if delta != 0 {
                        observed.push((stage, delta));
                    }
                }
            }
        }
        if !observed.is_empty() {
            let pet = &mut state.sides[side_idx].pets[new_pet_idx];
            for (stage, delta) in &observed {
                let key = BuffKey::Typed {
                    buff_type: *stage,
                    halved: false,
                    source: None,
                    from_trait: false,
                };
                let existing = pet.buffs.get(&key).map(|e| e.stacks).unwrap_or(0);
                let new_stacks = existing + *delta;
                if new_stacks == 0 {
                    pet.buffs.remove(&key);
                } else {
                    pet.buffs.insert(
                        key,
                        BuffEntry {
                            stacks: new_stacks,
                            polarity: if new_stacks > 0 {
                                BuffPolarity::Positive
                            } else {
                                BuffPolarity::Negative
                            },
                            parasite_source: None,
                            duration: None,
                        },
                    );
                }
            }
            let total: i32 = observed.iter().map(|(_, d)| d.abs()).sum();
            let name = state.sides[side_idx].pets[new_pet_idx].spec.name.clone();
            state.add_log(format!(
                "  [暗涌印记] {name} 入场时受到 {stacks} 层暗涌印记影响，获得 {total} 层随机属性减益（印记保留）"
            ));
            return;
        }
        let mut applied = 0i64;
        for round in 0..stacks {
            for i in 0..(parameters.param_i32(849, 5) as usize) {
                let salt = 0xDA12_0001_u64
                    ^ ((state.turn as u64) << 16)
                    ^ ((round as u64) << 8)
                    ^ (i as u64);
                let idx = pick_index(state, salt, 5) as usize;
                let stage = ATTRS[idx].1;
                let pet = &mut state.sides[side_idx].pets[new_pet_idx];
                let key = BuffKey::Typed {
                    buff_type: stage,
                    halved: false,
                    source: None,
                    from_trait: false,
                };
                let existing = pet.buffs.get(&key).map(|e| e.stacks).unwrap_or(0);
                let new_stacks = existing.saturating_sub(parameters.param_i32(848, 1));
                if new_stacks == 0 {
                    pet.buffs.remove(&key);
                } else {
                    pet.buffs.insert(
                        key,
                        BuffEntry {
                            stacks: new_stacks,
                            polarity: if new_stacks > 0 { BuffPolarity::Positive } else { BuffPolarity::Negative },
                            parasite_source: None,
                            duration: None,
                        },
                    );
                }
                applied += i64::from(existing) - i64::from(new_stacks);
            }
        }
        let name = state.sides[side_idx].pets[new_pet_idx].spec.name.clone();
        state.add_log(format!(
            "  [暗涌印记] {name} 入场时受到 {stacks} 层暗涌印记影响，获得 {applied} 层随机属性减益（印记保留）"
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::buff::{BuffKey, BuffType};
    use crate::models::pet_battle_state::PetBattleState;
    use crate::models::team_mark::TeamMark;

    /// 构造测试状态：双方各 1 只 100 HP / 10 能量精灵，types 可指定。
    fn make_state(types: [&str; 2]) -> BattleState {
        let mut sides = Vec::with_capacity(2);
        for side_idx in 0..2 {
            let spec = BattlePetSpec {
                id: format!("pet_{}", side_idx),
                name: format!("测试精灵{}", side_idx),
                types: vec![types[side_idx].to_string()],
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
                max_hp: 100,
                current_hp: 100,
                energy: 10,
                energy_cap: 10,
                ..Default::default()
            };
            sides.push(crate::models::battle_state::BattleSide {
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

    fn attack_skill() -> BattleSkillSpec {
        BattleSkillSpec {
            id: "s".to_string(),
            name: "撞击".to_string(),
            power: 40,
            r#type: "normal".to_string(),
            category: "physical".to_string(),
            energy_cost: 2,
            ..Default::default()
        }
    }

    fn status_skill() -> BattleSkillSpec {
        let mut s = attack_skill();
        s.category = "status".to_string();
        s
    }

    fn set_marks(state: &mut BattleState, side_idx: usize, mark_type: MarkType, stacks: i32) {
        state.sides[side_idx].clear_all_marks();
        state.sides[side_idx].add_mark(mark_type, stacks);
    }

    fn buff_stacks(pet: &PetBattleState, buff_type: BuffType) -> i32 {
        pet.buffs
            .get(&BuffKey::Typed {
                buff_type,
                halved: false,
                source: None,
                from_trait: false,
            })
            .map(|e| e.stacks)
            .unwrap_or(0)
    }

    // ── 引电爆发 ──

    #[test]
    fn induction_two_stacks_burst_25_percent_and_consume() {
        let mut state = make_state(["normal", "normal"]);
        set_marks(&mut state, 1, MarkType::ElectricInduction, 2);
        MarkEffectResolver::apply_induction_burst_if_due(&mut state, 1);
        let pet = state.sides[1].current_pet();
        assert_eq!(pet.current_hp, 75, "25% maxHp 电系伤害");
        assert_eq!(state.sides[1].stacks_of(MarkType::ElectricInduction), 0, "消耗 2 层");
        assert!(!pet.fainted);
    }

    #[test]
    fn induction_four_stacks_double_burst() {
        let mut state = make_state(["normal", "normal"]);
        set_marks(&mut state, 1, MarkType::ElectricInduction, 4);
        MarkEffectResolver::apply_induction_burst_if_due(&mut state, 1);
        let pet = state.sides[1].current_pet();
        assert_eq!(pet.current_hp, 50, "连续爆发 2 次 = -50%");
        assert_eq!(state.sides[1].stacks_of(MarkType::ElectricInduction), 0);
    }

    #[test]
    fn induction_electric_immune_damage_but_stacks_consumed() {
        let mut state = make_state(["electric", "normal"]);
        set_marks(&mut state, 0, MarkType::ElectricInduction, 3);
        MarkEffectResolver::apply_induction_burst_if_due(&mut state, 0);
        let pet = state.sides[0].current_pet();
        assert_eq!(pet.current_hp, 100, "电系免疫爆发伤害");
        assert_eq!(state.sides[0].stacks_of(MarkType::ElectricInduction), 1, "3 层仍消耗 2 层");
    }

    #[test]
    fn induction_below_two_stacks_no_burst() {
        let mut state = make_state(["normal", "normal"]);
        set_marks(&mut state, 1, MarkType::ElectricInduction, 1);
        MarkEffectResolver::apply_induction_burst_if_due(&mut state, 1);
        assert_eq!(state.sides[1].current_pet().current_hp, 100);
        assert_eq!(state.sides[1].stacks_of(MarkType::ElectricInduction), 1);
    }

    // ── 入场印记 ──

    #[test]
    fn switch_in_thorn_damages_6_percent_per_stack() {
        let mut state = make_state(["normal", "normal"]);
        set_marks(&mut state, 1, MarkType::Thorn, 2);
        let fainted = MarkEffectResolver::apply_switch_in_marks(&mut state, 1);
        assert!(!fainted);
        assert_eq!(state.sides[1].current_pet().current_hp, 88, "入场 -6%×2 层");
    }

    #[test]
    fn switch_in_thorn_can_kill() {
        let mut state = make_state(["normal", "normal"]);
        set_marks(&mut state, 1, MarkType::Thorn, 2);
        state.sides[1].current_pet_mut().current_hp = 10;
        let fainted = MarkEffectResolver::apply_switch_in_marks(&mut state, 1);
        assert!(fainted, "12 点入场伤害 > 10 HP，棘刺可致死");
        assert!(state.sides[1].current_pet().fainted);
    }

    #[test]
    fn switch_in_spirit_drains_energy() {
        let mut state = make_state(["normal", "normal"]);
        set_marks(&mut state, 1, MarkType::Spirit, 3);
        MarkEffectResolver::apply_switch_in_marks(&mut state, 1);
        assert_eq!(state.sides[1].current_pet().energy, 7, "入场 -层数×1 能量");
    }

    #[test]
    fn switch_in_electric_records_entry_turn() {
        let mut state = make_state(["normal", "normal"]);
        set_marks(&mut state, 1, MarkType::Electric, 2);
        MarkEffectResolver::apply_switch_in_marks(&mut state, 1);
        let pet = state.sides[1].current_pet();
        assert_eq!(
            pet.trait_buffs.get("_electricMarkEntryTurn"),
            Some(&state.turn),
            "蓄电入场回合号已记录（迸发威力+10/层的当回合判定）"
        );
    }

    // ── 暗涌印记 ──

    #[test]
    fn dark_surge_applies_five_debuffs_per_stack_and_retains_mark() {
        let mut state = make_state(["normal", "normal"]);
        set_marks(&mut state, 0, MarkType::DarkSurge, 1);
        // 模拟换人：new_pet_idx 指向入场精灵（本测试中同一只）
        MarkEffectResolver::apply_dark_surge_on_switch_out(&mut state, 0, 0);
        let pet = state.sides[0].current_pet();
        let total: i32 = [BuffType::Attack, BuffType::MagicAttack, BuffType::Defense,
            BuffType::MagicDefense, BuffType::Speed]
            .iter()
            .map(|t| buff_stacks(pet, *t).min(0))
            .sum();
        assert_eq!(total, -5, "1 层印记 = 5 次独立 5 选 1 随机减益（可重复）");
        assert_eq!(buff_stacks(pet, BuffType::Power), 0, "随机池仅 5 项，不含 Power");
        assert_eq!(state.sides[0].stacks_of(MarkType::DarkSurge), 1, "印记常驻不消耗");
    }

    #[test]
    fn dark_surge_two_stacks_total_ten_debuffs() {
        let mut state = make_state(["normal", "normal"]);
        set_marks(&mut state, 0, MarkType::DarkSurge, 2);
        MarkEffectResolver::apply_dark_surge_on_switch_out(&mut state, 0, 0);
        let pet = state.sides[0].current_pet();
        let total: i32 = [BuffType::Attack, BuffType::MagicAttack, BuffType::Defense,
            BuffType::MagicDefense, BuffType::Speed, BuffType::Power]
            .iter()
            .map(|t| buff_stacks(pet, *t).min(0))
            .sum();
        assert_eq!(total, -10, "2 层 = 2×5 次独立随机共 10 层减益");
        assert_eq!(buff_stacks(pet, BuffType::Power), 0, "随机池仅 5 项，不含 Power");
    }

    #[test]
    fn dark_surge_consumes_observed_roll_override() {
        let mut state = make_state(["normal", "normal"]);
        set_marks(&mut state, 0, MarkType::DarkSurge, 2);
        // 协议观测：317345 T18 例 {matk -4, def -2, mdef -1, speed -3}。
        {
            let pet = state.sides[0].pets.get_mut(0).unwrap();
            let prefix = crate::protocol_effects::OBS_RANDOM_STAT_ROLL_PREFIX;
            for (attr, v) in [
                ("magicAttack", -4),
                ("defense", -2),
                ("magicDefense", -1),
                ("speed", -3),
            ] {
                pet.trait_buffs.insert(format!("{prefix}{attr}"), v);
            }
        }
        MarkEffectResolver::apply_dark_surge_on_switch_out(&mut state, 0, 0);
        let pet = state.sides[0].current_pet();
        assert_eq!(buff_stacks(pet, BuffType::MagicAttack), -4);
        assert_eq!(buff_stacks(pet, BuffType::Defense), -2);
        assert_eq!(buff_stacks(pet, BuffType::MagicDefense), -1);
        assert_eq!(buff_stacks(pet, BuffType::Speed), -3);
        assert_eq!(buff_stacks(pet, BuffType::Attack), 0);
        assert!(pet.trait_buffs.keys().all(|k| !k.starts_with(
            crate::protocol_effects::OBS_RANDOM_STAT_ROLL_PREFIX
        )), "观测键消费后移除");
    }

    // ── 能耗修正 ──

    // 湿润印记（乘区通道）的能耗断言在 tests/skill_cost_override.rs
    // （wet_reduces_skill_cost_via_cost_change），需完整回合执行。

    #[test]
    fn cost_delta_charge_plus_one_attack_only() {
        let mut state = make_state(["normal", "normal"]);
        set_marks(&mut state, 0, MarkType::Charge, 1);
        assert_eq!(
            MarkEffectResolver::get_skill_cost_delta(&state, 0, &attack_skill()), 1,
            "蓄势攻击技能能耗 +1/层"
        );
        assert_eq!(
            MarkEffectResolver::get_skill_cost_delta(&state, 0, &status_skill()), 0,
            "蓄势能耗+1 仅攻击技能"
        );
    }

    #[test]
    fn cost_delta_wet_and_charge_combine() {
        // 湿润（乘区通道）+ 蓄势（非乘区）合计断言随 wet 集成测试覆盖；
        // 此处仅锚定蓄势攻击技门槛不变。
        let mut state = make_state(["normal", "normal"]);
        state.sides[0].pos_mark = Some(TeamMark { r#type: MarkType::Charge, stacks: 1 });
        assert_eq!(
            MarkEffectResolver::get_skill_cost_delta(&state, 0, &attack_skill()), 1,
        );
        assert_eq!(
            MarkEffectResolver::get_skill_cost_delta(&state, 0, &status_skill()), 0,
        );
    }

    // ── 龙噬 + 萌芽 ──

    #[test]
    fn dragon_buff_four_layers_plus_sprout_bonus() {
        let mut state = make_state(["normal", "normal"]);
        set_marks(&mut state, 0, MarkType::Dragon, 1);
        MarkEffectResolver::apply_dragon_mark_buff(&mut state, 0);
        let pet = state.sides[0].current_pet();
        assert_eq!(buff_stacks(pet, BuffType::Attack), 4);
        assert_eq!(buff_stacks(pet, BuffType::MagicAttack), 4);

        set_marks(&mut state, 0, MarkType::Sprout, 2);
        MarkEffectResolver::apply_dragon_mark_buff(&mut state, 0);
        let pet = state.sides[0].current_pet();
        assert_eq!(buff_stacks(pet, BuffType::Attack), 4 + 4 + 2, "萌芽加成叠加其上");
    }
}
