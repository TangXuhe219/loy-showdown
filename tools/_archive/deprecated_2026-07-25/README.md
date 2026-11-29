# 已归档脚本说明（ZIP 数据包链路完全弃用改造 · 阶段 F）

> 归档日期：2026-07-25
> 归档操作：ZIP 数据包链路完全弃用改造（阶段 F）—— 清理所有依赖 ZIP 打包/检查/调试的工具脚本
> 改造背景：项目已从「单 ZIP 数据包（active_pack.zip）」架构迁移到「JSON 直传服务器 + R2 对象存储」架构，
> active_pack.zip 不再生成，所有围绕 ZIP 的打包、归档、检查、调试脚本均失去用途。

本目录还包含同日另一次归档操作（family_id 维护流程统一化清理）的脚本，
详见同目录 [`_ARCHIVE_README.md`](_ARCHIVE_README.md)。

---

## 1. publish_pack_release.ps1

- **原始位置**：`tools/publish_pack_release.ps1`
- **归档日期**：2026-07-25
- **脚本职责**：PowerShell 发布流程脚本。校验 `active_pack` 目录中的
  `manifest.json/pets.json/skills.json/type_chart.json` 四件套，按版本号打包为
  `loy_showdown_v{ver}_{version}.zip` 发布包，并部署到对战服务器 `packs/` 目录。
- **归档原因**：ZIP 打包流程已完全弃用。新架构下数据包不再打成 ZIP，而是由
  `export_db_to_packet_v37.py` 导出 JSON 文件后，通过 `sync_to_server.py` 直接上传
  JSON 到服务器 + R2，客户端走文件级增量热更新。
- **替代方案**：`tools/sync_to_server.py`（JSON 上传）+ `tools/export_db_to_packet_v37.py`（导出）
- **历史价值**：保留了 v37 重构前的 ZIP 发布流水线（校验→打包→部署）完整逻辑，
  可供未来若需 reintroduce 打包发布流程时参考。

---

## 2. archive_to_z4.py

- **原始位置**：`tools/archive_to_z4.py`
- **归档日期**：2026-07-25
- **脚本职责**：将 `active_pack.zip` 归档到极空间 Z4 NAS，按版本号命名
  （`active_pack_YYYYMMDD_v{version}.zip`），维护 `archive_manifest.json` 清单，
  支持 SHA-256 完整性校验和重复归档保护。
- **归档原因**：脚本自述「**目前不可用**」（见文件头阶段 1 改造说明）。
  阶段 1 后 `active_pack.zip` 不再生成（`pack_active_pack.py` 已删除），
  此脚本依赖的输入文件已不存在，无法运行。
- **替代方案**：未来如需归档能力，建议改造为归档 `active_pack` 目录（含 JSON 清单）到 Z4，
  或使用 R2 作为长期备份（成本更低，CDN 加速访问）。
- **历史价值**：保留了 ZIP 归档到 NAS 的去重/清单/原子写入设计，可供未来归档方案参考。

---

## 3. check_zip_manifest.py

- **原始位置**：`tools/check_zip_manifest.py`
- **归档日期**：2026-07-25
- **脚本职责**：ZIP 检查工具。读取指定 ZIP 文件（默认
  `loy_showdown_v1_1.0.1.zip`）中的 `manifest.json` 并格式化打印，用于核对发布包内容。
- **归档原因**：ZIP 数据包链路弃用后，不再产出任何 ZIP 文件，该检查工具无输入可用，
  已无用途。
- **替代方案**：如需核对 manifest，可直接查看 `active_pack/manifest.json`（JSON 明文），
  或使用服务器端校验逻辑。
- **历史价值**：极简脚本（11 行），无独立保留价值。

---

## 4. export_db_to_packet.py

- **原始位置**：`tools/export_db_to_packet.py`
- **归档日期**：2026-07-25
- **脚本职责**：v36 旧版数据库导出脚本。将 `loy_showdown.sqlite` 中的
  `pet_forms / skills / pet_form_skills` 三张表导出为 Loy Pack Editor 兼容的
  JSON 数据包（schema 6.0，含 manifest/pets/skills/type_chart），支持增量导出
  与 COS 资源清单。
