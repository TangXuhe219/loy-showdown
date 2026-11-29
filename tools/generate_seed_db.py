#!/usr/bin/env python3
"""
生成预填充种子数据库 assets/seed_data/seed.db。

从权威开发库 .dev_data/loy_showdown.sqlite 复制、清洗用户数据、更新元信息，
使构建版 App 首次启动时直接复制此文件到运行时位置，跳过 JSON 导入流程。

使用方法：
    python tools/generate_seed_db.py

前置条件：
    - .dev_data/loy_showdown.sqlite 存在（权威开发库）
    - assets/seed_data/manifest.json 的 pack_version / build_id 是最新的

输出：
    assets/seed_data/seed.db（预填充 SQLite，含全部参考数据，无用户数据）
"""

import json
import os
import shutil
import sqlite3
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
# 2026-09-12 修正：项目根已无 loy_showdown.sqlite（原为 Flutter 运行时产物，已随参考端冻结移除）。
# 权威开发库现位于 .dev_data/loy_showdown.sqlite（与 tools/refresh_nrc_assets.py 的 DEFAULT_DB 同源口径）。
SRC_DB = PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite'
DST_DB = PROJECT_ROOT / 'assets' / 'seed_data' / 'seed.db'
MANIFEST = PROJECT_ROOT / 'assets' / 'seed_data' / 'manifest.json'


def main():
    if not SRC_DB.exists():
        print(f'❌ 未找到源数据库: {SRC_DB}')
        print('   权威开发库缺失，请先恢复 .dev_data/loy_showdown.sqlite')
        return 1

    # 1. 读取 manifest 获取当前版本号
    if not MANIFEST.exists():
        print(f'❌ 未找到 manifest: {MANIFEST}')
        return 1
    with open(MANIFEST, encoding='utf-8') as f:
        manifest = json.load(f)
    pack_version = manifest.get('pack_version', '0.0.0')
    build_id = manifest.get('build_id', '')
    pack_id = manifest.get('pack_id', 'unknown')
    pack_family_id = manifest.get('pack_family_id', '')
    schema_version = manifest.get('schema_version', '6.0')

    print(f'📦 数据包: {pack_id}')
    print(f'📌 版本:   {pack_version}')
    print(f'🔨 构建:   {build_id}')

    # ── 漂移防护（2026-08-09 新增）──
    # 背景：曾出现 manifest.json 更新到 2.0.23 但 seed.db 未重新生成
    # （仍为 2.0.19）→ 全新安装首次启动触发全量 JSON 导入（10-30s）。
    # 这里在生成前检查 manifest 是否比源数据库新，若是则提示先重新导出数据包，
    # 确保 seed.db 数据与 manifest/JSON 同步（同一数据源生成）。
    src_mtime = SRC_DB.stat().st_mtime
    manifest_mtime = MANIFEST.stat().st_mtime
    if manifest_mtime > src_mtime:
        import datetime
        src_time = datetime.datetime.fromtimestamp(src_mtime).strftime('%Y-%m-%d %H:%M:%S')
        manifest_time = datetime.datetime.fromtimestamp(manifest_mtime).strftime('%Y-%m-%d %H:%M:%S')
        print(f'⚠️  警告: manifest.json（{manifest_time}）比源数据库（{src_time}）新')
        print('   请确认 loy_showdown.sqlite 已包含最新数据包内容；')
        print('   若 manifest 是由更新的数据库导出的，请先同步源数据库再生成 seed.db，')
        print('   否则 seed.db 数据与 manifest/JSON 可能不一致。')

    # 2. 复制源数据库
    shutil.copy2(str(SRC_DB), str(DST_DB))
    src_size = SRC_DB.stat().st_size
    print(f'📋 复制完成: {src_size // 1024}KB → {DST_DB.name}')

    conn = sqlite3.connect(str(DST_DB))
    cur = conn.cursor()

    # 3. 清空用户数据表（保留结构）
    user_tables = [
        'battle_turns', 'battles', 'teams', 'team_members',
        'pet_builds', 'match_report_queues',
        'pet_usage_stats', 'team_winrate_stats',
        # v64-v66 新增的用户数据表（2026-08-09 补充，防止开发数据带入种子库）：
        'battle_upload_queues', 'experience_records',
        'matchup_matrix', 'pet_common_builds',
    ]
    for t in user_tables:
        cur.execute(f'DELETE FROM [{t}]')
        print(f'   🧹 清空 {t}')

    # 4. 更新 app_meta 匹配当前 manifest
    meta_updates = {
        'active_pack_id': pack_id,
        'active_pack_version': pack_version,
        'active_pack_family_id': pack_family_id,
        # 2026-08-09 新增：active_pack_build_id 与 manifest.build_id 对齐。
        # 背景：客户端 update_check_provider 上报 data_build_id 读取此键，
        # 缺失时上报为空 → 服务端 _needsDataHotUpdate 判定"客户端无 buildId
        # 但服务端有 → 需要热更"→ 全新安装每次启动误触发热更下载。
        'active_pack_build_id': build_id,
        'data_version': pack_version,
        'data_build_id': build_id,
        'bundled_seed_db': 'true',
    }
    for key, value in meta_updates.items():
        cur.execute(
            'INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)',
            (key, value),
        )
        print(f'   📝 app_meta: {key} = {value}')

    # 5. 设定 seed_initialized = true（初始化代码会跳过 JSON 导入）
    cur.execute(
        'INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)',
        ('seed_initialized', 'true'),
    )
    print(f'   ✅ seed_initialized = true（跳过 JSON 导入）')

    conn.commit()

    # 6. 验证
    print('\n--- 验证 ---')
    cur.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    tables = [r[0] for r in cur.fetchall()]
    print(f'📊 表数: {len(tables)}')

    reference_tables = [
        'pet_forms', 'skills', 'traits', 'types', 'type_matchups',
        'term_glossaries', 'resonance_magics', 'game_pet_id_maps',
        'game_skill_id_maps', 'pet_form_skills', 'pet_form_manual_overrides',
    ]
    for t in reference_tables:
        if t in tables:
            cur.execute(f'SELECT COUNT(*) FROM [{t}]')
            cnt = cur.fetchone()[0]
            print(f'   ✅ {t}: {cnt} 行')
        else:
            print(f'   ❌ {t}: 表不存在')

    for t in user_tables:
        if t in tables:
            cur.execute(f'SELECT COUNT(*) FROM [{t}]')
            cnt = cur.fetchone()[0]
            status = '✅' if cnt == 0 else '❌'
            print(f'   {status} {t}: {cnt} 行（期望 0）')
        else:
            print(f'   ✅ {t}: 不存在（未创建过，正常）')

    cur.execute("SELECT key, value FROM app_meta ORDER BY key")
    print('\n📝 app_meta 内容:')
    for k, v in cur.fetchall():
        print(f'   {k}: {v}')

    conn.close()
    dst_size = DST_DB.stat().st_size
    ratio = (1 - dst_size / src_size) * 100
    print(f'\n📦 生成完成: {DST_DB} ({dst_size // 1024}KB, 缩减 {ratio:.0f}%)')
    return 0


if __name__ == '__main__':
    exit(main())