// 由 tools/gen_contract_hash.py 生成，**勿手改**（ADR-264 D3）。
//
// 重生成：`python tools/gen_contract_hash.py --write`
// 校验：`python tools/gen_contract_hash.py --check`（过期退出 1）
//
// 口径：只取导出面（`#[uniffi::export]` / `#[wasm_bindgen]` 标注的函数与
// Record/Enum 字段），规范化后排序取 SHA-256 前 16 位——仅重排不算变更，
// 注释不算变更，实现内部变化不算变更（契约面变化才算）。

/// FFI（UniFFI → Kotlin）导出面指纹；条目数 197。
pub const FFI_CONTRACT_HASH: &str = "2e778d7818d85fd7";
/// WASM（wasm-bindgen → Web/桌面）导出面指纹；条目数 188。
pub const WASM_CONTRACT_HASH: &str = "6be7ab8e89277234";
/// 合并指纹（两端任一变化即变）——客户端只需比对这一个值。
pub const CONTRACT_HASH: &str = "62db5dadfb11a14d";
