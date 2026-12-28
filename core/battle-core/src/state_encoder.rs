#[cfg(test)]
use std::collections::{HashMap, HashSet};
#[cfg(test)]
use crate::models::battle_state::TurnPhase;
#[cfg(test)]
use crate::models::battle_pet_spec::BattlePetSpec;
#[cfg(test)]
use crate::models::battle_team_spec::BattleTeamSpec;
#[cfg(test)]
use crate::models::PhaseContext;

use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::{BattleSide, BattleState, Weather};
use crate::models::devotion_type::DevotionType;
use crate::models::pet_battle_state::PetBattleState;
use crate::models::status_effect::StatusType;
use crate::models::team_mark::MarkType;
use crate::engine::battle_engine::BattleEngine;

/// K 段伤害结算的类型克制解析器（与 threat_onto 同源：damage_core 全量克制表）。
fn chart_type_resolver(attack_type: &str, defender_types: &[String]) -> f64 {
    let chart = damage_core::type_chart::full_type_chart();
    let def_types: Vec<damage_core::ElementType> = defender_types
        .iter()
        .filter_map(|t| damage_core::ElementType::from_name(t))
        .collect();
    let Some(at) = damage_core::ElementType::from_name(attack_type) else {
        return 1.0;
    };
    chart.multiplier_against(at, &def_types)
}

/// 状态编码器（用于 MLP 估值网络）。
///
/// 将 [BattleState] 编码为定长 Vec<f64> 向量，供 MLP 估值网络推理。
///
/// ## 维度蓝图（v8 修订版 · ADR-139 v1.5 · 共 3008 维，全量最细粒度）
///
/// | 大类 | 子项 | 维度 |
/// |---|---|---|
/// | A. 己方在场精灵 | 宠物核心 189（species16 + trait16 + hp三3 + energy1 + 状态层5 + moe1 + buffs三族35 + permanent三族35 + charging1 + skill_cds4 + swift_ready1 + is_random1 + source_idx1 + 个体面板5 + per_skill64）+ 在场槽位 one-hot 9 | 198 |
/// | B. 己方后备精灵 | 9 槽（**队伍原始 slot 索引 0..8**，在场槽全零；含机幕方舟生成槽）× 每槽 99（hp三3+能量1+属性18+species16+trait16+萌化1+冻结1+眩晕1+is_random1+source_idx1+permanent三族35+个体面板5） | 891 |
/// | C. 对方在场精灵 | 同 A | 198 |
/// | D. 对方后备精灵 | 同 B | 891 |
/// | M. 敌方已观测位图 | 在场 8 + 后备 9×8（性格/个体/加点/技能1..4/permanent 三族的已观测标记） | 80 |
/// | E. 全局 | weather(5) + turn_norm(1) | 6 |
/// | G. 双方印记与奉献 | 每方 22，双方 44 | 44 |
/// | H. 双方共鸣魔法 | 每方 6（含 type_one_hot 3），双方 12 | 12 |
/// | I. 上回合动作历史 | my_attack(1)+my_status(1)+my_first(1)+opp_attack(1)+opp_status(1)+opp_first(1) | 6 |
/// | J. 击杀威胁 | my_threat(1) + opp_threat(1) | 2 |
/// | K. 击杀竞赛（v6） | 引擎结算 kill-race（含后备最优 htk 两维） | 14 |
/// | K2. 后备逐位 htk | 我方 9 槽 + 敌方 9 槽（原始 slot 口径） | 18 |
/// | L. 覆盖面矩阵 | 双向全矩阵：9 槽×9 槽×4 技能×2 攻击方向 | 648 |
/// | **合计** | | **3008** |
///
/// v5 冻结口径（312 维旧布局，含麻痹 one-hot 槽）**逐位不改**，仅供 FFI/WASM
/// `state_snapshot` 导出（[Self::encode_snapshot_v5]，代码路径与 v8 分家自持）。
/// 预训练 embedding 查表（P2,ADR-058 AD-4:v4b 特征注入）。
///
/// - species 表键 = `pet:{form_uid}`（`tools/ml/train_species_embedding.py` 产出;
///   查不到 → 调用方回退类型占位,与 v4a 口径无缝衔接）
/// - skill 表键 = 技能名（`tools/ml/train_skill_embedding.py` 产出）
/// - 维度恒 16;JSON 契约 `{version,dimension,count,embeddings:{k:[16 floats]}}`
pub struct EmbeddingProvider {
    species: std::collections::HashMap<String, [f64; 16]>,
    skill: std::collections::HashMap<String, [f64; 16]>,
}

impl Default for EmbeddingProvider {
    fn default() -> Self {
        Self::new()
    }
}

impl EmbeddingProvider {
    pub fn new() -> Self {
        Self {
            species: std::collections::HashMap::new(),
            skill: std::collections::HashMap::new(),
        }
    }

    /// 载入 species_embedding.json（返回载入条数;维度不符报错）。
    pub fn load_species_json(&mut self, json: &str) -> Result<usize, String> {
        self.species = Self::parse_table(json)?;
        Ok(self.species.len())
    }

    /// 载入 skill_embedding.json（返回载入条数）。
    pub fn load_skill_json(&mut self, json: &str) -> Result<usize, String> {
        self.skill = Self::parse_table(json)?;
        Ok(self.skill.len())
    }

    fn parse_table(json: &str) -> Result<std::collections::HashMap<String, [f64; 16]>, String> {
        let v: serde_json::Value =
            serde_json::from_str(json).map_err(|e| format!("embedding JSON 解析失败: {e}"))?;
        let dim = v.get("dimension").and_then(|d| d.as_u64()).unwrap_or(0);
        if dim != 16 {
            return Err(format!("embedding 维度必须为 16,实际 {dim}"));
        }
        let Some(map) = v.get("embeddings").and_then(|m| m.as_object()) else {
            return Err("embedding JSON 缺少 embeddings 对象".into());
        };
        let mut out = std::collections::HashMap::with_capacity(map.len());
        for (k, arr) in map {
            let Some(vals) = arr.as_array() else {
                continue;
            };
            if vals.len() != 16 {
                continue;
            }
            let mut vec = [0.0f64; 16];
            for (i, x) in vals.iter().enumerate() {
                vec[i] = x.as_f64().unwrap_or(0.0);
            }
            out.insert(k.clone(), vec);
        }
        Ok(out)
    }

    /// species 查表（键 `pet:{form_uid}`;form_uid 缺失或未命中 → None）。
    pub fn species_for(&self, spec: &crate::models::battle_pet_spec::BattlePetSpec) -> Option<[f64; 16]> {
        let uid = spec.form_uid.as_deref()?;
        self.species.get(&format!("pet:{}", uid)).copied()
    }

    /// skill 查表（键 = 技能名）。
    pub fn skill_for(&self, skill_name: &str) -> Option<[f64; 16]> {
        self.skill.get(skill_name).copied()
    }
}

pub struct StateEncoder;

/// 迅捷就绪判定（两处 swift_ready 维度单点共用，对齐 `check_swift`）。
///
/// 条件 = 主动换入当回合标记 `_activeSwitchEntry` 且按槽位序存在**冷却就绪 + 能量足够**的
/// 迅捷技能。迅捷来源三类：①技能自带 `is_swift`；②一次性授予 `is_swift_granted`
/// （ADR-042，释放后消费）；③**永久**授予（起飞加速/相争：本场首次使用的技能，
/// 释放不消费——CORR-BATTLE-060，存于 `permanent_swift_skill_names`）。
/// 冷却就绪（2026-12-25 随 `check_swift` 同步）：技能不在 `skill_cooldowns` 中，
/// 防御类迅捷技另需防御共享冷却未锁（上回合用过防御技且无壁垒豁免时不可用）。
fn swift_ready_for(pet: &PetBattleState, runtime_slots: &[&BattleSkillSpec]) -> bool {
    let defense_locked = pet.used_defense_last_turn && !pet.defense_override_next_turn;
    pet.trait_buffs.contains_key("_activeSwitchEntry")
        && runtime_slots.iter().any(|s| {
            let granted = pet.permanent_swift_skill_names.contains(&s.name)
                || pet
                    .skill_overrides
                    .get(&s.name)
                    .map(|o| o.is_swift_granted)
                    .unwrap_or(false);
            (s.is_swift || granted)
                && !pet.skill_cooldowns.contains_key(&s.name)
                && !(s.is_defense() && defense_locked)
                && pet.energy >= s.energy_cost.max(0)
        })
}

/// K 段单侧击杀竞赛量（对**敌方当前在场**精灵结算的中间量）。
struct KillRaceSide {
    /// 前 4 攻击技的单发期望伤害比（伤害/敌 max_hp,cap 2.0 → /2 归一；能量折扣）。
    per_skill: [f64; 4],
    /// hit-to-kill 原始回合（ceil(敌 current_hp / 最佳单发伤)，cap 8；None = 杀不动）。
    hit_to_kill_turns: Option<u32>,
}

impl KillRaceSide {
    /// 归一形态（K 段 [8]/[9] 消费）：None = 1.0（最差档），Some(t) = t/8。
    fn hit_to_kill(&self) -> f64 {
        Self::norm(self.hit_to_kill_turns)
    }
    fn norm(turns: Option<u32>) -> f64 {
        turns.map(|t| t as f64 / 8.0).unwrap_or(1.0)
    }
}

/// K 段击杀竞赛快照——value_net 特征（K 段）与 LLM 深度档事实层的**同源计算**
/// （L1-016 单点实现：一次引擎结算，编码器填向量 / LLM 序列化材料各自消费）。
///
/// 字段语义（[side_idx] 视角）：
/// - `*_per_skill_damage_ratio`：在场 4 技能单发伤害比（能量折扣，归一 [0,1]）；
/// - `*_hit_to_kill_turns`：击杀对方当前在场所需回合（cap 8；None = 现有技能杀不动）；
/// - `*_backup_best_hit_to_kill_turns`：后备最优击杀回合（换人逃生价值；None = 无可用后备）。
/// 派生量（`*_margin_turns`）经方法获取，任一侧 None 时派生无意义 → None。
#[derive(Debug, Clone, serde::Serialize)]
pub struct KillRaceSnapshot {
    pub my_per_skill_damage_ratio: [f64; 4],
    pub enemy_per_skill_damage_ratio: [f64; 4],
    pub my_hit_to_kill_turns: Option<u32>,
    pub enemy_hit_to_kill_turns: Option<u32>,
    pub my_backup_best_hit_to_kill_turns: Option<u32>,
    pub enemy_backup_best_hit_to_kill_turns: Option<u32>,
}

impl KillRaceSnapshot {
    /// 击杀竞赛差（正 = 我先杀对方）。任一方杀不动 → None（无竞赛可言）。
    pub fn kill_race_margin_turns(&self) -> Option<i32> {
        Some(self.my_hit_to_kill_turns? as i32 - self.enemy_hit_to_kill_turns? as i32)
    }
    /// 后备竞赛差（正 = 我方后备更快上手）。任一方无后备可用 → None。
    pub fn backup_margin_turns(&self) -> Option<i32> {
        Some(
            self.my_backup_best_hit_to_kill_turns? as i32
                - self.enemy_backup_best_hit_to_kill_turns? as i32,
        )
    }
}

impl StateEncoder {
    /// 总维度常量（ADR-139 v1.5：v8 = 3008，全量最细粒度——队伍槽位 9 × 后备 99
    /// + 在场 198（核心 189 + 槽位 one-hot 9）+ M 已观测位图 80 + L 全矩阵 648；
    /// 较 v1.4 +128 = 个体面板 5×20 只 + 在场槽位 one-hot 2×9 + M 扩位 10）。
    pub const K_TOTAL_DIMENSION: usize = 3008;

    /// v5 冻结口径（312 维，旧布局含麻痹 one-hot 槽）——仅供 FFI/WASM
    /// `state_snapshot` 导出，**逐位冻结不改**（B 线观测契约；与 v8 路径代码分家）。
    pub const K_TOTAL_DIMENSION_V5: usize = 312;

    /// v9 胜负量段宽（ADR-298 D2）：我方命格 / 敌方命格 / 差值。
    ///
    /// 口径依据 CORR-BATTLE-057：**魔力值（命格）是唯一胜负量**；旧特征 3008 维
    /// 完全没有它，价值网看不见胜负条件本身（DBT-ML-014 ①）。
    pub const WIN_CONDITION_DIM: usize = 3;

    /// v9 总维度：v8 的 3008 维**逐位不变** + 末尾追加胜负量 3 维 = 3011。
    ///
    /// 追加在尾部而不是插进 E 段，是为了让旧 3008 模型可以按「前 3008 维」
    /// 继续推理（数值逐位一致，零破坏），新模型走 3011 契约（§6.2 契约变更
    /// 默认向后兼容）。模型侧按 `feature_dim` 显式声明口径，禁止猜。
    pub const K_TOTAL_DIMENSION_V9: usize = Self::K_TOTAL_DIMENSION + Self::WIN_CONDITION_DIM;

    /// v9 编码器版本戳（训练 manifest / 模型卡消费）。
    pub const K_ENCODER_VERSION_V9: &str = "v9-3011-rust";

    /// 编码器版本戳（ADR-058：训练数据 manifest 机器可判「模型过期」用）。
    ///
    /// 维度蓝图、段偏移、embedding 语义**任何变更**都必须升级本戳；
    /// 训练侧以「engine rev + 本戳 + DB hash」判定模型是否需要重训。
    /// v4(2026-09-24):14 个死零位灌真值+预训练 embedding 可注入(encode_with)。
    /// v6(2026-09-26,ADR-070 AD-2):新增 K 段 kill-race 14 维（引擎
    /// `calculate_skill_damage` 结算的击杀竞赛特征,312→326）。
    /// v7(2026-09-26):K2 段后备逐位 htk 10 维（326→336）。
    /// v8(2026-10-17,ADR-139):全量最细粒度改造（336→814，蓝图见文件头）。
    /// v8.1(2026-10-17,ADR-139 审查回修):后备补 species/状态/permanent 三族、
    /// 槽位改原始 slot 索引 6 槽、在场补 hp 三口径+permanent 三族、L 扩双向全
    /// 矩阵（814→1852）。
    /// v8.2(2026-10-17,用户机幕方舟机制指出):槽位 6→9（队伍 6 +「狂欢开始」
    /// 生成 3,pets 可长到 9,take(6) 截断缺口）+ 双侧补 is_random 标记维
    /// （1852→2790）。
    /// v8.3(2026-10-17,ADR-139 v1.3 审查回修):双侧补 source_idx（生成物「与谁
    /// 换」可还原）+ permanent 三族严格分表语义（2790→2810）。
    /// v8.4(2026-10-17,ADR-139 v1.4 审查回修):M 段「敌方已观测位图」70 维
    /// （P0-1 方案 B:信念输出可入向量但须配真值/估计标记位图）+ 后备能量归一
    /// 统一按个体 cap + turn clamp（2810→2880）。
    /// v8.5(2026-10-17,ADR-139 v1.5 四轮审查+用户可见性裁定):个体面板 5×20
    /// （M 位性格/个体/加点的本体维）+ 在场槽位 one-hot 2×9（L/K2 槽轴显式对齐）
    /// + M 扩 permanent 可见位（70→80）+ spec.id 对齐 bug/双重归一/G clamp/注释
    /// 清理（2880→3008）。
    pub const K_ENCODER_VERSION: &str = "v8-3008-rust";

    /// v5 冻结口径版本戳（`encode_snapshot_v5` 导出用，与 K_TOTAL_DIMENSION_V5 配对）。
    pub const K_ENCODER_VERSION_V5: &str = "v5-312-rust";

    // ── 子维度常量（v8 修订版 · ADR-139 审查回修） ──
    const SPECIES_EMBED_DIM: usize = 16;
    const TRAIT_EMBED_DIM: usize = 16;
    const SKILL_EMBED_DIM: usize = 16;
    const SKILL_SLOTS: usize = 4;
    /// v8 状态段：层数制 5 项（中毒/灼烧/冻结/寄生/眩晕；麻痹退役 CORR-BATTLE-020）。
    const STATUS_TYPES_V8: usize = 5;
    /// BuffType 全 11 项净层数（6 能力等级 + 吸血/能耗减免/能耗增加/连击/双倍连击）。
    const TYPED_BUFF_TYPES: usize = 11;
    const POSITIVE_BUFF_TYPES: usize = 11;
    const NEGATIVE_BUFF_TYPES: usize = 13;
    /// buffs + permanent 两套三族（引擎三表联算：buffs/permanent_buffs/permanent_debuffs）。
    const BUFF_FAMILY_DIM: usize =
        Self::TYPED_BUFF_TYPES + Self::POSITIVE_BUFF_TYPES + Self::NEGATIVE_BUFF_TYPES; // 35
    /// hp 三口径：max 绝对 + current 绝对 + 比例（在场/后备统一可比，ADR-139 §四.3）。
    const HP_FIELDS: usize = 3;
    /// 个体面板 5 维（物攻/魔攻/物防/魔防/速度，`spec.stats`——含性格/个体/加点
    /// 全部配置效应，即 M 位图性格/个体/加点三位标记的**本体维度**，ADR-139 §三）。
    const STAT_PANEL_DIM: usize = 5;
    /// 在场精灵 v8 段宽（A/C）= 宠物核心 189（184 + 面板 5）+ 在场槽位 one-hot 9。
    const PET_CORE_DIM: usize = 189;
    const PET_V8_DIM: usize = Self::PET_CORE_DIM + Self::TEAM_SLOTS; // 198
    /// 队伍槽位口径：**绑定队伍原始 slot 索引 0..9，不随换人重排**（在场槽全零；
    /// B/D/K2/L 四段统一本口径，ADR-139 §四.6）。上限 9 = 队伍 6 + 机幕方舟
    /// 「狂欢开始」生成上限 3（`take_carnival_random_pets` push 进 pets，一次性；
    /// 3v3 队伍生成物落在 3..5、6v6 落在 6..8，原始索引口径天然覆盖）。
    const TEAM_SLOTS: usize = 9;
    /// 后备单槽宽：hp三3 + 能量1 + 属性18 + species16 + trait16 + 萌化1 + 冻结1
    /// + 眩晕1 + is_random1 + source_idx1 + permanent三族35 + 面板5 = 99（引擎事实：
    /// buffs/其余状态换下清除——冻结/眩晕/萌化/永久类保留；is_random=生成随机精灵
    /// 标记，source_idx=「狂欢开始」持有者槽位 /8（与 is_random 合成「受限 + 与谁
    /// 换」），主动换人受限是行动合法性事实，见 ADR-139 §四.5/6）。
    const BACKUP_PET_DIM: usize = 99;
    const BACKUP_V8_DIM: usize = Self::TEAM_SLOTS * Self::BACKUP_PET_DIM; // 891
    /// K2 段宽（v8：9 槽原始口径）。
    const K2_DIM: usize = Self::TEAM_SLOTS * 2; // 18
    /// 已观测位图每单元位数 = 8。**逐位语义（唯一定义处）**：
    /// bit 0=性格、1=个体、2=加点、3..6=技能1..4（渐进可见的配置面），
    /// bit 7=permanent 三族可见位（v1.5 新增；ADR-139 §五 可见性矩阵：层数细节
    /// 默认不可见，实机确认后可升恒可见）。1=已观测/真值，0=未观测。
    const REVEAL_BITS: usize = 8;
    /// L 段宽：双向全矩阵（我方 9 槽 × 敌方 9 槽 × 4 技能）× 2 攻击方向 = 648。
    const COVERAGE_DIM: usize = Self::TEAM_SLOTS * Self::TEAM_SLOTS * Self::SKILL_SLOTS * 2; // 648
    /// 血量绝对值归一常数（图鉴 621 形态普查：种族 HP 上界 290/鳗尾兽首领，等级 100
    /// 满配估算 ≤800，取 1000 留余量；L1-019 债：实测对局分布后校准，ADR-139 §四.3）。
    const HP_NORM: f64 = 1000.0;
    const WEATHER_TYPES: usize = 5;
    const DEVOTION_TYPES: usize = 5;
    const POS_MARK_TYPES: usize = 9;
    const NEG_MARK_TYPES: usize = 6;
    const TYPE_COUNT: usize = 18;
    const RESONANCE_DIM: usize = 6;
    // ── v5 冻结子维度（encode_pet_v5/encode_backup_v5 专用，禁改） ──
    const STATUS_TYPES: usize = 6;
    const STAGE_BUFFS: usize = 6;

