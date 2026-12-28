//! `round_assembly` —— 悬浮助手回合状态机（**决策单源**，ADR-094）。
//!
//! ## 为什么存在（根因链）
//!
//! 回合边界/编号/收束判定是**游戏语义**（L1-018），2026-09~10 间却长在前端消费层
//! `desktop/web/packages/desktop-app/src/lib/protocolTruthFeed.ts` 的模块级散落单例里，
//! 产生 F-72③（回合双推）→④（编号偏移）→⑤（收束锁死「回合 0」循环）→⑥（编号跳着走）
//! →⑦（编号公式再次翻车）五连修：每次都是在这片土壤上盲改 10-16 行、无测试锚点、
//! 改 A 碰 B。本模块把**决策**整体下沉为纯状态机（F12 无状态 reducer 精神：状态显式
//! 入参出参，可脱离平台单测，L2-004），显示层只做执行器。
//!
//! ## 决策/执行分离（ADR-094 D2）
//!
//! - 本模块 = **决策单源**：回合号、双方行动标记、收束守卫、边界强收/应对跳过判定。
//!   输出 [`Decision`] 序列。
//! - TS 执行器 = **机械执行**：桶内容/行文文本/`roundHistory` 对象身份留在 TS（F-52
//!   `correctRoundAction` 就地修正依赖对象引用，不跨语言往返）；按决策序列清桶、写历史、
//!   发日志（日志格式冻结：`tools/regression_panel.py` 正则锚点）。
//!
//! ## 语义基线（2026-10-31 修订 · ADR-243，取代 F-72⑦「hint 非回合边界」）
//!
//! **协议实证**（生产 RTR `gb_28554372807919784`，111 事件 / 18 回合，2026-10-31 拉库
//! 复核）：`0x131a.turn` 是 **1→18 连续递增、每回合恰好一条**的**回合计数器**，不是
//! 动作序号。旧前提（F-72⑦：「hint 是动作序号且每回合动作数可变」）在真机不成立，
//! 代价是实锤的**回合合并**：强收要等 hint 第 2 次变化 ⇒ 两回合才收一次 ⇒ 18 回合的局
//! 只记 13 回合、多回合动作叠进同一回合（用户 2026-10-31 实机：「3 个回合叠加在一个
//! 回合内」「过了十几个回合，回合记录只有个位数」）。
//!
//! 1. **回合号 = 协议 turn**（0x131a 权威真值，L1-018）；hint 缺席时退化为「上次收束 +1」；
//! 2. **一次 hint 推进 = 上一回合结束**：`boundary` 立即收束，桶内动作归属被推进掉的
//!    那个回合（单侧缺失也收——不再囤积、不再等第 2 次变化）；
//! 3. 跳号（漏帧时 h 一次涨 k）⇒ 连续收束 k 个回合：首个带桶内动作、其余**空回合留痕**
//!    （L1-019：漏采不隐瞒；回合号与游戏内显示对得上，不跳号）；
//! 4. ⑦a 自然收束（双方各一条「计行动」动作）保留为**主路径**，回合号同样取协议 turn；
//! 5. 守卫：同回合号只收束一次（F-72③）；hint 回退/乱序不采信（只前进，不后退不跳回）；
//! 6. 收束 ⇒ TS 侧清桶、剪 `actionSeen` 非 `mg:` 键、清 `castSeenKeys`（F-71 魔法键
//!    跨回合保留 / F-44① 出招键整局存活——由决策触发，TS 执行）；
//! 7. 「应对」不再阻断强收：F-56④ 的原意是「别被**同回合 tick** 劈开」，而协议回合
//!    边界是**真边界**（应对子阶段已结束）⇒ `SkipCounter` 变体保留为契约形状但不再产出。
//! 8. **特性行不计行动**（ADR-582，2026-12-28）：特性触发是自动行为，不是该侧的回合
//!    决策；组合规则见 [`derive_round_action_input`]。消除「开局双方入场特性凑齐 ⑦a
//!    ⇒ 幽灵回合 1 ⇒ 整局 +1 错位」的实机事故（用户口径：特性是上场时自动使用的，
//!    不是有效动作的一部分）。
//!
//! > 历史（保留备查，勿回退）：F-72④「hint-1」与 F-72⑥「hint/2」两次尝试确实翻车了，
//! > 翻车原因是**公式推算**（把 hint 当动作序号去算回合号）；本版不做任何算术映射，
//! > **直接采用协议给出的回合号**，二者不冲突。
//!
//! ## 已知怪癖（2026-10-31 起作废两条，保留记录备查）
//!
//! - ~~Q1「应对 + 归因缺口同回合 ⇒ 永不强收、动作向前合并」~~：协议边界为准后不再合并；
//! - ~~Q2「强收须等第 2 次 hint 变化」~~：每次推进即收。新代价：跨回合**迟到**的
//!   et=4 伤害行会按到达序落到下一回合（协议顺序即真相，不猜、不回溯改写）。
//!
//! ## 与 TS 基线的已声明偏差（唯一一处，ADR-094 D5 补充）
//!
//! TS 的跨局重置不清守卫（`lastFinalizedRound` / hint 追踪跨局残留——上一局末值可能
//! 压制新局首次收束，F-72⑤ 症状的结构土壤）。本模块 [`RoundAssembler::reset`]
//! **全清**（含守卫与 hint 追踪）：守卫的职责是「同一回合生命周期内防双推」，跨局本就
//! 无效；对齐 F-51 A1 统一漏斗「十项一次清」哲学。属性对拍因此不含 reset 事件，reset
//! 偏差由 `reset_clears_all_guards` 向量单测锁定。
//!
//! 合规：✅ 符合 L1-003（业务语义下沉，前端只渲染/执行）、L1-016（回合语义唯一实现）、
//! L1-018（游戏语义真相源 = Rust Core）、L2-004（脱离平台单测）、L1-019（偏差显性登记，
//! 不静默）。

