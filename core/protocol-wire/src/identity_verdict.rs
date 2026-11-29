//! ADR-225 AD-1/AD-3：**每局身份校验**（battle-scope identity validation）纯函数层。
//!
//! 与旧机制（ADR-177 D3）的差别是**判定时机与生命周期的改变**，不是新增字段：
//!
//! | | 旧（ADR-177 D3） | 新（本模块） |
//! |---|---|---|
//! | 时机 | 锚点为空时**一次**对称消除 | 每局都用锚点对照 roster **校验** |
//! | 锚点生命周期 | 写后永不覆盖 | 每局校验；二义时由角标证据刷新（AD-2/AD-3） |
//! | 输出 | 只写文件 | 每局给出 `FrameIdentity`（侧别 + 状态 + 依据） |
//!
//! 为什么必须改：锚点是**机器级**的（一台机器一个文件），用户在这台机器上换号登录后，
//! 旧策略会让「本局锚点 ∉ 双方」被静默当成观战——而它既可能是真观战，也可能是锚点过期
//! （ADR-225 §2.2 实证：实验机锚点跨 26 天复用）。两者纯协议不可区分，故本模块只做
//! **分类**，把二义显式暴露给角标裁决（AD-2），**不自行猜测**（L1-019）。
//!
//! 边界：本模块零 IO、零锁、零全局状态（F12 无状态 reducer），可在单测里穷举组合。
//!
//! **归属（ADR-225 S-P2，2026-10-29 下沉）**：本模块原在
//! `desktop/src-tauri/src/assistant_identity_verdict.rs`，现下沉至此——Windows 直用 /
//! Android 经 FFI / 后续采集 Agent 必须共用**同一份**判定，禁止各端复制（L1-003 / L1-016）。
//! desktop 侧保留同名模块 re-export，调用点零改动。

use serde::Serialize;

/// 本局身份判定（喂 ADR-221 三态机 / ADR-220 `view_mode` / 上传 `myPlayerId`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FrameIdentity {
    /// 锚点在 roster 某一侧 ⇒ 上传者参战，**侧别锁定**为该 playerId。
    ///
    /// 侧别来自本局名单而非历史（这是修「侧别反」的关键：反馈 42 的整局反标，
    /// 根因是复用了上一局/机器级的侧别假设）。
    Participate { my_player_id: u64 },
    /// 锚点存在且**不在** roster 任何一侧，且角标证据确认自己也不在场 ⇒ 真观战。
    Spectate,
    /// 无锚点，或锚点不在 roster 但尚无角标证据 —— **二义**（观战 ∨ 锚点过期）。
    ///
    /// 消费方（ADR-221 三态机）按 `unknown` 处理：先给简化面板、禁写身份，
    /// 待角标裁决（AD-2）返回后再热切换。**禁止**把本状态当作 spectate 统计。
    Unresolved { anchor: Option<u64> },
}

impl FrameIdentity {
    /// 是否可进入「上传者本人参战」口径（与 ADR-220 `attributed` / ADR-225 AD-5 同语义）。
    pub fn is_participant(self) -> bool {
        matches!(self, FrameIdentity::Participate { .. })
    }

    /// 侧别 playerId（未锁定时 None —— 消费方不得用历史值补位）。
    pub fn my_side(self) -> Option<u64> {
        match self {
            FrameIdentity::Participate { my_player_id } => Some(my_player_id),
            _ => None,
        }
    }

    /// ADR-221/ADR-220 口径的模式串（单源，避免各端各写一套词汇）。
    pub fn mode_str(self) -> &'static str {
        match self {
            FrameIdentity::Participate { .. } => "participate",
            FrameIdentity::Spectate => "spectate",
            FrameIdentity::Unresolved { .. } => "unknown",
        }
    }
}

/// 从 roster 提取**去重后的**有效侧 id（`> 0`；0x132c 行 playerId 可为 0，
/// 单侧行 + 对侧 0 的帧实测存在 ⇒ 0 不算有效分组，与 `pvp_stats::view_mode_of` 同口径）。
pub fn valid_side_ids(side_player_ids: &[u64]) -> Vec<u64> {
    let mut ids: Vec<u64> = side_player_ids.iter().copied().filter(|id| *id > 0).collect();
    ids.sort_unstable();
    ids.dedup();
    ids
}

