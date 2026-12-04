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

/// 锚点新鲜度分层（ADR-433 D1 / ADR-392 修订）：陈旧锚点**降权不锁侧**。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AnchorTier {
    /// 未配置 / 读不到。
    Absent,
    /// 新鲜（≤ `ANCHOR_STALE_AFTER_SECS`）：可参与 AD-1 侧别锁定。
    Fresh(u64),
    /// 陈旧：只贡献「参战」布尔 + 侧别末位兜底，不单独锁侧（防两号互打事故复发）。
    Stale(u64),
}

/// 锚点新鲜度分层（`age_secs=None` = 读不到 mtime/时钟回拨 ⇒ 视为陈旧，宁缺毋假）。
pub fn anchor_tier(anchor: Option<u64>, age_secs: Option<u64>) -> AnchorTier {
    match anchor.filter(|id| *id > 0) {
        None => AnchorTier::Absent,
        Some(id) => match age_secs {
            Some(age) if age <= ANCHOR_STALE_AFTER_SECS => AnchorTier::Fresh(id),
            _ => AnchorTier::Stale(id),
        },
    }
}

/// AD-2 角标裁决：拿到「角标读数（= 当前登录账号自己的 id）」后的**参战侧**出口。
///
/// 入参 `badge_id` = 角标 OCR 结果（已归一为 u64）。两条出口：
/// 1. 角标命中某侧 ⇒ **参战**：`Participate`，且调用方应刷新锚点（`RefreshAnchor`）；
/// 2. 角标不在场 / 读不出 ⇒ `Unresolved`，**不判观战**。
///
/// ★ ADR-433 D1（2026-11-30）：**角标「不等」不再等于观战**。事故形态
/// （`ledger_1796024449507_925548_1`）：锚点正确、`0x3bc` 正证在手，仅因角标高光把
/// `988` 读成 `9R8` ⇒ 旧实现直接判 `Spectate` ⇒ 观战自锁 ⇒ 敌方揭示/技能面/伤害推断
/// 整局消失。观战只能由**负向置信**（无任何参战正证 + 回合照常收束）判定，见
/// [`judge_identity`]；单一弱证据（角标读数）没有否决正证的权级（L1-019 证据权级）。
pub fn judge_badge_verdict(badge_id: Option<u64>, side_player_ids: &[u64]) -> BadgeVerdict {
    let sides = valid_side_ids(side_player_ids);
    match badge_id.filter(|id| *id > 0) {
        Some(pid) if sides.contains(&pid) => BadgeVerdict {
            identity: FrameIdentity::Participate { my_player_id: pid },
            // 角标与锚点不一致（或锚点缺失）时才需要刷新——同值刷新是空写，调用方按
            // `should_refresh_anchor` 决定是否落盘，避免每局都写文件。
            should_refresh_anchor: true,
        },
        _ => BadgeVerdict {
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

// ── ADR-433 D1：角标容错匹配 + 身份裁决两步法（参战 ∨ 观战 → 我是哪一侧）──────────
//
// 事故 `ledger_1796024449507_925548_1`（2026-11-30）：锚点正确且 `0x3bc` 正证在手，
// 角标 OCR 把 `988` 读成 `9R8`（原文 `6049R8215`，conf=0.812）⇒ 旧实现只保留 ASCII
// 数字 ⇒ `60498215` ∉ roster ⇒ 判 `Spectate` ⇒ 观战自锁（TS 侧 `myPlayerId` 永不写入、
// 揭示循环全否决）⇒ 敌方 6 只/技能面/伤害推断整局消失。
//
// 修法（两步，证据集不同——复核洞见：`AD-1` 的语义含侧别锁定，陈旧锚点不能单独锁侧）：
// 1. **是否参战**：只看「参战方专属」正证（`0x3bc` / `0x130b` / 角标命中 / 新鲜锚点命中 /
//    陈旧锚点命中）。任一命中 ⇒ 参战；此时角标任何读数都**不得**判观战。
// 2. **我是哪一侧**：角标精确（含容错）> 技能池唯一簇主 > 新鲜锚点 > 陈旧锚点兜底。
// 3. 全无正证 ⇒ 沿 ADR-414 ② 负向置信（回合收束 ≥ [`NEGATIVE_CONFIDENCE_ROUNDS`]）才判观战，
//    否则维持 `Unresolved`——**观战不再是单一弱证据的直接结论**。

/// 角标原文 × 本局 roster 的匹配结论（ADR-433 D1 容错口径）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BadgeMatch {
    /// 唯一命中该侧 id（剥字母精确 或 唯一编辑距离 1）。
    Hit(u64),
    /// ≥2 个候选同距（连续注册号 `…215/…216` 平局）⇒ 不判。
    Ambiguous,
    /// 读得出（长度合法）但不在 roster 任何一侧。
    Absent,
    /// 读不出（空/长度越界/全非数字）。
    NoReading,
}

impl BadgeMatch {
    /// 命中侧 id（仅 `Hit`）。
    pub fn hit(self) -> Option<u64> {
        match self {
            BadgeMatch::Hit(id) => Some(id),
            _ => None,
        }
    }
}

/// 角标原文归一：全角数字 → ASCII，仅保留 ASCII 字母数字，字母转小写。
///
/// 保留字母是关键：OCR 误识常是**单字符替换**（`988` → `9R8`），若先剥字母再比对，
/// 位数就少一位、永远匹配不上；保留字母后可与 roster id 做「同位数 + 编辑距离 1」比对。
fn normalize_badge_alnum(raw: &str) -> String {
    raw.chars()
        .map(|c| match c {
            '０'..='９' => char::from_u32(c as u32 - '０' as u32 + '0' as u32).unwrap_or(c),
            'Ａ'..='Ｚ' => char::from_u32(c as u32 - 'Ａ' as u32 + 'A' as u32).unwrap_or(c),
            'ａ'..='ｚ' => char::from_u32(c as u32 - 'ａ' as u32 + 'a' as u32).unwrap_or(c),
            other => other,
        })
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

/// 同长度字符串是否恰有 1 个位置不同（编辑距离 = 1 的替换型）。
fn single_substitution(a: &str, b: &str) -> bool {
    let mut diff = 0usize;
    for (x, y) in a.chars().zip(b.chars()) {
        if x != y {
            diff += 1;
            if diff > 1 {
                return false;
            }
        }
    }
    diff == 1
}

/// 角标 OCR 原文 → 本局阵营的匹配（ADR-433 D1 容错规则）。
///
/// - (a) 剥字母后与 roster id **精确相等** ⇒ 命中；
/// - (b) 否则原文与 roster id **同字符数且编辑距离 = 1** ⇒ 命中，**仅当恰有 1 个候选**
///   （≥2 ⇒ `Ambiguous`，防连续注册号平局）；
/// - (c) 其余 ⇒ `Absent` / `NoReading`。
///
/// **不做**前缀/包含匹配（`6049` 不得命中 `604988215`）。
pub fn match_badge_to_sides(raw: &str, side_player_ids: &[u64]) -> BadgeMatch {
    let sides = valid_side_ids(side_player_ids);
    let alnum = normalize_badge_alnum(raw);
    let digits: String = alnum.chars().filter(|c| c.is_ascii_digit()).collect();
    // 长度闸沿用 parse_badge_text 口径（5..=12），字母算位数（`6049r8215` = 9 位）。
    if !(5..=12).contains(&alnum.chars().count()) || !(5..=12).contains(&digits.len()) {
        return BadgeMatch::NoReading;
    }
    // (a) 剥字母精确命中（老号 6 位 / 新号 9 位；`907l2885O` 这类混字母也走这里）。
    if let Some(id) = sides.iter().copied().find(|id| id.to_string() == digits) {
        return BadgeMatch::Hit(id);
    }
    // (b) 同位数 + 单字符替换。
    let mut hits: Vec<u64> = Vec::new();
    for id in &sides {
        let id_str = id.to_string();
        if id_str.chars().count() == alnum.chars().count() && single_substitution(&alnum, &id_str) {
            hits.push(*id);
        }
    }
    hits.sort_unstable();
    hits.dedup();
    match hits.as_slice() {
        [only] => BadgeMatch::Hit(*only),
        [] => BadgeMatch::Absent,
        _ => BadgeMatch::Ambiguous,
    }
}

/// 负向置信阈值（ADR-414 AD-3 ②）：无任何参战正证时，回合收束 ≥ 本值才判观战。
pub const NEGATIVE_CONFIDENCE_ROUNDS: u32 = 2;

/// 第一步证据集（ADR-433 D1）。**参战方专属**的协议/登录正证，任一命中即参战。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ParticipationEvidence {
    pub saw_starter: bool,
    pub saw_action_lock: bool,
    pub badge_hit_roster: bool,
    pub fresh_anchor_in_roster: bool,
    pub stale_anchor_in_roster: bool,
}

impl ParticipationEvidence {
    /// 是否参战（任一正证命中）。
    pub fn is_participating(self) -> bool {
        self.saw_starter
            || self.saw_action_lock
            || self.badge_hit_roster
            || self.fresh_anchor_in_roster
            || self.stale_anchor_in_roster
    }
}

/// 第一步：是否参战（ADR-433 D1 表）。
///
/// 技能池簇主**不用于本步**（「池只发我方」仅参战局结论；观战流池归属无证据），只作
/// 第二步侧别选择器。
pub fn am_i_participating(
    side_player_ids: &[u64],
    saw_starter: bool,
    saw_action_lock: bool,
    badge: BadgeMatch,
    fresh_anchor: Option<u64>,
    stale_anchor: Option<u64>,
) -> ParticipationEvidence {
    let sides = valid_side_ids(side_player_ids);
    let in_roster = |id: Option<u64>| id.filter(|pid| *pid > 0 && sides.contains(pid)).is_some();
    ParticipationEvidence {
        saw_starter,
        saw_action_lock,
        badge_hit_roster: badge.hit().is_some(),
        fresh_anchor_in_roster: in_roster(fresh_anchor),
        stale_anchor_in_roster: in_roster(stale_anchor),
    }
}

/// 第二步：我是哪一侧（仅在第一步已判参战后调用）。按证据强度排序（ADR-454 D7）：
/// 1. **帧内显式侧标签**（`0x1316` `f6.5.1.1`；仅参战局可用——观战帧的 `f5` 是他人）；
/// 2. 角标命中（ADR-392：当前登录号的直接读数）；
/// 3. 技能池唯一簇主命中 roster（ADR-393 规则 A）；
/// 4. 新鲜锚点命中 roster；
/// 5. **当前局配对消除**（对手 roleId 命中两组之一 ⇒ 另一组）；
/// 6. 陈旧锚点**不参与选侧**（只进第一步的参战布尔；ADR-392 修订的真正落实）。
pub fn resolve_my_side(
    side_player_ids: &[u64],
    explicit_my: Option<u64>,
    badge: BadgeMatch,
    pool_owner: Option<u64>,
    fresh_anchor: Option<u64>,
    pairs: Option<u64>,
) -> Option<(u64, &'static str)> {
    let sides = valid_side_ids(side_player_ids);
    let in_roster = |id: u64| id > 0 && sides.contains(&id);
    if let Some(pid) = explicit_my.filter(|pid| in_roster(*pid)) {
        return Some((pid, "explicit_1316"));
    }
    if let Some(pid) = badge.hit().filter(|pid| in_roster(*pid)) {
        return Some((pid, "badge"));
    }
    if let Some(pid) = pool_owner.filter(|pid| in_roster(*pid)) {
        return Some((pid, "pool_owner"));
    }
    if let Some(pid) = fresh_anchor.filter(|pid| in_roster(*pid)) {
        return Some((pid, "fresh_anchor"));
    }
    if let Some(pid) = pairs.filter(|pid| in_roster(*pid)) {
        return Some((pid, "pairs"));
    }
    None
}

/// 两步法入参（单一裁决入口，Windows 采集侧 / Android FFI / 离线重放共用）。
#[derive(Debug, Clone, Copy)]
pub struct IdentityEvidence<'a> {
    /// 本局 roster 两侧 playerId（可重复、可含 0）。
    pub side_player_ids: &'a [u64],
    /// 本局是否命中 `0x3bc`（参战方专属；观战局实测 0 命中）。
    pub saw_starter: bool,
    /// 本局是否命中 `0x130b` 锁招（采集面通常不可得，TS 侧自有）。
    pub saw_action_lock: bool,
    /// 角标 OCR 原文（优先；容错匹配用）。
    pub badge_text: Option<&'a str>,
    /// 已解析的角标 id（无原文时的兼容路径，仅精确匹配）。
    pub badge_id: Option<u64>,
    /// 技能池唯一簇主（第二步选择器；不确定 = None）。
    pub pool_owner: Option<u64>,
    /// ADR-454 D7：`0x1316` 帧内显式我方 uin（`f6.5.1.1`）。**仅参战局采信**：观战帧的
    /// `f5` 是被观战方，不是本机账号；调用方须在 `saw_starter=true` 时才传入。
    pub explicit_my: Option<u64>,
    /// 新鲜锚点（≤ `ANCHOR_STALE_AFTER_SECS`）。
    pub fresh_anchor: Option<u64>,
    /// 当前局配对消除结果（对手 roleId 命中两组之一 ⇒ 另一组；限本局缓存）。
    pub pairs: Option<u64>,
    /// 陈旧锚点（只保参战布尔，**不参与选侧**；ADR-454 D7）。
    pub stale_anchor: Option<u64>,
    /// 本局已收束回合数（负向置信判观战用；采集侧未知 = 0）。
    pub rounds_closed: u32,
}

/// 裁决结果（含留痕字段，供日志/诊断消费）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IdentityDecision {
    pub identity: FrameIdentity,
    /// 第一步布尔（`identity` 可能因侧别未定而仍是 `Unresolved`，但参战事实已成立）。
    pub participating: bool,
    pub badge: BadgeMatch,
    /// 侧别来源（`badge` / `pool_owner` / `fresh_anchor` / `stale_anchor`）。
    pub side_source: Option<&'static str>,
    /// 非空 = 建议把该 id 写回锚点（角标/池主给侧时刷新，防陈旧锁侧）。
    pub refresh_anchor_with: Option<u64>,
    /// 是否需要角标复核（侧别未定 或 陈旧锚点待刷新）。
    pub needs_badge_probe: bool,
}

