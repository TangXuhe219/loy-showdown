//! 测试夹具门：缺夹具时**显式跳过**（返回 None，调用方直接 return），禁止静默通过、禁止自造夹具。
//!
//! 用法（各 crate 测试在文件**顶层**经 `#[path]` 引用本文件，单源勿复制）：
//! ```ignore
//! #[cfg(test)]
//! #[path = "../../../tools/test_support/fixture_gate.rs"]
//! mod fixture_gate;
//! ...
//! let Some(text) = fixture_gate::read_text_or_skip(&path) else { return; };
//! ```
//!
//! 口径（与 tools/guards/check_test_fixtures.py 清单同源）：
//! - 跳过只应在公开仓 clone 触发——导出策略剥离 `tests/fixtures`、`tests/golden`
//!   与游戏数据表（见 tools/opensource/sync_public.py STRIP_GLOBS / ADR-248 L3）；
//! - 私有仓提交闸要求清单内夹具齐全（缺夹具 = 红），故私有仓运行不应出现跳过行；
//! - 跳过的可计数性由 `check_test_fixtures.py --list` 机械给出，不靠翻测试输出。

// 各测试目标只用到子集，未用的入口不告警（本文件被多个测试二进制各自引入）。
#![allow(dead_code)]

use std::path::Path;

/// 跳过行统一前缀（便于 `--nocapture` / 日志检索）。
pub const FIXTURE_SKIP_MARKER: &str = "[fixture-skip]";

fn report_skip(path: &Path, what: &str, err: impl std::fmt::Display) {
    eprintln!(
        "{FIXTURE_SKIP_MARKER} 缺{what} {}（{err}）—— 公开仓导出策略不带测试夹具/游戏数据表；\
私有仓见本行 = 夹具丢失，请修复或重生成，禁止静默通过（口径：tools/guards/check_test_fixtures.py）",
        path.display()
    );
}

/// 读文本夹具；缺失/不可读 → 打印跳过标记并返回 None。
pub fn read_text_or_skip(path: &Path) -> Option<String> {
    match std::fs::read_to_string(path) {
        Ok(text) => Some(text),
        Err(err) => {
            report_skip(path, "夹具", err);
            None
        }
    }
}

/// 读二进制夹具；缺失/不可读 → 打印跳过标记并返回 None。
pub fn read_bytes_or_skip(path: &Path) -> Option<Vec<u8>> {
    match std::fs::read(path) {
        Ok(bytes) => Some(bytes),
        Err(err) => {
            report_skip(path, "夹具", err);
            None
        }
    }
}
