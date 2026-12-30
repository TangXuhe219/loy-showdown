use std::collections::{HashMap, HashSet};

use crate::engine::effect_context::EngineContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::damage_result::DamageResult;

use super::skill_effect::SkillEffect;

/// 技能效果注册表。
///
/// 按技能名注册 [SkillEffect] 实例，引擎通过 [resolve] 方法查询当前技能的效果。
/// 未注册的技能名回退到 None（由调用方决定默认行为，如使用 NoSkillEffect）。
pub struct SkillEffectRegistry {
    pub(crate) rules: std::sync::Arc<crate::balance::BattleRules>,
    configured: HashSet<String>,
    effects: HashMap<String, Box<dyn SkillEffect>>,
    /// 被动监听技能名集合（仅这些技能会被遍历调用被动钩子）。
    passive_watcher_names: HashSet<String>,
}

impl SkillEffectRegistry {
    pub(crate) fn bind_parameters(&mut self, rules: std::sync::Arc<crate::balance::BattleRules>) {
        if self.rules.has_parameters() || rules.has_parameters() {
            let builtins = Self::for_rules(&rules);
            // Refresh configured handlers. In a parameterized battle, supply
            // missing built-ins from this version, never the global registry.
            for (name, handler) in builtins.effects {
                let missing = rules.has_parameters() && !self.effects.contains_key(&name);
                if !missing && !self.configured.contains(&name) { continue; }
                if builtins.passive_watcher_names.contains(&name) {
                    self.passive_watcher_names.insert(name.clone());
                }
                if builtins.configured.contains(&name) {
                    self.configured.insert(name.clone());
                }
                self.effects.insert(name, handler);
            }
        }
        for handler in self.effects.values_mut() {
            handler.bind_parameters(&rules);
        }
        self.rules = rules;
    }


    /// 创建空的技能效果注册表。
    pub fn new() -> Self {
        Self {
            rules: std::sync::Arc::new(crate::balance::BattleRules::UPSTREAM),
            configured: HashSet::new(),
            effects: HashMap::new(),
            passive_watcher_names: HashSet::new(),
        }
    }

    /// 注册一个技能效果。
    pub fn register(&mut self, name: &str, effect: Box<dyn SkillEffect>) {
        self.configured.remove(name);
        let mut handler = effect;
        handler.bind_parameters(&self.rules);
        self.effects.insert(name.to_string(), handler);
    }

    /// 注册一个被动监听技能。
    pub fn register_passive_watcher(&mut self, name: &str) {
        self.passive_watcher_names.insert(name.to_string());
    }

    /// 按技能名解析技能效果实例。
    ///
    /// `应对！X` 变体技能（官方表独立 id/name）无独立注册时回退到基础名 `X`
    /// （防御/状态效果与基础技同源；应对成功附加走 counter 钩子）。此前只精确查
    /// 名字 ⇒ 应对！纤维化 等防御变体完全不执行减伤（Table2 T12 41 vs 210 实证）。
    pub fn resolve(&self, name: &str) -> Option<&dyn SkillEffect> {
        if let Some(effect) = self.effects.get(name) {
            return Some(effect.as_ref());
        }
        let base = BattleSkillSpec::base_skill_name(name);
        if base != name {
            return self.effects.get(base).map(|b| b.as_ref());
        }
        None
    }

    /// 检查技能是否为被动监听技能。
    pub fn is_passive_watcher(&self, name: &str) -> bool {
        self.passive_watcher_names.contains(name)
    }

    /// 获取所有已注册的技能名。
    pub fn registered_names(&self) -> Vec<&str> {
        self.effects.keys().map(|s| s.as_str()).collect()
    }

    /// 该技能的规则能力描述（分析/配置消费；未实现/未注册返回空）。
    ///
    /// 来源 = 技能效果实现自身的 [`SkillEffect::rule_capabilities`]，不是描述文本。
    pub fn rule_capabilities(
        &self,
        name: &str,
    ) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        self.resolve(name)
            .map(|e| e.rule_capabilities())
            .unwrap_or_default()
    }

    /// 从技能迭代器中一次性提取已注册为被动监听的技能子集（仅克隆命中项）。
    ///
    /// ADR-047 [O-2] 热路径克隆消除：本注册表的钩子在每次入场 / 技能释放 /
    /// 回合起止都会触发，MCTS 每次模拟的每个回合都会走到；历史上钩子入口
    /// 克隆整组 [BattleSkillSpec]（多字符串字段的深拷贝）为引擎最大分配压力点。
    ///
    /// 无法改为「传入已借用的技能切片」：[EngineContext] 包装
    /// `&mut BattleState`，技能的不可变借用无法跨越效果上下文存活
    /// （重构 effect_context 属另一立项范围），故在构建上下文前以
    /// 「命中过滤 + 按值快照」替代全量克隆——绝大多数精灵不携带被动
    /// 监听技能，此时零分配并整体跳过钩子（含上下文构建）。
    fn filter_watchers<'a, I>(&self, skills: I) -> Vec<BattleSkillSpec>
    where
        I: IntoIterator<Item = &'a BattleSkillSpec>,
    {
        skills
            .into_iter()
            .filter(|skill| self.is_passive_watcher(&skill.name))
            .cloned()
            .collect()
    }

    // Snapshot listeners before dispatch. Effects may rotate or replace slots while
    // iterating. Borrow the equipped slots and clone only actual passive listeners.
    fn equipped_watchers(&self, pet: &crate::models::pet_battle_state::PetBattleState) -> Vec<BattleSkillSpec> {
        let face = pet.carried_skills_override.as_deref().unwrap_or(&pet.spec.skills);
        if pet.skill_replacements.is_none() && pet.skill_morphs.is_none()
            && pet.qiao_bian_morphs.is_none() && pet.permanent_skill_name_replacements.is_empty() {
            return self.filter_watchers(face.iter());
        }
        self.filter_watchers((0..face.len()).filter_map(|i| pet.action_skill_ref(i)))
    }

    /// 触发入场时的被动监听钩子。
    ///
    /// 在引擎精灵入场流程中调用（首发首回合 / 替补换人入场 / 阵亡换入）。
    /// 遍历当前精灵的 runtimeSkills，对注册了被动监听的技能调用 [onInitialEntry]。
    pub fn invoke_initial_entry(&self, state: &mut BattleState, side_idx: usize, turn: i32) {
        let current_idx = state.sides[side_idx].current_idx;
        let skills = self.equipped_watchers(&state.sides[side_idx].pets[current_idx]);
        if skills.is_empty() {
            return;
        }
        let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.rules);
        for skill in &skills {
            if let Some(effect) = self.resolve(&skill.name) {
                effect.on_initial_entry(&mut ctx, side_idx, skill, turn);
            }
        }
    }

    /// 触发技能使用后的被动监听钩子。
    ///
    /// 在引擎 [_executeSkillForSide] 技能释放流程的最后调用（步骤9 之后）。
    /// 遍历当前精灵的 runtimeSkills，对注册了被动监听的技能调用 [onAfterSkillUsed]。
    pub fn invoke_after_skill_used(
        &self,
        state: &mut BattleState,
        side_idx: usize,
        used_skill: &BattleSkillSpec,
    ) {
        let current_idx = state.sides[side_idx].current_idx;
        let pet = &state.sides[side_idx].pets[current_idx];
        let skills = self.equipped_watchers(pet);
        if skills.is_empty() {
            return;
        }
        let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.rules);
        for skill in &skills {
            if let Some(effect) = self.resolve(&skill.name) {
                effect.on_after_skill_used(&mut ctx, side_idx, skill, used_skill);
            }
        }
    }

    /// 触发受到伤害后的被动监听钩子。
    ///
    /// 在引擎 [_executeSkillForSide] 主伤害应用后调用（防守方视角）。
    /// 遍历防守方精灵的 runtimeSkills，对注册了被动监听的技能调用 [onAfterTakenDamage]。
    pub fn invoke_after_taken_damage(
        &self,
        state: &mut BattleState,
        defender_idx: usize,
        attacker_idx: usize,
        used_skill: &BattleSkillSpec,
        result: &DamageResult,
    ) {
        let current_idx = state.sides[defender_idx].current_idx;
        let skills = self.equipped_watchers(&state.sides[defender_idx].pets[current_idx]);
        if skills.is_empty() {
            return;
        }
        let mut ctx = EngineContext::new_status(state, defender_idx).with_rules(&self.rules);
        for skill in &skills {
            if let Some(effect) = self.resolve(&skill.name) {
                effect.on_after_taken_damage(
                    &mut ctx,
                    defender_idx,
                    skill,
                    attacker_idx,
                    used_skill,
                    result,
                );
            }
        }
    }

    /// 触发应对成功后的被动监听钩子。
    ///
    /// 在引擎 [_phaseSkill] 应对成功判定后调用（步骤7 之后）。
    /// 遍历应对方精灵的 runtimeSkills，对注册了被动监听的技能调用 [onAnyCounterSuccess]。
    pub fn invoke_any_counter_success(
        &self,
        state: &mut BattleState,
        side_idx: usize,
        counter_skill: &BattleSkillSpec,
        countered_side: usize,
    ) {
        let current_idx = state.sides[side_idx].current_idx;
        let skills = self.equipped_watchers(&state.sides[side_idx].pets[current_idx]);
        if skills.is_empty() {
            return;
        }
        let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.rules);
        for skill in &skills {
            if let Some(effect) = self.resolve(&skill.name) {
                effect.on_any_counter_success(
                    &mut ctx,
                    side_idx,
                    skill,
                    counter_skill,
                    countered_side,
                );
            }
        }
    }

    /// 触发下场时的被动监听钩子。
    ///
    /// 在引擎精灵下场流程中调用（主动换人 / 强制换人），
    /// 位于 [AbilityHooks.onSwitchOut] 之后、清除旧精灵状态之前。
    /// 遍历下场精灵的 runtimeSkills，对注册了被动监听的技能调用 [onSwitchOut]。
    pub fn invoke_switch_out(&self, state: &mut BattleState, side_idx: usize, old_pet_idx: usize) {
        let skills = self.equipped_watchers(&state.sides[side_idx].pets[old_pet_idx]);
        if skills.is_empty() {
            return;
        }
        let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.rules);
        for skill in &skills {
            if let Some(effect) = self.resolve(&skill.name) {
                effect.on_switch_out(&mut ctx, side_idx, skill);
            }
        }
    }

    /// 触发回合开始时的被动监听钩子。
    ///
    /// 在引擎回合开始阶段（2.2）调用，位于 [AbilityHooks.onTurnStart] 之后。
    /// 遍历 spec.skills + extraSkills（原始技能列表），而非 runtimeSkills，
    /// 确保变形技能本身始终能被找到。
    pub fn invoke_turn_start(&self, state: &mut BattleState, side_idx: usize, turn: i32) {
        let current_idx = state.sides[side_idx].current_idx;
        let pet = &state.sides[side_idx].pets[current_idx];
        let face = pet.carried_skills_override.as_deref().unwrap_or(&pet.spec.skills);
        let skills = self.filter_watchers(face.iter().chain(pet.extra_skills.iter()));
        if skills.is_empty() {
            return;
        }
        let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.rules);
        for skill in &skills {
            if let Some(effect) = self.resolve(&skill.name) {
                effect.on_turn_start(&mut ctx, side_idx, skill, turn);
            }
        }
    }

    /// 触发回合末时的被动监听钩子。
    ///
    /// 在引擎回合末阶段（2.5）调用，位于 [AbilityHooks.onTurnEnd] 之后。
    /// 遍历当前精灵的 runtimeSkills，对注册了被动监听的技能调用 [onTurnEnd]。
    pub fn invoke_turn_end(&self, state: &mut BattleState, side_idx: usize, turn: i32) {
        let current_idx = state.sides[side_idx].current_idx;
        let skills = self.equipped_watchers(&state.sides[side_idx].pets[current_idx]);
        if skills.is_empty() {
            return;
        }
        let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.rules);
        for skill in &skills {
            if let Some(effect) = self.resolve(&skill.name) {
                effect.on_turn_end(&mut ctx, side_idx, skill, turn);
            }
        }
    }

    /// 触发传动变化后的被动监听钩子。
    ///
    /// 在引擎 2.0 传动阶段（[_phaseTransmission]）完成后调用。
    /// 遍历当前精灵的 runtimeSkills，对注册了被动监听的技能调用 [onTransmissionChanged]。
    pub fn invoke_transmission_changed(
        &self,
        state: &mut BattleState,
        side_idx: usize,
        changed_skill_ids: &HashSet<String>,
    ) {
        if changed_skill_ids.is_empty() {
            return;
        }
        let current_idx = state.sides[side_idx].current_idx;
        let skills = self.equipped_watchers(&state.sides[side_idx].pets[current_idx]);
        if skills.is_empty() {
            return;
        }
        let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.rules);
        for skill in &skills {
            if let Some(effect) = self.resolve(&skill.name) {
                effect.on_transmission_changed(&mut ctx, side_idx, skill, changed_skill_ids);
            }
        }
    }
