"""Android 资源拼音映射表生成器。

Android 端 assets 通过 build.gradle.kts 的 `assets.srcDir("../../assets")` 直接引用
项目根 assets/ 目录，图片文件已全部在 APK 内；但 Kotlin 拼音映射表（PetAssetMap /
SkillAssetMap）此前是手工维护的极小子集（精灵 10 条 / 技能 22 条），导致绝大多数
精灵立绘与技能图标在 Android 上回退为首字占位。

本脚本生成完整 Kotlin 映射（L2-012 单一真相源，Kotlin 表为派生物）：

| Kotlin 文件 | 真相源 | 规则 |
|---|---|---|
| PetAssetMap.kt | Dart petSpriteAssetMap | `{精灵名}\|default\|` → JL_{拼音}（Android 按名称查 default 形态立绘） |
| SkillAssetMap.kt | Dart skillPinyinMap | {技能名} → {拼音}（JN_{拼音}.png） |
| PetHeadAssetMap.kt | Dart petHeadAssetMap | `{精灵名}\|default\|` → headicon_{拼音} |
| PetHeadBigAssetMap.kt | Dart petHeadBigAssetMap | `{精灵名}\|default\|` → headicon_256_{拼音} |
| TraitAssetMap.kt | 新库 traits.icon_id（★2026-09-13 切源） | {特性名} → {拼音}（trait_{拼音}.webp） |

特性图标切源说明（2026-09-13）：
- 原先 `TraitAssetMap` 由冻结 Dart 端 `traitPinyinMap` 派生，但那是**历史遗留**——
  根因是迁移脚本 `migrate_v69_to_rust.py` 曾漏迁 `traits.icon_id` 列，导致新库无图标
  字段、Android 只能退回 Dart 映射表；而 Dart 表仅 240 条，缺 51 条（其中 35 条被
  `pet_forms.trait_name` 实际引用），这些特性在 Android 上图标空缺。
- 现 `seed_rust.db.traits.icon_id` 已补齐（243/243 非空，为 Dart 表的无损超集：
  共同键 192 条逐值一致），故改为**从新库派生**，Dart 表不再是特性图标的真相源。
- 用法：拼音 = `icon_id` 去目录 → 去 `trait_` 前缀 → 去扩展名。

路径说明（2026-08-31 修正）：
- Dart 真相源位于参考端仓库 `loy_showdown_reference/lib/data/pet_asset_map.dart`
  （Flutter 参考端冻结，本脚本只读不写）；主仓库无 lib/ 目录。
- Kotlin 输出到 `android/core/data/.../core/data/constants/`（实际消费位置，
  旧脚本误指向 `android/app/.../app/data/constants/`，导致 core 模块映射表长期缺失/过时）。

用法：
    python tools/sync_android_asset_maps.py        # 生成 5 个 Kotlin 映射文件

✅ 符合 L1-008（资源路径集中）、L2-012（真相源单一，副本为派生物）
"""
import os
import re
import sqlite3
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bwiki_common import PROJECT_ROOT  # noqa: E402

# Dart 真相源在参考端仓库（Flutter 冻结，只读引用）
MAP_DART = os.path.normpath(os.path.join(
    PROJECT_ROOT, '..', 'loy_showdown_reference', 'lib', 'data', 'pet_asset_map.dart',
))
# 特性图标真相源：新架构权威库（Rust schema）
DB_SEED_RUST = os.path.join(PROJECT_ROOT, 'assets', 'seed_data', 'seed_rust.db')
ANDROID_CONSTANTS = os.path.join(
    PROJECT_ROOT, 'android', 'core', 'data', 'src', 'main', 'java',
    'com', 'loyshowdown', 'core', 'data', 'constants',
)


def parse_map(map_name: str) -> dict[str, str]:
    with open(MAP_DART, 'r', encoding='utf-8') as f:
        src = f.read()
    m = re.search(
        r'const Map<String, String> {} = \{{(.*?)\n\}};'.format(map_name),
        src, re.S,
    )
    if not m:
        print(f'[ERROR] 未找到 {map_name}')
        sys.exit(1)
    return dict(re.findall(r"'([^']+)': '([^']+)'", m.group(1)))


