//! et=4 伤害来源单点分类与帧/施放锚（ADR-553 · Gate 0）。
//!
//! # 为什么存在
//!
//! Pilot A 的 `battle_pool/v1` 事件流里 `et=4` damage 行全量不带来源类别，
//! 而 `desktop/web/packages/desktop-app/src/lib/protocolTruthFeed.ts` 另有一套
//! TS 启发式（`skillId==null` / `skillId==200700` / `power<=0`）。为避免 Python
//! 再写第三套口径（L1-016 / L2-011），本模块作为**离线只读单点**提供：
//!
//! 1. `classify_et4_origin`：保守来源分类，对齐引擎
//!    `battle-core::abilities::ability_hooks::DamageSource` 的四类语义 + `Unresolved`；
//! 2. `cast_group_key`：不含 per-hit `seq` 的施放归组键，供 per-cast 汇总
//!    （同一次多段施放的各击共享该键）。
//!
//! # 边界
//!
//! - 纯逻辑、零 IO、零平台依赖；不改产品运行时路径与契约；
//! - 无充分证据时返回 `Unresolved`，**不**凭 `skill_id` 非空臆断 `MainSkill`
//!   （L1-019）；CounterAttack / StarfallExplosion / MainSkill 的精确区分须由
//!   技能元数据或引擎事件在 spike 中补强；
//! - 本模块只服务离线分析工具（`battle_event_export`），与 TS 启发式的差异按
//!   `heuristic_v0` 登记为可追踪债。

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// 状态伤害家族 id（`200700` 为协议截断子型，`20070010/11/12` 为中毒状态/印记，
/// `20070020` 为灼烧 tick；出处 `protocolTruthFeed.ts::POISON_INFER_IDS` 与 ADR-456）。
pub const STATUS_DAMAGE_FAMILY_IDS: &[u64] = &[200700, 20070010, 20070011, 20070012, 20070020];

/// 伤害来源；与 `battle-core::abilities::ability_hooks::DamageSource` 四类同义，
/// 另加 `Unresolved` 表示证据不足（L1-019）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DamageOrigin {
    MainSkill,
    CounterAttack,
    StarfallExplosion,
    StatusTick,
    Unresolved,
}

impl DamageOrigin {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::MainSkill => "mainSkill",
            Self::CounterAttack => "counterAttack",
            Self::StarfallExplosion => "starfallExplosion",
            Self::StatusTick => "statusTick",
            Self::Unresolved => "unresolved",
        }
    }
}

/// 一条 `et=4` damage 行用于分类的最小证据（全部来自协议，不猜）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Et4OriginEvidence {
    pub skill_id: Option<u64>,
    pub actor_slot: Option<u64>,
    pub target: Option<u64>,
}

/// 分类结论与所依据的方法码（供覆盖率/降级统计）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OriginClassification {
    pub origin: DamageOrigin,
    pub method: &'static str,
}

/// 离线技能元数据注入（由 `tools/ml/pilot_a_skill_meta.py` 生成，纯只读提示）。
///
/// 仅用于降低 `Unresolved` 率；不新增协议真值，来源不明仍返回 `Unresolved`。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SkillMetaHint<'a> {
    pub category: &'a str,
    pub power: i64,
}

/// 是否属于状态伤害家族（`200700` 家族子型按 `id / 100 == 200700` 覆盖）。
pub fn is_status_damage_family(skill_id: u64) -> bool {
    STATUS_DAMAGE_FAMILY_IDS.contains(&skill_id) || skill_id / 100 == 200700
}

/// 愿力冲击协议 id 族（与 `battle-core::BattleSkillSpec::is_willpower_strike_id` 同口径）。
///
/// 官方技能表把愿力冲击行（7700001..=7700019 / 7700101..=7700119）的 category
/// 标成 `status`，但协议 et=4 行确实是共鸣魔法的主伤害（Table2 观测侧必须计入
/// mainSkill 组，不能被元数据启发式误判为 statusTick）。
pub fn is_willpower_strike_id(skill_id: u64) -> bool {
    matches!(skill_id, 7_700_001..=7_700_019 | 7_700_101..=7_700_119)
}

