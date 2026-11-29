//! `voice_terms_gen` —— 从数据包生成术语表产物（`voice_terms/v1`）。
//!
//! ## 数据来源（全部离线，不读数据库、不联网）
//! - `pets.json`：`pets[].name`（家族名）+ `forms[].pet_name` / `forms[].form_name`（形态名）
//!   + `forms[].trait.name`（特性名）
//! - `skills.json`：`skills[].name` + `skills[].description`（用于机制词的频次权重）
//! - `term_glossaries.json`：`terms[].term` / `alias` / `display_group` / `is_real_term`
//! - `manifest.json`：只取 `build_id` / `pack_version` 作溯源指纹
//! - `--aliases <file>`（可选）：`GET /api/aliases` 的响应（用户俗称），**不版本化**
//!
//! ## 权重（只影响同一优先级内的先后，见 `select` 模块的角色优先级）
//! | 类别 | 权重 | 依据 |
//! |---|---|---|
//! | 精灵家族名 | 600 | 最常被说到的专名 |
//! | 精灵形态名 | 520 | 变体（圣草迪莫），比家族名少见 |
//! | 用户俗称 | 420 + min(hit_count·5, 80) | 命中次数越高越可能是常用说法 |
//! | 技能名 | 400 | |
//! | 特性名 | 360 | |
//! | 机制词 | 300 + 真实名词 120 + min(描述频次·10, 180) | 真实 PVP 名词 + 在技能描述里出现越多越通用 |
//! | 机制词别名 | 280 | |
//!
//! ## 过滤（每条都在 `--verbose` 汇总里计账，不静默丢）
//! - 不含中日韩统一表意文字（英文标识 `BuffType.poison`、`ATK+` 对口述无意义）
//! - 长度 > 8 字符（「雪山附近的样子」这类是**描述性形态标签**，不是人们会说的名字）
//! - 形如 `…的样子` 的形态标签
//! - 含非中文符号（`+`／`%`／数字／字母）
//!
//! ## 用法
//! ```text
//! cargo run -p voice-terms --bin voice_terms_gen -- \
//!   [--data-dir <dir>] [--aliases <json>] [--out <file>] [--stamp <iso8601>] [--check] [-v]
//! ```
//! `--check`：产物与现有文件不一致时退出码 1（可挂 CI / checkpoint 闸；`generated_at`
//! 不参与比较，因此**产物可复现**——不带 `--stamp` 时该字段为空）。

use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use voice_terms::glossary::{Glossary, GlossarySource, TermKind, VoiceTerm};

// ── 权重常量（改这里就改全端排序，唯一实现） ─────────────────────────────────
const W_PET_FAMILY: u32 = 600;
const W_PET_FORM: u32 = 520;
const W_ALIAS_BASE: u32 = 420;
const W_ALIAS_HIT_STEP: u32 = 5;
const W_ALIAS_HIT_CAP: u32 = 80;
const W_SKILL: u32 = 400;
const W_TRAIT: u32 = 360;
const W_MECHANIC: u32 = 300;
const W_MECHANIC_REAL_TERM: u32 = 120;
const W_MECHANIC_FREQ_STEP: u32 = 10;
const W_MECHANIC_FREQ_CAP: u32 = 180;
const W_MECHANIC_ALIAS: u32 = 280;

const MAX_TERM_CHARS: usize = 8;

fn main() {
    if let Err(err) = run() {
        eprintln!("[voice_terms_gen] 失败: {err}");
        std::process::exit(2);
    }
}

