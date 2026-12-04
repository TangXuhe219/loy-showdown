//! `panel_display` —— 面板显示串生成（ADR-351 表B P2 · 拍板1：中文句式进 Rust）。
//!
//! ## 职责
//!
//! [`PanelSnapshot`] v2 的**中文显示串**与配套结构化视图在此单点成文；端上只排版
//! （L1-003 收紧到「呈现层无语义推导」）。每个函数的语义按 ADR-351 表B 指定的
//! **权威端**逐字移植（阈值 / 分隔符 / 回退顺序 / 占位符一个不变），两端分歧一律
//! 取权威端并登记在 ADR-351 P2 交付的分歧登记表（P3 对齐检查表输入）。
//!
//! | 项 | 权威端（移植源锚点） |
//! |----|----------------------|
//! | B2 速度区间 | TS `overlay/displayText.ts` `enemySpeedRangeText`（P1 单点；行前缀「速 」取 Android `HudController.speedLine` 全行句式） |
//! | B3 伤害折算 | TS `overlay/displayText.ts` `damageRangeByRatio` / `damageRangeByHpMax` |
//! | B4 配置五槽 | Android `hud/HudController.kt:691-724`（性格 ± 方向、IV 三槽裁剪/补空） |
//! | B5 冻结/HP 拼串 | Android `hud/HudController.kt:957-981` |
//! | B6 回合行动文案 | TS `lib/protocolTruthFeed.ts`（cast/damage/switch/death 句式）+ Kotlin `ProtocolCaptureVpnService.kt:1572-1769`（名字回退链 / 空回合留痕 / 取尾） |
//! | B8 军师行 | Android `hud/HudController.kt:742-751` |
//!
//! ## 边界
//!
//! - 纯函数：无 IO / 无全局状态（L2-004）；输入全部来自 [`PanelInput`]（采集层折算）。
//! - 显示串**永远可渲染**（缺证 → `—` / `?` / 空回合留痕），证据态由 `source`/`reason`
//!   携带（panel_truth 包装）；数值字段仍守三态「缺证 = null 不猜」（L1-019）。
//! - 本模块不依赖 boundary-common（protocol-wire 依赖方向：不依赖该 crate，
//!   速度行 / 伤害行 / 名字表全部自带窄类型）。
//!
//! 合规：✅ 符合 L1-003 / L1-016 / L1-019 / L2-004 / L2-015。

use serde::{Deserialize, Serialize};

// ─────────────────────────────────────────────────────────────────────────────
// 输入事实类型（PanelInput v2 扩展；P3 由 FFI/Tauri 装配方填充，全部可缺省）
// ─────────────────────────────────────────────────────────────────────────────

/// B2：敌方速度行事实（TS `pageModel.SpeedRow` 的窄子集；`None` = 该源没给）。
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SpeedRowFact {
    /// 行对应的敌方名（空 = 未揭示行；TS 行匹配判据 `enemyName && enemyName === active`）。
    pub enemy_name: Option<String>,
    pub enemy_obs_min: Option<f64>,
    pub enemy_obs_max: Option<f64>,
    pub enemy_theory_min: Option<f64>,
    pub enemy_theory_max: Option<f64>,
}

/// B2：`staticInfo.speedLine` 敌方条目（适配方预选出 isEnemy 行；`None` = 无该源）。
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StaticSpeedFact {
    /// 实测速度（>0 才直接显示；TS `e.speed > 0`）。
    pub speed: f64,
    pub speed_min: Option<f64>,
    pub speed_max: Option<f64>,
}

/// B3：百分比伤害行事实（TS `displayText.DamagePctSkill` 同形；`None` = 缺）。
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DamagePctFact {
    /// 行标识（技能名；仅用于输出行对位，不参与折算）。
    pub name: Option<String>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub most_likely: Option<f64>,
    pub hp_pct: Option<f64>,
    // ── ADR-444 D4.2：协议实测（当前对位最近一次；None = 无/不可作主值）──
    /// 实测绝对值（未截断真伤害合计）。
    pub observed: Option<f64>,
    /// 实测文案（如「实测 296（R3，对火神）」；HUD 可截短用 observed）。
    pub observed_label: Option<String>,
    /// 实测是否可作主值（false = 亡宠/错目标；None = 未判）。
    pub observed_usable: Option<bool>,
    /// 呈现警示（model_mismatch/dead_actor/dead_target；None = 无）。
    pub warning: Option<String>,
}

/// B4：敌方单槽配置推断（引擎信念的配置面；Android `EnemyPetConfig` 窄化）。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EnemyConfigFact {
    /// 性格名（中文短名，如「固执」；空 = 未解出）。
    pub nature_name: Option<String>,
    /// 个体值六维（顺序 hp/物攻/魔攻/物防/魔防/速，与引擎 `EnemyPetConfig.ivs` 同序；
    /// `0` = 该维未解出；不足 6 位按前缀对齐）。
    ///
    /// **值域 = 原始个体档 {0,7,8,9,10}**（权威 = `damage-core cultivation::RAW_IV_VALUES`，
    /// ADR-327 离散域；单只最多 3 维非零）。显示**恒用原始域**（2026-11-17 用户裁定，
    /// 5 星 PVP 反解产出是公式档 [0,42,48,54,60]，装配方〔P3〕须先离散映射回原始档
    /// 再入此字段——禁止公式域/连续枚举值直达显示）。
    pub ivs: Vec<i32>,
}

/// B4：敌方单槽**反解信念配置面**（ADR-351 B4 双源仲裁批 · 2026-11-17）。
///
/// 与 [`EnemyConfigFact`]（单档完整配置）不同，本结构是引擎 stat_reverse 信念解集的
/// **配置面投影**：性格仍是候选集、个体是逐维区间。来源 = FFI `enemy_belief_summary`
/// 的 `configs`（natures + iv_ranges，公式档）——**装配方必须先把公式档上下界映射回
/// 原始档 {0,7,8,9,10}**（damage-core `raw_iv_from_effective`，stat_reverse 恒钉 5 星；
/// 某界映射 `None` ⇒ 该维区间整体置 `None`（无信息，不猜））再入本结构。
///
/// **仲裁不在本模块**：双源优先级（广场优先、反解完全收窄后接管、矛盾不出错值）
/// 单点在 `panel_truth::arbitrate_config`（L1-016）。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BeliefConfigFact {
    /// 性格候选（规范中文短名，如「固执」；装配方已由 ±stat key 对反查性格表归一；
    /// 空 = 信念无性格信息）。
    pub nature_names: Vec<String>,
    /// 个体六维区间（**原始档**；顺序 hp/物攻/魔攻/物防/魔防/速，与
    /// [`EnemyConfigFact::ivs`] 同序）。`(None, None)` = 该维无信息；
    /// `(Some(lo), Some(hi))` = 解集包络（含端点，lo ≤ hi）。
    pub iv_ranges: [(Option<i32>, Option<i32>); 6],
}

/// B5/B12：协议 buff 账单条（ADR-198/255 行的窄化；`displayable` 由采集层从 Rust
/// 既有判定透传——本模块不重写判定）。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BuffFact {
    /// 效果名（协议 buff 账 `name`；空串行被过滤）。
    pub name: String,
    /// 层数（协议 `stacks`）。
    pub stacks: i32,
    /// 呈现样式（`"stat_level"` = 属性等级，拆一层；其余入状态效果桶）。
    pub display_style: Option<String>,
    pub category: Option<String>,
    pub buff_id: Option<i64>,
    /// 旧服务端无 `displayable` 时的兜底位（ADR-255 D3）。
    pub hidden: bool,
    /// ADR-255 displayable 判定结果（Rust 既有单点，采集层透传）。
    pub displayable: bool,
}