    // ── 段偏移常量（v8 布局，用于调试和分段验证；A=我方在场 B=我方后备 C=敌方在场 D=敌方后备） ──
    const A_OFF: usize = 0;
    const A_END: usize = Self::PET_V8_DIM; // 198（核心 189 + 槽位 one-hot 9）
    const B_OFF: usize = Self::A_END;
    const B_END: usize = Self::B_OFF + Self::BACKUP_V8_DIM; // 1089
    const C_OFF: usize = Self::B_END;
    const C_END: usize = Self::C_OFF + Self::PET_V8_DIM; // 1287
    const D_OFF: usize = Self::C_END;
    const D_END: usize = Self::D_OFF + Self::BACKUP_V8_DIM; // 2178
    /// M 段偏移（敌方已观测位图 80 维 = 在场 8 + 后备 9 槽×8；每单元 = 性格/个体/
    /// 加点/技能1..4/permanent 三族共 8 个观测面的「已观测」标记，ADR-139 §五）。
    const M_OFF: usize = Self::D_END;
    const M_END: usize = Self::M_OFF + Self::REVEAL_BITS * (1 + Self::TEAM_SLOTS); // 2258
    const E_OFF: usize = Self::M_END;
    const E_END: usize = Self::E_OFF + 6; // 2264
    const G_OFF: usize = Self::E_END;
    const G_END: usize = Self::G_OFF + 44; // 2308
    const H_OFF: usize = Self::G_END;
    const H_END: usize = Self::H_OFF + 12; // 2320
    const I_OFF: usize = Self::H_END;
    const I_END: usize = Self::I_OFF + 6; // 2326
    const J_OFF: usize = Self::I_END;
    const J_END: usize = Self::J_OFF + 2; // 2328
    /// K 段偏移（v6：kill-race 14 维，ADR-070 AD-2）。
    const K_OFF: usize = Self::J_END;
    const K_END: usize = Self::K_OFF + 14; // 2342
    /// K2 段偏移（v8：后备逐位 htk 18 维 = 我方 9 + 敌方 9，原始槽位口径）。
    const K2_OFF: usize = Self::K_END;
    const K2_END: usize = Self::K2_OFF + Self::K2_DIM; // 2360
    /// L 段偏移（v8：覆盖面双向全矩阵 648 维，ADR-139）。
    const L_OFF: usize = Self::K2_END;
    const L_END: usize = Self::L_OFF + Self::COVERAGE_DIM; // 3008

    /// M 位图总位数（观测滤镜等外部消费者用；= REVEAL_BITS×(1+TEAM_SLOTS) = 80）。
    pub const fn reveal_bits_total() -> usize {
        Self::REVEAL_BITS * (1 + Self::TEAM_SLOTS)
    }

    /// 队伍槽位数（M 位图/降级遍历等外部消费者用；= 9）。
    pub const fn team_slots() -> usize {
        Self::TEAM_SLOTS
    }

    /// M 段（已观测位图）的偏移区间（外部消费者/测试断言用）。
    pub const fn m_range() -> (usize, usize) {
        (Self::M_OFF, Self::M_END)
    }

    // ── v5 冻结段偏移（encode_snapshot_v5 专用，逐位不改） ──
    const V5_PET_DIM: usize = 100;
    const V5_BACKUP_DIM: usize = 21;
    const V5_A_OFF: usize = 0;
    const V5_A_END: usize = 100;
    const V5_B_OFF: usize = Self::V5_A_END;
    const V5_B_END: usize = Self::V5_B_OFF + Self::V5_BACKUP_DIM;
    const V5_C_OFF: usize = Self::V5_B_END;
    const V5_C_END: usize = Self::V5_C_OFF + Self::V5_PET_DIM;
    const V5_D_OFF: usize = Self::V5_C_END;
    const V5_D_END: usize = Self::V5_D_OFF + Self::V5_BACKUP_DIM;
    const V5_E_OFF: usize = Self::V5_D_END;
    const V5_E_END: usize = Self::V5_E_OFF + 6;
    const V5_G_OFF: usize = Self::V5_E_END;
    const V5_G_END: usize = Self::V5_G_OFF + 44;
    const V5_H_OFF: usize = Self::V5_G_END;
    const V5_H_END: usize = Self::V5_H_OFF + 12;
    const V5_I_OFF: usize = Self::V5_H_END;
    const V5_I_END: usize = Self::V5_I_OFF + 6;
    const V5_J_OFF: usize = Self::V5_I_END;
    const V5_J_END: usize = Self::V5_J_OFF + 2;

    /// 编码战斗状态为定长 3008 维向量（v8 口径：A~L + M，ADR-139 v1.5）。
    ///
    /// [state] 当前战斗状态。
    /// [side_idx] 视角方索引（0 或 1），该方信息编码在前 1089 维（A+B）。
    pub fn encode(&self, state: &BattleState, side_idx: usize) -> Vec<f64> {
        self.encode_v8_impl(state, side_idx, None, None)
    }

    /// 观测口径编码（ADR-139 §五 可见性契约，P1 观测滤镜入口）。
    ///
    /// [reveal] = 敌方已观测位图（80 位 = 8 位 ×（在场+9 槽），逐位语义见
    /// [Self::REVEAL_BITS]；1=已观测/真值，0=未观测）。
    /// 观测滤镜负责：①按位图把敌方未观测配置位替换为「未观测哨兵/信念估计」；
    /// ②本函数只负责写入位图本身。全知口径（主办方/观战位）= 传全 1 位图，
    /// 等价 [Self::encode]。**student 训练与推理必须使用同一滤镜产出**（§五）。
    ///
    /// ⚠️ **红线警告（ADR-139 §5.2，审查 F1）**：本函数**只写位图、不替换任何值**。
    /// 单独调用它（不经观测滤镜）得到的是「**全知真值 + 位图**」——形似观测口径
    /// 实则泄漏对方隐藏配置，**观测口径尚未成立**。P1 滤镜组件落地（信念填充/哨兵
    /// 替换/L/K/K2 观测期望路径）之前，禁止把本函数输出当观测特征喂 student。
    pub fn encode_with_reveal(
        &self,
        state: &BattleState,
        side_idx: usize,
        provider: Option<&EmbeddingProvider>,
        reveal: &[u8],
    ) -> Vec<f64> {
        self.encode_v8_impl(state, side_idx, provider, Some(reveal))
    }

    /// 观测口径特征**唯一配方**（ADR-139 §五 / ADR-179）：曝光快照驱动哨兵滤镜后编码
    /// ——敌方未观测配置位替换为「未观测哨兵」；`reveals[敌侧][宠槽][技能槽]` = 已公开
    /// 技能（施放即公开，语义同 self-play `TurnRecorder::mark_revealed`）。
    ///
    /// teacher `features_observed` / 军师 observed 网 / observed cell-net 标签共用
    /// （L1-016；此前 teacher_label 内联副本已收敛到此，禁止再造第二份）。
    pub fn encode_observed(
        &self,
        state: &BattleState,
        side_idx: usize,
        reveals: &[[[bool; 4]; 9]; 2],
        provider: Option<&EmbeddingProvider>,
    ) -> Vec<f64> {
        use crate::observation_filter::{FillPolicy, ObservationFilter, VisibilityRecord};
        let enemy = 1 - side_idx;
        let records: Vec<VisibilityRecord> = (0..9)
            .map(|slot| VisibilityRecord {
                revealed_skills: reveals[enemy][slot],
                ..Default::default()
            })
            .collect();
        let (masked, bits) = ObservationFilter::apply(state, side_idx, &records, FillPolicy::Sentinel);
        self.encode_with_reveal(&masked, side_idx, provider, &bits)
    }

    /// 带预训练 embedding 表的编码（P2,ADR-058 AD-4）。
    ///
    /// 表未命中的键回退类型占位实现,与 [Self::encode] 语义无缝衔接
    /// （空表下两函数逐位一致,有单测锁定）。
    pub fn encode_with(
        &self,
        state: &BattleState,
        side_idx: usize,
        provider: &EmbeddingProvider,
    ) -> Vec<f64> {
        self.encode_v8_impl(state, side_idx, Some(provider), None)
    }

    // ── v9 编码入口（ADR-298 D2：胜负量一等化） ──
    //
    // 四个入口与 v8 一一对应，唯一区别是末尾追加 N 段 3 维；**前 3008 维与
    // 对应 v8 入口逐位相同**（有单测锁定）。调用方按模型契约选版本，禁止混用。

    /// v9 全知口径编码（3011 维）。
    pub fn encode_v9(&self, state: &BattleState, side_idx: usize) -> Vec<f64> {
        let v8 = self.encode(state, side_idx);
        Self::append_win_condition(v8, state, side_idx)
    }

    /// v9 全知 + 预训练 embedding 编码（3011 维）。
    pub fn encode_with_v9(
        &self,
        state: &BattleState,
        side_idx: usize,
        provider: &EmbeddingProvider,
    ) -> Vec<f64> {
        let v8 = self.encode_with(state, side_idx, provider);
        Self::append_win_condition(v8, state, side_idx)
    }

    /// v9 位图口径编码（3011 维；位图语义同 [Self::encode_with_reveal]）。
    pub fn encode_with_reveal_v9(
        &self,
        state: &BattleState,
        side_idx: usize,
        provider: Option<&EmbeddingProvider>,
        reveal: &[u8],
    ) -> Vec<f64> {
        let v8 = self.encode_with_reveal(state, side_idx, provider, reveal);
        Self::append_win_condition(v8, state, side_idx)
    }

    /// v9 观测口径编码（3011 维；滤镜语义同 [Self::encode_observed]）。
    ///
    /// 胜负量段用**原始 state** 计算——命格是公开信息（双方命格卡可见），
    /// 不属观滤镜像范围，用 mask 后状态会误读为 0（L1-019 禁止近似兜底）。
    pub fn encode_observed_v9(
        &self,
        state: &BattleState,
        side_idx: usize,
        reveals: &[[[bool; 4]; 9]; 2],
        provider: Option<&EmbeddingProvider>,
    ) -> Vec<f64> {
        let v8 = self.encode_observed(state, side_idx, reveals, provider);
        Self::append_win_condition(v8, state, side_idx)
    }

    /// 追加 N 段胜负量（v8 → v9 的唯一差异点）。
    fn append_win_condition(mut features: Vec<f64>, state: &BattleState, side_idx: usize) -> Vec<f64> {
        debug_assert_eq!(features.len(), Self::K_TOTAL_DIMENSION);
        features.resize(Self::K_TOTAL_DIMENSION_V9, 0.0);
        let n_off = Self::K_TOTAL_DIMENSION;
        Self::encode_win_condition(
            state,
            side_idx,
            &mut features[n_off..n_off + Self::WIN_CONDITION_DIM],
        );
        features
    }

    /// N 段：胜负量（命格）三口径。
    ///
    /// - `[0]` 我方命格 / 初始命格（0..1）
    /// - `[1]` 敌方命格 / 初始命格（0..1）
    /// - `[2]` 差值（-1..1，正 = 我方领先）
    ///
    /// 归一常数取 [`BattleSide::INITIAL_LIVES`]（6v6=4）：3v3（2 命）下跨度
    /// 被压缩到一半，但**单调性不变**，且训练/推理同口径不产生分布偏差；
    /// 若未来需要按格式精确归一，应由调用方在 state 侧提供格式（当前
    /// `BattleState` 无 format 字段，登记为 DBT-ML-014 的收敛路径）。
    fn encode_win_condition(state: &BattleState, side_idx: usize, slice: &mut [f64]) {
        let opp_idx = if side_idx == 0 { 1 } else { 0 };
        let init = BattleSide::INITIAL_LIVES.max(1) as f64;
        let my_lives = state.sides.get(side_idx).map(|s| s.lives).unwrap_or(0) as f64;
        let opp_lives = state.sides.get(opp_idx).map(|s| s.lives).unwrap_or(0) as f64;
        slice[0] = (my_lives / init).clamp(0.0, 1.0);
        slice[1] = (opp_lives / init).clamp(0.0, 1.0);
        slice[2] = ((my_lives - opp_lives) / init).clamp(-1.0, 1.0);
    }

    /// v5 冻结口径（312 维，旧布局，无 K/K2/L 段）——仅供 FFI/WASM `state_snapshot` 导出。
    ///
    /// 逐位冻结（含麻痹 one-hot 槽——冻结即不改）；与 v8 路径**代码分家**，
    /// 不再与 [Self::encode] 前缀一致（v5 升版见 ADR-139 §五/§七债登记）。
    pub fn encode_snapshot_v5(&self, state: &BattleState, side_idx: usize) -> Vec<f64> {
        Self::encode_v5_impl(state, side_idx)
    }

    fn encode_v8_impl(
        &self,
        state: &BattleState,
        side_idx: usize,
        provider: Option<&EmbeddingProvider>,
        reveal: Option<&[u8]>,
    ) -> Vec<f64> {
        let mut features = vec![0.0; Self::K_TOTAL_DIMENSION];
        let opp_idx = if side_idx == 0 { 1 } else { 0 };

        // A. 己方在场精灵 (198 dim = 宠物核心 189 + 在场槽位 one-hot 9)
        if let Some(side) = state.sides.get(side_idx) {
            Self::encode_pet_v8(
                side.current_pet(),
                &mut features[Self::A_OFF..Self::A_OFF + Self::PET_CORE_DIM],
                provider,
            );
            // 在场槽位 one-hot：与 L/K2/B/D 的槽轴显式对齐（ADR-139 §四.6）
            if side.current_idx < Self::TEAM_SLOTS {
                features[Self::A_OFF + Self::PET_CORE_DIM + side.current_idx] = 1.0;
            }
        }

        // B. 己方后备精灵 (891 dim = 99×9，原始槽位)
        if let Some(side) = state.sides.get(side_idx) {
            Self::encode_backup_v8(side, &mut features[Self::B_OFF..Self::B_END], provider);
        }

        // C. 对方在场精灵 (198 dim = 宠物核心 189 + 在场槽位 one-hot 9)
        if let Some(side) = state.sides.get(opp_idx) {
            Self::encode_pet_v8(
                side.current_pet(),
                &mut features[Self::C_OFF..Self::C_OFF + Self::PET_CORE_DIM],
                provider,
            );
            if side.current_idx < Self::TEAM_SLOTS {
                features[Self::C_OFF + Self::PET_CORE_DIM + side.current_idx] = 1.0;
            }
        }

        // D. 对方后备精灵 (891 dim = 99×9，原始槽位)
        if let Some(side) = state.sides.get(opp_idx) {
            Self::encode_backup_v8(side, &mut features[Self::D_OFF..Self::D_END], provider);
        }

        // M. 敌方已观测位图 (80 dim，在场 8 + 后备 9×8)——全知默认全 1，
        // 观测口径由 encode_with_reveal 写入（ADR-139 §五 可见性契约）
        Self::encode_reveal_bitmap(
            &mut features[Self::M_OFF..Self::M_END],
            reveal,
        );

        // E. 全局 (6 dim)
        Self::encode_global(state, &mut features[Self::E_OFF..Self::E_END]);

        // G. 双方印记与奉献 (44 dim)
        for (i, side_idx_iter) in [side_idx, opp_idx].iter().enumerate() {
            if let Some(side) = state.sides.get(*side_idx_iter) {
                let off = Self::G_OFF + i * 22;
                Self::encode_marks(side, &mut features[off..off + 22]);
            }
        }

        // H. 双方共鸣魔法 (12 dim, 每方 6)
        for (i, side_idx_iter) in [side_idx, opp_idx].iter().enumerate() {
            if let Some(side) = state.sides.get(*side_idx_iter) {
                let off = Self::H_OFF + i * Self::RESONANCE_DIM;
                Self::encode_resonance(side, &mut features[off..off + Self::RESONANCE_DIM]);
            }
        }

        // I. 上回合动作历史 (6 dim)
        Self::encode_turn_history(state, side_idx, &mut features[Self::I_OFF..Self::I_END]);

        // J. 击杀威胁 (2 dim)
        Self::encode_kill_threat(state, side_idx, &mut features[Self::J_OFF..Self::J_END]);

        // K. 击杀竞赛（v6,14 dim,ADR-070 AD-2）
        Self::encode_kill_race(state, side_idx, &mut features[Self::K_OFF..Self::K_END]);
        // K2. 后备逐位 htk（v8：18 dim = 我方 9 + 敌方 9，原始槽位口径）
        Self::encode_backup_htk_per_slot(state, side_idx, &mut features[Self::K2_OFF..Self::K2_END]);
        // L. 覆盖面矩阵（v8,648 dim,ADR-139 v1.2）
        Self::encode_coverage(state, side_idx, &mut features[Self::L_OFF..Self::L_END]);

        features
    }