/// 创建包含所有已实现技能效果的默认注册表。
    pub fn default_registry() -> Self {
        Self::for_rules(&std::sync::Arc::new(crate::balance::BattleRules::UPSTREAM))
    }

    pub fn for_rules(rules: &std::sync::Arc<crate::balance::BattleRules>) -> Self {
        let mut reg = Self::new();
        reg.rules = rules.clone();
        // 第一批 - 状态/防御技能
        reg.register("聚能", Box::new(super::skill_effects::GatherEnergySkillEffect));
        // 等待（pak 技能表 7000012，「精灵无法释放任何技能」）：眩晕回合的强制空动作。
        // 语义 = 无效果 / 0 能耗 / **固定能耗**（不受能耗增减影响，与聚能同类通用动作）。
        // 复用既有 `NoSkillEffect`（空实现）而非新增同构类型（L2-011）。
        // 眩晕门（skill_phase_resolver 0.9）先行 skip_to_end ⇒ 此处恒为空操作；
        // 注册的意义 = 「等待」是**已登记的真实技能**，不再落未映射占位。
        reg.register("等待", Box::new(super::skill_effects::NoSkillEffect));
        reg.register("氧输送", Box::new(super::skill_effects::OxygenTransportSkillEffect));
        reg.register("魔法增效", Box::new(super::skill_effects::MagicBoostSkillEffect));
        reg.register("力量增效", Box::new(super::skill_effects::PowerBoostSkillEffect));
        reg.register("怒火", Box::new(super::skill_effects::FurySkillEffect));
        // 第一批 - 异常状态附加
        reg.register("毒针", Box::new(super::skill_effects::PoisonStatusEffect(rules.param_i32(311, 1))));
        reg.configured.insert("毒针".to_owned());
        reg.register("毒液渗透", Box::new(super::skill_effects::PoisonStatusEffect(rules.param_i32(310, 1))));
        reg.configured.insert("毒液渗透".to_owned());
        reg.register("腐蚀酸液", Box::new(super::skill_effects::PoisonStatusEffect(rules.param_i32(319, 2))));
        reg.configured.insert("腐蚀酸液".to_owned());
        reg.register("毒囊", Box::new(super::skill_effects::DuNangSkillEffect));
        reg.register("易燃物质", Box::new(super::skill_effects::BurnStatusEffect(rules.param_i32(308, 4))));
        reg.configured.insert("易燃物质".to_owned());
        reg.register("炙热波动", Box::new(super::skill_effects::ZhiReBoDongSkillEffect));
        reg.register("烈焰风暴", Box::new(super::skill_effects::BurnStatusEffect(rules.param_i32(315, 6))));
        reg.configured.insert("烈焰风暴".to_owned());
        reg.register("暴风雪", Box::new(super::skill_effects::FreezeStatusEffect(rules.param_i32(309, 1))));
        reg.configured.insert("暴风雪".to_owned());
        reg.register("滚雪球", Box::new(super::skill_effects::GunXueQiuSkillEffect));
        reg.register("寒潮", Box::new(super::skill_effects::HanChaoSkillEffect));
        // 第一批 - 吸血
        reg.register("暗突袭", Box::new(super::skill_effects::AnTuXiSkillEffect));
        reg.register("龙之利爪", Box::new(super::skill_effects::LifestealSkillEffect(rules.param_f64(89, 0.5))));
        reg.configured.insert("龙之利爪".to_owned());
        reg.register("汲取", Box::new(super::skill_effects::LifestealSkillEffect(rules.param_f64(183, 1.0))));
        reg.configured.insert("汲取".to_owned());
        reg.register("蝙蝠", Box::new(super::skill_effects::LifestealSkillEffect(rules.param_f64(184, 1.0))));
        reg.configured.insert("蝙蝠".to_owned());
        // 第一批 - 能力等级变化
        reg.register("寒风吹", Box::new(super::skill_effects::StatBuffAttackSkillEffect { target: 1, stat: "magicDefense", delta: -rules.param_i32(303, 5) }));
        reg.configured.insert("寒风吹".to_owned());
        reg.register("网缚", Box::new(super::skill_effects::StatBuffAttackSkillEffect { target: 1, stat: "defense", delta: -rules.param_i32(318, 3) }));
        reg.configured.insert("网缚".to_owned());
        reg.register("炎打", Box::new(super::skill_effects::StatBuffAttackSkillEffect { target: 0, stat: "defense", delta: -rules.param_i32(314, 4) }));
        reg.configured.insert("炎打".to_owned());
        reg.register("超导加速", Box::new(super::skill_effects::StatBuffAttackSkillEffect { target: 0, stat: "speed", delta: rules.param_i32(323, 3) }));
        reg.configured.insert("超导加速".to_owned());
        reg.register("丢冰块", Box::new(super::skill_effects::StatBuffAttackSkillEffect { target: 1, stat: "speed", delta: -rules.param_i32(300, 3) }));
        reg.configured.insert("丢冰块".to_owned());
        // 第一批 - 应对状态效果（A类威力倍率）
        reg.register("偷袭", Box::new(super::skill_effects::CounterPowerPercentSkillEffect(rules.param_f64(84, 2.0))));
        reg.configured.insert("偷袭".to_owned());
        reg.register("吹炎", Box::new(super::skill_effects::CounterPowerPercentSkillEffect(1.0)));
        reg.register("无影脚", Box::new(super::skill_effects::CounterPowerPercentSkillEffect(1.0)));
        reg.register("爆冲", Box::new(super::skill_effects::CounterPowerPercentSkillEffect(rules.param_f64(86, 4.0))));
        reg.configured.insert("爆冲".to_owned());
        reg.register("突袭", Box::new(super::skill_effects::CounterPowerPercentSkillEffect(rules.param_f64(87, 2.0))));
        reg.configured.insert("突袭".to_owned());
        reg.register("虫击", Box::new(super::skill_effects::CounterPowerIgnoreResistanceSkillEffect(1.0)));
        reg.register("铁蒺藜", Box::new(super::skill_effects::CounterPowerPercentSkillEffect(1.0)));
        reg.register("闪燃", Box::new(super::skill_effects::CounterPowerPercentSkillEffect(rules.param_f64(88, 3.0))));
        reg.configured.insert("闪燃".to_owned());
        reg.register("龙卷风", Box::new(super::skill_effects::CounterPowerPercentSkillEffect(rules.param_f64(90, 0.5))));
        reg.configured.insert("龙卷风".to_owned());
        reg.register("技巧打击", Box::new(super::skill_effects::CounterPowerPercentSkillEffect(rules.param_f64(85, 9.0))));
        reg.configured.insert("技巧打击".to_owned());
        reg.register("愿力冲击", Box::new(super::skill_effects::CounterPowerPercentSkillEffect(rules.param_f64(226, 1.5))));
        reg.configured.insert("愿力冲击".to_owned());
        reg.register("鸩毒", Box::new(super::skill_effects::ZhenDuSkillEffect));
        // 第一批 - 应对状态效果（B类连击变化）
        reg.register("散手", Box::new(super::skill_effects::CounterFixedHitCountSkillEffect(rules.param_i32(307, 6))));
        reg.configured.insert("散手".to_owned());
        reg.register("连续爪击", Box::new(super::skill_effects::CounterDoubleHitCountSkillEffect));
        reg.register("追打", Box::new(super::skill_effects::CounterFixedHitCountSkillEffect(rules.param_i32(325, 3))));
        reg.configured.insert("追打".to_owned());
        // 第一批 - 应对状态效果（H类打断）
        reg.register("斩断", Box::new(super::skill_effects::CounterInterruptSkillEffect));
        reg.register("阻断", Box::new(super::skill_effects::CounterInterruptSkillEffect));
        reg.register("地刺", Box::new(super::skill_effects::CounterInterruptSkillEffect));
        reg.register("截拳", Box::new(super::skill_effects::JieQuanSkillEffect));
        // 第一批 - 应对状态效果（C类能耗永久）
        reg.register("天洪", Box::new(super::skill_effects::CounterPermanentCostReductionSkillEffect(rules.param_i32(302, 6))));
        reg.configured.insert("天洪".to_owned());
        reg.register("水刃", Box::new(super::skill_effects::CounterPermanentCostReductionSkillEffect(rules.param_i32(312, 3))));
        reg.configured.insert("水刃".to_owned());
        // 第一批 - 应对状态效果（D类状态附加变化）
        reg.register("极寒领域", Box::new(super::skill_effects::JiHanLingYuSkillEffect));
        reg.register("错乱", Box::new(super::skill_effects::CuoLuanSkillEffect));
        // 第一批 - 应对状态效果（E类回复）
        reg.register("抽枝", Box::new(super::skill_effects::ChouZhiSkillEffect));
        // 第一批 - 应对状态效果（F类吸血）
        reg.register("撕裂", Box::new(super::skill_effects::SiLieSkillEffect));
        // 第一批 - 应对状态效果（G类属性变化）
        reg.register("崩拳", Box::new(super::skill_effects::CounterStatBuffSkillEffect { target: 0, stat: "attack", delta: rules.param_i32(305, 10), pre_damage: true, base_delta_when_not_counter: None }));
        reg.configured.insert("崩拳".to_owned());
        reg.register("裂石", Box::new(super::skill_effects::CounterStatBuffSkillEffect { target: 1, stat: "defense", delta: -rules.param_i32(322, 8), pre_damage: false, base_delta_when_not_counter: None }));
        reg.configured.insert("裂石".to_owned());
        reg.register("跌落", Box::new(super::skill_effects::CounterStatBuffSkillEffect { target: 0, stat: "attack", delta: rules.param_i32(324, 5), pre_damage: false, base_delta_when_not_counter: Some(-rules.param_i32(50, 5)) }));
        reg.configured.insert("跌落".to_owned());
        // 第一批 - 应对状态效果（多效果叠加）
        reg.register("地陷", Box::new(super::skill_effects::DiXianSkillEffect));
        // 第一批 - 应对状态效果（I类印记操作）
        reg.register("翅刃", Box::new(super::skill_effects::ChiRenSkillEffect));
        // 第一批 - 应对状态效果（J类特殊）
        reg.register("灾厄", Box::new(super::skill_effects::ZaiESkillEffect));
        reg.register("羽刃", Box::new(super::skill_effects::YuRenSkillEffect));
        reg.register("龙息环爆", Box::new(super::skill_effects::LongXiHuanBaoSkillEffect));
        reg.register("持续高温", Box::new(super::skill_effects::ChiXuGaoWenSkillEffect));
        reg.register("惊吓盒子", Box::new(super::skill_effects::JingXiaHeZiSkillEffect));
        reg.register("冰雹", Box::new(super::skill_effects::BingBaoSkillEffect));
        reg.register("强制重启", Box::new(super::skill_effects::QiangZhiChongQiSkillEffect));
        // 第一批 - 永久威力提升（被动监听）
        reg.register("光能聚集", Box::new(super::skill_effects::GuangNengJuJiSkillEffect));
        reg.register_passive_watcher("光能聚集");
        reg.register("吹火", Box::new(super::skill_effects::ChuiHuoSkillEffect));
        reg.register_passive_watcher("吹火");
        reg.register("山火", Box::new(super::skill_effects::ShanHuoSkillEffect));
        reg.register_passive_watcher("山火");
        reg.register("过曝", Box::new(super::skill_effects::GuoBaoSkillEffect));
        reg.register_passive_watcher("过曝");
        // 第二批 - 攻击后回复能量
        reg.register("偷师", Box::new(super::skill_effects::EnergyRecoverySkillEffect(rules.param_i32(301, 1))));
        reg.configured.insert("偷师".to_owned());
        reg.register("寸拳", Box::new(super::skill_effects::EnergyRecoverySkillEffect(rules.param_i32(304, 1))));
        reg.configured.insert("寸拳".to_owned());
        reg.register("抓挠", Box::new(super::skill_effects::EnergyRecoverySkillEffect(rules.param_i32(306, 1))));
        reg.configured.insert("抓挠".to_owned());
        reg.register("火苗", Box::new(super::skill_effects::EnergyRecoverySkillEffect(rules.param_i32(313, 1))));
        reg.configured.insert("火苗".to_owned());
        reg.register("甩水", Box::new(super::skill_effects::EnergyRecoverySkillEffect(rules.param_i32(316, 1))));
        reg.configured.insert("甩水".to_owned());
        reg.register("种子弹", Box::new(super::skill_effects::EnergyRecoverySkillEffect(rules.param_i32(317, 1))));
        reg.configured.insert("种子弹".to_owned());
        reg.register("虫网", Box::new(super::skill_effects::EnergyRecoverySkillEffect(rules.param_i32(321, 1))));
        reg.configured.insert("虫网".to_owned());
        reg.register("风吹雪", Box::new(super::skill_effects::EnergyRecoverySkillEffect(rules.param_i32(326, 1))));
        reg.configured.insert("风吹雪".to_owned());
        reg.register("鬼火", Box::new(super::skill_effects::EnergyRecoverySkillEffect(rules.param_i32(327, 1))));
        reg.configured.insert("鬼火".to_owned());
        reg.register("魔爪", Box::new(super::skill_effects::EnergyRecoverySkillEffect(rules.param_i32(328, 1))));
        reg.configured.insert("魔爪".to_owned());
        reg.register("藤绞", Box::new(super::skill_effects::EnergyRecoverySkillEffect(rules.param_i32(320, 5))));
        reg.configured.insert("藤绞".to_owned());
        // 第二批 - 条件威力（本次使用型）
        reg.register("破罐破摔", Box::new(super::skill_effects::PoGuanPoShuaiSkillEffect));
        reg.register("筛管奔流", Box::new(super::skill_effects::ShaiGuanBenLiuSkillEffect));
        reg.register("触底强击", Box::new(super::skill_effects::ChuDiQiangJiSkillEffect));
        reg.register("当头棒喝", Box::new(super::skill_effects::DangTouBangHeSkillEffect));
        reg.register("气势一击", Box::new(super::skill_effects::QiShiYiJiSkillEffect));
        reg.register("见招拆招", Box::new(super::skill_effects::JianZhaoChaiZhaoSkillEffect));
        reg.register("扇风", Box::new(super::skill_effects::ShanFengSkillEffect));
        reg.register("回旋踢", Box::new(super::skill_effects::HuiXuanTiSkillEffect));
        reg.register("草虫冲击", Box::new(super::skill_effects::CaoChongChongJiSkillEffect));
        // 第二批 - 永久威力提升（被动监听）
        reg.register("迫近攻击", Box::new(super::skill_effects::PoJinGongJiSkillEffect));
        reg.register_passive_watcher("迫近攻击");
        reg.register("微型斥候", Box::new(super::skill_effects::WeiXingChiHouSkillEffect));
        reg.register_passive_watcher("微型斥候");
        reg.register("能量刃", Box::new(super::skill_effects::NengLiangRenSkillEffect));
        reg.register_passive_watcher("能量刃");
        reg.register("落雷", Box::new(super::skill_effects::LuoLeiSkillEffect));
        reg.register_passive_watcher("落雷");
        reg.register("水波术", Box::new(super::skill_effects::ShuiBoShuSkillEffect));
        reg.register_passive_watcher("水波术");
        reg.register("绵里藏针", Box::new(super::skill_effects::MianLiCangZhenSkillEffect));
        reg.register_passive_watcher("绵里藏针");
        reg.register("齿轮扭矩", Box::new(super::skill_effects::ChiLunNiuJuSkillEffect));
        reg.register_passive_watcher("齿轮扭矩");
        // 气沉丹田（CORR-BATTLE-012 补接）：应对成功被动监听（counterCostDelta 通道）
        reg.register_passive_watcher("气沉丹田");
        // 第二批 - 永久能耗变化（被动监听）
        reg.register("冲撞", Box::new(super::skill_effects::ChongZhuangSkillEffect));
        reg.register_passive_watcher("冲撞");
        reg.register("抛石", Box::new(super::skill_effects::PaoShiSkillEffect));
        reg.register_passive_watcher("抛石");
        reg.register("岩土暴击", Box::new(super::skill_effects::YanTuBaoJiSkillEffect));
        reg.register_passive_watcher("岩土暴击");
        reg.register("水炮", Box::new(super::skill_effects::ShuiPaoSkillEffect));
        reg.register_passive_watcher("水炮");
        reg.register("蓄能轰击", Box::new(super::skill_effects::XuNengHongJiSkillEffect));
        reg.register_passive_watcher("蓄能轰击");
        reg.register("重击", Box::new(super::skill_effects::ZhongJiSkillEffect));
        reg.register_passive_watcher("重击");
        // 第二批 - 迸发
        reg.register("双联脉冲", Box::new(super::skill_effects::ShuangLianMaiChongSkillEffect));
        reg.register("天旋地转", Box::new(super::skill_effects::TianXuanDiZhuanSkillEffect));
        reg.register("引雷", Box::new(super::skill_effects::YinLeiSkillEffect));
        reg.register("电弧", Box::new(super::skill_effects::DianHuSkillEffect));
        reg.register("超导", Box::new(super::skill_effects::ChaoDaoSkillEffect));
        reg.register("雷暴", Box::new(super::skill_effects::LeiBaoSkillEffect));
        // 第二批 - 击败触发
        reg.register("吞噬", Box::new(super::skill_effects::TunShiSkillEffect));
        reg.register("坍缩", Box::new(super::skill_effects::TanSuoSkillEffect));
        reg.register("感染病", Box::new(super::skill_effects::GanRanBingSkillEffect));
        reg.register("流星火雨", Box::new(super::skill_effects::LiuXingHuoYuSkillEffect));
        reg.register("趁火打劫", Box::new(super::skill_effects::ChenHuoDaJieSkillEffect));
        reg.register("阳火增辉", Box::new(super::skill_effects::YangHuiZengHuiSkillEffect));
        // 第二批 - 连击
        reg.register("三连破", Box::new(super::skill_effects::SanLianPoSkillEffect));
        reg.register("电离爆破", Box::new(super::skill_effects::DianLiBaoPoSkillEffect));
        reg.register("冰捆缚", Box::new(super::skill_effects::BingKunFuSkillEffect));
        reg.register("星链", Box::new(super::skill_effects::XingLianSkillEffect));
        reg.register("花炮", Box::new(super::skill_effects::HuaPaoSkillEffect));
        reg.register("聚盐", Box::new(super::skill_effects::JuYanSkillEffect));
        reg.register("埋伏", Box::new(super::skill_effects::MaiFuSkillEffect));
        reg.register("撕咬", Box::new(super::skill_effects::SiYaoSkillEffect));
        reg.register("反击拳", Box::new(super::skill_effects::FanJiQuanSkillEffect));
        reg.register("灵光", Box::new(super::skill_effects::LingGuangSkillEffect));
        reg.register("传感器", Box::new(super::skill_effects::ChuanGanQiSkillEffect));
        reg.register("多维击打", Box::new(super::skill_effects::DuoWeiJiDaSkillEffect));
        reg.register("月光合奏", Box::new(super::skill_effects::YueGuangHeZouSkillEffect));
        reg.register("疾风刺", Box::new(super::skill_effects::JiFengCiSkillEffect));
        reg.register("撒娇", Box::new(super::skill_effects::SaJiaoSkillEffect));
        reg.register("叠势", Box::new(super::skill_effects::DieShiSkillEffect));
        reg.register("乘胜追击", Box::new(super::skill_effects::ChengShengZhuiJiSkillEffect));
        reg.register("孢子爆散", Box::new(super::skill_effects::BaoZiBaoSanSkillEffect));
        reg.register("连续毒针", Box::new(super::skill_effects::LianXuDuZhenSkillEffect));
        reg.register("虫群过境", Box::new(super::skill_effects::ChongQunGuoJingSkillEffect));
        // 阶段3.12 永久连击（5 个）被动监听，对齐 Dart _passiveWatcherNames：
        // 聚盐/撒娇/乘胜追击/孢子爆散走 onAfterSkillUsed，叠势走 onAnyCounterSuccess
        reg.register_passive_watcher("聚盐");
        reg.register_passive_watcher("撒娇");
        reg.register_passive_watcher("叠势");
        reg.register_passive_watcher("乘胜追击");
        reg.register_passive_watcher("孢子爆散");
        // 第二批 - 传动
        reg.register("钢铁洪流", Box::new(super::skill_effects::GangTieHongLiuSkillEffect));
        reg.register("械斗", Box::new(super::skill_effects::XieDouSkillEffect));
        reg.register("磁暴", Box::new(super::skill_effects::CiBaoSkillEffect));
        reg.register("钢钻", Box::new(super::skill_effects::GangZuanSkillEffect));
        reg.register("六自由度", Box::new(super::skill_effects::LiuZiYouDuSkillEffect));
        reg.register("齿轮切开", Box::new(super::skill_effects::ChiLunQieKaiSkillEffect));
        reg.register("啮合传递", Box::new(super::skill_effects::NieHeChuanDiSkillEffect));
        reg.register("减压阀", Box::new(super::skill_effects::JianYaFaSkillEffect));
        reg.register("轴承支撑", Box::new(super::skill_effects::ZhouChengZhiChengSkillEffect));
        reg.register("相位移动", Box::new(super::skill_effects::XiangWeiYiDongSkillEffect));
        reg.register("锁芯", Box::new(super::skill_effects::SuoXinSkillEffect));
        reg.register("主轴", Box::new(super::skill_effects::ZhuZhouSkillEffect));
        // 第三批 - 防御/应对技能（阶段3.14a-d）
        reg.register("防御", Box::new(super::skill_effects::FangYuSkillEffect));
        reg.register("风墙", Box::new(super::skill_effects::FengQiangSkillEffect));
        reg.register("守护咒", Box::new(super::skill_effects::ShouHuZhouSkillEffect));
        reg.register("毒肽", Box::new(super::skill_effects::DuTaiSkillEffect));
        reg.register("虚假破产", Box::new(super::skill_effects::XuJiaPoChanSkillEffect));
        reg.register("遁地", Box::new(super::skill_effects::DunDiSkillEffect));
        reg.register("硬化", Box::new(super::skill_effects::YingHuaSkillEffect));
        reg.register("纤维化", Box::new(super::skill_effects::XianWeiHuaSkillEffect));
        reg.register("水泡盾", Box::new(super::skill_effects::ShuiPaoDunSkillEffect));
        reg.register("防反", Box::new(super::skill_effects::FangFanSkillEffect));
        reg.register("虚化", Box::new(super::skill_effects::XuHuaSkillEffect));
        reg.register("不动如山", Box::new(super::skill_effects::BuDongRuShanSkillEffect));
        reg.register("刺盾", Box::new(super::skill_effects::CiDunSkillEffect));
        reg.register("火焰护盾", Box::new(super::skill_effects::HuoYanHuDunSkillEffect));
        reg.register("冰墙", Box::new(super::skill_effects::BingQiangSkillEffect));
        reg.register("冥想", Box::new(super::skill_effects::MingXiangSkillEffect));
        reg.register("冰蛋壳", Box::new(super::skill_effects::BingDanKeSkillEffect));
        reg.register("捧杀", Box::new(super::skill_effects::PengShaSkillEffect));
        reg.register("淤泥表皮", Box::new(super::skill_effects::YuNiBiaoPiSkillEffect));
        reg.register("蜡质膜", Box::new(super::skill_effects::LaZhiMoSkillEffect));
        reg.register("报复", Box::new(super::skill_effects::BaoFuSkillEffect));
        reg.register("酶浓度调整", Box::new(super::skill_effects::MeiNongDuTiaoZhengSkillEffect));
        reg.register("雪替身", Box::new(super::skill_effects::XueTiShenSkillEffect));
        reg.register("防御反击", Box::new(super::skill_effects::FangFanFanJiSkillEffect));
        reg.register("淬火", Box::new(super::skill_effects::CuiHuoSkillEffect));
        reg.register("能量守恒", Box::new(super::skill_effects::NengLiangShouHengSkillEffect));
        use crate::engine::effect_context::EffectContext;
        struct DragonSlash;
        impl SkillEffect for DragonSlash {
            fn apply_after_damage(&self, ctx: &mut dyn EffectContext, side: usize, _: usize, _: &BattleSkillSpec, _: &DamageResult) {
                ctx.add_level(side, -ctx.battle_rules().param_i32(597, 5));
            }
        }
        struct VascularRepair;
        impl SkillEffect for VascularRepair {
            fn apply_after_damage(&self, ctx: &mut dyn EffectContext, side: usize, _: usize, _: &BattleSkillSpec, _: &DamageResult) {
                if ctx.actual_healing_total(side) * ctx.battle_rules().param_i32(706, 5) >= ctx.get_max_hp(side) * ctx.battle_rules().param_i32(707, 2) {
                    ctx.gain_energy(side, ctx.battle_rules().param_i32(708, 3));
                }
            }
        }
        struct DragonFinish;
        impl SkillEffect for DragonFinish {
            fn apply_status_effect(&self, ctx: &mut dyn EffectContext, side: usize, _: &BattleSkillSpec) {
                ctx.apply_buff(side, "attack", ctx.battle_rules().param_i32(594, 8));
                ctx.apply_buff(side, "magicAttack", ctx.battle_rules().param_i32(595, 8));
                ctx.apply_buff(side, "speed", ctx.battle_rules().param_i32(596, 3));
            }
        }
        struct Reboot;
        impl SkillEffect for Reboot {
            fn apply_status_effect(&self, ctx: &mut dyn EffectContext, side: usize, _: &BattleSkillSpec) {
                ctx.schedule_reboot(side);
            }
        }
        struct Reluctance { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(Reluctance);
        impl SkillEffect for Reluctance {
    crate::balance::bind_handler!();
            fn get_conditional_fixed_power_bonus(&self, state: &BattleState, side: usize, _: &BattleSkillSpec) -> i32 {
                if state.sides[side].current_pet().inflicted_stat_drops >= self.bound_rules().param_i32(663, 3) { self.bound_rules().param_i32(664, 30) } else { 0 }
            }
        }
        reg.register("圣龙狂斩", Box::new(DragonSlash));
        reg.register("维管束重构", Box::new(VascularRepair));
        reg.register("画龙点睛", Box::new(DragonFinish));
        reg.register("重启", Box::new(Reboot));
        reg.register("恋恋不舍", Box::new(Reluctance));
        reg.register("放晴", Box::new(super::skill_effects::FangQingSkillEffect));
        reg.register("热身", Box::new(super::skill_effects::ReShenSkillEffect));
        reg.register("盛开", Box::new(super::skill_effects::ShengKaiSkillEffect));
        reg.register("泥浆铠甲", Box::new(super::skill_effects::NiJiangKaiJiaSkillEffect));
        reg.register("剧毒", Box::new(super::skill_effects::JuDuSkillEffect));
        reg.register("应激反应", Box::new(super::skill_effects::YingJiFanYingSkillEffect));
        reg.register("精神扰乱", Box::new(super::skill_effects::JingShenRaoLuanSkillEffect));
        reg.register("快速移动", Box::new(super::skill_effects::KuaiSuYiDongSkillEffect));
        reg.register("破绽", Box::new(super::skill_effects::PoZhanSkillEffect));
        reg.register("恶作剧", Box::new(super::skill_effects::EZuoJuSkillEffect));
        reg.register("预备势", Box::new(super::skill_effects::YuBeiShiSkillEffect));
        reg.register("盐水浴", Box::new(super::skill_effects::YanShuiYuSkillEffect));
        reg.register("二律背反", Box::new(super::skill_effects::ErLvBeiFanSkillEffect));
        reg.register("冰点", Box::new(super::skill_effects::BingDianSkillEffect));
        reg.register("联动装置", Box::new(super::skill_effects::LianDongZhuangZhiSkillEffect));
        reg.register("天火", Box::new(super::skill_effects::TianHuoSkillEffect));
        reg.register("破防", Box::new(super::skill_effects::PoFangSkillEffect));
        reg.register("暗箱操作", Box::new(super::skill_effects::AnXiangCaoZuoSkillEffect));
        reg.register("芳香诱引", Box::new(super::skill_effects::FangXiangYouYinSkillEffect));
        reg.register("摇篮曲", Box::new(super::skill_effects::YaoLanQuSkillEffect));
        reg.register("麻痹", Box::new(super::skill_effects::MaBiSkillEffect));
        reg.register("恶意逃离", Box::new(super::skill_effects::EYiLiKaiSkillEffect));
        reg.register("流沙", Box::new(super::skill_effects::LiuShaSkillEffect));
        reg.register("瞬间零度", Box::new(super::skill_effects::ShunJianLingDuSkillEffect));
        reg.register("重金属粉尘", Box::new(super::skill_effects::ZhongJinShuFenChenSkillEffect));
        reg.register("踏雷", Box::new(super::skill_effects::TaLeiSkillEffect));
        reg.register("潮汐", Box::new(super::skill_effects::ChaoXiSkillEffect));
        reg.register("等价交换", Box::new(super::skill_effects::DengJiaJiaoHuanSkillEffect));
        reg.register("羽翼庇护", Box::new(super::skill_effects::YuYiBiHuSkillEffect));
        reg.register("冰天雪地", Box::new(super::skill_effects::BingTianXueDiSkillEffect));
        reg.register("水环", Box::new(super::skill_effects::ShuiHuanSkillEffect));
        reg.register("壁垒", Box::new(super::skill_effects::BiLeiSkillEffect));
        reg.register("有效预防", Box::new(super::skill_effects::YouXiaoYuFangSkillEffect));
        reg.register("泡沫幻影", Box::new(super::skill_effects::PaoMoHuanYingSkillEffect));
        reg.register("吓退", Box::new(super::skill_effects::XiaTuiSkillEffect));
        reg.register("血气", Box::new(super::skill_effects::XueQiSkillEffect));
        reg.register("不可接触", Box::new(super::skill_effects::BuKeJieChuSkillEffect));
        reg.register("硬门", Box::new(super::skill_effects::YingMenSkillEffect));
        reg.register("听桥", Box::new(super::skill_effects::TingQiaoSkillEffect));
        reg.register("龙血", Box::new(super::skill_effects::LongXueSkillEffect));
        reg.register("集中", Box::new(super::skill_effects::JiZhongSkillEffect));
        reg.register("掩护", Box::new(super::skill_effects::YanHuSkillEffect));
        reg.register("嗜痛", Box::new(super::skill_effects::ShiTongSkillEffect));
        reg.register_passive_watcher("嗜痛");
        reg.register("无畏之心", Box::new(super::skill_effects::WuWeiZhiXinSkillEffect));
        reg.register("镜像反射", Box::new(super::skill_effects::JingXiangFanSheSkillEffect));
        reg.register("电磁偏转", Box::new(super::skill_effects::DianCiPianZhuanSkillEffect));
        reg.register("虫结阵", Box::new(super::skill_effects::ChongJieZhenSkillEffect));
        // 第四批 - 阶段3.15~3.16-10
        reg.register("丰饶", Box::new(super::skill_effects::FengRaoSkillEffect));
        reg.register("加固", Box::new(super::skill_effects::JiaGuSkillEffect));
        reg.register("润泽", Box::new(super::skill_effects::RunZeSkillEffect));
        reg.register("石肤术", Box::new(super::skill_effects::ShiFuShuSkillEffect));
        reg.register("钧势", Box::new(super::skill_effects::JunShiSkillEffect));
        reg.register("鼓劲", Box::new(super::skill_effects::GuJinSkillEffect));
        reg.register("乘风", Box::new(super::skill_effects::ChengFengSkillEffect));
        reg.register("锐利眼神", Box::new(super::skill_effects::RuiLiYanShenSkillEffect));
        reg.register("咆哮", Box::new(super::skill_effects::PaoXiaoSkillEffect));
        reg.register("霜冻", Box::new(super::skill_effects::ShuangDongSkillEffect));
        reg.register("雪球", Box::new(super::skill_effects::XueQiuSkillEffect));
        reg.register("化劲", Box::new(super::skill_effects::HuaJinSkillEffect));
        reg.register("力量吞噬", Box::new(super::skill_effects::LiLiangTunShiSkillEffect));
        reg.register("孢子", Box::new(super::skill_effects::BaoZiSkillEffect));
        reg.register("引燃", Box::new(super::skill_effects::YinRanSkillEffect));
        reg.register("毒孢子", Box::new(super::skill_effects::DuBaoZiSkillEffect));
        reg.register("霜降", Box::new(super::skill_effects::ShuangJiangSkillEffect));
        reg.register("徒长", Box::new(super::skill_effects::TuZhangSkillEffect));
        reg.register("休息回复", Box::new(super::skill_effects::XiuXiHuiFuSkillEffect));
        reg.register("根吸收", Box::new(super::skill_effects::GenXiShouSkillEffect));
        reg.register("假寐", Box::new(super::skill_effects::JiaMeiSkillEffect));
        reg.register("主场优势", Box::new(super::skill_effects::ZhuChangYouShiSkillEffect));
        reg.register("光合作用", Box::new(super::skill_effects::GuangHeZuoYongSkillEffect));
        reg.register("加油", Box::new(super::skill_effects::JiaYouSkillEffect));
        reg.register("增程电池", Box::new(super::skill_effects::ZengChengDianChiSkillEffect));
        reg.register("蓄势待发", Box::new(super::skill_effects::XuShiDaiFaSkillEffect));
        reg.register("风起", Box::new(super::skill_effects::FengQiSkillEffect));
        reg.register("龙威", Box::new(super::skill_effects::LongWeiSkillEffect));
        reg.register("打湿", Box::new(super::skill_effects::DaShiSkillEffect));
        reg.register("棘刺", Box::new(super::skill_effects::JiCiSkillEffect));
        reg.register("降灵", Box::new(super::skill_effects::JiangLingSkillEffect));
        reg.register("疫病吐息", Box::new(super::skill_effects::YiBingTuXiSkillEffect));
        reg.register("速冻", Box::new(super::skill_effects::SuDongSkillEffect));
        reg.register("星轨裂变", Box::new(super::skill_effects::XingGuiLieBianSkillEffect));
        reg.register("超维投射", Box::new(super::skill_effects::ChaoWeiTouSheSkillEffect));
        reg.register("空间压迫", Box::new(super::skill_effects::KongJianYaPoSkillEffect));
        reg.register("提气", Box::new(super::skill_effects::TiQiSkillEffect));
        reg.register("排气", Box::new(super::skill_effects::PaiQiSkillEffect));
        reg.register("羽化加速", Box::new(super::skill_effects::YuHuaJiaSuSkillEffect));
        reg.register("嘲弄", Box::new(super::skill_effects::ChaoNongSkillEffect));
        reg.register("贮藏", Box::new(super::skill_effects::ZhuCangSkillEffect));
        reg.register("极限撕裂", Box::new(super::skill_effects::JiXianSiLieSkillEffect));
        reg.register("腐化", Box::new(super::skill_effects::FuHuaSkillEffect));
        reg.register("气沉丹田", Box::new(super::skill_effects::QiChenDanTianSkillEffect));
        reg.register("勾魂", Box::new(super::skill_effects::GouHunSkillEffect));
        reg.register("富养", Box::new(super::skill_effects::FuYangHuaSkillEffect));
        reg.register("富养化", Box::new(super::skill_effects::FuYangHuaSkillEffect));
        reg.register("雾气环绕", Box::new(super::skill_effects::WuQiHuanRaoSkillEffect));
        reg.register("针刺射击", Box::new(super::skill_effects::ZhenCiSheJiSkillEffect));
        // （2026-09-21 注销「冰封」注册：种子库已无此技能名（疑历史改名残留），
        //   BingFengSkillEffect 结构体保留于 remaining_skill_effects_1.rs 供数据修正后改挂。）
        // 第四批 - 阶段3.16-3~3.16-10
        reg.register("垂死反击", Box::new(super::skill_effects::ChuiSiFanJiSkillEffect));
        reg.register("天体吸积", Box::new(super::skill_effects::TianTiXiJiSkillEffect));
        reg.register("彗星", Box::new(super::skill_effects::HuiXingSkillEffect));
        reg.register("碎冰冰", Box::new(super::skill_effects::SuiBingBingSkillEffect));
        reg.register("牵连", Box::new(super::skill_effects::QianLianSkillEffect));
        reg.register("燃尽", Box::new(super::skill_effects::RanJinSkillEffect));
        reg.register("逆袭", Box::new(super::skill_effects::NiXiSkillEffect));
        reg.register("涌泉", Box::new(super::skill_effects::YongQuanSkillEffect));
        reg.register("冰锋横扫", Box::new(super::skill_effects::BingFengHengSaoSkillEffect));
        reg.register("坟场搏击", Box::new(super::skill_effects::FenChangBoJiSkillEffect));
        reg.register("彼岸之手", Box::new(super::skill_effects::BiAnZhiShouSkillEffect));
        reg.register("四维降解", Box::new(super::skill_effects::SiWeiJiangJieSkillEffect));
        reg.register("以毒攻毒", Box::new(super::skill_effects::YiDuGongDuSkillEffect));
        reg.register("伺机而动", Box::new(super::skill_effects::SiJiErDongSkillEffect));
        reg.register("退化", Box::new(super::skill_effects::TuiHuaSkillEffect));
        reg.register("甜心续航", Box::new(super::skill_effects::TianXinXuHangSkillEffect));
        reg.register("示弱", Box::new(super::skill_effects::ShiRuoSkillEffect));
        reg.register("反弹", Box::new(super::skill_effects::FanTanSkillEffect));
        reg.register("超级糖果", Box::new(super::skill_effects::ChaoJiTangGuoSkillEffect));
        reg.register("热身运动", Box::new(super::skill_effects::ReShenYunDongSkillEffect));
        reg.register("暴风眼", Box::new(super::skill_effects::BaoFengYanSkillEffect));
        reg.register("耀眼", Box::new(super::skill_effects::YaoYanSkillEffect));
        reg.register("震击", Box::new(super::skill_effects::ZhenJiSkillEffect));
        reg.register("虫鸣", Box::new(super::skill_effects::ChongMingSkillEffect));
        reg.register("虫群智慧", Box::new(super::skill_effects::ChongQunZhiHuiSkillEffect));
        reg.register("虫茧", Box::new(super::skill_effects::ChongJianSkillEffect));
        reg.register("飞断", Box::new(super::skill_effects::FeiDuanSkillEffect));
        reg.register("虫群", Box::new(super::skill_effects::ChongQunSkillEffect));
        reg.register("啃咬", Box::new(super::skill_effects::KenYaoSkillEffect));
        reg.register("移花接木", Box::new(super::skill_effects::YiHuaJieMuSkillEffect));
        reg.register("击鼓传花", Box::new(super::skill_effects::JiGuChuanHuaSkillEffect));
        reg.register("加大功率", Box::new(super::skill_effects::JiaDaGongLvSkillEffect));
        reg.register("闪击折返", Box::new(super::skill_effects::ShanJiZheFanSkillEffect));
        reg.register("高温回火", Box::new(super::skill_effects::GaoWenHuiHuoSkillEffect));
        reg.register("风隐", Box::new(super::skill_effects::FengYinSkillEffect));
        reg.register("倾泻", Box::new(super::skill_effects::QingXieSkillEffect));
        reg.register("焚毁", Box::new(super::skill_effects::FenHuiSkillEffect));
        reg.register("焚烧烙印", Box::new(super::skill_effects::FenShaoLaoYinSkillEffect));
        reg.register("食腐", Box::new(super::skill_effects::ShiFuSkillEffect));
        reg.register("焚尽", Box::new(super::skill_effects::FenJinSkillEffect));
        reg.register("晒太阳", Box::new(super::skill_effects::ShaiTaiYangSkillEffect));
        reg.register("消毒法", Box::new(super::skill_effects::XiaoDuFaSkillEffect));
        reg.register("飞羽", Box::new(super::skill_effects::FeiYuSkillEffect));
        reg.register("洗礼", Box::new(super::skill_effects::XiLiSkillEffect));
        reg.register("清洗", Box::new(super::skill_effects::QingXiSkillEffect));
        reg.register("除厄", Box::new(super::skill_effects::ChuESkillEffect));
        reg.register("生日蛋糕", Box::new(super::skill_effects::ShengRiDanGaoSkillEffect));
        reg.register("冰冻光线", Box::new(super::skill_effects::BingDongGuangXianSkillEffect));
        reg.register("冰晶坠", Box::new(super::skill_effects::BingJingZhuiSkillEffect));
        reg.register("聒噪", Box::new(super::skill_effects::GuoZaoSkillEffect));
        reg.register("霜天", Box::new(super::skill_effects::ShuangTianSkillEffect));
        reg.register("操控", Box::new(super::skill_effects::CaoKongSkillEffect));
        reg.register("激怒", Box::new(super::skill_effects::JiNuSkillEffect));
        reg.register("蓄水", Box::new(super::skill_effects::XuShuiSkillEffect));
        reg.register("赤子之心", Box::new(super::skill_effects::ChiZiZhiXinSkillEffect));
        reg.register("岩脉崩毁", Box::new(super::skill_effects::YanMaiBengHuiSkillEffect));
        reg.register("入梦", Box::new(super::skill_effects::RuMengSkillEffect));
        reg.register("贪婪", Box::new(super::skill_effects::TanLanSkillEffect));
        reg.register("落井下毒", Box::new(super::skill_effects::LuoJingXiaDuSkillEffect));
        reg.register("毒雾", Box::new(super::skill_effects::DuWuSkillEffect));
        reg.register("心灵洞悉", Box::new(super::skill_effects::XinLingDongXiSkillEffect));
        reg.register("超新星馈赠", Box::new(super::skill_effects::ChaoXinXingKuiZengSkillEffect));
        reg.register("捆缚", Box::new(super::skill_effects::KunFuSkillEffect));
        // 第四批 - 阶段3.16-11~阶段E6
        reg.register("穿膛", Box::new(super::skill_effects::ChuanTangSkillEffect));
        reg.register("背袭", Box::new(super::skill_effects::BeiXiSkillEffect));
        reg.register("色散", Box::new(super::skill_effects::SeSanSkillEffect));
        reg.register("离子震荡", Box::new(super::skill_effects::LiZiZhenDangSkillEffect));
        reg.register("砂石冲撞", Box::new(super::skill_effects::ShaShiChongZhuangSkillEffect));
        reg.register("石锁", Box::new(super::skill_effects::ShiSuoSkillEffect));
        reg.register("欺诈契约", Box::new(super::skill_effects::QiZhaQiYueSkillEffect));
        reg.register("恶念交换", Box::new(super::skill_effects::ENianJiaoHuanSkillEffect));
        reg.register("冬至", Box::new(super::skill_effects::DongZhiSkillEffect));
        reg.register("沙涌", Box::new(super::skill_effects::ShaYongSkillEffect));
        reg.register("落雨", Box::new(super::skill_effects::LuoYuSkillEffect));
        reg.register("假冒", Box::new(super::skill_effects::JiaMaoSkillEffect));
        reg.register("过载回路", Box::new(super::skill_effects::GuoZaiHuiLuSkillEffect));
        reg.register("远程访问", Box::new(super::skill_effects::YuanChengFangWenSkillEffect));
        reg.register("闪击", Box::new(super::skill_effects::ShanJiSkillEffect));
        reg.register("鸣沙陷阱", Box::new(super::skill_effects::MingShaXianJingSkillEffect));
        reg.register("充分燃烧", Box::new(super::skill_effects::ChongFenRanShaoSkillEffect));
        reg.register("魔能爆", Box::new(super::skill_effects::MoNengBaoSkillEffect));
        reg.register("杠杆置换", Box::new(super::skill_effects::GangGanZhiHuanSkillEffect));
        reg.register("骗局", Box::new(super::skill_effects::PianJuSkillEffect));
        reg.register("龙吟", Box::new(super::skill_effects::LongYinSkillEffect));
        reg.register("怨力打击", Box::new(super::skill_effects::YuanLiDaJiSkillEffect));
        reg.register_passive_watcher("怨力打击");
        reg.register("架势", Box::new(super::skill_effects::JiaShiSkillEffect));
        reg.register("感电", Box::new(super::skill_effects::GanDianSkillEffect));
        reg.register_passive_watcher("感电");
        reg.register("漫反射", Box::new(super::skill_effects::ManFanSheSkillEffect));
        reg.register("隐藏条款", Box::new(super::skill_effects::YinCangTiaoKuanSkillEffect));
        reg.register("伪造账单", Box::new(super::skill_effects::WeiZaoZhangDanSkillEffect));
        reg.register("借用", Box::new(super::skill_effects::JieYongSkillEffect));
        reg.register_passive_watcher("借用");
        reg.register("取念", Box::new(super::skill_effects::QuNianSkillEffect));
        reg.register_passive_watcher("取念");
        reg.register("复写", Box::new(super::skill_effects::FuXieSkillEffect));
        reg.register_passive_watcher("复写");
        reg.register("以重制重", Box::new(super::skill_effects::YiZhongZhiZhongSkillEffect));
        reg.register("吨位压制", Box::new(super::skill_effects::DunWeiYaZhiSkillEffect));
        reg.register("砂糖弹球", Box::new(super::skill_effects::ShaTangTanQiuSkillEffect));
        reg.register("疾风连袭", Box::new(super::skill_effects::JiFengLianXiSkillEffect));
        reg.register("叠加态", Box::new(super::skill_effects::DieJiaTaiSkillEffect));
        reg.register("过山车", Box::new(super::skill_effects::GuoShanCheSkillEffect));
        reg.register("天光", Box::new(super::skill_effects::TianGuangSkillEffect));
        reg.register("折射", Box::new(super::skill_effects::ZheSheSkillEffect));
        reg.register("疾风涡轮", Box::new(super::skill_effects::JiFengWoLunSkillEffect));
        reg.register_passive_watcher("疾风涡轮");
        reg.register("丰收", Box::new(super::skill_effects::FengShouSkillEffect));
        reg.register("花火", Box::new(super::skill_effects::HuaHuoPhysicalSkillEffect));
        reg.register("冷凝", Box::new(super::skill_effects::LengNingSkillEffect));
        reg.register("焚身", Box::new(super::skill_effects::FenShenSkillEffect));
        reg.register("拟寄生", Box::new(super::skill_effects::NiJiShengSkillEffect));
        reg.register("许愿池", Box::new(super::skill_effects::XuYuanChiSkillEffect));
        reg.register("转圈圈", Box::new(super::skill_effects::ZhuanQuanQuanSkillEffect));
        reg.register("困兽", Box::new(super::skill_effects::KunShouSkillEffect));
        reg.register("养分回流", Box::new(super::skill_effects::YangFenHuiLiuSkillEffect));
        reg.register("急中生智", Box::new(super::skill_effects::JiZhongShengZhiSkillEffect));
        reg.register("拆礼物", Box::new(super::skill_effects::ChaiLiWuSkillEffect));
        reg.register("星痕", Box::new(super::skill_effects::XingHenSkillEffect));
        reg.register("甜蜜陷阱", Box::new(super::skill_effects::TianMiXianJingSkillEffect));
        reg.register("血契", Box::new(super::skill_effects::XueQiAttackSkillEffect));
        reg.register("叠浪", Box::new(super::skill_effects::DieLangSkillEffect));
        reg.register("雪原狩猎", Box::new(super::skill_effects::XueYuanShouLieSkillEffect));
        reg.register("惊雷", Box::new(super::skill_effects::JingLeiSkillEffect));
        reg.register("纺纱", Box::new(super::skill_effects::FangShaSkillEffect));
        reg.register("缓一缓", Box::new(super::skill_effects::HuanYiHuanSkillEffect));
        reg.register("耍赖", Box::new(super::skill_effects::ShuaLaiSkillEffect));
        reg.register("魔镜", Box::new(super::skill_effects::MoJingSkillEffect));
        reg.register("通电", Box::new(super::skill_effects::TongDianSkillEffect));
        reg.register("委屈", Box::new(super::skill_effects::WeiQuSkillEffect));
        reg.register("暖气", Box::new(super::skill_effects::NuanQiSkillEffect));
        reg.register("溶解", Box::new(super::skill_effects::RongJieSkillEffect));
        reg.register("点亮", Box::new(super::skill_effects::DianLiangSkillEffect));
        reg.register("沉溺", Box::new(super::skill_effects::ChenNiSkillEffect));
        reg.register("限时特惠", Box::new(super::skill_effects::XianShiTeHuiSkillEffect));
        reg.register("过敏原", Box::new(super::skill_effects::GuoMinYuanSkillEffect));
        reg.register("远行", Box::new(super::skill_effects::YuanXingSkillEffect));
        reg.register_passive_watcher("远行");
        reg.register("绞轮", Box::new(super::skill_effects::JiaoLunSkillEffect));
        reg.register_passive_watcher("绞轮");
        // （2026-09-21 注销「花火（魔法）」注册：种子库两条「花火」均为物伤同名行，
        //   全角括号变体名不存在于数据；HuaHuoMagicalSkillEffect 结构体保留于
        //   remaining_skill_effects_3.rs 供数据侧恢复魔法变体后改挂。）
        reg.register("打喷嚏", Box::new(super::skill_effects::DaPenTiSkillEffect));
        reg.register("振翅", Box::new(super::skill_effects::ZhenChiSkillEffect));
        reg.register("沙石阵", Box::new(super::skill_effects::ShaShiZhenSkillEffect));
        reg.register("蒸汽进行曲", Box::new(super::skill_effects::ZhengQiJinXingQuSkillEffect));
        reg.register("薄纱环", Box::new(super::skill_effects::BoShaHuanSkillEffect));
        reg.register("补觉", Box::new(super::skill_effects::BuJueSkillEffect));
        reg.register("超声波", Box::new(super::skill_effects::ChaoShengBoSkillEffect));
        reg.register("野火", Box::new(super::skill_effects::YeHuoSkillEffect));
        reg.register("马步", Box::new(super::skill_effects::MaBuSkillEffect));
        reg.register("龙守望", Box::new(super::skill_effects::LongShouWangSkillEffect));
        reg.register("下注", Box::new(super::skill_effects::XiaZhuSkillEffect));
        reg.register("冰裂", Box::new(super::skill_effects::BingLieSkillEffect));
        reg.register("友谊满溢", Box::new(super::skill_effects::YouYiManYiSkillEffect));
        reg.register_passive_watcher("友谊满溢");
        reg.register("吹散", Box::new(super::skill_effects::ChuiSanSkillEffect));
        reg.register("撒花", Box::new(super::skill_effects::SaHuaSkillEffect));
        reg.register("试飞", Box::new(super::skill_effects::ShiFeiSkillEffect));
        reg.register_passive_watcher("试飞");
        reg.register("蹦跶", Box::new(super::skill_effects::BengDaSkillEffect));
        reg.register("轮班", Box::new(super::skill_effects::LunBanSkillEffect));
        reg.register("透镜实验", Box::new(super::skill_effects::TouJingShiYanSkillEffect));
        reg.register("驱赶", Box::new(super::skill_effects::QuGanSkillEffect));
        reg.register("做好事", Box::new(super::skill_effects::ZuoHaoShiSkillEffect));
        reg.register("吃独食", Box::new(super::skill_effects::ChiDuShiSkillEffect));
        reg.register("扬尘", Box::new(super::skill_effects::YangChenSkillEffect));
        // ── S4 赛季（2026-09，ADR-042 批次 3 第一子批）──
        // 星陨组
        reg.register("奇点", Box::new(super::skill_effects::s4_skill_effects::QiDianSkillEffect));
        reg.register("量子涨落", Box::new(super::skill_effects::s4_skill_effects::LiangZiZhangLuoSkillEffect));
        // 增益组
        reg.register("仰望夜空", Box::new(super::skill_effects::s4_skill_effects::YangWangYeKongSkillEffect));
        reg.register("星火", Box::new(super::skill_effects::s4_skill_effects::XingHuoSkillEffect));
        reg.register("分光", Box::new(super::skill_effects::s4_skill_effects::FenGuangSkillEffect));
        // 能量组
        reg.register("掠影", Box::new(super::skill_effects::s4_skill_effects::LueYingSkillEffect));
        reg.register("回收", Box::new(super::skill_effects::s4_skill_effects::HuiShouSkillEffect));
        reg.register("麦芒", Box::new(super::skill_effects::s4_skill_effects::MaiMangSkillEffect));
        reg.register("小型打劫", Box::new(super::skill_effects::s4_skill_effects::XiaoXingDaJieSkillEffect));
        reg.register("离魂术", Box::new(super::skill_effects::s4_skill_effects::LiHunShuSkillEffect));
        reg.register("闪光弹", Box::new(super::skill_effects::s4_skill_effects::ShanGuangDanSkillEffect));
        // 条件修正组
        reg.register("月蚀", Box::new(super::skill_effects::s4_skill_effects::YueShiSkillEffect));
        reg.register("拖拉机", Box::new(super::skill_effects::s4_skill_effects::TuoLaJiSkillEffect));
        // 奉献组
        reg.register("信息素", Box::new(super::skill_effects::s4_skill_effects::XinSuSkillEffect));
        reg.register("迁飞扩散", Box::new(super::skill_effects::s4_skill_effects::QianFeiKuoSanSkillEffect));
        // 批次 3 第二子批：威力成长（被动监听）与增益反转
        reg.register("暖阳", Box::new(super::skill_effects::s4_skill_effects::NuanYangSkillEffect));
        reg.register_passive_watcher("暖阳");
        reg.register("掉包", Box::new(super::skill_effects::s4_skill_effects::DiaoBaoSkillEffect));
        // 批次 3 第三子批：应对分支/迅捷/幻系附加/登场状态
        reg.register("引力偏转", Box::new(super::skill_effects::s4_skill_effects::YinLiPianZhuanSkillEffect));
        reg.register("无风", Box::new(super::skill_effects::s4_skill_effects::WuFengSkillEffect));
        reg.register("汇流", Box::new(super::skill_effects::s4_skill_effects::HuiLiuSkillEffect));
        reg.register("惊鸿一瞥", Box::new(super::skill_effects::s4_skill_effects::JingHongYiPieSkillEffect));
        reg.register("月影交错", Box::new(super::skill_effects::s4_skill_effects::YueYingJiaoCuoSkillEffect));
        // ── S5 爆料批（ADR-202 B2 · 2026-10-27，定稿文本见
        // docs/data/S5赛季图鉴_技能特性_解析草稿_20261027.md；18 个新效果，
        // 同名复用 S1~S4 既有注册不在此列）──
        reg.register("咒火", Box::new(super::skill_effects::s5_skill_effects::ZhouHuoSkillEffect));
        reg.register("荒芜之噬", Box::new(super::skill_effects::s5_skill_effects::HuangWuZhiShiSkillEffect));
        // 2026-11-10 pak 真值补齐（DBT-ENGINE-028-①⑧⑨ 的口径按真值描述落定）
        // ADR-305（2026-11-10 用户裁定）：碎银=逐宠累计计数、冥暗诅咒=敌方延迟回能、
        // 地缚灵=技能施放时即时判定「应对换人」。
        reg.register("冥暗诅咒", Box::new(super::skill_effects::s5_skill_effects::MingAnZuZhouSkillEffect));
        reg.register("碎银", Box::new(super::skill_effects::s5_skill_effects::SuiYinSkillEffect));
        // 碎银效果挂在 on_after_skill_used（被动监听）——必须注册 watcher，
        // 否则 filter_watchers 过滤掉 ⇒ 降耗永不派发（旧实现即此缺陷，ADR-305 修复）。
        reg.register_passive_watcher("碎银");
        reg.register("地缚灵", Box::new(super::skill_effects::s5_skill_effects::DiFuLingSkillEffect));
        // 地缚灵改为技能施放时即时判定，不再用 on_turn_end 延迟判定；
        // watcher 保留（无害，未来若恢复回合末钩子可直接用）。
        reg.register_passive_watcher("地缚灵");
        reg.register("筑梦", Box::new(super::skill_effects::s5_skill_effects::ZhuMengSkillEffect));
        reg.register("深红龙击", Box::new(super::skill_effects::s5_skill_effects::ShenHongLongJiSkillEffect));
        reg.register("矿物置换", Box::new(super::skill_effects::s5_skill_effects::KuangWuZhiHuanSkillEffect));
        reg.register("过充电", Box::new(super::skill_effects::s5_skill_effects::GuoChongDianSkillEffect));
        reg.register("惊蛰", Box::new(super::skill_effects::s5_skill_effects::JingZheSkillEffect));
        reg.register("续杯", Box::new(super::skill_effects::s5_skill_effects::XuBeiSkillEffect));
        reg.register("离岸流", Box::new(super::skill_effects::s5_skill_effects::LiAnLiuSkillEffect));
        reg.register("蛋壳", Box::new(super::skill_effects::s5_skill_effects::DanKeSkillEffect));
        reg.register("外附传播", Box::new(super::skill_effects::s5_skill_effects::WaiFuChuanBoSkillEffect));
        reg.register("间歇泉", Box::new(super::skill_effects::s5_skill_effects::JianXiQuanSkillEffect));
        reg.register("严霜", Box::new(super::skill_effects::s5_skill_effects::YanShuangSkillEffect));
        reg.register("蓝移", Box::new(super::skill_effects::s5_skill_effects::LanYiSkillEffect));
        reg.register("热桥", Box::new(super::skill_effects::s5_skill_effects::ReQiaoSkillEffect));
        reg.register("冷冻", Box::new(super::skill_effects::s5_skill_effects::LengDongSkillEffect));
        reg.register("夏蛰", Box::new(super::skill_effects::s5_skill_effects::XiaZheSkillEffect));
        reg.register("灵扰", Box::new(super::skill_effects::s5_skill_effects::LingRaoSkillEffect));
        reg.register("投毒", Box::new(super::skill_effects::s5_skill_effects::TouDuSkillEffect));
        reg.register("混合态", Box::new(super::skill_effects::s5_skill_effects::HunHeTaiSkillEffect));
        reg.register_passive_watcher("月影交错");
        reg.register_passive_watcher("过充电");
        reg.register_passive_watcher("离岸流");
        reg.register("重组", Box::new(super::skill_effects::s4_skill_effects::ChongZuSkillEffect));
        reg.register("观测者效应", Box::new(super::skill_effects::s4_skill_effects::GuanCeZheXiaoYingSkillEffect));
        reg
    }
}

