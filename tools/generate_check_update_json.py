"""生成 check-update.json 静态文件，供 Cloudflare Pages / R2 公开桶部署。

阶段 1 改造说明（2026-07-20，ZIP 弃用 + 单数据包架构）：
- 输出格式从旧版 `packs` 数组改为新版 `data_update` + `app_update` 拆分
  字段，与 battle_protocol/lib/src/models/update_check.dart 中
  `UpdateCheckResponse.toJson()` 字段命名完全一致
- 删除 `packs` 数组、`download_url`（ZIP 全量下载）、`sha256`（ZIP 哈希）、
  `file_size`（ZIP 大小）等 ZIP 相关字段
- 新增 `data_update.download_base_url`（R2 公开 URL 前缀，客户端拼接
  `{download_base_url}{filename}` 下载 JSON 文件）
- 新增 `data_update.data_sha256`（所有 JSON 文件合并哈希，来自 manifest.json）
- 兼容期保留旧字段 `action` + `hot_update`，让旧客户端继续工作
  （由新字段派生，与 shelf_server._buildLegacyHotUpdate 一致）
- `app_update.action` 固定为 `none`：静态文件不处理 APK 更新
  （APK 更新由动态 /check-update 处理，需查询 app_releases 表）
- `gray_level` 固定为 `canonical`：静态文件不支持 clientId 灰度判断

实际实现效果：
- 从 active_pack 的 manifest.json 提取 pack_version / build_id / files
- 生成静态 check-update.json，客户端可直接 GET（无需服务端逻辑）
- 主服务宕机时，客户端仍能从此静态文件获取数据热更新引导
- 支持 rollout_percentage 静态灰度标记（仅记录策略，实际灰度判断需动态接口）

部署方式（三选一）：
1. Cloudflare Pages（推荐，免费 + CDN 边缘缓存）：
   - wrangler pages deploy check-update.json --project-name=loy-check-update
2. R2 公开桶 + CDN：
   - aws s3 cp check-update.json s3://loy-public/check-update.json --endpoint-url=$LOY_R2_ENDPOINT_URL
3. 服务器静态文件 + Nginx：
   - cp check-update.json /var/www/html/check-update.json

与 battle_server 内置 /check-update 的关系：
- 内置 /check-update：动态查询 PG，支持完整灰度判断（whitelist + clientId 哈希取模）
  + APK 更新判断（app_releases 表）
- 静态 check-update.json：仅包含最新数据包信息 + 全局灰度策略，
  不支持 clientId 灰度，不处理 APK 更新
- 客户端优先调用静态 URL（主服务宕机时仍可用），静态返回 data_update.action=hot_update 时
  再调用动态 /check-update 获取完整灰度判断和 APK 更新决策
- 客户端也可仅依赖静态 URL（简化版，丢失 clientId 灰度能力和 APK 更新能力）

使用方式：
    python tools/generate_check_update_json.py
    python tools/generate_check_update_json.py --rollout 10  # 灰度 10%（仅记录策略）
    python tools/generate_check_update_json.py --output /path/to/check-update.json
    python tools/generate_check_update_json.py --download-base-url https://loyshowdown.com

数据包版本（pack_version / build_id）从 active_pack/manifest.json 读取，
不支持命令行参数覆盖（避免与 manifest 不一致）。

输出格式（check-update.json，新格式 + 兼容期旧字段）：
{
  "schema_version": "2.0",
  "generated_at": "2026-07-20T10:00:00Z",
  "global_min_app_version": "1.0.0",
  "data_update": {
    "action": "hot_update",
    "version": "2.0.1",
    "build_id": "20260718052233",
    "download_base_url": "https://loyshowdown.com/data/files/2.0.1/",
    "data_sha256": "...",
    "gray_level": "canonical",
    "min_app_version": "1.0.0",
    "files": [
      {"path": "pets.json", "sha256": "...", "size": 12345, "category": "data"},
      ...
    ]
  },
  "app_update": {
    "action": "none",
    "version": "",
    "version_code": 0,
    "apk_url": "",
    "apk_sha256": "",
    "apk_size": 0,
    "min_data_version": "",
    "release_notes": "",
    "gray_level": "canonical"
  },
  "action": "hot_update",
  "hot_update": {
    "family_id": "com.loyshowdown.official",
    "version": "2.0.1",
    "build_id": "20260718052233",
    "download_url": "https://loyshowdown.com/data/files/2.0.1/pack.zip",
    "sha256": "...",
    "file_size": 0,
    "min_client_version": "1.0.0",
    "gray_level": "canonical",
    "manifest_url": "",
    "file_base_url": "https://loyshowdown.com/data/files/2.0.1/"
  },
  "gray_level": "canonical",
  "rollout_percentage": 100,
  "message": "数据包有新版本可用"
}
"""
import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

