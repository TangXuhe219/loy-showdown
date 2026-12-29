use crate::abilities::ability_hooks::AbilityHooks;
use crate::balance::BattleRules;
use std::sync::Arc;
use crate::abilities::skill_effect_registry::SkillEffectRegistry;
use crate::abilities::trait_aware_hooks::TraitAwareHooks;
use crate::abilities::trait_registry::TraitRegistry;
use crate::models::battle_action::BattleAction;
use crate::models::battle_event::BattleEvent;
use crate::models::battle_state::{BattleState, TurnPhase};
use crate::models::pet_battle_state::PetBattleState;
use crate::models::battle_skill_spec::BattleSkillSpec;

use super::faint_handler::FaintHandler;
use super::pre_turn_phase_resolver::PreTurnPhaseResolver;
use super::resonance_phase_resolver::ResonancePhaseResolver;
use super::switch_phase_resolver::SwitchPhaseResolver;
use super::skill_phase_resolver::SkillPhaseResolver;
use super::turn_end_phase_resolver::TurnEndPhaseResolver;
use super::transmission_calculator::TransmissionCalculator;

/// 属性克制解析器类型。
pub type TypeEffectivenessResolverFn = fn(&str, &[String]) -> f64;

/// 洛克王国 PVP 战斗引擎。
///
/// 重构后仅承担"协调者"角色：持有共享字段、提供共享方法、按顺序调用
/// 各阶段解析器。具体阶段逻辑由各 Resolver 自行实现。
///
/// 重要：BattleEngine 不再持有 BattleState。所有需要读写状态的方法
/// 均通过 `state: &mut BattleState` 参数显式传入，由调用方管理状态生命周期。
///
/// 回合流程：
///   1.9 伤害预计算 + 回合开始特性判定（executePreAction）
///   2.1 共鸣魔法 + 首领化触发
///   2.3 换人阶段
///   2.4 技能阶段（priority/speed 比较，先手后手结算）
///   2.5 回合末效果判定
///   2.6 回合+1，循环直到一方 4 点生命格扣至 0
pub struct BattleEngine {
    rules: Arc<BattleRules>,
    /// 特性触发框架（MVP 默认空实现）。
    pub ability_hooks: Box<dyn AbilityHooks>,
    /// 阵亡公共流程处理器。
    pub faint_handler: FaintHandler,
    /// 属性克制解析器（由外部注入）。
    pub type_resolver: TypeEffectivenessResolverFn,
    /// 技能效果注册表。
    pub skill_effect_registry: SkillEffectRegistry,
    /// 传动计算器。
    pub transmission_calculator: TransmissionCalculator,
}

impl BattleEngine {
    /// **死锁兜底**上限（不是规则上限）。
    ///
    /// 规则回合上限是 [`crate::models::match_format::RULE_MAX_TURNS`] = **100**
    /// （2026-12-23 新赛季：真人排位 40 / 好友 100；本引擎拿不到模式 ⇒ 用
    /// 未知模式安全上界 100，分模式出口见 `GameTurnMode::max_turns`）。
    /// 本常量保留 200 只用于「引擎本身无法推进」的病态局面兜底；
    /// 正常路径永远先命中规则上限（`turn > RULE_MAX_TURNS`）。
    /// **禁止把本常量当规则值消费**——规则值走 `MatchFormat::max_turns()`
    /// 或 `GameTurnMode::max_turns()`。
    pub const MAX_TURNS: i32 = 200;

    pub fn new(
        ability_hooks: Option<Box<dyn AbilityHooks>>,
        faint_handler: Option<FaintHandler>,
        type_resolver: TypeEffectivenessResolverFn,
    ) -> Self {
        // 生产接线（对齐 Dart 引擎行为）：未显式注入时默认使用
        // TraitAwareHooks（特性系统）+ 默认特性注册表 + 默认技能效果注册表。
        // 保证刺肤/嗜痛/贪得无厌等特性与技能效果在 ffi/wasm 生产路径生效。
        let hooks = ability_hooks.unwrap_or_else(|| {
            Box::new(TraitAwareHooks::new(TraitRegistry::default_registry()))
        });
        let handler = faint_handler.unwrap_or_else(|| {
            FaintHandler::new(Box::new(TraitAwareHooks::new(TraitRegistry::default_registry())))
        });

        Self {
            rules: Arc::new(BattleRules::UPSTREAM),
            ability_hooks: hooks,
            faint_handler: handler,
            type_resolver,
            skill_effect_registry: SkillEffectRegistry::default_registry(),
            transmission_calculator: TransmissionCalculator::default(),
        }
    }

    /// 在创建对局或批次时绑定，已有引擎和其他线程不受影响。
    pub fn with_rules(mut self, rules: Arc<BattleRules>) -> Self {
        self.ability_hooks.bind_battle_rules(Arc::clone(&rules));
        self.faint_handler.ability_hooks.bind_battle_rules(Arc::clone(&rules));
        self.skill_effect_registry.bind_parameters(Arc::clone(&rules));
        self.rules = rules;
        self
    }

    pub fn rules(&self) -> &BattleRules {
        &self.rules
    }

    /// Resolve from this battle's matrix. Older layouts keep the injected resolver.
    /// Untyped attacks and targets follow the boundary's neutral-element semantics.
    pub fn type_multiplier(&self, attack: &str, defenders: &[String]) -> f64 {
        use damage_core::ElementType;
        let Some(matrix) = self.rules().type_matrix() else {
            return (self.type_resolver)(attack, defenders);
        };
        let Some(attack) = ElementType::from_name(attack) else {
            return 1.0;
        };
        matrix.multiplier(attack, defenders.iter().filter_map(|d| ElementType::from_name(d)))
    }

    pub(crate) fn dispatch_turn_start(&self, state: &mut BattleState, side: usize) {
        self.ability_hooks.on_turn_start_with_rules(state, side, self.rules());
    }

    /// 计算精灵的实时有效速度（含能力等级 buff + 减速印记 + 条件被动）。
    ///
    /// 对齐 Dart 的 `toPetStats().speed + MarkEffectResolver.getSpeedDelta()`。
    /// 速度来源：`effective_stats().speed` + `MarkEffectResolver::get_speed_delta()`。
    /// 未注入属性（spec.stats.speed == 0）时兜底用 max_hp。
    pub fn effective_speed(&self, state: &BattleState, side_idx: usize) -> i32 {
        let pet = state.sides[side_idx].current_pet();
        if pet.spec.stats.speed <= 0 {
            return pet.max_hp;
        }
        // 条件被动加成（特性提供，如"流沙统治者"沙暴时+50速度）
        let cond = |stat: &str| -> f64 {
            if stat == "speed" {
                self.ability_hooks.get_conditional_stat_bonus(state, side_idx, "speed")
            } else {
                0.0
            }
        };
        let stats = pet.effective_stats(&cond);
        // 骰子速度固定值通道（「游戏的本质」S5，ADR-303：+50 固定值，
        // 对齐 MarkEffectResolver::get_speed_delta 的「effective_stats 之外的
        // 速度 delta」先例）。
        stats.speed + state.dice_speed_flat(side_idx) as i32
            + crate::engine::mark_effect_resolver::MarkEffectResolver::get_speed_delta(state, side_idx)
    }

    /// 按速度降序排序（速度快在前）。
    ///
    /// 速度来源：`effective_speed()`（实时属性 + 减速印记 + 条件被动），
    /// 对齐 Dart `toPetStats().speed + getSpeedDelta()`。
    ///
    /// 同速平局（官方 2026-09 更新公告第 4 条 b：速度相同时按随机顺序触发
    /// 各类效果）：使用与 `SkillPhaseResolver::resolve_skill_order` 同款
    /// 伪随机（回合号 + 双方实例 ID 熵源），引擎全局确定性——同状态重复
    /// 推演结果一致，服务端裁判与 AI 搜索可复现。仅对前两名同速生效
    /// （当前引擎恒为双方对战，2 元素输入）。
    pub fn sort_by_speed(&self, state: &BattleState, side_indices: &[usize]) -> Vec<usize> {
        let mut result = side_indices.to_vec();
        result.sort_by(|&a, &b| {
            let speed_a = self.effective_speed(state, a);
            let speed_b = self.effective_speed(state, b);
            speed_b.cmp(&speed_a)
        });
        if result.len() >= 2 {
            let a = result[0];
            let b = result[1];
            if self.effective_speed(state, a) == self.effective_speed(state, b) {
                // 同速随机（2026-10-05 修订 v3）：改走对局种子 mix_seed——保密熵源
                // = rng_seed（绑定层播种，实战真实随机）；旧内联「turn+实例ID」哈希
                // 局内可推算，不是随机（CORR-BATTLE-001 修订）。站点盐 0x5EED_0001。
                let seed = crate::engine::pseudo_random::mix_seed(state, 0x5EED_0001);
                if seed % 2 == 1 {
                    result.swap(0, 1);
                }
            }
        }
        result
    }

    /// 带回复拦截链的回复操作（对齐 Dart `PetBattleState.heal` 在
    /// `withEnergyAndHealCallback` 包裹期间的完整行为）。
    ///
    /// 仅当 [BattleState::heal_hook_side] 标记为 [side_idx]（即由
    /// [AbilityHooks::with_energy_and_heal_callback] 激活拦截）时执行拦截链：
    /// 1. [AbilityHooks::on_before_heal]（戏耍拦截所有来源回复）→ true 时返回 0
    /// 2. [AbilityHooks::on_before_life_steal_heal]（仅 [is_life_steal]）→ true 时返回 0
    /// 3. 实际回复 [PetBattleState::heal]
    /// 4. [AbilityHooks::on_healed] 通知（系统发育/贪得无厌等回复后监听）
    ///
    /// 未激活拦截时直接回复（与旧行为一致）。返回实际回复量。
    pub fn heal_with_interception(
        &self,
        state: &mut BattleState,
        side_idx: usize,
        amount: i32,
        is_life_steal: bool,
    ) -> i32 {
        self.heal_from(state, side_idx, amount, is_life_steal,
            if is_life_steal { "life_steal" } else { "heal" })
    }

    pub(crate) fn heal_from(&self, state: &mut BattleState, side_idx: usize, amount: i32,
                           is_life_steal: bool, source: &str) -> i32 {
        let interception_active = state.heal_hook_side == Some(side_idx);
        if interception_active && self.ability_hooks.on_before_heal(state, side_idx, amount) {
            return 0;
        }
        if interception_active
            && is_life_steal
            && self.ability_hooks.on_before_life_steal_heal(state, side_idx, amount)
        {
            return 0;
        }
        let actual = state.sides[side_idx].current_pet_mut().heal(amount);
        if actual > 0 {
            state.add_event(BattleEvent::Healing {
                pet_id: state.sides[side_idx].current_pet().spec.id.clone(),
                source: source.into(), amount: actual,
            });
        }
        if interception_active {
            self.ability_hooks.on_healed(state, side_idx, amount, actual);
        }
        actual
    }

    /// 带能量获得通知的能量操作（对齐 Dart `PetBattleState.gainEnergy` 在
    /// `withEnergyAndHealCallback` 包裹期间的完整行为）。
    ///
    /// 仅当 [BattleState::heal_hook_side] 标记为 [side_idx] 时执行
    /// [AbilityHooks::on_energy_gained] 通知（系统发育等获得能量监听）。
    /// 返回实际获得的能量（封顶后的差值）。
    pub fn gain_energy_with_interception(
        &self,
        state: &mut BattleState,
        side_idx: usize,
        amount: i32,
    ) -> i32 {
        let interception_active = state.heal_hook_side == Some(side_idx);
        let before = state.sides[side_idx].current_pet().energy;
        state.sides[side_idx].current_pet_mut().gain_energy(amount);
        let gained = state.sides[side_idx].current_pet().energy - before;
        if interception_active && gained > 0 {
            self.ability_hooks.on_energy_gained(state, side_idx, gained);
        }
        gained
    }

