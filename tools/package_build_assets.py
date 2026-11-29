"""打包容器：将 gitignored 预置资源目录打成 zip，供 CI 构建前下载。

用途（P0 修复，2026-07-28）：
    解决"CI 构建的 APK 缺失精灵立绘/特性图标/技能图标"问题。
    根因：.gitignore 排除了所有图片资源目录（assets/images/sprites/、
    assets/images/icons/、assets/icons/skills/、assets/icons/pets/、
    /assets/sprites/），CI fresh clone 时这些目录为空，flutter build apk
    打包的 APK 不含这些资源，设备上 AssetImage 全部失败。

    本脚本在**本地开发机**运行，将 9 个 gitignored 资源目录打成
    loy_showdown_assets.zip（~100MB），上传到 R2 后由 CI 通过
    fetch_build_assets.py 下载解压。

实际实现效果：
    - 遍历 [ASSET_DIRS] 中每个目录，递归收集所有文件
    - 以相对项目根目录的路径写入 zip（如 assets/images/sprites/pets/JL_miaomiao.webp）
    - 输出 loy_showdown_assets.zip 到项目根目录
    - 打印各目录文件数 + 总体积，便于核对
    - --verify：打包后重新解压到临时目录，校验文件数一致（防损坏）

使用方式：
    # 本地打包
    python tools/package_build_assets.py

    # 打包并校验
    python tools/package_build_assets.py --verify

    # 上传到 R2（手动执行，使用 aws-cli）
    aws s3 cp loy_showdown_assets.zip \
        s3://$R2_BUCKET/assets/loy_showdown_assets_v1.zip \
        --endpoint-url $R2_ENDPOINT_URL

    # 资源更新时，bump 版本号上传新版
    aws s3 cp loy_showdown_assets.zip \
        s3://$R2_BUCKET/assets/loy_showdown_assets_v2.zip \
        --endpoint-url $R2_ENDPOINT_URL
    # 然后更新 GitHub Secret R2_ASSETS_URL = assets/loy_showdown_assets_v2.zip

设计决策（规则 8 低耦合 + 规则 14 可配置化）：
    - 仅用 Python 标准库（zipfile/os/argparse/hashlib），零外部依赖
    - ASSET_DIRS 列表为唯一真实来源，新增资源目录时在此追加
    - 跨平台：Windows 本地运行打包，CI Ubuntu 运行 fetch_build_assets.py 解压
    - 文件路径用 forward slash 写入 zip（Unix 风格），确保 CI 解压后路径正确
"""

from __future__ import annotations

import argparse
import os
import sys
import tempfile
import zipfile
from pathlib import Path

# ──────────────────────────────────────────────────────────────
# 资源目录清单（唯一真实来源）
# ──────────────────────────────────────────────────────────────
# 这些目录均在 .gitignore 中排除（git ls-files 返回 0 文件），
# 但 pubspec.yaml 声明了它们为 assets，必须打包到 APK。
#
# 维护规则：
# - 新增 gitignored 资源目录时，在此列表追加
# - 目录路径相对项目根目录（脚本所在目录的父目录）
# - 每个目录必须存在，否则脚本报错退出（防漏打包）
ASSET_DIRS: list[str] = [
    # 精灵立绘（webp，原 assets/sprites/pets/ 的 PNG 已被 webp 替代，见 pubspec.yaml 2026-07-28 修订）
    'assets/images/sprites/pets',  # 988 webp，59MB
    # 特性图标
    'assets/images/icons/traits',  # 190 webp，1.3MB
    # 精灵头像（webp）
    'assets/images/icons/pets/head',  # 769 webp，2.4MB
    'assets/images/icons/pets/head_big',  # 592 webp，3MB
    # 2026-10-14 删除遗留 PNG 头像目录 assets/icons/pets/head（504 个 Bwiki 旧资源，
    # 实测 426 个是别宠图整批错位、运行时零消费方）；新增精灵资产一律 webp。
    # 技能图标
    'assets/icons/skills',  # 554 png/webp，14MB
    # 共鸣魔法 / 首领信物（小目录）
    # 2026-07-31 修订：resonance 目录已重命名为 resonance_magics（7 webp），
    # 从 assets/images/icons/resonance 迁移到 assets/icons/resonance_magics/
    # （与 pubspec.yaml 的 assets/icons/resonance_magics/ 声明一致）
    'assets/icons/resonance_magics',  # 7 webp
    'assets/images/icons/tokens',  # 4 webp
    # Web 端派生资源（由 tools/sync_web_assets.py 生成，物理位于 web-app/public/）
    # 2026-09-13 新增：原先只覆盖源 assets/ 目录，导致 zip 内不含立绘缩略图，
    # upload_assets_to_r2.py 的 WEB_DERIVED_SCAN_DIRS 扫不到文件 →
    # CDN 上 sprites/pets/thumb/*.webp 全部 404（图鉴列表头像回退失败）。
    # zip 内路径与 web-app/public 相对路径一致，解压后即可被上传脚本扫描到。
    'desktop/web/packages/web-app/public/assets/sprites/pets/thumb',  # 708 webp，9.5MB
]

