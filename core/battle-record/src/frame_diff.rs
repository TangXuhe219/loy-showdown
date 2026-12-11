//! 逐帧回放闸（RM 线 1a）：**帧序列契约 + 纯比对器**。
//!
//! ## 是什么
//!
//! 一次确定性回放的「帧」= 一次引擎调用的可观测结果：
//! - `op`：调用种类（`pre_action` / `turn`）；
//! - `pre` / `post`：调用前后的**状态指纹**（由驱动侧装配，本模块不解释其内容，
//!   只做逐字节相等判定——指纹算法归消费方，契约层不引入引擎依赖）；
//! - `events`：本次调用新增的**事件序列**（规范化 JSON 串，有序；顺序是语义的一部分）；
//! - `detail`：调用返回值等补充事实（如 `pre_action` 的 bool）。
//!
//! 生成侧（同输入）跑一遍得到基准帧序列，重放侧再跑一遍得到实际帧序列；
//! [`compare_frames`] 逐项比对并给出**逐条失配**（第几帧、哪个域、两侧值）。
//!
//! ## 为什么不放在 battle-core
//!
//! 本模块是**纯数据 + 纯函数**（零引擎依赖），与 `battle-record` 的契约层定位一致：
//! 四端与服务端都能消费同一份「帧序列比对报告」；引擎驱动仍在 `battle-core`
//! （L1-001 / L1-016：隔离变化点，比对口径只有一份实现）。
//!
//! ## 一致性的机械判据
//!
//! - 帧数不同 ⇒ `frame_count` 失配（少/多一帧就是行为分叉，不按「前 N 帧都对」放行）；
//! - 同帧 `turn` / `op` / `detail` / `pre` / `post` 任一不同 ⇒ 对应域一条失配；
//! - 事件序列按**下标逐项**比对：首个不同事件报告双侧原文；长度不同按「缺/多」报告。
//!
//! 判定只做**事实比对**，不判断「哪侧正确」——两侧值原样保留，归因留给调用方（L1-019）。

use serde::{Deserialize, Serialize};

/// 一帧（一次引擎调用的可观测结果）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    /// 全局调用序（0 起；跨回合单调递增）。
    pub seq: u64,
    /// 调用发生时的引擎回合号（`BattleState.turn`）。
    pub turn: i32,
    /// 调用种类：`pre_action` | `turn`（消费方自定义，比对按字面相等）。
    pub op: String,
    /// 调用前状态指纹。
    pub pre: String,
    /// 调用后状态指纹。
    pub post: String,
    /// 本次调用新增事件（规范化串，**有序**；空 = 本次调用无事件）。
    #[serde(default)]
    pub events: Vec<String>,
    /// 补充事实（如 `pre_action` 返回值）；`None` = 无补充事实。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl Frame {
    pub fn new(
        seq: u64,
        turn: i32,
        op: impl Into<String>,
        pre: impl Into<String>,
        post: impl Into<String>,
    ) -> Self {
        Self {
            seq,
            turn,
            op: op.into(),
            pre: pre.into(),
            post: post.into(),
            events: Vec::new(),
            detail: None,
        }
    }
}

/// 失配域（机械可判，不互相覆盖）。
pub const DOMAIN_FRAME_COUNT: &str = "frame_count";
pub const DOMAIN_SEQ: &str = "seq";
pub const DOMAIN_TURN: &str = "turn";
pub const DOMAIN_OP: &str = "op";
pub const DOMAIN_PRE_STATE: &str = "pre_state";
pub const DOMAIN_POST_STATE: &str = "post_state";
pub const DOMAIN_DETAIL: &str = "detail";
pub const DOMAIN_EVENT: &str = "event";

/// 一条失配（两侧值原样保留）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mismatch {
    /// 帧下标（0 起；`frame_count` 域 = 首个缺失/多余帧下标）。
    pub frame: usize,
    /// 帧全局调用序（缺失侧取另一侧的 seq）。
    pub seq: u64,
    /// 帧回合号（缺失侧取另一侧的 turn；`frame_count` 域可为 -1）。
    pub turn: i32,
    /// 失配域（`DOMAIN_*` 常量之一）。
    pub domain: String,
    /// 事件下标（仅 `event` 域）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub event_index: Option<usize>,
    /// 基准侧原文。
    pub expected: String,
    /// 重放侧原文。
    pub actual: String,
}

