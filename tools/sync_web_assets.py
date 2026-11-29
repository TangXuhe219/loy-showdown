"""Web 端图片资源同步脚本（阶段一：打包主源；2026-08-24 扩展全量图标）。

从唯一资源真相源（assets/，与 Flutter/Android 共用）同步 Web 端所需的全部图片资源：

| 类别 | 源目录 | Web 目标 | 说明 |
|---|---|---|---|
| 精灵立绘 | `assets/images/sprites/pets/` | `public/assets/sprites/pets/` | 映射表引用的全部立绘（含非 mainForm 形态） |
| 立绘缩略图 | `public/assets/sprites/pets/*.webp`（打包产物） | `public/assets/sprites/pets/thumb/` | 1024px 原图 → 256px webp（图鉴网格等小尺寸场景，2026-09-02） |
| 精灵头像（head） | `assets/images/icons/pets/head/` | `public/assets/images/icons/pets/head/` | headicon_*.webp |
| 精灵高清头像 | `assets/images/icons/pets/head_big/` | `public/assets/images/icons/pets/head_big/` | headicon_256_*.webp |
| 属性图标 | `assets/icons/type/large/` | `public/assets/icons/type/large/` | {type}.webp |
| 技能图标 | `assets/icons/skills/` | `public/assets/icons/skills/` | 源 PNG(128px) 转码为 JN_*.webp（体积 ~26KB→~9KB） |
| 特性图标 | `assets/images/icons/traits/` | `public/assets/images/icons/traits/` | trait_*.webp |
| 效果名词图标 | `assets/icons/buffs/` | `public/assets/icons/buffs/` | buff/debuff/mark_*.png |

同时从 `lib/data/pet_asset_map.dart` 生成 4 张 TS 映射（运行时解析依据，禁止手改）：
- `petSpriteMap.ts`：petSpriteAssetMap（立绘 JL_）
- `petHeadMap.ts`：petHeadAssetMap（头像 headicon_）
- `petHeadBigMap.ts`：petHeadBigAssetMap（高清头像 headicon_256_）
- `skillPinyinMap.ts`：skillPinyinMap（技能名 → 拼音）

S2/R2 兜底资源不在此脚本上传，复用 `tools/upload_assets_to_r2.py`（其 ASSET_SCAN_DIRS
已含 sprites/pets 等，R2 Key = `assets/...`，公开 URL = `https://dist.loyshowdown.com/...`）。

实测覆盖率（2026-09-13）：
- 立绘：映射表 710 条 / 708 个不同立绘，源 100% 存在；打包 708 张（≈46.5MB）
  （2026-09-13 修复：由「default 472 + mainForm 精确 53 = 525 张」扩为映射表全量，
  补齐 124 张非 mainForm 形态立绘——此前月亮砣下弦 / 满月砣等端侧显示首字占位）
- 技能：558/558 命中 skillPinyinMap 且 JN_*.png 存在
- 头像：petHeadAssetMap（859 文件）/ petHeadBigAssetMap（1397 文件）全量复制

用法：
    python tools/sync_web_assets.py              # 默认同步（复制 + 生成映射 + 覆盖率报告）
    python tools/sync_web_assets.py --check      # 仅校验差异（退出码 0=已同步, 1=需同步）
    python tools/sync_web_assets.py --no-map     # 只复制资源，不重新生成 TS 映射

✅ 符合 L1-008（资源路径集中）、L2-012（真相源单一，副本为派生物）
"""
import argparse
import os
import re
import sys

# 复用 bwiki_common 的项目根目录约定（与 upload_assets_to_r2.py 一致）
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bwiki_common import PROJECT_ROOT, convert_image_to_webp  # noqa: E402

# ══════════════════════════════════════════════════════════════
# 常量配置（唯一真相源 → Web 副本路径）
# ══════════════════════════════════════════════════════════════

