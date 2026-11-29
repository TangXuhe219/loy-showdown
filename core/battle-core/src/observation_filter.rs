//! 观测滤镜组件（ADR-140）：把「引擎真值状态 + 可见性记录」转录为玩家视角
//! 信息集——**观测口径特征的唯一生产者**。
//!
//! 管线：`clone 真值状态 → 按记录降级敌方未观测字段 → 生成 M 位图` →
//! 调用方以 `StateEncoder::encode_with_reveal` 产出特征。编码器保持纯函数、
//! 零签名改动（L1-016 隔离变化点）。
//!
//! 填充策略 = **Sentinel（哨兵口径，ADR-140 §二）**：未观测项一律确定性降级
//! （技能→未知占位 / 面板→0 / permanent→清表），**不使用估计值**；P2 估计注入
//! 通过 `FillPolicy::Estimate` 变体接入（不改本接口）。
//!
//! ⚠️ L/K/K2 在降级状态上的引擎结算 = **观测口径下限估计**（未知技能槽攻击格
//! 退化为 0/htk 失真）——ADR-140 §四显式债，P2 估计注入后升级为期望伤害。
//!
//! 训练-推理一致性（ADR-139 §五铁律）：离线回放模拟与在线观测管线必须调用
//! 本模块的同一实现、同一可见性判定语义（记录生产者可不同）。

use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 敌方单只精灵的可见性记录（按队伍原始 slot 索引 0..8，含在场/后备）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct VisibilityRecord {
    /// 性格是否已确证（推理链钉死才算；离线模拟中恒 false）。
    pub nature_known: bool,
    /// 个体是否已确证。
    pub iv_known: bool,
    /// 加点是否已确证。
    pub ev_alloc_known: bool,
    /// runtime 前 4 槽哪些已被看见（施放/公开）。
    pub revealed_skills: [bool; 4],
    /// permanent 三族是否可见（默认 false，待实机确认）。
    pub permanent_visible: bool,
}

impl VisibilityRecord {
    /// 全观测记录（等价全知；「滤镜恒通过」与旁路等价测试用）。
    pub fn all_visible() -> Self {
        Self {
            nature_known: true,
            iv_known: true,
            ev_alloc_known: true,
            revealed_skills: [true; 4],
            permanent_visible: true,
        }
    }

    /// 8 位已观测标记（对齐 `REVEAL_BITS` 逐位定义：bit0 性格 / 1 个体 /
    /// 2 加点 / 3..6 技能1..4 / 7 permanent）。
    pub fn bits(&self) -> [u8; 8] {
        [
            self.nature_known as u8,
            self.iv_known as u8,
            self.ev_alloc_known as u8,
            self.revealed_skills[0] as u8,
            self.revealed_skills[1] as u8,
            self.revealed_skills[2] as u8,
            self.revealed_skills[3] as u8,
            self.permanent_visible as u8,
        ]
    }

    /// 面板是否可按真值编码：性格/个体/加点三项全部确证。
    pub fn panel_confirmed(&self) -> bool {
        self.nature_known && self.iv_known && self.ev_alloc_known
    }
}

/// 填充策略（ADR-140 §二：接口即终态；P2 加 `Estimate` 变体零改调用方）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FillPolicy {
    /// 哨兵口径（MVP）：未观测项确定性降级，不用估计值。
    Sentinel,
}

/// 观测滤镜（无状态纯函数入口）。
pub struct ObservationFilter;

impl ObservationFilter {
    /// 应用滤镜：返回（降级后的状态副本, M 位图 80）。
    ///
    /// [state] 引擎真值状态（不修改）。
    /// [observer_side] 视角方（0/1）；其敌方 = `1 - observer_side`。
    /// [records] 敌方按队伍原始 slot 索引 0..8 的可见性记录（缺省按未观测）。
    /// [policy] 填充策略（MVP 仅 Sentinel）。
    ///
    /// 降级规则（ADR-140 §四）：未观测技能槽 → 「未知技能」占位（per_skill
    /// 占位 embedding）；配置未全部确证 → 个体面板 5 维置 0 哨兵（species/trait
    /// 不动）；permanent 不可见 → 两表清空。资源类（HP/能量/冻结/萌化/眩晕）
    /// 恒可见、不降级。
    pub fn apply(
        state: &BattleState,
        observer_side: usize,
        records: &[VisibilityRecord],
        policy: FillPolicy,
    ) -> (BattleState, Vec<u8>) {
        let mut masked = state.clone();
        let mut bits = vec![0u8; crate::state_encoder::StateEncoder::reveal_bits_total()];
        if observer_side > 1 {
            return (masked, bits);
        }
        match policy {
            FillPolicy::Sentinel => Self::apply_sentinel(&mut masked, observer_side, records, &mut bits),
        }
        (masked, bits)
    }

