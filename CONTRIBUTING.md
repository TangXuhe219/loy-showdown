# 参与贡献（CONTRIBUTING）

> 本仓库是**源码可见**项目（BSL 1.1 + 附加条款），不是 OSI 开源项目；参与前请确认你接受该许可。

## 0. 先读这三份

| 文档 | 作用 |
|---|---|
| [`README.md`](README.md) | 项目定位、仓库内容边界、构建限制 |
| [`AGENTS.md`](AGENTS.md) | 代码约定（分层 / 令牌 / 协议层边界） |
| [`LICENSE`](LICENSE) / [`LICENSE-ADDENDUM.md`](LICENSE-ADDENDUM.md) | 授权范围与禁止用途 |

## 1. 环境准备

| 工具 | 用途 |
|---|---|
| Rust（stable，见 `core/rust-toolchain.toml`） | `core/` 引擎、FFI、WASM |
| Node 20+ / pnpm | `desktop/`（Web + Tauri 前端） |
| JDK 17 + Android SDK | `android/` |
| Python 3.13 | `tools/` 脚本（建议 `python -I` 运行） |

> 干净 clone 上部分 crate 会因**缺数据文件**而构建失败——这是仓库内容边界的预期结果，
> 不是缺陷（详见 README「仓库内容边界」）。

## 2. 目录导航

| 路径 | 内容 |
|---|---|
| `core/` | Rust Core：引擎、AI、协议接口占位、FFI（`core/ffi`）、WASM（`core/wasm`） |
| `android/` | Kotlin/Compose + UniFFI |
| `desktop/` | Tauri 壳 + `desktop/web/packages/*`（`web-app` 为内容页唯一实现） |
| `packages/` | 设计令牌、共享 schema |
| `tools/` | 构建、校验、发布工具；`tools/ml` 只含训练方法代码 |
| `docs/` | ADR、纠正记录、架构文档 |

## 3. 分支与 PR

- `master` 是主线（受保护，只接受 PR）；建议用短生命分支（`feat/*`、`fix/*`）。
- **先开 issue 再动手**：缺陷/需求一律先有 issue——包括协作方 QQ/群里的口头报告（先转档进 issue 再修，写明来源/定因/修复/遗留）；PR「为什么」必须挂 `Fixes #N` / `Refs #N`。
- 一个 PR 只做一件事；跨端改动请拆成「契约/核心」与「各端消费」两个 PR 并互相链接。
- PR 正文写清「改了什么 / 为什么 / 怎么验证」；没有验证证据的 PR 视为未完成。
- **机械闸已生效（绕不过）**：① `pr-intake` CI——PR 未挂 issue、或模板占位注释未清（=证据没填）即红；② 本地 pre-push 闸——`master` 直推一律拒（`tools/opensource/sync_public.py` 自动安装进克隆）；机械同步出口 = `sync_public.py --target <公开仓> --pr`（打印分支 + PR 标准命令）；③ 紧急绕过须留痕：`LOY_PUBLIC_DIRECT_PUSH=<理由> git push ...`（记录于 `.git/direct_push_log`），事后在对应 issue 补记。
- **细粒度入库**：修复/功能按 PR 独立合入、合入即入库交付（不攒发版批）；发版（打包 + 实机验证）是独立的分发节奏，可批量验证多个已合入 PR，不回堵合入。
- 不要提交构建产物（`target/`、`dist/`、`node_modules/`、生成的 `*.wasm`）。

## 4. 本地校验（提交前）

```bash
# 默认子集（不需要私有数据表；CI 跑的就是这条）
cd core && cargo check

# 共享 UI
cd desktop && pnpm install
pnpm -C web/packages/shared-ui build
```

### 完整构建需要私有覆盖层

数值表、协议实现、测试夹具**不随公开仓分发**。需要完整构建（跑全部单测 / 打 Android 包）时：

```bash
git clone git@github.com:TangXuhe219/loy-showdown.git
git clone git@github.com:TangXuhe219/loy-showdown-private.git   # 需维护者邀请
python loy-showdown-private/scripts/overlay_into_public.py ../loy-showdown
```

