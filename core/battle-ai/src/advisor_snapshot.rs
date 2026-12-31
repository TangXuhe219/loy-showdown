//! ADR-460 P2：军师会话的无损快照（主窗 → 搜索 Worker 的跨实例通道）。
//!
//! 为什么是二进制：`BattleState` 里有结构体键的 map（如 `HashMap<BuffKey, _>`），JSON 的
//! 键只能是字符串，走 JSON 必然丢类型；postcard 是 serde 的规范二进制编解码（ADR-460
//! D3.6）。展示用的 `state_to_json` 单点导出不受影响（两个用途，见 `battle_state.rs` 的注释）。
//!
//! **无损判据是语义级，不是字节级**（对 ADR-460 §3 P2 验收的修正，2026-12-08）：
//! `BattleState` / `EnemyModel` 含 `HashMap` / `HashSet`，serde 按迭代序序列化，而
//! 迭代序跨实例随机 ⇒ 同一份快照两次编码的字节序可以不同。据此验收改为三条可判的：
//! ① `state_fingerprint` 相等（该函数已对 map 排序，本身与迭代序无关）；② 决策点种子
//! 相等——注意 ② 与 ① **同源**（`decision_seed` 即指纹十六进制的重解析，
//! `battle_advisor.rs`），保留作显式检查点、不构成独立覆盖；③ **作业级等价**——两侧
//! 各开作业、同种子推进相同
//! 迭代数，进度逐字段相等（这才直接影响「Worker 与主线程结果一致」，也顺带检验搜索
//! 路径不依赖 map 迭代序）。传输侧的字节序差异无害：每次编码自洽，解码按长度+键值读。
//!
//! **更强判据（可复现字节）评估过、不采纳**（2026-12-08）：把 wire 形态改成排序
//! canonical 编码（如集合字段逐个 `#[serde(with)]` 排序适配器，约 30 个字段 ×
//! Option / map / 数组 / 嵌套等 8 种形态）能让两次编码字节相等，但：① 它检测不了
//! **字段丢失**——被 `skip` 掉的字段在两侧同样缺席，字节照样相等，而本通道的真实
//! 风险恰恰是静默丢字段；② 消费方（Worker）从不比较两次编码的字节，可复现字节对
//! 它没有价值；③ 30 个字段的 wire 改动与收益不成比例。丢字段风险改由「富夹具 +
//! 逐字段存活断言」直接测（buffs / 状态 / 特性计数 / 冷却 / 天气 / 习惯账本逐一
//! 断言，见测试）。若将来需要快照字节哈希做审计，再重开此方案。
//!
//! 通道语义（D3.5）：主窗仍是引擎会话的唯一所有者；每个决策点向 Worker 发一份本快照，
//! Worker 只读、永不回写。**种子不在快照里**：`decision_seed(&state)` 从状态确定性派生，
//! 两侧各自派生必然一致——「Worker 内 step 与主线程同种子 step 结果相等」的根据。
//!
//! 版本错位的防线：启动握手先比对 wasm 内嵌构建标识（`build_canary`），不一致停发
//! （`engine_version_mismatch`）；解码本身还有一道兜底——postcard 拒绝尾部多余字节，
//! 结构漂移大概率直接解码失败而不是静默错读。
//!
//! **`#[serde(default)]` 不提供加尾字段的前向兼容（系统性警示）**：本结构所有
//! `#[serde(default)]` 字段（`decision_revision` / `anchors` / `belief_visibility` /
//! `observed_stat_candidates` / `plan_prior` / `plan_prior_config` …）在 postcard 下
//! **都不具备「旧字节缺新尾字段自动取默认值」的兼容能力**——postcard 是位置编码、非
//! 自描述，旧 Worker 解新快照/新结构加尾字段时，缺尾字段会直接 `Err(
//! DeserializeUnexpectedEnd)`（不是静默填默认值）。因此**加字段 = 快照版本错位**：
//! 旧 Worker 字节解码 Err 后走优雅兜底（`advisor_job_start_from_snapshot` 的
//! `.ok()?` → 返回 None）；跨版本兼容靠 `build_canary` / 版本号拦截，**不靠
//! serde default**。后续给本结构加字段必须同步评估握手版本，勿误以为 `#[serde(
//! default)]` 可保前向兼容。

