"""抽样展示 v51 修订后含 `<desc_id=9001+>` 标记的实体描述（渲染验证）。

验证项：
1. 从 traits/skills/trait_effects 各抽取若干含 `<desc_id=9001+>` 标记的样本
2. 验证每个样本中的 9001+ 标记都能在 term_glossaries 表中找到对应记录
3. 展示标记上下文，便于人工核对渲染效果

用法：
    py tools/_sample_v51_markers.py [--limit N]
"""
import argparse
import re
import sqlite3
from pathlib import Path

RUNTIME_DB = Path.home() / 'AppData' / 'Roaming' / 'com.loyshowdown' / 'Loy Showdown' / 'loy_showdown.sqlite'
SEED_DB = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'

# 匹配 <desc_id=xxx>名词</> 标记，捕获 desc_id 和名词
MARKER_PATTERN = re.compile(r'<desc_id=(\d+)>([^<]+)</>')


def extract_markers(text: str) -> list[tuple[int, str]]:
    """提取文本中所有 <desc_id=xxx>名词</> 标记。"""
    if not text:
        return []
    return [(int(m.group(1)), m.group(2)) for m in MARKER_PATTERN.finditer(text)]


def show_sample(db_path: Path, label: str, limit: int = 5) -> None:
    """从指定 DB 抽样展示含 9001+ 标记的实体。"""
    print(f'\n{"=" * 70}')
    print(f'抽样 {label}: {db_path}')
    print(f'{"=" * 70}')

    if not db_path.exists():
        print(f'  ❌ DB 不存在')
        return

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    # 预加载所有 custom 术语（desc_id 9001-9027）
    cur.execute(
        "SELECT official_desc_id, uid, term, description, display_group "
        "FROM term_glossaries WHERE official_desc_id BETWEEN 9001 AND 9027"
    )
    custom_map = {row['official_desc_id']: dict(row) for row in cur.fetchall()}
    print(f'\n预加载 {len(custom_map)} 条 custom 术语（desc_id 9001-9027）')

    for table_name, id_col, name_col, desc_col in [
        ('traits', 'trait_uid', 'trait_name', 'description'),
        ('skills', 'skill_uid', 'name', 'description'),
        ('trait_effects', 'id', 'effect_label', 'effect_text'),
    ]:
        # name_expr: trait_effects 的 effect_label 可能为空，COALESCE 回退到 trait_uid+effect_index
        if table_name == 'trait_effects':
            name_expr = (
                f"COALESCE(NULLIF({name_col}, ''), "
                f"'effect#' || effect_index || ' (' || trait_uid || ')')"
            )
        else:
            name_expr = name_col

        cur.execute(
            f"SELECT {id_col}, {name_expr} AS name, {desc_col} AS desc "
            f"FROM {table_name} "
            f"WHERE {desc_col} LIKE '%<desc_id=9___>%' "
            f"LIMIT ?",
            (limit,)
        )
        rows = cur.fetchall()

        print(f'\n── [{table_name}] 抽样 {len(rows)} 条（含 <desc_id=9001+> 标记）──')
        for i, row in enumerate(rows, 1):
            desc = row['desc'] or ''
            markers = extract_markers(desc)
            v51_markers = [(d, t) for d, t in markers if 9001 <= d <= 9027]
            other_markers = [(d, t) for d, t in markers if not (9001 <= d <= 9027)]

            print(f'\n  [{i}] {row["name"]} ({id_col}={row[id_col]})')
            print(f'      v51 标记数: {len(v51_markers)} / 其他标记数: {len(other_markers)}')

            # 验证每个 v51 标记是否在 custom_map 中找到
            for desc_id, term_text in v51_markers:
                term_data = custom_map.get(desc_id)
                if term_data:
                    print(f'      ✅ <desc_id={desc_id}>{term_text}</> → '
                          f'uid={term_data["uid"]}, term="{term_data["term"]}", '
                          f'group={term_data["display_group"]}')
                else:
                    print(f'      ❌ <desc_id={desc_id}>{term_text}</> → '
                          f'数据库中未找到对应记录')

            # 展示描述片段（含 v51 标记上下文）
            if v51_markers:
                # 找到第一个 v51 标记的上下文
                first_desc_id = v51_markers[0][0]
                pattern = re.compile(
                    rf'(.{{0,40}}<desc_id={first_desc_id}>[^<]+</>.{{0,40}})'
                )
                m = pattern.search(desc)
                if m:
                    print(f'      上下文: ...{m.group(1)}...')

    conn.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--limit', type=int, default=5,
                        help='每张表抽样的最大条数（默认 5）')
    args = parser.parse_args()

    show_sample(SEED_DB, 'seed DB', limit=args.limit)
    show_sample(RUNTIME_DB, 'runtime DB', limit=args.limit)


if __name__ == '__main__':
    main()