def parse_trait_map_from_db(db_path: str) -> dict[str, str]:
    """从新库 `traits.icon_id` 派生 {特性名: 拼音}（特性图标唯一权威源）。

    `icon_id` 形如 `assets/images/icons/traits/trait_{拼音}.webp`；
    拼音 = 取文件名 → 去 `trait_` 前缀 → 去扩展名。
    与 Android `TraitIcon` 的 `"images/icons/traits/trait_$pinyin.webp"` 拼接口径互为逆运算。
    """
    if not os.path.exists(db_path):
        print(f'[ERROR] 未找到新库：{db_path}')
        sys.exit(1)
    conn = sqlite3.connect(db_path)
    try:
        rows = conn.execute(
            "SELECT name, icon_id FROM traits WHERE icon_id IS NOT NULL AND icon_id != ''"
        ).fetchall()
    finally:
        conn.close()
    out = {}
    for name, icon_id in rows:
        base = os.path.basename(icon_id)
        pinyin = base[len('trait_'):] if base.startswith('trait_') else base
        pinyin = os.path.splitext(pinyin)[0]
        if name and pinyin:
            out[name] = pinyin
    return out


def default_entries(entries: dict[str, str]) -> dict[str, str]:
    """提取 `{精灵名}|default|` 条目 → {精灵名: 文件名}。"""
    out = {}
    for key, value in entries.items():
        if key.endswith('|default|'):
            out[key[:-len('|default|')]] = value
    return out


def write_kt(
    object_name: str,
    doc: str,
    entries: dict[str, str],
    method_name: str = 'get',
    strip_prefix: str = '',
    keep_3d_key: bool = False,
    source_desc: str = 'lib/data/pet_asset_map.dart + seed 派生补录层（tools/asset_map_seed_overlay.py）',
) -> str:
    """生成 Kotlin 映射对象。

    [keep_3d_key]=True 时保留 `{精灵名}|{form_type}|{form_name}` 三维 key
    （对齐 Flutter pet_asset_map.dart），并生成两个查找方法：
      - `{method_name}(name)`：查 default 形态（兼容旧调用，如队伍槽位仅知名称）
      - `{method_name}(name, formType, formName)`：精确匹配三维 key，查不到回退 default

    [source_desc] 写入生成文件头注释，标注该表的真相源（Dart 映射表 / 新库 traits.icon_id）。
    """
    lines = [
        'package com.loyshowdown.core.data.constants\n',
        '\n',
        '/**\n',
        f' * {object_name} —— 由 tools/sync_android_asset_maps.py 从\n',
        f' * {source_desc} 自动生成，禁止手改。\n',
        f' * {doc}\n',
        ' */\n',
        f'object {object_name} {{\n',
        '\n',
        '    /** 名称 → 文件名 */\n',
        '    private val map = mapOf(\n',
    ]
    for key in sorted(entries):
        # Kotlin 字符串转义（键与值均需转义，防引号/反斜杠破坏字符串字面量）
        k = key.replace('\\', '\\\\').replace('"', '\\"')
        v = entries[key]
        if strip_prefix and v.startswith(strip_prefix):
            v = v[len(strip_prefix):]
        v = v.replace('\\', '\\\\').replace('"', '\\"')
        lines.append(f'        "{k}" to "{v}",\n')
    lines.extend([
        '    )\n',
        '\n',
    ])
    if keep_3d_key:
        # 注意：Kotlin 字符串模板含 $，不能用 Python f-string 直接拼接，需普通字符串
        lines.append('    /** 按 default 形态查找（兼容旧调用：仅知精灵名称的场景）。查不到返回 null。 */\n')
        lines.append(f'    fun {method_name}(name: String): String? = map["')
        lines.append('$name|default|"]\n')
        lines.append('\n')
        lines.append('    /** 按「名称|形态类型|形态名」三维 key 精确查找，查不到回退 default 形态。 */\n')
        lines.append(f'    fun {method_name}(name: String, formType: String?, formName: String?): String? =\n')
        lines.append('        map["$name|${formType ?: "default"}|${formName ?: ""}"] ?: map["$name|default|"]\n')
        lines.append('\n')
        # 跨形态类型索引（2026-11-06）：广场/分享快照只带 `form_name`、不带 `form_type`，
        # 三维查找无从拼 key（formType 传 null 必落 default）⇒ 卡面把变体画成默认形态
        # （实测：卡瓦重·雪山附近的样子 → 草地绿形态）。本索引忽略 formType、按「名称|形态名」
        # 建表，与 Web `petCatalog.buildHeadFormIndex` 同语义（L1-016 同口径）。
        lines.append('    /**\n')
        lines.append('     * 「名称|形态名」→ 文件名（跨形态类型索引）。\n')
        lines.append('     *\n')
        lines.append('     * 用于快照只有 `form_name`、没有 `form_type` 的场景（广场阵容卡 / 分享阵容小头像）。\n')
        lines.append('     * 默认形态（form_name 为空）不建索引，调用方自行回落 [')
        lines.append(f'{method_name}')
        lines.append('] 的 default 口径。\n')
        lines.append('     */\n')
        lines.append('    private val formNameIndex: Map<String, String> by lazy {\n')
        lines.append('        val idx = LinkedHashMap<String, String>()\n')
        lines.append('        for ((key, file) in map) {\n')
        lines.append("            val parts = key.split('|')\n")
        lines.append('            if (parts.size >= 3 && parts[2].isNotEmpty()) idx["${parts[0]}|${parts[2]}"] = file\n')
        lines.append('        }\n')
        lines.append('        idx\n')
        lines.append('    }\n')
        lines.append('\n')
        lines.append('    /** 按「名称|形态名」跨形态类型查找（形态名空/未命中返回 null，由调用方回落 default）。 */\n')
        lines.append(f'    fun {method_name}ByFormName(name: String, formName: String): String? =\n')
        lines.append('        if (formName.isEmpty()) null else formNameIndex["$name|$formName"]\n')
        lines.append('}\n')
    else:
        lines.extend([
            '    /** 根据名称查找文件名。未找到返回 null。 */\n',
            f'    fun {method_name}(name: String): String? = map[name]\n',
            '}\n',
        ])
    return ''.join(lines)


