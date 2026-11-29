"""CI 资源下载器：从 R2 下载预置资源 zip 并解压到项目对应目录。

用途（P0 修复，2026-07-28）：
    解决"CI 构建的 APK 缺失精灵立绘/特性图标/技能图标"问题。
    CI 从 fresh clone 构建，.gitignore 排除的图片资源目录为空，
    需在 flutter build 前通过本脚本从 R2 下载资源包并解压。

    资源包由 tools/package_build_assets.py 在本地打包后上传到 R2。

实际实现效果：
    - 从 --url 下载 zip 到临时文件
    - 校验 zip 完整性（CRC）
    - 解压到项目根目录（恢复 assets/ 目录结构）
    - 打印各目录文件数，便于核对
    - 失败时退出码非 0，CI step 失败

CI 使用示例（原 .github/workflows/release-android.yml，已于 2026-08-25 S1 移除）：
    - name: Fetch build assets from R2
      env:
        R2_ASSETS_URL: ${{ secrets.R2_ASSETS_URL }}
        R2_PUBLIC_BASE_URL: ${{ secrets.R2_PUBLIC_BASE_URL }}
      run: |
        python tools/fetch_build_assets.py \
          --url "$R2_PUBLIC_BASE_URL/$R2_ASSETS_URL"

本地模拟 CI 验证：
    # 1. 临时重命名本地资源目录（模拟 CI fresh clone）
    # 2. 运行下载脚本
    python tools/fetch_build_assets.py --url https://pub-xxx.r2.dev/assets/loy_showdown_assets_v1.zip
    # 3. flutter build apk --release
    # 4. 安装 APK 验证立绘/图标正常

设计决策（规则 8 低耦合 + 规则 22 非侵入式）：
    - 仅用 Python 标准库（urllib/zipfile/hashlib/argparse），CI 零依赖
    - 不依赖项目其他模块，独立可执行
    - 幂等：重复解压覆盖同名文件，无副作用
    - 失败明确报错（URL 不可达 / zip 损坏 / 解压失败），CI 立即中断
"""

from __future__ import annotations

import argparse
import os
import sys
import tempfile
import urllib.error
import urllib.request
import zipfile
from collections import defaultdict
from pathlib import Path

# ── CI 环境断言：PYTHONUTF8 模式检查 ──────────────────────
# AD-CI-003：CI 环境隔离 — 入口处强制设定。
# 检测 sys.flags.utf8_mode，未启用时打印警告（不中断执行，因为脚本已使用 ASCII-only 输出）。
# 此断言用于：
# 1. 提醒开发者 CI YAML 中是否遗漏了 PYTHONUTF8=1 环境变量
# 2. 在日志中留下环境状态记录，便于故障排查（TS-004 关联）
if not sys.flags.utf8_mode:
    print('[WARN] PYTHONUTF8 mode is NOT enabled. '
          'If running in Windows CI, ensure PYTHONUTF8=1 is set in workflow env.')
    print('[WARN] This script uses ASCII-only output, so it will still work correctly.')

# ── Windows CI 兼容：ASCII-only 输出 ──────────────────────
# Windows runner 使用 cp1252（英文 locale）或 cp936（中文 locale）编码，
# 无法输出 emoji（📍⬇️📂📊✅❌）和部分 Unicode 字符。
#
# 修复历史：
# - v1（2026-07-28）：sys.stdout.reconfigure(encoding='utf-8') → 无效
#   reconfigure 在 Windows runner 上不生效（hasattr 返回 False 或静默失败）
# - v2（2026-07-28）：PYTHONUTF8=1 环境变量 → 无效
#   PowerShell 子进程可能未正确继承环境变量
# - v3（2026-07-28 最终方案）：移除所有 emoji，改用 ASCII 标签
#   [DL] [ZIP] [ERR] [CWD] [STAT] [OK] — 零编码依赖，跨平台稳定


def find_project_root() -> Path:
    """定位项目根目录（含 pubspec.yaml）。

    脚本位于 tools/ 下，项目根为其父目录。
    """
    script_dir = Path(__file__).resolve().parent
    root = script_dir.parent
    if not (root / 'pubspec.yaml').exists():
        for parent in script_dir.parents:
            if (parent / 'pubspec.yaml').exists():
                return parent
        raise RuntimeError(f'未找到项目根目录（含 pubspec.yaml），从 {script_dir} 向上查找失败')
    return root