# 源：唯一资源真相源目录（与 Flutter assets 声明、Android 打包同源）
ASSETS_DIR = os.path.join(PROJECT_ROOT, 'assets')
# 源：Dart 映射表（运行时解析依据，禁止在 Web 侧手写第二份）
# 2026-09-12 修正：真源位于参考端仓库 `loy_showdown_reference/lib/data/`（Flutter 冻结只读），
# 主仓无 `lib/data/`（仅 `lib/services/floating_battle/`）。原路径指向主仓，
# 导致 load_asset_map() 一直走 TS 回退分支——把旧 TS 映射原样再生成一遍，
# 新增条目永不生效（端侧表现为新精灵立绘/头像回退占位）。
ASSET_MAP_DART = os.path.normpath(os.path.join(
    PROJECT_ROOT, '..', 'loy_showdown_reference', 'lib', 'data', 'pet_asset_map.dart',
))

# 目标：Web 端 public 资源目录（Vite 静态托管根）
WEB_PUBLIC_DIR = os.path.join(
    PROJECT_ROOT, 'desktop', 'web', 'packages', 'web-app', 'public'
)
# 目标：TS 映射输出目录（web-app/src/data/）
TS_MAP_DIR = os.path.join(
    PROJECT_ROOT, 'desktop', 'web', 'packages', 'web-app', 'src', 'data'
)
# Web 种子数据（覆盖率报告依据）
WEB_PETS_JSON = os.path.join(WEB_PUBLIC_DIR, 'data', 'pets.json')
WEB_SKILLS_JSON = os.path.join(WEB_PUBLIC_DIR, 'data', 'skills.json')

# 资源类别：(源子目录, Web 目标子目录, 说明)
# 目标路径 = public/{目标子目录}/，与 Flutter assets 路径去掉 `assets/` 前缀一致，
# 使 Web 端解析时可直接 `stripPrefix('assets/')` 复用 icon_id 等字段。
# 精灵立绘不在此列表：按打包清单（default + mainForm 精确）复制，见 sprite_copy_names。
ASSET_CATEGORIES = [
    ('images/icons/pets/head', 'assets/images/icons/pets/head', '精灵头像'),
    ('images/icons/pets/head_big', 'assets/images/icons/pets/head_big', '精灵高清头像'),
    ('icons/type/large', 'assets/icons/type/large', '属性图标'),
    # 技能图标不进通用复制：源 PNG(128px) 需转码为 webp（体积 ~26KB → ~9KB），
    # 由 sync_skill_icons() 单独处理（2026-09-02 图鉴等小图标场景加载优化）
    ('images/icons/traits', 'assets/images/icons/traits', '特性图标'),
    ('icons/buffs', 'assets/icons/buffs', '效果名词图标'),
    # ADR-199 §2.8：官方图集按帧表裁出的逐效果图标（buffId → frame_*.png）。
    ('icons/effects', 'assets/icons/effects', '效果图标（图集裁切）'),
]
# 精灵立绘（按清单打包，避免全量 1152 张 75MB 进 Web 包）
SPRITES_SRC_DIR = os.path.join(ASSETS_DIR, 'images', 'sprites', 'pets')
SPRITES_DST_DIR = os.path.join(WEB_PUBLIC_DIR, 'assets', 'sprites', 'pets')

# ── Web 专用派生物（2026-09-02 新增：图鉴列表加载慢治理）────────────────
# 立绘缩略图：1024px 全尺寸仅详情大图用；图鉴网格/小尺寸场景用 256px 缩略图
#（对齐 Flutter 网格小图 ≈120px 显示、2x DPI 时 256px 足够，单张 67KB → ~8KB）
SPRITES_THUMB_DIR = os.path.join(SPRITES_DST_DIR, 'thumb')
SPRITES_THUMB_SIZE = 256
SPRITES_THUMB_QUALITY = 82
# 技能图标：源 PNG(128px) → webp（有损 q85，技能列表/详情 36~96px 图标场景）
SKILLS_SRC_DIR = os.path.join(ASSETS_DIR, 'icons', 'skills')
SKILLS_DST_DIR = os.path.join(WEB_PUBLIC_DIR, 'assets', 'icons', 'skills')
SKILLS_WEBP_QUALITY = 85

# Dart 映射表：map 名 → TS 文件名（value 均不含扩展名）
TS_MAPS = [
    ('petSpriteAssetMap', 'petSpriteMap.ts'),
    ('petHeadAssetMap', 'petHeadMap.ts'),
    ('petHeadBigAssetMap', 'petHeadBigMap.ts'),
    ('skillPinyinMap', 'skillPinyinMap.ts'),
]

