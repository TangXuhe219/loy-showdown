use crate::abilities::ability_hooks::AbilityHooks;
use crate::models::battle_action::BattleAction;
use crate::models::battle_event::BattleEvent;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

use super::battle_engine::BattleEngine;

/// 共鸣魔法类型归一化（对齐 Flutter `ResonanceMagicType` 的三种类型键）。
///
/// 各端传入的 `team_spec.resonance_magic` 取值不一致（Android FFI 快照写中文名，
/// Web wasm 写英文键 `willpower_enhance`，历史 Dart 代码出现 `willpowerEnhance`
/// camelCase），这里统一归一化为标准 snake_case 键，避免效果匹配落空。
/// 未知取值原样返回（走调用方的 `_ =>` 分支记录日志）。
pub fn resonance_type_key(raw: &str) -> &'static str {
    match raw {
        "willpower_enhance" | "willpowerEnhance" | "愿力强化" => "willpower_enhance",
        "evolution_power" | "evolutionPower" | "进化之力" => "evolution_power",
        "photosynthesis_heal" | "photosynthesisHeal" | "光合治愈" => "photosynthesis_heal",
        _ => "unknown",
    }
}

/// 共鸣魔法每场可用次数（对齐 Flutter `ResonanceMagicType.maxUses`：
/// 愿力强化 2 次，进化之力 / 光合治愈 1 次；未知类型按未配置处理为 0）。
///
/// `pub`：WASM 边界 `battle_override_state` 需要在对局中补注共鸣魔法时
/// 复用同一张表（L1-018 数值单源；2026-11-04 用户报障「合法动作里没有愿力」）。
pub fn resonance_max_uses(raw: Option<&str>) -> i32 {
    resonance_max_uses_with_rules(&crate::balance::BattleRules::UPSTREAM, raw)
}

pub fn resonance_max_uses_with_rules(rules: &crate::balance::BattleRules, raw: Option<&str>) -> i32 {
    match raw {
        Some(r) if resonance_type_key(r) == "willpower_enhance" => rules.param_i32(901, 2),
        Some(r) if resonance_type_key(r) == "evolution_power" => rules.param_i32(902, 1),
        Some(r) if resonance_type_key(r) == "photosynthesis_heal" => rules.param_i32(903, 1),
        _ => 0,
    }
}

/// 共鸣魔法使用后冷却回合（对齐 Flutter `ResonanceMagicType.cooldown`：
/// 愿力强化冷却 3 回合，进化之力 / 光合治愈无冷却）。
pub(crate) fn resonance_cooldown_rounds(raw: &str) -> i32 {
    resonance_cooldown_rounds_with_rules(&crate::balance::BattleRules::UPSTREAM, raw)
}

pub fn resonance_cooldown_rounds_with_rules(rules: &crate::balance::BattleRules, raw: &str) -> i32 {
    if resonance_type_key(raw) == "willpower_enhance" {
        rules.param_i32(904, 3)
    } else {
        0
    }
}

// ── 愿力冲击（共鸣「愿力强化」授予）· 行动面事实 ────────────────────────────
//
// 为什么需要（2026-10-31 用户报障「恶血脉迪莫：愿力冲击不在军师合法动作 / 技能伤害
// 预估里」）：2.1 阶段把首技能替换为愿力冲击属**结算期**动作，而合法动作枚举与伤害
// 预估发生在**决策期**（回合开始前）⇒ 技能面 `runtime_skills()` 从未含愿力冲击，
// 军师动作表与预览列表都看不到它。此处把「携带共鸣魔法『愿力强化』⇒ 可使用愿力冲击」
// 这条链路显式落到技能面（复用单一构造原语 `BattleSkillSpec::willpower_strike`：
// 威力 80 / 能耗 2 / 应对状态 +150% / 双攻取高；数值单源 L1-018）。

/// 愿力冲击在行动面的技能 id（仅日志 / 去重判定用；结算按索引，不按 id）。
pub const RESONANCE_WISH_STRIKE_ID: &str = "resonance_willpower_strike";

