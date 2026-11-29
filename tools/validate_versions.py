#!/usr/bin/env python3
"""版本一致性校验脚本 — 人工设置→脚本校验模式。

设计原则（用户确认 2026-07-24）：
1. 分两组校验：
   - Group A "release"：App 版本 + 数据包版本（归为一类，联动管理）
   - Group B "db_schema"：DB Schema 版本（单独管理，仅表结构变更时递增）
2. 人工设置：开发者在"真相源"文件中手动设置版本号
   - App 版本真相源：pubspec.yaml version 字段（如 1.0.1+2）
   - 数据包版本真相源：manifest.json pack_version 字段（如 2.0.11）
   - DB Schema 真相源：database.dart schemaVersion getter（如 40）
3. 脚本校验：检查所有派生位置是否与真相源一致
4. 失败阻断：任何校验不通过时退出码 1，阻断后续流程（如发布、同步）

使用方式：
    python tools/validate_versions.py                     # 校验全部
    python tools/validate_versions.py --group release     # 仅校验 release 组
    python tools/validate_versions.py --group db_schema   # 仅校验 DB schema 组

退出码：
    0 — 全部校验通过
    1 — 存在校验失败项（阻断后续流程）

设计要点：
- 纯校验脚本，不修改任何文件（人工设置→脚本校验，脚本不自动修正）
- 真相源唯一：每组只有一个真相源文件，其余位置均为派生
- 防回归：检查 about_page.dart 是否重新引入硬编码版本常量
"""
import argparse
import json
import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent  # loy_showdown/

# ── 真相源文件路径 ──
PUBSPEC_PATH = REPO_ROOT / 'pubspec.yaml'
DATABASE_PATH = REPO_ROOT / 'lib' / 'data' / 'database.dart'
MANIFEST_PATH = REPO_ROOT / 'loy_pack_workspace' / 'active_pack' / 'manifest.json'

# ── 派生文件路径（被校验方） ──
ABOUT_PAGE_PATH = REPO_ROOT / 'lib' / 'pages' / 'about_page.dart'
PACK_CONFIG_PATH = REPO_ROOT / 'tools' / 'pack_config.json'
EXPORT_CSV_PATH = REPO_ROOT / 'tools' / 'export_db_to_csv.py'
IMPORT_CSV_PATH = REPO_ROOT / 'tools' / 'import_csv_to_db.py'

# check-update.json 可能存在两个位置（active_pack 内 + loy_pack_workspace 根级别）
CHECK_UPDATE_PATHS = [
    REPO_ROOT / 'loy_pack_workspace' / 'active_pack' / 'check-update.json',
    REPO_ROOT / 'loy_pack_workspace' / 'check-update.json',
]


# ──────────────────────────────────────────
# 工具函数
# ──────────────────────────────────────────

def parse_semver(version: str) -> tuple[int, int, int]:
    """解析语义化版本号 X.Y.Z，返回 (major, minor, patch)。

    仅取前 3 段，忽略 build number（+N）和预发布标签。
    """
    # 去除 build number（如 1.0.1+2 → 1.0.1）
    version = version.split('+')[0].split('-')[0]
    parts = version.split('.')
    if len(parts) != 3:
        raise ValueError(f'无效的语义化版本号（期望 X.Y.Z）: {version}')
    return (int(parts[0]), int(parts[1]), int(parts[2]))


def semver_lte(v1: str, v2: str) -> bool:
    """判断 v1 <= v2（语义化版本比较）。"""
    return parse_semver(v1) <= parse_semver(v2)


def read_pubspec_version(pubspec_path: Path) -> str:
    """从 pubspec.yaml 读取 version 字段，返回完整格式 X.Y.Z+N。"""
    text = pubspec_path.read_text(encoding='utf-8')
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith('version:'):
            raw = stripped.split(':', 1)[1].strip().strip("'\"")
            return raw
    raise ValueError(f'pubspec.yaml 中未找到 version 字段: {pubspec_path}')


def read_db_schema_version(database_path: Path) -> int:
    """从 database.dart 读取 schemaVersion getter 值。"""
    text = database_path.read_text(encoding='utf-8')
    match = re.search(r'int\s+get\s+schemaVersion\s*=>\s*(\d+)', text)
    if not match:
        raise ValueError(f'database.dart 中未找到 schemaVersion getter: {database_path}')
    return int(match.group(1))