/// B8：军师建议（引擎推荐动作；Android `AdviceUi.myRecommendation` 窄化）。
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AdvisorFact {
    /// 推荐动作名（空 = 无建议）。
    pub best_action: String,
    /// 胜率（0..1 小数；`None` = 未给 ⇒ 显示 `—`）。
    pub win_rate: Option<f64>,
}

/// B6：回合行动行事实（**字段名与 `protocol_rounds_json` 行契约逐字同名**——
/// snake_case，适配方可把该 JSON 的行原样塞进 PanelInput；P3 装配即搬运零改写）。
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", default)]
pub struct RoundRowFact {
    /// 行类型：`select` / `cast` / `damage` / `switch` / `death`。
    pub kind: String,
    /// `c2s` / `s2c` / `unknown`（读取时重投影后的方向）。
    pub direction: Option<String>,
    /// 施放者槽位（1..=6；0/null = 无）。
    pub slot: Option<u32>,
    pub actor_cluster: Option<i64>,
    pub target_cluster: Option<i64>,
    pub from_cluster: Option<i64>,
    pub to_cluster: Option<i64>,
    pub damage: Option<i64>,
    /// 伤害后 HP（`None` = 协议未带 ⇒ 不显「剩 N」）。
    pub hp_after: Option<i64>,
    /// 受害者侧别（`my`/`enemy`/`unknown`，按段基重投影）。
    pub target_side: Option<String>,
    /// 摘要文案（技能名等；已含跨端共享名表修正）。
    pub describe: Option<String>,
    /// 特殊标记（`trait` = 特性行；`forced` = 阵亡强制换人）。
    pub special: Option<String>,
    /// 人工修正整行文案（ADR-187 G20；非空 ⇒ 原样上屏）。
    pub text: Option<String>,
    pub skill_id: Option<i64>,
    pub turn: Option<u32>,
    pub t_wall_usec: Option<u64>,
}

/// B6：已收束回合桶（`closed[i] = {round, rows}`）。
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", default)]
pub struct RoundBucketFact {
    pub round: u32,
    pub rows: Vec<RoundRowFact>,
}

/// B6：名字回退链表（Kotlin `buildProtocolRounds` 名字链的输入面）。
///
/// 链序（权威）：`cluster_names`（含 roster 同簇覆写）> roster 行名 > creature 槽序名
/// （**仅侧别已知时**）> 名单（lineup）槽序名；全缺 ⇒ 空串（不猜，ADR-187 G15）。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RoundNameTables {
    /// 簇→名（Rust 单源 `cluster_names`：roster > 0x3bc 段槽数学 > creature）。
    pub cluster_names: Vec<ClusterNameFact>,
    /// roster 行（`clusterId>0` 且名非空的行会覆写同名簇条目——Kotlin 同款）。
    pub roster: Vec<RosterRowFact>,
    /// 我方 creature 槽序名。
    pub creature_my: Vec<String>,
    /// 敌方 creature 槽序名。
    pub creature_enemy: Vec<String>,
    /// 我方名单名（白名单串按空格拆好）。
    pub lineup_my: Vec<String>,
    /// 敌方名单名。
    pub lineup_enemy: Vec<String>,
}

/// 簇→名单条。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ClusterNameFact {
    pub cluster_id: i64,
    pub name: String,
}

/// roster 行窄化（Kotlin `ProtocolCaptureProbe.RosterRow` 子集）。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RosterRowFact {
    pub cluster_id: i64,
    /// 槽号 1..=6。
    pub slot: u32,
    /// `my` / `enemy`。
    pub side: String,
    pub name: String,
}

/// B6：回合动态输入（`protocol_rounds_json` 顶层形状 + 名字表 + 显示参数）。
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RoundsFact {
    /// 当前收束计数（= 已收束回合数）。
    pub round_no: u32,
    /// 已收束回合（旧→新）。
    pub closed: Vec<RoundBucketFact>,
    /// 本回合（未收束）行。
    pub current: Vec<RoundRowFact>,
    /// 取尾 N（显示参数；默认 12 = Android VPN `rounds.takeLast(12)`）。
    pub tail: Option<u32>,
    /// 名字回退链表。
    pub names: RoundNameTables,
}

// ─────────────────────────────────────────────────────────────────────────────
// 输出视图类型（PanelSnapshot v2 新字段的载荷）
// ─────────────────────────────────────────────────────────────────────────────

/// B2：敌方速度区间行（`速 a~b?` 族；`evidence` 供 panel_truth 定 source）。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedLineView {
    /// 全行显示串（含「速 」前缀；缺证 = `速 —`）。
    pub text: String,
    /// 证据来自哪一档：rows = 速度页行（信念/观测）；static = staticInfo 回退；none = 无证据。
    pub evidence: SpeedLineEvidence,
}

/// B2 证据档位。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpeedLineEvidence {
    /// E8 速度页行命中（obs 或理论区间）。
    Rows,
    /// staticInfo.speedLine 敌方条目。
    Static,
    /// 全缺（`速 —`）。
    #[default]
    None,
}

/// B3：单条伤害折算显示行（`text = None` = 该行不显示——调用方跳过）。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DamageLineView {
    pub name: Option<String>,
    pub text: Option<String>,
}

/// B4：敌方配置推断五槽（结构化；字符/图标语义不带，端上按 stat key 取图标）。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigRowView {
    /// 性格 + 维（引擎 stat key：`attack`/`magicAttack`…；`None` = 未解出）。
    pub nature_up: Option<String>,
    /// 性格 − 维。
    pub nature_down: Option<String>,
    /// 个体三槽（固定 3 槽；`None` = 未解出补 `?`；元素序 = ivs 解出序裁前 3）。
    pub iv_slots: Vec<Option<IvSlotView>>,
    /// 中文显示串（拍板1）：`物攻+/魔攻-｜物攻12 魔攻20 速?`；全未解 = `?/?｜? ? ?`。
    pub display: String,
}

/// B4：个体单槽。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IvSlotView {
    /// 引擎 stat key（hp/attack/magicAttack/defense/magicDefense/speed）。
    pub stat: String,
    pub value: i32,
}

/// B12：buff/印记 displayStyle 分桶结果（Android `BattleOverlayWindow.kt:761-859` 形态）。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuffBucketsView {
    /// `stat_level` 拆一层（属性等级，如「萌化-2」；label = 效果名）。
    pub stat_levels: Vec<BuffRowView>,
    /// 其余状态效果桶。
    pub status_effects: Vec<BuffRowView>,
}

/// B12：单条 buff 行。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuffRowView {
    pub label: String,
    pub stacks: i32,
    pub category: Option<String>,
    pub buff_id: Option<i64>,
}

/// B6：回合动态视图（输出 = 逐行显示串数组，拍板1）。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoundsView {
    pub round_no: u32,
    pub cards: Vec<RoundCardView>,
}

/// B6：单张回合卡。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoundCardView {
    pub round: u32,
    /// 本回合（未收束）卡。
    pub current: bool,
    /// 逐行显示串（空桶 = 单条「（本回合未采集到动作行）」留痕）。
    pub lines: Vec<String>,
}

// ─────────────────────────────────────────────────────────────────────────────
// 通用数值工具
// ─────────────────────────────────────────────────────────────────────────────

/// JS `Math.round` / Kotlin `roundToInt` 口径（floor(x + 0.5)；对正值 = 四舍五入）。
///
/// 速度 / 百分比 / 伤害全为正数域，与两端逐字一致；NaN 先经 [`num_or_zero`] 归零。
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// `Option<f64>` → 有限数（`None`/NaN → 0；TS `Number(sk.x ?? 0)` 同效 + NaN 防护）。
fn num_or_zero(v: Option<f64>) -> f64 {
    let v = v.unwrap_or(0.0);
    if v.is_finite() {
        v
    } else {
        0.0
    }
}

