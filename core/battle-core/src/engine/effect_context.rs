//! 效果上下文 — 通知钩子通过此接口间接修改状态。
//!
//! 混合模式核心：SkillEffect 的通知方法不再直接操作 BattleState，
//! 而是通过 EffectContext 提供的安全方法间接修改状态。
//! EngineContext 是 EffectContext 的实现，包装 &mut BattleState。

use std::collections::HashMap;

use crate::models::battle_event::BattleEvent;

use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::pet_battle_state::PetBattleState;
use crate::models::battle_state::{BattleState, InheritedSwitchInBuff, Weather};
use crate::models::skill_override::SkillOverride;
use crate::models::skill_choice::SkillChoice;
use crate::models::status_effect::StatusType;
use crate::models::buff::{BuffEntry, BuffKey, BuffType, BuffPolarity};
use crate::models::team_mark::MarkType;

/// 全部印记类型（9D-1 驱散/偷取消耗事件按类型逐一盘点用）。
const ALL_MARK_TYPES: [MarkType; 14] = [
    MarkType::Wet,
    MarkType::Dragon,
    MarkType::Charge,
    MarkType::Wind,
    MarkType::Electric,
    MarkType::Photo,
    MarkType::Attack,
    MarkType::Sprout,
    MarkType::Slow,
    MarkType::Spirit,
    MarkType::Meteor,
    MarkType::Poison,
    MarkType::Thorn,
    MarkType::DarkSurge,
];

/// 印记类型 → 协议 snake_case 串（9D-1：BattleEvent mark_type 字段串，服务端
/// wire mark_type_str_to_spec 按此表反查枚举，串必须逐字对齐）。
/// pub(crate)：回合末天气 tick（turn_end_phase_resolver 雷鸣分支）无
/// EffectContext，事件串须同源。
pub(crate) fn mark_type_str(m: MarkType) -> &'static str {
    match m {
        MarkType::Wet => "wet",
        MarkType::Dragon => "dragon",
        MarkType::Charge => "charge",
        MarkType::Wind => "wind",
        MarkType::Electric => "electric",
        MarkType::Photo => "photo",
        MarkType::Attack => "attack",
        MarkType::Sprout => "sprout",
        MarkType::Slow => "slow",
        MarkType::Spirit => "spirit",
        MarkType::Meteor => "meteor",
        MarkType::Poison => "poison",
        MarkType::Thorn => "thorn",
        MarkType::ElectricInduction => "electric_induction",
        MarkType::DarkSurge => "dark_surge",
    }
}

/// 把来源 BuffEntry 叠加进目标表（洁癖/孤傲/衡量共用）。
///
/// 同 key 合并层数并按净层数重算 polarity；层数归零则移除。
fn merge_buff_entry(map: &mut HashMap<BuffKey, BuffEntry>, key: BuffKey, src: &BuffEntry) {
    if src.stacks == 0 {
        return;
    }
    let polarity_for = |stacks: i32| {
        if stacks > 0 {
            if src.polarity == BuffPolarity::Permanent {
                BuffPolarity::Permanent
            } else {
                BuffPolarity::Positive
            }
        } else {
            BuffPolarity::Negative
        }
    };
    let new_stacks = map.get(&key).map(|e| e.stacks).unwrap_or(0) + src.stacks;
    if new_stacks == 0 {
        map.remove(&key);
    } else if let Some(entry) = map.get_mut(&key) {
        entry.stacks = new_stacks;
        entry.polarity = polarity_for(new_stacks);
    } else {
        map.insert(
            key,
            BuffEntry {
                stacks: new_stacks,
                polarity: polarity_for(new_stacks),
                parasite_source: src.parasite_source.clone(),
                duration: src.duration,
            },
        );
    }
}

/// 状态 → 中文名（日志用）。
fn status_type_zh(t: StatusType) -> &'static str {
    match t {
        StatusType::Poison => "中毒",
        StatusType::Burn => "灼烧",
        StatusType::Freeze => "冻结",
        StatusType::Parasite => "寄生",
        StatusType::Stun => "眩晕",
        StatusType::Paralysis => "麻痹",
    }
}

/// 状态免疫方系别 → 中文名（日志用）。
fn immune_type_zh(t: StatusType) -> &'static str {
    match t {
        StatusType::Poison => "毒",
        StatusType::Burn => "火",
        StatusType::Freeze => "冰",
        StatusType::Parasite => "草",
        _ => "-",
    }
}

/// 统一状态施加入口（CORR-BATTLE-012 接线）：模型层属性免疫拦截 +
/// 冻结死亡线检查（CORR-BATTLE-011 补充），三条施加路径
/// （EffectContext / add_status_to_defender / 附加状态通道）全部收敛于此，
/// 日志口径一致。返回 `false` = 被属性免疫拦截。
pub(crate) fn apply_status_checked(
    state: &mut BattleState,
    side_idx: usize,
    status_type: StatusType,
    stacks: i32,
) -> bool {
    if stacks <= 0 {
        return true;
    }
    let pet = state.sides[side_idx].current_pet_mut();
    if pet.fainted { return false; }
    let applied = pet.add_status(status_type, stacks);
    if !applied {
        let name = pet.spec.name.clone();
        state.add_log(format!(
            "  [免疫] {name} 为{}系精灵，免疫{}状态，施加无效",
            immune_type_zh(status_type),
            status_type_zh(status_type)
        ));
        return false;
    }
    // CORR-BATTLE-011 补充：冻结死亡线——获得冻结后 HP 低于线（层数×5% maxHP）
    // 即直接阵亡（置 0 + fainted，由所在阶段的标准阵亡结算接管）。
    if status_type == StatusType::Freeze {
        let pet = state.sides[side_idx].current_pet_mut();
        if pet.check_freeze_death_line() {
            let name = pet.spec.name.clone();
            state
                .add_log(format!("  [冻结] {name} 获得冻结后血量低于冻结死亡线,直接阵亡"));
        }
    }
    true
}

/// 天气 → 协议串（9D-2：对齐 wire weather_str_to_spec 输入；过期向已发 "none"）。
fn weather_str(w: Weather) -> &'static str {
    match w {
        Weather::None => "none",
        Weather::Snow => "snow",
        Weather::Sandstorm => "sandstorm",
        Weather::Rain => "rain",
        Weather::Thunder => "thunder",
        Weather::Dreamland => "dreamland",
    }
}

/// 效果上下文 trait — 提供安全的间接状态修改方法。
pub trait EffectContext {
    fn battle_rules(&self) -> &crate::balance::BattleRules {
        static LEGACY: crate::balance::BattleRules = crate::balance::BattleRules::UPSTREAM;
        &LEGACY
    }

    fn snow_freeze_stacks(&self) -> i32 {
        self.battle_rules().snow_freeze_stacks()
    }

    /// 确定性伪随机种子（CORR-BATTLE-001：回合号 + 实例 ID + 盐，见
    /// [crate::engine::pseudo_random]）。取点 = `seed % len`；概率判定 =
    /// `seed % n == 0`；同回合多次抽取须把变化量（循环序号/技能槽位）混入 salt。
    fn pseudo_seed(&self, salt: u64) -> u64;

    /// 施加能力等级变化（buff）。
    fn apply_buff(&mut self, side: usize, stat: &str, delta: i32);
    
    /// 读取指定精灵的咕噜球类型（"契约的形状"入场效果用；无球/非契约精灵为 None）。
    fn get_ball_type(&self, side: usize, pet_idx: usize) -> Option<crate::models::ball_type::BallType>;
    
    /// 读取指定精灵名称（入场效果日志用）。
    fn get_pet_name(&self, side: usize, pet_idx: usize) -> Option<String>;

    /// 读取指定 side **当前出战精灵**名称（特性日志用；无该侧 → None）。
    fn get_current_pet_name(&self, side: usize) -> Option<String> {
        let _ = side;
        None
    }

    /// 读取指定 side 当前精灵 **runtime 槽位**上的技能名。
    ///
    /// 供「按槽位定位 → 按技能名施加冷却」的调用方转换（威慑打断传入的是
    /// 被打断技能的槽位索引）。越界/无该侧 → None。
    fn get_skill_name_at(&self, side: usize, skill_index: i32) -> Option<String> {
        let _ = (side, skill_index);
        None
    }

    /// 读取指定 side 当前精灵某技能（按名）的传动号位（槽位序，0 基）。
    ///
    /// 1/3 号位条件判定用（啮合传递/相位移动等）。语义对齐传感器先例：
    /// spec 索引 → skill_slot_order 中的位置；技能不在 spec.skills
    ///（变形/额外技能）或不在当前槽位顺序中 → None。
    fn get_skill_slot_position(&self, _side: usize, _skill_name: &str) -> Option<usize> {
        None
    }

    /// 读取指定 side 当前精灵的基础属性（"attack"/"magic_attack"/"defense" 等，
    /// spec.stats 口径；特性构造自适应技能用，ADR-108 P0-3 愿力冲击双攻取高）。
    fn get_pet_stat(&self, _side: usize, _stat: &str) -> Option<i32> {
        None
    }

    /// 读取指定 side 当前精灵本回合已生效的受伤倍率（减伤乘算叠加用）。
    fn get_damage_multiplier(&self, _side: usize) -> Option<f64> {
        None
    }
    
    /// 施加异常状态。
    fn add_status(&mut self, side: usize, status_type: StatusType, stacks: i32);

    /// 扣减异常状态层数（消耗型效果用，如「蚀刻」中毒→中毒印记）。
    ///
    /// 返回实际扣减层数；层数归零时移除条目。默认空实现
    /// （测试桩无语义），引擎实现写 [PetBattleState::consume_status_stacks]。
    fn consume_status_stacks(
        &mut self,
        side: usize,
        status_type: StatusType,
        stacks: i32,
    ) -> i32 {
        let _ = (side, status_type, stacks);
        0
    }

    /// 施加异常状态并记录来源方（`source_side` 当前精灵的 spec.id）。
    ///
    /// 仅对 [StatusType::Parasite] 有语义差异：寄生 tick 需按来源回复
    /// （heal_parasiter 按 parasited_by 匹配）。默认实现退化为 [Self::add_status]
    /// （来源未记录），引擎实现负责写入。
    fn add_status_with_source(&mut self, side: usize, status_type: StatusType, stacks: i32, _source_side: usize) {
        self.add_status(side, status_type, stacks);
    }

    /// 冻结触发的全技能能耗修正（ADR-108 P0-1，回合作用域）。
    ///
    /// 持有「捉迷藏/抓到你了」方每次**使敌方获得冻结**（施加事件）时对受方
    /// +delta（固定值，不按层数叠加）；回合末与换下场清零。默认空实现
    /// （测试桩无语义），引擎实现写 [PetBattleState::freeze_energy_cost_delta_this_turn]。
    fn add_freeze_energy_cost(&mut self, side: usize, delta: i32) {
        let _ = (side, delta);
    }

    /// 回复生命（不超过 max_hp）。
    fn heal(&mut self, side: usize, amount: i32);

    /// 回复指定 side / pet_idx 精灵的生命（含场下精灵）。
    ///
    /// 返回实际回复量。默认空实现（测试桩无语义）。
    fn heal_by_pet_idx(&mut self, side: usize, pet_idx: usize, amount: i32) -> i32 {
        let _ = (side, pet_idx, amount);
        0
    }
    
    /// 获得能量（不超过 energy_cap）。
    fn gain_energy(&mut self, side: usize, amount: i32);
    
    /// 设置指定 side 当前精灵的"下回合能量回复减少量"（入梦）。
    ///
    /// 写入待生效值：施加回合不立即入账，由回合末全局清理提升为
    /// [crate::models::pet_battle_state::PetBattleState::next_turn_energy_recovery_delta]
    /// 后，在敌方"下回合"内所有 gain_energy 入口生效（最小到 0），
    /// 下回合结束回合末清理自动清除（一次性）。换人时由 clear_default_buffs 重置。
    fn set_next_turn_energy_recovery_delta(&mut self, side: usize, delta: i32);
    
    /// 消耗能量。
    fn lose_energy(&mut self, side: usize, amount: i32);

    /// Transfer only the amount actually removed. Gains may be capped.
    fn steal_energy_from(&mut self, side: usize, target: usize, amount: i32) -> i32 {
        let before = self.get_energy(target);
        self.lose_energy(target, amount.min(before).max(0));
        let taken = (before - self.get_energy(target)).max(0);
        if taken > 0 {
            self.gain_energy(side, taken);
            self.on_successful_theft(side);
        }
        taken
    }
    fn on_successful_theft(&mut self, _side: usize) {}
    
    /// 设置本回合受伤倍率。
    fn set_damage_multiplier(&mut self, side: usize, multiplier: f64);
    
    /// 设置换人标记。
    fn set_switch_out(&mut self, side: usize);
    
    /// 快照当前精灵的正向 buffs 到 side 的继承槽位（击鼓传花）。
    ///
    /// 对齐 Dart applyStatusEffect：buffs 中 polarity != Negative 的条目 →
    /// inherited_stat_buffs；permanent_buffs 中 polarity != Negative 的条目 →
    /// inherited_permanent_buffs。新精灵入场时由 apply_inherited_stat_buffs 一次性继承。
    fn snapshot_positive_buffs_to_inherited(&mut self, side_idx: usize);

    /// 设置指定 side 的离场继承入场 buff（一次性，换入时经
    /// apply_inherited_switch_in_buff 消费后语义清空）。
    /// 消费方：吉利丁片/茶多酚/美拉德反应等离场特性（对齐 Dart
    /// `side.inheritedSwitchInBuff = InheritedSwitchInBuff(...)`）。
    fn set_inherited_switch_in_buff(
        &mut self,
        _side: usize,
        _buff: crate::models::battle_state::InheritedSwitchInBuff,
    ) {
    }
    
    /// 设置新精灵入场能量回复（加大功率，energyRecovery=8）。
    ///
    /// 对齐 Dart inheritedSwitchInBuff.energyRecovery，入场时一次性回复。
    fn set_inherited_switch_in_energy_recovery(&mut self, side_idx: usize, energy: i32);
    
    /// 设置先手值修正。
    fn set_priority_delta(&mut self, side: usize, delta: i32);
    
    /// 设置锁血标记。
    fn enable_blood_guard(&mut self, side: usize);
    
    /// 设置下次技能免蓄力。
    fn set_next_skill_no_charge(&mut self, side: usize);
    
    /// 设置下次攻击固定威力加成。
    fn set_next_attack_power_bonus(&mut self, side: usize, bonus: i32);

    /// 设置下次攻击威力倍率（如"持续高温"应对成功后 ×2）。
    ///
    /// 一次性：引擎在攻击技能结算前读取并清除（仅 multiplier > 0 时应用）。
    fn set_next_attack_power_multiplier(&mut self, side: usize, multiplier: f64);

    /// 读取被击败精灵的中毒层数快照（None = 无中毒/非击败场景）。
    ///
    /// 对齐 Dart PhaseContext.defeatedPetPoisonStacks：引擎在阵亡结算换人前
    /// 捕获，供感染病（apply_on_defeat_enemy）转化为敌方队伍中毒印记——
    /// 击败触发时防守方 current_pet 已换为替补，current_pet 上读不到原精灵。
    fn get_defeated_pet_poison_stacks(&self) -> Option<i32>;
    
    /// 设置换人锁定回合数。
    fn set_switch_lock(&mut self, side: usize, turns: i32);

    /// 读取指定 side 当前精灵的战斗内有效等级（运行时覆写优先，回退 spec.level；
    /// ADR-202 B3 等级系）。默认 60（测试桩无语义）。
    fn get_battle_level(&self, _side: usize) -> i32 {
        self.battle_rules().param_i32(914, 60)
    }

    /// 设置指定 side 当前精灵的战斗内等级（绝对值，写 level_override；恶龙的奢望入场 +39 用）。
    /// 默认空实现（测试桩无语义）。
    fn set_level(&mut self, _side: usize, _level: i32) {}

    /// 相对调整指定 side 当前精灵的战斗内等级（荒芜之噬击败 +20 / 恶龙的奢望回合末 -10）。
    /// 默认空实现（测试桩无语义）。
    fn add_level(&mut self, _side: usize, _delta: i32) {}

    /// 读取指定 side 当前精灵的等级永久加成覆写（ADR-338 ②；None = 未初始化——
    /// 恶龙的奢望「首次入场一次性 +39」的判据）。
    fn get_level_override(&self, _side: usize) -> Option<i32> {
        None
    }

    /// 降级层增减（ADR-338 ③：恶龙的奢望回合末 +1 层；每层 −10 级见
    /// [crate::models::pet_battle_state::PetBattleState::LEVEL_PER_DOWN_STACK]）。
    /// **ADR-344：降级层不是减益**，只走本通道，不与 buff 管线互通。
    /// 默认空实现（测试桩无语义）。
    fn add_level_down(&mut self, _side: usize, _stacks: i32) {}
    
    fn add_permanent_stat(&mut self, _side: usize, _stat: BuffType, _stacks: i32) {}

    /// 增加萌化层数。
    fn add_moe_stacks(&mut self, side: usize, stacks: i32);

    /// 对指定 side / pet_idx 精灵施加萌化层数（含场下精灵，迎宾等换入场景用）。
    ///
    /// 走 `moe_cap` + `apply_devolution_by` 的形态/上限规则；场下目标不做
    /// `on_before_moe_gain` 拦截（拦截语义只定义在当前出战精灵）。
    /// 默认空实现（测试桩无语义）。
    fn add_moe_stacks_by_pet_idx(&mut self, side: usize, pet_idx: usize, stacks: i32) {
        let _ = (side, pet_idx, stacks);
    }
    
    /// 添加特性 buff。
    fn add_trait_buff(&mut self, side: usize, name: &str, stacks: i32);
    
    /// 设置天气。
    fn set_weather(&mut self, weather: Weather, turns: i32);

    /// 追加战斗日志（对齐 Dart state.addLog，供钩子记录效果明细）。
    fn add_log(&mut self, message: String);
    
    /// 清除指定 side 的所有印记，返回清除的印记层数。
    fn clear_all_marks(&mut self, side: usize) -> i32;
    
    /// 清除双方所有印记，返回清除的印记总层数。
    fn clear_all_marks_both(&mut self) -> i32;
    
    /// 移除防守方 N 个正面 buff。
    fn remove_positive_buffs(&mut self, side: usize, count: i32);
    
    /// 移除防守方 1 个正面 buff。
    fn remove_one_positive_buff(&mut self, side: usize);
    
    /// 只保留自身正面 buff（移除所有负面 buff），**并清除全部异常状态**
    ///（CORR-BATTLE-021：洗礼类驱散含异常状态，冻结可被主动清除）。
    fn keep_only_positive_buffs(&mut self, side: usize);
    
    /// 敌方负面 buff 层数翻倍。
    fn double_negative_buffs(&mut self, side: usize);
    
    /// 敌方正面 buff 转中毒。
    fn convert_positive_buffs_to_poison(&mut self, side: usize);
    
    /// 敌方烧伤层数翻倍。
    fn double_burn_stacks(&mut self, side: usize);
    
    /// 将自身 HP 调整为与敌方相同比例。
    fn set_hp_to_ratio(&mut self, side: usize, ratio: f64);

    /// 交换两只精灵的当前生命百分比（瞳中倒影）。
    ///
    /// 任一方已阵亡（HP<=0）时不做交换，避免复活；换后各自按 max_hp 重算并
    /// 钳在 `[1, max_hp]`。默认空实现（测试桩无语义）。
    fn swap_hp_ratio(&mut self, side_a: usize, idx_a: usize, side_b: usize, idx_b: usize) {
        let _ = (side_a, idx_a, side_b, idx_b);
    }
    
    /// 后备精灵获得能量。
    fn gain_energy_backup(&mut self, side: usize, amount: i32);
    
    /// 获取敌方索引。
    fn opponent_index(&self, side: usize) -> usize;

    /// 指定 side 是否为本回合的应对成功方（`phase_context.counter_success_side`）。
    /// 供需要区分「应对成功变体」与普通施放的效果查询（如不可接触 / 跌落）。
    fn is_counter_success_side(&self, side: usize) -> bool;
    
    /// 获取指定 side 当前精灵的 max_hp。
    fn get_max_hp(&self, side: usize) -> i32;
    
    /// 获取指定 side 当前精灵的 current_hp。
    fn get_current_hp(&self, side: usize) -> i32;
    
