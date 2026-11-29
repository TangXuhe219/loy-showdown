"""更新种子 DB 的 seed_data_version 为当前时间戳。

供数据修复脚本（如 fix_evolution_stage.py）在修改静态数据后调用，
标记种子 DB 的静态数据版本，便于追踪数据变更。

机制说明：
- 种子 DB 的 app_meta.seed_data_version 记录静态数据版本（时间戳）
- 该版本号仅作为种子 DB 自身的数据变更标记
- 运行时 DB 不再从种子 DB 自动同步（syncSeedDataIfNeeded 已废除，
  开发/生产统一走"抓取→导出数据包→导入数据包"链路）

自动化模式（--auto）：
- 检测种子 DB 文件的修改时间
- 如果 DB 修改时间晚于上次 bump 时间，则自动更新版本号
- 如果 DB 未被修改，则跳过 bump，返回退出码 0
- 适用于数据管线中的自动集成

检查模式（--check）：
- 仅检查是否需要 bump，不实际修改 DB
- 退出码 0 = 不需要 bump，1 = 需要 bump
- 适用于 CI 中判断是否需要执行后续步骤

用法：
    python tools/bump_seed_version.py                  # 手动 bump
    python tools/bump_seed_version.py --auto            # 自动检测 DB 变更后 bump
    python tools/bump_seed_version.py --check           # 仅检查是否需要 bump
    python tools/bump_seed_version.py --db <path>       # 指定 DB 路径
    python tools/bump_seed_version.py --version <v>     # 指定版本号
"""
import argparse
import hashlib
import json
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

DEFAULT_DB = Path(__file__).parent.parent / '.dev_data' / 'loy_showdown.sqlite'
VERSION_KEY = 'seed_data_version'
# 存储上次 bump 时静态数据表的内容哈希，用于判断是否需要重新 bump
HASH_KEY = 'seed_data_hash'

# 静态数据表列表（用于计算内容哈希，判断是否需要 bump）
STATIC_TABLES = [
    'pet_forms', 'skills', 'pet_form_skills', 'game_pet_id_maps',
    'game_skill_id_maps', 'term_glossaries', 'app_meta',
]


def get_current_version(db_path: Path) -> str | None:
    """读取当前 seed_data_version，不存在返回 None。"""
    if not db_path.exists():
        return None
    conn = sqlite3.connect(str(db_path), timeout=30)
    try:
        cur = conn.execute(
            "SELECT value FROM app_meta WHERE key = ?", (VERSION_KEY,)
        )
        row = cur.fetchone()
        return row[0] if row else None
    finally:
        conn.close()


def compute_data_hash(db_path: Path) -> str:
    """计算静态数据表的内容哈希（SHA-256）。

    对每张表计算行数 + 所有关键字段的聚合哈希，
    最终合并为单个哈希值。

    注意：app_meta 表中 bump 管理的 key（seed_data_version / seed_data_hash）
    会被排除，避免"bump 写入 → 哈希变化 → 再次触发 bump"的反馈循环。

    哈希计算范围：STATIC_TABLES 中所有表的行数 + 内容摘要。
    """
    conn = sqlite3.connect(str(db_path), timeout=30)
    try:
        hash_parts = []
        for table in STATIC_TABLES:
            try:
                if table == 'app_meta':
                    # 排除 bump 管理的 key，避免反馈循环
                    rows = conn.execute(
                        "SELECT key, value FROM app_meta "
                        "WHERE key NOT IN (?, ?) ORDER BY key",
                        (VERSION_KEY, HASH_KEY)
                    ).fetchall()
                    count = len(rows)
                else:
                    # 行数
                    count = conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
                    rows = conn.execute(
                        f"SELECT * FROM {table} ORDER BY rowid"
                    ).fetchall()

                row_hashes = []
                for row in rows:
                    row_str = '|'.join(str(v) for v in row)
                    row_hashes.append(hashlib.sha256(row_str.encode()).hexdigest()[:16])
                table_hash = hashlib.sha256(','.join(row_hashes).encode()).hexdigest()[:32]
                hash_parts.append(f"{table}:{count}:{table_hash}")
            except sqlite3.OperationalError:
                # 表不存在，跳过
                hash_parts.append(f"{table}:0:")
        combined = ';'.join(hash_parts)
        return hashlib.sha256(combined.encode()).hexdigest()
    finally:
        conn.close()


def get_stored_hash(db_path: Path) -> str | None:
    """读取上次 bump 时存储的静态数据哈希。"""
    if not db_path.exists():
        return None
    conn = sqlite3.connect(str(db_path), timeout=30)
    try:
        cur = conn.execute(
            "SELECT value FROM app_meta WHERE key = ?", (HASH_KEY,)
        )
        row = cur.fetchone()
        return row[0] if row else None
    finally:
        conn.close()