    /// 计算单次技能伤害。
    ///
    /// 委托 damage-core 的 calculateDamage 公式（真实伤害链路）。
    /// 前置条件：`BattlePetSpec.stats` 已注入六项属性（FFI 快照桥负责注入）。
    /// 兜底：stats 未注入（全 0）时退回原骨架 maxHp 比值公式，保证引擎不崩。
    ///
    /// 实时属性：伤害使用 [PetBattleState::effective_stats] 聚合后的
    /// 实时属性（能力等级 buffs ±10%/层 + 条件被动加成），而非静态快照，
    /// 使连击逐段结算时每段能吃到段间 buff 变化（如嗜痛双攻+40%）。
    ///
    /// [conditional_stat_bonus]：条件被动加成查询回调（参数为 side_idx 与
    /// 通道名），由调用方注入。引擎主路径经 [AbilityHooks::get_conditional_stat_bonus]
    /// 查询当前精灵特性；battle-ai 等无 state 上下文的调用方传 `&|_, _| 0.0`。
    /// **触发进化之力（首领化）**——单一实现（用户 2026-11-11「确认即变形」口径）。
    ///
    /// 从 `resonance_phase_resolver::phase_resonance_and_leader` 的 `"evolution_power"`
    /// 分支抽出。原分支里的 `return process_faints(...)` 是**阶段函数返回**，这里改成本方法的
    /// **返回值**：`true` = 分支进化待选方向，调用方须暂停本阶段。
    ///
    /// 返回：`true` = 已写 `pending_evolution_direction`（等玩家选方向）；
    /// `false` = 已直接首领化，或失败（非首领血脉/已最高阶/已在首领形态，日志已记）。
    pub fn activate_evolution_power(&self, state: &mut BattleState, side_idx: usize) -> bool {
        let i = side_idx;
        let player_name = state.sides[i].player_name().to_string();
        let pet_name = state.sides[i].current_pet().spec.name.clone();

        // 进化之力 = 触发首领化（Rust 端无退化链数据，走 transform_to_leader 兼容路径）。
        // 分支进化（对齐 Dart 2026-07-27）：多首领形态且尚未首领化 ⇒ 挂 pending 等选方向。
        let is_branch_evolution = state.sides[i].current_pet().spec.has_branch_evolution;
        if is_branch_evolution && !state.sides[i].current_pet().is_leader_transformed {
            let pet_id = state.sides[i].current_pet().spec.id.clone();
            let directions = state.sides[i]
                .current_pet()
                .spec
                .leader_forms
                .clone()
                .unwrap_or_default();
            state.pending_evolution_direction =
                Some(crate::models::battle_state::PendingEvolutionDirection {
                    side_idx: i,
                    pet_id,
                    directions,
                    choice: None,
                });
            state.add_log(format!(
                "  {} 触发进化之力，{} 拥有多个首领形态，等待选择进化方向",
                player_name, pet_name
            ));
            return true;
        }

        let pet_id = state.sides[i].current_pet().spec.id.clone();
        let success = state.sides[i].current_pet_mut().transform_to_leader();
        if success {
            state.add_log(format!("  {} 触发首领化！", pet_name));
            state.add_event(BattleEvent::LeaderTransform {
                player_id: state.sides[i].player_id().to_string(),
                pet_id,
            });
            // 首领化瞬间特性 hook（如地脉馈赠 +10 能量）
            self.ability_hooks.on_leader_transform(state, i);
            // 首领化「算作上场」（ADR-108 P0-2）：触发入场特性 + 对方响应特性。
            let current_idx = state.sides[i].current_idx;
            self.ability_hooks.on_switch_in(
                state,
                i,
                current_idx,
                crate::abilities::r#trait::EntryType::Active,
            );
        } else {
            let pet = state.sides[i].current_pet();
            if pet.is_leader_transformed {
                state.add_log(format!("  {} 已在首领形态，无法进化", pet_name));
            } else {
                state.add_log(format!("  {} 非首领血脉或已在最高阶，无法进化", pet_name));
            }
        }
        false
    }

    /// **开局回合前传动**（2026-11-11 用户口径：第 1 回合选技能前就应有传动阶段）。
    ///
    /// 委托 `PreTurnPhaseResolver::apply_opening_transmission`（1.7+1.8 一次 +
    /// 置位 `opening_transmission_applied`，首次 `execute_pre_action` 跳过两段传动防双传）。
    /// 由 `battle_session::start`（wasm/FFI）调用；直接构造状态的路径不调用，行为不变。
    pub fn apply_opening_transmission(&self, state: &mut BattleState) {
        PreTurnPhaseResolver::apply_opening_transmission(state, self);
    }

