//! 对战格式 → 规则参数 的单一真相源（L1-018）。
//!
//! 2026-10-15 用户拍板（`docs/规划_3v3选秀上升为并列模式_20261015.md` D3）：
//! **命格按格式**——3v3（选秀，全对手类型）固定 2 命格，6v6 单打维持 PVP 默认
//! 4 命格（[`BattleSide::INITIAL_LIVES`]）。格式键贯穿撮合（同格式配对）/ 房间 /
//! 计分池（D2 独立池）/ 打标，客户端禁止自行推导（modeRules 由服务端下发）。

use crate::models::battle_state::BattleSide;

/// 3v3 选秀格式的初始命格（ADR-113 §2.2：每边 2 命，阵亡 2 只即判负）。
pub const DRAFT3V3_LIVES: i32 = 2;

/// 真人排位的规则回合上限（**40**，2026-12-23 新赛季规则）。
///
/// **历史口径**：2026-11-10 用户实测旧赛季排位上限为 50 回合（`CORR-BATTLE-057` /
/// `DBT-ENGINE-040`）；2026-12-23 用户提供的新赛季规则将排位回合上限由 50 调整为 40。
/// 旧 50 回合样本按旧赛季规则保留标签，不用新值回写历史。
pub const RANKED_MAX_TURNS: i32 = 40;

/// 排位赛个人总时间（秒，双方各自 360 秒，整局共用、跨回合持续扣减、耗尽判负）。
/// 2026-12-23 新赛季规则；与单回合操作时限同时倒计时，提交操作后停止计时。
pub const RANKED_PERSONAL_TOTAL_TIME_SECS: i32 = 360;
/// 排位赛单回合操作时限（秒；与个人总时间同时倒计时；技能演出/等待敌方不计时）。
pub const RANKED_TURN_ACTION_TIME_SECS: i32 = 35;
/// 头像下同时显示双方个人总时间的阈值：任一方剩余 ≤120 秒。
pub const RANKED_TIME_DISPLAY_THRESHOLD_SECS: i32 = 120;
/// 进入最后 15 回合时头像下同时显示双方个人总时间。
pub const RANKED_TIME_DISPLAY_LAST_TURNS: i32 = 15;

/// 好友对战（含自建房）的规则回合上限（**100**，2026-11-08 实机实测）。
///
/// 证据：游戏内显示 100 回合、协议/日志 `turn=` 最大 100（好友对战 B 局）。
pub const FRIENDLY_MAX_TURNS: i32 = 100;

/// 未知模式下使用的规则回合上限 = 各已知模式的上界（**100**）。
///
/// **这是规则值，不是兜底值**，但**只在模式未知时**生效：上限判据是「超过才判」，
/// 取各模式最大值不会误杀短局（取 50 会把好友局在第 50 回合判死 —— 假终局，
/// 2026-11-09 已发生过一次同族事故）。已知模式请走
/// [`GameTurnMode::max_turns`]，**禁止**在调用点自行写 50 / 100。
///
/// 分模式真值（2026-12-23 新赛季规则；排位旧赛季 50 已退役）：
/// | 模式 | 上限 | 证据 |
/// |---|---|---|
/// | 真人排位（`ranked_human` / 低段 AI 填充 `ranked_ai`） | [`RANKED_MAX_TURNS`]=40 | 2026-12-23 用户提供新赛季规则 |
/// | 好友 / 自建（`custom_pvp`） | [`FRIENDLY_MAX_TURNS`]=100 | 实机 B 局 |
/// | PVE 剧情（`pve_story`） | `[待实测]` ⇒ 若未知先取 100 | — |
///
/// **局中模式尚不可判**：`matched` / `battle_conf_id` 只在 `0x132c` 结算帧下发，
/// 0x3bc 开局帧的 `f21/f28`（敌方星/名次）能否区分排位与好友**未取证**。
/// 因此引擎热路径（回合判定 / rollout 视界）**仍用本值**——在模式可判之前
/// 收窄到排位上限会把好友局判死。接线触发条件见 `DBT-ENGINE-040` 收敛路径第 ②项。
///
/// 引擎侧 [`crate::engine::battle_engine::BattleEngine::MAX_TURNS`] 保留 200
/// 仅作防死锁兜底，正常路径先命中本值。
pub const RULE_MAX_TURNS: i32 = FRIENDLY_MAX_TURNS;

