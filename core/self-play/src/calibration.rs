//! 黄金校准件（ADR-060 S0）：构建 + 运行 + 方向性闸门。
//!
//! 以 B站玩家实战案例（ADR-060 §〇）构造校准队伍文件，并可一键运行校准：
//! 固定阵容 vs 天敌队 N 局 → 胜率方向性断言 → `calibration_report.json`。
//! 产物落位 `tools/lineup_stress/`（独立域目录，勿与 ML 采样校准混淆）。
//!
//! 闸门语义（ADR-060 AD-3，2026-09-24 用户拍板修订）：校准未通过 ⇒ 报告
//! `calibration_status = failed`（发布口径降置信），**不阻塞本链骨架搭建**——
//! 引擎债修复走独立线，修复后重跑本模块自动摘标。
//!
//! 近似口径（L1-019）：性格/血脉/个体缺省（`form_to_snap_pet` 默认值）；
//! 技能 = 关键技能（蝙蝠/火云车/灵媒/引燃…）+ 学习面最强攻击启发式。
//! **待用户自测确认后升格精确口径**（用户 2026-09-24：不邀外部用户）。

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};

use crate::db::{Db, FormRow, GameData, SkillRow};
use crate::runner::GatePlan;
use crate::sampler::{sourced_from_entry, TeamSampler, TeamsFileEntry};
use crate::stress::{self, StressConfig, StressInputs};

/// 校准精灵（用户 2026-09-24 名称澄清：毒蜘蛛=芋香巨角蛛、骨龙=寂灭骨龙、帕尔=龙息帕尔；
/// C-4 热门威胁：银月狼王/罗隐/布灵布灵/恶魔狼）。
pub const NAMED_PETS: &[&str] = &[
    "芋香巨角蛛", "影狸", "黑羽夫人", "燃薪虫", "龙息帕尔", "寂灭骨龙", "银月狼王", "贝古斯",
    "罗隐", "布灵布灵", "恶魔狼",
];

/// 关键技能（蝙蝠/火云车=龙息帕尔技能；灵媒=贝古斯所依技能）。
fn key_skills(pet: &str) -> &'static [&'static str] {
    match pet {
        "龙息帕尔" => &["蝙蝠", "火云车"],
        "贝古斯" => &["灵媒"],
        "燃薪虫" => &["引燃", "充分燃烧"],
        _ => &[],
    }
}

/// 学习面最强攻击技（威力>0 且物理/魔法系；威力降序、同威力按名升序——确定性）。
fn top_attacks(skills: &[SkillRow], n: usize) -> Vec<&SkillRow> {
    let mut atk: Vec<&SkillRow> = skills
        .iter()
        .filter(|s| {
            s.power_value.unwrap_or(0) > 0
                && matches!(s.category.as_deref(), Some("physical") | Some("magical"))
        })
        .collect();
    atk.sort_by(|a, b| {
        b.power_value
            .unwrap_or(0)
            .cmp(&a.power_value.unwrap_or(0))
            .then(a.name.cmp(&b.name))
    });
    atk.truncate(n);
    atk
}

fn stat_total(f: &FormRow) -> i64 {
    f.hp + f.attack + f.magic_attack + f.defense + f.magic_defense + f.speed
}

/// 中段种族值填充队（stat_total 降序、1/3 处偏移 `offset` 起 `count` 只）。
/// 我方队用 offset=0；**天敌池用 offset=count 的错位带**——避免敌我同名同槽
/// （pet_id 冲突）触发归因镜像近似（stress::mirror_ambiguity），保持归因精确。
fn filler_forms(data: &GameData, count: usize, offset: usize) -> Vec<FormRow> {
    let mut ordered = data.candidates.clone();
    ordered.sort_by(|a, b| stat_total(b).cmp(&stat_total(a)).then(a.form_uid.cmp(&b.form_uid)));
    let from = ordered.len() / 3 + offset;
    ordered[from..(from + count).min(ordered.len())].to_vec()
}