impl Default for SkillEffectRegistry {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EffectContext;
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::BattleState;
    use crate::models::damage_result::DamageResult;
    

    /// 测试用技能效果：记录 on_after_skill_used 调用。
    struct TestPassiveEffect;
    impl SkillEffect for TestPassiveEffect {
        fn on_after_skill_used(
            &self,
            _ctx: &mut dyn EffectContext,
            _side_idx: usize,
            _own_skill: &BattleSkillSpec,
            _used_skill: &BattleSkillSpec,
        ) {
        }
        fn on_initial_entry(
            &self,
            _ctx: &mut dyn EffectContext,
            _side_idx: usize,
            _own_skill: &BattleSkillSpec,
            _entry_turn: i32,
        ) {
        }
        fn on_after_taken_damage(
            &self,
            _ctx: &mut dyn EffectContext,
            _defender_idx: usize,
            _own_skill: &BattleSkillSpec,
            _attacker_idx: usize,
            _used_skill: &BattleSkillSpec,
            _result: &DamageResult,
        ) {
        }
        fn on_any_counter_success(
            &self,
            _ctx: &mut dyn EffectContext,
            _side_idx: usize,
            _own_skill: &BattleSkillSpec,
            _counter_skill: &BattleSkillSpec,
            _countered_side: usize,
        ) {
        }
        fn on_switch_out(
            &self,
            _ctx: &mut dyn EffectContext,
            _side_idx: usize,
            _own_skill: &BattleSkillSpec,
        ) {
        }
        fn on_turn_start(
            &self,
            _ctx: &mut dyn EffectContext,
            _side_idx: usize,
            _own_skill: &BattleSkillSpec,
            _turn: i32,
        ) {
        }
        fn on_turn_end(
            &self,
            _ctx: &mut dyn EffectContext,
            _side_idx: usize,
            _own_skill: &BattleSkillSpec,
            _turn: i32,
        ) {
        }
        fn on_transmission_changed(
            &self,
            _ctx: &mut dyn EffectContext,
            _side_idx: usize,
            _own_skill: &BattleSkillSpec,
            _changed_skill_ids: &HashSet<String>,
        ) {
        }
    }