use serde::{Deserialize, Serialize};

/// 单次 hint 推进最多补收几个空回合（防脏值/跨局残留导致的长循环；超过即截断，
/// 回合号可能出现缺口——正常对局 turn 连续递增 1，不会触发）。
const MAX_ROUNDS_PER_BOUNDARY: u32 = 40;

/// 行动归属侧（`unknown` = 无前缀，不猜——与 TS `side` 口径一致）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RoundSide {
    My,
    Enemy,
    Unknown,
}

/// 收束原因（TS 日志轨区分自然闭合 / 边界兜底）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FinalizeReason {
    /// 双方都行动过 ⇒ 自然闭合（`finalizeRoundIfComplete` 主路径）。
    BothActed,
    /// 协议回合号推进 ⇒ 强制闭合上一回合（ADR-243：`0x131a.turn` 即回合号；含单侧
    /// 缺失与整回合漏采——空回合显式留痕，回合号与游戏内显示一致）。
    BoundaryForce,
}

/// 决策（TS 执行器按序机械执行；行文/历史/日志全在 TS 侧）。
///
/// F-72⑦ 删除了 `TurnAdvance`（回合号不因 hint 变化**算术**推进）；ADR-243 恢复
/// 「hint 推进 = 回合边界」，但推进的是**协议给出的回合号本身**，不是任何公式推算。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Decision {
    /// 收束一回合：TS 冻结桶为 `roundActions`、`roundHistory` 去重追加（上限 40）、
    /// 清桶、acted 复位、`actionSeen` 剪非 `mg:`、`castSeenKeys` 清、发日志
    /// `回合收束 → 回合 N（上回合动作 M 条：…）`。
    Finalize {
        /// 收束的回合号（= 协议 `0x131a.turn`；hint 缺席时 = 上次收束 + 1。
        /// TS 直接采用，**不自算**）。
        round_no_after_increment: u32,
        reason: FinalizeReason,
    },
    /// **不再产出**（ADR-243）：F-56④「应对不劈回合」的前提是边界可能是同回合 tick；
    /// 协议回合边界为真边界 ⇒ 应对行随本回合正常收束。变体保留为既有契约形状。
    SkipCounter,
}

/// 回合状态机（决策单源）。所有字段私有，状态变更只经 [`RoundAssembler::note_action`] /
/// [`RoundAssembler::boundary`] / [`RoundAssembler::poll`] / [`RoundAssembler::reset`]。
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RoundAssembler {
    /// 当前回合号 = **最近一次收束的回合号**（协议 `0x131a.turn` 权威；`0` = 开局）。
    round_no: u32,
    acted_my: bool,
    acted_enemy: bool,
    /// 本回合累积动作数（>0 = TS 桶非空）。
    pending_actions: u32,
    /// 本回合含「应对」标记（F-56④ 跳过判据；由 action 事件的 `counter` 标志在推入时
    /// 告知）。
    has_counter_in_round: bool,
    /// 已收束守卫（`None` = 从未收束；同回合号只收束一次——F-72③）。
    last_finalized_round: Option<u32>,
    /// 最近观测到的 `0x131a.turn`（**协议回合号**；ADR-243 起即当前回合）。
    observed_hint: Option<u32>,
    /// **已作废**（ADR-243）：历史「同回合 hint 变化计数」。
    /// 保留字段只为 wasm 快照契约形状兼容，恒 0，勿再消费。
    hint_changes_in_round: u32,
}

impl RoundAssembler {
    pub fn new() -> Self {
        Self::default()
    }

    /// 记一条动作（TS `pushAction` 去重通过后调用；去重本身在 TS——`actionSeen` 是
    /// TS 状态）。不产生决策（收束只在 boundary/poll 里判，与 TS 同口径）。
    pub fn note_action(&mut self, side: RoundSide, counts_as_action: bool, counter: bool) {
        self.pending_actions = self.pending_actions.saturating_add(1);
        if counter {
            self.has_counter_in_round = true;
        }
        if counts_as_action {
            if side == RoundSide::My {
                self.acted_my = true;
            } else if side == RoundSide::Enemy {
                self.acted_enemy = true;
            }
        }
    }