/// 该方**愿力强化授予的愿力冲击**技能条目（`None` = 不授予）。
///
/// 授予条件（与 2.1 阶段 `willpower_enhance` 分支同源）：
/// - 该方共鸣魔法归一化 = `willpower_enhance`（Android 传中文名 / Web 传英文键）；
/// - 出战精灵**系别血脉**成立：`bloodline_type == "type"` 且 `bloodline_element` 非空
///   （官方「对任意系别血脉的精灵使用」；首领血脉 / 无血脉不授予）；
/// - 出战精灵技能面尚无同名「愿力冲击」——迪莫四特性（裁决/滋养/点燃/净化）已把首个
///   技能整场替换为愿力冲击，再追加会重复出一条同效果动作。
///
/// **不看剩余次数 / 冷却**：次数与冷却是**动作可用性**闸（由 [LegalActionGenerator]
/// 的 `can_use_resonance` 裁定），不是技能面存在性——技能面必须整回合稳定：2.1 消耗后
/// 冷却立即置位，若技能面随次数消失，本回合已选定的动作索引会在结算期越界。
/// 系别取 `bloodline_element`（恶血脉 ⇒ `dark`），伤害类型按双攻更高一项自适应。
pub fn resonance_willpower_strike(
    state: &BattleState,
    side_idx: usize,
) -> Option<BattleSkillSpec> {
    let side = state.sides.get(side_idx)?;
    let resonance = side.team_spec.resonance_magic.as_deref()?;
    if resonance_type_key(resonance) != "willpower_enhance" {
        return None;
    }
    let pet = side.pets.get(side.current_idx)?;
    if pet.spec.bloodline_type.as_deref() != Some("type") {
        return None;
    }
    let element = pet.spec.bloodline_element.as_deref()?;
    if element.is_empty() {
        return None;
    }
    // 同名去重走借用形态（`runtime_skills_refs`，ADR-224 零深克隆通道）：本函数在
    // 合法动作枚举 / 伤害预览 / MCTS 热路径被反复调用，不做无谓 String 克隆（L1-015）。
    if pet.runtime_skills_refs().iter().any(|s| s.name == "愿力冲击") {
        return None;
    }
    let mut spec = BattleSkillSpec::willpower_strike(
        RESONANCE_WISH_STRIKE_ID.to_string(),
        element,
        pet.spec.stats.attack,
        pet.spec.stats.magic_attack,
    );
    pet.parameter_rules().apply_wish_fields(&mut spec);
    Some(spec)
}

/// 该方**行动技能面** = `pet.runtime_skills()`（携带 → 聚能 → 授予技能）+
/// [resonance_willpower_strike]（愿力强化可授予时，索引追加在末尾）。
///
/// 消费方（索引空间必须与本函数一致，否则索引错位 / 越界）：
/// [LegalActionGenerator] / [super::SkillPhaseResolver]（结算与索引上界）/
/// FFI·WASM 伤害预览 / 军师 `legal_actions` 投影 / 动作裁剪启发式。
/// **状态编码（`state_encoder`）不消费本函数**——训练特征槽位保持 `runtime_skills` 口径
/// （前 4 槽不变），避免训练编码维度漂移。
pub fn runtime_skills_for_side(state: &BattleState, side_idx: usize) -> Vec<BattleSkillSpec> {
    let Some(side) = state.sides.get(side_idx) else {
        return Vec::new();
    };
    let Some(pet) = side.pets.get(side.current_idx) else {
        return Vec::new();
    };
    let mut skills = pet.runtime_skills();
    if let Some(wish) = resonance_willpower_strike(state, side_idx) {
        skills.push(wish);
    }
    skills
}

/// 愿力冲击在 [runtime_skills_for_side] 索引空间中的下标（`None` = 该方无此技能）。
pub fn resonance_wish_strike_index(state: &BattleState, side_idx: usize) -> Option<usize> {
    let side = state.sides.get(side_idx)?;
    let pet = side.pets.get(side.current_idx)?;
    // 借用形态取长度（与 `runtime_skills().len()` 同值），避免热路径深克隆。
    let base = pet.runtime_skills_refs().len();
    resonance_willpower_strike(state, side_idx).map(|_| base)
}