/// 取整后格式化为整数字符串（JS 模板字面量 `${Math.round(v)}` 形态）。
fn fmt_round(v: f64) -> String {
    format!("{}", js_round(v) as i64)
}

// ─────────────────────────────────────────────────────────────────────────────
// B2 · 敌方速度区间行（权威：TS displayText.ts enemySpeedRangeText + Android 行前缀）
// ─────────────────────────────────────────────────────────────────────────────

/// 敌方速度区间全行：**优先 E8 速度线**（按当前出战名匹配，唯一行兜底），
/// 观测已收窄 → 区间（等值不带 `~`）；只有理论区间 → 追加 `?`；无速度线行 →
/// 回落 staticInfo 敌方条目；全缺 → `速 —`。
///
/// 与 TS 的差异（TS 为**裸区间**，`速 ` 前缀由调用方拼）：本函数直出全行
/// `速 a~b?`（Android `speedLine` 全行句式 = ADR-351 表B B2 表述口径）。
pub fn enemy_speed_line(
    active_name: &str,
    rows: &[SpeedRowFact],
    static_enemy: Option<&StaticSpeedFact>,
) -> SpeedLineView {
    let row = rows
        .iter()
        .find(|r| matches!(&r.enemy_name, Some(n) if !n.is_empty() && n == active_name))
        .or_else(|| if rows.len() == 1 { rows.first() } else { None });
    if let Some(row) = row {
        // obs 已收窄（obsHi > 0 守卫 = BattleHud 2026-10-30 版）
        let obs_lo = row.enemy_obs_min;
        let obs_hi = row.enemy_obs_max;
        if let (Some(lo), Some(hi)) = (obs_lo, obs_hi) {
            if hi > 0.0 {
                let text = if js_round(lo) == js_round(hi) {
                    fmt_round(hi)
                } else {
                    format!("{}~{}", fmt_round(lo), fmt_round(hi))
                };
                return SpeedLineView { text: format!("速 {text}"), evidence: SpeedLineEvidence::Rows };
            }
        }
        // 理论区间：带 `?`（L1-019 不确定标注）
        let (lo, hi) = (num_or_zero(row.enemy_theory_min), num_or_zero(row.enemy_theory_max));
        if row.enemy_theory_min.is_some() && row.enemy_theory_max.is_some() && hi > 0.0 {
            let text = if js_round(lo) == js_round(hi) {
                format!("{}?", fmt_round(hi))
            } else {
                format!("{}~{}?", fmt_round(lo), fmt_round(hi))
            };
            return SpeedLineView { text: format!("速 {text}"), evidence: SpeedLineEvidence::Rows };
        }
    }
    // staticInfo 回退
    if let Some(e) = static_enemy {
        if e.speed > 0.0 {
            return SpeedLineView {
                text: format!("速 {}", fmt_round(e.speed)),
                evidence: SpeedLineEvidence::Static,
            };
        }
        if let (Some(lo), Some(hi)) = (e.speed_min, e.speed_max) {
            return SpeedLineView {
                text: format!("速 {}~{}?", fmt_round(lo), fmt_round(hi)),
                evidence: SpeedLineEvidence::Static,
            };
        }
    }
    SpeedLineView { text: "速 —".to_string(), evidence: SpeedLineEvidence::None }
}

// ─────────────────────────────────────────────────────────────────────────────
// B3 · 伤害区间 → 显示串（权威：TS displayText.ts 两口径，逐字移植）
// ─────────────────────────────────────────────────────────────────────────────

/// 口径① per=most/hpPct（技能池窗）：用「典型值 / 典型百分比」反推 1% 对应的绝对
/// 伤害再折算；`?` = 区间未收窄；空值 / 折算后上界 ≤0 ⇒ `None`（调用方不显示）。
pub fn damage_range_by_ratio(sk: &DamagePctFact) -> Option<String> {
    // ADR-444 D4.2：协议实测可作主值 ⇒ 协议优先（估算副行只在 tooltip/明细）。
    if let Some(observed) = sk.observed.filter(|v| *v > 0.0) {
        if sk.observed_usable != Some(false) {
            return Some(format!("实测{}", fmt_round(observed)));
        }
    }
    let max = num_or_zero(sk.max);
    if !(max > 0.0) {
        return None;
    }
    let hp_pct = num_or_zero(sk.hp_pct);
    let most = num_or_zero(sk.most_likely);
    let per = if hp_pct > 0.0 { most / hp_pct } else { 0.0 };
    let lo = js_round(num_or_zero(sk.min) * per) as i64;
    let hi = js_round(max * per) as i64;
    if !(hi > 0) {
        return None;
    }
    let uncertain = (hi - lo).abs() > 0;
    Some(format!("{lo}~{hi}{}", if uncertain { "?" } else { "" }))
}