    /// 回合边界判定（TS poll ⑤ 位置调用——在当 poll 的**动作推入之前**）。
    ///
    /// ADR-243：`0x131a.turn` 是协议回合号，**推进即上一回合结束** ⇒ 立即收束。
    /// 跳 k 步（漏帧）⇒ 连收 k 个（首个带桶内动作，其余空回合留痕，回合号不跳号）。
    /// `hint = None`（缓存未就绪）= 无边界效应；回退/同值 = 不采信（只前进）。
    pub fn boundary(&mut self, hint: Option<u32>) -> Vec<Decision> {
        let mut decisions = Vec::new();
        let Some(h) = hint else { return decisions };
        let Some(prev) = self.observed_hint else {
            // 首条 hint：只记锚（本回合动作由 ⑦a 或下一次推进收束）。
            self.observed_hint = Some(h);
            return decisions;
        };
        if h == prev {
            return decisions;
        }
        if h < prev {
            // 回退 = 新局/缓存脏值（0x3bc 复位与首个 0x131a 之间可能先读到上局末值）。
            // 只重设锚点、不产出决策（不发明回合号）；随后正常从新序列推进。
            self.observed_hint = Some(h);
            return decisions;
        }
        self.observed_hint = Some(h);
        // 一次推进 = 一个回合结束。`prev.max(1)`：turn 从 1 起（0 是未开局脏值）。
        let first = prev.max(1);
        let span = h.saturating_sub(first).min(MAX_ROUNDS_PER_BOUNDARY);
        for target in first..first + span {
            if self.last_finalized_round == Some(target) {
                continue; // ⑦a 已在本回合内自然收束（正常路径）
            }
            decisions.push(self.finalize_at(target, FinalizeReason::BoundaryForce));
        }
        decisions
    }

    /// 回合轮询判定（TS poll ⑦ 位置调用——在当 poll 的**全部动作推入之后**）。
    ///
    /// 主路径：双方各一条「计行动」动作 ⇒ 本回合已完整，按协议回合号收束（ADR-243：
    /// 回合号取自 `0x131a.turn`；hint 缺席时退化为「上次收束 + 1」）。hint 推进导致的
    /// 收束在 [`Self::boundary`] 完成，此处只补自然闭合。
    pub fn poll(&mut self, hint: Option<u32>) -> Vec<Decision> {
        let mut decisions = Vec::new();
        if self.observed_hint.is_none() {
            if let Some(h) = hint {
                self.observed_hint = Some(h);
            }
        }
        // ── TS poll ⑦a：finalizeRoundIfComplete（每次轮询都判）──
        if !self.acted_my || !self.acted_enemy {
            return decisions; // F-72⑤：双方未行动 ⇒ 守卫不置位（绝不锁死）
        }
        let target = self.observed_hint.unwrap_or(self.round_no + 1);
        if self.last_finalized_round == Some(target) {
            return decisions; // F-72③：同回合号只收束一次
        }
        decisions.push(self.finalize_at(target, FinalizeReason::BothActed));
        decisions
    }

    /// 收束到 `target` 回合号（ADR-243：回合号由调用方给——协议 turn 或退化值），
    /// 清本回合累积、acted 复位、置守卫。F-72⑤ 守卫序：调用方已先判 acted。
    fn finalize_at(&mut self, target: u32, reason: FinalizeReason) -> Decision {
        self.round_no = target;
        self.last_finalized_round = Some(target);
        self.pending_actions = 0;
        self.has_counter_in_round = false;
        self.acted_my = false;
        self.acted_enemy = false;
        Decision::Finalize { round_no_after_increment: target, reason }
    }

    /// 跨局重置（挂 `applyGameBoundaryCommon` 漏斗链：`resetProtocolTruthForNewGame`）。
    /// **全清含守卫与 hint 追踪**（见模块级「已声明偏差」）。
    pub fn reset(&mut self) {
        *self = Self::default();
    }

    /// 诊断快照（dumpAllState / 黑匣子对账用；camelCase 对齐 wasm 线上契约）。
    pub fn state_snapshot(&self) -> RoundAssemblerStateSnapshot {
        RoundAssemblerStateSnapshot {
            round_no: self.round_no,
            acted_my: self.acted_my,
            acted_enemy: self.acted_enemy,
            pending_actions: self.pending_actions,
            has_counter_in_round: self.has_counter_in_round,
            last_finalized_round: self.last_finalized_round,
            observed_hint: self.observed_hint,
            hint_changes_in_round: self.hint_changes_in_round,
        }
    }
}

/// 状态快照 DTO（wasm 透出 / 测试断言）。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoundAssemblerStateSnapshot {
    pub round_no: u32,
    pub acted_my: bool,
    pub acted_enemy: bool,
    pub pending_actions: u32,
    pub has_counter_in_round: bool,
    pub last_finalized_round: Option<u32>,
    pub observed_hint: Option<u32>,
    pub hint_changes_in_round: u32,
}

// ── ADR-218 D5.1（2026-10-29）：回合动作「决策入参」单源 ──────────────────────
//
// 背景（ADR-218 §11 F1）：本模块此前只下沉了**状态机**，没下沉**入参**——
// `side / counts_as_action / counter` 由各调用方自行推导，已实际分叉：
// 桌面 TS `protocolTruthFeed.ts` 用 `text.includes("应对")`（无特性排除），Android FFI
// `core/ffi/src/lib.rs` 用 `!is_trait && describe.contains("应对")`（is_trait 谓词还
// 各不相同）。`counter` 依赖**显示文案**，技能改名/本地化即静默改变历史回合归属。
// 服务端重放（ADR-218 D5.2）必须与端上同源 ⇒ 组合规则收敛到本模块，golden 向量锁定。
//
// 各端只保留**谓词**（`is_trait` 显式入参）：FFI = 200000..299999 段 + traits 表；
// TS `isTraitId` 另并入 300xxx 段（ADR-217）。谓词差异由 RTR 三元组对拍暴露（D3），
// 本函数不猜（L1-019）。

