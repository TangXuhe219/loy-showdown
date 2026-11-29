"""loy_showdown 校准数据流水线开发机工具集。

包含：
- batch_schema：批对象格式契约（App/Worker/Puller 三方对齐）。
- ledger：进度账本（幂等拉取 / 续标 / 本地 GC）。
- sample_puller：从 R2 或本地 drop 拉批 → 解压 → 写账本 → 拉后立删。
- pack_local_batch：本地打包测试工具（模拟 App+Worker 产出，便于无 R2 端到端测试）。
"""
