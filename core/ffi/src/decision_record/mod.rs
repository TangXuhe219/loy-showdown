//! 决策快照边界层（ADR-293 P0-2）：军师建议 → 契约评估行、快照校验、影子对拍。
//!
//! ## 实际实现效果
//! - [`battle_decision_advice_rows_json`]：把 `session_advice()` 输出转成契约
//!   [`ActionValue`] 行，**主键改用 `action_id`**。为什么必须在 Rust 做：
//!   `action_win_rates` 的键是**展示名**，明/暗分支与共鸣组合会撞名（同一标签对应
//!   两个不同动作），客户端拿名字当主键会互相覆盖（ADR-206 D4 记录过该缺陷）。
//!   join 只有这一处，客户端不复制。
//! - [`battle_decision_snapshot_check_json`]：解析 `decision_snapshot/v1` → 全量校验
//!   （ADR-293 G1/G3/G4/G5）→ 返回阻断/告警清单 + 影子对拍三态。
//!
//! 边界约定：两个函数都返回 JSON 字符串，错误编码为 `{ok:false, reason|error}`，
//! **不 panic、不抛异常**——与既有 `*_json` 导出面一致，Kotlin 侧无需异常分支。

use std::collections::HashMap;

use battle_ai::battle_advisor::ActionRecommendationOut;
use battle_ai::deep_advisor::action_id_for;
use battle_core::abilities::SkillEffectRegistry;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::skill_choice::SkillChoice;
use battle_record::{ActionValue, DecisionSnapshot};
use serde::Deserialize;
use serde_json::{json, Value};

/// `session_advice()` 的完整输出外层（只取我方建议块）。
#[derive(Deserialize)]
struct AdviceEnvelope {
    my_recommendation: Option<ActionRecommendationOut>,
}

/// 军师建议 → 契约评估行。
///
/// 入参：`session_advice()` 完整输出，或只含 `my_recommendation` 的对象。
/// 出参：
/// ```json
/// { "ok": true, "best_action_id": "use_skill:0", "baseline_win_rate": 0.54,
///   "rows": [{ "action_id": "...", "win_rate": 0.54, "delta": 0.04,
///              "visits": 812, "mixed_freq": 0.62 }],
///   "rated": 2, "unjoined": 0, "deduped": 0 }
/// ```
/// - `unjoined`：有胜率但找不到 `action_id` 的标签数（join 残缺，必须可见）；
/// - `deduped`：两个标签映射到同一 `action_id` 时被合并的条数（保留高胜率那条）。
#[uniffi::export]
fn battle_decision_advice_rows_json(advice_json: String) -> String {
    match advice_rows_from_json(&advice_json) {
        Ok(value) => value.to_string(),
        Err(reason) => json!({
            "ok": false,
            "reason": reason,
            "rows": [],
            "rated": 0,
            "unjoined": 0,
            "deduped": 0,
        })
        .to_string(),
    }
}