/// AD-1 每局校验：锚点 × roster ⇒ 本局身份。
///
/// - `anchor`：本机锚点（Android = `side_calibration.my_player_id`；Windows =
///   `assistant_own_identity.json` 的 playerId；None/0 = 未配置）；
/// - `side_player_ids`：本局 roster 的 `pets[].playerId`（可重复、可含 0）。
///
/// 语义只有两条：
/// 1. 锚点命中某侧 ⇒ `Participate` + 侧别锁定（**不关心**锚点是 manual/auto/badge 哪个来源
///    ——来源只影响能否被刷新，不影响本局判定）；
/// 2. 其余 ⇒ `Unresolved`（含「无锚点」与「锚点不在场」）。**本函数永不返回 Spectate**：
///    判观战需要「自己确实不在场」的正面证据（角标），仅凭「锚点不在名单」既可能是观战
///    也可能是换号 —— 那是 AD-2 角标裁决的职责。
pub fn judge_frame_identity(anchor: Option<u64>, side_player_ids: &[u64]) -> FrameIdentity {
    let anchor = anchor.filter(|id| *id > 0);
    let sides = valid_side_ids(side_player_ids);
    match anchor {
        Some(pid) if sides.contains(&pid) => FrameIdentity::Participate { my_player_id: pid },
        other => FrameIdentity::Unresolved { anchor: other },
    }
}

/// ADR-392：锚点新鲜度门（秒）。
///
/// 背景（2026-11-23 实机取证，`ledger_1795410362717_680060_1` + assistant.log 全时间线）：
/// 用户在同一台 PC 交替登录两个账号（604988215 / 907128850），角标探测（AD-2）在每次
/// 二义局都**正确**追踪了换号（OCR conf 0.99+，11-12/11-13 各刷新一次）。缺陷在追踪
/// 会中断：换号后若一直没有「锚点不在场」的二义局，锚点长期停留在他号——而**自己两号
/// 互打的局里，陈旧锚点必然命中 roster 两侧之一** ⇒ AD-1 判「锚点有效」⇒
/// `needsBadgeProbe=false` ⇒ 角标复核永不触发 ⇒ 整局侧别判反（好友对战实锤，
/// 引擎未播种/无预估/无收束/我方进临时槽四症状同源）。
///
/// 规则：锚点文件距上次写入超过本常数 ⇒ 本局**不采信**（按 None 判，必然二义 ⇒
/// 触发一次角标复核 ⇒ 复核即刷新文件，自愈）。阈值 12h：跨夜连打（实测常到凌晨）
/// 不误伤，隔天首局复核一次，OCR 开销 ~50-150ms 且每局至多一次。
/// Windows / Android 单源（本 crate 同一份实现，FFI 同步）。
pub const ANCHOR_STALE_AFTER_SECS: u64 = 12 * 3600;

/// 新鲜度门纯函数：`anchor` = 锚点 playerId；`age_secs` = 锚点文件 mtime 距今秒数
/// （`None` = 读不到 mtime/时钟回拨 ⇒ **视为陈旧**，宁缺毋假，L1-019）。
///
/// 返回本局可采信的锚点（陈旧/无年龄 ⇒ `None`，调用方按「无锚点」判 ⇒ 二义 ⇒ 角标复核）。
pub fn mask_stale_anchor(anchor: Option<u64>, age_secs: Option<u64>) -> Option<u64> {
    match age_secs {
        Some(age) if age <= ANCHOR_STALE_AFTER_SECS => anchor,
        _ => None,
    }
}