use battle_core::models::battle_state::BattleState;
use serde::{Deserialize, Serialize};

use crate::bounded_exploit::BoundedExploitCtx;
use crate::enemy_model::EnemyModel;
use crate::equity_floor::EquityFloorCtx;
use crate::perception::belief::snapshot::VersionAnchors;
use crate::perception::belief::stat_candidates::ObservedSlotStatCandidates;
use crate::perception::belief::ObservedVisibility;
use crate::team_plan::PlanPriorHint;

/// 主窗导出 / Worker 导入的决策点搜索快照（全部字段纯数据，可无损往返）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdvisorSessionSnapshot {
    pub state: BattleState,
    /// ADR-474 D1 决策点修订号（主窗会话在导出时观测；Worker 直接据此派生公开决策
    /// 种子与 `belief_snapshot.identity.revision`，不自行重算历史）。
    #[serde(default)]
    pub decision_revision: u32,
    /// ADR-487 审计版本锚（与主会话同一份；Worker 直接沿用，避免两侧安装时序差
    /// 导致锚漂移或空串锚）。
    #[serde(default)]
    pub anchors: VersionAnchors,
    pub enemy_model: EnemyModel,
    /// 军师机体档。P2-2 删时间项后会换成机体配置；先保持与作业表 (`AdvisorJob`) 一致。
    pub ai_grade: String,
    /// 曝光快照：`[侧 0..2][宠槽 0..9][技能槽 0..4]`（与 `SessionState.reveals` 同构）。
    pub reveals: [[[bool; 4]; 9]; 2],
    /// ADR-487：主窗公开观测可见性（信念世界快照输入；Worker 侧打开多世界作业时复用。
    /// 只含公开观测，不含隐藏真值）。`None` = 未启用信念模式或旧主窗。
    #[serde(default)]
    pub belief_visibility: Option<ObservedVisibility>,
    /// ADR-478 I2 / ADR-504：主窗观测到的敌方六维候选约束（按槽；仅公开观测解集，
    /// 不含隐藏真值；Worker 侧重建信念快照时用于收窄面板合法区间）。空 = 无证据。
    #[serde(default)]
    pub observed_stat_candidates: Vec<ObservedSlotStatCandidates>,
    /// RM-LINEUP-007 B：主窗当前计划步偏置提示（只作搜索根层软偏置；Worker 原样沿用，
    /// 不参与决策点指纹/真值账；`None` = 无剧本/已完成/偏离中）。
    #[serde(default)]
    pub plan_prior: Option<PlanPriorHint>,
    /// S2 首片：主窗根层计划先验配置（权重/开关/来源标记）；`None` = 旧主窗/缺省 0.2
    /// （decode 侧 `.unwrap_or_default()` 补齐）。注：postcard 下 `#[serde(default)]`
    /// 对缺尾字段无效——旧字节解码会 Err（非默认值兼容）；该字段的跨版本口径见模块头
    /// 「`#[serde(default)]` 不提供加尾字段前向兼容」警示，靠 `build_canary`/版本号拦截。
    #[serde(default)]
    pub plan_prior_config: Option<crate::mcts_agent::PlanPriorConfig>,
    /// ADR-584 P1 后段切片：主窗均衡安全底展示上下文快照（`None` = 默认关；只读展示，
    /// 不参与搜索/建议排序/决策点指纹；Worker 原样沿用并随当前状态重算展示块）。
    #[serde(default)]
    pub equity_floor: Option<EquityFloorCtx>,
    /// ADR-590：主窗对手倾向有界剥削上下文快照（会话默认开；Worker 原样沿用——
    /// 决策注入与展示契约都从「快照状态 + 累积观测」重算；`None` = 关闭/旧主窗）。
    #[serde(default)]
    pub bounded_exploit: Option<BoundedExploitCtx>,
}