/// 单只校准精灵（关键技能优先 + 特殊偏好 + 余位最强攻击）。
fn build_pet(db: &Db, data: &GameData, pet_name: &str) -> Result<boundary_common::snapshot::SnapPet> {
    let form = db
        .form_by_name(pet_name)?
        .with_context(|| format!("种子库缺少校准精灵: {pet_name}"))?;
    let learnset = data
        .skills_all_by_form
        .get(&form.form_uid)
        .cloned()
        .unwrap_or_default();
    let by_name: HashMap<&str, &SkillRow> =
        learnset.iter().map(|s| (s.name.as_str(), s)).collect();

    let mut chosen: Vec<&SkillRow> = Vec::new();
    for k in key_skills(pet_name) {
        if let Some(s) = by_name.get(*k) {
            chosen.push(s);
        } else {
            bail!("校准前提破坏：{pet_name} 学习面无关键技能「{k}」");
        }
    }
    if pet_name == "芋香巨角蛛" {
        // 「挂毒」语义：毒系技优先（名含「毒」或属性为 poison）
        let mut poison: Vec<&SkillRow> = learnset
            .iter()
            .filter(|s| s.name.contains('毒') || s.type_name.as_deref() == Some("poison"))
            .collect();
        poison.sort_by(|a, b| {
            b.power_value
                .unwrap_or(0)
                .cmp(&a.power_value.unwrap_or(0))
                .then(a.name.cmp(&b.name))
        });
        poison.truncate(2);
        chosen.extend(poison);
    }
    let mut seen: Vec<String> = chosen.iter().map(|s| s.name.clone()).collect();
    for s in top_attacks(&learnset, 4) {
        if chosen.len() >= 4 {
            break;
        }
        if !seen.contains(&s.name) {
            chosen.push(s);
            seen.push(s.name.clone());
        }
    }
    if chosen.is_empty() {
        bail!("{pet_name} 学习面无可配技能");
    }
    let snap_skills: Vec<_> = chosen.iter().map(|s| crate::convert::skill_row_to_snap(s)).collect();
    let family = data
        .family_by_pokedex
        .get(&form.pokedex_no)
        .cloned()
        .unwrap_or_default();
    Ok(crate::convert::form_to_snap_pet(&form, snap_skills, &family))
}

fn pet_to_json(p: &boundary_common::snapshot::SnapPet) -> serde_json::Value {
    serde_json::to_value(p).expect("SnapPet 序列化不可失败")
}

fn entry_json(
    pets: &[boundary_common::snapshot::SnapPet],
    source: &str,
    label: &str,
    targets: Option<&str>,
) -> serde_json::Value {
    serde_json::json!({
        "source": source,
        "pets": pets.iter().map(pet_to_json).collect::<Vec<_>>(),
        "resonance_magic": serde_json::Value::Null,
        "label": label,
        "targets": targets,
    })
}

