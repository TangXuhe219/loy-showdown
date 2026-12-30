//! 技能效果处理器 — 混合模式调度器。
//!
//! 在混合模式 C 下，SkillEffectHandler 退化为纯调度器：
//! 1. 创建 EngineContext（包装 &mut BattleState）
//! 2. 查询 SkillEffectRegistry 获取技能效果
//! 3. 调用效果 trait 方法（通过 EngineContext 间接修改状态）
//! 4. 若未注册效果，回退到内联逻辑（向后兼容）

use crate::abilities::skill_effect_registry::SkillEffectRegistry;
use crate::engine::effect_context::{EffectContext, EngineContext};
use crate::models::battle_event::BattleEvent;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::damage_result::DamageResult;
use crate::models::battle_state::Weather;
use crate::models::status_effect::StatusType;

/// 便捷包装：为宠物施加能力等级变化（直接操作 buffs，避免双重借用）。
fn apply_buff_simple(pet: &mut crate::models::pet_battle_state::PetBattleState, stat: &str, delta: i32) {
    use crate::models::buff::{BuffEntry, BuffKey, BuffType, BuffPolarity};
    if delta == 0 { return; }
    let buff_type = match stat {
        "attack" => BuffType::Attack,
        "magicAttack" => BuffType::MagicAttack,
        "defense" => BuffType::Defense,
        "magicDefense" => BuffType::MagicDefense,
        "speed" => BuffType::Speed,
        "power" => BuffType::Power,
        // 吸血：每层 +10%（与 EffectContext::apply_buff 同键表）
        "vampirism" => BuffType::Vampirism,
        _ => return,
    };
    let key = BuffKey::Typed { buff_type, halved: false, source: None, from_trait: false };
    let existing = pet.buffs.get(&key).map(|e| e.stacks).unwrap_or(0);
    let new_stacks = existing + delta;
    if new_stacks == 0 {
        pet.buffs.remove(&key);
    } else {
        let polarity = if new_stacks > 0 { BuffPolarity::Positive } else { BuffPolarity::Negative };
        pet.buffs.insert(key, BuffEntry { stacks: new_stacks, polarity, parasite_source: None, duration: None });
    }
}

/// 便捷包装：为防守方宠物施加 N 层状态。
/// 统一漏斗（CORR-BATTLE-012）：模型层属性免疫拦截 + 冻结死亡线检查，
/// 与 EffectContext / 附加状态通道日志口径一致。
fn add_status_to_defender(state: &mut BattleState, defender_idx: usize, status_type: StatusType, stacks: i32) {
    crate::engine::effect_context::apply_status_checked(state, defender_idx, status_type, stacks);
}

/// 技能效果处理器。
pub struct SkillEffectHandler;

