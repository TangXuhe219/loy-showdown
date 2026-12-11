//! 跨解析器等价闸：`gamescript_authored_v1.json` 的两条反序列化路径必须逐字段一致。
//!
//! ## 当前实际实现效果
//! - **背景**：批3 并行交付形成了两套 authored 反序列化——
//!   [`battle_ai::perception::intent::skeleton`]（信念侧种子投影用，untagged ref 枚举）
//!   与 [`battle_ai::gamescript_agent`]（执行器用，tagged 动作枚举，契约 §1 switch_in
//!   无 ref）。V1 以本测试钉死二者行为等价（真实库文件双解析逐字段比对），任何
//!   schema 演进漏改一边即在此红灯；**后续可合并为单解析器**（登记于交付说明，
//!   合并前本闸是 L1-016「单一实现」的机械替身）。
//! - 比对面：顶层 id/name/provenance/vocab_version/fingerprint + 逐步
//!   goal/member/actions（动作 canonical 形态：`skill:<id>` / `item:<名>` /
//!   `switch_in`）。
//! - 消费真实资产文件（词表/库/authored 单源；生成物禁手改）。

use battle_ai::gamescript_agent::{load_authored_skeleton, AuthoredAction};
use battle_ai::perception::intent::{AuthoredSkeleton, StepActionRef};
use std::path::Path;

const AUTHORED_PATH: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../assets/seed_data/gamescript_authored_v1.json"
);

// 标准缺夹具跳过接线（单源 tools/test_support，禁复制）。
#[cfg(test)]
#[path = "../../../tools/test_support/fixture_gate.rs"]
mod fixture_gate;

fn canonical_from_seed_action(
    kind: &str,
    action_ref: &Option<StepActionRef>,
) -> Result<String, String> {
    match (kind, action_ref) {
        ("skill", Some(StepActionRef::Skill(id))) => Ok(format!("skill:{id}")),
        ("item", Some(StepActionRef::Item(name))) => Ok(format!("item:{name}")),
        ("switch_in", None) => Ok("switch_in".to_string()),
        _ => Err(format!("种子侧动作形态不符契约: kind={kind}, ref={action_ref:?}")),
    }
}

fn canonical_from_agent_action(a: &AuthoredAction) -> String {
    match a {
        AuthoredAction::Skill { skill_ref } => format!("skill:{skill_ref}"),
        AuthoredAction::Item { item } => format!("item:{item}"),
        AuthoredAction::SwitchIn => "switch_in".to_string(),
    }
}

fn canonical_from_seed_member(m: &Option<battle_ai::perception::intent::StepMember>) -> String {
    m.as_ref()
        .map(|x| format!("{}:{}", x.family_id, x.form_id))
        .unwrap_or_else(|| "<无>".to_string())
}

fn canonical_from_agent_member(m: &Option<battle_ai::gamescript_agent::AuthoredMember>) -> String {
    m.as_ref()
        .map(|x| format!("{}:{}", x.family_id, x.form_id))
        .unwrap_or_else(|| "<无>".to_string())
}

#[test]
fn dual_parsers_agree_on_real_authored_file() {
    // 标准缺夹具跳过（公开树剥除口径；私有树该文件恒在——本闸防双解析器漂移）。
    let Some(raw) = fixture_gate::read_text_or_skip(Path::new(AUTHORED_PATH)) else {
        return;
    };
    #[derive(serde::Deserialize)]
    struct SeedFile {
        skeletons: Vec<AuthoredSkeleton>,
    }
    let seed_file: SeedFile =
        serde_json::from_str(&raw).expect("种子侧（skeleton.rs）解析应成功");
    assert!(!seed_file.skeletons.is_empty(), "库不应为空");

    let agent_path = Path::new(AUTHORED_PATH);
    for seed_entry in &seed_file.skeletons {
        let agent_entry = load_authored_skeleton(agent_path, &seed_entry.id)
            .unwrap_or_else(|e| panic!("执行器侧（gamescript_agent.rs）解析 {} 失败: {e}", seed_entry.id));
        assert_eq!(seed_entry.id, agent_entry.id);
        assert_eq!(seed_entry.name, agent_entry.name, "name 不一致（{}）", seed_entry.id);
        assert_eq!(
            seed_entry.provenance, agent_entry.provenance,
            "provenance 不一致（{}）",
            seed_entry.id
        );
        assert_eq!(
            seed_entry.vocab_version, agent_entry.vocab_version,
            "vocab_version 不一致（{}）",
            seed_entry.id
        );
        {
            let mut a = seed_entry.fingerprint.clone();
            let mut b = agent_entry.fingerprint.clone();
            a.sort();
            b.sort();
            assert_eq!(a, b, "fingerprint 不一致（{}）", seed_entry.id);
        }
        assert_eq!(
            seed_entry.steps.len(),
            agent_entry.steps.len(),
            "步数不一致（{}）",
            seed_entry.id
        );
        for (i, (ss, ast)) in seed_entry.steps.iter().zip(agent_entry.steps.iter()).enumerate() {
            assert_eq!(ss.goal, ast.goal, "第 {i} 步 goal 不一致（{}）", seed_entry.id);
            assert_eq!(
                canonical_from_seed_member(&ss.member),
                canonical_from_agent_member(&ast.member),
                "第 {i} 步 member 不一致（{}）",
                seed_entry.id
            );
            assert_eq!(
                ss.actions.len(),
                ast.actions.len(),
                "第 {i} 步动作数不一致（{}）",
                seed_entry.id
            );
            for (j, (sa, aa)) in ss.actions.iter().zip(ast.actions.iter()).enumerate() {
                let expect = canonical_from_seed_action(&sa.kind, &sa.action_ref)
                    .unwrap_or_else(|e| panic!("第 {i} 步第 {j} 动作: {e}"));
                assert_eq!(
                    expect,
                    canonical_from_agent_action(aa),
                    "第 {i} 步第 {j} 动作 canonical 不一致（{}）",
                    seed_entry.id
                );
            }
        }
    }
}