/// 动作种类（= FFI 采集链 et 分派的生产点语义；`counts_as_action` 由本表单源）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RoundActionKind {
    /// et=1 技能/特性施放。**技能**计行动；特性行同走 et=1 但**不计**行动
    /// （ADR-582 组合门，见 [`derive_round_action_input`]）。
    Cast,
    /// 真实换人（et=6 / 观察派生；换人即该侧本回合的动作）。
    Switch,
    /// 阵亡**强制**换人合成行（不占行动；Windows `ensureForcedSwitchRow` / ADR-187 G6、
    /// F-170「换人不额外占本回合行动」只对合成行生效）。
    ForcedSwitch,
    /// et=4 伤害（计条数**不计**行动——防动作数翻倍导致回合提前收束）。
    Damage,
    /// et=7 阵亡（计行动）。
    Faint,
    /// 共鸣魔法携带提示（不计行动）。
    Magic,
}

impl RoundActionKind {
    /// 记录 `kind` 字符串 → 种类（与 FFI `ProtocolActionRecord.kind` 同词汇）。
    /// 「阵亡强制换人」在记录里是 `kind="switch" + special="forced"`——记录字符串解析
    /// 不出 ForcedSwitch（它只由合成路径程序化构造）；ADR-582 §5 桥级单源化起，
    /// **derive 桥**（wasm `round_assembly_derive_action`）接受显式 `"forced_switch"`
    /// 入参（TS 桥以 `meta.forcedSwitch` 事实消歧后传入），记录字符串仍不含该词。
    pub fn parse(kind: &str) -> Option<Self> {
        match kind {
            "cast" => Some(Self::Cast),
            "switch" => Some(Self::Switch),
            "damage" => Some(Self::Damage),
            "faint" => Some(Self::Faint),
            "magic" => Some(Self::Magic),
            "forced_switch" => Some(Self::ForcedSwitch),
            _ => None,
        }
    }

    /// 是否计行动（单源表；改规则 = 改这里 + golden 向量）。
    pub fn counts_as_action(self) -> bool {
        matches!(self, Self::Cast | Self::Switch | Self::Faint)
    }
}

/// 侧别 token → [`RoundSide`]。同时接受两套既有词汇：**显示侧**（`my` / `enemy`）与
/// **线方向**（`c2s` = 我方上行 / `s2c` = 敌方下行；FFI 采集链记录与生产点各用一套）。
/// 其余（空串 / 未知）= `Unknown`（不猜，L1-019）。
pub fn side_of_token(token: &str) -> RoundSide {
    match token {
        "my" | "c2s" => RoundSide::My,
        "enemy" | "s2c" => RoundSide::Enemy,
        _ => RoundSide::Unknown,
    }
}

/// `counter` 规则单源：**仅施放行**从描述文本派生 `!is_trait && contains("应对")`
/// （F-56④ 判据；特性行不参与应对判定——ADR-187 G17「特性被当技能参与应对判定」的
/// 根因即此处缺排除）；其余种类恒 false。
pub fn derive_counter(kind: RoundActionKind, is_trait: bool, describe: &str) -> bool {
    match kind {
        RoundActionKind::Cast => !is_trait && describe.contains("应对"),
        _ => false,
    }
}

/// 单源推导一条动作的回合机入参 `(side, counts_as_action, counter)`。
///
/// 语义基线 = FFI 采集链 2026-10-29 行为（golden 向量锁定；行为保持式收敛，禁止顺手改语义）。
/// `side_or_direction` 见 [`side_of_token`]；`is_trait` 见模块注释（调用方谓词，显式传入）。
///
/// **唯一一处有意偏离（ADR-582，2026-12-28）**：`Cast + is_trait` **不计行动**——
/// 特性是精灵上场/条件满足时的**自动行为**，不是该侧的回合决策。旧语义（特性行计行动）
/// 的实机事故：开局双方**入场特性**即凑齐 ⑦a「双方已行动」⇒ 立刻收束出只含 2 条特性行的
/// **幽灵回合 1**；真实回合 1 的施放/强制脱离/换人随后被 F-72③ 同回合号守卫挡住、整包
/// 滚入回合 2，**整局 +1 错位**至终局（结算账本 rounds=24 vs 记录 25；回放影子帧回合键、
/// 训练样本 turn 标签、赛后反馈锚定回合全部连带错位）。回合闭合兜底 = 协议回合号边界
/// （ADR-243 `BoundaryForce`），本偏离只影响收束**时机**（晚到边界），不影响归属正确性。
pub fn derive_round_action_input(
    side_or_direction: &str,
    kind: RoundActionKind,
    is_trait: bool,
    describe: &str,
) -> (RoundSide, bool, bool) {
    let counts_as_action = kind.counts_as_action() && !(kind == RoundActionKind::Cast && is_trait);
    (
        side_of_token(side_or_direction),
        counts_as_action,
        derive_counter(kind, is_trait, describe),
    )
}


