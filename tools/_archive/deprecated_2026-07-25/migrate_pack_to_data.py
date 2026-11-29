#!/usr/bin/env python3
"""一次性数据迁移脚本：pack_versions → data_versions（阶段 1 ZIP 弃用）。

将旧架构 pack_families + pack_versions 两表中的 JSON 字段迁移到
新架构 data_versions 单表，并可选地上传 JSON 文件到 R2 对象存储
（首次 R2 同步，使客户端热更新链路可用）。

迁移目标（参考实施计划 §5.4）：
1. 从 pack_versions 表读取指定 (family_id, version) 记录
2. 校验 JSON 字段完整性（manifest/pets/skills/type_chart 必填）
3. 计算 data_sha256（manifest+pets+skills+type_chart+traits+plugins 拼接后 SHA256）
4. 写入 data_versions 表（version 改为 --target-version，r2_prefix 改为 --r2-prefix）
5. 上传 JSON 到 R2（如配置了 R2 凭证 + boto3 已安装）
6. 激活新版本（UPDATE data_versions SET is_active = (version = :target_version)）

迁移前的安全准备：
- 自动备份 pack_versions + pack_families 全表到 pack_versions_backup_{ts}.json
- 迁移失败时打印回滚命令

设计决策：
- **不依赖服务端运行**：脚本直接连数据库（SQLite 或 PostgreSQL），避免停服影响
- **不修改 pack_versions/pack_families 原表**：仅复制数据到 data_versions
  （旧表保留供回滚，7 天后由 DBA 手动 DROP）
- **R2 上传可选**：boto3 未安装或 R2 凭证缺失时跳过，仅告警
- **幂等性**：可重复执行（INSERT OR REPLACE），重复运行不会产生脏数据
- **数据库类型自适应**：
  - 优先使用 PostgreSQL（生产环境，需 psycopg2 + --pg-url 或 PG_URL 环境变量）
  - 回退到 SQLite（本地测试，--db 指定路径）

用法示例（参考 §11.2）：
    # PostgreSQL（生产环境，推荐）
    python tools/migrate_pack_to_data.py \\
        --pg-url postgresql://user:pass@host:5432/loy_showdown \\
        --source-pack-family com.loyshowdown.roco2026-7-7 \\
        --source-version 2.0.1 \\
        --target-version 1.0.0 \\
        --r2-prefix data/1.0.0/

    # SQLite（本地测试）
    python tools/migrate_pack_to_data.py \\
        --db /path/to/loy_showdown.sqlite \\
        --source-pack-family com.loyshowdown.official \\
        --source-version 2.0.1

参数说明：
    --pg-url URL           PostgreSQL 连接串（优先级高于 --db，
                           也可通过 PG_URL / DATABASE_URL 环境变量）
    --db PATH              SQLite 数据库路径（默认 loy_showdown.sqlite）
    --source-pack-family   源 pack_versions.family_id（必填）
    --source-version       源 pack_versions.version（必填）
    --target-version       目标 data_versions.version（默认 1.0.0）
    --target-build-id      目标 build_id（默认当前 UTC 时间 YYYYMMDDHHMMSS）
    --r2-prefix PREFIX     R2 存储前缀（默认 data/{target-version}/）
    --no-activate          不激活新版本（默认激活）
    --no-backup            跳过自动备份 pack_versions（默认备份）
    --no-r2-upload         跳过 R2 上传（默认尝试上传）
    --r2-bucket NAME       R2 bucket 名称（也可通过 R2_DATA_BUCKET 环境变量）
    --r2-access-key KEY    R2 access key（也可通过 R2_DATA_ACCESS_KEY 环境变量）
    --r2-secret-key KEY    R2 secret key（也可通过 R2_DATA_SECRET_KEY 环境变量）
    --r2-endpoint-url URL  R2 endpoint URL（也可通过 R2_DATA_ENDPOINT_URL 环境变量）
    --dry-run              仅打印计划不实际写 DB / R2

退出码：
    0  成功
    1  参数错误 / 源记录不存在 / JSON 字段缺失
    2  DB 操作失败
    3  R2 上传失败（DB 已写入，但 R2 同步未完成）
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

# 项目根目录（loy_showdown/），用于计算默认 DB 路径
REPO_ROOT = Path(__file__).resolve().parent.parent

# 默认 SQLite 数据库路径
DEFAULT_DB_PATH = REPO_ROOT / 'loy_showdown.sqlite'

# 标准 JSON 文件名（与 DataRegistry.uploadJson 顺序一致）
JSON_FILE_FIELDS = [
    ('manifest', 'manifest_json'),
    ('pets', 'pets_json'),
    ('skills', 'skills_json'),
    ('type_chart', 'type_chart_json'),
    ('traits', 'traits_json'),       # 可空
    ('plugins', 'plugins_json'),     # 可空
]

# 标准上传到 R2 的文件名（manifest/pets/skills/type_chart/traits/plugins）
R2_FILENAMES = ['manifest.json', 'pets.json', 'skills.json', 'type_chart.json',
                'traits.json', 'plugins.json']


def compute_data_sha256(manifest: str, pets: str, skills: str, type_chart: str,
                        traits: str | None = None, plugins: str | None = None) -> str:
    """计算 data_sha256（与 Dart DataRegistry._computeDataSha256 一致）。

    计算方式：按固定顺序拼接 manifest + pets + skills + type_chart
    + traits（如有）+ plugins（如有），UTF-8 编码后 SHA256。
    """
    buffer = manifest + pets + skills + type_chart
    if traits is not None:
        buffer += traits
    if plugins is not None:
        buffer += plugins
    return hashlib.sha256(buffer.encode('utf-8')).hexdigest()


def generate_build_id() -> str:
    """生成 build_id（YYYYMMDDHHMMSS 格式，UTC 时间）。"""
    now = datetime.now(timezone.utc)
    return now.strftime('%Y%m%d%H%M%S')


def _open_dict_cursor(conn):
    """根据数据库类型打开返回 dict 的 cursor。

    - SQLite：通过 conn.row_factory = sqlite3.Row + 普通 cursor 实现
    - PostgreSQL：通过 psycopg2 RealDictCursor 实现
    返回 cursor，调用方负责关闭。
    """
    try:
        import psycopg2.extras  # type: ignore
        if hasattr(conn, 'cursor') and 'psycopg2' in type(conn).__module__:
            return conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
    except ImportError:
        pass
    # sqlite3：设置 row_factory 让 fetchall 返回 sqlite3.Row（支持 dict() 转换）
    conn.row_factory = sqlite3.Row
    return conn.cursor()


def backup_pack_tables(conn, db_label: str, backup_path: Path) -> None:
    """备份 pack_families + pack_versions 全表到 JSON 文件（用于回滚）。

    [conn] 为已打开的数据库连接（sqlite3.Connection 或 psycopg2.connection）。
    [db_label] 仅用于日志显示（如 'SQLite: /path/to/db' 或 'PostgreSQL: host=db'）。
    """
    cur = _open_dict_cursor(conn)
    try:
        cur.execute('SELECT * FROM pack_families')
        pack_families = [dict(r) for r in cur.fetchall()]
        cur.execute('SELECT * FROM pack_versions')
        pack_versions = [dict(r) for r in cur.fetchall()]

        backup = {
            'backup_at': datetime.now(timezone.utc).isoformat(),
            'db_label': db_label,
            'pack_families_count': len(pack_families),
            'pack_versions_count': len(pack_versions),
            'pack_families': pack_families,
            'pack_versions': pack_versions,
        }
        backup_path.write_text(
            json.dumps(backup, ensure_ascii=False, indent=2),
            encoding='utf-8',
        )
        print(f'  ✅ 备份完成：{backup_path} '
              f'(pack_families={len(pack_families)}, pack_versions={len(pack_versions)})')
    finally:
        cur.close()


def fetch_pack_version(conn, db_type: str,
                      family_id: str, version: str) -> dict | None:
    """从 pack_versions 表读取指定 (family_id, version) 记录。

    [db_type] 为 'sqlite' 或 'postgres'，决定 row_factory 设置。
    返回 None 表示记录不存在。
    """
    if db_type == 'sqlite':
        conn.row_factory = sqlite3.Row
        cur = conn.execute(
            'SELECT * FROM pack_versions WHERE family_id = ? AND version = ?',
            (family_id, version),
        )
        row = cur.fetchone()
        return dict(row) if row else None
    else:  # postgres
        try:
            import psycopg2.extras  # type: ignore
            cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
        except ImportError:
            cur = conn.cursor()
        cur.execute(
            'SELECT * FROM pack_versions WHERE family_id = %s AND version = %s',
            (family_id, version),
        )
        row = cur.fetchone()
        cur.close()
        return dict(row) if row else None


def upsert_data_version(conn, db_type: str, *,
                        version: str, build_id: str,
                        manifest_json: str, pets_json: str,
                        skills_json: str, type_chart_json: str,
                        traits_json: str | None,
                        plugins_json: str | None,
                        min_app_version: str,
                        rollout_percentage: int,
                        data_sha256: str,
                        file_manifest_json: str | None,
                        r2_prefix: str,
                        uploaded_at: str) -> None:
    """写入 data_versions 表（INSERT OR REPLACE / ON CONFLICT）。

    SQLite 用 INSERT OR REPLACE；PostgreSQL 用 ON CONFLICT (version) DO UPDATE。
    is_active 字段不在此处设置，由 activate_data_version 单独维护。
    """
    created_at = datetime.now(timezone.utc).isoformat()
    if db_type == 'sqlite':
        conn.execute(
            """
            INSERT OR REPLACE INTO data_versions (
                version, build_id, manifest_json, pets_json, skills_json,
                type_chart_json, traits_json, plugins_json, min_app_version,
                rollout_percentage, data_sha256, file_manifest_json,
                r2_prefix, is_active, uploaded_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (version, build_id, manifest_json, pets_json, skills_json,
             type_chart_json, traits_json, plugins_json, min_app_version,
             rollout_percentage, data_sha256, file_manifest_json,
             r2_prefix, False, uploaded_at, created_at),
        )
    else:  # postgres
        cur = conn.cursor()
        # PostgreSQL：ON CONFLICT (version) DO UPDATE（UPSERT）
        # 注意：is_active 不更新（由 activate_data_version 单独维护）
        cur.execute(
            """
            INSERT INTO data_versions (
                version, build_id, manifest_json, pets_json, skills_json,
                type_chart_json, traits_json, plugins_json, min_app_version,
                rollout_percentage, data_sha256, file_manifest_json,
                r2_prefix, is_active, uploaded_at, created_at
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (version) DO UPDATE SET
                build_id = EXCLUDED.build_id,
                manifest_json = EXCLUDED.manifest_json,
                pets_json = EXCLUDED.pets_json,
                skills_json = EXCLUDED.skills_json,
                type_chart_json = EXCLUDED.type_chart_json,
                traits_json = EXCLUDED.traits_json,
                plugins_json = EXCLUDED.plugins_json,
                min_app_version = EXCLUDED.min_app_version,
                rollout_percentage = EXCLUDED.rollout_percentage,
                data_sha256 = EXCLUDED.data_sha256,
                file_manifest_json = EXCLUDED.file_manifest_json,
                r2_prefix = EXCLUDED.r2_prefix,
                uploaded_at = EXCLUDED.uploaded_at
            """,
            (version, build_id, manifest_json, pets_json, skills_json,
             type_chart_json, traits_json, plugins_json, min_app_version,
             rollout_percentage, data_sha256, file_manifest_json,
             r2_prefix, False, uploaded_at, created_at),
        )
        cur.close()