/// 「观测即证据」的愿力冲击构造（ADR-404 · 2026-11-24 实机）。
///
/// [resonance_willpower_strike] 的前提是**引擎已知**该方携带「愿力强化」
/// （`team_spec.resonance_magic`）——我方成立；**敌方不成立**（协议不告诉我方敌方带了
/// 什么共鸣）。于是对敌方它恒返回 `None`，敌方技能面里**根本没有愿力冲击**：
///
/// ```text
/// [信念·协议] 敌→我【愿力冲击】单段428：rejected skill not carried by attacker
/// ```
///
/// 428 点的大头观测因此被整条丢弃。但「协议观测到该精灵施放了愿力冲击」本身就是
/// 它携带愿力强化 + 具备对应系别血脉的**直接证据**——这里不要求引擎预先知道共鸣，
/// 只按该精灵自身的血脉/面板构造同一个技能，供**事后演算**（信念观测 / 预览）使用。
///
/// 边界（不猜，L1-019）：
/// - 只对 `side.pets[pet_idx]` 这一只构造，不改任何状态、不入技能面（不参与合法动作）；
/// - 系别缺失（`bloodline_element` 空）或血脉类型非 `type` ⇒ `None`——无法确定伤害
///   类型时宁可拒收，不构造一个系别猜错的技能；
/// - 该精灵技能面里已有同名「愿力冲击」（迪莫四特性整场替换）⇒ `None`（调用方按表即可命中）。
///
/// 与 [resonance_willpower_strike] 的区别：那个回答「这只精灵**现在能不能放**」
/// （动作可用性），这个回答「协议说它放了，那它放的是哪一个技能」（事后演算）。
pub fn observed_willpower_strike(
    state: &BattleState,
    side_idx: usize,
    pet_idx: usize,
) -> Option<BattleSkillSpec> {
    let pet = state.sides.get(side_idx)?.pets.get(pet_idx)?;
    if pet.runtime_skills_refs().iter().any(|s| s.name == "愿力冲击") {
        return None;
    }
    if pet.spec.bloodline_type.as_deref() != Some("type") {
        return None;
    }
    let element = pet.spec.bloodline_element.as_deref()?;
    if element.is_empty() {
        return None;
    }
    let mut spec = BattleSkillSpec::willpower_strike(
        RESONANCE_WISH_STRIKE_ID.to_string(),
        element,
        pet.spec.stats.attack,
        pet.spec.stats.magic_attack,
    );
    pet.parameter_rules().apply_wish_fields(&mut spec);
    Some(spec)
}

/// 共鸣魔法阶段解析器（2.1）。
///
/// 负责：
/// - 共鸣魔法动画优先 + 首领化触发
/// - 愿力强化：本回合首个技能替换为【愿力冲击】
/// - 进化之力：触发当前精灵首领化
pub struct ResonancePhaseResolver;

impl ResonancePhaseResolver {
    /// 执行共鸣魔法阶段。
    ///
    /// 返回 true 表示已分胜负。
    pub fn resolve(state: &mut BattleState, engine: &BattleEngine, actions: &[BattleAction; 2]) -> bool {
        Self::phase_resonance_and_leader(state, engine, actions)
    }

