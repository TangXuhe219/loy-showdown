//! ADR-125 回合时长标定探针：`0x131a` 回合确认帧**到达序列**的如实标注。
//!
//! 职责：对同一回合计数值的每次到达标注「第几次到达 / 相对首次到达的间隔」。背景：「重复到达
//! = 双方各确认一次」目前只是 2026-09-20 五局对读的**假设**（见 `turn.rs` 语义锚点注释，
//! 2026-09-21 经 gameplay_2 字节验证），本探针**不解释语义**——`idx = 2` 是否为对方后确认、
//! 两帧间隔与「双方锁招时差」的关系是待验证命题（标定实验设计见 ADR-125），本模块只如实记录
//! 可离线分析的到达事实（L1-019 不猜 / 不静默）。
//!
//! ADR-229（2026-10-29）：单局摘要升级 `timing_v2`——逐条 `0x1322` 宣告到达 + 每回合首个
//! `0x1324` + 阵亡时刻入摘要（0x1322 锚点族，Step 0 实证：末条宣告→首个表演帧中位 1ms =
//! 双方锁招完成边界）；弃 `lockToSettleMs` 死通道（`0x130b` c2s 结构性不可观测，
//! DBT-PROTO-032）；**复位锚点 = `0x3bc` 新对局纪元**（换钥≠对局边界，DBT-PROTO-031）。
//!
//! `[timing]` 观测行格式以本模块为**唯一真相源**（[`TurnArrival::log_line`] /
//! [`action_arrival_line`] / [`perform_arrival_line`]）——改格式必须同步离线分析工具
//! `tools/protocol/timing_calibration.py`（其 `--selftest` 以本格式构造合成输入）。
//!
//! 纯状态机、零平台依赖（L1-001）；Android 侧将来同构消费时复用本实现（L1-016 唯一实现），
//! 禁止各端复制副本。
//!
//! 合规：✅ 符合 L1-001（纯逻辑层）、L1-016（唯一实现）、L1-019（不猜 / 不静默兜底）、
//! L2-015（零 panic）。

/// 单次到达的标注结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnArrival {
    /// 回合计数值（`0x131a` f2.f2 原值）。
    pub turn: u32,
    /// 同一计数值的第几次到达（1-based；≥2 = 重复到达）。
    pub index: u32,
    /// 相对同值首次到达的间隔（微秒；`index = 1` 时恒 0）。时钟回跳时饱和为 0。
    pub gap_usec: u64,
    /// 本帧墙钟（微秒；由调用方逐段反查传入，反查失败帧不应进入本探针）。
    pub t_usec: u64,
}

impl TurnArrival {
    /// 是否重复到达（`index ≥ 2`）。
    pub fn is_duplicate(&self) -> bool {
        self.index >= 2
    }

    /// 单行日志（离线分析工具的唯一格式真相源；改格式须同步同侧消费方）。
    pub fn log_line(&self) -> String {
        format!(
            "[timing] kind=turn turn={} idx={} dup={} gap_usec={} t_usec={}",
            self.turn,
            self.index,
            u8::from(self.is_duplicate()),
            self.gap_usec,
            self.t_usec
        )
    }
}

/// 探针内部状态快照（诊断 / 测试出口）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TurnTimingState {
    /// 当前计数值。
    pub turn: u32,
    /// 该值首次到达的墙钟（微秒）。
    pub first_t_usec: u64,
    /// 该值累计到达次数（1 = 仅首见；2 = 已见重复）。
    pub arrivals: u32,
}

/// `0x131a` 到达序列探针（值变化即开启新序列；跨局须显式 [`TurnTimingProbe::reset`]）。
#[derive(Debug, Clone, Default)]
pub struct TurnTimingProbe {
    current: Option<TurnTimingState>,
}

impl TurnTimingProbe {
    pub fn new() -> Self {
        Self::default()
    }

    /// 记录一次到达并返回标注（同值累计 index / 间隔；值变化 ⇒ 新序列从 index = 1 起）。
    pub fn note_turn_arrival(&mut self, turn: u32, t_usec: u64) -> TurnArrival {
        match &mut self.current {
            Some(state) if state.turn == turn => {
                state.arrivals += 1;
                TurnArrival {
                    turn,
                    index: state.arrivals,
                    gap_usec: t_usec.saturating_sub(state.first_t_usec),
                    t_usec,
                }
            }
            slot => {
                *slot = Some(TurnTimingState {
                    turn,
                    first_t_usec: t_usec,
                    arrivals: 1,
                });
                TurnArrival {
                    turn,
                    index: 1,
                    gap_usec: 0,
                    t_usec,
                }
            }
        }
    }