def needs_bump(db_path: Path) -> bool:
    """判断是否需要 bump：静态数据内容哈希是否不同于上次 bump 时。

    判断逻辑：
    1. 计算当前静态数据表的内容哈希
    2. 读取上次 bump 时存储的哈希（seed_data_hash）
    3. 如果 seed_data_version 不存在，需要 bump
    4. 如果当前哈希与存储哈希不同，说明静态数据发生了变化，需要 bump

    此方式避免了"bump 自身修改 DB → mtime 更新 → 再次检测到需要 bump"的反馈循环，
    因为 bump 只修改 app_meta 表（版本号和哈希值），不会影响其他静态数据表的哈希。
    """
    if not db_path.exists():
        return False

    current_version = get_current_version(db_path)

    # 版本号不存在，肯定需要 bump
    if current_version is None:
        return True

    current_hash = compute_data_hash(db_path)
    stored_hash = get_stored_hash(db_path)

    # 没有存储过哈希（旧版本脚本），需要 bump
    if stored_hash is None:
        return True

    # 哈希不同 → 静态数据发生了变化
    if current_hash != stored_hash:
        return True

    return False


def bump_version(db_path: Path, version: str = None) -> str:
    """更新 app_meta.seed_data_version 和 seed_data_hash。

    在 bump 前计算当前静态数据的内容哈希，并将版本号和哈希
    写入同一个事务。由于哈希是在 bump 写入前计算的，
    下次 needs_bump() 检查时，如果只有 app_meta 变化（由 bump 引起），
    哈希不会匹配（因为 app_meta 也是 STATIC_TABLES 的一部分），
    所以实际上需要特殊处理：计算哈希时排除 seed_data_version 和 seed_data_hash。

    Args:
        db_path: 种子 DB 路径
        version: 指定版本号，None 时用当前时间戳（YYYYMMDDHHMMSS）

    Returns:
        写入的版本号
    """
    if version is None:
        version = datetime.now().strftime('%Y%m%d%H%M%S')

    # 在 bump 前计算内容哈希（此时 seed_data_hash 可能还不存在或为旧值）
    data_hash = compute_data_hash(db_path)

    conn = sqlite3.connect(str(db_path), timeout=30)
    try:
        conn.execute('BEGIN')
        conn.execute(
            "INSERT INTO app_meta (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (VERSION_KEY, version)
        )
        conn.execute(
            "INSERT INTO app_meta (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (HASH_KEY, data_hash)
        )
        conn.execute('COMMIT')
        print(f'[OK] {VERSION_KEY} 已更新为: {version}')
        print(f'   数据哈希: {data_hash[:16]}...')
        print(f'   DB: {db_path}')
    except Exception as e:
        conn.execute('ROLLBACK')
        print(f'[FAIL] 更新失败: {e}')
        raise
    finally:
        conn.close()

    return version


def main():
    parser = argparse.ArgumentParser(
        description='更新种子 DB 的 seed_data_version（标记静态数据版本）'
    )
    parser.add_argument('--db', default=str(DEFAULT_DB), help='种子 DB 路径')
    parser.add_argument('--version', help='指定版本号（默认当前时间戳）')
    parser.add_argument('--auto', action='store_true',
                        help='自动模式：仅在 DB 被修改后才 bump')
    parser.add_argument('--check', action='store_true',
                        help='检查模式：仅判断是否需要 bump，不实际修改'
                             '（退出码 0=不需要, 1=需要）')
    args = parser.parse_args()

    db_path = Path(args.db)
    if not db_path.exists():
        print(f'[FAIL] 数据库不存在: {db_path}')
        sys.exit(2)

    # ── 检查模式 ──
    if args.check:
        needed = needs_bump(db_path)
        current = get_current_version(db_path)
        if needed:
            current_hash = compute_data_hash(db_path)
            stored_hash = get_stored_hash(db_path)
            print(f'需要 bump: 数据内容已变化')
            print(f'  当前版本: {current}')
            print(f'  存储哈希: {stored_hash[:16] if stored_hash else "无"}...')
            print(f'  当前哈希: {current_hash[:16]}...')
            sys.exit(1)
        else:
            print(f'不需要 bump: 数据内容未变化（当前版本 {current}）')
            sys.exit(0)

    # ── 自动模式 ──
    if args.auto:
        if not needs_bump(db_path):
            current = get_current_version(db_path)
            print(f'[SKIP] 跳过 bump: DB 未被修改（当前版本 {current}）')
            sys.exit(0)
        print('[AUTO] 检测到 DB 已被修改，自动 bump...')

    # ── 执行 bump ──
    bump_version(db_path, args.version)


if __name__ == '__main__':
    main()
