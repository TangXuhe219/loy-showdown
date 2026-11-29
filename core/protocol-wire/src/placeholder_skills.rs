//! `placeholder_skills` —— 技能占位名过滤单表（ADR-351 表B B7，P2 上收，2026-11-17）。
//!
//! ## 为什么上收
//!
//! 三端各持一份同语义表（P2 前的既成事实）：
//! - TS `desktop-app/src/lib/skillNameGuards.ts`（2026-11-14 局12 建立，单源）；
//! - Kotlin `android/.../overlay/SkillNameGuards.kt`（注释自认「逐条对齐」TS 版）；
//! - TS `assistantBattleMirror.ts` 的 `HIDDEN_DISPLAY_SKILL_NAMES`（**第三副本**，
//!   缺 pak 代号 / `效果#` 前缀外的 pak 规则与「测试用」——P1 已登记，随 P3 收敛删除）。
//!
//! 本模块 = 三表**取并集**的 Rust 单表（局12 口径 + 镜像第三副本的 5 名单全在其中，
//! 无新增规则）；P3 双端改薄壳消费本导出（FFI/WASM 同源），副本删除。
//!
//! ## 判据（只认结构特征，不改数据、不猜语义，L1-019）
//!
//! 三类「不是玩家可读技能名」的值：
//! 1. 引擎空槽默认动作（`撞击`/`聚能`/`赋予效果用技能`/`文本待补充`）与
//!    unresolved 占位（`？？？`）——来源：TS/Kotlin ENGINE_PLACEHOLDER_NAMES +
//!    镜像 HIDDEN_DISPLAY_SKILL_NAMES（三表同 5 条）；
//! 2. `效果#<id>` 前缀——来源：TS/Kotlin/mirror（`startsWith('效果#')`）；
//! 3. pak 研发占位代号——来源：TS/Kotlin（mirror 缺，登记为副本过期差异）：
//!    ASCII 字母+数字前缀（`S3…`/`X1…`，实测 `skill_names_extra_generated.rs`
//!    25 条 `S*`）、`水N`/`水星水N` 整串（正常名「水泡能量」等不得误伤 ⇒ 只匹配
//!    「水(星水)?+数字」整串——2026-11-14 修洞口径，Android 守卫测试同款）、
//!    含「测试用」。
//!
//! 合规：✅ 符合 L1-016（单一实现）、L1-019（判据只认结构特征）。

/// 引擎空槽默认动作 / 内部动作码 / unresolved 占位（三端名单并集，逐条同款）。
const ENGINE_PLACEHOLDER_NAMES: [&str; 5] = [
    "撞击",
    "聚能",
    "赋予效果用技能",
    "文本待补充",
    "？？？",
];

/// `true` = 该名字不是玩家可读技能名（占位 / 默认动作 / 研发代号 / 空值）。
///
/// 判为占位时调用方应显示「技能（未收录#id）」或留空，绝不当真技能名上屏。
/// 空白（含 null）按占位处理（TS/Kotlin `if (!n) return true` 同口径）。
pub fn is_placeholder_skill_name(name: Option<&str>) -> bool {
    let n = name.unwrap_or("").trim();
    if n.is_empty() {
        return true;
    }
    if ENGINE_PLACEHOLDER_NAMES.contains(&n) {
        return true;
    }
    if n.starts_with("效果#") {
        return true;
    }
    // pak 研发代号：ASCII 字母/数字前缀（`S3…`、`X1…`）。
    // 等价 TS/Kotlin 正则 `^[A-Za-z]\d`（首字符 ASCII 字母、次字符 ASCII 数字；
    // UTF-8 下 ASCII 字母占 1 字节，故第 2 字节即第 2 字符的 ASCII 数字判定）。
    let bytes = n.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1].is_ascii_digit() {
        return true;
    }
    // pak 研发代号：`水N` / `水星水N` 整串（正常名「水泡能量/水系友善/水翼推进/水翼飞升」
    // 不得误伤）。等价正则 `^水(星水)?\d+$`（2026-11-14 修洞：旧 `^水(星)?\d+$`
    // 漏「水星水1」）。
    if is_pak_water_code(n) {
        return true;
    }
    if n.contains("测试用") {
        return true;
    }
    false
}

