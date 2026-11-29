//! 悬浮助手 · 军师动作合法性校验（M0 · 0-2 ⑤，Rust 侧「引擎合法性」断言）
//!
//! 用途
//! ----
//! 为 M0 三指标之一的 `advisor_action_validity` 提供**引擎侧真值**：
//! 用公开的 [`LegalActionGenerator::generate_actions`] 生成某方「合法动作集合」，
//! 再对一组**构造的正负样本**逐个判定成员关系（`action ∈ legal_set`），
//! 产出 `<LOY_ADVISOR_OUT>/advisor_validity.ndjson`（逐 case 记录 + summary），
//! 由 `tools/advisor_validity.py` 读取并算出 `advisor_action_validity = 合法判对数 / 总样本数`。
//!
//! 为什么在这里而不是 Python 侧
//! ----------------------------
//! 「什么动作合法」的**唯一真相源**是 Rust Core 引擎（L1-003 业务下沉 / L1-018 规则单一真相源）；
//! Python 侧只做编排与指标算术，**不复制**任何合法性判定逻辑。
//!
//! 调用契约
//! --------
//!   cwd      = <repo>/core
//!   命令      = cargo test -p battle-core --test advisor_validity --offline -- --nocapture
//!   环境变量  = LOY_ADVISOR_OUT（可选：产物输出目录；未设置则只跑断言、不落盘）
//!   产出      = <LOY_ADVISOR_OUT>/advisor_validity.ndjson
//!
//! 当前实际实现效果（务必按此理解，勿过度解读）
//! ------------------------------------------
//! * **断言始终执行**（样本在测试内用公开构造器构造，自包含）⇒ 裸跑
//!   `cargo test -p battle-core` 即为真校验、全绿；`LOY_ADVISOR_OUT` 只影响「是否落盘产物」，
//!   不影响断言（不构成「未设环境变量即空转」的假绿）。
//! * 校验对象是**结构化 [`BattleAction`]**，与 `core/ffi/src/lib.rs::battle_action_to_json`
//!   的 `{"type": "use_skill" | "switch_pet" | "resonance_only"}` 同名同义（L1-012）。
//!   军师对外输出的是**展示名** `String`（`ActionRecommendationOut.best_action`，如
//!   `"换人→XX"` / 技能名），展示名 → 结构化的**反解析**是 M1+ 的显式标注项，
//!   本阶段**不做字符串反解析**（防猜测，L1-019）。
//! * 样本为 **28 条构造状态**（正样本 = 引擎确实判合法；负样本 = 引擎确实判非法），
//!   覆盖 `generate_actions` 的全部短路与闸门分支（胜者已定 / skip_to_end / 生命格耗尽 /
//!   当前精灵阵亡 / 蓄力锁定 / 技能冷却 / 能量不足 / 共鸣次数与冷却 / 换自己 / 换阵亡 / 换占位槽）。
//! * `LOY_ADVISOR_OUT` 已设置时**必须**能落盘，写失败即 panic（L1-019 不静默降级）。
//!
//! 已知限制（显式标注，L2-014）
//! --------------------------
//! * 本产物**不具统计意义**：样本是构造状态，**不来自真实对局、也不来自 MCTS 军师输出**。
//!   M0 只证明「校验器可用 + 引擎合法集语义可断言」；接真实军师推荐输出推迟到 M2
//!   （军师浮窗融合）。
//! * 只校验「动作是否落在合法集内」，**不**校验军师是否给出最优 / 合理动作——
//!   策略质量 ≠ 合法性，后者是 M5（军师进化）的评测对象。
//! * 仅校验 side 0（`generate_actions` 对两侧同函数、无独立分支，side 1 对称，不重复覆盖）。
//! * 越界 `skill_index` 不入合法集即判非法（「成员关系」语义），引擎**不**对该入参 panic。
//!
//! ✅ 符合 L1-003（业务下沉 Rust Core）、L1-012（契约同名同义）、L1-015（离线批量）、
//!    L1-018（合法性规则单一真相源 = 引擎 LegalActionGenerator）、L2-004（可脱离平台单测）、
//!    L2-014（已知限制显式标注）、L1-019（缺口不静默）

use std::env;
use std::fs;
use std::path::{Path, PathBuf};

use battle_core::{
    BattleAction, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState, BattleTeamSpec,
    LegalActionGenerator, PetBattleState,
};