# 单数据包架构固定的数据包族 ID（与服务端 kSinglePackageFamilyId 一致）。
# 阶段 1 后所有数据包均属于 "com.loyshowdown.official" 族。
# 保留 family_id 字段是为了向后兼容旧版 health_flag 文件的解析。
SINGLE_PACKAGE_FAMILY_ID = 'com.loyshowdown.official'

REPO_ROOT = Path(__file__).resolve().parent.parent  # loy_showdown/
DEFAULT_MANIFEST = REPO_ROOT / 'loy_pack_workspace' / 'active_pack' / 'manifest.json'
DEFAULT_OUTPUT = REPO_ROOT / 'loy_pack_workspace' / 'active_pack' / 'check-update.json'
DEFAULT_PACK_CONFIG = REPO_ROOT / 'tools' / 'pack_config.json'


def load_manifest(manifest_path: Path) -> dict:
    """加载 active_pack 的 manifest.json。"""
    if not manifest_path.is_file():
        raise FileNotFoundError(f'manifest.json 不存在: {manifest_path}')
    with open(manifest_path, 'r', encoding='utf-8') as f:
        return json.load(f)


def load_pack_config(config_path: Path) -> dict:
    """加载 pack_config.json。"""
    if not config_path.is_file():
        return {}
    with open(config_path, 'r', encoding='utf-8') as f:
        return json.load(f)


def build_data_update(
    manifest: dict,
    pack_config: dict,
    rollout_percentage: int,
    download_base_url: str,
) -> dict:
    """构造 data_update 字段（对应 proto.DataUpdateInfo.toJson()）。

    阶段 1 改造后核心字段：
    - action：'hot_update'（有 version 时）或 'none'（无 version 时）
    - version：数据包语义化版本（来自 manifest.pack_version）
    - build_id：数据包构建号（来自 manifest.build_id）
    - download_base_url：R2 公开 URL 前缀，客户端拼接 `{download_base_url}{filename}`
      下载 JSON 文件（如 pets.json / skills.json / type_chart.json）
    - data_sha256：所有 JSON 文件合并哈希（来自 manifest.data_sha256，可能为空）
    - files：文件级清单（来自 manifest.files，供客户端增量 diff）
    - gray_level：固定 'canonical'（静态文件不支持 clientId 灰度）
    - min_app_version：此数据包要求的最低 App 版本

    Args:
        manifest: active_pack 的 manifest.json 内容
        pack_config: pack_config.json 内容
        rollout_percentage: 静态灰度百分比（仅记录策略，不参与灰度判断）
        download_base_url: 数据包下载基础 URL（如 https://loyshowdown.com）
    """
    version = manifest.get('pack_version', '')
    build_id = manifest.get('build_id', '')
    min_app_version = (
        manifest.get('min_app_version')
        or pack_config.get('min_app_version')
        or '1.0.0'
    )
    files = manifest.get('files', [])
    data_sha256 = manifest.get('data_sha256', '') or manifest.get('sha256', '')

    # download_base_url：客户端拼接 `{download_base_url}{filename}` 下载 JSON 文件
    # 服务端 _buildDownloadBaseUrl 格式：`{base}/data/files/{version}/`
    # 静态文件遵循同样格式，确保客户端拼接逻辑一致
    if version and download_base_url:
        base = download_base_url.rstrip('/')
        full_base_url = f'{base}/data/files/{version}/'
    else:
        full_base_url = ''

    # action：有 version 时为 hot_update（静态文件假定客户端需热更，由客户端比对 build_id 决定）
    action = 'hot_update' if version else 'none'

    return {
        'action': action,
        'version': version,
        'build_id': build_id,
        'download_base_url': full_base_url,
        'data_sha256': data_sha256,
        'gray_level': 'canonical',  # 静态文件不支持灰度
        'min_app_version': min_app_version,
        # files 仅在非空时输出（与 DataUpdateInfo.toJson 一致）
        **({'files': files} if files else {}),
    }


def build_app_update() -> dict:
    """构造 app_update 字段（对应 proto.AppUpdateInfo.toJson()）。

    静态文件不处理 APK 更新（APK 更新需查询 app_releases 表），
    固定 action='none'，所有 APK 相关字段为空。
    客户端读到此字段后不会弹出 APK 更新弹窗。

    若需 APK 更新判断，客户端应调用动态 /check-update 接口。
    """
    return {
        'action': 'none',
        'version': '',
        'version_code': 0,
        'apk_url': '',
        'apk_sha256': '',
        'apk_size': 0,
        'min_data_version': '',
        'release_notes': '',
        'gray_level': 'canonical',
    }


