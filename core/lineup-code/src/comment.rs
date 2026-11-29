//! 阵容码短哈希与备注解析（对齐 Kotlin `LineupCode.kt:241-313` 与 TS `lineupCodeCore.ts:373-443`）。
//!
//! 用途：阵容码静默修复 / 未知映射上报（去重键、追溯）——哈希与备注解析都必须与两端
//! **逐字节一致**，否则上报去重键跨端漂移。
//!
//! 备注解析口径（CORR-RECOG-003 场景）：**同名多形态不去重、按出场顺序保留**——
//! 好友对战 4×同精灵的备注行必须按**位置**对齐解码槽位；去重会让第 2 只起全部错位。

use std::collections::BTreeMap;

use crate::model::PetCommentEntry;

/// 计算阵容码的短哈希（DJB2 32 位；Kotlin `hashLineupCode` / TS `hashLineupCode`）。
///
/// - `hash = (hash << 5) + hash + 码点`，**i32 wrapping**（= Kotlin `Int` 溢出 = TS `| 0`）；
/// - 每步 `& 0x7FFF_FFFF`（掩码为 31 位非负）；
/// - 输出 `toString(16).padStart(8,'0')`（小写 hex，8 位零填充）；
/// - 空 / 全空白输入 → `"empty"` 哨兵。
///
/// 迭代单位 = **Unicode 码点**（Kotlin `code.codePoints()` = TS `for (const ch of code)` +
/// `codePointAt(0)`），故增补平面字符（emoji）按 1 个码点参与哈希。
///
/// 空白判定用 Unicode 空白（≈ JS `trim()`）；Kotlin `String.trim()` 仅去 ≤U+0020，
/// 差异仅在 U+00A0 / U+3000 等空白输入上——见 ADR-064 报告「语义分歧 #6」。
pub fn hash_lineup_code(code: &str) -> String {
    if code.trim().is_empty() {
        return "empty".to_string();
    }
    let mut hash: i32 = 5381;
    for ch in code.chars() {
        let code_point = ch as i32;
        hash = hash
            .wrapping_shl(5)
            .wrapping_add(hash)
            .wrapping_add(code_point)
            & 0x7FFF_FFFF;
    }
    format!("{:08x}", hash as u32)
}

/// 从阵容码完整文本解析每只精灵的备注条目（按出场顺序，**不按名去重**）。
///
/// 备注行形如 `# 精灵名：血脉、{技能1、技能2}`；解析规则见 [`parse_comment_fragment`]。
pub fn parse_pet_comment_entries(full_code: &str) -> Vec<PetCommentEntry> {
    let mut entries: Vec<PetCommentEntry> = Vec::new();
    for fragment in split_comment_fragments(full_code) {
        if let Some((pet_name, skill_names)) = parse_comment_fragment(&fragment) {
            entries.push(PetCommentEntry {
                pet_name,
                skill_names,
            });
        }
    }
    entries
}

/// 从阵容码完整文本解析 `精灵名 → 技能名列表` 索引（同名后者覆盖前者；Kotlin/TS 同款）。
///
/// 返回 `BTreeMap`（稳定键序，便于跨端比对）；两端分别为 `Map` / `Map`（插入序），
/// 语义（按名索引、后者覆盖）一致，仅迭代顺序不同。
pub fn parse_skill_names_from_comment(full_code: &str) -> BTreeMap<String, Vec<String>> {
    let mut result: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for entry in parse_pet_comment_entries(full_code) {
        result.insert(entry.pet_name, entry.skill_names);
    }
    result
}

/// 从阵容码备注解析每只精灵的名称（按出场顺序，**首现去重**；Kotlin/TS `parsePetNamesFromComment`）。
pub fn parse_pet_names_from_comment(full_code: &str) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    let mut seen: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
    for entry in parse_pet_comment_entries(full_code) {
        if seen.insert(entry.pet_name.clone()) {
            names.push(entry.pet_name);
        }
    }
    names
}

/// 将阵容码文本拆分为注释片段（兼容多行 / 单行格式；两端 `splitCommentFragments`）。
///
/// 逐行 trim → 跳过空行 → 按 `#` 切分 → 每个 trim 后非空的片段**重建为 `"# " + 片段`**
/// （故 `### 队伍名` 会归一为 `# 队伍名`，且片段内的 `#` 语义由重建前缀统一承担）。
fn split_comment_fragments(full_code: &str) -> Vec<String> {
    let mut fragments: Vec<String> = Vec::new();
    for raw_line in full_code.split('\n') {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        for fragment in trimmed.split('#') {
            let frag = fragment.trim();
            if !frag.is_empty() {
                fragments.push(format!("# {frag}"));
            }
        }
    }
    fragments
}

/// 解析单个注释片段为 `(精灵名, 技能名列表)`；不匹配 → `None`。
///
/// 等价于两端正则 `^#\s*(?<petName>[^：:]+)[：:].*\{(?<skills>[^}]*)\}`（含贪婪回溯语义）：
/// 1. 跳过 `#` 与其后空白；
/// 2. 精灵名 = 冒号（全角 `：` / 半角 `:`）之前的最长非冒号串（至少 1 字符）；
/// 3. `.*` 贪婪 + `\{`：取**最靠后**的、其后仍存在 `}` 的 `{`；
/// 4. 技能串 = 该 `{` 到其后**第一个** `}` 之间、不含 `}` 的内容；
/// 5. 按 `、` / `,` 切分并 trim，剔除空项。
fn parse_comment_fragment(fragment: &str) -> Option<(String, Vec<String>)> {
    let chars: Vec<char> = fragment.chars().collect();
    let mut i = 0usize;

    if chars.first() != Some(&'#') {
        return None;
    }
    i += 1;
    while i < chars.len() && chars[i].is_whitespace() {
        i += 1;
    }

    // petName: [^：:]+ （贪婪，同类字符 → 最长连续段）
    let name_start = i;
    while i < chars.len() && chars[i] != '：' && chars[i] != ':' {
        i += 1;
    }
    if i == name_start || i >= chars.len() {
        return None;
    }
    let pet_name: String = chars[name_start..i].iter().collect();
    i += 1; // 消费冒号

    let rest = &chars[i..];
    // 最靠后的、其后存在 '}' 的 '{'
    let open = (0..rest.len())
        .rev()
        .find(|&p| rest[p] == '{' && rest[p + 1..].iter().any(|&c| c == '}'))?;
    // 该 '{' 之后的第一个 '}'
    let close = rest[open + 1..].iter().position(|&c| c == '}')? + open + 1;
    let skills_str: String = rest[open + 1..close].iter().collect();

    let skill_names = skills_str
        .split(['、', ','])
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .collect();

    Some((pet_name.trim().to_string(), skill_names))
}
