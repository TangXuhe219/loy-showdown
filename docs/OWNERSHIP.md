# 所有权与分层（OWNERSHIP）

> 2026-11-29 定稿。本文回答一个问题：**一个文件该改在哪里、能不能公开、谁来评审。**
> 冲突时以本文为准；改本文须同步 `docs/BRANCHING.md` 与 `CONTRIBUTING.md`。

## 1. 三层

| 层 | 内容 | 仓库 | 贡献者可参与 |
|---|---|---|---|
| **L1 开放层** | 客户端 UI（`android/`、`desktop/`）、引擎公开部分（`core/` 除下列）、`packages/`、`tools/`、`scripts/`、公开文档 | **公开仓（trunk）** | ✅ PR 直接合入 |
| **L2 适配层** | 协议解码、数据接入、模型推理 | 公开：trait + schema + **Stub**；私有：真实现 | ✅ 可写调用侧/测试/桩 |
| **L3 受限层** | 游戏数值表、美术、服务端（`core/battle-server`）、pak 数据链（`core/data-pipeline`）、训练数据/权重、内部文档 | 私有仓 / 本机 / 私有 Release | ❌ 不参与，也不需要 |

## 2. 路径所有权（唯一真相源）

| 路径 | 所有者 | 说明 |
|---|---|---|
| `android/`、`desktop/`、`packages/`、`tools/`、`scripts/` | **公开仓** | 私有仓不再保留可开发副本 |
| `core/`（除 `battle-server`、`data-pipeline`） | **公开仓** | 引擎与接口层 |
| `core/protocol-wire/src/{crypto,be21,error}.rs` | 公开仓（**Stub**） | 真实现在私有仓，同名同签名 |
| `core/battle-server`、`core/data-pipeline` | 私有仓 | 服务端与 pak 数据链 |
| `assets/`、`core/*/data/`、`tests/golden`、语料 | 私有仓 | 合规受限，不进公开历史 |
| `docs/`（公开子集） | 公开仓 | 白名单：README/DONATION/SECURITY/CONTRIBUTING/design/contracts |
| `docs/`（内部 ADR/corrections/roadmap/verify） | 私有仓 | 不随公开仓分发 |

## 3. 构建与验证的边界

- **公开仓必须自洽**：`cargo check`、`web tsc`、`android compileDebugKotlin` 均在**零私有材料**下通过（CI 即证据）；
- **发布包**才注入受限材料：公开仓 checkout + 私有覆盖层 + 真实资源 → `tools/build_branch.py`；
- **禁止**公开 CI 依赖私有覆盖层：一旦依赖，协作即退回白名单；
- 依赖真实语料的测试：公开仓标 `#[ignore = "需私有语料"]`，私有 CI 跑全量。

## 4. 改动规则

1. L1 路径：在公开仓提 PR（我们自己也走 PR，不直推 `master`）；
2. L2 接口变更：**先改公开仓 trait/schema**，再改私有实现——契约先行（§6.2）；
3. L3 路径：只在私有仓改，不回灌公开仓；
4. 任何「只在公开仓存在、私有仓没有对应契约」的代码视为无效（防第二真相源）。
5. **迁移期（至 2026-12-06）**：维护者侧存在「私有仓先行、当次同步」的过渡通道；
   公开仓读者无需关心，但请以**公开仓当前内容**为准——它就是 L1 路径的真相源。

## 5. 合规红线（与 NOTICE 一致）

- 公开仓不得出现：真实抓包/截图、游戏数值表、美术/字库/音频、协议实现细节、玩家 PII；
- 「示例」「测试专用」「临时」不是豁免理由；
- 违反即在合并前拦下，不进入历史。

## 6. 历史重建（2026-11-29）

本仓第一个公开版本曾把训练权重（`tools/ml/models/**`，18 个 `.pt` + 11 个 `.onnx.data`）与
4 个真实协议帧误带进 Git 历史。删除 HEAD 不能清除历史，因此本仓已**重建为单一基线提交**：
受限材料不在任何提交中，`v1.1.0` / `nightly-20261129` 两个发布在新基线上重新指向。

规则据此收紧：权重与模型产物后缀（`.pt` / `.onnx.data` / `.pkl` / `.safetensors` / `.gguf`）
一律不进本仓；基线建立时必须做一次按扩展名的体积审计，而不是只看目录像不像源码。