/// 两步法单点裁决（ADR-433 D1）。
pub fn judge_identity(ev: &IdentityEvidence<'_>) -> IdentityDecision {
    let sides = valid_side_ids(ev.side_player_ids);
    let badge = match ev.badge_text {
        Some(raw) => match_badge_to_sides(raw, &sides),
        None => match ev.badge_id.filter(|id| *id > 0) {
            Some(id) if sides.contains(&id) => BadgeMatch::Hit(id),
            Some(_) => BadgeMatch::Absent,
            None => BadgeMatch::NoReading,
        },
    };
    let evidence = am_i_participating(
        &sides,
        ev.saw_starter,
        ev.saw_action_lock,
        badge,
        ev.fresh_anchor,
        ev.stale_anchor,
    );
    if evidence.is_participating() {
        if let Some((pid, src)) = resolve_my_side(
            &sides,
            ev.explicit_my,
            badge,
            ev.pool_owner,
            ev.fresh_anchor,
            ev.pairs,
        ) {
            return IdentityDecision {
                identity: FrameIdentity::Participate { my_player_id: pid },
                participating: true,
                badge,
                side_source: Some(src),
                refresh_anchor_with: matches!(src, "badge" | "pool_owner" | "explicit_1316")
                    .then_some(pid),
                // ADR-454 D7：只有「侧别来自弱证据（新鲜锚点/配对）且锚点陈旧」才值得
                // 花一次角标复核；显式帧标签/角标/池主已足够，不再请求（减噪 + 防覆盖）。
                needs_badge_probe: ev.stale_anchor.is_some()
                    && matches!(src, "fresh_anchor" | "pairs"),
            };
        }
        // 参战成立但侧别无证据 ⇒ 不猜侧（仍请求角标把侧别读出来）。
        return IdentityDecision {
            identity: FrameIdentity::Unresolved {
                anchor: ev.fresh_anchor.or(ev.stale_anchor),
            },
            participating: true,
            badge,
            side_source: None,
            refresh_anchor_with: None,
            needs_badge_probe: true,
        };
    }
    // 无任何参战正证：只有负向置信（回合照常收束）才判观战；否则维持二义。
    let identity = if ev.rounds_closed >= NEGATIVE_CONFIDENCE_ROUNDS {
        FrameIdentity::Spectate
    } else {
        FrameIdentity::Unresolved {
            anchor: ev.fresh_anchor.or(ev.stale_anchor),
        }
    };
    IdentityDecision {
        identity,
        participating: false,
        badge,
        side_source: None,
        refresh_anchor_with: None,
        needs_badge_probe: matches!(identity, FrameIdentity::Unresolved { .. }),
    }
}