# Dart map 提取正则：`const Map<String, String> {name} = { ... };`
def _map_re(name: str) -> re.Pattern:
    return re.compile(
        r'const Map<String, String> {} = \{{(.*?)\n\}};'.format(name),
        re.S,
    )


_ENTRY_RE = re.compile(r"'([^']+)': '([^']+)'")


def parse_dart_map(dart_path: str, map_name: str) -> dict[str, str]:
    """从 pet_asset_map.dart 提取指定 Map 条目。

    Returns:
        {key: value} 映射表（value 不含扩展名）
    """
    with open(dart_path, 'r', encoding='utf-8') as f:
        src = f.read()
    m = _map_re(map_name).search(src)
    if not m:
        print(f'[ERROR] 未找到 {map_name}，请检查', dart_path)
        sys.exit(1)
    entries = dict(_ENTRY_RE.findall(m.group(1)))
    print(f'[INFO] 解析 {map_name}: {len(entries)} 条')
    return entries


def parse_ts_map(ts_path: str) -> dict[str, str]:
    """从已生成的 TS 映射文件解析条目（Dart 源缺失时的回退，保证同步链路可运行）。

    TS 格式（petSpriteMap.ts 等，由本脚本历史生成）：
    ```ts
    export const PET_SPRITE_ASSET_MAP: Record<string, string> = {
      'key': 'value',
      ...
    };
    ```
    """
    with open(ts_path, 'r', encoding='utf-8') as f:
        src = f.read()
    entries = dict(_ENTRY_RE.findall(src))
    print(f'[INFO] 解析 TS 映射 {os.path.basename(ts_path)}: {len(entries)} 条')
    return entries


def load_asset_map(dart_map_name: str, ts_file: str) -> dict[str, str]:
    """优先读 Dart 源（唯一真相源），缺失时回退已生成的 TS 映射（派生物）。"""
    if os.path.isfile(ASSET_MAP_DART):
        return parse_dart_map(ASSET_MAP_DART, dart_map_name)
    ts_path = os.path.join(TS_MAP_DIR, ts_file)
    print(f'[WARN] Dart 映射源缺失（{ASSET_MAP_DART}），回退 TS 映射 {ts_file}')
    return parse_ts_map(ts_path)


# 头像映射修正层（共享实现，见 tools/head_map_corrections.py）
from head_map_corrections import apply_conf_icon_overrides, apply_head_corrections  # noqa: E402
# seed 派生补录层（共享实现，见 tools/asset_map_seed_overlay.py）
from asset_map_seed_overlay import apply_seed_overlay, apply_skill_overlay  # noqa: E402


def copy_files(src_dir: str, dst_dir: str) -> tuple[int, int]:
    """复制目录下全部图片文件（已存在且大小一致则跳过）。

    Returns:
        (复制数, 跳过数)
    """
    if not os.path.isdir(src_dir):
        print(f'[WARN] 源目录不存在，跳过: {src_dir}')
        return 0, 0
    os.makedirs(dst_dir, exist_ok=True)
    copied = 0
    skipped = 0
    for name in sorted(os.listdir(src_dir)):
        if not name.lower().endswith(('.png', '.webp', '.jpg', '.jpeg', '.gif')):
            continue
        src = os.path.join(src_dir, name)
        dst = os.path.join(dst_dir, name)
        if not os.path.isfile(src):
            continue
        if os.path.isfile(dst) and os.path.getsize(dst) == os.path.getsize(src):
            skipped += 1
            continue
        with open(src, 'rb') as fin, open(dst, 'wb') as fout:
            fout.write(fin.read())
        copied += 1
    return copied, skipped