#[cfg(test)]
mod tests {
    use super::*;

    fn finalize(n: u32, reason: FinalizeReason) -> Decision {
        Decision::Finalize { round_no_after_increment: n, reason }
    }

    fn act_both_sides(asm: &mut RoundAssembler) {
        asm.note_action(RoundSide::My, true, false);
        asm.note_action(RoundSide::Enemy, true, false);
    }

    /// TS poll 一次的完整驱动（⑤ boundary → ⑦ poll），决策按执行序拼接。
    fn drive(asm: &mut RoundAssembler, h: Option<u32>) -> Vec<Decision> {
        let mut d = asm.boundary(h);
        d.extend(asm.poll(h));
        d
    }

    /// 收集收束决策的回合号（ADR-243 测试用）。
    fn collect(out: &mut Vec<u32>, d: Decision) {
        if let Decision::Finalize { round_no_after_increment, .. } = d {
            out.push(round_no_after_increment);
        }
    }

    // ── F-72③：回合双推（40 自动 vs 19 手动）——同回合号只收束一次 ──────────────
    #[test]
    fn f72_3_no_double_finalize_per_round() {
        let mut asm = RoundAssembler::new();
        act_both_sides(&mut asm);
        // 同一 poll：⑤ 无强收条件；⑦a 自然收束一次（hint 缺席 ⇒ 退化回合号 = 1）。
        assert_eq!(drive(&mut asm, None), vec![finalize(1, FinalizeReason::BothActed)]);
        // 再 poll（hint 仍未变、无新动作）：不得重复收束（F-72③ 实锤 40 vs 19）。
        assert_eq!(drive(&mut asm, None), vec![]);
        // 首条 hint：只记锚（ADR-243），不重复收束已闭合回合。
        assert_eq!(drive(&mut asm, Some(2)), vec![]);
        assert_eq!(asm.state_snapshot().round_no, 1);
    }

    // ── ADR-243（2026-10-31 协议实证）：回合号 = 0x131a.turn，推进即收束 ──────────
    //    实证：生产 RTR gb_28554372807919784，turn 1→18 连续、每回合恰好一条。
    #[test]
    fn adr243_round_number_follows_protocol_turn() {
        let mut asm = RoundAssembler::new();
        for h in 1u32..=18 {
            assert_eq!(asm.boundary(Some(h)), vec![], "turn {h} 边界不外溢");
            act_both_sides(&mut asm);
            asm.note_action(RoundSide::My, false, false); // 附加行（共鸣/特性）
            assert_eq!(
                asm.poll(Some(h)),
                vec![finalize(h, FinalizeReason::BothActed)],
                "turn {h} 回合号必须等于协议 turn"
            );
        }
        assert_eq!(asm.state_snapshot().round_no, 18);
        // 单侧缺失回合：下一次推进立刻按协议号收束（不并入下一回合）
        asm.boundary(Some(19));
        asm.note_action(RoundSide::My, true, false); // 敌方归因缺失
        assert_eq!(
            asm.boundary(Some(20)),
            vec![finalize(19, FinalizeReason::BoundaryForce)]
        );
    }

    // ── F-72⑤：守卫锁死（「回合号按协议推进 → 回合 0」循环）——单侧未行动不锁守卫 ──
    #[test]
    fn f72_5_guard_not_locked_when_one_side_missing() {
        let mut asm = RoundAssembler::new();
        // 仅我方行动（敌方归属缺失 = 常态）。
        asm.note_action(RoundSide::My, true, false);
        assert_eq!(drive(&mut asm, None), vec![]);
        assert_eq!(asm.state_snapshot().last_finalized_round, None); // 未锁死
        // 关键（F-72⑤ 回归锚）：守卫没有在「双方未行动」时被置位 ⇒ 双方行动齐备时收束
        // 照常发生（旧 bug 在此永不收束 → 回合 0 循环）。
        asm.note_action(RoundSide::Enemy, true, false);
        assert_eq!(drive(&mut asm, None), vec![finalize(1, FinalizeReason::BothActed)]);
    }

    // ── ADR-243：漏帧跳号 ⇒ 补空回合（回合号连续，与游戏内显示对得上）────────────
    #[test]
    fn adr243_gap_fills_empty_rounds_without_skipping() {
        let mut asm = RoundAssembler::new();
        let mut got: Vec<u32> = Vec::new();
        for h in [1u32, 2, 4, 5, 8] {
            for d in asm.boundary(Some(h)) {
                collect(&mut got, d);
            }
            act_both_sides(&mut asm);
            for d in asm.poll(Some(h)) {
                collect(&mut got, d);
            }
        }
        assert_eq!(got, vec![1, 2, 3, 4, 5, 6, 7, 8]);
    }