    /// 阶段 2.1：共鸣魔法 + 首领化。
    ///
    /// 流程：
    /// - 愿力强化：对系别血脉精灵使用，本回合首个技能替换为【愿力冲击】
    /// - 进化之力：对首领血脉精灵使用，触发首领化
    /// - 光合治愈：立即回复 15% 最大生命，并挂 3 回合的回合末持续回复
    ///   （每回合结束 15% 最大生命；2026-09-02 官方改版，原为一次性 50%）
    fn phase_resonance_and_leader(state: &mut BattleState, engine: &BattleEngine, actions: &[BattleAction; 2]) -> bool {
        state.set_phase("2.1", "2.1 共鸣魔法阶段");

        // Simultaneous effects: speed first, seeded tie break. No fixed home side.
        for i in engine.sort_by_speed(state, &[0, 1]) {
            let use_resonance = match &actions[i] {
                BattleAction::UseSkill { use_resonance, .. } => *use_resonance,
                BattleAction::SwitchPet { use_resonance, .. } => *use_resonance,
                BattleAction::ResonanceOnly => true,
                // 等待：无任何效果，不开启共鸣（共振只有 ResonanceOnly 与
                // use_resonance 变体两条入口）。
                BattleAction::Wait => false,
            };
            if !use_resonance {
                continue;
            }

            if state.sides[i].resonance_uses_left <= 0 {
                state.add_log(format!("  {} 共鸣魔法已耗尽，跳过", state.sides[i].player_name()));
                continue;
            }

            // 先克隆需要的值（避免在可变借用后使用）
            let player_name = state.sides[i].player_name().to_string();
            let resonance_type = match &state.sides[i].team_spec.resonance_magic {
                Some(rt) => rt.clone(),
                None => {
                    state.add_log(format!("  {} 未配置共鸣魔法", player_name));
                    continue;
                }
            };

            // 消耗一次共鸣魔法使用次数并设置冷却（冷却回合按类型：
            // 愿力强化 3 回合，进化之力/光合治愈无冷却，对齐 Flutter ResonanceMagicType.cooldown）
            state.sides[i].resonance_uses_left -= 1;
            state.sides[i].resonance_cooldown = resonance_cooldown_rounds_with_rules(engine.rules(), &resonance_type);

            // 获取精灵名（在可变借用前克隆）
            let pet_name = state.sides[i].current_pet().spec.name.clone();

            state.add_log(format!(
                "  {} 触发共鸣魔法（{}）",
                player_name,
                resonance_type
            ));

            // 类型归一化（Android FFI 传中文名 / Web 传英文键），统一匹配标准键
            let type_key = resonance_type_key(&resonance_type);
            if let Some(season) = &engine.rules().season6 {
                crate::season6::leaders::resonate(state, type_key, season);
            }

            // 结构化事件：共鸣魔法触发（resonance_type 归一化键，供 web RESONANCE_LABELS 反查）
            state.add_event(BattleEvent::Resonance {
                player_id: state.sides[i].player_id().to_string(),
                resonance_type: type_key.to_string(),
            });

            // 根据共鸣魔法类型执行不同效果
            match type_key {
                "willpower_enhance" => {
                    // 愿力强化：本回合首技能替换为【愿力冲击】
                    // 愿力冲击参数：威力 80，能耗 2，属性 = 精灵的 bloodlineElement
                    // 伤害类型取决于精灵双攻更高的一项（物攻/魔攻自适应）
                    // counterStatus：应对状态技能
                    //
                    // 前置条件：系别血脉（bloodline_type == 'type'）且 bloodline_element 非空。
                    // 首领血脉或无血脉 → 跳过替换。
                    let pet = state.sides[i].current_pet();
                    let bloodline_type = pet.spec.bloodline_type.clone();
                    let bloodline_element = pet.spec.bloodline_element.clone();
                    if bloodline_type.as_deref() != Some("type") || bloodline_element.is_none() {
                        let reason = match bloodline_type.as_deref() {
                            Some("leader") => "首领血脉，愿力强化仅对系别血脉生效",
                            None => "无血脉，请在阵容配置中选择血脉",
                            _ => "系别血脉属性丢失（bloodlineElement=null），数据异常",
                        };
                        state.add_log(format!("  {} {}，跳过愿力冲击替换", pet_name, reason));
                    } else {
                        // 动态决定伤害类型：双攻更高的一项（构造原语内判）
                        let stats = state.sides[i].current_pet().spec.stats;
                        let element = bloodline_element.unwrap();
                        // 保留原首技能 id（UI 层通过 id 匹配玩家技能选择）
                        let original_first_id = state.sides[i]
                            .current_pet()
                            .spec
                            .skills
                            .first()
                            .map(|s| s.id.clone())
                            .unwrap_or_else(|| "willpower_strike".to_string());
                        let willpower_strike = BattleSkillSpec::willpower_strike(
                            original_first_id,
                            &element,
                            stats.attack,
                            stats.magic_attack,
                        );
                        // 写入 skill_replacements（合并方式，仅替换索引 0）
                        let pet = &mut state.sides[i].current_pet_mut();
                        let mut replacements = pet.skill_replacements.take().unwrap_or_default();
                        replacements.insert(0, willpower_strike);
                        pet.skill_replacements = Some(replacements);
                        state.add_log(format!(
                            "  {} 首技能替换为愿力冲击（属性:{}，双攻更高方）",
                            pet_name, element
                        ));
                    }
                }
                "evolution_power" => {
                    // 逻辑单点在 `BattleEngine::activate_evolution_power`（2026-11-11 抽出，
                    // 供「确认即变形」入口复用，避免两份实现）。
                    // 返回 true = 分支进化待选方向 ⇒ 暂停本阶段（原 return 语义改为返回值）。
                    if engine.activate_evolution_power(state, i) {
                        return engine.faint_handler.process_faints(state, &[0, 1]);
                    }
                }
                "photosynthesis_heal" => {
                    // 光合治愈（2026-09-02 官方改版）：立即回复 15% 最大生命，
                    // 并挂 3 回合的回合末持续回复（每回合结束 15% 最大生命，
                    // 在 turn_end_phase_resolver::apply_side_status_ticks 结算）。
                    // 即时部分包裹 with_energy_and_heal_callback：注入拦截链
                    // （戏耍的 on_before_heal 拦截 / on_healed 通知），
                    // 对齐 Dart resonance_phase_resolver 的光合治愈实现。
                    let heal_amount = (state.sides[i].current_pet().max_hp as f64 * engine.rules().param_f64(165, 0.15)) as i32;
                    if heal_amount > 0 {
                        engine.ability_hooks.with_energy_and_heal_callback(state, i, &mut |st| {
                            let actual = engine.heal_with_interception(st, i, heal_amount, false);
                            if actual > 0 {
                                let pet = st.sides[i].current_pet();
                                st.add_log(format!(
                                    "  {} 光合治愈恢复了 {} HP（{}/{}）",
                                    pet.spec.name, actual, pet.current_hp, pet.max_hp
                                ));
                            }
                        });
                    }
                    // 挂持续回复（精灵级）：每回合结束 15% maxHp，持续 3 回合；
                    // 换下场经 clear_trait_buffs 清除（换下场即失效）
                    state.sides[i].current_pet_mut().photosynthesis_hot_turns = engine.rules().param_i32(559, 3);
                }
                _ => {
                    state.add_log(format!("  未知共鸣魔法类型：{}", resonance_type));
                }
            }
        }

        // 共鸣魔法本身不会致死，但保险起见检查
        engine.faint_handler.process_faints(state, &[0, 1])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::battle_engine::BattleEngine;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::pet_battle_state::PetBattleState;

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

    fn engine() -> BattleEngine {
        BattleEngine::new(None, None, |_attack_type, _defender_types| 1.0)
    }

    fn resonance_events(state: &BattleState, from: usize) -> Vec<(String, String)> {
        state.events[from..]
            .iter()
            .filter_map(|e| match e {
                BattleEvent::Resonance {
                    player_id,
                    resonance_type,
                } => Some((player_id.clone(), resonance_type.clone())),
                _ => None,
            })
            .collect()
    }

    /// W48：进化之力（非分支首领血脉）→ Resonance + LeaderTransform 两事件按序发射。
    #[test]
    fn test_evolution_power_emits_resonance_and_leader_transform() {
        let mut state = create_test_state();
        state.sides[0].current_pet_mut().spec.has_leader_form = true;
        state.sides[0].team_spec.resonance_magic = Some("进化之力".to_string());
        state.sides[0].resonance_uses_left = 1;
        let before = state.events.len();
        let actions = [BattleAction::ResonanceOnly, BattleAction::ResonanceOnly];
        ResonancePhaseResolver::resolve(&mut state, &engine(), &actions);

        let res = resonance_events(&state, before);
        assert_eq!(res.len(), 1, "应恰好一条 Resonance 事件: {:?}", res);
        assert_eq!(res[0].0, state.sides[0].player_id().to_string());
        assert_eq!(res[0].1, "evolution_power");
        assert!(state.sides[0].current_pet().is_leader_transformed, "首领化应生效");
        let transforms: Vec<(String, String)> = state.events[before..]
            .iter()
            .filter_map(|e| match e {
                BattleEvent::LeaderTransform { player_id, pet_id } => {
                    Some((player_id.clone(), pet_id.clone()))
                }
                _ => None,
            })
            .collect();
        assert_eq!(
            transforms,
            vec![(
                state.sides[0].player_id().to_string(),
                "pet_0".to_string()
            )],
            "应恰好一条 LeaderTransform 事件"
        );
        // 事件序：Resonance（触发）先于 LeaderTransform（转化结果）
        let kinds: Vec<String> = state.events[before..]
            .iter()
            .map(|e| match e {
                BattleEvent::Resonance { .. } => "resonance".to_string(),
                BattleEvent::LeaderTransform { .. } => "leader".to_string(),
                _ => String::new(),
            })
            .filter(|k| !k.is_empty())
            .collect();
        assert_eq!(kinds, vec!["resonance".to_string(), "leader".to_string()]);
    }

    /// W48：愿力强化（系别血脉）→ Resonance(willpower_enhance)，无 LeaderTransform。
    #[test]
    fn test_willpower_enhance_emits_resonance_only() {
        let mut state = create_test_state();
        {
            let pet = state.sides[0].current_pet_mut();
            pet.spec.bloodline_type = Some("type".to_string());
            pet.spec.bloodline_element = Some("fire".to_string());
        }
        state.sides[0].team_spec.resonance_magic = Some("愿力强化".to_string());
        state.sides[0].resonance_uses_left = 1;
        let before = state.events.len();
        let actions = [BattleAction::ResonanceOnly, BattleAction::ResonanceOnly];
        ResonancePhaseResolver::resolve(&mut state, &engine(), &actions);

        let res = resonance_events(&state, before);
        assert_eq!(res.len(), 1, "应恰好一条 Resonance 事件: {:?}", res);
        assert_eq!(res[0].0, state.sides[0].player_id().to_string());
        assert_eq!(res[0].1, "willpower_enhance", "中文别名应归一化为标准键");
        assert!(
            !state.events[before..]
                .iter()
                .any(|e| matches!(e, BattleEvent::LeaderTransform { .. })),
            "愿力强化不应首领化"
        );
    }

    // ── ADR-108 P0：雪影链（进化之力「算作上场」+ 冻结触发能耗）──

    /// 带特性注册表的引擎（首领化入场/差分通知链依赖 TraitAwareHooks）。
    fn hooked_engine() -> BattleEngine {
        BattleEngine::new(
            Some(Box::new(crate::abilities::trait_aware_hooks::TraitAwareHooks::new(
                crate::abilities::trait_registry::TraitRegistry::default_registry(),
            ))),
            None,
            |_a, _d| 1.0,
        )
    }

    /// 雪影娃娃基座：首领血脉 + 首领特性「抓到你了」+ 基础特性「捉迷藏」。
    fn snowshadow_state() -> BattleState {
        let mut state = create_test_state();
        {
            let pet = state.sides[0].current_pet_mut();
            pet.spec.trait_name = Some("捉迷藏".to_string());
            pet.spec.has_leader_form = true;
            pet.spec.leader_trait_name = Some("抓到你了".to_string());
        }
        state.sides[0].team_spec.resonance_magic = Some("进化之力".to_string());
        state.sides[0].resonance_uses_left = 1;
        state
    }

    /// S2/S3 端到端：进化之力 → 首领化（算作上场）→「抓到你了」入场挂 2 层冻结
    /// → 残血敌方（HP 低于 2 层死亡线 = 10% maxHP）冻毙。
    #[test]
    fn test_evolution_entry_freeze_lethal_s3() {
        let mut state = snowshadow_state();
        // 敌方残血：max_hp 100 → 2 层冻结死亡线 10，HP 5 < 10 即冻毙
        state.sides[1].current_pet_mut().current_hp = 5;
        let actions = [BattleAction::ResonanceOnly, BattleAction::ResonanceOnly];
        ResonancePhaseResolver::resolve(&mut state, &hooked_engine(), &actions);

        let pet0 = state.sides[0].current_pet();
        assert!(pet0.is_leader_transformed, "首领化应生效");
        assert_eq!(
            pet0.spec.trait_name.as_deref(),
            Some("抓到你了"),
            "首领化应切换为首领特性"
        );
        assert!(
            state.sides[1].current_pet().fainted,
            "残血敌方应被入场冻结斩杀（S3）"
        );
    }

    /// S2 前段：满血敌方不死 → 冻结 2 层 + 能耗计数 1（一次施加事件只 +1，
    /// 不按层数叠加——用户 2026-10-13 口径）。
    #[test]
    fn test_evolution_entry_freeze_stacks_and_cost_once() {
        let mut state = snowshadow_state();
        let actions = [BattleAction::ResonanceOnly, BattleAction::ResonanceOnly];
        ResonancePhaseResolver::resolve(&mut state, &hooked_engine(), &actions);

        assert!(state.sides[0].current_pet().is_leader_transformed);
        let enemy = state.sides[1].current_pet();
        assert!(!enemy.fainted, "满血敌方不应死亡（死亡线 10 < 100）");
        assert_eq!(
            enemy.status_stacks(crate::models::status_effect::StatusType::Freeze),
            2,
            "入场应挂 2 层冻结"
        );
        assert_eq!(
            enemy.freeze_energy_cost_delta_this_turn, 1,
            "一次施加事件（挂 2 层）能耗只 +1，不按层数叠加"
        );
    }

    /// 2026-10-24 用户口径回归（「雪天队先进化再避战」是成熟玩法，必须一条动作走通）：
    /// `SwitchPet { use_resonance: true }` 一回合内完成三段——
    /// ① 2.1 进化之力作用于**换下场的原出战**（首领化保留形态 + 触发首领化入场特性）；
    /// ② 2.3 完成换人；
    /// ③ 2.4 换入精灵的迅捷技能被引擎自动释放（对齐「帕帕斯卡翼轴→1 号位钢铁洪流迅捷」）。
    #[test]
    fn test_evolution_plus_switch_plus_swift_in_one_turn() {
        let mut state = snowshadow_state();
        // 追加替补：带 is_swift 技能（等价翼轴授予 1 号位迅捷的引擎侧表现）。
        let bench = crate::models::pet_battle_state::PetBattleState {
            spec: BattlePetSpec {
                id: "bench_swift".to_string(),
                name: "帕帕斯卡".to_string(),
                types: vec!["normal".to_string()],
                skills: vec![BattleSkillSpec {
                    id: "s_swift".to_string(),
                    name: "迅捷冲击".to_string(),
                    power: 30,
                    r#type: "normal".to_string(),
                    category: "physical".to_string(),
                    energy_cost: 2,
                    is_swift: true,
                    ..Default::default()
                }],
                ..Default::default()
            },
            instance_id: 9,
            max_hp: 100,
            current_hp: 100,
            energy: 10,
            energy_cap: 10,
            ..Default::default()
        };
        let outgoing_id = state.sides[0].current_pet().instance_id;
        state.sides[0].pets.push(bench);

        let engine = hooked_engine();
        let _ = engine.execute_turn(
            &mut state,
            BattleAction::SwitchPet {
                pet_index: 1,
                use_resonance: true,
            },
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
        );

        let side0 = &state.sides[0];
        let outgoing = side0
            .pets
            .iter()
            .find(|p| p.instance_id == outgoing_id)
            .expect("原出战仍在队内");
        assert!(
            outgoing.is_leader_transformed,
            "进化之力必须作用于换下场的原出战（首领化保留）"
        );
        assert_eq!(
            outgoing.spec.trait_name.as_deref(),
            Some("抓到你了"),
            "首领化形态特性保留在场下"
        );
        assert_eq!(side0.current_idx, 1, "同一动作完成换人");
        assert!(
            side0.pets[1].released_swift_skill_names.contains("迅捷冲击"),
            "换入当回合迅捷技能由引擎自动释放: {:?}",
            side0.pets[1].released_swift_skill_names
        );
        assert_eq!(side0.pets[1].energy, 8, "迅捷释放扣 2 能量");
    }

    /// 技能路径（差分通知 + 施法方来源闸）：持有者方技能挂冻结 → +1；
    /// 受方自挂（施法方 = 受方）→ 不通知持有者特性。
    #[test]
    fn test_skill_freeze_cost_with_source_gate() {
        let mut state = snowshadow_state();
        let engine = hooked_engine();
        // 技能段：side0（雪影方）施法给 side1 挂 1 层冻结 → 捉迷藏 +1
        engine
            .ability_hooks
            .with_status_callback(&mut state, 0, &mut |s| {
                s.sides[1].current_pet_mut().add_status(
                    crate::models::status_effect::StatusType::Freeze,
                    1,
                );
            });
        assert_eq!(
            state.sides[1].current_pet().freeze_energy_cost_delta_this_turn,
            1,
            "持有者方技能施加冻结应 +1"
        );
        // 同回合再次技能施加（事件累积 +1 → 2）
        engine
            .ability_hooks
            .with_status_callback(&mut state, 0, &mut |s| {
                s.sides[1].current_pet_mut().add_status(
                    crate::models::status_effect::StatusType::Freeze,
                    1,
                );
            });
        assert_eq!(
            state.sides[1].current_pet().freeze_energy_cost_delta_this_turn,
            2,
            "同回合多次施加事件应累积"
        );
        // 受方自挂（施法方 = side1）：不通知 side0 特性
        engine
            .ability_hooks
            .with_status_callback(&mut state, 1, &mut |s| {
                s.sides[1].current_pet_mut().add_status(
                    crate::models::status_effect::StatusType::Freeze,
                    1,
                );
            });
        assert_eq!(
            state.sides[1].current_pet().freeze_energy_cost_delta_this_turn,
            2,
            "受方自挂冻结不应触发持有者特性（来源闸）"
        );
    }

    /// 天气路径（雪天回合末直呼 apply_status_checked，不在差分包裹段内）
    /// → 不触发能耗 +1（用户 2026-10-13：天气施加不触发）。
    #[test]
    fn test_weather_freeze_no_cost() {
        let mut state = snowshadow_state();
        crate::engine::effect_context::apply_status_checked(
            &mut state,
            1,
            crate::models::status_effect::StatusType::Freeze,
            2,
        );
        assert_eq!(
            state.sides[1].current_pet().freeze_energy_cost_delta_this_turn,
            0,
            "天气施加的冻结不应触发特性能耗 +1"
        );
        assert_eq!(
            state.sides[1]
                .current_pet()
                .status_stacks(crate::models::status_effect::StatusType::Freeze),
            2,
            "冻结本身应正常施加"
        );
    }

    /// 能耗不存续：换下场清零（clear_trait_buffs 集中清理点），
    /// 冻结层数保留（冻结机制自身规则）。
    #[test]
    fn test_freeze_cost_cleared_on_switch_out() {
        let mut state = snowshadow_state();
        {
            let pet = state.sides[1].current_pet_mut();
            pet.add_status(crate::models::status_effect::StatusType::Freeze, 2);
            pet.freeze_energy_cost_delta_this_turn = 2;
        }
        state.sides[1].current_pet_mut().clear_trait_buffs(&|_| false, false);
        let enemy = state.sides[1].current_pet();
        assert_eq!(enemy.freeze_energy_cost_delta_this_turn, 0, "能耗计数随下场清零");
        assert_eq!(
            enemy.status_stacks(crate::models::status_effect::StatusType::Freeze),
            2,
            "冻结层数换人不消（冻结机制规则）"
        );
    }

    // ── ADR-404：观测即证据的愿力冲击构造（2026-11-24 实机「敌方愿力冲击 428 被拒收」）──

    /// 实机向量：敌方音速犬（系别血脉 / 武系），**引擎不知道**敌方携带愿力强化。
    /// `resonance_willpower_strike` 对它恒 None ⇒ 技能面无愿力冲击 ⇒ 信念观测被拒。
    #[test]
    fn observed_wish_strike_builds_for_enemy_without_known_resonance() {
        let mut state = create_test_state();
        {
            let pet = state.sides[1].current_pet_mut();
            pet.spec.bloodline_type = Some("type".to_string());
            pet.spec.bloodline_element = Some("fighting".to_string());
        }
        // 前提自证：引擎未被告知敌方共鸣 ⇒ 行动技能面里没有愿力冲击。
        assert!(state.sides[1].team_spec.resonance_magic.is_none());
        assert!(resonance_willpower_strike(&state, 1).is_none());
        assert!(
            !runtime_skills_for_side(&state, 1).iter().any(|s| s.name == "愿力冲击"),
            "前提：敌方面里没有愿力冲击（否则本测试测不到东西）"
        );
        // 观测即证据 ⇒ 仍能构造出同一个技能。
        let s = observed_willpower_strike(&state, 1, 0).expect("观测到施放即可构造");
        assert_eq!(s.name, "愿力冲击");
        assert_eq!(s.r#type, "fighting", "系别取自该精灵血脉");
        assert_eq!(s.power, 80, "威力与共鸣路径同一构造点");
        assert_eq!(s.energy_cost, 2);
        assert_eq!(s.counter_type, "counterStatus", "应对状态语义与共鸣路径一致");
        // 只读：不改状态（技能面仍无、共鸣仍未知、事件零追加）。
        let events_before = state.events.len();
        drop(observed_willpower_strike(&state, 1, 0));
        assert_eq!(state.events.len(), events_before, "纯函数：不追加事件");
        assert!(state.sides[1].team_spec.resonance_magic.is_none());
        assert!(!runtime_skills_for_side(&state, 1).iter().any(|s| s.name == "愿力冲击"));
    }

    /// 系别血脉不成立 ⇒ None（无法确定伤害类型，宁拒收不猜）。
    #[test]
    fn observed_wish_strike_refuses_without_type_bloodline() {
        // 无血脉。
        let state = create_test_state();
        assert!(observed_willpower_strike(&state, 1, 0).is_none());
        // 有系别但血脉类型非 type（如首领血脉）。
        let mut state = create_test_state();
        {
            let pet = state.sides[1].current_pet_mut();
            pet.spec.bloodline_type = Some("leader".to_string());
            pet.spec.bloodline_element = Some("fire".to_string());
        }
        assert!(observed_willpower_strike(&state, 1, 0).is_none());
        // type 但系别为空。
        let mut state = create_test_state();
        {
            let pet = state.sides[1].current_pet_mut();
            pet.spec.bloodline_type = Some("type".to_string());
            pet.spec.bloodline_element = Some(String::new());
        }
        assert!(observed_willpower_strike(&state, 1, 0).is_none());
    }

    /// 技能面里已有同名愿力冲击（迪莫四特性整场替换）⇒ None（调用方按表即命中，不重复构造）。
    #[test]
    fn observed_wish_strike_yields_when_already_in_skill_face() {
        let mut state = create_test_state();
        {
            let pet = state.sides[1].current_pet_mut();
            pet.spec.bloodline_type = Some("type".to_string());
            pet.spec.bloodline_element = Some("dark".to_string());
            pet.extra_skills.push(BattleSkillSpec::willpower_strike(
                "dimo_wish".to_string(),
                "dark",
                100,
                100,
            ));
        }
        assert!(observed_willpower_strike(&state, 1, 0).is_none());
    }

    /// 只对 `pet_idx` 这一只构造：场下精灵（非 current_idx）同样可构造；下标越界 ⇒ None 不 panic。
    #[test]
    fn observed_wish_strike_targets_pet_idx_and_is_bounds_safe() {
        let mut state = create_test_state();
        let mut bench = state.sides[1].pets[0].clone();
        bench.instance_id = 7;
        bench.spec.bloodline_type = Some("type".to_string());
        bench.spec.bloodline_element = Some("water".to_string());
        state.sides[1].pets.push(bench);
        // current_idx 仍为 0（无血脉 ⇒ None）；场下 1 号位有系别血脉 ⇒ 构造。
        assert!(observed_willpower_strike(&state, 1, 0).is_none());
        let s = observed_willpower_strike(&state, 1, 1).expect("场下精灵按 pet_idx 构造");
        assert_eq!(s.r#type, "water");
        // 越界。
        assert!(observed_willpower_strike(&state, 1, 99).is_none());
        assert!(observed_willpower_strike(&state, 9, 0).is_none());
    }
}
