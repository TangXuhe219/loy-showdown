# tools/roadmap → 已迁出

路线图工具已迁出至共享仓 **roadmap-kit**（`D:\VScodeWorkspace\roadmap-kit`），服务于多项目（本仓 + LoungeKitten 等）。见条目 `RM-ARCH-005` 与 `docs/adr/ADR-307/318/328`（机制定义不变）。

本仓数据不动：`docs/roadmap/`（items / tracks / milestones / rank-log / landings）原样保留，是工具的单一真相源。

## 新命令对照（全部加 `--root`，默认从 cwd 向上发现）

```bash
# 生成 / 校验 / 发号 / 落账 / 会话关联（原 tools/roadmap/ 的全部能力）
python D:/VScodeWorkspace/roadmap-kit/roadmap/gen.py            # 在本仓根执行，自动发现
python D:/VScodeWorkspace/roadmap-kit/roadmap/check.py --strict
python D:/VScodeWorkspace/roadmap-kit/roadmap/next_id.py --new --track OVL --title "..." --evidence ... --scope "android/**"
python D:/VScodeWorkspace/roadmap-kit/roadmap/landing.py --self-test

# 看板：一个服务、多项目 tab（本仓是 tab 之一）
python D:/VScodeWorkspace/roadmap-kit/roadmap/serve.py

# 触点发现（--base/--files 用法不变）
python D:/VScodeWorkspace/roadmap-kit/roadmap/touch.py
```

`tools/verify/plan.py` 对 common 的引用已改指新仓（`ROADMAP_KIT_DIR` 环境变量可覆盖默认路径）。