/// 与 `tools/advisor_validity.py` 保持一致的产物 schema 版本。
///
/// 镜像 `tools/protocol/ndjson_schema.py::ADVISOR_VALIDITY_SCHEMA_VERSION`（跨语言无法直接 import，
/// 改此处须同步改 schema 常量；契约门禁在 Python 侧 `tools/advisor_validity.py` 的校验）。
const SCHEMA_VERSION: i32 = 1;

/// 产物文件名：镜像 `tools/protocol/ndjson_schema.py::ADVISOR_VALIDITY_ARTIFACT_FILE`。
const ARTIFACT_FILE: &str = "advisor_validity.ndjson";

/// 结构化动作类型名：与 `core/ffi/src/lib.rs::battle_action_to_json` 的 `{"type": ...}` 同名同义（L1-012）。
///
/// 此处**有意镜像**这三个字面量：crate 依赖方向是 `ffi → battle-core`，`battle-core`
/// 无法反向 import FFI 助手；镜像值仅用于产物分组统计，**不**作跨语言契约门禁
/// （契约门禁在 FFI / WASM 侧契约测试中）。
const ACTION_TYPE_USE_SKILL: &str = "use_skill";
const ACTION_TYPE_SWITCH_PET: &str = "switch_pet";
const ACTION_TYPE_RESONANCE_ONLY: &str = "resonance_only";
/// 等待（眩晕时的空动作，`{"type":"wait"}`）。
const ACTION_TYPE_WAIT: &str = "wait";

/// 共鸣魔法取值：愿力强化（`resonance_max_uses` 归一为 `willpower_enhance`，每场 2 次）
/// ⇒ 使 `BattleSide::new` 初始化出 `resonance_uses_left > 0`、`resonance_cooldown == 0`。
const RESONANCE_WILLPOWER: &str = "愿力强化";

/// 「聚能」技能名：引擎将其视为 0 费状态技能，在**蓄力锁定**与**能量不足**时始终可用
/// （名称硬编码判定，见 `legal_action_generator.rs`）。
const SKILL_NAME_JU_NENG: &str = "聚能";

// ── 构造助手（全部走公开 API，不触碰 `#[cfg(test)] pub(crate)` 的 test_helpers）──

/// 构造一个技能规格（属性 / 先手等取默认值，保证结果可预期）。
fn skill(name: &str, category: &str, energy_cost: i32) -> BattleSkillSpec {
    BattleSkillSpec {
        id: format!("advisor_skill_{name}"),
        name: name.to_string(),
        power: 40,
        r#type: "normal".to_string(),
        category: category.to_string(),
        energy_cost,
        ..Default::default()
    }
}

/// 构造一只精灵的静态规格。
fn pet_spec(idx: i32, role: &str, skills: Vec<BattleSkillSpec>) -> BattlePetSpec {
    BattlePetSpec {
        id: format!("advisor_pet_{idx}_{role}"),
        name: format!("军师精灵{idx}"),
        types: vec!["normal".to_string()],
        skills,
        ..Default::default()
    }
}

/// 构造我方首发精灵的技能组（索引固定，供样本按位引用）：
/// 0 = 技能甲（物理，2 费）/ 1 = 技能乙（魔法，5 费）/ 2 = 聚能（0 费状态技）。
fn my_lead_skills() -> Vec<BattleSkillSpec> {
    vec![
        skill("技能甲", "physical", 2),
        skill("技能乙", "magical", 5),
        skill(SKILL_NAME_JU_NENG, "status", 0),
    ]
}

/// 构造我方两只精灵的规格（0 = 首发，1 = 存活替补）。
fn my_specs() -> Vec<BattlePetSpec> {
    vec![
        pet_spec(0, "lead", my_lead_skills()),
        pet_spec(1, "backup", vec![skill("替补技能", "physical", 2)]),
    ]
}

/// 由规格构造一方（`lives` 默认 4、`current_idx` 默认 0，由公开构造器保证）。
fn build_side(
    idx: i32,
    specs: Vec<BattlePetSpec>,
    resonance_magic: Option<&str>,
    energy: i32,
) -> BattleSide {
    let team_spec = BattleTeamSpec {
        player_id: format!("advisor_player_{idx}"),
        player_name: format!("军师方{idx}"),
        pets: specs.clone(),
        resonance_magic: resonance_magic.map(|s| s.to_string()),
    };
    let pets = specs
        .into_iter()
        .enumerate()
        .map(|(slot, spec)| PetBattleState::new(spec, idx * 10 + slot as i32, 100, energy, 10))
        .collect();
    BattleSide::new(team_spec, pets)
}