    /// 参数 `power_percent_delta` = **常规威力百分比合计**（天气/常驻/技能条件/印记/
    /// 特性百分比/特性威力修正；彼此**加法**合并进第一乘区）；参数
    /// `counter_power_percent_delta` = **应对成功独立乘区**（如愿力冲击 +150%、
    /// 滚雪球 +100%；与常规乘区相乘）。ADR-561：60 局 Table2 实证 顺风+扇风为加法
    /// （334=75×2.0×…），而 愿力冲击应对 1.5× 与顺风仍相乘（534=80×1.5×2.5×…）。
    #[allow(clippy::too_many_arguments)]
    pub fn calculate_skill_damage(
        &self,
        attacker: &PetBattleState,
        defender: &PetBattleState,
        skill: &BattleSkillSpec,
        attacker_idx: usize,
        defender_idx: usize,
        conditional_stat_bonus: &dyn Fn(usize, &str) -> f64,
        power_percent_delta: f64,
        counter_power_percent_delta: f64,
        type_modifier_override: Option<f64>,
        incoming_damage_modifier: f64,
        trait_fixed_power_delta: i32,
        skill_power_multiplier: f64,
        // ADR-334：伤害推演采集（None = 不采集，热路径零分配）。
        derivation_out: Option<&mut crate::models::damage_derivation::DamageDerivation>,
    ) -> i32 {
        // 状态/防御技能不造成伤害（对齐 Dart _resolveSkill 早返回）。
        // 注意：0 威力攻击技能不走此早退——经 fixedPowerDelta 通道补威力后
        // 正常出伤（P0-6 修复：钢钻/六自由度/钢铁洪流等位置加成技能此前恒 0 伤害；
        // damage-core 内部对 basePowerZone <= 0 / effectivePower <= 0 有零伤害兜底，
        // 与 Dart damage_core 逐行一致）
        if skill.is_status() || skill.is_defense() {
            return 0;
        }
        // 兜底：stats 未注入（属性全 0）→ 原骨架公式（maxHp 比值）
        let a = &attacker.spec.stats;
        let d = &defender.spec.stats;
        if a.attack <= 0 && a.magic_attack <= 0 && d.defense <= 0 && d.magic_defense <= 0 {
            let atk = attacker.max_hp as f64;
            let def = defender.max_hp as f64;
            return ((skill.power as f64 * (atk / def.max(1.0))).floor() as i32).max(1);
        }
        use damage_core::{BattleContext, RoundingMode, Skill, SkillCategory};

        // 实时属性聚合：条件被动加成按 side 查询（攻击方/防守方各自查自己的通道）
        let cond_attacker = |stat: &str| conditional_stat_bonus(attacker_idx, stat);
        let cond_defender = |stat: &str| conditional_stat_bonus(defender_idx, stat);
        // DBT-ENGINE-052：游戏把能力等级 / 条件加成倍率作为**不取整**修饰符乘进伤害公式
        // （语料 66:0）。伤害用「未乘倍率的整数面板 + 通道倍率」：攻方倍率 ÷ 守方倍率进
        // `attack_defense_rank_modifier` 乘区（属于 display_power 的一部分）；`effective_stats`
        // （取整）仍供速度 / 展示 / 条件判断使用。
        let (attacker_stats, attacker_mult) = attacker.effective_damage_base(&cond_attacker);
        let (defender_stats, defender_mult) = defender.effective_damage_base(&cond_defender);

        let category = match skill.category.as_str() {
            "physical" => SkillCategory::Physical,
            "magical" => SkillCategory::Magical,
            _ => return 0,
        };
        // 攻防等级系数：与游戏 `calculate_attack_defense_rank_modifier` 同式——
        // 分子 = 1 + 攻方提升 + 守方降低；分母 = 1 + 攻方降低 + 守方提升。
        // 旧实现用「攻方倍率 ÷ 守方倍率」会把攻方 +100% 与守方 -30% 乘成 2.6（应 2.3），
        // 或攻方 -20% 与守方 +70% 乘成 0.4902（应 0.5263）——317345 T12/T13 扇风、
        // T23 藤绞 与大量负/正等级混合组三例印证。
        let rank_modifier = match category {
            SkillCategory::Physical => damage_core::calculate_attack_defense_rank_modifier(
                attacker_mult.attack_increase,
                defender_mult.defense_decrease,
                attacker_mult.attack_decrease,
                defender_mult.defense_increase,
            ),
            SkillCategory::Magical => damage_core::calculate_attack_defense_rank_modifier(
                attacker_mult.magic_attack_increase,
                defender_mult.magic_defense_decrease,
                attacker_mult.magic_attack_decrease,
                defender_mult.magic_defense_increase,
            ),
        };
        // 克制倍率：外部 override 优先，否则用注入的 type_resolver（ffi 接真实克制表）
        let type_modifier = match type_modifier_override {
            Some(m) => m,
            None => self.type_multiplier(&skill.r#type, &defender.spec.types),
        };
        // 本系加成：技能属性 ∈ 攻击者属性 → 1.25（洛克王国规则）
        let same_type = if attacker.spec.types.iter().any(|t| t == &skill.r#type) {
            self.rules().param_f64(146, 1.25)
        } else {
            1.0
        };
        // Preserve full immunity in both the calculation and its derivation.
        let incoming_damage_modifier = if incoming_damage_modifier <= 0.0 {
            0.0
        } else {
            incoming_damage_modifier.max(self.rules().param_f64(137, 0.01))
        };
        let context = BattleContext::new(
            // 战斗内等级（ADR-202 B3）：优先运行时覆写（恶龙的奢望/荒芜之噬的
            // 等级±），未覆写回退静态 spec.level。
            attacker.battle_level().max(1),
            trait_fixed_power_delta,
            power_percent_delta,
            counter_power_percent_delta,
            same_type,
            type_modifier,
            rank_modifier,
            incoming_damage_modifier,
            RoundingMode::Normal,
        );
        let result = damage_core::calculate_damage_with_formula(self.rules().damage_formula(),
            &attacker_stats,
            &defender_stats,
            &Skill::new(
                &skill.name,
                (skill.power as f64 * skill_power_multiplier).floor() as i32,
                category,
            ),
            &context,
        );
        // ADR-334：采集「公式输入 + 公式分步」。通道归因由调用方（resolver）在累加点追加，
        // 因为那些通道在 resolver 侧才可见（天气/应对/印记/迸发/特性…）。
        if let Some(out) = derivation_out {
            out.inputs = crate::models::damage_derivation::DamageInputsView {
                battle_level: attacker.battle_level().max(1),
                base_power: (skill.power as f64 * skill_power_multiplier).floor() as i32,
                fixed_power_delta: trait_fixed_power_delta,
                power_percent_delta,
                // 特性**百分比** / 特性修正子集由调用方（resolver / preview）回填；
                // 两者现均并入第一乘区（常规合计），第二乘区是 counter 字段。
                trait_power_percent_delta: 0.0,
                trait_power_modifier_delta: 0.0,
                counter_power_percent_delta,
                same_type_modifier: same_type,
                type_modifier,
                attack_defense_rank_modifier: rank_modifier,
                incoming_damage_modifier: incoming_damage_modifier,
            };
            out.formula = crate::models::damage_derivation::DamageFormulaView {
                base_power_zone: result.breakdown.base_power_zone,
                effective_power: result.breakdown.effective_power,
                display_power: result.breakdown.display_power,
                attack_value: result.breakdown.attack_value,
                defense_value: result.breakdown.defense_value,
                level_coefficient: result.breakdown.level_coefficient,
                raw_damage: result.breakdown.raw_damage,
                damage: result.damage,
            };
        }
        // 不做最低伤害钳制（对齐 Dart battle_engine.dart:764 直接 return result.damage，
        // P1-#2 一并修复）：0 威力无加成 / 全减伤等场景伤害应为 0，
        // 调用方按 mainDamage > 0 守卫跳过 takeDamage。
        result.damage
    }

    /// 执行操作选择前的准备阶段（1.5 + 1.6 + 1.7 + 1.8 + 1.9）。
    ///
    /// 在玩家选择操作**之前**调用，执行五个准备阶段：
    /// 1. 1.5 复活扫描
    /// 2. 1.6 回合开始变形
    /// 3. 1.7 传动前特性
    /// 4. 1.8 传动（含 onAfterTransmission）
    /// 5. 1.9 伤害预计算 + 回合开始特性
    ///
    /// 返回值语义：
    /// - **true**：已分胜负或超过最大回合数，调用方应终止流程。
    /// - **false**：未分胜负。调用方需进一步检查 [Self::is_paused]：
    ///   - 已暂停（pending_switch 有值且 choice=None）：**阵亡暂停**，
    ///     1.8/1.9 回合开始特性致死，等待玩家选择替换精灵。调用方应推送
    ///     换人请求，玩家选好后设置 choice 并重新调用本方法恢复。
    ///   - 未暂停：正常完成，调用方可推送 EvtAwaitAction 让玩家选择操作。
    ///
    /// 暂停-恢复（对齐 Dart `isPreTurnResuming`，2026-08-23）：
    /// - 恢复模式判定：pending_switch 有值且 choice 已设置。
    /// - 恢复时先调用 complete_faint_switch / complete_force_switch 完成换人，
    ///   跳过回合日志/首回合入场/1.5~1.9（已执行，PreTurnPhaseResolver
    ///   skip_turn_start=true 整体跳过，避免重复触发回合开始特性）。
    pub fn execute_pre_action(&self, state: &mut BattleState) -> bool {
        self.bind_state_parameters(state);
        let round = state.turn;
        let out = self.execute_pre_action_inner(state);
        Self::note_death_rounds(state, round);
        out
    }

    /// 维护 `PetBattleState::death_round`（issue #187 后续 · structural 回灌安全启用）：
    /// 步进进入时的回合号由调用方捕获；步进结束（含暂停 / 分胜负 / 提前返回）后扫描
    /// 双方全部精灵——阵亡且未记回合 ⇒ 记本回合号；活着 ⇒ 清空（复活后不再算死亡）；
    /// 已有更早死亡回合的阵亡宠保留原值（不覆盖）。`fainted_turn` 语义不动。
    fn note_death_rounds(state: &mut BattleState, round: i32) {
        for side in &mut state.sides {
            for pet in &mut side.pets {
                if pet.fainted {
                    if pet.death_round.is_none() {
                        pet.death_round = Some(round);
                    }
                } else {
                    pet.death_round = None;
                }
            }
        }
    }

    fn execute_pre_action_inner(&self, state: &mut BattleState) -> bool {
        // 已分胜负或超过最大回合数，直接返回
        if state.winner.is_some() {
            return true;
        }
        // ── 阵容未揭示暂停的**恢复点**（2026-11-10 报错 61）──
        //
        // 阵亡结算发现「无可换真身但仍有占位槽」时会挂起（不判负，见 faint_handler）。
        // 协议后续揭示新精灵（`battle_upsert_creature` 把占位槽翻成真身）后，候选出现
        // ⇒ 自动补换人并解除暂停，推演续跑；仍无候选 ⇒ 保持挂起（返回 true = 本回合
        // 不推进，但 winner 仍为 None，`finished` 不会变 true）。
        if let Some(req) = state.pending_switch.as_ref() {
            if req.source == crate::truth_winner::LINEUP_UNREVEALED_SOURCE {
                let side_idx = req.side_idx;
                // 规则A：恢复补位同用阵亡补位候选（随机宠只与持有者互换/持有者阵亡锁死）。
                let candidates = state.sides[side_idx].faint_switch_candidates();
                if candidates.is_empty() {
                    return true;
                }
                state.pending_switch = None;
                let side_name = state.sides[side_idx].player_name();
                state.add_log(format!("  ▶ {side_name} 阵容已补充揭示，恢复推演"));
                self.faint_handler
                    .complete_faint_switch(state, side_idx, candidates[0]);
            }
        }
        if state.turn > self.rules().param_i32(556, crate::models::match_format::RULE_MAX_TURNS) {
            // 达到规则回合上限（ADR-298 D1：50，全模式统一）：按生命格判定胜负。
            // 注意不是 MAX_TURNS（200 = 纯死锁兜底，正常永远晚于本分支）。
            state.add_log(format!(
                "⚠️ 达到规则回合上限 {}，按生命格判定胜负",
                self.rules().param_i32(556, crate::models::match_format::RULE_MAX_TURNS)
            ));
            let lives0 = state.sides[0].lives;
            let lives1 = state.sides[1].lives;
            if lives0 > lives1 {
                state.winner = Some(0);
            } else if lives1 > lives0 {
                state.winner = Some(1);
            } else {
                // 生命格相同：按当前精灵 HP 比例判定
                let hp0 = state.sides[0].current_pet().current_hp as f64
                    / state.sides[0].current_pet().max_hp as f64;
                let hp1 = state.sides[1].current_pet().current_hp as f64
                    / state.sides[1].current_pet().max_hp as f64;
                if hp0 > hp1 {
                    state.winner = Some(0);
                } else if hp1 > hp0 {
                    state.winner = Some(1);
                } else {
                    // 完全相同：按 turn 确定性判定
                    state.winner = Some((state.turn % 2) as usize);
                }
            }
            return true;
        }

        // 暂停-恢复：阵亡暂停恢复模式（isPreTurnResuming）。
        // 当 1.8/1.9 回合开始特性致死并暂停后（process_faints 设置 pending_switch，
        // choice=None），玩家选择替换精灵，驱动层设置 choice 后重新调用本方法。
        // 此时需要：
        // 1. 调用 complete_faint_switch / complete_force_switch 完成换人
        // 2. 跳过已执行部分（回合日志、首回合入场、1.5~1.8）
        // 3. 重跑 1.9 阵亡检查（处理双方同时阵亡时第二方的阵亡）
        let is_pre_turn_resuming = state.pending_switch.is_some()
            && state.pending_switch.as_ref().unwrap().choice.is_some();
        if is_pre_turn_resuming {
            let req = state.pending_switch.take().unwrap();
            let choice = req.choice.unwrap();
            if req.is_faint {
                // 阵亡换人：不触发 onSwitchOut（阵亡精灵已无 buff 可传递）
                self.faint_handler.complete_faint_switch(state, req.side_idx, choice);
            } else {
                // 脱离换人（executePreAction 中理论上不会出现，对称处理以防扩展）
                self.faint_handler.complete_force_switch(
                    state,
                    req.side_idx,
                    choice,
                    req.trigger_full_entry,
                    req.skip_new_pet_to_end,
                    req.clears_stun_eligibility,
                );
            }
        }

        // 回合日志（仅非恢复模式输出，避免恢复时重复打印）
        if !is_pre_turn_resuming {
            state.add_log(format!(
                "═══ 行动回合 {} | 自然回合 {} ═══",
                state.turn,
                state.natural_round
            ));
        }

        // 首回合：为双方初始精灵补调 onSwitchIn（entryType: initial）。
        // 恢复模式（isPreTurnResuming）跳过，避免重复触发首回合入场。
        if state.turn == 1 && !is_pre_turn_resuming {
            for i in 0..2 {
                self.ability_hooks.on_switch_in(
                    state,
                    i,
                    state.sides[i].current_idx,
                    crate::abilities::r#trait::EntryType::Initial,
                );
                // 首回合初始精灵记录迸发入场回合
                state.sides[i].current_pet_mut().burst_entry_turn = state.turn;
                // 阶段3.6：首回合首发入场时触发被动监听 invokeInitialEntry
                // 典型应用：落雷 — 每次入场时本技能威力+40
                self.skill_effect_registry.invoke_initial_entry(state, i, state.turn);
            }
        }

        // 执行 PreTurnPhaseResolver（1.5 ~ 1.9）。
        // 恢复模式（skip_turn_start=true）跳过 1.5~1.8，仅重跑 1.9 阵亡检查。
        if PreTurnPhaseResolver::resolve(state, self, is_pre_turn_resuming) {
            // 1.9 回合开始特性可能致死：process_faints 暂停（pending_switch 已设
            // 但 winner 仍为 None）——标记暂停阶段为 PreTurn（供恢复路径区分），
            // 返回 false（不是真正分胜负），调用方检查 is_paused。
            if Self::is_paused(state) {
                state.current_turn_phase = TurnPhase::PreTurn;
                return false;
            }
            return true; // 真正分胜负
        }

        // 保险检查胜负
        state.winner.is_some()
    }

    /// 检测引擎是否处于暂停（等待玩家选择替换精灵）。
    ///
    /// 暂停条件：[BattleState::pending_switch] 非 null 且 choice 为 null。
    /// 由 [Self::execute_turn] / [Self::execute_pre_action] 在每个可能暂停的
    /// 阶段后检查，也由驱动层（FFI step/step_both）判断是否需要推送换人请求。
    pub fn is_paused(state: &BattleState) -> bool {
        state.pending_switch.is_some()
            && state.pending_switch.as_ref().unwrap().choice.is_none()
    }

    /// 执行操作选择后的回合阶段（2.1 ~ 2.6）。
    ///
    /// [action0] 为 sides[0] 的行动，[action1] 为 sides[1] 的行动。
    /// 返回胜者索引（0/1）或 None（未分胜负，**含暂停**——调用方需检查
    /// [Self::is_paused] / pending_evolution_direction 判断是否等待玩家选择）。
    ///
    /// 完整流程：2.1 共鸣魔法 → 2.3 换人 → 2.4 技能
    /// → 2.5 回合末 → 2.6 回合+1
    ///
    /// 暂停-恢复机制（对齐 Dart `isResuming`，2026-08-23）：
    /// - **暂停**：某阶段内 process_faints / consume_pending_switch_out 设置
    ///   pending_switch（choice=None），或 2.1 分支进化设置
    ///   pending_evolution_direction（choice=None）→ 本方法返回 None，
    ///   驱动层推送选择请求。
    /// - **恢复**：驱动层设置 choice 后携带**原始动作**重新调用本方法：
    ///   1. 检测恢复模式（pending_switch.choice 有值）→ 按 is_faint 调用
    ///      complete_faint_switch / complete_force_switch 完成换人
    ///   2. 检测进化方向恢复（pending_evolution_direction.choice 有值）→
    ///      校验 pet_id 未换人后应用首领化（transform_to_leader + on_leader_transform）
    ///   3. 根据 current_turn_phase 从对应阶段继续（跳过已执行阶段）
    /// - 技能阶段内部用 turn_resume_step（6/7/8）记录步骤级恢复点，避免
    ///   恢复时重复执行已结算的技能（对齐 Dart turnResumeStep）。
    pub fn execute_turn(
        &self,
        state: &mut BattleState,
        action0: BattleAction,
        action1: BattleAction,
    ) -> Option<usize> {
        self.bind_state_parameters(state);
        let round = state.turn;
        let out = self.execute_turn_inner(state, action0, action1);
        Self::note_death_rounds(state, round);
        out
    }

    fn execute_turn_inner(
        &self,
        state: &mut BattleState,
        action0: BattleAction,
        action1: BattleAction,
    ) -> Option<usize> {
        // 保险检查：已分胜负直接返回
        if state.winner.is_some() {
            return state.winner;
        }

        let actions = [action0, action1];

        // ── 恢复模式 1：强制换人暂停恢复（pending_switch.choice 已设置） ──
        //
        // 暂停时 choice == None，恢复时驱动层设置 choice。恢复流程：
        // 1. 按 is_faint 调用对应完成方法（阵亡换人不触发 onSwitchOut；
        //    脱离换人触发 onSwitchOut 并传递 triggerFullEntry 等字段）
        // 2. 清除 pending_switch
        // 3. 下方根据 current_turn_phase 从对应阶段继续
        let is_resuming = state.pending_switch.is_some()
            && state.pending_switch.as_ref().unwrap().choice.is_some();
        if is_resuming {
            let req = state.pending_switch.take().unwrap();
            let choice = req.choice.unwrap();
            if req.is_faint {
                self.faint_handler.complete_faint_switch(state, req.side_idx, choice);
            } else {
                self.faint_handler.complete_force_switch(
                    state,
                    req.side_idx,
                    choice,
                    req.trigger_full_entry,
                    req.skip_new_pet_to_end,
                    req.clears_stun_eligibility,
                );
            }
        }

        // ── 恢复模式 2：分支进化方向暂停恢复（choice 已设置） ──
        //
        // 暂停时 choice == None，恢复时驱动层设置 choice。恢复流程：
        // 1. 校验精灵未换人（pet_id 一致，对齐 Dart）
        // 2. 应用首领化（Rust 引擎无退化链数据，走 transform_to_leader 兼容路径）
        // 3. 触发 on_leader_transform hook（如"地脉馈赠" +10 能量）
        // 4. 清除 pending_evolution_direction，从 2.1 继续
        let is_evolution_resuming = state.pending_evolution_direction.is_some()
            && state.pending_evolution_direction.as_ref().unwrap().choice.is_some();
        if is_evolution_resuming {
            let req = state.pending_evolution_direction.take().unwrap();
            let choice = req.choice.unwrap_or(0);
            let side_idx = req.side_idx;
            let pet_id = req.pet_id.clone();
            // 校验：恢复时精灵未换人（petId 一致）
            if state.sides[side_idx].current_pet().spec.id == pet_id {
                // 方向感知首领化：按玩家所选方向应用对应首领形态（特性/名称/属性，
                // 对齐 Dart effectiveTraitName/_branchLeaderForm）。
                let success = state.sides[side_idx]
                    .current_pet_mut()
                    .transform_to_leader_with_direction(Some(choice));
                let player_name = state.sides[side_idx].player_name().to_string();
                if success {
                    let name = state.sides[side_idx].current_pet().spec.name.clone();
                    state.add_log(format!(
                        "  {} {} 进化成功！（方向索引:{}）",
                        player_name, name, choice
                    ));
                    // 9D-3（2026-09-10）：分支进化恢复路径补发 LeaderTransform——
                    // 直接路径（resonance_phase_resolver）已发，此处补齐恢复模式，
                    // 两条路径事件对齐（pet_id 已在上方与当前精灵校验一致）。
                    state.add_event(BattleEvent::LeaderTransform {
                        player_id: state.sides[side_idx].player_id().to_string(),
                        pet_id: pet_id.clone(),
                    });
                    self.ability_hooks.on_leader_transform(state, side_idx);
                    // 首领化「算作上场」触发入场特性（ADR-108 P0-2，与直接路径
                    // resonance_phase_resolver 收口对齐：迪莫四方向分支首领化恢复
                    // 后按所选形态特性触发入场效果）
                    let current_idx = state.sides[side_idx].current_idx;
                    self.ability_hooks.on_switch_in(
                        state,
                        side_idx,
                        current_idx,
                        crate::abilities::r#trait::EntryType::Active,
                    );
                } else {
                    state.add_log(format!(
                        "  {} 进化失败（非首领血脉或已在最高阶）",
                        player_name
                    ));
                }
            }
        }

        // ── 恢复模式 3：技能重选 / 共鸣魔法暂停恢复（2.1 后暂停在 switchPhase） ──
        //
        // 暂停时 current_turn_phase == SwitchPhase（由下方暂停检测设置）。
        // 恢复条件：无强制换人 / 进化方向待选（choice 均已处理），且技能重选标志
        // 已被驱动层清除（rechoose_skill）或从未设置（共鸣暂停）。
        // 对齐 Dart isSkillReselection / isResonancePauseResume：恢复时从 switchPhase
        // 继续（跳过已执行的 2.1，避免重复触发共鸣魔法 / 首领化）。
        let is_phase_resuming = !is_resuming
            && !is_evolution_resuming
            && state.current_turn_phase == TurnPhase::SwitchPhase
            && !state.needs_skill_reselection
            && state.pending_switch.is_none()
            && state.pending_evolution_direction.is_none();
        // 共鸣魔法暂停恢复：清除暂停请求标志（暂停点保留该标志供驱动层识别
        //「共鸣暂停」态；恢复时动作可能仍携带 use_resonance=true，须先清除，
        // 避免下方共鸣暂停检测再次触发造成死循环——对齐 Dart 暂停时清除语义）。
        if is_phase_resuming {
            state.pause_after_resonance = false;
        }

        // ── 阶段起点：恢复模式从 current_turn_phase 继续，正常模式从头 ──
        let start_phase = if is_resuming || is_evolution_resuming || is_phase_resuming {
            state.current_turn_phase
        } else {
            TurnPhase::None
        };

        // 2.1 共鸣魔法 + 首领化（分支进化方向暂停在此发生；
        // 共鸣效果本身不致死，但入场/进化特性可能致死 → 阵亡暂停检测）
        if start_phase.index() <= TurnPhase::Resonance.index() {
            state.current_turn_phase = TurnPhase::Resonance;
            if ResonancePhaseResolver::resolve(state, self, &actions) {
                // 分胜负 或 阵亡暂停（winner=None + pending_switch 已设）
                return state.winner;
            }
            if Self::is_paused(state) {
                return None;
            }
        }

        // 分支进化方向选择暂停检测：2.1 中分支进化精灵（如迪莫）使用
        // "进化之力"后需要玩家选择方向。暂停时设置 current_turn_phase =
        // resonance（恢复时从 2.1 重新开始，已处理方 resonance_uses_left
        // 已扣减会自动跳过），返回 None。
        // 注意：此检查需在技能重选/共鸣后暂停检测之前。
        if state.pending_evolution_direction.is_some()
            && state.pending_evolution_direction.as_ref().unwrap().choice.is_none()
        {
            state.current_turn_phase = TurnPhase::Resonance;
            return None;
        }

        // 技能重选暂停检测（Rust 引擎当前无触发源，保留字段语义防扩展）
        if state.needs_skill_reselection {
            state.current_turn_phase = TurnPhase::SwitchPhase;
            state.pause_after_resonance = false;
            return None;
        }

        // 共鸣魔法后暂停检测（UI 层主动请求分步展示，对齐 Dart battle_engine 570-574）：
        // 本回合任一方动作携带 use_resonance=true（共鸣魔法实际使用/意图使用），且
        // pause_after_resonance 被 UI（左右互搏共鸣 toggle 确认）置位 → 在 2.1 共鸣效果
        // 展示后暂停，等待玩家确认效果/重新选择本回合技能。
        // 暂停时设置 current_turn_phase=SwitchPhase，并**保留** pause_after_resonance=true
        //（驱动层经 state JSON 读取该标志识别「共鸣暂停」态；Rust 无 Flutter 的
        // currentTurnPhase 输出通道，故用标志替代，见 battle_engine.dart 暂停点清除、
        // UI 靠 currentTurnPhase 判断的等价语义）。
        // 恢复：驱动层再次调用 execute_turn（新动作，不带 pause 标志）时，
        // is_phase_resuming（上方恢复模式 3）先清除该标志，再从 SwitchPhase 继续，
        // 跳过已执行的 2.1（不重复触发共鸣）。
        // 注意：夺目技能重选（needs_skill_reselection）在上面已 return，两者互斥。
        let has_resonance_used = actions.iter().any(|a| match a {
            BattleAction::UseSkill { use_resonance, .. } => *use_resonance,
            BattleAction::SwitchPet { use_resonance, .. } => *use_resonance,
            BattleAction::ResonanceOnly => true,
            // 等待：无任何效果（不消耗能量、不触发共鸣），不构成「本回合用了共鸣」。
            BattleAction::Wait => false,
        });
        if state.pause_after_resonance {
            if has_resonance_used {
                state.current_turn_phase = TurnPhase::SwitchPhase;
                return None;
            }
            // 本回合未使用共鸣魔法：清除标志，避免残留到下一回合误触发暂停。
            state.pause_after_resonance = false;
        }

        // 2.3 换人阶段（入场效果可能致死 → 阵亡暂停；
        // 恢复重跑时"换人目标 == 当前"守卫天然幂等）
        if start_phase.index() <= TurnPhase::SwitchPhase.index() {
            state.current_turn_phase = TurnPhase::SwitchPhase;
            if SwitchPhaseResolver::resolve(state, self, &actions) {
                return state.winner;
            }
            if Self::is_paused(state) {
                return None;
            }
        }

        // 2.4 技能阶段（步骤5/6/7 可能暂停；内部用 turn_resume_step 记录恢复点）
        if start_phase.index() <= TurnPhase::Skill.index() {
            state.current_turn_phase = TurnPhase::Skill;
            if SkillPhaseResolver::resolve(state, self, &actions) {
                return state.winner;
            }
            if Self::is_paused(state) {
                return None;
            }
        }

        // 2.5 回合末（可能在状态 tick/脱离时暂停；内部用 turn_resume_step
        // 1/2 + turn_end_loop_iteration 记录恢复点）
        if start_phase.index() <= TurnPhase::TurnEnd.index() {
            state.current_turn_phase = TurnPhase::TurnEnd;
            if TurnEndPhaseResolver::resolve(state, self) {
                return state.winner;
            }
            if Self::is_paused(state) {
                return None;
            }
        }

        // 2.6 回合+1，重置 skipToEnd 标记与暂停字段
        state.current_turn_phase = TurnPhase::None;
        state.turn_resume_step = 0;
        state.turn_end_loop_iteration = 0;
        state.turn_end_trigger_count = 0;
        state.needs_skill_reselection = false;
        state.pause_after_resonance = false;
        state.turn += 1;
        state.natural_round += 1;
        for side in &mut state.sides {
            side.skip_to_end = false;
            // 回合开始时在场的精灵获得眩晕清除资格
            if !side.current_pet().fainted {
                side.current_pet_mut().stun_clear_eligible_this_turn = true;
            }
        }

        // 快照本回合状态到 lastTurn* 字段
        Self::snapshot_and_reset_turn_history(state);

        state.winner
    }

    /// 快照本回合状态到 lastTurn* 字段并重置本回合字段。
    fn snapshot_and_reset_turn_history(state: &mut BattleState) {
        state.last_turn_counter_success_side = state.counter_success_side_this_turn;
        state.last_turn_used_attack_skill = state.used_attack_skill_this_turn.clone();
        state.last_turn_used_status_skill = state.used_status_skill_this_turn.clone();
        // ADR-042：系别历史轮转（skill_type_use_counts 为累计值，不轮转）
        state.last_turn_used_skill_types = state.used_skill_types_this_turn.clone();
        // ADR-042：能耗总和轮转（基因编辑查询源）
        state.last_turn_used_skill_energy_cost_sum = state.used_skill_energy_cost_sum_this_turn;
        state.last_turn_skill_first_idx = state.skill_first_idx_this_turn;
        state.last_turn_had_priority_decision = state.had_priority_decision_this_turn;
        state.last_turn_speed_duel_pet_ids = state.speed_duel_pet_ids_this_turn.clone();
        state.last_turn_speed_duel_speeds = state.speed_duel_speeds_this_turn.clone();

        // 重置本回合字段
        state.counter_success_side_this_turn = None;
        state.protocol_counter_success_hint = None;
        state.used_attack_skill_this_turn.clear();
        state.used_attack_skill_pets_this_turn.clear();
        state.used_status_skill_this_turn.clear();
        state.used_skill_types_this_turn.clear();
        state.used_skill_energy_cost_sum_this_turn = 0;
        state.skill_first_idx_this_turn = None;
        state.had_priority_decision_this_turn = false;
        state.speed_duel_pet_ids_this_turn = None;
        state.speed_duel_speeds_this_turn = None;
        state.switched_in_this_turn.clear();
        // 先转存再清空：回放对拍要读「上一回合触发了哪些特性」（ADR-434 C30）。
        state.last_turn_triggered_traits = state.pets_triggered_trait_this_turn.clone();
        state.pets_triggered_trait_this_turn.clear();

        // 重置双方当前精灵本回合回复量（对齐 Dart snapshotAndResetTurnHistory）：
        // 伪造账单等「敌方本回合回复量」条件按本回合语义查询。
        // 此前无重置点 ⇒ 该值跨回合单调累加，条件一旦满足永久满足（审计 P0-9）。
        for side in &mut state.sides {
            for pet in &mut side.pets {
                pet.healed_this_turn = 0;
                pet.trait_buffs.remove("伪造账单");
            }
        }

        // 变形活画速度增益（协议 20630080，`buff_type=3` 普通增益）：按「本次行动」
        // 语义每回合**重新赋值**（`BianXingHuoHuaTrait::on_turn_start` 读敌方当时层数），
        // 回合末清除。不清会跨回合累积：双方都带该特性时，彼此的速度 buff 会作为
        // 「敌方增益层」被对方再计入，层数每回合互相放大（用户 2026-11-10 口径：
        // 每回合重新看敌方实际层数赋值；ADR-339 D2）。
        for side in &mut state.sides {
            for pet in &mut side.pets {
                pet.trait_buffs.remove("变形活画");
            }
        }

        // 冻结触发的全技能能耗修正回合作用域清零（ADR-108 P0-1「能耗不存续」；
        // 场下精灵一并清——换下场已由 clear_trait_buffs 清，此处兜底全量）。
        for side in &mut state.sides {
            for pet in &mut side.pets {
                pet.freeze_energy_cost_delta_this_turn = 0;
            }
        }

        // 镜像反射「技能复制」两阶段轮转（对齐 Dart 回合末 cleanup）：
        // pending_skill_replacements（本回合应对写入）→ skill_replacements（下回合生效，
        // `resolve_skill_at` 消费）；再下回合边界无新 pending 时清空——一次性持续 1 回合。
        for side in &mut state.sides {
            for pet in &mut side.pets {
                let pending = pet.pending_skill_replacements.take();
                match pending {
                    Some(map) if !map.is_empty() => pet.skill_replacements = Some(map),
                    _ => pet.skill_replacements = None,
                }
            }
        }

        // 防御技能共享锁定轮转（对齐 Dart skill_phase_resolver L218-226）：
        // 上回合的 used_defense_last_turn / defense_override_next_turn 在新回合开始时清零——
        // 「上回合用防御 ⇒ 本回合锁定」由 LegalActionGenerator 在本回合内消费，
        // 消费后（跨入下回合）即失效。换人清除通道（clear_trait_buffs/clear_default_buffs）除外。
        for side in &mut state.sides {
            for pet in &mut side.pets {
                pet.used_defense_last_turn = false;
                pet.defense_override_next_turn = false;
            }
        }
    }
}

// ──────────────────────────────────────────────
//  受击方（敌方）未知配置全枚举（浮窗伤害范围，纯逻辑）
// ──────────────────────────────────────────────

/// 个体值可选档位（引擎存储值）。
///
/// 用户视角档位为 `{7, 8, 9, 10}`（Android `GameConstants.IV_USER_OPTIONS`），
/// 引擎存储 = 用户档位 × 6 → `{42, 48, 54, 60}`；`0` = 未分配该项。
/// 该域为游戏规则，唯一定义在 Rust Core（L1-018），各端 UI 档位只用于编辑交互。
///
/// 2026-10-25 公式 v2：语义升格为「原始个体域 {0,7,8,9,10} × (5星+1) 的公式个体
/// 候选」，单一真相源迁移至 `damage_core::cultivation::PVP_EFFECTIVE_IV_CANDIDATES`
/// （本常量保留为别名，防既有引用漂移；数值恒等）。
pub const DEFENDER_IV_CANDIDATES: [i32; 5] =
    damage_core::cultivation::PVP_EFFECTIVE_IV_CANDIDATES;

/// 性格档数：提升项 6 项 × 减项其余 5 项 = **30 档**。
///
/// 游戏中**不存在**「中性 / 无性格」精灵（参考端 `lib/models/pet_nature.dart`
/// 明记「不存在"无性格"的精灵，所有性格均带增减项」），故本枚举**不含**中性档。
/// 注意与 `damage_core::NatureModifier::neutral()`（解析失败兜底契约）区分：
/// 后者只用于畸形入参兜底，不是可枚举的性格档位。
pub const NATURE_VARIANT_COUNT: usize = 30;

/// 性格**提升项**顺序（对齐参考端 `natureOptions` 的分组顺序）。
const NATURE_INCREASE_ORDER: [damage_core::StatType; 6] = [
    damage_core::StatType::MagicAttack,
    damage_core::StatType::Attack,
    damage_core::StatType::MagicDefense,
    damage_core::StatType::Defense,
    damage_core::StatType::Speed,
    damage_core::StatType::Hp,
];

/// 性格**减项**顺序（统一序 `物攻/魔攻/物防/魔防/速度/生命`，逐组剔除与提升项同名者）。
const NATURE_DECREASE_ORDER: [damage_core::StatType; 6] = [
    damage_core::StatType::Attack,
    damage_core::StatType::MagicAttack,
    damage_core::StatType::Defense,
    damage_core::StatType::MagicDefense,
    damage_core::StatType::Speed,
    damage_core::StatType::Hp,
];

/// 按参考端性格清单顺序生成 30 档性格修正（`提升项 6 × 减项 5`）。
///
/// 仅需要修正对（±20% / -10%），**不需要**性格中文名：名称由游戏给定、
/// 无法由属性对推导，且伤害计算只消费修正系数（L1-018 数值规则在 Rust 侧）。
/// 输出下标与参考端 `natureOptions` 下标一一对应（0..29），便于后续回查名称。
fn nature_variants() -> Vec<damage_core::NatureModifier> {
    use damage_core::{NatureModifier, StatType};
    let mut out = Vec::with_capacity(NATURE_VARIANT_COUNT);
    for inc in NATURE_INCREASE_ORDER {
        for dec in NATURE_DECREASE_ORDER {
            if inc != dec {
                out.push(NatureModifier::new(Some(inc), Some(dec)));
            }
        }
    }
    debug_assert_eq!(out.len(), NATURE_VARIANT_COUNT);

    // 与参考端 `pet_nature.dart` 30 条逐条对齐的自检（顺序敏感，仅 debug 生效）：
    // 第 1 条「聪明 魔攻+ 物攻-」、第 21 条「胆小 速度+ 物攻-」、第 30 条「踏实 生命+ 速度-」。
    debug_assert_eq!(
        out.first(),
        Some(&NatureModifier::new(Some(StatType::MagicAttack), Some(StatType::Attack)))
    );
    debug_assert_eq!(
        out.last(),
        Some(&NatureModifier::new(Some(StatType::Hp), Some(StatType::Speed)))
    );

    out
}

/// 受击方未知配置的单个枚举变体。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DefenderStatVariant {
    /// 该组合下受击方的实际六维（生命/物防/魔防 由枚举重算；物攻/魔攻/速度沿用快照模板）。
    pub stats: crate::models::battle_pet_spec::PetStatsSpec,
    /// 该组合假设的受击方特性名（D11：特性为**独立维度**，不并入 IV×性格 主组合乘算；
    /// 本批只传当前会话假设的单个特性，故输出中该字段恒定）。
    pub trait_name: Option<String>,
}

