use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 变形活画（画间沉铁兽）——官方文本：
/// 「行动时，敌方每有 1 层<desc_id=1012>增益</>，本次行动技能威力 +10%，速度 +5。」
///
/// ## 增益层数的口径（2026-11-10 用户报障 + 两条裁定）
///
/// 旧实现只数敌方 `buffs`（能力等级表）的层数之和 ⇒ 热身运动写入的「连击数 +3」
/// 记在 `trait_buffs["hitCount"]`，完全不在统计里，特性恒按 0 层算（实战不加伤）。
/// 现统一走 [`PetBattleState::gain_layer_stacks`] 单点（官方术语 desc_1012：增加属性 /
/// 技能威力 / 连击数 / 降低能耗 / 吸血…；减益与印记不计）。
///
/// 用户裁定（2026-11-10）：
/// - **特性增益不算 buff**：专注力这类「特性自己累积的层数」不是增益 buff，不计层；
///   本特性的**增伤部分**同理是特性增益（不产生任何 buff 条目）。
/// - **速度部分是普通增益 buff**：协议 `20630080`「变形活画」`buff_type=3`
///   （`trait_sources(200243) → 20630080`），层数与其它 buff **同构 = N**（每层 +5 速度）；
///   每回合按敌方当时增益层数**重新赋值**，回合末清除，可被「清除增益」驱散。
/// - **不会无限递归**：「游戏里只有新增的层数才会算，而且只计算一次」——本实现把速度
///   输入限定为**基础层**（不含速度 buff 自身），镜像时用一次「回声」补对手那份，
///   递归深度固定为 1；且速度赋值发生在**回合开始**，本回合动作顺序按回合开始时的
///   层数决定（中途新增的增益不会让当回合超速）。
///
/// ## 两条通道的实际生效方式（改前请先读）
///
/// - **威力**：伤害结算时读敌方**当时**增益层数（`get_power_percent_delta`，含其速度 buff），
///   与「行动时」语义一致；伤害推演按特性名归因（`trait_power_percent` + `source=变形活画`）。
/// - **速度**：回合开始 `layers = 敌方基础层 + (对手也带本特性 ? 我方基础层 : 0)`
///   （回声只补一次），写入自身 `trait_buffs["变形活画"]`，由 `effective_stats` 的
///   +5/层 固定值通道消费；回合末清除、换人清除、可驱散。
pub struct BianXingHuoHuaTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub BianXingHuoHuaTrait);

impl BianXingHuoHuaTrait {
    /// 敌方当前增益层数（单点：`PetBattleState::gain_layer_stacks`）。
    fn enemy_gain_layers(state: &BattleState, side_idx: usize) -> i32 {
        state.sides[1 - side_idx].current_pet().gain_layer_stacks()
    }
}