    fn make_registry() -> SkillEffectRegistry {
        let mut reg = SkillEffectRegistry::new();
        reg.register("test_skill", Box::new(TestPassiveEffect));
        reg.register_passive_watcher("test_skill");
        reg
    }

    #[test]
    fn test_empty_registry() {
        let reg = SkillEffectRegistry::new();
        assert!(reg.resolve("nonexistent").is_none());
        assert!(!reg.is_passive_watcher("nonexistent"));
        assert!(reg.registered_names().is_empty());
    }

    #[test]
    fn test_register_and_resolve() {
        let reg = make_registry();
        assert!(reg.resolve("test_skill").is_some());
        assert!(reg.resolve("nonexistent").is_none());
        assert!(reg.is_passive_watcher("test_skill"));
        assert!(!reg.is_passive_watcher("nonexistent"));
        assert_eq!(reg.registered_names().len(), 1);
    }

    /// 应对！变体无独立注册时回落基础技能效果（防御/状态同源）。
    #[test]
    fn test_resolve_counter_variant_falls_back_to_base() {
        let reg = make_registry();
        assert!(reg.resolve("应对！test_skill").is_some());
        assert!(reg.resolve("应对！nonexistent").is_none());
    }

    #[test]
    fn test_invoke_initial_entry() {
        let reg = make_registry();
        let mut state = crate::test_helpers::test_helpers::create_test_battle_state();
        reg.invoke_initial_entry(&mut state, 0, 1);
    }