/// 游戏内对局模式 → 回合上限的唯一出口（2026-11-10 用户实测定案）。
///
/// 与 [`MatchFormat`] 是**不同轴**：`MatchFormat` 是本项目 `battle-server` 自己的
/// 撮合格式（6v6 单打 / 3v3 选秀），本枚举是**游戏客户端**的对局模式。
/// 键字符串与 `protocol-wire::battle_roster` 的 `matchKind` 同源（不允许另起命名）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GameTurnMode {
    /// 真人排位（含低段 AI 填充——星星仍是排位星）。
    Ranked,
    /// 好友对战 / 自建房。
    Friendly,
    /// PVE 剧情 / 野怪（上限未实测）。
    Pve,
    /// 模式未判（热路径默认）。
    Unknown,
}

impl GameTurnMode {
    /// 由 `protocol-wire` 的 `matchKind` 字符串解析（唯一映射点）。
    ///
    /// 只做**字符串 → 枚举**的机械映射，不重新分类——分类归 `battle_roster`
    /// （`ai_desc` / `matched` / `real_pve` 的判定规则在协议层单点，L1-016）。
    pub fn from_match_kind(kind: &str) -> Self {
        match kind {
            // ranked_ai = 低段排位被 AI 填充，星星仍涨 ⇒ 按排位口径。
            "ranked_human" | "ranked_ai" => GameTurnMode::Ranked,
            "custom_pvp" => GameTurnMode::Friendly,
            "pve_story" => GameTurnMode::Pve,
            _ => GameTurnMode::Unknown,
        }
    }

    /// 本模式的规则回合上限。
    ///
    /// PVE / 未知一律回落到 [`RULE_MAX_TURNS`]（安全上界，未实测不猜小值）。
    pub fn max_turns(self) -> i32 {
        match self {
            GameTurnMode::Ranked => RANKED_MAX_TURNS,
            GameTurnMode::Friendly => FRIENDLY_MAX_TURNS,
            GameTurnMode::Pve | GameTurnMode::Unknown => RULE_MAX_TURNS,
        }
    }
}

/// 对战格式（规则参数化与撮合隔离的键）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MatchFormat {
    /// 6v6 单打（既有 PVP 格式）。
    Singles66,
    /// 3v3 选秀（主推格式；盲选/征召 3 只，2 命格）。
    Draft3v3,
}

impl MatchFormat {
    /// 解析格式键字符串；未知值一律回落 [`MatchFormat::Singles66`]（兼容旧客户端）。
    pub fn parse(key: &str) -> Self {
        match key {
            "draft3v3" => MatchFormat::Draft3v3,
            _ => MatchFormat::Singles66,
        }
    }