    /// 获取指定 side 当前精灵的能量。
    fn get_energy(&self, side: usize) -> i32;
    
    /// 获取指定 side 剩余生命格（魔力值）。
    ///
    /// 用于「图书守卫者」这类按己方生命格判定的入场快照型特性
    /// （生命格 == 1 时入场获得增益）。
    fn get_lives(&self, side: usize) -> i32;

    /// 获取指定 side 当前精灵的中毒层数。
    fn get_poison_stacks(&self, side: usize) -> i32;
    
    /// 获取指定 side 当前精灵的烧伤层数。
    fn get_burn_stacks(&self, side: usize) -> i32;
    
    /// 获取指定 side 当前精灵的冰冻层数。
    fn get_freeze_stacks(&self, side: usize) -> i32;
    
    /// 获取指定 side 当前精灵的正面 buff 总层数。
    fn get_positive_buff_stacks(&self, side: usize) -> i32;
    
    /// 获取指定 side 当前精灵的负面 buff 总层数。
    fn get_negative_buff_stacks(&self, side: usize) -> i32;

    /// 获取指定 side 当前精灵的**增益层数**（官方术语 `desc_1012`）。
    ///
    /// 与 [`crate::models::pet_battle_state::PetBattleState::gain_layer_stacks`] 同源
    /// （单一实现，L1-016）：能力等级 / 技能威力 / 吸血 / 连击数 / 连击翻倍 / 降低能耗
    /// 的正向层数之和；减益、印记、特性私有层数不计。特性在回合开始把「敌方增益层数」
    /// 写进自身速度通道时使用（变形活画）。测试桩无语义 ⇒ 默认 0。
    fn get_gain_layer_stacks(&self, _side: usize) -> i32 {
        0
    }

    /// 获取指定 side 当前精灵的**基础增益层数**（不含变形活画速度 buff 自身）。
    ///
    /// 变形活画速度通道用它作输入，避免「速度 buff → 层数 → 速度 buff」自引用
    /// （ADR-339 D2）。默认 0。
    fn get_gain_layer_stacks_base(&self, _side: usize) -> i32 {
        0
    }
    
    /// 获取选择技能使用次数。
    fn get_choice_skill_use_count(&self, side: usize) -> i32;
    
    /// 重置选择技能使用次数。
    fn reset_choice_skill_use_count(&mut self, side: usize);
    
    /// 获取 0 能耗技能数量。
    fn get_zero_cost_skill_count(&self, side: usize) -> i32;
    
    /// 获取技能总能耗。
    fn get_skill_energy_cost_sum(&self, side: usize) -> i32;
    
    /// 获取后备精灵数量及能量。
    fn get_backup_pets_info(&self, side: usize) -> Vec<(usize, i32, bool)>;
    
    /// 获取当前天气。
    fn get_weather(&self) -> Weather;
    
    /// 获取实际伤害值。
    fn get_actual_damage(&self) -> i32;
    
    /// 设置实际伤害值（用于 handle_after_damage）。
    fn set_actual_damage(&mut self, damage: i32);
    
    /// 获取指定 side 的 trait_buff 层数。
    fn get_trait_buff_stacks(&self, side: usize, name: &str) -> i32;

    /// 本回合应对类型（技能阶段应对成功后由引擎填入；回合末清空）。
    ///
    /// 供「腾挪/保卫/好象坏象」等按应对类型分支的特性查询
    ///（对齐 Dart `state.phaseContext.lastCounterType`）。
    fn get_last_counter_type(&self) -> Option<crate::models::counter_type::CounterType> {
        None
    }

    /// 该侧当前精灵是否**可**正向进化（有目标形态且未转化过）。
    ///
    /// 对齐 Dart 特性前置判定 `spec.evolutionForm != null && !isEvolutionTransformed`。
    fn can_evolve_to_evolution_form(&self, side: usize) -> bool {
        let _ = side;
        false
    }

    /// 正向进化原子操作（腾挪/保卫/好象坏象三特性共用）。
    ///
    /// 效果（对齐 Dart 三特性尾段，用户确认口径）：
    /// - 形态跃迁（种族值/名称/属性/特性切换 + maxHp 重算，见
    ///   [crate::models::pet_battle_state::PetBattleState::transform_to_evolution_form]）
    /// - 回满 HP 与能量（**按能量上限**——官方文本「回满状态」；Dart 常量 10 对齐，
    ///   Rust cap-aware 以兼容多人宿舍类上限覆写）
    /// - 产出 [crate::models::battle_event::BattleEvent::FormTransform]（UI 形态转化动画）
    /// - 日志（[label] = 特性名）
    ///
    /// 返回是否实际转化（无目标形态 / 已转化 → false，调用方据此跳过后续副作用）。
    /// **不触发** on_leader_transform（用户确认：正向进化非首领化）。
    fn apply_evolution_transform(&mut self, _side: usize, _label: &str) -> bool {
        false
    }
    
    /// 移除指定 side 的 trait_buff。
    fn remove_trait_buff(&mut self, side: usize, name: &str);
    
    /// 判断指定 side 是否拥有激活标记（activeSkillMarks，如"嗜痛"）。
    fn has_active_skill_mark(&self, side: usize, name: &str) -> bool;
    
    /// 为指定 side 添加激活标记（activeSkillMarks，如"嗜痛"）。
    ///
    /// 与 Dart 端 [PetBattleState.activeSkillMarks] 语义一致：仅作存在性
    /// 判断，不参与 buff 聚合/驱散；换人时由 clearTraitBuffs 清除。
    fn add_active_skill_mark(&mut self, side: usize, name: &str);

    /// 递增指定 side 当前精灵的翼系技能使用计数（疾风涡轮用）。
    fn increment_wing_skill_count(&mut self, side: usize);

    /// 读取指定 side 当前精灵的翼系技能使用计数（疾风涡轮用）。
    fn get_wing_skill_count(&self, side: usize) -> i32;

    /// 读取指定 side 的技能系别累计使用次数（ADR-042 基建，结晶水等用）。
    ///
    /// 数据源为 [crate::models::battle_state::BattleState::skill_type_use_counts]，
    /// 由技能解析入口单点累计（含 status/defense/attack 全类别）。
    fn get_skill_type_use_count(&self, side: usize, element: &str) -> i32;

    /// 读取指定 side 已累计使用过的**不同系别**数量（ADR-042 基建，旧玩具用）。
    fn get_distinct_skill_type_count(&self, side: usize) -> i32;

    /// 上回合双方是否使用过指定系别的技能（ADR-042 基建，奇点/星火/掠影/麦芒/信息素用）。
    fn last_turn_skill_types_contain(&self, element: &str) -> bool;

    /// 统计指定 side 队伍中全部精灵的**不同属性**数量（分光用，读精灵 spec.types）。
    fn count_team_distinct_types(&self, side: usize) -> i32;

    /// 指定 side **全部**精灵（含场下）失去能量（小型打劫用，下限钳 0）。
    fn lose_energy_all_pets(&mut self, side: usize, amount: i32);

    /// 技能永久覆写值 power_delta 清零（暖阳「使用后重置」用）。
    fn reset_skill_power_delta(&mut self, side: usize, skill_name: &str);

    /// 将指定 side 当前精灵的**属性增益**（Typed 能力阶段正档）原地取反为对应减益
    /// （掉包用）。返回取反的条目数；Positive{} 特殊增益（吸血/连击等）不处理。
    fn invert_positive_stat_buffs(&mut self, side: usize) -> i32;

    /// 指定精灵直接增加能量（**不受上限钳制**，盗魂铃「可突破上限」用）。
    fn add_energy_uncapped_by_pet_idx(&mut self, side: usize, pet_idx: usize, amount: i32);

    /// 读取指定 side 最近一次使用过的技能（翻垃圾桶用，ADR-042 基建追踪）。
    fn get_last_used_skill_of(&self, side: usize) -> Option<crate::models::battle_skill_spec::BattleSkillSpec>;

    /// 用源技能填充指定精灵的**未携带空槽**（翻垃圾桶用）：写入 skill_replacements
    /// 的空槽索引（能耗按 cost_delta 调整，下限 0）。返回填充的槽数。
    fn fill_empty_skill_slots(
        &mut self,
        side: usize,
        pet_idx: usize,
        source: &crate::models::battle_skill_spec::BattleSkillSpec,
        cost_delta: i32,
    ) -> i32;

    /// 按每 mark 层传动取出当前精灵累计的传动消耗（风速仪「每累计传动 8」用）。
    /// 返回可兑换的印记层数（向下取整），余数保留在累计值中。
    fn drain_transmission_marks(&mut self, side: usize, per_mark: i32) -> i32;

    /// 读取指定 side **当前在场**精灵的特性名（铭记于月亮窃取判定用）。
    fn get_trait_name_of(&self, side: usize) -> Option<String>;

    /// 覆写指定 side **当前在场**精灵的特性名（对齐首领变换 spec 覆写先例）。
    fn set_trait_name_of(&mut self, side: usize, name: String);

    /// 追加叠加特性到指定 side 当前精灵（CORR-BATTLE-004，铭记于月亮窃取用）。
    ///
    /// 与主特性并存同时生效；与主特性或既有叠加列表同名时**不重复追加**。
    /// 返回是否实际追加。
    fn add_stolen_trait(&mut self, side: usize, name: String) -> bool;

    /// 读取指定 side 当前精灵的叠加特性列表（判定去重用）。
    fn get_stolen_traits(&self, side: usize) -> Vec<String>;

    /// 授予指定 side 当前精灵指定技能「迅捷」（ADR-042 基建：惊鸿一瞥/月影交错用）。
    /// 主动换人入场时经 check_swift 消费（对齐 is_swift 技能语义）。
    fn set_skill_swift_granted(&mut self, side: usize, skill_name: &str);

    /// 授予指定 side 当前精灵**全部携带技能**「迅捷」（ADR-042 基建：惊鸿一瞥
    /// 「自己获得迅捷」用）；入场时经 check_swift 释放首个可用技能并逐技能消费。
    fn set_all_skills_swift_granted(&mut self, side: usize);

    /// 授予指定 side 当前精灵指定技能**永久**迅捷（起飞加速 / 相争
    /// 「本场战斗首次使用的技能获得迅捷」用）。
    ///
    /// 与 [Self::set_skill_swift_granted] 的区别：check_swift 释放后**不消费**，
    /// 整场常驻（用户 2026-11-07 口径：首次用过后永久带迅捷）。默认空实现。
    fn set_skill_permanent_swift_granted(&mut self, _side: usize, _skill_name: &str) {}

    /// 当前精灵是否已获得过「永久迅捷」（本场首次使用是否已发生）。
    /// 默认 false（测试桩）。
    fn has_permanent_swift_grant(&self, _side: usize) -> bool {
        false
    }

    /// 设置指定 side 当前精灵的幻系附加伤害倍率（ADR-042 基建，重组用）。
    /// 覆盖语义：后设覆盖前设。None 入参不允许（清除走消费）。
    fn set_pending_phantom_rider(&mut self, side: usize, multiplier: f64);

    /// 设置指定 side 下次换人入场的登场状态名（ADR-042 基建，观测者效应用）。
    /// 入场时写入入场精灵 traitBuffs 具名标记（同木桶戏法模式）后清除。
    fn set_pending_entry_state(&mut self, side: usize, state_name: String);

    /// 读取当前天气剩余回合数（汇流「雨天的回合数延长」用）。
    fn get_weather_turns(&self) -> i32;

    /// 延长指定天气的剩余回合数（仅当前天气匹配时生效，汇流用）。
    fn extend_weather(&mut self, weather: Weather, extra_turns: i32);

    /// 查询指定精灵是否曾经入场过（ADR-042 基建，结晶水等「首次入场」判定用）。
    fn has_pet_ever_entered(&self, side: usize, pet_idx: usize) -> bool;

    /// 统计同侧队伍中指定系别的队友数量（含阵亡，不含自己）。
    fn count_teammates_with_type(&self, side: usize, pet_idx: usize, element: &str) -> i32;
    
    /// 获取预测的敌方最大 incoming 伤害。
    fn get_predicted_max_incoming_damage(&self, side: usize) -> i32;

    /// 回合开始「敌方技能是否足够击败自己」的共享判定（哨兵/预警/先知）。
    ///
    /// 实际实现效果：①预测最大 incoming 伤害 >= 当前 HP 即视为致死；
    /// ②若当前已冻结（>0 层）且为雪天，回合末还会 +2 层冻结，冻结死亡线
    /// = maxHp × 层数 × 5%，伤害后 HP 低于该线同样直接阵亡（`<` 边界，
    /// 与 check_freeze_death_line 一致）。
    /// ADR-571 续修实证（375124 T8）：绒光优优 HP280、6 层冻结、雪天、敌方
    /// 暴风雪预测 154，回合末冻线 (6+2)×5%×342=136，154+136>280 ⇒ 哨兵应
    /// 触发（观测速度 304=254+50，行动后脱离 → 我方换飞飞钥吃 44 伤害）。
    fn would_incoming_damage_defeat(&self, side: usize) -> bool {
        let predicted = self.get_predicted_max_incoming_damage(side);
        let hp = self.get_current_hp(side);
        if predicted >= hp {
            return true;
        }
        let freeze = self.get_freeze_stacks(side);
        if freeze > 0 {
            let projected = freeze + if self.get_weather() == Weather::Snow {
                self.snow_freeze_stacks()
            } else {
                0
            };
            let floor = i64::from(self.battle_rules().freeze_line(self.get_max_hp(side), projected));
            return (predicted as i64) + floor > hp as i64;
        }
        false
    }
    
    /// 获取血脉系别（bloodline_element）。
    fn get_bloodline_element(&self, side: usize, pet_idx: usize) -> Option<String>;
    
    /// 获取血脉类型（bloodline_type）。
    fn get_bloodline_type(&self, side: usize, pet_idx: usize) -> Option<String>;
    
    /// 添加印记。
    fn add_mark(&mut self, side: usize, mark_type: MarkType, stacks: i32);
    
    /// 获取指定 side 和 pet_idx 的 trait_buff 层数。
    fn get_trait_buff_stacks_by_pet_idx(&self, side: usize, pet_idx: usize, name: &str) -> i32;
    
    /// 设置指定 side 和 pet_idx 的 trait_buff。
    fn set_trait_buff_by_pet_idx(&mut self, side: usize, pet_idx: usize, name: &str, stacks: i32);
    
    /// 获取指定 side 和 pet_idx 的当前 HP。
    fn get_current_hp_by_pet_idx(&self, side: usize, pet_idx: usize) -> i32;
    
    /// 获取指定 side 和 pet_idx 的最大 HP。
    fn get_max_hp_by_pet_idx(&self, side: usize, pet_idx: usize) -> i32;
    
    /// 对指定 side 和 pet_idx 造成伤害。
    fn take_damage_by_pet_idx(&mut self, side: usize, pet_idx: usize, amount: i32);

    /// 对指定 side 的当前出战精灵造成伤害（经 take_damage，可触发阵亡标记）。
    fn damage_current_pet(&mut self, side: usize, amount: i32);
    
    /// 统计同侧其他精灵的萌化层数总和。
    fn count_ally_moe_stacks(&self, side: usize, pet_idx: usize) -> i32;
    
    /// 获取本方（side）传动位置变化的技能 ID 列表（P1-10 契约：按侧读取）。
    fn get_last_transmission_changes(&self, side: usize) -> Vec<String>;
    
    /// 添加机械变式能耗减免（key = 技能 id，逐技能累积）。
    fn add_mechanical_variant_reduction(&mut self, side: usize, skill_id: &str, amount: i32);
    
    /// 获取当前回合数。
    fn get_turn(&self) -> i32;
    fn kingdom_night(&self) -> bool { false }
    fn defeated_trait(&self, side: usize) -> Option<String> { self.get_trait_name_of(side) }
    
    /// 设置阵亡回合。
    fn set_fainted_turn(&mut self, side: usize, turn: i32);
    
    /// 对指定 side 和 pet_idx 的精灵回复能量。
    fn gain_energy_by_pet_idx(&mut self, side: usize, pet_idx: usize, amount: i32);
    
    /// 获取当前技能阶段先手方索引。
    fn get_current_skill_first_idx(&self) -> Option<usize>;
    
    /// 统计指定精灵技能列表中指定系别的技能数量。
    fn count_skills_of_type(&self, side: usize, pet_idx: usize, element: &str) -> i32;
    
    /// 设置敌方指定技能的冷却回合数。
    /// 施加技能冷却（**按技能名**，累加语义）。
    ///
    /// 用户 2026-09-25 裁定：①按技能身份而非槽位（传动会移位）；②默认叠加
    /// （多来源同回合施加 = 累加）；③「N 回合冷却」= 施加回合 a 之后连续 N 回合
    /// 不可用（第 a+N+1 回合可用）——施加回合末的 tick 跳过该技能。
    fn add_skill_cooldown(&mut self, side: usize, skill_name: &str, turns: i32);
    
    /// 对指定 side 和 pet_idx 的精灵施加 buff。
    fn apply_buff_by_pet_idx(&mut self, side: usize, pet_idx: usize, stat: &str, delta: i32);
    
    /// 对自身已获得的 buff 按 key 额外增加层数。
    fn apply_buff_delta(&mut self, side: usize, key: &str, delta: i32);

    /// 把 from 精灵的 `buffs` + `permanent_buffs` + `permanent_debuffs` **叠加**
    /// 到 to 精灵（洁癖/孤傲的离场继承）。
    ///
    /// 同 key 合并层数、按净层数重算 polarity；不复制状态效果、trait_buffs、
    /// skill_overrides。返回合并的条目数。默认空实现。
    fn transfer_buffs(
        &mut self,
        _from_side: usize,
        _from_idx: usize,
        _to_side: usize,
        _to_idx: usize,
    ) -> i32 {
        0
    }

    /// 复制敌方当前精灵的正向 buffs / permanent_buffs 到自己当前精灵（衡量入场）。
    ///
    /// 返回复制条目数。默认空实现。
    fn copy_positive_buffs(&mut self, _from_side: usize, _to_side: usize) -> i32 {
        0
    }

    /// 按 `on_stat_buff_gained` 的通知标签，把来源方对应增益复制给目标方
    /// （衡量「敌方获得增益自己也获得」）。标签匹配同 `with_stat_buff_callback`
    /// 的口径（Typed 用 BuffType Debug 名，其余用完整 Debug 串）。
    /// 默认 false。
    fn copy_buff_by_label(
        &mut self,
        _from_side: usize,
        _to_side: usize,
        _label: &str,
        _delta: i32,
    ) -> bool {
        false
    }

    /// 把指定 side 当前精灵已有减益的层数增加 `amount`（灰色肖像）。
    ///
    /// 只放大负向条目（`buffs` 中 polarity=Negative 与 `permanent_debuffs`），
    /// 返回放大的条目数。默认空实现。
    fn amplify_negative_buffs(&mut self, _side: usize, _amount: i32) -> i32 {
        0
    }

    /// 统计己方队伍「完整使用选择技能」次数（明+暗各 1 次 = 1 次）。
    ///
    /// 逐精灵逐技能取 `min(light, dark)` 后求和（猫精灵的礼物入场锁定）。
    /// 默认 0。
    fn count_complete_choice_uses(&self, _side: usize) -> i32 {
        0
    }
    
    /// 添加奉献（指定类型，队伍级，换人不消失）。
    fn add_devotion(&mut self, side: usize, devotion_type: crate::models::devotion_type::DevotionType, count: i32);

    /// 读取指定 side 的指定类型奉献层数。
    fn get_devotion_stacks(&self, side: usize, devotion_type: crate::models::devotion_type::DevotionType) -> i32;

    /// 己方队伍获得 count 次随机奉献（从 DevotionType::all() 中随机选取，可重复）。
    fn grant_random_devotion(&mut self, side: usize, count: i32);

    /// 读取当前选择技能的明/暗分支（供 on_after_skill_used 等无 choice 参数的钩子查询）。
    fn get_current_skill_choice(&self) -> Option<crate::models::skill_choice::SkillChoice>;
    fn active_cost_delta(&self, _side: usize) -> Option<i32> { None }
    fn timed_cost_on_slots(&mut self, _side: usize, _selected: Option<bool>, _amount: i32) {}

