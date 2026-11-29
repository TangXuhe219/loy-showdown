//! 共享 fixtures 对拍测试（Rust 侧，ADR-191 Phase 1）。
//!
//! 与 TS 侧 `desktop/web/packages/web-app/tests/content-render-parity.test.ts`
//! 消费同一份 `fixtures/cases.json`（双端共享真相源）：
//! - `delta_cases` → [delta_to_html_value]（镜像 TS `deltaToHtml(contentJson)`，
//!   content 为对象/数组/字符串均对应同一入参面）；
//! - `plain_text_cases` → [delta_to_plain_text]（content 为字符串，字符串入参先解析）；
//! - `article_cases` → [render_article_html]（content 列原文字符串，
//!   TS 侧以「detect + deltaToHtml / pre-wrap」参考语义对拍）。

use content_render::{delta_to_html_value, delta_to_plain_text, render_article_html};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Cases {
    #[serde(default)]
    delta_cases: Vec<DeltaCase>,
    #[serde(default)]
    plain_text_cases: Vec<PlainCase>,
    #[serde(default)]
    article_cases: Vec<DeltaCase>,
}

#[derive(Deserialize)]
struct DeltaCase {
    name: String,
    /// 已解码 JSON 值（对象/数组/字符串），与 TS deltaToHtml(content: unknown) 同入参面。
    content: Value,
    expected_html: String,
}

#[derive(Deserialize)]
struct PlainCase {
    name: String,
    /// 字符串形态（content 列原文），delta_to_plain_text 与 TS deltaToPlainText 均先 JSON.parse。
    content: Value,
    expected: String,
}

fn load_cases() -> Cases {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/cases.json");
    let raw = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("读取共享 fixtures 失败 {path:?}: {e}"));
    serde_json::from_str(&raw).expect("fixtures JSON 解析失败")
}

#[test]
fn delta_cases_parity() {
    let cases = load_cases();
    assert!(
        cases.delta_cases.len() >= 20,
        "共享 fixtures 数量异常（疑似文件被截断）"
    );
    for case in &cases.delta_cases {
        let actual = delta_to_html_value(&case.content);
        assert_eq!(
            actual, case.expected_html,
            "delta_cases[{}] 与 TS 镜像语义不一致",
            case.name
        );
    }
}

#[test]
fn plain_text_cases_parity() {
    let cases = load_cases();
    for case in &cases.plain_text_cases {
        let content = case
            .content
            .as_str()
            .unwrap_or_else(|| panic!("plain_text_cases[{}] content 必须为字符串", case.name));
        let actual = delta_to_plain_text(content);
        assert_eq!(
            actual, case.expected,
            "plain_text_cases[{}] 与 TS 镜像语义不一致",
            case.name
        );
    }
}

#[test]
fn article_cases_render_article_html() {
    let cases = load_cases();
    for case in &cases.article_cases {
        let content = case
            .content
            .as_str()
            .unwrap_or_else(|| panic!("article_cases[{}] content 必须为字符串", case.name));
        let actual = render_article_html(content);
        assert_eq!(
            actual, case.expected_html,
            "article_cases[{}] 不符合 SSR 渲染契约",
            case.name
        );
    }
}
