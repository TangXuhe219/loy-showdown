# tools/release — 发布清点工具（ADR-232）

回答两个问题：

1. 自上次发版以来，**每个平台**还差哪些构建 / 迁移 / 发布动作；
2. 哪些变更路径没被规则覆盖（会导致漏项）。

## 快速使用

```bash
python tools/release/impact.py                     # 默认：最新 full 快照 -> HEAD，输出 Markdown
python tools/release/impact.py --format summary    # 一屏摘要（给 checkpoint / 人工扫）
python tools/release/impact.py --format json       # 机器可读（给后续生成器）
python tools/release/impact.py --since 2026-10-27  # 手工统一基线（ref / 短 sha / 日期）
python tools/release/impact.py --release 20261026  # 指定发版锚点
python tools/release/impact.py --explain core/battle-core/src/lib.rs
python tools/release/impact.py --validate          # 校验快照 + 规则表
python tools/release/impact.py --check             # 未归类 / 缺 trailer 非零退出
```

## 基线怎么选

`deploy/releases/*.json` 里每个平台单独记「最近一次已部署的 commit」。
脚本对每个平台取该端最新的已部署快照作为 diff 基线；没有快照的端回退到最新
`kind=full`，并在输出里标「回退」。

这是关键：服务端、Web、Admin、Android、Windows 的已部署版本通常不同，
**不能用同一个发版 HEAD**。例如 2026-10-30 时服务端基线是 10-29 冒烟镜像、
Web 是 10-27 文案修复、Android 还是 10-26 全量包。

## 生成按平台视图（P1）

```bash
python tools/release/gen_release_views.py          # 生成/覆盖 docs/deploy/generated/
python tools/release/gen_release_views.py --check  # 只校验产物是否过期
```

输入 = `impact.py` 的 JSON + `docs/deploy/release-ledger/*.md` +
`docs/规划_Android对齐欠账清单_v1.md`（只聚合，不复制正文）。

产物：

- `docs/deploy/generated/总览.md`
- `docs/deploy/generated/待部署_<平台>.md`
- `docs/deploy/generated/遗留待办_<平台>.md`

`docs/deploy/generated/` 为 **GENERATED，禁止手改**；checkpoint 会自动重生成并入库。

## 部署验证（P2）

```bash
python tools/release/verify.py            # 执行只读谓词并写 docs/deploy/generated/验证结果.md
python tools/release/verify.py --list     # 列出检查项
python tools/release/verify.py --only android
python tools/release/verify.py --allow-unverified   # CI：unverified 不失败
```

- http 只发 GET；command 只跑仓库内 python 只读脚本；manual 只提示不执行。
- 动态 URL 做了 SSRF 防护：https + host 白名单 + 解析后公网 IP 校验 + 固定 IP 连接
  （防 DNS rebinding）+ 不跟随重定向。
- `expect_snapshot` 的期望值来自 `deploy/releases/` 中该端最新已部署快照，避免硬编码漂移。
- **UNVERIFIED 不是 PASS**；退出码 0=全过 / 2=有失败 / 3=仅 unverified。
- 发版前必须跑 `verify.py`；FAIL 先查生产，unverified 项人工确认。

## 发版前置单命令（RM-OPS-007）

```bash
python tools/release/preflight.py                # 四步串检，一个退出码
python tools/release/preflight.py --list         # 只列步骤定义
python tools/release/preflight.py --skip views   # 跳过某步（如重新生成产物后复跑）
python tools/release/preflight.py --verbose      # 打印每步完整输出
python tools/release/preflight.py --selftest     # 负例自证（注入假步骤验证 exit 闸）
```

步骤：`impact.py --check` → `verify.py` → `gen_release_views.py --check` → `plan.py --selftest`
（全部执行不 fail-fast，一次看全所有红）。子进程一律 `-X utf8`——GBK 控制台会把
`⇒` 等字符打崩成假红（plan.py --selftest 2026-11-20 实证）。

