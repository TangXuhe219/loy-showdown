use crate::models::battle_event::BattleEvent;
use crate::models::battle_state::BattleState;

use super::battle_engine::BattleEngine;

/// 回合前阶段解析器（1.5 + 1.6 + 1.7 + 1.8 + 1.9）。
///
/// 负责：
/// - 1.5 复活扫描
/// - 1.6 回合开始变形
/// - 1.7 传动前特性
/// - 1.8 传动（含 onAfterTransmission）
/// - 1.9 伤害预计算 + 回合开始特性
pub struct PreTurnPhaseResolver;

impl PreTurnPhaseResolver {
    /// 执行回合前准备阶段。
    ///
    /// 返回 true 表示"停止当前阶段处理"——可能是真正分胜负，也可能是
    /// 阵亡暂停（pending_switch 已设，调用方检查
    /// [crate::engine::battle_engine::BattleEngine::is_paused] 区分）。
    ///
    /// [skip_turn_start]：暂停-恢复模式（executePreAction 的 isPreTurnResuming）。
    /// 为 true 时整体跳过（1.5~1.9 均已在暂停前执行，且 1.9 回合开始特性
    /// 不应重复触发——对齐 Dart `PreTurnPhaseResolver.resolve(skipTurnStart)`）。
    ///
    /// 已知边界（对齐 Dart）：双方同时阵亡时，faint_order 第二方的阵亡在本
    /// 回合不再处理（其生命格扣减/换人推迟到下一回合 1.5/1.9 的 process_faints
    /// 再次进入时完成），期间该方当前精灵保持 fainted，各阶段跳过检查兜底。
    pub fn resolve(state: &mut BattleState, engine: &BattleEngine, skip_turn_start: bool) -> bool {
        // 恢复模式：跳过已执行的阶段
        if skip_turn_start {
            return false;
        }

        // 开局回合前传动已执行（用户 2026-11-11「第 1 回合选技能前就应有传动阶段」）：
        // 本回合只补跑其余阶段、**跳过两段传动**并复位标记（只跳一次，防双传）。
        if state.opening_transmission_applied {
            state.opening_transmission_applied = false;
            Self::phase_revive_checks(state, engine);
            Self::phase_skill_morphs(state, engine);
            if Self::phase_turn_start_abilities(state, engine) {
                return true;
            }
            return false;
        }

        Self::phase_revive_checks(state, engine);
        Self::phase_skill_morphs(state, engine);
        Self::phase_pre_transmission(state, engine);
        Self::phase_transmission(state, engine);
        if Self::phase_turn_start_abilities(state, engine) {
            return true;
        }
        false
    }

    /// **开局回合前传动**（2026-11-11 用户口径）：第 1 回合选技能前执行一次 1.7+1.8。
    ///
    /// 由 `battle_session::start`（wasm/FFI）在会话建立后调用；置位
    /// `opening_transmission_applied` 让第 1 次 `execute_pre_action` 跳过两段传动（防双传）。
    /// 直接构造状态的路径（测试/self-play）不调用本方法，行为不变。
    pub fn apply_opening_transmission(state: &mut BattleState, engine: &BattleEngine) {
        Self::phase_pre_transmission(state, engine);
        Self::phase_transmission(state, engine);
        state.opening_transmission_applied = true;
    }

    /// 1.5 复活扫描。
    ///
    /// 遍历双方阵亡精灵，查询特性是否满足复活条件。
    fn phase_revive_checks(state: &mut BattleState, engine: &BattleEngine) {
        state.set_phase("1.5", "1.5 复活扫描");

        for side_idx in 0..2 {
            for i in 0..state.sides[side_idx].pets.len() {
                let fainted = state.sides[side_idx].pets[i].fainted;
                if !fainted {
                    continue;
                }
                // 查询特性是否提供复活能力（使用不可变引用）
                // ADR-042：无自身特性复活时，检查同侧「正模标本」（未完虫，队伍级
                // 无论死活/在场，源=一号位优先）——队伍其他精灵力竭 1 回合后复活并
                // 变为未完虫（用户口径 2026-09-16：复活时点与骨龙一致、力竭正常消耗生命格）。
                let (revive_hp, transform_spec) = {
                    let pet = &state.sides[side_idx].pets[i];
                    match engine.ability_hooks.get_revive_hp(state, side_idx, pet) {
                        Some(hp) => (Some(hp), None::<crate::models::battle_pet_spec::BattlePetSpec>),
                        None => match Self::type_specimen_revive_hp(state, side_idx, i) {
                            Some((hp, spec)) => (Some(hp), spec),
                            None => (None, None),
                        },
                    }
                };
                if let Some(mut hp) = revive_hp {
                    if hp > 0 {
                        // 正模标本：复活时变为未完虫（克隆源虫静态规格 + 满血上限）
                        let is_transform_revive = transform_spec.is_some();
                        if let Some(mut new_spec) = transform_spec {
                            // 源虫信息直接取自 gate 返回值（spec 即源虫克隆，max_hp=源虫上限），
                            // 不再二次 find——此前「数组序首个活持有者」与闸的「当前场上」
                            // 在多虫时可能选出不同个体（日志/上限错位）。
                            let player_name = state.sides[side_idx].player_name().to_string();
                            {
                                let pet = &mut state.sides[side_idx].pets[i];
                                // A form change keeps the recipient's identity. With complete
                                // catalog inputs, combine the donor form with the recipient's
                                // cultivation. Old snapshots may only carry a resolved panel.
                                if engine.rules().has_parameters() {
                                    new_spec.id.clone_from(&pet.spec.id);
                                    let mut form = new_spec.clone();
                                    form.level = pet.battle_level();
                                    form.ivs = pet.spec.ivs;
                                    form.nature_name.clone_from(&pet.spec.nature_name);
                                    if crate::battle_catalog::rebuild_panel(engine.rules(), &mut form).is_ok() {
                                        // battle_level already includes these adjustments.
                                        pet.level_truth = None;
                                        pet.level_override = None;
                                        pet.level_down_stacks = 0;
                                        hp = form.stats.hp.max(1);
                                        new_spec = form;
                                    }
                                }
                                pet.spec = new_spec;
                                pet.max_hp = hp;
                            }
                            state.add_log(format!(
                                "  {} 的 {} 变为了未完虫！（样本采集自 {}）",
                                player_name,
                                state.sides[side_idx].pets[i].spec.name,
                                state.sides[side_idx].pets[i].spec.name,
                            ));
                        }
                        // 先克隆需要的值
                        let player_name = state.sides[side_idx].player_name().to_string();
                        let player_id = state.sides[side_idx].player_id().to_string();
                        let pet_id = state.sides[side_idx].pets[i].spec.id.clone();

                        // 执行复活（在有限作用域内进行可变访问）
                        let (new_hp, max_hp) = {
                            let side = &mut state.sides[side_idx];
                            let pet = &mut side.pets[i];
                            // 钩子 HP 等于死前上限 = 「回满血」。萌化回退后上限会变高，
                            // 不能在清理前用旧上限截断（退化形态 max_hp 低于真实形态）。
                            let full_hp = hp >= pet.max_hp;
                            pet.fainted = false;
                            // 复活清计账标记（2026-10-15 单一计账点：下次真阵亡重新计账）
                            pet.faint_accounted = false;
                            pet.fainted_turn = None;
                            pet.energy = pet.energy_cap;

                            // 复活 = 全新身体（2026-10-22 最新版本实机口径，CORR-BATTLE-024）：
                            // ①异常状态（含冻结/眩晕）全清；②能力等级/特性增益清；
                            // ③永久增益/减益两表与永久威力·能耗积累作废；
                            // ④萌化层数归零 + 形态回到最高阶（生命上限随形态重算）。
                            // 此前保留 moeStacks/形态/永久两表（对齐 Dart revive），
                            // 与最新版本实机「完全全新状态上场」不符，按实机口径改为全清。
                            pet.status_effects.clear();
                            pet.clear_default_buffs();
                            pet.clear_trait_buffs(&|_| false, false);
                            // clear_trait_buffs 为换人硬保留赤子之心 permanentCostReduction，
                            // 复活是全新身体——补一刀整表清空（换人语义不受影响）。
                            pet.trait_buffs.clear();
                            pet.permanent_buffs.clear();
                            pet.permanent_debuffs.clear();
                            // 光能聚集等「永久威力/永久能耗」积累同属死前状态。
                            pet.skill_overrides.clear();
                            pet.persistent_power_bonuses.clear();

                            if is_transform_revive {
                                // 正模标本：spec/max_hp 已换成持有者形态，旧身体的退化
                                // 位置不再适用——萌化归零并对齐新 spec 的初始阶。
                                pet.moe_stacks = 0;
                                pet.evolution_stage_index = pet.spec.initial_evolution_index;
                                pet.max_evolution_stage_reached =
                                    pet.spec.initial_evolution_index;
                                pet.trait_locked = false;
                            } else {
                                // 自身特性复活：萌化归零 + 形态回最高阶（内部重算 maxHp）。
                                // 仅在确实带萌化返场时回退——未萌化的精灵不重算 maxHp
                                //（战内正向进化按既有口径不重算生命上限）。
                                if pet.moe_stacks > 0 {
                                    pet.moe_stacks = 0;
                                    pet.restore_to_max_stage();
                                }
                            }

                            pet.current_hp = if full_hp {
                                pet.max_hp
                            } else {
                                hp.min(pet.max_hp)
                            };
                            (pet.current_hp, pet.max_hp)
                        };

                        state.add_log(format!(
                            "  {} 的 {} 复活了！（HP: {}/{}）",
                            player_name, state.sides[side_idx].pets[i].spec.name, new_hp, max_hp
                        ));
                        state.add_event(BattleEvent::Revive {
                            player_id,
                            pet_id,
                            hp_after: new_hp,
                        });
                    }
                }
            }
        }
    }

