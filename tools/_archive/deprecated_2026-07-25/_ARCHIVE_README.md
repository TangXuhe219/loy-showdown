# 已归档脚本说明

> 归档日期：2026-07-25
> 归档操作：family_id 维护流程统一化清理

以下脚本已从 `tools/` 根目录归档至此目录。它们在 v37 ID 策略重构后
（主键 `id` → `form_uid`，进化链字段 `evolves_from_id` → `evolves_from_uid`）
**已无法在当前 schema（v41+）上运行**，且功能已被 `rebuild_family_id_global.py`
完全取代。仅保留作为历史参考。

---

## 1. fix_evo_chain_comprehensive.py（约 500 行）

- **废弃日期**：2026-07-25
- **废弃原因**：使用 v37 之前的旧字段 `evolves_from_id`（INT）和 `id`（INT 主键），
  在 v37+ 数据库上执行会报 `no column named evolves_from_id` 错误，**已完全失效**。
  该脚本原本用于一次性修复 `evolves_from_id` + `evolution_stage` + `family_id` 三字段。
- **替代方案**：`tools/rebuild_family_id_global.py`（全局重算 family_id，按图鉴顺序排列）
- **历史价值**：保留了 v37 重构前进化链修复的完整逻辑，可供未来类似全字段修复参考。

---

## 2. fix_evo_chain_348.py（约 1400 行）

- **废弃日期**：2026-07-25
- **废弃原因**：只修复 pokedex_no 348-440 范围的 `family_id`（针对当时
  `backfill_fk_v37.py` 步骤4 依赖 `petbase_id` 解析 `form_uid` 失败导致的局部问题）。
  范围有限，且未重新导出 `pets.json`，导致 App 重导时修复值被覆盖。
  已被 `rebuild_family_id_global.py`（全局重算，覆盖所有 pokedex_no）取代。
- **替代方案**：`tools/rebuild_family_id_global.py`
- **历史价值**：记录了 v37 重构过程中 `form_uid` 解析失败的局部修复策略，
  以及"修复种子库后必须重新导出 pets.json"这一教训的来源。

---

## 3. fix_evolution_stage.py（约 220 行）

- **废弃日期**：2026-07-25
- **废弃原因**：使用 v37 之前的旧字段 `evolves_from_id`（INT）和 `id`（INT 主键）
  递归计算 `evolution_stage`，在 v37+ 数据库上**已完全失效**。
- **替代方案**：目前无直接替代。如需修复 `evolution_stage`，应基于
  `evolves_from_uid` 链重写新脚本（可参考 `rebuild_family_id_global.py` 的
  并查集实现）。`evolution_stage` 的修复逻辑未来可整合到
  `rebuild_family_id_global.py` 作为扩展阶段。
- **历史价值**：保留了 `evolution_stage` 修复规则（非 leader: parent_stage+1；
  leader: max(default/variant)+1）的算法实现，可供未来重写参考。

---

## 4. fix_leader_stage.py（约 130 行）

- **废弃日期**：2026-07-25
- **废弃原因**：使用 v37 之前的旧字段 `id`（INT 主键），在 v37+ 数据库上
  **已完全失效**。且其功能（修复 leader 形态的 evolution_stage）已被
  `fix_evolution_stage.py` 的通用版覆盖（后者同时修复 default/variant/leader）。
- **替代方案**：同 `fix_evolution_stage.py`，目前无直接替代，需基于
  `form_uid` 重写。
- **历史价值**：保留了 leader 形态 `evolution_stage = max(default/variant) + 1`
  规则的最早实现，该规则已在项目硬约束中固化（见 project_memory.md）。

---

## 维护说明

**family_id 的唯一权威脚本**：`tools/rebuild_family_id_global.py`

该脚本使用并查集算法（`evolves_from_uid` 链 + 同 `pokedex_no` 兜底合并）重新分组，
按 `min(pokedex_no)` 升序分配 `family_1..family_N`，确保：
1. 所有 family_id 为 `family_N` 标准格式
2. 同 pokedex_no 的所有形态（default/variant/leader）归入同一家族
3. family_id 编号连续且按图鉴顺序排列

**维护流程**（修改 `evolves_from_uid` 后必须执行）：
```
1. python tools/rebuild_family_id_global.py --dry-run   # 预览
2. python tools/rebuild_family_id_global.py              # 修复种子库
3. python tools/export_db_to_packet_v37.py --force --no-apply-diffs  # 重新导出 pets.json
4. 复制 loy_pack_workspace/active_pack/pets.json → assets/seed_data/pets.json
5. python tools/sync_seed_to_runtime.py                  # 同步运行时库
```