def copy_whitelisted(src_dir: str, dst_dir: str, names: list[str]) -> tuple[int, int]:
    """按文件名清单复制（不含扩展名匹配，支持 .webp/.png 任一扩展）。"""
    if not os.path.isdir(src_dir):
        print(f'[WARN] 源目录不存在，跳过: {src_dir}')
        return 0, 0
    os.makedirs(dst_dir, exist_ok=True)
    copied = 0
    skipped = 0
    for name in names:
        # 源目录中查找匹配文件（webp/png 均可）
        src = None
        for ext in ('.webp', '.png'):
            candidate = os.path.join(src_dir, name + ext)
            if os.path.isfile(candidate):
                src = candidate
                break
        if src is None:
            continue  # 源缺失（映射声明但文件不存在），跳过
        dst = os.path.join(dst_dir, os.path.basename(src))
        if os.path.isfile(dst) and os.path.getsize(dst) == os.path.getsize(src):
            skipped += 1
            continue
        with open(src, 'rb') as fin, open(dst, 'wb') as fout:
            fout.write(fin.read())
        copied += 1
    return copied, skipped


# ── Web 专用派生资源（2026-09-02：图鉴列表/技能列表小图加载优化）────

def _copy_single(src: str, dst: str) -> bool:
    """单文件字节复制（目标已存在且非空时由调用方跳过）。"""
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    with open(src, 'rb') as fin, open(dst, 'wb') as fout:
        fout.write(fin.read())
    return True


def sync_sprite_thumbs() -> tuple[int, int]:
    """为打包立绘生成 256px 缩略图到 thumb/ 子目录（基名与原图一致）。

    实际实现效果：目标存在且非空即跳过（转码参数固定，输出确定性）；
    对 public/assets/sprites/pets/*.webp（打包清单产物）逐一缩略。
    图鉴列表等小尺寸场景消费 thumb，详情大图仍用 1024px 原图。

    Returns:
        (生成数, 跳过数)
    """
    if not os.path.isdir(SPRITES_DST_DIR):
        return 0, 0
    os.makedirs(SPRITES_THUMB_DIR, exist_ok=True)
    generated = skipped = 0
    for name in sorted(os.listdir(SPRITES_DST_DIR)):
        if not name.lower().endswith('.webp'):
            continue
        dst = os.path.join(SPRITES_THUMB_DIR, name)
        if os.path.isfile(dst) and os.path.getsize(dst) > 0:
            skipped += 1
            continue
        if convert_image_to_webp(
            os.path.join(SPRITES_DST_DIR, name), dst,
            max_size=SPRITES_THUMB_SIZE, quality=SPRITES_THUMB_QUALITY,
        ):
            generated += 1
        else:
            skipped += 1
    return generated, skipped


def missing_sprite_thumbs() -> list[str]:
    """--check 模式：打包立绘中缺失缩略图的文件名清单。"""
    if not os.path.isdir(SPRITES_DST_DIR):
        return []
    return [
        name for name in sorted(os.listdir(SPRITES_DST_DIR))
        if name.lower().endswith('.webp')
        and not os.path.isfile(os.path.join(SPRITES_THUMB_DIR, name))
    ]


def sync_skill_icons() -> tuple[int, int]:
    """技能图标同步为 webp：源 PNG(128px) → webp，源 webp 直接复制。

    同时清理旧 .png 派生物（Web 引用统一 .webp，见 skillCatalog.skillIconUrl），
    避免同一图标两种格式双份驻留 public（体积与缓存双倍）。

    Returns:
        (转换/更新数, 跳过数)
    """
    if not os.path.isdir(SKILLS_SRC_DIR):
        return 0, 0
    os.makedirs(SKILLS_DST_DIR, exist_ok=True)
    converted = skipped = 0
    for name in sorted(os.listdir(SKILLS_SRC_DIR)):
        if not name.lower().endswith(('.png', '.webp')):
            continue
        stem, ext = os.path.splitext(name)
        src = os.path.join(SKILLS_SRC_DIR, name)
        dst = os.path.join(SKILLS_DST_DIR, stem + '.webp')
        if os.path.isfile(dst) and os.path.getsize(dst) > 0:
            skipped += 1
        elif ext.lower() == '.webp':
            _copy_single(src, dst)
            converted += 1
        elif convert_image_to_webp(src, dst, quality=SKILLS_WEBP_QUALITY):
            converted += 1
        else:
            skipped += 1
    # 清理旧 PNG 派生物（保留源 PNG 于 assets/icons/skills，勿删）
    cleaned = 0
    for name in list(os.listdir(SKILLS_DST_DIR)):
        if name.lower().endswith('.png'):
            try:
                os.remove(os.path.join(SKILLS_DST_DIR, name))
                cleaned += 1
            except OSError as e:
                print(f'[WARN] 清理旧 PNG 派生物失败 {name}: {e}')
    if cleaned:
        print(f'[INFO] 清理旧技能 PNG 派生物 {cleaned} 张（源 PNG 仍保留在 assets/icons/skills）')
    return converted, skipped


