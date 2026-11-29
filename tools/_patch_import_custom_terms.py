"""一次性脚本：同步修改 tools/import_custom_terms.py 源码，使其与数据库迁移结果保持一致。

修改内容：
1. 27 条 custom 术语的 official_desc_id 字段：
   - 14 条 None → 9001-9027（按 uid 字母序）
   - 13 条 3014 → 9001-9027（按 uid 字母序）
2. description 中的 <term_uid=xxx> 标记 → <desc_id=9xxx>（按 uid 映射）

设计原则：
- 保持源码原有注释、缩进、结构不变
- 仅修改 official_desc_id 字段值和 description 中的标记
- 修改后立即用 py_compile 验证语法正确性
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TARGET_FILE = ROOT / 'tools' / 'import_custom_terms.py'

# uid → 新 desc_id 映射（与 _migrate_custom_terms_desc_id.py 一致）
UID_TO_DESC_ID = {
    'buff_attack': 9001,
    'buff_cost_reduction': 9002,
    'buff_defense': 9003,
    'buff_hit_count': 9004,
    'buff_hit_count_double': 9005,
    'buff_initiative': 9006,
    'buff_magic_attack': 9007,
    'buff_magic_defense': 9008,
    'buff_power': 9009,
    'buff_power_percent': 9010,
    'buff_speed': 9011,
    'buff_vampirism': 9012,
    'choice': 9013,
    'dark': 9014,
    'dark_surge': 9015,
    'debuff_attack_down': 9016,
    'debuff_cost_increase': 9017,
    'debuff_defense_down': 9018,
    'debuff_hit_count_down': 9019,
    'debuff_initiative_down': 9020,
    'debuff_magic_attack_down': 9021,
    'debuff_magic_defense_down': 9022,
    'debuff_power_down': 9023,
    'debuff_speed_down': 9024,
    'electric_induction': 9025,
    'light': 9026,
    'thunder_weather': 9027,
}


def patch_term_uid_markers(content: str) -> tuple[str, int]:
    """替换 description 中的 <term_uid=xxx> 标记为 <desc_id=9xxx>。

    Returns:
        (新内容, 替换次数)
    """
    count = 0

    def replacer(m):
        nonlocal count
        uid = m.group(1)
        term_text = m.group(2)
        new_desc_id = UID_TO_DESC_ID.get(uid)
        if new_desc_id is None:
            return m.group(0)  # 未知 uid，保留
        count += 1
        return f'<desc_id={new_desc_id}>{term_text}</>'

    new_content = re.sub(r'<term_uid=([^>]+)>([^<]+)</>', replacer, content)
    return new_content, count


def patch_official_desc_id(content: str) -> tuple[str, int]:
    """替换每个 custom 术语的 official_desc_id 字段值。

    策略：用正则匹配 "'uid': 'xxx'(...)\\n\\s*'official_desc_id': yyy," 模式，
    按 uid 定位每个 dict 块，精确替换 official_desc_id 值。

    Returns:
        (新内容, 替换次数)
    """
    count = 0

    def replacer(m):
        nonlocal count
        uid = m.group(1)
        # 中间可能跨多行（含 description、category 等字段）
        middle = m.group(2)
        old_value = m.group(3)
        new_desc_id = UID_TO_DESC_ID.get(uid)
        if new_desc_id is None:
            return m.group(0)  # 未知 uid，保留
        # 检查 old_value 是否已经是新值（幂等）
        if old_value.strip() == str(new_desc_id):
            return m.group(0)
        count += 1
        return f"'uid': '{uid}'{middle}\n        'official_desc_id': {new_desc_id},"

    # 匹配 'uid': 'xxx' 到 'official_desc_id': yyy, 的整段
    # 中间允许任意字符（含换行），但 'official_desc_id' 必须在新行开头（8 空格缩进）
    pattern = re.compile(
        r"'uid': '([^']+)'(.+?)\n        'official_desc_id':\s*(None|\d+),",
        re.DOTALL,
    )
    new_content = pattern.sub(replacer, content)
    return new_content, count


def main():
    if not TARGET_FILE.exists():
        print(f'❌ 文件不存在: {TARGET_FILE}')
        return 1

    print(f'读取: {TARGET_FILE}')
    content = TARGET_FILE.read_text(encoding='utf-8')
    original_content = content

    # 1. 替换 description 中的 <term_uid=xxx> 标记
    content, marker_count = patch_term_uid_markers(content)
    print(f'[1/2] description 标记替换: {marker_count} 处')

    # 2. 替换 official_desc_id 字段值
    content, desc_id_count = patch_official_desc_id(content)
    print(f'[2/2] official_desc_id 字段替换: {desc_id_count} 处')

    if content == original_content:
        print('\n⚠️ 无变化（可能已迁移过）')
        return 0

    # 3. 写回文件
    TARGET_FILE.write_text(content, encoding='utf-8')
    print(f'\n✓ 已写入: {TARGET_FILE}')

    # 4. 语法验证
    try:
        import py_compile
        py_compile.compile(str(TARGET_FILE), doraise=True)
        print('✓ 语法验证通过')
    except py_compile.PyCompileError as e:
        print(f'❌ 语法验证失败: {e}')
        return 1

    return 0


if __name__ == '__main__':
    sys.exit(main() or 0)