/// 协议反击（`反击`）伪技能 id：et=4 damage 行以 10010 上报，无对应技能表行。
///
/// 仅当 `actorSlot != target` 时归 CounterAttack；actor == target 的 10010 行
/// 是特性/入场自伤类来源，证据不足，保持 Unresolved（L1-019）。
pub const COUNTER_PSEUDO_SKILL_ID: u64 = 10010;

/// 保守来源分类（v0 离线口径：仅协议证据，不注入元数据）。
pub fn classify_et4_origin(ev: Et4OriginEvidence) -> OriginClassification {
    classify_et4_origin_with_meta(ev, None)
}

/// 带技能元数据提示的来源分类（v1）：元数据仅由离线映射表提供，
/// 分类逻辑仍单源于本模块（L1-016）。
pub fn classify_et4_origin_with_meta(
    ev: Et4OriginEvidence,
    meta: Option<SkillMetaHint<'_>>,
) -> OriginClassification {
    match (ev.skill_id, meta) {
        (None, _) => OriginClassification {
            origin: DamageOrigin::StatusTick,
            method: "skill_id_null",
        },
        (Some(sid), _) if is_status_damage_family(sid) => OriginClassification {
            origin: DamageOrigin::StatusTick,
            method: "status_family",
        },
        (Some(sid), _) if is_willpower_strike_id(sid) => OriginClassification {
            origin: DamageOrigin::MainSkill,
            method: "willpower_strike_id",
        },
        (Some(sid), _)
            if sid == COUNTER_PSEUDO_SKILL_ID
                && matches!((ev.actor_slot, ev.target), (Some(a), Some(t)) if a != t) =>
        {
            OriginClassification {
                origin: DamageOrigin::CounterAttack,
                method: "counter_pseudo_skill_id",
            }
        }
        (Some(_), Some(m)) if m.category == "ambiguous" => OriginClassification {
            origin: DamageOrigin::Unresolved,
            method: "skill_meta_ambiguous",
        },
        (Some(_), Some(m)) if matches!(m.category, "physical" | "magical") && m.power > 0 => {
            OriginClassification {
                origin: DamageOrigin::MainSkill,
                method: "skill_meta_attack",
            }
        }
        (Some(_), Some(m)) if m.category == "status" || m.category == "defense" || m.power <= 0 => {
            OriginClassification {
                origin: DamageOrigin::StatusTick,
                method: "skill_meta_no_direct_power",
            }
        }
        _ => OriginClassification {
            origin: DamageOrigin::Unresolved,
            method: "no_evidence",
        },
    }
}