/// 编码（postcard 规范二进制；默认特性 `alloc` 下的 `to_allocvec`）。
pub fn encode_snapshot(s: &AdvisorSessionSnapshot) -> Result<Vec<u8>, postcard::Error> {
    postcard::to_allocvec(s)
}

/// 解码错误。postcard 的 `from_bytes` 会**容忍**尾部多余字节（只取前缀），这里显式收紧：
/// `TrailingBytes` = 解码成功但字节没用完（版本错位的兜底信号，见模块注释）。
#[derive(Debug)]
pub enum SnapshotDecodeError {
    Postcard(postcard::Error),
    TrailingBytes(usize),
}

impl std::fmt::Display for SnapshotDecodeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Postcard(e) => write!(f, "快照解码失败：{e}"),
            Self::TrailingBytes(n) => write!(f, "快照字节有 {n} 字节剩余（版本错位？）"),
        }
    }
}

/// 解码。坏字节 / 截断 / 尾部多余字节 ⇒ `Err`；调用方停发并按 `engine_version_mismatch`
/// 口径处理（正常情况下握手先拦住版本错位，这里是兜底）。
pub fn decode_snapshot(bytes: &[u8]) -> Result<AdvisorSessionSnapshot, SnapshotDecodeError> {
    let (snap, rest) = postcard::take_from_bytes(bytes).map_err(SnapshotDecodeError::Postcard)?;
    if !rest.is_empty() {
        return Err(SnapshotDecodeError::TrailingBytes(rest.len()));
    }
    Ok(snap)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::battle_advisor::decision_seed;
    use crate::deep_advisor::state_fingerprint;
    use crate::enemy_model::EnemyActionKind;

    /// 用真实的 `SnapBattle → build_state` 路径构造状态（技能池 / 六维 / 首发索引都齐），
    /// 不手搓字段——快照的损失风险恰恰在嵌套集合上。
    fn rich_state() -> BattleState {
        let snap_json = r#"{
            "my": { "pets": [
                { "name": "乌拉塔", "types": ["dark"], "hp": 493, "energy": 10, "energy_cap": 10,
                  "attack": 300, "magic_attack": 150, "defense": 200, "magic_defense": 150, "speed": 120,
                  "skills": [
                    { "name": "暗突袭", "power": 70, "type": "dark", "category": "physical", "priority": 0, "energy_cost": 2 },
                    { "name": "夜幕", "power": 0, "type": "dark", "category": "status", "priority": 0, "energy_cost": 0 }
                  ] },
                { "name": "岩甲兽", "types": ["ground"], "hp": 560, "energy": 10, "energy_cap": 10,
                  "attack": 240, "magic_attack": 120, "defense": 260, "magic_defense": 200, "speed": 85,
                  "skills": [ { "name": "岩崩", "power": 75, "type": "ground", "category": "physical", "priority": 0, "energy_cost": 2 } ] }
            ] },
            "enemy": { "pets": [
                { "name": "雷霆狮", "types": ["electric"], "hp": 445, "energy": 10, "energy_cap": 10,
                  "attack": 280, "magic_attack": 170, "defense": 170, "magic_defense": 150, "speed": 155,
                  "skills": [
                    { "name": "雷霆万钧", "power": 80, "type": "electric", "category": "physical", "priority": 0, "energy_cost": 3 },
                    { "name": "电光石火", "power": 40, "type": "electric", "category": "physical", "priority": 1, "energy_cost": 1 }
                  ] }
            ] },
            "rng_seed": 460
        }"#;
        let snap: boundary_common::snapshot::SnapBattle =
            serde_json::from_str(snap_json).expect("夹具快照可解析");
        boundary_common::snapshot::build_state(&snap)
    }

    fn fixture() -> AdvisorSessionSnapshot {
        use battle_core::models::battle_action::BattleAction;
        use battle_core::models::battle_state::Weather;
        use battle_core::models::buff::{
            BuffEntry, BuffKey, BuffPolarity, BuffType, NegativeBuffType, PositiveBuffType,
        };
        use battle_core::models::status_effect::{StatusEffect, StatusType};
        use std::collections::HashMap;

        let mut state = rich_state();
        // 塞满指纹覆盖不到的嵌套集合（复核补强 2026-12-08）：空 map 夹具既验证不了
        // 这些字段活着过通道，也验证不了「搜索不依赖 map 迭代序」。三把 buff key 覆盖
        // BuffKey 的不同变体；BuffEntry 手工构造让 parasite_source / duration 两个
        // Option 字段也带着非常值过通道。
        let mut my_buffs = HashMap::new();
        my_buffs.insert(
            BuffKey::Typed {
                buff_type: BuffType::Attack,
                halved: false,
                source: Some("夜幕".to_string()),
                from_trait: false,
            },
            BuffEntry {
                stacks: 2,
                polarity: BuffPolarity::Positive,
                parasite_source: None,
                duration: Some(2),
            },
        );
        my_buffs.insert(
            BuffKey::Negative {
                negative_type: NegativeBuffType::DefenseDown,
                per_stack_value: -1,
                only_attack: false,
            },
            BuffEntry::negative(1),
        );
        my_buffs.insert(
            BuffKey::Trait {
                effect_name: "夜行".to_string(),
                variant: Some("提速".to_string()),
            },
            BuffEntry::permanent(1),
        );
        state.sides[0].pets[0].buffs = my_buffs;
        // permanent_buffs / permanent_debuffs 与 buffs 同型、同被 effective_stats 聚合
        // （pet_battle_state.rs「遍历 buffs + permanent_buffs + permanent_debuffs」），
        // 且不在 state_fingerprint 投影内——必须与 buffs 同规格覆盖（复核二轮 2026-12-08）。
        state.sides[0].pets[0].permanent_buffs.insert(
            BuffKey::Permanent {
                effect_name: "全场威力提升".to_string(),
            },
            BuffEntry::permanent(2),
        );
        state.sides[0].pets[0].permanent_debuffs.insert(
            BuffKey::Negative {
                negative_type: NegativeBuffType::SpeedDown,
                per_stack_value: -1,
                only_attack: false,
            },
            BuffEntry::negative(1),
        );
        // 敌方侧也带一把（含寄生来源），两侧集合都要活着过通道。
        state.sides[1].pets[0].buffs.insert(
            BuffKey::Positive {
                positive_type: PositiveBuffType::AttackUp,
                halved: false,
                per_stack_value: 30,
                element_type: None,
                only_attack: false,
                source: None,
                from_trait: false,
            },
            BuffEntry {
                stacks: 1,
                polarity: BuffPolarity::Positive,
                parasite_source: Some("乌拉塔_0".to_string()),
                duration: None,
            },
        );
        state.sides[1].pets[0].permanent_buffs.insert(
            BuffKey::Typed {
                buff_type: BuffType::Speed,
                halved: false,
                source: None,
                from_trait: true,
            },
            BuffEntry::permanent(1),
        );
        state.sides[0].pets[0]
            .trait_buffs
            .insert("夜行".to_string(), 2);
        state.sides[0].pets[0]
            .trait_buffs
            .insert("雷击".to_string(), 1);
        state.sides[0].pets[0].status_effects.push(StatusEffect {
            r#type: StatusType::Poison,
            stacks: 2,
            parasited_by: Some("雷霆狮_0".to_string()),
        });
        state.sides[0].pets[0].status_effects.push(StatusEffect {
            r#type: StatusType::Burn,
            stacks: 1,
            parasited_by: None,
        });
        state.sides[0].pets[0]
            .skill_cooldowns
            .insert("暗突袭".to_string(), 1);
        state.weather = Weather::Snow;
        state.weather_turns = 3;

        let mut enemy_model = EnemyModel::new();
        enemy_model.observe_kind(EnemyActionKind::Attack, "雷霆万钧".to_string());
        enemy_model.observe_kind(EnemyActionKind::Switch, "换上·迪莫".to_string());
        // observe_kind 只进 history；identity_counts（习惯识别账本）只有
        // observe_with_habit 会填——这里必须带上，否则该字段以空 map 过通道、测不出丢失。
        enemy_model.observe_with_habit(
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
            "雷霆万钧".to_string(),
            &state,
            1,
        );
        enemy_model.observe_with_habit(
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
            "雷霆万钧".to_string(),
            &state,
            1,
        );
        let mut reveals = [[[false; 4]; 9]; 2];
        reveals[0][0][0] = true;
        reveals[1][2][3] = true;
        let mut belief_visibility = ObservedVisibility::default();
        belief_visibility.enemy_revealed_slots.insert(0);
        belief_visibility
            .enemy_revealed_skill_slots
            .entry(0)
            .or_default()
            .insert(1, "雷霆万钧".to_string());
        belief_visibility
            .enemy_revealed_form_uids
            .insert(0, "form-enemy-0".to_string());
        belief_visibility.enemy_active_basics_visible = true;
        // ADR-584 P1 后段切片：带观测的均衡安全底上下文过通道（验证无损）。
        let equity_floor = {
            let mut ctx = EquityFloorCtx::new(0.05, 2);
            ctx.observe(
                &state,
                1,
                &BattleAction::UseSkill {
                    skill_index: 0,
                    use_resonance: false,
                    skill_choice: None,
                },
            );
            Some(ctx)
        };
        // ADR-590：带观测的有界剥削上下文过通道（决策注入 + 展示契约的会话态）。
        let bounded_exploit = {
            let mut ctx = BoundedExploitCtx::default();
            ctx.observe(
                &state,
                1,
                &BattleAction::UseSkill {
                    skill_index: 0,
                    use_resonance: false,
                    skill_choice: None,
                },
            );
            Some(ctx)
        };
        AdvisorSessionSnapshot {
            state,
            decision_revision: 7,
            anchors: VersionAnchors {
                engine_rev: "snap-test-engine".into(),
                rules_hash: "snap-test-rules".into(),
                db_hash: "snap-test-db".into(),
                prior_version: Some("prior@v1".into()),
                calibration_version: None,
            },
            enemy_model,
            ai_grade: "Standard".to_string(),
            reveals,
            belief_visibility: Some(belief_visibility),
            observed_stat_candidates: Vec::new(),
            plan_prior: Some(PlanPriorHint {
                step_index: 1,
                goal: "setup_weather".into(),
                actions: vec![crate::team_plan::PlanPriorAction {
                    kind: "skill".into(),
                    ref_id: Some("7160430".into()),
                    label: "技能「冬至」".into(),
                }],
                warnings: vec![],
                confidence: 1.0,
            }),
            plan_prior_config: Some(crate::mcts_agent::PlanPriorConfig::new(0.35)),
            equity_floor,
            bounded_exploit,
        }
    }

    /// `BuffEntry` 未派生 `PartialEq`（含极性 / 寄生来源等展示语义），这里逐字段比；
    /// 键集合要求全等（`BuffKey: PartialEq + Eq + Hash`，按 key 查回条目）。
    fn assert_buffs_survive(
        ctx: &str,
        orig: &std::collections::HashMap<
            battle_core::models::buff::BuffKey,
            battle_core::models::buff::BuffEntry,
        >,
        back: &std::collections::HashMap<
            battle_core::models::buff::BuffKey,
            battle_core::models::buff::BuffEntry,
        >,
    ) {
        assert_eq!(back.len(), orig.len(), "{ctx}：buff 键数量无损");
        for key in orig.keys() {
            let o = &orig[key];
            let b = back
                .get(key)
                .unwrap_or_else(|| panic!("{ctx}：buff 键 {key:?} 丢失"));
            assert_eq!(b.stacks, o.stacks, "{ctx}：buff {key:?} 层数");
            assert_eq!(b.polarity, o.polarity, "{ctx}：buff {key:?} 极性");
            assert_eq!(
                b.parasite_source, o.parasite_source,
                "{ctx}：buff {key:?} 寄生来源"
            );
            assert_eq!(b.duration, o.duration, "{ctx}：buff {key:?} 持续回合");
        }
        // 反向也查：回来的 map 不允许多出键（数量相等时冗余，防御将来数量断言被改松）。
        for key in back.keys() {
            assert!(
                orig.contains_key(key),
                "{ctx}：回来多了未知 buff 键 {key:?}"
            );
        }
    }

    /// round-trip 三连：状态指纹相等 + 决策点种子相等 + 关键字段逐一相等（语义无损，
    /// 见模块注释——字节级判据对含 HashMap 的结构不成立也不必要）。
    #[test]
    fn snapshot_round_trip_is_lossless() {
        let s = fixture();
        let bytes = encode_snapshot(&s).expect("编码成功");
        let back = decode_snapshot(&bytes).expect("解码成功");
        assert_eq!(
            state_fingerprint(&s.state),
            state_fingerprint(&back.state),
            "状态指纹相等"
        );
        assert_eq!(
            decision_seed(&s.state),
            decision_seed(&back.state),
            "决策点种子相等"
        );
        assert_eq!(back.enemy_model.observed_turns(), 4, "敌方模型历史无损");
        assert_eq!(
            back.enemy_model.posterior(),
            s.enemy_model.posterior(),
            "敌方模型后验无损"
        );
        assert_eq!(back.reveals[1][2][3], true, "曝光快照无损");
        assert_eq!(back.ai_grade, "Standard");
        assert_eq!(
            back.decision_revision, s.decision_revision,
            "ADR-474 D1 决策修订号无损"
        );
        assert_eq!(
            back.anchors, s.anchors,
            "ADR-487 审计版本锚无损（rules_hash/db_hash/engine_rev/prior_version）"
        );
        assert_eq!(
            back.belief_visibility, s.belief_visibility,
            "ADR-487 公开观测可见性无损（Worker 信念多世界输入）"
        );
        // 逐字段存活断言（复核补强 2026-12-08）：指纹覆盖不到的嵌套集合必须逐一活着
        // 过通道——夹具见 `fixture()`，这里每类字段一条断言，丢字段即红。
        assert_eq!(back.state.weather, s.state.weather, "天气无损");
        assert_eq!(
            back.state.weather_turns, s.state.weather_turns,
            "天气剩余回合无损"
        );
        assert_buffs_survive(
            "我方主战",
            &s.state.sides[0].pets[0].buffs,
            &back.state.sides[0].pets[0].buffs,
        );
        assert_buffs_survive(
            "敌方主战",
            &s.state.sides[1].pets[0].buffs,
            &back.state.sides[1].pets[0].buffs,
        );
        // 永久增减益与 buffs 同型、同消费路径（effective_stats 三 map 同一聚合），
        // 且不在 state_fingerprint 投影内——同规格断言（复核二轮 2026-12-08）。
        assert_buffs_survive(
            "我方主战·永久增益",
            &s.state.sides[0].pets[0].permanent_buffs,
            &back.state.sides[0].pets[0].permanent_buffs,
        );
        assert_buffs_survive(
            "我方主战·永久减益",
            &s.state.sides[0].pets[0].permanent_debuffs,
            &back.state.sides[0].pets[0].permanent_debuffs,
        );
        assert_buffs_survive(
            "敌方主战·永久增益",
            &s.state.sides[1].pets[0].permanent_buffs,
            &back.state.sides[1].pets[0].permanent_buffs,
        );
        assert_eq!(
            back.state.sides[0].pets[0].trait_buffs, s.state.sides[0].pets[0].trait_buffs,
            "特性计数无损"
        );
        assert_eq!(
            back.state.sides[0].pets[0].skill_cooldowns, s.state.sides[0].pets[0].skill_cooldowns,
            "技能冷却无损"
        );
        let orig_se = &s.state.sides[0].pets[0].status_effects;
        let back_se = &back.state.sides[0].pets[0].status_effects;
        assert_eq!(back_se.len(), orig_se.len(), "状态条目数量无损");
        for (i, (o, b)) in orig_se.iter().zip(back_se.iter()).enumerate() {
            assert_eq!(b.r#type, o.r#type, "状态[{i}]类型无损");
            assert_eq!(b.stacks, o.stacks, "状态[{i}]层数无损");
            assert_eq!(b.parasited_by, o.parasited_by, "状态[{i}]寄生来源无损");
        }
        assert_eq!(
            back.enemy_model.habit_identity_counts(),
            s.enemy_model.habit_identity_counts(),
            "敌方习惯身份计数无损（observe_with_habit 账本，非空夹具）"
        );
        // 值级兜底 + 键存在断言（复核三轮 2026-12-09）：EnemyModel 其余字段
        // （kind_counts / low_hp_kind_counts / history 里的 label 等）没有逐字段子断言。
        // 两层各管一个盲区——`to_value` 相等只测「已序列化字段的**值损坏**」，对
        // schema-drop（#[serde(skip)]）是假牙（两侧同样缺席 ⇒ 恒相等）；键存在断言
        // 才对 skip 有牙（字段从序列化面消失 ⇒ 键缺席 ⇒ 红）。默认 feature 下
        // Value::Object 是 BTreeMap（键排序），比较不受 HashMap 迭代序影响；已核
        // 两份 Cargo.lock 均无 preserve_order / indexmap 介入 serde_json。
        let (orig_v, back_v) = (
            serde_json::to_value(&s.enemy_model).expect("原模型可序列化"),
            serde_json::to_value(&back.enemy_model).expect("back 模型可序列化"),
        );
        for key in ["posterior", "history", "kind_counts", "low_hp_kind_counts", "identity_counts"] {
            assert!(
                orig_v.get(key).is_some(),
                "原模型序列化面必须含 {key}（否则键存在断言本身失效）"
            );
            assert!(back_v.get(key).is_some(), "往返模型 {key} 缺席（schema-drop 回归）");
        }
        assert_eq!(back_v, orig_v, "敌方模型值级无损（已序列化字段值相等）");
        assert_eq!(
            back.equity_floor, s.equity_floor,
            "均衡安全底上下文快照无损（含累积观测）"
        );
        assert_eq!(
            back.bounded_exploit, s.bounded_exploit,
            "有界剥削上下文快照无损（含累积观测；ADR-590 决策注入会话态）"
        );
        // 幂等：再走一遍编码→解码，指纹仍相等。
        let bytes2 = encode_snapshot(&back).expect("再编码成功");
        let back2 = decode_snapshot(&bytes2).expect("再解码成功");
        assert_eq!(
            state_fingerprint(&back.state),
            state_fingerprint(&back2.state)
        );
        assert_eq!(decision_seed(&back.state), decision_seed(&back2.state));
        assert_buffs_survive(
            "我方主战（二次往返）",
            &back.state.sides[0].pets[0].buffs,
            &back2.state.sides[0].pets[0].buffs,
        );
    }

    /// 作业级等价：原状态与往返状态各开一个作业（同种子、同测试机体），推进相同迭代数，
    /// 进度 JSON 逐字段相等——Worker 通道真正需要的性质；同时检验搜索路径不依赖
    /// map 迭代序（两个同内容不同序的 HashMap 实例走同一搜索）。
    ///
    /// 复核补强（2026-12-08）：该属性必须在**非空集合**的状态上成立才有意义——空 map
    /// 夹具上「不依赖迭代序」是空洞成立的。往返两侧的 HashMap 实例独立构建（一侧插入、
    /// 一侧按 wire 序反序列化），迭代序几乎必然不同；若引擎对 map 迭代序敏感（如按迭代
    /// 序累加浮点伤害），此测试就是探测器。
    #[test]
    fn snapshot_round_trip_opens_identical_jobs() {
        let s = fixture();
        assert!(
            !s.state.sides[0].pets[0].buffs.is_empty(),
            "夹具前置：我方主战必须带非空 buff map（否则迭代序探测无意义）"
        );
        assert!(
            !s.state.sides[0].pets[0].status_effects.is_empty(),
            "夹具前置：必须带非空状态列表"
        );
        assert!(
            !s.enemy_model.habit_identity_counts().is_empty(),
            "夹具前置：习惯账本必须非空"
        );
        let back = decode_snapshot(&encode_snapshot(&s).expect("编码成功")).expect("解码成功");
        let seed = decision_seed(&s.state);
        assert_eq!(seed, decision_seed(&back.state));

        // 测试机体（同 advisor_search::tests::machine：随机采样 + 常数评估 + 关前置启发式），
        // 两侧各开一个作业——种子相同，推进相同迭代数，进度必须逐字段相等。
        let machine = || {
            crate::mcts_agent::MctsAgent::new(
                Box::new(crate::opponent_sampler::RandomOpponentSampler::new()),
                None,
                0,
                10,
                |_a, _t| 1.0,
            )
            .without_frontier_heuristics()
        };
        let mut job_a = crate::advisor_search::AdvisorSearchJob::open(
            machine(),
            machine(),
            &s.state,
            0,
            1,
            seed,
        );
        let mut job_b = crate::advisor_search::AdvisorSearchJob::open(
            machine(),
            machine(),
            &back.state,
            0,
            1,
            seed,
        );
        for _ in 0..5 {
            job_a.step(20);
            job_b.step(20);
        }
        let a = serde_json::to_string(&job_a.progress_out()).expect("进度 A 可序列化");
        let b = serde_json::to_string(&job_b.progress_out()).expect("进度 B 可序列化");
        assert_eq!(a, b, "同种子同迭代数的进度必须逐字段相等");
    }

    /// 同一快照两次编码：字节序可以不同（map 迭代序），但两份字节各自解码后的状态
    /// 指纹必须相等——这是「传输侧字节序差异无害」的直接证据。
    #[test]
    fn snapshot_encoding_order_does_not_matter_semantically() {
        let bytes_a = encode_snapshot(&fixture()).expect("编码 A");
        let bytes_b = encode_snapshot(&fixture()).expect("编码 B");
        assert!(!bytes_a.is_empty());
        let a = decode_snapshot(&bytes_a).expect("解码 A");
        let b = decode_snapshot(&bytes_b).expect("解码 B");
        assert_eq!(
            state_fingerprint(&a.state),
            state_fingerprint(&b.state),
            "两份字节（可能不同序）解码后的状态指纹相等"
        );
        assert_eq!(decision_seed(&a.state), decision_seed(&b.state));
    }

    /// 坏字节与「尾部多余字节」都必须解码失败（版本错位的兜底防线，见模块注释）。
    /// 尾字节用例精确断言 `TrailingBytes(1)` 变体——只断言 `is_err` 的话，postcard
    /// 把它误判成 `Postcard(..)` 也能混过（复核补强 2026-12-08）。
    #[test]
    fn snapshot_decode_rejects_garbage_and_trailing_bytes() {
        assert!(
            decode_snapshot(&[0xde, 0xad, 0xbe, 0xef]).is_err(),
            "坏字节 ⇒ Err"
        );
        let bytes = encode_snapshot(&fixture()).expect("编码成功");
        let mut padded = bytes.clone();
        padded.push(0x00);
        assert!(
            matches!(
                decode_snapshot(&padded),
                Err(SnapshotDecodeError::TrailingBytes(1))
            ),
            "尾部多余字节 ⇒ 精确落在 TrailingBytes(1)"
        );
    }

    /// ADR-504：观测六维候选约束随主窗→Worker 快照无损往返（空/非空都保持）。
    #[test]
    fn observed_stat_candidates_survive_postcard_roundtrip() {
        use crate::perception::belief::stat_candidates::{
            ObservedNatureDirection, ObservedStatCandidate, ObservedStatKind,
        };
        let mut s = fixture();
        assert!(s.observed_stat_candidates.is_empty());
        s.observed_stat_candidates = vec![ObservedSlotStatCandidates {
            slot: 1,
            by_stat: vec![(
                ObservedStatKind::Attack,
                vec![ObservedStatCandidate {
                    iv: 42,
                    direction: ObservedNatureDirection::Up,
                }],
            )],
        }];
        let bytes = encode_snapshot(&s).expect("编码成功");
        let back = decode_snapshot(&bytes).expect("解码成功");
        assert_eq!(back.observed_stat_candidates, s.observed_stat_candidates);
        let empty = fixture();
        let back_empty =
            decode_snapshot(&encode_snapshot(&empty).expect("编码成功")).expect("解码成功");
        assert!(back_empty.observed_stat_candidates.is_empty());
    }
}
