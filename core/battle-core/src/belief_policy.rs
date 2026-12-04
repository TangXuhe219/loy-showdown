//! 信念反解 · 技能可观测性策略（ADR-445 D4 单一真相源）。
//!
//! 背景（2026-12-02 三路取证 + 逐点审计）：信念正向模型在**事后**读
//! `skill_overrides.power_delta` 等状态重建伤害。若某技能**自身**的威力在本次施放
//! 之后还可能变化（施放后 +N / 回合末 +N / 受击后 +N / 使用后重置），事后读到的
//! 值与施放时不一致 ⇒ 模型多算或少算一步，观测被误判 contradiction 或收窄到错误解。
//!
//! 旧实现是 `belief_observation.rs` 里的 4 名字硬表：审计发现 15 处
//! `add_skill_power_delta` 调用点中漏登 8 个（撒娇/迫近攻击/暖阳/流星火雨/微型斥候/
//! 能量刃/水波术/绵里藏针），且把已被条件威力钩子正向建模的「色散」误拉黑。
//!
//! 本模块把「哪些技能不可事后可比」收成一张表 + 一条源码分类覆盖测试：
//! - 运行时只查 [`belief_volatile_reason`]（wasm/ffi 共用，无 IO）；
//! - 测试扫描 `abilities/skill_effects/**` 的 `add_skill_power_delta` 调用点，
//!   每个实现必须落在 VOLATILE 或 CLEAN 表里，否则失败并打印未分类项（新增技能
//!   不可能静默按 clean 处理）；
//! - 测试同时锁定 traits 的等级写入通道（圣龙的心愿/圣龙的守护/恶龙的奢望），
//!   新增通道即失败，提示同步 `belief_observation` 的等级守卫。
//!
//! L1-019：不可比就如实标不可比（只入乘区证据），不猜、不折算成属性区间。

use crate::models::battle_skill_spec::BattleSkillSpec;

/// 自身威力在 cast 后可能变化 / 依赖不可重建状态的技能（**不可**事后反解）。
///
/// `reason` 稳定短码，随 `not_comparable(reason)` 下发日志与推断页。
pub const BELIEF_VOLATILE_SKILLS: &[(&str, &str)] = &[
    // ── 施放后改自身威力（事后读到的是施放后的值）──
    ("吹火", "volatile_power"),
    ("撒娇", "volatile_power"),
    ("迫近攻击", "volatile_power"),
    ("暖阳", "volatile_power"), // 本技能使用后 reset：事后读到 0
    // ── 触发时机不保证在本次施放之前 ──
    ("流星火雨", "volatile_power"), // 击败后 +85（击杀拍在伤害后）
    ("微型斥候", "volatile_power"), // 受到抵抗伤害后 +20
    ("能量刃", "volatile_power"),   // 任意应对成功后 +90
    ("水波术", "volatile_power"),   // 回合末 +20
    ("绵里藏针", "volatile_power"), // 回合末 +20（条件）
    ("过充电", "volatile_power"),   // 聚能使用后 +30（同回合先后不确定）
    ("过曝", "volatile_power"),     // 其他技能使用后 +30（同回合先后不确定）
    ("减压阀", "volatile_power"),   // 状态技释放时 +20（同回合先后不确定）
    ("光能聚集", "volatile_power"), // 施放后 +60
    ("远行", "volatile_power"),     // 施放后 +25
    ("友谊满溢", "volatile_power"), // 明分支施放后 +20
    ("试飞", "volatile_power"),     // 明分支施放后 +10
    // ── 等级通道 ──
    ("荒芜之噬", "level_channel"), // 击杀后 add_level(+20)，击杀拍在伤害后
    // ── 无效果实现、语义未建模（旧硬表唯一正确保留项）──
    ("撞鬼", "unmodeled_effect"),
];

/// 已审计、**可以**事后反解的威力相关技能（`reason` 只作审计留痕，不参与运行时）。
///
/// 放这里的判据：威力变化发生在本次施放**之前**且事后读到的是施放时的值。
pub const BELIEF_CLEAN_POWER_SKILLS: &[(&str, &str)] = &[
    ("色散", "conditional_power_modeled"), // 条件威力由 get_conditional_power_percent_delta 正向读取
    ("落雷", "entry_instant"),             // 入场即时 +40（on_initial_entry，施放前）
    ("齿轮扭矩", "prepare_phase"),         // 传动阶段（on_transmission_changed，施放前）
];