/// 构建校准件文件集（7 个 JSON）到 `out_dir`。
pub fn build_calibration_files(db: &Db, data: &GameData, out_dir: &Path) -> Result<()> {
    std::fs::create_dir_all(out_dir)
        .with_context(|| format!("创建校准件目录失败: {}", out_dir.display()))?;
    let mut pets: HashMap<&str, boundary_common::snapshot::SnapPet> = HashMap::new();
    for p in NAMED_PETS {
        pets.insert(p, build_pet(db, data, p)?);
    }
    let pet = |name: &str| pets[name].clone();
    let to_snap = |f: &FormRow| -> boundary_common::snapshot::SnapPet {
        let skills = data
            .skills_all_by_form
            .get(&f.form_uid)
            .cloned()
            .unwrap_or_default();
        let snap: Vec<_> = top_attacks(&skills, 4)
            .iter()
            .map(|s| crate::convert::skill_row_to_snap(s))
            .collect();
        let family = data
            .family_by_pokedex
            .get(&f.pokedex_no)
            .cloned()
            .unwrap_or_default();
        crate::convert::form_to_snap_pet(f, snap, &family)
    };
    // 我方带 F1~F5（offset 0，案例间共用=隔离换人变量）；天敌池用错位带（无镜像）
    let fillers: Vec<_> = filler_forms(data, 5, 0).iter().map(|f| to_snap(f)).collect();
    let pool_fillers: Vec<_> = filler_forms(data, 5, 5).iter().map(|f| to_snap(f)).collect();

    // 案例队伍（C-1/C-2 仅差 影狸→黑羽夫人；C-3 贝古斯替换 F5）
    let mut a_c1 = vec![pet("芋香巨角蛛"), pet("影狸"), pet("燃薪虫")];
    a_c1.extend(fillers[..3].iter().cloned());
    let mut a_c2 = vec![pet("芋香巨角蛛"), pet("黑羽夫人"), pet("燃薪虫")];
    a_c2.extend(fillers[..3].iter().cloned());
    let mut pool_c12 = vec![pet("龙息帕尔")];
    pool_c12.extend(pool_fillers.iter().cloned());
    let mut a_c3o = vec![pet("寂灭骨龙")];
    a_c3o.extend(fillers.iter().cloned());
    let mut a_c3f = vec![pet("寂灭骨龙"), pet("贝古斯")];
    a_c3f.extend(fillers[..4].iter().cloned());
    let mut pool_c3 = vec![pet("银月狼王")];
    pool_c3.extend(pool_fillers.iter().cloned());

    let write = |name: &str, v: serde_json::Value| -> Result<()> {
        let path = out_dir.join(name);
        std::fs::write(&path, serde_json::to_string_pretty(&v)?)
            .with_context(|| format!("写校准件失败: {}", path.display()))?;
        eprintln!("[calibration] 写出 {} ({})", path.display(), name);
        Ok(())
    };

    write("c1_a_original.json", entry_json(&a_c1, "user", "C1-原阵容·芋香巨角蛛+影狸+燃薪虫", None))?;
    write("c2_a_fixed.json", entry_json(&a_c2, "user", "C2-修正阵容·影狸→黑羽夫人", None))?;
    write(
        "c1c2_pool.json",
        serde_json::json!([entry_json(&pool_c12, "plaza", "天敌·龙息帕尔(蝙蝠/火云车)队", Some("蝙蝠;火云车"))]),
    )?;
    write("c3_a_original.json", entry_json(&a_c3o, "user", "C3-原阵容·寂灭骨龙", None))?;
    write("c3_a_fixed.json", entry_json(&a_c3f, "user", "C3-修正阵容·+贝古斯(灵媒)", Some("灵媒")))?;
    write(
        "c3_pool.json",
        serde_json::json!([entry_json(&pool_c3, "plaza", "天敌·银月狼王队", None)]),
    )?;

    // ── C-4 黄金件（§〇.2 热门威胁维度）：弱地/恶/幻阵容 vs 热门天敌四队 ──
    // 阵容构造 = 图鉴确定性选取「防守面被 地/恶/幻 2x 克制」的前 6 主形态
    let chart = damage_core::type_chart::full_type_chart();
    let threat_atks: Vec<damage_core::element_type::ElementType> =
        ["ground", "dark", "phantom"]
            .iter()
            .filter_map(|n| damage_core::element_type::ElementType::from_name(n))
            .collect();
    let to_snap2 = |f: &FormRow| -> boundary_common::snapshot::SnapPet {
        let skills = data
            .skills_all_by_form
            .get(&f.form_uid)
            .cloned()
            .unwrap_or_default();
        let snap: Vec<_> = top_attacks(&skills, 4)
            .iter()
            .map(|s| crate::convert::skill_row_to_snap(s))
            .collect();
        let family = data
            .family_by_pokedex
            .get(&f.pokedex_no)
            .cloned()
            .unwrap_or_default();
        crate::convert::form_to_snap_pet(f, snap, &family)
    };
    let mut weak_forms: Vec<FormRow> = Vec::new();
    {
        let mut ordered = data.candidates.clone();
        ordered.sort_by(|a, b| a.form_uid.cmp(&b.form_uid)); // 确定性（form_uid 序）
        for f in ordered {
            let defs: Vec<damage_core::element_type::ElementType> = [f.primary_type.as_deref(), f.secondary_type.as_deref()]
                .iter()
                .filter_map(|t| *t)
                .filter_map(|t| damage_core::element_type::ElementType::from_name(t))
                .collect();
            if defs.is_empty() {
                continue;
            }
            let weak = threat_atks
                .iter()
                .any(|a| chart.multiplier_against(*a, &defs) >= 2.0);
            if weak {
                weak_forms.push(f);
            }
            if weak_forms.len() >= 6 {
                break;
            }
        }
    }
    if weak_forms.len() < 6 {
        bail!("C-4 弱地/恶/幻阵容构造不足 6 只（实际 {}）——图鉴防守面覆盖异常", weak_forms.len());
    }
    let a_c4: Vec<_> = weak_forms.iter().map(|f| to_snap2(f)).collect();
    write("c4_a.json", entry_json(&a_c4, "user", "C4-弱地/恶/幻阵容", None))?;

    // 热门天敌四队（每队 = 威胁精灵 + 错位填充带）
    let offender_names = ["银月狼王", "罗隐", "布灵布灵", "恶魔狼"];
    let c4_pool: Vec<serde_json::Value> = offender_names
        .iter()
        .map(|n| {
            let mut team = vec![pet(n)];
            team.extend(pool_fillers.iter().cloned());
            entry_json(&team, "plaza", &format!("热门威胁·{n}队"), None)
        })
        .collect();
    write("c4_pool.json", serde_json::Value::Array(c4_pool))?;

    // 热门威胁清单（AD-10 V0 curated；§4.4 契约）
    let offenders_file = serde_json::json!({
        "version": 1,
        "source": "curated",
        "provenance": "B站用户口述 2026-09-24 + 用户拍板（地/恶/幻 → 银月狼王/罗隐/布灵布灵/恶魔狼）",
        "offenders": offender_names.iter().map(|n| serde_json::json!({
            "pet_name": n, "threat_weight": 1.0
        })).collect::<Vec<_>>(),
    });
    write("popular_offenders_v1.json", offenders_file)?;


    let filler_names: Vec<&str> = fillers.iter().map(|p| p.name.as_str()).collect();
    let cases = CalibrationFile {
        version: 1,
        fillers: filler_names.iter().map(|s| s.to_string()).collect(),
        confirmed_by: "pending-user（配置为启发式近似，待用户自测确认升格）".into(),
        cases: vec![
            CalCase {
                case_id: "C-1".into(),
                description: "原阵容（芋香巨角蛛挂毒+影狸+燃薪虫引燃）vs 力增龙息帕尔（技能：蝙蝠/火云车）——用户实战被通关，期望显著劣势".into(),
                a: "c1_a_original.json".into(),
                pool: "c1c2_pool.json".into(),
                expectation: CalExpect::MaxWinRate { value: 0.45 },
            },
            CalCase {
                case_id: "C-2".into(),
                description: "影狸→黑羽夫人（恶抗恶+速度线+飞羽，不怕力增，火云车被水抵抗）——期望相对 C-1 显著改善".into(),
                a: "c2_a_fixed.json".into(),
                pool: "c1c2_pool.json".into(),
                expectation: CalExpect::ImproveVs { r#ref: "C-1".into(), min_delta: 0.15 },
            },
            CalCase {
                case_id: "C-3a".into(),
                description: "寂灭骨龙 vs 银月狼王队——「骨龙被银月狼王吃」基线".into(),
                a: "c3_a_original.json".into(),
                pool: "c3_pool.json".into(),
                expectation: CalExpect::MaxWinRate { value: 0.55 },
            },
            CalCase {
                case_id: "C-3b".into(),
                description: "加入贝古斯（技能：灵媒）——期望被吃路径收敛".into(),
                a: "c3_a_fixed.json".into(),
                pool: "c3_pool.json".into(),
                expectation: CalExpect::ImproveVs { r#ref: "C-3a".into(), min_delta: 0.10 },
            },
        ],
    };
    write(
        "calibration_cases_v1.json",
        serde_json::to_value(&cases)?,
    )?;
    Ok(())
}

// ───────────────────────────────────────────────────────────────
// 校准运行（方向性闸门）
// ───────────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize)]
pub struct CalibrationFile {
    pub version: u32,
    #[serde(default)]
    pub fillers: Vec<String>,
    #[serde(default)]
    pub confirmed_by: String,
    pub cases: Vec<CalCase>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct CalCase {
    pub case_id: String,
    pub description: String,
    /// 我方阵容文件（相对本文件目录）。
    pub a: String,
    /// 天敌池文件（相对本文件目录；V1 限单条目）。
    pub pool: String,
    pub expectation: CalExpect,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum CalExpect {
    /// 胜率须 ≤ value（显著劣势方向）。
    MaxWinRate { value: f64 },
    /// 胜率须 ≥ 引用案例 + min_delta（修正显著改善方向）。
    ImproveVs { r#ref: String, min_delta: f64 },
}

impl CalExpect {
    fn describe(&self) -> String {
        match self {
            CalExpect::MaxWinRate { value } => format!("win_rate ≤ {value:.2}"),
            CalExpect::ImproveVs { r#ref, min_delta } => {
                format!("win_rate ≥ {} + {min_delta:.2}", r#ref)
            }
        }
    }
}

#[derive(Debug, Serialize)]
pub struct CalibrationReport {
    pub version: u32,
    /// `pass` / `failed`（failed ⇒ 发布口径降置信，不阻塞骨架，ADR-060 AD-3）。
    pub calibration_status: String,
    pub seed: u32,
    pub games_per_opponent: usize,
    pub engine_rev: String,
    pub db_hash: String,
    pub cases: Vec<CalCaseResult>,
}

#[derive(Debug, Serialize)]
pub struct CalCaseResult {
    pub case_id: String,
    pub win_rate: f64,
    pub games: usize,
    pub engine_errors: usize,
    pub expectation: String,
    pub pass: bool,
    pub detail: String,
    /// 主要败因摘要（修正方向核对用）。
    pub top_loss_reason: Option<String>,
}

/// 方向性断言（纯函数，可单测）。
pub fn check_expectation(
    expect: &CalExpect,
    win_rate: f64,
    refs: &HashMap<String, f64>,
) -> Result<bool, String> {
    match expect {
        CalExpect::MaxWinRate { value } => Ok(win_rate <= *value),
        CalExpect::ImproveVs { r#ref, min_delta } => {
            let Some(&base) = refs.get(r#ref.as_str()) else {
                return Err(format!("引用案例 {r} 未在先序运行（引用须先于本案例出现）", r = r#ref));
            };
            Ok(win_rate >= base + *min_delta)
        }
    }
}

/// 运行校准：逐案例固定阵容 vs 天敌池 N 局 → 方向性断言 → 报告落盘。
///
/// 返回 `CalibrationReport`（`calibration_status` = pass/failed）；
/// 报告写入 `cases_path` 同目录 `calibration_report.json`。
#[allow(clippy::too_many_arguments)]
pub fn run_calibration(
    cases_path: &Path,
    db_path: &Path,
    data: &GameData,
    plan: &GatePlan,
    provider: Option<std::sync::Arc<battle_core::state_encoder::EmbeddingProvider>>,
    seed: u32,
    games_per_opponent: usize,
    threads: usize,
    db_hash: &str,
) -> Result<CalibrationReport> {
    let raw = std::fs::read_to_string(cases_path)
        .with_context(|| format!("读取校准件失败: {}", cases_path.display()))?;
    let file: CalibrationFile = serde_json::from_str(&raw).context("校准件 JSON 解析失败")?;
    let base_dir = cases_path
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));

    let mut results: Vec<CalCaseResult> = Vec::new();
    let mut refs: HashMap<String, f64> = HashMap::new();

    for case in &file.cases {
        let a_path = base_dir.join(&case.a);
        let pool_path = base_dir.join(&case.pool);
        let a_raw = std::fs::read_to_string(&a_path)
            .with_context(|| format!("读取我方阵容失败: {}", a_path.display()))?;
        let entry: TeamsFileEntry = serde_json::from_str(&a_raw)
            .with_context(|| format!("我方阵容解析失败: {}", a_path.display()))?;
        let my_team = sourced_from_entry(entry)?;
        let pool = TeamSampler::load_teams_file(&pool_path)?;
        if pool.len() != 1 {
            bail!("案例 {} 的天敌池须为单条目（V1 口径，实际 {} 条）", case.case_id, pool.len());
        }

        let cfg = StressConfig {
            games_per_opponent,
            seed,
            threads,
            top_n: 1,
            dump_logs: None,
        };
        let inputs = StressInputs {
            db_path: db_path.to_path_buf(),
            stress_a_path: a_path,
            pool_path,
        };
        let report =
            stress::run_stress(&my_team, &pool, data, plan, provider.clone(), &cfg, &inputs);
        let win_rate = report
            .per_opponent
            .first()
            .map(|r| r.win_rate)
            .unwrap_or(0.0);
        let games = report.summary.games_ok;
        let engine_errors = report.summary.engine_errors;
        let top_loss_reason = report
            .summary
            .nemesis_top
            .first()
            .and_then(|n| n.top_loss_reason.clone());

        let pass = match check_expectation(&case.expectation, win_rate, &refs) {
            Ok(p) => p,
            Err(e) => bail!("案例 {} 断言失败: {}", case.case_id, e),
        };
        let detail = format!(
            "{}: 实测 {:.1}%（{} 局 / {} 异常）",
            case.expectation.describe(),
            win_rate * 100.0,
            games,
            engine_errors
        );
        eprintln!(
            "[calibration] {} {} | {}",
            if pass { "✅ PASS" } else { "❌ FAIL" },
            case.case_id,
            detail
        );
        refs.insert(case.case_id.clone(), win_rate);
        results.push(CalCaseResult {
            case_id: case.case_id.clone(),
            win_rate,
            games,
            engine_errors,
            expectation: case.expectation.describe(),
            pass,
            detail,
            top_loss_reason,
        });
    }

    let all_pass = results.iter().all(|r| r.pass);
    let report = CalibrationReport {
        version: 1,
        calibration_status: if all_pass { "pass".into() } else { "failed".into() },
        seed,
        games_per_opponent,
        engine_rev: crate::manifest::git_rev(),
        db_hash: db_hash.to_string(),
        cases: results,
    };
    let out = base_dir.join("calibration_report.json");
    std::fs::write(&out, serde_json::to_string_pretty(&report)?)
        .with_context(|| format!("写校准报告失败: {}", out.display()))?;
    eprintln!(
        "[calibration] 状态 {} · 报告 → {}",
        report.calibration_status,
        out.display()
    );
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expectation_checks_directional() {
        let mut refs = HashMap::new();
        refs.insert("C-1".to_string(), 0.30);
        let max = CalExpect::MaxWinRate { value: 0.45 };
        assert!(check_expectation(&max, 0.40, &refs).unwrap());
        assert!(!check_expectation(&max, 0.50, &refs).unwrap());
        let imp = CalExpect::ImproveVs { r#ref: "C-1".into(), min_delta: 0.15 };
        assert!(check_expectation(&imp, 0.50, &refs).unwrap()); // 0.30+0.15=0.45
        assert!(!check_expectation(&imp, 0.44, &refs).unwrap());
        // 引用缺失 → Err
        let bad = CalExpect::ImproveVs { r#ref: "C-9".into(), min_delta: 0.1 };
        assert!(check_expectation(&bad, 0.9, &refs).is_err());
    }

    #[test]
    fn cases_file_roundtrip() {
        let json = r#"{
            "version": 1,
            "cases": [
                {"case_id":"C-1","description":"d","a":"a.json","pool":"p.json",
                 "expectation":{"type":"max_win_rate","value":0.45}},
                {"case_id":"C-2","description":"d","a":"a2.json","pool":"p.json",
                 "expectation":{"type":"improve_vs","ref":"C-1","min_delta":0.15}}
            ]
        }"#;
        let f: CalibrationFile = serde_json::from_str(json).unwrap();
        assert_eq!(f.cases.len(), 2);
        assert!(matches!(f.cases[0].expectation, CalExpect::MaxWinRate { .. }));
        assert!(matches!(&f.cases[1].expectation, CalExpect::ImproveVs { r#ref, .. } if r#ref == "C-1"));
    }
}