    /// 正模标本（未完虫）复活判定（ADR-042；2026-10-29 按 B站实机解析 BV1KdpT6tECF 修订）。
    ///
    /// 实机口径（视频实测）：
    /// - **队伍级被动**：该侧存在「正模标本」持有者即生效——**无论死活、无论是否在场**
    ///   （视频演示虫子已死仍复活队友；技能继承源「无论死活」同证）。修订前实现要求
    ///   「当前场上活体」，比实机严两档，「虫子当摔炮送死、死后队伍照样复活」不成立。
    /// - **源虫 = 槽位序（一号位）第一只非死者的正模标本持有者**：物种/技能随源虫
    ///   当前状态；死者本人不作自己的源（官方文本「自己队伍中的**其他**精灵」，
    ///   亦防唯一虫死亡后自我复活循环）。
    /// - 力竭满 1 回合（`turn >= fainted_turn + 1`，与骨龙「力竭那回合不算」同口径）。
    /// - 复活 HP = 源虫当前 max_hp（满血复活，2026-09-16 用户口径）。
    ///
    /// **已登记近似（CORR-BATTLE-030）**：身材实机 = 虫子种族 × **死者**养成
    /// （性格/个体值/异色），引擎缺死者 IV 分解（`spec.stats` 为烘焙实际值），
    /// 按源虫整克隆；狼王击杀后「尸体臭了不再复活」等特例视频未定案，未实现。
    fn type_specimen_revive_hp(
        state: &BattleState,
        side_idx: usize,
        fainted_idx: usize,
    ) -> Option<(i32, Option<crate::models::battle_pet_spec::BattlePetSpec>)> {
        let fainted = &state.sides[side_idx].pets[fainted_idx];
        // 力竭回合号缺失或未满 1 回合
        let fainted_turn = fainted.fainted_turn?;
        if state.turn < fainted_turn + 1 {
            return None;
        }
        let holder = Self::select_specimen_source(&state.sides[side_idx].pets, fainted_idx)?;
        Some((holder.max_hp, Some(holder.spec.clone())))
    }

