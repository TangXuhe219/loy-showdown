//! 排名 / 段位 / 赛季 解析与名次带映射（**ADR-273 D9 单源**）。
//!
//! 为什么放协议契约 crate：ADR-273 要求「契约/解析单源下沉 Rust Core，FFI 给 Android、
//! WASM 给 Web/Windows，TS/Kotlin 只做 OCR 调用与渲染」。本模块是**纯函数 / 无 IO /
//! 无平台依赖**的落点，与 `banner_evidence` 同属「跨端单点规则」。
//!
//! 当前状态（2026-11-04）：模块已落 + 单测；**FFI/WASM 导出尚未接线**
//! （`[TODO P0-R-2]`）。在此之前 TS `rankVision.ts` 仍是生产路径的**唯一实现**，
//! 本模块字段名/规则与之逐字对齐，接线时按函数平移即可。
//!
//! 口径要点（ADR-273 D2/D3/D4/D5）：
//! - 低段 = `tier_family + 小段 Ⅰ~Ⅳ` 序数（**无胜点/无排名**）；
//! - 大师 = **绝对名次带**（`top100…top99999` / `99999+`），胜点只是赛季内进度；
//! - `master_pool_size` / `percentile` **恒 None**（游戏不显示池人数 ⇒ 无分母）；
//! - 赛季 `^S(\d+)赛季$`（S 必选，缺 S/多数字判失败）；
//! - 单帧不落库：连续 2 帧同值 或 3 帧中 2 帧同值才提交。
//!
//! ✅ 符合 L1-003（纯逻辑）、L1-016（解析单点）、L1-019（不猜/两端截断如实）、
//!    L2-004（可单测）、L2-015（最小可见性 + 无 unwrap）

/// 段位档（7 档闭集；序数 = 下标，见 [`position_ordinal`]）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TierFamily {
    Trainee,
    Junior,
    Intermediate,
    Senior,
    Elite,
    Chief,
    Master,
}

impl TierFamily {
    /// 下标（0 起；序数计算用）。
    pub fn index(self) -> u8 {
        match self {
            TierFamily::Trainee => 0,
            TierFamily::Junior => 1,
            TierFamily::Intermediate => 2,
            TierFamily::Senior => 3,
            TierFamily::Elite => 4,
            TierFamily::Chief => 5,
            TierFamily::Master => 6,
        }
    }

    /// 中文档名（不含「决斗家」后缀）。
    pub fn label(self) -> &'static str {
        match self {
            TierFamily::Trainee => "见习",
            TierFamily::Junior => "初级",
            TierFamily::Intermediate => "中级",
            TierFamily::Senior => "高级",
            TierFamily::Elite => "特级",
            TierFamily::Chief => "首席",
            TierFamily::Master => "大师",
        }
    }

    /// 由中文档名解析（闭集；其余 None）。
    pub fn from_label(s: &str) -> Option<Self> {
        match s {
            "见习" => Some(TierFamily::Trainee),
            "初级" => Some(TierFamily::Junior),
            "中级" => Some(TierFamily::Intermediate),
            "高级" => Some(TierFamily::Senior),
            "特级" => Some(TierFamily::Elite),
            "首席" => Some(TierFamily::Chief),
            "大师" => Some(TierFamily::Master),
            _ => None,
        }
    }
}

/// 赛季读数。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Season {
    pub season_no: u32,
}

impl Season {
    /// 显示标签（`S4`）。
    pub fn label(&self) -> String {
        format!("S{}", self.season_no)
    }
}

/// 段位读数（低段带小段；大师无小段）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TierReading {
    pub family: TierFamily,
    /// 1..=4；大师/未知 = None。
    pub sub_level: Option<u8>,
}

impl TierReading {
    /// 规范名（`初级决斗家Ⅱ` / `大师决斗家`）。
    pub fn canonical(&self) -> String {
        match self.sub_level {
            Some(n) => format!("{}决斗家{}", self.family.label(), roman_of(n)),
            None => format!("{}决斗家", self.family.label()),
        }
    }
}