fn run() -> Result<(), String> {
    let args = Args::parse(std::env::args().skip(1))?;
    let data_dir = args.data_dir.clone();
    let manifest = read_manifest(&data_dir);

    let pets: PetsFile = read_json(&data_dir.join("pets.json"))?;
    let skills: SkillsFile = read_json(&data_dir.join("skills.json"))?;
    let terms: TermsFile = read_json(&data_dir.join("term_glossaries.json"))?;

    let mut skipped: BTreeMap<&'static str, usize> = BTreeMap::new();
    let mut bump = |reason: &'static str| *skipped.entry(reason).or_insert(0) += 1;

    // 描述语料（机制词频次权重的唯一来源）：技能描述 + 特性描述
    let mut corpus = String::new();
    for s in &skills.skills {
        if let Some(d) = &s.description {
            corpus.push_str(d);
            corpus.push('\n');
        }
    }
    for p in &pets.pets {
        for f in &p.forms {
            if let Some(t) = &f.trait_ref {
                if let Some(d) = &t.description {
                    corpus.push_str(d);
                    corpus.push('\n');
                }
            }
        }
    }

    let mut out: Vec<VoiceTerm> = Vec::new();
    let mut pet_names: BTreeSet<String> = BTreeSet::new();

    // 1) 精灵：家族名 + 形态名（含特性名，去重后另计）
    for p in &pets.pets {
        if accept(&p.name, &mut bump) {
            pet_names.insert(p.name.clone());
            out.push(VoiceTerm::new(p.name.clone(), TermKind::Pet, W_PET_FAMILY));
        }
        for f in &p.forms {
            // 特性名与形态名无关：每个形态都可能带不同特性，必须独立收
            if let Some(t) = &f.trait_ref {
                if accept(&t.name, &mut bump) {
                    out.push(VoiceTerm::new(t.name.clone(), TermKind::Trait, W_TRAIT));
                }
            }
            // 形态名：口语里只会说「圣草迪莫」这类真变体；`…的样子` 是图鉴标签
            if f.form_name.is_empty() || f.form_name.ends_with("的样子") {
                continue;
            }
            if accept(&f.form_name, &mut bump) && pet_names.insert(f.form_name.clone()) {
                out.push(VoiceTerm::new(f.form_name.clone(), TermKind::Pet, W_PET_FORM));
            }
        }
    }

    // 2) 技能
    for s in &skills.skills {
        if accept(&s.name, &mut bump) {
            out.push(VoiceTerm::new(s.name.clone(), TermKind::Skill, W_SKILL));
        }
    }

    // 3) 机制词（term_glossaries）：真实名词 + 描述频次加成，别名单独收
    for t in &terms.terms {
        let freq = corpus.matches(t.term.as_str()).count() as u32;
        let weight = W_MECHANIC
            + if t.is_real_term.unwrap_or(0) != 0 {
                W_MECHANIC_REAL_TERM
            } else {
                0
            }
            + (freq * W_MECHANIC_FREQ_STEP).min(W_MECHANIC_FREQ_CAP);
        if accept(&t.term, &mut bump) {
            out.push(VoiceTerm::new(t.term.clone(), TermKind::Mechanic, weight));
        }
        for alias in parse_alias_list(t.alias.as_deref()) {
            if accept(&alias, &mut bump) {
                out.push(VoiceTerm::new(alias, TermKind::Mechanic, W_MECHANIC_ALIAS));
            }
        }
    }

    // 4) 用户俗称（可选别名快照）：`canonical` 指向权威精灵名，供将来转写后归一
    let mut aliases_merged = 0usize;
    if let Some(path) = &args.aliases {
        let file: AliasesFile = read_json(path)?;
        for a in &file.aliases {
            let alias = a.alias.trim();
            if alias.is_empty() || !accept(alias, &mut bump) {
                continue;
            }
            let weight = W_ALIAS_BASE
                + ((a.hit_count.unwrap_or(0).max(0) as u32) * W_ALIAS_HIT_STEP).min(W_ALIAS_HIT_CAP);
            out.push(VoiceTerm {
                text: alias.to_string(),
                canonical: a.pet_name.clone(),
                kind: TermKind::Pet,
                weight,
            });
            aliases_merged += 1;
        }
    }

    let source = GlossarySource {
        data_package_build: manifest.build_id.clone(),
        data_package_version: manifest.pack_version.clone(),
        generated_at: args.stamp.clone().unwrap_or_default(),
        counts: BTreeMap::new(), // Glossary::new 回填
        aliases_merged,
    };
    let glossary = Glossary::new(source, out);
    if glossary.is_empty() {
        return Err("术语表为空：数据目录不对或全部被过滤".to_string());
    }
    let json = glossary
        .to_json_pretty()
        .map_err(|e| format!("序列化失败: {e}"))?;

    if args.check {
        let current = std::fs::read_to_string(&args.out).unwrap_or_default();
        if current.trim() != json.trim() {
            eprintln!(
                "[voice_terms_gen] 产物已过期: {}（请重跑生成器）",
                args.out.display()
            );
            std::process::exit(1);
        }
        println!(
            "[voice_terms_gen] --check 通过：{} 条，与产物一致",
            glossary.len()
        );
        return Ok(());
    }

    if let Some(parent) = args.out.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    std::fs::write(&args.out, json.as_bytes()).map_err(|e| format!("写入失败: {e}"))?;

    println!(
        "[voice_terms_gen] 已生成 {}（{} 条，别名合并 {}）",
        args.out.display(),
        glossary.len(),
        aliases_merged
    );
    println!(
        "  数据包: build={} version={}",
        if manifest.build_id.is_empty() {
            "-"
        } else {
            &manifest.build_id
        },
        if manifest.pack_version.is_empty() {
            "-"
        } else {
            &manifest.pack_version
        }
    );
    for (kind, n) in &glossary.source.counts {
        println!("  {kind}: {n}");
    }
    if args.verbose && !skipped.is_empty() {
        println!("  过滤计账（不静默丢）:");
        for (reason, n) in &skipped {
            println!("    {reason}: {n}");
        }
    }
    Ok(())
}