def missing_skill_webp() -> list[str]:
    """--check 模式：源技能图标对应 webp 缺失的基名清单。"""
    if not os.path.isdir(SKILLS_SRC_DIR):
        return []
    missing = []
    for name in sorted(os.listdir(SKILLS_SRC_DIR)):
        if not name.lower().endswith(('.png', '.webp')):
            continue
        stem = os.path.splitext(name)[0]
        if not os.path.isfile(os.path.join(SKILLS_DST_DIR, stem + '.webp')):
            missing.append(stem)
    return missing


def write_ts_map(entries: dict[str, str], map_name: str, ts_path: str) -> None:
    """生成 TS 映射文件。

    生成内容为 `export const {TS名} = { ... };`，TS 常量名取 map 名
    大写蛇形（如 petSpriteAssetMap → PET_SPRITE_ASSET_MAP）。
    """
    ts_name = re.sub(r'(?<!^)(?=[A-Z])', '_', map_name).upper()
    lines = [
        '/**\n'
        f' * {map_name} 映射表（由 tools/sync_web_assets.py 从\n'
        ' * lib/data/pet_asset_map.dart + seed 派生补录层自动生成，禁止手改）。\n'
        ' * 补录层见 tools/asset_map_seed_overlay.py（冻结 Dart 源缺少的新精灵形态）。\n'
        ' *\n'
        ' * key：`{精灵名}|{form_type}|{form_name}`（技能映射 key 为技能名）\n'
        ' * value：文件名（不含扩展名）\n'
        ' */\n'
        f'export const {ts_name}: Record<string, string> = {{\n',
    ]
    for key in sorted(entries):
        safe_key = key.replace("'", "\\'")
        lines.append(f"  '{safe_key}': '{entries[key]}',\n")
    lines.append('};\n')
    os.makedirs(os.path.dirname(ts_path), exist_ok=True)
    with open(ts_path, 'w', encoding='utf-8') as f:
        f.writelines(lines)
    print(f'[OK] 已生成 TS 映射: {ts_path} ({len(entries)} 条)')


def sprite_copy_names(entries: dict[str, str]) -> list[str]:
    """立绘打包清单：映射表中引用的全部立绘文件名（去重）。

    实际实现效果：清单 = `set(entries.values())`，即运行时可达立绘的全集
    （源缺失的条目由 copy_whitelisted 自动跳过）。凡 UI 可选中形态的立绘
    都必须进包——详情页/阵容编辑器可选任意 variant / leader 形态，若未进包，
    spriteAssetNameOf 精确命中失败；家族无 default 条目时兜底亦落空，
    端侧只能显示首字占位（2026-09-13 修复：月亮砣下弦 / 满月砣等 124 张）。

    历史策略「default 条目 + 各家族 mainForm 精确立绘」已废弃：它只覆盖
    主形态，会漏掉非 mainForm 形态（如月亮砣家族 4 形态无 default，仅
    mainForm「上弦的样子」命中，其余 3 张漏包）。
    """
    return sorted(set(entries.values()))


def skill_coverage_report(spm: dict[str, str], dst_dir: str) -> None:
    """技能图标覆盖率报告（skills.json 名称 → 拼音 → JN 文件存在）。"""
    import json
    with open(WEB_SKILLS_JSON, 'r', encoding='utf-8') as f:
        skills = json.load(f)['skills']
    files = {f.split('.')[0] for f in os.listdir(dst_dir)}
    hit_map = sum(1 for s in skills if spm.get(s['name']))
    hit_file = sum(
        1 for s in skills
        if spm.get(s['name']) and 'JN_' + spm[s['name']] in files
    )
    print('-' * 60)
    print(f'技能图标覆盖率: 名称命中拼音 {hit_map}/{len(skills)}，'
          f'JN 文件存在 {hit_file}/{len(skills)}')


