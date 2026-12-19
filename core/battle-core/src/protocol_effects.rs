//! 协议效果真值 → 引擎状态的**单点应用**（ADR-429 批 2）。
//!
//! ## 为什么存在
//!
//! 「协议 buff 账 → 引擎」的注入逻辑此前只在 wasm 侧长成（`core/wasm/src/lib.rs`
//! 效果注入块：特性层 / 状态系 / 能力等级 / 能耗族 / 吸血 / 湿印记），ffi（Android）
//! 是窄口径——同一份协议数据在两端进引擎的结果不同。本模块把它抽到 battle-core
//! 单点（参照 [`crate::belief_observation`] 的 ADR-404 收敛先例），两端共用一份。
//!
//! ## 口径（逐句保留 wasm 实现语义）
//!
//! - **协议恒高于视觉**（CORR-BATTLE-045）：本模块只消费协议效果账；
//! - **快照重建**：协议账是权威快照——先清引擎内同源状态（我方 Typed 能力等级 /
//!   已注册特性层）再按协议写回（幂等）；
//! - **敌方能力等级不走这里**（防双计：敌方等级由观测 `enemy_stages` 显式入反解，
//!   ADR-170 P1 口径）；
//! - **未映射族如实留痕**（L1-019）：返回 unmapped 明细，调用方记账，禁静默丢弃；
//! - 只写状态，不算数值：tick（中毒 3%/灼烧 2%·衰减半/冻毙线）与免疫判定走引擎
//!   既有实现（CORR-BATTLE-011/012），禁止在此复制公式（L1-018）。
//!
//! ## 天气
//!
//! 协议账本已解析天气（`protocol_wire::buff_state::WeatherState`：rain/snow/sandstorm/
//! thunder + expireRound），但引擎会话此前只有人工校准通道。[`apply_weather_truth`]
//! 补协议 → 引擎自动注入；未建模键（如 dreamland）不写不猜。

use crate::models::buff::{BuffEntry, BuffKey, BuffPolarity, BuffType};
use crate::models::pet_battle_state::PetBattleState;
use crate::models::status_effect::{StatusEffect, StatusType};
use crate::models::team_mark::{MarkType, TeamMark};
use crate::protocol_apply::status_type_of_protocol_buff;

/// 毒印族（队伍级印记；`20070011/12` = 中毒印记及其变体）。
///
/// **单点**：驱动器注入（按簇→侧聚合）与边界探针（最新写入跟踪）共用，
/// 禁各处另抄 id 清单。
pub fn is_poison_mark(id: u64) -> bool {
    matches!(id, 20070011 | 20070012)
}

/// 一条协议效果观测（来自 buff 状态账：id + 层数 + 可选名）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProtocolEffect {
    pub id: u64,
    /// 协议层数（buff 账 add_max 口径；允许两位数——CORR-BATTLE-031 实测 19 层为真实协议值，
    /// 双视角语料最大 92 层；应用侧钳 1..=99，不再沿用 wasm 历史 1..=9 截断）。
    pub stacks: i32,
    /// 协议声明的显示名（命中已注册特性 ⇒ 写 trait_buffs）。
    pub name: Option<String>,
}

/// 单宠效果应用回执（逐项计数，禁静默；L1-019）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PetEffectReceipt {
    pub applied: usize,
    pub unmapped: usize,
    /// 未映射明细 `(id, stacks)`（调用方落诊断账）。
    pub unmapped_ids: Vec<(u64, i32)>,
    /// 湿印记层数（侧级聚合后由 [`apply_wet_mark`] 写队伍印记）。
    pub wet_stacks: i32,
    /// 吸血层数（>0 = 已写协议键；调用方据此维护跨帧清旧台账，如 wasm
    /// `protocol_vampirism` 会话表）。帧内重复条目取最大。
    pub lifesteal_layers: i32,
}