fn advice_rows_from_json(advice_json: &str) -> Result<Value, String> {
    let value: Value = serde_json::from_str(advice_json).map_err(|e| format!("parse:{e}"))?;
    let rec: ActionRecommendationOut = if value.get("my_recommendation").is_some() {
        serde_json::from_value::<AdviceEnvelope>(value)
            .map_err(|e| format!("parse:{e}"))?
            .my_recommendation
            .ok_or_else(|| "missing_my_recommendation".to_string())?
    } else {
        serde_json::from_value(value).map_err(|e| format!("parse:{e}"))?
    };

    // 没有 action_ids ⇒ 展示名无法安全转成主键。显式失败，**不猜**。
    let Some(ids) = rec.action_ids.as_ref() else {
        return Ok(json!({
            "ok": false,
            "reason": "missing_action_ids",
            "rows": [],
            "rated": 0,
            "unjoined": 0,
            "deduped": 0,
        }));
    };

    let empty: HashMap<String, f64> = HashMap::new();
    let empty_u32: HashMap<String, u32> = HashMap::new();
    let rates = rec.action_win_rates.as_ref().unwrap_or(&empty);
    let deltas = rec.action_win_rate_deltas.as_ref().unwrap_or(&empty);
    let mixed = rec.mixed_strategy.as_ref().unwrap_or(&empty);
    let visits = rec.action_visits.as_ref().unwrap_or(&empty_u32);

    let mut unjoined = 0usize;
    let mut deduped = 0usize;
    let mut by_id: HashMap<&str, ActionValue> = HashMap::new();
    for (label, rate) in rates {
        let Some(action_id) = ids.get(label) else {
            unjoined += 1;
            continue;
        };
        if !rate.is_finite() {
            unjoined += 1;
            continue;
        }
        let row = ActionValue {
            action_id: action_id.clone(),
            win_rate: *rate,
            delta: deltas.get(label).copied().filter(|d| d.is_finite()),
            visits: visits.get(label).copied(),
            mixed_freq: mixed.get(label).copied().filter(|f| f.is_finite()),
        };
        match by_id.get(action_id.as_str()) {
            None => {
                by_id.insert(action_id.as_str(), row);
            }
            Some(prev) if prev.win_rate >= row.win_rate => deduped += 1,
            Some(_) => {
                by_id.insert(action_id.as_str(), row);
                deduped += 1;
            }
        }
    }

    let mut rows: Vec<ActionValue> = by_id.into_values().collect();
    rows.sort_by(|a, b| {
        b.win_rate
            .partial_cmp(&a.win_rate)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.action_id.cmp(&b.action_id))
    });

    let best = Some(rec.action_id).filter(|s| !s.trim().is_empty());
    Ok(json!({
        "ok": true,
        "best_action_id": best,
        "baseline_win_rate": rec.baseline_win_rate,
        "rows": rows,
        "rated": rows.len(),
        "unjoined": unjoined,
        "deduped": deduped,
    }))
}

/// 快照校验 + 影子对拍。
///
/// 入参：完整的 `decision_snapshot/v1` JSON。出参：
/// ```json
/// { "ok": true, "blocking": 0, "warnings": 0, "violations": [],
///   "shadow": { "state": "rated", "agree": false, "regret": 0.06, ... } }
/// ```
/// `ok=true` 表示**无阻断项**（告警不影响入库）；`error` 出现时表示 JSON 本身不可解析。
#[uniffi::export]
fn battle_decision_snapshot_check_json(snapshot_json: String) -> String {
    let snapshot: DecisionSnapshot = match serde_json::from_str(&snapshot_json) {
        Ok(snapshot) => snapshot,
        Err(e) => {
            return json!({
                "ok": false,
                "blocking": 0,
                "warnings": 0,
                "violations": [],
                "error": format!("parse:{e}"),
            })
            .to_string();
        }
    };

    let violations = snapshot.validate();
    let blocking = violations.iter().filter(|v| v.kind.is_blocking()).count();
    let warnings = violations.len() - blocking;
    let shadow = snapshot.shadow_review();
    // 每条带 `blocking`：客户端不得自建「哪些 kind 算阻断」的第二份判据（L1-016）。
    let items: Vec<Value> = violations
        .iter()
        .map(|v| {
            json!({
                "kind": v.kind,
                "detail": v.detail,
                "blocking": v.kind.is_blocking(),
            })
        })
        .collect();
    json!({
        "ok": blocking == 0,
        "blocking": blocking,
        "warnings": warnings,
        "violations": items,
        "shadow": shadow,
    })
    .to_string()
}

// ── P0-2b：conf id → action_id 映射 ─────────────────────────────────────────

/// 名字 → 生效面槽位下标。同名多槽返回 `Err`，**绝不猜**。
///
/// 入参是迭代器而非切片：边界层传 `runtime_skills()` 的 name 列表，单测传字面量数组，
/// 两者共用同一判据（不在测试里复制规则）。
fn match_skill_slot<'a, I>(names: I, target: &str) -> Result<usize, &'static str>
where
    I: IntoIterator<Item = &'a str>,
{
    let hits: Vec<usize> = names
        .into_iter()
        .enumerate()
        .filter(|(_, name)| *name == target)
        .map(|(index, _)| index)
        .collect();
    match hits.len() {
        0 => Err("skill_not_in_face"),
        1 => Ok(hits[0]),
        _ => Err("duplicate_skill_name"),
    }
}