def main():
    parser = argparse.ArgumentParser(
        description='Web 端图片资源同步（全量：立绘/头像/属性/技能/特性/名词 + TS 映射）',
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        '--check', action='store_true',
        help='仅校验差异（退出码 0=已同步, 1=需同步，不写文件）',
    )
    parser.add_argument(
        '--no-map', action='store_true',
        help='只复制资源，不重新生成 TS 映射',
    )
    args = parser.parse_args()

    print('=' * 60)
    print('Web 端图片资源同步（全量）')
    print('=' * 60)

    # ── 1. 解析映射表（Dart 源优先，缺失回退 TS 映射）──
    sprite_map = load_asset_map('petSpriteAssetMap', 'petSpriteMap.ts')
    head_map = load_asset_map('petHeadAssetMap', 'petHeadMap.ts')
    head_big_map = load_asset_map('petHeadBigAssetMap', 'petHeadBigMap.ts')
    skill_map = load_asset_map('skillPinyinMap', 'skillPinyinMap.ts')

    # ── 1.5 头像映射修正层（2026-10-17 反馈#28「图标与精灵不一致」）──
    # 冻结 Dart 源里部分「形态→头像文件」指向的文件**内容与文件名不符**（文件错名/
    # 错拷），直接消费会把 A 形态头像显示成 B 形态。修正表 tools/data/head_map_corrections.json
    # 由 wiki 形态官方图标像素审计（双向互证）生成；生成产物不手改，改表后重跑本脚本。
    n_fixed = apply_head_corrections({'petHeadAssetMap': head_map, 'petHeadBigAssetMap': head_big_map})
    if n_fixed:
        print(f'[INFO] 头像映射修正层: 应用 {n_fixed} 条（tools/data/head_map_corrections.json）')

    # ── 1.5b 形态真值图标覆写层（ADR-321 D1/P2，2026-11-09）──
    # 既有映射用资产名里的 `_f{种子formId}` 定位形态，而 formId 跨版本不稳定（DBT-DATA-067）
    # ⇒ 同物种两形态会绑到彼此的图。游戏图标按 conf id 命名，与名字/序号无关，故以它为准：
    # `{pet}|{form_type}|{form_name}` → seed 的 game_pet_id → `headicon[_256]_conf_<conf>.webp`。
    n_conf = apply_conf_icon_overrides({'petHeadAssetMap': head_map, 'petHeadBigAssetMap': head_big_map})
    if n_conf:
        print(f'[INFO] 形态真值图标: 覆写 {n_conf} 条（tools/data/head_icon_by_conf.json）')

    # ── 1.6 seed 派生补录层（2026-11-01：冻结 Dart 源无法覆盖新精灵）──
    # Dart 真相源来自已冻结的 Flutter 参考端，之后新增的精灵/形态永远进不了映射表
    # （实证：云梦豚/长江豚整族无图）。本层只补不改——仅当表缺该形态、且目标 webp
    # 已落盘时补录（文件存在即闸，杜绝对不存在文件生成映射）。
    apply_seed_overlay({
        'petSpriteAssetMap': sprite_map,
        'petHeadAssetMap': head_map,
        'petHeadBigAssetMap': head_big_map,
    })
    # 技能拼音补录（2026-11-05：冻结 Dart 源缺新技能 → 图标映射缺失）
    apply_skill_overlay(skill_map)

    # ── 2. 立绘打包清单（映射表引用的全部立绘）──
    copy_names = sprite_copy_names(sprite_map)
    print(f'[INFO] 立绘打包清单: {len(copy_names)} 张（映射表引用的全部立绘）')

    # ── 3. 复制各资源类别 ──
    total_copied = 0
    total_skipped = 0
    check_missing = []
    # 精灵立绘按清单复制（映射表引用的全部立绘，避免打包源目录中未被引用的 ~31MB 冗余图）
    if args.check:
        missing = [
            n for n in copy_names
            if not os.path.isfile(os.path.join(SPRITES_DST_DIR, n + '.webp'))
        ]
        if missing:
            check_missing.append(('精灵立绘', missing))
    else:
        copied, skipped = copy_whitelisted(SPRITES_SRC_DIR, SPRITES_DST_DIR, copy_names)
        total_copied += copied
        total_skipped += skipped
        print(f'[OK] 精灵立绘: 新增/更新 {copied}，跳过 {skipped}（清单 {len(copy_names)} 张）→ {SPRITES_DST_DIR}')

    for src_sub, dst_sub, label in ASSET_CATEGORIES:
        src_dir = os.path.join(ASSETS_DIR, src_sub)
        dst_dir = os.path.join(WEB_PUBLIC_DIR, dst_sub)
        if args.check:
            missing = [
                f for f in (os.listdir(src_dir) if os.path.isdir(src_dir) else [])
                if f.lower().endswith(('.png', '.webp'))
                and not os.path.isfile(os.path.join(dst_dir, f))
            ]
            if missing:
                check_missing.append((label, missing))
            continue
        copied, skipped = copy_files(src_dir, dst_dir)
        total_copied += copied
        total_skipped += skipped
        print(f'[OK] {label}: 新增/更新 {copied}，跳过 {skipped} → {dst_dir}')

    # Web 专用派生物（立绘缩略图 + 技能 webp）依赖上述复制产物，须在其后执行
    if args.check:
        thumb_missing = missing_sprite_thumbs()
        if thumb_missing:
            check_missing.append(('精灵立绘缩略图(256px)', thumb_missing))
        skill_missing = missing_skill_webp()
        if skill_missing:
            check_missing.append(('技能图标 webp', skill_missing))
    else:
        gen, skipped = sync_sprite_thumbs()
        total_copied += gen
        total_skipped += skipped
        print(f'[OK] 精灵立绘缩略图(256px): 生成 {gen}，跳过 {skipped} → {SPRITES_THUMB_DIR}')
        conv, skipped = sync_skill_icons()
        total_copied += conv
        total_skipped += skipped
        print(f'[OK] 技能图标 webp: 转换/更新 {conv}，跳过 {skipped} → {SKILLS_DST_DIR}')

    if args.check:
        if check_missing:
            for label, missing in check_missing:
                print(f'[CHECK] {label} 缺失: {len(missing)}，样例: {missing[:5]}')
            sys.exit(1)
        print('[CHECK] 全部资源已同步')
        sys.exit(0)

    # ── 3.5 高清映射 leader 补全（2026-10-14「彩虹独角兽头像显示成白金」根修）──
    # Dart 源 petHeadBigAssetMap 缺部分首领形态条目（8 个），解析链的家族
    # default 回退会让首领形态错拿普通形态高清图。推导补全：normal 映射的
    # leader 条目值换 headicon_256_ 前缀，若 head_big 目录存在该文件则补入。
    big_dst = os.path.join(WEB_PUBLIC_DIR, 'assets', 'images', 'icons', 'pets', 'head_big')
    patched = 0
    for k, v in head_map.items():
        if '|leader|' not in k or k in head_big_map:
            continue
        v256 = v.replace('headicon_', 'headicon_256_', 1)
        if os.path.isfile(os.path.join(big_dst, v256 + '.webp')):
            head_big_map[k] = v256
            patched += 1
    print(f'[INFO] 高清映射 leader 补全: {patched} 条（normal→256 文件存在推导）')

    # ── 4. 生成 TS 映射（默认生成，--no-map 跳过）──
    if not args.no_map:
        for map_name, ts_file in TS_MAPS:
            entries = {
                'petSpriteAssetMap': sprite_map,
                'petHeadAssetMap': head_map,
                'petHeadBigAssetMap': head_big_map,
                'skillPinyinMap': skill_map,
            }[map_name]
            write_ts_map(entries, map_name, os.path.join(TS_MAP_DIR, ts_file))

    # ── 5. 覆盖率报告 ──
    skill_coverage_report(skill_map, os.path.join(WEB_PUBLIC_DIR, 'assets', 'icons', 'skills'))
    print('=' * 60)
    print(f'同步完成：复制 {total_copied}，跳过 {total_skipped}')
    print('S2/R2 兜底资源请另行运行 tools/upload_assets_to_r2.py 上传全量资源。')


if __name__ == '__main__':
    main()