def build_legacy_hot_update(data_update: dict) -> dict:
    """构造兼容期旧字段 hot_update（对应 proto.HotUpdateInfo.toJson()）。

    与服务端 shelf_server._buildLegacyHotUpdate 一致：
    - family_id：固定 SINGLE_PACKAGE_FAMILY_ID
    - version/build_id/sha256/files/gray_level/min_client_version：从 data_update 派生
    - download_url：旧客户端期望 ZIP 全量下载 URL；
      R2 中无 pack.zip，下载 404 触发客户端兜底（旧客户端降级到全量失败时静默）
    - file_size：固定 0（无 ZIP 大小信息）
    - manifest_url：空字符串（files 已内联）
    - file_base_url：与 download_base_url 一致（供旧客户端按文件下载）

    Args:
        data_update: 新格式 data_update 字段
    """
    download_base_url = data_update.get('download_base_url', '')
    # 旧客户端期望 ZIP 全量下载 URL（兼容期保留，实际 R2 无 pack.zip）
    download_url = f'{download_base_url}pack.zip' if download_base_url else ''

    return {
        'family_id': SINGLE_PACKAGE_FAMILY_ID,
        'version': data_update.get('version', ''),
        'build_id': data_update.get('build_id', ''),
        'download_url': download_url,
        'sha256': data_update.get('data_sha256', ''),
        'file_size': 0,  # 静态文件无 ZIP 大小信息
        'min_client_version': data_update.get('min_app_version', ''),
        'gray_level': data_update.get('gray_level', 'canonical'),
        'manifest_url': '',
        'file_base_url': download_base_url,
        # files 仅在非空时输出（与 HotUpdateInfo.toJson 一致）
        **({'files': data_update['files']} if data_update.get('files') else {}),
    }


def generate_check_update(
    manifest: dict,
    pack_config: dict,
    rollout_percentage: int,
    download_base_url: str,
) -> dict:
    """生成 check-update.json 内容（阶段 1 新格式 + 兼容期旧字段）。

    输出结构与 battle_protocol/lib/src/models/update_check.dart 中
    `UpdateCheckResponse.toJson()` 完全一致，确保客户端解析逻辑通用：
    - 新客户端读 `data_update` + `app_update` 字段
    - 旧客户端读 `action` + `hot_update` 字段（兼容期）

    Args:
        manifest: active_pack 的 manifest.json 内容
        pack_config: pack_config.json 内容
        rollout_percentage: 静态灰度百分比（0-100，仅记录策略不参与灰度判断）
        download_base_url: 数据包下载基础 URL（如 https://loyshowdown.com，
            留空则 download_base_url 字段为空字符串，客户端无法下载文件）
    """
    global_min_app_version = pack_config.get('min_app_version', '1.0.0')

    # 构造新格式字段
    data_update = build_data_update(
        manifest, pack_config, rollout_percentage, download_base_url,
    )
    app_update = build_app_update()

    # 兼容期派生旧字段（与 shelf_server._buildLegacyHotUpdate 一致）
    legacy_hot_update = build_legacy_hot_update(data_update)

    # 旧 action 字段：data_update.action 为 hot_update 时取 hot_update，
    # app_update.action 为 force_update 时取 force_update，否则 none。
    # 静态文件 app_update.action 固定为 none，所以 legacy_action 仅取决于 data_update
    data_action = data_update.get('action', 'none')
    app_action = app_update.get('action', 'none')
    if app_action == 'force_update':
        legacy_action = 'force_update'
    elif data_action == 'hot_update':
        legacy_action = 'hot_update'
    else:
        legacy_action = 'none'

    # 人类可读消息
    if legacy_action == 'force_update':
        message = 'App 版本过低，需要强制更新'
    elif legacy_action == 'hot_update':
        message = '数据包有新版本可用'
    elif app_action == 'optional_update':
        message = '发现新版本 App，建议更新'
    else:
        message = '所有数据均为最新版本'

    return {
        # schema_version：阶段 1 升级为 2.0（新格式拆分）
        'schema_version': '2.0',
        'generated_at': datetime.now(timezone.utc).isoformat(),
        # 新字段（阶段 1 新增，新客户端读此）
        'data_update': data_update,
        'app_update': app_update,
        # 兼容期旧字段（旧客户端读此，由新字段派生）
        'action': legacy_action,
        'hot_update': legacy_hot_update,
        # 共用字段
        'global_min_app_version': global_min_app_version,
        'gray_level': 'canonical',  # 静态文件不支持灰度
        # rollout_percentage：记录静态灰度策略（仅提示性，实际灰度判断需动态接口）
        'rollout_percentage': rollout_percentage,
        'message': message,
    }