    // ── ADR-243：单侧缺失回合不囤积（旧 F-43④ 的诉求，边界口径改为协议 turn）──────
    #[test]
    fn adr243_one_sided_round_closes_without_accumulating() {
        let mut asm = RoundAssembler::new();
        asm.boundary(Some(1)); // 记锚
        for _ in 0..3 {
            asm.note_action(RoundSide::My, true, false); // 敌方整局不行动（归属缺失）
        }
        // ⑦a 不收（双方未齐）；协议推进 ⇒ 立即按回合 1 收束（不再等第 2 次变化）。
        assert_eq!(asm.poll(Some(1)), vec![]);
        assert_eq!(asm.boundary(Some(2)), vec![finalize(1, FinalizeReason::BoundaryForce)]);
        assert_eq!(asm.state_snapshot().round_no, 1);
        // 强收后不锁死：下一回合双方行动齐备 ⇒ 自然收束照常。
        act_both_sides(&mut asm);
        assert_eq!(asm.poll(Some(2)), vec![finalize(2, FinalizeReason::BothActed)]);
    }

    // ── ADR-243：应对行随本回合收束（F-56④ 前提失效——协议边界是真边界）──────────
    #[test]
    fn adr243_counter_rows_close_with_their_round() {
        let mut asm = RoundAssembler::new();
        asm.boundary(Some(1));
        asm.note_action(RoundSide::My, true, true); // 我方应对
        asm.note_action(RoundSide::Enemy, true, false); // 敌方换上替补
        assert_eq!(asm.poll(Some(1)), vec![finalize(1, FinalizeReason::BothActed)]);
        // 仅我方应对行（敌方归因缺失）：协议推进时照常收束，不再 SkipCounter。
        asm.boundary(Some(2));
        asm.note_action(RoundSide::My, true, true);
        assert_eq!(
            asm.boundary(Some(3)),
            vec![finalize(2, FinalizeReason::BoundaryForce)]
        );
    }

    // ── F-71：魔法去重键跨回合保留（由收束决策触发 TS 剪非 mg:）──────────────────
    #[test]
    fn f71_magic_keys_survive_round_clear_by_decision_shape() {
        // Rust 侧不持文本；此处锁定决策形状：收束决策即 TS 剪键的唯一触发器。
        let mut asm = RoundAssembler::new();
        asm.note_action(RoundSide::My, false, false); // countsAsAction=false（魔法行同款）
        assert_eq!(drive(&mut asm, None), vec![]); // 不计行动 ⇒ 不收束
        act_both_sides(&mut asm);
        assert_eq!(drive(&mut asm, None), vec![finalize(1, FinalizeReason::BothActed)]);
    }

    // ── 守卫序（F-72⑤ 根因的单元级锁定）：双方未行动 ⇒ 守卫不置位 ────────────────
    #[test]
    fn guard_set_only_after_acted_check() {
        let mut asm = RoundAssembler::new();
        asm.note_action(RoundSide::My, true, false); // 仅一方
        assert_eq!(drive(&mut asm, None), vec![]);
        assert_eq!(asm.state_snapshot().last_finalized_round, None); // 未锁死
        asm.note_action(RoundSide::Enemy, true, false);
        assert_eq!(drive(&mut asm, None), vec![finalize(1, FinalizeReason::BothActed)]);
        // 守卫存收束**后**的回合号（ADR-243：回合号 = 协议 turn，不再有「+1 前/后」之分）。
        assert_eq!(asm.state_snapshot().last_finalized_round, Some(1));
    }

    // ── ADR-243：空回合留痕 + 同值/回退不采信 ─────────────────────────────────
    #[test]
    fn adr243_empty_round_recorded_and_backtrack_ignored() {
        let mut asm = RoundAssembler::new();
        assert_eq!(asm.boundary(Some(1)), vec![]); // 首条：只记锚
        assert_eq!(
            asm.boundary(Some(2)),
            vec![finalize(1, FinalizeReason::BoundaryForce)],
            "整回合漏采 ⇒ 空回合留痕（不跳号、不静默吞掉）"
        );
        assert_eq!(asm.boundary(Some(2)), vec![]); // 同值无效应
        assert_eq!(asm.boundary(Some(1)), vec![]); // 回退 = 重设锚点（新局/脏值），不发明回合号
        assert_eq!(asm.state_snapshot().round_no, 1);
        assert_eq!(
            asm.boundary(Some(3)),
            vec![finalize(2, FinalizeReason::BoundaryForce)]
        );
    }

    // ── 已声明偏差：reset 全清守卫与 hint 追踪（跨局残留 = F-72⑤ 的结构土壤）──────
    #[test]
    fn reset_clears_all_guards() {
        let mut asm = RoundAssembler::new();
        act_both_sides(&mut asm);
        drive(&mut asm, None);
        drive(&mut asm, Some(24)); // 首条 hint = 只记锚（ADR-243；不重复收束已闭合回合）
        assert_eq!(asm.state_snapshot().round_no, 1);
        asm.reset();
        let snap = asm.state_snapshot();
        assert_eq!(
            snap,
            RoundAssemblerStateSnapshot {
                round_no: 0,
                acted_my: false,
                acted_enemy: false,
                pending_actions: 0,
                has_counter_in_round: false,
                last_finalized_round: None,
                observed_hint: None,
                hint_changes_in_round: 0,
            }
        );
        // 新局首个收束不被上局守卫压制（TS 现基线的潜在病灶，本模块根治）。
        act_both_sides(&mut asm);
        assert_eq!(drive(&mut asm, None), vec![finalize(1, FinalizeReason::BothActed)]);
    }

