//! 2026-12-23 命中素材批（用户拍板）：军师敌方预测 JSONL 落盘命令（观测，非训练）。
//!
//! 与 `preference_pairs.jsonl` 同机制（append-only，一行一条）；数据根
//! `enemy_prediction_rows.jsonl`。TS 侧组装行，本命令只做**外部输入先验后写**：
//! 必填字段齐全 + 类型正确 + 行体积上限，失败返回可读 `Err`。
//!
//! 行 schema（snake_case）：
//! `{ts, session, seq, turn, fp, kind, predictions?, confidence?, enemy_actual?, hit_top1?}`
//! - `kind` ∈ {"predict", "actual"}：
//!   - `predict` = 军师决策时刻的敌方动作预测 top-K（含 action_id + probability），
//!     决策点关闭时落；`predictions` 必填非空数组。
//!   - `actual` = 该决策点对应回合收束时的敌方实际动作，收束观察者落；`enemy_actual`
//!     必填。`hit_top1` 由 TS 侧按内存 pending 预测算好随行落（省对账 join 成本）。
//! - join key = `(session, seq, turn)`（与偏好对同款；fp 供状态指纹核对）。
//! - 红线（ADR-140/179 observed）：敌方实际动作只作**评估真值/教师标签**，不进学生
//!   输入特征；本文件只是观测落盘，不参与任何建议计算（L1-019）。

use serde_json::Value;

/// 单行体积上限（预测 top-3 正常行 < 1KB）。
const MAX_LINE_BYTES: usize = 64 * 1024;
const FILE_NAME: &str = "enemy_prediction_rows.jsonl";

/// 必填字段（值可为 null 的语义见模块头；缺失 key = 组装缺陷，拒收）。
const REQUIRED_FIELDS: [&str; 7] = ["ts", "session", "seq", "turn", "fp", "kind", "source"];

fn validate_row(value: &Value) -> Result<(), String> {
    let obj = value
        .as_object()
        .ok_or_else(|| "预测行必须是 JSON 对象".to_string())?;
    for field in REQUIRED_FIELDS {
        if !obj.contains_key(field) {
            return Err(format!("预测行缺少必填字段：{field}"));
        }
    }
    if obj["ts"].as_i64().is_none() {
        return Err("预测行字段类型错误：ts 必须是整数".to_string());
    }
    if !obj["session"].is_string() || obj["session"].as_str().map_or(true, str::is_empty) {
        return Err("预测行字段非法：session 必须是非空字符串".to_string());
    }
    let seq = obj["seq"]
        .as_i64()
        .ok_or_else(|| "预测行字段类型错误：seq 必须是整数".to_string())?;
    if seq < 0 {
        return Err("预测行字段非法：seq 不能为负".to_string());
    }
    let turn = obj["turn"]
        .as_i64()
        .ok_or_else(|| "预测行字段类型错误：turn 必须是整数（null 不可——预测必须锚定回合）".to_string())?;
    if turn < 0 {
        return Err("预测行字段非法：turn 不能为负".to_string());
    }
    let kind = obj["kind"]
        .as_str()
        .ok_or_else(|| "预测行字段类型错误：kind 必须是字符串".to_string())?;
    match kind {
        "predict" => {
            let preds = obj
                .get("predictions")
                .and_then(|p| p.as_array())
                .ok_or_else(|| "predict 行必须带 predictions 非空数组".to_string())?;
            if preds.is_empty() {
                return Err("predict 行 predictions 不能为空".to_string());
            }
            for p in preds {
                let po = p
                    .as_object()
                    .ok_or_else(|| "predictions 元素必须是对象".to_string())?;
                if !po.contains_key("action_id") || !po.contains_key("probability") {
                    return Err("predictions 元素缺少 action_id / probability".to_string());
                }
                if po["probability"].as_f64().is_none() {
                    return Err("predictions.probability 必须是数值".to_string());
                }
            }
        }
        "actual" => {
            let act = obj
                .get("enemy_actual")
                .and_then(|a| a.as_object())
                .ok_or_else(|| "actual 行必须带 enemy_actual 对象".to_string())?;
            if !act.contains_key("action_id") {
                return Err("enemy_actual 缺少 action_id".to_string());
            }
        }
        other => return Err(format!("预测行 kind 非法：{other}（只认 predict/actual）")),
    }
    Ok(())
}

fn append_line(line: &str) -> Result<(), String> {
    crate::storage::ensure_writable()?;
    let dir = crate::storage::data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建数据目录失败：{e}"))?;
    let path = dir.join(FILE_NAME);
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("打开 {} 失败：{e}", FILE_NAME))?;
    f.write_all(line.as_bytes())
        .and_then(|_| f.write_all(b"\n"))
        .map_err(|e| format!("写入 {} 失败：{e}", FILE_NAME))
}

/// Tauri 命令：追加一行敌方预测/实际动作（TS 侧已组装；本命令只校验+落盘）。
#[tauri::command]
pub fn append_enemy_prediction_row(row: String) -> Result<(), String> {
    let value: Value = serde_json::from_str(&row)
        .map_err(|e| format!("预测行不是合法 JSON：{e}"))?;
    validate_row(&value)?;
    let line = row.trim();
    if line.len() > MAX_LINE_BYTES {
        return Err(format!("预测行超体积上限（{} > {}）", line.len(), MAX_LINE_BYTES));
    }
    if line.contains('\n') {
        return Err("预测行不得含换行".to_string());
    }
    append_line(line)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base(kind: &str) -> String {
        let mut obj = serde_json::json!({
            "ts": 1797974000i64,
            "session": "sess_test",
            "seq": 32,
            "turn": 12,
            "fp": "953ffdce",
            "kind": kind,
            "source": "advisor"
        });
        if kind == "predict" {
            obj["predictions"] = serde_json::json!([
                {"action_id": "use_skill:3", "name": "回旋风暴", "probability": 0.61},
                {"action_id": "switch_pet:1", "name": "换人→海枝枝", "probability": 0.59}
            ]);
            obj["confidence"] = 0.55;
        } else {
            obj["enemy_actual"] = serde_json::json!({"action_id": "use_skill:3", "name": "回旋风暴"});
            obj["hit_top1"] = true;
        }
        serde_json::to_string(&obj).unwrap()
    }

    #[test]
    fn validates_schema_without_io() {
        // 校验层单测（不触盘——落盘走 storage::data_dir，集成验证在实机/出包后）。
        let p: Value = serde_json::from_str(&base("predict")).unwrap();
        assert!(validate_row(&p).is_ok());
        let a: Value = serde_json::from_str(&base("actual")).unwrap();
        assert!(validate_row(&a).is_ok());
        let bad: Value = serde_json::from_str(
            r#"{"ts":1,"session":"s","seq":1,"turn":1,"fp":"x","kind":"predict"}"#,
        )
        .unwrap();
        assert!(validate_row(&bad).is_err()); // 缺 source + predictions
        let bad2: Value = serde_json::from_str(
            r#"{"ts":1,"session":"s","seq":1,"turn":1,"fp":"x","kind":"wrong","source":"a"}"#,
        )
        .unwrap();
        assert!(validate_row(&bad2).is_err()); // 非法 kind
    }
}