/// 排名读数（`capped=true` 表示显示 `99999+`，语义 ≥100000）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RankReading {
    /// 显示值（capped 时钳到 [`RANK_DISPLAY_CAP`]）。
    pub rank: i64,
    pub capped: bool,
}

/// 名次显示上限（`99999+` 的显示值）。
pub const RANK_DISPLAY_CAP: i64 = 99_999;

/// 名次带边界（ADR-273 D2：产品口径，不是分位估计）。键 = 档名，值 = 上界含。
pub const RANK_BANDS: &[(&str, i64)] = &[
    ("top100", 100),
    ("top500", 500),
    ("top1000", 1000),
    ("top5000", 5000),
    ("top10000", 10_000),
    ("top50000", 50_000),
    ("top99999", 99_999),
];

/// 右截断桶键（显示 `99999+`）。
pub const RANK_BAND_CAPPED: &str = "99999+";

/// 名次带口径版本（与 `battle-server::pvp_stats::RANK_BAND_POLICY_REV` 同值）。
pub const RANK_BAND_POLICY_REV: i64 = 2;

fn roman_of(n: u8) -> &'static str {
    match n {
        1 => "Ⅰ",
        2 => "Ⅱ",
        3 => "Ⅲ",
        4 => "Ⅳ",
        _ => "",
    }
}

fn sub_level_of(s: &str) -> Option<Option<u8>> {
    match s {
        "" => Some(None),
        "Ⅰ" | "I" | "ⅰ" => Some(Some(1)),
        "Ⅱ" | "II" | "ⅱ" => Some(Some(2)),
        "Ⅲ" | "III" | "ⅲ" => Some(Some(3)),
        "Ⅳ" | "IV" | "ⅳ" => Some(Some(4)),
        _ => None,
    }
}

/// OCR 文本归一：去零宽/不可见字符、全角数字转半角、折叠空白、trim。
pub fn normalize_ocr_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut last_space = false;
    for ch in raw.chars() {
        match ch {
            '\u{200b}'..='\u{200d}' | '\u{feff}' => continue,
            '０'..='９' => out.push(char::from(b'0' + (ch as u32 - '０' as u32) as u8)),
            c if c.is_whitespace() => {
                if !last_space && !out.is_empty() {
                    out.push(' ');
                    last_space = true;
                }
            }
            c => {
                out.push(c);
                last_space = false;
            }
        }
    }
    out.trim().to_string()
}

/// 赛季解析（ADR-273 D4）：`^S(\d+)赛季$` —— **S 必选**。
///
/// 缺 S（`54赛季`）/ 多出数字 / 空串 ⇒ None（不静默补 S、不改数字）。
pub fn parse_season(raw: &str) -> Option<Season> {
    let t = normalize_ocr_text(raw);
    let rest = t.strip_prefix('S')?;
    let digits = rest.strip_suffix("赛季")?;
    if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let n: u32 = digits.parse().ok()?;
    (n > 0).then_some(Season { season_no: n })
}

/// 段位解析（ADR-273 D5）：`^(见习|…|大师)决斗家 ?(Ⅰ|Ⅱ|Ⅲ|Ⅳ)?$` —— **整串**。
///
/// 低段必带小段（缺小段视为不完整，拒收——可能是奖励页文字）；大师不带小段。
pub fn parse_tier(raw: &str) -> Option<TierReading> {
    let t = normalize_ocr_text(raw);
    // ① 先剥尾部小段（长串在前，防 `II` 命中 `III` 的尾巴；含 ASCII 容错）。
    let mut head = t.as_str();
    let mut sub = "";
    for cand in ["Ⅲ", "Ⅳ", "Ⅱ", "Ⅰ", "III", "IV", "II", "I", "ⅲ", "ⅳ", "ⅱ", "ⅰ"] {
        if let Some(h) = head.strip_suffix(cand) {
            head = h;
            sub = cand;
            break;
        }
    }
    // ② 再剥固定后缀「决斗家」，剩余必须恰为闭集档名。
    let family_part = head.trim_end().strip_suffix("决斗家")?;
    let family = TierFamily::from_label(family_part.trim())?;
    let sub_level = if family == TierFamily::Master {
        None
    } else {
        sub_level_of(sub)?
    };
    // 低段缺小段 ⇒ 不完整（拒收，不猜）。
    if family != TierFamily::Master && sub_level.is_none() {
        return None;
    }
    Some(TierReading { family, sub_level })
}