/// 槽位下标 → `action_id`（经 [`action_id_for`] 单点编码，**禁止在此拼字符串**）。
fn action_ids_for_slot(index: usize, is_choice: bool) -> (Option<String>, Vec<String>) {
    if is_choice {
        // 明/暗分支：协议侧不携带分支信息 ⇒ 两个候选都合法，不给结论。
        let light = action_id_for(&BattleAction::UseSkill {
            skill_index: index,
            use_resonance: false,
            skill_choice: Some(SkillChoice::Light),
        });
        let dark = action_id_for(&BattleAction::UseSkill {
            skill_index: index,
            use_resonance: false,
            skill_choice: Some(SkillChoice::Dark),
        });
        (None, vec![light, dark])
    } else {
        let id = action_id_for(&BattleAction::UseSkill {
            skill_index: index,
            use_resonance: false,
            skill_choice: None,
        });
        (Some(id.clone()), vec![id])
    }
}

/// 技能 conf id → 引擎 `action_id`（ADR-297 P0-2b）。
///
/// 为什么需要：协议 `0x1324` 施放行给的是**技能 conf id**，而 `action_id` 位于
/// `runtime_skills()` 的索引空间（携带 → 聚能 → 授予技；ADR-294 AD-1 已把该函数定为
/// 槽位技能面唯一出口）。没有映射时客户端只能用「装备列表下标」猜——那等于在客户端
/// 造第二份枚举器（G1）。映射收敛到本函数。
///
/// 不可消歧一律 `ok=false`，**不给近似答案**：
/// `unknown_skill_conf`（库里查不到）· `skill_not_in_face`（不在当前生效面）·
/// `duplicate_skill_name`（面内同名多槽）· `ambiguous_choice_skill`（明/暗分支：
/// 给 `candidates` 不给结论）· `no_session` · `bad_conf_id`。
///
/// **时序约束（重要）**：本函数解析的是**调用时刻**的 `runtime_skills()`，而变形
/// （复写 / 取念 / 借用 / 巧变）按 ADR-294 是逐回合刷新、回合末清空的。因此调用方
/// **必须在观察到施放行的同一回合内**解析，不能等到结算/存盘时批量补算——否则拿到
/// 的是「后来的面」，会把索引映射到错的槽位，且错误不会自曝（对拍只会显示意见不合）。
#[uniffi::export]
fn battle_action_id_for_skill_conf(skill_conf_id: i64, side_idx: u8) -> String {
    let fail = |reason: &str| {
        json!({
            "ok": false,
            "reason": reason,
            "action_id": Value::Null,
            "candidates": Vec::<String>::new(),
        })
        .to_string()
    };

    let Ok(conf) = u32::try_from(skill_conf_id) else {
        return fail("bad_conf_id");
    };
    // 用 exact 查名：**不走** `try_skill_name` 的「应对！基名」补全——补出来的名字
    // 永远不在生效面上，只会把「库里没有」伪装成「不在面里」。
    let Some(name) = crate::lookup_skill_name_exact(conf) else {
        return fail("unknown_skill_conf");
    };
    let guard = crate::battle_session::session_lock();
    let Some(sess) = guard.as_ref() else {
        return fail("no_session");
    };
    let side = usize::from(side_idx).min(1);
    let skills = battle_core::engine::runtime_skills_for_side(&sess.state, side);
    let index = match match_skill_slot(skills.iter().map(|s| s.name.as_str()), &name) {
        Ok(index) => index,
        Err(reason) => return fail(reason),
    };
    let is_choice = SkillEffectRegistry::default_registry()
        .resolve(&name)
        .map(|effect| effect.is_choice_skill())
        .unwrap_or(false);

    let (action_id, candidates) = action_ids_for_slot(index, is_choice);
    let reason = if action_id.is_some() {
        Value::Null
    } else {
        Value::String("ambiguous_choice_skill".to_string())
    };
    json!({
        "ok": action_id.is_some(),
        "reason": reason,
        "action_id": action_id,
        "candidates": candidates,
    })
    .to_string()
}