/// 施放归组键（24 位十六进制 SHA-256 前缀）。
///
/// **不含 per-hit `fields.seq` / `raw_ref.seq`**：实测 7110220 两击同
/// `turn/actor/skill/target` 但 `seq=128/129`，含 seq 会把同一次施放拆成多组。
/// 有 `cast_frame_seq`（最近同 key 的 et=1 施放帧 seq）时以其为锚，
/// 否则回退当前 `perform_frame_anchor`（单击施放）。
///
/// `scope` 由调用方填 `session`（导出层）或 `battle_key`（L1 派生层）。
#[allow(clippy::too_many_arguments)]
pub fn cast_group_key(
    scope: &str,
    turn: i32,
    actor_slot: Option<u64>,
    skill_id: Option<u64>,
    target: Option<u64>,
    perform_frame_anchor: u32,
    cast_frame_seq: Option<u32>,
) -> String {
    let opt = |v: Option<u64>| v.map(|x| x.to_string()).unwrap_or_else(|| "null".into());
    let anchor = cast_frame_seq.unwrap_or(perform_frame_anchor);
    let canonical = format!(
        "{scope}|{turn}|{}|{}|{}|{anchor}",
        opt(actor_slot),
        opt(skill_id),
        opt(target)
    );
    let digest = Sha256::digest(canonical.as_bytes());
    digest[..12].iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_status_tick_and_unresolved_conservatively() {
        assert_eq!(
            classify_et4_origin(Et4OriginEvidence::default()),
            OriginClassification {
                origin: DamageOrigin::StatusTick,
                method: "skill_id_null"
            }
        );
        for sid in [200700, 20070010, 20070011, 20070012, 20070020, 20070099] {
            assert_eq!(
                classify_et4_origin(Et4OriginEvidence {
                    skill_id: Some(sid),
                    ..Default::default()
                })
                .origin,
                DamageOrigin::StatusTick,
                "sid={sid}"
            );
        }
        assert_eq!(
            classify_et4_origin(Et4OriginEvidence {
                skill_id: Some(7_130_130),
                ..Default::default()
            }),
            OriginClassification {
                origin: DamageOrigin::Unresolved,
                method: "no_evidence"
            }
        );
        assert_eq!(DamageOrigin::StatusTick.as_str(), "statusTick");
        assert_eq!(DamageOrigin::Unresolved.as_str(), "unresolved");
        // 愿力冲击协议 id 族：即使官方表 category=status，也是主伤害而非状态 tick。
        for sid in [7_700_005, 7_700_010, 7_700_113] {
            assert_eq!(
                classify_et4_origin_with_meta(
                    Et4OriginEvidence { skill_id: Some(sid), ..Default::default() },
                    Some(SkillMetaHint { category: "status", power: 0 })
                ),
                OriginClassification {
                    origin: DamageOrigin::MainSkill,
                    method: "willpower_strike_id"
                },
                "sid={sid}"
            );
        }
        // 10010 反击伪技能：异体目标 ⇒ CounterAttack；自伤行保持 Unresolved。
        assert_eq!(
            classify_et4_origin(Et4OriginEvidence {
                skill_id: Some(COUNTER_PSEUDO_SKILL_ID),
                actor_slot: Some(5),
                target: Some(403),
            }),
            OriginClassification {
                origin: DamageOrigin::CounterAttack,
                method: "counter_pseudo_skill_id",
            }
        );
        assert_eq!(
            classify_et4_origin(Et4OriginEvidence {
                skill_id: Some(COUNTER_PSEUDO_SKILL_ID),
                actor_slot: Some(406),
                target: Some(406),
            })
            .origin,
            DamageOrigin::Unresolved
        );
    }

    #[test]
    fn classifies_with_skill_meta_hint() {
        let ev = Et4OriginEvidence {
            skill_id: Some(7_130_130),
            ..Default::default()
        };
        assert_eq!(
            classify_et4_origin_with_meta(ev, Some(SkillMetaHint { category: "physical", power: 90 })),
            OriginClassification {
                origin: DamageOrigin::MainSkill,
                method: "skill_meta_attack"
            }
        );
        assert_eq!(
            classify_et4_origin_with_meta(ev, Some(SkillMetaHint { category: "status", power: 0 })),
            OriginClassification {
                origin: DamageOrigin::StatusTick,
                method: "skill_meta_no_direct_power"
            }
        );
        assert_eq!(
            classify_et4_origin_with_meta(ev, Some(SkillMetaHint { category: "ambiguous", power: 0 })).origin,
            DamageOrigin::Unresolved
        );
        assert_eq!(classify_et4_origin_with_meta(ev, None).origin, DamageOrigin::Unresolved);
    }

    #[test]
    fn same_cast_multiple_hits_share_group_key() {
        let a = cast_group_key("s001", 3, Some(401), Some(7_110_220), Some(1), 128, Some(120));
        let b = cast_group_key("s001", 3, Some(401), Some(7_110_220), Some(1), 129, Some(120));
        assert_eq!(a, b, "同一次多段施放（seq=128/129）必须同键");
        assert_eq!(a.len(), 24);

        let other_cast = cast_group_key("s001", 3, Some(401), Some(7_110_220), Some(1), 130, Some(130));
        assert_ne!(a, other_cast, "不同施放必须不同键");
        let other_skill = cast_group_key("s001", 3, Some(401), Some(7_130_130), Some(1), 129, Some(120));
        assert_ne!(a, other_skill, "不同技能必须不同键");

        // 无 cast_frame_seq 时回退 perform_frame_anchor。
        let single = cast_group_key("s001", 3, Some(401), Some(7_110_220), Some(1), 128, None);
        assert_eq!(
            single,
            cast_group_key("s001", 3, Some(401), Some(7_110_220), Some(1), 128, Some(128))
        );
    }
}
