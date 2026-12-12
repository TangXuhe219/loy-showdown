//! ADR-460 D6：军师偏好对（观测，非训练）JSONL 落盘命令。
//!
//! 与 `decision_samples.jsonl` 同机制（append-only，一行一条）；数据根
//! `preference_pairs.jsonl`。TS 侧组装行（`advisorPreferencePairs.ts`），本命令只做
//! **外部输入先验后写**：必填字段齐全 + 类型正确 + 行体积上限，失败返回可读 `Err`。
//!
//! 行 schema（snake_case，issue #156 契约）：
//! `{ts, session, seq, turn, fp, mode, engine_pick, llm_pick, user_actual,
//!   agree_engine, agree_llm, sufficiency}`。
//! - `turn` / `fp` / `agree_engine` / `llm_pick` / `agree_llm` / `sufficiency` 字段
//!   **必须存在**，值可为 null（missing key 与显式 null 语义不同：缺失是组装缺陷，拒收）。
//! - `llm_pick` 允许 null（本点无 ran 深度意见）；`agree_engine` 允许 null（engine_pick
//!   为展示名回退、与 action_id 词法不可比时记未知）；`engine_pick` / `user_actual`
//!   必须是非空串（`engine_pick` 在回退时可能是展示名，见 TS 侧 L1-019 登记）。
//!
//! 本命令不参与任何胜负 / 建议计算，只供离线观测统计（L1-019：近似口径随行记录）。

use serde_json::Value;
use std::path::Path;

/// 单行体积上限（正常行 < 1KB；超限 = 异常载荷，拒收防 JSONL 被撑爆）。
const MAX_LINE_BYTES: usize = 64 * 1024;
const FILE_NAME: &str = "preference_pairs.jsonl";

/// 必填字段（值可为 null，但 key 必须存在；见模块头）。
const REQUIRED_FIELDS: [&str; 12] = [
    "ts",
    "session",
    "seq",
    "turn",
    "fp",
    "mode",
    "engine_pick",
    "llm_pick",
    "user_actual",
    "agree_engine",
    "agree_llm",
    "sufficiency",
];

/// 校验一行偏好对（强类型 + 闭集）。错误消息带字段名，便于 TS 侧定位组装缺陷。
fn validate_preference_pair(value: &Value) -> Result<(), String> {
    let obj = value
        .as_object()
        .ok_or_else(|| "偏好对行必须是 JSON 对象".to_string())?;
    for field in REQUIRED_FIELDS {
        if !obj.contains_key(field) {
            return Err(format!("偏好对行缺少必填字段：{field}"));
        }
    }

    let ts = obj["ts"]
        .as_i64()
        .ok_or_else(|| "偏好对字段类型错误：ts 必须是整数".to_string())?;
    if ts < 0 {
        return Err("偏好对字段非法：ts 不能为负".to_string());
    }

    let session = obj["session"]
        .as_str()
        .ok_or_else(|| "偏好对字段类型错误：session 必须是字符串".to_string())?;
    if session.trim().is_empty() {
        return Err("偏好对字段非法：session 不能为空".to_string());
    }

    let seq = obj["seq"]
        .as_u64()
        .ok_or_else(|| "偏好对字段类型错误：seq 必须是非负整数".to_string())?;
    if seq == 0 {
        return Err("偏好对字段非法：seq 必须 > 0".to_string());
    }

    match &obj["turn"] {
        Value::Null => {}
        Value::Number(n) if n.as_i64().is_some_and(|v| v >= 0) => {}
        _ => return Err("偏好对字段类型错误：turn 必须是非负整数或 null".to_string()),
    }
    match &obj["fp"] {
        Value::Null => {}
        Value::String(s) if !s.trim().is_empty() => {}
        _ => return Err("偏好对字段类型错误：fp 必须是非空字符串或 null".to_string()),
    }

    let mode = obj["mode"]
        .as_str()
        .ok_or_else(|| "偏好对字段类型错误：mode 必须是字符串".to_string())?;
    if !matches!(mode, "local" | "explain" | "deep") {
        return Err(format!("偏好对字段非法：mode={mode} 不在闭集内"));
    }

    for field in ["engine_pick", "user_actual"] {
        let v = obj[field]
            .as_str()
            .ok_or_else(|| format!("偏好对字段类型错误：{field} 必须是字符串"))?;
        if v.trim().is_empty() {
            return Err(format!("偏好对字段非法：{field} 不能为空"));
        }
    }

    match &obj["llm_pick"] {
        Value::Null => {}
        Value::String(s) if !s.trim().is_empty() => {}
        _ => return Err("偏好对字段类型错误：llm_pick 必须是非空字符串或 null".to_string()),
    }

    // ADR-460 D6 复核：engine_pick 展示名回退时 agree_engine 记 null（未知），故允许 null。
    match &obj["agree_engine"] {
        Value::Null | Value::Bool(_) => {}
        _ => return Err("偏好对字段类型错误：agree_engine 必须是布尔或 null".to_string()),
    }
    match &obj["agree_llm"] {
        Value::Null | Value::Bool(_) => {}
        _ => return Err("偏好对字段类型错误：agree_llm 必须是布尔或 null".to_string()),
    }

    match &obj["sufficiency"] {
        Value::Null => {}
        Value::String(s) if matches!(s.as_str(), "insufficient" | "sufficient" | "converged") => {}
        _ => {
            return Err(
                "偏好对字段类型错误：sufficiency 必须是 insufficient|sufficient|converged|null"
                    .to_string(),
            )
        }
    }

    Ok(())
}