/// 两步法裁决 → `identity_verdict` 事件载荷（含留痕字段；在 [`identity_feed_json`] 基础上
/// 增补 `participating` / `sideSource` / `badgeMatch`，**只增不改**，旧消费端不受影响）。
pub fn identity_decision_json(
    decision: &IdentityDecision,
    anchor: Option<u64>,
    side_player_ids: &[u64],
) -> String {
    let badge = match decision.badge {
        BadgeMatch::Hit(id) => serde_json::json!({ "state": "hit", "playerId": id }),
        BadgeMatch::Ambiguous => serde_json::json!({ "state": "ambiguous" }),
        BadgeMatch::Absent => serde_json::json!({ "state": "absent" }),
        BadgeMatch::NoReading => serde_json::json!({ "state": "no_reading" }),
    };
    serde_json::json!({
        "mode": decision.identity.mode_str(),
        "myPlayerId": decision.identity.my_side(),
        "anchor": anchor,
        "needsBadgeProbe": decision.needs_badge_probe,
        "sidePlayerIds": side_player_ids,
        "participating": decision.participating,
        "sideSource": decision.side_source,
        "badgeMatch": badge,
    })
    .to_string()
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

    /// 角标存在但不在场 ⇒ **不再直接判观战**（ADR-433 D1）：单一弱证据没有否决正证的权级，
    /// 维持二义，观战只能由负向置信（[`judge_identity`]）判定；**不刷新锚点**。
    #[test]
    fn badge_absent_is_ambiguous_not_spectate() {
        let v = judge_badge_verdict(Some(604_988_215), &[584_966, 907_128_850]);
        assert!(
            matches!(v.identity, FrameIdentity::Unresolved { .. }),
            "角标不等不得判 spectate（ADR-433：0x3bc 正证在手时角标只是弱证据）"
        );
        assert_eq!(v.identity.mode_str(), "unknown");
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

    // ── ADR-433 D1：角标容错 + 两步法（证据局 ledger_1796024449507_925548_1）──────────

    /// 事故帧原文：`6049R8215`（`988` 被 OCR 读成 `9R8`，conf 0.812）必须命中本局。
    #[test]
    fn badge_tolerant_match_rescues_single_char_misread() {
        let sides = [3_247_723_u64, 604_988_215];
        assert_eq!(match_badge_to_sides("6049R8215", &sides), BadgeMatch::Hit(604_988_215));
        // 大小写/空格/全角同口径。
        assert_eq!(match_badge_to_sides(" 6049r8215 ", &sides), BadgeMatch::Hit(604_988_215));
        assert_eq!(match_badge_to_sides("６０４９Ｒ８２１５", &sides), BadgeMatch::Hit(604_988_215));
        // 剥字母精确（legacy 形态）优先。
        assert_eq!(match_badge_to_sides("907l2885O", &[9072885]), BadgeMatch::Hit(9072885));
    }

    /// 不做前缀/包含匹配；长度不符 ⇒ Absent，读不出 ⇒ NoReading。
    #[test]
    fn badge_match_rejects_prefix_and_noise() {
        let sides = [604_988_215_u64, 3_247_723];
        assert_eq!(match_badge_to_sides("604988", &sides), BadgeMatch::Absent, "前缀不得命中");
        assert_eq!(match_badge_to_sides("6049882150", &sides), BadgeMatch::Absent, "多一位不等距");
        assert_eq!(match_badge_to_sides("", &sides), BadgeMatch::NoReading);
        assert_eq!(match_badge_to_sides("1234", &sides), BadgeMatch::NoReading);
        assert_eq!(match_badge_to_sides("abcdefghij", &sides), BadgeMatch::NoReading);
    }

    /// 连续注册号同距 ⇒ Ambiguous（防 …215/…216 平局猜错号）。
    #[test]
    fn badge_match_ambiguous_when_two_candidates_equidistant() {
        let sides = [604_988_215_u64, 604_988_216];
        assert_eq!(match_badge_to_sides("604988217", &sides), BadgeMatch::Ambiguous);
    }

    /// 两步法·事故形态：陈旧锚点 + 0x3bc 正证 + 角标容错命中 ⇒ participate（侧=角标）。
    #[test]
    fn incident_shape_resolves_to_participate_via_badge_and_starter() {
        let sides = [3_247_723_u64, 604_988_215];
        let d = judge_identity(&IdentityEvidence {
            side_player_ids: &sides,
            saw_starter: true,
            saw_action_lock: false,
            badge_text: Some("6049R8215"),
            badge_id: None,
            pool_owner: None,
            explicit_my: None,
            pairs: None,
            fresh_anchor: None,
            stale_anchor: Some(604_988_215),
            rounds_closed: 0,
        });
        assert_eq!(d.identity, FrameIdentity::Participate { my_player_id: 604_988_215 });
        assert!(d.participating);
        assert_eq!(d.side_source, Some("badge"));
        assert_eq!(d.badge, BadgeMatch::Hit(604_988_215));
        assert_eq!(d.refresh_anchor_with, Some(604_988_215));
        // ADR-454 D7：角标已是强证据 ⇒ 不再为陈旧锚点请求复核（减噪）。
        assert!(!d.needs_badge_probe);
    }

    /// 正证在手 + 角标不等 + 只有陈旧锚点 ⇒ **不得**判 spectate；但陈旧锚点也不锁侧
    /// （ADR-454 D7：只保参战布尔），落 Unresolved 并请求角标复核。
    #[test]
    fn positive_evidence_overrides_badge_mismatch() {
        let sides = [3_247_723_u64, 604_988_215];
        let d = judge_identity(&IdentityEvidence {
            side_player_ids: &sides,
            saw_starter: true,
            saw_action_lock: false,
            badge_text: Some("111111111"),
            badge_id: None,
            pool_owner: None,
            explicit_my: None,
            pairs: None,
            fresh_anchor: None,
            stale_anchor: Some(604_988_215),
            rounds_closed: 0,
        });
        assert!(d.participating, "参战布尔不得丢");
        assert!(matches!(d.identity, FrameIdentity::Unresolved { .. }));
        assert_eq!(d.badge, BadgeMatch::Absent);
        assert_eq!(d.side_source, None, "陈旧锚点不参与选侧");
        assert!(d.needs_badge_probe);
    }

    /// ADR-392 事故不复发：自己两号互打 + 陈旧锚点锁在另一个号 ⇒ 角标精确读数优先。
    #[test]
    fn badge_wins_over_stale_anchor_on_side_selection() {
        let sides = [604_988_215_u64, 907_128_850];
        let d = judge_identity(&IdentityEvidence {
            side_player_ids: &sides,
            saw_starter: false,
            saw_action_lock: false,
            badge_text: Some("604988215"),
            badge_id: None,
            pool_owner: None,
            explicit_my: None,
            pairs: None,
            fresh_anchor: None,
            stale_anchor: Some(907_128_850),
            rounds_closed: 0,
        });
        assert_eq!(d.identity, FrameIdentity::Participate { my_player_id: 604_988_215 });
        assert_eq!(d.side_source, Some("badge"));
    }

    /// 第二步优先级（ADR-454 D7）：显式帧标签 > 角标 > 池主 > 新鲜锚点 > 当前局配对；
    /// 陈旧锚点不选侧。
    #[test]
    fn side_selection_priority_order() {
        let sides = [11_u64, 22, 33, 44, 55, 66];
        assert_eq!(
            resolve_my_side(&sides, Some(55), BadgeMatch::Hit(11), Some(22), Some(33), Some(66)),
            Some((55, "explicit_1316"))
        );
        assert_eq!(
            resolve_my_side(&sides, None, BadgeMatch::Hit(11), Some(22), Some(33), Some(66)),
            Some((11, "badge"))
        );
        assert_eq!(
            resolve_my_side(&sides, None, BadgeMatch::Absent, Some(22), Some(33), Some(66)),
            Some((22, "pool_owner"))
        );
        assert_eq!(
            resolve_my_side(&sides, None, BadgeMatch::NoReading, None, Some(33), Some(66)),
            Some((33, "fresh_anchor"))
        );
        assert_eq!(
            resolve_my_side(&sides, None, BadgeMatch::NoReading, None, None, Some(66)),
            Some((66, "pairs"))
        );
        // 陈旧锚点不在选侧证据里（只有显式 None + 其他全空 ⇒ 不选）。
        assert_eq!(
            resolve_my_side(&sides, None, BadgeMatch::NoReading, None, None, None),
            None
        );
        // 不在 roster ⇒ 不选（不猜）。
        assert_eq!(
            resolve_my_side(&sides, Some(99), BadgeMatch::Hit(99), Some(98), Some(97), Some(96)),
            None
        );
    }

    /// ADR-454 D7：`0x1316` 显式我方 uin（参战局）压过角标与陈旧锚点。
    #[test]
    fn explicit_1316_beats_badge_and_stale() {
        let sides = [604_988_215_u64, 336_254_564];
        let d = judge_identity(&IdentityEvidence {
            side_player_ids: &sides,
            saw_starter: true,
            saw_action_lock: false,
            badge_text: Some("336254564"),
            badge_id: None,
            pool_owner: None,
            explicit_my: Some(604_988_215),
            pairs: None,
            fresh_anchor: None,
            stale_anchor: Some(336_254_564),
            rounds_closed: 0,
        });
        assert_eq!(d.identity, FrameIdentity::Participate { my_player_id: 604_988_215 });
        assert_eq!(d.side_source, Some("explicit_1316"));
        assert_eq!(d.refresh_anchor_with, Some(604_988_215));
        assert!(!d.needs_badge_probe, "强证据不再请求复核");
    }

    /// ADR-454 D7/D8：当前局配对消除压过陈旧锚点；无角标/显式也能定侧。
    #[test]
    fn pairs_beats_stale_anchor() {
        let sides = [604_988_215_u64, 336_254_564];
        let d = judge_identity(&IdentityEvidence {
            side_player_ids: &sides,
            saw_starter: true,
            saw_action_lock: false,
            badge_text: None,
            badge_id: None,
            pool_owner: None,
            explicit_my: None,
            pairs: Some(604_988_215),
            fresh_anchor: None,
            stale_anchor: Some(336_254_564),
            rounds_closed: 0,
        });
        assert_eq!(d.identity, FrameIdentity::Participate { my_player_id: 604_988_215 });
        assert_eq!(d.side_source, Some("pairs"));
        assert!(d.needs_badge_probe, "pairs 属弱证据，有陈旧锚点时仍请求角标复核");
    }

    /// 只有陈旧锚点 ⇒ 参战布尔保留、侧别不锁（Unresolved + 角标复核）。
    #[test]
    fn stale_anchor_only_is_unresolved_not_participate() {
        let sides = [604_988_215_u64, 336_254_564];
        let d = judge_identity(&IdentityEvidence {
            side_player_ids: &sides,
            saw_starter: true,
            saw_action_lock: false,
            badge_text: None,
            badge_id: None,
            pool_owner: None,
            explicit_my: None,
            pairs: None,
            fresh_anchor: None,
            stale_anchor: Some(604_988_215),
            rounds_closed: 0,
        });
        assert!(d.participating);
        assert!(matches!(d.identity, FrameIdentity::Unresolved { .. }));
        assert_eq!(d.side_source, None);
        assert!(d.needs_badge_probe);
    }

    /// 参战成立但侧别无证据 ⇒ 不猜侧（仍 Unresolved，但 participating=true 且请求角标）。
    #[test]
    fn participating_without_side_evidence_is_unresolved() {        let d = judge_identity(&IdentityEvidence {
            side_player_ids: &[1, 2],
            saw_starter: true,
            saw_action_lock: false,
            badge_text: None,
            badge_id: None,
            pool_owner: None,
            explicit_my: None,
            pairs: None,
            fresh_anchor: None,
            stale_anchor: None,
            rounds_closed: 0,
        });
        assert!(d.participating);
        assert!(matches!(d.identity, FrameIdentity::Unresolved { .. }));
        assert!(d.needs_badge_probe);
        assert_eq!(d.side_source, None);
    }

    /// 无正证 ⇒ 负向置信：回合收束 ≥2 才判观战（ADR-414 ②），否则维持二义。
    #[test]
    fn negative_confidence_only_after_two_rounds() {
        let base = IdentityEvidence {
            side_player_ids: &[1, 2],
            saw_starter: false,
            saw_action_lock: false,
            badge_text: Some("604988215"),
            badge_id: None,
            pool_owner: None,
            explicit_my: None,
            pairs: None,
            fresh_anchor: None,
            stale_anchor: None,
            rounds_closed: 1,
        };
        let d = judge_identity(&base);
        assert!(matches!(d.identity, FrameIdentity::Unresolved { .. }));
        assert!(!d.participating);
        let d = judge_identity(&IdentityEvidence { rounds_closed: 2, ..base });
        assert_eq!(d.identity, FrameIdentity::Spectate);
        assert!(!d.participating);
    }

    /// 裁决载荷只增不改：旧键仍在，新键带留痕。
    #[test]
    fn identity_decision_json_adds_fields_without_breaking_shape() {
        let sides = [3_247_723_u64, 604_988_215];
        let d = judge_identity(&IdentityEvidence {
            side_player_ids: &sides,
            saw_starter: true,
            saw_action_lock: false,
            badge_text: Some("6049R8215"),
            badge_id: None,
            pool_owner: None,
            explicit_my: None,
            pairs: None,
            fresh_anchor: None,
            stale_anchor: Some(604_988_215),
            rounds_closed: 0,
        });
        let v: serde_json::Value =
            serde_json::from_str(&identity_decision_json(&d, None, &sides)).unwrap();
        assert_eq!(v["mode"], "participate");
        assert_eq!(v["myPlayerId"], 604_988_215);
        // ADR-454 D7：角标已是强证据 ⇒ 不再请求复核（键仍在，值为 false）。
        assert_eq!(v["needsBadgeProbe"], false);
        assert_eq!(v["participating"], true);
        assert_eq!(v["sideSource"], "badge");
        assert_eq!(v["badgeMatch"]["state"], "hit");
        assert_eq!(v["badgeMatch"]["playerId"], 604_988_215);
    }
}
