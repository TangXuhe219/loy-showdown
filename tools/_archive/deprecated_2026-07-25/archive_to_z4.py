#!/usr/bin/env python3
"""将 active_pack.zip 归档到极空间 Z4 NAS。

阶段 1 改造说明（2026-07-20，ZIP 弃用 + 单数据包架构）：
- 阶段 1 后 active_pack.zip 不再生成（pack_active_pack.py 已删除）
- 此脚本目前不可用，保留代码仅为历史参考
- 未来如需归档能力，建议改造为归档 active_pack 目录（含 JSON 清单）到 Z4
- 或使用 R2 作为长期备份（成本更低，CDN 加速访问）

设计目标：
    每次发布数据包时，自动将 active_pack.zip 归档到 Z4，按版本号命名，
    维护 archive_manifest.json 清单，支持重复归档保护。

实际实现效果：
    1. 读取 active_pack.zip 中的 manifest.json，获取 build_id/pack_version/pack_family_id
    2. 计算 active_pack.zip 的 SHA-256（用于完整性校验和去重）
    3. 检查 Z4 归档路径可达性
    4. 检查 archive_manifest.json 是否已存在相同 build_id（重复归档保护）
    5. 复制并重命名为 active_pack_YYYYMMDD_v{version}.zip
    6. 更新 archive_manifest.json（原子写入，避免损坏）
    7. 输出归档结果统计

使用方式：
    # 从环境变量读取 Z4 路径（推荐）
    setx LOY_Z4_PACKS_ARCHIVE_PATH "\\\\z4\\loy_showdown_archive\\packs_archive"
    python tools/archive_to_z4.py

    # 显式指定路径
    python tools/archive_to_z4.py --z4-path "\\\\z4\\loy_showdown_archive\\packs_archive"

    # 试运行（不实际复制）
    python tools/archive_to_z4.py --dry-run

    # 强制归档（即使 build_id 已存在）
    python tools/archive_to_z4.py --force

    # 自定义数据包路径
    python tools/archive_to_z4.py --pack path/to/active_pack.zip

环境变量：
    LOY_Z4_PACKS_ARCHIVE_PATH - Z4 归档目录默认路径（SMB/UNC/本地路径均可）

前置条件：
    - active_pack.zip 已通过 pack_active_pack.py 生成
    - manifest.json 为 schema 5.0+（含 build_id 字段）
    - Z4 SMB 共享已挂载或 UNC 路径可访问

设计原则：
    - 跨平台：支持 Windows（SMB/UNC）、Linux（NFS/本地）、macOS
    - 原子性：archive_manifest.json 通过临时文件 + rename 原子写入
    - 幂等性：相同 build_id 不会重复归档（可通过 --force 覆盖）
    - 可追溯：archive_manifest.json 记录所有归档版本的元数据
"""
import argparse
import hashlib
import json
import os
import platform
import shutil
import socket
import sys
import tempfile
import zipfile
from datetime import datetime
from pathlib import Path

# 默认数据包路径（与 pack_active_pack.py 保持一致）
DEFAULT_PACK = Path(__file__).resolve().parent.parent / 'loy_pack_workspace' / 'active_pack.zip'

# 环境变量名
ENV_Z4_PATH = 'LOY_Z4_PACKS_ARCHIVE_PATH'

# archive_manifest.json 的 schema 版本
MANIFEST_SCHEMA = '1.0'


def read_manifest_from_zip(zip_path: Path) -> dict:
    """从 ZIP 中读取 manifest.json（不解压整个 ZIP）。

    Args:
        zip_path: active_pack.zip 路径

    Returns:
        manifest dict

    Raises:
        FileNotFoundError: ZIP 不存在
        KeyError: ZIP 中无 manifest.json
        json.JSONDecodeError: manifest.json 不是合法 JSON
    """
    if not zip_path.is_file():
        raise FileNotFoundError(f'数据包不存在: {zip_path}')

    with zipfile.ZipFile(zip_path, 'r') as zf:
        try:
            with zf.open('manifest.json') as f:
                return json.loads(f.read().decode('utf-8'))
        except KeyError:
            raise KeyError(f'{zip_path} 中未找到 manifest.json')