/// 构造一局「我方（2 只）+ 敌方（1 只）」的构造战斗状态。
fn base_state(resonance_magic: Option<&str>, energy: i32) -> BattleState {
    let enemy = build_side(1, vec![pet_spec(1, "enemy", vec![skill("敌方技能", "physical", 2)])], None, 10);
    BattleState::new(vec![build_side(0, my_specs(), resonance_magic, energy), enemy])
}

// ── 动作构造（结构化 BattleAction 层）────────────────────────

fn use_skill(skill_index: usize, use_resonance: bool) -> BattleAction {
    BattleAction::UseSkill {
        skill_index,
        use_resonance,
        skill_choice: None,
    }
}

fn switch_pet(pet_index: usize, use_resonance: bool) -> BattleAction {
    BattleAction::SwitchPet {
        pet_index,
        use_resonance,
    }
}

/// 结构化动作类型名（用于产物分组统计）。
fn action_type(action: &BattleAction) -> &'static str {
    match action {
        BattleAction::UseSkill { .. } => ACTION_TYPE_USE_SKILL,
        BattleAction::SwitchPet { .. } => ACTION_TYPE_SWITCH_PET,
        BattleAction::ResonanceOnly => ACTION_TYPE_RESONANCE_ONLY,
        BattleAction::Wait => ACTION_TYPE_WAIT,
    }
}

// ── 样本与结果 ───────────────────────────────────────────────

/// 一条样本：在某构造状态下，某动作「引擎是否应判合法」。
struct Case {
    id: &'static str,
    group: &'static str,
    note: &'static str,
    expected_valid: bool,
    action: BattleAction,
}

/// 一条样本的判定结果。
struct CaseResult {
    id: &'static str,
    group: &'static str,
    note: &'static str,
    expected_valid: bool,
    actual_valid: bool,
    legal_count: usize,
    action_type: &'static str,
}

impl CaseResult {
    fn matched(&self) -> bool {
        self.expected_valid == self.actual_valid
    }
}

/// 对给定状态跑一组样本：合法集只取一次（同状态内 `legal` 唯一），逐样本判成员关系。
fn run_cases(state: &BattleState, cases: &[Case]) -> Vec<CaseResult> {
    let legal = LegalActionGenerator.generate_actions(state, 0);
    cases
        .iter()
        .map(|c| CaseResult {
            id: c.id,
            group: c.group,
            note: c.note,
            expected_valid: c.expected_valid,
            actual_valid: legal.contains(&c.action),
            legal_count: legal.len(),
            action_type: action_type(&c.action),
        })
        .collect()
}

/// 写产物：逐 case 记录 + summary（`validity = matched / total`）。
///
/// 写失败即 panic（L1-019 不静默降级）。
fn write_artifact(out_dir: &Path, results: &[CaseResult]) -> PathBuf {
    fs::create_dir_all(out_dir).expect("创建军师校验产物目录失败");

    let total = results.len();
    let matched = results.iter().filter(|r| r.matched()).count();
    let positive_cases = results.iter().filter(|r| r.expected_valid).count();
    let failed_case_ids: Vec<&str> = results.iter().filter(|r| !r.matched()).map(|r| r.id).collect();

    let mut records: Vec<serde_json::Value> = results
        .iter()
        .map(|r| {
            serde_json::json!({
                "kind": "case",
                "schema_version": SCHEMA_VERSION,
                "case_id": r.id,
                "group": r.group,
                "note": r.note,
                "action_type": r.action_type,
                "expected_valid": r.expected_valid,
                "actual_valid": r.actual_valid,
                "matched": r.matched(),
                "legal_count": r.legal_count,
            })
        })
        .collect();

    records.push(serde_json::json!({
        "kind": "summary",
        "schema_version": SCHEMA_VERSION,
        "total": total,
        "matched": matched,
        "validity": matched as f64 / total as f64,
        "positive_cases": positive_cases,
        "negative_cases": total - positive_cases,
        "failed_case_ids": failed_case_ids,
    }));

    let path = out_dir.join(ARTIFACT_FILE);
    let body = records
        .iter()
        .map(|r| r.to_string())
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&path, format!("{body}\n")).expect("写军师校验产物失败");
    path
}