/// 队伍槽位 → 换人 `action_id`（同样走单点编码，客户端不得自己拼 `switch_pet:i`）。
#[uniffi::export]
fn battle_action_id_for_switch(slot_index: u8) -> String {
    let action_id = action_id_for(&BattleAction::SwitchPet {
        pet_index: usize::from(slot_index),
        use_resonance: false,
    });
    json!({ "ok": true, "action_id": action_id }).to_string()
}

/// 引擎技能槽位 → 技能 `action_id`（OCR 推断路径专用）。
///
/// 悬浮助手经 OCR 横幅只能得知「第几个技能槽」（`{"type":"use_skill","skill_index":N}`），
/// 客户端若自己拼 `use_skill:{N}` 就是第二份编码器（G1）。与
/// [`battle_action_id_for_skill_conf`] 的分工：那条走**协议 conf id**（真值优先），
/// 本条约走**引擎槽位索引**（OCR 镜像，`chosen.source` 只能是 `unknown`）。
#[uniffi::export]
fn battle_action_id_for_skill_slot(skill_index: u32) -> String {
    let action_id = action_id_for(&BattleAction::UseSkill {
        skill_index: skill_index as usize,
        use_resonance: false,
        skill_choice: None,
    });
    json!({ "ok": true, "action_id": action_id }).to_string()
}

// ── P0-2b：决策窗口（engine 侧可判事实） ───────────────────────────────────
/// 引擎侧可判定的窗口值。
///
/// **边界说明（重要）**：本函数只回答「引擎侧有没有待决暂停」，**不回答**
/// 「现在是不是轮到你出招」。后者属于**采集层**的协议回合边界（`0x131a` 推进），
/// 引擎没有这个信号——`pending_action0` 记录的是「上次提交的动作」且从不主动清空，
/// 不能当 `awaiting_input` 用。
///
/// 所以契约里的 `window` 组合规则是：
/// `none` ⇒ 不记录；`forced_switch` ⇒ 记录；`normal` **且采集层确认处于回合起点** ⇒ 记录。
/// 任何端都不得把 `normal` 单读成「回合开始」。
fn window_label(finished: bool, player_switch_pending: bool) -> &'static str {
    if finished {
        "none"
    } else if player_switch_pending {
        "forced_switch"
    } else {
        "normal"
    }
}

/// 运行时版本戳的 **Rust 侧两项**（ADR-297 P0-2b-3d）。
///
/// 为什么单独成一个口：stamp 四字段分属三层——`engine_rev` / `parser_rev` 在 Rust，
/// `app_version` 在 `BuildConfig`，`data_version` 在 DataStore。采集层只能拿到 Rust
/// 这两项，另两项必须由 app 层补齐；**禁止采集层用占位值把校验糊过去**（L1-019）。
///
/// 出参：`{ok, engine_rev, parser_rev}`。`engine_rev` 是 `contract_hash()` 代理量
/// （导出面哈希，抓不到纯内部规则改动），收敛路径见 ADR-297 §7。
#[uniffi::export]
fn battle_decision_stamp_json() -> String {
    json!({
        "ok": true,
        "engine_rev": crate::contract_hash(),
        "parser_rev": protocol_wire::CRATE_VERSION,
    })
    .to_string()
}

/// 引擎侧决策窗口事实。
///
/// 出参：`{ok, window, finished, forced_switch_pending}`（无会话时 `ok=false` + 原因）。
#[uniffi::export]
fn battle_legal_action_window_json() -> String {
    let guard = crate::battle_session::session_lock();
    let Some(sess) = guard.as_ref() else {
        return json!({
            "ok": false,
            "reason": "no_session",
            "window": "none",
            "finished": false,
            "forced_switch_pending": false,
        })
        .to_string();
    };
    let finished = sess.state.winner.is_some();
    let forced_switch_pending = sess
        .state
        .pending_switch
        .as_ref()
        .is_some_and(|ps| ps.choice.is_none() && ps.side_idx == 0);
    json!({
        "ok": true,
        "window": window_label(finished, forced_switch_pending),
        "finished": finished,
        "forced_switch_pending": forced_switch_pending,
    })
    .to_string()
}

#[cfg(test)]
mod tests;