    /// 当前状态快照（无到达时 `None`）。
    pub fn state(&self) -> Option<TurnTimingState> {
        self.current
    }

    /// 跨局清理（同流换钥 = 换局语义本体，B2-4 时调用）：旧局末值与新局首值相同
    /// （如旧局止于 turn 1、新局又从 1 开始）会伪判「重复到达」并产生跨局幽灵间隔。
    pub fn reset(&mut self) {
        self.current = None;
    }
}

/// 动作帧到达观测行（`0x130b` 我方锁招 / `0x1322` 宣告；格式真相源同 [`TurnArrival::log_line`]）。
pub fn action_arrival_line(msg_type: u16, t_usec: u64) -> String {
    format!("[timing] kind=action mt={msg_type:04x} t_usec={t_usec}")
}

/// `0x1324` 表演帧到达观测行（每帧一条；「结算下发边界」由离线分析取我方锁招后首帧）。
pub fn perform_arrival_line(t_usec: u64) -> String {
    format!("[timing] kind=perform t_usec={t_usec}")
}

// ---- ADR-135 P1-b / ADR-229：单局时长摘要（v2，随对局上报） ----

/// 摘要 schema 版本（消费端据此判形态；契约变更递增）。
/// v2（ADR-229）：只记**到达事实**（0x131a 全序列 / 0x1322 逐条 / 0x1324 首达 / 阵亡时刻），
/// 弃 v1 的 max 模型归因与 `lockToSettleMs` 死通道（c2s `0x130b` 结构性不可观测，
/// DBT-PROTO-032）。v1 历史数据消费声明仍由 DBT-PROTO-017 管辖。
pub const TIMING_SUMMARY_SCHEMA: &str = "timing_v2";
/// 摘要的**观测口径声明**（ADR-229 D2）：只记到达时刻、不做归因——「末条宣告与慢方锁招的
/// 对应」「dupGap 与双方确认的关系」是离线分析命题，不在采集面解释（L1-019）。
pub const TIMING_SUMMARY_CAVEAT: &str = "arrival_observation_only";
/// 摘要回合数上限（防异常长局撑大上报；超出**计数入 `dropped`**，不静默）。
pub const TIMING_SUMMARY_MAX_TURNS: usize = 64;
/// 单回合 0x131a 到达序列 / 0x1322 宣告条数上限（与客户端、服务端形状校验三处同界；
/// 超出计 `dropped`。实机每回合 131a ≤2 条 / 宣告 2~3 条，8 为冗余上界）。
pub const TIMING_MAX_ARRIVALS_PER_TURN: usize = 8;
pub const TIMING_MAX_ANNOUNCES_PER_TURN: usize = 8;
/// 单局阵亡时刻数组上限（实机 ≤12 只，16 冗余）。
pub const TIMING_MAX_FAINTS: usize = 16;

/// 一条 0x1322 宣告到达（`d` = 既有 `BattleAction::describe()`；未识别如实标注，不猜归属——
/// 归属由离线分析 join 0x1324 执行流 et=1 的 `actorSlot`，ADR-229 D2）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AnnounceArrival {
    pub t_usec: u64,
    pub describe: String,
}

/// 单回合时长观测（数值均为**到达事实**，见 [`TIMING_SUMMARY_CAVEAT`]）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnTimingEntry {
    /// 回合计计数（`0x131a` f2.f2）。
    pub turn: u32,
    /// `0x131a` 同值**第二**到达的间隔（微秒；H1「双方各确认一次」观测量）。未观测到重复 ⇒ `None`。
    /// v2 保留为 v1 连续性字段；全序列见 [`Self::arrivals_usec`]（dupGap 可离线导出）。
    pub dup_gap_usec: Option<u64>,
    /// 该回合全部 `0x131a` 到达时刻（微秒，含首次；上限 [`TIMING_MAX_ARRIVALS_PER_TURN`]）。
    pub arrivals_usec: Vec<u64>,
    /// 逐条 `0x1322` 宣告到达（微秒 + describe）。
    pub announces: Vec<AnnounceArrival>,
    /// 该回合**首个** `0x1324` 到达（微秒）——末条宣告后的结算下发边界（网络地板观测量）。
    pub perform_first_usec: Option<u64>,
}