# 输出 zip 文件名（放在项目根目录）。
OUTPUT_ZIP_NAME = 'loy_showdown_assets.zip'


def find_project_root() -> Path:
    """定位项目根目录（含 assets/ 资源真相源目录）。

    脚本位于 tools/ 下，项目根为其父目录。
    2026-09-13 修订：原以 pubspec.yaml 为基准，但 Flutter 参考端已迁出主仓
    （迁至 loy_showdown_reference），主仓根目录不再有 pubspec.yaml，导致脚本
    无法启动。改为以 assets/ 目录（ASSET_DIRS 的实际宿主）为基准。
    """
    script_dir = Path(__file__).resolve().parent
    root = script_dir.parent
    if (root / 'assets').is_dir() and (root / 'tools').is_dir():
        return root
    # 兜底：向上查找
    for parent in script_dir.parents:
        if (parent / 'assets').is_dir() and (parent / 'tools').is_dir():
            return parent
    raise RuntimeError(f'未找到项目根目录（含 assets/ 与 tools/），从 {script_dir} 向上查找失败')


def collect_files(project_root: Path, asset_dir: str) -> list[Path]:
    """递归收集目录下所有文件，返回绝对路径列表。

    目录不存在时抛 RuntimeError（防漏打包）。
    """
    abs_dir = project_root / asset_dir
    if not abs_dir.exists():
        raise RuntimeError(
            f'资源目录不存在: {asset_dir}\n'
            f'  期望路径: {abs_dir}\n'
            f'  请检查 ASSET_DIRS 配置或本地资源是否完整。'
        )
    if not abs_dir.is_dir():
        raise RuntimeError(f'路径不是目录: {asset_dir} ({abs_dir})')
    # rglob('/*') 在部分 Python 版本下行为不一致，用 walk 更稳妥
    files: list[Path] = []
    for dirpath, _dirnames, filenames in os.walk(abs_dir):
        for fname in filenames:
            files.append(Path(dirpath) / fname)
    return files