def activate_data_version(conn, db_type: str, version: str) -> str | None:
    """激活指定版本（单事务，与 ServerDatabase.activateDataVersion 一致）。

    返回被取消激活的旧版本号（如有），无则返回 None。
    """
    if db_type == 'sqlite':
        cur = conn.execute(
            "SELECT version FROM data_versions WHERE is_active = 1 LIMIT 1"
        )
        row = cur.fetchone()
        previous_active = row[0] if row else None
        conn.execute("UPDATE data_versions SET is_active = 0")
        conn.execute(
            "UPDATE data_versions SET is_active = 1 WHERE version = ?",
            (version,),
        )
    else:  # postgres
        cur = conn.cursor()
        cur.execute(
            "SELECT version FROM data_versions WHERE is_active = TRUE LIMIT 1"
        )
        row = cur.fetchone()
        previous_active = row[0] if row else None
        cur.execute("UPDATE data_versions SET is_active = FALSE")
        cur.execute(
            "UPDATE data_versions SET is_active = TRUE WHERE version = %s",
            (version,),
        )
        cur.close()
    return previous_active


def upload_to_r2(*, bucket: str, access_key: str, secret_key: str,
                 endpoint_url: str, r2_prefix: str,
                 json_fields: dict[str, str]) -> dict[str, str]:
    """上传 JSON 字段到 R2（使用 boto3 S3 兼容 API）。

    返回每个字段上传后的 R2 key（如 {'manifest.json': 'data/1.0.0/manifest.json'}）。

    失败时抛异常（调用方捕获并打印错误信息）。
    """
    try:
        import boto3  # type: ignore
        from botocore.config import Config  # type: ignore
    except ImportError as e:
        raise RuntimeError(
            'boto3 未安装。请运行 `pip install boto3` 后重试，'
            '或使用 --no-r2-upload 跳过 R2 上传（仅迁移 DB）'
        ) from e

    # R2 使用 path-style addressing（与 S3 virtual-hosted 不同）
    # 且 region 固定为 'auto'（与 R2Storage.dart 实现一致）
    s3 = boto3.client(
        's3',
        endpoint_url=endpoint_url,
        aws_access_key_id=access_key,
        aws_secret_access_key=secret_key,
        region_name='auto',
        config=Config(s3={'addressing_style': 'path'}),
    )

    uploaded_keys: dict[str, str] = {}
    for filename, content in json_fields.items():
        if content is None:
            continue
        key = f'{r2_prefix}{filename}'
        s3.put_object(
            Bucket=bucket,
            Key=key,
            Body=content.encode('utf-8'),
            ContentType='application/json',
        )
        uploaded_keys[filename] = key
    return uploaded_keys


