//! 壳子推算的 10 行实机回归（ADR-310/311）。
//!
//! ## 数据来源与「为什么是内联常量」
//!
//! 原始记录 = `C:\Users\Administrator\Desktop\奇遇数据收集.xlsx`（玩家实机，10 行 / 20 回合）；
//! 逐格搬运到 `tools/qiyu/shell_calibration.json`；本文件里的数值 = `tools/qiyu/calibrate.py`
//! 的解析结果（种族/技能/克制/我方属性链/特性叠层时序都在 Python 侧算好）。
//!
//! **不在 Rust 里重读原始夹具**：那需要在 Rust 里复制一份种族表 + 技能表 + 克制表 + 属性链 +
//! 特性时序的解析逻辑（`calibrate.py` 已实现过），属 L2-011 禁止的复制粘贴。故此处只内联
//! 「已解析的数字」，并在每行注明期望性格（= 玩家在表里填的答案）。
//!
//! ## 只覆盖确定性观测
//!
//! - ✅ `our_skill_damage`（我方**魔攻**）：迪莫魔攻个体=10 已记录 ⇒ 我方面板完全可定；
//! - ✅ `wild_hp_percent`（累计伤害 + 血条整数百分比）；
//! - ❌ `wild_skill_damage`（我方受击）：迪莫物防/魔防个体**未记录** ⇒ 只能给区间，
//!   无法写成单值观测。该方向的对拍在 `tools/qiyu/verify_peer_engine.py`（扫 5 档个体给区间）。
//!
//! 所以本测试守的是**防御侧 + 生命维**；攻击侧（K 的绝对标定）仍是 ADR-310 §5.4 的未定项，
//! 单独用区间对拍，不在此断言。
//!
//! ## 断言的强度（避免空洞通过）
//!
//! 1. 输入合法（`input_error` 为空）；
//! 2. **至少有一条观测真的产生了约束**（`fits` 非空）——否则「全兼容」是零信息的假绿；
//! 3. 表内答案那档性格必须**兼容**（模型不得与实机标签矛盾）。

use damage_core::pve_nature_inference::{ObservedSkill, PveObservation};
use damage_core::shell_inference::{
    infer_shell_nature, ShellInferenceInput, ShellInferenceOutput, ShellNatureVerdict,
};
use damage_core::shell_panel::ShellForm;
use damage_core::{PetBaseStats, SkillCategory, StatType};

/// 一条已解析的观测（数值来自 `tools/qiyu/calibrate.py`）。
enum FixObs {
    /// 我方技能打壳子（魔攻）。
    OurSkill {
        our_level: i32,
        our_offensive_stat: i32,
        power: i32,
        same_type: bool,
        type_modifier: f64,
        fixed_power_delta: i32,
        observed_damage: i32,
    },
    /// 血条整数百分比 + 截至当时的累计实际伤害。
    HpPercent {
        our_damage_cumulative: i32,
        remaining_percent: i32,
    },
}

/// 一行实机样本。
struct Case {
    id: u8,
    base: [i32; 6],
    final_base: [i32; 6],
    level: i32,
    /// 表格里玩家填的「敌方性格+/-」（= 答案标签）。
    expected_increased: StatType,
    expected_decreased: StatType,
    observations: Vec<FixObs>,
    /// 该行是否属于已登记的离群（skill 观测无法被任何性格复现，见 ADR-310 §5.2）。
    known_outlier: bool,
}

fn stat(name: &str) -> StatType {
    match name {
        "hp" => StatType::Hp,
        "attack" => StatType::Attack,
        "magic_attack" => StatType::MagicAttack,
        "defense" => StatType::Defense,
        "magic_defense" => StatType::MagicDefense,
        "speed" => StatType::Speed,
        other => panic!("未知维名：{other}"),
    }
}

fn base_stats(a: [i32; 6]) -> PetBaseStats {
    PetBaseStats::new(a[0], a[1], a[2], a[3], a[4], a[5])
}

