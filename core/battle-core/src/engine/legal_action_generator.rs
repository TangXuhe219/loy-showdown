use crate::models::battle_action::BattleAction;
use crate::models::battle_state::BattleState;

/// 能耗预览专用引擎（ADR-294 AD-3）。
///
/// 只用到 `ability_hooks`（特性能耗修正通道）+ `skill_effect_registry`，两者都由
/// **默认注册表**驱动、与具体对局实例无关（实例差异如偷取特性走 state，不挂在引擎上）；
/// `type_resolver` 不参与能耗计算，取 1.0 桩。
///
/// 为什么是 thread_local 单例：`LegalActionGenerator` 被 MCTS rollout 每步调用，
/// 每次重建会重新注册数百条技能效果（L1-015 热路径红线）。与
/// `boundary_common::state_json` 的「每次快照建一次预览引擎」同模式，但更省。
thread_local! {
    pub(crate) static PREVIEW_COST_ENGINE: crate::engine::BattleEngine =
        crate::engine::BattleEngine::new(None, None, |_t: &str, _d: &[String]| 1.0);
}

/// 合法行动生成器。
///
/// 根据当前战斗状态，生成一方所有可选的合法行动列表。
pub struct LegalActionGenerator;

impl LegalActionGenerator {
    /// 生成指定方的所有合法行动（能耗按**有效总能耗**判定，CORR-BATTLE-055）。
    ///
    /// 合法动作类型：
    /// 1. [UseSkill]：使用技能（能量 ≥ 有效能耗，且不受蓄力/冷却限制）
    /// 2. [SwitchPet]：更换精灵（目标精灵存活且非当前出战）
    /// 3. [ResonanceOnly]：仅使用共鸣魔法
    /// 4. [Wait]：等待（**仅眩晕时**产出，见下）
    ///
    /// 特殊规则：
    /// - 蓄力锁定：处于蓄力状态的精灵只能选择释放已蓄力技能或聚能
    /// - 技能冷却：冷却中的技能不可选用
    /// - 聚能：0 费状态技能始终可用
    /// - 阵亡精灵：不可换上场
    /// - skipToEnd：被标记跳过的方无合法动作
    /// - **眩晕**（`StatusType::Stun` 层数 > 0）：本回合不得使用任何技能（含聚能、
    ///   含明暗分支、含「技能+共鸣」变体）；仍可**换人**与**共鸣魔法**
    ///   （[ResonanceOnly] 独立阶段），并追加 [Wait]（用户 2026-10-31 裁定）。
    ///   眩晕跨换人保留（换下再上场仍眩晕），门条件只看当前出战精灵状态。
    pub fn generate_actions(&self, state: &BattleState, side_idx: usize) -> Vec<BattleAction> {
        PREVIEW_COST_ENGINE.with(|engine| self.generate_actions_with_engine(state, side_idx, engine))
    }