/// AD-2 角标裁决：二义局拿到「角标读数（= 当前登录账号自己的 id）」后定案。
///
/// 入参 `badge_id` = 角标 OCR 结果（已归一为 u64）。三条出口：
/// 1. 角标命中某侧 ⇒ **换号参战**：`Participate`，且调用方应刷新锚点（`RefreshAnchor`）；
/// 2. 角标存在但不在场 ⇒ **真观战**：`Spectate`（角标证明「我登录的是这个号，而它没下场」）；
/// 3. 角标读不出（None）⇒ 维持 `Unresolved`，**不猜**。
///
/// 注意与 AD-1 的对称性：AD-1 用「已知锚点」判参战；AD-2 用「角标读数」判参战或观战。
/// 两者都不推断侧别以外的信息（不猜段位、不猜对手）。
pub fn judge_badge_verdict(badge_id: Option<u64>, side_player_ids: &[u64]) -> BadgeVerdict {
    let sides = valid_side_ids(side_player_ids);
    match badge_id.filter(|id| *id > 0) {
        Some(pid) if sides.contains(&pid) => BadgeVerdict {
            identity: FrameIdentity::Participate { my_player_id: pid },
            // 角标与锚点不一致（或锚点缺失）时才需要刷新——同值刷新是空写，调用方按
            // `should_refresh_anchor` 决定是否落盘，避免每局都写文件。
            should_refresh_anchor: true,
        },
        Some(_) => BadgeVerdict {
            identity: FrameIdentity::Spectate,
            // 观战不改锚点：锚点代表「本机主用账号」，观战别人的局不该把它抹掉。
            should_refresh_anchor: false,
        },
        None => BadgeVerdict {
            identity: FrameIdentity::Unresolved { anchor: None },
            should_refresh_anchor: false,
        },
    }
}

/// AD-2 裁决结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BadgeVerdict {
    pub identity: FrameIdentity,
    /// 是否应把角标 id 写回锚点文件（`source=badge`）。
    pub should_refresh_anchor: bool,
}

/// 角标 OCR 原文 → playerId（纯解析；不做 IO）。
///
/// 规则（对齐 `tools/badge_calibration/badge_roi.json` 与实拍形态）：
/// - 只保留 ASCII 数字（角标是纯数字，OCR 可能混入空格/全角/描边误识字母）；
/// - 长度 5..=12（实测 6 位老号与 9 位新号；上下界防把整行 UI 文字当 id）；
/// - 结果 > 0。
///
/// 违反任一条 ⇒ `None`（调用方按「读不出」处理，不猜）。
pub fn parse_badge_text(raw: &str) -> Option<u64> {
    // 全角数字先归一（OCR 引擎偶发输出全角）。
    let normalized: String = raw
        .chars()
        .map(|c| match c {
            '０'..='９' => char::from_u32(c as u32 - '０' as u32 + '0' as u32).unwrap_or(c),
            other => other,
        })
        .filter(|c| c.is_ascii_digit())
        .collect();
    if normalized.len() < 5 || normalized.len() > 12 {
        return None;
    }
    normalized.parse::<u64>().ok().filter(|id| *id > 0)
}

