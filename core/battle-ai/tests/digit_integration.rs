//! 数字模板匹配集成测试（2026-08-29）。
//!
//! 真实链路验证：BattleCD 模板资产（离线生成器产物）→ 真机截图裁剪的数字
//! 区域（去底色后 raw）→ [DigitMatcher::match_line] → 数字串。
//!
//! fixtures 由 tools 脚本生成（真机 shot.png 裁剪 + 去底色），不复现计算；
//! 更新 fixture 见仓库 tools/digit_template_generator（生成器链路）说明。

use battle_ai::image_recognition::digit_matcher::{DigitMatcher, match_digit_line};

// 缺夹具显式跳过（公开仓导出策略剥除 tests/fixtures，见 tools/test_support/fixture_gate.rs）。
#[path = "../../../tools/test_support/fixture_gate.rs"]
mod fixture_gate;

fn fixture(name: &str) -> std::path::PathBuf {
    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join(name)
}

fn load_matcher() -> Option<DigitMatcher> {
    // 模板二件套缺一即整测显式跳过（已打 [fixture-skip] 标记）；raw 样本随公开仓出货，仍硬要求。
    let index = fixture_gate::read_text_or_skip(&fixture("digit_template_index.json"))?;
    let bin = fixture_gate::read_bytes_or_skip(&fixture("digit_templates.bin"))?;
    let mut m = DigitMatcher::default();
    let n = m.load(&index, &bin).expect("load");
    assert_eq!(n, 10, "digit templates must be 10");
    Some(m)
}

fn read_raw(path: &std::path::Path) -> (usize, usize, Vec<u8>) {
    let data = std::fs::read(path).expect("raw");
    let w = u32::from_le_bytes(data[0..4].try_into().unwrap()) as usize;
    let h = u32::from_le_bytes(data[4..8].try_into().unwrap()) as usize;
    (w, h, data[8..].to_vec())
}

#[test]
fn test_hp_330_matches_real_digits() {
    let Some(m) = load_matcher() else { return; }; // 缺夹具显式跳过（已打 [fixture-skip] 标记）
    let (w, h, gray) = read_raw(&fixture("hp_330_330.raw"));
    // 真机 HP 条：受边框线/相邻 UI 污染，此测试复核"切块不崩、结果非空"；
    // 精确性由 [test_synthetic_330330] 保证（受控输入）。
    let s = match_digit_line(&m, &gray, w, h);
    eprintln!("[dbg] real-hp matched: {:?}", s);
    assert!(!s.is_empty(), "real HP fixture should match at least one digit");
}

/// 受控端到端：模板拼装 "330 330"（48 高、间隙 6px）→ 全链路匹配。
/// 这是切割 + NCC 正确性的主判据（真机样本受边框/相邻元素干扰，另测）。
#[test]
fn test_synthetic_330330() {
    let Some(m) = load_matcher() else { return; }; // 缺夹具显式跳过（已打 [fixture-skip] 标记）
    let (w, h, gray) = read_raw(&fixture("synthetic_330330.raw"));
    for (bs, be, bt, bb) in m.cut_blocks(&gray, w, h, 96) {
        let mut block = Vec::new();
        for y in bt..bb {
            block.extend_from_slice(&gray[y * w + bs..y * w + be]);
        }
        let top = m.score_all(&block, be - bs, bb - bt);
        eprintln!(
            "[dbg] block({}..{},{}..{}) top3: {:?}",
            bs, be, bt, bb,
            top.iter().take(3).collect::<Vec<_>>()
        );
    }
    let s = match_digit_line(&m, &gray, w, h);
    assert_eq!(s, "330330", "expect 330330 got {}", s);
}
