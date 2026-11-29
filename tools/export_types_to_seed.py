"""属性类型表导出脚本（生成种子数据 types.json）。

数据源：pak-public-kit types.json（19 种属性，含 Leader）
产出：assets/seed_data/types.json（18 种属性，跳过 Leader）

转换规则（与 PakKitConverter._mapTypeName 对齐，pak_kit_converter.dart:245-256）：
  - 跳过 Leader（id=19，无克制关系，仅记录元信息，无精灵/技能使用）
  - Mechanical → machine
  - Illusion → phantom
  - 其他属性首字母小写（Grass → grass）

设计原则：
  - 数据驱动：从 pak-public-kit 读取，避免在 Dart 代码中硬编码属性元数据
  - 与 ElementType 枚举对齐：18 种属性名与 damage_core ElementType 枚举值一一对应
  - color 字段为 null：颜色信息由 lib/theme/type_colors.dart 通过 ElementType 键管理，
    DB 中不重复存储（与 PakKitConverter._convertTypeChart 一致）
  - 幂等：可重复执行，覆盖写 types.json

使用：
  python tools/export_types_to_seed.py

关联：
  - lib/services/pak_kit_converter.dart（_mapTypeName 转换规则来源）
  - packages/damage_core/lib/src/element_type.dart（ElementType 枚举定义）
  - lib/data/tables/types.dart（types 表结构定义）
"""
import hashlib
import json
import logging
import os
import sys

# 确保 stdout 使用 UTF-8（Windows PowerShell 兼容）
sys.stdout.reconfigure(encoding='utf-8')

# ──────────────────────────────────────────
# 路径配置
# ──────────────────────────────────────────
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAK_DATA_DIR = os.path.join(
    PROJECT_ROOT,
    'temp_references', 'github_references', 'pak-public-kit', 'output', 'data',
)
PAK_TYPES_JSON = os.path.join(PAK_DATA_DIR, 'types.json')
SEED_DATA_DIR = os.path.join(PROJECT_ROOT, 'assets', 'seed_data')
OUTPUT_JSON = os.path.join(SEED_DATA_DIR, 'types.json')

# ──────────────────────────────────────────
# 日志配置（遵循规则 19-20 日志规范）
# ──────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s [%(levelname)s] %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S',
)
log = logging.getLogger(__name__)


# ──────────────────────────────────────────
# 转换逻辑（与 PakKitConverter._mapTypeName 对齐）
# ──────────────────────────────────────────
def map_type_name(pak_name: str) -> str | None:
    """pak-public-kit 属性名 → 项目 ElementType 枚举名。

    转换规则（与 pak_kit_converter.dart:245-256 一致）：
      - Mechanical → machine
      - Illusion → phantom
      - Leader → None（跳过，不写入 types 表）
      - 其他：首字母小写

    返回 None 表示该属性应跳过（如 Leader）。
    """
    if pak_name == 'Leader':
        return None  # 跳过 Leader（无克制关系，无精灵/技能使用）
    if pak_name == 'Mechanical':
        return 'machine'
    if pak_name == 'Illusion':
        return 'phantom'
    # 其他属性首字母小写（Grass → grass, Normal → normal 等）
    return pak_name[0].lower() + pak_name[1:]


def convert_types(pak_types: list) -> list[dict]:
    """转换 pak-public-kit types.json → 种子 types.json 记录列表。

    输入：pak-public-kit types.json 数组（19 项）
    输出：种子 types 数组（18 项，跳过 Leader）

    每条记录结构：
      {"id": int, "name_en": str, "name_zh": str, "color": None}
    """
    records = []
    skipped = []
    for type_entry in pak_types:
        pak_name = type_entry['name']
        project_name = map_type_name(pak_name)

        if project_name is None:
            skipped.append(f"id={type_entry['id']} name={pak_name}（Leader 跳过）")
            continue

        zh_name = type_entry['localized']['zh']
        records.append({
            'id': type_entry['id'],
            'name_en': project_name,
            'name_zh': zh_name,
            'color': None,  # 颜色由 type_colors.dart 管理，DB 不重复存储
        })

    if skipped:
        log.info('跳过 %d 条记录：%s', len(skipped), '; '.join(skipped))

    return records


# ──────────────────────────────────────────
# 主流程
# ──────────────────────────────────────────
def main() -> int:
    log.info('=' * 60)
    log.info('属性类型表导出（pak-public-kit → 种子 types.json）')
    log.info('=' * 60)
    log.info('输入: %s', PAK_TYPES_JSON)
    log.info('输出: %s', OUTPUT_JSON)

    # ── 1. 读取 pak-public-kit types.json ──
    if not os.path.exists(PAK_TYPES_JSON):
        log.error('pak-public-kit types.json 不存在: %s', PAK_TYPES_JSON)
        return 1

    with open(PAK_TYPES_JSON, 'r', encoding='utf-8') as f:
        pak_types = json.load(f)

    log.info('读取 pak-public-kit types.json：共 %d 条', len(pak_types))

    # ── 2. 转换 ──
    records = convert_types(pak_types)
    log.info('转换完成：%d 条记录（跳过 Leader）', len(records))

    # 校验：必须为 18 条（ElementType 枚举全部 18 值）
    expected_count = 18
    if len(records) != expected_count:
        log.error(
            '记录数异常：期望 %d 条，实际 %d 条。请检查 pak-public-kit types.json 是否完整。',
            expected_count, len(records),
        )
        return 1

    # 校验：name_en 必须唯一
    name_en_set = {r['name_en'] for r in records}
    if len(name_en_set) != len(records):
        log.error('name_en 存在重复，请检查转换逻辑')
        return 1

    # ── 3. 写入 types.json ──
    if not os.path.exists(SEED_DATA_DIR):
        os.makedirs(SEED_DATA_DIR, exist_ok=True)
        log.info('创建目录: %s', SEED_DATA_DIR)

    output = {
        'types': records,
    }
    with open(OUTPUT_JSON, 'w', encoding='utf-8') as f:
        json.dump(output, f, ensure_ascii=False, indent=2)
        f.write('\n')  # 末尾换行（与项目其他 JSON 一致）

    # 计算文件大小和 sha256（供 manifest.json 引用）
    file_size = os.path.getsize(OUTPUT_JSON)
    with open(OUTPUT_JSON, 'rb') as f:
        sha256 = hashlib.sha256(f.read()).hexdigest()

    log.info('写入成功: %s', OUTPUT_JSON)
    log.info('  记录数: %d', len(records))
    log.info('  文件大小: %d bytes', file_size)
    log.info('  sha256: %s', sha256)
    log.info('=' * 60)
    log.info('导出完成')
    log.info('=' * 60)
    return 0


if __name__ == '__main__':
    sys.exit(main())