/// 校验 + append（换行结尾）。抽成纯路径函数便于单测（不依赖 Tauri AppHandle / 数据根）。
fn append_preference_pair_to(path: &Path, row_json: &str) -> Result<(), String> {
    let trimmed = row_json.trim();
    if trimmed.is_empty() {
        return Err("偏好对行为空，拒收".to_string());
    }
    if trimmed.len() > MAX_LINE_BYTES {
        return Err(format!(
            "偏好对行超限（{} > {} 字节），拒收",
            trimmed.len(),
            MAX_LINE_BYTES
        ));
    }
    let value: Value =
        serde_json::from_str(trimmed).map_err(|e| format!("偏好对行不是合法 JSON：{e}"))?;
    validate_preference_pair(&value)?;
    // 归一成一物理行（防输入内嵌换行破坏 JSONL 结构）。
    let compact = serde_json::to_string(&value).map_err(|e| format!("偏好对行序列化失败：{e}"))?;
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建偏好对目录失败：{e}"))?;
        }
    }
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| format!("打开 {} 失败：{e}", path.display()))?;
    f.write_all(format!("{compact}\n").as_bytes())
        .map_err(|e| format!("写入失败：{e}"))?;
    Ok(())
}

/// TS→磁盘：追加一行偏好对到数据根 `preference_pairs.jsonl`（append-only）。
///
/// 参数 `row_json` 由 TS 侧组装；本命令拒绝缺字段 / 类型错 / 闭集外的行（Err 带字段名）。
#[tauri::command]
pub fn append_preference_pair(row_json: String) -> Result<(), String> {
    crate::storage::ensure_writable()?;
    let dir = crate::storage::data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建数据目录失败：{e}"))?;
    append_preference_pair_to(&dir.join(FILE_NAME), &row_json)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

    fn temp_path(tag: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "loy_pref_pairs_{}_{}_{}.jsonl",
            std::process::id(),
            TEMP_SEQ.fetch_add(1, Ordering::Relaxed),
            tag
        ))
    }

    fn valid_row() -> Value {
        json!({
            "ts": 1_760_000_000_000_i64,
            "session": "display-3",
            "seq": 7,
            "turn": 5,
            "fp": "fp5",
            "mode": "deep",
            "engine_pick": "use_skill:0",
            "llm_pick": "use_skill:1",
            "user_actual": "use_skill:1",
            "agree_engine": false,
            "agree_llm": true,
            "sufficiency": "sufficient"
        })
    }

    #[test]
    fn appends_valid_row_with_newline() {
        let path = temp_path("valid");
        let text = serde_json::to_string(&valid_row()).unwrap();
        append_preference_pair_to(&path, &text).expect("valid row should append");
        let written = std::fs::read_to_string(&path).unwrap();
        assert!(written.ends_with('\n'));
        assert_eq!(written.lines().count(), 1);
        let parsed: Value = serde_json::from_str(written.trim()).unwrap();
        assert_eq!(parsed["seq"], 7);
        assert_eq!(parsed["llm_pick"], "use_skill:1");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn accepts_null_llm_pick() {
        let path = temp_path("null-llm");
        let mut row = valid_row();
        row["llm_pick"] = Value::Null;
        row["agree_llm"] = Value::Null;
        let text = serde_json::to_string(&row).unwrap();
        append_preference_pair_to(&path, &text).expect("null llm_pick is legal");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn accepts_null_agree_engine() {
        // engine_pick 展示名回退 ⇒ agree_engine 未知（null），不得被当成类型错拒收。
        let path = temp_path("null-agree-engine");
        let mut row = valid_row();
        row["engine_pick"] = json!("技能A");
        row["agree_engine"] = Value::Null;
        let text = serde_json::to_string(&row).unwrap();
        append_preference_pair_to(&path, &text).expect("null agree_engine is legal");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn rejects_non_bool_agree_engine() {
        let path = temp_path("bad-agree-engine");
        let mut row = valid_row();
        row["agree_engine"] = json!("false");
        let err = append_preference_pair_to(&path, &serde_json::to_string(&row).unwrap())
            .expect_err("string agree_engine must be rejected");
        assert!(err.contains("agree_engine"), "错误消息应带字段名：{err}");
    }

    #[test]
    fn rejects_missing_required_field() {
        let path = temp_path("missing");
        let mut row = valid_row();
        row.as_object_mut().unwrap().remove("engine_pick");
        let err = append_preference_pair_to(&path, &serde_json::to_string(&row).unwrap())
            .expect_err("missing engine_pick must be rejected");
        assert!(err.contains("engine_pick"), "错误消息应带字段名：{err}");
        assert!(!path.exists(), "拒收不得创建/写入文件");
    }

    #[test]
    fn rejects_missing_nullable_key_vs_explicit_null() {
        let path = temp_path("missing-nullable");
        let mut row = valid_row();
        row.as_object_mut().unwrap().remove("llm_pick");
        let err = append_preference_pair_to(&path, &serde_json::to_string(&row).unwrap())
            .expect_err("missing llm_pick key must be rejected (null is the legal form)");
        assert!(err.contains("llm_pick"), "错误消息应带字段名：{err}");
    }

    #[test]
    fn rejects_wrong_type_with_field_name() {
        let path = temp_path("wrong-type");
        let mut row = valid_row();
        row["seq"] = json!("7");
        let err = append_preference_pair_to(&path, &serde_json::to_string(&row).unwrap())
            .expect_err("string seq must be rejected");
        assert!(err.contains("seq"), "错误消息应带字段名：{err}");
    }

    #[test]
    fn rejects_unknown_mode() {
        let path = temp_path("mode");
        let mut row = valid_row();
        row["mode"] = json!("turbo");
        let err = append_preference_pair_to(&path, &serde_json::to_string(&row).unwrap())
            .expect_err("unknown mode must be rejected");
        assert!(err.contains("mode"), "错误消息应带字段名：{err}");
    }

    #[test]
    fn rejects_overlong_line() {
        let path = temp_path("overlong");
        let mut row = valid_row();
        row["session"] = json!("x".repeat(MAX_LINE_BYTES + 1));
        let err = append_preference_pair_to(&path, &serde_json::to_string(&row).unwrap())
            .expect_err("overlong row must be rejected");
        assert!(err.contains("超限"), "错误消息应说明超限：{err}");
    }
}