def read_python_const(py_path: Path, const_name: str) -> int:
    """从 Python 脚本中读取整数常量值。"""
    text = py_path.read_text(encoding='utf-8')
    pattern = rf'{const_name}\s*=\s*(\d+)'
    match = re.search(pattern, text)
    if not match:
        raise ValueError(f'{py_path} 中未找到 {const_name}')
    return int(match.group(1))


def load_json(path: Path) -> dict:
    """加载 JSON 文件。"""
    with open(path, 'r', encoding='utf-8') as f:
        return json.load(f)


def check_no_hardcoded_version(about_page_path: Path) -> bool:
    """检查 about_page.dart 中是否已移除硬编码的 _appVersion 常量。

    防回归检查：确保开发者不会重新引入 `const _appVersion = '...'` 硬编码。
    版本号应通过 appVersionProvider 动态读取（单一真相源：pubspec.yaml）。
    """
    text = about_page_path.read_text(encoding='utf-8')
    # 匹配 const _appVersion = '...' 或 const _appVersion = "..."
    if re.search(r"const\s+_appVersion\s*=", text):
        return False
    return True


# ──────────────────────────────────────────
# 校验结果数据结构
# ──────────────────────────────────────────

class CheckResult:
    """单项校验结果。"""

    def __init__(self, name: str, passed: bool, detail: str = ''):
        self.name = name
        self.passed = passed
        self.detail = detail

    def __str__(self):
        status = 'PASS' if self.passed else 'FAIL'
        line = f'  [{status}] {self.name}'
        if self.detail:
            line += f'\n         {self.detail}'
        return line


# ──────────────────────────────────────────
# Group A: Release（App + 数据包）
# ──────────────────────────────────────────