/// 用引擎合法集校验构造的正负样本；条件满足时落盘产物供 Python 侧算指标。
#[test]
fn advisor_actions_are_validated_against_engine_legal_set() {
    let mut results: Vec<CaseResult> = Vec::new();

    // ── A 组：标准可行动态（带共鸣魔法，能量充足，替补存活）──
    let st_a = base_state(Some(RESONANCE_WILLPOWER), 10);
    results.extend(run_cases(
        &st_a,
        &[
            Case { id: "A1", group: "A", note: "技能甲可用（能量充足）", expected_valid: true, action: use_skill(0, false) },
            Case { id: "A2", group: "A", note: "技能甲共鸣变体可用（共鸣次数与冷却均满足）", expected_valid: true, action: use_skill(0, true) },
            Case { id: "A3", group: "A", note: "换存活替补合法", expected_valid: true, action: switch_pet(1, false) },
            Case { id: "A4", group: "A", note: "换替补的共鸣变体合法", expected_valid: true, action: switch_pet(1, true) },
            Case { id: "A5", group: "A", note: "仅使用共鸣魔法合法", expected_valid: true, action: BattleAction::ResonanceOnly },
            Case { id: "A6", group: "A", note: "技能索引越界不入合法集", expected_valid: false, action: use_skill(99, false) },
            Case { id: "A7", group: "A", note: "不能换自己（pet_index == current_idx）", expected_valid: false, action: switch_pet(0, false) },
        ],
    ));

    // A8/A9：技能冷却（仅改当前精灵冷却表）
    let mut st_a8 = base_state(Some(RESONANCE_WILLPOWER), 10);
    // 冷却键 = 技能名（用户 2026-09-25 裁定：按技能身份而非槽位）
    {
        let name = st_a8.sides[0].current_pet().runtime_skills()[0].name.clone();
        st_a8.sides[0]
            .current_pet_mut()
            .skill_cooldowns
            .insert(name, 2);
    }
    results.extend(run_cases(
        &st_a8,
        &[
            Case { id: "A8", group: "A", note: "冷却中的技能不可选用", expected_valid: false, action: use_skill(0, false) },
            Case { id: "A9", group: "A", note: "对照：同状态下未冷却的技能乙仍合法", expected_valid: true, action: use_skill(1, false) },
        ],
    ));

    // A10：替补阵亡
    let mut st_a10 = base_state(Some(RESONANCE_WILLPOWER), 10);
    st_a10.sides[0].pets[1].current_hp = 0;
    st_a10.sides[0].pets[1].fainted = true;
    results.extend(run_cases(
        &st_a10,
        &[Case { id: "A10", group: "A", note: "阵亡精灵不可换上场", expected_valid: false, action: switch_pet(1, false) }],
    ));

    // A11：替补为未确定占位槽
    let mut st_a11 = base_state(Some(RESONANCE_WILLPOWER), 10);
    st_a11.sides[0].pets[1].is_placeholder = true;
    results.extend(run_cases(
        &st_a11,
        &[Case { id: "A11", group: "A", note: "未确定占位槽不可换上场", expected_valid: false, action: switch_pet(1, false) }],
    ));

    // ── B 组：无共鸣魔法 ──
    let st_b = base_state(None, 10);
    results.extend(run_cases(
        &st_b,
        &[
            Case { id: "B1", group: "B", note: "无共鸣魔法时「仅共鸣」非法", expected_valid: false, action: BattleAction::ResonanceOnly },
            Case { id: "B2", group: "B", note: "无共鸣魔法时技能共鸣变体非法", expected_valid: false, action: use_skill(0, true) },
            Case { id: "B3", group: "B", note: "对照：同状态普通技能仍合法", expected_valid: true, action: use_skill(0, false) },
        ],
    ));

    // ── C 组：能量不足（能量 0）──
    let st_c = base_state(Some(RESONANCE_WILLPOWER), 0);
    results.extend(run_cases(
        &st_c,
        &[
            Case { id: "C1", group: "C", note: "能量 0 时 2 费技能非法", expected_valid: false, action: use_skill(0, false) },
            Case { id: "C2", group: "C", note: "聚能 0 费，能量不足时仍合法", expected_valid: true, action: use_skill(2, false) },
            Case { id: "C3", group: "C", note: "对照：共鸣魔法不受精灵能量限制", expected_valid: true, action: BattleAction::ResonanceOnly },
        ],
    ));

    // ── D 组：蓄力锁定（已蓄力技能索引 = 1）──
    let mut st_d = base_state(Some(RESONANCE_WILLPOWER), 10);
    st_d.sides[0].current_pet_mut().charging_skill_index = Some(1);
    results.extend(run_cases(
        &st_d,
        &[
            Case { id: "D1", group: "D", note: "蓄力中可释放已蓄力技能", expected_valid: true, action: use_skill(1, false) },
            Case { id: "D2", group: "D", note: "蓄力锁定：非蓄力技能（且非聚能）不可选", expected_valid: false, action: use_skill(0, false) },
            Case { id: "D3", group: "D", note: "蓄力锁定期聚能仍可选", expected_valid: true, action: use_skill(2, false) },
        ],
    ));

    // ── E 组：已分胜负 ──
    let mut st_e = base_state(Some(RESONANCE_WILLPOWER), 10);
    st_e.winner = Some(1);
    results.extend(run_cases(
        &st_e,
        &[
            Case { id: "E1", group: "E", note: "已分胜负时使用技能非法", expected_valid: false, action: use_skill(0, false) },
            Case { id: "E2", group: "E", note: "已分胜负时换人非法", expected_valid: false, action: switch_pet(1, false) },
            Case { id: "E3", group: "E", note: "已分胜负时仅共鸣非法", expected_valid: false, action: BattleAction::ResonanceOnly },
        ],
    ));

    // ── F 组：当前出战精灵阵亡 ──
    let mut st_f = base_state(Some(RESONANCE_WILLPOWER), 10);
    st_f.sides[0].current_pet_mut().current_hp = 0;
    st_f.sides[0].current_pet_mut().fainted = true;
    results.extend(run_cases(
        &st_f,
        &[
            Case { id: "F1", group: "F", note: "当前精灵阵亡时使用技能非法", expected_valid: false, action: use_skill(0, false) },
            Case { id: "F2", group: "F", note: "当前精灵阵亡时仅共鸣非法", expected_valid: false, action: BattleAction::ResonanceOnly },
        ],
    ));

    // ── G 组：该方本回合被标记跳过剩余阶段 ──
    let mut st_g = base_state(Some(RESONANCE_WILLPOWER), 10);
    st_g.sides[0].skip_to_end = true;
    results.extend(run_cases(
        &st_g,
        &[
            Case { id: "G1", group: "G", note: "skip_to_end 时使用技能非法", expected_valid: false, action: use_skill(0, false) },
            Case { id: "G2", group: "G", note: "skip_to_end 时换人非法", expected_valid: false, action: switch_pet(1, false) },
        ],
    ));

    // ── H 组：生命格耗尽（该方判负但 winner 尚未落库）──
    let mut st_h = base_state(Some(RESONANCE_WILLPOWER), 10);
    st_h.sides[0].lives = 0;
    results.extend(run_cases(
        &st_h,
        &[Case { id: "H1", group: "H", note: "生命格为 0 时无合法动作", expected_valid: false, action: use_skill(0, false) }],
    ));

    // ── 断言 1：样本必须同时含正负样本（防「全正样本 ⇒ 指标恒 1.0」的退化 fixture）──
    let positive_cases = results.iter().filter(|r| r.expected_valid).count();
    let negative_cases = results.len() - positive_cases;
    assert!(
        positive_cases > 0 && negative_cases > 0,
        "样本必须同时含正/负样本（当前正 {positive_cases} / 负 {negative_cases}）"
    );

    // ── 断言 2：逐样本成员关系必须与引擎判定一致 ──
    let failed: Vec<&CaseResult> = results.iter().filter(|r| !r.matched()).collect();
    for r in &failed {
        eprintln!(
            "[失败] {}（{} 组 · {}）：期望 valid={} 实际 valid={}（合法集大小 {}）",
            r.id, r.group, r.note, r.expected_valid, r.actual_valid, r.legal_count
        );
    }
    assert!(
        failed.is_empty(),
        "引擎合法性校验不符 {} / {} 条",
        failed.len(),
        results.len()
    );

    println!(
        "[军师校验] 共 {} 条样本（正 {} / 负 {}），全部与引擎合法集一致。",
        results.len(),
        positive_cases,
        negative_cases
    );

    // ── 产物落盘（可选）：未设 LOY_ADVISOR_OUT 只提示，不影响上面的断言 ──
    let out_dir = match env::var("LOY_ADVISOR_OUT") {
        Ok(value) => value,
        Err(_) => {
            eprintln!("[提示] 未设置 LOY_ADVISOR_OUT —— 断言已执行，但不落盘产物。");
            eprintln!("       经 tools/advisor_validity.py 驱动可产出 <out>/advisor_validity.ndjson");
            eprintln!("       并据此计算 advisor_action_validity。");
            return;
        }
    };

    let path = write_artifact(&PathBuf::from(&out_dir), &results);
    println!(
        "[军师校验] 产物 → {}（注：构造样本，不具统计意义；真实军师输出接入见 M2）",
        path.display()
    );
}