/// 单局时长摘要累加器（随会话存活、跨局 [`BattleTimingSummary::reset`]——复位锚点 =
/// `0x3bc` 新对局纪元，ADR-229 D1；随对局上报）。
///
/// 只累加**已观测事实**、不解释语义（L1-019）：①`0x131a` 全部到达时刻与重复间隔；
/// ②逐条 `0x1322` 宣告到达；③每回合首个 `0x1324`；④去重后阵亡帧时刻。
#[derive(Debug, Clone, Default)]
pub struct BattleTimingSummary {
    turns: Vec<TurnTimingEntry>,
    current_turn: Option<u32>,
    faints_usec: Vec<u64>,
    dup_arrivals: u32,
    dropped: u32,
}

impl BattleTimingSummary {
    pub fn new() -> Self {
        Self::default()
    }

    /// 回合计数到达（由 [`TurnTimingProbe::note_turn_arrival`] 的结果喂入）：切换当前回合；
    /// 全部到达时刻入序列（上限 [`TIMING_MAX_ARRIVALS_PER_TURN`]，超出计 `dropped`），
    /// 重复到达只记**首个**间隔（H1 观测量），后续重复仅计数。
    pub fn note_turn_arrival(&mut self, arrival: &TurnArrival) {
        self.current_turn = Some(arrival.turn);
        if arrival.is_duplicate() {
            self.dup_arrivals += 1;
        }
        let mut over_arrivals = false;
        if let Some(entry) = self.entry_mut(arrival.turn) {
            if entry.arrivals_usec.len() < TIMING_MAX_ARRIVALS_PER_TURN {
                entry.arrivals_usec.push(arrival.t_usec);
            } else {
                over_arrivals = true;
            }
            if arrival.is_duplicate() && entry.dup_gap_usec.is_none() {
                entry.dup_gap_usec = Some(arrival.gap_usec);
            }
        }
        if over_arrivals {
            self.dropped += 1;
        }
    }

    /// `0x1322` 宣告到达（ADR-229 D2）：归入当前回合条目（无当前回合 ⇒ 计 `dropped`，
    /// 不静默丢弃时刻事实之外再丢计数）。
    pub fn note_announce_arrival(&mut self, t_usec: u64, describe: &str) {
        let Some(turn) = self.current_turn else {
            self.dropped += 1;
            return;
        };
        let mut over_announces = false;
        if let Some(entry) = self.entry_mut(turn) {
            if entry.announces.len() < TIMING_MAX_ANNOUNCES_PER_TURN {
                entry.announces.push(AnnounceArrival {
                    t_usec,
                    describe: describe.to_string(),
                });
            } else {
                over_announces = true;
            }
        }
        if over_announces {
            self.dropped += 1;
        }
    }

    /// `0x1324` 表演帧到达：该回合**首个**入条目（后续帧不覆盖；离线可从账本逐帧取全序列）。
    pub fn note_perform_arrival(&mut self, t_usec: u64) {
        let Some(turn) = self.current_turn else {
            self.dropped += 1;
            return;
        };
        let Some(entry) = self.entry_mut(turn) else {
            return;
        };
        if entry.perform_first_usec.is_none() {
            entry.perform_first_usec = Some(t_usec);
        }
    }

    /// 阵亡帧到达（去重后喂入，时刻 = 该 0x1324 帧钟）：回合无关数组，离线按时间 join
    /// 回合段（强制回合研究连接键，ADR-229 D2）。
    pub fn note_faint(&mut self, t_usec: u64) {
        if self.faints_usec.len() < TIMING_MAX_FAINTS {
            self.faints_usec.push(t_usec);
        } else {
            self.dropped += 1;
        }
    }

    /// 跨局复位（与 [`TurnTimingProbe::reset`] 同调用点——同流换钥分支）。
    pub fn reset(&mut self) {
        *self = Self::default();
    }

    /// 已观测回合数（诊断 / 日志）。
    pub fn turns_observed(&self) -> usize {
        self.turns.len()
    }

    /// 重复到达累计次数（含未入表的后续重复；诊断）。
    pub fn dup_arrivals(&self) -> u32 {
        self.dup_arrivals
    }