    /// 标本源虫选择：槽位序（一号位优先）第一只「非死者」的「正模标本」持有者，
    /// 无论死活/是否在场（2026-10-29 视频口径，见 [Self::type_specimen_revive_hp]）。
    fn select_specimen_source<'a>(
        pets: &'a [crate::models::pet_battle_state::PetBattleState],
        fainted_idx: usize,
    ) -> Option<&'a crate::models::pet_battle_state::PetBattleState> {
        pets.iter().enumerate().find_map(|(i, p)| {
            (i != fainted_idx && p.spec.trait_name.as_deref() == Some("正模标本")).then_some(p)
        })
    }

    /// 1.6 回合开始变形（取念/借用/复写）。
    fn phase_skill_morphs(state: &mut BattleState, engine: &BattleEngine) {
        state.add_log("═══ 1.6 回合开始变形 ═══".to_string());
        // 变形先于传动及回合开始特性，每回合仅触发一次
        let order = engine.sort_by_speed(state, &[0, 1]);
        for &side_idx in &order {
            if state.sides[side_idx].current_pet().fainted {
                continue;
            }
            engine.skill_effect_registry.invoke_turn_start(state, side_idx, state.turn);
        }
    }

    /// 1.7 传动前特性。
    fn phase_pre_transmission(state: &mut BattleState, engine: &BattleEngine) {
        state.set_phase("1.7", "1.7 传动前特性");

        let order = engine.sort_by_speed(state, &[0, 1]);
        for &side_idx in &order {
            if state.sides[side_idx].current_pet().fainted {
                continue;
            }
            engine.ability_hooks.on_pre_transmission(state, side_idx);
        }
    }

    /// 1.8 技能传动（含 onAfterTransmission + invokeTransmissionChanged）。
    fn phase_transmission(state: &mut BattleState, engine: &BattleEngine) {
        state.add_log("═══ 1.8 技能传动 ═══".to_string());
        // 每回合开始前重置上回合传动变化记录（对齐 Dart resetTransmissionPhase）。
        state.phase_context.reset_transmission();

        // 逐方执行传动（非按速度序，对齐 Dart _phaseTransmission）。
        let mut changes_by_side: [std::collections::HashSet<String>; 2] = Default::default();
        for i in 0..2 {
            if state.sides[i].current_pet().fainted {
                continue;
            }
            // 技能源 = carried_skills()（**覆写感知**,用户 2026-09-25 裁定,DBT-ENGINE-015）：
            // 「隐藏条款」全量交换后,carried_skills_override 持有的新列表即为传动对象
            // （此前直读 spec.skills ⇒ 交换后传动按原始技能传动值排序,位置语义分叉）。
            let holder = state.sides[i].current_pet();
            let face = holder.carried_skills_override.as_deref().unwrap_or(&holder.spec.skills);
            let old_order = &holder.skill_slot_order;
            if face.is_empty() || old_order.is_empty() { continue; }

            // ADR-565：传动只作用于携带四技所在的**前 4 个号位**。回放/部分入口的
            // spec.skills 是「携带四技 + 聚能/特性伪技/观测学习」的并集（>4）；旧实现把
            // 整条 skill_slot_order 当传动环（n=6..10），钢铁洪流(传动2)等旋转周期被
            // 拉长，1/3 号位条件与齿轮扭矩「位置变化」计数系统性偏移。携带四技不足 4
            // 个时按实际数量。尾部额外技能保持原位不动。
            let bar_len = old_order.len().min(4);
            if bar_len == 0 { continue; }

            // 特性传动值覆写（key = 当前号位）
            let overrides = engine
                .ability_hooks
                .get_transmission_overrides(state, i)
                .unwrap_or_default();

            // P1-10：位置锁定查询（对齐 Dart :430-443 完全锁定方案）——
            // 遍历当前槽位，`is_position_locked` 为真（锁芯/主轴）则加入锁定槽。
            let mut locked = std::collections::HashSet::new();
            // Resolve each live slot once; only the four bar slots participate.
            let mut values = vec![0i32; bar_len];
            for (slot, &idx) in old_order.iter().take(bar_len).enumerate() {
                if idx < 0 || idx as usize >= face.len() { continue; }
                let Some(skill) = holder.action_skill_ref(idx as usize) else { continue; };
                if engine.skill_effect_registry.resolve(&skill.name)
                    .is_some_and(|e| e.is_position_locked(state, i, skill)) {
                    locked.insert(slot as i32);
                    continue;
                }
                values[slot] = overrides.get(&(slot as i32)).copied().unwrap_or(skill.transmission);
            }
            if values.iter().all(|&v| v <= 0) { continue; }
            let consumed_this_turn = values.iter().sum::<i32>().max(0);
            let mut new_order = crate::engine::transmission_calculator::apply_transmission(
                &values,
                &old_order[..bar_len],
                &locked,
            );
            new_order.extend_from_slice(&old_order[bar_len..]);

            // 检测变化（变化槽位的技能 ID 集合）+ 日志（对齐 Dart :462-463）
            for (slot, &order_idx) in new_order.iter().enumerate() {
                if order_idx != old_order[slot] {
                    let idx = order_idx.max(0) as usize;
                    if let Some(skill) = holder.action_skill_ref(idx) {
                        changes_by_side[i].insert(skill.id.clone());
                    }
                }
            }
            if !changes_by_side[i].is_empty() {
                state.add_log(format!(
                    "  [传动] {} 的技能位置变化：{} 个技能",
                    holder.spec.name,
                    changes_by_side[i].len()
                ));
            }

            // 更新槽位顺序（滚动式累积：下回合从本结果继续）
            let pet = state.sides[i].current_pet_mut();
            pet.transmission_consumed += consumed_this_turn;
            pet.skill_slot_order = new_order;

            // 按侧落库传动变化（P1-10 契约，供机械变式等按 side 读取；对齐 Dart :461）
            state.phase_context.last_transmission_changes[i] = changes_by_side[i].clone();

            // 传动变化后触发被动监听 invokeTransmissionChanged（对齐 Dart :471-472）
            let changes: std::collections::HashSet<String> =
                changes_by_side[i].iter().cloned().collect();
            if !changes.is_empty() {
                engine.skill_effect_registry.invoke_transmission_changed(
                    state,
                    i,
                    &changes,
                );
            }
        }

        // 传动完成后按速度序触发 onAfterTransmission（机械变式据此累积能耗减免）
        let order = engine.sort_by_speed(state, &[0, 1]);
        for &side_idx in &order {
            if state.sides[side_idx].current_pet().fainted {
                continue;
            }
            engine.ability_hooks.on_after_transmission(state, side_idx);
        }
    }

    /// 1.9 伤害预计算 + 回合开始特性。
    ///
    /// 按速度排序触发 onTurnStart（速度快先判定）。
    /// 返回 true 表示已分胜负。
    fn phase_turn_start_abilities(state: &mut BattleState, engine: &BattleEngine) -> bool {
        state.set_phase("1.9", "1.9 伤害预计算 + 回合开始特性");

        state.phase_context.reset_turn_start();

        // 预测双方最大 incoming 伤害（CORR-BATTLE-012 补实，对齐 Dart
        // `_phaseTurnStartAbilities` 的 _predictMaxIncomingDamage 调用；
        // 此前为骨架恒 None ⇒ 预警/先知/哨兵三特性永不触发）。
        // 预测为纯计算：Rust 各查询通道无日志副作用，无需 Dart 的 suppressLogs。
        state.phase_context.predicted_max_incoming_damage = [
            Self::predict_max_incoming_damage(state, engine, 0),
            Self::predict_max_incoming_damage(state, engine, 1),
        ];

        // 按速度排序触发 onTurnStart
        let order = engine.sort_by_speed(state, &[0, 1]);
        for &side_idx in &order {
            if state.sides[side_idx].current_pet().fainted {
                continue;
            }
            engine.dispatch_turn_start(state, side_idx);
        }

        // 特性可能造成伤害，检查阵亡
        engine.faint_handler.process_faints(state, &[0, 1])
    }

    /// 预测 [defender_idx] 本回合可能受到的最大伤害（CORR-BATTLE-012 补实，
    /// 对齐 Dart `_predictMaxIncomingDamage`）。
    ///
    /// 遍历攻击方运行时技能面（carried_skills_override ?? spec.skills，含临时变招）的攻击技能，
    /// 排除疾风涡轮与愿力冲击（愿力动作通常追加在携带面之外，PR #491）：
    /// - **跳过 power<=0**（动态威力/数据缺失技能）：预测阶段无法准确计算其
    ///   最终威力，保守降级为不纳入（用户确认「不放宽条件」——预测偏低导致
    ///   预警不触发是安全的，误触发不安全）
    /// - 威力通道对齐 _resolveSkill 基础查询：特性 percent/power/fixed +
    ///   天气（雨天水系+75%；雷鸣无威力加成，DBT-ENGINE-010）+ 永久威力% buff + 下次攻击倍率/
    ///   固定（只读不清除，倍率取最坏）+ 印记（先后手未定，不计风起）+
    ///   持久威力加成 + 永久技能覆写（`skill_power_delta` 落雷等）+ 条件固定威力（明暗未选，不借默认分支）
    /// - 防御方减伤：特性独立减伤 × 防御技能回合级减伤（逐魂鸟按有效能耗判免疫）
    /// - 单段伤害 × 连击数，取全技能最大
    fn predict_max_incoming_damage(
        state: &BattleState,
        engine: &BattleEngine,
        defender_idx: usize,
    ) -> i32 {
        let attacker_idx = 1 - defender_idx;
        let mut max_damage = 0;

        let attacker = state.sides[attacker_idx].current_pet();
        let face = attacker.carried_skills_override.as_deref().unwrap_or(&attacker.spec.skills);
        let runtime = attacker.runtime_skills_refs();
        for slot in 0..face.len() {
            let Some(skill) = attacker.skill_replacements.as_ref().and_then(|m| m.get(&(slot as i32)))
                .or_else(|| runtime.get(slot).copied()) else { continue; };
            // 愿力动作通常追加在携带面之外；连复制/永久替换来的愿力也一并排除（PR #491）。
            if matches!(skill.name.as_str(), "疾风涡轮" | "愿力冲击") { continue; }
            if !skill.is_attack() || skill.power <= 0 {
                continue;
            }
            // 能量不足的技能本回合不可施放，不参与致命预测（432356 T6：
            // 敌方 pet1_0 能量 0，水波术 cost4 不可用 → 哨兵不应触发；
            // 旧预测仍按 764>342 误判致死，T6 提前脱离导致 T7 沉溺错打绒光优优）。
            let cost_index = runtime
                .iter()
                .position(|s| std::ptr::eq(*s, skill))
                .or_else(|| runtime.iter().position(|s| s.id == skill.id && s.name == skill.name));
            let effective_cost = cost_index
                .map(|i| {
                    crate::engine::skill_phase_resolver::SkillPhaseResolver::preview_effective_energy_cost(
                        state,
                        engine,
                        attacker_idx,
                        i,
                    )
                })
                .unwrap_or(skill.energy_cost);
            if effective_cost > attacker.energy {
                continue;
            }
            max_damage = max_damage.max(predict_skill_damage(
                state,
                engine,
                attacker_idx,
                defender_idx,
                skill,
            ));
        }

        max_damage
    }
}