/// 10 行实机样本（深蓝鲸 ×9 + 伊雷龙 ×1；期望性格取自表格玩家填写值）。
fn cases() -> Vec<Case> {
    const WHALE: [i32; 6] = [137, 44, 121, 125, 141, 50];
    const DRAGON: [i32; 6] = [90, 73, 152, 55, 79, 72];
    const DRAGON_FINAL: [i32; 6] = [112, 91, 190, 69, 99, 90]; // 伊兰亚龙

    let skill = |lv: i32, atk: i32, power: i32, tm: f64, add: i32, dmg: i32| FixObs::OurSkill {
        our_level: lv,
        our_offensive_stat: atk,
        power,
        same_type: false,
        type_modifier: tm,
        fixed_power_delta: add,
        observed_damage: dmg,
    };
    let hp = |cum: i32, rem: i32| FixObs::HpPercent {
        our_damage_cumulative: cum,
        remaining_percent: rem,
    };

    vec![
        // #1 深蓝鲸 L42 生命↑ 物攻↓（超导 电×2 打水；无特性层）
        Case {
            id: 1,
            base: WHALE,
            final_base: WHALE,
            level: 42,
            expected_increased: stat("hp"),
            expected_decreased: stat("attack"),
            observations: vec![skill(60, 166, 90, 2.0, 0, 142), hp(142, 75), hp(269, 53)],
            known_outlier: false,
        },
        // #2 L42 魔防↑ 物防↓
        Case {
            id: 2,
            base: WHALE,
            final_base: WHALE,
            level: 42,
            expected_increased: stat("magic_defense"),
            expected_decreased: stat("defense"),
            observations: vec![skill(60, 166, 90, 2.0, 0, 130), hp(130, 75), hp(270, 48)],
            known_outlier: false,
        },
        // #3 L41 魔防↑ 物攻↓
        Case {
            id: 3,
            base: WHALE,
            final_base: WHALE,
            level: 41,
            expected_increased: stat("magic_defense"),
            expected_decreased: stat("attack"),
            observations: vec![skill(60, 166, 90, 2.0, 0, 131), hp(131, 75), hp(260, 49)],
            known_outlier: false,
        },
        // #4 L42 物防↑ 魔攻↓
        Case {
            id: 4,
            base: WHALE,
            final_base: WHALE,
            level: 42,
            expected_increased: stat("defense"),
            expected_decreased: stat("magic_attack"),
            observations: vec![skill(60, 166, 90, 2.0, 0, 142), hp(142, 73), hp(258, 50)],
            known_outlier: false,
        },
        // #5 L42 魔攻↑ 物防↓（该行实测伤害含精准打击以外的常规值）
        Case {
            id: 5,
            base: WHALE,
            final_base: WHALE,
            level: 42,
            expected_increased: stat("magic_attack"),
            expected_decreased: stat("defense"),
            observations: vec![skill(60, 166, 90, 2.0, 0, 142), hp(142, 73), hp(423, 19)],
            known_outlier: false,
        },
        // #6 伊雷龙 L41 污染 速度↑ 物攻↓（唯一跨种族行；技能观测为已登记离群：
        //    威力 65（电打龙 0.5）+ 强力巧劲 +40，反解防御 229 vs 模型 188）
        Case {
            id: 6,
            base: DRAGON,
            final_base: DRAGON_FINAL,
            level: 41,
            expected_increased: stat("speed"),
            expected_decreased: stat("attack"),
            observations: vec![hp(199, 49), skill(60, 199, 90, 0.5, 40, 51), hp(250, 35)],
            known_outlier: true,
        },
        // #7 L41 魔防↑ 物攻↓
        Case {
            id: 7,
            base: WHALE,
            final_base: WHALE,
            level: 41,
            expected_increased: stat("magic_defense"),
            expected_decreased: stat("attack"),
            observations: vec![skill(60, 166, 90, 2.0, 0, 131), hp(131, 75), hp(260, 49)],
            known_outlier: false,
        },
        // #8 L36 物攻↑ 物防↓（棘突 草×2 打水）
        Case {
            id: 8,
            base: WHALE,
            final_base: WHALE,
            level: 36,
            expected_increased: stat("attack"),
            expected_decreased: stat("defense"),
            observations: vec![skill(54, 159, 100, 2.0, 0, 149), hp(149, 69), hp(191, 60)],
            known_outlier: false,
        },
        // #9 L35 生命↑ 物攻↓（第 2 回合含特性 1 层 → 攻 191）
        Case {
            id: 9,
            base: WHALE,
            final_base: WHALE,
            level: 35,
            expected_increased: stat("hp"),
            expected_decreased: stat("attack"),
            observations: vec![
                skill(54, 159, 100, 2.0, 0, 150),
                hp(150, 71),
                skill(54, 191, 100, 2.0, 0, 177),
                hp(327, 36),
            ],
            known_outlier: false,
        },
        // #10 L35 污染 魔攻↑ 物防↓
        Case {
            id: 10,
            base: WHALE,
            final_base: WHALE,
            level: 35,
            expected_increased: stat("magic_attack"),
            expected_decreased: stat("defense"),
            observations: vec![skill(54, 159, 100, 2.0, 0, 150), hp(150, 68), hp(184, 61)],
            known_outlier: false,
        },
    ]
}