    /// 获取指定 side 当前精灵的萌化层数。
    fn get_moe_stacks(&self, side: usize) -> i32;

    /// 对指定 side 的技能永久覆写值中 power_delta 累加 delta。
    /// 读取指定 side 当前精灵某技能的永久能耗覆写值（skillOverrides[名].costDelta）。
    ///
    /// ADR-202 B2 新增读取通道（此前仅有累加通道，续杯「能耗每-1额外获得50%」
    /// 需在施放时读取自身净减耗）。默认 0（测试桩无语义）。
    fn get_skill_cost_delta(&self, _side: usize, _skill_name: &str) -> i32 {
        0
    }

    /// 读取指定 side 当前精灵的**逐宠累计消耗能量**（ADR-305「碎银」）。
    ///
    /// 口径：本场该精灵每次技能施放的实际扣除量累加（`cumulative_energy_spent`），
    /// **换人不重置**（用户 2026-11-10 裁定「计数主体 = 这只精灵，换下场后再上场
    /// 消耗能量继续计数」）。与 `BattleState.total_energy_spent`（全场累计）区分。
    /// 默认 0（测试桩无语义）。
    fn get_cumulative_energy_spent(&self, _side: usize) -> i32 {
        0
    }

    /// 读取指定 side 当前精灵的「下回合末延迟回复能量」（ADR-305「冥暗诅咒」）。
    fn get_delayed_gain_energy(&self, _side: usize) -> i32 {
        0
    }

    /// 设置/清空「下回合末延迟回复能量」（ADR-305「冥暗诅咒」：0 = 取消，应对防御时用）。
    fn set_delayed_gain_energy(&mut self, _side: usize, _amount: i32) {}

    fn add_skill_power_delta(&mut self, side: usize, skill_name: &str, delta: i32);

    /// 气沉丹田通道（CORR-BATTLE-012 补接，对齐 Dart counterCostDelta）：
    /// 应对成功时向本技能 override 累积能耗减量（负值），参与有效能耗计算；
    /// 使用本体技能后由效果侧重置为 0。
    fn add_skill_counter_cost_delta(&mut self, side: usize, skill_name: &str, delta: i32);

    /// 重置指定技能 override 的 counter_cost_delta（气沉丹田被使用时消费）。
    fn reset_skill_counter_cost_delta(&mut self, side: usize, skill_name: &str);

    /// 设置指定精灵的木桶隐藏状态（CORR-BATTLE-012 批E-⑤ 补接，
    /// 对齐 Dart 木桶戏法 onSwitchOut 写 newPet.isConcealed；
    /// 此前 EffectContext 无写入通道，特性只能空标记）。
    fn set_pet_concealed(&mut self, side: usize, pet_idx: usize, concealed: bool);

    /// 设置指定精灵的伪装标记（博物「识破/解除伪装」）。
    /// 默认空实现（测试桩无语义）。
    fn set_pet_disguised(&mut self, side: usize, pet_idx: usize, disguised: bool) {
        let _ = (side, pet_idx, disguised);
    }

    /// 安可标记（CORR-BATTLE-012 批E-① 补接，对齐 Dart
    /// `pendingAnKeSwitch`）：光系技能使用后置位，引擎步骤 9.5 检测并
    /// 执行瞬时自换（perform_instant_switch_out_and_in）。
    fn set_pending_an_ke_switch(&mut self, side: usize, value: bool);

    /// 对指定 side 的技能永久覆写值中 hit_count_delta 累加 delta。
    fn add_skill_hit_count_delta(&mut self, side: usize, skill_name: &str, delta: i32);

    /// 设置本回合额外传动次数（轮班暗分支用，P1-10 F7）。
    ///
    /// 对齐 Dart `setExtraTransmission(skill, extra)`：按 [skill] 在当前槽位顺序
    /// （skill_slot_order）中的号位记录 `extra_transmission_position`，并累加次数；
    /// 技能不在 spec.skills（extraSkills）或不在当前槽位时静默跳过（不累积）。
    fn set_extra_transmission(&mut self, side: usize, skill: &BattleSkillSpec, amount: i32);

    /// 移除指定 side 当前精灵的所有正面 buff（驱散敌方所有增益用）。
    fn remove_all_positive_buffs(&mut self, side: usize);

    /// 将指定 side 当前精灵的正面 buff 层数翻倍（生日蛋糕用）。
    fn double_positive_buffs(&mut self, side: usize);

    /// 读取指定 side 的指定类型印记层数（不清除）。
    fn get_mark_stacks(&self, side: usize, mark_type: MarkType) -> i32;

    /// 读取指定 side 当前精灵某技能的累计使用次数（精灵绑定，换人保留）。
    fn get_skill_use_count(&self, side: usize, skill_name: &str) -> i32;

    /// 递增指定 side 当前精灵某技能的累计使用次数。
    fn increment_skill_use_count(&mut self, side: usize, skill_name: &str);

    /// 对指定 side 的技能永久覆写值中 cost_delta 累加 delta（啃咬用）。
    fn add_skill_cost_delta(&mut self, side: usize, skill_name: &str, delta: i32);

    /// 对指定 side 的所有技能永久覆写值中 power_delta 累加 delta（超声波暗分支用）。
    fn add_skill_power_delta_to_all(&mut self, side: usize, delta: i32);

    /// 对指定 side 的技能永久覆写值中 power_multiplier 翻倍（花火（魔法）用，
    /// 每次击败敌方时本技能威力永久翻倍）。
    fn double_skill_power_multiplier(&mut self, side: usize, skill_name: &str);

    /// 查询指定 side 本回合是否使用过攻击技能（side 级历史查询）。
    ///
    /// 对齐 Dart `state.usedAttackSkillThisTurn.contains(sideIdx)`。
    fn has_used_attack_skill_this_turn(&self, side: usize) -> bool;

    /// 查询指定 side **当前在场精灵**本回合是否使用过攻击技能（绵里藏针用）。
    ///
    /// 与 side 级标志区分：换入新宠/旧宠攻击后强制换回时，条件只认当前宠自己。
    fn has_current_pet_used_attack_skill_this_turn(&self, side: usize) -> bool;

    // ── 复杂机制技能支持（阶段3.16 空壳技能修复批次）──

    /// 查询指定 side 本回合是否换人（砂石冲撞用）。
    fn side_switched_in_this_turn(&self, side: usize) -> bool;

    /// 与敌方交换常规增益/减益与永久增益（欺诈契约用）。
    fn swap_buffs_with_opponent(&mut self, side: usize);

    /// 设置"分离式脱离 + 本回合末返场"标记（过载回路用）。
    fn mark_detached_switch_out_return(&mut self, side: usize);

    /// 强制敌方返场（远程访问用）：清除敌方脱离标记，返回敌方是否曾处于脱离状态。
    fn force_return_enemy(&mut self, side: usize) -> bool;

    /// 交换当前技能左右两侧的技能槽位（杠杆置换用），返回是否成功交换。
    fn swap_skill_slots_around_skill(&mut self, side: usize, skill_name: &str) -> bool;

    /// 随机打乱当前精灵的技能槽位顺序（盲拧「回合开始时技能顺序打乱」）。
    ///
    /// 使用 `pseudo_seed` 的确定性随机（CORR-BATTLE-001），返回是否发生重排
    /// （槽位数 < 2 时为 false）。默认 false。
    fn shuffle_skill_slots(&mut self, _side: usize) -> bool {
        false
    }

    /// 蓄力期间受击累积敌方技能最终威力（怨力打击用），返回是否完成累积。
    fn accumulate_charged_power_if_charging(&mut self, side: usize, own_skill_name: &str, power: i32) -> bool;

    /// 清空蓄力累积的敌方威力（怨力打击释放后）。
    fn clear_charged_enemy_power_accumulated(&mut self, side: usize);

    /// 感电入场钩子：首次入场做标记，再次入场（离场后返场）离场次数+1，返回是否递增。
    fn on_gan_dian_entry(&mut self, side: usize) -> bool;

    /// 每种系别至多 1 个攻击技能永久威力 +delta（漫反射用），返回受影响技能数。
    fn add_persistent_power_to_attack_skills_by_type(&mut self, side: usize, delta: i32) -> i32;

    /// **按当前号位逐位**交换场上双方当前精灵的携带技能（隐藏条款用，含「隐藏条款」
    /// 自身；整场，走 carried_skills_override 列表级通道，DBT-ENGINE-015）。
    /// 位置锁定技能（锁芯/主轴）所在号位不参与交换（该位双方保留原技能）。
    /// 返回是否实际发生了交换。
    fn swap_carried_skills_with_opponent(&mut self, side: usize) -> bool;

    /// 读取指定 side 当前精灵本回合回复量（伪造账单用）。
    fn actual_healing_total(&self, _side: usize) -> i32 { 0 }
    fn schedule_reboot(&mut self, _side: usize) {}
    fn get_healed_this_turn(&self, side: usize) -> i32;

    /// 借用：回合开始时随机变形为己方队伍其他精灵的技能。
    fn morph_skill_from_teammates(&mut self, side: usize, own_skill_name: &str) -> bool;

    /// 取念：回合开始时随机变形为敌方任意精灵的技能（本次使用能耗-2）。
    fn morph_skill_from_enemy_team(&mut self, side: usize, own_skill_name: &str) -> bool;

    /// 复写：回合开始时随机变形为技能池中未携带的技能（本次使用能耗-2）。
    fn morph_skill_from_skill_pool(&mut self, side: usize, own_skill_name: &str) -> bool;

    /// 首领化后授予额外技能（夺目等特性的共用机制）：
    /// 从 state.skill_pools[pet.spec.id] 选取最多 3 个未装备技能（按 name 去重、排除
    /// is_common、优先未携带系别、系别互斥、web-time 伪随机），写入 pet.extra_skills，
    /// 并设置 state.needs_skill_reselection（授予了技能时，对齐 Dart needsSkillReselection）。
    /// 返回授予数量。
    fn grant_extra_skills_on_leader(&mut self, side: usize) -> usize;

    /// 减少指定 side 指定类型印记的层数（拟寄生偷取印记用，先减额外印记再减主印记）。
    fn reduce_mark(&mut self, side: usize, mark_type: MarkType, amount: i32);

    /// 枚举指定 side 当前持有的印记（类型,层数；主槽+extras 合并，去零）。
    /// 特殊清洁场景偷取选型用（默认空实现=测试桩无语义）。
    fn marks_on(&self, side: usize) -> Vec<(MarkType, i32)> {
        let _ = side;
        Vec::new()
    }

    /// 查询指定 side 本回合是否更换过精灵（转圈圈条件判定用）。
    fn has_switched_in_this_turn(&self, side: usize) -> bool;

    /// 将指定精灵的指定技能标记为本回合透射（无视抵抗，typeModifier 下限 1.0）。
    ///
    /// 对齐 Dart getOrCreateSkillOverride(id).isPierceThisTurn = true。
    /// Rust 的 skill_overrides 以技能名为 key。
    fn set_skill_pierce_this_turn(&mut self, side_idx: usize, skill_name: &str);

    /// **整场技能替换（身份键,DBT-ENGINE-016）**：把 [side_idx]（被替换方）当前
    /// 精灵的 [from_skill_name] 替换为全局技能池中的 [to_skill_name],成功返回 true。
    ///
    /// 键控语义（用户 2026-09-25 口径）：**替换技能身份而非槽位**——传动（1.8）会
    /// 移动技能位置,槽位键替换会漂移到别的技能;身份键替换随技能本身走。
    /// 整场持续（pet 级字段,换人后新精灵不继承）。消费点 = `runtime_skills()`。
    fn replace_skill_permanently(
        &mut self,
        side_idx: usize,
        from_skill_name: &str,
        to_skill_name: &str,
    ) -> bool;

    /// **整场技能替换（身份键,直接给 spec 版）**：来源不是全局技能池时使用
    /// （如「镜像反射」变为**被应对的技能**——spec 来自 `get_countered_skill_spec`,
    /// 用户 2026-09-25 口径：**本局持续,仅应对成功时变**）。
    /// 写入路径与 [Self::replace_skill_permanently] 同一（单一实现）。
    fn replace_skill_with_spec(
        &mut self,
        side_idx: usize,
        from_skill_name: &str,
        replacement: BattleSkillSpec,
    ) -> bool;

    /// 读取本回合被应对的技能 spec 快照（key = 应对方 side_idx，value = 被应对技能）。
    ///
    /// 应对检测时按应对方索引填充，供"透镜实验"暗分支查询被应对技能。
    fn get_countered_skill_spec(&self, side_idx: usize) -> Option<BattleSkillSpec>;

    /// 读取指定 side 的精灵总数（过山车等全队技能遍历用）。
    fn get_side_pet_count(&self, side_idx: usize) -> usize;

    /// 读取指定 side 当前出战精灵的索引（折射读取当前精灵携带技能用）。
    fn get_current_pet_idx(&self, side_idx: usize) -> usize;

    /// 读取指定精灵的运行时携带技能（对齐 Dart runtimeSkills 携带技能底层来源：
    /// carriedSkillsOverride ?? spec.skills）。
    fn get_carried_skills(&self, side_idx: usize, pet_idx: usize) -> Vec<BattleSkillSpec>;

    /// 队伍传动只读实际携带面，不将额外授予技能或临时变招固化。
    fn transmission_loadout(&self, side_idx: usize, pet_idx: usize) -> Vec<BattleSkillSpec> {
        self.get_carried_skills(side_idx, pet_idx)
    }

    /// 覆写指定精灵的携带技能（过山车环形移位/隐藏条款用，写入 carried_skills_override）。
    fn set_carried_skills_override(
        &mut self,
        side_idx: usize,
        pet_idx: usize,
        skills: Vec<BattleSkillSpec>,
    );

    /// 写入「下个入场精灵减伤」（`BattleSide::inherited_damage_reduction`）。
    ///
    /// [multiplier] 为受击倍率（减伤 70% → 0.3），换人时由
    /// [`crate::models::battle_state::BattleSide::apply_inherited_damage_reduction`] 应用。
    /// 官方文本用例：「掩护」应对攻击：下个入场精灵获得减伤。
    fn set_inherited_damage_reduction(&mut self, side: usize, multiplier: f64);

    /// 自身**防御技能**冷却 -[amount]（最低 0，归零移除）。
    ///
    /// 官方文本用例：「壁垒」应对攻击：防御技能冷却-1（用户 2026-09-25 明确
    /// 范围为防御技能——壁垒应对成功使防御技下回合仍可用）。
    fn reduce_defense_skill_cooldowns(&mut self, side: usize, amount: i32);

    /// 给「被应对技能」施加冷却（[countering_side] = 应对方，目标为被应对方）。
    ///
    /// 依据 `phase_context.countered_skill_specs` 定位被应对技能在当前出战精灵
    /// 技能表中的槽位后写入冷却。官方文本用例：「破防」应对防御：额外使被应对技能冷却2回合。
    /// 未记录被应对技能时返回 false（不写入）。
    fn set_countered_skill_cooldown(&mut self, countering_side: usize, turns: i32) -> bool;

    /// 写入「下回合所选技能使用次数 +[count]」。
    ///
    /// 官方文本用例：「电磁偏转」应对攻击：下回合所选技能使用次数+1。
    /// 注：引擎消费端（技能阶段读取计数并额外释放）仍是既有 TODO，本方法只负责写入，
    /// 见 `docs/数据债台账.md` DBT-ENGINE-006 ③。
    fn add_skill_usage_bonus_next_turn(&mut self, side: usize, count: i32);

    /// 为自身全部**攻击技能**写入「命中附加异常」（`SkillOverride.additional_status_on_hit`）。
    ///
    /// 官方文本用例：「重金属粉尘」携带的攻击技能获得附加中毒3（应对：6）。
    /// [status] 取 snake_case 串（poison/burn/freeze/stun 等），随 skill_overrides 换人清除。
    fn set_additional_status_on_hit_for_attack_skills(
        &mut self,
        side: usize,
        status: &str,
        stacks: i32,
    );

    /// 置位「减免的伤害转为回复」（官方文本用例：无畏之心）。
    fn set_reduction_to_heal(&mut self, side: usize);

    /// 置位「紧急脱离」（官方文本用例：掩护/羽刃）。
    ///
    /// 与普通脱离（[Self::set_switch_out]）的区别：脱离换人走 faint 入场语义
    /// （trigger_full_entry=false，不触发完整入场链），且 pending_switch 请求
    /// 标记 is_emergency（对齐 Dart `pendingSwitchOutIsEmergency`）。
    fn set_emergency_switch_out(&mut self, side: usize);

    /// 置位「下回合防御技能锁定豁免」（官方文本用例：壁垒应对成功）。
    ///
    /// 写侧对齐参考端 `defenseOverrideNextTurn`；消费端 = 合法动作生成器的
    /// 「上回合用过防御技能则本回合防御技能锁定」规则（Rust 未实现，008 ②）。
    fn set_defense_override_next_turn(&mut self, side: usize);

    /// 查询「自己受到过抵抗伤害」标记（`resisted_since_last_reset`，跨回合持久、换人清除）。
    ///
    /// 官方文本用例：「排气」——若自己受到过抵抗伤害（typeModifier < 1.0），
    /// 敌方额外威力-20；使用后重置。
    fn get_resisted_since_last_reset(&self, side: usize) -> bool;

    /// 重置「受到过抵抗伤害」标记（排气使用后消耗）。
    fn reset_resisted_since_last_reset(&mut self, side: usize);

    /// 读取自身能力等级「威力」buff 层数（`Typed{Power}`，有符号）。
    ///
    /// 排气扩展效果需要知道当前威力减益层数是否已封顶等场景的判定基础。
    fn get_power_buff_stacks(&self, side: usize) -> i32;

    /// 读取指定**场下**精灵的「搜刮」累积层数（`sao_gua_stacks`，精灵绑定永久保留）。
    fn get_sao_gua_stacks(&self, side: usize, pet_idx: usize) -> i32;

    /// 记录火系技能使用（大火球计数），返回去重后的不同火系技能数。
    fn record_fire_skill_usage(&mut self, side: usize, skill_id: &str) -> usize;

    /// 清空火系技能使用记录（大火球特性重置）。
    fn clear_fire_skill_usage(&mut self, side: usize);

    /// 清空冰系技能使用记录（大雪球特性重置）。
    fn clear_ice_skill_usage(&mut self, side: usize);

    /// 读取本场累计消耗能量（整点报时判定用，对齐 Dart `state.totalEnergySpent`）。
    fn resolved_action_cost(&self, _side: usize) -> Option<i32> { None }
    fn get_total_energy_spent(&self) -> i32;

    /// 查询「狂欢开始」随机精灵是否已生成（幂等保护）。
    fn is_random_pets_generated(&self, side: usize, pet_idx: usize) -> bool;

    /// 标记「狂欢开始」随机精灵已生成（幂等保护）。
    fn mark_random_pets_generated(&mut self, side: usize, pet_idx: usize);

    /// 从随机精灵池取至多 [count] 只并入指定队伍（狂欢开始生成端）。
    ///
    /// 池条目预构建为 PetBattleState（中性入场），取用时标记
    /// `is_random_pet = true` / `random_pet_source_idx = holder_idx` 后追加到
    /// `side.pets` 末尾。返回实际入队数（池空 → 0，调用方安全降级）。
    /// 确定性：按池序取前 N 只（Web 侧已随机挑选）。
    fn take_carnival_random_pets(&mut self, side_idx: usize, holder_idx: usize, count: usize) -> usize;

    /// 回满生命与能量（官方文本用例：整点报时）。
    fn restore_full_hp_and_energy(&mut self, side: usize);

    /// 置位「持久免蓄力」标志（`pending_no_charge_next_skill`，不受回合末清空影响）。
    ///
    /// 官方文本用例：大火球——下次技能无需蓄力。引擎在下次技能执行开头
    /// 转移为 `next_skill_no_charge`（对齐 Dart 转移时序）。
    fn set_pending_no_charge_next_skill(&mut self, side: usize);

    /// 记录冰系技能使用（大雪球计数），返回去重后的不同冰系技能数。
    fn record_ice_skill_usage(&mut self, side: usize, skill_id: &str) -> usize;

