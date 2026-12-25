use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;

/// 动作裁剪器（2026-09-25 七组件专项批2：R1-R4 由「注释宣称」补为**真实实现**）。
///
/// 将双方候选动作集压缩到 [max_actions] 以内，使博弈层可构建 4×4/5×5 支付矩阵
/// 并用虚构博弈求精确 Nash。
///
/// 裁剪规则（按序）：
/// - R1：移除**非法换人**（阵亡 / 占位槽 / 换自己 / 禁足时任意换人）
/// - R2：能量 ≥ [gather_energy_threshold]（或已满上限）时移除**聚能**动作
///   （能量溢出浪费；聚能 = runtime 技能表中的通用技能，非固定槽位 0）
/// - R3：存在可用**伤害技能**时移除纯状态 / 防御技能（攻势优先）
/// - R4：[`Self::prune_dominated`]——严格占优剔除，在支付矩阵就绪后调用
///   （需要「动作 × 对手动作」胜率，属矩阵阶段后处理，不在 [`Self::prune`] 内）
/// - R5：仍 > [max_actions] 时按启发式评分保留 Top-N
///
/// 索引空间：技能动作的 `skill_index` 属 **runtime_skills** 空间
///（携带技能 0..n / 聚能 = n / 特性授予 n+1..，对齐 LegalActionGenerator）。
#[derive(Debug, Clone)]
pub struct ActionPruner {    /// 裁剪后每方最大动作数（默认 4，覆盖 90%+ 场景）。
    pub max_actions: usize,
    /// 聚能动作被裁剪的能量阈值（默认 8，能量 ≥ 8 时聚能是浪费）。
    pub gather_energy_threshold: f64,
}

impl ActionPruner {
    pub const fn new(max_actions: usize, gather_energy_threshold: f64) -> Self {
        Self {
            max_actions,
            gather_energy_threshold,
        }
    }

    /// 裁剪双方动作列表（R1 → R2 → R3 → R5）。
    ///
    /// 返回 (pruned_my_actions, pruned_opp_actions)，每方 ≤ [max_actions]
    /// 且**至少 1 个**（若输入非空——裁剪不会清空动作集，避免调用方拿到空列表）。
    pub fn prune(
        &self,
        state: &BattleState,
        my_side_idx: usize,
        opp_side_idx: usize,
        my_actions: &[BattleAction],
        opp_actions: &[BattleAction],
    ) -> (Vec<BattleAction>, Vec<BattleAction>) {
        let pruned_my = self.prune_one_side(state, my_side_idx, my_actions);
        let pruned_opp = self.prune_one_side(state, opp_side_idx, opp_actions);
        (pruned_my, pruned_opp)
    }

    /// 裁剪单方动作列表（R1/R2/R3 + R5）。
    pub fn prune_one_side(
        &self,
        state: &BattleState,
        side_idx: usize,
        actions: &[BattleAction],
    ) -> Vec<BattleAction> {
        if actions.is_empty() {
            return Vec::new();
        }
        let Some(side) = state.sides.get(side_idx) else {
            return actions.to_vec();
        };
        let pet = side.current_pet();
        let runtime = pet.runtime_skills();
        let current_idx = side.current_idx;

        // R1：非法换人（阵亡 / 占位槽 / 换自己 / 禁足）
        let switch_locked = pet.switch_lock_turns > 0;
        let legal_switch = |pet_index: &usize| -> bool {
            !switch_locked
                && *pet_index != current_idx
                && side
                    .pets
                    .get(*pet_index)
                    .map(|p| p.is_active_combatant())
                    .unwrap_or(false)
        };
        let mut kept: Vec<BattleAction> = actions
            .iter()
            .filter(|a| match a {
                BattleAction::SwitchPet { pet_index, .. } => legal_switch(pet_index),
                _ => true,
            })
            .cloned()
            .collect();
        if kept.is_empty() {
            kept = actions.to_vec(); // 防御：全是非法换人时保留原集（调用方语义兜底）
        }

        // R2：能量充足时移除聚能（通用技能 = 聚能；energy_cap 已满亦视为浪费）
        let energy_saturated = pet.energy as f64 >= self.gather_energy_threshold
            || pet.energy >= pet.energy_cap;
        if energy_saturated {
            let without_gather: Vec<BattleAction> = kept
                .iter()
                .filter(|a| match a {
                    BattleAction::UseSkill {
                        skill_index,
                        use_resonance,
                        ..
                    } => {
                        // 带共鸣的变体保留语义（共鸣本身是决策维度）
                        if *use_resonance {
                            return true;
                        }
                        !runtime
                            .get(*skill_index)
                            .map(|s| s.is_common)
                            .unwrap_or(false)
                    }
                    _ => true,
                })
                .cloned()
                .collect();
            if !without_gather.is_empty() {
                kept = without_gather;
            }
        }

        // R3（ADR-298 D3）：有可用伤害技能时，纯状态技**降权不删除**。
        //
        // 旧行为直接删除 ⇒ teacher 候选掩码**永不含"叠增益"**（DBT-ML-014 ③），
        // 学生学不到"站场叠增益推队"这一维，军师在优势局面反直觉换人。
        // 防御技是应对三角的一角，不降权；纯状态技排到尾部，由 R5 超限时
        // **优先**淘汰（不是无条件淘汰）。通用技能（聚能）豁免——其去留由
        // R2 按能量水位裁定（能量低时正是它该在的场景）。
        let has_damage_skill = kept.iter().any(|a| match a {
            BattleAction::UseSkill { skill_index, .. } => runtime
                .get(*skill_index)
                .map(|s| s.is_attack() && s.power > 0)
                .unwrap_or(false),
            _ => false,
        });
        if has_damage_skill {
            let (status_only, others): (Vec<BattleAction>, Vec<BattleAction>) =
                kept.into_iter().partition(|a| match a {
                    BattleAction::UseSkill {
                        skill_index,
                        use_resonance,
                        ..
                    } => {
                        // 带共鸣的变体保留语义（共鸣本身是决策维度）
                        if *use_resonance {
                            return false;
                        }
                        runtime
                            .get(*skill_index)
                            .map(|s| !s.is_common && s.is_status() && !s.is_defense())
                            .unwrap_or(false)
                    }
                    _ => false, // 换人保留（战术维度）
                });
            // 数量守恒：本步只调整顺序，不删任何维度（单测锁定）。
            kept = others.into_iter().chain(status_only).collect();
        }

        // R5：仍超限 → 启发式 Top-N
        if kept.len() > self.max_actions {
            self.keep_top_n(state, side_idx, &kept, self.max_actions)
        } else {
            kept
        }
    }