def main():
    parser = argparse.ArgumentParser(
        description='生成 check-update.json 静态文件（阶段 1 新格式：data_update + app_update 拆分）',
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
输出格式（阶段 1 新格式 + 兼容期旧字段）：
  - data_update: 数据包热更新详情（新客户端读取）
  - app_update: APK 更新详情（静态文件固定 action=none）
  - action + hot_update: 兼容期旧字段（旧客户端读取）
  - global_min_app_version + gray_level + message: 共用字段

部署方式（三选一）：
  1. Cloudflare Pages（推荐）:
     wrangler pages deploy {output} --project-name=loy-check-update
  2. R2 公开桶 + CDN:
     aws s3 cp {output} s3://loy-public/check-update.json
  3. 服务器静态文件 + Nginx:
     cp {output} /var/www/html/check-update.json
        """.strip(),
    )
    parser.add_argument(
        '--manifest', default=str(DEFAULT_MANIFEST),
        help=f'active_pack manifest.json 路径（默认 {DEFAULT_MANIFEST}）',
    )
    parser.add_argument(
        '--output', default=str(DEFAULT_OUTPUT),
        help=f'输出路径（默认 {DEFAULT_OUTPUT}）',
    )
    parser.add_argument(
        '--pack-config', default=str(DEFAULT_PACK_CONFIG),
        help=f'pack_config.json 路径（默认 {DEFAULT_PACK_CONFIG}）',
    )
    parser.add_argument(
        '--rollout', type=int, default=100,
        help='静态灰度百分比 0-100（默认 100 全量，仅记录策略不参与灰度判断）',
    )
    parser.add_argument(
        '--download-base-url', default='',
        help='数据包下载基础 URL（如 https://loyshowdown.com，'
             '客户端拼接 {download_base_url}/data/files/{version}/{filename} 下载 JSON）',
    )
    args = parser.parse_args()

    manifest_path = Path(args.manifest)
    output_path = Path(args.output)
    config_path = Path(args.pack_config)

    try:
        manifest = load_manifest(manifest_path)
    except FileNotFoundError as e:
        print(f'错误：{e}', file=sys.stderr)
        print('请先运行: python tools/export_db_to_packet_v37.py --force', file=sys.stderr)
        return 1

    pack_config = load_pack_config(config_path)

    if not (0 <= args.rollout <= 100):
        print(f'错误：--rollout 应为 0-100，当前: {args.rollout}', file=sys.stderr)
        return 1

    result = generate_check_update(
        manifest, pack_config, args.rollout, args.download_base_url,
    )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    with open(output_path, 'w', encoding='utf-8') as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    # 输出摘要
    data_update = result['data_update']
    print('=' * 60)
    print('check-update.json 生成完成（阶段 1 新格式）')
    print('=' * 60)
    print(f'输出路径:           {output_path}')
    print(f'schema_version:     {result["schema_version"]}')
    print(f'data_update.action: {data_update["action"]}')
    print(f'data_update.version: {data_update["version"]}')
    print(f'data_update.build_id: {data_update["build_id"]}')
    print(f'data_update.download_base_url: {data_update["download_base_url"] or "(空)"}')
    print(f'data_update.data_sha256: {data_update["data_sha256"][:16] + "..." if data_update["data_sha256"] else "(空)"}')
    print(f'data_update.files: {len(data_update.get("files", []))} 个文件')
    print(f'app_update.action:  {result["app_update"]["action"]} (静态文件固定)')
    print(f'兼容旧字段 action:  {result["action"]}')
    print(f'兼容旧字段 hot_update: {"有" if result.get("hot_update") else "无"}')
    print(f'global_min_app_version: {result["global_min_app_version"]}')
    print(f'rollout:            {args.rollout}% (静态灰度策略)')
    print(f'message:            {result["message"]}')
    print()
    print('部署方式（三选一）：')
    print('  1. Cloudflare Pages（推荐）:')
    print(f'     wrangler pages deploy {output_path} --project-name=loy-check-update')
    print('  2. R2 公开桶 + CDN:')
    print(f'     aws s3 cp {output_path} s3://loy-public/check-update.json '
          f'--endpoint-url=$LOY_R2_ENDPOINT_URL')
    print('  3. 服务器静态文件 + Nginx:')
    print(f'     cp {output_path} /var/www/html/check-update.json')
    return 0


if __name__ == '__main__':
    sys.exit(main())