def main() -> int:
    parser = argparse.ArgumentParser(
        description='一次性数据迁移脚本：pack_versions → data_versions（阶段 1 ZIP 弃用）',
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    # 数据库连接（二选一）
    parser.add_argument('--pg-url',
                        default=os.environ.get('PG_URL')
                        or os.environ.get('DATABASE_URL'),
                        help='PostgreSQL 连接串（优先级高于 --db，'
                             '也可通过环境变量 PG_URL / DATABASE_URL）')
    parser.add_argument('--db', default=str(DEFAULT_DB_PATH),
                        help=f'SQLite 数据库路径（默认：{DEFAULT_DB_PATH}，'
                             f'仅当未指定 --pg-url 时使用）')

    parser.add_argument('--source-pack-family', required=True,
                        help='源 pack_versions.family_id（必填）')
    parser.add_argument('--source-version', required=True,
                        help='源 pack_versions.version（必填）')
    parser.add_argument('--target-version', default='1.0.0',
                        help='目标 data_versions.version（默认：1.0.0）')
    parser.add_argument('--target-build-id', default=None,
                        help='目标 build_id（默认：当前 UTC 时间 YYYYMMDDHHMMSS）')
    parser.add_argument('--r2-prefix', default=None,
                        help='R2 存储前缀（默认：data/{target-version}/）')

    # R2 配置
    parser.add_argument('--r2-bucket', default=os.environ.get('R2_DATA_BUCKET'),
                        help='R2 bucket 名称（或环境变量 R2_DATA_BUCKET）')
    parser.add_argument('--r2-access-key',
                        default=os.environ.get('R2_DATA_ACCESS_KEY'),
                        help='R2 access key（或环境变量 R2_DATA_ACCESS_KEY）')
    parser.add_argument('--r2-secret-key',
                        default=os.environ.get('R2_DATA_SECRET_KEY'),
                        help='R2 secret key（或环境变量 R2_DATA_SECRET_KEY）')
    parser.add_argument('--r2-endpoint-url',
                        default=os.environ.get('R2_DATA_ENDPOINT_URL'),
                        help='R2 endpoint URL（或环境变量 R2_DATA_ENDPOINT_URL）')

    # 行为开关
    parser.add_argument('--no-activate', action='store_true',
                        help='不激活新版本（默认激活）')
    parser.add_argument('--no-backup', action='store_true',
                        help='跳过自动备份 pack_versions（默认备份）')
    parser.add_argument('--no-r2-upload', action='store_true',
                        help='跳过 R2 上传（默认尝试上传）')
    parser.add_argument('--dry-run', action='store_true',
                        help='仅打印计划不实际写 DB / R2')
    args = parser.parse_args()

    # ------------------------------------------------------------------
    # 1. 参数补全 + 校验
    # ------------------------------------------------------------------
    target_build_id = args.target_build_id or generate_build_id()
    r2_prefix = args.r2_prefix or f'data/{args.target_version}/'

    # 决定数据库类型 + 打开连接
    if args.pg_url:
        try:
            import psycopg2  # type: ignore
        except ImportError:
            print('❌ 已指定 --pg-url 但 psycopg2 未安装', file=sys.stderr)
            print('   安装：pip install psycopg2-binary', file=sys.stderr)
            return 1
        try:
            conn = psycopg2.connect(args.pg_url)
            conn.autocommit = False
            db_type = 'postgres'
            db_label = f'PostgreSQL: {args.pg_url.split("@")[-1] if "@" in args.pg_url else args.pg_url}'
        except Exception as e:
            print(f'❌ PostgreSQL 连接失败：{e}', file=sys.stderr)
            return 2
    else:
        db_path = Path(args.db)
        if not db_path.exists():
            print(f'❌ SQLite 数据库文件不存在：{db_path}', file=sys.stderr)
            print(f'   提示：生产环境应使用 --pg-url postgresql://...',
                  file=sys.stderr)
            return 1
        conn = sqlite3.connect(str(db_path))
        conn.autocommit = False
        db_type = 'sqlite'
        db_label = f'SQLite: {db_path}'

    print('=' * 72)
    print('数据迁移：pack_versions → data_versions（阶段 1 ZIP 弃用）')
    print('=' * 72)
    print(f'  数据库            : {db_label}')
    print(f'  数据库类型        : {db_type}')
    print(f'  源 pack_family_id : {args.source_pack_family}')
    print(f'  源 version        : {args.source_version}')
    print(f'  目标 version      : {args.target_version}')
    print(f'  目标 build_id     : {target_build_id}')
    print(f'  R2 前缀           : {r2_prefix}')
    print(f'  激活新版本        : {"否" if args.no_activate else "是"}')
    print(f'  自动备份          : {"否" if args.no_backup else "是"}')
    print(f'  R2 上传           : {"否" if args.no_r2_upload else "是（若凭证+ boto3 可用）"}')
    print(f'  dry-run           : {"是" if args.dry_run else "否"}')
    print('-' * 72)

    if args.dry_run:
        print('⚠️  dry-run 模式：仅打印计划，不实际写 DB / R2')

    # ------------------------------------------------------------------
    # 2. 自动备份 pack_families + pack_versions
    # ------------------------------------------------------------------
    if not args.no_backup and not args.dry_run:
        ts = datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')
        backup_path = REPO_ROOT / 'loy_pack_workspace' / f'pack_versions_backup_{ts}.json'
        backup_path.parent.mkdir(parents=True, exist_ok=True)
        try:
            backup_pack_tables(conn, db_label, backup_path)
            print(f'  回滚命令：DELETE FROM data_versions WHERE version=\'{args.target_version}\';'
                  f' 然后从 {backup_path} 恢复 pack_versions_backup_{ts}.json')
        except Exception as e:
            print(f'❌ 备份失败：{e}', file=sys.stderr)
            conn.close()
            return 2
        print('-' * 72)

    # ------------------------------------------------------------------
    # 3. 读取 pack_versions 记录 + 迁移
    # ------------------------------------------------------------------
    try:
        row = fetch_pack_version(conn, db_type,
                                 args.source_pack_family, args.source_version)
        if row is None:
            print(f'❌ pack_versions 记录不存在：family_id={args.source_pack_family} '
                  f'version={args.source_version}', file=sys.stderr)
            return 1

        # 提取 JSON 字段（dict.keys() 兼容 sqlite3.Row 和 psycopg2 RealDictRow）
        row_keys = row.keys() if hasattr(row, 'keys') else []
        manifest_json = row['manifest_json']
        pets_json = row['pets_json']
        skills_json = row['skills_json']
        type_chart_json = row['type_chart_json']
        traits_json = row['traits_json'] if 'traits_json' in row_keys else None
        plugins_json = row['plugins_json'] if 'plugins_json' in row_keys else None
        file_manifest_json = row['file_manifest_json'] if 'file_manifest_json' in row_keys else None

        # 4. 校验必填字段
        missing = []
        if not manifest_json: missing.append('manifest_json')
        if not pets_json: missing.append('pets_json')
        if not skills_json: missing.append('skills_json')
        if not type_chart_json: missing.append('type_chart_json')
        if missing:
            print(f'❌ 必填 JSON 字段缺失：{missing}', file=sys.stderr)
            return 1

        # 从 manifest 提取 min_app_version / rollout_percentage（兜底默认值）
        try:
            manifest = json.loads(manifest_json)
            min_app_version = manifest.get('min_app_version', '')
        except json.JSONDecodeError as e:
            print(f'❌ manifest_json 解析失败：{e}', file=sys.stderr)
            return 1

        # pack_versions 可能有 min_app_version / rollout_percentage 列
        if 'min_app_version' in row_keys and row['min_app_version']:
            min_app_version = row['min_app_version']
        rollout_percentage = (
            row['rollout_percentage'] if 'rollout_percentage' in row_keys
            and row['rollout_percentage'] is not None else 100
        )

        # 5. 计算 data_sha256
        data_sha256 = compute_data_sha256(
            manifest_json, pets_json, skills_json, type_chart_json,
            traits_json, plugins_json,
        )
        uploaded_at = datetime.now(timezone.utc).isoformat()

        print(f'  ✅ pack_versions 记录读取成功')
        print(f'  - manifest schema_version: {manifest.get("schema_version", "?")}')
        print(f'  - pack_family_id: {args.source_pack_family}')
        print(f'  - 源 version: {args.source_version}')
        print(f'  - pets.json 大小: {len(pets_json)} bytes')
        print(f'  - skills.json 大小: {len(skills_json)} bytes')
        print(f'  - type_chart.json 大小: {len(type_chart_json)} bytes')
        print(f'  - traits.json: {"有" if traits_json else "无"}')
        print(f'  - plugins.json: {"有" if plugins_json else "无"}')
        print(f'  - data_sha256: {data_sha256}')
        print('-' * 72)

        if args.dry_run:
            print('✅ dry-run 模式：以上为迁移计划，未实际写 DB / R2')
            return 0

        # 6. 写入 data_versions 表
        upsert_data_version(
            conn, db_type,
            version=args.target_version,
            build_id=target_build_id,
            manifest_json=manifest_json,
            pets_json=pets_json,
            skills_json=skills_json,
            type_chart_json=type_chart_json,
            traits_json=traits_json,
            plugins_json=plugins_json,
            min_app_version=min_app_version,
            rollout_percentage=rollout_percentage,
            data_sha256=data_sha256,
            file_manifest_json=file_manifest_json,
            r2_prefix=r2_prefix,
            uploaded_at=uploaded_at,
        )
        print(f'  ✅ data_versions 已写入：version={args.target_version}')

        # 7. 激活新版本
        if not args.no_activate:
            previous = activate_data_version(conn, db_type, args.target_version)
            if previous:
                print(f'  ✅ 已激活 version={args.target_version}'
                      f'（取消旧活跃 version={previous}）')
            else:
                print(f'  ✅ 已激活 version={args.target_version}'
                      f'（此前无活跃版本）')

        conn.commit()
        print('-' * 72)

        # 8. R2 上传（可选）
        if not args.no_r2_upload:
            if not all([args.r2_bucket, args.r2_access_key,
                       args.r2_secret_key, args.r2_endpoint_url]):
                print('⚠️  R2 凭证未完整配置，跳过 R2 上传')
                print('   后续可通过 sync_to_server.py 单独上传 JSON 到 R2')
                print('   或配置 R2_DATA_BUCKET / R2_DATA_ACCESS_KEY / '
                      'R2_DATA_SECRET_KEY / R2_DATA_ENDPOINT_URL 环境变量后重跑')
            else:
                print(f'  R2 上传中：bucket={args.r2_bucket}, '
                      f'endpoint={args.r2_endpoint_url}')
                json_fields = {
                    'manifest.json': manifest_json,
                    'pets.json': pets_json,
                    'skills.json': skills_json,
                    'type_chart.json': type_chart_json,
                }
                if traits_json:
                    json_fields['traits.json'] = traits_json
                if plugins_json:
                    json_fields['plugins.json'] = plugins_json
                try:
                    uploaded = upload_to_r2(
                        bucket=args.r2_bucket,
                        access_key=args.r2_access_key,
                        secret_key=args.r2_secret_key,
                        endpoint_url=args.r2_endpoint_url,
                        r2_prefix=r2_prefix,
                        json_fields=json_fields,
                    )
                    print(f'  ✅ R2 上传成功：{len(uploaded)} 个文件')
                    for fname, key in uploaded.items():
                        print(f'     - {key}')
                except Exception as e:
                    print(f'⚠️  R2 上传失败（DB 已写入）：{e}', file=sys.stderr)
                    print('   后续可通过 sync_to_server.py 单独上传 JSON 到 R2')
                    return 3

        # 9. 完成
        print('=' * 72)
        print(f'✅ 迁移完成：data_versions version={args.target_version} '
              f'build_id={target_build_id}')
        print('=' * 72)
        print('下一步：')
        print(f'  1. 启动服务端（docker compose up -d battle-server）')
        print(f'  2. 验证：curl https://loyshowdown.com/data/active | jq .')
        print(f'  3. 验证：curl -L https://loyshowdown.com/data/files/'
              f'{args.target_version}/pets.json | jq ".forms[0].form_uid"')
        return 0

    except Exception as e:
        try:
            conn.rollback()
        except Exception:
            pass
        print(f'❌ DB 操作失败（已回滚）：{e}', file=sys.stderr)
        return 2
    finally:
        conn.close()


if __name__ == '__main__':
    sys.exit(main())
