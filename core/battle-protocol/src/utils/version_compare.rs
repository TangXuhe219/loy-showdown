/// 语义化版本（X.Y.Z，X/Y/Z 为非负整数）。
///
/// P2 修复：非法/畸形版本返回 None（不再静默吞成 (0,0,0) 导致与合法版本误比）。
fn parse_semver(version: &str) -> Option<(i32, i32, i32)> {
    let version = version.trim();
    let parts: Vec<&str> = version.split('.').collect();
    if parts.len() != 3 {
        return None;
    }
    let mut out = [0i32; 3];
    for (i, p) in parts.iter().enumerate() {
        if p.is_empty() {
            return None;
        }
        match p.parse::<i32>() {
            Ok(n) if n >= 0 => out[i] = n,
            _ => return None, // 拒绝负数/非数字，避免异号大分量相减溢出
        }
    }
    Some((out[0], out[1], out[2]))
}

/// 溢出安全的分量比较（符号判定替代相减，杜绝 i32 异号大值回绕）。
fn cmp_i32(a: i32, b: i32) -> i32 {
    if a < b { -1 } else if a > b { 1 } else { 0 }
}

/// 比较两个语义化版本号的大小。
///
/// 返回值：
/// - 负数：a < b
/// - 0：a == b
/// - 正数：a > b
/// - 任一非法：非法 < 合法；两者皆非法 → 按字符串字典序兜底
pub fn compare_semver(a: &str, b: &str) -> i32 {
    match (parse_semver(a), parse_semver(b)) {
        (Some(x), Some(y)) => {
            let r = cmp_i32(x.0, y.0);
            if r != 0 { return r; }
            let r = cmp_i32(x.1, y.1);
            if r != 0 { return r; }
            cmp_i32(x.2, y.2)
        }
        (None, Some(_)) => -1,
        (Some(_), None) => 1,
        (None, None) => {
            let (a, b) = (a.trim(), b.trim());
            if a < b { -1 } else if a > b { 1 } else { 0 }
        }
    }
}

/// 判断 a 是否大于等于 b（语义化版本）。
pub fn semver_greater_or_equal(a: &str, b: &str) -> bool {
    compare_semver(a, b) >= 0
}

/// 判断 a 是否小于 b（语义化版本）。
pub fn semver_less_than(a: &str, b: &str) -> bool {
    compare_semver(a, b) < 0
}

/// 比较两个时间戳版本号（YYYYMMDDHHMMSS 格式）。
///
/// 返回值：
/// - 负数：a 早于 b
/// - 0：a 等于 b
/// - 正数：a 晚于 b
pub fn compare_build_id(a: &str, b: &str) -> i32 {
    let a_valid = a.len() == 14 && a.chars().all(|c| c.is_ascii_digit());
    let b_valid = b.len() == 14 && b.chars().all(|c| c.is_ascii_digit());
    // P2 修复：混比时「合法时间戳 > 任意非法串」（原字典序会把合法时间戳排在
    // 垃圾串之后，如 "zzz" 被判晚于时间戳 → 误报有更新）。
    match (a_valid, b_valid) {
        (true, true) => {
            // 合法时间戳直接字符串比较（定长 14 位，字典序等价时间序）
            if a < b { -1 } else if a > b { 1 } else { 0 }
        }
        (true, false) => 1,
        (false, true) => -1,
        (false, false) => {
            // 双非法：字符串字典序兜底
            if a < b { -1 } else if a > b { 1 } else { 0 }
        }
    }
}

/// 判断 buildId a 是否晚于 b（时间戳格式）。
pub fn build_id_later_than(a: &str, b: &str) -> bool {
    compare_build_id(a, b) > 0
}