/// 单技能对当前在场目标的预测伤害（含连击数），与 `predict_max_incoming_damage`
/// 及军师决策标注共用（L1-016 单点）：
/// 按真实伤害路径装配全部威力通道——特性 percent/modifier/fixed、天气、永久威力%
/// buff、下次攻击倍率/固定、队伍印记、持久威力加成、**永久技能覆写 `skill_power_delta`
/// （落雷入场 +40 等）**、能力等级威力固定、骰子固定、条件固定威力、防御方减伤。
///
/// 2026-12-25 定因：旧实现漏 `skill_power_delta`（以及 power_flat/buff_flat/dice 固定
/// 通道）⇒ 落雷累积威力在哨兵/预警/先知预计算与军师「击杀威胁」实算里被低估。
pub fn predict_skill_damage(
    state: &BattleState,
    engine: &BattleEngine,
    attacker_idx: usize,
    defender_idx: usize,
    skill: &crate::models::battle_skill_spec::BattleSkillSpec,
) -> i32 {
    use crate::engine::skill_phase_resolver::SkillPhaseResolver;
    let attacker = state.sides[attacker_idx].current_pet();
    let defender = state.sides[defender_idx].current_pet();

    // 属性克制 + 防御方特性覆盖
    let original_modifier = engine.type_multiplier(&skill.r#type, &defender.spec.types);
    let type_modifier = engine
        .ability_hooks
        .get_type_modifier_override(
            state, attacker_idx, defender_idx, skill, original_modifier,
        )
        .unwrap_or(original_modifier);

    // 威力通道（与 _resolveSkill 基础查询一致）
    let mut power_percent_delta =
        engine.ability_hooks.get_power_percent_delta(state, attacker_idx, skill);
    let trait_power_delta =
        engine.ability_hooks.get_power_modifier(state, attacker_idx, skill);
    let mut trait_fixed_power_delta =
        engine.ability_hooks.get_fixed_power_modifier(state, attacker_idx, skill);

    // 天气通用威力加成改由下方 `Weather::water_power_bonus` 统一处理
    // （#562：雨天单独增幅时先截尾再算本系，与 skill_phase_resolver 主路径同口径；
    // 雷鸣无威力加成，DBT-ENGINE-010）

    // 永久威力% buff（放晴等）
    power_percent_delta += attacker.buff_power_percent_delta(skill);

    // 下次攻击威力倍率（一次性；预测只读不清除，按最坏情况纳入）
    if let Some(m) = attacker.next_attack_power_multiplier {
        if m > 0.0 {
            power_percent_delta += m - 1.0;
        }
    }

    // 队伍印记威力修正：先后手尚未确定，不能用风起加成反过来触发加速（PR #491）。
    let (mark_percent, mark_flat) =
        crate::engine::mark_effect_resolver::MarkEffectResolver::get_skill_power_modifiers(
            state, attacker_idx, skill, false,
        );
    power_percent_delta += mark_percent;
    trait_fixed_power_delta += mark_flat;

    // 持久威力加成（漫反射累积等，按技能 id）
    trait_fixed_power_delta += attacker
        .persistent_power_bonuses
        .get(&skill.id)
        .copied()
        .unwrap_or(0);

    // 下次攻击固定威力加成（踏雷复制·迸发等）
    if let Some(b) = attacker.next_attack_power_flat_bonus {
        trait_fixed_power_delta += b;
    }

    // 固定威力通道（与 skill_phase_resolver 主路径 total_fixed_power 对齐）：
    // 永久技能覆写（落雷/吹火等）+ 能力等级「威力」buff + 骰子固定。
    trait_fixed_power_delta += attacker.skill_power_delta(skill)
        + attacker.power_flat_delta(skill)
        + attacker.buff_power_flat_delta()
        + state.dice_power_flat(attacker_idx);

    // 条件固定威力加成（钢铁洪流/械斗/磁暴/离子震荡等位置相关）。
    // 明暗选择尚未发生：保留基础威力与无条件修正，不借结算器的默认明分支（PR #491）。
    if let Some(effect) = engine.skill_effect_registry.resolve(&skill.name) {
        if !effect.is_choice_skill() {
            trait_fixed_power_delta +=
                effect.get_conditional_fixed_power_bonus(state, attacker_idx, skill);
        }
    }
    // 迸发固定威力（电弧 +40 等，本次使用有效）：与实战结算同判据
    // （`burst_active_for`：入场窗口内技能自带 / 特性授予）。
    if SkillPhaseResolver::burst_active_for(state, engine, attacker_idx, skill) {
        if let Some(effect) = engine.skill_effect_registry.resolve(&skill.name) {
            trait_fixed_power_delta +=
                effect.get_burst_fixed_power_bonus(state, attacker_idx, skill);
        }
    }

    // 防御方减伤：特性独立减伤 × 防御技能回合级减伤。
    // 只有逐魂鸟的免疫依赖能耗：按候选招式在运行时技能面的槽位预览有效能耗
    // （只读，不支付、不消费一次性 buff）；其余情形零成本直接用基础能耗（PR #491）。
    let effective_cost = if defender.spec.trait_name.as_deref() == Some("逐魂鸟")
        || defender.stolen_trait_names.iter().any(|name| name == "逐魂鸟")
    {
        let runtime = attacker.runtime_skills_refs();
        runtime.iter().position(|s| std::ptr::eq(*s, skill))
            .or_else(|| runtime.iter().position(|s| s.id == skill.id && s.name == skill.name))
            .map(|slot| SkillPhaseResolver::preview_effective_energy_cost(state, engine, attacker_idx, slot))
            .unwrap_or(skill.energy_cost)
    } else {
        skill.energy_cost
    };
    let mut incoming_damage_modifier = engine.ability_hooks.get_incoming_damage_modifier(
        state,
        defender_idx,
        &skill.r#type,
        crate::abilities::ability_hooks::DamageSource::MainSkill,
        effective_cost,
    );
    if let Some(dm) = defender.incoming_damage_multiplier_this_turn {
        if dm < 1.0 {
            incoming_damage_modifier *= dm;
        }
    }

    // 单段伤害（纯计算，复用引擎伤害入口）
    let stat_fn = |side_idx: usize, stat: &str| {
        engine
            .ability_hooks
            .get_conditional_stat_bonus(state, side_idx, stat)
    };
    // #562：雨天单独增幅水系时先截尾威力再进入本系/克制（正算/威胁估算/反推共用
    // `water_power_bonus`；混合增幅沿用 percent 通道）。混合判定 % 入参含
    // trait_power_delta（ADR-561 第一乘区成员），漏入参会误走 flat 截尾。
    let skill_mult = attacker.skill_power_multiplier(skill);
    let (rain_pct, rain_flat) = state.weather.water_power_bonus(
        engine.rules(), skill, trait_fixed_power_delta, power_percent_delta + trait_power_delta, skill_mult,
    );
    let single_damage = engine.calculate_skill_damage(
        attacker,
        defender,
        skill,
        attacker_idx,
        defender_idx,
        &stat_fn,
        power_percent_delta + trait_power_delta + rain_pct,
        0.0,
        Some(type_modifier),
        incoming_damage_modifier,
        trait_fixed_power_delta + rain_flat,
        skill_mult,
        // ADR-334：威胁估算热路径不采集推演。
        None,
    );

    // 连击数与结算器同源派生（含连击增减通道），不再走 clamp 的保守下限（PR #491）。
    let hit_count = SkillPhaseResolver::derive_hit_count(state, engine, attacker_idx, skill);

    let main = single_damage.saturating_mul(hit_count);
    if main > 0 {
        main.saturating_add(SkillPhaseResolver::preview_ice_follow_up(state, engine, attacker_idx, defender_idx))
    } else {
        main
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn prediction_populates_both_sides_from_attack_skills() {
        use crate::models::battle_state::{BattleSide, BattleState};
        use crate::models::battle_pet_spec::BattlePetSpec;
        use crate::models::battle_skill_spec::BattleSkillSpec;
        use crate::models::pet_battle_state::PetBattleState;
        let make_skill = |name: &str, power: i32, ty: &str| BattleSkillSpec {
            id: name.to_string(),
            name: name.to_string(),
            power,
            r#type: ty.to_string(),
            category: "physical".to_string(),
            energy_cost: 2,
            ..Default::default()
        };
        let make_pet = |name: &str, skills: Vec<BattleSkillSpec>| PetBattleState {
            spec: BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                types: vec!["normal".to_string()],
                skills,
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 500,
            current_hp: 500,
            energy: 10,
            energy_cap: 10,
            ..Default::default()
        };
        let mut state = BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![make_pet("脆皮", vec![make_skill("撞击", 40, "normal")])],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![make_pet(
                        "强攻手",
                        vec![make_skill("重击", 120, "normal"), make_skill("治愈", 0, "normal")],
                    )],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            turn: 1,
            ..Default::default()
        };
        let engine = crate::engine::battle_engine::BattleEngine::new(
            None,
            None,
            |_attack_type, _defender_types| 1.0,
        );

        PreTurnPhaseResolver::phase_turn_start_abilities(&mut state, &engine);

        // side0（脆皮）面对 120 威力攻击手 → 预测 > 0；治愈（0威力）被保守跳过
        assert!(
            state.phase_context.predicted_max_incoming_damage[0] > 0,
            "side0 应有来自敌方攻击技能的预测伤害"
        );
        // side1（强攻手）面对 40 威力撞击 → 预测 > 0
        assert!(state.phase_context.predicted_max_incoming_damage[1] > 0);
    }

    /// 2026-12-25：预测伤害必须消费永久技能覆写 `skill_power_delta`（落雷每次入场 +40）。
    #[test]
    fn predict_skill_damage_includes_skill_power_delta() {
        use crate::models::battle_pet_spec::PetStatsSpec;
        use crate::models::battle_state::{BattleSide, BattleState};
        use crate::models::battle_pet_spec::BattlePetSpec;
        use crate::models::battle_skill_spec::BattleSkillSpec;
        use crate::models::pet_battle_state::PetBattleState;
        use crate::models::skill_override::SkillOverride;
        let skill = BattleSkillSpec {
            id: "落雷".to_string(),
            name: "落雷".to_string(),
            power: 35,
            r#type: "electric".to_string(),
            category: "magical".to_string(),
            energy_cost: 3,
            ..Default::default()
        };
        let stats = PetStatsSpec {
            hp: 500,
            attack: 100,
            magic_attack: 100,
            defense: 100,
            magic_defense: 100,
            speed: 100,
        };
        let mk = |name: &str, with_luolei: bool| {
            let mut p = PetBattleState {
                spec: BattlePetSpec {
                    id: name.to_string(),
                    name: name.to_string(),
                    types: vec!["normal".to_string()],
                    skills: if with_luolei { vec![skill.clone()] } else { vec![] },
                    stats: stats.clone(),
                    base_stats: stats.clone(),
                    ..Default::default()
                },
                instance_id: 1,
                max_hp: 500,
                current_hp: 500,
                energy: 10,
                energy_cap: 10,
                ..Default::default()
            };
            if with_luolei {
                let mut ov = SkillOverride::new();
                ov.power_delta = 80; // 两次入场累积
                p.skill_overrides.insert("落雷".to_string(), ov);
            }
            p
        };
        let mut state = BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![mk("攻方", true)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![mk("受方", false)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            turn: 1,
            ..Default::default()
        };
        let engine = crate::engine::battle_engine::BattleEngine::new(None, None, |_, _| 1.0);
        let with_delta = predict_skill_damage(&state, &engine, 0, 1, &skill);
        state.sides[0].pets[0].skill_overrides.clear();
        let without_delta = predict_skill_damage(&state, &engine, 0, 1, &skill);
        assert!(
            with_delta > without_delta,
            "落雷累积威力必须进入预测：with={with_delta} without={without_delta}"
        );
    }

    /// 2026-12-26：预测伤害（哨兵/预警/先知/击杀威胁）也必须消费迸发固定威力（电弧 +40）。
    #[test]
    fn predict_skill_damage_includes_burst_fixed_power() {
        use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
        use crate::models::battle_skill_spec::BattleSkillSpec;
        use crate::models::battle_state::{BattleSide, BattleState};
        use crate::models::pet_battle_state::PetBattleState;
        let skill = BattleSkillSpec {
            id: "电弧".to_string(),
            name: "电弧".to_string(),
            power: 80,
            r#type: "electric".to_string(),
            category: "physical".to_string(),
            energy_cost: 3,
            has_burst: true,
            ..Default::default()
        };
        let stats = PetStatsSpec {
            hp: 500,
            attack: 120,
            magic_attack: 120,
            defense: 100,
            magic_defense: 100,
            speed: 100,
        };
        let mk = |name: &str| PetBattleState {
            spec: BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                types: vec!["normal".to_string()],
                skills: vec![skill.clone()],
                stats: stats.clone(),
                base_stats: stats.clone(),
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 500,
            current_hp: 500,
            energy: 10,
            energy_cap: 10,
            ..Default::default()
        };
        let mut state = BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![mk("攻方")],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![mk("受方")],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            turn: 3,
            ..Default::default()
        };
        let engine = crate::engine::battle_engine::BattleEngine::new(None, None, |_, _| 1.0);
        state.sides[0].pets[0].burst_entry_turn = 3;
        let with_burst = predict_skill_damage(&state, &engine, 0, 1, &skill);
        state.sides[0].pets[0].burst_entry_turn = -1;
        let without_burst = predict_skill_damage(&state, &engine, 0, 1, &skill);
        assert!(
            with_burst > without_burst,
            "电弧入场迸发 +40 必须进入预测：with={with_burst} without={without_burst}"
        );
    }

    #[test]
    fn type_specimen_revives_teammate_after_one_turn() {
        use crate::models::battle_state::{BattleSide, BattleState};
        use crate::models::pet_battle_state::PetBattleState;
        let make_pet = |name: &str, tr: Option<&str>| PetBattleState {
            spec: crate::models::battle_pet_spec::BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                trait_name: tr.map(|s| s.to_string()),
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 100,
            current_hp: 0,
            fainted: true,
            fainted_turn: Some(3),
            ..Default::default()
        };
        let mut state = BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![make_pet("未完虫", Some("正模标本")), make_pet("队友", None)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![make_pet("敌方", None)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        state.turn = 4;
        // 持有者当场存活（构造器默认全阵亡，这里恢复持有者）
        {
            let holder = &mut state.sides[0].pets[0];
            holder.fainted = false;
            holder.current_hp = 100;
            holder.fainted_turn = None;
        }
        let (hp, spec) = PreTurnPhaseResolver::type_specimen_revive_hp(&state, 0, 1)
            .expect("力竭满 1 回合且持有者当场 → 可复活");
        assert_eq!(hp, 100, "复活 HP = 持有者 max_hp");
        assert_eq!(spec.expect("变为未完虫").name, "未完虫");
    }

    #[test]
    fn versioned_specimen_keeps_recipient_identity_and_growth() {
        use crate::models::battle_pet_spec::PetStatsSpec;
        let mut state = crate::test_helpers::test_helpers::create_test_battle_state();
        let (mut ints, rates) = crate::parameters::tests::inputs();
        ints.iter_mut().find(|r| r.0 == "pvp.level").unwrap().1 = 60;
        ints.iter_mut().find(|r| r.0 == "pet_battle_state.level_max").unwrap().1 = 99;
        let p = crate::parameters::Parameters::load(crate::parameters::SCHEMA, &ints, &rates).unwrap();
        let rules = crate::balance::sample("form", 3, "", 0.0, 0).with_parameters(p).unwrap();
        let engine = BattleEngine::new(None, None, |_, _| 1.0).with_rules(std::sync::Arc::new(rules));
        let side = &mut state.sides[0];
        side.pets.truncate(1);
        side.current_idx = 0;
        let source = &mut side.pets[0];
        source.spec.id = "donor".into();
        source.spec.trait_name = Some("正模标本".into());
        source.spec.name = "未完虫".into();
        source.spec.base_stats = PetStatsSpec {
            hp: 90, attack: 91, magic_attack: 92, defense: 93, magic_defense: 94, speed: 95,
        };
        let mut recipient = source.clone();
        recipient.spec.id = "recipient".into();
        recipient.spec.trait_name = None;
        recipient.spec.name = "former".into();
        recipient.spec.level = 50;
        recipient.spec.ivs = Some(PetStatsSpec::default());
        recipient.fainted = true;
        recipient.fainted_turn = Some(3);
        recipient.current_hp = 0;
        recipient.instance_id += 1;
        side.pets.push(recipient);
        state.turn = 4;
        engine.bind_state_parameters(&mut state);
        PreTurnPhaseResolver::phase_revive_checks(&mut state, &engine);
        let revived = &state.sides[0].pets[1];
        assert!(!revived.fainted);
        assert_eq!(revived.spec.id, "recipient");
        assert_eq!(revived.spec.name, "未完虫");
        assert_eq!(revived.spec.level, 50);
        assert_eq!(revived.max_hp, revived.spec.stats.hp);
        assert_eq!(revived.current_hp, revived.max_hp);
    }

    #[test]
    fn type_specimen_requires_full_turn_elapsed() {
        use crate::models::battle_state::{BattleSide, BattleState};
        use crate::models::pet_battle_state::PetBattleState;
        let make_pet = |name: &str, tr: Option<&str>| PetBattleState {
            spec: crate::models::battle_pet_spec::BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                trait_name: tr.map(|s| s.to_string()),
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 100,
            current_hp: 0,
            fainted: true,
            fainted_turn: Some(3),
            ..Default::default()
        };
        let mut state = BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![make_pet("未完虫", Some("正模标本")), make_pet("队友", None)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![make_pet("敌方", None)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        state.turn = 3;
        {
            let holder = &mut state.sides[0].pets[0];
            holder.fainted = false;
            holder.current_hp = 100;
            holder.fainted_turn = None;
        }
        assert!(PreTurnPhaseResolver::type_specimen_revive_hp(&state, 0, 1).is_none());
    }

    // ── 2026-10-29 视频口径修订（B站 BV1KdpT6tECF）：队伍级触发 + 一号位源 ──

    /// 构造参战精灵（本组测试共用）：名字/特性/血上限/阵亡态/阵亡回合。
    fn specimen_pet(
        name: &str,
        trait_name: Option<&str>,
        max_hp: i32,
        fainted: bool,
        fainted_turn: Option<i32>,
    ) -> PetBattleState {
        PetBattleState {
            spec: crate::models::battle_pet_spec::BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                trait_name: trait_name.map(|s| s.to_string()),
                ..Default::default()
            },
            instance_id: 1,
            max_hp,
            current_hp: if fainted { 0 } else { max_hp },
            fainted,
            fainted_turn,
            ..Default::default()
        }
    }

    /// 死亡的持有者照样触发（视频实测：虫已死 → 队友吃火死 → 1 回合后复活）。
    /// 修订前实现要求持有者存活（`holder.fainted → None`），本用例在旧实现下失败。
    #[test]
    fn type_specimen_dead_holder_still_triggers() {
        let mut state = BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![
                        specimen_pet("未完虫", Some("正模标本"), 100, true, Some(2)),
                        specimen_pet("队友", None, 100, true, Some(3)),
                    ],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![specimen_pet("敌方", None, 100, false, None)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        state.turn = 4;
        let (hp, spec) = PreTurnPhaseResolver::type_specimen_revive_hp(&state, 0, 1)
            .expect("死虫也是合法触发源（队伍级被动，无论死活）");
        assert_eq!(hp, 100, "复活 HP = 源虫 max_hp");
        assert_eq!(spec.expect("变为未完虫").name, "未完虫");
    }

    /// 源虫 = 槽位序（一号位）优先，无论死活：一号位死虫胜过二号位活虫
    /// （视频口径「优先继承上方虫子，无论死活都这样」）。
    #[test]
    fn type_specimen_source_is_topmost_slot_regardless_of_liveness() {
        let mut state = BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![
                        specimen_pet("未完虫A", Some("正模标本"), 77, true, Some(2)),
                        specimen_pet("未完虫B", Some("正模标本"), 100, false, None),
                        specimen_pet("队友", None, 100, true, Some(3)),
                    ],
                    current_idx: 1,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![specimen_pet("敌方", None, 100, false, None)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        state.turn = 4;
        let (hp, _) = PreTurnPhaseResolver::type_specimen_revive_hp(&state, 0, 2)
            .expect("存在非死者的源虫 → 可复活");
        assert_eq!(hp, 77, "源应取一号位死虫（无论死活），而非二号位活虫");
    }

    /// 板凳上的活虫也触发（修订前要求「当前场上」，被换下场即失效——比实机严一档）。
    #[test]
    fn type_specimen_bench_holder_triggers() {
        let mut state = BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![
                        specimen_pet("场上精灵", None, 100, false, None),
                        specimen_pet("未完虫", Some("正模标本"), 90, false, None),
                        specimen_pet("队友", None, 100, true, Some(3)),
                    ],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![specimen_pet("敌方", None, 100, false, None)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        state.turn = 4;
        let (hp, _) = PreTurnPhaseResolver::type_specimen_revive_hp(&state, 0, 2)
            .expect("板凳虫也是合法源（队伍级被动不要求在场）");
        assert_eq!(hp, 90, "源 = 二号位板凳活虫（场上那只无特性）");
    }

    /// 唯一持有者本人死亡 → 无「其他」源 → 不复活（官方文本「自己队伍中的其他精灵」，
    /// 亦防唯一虫死亡后自我复活循环）。
    #[test]
    fn type_specimen_sole_holder_cannot_revive_itself() {
        let mut state = BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![specimen_pet("未完虫", Some("正模标本"), 100, true, Some(3))],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![specimen_pet("敌方", None, 100, false, None)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        state.turn = 4;
        assert!(
            PreTurnPhaseResolver::type_specimen_revive_hp(&state, 0, 0).is_none(),
            "唯一虫死亡无「其他」源 → 不复活"
        );
    }

    use super::*;
    use crate::abilities::ability_hooks::AbilityHooks;
    use crate::engine::battle_engine::BattleEngine;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::pet_battle_state::PetBattleState;

    /// 注入固定复活 HP 的测试钩子（其余钩子走默认空实现）。
    struct ReviveHooks;
    impl AbilityHooks for ReviveHooks {
        fn get_revive_hp(
            &self,
            _state: &BattleState,
            _side_idx: usize,
            _fainted_pet: &PetBattleState,
        ) -> Option<i32> {
            Some(60)
        }
    }

    fn create_test_state() -> BattleState {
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
                max_hp: 100,
                current_hp: 100,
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

    #[test]
    fn warning_persists_and_converts_without_an_extra_trigger() {
        use crate::abilities::{r#trait::Trait, XianZhiTrait, YuJingTrait};
        use crate::engine::effect_context::EngineContext;

        let mut state = create_test_state();
        let pet = state.sides[0].current_pet_mut();
        pet.spec.trait_name = Some("预警".into());
        pet.spec.has_leader_form = true;
        pet.spec.leader_trait_name = Some("先知".into());
        pet.spec.stats.speed = 200;
        let base_speed = pet.effective_stats(&|_| 0.0).speed;
        for (damage, expected) in [(100, 1), (100, 2), (99, 2), (100, 3)] {
            let events = state.events.len();
            state.phase_context.predicted_max_incoming_damage[0] = damage;
            YuJingTrait.on_turn_start(&mut EngineContext::new(&mut state, 0, 1), 0);
            assert_eq!(state.sides[0].current_pet().trait_buffs.get("预警"), Some(&expected));
            if damage < 100 {
                assert_eq!(state.events.len(), events);
            }
        }

        let pet = state.sides[0].current_pet_mut();
        assert!(pet.transform_to_leader());
        assert_eq!(pet.effective_stats(&|_| 0.0).speed, base_speed + 150);
        assert_eq!(XianZhiTrait.get_conditional_stat_bonus(pet, "attack"), 1.5);
        for (damage, expected) in [(99, 3), (100, 4)] {
            state.phase_context.predicted_max_incoming_damage[0] = damage;
            XianZhiTrait.on_turn_start(&mut EngineContext::new(&mut state, 0, 1), 0);
            let buffs = &state.sides[0].current_pet().trait_buffs;
            assert!(!buffs.contains_key("预警"));
            assert_eq!(buffs.get("先知"), Some(&expected));
        }
    }

    /// W48：1.5 复活扫描复活成功 → Revive 事件（player_id + pet_id + hp_after）。
    #[test]
    fn test_revive_emits_event() {
        let mut state = create_test_state();
        state.sides[0].pets[0].fainted = true;
        let engine = BattleEngine::new(
            Some(Box::new(ReviveHooks)),
            None,
            |_attack_type, _defender_types| 1.0,
        );
        let before = state.events.len();
        PreTurnPhaseResolver::resolve(&mut state, &engine, false);

        let revives: Vec<(String, String, i32)> = state.events[before..]
            .iter()
            .filter_map(|e| match e {
                BattleEvent::Revive {
                    player_id,
                    pet_id,
                    hp_after,
                } => Some((player_id.clone(), pet_id.clone(), *hp_after)),
                _ => None,
            })
            .collect();
        assert_eq!(revives.len(), 1, "应恰好一条 Revive 事件: {:?}", revives);
        assert_eq!(revives[0].0, state.sides[0].player_id().to_string());
        assert_eq!(revives[0].1, "pet_0");
        assert_eq!(revives[0].2, 60, "hp_after 取钩子提供值");
        assert!(!state.sides[0].pets[0].fainted, "复活后应脱离阵亡态");
    }

    /// 回满血复活桩（HP = 死前上限，用于验证「全新状态」清理）。
    struct FullReviveHooks;
    impl AbilityHooks for FullReviveHooks {
        fn get_revive_hp(
            &self,
            _state: &BattleState,
            _side_idx: usize,
            fainted_pet: &PetBattleState,
        ) -> Option<i32> {
            Some(fainted_pet.max_hp)
        }
    }

    fn devolution_stage(name: &str, v: i32) -> crate::models::battle_pet_spec::DevolutionStage {
        crate::models::battle_pet_spec::DevolutionStage {
            name: Some(name.to_string()),
            trait_name: None,
            hp: v,
            attack: v,
            magic_attack: v,
            defense: v,
            magic_defense: v,
            speed: v,
        }
    }

    /// CORR-BATTLE-024（2026-10-22 最新版本实机口径）：复活 = 全新身体。
    /// 萌化层数归零、形态回最高阶（maxHp 同步回升）、永久增益两表与永久
    /// 威力/能耗积累（光能聚集/赤子之心）全部作废，冻结等异常状态清空。
    #[test]
    fn revive_resets_moe_form_and_permanent_gains() {
        use crate::models::battle_pet_spec::PetStatsSpec;
        use crate::models::buff::{BuffEntry, BuffKey};
        use crate::models::skill_override::SkillOverride;
        use crate::models::status_effect::StatusType;

        let mut state = create_test_state();
        let turn = state.turn;
        {
            let pet = &mut state.sides[0].pets[0];
            pet.spec.devolution_chain = Some(vec![
                devolution_stage("幼年", 60),
                devolution_stage("成年", 120),
            ]);
            pet.spec.initial_evolution_index = Some(1);
            pet.spec.stats = PetStatsSpec {
                hp: 120,
                attack: 120,
                magic_attack: 120,
                defense: 120,
                magic_defense: 120,
                speed: 120,
            };
            pet.evolution_stage_index = Some(1);
            pet.max_evolution_stage_reached = Some(1);
            pet.apply_devolution_by(1);
            pet.moe_stacks = 1;
            assert_eq!(pet.spec.name, "幼年", "前置：已萌化退化到低阶");
            let devolved_max = pet.max_hp;
            pet.current_hp = devolved_max;
            // 死前状态：冻结 + 永久两表 + 永久威力/能耗 + 赤子之心永久减能
            pet.add_status(StatusType::Freeze, 2);
            pet.permanent_buffs.insert(
                BuffKey::Permanent {
                    effect_name: "永久攻击".to_string(),
                },
                BuffEntry::positive(3),
            );
            pet.permanent_debuffs.insert(
                BuffKey::Permanent {
                    effect_name: "永久减速".to_string(),
                },
                BuffEntry::negative(1),
            );
            pet.trait_buffs
                .insert("permanentCostReduction".to_string(), 2);
            let mut ov = SkillOverride::new();
            ov.power_delta = 120;
            ov.cost_delta = -1;
            pet.skill_overrides.insert("光能聚集".to_string(), ov);
            pet.persistent_power_bonuses
                .insert("光能聚集".to_string(), 35);
            pet.energy = 0;
            pet.fainted = true;
            pet.fainted_turn = Some(turn);
        }

        let engine = BattleEngine::new(
            Some(Box::new(FullReviveHooks)),
            None,
            |_attack_type, _defender_types| 1.0,
        );
        PreTurnPhaseResolver::resolve(&mut state, &engine, false);

        let pet = &state.sides[0].pets[0];
        assert!(!pet.fainted, "复活后脱离阵亡态");
        assert_eq!(pet.moe_stacks, 0, "萌化层数归零");
        assert_eq!(pet.spec.name, "成年", "形态回到最高阶");
        assert_eq!(pet.spec.stats.attack, 120, "六维回到最高阶");
        assert_eq!(pet.max_hp, pet.current_hp, "按回退后上限回满血");
        assert_eq!(pet.energy, pet.energy_cap, "能量回满");
        assert_eq!(pet.status_stacks(StatusType::Freeze), 0, "冻结不保留");
        assert!(pet.permanent_buffs.is_empty(), "永久增益清空");
        assert!(pet.permanent_debuffs.is_empty(), "永久减益清空");
        assert!(
            !pet.trait_buffs.contains_key("permanentCostReduction"),
            "赤子之心永久减能清空"
        );
        assert!(pet.skill_overrides.is_empty(), "永久威力/能耗积累清空");
        assert!(pet.persistent_power_bonuses.is_empty());
    }
}