def compute_sha256(file_path: Path, chunk_size: int = 65536) -> str:
    """计算文件 SHA-256（分块读取，支持大文件）。

    Args:
        file_path: 文件路径
        chunk_size: 每次读取字节数（默认 64KB）

    Returns:
        SHA-256 十六进制字符串
    """
    h = hashlib.sha256()
    with open(file_path, 'rb') as f:
        while True:
            chunk = f.read(chunk_size)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def load_archive_manifest(z4_path: Path) -> dict:
    """加载 Z4 上的 archive_manifest.json。

    如果不存在，返回空清单。

    Args:
        z4_path: Z4 归档目录路径

    Returns:
        manifest dict（含 schema_version, last_updated, archives）
    """
    manifest_path = z4_path / 'archive_manifest.json'
    if not manifest_path.is_file():
        return {
            'schema_version': MANIFEST_SCHEMA,
            'last_updated': None,
            'archives': [],
        }

    try:
        return json.loads(manifest_path.read_text(encoding='utf-8'))
    except json.JSONDecodeError as e:
        print(f'[警告] archive_manifest.json 不是合法 JSON: {e}', file=sys.stderr)
        print('        将创建新的清单文件', file=sys.stderr)
        return {
            'schema_version': MANIFEST_SCHEMA,
            'last_updated': None,
            'archives': [],
        }


def save_archive_manifest(z4_path: Path, manifest: dict) -> None:
    """原子写入 archive_manifest.json。

    通过临时文件 + rename 确保原子性，避免写入中断导致清单损坏。

    Args:
        z4_path: Z4 归档目录路径
        manifest: 完整的 manifest dict
    """
    manifest_path = z4_path / 'archive_manifest.json'
    manifest['last_updated'] = datetime.now().astimezone().isoformat()

    # 原子写入：先写临时文件，再 rename
    # Windows 上 rename 会覆盖目标文件（Python 3.3+）
    with tempfile.NamedTemporaryFile(
        mode='w',
        encoding='utf-8',
        dir=str(z4_path),
        prefix='.archive_manifest_',
        suffix='.tmp',
        delete=False,
    ) as tmp:
        json.dump(manifest, tmp, ensure_ascii=False, indent=2)
        tmp_path = Path(tmp.name)

    # rename 覆盖目标文件（原子操作）
    os.replace(tmp_path, manifest_path)


def is_build_id_archived(manifest: dict, build_id: str) -> bool:
    """检查 build_id 是否已存在于归档清单中。

    Args:
        manifest: archive_manifest dict
        build_id: 数据包 build_id

    Returns:
        True 如果已存在
    """
    return any(a.get('build_id') == build_id for a in manifest.get('archives', []))


def check_z4_path_accessible(z4_path: Path) -> bool:
    """检查 Z4 路径是否可访问（目录存在且可写）。

    Args:
        z4_path: Z4 归档目录路径

    Returns:
        True 如果可访问
    """
    if not z4_path.exists():
        return False
    if not z4_path.is_dir():
        return False
    # 检查可写性（通过创建临时文件）
    try:
        test_file = z4_path / f'.write_test_{os.getpid()}'
        test_file.write_text('test', encoding='utf-8')
        test_file.unlink()
        return True
    except (PermissionError, OSError):
        return False


def get_archived_from() -> str:
    """获取归档来源标识（机器名 + 操作系统）。"""
    hostname = socket.gethostname()
    system = platform.system()
    return f'{hostname}-{system}'


