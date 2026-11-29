use battle_ai::image_recognition::scene_detector::{SceneDetector, SceneType};
use battle_ai::image_recognition::recognition_pipeline::RecognitionPipeline;
use std::collections::HashMap;

#[test]
fn test_detect_starter_select() {
    let detector = SceneDetector;
    assert_eq!(detector.detect("确认首发", 1080, 1920, false), SceneType::StarterSelect);
}

#[test]
fn test_detect_battle_4skills_by_default() {
    let detector = SceneDetector;
    assert_eq!(detector.detect("60级 聚能 10/10", 1080, 1920, false), SceneType::Battle4Skills);
}

#[test]
fn test_detect_battle_7skills_via_region() {
    let detector = SceneDetector;
    let mut regions = HashMap::new();
    regions.insert("skill_5_name", "魔法增效");
    assert_eq!(
        detector.detect_with_regions("60级", &regions, 1080, 1920, false),
        SceneType::Battle7Skills
    );
}

#[test]
fn test_starter_takes_priority_over_battle() {
    let detector = SceneDetector;
    // 同时包含"确认首发"和"60级"时优先判定首发
    assert_eq!(detector.detect("确认首发 60级", 1080, 1920, false), SceneType::StarterSelect);
}

#[test]
fn test_detect_unknown() {
    let detector = SceneDetector;
    assert_eq!(detector.detect("", 1080, 1920, false), SceneType::Unknown);
}

/// 结算判定（2026-09-18 用户裁定，单条件）：唯一判据 = `battle_result_aux_1_icon`
/// 感叹号图标标记非空，且处于对局上下文中。
#[test]
fn test_detect_battle_result_via_aux1_icon_in_battle() {
    let detector = SceneDetector;
    let mut regions = HashMap::new();
    regions.insert("battle_result_aux_1_icon", "!");
    assert_eq!(
        detector.detect_with_regions("", &regions, 1080, 1920, true),
        SceneType::BattleResult
    );
}

/// aux_2「我方战况」标题有时游戏并不显示，不得作为判据：仅有标题与玩家名而无图标 → 不判结算。
#[test]
fn test_detect_battle_result_aux2_title_and_winner_no_longer_trigger() {
    let detector = SceneDetector;
    let mut regions = HashMap::new();
    regions.insert("battle_result_aux_2", "我方战况");
    regions.insert("winner_player_name", "无敌战神DQ");
    assert_eq!(
        detector.detect_with_regions("", &regions, 1080, 1920, true),
        SceneType::Unknown
    );
}

/// 门禁回归：非对局上下文（IDLE / 已结束）不采信图标信号，防「残留图标 + 60级漏检」误判锁死链路。
#[test]
fn test_battle_result_aux1_icon_ignored_outside_battle() {
    let detector = SceneDetector;
    let mut regions = HashMap::new();
    regions.insert("battle_result_aux_1_icon", "!");
    assert_eq!(
        detector.detect_with_regions("", &regions, 1080, 1920, false),
        SceneType::Unknown
    );
}

/// 对战关键字优先级高于结算：同时出现「60级」与图标时仍判对战（防结算误判抢跑）。
#[test]
fn test_detect_battle_keyword_takes_priority_over_result() {
    let detector = SceneDetector;
    let mut regions = HashMap::new();
    regions.insert("battle_result_aux_1_icon", "!");
    assert_eq!(
        detector.detect_with_regions("60级", &regions, 1080, 1920, true),
        SceneType::Battle4Skills
    );
}

#[test]
fn test_load_templates_from_files() {
    let manifest_dir = env!("CARGO_MANIFEST_DIR");
    let index_path = format!("{}/../../assets/data/head_template_index.json", manifest_dir);
    let bin_path = format!("{}/../../assets/data/head_templates.bin", manifest_dir);

    let mut pipeline = RecognitionPipeline::new();
    let count = pipeline.load_templates_from_files(&index_path, &bin_path)
        .expect("应成功加载模板");

    assert_eq!(count, 1053, "应加载 1053 个模板");
    assert!(!pipeline.same_source_templates.is_empty());
    assert_eq!(pipeline.same_source_templates[0].pet_name, "上岸蛙");
    assert_eq!(pipeline.same_source_templates[0].gray_data.len(), 2304); // 48x48
}

#[test]
fn test_template_phash_consistency() {
    let manifest_dir = env!("CARGO_MANIFEST_DIR");
    let index_path = format!("{}/../../assets/data/head_template_index.json", manifest_dir);
    let bin_path = format!("{}/../../assets/data/head_templates.bin", manifest_dir);

    let mut pipeline = RecognitionPipeline::new();
    pipeline.load_templates_from_files(&index_path, &bin_path).unwrap();

    // 验证前 10 个模板的 pHash 与灰度数据一致
    for i in 0..10.min(pipeline.same_source_templates.len()) {
        let tmpl = &pipeline.same_source_templates[i];
        let computed = battle_ai::image_recognition::phash_matcher::compute_phash_from_gray(
            &tmpl.gray_data, 48, 48
        );
        let distance = battle_ai::image_recognition::phash_matcher::hamming_distance(
            computed, tmpl.phash
        );
        assert!(distance <= 5, "模板 {} pHash 不一致，距离={}", tmpl.pet_name, distance);
    }
}
