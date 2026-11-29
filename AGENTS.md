# AGENTS.md · 公开仓库工作约定

面向在本仓库里工作的 AI Agent 与贡献者的最小约定。**内部治理规则（评分、路线图、发布流程）不随本仓库分发**；
本文件只保留对代码正确性有约束的部分。

## 1. 分层与单一真相源

- 业务逻辑（战斗计算、伤害公式、AI、数值规则）只在 `core/` 的 Rust 层实现；`android/`、`desktop/` 只做渲染与消费。
- 前端不得直连数据库 / 文件系统 / 网络；跨语言调用只经 `core/ffi`（UniFFI）或 `core/wasm`（wasm-bindgen）。
- 视觉变量（颜色、间距、圆角、字体、动效时长）只从 `packages/design-tokens/tokens.json` 取；
  消费产物（`tokens.css`、`Tokens.kt`）由生成器产出，**禁止在组件里反向硬编码令牌值**。

## 2. 协议层边界（重要）

- `core/protocol-wire/src/crypto.rs` 与 `be21.rs` 在本仓库是**同签名接口占位**：
  解密 / 帧切分一律返回 `ProtocolWireError::UnsupportedProtocolCrypto`。
- **不要**尝试"补全"这两个文件、不要把私有实现贴进 Issue/PR；这是有意的许可与合规边界。
- 调用方必须把「本构建不支持」与「数据不可解密」分开呈现，禁止静默降级为"无数据"。

## 3. 数据与素材

- 仓库不含游戏数值表、美术、字库、流量采集样本、模型权重。相关 crate 在干净 clone 上构建失败属预期。
- 提交代码时**不得**附带上述数据（含截图、fixture、示例 json）。

## 4. 编码约定

- Rust：错误类型手写 `Display`（不新增依赖）；FFI 边界收敛 `unsafe` 并注释安全前提；热路径避免无谓 clone。
- TypeScript：`strict` 开启；共享组件放 `desktop/web/packages/shared-ui`。
- Kotlin：UniFFI 调用不得阻塞主线程；状态用 ViewModel + StateFlow。
- 不复制粘贴：跨端共用逻辑下沉 Rust 或抽公共包。

## 5. 提交与 PR

- 一个 PR 只做一件事；描述里写清「改了什么 / 为什么 / 怎么验证」。
- 不要提交构建产物（`target/`、`dist/`、`node_modules/`、`*.wasm` 生成物）。
- 安全漏洞不要开公开 Issue，见 `SECURITY.md`。

## 6. 许可

贡献即按仓库 [LICENSE](LICENSE)（BSL 1.1）与 [LICENSE-ADDENDUM.md](LICENSE-ADDENDUM.md) 发布；
附加条款禁止用本仓库代码 / 文档 / 数据训练或蒸馏竞争模型。
