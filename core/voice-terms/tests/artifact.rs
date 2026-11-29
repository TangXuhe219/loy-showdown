//! 产物完整性测试：已入库的术语表必须能加载、契约版本正确、规模在预期量级。
//!
//! 目的不是「测生成器逻辑」（单测在 `src/tests.rs`），而是**防止把空表/半截表提交进库**：
//! 术语表是运行期唯一数据源，空表会让所有端静默产出空词表（L1-019 禁止静默降级）。
//! 若数据包结构变化导致条数掉出区间，本测试先红——此时应重跑 `voice_terms_gen` 并核对
//! `--verbose` 的过滤计账，而不是放宽阈值。

use std::path::PathBuf;

use voice_terms::glossary::VOICE_TERMS_SCHEMA;
use voice_terms::Glossary;

fn artifact_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("data/voice_terms.json")
}

#[test]
fn committed_artifact_is_loadable_and_sane() {
    let path = artifact_path();
    let raw = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("读取 {} 失败: {e}（先跑 voice_terms_gen）", path.display()));
    let glossary = Glossary::from_json(&raw).expect("术语表 JSON 解析失败");

    assert_eq!(glossary.schema, VOICE_TERMS_SCHEMA, "契约版本不符");

    // 量级保护（数据包 2.0.64 实测 1652 条）：掉到 1000 以下说明生成器或数据源出了问题
    assert!(
        glossary.len() >= 1000,
        "术语表规模异常偏小：{} 条（数据包是否换结构/过滤是否过严？）",
        glossary.len()
    );

    // 四类都必须有：任何一类归零都说明该类抽取路径断了
    for kind in ["pet", "skill", "trait", "mechanic"] {
        let n = glossary.source.counts.get(kind).copied().unwrap_or(0);
        assert!(n > 0, "类别 {kind} 归零，抽取路径可能断了");
    }

    // 关键专名必须在表内（用户实际口述里出现过的词）
    for term in ["迪莫", "恶魔狼", "星陨印记"] {
        assert!(
            glossary.get(term).is_some(),
            "术语表缺少关键专名 {term}"
        );
    }

    // 不得含纯英文标识（生成期应已过滤）
    assert!(
        glossary
            .terms
            .iter()
            .all(|t| t.text.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c))),
        "术语表混入了非中文条目"
    );
}
