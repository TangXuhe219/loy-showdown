//! 立绘 pHash 特征库生成（v2 · 内容归一 + 异色维度）
//!
//! 为什么是 Rust 而不是 Python（2026-11-21 B3 批）：特征口径必须与识别端**同一份
//! 实现**（`battle_ai::image_recognition::sprite_normalize`），否则生成器与消费端
//! 各写一份必然漂移（v1 事故：索引整图 hash / 查询卡截图 hash，距离 18~22 全 miss）。
//! 本 example 只是 I/O 壳：解析目录 → 解码 webp/png → 调 `template_features` → 写 JSON。
//!
//! # 输入（仓库内）
//! - `assets/seed_data/pets.json`：形态目录（单一真相源）的 `sprite_url` /
//!   `shiny_sprite_url`
//! - `assets/images/sprites/pets/*.webp`、`assets/sprites/pets/*.png`：立绘资产
//!
//! # 输出
//! - `assets/seed_data/sprite_phash.json`（schema v2，见下）
//!
//! ```json
//! {"version":2,"normalize":"content","sprites":[
//!   {"pet_name":"鸡麻麻","form_name":"","form_type":"default","variant":"shiny",
//!    "file":"JL_jimama_yise.webp","phash":"…","hue_hist":[…12…],"mean_rgb":[…]}]}
//! ```
//!
//! 异色条目解析规则：`shiny_sprite_url` 为本地相对路径时直接用；为远程 URL
//! （patchwiki 等）时按 `<常规 basename>_yise` 同族约定找本地文件——214 个
//! `*_yise.webp` 里只有 10 个被冻结参考端的 asset map 引用过，但卡面会直接展示异色美术。
//!
//! 用法（仓库根）：
//!   cargo run -p battle-ai --example gen_sprite_phash
//!   cargo run -p battle-ai --example gen_sprite_phash -- --dry-run
//!
//! ✅ 符合 L1-016（归一化单一实现）、L1-019（缺资产显式登记 missing，不静默）

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use battle_ai::image_recognition::sprite_normalize::template_features;

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .canonicalize()
        .expect("无法定位仓库根")
}

/// `images/sprites/pets/JL_x.webp` → `JL_x`。
fn basename_of_url(url: &str) -> Option<String> {
    let tail = url.rsplit('/').next()?;
    for ext in [".webp", ".png"] {
        if let Some(stem) = tail.strip_suffix(ext) {
            return Some(stem.to_string());
        }
    }
    None
}