def archive_pack(
    pack_path: Path,
    z4_path: Path,
    manifest: dict,
    dry_run: bool = False,
    force: bool = False,
) -> dict:
    """执行归档操作。

    Args:
        pack_path: active_pack.zip 路径
        z4_path: Z4 归档目录路径
        manifest: 当前的 archive_manifest dict
        dry_run: 试运行（不实际复制）
        force: 强制归档（即使 build_id 已存在）

    Returns:
        归档记录 dict（用于更新 manifest）

    Raises:
        ValueError: build_id 已存在且未指定 force
    """
    # 1. 读取数据包 manifest
    pack_manifest = read_manifest_from_zip(pack_path)
    build_id = pack_manifest.get('build_id', '')
    pack_version = pack_manifest.get('pack_version', '')
    pack_family_id = pack_manifest.get('pack_family_id', '')

    if not build_id:
        raise ValueError(f'manifest.json 缺少 build_id 字段，无法归档')

    print(f'数据包信息:')
    print(f'  build_id:        {build_id}')
    print(f'  pack_version:    {pack_version}')
    print(f'  pack_family_id:  {pack_family_id}')

    # 2. 检查重复归档
    if is_build_id_archived(manifest, build_id) and not force:
        existing = next(a for a in manifest['archives'] if a.get('build_id') == build_id)
        raise ValueError(
            f'build_id {build_id} 已归档: {existing["filename"]}\n'
            f'        使用 --force 强制重新归档'
        )

    # 3. 计算文件元数据
    sha256 = compute_sha256(pack_path)
    size_bytes = pack_path.stat().st_size

    # 4. 生成归档文件名
    today = datetime.now().strftime('%Y%m%d')
    # 清理 pack_version 中的非法文件名字符（如 / \ : * ? " < > |）
    safe_version = ''.join(c if c.isalnum() or c in '.-_' else '_' for c in pack_version)
    archive_filename = f'active_pack_{today}_v{safe_version}.zip'
    archive_path = z4_path / archive_filename

    # 5. 构建归档记录
    archive_record = {
        'filename': archive_filename,
        'build_id': build_id,
        'pack_version': pack_version,
        'pack_family_id': pack_family_id,
        'sha256': sha256,
        'size_bytes': size_bytes,
        'archived_at': datetime.now().astimezone().isoformat(),
        'archived_from': get_archived_from(),
    }

    print(f'\n归档信息:')
    print(f'  目标路径:  {archive_path}')
    print(f'  SHA-256:   {sha256[:16]}...（共 64 字符）')
    print(f'  大小:      {size_bytes:,} 字节 ({size_bytes/1024/1024:.2f} MB)')

    if dry_run:
        print(f'\n[DRY-RUN] 试运行模式，不实际复制文件')
        return archive_record

    # 6. 复制文件到 Z4
    # 使用 shutil.copy2 保留文件元数据
    # 如果目标文件已存在（force 模式），先删除
    if archive_path.exists():
        print(f'\n[警告] 目标文件已存在，将覆盖: {archive_path}')
        archive_path.unlink()

    print(f'\n复制中...')
    shutil.copy2(pack_path, archive_path)
    print(f'复制完成')

    # 7. 验证复制结果（文件大小一致）
    actual_size = archive_path.stat().st_size
    if actual_size != size_bytes:
        raise OSError(
            f'复制后大小不一致: 源 {size_bytes} 字节, 目标 {actual_size} 字节\n'
            f'        可能网络传输中断，请重试'
        )

    return archive_record


