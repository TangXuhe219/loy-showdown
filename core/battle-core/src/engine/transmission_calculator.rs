use std::collections::HashMap;

use crate::models::battle_skill_spec::BattleSkillSpec;

/// 传动计算器（P1-10 移植：对齐参考端 Dart `TransmissionCalculator.calculate`）。
///
/// 负责计算技能槽位的传动（重排）顺序。
/// 规则（参考端 transmission_calculator.dart:8-25）：
/// - 传动块 = 连续「传动值 > 0」且未被锁定的相邻槽位（最左优先）；
/// - 块整体下移 1 位：块下方技能移到块起点位，块内每个技能传动值 -1 并移到
///   下一位置（环绕到头部则从底部开始）；
/// - 循环直到所有传动值归零；若块被锁定槽卡住无法下移，强制将该块传动值归零
///   （防死循环）。
///
/// 初始化（Dart :115-118）：位置 i 的传动值 = 该位置当前技能的原始传动值
/// （`skills[initial_order[i]].transmission`），或覆写值 `overrides[i]`
/// （key = 当前号位）；锁定槽（锁芯/主轴 `is_position_locked`）传动值强制 0。
///
/// 返回值与 [initial_order] 等长、元素集合相同：技能下标排列（permutation），
/// 直接赋给 `PetBattleState.skill_slot_order`。
#[derive(Default)]
pub struct TransmissionCalculator;

impl TransmissionCalculator {
    /// 计算传动后的技能顺序。
    ///
    /// [skills] 为精灵技能表；[initial_order] 为当前槽位排列（`spec.skills`
    /// 下标，第一回合为 `[0,1,2,...]`，此后为上一回合结果——滚动式累积）；
    /// [locked] 为锁定槽位置集合；[overrides] 为按位置索引的传动值覆写。
    pub fn calculate(
        &self,
        skills: &[BattleSkillSpec],
        initial_order: &[i32],
        locked: &std::collections::HashSet<i32>,
        overrides: &HashMap<i32, i32>,
    ) -> Vec<i32> {
        let n = initial_order.len();
        if n == 0 {
            return Vec::new();
        }

        // 当前各槽位的传动值（副本，会被算法修改）。
        // 位置 i 的传动值 = 该位置当前技能 skills[initial_order[i]].transmission
        // （或覆写值，key = 位置索引）；锁定槽传动值强制 0。
        let transmissions: Vec<i32> = (0..n)
            .map(|i| {
                if locked.contains(&(i as i32)) {
                    return 0;
                }
                if let Some(&v) = overrides.get(&(i as i32)) {
                    return v;
                }
                let idx = initial_order[i].max(0) as usize;
                skills.get(idx).map(|s| s.transmission).unwrap_or(0)
            })
            .collect();

        apply_transmission(&transmissions, initial_order, locked)
    }
}

