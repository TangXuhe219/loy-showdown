## 改了什么

<!-- 一句话说明这个 PR 做了什么 -->

## 为什么

<!-- 关联的需求 / 缺陷 / ADR / 用户反馈；没有背景的 PR 会被要求补充 -->

## 影响面

- [ ] 端：Android / Web / Windows / HarmonyOS / 服务端 / Core / 工具
- [ ] 契约（字段 / 枚举 / 哨兵值）是否变化？若变化，是否走 ADR 并同步各端？
- [ ] 数据口径是否变化？若变化，是否登记到 `docs/数据债台账.md`？

## 验证证据

<!-- 没有证据的 PR 视为未完成。至少给一项： -->

- 单测 / 闸：`python -I tools/guards/run_gates.py` 结果
- 引擎 / 契约类改动：附相关 crate 全量测试输出（如 `cargo test -p battle-core`；公开 CI 只跑可构建子集）
- 车·站：`python tools/verify/plan.py --list` 中对应条目 + 判据 + 证据路径
- 实机 / 线上：截图、日志路径、指标前后对比
- 出包：`_loy_build/artifacts/...` 路径 + `BUILD_INFO.json` 的 commit

## 检查清单

- [ ] 业务逻辑在 Rust Core，UI 只渲染
- [ ] 未提交任何凭据、构建产物、大二进制
- [ ] 相关文档已同步（ADR / corrections / 注册表 / 功能概览）
- [ ] 没有用 `git add -A` 夹带无关文件
- [ ] 回滚方式已写明（revert 是否安全 / 是否需要数据回滚）

## 回滚

<!-- 直接 revert 即可？还是需要额外步骤（数据迁移 / 配置回退）？ -->