    /// v5 冻结布局编码（312 维，逐位不改）。
    fn encode_v5_impl(state: &BattleState, side_idx: usize) -> Vec<f64> {
        let mut features = vec![0.0; Self::K_TOTAL_DIMENSION_V5];
        let opp_idx = if side_idx == 0 { 1 } else { 0 };

        // A. 己方在场精灵 (100 dim)
        if let Some(pet) = state.sides.get(side_idx).map(|s| s.current_pet()) {
            Self::encode_pet_v5(pet, &mut features[Self::V5_A_OFF..Self::V5_A_END], None);
        }

        // B. 己方后备精灵 (21 dim)
        if let Some(side) = state.sides.get(side_idx) {
            Self::encode_backup_v5(side, &mut features[Self::V5_B_OFF..Self::V5_B_END]);
        }

        // C. 对方在场精灵 (100 dim)
        if let Some(pet) = state.sides.get(opp_idx).map(|s| s.current_pet()) {
            Self::encode_pet_v5(pet, &mut features[Self::V5_C_OFF..Self::V5_C_END], None);
        }

        // D. 对方后备精灵 (21 dim)
        if let Some(side) = state.sides.get(opp_idx) {
            Self::encode_backup_v5(side, &mut features[Self::V5_D_OFF..Self::V5_D_END]);
        }

        // E. 全局 (6 dim)
        Self::encode_global(state, &mut features[Self::V5_E_OFF..Self::V5_E_END]);

        // G. 双方印记与奉献 (44 dim)
        for (i, side_idx_iter) in [side_idx, opp_idx].iter().enumerate() {
            if let Some(side) = state.sides.get(*side_idx_iter) {
                let off = Self::V5_G_OFF + i * 22;
                Self::encode_marks(side, &mut features[off..off + 22]);
            }
        }

        // H. 双方共鸣魔法 (12 dim, 每方 6)
        for (i, side_idx_iter) in [side_idx, opp_idx].iter().enumerate() {
            if let Some(side) = state.sides.get(*side_idx_iter) {
                let off = Self::V5_H_OFF + i * Self::RESONANCE_DIM;
                Self::encode_resonance(side, &mut features[off..off + Self::RESONANCE_DIM]);
            }
        }

        // I. 上回合动作历史 (6 dim)
        Self::encode_turn_history(state, side_idx, &mut features[Self::V5_I_OFF..Self::V5_I_END]);

        // J. 击杀威胁 (2 dim)
        Self::encode_kill_threat(state, side_idx, &mut features[Self::V5_J_OFF..Self::V5_J_END]);

        features
    }

    // ── 单精灵编码（A/C 段） ──

    /// v8 在场精灵编码（宠物核心 189 维；A/C 段 = 核心 + 在场槽位 one-hot 9）。
    ///
    /// 布局：species_embed(16) + trait_embed(16) + hp三口径(3) + energy_norm(1)
    ///       + status_stacks(5) + moe(1) + buffs三族(35) + permanent三族(35)
    ///       + charging(1) + skill_cds(4) + swift_ready(1) + is_random(1)
    ///       + source_idx(1) + 个体面板(5) + per_skill[4×16=64]
    /// 实际语义（ADR-139 §四）：
    /// - status_stacks：层数制 /10（中毒/灼烧/冻结/寄生/眩晕；麻痹为臆造状态不编码）；
    /// - moe：萌化层数 /10（换下不消失，CORR-BATTLE-020）；
    /// - typed净：BuffType 全 11 项净层数（正−负；能力等级 clamp±6 归一，
    ///   吸血/能耗/连击族 clamp±10 归一）；
    /// - positive/negative：pet.buffs 对应族原始层数逐效果 /10。
    fn encode_pet_v8(pet: &PetBattleState, slice: &mut [f64], provider: Option<&EmbeddingProvider>) {
        let mut off = 0;

        // species_embed(16): 预训练表优先(键 pet:{form_uid}),否则类型占位
        let embed = provider
            .and_then(|p| p.species_for(&pet.spec))
            .unwrap_or_else(|| {
                Self::type_based_embedding(
                    pet.spec.types.first().map(|s| s.as_str()).unwrap_or("normal"),
                    pet.spec.types.get(1).map(|s| s.as_str()),
                )
            });
        let end = off + Self::SPECIES_EMBED_DIM;
        slice[off..end].copy_from_slice(&embed);
        off = end;

        // trait_embed(16): 特性身份——默认确定性哈希占位（ADR-139 §四.6 临时债，
        // 同名恒同向量/异名不相关，仅身份可分；预训练表落地后替换）。无特性 = 全零。
        let trait_embed = Self::trait_embedding(pet.spec.trait_name.as_deref());
        let end = off + Self::TRAIT_EMBED_DIM;
        slice[off..end].copy_from_slice(&trait_embed);
        off = end;

        // hp 三口径(3)：max 绝对 + current 绝对 + 比例（在场/后备统一可比，
        // ADR-139 §四.3；HP_NORM=1000 普查依据见常量注释）
        slice[off] = (pet.max_hp.max(0) as f64 / Self::HP_NORM).min(1.0);
        slice[off + 1] = (pet.current_hp.max(0) as f64 / Self::HP_NORM).min(1.0);
        slice[off + 2] = if pet.max_hp > 0 {
            pet.current_hp.max(0) as f64 / pet.max_hp as f64
        } else {
            0.0
        };
        off += Self::HP_FIELDS;

        // energy_norm(1): 按个体能量上限归一到 [0,1]
        slice[off] = if pet.energy_cap > 0 {
            (pet.energy as f64 / pet.energy_cap as f64).min(1.0)
        } else {
            0.0
        };
        off += 1;

        // status_stacks(5): 层数制。顺序: poison, burn, freeze, parasite, stun
        //（麻痹 = 技能名非状态，StatusType::Paralysis 系臆造，v8 不编码 CORR-BATTLE-020）
        for status in &pet.status_effects {
            let idx = match status.r#type {
                StatusType::Poison => 0,
                StatusType::Burn => 1,
                StatusType::Freeze => 2,
                StatusType::Parasite => 3,
                StatusType::Stun => 4,
                StatusType::Paralysis => continue,
            };
            slice[off + idx] =
                (slice[off + idx] + status.stacks as f64 / 10.0).min(1.0);
        }
        off += Self::STATUS_TYPES_V8;

        // moe(1): 萌化层数（精灵级字段，换下不消失）
        slice[off] = (pet.moe_stacks as f64 / 10.0).clamp(0.0, 1.0);
        off += 1;

        // buffs 三族(35)：临时表（换下清除，ADR-139 §四.5 引擎事实）
        Self::encode_typed_buffs(&pet.buffs, &mut slice[off..off + Self::TYPED_BUFF_TYPES]);
        off += Self::TYPED_BUFF_TYPES;
        Self::encode_positive_buffs(&pet.buffs, &mut slice[off..off + Self::POSITIVE_BUFF_TYPES]);
        off += Self::POSITIVE_BUFF_TYPES;
        Self::encode_negative_buffs(&pet.buffs, &mut slice[off..off + Self::NEGATIVE_BUFF_TYPES]);
        off += Self::NEGATIVE_BUFF_TYPES;

        // permanent 三族(35)：永久两张表（换下不消失，引擎三表联算战力——
        // 此前 v8 初稿漏编，审查回修补齐）。口径：Typed 净 = permanent_buffs 正 −
        // permanent_debuffs 负；Positive 计 permanent_buffs；Negative 两表原始层合计。
        Self::encode_permanent_families(pet, &mut slice[off..off + Self::BUFF_FAMILY_DIM]);
        off += Self::BUFF_FAMILY_DIM;

        // charging(1)
        slice[off] = if pet.charging_skill_index.is_some() {
            1.0
        } else {
            0.0
        };
        off += 1;

        // skill_cds(4): 前 4 个 runtime 槽位技能冷却（键=技能名,min(cd,5)/5）
        let runtime_slots = pet.runtime_skills_refs();
        for i in 0..Self::SKILL_SLOTS {
            let cd = runtime_slots
                .get(i)
                .and_then(|s| pet.skill_cooldowns.get(&s.name))
                .copied()
                .unwrap_or(0);
            slice[off + i] = (cd.min(5) as f64) / 5.0;
        }
        off += Self::SKILL_SLOTS;

        // swift_ready(1)：语义 =「本回合迅捷会触发」——主动换入当回合
        // (_activeSwitchEntry) 且按槽位序存在能量足够的迅捷技能（对齐 check_swift
        // 能耗门槛与槽位优先规则，CORR-BATTLE-014 实机确认；防御类迅捷技另需
        // 防御冷却就绪——引擎 check_swift 未实现该检查已登记债，实现后同步本维）。
        // 迅捷来源含技能自带 / 一次性授予 / 永久授予（起飞加速·相争），见 swift_ready_for。
        let swift_ready = swift_ready_for(pet, &runtime_slots);
        slice[off] = if swift_ready { 1.0 } else { 0.0 };
        off += 1;

        // is_random(1)：机幕方舟「狂欢开始」生成的随机精灵标记——主动换人
        // 受限（只能与持有者交换，switch_phase_resolver 换人合法性锚），行动
        // 合法性事实对估值可见（ADR-139 §四.6）
        slice[off] = if pet.is_random_pet { 1.0 } else { 0.0 };
        off += 1;

        // source_idx(1)：「狂欢开始」持有者槽位 /8（与 is_random 合成「受限 +
        // 与谁换」；非生成物恒 0，is_random=0 时本维无意义）
        slice[off] = pet
            .random_pet_source_idx
            .map(|i| (i.min(8) as f64) / 8.0)
            .unwrap_or(0.0);
        off += 1;

        // 个体面板(5)：物攻/魔攻/物防/魔防/速度（spec.stats——性格/个体/加点的
        // 全部配置效应即在此，M 位图三位标记其真值/估计来源；ADR-139 §三）
        const PANEL_NORM: f64 = 1000.0;
        let panel = [
            pet.spec.stats.attack,
            pet.spec.stats.magic_attack,
            pet.spec.stats.defense,
            pet.spec.stats.magic_defense,
            pet.spec.stats.speed,
        ];
        for (i, v) in panel.iter().enumerate() {
            slice[off + i] = ((*v).max(0) as f64 / PANEL_NORM).min(1.0);
        }
        off += Self::STAT_PANEL_DIM;