退出码：0 = 就绪（WARN 不阻断）；1 = 有 FAIL；2 = 用法错误。
仅 verify 的 exit 3（只有 UNVERIFIED）降为 WARN——人工确认是人做的，不是命令做的。

## 自动化心跳告警（RM-OPS-007）

```bash
python tools/release/heartbeat.py                     # 痕迹停摆 + 构建停滞，exit 1=有告警
python tools/release/heartbeat.py --json              # 机器可读
python tools/release/heartbeat.py --selftest          # 负例自证（临时目录夹具）
```

两类检查：

- **痕迹停摆（M3）**：`tools/bwiki_update.log`（每周一 04:30，上限 216h）、
  `tools/errors/out/latest.json`（每天 19:30，上限 26h）。痕迹缺失 = 告警（缺失≠健康）。
- **构建停滞（M1）**：扫 `_loy_build/artifacts/*/BUILD_INFO.json`，commit 不在
  `deploy/releases/` 且构建于最新发版记录之后、超过 3 天（`--max-build-age-days` 可调）→ 告警。

告警渠道：退出码 + 控制台 + `tools/heartbeat.log`；设 `LOY_HEARTBEAT_WEBHOOK_URL`
（https 公网校验，SSRF 红线）推企微，未配置时明说「仅落本机」。

计划任务（本机创建需提权，脚本已自提权，UAC 点一次）：

```bash
tools/release/register_loy_scheduled_tasks.cmd
# 注册 loy-bwiki-training-ref（每周一 04:30，ADR-093，2026-11 实证曾静默消失）
# 注册 loy-heartbeat（每天 09:10，跑 run_heartbeat.cmd，告警时弹窗）
```

## 新增一次部署事件

见 `deploy/releases/README.md`。回填历史必须 `reconstructed: true` + `source`；
只记录**实际部署过**的平台。

## 新增一条待办

见 `docs/deploy/release-ledger/README.md`。一条一文件、append-only；`done`/`cancelled`
保留文件不删，生成视图自动隐藏。

## 维护

- 新增顶层目录 / 新平台产物 → 同步 `deploy/release_impact.yaml`；
- 规则表腐烂的唯一探针是输出的「未归类路径」区，`--check` 可接闸；
- 动作按 `steps` 聚合；同一端多条规则命中同一 step 只输出一条，触发原因逐条列在下面；
- 工作区未提交的部署相关文件单列告警，**不计入**待部署表（发版前必须先归位）。

## 退出码

| 工具 | 码 | 含义 |
|---|---|---|
| `impact.py` | 0 | 正常 |
| `impact.py` | 2 | 存在未归类路径 |
| `impact.py` | 3 | 部署相关提交缺 `Deploy:` trailer（仅 `enforce_since` 之后） |
| `impact.py` | 4 | 配置 / git 错误 |
| `impact.py` | 5 | 快照或规则表校验失败 |
| `verify.py` | 0 | 全部 PASS（或无 unverified） |
| `verify.py` | 2 | 有 FAIL |
| `verify.py` | 3 | 仅 UNVERIFIED（未加 `--allow-unverified`） |
| `verify.py` | 4 | 配置错误 |
| `gen_release_views.py` | 0 | 已生成 / `--check` 最新 |
| `gen_release_views.py` | 1 | `--check` 发现过期 |
| `gen_release_views.py` | 4 | 输入错误 |
| `preflight.py` | 0 | 发版前置就绪（WARN 不阻断） |
| `preflight.py` | 1 | 有 FAIL |
| `preflight.py` | 2 | 用法错误 |
| `heartbeat.py` | 0 | 心跳健康、无停滞构建 |
| `heartbeat.py` | 1 | 有告警（痕迹停摆 / 构建超期未发版） |

设计依据：`docs/adr/ADR-232-发布清点体系_发版锚点与部署影响自动推导.md`。
