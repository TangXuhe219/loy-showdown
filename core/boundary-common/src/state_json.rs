// 战斗状态视图 JSON（state_to_json）——ADR-078 P0 单源化（超集双发）
//
// 历史：ffi 与 wasm 各自手写 `BattleState → serde_json::Value` 视图（wasm 侧注释
// 自述「与 ffi 同源」靠人工同步），输出契约已实质分叉——2026-10-02 键集差集实测：
// ffi 独有 24 键（stat_buffs 三表合并形态 / pending_switch 挂起动作面 / 预览修正面 /
// resonance_magic_name / 血脉门控面），wasm 独有 8 键（buffs/permanent_buffs/
// permanent_debuffs 三数组独立形态及条目形态键）。Android（Kotlin org.json 手写
// 解析）与 Web（TS battleCore.ts）对同一战斗状态消费不同结构，单侧新增字段即静默缺失。
//
// 本模块以**超集双发**单源化（ADR-078 §二 方案 A）：
// - 两端现行全部键逐一保留（含条目形态差异键），任一端既有消费方零破坏；
//   金标断言见 tests（键集并集 + 条目形态 + 同键不同型分键）。
// - 唯一「同键不同型」冲突 `skill_overrides`（ffi=数组 / wasm=Map）：**Map 保留
//   原键**（TS 消费方零改动），**数组改发 `skill_overrides_list`**（Kotlin 一处
//   optJSONArray 切换，DebugBattleViewModel）——P3 退役阶段统一后删旧键。
// - 优化随单源惠及两端（L1-015）：效果注册表每快照只构建一次（原 wasm 逐技能
//   重建）、cost 引擎每快照只构建一次（原 wasm 逐精灵构建）。
//
// ✅ 符合 L1-001~019，L2-001~018（Rust boundary-common / 纯逻辑层）

use battle_core::engine::battle_engine::BattleEngine;
use battle_core::engine::skill_phase_resolver::SkillPhaseResolver;
use battle_core::models::battle_state::BattleState;
use battle_core::models::snapshot::{
    buff_key_str, devotion_str, mark_to_json, polarity_str, stat_buff_display_text_with_rules,
    stat_buff_to_json_with_rules, status_type_str, weather_str,
};

/// 战斗状态 → 客户端视图 JSON（ffi / wasm 共用单点，超集双发）。
pub fn state_to_json(state: &BattleState) -> serde_json::Value {
    let engine = BattleEngine::new(None, None, crate::parse::type_multiplier);
    let source = state.sides.iter().flat_map(|side| side.pets.iter())
        .find_map(|pet| pet.parameter_source.as_ref());
    let engine = match source {
        Some(rules) => engine.with_rules(rules.clone()),
        None => engine,
    };
    state_to_json_with_engine(state, &engine)
}