    /// 踏雷「迸发复制」：把已触发过的迸发效果映射到下次攻击的一次性字段。
    ///
    /// 四通道映射（对齐 Dart `applyBurstEffectToTarget`，全部一次性、下次攻击后清除）：
    /// - 双联脉冲 → `next_attack_extra_burst = true`（下次攻击额外释放一次）
    /// - 天旋地转(+30)/引雷(+20)/电弧(+40) → `next_attack_power_flat_bonus` 累加
    /// - 超导(-1) → `next_attack_cost_delta` 累加
    /// - 雷暴 → 特殊聚合（本次不复制；其聚合语义依赖当场迸发计数，踏雷场景无意义）
    ///
    /// [all_matches]：false = 基础效果只取第一个匹配（按携带技能顺序）；true = 应对增强取全部。
    /// 无已触发迸发或匹配不到携带技能时不产生效果（返回 0）。
    fn copy_triggered_bursts_to_next_attack(&mut self, side: usize, all_matches: bool) -> usize;

    /// 写入「下回合生效的技能槽替换」（官方文本用例：镜像反射——本技能变为被应对的技能）。
    ///
    /// 对齐 Dart `pendingSkillReplacements[slot] = counteredSpec`：本回合应对成功时挂起，
    /// 回合边界轮转激活为 `skill_replacements`（下回合该槽位按被复制技能结算），
    /// 再下回合边界清空（一次性持续 1 回合）。轮转点 = `snapshot_and_reset_turn_history`。
    fn set_pending_skill_replacement(&mut self, side: usize, slot: i32, spec: BattleSkillSpec);

    /// 写入指定**场下**精灵的「搜刮」累积层数。
    fn set_sao_gua_stacks(&mut self, side: usize, pet_idx: usize, stacks: i32);

    /// 置位「受击后对敌方造成反击伤害」（官方文本用例：听桥 / 硬门）。
    ///
    /// [power] 为反击威力（听桥 = 被应对技能威力；硬门 = 90），
    /// [ty] 系别（两者均为 `fighting`），[category] 类别（`physical`）。
    fn set_counter_damage_on_hit(&mut self, side: usize, power: i32, ty: &str, category: &str);

    /// 写入指定系别的**威力百分比**增益（`PositiveBuffType::PowerUpPercent`）。
    ///
    /// [per_stack] = 每层百分比（10 即每层 +10%），[element] 限定系别（None = 全技能），
    /// [stacks] 为追加层数，同类同系别累加。官方文本用例：「放晴」光系技能威力永久+50%。
    fn apply_power_percent_buff(
        &mut self,
        side: usize,
        per_stack: i32,
        element: Option<&str>,
        stacks: i32,
        permanent: bool,
    );
    }

/// 引擎上下文 — EffectContext 的实现，包装 &mut BattleState。
pub struct EngineContext<'a> {
    rules: &'a crate::balance::BattleRules,
    state: &'a mut BattleState,
    attacker_idx: usize,
    defender_idx: usize,
    actual_damage: i32,
}

// Resource callbacks use the same registry for every turn on this worker.
thread_local! {
    static RESOURCE_TRAITS: crate::abilities::trait_registry::TraitRegistry =
        crate::abilities::trait_registry::TraitRegistry::default_registry();
}

impl<'a> EngineContext<'a> {
    pub(crate) fn with_rules(mut self, rules: &'a crate::balance::BattleRules) -> Self {
        self.rules = rules;
        self
    }

    pub fn new(state: &'a mut BattleState, attacker_idx: usize, defender_idx: usize) -> Self {
        Self {
            rules: { static LEGACY: crate::balance::BattleRules = crate::balance::BattleRules::UPSTREAM; &LEGACY },
            state,
            attacker_idx,
            defender_idx,
            actual_damage: 0,
        }
    }
    
    pub fn new_status(state: &'a mut BattleState, attacker_idx: usize) -> Self {
        let defender_idx = state.opponent_index(attacker_idx);
        Self::new(state, attacker_idx, defender_idx)
    }

    fn notify_forced_loss(&mut self, side: usize, actual: i32) {
        if actual > 0 && side != self.attacker_idx {
            RESOURCE_TRAITS.with(|registry| {
                if let Some(hook) = self.state.sides[side].current_pet().spec.trait_name.as_deref()
                    .and_then(|name| registry.resolve(name)) {
                    hook.on_forced_energy_loss(self, side, actual);
                }
            });
        }
    }
}

impl<'a> EffectContext for EngineContext<'a> {
    fn battle_rules(&self) -> &crate::balance::BattleRules {
        self.rules
    }

    fn get_ball_type(&self, side: usize, pet_idx: usize) -> Option<crate::models::ball_type::BallType> {
        self.state.sides.get(side)?.pets.get(pet_idx)?.spec.ball_type
    }

    fn get_pet_name(&self, side: usize, pet_idx: usize) -> Option<String> {
        self.state
            .sides
            .get(side)?
            .pets
            .get(pet_idx)
            .map(|p| p.spec.name.clone())
    }

    fn get_current_pet_name(&self, side: usize) -> Option<String> {
        self.state
            .sides
            .get(side)
            .map(|s| s.current_pet().spec.name.clone())
    }

    fn get_skill_name_at(&self, side: usize, skill_index: i32) -> Option<String> {
        if skill_index < 0 {
            return None;
        }
        let pet = self.state.sides.get(side)?.current_pet();
        pet.runtime_skills()
            .get(skill_index as usize)
            .map(|s| s.name.clone())
    }

    fn get_pet_stat(&self, side: usize, stat: &str) -> Option<i32> {
        let stats = &self.state.sides.get(side)?.current_pet().spec.stats;
        match stat {
            "hp" => Some(stats.hp),
            "attack" => Some(stats.attack),
            "magic_attack" => Some(stats.magic_attack),
            "defense" => Some(stats.defense),
            "magic_defense" => Some(stats.magic_defense),
            "speed" => Some(stats.speed),
            _ => None,
        }
    }

    fn apply_buff(&mut self, side: usize, stat: &str, delta: i32) {
        if self.state.sides[side].current_pet().fainted { return; }
        if delta == 0 { return; }
        // 萌芽印记（CORR-BATTLE-012 接线，与 helpers::apply_stat_buff 同口径）：
        // 正面能力等级增益额外 +萌芽层数。
        let mut delta = delta;
        if delta > 0
            && matches!(
                stat,
                "attack" | "magicAttack" | "defense" | "magicDefense" | "speed" | "power" | "vampirism"
            )
        {
            let bonus = self.state.sides[side].stacks_of(crate::models::team_mark::MarkType::Sprout);
            if bonus > 0 {
                delta += bonus;
                self.state.add_log(format!("    [萌芽印记] 增益额外 +{bonus} 层"));
            }
        }
        let buff_type = match stat {
            "attack" => BuffType::Attack,
            "magicAttack" => BuffType::MagicAttack,
            "defense" => BuffType::Defense,
            "magicDefense" => BuffType::MagicDefense,
            "speed" => BuffType::Speed,
            "power" => BuffType::Power,
            // 吸血：每层 +10%（对齐 Dart `TypedBuffKey(BuffType.vampirism)`，
            // 由「稀兽花宝-恶血脉」等写入，消费点见 PetBattleState::life_steal_rate）
            "vampirism" => BuffType::Vampirism,
            _ => return,
        };
        let pet = &mut self.state.sides[side].current_pet_mut();
        let key = BuffKey::Typed { buff_type, halved: false, source: None, from_trait: false };
        let existing = pet.buffs.get(&key).map(|e| e.stacks).unwrap_or(0);
        let new_stacks = existing + delta;
        if new_stacks == 0 {
            pet.buffs.remove(&key);
        } else {
            let polarity = if new_stacks > 0 { BuffPolarity::Positive } else { BuffPolarity::Negative };
            pet.buffs.insert(key, BuffEntry { stacks: new_stacks, polarity, parasite_source: None, duration: None });
        }
        // Count applications, not stacks. Self-inflicted penalties do not qualify.
        if delta < 0 && side != self.attacker_idx {
            self.state.sides[self.attacker_idx].current_pet_mut().inflicted_stat_drops += 1;
        }
        // 9D-4（2026-09-10）：能力等级变化结构化事件（ctx 漏斗主路径，abilities
        // 122 调用点收敛于此；skill_effect_handler 内联 fallback 漏斗无 state 访问
        // 仍挂账）。stat_name 透传 camelCase 串（attack/magicAttack/…/power）。
        self.state.add_event(BattleEvent::StatStageChanged {
            pet_id: self.state.sides[side].current_pet().spec.id.clone(),
            stat_name: stat.to_string(),
            delta,
        });
    }
    
    fn add_status(&mut self, side: usize, status_type: StatusType, stacks: i32) {
        apply_status_checked(self.state, side, status_type, stacks);
    }

    fn consume_status_stacks(
        &mut self,
        side: usize,
        status_type: StatusType,
        stacks: i32,
    ) -> i32 {
        self.state.sides[side]
            .current_pet_mut()
            .consume_status_stacks(status_type, stacks)
    }

    fn add_status_with_source(&mut self, side: usize, status_type: StatusType, stacks: i32, source_side: usize) {
        if self.state.sides[side].current_pet().fainted { return; }
        apply_status_checked(self.state, side, status_type, stacks);
        // 寄生记录来源精灵（回合末 heal_parasiter 按 spec.id 匹配回复；
        // 此前施加通道从不带来源 ⇒ 寄生退化为纯伤害状态，审计 P0-4）。
        if status_type == StatusType::Parasite {
            let source_id = self.state.sides[source_side].current_pet().spec.id.clone();
            let pet = self.state.sides[side].current_pet_mut();
            if let Some(s) = pet
                .status_effects
                .iter_mut()
                .find(|s| s.r#type == StatusType::Parasite)
            {
                s.parasited_by = Some(source_id);
            }
        }
    }

    fn add_freeze_energy_cost(&mut self, side: usize, delta: i32) {
        let pet = self.state.sides[side].current_pet_mut();
        pet.freeze_energy_cost_delta_this_turn += delta;
    }
    
    fn heal(&mut self, side: usize, amount: i32) {
        if amount <= 0 { return; }
        RESOURCE_TRAITS.with(|registry| {
            let hook = self.state.sides[side].current_pet().spec.trait_name.as_deref()
                .and_then(|name| registry.resolve(name));
            if hook.is_some_and(|h| h.on_before_heal(self.state, side, amount)) { return; }
            let pet = self.state.sides[side].current_pet_mut();
            let before = pet.current_hp;
            pet.heal(amount);
            let actual = (pet.current_hp - before).max(0);
            if let Some(h) = hook { h.on_healed(self, side, amount, actual); }
        });
    }

    fn heal_by_pet_idx(&mut self, side: usize, pet_idx: usize, amount: i32) -> i32 {
        let Some(pet) = self.state.sides.get_mut(side).and_then(|s| s.pets.get_mut(pet_idx)) else {
            return 0;
        };
        let before = pet.current_hp;
        pet.heal(amount);
        let actual = pet.current_hp - before;
        if actual > 0 {
            let pet_id = pet.spec.id.clone();
            self.state.add_event(crate::models::battle_event::BattleEvent::Healing {
                pet_id, source: "targeted".into(), amount: actual,
            });
        }
        actual
    }
    
    fn gain_energy(&mut self, side: usize, amount: i32) {
        // ADR-042 D6：盗魂铃「在场时自己回复的能量-4」。
        // 口径：覆盖经 EffectContext 集中入口的回复（含技能/印记/回合回复）；
        // 首次入场前的 bench 累积走 add_energy_uncapped_by_pet_idx，不受此削减。
        // TODO(ADR-042)：待统一能量漏斗钩子就绪后迁移为特性注册查询，去除名字直查。
        let reduced = {
            let pet = self.state.sides[side].current_pet();
            if pet.spec.trait_name.as_deref() == Some("盗魂铃") && pet.ever_entered_battle {
                (amount - self.rules.param_i32(612, 4)).max(0)
            } else {
                amount
            }
        };
        let pet = &mut self.state.sides[side].current_pet_mut();
        let before = pet.energy;
        pet.gain_energy(reduced);
        let gained = pet.energy - before;
        if gained > 0 {
            RESOURCE_TRAITS.with(|registry| {
                if let Some(hook) = self.state.sides[side].current_pet().spec.trait_name.as_deref()
                    .and_then(|name| registry.resolve(name)) {
                    hook.on_energy_gained(self, side, gained);
                }
            });
        }
    }
    
    fn set_next_turn_energy_recovery_delta(&mut self, side: usize, delta: i32) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        // P1-3 修复：写入「待生效」字段（回合末提升 → 下回合生效）。
        // 此前误写生效字段 next_turn_energy_recovery_delta：当回合被误扣、
        // 回合末被 pending(=0) 覆盖清零 → 「入梦」下回合减能永不生效。
        pet.pending_energy_recovery_delta_next_turn = delta;
    }
    
    fn on_successful_theft(&mut self, side: usize) {
        let pet = self.state.sides[side].current_pet_mut();
        if pet.carried_skills().iter().take(4).any(|s| s.name == "灵扰")
            && !pet.skill_overrides.get("灵扰").is_some_and(|o| o.hit_count_delta > 0) {
            self.add_skill_hit_count_delta(side, "灵扰", self.rules.param_i32(614, 1));
        }
    }