impl Trait for BianXingHuoHuaTrait {
    crate::balance::bind_handler!();
    fn get_power_percent_delta(
        &self,
        state: &BattleState,
        side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> f64 {
        Self::enemy_gain_layers(state, side_idx) as f64 * self.bound_rules().param_f64(4, 0.10)
    }

    fn on_turn_start(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        // 速度 +5/层：写入 trait_buff 供 effective_stats 的固定值通道消费。
        // 每回合按敌方**基础增益层数**重新赋值（`add_trait_buff` 是赋值语义）；0 层删键。
        //
        // 输入只用「基础层」（不含变形活画速度 buff 自身）——用户 2026-11-10 口径：
        // 「新增的层数才会算，而且只会计算一次」⇒ 速度 buff 不再递归触发自己/对方；
        // 镜像时由「回声」补一次（见下），深度固定为 1，不存在无限左脚踩右脚。
        let enemy_idx = ctx.opponent_index(side_idx);
        let enemy_base = ctx.get_gain_layer_stacks_base(enemy_idx);
        // 回声：对手也带变形活画时，我方基础增益会让对手再获得一次速度，而我方也会
        // 收到「相应」的一份（用户示例：A 10 层 → B 得 10 层速度 → A 也得 10 层，
        // 到此为止）。用我方基础层数作为回声值，保证每回合重算结果稳定、不累积。
        let enemy_has_same_trait = ctx.get_trait_name_of(enemy_idx).as_deref()
            == Some("变形活画")
            || ctx
                .get_stolen_traits(enemy_idx)
                .iter()
                .any(|t| t == "变形活画");
        let echo = if enemy_has_same_trait {
            ctx.get_gain_layer_stacks_base(side_idx)
        } else {
            0
        };
        let layers = enemy_base + echo;
        if layers > 0 {
            ctx.add_trait_buff(side_idx, "变形活画", layers);
        } else {
            ctx.remove_trait_buff(side_idx, "变形活画");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::abilities::trait_registry_singleton;
    use crate::models::buff::{BuffEntry, BuffKey, BuffPolarity, BuffType};
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn skill() -> BattleSkillSpec {
        BattleSkillSpec {
            name: "测试技能".into(),
            power: 80,
            ..Default::default()
        }
    }

    /// 敌方 0 层 ⇒ 无加成。
    #[test]
    fn no_gain_layers_means_no_bonus() {
        let state = create_test_battle_state();
        assert_eq!(BianXingHuoHuaTrait.get_power_percent_delta(&state, 0, &skill()), 0.0);
    }

    /// 敌方「连击数 +3」（热身运动）⇒ 威力 +30%（用户报障的主场景）。
    #[test]
    fn enemy_hit_count_from_warmup_counts_as_gain_layers() {
        let mut state = create_test_battle_state();
        state.sides[1]
            .current_pet_mut()
            .trait_buffs
            .insert("hitCount".into(), 3);
        let delta = BianXingHuoHuaTrait.get_power_percent_delta(&state, 0, &skill());
        assert!((delta - 0.30).abs() < 1e-9, "3 层增益应为 +30%，实际 {delta}");
    }

    /// 敌方能力等级增益同样计入，减益不计也不倒扣。
    #[test]
    fn enemy_stat_buff_counts_and_debuff_is_ignored() {
        let mut state = create_test_battle_state();
        {
            let enemy = state.sides[1].current_pet_mut();
            enemy.buffs.insert(
                BuffKey::Typed { buff_type: BuffType::Attack, halved: false, source: None, from_trait: false },
                BuffEntry::positive(2),
            );
            enemy.buffs.insert(
                BuffKey::Typed { buff_type: BuffType::Defense, halved: false, source: None, from_trait: false },
                BuffEntry { stacks: -2, polarity: BuffPolarity::Negative, parasite_source: None, duration: None },
            );
        }
        let delta = BianXingHuoHuaTrait.get_power_percent_delta(&state, 0, &skill());
        assert!((delta - 0.20).abs() < 1e-9, "只算 2 层增益（减益不计），实际 {delta}");
    }

    /// 用户裁定（2026-11-10）：「专注力」这类**特性增益**不算 buff，不进层数；
    /// 变形活画自己的**速度 buff**（协议 20630080）是普通增益，层数 = N。
    #[test]
    fn trait_gain_is_not_a_buff_but_speed_buff_is() {
        let mut state = create_test_battle_state();
        {
            let enemy = state.sides[1].current_pet_mut();
            enemy.trait_buffs.insert("专注力".into(), 5); // 特性增益：不算
            enemy.trait_buffs.insert("渴求".into(), 1); // 特性增益（吸血）：不算
        }
        assert_eq!(
            BianXingHuoHuaTrait.get_power_percent_delta(&state, 0, &skill()),
            0.0,
            "特性增益不是 buff，不得计入变形活画"
        );
        {
            let enemy = state.sides[1].current_pet_mut();
            enemy.trait_buffs.insert("变形活画".into(), 4); // 该侧速度 buff 4 层
        }
        let delta = BianXingHuoHuaTrait.get_power_percent_delta(&state, 0, &skill());
        assert!(
            (delta - 0.40).abs() < 1e-9,
            "变形活画速度 buff 是普通增益，4 层 = +40%，实际 {delta}"
        );
    }

    /// 回合开始把敌方层数写入自身速度通道：3 层 ⇒ 速度 +15（effective_stats 单点）。
    #[test]
    fn turn_start_writes_speed_channel_and_clears_on_zero_layers() {
        use crate::engine::effect_context::EngineContext;
        let mut state = create_test_battle_state();
        state.sides[1]
            .current_pet_mut()
            .trait_buffs
            .insert("hitCount".into(), 3);
        {
            // 测试桩六维默认 0，先给个正速度基数，避免 clamp ≥1 掩盖 +15 的差值
            let me = state.sides[0].current_pet_mut();
            me.spec.stats.speed = 300;
            me.spec.base_stats = me.spec.stats.clone();
        }
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            BianXingHuoHuaTrait.on_turn_start(&mut ctx, 0);
        }
        assert_eq!(
            state.sides[0].current_pet().trait_buffs.get("变形活画").copied(),
            Some(3),
            "回合开始应把敌方 3 层增益写入自身速度通道"
        );
        let base = state.sides[0].current_pet().spec.stats.clone();
        let stats = state.sides[0].current_pet().effective_stats(&|_| 0.0);
        assert_eq!(stats.speed, base.speed + 15, "速度 +5/层 × 3 层 = +15");

        // 敌方层数清零后下次回合开始必须归零（不得残留旧值）
        state.sides[1].current_pet_mut().trait_buffs.remove("hitCount");
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            BianXingHuoHuaTrait.on_turn_start(&mut ctx, 0);
        }
        assert_eq!(
            state.sides[0].current_pet().trait_buffs.get("变形活画"),
            None,
            "0 层应删键（不留僵尸条目）"
        );
        let stats = state.sides[0].current_pet().effective_stats(&|_| 0.0);
        assert_eq!(stats.speed, base.speed, "0 层不得残留速度加成");
    }

    /// 镜像（双方都带变形活画）：A 有 10 层基础增益 → 双方各得 10 层速度（回声只补一次），
    /// 反复多回合**不累积**（输入只吃基础层，速度 buff 自身不递归）。
    #[test]
    fn mirror_match_echoes_once_without_runaway() {
        use crate::engine::effect_context::EngineContext;
        let mut state = create_test_battle_state();
        for side in 0..2 {
            state.sides[side].current_pet_mut().spec.trait_name = Some("变形活画".to_string());
        }
        state
            .sides[0]
            .current_pet_mut()
            .trait_buffs
            .insert("hitCount".into(), 10);

        for turn in 0..3 {
            for side in 0..2 {
                let mut ctx = EngineContext::new_status(&mut state, side);
                BianXingHuoHuaTrait.on_turn_start(&mut ctx, side);
            }
            assert_eq!(
                state.sides[0].current_pet().trait_buffs.get("变形活画").copied(),
                Some(10),
                "第 {} 回合：A 的回声 = 自身基础层 10（不累积）",
                turn + 1
            );
            assert_eq!(
                state.sides[1].current_pet().trait_buffs.get("变形活画").copied(),
                Some(10),
                "第 {} 回合：B = 敌方基础层 10（不累积）",
                turn + 1
            );
        }

        // 威力通道读「敌方当前全部增益层」（含对方速度 buff）：
        // B ← A：10 基础 + 10 速度 = 20 层；A ← B：0 基础 + 10 速度 = 10 层。
        let delta_b = BianXingHuoHuaTrait.get_power_percent_delta(&state, 1, &skill());
        assert!((delta_b - 2.0).abs() < 1e-9, "B 读 A 共 20 层应为 +200%，实际 {delta_b}");
        let delta_a = BianXingHuoHuaTrait.get_power_percent_delta(&state, 0, &skill());
        assert!((delta_a - 1.0).abs() < 1e-9, "A 读 B 共 10 层应为 +100%，实际 {delta_a}");
    }

    /// 注册表身份抽检：特性名到实现必须命中（防改名后静默变白板）。
    #[test]
    fn registered_under_official_name() {
        let reg = trait_registry_singleton();
        assert!(reg.resolve("变形活画").is_some());
    }

    /// 速度 buff 是普通增益：可被「清除增益」驱散（用户 2026-11-10 口径）。
    #[test]
    fn speed_buff_can_be_dispelled_as_positive_buff() {
        use crate::engine::effect_context::EngineContext;
        let mut state = create_test_battle_state();
        {
            // 测试桩六维默认 0，给正速度基数后才能量出 +15 / 归零
            let me = state.sides[0].current_pet_mut();
            me.spec.stats.speed = 300;
            me.spec.base_stats = me.spec.stats.clone();
        }
        state.sides[1]
            .current_pet_mut()
            .trait_buffs
            .insert("hitCount".into(), 3);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            BianXingHuoHuaTrait.on_turn_start(&mut ctx, 0);
        }
        assert_eq!(state.sides[0].current_pet().trait_buffs.get("变形活画").copied(), Some(3));
        {
            // 驱散 1 层正面增益：变形活画速度 buff 与 buffs 同池参与
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ctx.remove_positive_buffs(0, 1);
        }
        let pet = state.sides[0].current_pet();
        assert_eq!(pet.trait_buffs.get("变形活画").copied(), Some(2));
        assert_eq!(pet.effective_stats(&|_| 0.0).speed, 310, "保留两层，每层速度 +5");
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ctx.remove_positive_buffs(0, 2);
        }
        assert_eq!(
            state.sides[0].current_pet().trait_buffs.get("变形活画"),
            None,
            "变形活画速度 buff 必须能被『清除增益』驱散"
        );
        let stats = state.sides[0].current_pet().effective_stats(&|_| 0.0);
        assert_eq!(stats.speed, 300, "驱散后速度回落（300 + 0）");
    }
}