/// 口径② 敌方 hpMax 口径（HUD 伤害 chips）：`min/max` 视为受击方 maxHP 百分比；
/// hpMax 未知（≤0）⇒ 退回百分比显示（带 `%`）；区间未收窄（百分比差 > 0.5）⇒ 尾缀 `?`；
/// 上界非正 ⇒ `None`。
pub fn damage_range_by_hp_max(sk: &DamagePctFact, defender_hp_max: i64) -> Option<String> {
    // ADR-444 D4.2：协议实测可作主值 ⇒ 协议优先（HUD 伤害 chips）。
    if let Some(observed) = sk.observed.filter(|v| *v > 0.0) {
        if sk.observed_usable != Some(false) {
            return Some(format!("实测{}", fmt_round(observed)));
        }
    }
    let min_pct = num_or_zero(sk.min);
    let max_pct = num_or_zero(sk.max);
    if !(max_pct > 0.0) {
        return None;
    }
    let uncertain = (max_pct - min_pct).abs() > 0.5;
    let suffix = if uncertain { "?" } else { "" };
    if defender_hp_max > 0 {
        Some(format!(
            "{}~{}{}",
            fmt_round(min_pct / 100.0 * defender_hp_max as f64),
            fmt_round(max_pct / 100.0 * defender_hp_max as f64),
            suffix
        ))
    } else {
        Some(format!("{}~{}%{}", fmt_round(min_pct), fmt_round(max_pct), suffix))
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// B4 · 敌方配置推断五槽（权威：Android HudController.kt:691-724 图标化前语义）
//
// 双源仲裁批（ADR-351 B4 · 2026-11-17 用户拍板「广场优先、反解收窄后接管」）：
// 本函数只负责「单档完整配置 → 五槽成文」；**选哪一源**（plaza / belief / none）
// 由 `panel_truth::arbitrate_config` 单点裁决（L1-016，两端禁止各自仲裁）。
// ─────────────────────────────────────────────────────────────────────────────

/// `EnemyPetConfig.ivs` 六维顺序 → 引擎 stat key（HudController「hp/物攻/魔攻/物防/魔防/速」）。
const IV_STAT_KEYS: [&str; 6] = ["hp", "attack", "magicAttack", "defense", "magicDefense", "speed"];

/// 引擎 stat key → 六维中文名（Android `STAT_ICON` / `STAT_KEY_ICON` 表的中文面）。
const STAT_KEY_CN: [(&str, &str); 6] = [
    ("hp", "生命"),
    ("attack", "物攻"),
    ("defense", "物防"),
    ("magicAttack", "魔攻"),
    ("magicDefense", "魔防"),
    ("speed", "速度"),
];

fn stat_key_cn(key: &str) -> &str {
    STAT_KEY_CN
        .iter()
        .find(|(k, _)| *k == key)
        .map(|(_, cn)| *cn)
        .unwrap_or("")
}

/// 配置五槽成文：性格 ± 方向（lineup-code 性格表：名 → id → ±stat key）+ IV 三槽
/// （`ivs>0` 的维度按序裁前 3、不足补空）。**行恒在**（未解出补 `?`，
/// 2026-11-11 用户裁决固定槽位制）。IV 值域契约见 [`EnemyConfigFact::ivs`]
/// （原始档 {0,7,8,9,10}，ADR-327）。
pub fn config_row(cfg: Option<&EnemyConfigFact>) -> ConfigRowView {
    // 性格：名非空 → id → ±方向（Android 链 natureNameToId → natureIdToModifier；
    // 任一环失败 = 未解出，不猜）。
    let modifier = cfg
        .and_then(|c| c.nature_name.as_deref())
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .and_then(loy_showdown_lineup_code::nature_name_to_id)
        .and_then(loy_showdown_lineup_code::nature_id_to_modifier);
    let (nature_up, nature_down) = match &modifier {
        Some((up, down)) => (Some(up.clone()), Some(down.clone())),
        None => (None, None),
    };
    // 个体三槽：ivs>0 的维度（≤3，游戏规则上限），不足三槽补 None（不裁掉、不重排）。
    let solved: Vec<IvSlotView> = cfg
        .map(|c| {
            c.ivs
                .iter()
                .enumerate()
                .filter_map(|(i, v)| {
                    let key = IV_STAT_KEYS.get(i).copied()?;
                    (*v > 0).then(|| IvSlotView { stat: key.to_string(), value: *v })
                })
                .take(3)
                .collect()
        })
        .unwrap_or_default();
    let mut iv_slots: Vec<Option<IvSlotView>> = solved.into_iter().map(Some).collect();
    while iv_slots.len() < 3 {
        iv_slots.push(None);
    }
    // 中文显示串（新句式，两端无文本先例——Android 为图标渲染；语义 = 图标行的文字投影）：
    // `物攻+/魔攻-｜物攻12 魔攻20 速?`；全未解 = `?/?｜? ? ?`。
    let nature_seg = match (&nature_up, &nature_down) {
        (Some(up), Some(down)) => {
            format!("{}+/{}-", stat_key_cn(up), stat_key_cn(down))
        }
        _ => "?/?".to_string(),
    };
    let iv_seg = iv_slots
        .iter()
        .map(|slot| match slot {
            Some(s) => format!("{}{}", stat_key_cn(&s.stat), s.value),
            None => "?".to_string(),
        })
        .collect::<Vec<_>>()
        .join(" ");
    ConfigRowView {
        nature_up,
        nature_down,
        iv_slots,
        display: format!("{nature_seg}｜{iv_seg}"),
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// B5 · 冻结层数 + HP 拼串（权威：Android HudController.kt:957-981）
// ─────────────────────────────────────────────────────────────────────────────

/// 冻结层数：协议状态效果里首个『冻结/冰冻』条目的 stacks（无/≤0 = 0；L1-019 不猜）。
pub fn frozen_layers(buffs: &[BuffFact]) -> i32 {
    buffs
        .iter()
        .find(|b| b.name.contains("冻结") || b.name.contains("冰冻"))
        .and_then(|b| (b.stacks > 0).then_some(b.stacks))
        .unwrap_or(0)
}

/// 百分比文本（Android `hpText(hpPercent)`）：`None`/负值 ⇒ `—`。
fn pct_text(pct: Option<f64>) -> String {
    match pct {
        Some(p) if p >= 0.0 => format!("{}%", fmt_round(p)),
        _ => "—".to_string(),
    }
}

/// HP 百分比推导：`hp`/`hpMax` 均已知且 `hpMax>0` ⇒ `hp*100/hpMax`，否则 `None`。
///
/// Android 读 `pet.hpPercent` 现成字段；面板契约里它是 hp/hpMax 的确定性推导
/// （L1-018：不收引擎可推导值），口径一致（`liveHp*100.0/maxHp`）。
fn derive_pct(hp: Option<i64>, hp_max: Option<i64>) -> Option<f64> {
    match (hp, hp_max) {
        (Some(h), Some(m)) if m > 0 => Some(h as f64 * 100.0 / m as f64),
        _ => None,
    }
}

/// 我方 HP 全行（R2-3 口径）： sane（`max∈1..999_999 && hp∈1..max`）⇒ `2层冻结/85/333`；
/// 否则退百分比 `2层冻结/85%`（百分比缺 ⇒ `—`，不造数）。
pub fn my_hp_line(hp: Option<i64>, hp_max: Option<i64>, frozen: i32) -> String {
    let prefix = if frozen > 0 { format!("{frozen}层冻结/") } else { String::new() };
    let sane = matches!((hp, hp_max), (Some(h), Some(m)) if (1..=999_999).contains(&m) && (1..=m).contains(&h));
    if sane {
        let (h, m) = (hp.unwrap(), hp_max.unwrap());
        format!("{prefix}{h}/{m}")
    } else {
        format!("{prefix}{}", pct_text(derive_pct(hp, hp_max)))
    }
}

/// 敌方 HP 全行（R2-3：只显百分比）： `4层冻结/15%/100%`；无冻结 = 裸百分比。
pub fn enemy_hp_line(hp: Option<i64>, hp_max: Option<i64>, frozen: i32) -> String {
    let pct = pct_text(derive_pct(hp, hp_max));
    if frozen > 0 {
        format!("{frozen}层冻结/{pct}/100%")
    } else {
        pct
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// B6 · 回合动态中文文案（句式权威：TS protocolTruthFeed；名字链/留痕/取尾：Kotlin VPN）
// ─────────────────────────────────────────────────────────────────────────────

/// 侧别中文前缀（TS `sidePrefix`：my ⇒ 我方 / enemy ⇒ 敌方 / unknown ⇒ 空）。
fn side_prefix(side: &str) -> &'static str {
    match side {
        "my" | "c2s" | "我方" => "我方",
        "enemy" | "s2c" | "敌方" => "敌方",
        _ => "",
    }
}

/// 簇号 → 槽号（Kotlin `slotOf`：1..=6 → n；401..=406 → n-400；其余 None）。
fn slot_of(cluster: i64) -> Option<i32> {
    match cluster {
        1..=6 => Some(cluster as i32),
        401..=406 => Some((cluster - 400) as i32),
        _ => None,
    }
}

/// 名字回退链（Kotlin `nameOf`，逐字）：簇名表（含 roster 覆写）> roster 行 >
/// creature 槽序名（仅侧别已知）> 名单槽序名；全缺 ⇒ 空。
fn name_of(cluster: Option<i64>, side_hint: &str, t: &RoundNameTables) -> String {
    let Some(cluster) = cluster else { return String::new() };
    // 簇名表 = cluster_names ⊕ roster 覆写（Kotlin：roster 行 clusterId>0 且名非空 ⇒
    // 同簇覆盖 clusterNamesAll；先查覆写再查底表）。
    let roster_row = t.roster.iter().find(|r| r.cluster_id == cluster);
    let merged_name = t
        .roster
        .iter()
        .filter(|r| r.cluster_id > 0 && !r.name.is_empty())
        .find(|r| r.cluster_id == cluster)
        .map(|r| r.name.as_str())
        .or_else(|| {
            t.cluster_names
                .iter()
                .find(|c| c.cluster_id == cluster)
                .map(|c| c.name.as_str())
        })
        .filter(|n| !n.is_empty());
    if let Some(name) = merged_name {
        return name.to_string();
    }
    let slot = roster_row
        .map(|r| r.slot as i32)
        .or_else(|| slot_of(cluster))
        .unwrap_or(0);
    if slot < 1 {
        return String::new();
    }
    let hint = match side_hint {
        "my" | "我方" | "c2s" => "my",
        "enemy" | "敌方" | "s2c" => "enemy",
        _ => "",
    };
    let side = if hint.is_empty() {
        roster_row.map(|r| r.side.as_str()).unwrap_or("")
    } else {
        hint
    };
    let idx = (slot - 1) as usize;
    if side == "my" || side == "enemy" {
        let (creatures, lineup) = if side == "my" {
            (&t.creature_my, &t.lineup_my)
        } else {
            (&t.creature_enemy, &t.lineup_enemy)
        };
        if let Some(name) = creatures.get(idx).filter(|n| !n.is_empty()) {
            return name.clone();
        }
        if let Some(name) = lineup.get(idx).filter(|n| !n.is_empty()) {
            return name.clone();
        }
    }
    String::new()
}

/// 单行成文（句式权威 TS；名字链/占位回退 Kotlin——分歧见 ADR-351 P2 分歧登记表）。
fn format_row(row: &RoundRowFact, t: &RoundNameTables) -> String {
    let direction = row.direction.as_deref().unwrap_or("");
    let side_label = side_prefix(direction);
    match row.kind.as_str() {
        // cast：`我方迪莫 使用了【火焰喷发】` / 特性行 `我方X 触发特性【Y】`
        //（TS 模板串逐字：`{前缀}{名 }动词【名】`——动词与【】之间**无空格**；
        //  Kotlin VPN `joinToString(" ")` 实际产出多一个空格（`使用了 【X】`），
        //  权威端 = TS（1.0.19 稳定链），Kotlin 差异登记 P3 对齐检查表）。
        "cast" => {
            let slot = row.slot.unwrap_or(0) as usize;
            let slot_fallback = if slot >= 1 {
                let idx = slot - 1;
                let species = t
                    .roster
                    .iter()
                    .find(|r| r.side == side_label_raw(direction) && r.slot as usize == idx + 1)
                    .map(|r| r.name.as_str())
                    .filter(|n| !n.is_empty());
                match direction {
                    "c2s" => species
                        .map(str::to_string)
                        .or_else(|| t.lineup_my.get(idx).filter(|n| !n.is_empty()).cloned())
                        .unwrap_or_default(),
                    "s2c" => species
                        .map(str::to_string)
                        .or_else(|| t.lineup_enemy.get(idx).filter(|n| !n.is_empty()).cloned())
                        .unwrap_or_default(),
                    _ => String::new(),
                }
            } else {
                String::new()
            };
            let actor_name = {
                let n = name_of(row.actor_cluster, side_label, t);
                if n.is_empty() { slot_fallback } else { n }
            };
            let verb = if row.special.as_deref() == Some("trait") { "触发特性" } else { "使用了" };
            let describe = row.describe.as_deref().unwrap_or("").trim();
            // TS：`${pre}${pet ? pet+' ' : ' '}${verb}【${name}】`——侧别与名字双空时
            // 残留一个前导空格（模板串字面量）；按显示串卫生裁掉（登记分歧）。
            let actor_seg = if actor_name.is_empty() {
                " ".to_string()
            } else {
                format!("{actor_name} ")
            };
            format!("{side_label}{actor_seg}{verb}【{describe}】")
                .trim_start()
                .to_string()
        }
        // damage：`我方迪莫 受到 34 伤害（剩 289）`（受击方前缀；未揭示槽按段位
        // 退化 `敌方2（未揭示）`——2026-11-10 用户口径，禁止簇号上屏）。
        "damage" => {
            let target_side = row
                .target_side
                .as_deref()
                .filter(|s| !s.is_empty())
                .map(|s| if s == "my" || s == "我方" || s == "c2s" { "my" } else if s == "enemy" || s == "敌方" || s == "s2c" { "enemy" } else { "" })
                .unwrap_or_else(|| {
                    t.roster
                        .iter()
                        .find(|r| row.target_cluster == Some(r.cluster_id) && !r.side.is_empty())
                        .map(|r| r.side.as_str())
                        .unwrap_or("")
                });
            let target_label_side = side_prefix(target_side);
            let target_name = name_of(row.target_cluster, target_label_side, t);
            let cluster = row.target_cluster.unwrap_or(0);
            let label = if !target_name.is_empty() {
                format!("{target_label_side}{target_name}")
            } else if target_side == "enemy" && (401..=406).contains(&cluster) {
                format!("敌方{}（未揭示）", cluster - 400)
            } else if target_side == "my" && (1..=9).contains(&cluster) {
                format!("我方{cluster}（未揭示）")
            } else {
                "未知目标".to_string()
            };
            let damage = row.damage.unwrap_or(0);
            let hp_part = match row.hp_after {
                Some(n) if n >= 0 => format!("（剩 {n}）"),
                _ => String::new(),
            };
            format!("{label} 受到 {damage} 伤害{hp_part}")
        }
        // switch：`我方 A → B（换人）` / `（换人·阵亡强制）`（TS 句式：侧别后有空格）。
        "switch" => {
            let from = {
                let n = name_of(row.from_cluster, side_label, t);
                if n.is_empty() { "?".to_string() } else { n }
            };
            let to = {
                let n = name_of(row.to_cluster, side_label, t);
                if n.is_empty() { "?".to_string() } else { n }
            };
            let suffix = if row.special.as_deref() == Some("forced") {
                "（换人·阵亡强制）"
            } else {
                "（换人）"
            };
            format!("{side_label} {from} → {to}{suffix}")
        }
        // death：`敌方乌拉塔 阵亡`（名缺 ⇒ `槽N`/`精灵` 兜底，Kotlin）。
        "death" => {
            let target_side = row
                .target_side
                .as_deref()
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| {
                    t.roster
                        .iter()
                        .find(|r| row.target_cluster == Some(r.cluster_id) && !r.side.is_empty())
                        .map(|r| r.side.as_str())
                        .unwrap_or("")
                });
            let label = side_prefix(target_side);
            let target_name = name_of(row.target_cluster, label, t);
            let dead = if !target_name.is_empty() {
                target_name
            } else {
                row.target_cluster
                    .and_then(slot_of)
                    .map(|s| format!("槽{s}"))
                    .unwrap_or_else(|| "精灵".to_string())
            };
            format!("{label}{dead} 阵亡")
        }
        // 其余（select 等）：`侧别 摘要`（Kotlin default 分支）。
        _ => {
            let describe = row.describe.as_deref().unwrap_or("").trim();
            [side_label.to_string(), describe.to_string()]
                .into_iter()
                .filter(|seg| !seg.is_empty())
                .collect::<Vec<_>>()
                .join(" ")
        }
    }
}

/// direction → 原始侧别键（roster 匹配用）。
fn side_label_raw(direction: &str) -> &'static str {
    match direction {
        "c2s" => "my",
        "s2c" => "enemy",
        _ => "",
    }
}

/// 回合动态视图成文（输入 = `protocol_rounds_json` 形状 + 名字表）。
///
/// - 已收束空桶 ⇒ 单条 `（本回合未采集到动作行）`（ADR-243 显式留痕，不隐瞒漏采）；
/// - 本回合（current）非空才追加，卡号 = `round_no + 1`；
/// - 取尾 N（默认 12 = Android VPN `takeLast(12)`；输入 `tail` 可覆写）；
/// - 人工修正行（`text` 非空）原样上屏（ADR-187 G20）。
pub fn build_rounds_view(fact: &RoundsFact) -> RoundsView {
    let format_one = |row: &RoundRowFact| -> String {
        if let Some(text) = row.text.as_deref() {
            if !text.trim().is_empty() {
                return text.to_string();
            }
        }
        format_row(row, &fact.names)
    };
    let mut cards: Vec<RoundCardView> = fact
        .closed
        .iter()
        .map(|bucket| {
            let lines = if bucket.rows.is_empty() {
                vec!["（本回合未采集到动作行）".to_string()]
            } else {
                bucket.rows.iter().map(format_one).collect()
            };
            RoundCardView { round: bucket.round, current: false, lines }
        })
        .collect();
    if !fact.current.is_empty() {
        cards.push(RoundCardView {
            round: fact.round_no + 1,
            current: true,
            lines: fact.current.iter().map(format_one).collect(),
        });
    }
    let tail = fact.tail.unwrap_or(12) as usize;
    if cards.len() > tail {
        cards.drain(..cards.len() - tail);
    }
    RoundsView { round_no: fact.round_no, cards }
}

// ─────────────────────────────────────────────────────────────────────────────
// B8 · 军师行（权威：Android HudController.kt:742-751）
// ─────────────────────────────────────────────────────────────────────────────

/// 军师行：`建议 {bestAction} · 胜率 {winRate%}`；动作空白 ⇒ `None`（行不显示）；
/// 胜率缺 ⇒ `—`；胜率百分比 = `(w*100)` 取整（Kotlin `(it * 100).roundToInt()`）。
pub fn advisor_line_text(a: &AdvisorFact) -> Option<String> {
    let action = a.best_action.trim();
    if action.is_empty() {
        return None;
    }
    let rate = match a.win_rate {
        Some(w) if w.is_finite() => format!("{}%", js_round(w * 100.0) as i64),
        _ => "—".to_string(),
    };
    Some(format!("建议 {action} · 胜率 {rate}"))
}


#[cfg(test)]
mod tests {
    use super::*;

    // ── B2 · 速度区间行（权威：TS displayText.ts + Android 行前缀）──

    fn speed_row(
        name: Option<&str>,
        obs: (Option<f64>, Option<f64>),
        theory: (Option<f64>, Option<f64>),
    ) -> SpeedRowFact {
        SpeedRowFact {
            enemy_name: name.map(str::to_string),
            enemy_obs_min: obs.0,
            enemy_obs_max: obs.1,
            enemy_theory_min: theory.0,
            enemy_theory_max: theory.1,
        }
    }

    #[test]
    fn speed_obs_range_prefers_rows_without_question_mark() {
        // obs 已收窄：区间不带 `?`。
        let rows = vec![speed_row(Some("乌拉塔"), (Some(88.2), Some(104.4)), (None, None))];
        let v = enemy_speed_line("乌拉塔", &rows, None);
        assert_eq!(v.text, "速 88~104");
        assert_eq!(v.evidence, SpeedLineEvidence::Rows);
    }

    #[test]
    fn speed_obs_equal_after_rounding_drops_separator() {
        // 88.4 与 88.2 取整后同为 88 ⇒ 单值（TS `Math.round(lo)===Math.round(hi)` 口径）。
        let rows = vec![speed_row(Some("乌拉塔"), (Some(88.2), Some(88.4)), (None, None))];
        assert_eq!(enemy_speed_line("乌拉塔", &rows, None).text, "速 88");
    }

    #[test]
    fn speed_theory_only_appends_question_mark() {
        let rows = vec![speed_row(Some("乌拉塔"), (None, None), (Some(90.0), Some(110.0)))];
        let v = enemy_speed_line("乌拉塔", &rows, None);
        assert_eq!(v.text, "速 90~110?");
        // 理论等值：`速 110?`（带 ?，单值无 ~）
        let rows = vec![speed_row(Some("乌拉塔"), (None, None), (Some(110.0), Some(110.0)))];
        assert_eq!(enemy_speed_line("乌拉塔", &rows, None).text, "速 110?");
    }

    #[test]
    fn speed_row_match_by_active_name_with_unique_fallback() {
        // 多行时按当前出战名匹配；唯一行兜底（TS `rows.length === 1` 口径）。
        let rows = vec![
            speed_row(Some("甲"), (Some(10.0), Some(20.0)), (None, None)),
            speed_row(Some("乌拉塔"), (Some(30.0), Some(40.0)), (None, None)),
        ];
        assert_eq!(enemy_speed_line("乌拉塔", &rows, None).text, "速 30~40");
        let single = vec![speed_row(Some("别人"), (Some(10.0), Some(20.0)), (None, None))];
        assert_eq!(enemy_speed_line("乌拉塔", &single, None).text, "速 10~20");
        // 多行无名匹配 ⇒ 不取首行，走后续回退
        assert_eq!(enemy_speed_line("不存在", &rows, None).text, "速 —");
    }

    #[test]
    fn speed_static_fallback_and_dash_terminus() {
        // staticInfo：speed>0 直出（无 ?）；仅 min/max 带 ?
        let st = StaticSpeedFact { speed: 0.0, speed_min: Some(90.0), speed_max: Some(110.0) };
        assert_eq!(enemy_speed_line("", &[], Some(&st)).text, "速 90~110?");
        let st2 = StaticSpeedFact { speed: 98.6, ..Default::default() };
        assert_eq!(enemy_speed_line("", &[], Some(&st2)).text, "速 99");
        // 全缺 ⇒ `速 —`
        let v = enemy_speed_line("", &[], None);
        assert_eq!(v.text, "速 —");
        assert_eq!(v.evidence, SpeedLineEvidence::None);
        // 行存在但 obs/theory 均无效（hi≤0）⇒ 也走 static 回退（TS obs/theory >0 守卫）
        let rows = vec![speed_row(Some("乌拉塔"), (Some(0.0), Some(0.0)), (Some(0.0), Some(0.0)))];
        assert_eq!(enemy_speed_line("乌拉塔", &rows, Some(&st2)).text, "速 99");
    }

    // ── B3 · 伤害折算（权威：TS damageRangeByRatio / damageRangeByHpMax）──

    #[test]
    fn damage_ratio_uses_most_over_hp_pct() {
        // per = most/hpPct = 200/25% = 8/1%；lo=12%*8=96，hi=25%*8=200 ⇒ 未收窄带 ?
        let sk = DamagePctFact {
            min: Some(12.0),
            max: Some(25.0),
            most_likely: Some(200.0),
            hp_pct: Some(25.0),
            ..Default::default()
        };
        assert_eq!(damage_range_by_ratio(&sk).unwrap(), "96~200?");
        // 区间收窄（min==max）⇒ 无 ?
        let sk2 = DamagePctFact { min: Some(25.0), max: Some(25.0), ..sk.clone() };
        assert_eq!(damage_range_by_ratio(&sk2).unwrap(), "200~200");
    }

    #[test]
    fn damage_ratio_nulls_when_max_not_positive() {
        // max≤0 ⇒ None（调用方不显示）；折算后 hi≤0 同理
        assert_eq!(damage_range_by_ratio(&DamagePctFact::default()), None);
        let sk = DamagePctFact {
            min: Some(0.0),
            max: Some(10.0),
            most_likely: Some(0.0),
            hp_pct: Some(25.0),
            ..Default::default()
        };
        assert_eq!(damage_range_by_ratio(&sk), None);
    }

    #[test]
    fn damage_hp_max_converts_to_absolute() {
        // hpMax 折算：min/max 视为受击方 maxHP 百分比（18%*400=72，26%*400=104）
        let sk = DamagePctFact { min: Some(18.0), max: Some(26.0), ..Default::default() };
        assert_eq!(damage_range_by_hp_max(&sk, 400).unwrap(), "72~104?");
        // 百分比差恰 0.5 ⇒ 未收窄阈值**不含** 0.5（TS `> 0.5` 严格大于，两档极性）
        let eq = DamagePctFact { min: Some(25.5), max: Some(26.0), ..Default::default() };
        assert_eq!(damage_range_by_hp_max(&eq, 400).unwrap(), "102~104");
        let gt = DamagePctFact { min: Some(25.4), max: Some(26.0), ..Default::default() };
        assert_eq!(damage_range_by_hp_max(&gt, 400).unwrap(), "102~104?");
    }

    #[test]
    fn damage_hp_max_zero_falls_back_to_percent() {
        // hpMax 未知（≤0）⇒ 退百分比显示（带 %）
        let sk = DamagePctFact { min: Some(18.0), max: Some(26.0), ..Default::default() };
        assert_eq!(damage_range_by_hp_max(&sk, 0).unwrap(), "18~26%?");
        // 上界非正 ⇒ None
        let bad = DamagePctFact { min: Some(0.0), max: Some(0.0), ..Default::default() };
        assert_eq!(damage_range_by_hp_max(&bad, 400), None);
    }

    /// ADR-444 D4.2：协议实测可作主值 ⇒ 两条折算口径都以实测为准；亡宠实测不作主值。
    #[test]
    fn observed_damage_overrides_estimate_when_usable() {
        let sk = DamagePctFact {
            min: Some(18.0),
            max: Some(26.0),
            most_likely: Some(100.0),
            hp_pct: Some(25.0),
            observed: Some(296.0),
            observed_label: Some("实测 296（R3，对火神）".into()),
            observed_usable: Some(true),
            ..Default::default()
        };
        assert_eq!(damage_range_by_hp_max(&sk, 400).unwrap(), "实测296");
        assert_eq!(damage_range_by_ratio(&sk).unwrap(), "实测296");
        let dead = DamagePctFact { observed_usable: Some(false), ..sk.clone() };
        assert_eq!(damage_range_by_hp_max(&dead, 400).unwrap(), "72~104?");
        assert_eq!(damage_range_by_ratio(&dead).unwrap(), "72~104?");
    }

    // ── B4 · 配置五槽（权威：Android HudController 691-724）──

    #[test]
    fn config_row_solves_nature_and_ivs() {
        // 固执 = 物攻+ 魔攻-（lineup-code 表）；ivs 六维序 hp/物攻/魔攻/物防/魔防/速，
        // >0 的维度按序裁前 3。**测试值必须在原始档 {0,7,8,9,10} 域内**
        // （ADR-327；2026-11-17 用户裁定显示恒用原始域——曾误用编造值 30/25/15）。
        let cfg = EnemyConfigFact {
            nature_name: Some("固执".into()),
            ivs: vec![8, 7, 9, 0, 0, 0],
        };
        let v = config_row(Some(&cfg));
        assert_eq!(v.nature_up.as_deref(), Some("attack"));
        assert_eq!(v.nature_down.as_deref(), Some("magicAttack"));
        assert_eq!(v.iv_slots.len(), 3);
        assert_eq!(v.iv_slots[0].as_ref().map(|s| (s.stat.as_str(), s.value)), Some(("hp", 8)));
        assert_eq!(v.iv_slots[1].as_ref().map(|s| (s.stat.as_str(), s.value)), Some(("attack", 7)));
        assert_eq!(
            v.iv_slots[2].as_ref().map(|s| (s.stat.as_str(), s.value)),
            Some(("magicAttack", 9))
        );
        assert_eq!(v.display, "物攻+/魔攻-｜生命8 物攻7 魔攻9");
    }

    #[test]
    fn config_row_pads_ivs_to_three_slots() {
        // 仅 1 维解出 ⇒ 解出槽**前置**、空槽补尾（Android `solved.take(3)` + 尾部补 null）。
        // 值在原始档 {0,7,8,9,10} 域内（ADR-327）。
        let cfg = EnemyConfigFact { nature_name: None, ivs: vec![0, 0, 0, 0, 0, 9] };
        let v = config_row(Some(&cfg));
        assert_eq!(v.iv_slots[0].as_ref().map(|s| (s.stat.as_str(), s.value)), Some(("speed", 9)));
        assert!(v.iv_slots[1].is_none());
        assert!(v.iv_slots[2].is_none());
        assert_eq!(v.display, "?/?｜速度9 ? ?");
    }

    #[test]
    fn config_row_all_unknown_renders_five_question_marks() {
        // 输入无配置（或性格表外名）⇒ 五槽全 ?（行恒在，2026-11-11 固定槽位制）
        let v = config_row(None);
        assert_eq!(v.display, "?/?｜? ? ?");
        let unknown_nature = EnemyConfigFact { nature_name: Some("表外性格".into()), ivs: vec![] };
        let v2 = config_row(Some(&unknown_nature));
        assert_eq!(v2.nature_up, None);
        assert_eq!(v2.display, "?/?｜? ? ?");
    }

    // ── B5 · 冻结 + HP 拼串（权威：Android HudController 957-981）──

    fn buff(name: &str, stacks: i32) -> BuffFact {
        BuffFact { name: name.into(), stacks, ..Default::default() }
    }

    #[test]
    fn frozen_layers_reads_first_freeze_entry_positive_stacks_only() {
        // 『冻结/冰冻』条目 stacks；≤0 或无条目 ⇒ 0（L1-019 不猜）
        assert_eq!(frozen_layers(&[buff("冻结", 2)]), 2);
        assert_eq!(frozen_layers(&[buff("深层冰冻", 4)]), 4);
        assert_eq!(frozen_layers(&[buff("灼烧", 3), buff("冻结", 0)]), 0);
        assert_eq!(frozen_layers(&[]), 0);
    }

    #[test]
    fn my_hp_line_absolute_when_sane_and_percent_fallback() {
        // sane：max∈1..999_999 且 hp∈1..max
        assert_eq!(my_hp_line(Some(85), Some(333), 0), "85/333");
        assert_eq!(my_hp_line(Some(85), Some(333), 2), "2层冻结/85/333");
        // 非 sane（hp>max）⇒ 退百分比
        assert_eq!(my_hp_line(Some(400), Some(333), 0), "120%");
        // hp 未知 ⇒ 百分比也未知 ⇒ `—`（不造数）
        assert_eq!(my_hp_line(None, Some(333), 0), "—");
        assert_eq!(my_hp_line(Some(85), None, 1), "1层冻结/—");
    }

    #[test]
    fn enemy_hp_line_is_percent_only() {
        assert_eq!(enemy_hp_line(Some(50), Some(333), 4), "4层冻结/15%/100%");
        assert_eq!(enemy_hp_line(Some(50), Some(333), 0), "15%");
        assert_eq!(enemy_hp_line(None, None, 0), "—");
    }

    // ── B6 · 回合文案（句式权威 TS；名字链 Kotlin）──

    fn names() -> RoundNameTables {
        RoundNameTables {
            cluster_names: vec![ClusterNameFact { cluster_id: 401, name: "乌拉塔".into() }],
            roster: vec![
                RosterRowFact { cluster_id: 1, slot: 1, side: "my".into(), name: "迪莫".into() },
                RosterRowFact {
                    cluster_id: 401,
                    slot: 1,
                    side: "enemy".into(),
                    name: "乌拉塔".into(),
                },
            ],
            creature_my: vec!["迪莫".into()],
            creature_enemy: vec!["乌拉塔".into()],
            lineup_my: vec!["我方替补".into()],
            lineup_enemy: vec![],
        }
    }

    fn row(kind: &str, direction: &str) -> RoundRowFact {
        RoundRowFact { kind: kind.into(), direction: Some(direction.into()), ..Default::default() }
    }

    #[test]
    fn cast_line_matches_ts_sentence() {
        // 簇名命中 ⇒ `我方迪莫 使用了【火焰喷发】`
        let mut r = row("cast", "c2s");
        r.actor_cluster = Some(1);
        r.describe = Some("火焰喷发".into());
        assert_eq!(format_row(&r, &names()), "我方迪莫 使用了【火焰喷发】");
        // 特性行动词 = 触发特性
        r.special = Some("trait".into());
        assert_eq!(format_row(&r, &names()), "我方迪莫 触发特性【火焰喷发】");
    }

    #[test]
    fn cast_name_falls_back_through_creature_and_lineup() {
        // 簇名表无该簇 ⇒ roster 行 > creature 槽序 > 名单槽序（Kotlin 链）；全缺 ⇒ 空名
        let mut r = row("cast", "c2s");
        r.actor_cluster = Some(2); // 无簇名、无 roster 行；slot_of(2)=2 ⇒ 两表槽 2 均缺
        r.slot = Some(2);
        r.describe = Some("X".into());
        // 侧别已知而名字空 ⇒ TS 模板串：`我方 使用了【X】`（前缀与动词间单个空格）
        assert_eq!(format_row(&r, &names()), "我方 使用了【X】");
        // slot=1：creature_my[0] 命中（Kotlin 链 creature 先于名单）
        let mut r2 = row("cast", "c2s");
        r2.actor_cluster = Some(999);
        r2.slot = Some(1);
        r2.describe = Some("X".into());
        assert_eq!(format_row(&r2, &names()), "我方迪莫 使用了【X】");
        // creature 与 roster 槽行均缺 ⇒ 名单槽序兜底（lineup_my[0]）
        let mut t = names();
        t.creature_my = vec![];
        t.roster.retain(|r| r.side != "my");
        let mut r3 = row("cast", "c2s");
        r3.actor_cluster = Some(999);
        r3.slot = Some(1);
        r3.describe = Some("X".into());
        assert_eq!(format_row(&r3, &t), "我方我方替补 使用了【X】");
    }

    #[test]
    fn damage_line_matches_ts_sentence_with_unrevealed_fallback() {
        let t = names();
        // 有名有剩血：`我方迪莫 受到 34 伤害（剩 289）`
        let mut r = row("damage", "s2c");
        r.target_cluster = Some(1);
        r.target_side = Some("my".into());
        r.damage = Some(34);
        r.hp_after = Some(289);
        assert_eq!(format_row(&r, &t), "我方迪莫 受到 34 伤害（剩 289）");
        // hp_after 缺（None/负）⇒ 无「剩」段
        r.hp_after = None;
        assert_eq!(format_row(&r, &t), "我方迪莫 受到 34 伤害");
        // 未揭示槽（敌方段 402，无名字）⇒ 禁止簇号上屏（2026-11-10 用户口径）
        let mut u = row("damage", "c2s");
        u.target_cluster = Some(402);
        u.target_side = Some("enemy".into());
        u.damage = Some(10);
        let t2 = RoundNameTables::default();
        assert_eq!(format_row(&u, &t2), "敌方2（未揭示） 受到 10 伤害");
        // 全缺 ⇒ 未知目标
        let mut w = row("damage", "unknown");
        w.target_cluster = Some(999);
        w.damage = Some(7);
        assert_eq!(format_row(&w, &t2), "未知目标 受到 7 伤害");
    }

    #[test]
    fn switch_and_death_lines_match_ts_sentence() {
        let t = names();
        let mut r = row("switch", "c2s");
        r.from_cluster = Some(1);
        r.to_cluster = Some(2);
        assert_eq!(format_row(&r, &t), "我方 迪莫 → ?（换人）");
        r.special = Some("forced".into());
        assert_eq!(format_row(&r, &t), "我方 迪莫 → ?（换人·阵亡强制）");
        // 阵亡：`敌方乌拉塔 阵亡`；名缺 ⇒ 槽N/精灵 兜底
        let mut d = row("death", "s2c");
        d.target_cluster = Some(401);
        d.target_side = Some("enemy".into());
        assert_eq!(format_row(&d, &t), "敌方乌拉塔 阵亡");
        let mut d2 = row("death", "s2c");
        d2.target_cluster = Some(403);
        d2.target_side = Some("enemy".into());
        assert_eq!(format_row(&d2, &RoundNameTables::default()), "敌方槽3 阵亡");
    }

    #[test]
    fn rounds_view_empty_bucket_note_current_card_and_tail() {
        let fact = RoundsFact {
            round_no: 3,
            closed: vec![
                RoundBucketFact { round: 1, rows: vec![] },
                RoundBucketFact {
                    round: 2,
                    rows: vec![{
                        let mut r = row("cast", "c2s");
                        r.actor_cluster = Some(1);
                        r.describe = Some("火焰喷发".into());
                        r
                    }],
                },
                RoundBucketFact { round: 3, rows: vec![] },
            ],
            current: vec![{
                let mut r = row("death", "s2c");
                r.target_cluster = Some(401);
                r.target_side = Some("enemy".into());
                r
            }],
            tail: Some(3),
            names: names(),
        };
        let v = build_rounds_view(&fact);
        // 取尾 3：R1 被截掉，剩 R2、R3、当前卡（round_no+1=4，current=true）
        assert_eq!(v.round_no, 3);
        assert_eq!(v.cards.len(), 3);
        assert_eq!(v.cards[0].round, 2);
        assert_eq!(v.cards[0].lines, vec!["我方迪莫 使用了【火焰喷发】".to_string()]);
        // 空回合显式留痕（ADR-243）
        assert_eq!(v.cards[1].lines, vec!["（本回合未采集到动作行）".to_string()]);
        assert!(v.cards[2].current);
        assert_eq!(v.cards[2].round, 4);
        assert_eq!(v.cards[2].lines, vec!["敌方乌拉塔 阵亡".to_string()]);
    }

    #[test]
    fn rounds_view_honors_override_text_and_default_tail_12() {
        let mut r = row("cast", "c2s");
        r.actor_cluster = Some(1);
        r.describe = Some("自动文案".into());
        r.text = Some("人工修正后的整行".into());
        let fact = RoundsFact {
            round_no: 0,
            closed: vec![RoundBucketFact { round: 1, rows: vec![r] }],
            current: vec![],
            tail: None,
            names: names(),
        };
        let v = build_rounds_view(&fact);
        assert_eq!(v.cards[0].lines, vec!["人工修正后的整行".to_string()]);
        // 空当前桶不追加卡
        assert_eq!(v.cards.len(), 1);
        // 默认尾长 12：15 收束 + 1 当前 = 16 张 ⇒ 取尾 12 ⇒ 首张 R5
        let many = RoundsFact {
            round_no: 15,
            closed: (1..=15).map(|i| RoundBucketFact { round: i, rows: vec![] }).collect(),
            current: vec![row("select", "unknown")],
            tail: None,
            names: RoundNameTables::default(),
        };
        let v2 = build_rounds_view(&many);
        assert_eq!(v2.cards.len(), 12);
        assert_eq!(v2.cards[0].round, 5);
    }

    // ── B8 · 军师行（权威：Android HudController 742-751）──

    #[test]
    fn advisor_line_matches_android_sentence() {
        let a = AdvisorFact { best_action: "换上罗隐".into(), win_rate: Some(0.665) };
        // 0.665*100 = 66.5 ⇒ 四舍五入 67（Kotlin roundToInt 口径）
        assert_eq!(advisor_line_text(&a).unwrap(), "建议 换上罗隐 · 胜率 67%");
        // 胜率缺 ⇒ —；动作空白 ⇒ None（行不显示）
        let b = AdvisorFact { best_action: "聚能".into(), win_rate: None };
        assert_eq!(advisor_line_text(&b).unwrap(), "建议 聚能 · 胜率 —");
        let c = AdvisorFact { best_action: "  ".into(), win_rate: Some(0.5) };
        assert_eq!(advisor_line_text(&c), None);
    }
}