    fn apply_sentinel(
        masked: &mut BattleState,
        observer_side: usize,
        records: &[VisibilityRecord],
        bits: &mut [u8],
    ) {
        let enemy = 1 - observer_side;
        let Some(side) = masked.sides.get_mut(enemy) else {
            return;
        };
        // M 位图：在场单元（8 位）取 current_idx 的记录；后备槽 0..8 各 8 位
        let cur = side.current_idx;
        let rec_cur = records.get(cur).cloned().unwrap_or_default();
        bits[0..8].copy_from_slice(&rec_cur.bits());
        for slot in 0..crate::state_encoder::StateEncoder::team_slots() {
            let rec = records.get(slot).cloned().unwrap_or_default();
            let off = 8 + slot * 8;
            bits[off..off + 8].copy_from_slice(&rec.bits());
        }
        // 逐只降级（在场同样降级：面板实机不可见，ADR-139 §5.2 v1.7 裁定）
        let n = side.pets.len().min(crate::state_encoder::StateEncoder::team_slots());
        for slot in 0..n {
            let rec = records.get(slot).cloned().unwrap_or_default();
            let pet = &mut side.pets[slot];
            // 1) 未观测技能槽 → 「未知技能」占位（作用于 runtime_skills 的来源）
            let use_override = pet.carried_skills_override.is_some();
            for i in 0..4 {
                if rec.revealed_skills[i] {
                    continue;
                }
                let placeholder = || BattleSkillSpec {
                    name: "？未观测".to_string(),
                    category: "status".to_string(),
                    ..Default::default()
                };
                if use_override {
                    if let Some(v) = pet.carried_skills_override.as_mut() {
                        if i < v.len() {
                            v[i] = placeholder();
                        }
                    }
                } else if i < pet.spec.skills.len() {
                    pet.spec.skills[i] = placeholder();
                }
            }
            // 2) 配置未全部确证 → 个体面板 5 维哨兵 0（species/trait 保留）
            if !rec.panel_confirmed() {
                pet.spec.stats.attack = 0;
                pet.spec.stats.magic_attack = 0;
                pet.spec.stats.defense = 0;
                pet.spec.stats.magic_defense = 0;
                pet.spec.stats.speed = 0;
            }
            // 3) permanent 不可见 → 两表清空
            if !rec.permanent_visible {
                pet.permanent_buffs.clear();
                pet.permanent_debuffs.clear();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::state_encoder::StateEncoder;

    fn skill(name: &str, power: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            name: name.to_string(),
            power,
            r#type: "normal".to_string(),
            category: "physical".to_string(),
            energy_cost: 1,
            ..Default::default()
        }
    }

    fn pet(id: &str) -> crate::models::pet_battle_state::PetBattleState {
        crate::models::pet_battle_state::PetBattleState {
            spec: BattlePetSpec {
                id: id.to_string(),
                name: id.to_string(),
                types: vec!["fire".to_string()],
                skills: vec![skill("冲撞", 100), skill("猛击", 80), skill("蓄势", 0), skill("突袭", 60)],
                stats: PetStatsSpec {
                    hp: 500,
                    attack: 500,
                    magic_attack: 400,
                    defense: 300,
                    magic_defense: 300,
                    speed: 200,
                },
                ..Default::default()
            },
            instance_id: id.len() as i32,
            max_hp: 500,
            current_hp: 400,
            energy: 7,
            energy_cap: 10,
            ..Default::default()
        }
    }

    fn two_side_state() -> BattleState {
        let my_side = BattleSide {
            pets: vec![pet("mine")],
            current_idx: 0,
            ..Default::default()
        };
        let enemy_side = BattleSide {
            pets: vec![pet("enemy")],
            current_idx: 0,
            ..Default::default()
        };
        BattleState {
            sides: vec![my_side, enemy_side],
            turn: 3,
            ..Default::default()
        }
    }

    /// 降级规则 + M 位图（ADR-140 §四/§八① ②）。
    #[test]
    fn test_sentinel_degrade_and_bitmap() {
        let state = two_side_state();
        let mut rec = VisibilityRecord::default();
        rec.revealed_skills[0] = true; // 只见技能槽 0
        let (masked, bits) = ObservationFilter::apply(&state, 0, &[rec.clone()], FillPolicy::Sentinel);
        // M：在场单元 = 记录位（技能1=1，其余 0）
        assert_eq!(&bits[0..8], &[0, 0, 0, 1, 0, 0, 0, 0]);
        // 后备槽 0 同记录（同槽位），槽 1..8 无记录 → 全 0
        assert_eq!(&bits[8..16], &[0, 0, 0, 1, 0, 0, 0, 0]);
        assert!(bits[16..].iter().all(|&b| b == 0));
        // 降级：槽 0 保留、槽 1..3 占位（power=0）
        let enemy = &masked.sides[1].pets[0];
        assert_eq!(enemy.spec.skills[0].name, "冲撞");
        for i in 1..4 {
            assert_eq!(enemy.spec.skills[i].power, 0, "槽 {} 应占位", i);
            assert_eq!(enemy.spec.skills[i].name, "？未观测");
        }
        // 面板哨兵 0
        assert_eq!(enemy.spec.stats.attack, 0);
        assert_eq!(enemy.spec.stats.speed, 0);
        // 系统可见字段保留：hp/能量
        assert_eq!(enemy.max_hp, 500);
        assert_eq!(enemy.current_hp, 400);
        assert_eq!(enemy.energy, 7);
        // 我方不受影响
        assert_eq!(masked.sides[0].pets[0].spec.stats.attack, 500);
        assert_eq!(masked.sides[0].pets[0].spec.skills[1].power, 80);
        // 原状态不可变
        assert_eq!(state.sides[1].pets[0].spec.stats.attack, 500);
    }

    /// 全观测模式 ≡ 全知（旁路等价，ADR-140 §八⑤）。
    #[test]
    fn test_all_visible_equivalence() {
        let state = two_side_state();
        let recs = vec![VisibilityRecord::all_visible(); 9];
        let (masked, bits) = ObservationFilter::apply(&state, 0, &recs, FillPolicy::Sentinel);
        assert!(bits.iter().all(|&b| b == 1), "全观测位图应全 1");
        let truth = StateEncoder.encode(&state, 0);
        let obs = StateEncoder.encode_with_reveal(&masked, 0, None, &bits);
        assert_eq!(truth, obs, "全观测滤镜输出必须与全知编码逐位一致");
    }

    /// 训练-推理同滤镜 + 确定性（ADR-140 §八③④）。
    #[test]
    fn test_same_filter_deterministic() {
        let state = two_side_state();
        let mut rec = VisibilityRecord::default();
        rec.revealed_skills[2] = true;
        let run = || {
            let (m, b) = ObservationFilter::apply(&state, 0, &[rec.clone()], FillPolicy::Sentinel);
            StateEncoder.encode_with_reveal(&m, 0, None, &b)
        };
        assert_eq!(run(), run(), "同一滤镜两次调用必须逐位一致");
        // 观测特征与全知特征必须不同（降级确实生效）
        assert_ne!(run(), StateEncoder.encode(&state, 0));
    }

    /// P1.1 benchmark（ADR-140 §六）：6v6 中局态全链路耗时（N=1000，均值/P99）。
    /// 运行：`cargo test --release -p battle-core --lib bench_filter_pipeline -- --nocapture --ignored`
    #[test]
    #[ignore = "P1.1 benchmark：release 下显式运行"]
    fn bench_filter_pipeline() {
        use std::time::Instant;
        // 6v6 中局态：双方各 6 只、在场槽 2、技能 4 个/只
        let build_side = |tag: &str| crate::models::battle_state::BattleSide {
            pets: (0..6).map(|i| pet(&format!("{}{}", tag, i))).collect(),
            current_idx: 2,
            ..Default::default()
        };
        let state = BattleState {
            sides: vec![build_side("a"), build_side("b")],
            turn: 30,
            ..Default::default()
        };
        // 部分观测：仅槽 0 技能1 已见（其余哨兵）
        let mut rec = VisibilityRecord::default();
        rec.revealed_skills[0] = true;
        let records = vec![rec; 9];

        const N: usize = 1000;
        let mut t_clone = Vec::with_capacity(N);
        let mut t_encode = Vec::with_capacity(N);
        let mut t_filter = Vec::with_capacity(N);
        let mut t_full = Vec::with_capacity(N);

        for _ in 0..N {
            let t = Instant::now();
            let c = state.clone();
            t_clone.push(t.elapsed().as_nanos());
            std::hint::black_box(&c);

            let t = Instant::now();
            let v = StateEncoder.encode(&state, 0);
            t_encode.push(t.elapsed().as_nanos());
            std::hint::black_box(&v);

            let t = Instant::now();
            let (m, b) = ObservationFilter::apply(&state, 0, &records, FillPolicy::Sentinel);
            t_filter.push(t.elapsed().as_nanos());
            std::hint::black_box(&m);

            let t = Instant::now();
            let v = StateEncoder.encode_with_reveal(&m, 0, None, &b);
            t_full.push(t.elapsed().as_nanos());
            std::hint::black_box(&v);
        }
        let stats = |name: &str, mut v: Vec<u128>| {
            v.sort_unstable();
            let mean = v.iter().sum::<u128>() as f64 / v.len() as f64;
            let p50 = v[v.len() / 2] as f64;
            let p99 = v[(v.len() as f64 * 0.99) as usize] as f64;
            println!(
                "{name}: mean={:.3}ms p50={:.3}ms p99={:.3}ms",
                mean / 1e6,
                p50 / 1e6,
                p99 / 1e6
            );
        };
        println!("== ADR-140 P1.1 benchmark（6v6 中局态，N={N}）==");
        stats("BattleState::clone      ", t_clone);
        stats("encode(全知)             ", t_encode);
        stats("filter(哨兵 克隆+降级+位图)", t_filter);
        stats("filter+encode_with_reveal(观测全链路)", t_full);
    }
}