def main():
    parser = argparse.ArgumentParser(
        description='将 active_pack.zip 归档到极空间 Z4 NAS',
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
环境变量：
  LOY_Z4_PACKS_ARCHIVE_PATH  Z4 归档目录默认路径

示例：
  python tools/archive_to_z4.py
  python tools/archive_to_z4.py --z4-path "\\\\z4\\loy_showdown_archive\\packs_archive"
  python tools/archive_to_z4.py --dry-run
  python tools/archive_to_z4.py --force
        """.strip(),
    )
    parser.add_argument(
        '--pack',
        default=str(DEFAULT_PACK),
        help=f'数据包 ZIP 路径（默认 {DEFAULT_PACK}）',
    )
    parser.add_argument(
        '--z4-path',
        default=os.environ.get(ENV_Z4_PATH, ''),
        help=f'Z4 归档目录路径（默认从环境变量 ${ENV_Z4_PATH} 读取）',
    )
    parser.add_argument(
        '--dry-run',
        action='store_true',
        help='试运行，不实际复制文件',
    )
    parser.add_argument(
        '--force',
        action='store_true',
        help='强制归档，即使 build_id 已存在',
    )
    args = parser.parse_args()

    pack_path = Path(args.pack)
    z4_path_str = args.z4_path.strip()

    # ---------- 参数校验 ----------
    if not z4_path_str:
        print(f'错误：未指定 Z4 归档路径', file=sys.stderr)
        print(f'        请通过 --z4-path 参数或环境变量 ${ENV_Z4_PATH} 指定', file=sys.stderr)
        print(f'        示例: setx {ENV_Z4_PATH} "\\\\z4\\loy_showdown_archive\\packs_archive"', file=sys.stderr)
        return 1

    z4_path = Path(z4_path_str)

    if not pack_path.is_file():
        print(f'错误：数据包不存在: {pack_path}', file=sys.stderr)
        print(f'        请先运行: python tools/pack_active_pack.py', file=sys.stderr)
        return 1

    # ---------- 检查 Z4 路径可达性 ----------
    print(f'检查 Z4 路径可达性: {z4_path}')
    if args.dry_run:
        print(f'[DRY-RUN] 跳过实际可访问性检查')
    elif not check_z4_path_accessible(z4_path):
        print(f'错误：Z4 路径不可访问: {z4_path}', file=sys.stderr)
        print(f'        请检查:', file=sys.stderr)
        print(f'        1. Z4 是否开机且网络可达', file=sys.stderr)
        print(f'        2. SMB 共享是否已挂载（net use Z: \\\\z4\\loy_showdown_archive）', file=sys.stderr)
        print(f'        3. 目录权限是否允许写入', file=sys.stderr)
        return 1
    else:
        print(f'  Z4 路径可访问')

    # ---------- 加载现有归档清单 ----------
    manifest = load_archive_manifest(z4_path)
    existing_count = len(manifest.get('archives', []))
    print(f'\n现有归档: {existing_count} 个版本')

    # ---------- 执行归档 ----------
    try:
        archive_record = archive_pack(
            pack_path=pack_path,
            z4_path=z4_path,
            manifest=manifest,
            dry_run=args.dry_run,
            force=args.force,
        )
    except ValueError as e:
        print(f'\n错误：{e}', file=sys.stderr)
        return 1
    except Exception as e:
        print(f'\n错误：归档失败: {e}', file=sys.stderr)
        return 1

    # ---------- 更新归档清单 ----------
    if not args.dry_run:
        # 如果是 force 模式且 build_id 已存在，先移除旧记录
        if args.force:
            manifest['archives'] = [
                a for a in manifest.get('archives', [])
                if a.get('build_id') != archive_record['build_id']
            ]

        manifest['archives'].append(archive_record)
        # 按归档时间排序（旧→新）
        manifest['archives'].sort(key=lambda a: a.get('archived_at', ''))

        save_archive_manifest(z4_path, manifest)
        print(f'\n归档清单已更新: {z4_path / "archive_manifest.json"}')
        print(f'  总归档数: {len(manifest["archives"])}')

    # ---------- 输出汇总 ----------
    print(f'\n{"=" * 60}')
    if args.dry_run:
        print(f'[DRY-RUN] 归档预览完成（未实际复制）')
    else:
        print(f'✓ 归档成功')
    print(f'  文件名: {archive_record["filename"]}')
    print(f'  build_id: {archive_record["build_id"]}')
    print(f'  版本: {archive_record["pack_version"]}')
    print(f'  SHA-256: {archive_record["sha256"][:16]}...')
    print(f'  大小: {archive_record["size_bytes"]:,} 字节')
    print(f'  归档时间: {archive_record["archived_at"]}')
    print(f'{"=" * 60}')

    return 0


if __name__ == '__main__':
    raise SystemExit(main())