覆盖器逐文件校验 sha256，缺文件即报错停止（不静默降级）。覆盖后：

```bash
cd core && cargo check --workspace && cargo test -p protocol-wire --lib
```

若你改动的 crate 依赖未随仓库分发的数据文件，请在 PR 中说明你本地的数据来源与验证方式。

## 5. 数据与凭据不进 git

- 不提交游戏数值表、美术、字库、音频、流量采集样本、对局语料、模型权重。
- 任何凭据只从环境变量或本机 gitignore 文件读取；**禁止**写进源码、示例或测试。
- Issue / PR 里也不要贴密钥、账号或采集原文。

### 5.1 协议事件流的导出约定

如你提供对局语料的事件导出，请遵守这几条（都是踩过的坑，不是偏好）：

1. **事件族要导全**。回合 perform 流的 `et` 至少覆盖 `1/2/3/4/5/6/7/9/13/20/35/37/50`。
   只导「施放/伤害/效果/换人/阵亡」五类会丢掉 **`et=5`（HP 变化行，`hpChange` 正=治疗、
   负=受伤）**——治疗类技能在下游会整段消失，只剩回合末净 HP，看起来像「协议不给治疗」。
2. **一次命中在协议里是两个 sync 块**（一块 `damage` 未截断真伤害、一块 `hp_change`/`hp_after`
   实扣）。导出时**按目标合并成一行**，否则按行数算段数会翻倍（实测 4568 vs 2284）。
3. **技能栏（`et=35`）的 id 在 200xxxxx 段是 ×100 的**（栏 `20028800` ↔ 表内 `200288`）。
   跨源比较前先归一（`id >= 1e7 ⇒ id / 100`）。
4. **注意时间语义**：`cast` 行上的 `energyAfter` 是**施放时刻**的值，不是回合末；回合末还有
   回复/其它结算。跨源比较能量前先对齐时点，否则会得到「引擎不扣能」这类假结论。
5. **簇号映射以事件流自带的 `actor`/`target` 为准**，不要用「槽位编码 1..6 / 401..406」
   自行反推——roster 内序未必与编码同序，替补会错位。

本地参考实现与自检：

```bash
python -I tools/proofs/build_events_full.py   # 从原始帧导出全量事件（events_full.jsonl）
python -I tools/proofs/run_all.py             # 全部验证闸（对拍 / 纯协议断言 / DOT / 治疗）
```

## 6. 不要做的事

1. 在 UI 层写业务逻辑（战斗 / 伤害 / AI 必须在 Rust Core）。
2. 各端复制同一份业务实现（契约单一真相源）。
3. 试图补全 `core/protocol-wire/src/{crypto,be21}.rs` 的占位实现，或在 Issue/PR 里贴私有实现。
4. 以「对齐某个历史端」为由，移除或降级新架构已有能力。

### 工程红线（引擎 / 验证协作）

涉及引擎、验证、评测的贡献，这四条是硬约束，也是 review 的判据：

5. **前向模型只认本仓 Rust 引擎**——不要自养第二台引擎再拿它来对拍，否则对拍的对象是你自己，结论没有意义。
6. **拿猜测当证据**——只有「输入完全已知」的帧才允许判引擎错，其余的进 drift 或 UNVERIFIED，不许拿猜测当证据。
7. **输出没有分母的百分比**——0/0 也是数字；结论必须带分母。
8. **隐掉数据前提**——不是所有配置都由数据直接给出（输入常常是候选集，不是确定值），写结论时把前提说清楚。

## 7. 决策与记录

- 架构级改动先写 ADR（`docs/adr/`），再落码。
- 用户/评审纠正沉淀到 `docs/corrections/`（按功能域拆分）。

## 8. 提问与报 bug

- 报 bug 请附：端 + 版本（`BUILD_INFO.json` 的 build id）+ 复现步骤 + 日志路径。
- 安全漏洞不要开公开 Issue，见 [`SECURITY.md`](SECURITY.md)。
