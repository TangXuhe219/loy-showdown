//! 单测：契约往返、确定性、预算硬闸、优先级次序。

use crate::glossary::{Glossary, GlossarySource, TermKind, VoiceTerm};
use crate::select::{
    build_prompt, render_prompt, split_terms, ContextRole, PromptContext, PromptStyle,
};
use crate::token::{
    estimate_prompt_tokens, estimate_text_tokens, DEFAULT_PROMPT_MAX_TOKENS,
    WHISPER_PROMPT_TOKEN_LIMIT,
};

fn glossary_with(terms: Vec<VoiceTerm>) -> Glossary {
    Glossary::new(GlossarySource::default(), terms)
}

fn demo_glossary() -> Glossary {
    glossary_with(vec![
        VoiceTerm::new("迪莫", TermKind::Pet, 600),
        VoiceTerm::new("恶魔狼", TermKind::Pet, 600),
        VoiceTerm::new("圣草迪莫", TermKind::Pet, 520),
        VoiceTerm::new("不给力增", TermKind::Skill, 400),
        VoiceTerm::new("背袭", TermKind::Skill, 400),
        VoiceTerm::new("星陨印记", TermKind::Mechanic, 520),
        VoiceTerm::new("印记", TermKind::Mechanic, 400),
        VoiceTerm::new("幻系", TermKind::Mechanic, 480),
        VoiceTerm::new("聚能", TermKind::Mechanic, 460),
        VoiceTerm::new("最好的伙伴", TermKind::Trait, 360),
    ])
}

#[test]
fn glossary_dedupes_by_text_keeping_highest_weight() {
    let g = glossary_with(vec![
        VoiceTerm::new("防御", TermKind::Skill, 300),
        VoiceTerm::new("防御", TermKind::Mechanic, 500),
        VoiceTerm::new("迪莫", TermKind::Pet, 600),
    ]);
    assert_eq!(g.len(), 2);
    let def = g.get("防御").expect("防御 去重后仍在");
    assert_eq!(def.kind, TermKind::Mechanic, "权重高的类别胜出");
    assert_eq!(g.source.counts.get("mechanic"), Some(&1));
    assert_eq!(g.source.counts.get("pet"), Some(&1));
}

#[test]
fn canonical_falls_back_to_text_when_empty() {
    let t = VoiceTerm {
        text: "火狗".into(),
        canonical: String::new(),
        kind: TermKind::Pet,
        weight: 1,
    };
    assert_eq!(t.canonical_or_text(), "火狗");
}

#[test]
fn json_roundtrip_is_stable() {
    let g = demo_glossary();
    let json = g.to_json_pretty().expect("序列化");
    let back = Glossary::from_json(&json).expect("反序列化");
    assert_eq!(g, back);
    assert_eq!(back.schema, crate::glossary::VOICE_TERMS_SCHEMA);
}

#[test]
fn empty_context_falls_back_to_mechanics_not_pets() {
    let g = demo_glossary();
    let sel = build_prompt(&g, &PromptContext::default());
    // 兜底只灌机制词 / 技能 / 特性，精灵名不参与全库兜底
    assert!(sel.terms.iter().all(|t| t.kind != TermKind::Pet));
    assert!(sel.terms.iter().any(|t| t.text == "星陨印记"));
}

#[test]
fn context_priority_orders_battle_pets_above_fallback() {
    let g = demo_glossary();
    let ctx = PromptContext {
        active_pets: vec!["恶魔狼".into()],
        my_pets: vec!["迪莫".into()],
        ..Default::default()
    };
    let sel = build_prompt(&g, &ctx);
    let texts = sel.texts();
    assert_eq!(texts[0], "恶魔狼", "在场精灵排第一");
    assert!(texts.contains(&"迪莫"), "我方队内进 prompt");
    let roles: Vec<ContextRole> = sel.terms.iter().map(|t| t.role).collect();
    assert_eq!(roles[0], ContextRole::ActivePet);
}

#[test]
fn focus_and_extra_beat_pets() {
    let g = demo_glossary();
    let ctx = PromptContext {
        active_pets: vec!["恶魔狼".into()],
        focus_terms: vec!["星陨印记".into()],
        extra_terms: vec!["大象".into()],
        ..Default::default()
    };
    let sel = build_prompt(&g, &ctx);
    assert_eq!(sel.texts()[0], "星陨印记", "焦点机制词优先于在场精灵");
    let extra = sel
        .terms
        .iter()
        .find(|t| t.text == "大象")
        .expect("未收录的俗称也要入选");
    assert!(!extra.in_glossary, "术语表里没有的词要标记 in_glossary=false");
    assert_eq!(extra.canonical, "大象");
}

#[test]
fn unknown_context_term_kept_and_marked() {
    let g = demo_glossary();
    let ctx = PromptContext {
        my_pets: vec!["某种没收录的俗称".into()],
        ..Default::default()
    };
    let sel = build_prompt(&g, &ctx);
    let t = sel.terms.iter().find(|t| t.text == "某种没收录的俗称").unwrap();
    assert!(!t.in_glossary);
    assert_eq!(t.role, ContextRole::MyPet);
}

#[test]
fn duplicate_text_across_roles_kept_once_with_highest_role() {
    let g = demo_glossary();
    let ctx = PromptContext {
        my_pets: vec!["迪莫".into()],
        revealed_skills: vec!["迪莫".into()], // 同一写法出现在两个通道
        ..Default::default()
    };
    let sel = build_prompt(&g, &ctx);
    let hits = sel.terms.iter().filter(|t| t.text == "迪莫").count();
    assert_eq!(hits, 1, "同一写法只能出现一次");
    let t = sel.terms.iter().find(|t| t.text == "迪莫").unwrap();
    assert_eq!(t.role, ContextRole::MyPet, "保留优先级更高的角色");
}

