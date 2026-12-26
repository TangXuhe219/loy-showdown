# Loy Showdown · 洛奕

多平台回合制对战分析与 AI 对战工具：**Rust Core 作为单一逻辑真相源**，同一套引擎驱动 Android / Web / Windows 三端，覆盖图鉴、阵容编辑与阵容码互通、伤害计算、人人 / AI 对战、悬浮战斗助手、AI 军师与自对弈训练。

> **本仓库是「源码可见」仓库，不是 OSI 认可的开源项目。**
> 许可为 [Business Source License 1.1](LICENSE)（2030-11-28 转 MPL-2.0）+ [附加条款](LICENSE-ADDENDUM.md)（禁止训练 / 蒸馏竞争模型）。
> 允许非商业使用、修改与再分发；商业用途需另行取得许可。

## 下载与版本渠道

安装包统一由 **GitHub Releases** 分发（本仓库源码不直接产出可运行安装包，见下节）：

| 渠道 | 标识 | 说明 |
|---|---|---|
| 正式版 | `vX.Y.Z`（标记 Latest） | 稳定版本，含 `BUILD_INFO.json` 记录实际构建 commit |
| 夜测版 | `nightly-YYYYMMDD`（Pre-release） | 每日构建，只在 GitHub 与夜测群分发；保留最近 7 个 |

- 不支持「同版本号重发」：升级必须换版本号，否则更新器按版本比较不会更新。
- 安装包内的 `BUILD_INFO.json` 是构建身份的唯一凭据；如与你下载的 Release 不符，请勿安装。

## 仓库内容边界（重要）

本仓库**只包含客户端与引擎的可公开部分**。以下内容**不随仓库分发**（详见 [NOTICE.md](NOTICE.md)）：

| 不包含 | 原因 |
|---|---|
| 服务端（`battle-server`）、管理端 | 生产逻辑与运行环境 |
| 协议解密 / 帧切分实现 | 安全与合规边界；公开版仅保留**同签名接口占位**，调用会返回 `UnsupportedProtocolCrypto` |
| 游戏数值 / 名称表、美术、字库、音频 | 版权归原权利人，且不属于本项目授权范围 |
| 识别标定真值、流量采集样本、对局语料 | 含第三方数据与真实玩家信息 |
| 模型权重、训练数据、`MODEL_CARD`、评测基准 | `tools/ml/` 只公开方法代码 |

**后果**：`lineup-analysis`、`battle-ai`、`battle-core` 等 crate 依赖上述数据文件（`include_str!`），
在干净 clone 上**无法完整构建**。可独立构建的部分（如 `protocol-wire` 接口层、`shared-ui`、设计令牌）不受影响。
需要可运行产品请使用 Releases 安装包。

## 目录结构

```
core/          Rust Core：引擎 / AI / 协议接口占位 / FFI / WASM
android/       Android 客户端（Kotlin + Compose，UniFFI）
desktop/       Web（React/TS）+ Windows（Tauri）+ 共享 UI
packages/      设计令牌、共享 schema
tools/         构建、校验、发布与训练方法（ml 只含代码）
docs/          架构决策（ADR）、知识库、路线图、捐赠说明
```

## 开发

前置：Rust（见 `core/rust-toolchain.toml`）、Node 20+ / pnpm、JDK 17+（Android）。

```bash
# 默认子集：不需要任何私有数据表，CI 跑的就是这条
cd core && cargo check

# 单个 crate
cd core && cargo build -p protocol-wire

# Web / Windows 共享 UI
cd desktop && pnpm install && pnpm -C web/packages/shared-ui build
```

**完整构建**（含数值表、协议实现、测试夹具）需要私有覆盖层，见 [CONTRIBUTING.md](CONTRIBUTING.md#完整构建需要私有覆盖层)。
公开 CI 只承诺「默认子集 `cargo check` 绿」；其余 crate 在干净 clone 上失败属预期，不是缺陷报告的对象。

## 参与贡献

- 先读[致协作开发者的一封信](docs/致协作开发者的一封信.md)：这个项目为什么存在、这条路怎么走过来的——协作细则以本文档与 CONTRIBUTING 为准，那封信讲的是写不进 README 的部分。
- 缺陷与建议走 Issue；代码走 PR（`master` 受保护，需 1 次 review + CI 通过）。
- 安全漏洞请**不要**公开提 Issue，见 [SECURITY.md](SECURITY.md)。
- 贡献即表示同意按本仓库许可发布你的贡献。

## 💖 支持本项目

本项目除自训练模型外，全部开源、免费，任何人都可以自由使用，无需付费。
如果它帮到了你，欢迎到**网页版捐赠页**用微信 / 支付宝扫码自愿赞赏——完全自愿，不影响任何功能与更新。

🔗 **https://loyshowdown.com/app/support-author**

（收款码只放在网页上：仓库内的图片在 GitHub 页面无法正常显示，且更换收款码时只改网页一处。）

捐赠说明见 [捐赠页](docs/DONATION.md)。

## 可持续性与风险（请先读）

这是一个**个人维护**的非官方项目，请按「随时可能停更」的前提评估依赖：

- **单一上游依赖**：产品价值完全建立在某个游戏的网络协议与客户端行为上；协议变更、客户端加固或一纸函件都可能让相关功能整体失效，这不是工程质量能解决的问题；
- **单一维护者**：代码、发布与线上运维目前由一人承担。欢迎协作者，但在形成第二位 maintainer 之前，请不要把它当作长期基础设施；
- **数据与素材不随仓**：公开仓只含客户端与引擎源码，构建完整产品需要私有覆盖层（见 CONTRIBUTING）；
- **无 SLA**：Issue/PR 按维护者精力处理，不承诺响应时限；安全漏洞请走私密渠道（SECURITY.md）。

## 许可与声明

- 许可：[LICENSE](LICENSE)（BSL 1.1）+ [LICENSE-ADDENDUM.md](LICENSE-ADDENDUM.md)；第三方组件见 [NOTICE.md](NOTICE.md)。
- 「洛克王国」「Roco Kingdom」及相关名称、标识归腾讯公司所有。本项目为**非官方**玩家工具，与腾讯无关联、未获授权或认可。
- 使用本项目可能违反游戏服务条款，账号风险由使用者自行承担。