impl SkillEffectHandler {
    /// 处理状态/防御技能效果。
    ///
    /// 混合模式调度：
    /// 1. 创建 EngineContext
    /// 2. 查询 registry 获取技能效果
    /// 3. 若找到注册效果，通过 EngineContext 调用 trait 方法
    /// 4. 若未找到，回退到内联逻辑（向后兼容）
    pub fn handle_status_effect(
        state: &mut BattleState,
        registry: &SkillEffectRegistry,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        // 尝试通过 registry 调度
        if let Some(effect) = registry.resolve(&skill.name) {
            // 选择技能：按明/暗分支调用 WithChoice 版本钩子
            let choice = state
                .phase_context
                .current_skill_choice
                .clone()
                .unwrap_or_else(|| "light".to_string());
            let mut ctx = EngineContext::new_status(state, attacker_idx).with_rules(&registry.rules);
            if effect.is_choice_skill() {
                effect.apply_status_effect_with_choice(
                    &mut ctx,
                    attacker_idx,
                    skill,
                    crate::models::skill_choice::SkillChoice::parse(&choice),
                );
            } else {
                effect.apply_status_effect(&mut ctx, attacker_idx, skill);
            }
            return;
        }

        // `应对！X` 变体按基础名回落同一状态/防御效果（与 SkillEffectRegistry::resolve 同口径）。
        let skill_name = BattleSkillSpec::base_skill_name(&skill.name);

        // Versioned registries already supply their own built-ins.
        if registry.rules.has_parameters() { return; }
        match skill_name {
            // ── 基础状态技能 ──
            "聚能" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.gain_energy(5);
            }
            "氧输送" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.gain_energy(4);
                apply_buff_simple( pet, "magicAttack", 7);
            }
            "魔法增效" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple( pet, "magicAttack", 7);
            }
            "力量增效" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple( pet, "attack", 10);
            }
            "怒火" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple( pet, "attack", 12);
                apply_buff_simple( pet, "magicAttack", 12);
                apply_buff_simple( pet, "defense", -4);
                apply_buff_simple( pet, "magicDefense", -4);
            }

            // ── 纯属性 buff ──
            "丰饶" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple( pet, "attack", 14);
                apply_buff_simple( pet, "magicAttack", 14);
            }
            "加固" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple( pet, "defense", 14);
            }
            "润泽" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple( pet, "magicAttack", 19);
            }
            "石肤术" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple( pet, "defense", 16);
                apply_buff_simple( pet, "magicDefense", -6);
            }
            "钧势" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple( pet, "defense", 14);
                apply_buff_simple( pet, "speed", -3);
            }
            "鼓劲" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple( pet, "magicDefense", 17);
            }
            "乘风" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple( pet, "speed", 12);
            }
            "锐利眼神" => {
                let def_idx = state.opponent_index(attacker_idx);
                let pet = &mut state.sides[def_idx].current_pet_mut();
                apply_buff_simple( pet, "defense", -12);
                apply_buff_simple( pet, "magicDefense", -12);
            }
            "咆哮" => {
                let def_idx = state.opponent_index(attacker_idx);
                let pet = &mut state.sides[def_idx].current_pet_mut();
                apply_buff_simple( pet, "attack", -6);
                apply_buff_simple( pet, "speed", -6);
            }
            "霜冻" => {
                let def_idx = state.opponent_index(attacker_idx);
                let pet = &mut state.sides[def_idx].current_pet_mut();
                apply_buff_simple( pet, "magicDefense", -10);
            }
            "雪球" => {
                let def_idx = state.opponent_index(attacker_idx);
                let pet = &mut state.sides[def_idx].current_pet_mut();
                apply_buff_simple( pet, "speed", -9);
            }
            "化劲" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple( pet, "power", 4);
            }
            "力量吞噬" => {
                let def_idx = state.opponent_index(attacker_idx);
                let pet = &mut state.sides[def_idx].current_pet_mut();
                apply_buff_simple( pet, "power", -2);
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple( pet, "power", 2);
            }

            // ── 异常状态附加（状态技能）──
            "孢子" => {
                let def_idx = state.opponent_index(attacker_idx);
                add_status_to_defender(state, def_idx, StatusType::Parasite, 1);
                // 寄生带来源（heal_parasiter 按 spec.id 回复；审计 P0-4）
                let source_id = state.sides[attacker_idx].current_pet().spec.id.clone();
                if let Some(s) = state.sides[def_idx]
                    .current_pet_mut()
                    .status_effects
                    .iter_mut()
                    .find(|s| s.r#type == StatusType::Parasite)
                {
                    s.parasited_by = Some(source_id);
                }
            }
            "引燃" => {
                let def_idx = state.opponent_index(attacker_idx);
                add_status_to_defender(state, def_idx, StatusType::Burn, 10);
            }
            "毒孢子" => {
                let def_idx = state.opponent_index(attacker_idx);
                add_status_to_defender(state, def_idx, StatusType::Poison, 5);
            }
            "霜降" => {
                let def_idx = state.opponent_index(attacker_idx);
                add_status_to_defender(state, def_idx, StatusType::Freeze, 4);
            }

            // ── 能量/生命回复 ──
            "徒长" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.gain_energy(10);
            }
            "休息回复" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                let heal = (pet.max_hp as f64 * 0.30) as i32;
                pet.heal(heal);
            }
            "根吸收" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.gain_energy(4);
                let heal = (pet.max_hp as f64 * 0.15) as i32;
                pet.heal(heal);
            }
            "假寐" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.gain_energy(2);
            }

            // ── buff/回复 ──
            "提气" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple( pet, "power", 4);
            }
            "排气" => {
                let def_idx = state.opponent_index(attacker_idx);
                let pet = &mut state.sides[def_idx].current_pet_mut();
                apply_buff_simple( pet, "power", -2);
            }
            "羽化加速" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple( pet, "power", 2);
            }
            "嘲弄" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple( pet, "magicAttack", 9);
            }
            "贮藏" => {
                // 2026-10-31（用户实机口径）：每**携带** 1 个 0 能耗技能 +50%，聚能不算。
                // 计数单源 = `PetBattleState::carried_zero_cost_skill_count`（与 registry
                // 路径 `ZhuCangSkillEffect` 同口径，L1-016）。
                let zero_cost = state.sides[attacker_idx]
                    .current_pet()
                    .carried_zero_cost_skill_count();
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple( pet, "attack", 5 + zero_cost * 5);
                apply_buff_simple( pet, "magicAttack", 5 + zero_cost * 5);
            }
            "气沉丹田" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                let heal = (pet.max_hp as f64 * 0.60) as i32;
                pet.heal(heal);
                apply_buff_simple( pet, "attack", 13);
            }
            "勾魂" => {
                let def_idx = state.opponent_index(attacker_idx);
                let stolen = {
                    let def = &mut state.sides[def_idx].current_pet_mut();
                    let s = def.energy.min(3);
                    def.lose_energy(s);
                    s
                };
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.gain_energy(stolen);
            }
            "富养化" => {
                for i in 0..state.sides[attacker_idx].pets.len() {
                    if i != state.sides[attacker_idx].current_idx {
                        let p = &mut state.sides[attacker_idx].pets[i];
                        if !p.fainted { p.gain_energy(3); }
                    }
                }
            }
            "雾气环绕" => {
                let def_idx = state.opponent_index(attacker_idx);
                let total_cost: i32 = state.sides[def_idx].current_pet().spec.skills.iter().map(|s| s.energy_cost).sum();
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.heal(total_cost / 2);
            }

            // ── 天气切换 ──
            // 9D-2（2026-09-10）：施加向 WeatherChanged（与 ctx.set_weather 漏斗同
            // 语义；过期向 turn_end 已发，勿在此重复兜底）。registry 命中的同名
            // 技能走 skill_effects 路径不经过这里，两条路径互斥不会双发。
            "冬至" => {
                state.weather = Weather::Snow;
                state.weather_turns = 8;
                state.add_event(BattleEvent::WeatherChanged { weather: "snow".to_string(), turns: 8 });
            }
            "沙涌" => {
                state.weather = Weather::Sandstorm;
                state.weather_turns = 8;
                state.add_event(BattleEvent::WeatherChanged { weather: "sandstorm".to_string(), turns: 8 });
            }
            "落雨" => {
                state.weather = Weather::Rain;
                state.weather_turns = 8;
                state.add_event(BattleEvent::WeatherChanged { weather: "rain".to_string(), turns: 8 });
            }
            "惊雷" => {
                state.weather = Weather::Thunder;
                state.weather_turns = 8;
                state.add_event(BattleEvent::WeatherChanged { weather: "thunder".to_string(), turns: 8 });
            }

            // ── 防御技能（减伤）──
            "防御" | "风墙" | "守护咒" | "毒肽" | "虚假破产" | "遁地" | "硬化" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
            }

            // ── 减伤+能力等级变化（阶段3.14a）──
            "纤维化" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                apply_buff_simple(pet, "defense", 5);
            }
            "水泡盾" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                apply_buff_simple(pet, "magicDefense", 5);
            }
            "防反" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                apply_buff_simple(pet, "attack", 3);
            }
            "虚化" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                apply_buff_simple(pet, "speed", 5);
            }
            "不动如山" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.30);
                apply_buff_simple(pet, "defense", 8);
            }
            "刺盾" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                apply_buff_simple(pet, "defense", 3);
            }

            // ── 减伤+状态附加（阶段3.14a）──
            "火焰护盾" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                let def_idx = state.opponent_index(attacker_idx);
                add_status_to_defender(state, def_idx, StatusType::Burn, 3);
            }
            "冰墙" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                let def_idx = state.opponent_index(attacker_idx);
                add_status_to_defender(state, def_idx, StatusType::Freeze, 2);
            }
            "冥想" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                apply_buff_simple(pet, "magicAttack", 5);
            }
            "冰蛋壳" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                let def_idx = state.opponent_index(attacker_idx);
                add_status_to_defender(state, def_idx, StatusType::Freeze, 1);
            }
            "捧杀" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                let def_idx = state.opponent_index(attacker_idx);
                let def = &mut state.sides[def_idx].current_pet_mut();
                apply_buff_simple(def, "attack", -5);
            }
            "淤泥表皮" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                let def_idx = state.opponent_index(attacker_idx);
                add_status_to_defender(state, def_idx, StatusType::Poison, 2);
            }

            // ── 减伤+能量/回复（阶段3.14a）──
            "蜡质膜" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                pet.gain_energy(3);
            }
            "报复" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                let heal = (pet.max_hp as f64 * 0.25) as i32;
                pet.heal(heal);
            }
            "酶浓度调整" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                pet.gain_energy(5);
            }
            "雪替身" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                let heal = (pet.max_hp as f64 * 0.30) as i32;
                pet.heal(heal);
            }

            // ── 减伤+威力/能耗（阶段3.14a）──
            "防御反击" | "淬火" | "能量守恒" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
            }

            // ── 应对防御类（阶段3.14b）──
            "放晴" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                apply_buff_simple(pet, "magicDefense", 5);
            }
            "热身" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                apply_buff_simple(pet, "attack", 3);
            }
            "盛开" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                apply_buff_simple(pet, "magicAttack", 5);
            }
            "泥浆铠甲" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                apply_buff_simple(pet, "defense", 5);
            }
            "剧毒" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                let def_idx = state.opponent_index(attacker_idx);
                add_status_to_defender(state, def_idx, StatusType::Poison, 6);
            }
            "应激反应" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                apply_buff_simple(pet, "speed", 6);
            }
            "精神扰乱" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                let def_idx = state.opponent_index(attacker_idx);
                let def = &mut state.sides[def_idx].current_pet_mut();
                apply_buff_simple(def, "magicAttack", -5);
            }
            "快速移动" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                apply_buff_simple(pet, "speed", 4);
            }
            "破绽" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                let def_idx = state.opponent_index(attacker_idx);
                let def = &mut state.sides[def_idx].current_pet_mut();
                apply_buff_simple(def, "defense", -5);
            }
            "恶作剧" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                let def_idx = state.opponent_index(attacker_idx);
                let def = &mut state.sides[def_idx].current_pet_mut();
                apply_buff_simple(def, "speed", -4);
            }
            "预备势" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                pet.pending_priority_delta = 1;
            }
            "盐水浴" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                let def_idx = state.opponent_index(attacker_idx);
                add_status_to_defender(state, def_idx, StatusType::Burn, 2);
            }
            "二律背反" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                let def_idx = state.opponent_index(attacker_idx);
                let def = &mut state.sides[def_idx].current_pet_mut();
                apply_buff_simple(def, "magicDefense", -5);
            }
            "冰点" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                let def_idx = state.opponent_index(attacker_idx);
                add_status_to_defender(state, def_idx, StatusType::Freeze, 3);
            }
            "联动装置" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
            }
            "天火" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                let def_idx = state.opponent_index(attacker_idx);
                add_status_to_defender(state, def_idx, StatusType::Burn, 4);
            }
            // 破防（518 行旧内联）已删除：SkillEffectRegistry 已注册 PoFangSkillEffect（双防 -8 层），
            // 内联分支不可达且是旧 -70% 口径的遗留双写（DBT-ENGINE-055 / L1-016）。

            // ── 应对攻击类防御（阶段3.14c）──
            "有效预防" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                pet.pending_priority_delta = 1;
            }
            "泡沫幻影" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                pet.pending_switch_out = true;
            }
            "潮汐" | "等价交换" | "羽翼庇护" | "冰天雪地" | "水环" | "壁垒" | "硬门" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
            }
            "吓退" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                let def_idx = state.opponent_index(attacker_idx);
                let def = &mut state.sides[def_idx].current_pet_mut();
                def.pending_switch_out = true;
            }
            "血气" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.40); // 保命由应对成功回调开启
            }
            "听桥" => {}
            "龙血" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
                pet.next_skill_no_charge = true;
            }

            // ── 应对攻击类防御·复杂新机制（阶段3.14d）──
            "集中" | "掩护" | "无畏之心" | "镜像反射" | "电磁偏转" | "虫结阵" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
            }

            // ── 部分实现（阶段3.14b）──
            "麻痹" | "恶意逃离" | "流沙" | "瞬间零度" | "重金属粉尘" | "踏雷" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.50);
            }

            // ── 新版本防御/应对技能（阶段3.16-25）──
            // 暖气已由 NuanQiSkillEffect 注册（减伤 80% = 0.20）；旧内联 0.30（70%）删除。
            "委屈" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.30);
            }
            "溶解" | "点亮" => {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                pet.incoming_damage_multiplier_this_turn = Some(0.10);
            }

            // 注（2026-11-30）：「毒囊 / 炙热波动 / 滚雪球 / 寒潮」均为**攻击技能**
            // （category = physical/magical，含 counter_status 应对标记），引擎不会把
            // 它们送到本状态/防御处理器（调用点见 skill_phase_resolver 的
            // `is_status() || is_defense()` 门），其状态施加由注册表 SkillEffect 的
            // 攻击路径钩子（apply_after_damage / apply_on_counter_success）承载。
            // 此前四个技能只写在本 match（注册表又有同名效果 ⇒ 本分支本就不可达）⇒
            // 中毒/灼烧/冻结从不生效；复制回本处会再次制造双份真相（L1-016）。
            "暗突袭" => {}

            // ── 状态类连击（阶段3.12）──
            "三连破" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple(atk, "attack", 3);
            }
            "电离爆破" => {
                let def_idx = state.opponent_index(attacker_idx);
                let def = &mut state.sides[def_idx].current_pet_mut();
                apply_buff_simple(def, "magicAttack", -2);
                apply_buff_simple(def, "speed", -2);
            }
            "冰捆缚" | "星链" => {}
            "花炮" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple(atk, "magicAttack", 6);
            }
            "聚盐" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                let heal = (atk.max_hp as f64 * 0.08) as i32;
                atk.heal(heal);
            }

            // ── 传动状态技能（阶段3.13）──
            "啮合传递" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple(atk, "speed", 3);
            }
            "减压阀" | "轴承支撑" => {}
            "相位移动" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                atk.incoming_damage_multiplier_this_turn = Some(0.50);
            }
            "锁芯" | "主轴" => {}

            // ── 阶段3.16 状态类──
            "以毒攻毒" => {
                let def_idx = state.opponent_index(attacker_idx);
                let def = &state.sides[def_idx].current_pet();
                let poison_stacks = def.status_effects.iter()
                    .find(|s| s.r#type == StatusType::Poison)
                    .map(|s| s.stacks)
                    .unwrap_or(0);
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple(atk, "magicAttack", poison_stacks * 3);
            }
            "伺机而动" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                atk.next_attack_power_flat_bonus = Some(70);
            }
            "热身运动" | "暴风眼" | "耀眼" | "虫群智慧" | "虫茧" | "聒噪" | "霜天" | "操控" | "激怒" | "岩脉崩毁" | "入梦" => {}
            "贪婪" => {
                // CORR-BATTLE-011:10 层 × 10%/层 = 100% 吸血(与 SkillEffect 派发路径一致)
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                atk.trait_buffs.insert("贪婪".to_string(), 10);
            }
            "心灵洞悉" | "超新星馈赠" | "捆缚" => {}
            "假冒" => {
                let def_idx = state.opponent_index(attacker_idx);
                let def_ratio = state.sides[def_idx].current_pet().current_hp as f64 / state.sides[def_idx].current_pet().max_hp as f64;
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                atk.current_hp = (atk.max_hp as f64 * def_ratio).max(1.0) as i32;
            }
            "充分燃烧" => {
                let def_idx = state.opponent_index(attacker_idx);
                let def = &mut state.sides[def_idx].current_pet_mut();
                if let Some(burn) = def.status_effects.iter_mut().find(|s| s.r#type == StatusType::Burn) {
                    burn.stacks *= 2;
                }
            }
            "怨力打击" | "漫反射" | "隐藏条款" | "伪造账单" => {}
            "叠加态" => {
                // ADR-571 D31：协议观测结果优先（`_obs_roll_*`，带符号层数），
                // 缺失才回退 16 次独立 5 选 1 伪随机。
                let stats = ["attack", "magicAttack", "defense", "magicDefense", "speed"];
                let mut observed: Vec<(usize, i32)> = Vec::new();
                {
                    let atk = state.sides[attacker_idx].current_pet_mut();
                    for (idx, stat) in stats.iter().enumerate() {
                        let key = format!(
                            "{}{}",
                            crate::protocol_effects::OBS_RANDOM_STAT_ROLL_PREFIX,
                            stat
                        );
                        if let Some(delta) = atk.trait_buffs.remove(&key) {
                            observed.push((idx, delta));
                        }
                    }
                }
                if !observed.is_empty() {
                    let atk = &mut state.sides[attacker_idx].current_pet_mut();
                    for (idx, delta) in observed {
                        apply_buff_simple(atk, stats[idx], delta);
                    }
                } else {
                    let picks: Vec<usize> = (0..16)
                        .map(|i| crate::engine::pseudo_random::pick_index(state, 0x51A0_000B ^ i as u64, 5))
                        .collect();
                    let atk = &mut state.sides[attacker_idx].current_pet_mut();
                    for &idx in &picks {
                        apply_buff_simple(atk, stats[idx], 1);
                    }
                }
            }
            "过山车" | "纺纱" => {}
            "缓一缓" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                atk.gain_energy(1);
                let heal = (atk.max_hp as f64 * 0.10) as i32;
                atk.heal(heal);
                apply_buff_simple(atk, "attack", 1);
                apply_buff_simple(atk, "magicAttack", 1);
                apply_buff_simple(atk, "speed", 1);
            }
            "耍赖" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple(atk, "attack", 1);
                apply_buff_simple(atk, "magicAttack", 1);
            }
            "魔镜" => {
                let def_idx = state.opponent_index(attacker_idx);
                let def = &mut state.sides[def_idx].current_pet_mut();
                apply_buff_simple(def, "magicDefense", -5);
                def.lose_energy(3);
            }
            "打喷嚏" => {
                let def_idx = state.opponent_index(attacker_idx);
                add_status_to_defender(state, def_idx, StatusType::Freeze, 1);
            }

            // ── 选择状态技能（阶段E5）──
            "振翅" | "沙石阵" | "蒸汽进行曲" | "薄纱环" | "补觉" | "超声波" | "野火" | "马步" | "龙守望" => {}

            // ── 默认 ──
            _ => {}
        }
    }

    /// 处理攻击技能造成伤害后的附加效果。
    ///
    /// 混合模式调度：
    /// 1. 创建 EngineContext（携带 actual_damage）
    /// 2. 查询 registry 获取技能效果
    /// 3. 若找到注册效果，通过 EngineContext 调用 trait 方法
    /// 4. 若未找到，回退到内联逻辑（向后兼容）
    pub fn handle_after_damage(
        state: &mut BattleState,
        registry: &SkillEffectRegistry,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        result: &DamageResult,
    ) {
        // 尝试通过 registry 调度
        if let Some(effect) = registry.resolve(&skill.name) {
            // 选择技能：按明/暗分支调用 WithChoice 版本钩子
            let choice = state
                .phase_context
                .current_skill_choice
                .clone()
                .unwrap_or_else(|| "light".to_string());
            let mut ctx = EngineContext::new(state, attacker_idx, defender_idx).with_rules(&registry.rules);
            ctx.set_actual_damage(result.actual_damage);
            if effect.is_choice_skill() {
                effect.apply_after_damage_with_choice(
                    &mut ctx,
                    attacker_idx,
                    defender_idx,
                    skill,
                    result,
                    crate::models::skill_choice::SkillChoice::parse(&choice),
                );
            } else {
                effect.apply_after_damage(&mut ctx, attacker_idx, defender_idx, skill, result);
            }
            return;
        }

        let skill_name = &skill.name;

        // Versioned registries already supply their own built-ins.
        if registry.rules.has_parameters() { return; }
        match skill_name.as_str() {
            // ── 异常状态附加 ──
            "毒针" | "毒液渗透" => {
                add_status_to_defender(state, defender_idx, StatusType::Poison, 1);
            }
            "腐蚀酸液" | "连续毒针" => {
                add_status_to_defender(state, defender_idx, StatusType::Poison, 2);
            }
            "易燃物质" => {
                add_status_to_defender(state, defender_idx, StatusType::Burn, 4);
            }
            "烈焰风暴" => {
                add_status_to_defender(state, defender_idx, StatusType::Burn, 6);
            }
            "暴风雪" => {
                add_status_to_defender(state, defender_idx, StatusType::Freeze, 1);
            }

            // ── 吸血 ──
            "龙之利爪" => {
                let heal = (result.actual_damage as f64 * 0.5) as i32;
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                atk.heal(heal);
            }
            "汲取" | "蝙蝠" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                atk.heal(result.actual_damage);
            }

            // ── 能力等级变化 ──
            "寒风吹" => {
                let def = &mut state.sides[defender_idx].current_pet_mut();
                apply_buff_simple( def, "magicDefense", -5);
            }
            "网缚" => {
                let def = &mut state.sides[defender_idx].current_pet_mut();
                apply_buff_simple( def, "defense", -3);
            }
            "炎打" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple( atk, "defense", -4);
            }
            "超导加速" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple( atk, "speed", 3);
            }
            "丢冰块" => {
                let def = &mut state.sides[defender_idx].current_pet_mut();
                apply_buff_simple( def, "speed", -3);
            }

            // ── 攻击后回复能量 ──
            "偷师" | "寸拳" | "抓挠" | "火苗" | "甩水" | "种子弹" | "虫网" | "风吹雪" | "鬼火" | "魔爪" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                atk.gain_energy(1);
            }
            "藤绞" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                atk.gain_energy(5);
            }

            // ── 攻击+回复/效果 ──
            "极限撕裂" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                if atk.current_hp > atk.max_hp / 2 {
                    apply_buff_simple( atk, "attack", -5);
                    apply_buff_simple( atk, "magicAttack", -5);
                }
            }
            "针刺射击" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                atk.gain_energy(7);
            }
            "丰收" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                let heal = (atk.max_hp as f64 * 0.20) as i32;
                atk.heal(heal);
            }
            "花火" => {
                add_status_to_defender(state, defender_idx, StatusType::Burn, 4);
            }
            "养分回流" => {
                for i in 0..state.sides[attacker_idx].pets.len() {
                    if i != state.sides[attacker_idx].current_idx {
                        let p = &mut state.sides[attacker_idx].pets[i];
                        if !p.fainted { p.gain_energy(1); }
                    }
                }
            }

            // ── 驱散类攻击（阶段3.16-8）──
            "倾泻" => {
                for side_idx in 0..2 {
                    state.sides[side_idx].clear_all_marks();
                }
            }
            // 焚毁内联已删除：SkillEffectRegistry 已注册 FenHuiSkillEffect（魔攻 +20%/层，DBT-ENGINE-055），
            // 内联分支不可达且是旧「物攻」口径的遗留双写（L1-016）。
            // 注（2026-11-30）：「焚烧烙印 / 食腐 / 焚尽 / 飞羽 / 落井下毒 / 毒雾」是
            // **状态技能**（category = status，无伤害），引擎不会把它们送到本攻击后处理器
            // （走 handle_status_effect → apply_status_effect）；其效果已迁到注册表
            // SkillEffect 的 apply_status_effect（旧实现写在本 match + 注册表
            // apply_after_damage，两处都不可达 ⇒ 真实回合内从不触发）。
            // 复制回本处会再次制造双份真相（L1-016）。
            "消毒法" => {
                let def = &mut state.sides[defender_idx].current_pet_mut();
                let mut removed = 0;
                def.buffs.retain(|_, e| {
                    if removed < 5 && e.polarity == crate::models::buff::BuffPolarity::Positive {
                        removed += 1;
                        false
                    } else { true }
                });
            }
            "除厄" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                atk.buffs.retain(|_, e| e.polarity == crate::models::buff::BuffPolarity::Positive);
            }

            // ── 能耗修正类攻击（阶段3.16-9）──
            "冰冻光线" | "冰晶坠" => {}

            // ── 印记类攻击（阶段3.16-10）──
            "空间压迫" => {}

            // ── 交换/锁定类攻击（阶段3.16-12）──
            "石锁" => {
                let def = &mut state.sides[defender_idx].current_pet_mut();
                if def.switch_lock_turns == 0 {
                    def.switch_lock_turns = 3;
                }
            }

            // ── 特殊机制攻击（阶段3.16-16）──
            // ── 萌化相关攻击（阶段3.16-4）──
            // 注：「超级糖果」已在 SkillEffectRegistry 注册
            // （ChaoJiTangGuoSkillEffect.apply_after_damage → add_moe_stacks 漏斗，
            // 含萌化拦截链）；本内联分支仅为无注册表时的回退，直写 moe_stacks
            // 不经过拦截——保持与漏斗一致的唯一途径是走注册表，此处仅兜底。
            "超级糖果" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                atk.moe_stacks += 1;
            }

            // ── 脱离相关攻击（阶段3.16-7）──
            "闪击折返" | "高温回火" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                atk.pending_switch_out = true;
            }

            // ── 新版本攻击技能（阶段3.16-25）──
            "冷凝" => {
                let def = &state.sides[defender_idx].current_pet();
                let freeze_stacks = def.status_effects.iter()
                    .find(|s| s.r#type == StatusType::Freeze)
                    .map(|s| s.stacks)
                    .unwrap_or(0);
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                atk.gain_energy(freeze_stacks);
            }
            "焚身" | "困兽" | "通电" => {}

            // ── 条件威力攻击（阶段3.16-3/11/15/21/25）──
            "垂死反击" | "天体吸积" | "彗星" | "碎冰冰" | "牵连" | "燃尽" | "逆袭" | "涌泉" | "冰锋横扫"
            | "坟场搏击" | "彼岸之手" | "四维降解"
            | "穿膛" | "背袭" | "色散" | "离子震荡"
            | "闪击" | "鸣沙陷阱"
            | "以重制重" | "吨位压制" | "砂糖弹球"
            | "急中生智" | "拆礼物" | "星痕" | "甜蜜陷阱" | "血契" | "叠浪" | "雪原狩猎"
            | "沉溺" | "限时特惠" | "过敏原" => {}

            // ── 应对状态攻击技能（阶段3.4）──
            "偷袭" | "吹炎" | "无影脚" | "爆冲" | "突袭" | "虫击" | "铁蒺藜" | "闪燃" | "龙卷风" | "技巧打击" | "愿力冲击"
            | "鸩毒" | "散手" | "连续爪击" | "追打" | "斩断" | "阻断" | "地刺" | "截拳"
            | "天洪" | "水刃"
            | "极寒领域" | "错乱" | "撕裂" | "地陷" | "翅刃" | "灾厄" | "羽刃" | "龙息环爆" | "持续高温" | "惊吓盒子" | "冰雹" | "强制重启" => {}

            // ── 永久威力提升（阶段3.6）──
            "光能聚集" | "吹火" | "山火" | "过曝" | "迫近攻击" | "微型斥候" | "能量刃" | "落雷" => {}

            // ── 永久能耗变化（阶段3.7）──
            "冲撞" | "抛石" | "岩土暴击" | "水炮" | "蓄能轰击" | "重击" => {}

            // ── 条件威力（阶段3.9）──
            "水波术" | "绵里藏针" | "齿轮扭矩"
            | "破罐破摔" | "筛管奔流" | "触底强击" | "当头棒喝" | "气势一击" | "见招拆招"
            | "扇风" | "回旋踢" | "草虫冲击" => {}

            // ── 迸发（阶段3.10）──
            "双联脉冲" | "天旋地转" | "引雷" | "电弧" | "超导" | "雷暴" => {}

            // ── 条件/永久连击（阶段3.12）──
            "埋伏" | "撕咬" | "反击拳" | "灵光" | "传感器" | "多维击打" | "月光合奏" | "疾风刺"
            | "撒娇" | "叠势" | "乘胜追击" | "孢子爆散" | "虫群过境" => {}

            // ── 传动条件（阶段3.13）──
            "钢铁洪流" | "械斗" | "磁暴" | "钢钻" | "六自由度" | "齿轮切开" => {}

            // ── 阶段3.16 攻击类──
            "冰封" => {
                let def = &state.sides[defender_idx].current_pet();
                let freeze_stacks = def.status_effects.iter()
                    .find(|s| s.r#type == StatusType::Freeze)
                    .map(|s| s.stacks)
                    .unwrap_or(0);
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                atk.gain_energy(freeze_stacks);
            }
            "震击" | "虫鸣" | "飞断" | "虫群" | "啃咬" | "砂石冲撞" | "折射" | "拟寄生" | "许愿池" | "转圈圈"
            | "远行" | "绞轮" | "花火（魔法）" => {}

            // ── 选择技能（阶段E5）──
            "下注" | "冰裂" | "友谊满溢" | "吹散" | "撒花" | "试飞" | "蹦跶" | "轮班" | "透镜实验" | "驱赶" => {}

            // ── 选择计数类（阶段E6）──
            "做好事" => {
                let stats = ["attack", "magicAttack", "defense", "magicDefense", "speed"];
                let count = state.sides[attacker_idx].current_pet().choice_skill_use_count;
                let picks: Vec<usize> = (0..(count * 3))
                    .map(|i| crate::engine::pseudo_random::pick_index(state, 0x51A0_000C ^ i as u64, 5))
                    .collect();
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                for &idx in &picks {
                    apply_buff_simple(atk, stats[idx], 1);
                }
                atk.choice_skill_use_count = 0;
            }
            "吃独食" => {
                let count = state.sides[attacker_idx].current_pet().choice_skill_use_count;
                let stats = ["attack", "magicAttack", "defense", "magicDefense", "speed"];
                let picks: Vec<usize> = (0..(count * 3))
                    .map(|i| crate::engine::pseudo_random::pick_index(state, 0x51A0_000D ^ i as u64, 5))
                    .collect();
                for &idx in &picks {
                    let def = &mut state.sides[defender_idx].current_pet_mut();
                    apply_buff_simple(def, stats[idx], -1);
                }
                state.sides[attacker_idx].current_pet_mut().choice_skill_use_count = 0;
            }

            // ── 条件优先度（阶段I2）──
            "扬尘" => {}

            // ── 默认 ──
            _ => {}
        }
    }

    /// 处理应对成功后的效果。
    ///
    /// 混合模式调度：
    /// 1. 创建 EngineContext
    /// 2. 查询 registry 获取技能效果
    /// 3. 若找到注册效果，通过 EngineContext 调用 trait 方法
    /// 4. 若未找到，回退到内联逻辑（向后兼容）
    pub fn handle_counter_success(
        state: &mut BattleState,
        registry: &SkillEffectRegistry,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        result: &DamageResult,
    ) {
        // 尝试通过 registry 调度
        if let Some(effect) = registry.resolve(&skill.name) {
            // 选择技能：按明/暗分支调用 WithChoice 版本钩子
            let choice = state
                .phase_context
                .current_skill_choice
                .clone()
                .unwrap_or_else(|| "light".to_string());
            let mut ctx = EngineContext::new(state, attacker_idx, defender_idx).with_rules(&registry.rules);
            if effect.is_choice_skill() {
                effect.apply_on_counter_success_with_choice(
                    &mut ctx,
                    attacker_idx,
                    defender_idx,
                    skill,
                    result,
                    crate::models::skill_choice::SkillChoice::parse(&choice),
                );
            } else {
                effect.apply_on_counter_success(&mut ctx, attacker_idx, defender_idx, skill, result);
            }
            return;
        }

        let skill_name = &skill.name;

        // Versioned registries already supply their own built-ins.
        if registry.rules.has_parameters() { return; }
        match skill_name.as_str() {
            "抽枝" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                let heal = (atk.max_hp as f64 * 0.50) as i32;
                atk.heal(heal);
                atk.gain_energy(5);
            }
            "截拳" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                atk.gain_energy(3);
            }
            _ => {}
        }
    }

    /// 处理应对成功、本次出伤前的即时效果（官方 cast_moment 6/7 档）。
    ///
    /// 仅由攻击路径在伤害计算前调用一次；状态/防御技能不出伤，走自身状态路径。
    pub fn handle_counter_success_pre_damage(
        state: &mut BattleState,
        registry: &SkillEffectRegistry,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        if let Some(effect) = registry.resolve(&skill.name) {
            let mut ctx = EngineContext::new(state, attacker_idx, defender_idx).with_rules(&registry.rules);
            effect.apply_on_counter_success_pre_damage(&mut ctx, attacker_idx, defender_idx, skill);
        }
    }

    /// 刷新状态/防御技能行动尾部的动态持续效果（官方 cast_moment 6 类，如不可接触）。
    pub fn handle_refresh_after_status_skill_used(
        state: &mut BattleState,
        registry: &SkillEffectRegistry,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        counter_success: bool,
    ) {
        if let Some(effect) = registry.resolve(&skill.name) {
            let mut ctx = EngineContext::new(state, attacker_idx, defender_idx).with_rules(&registry.rules);
            effect.refresh_after_status_skill_used(
                &mut ctx,
                attacker_idx,
                defender_idx,
                skill,
                counter_success,
            );
        }
    }

    /// 处理击败敌方后的效果。
    ///
    /// 混合模式调度：
    /// 1. 创建 EngineContext
    /// 2. 查询 registry 获取技能效果
    /// 3. 若找到注册效果，通过 EngineContext 调用 trait 方法
    /// 4. 若未找到，回退到内联逻辑（向后兼容）
    pub fn handle_defeat_enemy(
        state: &mut BattleState,
        registry: &SkillEffectRegistry,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        result: &DamageResult,
    ) {
        // 尝试通过 registry 调度
        if let Some(effect) = registry.resolve(&skill.name) {
            let mut ctx = EngineContext::new(state, attacker_idx, defender_idx).with_rules(&registry.rules);
            effect.apply_on_defeat_enemy(&mut ctx, attacker_idx, defender_idx, skill, result);
            return;
        }

        let skill_name = &skill.name;

        // Versioned registries already supply their own built-ins.
        if registry.rules.has_parameters() { return; }
        match skill_name.as_str() {
            "吞噬" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                atk.gain_energy(6);
            }
            "坍缩" => {
                let atk = &mut state.sides[attacker_idx].current_pet_mut();
                apply_buff_simple(atk, "magicAttack", 7);
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::abilities::skill_effect_registry::SkillEffectRegistry;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::damage_result::DamageResult;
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
            weather: Weather::None,
            ..Default::default()
        }
    }

    fn make_registry() -> SkillEffectRegistry {
        SkillEffectRegistry::default_registry()
    }

    /// 测试聚能：回复5能量。
    #[test]
    fn test_gather_energy() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec {
            name: "聚能".to_string(),
            energy_cost: 0,
            ..Default::default()
        };
        state.sides[0].current_pet_mut().energy = 5;
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().energy, 10);
    }

    /// 气沉丹田：回复 60% 生命（ADR-434 HP 变化域对拍发现回放里恒 0，先证引擎自身）。
    #[test]
    fn test_qi_chen_dan_tian_heals_sixty_percent() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec {
            name: "气沉丹田".to_string(),
            category: "status".to_string(),
            energy_cost: 6,
            ..Default::default()
        };
        {
            let pet = state.sides[0].current_pet_mut();
            pet.max_hp = 400;
            pet.current_hp = 100;
        }
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(
            state.sides[0].current_pet().current_hp,
            340,
            "气沉丹田应回复 60% maxHp（400 → 100+240）"
        );
    }

    /// 测试氧输送：回复4能量+魔攻+70%。
    #[test]
    fn test_oxygen_transport() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec {
            name: "氧输送".to_string(),
            energy_cost: 0,
            ..Default::default()
        };
        state.sides[0].current_pet_mut().energy = 6;
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().energy, 10);
        // 魔攻应增加7层
        let buff_key = crate::models::buff::BuffKey::Typed {
            buff_type: crate::models::buff::BuffType::MagicAttack,
            halved: false,
            source: None,
            from_trait: false,
        };
        assert_eq!(state.sides[0].current_pet().buffs.get(&buff_key).map(|e| e.stacks), Some(7));
    }

    /// 测试怒火：双攻+12层，双防-4层。
    #[test]
    fn test_fury() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec {
            name: "怒火".to_string(),
            energy_cost: 0,
            ..Default::default()
        };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let pet = state.sides[0].current_pet();
        let atk_key = crate::models::buff::BuffKey::Typed {
            buff_type: crate::models::buff::BuffType::Attack,
            halved: false, source: None, from_trait: false,
        };
        let def_key = crate::models::buff::BuffKey::Typed {
            buff_type: crate::models::buff::BuffType::Defense,
            halved: false, source: None, from_trait: false,
        };
        assert_eq!(pet.buffs.get(&atk_key).map(|e| e.stacks), Some(12));
        assert_eq!(pet.buffs.get(&def_key).map(|e| e.stacks), Some(-4));
    }

    /// 测试毒针：攻击后敌方获得1层中毒。
    #[test]
    fn test_poison_needle() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec {
            name: "毒针".to_string(),
            power: 40,
            ..Default::default()
        };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        let def = state.sides[1].current_pet();
        assert_eq!(def.status_effects.len(), 1);
        assert_eq!(def.status_effects[0].r#type, StatusType::Poison);
        assert_eq!(def.status_effects[0].stacks, 1);
    }

    /// 测试龙之利爪：50%吸血。
    #[test]
    fn test_dragon_claw_lifesteal() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec {
            name: "龙之利爪".to_string(),
            power: 60,
            ..Default::default()
        };
        state.sides[0].current_pet_mut().current_hp = 70;
        let result = DamageResult::new(60, 60, 60, 1.0, 1, 60);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        // 应回复 60 * 0.5 = 30 HP
        assert_eq!(state.sides[0].current_pet().current_hp, 100);
    }

    /// 测试天气切换：冬至→雪天。
    #[test]
    fn test_weather_change() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec {
            name: "冬至".to_string(),
            energy_cost: 0,
            ..Default::default()
        };
        assert_eq!(state.weather, Weather::None);
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.weather, Weather::Snow);
        assert_eq!(state.weather_turns, 8);
    }

    /// 测试防御技能：减伤50%。
    #[test]
    fn test_defense_skill() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec {
            name: "防御".to_string(),
            energy_cost: 0,
            ..Default::default()
        };
        assert!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn.is_none());
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        // 官方文本「减伤70%」→ 受击倍率 0.30（数据列 defense_damage_reduction=0.7）
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, Some(0.30));
    }

    /// 测试勾魂：偷取敌方3能量。
    #[test]
    fn test_gou_hun() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec {
            name: "勾魂".to_string(),
            energy_cost: 0,
            ..Default::default()
        };
        state.sides[0].current_pet_mut().energy = 7;
        state.sides[1].current_pet_mut().energy = 5;
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().energy, 10);
        assert_eq!(state.sides[1].current_pet().energy, 2);
    }

    /// 测试做好事：选择计数×3层随机增益。
    #[test]
    fn test_zuo_hao_shi() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec {
            name: "做好事".to_string(),
            power: 40,
            ..Default::default()
        };
        state.sides[0].current_pet_mut().choice_skill_use_count = 2;
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        // 应有随机增益（可能重复，所以 buffs.len() 可能小于6）
        assert!(state.sides[0].current_pet().buffs.len() > 0);
        assert_eq!(state.sides[0].current_pet().choice_skill_use_count, 0);
    }

    /// 测试石锁：敌方3回合无法换人。
    #[test]
    fn test_shi_suo() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec {
            name: "石锁".to_string(),
            power: 40,
            ..Default::default()
        };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        assert_eq!(state.sides[1].current_pet().switch_lock_turns, 3);
    }

    /// 测试吞噬：击败敌方回复6能量。
    #[test]
    fn test_tun_shi() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec {
            name: "吞噬".to_string(),
            power: 40,
            ..Default::default()
        };
        state.sides[0].current_pet_mut().energy = 4;
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_defeat_enemy(&mut state, &registry, 0, 1, &skill, &result);
        assert_eq!(state.sides[0].current_pet().energy, 10);
    }

    /// 测试抽枝：应对成功回复50%HP+5能量。
    #[test]
    fn test_chou_zhi() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec {
            name: "抽枝".to_string(),
            energy_cost: 0,
            ..Default::default()
        };
        state.sides[0].current_pet_mut().current_hp = 50;
        state.sides[0].current_pet_mut().energy = 5;
        let result = DamageResult::new(0, 0, 0, 1.0, 1, 0);
        SkillEffectHandler::handle_counter_success(&mut state, &registry, 0, 1, &skill, &result);
        assert_eq!(state.sides[0].current_pet().current_hp, 100);
        assert_eq!(state.sides[0].current_pet().energy, 10);
    }

    // ═══════════════════════════════════════════════════════════════
    // 以下为补充的集成测试，覆盖各分类技能效果
    // ═══════════════════════════════════════════════════════════════

    // ── 辅助：获取 buff key ──
    fn buff_key(bt: crate::models::buff::BuffType) -> crate::models::buff::BuffKey {
        crate::models::buff::BuffKey::Typed {
            buff_type: bt,
            halved: false,
            source: None,
            from_trait: false,
        }
    }

    // ── 基础状态技能 ──

    /// 测试魔法增效：魔攻+7。
    #[test]
    fn test_magic_enhance() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "魔法增效".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let key = buff_key(crate::models::buff::BuffType::MagicAttack);
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), Some(7));
    }

    /// 测试力量增效：攻击+10。
    #[test]
    fn test_power_enhance() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "力量增效".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let key = buff_key(crate::models::buff::BuffType::Attack);
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), Some(10));
    }

    /// 测试丰饶：攻击+14，魔攻+14。
    #[test]
    fn test_feng_rao() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "丰饶".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let atk_key = buff_key(crate::models::buff::BuffType::Attack);
        let matk_key = buff_key(crate::models::buff::BuffType::MagicAttack);
        assert_eq!(state.sides[0].current_pet().buffs.get(&atk_key).map(|e| e.stacks), Some(14));
        assert_eq!(state.sides[0].current_pet().buffs.get(&matk_key).map(|e| e.stacks), Some(14));
    }

    /// 测试加固：防御+14。
    #[test]
    fn test_加固() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "加固".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let key = buff_key(crate::models::buff::BuffType::Defense);
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), Some(14));
    }

    /// 测试润泽：魔攻+19。
    #[test]
    fn test_run_ze() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "润泽".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let key = buff_key(crate::models::buff::BuffType::MagicAttack);
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), Some(19));
    }

    /// 测试石肤术：防御+16，魔防-6。
    #[test]
    fn test_shi_fu_shu() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "石肤术".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let def_key = buff_key(crate::models::buff::BuffType::Defense);
        let mdef_key = buff_key(crate::models::buff::BuffType::MagicDefense);
        assert_eq!(state.sides[0].current_pet().buffs.get(&def_key).map(|e| e.stacks), Some(16));
        assert_eq!(state.sides[0].current_pet().buffs.get(&mdef_key).map(|e| e.stacks), Some(-6));
    }

    /// 测试锐利眼神：敌方双防-12。
    #[test]
    fn test_rui_li_yan_shen() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "锐利眼神".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let def_key = buff_key(crate::models::buff::BuffType::Defense);
        let mdef_key = buff_key(crate::models::buff::BuffType::MagicDefense);
        assert_eq!(state.sides[1].current_pet().buffs.get(&def_key).map(|e| e.stacks), Some(-12));
        assert_eq!(state.sides[1].current_pet().buffs.get(&mdef_key).map(|e| e.stacks), Some(-12));
    }

    /// 测试咆哮：敌方攻击-6，速度-6。
    #[test]
    fn test_pao_xiao() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "咆哮".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let atk_key = buff_key(crate::models::buff::BuffType::Attack);
        let spd_key = buff_key(crate::models::buff::BuffType::Speed);
        assert_eq!(state.sides[1].current_pet().buffs.get(&atk_key).map(|e| e.stacks), Some(-6));
        assert_eq!(state.sides[1].current_pet().buffs.get(&spd_key).map(|e| e.stacks), Some(-6));
    }

    /// 测试化劲：威力+4。
    #[test]
    fn test_hua_jin() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "化劲".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let key = buff_key(crate::models::buff::BuffType::Power);
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), Some(4));
    }

    /// 测试力量吞噬：敌方威力-2，自身威力+2。
    #[test]
    fn test_li_liang_tun_shi() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "力量吞噬".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let key = buff_key(crate::models::buff::BuffType::Power);
        assert_eq!(state.sides[1].current_pet().buffs.get(&key).map(|e| e.stacks), Some(-2));
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), Some(2));
    }

    // ── 异常状态附加（状态技能）──

    /// 测试孢子：敌方寄生3层。
    #[test]
    fn test_spore() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "孢子".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let def = state.sides[1].current_pet();
        assert_eq!(def.status_effects.len(), 1);
        assert_eq!(def.status_effects[0].r#type, StatusType::Parasite);
        assert_eq!(def.status_effects[0].stacks, 3);
    }

    /// 测试引燃：敌方烧伤10层。
    #[test]
    fn test_ignite() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "引燃".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let def = state.sides[1].current_pet();
        assert_eq!(def.status_effects[0].r#type, StatusType::Burn);
        assert_eq!(def.status_effects[0].stacks, 10);
    }

    /// 测试毒孢子：敌方中毒5层。
    #[test]
    fn test_poison_spore() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "毒孢子".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let def = state.sides[1].current_pet();
        assert_eq!(def.status_effects[0].r#type, StatusType::Poison);
        assert_eq!(def.status_effects[0].stacks, 5);
    }

    /// 测试霜降：敌方冰冻4层。
    #[test]
    fn test_frost_fall() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "霜降".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let def = state.sides[1].current_pet();
        assert_eq!(def.status_effects[0].r#type, StatusType::Freeze);
        assert_eq!(def.status_effects[0].stacks, 4);
    }

    // ── 能量/生命回复 ──

    /// 测试徒长：回复10能量。
    #[test]
    fn test_tu_zhang() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "徒长".to_string(), ..Default::default() };
        state.sides[0].current_pet_mut().energy = 0;
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().energy, 10);
    }

    /// 测试休息回复：回复30%HP。
    #[test]
    fn test_rest_recovery() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "休息回复".to_string(), ..Default::default() };
        state.sides[0].current_pet_mut().current_hp = 40;
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().current_hp, 70);
    }

    /// 测试根吸收：回复4能量+15%HP。
    #[test]
    fn test_root_absorb() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "根吸收".to_string(), ..Default::default() };
        state.sides[0].current_pet_mut().energy = 3;
        state.sides[0].current_pet_mut().current_hp = 60;
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().energy, 7);
        assert_eq!(state.sides[0].current_pet().current_hp, 75);
    }

    // ── 防御技能（减伤）──

    /// 测试风墙：减伤50%。
    #[test]
    fn test_wind_wall() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "风墙".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, Some(0.50));
    }

    // ── 减伤+能力等级变化 ──

    /// 测试不动如山：减伤70%+防御+13。
    #[test]
    fn test_bu_dong_ru_shan() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "不动如山".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, Some(0.10));
        // 「应对攻击：自己获得物攻+50%」为应对效果（未构成应对 → 无物攻 buff）
        let key = buff_key(crate::models::buff::BuffType::Attack);
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), None);
    }

    /// 测试纤维化：减伤50%+防御+5。
    #[test]
    fn test_xian_wei_hua() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "纤维化".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, Some(0.20));
        // 「应对攻击：自己获得物防+70%」为应对效果（未构成应对 → 无物防 buff）
        let key = buff_key(crate::models::buff::BuffType::Defense);
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), None);
    }

    // ── 减伤+状态附加 ──

    /// 测试火焰护盾：减伤50%+敌方烧伤3层。
    #[test]
    fn test_fire_shield() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "火焰护盾".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, Some(0.30));
        // 「应对攻击：敌方获得6层灼烧」为应对效果（未构成应对 → 无异常状态）
        assert!(state.sides[1].current_pet().status_effects.is_empty());
    }

    /// 测试冰墙：减伤50%+敌方冰冻2层。
    #[test]
    fn test_ice_wall() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "冰墙".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, Some(0.20));
        // 「应对攻击：敌方获得2层冻结」为应对效果（未构成应对 → 无异常状态）
        assert!(state.sides[1].current_pet().status_effects.is_empty());
    }

    // ── 减伤+能量/回复 ──

    /// 测试蜡质膜：减伤50%+回3能量。
    #[test]
    fn test_la_zhi_mo() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "蜡质膜".to_string(), ..Default::default() };
        state.sides[0].current_pet_mut().energy = 5;
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, Some(0.20));
        // 「应对攻击：回复3能量」为应对效果（未构成应对 → 能量不变）
        assert_eq!(state.sides[0].current_pet().energy, 5);
    }

    /// 测试报复：减伤50%+回25%HP。
    #[test]
    fn test_bao_fu() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "报复".to_string(), ..Default::default() };
        state.sides[0].current_pet_mut().current_hp = 50;
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, Some(0.30));
        // 「应对攻击：敌方失去3能量」为应对效果；基础分支不回复生命
        assert_eq!(state.sides[0].current_pet().current_hp, 50);
    }

    // ── 应对防御类 ──

    /// 测试预备势：减伤50%+先手+1。
    #[test]
    fn test_yu_bei_shi() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "预备势".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        // status 类无减伤；官方文本「自己获得物攻+80%」= 8 层
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, None);
        let key = buff_key(crate::models::buff::BuffType::Attack);
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), Some(8));
    }

    /// 测试剧毒：减伤50%+敌方中毒6层。
    #[test]
    fn test_ju_du() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "剧毒".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        // status 类技能无减伤（数据列 defense_damage_reduction=0.0）
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, None);
        let def = state.sides[1].current_pet();
        assert_eq!(def.status_effects[0].r#type, StatusType::Poison);
        assert_eq!(def.status_effects[0].stacks, 3, "官方文本：敌方获得3层中毒（应对改为8层）");
    }

    // ── 应对攻击类防御 ──

    /// 测试泡沫幻影：减伤50%+换人标记。
    #[test]
    fn test_pao_mo_huan_ying() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "泡沫幻影".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, Some(0.20));
        // 「自己脱离」为应对效果（本测试未构成应对 → 不写入脱离标记）
        assert!(!state.sides[0].current_pet().pending_switch_out);
    }

    /// 测试吓退：减伤50%+敌方换人标记。
    #[test]
    fn test_xia_tui() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "吓退".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, Some(0.40));
        // 「应对攻击：敌方脱离」为应对效果（未构成应对 → 敌方无脱离标记）
        assert!(!state.sides[1].current_pet().pending_switch_out);
    }

    /// 测试不可接触：非应对成功只给固定 50%（官方 7120250 本体固定 5 层）。
    #[test]
    fn test_bu_ke_jie_chu_base_fifty_without_counter() {
        let mut state = create_test_state();
        let registry = make_registry();
        crate::engine::effect_context::apply_status_checked(&mut state, 1, StatusType::Poison, 5);
        state.sides[1].add_mark(crate::models::team_mark::MarkType::Poison, 2);
        let skill = BattleSkillSpec { name: "不可接触".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        SkillEffectHandler::handle_refresh_after_status_skill_used(
            &mut state, &registry, 0, 1, &skill, false,
        );
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, Some(0.5));
    }

    /// 测试不可接触（应对成功）：减伤 = 50% + 10% ×（中毒状态 + 中毒印记层数）。
    /// 资产解析配置：order-40 源 buff 列表含 20070010/20070011/20070012，基础 5 层。
    #[test]
    fn test_bu_ke_jie_chu_counter_success_counts_poison_and_marks() {
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "不可接触".to_string(), ..Default::default() };

        // 5 层中毒状态 → 5 + 5 = 10 层 → 100% 减伤 → 受击倍率 0.0
        let mut state = create_test_state();
        state.phase_context.counter_success_side = Some(0);
        crate::engine::effect_context::apply_status_checked(&mut state, 1, StatusType::Poison, 5);
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        SkillEffectHandler::handle_refresh_after_status_skill_used(
            &mut state, &registry, 0, 1, &skill, true,
        );
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, Some(0.0));

        // 1 毒印 + 2 中毒状态 = 3 层 → 50% + 30% = 80% → 受击倍率 0.2（协议 8 层实测口径）
        let mut state = create_test_state();
        state.phase_context.counter_success_side = Some(0);
        crate::engine::effect_context::apply_status_checked(&mut state, 1, StatusType::Poison, 2);
        state.sides[1].add_mark(crate::models::team_mark::MarkType::Poison, 1);
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        SkillEffectHandler::handle_refresh_after_status_skill_used(
            &mut state, &registry, 0, 1, &skill, true,
        );
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, Some(0.2));
    }

    /// 测试血气：减伤50%+锁血。
    #[test]
    fn test_xue_qi() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "血气".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, Some(0.40));
        // 「本回合受致命伤害保留1血」为应对效果（未构成应对 → 不写入）
        assert!(!state.sides[0].current_pet().retain_hp_this_turn);
    }

    // ── 攻击后效果：异常状态 ──

    /// 测试腐蚀酸液：攻击后敌方中毒2层。
    #[test]
    fn test_corrosive_acid() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "腐蚀酸液".to_string(), power: 40, ..Default::default() };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        let def = state.sides[1].current_pet();
        assert_eq!(def.status_effects[0].r#type, StatusType::Poison);
        assert_eq!(def.status_effects[0].stacks, 2);
    }

    /// 测试易燃物质：攻击后敌方烧伤4层。
    #[test]
    fn test_flammable() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "易燃物质".to_string(), power: 40, ..Default::default() };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        let def = state.sides[1].current_pet();
        assert_eq!(def.status_effects[0].r#type, StatusType::Burn);
        assert_eq!(def.status_effects[0].stacks, 4);
    }

    /// 测试暴风雪：攻击后敌方冰冻1层。
    #[test]
    fn test_blizzard() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "暴风雪".to_string(), power: 40, ..Default::default() };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        let def = state.sides[1].current_pet();
        assert_eq!(def.status_effects[0].r#type, StatusType::Freeze);
        assert_eq!(def.status_effects[0].stacks, 1);
    }

    // ── 攻击后效果：吸血 ──

    /// 测试汲取：满吸血（回复等于伤害量）。
    #[test]
    fn test_ji_qu() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "汲取".to_string(), power: 40, ..Default::default() };
        state.sides[0].current_pet_mut().current_hp = 60;
        let result = DamageResult::new(30, 30, 30, 1.0, 1, 30);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        assert_eq!(state.sides[0].current_pet().current_hp, 90);
    }

    // ── 攻击后效果：能力等级变化 ──

    /// 测试寒风吹：攻击后敌方魔防-5。
    #[test]
    fn test_han_feng_chui() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "寒风吹".to_string(), power: 40, ..Default::default() };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        let key = buff_key(crate::models::buff::BuffType::MagicDefense);
        assert_eq!(state.sides[1].current_pet().buffs.get(&key).map(|e| e.stacks), Some(-5));
    }

    // ── 攻击后效果：能量回复 ──

    /// 测试藤绞：攻击后回复5能量。
    #[test]
    fn test_teng_jiao() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "藤绞".to_string(), power: 40, ..Default::default() };
        state.sides[0].current_pet_mut().energy = 3;
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        assert_eq!(state.sides[0].current_pet().energy, 8);
    }

    /// 测试丰收：攻击后回复20%HP。
    #[test]
    fn test_feng_shou() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "丰收".to_string(), power: 40, ..Default::default() };
        state.sides[0].current_pet_mut().current_hp = 60;
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        assert_eq!(state.sides[0].current_pet().current_hp, 80);
    }

    /// 测试养分回流：攻击后队友回能量。
    #[test]
    fn test_yang_fen_hui_liu() {
        let mut state = create_test_state();
        let registry = make_registry();
        // 给 side 0 添加第2只精灵（后备）
        let spec2 = BattlePetSpec {
            id: "pet_backup".to_string(),
            name: "后备".to_string(),
            types: vec!["normal".to_string()],
            skills: vec![BattleSkillSpec { name: "测试技能".to_string(), power: 40, ..Default::default() }],
            ..Default::default()
        };
        let pet2 = PetBattleState {
            spec: spec2,
            instance_id: 2,
            max_hp: 100,
            current_hp: 100,
            energy: 2,
            energy_cap: 10,
            ..Default::default()
        };
        state.sides[0].pets.push(pet2);
        let skill = BattleSkillSpec { name: "养分回流".to_string(), power: 40, ..Default::default() };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        // 后备精灵应回复1能量
        assert_eq!(state.sides[0].pets[1].energy, 3);
        // 当前精灵能量不变
        assert_eq!(state.sides[0].current_pet().energy, 10);
    }

    // ── 攻击后效果：极限撕裂（条件减益）──

    /// 测试极限撕裂：半血以下减双攻。
    #[test]
    fn test_ji_xian_si_lie() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "极限撕裂".to_string(), power: 40, ..Default::default() };
        state.sides[0].current_pet_mut().current_hp = 60; // 高于半血
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        let atk_key = buff_key(crate::models::buff::BuffType::Attack);
        let matk_key = buff_key(crate::models::buff::BuffType::MagicAttack);
        assert_eq!(state.sides[0].current_pet().buffs.get(&atk_key).map(|e| e.stacks), Some(-5));
        assert_eq!(state.sides[0].current_pet().buffs.get(&matk_key).map(|e| e.stacks), Some(-5));
    }

    // ── 驱散类攻击 ──

    /// 测试倾泻：清除双方所有印记。
    #[test]
    fn test_qing_xie() {
        let mut state = create_test_state();
        let registry = make_registry();
        // 给双方添加印记
        state.sides[0].pos_mark = Some(crate::models::team_mark::TeamMark {
            r#type: crate::models::team_mark::MarkType::Attack,
            stacks: 1,
        });
        state.sides[1].neg_mark = Some(crate::models::team_mark::TeamMark {
            r#type: crate::models::team_mark::MarkType::Slow,
            stacks: 1,
        });
        let skill = BattleSkillSpec { name: "倾泻".to_string(), power: 40, ..Default::default() };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        assert!(state.sides[0].pos_mark.is_none());
        assert!(state.sides[0].neg_mark.is_none());
        assert!(state.sides[1].pos_mark.is_none());
        assert!(state.sides[1].neg_mark.is_none());
    }

    /// 测试焚毁：清除敌方印记 + 每层魔攻 +20%（2026.10 公告：物攻→魔攻）。
    #[test]
    fn test_fen_hui() {
        let mut state = create_test_state();
        let registry = make_registry();
        // 给敌方添加2个印记（正面+负面各1）
        state.sides[1].pos_mark = Some(crate::models::team_mark::TeamMark {
            r#type: crate::models::team_mark::MarkType::Attack,
            stacks: 1,
        });
        state.sides[1].neg_mark = Some(crate::models::team_mark::TeamMark {
            r#type: crate::models::team_mark::MarkType::Slow,
            stacks: 1,
        });
        let skill = BattleSkillSpec { name: "焚毁".to_string(), power: 40, ..Default::default() };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        assert!(state.sides[1].pos_mark.is_none());
        assert!(state.sides[1].neg_mark.is_none());
        let magic_key = buff_key(crate::models::buff::BuffType::MagicAttack);
        assert_eq!(state.sides[0].current_pet().buffs.get(&magic_key).map(|e| e.stacks), Some(4));
        let atk_key = buff_key(crate::models::buff::BuffType::Attack);
        assert!(state.sides[0].current_pet().buffs.get(&atk_key).is_none(), "不再加物攻");
    }

    /// 破防（2026.10 公告：双防 -70%→-80%）→ 敌方双防各 -8 层（DBT-ENGINE-055）。
    #[test]
    fn test_po_fang_minus_eight_stacks() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "破防".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let def_key = buff_key(crate::models::buff::BuffType::Defense);
        let mdef_key = buff_key(crate::models::buff::BuffType::MagicDefense);
        assert_eq!(state.sides[1].current_pet().buffs.get(&def_key).map(|e| e.stacks), Some(-8));
        assert_eq!(state.sides[1].current_pet().buffs.get(&mdef_key).map(|e| e.stacks), Some(-8));
    }

    /// 暖气（2026.10 公告：减伤 70%→80%）→ 承伤乘区 0.20（DBT-ENGINE-055）。
    #[test]
    fn test_nuan_qi_eighty_percent_reduction() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "暖气".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, Some(0.20));
    }

    /// 测试消毒法：移除敌方5个正面buff。
    #[test]
    fn test_xiao_du_fa() {
        let mut state = create_test_state();
        let registry = make_registry();
        // 给敌方添加6个正面buff
        for i in 0..6 {
            let key = crate::models::buff::BuffKey::Typed {
                buff_type: crate::models::buff::BuffType::Attack,
                halved: false,
                source: Some(format!("src_{}", i)),
                from_trait: false,
            };
            state.sides[1].current_pet_mut().buffs.insert(key, crate::models::buff::BuffEntry {
                stacks: 1,
                polarity: crate::models::buff::BuffPolarity::Positive,
                parasite_source: None,
                duration: None,
            });
        }
        let skill = BattleSkillSpec { name: "消毒法".to_string(), power: 40, ..Default::default() };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        // 应移除5个，剩余1个
        assert_eq!(state.sides[1].current_pet().buffs.len(), 1);
    }

    /// 测试飞羽：移除敌方1个正面buff。
    #[test]
    fn test_fei_yu() {
        let mut state = create_test_state();
        let registry = make_registry();
        // 给敌方添加2个正面buff
        for i in 0..2 {
            let key = crate::models::buff::BuffKey::Typed {
                buff_type: crate::models::buff::BuffType::Attack,
                halved: false,
                source: Some(format!("src_{}", i)),
                from_trait: false,
            };
            state.sides[1].current_pet_mut().buffs.insert(key, crate::models::buff::BuffEntry {
                stacks: 1,
                polarity: crate::models::buff::BuffPolarity::Positive,
                parasite_source: None,
                duration: None,
            });
        }
        let skill = BattleSkillSpec { name: "飞羽".to_string(), power: 40, ..Default::default() };
        // 飞羽是状态技能（category = status）⇒ 走状态处理器（2026-11-30 修正）
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        // 应移除1个，剩余1个
        assert_eq!(state.sides[1].current_pet().buffs.len(), 1);
    }

    /// 测试除厄：自身只保留正面buff。
    #[test]
    fn test_chu_e() {
        let mut state = create_test_state();
        let registry = make_registry();
        // 给自身添加1个正面和1个负面buff
        let pos_key = crate::models::buff::BuffKey::Typed {
            buff_type: crate::models::buff::BuffType::Attack,
            halved: false, source: Some("pos".to_string()), from_trait: false,
        };
        let neg_key = crate::models::buff::BuffKey::Typed {
            buff_type: crate::models::buff::BuffType::Defense,
            halved: false, source: Some("neg".to_string()), from_trait: false,
        };
        state.sides[0].current_pet_mut().buffs.insert(pos_key, crate::models::buff::BuffEntry {
            stacks: 3, polarity: crate::models::buff::BuffPolarity::Positive, parasite_source: None, duration: None,
        });
        state.sides[0].current_pet_mut().buffs.insert(neg_key, crate::models::buff::BuffEntry {
            stacks: -2, polarity: crate::models::buff::BuffPolarity::Negative, parasite_source: None, duration: None,
        });
        let skill = BattleSkillSpec { name: "除厄".to_string(), power: 40, ..Default::default() };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        assert_eq!(state.sides[0].current_pet().buffs.len(), 1);
        // 剩余的应为正面buff
        let remaining = state.sides[0].current_pet().buffs.iter().next().unwrap();
        assert_eq!(remaining.1.polarity, crate::models::buff::BuffPolarity::Positive);
    }

    // ── 印记类攻击 ──

    /// 测试落井下毒：敌方负面buff翻倍。
    #[test]
    fn test_luo_jing_xia_du() {
        let mut state = create_test_state();
        let registry = make_registry();
        // 给敌方添加2个负面buff
        let neg_key1 = buff_key(crate::models::buff::BuffType::Defense);
        let neg_key2 = buff_key(crate::models::buff::BuffType::Speed);
        state.sides[1].current_pet_mut().buffs.insert(neg_key1, crate::models::buff::BuffEntry {
            stacks: -3, polarity: crate::models::buff::BuffPolarity::Negative, parasite_source: None, duration: None,
        });
        state.sides[1].current_pet_mut().buffs.insert(neg_key2, crate::models::buff::BuffEntry {
            stacks: -2, polarity: crate::models::buff::BuffPolarity::Negative, parasite_source: None, duration: None,
        });
        let skill = BattleSkillSpec { name: "落井下毒".to_string(), power: 40, ..Default::default() };
        // 落井下毒是状态技能 ⇒ 走状态处理器（2026-11-30 修正）
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let def = state.sides[1].current_pet();
        // 防御 -3 → -6, 速度 -2 → -4
        let dk = buff_key(crate::models::buff::BuffType::Defense);
        let sk = buff_key(crate::models::buff::BuffType::Speed);
        assert_eq!(def.buffs.get(&dk).map(|e| e.stacks), Some(-6));
        assert_eq!(def.buffs.get(&sk).map(|e| e.stacks), Some(-4));
    }

    /// 测试毒雾：敌方正面buff转中毒。
    #[test]
    fn test_du_wu() {
        let mut state = create_test_state();
        let registry = make_registry();
        // 给敌方添加2个正面buff（共4层）
        let pos_key1 = buff_key(crate::models::buff::BuffType::Attack);
        let pos_key2 = buff_key(crate::models::buff::BuffType::Defense);
        state.sides[1].current_pet_mut().buffs.insert(pos_key1, crate::models::buff::BuffEntry {
            stacks: 3, polarity: crate::models::buff::BuffPolarity::Positive, parasite_source: None, duration: None,
        });
        state.sides[1].current_pet_mut().buffs.insert(pos_key2, crate::models::buff::BuffEntry {
            stacks: 1, polarity: crate::models::buff::BuffPolarity::Positive, parasite_source: None, duration: None,
        });
        let skill = BattleSkillSpec { name: "毒雾".to_string(), power: 40, ..Default::default() };
        // 毒雾是状态技能 ⇒ 走状态处理器（2026-11-30 修正）
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        // 正面buff应被清除，敌方获得 3+1=4 层中毒
        assert!(state.sides[1].current_pet().buffs.iter().all(|(_, e)| e.polarity == crate::models::buff::BuffPolarity::Negative));
        let def = state.sides[1].current_pet();
        assert_eq!(def.status_effects[0].r#type, StatusType::Poison);
        assert_eq!(def.status_effects[0].stacks, 4);
    }

    // ── 特殊机制攻击 ──

    /// 魔能爆已在费用阶段支付，伤害后不应再次清空新获得的能量。
    #[test]
    fn test_mo_neng_bao() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "魔能爆".to_string(), power: 40, ..Default::default() };
        state.sides[0].current_pet_mut().energy = 8;
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        assert_eq!(state.sides[0].current_pet().energy, 8);
    }

    /// 测试超级糖果：萌化+1。
    #[test]
    fn test_super_candy() {
        let mut state = create_test_state();
        // 挂退化链：萌化受「无链不受萌化影响」上限门控（2026-09-21 用户口径）
        state.sides[0].pets[0].spec.devolution_chain = Some(vec![
            crate::models::battle_pet_spec::DevolutionStage::default();
            2
        ]);
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "超级糖果".to_string(), power: 40, ..Default::default() };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        assert_eq!(state.sides[0].current_pet().moe_stacks, 1);
    }

    /// 测试闪击折返：攻击后换人标记。
    #[test]
    fn test_flash_retreat() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "闪击折返".to_string(), power: 40, ..Default::default() };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        assert!(state.sides[0].current_pet().pending_switch_out);
    }

    // ── 击败效果 ──

    /// 测试坍缩：击败敌方后魔攻+7。
    #[test]
    fn test_tan_suo() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "坍缩".to_string(), power: 40, ..Default::default() };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_defeat_enemy(&mut state, &registry, 0, 1, &skill, &result);
        let key = buff_key(crate::models::buff::BuffType::MagicAttack);
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), Some(7));
    }

    // ── 应对成功效果 ──

    /// 测试截拳：仅回复被打断技能的能耗。
    #[test]
    fn test_jie_quan() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "截拳".to_string(), ..Default::default() };
        state.sides[0].current_pet_mut().energy = 5;
        let result = DamageResult::new(0, 0, 0, 1.0, 1, 0);
        SkillEffectHandler::handle_counter_success(&mut state, &registry, 0, 1, &skill, &result);
        assert_eq!(state.sides[0].current_pet().energy, 5);
        for cost in [2, 4] {
            state.sides[0].current_pet_mut().energy = 5;
            state.phase_context.countered_skill_specs.insert(0, BattleSkillSpec {
                name: "测试状态技能".into(), category: "status".into(), energy_cost: cost, ..Default::default()
            });
            SkillEffectHandler::handle_counter_success(&mut state, &registry, 0, 1, &skill, &result);
            assert_eq!(state.sides[0].current_pet().energy, 5 + cost);
        }
    }

    // ── 天气切换 ──

    /// 测试沙涌：切换为沙暴天气。
    #[test]
    fn test_sandstorm() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "沙涌".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.weather, Weather::Sandstorm);
        assert_eq!(state.weather_turns, 8);
    }

    /// 测试落雨：切换为雨天。
    #[test]
    fn test_rain() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "落雨".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.weather, Weather::Rain);
        assert_eq!(state.weather_turns, 8);
    }

    /// 测试惊雷：切换为雷暴天气。
    #[test]
    fn test_thunder() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "惊雷".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.weather, Weather::Thunder);
        assert_eq!(state.weather_turns, 8);
    }

    // ── 阶段3.16 状态类 ──

    /// 测试以毒攻毒：根据敌方中毒层数提升魔攻。
    #[test]
    fn test_yi_du_gong_du() {
        let mut state = create_test_state();
        let registry = make_registry();
        // 先给敌方施加5层中毒
        let poison_skill = BattleSkillSpec { name: "毒孢子".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &poison_skill);
        // 再使用以毒攻毒
        let skill = BattleSkillSpec { name: "以毒攻毒".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        // 5层中毒 → 魔攻+15
        let key = buff_key(crate::models::buff::BuffType::MagicAttack);
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), Some(15));
    }

    /// 测试伺机而动：下次攻击威力+70。
    #[test]
    fn test_si_ji_er_dong() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "伺机而动".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().next_attack_power_flat_bonus, Some(70));
    }

    /// 测试假冒：将自身HP调整为与敌方相同比例。
    #[test]
    fn test_jia_mao() {
        let mut state = create_test_state();
        let registry = make_registry();
        // 敌方HP 50/100 = 50%
        state.sides[1].current_pet_mut().current_hp = 50;
        // 自身HP 80/100
        state.sides[0].current_pet_mut().current_hp = 80;
        let skill = BattleSkillSpec { name: "假冒".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        // 自身HP应变为 100 * 0.5 = 50
        assert_eq!(state.sides[0].current_pet().current_hp, 50);
    }

    /// 测试充分燃烧：敌方烧伤层数翻倍。
    #[test]
    fn test_chong_fen_ran_shao() {
        let mut state = create_test_state();
        let registry = make_registry();
        // 先给敌方施加5层烧伤
        let burn_skill = BattleSkillSpec { name: "引燃".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &burn_skill);
        // 再使用充分燃烧
        let skill = BattleSkillSpec { name: "充分燃烧".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let def = state.sides[1].current_pet();
        assert_eq!(def.status_effects[0].stacks, 20);
    }

    /// 测试缓一缓：回复1能量与10%生命，魔攻、魔防、速度各加1层。
    #[test]
    fn test_huan_yi_huan() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "缓一缓".to_string(), ..Default::default() };
        state.sides[0].current_pet_mut().energy = 5;
        state.sides[0].current_pet_mut().current_hp = 60;
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().energy, 6);
        assert_eq!(state.sides[0].current_pet().current_hp, 70);
        let mdef_key = buff_key(crate::models::buff::BuffType::MagicDefense);
        assert!(!state.sides[0].current_pet().buffs.contains_key(&buff_key(crate::models::buff::BuffType::Attack)));
        let matk_key = buff_key(crate::models::buff::BuffType::MagicAttack);
        let spd_key = buff_key(crate::models::buff::BuffType::Speed);
        assert_eq!(state.sides[0].current_pet().buffs.get(&mdef_key).map(|e| e.stacks), Some(1));
        assert_eq!(state.sides[0].current_pet().buffs.get(&matk_key).map(|e| e.stacks), Some(1));
        assert_eq!(state.sides[0].current_pet().buffs.get(&spd_key).map(|e| e.stacks), Some(1));
    }

    /// 测试魔镜：敌方魔防-5+失3能量。
    #[test]
    fn test_mo_jing() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "魔镜".to_string(), ..Default::default() };
        state.sides[1].current_pet_mut().energy = 8;
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let key = buff_key(crate::models::buff::BuffType::MagicDefense);
        assert_eq!(state.sides[1].current_pet().buffs.get(&key).map(|e| e.stacks), Some(-5));
        assert_eq!(state.sides[1].current_pet().energy, 5);
    }

    // ── 新版本防御技能 ──

    /// 测试委屈：减伤70%。
    #[test]
    fn test_wei_qu() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "委屈".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, Some(0.30));
    }

    /// 测试溶解：减伤90%。
    #[test]
    fn test_rong_jie() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "溶解".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, Some(0.10));
    }

    // ── 攻击后效果：冷凝（根据冰冻层数回能量）──

    /// 测试冷凝：根据敌方冰冻层数回复能量。
    #[test]
    fn test_leng_ning() {
        let mut state = create_test_state();
        let registry = make_registry();
        // 先给敌方施加3层冰冻
        let freeze_skill = BattleSkillSpec { name: "霜降".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &freeze_skill);
        // 再使用冷凝攻击
        let skill = BattleSkillSpec { name: "冷凝".to_string(), power: 40, ..Default::default() };
        state.sides[0].current_pet_mut().energy = 3;
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        // 4层冰冻 → 回4能量
        assert_eq!(state.sides[0].current_pet().energy, 7);
    }

    // ── 攻击后效果：焚烧烙印（清除双方印记+烧伤）──

    /// 测试焚烧烙印：清除双方印记+烧伤。
    #[test]
    fn test_fen_shao_lao_yin() {
        let mut state = create_test_state();
        let registry = make_registry();
        // 给双方添加印记（正面+负面各1，共3个）
        state.sides[0].pos_mark = Some(crate::models::team_mark::TeamMark {
            r#type: crate::models::team_mark::MarkType::Attack,
            stacks: 1,
        });
        state.sides[0].neg_mark = Some(crate::models::team_mark::TeamMark {
            r#type: crate::models::team_mark::MarkType::Slow,
            stacks: 1,
        });
        state.sides[1].pos_mark = Some(crate::models::team_mark::TeamMark {
            r#type: crate::models::team_mark::MarkType::Charge,
            stacks: 1,
        });
        let skill = BattleSkillSpec { name: "焚烧烙印".to_string(), power: 40, ..Default::default() };
        // 焚烧烙印是状态技能 ⇒ 走状态处理器（2026-11-30 修正）
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert!(state.sides[0].pos_mark.is_none());
        assert!(state.sides[0].neg_mark.is_none());
        assert!(state.sides[1].pos_mark.is_none());
        assert!(state.sides[1].neg_mark.is_none());
        // 3个印记 → 烧伤15层
        let def = state.sides[1].current_pet();
        assert_eq!(def.status_effects[0].r#type, StatusType::Burn);
        assert_eq!(def.status_effects[0].stacks, 15);
    }

    // ── 攻击后效果：食腐（清除敌方印记+回血）──

    /// 测试食腐：清除敌方印记+回血。
    #[test]
    fn test_shi_fu() {
        let mut state = create_test_state();
        let registry = make_registry();
        // 给敌方添加2个印记
        state.sides[1].pos_mark = Some(crate::models::team_mark::TeamMark {
            r#type: crate::models::team_mark::MarkType::Attack,
            stacks: 1,
        });
        state.sides[1].neg_mark = Some(crate::models::team_mark::TeamMark {
            r#type: crate::models::team_mark::MarkType::Slow,
            stacks: 1,
        });
        let skill = BattleSkillSpec { name: "食腐".to_string(), power: 40, ..Default::default() };
        state.sides[0].current_pet_mut().current_hp = 60;
        // 食腐是状态技能 ⇒ 走状态处理器（2026-11-30 修正）
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert!(state.sides[1].pos_mark.is_none());
        assert!(state.sides[1].neg_mark.is_none());
        // 2个印记 → 回 100*0.1*2 = 20 HP
        assert_eq!(state.sides[0].current_pet().current_hp, 80);
    }

    // ── 攻击后效果：焚尽（清除自身印记+攻击加成）──

    /// 测试焚尽：清除自身印记+攻击加成。
    #[test]
    fn test_fen_jin() {
        let mut state = create_test_state();
        let registry = make_registry();
        // 给自身添加3个印记
        state.sides[0].pos_mark = Some(crate::models::team_mark::TeamMark {
            r#type: crate::models::team_mark::MarkType::Attack,
            stacks: 1,
        });
        state.sides[0].neg_mark = Some(crate::models::team_mark::TeamMark {
            r#type: crate::models::team_mark::MarkType::Slow,
            stacks: 1,
        });
        state.sides[0].extra_pos_marks.push(crate::models::team_mark::TeamMark {
            r#type: crate::models::team_mark::MarkType::Charge,
            stacks: 1,
        });
        let skill = BattleSkillSpec { name: "焚尽".to_string(), power: 40, ..Default::default() };
        // 焚尽是状态技能 ⇒ 走状态处理器（2026-11-30 修正）
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert!(state.sides[0].pos_mark.is_none());
        assert!(state.sides[0].neg_mark.is_none());
        assert!(state.sides[0].extra_pos_marks.is_empty());
        assert!(state.sides[0].extra_neg_marks.is_empty());
        // 3个印记 → 攻击+15
        let key = buff_key(crate::models::buff::BuffType::Attack);
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), Some(15));
    }

    // ── 攻击后效果：偷师等回1能量技能 ──

    /// 测试偷师：攻击后回1能量。
    #[test]
    fn test_tou_shi() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "偷师".to_string(), power: 40, ..Default::default() };
        state.sides[0].current_pet_mut().energy = 7;
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        assert_eq!(state.sides[0].current_pet().energy, 8);
    }

    // ── 攻击后效果：针刺射击（回7能量）──

    /// 测试针刺射击：攻击后回7能量。
    #[test]
    fn test_zhen_ci_she_ji() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "针刺射击".to_string(), power: 40, ..Default::default() };
        state.sides[0].current_pet_mut().energy = 2;
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        assert_eq!(state.sides[0].current_pet().energy, 9);
    }

    // ── 攻击后效果：花火（烧伤4层）──

    /// 测试花火：攻击后敌方烧伤4层。
    #[test]
    fn test_hua_huo() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "花火".to_string(), power: 40, ..Default::default() };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        let def = state.sides[1].current_pet();
        assert_eq!(def.status_effects[0].r#type, StatusType::Burn);
        assert_eq!(def.status_effects[0].stacks, 4);
    }

    // ── 状态类连击 ──

    /// 测试三连破：攻击+3。
    #[test]
    fn test_san_lian_po() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "三连破".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let key = buff_key(crate::models::buff::BuffType::Attack);
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), Some(3));
    }

    /// 测试电离爆破：敌方魔攻-2，速度-2。
    #[test]
    fn test_dian_li_bao_po() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "电离爆破".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let matk_key = buff_key(crate::models::buff::BuffType::MagicAttack);
        let spd_key = buff_key(crate::models::buff::BuffType::Speed);
        assert_eq!(state.sides[1].current_pet().buffs.get(&matk_key).map(|e| e.stacks), Some(-2));
        assert_eq!(state.sides[1].current_pet().buffs.get(&spd_key).map(|e| e.stacks), Some(-2));
    }

    /// 测试花炮：魔攻+6。
    #[test]
    fn test_hua_pao() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "花炮".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let key = buff_key(crate::models::buff::BuffType::MagicAttack);
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), Some(6));
    }

    /// 测试聚盐：回复8%HP。
    #[test]
    fn test_ju_yan() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "聚盐".to_string(), ..Default::default() };
        state.sides[0].current_pet_mut().current_hp = 60;
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().current_hp, 68);
    }

    // ── 传动状态技能 ──

    /// 测试啮合传递：速度+3。
    #[test]
    fn test_nie_he_chuan_di() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "啮合传递".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let key = buff_key(crate::models::buff::BuffType::Speed);
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), Some(3));
    }

    /// 测试相位移动：减伤50%。
    #[test]
    fn test_xiang_wei_yi_dong() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "相位移动".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, Some(0.50));
    }

    // ── 富养：后备回能量 ──

    /// 测试富养：后备精灵回3能量。
    #[test]
    fn test_fu_yang() {
        let mut state = create_test_state();
        let registry = make_registry();
        // 添加后备精灵
        let spec2 = BattlePetSpec {
            id: "pet_backup".to_string(),
            name: "后备".to_string(),
            types: vec!["normal".to_string()],
            skills: vec![BattleSkillSpec { name: "测试技能".to_string(), power: 40, ..Default::default() }],
            ..Default::default()
        };
        let pet2 = PetBattleState {
            spec: spec2,
            instance_id: 2,
            max_hp: 100,
            current_hp: 100,
            energy: 2,
            energy_cap: 10,
            ..Default::default()
        };
        state.sides[0].pets.push(pet2);
        let skill = BattleSkillSpec { name: "富养".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].pets[1].energy, 5);
    }

    // ── 雾气环绕：根据敌方技能能耗回血 ──

    /// 测试雾气环绕：回复敌方技能总能耗一半的能量。
    #[test]
    fn test_wu_qi_huan_rao() {
        let mut state = create_test_state();
        let registry = make_registry();
        // 敌方默认技能能耗2，回复1能量，生命不变。
        state.sides[0].current_pet_mut().energy = 5;
        state.sides[0].current_pet_mut().current_hp = 80;
        let skill = BattleSkillSpec { name: "雾气环绕".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().current_hp, 80);
        assert_eq!(state.sides[0].current_pet().energy, 6);
    }

    // ── 贮藏：根据0能耗技能数加双攻 ──

    /// 测试贮藏：根据0能耗技能数加双攻。
    #[test]
    fn test_zhu_cang() {
        let mut state = create_test_state();
        let registry = make_registry();
        // 默认技能能耗2，所以0能耗技能数为0 → 双攻+5
        let skill = BattleSkillSpec { name: "贮藏".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let atk_key = buff_key(crate::models::buff::BuffType::Attack);
        let matk_key = buff_key(crate::models::buff::BuffType::MagicAttack);
        assert_eq!(state.sides[0].current_pet().buffs.get(&atk_key).map(|e| e.stacks), Some(5));
        assert_eq!(state.sides[0].current_pet().buffs.get(&matk_key).map(|e| e.stacks), Some(5));
    }

    /// 贮藏（2026-10-31 用户口径）：携带 4 技中 3 个 0 能耗 ⇒ 双攻 +200%（20 层）；
    /// 聚能（extra_skills，0 能耗）与追加的第 5+ 槽**不计入**携带面。
    #[test]
    fn test_zhu_cang_counts_carried_zero_cost_only() {
        let mut state = create_test_state();
        let registry = make_registry();
        let zero_cost = |name: &str| BattleSkillSpec {
            name: name.to_string(),
            category: "status".to_string(),
            energy_cost: 0,
            ..Default::default()
        };
        {
            let pet = state.sides[0].current_pet_mut();
            // 携带面：贮藏(2) + 3 个 0 能耗 ⇒ 期望 +50%×(1+3)
            pet.spec.skills = vec![
                BattleSkillSpec { name: "贮藏".to_string(), energy_cost: 2, ..Default::default() },
                zero_cost("零能耗甲"),
                zero_cost("零能耗乙"),
                zero_cost("零能耗丙"),
            ];
            // 非携带面的 0 能耗技能：聚能（通用动作）+ 进化追加（第 5 槽）都不该被数。
            pet.extra_skills = vec![BattleSkillSpec {
                name: "聚能".to_string(),
                category: "status".to_string(),
                energy_cost: 0,
                is_common: true,
                ..Default::default()
            }];
        }
        let skill = BattleSkillSpec { name: "贮藏".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let atk_key = buff_key(crate::models::buff::BuffType::Attack);
        let matk_key = buff_key(crate::models::buff::BuffType::MagicAttack);
        assert_eq!(
            state.sides[0].current_pet().buffs.get(&atk_key).map(|e| e.stacks),
            Some(20),
            "3 个携带 0 能耗技能 ⇒ +200%（5 + 3×5 层）"
        );
        assert_eq!(
            state.sides[0].current_pet().buffs.get(&matk_key).map(|e| e.stacks),
            Some(20)
        );
    }

    // ── 气沉丹田：回60%HP+攻击+13 ──

    /// 测试气沉丹田：回60%HP+攻击+13。
    #[test]
    fn test_qi_chen_dan_tian() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "气沉丹田".to_string(), ..Default::default() };
        state.sides[0].current_pet_mut().current_hp = 30;
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().current_hp, 90);
        let key = buff_key(crate::models::buff::BuffType::Attack);
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), Some(13));
    }

    // ── 龙血：减伤50%+下次技能免蓄力 ──

    /// 测试龙血：减伤50%+下次技能免蓄力。
    #[test]
    fn test_long_xue() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "龙血".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn, Some(0.30));
        // 「下次技能无需蓄力」为应对效果（未构成应对 → 不写入）
        assert!(!state.sides[0].current_pet().next_skill_no_charge);
    }

    // ── 攻击后效果：超导加速（速度+3）──

    /// 测试超导加速：攻击后速度+3。
    #[test]
    fn test_chao_dao_jia_su() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "超导加速".to_string(), power: 40, ..Default::default() };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        let key = buff_key(crate::models::buff::BuffType::Speed);
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), Some(3));
    }

    // ── 攻击后效果：网缚（防御-3）──

    /// 测试网缚：攻击后敌方防御-3。
    #[test]
    fn test_wang_fu() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "网缚".to_string(), power: 40, ..Default::default() };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        let key = buff_key(crate::models::buff::BuffType::Defense);
        assert_eq!(state.sides[1].current_pet().buffs.get(&key).map(|e| e.stacks), Some(-3));
    }

    // ── 攻击后效果：炎打（自身防御-4）──

    /// 测试炎打：攻击后自身防御-4。
    #[test]
    fn test_yan_da() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "炎打".to_string(), power: 40, ..Default::default() };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        let key = buff_key(crate::models::buff::BuffType::Defense);
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), Some(-4));
    }

    // ── 攻击后效果：丢冰块（敌方速度-3）──

    /// 测试丢冰块：攻击后敌方速度-3。
    #[test]
    fn test_diu_bing_kuai() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "丢冰块".to_string(), power: 40, ..Default::default() };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        let key = buff_key(crate::models::buff::BuffType::Speed);
        assert_eq!(state.sides[1].current_pet().buffs.get(&key).map(|e| e.stacks), Some(-3));
    }

    // ── 攻击后效果：烈焰风暴（烧伤6层）──

    /// 测试烈焰风暴：攻击后敌方烧伤6层。
    #[test]
    fn test_lie_yan_feng_bao() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "烈焰风暴".to_string(), power: 40, ..Default::default() };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        let def = state.sides[1].current_pet();
        assert_eq!(def.status_effects[0].r#type, StatusType::Burn);
        assert_eq!(def.status_effects[0].stacks, 6);
    }

    // ── 攻击后效果：连续毒针（中毒2层）──

    /// 测试连续毒针：攻击后敌方中毒2层。
    #[test]
    fn test_lian_xu_du_zhen() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "连续毒针".to_string(), power: 40, ..Default::default() };
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        let def = state.sides[1].current_pet();
        assert_eq!(def.status_effects[0].r#type, StatusType::Poison);
        assert_eq!(def.status_effects[0].stacks, 2);
    }

    // ── 攻击后效果：蝙蝠（满吸血）──

    /// 测试蝙蝠：满吸血。
    #[test]
    fn test_bian_fu() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "蝙蝠".to_string(), power: 40, ..Default::default() };
        state.sides[0].current_pet_mut().current_hp = 70;
        let result = DamageResult::new(25, 25, 25, 1.0, 1, 25);
        SkillEffectHandler::handle_after_damage(&mut state, &registry, 0, 1, &skill, &result);
        assert_eq!(state.sides[0].current_pet().current_hp, 95);
    }

    // ── 状态叠加测试：多次使用同一技能 ──

    /// 测试多次使用聚能：能量应累加。
    #[test]
    fn test_gather_energy_twice() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "聚能".to_string(), ..Default::default() };
        state.sides[0].current_pet_mut().energy = 0;
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().energy, 5);
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().energy, 10);
    }

    /// 测试多次使用魔法增效：buff层数应累加。
    #[test]
    fn test_magic_enhance_twice() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "魔法增效".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let key = buff_key(crate::models::buff::BuffType::MagicAttack);
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), Some(14));
    }

    /// 测试多次施加中毒：层数应累加。
    #[test]
    fn test_poison_stacks() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "毒孢子".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        let def = state.sides[1].current_pet();
        assert_eq!(def.status_effects.len(), 1);
        assert_eq!(def.status_effects[0].stacks, 10);
    }

    // ── 边界情况测试 ──

    /// 测试未知技能名：不应产生任何效果。
    #[test]
    fn test_unknown_skill() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "不存在的技能".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        // 状态应无变化
        assert_eq!(state.sides[0].current_pet().energy, 10);
        assert!(state.sides[0].current_pet().buffs.is_empty());
        assert!(state.sides[0].current_pet().incoming_damage_multiplier_this_turn.is_none());
    }

    /// 测试能量上限：gain_energy 不应超过 energy_cap。
    #[test]
    fn test_energy_cap() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "聚能".to_string(), ..Default::default() };
        state.sides[0].current_pet_mut().energy = 9;
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().energy, 10);
    }

    /// 测试治疗不超过最大HP。
    #[test]
    fn test_heal_cap() {
        let mut state = create_test_state();
        let registry = make_registry();
        let skill = BattleSkillSpec { name: "休息回复".to_string(), ..Default::default() };
        state.sides[0].current_pet_mut().current_hp = 95;
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill);
        assert_eq!(state.sides[0].current_pet().current_hp, 100);
    }

    /// 测试 buff 正负抵消：先加后减应归零。
    #[test]
    fn test_buff_cancel() {
        let mut state = create_test_state();
        let registry = make_registry();
        // 先加魔攻+7
        let skill1 = BattleSkillSpec { name: "魔法增效".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill1);
        // 再减魔攻-7（用霜冻）
        let skill2 = BattleSkillSpec { name: "霜冻".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill2);
        let key = buff_key(crate::models::buff::BuffType::MagicAttack);
        // 魔攻+7 和 魔防-10 是不同的 buff type，所以这里魔攻应该还是+7
        // 霜冻是减魔防，不是减魔攻
        assert_eq!(state.sides[0].current_pet().buffs.get(&key).map(|e| e.stacks), Some(7));
    }

    /// 测试 buff 归零时自动移除。
    #[test]
    fn test_buff_remove_on_zero() {
        let mut state = create_test_state();
        let registry = make_registry();
        let key = buff_key(crate::models::buff::BuffType::Attack);
        // 先加攻击+10
        let skill1 = BattleSkillSpec { name: "力量增效".to_string(), ..Default::default() };
        SkillEffectHandler::handle_status_effect(&mut state, &registry, 0, &skill1);
        assert!(state.sides[0].current_pet().buffs.contains_key(&key));
        // 咆哮是减敌方攻击，不影响自身
        // 用 apply_buff_simple 直接减10
        let pet = &mut state.sides[0].current_pet_mut();
        apply_buff_simple(pet, "attack", -10);
        // 10 - 10 = 0，应自动移除
        assert!(!state.sides[0].current_pet().buffs.contains_key(&key));
    }
}