    /// R4：严格占优剔除（矩阵后处理）。
    ///
    /// [values]：`values[i][j]` = 我方动作 i 对对手动作 j 的胜率（与 [actions] 等长行）。
    /// 剔除条件（严格占优）：存在动作 B 使**所有** j 满足 `v_B[j] ≥ v_A[j]`
    /// 且至少一个 j 严格更大 → A 被剔除。保留顺序稳定（同分不互换）。
    ///
    /// 返回剔除后的 (动作索引, 动作) 列表；若剔除会清空（全同分等边界）则原样返回。
    pub fn prune_dominated(
        values: &[Vec<f64>],
        actions: &[BattleAction],
    ) -> Vec<(usize, BattleAction)> {
        let m = values.len().min(actions.len());
        if m <= 1 {
            return actions.iter().take(m).cloned().enumerate().collect();
        }
        let n = values.iter().take(m).map(|r| r.len()).min().unwrap_or(0);
        if n == 0 {
            return actions.iter().take(m).cloned().enumerate().collect();
        }

        let mut dominated = vec![false; m];
        for a in 0..m {
            if dominated[a] {
                continue;
            }
            for b in 0..m {
                if a == b || dominated[b] {
                    continue;
                }
                let mut ge_all = true;
                let mut strict = false;
                for j in 0..n {
                    if values[b][j] < values[a][j] - 1e-12 {
                        ge_all = false;
                        break;
                    }
                    if values[b][j] > values[a][j] + 1e-12 {
                        strict = true;
                    }
                }
                if ge_all && strict {
                    dominated[a] = true;
                    break;
                }
            }
        }

        let kept: Vec<(usize, BattleAction)> = (0..m)
            .filter(|i| !dominated[*i])
            .map(|i| (i, actions[i].clone()))
            .collect();
        if kept.is_empty() {
            return actions.iter().take(m).cloned().enumerate().collect();
        }
        kept
    }

    /// R5：按启发式评分保留 Top-N。
    ///
    /// 评分规则（越高越好；索引空间 = runtime_skills）：
    /// - 伤害技能：真实威力归一化（power / 100，上限 1.2 反映高威力优势）
    /// - 状态 / 防御技能：0.35（被 R3 优先裁剪，但无伤害技时仍有价值）
    /// - 聚能（通用技能）：0.15（能量充足时更该裁；R2 已优先处理）
    /// - 换人：目标 HP 比例 × 0.7（残血替补次优）
    /// - 仅共鸣：0.3
    fn keep_top_n(
        &self,
        state: &BattleState,
        side_idx: usize,
        actions: &[BattleAction],
        n: usize,
    ) -> Vec<BattleAction> {
        if actions.len() <= n {
            return actions.to_vec();
        }
        let mut scored: Vec<(BattleAction, f64)> = actions
            .iter()
            .map(|a| (a.clone(), self.heuristic_score(state, side_idx, a)))
            .collect();
        scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        scored.into_iter().take(n).map(|(a, _)| a).collect()
    }

