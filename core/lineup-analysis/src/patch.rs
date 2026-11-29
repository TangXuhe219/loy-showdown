//! Patch 应用与复算（ADR-368 D3 / LLM 补充建议校验）。
//!
//! 实际实现效果：
//! - 配置类 patch（性格/个体/血脉/技能）可在引擎内直接应用到输入副本并复算；
//! - `set_pet` / `fill_slot` 需要客户端按图鉴解析形态（引擎没有家族→形态索引），
//!   默认不接受；若 patch 携带完整 `pet` 对象则可应用（供外部显式构造）。
//! - 非法 patch 返回 Err，绝不静默修正。

use crate::model::{
    AnalysisConfig, BloodlineInput, IvsInput, LineupAnalysisInput, LineupPetInput, NatureInput,
    PatchEvaluation, ProjectionStats,
};
use crate::{profile, threat};

fn kind_of(patch: &serde_json::Value) -> Option<&str> {
    patch.get("kind").and_then(|v| v.as_str())
}

fn slot_of(patch: &serde_json::Value) -> Option<usize> {
    patch.get("slot").and_then(|v| v.as_u64()).map(|v| v as usize)
}

fn find_pet_mut<'a>(
    input: &'a mut LineupAnalysisInput,
    slot: usize,
) -> Option<&'a mut LineupPetInput> {
    input.team.iter_mut().find(|p| p.slot == slot)
}

fn parse_ivs(value: &serde_json::Value) -> Result<IvsInput, String> {
    let obj = value.as_object().ok_or_else(|| "ivs 不是对象".to_string())?;
    let mut ivs = IvsInput::default();
    for (key, raw) in obj {
        let v = raw
            .as_u64()
            .ok_or_else(|| format!("ivs.{key} 不是整数"))? as u8;
        ivs = ivs.with(key, v);
    }
    if !ivs.is_valid() {
        return Err("ivs 非法：最多 3 项，且每项 ∈ {0,7,8,9,10}".to_string());
    }
    Ok(ivs)
}

fn parse_bloodline(value: &serde_json::Value) -> Result<BloodlineInput, String> {
    let obj = value
        .as_object()
        .ok_or_else(|| "bloodline 不是对象".to_string())?;
    let kind = obj
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("none")
        .to_string();
    if !matches!(kind.as_str(), "none" | "type" | "leader") {
        return Err("bloodline.kind 只能是 none/type/leader".to_string());
    }
    let type_name = obj
        .get("type_name")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    if kind == "type" {
        let ty = type_name
            .as_deref()
            .ok_or_else(|| "type 血脉必须给 type_name".to_string())?;
        if team_advisor::parse_type(ty).is_none() {
            return Err(format!("未知血脉属性：{ty}"));
        }
    }
    Ok(BloodlineInput {
        kind,
        type_name,
        skill_uids: Vec::new(),
    })
}

/// 应用一条 patch 到输入副本；返回新输入，原输入不变。
pub fn apply(input: &LineupAnalysisInput, patch: &serde_json::Value) -> Result<LineupAnalysisInput, String> {
    let kind = kind_of(patch).ok_or_else(|| "patch 缺少 kind".to_string())?;
    let slot = slot_of(patch).ok_or_else(|| "patch 缺少 slot".to_string())?;
    let mut next = input.clone();

    match kind {
        "set_nature" => {
            let name = patch
                .get("nature_name")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "set_nature 缺少 nature_name".to_string())?;
            if loy_showdown_lineup_code::nature_name_to_id(name).is_none() {
                return Err(format!("未知性格：{name}"));
            }
            let pet = find_pet_mut(&mut next, slot).ok_or_else(|| format!("槽位 {slot} 不存在"))?;
            pet.nature = Some(NatureInput {
                name: name.to_string(),
            });
            pet.provenance.nature = "user_config".to_string();
            Ok(next)
        }
        "set_ivs" => {
            let ivs = parse_ivs(
                patch
                    .get("ivs")
                    .ok_or_else(|| "set_ivs 缺少 ivs".to_string())?,
            )?;
            let pet = find_pet_mut(&mut next, slot).ok_or_else(|| format!("槽位 {slot} 不存在"))?;
            pet.ivs = Some(ivs);
            pet.provenance.ivs = "user_config".to_string();
            Ok(next)
        }
        "set_bloodline" => {
            let bloodline = parse_bloodline(
                patch
                    .get("bloodline")
                    .ok_or_else(|| "set_bloodline 缺少 bloodline".to_string())?,
            )?;
            let pet = find_pet_mut(&mut next, slot).ok_or_else(|| format!("槽位 {slot} 不存在"))?;
            pet.bloodline = Some(bloodline);
            pet.provenance.bloodline = "user_config".to_string();
            Ok(next)
        }
        "set_skill" => {
            let index = patch
                .get("index")
                .and_then(|v| v.as_u64())
                .ok_or_else(|| "set_skill 缺少 index".to_string())? as usize;
            let uid = patch.get("skill_uid").and_then(|v| v.as_str()).unwrap_or("");
            let name = patch.get("skill_name").and_then(|v| v.as_str()).unwrap_or("");
            let pet = find_pet_mut(&mut next, slot).ok_or_else(|| format!("槽位 {slot} 不存在"))?;
            if index >= pet.skills.len().max(4) {
                return Err(format!("技能槽 {index} 越界"));
            }
            let candidate = pet
                .learnable_skills
                .iter()
                .find(|s| {
                    (!uid.is_empty() && s.uid == uid) || (!name.is_empty() && s.name == name)
                })
                .cloned()
                .ok_or_else(|| format!("技能不在学习面：uid={uid} name={name}"))?;
            if index < pet.skills.len() {
                pet.skills[index] = candidate;
            } else {
                pet.skills.push(candidate);
            }
            pet.provenance.skills = "user_config".to_string();
            Ok(next)
        }
        "set_pet" | "fill_slot" => {
            // 只有 patch 携带完整 pet 对象才可应用；否则需客户端按图鉴解析。
            let Some(pet_value) = patch.get("pet") else {
                return Err("换宠/补槽需客户端按图鉴解析形态后重新分析（patch 未携带完整 pet）"
                    .to_string());
            };
            let mut pet: LineupPetInput = serde_json::from_value(pet_value.clone())
                .map_err(|e| format!("patch.pet 解析失败：{e}"))?;
            pet.slot = slot;
            if let Some(existing) = find_pet_mut(&mut next, slot) {
                *existing = pet;
            } else {
                next.team.push(pet);
            }
            next.team.sort_by_key(|p| p.slot);
            Ok(next)
        }
        other => Err(format!("未知 patch kind：{other}")),
    }
}