/// 等级写入通道的锁定名单（`reason` = 同步 D2 守卫的依据）。
///
/// 这些来源会写 `level_override` / `level_down_stacks`；它们在场时观测降级为
/// `Evidence(level_stale)`，直到采集层冻结 `level_at_cast`（ADR-445 D2/B3）。
///
/// 2026-12-02 独立复核更正：`圣龙的守护` **只读** `battle_level()`，无生产写入
/// （文件内写入全在 `#[cfg(test)]` 之后）；生产写入点只有：
/// - `圣龙的心愿`：固有 impl 内直写 `level_override`（+2/次）；
/// - `恶龙的奢望`：经 `effect_context::set_level` / `add_level_down_stacks`；
/// - `荒芜之噬`（技能）：经 `effect_context::add_level`（+20）。
/// `boundary-common` 的 `level_state_probe` 是诊断 bin，不属对局通道。
pub const BELIEF_LEVEL_CHANNEL_SOURCES: &[(&str, &str)] = &[
    ("圣龙的心愿", "level_override"),
    ("恶龙的奢望", "level_override+level_down_stacks"),
    ("荒芜之噬", "level_override"),
];

/// 查询技能是否不可事后反解（应对变体/愿力系别后缀自动归一）。
pub fn belief_volatile_reason(skill_name: &str) -> Option<&'static str> {
    let base = BattleSkillSpec::base_skill_name(skill_name);
    BELIEF_VOLATILE_SKILLS
        .iter()
        .find(|(name, _)| *name == base)
        .map(|(_, reason)| *reason)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn skill_registration_lines() -> Vec<(String, String)> {
        // (impl 归属类型, 注册名)：从注册表源码反查实现类型 → 技能名。
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src/abilities/skill_effect_registry.rs");
        let src = std::fs::read_to_string(path).expect("读技能注册表源码");
        let mut out = Vec::new();
        for line in src.lines() {
            let Some(at) = line.find("register(\"") else { continue };
            let rest = &line[at + "register(\"".len()..];
            let Some(end) = rest.find('"') else { continue };
            let name = rest[..end].to_string();
            let Some(box_at) = rest.find("Box::new(") else { continue };
            let after = &rest[box_at + "Box::new(".len()..];
            let owner = after
                .split(|c: char| c == ')' || c == ',' || c == ';')
                .next()
                .unwrap_or("")
                .trim()
                .to_string();
            if !owner.is_empty() {
                out.push((owner, name));
            }
        }
        out
    }

    fn impl_chunks(src: &str) -> Vec<(String, String)> {
        let body = src.split("#[cfg(test)]").next().unwrap_or("");
        let mut out: Vec<(String, String)> = Vec::new();
        let mut current: Option<(String, String)> = None;
        for line in body.lines() {
            let t = line.trim_start();
            if t.starts_with("impl ") {
                if let Some(done) = current.take() {
                    out.push(done);
                }
                let owner = t
                    .strip_prefix("impl SkillEffect for ")
                    .or_else(|| t.strip_prefix("impl Trait for "))
                    .and_then(|rest| rest.split_whitespace().next())
                    .map(str::to_string);
                if let Some(owner) = owner {
                    current = Some((owner, String::new()));
                }
                continue;
            }
            if let Some((_, acc)) = current.as_mut() {
                // 注释行不算调用点（文档里会提到 API 名，曾造成「迁飞扩散」假命中）。
                let tt = line.trim_start();
                if tt.starts_with("///")
                    || tt.starts_with("//!")
                    || tt.starts_with("//")
                    || tt.starts_with('*')
                {
                    continue;
                }
                acc.push_str(line);
                acc.push('\n');
            }
        }
        if let Some(done) = current {
            out.push(done);
        }
        out
    }

    fn collect_rs(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        for entry in std::fs::read_dir(dir).expect("读 abilities 子目录") {
            let path = entry.expect("目录项").path();
            if path.is_dir() {
                collect_rs(&path, out);
            } else if path.extension().is_some_and(|e| e == "rs") {
                out.push(path);
            }
        }
    }

    fn owner_matches(registered_owner: &str, impl_owner: &str) -> bool {
        // 注册表可能写全路径（super::skill_effects::s5_skill_effects::X），
        // impl 归属可能只写类型名 ⇒ 双向包含 + 标识符边界。
        let is_ident = |c: char| c.is_alphanumeric() || c == '_';
        let hit = |hay: &str, needle: &str| {
            hay.match_indices(needle).any(|(at, _)| {
                !hay[..at].ends_with(is_ident) && !hay[at + needle.len()..].starts_with(is_ident)
            })
        };
        hit(registered_owner, impl_owner) || hit(impl_owner, registered_owner)
    }

    #[test]
    fn volatile_and_clean_tables_are_disjoint_and_locked() {
        // 名单变化 = 规则事实变化，须过 ADR（ADR-445 D4）。
        let volatile: std::collections::BTreeSet<&str> =
            BELIEF_VOLATILE_SKILLS.iter().map(|(n, _)| *n).collect();
        let clean: std::collections::BTreeSet<&str> =
            BELIEF_CLEAN_POWER_SKILLS.iter().map(|(n, _)| *n).collect();
        assert!(volatile.is_disjoint(&clean), "同一技能不得同时登记 volatile/clean");
        let expect_volatile: std::collections::BTreeSet<&str> = [
            "吹火", "撒娇", "迫近攻击", "暖阳", "流星火雨", "微型斥候", "能量刃", "水波术",
            "绵里藏针", "过充电", "过曝", "减压阀", "光能聚集", "远行", "友谊满溢", "试飞",
            "荒芜之噬", "撞鬼",
        ]
        .into_iter()
        .collect();
        assert_eq!(volatile, expect_volatile, "volatile 名单变化须同步本测试并过 ADR");
        let expect_clean: std::collections::BTreeSet<&str> =
            ["色散", "落雷", "齿轮扭矩"].into_iter().collect();
        assert_eq!(clean, expect_clean, "clean 名单变化须同步本测试并过 ADR");
        // 运行时查询走归一（应对变体/愿力后缀）。
        assert_eq!(belief_volatile_reason("应对！吹火"), Some("volatile_power"));
        assert_eq!(belief_volatile_reason("愿力冲击（火系）"), None);
        assert_eq!(belief_volatile_reason("色散"), None);
    }

    /// 源码分类覆盖：任何调用了 `add_skill_power_delta` 的技能效果实现，其注册名
    /// 必须落在 volatile / clean 表之一；否则测试失败并打印未分类项。
    #[test]
    fn every_power_delta_effect_is_classified() {
        let registrations = skill_registration_lines();
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/abilities/skill_effects");
        let mut files = Vec::new();
        collect_rs(&root, &mut files);
        let mut unclassified: Vec<String> = Vec::new();
        let mut checked = 0usize;
        for path in files {
            let src = std::fs::read_to_string(&path).expect("读效果源码");
            for (owner, body) in impl_chunks(&src) {
                if !body.contains("add_skill_power_delta(") {
                    continue;
                }
                let mut names: Vec<&str> = registrations
                    .iter()
                    .filter(|(reg_owner, _)| owner_matches(reg_owner, &owner))
                    .map(|(_, name)| name.as_str())
                    .collect();
                names.sort_unstable();
                names.dedup();
                if names.is_empty() {
                    unclassified.push(format!("{owner}（未在注册表找到技能名）"));
                    continue;
                }
                for name in names {
                    checked += 1;
                    let known = BELIEF_VOLATILE_SKILLS.iter().any(|(n, _)| *n == name)
                        || BELIEF_CLEAN_POWER_SKILLS.iter().any(|(n, _)| *n == name);
                    if !known {
                        unclassified.push(format!(
                            "{owner}（「{name}」）调用 add_skill_power_delta 但未分类：\
                             若威力在 cast 后变化 ⇒ 加 BELIEF_VOLATILE_SKILLS，否则加 BELIEF_CLEAN_POWER_SKILLS 并写时序理由"
                        ));
                    }
                }
            }
        }
        // 前提自证：确实扫到了全部调用点（防扫描器失效后恒绿）。
        assert!(checked >= 14, "应至少扫到 14 个 add_skill_power_delta 调用点，实际 {checked}");
        assert!(unclassified.is_empty(), "{}", unclassified.join("；"));
    }

    /// 等级写入通道锁定：`abilities/**` 里写 `level_override = Some` / `level_down_stacks`
    /// 的代码只允许出现在锁定文件（3 个等级系特性 + `effect_context` 的两入口）。
    /// 新增写入点即失败——提示同步 [`BELIEF_LEVEL_CHANNEL_SOURCES`] 与 ADR-445 D2 守卫。
    ///
    /// 用文件级而非 impl 级：等级写入实际发生在特性的**固有 impl / EffectContext 入口**
    /// （trait impl 只调 `ctx.add_level*`），impl 级扫描会漏（自审实测 checked=0）。
    #[test]
    fn level_writing_files_are_locked() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/abilities");
        let mut files = Vec::new();
        collect_rs(&root, &mut files);
        // 等级写入实际发生在特性的固有 impl / EffectContext 入口（trait impl 只调
        // ctx.add_level*），故按文件名白名单而不是 impl 归属锁定。
        let allowed_files: std::collections::BTreeSet<&str> = [
            "e_long_de_she_wang_trait.rs",
            "sheng_long_de_xin_yuan_trait.rs",
            "sheng_long_de_shou_hu_trait.rs",
            "effect_context.rs",
        ]
        .into_iter()
        .collect();
        let mut hits: Vec<String> = Vec::new();
        for path in files {
            let src = std::fs::read_to_string(&path).expect("读 abilities 源码");
            let body = src.split("#[cfg(test)]").next().unwrap_or("");
            // 只认「写入」形态：`= Some` / `+=` / `= (`；排除探针副本的 `= 0` 重置。
            let writes_level = body.contains("level_override = Some")
                || body.contains("level_down_stacks +=")
                || body.contains("level_down_stacks = (");
            if !writes_level {
                continue;
            }
            let file = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if !allowed_files.contains(file) {
                hits.push(path.display().to_string());
            }
        }
        assert!(
            hits.is_empty(),
            "新增等级写入通道：{}——同步 BELIEF_LEVEL_CHANNEL_SOURCES 与 ADR-445 D2 守卫",
            hits.join("；")
        );
    }
}
