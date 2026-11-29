//! `voice_prompt` —— 给定术语表 + 本局上下文，产出 Whisper `initial_prompt`。
//!
//! ## 用法
//! ```text
//! # 直接出 prompt（单行，可直接喂给 ASR 的 --prompt 参数）
//! cargo run -q -p voice-terms --bin voice_prompt -- \
//!   --focus 星陨印记,幻系 --active-pets 恶魔狼 --my-pets 迪莫
//!
//! # 用外部术语表（从 stdin 读，避免命令行路径参数）：
//! voice_prompt --glossary-stdin < data/voice_terms.json
//!
//! # 出取舍账（谁入选、谁因预算落选、估算 token）
//! cargo run -q -p voice-terms --bin voice_prompt -- --json --active-pets 恶魔狼
//! ```
//!
//! ## 参数
//! | 参数 | 说明 |
//! |---|---|
//! | `--glossary-stdin` | 从 stdin 读术语表 JSON（缺省读 `<crate>/data/voice_terms.json`） |
//! | `--active-pets` / `--my-pets` / `--enemy-pets` | 双方在场 / 我方队 / 敌方已揭示 |
//! | `--revealed-skills` / `--revealed-traits` | 已见技能 / 特性 |
//! | `--focus` / `--extra` | 焦点机制词 / 用户别名（可重复，逗号或顿号分隔） |
//! | `--max-tokens <n>` | 预算（默认 220；上限 224，见 `token` 模块） |
//! | `--style hotwords\|prose` | 注入形态（默认 `hotwords`：空格词表；`prose`：带引导语的散文，供无热词通道的引擎） |
//! | `--json` | 输出取舍账 JSON 而非 prompt 文本 |
//!
//! 退出码：0 正常（prompt 为空时输出空行）；2 参数 / 文件错误。
//!
//! ## 安全边界
//! 本 bin **不接受文件路径参数**：术语表要么读 crate 内的固定产物（常量路径），要么从
//! stdin 灌入。开发者工具被脚本化调用时，路径参数是最容易变成「外部输入直接拼路径」的
//! 入口；这里从设计上把它去掉，而不是靠校验兜底。

use std::io::Read;
use std::path::PathBuf;

use voice_terms::glossary::Glossary;
use voice_terms::select::{build_prompt, split_terms, PromptContext, PromptStyle};

fn main() {
    if let Err(err) = run() {
        eprintln!("[voice_prompt] 失败: {err}");
        std::process::exit(2);
    }
}

fn run() -> Result<(), String> {
    let glossary_from_stdin = std::env::args().any(|a| a == "--glossary-stdin");

    let mut ctx = PromptContext::default();
    let mut json_out = false;

    let mut it = std::env::args().skip(1);
    while let Some(flag) = it.next() {
        let mut value = |name: &str| it.next().ok_or_else(|| format!("{name} 缺少取值"));
        match flag.as_str() {
            "--glossary-stdin" => {}
            "--active-pets" => ctx.active_pets.extend(split_terms(&value("--active-pets")?)),
            "--my-pets" => ctx.my_pets.extend(split_terms(&value("--my-pets")?)),
            "--enemy-pets" => ctx.enemy_pets.extend(split_terms(&value("--enemy-pets")?)),
            "--revealed-skills" => ctx
                .revealed_skills
                .extend(split_terms(&value("--revealed-skills")?)),
            "--revealed-traits" => ctx
                .revealed_traits
                .extend(split_terms(&value("--revealed-traits")?)),
            "--focus" => ctx.focus_terms.extend(split_terms(&value("--focus")?)),
            "--extra" => ctx.extra_terms.extend(split_terms(&value("--extra")?)),
            "--max-tokens" => {
                ctx.max_tokens = value("--max-tokens")?
                    .parse()
                    .map_err(|e| format!("--max-tokens 不是整数: {e}"))?;
            }
            "--style" => {
                ctx.style = match value("--style")?.as_str() {
                    "hotwords" => PromptStyle::Hotwords,
                    "prose" => PromptStyle::Prose,
                    other => return Err(format!("未知 --style: {other}（hotwords|prose）")),
                }
            }
            "--json" => json_out = true,
            "--help" | "-h" => {
                println!(
                    "voice_prompt [--glossary-stdin] [--active-pets <csv>] [--my-pets <csv>] \
                     [--enemy-pets <csv>] [--revealed-skills <csv>] [--revealed-traits <csv>] \
                     [--focus <csv>] [--extra <csv>] [--max-tokens <n>] \
                     [--style hotwords|prose] [--json]"
                );
                return Ok(());
            }
            other => return Err(format!("未知参数: {other}")),
        }
    }

    let raw = if glossary_from_stdin {
        let mut buf = String::new();
        std::io::stdin()
            .read_to_string(&mut buf)
            .map_err(|e| format!("读取 stdin 失败: {e}"))?;
        buf
    } else {
        // 常量路径：crate 内已入库的构建产物（不是外部输入）
        let path: PathBuf = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("data/voice_terms.json");
        std::fs::read_to_string(&path)
            .map_err(|e| format!("读取内置术语表失败（{}）: {e}", path.display()))?
    };
    let glossary = Glossary::from_json(&raw).map_err(|e| format!("解析术语表失败: {e}"))?;

    let selection = build_prompt(&glossary, &ctx);
    if json_out {
        let payload = serde_json::json!({
            "schema": glossary.schema,
            "glossary_terms": glossary.len(),
            "selection": selection,
        });
        println!(
            "{}",
            serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?
        );
    } else {
        println!("{}", selection.prompt.unwrap_or_default());
    }
    Ok(())
}