#[test]
fn budget_is_hard_gate_and_dropped_is_reported() {
    let g = demo_glossary();
    let ctx = PromptContext {
        max_tokens: 24, // 极小预算：只能进一两个词
        my_pets: vec!["迪莫".into(), "恶魔狼".into(), "圣草迪莫".into()],
        focus_terms: vec!["星陨印记".into(), "印记".into(), "幻系".into()],
        ..Default::default()
    };
    let sel = build_prompt(&g, &ctx);
    assert!(sel.est_tokens <= 24, "估算必须守住预算：{}", sel.est_tokens);
    assert!(sel.dropped > 0, "落选条数必须如实上报");
    assert!(sel.prompt.is_some());
}

#[test]
fn max_tokens_is_clamped_to_whisper_limit() {
    let g = demo_glossary();
    let ctx = PromptContext {
        max_tokens: 9999,
        ..Default::default()
    };
    let sel = build_prompt(&g, &ctx);
    assert_eq!(sel.max_tokens, WHISPER_PROMPT_TOKEN_LIMIT);
}

#[test]
fn default_budget_leaves_headroom_under_hard_limit() {
    assert!(DEFAULT_PROMPT_MAX_TOKENS < WHISPER_PROMPT_TOKEN_LIMIT);
}

#[test]
fn prompt_render_shape_is_verified_form() {
    // 热词形态（默认）：空格连接，无引导语、无句号——实测 39 字即达 5/6 命中
    assert_eq!(render_prompt(&["迪莫", "幻系"]), "迪莫 幻系");
    assert_eq!(render_prompt(&[]), "");
    // 散文形态：必须带引导语（裸顿号长串会触发幻觉，见 ADR-297 §10）
    assert_eq!(
        PromptStyle::Prose.render(&["迪莫", "幻系"]).unwrap(),
        "口述中可能出现的游戏术语：迪莫、幻系。"
    );
    assert!(PromptStyle::Prose.render(&[]).is_none());
}

#[test]
fn default_style_is_hotwords() {
    assert_eq!(PromptStyle::default(), PromptStyle::Hotwords);
    let g = demo_glossary();
    let sel = build_prompt(&g, &PromptContext::default());
    assert_eq!(sel.style, PromptStyle::Hotwords);
    let prompt = sel.prompt.unwrap();
    assert!(!prompt.contains('、'), "热词形态不用顿号连接");
}

#[test]
fn prose_style_enforces_char_cap() {
    let g = demo_glossary();
    let ctx = PromptContext {
        style: PromptStyle::Prose,
        my_pets: vec!["迪莫".into(), "恶魔狼".into(), "圣草迪莫".into()],
        focus_terms: vec!["星陨印记".into(), "印记".into(), "幻系".into()],
        ..Default::default()
    };
    let sel = build_prompt(&g, &ctx);
    let prompt = sel.prompt.expect("散文形态仍有输出");
    assert!(prompt.starts_with(PromptStyle::PROSE_LEAD));
    assert!(
        prompt.chars().count() <= PromptStyle::PROSE_CHAR_CAP,
        "散文形态必须守住字符上限：{} 字",
        prompt.chars().count()
    );
}

#[test]
fn hotwords_style_is_not_char_capped() {
    // 热词通道无字符悬崖（101 字实测正常），预算只由 token 决定
    let g = demo_glossary();
    let ctx = PromptContext {
        style: PromptStyle::Hotwords,
        my_pets: vec!["迪莫".into(), "恶魔狼".into()],
        ..Default::default()
    };
    let sel = build_prompt(&g, &ctx);
    assert!(sel.prompt.as_deref().unwrap().chars().count() > 0);
    assert_eq!(PromptStyle::Hotwords.char_cap(), None);
    assert_eq!(
        PromptStyle::Prose.char_cap(),
        Some(PromptStyle::PROSE_CHAR_CAP)
    );
}

#[test]
fn empty_glossary_and_context_yields_no_prompt() {
    let g = glossary_with(vec![]);
    let sel = build_prompt(&g, &PromptContext::default());
    assert!(sel.prompt.is_none());
    assert_eq!(sel.est_tokens, 0);
}

#[test]
fn determinism_same_input_same_output() {
    let g = demo_glossary();
    let ctx = PromptContext {
        active_pets: vec!["迪莫".into()],
        my_pets: vec!["恶魔狼".into()],
        focus_terms: vec!["幻系".into()],
        ..Default::default()
    };
    let a = build_prompt(&g, &ctx);
    let b = build_prompt(&g, &ctx);
    assert_eq!(a.prompt, b.prompt);
    assert_eq!(a.texts(), b.texts());
}

#[test]
fn token_estimate_grows_with_chars() {
    assert!(estimate_text_tokens("") > 0);
    assert!(estimate_text_tokens("迪莫") < estimate_text_tokens("迪莫、恶魔狼"));
    assert!(estimate_prompt_tokens::<String>(&[]) == 0);
}

#[test]
fn split_terms_accepts_mixed_separators() {
    assert_eq!(
        split_terms("迪莫，恶魔狼、幻系;聚能\n印记"),
        vec!["迪莫", "恶魔狼", "幻系", "聚能", "印记"]
    );
    assert!(split_terms("  ,， ").is_empty());
}