    #[test]
    fn test_invoke_after_skill_used() {
        let reg = make_registry();
        let mut state = crate::test_helpers::test_helpers::create_test_battle_state();
        reg.invoke_after_skill_used(&mut state, 0, &BattleSkillSpec::default());
    }

    #[test]
    fn test_invoke_after_taken_damage() {
        let reg = make_registry();
        let mut state = crate::test_helpers::test_helpers::create_test_battle_state();
        let result = DamageResult::new(100, 80, 80, 1.0, 1, 100);
        reg.invoke_after_taken_damage(&mut state, 0, 1, &BattleSkillSpec::default(), &result);
    }

    #[test]
    fn test_invoke_any_counter_success() {
        let reg = make_registry();
        let mut state = crate::test_helpers::test_helpers::create_test_battle_state();
        reg.invoke_any_counter_success(&mut state, 0, &BattleSkillSpec::default(), 1);
    }

    #[test]
    fn test_invoke_switch_out() {
        let reg = make_registry();
        let mut state = crate::test_helpers::test_helpers::create_test_battle_state();
        reg.invoke_switch_out(&mut state, 0, 0);
    }

    #[test]
    fn test_invoke_turn_start() {
        let reg = make_registry();
        let mut state = crate::test_helpers::test_helpers::create_test_battle_state();
        reg.invoke_turn_start(&mut state, 0, 1);
    }

    #[test]
    fn test_invoke_turn_end() {
        let reg = make_registry();
        let mut state = crate::test_helpers::test_helpers::create_test_battle_state();
        reg.invoke_turn_end(&mut state, 0, 1);
    }

    #[test]
    fn test_invoke_transmission_changed_empty() {
        let reg = make_registry();
        let mut state = BattleState::default();
        let empty_set = HashSet::new();
        reg.invoke_transmission_changed(&mut state, 0, &empty_set);
    }

    #[test]
    fn test_invoke_transmission_changed_non_empty() {
        let reg = make_registry();
        let mut state = crate::test_helpers::test_helpers::create_test_battle_state();
        let mut changed = HashSet::new();
        changed.insert("skill_1".to_string());
        reg.invoke_transmission_changed(&mut state, 0, &changed);
    }
}