def package_assets(project_root: Path, output_zip: Path, verify: bool) -> int:
    """打包资源目录到 zip。

    返回写入的文件总数。
    """
    total_files = 0
    total_bytes = 0
    per_dir_counts: list[tuple[str, int, int]] = []

    print(f'📦 打包资源到 {output_zip.name} ...')
    print(f'   项目根目录: {project_root}')
    print()

    with zipfile.ZipFile(output_zip, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for asset_dir in ASSET_DIRS:
            files = collect_files(project_root, asset_dir)
            dir_bytes = 0
            for f in files:
                # zip 内路径用 forward slash（Unix 风格），确保 CI 解压后路径正确
                arcname = f.relative_to(project_root).as_posix()
                zf.write(f, arcname)
                dir_bytes += f.stat().st_size
            total_files += len(files)
            total_bytes += dir_bytes
            per_dir_counts.append((asset_dir, len(files), dir_bytes))
            print(f'   {asset_dir:40s} : {len(files):5d} 文件, {dir_bytes / 1024 / 1024:7.2f} MB')

    print()
    print(f'   ─────────────────────────────────────────────')
    print(f'   合计: {total_files} 文件, {total_bytes / 1024 / 1024:.2f} MB')
    print(f'   zip 大小: {output_zip.stat().st_size / 1024 / 1024:.2f} MB')
    print()

    if verify:
        _verify_zip(output_zip, per_dir_counts, total_files)

    return total_files


def _verify_zip(output_zip: Path, per_dir_counts: list[tuple[str, int, int]], expected_total: int) -> None:
    """校验 zip 完整性：解压到临时目录，比对文件数。

    防止 zip 写入过程中损坏或部分文件遗漏。
    """
    print('🔍 校验 zip 完整性 ...')
    with tempfile.TemporaryDirectory() as tmpdir:
        with zipfile.ZipFile(output_zip, 'r') as zf:
            # 先测试 zip 整体完整性（CRC 校验）
            bad = zf.testzip()
            if bad is not None:
                raise RuntimeError(f'zip CRC 校验失败，损坏文件: {bad}')
            zf.extractall(tmpdir)

        # 按目录比对文件数
        tmp_root = Path(tmpdir)
        actual_total = 0
        for asset_dir, expected_count, _ in per_dir_counts:
            actual_dir = tmp_root / asset_dir
            if not actual_dir.exists():
                print(f'   ❌ 解压后目录缺失: {asset_dir}')
                raise RuntimeError(f'校验失败：解压后目录缺失 {asset_dir}')
            actual_count = sum(1 for _ in actual_dir.rglob('*') if _.is_file())
            actual_total += actual_count
            if actual_count != expected_count:
                print(f'   ❌ 文件数不匹配: {asset_dir} (期望 {expected_count}, 实际 {actual_count})')
                raise RuntimeError(
                    f'校验失败：{asset_dir} 文件数不匹配 '
                    f'(期望 {expected_count}, 实际 {actual_count})'
                )
            print(f'   ✓ {asset_dir:40s} : {actual_count} 文件一致')

        if actual_total != expected_total:
            raise RuntimeError(
                f'校验失败：总文件数不匹配 (期望 {expected_total}, 实际 {actual_total})'
            )
    print()
    print(f'   ✅ 校验通过：{expected_total} 文件全部一致')


def main() -> int:
    parser = argparse.ArgumentParser(
        description='打包 gitignored 预置资源目录为 zip（供 CI 构建前下载）',
    )
    parser.add_argument(
        '--verify',
        action='store_true',
        help='打包后重新解压到临时目录，校验文件数一致（防损坏）',
    )
    parser.add_argument(
        '--output',
        default=None,
        help=f'输出 zip 路径（默认: 项目根目录/{OUTPUT_ZIP_NAME}）',
    )
    args = parser.parse_args()

    try:
        project_root = find_project_root()
    except RuntimeError as e:
        print(f'❌ {e}', file=sys.stderr)
        return 1

    output_zip = Path(args.output) if args.output else project_root / OUTPUT_ZIP_NAME

    try:
        total = package_assets(project_root, output_zip, args.verify)
    except RuntimeError as e:
        print(f'❌ 打包失败: {e}', file=sys.stderr)
        # 清理可能生成的半成品 zip
        if output_zip.exists():
            output_zip.unlink()
        return 1

    print()
    print(f'✅ 打包完成: {output_zip}')
    print(f'   文件数: {total}')
    print()
    print('下一步：上传到 R2（手动执行）：')
    print(f'   aws s3 cp "{output_zip.name}" '
          f's3://$R2_BUCKET/assets/loy_showdown_assets_v1.zip '
          f'--endpoint-url $R2_ENDPOINT_URL')
    print('   然后配置 GitHub Secret: R2_ASSETS_URL = assets/loy_showdown_assets_v1.zip')
    return 0


if __name__ == '__main__':
    sys.exit(main())
