//! 横幅 × 协议 离线对拍（ADR-324）——**验证**用，不写任何字段。
//!
//! 存在理由：`banner_evidence` 解决的是「横幅尾段能否为某个技能名作证」（写侧命名）；
//! 本模块解决的是反向问题：**协议说这一手用了技能 X，画面横幅写的是不是 X 的名字**。
//! 这是把视觉从「命名来源」降级为「校准/验证证据」（L1-020 第 2 档）的落地形态。
//!
//! 输入 = 两侧已对齐的事实（时间戳由调用方负责；本模块**不做**时间对齐猜测）：
//! - `casts`：协议侧施放事件（回合、侧别、skillId、以及该 skillId 在本地名字表里的名字）；
//! - `banners`：同会话的横幅 OCR 行（同一侧别、同一时间窗内的尾段原文）。
//!
//! 输出三态（宁缺勿错：无法判定一律 `NoBanner`/`NoName`，**不得**算 Match）：
//! - [`Verdict::Match`]：横幅尾段能证明这个名字（复用 `skill_name_evidence_match`）；
//! - [`Verdict::Mismatch`]：有横幅但证明不了 ⇒ **冲突候选**（可能是名字表错、也可能 OCR 错）；
//! - [`Verdict::NoBanner`]：该施放没有可用横幅（漏拍/被遮挡/无横幅）；
//! - [`Verdict::NoName`]：本地名字表没有该 skillId 的名字（缺口，先补名字再谈对拍）。
//!
//! 纪律：
//! - 本模块**纯函数无 IO**（L2-004），不读文件、不写库、不改 skillId/trait 字段（L1-020 第 3 档禁止）；
//! - 名字匹配规则**只有一份** = [`crate::banner_evidence::skill_name_evidence_match`]（L2-011）；
//! - 特性对拍不在本模块：敌方特性协议不给，视觉只能出候选（ADR-324 §2）。
//!
//! ✅ 符合 L1-016（规则单点）/ L1-020（视觉零权级：只出报告）/ L2-004（纯函数）/ L2-011（复用既有规则）

use crate::banner_evidence::skill_name_evidence_match;

/// 一侧别（与协议簇 id 体系对齐：低簇 = 我方，高簇 = 敌方）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    My,
    Enemy,
}

impl Side {
    /// `"my"` / `"enemy"`（非法值 `None`；不猜）。
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "my" => Some(Side::My),
            "enemy" => Some(Side::Enemy),
            _ => None,
        }
    }

    /// 序列化用短名（报告里与协议侧一致）。
    pub fn as_str(self) -> &'static str {
        match self {
            Side::My => "my",
            Side::Enemy => "enemy",
        }
    }
}

/// 协议侧一次施放（调用方已把回合/时间与截图对齐）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CastEvent {
    /// 回合号（协议 `turn`；0 = 未知，仅用于报告定位）。
    pub turn: u32,
    pub side: Side,
    /// 协议 `skillId`（原值，可审计）。
    pub skill_id: i64,
    /// 本地名字表里的名字；`None` = 未收录（⇒ `NoName`，不猜）。
    pub name: Option<String>,
    /// 该施放在横幅时间窗内命中的横幅下标（由调用方按时间窗给出；`None` = 无横幅）。
    pub banner_index: Option<usize>,
}

/// 一条横幅 OCR 行（时间窗内的原文尾段，如 `先距的加油蟹使出了會4加油！`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BannerLine {
    pub tail: String,
}

/// 对拍结论（三态 + 名字缺口）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Match,
    Mismatch,
    NoBanner,
    NoName,
}

impl Verdict {
    pub fn as_str(self) -> &'static str {
        match self {
            Verdict::Match => "match",
            Verdict::Mismatch => "mismatch",
            Verdict::NoBanner => "no_banner",
            Verdict::NoName => "no_name",
        }
    }
}

/// 逐条结论（与输入 `casts` 同序，便于调用方回填证据）。
#[derive(Debug, Clone, PartialEq)]
pub struct CrosscheckRow {
    pub turn: u32,
    pub side: Side,
    pub skill_id: i64,
    pub name: Option<String>,
    pub banner_tail: Option<String>,
    pub verdict: Verdict,
}