/// 单回合传动核心（**唯一实现**，ADR-335）。
///
/// 输入 [transmissions] 为各槽位传动值（均已应用锁定/覆写，长度与
/// [initial_order] 相同），[initial_order] 为当前槽位排列（`spec.skills` 下标），
/// [locked] 为锁定槽位置集合（只用于块边界判定与「被锁定槽卡住」分支）。
///
/// 之所以把这段单独抽出：工具页（Web/Android 传动模拟）需要「按给定传动值直接算排列」，
/// 若各自再写一份就会重演 2026-11-10 发现的实现分叉（本地版判「下方有传动值 ⇒ 不动」，
/// 引擎版在全槽传动值 > 0 时整体轮换一格）。引擎与工具页必须共用本函数。
pub fn apply_transmission(
    transmissions: &[i32],
    initial_order: &[i32],
    locked: &std::collections::HashSet<i32>,
) -> Vec<i32> {
    let n = initial_order.len();
    if n == 0 {
        return Vec::new();
    }
    let mut transmissions = transmissions.to_vec();
    let mut slot_order = initial_order.to_vec();
    if transmissions.len() < n {
        transmissions.resize(n, 0);
    }

    loop {
        // 找最左传动块（起始槽传动值 > 0；块延伸遇锁定槽或传动值 0 则中断）
        let mut block: Option<(usize, usize)> = None;
        'search: for i in 0..n {
            if locked.contains(&(i as i32)) || transmissions[i] <= 0 {
                continue;
            }
            let mut end = i;
            while end + 1 < n {
                let j = end + 1;
                if locked.contains(&(j as i32)) || transmissions[j] <= 0 {
                    break;
                }
                end = j;
            }
            block = Some((i, end));
            break 'search;
        }
        let Some((start, end)) = block else { break };

        // 块下方位置（环绕）
        let below = (end + 1) % n;
        if locked.contains(&(below as i32)) {
            // 被锁定槽卡住：本块传动值归零（对齐 Dart 阶段 I3），防死循环
            for k in start..=end {
                transmissions[k] = 0;
            }
            continue;
        }

        let old_order = slot_order.clone();
        let old_transmissions = transmissions.clone();
        let block_size = end - start + 1;

        // 块下方技能上移到块起点位
        slot_order[start] = old_order[below];
        transmissions[start] = old_transmissions[below];

        // 块内每个技能 (原位置+1)%n，传动值 -1
        for k in 0..block_size {
            let old_idx = start + k;
            let new_idx = (old_idx + 1) % n;
            slot_order[new_idx] = old_order[old_idx];
            transmissions[new_idx] =
                if old_transmissions[old_idx] > 0 { old_transmissions[old_idx] - 1 } else { 0 };
        }
    }

    slot_order
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{HashMap, HashSet};

    fn trans_skill(id: &str, transmission: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            id: id.to_string(),
            transmission,
            ..Default::default()
        }
    }

    /// 验收样例全部来自参考端
    /// `battle_core/test/bug_regression_transmission_rolling_test.dart`（P1-10）。
    fn calc(skills: &[BattleSkillSpec], initial: Option<&[i32]>, locked: &HashSet<i32>, overrides: &HashMap<i32, i32>) -> Vec<i32> {
        let order: Vec<i32> = match initial {
            Some(o) => o.to_vec(),
            None => (0..skills.len() as i32).collect(),
        };
        TransmissionCalculator.calculate(skills, &order, locked, overrides)
    }

    #[test]
    fn no_transmission_keeps_order() {
        let skills = vec![trans_skill("a", 0), trans_skill("b", 0), trans_skill("c", 0), trans_skill("d", 0)];
        assert_eq!(calc(&skills, None, &HashSet::new(), &HashMap::new()), vec![0, 1, 2, 3]);
    }

    #[test]
    fn first_turn_rolls_one_slot() {
        let skills = vec![trans_skill("a", 1), trans_skill("b", 0), trans_skill("c", 0), trans_skill("d", 0)];
        // initialOrder 缺省 = [0,1,2,3]；a 从 position 0 滚到 1
        assert_eq!(calc(&skills, None, &HashSet::new(), &HashMap::new()), vec![1, 0, 2, 3]);
    }

    #[test]
    fn second_turn_continues_from_previous_order() {
        let skills = vec![trans_skill("a", 1), trans_skill("b", 0), trans_skill("c", 0), trans_skill("d", 0)];
        // 上回合结果 [1,0,2,3] → position1 是 skill_a(trans=1)
        assert_eq!(
            calc(&skills, Some(&[1, 0, 2, 3]), &HashSet::new(), &HashMap::new()),
            vec![1, 2, 0, 3]
        );
    }

    #[test]
    fn fourth_turn_wraps_around() {
        let skills = vec![trans_skill("a", 1), trans_skill("b", 0), trans_skill("c", 0), trans_skill("d", 0)];
        assert_eq!(
            calc(&skills, Some(&[1, 2, 3, 0]), &HashSet::new(), &HashMap::new()),
            vec![0, 2, 3, 1]
        );
    }

    #[test]
    fn transmission_two_rolls_two_slots_same_turn() {
        let skills = vec![trans_skill("a", 2), trans_skill("b", 0), trans_skill("c", 0), trans_skill("d", 0)];
        // a trans=2：第一格 [1,0,2,3]，第二格 [1,2,0,3]
        assert_eq!(calc(&skills, None, &HashSet::new(), &HashMap::new()), vec![1, 2, 0, 3]);
    }

    #[test]
    fn override_by_slot_position() {
        let skills = vec![trans_skill("a", 0), trans_skill("b", 0), trans_skill("c", 0), trans_skill("d", 0)];
        let mut overrides = HashMap::new();
        overrides.insert(0, 1);
        assert_eq!(calc(&skills, None, &HashSet::new(), &overrides), vec![1, 0, 2, 3]);
        // 覆写作用于当前号位：initialOrder=[1,0,2,3] 时位置 0 是 skill_b
        assert_eq!(
            calc(&skills, Some(&[1, 0, 2, 3]), &HashSet::new(), &overrides),
            vec![0, 1, 2, 3]
        );
    }

    #[test]
    fn locked_slot_blocks_but_resets_block() {
        // a(trans=1) 在 0，槽 1 被锁 → 块无法下移 → 归零，顺序不变
        let skills = vec![trans_skill("a", 1), trans_skill("b", 0), trans_skill("c", 0), trans_skill("d", 0)];
        let locked: HashSet<i32> = [1].into_iter().collect();
        assert_eq!(calc(&skills, None, &locked, &HashMap::new()), vec![0, 1, 2, 3]);
    }

    /// ADR-335 边界裁定（用户 2026-11-10）：**4 槽传动值全 > 0 时整体轮换一格**。
    ///
    /// 这条是 2026-11-10 发现的三份实现分叉点：Web/Android 工具页的本地实现判
    /// 「下方槽传动值 > 0 ⇒ 块不能移动 ⇒ 原地不动」，引擎则整体轮换。用户裁定
    /// 以引擎为准，故此处钉死引擎行为，禁止后续以「工具页原来不动」为由回退。
    #[test]
    fn all_slots_transmitting_rotates_whole_block() {
        let skills = vec![trans_skill("a", 1), trans_skill("b", 1), trans_skill("c", 1), trans_skill("d", 1)];
        // 块 = (0,3)，below 环绕回 0（自身块首）→ 整体右移一格
        assert_eq!(calc(&skills, None, &HashSet::new(), &HashMap::new()), vec![3, 0, 1, 2]);
    }

    /// 全槽传动但传动值不等：整体轮换后剩余传动值继续按最左块滚动。
    #[test]
    fn all_slots_transmitting_mixed_values_keeps_rolling() {
        let skills = vec![trans_skill("a", 1), trans_skill("b", 2), trans_skill("c", 1), trans_skill("d", 1)];
        // 第一跳整体轮换：[3,0,1,2]，剩余传动值 [0,0,1,0]（b 剩 1，落在槽 2）
        // 第二跳最左块 (2,2) 下移：槽 3 的 c 上移到 2，b 移到 3
        assert_eq!(calc(&skills, None, &HashSet::new(), &HashMap::new()), vec![3, 0, 2, 1]);
    }

    /// 全槽传动 + 存在锁定槽：锁定槽不参与块，块被锁**卡住**时归零而非环绕穿过。
    #[test]
    fn all_slots_transmitting_with_locked_slot_does_not_cross_it() {
        let skills = vec![trans_skill("a", 1), trans_skill("b", 1), trans_skill("c", 1), trans_skill("d", 1)];
        let locked: HashSet<i32> = [2].into_iter().collect();
        // 槽 2 锁定 ⇒ 首块只剩 (0,1)；块下方正是锁定槽 ⇒ 该块传动值归零（不穿过锁）
        // 槽 3 的传动值仍在 → 块 (3,3) 环绕下移：d 到槽 0、a 到槽 3；槽 2 的 c 不动
        assert_eq!(calc(&skills, None, &locked, &HashMap::new()), vec![3, 1, 2, 0]);
    }
}