    // ── ADR-243 属性测试：真值 oracle = 每回合一条 hint（协议实证形态）────────────
    //    每回合：1 条 0x131a（turn 连续 +1）+ 双方各 0~1 条计行动动作（10% 单侧缺失）
    //    + 0~2 条附加行；poll 每回合至少一次。断言：**回合号连续 1..N 且每回合恰好
    //    收束一次**（不合并、不跳号——旧实现的「3 个回合叠一个」回归锚）。
    #[test]
    fn adr243_property_round_count_matches_protocol_turns() {
        const GAMES: u64 = 300;
        let mut rng = Lcg(0x5eed_2432_0261_0310);
        for g in 0..GAMES {
            let rounds = 1 + rng.below(30) as u32; // 1..=30 回合/局
            let mut asm = RoundAssembler::new();
            let mut closes: Vec<u32> = Vec::new();
            for turn in 1..=rounds {
                for d in asm.boundary(Some(turn)) {
                    collect(&mut closes, d);
                }
                if rng.below(10) != 0 {
                    asm.note_action(RoundSide::My, true, false);
                }
                if rng.below(10) != 0 {
                    asm.note_action(RoundSide::Enemy, true, false);
                }
                for _ in 0..rng.below(3) {
                    let side = if rng.below(2) == 0 { RoundSide::My } else { RoundSide::Enemy };
                    asm.note_action(side, false, false);
                }
                for d in asm.poll(Some(turn)) {
                    collect(&mut closes, d);
                }
            }
            // 局末（结算帧 0x132c）：末回合没有「下一次推进」，靠这一次 poll 收束
            //（与 TS `getRoundSnapshotIncludingPending` 同口径）。
            asm.note_action(RoundSide::My, true, false);
            asm.note_action(RoundSide::Enemy, true, false);
            for d in asm.poll(Some(rounds)) {
                collect(&mut closes, d);
            }
            let expect: Vec<u32> = (1..=rounds).collect();
            assert_eq!(closes, expect, "game {g}: rounds={rounds} closes={closes:?}");
            assert_eq!(asm.state_snapshot().round_no, rounds);
        }
    }

    // ── ADR-218 D5.1：决策入参单源 golden 向量（语义基线 = FFI 2026-10-29 行为） ──

    #[test]
    fn f1_side_of_token_accepts_both_vocabularies() {
        // 显示侧与线方向两套词汇同源（FFI 生产点用前者、记录/重放用后者）。
        assert_eq!(side_of_token("my"), RoundSide::My);
        assert_eq!(side_of_token("c2s"), RoundSide::My);
        assert_eq!(side_of_token("enemy"), RoundSide::Enemy);
        assert_eq!(side_of_token("s2c"), RoundSide::Enemy);
        // 空串 / 未知 = Unknown（不猜，L1-019）。
        assert_eq!(side_of_token(""), RoundSide::Unknown);
        assert_eq!(side_of_token("left"), RoundSide::Unknown);
    }

    #[test]
    fn f1_counts_table_matches_ffl_producers() {
        // 表 = FFI 八个生产点 2026-10-29 的硬编码值（行为保持）：
        // cast/switch/faint 计行动；damage/magic/强制换人不计。
        assert!(RoundActionKind::parse("cast").unwrap().counts_as_action());
        assert!(RoundActionKind::parse("switch").unwrap().counts_as_action());
        assert!(RoundActionKind::parse("faint").unwrap().counts_as_action());
        assert!(!RoundActionKind::parse("damage").unwrap().counts_as_action());
        assert!(!RoundActionKind::parse("magic").unwrap().counts_as_action());
        assert!(!RoundActionKind::ForcedSwitch.counts_as_action());
        // 未知串不猜（调用方自决）。
        assert_eq!(RoundActionKind::parse("buff"), None);
        assert_eq!(RoundActionKind::parse(""), None);
        // ADR-582 §5 桥级单源化：derive 桥显式词汇（TS 桥 meta.forcedSwitch 消歧后传入；
        // 记录字符串仍不含该词）——旧 wasm 产物不识别 ⇒ 导出报错 ⇒ 桥返回 null 回退。
        assert!(!RoundActionKind::parse("forced_switch").unwrap().counts_as_action());
    }

    #[test]
    fn adr582_forced_switch_bridge_word_derives_no_count() {
        // 桥显式词汇走同一 derive 组合门：强制换人不计行动、不参与应对判定。
        assert_eq!(
            derive_round_action_input("my", RoundActionKind::parse("forced_switch").unwrap(), false, "换人（阵亡强制）"),
            (RoundSide::My, false, false)
        );
    }

    #[test]
    fn f1_counter_rule_trait_excluded_and_cast_only() {
        // 技能施放含「应对」→ counter（F-56④ 判据）。
        assert!(derive_counter(RoundActionKind::Cast, false, "滚雪球！应对！"));
        // 特性施放含「应对」→ 不参与应对判定（ADR-187 G17；TS 旧实现的分叉点）。
        assert!(!derive_counter(RoundActionKind::Cast, true, "触发特性：应对姿态"));
        // 非 cast 行恒 false（伤害/换人/阵亡文本偶含「应对」也不劈回合）。
        assert!(!derive_counter(RoundActionKind::Damage, false, "应对伤害 100"));
        assert!(!derive_counter(RoundActionKind::Switch, false, "应对换人"));
        assert!(!derive_counter(RoundActionKind::Faint, false, "应对阵亡"));
        assert!(!derive_counter(RoundActionKind::Magic, false, "应对"));
        assert!(!derive_counter(RoundActionKind::ForcedSwitch, false, "应对"));
        // 文本不含「应对」→ false。
        assert!(!derive_counter(RoundActionKind::Cast, false, "火焰喷射 伤害 200"));
    }

