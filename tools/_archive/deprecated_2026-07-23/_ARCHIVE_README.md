# 已归档脚本说明

> 归档日期：2026-07-23
> 归档操作：Phase 4 tools/ 脚本组织清理

以下脚本已从 `tools/` 根目录归档至此目录。它们不再活跃维护，
仅保留作为历史参考。如需查看原始实现，可直接阅读归档文件。

---

## 1. update_and_download.py（1864 行）

- **废弃日期**：2026-07-16
- **废弃原因**：原 Bwiki 抓取主脚本，职责过重（网络请求 + HTML 解析 + DB 写入 + 资源下载混在一个文件中）。已按职责拆分为 3 个独立模块。
- **替代方案**：
  - `tools/bwiki_common.py` — Bwiki 抓取共享模块（网络请求/HTML 解析/命名归一化/属性映射/DB 工具）
  - `tools/update_bwiki_data.py` — Bwiki 核心数据抓取（精灵/技能/关联数据，三模式 dry-run/confirm/check-missing）
  - `tools/update_bwiki_assets.py` — Bwiki 资源下载（精灵立绘/头像/技能图标/属性图标）
  - `tools/bwiki_cache.py` — Bwiki 数据缓存管理器（dry-run 阶段缓存，confirm/assets 阶段复用）
- **历史价值**：保留了原始 Bwiki 抓取逻辑的完整演化记录，包含从单脚本到多模块拆分的设计决策痕迹。

---

## 2. download_skill_icons.py（241 行）

- **废弃日期**：2026-07-16（approx.）
- **废弃原因**：技能图标下载功能已整合到 `update_bwiki_assets.py` 的 `--only skills` 子命令中，此独立脚本不再需要。
- **替代方案**：`python tools/update_bwiki_assets.py --only skills`
- **历史价值**：无特殊价值，逻辑已完全被替代脚本覆盖。

---

## 3. add_gather_energy_skill.py（168 行）

- **废弃日期**：2026-07-16（approx.）
- **废弃原因**：历史一次性脚本，用于添加 `is_common` 字段 + "聚能"技能入库。现在 `is_common` 字段由数据包导入时自动写入（`LightweightPacketImporter` 在导入 skills.json 时根据 `is_common` 字段自动设置），"聚能"作为通用技能已在种子数据中。
- **替代方案**：无（功能已内化到数据包导入流程）
- **历史价值**：记录了"通用技能"（is_common）概念引入时的数据库迁移过程。

---

## 4. backfill_trait_uid_v37.py（211 行）

- **废弃日期**：2026-07-23
- **废弃原因**：v37 ID 策略重构 T3.4-post 阶段的一次性修复脚本，用于回填 36 条缺失 `trait_uid` 的 `pet_forms` 行。该修复已完成，所有 `pet_forms` 行的 `trait_uid` 已 100% 非空，此脚本不再需要。
- **替代方案**：无（一次性修复已完成）
- **历史价值**：记录了 v37 重构过程中 trait_uid 回填的策略（同精灵回填 + 未知特性兜底），可供未来类似数据修复参考。