/// 收词判定：中文、长度、无代码符号。**每条拒绝都要计账**（L1-019）。
fn accept(text: &str, bump: &mut impl FnMut(&'static str)) -> bool {
    let t = text.trim();
    if t.is_empty() {
        bump("空串");
        return false;
    }
    if !t.chars().any(is_cjk) {
        bump("非中文（英文标识/符号）");
        return false;
    }
    if t.chars().count() > MAX_TERM_CHARS {
        bump("超过 8 字符");
        return false;
    }
    if t.chars().any(|c| !is_cjk(c) && !is_cjk_punct(c)) {
        bump("含非中文符号");
        return false;
    }
    true
}

fn is_cjk(c: char) -> bool {
    matches!(c, '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{f900}'..='\u{faff}')
}

fn is_cjk_punct(c: char) -> bool {
    matches!(c, '·' | '・')
}

/// `term_glossaries.alias` 是**JSON 数组字符串**（如 `["毒","poison"]`），解析失败按空处理。
fn parse_alias_list(raw: Option<&str>) -> Vec<String> {
    let Some(raw) = raw else { return Vec::new() };
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_default()
}

// ── 数据包结构（只声明用到的字段；多余字段 serde 默认忽略） ────────────────────

#[derive(Debug, Default, Deserialize)]
struct Manifest {
    #[serde(default)]
    build_id: String,
    #[serde(default)]
    pack_version: String,
}

#[derive(Debug, Default, Deserialize)]
struct PetsFile {
    #[serde(default)]
    pets: Vec<PetFamily>,
}

#[derive(Debug, Default, Deserialize)]
struct PetFamily {
    #[serde(default)]
    name: String,
    #[serde(default)]
    forms: Vec<PetForm>,
}

#[derive(Debug, Default, Deserialize)]
struct PetForm {
    #[serde(default)]
    form_name: String,
    // JSON 字段名就是 `trait`（Rust 关键字，故重命名到 trait_ref）
    #[serde(default, rename = "trait")]
    trait_ref: Option<TraitRef>,
}

#[derive(Debug, Default, Deserialize)]
struct TraitRef {
    #[serde(default)]
    name: String,
    #[serde(default)]
    description: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct SkillsFile {
    #[serde(default)]
    skills: Vec<SkillRow>,
}

#[derive(Debug, Default, Deserialize)]
struct SkillRow {
    #[serde(default)]
    name: String,
    #[serde(default)]
    description: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct TermsFile {
    #[serde(default)]
    terms: Vec<TermRow>,
}

#[derive(Debug, Default, Deserialize)]
struct TermRow {
    #[serde(default)]
    term: String,
    #[serde(default)]
    alias: Option<String>,
    #[serde(default)]
    is_real_term: Option<i64>,
}

#[derive(Debug, Default, Deserialize)]
struct AliasesFile {
    #[serde(default)]
    aliases: Vec<AliasRow>,
}

#[derive(Debug, Default, Deserialize)]
struct AliasRow {
    #[serde(default)]
    alias: String,
    #[serde(default, rename = "petName")]
    pet_name: String,
    #[serde(default, rename = "hitCount")]
    hit_count: Option<i64>,
}

fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Result<T, String> {
    let raw = std::fs::read_to_string(path)
        .map_err(|e| format!("读取 {} 失败: {e}", path.display()))?;
    serde_json::from_str(&raw).map_err(|e| format!("解析 {} 失败: {e}", path.display()))
}

fn read_manifest(data_dir: &Path) -> Manifest {
    std::fs::read_to_string(data_dir.join("manifest.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<Manifest>(&raw).ok())
        .unwrap_or_default()
}

// ── 参数 ────────────────────────────────────────────────────────────────────

#[derive(Debug)]
struct Args {
    data_dir: PathBuf,
    aliases: Option<PathBuf>,
    out: PathBuf,
    stamp: Option<String>,
    check: bool,
    verbose: bool,
}

impl Args {
    fn parse(argv: impl Iterator<Item = String>) -> Result<Self, String> {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let mut args = Args {
            data_dir: manifest_dir.join("../../desktop/web/packages/web-app/public/data"),
            aliases: None,
            out: manifest_dir.join("data/voice_terms.json"),
            stamp: None,
            check: false,
            verbose: false,
        };
        let mut it = argv;
        while let Some(flag) = it.next() {
            let mut value = |name: &str| -> Result<String, String> {
                it.next().ok_or_else(|| format!("{name} 缺少取值"))
            };
            match flag.as_str() {
                "--data-dir" => args.data_dir = PathBuf::from(value("--data-dir")?),
                "--aliases" => args.aliases = Some(PathBuf::from(value("--aliases")?)),
                "--out" => args.out = PathBuf::from(value("--out")?),
                "--stamp" => args.stamp = Some(value("--stamp")?),
                "--check" => args.check = true,
                "-v" | "--verbose" => args.verbose = true,
                "--help" | "-h" => {
                    println!(
                        "voice_terms_gen [--data-dir <dir>] [--aliases <json>] [--out <file>] \
                         [--stamp <iso8601>] [--check] [-v]"
                    );
                    std::process::exit(0);
                }
                other => return Err(format!("未知参数: {other}")),
            }
        }
        Ok(args)
    }
}