/// 单段文件名 → 实际资产路径（不接受目录分隔符，防越界读）。
fn find_sprite(root: &Path, base: &str) -> Option<PathBuf> {
    if base.is_empty() || base == "." || base == ".." {
        return None;
    }
    if base.contains('/') || base.contains('\\') {
        return None;
    }
    for (dir, ext) in [
        ("assets/images/sprites/pets", ".webp"),
        ("assets/sprites/pets", ".png"),
    ] {
        let p = root.join(dir).join(format!("{base}{ext}"));
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

fn build_entry(path: &Path, pet: &str, form: &str, form_type: &str, variant: &str) -> Option<Value> {
    let img = image::open(path).ok()?;
    let rgba = img.to_rgba8();
    let (w, h) = (rgba.width(), rgba.height());
    let f = template_features(rgba.as_raw(), w, h)?;
    let hex: String = format!("{:016x}", f.phash);
    Some(json!({
        "pet_name": pet,
        "form_name": form,
        "form_type": form_type,
        "variant": variant,
        "file": path.file_name()?.to_string_lossy(),
        "phash": hex,
        "hue_hist": f.hue_hist.to_vec(),
        "mean_rgb": f.mean_rgb.to_vec(),
    }))
}

fn main() {
    let dry_run = std::env::args().any(|a| a == "--dry-run");
    let root = repo_root();
    let catalog_path = root.join("assets/seed_data/pets.json");
    let out_path = root.join("assets/seed_data/sprite_phash.json");

    let catalog: Value =
        serde_json::from_str(&std::fs::read_to_string(&catalog_path).expect("读 pets.json 失败"))
            .expect("pets.json 解析失败");
    let families = catalog["pets"].as_array().expect("pets[] 缺失");

    let mut sprites: Vec<Value> = Vec::new();
    let mut seen: BTreeMap<(String, String, String), ()> = BTreeMap::new();
    let mut missing: Vec<String> = Vec::new();
    let (mut n_normal, mut n_shiny) = (0usize, 0usize);

    for fam in families {
        let Some(forms) = fam["forms"].as_array() else { continue };
        for f in forms {
            let pet = f["pet_name"].as_str().unwrap_or_default().to_string();
            let form = f["form_name"].as_str().unwrap_or_default().to_string();
            let form_type = f["form_type"].as_str().unwrap_or("default").to_string();
            let base = f["sprite_url"]
                .as_str()
                .and_then(basename_of_url)
                .unwrap_or_default();

            // 常规立绘
            match find_sprite(&root, &base) {
                Some(p) => {
                    let key = (pet.clone(), form.clone(), "normal".to_string());
                    if !seen.contains_key(&key) {
                        if let Some(e) = build_entry(&p, &pet, &form, &form_type, "normal") {
                            sprites.push(e);
                            seen.insert(key, ());
                            n_normal += 1;
                        }
                    }
                }
                None => missing.push(format!("{pet}/{form}/normal:{base}")),
            }

            // 异色立绘
            let Some(shiny_url) = f["shiny_sprite_url"].as_str() else { continue };
            if shiny_url.is_empty() {
                continue;
            }
            let shiny_base = basename_of_url(shiny_url).unwrap_or_default();
            let mut found = find_sprite(&root, &shiny_base);
            if found.is_none() && !base.is_empty() {
                found = find_sprite(&root, &format!("{base}_yise"));
            }
            match found {
                Some(p) => {
                    let key = (pet.clone(), form.clone(), "shiny".to_string());
                    if !seen.contains_key(&key) {
                        if let Some(e) = build_entry(&p, &pet, &form, &form_type, "shiny") {
                            sprites.push(e);
                            seen.insert(key, ());
                            n_shiny += 1;
                        }
                    }
                }
                None => missing.push(format!("{pet}/{form}/shiny:{shiny_base}")),
            }
        }
    }

    // 同 (精灵, phash) 组审计：v2 仍可能出现（美术只差配色），消费端靠 hue_hist 消歧
    let mut dup_groups = 0usize;
    let mut by_pet_hash: BTreeMap<(String, String), Vec<&Value>> = BTreeMap::new();
    for s in &sprites {
        let key = (
            s["pet_name"].as_str().unwrap_or_default().to_string(),
            s["phash"].as_str().unwrap_or_default().to_string(),
        );
        by_pet_hash.entry(key).or_default().push(s);
    }
    for (_, group) in by_pet_hash.iter().filter(|(_, g)| g.len() > 1) {
        dup_groups += 1;
        let names: Vec<String> = group
            .iter()
            .map(|s| {
                format!(
                    "{}({})",
                    s["form_name"].as_str().unwrap_or_default(),
                    s["variant"].as_str().unwrap_or_default()
                )
            })
            .collect();
        println!("[同图] {names:?}");
    }

    let mut files = std::collections::BTreeSet::new();
    for s in &sprites {
        files.insert(s["file"].as_str().unwrap_or_default().to_string());
    }
    let unique_files = files.len();
    let total = sprites.len();

    let out = json!({
        "version": 2,
        "normalize": "content",
        "generated_at": "2026-11-21",
        "total_sprites": total,
        "unique_files": unique_files,
        "missing_files": missing.len(),
        "sprites": sprites,
    });

    println!(
        "[STAT] 条目 {}（normal {n_normal} / shiny {n_shiny}）缺失 {} 同图组 {dup_groups}",
        out["total_sprites"], missing.len()
    );
    if !missing.is_empty() {
        println!("[WARN] 缺立绘（前 10）: {:?}", &missing[..missing.len().min(10)]);
    }

    if dry_run {
        println!("[DRY-RUN] 未写文件");
        return;
    }
    std::fs::write(&out_path, serde_json::to_string_pretty(&out).unwrap()).expect("写索引失败");
    println!("[完成] 输出: {}", out_path.display());
}