    /// 格式键（撮合/存储/打标用的稳定字符串）。
    pub fn key(self) -> &'static str {
        match self {
            MatchFormat::Singles66 => "singles66",
            MatchFormat::Draft3v3 => "draft3v3",
        }
    }

    /// 本格式的初始命格（唯一数值出口；3v3=2，6v6=4=[`BattleSide::INITIAL_LIVES`]）。
    pub fn initial_lives(self) -> i32 {
        match self {
            MatchFormat::Singles66 => BattleSide::INITIAL_LIVES,
            MatchFormat::Draft3v3 => DRAFT3V3_LIVES,
        }
    }

    /// 本格式的回合上限（唯一数值出口，与 [`Self::initial_lives`] 同构）。
    ///
    /// **本项目 `battle-server` 自有格式**的回合上限：两种格式暂都取
    /// [`RULE_MAX_TURNS`]（安全上界）。游戏客户端模式的差异（排位 40 / 好友 100）
    /// 不作用于此——那是 [`GameTurnMode`] 的职责，别把两者混成一个函数。
    /// 保留按格式分派的形状是为了后续格式扩展时只改一处（L1-016）；
    /// **调用方禁止自行写 50 / 100**。
    pub fn max_turns(self) -> i32 {
        match self {
            MatchFormat::Singles66 | MatchFormat::Draft3v3 => RULE_MAX_TURNS,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_roundtrip_and_fallback() {
        assert_eq!(MatchFormat::parse("draft3v3"), MatchFormat::Draft3v3);
        assert_eq!(MatchFormat::parse("singles66"), MatchFormat::Singles66);
        assert_eq!(MatchFormat::parse(""), MatchFormat::Singles66);
        assert_eq!(MatchFormat::parse("unknown"), MatchFormat::Singles66);
        assert_eq!(MatchFormat::Draft3v3.key(), "draft3v3");
        assert_eq!(MatchFormat::Singles66.key(), "singles66");
    }

    #[test]
    fn lives_per_format_2026_10_15_decision() {
        assert_eq!(MatchFormat::Draft3v3.initial_lives(), 2, "D3：3v3 固定 2 命格");
        assert_eq!(
            MatchFormat::Singles66.initial_lives(),
            BattleSide::INITIAL_LIVES,
            "6v6 维持 PVP 默认 4 命格"
        );
    }

    /// 规则回合上限（2026-12-23 新赛季规则）：排位 40 / 好友 100 / 未知 100。
    /// 锁定测试——改这些数字必须同时改引擎锚点并重跑 teacher 标签批（ADR-184）。
    #[test]
    fn turn_cap_per_mode_2026_12_23() {
        assert_eq!(
            RANKED_MAX_TURNS, 40,
            "新赛季排位回合上限 40（2026-12-23 用户提供规则；旧赛季 50 已退役）"
        );
        assert_eq!(FRIENDLY_MAX_TURNS, 100, "好友对战实测 100 回合（2026-11-08 B 局）");
        assert_eq!(
            RULE_MAX_TURNS, 100,
            "未知模式取各模式上界，取小会把好友局判死"
        );
        // 未知 = 各已知模式的**最大值**（不是某一模式的值）——防止后续加模式时漏改。
        assert_eq!(
            RULE_MAX_TURNS,
            [RANKED_MAX_TURNS, FRIENDLY_MAX_TURNS]
                .into_iter()
                .max()
                .unwrap()
        );
        // 自有 battle-server 格式仍取安全上界。
        assert_eq!(MatchFormat::Singles66.max_turns(), 100);
        assert_eq!(MatchFormat::Draft3v3.max_turns(), 100);
        // 规则上限必须严格小于引擎死锁兜底，否则兜底永远不触发（语义倒置）。
        assert!(
            RULE_MAX_TURNS < crate::engine::battle_engine::BattleEngine::MAX_TURNS,
            "规则上限必须小于死锁兜底"
        );
        // 上限必须覆盖已知最长实测局（100），否则会把真实对局判死（假终局）。
        assert!(RULE_MAX_TURNS >= 100, "上限不得低于已实测的好友对战长度");
    }

    /// 2026-12-23 新赛季时间规则锁存（用户截图口径）：360s 总时间 / 35s 操作窗 /
    /// ≤120s 或最后 15 回合显示双方总时间。
    #[test]
    fn ranked_time_rules_2026_12_23() {
        assert_eq!(RANKED_PERSONAL_TOTAL_TIME_SECS, 360);
        assert_eq!(RANKED_TURN_ACTION_TIME_SECS, 35);
        assert_eq!(RANKED_TIME_DISPLAY_THRESHOLD_SECS, 120);
        assert_eq!(RANKED_TIME_DISPLAY_LAST_TURNS, 15);
    }

    /// `matchKind` → 模式 → 上限：排位（含低段 AI 填充）收窄到 40；
    /// 好友/自建 100；PVE 与未知回落到安全上界（未实测不猜小值）。
    #[test]
    fn game_turn_mode_maps_match_kind() {
        assert_eq!(
            GameTurnMode::from_match_kind("ranked_human"),
            GameTurnMode::Ranked
        );
        assert_eq!(
            GameTurnMode::from_match_kind("ranked_ai"),
            GameTurnMode::Ranked,
            "低段 AI 填充仍是排位（星星照涨），不能按 PVE 取 100"
        );
        assert_eq!(
            GameTurnMode::from_match_kind("custom_pvp"),
            GameTurnMode::Friendly
        );
        assert_eq!(
            GameTurnMode::from_match_kind("pve_story"),
            GameTurnMode::Pve
        );
        assert_eq!(
            GameTurnMode::from_match_kind("unknown"),
            GameTurnMode::Unknown
        );
        assert_eq!(
            GameTurnMode::from_match_kind(""),
            GameTurnMode::Unknown,
            "空/未知字符串一律 Unknown，禁止猜成排位"
        );

        assert_eq!(GameTurnMode::Ranked.max_turns(), 40);
        assert_eq!(GameTurnMode::Friendly.max_turns(), 100);
        assert_eq!(GameTurnMode::Pve.max_turns(), 100);
        assert_eq!(GameTurnMode::Unknown.max_turns(), RULE_MAX_TURNS);
    }
}

impl GameTurnMode {
    pub fn max_turns_with_rules(self, rules: &crate::balance::BattleRules) -> i32 {
        match self {
            GameTurnMode::Ranked => rules.param_i32(909, RANKED_MAX_TURNS),
            _ => rules.param_i32(556, self.max_turns()),
        }
    }
}