    /// 摘要 JSON（camelCase；`caveat` / `ref` **恒随行**——ADR-229 D2 观测口径声明；
    /// 消费端必须按 `schema` 分形态，timing_v1/timing_v2 不可互读）。
    pub fn summary_json(&self) -> String {
        let turns: Vec<serde_json::Value> = self
            .turns
            .iter()
            .map(|t| {
                let mut obj = serde_json::Map::new();
                obj.insert("turn".to_string(), serde_json::json!(t.turn));
                if let Some(gap) = t.dup_gap_usec {
                    obj.insert("dupGapMs".to_string(), serde_json::json!(gap / 1000));
                }
                obj.insert(
                    "t131aMs".to_string(),
                    serde_json::json!(t
                        .arrivals_usec
                        .iter()
                        .map(|u| u / 1000)
                        .collect::<Vec<_>>()),
                );
                obj.insert(
                    "announces".to_string(),
                    serde_json::json!(t
                        .announces
                        .iter()
                        .map(|a| serde_json::json!({ "t": a.t_usec / 1000, "d": a.describe }))
                        .collect::<Vec<_>>()),
                );
                if let Some(pf) = t.perform_first_usec {
                    obj.insert("t1324FirstMs".to_string(), serde_json::json!(pf / 1000));
                }
                serde_json::Value::Object(obj)
            })
            .collect();
        serde_json::json!({
            "schema": TIMING_SUMMARY_SCHEMA,
            "caveat": TIMING_SUMMARY_CAVEAT,
            "ref": "ADR-229",
            "turns": turns,
            "faintsMs": self.faints_usec.iter().map(|u| u / 1000).collect::<Vec<_>>(),
            "turnsObserved": self.turns.len(),
            "dupArrivals": self.dup_arrivals,
            "dropped": self.dropped,
        })
        .to_string()
    }