    /// 同上，**显式注入引擎**（能耗预览取注入引擎的 hooks/注册表）。
    ///
    /// 生产路径（联机裁判 / FFI / WASM 会话）应优先用本方法传入对局引擎；
    /// `generate_actions` 的 thread_local 预览引擎与默认注册表等价，仅为
    /// 单测/回放与 MCTS rollout 省构建（见文件头 `PREVIEW_COST_ENGINE`）。
    pub fn generate_actions_with_engine(
        &self,
        state: &BattleState,
        side_idx: usize,
        engine: &crate::engine::BattleEngine,
    ) -> Vec<BattleAction> {
        let side = &state.sides[side_idx];

        // 已分胜负或被标记跳过 → 无合法动作
        if state.winner.is_some() {
            return vec![];
        }
        if !side.is_alive() {
            return vec![];
        }

        let pet = side.current_pet();
        // ADR-244 D1（2026-10-31）：阵亡/脱离的**暂停态 = 该侧的一次决策**（补位），
        // 不是「无合法动作」。此前此处直接返回空集 ⇒ 军师候选恒 0、搜索在阵亡点终止
        //（「活切丝血送掉 → 强制阵亡换 X」在结构上不可表达）。
        // 候选直接取引擎 `alive_indices`——它已排除阵亡 / 占位 / 当前出战，并含
        // 「狂欢开始随机精灵只能选持有者」过滤；禁止在此重算（会丢引擎语义，L1-016）。
        // `use_resonance` 恒 false：补位发生在回合外，不与共鸣魔法同回合配对。
        //
        // 2026-12-25（A1 整局 harness 实测）：补位暂停优先于 `skip_to_end` 门。
        // 阵亡换入的新精灵会带 `skip_to_end=true`（faint_handler `skip_new_pet_to_end`）；
        // 若同一回合内再次阵亡并进入补位暂停，旧顺序先判 skip_to_end 返回空集 ⇒
        // 补位候选恒空、agent 无法选人。补位是回合外决策，不受剩余阶段跳过影响。
        if let Some(req) = state.pending_switch.as_ref() {
            if req.choice.is_none() && req.side_idx == side_idx {
                return req
                    .alive_indices
                    .iter()
                    .map(|&i| BattleAction::SwitchPet {
                        pet_index: i,
                        use_resonance: false,
                    })
                    .collect();
            }
        }
        if side.skip_to_end {
            return vec![];
        }
        // 当前精灵已阵亡且**无待决策补位**（异常态：应由 faint_handler 先设
        // pending_switch）→ 无合法动作。
        if pet.fainted {
            return vec![];
        }

        let mut actions = Vec::new();

        // 共鸣魔法是否可用
        let can_use_resonance = side.has_resonance_magic()
            && side.resonance_uses_left > 0
            && side.resonance_cooldown <= 0;

        // ── 0. 眩晕门（用户 2026-10-31 裁定，置于技能循环之前）──
        // 眩晕禁的是**技能**：本回合不产出任何 `UseSkill`（含聚能、含明暗分支、
        // 含「技能+共鸣」变体）；换人 / 共鸣魔法（独立 2.1 阶段）照常，另补 Wait。
        // 与引擎侧 `SkillPhaseResolver::phase_skill` 的 0.9 眩晕门同源语义
        // （那里 `skip_to_end` 跳过本回合技能结算）；这里提前收窄动作空间，
        // 避免 MCTS / 启发式把引擎必然丢弃的技能动作选进树（白亏一回合）。
        // 眩晕跨换人保留（`clear_switch_clearable_statuses` retain Stun），
        // 门条件只看当前出战精灵，无需额外记账。
        let has_stun = pet.status_stacks(crate::models::status_effect::StatusType::Stun) > 0;

        // ── 1. 使用技能（眩晕时整段跳过）──
        // 眩晕禁的是技能：不产出任何 `UseSkill` 变体。技能段整体抽为
        // [Self::push_skill_actions]，眩晕方不调用 ⇒ 连 `runtime_skills()` 的
        // 深克隆都不发生（L1-015 热路径无谓分配）。
        if !has_stun {
            Self::push_skill_actions(state, side_idx, pet, can_use_resonance, engine, &mut actions);
        }

        // ── 2. 更换精灵 ──
        // 禁足（switch_lock_turns > 0，石锁/流沙）：整方无法主动换人（对齐引擎
        // switch_phase_resolver 检查；此前不过滤 ⇒ MCTS/启发式会把引擎必然丢弃的
        // 非法换人动作选进树，白亏一回合——审计 P1）。
        let switch_locked = side.current_pet().switch_lock_turns > 0;
        // 「狂欢开始」随机精灵限制（规则A，2026-11-20 用户裁定）：单一实现 =
        // BattleSide::switch_in_candidates（随机宠只与持有者互换 / 普通队友在场不可
        // 换入随机宠 / 持有者阵亡永久锁死）。此前此处与 switch_phase_resolver 各写
        // 一份且 refresh/脱离路径缺失——四处口径漂移是「引擎合法动作与规定不符」的根因。
        if !switch_locked {
            for i in side.switch_in_candidates() {
                actions.push(BattleAction::SwitchPet {
                    pet_index: i,
                    use_resonance: false,
                });

                if can_use_resonance {
                    actions.push(BattleAction::SwitchPet {
                        pet_index: i,
                        use_resonance: true,
                    });
                }
            }
        }

        // ── 3. 仅使用共鸣魔法 ──
        if can_use_resonance {
            actions.push(BattleAction::ResonanceOnly);
        }

        // ── 4. 等待（仅眩晕时；非眩晕保持原有动作空间不变）──
        // 0 能耗、固定能耗、无效果；供眩晕方在「不换人 / 不开共鸣」时明确空过。
        if has_stun {
            actions.push(BattleAction::Wait);
        }

        actions
    }