- **归档原因**：基于 v36 及之前的数据库 schema，v37 ID 策略重构后
  （主键 `id` → `form_uid`，进化链字段 `evolves_from_id` → `evolves_from_uid`）
  已无法在当前 schema 上运行，功能已被 `export_db_to_packet_v37.py` 完全替代。
- **替代方案**：`tools/export_db_to_packet_v37.py`（核心导出脚本，适配 v37+ schema）
- **历史价值**：保留了 schema 6.0 的导出字段映射与增量哈希对比机制，
  该增量导出思想已被 v37 版本继承并演进。

---

## 5. migrate_pack_to_data.py

- **原始位置**：`tools/migrate_pack_to_data.py`
- **归档日期**：2026-07-25
- **脚本职责**：一次性数据迁移脚本（阶段 1 ZIP 弃用）。将旧架构
  `pack_families + pack_versions` 两表的 JSON 字段迁移到新架构 `data_versions` 单表，
  可选上传 JSON 到 R2 对象存储，并激活新版本。具备幂等性与自动备份。
- **归档原因**：一次性迁移脚本，`pack_versions → data_versions` 的迁移已全部完成，
  旧表已废弃，该脚本不会再被调用。
- **替代方案**：无（迁移已完成，无需替代）。日常数据版本管理由
  `sync_to_server.py` + 服务端 `data_versions` 表承担。
- **历史价值**：记录了 ZIP 弃用阶段 1 的核心数据迁移逻辑（含备份、回滚、R2 首同步），
  是架构演进的关键节点凭证，建议长期保留。

---

## 6. check_manifest.dart

- **原始位置**：`tools/check_manifest.dart`
- **归档日期**：2026-07-25
- **脚本职责**：Dart 编写的 ZIP 调试工具。依赖 `package:archive/archive.dart`，
  解码指定 ZIP 文件（默认 `loy_showdown_v1_1.0.1.zip`），定位并格式化打印其中的
  `manifest.json`；若未找到则列出 ZIP 内全部文件清单。
- **归档原因**：纯粹用于调试 ZIP 包内 manifest 内容。ZIP 链路弃用后不再产出 ZIP，
  该工具无输入可用，已无用途。
- **替代方案**：如需核对 manifest，可直接查看 `active_pack/manifest.json`（JSON 明文）。
- **历史价值**：保留了 Dart 端读取 ZIP 的示例代码，可供未来 Dart 侧若需处理
  归档压缩包时参考。

---

## 保留脚本（未归档，仍在 tools/ 根目录）

以下脚本虽与数据发布链路相关，但不依赖 ZIP，仍在使用，**未归档**：

| 脚本 | 用途 | 保留原因 |
|---|---|---|
| `export_db_to_packet_v37.py` | v37+ schema 数据库导出 | 核心导出脚本，当前架构在用 |
| `sync_to_server.py` | JSON 文件上传到服务器 + R2 | 新架构上传脚本，当前在用 |
| `generate_check_update_json.py` | 生成静态 check_update.json | 客户端检查更新入口，当前在用 |
| `pack_config.json` | 发布/导出配置 | 配置文件，当前在用 |
| `check_manifest.ps1` | manifest 检查（PowerShell） | 不依赖 ZIP，直接检查 JSON 文件 |
| `check_manifest.py` | manifest 检查（Python） | 不依赖 ZIP，直接检查 JSON 文件 |

---

## 维护说明

ZIP 数据包链路完全弃用后，数据发布链路为：

```
export_db_to_packet_v37.py  →  active_pack/*.json  →  sync_to_server.py  →  服务器 + R2
                                                                         ↓
                                                            generate_check_update_json.py
                                                                         ↓
                                                              客户端 check_update 入口
```

如未来需要重新引入打包/归档能力，可参考本目录归档脚本的设计思路
（特别是 `archive_to_z4.py` 的去重清单机制与 `publish_pack_release.ps1` 的校验流程）。