def validate_release() -> list[CheckResult]:
    """校验 Release 组（App 版本 + 数据包版本一致性）。

    真相源：
    - App 版本：pubspec.yaml version（X.Y.Z+N），取 X.Y.Z 部分用于比较
    - 数据包版本：manifest.json pack_version
    """
    results: list[CheckResult] = []

    # ── 读取真相源 ──
    try:
        pubspec_version_raw = read_pubspec_version(PUBSPEC_PATH)
        # 取 X.Y.Z 部分（去除 +N build number）
        app_version = pubspec_version_raw.split('+')[0]
    except (ValueError, FileNotFoundError) as e:
        results.append(CheckResult(
            '读取 App 版本真相源 (pubspec.yaml)',
            False,
            f'读取失败: {e}',
        ))
        return results

    try:
        manifest = load_json(MANIFEST_PATH)
        pack_version = manifest.get('pack_version', '')
        pack_build_id = manifest.get('build_id', '')
        manifest_min_app = manifest.get('min_app_version', '')
    except (FileNotFoundError, json.JSONDecodeError) as e:
        results.append(CheckResult(
            '读取数据包版本真相源 (manifest.json)',
            False,
            f'读取失败: {e}',
        ))
        return results

    results.append(CheckResult(
        '读取真相源',
        True,
        f'App 版本={app_version} (pubspec), 数据包版本={pack_version} (manifest)',
    ))

    # ── Check 1: about_page.dart 防硬编码回归 ──
    if check_no_hardcoded_version(ABOUT_PAGE_PATH):
        results.append(CheckResult(
            'about_page.dart 无硬编码版本常量',
            True,
            '已使用 appVersionProvider 动态读取',
        ))
    else:
        results.append(CheckResult(
            'about_page.dart 无硬编码版本常量',
            False,
            '检测到 `const _appVersion = ...` 硬编码，应使用 appVersionProvider 动态读取',
        ))

    # ── Check 2: pack_config.json min_app_version <= app_version ──
    try:
        config = load_json(PACK_CONFIG_PATH)
        config_min_app = config.get('min_app_version', '')
        if not config_min_app:
            results.append(CheckResult(
                'pack_config.json min_app_version 存在',
                False,
                'pack_config.json 中 min_app_version 字段为空',
            ))
        elif semver_lte(config_min_app, app_version):
            results.append(CheckResult(
                'pack_config.json min_app_version <= App 版本',
                True,
                f'min_app_version={config_min_app} <= app_version={app_version}',
            ))
        else:
            results.append(CheckResult(
                'pack_config.json min_app_version <= App 版本',
                False,
                f'min_app_version={config_min_app} > app_version={app_version}，'
                f'数据包要求的最低版本高于当前 App 版本',
            ))
    except (FileNotFoundError, json.JSONDecodeError) as e:
        results.append(CheckResult(
            'pack_config.json min_app_version <= App 版本',
            False,
            f'读取 pack_config.json 失败: {e}',
        ))

    # ── Check 3: manifest.json min_app_version <= app_version ──
    if not manifest_min_app:
        results.append(CheckResult(
            'manifest.json min_app_version <= App 版本',
            False,
            'manifest.json 中 min_app_version 字段为空',
        ))
    elif semver_lte(manifest_min_app, app_version):
        results.append(CheckResult(
            'manifest.json min_app_version <= App 版本',
            True,
            f'manifest min_app_version={manifest_min_app} <= app_version={app_version}',
        ))
    else:
        results.append(CheckResult(
            'manifest.json min_app_version <= App 版本',
            False,
            f'manifest min_app_version={manifest_min_app} > app_version={app_version}',
        ))

    # ── Check 4-6: check-update.json 与 manifest.json 一致性 ──
    for cu_path in CHECK_UPDATE_PATHS:
        if not cu_path.is_file():
            continue  # 跳过不存在的文件

        try:
            cu = load_json(cu_path)
        except json.JSONDecodeError as e:
            results.append(CheckResult(
                f'check-update.json 格式有效 ({cu_path.name})',
                False,
                f'JSON 解析失败: {e}',
            ))
            continue

        # data_update.version == manifest pack_version
        du_version = cu.get('data_update', {}).get('version', '')
        if du_version == pack_version:
            results.append(CheckResult(
                f'check-update.json data_update.version == manifest pack_version ({cu_path.name})',
                True,
                f'version={du_version}',
            ))
        else:
            results.append(CheckResult(
                f'check-update.json data_update.version == manifest pack_version ({cu_path.name})',
                False,
                f'check-update data_update.version={du_version} != manifest pack_version={pack_version}',
            ))

        # data_update.build_id == manifest build_id
        du_build_id = cu.get('data_update', {}).get('build_id', '')
        if du_build_id == pack_build_id:
            results.append(CheckResult(
                f'check-update.json data_update.build_id == manifest build_id ({cu_path.name})',
                True,
                f'build_id={du_build_id}',
            ))
        else:
            results.append(CheckResult(
                f'check-update.json data_update.build_id == manifest build_id ({cu_path.name})',
                False,
                f'check-update data_update.build_id={du_build_id} != manifest build_id={pack_build_id}',
            ))

        # 兼容期旧字段 hot_update.version == manifest pack_version
        hu_version = cu.get('hot_update', {}).get('version', '')
        if hu_version == pack_version:
            results.append(CheckResult(
                f'check-update.json hot_update.version (兼容字段) == manifest pack_version ({cu_path.name})',
                True,
                f'version={hu_version}',
            ))
        else:
            results.append(CheckResult(
                f'check-update.json hot_update.version (兼容字段) == manifest pack_version ({cu_path.name})',
                False,
                f'check-update hot_update.version={hu_version} != manifest pack_version={pack_version}',
            ))

    return results


# ──────────────────────────────────────────
# Group B: DB Schema
# ──────────────────────────────────────────