/// Reuse the session engine so costs, granted choices and labels agree. Hosts
/// restoring a snapshot must bind its verified rules before projecting it.
pub fn state_to_json_with_engine(state: &BattleState, cost_engine: &BattleEngine) -> serde_json::Value {
    let rules = cost_engine.rules();
    let trait_hooks = cost_engine.ability_hooks.as_ref();
    let effect_registry = &cost_engine.skill_effect_registry;

    let side_json = |side_idx: usize| -> serde_json::Value {
        let side = &state.sides[side_idx];
        // 当前出战精灵 instance（被动标签仅对当前出战精灵有意义，bench 为 null）。
        let current_instance_id = side.current_pet().instance_id;
        let passive_label = trait_hooks.get_passive_bonus_label(state, side_idx);
        // 愿力冲击（决策期技能面，2026-10-31 用户报障「技能列表里没有愿力冲击」）：
        // 共鸣「愿力强化」+ 系别血脉 ⇒ 引擎本回合可以「技能＋共鸣」形态使用愿力冲击。
        // 它是**决策期授予**（`runtime_skills_for_side` 末位追加），不属于 `skills`
        // 携带面 ⇒ **不并入 skills 数组**（保持既有技能行数契约：4 携带 + 聚能 + 授予技），
        // 改由可选键 `wish_strike` 单独下发（缺省 = 不发键，旧消费方零影响）。
        // 可用态 = 共鸣次数未耗尽且不在冷却（与 `LegalActionGenerator` 的
        // `can_use_resonance` 同判据，L1-018 单一真相源）。
        let wish_strike = battle_core::engine::resonance_willpower_strike(state, side_idx);
        // 行动面索引（= `runtime_skills_for_side` 末位；ADR-313 D1）：客户端据此把
        // 伤害预览数组里的那一项对齐到「第 5 行」，**禁止客户端固定下标**——技能面
        // 整面回写（setCarriedSkills）后携带技条数会变，固定下标必然错位。
        let wish_index = battle_core::engine::resonance_wish_strike_index(state, side_idx);
        let wish_usable = side.resonance_uses_left > 0 && side.resonance_cooldown <= 0;
        let pets: Vec<serde_json::Value> = side
            .pets
            .iter()
            .map(|pet| {
                let spec = &pet.spec;
                let stats = &spec.stats;
                // **实战六维**（ADR-294 后续项 / CORR-BATTLE-055 同族：面板投影）：
                // 基础 stats 之外补一份「含特性条件加成 + buff 层数」的实际值。
                // 用户报障「针鼹特性加伤没有加在面板上」——引擎伤害链走的就是
                // `effective_stats(条件加成)`，面板此前只报 `spec.stats` 基础值。
                // 保留 `stats`（基础值）以兼容旧消费方，本字段为增量。
                let stats_effective = pet.effective_stats(&|stat| {
                    cost_engine
                        .ability_hooks
                        .get_conditional_stat_bonus(state, side_idx, stat)
                });
                // 状态效果条目：超集双发——`status_type`（FFI/server 方言，Kotlin 状态
                // 效果 chips）+ `type`（WASM 历史方言，TS 消费）；新增端请消费 status_type。
                let status_effects: Vec<serde_json::Value> = pet
                    .status_effects
                    .iter()
                    .map(|e| {
                        serde_json::json!({
                            "status_type": status_type_str(e.r#type),
                            "type": status_type_str(e.r#type),
                            "stacks": e.stacks,
                        })
                    })
                    .collect();
                // 增益减益合并形态（FFI/Kotlin 方言：`stat_buffs` 数组；wire 契约：
                // label/stacks/kind；buffs + 常驻 buff/debuff 三表合并，对齐
                // battle-server wire.rs to_pet）
                let stat_buffs: Vec<serde_json::Value> = pet
                    .buffs
                    .iter()
                    .chain(pet.permanent_buffs.iter())
                    .chain(pet.permanent_debuffs.iter())
                    .filter_map(|(k, e)| stat_buff_to_json_with_rules(k, e, rules))
                    .collect();
                // 增益减益三数组独立形态（WASM/TS 方言：会话W 2026-09-08 永久增益/减益
                // 单独导出，供互搏效果总览区分临时/永久标签；条目 = key/stacks/polarity/display）。
                let buff_entry = |(k, v): (&battle_core::models::buff::BuffKey,
                                             &battle_core::models::buff_entry::BuffEntry)| {
                    serde_json::json!({
                        "key": buff_key_str(k),
                        "stacks": v.stacks,
                        "polarity": polarity_str(v.polarity),
                        // 展示文本（「物攻+100%」等规范写法，2026-09-21 新增；
                        // 数值口径单一真相源在引擎，客户端禁止自行换算）
                        "display": stat_buff_display_text_with_rules(k, v, rules),
                    })
                };
                let buffs: Vec<serde_json::Value> =
                    pet.buffs.iter().map(|(k, v)| buff_entry((k, v))).collect();
                let permanent_buffs: Vec<serde_json::Value> = pet
                    .permanent_buffs
                    .iter()
                    .map(|(k, v)| buff_entry((k, v)))
                    .collect();
                let permanent_debuffs: Vec<serde_json::Value> = pet
                    .permanent_debuffs
                    .iter()
                    .map(|(k, v)| buff_entry((k, v)))
                    .collect();
                // 技能覆写 Map 形态（WASM/TS 方言：键 = 技能名，不过滤；供效果总览
                // 技能覆写标签 + LocalAiBattle 能耗星基准反推）。
                let skill_overrides: serde_json::Value = pet
                    .skill_overrides
                    .iter()
                    .map(|(k, v)| {
                        (
                            k.clone(),
                            serde_json::json!({
                                "cost_delta": v.cost_delta,
                                "power_delta": v.power_delta,
                                "power_multiplier": v.power_multiplier,
                                "hit_count_delta": v.hit_count_delta,
                                "counter_cost_delta": v.counter_cost_delta,
                                "timed_cost_delta": v.timed_cost_delta,
                                "duration": v.duration,
                            }),
                        )
                    })
                    .collect::<serde_json::Map<_, _>>()
                    .into();
                // 技能覆写数组形态（FFI/Kotlin 方言：P0-2 效果总览 9 源，仅非平凡覆写；
                // ADR-078 分键：原 `skill_overrides` 键归 Map 形态，Kotlin 消费点已切本键）。
                let skill_overrides_list: Vec<serde_json::Value> = pet
                    .skill_overrides
                    .iter()
                    .filter(|(_, o)| {
                        o.cost_delta != 0
                            || o.power_delta != 0
                            || o.hit_count_delta != 0
                            || o.power_multiplier != 1.0
                            || o.counter_cost_delta != 0
                            || o.timed_cost_delta != 0
                            || o.duration.is_some()
                    })
                    .map(|(name, o)| {
                        serde_json::json!({
                            "skill_name": name,
                            "cost_delta": o.cost_delta,
                            "power_delta": o.power_delta,
                            "power_multiplier": o.power_multiplier,
                            "hit_count_delta": o.hit_count_delta,
                            "counter_cost_delta": o.counter_cost_delta,
                            "timed_cost_delta": o.timed_cost_delta,
                            "duration": o.duration,
                        })
                    })
                    .collect();
                let trait_buffs: serde_json::Value = pet
                    .trait_buffs
                    .iter()
                    .map(|(k, v)| (k.clone(), serde_json::json!(v)))
                    .collect::<serde_json::Map<_, _>>()
                    .into();
                // 特性增益展示文本（特性名 → 「物攻+100%」等规范写法；未覆盖键缺省，
                // UI 回退原始「名称+层数」）。换算口径单一真相源在引擎（L1-018），
                // 与 Flutter TraitBuffsChip 的专注力/全神贯注百分比写法对齐。
                let trait_buff_labels: serde_json::Value = pet
                    .trait_buffs
                    .iter()
                    .filter_map(|(k, v)| {
                        battle_core::models::snapshot::trait_buff_display_text_with_rules(k, *v, rules)
                            .map(|label| (k.clone(), serde_json::json!(label)))
                    })
                    .collect::<serde_json::Map<_, _>>()
                    .into();
                // 技能列表导出 = runtime_skills()（携带技能 + 通用技能「聚能」+ 夺目等授予技能）：
                // 索引空间与引擎侧 resolve_skill_at / LegalActionGenerator 对齐
                // （携带技能 0..n，聚能 = n，授予技能 = n+1..）。
                let skills_json: Vec<serde_json::Value> = {
                    let mut list = pet.runtime_skills();
                    // 共鸣确认后运行时替换（P1-4/BC-7 状态面补齐）：愿力强化在 2.1 阶段
                    // 写入 pet.skill_replacements（槽位下标 → 替换技能），技能阶段经
                    // resolve_skill_at 消费；此处按槽位下标覆盖导出，让客户端确认共鸣后
                    // 直接从 state JSON 看到替换结果（如槽 0 变「愿力冲击」），无需二次推导。
                    if let Some(repl) = &pet.skill_replacements {
                        for (idx, r) in repl {
                            let i = *idx;
                            if i >= 0 && (i as usize) < list.len() {
                                list[i as usize] = r.clone();
                            }
                        }
                    }
                    // 有效能耗（权威单点预览，dry_run 无副作用）：仅当前出战精灵计算
                    // （场下精灵 buff/覆写已清，恒为基础能耗）
                    list.iter()
                        .enumerate()
                        .map(|(slot, s)| {
                            let effective_cost = if pet.instance_id == current_instance_id {
                                SkillPhaseResolver::preview_effective_energy_cost(
                                    state, cost_engine, side_idx, slot,
                                )
                            } else {
                                s.energy_cost
                            };
                            // ADR-294 AD-4/AD-5：UI 三态判定基准（灰显但可点 ⇒ 只提示不提交）。
                            // `usable` 与有效能耗同源，禁止客户端自行用基础 `energy_cost` 判。
                            let usable = pet.energy >= effective_cost;
                            // 本回合槽位变形来源（复写/取念/借用；null = 未变形）。
                            // 槽位替换（愿力等）优先于变形 ⇒ 有 replacement 时不标变形。
                            let morph_from = if pet
                                .skill_replacements
                                .as_ref()
                                .map(|r| r.contains_key(&(slot as i32)))
                                .unwrap_or(false)
                            {
                                None
                            } else {
                                pet.skill_morph_source(slot).map(|n| n.to_string())
                            };
                            // 明暗两级判定单源（ADR-371）：授予分支只对当前出战精灵查询
                            // （hooks 按 side 解析出战精灵特性），场下精灵仅固有。
                            let choice_pair = if pet.instance_id == current_instance_id {
                                crate::snapshot::skill_choice_pair(
                                    state, side_idx, s, effect_registry, trait_hooks,
                                )
                            } else {
                                crate::snapshot::skill_choice_pair(
                                    state,
                                    side_idx,
                                    s,
                                    effect_registry,
                                    &crate::snapshot::NoGrantHooks,
                                )
                            };
                            serde_json::json!({
                                "name": s.name,
                                "power": s.power,
                                "type": s.r#type,
                                "category": s.category,
                                "priority": s.priority,
                                "energy_cost": s.energy_cost,
                                "effective_cost": effective_cost,
                                "usable": usable,
                                "morph_from": morph_from,
                                // 通用技能标记（聚能等；ADR-313 D1：客户端据此把愿力冲击
                                // 插在「携带技之后、通用技之前」，禁止按技能名判定）。
                                "is_common": s.is_common,
                                // ADR-371：明暗两级判定（固有 + 特性授予）单源下发——
                                // 授予按 state 解析**当前出战精灵**特性，场下精灵只做固有
                                // （NoGrantHooks；换人后快照重算自动更新）。客户端弹明暗
                                // 面板的唯一判据 = `choices` 非空，禁止再按技能名静态判。
                                // `is_choice_skill` 语义升级为「固有或授予」（原子集）。
                                "choices": choice_pair.choices,
                                "light_description": choice_pair.light_description,
                                "dark_description": choice_pair.dark_description,
                                "is_choice_skill": !choice_pair.choices.is_empty(),
                            })
                        })
                        .collect()
                };
                let mut pet_json = serde_json::json!({
                    "instance_id": pet.instance_id,
                    "name": spec.name,
                    "types": spec.types,
                    "level": spec.level,
                    // ADR-338：战斗内有效等级（三通道合成值，钳 1..100；冥古龙降级
                    // 逐档下移，协议真值 level_truth 在场时= f91）与降级层数——
                    // 「level」保留静态语义（快照级），客户端显示真实等级读 battleLevel。
                    "battleLevel": pet.battle_level(),
                    "levelDownStacks": pet.level_down_stacks,
                    "trait_name": spec.trait_name,
                    "nature_name": spec.nature_name,
                    // ★ ADR-442：咕噜球类型（「契约的形状」速度项按球种取；none/缺省 = 未配置）。
                    // 前端速度线据此选档，禁止客户端另建球种规则表（L1-018）。
                    "ball_type": spec.ball_type.map(|b| b.key()),
                    "hp": pet.current_hp,
                    "max_hp": pet.max_hp,
                    "energy": pet.energy,
                    "energy_cap": pet.energy_cap,
                    "fainted": pet.fainted,
                    // 占位槽标记（首发面板预留的未定槽；Kotlin 据此显示「随机」而非空，
                    // 并对局中经 battle_upsert_side_pet 原位补成确定精灵后置 false）。
                    "is_placeholder": pet.is_placeholder,
                    // 六维（Kotlin 六维对比 / 观察区）——基础值（spec.stats）
                    "stats": {
                        "hp": stats.hp,
                        "attack": stats.attack,
                        "magic_attack": stats.magic_attack,
                        "defense": stats.defense,
                        "magic_defense": stats.magic_defense,
                        "speed": stats.speed,
                    },
                    // 实战六维（含特性条件加成 + buff/能力等级）：面板展示优先消费它
                    "stats_effective": {
                        "hp": stats_effective.hp,
                        "attack": stats_effective.attack,
                        "magic_attack": stats_effective.magic_attack,
                        "defense": stats_effective.defense,
                        "magic_defense": stats_effective.magic_defense,
                        "speed": stats_effective.speed,
                    },
                    "status_effects": status_effects,
                    "stat_buffs": stat_buffs,
                    "buffs": buffs,
                    "permanent_buffs": permanent_buffs,
                    "permanent_debuffs": permanent_debuffs,
                    "skill_overrides": skill_overrides,
                    "skill_overrides_list": skill_overrides_list,
                    "trait_buffs": trait_buffs,
                    // 特性增益展示文本（name → 「物攻+100%」；缺省键表示无规范写法）
                    "trait_buff_labels": trait_buff_labels,
                    "is_leader_transformed": pet.is_leader_transformed,
                    "is_evolution_transformed": pet.is_evolution_transformed,
                    "is_concealed": pet.is_concealed,
                    "is_disguised": pet.is_disguised,
                    "moe_stacks": pet.moe_stacks,
                    "priority_delta": pet.pending_priority_delta,
                    // 决策/状态展示字段（审计 P1 补齐，Kotlin/WASM 同名契约）
                    "skill_cooldowns": pet.skill_cooldowns,
                    // ADR-335（2026-11-10 新增）：当前号位顺序 = 槽位 → `spec.skills` 下标。
                    // 此前消费方只能另调号位面板接口（FFI `skillBoardJson` / wasm
                    // `battle_skill_board`）才拿得到；主状态直出后，凡需要「技能现在在第几号位」
                    // 的渲染不必再拉第二个接口。空 vec = 未初始化（按自然序理解）。
                    "skill_slot_order": pet.skill_slot_order,
                    "charging_skill_index": pet.charging_skill_index,
                    "switch_lock_turns": pet.switch_lock_turns,
                    "immune_statuses": pet
                        .immune_statuses
                        .iter()
                        .map(|s| status_type_str(*s))
                        .collect::<Vec<_>>(),
                    "stolen_trait_names": pet.stolen_trait_names,
                    "is_off_field": pet.is_off_field,
                    "photosynthesis_hot_turns": pet.photosynthesis_hot_turns,
                    "evolution_stage_index": pet.evolution_stage_index,
                    "max_evolution_stage_reached": pet.max_evolution_stage_reached,
                    "next_attack_power_multiplier": pet.next_attack_power_multiplier,
                    // 一次性修正（P0-2 效果总览 9 源：对齐 Flutter pet.nextSkillCostDelta /
                    // nextAttackCostDelta / nextAttackPowerFlatBonus，无则 null）
                    "next_skill_cost_delta": pet.next_skill_cost_delta,
                    "next_attack_cost_delta": pet.next_attack_cost_delta,
                    "next_attack_power_flat_bonus": pet.next_attack_power_flat_bonus,
                    // 命格（血脉技能门控 + 展示；Android 已按语义透传）
                    "bloodline_type": spec.bloodline_type,
                    "bloodline_element": spec.bloodline_element,
                    "skills": skills_json,
                    // ADR-263：**携带面名字**（不含授予技/聚能）——前端「面相等」校正判据用。
                    // 旧实现拿 `skills`（含授予技）比较 ⇒ 有授予技的宠恒判定「多出尾巴」，
                    // 会反复整面写 + 永久停发（本批必须同时暴露干净携带面）。
                    "carried_skill_names": pet
                        .carried_skills()
                        .iter()
                        .map(|s| s.name.clone())
                        .collect::<Vec<String>>(),
                    // ADR-263：技能面可信度（`carried` / `assumed`）——前端只做文案与
                    // 标注，**是否停发由引擎判定**（`session_advice` 硬闸）。
                    "skill_face_source": pet.skill_face_source.as_str(),
                    // P1-2（DebugBattle 特性行三态）：
                    // - trait_triggered_this_turn：本回合是否触发特性（引擎埋点 P1-2b 已镜像
                    //   22/24 处 hook 标记；burn_tick/on_after_damage_taken 只读查询型 hook 残留未标）；
                    // - trait_passive_label：当前出战精灵的被动数值标签。
                    "trait_triggered_this_turn": state
                        .pets_triggered_trait_this_turn
                        .contains(&pet.instance_id),
                    "trait_passive_label": if pet.instance_id == current_instance_id {
                        passive_label.clone()
                    } else {
                        None
                    },
                });
                // 愿力冲击可选字段（仅当前出战精灵；缺省不发键 ⇒ 既有行数契约不变）。
                // 形状：{index/name/power/type/category/energy_cost/usable}；usable=false 仍下发，
                // 供展示「本回合不可用（共鸣已用/冷却）」，避免整行时有时无的跳变。
                // 阵亡方不下发（引擎该方无任何合法动作，展示不得暗示可用）。
                // `index` = 行动面下标（ADR-313 D1，与伤害预览数组同索引空间）。
                if pet.instance_id == current_instance_id && !pet.fainted {
                    if let Some(wish) = wish_strike.as_ref() {
                        if let Some(obj) = pet_json.as_object_mut() {
                            obj.insert(
                                "wish_strike".to_string(),
                                serde_json::json!({
                                    "index": wish_index,
                                    "name": wish.name,
                                    "power": wish.power,
                                    "type": wish.r#type,
                                    "category": wish.category,
                                    "energy_cost": wish.energy_cost,
                                    "usable": wish_usable,
                                }),
                            );
                        }
                    }
                }
                pet_json
            })
            .collect();
        // 共鸣（剩余次数/冷却，Kotlin armed 判定）+ 印记 + 奉献
        // ADR-389：只输出 5 类语义键（历史 FlyCut/Swarm 别名已合并）；0 层不输出。
        let devotions: serde_json::Value = side
            .canonical_devotions()
            .into_iter()
            .filter(|(_, v)| *v > 0)
            .map(|(k, v)| (devotion_str(k).to_string(), serde_json::json!(v)))
            .collect::<serde_json::Map<_, _>>()
            .into();
        serde_json::json!({
            "player_name": side.player_name(),
            "lives": side.lives,
            "current_idx": side.current_idx,
            "resonance_uses_left": side.resonance_uses_left,
            "resonance_cooldown": side.resonance_cooldown,
            "resonance_magic_name": side.team_spec.resonance_magic.clone(),
            "pos_mark": side.pos_mark.as_ref().map(mark_to_json),
            "neg_mark": side.neg_mark.as_ref().map(mark_to_json),
            "extra_pos_marks": side.extra_pos_marks.iter().map(mark_to_json).collect::<Vec<_>>(),
            "extra_neg_marks": side.extra_neg_marks.iter().map(mark_to_json).collect::<Vec<_>>(),
            "devotions": devotions,
            "pets": pets,
        })
    };
    // 暂停-恢复：强制换人请求（choice 为 null = 暂停中，等待玩家选择）
    let pending_switch = state.pending_switch.as_ref().map(|ps| {
        serde_json::json!({
            // ADR-444 D3.2：仲裁元数据（协议 pending 与引擎 pending 区分/排序）。
            "id": ps.id,
            "created_turn": ps.created_turn,
            "created_phase": ps.created_phase,
            "side_idx": ps.side_idx,
            "alive_indices": ps.alive_indices,
            "is_faint": ps.is_faint,
            "choice": ps.choice,
            // 展示语义字段（审计 P1 补齐）：客户端区分紧急脱离/普通换人、
            // 完整入场语义、脱离参数与来源文案
            "is_emergency": ps.is_emergency,
            "trigger_full_entry": ps.trigger_full_entry,
            "skip_new_pet_to_end": ps.skip_new_pet_to_end,
            "clears_stun_eligibility": ps.clears_stun_eligibility,
            "source": ps.source,
        })
    });
    // 暂停-恢复：分支进化方向请求（choice 为 null = 暂停中）
    let pending_evolution_direction = state.pending_evolution_direction.as_ref().map(|pe| {
        serde_json::json!({
            "side_idx": pe.side_idx,
            "pet_id": pe.pet_id,
            "directions": pe.directions,
            "choice": pe.choice,
        })
    });
    // 暂停-恢复：夺目技能重选（Rust engine needs_skill_reselection，side 从
    // extra_skills 非空的当前出战精灵推断）。
    let pending_skill_reselect = if state.needs_skill_reselection {
        let side_idx = (0..2)
            .find(|&i| state.sides[i].current_pet().has_granted_extra_skills())
            .unwrap_or(0);
        let pet = &state.sides[side_idx].current_pet();
        let extra: Vec<String> = pet
            .granted_extra_skills()
            .iter()
            .map(|s| s.name.clone())
            .collect();
        serde_json::json!({
            "side_idx": side_idx,
            "pet_name": pet.spec.name,
            "extra_skills": extra,
        })
    } else {
        serde_json::Value::Null
    };
    serde_json::json!({
        "turn": state.turn,
        "natural_round": state.natural_round,
        "winner": state.winner,
        "weather": weather_str(state.weather),
        // E5（ADR-206 D6）：先手规则单点透出——客户端禁止自判天气反转（L1-018）。
        // reversed = 霞光梦境：技能先手按速度层反转（priority/应对/换人不受影响）。
        "first_move_rule": state.weather.first_move_rule(),
        "weather_turns": state.weather_turns,
        "home_side_idx": state.home_side_idx,
        // 2026-10-30（回合动态分阶段呈现）：技能阶段先后手判定结果导出——此前这些
        // 字段只在引擎内部持久化（record_turn_order / snapshot_and_reset_turn_history），
        // state JSON 从不透出，前端「本回合先手是谁、靠什么判定」只能从事件序列间接猜。
        // 本回合 4 键 + 上回合快照 4 键（turn_end 结算顺序一并透出）。
        // 注意：仅可观测性导出，不改结算语义（boundary-common 不在 engine_rule_hash
        // 指纹树内，训练线批次指纹不受影响）。
        "skill_first_idx_this_turn": state.skill_first_idx_this_turn,
        "had_priority_decision_this_turn": state.had_priority_decision_this_turn,
        "speed_duel_pet_ids_this_turn": state.speed_duel_pet_ids_this_turn,
        "speed_duel_speeds_this_turn": state.speed_duel_speeds_this_turn,
        "turn_end_side_order": state.turn_end_side_order,
        "last_turn_skill_first_idx": state.last_turn_skill_first_idx,
        "last_turn_had_priority_decision": state.last_turn_had_priority_decision,
        "last_turn_speed_duel_pet_ids": state.last_turn_speed_duel_pet_ids,
        "last_turn_speed_duel_speeds": state.last_turn_speed_duel_speeds,
        // ADR-444 D5.1：伤害预估上下文内容哈希（前端缓存键；不含 current_hp/energy）。
        "damage_context_hash": battle_core::damage_context::damage_context_hash(state),
        "sides": vec![side_json(0), side_json(1)],
        "pending_switch": pending_switch,
        "pending_evolution_direction": pending_evolution_direction,
        "pending_skill_reselect": pending_skill_reselect,
        // 共鸣魔法后暂停标志（true = 引擎已执行回合，等待玩家确认共鸣）。
        "pause_after_resonance": state.pause_after_resonance,
    })
}

#[cfg(test)]
mod tests {
    use super::state_to_json;
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::{BattleSide, BattleState, PendingSwitchRequest};
    use battle_core::models::buff::{BuffKey, BuffType};
    use battle_core::models::pet_battle_state::PetBattleState;
    use battle_core::models::skill_override::SkillOverride;
    use battle_core::models::status_effect::StatusType;

    /// 双侧各一只精灵的最小状态（构造法对齐 battle-core 测试 make_state 惯例）。
    fn make_state() -> BattleState {
        let make_pet = |name: &str, instance_id: i32| PetBattleState {
            spec: BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                skills: vec![BattleSkillSpec {
                    name: "撞击".to_string(),
                    r#type: "normal".to_string(),
                    energy_cost: 2,
                    ..Default::default()
                }],
                ..Default::default()
            },
            instance_id,
            max_hp: 100,
            current_hp: 100,
            ..Default::default()
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![make_pet("己方", 1)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![make_pet("敌方", 2)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        }
    }

    fn obj_keys(v: &serde_json::Value) -> Vec<String> {
        v.as_object().expect("应为 JSON object").keys().cloned().collect()
    }

    fn assert_contains(all: &[String], want: &[&str], scope: &str) {
        for k in want {
            assert!(all.iter().any(|a| a == k), "{scope} 缺键：{k}（实际 = {all:?}）");
        }
    }

    const TOP_KEYS: &[&str] = &[
        "turn", "natural_round", "winner", "weather", "weather_turns", "home_side_idx", "sides",
        "damage_context_hash",
        "pending_switch", "pending_evolution_direction", "pending_skill_reselect",
        "pause_after_resonance",
        // 2026-10-30（回合动态分阶段呈现）：先后手/速度序判定结果导出
        "skill_first_idx_this_turn", "had_priority_decision_this_turn",
        "speed_duel_pet_ids_this_turn", "speed_duel_speeds_this_turn", "turn_end_side_order",
        "last_turn_skill_first_idx", "last_turn_had_priority_decision",
        "last_turn_speed_duel_pet_ids", "last_turn_speed_duel_speeds",
    ];
    const SIDE_KEYS: &[&str] = &[
        "player_name", "lives", "current_idx", "resonance_uses_left", "resonance_cooldown",
        "resonance_magic_name", "pos_mark", "neg_mark", "extra_pos_marks", "extra_neg_marks",
        "devotions", "pets",
    ];
    /// 金标键集 = 两端口径并集（ffi 独有 + wasm 独有 + 共有），ADR-078 §一 差集表。
    const PET_KEYS: &[&str] = &[
        "instance_id", "name", "types", "level", "battleLevel", "levelDownStacks", "trait_name",
        "nature_name", "hp", "max_hp",
        "energy", "energy_cap", "fainted", "is_placeholder", "stats", "status_effects",
        "stat_buffs", "buffs", "permanent_buffs", "permanent_debuffs", "skill_overrides",
        "skill_overrides_list", "trait_buffs", "trait_buff_labels", "is_leader_transformed",
        "is_evolution_transformed", "is_concealed", "is_disguised", "moe_stacks", "priority_delta",
        "skill_cooldowns", "charging_skill_index", "switch_lock_turns", "immune_statuses",
        "stolen_trait_names", "is_off_field", "photosynthesis_hot_turns", "evolution_stage_index",
        "max_evolution_stage_reached", "next_attack_power_multiplier", "next_skill_cost_delta",
        "next_attack_cost_delta", "next_attack_power_flat_bonus", "bloodline_type",
        "bloodline_element", "skills", "trait_triggered_this_turn", "trait_passive_label",
        // ADR-335（2026-11-10）：当前号位顺序（槽位 → spec.skills 下标）
        "skill_slot_order",
    ];

    #[test]
    fn top_side_pet_key_union_present() {
        let state = make_state();
        let v = state_to_json(&state);
        assert_contains(&obj_keys(&v), TOP_KEYS, "顶层");
        let side = &v["sides"][0];
        assert_contains(&obj_keys(side), SIDE_KEYS, "侧级");
        let pet = &side["pets"][0];
        assert_contains(&obj_keys(pet), PET_KEYS, "精灵级");
    }

    /// ADR-444 D5.1：快照带 `damage_context_hash`，且随伤害输入变化、不随 HP/能量变化。
    #[test]
    fn damage_context_hash_is_exported_and_content_sensitive() {
        let mut state = make_state();
        let h1 = state_to_json(&state)["damage_context_hash"].as_u64().expect("hash");
        state.sides[0].pets[0].spec.skills[0].power = 99;
        let h2 = state_to_json(&state)["damage_context_hash"].as_u64().expect("hash");
        assert_ne!(h1, h2, "技能威力变化必须改变哈希");
        state.sides[0].pets[0].current_hp = 1;
        state.sides[0].pets[0].energy = 3;
        let h3 = state_to_json(&state)["damage_context_hash"].as_u64().expect("hash");
        assert_eq!(h2, h3, "HP/能量不入伤害预估哈希");
    }

    /// 2026-10-30（回合动态分阶段呈现）：先后手/速度序字段导出形状（未进技能阶段
    /// 的默认值）。仅可观测性导出，断言键存在与默认形状，防后续重构静默删键。
    #[test]
    fn turn_order_fields_exported_with_defaults() {
        let state = make_state();
        let v = state_to_json(&state);
        // 未进入技能阶段：先手未知（null）、无优先级判定（false）、无速度对决（null）
        assert!(v["skill_first_idx_this_turn"].is_null());
        assert_eq!(v["had_priority_decision_this_turn"], false);
        assert!(v["speed_duel_pet_ids_this_turn"].is_null());
        assert!(v["speed_duel_speeds_this_turn"].is_null());
        // 回合末结算顺序：长度恒 2 的数组
        assert!(v["turn_end_side_order"].is_array());
        assert_eq!(v["turn_end_side_order"].as_array().map(|a| a.len()), Some(2));
        // 上回合快照：默认 null / false
        assert!(v["last_turn_skill_first_idx"].is_null());
        assert_eq!(v["last_turn_had_priority_decision"], false);
    }

    #[test]
    fn status_effect_double_emits_both_dialect_keys() {
        let mut state = make_state();
        state.sides[0]
            .current_pet_mut()
            .add_status(StatusType::Poison, 3);
        let v = state_to_json(&state);
        let se = &v["sides"][0]["pets"][0]["status_effects"][0];
        // 双方言键并存：FFI/server = status_type（Kotlin 消费），WASM 历史方言 = type（TS 消费）
        assert_eq!(se["status_type"], "poison");
        assert_eq!(se["type"], "poison");
        assert_eq!(se["stacks"], 3);
    }

    #[test]
    fn skill_overrides_map_and_list_both_present() {
        let mut state = make_state();
        let mut ov = SkillOverride::new();
        ov.power_delta = 20;
        state.sides[0]
            .current_pet_mut()
            .skill_overrides
            .insert("测试技能".to_string(), ov);
        let pet = &state_to_json(&state)["sides"][0]["pets"][0];
        // Map 形态保留原键（TS 零改动）：键 = 技能名
        let map = &pet["skill_overrides"];
        assert!(map.is_object(), "skill_overrides 应为 object（TS 契约）");
        assert_eq!(map["测试技能"]["power_delta"], 20);
        // 数组形态分键（Kotlin 已切 skill_overrides_list）：仅非平凡覆写，带 skill_name
        let list = &pet["skill_overrides_list"];
        assert!(list.is_array(), "skill_overrides_list 应为 array（Kotlin 契约）");
        assert_eq!(list[0]["skill_name"], "测试技能");
        assert_eq!(list[0]["power_delta"], 20);
    }

    #[test]
    fn versioned_projection_uses_the_bound_stat_unit_in_both_dialects() {
        use super::{BattleEngine, state_to_json_with_engine};
        use battle_core::balance::BattleRules;
        use battle_core::parameters::{Parameters, INTEGERS, RATES, SCHEMA};

        // Synthetic rows use the published lower bounds and strictly ordered cuts.
        let mut ints: Vec<_> = INTEGERS.iter().map(|&(key, lo, _)| (key, lo)).collect();
        let mut rates: Vec<_> = RATES.iter().map(|&(key, lo, _)| (key, lo)).collect();
        for (i, slot) in [770, 782, 784, 786, 788, 772, 774, 776, 778].into_iter().enumerate() {
            ints[slot].1 = i as i32 + 1;
        }
        for group in [[194, 195, 196, 197, 198], [204, 190, 191, 192, 193]] {
            for (i, slot) in group.into_iter().enumerate() {
                rates[slot].1 = i as f64 + 1.0;
            }
        }
        rates[177].1 = 0.17;
        let rules = BattleRules::load(
            "projection-test", BattleRules::LAYOUT,
            &[(BattleRules::SNOW_KEY, 1), ("status.burn_decay_divisor", 1),
              ("status.poison_base_ticks", 1)],
            &[("status.parasite_tick_damage", 0.02), ("status.burn_tick_damage", 0.03),
              ("status.poison_tick_damage", 0.04)],
        ).unwrap().with_parameters(Parameters::load(SCHEMA, &ints, &rates).unwrap()).unwrap();
        let engine = BattleEngine::new(None, None, crate::parse::type_multiplier)
            .with_rules(std::sync::Arc::new(rules));
        let mut state = make_state();
        engine.bind_state_parameters(&mut state);
        state.sides[0].current_pet_mut().buffs.insert(
            BuffKey::Typed {
                buff_type: BuffType::Attack,
                halved: false,
                source: None,
                from_trait: false,
            },
            battle_core::models::buff_entry::BuffEntry::positive(2),
        );
        for view in [state_to_json_with_engine(&state, &engine), state_to_json(&state)] {
            let pet = &view["sides"][0]["pets"][0];
            for key in ["stat_buffs", "buffs"] {
                assert_eq!(pet[key][0]["display"], "物攻+34%");
            }
        }
    }

    #[test]
    fn buff_entry_shapes_both_dialects() {
        let mut state = make_state();
        state.sides[0].current_pet_mut().buffs.insert(
            BuffKey::Typed {
                buff_type: BuffType::Attack,
                halved: false,
                source: None,
                from_trait: false,
            },
            battle_core::models::buff_entry::BuffEntry::positive(2),
        );
        let pet = &state_to_json(&state)["sides"][0]["pets"][0];
        // 合并形态（Kotlin）：label/display/stacks/kind/permanent/positive
        let merged = &pet["stat_buffs"][0];
        for k in ["label", "display", "stacks", "kind", "permanent", "positive"] {
            assert!(merged.get(k).is_some(), "stat_buffs 条目缺键：{k}");
        }
        // 三数组独立形态（TS）：key/stacks/polarity/display
        let ts_entry = &pet["buffs"][0];
        for k in ["key", "stacks", "polarity", "display"] {
            assert!(ts_entry.get(k).is_some(), "buffs 条目缺键：{k}");
        }
        assert_eq!(ts_entry["stacks"], 2);
        assert_eq!(ts_entry["display"], "物攻+20%");
    }

    #[test]
    fn pending_switch_superset_roundtrip() {
        let mut state = make_state();
        state.pending_switch = Some(PendingSwitchRequest {
            side_idx: 0,
            alive_indices: vec![0],
            is_emergency: true,
            source: "紧急脱离".to_string(),
            trigger_full_entry: false,
            is_faint: true,
            skip_new_pet_to_end: false,
            clears_stun_eligibility: false,
            choice: None,
                    ..Default::default()
                });
        let v = state_to_json(&state);
        let ps = &v["pending_switch"];
        assert!(ps.is_object(), "pending_switch 应为 object");
        for k in [
            "side_idx", "alive_indices", "is_faint", "choice", "is_emergency",
            "trigger_full_entry", "skip_new_pet_to_end", "clears_stun_eligibility", "source",
        ] {
            assert!(ps.get(k).is_some(), "pending_switch 缺键：{k}");
        }
        assert_eq!(ps["source"], "紧急脱离");
    }

    #[test]
    fn skills_entries_carry_effective_cost_and_choice_flag() {
        let v = state_to_json(&make_state());
        let sk = &v["sides"][0]["pets"][0]["skills"][0];
        assert_eq!(sk["name"], "撞击");
        assert_eq!(sk["energy_cost"], 2);
        assert_eq!(sk["effective_cost"], 2);
        assert_eq!(sk["is_choice_skill"], false);
    }

    /// ADR-371：明暗两级判定随快照下发——聚能在「长久保存制法」**出战**精灵上
    /// `choices` 非空（暗分支偷能文案随附），同特性**场下**精灵仅固有判定（授予
    /// 只对出战精灵有意义），普通技能 `choices` 为空不受影响。
    #[test]
    fn skills_entries_carry_granted_choice_pair() {
        let make_pet = |name: &str, instance_id: i32| PetBattleState {
            spec: BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                trait_name: Some("长久保存制法".to_string()),
                // 聚能实战由引擎开局注入 extra_skills（runtime_skills 尾段）；
                // 判定按技能名，测试直接放携带面等价。
                skills: vec![
                    BattleSkillSpec {
                        name: "撞击".to_string(),
                        r#type: "normal".to_string(),
                        energy_cost: 2,
                        ..Default::default()
                    },
                    BattleSkillSpec {
                        name: "聚能".to_string(),
                        r#type: "normal".to_string(),
                        category: "status".to_string(),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            instance_id,
            max_hp: 100,
            current_hp: 100,
            ..Default::default()
        };
        let state = BattleState {
            sides: vec![
                BattleSide {
                    // 出战 + 场下均带「长久保存制法」（验证授予只算出战的口径）
                    pets: vec![make_pet("半朽蜜果灵", 1), make_pet("替补果灵", 2)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![make_pet("敌方", 3)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        let v = state_to_json(&state);
        let find_juneng = |pet_json: &serde_json::Value| {
            pet_json["skills"]
                .as_array()
                .expect("skills 数组")
                .iter()
                .find(|s| s["name"] == "聚能")
                .expect("runtime_skills 注入聚能")
                .clone()
        };
        // 出战精灵：聚能有明暗 + 暗分支偷能文案（修复主场景：半朽蜜果灵选暗）。
        let cur = find_juneng(&v["sides"][0]["pets"][0]);
        assert_eq!(
            cur["choices"],
            serde_json::json!(["light", "dark"]),
            "授予特性给聚能加明暗"
        );
        assert_eq!(cur["is_choice_skill"], true, "键语义升级为固有或授予");
        assert!(
            cur["dark_description"].as_str().unwrap().contains("偷取"),
            "暗分支描述来自 SkillChoiceGrant"
        );
        // 场下精灵（同特性）：授予不适用 ⇒ 聚能无明暗（换人后快照重算自动更新）。
        let bench = find_juneng(&v["sides"][0]["pets"][1]);
        assert_eq!(bench["choices"], serde_json::json!([]), "场下仅固有判定");
        assert_eq!(bench["is_choice_skill"], false);
        // 普通技能：choices 恒空（新键缺省兼容口径的锚）。
        let plain = &v["sides"][0]["pets"][0]["skills"][0];
        assert_eq!(plain["name"], "撞击");
        assert_eq!(plain["choices"], serde_json::json!([]));
        assert_eq!(plain["light_description"], serde_json::Value::Null);
        assert_eq!(plain["dark_description"], serde_json::Value::Null);
    }

    /// 实战六维（ADR-294 AD-8）：条件型特性加成必须出现在 `stats_effective`。
    ///
    /// 回归「针鼹 壮胆（队伍有虫系时双攻+50%）加伤没加在面板上」——伤害链走
    /// `effective_stats`，面板此前只报 `spec.stats` 基础值。
    #[test]
    fn stats_effective_carries_conditional_trait_bonus() {
        use battle_core::models::battle_pet_spec::PetStatsSpec;

        let make_pet = |name: &str, types: Vec<&str>, trait_name: Option<&str>, instance: i32| {
            PetBattleState {
                spec: BattlePetSpec {
                    id: name.to_string(),
                    name: name.to_string(),
                    types: types.into_iter().map(str::to_string).collect(),
                    trait_name: trait_name.map(str::to_string),
                    stats: PetStatsSpec {
                        hp: 300,
                        attack: 100,
                        magic_attack: 80,
                        defense: 90,
                        magic_defense: 90,
                        speed: 70,
                    },
                    ..Default::default()
                },
                instance_id: instance,
                max_hp: 300,
                current_hp: 300,
                ..Default::default()
            }
        };
        let side0 = BattleSide {
            // 前排带「壮胆」；同侧另一只是虫系（触发条件）
            pets: vec![
                make_pet("针鼹", vec!["normal"], Some("壮胆"), 1),
                make_pet("虫队友", vec!["bug"], None, 2),
            ],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        let side1 = BattleSide {
            pets: vec![make_pet("敌方", vec!["water"], None, 3)],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        // 必须走 BattleState::new：teammate_types 在那里单点填充
        let state = BattleState::new(vec![side0, side1]);
        let v = state_to_json(&state);
        let pet = &v["sides"][0]["pets"][0];
        assert_eq!(pet["stats"]["attack"], 100, "基础值应保持不变");
        let eff = pet["stats_effective"]["attack"]
            .as_i64()
            .expect("stats_effective.attack 应为整数");
        assert!(
            eff > 100,
            "壮胆（队伍有虫系 ⇒ 双攻+50%）必须体现在实战六维（实际 {eff}）"
        );
    }

    /// 2026-10-31（用户报障「技能列表里没有愿力冲击」）：愿力冲击以可选键 `wish_strike`
    /// 单独下发——仅在「共鸣愿力强化 + 系别血脉」的**当前出战精灵**上出现；**不进
    /// `skills` 数组**（既有技能行数契约不变），共鸣不可用时仍下发但 `usable=false`。
    #[test]
    fn wish_strike_optional_field_keeps_skill_rows() {
        let mut state = make_state();
        state.sides[0].team_spec.resonance_magic = Some("愿力强化".into());
        state.sides[0].resonance_uses_left = 1;
        state.sides[0].resonance_cooldown = 0;
        {
            let pet = state.sides[0].current_pet_mut();
            pet.spec.bloodline_type = Some("type".into());
            pet.spec.bloodline_element = Some("dark".into());
        }
        let v = state_to_json(&state);
        let pet = &v["sides"][0]["pets"][0];
        // 行数契约：skills 仍 1 行（撞击），愿力冲击不得并入
        assert_eq!(pet["skills"].as_array().map(|a| a.len()), Some(1));
        let wish = &pet["wish_strike"];
        assert_eq!(wish["name"], "愿力冲击");
        assert_eq!(wish["type"], "dark");
        assert_eq!(wish["power"], 80);
        assert_eq!(wish["energy_cost"], 2);
        assert_eq!(wish["usable"], true);
        // ADR-313 D1：index = 行动面末位（= runtime_skills 长度；本例 1 携带技 ⇒ 下标 1），
        // 客户端据此把伤害预览项对齐到「第 5 行」，禁止固定下标。
        assert_eq!(wish["index"], 1, "wish_strike.index 必须是行动面末位下标");
        // 共鸣次数耗尽 ⇒ 仍下发（行不消失），usable=false
        state.sides[0].resonance_uses_left = 0;
        let v2 = state_to_json(&state);
        assert_eq!(v2["sides"][0]["pets"][0]["wish_strike"]["usable"], false);
        // 未携带愿力强化 ⇒ 缺键（旧载荷形状不变）
        let mut plain = make_state();
        plain.sides[0].resonance_uses_left = 1;
        {
            let pet = plain.sides[0].current_pet_mut();
            pet.spec.bloodline_type = Some("type".into());
            pet.spec.bloodline_element = Some("dark".into());
        }
        let v3 = state_to_json(&plain);
        assert!(v3["sides"][0]["pets"][0].get("wish_strike").is_none());
    }
}