/// 单条对拍：名字缺失 ⇒ `NoName`；无横幅 ⇒ `NoBanner`；其余按唯一规则判 Match/Mismatch。
pub fn crosscheck_one(cast: &CastEvent, banners: &[BannerLine]) -> CrosscheckRow {
    let tail = cast
        .banner_index
        .and_then(|i| banners.get(i))
        .map(|b| b.tail.clone());
    let verdict = match (&cast.name, &tail) {
        (None, _) => Verdict::NoName,
        (Some(_), None) => Verdict::NoBanner,
        (Some(name), Some(tail)) if skill_name_evidence_match(tail, name) => Verdict::Match,
        (Some(_), Some(_)) => Verdict::Mismatch,
    };
    CrosscheckRow {
        turn: cast.turn,
        side: cast.side,
        skill_id: cast.skill_id,
        name: cast.name.clone(),
        banner_tail: tail,
        verdict,
    }
}

/// 全量对拍（保持输入顺序；不做任何去重/过滤——审计需要看到每一条）。
pub fn crosscheck(casts: &[CastEvent], banners: &[BannerLine]) -> Vec<CrosscheckRow> {
    casts.iter().map(|c| crosscheck_one(c, banners)).collect()
}

/// 汇总计数（报告头用；分母恒为总条数，便于一眼看出覆盖率）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Summary {
    pub total: usize,
    pub matched: usize,
    pub mismatched: usize,
    pub no_banner: usize,
    pub no_name: usize,
}

impl Summary {
    pub fn of(rows: &[CrosscheckRow]) -> Self {
        let mut s = Summary { total: rows.len(), ..Default::default() };
        for row in rows {
            match row.verdict {
                Verdict::Match => s.matched += 1,
                Verdict::Mismatch => s.mismatched += 1,
                Verdict::NoBanner => s.no_banner += 1,
                Verdict::NoName => s.no_name += 1,
            }
        }
        s
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::banner_evidence::{TIER_EVIDENCE, TIER_MANUAL};

    fn cast(turn: u32, side: Side, skill_id: i64, name: Option<&str>, banner: Option<usize>) -> CastEvent {
        CastEvent {
            turn,
            side,
            skill_id,
            name: name.map(str::to_string),
            banner_index: banner,
        }
    }

    #[test]
    fn match_uses_shared_rule_and_tolerates_ocr_noise() {
        let banners = vec![BannerLine { tail: "先距的加油蟹使出了會4加油！".into() }];
        let rows = crosscheck(&[cast(3, Side::My, 7160380, Some("加油"), Some(0))], &banners);
        assert_eq!(rows[0].verdict, Verdict::Match);
        // 与写侧 tier 判定同源（同一规则不得两处实现）。
        assert_eq!(
            crate::banner_evidence::derive_skill_name_tier(Some(&banners[0].tail), "加油"),
            TIER_EVIDENCE
        );
    }

    #[test]
    fn mismatch_is_reported_not_swallowed() {
        let banners = vec![BannerLine { tail: "使出了滚雪球".into() }];
        let rows = crosscheck(&[cast(4, Side::Enemy, 7020470, Some("龙之怒"), Some(0))], &banners);
        assert_eq!(rows[0].verdict, Verdict::Mismatch);
        assert_eq!(rows[0].banner_tail.as_deref(), Some("使出了滚雪球"));
        assert_eq!(
            crate::banner_evidence::derive_skill_name_tier(Some(&banners[0].tail), "龙之怒"),
            TIER_MANUAL
        );
    }

    #[test]
    fn missing_banner_or_name_never_counts_as_match() {
        let rows = crosscheck(
            &[
                cast(5, Side::My, 1, Some("有效预防"), None),
                cast(6, Side::My, 2, None, Some(0)),
            ],
            &[BannerLine { tail: "有效预防".into() }],
        );
        assert_eq!(rows[0].verdict, Verdict::NoBanner);
        assert_eq!(rows[1].verdict, Verdict::NoName);
        let s = Summary::of(&rows);
        assert_eq!((s.total, s.matched, s.no_banner, s.no_name), (2, 0, 1, 1));
    }

    #[test]
    fn out_of_range_banner_index_is_no_banner() {
        let rows = crosscheck(&[cast(7, Side::My, 3, Some("加油"), Some(9))], &[]);
        assert_eq!(rows[0].verdict, Verdict::NoBanner);
    }

    #[test]
    fn side_parse_rejects_unknown() {
        assert_eq!(Side::parse(" my "), Some(Side::My));
        assert_eq!(Side::parse("ENEMY"), Some(Side::Enemy));
        assert_eq!(Side::parse(""), None);
        assert_eq!(Side::parse("both"), None);
    }
}