/// `^水(星水)?\d+$`：开头「水」，可选「星水」，余下全是 ASCII 数字且非空。
fn is_pak_water_code(n: &str) -> bool {
    let Some(rest) = n.strip_prefix('水') else {
        return false;
    };
    let rest = rest.strip_prefix("星水").unwrap_or(rest);
    !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 判 `true` 的样本（来源：skillNameGuards.ts 注释 + 局12 实测清单）。
    #[test]
    fn placeholder_names_are_filtered() {
        for name in [
            "撞击",
            "聚能",
            "赋予效果用技能",
            "文本待补充",
            "？？？",
            "效果#123",
            "水1",
            "水2",
            "水3",
            "水星水1",
            "S3流明坎德拉B",
            "S3测试用",
            "X1代号",
            "测试用技能",
        ] {
            assert!(is_placeholder_skill_name(Some(name)), "应判占位：{name}");
        }
    }

    /// 判 `false` 的样本（正常技能名不得误伤；「水」字头白名单是局12 实锤坑）。
    #[test]
    fn real_skill_names_are_kept() {
        for name in ["水泡能量", "水系友善", "水翼推进", "水翼飞升", "火焰喷发", "反击"] {
            assert!(!is_placeholder_skill_name(Some(name)), "不得误伤：{name}");
        }
    }

    /// 空值两档极性：null 与空白串都按占位（TS/Kotlin `!n` 同口径）。
    #[test]
    fn blank_names_are_placeholder_both_polarities() {
        assert!(is_placeholder_skill_name(None));
        assert!(is_placeholder_skill_name(Some("")));
        assert!(is_placeholder_skill_name(Some("   ")));
    }

    /// 边界：仅字母无数字（如纯代号字母）不命中字母+数字前缀规则。
    #[test]
    fn letter_only_prefix_is_not_pak_code() {
        assert!(!is_placeholder_skill_name(Some("AB技能")));
        assert!(!is_placeholder_skill_name(Some("水")));
        assert!(!is_placeholder_skill_name(Some("水星")));
    }

    /// ADR-351 B7（P3 Batch C，2026-11-17）：**双端一致性 fixture**——本表与 TS
    /// `skillNameGuards.ts` 共享同一份正反例名单（含 水星水1 / 水泡能量 / S3 系 /
    /// 效果# 等历史实锤样本）；node 侧 `desktop-app/tests/placeholderSkillsParity.test.ts`
    /// 读同一文件校验 TS 实现。任一端改判据必须两侧同改同测——防三端副本漂移
    /// （L1-016；fixture 即漂移闸的可执行契约）。
    #[test]
    fn b7_shared_fixture_parity() {
        let raw = include_str!("../tests/fixtures/placeholder_skill_names.json");
        let fixture: serde_json::Value = serde_json::from_str(raw).expect("fixture JSON 必须可解析");
        let placeholder = fixture["placeholder"]
            .as_array()
            .expect("fixture 必须含 placeholder 数组");
        let real = fixture["real"].as_array().expect("fixture 必须含 real 数组");
        assert!(!placeholder.is_empty() && !real.is_empty(), "fixture 两组样本不得为空");
        for v in placeholder {
            let name = v.as_str().expect("placeholder 样本必须是字符串");
            assert!(is_placeholder_skill_name(Some(name)), "应判占位：{name}");
        }
        for v in real {
            let name = v.as_str().expect("real 样本必须是字符串");
            assert!(!is_placeholder_skill_name(Some(name)), "不得误伤：{name}");
        }
    }
}