/// 排名解析（ADR-273 D7）：`^排名 ?(\d+)(\+)?$`（整串）。
///
/// 超过 [`RANK_DISPLAY_CAP`] 且无 `+` ⇒ None（识别异常；真实名次不可能）。
pub fn parse_rank(raw: &str) -> Option<RankReading> {
    let t = normalize_ocr_text(raw);
    let rest = t.strip_prefix("排名")?;
    let rest = rest.trim_start();
    let (digits, capped) = match rest.strip_suffix('+') {
        Some(d) => (d.trim_end(), true),
        None => (rest, false),
    };
    if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let n: i64 = digits.parse().ok()?;
    if n <= 0 {
        return None;
    }
    if !capped && n > RANK_DISPLAY_CAP {
        return None;
    }
    Some(RankReading {
        rank: n.min(RANK_DISPLAY_CAP),
        capped,
    })
}

/// 胜点解析（ADR-273 D7）：`^胜点 ?(\d+)$`（整串；**仅大师**）。0 是合法值（0 下限）。
pub fn parse_score(raw: &str) -> Option<i64> {
    let t = normalize_ocr_text(raw);
    let rest = t.strip_prefix("胜点")?.trim_start();
    if rest.is_empty() || !rest.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    rest.parse().ok()
}

/// 名次 → 名次带（首档上界 ≥ 值者；超界 ⇒ 右截断桶）。
pub fn rank_band(reading: Option<RankReading>) -> Option<&'static str> {
    let r = reading?;
    if r.capped {
        return Some(RANK_BAND_CAPPED);
    }
    for (key, upper) in RANK_BANDS {
        if r.rank <= *upper {
            return Some(*key);
        }
    }
    Some(RANK_BAND_CAPPED)
}

/// 位置序数（ADR-273 D5）：`family_index*4 + sub_level`，1..=28。
///
/// **序数不是等距实力**：只用于排序/分组，禁止求均值/差值。大师无小段 ⇒ None。
pub fn position_ordinal(tier: TierReading) -> Option<u8> {
    let sub = tier.sub_level?;
    Some(tier.family.index() * 4 + sub)
}

/// 单字段多帧一致性（ADR-273 D7）：连续 2 帧同值 或 最近 3 帧中 2 帧同值才提交。
///
/// 空帧（None）不计票、不清窗；同值不重复提交。
#[derive(Debug, Default)]
pub struct FieldConsensus<T: PartialEq + Clone> {
    window: Vec<T>,
    committed: Option<T>,
}

impl<T: PartialEq + Clone> FieldConsensus<T> {
    pub fn new() -> Self {
        Self { window: Vec::new(), committed: None }
    }

    /// 喂一帧读数。返回 `Some(&T)` = 本帧触发**新的**提交。
    pub fn note(&mut self, value: Option<T>) -> Option<T> {
        let v = value?;
        self.window.push(v.clone());
        if self.window.len() > 3 {
            self.window.remove(0);
        }
        let n = self.window.len();
        let consecutive = n >= 2 && self.window[n - 1] == self.window[n - 2];
        let mut distinct = self.window.iter();
        let first = distinct.next()?;
        let all_same_or_two = distinct.all(|x| x == first) || {
            // ≤2 种取值 + 该值出现 ≥2 次
            let kinds: Vec<&T> = {
                let mut k: Vec<&T> = Vec::new();
                for x in &self.window {
                    if !k.iter().any(|y| *y == x) {
                        k.push(x);
                    }
                }
                k
            };
            kinds.len() <= 2 && self.window.iter().filter(|x| *x == &v).count() >= 2
        };
        let majority = n >= 3 && all_same_or_two;
        if !consecutive && !majority {
            return None;
        }
        if self.committed.as_ref() == Some(&v) {
            return None;
        }
        self.committed = Some(v.clone());
        Some(v)
    }