fn build_input(case: &Case) -> ShellInferenceInput {
    let observations = case
        .observations
        .iter()
        .map(|o| match o {
            FixObs::OurSkill {
                our_level,
                our_offensive_stat,
                power,
                same_type,
                type_modifier,
                fixed_power_delta,
                observed_damage,
            } => PveObservation::OurSkillDamage {
                our_level: *our_level,
                our_offensive_stat: *our_offensive_stat,
                skill: ObservedSkill {
                    name: "fixture".to_string(),
                    power: *power,
                    category: SkillCategory::Magical,
                    same_type: *same_type,
                    type_modifier: *type_modifier,
                    attack_defense_rank_modifier: 1.0,
                    final_modifier: 1.0,
                    fixed_power_delta: *fixed_power_delta,
                },
                observed_damage: *observed_damage,
            },
            FixObs::HpPercent {
                our_damage_cumulative,
                remaining_percent,
            } => PveObservation::WildHpPercent {
                our_damage_cumulative: *our_damage_cumulative,
                remaining_percent: *remaining_percent,
            },
        })
        .collect();

    ShellInferenceInput {
        wild_base: base_stats(case.base),
        final_base: base_stats(case.final_base),
        wild_level: case.level,
        // 表格里的形态是「常规 / 污染」——两者生命公式相同（ADR-310 §2.4），故 Normal。
        form: ShellForm::Normal,
        observations,
    }
}

fn expected_verdict<'a>(
    out: &'a ShellInferenceOutput,
    case: &Case,
) -> &'a ShellNatureVerdict {
    out.verdicts
        .iter()
        .find(|v| {
            v.nature.increased_stat == Some(case.expected_increased)
                && v.nature.decreased_stat == Some(case.expected_decreased)
        })
        .unwrap_or_else(|| panic!("#{} 期望性格不在 31 档枚举里", case.id))
}

#[test]
fn shell_inference_reproduces_all_ten_real_rows() {
    let cases = cases();
    assert_eq!(cases.len(), 10, "样本行数变了？先确认数据来源");

    let mut constrained_rows = 0;
    for case in &cases {
        let out = infer_shell_nature(&build_input(case));

        // 1) 输入必须合法（非空 verdicts 才谈得上判定）
        assert!(
            out.input_error.is_none(),
            "#{} 输入被拒：{:?}",
            case.id,
            out.input_error
        );

        // 2) 不能空洞通过：至少一条观测真的产生了约束
        assert!(
            !out.fits.is_empty(),
            "#{} 没有任何观测产生约束（全兼容是零信息的假绿）",
            case.id
        );
        constrained_rows += 1;

        // 3) 表内答案那档性格必须兼容（模型不得与实机标签矛盾）
        let verdict = expected_verdict(&out, case);
        assert!(
            verdict.compatible,
            "#{} 期望性格 {:?}↑/{:?}↓ 被排除（依据观测 #{:?}）；诊断：{:?}",
            case.id,
            case.expected_increased,
            case.expected_decreased,
            verdict.excluded_by,
            out.observation_diagnostics
        );

        // 4) 壳子速度维恒不支持（显式，不静默）
        assert!(
            out.unsupported.iter().any(|s| s.contains("速度")),
            "#{} 速度维未显式标记不支持",
            case.id
        );

        // 5) 已登记离群行必须**如实报诊断**，禁止静默当成「该维无约束」
        if case.known_outlier {
            assert!(
                !out.observation_diagnostics.is_empty(),
                "#{} 是全批唯一已登记离群行（ADR-310 §5.2）；若模型已能复现它，\
                 请删除本断言并把该行 known_outlier 改 false（并在 ADR 回写）",
                case.id
            );
        }
    }

    assert_eq!(constrained_rows, cases.len());
}