    /// 启发式评分（仅用于 R5 Top-N 截断 / 类别保序代表的类内比较，不保证博弈论精确性）。
    pub(crate) fn heuristic_score(
        &self,
        state: &BattleState,
        side_idx: usize,
        action: &BattleAction,
    ) -> f64 {
        let Some(side) = state.sides.get(side_idx) else {
            return 0.3;
        };
        match action {
            BattleAction::UseSkill { skill_index, .. } => {
                // 索引空间 = 行动技能面（含共鸣授予的愿力冲击；否则该动作在裁剪时
                // 取不到技能 ⇒ 评分落到 `None` 兜底 0.2，可能被 R5 Top-N 误裁）。
                let runtime = battle_core::engine::runtime_skills_for_side(state, side_idx);
                match runtime.get(*skill_index) {
                    // 聚能：通用技能（非固定槽位 0）
                    Some(s) if s.is_common => 0.15,
                    Some(s) if s.is_status() || s.is_defense() => 0.35,
                    // 伤害技能：真实威力归一化
                    Some(s) => ((s.power.max(0) as f64) / 100.0).min(1.2),
                    None => 0.2,
                }
            }
            BattleAction::SwitchPet { pet_index, .. } => side
                .pets
                .get(*pet_index)
                .map(|p| {
                    if p.max_hp > 0 {
                        (p.current_hp as f64 / p.max_hp as f64) * 0.7
                    } else {
                        0.0
                    }
                })
                .unwrap_or(0.0),
            BattleAction::ResonanceOnly => 0.3,
            // 等待（眩晕时的空动作）：无正收益，评分 0——仅作为「不换人 / 不开共鸣」
            // 的兜底，截断时应让位给换人/共鸣（截断后可能被丢弃，属预期）。
            BattleAction::Wait => 0.0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::pet_battle_state::PetBattleState;

    fn skill(id: &str, category: &str, power: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            id: id.to_string(),
            name: id.to_string(),
            power,
            category: category.to_string(),
            ..Default::default()
        }
    }

    /// 单方状态：0=伤害技 / 1=可叠加增益技 / 2=防御技（runtime 索引同序）。
    fn state_with_three_skills() -> BattleState {
        let mut pet = PetBattleState::default();
        pet.spec.skills = vec![
            skill("tackle", "physical", 100),
            skill("buff_up", "status", 0),
            skill("guard", "defense", 0),
        ];
        let mut state = BattleState::default();
        state.sides = vec![battle_core::models::battle_state::BattleSide::default(); 2];
        state.sides[0].pets.push(pet);
        state.sides[0].current_idx = 0;
        state
    }

    /// ADR-298 D3 核心单测：**存在伤害技 + 存在可叠加增益技时，候选集必须
    /// 包含增益技**（旧 R3 删除 ⇒ teacher 永不含叠增益，学生学不到这一维）。
    #[test]
    fn r3_keeps_buff_skill_alongside_damage() {
        let state = state_with_three_skills();
        let actions = vec![
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
            BattleAction::UseSkill {
                skill_index: 1,
                use_resonance: false,
                skill_choice: None,
            },
            BattleAction::UseSkill {
                skill_index: 2,
                use_resonance: false,
                skill_choice: None,
            },
        ];
        let pruned = ActionPruner::new(4, 8.0).prune_one_side(&state, 0, &actions);

        assert_eq!(pruned.len(), 3, "R3 只降权不删除：{pruned:?}");
        let indices: Vec<usize> = pruned
            .iter()
            .filter_map(|a| match a {
                BattleAction::UseSkill { skill_index, .. } => Some(*skill_index),
                _ => None,
            })
            .collect();
        assert!(indices.contains(&1), "增益技必须留在候选集：{indices:?}");
        assert!(indices.contains(&2), "防御技必须留在候选集（应对三角）：{indices:?}");
        // 增益技被排到尾部（降权语义），伤害技仍在首位
        assert_eq!(indices.first(), Some(&0), "伤害技仍优先：{indices:?}");
        assert_eq!(indices.last(), Some(&1), "增益技降权到尾部：{indices:?}");
    }

    /// 超限时：降权生效——先淘汰增益技，**防御技保留**。
    #[test]
    fn r3_demotion_applies_only_when_over_limit() {
        let state = state_with_three_skills();
        let actions = vec![
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
            BattleAction::UseSkill {
                skill_index: 1,
                use_resonance: false,
                skill_choice: None,
            },
            BattleAction::UseSkill {
                skill_index: 2,
                use_resonance: false,
                skill_choice: None,
            },
        ];
        let pruned = ActionPruner::new(2, 8.0).prune_one_side(&state, 0, &actions);
        assert_eq!(pruned.len(), 2);
        let indices: Vec<usize> = pruned
            .iter()
            .filter_map(|a| match a {
                BattleAction::UseSkill { skill_index, .. } => Some(*skill_index),
                _ => None,
            })
            .collect();
        assert_eq!(indices, vec![0, 2], "超限先裁增益技、保留防御技：{indices:?}");
    }
}