pub fn projection_stats(input: &LineupAnalysisInput) -> ProjectionStats {
    let resolved = profile::resolve_team(&input.team, &input.config);
    let team_profile = profile::team_profile(&input.team, &resolved);
    let rows = threat::build(&resolved, &input.threats);
    ProjectionStats {
        speed_band: team_profile.speed_band,
        coverage_count: team_profile.coverage.super_effective_types.len(),
        threat_answers: threat::answered_count(&rows),
    }
}

fn improved(before: &ProjectionStats, after: &ProjectionStats) -> bool {
    let no_regression = after.coverage_count >= before.coverage_count
        && after.threat_answers >= before.threat_answers
        && after.speed_band.median >= before.speed_band.median;
    let strict = after.coverage_count > before.coverage_count
        || after.threat_answers > before.threat_answers
        || after.speed_band.median > before.speed_band.median;
    no_regression && strict
}

/// 引擎复算一条 patch：合法性 + 投影是否「不降且有提升」。
pub fn evaluate(input: &LineupAnalysisInput, patch: &serde_json::Value) -> PatchEvaluation {
    match apply(input, patch) {
        Ok(next) => {
            let before = projection_stats(input);
            let after = projection_stats(&next);
            let is_improved = improved(&before, &after);
            PatchEvaluation {
                accepted: true,
                improved: is_improved,
                reason: if is_improved {
                    format!(
                        "合法；投影提升：克制 {}→{}，威胁应答 {}→{}，速度中位 {}→{}",
                        before.coverage_count,
                        after.coverage_count,
                        before.threat_answers,
                        after.threat_answers,
                        before.speed_band.median,
                        after.speed_band.median
                    )
                } else {
                    format!(
                        "合法但投影未提升：克制 {}→{}，威胁应答 {}→{}，速度中位 {}→{}",
                        before.coverage_count,
                        after.coverage_count,
                        before.threat_answers,
                        after.threat_answers,
                        before.speed_band.median,
                        after.speed_band.median
                    )
                },
                before: Some(before),
                after: Some(after),
            }
        }
        Err(reason) => PatchEvaluation {
            accepted: false,
            improved: false,
            reason,
            before: None,
            after: None,
        },
    }
}

/// 供投影使用：批量应用（跳过失败项，返回应用成功数 + 备注）。
pub fn apply_all(
    input: &LineupAnalysisInput,
    patches: &[serde_json::Value],
) -> (LineupAnalysisInput, usize, Vec<String>) {
    let mut current = input.clone();
    let mut applied = 0;
    let mut notes = Vec::new();
    for patch in patches {
        match apply(&current, patch) {
            Ok(next) => {
                current = next;
                applied += 1;
            }
            Err(err) => notes.push(err),
        }
    }
    (current, applied, notes)
}

/// 默认配置（投影/复算用）。
pub fn default_config() -> AnalysisConfig {
    AnalysisConfig::default()
}