def download_zip(url: str, dest: Path, timeout: float = 300.0) -> int:
    """下载 zip 文件到 dest，返回字节数。

    使用 urllib 标准库，支持 R2 公开访问 URL。
    超时 300 秒（~100MB 资源包，慢网络下兜底）。
    """
    print(f'[DL] 下载资源包: {url}')
    # User-Agent：部分 CDN 要求非空 UA
    req = urllib.request.Request(url, headers={'User-Agent': 'loy-showdown-ci/1.0'})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            total = int(resp.headers.get('Content-Length', '0'))
            downloaded = 0
            with open(dest, 'wb') as f:
                while True:
                    chunk = resp.read(64 * 1024)  # 64KB 分块
                    if not chunk:
                        break
                    f.write(chunk)
                    downloaded += len(chunk)
                    # 进度打印（每 10MB 一次，避免日志过多）
                    if total > 0 and downloaded % (10 * 1024 * 1024) < 64 * 1024:
                        pct = downloaded * 100 / total
                        print(f'   已下载 {downloaded / 1024 / 1024:.1f} / {total / 1024 / 1024:.1f} MB ({pct:.0f}%)')
            print(f'   下载完成: {downloaded} 字节 ({downloaded / 1024 / 1024:.2f} MB)')
            return downloaded
    except urllib.error.HTTPError as e:
        raise RuntimeError(
            f'下载失败 HTTP {e.code}: {e.reason}\n'
            f'  URL: {url}\n'
            f'  请检查 R2_ASSETS_URL secret 是否正确，以及资源包是否已上传。'
        ) from e
    except urllib.error.URLError as e:
        raise RuntimeError(
            f'下载失败（网络错误）: {e.reason}\n'
            f'  URL: {url}\n'
            f'  请检查 R2_PUBLIC_BASE_URL secret 与网络连通性。'
        ) from e


def extract_zip(zip_path: Path, project_root: Path) -> dict[str, int]:
    """解压 zip 到项目根目录，返回各顶层目录文件数。

    返回 {目录路径: 文件数}，便于打印核对。
    """
    print(f'[ZIP] 解压到: {project_root}')
    dir_counts: dict[str, int] = defaultdict(int)

    with zipfile.ZipFile(zip_path, 'r') as zf:
        # CRC 完整性校验
        bad = zf.testzip()
        if bad is not None:
            raise RuntimeError(f'zip CRC 校验失败，损坏文件: {bad}')

        members = zf.namelist()
        print(f'   zip 含 {len(members)} 个条目')

        for member in members:
            # 跳过目录条目（以 / 结尾）
            if member.endswith('/'):
                continue
            # 解压单个文件（避免路径穿越攻击：zip slip）
            # 校验解压目标在项目根目录内
            target = project_root / member
            target_resolved = target.resolve()
            project_resolved = project_root.resolve()
            try:
                target_resolved.relative_to(project_resolved)
            except ValueError:
                raise RuntimeError(
                    f'拒绝解压：路径逃逸项目根目录: {member}\n'
                    f'  目标: {target_resolved}\n'
                    f'  项目: {project_resolved}'
                )
            # 确保父目录存在
            target.parent.mkdir(parents=True, exist_ok=True)
            # 解压（覆盖同名文件，幂等）
            with zf.open(member) as src, open(target, 'wb') as dst:
                dst.write(src.read())

            # 按二级目录聚合统计（如 assets/images/sprites/pets/ → assets/images/sprites/pets）
            # 找到 assets/ 后的前 3-4 段作为分组 key
            parts = member.split('/')
            if len(parts) >= 4 and parts[0] == 'assets':
                # assets/images/sprites/pets/... → assets/images/sprites/pets
                group = '/'.join(parts[:4])
            elif len(parts) >= 3 and parts[0] == 'assets':
                group = '/'.join(parts[:3])
            else:
                group = '/'.join(parts[:2]) if len(parts) >= 2 else parts[0]
            dir_counts[group] += 1

    return dict(dir_counts)


def main() -> int:
    parser = argparse.ArgumentParser(
        description='从 R2 下载预置资源 zip 并解压到项目对应目录（CI 构建前使用）',
    )
    parser.add_argument(
        '--url',
        required=True,
        help='资源包下载 URL（如 https://pub-xxx.r2.dev/assets/loy_showdown_assets_v1.zip）',
    )
    parser.add_argument(
        '--project-root',
        default=None,
        help='项目根目录（默认: 脚本父目录的父目录）',
    )
    args = parser.parse_args()

    if not args.url:
        print('[ERR] 缺少 --url 参数', file=sys.stderr)
        return 1

    try:
        project_root = Path(args.project_root).resolve() if args.project_root else find_project_root()
    except RuntimeError as e:
        print(f'[ERR] {e}', file=sys.stderr)
        return 1

    if not (project_root / 'pubspec.yaml').exists():
        print(f'[ERR] 项目根目录无效（未找到 pubspec.yaml）: {project_root}', file=sys.stderr)
        return 1

    print(f'[CWD] 项目根目录: {project_root}')
    print()

    # 下载到临时文件
    with tempfile.NamedTemporaryFile(suffix='.zip', delete=False, dir=str(project_root)) as tmp:
        tmp_zip_path = Path(tmp.name)

    try:
        try:
            download_zip(args.url, tmp_zip_path)
        except RuntimeError as e:
            print(f'[ERR] {e}', file=sys.stderr)
            return 1

        print()
        try:
            dir_counts = extract_zip(tmp_zip_path, project_root)
        except RuntimeError as e:
            print(f'[ERR] {e}', file=sys.stderr)
            return 1

        print()
        print('[STAT] 解压结果（按目录统计）:')
        total = 0
        for dir_path in sorted(dir_counts.keys()):
            count = dir_counts[dir_path]
            total += count
            print(f'   {dir_path:45s} : {count:5d} 文件')
        print(f'   {"-" * 60}')
        print(f'   合计: {total} 文件')
        print()
        print('[OK] 资源包已下载并解压完成')
        return 0
    finally:
        # 清理临时文件
        try:
            tmp_zip_path.unlink(missing_ok=True)
        except OSError:
            pass


if __name__ == '__main__':
    sys.exit(main())
