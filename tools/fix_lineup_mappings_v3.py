"""W-2 形态映射补全 v3 清单（ADR-225 §8 W-2 / DBT-DATA-018 2026-10-29 增补）。

> ⚠️ **2026-10-29 用户纠正后的修订（D1 已执行）**：本文件首案里「补建『悲鸣的样子』形态行」
> 一步**已撤回**。用户口径「从来没有听说过 3728 悲鸣这个形态，大概是测试的数据」；复核 pak
> `PETBASE_CONF` 证实它是**成族 9 行（3720~3728）非玩家可见变体**（三条完整进化链、逐级
> `degenerate_pet_id`、全部无 `pictorial_book_id`、无 legal 标记、无立绘），与「被噩梦侵蚀的
> 样子」(3480)、「首领形态」(4093) 同类 = 剧情/敌人/未投放数据。**缺这一行才是对的。**
> 处置 D1 = 三库删除该 `pet_forms` 行 + `game_pet_id_maps` 3728 映射，并重跑
> `tools/export_server_conf_map.py`（entries 576→575）。**3602→默认形态 的串号修复保留**
> （那半边判据正确）。详见 ADR-225 §8 W-2 修订与 `docs/数据债台账.md` 更正块。
>
> 判据（新增，防复发）：`PETBASE.form` 非空 **且** `pictorial_book_id` 为空 ⇒ **不得**创建
> 玩家面形态行（只能映射到基础形态或留空）。**不要用 `legal_petbase` 作判据**——帕尔萨斯/
> 迪莫/里奥/凡雀等真实精灵该值也为 null（见 `tools/backfill_is_player_version.py` 结论）。

首案 3602 炽心勇狮（2026-10-29 对照实验生产库 + pak PETBASE_CONF 权威实证）：
- 实战 0x132c 名单 confId 3602 = 炽心勇狮**默认形态**（PETBASE id=3602，legal_petbase=1、
  无 form 字段；三库 pet_forms 默认行 game_pet_id 已=3602，map 面缺行）；
- 原库 game_pet_id_maps 唯一映射 3728 → 默认行 = 串到**非玩家可见变体**（原判「双重缺失」）
  已作废：variant 侧不该有玩家面形态行 ⇒ 只修「3602 → 默认行」这一条。

修复（三库幂等，随 fix_lineup_mappings_seed_faces.py 执行）：
1. map 插入 3602 → 默认行 359a373d7329940b（**保留**）；
2. ~~map 3728 重指 → 新建「悲鸣的样子」行~~（**已撤回**，见文件头修订）。
"""
from __future__ import annotations

SKILL_MAP_FIXES: list = []

# (game_base_conf_id, pet_name, form_name, form_uid) —— 与 v2 四元组同形
# 仅保留 3602→默认（串号修复）；3728（悲鸣的样子）已于 2026-10-29 D1 撤回：
# 那是非玩家可见变体，不该有玩家面形态行（见文件头修订）。
PET_MAP_FIXES = [
    (3602, '炽心勇狮', '', '359a373d7329940b'),
]

# 缺失形态行补建清单：主脚本在映射修复前执行（行已存在则采纳现 uid，禁止重复插入）
# fields 只收录有据字段；未列出的列一律保持 NULL（不抄模板行，L1-019）。
#
# 2026-10-29 D1：原「悲鸣的样子」条目已删除（非玩家可见变体，用户纠正）。
# 新增条目前置条件（硬性）：该形体在 PETBASE 中 `pictorial_book_id` 必须存在；
# 缺失 ⇒ 不建玩家面形态行（只能把 conf 映射到基础形态）。
MISSING_FORM_ROW_FIXES: list = []