    /// 取（或按需创建）回合条目；超上限 ⇒ 计数入 `dropped` 并返回 `None`（不静默、不 panic）。
    fn entry_mut(&mut self, turn: u32) -> Option<&mut TurnTimingEntry> {
        if let Some(pos) = self.turns.iter().position(|e| e.turn == turn) {
            return self.turns.get_mut(pos);
        }
        if self.turns.len() >= TIMING_SUMMARY_MAX_TURNS {
            self.dropped += 1;
            return None;
        }
        self.turns.push(TurnTimingEntry {
            turn,
            dup_gap_usec: None,
            arrivals_usec: Vec::new(),
            announces: Vec::new(),
            perform_first_usec: None,
        });
        self.turns.last_mut()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_arrival_index_one_zero_gap() {
        let mut probe = TurnTimingProbe::new();
        let arrival = probe.note_turn_arrival(7, 1_000);
        assert_eq!(arrival.index, 1);
        assert!(!arrival.is_duplicate());
        assert_eq!(arrival.gap_usec, 0);
        assert_eq!(
            probe.state(),
            Some(TurnTimingState {
                turn: 7,
                first_t_usec: 1_000,
                arrivals: 1
            })
        );
    }

    #[test]
    fn duplicate_arrivals_accumulate_index_and_gap_against_first() {
        let mut probe = TurnTimingProbe::new();
        probe.note_turn_arrival(7, 1_000);
        let second = probe.note_turn_arrival(7, 1_250_100);
        assert_eq!(second.index, 2);
        assert!(second.is_duplicate());
        assert_eq!(second.gap_usec, 1_249_100);
        // 第三次（超出「双方各确认一次」）仍如实累计——异常本身是可离线判读的观测。
        let third = probe.note_turn_arrival(7, 1_300_000);
        assert_eq!(third.index, 3);
        assert_eq!(third.gap_usec, 1_299_000);
    }

    #[test]
    fn value_change_starts_new_sequence() {
        let mut probe = TurnTimingProbe::new();
        probe.note_turn_arrival(7, 1_000);
        probe.note_turn_arrival(7, 2_000);
        let next = probe.note_turn_arrival(8, 9_000);
        assert_eq!(next.index, 1);
        assert_eq!(next.gap_usec, 0);
        assert_eq!(
            probe.state(),
            Some(TurnTimingState {
                turn: 8,
                first_t_usec: 9_000,
                arrivals: 1
            })
        );
    }

    #[test]
    fn value_reverting_after_change_starts_new_sequence() {
        // 计数单调非减是假设；回退值（新局未 reset 的兜底路径）如实开新序列，不硬猜为重复。
        let mut probe = TurnTimingProbe::new();
        probe.note_turn_arrival(5, 1_000);
        probe.note_turn_arrival(6, 2_000);
        let back = probe.note_turn_arrival(5, 3_000);
        assert_eq!(back.index, 1);
        assert_eq!(back.gap_usec, 0);
    }

    #[test]
    fn reset_clears_sequence() {
        let mut probe = TurnTimingProbe::new();
        probe.note_turn_arrival(3, 1_000);
        probe.reset();
        assert_eq!(probe.state(), None);
        // 复位后同值到达不得伪判重复（换局首值恰与旧局末值相同的主防场景）。
        let after = probe.note_turn_arrival(3, 50_000);
        assert_eq!(after.index, 1);
        assert_eq!(after.gap_usec, 0);
    }

    #[test]
    fn clock_backwards_saturates_to_zero() {
        let mut probe = TurnTimingProbe::new();
        probe.note_turn_arrival(7, 5_000);
        let back = probe.note_turn_arrival(7, 4_000);
        assert_eq!(back.gap_usec, 0, "负间隔饱和为 0，不 panic、不伪数");
    }

    #[test]
    fn log_line_format_is_locked() {
        // 格式锁：离线分析工具（tools/protocol/timing_calibration.py）按此逐字解析，
        // 改动必须同步两端（本测试即改动防线）。
        let mut probe = TurnTimingProbe::new();
        assert_eq!(
            probe.note_turn_arrival(7, 100).log_line(),
            "[timing] kind=turn turn=7 idx=1 dup=0 gap_usec=0 t_usec=100"
        );
        assert_eq!(
            probe.note_turn_arrival(7, 1_250_100).log_line(),
            "[timing] kind=turn turn=7 idx=2 dup=1 gap_usec=1250000 t_usec=1250100"
        );
        assert_eq!(
            action_arrival_line(0x130b, 42),
            "[timing] kind=action mt=130b t_usec=42"
        );
        assert_eq!(perform_arrival_line(42), "[timing] kind=perform t_usec=42");
    }

    // ---- ADR-135 P1-b / ADR-229：BattleTimingSummary（单局时长摘要 v2） ----

    fn arrival(turn: u32, index: u32, gap_usec: u64) -> TurnArrival {
        TurnArrival {
            turn,
            index,
            gap_usec,
            t_usec: 0,
        }
    }

    /// 带真实到达时刻的 arrival（v2 全序列观测需要；t_usec 与 gap 一致性由调用方保证）。
    fn arrival_at(turn: u32, index: u32, t_usec: u64, gap_usec: u64) -> TurnArrival {
        TurnArrival {
            turn,
            index,
            gap_usec,
            t_usec,
        }
    }

    #[test]
    fn summary_v2_records_arrivals_announces_perform_and_faints() {
        let mut s = BattleTimingSummary::new();
        // 回合 1：131a 首达 1.0s、重复 2.25s；两条宣告；首个 0x1324 = 4.0s。
        s.note_turn_arrival(&arrival_at(1, 1, 1_000_000, 0));
        s.note_announce_arrival(1_500_000, "技能#7070010");
        s.note_announce_arrival(3_900_000, "换人");
        s.note_turn_arrival(&arrival_at(1, 2, 2_250_000, 1_250_000));
        s.note_perform_arrival(4_000_000);
        s.note_perform_arrival(4_100_000); // 同回合后续帧不覆盖首个
        s.note_faint(4_050_000);
        let json = s.summary_json();
        assert!(json.contains("\"schema\":\"timing_v2\""), "json={json}");
        assert!(
            json.contains("\"caveat\":\"arrival_observation_only\""),
            "caveat 恒随行（ADR-229 D2）: {json}"
        );
        assert!(json.contains("\"ref\":\"ADR-229\""), "json={json}");
        assert!(!json.contains("lockToSettle"), "死通道字段不得再出现: {json}");
        assert!(json.contains("\"dupGapMs\":1250"), "json={json}");
        assert!(
            json.contains("\"t131aMs\":[1000,2250]"),
            "全序列到达事实: {json}"
        );
        assert!(
            json.contains("\"announces\":[{\"d\":\"技能#7070010\",\"t\":1500},{\"d\":\"换人\",\"t\":3900}]"),
            "逐条宣告: {json}"
        );
        assert!(json.contains("\"t1324FirstMs\":4000"), "只保留首个: {json}");
        assert!(json.contains("\"faintsMs\":[4050]"), "json={json}");
        assert_eq!(s.turns_observed(), 1);
        assert_eq!(s.dup_arrivals(), 1);
        assert!(json.contains("\"dropped\":0"), "json={json}");
    }

    #[test]
    fn summary_v2_drops_without_current_turn_and_keeps_first_dup() {
        let mut s = BattleTimingSummary::new();
        // 宣告先于任何 0x131a ⇒ 无当前回合：计 dropped（不静默）。
        s.note_announce_arrival(500_000, "技能#1");
        assert!(s.summary_json().contains("\"dropped\":1"));
        // 回合 2 的重复只取首个间隔；第三、四次到达超 H1 但仍入序列。
        s.note_turn_arrival(&arrival_at(2, 1, 1_000_000, 0));
        s.note_turn_arrival(&arrival_at(2, 2, 1_500_000, 500_000));
        s.note_turn_arrival(&arrival_at(2, 3, 1_900_000, 900_000));
        let json = s.summary_json();
        assert!(json.contains("\"dupGapMs\":500"), "首个重复间隔为准: {json}");
        assert_eq!(s.dup_arrivals(), 2, "重复累计 = 2");
        assert!(json.contains("\"t131aMs\":[1000,1500,1900]"), "json={json}");
    }

    #[test]
    fn summary_v2_no_reset_same_turn_numbers_carry_over_dbt031() {
        // DBT-PROTO-031 复现：不复位时新局 turn 1 命中旧局条目——旧值幸存、新局观测被吞。
        let mut s = BattleTimingSummary::new();
        s.note_turn_arrival(&arrival_at(1, 1, 1_000_000, 0));
        s.note_announce_arrival(2_000_000, "技能#7");
        // 新局未复位，同 turn 号：旧 announces 幸存（污染），新 131a 到达进同一条目序列。
        s.note_turn_arrival(&arrival_at(1, 1, 60_000_000, 0));
        let json = s.summary_json();
        assert!(json.contains("技能#7"), "污染事实如实呈现（本测试即缺陷复现）: {json}");
        assert_eq!(s.turns_observed(), 1);
        // 复位（0x3bc 新对局纪元，ADR-229 D1）⇒ 新局条目干净。
        s.reset();
        s.note_turn_arrival(&arrival_at(1, 1, 120_000_000, 0));
        let json = s.summary_json();
        assert!(!json.contains("技能#7"), "复位后不得携带: {json}");
        assert!(json.contains("\"turnsObserved\":1"), "json={json}");
    }

    #[test]
    fn summary_v2_per_turn_caps_count_dropped() {
        let mut s = BattleTimingSummary::new();
        s.note_turn_arrival(&arrival_at(1, 1, 1_000_000, 0));
        // 10 条宣告 > 8 ⇒ 2 计 dropped。
        for i in 0..(TIMING_MAX_ANNOUNCES_PER_TURN + 2) {
            s.note_announce_arrival(2_000_000 + i as u64 * 1_000, "技能#1");
        }
        // 首达已占 1 序列位，再 9 次 > 8 ⇒ 2 计 dropped（累计 4）。
        for i in 0..(TIMING_MAX_ARRIVALS_PER_TURN + 1) {
            s.note_turn_arrival(&arrival_at(1, 2, 3_000_000 + i as u64 * 1_000, 2_000_000));
        }
        assert!(s.summary_json().contains("\"dropped\":4"), "超限计数不静默");
        // 17 次阵亡 > 16 ⇒ 1 计 dropped（累计 5）。
        for i in 0..(TIMING_MAX_FAINTS + 1) {
            s.note_faint(5_000_000 + i as u64 * 1_000);
        }
        assert!(s.summary_json().contains("\"dropped\":5"));
    }

    #[test]
    fn summary_caps_turns_and_resets() {
        let mut s = BattleTimingSummary::new();
        for turn in 1..=(TIMING_SUMMARY_MAX_TURNS as u32 + 3) {
            s.note_turn_arrival(&arrival(turn, 1, 0));
        }
        assert_eq!(s.turns_observed(), TIMING_SUMMARY_MAX_TURNS);
        assert!(
            s.summary_json().contains("\"dropped\":3"),
            "超上限计数不静默: {}",
            s.summary_json()
        );
        s.reset();
        assert_eq!(s.turns_observed(), 0);
        assert!(s.summary_json().contains("\"turnsObserved\":0"));
    }
}