        // per_skill[4×16=64]: 前 4 个 runtime 槽位技能 embedding
        for skill in runtime_slots.iter().take(Self::SKILL_SLOTS) {
            let embed = provider
                .and_then(|p| p.skill_for(&skill.name))
                .unwrap_or_else(|| Self::skill_embedding(skill));
            let end = off + Self::SKILL_EMBED_DIM;
            slice[off..end].copy_from_slice(&embed);
            off = end;
        }
    }

    /// BuffType 全 11 项净层数（正极性−负极性，按 [map] 表结算）。能力等级 6 项
    /// clamp±6，吸血/能耗减免/能耗增加/连击/双倍连击 clamp±10。
    fn encode_typed_buffs(
        map: &std::collections::HashMap<crate::models::buff::BuffKey, crate::models::buff::BuffEntry>,
        slice: &mut [f64],
    ) {
        use crate::models::buff::{BuffKey, BuffPolarity, BuffType};
        const TYPES: [BuffType; 11] = [
            BuffType::Attack,
            BuffType::MagicAttack,
            BuffType::Defense,
            BuffType::MagicDefense,
            BuffType::Speed,
            BuffType::Power,
            BuffType::Vampirism,
            BuffType::CostReduction,
            BuffType::CostIncrease,
            BuffType::HitCount,
            BuffType::HitCountDouble,
        ];
        for (i, bt) in TYPES.iter().enumerate() {
            let net: i32 = map
                .iter()
                .filter_map(|(k, v)| match k {
                    BuffKey::Typed { buff_type, .. } if buff_type == bt => {
                        Some(v.stacks * if v.polarity == BuffPolarity::Negative { -1 } else { 1 })
                    }
                    _ => None,
                })
                .sum();
            let maxn: i32 = if i < 6 { 6 } else { 10 };
            slice[i] = (net.clamp(-maxn, maxn) as f64) / maxn as f64;
        }
    }

    /// Positive 族 11 项原始层数（按 [map] 表，/10，clamp 1.0）。
    fn encode_positive_buffs(
        map: &std::collections::HashMap<crate::models::buff::BuffKey, crate::models::buff::BuffEntry>,
        slice: &mut [f64],
    ) {
        use crate::models::buff::{BuffKey, PositiveBuffType};
        const TYPES: [PositiveBuffType; 11] = [
            PositiveBuffType::AttackUp,
            PositiveBuffType::MagicAttackUp,
            PositiveBuffType::DefenseUp,
            PositiveBuffType::MagicDefenseUp,
            PositiveBuffType::SpeedUp,
            PositiveBuffType::PowerUp,
            PositiveBuffType::PowerUpPercent,
            PositiveBuffType::Vampirism,
            PositiveBuffType::CostDown,
            PositiveBuffType::HitCountUp,
            PositiveBuffType::HitCountDouble,
        ];
        for (i, bt) in TYPES.iter().enumerate() {
            let sum: i32 = map
                .iter()
                .filter_map(|(k, v)| match k {
                    BuffKey::Positive { positive_type, .. } if positive_type == bt => Some(v.stacks),
                    _ => None,
                })
                .sum();
            slice[i] = (sum.max(0) as f64 / 10.0).min(1.0);
        }
    }

    /// Negative 族 13 项原始层数（按 [map] 表，/10，clamp 1.0）。
    fn encode_negative_buffs(
        map: &std::collections::HashMap<crate::models::buff::BuffKey, crate::models::buff::BuffEntry>,
        slice: &mut [f64],
    ) {
        use crate::models::buff::{BuffKey, NegativeBuffType};
        const TYPES: [NegativeBuffType; 13] = [
            NegativeBuffType::AttackDown,
            NegativeBuffType::MagicAttackDown,
            NegativeBuffType::DefenseDown,
            NegativeBuffType::MagicDefenseDown,
            NegativeBuffType::SpeedDown,
            NegativeBuffType::PowerDown,
            NegativeBuffType::CostUp,
            NegativeBuffType::HitCountDown,
            NegativeBuffType::Poison,
            NegativeBuffType::Burn,
            NegativeBuffType::Freeze,
            NegativeBuffType::Parasite,
            NegativeBuffType::Stun,
        ];
        for (i, bt) in TYPES.iter().enumerate() {
            let sum: i32 = map
                .iter()
                .filter_map(|(k, v)| match k {
                    BuffKey::Negative { negative_type, .. } if negative_type == bt => Some(v.stacks),
                    _ => None,
                })
                .sum();
            slice[i] = (sum.max(0) as f64 / 10.0).min(1.0);
        }
    }

    /// permanent 两表三族（35 维，ADR-139 v1.3）：引擎战力 = buffs +
    /// permanent_buffs + permanent_debuffs 三表联算，永久类换下不消失。
    /// **严格分表语义**（审查项 7）：Typed 净 = permanent_buffs.Typed −
    /// permanent_debuffs.Typed（表定符号）；Positive 族**只**计 permanent_buffs
    /// 的 Positive 键；Negative 族**只**计 permanent_debuffs 的 Negative 键——
    /// 键与表错置的异常条目不入向量（登记债，告警见 §七）。
    /// 归一与 buffs 三族同款（能力等级 ±6，余 ±10，族层数 /10）。
    fn encode_permanent_families(pet: &PetBattleState, slice: &mut [f64]) {
        use crate::models::buff::{BuffKey, BuffType, PositiveBuffType, NegativeBuffType};
        const TYPED: [BuffType; 11] = [
            BuffType::Attack,
            BuffType::MagicAttack,
            BuffType::Defense,
            BuffType::MagicDefense,
            BuffType::Speed,
            BuffType::Power,
            BuffType::Vampirism,
            BuffType::CostReduction,
            BuffType::CostIncrease,
            BuffType::HitCount,
            BuffType::HitCountDouble,
        ];
        const POS: [PositiveBuffType; 11] = [
            PositiveBuffType::AttackUp,
            PositiveBuffType::MagicAttackUp,
            PositiveBuffType::DefenseUp,
            PositiveBuffType::MagicDefenseUp,
            PositiveBuffType::SpeedUp,
            PositiveBuffType::PowerUp,
            PositiveBuffType::PowerUpPercent,
            PositiveBuffType::Vampirism,
            PositiveBuffType::CostDown,
            PositiveBuffType::HitCountUp,
            PositiveBuffType::HitCountDouble,
        ];
        const NEG: [NegativeBuffType; 13] = [
            NegativeBuffType::AttackDown,
            NegativeBuffType::MagicAttackDown,
            NegativeBuffType::DefenseDown,
            NegativeBuffType::MagicDefenseDown,
            NegativeBuffType::SpeedDown,
            NegativeBuffType::PowerDown,
            NegativeBuffType::CostUp,
            NegativeBuffType::HitCountDown,
            NegativeBuffType::Poison,
            NegativeBuffType::Burn,
            NegativeBuffType::Freeze,
            NegativeBuffType::Parasite,
            NegativeBuffType::Stun,
        ];
        let typed_sum =
            |m: &std::collections::HashMap<crate::models::buff::BuffKey, crate::models::buff::BuffEntry>,
             bt: &BuffType|
             -> i32 {
                m.iter()
                    .filter_map(|(k, v)| match k {
                        BuffKey::Typed { buff_type, .. } if buff_type == bt => Some(v.stacks),
                        _ => None,
                    })
                    .sum()
            };
        for (i, bt) in TYPED.iter().enumerate() {
            // 表定符号：permanent_buffs 计正、permanent_debuffs 计负
            let net: i32 = typed_sum(&pet.permanent_buffs, bt) - typed_sum(&pet.permanent_debuffs, bt);
            let maxn: i32 = if i < 6 { 6 } else { 10 };
            slice[i] = (net.clamp(-maxn, maxn) as f64) / maxn as f64;
        }
        for (i, bt) in POS.iter().enumerate() {
            // 严格分表：Positive 族只计 permanent_buffs
            let sum: i32 = pet
                .permanent_buffs
                .iter()
                .filter_map(|(k, v)| match k {
                    BuffKey::Positive { positive_type, .. } if positive_type == bt => Some(v.stacks),
                    _ => None,
                })
                .sum();
            slice[11 + i] = (sum.max(0) as f64 / 10.0).min(1.0);
        }
        for (i, bt) in NEG.iter().enumerate() {
            // 严格分表：Negative 族只计 permanent_debuffs
            let sum: i32 = pet
                .permanent_debuffs
                .iter()
                .filter_map(|(k, v)| match k {
                    BuffKey::Negative { negative_type, .. } if negative_type == bt => Some(v.stacks),
                    _ => None,
                })
                .sum();
            slice[22 + i] = (sum.max(0) as f64 / 10.0).min(1.0);
        }
    }

    /// 特性身份 embedding（16 维，ADR-139 §四.6）。
    ///
    /// 默认确定性哈希占位：特性名 FNV-1a 64 位哈希 → xorshift64 播种 16 个
    /// [-1,1] 值——同名恒同向量、异名不相关，**仅身份可分、无语义相似度**
    /// （L1-019 临时债，收敛路径 = 预训练 trait embedding 表注入）。
    /// 空名/无特性 = 全零。纯 u64 算术，跨平台确定。
    fn trait_embedding(trait_name: Option<&str>) -> [f64; Self::TRAIT_EMBED_DIM] {
        let Some(name) = trait_name else {
            return [0.0; Self::TRAIT_EMBED_DIM];
        };
        if name.is_empty() {
            return [0.0; Self::TRAIT_EMBED_DIM];
        }
        let mut h: u64 = 0xcbf2_9ce4_8422_2325;
        for b in name.as_bytes() {
            h ^= *b as u64;
            h = h.wrapping_mul(0x0000_0100_0000_01b3);
        }
        let mut state = if h == 0 { 0x9e37_79b9_7f4a_7c15 } else { h };
        let mut embed = [0.0f64; Self::TRAIT_EMBED_DIM];
        for v in embed.iter_mut() {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            *v = ((state >> 11) as f64 / (1u64 << 53) as f64) * 2.0 - 1.0;
        }
        embed
    }

    /// v5 冻结在场精灵编码（100 维，逐位不改）。
    ///
    /// 布局：species_embed(16) + hp_ratio(1) + energy_norm(1) + status(6)
    ///       + stage_buffs(6) + charging(1) + skill_cds(4) + swift_ready(1)
    ///       + per_skill[4×16=64]
    fn encode_pet_v5(pet: &PetBattleState, slice: &mut [f64], provider: Option<&EmbeddingProvider>) {
        let mut off = 0;

        // species_embed(16): 预训练表优先(键 pet:{form_uid}),否则类型占位
        // (18 属性 → 16 维 PCA 投影,v4a 口径)
        let embed = provider
            .and_then(|p| p.species_for(&pet.spec))
            .unwrap_or_else(|| {
                Self::type_based_embedding(
                    pet.spec.types.first().map(|s| s.as_str()).unwrap_or("normal"),
                    pet.spec.types.get(1).map(|s| s.as_str()),
                )
            });
        let end = off + Self::SPECIES_EMBED_DIM;
        slice[off..end].copy_from_slice(&embed);
        off = end;

        // hp_ratio(1)
        if pet.max_hp > 0 {
            slice[off] = pet.current_hp as f64 / pet.max_hp as f64;
        }
        off += 1;

        // energy_norm(1): 按个体能量上限归一到 [0,1]（审计 P1：此前 ÷100 与
        // cap=10 脱钩，特征值域被压到 ≤0.1）
        slice[off] = if pet.energy_cap > 0 {
            (pet.energy as f64 / pet.energy_cap as f64).min(1.0)
        } else {
            0.0
        };
        off += 1;

        // status(6): one-hot 编码 6 种状态
        // 顺序: poison, burn, freeze, parasite, stun, paralysis
        for status in &pet.status_effects {
            let idx = match status.r#type {
                StatusType::Poison => 0,
                StatusType::Burn => 1,
                StatusType::Freeze => 2,
                StatusType::Parasite => 3,
                StatusType::Stun => 4,
                StatusType::Paralysis => 5,
            };
            if idx < Self::STATUS_TYPES {
                slice[off + idx] = 1.0;
            }
        }
        off += Self::STATUS_TYPES;

        // stage_buffs(6): 能力升降阶段
        // 顺序: attack, magic_attack, defense, magic_defense, speed, power
        // 归一化到 [-1, 1] (洛克王国中阶段范围为 -6 到 +6)
        // 2026-09-24 修复死零位:数据源 pet.buffs 的 BuffKey::Typed 净层数
        // (Negative 极性计负),此前 TODO 占位恒 0
        use crate::models::buff::{BuffKey, BuffPolarity, BuffType};
        const STAGE_TYPES: [BuffType; 6] = [
            BuffType::Attack,
            BuffType::MagicAttack,
            BuffType::Defense,
            BuffType::MagicDefense,
            BuffType::Speed,
            BuffType::Power,
        ];
        for (i, bt) in STAGE_TYPES.iter().enumerate() {
            let net: i32 = pet
                .buffs
                .iter()
                .filter_map(|(k, v)| match k {
                    BuffKey::Typed { buff_type, .. } if buff_type == bt => {
                        Some(v.stacks
                            * if v.polarity == BuffPolarity::Negative {
                                -1
                            } else {
                                1
                            })
                    }
                    _ => None,
                })
                .sum();
            slice[off + i] = (net.clamp(-6, 6) as f64) / 6.0;
        }
        off += Self::STAGE_BUFFS;

        // runtime 槽位快照（审计 P1：per_skill/冷却/迅捷此前读 spec.skills，
        // 与 LegalActionGenerator 的 runtime_skills 索引空间错位——carried
        // 覆写/聚能/特性授予技落错槽或不可见）。布局 = carried(0..n)+聚能(n)+授予技。
        let runtime_slots = pet.runtime_skills_refs();

        // charging(1): 是否在蓄力(修复死零位:数据源 pet.charging_skill_index)
        slice[off] = if pet.charging_skill_index.is_some() {
            1.0
        } else {
            0.0
        };
        off += 1;

        // skill_cds(4): 前 4 个 runtime 槽位的技能冷却（归一化 min(cd,5)/5）。
        // 数据源 pet.skill_cooldowns，**键 = 技能名**（用户 2026-09-25 裁定：
        // 冷却按技能身份记录，不随传动换位漂移）。
        for i in 0..Self::SKILL_SLOTS {
            let cd = runtime_slots
                .get(i)
                .and_then(|s| pet.skill_cooldowns.get(&s.name))
                .copied()
                .unwrap_or(0);
            slice[off + i] = (cd.min(5) as f64) / 5.0;
        }
        off += Self::SKILL_SLOTS;

        // swift_ready(1): 迅捷技能是否就绪(修复死零位:主动换入当回合标记
        // `_activeSwitchEntry` 且携带迅捷技能,对齐 check_swift 技能迅捷分支)
        // 与上一处 swift_ready 共用同一判定（含能耗门槛与三类迅捷来源）。
        let swift_ready = swift_ready_for(pet, &runtime_slots);
        slice[off] = if swift_ready { 1.0 } else { 0.0 };
        off += 1;

        // per_skill[4×16=64]: 4 个技能的 16 维 embedding(预训练表优先,键=技能名)
        // 槽位 = runtime_skills 前 4（与动作索引空间对齐；第 5+ 授予技不进特征，
        // 与 4 槽布局契约一致）
        for (_i, skill) in runtime_slots.iter().enumerate().take(Self::SKILL_SLOTS) {
            let embed = provider
                .and_then(|p| p.skill_for(&skill.name))
                .unwrap_or_else(|| Self::skill_embedding(skill));
            let end = off + Self::SKILL_EMBED_DIM;
            slice[off..end].copy_from_slice(&embed);
            off = end;
        }
    }

    // ── 后备精灵编码（B/D 段） ──

    /// v8 后备精灵编码（891 维 = 99×9，逐只全量，ADR-139 v1.5）。
    ///
    /// **槽位口径：绑定队伍原始 slot 索引 0..8（共 9 槽），不随换人重排**——
    /// 在场槽与占位槽全零；K2/L 段使用同一口径（ADR-139 §四.6，防回合间对齐漂移）。
    /// 上限 9 = 队伍 6 + 机幕方舟「狂欢开始」生成 3（`take_carnival_random_pets`
    /// push 进 pets；3v3 队伍生成物落在 3..5、6v6 落在 6..8，原始索引口径天然覆盖）。
    /// 每槽布局：hp三口径3(max+current+比例) + 能量1 + 属性18 + species_embed16
    ///          + trait_embed16 + 萌化1 + 冻结1 + 眩晕1 + is_random1 + source_idx1
    ///          + permanent三族35 + 个体面板5。
    /// 引擎事实（ADR-139 §四.5，核实自 clear_trait_buffs/clear_default_buffs/
    /// clear_switch_clearable_statuses）：buffs 与其余状态换下清除——保留的只有
    /// 冻结/眩晕（状态容器）、萌化（独立字段）、permanent 两表、skill_override
    /// 永久字段（技能身份未编码，登记债）。倒下精灵照常编码（剩余血量 0 即信号）。
    fn encode_backup_v8(
        side: &BattleSide,
        slice: &mut [f64],
        provider: Option<&EmbeddingProvider>,
    ) {
        for (slot, pet) in side.pets.iter().enumerate().take(Self::TEAM_SLOTS) {
            if slot == side.current_idx || pet.is_placeholder {
                continue; // 原始槽位保留全零
            }
            let off = slot * Self::BACKUP_PET_DIM;
            let s = &mut slice[off..off + Self::BACKUP_PET_DIM];
            s[0] = (pet.max_hp.max(0) as f64 / Self::HP_NORM).min(1.0);
            s[1] = (pet.current_hp.max(0) as f64 / Self::HP_NORM).min(1.0);
            s[2] = if pet.max_hp > 0 {
                pet.current_hp.max(0) as f64 / pet.max_hp as f64
            } else {
                0.0
            };
            s[3] = if pet.energy_cap > 0 {
                (pet.energy as f64 / pet.energy_cap as f64).min(1.0)
            } else {
                0.0
            };
            for t in &pet.spec.types {
                if let Some(i) = Self::type_to_index(t) {
                    s[4 + i] = 1.0;
                }
            }
            // species_embed：与在场段共用同一预训练表/占位（审查阻塞项 1：后备
            // 必须可还原「哪一只」；共享表 ⇒ 参数量零增加）
            let embed = provider
                .and_then(|p| p.species_for(&pet.spec))
                .unwrap_or_else(|| {
                    Self::type_based_embedding(
                        pet.spec.types.first().map(|x| x.as_str()).unwrap_or("normal"),
                        pet.spec.types.get(1).map(|x| x.as_str()),
                    )
                });
            s[22..38].copy_from_slice(&embed);
            s[38..54].copy_from_slice(&Self::trait_embedding(pet.spec.trait_name.as_deref()));
            s[54] = (pet.moe_stacks as f64 / 10.0).clamp(0.0, 1.0);
            let stacks_of = |t: StatusType| -> f64 {
                let n: i32 = pet
                    .status_effects
                    .iter()
                    .filter(|e| e.r#type == t)
                    .map(|e| e.stacks)
                    .sum();
                (n as f64 / 10.0).clamp(0.0, 1.0)
            };
            s[55] = stacks_of(StatusType::Freeze);
            s[56] = stacks_of(StatusType::Stun);
            s[57] = if pet.is_random_pet { 1.0 } else { 0.0 };
            // source_idx(1)：「狂欢开始」持有者槽位 /8（非生成物恒 0）
            s[58] = pet
                .random_pet_source_idx
                .map(|i| (i.min(8) as f64) / 8.0)
                .unwrap_or(0.0);
            Self::encode_permanent_families(pet, &mut s[59..94]);
            // 个体面板(5)：物攻/魔攻/物防/魔防/速度（spec.stats，/1000 clamp）
            const PANEL_NORM: f64 = 1000.0;
            let panel = [
                pet.spec.stats.attack,
                pet.spec.stats.magic_attack,
                pet.spec.stats.defense,
                pet.spec.stats.magic_defense,
                pet.spec.stats.speed,
            ];
            for (i, v) in panel.iter().enumerate() {
                s[94 + i] = ((*v).max(0) as f64 / PANEL_NORM).min(1.0);
            }
        }
    }

    /// M 段：敌方已观测位图（80 = 在场 8 + 后备 9 槽×8；每单元 8 位语义见
    /// [Self::REVEAL_BITS]）。全知口径（主办方/观战位）= 全 1；观测口径
    /// 传入位图。观测滤镜负责按位替换敌方未观测配置位（ADR-139 §五），本函数
    /// 只写标记位——真值与信念估计在网络里借此可区分。
    fn encode_reveal_bitmap(slice: &mut [f64], reveal: Option<&[u8]>) {
        let n = Self::REVEAL_BITS * (1 + Self::TEAM_SLOTS);
        match reveal {
            Some(bits) if bits.len() >= n => {
                for (i, &b) in bits[..n].iter().enumerate() {
                    slice[i] = if b != 0 { 1.0 } else { 0.0 };
                }
            }
            _ => {
                for v in slice[..n].iter_mut() {
                    *v = 1.0;
                }
            }
        }
    }

    /// v5 冻结后备精灵编码（21 维，逐位不改）。
    ///
    /// 布局：alive_count(1) + total_hp(1) + total_energy(1) + type_dist(18)
    fn encode_backup_v5(side: &BattleSide, slice: &mut [f64]) {
        let mut off = 0;
        let mut alive = 0i32;
        let mut total_hp_ratio = 0.0;
        let mut total_energy_ratio = 0.0;
        let mut type_counts = [0i32; Self::TYPE_COUNT];

        for pet in &side.pets {
            // 占位槽（is_placeholder）尚未确定精灵，不参与后备特征统计，
            // 否则会把「未确定精灵」误算进 alive_count / 属性分布。
            if pet.current_hp > 0 && !pet.is_placeholder {
                alive += 1;
                if pet.max_hp > 0 {
                    total_hp_ratio += pet.current_hp as f64 / pet.max_hp as f64;
                }
                total_energy_ratio += if pet.energy_cap > 0 {
                    (pet.energy as f64 / pet.energy_cap as f64).min(1.0)
                } else {
                    0.0
                };

                // 统计属性分布
                if let Some(t1) = pet.spec.types.first().map(|s| s.as_str()) {
                    if let Some(t) = Self::type_to_index(t1) {
                        type_counts[t] += 1;
                    }
                }
                if let Some(t2) = pet.spec.types.get(1).map(|s| s.as_str()) {
                    if let Some(t) = Self::type_to_index(t2) {
                        type_counts[t] += 1;
                    }
                }
            }
        }

        // alive_count(1)
        slice[off] = alive as f64 / 6.0; // 归一化到 [0,1]
        off += 1;

        // total_hp(1)
        slice[off] = total_hp_ratio / 6.0;
        off += 1;

        // total_energy(1)
        slice[off] = total_energy_ratio / 6.0;
        off += 1;

        // type_dist(18)
        let total = type_counts.iter().sum::<i32>().max(1);
        for (i, &count) in type_counts.iter().enumerate() {
            slice[off + i] = count as f64 / total as f64;
        }
    }

    // ── 全局编码（E 段，6 维） ──

    fn encode_global(state: &BattleState, slice: &mut [f64]) {
        // weather(5): one-hot
        // 顺序: none, snow, sandstorm, rain, thunder
        let weather_idx = match state.weather {
            Weather::None => 0,
            Weather::Snow => 1,
            Weather::Sandstorm => 2,
            Weather::Rain => 3,
            Weather::Thunder => 4,
            // 霞光梦境（S5/ADR-202 B3）：无专属槽位，编码为全零（下方守卫丢弃）。
            // 训练特征 v8-2790 已冻结（ADR-139），扩槽属 schema v9 范畴
            // （登记 DBT-DATA-057 收敛清单），本批不动特征数。
            Weather::Dreamland => 5,
        };
        if weather_idx < Self::WEATHER_TYPES {
            slice[weather_idx] = 1.0;
        }

        // turn_norm(1): 归一化到 [0,1]（/50，超 50 回合截断——归一常数总表见
        // ADR-139 §四.13）
        //
        // ⚠️ 口径与规则上限**不同源**（2026-11-09 实测登记、2026-11-10 分模式定案）：
        // 规则上限已分模式（2026-12-23 新赛季：排位 40 / 好友 100；旧赛季排位 50），
        // 本维历史归一化仍除以 50（保 v8/v9 特征逐位兼容），对排位 40 上限 ≈0.8、
        // 对好友/未知模式 turn>50 全部饱和为 1.0（100 回合局后半段失去区分度）。
        // 不在本批改：改分母会让 v8/v9 前 3008 维与已训练模型**逐位不一致**
        // （D2 的契约是前 3008 维逐位相同）。收敛路径 = schema v10（或 v9 训练
        // 后单独评估），届时按 `GameTurnMode::max_turns()` 分模式归一，
        // 登记 DBT-ML-014 ⑤ / DBT-ENGINE-040。
        slice[5] = (state.turn as f64 / 50.0).min(1.0);
    }

    // ── 印记与奉献编码（G 段，每方 22 维） ──

    fn encode_marks(side: &BattleSide, slice: &mut [f64]) {
        let mut off = 0;

        // devotions(5): 5 种奉献类型的层数（归一化）
        // ADR-389：顺序固定 doze, power, cocoon, bind, combo（维度数不变；
        // 旧 FlyCut/Swarm 别名由 devotion_stacks 合并计入，模型输入语义与游戏显示对齐）。
        for (i, key) in DevotionType::CANONICAL.iter().enumerate() {
            let count = side.devotion_stacks(*key);
            slice[off + i] = (count as f64 / 10.0).min(1.0); // 归一化 + clamp
        }
        off += Self::DEVOTION_TYPES;

        // pos_mark_type(9): 9 种正面印记 one-hot
        let pos_types = [
            MarkType::Wet,
            MarkType::Dragon,
            MarkType::Charge,
            MarkType::Wind,
            MarkType::Electric,
            MarkType::Photo,
            MarkType::Attack,
            MarkType::Sprout,
            MarkType::Spirit,
        ];
        if let Some(ref mark) = side.pos_mark {
            for (i, mt) in pos_types.iter().enumerate() {
                if &mark.r#type == mt {
                    slice[off + i] = 1.0;
                }
            }
        }
        off += Self::POS_MARK_TYPES;

        // neg_mark_type(6): 6 种负面印记 one-hot
        let neg_types = [
            MarkType::Slow,
            MarkType::Meteor,
            MarkType::Poison,
            MarkType::Thorn,
            MarkType::ElectricInduction,
            MarkType::DarkSurge,
        ];
        if let Some(ref mark) = side.neg_mark {
            for (i, mt) in neg_types.iter().enumerate() {
                if &mark.r#type == mt {
                    slice[off + i] = 1.0;
                }
            }
        }
        off += Self::NEG_MARK_TYPES;

        // pos_stacks(1): 正面印记层数（归一化 + clamp）
        if let Some(ref mark) = side.pos_mark {
            slice[off] = (mark.stacks as f64 / 10.0).min(1.0);
        }
        off += 1;

        // neg_stacks(1): 负面印记层数（归一化 + clamp）
        if let Some(ref mark) = side.neg_mark {
            slice[off] = (mark.stacks as f64 / 10.0).min(1.0);
        }
    }

    // ── 共鸣魔法编码（H 段，每方 6 维） ──

    fn encode_resonance(side: &BattleSide, slice: &mut [f64]) {
        // [0]: has(1)
        slice[0] = if side.has_resonance_magic() { 1.0 } else { 0.0 };
        // [1]: uses_left(1) 归一化
        slice[1] = (side.resonance_uses_left as f64) / 3.0;
        // [2]: cooldown(1) 归一化
        slice[2] = (side.resonance_cooldown as f64) / 5.0;
        // [3-5]: type_one_hot(3) — 愿力强化/进化之力/光合治愈
        // 审计 P1 修复（原 TODO 全 0）：从 team_spec.resonance_magic 读取实际类型，
        // AI 对「对方带哪种共鸣」不再全盲（v5 特征契约）。
        match side.team_spec.resonance_magic.as_deref() {
            Some("愿力强化") => slice[3] = 1.0,
            Some("进化之力") => slice[4] = 1.0,
            Some("光合治愈") => slice[5] = 1.0,
            _ => {}
        }
    }

    // ── I 段：上回合动作历史 (6 dim) ──

    /// 编码上回合动作历史。
    ///
    /// 布局：my_attack(1) + my_status(1) + my_first(1)
    ///       + opp_attack(1) + opp_status(1) + opp_first(1)
    fn encode_turn_history(state: &BattleState, side_idx: usize, slice: &mut [f64]) {
        let opp_idx = if side_idx == 0 { 1 } else { 0 };

        // 审计 P1 修复（原 TODO 全 0）：引擎已维护 last_turn_* 快照
        //（回合末轮转），编码双方上回合攻/状态技能使用与先手方（v5 特征契约）。
        // [0] 己方上回合用过攻击技能
        slice[0] = if state.last_turn_used_attack_skill.contains(&side_idx) { 1.0 } else { 0.0 };
        // [1] 己方上回合用过状态技能
        slice[1] = if state.last_turn_used_status_skill.contains(&side_idx) { 1.0 } else { 0.0 };
        // [2] 己方上回合先手
        slice[2] = if state.last_turn_skill_first_idx == Some(side_idx) { 1.0 } else { 0.0 };
        // [3] 对方上回合用过攻击技能
        slice[3] = if state.last_turn_used_attack_skill.contains(&opp_idx) { 1.0 } else { 0.0 };
        // [4] 对方上回合用过状态技能
        slice[4] = if state.last_turn_used_status_skill.contains(&opp_idx) { 1.0 } else { 0.0 };
        // [5] 对方上回合先手
        slice[5] = if state.last_turn_skill_first_idx == Some(opp_idx) { 1.0 } else { 0.0 };
    }

    // ── J 段：击杀威胁 (2 dim) ──

    /// 编码击杀威胁。
    ///
    /// 布局：my_threat(1) + opp_threat(1)
    /// - my_threat：对方最佳攻击技能对我方当前精灵的克制倍率 × 能量可用性
    /// - opp_threat：己方最佳攻击技能对对方当前精灵的克制倍率 × 能量可用性
    fn encode_kill_threat(state: &BattleState, side_idx: usize, slice: &mut [f64]) {
        // 2026-09-24 修复死零位(此前 TODO 全 0):
        // my_threat = 对方最佳可用攻击技能对我的克制倍率/2 × 能量可用性
        // opp_threat = 己方最佳可用攻击技能对对方的克制倍率/2 × 能量可用性
        // (倍率/2 归一到 [0,1];能量不足的技能计 0)
        slice[0] = Self::threat_onto(state, 1 - side_idx, side_idx);
        slice[1] = Self::threat_onto(state, side_idx, 1 - side_idx);
    }

    /// [attacker] 对 [defender] 当前精灵的最大可用克制威胁(归一 [0,1])。
    fn threat_onto(state: &BattleState, attacker: usize, defender: usize) -> f64 {
        let (Some(a_side), Some(d_side)) = (state.sides.get(attacker), state.sides.get(defender))
        else {
            return 0.0;
        };
        if a_side.pets.is_empty() || d_side.pets.is_empty() {
            return 0.0;
        }
        let a = a_side.current_pet();
        let d = d_side.current_pet();
        let def_types: Vec<damage_core::ElementType> = d
            .spec
            .types
            .iter()
            .filter_map(|t| damage_core::ElementType::from_name(t))
            .collect();
        if def_types.is_empty() {
            return 0.0;
        }
        let chart = damage_core::type_chart::full_type_chart();
        let mut best = 0.0f64;
        for skill in a.runtime_skills_refs() {
            if skill.power <= 0 || skill.is_status() {
                continue;
            }
            if a.energy < skill.energy_cost {
                continue; // 能量可用性:不足即 0
            }
            let Some(at) = damage_core::ElementType::from_name(&skill.r#type) else {
                continue;
            };
            let v = chart.multiplier_against(at, &def_types) * 0.5;
            if v > best {
                best = v;
            }
        }
        best
    }

    // ── K 段：击杀竞赛（v6,14 dim,ADR-070 AD-2） ──

    /// K 段布局（14 dim,全部经引擎 `calculate_skill_damage` 结算,与 MCTS 击杀
    /// 启发式同口径——含克制/STAB/等级/威力,条件被动通道为 0）：
    /// - `[0..4]`  我方在场 4 技能对敌在场的单发伤害比（能量折扣后）
    /// - `[4..8]`  敌方在场 4 技能对我在场的单发伤害比
    /// - `[8]`     我方 hit-to-kill（/8 归一,杀不动 = 1.0）
    /// - `[9]`     敌方 hit-to-kill
    /// - `[10]`    击杀竞赛差（敌_htk_norm − 我_htk_norm，即原始回合差/8，±1）;正 = 我先杀
    /// - `[11]`    我方后备对此敌最优 htk（换人价值）
    /// - `[12]`    敌方后备对我最优 htk
    /// - `[13]`    后备击杀竞赛差
    fn encode_kill_race(state: &BattleState, side_idx: usize, slice: &mut [f64]) {
        let s = Self::kill_race_snapshot(state, side_idx);
        slice[0..4].copy_from_slice(&s.my_per_skill_damage_ratio);
        slice[4..8].copy_from_slice(&s.enemy_per_skill_damage_ratio);
        let my_htk = KillRaceSide::norm(s.my_hit_to_kill_turns);
        let opp_htk = KillRaceSide::norm(s.enemy_hit_to_kill_turns);
        slice[8] = my_htk;
        slice[9] = opp_htk;
        slice[10] = opp_htk - my_htk;
        slice[11] = KillRaceSide::norm(s.my_backup_best_hit_to_kill_turns);
        slice[12] = KillRaceSide::norm(s.enemy_backup_best_hit_to_kill_turns);
        slice[13] = slice[12] - slice[11];
    }

    /// K/K2/L 段共用的只读伤害引擎（ADR-224 P2）。
    ///
    /// `BattleEngine::new` 每次构建 2×TraitRegistry + 1×SkillEffectRegistry
    /// （上百个 Box 装箱 +中文名哈希），此前每次 encode 三段各建一个引擎
    /// = ~600µs 固定地板（与状态内容无关，encode_profile 实测）。thread_local
    /// 复用后每线程仅首次构建。
    ///
    /// 等价性护栏：这些段对引擎只做 `calculate_skill_damage(&self)` 纯计算
    /// （条件加成恒 0、无状态副作用），由 `tests/state_encoder_golden.rs`
    /// 位级断言守护；若引擎伤害计算引入内部可变状态，此处会被 golden 打回。
    thread_local! {
        static DAMAGE_ENGINE: BattleEngine = BattleEngine::new(None, None, chart_type_resolver);
    }

    /// K 段快照构建（公共：编码器 K 段与 LLM 深度档事实层同源消费，L1-016）。
    pub fn kill_race_snapshot(state: &BattleState, side_idx: usize) -> KillRaceSnapshot {
        Self::DAMAGE_ENGINE.with(|engine| {
            let my = Self::kill_race_side(state, side_idx, engine);
            let opp = Self::kill_race_side(state, 1 - side_idx, engine);
            KillRaceSnapshot {
                my_per_skill_damage_ratio: my.per_skill,
                enemy_per_skill_damage_ratio: opp.per_skill,
                my_hit_to_kill_turns: my.hit_to_kill_turns,
                enemy_hit_to_kill_turns: opp.hit_to_kill_turns,
                my_backup_best_hit_to_kill_turns: Self::backup_best_htk_turns(state, side_idx, engine),
                enemy_backup_best_hit_to_kill_turns: Self::backup_best_htk_turns(
                    state,
                    1 - side_idx,
                    engine,
                ),
            }
        })
    }

    /// K/K2/L 段共用的「按精灵身份（含后备）」伤害估算。
    ///
    /// 旧实现用零条件加成 / 零固定威力调用 `calculate_skill_damage`（登记债）：小模型
    /// 完全看不见特性累积层数（超级电池 +40%/层）、技能永久覆写（落雷每次入场 +40）、
    /// 迸发固定威力（电弧入场 +40）与特性条件面板。本函数在**不改 3008 维布局**的前提下
    /// 把这些修正接入 K/K2/L：
    /// - 在场精灵走引擎 hooks（含骰子/复合特性）；后备精灵按自身特性名查 `TraitRegistry`
    ///   条件加成（不读错当前出战宠）；
    /// - 威力通道补 `skill_power_delta` / `persistent_power_bonuses` / 下次攻击字段 /
    ///   特性固定威力 / 条件固定威力 / 迸发固定威力（入场窗口判据与 `burst_active_for` 同源）；
    /// - 未纳入（仍登记债）：`buff_power_flat_delta` / `buff_power_percent_delta` / 印记威力
    ///   （黄金基线 fixture 含 PowerUp buff，纳入会改变既有特征值）。
    #[allow(clippy::too_many_arguments)]
    fn encoded_skill_damage(
        state: &BattleState,
        engine: &BattleEngine,
        attacker_side: usize,
        defender_side: usize,
        attacker: &PetBattleState,
        defender: &PetBattleState,
        skill: &BattleSkillSpec,
        attacker_is_current: bool,
        defender_is_current: bool,
    ) -> i32 {
        use crate::abilities::trait_registry_singleton;
        let cond = |side_idx: usize, stat: &str| -> f64 {
            if side_idx == attacker_side {
                if attacker_is_current {
                    engine
                        .ability_hooks
                        .get_conditional_stat_bonus(state, attacker_side, stat)
                } else {
                    trait_registry_singleton().conditional_stat_bonus_for(
                        attacker.spec.trait_name.as_deref(),
                        attacker,
                        stat,
                    )
                }
            } else if defender_is_current {
                engine
                    .ability_hooks
                    .get_conditional_stat_bonus(state, defender_side, stat)
            } else {
                trait_registry_singleton().conditional_stat_bonus_for(
                    defender.spec.trait_name.as_deref(),
                    defender,
                    stat,
                )
            }
        };
        let mut power_percent = if attacker_is_current {
            engine
                .ability_hooks
                .get_power_percent_delta(state, attacker_side, skill)
        } else {
            0.0
        };
        power_percent += attacker.buff_power_percent_delta(skill);
        if let Some(m) = attacker.next_attack_power_multiplier {
            if m > 0.0 {
                power_percent += m - 1.0;
            }
        }
        let trait_power = if attacker_is_current {
            engine
                .ability_hooks
                .get_power_modifier(state, attacker_side, skill)
        } else {
            0.0
        };
        let mut fixed = attacker.skill_power_delta(skill) + attacker.power_flat_delta(skill);
        if let Some(b) = attacker.next_attack_power_flat_bonus {
            fixed += b;
        }
        if attacker_is_current {
            fixed += engine
                .ability_hooks
                .get_fixed_power_modifier(state, attacker_side, skill);
        }
        if let Some(effect) = engine.skill_effect_registry.resolve(&skill.name) {
            if attacker_is_current && !effect.is_choice_skill() {
                fixed += effect.get_conditional_fixed_power_bonus(state, attacker_side, skill);
            }
            let burst_active = if attacker_is_current {
                crate::engine::skill_phase_resolver::SkillPhaseResolver::burst_active_for(
                    state,
                    engine,
                    attacker_side,
                    skill,
                )
            } else {
                let extend = if attacker.trait_buffs.get("连续负荷").copied() == Some(1) {
                    1
                } else {
                    0
                };
                skill.has_burst
                    && attacker.burst_entry_turn >= 0
                    && state.turn <= attacker.burst_entry_turn + 1 + extend
            };
            if burst_active {
                fixed += effect.get_burst_fixed_power_bonus(state, attacker_side, skill);
            }
        }
        engine.calculate_skill_damage(
            attacker,
            defender,
            skill,
            attacker_side,
            defender_side,
            &cond,
            power_percent + trait_power,
            0.0,
            None,
            1.0,
            fixed,
            attacker.skill_power_multiplier(skill),
            None,
        )
    }

    /// 单侧击杀竞赛量（对**敌方当前在场**精灵结算;[attacker_side] 视角）。
    fn kill_race_side(
        state: &BattleState,
        attacker_side: usize,
        engine: &BattleEngine,
    ) -> KillRaceSide {
        let (Some(a_side), Some(d_side)) =
            (state.sides.get(attacker_side), state.sides.get(1 - attacker_side))
        else {
            return KillRaceSide { per_skill: [0.0; 4], hit_to_kill_turns: None };
        };
        let a = a_side.current_pet();
        let d = d_side.current_pet();
        if d.current_hp <= 0 {
            return KillRaceSide { per_skill: [0.0; 4], hit_to_kill_turns: None };
        }
        let mut per_skill = [0.0f64; 4];
        let mut best_damage = 0.0f64;
        for (i, skill) in a.runtime_skills_refs().iter().take(4).enumerate() {
            if skill.power <= 0 || skill.is_status() || skill.name == "聚能" {
                continue;
            }
            let damage = Self::encoded_skill_damage(
                state,
                engine,
                attacker_side,
                1 - attacker_side,
                a,
                d,
                skill,
                true,
                true,
            );
            if damage <= 0 {
                continue;
            }
            // 能量折扣：能量越不足,可持续输出越低（threat_onto 的"不足即 0"过硬）
            let avail = (a.energy as f64 / skill.energy_cost.max(1) as f64).min(1.0);
            let eff = damage as f64 * avail;
            per_skill[i] = (eff / d.max_hp.max(1) as f64).min(2.0) / 2.0;
            if eff > best_damage {
                best_damage = eff;
            }
        }
        let turns = if best_damage <= 0.0 {
            None // 杀不动（编码为最差档 1.0）
        } else {
            Some((((d.current_hp as f64 / best_damage).ceil() as usize).min(8)) as u32)
        };
        KillRaceSide { per_skill, hit_to_kill_turns: turns }
    }

    /// K2 段：后备逐位 hit-to-kill（v8：18 dim = 我方 9 槽 + 敌方 9 槽，
    /// **队伍原始 slot 索引口径**（含机幕方舟生成槽），与 B/D/L 段统一，
    /// ADR-139 §四.6；原 v7 为 5 槽压缩序——口径断代变更随 v8 版本戳生效）。
    ///
    /// 每槽编码 = 该槽精灵（存活且非当前在场）对**对方当前在场**精灵的 htk
    /// （与 K 段聚合同口径：最佳单发伤 / 敌 current_hp,ceil,/8 归一；
    /// **杀不动 = 1.0；在场槽/占位/已倒下 = 0（未评估，与杀不动可区分）**）。
    /// 相比 K 段聚合值,逐位保留「哪个后备最快」的排序信息（换人决策的直接输入）。
    fn encode_backup_htk_per_slot(state: &BattleState, side_idx: usize, slice: &mut [f64]) {
        Self::DAMAGE_ENGINE.with(|engine| {
            let slots = slice.len() / 2;
            for side in 0..2 {
                let attacker_view = if side == 0 { side_idx } else { 1 - side_idx };
                let defender_view = 1 - attacker_view;
                let (Some(a_side), Some(d_side)) =
                    (state.sides.get(attacker_view), state.sides.get(defender_view))
                else {
                    continue;
                };
                let d = d_side.current_pet();
                for (slot, pet) in a_side.pets.iter().enumerate() {
                    if slot >= slots {
                        break;
                    }
                    let out_idx = side * slots + slot;
                    // 在场槽 / 占位 / 已倒下 → 0（与未评估可区分）
                    if slot == a_side.current_idx
                        || pet.is_placeholder
                        || pet.fainted
                        || d.current_hp <= 0
                    {
                        continue;
                    }
                    let mut best_damage = 0.0f64;
                    for skill in pet.runtime_skills_refs() {
                        if skill.power <= 0 || skill.is_status() || skill.name == "聚能" {
                            continue;
                        }
                        let damage = Self::encoded_skill_damage(
                            state,
                            engine,
                            attacker_view,
                            defender_view,
                            pet,
                            d,
                            skill,
                            false,
                            true,
                        );
                        if damage as f64 > best_damage {
                            best_damage = damage as f64;
                        }
                    }
                    if best_damage > 0.0 {
                        let htk = ((d.current_hp as f64 / best_damage).ceil() as usize).min(8);
                        slice[out_idx] = htk as f64 / 8.0;
                    } else {
                        slice[out_idx] = 1.0;
                    }
                }
            }
        })
    }

    /// 后备最优击杀回合（原始 ceil,cap 8;None = 无后备或全杀不动）。
    fn backup_best_htk_turns(
        state: &BattleState,
        attacker_side: usize,
        engine: &BattleEngine,
    ) -> Option<u32> {
        let (Some(a_side), Some(d_side)) =
            (state.sides.get(attacker_side), state.sides.get(1 - attacker_side))
        else {
            return None;
        };
        let d = d_side.current_pet();
        if d.current_hp <= 0 {
            return None;
        }
        let current = a_side.current_idx;
        let mut best = f64::INFINITY;
        for (slot, pet) in a_side.pets.iter().enumerate() {
            if pet.is_placeholder || pet.fainted {
                continue;
            }
            // 槽位比较排除在场（v1.5 修复：原 spec.id 对齐在同种重复队伍下误判，
            // 与 K2/B/D 的槽位口径统一，ADR-139 v1.5 P2-1）
            if slot == current {
                continue;
            }
            let mut best_damage = 0.0f64;
            for skill in pet.runtime_skills_refs() {
                if skill.power <= 0 || skill.is_status() || skill.name == "聚能" {
                    continue;
                }
                let damage = Self::encoded_skill_damage(
                    state,
                    engine,
                    attacker_side,
                    1 - attacker_side,
                    pet,
                    d,
                    &skill,
                    false,
                    true,
                );
                if damage as f64 > best_damage {
                    best_damage = damage as f64;
                }
            }
            if best_damage > 0.0 {
                let htk = ((d.current_hp as f64 / best_damage).ceil() as usize).min(8);
                best = best.min(htk as f64);
            }
        }
        if best.is_infinite() {
            None
        } else {
            Some(best as u32)
        }
    }

    // ── L 段：覆盖面矩阵（v8 修订,648 dim,ADR-139 v1.2） ──

    /// 覆盖面**双向全矩阵**——我方 9 槽 × 敌方 9 槽 × 4 技能 × 2 攻击方向。
    ///
    /// 布局：`idx = h*324 + a_slot*36 + d_slot*4 + skill_idx`（h=0 我方打敌方、
    /// h=1 敌方打我方；a_slot/d_slot = **队伍原始 slot 索引 0..9**，与 B/D/K2
    /// 同口径，含在场槽与机幕方舟生成槽——不随换人重排，ADR-139 §四.6）。
    /// 每格 = 攻击槽精灵该技能经引擎 `calculate_skill_damage` 的伤害（条件被动
    /// 通道 0，与 K 段同口径——登记债），能量折扣后伤害比 `min(2.0)/2.0` 归一
    /// （**min(2.0) 为防离群截断，高位饱和属设计而非特征失效**）；状态技/聚能/
    /// 无威力/攻击者或目标倒下/占位 = 0。在场×在场对角格与 K 段重复（登记债，
    /// 消融裁剪）。表达「预判换人打克制下一只」「送掉 A 保 B」与后备×后备的
    /// 全量攻防关系。
    fn encode_coverage(state: &BattleState, side_idx: usize, slice: &mut [f64]) {
        Self::DAMAGE_ENGINE.with(|engine| {
            for (h, attacker) in [side_idx, 1 - side_idx].iter().enumerate() {
                let defender = 1 - attacker;
                let (Some(a_side), Some(d_side)) =
                    (state.sides.get(*attacker), state.sides.get(defender))
                else {
                    continue;
                };
                for (a_slot, a_pet) in a_side.pets.iter().enumerate().take(Self::TEAM_SLOTS) {
                    if a_pet.is_placeholder || a_pet.fainted {
                        continue;
                    }
                    for (si, skill) in a_pet
                        .runtime_skills_refs()
                        .iter()
                        .take(Self::SKILL_SLOTS)
                        .enumerate()
                    {
                        if skill.power <= 0 || skill.is_status() || skill.name == "聚能" {
                            continue;
                        }
                        let avail = (a_pet.energy as f64 / skill.energy_cost.max(1) as f64).min(1.0);
                        for (d_slot, target) in
                            d_side.pets.iter().enumerate().take(Self::TEAM_SLOTS)
                        {
                            if target.is_placeholder || target.fainted {
                                continue;
                            }
                            let damage = Self::encoded_skill_damage(
                                state,
                                engine,
                                *attacker,
                                defender,
                                a_pet,
                                target,
                                skill,
                                a_slot == a_side.current_idx,
                                d_slot == d_side.current_idx,
                            );
                            if damage <= 0 {
                                continue;
                            }
                            let eff = damage as f64 * avail;
                            let idx = h * Self::TEAM_SLOTS * Self::TEAM_SLOTS * Self::SKILL_SLOTS
                                + a_slot * (Self::TEAM_SLOTS * Self::SKILL_SLOTS)
                                + d_slot * Self::SKILL_SLOTS
                                + si;
                            slice[idx] = (eff / target.max_hp.max(1) as f64).min(2.0) / 2.0;
                        }
                    }
                }
            }
        })
    }

    // ── 辅助函数 ──

    /// 基于属性的 16 维 embedding。
    ///
    /// MVP 实现：18 属性 → 16 维 PCA 投影（固定矩阵）。
    /// 后续可替换为预训练的 species embedding。
    fn type_based_embedding(type1: &str, type2: Option<&str>) -> [f64; 16] {
        // 18 属性 → 16 维投影矩阵（固定，PCA 初始化）
        // 每行对应一个属性，按 ElementType::all() 顺序
        const PROJECTION: [[f64; 16]; 18] = [
            // Normal
            [0.12, -0.08, 0.05, 0.03, -0.02, 0.01, 0.00, -0.01, 0.04, -0.03, 0.02, 0.01, -0.01, 0.00, 0.02, -0.01],
            // Grass
            [0.08, 0.15, -0.03, 0.02, 0.01, -0.04, 0.03, 0.00, -0.02, 0.05, -0.01, 0.02, 0.00, -0.03, 0.01, 0.00],
            // Fire
            [-0.05, 0.12, 0.08, -0.02, 0.03, 0.01, -0.01, 0.02, 0.00, -0.04, 0.03, -0.01, 0.02, 0.01, -0.02, 0.00],
            // Water
            [0.03, -0.02, 0.14, 0.06, -0.01, 0.02, 0.00, -0.03, 0.01, 0.00, -0.02, 0.04, -0.01, 0.02, 0.00, -0.01],
            // Light
            [-0.01, 0.03, -0.02, 0.11, 0.07, -0.01, 0.02, 0.00, -0.03, 0.01, 0.00, -0.02, 0.03, -0.01, 0.01, 0.00],
            // Ground
            [0.06, -0.03, 0.01, -0.02, 0.13, 0.05, -0.01, 0.02, 0.00, -0.03, 0.01, 0.00, -0.02, 0.03, -0.01, 0.01],
            // Ice
            [-0.03, 0.01, -0.04, 0.02, -0.01, 0.12, 0.06, -0.01, 0.02, 0.00, -0.03, 0.01, 0.00, -0.02, 0.03, -0.01],
            // Dragon
            [0.02, -0.01, 0.03, -0.04, 0.01, -0.02, 0.15, 0.04, -0.01, 0.02, 0.00, -0.03, 0.01, 0.00, -0.02, 0.02],
            // Electric
            [-0.02, 0.04, -0.01, 0.03, -0.03, 0.01, -0.02, 0.14, 0.05, -0.01, 0.02, 0.00, -0.03, 0.01, 0.00, -0.02],
            // Poison
            [0.01, -0.02, 0.02, -0.03, 0.04, -0.02, 0.01, -0.01, 0.13, 0.06, -0.01, 0.02, 0.00, -0.03, 0.01, 0.00],
            // Bug
            [-0.01, 0.02, -0.02, 0.01, -0.03, 0.02, -0.01, 0.02, -0.01, 0.12, 0.07, -0.01, 0.02, 0.00, -0.03, 0.01],
            // Fighting
            [0.04, -0.01, 0.01, -0.02, 0.02, -0.03, 0.02, -0.01, 0.01, -0.02, 0.11, 0.08, -0.01, 0.02, 0.00, -0.03],
            // Flying
            [-0.02, 0.03, -0.01, 0.02, -0.02, 0.01, -0.03, 0.02, -0.01, 0.01, -0.02, 0.13, 0.05, -0.01, 0.02, 0.00],
            // Cute
            [0.01, -0.03, 0.02, -0.01, 0.03, -0.02, 0.01, -0.03, 0.02, -0.01, 0.01, -0.02, 0.14, 0.06, -0.01, 0.02],
            // Ghost
            [-0.01, 0.01, -0.03, 0.02, -0.01, 0.03, -0.02, 0.01, -0.03, 0.02, -0.01, 0.01, -0.02, 0.12, 0.07, -0.01],
            // Dark
            [0.02, -0.02, 0.01, -0.03, 0.02, -0.01, 0.03, -0.02, 0.01, -0.03, 0.02, -0.01, 0.01, -0.02, 0.15, 0.04],
            // Machine
            [-0.03, 0.01, -0.02, 0.01, -0.03, 0.02, -0.01, 0.03, -0.02, 0.01, -0.03, 0.02, -0.01, 0.01, -0.02, 0.14],
            // Phantom
            [0.01, 0.00, -0.01, 0.02, -0.01, 0.01, -0.02, 0.01, -0.01, 0.02, -0.02, 0.01, -0.01, 0.02, -0.01, 0.12],
        ];

        let mut embed = [0.0f64; 16];

        // 主属性贡献
        if let Some(idx) = Self::type_to_index(type1) {
            for i in 0..16 {
                embed[i] += PROJECTION[idx][i] * 0.7;
            }
        }

        // 副属性贡献
        if let Some(t2) = type2 {
            if let Some(idx) = Self::type_to_index(t2) {
                for i in 0..16 {
                    embed[i] += PROJECTION[idx][i] * 0.3;
                }
            }
        }

        embed
    }

    /// 技能 embedding（16 维）。
    ///
    /// MVP 实现：基于技能属性的简单编码。
    /// 后续可替换为预训练的 skill embedding。
    fn skill_embedding(skill: &BattleSkillSpec) -> [f64; 16] {
        let mut embed = [0.0f64; 16];

        // [0]: 威力归一化
        embed[0] = (skill.power as f64) / 200.0;

        // [1]: 能耗归一化
        embed[1] = (skill.energy_cost as f64) / 10.0;

        // [2]: 先手权归一化 [-1, 1]
        embed[2] = (skill.priority as f64) / 5.0;

        // [3]: 命中段数归一化
        embed[3] = (skill.max_hits.unwrap_or(0) as f64) / 10.0;

        // [4-5]: 属性编码（18 属性 → 2 维 MDS 投影）
        if let Some(idx) = Self::type_to_index(&skill.r#type) {
            embed[4] = (idx as f64) / 18.0;
            embed[5] = ((idx as f64) / 18.0).sin();
        }

        // [6-7]: 分类编码
        match skill.category.as_str() {
            "physical" => { embed[6] = 1.0; }
            "magical" => { embed[7] = 1.0; }
            "defense" => { embed[6] = 0.5; embed[7] = 0.5; }
            "status" => { /* 全零 */ }
            _ => {}
        }

        // [8-15]: 技能标签（预留，后续可填充）
        // 当前为 0，后续可编码：是否迅捷、是否连击、是否蓄力等
        // 这些字段在 BattleSkillSpec 骨架中尚未实现

        embed
    }

    /// 属性名 → 索引映射（0-17，对应 ElementType 顺序）。
    fn type_to_index(type_name: &str) -> Option<usize> {
        match type_name {
            "normal" => Some(0),
            "grass" => Some(1),
            "fire" => Some(2),
            "water" => Some(3),
            "light" => Some(4),
            "ground" => Some(5),
            "ice" => Some(6),
            "dragon" => Some(7),
            "electric" => Some(8),
            "poison" => Some(9),
            "bug" => Some(10),
            "fighting" => Some(11),
            "flying" => Some(12),
            "cute" => Some(13),
            "ghost" => Some(14),
            "dark" => Some(15),
            "machine" => Some(16),
            "phantom" => Some(17),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_total_dimension() {
        assert_eq!(StateEncoder::K_TOTAL_DIMENSION, 3008);
        assert_eq!(StateEncoder::K_TOTAL_DIMENSION_V5, 312);
        assert_eq!(StateEncoder::K_TOTAL_DIMENSION_V9, 3011);
        assert_eq!(StateEncoder::WIN_CONDITION_DIM, 3);
    }

    /// ADR-298 D2：v9 = v8 前缀逐位不变 + 末尾 3 维胜负量。
    /// 前缀一致性是"旧 3008 模型可继续用"的契约前提，改动即破坏兼容。
    #[test]
    fn v9_prefix_matches_v8_and_appends_win_condition() {
        let mut side0 = BattleSide::default();
        side0.pets.push(PetBattleState::default());
        let mut side1 = BattleSide::default();
        side1.pets.push(PetBattleState::default());
        let mut state = BattleState::default();
        state.sides = vec![side0, side1];
        state.sides[0].lives = 3;
        state.sides[1].lives = 1;

        let enc = StateEncoder;
        let v8 = enc.encode(&state, 0);
        let v9 = enc.encode_v9(&state, 0);
        assert_eq!(v8.len(), 3008);
        assert_eq!(v9.len(), 3011);
        for (i, (a, b)) in v8.iter().zip(v9.iter()).enumerate() {
            assert_eq!(a, b, "v9 前 3008 维必须与 v8 逐位相同（差异在 idx {i}）");
        }

        let init = BattleSide::INITIAL_LIVES as f64;
        assert!((v9[3008] - 3.0 / init).abs() < 1e-12, "我方命格归一");
        assert!((v9[3009] - 1.0 / init).abs() < 1e-12, "敌方命格归一");
        assert!((v9[3010] - 2.0 / init).abs() < 1e-12, "命格差（正=我方领先）");

        // 视角翻转后差值应取反（对称性锁定）
        let v9_opp = enc.encode_v9(&state, 1);
        assert!((v9_opp[3010] + v9[3010]).abs() < 1e-12, "双方视角差值和为零");
    }

    #[test]
    fn test_encode_returns_correct_length() {
        // 创建一个最小 BattleState 用于测试
        let state = BattleState {
            sides: vec![],
            total_energy_spent: 0,
            random_pet_pool: Vec::new(),
            turn: 1,
            natural_round: 1,
            weather: Weather::None,
            weather_turns: 0,
            winner: None,
            home_side_idx: None,
            phase_context: PhaseContext {
                defeated_slot: None,
                last_transmission_changes: Default::default(),
                predicted_max_incoming_damage: [0; 2],
                in_active_switch_phase: false,
                current_skill_first_idx: None,
                interrupted_skill_index: None,
                last_counter_type: None,
                counter_success_side: None,
                committed_exit: None,
                locks_at_switch: [None; 2],
                vacancies: Vec::new(),
                chain_target: None,
                inherited_on_exit: false,
                contact_hits: 0,
                is_extra_burst_execution: false,
                is_extra_swift_release: false,
                is_extra_use_release: false,
                burst_active_side: None,
                pending_extra_burst_attacker: None,
                burst_count: 0,
                current_skill_choice: None,
                active_cost_delta: None,
                defeated_pet_poison_stacks: None,
                countered_skill_specs: HashMap::new(),
                selected_skill_indices_this_turn: [None, None],
                prepared_turn: None,
                action_costs: [None, None],
                suppress_logs: false,
            },
            skill_pools: HashMap::new(),
            global_skill_pool: HashMap::new(),
            log: vec![],
            events: vec![],
            event_phases: vec![],
            current_phase: String::new(),
            current_turn_phase: TurnPhase::None,
            turn_resume_step: 0,
            turn_end_loop_iteration: 0,
            turn_end_trigger_count: 0,
            pending_switch: None,
            needs_skill_reselection: false,
            pause_after_resonance: false,
            pending_evolution_direction: None,
            switched_in_this_turn: HashSet::new(),
            pets_triggered_trait_this_turn: HashSet::new(),
            used_attack_skill_this_turn: HashSet::new(),
            used_attack_skill_pets_this_turn: HashSet::new(),
            used_status_skill_this_turn: HashSet::new(),
            counter_success_side_this_turn: None,
            skill_first_idx_this_turn: None,
            had_priority_decision_this_turn: false,
            speed_duel_pet_ids_this_turn: None,
            speed_duel_speeds_this_turn: None,
            last_turn_counter_success_side: None,
            last_turn_used_attack_skill: HashSet::new(),
            last_turn_used_status_skill: HashSet::new(),
            used_skill_types_this_turn: HashSet::new(),
            skill_type_use_counts: [HashMap::new(), HashMap::new()],
            used_skill_energy_cost_sum_this_turn: 0,
            last_turn_used_skill_energy_cost_sum: 0,
            last_used_skill_by_side: [None, None],
            pending_entry_state_by_side: [None, None],
            last_turn_used_skill_types: HashSet::new(),
            last_turn_skill_first_idx: None,
            last_turn_had_priority_decision: false,
            last_turn_speed_duel_pet_ids: None,
            last_turn_speed_duel_speeds: None,
            heal_hook_side: None,
            ..Default::default()
        };
        let encoder = StateEncoder;
        let features = encoder.encode(&state, 0);
        assert_eq!(features.len(), 3008);
        // v5 冻结口径（state_snapshot 导出）仍为 312
        assert_eq!(encoder.encode_snapshot_v5(&state, 0).len(), 312);
    }

    #[test]
    fn embedding_provider_lookup_and_fallback_parity() {
        let mut p = EmbeddingProvider::new();
        let n = p
            .load_species_json(
                r#"{"version":"v0","dimension":16,"count":1,"embeddings":{"pet:abc":[1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]}}"#,
            )
            .unwrap();
        assert_eq!(n, 1);
        let mut spec = crate::models::battle_pet_spec::BattlePetSpec::default();
        assert!(p.species_for(&spec).is_none(), "无 form_uid 不命中");
        spec.form_uid = Some("abc".into());
        assert_eq!(p.species_for(&spec), Some([1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]));
        assert!(p.skill_for("无名").is_none());
        // 维度不符报错
        assert!(EmbeddingProvider::new()
            .load_skill_json(r#"{"dimension":8,"embeddings":{}}"#)
            .is_err());
        // 空表下 encode_with 与 encode 逐位一致（v4a 口径无缝衔接）
        let state = BattleState::default();
        let empty = EmbeddingProvider::new();
        assert_eq!(
            StateEncoder.encode(&state, 0),
            StateEncoder.encode_with(&state, 0, &empty)
        );
    }

    #[test]
    fn test_type_to_index_all_types() {
        let types = [
            "normal", "grass", "fire", "water", "light", "ground",
            "ice", "dragon", "electric", "poison", "bug", "fighting",
            "flying", "cute", "ghost", "dark", "machine", "phantom",
        ];
        for (i, &t) in types.iter().enumerate() {
            assert_eq!(StateEncoder::type_to_index(t), Some(i), "type: {}", t);
        }
        assert_eq!(StateEncoder::type_to_index("unknown"), None);
    }

    #[test]
    fn test_type_based_embedding_length() {
        let embed = StateEncoder::type_based_embedding("fire", Some("water"));
        assert_eq!(embed.len(), 16);
        // 确保不全零
        assert!(embed.iter().any(|&x| x != 0.0));
    }

    #[test]
    fn test_skill_embedding_length() {
        let skill = BattleSkillSpec {
            id: String::new(),
            name: String::new(),
            power: 0,
            r#type: String::new(),
            category: String::new(),
            priority: 0,
            energy_cost: 0,
            max_hits: None,
            has_additional_effects: false, dynamic_neighbors: false, legendary_exclusive: false,
            transmission: 0,
            has_burst: false,
            counter_power_preapplied: false,
            counter_type: String::new(),
            is_combo: false,
            is_interrupt: false,
            is_charge_skill: false,
            is_swift: false,
            is_common: false,
            qiao_bian_scope: None,
            self_cooldown: 0,
        };
        let embed = StateEncoder::skill_embedding(&skill);
        assert_eq!(embed.len(), 16);
    }

    #[test]
    fn test_encode_pet_empty() {
        let pet = PetBattleState {
            spec: BattlePetSpec {
                id: String::new(),
                form_uid: None,
                form_name: None,
                name: String::new(),
                types: vec!["normal".to_string()],
                level: 1,
                trait_name: None,
                trait_uid: None,
                skills: vec![],
                nature_name: None,
                leader_trait_name: None,
                has_leader_form: false,
                has_branch_evolution: false,
                initial_evolution_index: None,
            devolution_chain: None,
                leader_forms: None,
                leader_form_infos: vec![],
                stage_bases: Vec::new(), natural_moe_cap: 0,
                weight: None,
            evolution_form: None,
                ball_type: None,
                bloodline_element: None,
                bloodline_type: None,
                stats: Default::default(),
                base_stats: Default::default(),
                ivs: None,
                skill_pool: Vec::new(),
            },
            instance_id: 0,
            level_override: None,
            level_down_stacks: 0,
            level_truth: None,
            cumulative_energy_spent: 0,
            delayed_gain_energy: 0,
            max_hp: 1,
            current_hp: 1,
            energy: 0,
            energy_cap: 10,
            photosynthesis_hot_turns: 0,
            is_placeholder: false,
            status_effects: vec![],
            fainted: false,
            fainted_turn: None,
            death_round: None,
            faint_accounted: false,
            is_leader_transformed: false,
            is_evolution_transformed: false,
            is_concealed: false,
            is_disguised: false,
            teammate_types: HashSet::new(),
            trait_buffs: HashMap::new(),
            buffs: HashMap::new(),
            permanent_buffs: HashMap::new(),
            permanent_debuffs: HashMap::new(),
            moe_stacks: 0, induction_stacks: 0,
            parameter_source: None,
            freeze_energy_cost_delta_this_turn: 0,
            retains_leader_traits: false,
            evolution_stage_index: None,
            max_evolution_stage_reached: None,
            trait_locked: false,
            extra_skills: vec![],
            extra_skills_granted: false,
            skill_slot_order: vec![],
            mechanical_variant_reduction: HashMap::new(),
            skill_cooldowns: HashMap::new(),
            skill_overrides: HashMap::new(),
            triggered_burst_skill_names: HashSet::new(),
            skill_use_counts: HashMap::new(),
            skill_choice_history: HashMap::new(),
            choice_skill_use_count: 0,
            cooldowns_applied_this_turn: Default::default(),
            charging_skill_index: None,
            charged_enemy_power_accumulated: None,
            gan_dian_leave_count: 0,
            has_initially_entered: false,
            persistent_power_bonuses: HashMap::new(),
            permanent_skill_replacements: None,
            permanent_skill_name_replacements: Default::default(),
            vacant_morph_slots: 0, vacant_qiao_slots: 0,
            skill_morphs: None,
            skill_face_source: Default::default(),
            last_morph_skill_name: None,
            released_swift_skill_names: HashSet::new(),
            swift_guest_skills: Vec::new(),
            permanent_swift_skill_names: HashSet::new(),
            ji_feng_lian_xi_use_count: 0,
            wing_skill_use_count: 0,
            ever_entered_battle: false,
            transmission_consumed: 0,
            stolen_trait_names: Vec::new(),
            pending_phantom_rider: None,
            sao_gua_stacks: 0,
            qiao_bian_morphs: None,
            carried_skills_override: None,
            healed_this_turn: 0,
            actual_healing_total: 0,
            charge_starts: 0,
            inflicted_stat_drops: 0,
            reboot_until: None,
            reboot_last: None,
            burst_entry_turn: 0,
            next_attack_power_multiplier: None,
            next_attack_power_flat_bonus: None,
            next_attack_extra_burst: false,
            next_attack_cost_delta: None,
            next_skill_cost_delta: None,
            next_turn_energy_recovery_delta: 0,
            pending_energy_recovery_delta_next_turn: 0,
            incoming_damage_multiplier_this_turn: None,
            reduction_to_heal_this_turn: false,
            counter_damage_on_hit: None,
            extra_transmission_this_turn: 0,
            extra_transmission_position: 0,
            pending_switch_out: false,
            pending_an_ke_switch: false,
            pending_switch_out_is_emergency: false,
            stun_clear_eligible_this_turn: false,
            retain_hp_this_turn: false,
            blood_guard_this_turn: false,
            next_skill_no_charge: false,
            pending_no_charge_next_skill: false,
            used_fire_skill_ids: HashSet::new(),
            used_ice_skill_ids: HashSet::new(),
            pending_priority_delta: 0,
            is_off_field: false,
            pending_return_this_turn: false,
            pending_detached_switch_out: false,
            pending_detached_switch_in: false,
            pending_extra_skill_next_turn: None,
            pending_extra_cast_next_turn: false,
            pending_skill_usage_bonus_next_turn: 0,
            switch_lock_turns: 0,
            used_defense_last_turn: false,
            defense_override_next_turn: false,
            resisted_since_last_reset: false,
            first_used_skill_index: None,
            skill_replacements: None,
            pending_skill_replacements: None,
            is_random_pet: false,
            random_pet_source_idx: None,
            random_pets_generated: false,
            immune_statuses: HashSet::new(),
            pending_force_switch_opts: None,
            active_skill_marks: HashSet::new(),
        };
        let mut slice = vec![0.0; 189];
        StateEncoder::encode_pet_v8(&pet, &mut slice, None);
        // 默认 pet 应该产生非全零向量（至少 species_embed 有值）
        assert!(slice.iter().any(|&x| x != 0.0));
        // v5 冻结口径同步回归
        let mut v5 = vec![0.0; 100];
        StateEncoder::encode_pet_v5(&pet, &mut v5, None);
        assert!(v5.iter().any(|&x| x != 0.0));
    }

    #[test]
    fn test_encode_backup_empty() {
        let side = BattleSide {
            team_spec: BattleTeamSpec {
                player_id: String::new(),
                player_name: String::new(),
                pets: vec![],
                resonance_magic: None,
            },
            pets: vec![],
            current_idx: 0,
            lives: 4,
            resonance_uses_left: 0,
            resonance_cooldown: 0,
            pos_mark: None,
            neg_mark: None,
            extra_pos_marks: vec![],
            extra_neg_marks: vec![],
            dragon_mark_applied_turn: None,
            skip_to_end: false,
            devotions: HashMap::new(),
            inherited_damage_reduction: None,
            inherited_switch_in_buff: None,
            inherited_stat_buffs: None,
            inherited_permanent_buffs: None,
            inherited_permanent_cost_reduction: None,
            pending_switch_out_reason: None,
        };
        let mut slice = vec![0.0; 891];
        StateEncoder::encode_backup_v8(&side, &mut slice, None);
        // 空后备：全部槽位补零
        assert!(slice.iter().all(|&x| x == 0.0));
        let mut v5 = vec![0.0; 21];
        StateEncoder::encode_backup_v5(&side, &mut v5);
        // v5 冻结口径：空后备 alive_count = 0
        assert_eq!(v5[0], 0.0);
    }

    #[test]
    fn test_side_indices_different() {
        let state = BattleState {
            sides: vec![],
            total_energy_spent: 0,
            random_pet_pool: Vec::new(),
            turn: 1,
            natural_round: 1,
            weather: Weather::None,
            weather_turns: 0,
            winner: None,
            home_side_idx: None,
            phase_context: PhaseContext {
                defeated_slot: None,
                last_transmission_changes: Default::default(),
                predicted_max_incoming_damage: [0; 2],
                in_active_switch_phase: false,
                current_skill_first_idx: None,
                interrupted_skill_index: None,
                last_counter_type: None,
                counter_success_side: None,
                committed_exit: None,
                locks_at_switch: [None; 2],
                vacancies: Vec::new(),
                chain_target: None,
                inherited_on_exit: false,
                contact_hits: 0,
                is_extra_burst_execution: false,
                is_extra_swift_release: false,
                is_extra_use_release: false,
                burst_active_side: None,
                pending_extra_burst_attacker: None,
                burst_count: 0,
                current_skill_choice: None,
                active_cost_delta: None,
                defeated_pet_poison_stacks: None,
                countered_skill_specs: HashMap::new(),
                selected_skill_indices_this_turn: [None, None],
                prepared_turn: None,
                action_costs: [None, None],
                suppress_logs: false,
            },
            skill_pools: HashMap::new(),
            global_skill_pool: HashMap::new(),
            log: vec![],
            events: vec![],
            event_phases: vec![],
            current_phase: String::new(),
            current_turn_phase: TurnPhase::None,
            turn_resume_step: 0,
            turn_end_loop_iteration: 0,
            turn_end_trigger_count: 0,
            pending_switch: None,
            needs_skill_reselection: false,
            pause_after_resonance: false,
            pending_evolution_direction: None,
            switched_in_this_turn: HashSet::new(),
            pets_triggered_trait_this_turn: HashSet::new(),
            used_attack_skill_this_turn: HashSet::new(),
            used_attack_skill_pets_this_turn: HashSet::new(),
            used_status_skill_this_turn: HashSet::new(),
            counter_success_side_this_turn: None,
            skill_first_idx_this_turn: None,
            had_priority_decision_this_turn: false,
            speed_duel_pet_ids_this_turn: None,
            speed_duel_speeds_this_turn: None,
            last_turn_counter_success_side: None,
            last_turn_used_attack_skill: HashSet::new(),
            last_turn_used_status_skill: HashSet::new(),
            used_skill_types_this_turn: HashSet::new(),
            skill_type_use_counts: [HashMap::new(), HashMap::new()],
            used_skill_energy_cost_sum_this_turn: 0,
            last_turn_used_skill_energy_cost_sum: 0,
            last_used_skill_by_side: [None, None],
            pending_entry_state_by_side: [None, None],
            last_turn_used_skill_types: HashSet::new(),
            last_turn_skill_first_idx: None,
            last_turn_had_priority_decision: false,
            last_turn_speed_duel_pet_ids: None,
            last_turn_speed_duel_speeds: None,
            heal_hook_side: None,
            ..Default::default()
        };
        let encoder = StateEncoder;
        let f0 = encoder.encode(&state, 0);
        let f1 = encoder.encode(&state, 1);
        // 双方状态相同时，编码应相同（对称性）
        assert_eq!(f0, f1);
    }

    #[test]
    fn test_offset_constants_consistency() {
        // v8 段偏移常量与总维度一致
        assert_eq!(StateEncoder::K_END, StateEncoder::K2_OFF);
        assert_eq!(StateEncoder::K2_END, StateEncoder::L_OFF);
        assert_eq!(StateEncoder::L_END, StateEncoder::K_TOTAL_DIMENSION);
        assert!(StateEncoder::A_END > StateEncoder::A_OFF);
        assert!(StateEncoder::B_END > StateEncoder::B_OFF);
        assert!(StateEncoder::C_END > StateEncoder::C_OFF);
        assert!(StateEncoder::D_END > StateEncoder::D_OFF);
        assert!(StateEncoder::E_END > StateEncoder::E_OFF);
        assert!(StateEncoder::G_END > StateEncoder::G_OFF);
        assert!(StateEncoder::H_END > StateEncoder::H_OFF);
        assert!(StateEncoder::I_END > StateEncoder::I_OFF);
        assert!(StateEncoder::J_END > StateEncoder::J_OFF);
        // v5 冻结段偏移与 312 一致
        assert_eq!(StateEncoder::V5_J_END, StateEncoder::K_TOTAL_DIMENSION_V5);
        assert_eq!(StateEncoder::V5_A_END, StateEncoder::V5_PET_DIM);
        assert_eq!(StateEncoder::V5_B_END, StateEncoder::V5_A_END + StateEncoder::V5_BACKUP_DIM);
    }

    /// K 段测试用的最小 1v1 攻击状态。
    fn kill_race_test_state(damage_scale: i32) -> BattleState {
        let make_side = |id: &str, name: &str, hp: i32, atk: i32| {
            let spec = BattlePetSpec {
                id: id.to_string(),
                name: name.to_string(),
                types: vec!["normal".to_string()],
                level: 100,
                skills: vec![BattleSkillSpec {
                    name: "冲撞".to_string(),
                    power: 100,
                    r#type: "normal".to_string(),
                    category: "physical".to_string(),
                    energy_cost: 1,
                    ..Default::default()
                }],
                stats: crate::models::battle_pet_spec::PetStatsSpec {
                    hp,
                    attack: atk,
                    magic_attack: 0,
                    defense: 50,
                    magic_defense: 50,
                    speed: 100,
                },
                ..Default::default()
            };
            let pet = PetBattleState {
                spec,
                instance_id: 1,
                max_hp: hp,
                current_hp: hp,
                energy: 10,
                energy_cap: 10,
                ..Default::default()
            };
            BattleSide {
                team_spec: crate::models::battle_team_spec::BattleTeamSpec {
                    player_id: id.to_string(),
                    player_name: name.to_string(),
                    pets: vec![],
                    resonance_magic: None,
                },
                pets: vec![pet],
                current_idx: 0,
                ..Default::default()
            }
        };
        BattleState {
            sides: vec![make_side("a", "攻方", 200, damage_scale), make_side("b", "守方", 100, 50)],
            turn: 3,
            natural_round: 3,
            weather: Weather::None,
            ..Default::default()
        }
    }

    /// K/K2 段维度/长度 + v5 冻结口径独立性（ADR-139：v8 与 v5 布局分家，不再前缀一致）。
    #[test]
    fn test_kill_race_segment_layout_v8() {
        let state = kill_race_test_state(100);
        let enc = StateEncoder;
        let v8 = enc.encode(&state, 0);
        let v5 = enc.encode_snapshot_v5(&state, 0);
        assert_eq!(v8.len(), 3008);
        assert_eq!(v5.len(), 312);
        // 单宠测试态：K2 我方在场槽 = 0、敌方在场槽 = 0（9 槽原始口径，敌方块从槽 9 起）
        let k2 = &v8[StateEncoder::K2_OFF..StateEncoder::K2_END];
        assert_eq!(k2.len(), 18);
        assert_eq!(k2[0], 0.0, "我方在场槽不编码");
        assert_eq!(k2[9], 0.0, "敌方在场槽不编码");
        // 在场槽位 one-hot：单宠测试态双方都在槽 0（v1.5，与 L/K2 槽轴显式对齐）
        assert_eq!(v8[StateEncoder::A_OFF + StateEncoder::PET_CORE_DIM], 1.0);
        assert_eq!(v8[StateEncoder::C_OFF + StateEncoder::PET_CORE_DIM], 1.0);
        // 分家负断言：v8 前 312 维与 v5 冻结口径**不再**逐位一致（布局已断代）
        assert!(
            v8[..312] != v5[..],
            "v8 与 v5 分家后前缀不应一致（如一致说明分家失败）"
        );
    }

    /// L 覆盖面矩阵维度与边界语义（单宠态：仅在场×在场对角格有值）。
    #[test]
    fn test_coverage_segment_layout() {
        let state = kill_race_test_state(100);
        let enc = StateEncoder;
        let v8 = enc.encode(&state, 0);
        let l = &v8[StateEncoder::L_OFF..StateEncoder::L_END];
        assert_eq!(l.len(), 648);
        // h=0（我打敌）在场×在场格 idx = 0*324 + 0*36 + 0*4 + 0 = 0，应有伤害值
        assert!(l[0] > 0.0, "在场×在场格应有伤害比（实际 {}）", l[0]);
        // 后备相关格全 0（单宠无后备）
        let bench_cells: Vec<f64> = l
            .iter()
            .enumerate()
            .filter(|(i, _)| {
                let i = i % 324;
                let a = i / 36;
                let d = (i % 36) / 4;
                a >= 1 || d >= 1
            })
            .map(|(_, v)| *v)
            .collect();
        assert!(
            bench_cells.iter().all(|&x| x == 0.0),
            "无后备时非对角格应全 0"
        );
    }

    /// NaN/未初始化守卫：编码输出必须全部有限（ADR-139 §八验收项）。
    #[test]
    fn test_encode_all_finite() {
        let empty = BattleState::default();
        let enc = StateEncoder;
        for f in enc.encode(&empty, 0) {
            assert!(f.is_finite(), "空状态编码出现非有限值");
        }
        let state = kill_race_test_state(100);
        for f in enc.encode(&state, 1) {
            assert!(f.is_finite(), "测试态编码出现非有限值");
        }
    }

    /// v5 冻结口径稳定性（ADR-139 §八验收项）：同状态重复编码逐位一致 +
    /// 段结构锚点（A 段 hp_ratio=1.0 满血 / B 段全零 / 维度 312）。
    #[test]
    fn test_v5_frozen_stability() {
        let state = kill_race_test_state(100);
        let enc = StateEncoder;
        let a = enc.encode_snapshot_v5(&state, 0);
        let b = enc.encode_snapshot_v5(&state, 0);
        assert_eq!(a, b, "v5 冻结口径必须确定性");
        assert_eq!(a.len(), 312);
        // A 段结构锚：[16]=hp_ratio（species_embed 16 维之后），满血 = 1.0
        assert!((a[16] - 1.0).abs() < 1e-12, "满血 hp_ratio 应为 1.0");
        // B 段结构锚：v5 历史口径统计**全队**（含在场，仅排占位）——
        // 单宠满血态 alive_count 位 = 1/6、type_dist normal 位 = 1/6
        assert!((a[100] - 1.0 / 6.0).abs() < 1e-12, "alive_count = 1/6");
        assert!((a[103] - 1.0).abs() < 1e-12, "normal 属性分布归一（count/total）= 1.0");
    }

    /// v8 后备段边界（ADR-139 §八验收项）：原始槽位绑定（在场槽全零）、
    /// 倒下精灵照常编码、层数越界 clamp、血量超 HP_NORM 饱和。
    #[test]
    fn test_v8_backup_boundaries() {
        let make_pet = |id: &str, hp: i32| PetBattleState {
            spec: BattlePetSpec {
                id: id.to_string(),
                name: id.to_string(),
                types: vec!["fire".to_string()],
                skills: vec![],
                stats: crate::models::battle_pet_spec::PetStatsSpec {
                    hp: 500,
                    attack: 500,
                    magic_attack: 1500,
                    defense: 0,
                    magic_defense: 250,
                    speed: 0,
                },
                ..Default::default()
            },
            instance_id: id.parse().unwrap_or(1),
            max_hp: hp,
            current_hp: hp / 2,
            energy: 5,
            energy_cap: 10,
            ..Default::default()
        };
        let mut pets: Vec<PetBattleState> = (0..6)
            .map(|i| make_pet(&format!("p{}", i), 500))
            .collect();
        // 槽 3：血量超 HP_NORM（1000）→ 饱和 1.0
        pets[3].max_hp = 5000;
        pets[3].current_hp = 4000;
        // 槽 4：倒下 + 冻结 999 层（clamp 1.0）+ 萌化 50（clamp 1.0）
        pets[4].fainted = true;
        pets[4].current_hp = 0;
        pets[4].status_effects = vec![crate::models::status_effect::StatusEffect {
            r#type: StatusType::Freeze,
            stacks: 999,
            parasited_by: None,
        }];
        pets[4].moe_stacks = 50;
        // 槽 6：机幕方舟「狂欢开始」生成的随机精灵（push 进队伍、is_random 标记）
        let mut rnd = make_pet("r0", 500);
        rnd.is_random_pet = true;
        rnd.random_pet_source_idx = Some(5);
        pets.push(rnd);
        let side = BattleSide {
            pets,
            current_idx: 2, // 槽 2 在场
            ..Default::default()
        };
        let mut slice = vec![0.0; 891];
        StateEncoder::encode_backup_v8(&side, &mut slice, None);
        let slot_of = |i: usize| &slice[i * 99..(i + 1) * 99];
        // 在场槽（2）全零——原始槽位绑定，不压缩重排
        assert!(slot_of(2).iter().all(|&x| x == 0.0), "在场槽应全零");
        // 槽 0：hp 三口径 = 0.5 / 0.25 / 0.5，属性 one-hot 命中 fire(=2)
        let s0 = slot_of(0);
        assert!((s0[0] - 0.5).abs() < 1e-9);
        assert!((s0[2] - 0.5).abs() < 1e-9);
        assert_eq!(s0[4 + 2], 1.0, "fire 属性应命中 one-hot");
        // 个体面板归一断言（N1）：attack 500→0.5、magic_attack 1500→clamp 1.0、
        // defense 0→0、magic_defense 250→0.25、speed 0→0（槽布局尾 5 维 94..99）
        assert!((s0[94] - 0.5).abs() < 1e-9, "attack/1000");
        assert_eq!(s0[95], 1.0, "magic_attack 超上限应 clamp 1.0");
        assert_eq!(s0[96], 0.0, "defense 0");
        assert!((s0[97] - 0.25).abs() < 1e-9, "magic_defense/1000");
        assert_eq!(s0[98], 0.0, "speed 0");
        // 槽 3：max_hp 5000 → 饱和 1.0；current 4000 → 饱和 1.0
        let s3 = slot_of(3);
        assert_eq!(s3[0], 1.0);
        assert_eq!(s3[1], 1.0);
        // 槽 4：倒下照常编码（hp 比例 0）+ 冻结/萌化 clamp 1.0
        let s4 = slot_of(4);
        assert_eq!(s4[2], 0.0, "倒下精灵 hp 比例 = 0");
        assert_eq!(s4[55], 1.0, "冻结 999 层 clamp 1.0");
        assert_eq!(s4[54], 1.0, "萌化 50 层 clamp 1.0");
        // 槽 5：正常后备非全零（species 占位 embed 有值）
        assert!(slot_of(5).iter().any(|&x| x != 0.0));
        // 槽 6：机幕方舟生成精灵——原始索引落在 6..9 不被截断，is_random=1、
        // source_idx=5/8（持有者在槽 5）
        let s6 = slot_of(6);
        assert!(s6.iter().any(|&x| x != 0.0), "生成精灵不应被截断");
        assert_eq!(s6[57], 1.0, "is_random 标记应为 1");
        assert!((s6[58] - 5.0 / 8.0).abs() < 1e-9, "source_idx 应为 5/8");
        // 槽 7/8：未生成 → 全零
        assert!(slot_of(7).iter().all(|&x| x == 0.0));
        assert!(slot_of(8).iter().all(|&x| x == 0.0));
    }

    /// L 段索引唯一性（ADR-139 v1.3 验收）：h×a_slot×d_slot×si 枚举 648 格
    /// 无碰撞、无越界。
    #[test]
    fn test_coverage_index_uniqueness() {
        let mut seen = std::collections::HashSet::new();
        for h in 0..2 {
            for a in 0..StateEncoder::TEAM_SLOTS {
                for d in 0..StateEncoder::TEAM_SLOTS {
                    for si in 0..StateEncoder::SKILL_SLOTS {
                        let idx = h * 324
                            + a * (StateEncoder::TEAM_SLOTS * StateEncoder::SKILL_SLOTS)
                            + d * StateEncoder::SKILL_SLOTS
                            + si;
                        assert!(idx < 648, "索引越界：{}", idx);
                        assert!(seen.insert(idx), "索引碰撞：{}", idx);
                    }
                }
            }
        }
        assert_eq!(seen.len(), 648);
    }

    /// M 段已观测位图（ADR-139 §五）：默认全知全 1；encode_with_reveal 按位图写入
    /// 且不扰动其余段；位图长度 80 = 8×(1+9)（逐位语义见 REVEAL_BITS）。
    #[test]
    fn test_reveal_bitmap() {
        let state = kill_race_test_state(100);
        let enc = StateEncoder;
        let n = StateEncoder::REVEAL_BITS * (1 + StateEncoder::TEAM_SLOTS);
        assert_eq!(n, 80);
        // 全知默认：M 全 1
        let full = enc.encode(&state, 0);
        assert!(
            full[StateEncoder::M_OFF..StateEncoder::M_END]
                .iter()
                .all(|&x| x == 1.0),
            "全知口径 M 段应全 1"
        );
        // 观测口径：在场单元 8 位全 0（未观测，含 permanent 位），其余全 1
        let mut bits = vec![1u8; n];
        for b in bits[..8].iter_mut() {
            *b = 0;
        }
        let obs = enc.encode_with_reveal(&state, 0, None, &bits);
        let m = &obs[StateEncoder::M_OFF..StateEncoder::M_END];
        assert!(m[..8].iter().all(|&x| x == 0.0), "未观测位应为 0");
        assert!(m[8..].iter().all(|&x| x == 1.0), "已观测位应为 1");
        // 其余段与全知口径逐位一致（位图只写 M）
        assert_eq!(obs[..StateEncoder::M_OFF], full[..StateEncoder::M_OFF]);
        assert_eq!(obs[StateEncoder::M_END..], full[StateEncoder::M_END..]);
    }

    /// 在场槽位 one-hot 非 0 槽断言（N4a）：current_idx=1 时 A 段 one-hot 落在
    /// 槽 1 位而非槽 0，与 L/K2 槽轴显式对齐（v1.5）。
    #[test]
    fn test_on_field_slot_onehot_offset() {
        let mut state = kill_race_test_state(100);
        // 己方加第二只并把在场切到槽 1
        state.sides[0].pets.push(PetBattleState {
            spec: BattlePetSpec {
                id: "second".to_string(),
                name: "second".to_string(),
                types: vec!["water".to_string()],
                ..Default::default()
            },
            instance_id: 2,
            max_hp: 100,
            current_hp: 100,
            ..Default::default()
        });
        state.sides[0].current_idx = 1;
        let v = StateEncoder.encode(&state, 0);
        let onehot = &v[StateEncoder::A_OFF + StateEncoder::PET_CORE_DIM
            ..StateEncoder::A_OFF + StateEncoder::PET_CORE_DIM + StateEncoder::TEAM_SLOTS];
        assert_eq!(onehot[1], 1.0, "在场槽 1 应置 1");
        assert_eq!(onehot[0], 0.0, "非在场槽应为 0");
        assert_eq!(onehot.iter().filter(|&&x| x == 1.0).count(), 1, "恰一位置 1");
    }

    /// 3v3 队伍生成物位置（ADR-139 v1.3 验收）：3 只队伍 + 3 生成物 push 追加
    /// 落在原始索引 3..5（非 6..8），不被截断且逐槽编码。
    #[test]
    fn test_v8_backup_3v3_generated_positions() {
        let make_pet = |id: &str, hp: i32| PetBattleState {
            spec: BattlePetSpec {
                id: id.to_string(),
                name: id.to_string(),
                types: vec!["water".to_string()],
                skills: vec![],
                ..Default::default()
            },
            instance_id: 1,
            max_hp: hp,
            current_hp: hp,
            energy: 5,
            energy_cap: 10,
            ..Default::default()
        };
        let mut pets: Vec<PetBattleState> = (0..3).map(|i| make_pet(&format!("p{}", i), 400)).collect();
        for i in 0..3 {
            let mut rnd = make_pet(&format!("r{}", i), 400);
            rnd.is_random_pet = true;
            rnd.random_pet_source_idx = Some(0);
            pets.push(rnd);
        }
        let side = BattleSide {
            pets,
            current_idx: 0,
            ..Default::default()
        };
        let mut slice = vec![0.0; 891];
        StateEncoder::encode_backup_v8(&side, &mut slice, None);
        let slot_of = |i: usize| &slice[i * 99..(i + 1) * 99];
        assert!(slot_of(0).iter().all(|&x| x == 0.0), "在场槽应全零");
        for s in 3..6 {
            let p = slot_of(s);
            assert_eq!(p[57], 1.0, "槽 {} is_random 应为 1", s);
            assert!(p.iter().any(|&x| x != 0.0), "槽 {} 不应被截断", s);
        }
        for s in 6..9 {
            assert!(slot_of(s).iter().all(|&x| x == 0.0), "槽 {} 应全零", s);
        }
    }

    /// trait_embed 哈希占位：确定性/非零/异名可分/空名全零（ADR-139 §四.6）。
    #[test]
    fn test_trait_embedding_deterministic() {
        let a = StateEncoder::trait_embedding(Some("不死鸟"));
        assert_eq!(a, StateEncoder::trait_embedding(Some("不死鸟")));
        assert!(a.iter().any(|&x| x != 0.0));
        assert_ne!(a, StateEncoder::trait_embedding(Some("浪潮")));
        assert_eq!(StateEncoder::trait_embedding(None), [0.0; 16]);
        assert_eq!(StateEncoder::trait_embedding(Some("")), [0.0; 16]);
    }

    /// 快照同源性：encode K 段向量与 kill_race_snapshot 派生值逐位一致（L1-016 parity）。
    #[test]
    fn test_kill_race_snapshot_parity_with_k_segment() {
        let state = kill_race_test_state(100);
        let enc = StateEncoder;
        let v = enc.encode(&state, 0);
        let k = &v[StateEncoder::K_OFF..StateEncoder::K_END];
        let s = StateEncoder::kill_race_snapshot(&state, 0);
        let norm = |t: Option<u32>| t.map(|x| x as f64 / 8.0).unwrap_or(1.0);
        assert_eq!(k[0..4], s.my_per_skill_damage_ratio);
        assert_eq!(k[4..8], s.enemy_per_skill_damage_ratio);
        assert!((k[8] - norm(s.my_hit_to_kill_turns)).abs() < 1e-12);
        assert!((k[9] - norm(s.enemy_hit_to_kill_turns)).abs() < 1e-12);
        assert!((k[11] - norm(s.my_backup_best_hit_to_kill_turns)).abs() < 1e-12);
        assert!((k[12] - norm(s.enemy_backup_best_hit_to_kill_turns)).abs() < 1e-12);
        // 派生量：双方均杀得动时 margin 可算（攻方 HP200/攻100 vs 守方 HP100/攻50）
        let m = s.kill_race_margin_turns();
        assert!(m.is_some(), "测试态双方均应可击杀");
    }

    /// 2026-12-26：K 段（小模型价值网输入）必须消费特性层数（超级电池）、永久威力覆写
    /// （落雷）与迸发固定威力（电弧）——旧实现零条件加成/零固定威力调用，实机看不到
    /// 波普鹿叠层后的致死威胁。
    #[test]
    fn kill_race_features_see_trait_stacks_skill_power_delta_and_burst() {
        let enc = StateEncoder;
        // 低攻值避免单发伤害比在 min(2.0)/2.0 处饱和（100 攻会恒 1.0）。
        let baseline = kill_race_test_state(30);
        let base_k = enc.encode(&baseline, 0);

        // 超级电池 3 层（+120% 双攻）→ 我方单发伤害比与 htk 特征应上升。
        let mut with_trait = baseline.clone();
        with_trait.sides[0].pets[0].spec.trait_name = Some("超级电池".to_string());
        with_trait.sides[0].pets[0].trait_buffs.insert("超级电池".to_string(), 3);
        let trait_k = enc.encode(&with_trait, 0);
        assert!(
            trait_k[StateEncoder::K_OFF] > base_k[StateEncoder::K_OFF] + 1e-6,
            "超级电池 3 层应提高 K 段伤害比：base={} trait={}",
            base_k[StateEncoder::K_OFF],
            trait_k[StateEncoder::K_OFF]
        );

        // 落雷永久威力 +80（每次入场 +40 ×2）→ 伤害比上升。
        let mut with_override = baseline.clone();
        with_override.sides[0].pets[0].spec.skills[0].name = "落雷".to_string();
        let mut ov = crate::models::skill_override::SkillOverride::new();
        ov.power_delta = 80;
        with_override.sides[0].pets[0]
            .skill_overrides
            .insert("落雷".to_string(), ov);
        let override_k = enc.encode(&with_override, 0);
        assert!(
            override_k[StateEncoder::K_OFF] > base_k[StateEncoder::K_OFF] + 1e-6,
            "落雷威力覆写应提高 K 段伤害比：base={} override={}",
            base_k[StateEncoder::K_OFF],
            override_k[StateEncoder::K_OFF]
        );

        // 电弧迸发（入场窗口内 +40）→ 伤害比上升；窗口外回落。
        let mut with_burst = baseline.clone();
        with_burst.sides[0].pets[0].spec.skills[0].name = "电弧".to_string();
        with_burst.sides[0].pets[0].spec.skills[0].has_burst = true;
        with_burst.sides[0].pets[0].burst_entry_turn = with_burst.turn;
        let burst_k = enc.encode(&with_burst, 0);
        with_burst.sides[0].pets[0].burst_entry_turn = -1;
        let no_burst_k = enc.encode(&with_burst, 0);
        assert!(
            burst_k[StateEncoder::K_OFF] > no_burst_k[StateEncoder::K_OFF] + 1e-6,
            "电弧迸发应提高 K 段伤害比：burst={} no_burst={}",
            burst_k[StateEncoder::K_OFF],
            no_burst_k[StateEncoder::K_OFF]
        );
    }

    /// K 段语义：攻击方有伤害 → per_skill > 0 且 htk 落在 (0,1]。
    #[test]
    fn test_kill_race_values_sane() {
        let state = kill_race_test_state(100);
        let enc = StateEncoder;
        let v = enc.encode(&state, 0);
        let k = &v[StateEncoder::K_OFF..StateEncoder::K_END];
        assert_eq!(k.len(), 14);
        assert!(k[0] > 0.0, "我方单发伤害比应为正（实际 {}）", k[0]);
        assert!(k[8] > 0.0 && k[8] <= 1.0, "我方 htk 应在 (0,1]（实际 {}）", k[8]);
        assert!(k[9] >= k[8] - 1e-9, "HP 高攻低的一方 htk 不应更小");
        assert!(
            (k[10] - (k[9] - k[8])).abs() < 1e-9,
            "竞赛差通道应与归一 htk 差一致（v1.5 修复双重归一）"
        );
    }
}