    /// 当前已提交值。
    pub fn value(&self) -> Option<&T> {
        self.committed.as_ref()
    }

    /// 复位（新对局 / 赛季变化 / TTL 失效）。
    pub fn reset(&mut self) {
        self.window.clear();
        self.committed = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn season_strict_requires_s_prefix() {
        assert_eq!(parse_season("S4赛季").map(|s| s.season_no), Some(4));
        assert_eq!(parse_season(" S12赛季 ").map(|s| s.season_no), Some(12));
        assert!(parse_season("54赛季").is_none());
        assert!(parse_season("S4赛季5").is_none());
        assert!(parse_season("S0赛季").is_none());
        assert!(parse_season("").is_none());
    }

    #[test]
    fn tier_whole_string_and_sub_level() {
        let master = parse_tier("大师决斗家").expect("大师");
        assert_eq!(master.family, TierFamily::Master);
        assert_eq!(master.sub_level, None);
        let low = parse_tier("初级决斗家Ⅱ").expect("初级Ⅱ");
        assert_eq!(low.family, TierFamily::Junior);
        assert_eq!(low.sub_level, Some(2));
        assert_eq!(low.canonical(), "初级决斗家Ⅱ");
        // 整串纪律：混读 / 低段缺小段 / 编辑距离容错 一律 None
        assert!(parse_tier("奖励：初级决斗家").is_none());
        assert!(parse_tier("初级决斗家").is_none());
        assert!(parse_tier("见刁决斗家Ⅰ").is_none());
    }

    #[test]
    fn ordinal_is_ordinal_not_strength() {
        let t = |s: &str| position_ordinal(parse_tier(s).unwrap()).unwrap();
        assert_eq!(t("见习决斗家Ⅰ"), 1);
        assert_eq!(t("初级决斗家Ⅱ"), 6);
        assert_eq!(t("首席决斗家Ⅳ"), 24);
        assert_eq!(position_ordinal(parse_tier("大师决斗家").unwrap()), None);
    }

    #[test]
    fn rank_capped_vs_invalid() {
        assert_eq!(parse_rank("排名 1234"), Some(RankReading { rank: 1234, capped: false }));
        assert_eq!(parse_rank("排名99999+"), Some(RankReading { rank: 99999, capped: true }));
        assert!(parse_rank("排名 123456").is_none()); // 无 + 超上限 = 识别异常
        assert!(parse_rank("1234").is_none()); // 缺前缀
        assert!(parse_rank("排名 0").is_none());
    }

    #[test]
    fn band_boundaries_and_cap() {
        assert_eq!(rank_band(parse_rank("排名 100")), Some("top100"));
        assert_eq!(rank_band(parse_rank("排名 101")), Some("top500"));
        assert_eq!(rank_band(parse_rank("排名 99999")), Some("top99999"));
        assert_eq!(rank_band(parse_rank("排名 99999+")), Some(RANK_BAND_CAPPED));
        assert_eq!(rank_band(None), None);
        assert_eq!(RANK_BAND_POLICY_REV, 2);
    }

    #[test]
    fn score_zero_is_valid_floor() {
        assert_eq!(parse_score("胜点 0"), Some(0));
        assert_eq!(parse_score("胜点320"), Some(320));
        assert!(parse_score("320").is_none());
        assert!(parse_score("胜点 -1").is_none());
    }

    #[test]
    fn consensus_requires_two_of_three() {
        let mut c = FieldConsensus::<String>::new();
        assert!(c.note(Some("A".into())).is_none());
        assert_eq!(c.note(Some("A".into())), Some("A".into()));
        assert!(c.note(Some("A".into())).is_none()); // 同值不重复提交
        let mut c2 = FieldConsensus::<String>::new();
        assert!(c2.note(Some("A".into())).is_none());
        assert!(c2.note(Some("B".into())).is_none());
        assert_eq!(c2.note(Some("B".into())), Some("B".into()));
        // 空帧不计票也不清窗
        let mut c3 = FieldConsensus::<i64>::new();
        assert!(c3.note(Some(5)).is_none());
        assert!(c3.note(None).is_none());
        assert_eq!(c3.note(Some(5)), Some(5));
    }
}
