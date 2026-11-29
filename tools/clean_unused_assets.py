"""pre-build 清理脚本：删除会被打包进 APK 但无用的文件。

用途：
    在 `flutter build` 之前运行，清理图像处理脚本（process_icon_transparency.py /
    remove_icon_background.py）生成的 `_bak` 备份文件，避免无用文件被打包进 APK。

    2026-07-28 修订：去背景脚本已改为默认不创建备份（--backup 显式启用），
    但历史遗留的 _bak 文件仍可能存在于工作区，本脚本负责兜底清理。

使用方式：
    python tools/clean_unused_assets.py            # 清理所有 _bak 文件
    python tools/clean_unused_assets.py --dry-run   # 仅报告不删除
    python tools/clean_unused_assets.py --report     # 输出详细报告

清理范围：
    - assets/images/icons/pets/head/*_bak.webp
    - assets/images/icons/pets/head_big/*_bak.webp
    - assets/images/sprites/pets/*_bak.webp
    - assets/images/icons/resonance/*_bak.webp
    - assets/icons/pets/head/*_bak.png（如有）
    以及 assets/ 目录下所有 _bak.webp / _bak.png 文件

注意：
    本脚本只清理 _bak 备份文件，不会删除其他文件。
    清理是幂等的，可安全多次运行。
"""

import argparse
import sys
from pathlib import Path

# 项目根目录
PROJ_ROOT = Path(__file__).resolve().parent.parent

# assets 目录
ASSETS_DIR = PROJ_ROOT / 'assets'

# 清理的文件模式
CLEANUP_PATTERNS = ['*_bak.webp', '*_bak.png']


def find_bak_files(assets_dir: Path) -> list[Path]:
    """查找 assets 目录下所有 _bak 备份文件。

    递归扫描 assets/ 目录，匹配 _bak.webp 和 _bak.png 文件。
    """
    if not assets_dir.exists():
        return []

    bak_files: list[Path] = []
    for pattern in CLEANUP_PATTERNS:
        bak_files.extend(assets_dir.rglob(pattern))

    return sorted(bak_files)


def format_size(size: int) -> str:
    """格式化文件大小。"""
    if size < 1024:
        return f'{size} B'
    elif size < 1024 * 1024:
        return f'{size / 1024:.1f} KB'
    else:
        return f'{size / (1024 * 1024):.1f} MB'


def clean_bak_files(dry_run: bool = False, report: bool = False) -> int:
    """清理 _bak 备份文件。

    返回删除的文件数量。
    """
    bak_files = find_bak_files(ASSETS_DIR)

    if not bak_files:
        print('[CLEAN] 未找到 _bak 备份文件，无需清理。')
        return 0

    total_size = sum(f.stat().st_size for f in bak_files)
    print(f'[CLEAN] 发现 {len(bak_files)} 个 _bak 备份文件，总计 {format_size(total_size)}')
    print()

    if report or dry_run:
        # 按目录分组报告
        by_dir: dict[Path, list[Path]] = {}
        for f in bak_files:
            parent = f.parent
            if parent not in by_dir:
                by_dir[parent] = []
            by_dir[parent].append(f)

        for dir_path, files in sorted(by_dir.items()):
            rel_dir = dir_path.relative_to(PROJ_ROOT)
            dir_size = sum(f.stat().st_size for f in files)
            print(f'  {rel_dir}/')
            print(f'    {len(files)} 个文件，{format_size(dir_size)}')
            if report:
                for f in files[:5]:  # 每目录最多显示 5 个
                    print(f'      {f.name}  ({format_size(f.stat().st_size)})')
                if len(files) > 5:
                    print(f'      ... 还有 {len(files) - 5} 个文件')
            print()

    if dry_run:
        print(f'[DRY-RUN] 预览模式，未删除任何文件。')
        return 0

    # 执行删除
    deleted_count = 0
    for f in bak_files:
        try:
            f.unlink()
            deleted_count += 1
        except OSError as e:
            print(f'[ERROR] 删除失败: {f} - {e}', file=sys.stderr)

    print(f'[CLEAN] 已删除 {deleted_count} 个 _bak 备份文件，释放 {format_size(total_size)} 空间')
    return deleted_count


def main():
    parser = argparse.ArgumentParser(
        description='pre-build 清理脚本：删除会被打包进 APK 但无用的 _bak 备份文件',
    )
    parser.add_argument(
        '--dry-run',
        action='store_true',
        help='预览模式：只报告不删除',
    )
    parser.add_argument(
        '--report',
        action='store_true',
        help='输出详细报告（每个文件列表）',
    )
    args = parser.parse_args()

    print('=' * 70)
    print('pre-build 清理脚本：删除 _bak 备份文件')
    print('=' * 70)
    print()

    count = clean_bak_files(dry_run=args.dry_run, report=args.report)
    sys.exit(0 if count >= 0 else 1)


if __name__ == '__main__':
    main()