/// 全枚举受击方（敌方）未知配置：`生命 IV × 物防 IV × 魔防 IV × 30 档性格`。
///
/// **当前实际实现效果**（对齐 D4 / D10 / D11 / D12）：
/// - 受击方只有 **生命 / 物防 / 魔防** 三项进入伤害链路（`damage_core::calculate_damage`
///   只读 `defender.defense` / `defender.magic_defense`，血量分母为 `max_hp`），
///   故只对这三项枚举 IV；物攻/魔攻/速度不参与，直接沿用 [template_stats]（快照假设值），
///   避免为无关维度凭空造数。
/// - 每项 IV 取 [`DEFENDER_IV_CANDIDATES`]（5 档）、性格取 [`nature_variants`]（30 档）
///   → `5 × 5 × 5 × 30 = 3750` 组合/技能；再乘 `trait_names.len()`（本批恒为 1）。
/// - 组合数增长只在「已知 IV 档位」的小空间上发生：受击方 3 项相关属性分别取 5/5/5，
///   性格 30 档，**不含**中性档（游戏无中性性格）。
/// - 属性重算走 `damage_core::calculate_pet_stats`（与实时战斗同一条公式）；
///   非相关三项的 IV 入参传 0 仅为满足公式签名，其计算结果被 [template_stats] 覆盖。
/// - 返回顺序：`特性（外层）→ 生命 IV → 物防 IV → 魔防 IV → 性格（内层）`，
///   同一特性下的变体下标 = `((hp_i × 5 + def_i) × 5 + mdef_i) × 30 + nature_i`。
///
/// **降级**：种族值未注入（任一为 0，含缺省全 0 快照）或 [NATURE_VARIANT_COUNT]
/// 不满足时返回**空**，由调用方回退单值/旧变体通道，不 panic。
///
/// **不并入特性乘算**（D11）：特性由独立维度单独计算，本函数仅把
/// [trait_names] 作为外层维度透传，本批只传 1 项。
/// ⚠️ 输出含重复变体（全空间采样；攻/魔攻/速度恒模板值 ⇒ 结果六维大量互为重复）。
/// min/max 类消费方应先过 [`dedupe_stat_variants`]（ADR-470）；分布/分位数类聚合
/// 禁止去重（需按重复度加权）。
pub fn enumerate_defender_stat_variants(
    base_stats: &damage_core::PetBaseStats,
    template_stats: &crate::models::battle_pet_spec::PetStatsSpec,
    trait_names: &[Option<String>],
    // 实战等级（ADR-341：候选面板必须按真实等级重算；此前恒 60 级 ⇒ 降级精灵错档）。
    level: i32,
) -> Vec<DefenderStatVariant> {
    use damage_core::cultivation::Cultivation;
    use damage_core::{IndividualValues, RoundingMode, calculate_pet_stats_at};

    // 种族值必须六项 > 0（calculate_pet_stats 内部断言）；未注入时整体跳过枚举，
    // 交由调用方回退单值通道（damage_core 的断言为硬契约，此处不得越界）。
    let uninjected: [i32; 6] = [
        base_stats.hp,
        base_stats.attack,
        base_stats.magic_attack,
        base_stats.defense,
        base_stats.magic_defense,
        base_stats.speed,
    ];
    if uninjected.iter().any(|v| *v <= 0) {
        return Vec::new();
    }

    let natures = nature_variants();
    if natures.len() != NATURE_VARIANT_COUNT {
        return Vec::new();
    }

    let per_iv = DEFENDER_IV_CANDIDATES.len().pow(3);
    let mut out = Vec::with_capacity(per_iv * natures.len() * trait_names.len());
    for trait_name in trait_names {
        for hp_iv in DEFENDER_IV_CANDIDATES {
            for def_iv in DEFENDER_IV_CANDIDATES {
                for mdef_iv in DEFENDER_IV_CANDIDATES {
                    for nature in &natures {
                        let ivs = IndividualValues::new(hp_iv, 0, 0, def_iv, mdef_iv, 0);
                        let computed = calculate_pet_stats_at(
                            base_stats,
                            &ivs,
                            nature,
                            Cultivation { level: level.max(1), ..Cultivation::pvp() },
                            RoundingMode::Normal,
                        );
                        out.push(DefenderStatVariant {
                            stats: crate::models::battle_pet_spec::PetStatsSpec {
                                hp: computed.hp,
                                attack: template_stats.attack,
                                magic_attack: template_stats.magic_attack,
                                defense: computed.defense,
                                magic_defense: computed.magic_defense,
                                speed: template_stats.speed,
                            },
                            trait_name: trait_name.clone(),
                        });
                    }
                }
            }
        }
    }
    out
}