/// 协议效果 id → 引擎能力等级（BuffType ± 层向）。**单点**（自 wasm
/// `battle_session::protocol_stat_stage_buff` 迁入，2001xxxx 族）。
pub fn protocol_stat_stage_buff(id: u64) -> Option<(BuffType, i32)> {
    Some(match id {
        20010010 | 20010013 | 20010017 => (BuffType::Attack, 1),
        20010020 | 20010022 | 20010024 => (BuffType::MagicAttack, 1),
        20010030 | 20010031 | 20010033 | 20010037 => (BuffType::Attack, -1),
        20010040 | 20010041 | 20010042 | 20010043 => (BuffType::MagicAttack, -1),
        20010050 | 20010051 | 20010055 | 20010057 => (BuffType::Defense, 1),
        20010060 | 20010061 | 20010062 => (BuffType::MagicDefense, 1),
        20010070 | 20010071 | 20010072 => (BuffType::Defense, -1),
        20010080 | 20010081 | 20010082 => (BuffType::MagicDefense, -1),
        20010330 => (BuffType::Speed, 1),
        20010420 => (BuffType::Attack, 1),
        20010580 => (BuffType::Defense, 1),
        _ => return None,
    })
}

/// 把一组协议效果应用到单只精灵（**单点**；wasm 历史行为逐句保留）。
///
/// - `is_my_side`：我方才写 Typed 能力等级（敌方由观测通道反解，防双计）；
/// - `on_field`：在场才重建状态层（中毒/灼烧/冻结——离场精灵的快照缺席不代表清除）；
/// - 吸血直接落宠（每层 +10%，消费点 `life_steal_rate`）；湿印记返回给调用方做
///   侧级聚合（一支队伍一个主印记位）。
pub fn apply_effects_to_pet(
    pet: &mut PetBattleState,
    is_my_side: bool,
    on_field: bool,
    effects: &[ProtocolEffect],
) -> PetEffectReceipt {
    let mut receipt = PetEffectReceipt::default();
    // 快照重建前置清场：我方 Typed 能力等级（影子漂移防残留）+ 已注册特性层
    //（非特性键如「契约的形状-speedFlat」保留）。
    if is_my_side {
        pet.buffs.retain(|k, _| !matches!(k, BuffKey::Typed { .. }));
    }
    let registry = crate::abilities::trait_registry_singleton();
    pet.trait_buffs
        .retain(|k, _| registry.resolve(k).is_none());

    // 状态系（ADR-401 批B-2）：同类型取最大层数，循环后按快照重建。
    let mut status_updates: Vec<(StatusType, i32)> = Vec::new();
    // 吸血层数帧内取最大、循环后单次覆写（对齐 wasm 历史先收后写语义：协议权威，
    // 覆写而非累加——上一帧的额度消失就降，不吃旧值）。
    let mut lifesteal_layers: i32 = 0;
    // 萌化层数（21020040；DBT-ENGINE-054）：帧内取最大，循环后单点同步（见收尾注释）。
    let mut protocol_moe: Option<i32> = None;
    for eff in effects {
        // 层数上限 99：CORR-BATTLE-031（协议层数可合法两位数，禁宝可梦 ±6/9 先验）+
        // 参照 CORR-BATTLE-087 的 99 层实例（迪莫五形态特性 MAX_STACKS=99）；写入侧
        // 状态系本就 clamp(1, 99)，此处与之下限/上限对齐。双视角语料实测最大 92
        // （20010060 魔防提升）；能力等级实测线性生效（20010010:10 → +100%，:20 → +200%、
        // :25 → +250%），旧 clamp(1, 9) 会把 >9 层截到 9（+90%）造成 effective_stats 偏差。
        let stacks = eff.stacks.clamp(1, 99);
        // 萌化（21020040；DBT-ENGINE-054）：协议层数 = 该精灵当前萌化层数（官方术语表：
        // 退化到上一阶，种族资质相应降低）。循环后统一与引擎 `moe_stacks` 同步：
        // 增 → 沿退化链退化（`apply_devolution_by` 同一逐层口径）；减 / 缺席 → 沿链回升。
        // 不在此处计 applied，由收尾的单点同步统一计数。
        if eff.id == 210_20040 {
            protocol_moe = Some(protocol_moe.map_or(stacks, |v| v.max(stacks)));
            continue;
        }
        // 通用「连击」（20450050）：协议 k 层 = 连击技 +k 段，对应引擎 `hitCount`
        // trait_buff（`derive_hit_count` 同门槛：仅连击技能生效）。协议实证（ADR-434 §5.8）：
        // 施放前持 k 层的 19 次连击技施放全部 = 基础 + k，54 次已知非连击技全部 1 段。
        // 快照权威取 max（与特性层同口径）。同族 20450010 / 20450090 名字也叫「连击」，
        // 但语料没有连击技样本，不映射（留痕不猜）。
        if eff.id == 204_50050 {
            let entry = pet.trait_buffs.entry("hitCount".to_string()).or_insert(0);
            *entry = (*entry).max(stacks);
            receipt.applied += 1;
            continue;
        }
        // 有名效果且命中已注册特性 ⇒ trait_buffs 层数（快照权威，max 幂等）。
        if let Some(nm) = eff.name.as_deref() {
            if registry.resolve(nm).is_some() {
                let entry = pet.trait_buffs.entry(nm.to_string()).or_insert(0);
                *entry = (*entry).max(stacks);
                receipt.applied += 1;
                continue;
            }
        }
        // 状态系三族（中毒/灼烧/冻结）：协议 id → 引擎状态，一跳。
        if let Some(st) = status_type_of_protocol_buff(eff.id) {
            match status_updates.iter_mut().find(|(t, _)| *t == st) {
                Some(e) => e.1 = e.1.max(stacks),
                None => status_updates.push((st, stacks)),
            }
            receipt.applied += 1;
            continue;
        }
        // 能力等级族：仅我方（防敌方双计，ADR-170 P1）。
        if let Some((buff_type, dir)) = protocol_stat_stage_buff(eff.id) {
            if is_my_side {
                let key = BuffKey::Typed {
                    buff_type,
                    halved: false,
                    source: Some("protocol".to_string()),
                    from_trait: false,
                };
                let entry = pet.buffs.entry(key).or_insert_with(|| BuffEntry {
                    stacks: 0,
                    polarity: BuffPolarity::Positive,
                    parasite_source: None,
                    duration: None,
                });
                entry.stacks += dir * stacks;
                receipt.applied += 1;
            }
            continue;
        }
        let base = eff.id / 10;
        match base {
            // 折射授予/伊雷龙/洄游/水翼等「能耗减少」族（CORR-BATTLE-046②）：
            // 全技能 cost_delta = -层数；不记湿印记（该族实机语义是能耗降低）。
            203_2022 => {
                apply_cost_delta_all_skills(pet, -stacks);
                receipt.applied += 1;
            }
            // 湿润印记族：能耗 -层数 **且** 记真实队伍印记（偷取类特性需要，
            // wasm 2026-10-18 口径）；印记本体由调用方侧级聚合写（一支一主位）。
            203_2007 => {
                apply_cost_delta_all_skills(pet, -stacks);
                receipt.wet_stacks = receipt.wet_stacks.max(stacks);
                receipt.applied += 1;
            }
            // 吸血族（2054001x，id%10==0 才是吸血；嫁祸 20540011 同 base 不入）：
            // 层数 = 10% 倍数（协议 stacks 即额度，禁写死——2026-10-31 修正口径）。
            // 帧内取最大、循环后单次覆写。
            2_054_001 if eff.id % 10 == 0 => {
                lifesteal_layers = lifesteal_layers.max(stacks);
                receipt.applied += 1;
            }
            _ => {
                receipt.unmapped += 1;
                receipt.unmapped_ids.push((eff.id, eff.stacks));
            }
        }
    }

    // 状态层按协议快照重建（仅在场：覆盖洗礼类驱散；离场精灵不清）。
    if on_field {
        for st in [StatusType::Poison, StatusType::Burn, StatusType::Freeze] {
            pet.status_effects.retain(|s| s.r#type != st);
        }
        for (st, stacks) in status_updates {
            pet.status_effects.push(StatusEffect {
                r#type: st,
                stacks: stacks.clamp(1, 99),
                parasited_by: None,
            });
        }
    }
    // 吸血：循环后单次覆写（先清后建的帧语义由调用方预清承担——wasm kept_vamp /
    // Android 每帧行级重建；此处覆写保证协议权威降额不吃旧值）。
    if lifesteal_layers > 0 {
        pet.buffs.insert(
            BuffKey::Typed {
                buff_type: BuffType::Vampirism,
                halved: false,
                source: Some("protocol".to_string()),
                from_trait: false,
            },
            BuffEntry::positive(lifesteal_layers),
        );
        receipt.lifesteal_layers = lifesteal_layers;
    }
    // 萌化层数快照重建（21020040；DBT-ENGINE-054）：协议效果账按口径为「当前生效效果全量」——
    // 本帧无 21020040 ⇒ 目标 0（解除萌化 / 效果消失时沿链回升）。**下场不会消失**（官方术语表 /
    // CORR-BATTLE-020）——换下保留依赖协议帧仍把 21020040 留在该宠效果账（前端 clearEffectsOnSwitch
    // 只移印记），本函数不另做换人特判。与引擎 `moe_stacks` 差量同步（`sync_moe_stacks_from_protocol`：
    // 增 → 沿退化链、减 → 沿链回升；不重算 maxHp）。
    if protocol_moe.is_some() {
        receipt.applied += 1;
    }
    pet.sync_moe_stacks_from_protocol(protocol_moe.unwrap_or(0));
    receipt
}

/// 全技能能耗修正（能耗族共用；覆写为协议权威、幂等）。
fn apply_cost_delta_all_skills(pet: &mut PetBattleState, delta: i32) {
    let names: Vec<String> = pet.spec.skills.iter().map(|s| s.name.clone()).collect();
    for name in names {
        let entry = pet.skill_overrides.entry(name).or_default();
        entry.cost_delta = delta;
    }
}

/// 湿印记 → 队伍主印记位（侧级；一支一主位）。返回是否有变更（计数用）。
///
/// 协议观测 > 0 ⇒ 写/更新真实印记（偷取类特性需要真实印记才能仿真「被偷」）；
/// = 0 且当前是湿印记 ⇒ 清（被偷/消耗）；其他类型印记不覆盖（未映射族不猜）。
pub fn apply_wet_mark(side: &mut crate::models::battle_state::BattleSide, wet_stacks: i32) -> bool {
    let wet_is_current = side
        .pos_mark
        .as_ref()
        .map(|m| m.r#type == MarkType::Wet)
        .unwrap_or(false);
    if wet_stacks > 0 {
        let cur = side
            .pos_mark
            .as_ref()
            .filter(|m| m.r#type == MarkType::Wet)
            .map(|m| m.stacks);
        if cur != Some(wet_stacks) {
            side.pos_mark = Some(TeamMark {
                r#type: MarkType::Wet,
                stacks: wet_stacks,
            });
            return true;
        }
    } else if wet_is_current {
        side.pos_mark = None;
        return true;
    }
    false
}

/// 协议天气真值 → 引擎（ADR-429 批 2；两端此前只有人工校准通道）。
///
/// `key` = `protocol_wire::buff_state::weather_key` 的产物（`none|rain|snow|sandstorm|
/// thunder`）；未建模键（None / dreamland 等）返回 false 不写（不猜，L1-019）。
/// `expire_round` 缺省时回合数写 0（回合衰减由引擎结算推进，真值只定当前态）。
pub fn apply_weather_truth(
    state: &mut crate::models::battle_state::BattleState,
    key: &str,
    expire_round: Option<i64>,
) -> bool {
    use crate::models::battle_state::Weather;
    let weather = match key {
        "none" => Weather::None,
        "rain" => Weather::Rain,
        "snow" => Weather::Snow,
        "sandstorm" => Weather::Sandstorm,
        "thunder" => Weather::Thunder,
        _ => return false,
    };
    state.weather = weather;
    state.weather_turns = expire_round.unwrap_or(0).max(0) as i32;
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_skill_spec::BattleSkillSpec;

    fn pet_with_skills(names: &[&str]) -> PetBattleState {
        let mut p = PetBattleState::default();
        p.spec.skills = names
            .iter()
            .map(|n| BattleSkillSpec {
                name: n.to_string(),
                ..Default::default()
            })
            .collect();
        p
    }

    fn eff(id: u64, stacks: i32) -> ProtocolEffect {
        ProtocolEffect {
            id,
            stacks,
            name: None,
        }
    }

    /// 通用「连击」20450050 → hitCount（协议 k 层 = 连击技 +k 段）；快照权威取 max。
    /// 同族 20450090 无实证不映射（留痕）；有名且命中已注册特性的效果（如 咔咔冲刺）
    /// 走 trait_buffs[特性名] 既有路径——回放驱动器此前恒传无名，这条路径从未生效。
    #[test]
    fn generic_combo_buff_maps_to_hit_count() {
        let mut p = pet_with_skills(&["撞击"]);
        let r = apply_effects_to_pet(&mut p, true, true, &[eff(20450050, 3)]);
        assert_eq!(r.applied, 1);
        assert_eq!(p.trait_buffs.get("hitCount"), Some(&3));
        // 引擎自建值更高时不降（max 幂等，与特性层同口径）
        apply_effects_to_pet(&mut p, true, true, &[eff(20450050, 2)]);
        assert_eq!(p.trait_buffs.get("hitCount"), Some(&3));
        // 20450090：未映射留痕
        let r = apply_effects_to_pet(&mut p, true, true, &[eff(20450090, 2)]);
        assert_eq!(r.unmapped, 1);
        assert_eq!(r.unmapped_ids, vec![(20450090, 2)]);
        // 有名效果命中已注册特性 ⇒ trait_buffs[特性名]
        let named = ProtocolEffect {
            id: 20450052,
            stacks: 1,
            name: Some("咔咔冲刺".to_string()),
        };
        let r = apply_effects_to_pet(&mut p, true, true, &[named]);
        assert_eq!(r.applied, 1);
        assert_eq!(p.trait_buffs.get("咔咔冲刺"), Some(&1));
    }

    /// 状态系三族：在场重建、同类型取最大层、快照缺席即清除。
    #[test]
    fn status_families_rebuild_on_field() {
        let mut p = pet_with_skills(&["撞击"]);
        let r1 = apply_effects_to_pet(&mut p, true, true, &[eff(20070010, 3), eff(20070020, 1)]);
        assert_eq!(r1.applied, 2);
        assert_eq!(
            p.status_effects
                .iter()
                .find(|s| s.r#type == StatusType::Poison)
                .map(|s| s.stacks),
            Some(3)
        );
        assert_eq!(
            p.status_effects
                .iter()
                .find(|s| s.r#type == StatusType::Burn)
                .map(|s| s.stacks),
            Some(1)
        );
        // 同帧重复条目取最大层（2007001x 变体全族 → Poison）；且本帧快照不带灼烧
        // ⇒ 灼烧被清除（在场快照重建语义）。
        let r2 = apply_effects_to_pet(&mut p, true, true, &[eff(20070011, 5), eff(20070012, 2)]);
        assert_eq!(r2.applied, 2);
        assert_eq!(
            p.status_effects
                .iter()
                .find(|s| s.r#type == StatusType::Poison)
                .map(|s| s.stacks),
            Some(5),
            "同帧同类取最大"
        );
        assert!(
            !p.status_effects.iter().any(|s| s.r#type == StatusType::Burn),
            "快照缺席 = 清除（在场）"
        );
    }

    /// 离场精灵不重建状态层（快照缺席 ≠ 清除）。
    #[test]
    fn off_field_status_layer_untouched() {
        let mut p = pet_with_skills(&["撞击"]);
        let _ = apply_effects_to_pet(&mut p, true, true, &[eff(20070010, 2)]);
        assert_eq!(p.status_effects.len(), 1);
        let _ = apply_effects_to_pet(&mut p, true, false, &[]);
        assert_eq!(
            p.status_effects.len(),
            1,
            "离场：空快照不清状态（换人保留层数）"
        );
    }

    /// 两位数层数不再被截到 9：能力等级 10 层 = +100%（effective_stats 同步生效），
    /// 状态/连击层数保留协议原值；上限 99（>99 截 99）。
    #[test]
    fn protocol_stacks_above_nine_are_preserved() {
        let mut p = pet_with_skills(&["撞击"]);
        p.spec.stats.hp = 400;
        p.spec.stats.attack = 200;
        p.max_hp = 400;
        let r = apply_effects_to_pet(&mut p, true, true, &[eff(20010010, 10)]);
        assert_eq!(r.applied, 1);
        assert_eq!(
            p.effective_stats(&|_| 0.0).attack,
            400,
            "物攻 +10 层 = +100%（旧 clamp(1,9) 只到 +90%）"
        );
        // 上限 99：150 层截 99（effective_stats 线性 +990%）。
        let _ = apply_effects_to_pet(&mut p, true, true, &[eff(20010010, 150)]);
        assert_eq!(p.effective_stats(&|_| 0.0).attack, 2180, "150 层截 99 层（200×10.9）");

        // 状态层数保留两位数（旧 clamp 9 会把 40 层中毒截成 9 层）。
        let mut q = pet_with_skills(&["撞击"]);
        let r = apply_effects_to_pet(&mut q, true, true, &[eff(20070010, 40)]);
        assert_eq!(r.applied, 1);
        assert_eq!(
            q.status_effects
                .iter()
                .find(|s| s.r#type == StatusType::Poison)
                .map(|s| s.stacks),
            Some(40)
        );

        // 连击 hitCount 同样保留 12 层（不再截 9）。
        let mut c = pet_with_skills(&["撞击"]);
        let r = apply_effects_to_pet(&mut c, true, true, &[eff(20450050, 12)]);
        assert_eq!(r.applied, 1);
        assert_eq!(c.trait_buffs.get("hitCount"), Some(&12));

        // 湿地/能耗减少族 + 吸血族同样保留 >9 层（消费点已核查：能耗非负钳低、吸血经
        // heal 漏斗）；只截 9 会让回放能耗/吸血与协议不符。
        let mut e = pet_with_skills(&["水柱"]);
        let r = apply_effects_to_pet(&mut e, true, true, &[eff(20320070, 12), eff(20540010, 12)]);
        assert_eq!(r.applied, 2);
        assert_eq!(r.wet_stacks, 12);
        assert_eq!(e.skill_overrides.get("水柱").map(|o| o.cost_delta), Some(-12));
        let vamp = e.buffs.get(&BuffKey::Typed {
            buff_type: BuffType::Vampirism,
            halved: false,
            source: Some("protocol".to_string()),
            from_trait: false,
        });
        assert_eq!(vamp.map(|e| e.stacks), Some(12), "吸血 12 层 = 120%（不再截 9）");
    }

    /// 能力等级：我方写入、敌方跳过（防双计）、方向与层数正确、快照重建幂等。
    #[test]
    fn stat_stages_my_side_only() {
        let mut mine = pet_with_skills(&["撞击"]);
        let r = apply_effects_to_pet(&mut mine, true, true, &[eff(20010010, 2), eff(20010030, 1)]);
        assert_eq!(r.applied, 2);
        let atk = mine.buffs.get(&BuffKey::Typed {
            buff_type: BuffType::Attack,
            halved: false,
            source: Some("protocol".to_string()),
            from_trait: false,
        });
        assert_eq!(atk.map(|e| e.stacks), Some(1), "+2 −1 = +1（同键累加）");

        let mut foe = pet_with_skills(&["撞击"]);
        let r2 = apply_effects_to_pet(&mut foe, false, true, &[eff(20010010, 2)]);
        assert_eq!(r2.applied, 0, "敌方能力等级不经真值注入（观测反解通道）");
        assert!(foe.buffs.is_empty());
        // 重复应用不叠层（我方 Typed 先清后写）。
        let _ = apply_effects_to_pet(&mut mine, true, true, &[eff(20010010, 2)]);
        assert_eq!(
            mine
                .buffs
                .get(&BuffKey::Typed {
                    buff_type: BuffType::Attack,
                    halved: false,
                    source: Some("protocol".to_string()),
                    from_trait: false,
                })
                .map(|e| e.stacks),
            Some(2),
            "快照重建：先清后写，不残留不叠层"
        );
    }

    /// 能耗族两 base + 湿印记侧级聚合 + 吸血层数=额度。
    #[test]
    fn cost_wet_and_lifesteal_families() {
        let mut p = pet_with_skills(&["水柱", "冰锥"]);
        let r = apply_effects_to_pet(&mut p, true, true, &[eff(20320070, 2), eff(20540010, 3)]);
        assert_eq!(r.applied, 2);
        assert_eq!(r.wet_stacks, 2);
        for name in ["水柱", "冰锥"] {
            assert_eq!(
                p.skill_overrides.get(name).map(|o| o.cost_delta),
                Some(-2),
                "{name} 能耗 −2"
            );
        }
        let vamp = p.buffs.get(&BuffKey::Typed {
            buff_type: BuffType::Vampirism,
            halved: false,
            source: Some("protocol".to_string()),
            from_trait: false,
        });
        assert_eq!(vamp.map(|e| e.stacks), Some(3), "吸血 3 层 = 30%（层数即额度）");

        // 嫁祸 20540011 同 base 但 id%10!=0 ⇒ 未映射留痕。
        let mut q = pet_with_skills(&["撞击"]);
        let r2 = apply_effects_to_pet(&mut q, true, true, &[eff(20540011, 1)]);
        assert_eq!(r2.unmapped, 1);
        assert_eq!(r2.unmapped_ids, vec![(20540011, 1)]);
    }

    /// 湿印记侧级写/清；非湿印记不覆盖。
    #[test]
    fn wet_mark_side_level() {
        let mut side = crate::models::battle_state::BattleSide::default();
        assert!(apply_wet_mark(&mut side, 2));
        assert_eq!(
            side.pos_mark.as_ref().map(|m| (m.r#type, m.stacks)),
            Some((MarkType::Wet, 2))
        );
        assert!(!apply_wet_mark(&mut side, 2), "同值幂等");
        assert!(apply_wet_mark(&mut side, 0), "归零清印记");
        assert!(side.pos_mark.is_none());
        // 非湿印记不被覆盖。
        side.pos_mark = Some(TeamMark {
            r#type: MarkType::Dragon,
            stacks: 1,
        });
        assert!(!apply_wet_mark(&mut side, 0), "其他印记类型不动");
    }

    /// 天气：五键写入 + 回合数；未建模键不写。
    #[test]
    fn weather_truth_mapping() {
        use crate::models::battle_state::Weather;
        let mut st = crate::models::battle_state::BattleState::default();
        assert!(apply_weather_truth(&mut st, "rain", Some(50)));
        assert_eq!(st.weather, Weather::Rain);
        assert_eq!(st.weather_turns, 50);
        assert!(apply_weather_truth(&mut st, "thunder", None));
        assert_eq!(st.weather, Weather::Thunder);
        assert_eq!(st.weather_turns, 0, "缺省回合数写 0");
        assert!(!apply_weather_truth(&mut st, "dreamland", None), "未建模键不写");
        assert_eq!(st.weather, Weather::Thunder, "未写入 = 保持");
        assert!(apply_weather_truth(&mut st, "none", None));
        assert_eq!(st.weather, Weather::None);
    }

    /// 有名效果命中已注册特性 ⇒ trait_buffs（max 幂等）。
    #[test]
    fn named_trait_effect_writes_trait_buffs() {
        let mut p = pet_with_skills(&["撞击"]);
        // 「不死鸟」为引擎既有注册特性（trait_registry 注册名）。
        let name = "不死鸟";
        assert!(
            crate::abilities::trait_registry_singleton().resolve(name).is_some(),
            "测试前提：{name} 已注册"
        );
        let e = ProtocolEffect {
            id: 999999999,
            stacks: 2,
            name: Some(name.to_string()),
        };
        let r = apply_effects_to_pet(&mut p, true, true, &[e.clone(), e]);
        assert_eq!(r.applied, 2);
        assert_eq!(p.trait_buffs.get(name), Some(&2), "max 幂等不叠层");
    }

    /// 萌化（21020040；DBT-ENGINE-054）：协议层数 = 该精灵萌化层数 → `moe_stacks` 与
    /// 沿退化链的六维回落；缺席即回升（快照重建）。不改 `max_hp`（协议 hpMax 权威）。
    #[test]
    fn meng_hua_effect_degrades_stats_and_restores() {
        use crate::models::battle_pet_spec::{BattlePetSpec, DevolutionStage, PetStatsSpec};
        let stage = |name: &str, v: i32| DevolutionStage {
            name: Some(name.to_string()),
            trait_name: None,
            hp: v,
            attack: v,
            magic_attack: v,
            defense: v,
            magic_defense: v,
            speed: v,
        };
        let mut p = PetBattleState::new(
            BattlePetSpec {
                id: "p0".to_string(),
                name: "测试精灵".to_string(),
                level: 60,
                stats: PetStatsSpec {
                    hp: 120,
                    attack: 120,
                    magic_attack: 120,
                    defense: 120,
                    magic_defense: 120,
                    speed: 120,
                },
                devolution_chain: Some(vec![stage("幼年", 60), stage("成年", 120)]),
                initial_evolution_index: Some(1),
                ..Default::default()
            },
            0,
            300,
            10,
            10,
        );
        let max_hp_before = p.max_hp;
        let r = apply_effects_to_pet(&mut p, false, true, &[eff(21020040, 1)]);
        assert_eq!(r.applied, 1);
        assert_eq!(r.unmapped, 0, "21020040 不再是未映射");
        assert_eq!(p.moe_stacks, 1);
        assert_eq!(p.spec.stats.attack, 60, "1 层萌化退到上一阶（60 攻）");
        assert_eq!(p.spec.name, "幼年");
        assert_eq!(p.max_hp, max_hp_before, "协议口径不重算 max_hp（协议 hpMax 权威）");
        // 同一帧再同步同一层：幂等
        let r = apply_effects_to_pet(&mut p, false, true, &[eff(21020040, 1)]);
        assert_eq!(r.applied, 1);
        assert_eq!(p.spec.stats.attack, 60);
        // 快照缺席 ⇒ 解除萌化，沿链回升
        let r = apply_effects_to_pet(&mut p, false, true, &[]);
        assert_eq!(r.applied, 0);
        assert_eq!(p.moe_stacks, 0);
        assert_eq!(p.spec.stats.attack, 120, "回升到原阶");
        assert_eq!(p.spec.name, "成年");
        // 帧内多条 21020040：取最大层数（不累加）；超链长按可退步数止步。
        let r = apply_effects_to_pet(&mut p, false, true, &[eff(21020040, 1), eff(21020040, 2)]);
        assert_eq!(r.applied, 1);
        assert_eq!(p.moe_stacks, 2, "帧内取 max（1+2 不累加成 3）");
        assert_eq!(p.spec.stats.attack, 60, "2 阶链退到链底后止步");
    }
}