def validate_db_schema() -> list[CheckResult]:
    """校验 DB Schema 组（database.dart schemaVersion 一致性）。

    真相源：database.dart schemaVersion getter
    """
    results: list[CheckResult] = []

    # ── 读取真相源 ──
    try:
        db_schema = read_db_schema_version(DATABASE_PATH)
    except (ValueError, FileNotFoundError) as e:
        results.append(CheckResult(
            '读取 DB Schema 真相源 (database.dart)',
            False,
            f'读取失败: {e}',
        ))
        return results

    results.append(CheckResult(
        '读取真相源',
        True,
        f'DB Schema 版本={db_schema} (database.dart schemaVersion)',
    ))

    # ── Check: export_db_to_csv.py CURRENT_SCHEMA_VERSION == db_schema ──
    try:
        csv_version = read_python_const(EXPORT_CSV_PATH, 'CURRENT_SCHEMA_VERSION')
        if csv_version == db_schema:
            results.append(CheckResult(
                'export_db_to_csv.py CURRENT_SCHEMA_VERSION == database.dart schemaVersion',
                True,
                f'CURRENT_SCHEMA_VERSION={csv_version}',
            ))
        else:
            results.append(CheckResult(
                'export_db_to_csv.py CURRENT_SCHEMA_VERSION == database.dart schemaVersion',
                False,
                f'export_db_to_csv.py CURRENT_SCHEMA_VERSION={csv_version} != '
                f'database.dart schemaVersion={db_schema}',
            ))
    except (ValueError, FileNotFoundError) as e:
        results.append(CheckResult(
            'export_db_to_csv.py CURRENT_SCHEMA_VERSION == database.dart schemaVersion',
            False,
            f'读取失败: {e}',
        ))

    # ── Check: import_csv_to_db.py CURRENT_SCHEMA_VERSION == db_schema ──
    try:
        imp_version = read_python_const(IMPORT_CSV_PATH, 'CURRENT_SCHEMA_VERSION')
        if imp_version == db_schema:
            results.append(CheckResult(
                'import_csv_to_db.py CURRENT_SCHEMA_VERSION == database.dart schemaVersion',
                True,
                f'CURRENT_SCHEMA_VERSION={imp_version}',
            ))
        else:
            results.append(CheckResult(
                'import_csv_to_db.py CURRENT_SCHEMA_VERSION == database.dart schemaVersion',
                False,
                f'import_csv_to_db.py CURRENT_SCHEMA_VERSION={imp_version} != '
                f'database.dart schemaVersion={db_schema}',
            ))
    except (ValueError, FileNotFoundError) as e:
        results.append(CheckResult(
            'import_csv_to_db.py CURRENT_SCHEMA_VERSION == database.dart schemaVersion',
            False,
            f'读取失败: {e}',
        ))

    return results


# ──────────────────────────────────────────
# 主流程
# ──────────────────────────────────────────

def print_group_header(group_name: str, description: str):
    """打印分组标题。"""
    print()
    print(f'── {group_name}: {description} ──')


def print_summary(results: list[CheckResult], group_name: str) -> bool:
    """打印分组校验结果摘要，返回是否全部通过。"""
    passed = sum(1 for r in results if r.passed)
    failed = sum(1 for r in results if not r.passed)
    total = len(results)
    all_passed = failed == 0

    for r in results:
        print(r)

    status = 'ALL PASS' if all_passed else f'{failed} FAILED'
    print(f'\n  {group_name} 摘要: {passed}/{total} 通过, {status}')

    return all_passed


def main():
    parser = argparse.ArgumentParser(
        description='版本一致性校验脚本（人工设置→脚本校验，失败阻断）',
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
校验分组：
  release   — App 版本 + 数据包版本一致性（真相源：pubspec.yaml + manifest.json）
  db_schema — DB Schema 版本一致性（真相源：database.dart schemaVersion）

设计原则：
  1. 人工设置：开发者在真相源文件中手动设置版本号
  2. 脚本校验：检查所有派生位置是否与真相源一致
  3. 失败阻断：任何校验不通过时退出码 1

使用示例：
  python tools/validate_versions.py                     # 校验全部
  python tools/validate_versions.py --group release     # 仅校验 release 组
  python tools/validate_versions.py --group db_schema   # 仅校验 DB schema 组
        """.strip(),
    )
    parser.add_argument(
        '--group',
        choices=['release', 'db_schema'],
        help='仅校验指定分组（不指定则校验全部）',
    )
    args = parser.parse_args()

    print('=' * 60)
    print('版本一致性校验')
    print('=' * 60)

    all_passed = True

    if args.group is None or args.group == 'release':
        print_group_header('Group A', 'Release (App + 数据包)')
        release_results = validate_release()
        if not print_summary(release_results, 'Release'):
            all_passed = False

    if args.group is None or args.group == 'db_schema':
        print_group_header('Group B', 'DB Schema')
        db_results = validate_db_schema()
        if not print_summary(db_results, 'DB Schema'):
            all_passed = False

    # ── 最终结果 ──
    print()
    print('=' * 60)
    if all_passed:
        print('结果: ALL PASS — 所有版本一致性校验通过')
        print('=' * 60)
        return 0
    else:
        print('结果: FAILED — 存在版本不一致，请修复后再继续')
        print('=' * 60)
        return 1


if __name__ == '__main__':
    sys.exit(main())