/// 攻击方属性变体全枚举（2026-10-13 用户口径：**敌方技能伤害预估也必须有范围**——
/// 攻击方（敌方）真实配置未知，物攻/魔攻 IV × 性格是伤害的不确定性来源；旧预览只枚举
/// 受击方 ⇒ 敌方攻击路径零样本 min=max 恒点（实机反馈））。
///
/// 轴：物攻 IV × 魔攻 IV × 性格（速度/耐久不进伤害公式主干，取模板值不噪声化）。
/// 语义与 [`enumerate_defender_stat_variants`] 对称；返回同变体类型复用聚合通道。
pub fn enumerate_attacker_stat_variants(
    base_stats: &damage_core::PetBaseStats,
    template_stats: &crate::models::battle_pet_spec::PetStatsSpec,
    trait_names: &[Option<String>],
    // 实战等级（ADR-341；同受击方枚举）。
    level: i32,
) -> Vec<DefenderStatVariant> {
    use damage_core::cultivation::Cultivation;
    use damage_core::{IndividualValues, RoundingMode, calculate_pet_stats_at};

    // 同受击方枚举的硬契约：种族值六项 > 0，未注入 ⇒ 空（调用方回退单值）。
    let uninjected: [i32; 6] = [
        base_stats.hp,
        base_stats.attack,
        base_stats.magic_attack,
        base_stats.defense,
        base_stats.magic_defense,
        base_stats.speed,
    ];
    if uninjected.iter().any(|v| *v <= 0) {
        return Vec::new();
    }

    let natures = nature_variants();
    if natures.len() != NATURE_VARIANT_COUNT {
        return Vec::new();
    }

    let per_iv = DEFENDER_IV_CANDIDATES.len().pow(2);
    let mut out = Vec::with_capacity(per_iv * natures.len() * trait_names.len());
    for trait_name in trait_names {
        for atk_iv in DEFENDER_IV_CANDIDATES {
            for matk_iv in DEFENDER_IV_CANDIDATES {
                for nature in &natures {
                    let ivs = IndividualValues::new(0, atk_iv, matk_iv, 0, 0, 0);
                    let computed =
                        calculate_pet_stats_at(
                            base_stats,
                            &ivs,
                            nature,
                            Cultivation { level: level.max(1), ..Cultivation::pvp() },
                            RoundingMode::Normal,
                        );
                    out.push(DefenderStatVariant {
                        stats: crate::models::battle_pet_spec::PetStatsSpec {
                            hp: template_stats.hp,
                            attack: computed.attack,
                            magic_attack: computed.magic_attack,
                            defense: template_stats.defense,
                            magic_defense: template_stats.magic_defense,
                            speed: template_stats.speed,
                        },
                        trait_name: trait_name.clone(),
                    });
                }
            }
        }
    }
    out
}