/// 身份判定 → `identity_verdict` 事件载荷 JSON（三端消费面契约，单源）。
///
/// 形状（键名 camelCase，与 TS 侧 `IdentityVerdictPayload` 同形）：
/// `{"mode":"participate|spectate|unknown","myPlayerId":u64|null,"anchor":u64|null,
///   "needsBadgeProbe":bool,"sidePlayerIds":[u64..]}`
///
/// `sidePlayerIds` 一并下发：角标裁决需要同一份名单（消费端不必再拉一次 roster
/// 缓存，避免「裁决时名单已换成下一局」的竞态）。
pub fn identity_feed_json(
    identity: FrameIdentity,
    anchor: Option<u64>,
    side_player_ids: &[u64],
    needs_badge_probe: bool,
) -> String {
    let payload = serde_json::json!({
        "mode": identity.mode_str(),
        "myPlayerId": identity.my_side(),
        "anchor": anchor,
        "needsBadgeProbe": needs_badge_probe,
        "sidePlayerIds": side_player_ids,
    });
    payload.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 锚点命中某侧 ⇒ 参战 + **侧别锁定为该侧**（修反馈 42「整局反标」的核心断言）。
    #[test]
    fn anchor_in_roster_locks_side() {
        let id = judge_frame_identity(Some(584_966), &[584_966, 907_128_850]);
        assert_eq!(id, FrameIdentity::Participate { my_player_id: 584_966 });
        assert_eq!(id.my_side(), Some(584_966));
        assert!(id.is_participant());
        assert_eq!(id.mode_str(), "participate");

        // 换一侧同样成立（不依赖名单顺序）。
        let id2 = judge_frame_identity(Some(907_128_850), &[584_966, 907_128_850]);
        assert_eq!(id2.my_side(), Some(907_128_850));
    }

    /// **实验局形态**：观战者自己的 id 不在双方 ⇒ 二义（不得直接判观战）。
    #[test]
    fn anchor_absent_is_ambiguous_not_spectate() {
        let id = judge_frame_identity(Some(604_988_215), &[584_966, 907_128_850]);
        assert_eq!(id, FrameIdentity::Unresolved { anchor: Some(604_988_215) });
        assert!(!id.is_participant());
        assert_eq!(id.my_side(), None, "未锁定侧别时不得返回任何 playerId");
        assert_eq!(id.mode_str(), "unknown");
    }

    /// 无锚点 ⇒ 二义（旧客户端/未配置机器）。
    #[test]
    fn no_anchor_is_ambiguous() {
        assert_eq!(
            judge_frame_identity(None, &[1, 2]),
            FrameIdentity::Unresolved { anchor: None }
        );
        // 0 锚点等价于未配置（客户端占位值不得当作真 id）。
        assert_eq!(
            judge_frame_identity(Some(0), &[1, 2]),
            FrameIdentity::Unresolved { anchor: None }
        );
    }

    /// ADR-392 新鲜度门：新鲜锚点原样放行；陈旧/无 mtime 一律不采信（含锚点命中
    /// roster 的形态——那正是「自己两号互打、陈旧锚点压制角标复核」的事故形态）。
    #[test]
    fn stale_anchor_mask_gate() {
        // 新鲜（≤12h）：原样放行。
        assert_eq!(mask_stale_anchor(Some(604_988_215), Some(0)), Some(604_988_215));
        assert_eq!(
            mask_stale_anchor(Some(604_988_215), Some(ANCHOR_STALE_AFTER_SECS)),
            Some(604_988_215),
            "恰好等于阈值 = 仍新鲜（边界闭在内侧）"
        );
        // 陈旧（>12h）：不采信——即使锚点在本局 roster 里（好友对战事故形态）。
        assert_eq!(mask_stale_anchor(Some(907_128_850), Some(ANCHOR_STALE_AFTER_SECS + 1)), None);
        assert_eq!(mask_stale_anchor(Some(907_128_850), Some(10 * 24 * 3600)), None);
        // 读不到 mtime/时钟回拨 ⇒ 视为陈旧（宁缺毋假）。
        assert_eq!(mask_stale_anchor(Some(604_988_215), None), None);
        // 本就无锚点 ⇒ 仍 None（门不发明锚点）。
        assert_eq!(mask_stale_anchor(None, Some(0)), None);
    }

    /// 角标证明「我登录的号在场」⇒ 换号参战，并要求刷新锚点。
    #[test]
    fn badge_in_roster_means_account_switched_and_refresh() {
        let v = judge_badge_verdict(Some(907_128_850), &[584_966, 907_128_850]);
        assert_eq!(v.identity, FrameIdentity::Participate { my_player_id: 907_128_850 });
        assert!(v.should_refresh_anchor, "换号必须刷新锚点，否则下局仍二义");
    }

    /// 角标存在但不在场 ⇒ 真观战；**不刷新锚点**（观战不该抹掉本机主用账号）。
    #[test]
    fn badge_absent_means_spectate_without_touching_anchor() {
        let v = judge_badge_verdict(Some(604_988_215), &[584_966, 907_128_850]);
        assert_eq!(v.identity, FrameIdentity::Spectate);
        assert_eq!(v.identity.mode_str(), "spectate");
        assert!(!v.should_refresh_anchor);
        assert!(!v.identity.is_participant());
    }

    /// 角标读不出 ⇒ 维持二义（宁可 unknown 不猜）。
    #[test]
    fn badge_unreadable_keeps_unknown() {
        let v = judge_badge_verdict(None, &[1, 2]);
        assert!(matches!(v.identity, FrameIdentity::Unresolved { .. }));
        assert!(!v.should_refresh_anchor);
    }

    /// roster 侧的 0 与重复值不影响判定（0x132c 单侧行 + 对侧 0 的帧实测存在）。
    #[test]
    fn zero_and_duplicate_side_ids_are_ignored() {
        assert_eq!(valid_side_ids(&[0, 5, 5, 0, 7]), vec![5, 7]);
        let id = judge_frame_identity(Some(5), &[0, 5, 5]);
        assert_eq!(id.my_side(), Some(5));
    }

    /// 角标解析：实拍形态（9 位）与老号（6 位）都接受；噪声/异常长度拒绝。
    #[test]
    fn parse_badge_text_accepts_real_forms_and_rejects_noise() {
        assert_eq!(parse_badge_text("907128850"), Some(907_128_850));
        assert_eq!(parse_badge_text(" 584966 "), Some(584_966));
        assert_eq!(parse_badge_text("907128850\n"), Some(907_128_850));
        // 全角数字归一（OCR 偶发）。
        assert_eq!(parse_badge_text("９０７１２８８５０"), Some(907_128_850));
        // 混入字母时只取数字（描边误识常见）。
        assert_eq!(parse_badge_text("907l2885O"), Some(9072885));
        // 长度越界 / 空 / 全非数字 ⇒ None。
        assert_eq!(parse_badge_text("1234"), None, "4 位不是有效 id");
        assert_eq!(parse_badge_text("1234567890123"), None, "13 位越界");
        assert_eq!(parse_badge_text(""), None);
        assert_eq!(parse_badge_text("abc"), None);
        assert_eq!(parse_badge_text("０"), None, "单字符全角不足 5 位");
    }

    /// `identity_feed_json` 键名/取值是三端契约（改这里等于改 TS 与 Kotlin 消费面）。
    #[test]
    fn identity_feed_json_shape_is_stable() {
        let json = identity_feed_json(
            FrameIdentity::Participate { my_player_id: 584_966 },
            Some(584_966),
            &[584_966, 907_128_850],
            false,
        );
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(v["mode"], "participate");
        assert_eq!(v["myPlayerId"], 584_966);
        assert_eq!(v["anchor"], 584_966);
        assert_eq!(v["needsBadgeProbe"], false);
        assert_eq!(v["sidePlayerIds"][0], 584_966);
        assert_eq!(v["sidePlayerIds"][1], 907_128_850);

        // 二义局：myPlayerId 为 null + needsBadgeProbe=true（消费端据此触发角标裁决）。
        let json = identity_feed_json(
            FrameIdentity::Unresolved { anchor: Some(604_988_215) },
            Some(604_988_215),
            &[584_966, 907_128_850],
            true,
        );
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(v["mode"], "unknown");
        assert!(v["myPlayerId"].is_null());
        assert_eq!(v["needsBadgeProbe"], true);
    }

    /// `FrameIdentity` 的 serde 形状（tagged）稳定——FFI/Agent 若直接序列化本枚举依赖它。
    #[test]
    fn frame_identity_serde_is_tagged() {
        let v = serde_json::to_value(FrameIdentity::Participate { my_player_id: 7 }).unwrap();
        assert_eq!(v["kind"], "participate");
        assert_eq!(v["my_player_id"], 7);
        let v = serde_json::to_value(FrameIdentity::Spectate).unwrap();
        assert_eq!(v["kind"], "spectate");
        let v = serde_json::to_value(FrameIdentity::Unresolved { anchor: None }).unwrap();
        assert_eq!(v["kind"], "unresolved");
        assert!(v["anchor"].is_null());
    }
}