/// 比对结果。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameDiff {
    pub frames_expected: usize,
    pub frames_actual: usize,
    /// 完全一致的帧数（`min(len)` 内逐帧全等）。
    pub matched_frames: usize,
    /// 逐条失配（帧数超集部分按 `frame_count` 逐帧登记）。
    pub mismatches: Vec<Mismatch>,
}

impl FrameDiff {
    /// 严格一致 = 无失配且帧数相等。
    pub fn is_match(&self) -> bool {
        self.mismatches.is_empty()
            && self.frames_expected == self.frames_actual
            && self.matched_frames == self.frames_expected
    }
}

/// 逐帧严格比对（不复用任何模糊口径：多一帧/少一帧都算失配）。
pub fn compare_frames(expected: &[Frame], actual: &[Frame]) -> FrameDiff {
    let mut diff = FrameDiff {
        frames_expected: expected.len(),
        frames_actual: actual.len(),
        matched_frames: 0,
        mismatches: Vec::new(),
    };
    let common = expected.len().min(actual.len());
    for index in 0..common {
        let (want, got) = (&expected[index], &actual[index]);
        let mut frame_mismatch = false;
        let mut push = |domain: &str,
                        event_index: Option<usize>,
                        expected_value: String,
                        actual_value: String| {
            diff.mismatches.push(Mismatch {
                frame: index,
                seq: want.seq,
                turn: want.turn,
                domain: domain.to_string(),
                event_index,
                expected: expected_value,
                actual: actual_value,
            });
        };
        if want.seq != got.seq {
            frame_mismatch = true;
            push(DOMAIN_SEQ, None, want.seq.to_string(), got.seq.to_string());
        }
        if want.turn != got.turn {
            frame_mismatch = true;
            push(
                DOMAIN_TURN,
                None,
                want.turn.to_string(),
                got.turn.to_string(),
            );
        }
        if want.op != got.op {
            frame_mismatch = true;
            push(DOMAIN_OP, None, want.op.clone(), got.op.clone());
        }
        if want.pre != got.pre {
            frame_mismatch = true;
            push(DOMAIN_PRE_STATE, None, want.pre.clone(), got.pre.clone());
        }
        if want.post != got.post {
            frame_mismatch = true;
            push(DOMAIN_POST_STATE, None, want.post.clone(), got.post.clone());
        }
        if want.detail != got.detail {
            frame_mismatch = true;
            push(
                DOMAIN_DETAIL,
                None,
                format!("{:?}", want.detail),
                format!("{:?}", got.detail),
            );
        }
        // 事件序列：下标逐项 + 长度差逐条登记（不折叠成「整体不同」）。
        let event_common = want.events.len().min(got.events.len());
        for event_index in 0..event_common {
            if want.events[event_index] != got.events[event_index] {
                frame_mismatch = true;
                push(
                    DOMAIN_EVENT,
                    Some(event_index),
                    want.events[event_index].clone(),
                    got.events[event_index].clone(),
                );
            }
        }
        if want.events.len() != got.events.len() {
            frame_mismatch = true;
            let (longer_side, longer) = if want.events.len() > got.events.len() {
                ("expected", &want.events)
            } else {
                ("actual", &got.events)
            };
            for event_index in event_common..longer.len() {
                push(
                    DOMAIN_EVENT,
                    Some(event_index),
                    if longer_side == "expected" {
                        longer[event_index].clone()
                    } else {
                        String::new()
                    },
                    if longer_side == "actual" {
                        longer[event_index].clone()
                    } else {
                        String::new()
                    },
                );
            }
        }
        if !frame_mismatch {
            diff.matched_frames += 1;
        }
    }
    // 帧数超集：逐帧登记（不带内容，只登记「基准有/重放无」）。
    for index in common..expected.len() {
        diff.mismatches.push(Mismatch {
            frame: index,
            seq: expected[index].seq,
            turn: expected[index].turn,
            domain: DOMAIN_FRAME_COUNT.to_string(),
            event_index: None,
            expected: format!("frame#{} op={}", expected[index].seq, expected[index].op),
            actual: "<missing>".to_string(),
        });
    }
    for index in common..actual.len() {
        diff.mismatches.push(Mismatch {
            frame: index,
            seq: actual[index].seq,
            turn: actual[index].turn,
            domain: DOMAIN_FRAME_COUNT.to_string(),
            event_index: None,
            expected: "<missing>".to_string(),
            actual: format!("frame#{} op={}", actual[index].seq, actual[index].op),
        });
    }
    diff
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(seq: u64, turn: i32, op: &str, pre: &str, post: &str, events: &[&str]) -> Frame {
        Frame {
            seq,
            turn,
            op: op.to_string(),
            pre: pre.to_string(),
            post: post.to_string(),
            events: events.iter().map(|s| s.to_string()).collect(),
            detail: None,
        }
    }

    fn sample() -> Vec<Frame> {
        vec![
            frame(
                0,
                1,
                "pre_action",
                "s0",
                "s1",
                &["{\"kind\":\"phase_start\"}"],
            ),
            frame(
                1,
                1,
                "turn",
                "s1",
                "s2",
                &[
                    "{\"kind\":\"damage\",\"damage\":42}",
                    "{\"kind\":\"faint\",\"pet\":\"p3\"}",
                ],
            ),
        ]
    }

    #[test]
    fn identical_sequences_match() {
        let diff = compare_frames(&sample(), &sample());
        assert!(diff.is_match(), "{diff:?}");
        assert_eq!(diff.matched_frames, 2);
        assert!(diff.mismatches.is_empty());
    }

    #[test]
    fn damage_value_and_order_are_compared_item_by_item() {
        let expected = sample();
        let mut actual = sample();
        actual[1].events[0] = "{\"kind\":\"damage\",\"damage\":41}".to_string();
        let diff = compare_frames(&expected, &actual);
        assert!(!diff.is_match());
        assert_eq!(diff.matched_frames, 1);
        assert_eq!(diff.mismatches.len(), 1);
        let mismatch = &diff.mismatches[0];
        assert_eq!(mismatch.domain, DOMAIN_EVENT);
        assert_eq!(mismatch.frame, 1);
        assert_eq!(mismatch.event_index, Some(0));
        assert!(mismatch.expected.contains("\"damage\":42"));
        assert!(mismatch.actual.contains("\"damage\":41"));

        // 顺序互换同样是失配（不是「集合相同」）。
        let mut swapped = sample();
        swapped[1].events.swap(0, 1);
        let diff = compare_frames(&expected, &swapped);
        assert!(!diff.is_match());
        assert_eq!(diff.mismatches[0].domain, DOMAIN_EVENT);
        assert_eq!(diff.mismatches[0].event_index, Some(0));
    }

    #[test]
    fn missing_and_extra_frames_are_counted() {
        let expected = sample();
        let truncated = &expected[..1];
        let diff = compare_frames(expected.as_slice(), truncated);
        assert!(!diff.is_match());
        assert_eq!(diff.mismatches.len(), 1);
        assert_eq!(diff.mismatches[0].domain, DOMAIN_FRAME_COUNT);
        assert_eq!(diff.mismatches[0].expected, "frame#1 op=turn");
        assert_eq!(diff.mismatches[0].actual, "<missing>");

        let mut extra = sample();
        extra.push(frame(2, 2, "pre_action", "s2", "s3", &[]));
        let diff = compare_frames(&expected, &extra);
        assert!(!diff.is_match());
        assert_eq!(diff.mismatches.len(), 1);
        assert_eq!(diff.mismatches[0].expected, "<missing>");
        assert_eq!(diff.mismatches[0].actual, "frame#2 op=pre_action");
    }

    #[test]
    fn state_fingerprint_drift_is_reported_per_frame() {
        let expected = sample();
        let mut actual = sample();
        actual[0].post = "s1-drift".to_string();
        let diff = compare_frames(&expected, &actual);
        assert_eq!(diff.mismatches.len(), 1);
        assert_eq!(diff.mismatches[0].domain, DOMAIN_POST_STATE);
        assert_eq!(diff.mismatches[0].expected, "s1");
        assert_eq!(diff.mismatches[0].actual, "s1-drift");
    }

    #[test]
    fn event_length_difference_is_reported_not_folded() {
        let expected = sample();
        let mut actual = sample();
        actual[1].events.pop();
        let diff = compare_frames(&expected, &actual);
        assert_eq!(diff.mismatches.len(), 1);
        assert_eq!(diff.mismatches[0].domain, DOMAIN_EVENT);
        assert_eq!(diff.mismatches[0].event_index, Some(1));
        assert!(diff.mismatches[0].expected.contains("faint"));
        assert_eq!(diff.mismatches[0].actual, "");
    }

    #[test]
    fn roundtrip_json_keeps_report_shape() {
        let mut actual = sample();
        actual[0].post = "drift".into();
        let diff = compare_frames(&sample(), &actual);
        let json = serde_json::to_string(&diff).unwrap();
        assert!(json.contains("\"framesExpected\":2"));
        let back: FrameDiff = serde_json::from_str(&json).unwrap();
        assert_eq!(back, diff);
    }
}