/// 变体去重（ADR-470）：按**结果六维 + 特性**保序去重（保留首次出现）。
///
/// 为什么安全：全部枚举消费方（wasm/FFI 伤害预览攻守四处理、愿力威胁 wish_strike
/// 攻守两处）的聚合都是**纯 min/max**——同键变体在消费点的完整输入全等（同一
/// attacker/defender 克隆体仅替换 stats/max_hp）⇒ compute 输出逐位相同 ⇒ min/max
/// 不变。这是**逐位等价**，不是近似（不触发 L1-019 债登记）。
///
/// 为什么值钱：守方枚举轴 = hp/def/mdef IV 5 档 × 性格 30 档，但**攻/魔攻/速度恒取
/// 模板值** ⇒ 3750 个变体的结果六维大量互为重复（实测互异 1625，去重率 2.3×），
/// 去重直接砍掉等价 compute 次数（ADR-470 §1 成本结构）。
///
/// ⚠️ 边界：枚举器本体保持**全量输出**（全空间采样契约 + 全空间单测不动）；本函数
/// 供 min/max 类消费方调用。**分布/分位数类聚合禁止使用本函数**（去重会改样本权重，
/// 需自行按重复度加权）。
pub fn dedupe_stat_variants(variants: Vec<DefenderStatVariant>) -> Vec<DefenderStatVariant> {
    let mut seen = std::collections::HashSet::with_capacity(variants.len());
    variants
        .into_iter()
        .filter(|v| {
            seen.insert((
                v.stats.hp,
                v.stats.attack,
                v.stats.magic_attack,
                v.stats.defense,
                v.stats.magic_defense,
                v.stats.speed,
                v.trait_name.clone(),
            ))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_state::{BattleSide, Weather};
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_team_spec::BattleTeamSpec;
    use crate::models::pet_battle_state::PetBattleState;
    use crate::models::phase_context::PhaseContext;
    use std::collections::{HashMap, HashSet};

    /// 创建一个简单的测试用战斗状态。
    fn create_test_state() -> BattleState {
        let pet_spec = BattlePetSpec {
            id: "test_pet".to_string(),
            form_uid: None,
            form_name: None,
            name: "测试精灵".to_string(),
            types: vec!["normal".to_string()],
            level: 100,
            trait_name: None,
            trait_uid: None,
            skills: vec![BattleSkillSpec {
                id: "test_skill".to_string(),
                name: "测试技能".to_string(),
                power: 40,
                r#type: "normal".to_string(),
                category: "physical".to_string(),
                priority: 0,
                energy_cost: 2,
                max_hits: None,
                has_additional_effects: false, dynamic_neighbors: false, legendary_exclusive: false,
                transmission: 0,
                has_burst: false,
                counter_power_preapplied: false,
                counter_type: "none".to_string(),
                is_combo: false,
                is_interrupt: false,
                is_charge_skill: false,
                is_swift: false,
                is_common: false,
                qiao_bian_scope: None,
                self_cooldown: 0,
            }],
            nature_name: None,
            leader_trait_name: None,
            has_leader_form: false,
            has_branch_evolution: false,
            initial_evolution_index: None,
            devolution_chain: None,
            leader_forms: None,
            leader_form_infos: vec![],
            stage_bases: Vec::new(), natural_moe_cap: 0,
            bloodline_element: None,
            bloodline_type: None,
            weight: None,
            evolution_form: None,
            ball_type: None,
            stats: Default::default(),
            base_stats: Default::default(),
            ivs: None,
            skill_pool: Vec::new(),
        };

        let pet = PetBattleState {
            spec: pet_spec,
            instance_id: 1,
            level_override: None,
            level_down_stacks: 0,
            level_truth: None,
            cumulative_energy_spent: 0,
            delayed_gain_energy: 0,
            max_hp: 100,
            current_hp: 100,
            energy: 10,
            energy_cap: 10,
            photosynthesis_hot_turns: 0,
            is_placeholder: false,
            status_effects: vec![],
            fainted: false,
            fainted_turn: None,
            death_round: None,
            faint_accounted: false,
            is_leader_transformed: false,
            is_evolution_transformed: false,
            is_concealed: false,
            is_disguised: false,
            teammate_types: HashSet::new(),
            trait_buffs: HashMap::new(),
            buffs: HashMap::new(),
            permanent_buffs: HashMap::new(),
            permanent_debuffs: HashMap::new(),
            moe_stacks: 0, induction_stacks: 0,
            parameter_source: None,
            freeze_energy_cost_delta_this_turn: 0,
            retains_leader_traits: false,
            evolution_stage_index: None,
            max_evolution_stage_reached: None,
            trait_locked: false,
            extra_skills: vec![BattleSkillSpec {
                id: "test_skill".to_string(),
                name: "测试技能".to_string(),
                power: 40,
                r#type: "normal".to_string(),
                category: "physical".to_string(),
                priority: 0,
                energy_cost: 2,
                max_hits: None,
                has_additional_effects: false, dynamic_neighbors: false, legendary_exclusive: false,
                transmission: 0,
                has_burst: false,
                counter_power_preapplied: false,
                counter_type: "none".to_string(),
                is_combo: false,
                is_interrupt: false,
                is_charge_skill: false,
                is_swift: false,
                is_common: false,
                qiao_bian_scope: None,
                self_cooldown: 0,
            }],
            extra_skills_granted: false,
            skill_slot_order: vec![0, 1, 2, 3],
            mechanical_variant_reduction: HashMap::new(),
            skill_cooldowns: HashMap::new(),
            skill_overrides: HashMap::new(),
            triggered_burst_skill_names: HashSet::new(),
            skill_use_counts: HashMap::new(),
            skill_choice_history: HashMap::new(),
            choice_skill_use_count: 0,
            cooldowns_applied_this_turn: Default::default(),
            charging_skill_index: None,
            charged_enemy_power_accumulated: None,
            gan_dian_leave_count: 0,
            has_initially_entered: false,
            persistent_power_bonuses: HashMap::new(),
            permanent_skill_replacements: None,
            permanent_skill_name_replacements: Default::default(),
            vacant_morph_slots: 0, vacant_qiao_slots: 0,
            skill_morphs: None,
            last_morph_skill_name: None,
            skill_face_source: Default::default(),
            released_swift_skill_names: HashSet::new(),
            swift_guest_skills: Vec::new(),
            permanent_swift_skill_names: HashSet::new(),
            ji_feng_lian_xi_use_count: 0,
            wing_skill_use_count: 0,
            ever_entered_battle: false,
            transmission_consumed: 0,
            stolen_trait_names: Vec::new(),
            pending_phantom_rider: None,
            sao_gua_stacks: 0,
            qiao_bian_morphs: None,
            carried_skills_override: None,
            healed_this_turn: 0,
            actual_healing_total: 0,
            charge_starts: 0,
            inflicted_stat_drops: 0,
            reboot_until: None,
            reboot_last: None,
            burst_entry_turn: 0,
            next_attack_power_multiplier: None,
            next_attack_power_flat_bonus: None,
            next_attack_extra_burst: false,
            next_attack_cost_delta: None,
            next_skill_cost_delta: None,
            next_turn_energy_recovery_delta: 0,
            pending_energy_recovery_delta_next_turn: 0,
            incoming_damage_multiplier_this_turn: None,
            reduction_to_heal_this_turn: false,
            counter_damage_on_hit: None,
            extra_transmission_this_turn: 0,
            extra_transmission_position: -1,
            pending_switch_out: false,
            pending_an_ke_switch: false,
            pending_switch_out_is_emergency: false,
            stun_clear_eligible_this_turn: false,
            retain_hp_this_turn: false,
            blood_guard_this_turn: false,
            next_skill_no_charge: false,
            pending_no_charge_next_skill: false,
            used_fire_skill_ids: HashSet::new(),
            used_ice_skill_ids: HashSet::new(),
            pending_priority_delta: 0,
            is_off_field: false,
            pending_return_this_turn: false,
            pending_detached_switch_out: false,
            pending_detached_switch_in: false,
            pending_extra_skill_next_turn: None,
            pending_extra_cast_next_turn: false,
            pending_skill_usage_bonus_next_turn: 0,
            switch_lock_turns: 0,
            used_defense_last_turn: false,
            defense_override_next_turn: false,
            resisted_since_last_reset: false,
            first_used_skill_index: None,
            skill_replacements: None,
            pending_skill_replacements: None,
            is_random_pet: false,
            random_pet_source_idx: None,
            random_pets_generated: false,
            immune_statuses: HashSet::new(),
            pending_force_switch_opts: None,
            active_skill_marks: HashSet::new(),
        };

        let team_spec = BattleTeamSpec {
            player_id: "player_0".to_string(),
            player_name: "玩家0".to_string(),
            pets: vec![],
            resonance_magic: None,
        };

        let side0 = BattleSide {
            team_spec,
            pets: vec![pet.clone()],
            current_idx: 0,
            lives: 4,
            resonance_uses_left: 0,
            resonance_cooldown: 0,
            pos_mark: None,
            neg_mark: None,
            extra_pos_marks: vec![],
            extra_neg_marks: vec![],
            dragon_mark_applied_turn: None,
            skip_to_end: false,
            devotions: HashMap::new(),
            inherited_damage_reduction: None,
            inherited_switch_in_buff: None,
            inherited_stat_buffs: None,
            inherited_permanent_buffs: None,
            inherited_permanent_cost_reduction: None,
            pending_switch_out_reason: None,
        };

        let team_spec1 = BattleTeamSpec {
            player_id: "player_1".to_string(),
            player_name: "玩家1".to_string(),
            pets: vec![],
            resonance_magic: None,
        };

        let side1 = BattleSide {
            team_spec: team_spec1,
            pets: vec![pet],
            current_idx: 0,
            lives: 4,
            resonance_uses_left: 0,
            resonance_cooldown: 0,
            pos_mark: None,
            neg_mark: None,
            extra_pos_marks: vec![],
            extra_neg_marks: vec![],
            dragon_mark_applied_turn: None,
            skip_to_end: false,
            devotions: HashMap::new(),
            inherited_damage_reduction: None,
            inherited_switch_in_buff: None,
            inherited_stat_buffs: None,
            inherited_permanent_buffs: None,
            inherited_permanent_cost_reduction: None,
            pending_switch_out_reason: None,
        };

        BattleState {
            sides: vec![side0, side1],
            total_energy_spent: 0,
            random_pet_pool: Vec::new(),
            turn: 1,
            natural_round: 1,
            weather: Weather::None,
            weather_turns: 0,
            winner: None,
            home_side_idx: None,
            phase_context: PhaseContext {
                defeated_slot: None,
                last_transmission_changes: Default::default(),
                predicted_max_incoming_damage: [0; 2],
                in_active_switch_phase: false,
                current_skill_first_idx: None,
                interrupted_skill_index: None,
                last_counter_type: None,
                counter_success_side: None,
                committed_exit: None,
                locks_at_switch: [None; 2],
                vacancies: Vec::new(),
                chain_target: None,
                inherited_on_exit: false,
                contact_hits: 0,
                is_extra_burst_execution: false,
                is_extra_swift_release: false,
                is_extra_use_release: false,
                burst_active_side: None,
                pending_extra_burst_attacker: None,
                burst_count: 0,
                current_skill_choice: None,
                active_cost_delta: None,
                defeated_pet_poison_stacks: None,
                selected_skill_indices_this_turn: [None, None],
                prepared_turn: None,
                action_costs: [None, None],
                countered_skill_specs: HashMap::new(),
                suppress_logs: false,
            },
            skill_pools: HashMap::new(),
            global_skill_pool: HashMap::new(),
            log: vec![],
            events: vec![],
            event_phases: vec![],
            current_phase: String::new(),
            current_turn_phase: TurnPhase::None,
            turn_resume_step: 0,
            turn_end_loop_iteration: 0,
            turn_end_trigger_count: 0,
            pending_switch: None,
            needs_skill_reselection: false,
            pause_after_resonance: false,
            pending_evolution_direction: None,
            switched_in_this_turn: HashSet::new(),
            pets_triggered_trait_this_turn: HashSet::new(),
            used_attack_skill_this_turn: HashSet::new(),
            used_attack_skill_pets_this_turn: HashSet::new(),
            used_status_skill_this_turn: HashSet::new(),
            counter_success_side_this_turn: None,
            skill_first_idx_this_turn: None,
            had_priority_decision_this_turn: false,
            speed_duel_pet_ids_this_turn: None,
            speed_duel_speeds_this_turn: None,
            last_turn_counter_success_side: None,
            last_turn_used_attack_skill: HashSet::new(),
            last_turn_used_status_skill: HashSet::new(),
            used_skill_types_this_turn: HashSet::new(),
            skill_type_use_counts: [HashMap::new(), HashMap::new()],
            used_skill_energy_cost_sum_this_turn: 0,
            last_turn_used_skill_energy_cost_sum: 0,
            last_used_skill_by_side: [None, None],
            pending_entry_state_by_side: [None, None],
            last_turn_used_skill_types: HashSet::new(),
            last_turn_skill_first_idx: None,
            last_turn_had_priority_decision: false,
            last_turn_speed_duel_pet_ids: None,
            last_turn_speed_duel_speeds: None,
            heal_hook_side: None,
            ..Default::default()
        }
    }

    /// 测试引擎创建。
    #[test]
    fn test_engine_creation() {
        let state = create_test_state();
        let _engine = BattleEngine::new(
            None,
            None,
            |_attack_type, _defender_types| 1.0,
        );
        assert_eq!(state.turn, 1);
        assert_eq!(state.sides.len(), 2);
        assert_eq!(state.sides[0].lives, 4);
        assert_eq!(state.sides[1].lives, 4);
    }

    /// DBT-ENGINE-052：引擎伤害入口 `calculate_skill_damage` 走**不取整**通道——
    /// 80 攻 ×攻等级 −1（倍率 1/1.1 = 0.90909）/ 90 威力 / 80 防 / 60 级：
    /// 不取整口径 73；若把 73 攻取整进面板会得 74。魔攻通道同样验证。
    #[test]
    fn test_calculate_skill_damage_stage_multiplier_unrounded() {
        use crate::models::buff::{BuffEntry, BuffKey, BuffType};
        let engine = BattleEngine::new(None, None, |_attack_type, _defender_types| 1.0);
        let state = create_test_state();
        let mut attacker = state.sides[0].pets[0].clone();
        let mut defender = state.sides[1].pets[0].clone();
        for pet in [&mut attacker, &mut defender] {
            pet.spec.level = 60;
            pet.spec.stats.hp = 100;
            pet.spec.stats.attack = 80;
            pet.spec.stats.magic_attack = 80;
            pet.spec.stats.defense = 80;
            pet.spec.stats.magic_defense = 80;
            pet.spec.stats.speed = 100;
        }
        let mut skill = attacker.spec.skills[0].clone();
        skill.power = 90;
        skill.r#type = "fire".to_string(); // 攻击方为 normal ⇒ 本系 1.0
        skill.category = "physical".to_string();
        let physical_buff = BuffKey::Typed {
            buff_type: BuffType::Attack,
            halved: false,
            source: None,
            from_trait: false,
        };
        attacker.buffs.insert(physical_buff, BuffEntry::negative(-1));
        let mut derivation = crate::models::damage_derivation::DamageDerivation::default();
        let dmg = engine.calculate_skill_damage(
            &attacker,
            &defender,
            &skill,
            0,
            1,
            &|_, _| 0.0,
            0.0,
            0.0,
            None,
            1.0,
            0,
            1.0,
            Some(&mut derivation),
        );
        assert_eq!(dmg, 73, "不取整 ⇒ 73（把 73 攻取整进面板 ⇒ 74）");
        assert!(
            (derivation.inputs.attack_defense_rank_modifier - 1.0 / 1.1).abs() < 1e-12,
            "攻防倍率乘区必须携带未取整倍率：{}",
            derivation.inputs.attack_defense_rank_modifier
        );
        assert_eq!(derivation.inputs.same_type_modifier, 1.0);

        // 魔攻通道：80 魔攻 ×魔攻等级 −1 ⇒ 同样 73（复用守卫路径）。
        attacker.buffs.clear();
        let magical_buff = BuffKey::Typed {
            buff_type: BuffType::MagicAttack,
            halved: false,
            source: None,
            from_trait: false,
        };
        attacker.buffs.insert(magical_buff, BuffEntry::negative(-1));
        skill.category = "magical".to_string();
        let mut deriv_magical = crate::models::damage_derivation::DamageDerivation::default();
        let dmg_magical = engine.calculate_skill_damage(
            &attacker,
            &defender,
            &skill,
            0,
            1,
            &|_, _| 0.0,
            0.0,
            0.0,
            None,
            1.0,
            0,
            1.0,
            Some(&mut deriv_magical),
        );
        assert_eq!(dmg_magical, 73, "魔攻通道同样不取整");
        assert!(
            (deriv_magical.inputs.attack_defense_rank_modifier - 1.0 / 1.1).abs() < 1e-12,
            "魔攻通道倍率同样折进攻防倍率乘区：{}",
            deriv_magical.inputs.attack_defense_rank_modifier
        );
    }

    /// 测试 execute_pre_action 基本流程。
    #[test]
    fn test_execute_pre_action() {
        let mut state = create_test_state();
        let engine = BattleEngine::new(
            None,
            None,
            |_attack_type, _defender_types| 1.0,
        );
        let result = engine.execute_pre_action(&mut state);
        // 首回合不应分胜负
        assert!(!result);
        assert!(state.winner.is_none());
    }

    /// 测试 execute_turn 基本流程（双方都不行动）。
    #[test]
    fn test_execute_turn_no_action() {
        let mut state = create_test_state();
        let engine = BattleEngine::new(
            None,
            None,
            |_attack_type, _defender_types| 1.0,
        );

        // 先执行 pre_action
        engine.execute_pre_action(&mut state);

        // 双方都不行动（使用默认的 UseSkill 但索引 0 可能不存在）
        let action0 = BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        };
        let action1 = BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        };

        let winner = engine.execute_turn(&mut state, action0, action1);
        assert!(winner.is_none());
        // 回合数应增加
        assert_eq!(state.turn, 2);
    }

    /// ④ 等待动作执行后**状态不变**（用户 2026-10-31 裁定）：0 能耗、固定能耗、
    /// 无任何效果——血量 / 能量 / 状态层数原样，仅回合推进。
    ///
    /// 非眩晕方提交 Wait 同为无操作（不报错）：这里双方都提交 Wait 覆盖该路径；
    /// 眩晕路径的「0.9 门 skip_to_end」由技能阶段前置检查另行覆盖。
    #[test]
    fn test_execute_turn_wait_is_noop() {
        let mut state = create_test_state();
        let engine = BattleEngine::new(None, None, |_attack_type, _defender_types| 1.0);
        engine.execute_pre_action(&mut state);

        let before_hp: Vec<i32> = state.sides.iter().map(|s| s.current_pet().current_hp).collect();
        let before_energy: Vec<i32> = state.sides.iter().map(|s| s.current_pet().energy).collect();
        let before_status: Vec<usize> = state
            .sides
            .iter()
            .map(|s| s.current_pet().status_effects.len())
            .collect();

        let winner = engine.execute_turn(&mut state, BattleAction::Wait, BattleAction::Wait);

        assert!(winner.is_none(), "等待不应分出胜负");
        assert_eq!(state.turn, 2, "等待仍推进回合");
        let after_hp: Vec<i32> = state.sides.iter().map(|s| s.current_pet().current_hp).collect();
        let after_energy: Vec<i32> = state.sides.iter().map(|s| s.current_pet().energy).collect();
        let after_status: Vec<usize> = state
            .sides
            .iter()
            .map(|s| s.current_pet().status_effects.len())
            .collect();
        assert_eq!(after_hp, before_hp, "等待不得改变血量");
        assert_eq!(after_energy, before_energy, "等待不得消耗/改变能量");
        assert_eq!(after_status, before_status, "等待不得施加状态");
        // 本回合双方均未使用技能（无 `last_used_skill_by_side` 记录）。
        assert!(
            state.last_used_skill_by_side.iter().all(|s| s.is_none()),
            "等待不得记录为使用技能，实际: {:?}",
            state.last_used_skill_by_side
        );
    }

    /// issue #187 后续（death_round 感知恢复）：引擎步进记录死亡回合、复活清零；
    /// 与 `fainted_turn`（力竭/复活特性用）分开维护（不改特性语义）。
    #[test]
    fn execute_turn_tracks_death_round_without_touching_fainted_turn() {
        let mut state = create_test_state();
        state.turn = 3;
        let engine = BattleEngine::new(None, None, |_attack_type, _defender_types| 1.0);
        engine.execute_pre_action(&mut state);
        // 敌方压到 1HP ⇒ 我方普攻必杀。
        state.sides[1].pets[0].current_hp = 1;
        let winner = engine.execute_turn(
            &mut state,
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
            BattleAction::Wait,
        );
        let dead = &state.sides[1].pets[0];
        assert!(dead.fainted, "前置：本回合应击杀敌宠（winner={winner:?}）");
        assert_eq!(dead.current_hp, 0);
        assert_eq!(dead.death_round, Some(3), "死亡回合 = 步进入口回合号 3");
        assert_eq!(dead.fainted_turn, None, "不得改 fainted_turn（特性语义独立）");

        // 复位成活着后再步进 ⇒ death_round 清零。
        state.winner = None;
        state.sides[1].pets[0].fainted = false;
        state.sides[1].pets[0].current_hp = 10;
        state.sides[1].pets[0].faint_accounted = false;
        state.turn = 4;
        engine.execute_pre_action(&mut state);
        let _ = engine.execute_turn(&mut state, BattleAction::Wait, BattleAction::Wait);
        assert!(!state.sides[1].pets[0].fainted);
        assert_eq!(state.sides[1].pets[0].death_round, None, "活着 ⇒ death_round 清零");
    }

    /// 共鸣魔法后暂停-恢复（对齐 Dart photosynthesis_pause_resume_test）：
    /// UI 请求 pause_after_resonance=true 且本回合有动作 use_resonance=true →
    /// 2.1 共鸣效果生效后暂停（current_turn_phase=SwitchPhase、turn 不推进）；
    /// 玩家重选技能后再调用 → 从 switchPhase 恢复完成整回合（turn+1）。
    #[test]
    fn test_resonance_pause_resume() {
        let mut state = create_test_state();
        let engine = BattleEngine::new(
            None,
            None,
            |_attack_type, _defender_types| 1.0,
        );
        engine.execute_pre_action(&mut state);

        // UI 勾选共鸣确认 → 请求共鸣后暂停（对齐 Dart pauseAfterResonance）
        state.pause_after_resonance = true;
        let action_use_res = |skill_index: usize| BattleAction::UseSkill {
            skill_index,
            use_resonance: true,
            skill_choice: None,
        };

        // 第一次调用：本回合使用共鸣 → 引擎应在 2.1 共鸣效果后暂停
        let winner = engine.execute_turn(&mut state, action_use_res(0), action_use_res(0));
        assert!(winner.is_none(), "共鸣后应暂停（未分胜负）");
        assert_eq!(
            state.current_turn_phase,
            TurnPhase::SwitchPhase,
            "共鸣暂停应停在 switchPhase（2.1 后恢复点）"
        );
        assert!(
            state.pause_after_resonance,
            "暂停点应保留标志供驱动层经 state JSON 识别"
        );
        assert_eq!(state.turn, 1, "暂停不推进回合");

        // 恢复调用：玩家重选技能后再执行回合（引擎自动清除 pause 标志并从 switchPhase 继续）
        let winner = engine.execute_turn(&mut state, action_use_res(0), action_use_res(0));
        assert!(winner.is_none());
        assert!(
            !state.pause_after_resonance,
            "恢复后应清除共鸣暂停标志"
        );
        assert_eq!(state.turn, 2, "恢复后完成整回合");
    }

    /// 测试最大回合数判定。
    #[test]
    fn test_max_turns() {
        let mut state = create_test_state();
        let engine = BattleEngine::new(
            None,
            None,
            |_attack_type, _defender_types| 1.0,
        );
        // 达到规则回合上限（ADR-298 D1：50）
        state.turn = crate::models::match_format::RULE_MAX_TURNS + 1;
        let result = engine.execute_pre_action(&mut state);
        assert!(result);
        assert!(state.winner.is_some());
    }

    /// 测试 sort_by_speed：速度降序 + 同速伪随机平局（官方 2026-09 公告第4条）。
    #[test]
    fn test_sort_by_speed() {
        let mut state = create_test_state();
        let engine = BattleEngine::new(
            None,
            None,
            |_attack_type, _defender_types| 1.0,
        );

        // 速度不同：速度快者在前（与输入顺序无关）
        state.sides[0].current_pet_mut().spec.stats.speed = 120;
        state.sides[1].current_pet_mut().spec.stats.speed = 80;
        assert_eq!(engine.sort_by_speed(&state, &[0, 1]), vec![0, 1]);
        assert_eq!(engine.sort_by_speed(&state, &[1, 0]), vec![0, 1]);
        state.sides[0].current_pet_mut().spec.stats.speed = 60;
        assert_eq!(engine.sort_by_speed(&state, &[0, 1]), vec![1, 0]);
        assert_eq!(engine.sort_by_speed(&state, &[1, 0]), vec![1, 0]);

        // 同速：伪随机但确定——同状态重复调用结果一致（引擎全局可复现，
        // 服务端裁判/AI 搜索不漂移）
        state.sides[1].current_pet_mut().spec.stats.speed = 60;
        let first = engine.sort_by_speed(&state, &[0, 1]);
        let second = engine.sort_by_speed(&state, &[0, 1]);
        assert_eq!(first, second);
        assert_eq!(first.len(), 2);
    }

    /// 测试阵亡处理。
    #[test]
    fn test_faint_processing() {
        let mut state = create_test_state();
        // 为 side 0 添加第二只精灵，确保阵亡后有替换
        let backup_pet = state.sides[0].pets[0].clone();
        state.sides[0].pets.push(backup_pet);
        state.sides[0].current_idx = 0;

        // 让 side 0 的当前精灵阵亡
        state.sides[0].current_pet_mut().current_hp = 0;
        state.sides[0].current_pet_mut().fainted = true;

        let engine = BattleEngine::new(
            None,
            None,
            |_attack_type, _defender_types| 1.0,
        );

        let result = engine.faint_handler.process_faints(
            &mut state,
            &[0, 1],
        );
        // side 0 还有 4 条命，不应判负
        assert!(!result);
        assert!(state.winner.is_none());
        // 应自动换人
        assert!(!state.sides[0].current_pet().fainted);
    }

    /// 测试阵亡暂停-恢复协议（auto_switch = false 时设置 pending_switch 不自动换）。
    ///
    /// 对齐 Dart「只对玩家侧暂停」：暂停后返回"已暂停"标志，等驱动层设置
    /// choice 后经 complete_faint_switch 完成换人。
    #[test]
    fn test_faint_pause_resume_protocol() {
        let mut state = create_test_state();
        // 为 side 0 添加第二只精灵，确保阵亡后有替换
        let backup_pet = state.sides[0].pets[0].clone();
        state.sides[0].pets.push(backup_pet);
        state.sides[0].current_idx = 0;

        // 让 side 0 的当前精灵阵亡
        state.sides[0].current_pet_mut().current_hp = 0;
        state.sides[0].current_pet_mut().fainted = true;

        // 暂停模式引擎（auto_switch = false，FFI 交互对战路径）
        let handler = FaintHandler {
            auto_switch: false,
            ..Default::default()
        };
        let engine = BattleEngine::new(None, Some(handler), |_a, _d| 1.0);

        let result = engine.faint_handler.process_faints(&mut state, &[0, 1]);
        // 返回 true（已暂停，停止当前阶段处理），但未分胜负
        assert!(result);
        assert!(state.winner.is_none());
        // pending_switch 已设置且 choice = None（暂停中）
        let req = state.pending_switch.as_ref().expect("pending_switch 应被设置");
        assert!(req.choice.is_none());
        assert!(req.is_faint);
        assert_eq!(req.side_idx, 0);
        assert_eq!(req.alive_indices, vec![1]);
        // 未自动换人（当前仍是阵亡精灵）
        assert!(state.sides[0].current_pet().fainted);
        // 引擎层应判定为暂停
        assert!(BattleEngine::is_paused(&state));

        // 恢复：设置 choice 并完成阵亡换人（对齐 execute_turn 恢复模式）
        state.pending_switch.as_mut().unwrap().choice = Some(1);
        engine.faint_handler.complete_faint_switch(&mut state, 0, 1);
        assert!(!state.sides[0].current_pet().fainted);
        assert_eq!(state.sides[0].current_idx, 1);
        // 阵亡换人标记跳过剩余阶段到回合末
        assert!(state.sides[0].skip_to_end);
        // 恢复后不再暂停
        assert!(!BattleEngine::is_paused(&state));
    }

    /// 2026-11-10 报错 61 回归：**唯一已知真身倒下 + 未知槽 ≠ 判负**。
    ///
    /// 实机场景：敌方隐藏名单，6 槽里只有 1 只真身（迪莫），其余 5 槽是占位；
    /// 迪莫在引擎 R6 倒下。旧实现 `alive_indices.is_empty()` ⇒ 直接判负 ⇒
    /// `finished=true` ⇒ 引擎整局停摆 19 回合（协议已到 R25）。
    #[test]
    fn test_unknown_lineup_not_declared_wiped() {
        let mut state = create_test_state();
        // 敌方（side 1）补 5 个未知槽，只留槽 0 为真身
        let placeholder = {
            let mut p = state.sides[1].pets[0].clone();
            p.is_placeholder = true;
            p.instance_id += 1;
            p
        };
        for i in 0..5 {
            let mut p = placeholder.clone();
            p.instance_id = 100 + i;
            state.sides[1].pets.push(p);
        }
        state.sides[1].current_idx = 0;
        state.sides[1].pets[0].current_hp = 0;
        state.sides[1].pets[0].fainted = true;

        let engine = BattleEngine::new(None, None, |_a, _d| 1.0);
        let paused = engine
            .faint_handler
            .process_faints(&mut state, &[1]);

        assert!(paused, "应返回「已暂停」以停止当前阶段");
        assert!(
            state.winner.is_none(),
            "唯一已知真身倒下但仍有未知槽 ⇒ 禁止判负（L1-019）"
        );
        let req = state
            .pending_switch
            .as_ref()
            .expect("应挂起换人请求以表达「阵容未揭示」");
        assert_eq!(req.source, crate::truth_winner::LINEUP_UNREVEALED_SOURCE);
        assert!(req.alive_indices.is_empty(), "候选为空：不得提示选替补");
        assert!(req.choice.is_none());
        // 暂停语义成立，但 finished（winner.is_some）不成立
        assert!(BattleEngine::is_paused(&state));
    }

    /// 对照：**确定全灭（无占位）仍必须判负**——修未知槽不得把真全灭也放过。
    #[test]
    fn test_real_wipe_still_declares_loss() {
        let mut state = create_test_state();
        // 敌方两只真身全部阵亡，无占位
        let mut backup = state.sides[1].pets[0].clone();
        backup.instance_id = 2;
        backup.current_hp = 0;
        backup.fainted = true;
        state.sides[1].pets.push(backup);
        state.sides[1].current_idx = 0;
        state.sides[1].pets[0].current_hp = 0;
        state.sides[1].pets[0].fainted = true;

        let engine = BattleEngine::new(None, None, |_a, _d| 1.0);
        let ended = engine.faint_handler.process_faints(&mut state, &[1]);

        assert!(ended);
        assert_eq!(state.winner, Some(0), "无占位且全灭 ⇒ 判我方胜（原行为）");
    }

    /// 恢复点：未知槽被协议揭示为真身后，`execute_pre_action` 自动补换人并解除暂停。
    #[test]
    fn test_unknown_lineup_resumes_after_reveal() {
        let mut state = create_test_state();
        let placeholder = {
            let mut p = state.sides[1].pets[0].clone();
            p.is_placeholder = true;
            p.instance_id += 1;
            p
        };
        for i in 0..5 {
            let mut p = placeholder.clone();
            p.instance_id = 100 + i;
            state.sides[1].pets.push(p);
        }
        state.sides[1].current_idx = 0;
        state.sides[1].pets[0].current_hp = 0;
        state.sides[1].pets[0].fainted = true;

        let engine = BattleEngine::new(None, None, |_a, _d| 1.0);
        assert!(engine.faint_handler.process_faints(&mut state, &[1]));

        // 仍无候选 ⇒ 保持挂起（不推进、不判负）
        assert!(engine.execute_pre_action(&mut state));
        assert!(state.winner.is_none());
        assert!(state
            .pending_switch
            .as_ref()
            .is_some_and(|r| r.source == crate::truth_winner::LINEUP_UNREVEALED_SOURCE));

        // 协议揭示：占位槽 1 翻成真身（battle_upsert_creature 的效果）
        state.sides[1].pets[1].is_placeholder = false;
        state.sides[1].pets[1].fainted = false;
        state.sides[1].pets[1].current_hp = 100;

        let halted = engine.execute_pre_action(&mut state);
        assert!(!halted, "候选出现后应恢复推演（不判负也不挂起）");
        assert!(state.winner.is_none());
        assert!(state.pending_switch.is_none(), "换人完成，暂停应被解除");
        assert_eq!(state.sides[1].current_idx, 1, "应换到新揭示的真身");
        assert!(!state.sides[1].current_pet().fainted);
    }

    /// 测试通知型特性 on_energy_gained 的按特性名分发（包裹 with_energy_and_heal_callback）。
    #[test]
    fn test_energy_gained_notification_via_wrapper() {
        use crate::abilities::r#trait::Trait;
        use crate::abilities::trait_aware_hooks::TraitAwareHooks;
        use crate::abilities::trait_registry::TraitRegistry;
        use crate::engine::effect_context::EffectContext;

        /// 测试用通知型特性：获得能量时记录 trait_buff。
        struct NotifyTrait;
        impl Trait for NotifyTrait {
            fn on_energy_gained(&self, ctx: &mut dyn EffectContext, side_idx: usize, amount: i32) {
                ctx.add_trait_buff(side_idx, "_notified_energy", amount);
            }
        }

        let mut reg = TraitRegistry::new();
        reg.register("通知型", Box::new(NotifyTrait));
        let engine = BattleEngine::new(
            Some(Box::new(TraitAwareHooks::new(reg))),
            None,
            |_attack_type, _defender_types| 1.0,
        );
        let mut state = create_test_state();
        state.sides[0].current_pet_mut().spec.trait_name = Some("通知型".to_string());
        state.sides[0].current_pet_mut().energy = 5;

        engine.ability_hooks.with_energy_and_heal_callback(&mut state, 0, &mut |st| {
            let gained = engine.gain_energy_with_interception(st, 0, 3);
            assert_eq!(gained, 3);
        });
        // 特性应收到 on_energy_gained 通知
        assert_eq!(
            state.sides[0].current_pet().trait_buffs.get("_notified_energy"),
            Some(&3)
        );
        // 包裹结束后拦截标记恢复为 None
        assert_eq!(state.heal_hook_side, None);
    }

    /// 测试回复拦截链（包裹 with_energy_and_heal_callback + heal_with_interception）：
    /// 戏耍拦截回复并转为对敌方直接伤害。
    #[test]
    fn test_heal_interception_xi_shua_via_wrapper() {
        let mut state = create_test_state();
        let engine = BattleEngine::new(
            None,
            None,
            |_attack_type, _defender_types| 1.0,
        );
        // side 0 持有戏耍（default_registry 已注册），可回复空间 50
        state.sides[0].current_pet_mut().spec.trait_name = Some("戏耍".to_string());
        state.sides[0].current_pet_mut().current_hp = 50;
        state.sides[1].current_pet_mut().current_hp = 80;

        engine.ability_hooks.with_energy_and_heal_callback(&mut state, 0, &mut |st| {
            let healed = engine.heal_with_interception(st, 0, 30, false);
            assert_eq!(healed, 0, "戏耍应拦截回复");
        });
        // 自身不回复
        assert_eq!(state.sides[0].current_pet().current_hp, 50);
        // 敌方被扣实际回复量 30（80 → 50）
        assert_eq!(state.sides[1].current_pet().current_hp, 50);
    }

    /// 测试未包裹时 heal_with_interception 直接回复（拦截链不激活）。
    #[test]
    fn test_heal_without_wrapper_direct() {
        let mut state = create_test_state();
        let engine = BattleEngine::new(
            None,
            None,
            |_attack_type, _defender_types| 1.0,
        );
        state.sides[0].current_pet_mut().spec.trait_name = Some("戏耍".to_string());
        state.sides[0].current_pet_mut().current_hp = 50;
        // 未包裹 with_energy_and_heal_callback → 拦截链未激活 → 直接回复
        let healed = engine.heal_with_interception(&mut state, 0, 30, false);
        assert_eq!(healed, 30);
        assert_eq!(state.sides[0].current_pet().current_hp, 80);
    }

    /// 性格枚举（浮窗伤害范围，D12）：**30 档、无中性档**、提升项 ≠ 降低项、组合唯一。
    ///
    /// 对齐参考端 `lib/models/pet_nature.dart`：游戏中不存在「中性 / 无性格」精灵，
    /// 故本枚举不含中性档（与 `NatureModifier::neutral()` 兜底契约区分）。
    #[test]
    fn test_nature_variants_enumerates_30_non_neutral() {
        use damage_core::StatType;

        let natures = nature_variants();
        assert_eq!(natures.len(), NATURE_VARIANT_COUNT, "应为 30 档");
        assert_eq!(natures.len(), 30, "6 提升项 × 5 减项 = 30");

        let mut pairs: Vec<(StatType, StatType)> = Vec::with_capacity(natures.len());
        for n in &natures {
            let inc = n.increased_stat.expect("每档必有提升项（无中性档）");
            let dec = n.decreased_stat.expect("每档必有降低项（无中性档）");
            assert_ne!(inc, dec, "提升项与降低项不可同为一项");
            assert!(!pairs.contains(&(inc, dec)), "性格组合不可重复");
            pairs.push((inc, dec));
        }
        assert_eq!(pairs.len(), 30, "30 个有序对且无重复");

        // 顺序敏感自检：第 1 条「聪明 魔攻+ 物攻-」、第 30 条「踏实 生命+ 速度-」
        let first = natures.first().unwrap();
        assert_eq!(first.increased_stat, Some(StatType::MagicAttack));
        assert_eq!(first.decreased_stat, Some(StatType::Attack));
        let last = natures.last().unwrap();
        assert_eq!(last.increased_stat, Some(StatType::Hp));
        assert_eq!(last.decreased_stat, Some(StatType::Speed));
    }

    /// 受击方未知配置全枚举（D4 / D10 / D12）：
    /// - 单特性下 = `5(生命 IV) × 5(物防 IV) × 5(魔防 IV) × 30(性格) = 3750`；
    /// - 受击方仅 **生命/物防/魔防** 进入伤害链路 → 仅这三项随枚举变化，
    ///   物攻/魔攻/速度沿用模板；特性名逐变体透传；
    /// - 种族值未注入（含缺省全 0）→ 返回**空**（调用方回退，不 panic）。
    #[test]
    fn test_enumerate_defender_stat_variants_full_space() {
        use crate::models::battle_pet_spec::PetStatsSpec;

        let base = damage_core::PetBaseStats::new(100, 100, 130, 100, 100, 120);
        let template = PetStatsSpec {
            hp: 320,
            attack: 70,
            magic_attack: 130,
            defense: 105,
            magic_defense: 85,
            speed: 80,
        };

        let variants =
            enumerate_defender_stat_variants(&base, &template, &[Some("测试特性".to_string())], 60);
        assert_eq!(variants.len(), 3750, "5³ × 30 = 3750 组合");

        let mut hp_seen = std::collections::HashSet::new();
        let mut def_seen = std::collections::HashSet::new();
        let mut mdef_seen = std::collections::HashSet::new();
        for v in &variants {
            assert_eq!(v.stats.attack, template.attack, "物攻不参与枚举");
            assert_eq!(v.stats.magic_attack, template.magic_attack, "魔攻不参与枚举");
            assert_eq!(v.stats.speed, template.speed, "速度不参与枚举");
            assert_eq!(v.trait_name.as_deref(), Some("测试特性"), "特性名透传");
            hp_seen.insert(v.stats.hp);
            def_seen.insert(v.stats.defense);
            mdef_seen.insert(v.stats.magic_defense);
        }
        assert!(
            hp_seen.len() > 1 && def_seen.len() > 1 && mdef_seen.len() > 1,
            "生命/物防/魔防应随 IV×性格 变化: hp={} def={} mdef={}",
            hp_seen.len(),
            def_seen.len(),
            mdef_seen.len()
        );

        // 种族值未注入（任一为 0）→ 空（降级通道）
        let zero = damage_core::PetBaseStats::new(0, 100, 100, 100, 100, 100);
        assert!(
            enumerate_defender_stat_variants(&zero, &template, &[None], 60).is_empty(),
            "种族值缺省应返回空（降级）"
        );

    }

    /// ADR-470：去重保序、大幅缩量、且每维 min/max 与全量枚举逐位一致
    ///（min/max 类消费方等价性的机械证明）。
    #[test]
    fn dedupe_stat_variants_preserves_minmax_and_order() {
        use crate::models::battle_pet_spec::PetStatsSpec;
        let base = damage_core::PetBaseStats::new(100, 100, 130, 100, 100, 120);
        let template = PetStatsSpec {
            hp: 320,
            attack: 70,
            magic_attack: 130,
            defense: 105,
            magic_defense: 85,
            speed: 80,
        };
        let full =
            enumerate_defender_stat_variants(&base, &template, &[Some("测试特性".to_string())], 60);
        assert_eq!(full.len(), 3750);

        let deduped = dedupe_stat_variants(full.clone());
        println!(
            "[ADR-470] 全枚举 {} → 互异 {}（去重率 {:.1}×）",
            full.len(),
            deduped.len(),
            full.len() as f64 / deduped.len() as f64
        );
        // 攻/魔攻/速度恒模板值 ⇒ 键由 (hp, def, mdef) 主导，互异数必须显著小于 3750。
        assert!(
            deduped.len() < full.len(),
            "去重应缩量：{} → {}",
            full.len(),
            deduped.len()
        );
        // 上界 = (hp, def, mdef) 各 5 IV × 性格 ±10% 档 ≤15（本游戏性格对 HP 也有档位，
        // 实测 hp 维互异 > 5）⇒ ≤15³=3375；实测 1625（去重率 2.3×）。
        assert!(
            deduped.len() <= 15 * 15 * 15,
            "互异组合 ≤ 15³=3375：实测 {}",
            deduped.len()
        );
        // 保序（首次出现）：去重结果的键序列 = 全量序列去重后的键序列。
        let key = |v: &DefenderStatVariant| {
            (
                v.stats.hp,
                v.stats.defense,
                v.stats.magic_defense,
                v.trait_name.clone(),
            )
        };
        let mut expected_keys = std::collections::HashSet::new();
        let full_keys: Vec<_> = full.iter().map(key).collect();
        for k in &full_keys {
            expected_keys.insert(k.clone());
        }
        assert_eq!(deduped.iter().map(key).collect::<Vec<_>>().len(), deduped.len());
        for v in &deduped {
            assert!(expected_keys.contains(&key(v)), "去重结果键必须来自全量枚举");
        }
        // 每维 min/max 与全量逐位一致（消费方等价性）。
        for dim in [
            |v: &DefenderStatVariant| v.stats.hp,
            |v: &DefenderStatVariant| v.stats.defense,
            |v: &DefenderStatVariant| v.stats.magic_defense,
        ] {
            assert_eq!(
                deduped.iter().map(dim).min(),
                full.iter().map(dim).min(),
                "去重后 min 漂移"
            );
            assert_eq!(
                deduped.iter().map(dim).max(),
                full.iter().map(dim).max(),
                "去重后 max 漂移"
            );
        }
    }
    /// ADR-341：候选面板枚举必须**随实战等级**变化（此前恒 60 级 ⇒ 降级精灵反解错档）。
    #[test]
    fn stat_variant_enumeration_follows_battle_level() {
        let base = damage_core::PetBaseStats::new(100, 120, 90, 110, 95, 130);
        let template = crate::models::battle_pet_spec::PetStatsSpec {
            hp: 300, attack: 250, magic_attack: 200, defense: 220, magic_defense: 210, speed: 240,
        };
        let at_60 = enumerate_defender_stat_variants(&base, &template, &[None], 60);
        let at_20 = enumerate_defender_stat_variants(&base, &template, &[None], 20);
        assert!(!at_60.is_empty() && !at_20.is_empty(), "两档等级都应能枚举");
        // 取同一变体下标比较：低等级的 HP/物防候选必须显著更低。
        let h60 = at_60[0].stats.hp;
        let h20 = at_20[0].stats.hp;
        let d60 = at_60[0].stats.defense;
        let d20 = at_20[0].stats.defense;
        assert!(h20 < h60, "HP 候选应随等级下降：{h20} vs {h60}");
        assert!(d20 < d60, "物防候选应随等级下降（受伤变高）：{d20} vs {d60}");
    }

}
impl BattleEngine {
    /// Attach or clear versioned pet data before standalone queries or after a restore.
    pub fn bind_state_parameters(&self, state: &mut BattleState) {
        for pet in state.sides.iter_mut().flat_map(|side| &mut side.pets) {
            if self.rules.version().is_some() {
                if !pet.parameter_source.as_ref().is_some_and(|old| Arc::ptr_eq(old, &self.rules)) {
                    pet.parameter_source = Some(Arc::clone(&self.rules));
                }
            } else {
                pet.parameter_source = None;
            }
        }
    }
}

impl BattleEngine {
    /// Initialize a fresh team only. Restores must preserve counters from the snapshot.
    pub fn side_for_format(
        &self,
        team: crate::models::battle_team_spec::BattleTeamSpec,
        mut pets: Vec<crate::models::pet_battle_state::PetBattleState>,
        format: crate::models::match_format::MatchFormat,
    ) -> crate::models::battle_state::BattleSide {
        use crate::models::match_format::MatchFormat;
        let lives = match format {
            MatchFormat::Singles66 => self.rules().param_i32(907, format.initial_lives()),
            MatchFormat::Draft3v3 => self.rules().param_i32(908, format.initial_lives()),
        };
        for pet in &mut pets {
            pet.parameter_source = self.rules.version().is_some().then(|| self.rules.clone());
        }
        let mut side = crate::models::battle_state::BattleSide::new_with_lives(team, pets, lives);
        side.resonance_uses_left = super::resonance_phase_resolver::resonance_max_uses_with_rules(
            self.rules(), side.team_spec.resonance_magic.as_deref());
        side
    }
}