    /// 技能段动作枚举（`UseSkill` 基础变体 + 共鸣变体，索引空间 = `runtime_skills`）。
    ///
    /// **眩晕方不调用本函数**（见 [Self::generate_actions] 的眩晕门）——眩晕禁的是技能，
    /// 换人 / 仅共鸣 / 等待由调用方另行产出。
    fn push_skill_actions(
        state: &BattleState,
        side_idx: usize,
        pet: &crate::models::pet_battle_state::PetBattleState,
        can_use_resonance: bool,
        engine: &crate::engine::BattleEngine,
        actions: &mut Vec<BattleAction>,
    ) {
        let is_charging = pet.charging_skill_index.is_some();
        // ── 技能枚举（眩晕门已由调用方拦截，本函数不做眩晕判断）──
        // 枚举范围 = 行动技能面（携带技能 + 通用技能「聚能」+ 夺目等授予技能 +
        // 共鸣「愿力强化」授予的「愿力冲击」，见
        // [`crate::engine::runtime_skills_for_side`]），与
        // `SkillPhaseResolver::resolve_skill_at` 同索引空间（对齐 Dart
        // LegalActionGenerator 遍历 `pet.runtimeSkills`；聚能由引擎内建注入）。
        // Empty slots filled by 翻垃圾桶 are part of the carried face. Use
        // runtime_skill_count bounds so stale replacements cannot create phantom actions.
        let runtime = pet.runtime_skills_refs();
        let wish = crate::engine::resonance_willpower_strike(state, side_idx);
        let wish_index = wish.as_ref().map(|_| runtime.len());
        for (i, base) in runtime.into_iter().chain(wish.as_ref()).enumerate() {
            if pet.vacant_morph(i) { continue; }
            // Follow resolve_skill_at for cooldowns, defense and choice expansion.
            let slot = i as i32;
            let replacement = pet.skill_replacements.as_ref().and_then(|m| m.get(&slot));
            let skill = replacement
                .or_else(|| pet.skill_morphs.as_ref().and_then(|m| m.get(&slot)))
                .or_else(|| pet.qiao_bian_morphs.as_ref().and_then(|m| m.get(&slot)))
                .unwrap_or(base);
            // 愿力冲击判定：优先 `skill_replacements`（同槽被翻垃圾桶等填充时，实际结算
            // 走替换值 ⇒ 不得再标成愿力冲击，防「标签/结算不一致」）。
            let is_wish_strike = replacement.is_none() && wish_index == Some(i);
            // 愿力冲击不可独立使用：共鸣次数耗尽 / 冷却中 ⇒ 本回合不入动作集。
            if is_wish_strike && !can_use_resonance {
                continue;
            }

            // 蓄力锁定：非蓄力持有者只能释放已蓄力技能或聚能
            if is_charging {
                let charging_idx = pet.charging_skill_index.unwrap_or(-1) as usize;
                if i != charging_idx && skill.name != "聚能"
                    && !engine.ability_hooks.can_use_any_skill_while_charging(state, side_idx)
                    && !engine.skill_effect_registry.resolve(&skill.name)
                        .is_some_and(|effect| effect.can_be_used_while_charging()) {
                    continue;
                }
            }

            // 技能冷却检查
            // 技能冷却（单通道，键 = 技能名；含「一意孤行/有求必应」与威慑/
            // 破防/上锁——同键空间 ⇒ 多来源天然叠加，用户 2026-09-25 裁定）
            if pet.blocks_devolved_skill(skill) {
                continue;
            }
            if skill.name == "疾风涡轮" || pet.skill_cooldowns.contains_key(&skill.name) {
                continue;
            }

            // 特性槽位禁用检查（对齐 Dart `isSkillSlotDisabled` 回调；官方文本用例
            // 「宝剑王牌：仅可使用1号和3号位技能」「正位宝剑：仅可以使用1号位技能」）。
            // 经全局注册表解析当前精灵特性（与 EffectContext::add_moe_stacks 同模式，
            // OnceLock 单例无逐调用重建开销）。
            let carried = pet.carried_skills_override.as_deref().unwrap_or(&pet.spec.skills);
            if i < carried.len() && crate::abilities::trait_registry_singleton()
                .resolve(pet.spec.trait_name.as_deref().unwrap_or(""))
                .map(|t| t.is_skill_slot_disabled(state, side_idx, i as i32))
                .unwrap_or(false)
            {
                continue;
            }

            // 防御技能共享锁定（对齐 Dart LegalActionGenerator 阶段3.14e）：
            // 上回合使用了任意防御技能（used_defense_last_turn）且无壁垒豁免
            // （defense_override_next_turn，壁垒应对成功置位）时，
            // 本回合所有防御技能不可用。
            if skill.is_defense()
                && pet.used_defense_last_turn
                && !pet.defense_override_next_turn
            {
                continue;
            }

            // 能量检查（聚能始终可用）
            // CORR-BATTLE-055 / ADR-294 AD-3（2026-11-06）：判定基准 = **有效总能耗**
            // （基础 + 持续性增能耗减益 + 覆写，单源 `preview_effective_energy_cost`）。
            // 修复前只比基础 `energy_cost` ⇒ 持续性增能耗在「选技能」端漏判，
            // 玩家可反复选择不可负担的技能并靠执行端兜底白嫖（报障「不用聚能一直打」）。
            // 注意：**本回合已提交**的动作在执行期被加能耗仍照常释放（扣到 0），
            // 那条兜底在 `skill_phase_resolver::resolve_energy_shortfall`，两者互不替代。
            let effective_cost = crate::engine::SkillPhaseResolver::preview_effective_energy_cost(
                state, engine, side_idx, i,
            );
            if skill.name != "聚能" && pet.energy < effective_cost {
                continue;
            }

            // ── 选择技能变体展开（CORR-BATTLE-012 批E-③ 补接，对齐 Dart
            // `_buildSkillActionVariants`；此前 skill_choice 恒 None，MCTS/AI
            // 动作空间缺选择维度）：
            // ① 固有选择技能（effect.is_choice_skill）按明/暗展开（不查询授予，
            //    避免 4 变体，对齐 Dart 阶段H3）；
            // ② A 类特性授予选择（get_granted_skill_choice）：明变体恒生成 +
            //    暗变体按 darkCostDelta 能量检查（不足则不生成，阶段H4）；
            // ③ 普通技能单变体（None，向后兼容）。
            // 共鸣变体继承 skill_choice。
            let effect = crate::abilities::skill_effect_registry_singleton()
                .resolve(&skill.name);
            let granted_choice = crate::abilities::trait_registry_singleton()
                .resolve(pet.spec.trait_name.as_deref().unwrap_or(""))
                .and_then(|t| t.get_granted_skill_choice(state, side_idx, &skill));
            let mut base_choices: Vec<Option<crate::models::skill_choice::SkillChoice>> =
                Vec::new();
            match effect.as_ref() {
                Some(e) if e.is_choice_skill() => {
                    for c in e.get_skill_choices() {
                        if c == crate::models::skill_choice::SkillChoice::Dark {
                            let surcharge = granted_choice.as_ref().map_or(0, |g| g.dark_cost_delta);
                            let cost = if matches!(skill.name.as_str(), "超声波" | "龙守望") {
                                crate::engine::SkillPhaseResolver::preview_variant_cost(state, engine, side_idx, i, true)
                            } else { effective_cost };
                            if pet.energy < cost + surcharge { continue; }
                        }
                        base_choices.push(Some(c));
                    }
                }
                _ => {
                    if let Some(grant) = granted_choice.as_ref() {
                        base_choices.push(Some(crate::models::skill_choice::SkillChoice::Light));
                        // 暗形态另付 `dark_cost_delta`（ADR-294 AD-3：同样按有效能耗判，
                        // 否则持续性增能耗会让暗形态被误判成可用）
                        if grant.dark_cost_delta <= 0
                            || pet.energy >= effective_cost + grant.dark_cost_delta
                        {
                            base_choices.push(Some(
                                crate::models::skill_choice::SkillChoice::Dark,
                            ));
                        }
                    } else {
                        base_choices.push(None);
                    }
                }
            }
            // 愿力冲击：**只出共鸣变体**（不生成裸 `use_skill`——见上方 wish_index 注释）；
            // 展示名/伤害预估由索引空间自然解析为「愿力冲击」。
            if is_wish_strike {
                for choice in &base_choices {
                    actions.push(BattleAction::UseSkill {
                        skill_index: i,
                        use_resonance: true,
                        skill_choice: *choice,
                    });
                }
                continue;
            }

            for choice in &base_choices {
                actions.push(BattleAction::UseSkill {
                    skill_index: i,
                    use_resonance: false,
                    skill_choice: *choice,
                });
            }

            // 共鸣变体（继承 skill_choice，对齐 Dart 顺序：基础在前共鸣在后）
            if can_use_resonance {
                for choice in &base_choices {
                    actions.push(BattleAction::UseSkill {
                        skill_index: i,
                        use_resonance: true,
                        skill_choice: *choice,
                    });
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::BattleSide;
    use crate::models::pet_battle_state::PetBattleState;
    use crate::models::skill_choice::SkillChoice;
    use crate::models::status_effect::StatusType;

    /// 眩晕 / 非眩晕**同构对照**场景（用户 2026-10-31「眩晕回合合法动作收窄」）：
    /// - 出战精灵：撞击（普通）+ 振翅（固有明暗选择技能）+ 内建通用技能「聚能」；
    /// - 替补精灵：可换上（验证眩晕仍可换人）；
    /// - 共鸣魔法可用（验证眩晕仍可只用共鸣）。
    fn stun_scenario(stunned: bool) -> BattleState {
        let make_spec = |id: &str, name: &str, skills: Vec<BattleSkillSpec>| BattlePetSpec {
            id: id.to_string(),
            name: name.to_string(),
            types: vec!["normal".to_string()],
            skills,
            ..Default::default()
        };
        let active_spec = make_spec(
            "p1",
            "眩晕者",
            vec![
                BattleSkillSpec {
                    id: "s0".to_string(),
                    name: "撞击".to_string(),
                    power: 40,
                    r#type: "normal".to_string(),
                    category: "physical".to_string(),
                    energy_cost: 2,
                    ..Default::default()
                },
                // 振翅 = 已注册固有选择技能（is_choice_skill → 明/暗展开）。
                BattleSkillSpec {
                    id: "zhenchi".to_string(),
                    name: "振翅".to_string(),
                    power: 0,
                    r#type: "normal".to_string(),
                    category: "status".to_string(),
                    energy_cost: 2,
                    ..Default::default()
                },
            ],
        );
        let bench_spec = make_spec(
            "p2",
            "替补",
            vec![BattleSkillSpec {
                id: "s1".to_string(),
                name: "撞击".to_string(),
                power: 40,
                r#type: "normal".to_string(),
                category: "physical".to_string(),
                energy_cost: 2,
                ..Default::default()
            }],
        );

        let mut active = PetBattleState::new(active_spec, 1, 500, 10, 10);
        if stunned {
            // 眩晕层数 > 0 = 本回合眩晕（跨换人保留由引擎 clear_switch_clearable_statuses
            // 保证，这里只构造门条件本身）。
            assert!(active.add_status(StatusType::Stun, 1));
        }
        let bench = PetBattleState::new(bench_spec, 1, 500, 10, 10);

        let mut side = BattleSide {
            pets: vec![active, bench],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        side.team_spec.resonance_magic = Some("愿力强化".to_string());
        side.resonance_uses_left = 2;

        BattleState {
            sides: vec![side, BattleSide::default()],
            turn: 1,
            ..Default::default()
        }
    }

    #[test]
    fn active_morph_drives_choices_and_cooldowns_without_moving_gather() {
        let mut state = stun_scenario(false);
        let choices = |s: &BattleState, index: usize| {
            LegalActionGenerator.generate_actions(s, 0).into_iter().filter_map(|a| match a {
                BattleAction::UseSkill { skill_index, skill_choice, use_resonance: false }
                    if skill_index == index => Some(skill_choice),
                _ => None,
            }).collect::<Vec<_>>()
        };
        let pet = state.sides[0].current_pet_mut();
        let plain = pet.spec.skills[0].clone();
        let choice = pet.spec.skills[1].clone();
        pet.qiao_bian_morphs = Some([(0, choice.clone())].into());
        assert_eq!(choices(&state, 0), vec![Some(SkillChoice::Light), Some(SkillChoice::Dark)]);
        state.sides[0].current_pet_mut().skill_cooldowns.insert(choice.name.clone(), 1);
        assert!(choices(&state, 0).is_empty());
        state.sides[0].current_pet_mut().skill_morphs = Some([(0, plain)].into());
        assert_eq!(choices(&state, 0), vec![None]);
        state.sides[0].current_pet_mut().skill_replacements = Some([(0, choice.clone()), (6, choice)].into());
        assert!(choices(&state, 0).is_empty());
        assert!(choices(&state, 6).is_empty());
        assert_eq!(choices(&state, 2), vec![None]);
    }

    /// ① 眩晕时合法动作**不含任何 `UseSkill`**——含通用技能「聚能」、含明暗选择
    /// 分支、含「技能+共鸣」变体（用户裁定：眩晕禁的是技能）。
    #[test]
    fn stun_excludes_every_use_skill_including_charge_and_choice() {
        let state = stun_scenario(true);
        // 前置：非眩晕时该场景确有聚能 + 明暗分支技能可用（证明收窄来自眩晕门）。
        assert!(
            state.sides[0]
                .current_pet()
                .runtime_skills()
                .iter()
                .any(|s| s.name == "聚能"),
            "场景应含内建通用技能「聚能」"
        );

        let actions = LegalActionGenerator.generate_actions(&state, 0);
        let use_skills: Vec<_> = actions
            .iter()
            .filter(|a| matches!(a, BattleAction::UseSkill { .. }))
            .collect();
        assert!(
            use_skills.is_empty(),
            "眩晕时不得生成任何 UseSkill（含聚能/明暗分支/共鸣变体），实际: {actions:?}"
        );
    }

    /// ② 眩晕时保留**换人**与**共鸣魔法**（ResonanceOnly 独立阶段），并追加**等待**。
    #[test]
    fn stun_keeps_switch_resonance_only_and_wait() {
        let state = stun_scenario(true);
        let actions = LegalActionGenerator.generate_actions(&state, 0);

        assert!(
            actions.iter().any(|a| matches!(
                a,
                BattleAction::SwitchPet { pet_index: 1, use_resonance: false }
            )),
            "眩晕时仍可换人，实际: {actions:?}"
        );
        assert!(
            actions.iter().any(|a| matches!(a, BattleAction::ResonanceOnly)),
            "眩晕时仍可仅使用共鸣魔法，实际: {actions:?}"
        );
        assert!(
            actions.iter().any(|a| matches!(a, BattleAction::Wait)),
            "眩晕时应追加 Wait 空动作，实际: {actions:?}"
        );
        // 换人仍可带共鸣变体（共鸣独立于技能门）。
        assert!(
            actions.iter().any(|a| matches!(
                a,
                BattleAction::SwitchPet { pet_index: 1, use_resonance: true }
            )),
            "眩晕时换人+共鸣变体应保留，实际: {actions:?}"
        );
    }

    /// ③ 非眩晕**不含 Wait**（原有动作空间不变，避免 AI 学会「白过回合」）。
    #[test]
    fn non_stun_has_no_wait() {
        let state = stun_scenario(false);
        let actions = LegalActionGenerator.generate_actions(&state, 0);

        assert!(
            !actions.iter().any(|a| matches!(a, BattleAction::Wait)),
            "非眩晕不应生成 Wait，实际: {actions:?}"
        );
        assert!(
            actions.iter().any(|a| matches!(a, BattleAction::UseSkill { .. })),
            "非眩晕应保留技能动作，实际: {actions:?}"
        );
    }

    /// 振翅 = 已注册固有选择技能（ZhenChiSkillEffect，is_choice_skill=true）。
    #[test]
    fn light_only_discount_never_leaks_to_dark_actions() {
        for name in ["超声波", "龙守望"] {
            let spec = BattlePetSpec {
                name: "test".into(), skills: vec![BattleSkillSpec {
                    name: name.into(), energy_cost: 2, category: "status".into(), ..Default::default()
                }], ..Default::default()
            };
            let side = BattleSide {
                pets: vec![PetBattleState::new(spec, 1, 500, 10, 10)], lives: 4, ..Default::default()
            };
            let mut state = BattleState { sides: vec![side.clone(), side], turn: 1, ..Default::default() };
            for (energy, off, light, dark) in [(0,0,false,false), (1,0,true,false), (2,0,true,true), (0,2,true,true)] {
                let pet = state.sides[0].current_pet_mut();
                pet.energy = energy;
                pet.trait_buffs.insert("costReduction".into(), off);
                state.phase_context.current_skill_choice = Some("dark".into());
                let actions = LegalActionGenerator.generate_actions(&state, 0);
                let can = |choice| actions.iter().any(|a| matches!(a,
                    BattleAction::UseSkill { skill_index: 0, skill_choice: Some(c), .. } if *c == choice));
                assert_eq!((can(SkillChoice::Light), can(SkillChoice::Dark)), (light, dark), "{name} {energy} {off}");
            }
        }
    }

    #[test]
    fn choice_skill_expands_to_light_and_dark_variants() {
        let spec = BattlePetSpec {
            id: "p1".to_string(),
            name: "选择者".to_string(),
            types: vec!["normal".to_string()],
            skills: vec![BattleSkillSpec {
                id: "zhenchi".to_string(),
                name: "振翅".to_string(),
                power: 0,
                r#type: "normal".to_string(),
                category: "status".to_string(),
                energy_cost: 2,
                ..Default::default()
            }],
            ..Default::default()
        };
        let pet = PetBattleState::new(spec, 1, 500, 10, 10);
        let side = BattleSide {
            pets: vec![pet],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        let state = BattleState {
            sides: vec![side, BattleSide::default()],
            turn: 1,
            ..Default::default()
        };

        let actions = LegalActionGenerator.generate_actions(&state, 0);
        let skill_choices: Vec<_> = actions
            .iter()
            .filter_map(|a| match a {
                BattleAction::UseSkill { skill_choice, .. } => Some(*skill_choice),
                _ => None,
            })
            .collect();

        assert!(
            skill_choices.contains(&Some(SkillChoice::Light))
                && skill_choices.contains(&Some(SkillChoice::Dark)),
            "固有选择技能应展开明/暗两个变体，实际: {:?}",
            skill_choices
        );
    }

    #[test]
    fn normal_skill_stays_single_none_choice_variant() {
        let spec = BattlePetSpec {
            id: "p1".to_string(),
            name: "普通".to_string(),
            types: vec!["normal".to_string()],
            skills: vec![BattleSkillSpec {
                id: "s0".to_string(),
                name: "撞击".to_string(),
                power: 40,
                r#type: "normal".to_string(),
                category: "physical".to_string(),
                energy_cost: 2,
                ..Default::default()
            }],
            ..Default::default()
        };
        let pet = PetBattleState::new(spec, 1, 500, 10, 10);
        let side = BattleSide {
            pets: vec![pet],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        let state = BattleState {
            sides: vec![side, BattleSide::default()],
            turn: 1,
            ..Default::default()
        };

        let actions = LegalActionGenerator.generate_actions(&state, 0);
        let skill_choices: Vec<_> = actions
            .iter()
            .filter_map(|a| match a {
                BattleAction::UseSkill { skill_choice, .. } => Some(*skill_choice),
                _ => None,
            })
            .collect();

        assert!(
            !skill_choices.is_empty()
                && skill_choices.iter().all(|c| c.is_none()),
            "普通技能保持单变体语义（None，不产生明/暗膨胀）；共鸣变体同为 None，实际: {:?}",
            skill_choices
        );
    }

    /// ADR-108 P1-2 回归锚：共鸣可用（携带+剩余次数+无冷却）时动作池含
    /// 技能+共鸣变体与 ResonanceOnly——MCTS/rollout 全走本生成器，共鸣变体
    /// 天然在模拟可选池（AI 侧配置接通即用，无需 rollout 专项改动）。
    #[test]
    fn resonance_available_expands_action_pool() {
        let spec = BattlePetSpec {
            id: "p1".to_string(),
            name: "携带者".to_string(),
            types: vec!["normal".to_string()],
            skills: vec![BattleSkillSpec {
                id: "s0".to_string(),
                name: "撞击".to_string(),
                power: 40,
                r#type: "normal".to_string(),
                category: "physical".to_string(),
                energy_cost: 2,
                ..Default::default()
            }],
            ..Default::default()
        };
        let pet = PetBattleState::new(spec, 1, 500, 10, 10);
        let mut side = BattleSide {
            pets: vec![pet],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        side.team_spec.resonance_magic = Some("愿力强化".to_string());
        side.resonance_uses_left = 2;
        let state = BattleState {
            sides: vec![side, BattleSide::default()],
            turn: 1,
            ..Default::default()
        };

        let actions = LegalActionGenerator.generate_actions(&state, 0);
        let has_resonance_variant = actions.iter().any(|a| matches!(
            a,
            BattleAction::UseSkill { use_resonance: true, .. }
        ));
        let has_resonance_only = actions
            .iter()
            .any(|a| matches!(a, BattleAction::ResonanceOnly));
        assert!(
            has_resonance_variant,
            "共鸣可用时应生成 技能+共鸣 变体，实际: {:?}",
            actions
        );
        assert!(has_resonance_only, "共鸣可用时应生成 ResonanceOnly");

        // 对照：未配置共鸣（剩余次数 0）→ 无共鸣动作
        let mut state2 = state.clone();
        state2.sides[0].resonance_uses_left = 0;
        let actions2 = LegalActionGenerator.generate_actions(&state2, 0);
        assert!(
            !actions2.iter().any(|a| matches!(
                a,
                BattleAction::UseSkill { use_resonance: true, .. }
            )) && !actions2
                .iter()
                .any(|a| matches!(a, BattleAction::ResonanceOnly)),
            "共鸣耗尽时不应生成共鸣动作"
        );
    }

    /// 恶血脉迪莫场景（2026-10-31 用户报障：愿力冲击不在军师合法动作 / 伤害预估里）。
    ///
    /// 出战精灵 = 4 携带技能 + 内建「聚能」+（可选）共鸣「愿力强化」授予的愿力冲击。
    /// `bloodline` = (bloodline_type, bloodline_element)；`None` = 无血脉。
    fn wish_strike_scenario(
        bloodline: Option<(&str, &str)>,
        resonance: Option<&str>,
    ) -> BattleState {
        let skill = |name: &str, element: &str, power: i32| BattleSkillSpec {
            id: format!("{name}_id"),
            name: name.to_string(),
            power,
            r#type: element.to_string(),
            category: "physical".to_string(),
            energy_cost: 2,
            ..Default::default()
        };
        let spec = BattlePetSpec {
            id: "dimo".to_string(),
            name: "迪莫".to_string(),
            types: vec!["dark".to_string()],
            bloodline_type: bloodline.map(|(t, _)| t.to_string()),
            bloodline_element: bloodline.map(|(_, e)| e.to_string()),
            // 双攻更高方 = 物攻（愿力冲击伤害类型自适应：官方「取决于精灵双攻更高的一项」）。
            stats: crate::models::battle_pet_spec::PetStatsSpec {
                attack: 120,
                magic_attack: 60,
                ..Default::default()
            },
            skills: vec![
                skill("夜袭", "dark", 60),
                skill("光刃", "light", 80),
                skill("撞击", "normal", 40),
                skill("冰爪", "ice", 55),
            ],
            ..Default::default()
        };
        let mut side = BattleSide {
            pets: vec![PetBattleState::new(spec, 1, 500, 10, 10)],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        side.team_spec.resonance_magic = resonance.map(str::to_string);
        side.resonance_uses_left = if resonance.is_some() { 2 } else { 0 };
        BattleState {
            sides: vec![side, BattleSide::default()],
            turn: 1,
            ..Default::default()
        }
    }

    /// 愿力强化 ⇔ 愿力冲击：系别血脉 + 携带共鸣 ⇒ 行动技能面末位追加「愿力冲击」
    /// （恶血脉 ⇒ 恶系变体，威力 80 / 能耗 2 / 应对状态 / 双攻取高）。
    #[test]
    fn resonance_willpower_grants_wish_strike_to_runtime_face() {
        let state = wish_strike_scenario(Some(("type", "dark")), Some("愿力强化"));
        let base_len = state.sides[0].current_pet().runtime_skills().len();
        let wish_idx = crate::engine::resonance_wish_strike_index(&state, 0)
            .expect("携带愿力强化 + 恶系血脉 ⇒ 应授予愿力冲击");
        assert_eq!(wish_idx, base_len, "愿力冲击追加在技能面末位（既有索引不移位）");

        let face = crate::engine::runtime_skills_for_side(&state, 0);
        let wish = &face[wish_idx];
        assert_eq!(wish.name, "愿力冲击");
        assert_eq!(wish.r#type, "dark", "恶血脉 ⇒ 恶系变体");
        assert_eq!(wish.power, 80, "核心版威力 80");
        assert_eq!(wish.energy_cost, 2);
        assert_eq!(wish.category, "physical", "双攻更高方 = 物攻 ⇒ 物理");
        assert_eq!(wish.counter_type, "counterStatus", "应对状态技（应对 +150%）");
        // 技能面不给「无血脉 / 首领血脉」授予
        assert!(crate::engine::resonance_wish_strike_index(
            &wish_strike_scenario(None, Some("愿力强化")),
            0
        )
        .is_none());
        assert!(crate::engine::resonance_wish_strike_index(
            &wish_strike_scenario(Some(("leader", "dark")), Some("愿力强化")),
            0
        )
        .is_none());
        // 非愿力强化其它共鸣不授予
        assert!(crate::engine::resonance_wish_strike_index(
            &wish_strike_scenario(Some(("type", "dark")), Some("进化之力")),
            0
        )
        .is_none());
    }

    /// 合法动作：愿力冲击**只出「技能＋共鸣」形态**（不产出裸 `use_skill`——否则可绕过
    /// 共鸣次数 / 冷却，变成无限 80 威力应对技）；共鸣耗尽则整条不入动作集。
    #[test]
    fn wish_strike_action_requires_resonance() {
        let state = wish_strike_scenario(Some(("type", "dark")), Some("愿力强化"));
        let wish_idx = crate::engine::resonance_wish_strike_index(&state, 0).unwrap();
        let actions = LegalActionGenerator.generate_actions(&state, 0);
        assert!(
            actions.iter().any(|a| matches!(
                a,
                BattleAction::UseSkill { skill_index, use_resonance: true, .. }
                    if *skill_index == wish_idx
            )),
            "愿力冲击应以「技能＋共鸣」出现在合法动作里，实际: {actions:?}"
        );
        assert!(
            !actions.iter().any(|a| matches!(
                a,
                BattleAction::UseSkill { skill_index, use_resonance: false, .. }
                    if *skill_index == wish_idx
            )),
            "愿力冲击不得产出裸 use_skill（共鸣次数 / 冷却是唯一来源）"
        );

        // 共鸣耗尽（次数 0）⇒ 愿力冲击整条不入动作集（仍留在技能面供预览预算）。
        let mut exhausted = state.clone();
        exhausted.sides[0].resonance_uses_left = 0;
        let actions = LegalActionGenerator.generate_actions(&exhausted, 0);
        assert!(
            !actions
                .iter()
                .any(|a| matches!(a, BattleAction::UseSkill { skill_index, .. } if *skill_index == wish_idx)),
            "共鸣耗尽时不应给出愿力冲击动作，实际: {actions:?}"
        );
        assert!(
            crate::engine::resonance_wish_strike_index(&exhausted, 0).is_some(),
            "技能面不随次数消失（索引需整回合稳定，防结算期越界）"
        );
    }

    // ── ADR-244 D1：阵亡/脱离暂停态 = 决策（补位），不是「无合法动作」──────────────
    #[test]
    fn adr244_pending_switch_enumerates_bench_as_legal_actions() {
        use crate::models::battle_state::PendingSwitchRequest;

        let mk = |name: &str| {
            let spec = BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                types: vec!["normal".to_string()],
                ..Default::default()
            };
            PetBattleState::new(spec, 1, 300, 10, 10)
        };
        let mut dead = mk("阵亡者");
        dead.fainted = true;
        let side = BattleSide {
            pets: vec![dead, mk("替补甲"), mk("替补乙")],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        let mut state = BattleState {
            sides: vec![side, BattleSide::default()],
            turn: 3,
            ..Default::default()
        };
        // 暂停态（choice=None）：候选 = 引擎 alive_indices（排除阵亡/当前出战）。
        state.pending_switch = Some(PendingSwitchRequest {
            side_idx: 0,
            alive_indices: vec![1, 2],
            is_emergency: false,
            source: "faint".to_string(),
            trigger_full_entry: false,
            is_faint: true,
            skip_new_pet_to_end: true,
            clears_stun_eligibility: false,
            choice: None,
                    ..Default::default()
                });
        let actions = LegalActionGenerator.generate_actions(&state, 0);
        assert_eq!(
            actions,
            vec![
                BattleAction::SwitchPet { pet_index: 1, use_resonance: false },
                BattleAction::SwitchPet { pet_index: 2, use_resonance: false },
            ],
            "阵亡暂停态必须枚举全部替补（不是空集）"
        );
        // 已选定（choice=Some）⇒ 不再是待决策，回到「阵亡无动作」。
        state.pending_switch.as_mut().unwrap().choice = Some(1);
        assert!(LegalActionGenerator.generate_actions(&state, 0).is_empty());
        // 2026-12-25：新精灵带 skip_to_end=true 时同回合再次进入补位暂停，仍须给出候选
        //（否则整局 harness/交互在「阵亡换入→同回合再阵亡」时无合法动作）。
        let mut skipped = state.clone();
        skipped.pending_switch.as_mut().unwrap().choice = None;
        skipped.sides[0].skip_to_end = true;
        assert_eq!(
            LegalActionGenerator.generate_actions(&skipped, 0).len(),
            2,
            "补位暂停不受 skip_to_end 门影响"
        );
        // 他侧请求不影响本侧（side_idx 不匹配）：仍按阵亡态处理（不放行替代）。
        let mut other = state.clone();
        let req = other.pending_switch.as_mut().unwrap();
        req.side_idx = 1;
        req.choice = None;
        assert!(LegalActionGenerator.generate_actions(&other, 0).is_empty());
    }
}