    fn lose_energy(&mut self, side: usize, amount: i32) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        let actual = pet.lose_energy(amount);
        self.state.total_energy_spent += actual;
        self.notify_forced_loss(side, actual);
    }
    
    fn set_damage_multiplier(&mut self, side: usize, multiplier: f64) {
        self.state.sides[side].current_pet_mut().incoming_damage_multiplier_this_turn = Some(multiplier);
    }

    fn get_skill_slot_position(&self, side: usize, skill_name: &str) -> Option<usize> {
        let pet = self.state.sides[side].current_pet();
        let base_name = BattleSkillSpec::base_skill_name(skill_name);
        // 本回合变形槽（借用/复写/取念）优先：变形技能可能同时以追加学习项存在
        // 静态 spec.skills 末尾，直接按静态下标查会得到末尾号位（156844 T18）。
        if let Some((&slot, _)) = pet.skill_morphs.as_ref().and_then(|morphs| {
            morphs.iter().find(|(_, s)| {
                s.name == skill_name || BattleSkillSpec::base_skill_name(&s.name) == base_name
            })
        }) {
            return pet
                .skill_slot_order
                .iter()
                .position(|&v| v == slot)
                .or(Some(slot.max(0) as usize));
        }
        // 「应对！X」变体按基础名回落：运行时技能面保留的是基名槽位（bundle 仅在
        // 变体施放时补进 spec.skills 尾部，不在 skill_slot_order），旧实现按变体名
        // 找不到 → 号位条件（相位移动/啮合传递等）恒 None（374887 T10 实证）。
        let spec_idx = pet
            .spec
            .skills
            .iter()
            .position(|s| s.name == skill_name || s.name == base_name)?;
        pet.skill_slot_order
            .iter()
            .position(|&v| v as usize == spec_idx)
    }

    fn get_damage_multiplier(&self, side: usize) -> Option<f64> {
        self.state.sides[side].current_pet().incoming_damage_multiplier_this_turn
    }
    
    fn set_switch_out(&mut self, side: usize) {
        if self.state.sides[side].current_pet().fainted { return; }
        self.state.sides[side].current_pet_mut().pending_switch_out = true;
    }
    
    fn set_inherited_switch_in_buff(
        &mut self,
        side: usize,
        buff: crate::models::battle_state::InheritedSwitchInBuff,
    ) {
        self.state.sides[side].inherited_switch_in_buff = Some(buff);
    }

    fn snapshot_positive_buffs_to_inherited(&mut self, side_idx: usize) {
        // 先收集当前精灵的正向 buffs（克隆条目），再写入 side 字段，避免同时可变借用
        let (stat_buffs, permanent_buffs) = {
            let pet = self.state.sides[side_idx].current_pet();
            let stat_buffs: HashMap<BuffKey, BuffEntry> = pet.buffs.iter()
                .filter(|(_, e)| e.polarity != BuffPolarity::Negative)
                .map(|(k, e)| (k.clone(), e.clone()))
                .collect();
            let permanent_buffs: HashMap<BuffKey, BuffEntry> = pet.permanent_buffs.iter()
                .filter(|(_, e)| e.polarity != BuffPolarity::Negative)
                .map(|(k, e)| (k.clone(), e.clone()))
                .collect();
            (stat_buffs, permanent_buffs)
        };
        let side = &mut self.state.sides[side_idx];
        side.inherited_stat_buffs = Some(stat_buffs);
        side.inherited_permanent_buffs = Some(permanent_buffs);
        // 赤子之心「全技能永久能耗-2」不属于 buffs/permanent_buffs，单独快照。
        side.snapshot_permanent_cost_reduction_to_inherited();
    }
    
    fn set_inherited_switch_in_energy_recovery(&mut self, side_idx: usize, energy: i32) {
        self.state.sides[side_idx].inherited_switch_in_buff = Some(InheritedSwitchInBuff::new(
            0.0,
            None,
            0,
            None,
            std::collections::HashSet::new(),
            energy,
        ));
    }
    
    fn set_priority_delta(&mut self, side: usize, delta: i32) {
        self.state.sides[side].current_pet_mut().pending_priority_delta = delta;
    }
    
    fn enable_blood_guard(&mut self, side: usize) {
        self.state.sides[side].current_pet_mut().blood_guard_this_turn = true;
    }
    
    fn set_next_skill_no_charge(&mut self, side: usize) {
        self.state.sides[side].current_pet_mut().next_skill_no_charge = true;
    }
    
    fn set_next_attack_power_bonus(&mut self, side: usize, bonus: i32) {
        self.state.sides[side].current_pet_mut().next_attack_power_flat_bonus = Some(bonus);
    }

    fn set_next_attack_power_multiplier(&mut self, side: usize, multiplier: f64) {
        self.state.sides[side].current_pet_mut().next_attack_power_multiplier = Some(multiplier);
    }

    fn get_defeated_pet_poison_stacks(&self) -> Option<i32> {
        self.state.phase_context.defeated_pet_poison_stacks
    }
    
    fn set_switch_lock(&mut self, side: usize, turns: i32) {
        if self.state.sides[side].current_pet().fainted { return; }
        // 禁足期间不能获得新的禁足。保留显式清除。
        let pet = self.state.sides[side].current_pet_mut();
        if turns == 0 || pet.switch_lock_turns == 0 {
            pet.switch_lock_turns = turns;
        }
    }

    fn get_battle_level(&self, side: usize) -> i32 {
        self.state.sides[side].current_pet().battle_level()
    }

    fn set_level(&mut self, side: usize, level: i32) {
        self.state.sides[side].current_pet_mut().level_override = Some(level);
    }

    fn add_level(&mut self, side: usize, delta: i32) {
        let pet = self.state.sides[side].current_pet_mut();
        pet.level_override = Some(pet.battle_level() + delta);
        // 圣龙的守护（ADR-381 修订 ADR-304）：不再维护事件计数——+5%/级按
        // `battle_level() - spec.level` 的结果算，任何等级通道（add_level / set_level /
        // 圣龙的心愿入场加成）自动计入，避免「入场时特性还不是守护 ⇒ 计数收不到」。
    }

    fn get_level_override(&self, side: usize) -> Option<i32> {
        self.state.sides[side].current_pet().level_override
    }

    fn add_level_down(&mut self, side: usize, stacks: i32) {
        let pet = self.state.sides[side].current_pet_mut();
        pet.level_down_stacks = (pet.level_down_stacks + stacks).max(0);
    }
    
    fn add_permanent_stat(&mut self, side: usize, stat: BuffType, stacks: i32) {
        let pet = self.state.sides[side].current_pet_mut();
        let key = BuffKey::Typed { buff_type: stat, halved: false, source: None, from_trait: false };
        pet.permanent_buffs.entry(key).or_insert(BuffEntry {
            stacks: 0, polarity: BuffPolarity::Permanent, parasite_source: None, duration: None,
        }).stacks += stacks;
    }

    fn add_moe_stacks(&mut self, side: usize, stacks: i32) {
        if stacks < 0 {
            let pet = self.state.sides[side].current_pet_mut();
            pet.sync_moe_stacks_from_protocol(pet.moe_stacks.saturating_add(stacks));
            return;
        }
        if stacks == 0 {
            return;
        }
        // 萌化拦截链（对齐 Dart `withMoeInterception` → `onBeforeMoeGain`）：
        // 「拉拉队长」等拦截型特性返回 true 时跳过本次施加（特性内部自行解除萌化）。
        // 特性解析按**被施加方**当前特性名经全局默认注册表（OnceLock 单例，L1-015）。
        let trait_name = self.state.sides[side]
            .current_pet()
            .spec
            .trait_name
            .clone();
        let intercepted = match trait_name.as_deref() {
            Some(name) if !name.is_empty() => {
                let registry = crate::abilities::trait_registry_singleton();
                registry
                    .resolve(name)
                    .map(|t| t.on_before_moe_gain(self.state, side, stacks))
                    .unwrap_or(false)
            }
            _ => false,
        };
        if intercepted {
            // 拦截 = 解除萌化（官方文本「再获得萌化会解除萌化」）：层数清零，
            // 且不叠加本次 incoming。ADR-148 起萌化真实改 spec/六维/maxHp，
            // 归零必须同步回退形态（只清零会卡在低阶形态）。
            let pet = self.state.sides[side].current_pet_mut();
            if pet.moe_stacks > 0 {
                pet.moe_stacks = 0;
                pet.restore_to_max_stage();
            }
            return;
        }
        // 萌化上限（用户 2026-09-21 口径，权威）：
        // - 无忧无虑（菊花梨，单形态）无限叠层（形态不变、下场不清除）；
        // - 3 阶无首领化精灵最多 2 层退回第一阶；首领化精灵首层退回首领化
        //   前一形态（特性保留首领特性），再按无首领链继续退化；
        // - 无链单形态精灵不受萌化影响（首领化后可被退回首领化）。
        // 上限判定 + 退化执行（六维/名称/特性锁定/maxHp 重算）统一收敛在
        // PetBattleState::moe_cap + apply_devolution_by。
        let pet = self.state.sides[side].current_pet_mut();
        let available = pet.moe_cap();
        if available <= 0 {
            return;
        }
        let actual = stacks.min(available);
        pet.moe_stacks += actual;
        pet.apply_devolution_by(actual);
    }

    fn add_moe_stacks_by_pet_idx(&mut self, side: usize, pet_idx: usize, stacks: i32) {
        if stacks <= 0 {
            return;
        }
        let Some(pet) = self.state.sides.get_mut(side).and_then(|s| s.pets.get_mut(pet_idx)) else {
            return;
        };
        let available = pet.moe_cap();
        if available <= 0 {
            return;
        }
        let actual = stacks.min(available);
        pet.moe_stacks += actual;
        pet.apply_devolution_by(actual);
    }
    
    fn add_trait_buff(&mut self, side: usize, name: &str, stacks: i32) {
        let pet = self.state.sides[side].current_pet_mut();
        pet.trait_buffs.insert(name.to_string(), stacks);
        if stacks > 0 && matches!(name, "哨兵" | "预警" | "先知") {
            let event = crate::models::battle_event::BattleEvent::TraitTriggered {
                pet_id: pet.spec.id.clone(), trait_name: name.into(),
                effect_brief: match name {
                    "哨兵" => format!("速度+{}，行动后脱离", self.rules.param_i32(460, 50)),
                    "先知" => format!("速度+{}，双攻+{}%", self.rules.param_i32(460, 50), (self.rules.param_f64(227, 0.50) * 100.0).round()),
                    _ => format!("速度累计+{}", stacks * self.rules.param_i32(460, 50)),
                },
            };
            self.state.add_log(format!("  {} 触发{}（速度+{}）", self.state.sides[side].current_pet().spec.name, name, self.rules.param_i32(460, 50)));
            self.state.add_event(event);
        }
    }
    
    fn set_weather(&mut self, weather: Weather, turns: i32) {
        self.state.weather = weather;
        self.state.weather_turns = turns;
        // 9D-2（2026-09-10）：天气施加向结构化事件（过期向 turn_end global_cleanup
        // 已发 "none"，此处仅施加向，双方向互补不重复）。
        self.state.add_event(BattleEvent::WeatherChanged {
            weather: weather_str(weather).to_string(),
            turns,
        });
    }
    
    fn add_log(&mut self, message: String) {
        self.state.add_log(message);
    }
    
    fn clear_all_marks(&mut self, side: usize) -> i32 {
        // 9D-1（2026-09-10）：驱散即消耗——清空前按类型盘点层数，逐类型发
        // MarkConsumed（事件粒度对齐 Dart mark_consumed 的 markType+stacks 形状，
        // 单一 "all" 聚合串无协议枚举对应，勿造）。
        for mark_type in ALL_MARK_TYPES {
            let stacks = self.state.sides[side].stacks_of(mark_type);
            if stacks > 0 {
                self.state.add_event(BattleEvent::MarkConsumed {
                    player_id: self.state.sides[side].player_id().to_string(),
                    mark_type: mark_type_str(mark_type).to_string(),
                    stacks,
                });
            }
        }
        self.state.sides[side].clear_all_marks()
    }

    fn clear_all_marks_both(&mut self) -> i32 {
        // 9D-1：双方各走带事件的 clear_all_marks 漏斗，总层数返回口径不变。
        let a = self.clear_all_marks(0);
        let b = self.clear_all_marks(1);
        a + b
    }
    
    fn remove_positive_buffs(&mut self, side: usize, count: i32) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        // 确定性：HashMap 迭代序跨进程不稳定 ⇒ 按键名排序后删除前 N 个正 buff
        //（审计 P1-确定性：正 buff 种类 > N 时删除子集曾随机）。
        let mut positive_keys: Vec<BuffKey> = pet
            .buffs
            .iter()
            .filter(|(_, e)| e.polarity == BuffPolarity::Positive)
            .map(|(k, _)| k.clone())
            .collect();
        // 变形活画速度 buff（协议 20630080，`buff_type=3` 普通增益）与 buffs 同池参与驱散
        //（用户 2026-11-10 口径「速度 buff 可以被驱散」；ADR-339 D2）。
        if pet.trait_buffs.get("变形活画").copied().unwrap_or(0) > 0 {
            positive_keys.push(BuffKey::Trait {
                effect_name: "变形活画".to_string(),
                variant: None,
            });
        }
        positive_keys.sort_by(|a, b| format!("{:?}", a).cmp(&format!("{:?}", b)));
        let mut left = count;
        for key in positive_keys {
            if left <= 0 { break; }
            if matches!(&key, BuffKey::Trait { effect_name, .. } if effect_name == "变形活画") {
                if let Some(n) = pet.trait_buffs.get_mut("变形活画") {
                    let take = left.min(*n);
                    left -= take;
                    *n -= take;
                    if *n == 0 { pet.trait_buffs.remove("变形活画"); }
                }
            } else if let Some(entry) = pet.buffs.get_mut(&key) {
                let take = entry.stacks.min(left);
                entry.stacks -= take;
                left -= take;
                if entry.stacks == 0 { pet.buffs.remove(&key); }
            }
        }
    }

    fn remove_one_positive_buff(&mut self, side: usize) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        // 确定性：同 remove_positive_buffs，按键名序取最小者（审计 P1-确定性）。
        let mut candidates: Vec<BuffKey> = pet
            .buffs
            .iter()
            .filter(|(_, e)| e.polarity == BuffPolarity::Positive)
            .map(|(k, _)| k.clone())
            .collect();
        if pet.trait_buffs.get("变形活画").copied().unwrap_or(0) > 0 {
            candidates.push(BuffKey::Trait {
                effect_name: "变形活画".to_string(),
                variant: None,
            });
        }
        let target = candidates
            .into_iter()
            .min_by(|a, b| format!("{:?}", a).cmp(&format!("{:?}", b)));
        if let Some(key) = target {
            if matches!(&key, BuffKey::Trait { effect_name, .. } if effect_name == "变形活画") {
                pet.trait_buffs.remove("变形活画");
            } else {
                pet.buffs.remove(&key);
            }
        }
    }
    
    fn keep_only_positive_buffs(&mut self, side: usize) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        pet.keep_only_positive_buffs_and_clear_statuses();
        self.state.phase_context.locks_at_switch[side] = None;
    }
    
    fn double_negative_buffs(&mut self, side: usize) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        for (_, e) in pet.buffs.iter_mut() {
            if e.polarity == BuffPolarity::Negative {
                e.stacks *= self.rules.param_i32(610, 2);
            }
        }
        let moe = pet.moe_stacks;
        let induction = pet.induction_stacks;
        self.add_moe_stacks(side, moe);
        if induction > 0 { self.add_mark(side, MarkType::ElectricInduction, induction); }
        // ADR-344：降级层**不是减益**（官方把 23032730 的 buff_type 由 2 改为 3）
        // ⇒ 减益翻倍族不再连带降级层。
    }
    
    fn convert_positive_buffs_to_poison(&mut self, side: usize) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        let buff_stacks: i32 = pet.buffs.iter()
            .filter(|(_, e)| e.polarity == BuffPolarity::Positive)
            .map(|(_, e)| e.stacks)
            .sum();
        pet.buffs.retain(|_, e| e.polarity == BuffPolarity::Negative);
        // 添加中毒
        let existing = pet.status_effects.iter_mut().find(|s| s.r#type == StatusType::Poison);
        if let Some(existing) = existing {
            existing.stacks += buff_stacks;
        } else {
            pet.status_effects.push(crate::models::status_effect::StatusEffect {
                r#type: StatusType::Poison,
                stacks: buff_stacks,
                parasited_by: None,
            });
        }
    }
    
    fn double_burn_stacks(&mut self, side: usize) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        if let Some(burn) = pet.status_effects.iter_mut().find(|s| s.r#type == StatusType::Burn) {
            burn.stacks *= self.rules.param_i32(609, 2);
        }
    }
    
    fn set_hp_to_ratio(&mut self, side: usize, ratio: f64) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        pet.current_hp = (pet.max_hp as f64 * ratio).max(1.0) as i32;
    }

    fn swap_hp_ratio(&mut self, side_a: usize, idx_a: usize, side_b: usize, idx_b: usize) {
        let (max_a, hp_a) = {
            let p = &self.state.sides[side_a].pets[idx_a];
            (p.max_hp, p.current_hp)
        };
        let (max_b, hp_b) = {
            let p = &self.state.sides[side_b].pets[idx_b];
            (p.max_hp, p.current_hp)
        };
        if max_a <= 0 || max_b <= 0 || hp_a <= 0 || hp_b <= 0 {
            return;
        }
        let ratio_a = hp_a as f64 / max_a as f64;
        let ratio_b = hp_b as f64 / max_b as f64;
        let new_a = ((ratio_b * max_a as f64).floor() as i32).clamp(1, max_a);
        let new_b = ((ratio_a * max_b as f64).floor() as i32).clamp(1, max_b);
        self.state.sides[side_a].pets[idx_a].current_hp = new_a;
        self.state.sides[side_b].pets[idx_b].current_hp = new_b;
    }
    
    fn gain_energy_backup(&mut self, side: usize, amount: i32) {
        for i in 0..self.state.sides[side].pets.len() {
            if i != self.state.sides[side].current_idx {
                let p = &mut self.state.sides[side].pets[i];
                if !p.fainted { p.gain_energy(amount); }
            }
        }
    }
    
    fn opponent_index(&self, side: usize) -> usize {
        self.state.opponent_index(side)
    }

    fn is_counter_success_side(&self, side: usize) -> bool {
        self.state.phase_context.counter_success_side == Some(side)
    }
    
    fn get_max_hp(&self, side: usize) -> i32 {
        self.state.sides[side].current_pet().max_hp
    }
    
    fn get_current_hp(&self, side: usize) -> i32 {
        self.state.sides[side].current_pet().current_hp
    }
    
    fn get_energy(&self, side: usize) -> i32 {
        self.state.sides[side].current_pet().energy
    }
    
    fn get_lives(&self, side: usize) -> i32 {
        self.state.sides[side].lives
    }
    
    fn get_poison_stacks(&self, side: usize) -> i32 {
        self.state.sides[side].current_pet().status_effects.iter()
            .find(|s| s.r#type == StatusType::Poison)
            .map(|s| s.stacks)
            .unwrap_or(0)
    }
    
    fn get_burn_stacks(&self, side: usize) -> i32 {
        self.state.sides[side].current_pet().status_effects.iter()
            .find(|s| s.r#type == StatusType::Burn)
            .map(|s| s.stacks)
            .unwrap_or(0)
    }
    
    fn get_freeze_stacks(&self, side: usize) -> i32 {
        self.state.sides[side].current_pet().status_effects.iter()
            .find(|s| s.r#type == StatusType::Freeze)
            .map(|s| s.stacks)
            .unwrap_or(0)
    }
    
    fn get_positive_buff_stacks(&self, side: usize) -> i32 {
        self.state.sides[side].current_pet().buffs.iter()
            .filter(|(_, e)| e.polarity == BuffPolarity::Positive)
            .map(|(_, e)| e.stacks)
            .sum()
    }
    
    fn get_negative_buff_stacks(&self, side: usize) -> i32 {
        self.state.sides[side].current_pet().buffs.iter()
            .filter(|(_, e)| e.polarity == BuffPolarity::Negative)
            .map(|(_, e)| e.stacks)
            .sum()
    }

    fn get_gain_layer_stacks(&self, side: usize) -> i32 {
        self.state.sides[side].current_pet().gain_layer_stacks()
    }

    fn get_gain_layer_stacks_base(&self, side: usize) -> i32 {
        self.state.sides[side].current_pet().gain_layer_stacks_base()
    }
    
    fn get_choice_skill_use_count(&self, side: usize) -> i32 {
        self.state.sides[side].current_pet().choice_skill_use_count
    }
    
    fn reset_choice_skill_use_count(&mut self, side: usize) {
        self.state.sides[side].current_pet_mut().choice_skill_use_count = 0;
    }
    
    fn get_zero_cost_skill_count(&self, side: usize) -> i32 {
        // 2026-10-31（用户实机「叠满的贮藏只能加 50%」）：口径 = **携带** 0 能耗技能数
        // （前 4 槽，聚能/进化追加/图鉴学习面不计）——单源实现在
        // `PetBattleState::carried_zero_cost_skill_count`。
        self.state.sides[side]
            .current_pet()
            .carried_zero_cost_skill_count()
    }
    
    fn get_skill_energy_cost_sum(&self, side: usize) -> i32 {
        self.state.sides[side].current_pet().spec.skills.iter()
            .map(|s| s.energy_cost)
            .sum()
    }
    
    fn get_backup_pets_info(&self, side: usize) -> Vec<(usize, i32, bool)> {
        self.state.sides[side].pets.iter().enumerate()
            .filter(|(i, _)| *i != self.state.sides[side].current_idx)
            .map(|(i, p)| (i, p.energy, p.fainted))
            .collect()
    }
    
    fn get_weather(&self) -> Weather {
        self.state.weather
    }
    
    fn get_actual_damage(&self) -> i32 {
        self.actual_damage
    }
    
    fn set_actual_damage(&mut self, damage: i32) {
        self.actual_damage = damage;
    }
    
    fn get_last_counter_type(&self) -> Option<crate::models::counter_type::CounterType> {
        self.state.phase_context.last_counter_type
    }

    fn can_evolve_to_evolution_form(&self, side: usize) -> bool {
        let pet = self.state.sides[side].current_pet();
        pet.spec.evolution_form.is_some() && !pet.is_evolution_transformed
    }

    fn apply_evolution_transform(&mut self, side: usize, label: &str) -> bool {
        let (player_id, pet_id, old_name) = {
            let side_ref = &self.state.sides[side];
            let pet = side_ref.current_pet();
            (
                side_ref.player_id().to_string(),
                pet.spec.id.clone(),
                pet.spec.name.clone(),
            )
        };
        let transformed = self.state.sides[side]
            .current_pet_mut()
            .transform_to_evolution_form();
        if !transformed {
            return false;
        }
        let (new_name, max_hp, energy) = {
            let pet = self.state.sides[side].current_pet_mut();
            pet.current_hp = pet.max_hp;
            pet.energy = pet.energy_cap;
            (pet.spec.name.clone(), pet.max_hp, pet.energy)
        };
        self.state.add_event(crate::models::battle_event::BattleEvent::FormTransform {
            player_id,
            pet_id: pet_id.clone(),
        });
        self.state.add_log(format!(
            "  [{label}] {old_name} 进化为 {new_name}！HP:{max_hp}/{max_hp}，能量:{energy}"
        ));
        true
    }

    fn get_trait_buff_stacks(&self, side: usize, name: &str) -> i32 {
        self.state.sides[side].current_pet().trait_buffs.get(name).copied().unwrap_or(0)
    }
    
    fn remove_trait_buff(&mut self, side: usize, name: &str) {
        self.state.sides[side].current_pet_mut().trait_buffs.remove(name);
    }
    
    fn has_active_skill_mark(&self, side: usize, name: &str) -> bool {
        self.state.sides[side].current_pet().active_skill_marks.contains(name)
    }
    
    fn add_active_skill_mark(&mut self, side: usize, name: &str) {
        self.state.sides[side].current_pet_mut().active_skill_marks.insert(name.to_string());
    }

    fn increment_wing_skill_count(&mut self, side: usize) {
        self.state.sides[side].current_pet_mut().wing_skill_use_count += 1;
    }

    fn get_wing_skill_count(&self, side: usize) -> i32 {
        self.state.sides[side].current_pet().wing_skill_use_count
    }

    fn get_skill_type_use_count(&self, side: usize, element: &str) -> i32 {
        self.state.skill_type_use_counts[side]
            .get(element)
            .copied()
            .unwrap_or(0)
    }

    fn get_distinct_skill_type_count(&self, side: usize) -> i32 {
        self.state.skill_type_use_counts[side].len() as i32
    }

    fn last_turn_skill_types_contain(&self, element: &str) -> bool {
        self.state.last_turn_used_skill_types.contains(element)
    }

    fn count_team_distinct_types(&self, side: usize) -> i32 {
        let mut types: Vec<&str> = Vec::new();
        for pet in &self.state.sides[side].pets {
            for t in &pet.spec.types {
                if !types.contains(&t.as_str()) {
                    types.push(t.as_str());
                }
            }
        }
        types.len() as i32
    }

    fn lose_energy_all_pets(&mut self, side: usize, amount: i32) {
        let team = &mut self.state.sides[side];
        let active = team.current_idx;
        let mut lost = 0;
        for (idx, pet) in team.pets.iter_mut().enumerate() {
            let actual = pet.lose_energy(amount);
            if idx == active { lost = actual; }
        }
        // Use the actual active loss only. Bench losses never pay for a move.
        self.notify_forced_loss(side, lost);
    }

    fn reset_skill_power_delta(&mut self, side: usize, skill_name: &str) {
        if let Some(entry) = self.state.sides[side]
            .current_pet_mut()
            .skill_overrides
            .get_mut(skill_name)
        {
            entry.power_delta = 0;
        }
    }

    fn invert_positive_stat_buffs(&mut self, side: usize) -> i32 {
        use crate::models::buff::BuffKey;
        let pet = self.state.sides[side].current_pet_mut();
        let mut inverted = 0;
        for (key, entry) in pet.buffs.iter_mut() {
            if let BuffKey::Typed { .. } = key {
                if entry.stacks > 0 {
                    entry.stacks = -entry.stacks;
                    entry.polarity = crate::models::buff::BuffPolarity::Negative;
                    inverted += 1;
                }
            }
        }
        inverted
    }

    fn add_energy_uncapped_by_pet_idx(&mut self, side: usize, pet_idx: usize, amount: i32) {
        if let Some(pet) = self.state.sides[side].pets.get_mut(pet_idx) {
            pet.energy += amount.max(0);
        }
    }

    fn get_last_used_skill_of(
        &self,
        side: usize,
    ) -> Option<crate::models::battle_skill_spec::BattleSkillSpec> {
        self.state.last_used_skill_by_side[side].clone()
    }

    fn fill_empty_skill_slots(
        &mut self,
        side: usize,
        pet_idx: usize,
        source: &crate::models::battle_skill_spec::BattleSkillSpec,
        cost_delta: i32,
    ) -> i32 {
        let pet = &mut self.state.sides[side].pets[pet_idx];
        if !source.is_morph_target() { return 0; }
        let carried = pet.spec.skills.len();
        let slot_cap = 4usize;
        if carried >= slot_cap {
            return 0;
        }
        // Empty slot fillers belong to the carried face until switching out.
        // Unlike mirror reflection they must not disappear at the turn boundary.
        let mut face = pet.spec.skills.clone();
        let mut filled = 0;
        let replacements = pet.skill_replacements.get_or_insert_with(Default::default);
        for slot in carried..slot_cap {
            let mut spec = source.clone();
            spec.energy_cost = (spec.energy_cost - cost_delta).max(0);
            face.push(spec.clone());
            replacements.insert(slot as i32, spec);
            filled += 1;
        }
        pet.skill_slot_order = (0..face.len() as i32).collect();
        pet.carried_skills_override = Some(face);
        filled
    }

    fn drain_transmission_marks(&mut self, side: usize, per_mark: i32) -> i32 {
        if per_mark <= 0 {
            return 0;
        }
        let pet = self.state.sides[side].current_pet_mut();
        let marks = pet.transmission_consumed / per_mark;
        pet.transmission_consumed -= marks * per_mark;
        marks
    }

    fn get_trait_name_of(&self, side: usize) -> Option<String> {
        self.state.sides[side].current_pet().spec.trait_name.clone()
    }

    fn set_trait_name_of(&mut self, side: usize, name: String) {
        self.state.sides[side].current_pet_mut().spec.trait_name = Some(name);
    }

    fn add_stolen_trait(&mut self, side: usize, name: String) -> bool {
        let pet = self.state.sides[side].current_pet();
        // 同名去重：与主特性或既有叠加列表相同则不追加
        if pet.spec.trait_name.as_deref() == Some(name.as_str())
            || pet.stolen_trait_names.contains(&name)
        {
            return false;
        }
        self.state.sides[side]
            .current_pet_mut()
            .stolen_trait_names
            .push(name);
        true
    }

    fn get_stolen_traits(&self, side: usize) -> Vec<String> {
        self.state.sides[side].current_pet().stolen_trait_names.clone()
    }

    fn set_skill_swift_granted(&mut self, side: usize, skill_name: &str) {
        let pet = self.state.sides[side].current_pet_mut();
        let entry = pet
            .skill_overrides
            .entry(skill_name.to_string())
            .or_insert_with(crate::models::skill_override::SkillOverride::new);
        entry.is_swift_granted = true;
    }

    fn set_all_skills_swift_granted(&mut self, side: usize) {
        let names: Vec<String> = self.state.sides[side]
            .current_pet()
            .spec
            .skills
            .iter()
            .map(|s| s.name.clone())
            .collect();
        let pet = self.state.sides[side].current_pet_mut();
        for name in names {
            let entry = pet
                .skill_overrides
                .entry(name)
                .or_insert_with(crate::models::skill_override::SkillOverride::new);
            entry.is_swift_granted = true;
        }
    }

    fn set_skill_permanent_swift_granted(&mut self, side: usize, skill_name: &str) {
        // 存在 PetBattleState 的整场技能身份层（不放 skill_overrides —— 换人下场
        // 会整体清空 overrides，而风隐「授予后当场脱离」要求标记跨换人存活）。
        self.state.sides[side]
            .current_pet_mut()
            .permanent_swift_skill_names
            .insert(skill_name.to_string());
    }

    fn has_permanent_swift_grant(&self, side: usize) -> bool {
        !self.state.sides[side]
            .current_pet()
            .permanent_swift_skill_names
            .is_empty()
    }

    fn set_pending_phantom_rider(&mut self, side: usize, multiplier: f64) {
        self.state.sides[side].current_pet_mut().pending_phantom_rider = Some(multiplier);
    }

    fn set_pending_entry_state(&mut self, side: usize, state_name: String) {
        self.state.pending_entry_state_by_side[side] = Some(state_name);
    }

    fn get_weather_turns(&self) -> i32 {
        self.state.weather_turns
    }

    fn extend_weather(&mut self, weather: Weather, extra_turns: i32) {
        if self.state.weather == weather && extra_turns > 0 {
            self.state.weather_turns += extra_turns;
        }
    }

    fn has_pet_ever_entered(&self, side: usize, pet_idx: usize) -> bool {
        self.state.sides[side]
            .pets
            .get(pet_idx)
            .map(|p| p.ever_entered_battle)
            .unwrap_or(false)
    }

    fn count_teammates_with_type(&self, side: usize, pet_idx: usize, element: &str) -> i32 {
        self.state.sides[side].pets.iter()
            .enumerate()
            .filter(|(i, p)| *i != pet_idx && !p.fainted && p.spec.types.contains(&element.to_string()))
            .count() as i32
    }
    
    fn get_predicted_max_incoming_damage(&self, side: usize) -> i32 {
        // 从 phase_context 获取预测伤害（按 side 分存）
        self.state
            .phase_context
            .predicted_max_incoming_damage
            .get(side)
            .copied()
            .unwrap_or(0)
    }
    
    fn get_bloodline_element(&self, side: usize, pet_idx: usize) -> Option<String> {
        self.state.sides[side].pets[pet_idx].spec.bloodline_element.clone()
    }
    
    fn get_bloodline_type(&self, side: usize, pet_idx: usize) -> Option<String> {
        self.state.sides[side].pets[pet_idx].spec.bloodline_type.clone()
    }
    
    fn add_mark(&mut self, side: usize, mark_type: MarkType, stacks: i32) {
        if stacks <= 0 {
            return;
        }
        // 集中化入口（对齐 Dart `BattleState.applyMark`）：吟游之弦在场时
        // 共存模式（不替换、追加 extras，**只施加目标方**——2026-10-17 用户裁定
        // 不镜像给对手方）；不在场时常规替换模式。龙噬印记
        // "仅首次施加记录回合号"（同回合抑制判定）也统一收敛在此。
        self.state.apply_mark(side, mark_type, stacks);
        // 9D-1（2026-09-10）：施加漏斗单点发射 MarkApplied——skill_effects 直呼
        // 20+ 处全部经此收敛（BattleSide::add_mark 直呼仅剩测试helper），无漏发。
        self.state.add_event(BattleEvent::MarkApplied {
            player_id: self.state.sides[side].player_id().to_string(),
            mark_type: mark_type_str(mark_type).to_string(),
            stacks,
        });
        // 引电爆发（CORR-BATTLE-012 接线，对齐 Dart applyTeamMarkWithInductionCheck；
        // 语义口径 = 用户 2026-07-25 确认）：引电累积到 2 层的瞬间立即爆发——
        // 消耗 2 层并对持有方当前精灵造成 25% maxHp 电系伤害；电系精灵免疫伤害
        // 但仍累积/消耗；一次施加多层可连续爆发（4 层 → 爆发 2 次）。仅对施加
        // 目标方检测（吟游之弦共存不镜像，2026-10-17 裁定后无复制面）。
        if mark_type == MarkType::ElectricInduction && stacks > 0 {
            crate::engine::mark_effect_resolver::MarkEffectResolver::apply_induction_burst_if_due(
                self.state, side,
            );
        }
    }
    
    fn get_trait_buff_stacks_by_pet_idx(&self, side: usize, pet_idx: usize, name: &str) -> i32 {
        self.state.sides[side].pets[pet_idx].trait_buffs.get(name).copied().unwrap_or(0)
    }
    
    fn set_trait_buff_by_pet_idx(&mut self, side: usize, pet_idx: usize, name: &str, stacks: i32) {
        self.state.sides[side].pets[pet_idx].trait_buffs.insert(name.to_string(), stacks);
    }
    
    fn get_current_hp_by_pet_idx(&self, side: usize, pet_idx: usize) -> i32 {
        self.state.sides[side].pets[pet_idx].current_hp
    }
    
    fn get_max_hp_by_pet_idx(&self, side: usize, pet_idx: usize) -> i32 {
        self.state.sides[side].pets[pet_idx].max_hp
    }
    
    fn take_damage_by_pet_idx(&mut self, side: usize, pet_idx: usize, amount: i32) {
        self.state.sides[side].pets[pet_idx].take_damage(amount);
    }

    fn damage_current_pet(&mut self, side: usize, amount: i32) {
        self.state.sides[side].current_pet_mut().take_damage(amount);
    }
    
    fn count_ally_moe_stacks(&self, side: usize, pet_idx: usize) -> i32 {
        self.state.sides[side].pets.iter()
            .enumerate()
            .filter(|(i, _)| *i != pet_idx)
            .map(|(_, p)| p.moe_stacks)
            .sum()
    }
    
    fn get_last_transmission_changes(&self, side: usize) -> Vec<String> {
        self.state.phase_context.last_transmission_changes[side.min(1)]
            .iter()
            .cloned()
            .collect()
    }
    
    fn add_mechanical_variant_reduction(&mut self, side: usize, skill_id: &str, amount: i32) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        *pet.mechanical_variant_reduction.entry(skill_id.to_string()).or_insert(0) += amount;
    }
    
    fn kingdom_night(&self) -> bool { self.state.kingdom_night }

    fn defeated_trait(&self, side: usize) -> Option<String> {
        let team = &self.state.sides[side];
        let slot = self.state.phase_context.defeated_slot.unwrap_or(team.current_idx);
        team.pets.get(slot)?.spec.trait_name.clone()
    }

    fn get_turn(&self) -> i32 {
        self.state.turn
    }
    
    fn set_fainted_turn(&mut self, side: usize, turn: i32) {
        self.state.sides[side].current_pet_mut().fainted_turn = Some(turn);
    }
    
    fn gain_energy_by_pet_idx(&mut self, side: usize, pet_idx: usize, amount: i32) {
        self.state.sides[side].pets[pet_idx].gain_energy(amount);
    }
    
    fn get_current_skill_first_idx(&self) -> Option<usize> {
        self.state.phase_context.current_skill_first_idx
    }
    
    fn count_skills_of_type(&self, side: usize, pet_idx: usize, element: &str) -> i32 {
        self.state.sides[side].pets[pet_idx].spec.skills.iter()
            .filter(|s| s.r#type == element)
            .count() as i32
    }
    
    fn add_skill_cooldown(&mut self, side: usize, skill_name: &str, turns: i32) {
        if turns == 0 || skill_name.is_empty() {
            return;
        }
        // DBT-ENGINE-001 收敛（用户 2026-09-25 裁定）：**叠加**（累加），非取大/
        // 覆盖；键 = 技能名（传动换位不影响）；施加回合记入
        // `cooldowns_applied_this_turn`，回合末 tick 跳过 → 「N 回合冷却 =
        // 第 a+N+1 回合可用」。
        let pet = self.state.sides[side].current_pet_mut();
        let entry = pet
            .skill_cooldowns
            .entry(skill_name.to_string())
            .or_insert(0);
        *entry = (*entry + turns).max(0);
        if *entry == 0 {
            pet.skill_cooldowns.remove(skill_name);
        } else {
            pet.cooldowns_applied_this_turn.insert(skill_name.to_string());
        }
    }
    
    fn apply_buff_by_pet_idx(&mut self, side: usize, pet_idx: usize, stat: &str, delta: i32) {
        if delta == 0 { return; }
        let buff_type = match stat {
            "attack" => BuffType::Attack,
            "magicAttack" => BuffType::MagicAttack,
            "defense" => BuffType::Defense,
            "magicDefense" => BuffType::MagicDefense,
            "speed" => BuffType::Speed,
            "power" => BuffType::Power,
            // 吸血 / 威力：与 apply_buff 同键表（后备精灵定向路径同语义）
            "vampirism" => BuffType::Vampirism,
            _ => return,
        };
        let pet = &mut self.state.sides[side].pets[pet_idx];
        let key = BuffKey::Typed { buff_type, halved: false, source: None, from_trait: false };
        let existing = pet.buffs.get(&key).map(|e| e.stacks).unwrap_or(0);
        let new_stacks = existing + delta;
        if new_stacks == 0 {
            pet.buffs.remove(&key);
        } else {
            let polarity = if new_stacks > 0 { BuffPolarity::Positive } else { BuffPolarity::Negative };
            pet.buffs.insert(key, BuffEntry { stacks: new_stacks, polarity, parasite_source: None, duration: None });
        }
        // 9D-4：同 apply_buff 漏斗，后备精灵定向路径。
        self.state.add_event(BattleEvent::StatStageChanged {
            pet_id: self.state.sides[side].pets[pet_idx].spec.id.clone(),
            stat_name: stat.to_string(),
            delta,
        });
    }
    
    fn apply_buff_delta(&mut self, side: usize, key: &str, delta: i32) {
        if delta == 0 { return; }
        let pet = &mut self.state.sides[side].current_pet_mut();
        // 通过 key 字符串查找已有 buff。
        // 确定性（审计 P1-确定性）：同一 buff_type 存在 halved:true/false 多个
        // BuffKey 变体时会同时命中，先取完整键名精确匹配，再按键名序取最小者，
        // 禁止依赖 HashMap 迭代序的 first()。
        let mut matching_keys: Vec<BuffKey> = pet.buffs.keys()
            .filter(|k| format!("{:?}", k) == key || {
                if let BuffKey::Typed { buff_type, .. } = k {
                    format!("{:?}", buff_type) == key
                } else { false }
            })
            .cloned()
            .collect();
        matching_keys.sort_by(|a, b| format!("{:?}", a).cmp(&format!("{:?}", b)));
        // 完整键名精确匹配优先（halved 变体并存时消歧）
        if matching_keys.len() > 1 && matching_keys.iter().any(|k| format!("{:?}", k) == key) {
            matching_keys.retain(|k| format!("{:?}", k) == key);
        }
        if let Some(k) = matching_keys.first() {
            if let Some(entry) = pet.buffs.get_mut(k) {
                entry.stacks += delta;
                if entry.stacks <= 0 {
                    pet.buffs.remove(k);
                }
            }
        }
    }
    
    fn transfer_buffs(
        &mut self,
        from_side: usize,
        from_idx: usize,
        to_side: usize,
        to_idx: usize,
    ) -> i32 {
        if from_side == to_side && from_idx == to_idx {
            return 0;
        }
        if from_side == to_side && self.state.phase_context.inherited_on_exit { return 0; }
        let (buffs, permanent, debuffs, moe, induction, statuses) = {
            let Some(src) = self
                .state
                .sides
                .get(from_side)
                .and_then(|s| s.pets.get(from_idx))
            else {
                return 0;
            };
            (
                src.buffs
                    .iter()
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect::<Vec<_>>(),
                src.permanent_buffs
                    .iter()
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect::<Vec<_>>(),
                src.permanent_debuffs
                    .iter()
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect::<Vec<_>>(),
                src.moe_stacks, src.induction_stacks,
                // 2026-12-25：协议 buff_type=2（减益）的异常状态（中毒/灼烧/冻结/寄生）
                // 属于「减益」，孤傲继承文本「增益和减益会被更换入场的精灵继承」应含它们；
                // 旧实现只搬 buff 表 ⇒ 中毒状态在换出清理时丢失（转毒链路缺件）。
                // 眩晕（协议 buff_type=3）不在此列；麻痹为引擎臆造状态不搬。
                // PR #493 一并继承萌化与引电（官方：萌化「下场不会消失」、引电为独立负面效果）。
                src.status_effects
                    .iter()
                    .filter(|s| {
                        matches!(
                            s.r#type,
                            StatusType::Poison
                                | StatusType::Burn
                                | StatusType::Freeze
                                | StatusType::Parasite
                        ) && s.stacks > 0
                    })
                    .cloned()
                    .collect::<Vec<_>>(),
            )
        };
        let Some(dst) = self
            .state
            .sides
            .get_mut(to_side)
            .and_then(|s| s.pets.get_mut(to_idx))
        else {
            return 0;
        };
        let mut count = 0;
        for (key, entry) in buffs {
            merge_buff_entry(&mut dst.buffs, key, &entry);
            count += 1;
        }
        for (key, entry) in permanent {
            merge_buff_entry(&mut dst.permanent_buffs, key, &entry);
            count += 1;
        }
        for (key, entry) in debuffs {
            merge_buff_entry(&mut dst.permanent_debuffs, key, &entry);
            count += 1;
        }
        for st in statuses {
            // 经 add_status 走系别/特性免疫判定（免疫则继承不生效，符合规则）。
            if dst.add_status(st.r#type, st.stacks) {
                if let Some(s) = dst.status_effects.iter_mut().find(|s| s.r#type == st.r#type) {
                    if s.parasited_by.is_none() { s.parasited_by = st.parasited_by; }
                }
                count += 1;
            }
        }
        if induction > 0 { dst.induction_stacks += induction; count += 1; }
        if moe > 0 {
            let n = moe.min(dst.moe_cap());
            if n > 0 { dst.moe_stacks += n; dst.apply_devolution_by(n); count += 1; }
        }
        if from_side == to_side { self.state.phase_context.inherited_on_exit = true; }
        // ADR-344：降级层不再按减益随换人移交（官方 buff_type 2→3）；它仍按
        // ADR-338 的协议事实**留在原精灵身上**（换人不清除、场下不增长）。
        count
    }

    fn copy_positive_buffs(&mut self, from_side: usize, to_side: usize) -> i32 {
        let (buffs, permanent) = {
            let src = self.state.sides[from_side].current_pet();
            (
                src.buffs
                    .iter()
                    .filter(|(_, e)| {
                        matches!(
                            e.polarity,
                            BuffPolarity::Positive | BuffPolarity::Permanent
                        ) && e.stacks > 0
                    })
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect::<Vec<_>>(),
                src.permanent_buffs
                    .iter()
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect::<Vec<_>>(),
            )
        };
        let dst = self.state.sides[to_side].current_pet_mut();
        let mut count = 0;
        for (key, entry) in buffs {
            merge_buff_entry(&mut dst.buffs, key, &entry);
            count += 1;
        }
        for (key, entry) in permanent {
            merge_buff_entry(&mut dst.permanent_buffs, key, &entry);
            count += 1;
        }
        count
    }

    fn copy_buff_by_label(
        &mut self,
        from_side: usize,
        to_side: usize,
        label: &str,
        delta: i32,
    ) -> bool {
        if delta <= 0 {
            return false;
        }
        let found = {
            let src = self.state.sides[from_side].current_pet();
            let matches = |k: &BuffKey| match k {
                BuffKey::Typed { buff_type, .. } => format!("{:?}", buff_type) == label,
                other => format!("{:?}", other) == label,
            };
            src.buffs
                .iter()
                .find(|(k, e)| {
                    matches(k)
                        && matches!(
                            e.polarity,
                            BuffPolarity::Positive | BuffPolarity::Permanent
                        )
                })
                .map(|(k, e)| (k.clone(), e.clone(), false))
                .or_else(|| {
                    src.permanent_buffs
                        .iter()
                        .find(|(k, _)| matches(k))
                        .map(|(k, e)| (k.clone(), e.clone(), true))
                })
        };
        let Some((key, mut entry, permanent)) = found else {
            return false;
        };
        entry.stacks = delta;
        entry.polarity = if permanent {
            BuffPolarity::Permanent
        } else {
            BuffPolarity::Positive
        };
        let dst = self.state.sides[to_side].current_pet_mut();
        let map = if permanent {
            &mut dst.permanent_buffs
        } else {
            &mut dst.buffs
        };
        merge_buff_entry(map, key, &entry);
        true
    }

    fn amplify_negative_buffs(&mut self, side: usize, amount: i32) -> i32 {
        if amount <= 0 {
            return 0;
        }
        let pet = self.state.sides[side].current_pet_mut();
        let mut count = 0;
        for entry in pet.buffs.values_mut() {
            if entry.polarity == BuffPolarity::Negative && entry.stacks != 0 {
                if entry.stacks < 0 {
                    entry.stacks -= amount;
                } else {
                    entry.stacks += amount;
                }
                count += 1;
            }
        }
        for entry in pet.permanent_debuffs.values_mut() {
            if entry.stacks < 0 {
                entry.stacks -= amount;
            } else {
                entry.stacks += amount;
            }
            count += 1;
        }
        // ADR-344：降级层不再是减益 ⇒ 灰色肖像「已有减益层数+3」不再加层。
        count
    }

    fn count_complete_choice_uses(&self, side: usize) -> i32 {
        let mut total = 0;
        for pet in &self.state.sides[side].pets {
            for history in pet.skill_choice_history.values() {
                let light = history.get(&SkillChoice::Light).copied().unwrap_or(0);
                let dark = history.get(&SkillChoice::Dark).copied().unwrap_or(0);
                total += light.min(dark);
            }
        }
        total
    }

    fn add_devotion(&mut self, side: usize, devotion_type: crate::models::devotion_type::DevotionType, count: i32) {
        if count <= 0 {
            return;
        }
        // ADR-389：新授予一律写语义类型（FlyCut→Power / Swarm→Combo），
        // 旧别名只保留读取兼容，禁止再产生第二套键。
        let devotion_type = devotion_type.canonical();
        let side_ref = &mut self.state.sides[side];
        *side_ref.devotions.entry(devotion_type).or_insert(0) += count;
    }

    fn get_devotion_stacks(&self, side: usize, devotion_type: crate::models::devotion_type::DevotionType) -> i32 {
        // ADR-389：主类型 + 历史别名合并（旧状态无迁移成本）。
        self.state.sides[side].devotion_stacks(devotion_type)
    }

    fn pseudo_seed(&self, salt: u64) -> u64 {
        crate::engine::pseudo_random::mix_seed(self.state, salt)
    }

    fn grant_random_devotion(&mut self, side: usize, count: i32) {
        // 确定性伪随机（CORR-BATTLE-001；盐混入循环序号保证逐次分流）。
        let all = crate::models::devotion_type::DevotionType::all();
        let len = all.len();
        for i in 0..count {
            let idx =
                crate::engine::pseudo_random::pick_index(self.state, 0x51A0_000A ^ i as u64, len);
            let chosen = all[idx];
            let side_ref = &mut self.state.sides[side];
            *side_ref.devotions.entry(chosen).or_insert(0) += 1;
        }
    }

    fn active_cost_delta(&self, side: usize) -> Option<i32> {
        self.state.phase_context.active_cost_delta.filter(|(i,_)| *i == side).map(|(_,n)| n)
    }

    fn timed_cost_on_slots(&mut self, side: usize, selected: Option<bool>, amount: i32) {
        let chosen = self.state.phase_context.selected_skill_indices_this_turn[side];
        let pet = self.state.sides[side].current_pet();
        // Only copy identity keys for the affected moves, never clone skill specs.
        let mut names: [Option<String>; 4] = Default::default();
        for (slot, skill) in pet.runtime_skills_refs().into_iter().take(4).enumerate() {
            if skill.is_common { continue; }
            let applies = selected.map_or_else(|| skill.is_attack(), |include| include == (chosen == Some(slot)));
            if applies { names[slot] = Some(skill.name.clone()); }
        }
        let pet = self.state.sides[side].current_pet_mut();
        for name in names.into_iter().flatten() {
            let entry = pet.skill_overrides.entry(name).or_default();
            entry.timed_cost_delta += amount;
            entry.duration = Some(self.rules.param_i32(615, 3));
        }
    }

    fn get_current_skill_choice(&self) -> Option<crate::models::skill_choice::SkillChoice> {
        self.state.phase_context.current_skill_choice
            .as_ref()
            .map(|s| crate::models::skill_choice::SkillChoice::parse(s))
    }

    fn get_moe_stacks(&self, side: usize) -> i32 {
        self.state.sides[side].current_pet().moe_stacks
    }

    fn get_skill_cost_delta(&self, side: usize, skill_name: &str) -> i32 {
        self.state.sides[side]
            .current_pet()
            .skill_overrides
            .get(skill_name)
            .map(|o| o.cost_delta)
            .unwrap_or(0)
    }

    fn get_cumulative_energy_spent(&self, side: usize) -> i32 {
        self.state
            .sides
            .get(side)
            .map(|s| s.current_pet().cumulative_energy_spent)
            .unwrap_or(0)
    }

    fn get_delayed_gain_energy(&self, side: usize) -> i32 {
        self.state
            .sides
            .get(side)
            .map(|s| s.current_pet().delayed_gain_energy)
            .unwrap_or(0)
    }

    fn set_delayed_gain_energy(&mut self, side: usize, amount: i32) {
        if let Some(side_state) = self.state.sides.get_mut(side) {
            side_state.current_pet_mut().delayed_gain_energy = amount.max(0);
        }
    }

    fn add_skill_power_delta(&mut self, side: usize, skill_name: &str, delta: i32) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        let entry = pet.skill_overrides
            .entry(skill_name.to_string())
            .or_insert_with(crate::models::skill_override::SkillOverride::new);
        entry.power_delta += delta;
    }

    fn add_skill_hit_count_delta(&mut self, side: usize, skill_name: &str, delta: i32) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        let entry = pet.skill_overrides
            .entry(skill_name.to_string())
            .or_insert_with(crate::models::skill_override::SkillOverride::new);
        entry.hit_count_delta += delta;
    }

    fn set_extra_transmission(&mut self, side: usize, skill: &BattleSkillSpec, amount: i32) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        // 对齐 Dart：按技能在 spec.skills 的下标 → 在当前槽位顺序中的号位写入。
        let Some(spec_idx) = pet.spec.skills.iter().position(|s| s.id == skill.id) else {
            return;
        };
        let Some(pos) = pet.skill_slot_order.iter().position(|&v| v as usize == spec_idx) else {
            return;
        };
        pet.extra_transmission_this_turn += amount;
        pet.extra_transmission_position = pos as i32;
    }

    fn add_skill_power_delta_to_all(&mut self, side: usize, delta: i32) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        let skill_names: Vec<String> = pet.spec.skills.iter().map(|s| s.name.clone()).collect();
        for name in &skill_names {
            let entry = pet.skill_overrides
                .entry(name.clone())
                .or_insert_with(crate::models::skill_override::SkillOverride::new);
            entry.power_delta += delta;
        }
    }

    fn add_skill_counter_cost_delta(&mut self, side: usize, skill_name: &str, delta: i32) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        let entry = pet
            .skill_overrides
            .entry(skill_name.to_string())
            .or_insert_with(crate::models::skill_override::SkillOverride::new);
        entry.counter_cost_delta += delta;
    }

    fn reset_skill_counter_cost_delta(&mut self, side: usize, skill_name: &str) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        if let Some(entry) = pet.skill_overrides.get_mut(skill_name) {
            entry.counter_cost_delta = 0;
        }
    }

    fn set_pet_concealed(&mut self, side: usize, pet_idx: usize, concealed: bool) {
        self.state.sides[side].pets[pet_idx].is_concealed = concealed;
    }

    fn set_pet_disguised(&mut self, side: usize, pet_idx: usize, disguised: bool) {
        self.state.sides[side].pets[pet_idx].is_disguised = disguised;
    }

    fn set_pending_an_ke_switch(&mut self, side: usize, value: bool) {
        self.state.sides[side].current_pet_mut().pending_an_ke_switch = value;
    }

    fn double_skill_power_multiplier(&mut self, side: usize, skill_name: &str) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        let entry = pet
            .skill_overrides
            .entry(skill_name.to_string())
            .or_insert_with(crate::models::skill_override::SkillOverride::new);
        entry.power_multiplier *= self.rules.param_f64(173, 2.0);
    }

    fn has_used_attack_skill_this_turn(&self, side: usize) -> bool {
        self.state.used_attack_skill_this_turn.contains(&side)
    }

    fn has_current_pet_used_attack_skill_this_turn(&self, side: usize) -> bool {
        let Some(side_state) = self.state.sides.get(side) else {
            return false;
        };
        self.state
            .used_attack_skill_pets_this_turn
            .contains(&(side, side_state.current_idx))
    }

    fn remove_all_positive_buffs(&mut self, side: usize) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        pet.buffs.retain(|_, e| e.polarity != BuffPolarity::Positive);
    }

    fn double_positive_buffs(&mut self, side: usize) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        for entry in pet.buffs.values_mut() {
            if entry.polarity == BuffPolarity::Positive {
                entry.stacks *= self.rules.param_i32(611, 2);
            }
        }
    }

    fn get_mark_stacks(&self, side: usize, mark_type: MarkType) -> i32 {
        self.state.sides[side].stacks_of(mark_type)
    }

    fn get_skill_use_count(&self, side: usize, skill_name: &str) -> i32 {
        self.state.sides[side]
            .current_pet()
            .skill_use_counts
            .get(skill_name)
            .copied()
            .unwrap_or(0)
    }

    fn increment_skill_use_count(&mut self, side: usize, skill_name: &str) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        *pet.skill_use_counts
            .entry(skill_name.to_string())
            .or_insert(0) += 1;
    }

    fn add_skill_cost_delta(&mut self, side: usize, skill_name: &str, delta: i32) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        let entry = pet
            .skill_overrides
            .entry(skill_name.to_string())
            .or_insert_with(crate::models::skill_override::SkillOverride::new);
        entry.cost_delta += delta;
    }

    fn marks_on(&self, side: usize) -> Vec<(MarkType, i32)> {
        ALL_MARK_TYPES
            .iter()
            .map(|t| (*t, self.state.sides[side].stacks_of(*t)))
            .filter(|(_, stacks)| *stacks > 0)
            .collect()
    }

    fn reduce_mark(&mut self, side: usize, mark_type: MarkType, amount: i32) {
        if amount <= 0 {
            return;
        }
        let before = self.state.sides[side].stacks_of(mark_type);
        self.state.sides[side].reduce_mark(mark_type, amount);
        // 9D-1：实际扣减层数（库存不足时 amount 可能未扣满）发 MarkConsumed。
        let consumed = before - self.state.sides[side].stacks_of(mark_type);
        if consumed > 0 {
            self.state.add_event(BattleEvent::MarkConsumed {
                player_id: self.state.sides[side].player_id().to_string(),
                mark_type: mark_type_str(mark_type).to_string(),
                stacks: consumed,
            });
        }
    }

    fn has_switched_in_this_turn(&self, side: usize) -> bool {
        self.state.switched_in_this_turn.contains(&side)
    }

    fn set_skill_pierce_this_turn(&mut self, side_idx: usize, skill_name: &str) {
        let pet = &mut self.state.sides[side_idx].current_pet_mut();
        let entry = pet
            .skill_overrides
            .entry(skill_name.to_string())
            .or_insert_with(SkillOverride::new);
        entry.is_pierce_this_turn = true;
    }

    fn get_countered_skill_spec(&self, side_idx: usize) -> Option<BattleSkillSpec> {
        self.state
            .phase_context
            .countered_skill_specs
            .get(&side_idx)
            .cloned()
    }

    fn replace_skill_permanently(
        &mut self,
        side_idx: usize,
        from_skill_name: &str,
        to_skill_name: &str,
    ) -> bool {
        let Some(replacement) = self.state.global_skill_pool.get(to_skill_name).cloned() else {
            return false;
        };
        self.replace_skill_with_spec(side_idx, from_skill_name, replacement)
    }

    fn replace_skill_with_spec(
        &mut self,
        side_idx: usize,
        from_skill_name: &str,
        replacement: BattleSkillSpec,
    ) -> bool {
        let pet = self.state.sides[side_idx].current_pet_mut();
        pet.permanent_skill_name_replacements
            .insert(from_skill_name.to_string(), replacement);
        true
    }

    // ── 复杂机制技能支持（阶段3.16 空壳技能修复批次）──

    fn side_switched_in_this_turn(&self, side: usize) -> bool {
        self.state.switched_in_this_turn.contains(&side)
    }

    fn swap_buffs_with_opponent(&mut self, side: usize) {
        let opp = self.state.opponent_index(side);
        // 先取出一方（std::mem::take 依赖 HashMap: Default），再写入另一方，避免交叉借用
        let a_buffs = std::mem::take(&mut self.state.sides[side].current_pet_mut().buffs);
        let a_permanent = std::mem::take(&mut self.state.sides[side].current_pet_mut().permanent_buffs);
        let b_buffs = std::mem::take(&mut self.state.sides[opp].current_pet_mut().buffs);
        let b_permanent = std::mem::take(&mut self.state.sides[opp].current_pet_mut().permanent_buffs);
        self.state.sides[side].current_pet_mut().buffs = b_buffs;
        self.state.sides[side].current_pet_mut().permanent_buffs = b_permanent;
        self.state.sides[opp].current_pet_mut().buffs = a_buffs;
        self.state.sides[opp].current_pet_mut().permanent_buffs = a_permanent;
        let a = self.state.sides[side].current_pet();
        let (am, ai) = (a.moe_stacks, a.induction_stacks);
        let b = self.state.sides[opp].current_pet();
        let (bm, bi) = (b.moe_stacks, b.induction_stacks);
        for (idx, m, ind) in [(side,bm,bi),(opp,am,ai)] {
            let pet = self.state.sides[idx].current_pet_mut();
            pet.induction_stacks = ind;
            pet.sync_moe_stacks_from_protocol(0);
            if m > 0 { self.add_moe_stacks(idx,m); }
        }
        // ADR-344：降级层不再是减益 ⇒ 欺诈契约不交换降级层（永久加成 +39/+20
        // 同样不交换——两代口径一致）。
    }

    fn mark_detached_switch_out_return(&mut self, side: usize) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        pet.is_off_field = true;
        pet.pending_return_this_turn = true;
        // 待执行标记：技能阶段步骤 9.6 检测后执行**完整下场阶段**
        //（对齐 Dart `pendingDetachedSwitchOut`，技能效果只置标记、引擎执行流程）
        pet.pending_detached_switch_out = true;
        // 下回合所选技能使用次数+1（对齐 Dart pendingSkillUsageBonusNextTurn；
        // 消费点 = skill_phase_resolver 步骤10.5 额外释放额度，此前注释过期）
        pet.pending_skill_usage_bonus_next_turn += 1;
    }

    fn force_return_enemy(&mut self, side: usize) -> bool {
        let opp = self.state.opponent_index(side);
        let enemy = &mut self.state.sides[opp].current_pet_mut();
        if !enemy.is_off_field {
            return false;
        }
        enemy.is_off_field = false;
        enemy.pending_return_this_turn = false;
        true
    }

    fn swap_skill_slots_around_skill(&mut self, side: usize, skill_name: &str) -> bool {
        let pet = &mut self.state.sides[side].current_pet_mut();
        // 定位技能在 spec.skills 中的索引（skill_slot_order 存的是 spec 索引）
        let spec_idx = match pet.spec.skills.iter().position(|s| s.name == skill_name) {
            Some(i) => i as i32,
            None => return false,
        };
        // 定位技能当前显示槽位（slot_order 中的位置）
        let pos = match pet.skill_slot_order.iter().position(|&v| v == spec_idx) {
            Some(p) => p,
            None => return false,
        };
        // 2号位（位置1）交换1号位与3号位；3号位（位置2）交换2号位与4号位；
        // 1号位/4号位无左右两侧，不交换（对齐 Dart 限制）
        let (left, right) = match pos {
            1 => (0usize, 2usize),
            2 => (1usize, 3usize),
            _ => return false,
        };
        if right >= pet.skill_slot_order.len() {
            return false;
        }
        pet.skill_slot_order.swap(left, right);
        true
    }

    fn shuffle_skill_slots(&mut self, side: usize) -> bool {
        // 先取种子（不可变借用），再对槽位做 Fisher-Yates 确定性洗牌。
        let seed = self.pseudo_seed(0x5A11_0F5E_u64 ^ side as u64) | 1;
        let pet = &mut self.state.sides[side].current_pet_mut();
        let len = pet.skill_slot_order.len();
        if len < 2 {
            return false;
        }
        let mut rng = seed;
        for i in (1..len).rev() {
            rng = rng
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            let j = ((rng >> 33) as usize) % (i + 1);
            pet.skill_slot_order.swap(i, j);
        }
        true
    }

    fn accumulate_charged_power_if_charging(&mut self, side: usize, own_skill_name: &str, power: i32) -> bool {
        let pet = &mut self.state.sides[side].current_pet_mut();
        // 仅在蓄力技能是"自己"（own_skill）时累积（对齐 Dart onAfterTakenDamage 判定）
        let charging_idx = match pet.charging_skill_index {
            Some(i) if i >= 0 && (i as usize) < pet.spec.skills.len() => i as usize,
            _ => return false,
        };
        if pet.spec.skills[charging_idx].name != own_skill_name {
            return false;
        }
        let acc = pet.charged_enemy_power_accumulated.unwrap_or(0);
        pet.charged_enemy_power_accumulated = Some(acc + power);
        true
    }

    fn clear_charged_enemy_power_accumulated(&mut self, side: usize) {
        let pet = &mut self.state.sides[side].current_pet_mut();
        pet.charged_enemy_power_accumulated = None;
    }

    fn on_gan_dian_entry(&mut self, side: usize) -> bool {
        let pet = &mut self.state.sides[side].current_pet_mut();
        // 首次入场（has_initially_entered == false）：仅做标记，不递增；
        // 再次入场（离场后返场）：离场次数 +1
        if !pet.has_initially_entered {
            pet.has_initially_entered = true;
            return false;
        }
        pet.gan_dian_leave_count += 1;
        true
    }

    fn add_persistent_power_to_attack_skills_by_type(&mut self, side: usize, delta: i32) -> i32 {
        let pet = &mut self.state.sides[side].current_pet_mut();
        let mut types_seen = std::collections::HashSet::new();
        let mut affected = 0;
        for s in &pet.spec.skills {
            // 仅攻击技能参与；每种系别至多取 1 个（遍历顺序中的第一个）
            if !s.is_attack() {
                continue;
            }
            if !types_seen.insert(s.r#type.clone()) {
                continue;
            }
            let entry = pet.persistent_power_bonuses.entry(s.name.clone()).or_insert(0);
            *entry += delta;
            affected += 1;
        }
        affected
    }

    fn swap_carried_skills_with_opponent(&mut self, side: usize) -> bool {
        use crate::abilities::skill_effects::transmission_skill_effects::is_position_locked_skill;
        let opp = self.state.opponent_index(side);
        // 口径（DBT-ENGINE-015，2026-11-07 二轮修订，用户/朋友实机）：
        // ①**整份携带列表逐号位互换**（含「隐藏条款」自身；读取 carried_skills() ⇒
        //   基准 = 当前号位排布，含传动/既有覆写结果）。**双方槽数可不等**：
        //   「只带一个隐藏条款、其余槽位留空」是实机存在的玩法——交换后敌方只剩
        //   「隐藏条款」，我方拿到敌方全部技能（多出的号位按对方列表补齐/消失）。
        // ②**位置锁定技能（锁芯/主轴「此技能位置不会改变」）不参与交换**：锁定方
        //   保留自己的技能，**对方该号位变空**（该条目消失，不是双方都保留）。
        //   **接收方该号位锁定 ⇒ 换过来的技能直接丢弃、不顺延到其他号位**
        //   （用户 2026-11-09 确认保持现状；例：敌方只带隐藏条款、我方 0 号位主轴
        //   ⇒ 隐藏条款双方都拿不到）。
        // ③已知近似（DBT-ENGINE-042）：号位中段的「变空」目前以**紧凑列表**表达
        //   （后续技能序号前移），引擎无「四槽含空位」模型；待实机确认是否需要保位。
        let my_skills = self.state.sides[side].current_pet().carried_skills();
        let enemy_skills = self.state.sides[opp].current_pet().carried_skills();
        if my_skills.is_empty() || enemy_skills.is_empty() {
            return false;
        }
        let mut new_mine: Vec<crate::models::battle_skill_spec::BattleSkillSpec> = Vec::new();
        let mut new_enemy: Vec<crate::models::battle_skill_spec::BattleSkillSpec> = Vec::new();
        let max_len = my_skills.len().max(enemy_skills.len());
        for i in 0..max_len {
            let mine = my_skills.get(i);
            let theirs = enemy_skills.get(i);
            let mine_locked = mine
                .map(|s| is_position_locked_skill(&s.name))
                .unwrap_or(false);
            let theirs_locked = theirs
                .map(|s| is_position_locked_skill(&s.name))
                .unwrap_or(false);
            // 我方结果列表 = 对方列表（逐号位），但：我方锁定技留在原位；
            // 对方锁定技不交出来（该号位变空）；对方没有该号位时我方也不留自己的
            // （我方那份已整体移交对方，见下一段）。
            if mine_locked {
                new_mine.push(mine.unwrap().clone());
            } else if let Some(t) = theirs {
                if !theirs_locked {
                    new_mine.push(t.clone());
                }
            }
            // 对方结果列表 = 我方列表（逐号位），锁定规则对称。
            if theirs_locked {
                new_enemy.push(theirs.unwrap().clone());
            } else if let Some(m) = mine {
                if !mine_locked {
                    new_enemy.push(m.clone());
                }
            }
        }
        let names = |skills: &[crate::models::battle_skill_spec::BattleSkillSpec]| {
            skills.iter().map(|s| s.name.clone()).collect::<Vec<_>>()
        };
        if names(&new_mine) == names(&my_skills) && names(&new_enemy) == names(&enemy_skills) {
            return false;
        }
        self.state.sides[side].current_pet_mut().carried_skills_override = Some(new_mine);
        self.state.sides[opp].current_pet_mut().carried_skills_override = Some(new_enemy);
        true
    }

    fn actual_healing_total(&self, side: usize) -> i32 {
        self.state.sides[side].current_pet().actual_healing_total
    }
    fn schedule_reboot(&mut self, side: usize) {
        self.state.sides[side].current_pet_mut().reboot_until = Some(self.state.turn + (self.rules.param_i32(753, 1) as i32));
    }
    fn get_healed_this_turn(&self, side: usize) -> i32 {
        self.state.sides[side].current_pet().healed_this_turn
    }

    fn morph_skill_from_teammates(&mut self, side: usize, name: &str) -> bool {
        self.roll_copy(side, name, CopySource::Ally)
    }

    fn morph_skill_from_enemy_team(&mut self, side: usize, name: &str) -> bool {
        self.roll_copy(side, name, CopySource::Enemy)
    }

    fn morph_skill_from_skill_pool(&mut self, side: usize, name: &str) -> bool {
        self.roll_copy(side, name, CopySource::Pool)
    }

    fn grant_extra_skills_on_leader(&mut self, side: usize) -> usize {
        use std::collections::HashSet;
        // 读取已装备技能（排除 is_common 通用注入）与幂等标记
        let (pet_id, pet_name, equipped_names, equipped_types) = {
            let pet = &self.state.sides[side].current_pet();
            if pet.extra_skills_granted {
                return 0;
            }
            let equipped_names: HashSet<String> = pet
                .spec
                .skills
                .iter()
                .filter(|s| !s.is_common)
                .map(|s| s.name.clone())
                .collect();
            let equipped_types: HashSet<String> = pet
                .spec
                .skills
                .iter()
                .filter(|s| !s.is_common)
                .map(|s| s.r#type.clone())
                .collect();
            (
                pet.spec.id.clone(),
                pet.spec.name.clone(),
                equipped_names,
                equipped_types,
            )
        };
        // 标记已触发（无论是否选出，避免每次首领化/入场重复尝试）
        self.state.sides[side].current_pet_mut().extra_skills_granted = true;

        // 候选：技能池中未装备（按 name 去重）+ 非通用注入
        let pool = self
            .state
            .skill_pools
            .get(&pet_id)
            .cloned()
            .unwrap_or_default();
        let mut candidates: Vec<BattleSkillSpec> = pool
            .into_iter()
            .filter(|s| !s.is_common && !equipped_names.contains(&s.name))
            .collect();
        // 优先未携带系别（false 排前），其次已携带系别（对齐 Flutter preferred/others）
        candidates.sort_by_key(|s| equipped_types.contains(&s.r#type));

        // 确定性伪随机选取（CORR-BATTLE-001；偏移混盐避免连续取到同一技能）
        let base_seed = self.pseudo_seed(0x51A0_0009);
        let mut offset = 0u128;
        let mut selected: Vec<BattleSkillSpec> = Vec::new();
        let mut selected_types: HashSet<String> = HashSet::new();
        while selected.len() < (self.rules.param_i32(613, 3) as usize) && !candidates.is_empty() {
            let idx = crate::engine::pseudo_random::pick_index_from_seed(
                base_seed ^ (offset as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15),
                candidates.len(),
            );
            let s = candidates.remove(idx);
            offset += 9973;
            // 系别互斥：任意系别最多 1 个
            if selected_types.contains(&s.r#type) {
                continue;
            }
            selected_types.insert(s.r#type.clone());
            selected.push(s);
        }

        // 返回值 = 实际「授予」数量（不含保留的聚能；修复前恰好等于 extra_skills.len()
        // 是因为覆盖把聚能丢了，修复后需显式计数）。
        let mut granted_count = 0usize;
        if !selected.is_empty() {
            // 先写入额外技能（作用域内借用 pet）。
            // B3（2026-10-27 · 审计 B3-1 次生缺陷）：保留 extra_skills 首位的通用技能
            // 「聚能」——契约 = [聚能] + 授予技（8 槽 = 4 携带 + 聚能 + 3 授予，
            // corrections_battle.md §固定 8 槽）。原实现整体覆盖 → 聚能丢失
            //（runtime 7 槽、聚能不可用）。
            granted_count = selected.len();
            let names: Vec<String> = {
                let pet = &mut self.state.sides[side].current_pet_mut();
                let common: Vec<_> = pet
                    .extra_skills
                    .iter()
                    .filter(|s| s.is_common)
                    .cloned()
                    .collect();
                pet.extra_skills = common.into_iter().chain(selected.into_iter()).collect();
                pet.extra_skills.iter().map(|s| s.name.clone()).collect()
            };
            // 首领化授予额外技能 → 暂停等待玩家重新选择本回合技能
            //（对齐 Dart needsSkillReselection：execute_turn 检测后暂停并返回 None）
            self.state.needs_skill_reselection = true;
            self.state.add_log(format!(
                "  [夺目] {} 获得 {} 个额外技能：{}",
                pet_name,
                names.len(),
                names.join("、")
            ));
        } else {
            self.state
                .add_log(format!("  [夺目] {} 技能池中所有技能已装备，无额外技能可授予", pet_name));
        }
        granted_count
    }

    fn get_side_pet_count(&self, side_idx: usize) -> usize {
        self.state.sides[side_idx].pets.len()
    }

    fn get_current_pet_idx(&self, side_idx: usize) -> usize {
        self.state.sides[side_idx].current_idx
    }

    fn transmission_loadout(&self, side_idx: usize, pet_idx: usize) -> Vec<BattleSkillSpec> {
        let pet = &self.state.sides[side_idx].pets[pet_idx];
        pet.carried_skills_override.as_deref().unwrap_or(&pet.spec.skills).to_vec()
    }

    fn get_carried_skills(&self, side_idx: usize, pet_idx: usize) -> Vec<BattleSkillSpec> {
        self.state.sides[side_idx].pets[pet_idx].carried_skills()
    }

    fn set_carried_skills_override(
        &mut self,
        side_idx: usize,
        pet_idx: usize,
        skills: Vec<BattleSkillSpec>,
    ) {
        self.state.sides[side_idx].pets[pet_idx].carried_skills_override = Some(skills);
    }

    fn set_inherited_damage_reduction(&mut self, side: usize, multiplier: f64) {
        self.state.sides[side].inherited_damage_reduction = Some(multiplier);
    }

    fn reduce_defense_skill_cooldowns(&mut self, side: usize, amount: i32) {
        if amount <= 0 {
            return;
        }
        let pet = self.state.sides[side].current_pet_mut();
        // 仅防御技能受影响（官方文本「壁垒：防御技能冷却-1」）；键为技能名，
        // 经 runtime 技能表判定类别
        let defense_names: std::collections::HashSet<String> = pet
            .runtime_skills()
            .iter()
            .filter(|s| s.is_defense())
            .map(|s| s.name.clone())
            .collect();
        for (name, value) in pet.skill_cooldowns.iter_mut() {
            if defense_names.contains(name) {
                *value = (*value - amount).max(0);
            }
        }
        pet.skill_cooldowns.retain(|_, v| *v > 0);
    }

    fn set_countered_skill_cooldown(&mut self, countering_side: usize, turns: i32) -> bool {
        let countered_side = self.state.opponent_index(countering_side);
        let countered_skill = match self
            .state
            .phase_context
            .countered_skill_specs
            .get(&countering_side)
            .cloned()
        {
            Some(s) => s,
            None => return false,
        };
        // 按技能名施加（统一漏斗：累加 + 施加回合标记），无需定位槽位
        self.add_skill_cooldown(countered_side, &countered_skill.name, turns);
        true
    }

    fn add_skill_usage_bonus_next_turn(&mut self, side: usize, count: i32) {
        self.state.sides[side].current_pet_mut().pending_skill_usage_bonus_next_turn += count;
    }

    fn set_additional_status_on_hit_for_attack_skills(
        &mut self,
        side: usize,
        status: &str,
        stacks: i32,
    ) {
        let pet = self.state.sides[side].current_pet_mut();
        let attack_skill_names: Vec<String> = pet
            .spec
            .skills
            .iter()
            .filter(|s| s.is_attack())
            .map(|s| s.name.clone())
            .chain(
                pet.extra_skills
                    .iter()
                    .filter(|s| s.is_attack())
                    .map(|s| s.name.clone()),
            )
            .collect();
        for name in attack_skill_names {
            pet.skill_overrides
                .entry(name)
                .or_default()
                .additional_status_on_hit = Some((status.to_string(), stacks));
        }
    }

    fn record_fire_skill_usage(&mut self, side: usize, skill_id: &str) -> usize {
        let pet = self.state.sides[side].current_pet_mut();
        pet.used_fire_skill_ids.insert(skill_id.to_string());
        pet.used_fire_skill_ids.len()
    }

    fn clear_fire_skill_usage(&mut self, side: usize) {
        self.state.sides[side].current_pet_mut().used_fire_skill_ids.clear();
    }

    fn clear_ice_skill_usage(&mut self, side: usize) {
        self.state.sides[side].current_pet_mut().used_ice_skill_ids.clear();
    }

    fn resolved_action_cost(&self, side: usize) -> Option<i32> {
        let (slot, cost) = self.state.phase_context.action_costs[side]?;
        (slot == self.state.sides[side].current_idx).then_some(cost)
    }

    fn get_total_energy_spent(&self) -> i32 {
        self.state.total_energy_spent
    }

    fn is_random_pets_generated(&self, side: usize, pet_idx: usize) -> bool {
        self.state.sides[side].pets[pet_idx].random_pets_generated
    }

    fn mark_random_pets_generated(&mut self, side: usize, pet_idx: usize) {
        self.state.sides[side].pets[pet_idx].random_pets_generated = true;
    }

    fn take_carnival_random_pets(&mut self, side_idx: usize, holder_idx: usize, count: usize) -> usize {
        let taken: Vec<PetBattleState> = self
            .state
            .random_pet_pool
            .drain(..count.min(self.state.random_pet_pool.len()))
            .collect();
        let n = taken.len();
        for mut pet in taken {
            pet.is_random_pet = true;
            pet.random_pet_source_idx = Some(holder_idx);
            // 入队满血满能（PetBattleState::new 已设满血满能；池预构建保持）
            let name = pet.spec.name.clone();
            let hp = pet.current_hp;
            let max = pet.max_hp;
            self.state.sides[side_idx].pets.push(pet);
            self.state.add_log(format!(
                "    [狂欢开始] 随机精灵 {} 加入队伍（HP:{}/{}）",
                name, hp, max
            ));
        }
        n
    }

    fn restore_full_hp_and_energy(&mut self, side: usize) {
        let pet = self.state.sides[side].current_pet_mut();
        pet.current_hp = pet.max_hp;
        pet.energy = pet.energy_cap;
    }

    fn set_pending_no_charge_next_skill(&mut self, side: usize) {
        self.state.sides[side].current_pet_mut().pending_no_charge_next_skill = true;
    }

    fn record_ice_skill_usage(&mut self, side: usize, skill_id: &str) -> usize {
        let pet = self.state.sides[side].current_pet_mut();
        pet.used_ice_skill_ids.insert(skill_id.to_string());
        pet.used_ice_skill_ids.len()
    }

    fn copy_triggered_bursts_to_next_attack(&mut self, side: usize, all_matches: bool) -> usize {
        // 已触发迸发名集合（无序）→ 按携带技能顺序取匹配，保证确定性
        let triggered: Vec<String> = self.state.sides[side]
            .current_pet()
            .triggered_burst_skill_names
            .iter()
            .cloned()
            .collect();
        if triggered.is_empty() {
            return 0;
        }
        let pet = self.state.sides[side].current_pet();
        let matched: Vec<String> = pet
            .spec
            .skills
            .iter()
            .filter(|s| triggered.contains(&s.name))
            .map(|s| s.name.clone())
            .collect();
        if matched.is_empty() {
            return 0;
        }
        let picked: Vec<&String> = if all_matches {
            matched.iter().collect()
        } else {
            vec![&matched[0]]
        };
        let pet = self.state.sides[side].current_pet_mut();
        let mut power_bonus = 0;
        let mut cost_delta = 0i32;
        let mut count = 0usize;
        for name in picked {
            match name.as_str() {
                "双联脉冲" => {
                    pet.next_attack_extra_burst = true;
                }
                "天旋地转" => {
                    power_bonus += self.rules.param_i32(342, 30);
                }
                "引雷" => {
                    power_bonus += self.rules.param_i32(416, 20);
                }
                "电弧" => {
                    power_bonus += self.rules.param_i32(58, 40);
                }
                "超导" => {
                    cost_delta -= 1;
                }
                _ => {}
            }
            count += 1;
        }
        if power_bonus != 0 {
            pet.next_attack_power_flat_bonus =
                Some(pet.next_attack_power_flat_bonus.unwrap_or(0) + power_bonus);
        }
        if cost_delta != 0 {
            pet.next_attack_cost_delta =
                Some(pet.next_attack_cost_delta.unwrap_or(0) + cost_delta);
        }
        count
    }

    fn set_reduction_to_heal(&mut self, side: usize) {
        self.state.sides[side].current_pet_mut().reduction_to_heal_this_turn = true;
    }

    fn set_emergency_switch_out(&mut self, side: usize) {
        let pet = self.state.sides[side].current_pet_mut();
        pet.pending_switch_out = true;
        pet.pending_switch_out_is_emergency = true;
    }

    fn set_defense_override_next_turn(&mut self, side: usize) {
        self.state.sides[side].current_pet_mut().defense_override_next_turn = true;
    }

    fn get_resisted_since_last_reset(&self, side: usize) -> bool {
        self.state.sides[side].current_pet().resisted_since_last_reset
    }

    fn reset_resisted_since_last_reset(&mut self, side: usize) {
        self.state.sides[side].current_pet_mut().resisted_since_last_reset = false;
    }

    fn get_power_buff_stacks(&self, side: usize) -> i32 {
        use crate::models::buff::{BuffKey, BuffType};
        self.state.sides[side]
            .current_pet()
            .buffs
            .iter()
            .filter(|(k, _)| matches!(k, BuffKey::Typed { buff_type: BuffType::Power, .. }))
            .map(|(_, e)| e.stacks)
            .sum()
    }

    fn get_sao_gua_stacks(&self, side: usize, pet_idx: usize) -> i32 {
        self.state.sides[side].pets[pet_idx].sao_gua_stacks
    }

    fn set_pending_skill_replacement(&mut self, side: usize, slot: i32, spec: BattleSkillSpec) {
        let pet = self.state.sides[side].current_pet_mut();
        pet.pending_skill_replacements
            .get_or_insert_with(HashMap::new)
            .insert(slot, spec);
    }

    fn set_sao_gua_stacks(&mut self, side: usize, pet_idx: usize, stacks: i32) {
        self.state.sides[side].pets[pet_idx].sao_gua_stacks = stacks;
    }

    fn set_counter_damage_on_hit(&mut self, side: usize, power: i32, ty: &str, category: &str) {
        self.state.sides[side].current_pet_mut().counter_damage_on_hit =
            Some((power, ty.to_string(), category.to_string()));
    }

    fn apply_power_percent_buff(
        &mut self,
        side: usize,
        per_stack: i32,
        element: Option<&str>,
        stacks: i32,
        permanent: bool,
    ) {
        use crate::models::buff::{BuffEntry, BuffKey, BuffPolarity, PositiveBuffType};
        if stacks <= 0 {
            return;
        }
        let key = BuffKey::Positive {
            positive_type: PositiveBuffType::PowerUpPercent,
            halved: false,
            per_stack_value: per_stack,
            element_type: element.map(|e| e.to_string()),
            only_attack: false,
            source: None,
            from_trait: false,
        };
        let pet = self.state.sides[side].current_pet_mut();
        let table = if permanent { &mut pet.permanent_buffs } else { &mut pet.buffs };
        let existing = table.get(&key).map(|e| e.stacks).unwrap_or(0);
        table.insert(
            key,
            BuffEntry {
                stacks: existing + stacks,
                polarity: BuffPolarity::Positive,
                parasite_source: None,
                duration: None,
            },
        );
    }
}

enum CopySource { Ally, Enemy, Pool }

impl EngineContext<'_> {
    // Inspect original carried faces on both teams. Earlier morphs in this
    // phase must not change the draw of a slower actor.
    fn roll_copy(&mut self, side: usize, name: &str, source: CopySource) -> bool {
        use crate::models::pet_battle_state::PetBattleState;
        use crate::engine::pseudo_random::pick_index;
        fn face(p: &PetBattleState) -> &[BattleSkillSpec] {
            p.carried_skills_override.as_deref().unwrap_or(&p.spec.skills)
        }
        let team = &self.state.sides[side];
        let pet = team.current_pet();
        let equipped = face(pet);
        // One watcher per equipped slot. Preserve any morph still charging.
        let Some(slot) = equipped.iter().enumerate().find_map(|(i,s)| {
            (s.name == name && !pet.vacant_morph(i) && !pet.skill_morphs.as_ref().is_some_and(|m| m.contains_key(&(i as i32)))).then_some(i)
        }) else { return false };
        let previous = pet.last_morph_skill_name.as_deref();
        // 借用和取念按来源槽抽取，允许同名。复写仍由 Pool 分支排除已携带技能。
        let valid = |s: &&BattleSkillSpec| s.is_morph_target();
        let choose = |mut refs: Vec<&BattleSkillSpec>| -> Option<BattleSkillSpec> {
            if previous.is_some() && self.pseudo_seed(0x51A0_0002) % (self.rules.param_i32(607, 12) as u64) != 0
                && refs.iter().any(|s| Some(s.name.as_str()) != previous) {
                refs.retain(|s| Some(s.name.as_str()) != previous);
            }
            if refs.is_empty() { return None; }
            Some(refs[pick_index(self.state, 0x51A0_0003, refs.len())].clone())
        };
        let selected = match source {
            CopySource::Ally => choose(team.pets.iter().enumerate()
                .filter(|(i, _)| *i != team.current_idx)
                .flat_map(|(_, p)| face(p)).filter(valid).collect()),
            CopySource::Pool => {
                let pool = self.state.skill_pools.get(&pet.spec.id).map(Vec::as_slice).unwrap_or_default();
                let mut seen = std::collections::HashSet::with_capacity(pool.len());
                choose(pool.iter().filter(valid).filter(|s| {
                    !equipped.iter().any(|e| e.name == s.name) && seen.insert(s.name.as_str())
                }).collect())
            }
            CopySource::Enemy => {
                // Draw uniformly among eligible pets, then among that pet's skills.
                // Exclude empty faces before drawing; bounded retries can miss all valid pets.
                let enemies = &self.state.sides[self.state.opponent_index(side)].pets;
                let avoid = previous.is_some() && self.pseudo_seed(0x51A0_0004) % (self.rules.param_i32(608, 12) as u64) != 0 &&
                    enemies.iter().flat_map(face).filter(valid).any(|s| Some(s.name.as_str()) != previous);
                let eligible = |s: &&BattleSkillSpec| valid(s) && (!avoid || Some(s.name.as_str()) != previous);
                let mut owners = enemies.iter().enumerate().filter(|(_, p)| face(p).iter().filter(eligible).next().is_some());
                let count = owners.clone().count();
                if count == 0 { None } else {
                let (idx, owner) = owners.nth(pick_index(self.state, 0x51A0_0005, count)).unwrap();
                let mut skills = face(owner).iter().filter(eligible);
                let n = skills.clone().count();
                skills.nth(pick_index(self.state, 0x51A0_0006 ^ idx as u64, n)).cloned() }
            }
        };
        let Some(skill) = selected else {
            self.state.sides[side].current_pet_mut().vacant_morph_slots |= 1u32.checked_shl(slot as u32).unwrap_or(0);
            return false;
        };
        let pet = self.state.sides[side].current_pet_mut();
        pet.last_morph_skill_name = Some(skill.name.clone());
        pet.skill_morphs.get_or_insert_with(HashMap::new).insert(slot as i32, skill);
        true
    }
}