def main():
    sprite_map = parse_map('petSpriteAssetMap')
    skill_map = parse_map('skillPinyinMap')
    head_map = parse_map('petHeadAssetMap')
    head_big_map = parse_map('petHeadBigAssetMap')
    # 头像映射修正层（2026-10-17 反馈#28，共享实现 tools/head_map_corrections.py）：
    # 冻结 Dart 源部分「形态→头像文件」指向的文件内容与文件名不符，按 wiki 图标
    # 像素审计结论覆写指向；与 sync_web_assets.py 同表同规则（L2-011 单一实现）。
    from head_map_corrections import apply_head_corrections
    # 2026-11-03（B4-8 数据正确性批）：立绘映射同样纳入修正层 —— 用户反馈「武斗酷猫等
    # 首领形态立绘不对」，实证 `JL_wudoukumao_f3158.webp` 内容是魔力猫（肥绿猫+粉蝴蝶结，
    # 与同族 JL_molimao 同源），真武斗酷猫在无后缀 `JL_wudoukumao.webp`（绿武士猫）。
    # 原先「立绘映射经同法核验正确、不在表内」的结论已被证伪。
    n_fixed = apply_head_corrections({
        'petHeadAssetMap': head_map,
        'petHeadBigAssetMap': head_big_map,
        'petSpriteAssetMap': sprite_map,
    })
    if n_fixed:
        print(f'[INFO] 映射修正层: 应用 {n_fixed} 条（tools/data/head_map_corrections.json）')
    # 形态真值图标覆写层（ADR-321 D1/P2）：按 conf 真值图标覆写（与 Web 同表同规则）。
    from head_map_corrections import apply_conf_icon_overrides
    n_conf = apply_conf_icon_overrides({
        'petHeadAssetMap': head_map,
        'petHeadBigAssetMap': head_big_map,
    })
    if n_conf:
        print(f'[INFO] 形态真值图标: 覆写 {n_conf} 条（tools/data/head_icon_by_conf.json）')
    # seed 派生补录层（2026-11-01，共享实现 tools/asset_map_seed_overlay.py）：
    # 冻结 Dart 源无法覆盖之后新增的精灵/形态（云梦豚/长江豚整族无图），按 seed +
    # 文件存在闸补录；与 sync_web_assets.py 同实现同规则（L2-011）。
    from asset_map_seed_overlay import apply_seed_overlay, apply_skill_overlay
    apply_seed_overlay({
        'petSpriteAssetMap': sprite_map,
        'petHeadAssetMap': head_map,
        'petHeadBigAssetMap': head_big_map,
    })
    # 技能拼音补录（2026-11-05：冻结 Dart 源缺新技能 → 图标映射缺失）
    apply_skill_overlay(skill_map)
    # 特性图标改为从新库派生（2026-09-13 切源，Dart traitPinyinMap 不再是真相源）
    trait_map = parse_trait_map_from_db(DB_SEED_RUST)
    print(f'[INFO] TraitAssetMap 源自新库 traits.icon_id: {len(trait_map)} 条')

    # 1. PetAssetMap（全形态立绘；值去掉 JL_ 前缀，组件自行拼接）
    pet_kt = write_kt(
        'PetAssetMap',
        '将精灵名称 + 形态映射为立绘拼音（加载 assets/images/sprites/pets/JL_{拼音}.webp）。',
        sprite_map,
        method_name='getPinyin',
        strip_prefix='JL_',
        keep_3d_key=True,
    )
    # 追加 resolvePinyin（PetForm.spritePinyin 消费）：三维形态映射优先，
    # 其次 DB sprite_url，最后 default 映射。与 PetAssetMap.kt 手改版保持同源，
    # 防止「重跑脚本覆盖形态立绘修复」（2026-09-13 形态立绘修复）。
    resolve_pinyin_kt = (
        '\n'
        '    /**\n'
        '     * 解析立绘拼音：优先三维形态映射，其次 DB 权威 [spriteUrl]，最后 default 映射。\n'
        '     *\n'
        '     * 2026-09-13（形态立绘修复）：新增 [formType] / [formName] 通道，解析顺序调整为\n'
        '     * ① 三维精确 key（`{名}|{形态类型}|{形态名}`）→ ② DB [spriteUrl] → ③ default 映射。\n'
        '     *\n'
        '     * 为什么三维 key 优先于 DB URL：DB `pet_forms.sprite_url` 对 variant 形态是**粗粒度**的\n'
        '     * （多形态共用同一 default 立绘 URL，如圣代甜甜 10 种口味全指向 `JL_shengdaitiantian.png`），\n'
        '     * 而本映射由参考端 `pet_asset_map.dart` 生成、按形态细分到专属拼音（`JL_shengdaitiantian_{口味}`）。\n'
        '     * leader 形态更典型——`sprite_url` 常为空，若只按 default 兜底必然落空（爪子占位）。\n'
        '     *\n'
        '     * DB URL 仍作为次选：用于本映射缺失该精灵（极端兜底）但 DB 存有权威路径的场景。\n'
        '     * 格式多为旧目录 `assets/sprites/pets/JL_{pinyin}.png`（.png 后缀）；Android 实际资源为\n'
        '     * `images/sprites/pets/JL_{pinyin}.webp`，故从 URL 提取字母基名（去目录/扩展名/可选 `JL_` 前缀）。\n'
        '     *\n'
        '     * @param spriteUrl DB 权威立绘路径（可为 null）\n'
        '     * @param petName 精灵名称\n'
        '     * @param formType 形态类型（default / variant / leader；null 按 default 处理，兼容旧调用）\n'
        '     * @param formName 形态名称（可为 null/空串）\n'
        '     */\n'
        '    fun resolvePinyin(\n'
        '        spriteUrl: String?,\n'
        '        petName: String,\n'
        '        formType: String? = null,\n'
        '        formName: String? = null,\n'
        '    ): String? {\n'
        '        // ① 三维精确匹配（variant / leader 专属立绘，如「满月砣|leader|上弦的样子」）。\n'
        '        val exact = map["$petName|${formType ?: "default"}|${formName ?: ""}"]\n'
        '        if (exact != null) return exact\n'
        '        // ② DB 权威 URL 解析拼音（default 形态的主要来源）。\n'
        '        val fromUrl = spriteUrl\n'
        '            ?.substringAfterLast(\'/\')      // JL_dimo.png\n'
        '            ?.substringBeforeLast(\'.\')     // JL_dimo\n'
        '            ?.removePrefix("JL_")          // dimo\n'
        '            ?.let { it.takeIf(String::isNotBlank) }\n'
        '        if (fromUrl != null) return fromUrl\n'
        '        // ③ default 形态回退（未知名返回 null，交调用方爪子占位）。\n'
        '        return map["$petName|default|"]\n'
        '    }\n'
        '}\n'
    )
    # 生成内容以 `}\n` 收尾，替换为 resolvePinyin + 收尾
    pet_kt = pet_kt[:-len('}\n')] + resolve_pinyin_kt

    # 2. SkillAssetMap（技能图标；值即拼音，组件拼接 JN_{拼音}.png）
    # skillPinyinMap 含长描述条目（key 带引号/全角标点，会破坏 Kotlin 字符串），
    # 仅保留真实技能名条目：无 ASCII 引号/标点且长度 ≤ 12。
    skill_filtered = {
        k: v for k, v in skill_map.items()
        if len(k) <= 12
        and not any(ch in k for ch in ('"', "'", '，', '。', '、', '！', '？', '\n', '\r'))
    }
    print(f'[INFO] skillPinyinMap 过滤: {len(skill_map)} → {len(skill_filtered)}（剔除长描述条目）')
    # 引擎内置动作不在 DB 技能表，skillPinyinMap 永不含它们，需补别名。
    # 与 Web 端 skillCatalog.ts 的 ENGINE_SKILL_PINYIN_ALIAS 同一口径
    # （2026-09-21 Web 侧修「聚能恒显占位星」；Android 侧此前漏同步，2026-11-02 补齐）。
    ENGINE_SKILL_PINYIN_ALIAS = {
        '聚能': 'juneng',
    }
    for _alias_name, _alias_pinyin in ENGINE_SKILL_PINYIN_ALIAS.items():
        skill_filtered.setdefault(_alias_name, _alias_pinyin)
    print(f'[INFO] 引擎动作别名补入: {len(ENGINE_SKILL_PINYIN_ALIAS)} 条')
    skill_kt = write_kt(
        'SkillAssetMap',
        '将技能名称映射为拼音（加载 assets/icons/skills/JN_{拼音}.png）。',
        skill_filtered,
        method_name='getPinyin',
    )

    # 3. PetHeadAssetMap（标准头像，全形态三维 key）
    head_kt = write_kt(
        'PetHeadAssetMap',
        '将精灵名称 + 形态映射为标准头像文件名（加载 assets/images/icons/pets/head/{name}.webp）。',
        head_map,
        keep_3d_key=True,
    )

    # 4. PetHeadBigAssetMap（高清头像，全形态三维 key）
    head_big_kt = write_kt(
        'PetHeadBigAssetMap',
        '将精灵名称 + 形态映射为高清头像文件名（加载 assets/images/icons/pets/head_big/{name}.webp）。',
        head_big_map,
        keep_3d_key=True,
    )

    # 5. TraitAssetMap（特性图标拼音；真相源 = 新库 traits.icon_id）
    trait_kt = write_kt(
        'TraitAssetMap',
        '将特性名称映射为拼音（加载 assets/images/icons/traits/trait_{拼音}.webp）。',
        trait_map,
        method_name='getPinyin',
        source_desc='assets/seed_data/seed_rust.db (traits.icon_id)',
    )

    os.makedirs(ANDROID_CONSTANTS, exist_ok=True)
    targets = {
        'PetAssetMap.kt': pet_kt,
        'SkillAssetMap.kt': skill_kt,
        'PetHeadAssetMap.kt': head_kt,
        'PetHeadBigAssetMap.kt': head_big_kt,
        'TraitAssetMap.kt': trait_kt,
    }
    for fname, content in targets.items():
        path = os.path.join(ANDROID_CONSTANTS, fname)
        with open(path, 'w', encoding='utf-8') as f:
            f.write(content)
        # 统计条目数
        count = len(re.findall(r'" to "', content))
        print(f'[OK] {fname} ({count} 条) → {path}')


if __name__ == '__main__':
    main()