    #[test]
    fn f1_composite_golden_vectors() {
        // et=1 技能施放（我方显示侧）。
        assert_eq!(
            derive_round_action_input("my", RoundActionKind::Cast, false, "水炮！应对！"),
            (RoundSide::My, true, true)
        );
        // et=1 特性施放（线方向 token；counter 排除；**不计行动**——ADR-582）。
        assert_eq!(
            derive_round_action_input("s2c", RoundActionKind::Cast, true, "触发特性：应对姿态"),
            (RoundSide::Enemy, false, false)
        );
        // et=4 伤害（不计行动）。
        assert_eq!(
            derive_round_action_input("enemy", RoundActionKind::Damage, false, "伤害 100"),
            (RoundSide::Enemy, false, false)
        );
        // et=6 换人（计行动）。
        assert_eq!(
            derive_round_action_input("c2s", RoundActionKind::Switch, false, "换人"),
            (RoundSide::My, true, false)
        );
        // 强制换人合成行（不计行动）。
        assert_eq!(
            derive_round_action_input("my", RoundActionKind::ForcedSwitch, false, "换人（阵亡强制）"),
            (RoundSide::My, false, false)
        );
        // 侧别未定（归因缺口）→ Unknown 照记，不猜。
        assert_eq!(
            derive_round_action_input("", RoundActionKind::Cast, false, "技能#0"),
            (RoundSide::Unknown, true, false)
        );
    }

    // ── ADR-582（2026-12-28 实机）：特性行不计行动——开局入场特性不得收束回合 ──────
    //
    // 实机事故（ledger_1798445958812_21116_1）：开局双方入场特性（振奋虫心/坚韧铠甲）
    // 凑齐 ⑦a bothActed ⇒ 收束出只含 2 条 trait 的「回合 1」；真实回合 1 的施放/风隐
    // 强制脱离/双方强制换人被 F-72③ 守卫挡住整包滚入「回合 2」，此后每回合晚一拍收束，
    // 整局 +1 错位（结算 rounds=24 vs 记录 25）。
    #[test]
    fn adr582_entry_traits_do_not_finalize_round() {
        let mut asm = RoundAssembler::new();
        let (s1, c1, _) = derive_round_action_input("my", RoundActionKind::Cast, true, "触发特性：振奋虫心");
        let (s2, c2, _) = derive_round_action_input("s2c", RoundActionKind::Cast, true, "触发特性：坚韧铠甲");
        assert!(!c1 && !c2, "特性行不得计行动（ADR-582）");
        asm.note_action(s1, c1, false);
        asm.note_action(s2, c2, false);
        // 首条 hint 只记锚；双方均未「行动」⇒ 不收束（旧语义在此收束出幽灵回合 1）。
        assert!(drive(&mut asm, Some(1)).is_empty(), "开局入场特性不得凑齐 bothActed");
        // 真实回合 1：双方技能施放 ⇒ 自然收束为回合 1（桶内含此前的特性行——归属同回合）。
        let (s3, c3, _) = derive_round_action_input("my", RoundActionKind::Cast, false, "力量增效");
        let (s4, c4, _) = derive_round_action_input("enemy", RoundActionKind::Cast, false, "风隐");
        assert!(c3 && c4);
        asm.note_action(s3, c3, false);
        asm.note_action(s4, c4, false);
        assert_eq!(drive(&mut asm, Some(1)), vec![finalize(1, FinalizeReason::BothActed)]);
    }

    /// ADR-582 副行为：整回合只有特性行（施放漏采）时，⑦a 不再自然闭合——
    /// 由协议回合号边界兜底收束（ADR-243 BoundaryForce），归属不变、时机后移。
    #[test]
    fn adr582_trait_only_round_closes_at_boundary() {
        let mut asm = RoundAssembler::new();
        let (s1, c1, _) = derive_round_action_input("my", RoundActionKind::Cast, true, "触发特性");
        let (s2, c2, _) = derive_round_action_input("s2c", RoundActionKind::Cast, true, "触发特性");
        asm.note_action(s1, c1, false);
        asm.note_action(s2, c2, false);
        assert!(drive(&mut asm, Some(1)).is_empty());
        // 下一回合号推进 ⇒ 边界强收回合 1（桶内特性行归属回合 1，空/缺不隐瞒）。
        assert_eq!(drive(&mut asm, Some(2)), vec![finalize(1, FinalizeReason::BoundaryForce)]);
    }

    /// 确定性 LCG（跨平台稳定，不依赖 rand crate——与 crate「不新增依赖」纪律一致）。
    struct Lcg(u64);
    impl Lcg {
        fn next(&mut self) -> u64 {
            self.0 = self
                .0
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            self.0 >> 33
        }
        fn below(&mut self, n: u64) -> u64 {
            self.next() % n
        }
    }
}
