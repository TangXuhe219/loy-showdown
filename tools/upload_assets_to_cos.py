"""
COS 资源上传脚本 — 将本地图片资源上传到腾讯云 COS 对象存储

与 export_db_to_packet.py 配合使用：
1. export_db_to_packet.py 生成 manifest.json 中的 assets 清单（含 sha256）
2. upload_assets_to_cos.py 将有变化的图片文件上传到 COS
3. 客户端通过 manifest 中的 asset_base_url + asset path 下载图片

资源目录扫描范围：
    assets/sprites/pets/       精灵立绘（JL_*.png）
    assets/icons/skills/       技能图标（JN_*.png）
    assets/icons/pets/head/    精灵头像（headicon_*.png）
    assets/icons/type/large/   属性图标大图（*.png）
    assets/icons/type/small/   属性图标小图（*.png）

增量上传机制：
    1. 扫描所有图片文件，计算 SHA-256 哈希
    2. 与本地 manifest 中的 assets 清单（或 .cos_upload_state.json）比对
    3. 仅上传有变化（新增或哈希变化）的文件
    4. 上传成功后更新本地状态文件

状态文件策略（前向兼容）：
    - 优先读取 manifest.json 的 assets 字段（export_db_to_packet.py 未来版本生成）
    - 若 manifest 无 assets 字段，回退到 .cos_upload_state.json（本脚本维护）
    - 上传后始终更新 .cos_upload_state.json，保持与 COS 实际状态一致
    - 当 export_db_to_packet.py 支持生成 assets 字段后，两份状态自动同步

COS 路径规则：
    COS Key = {COS_ASSET_PREFIX}{relative_path_from_assets_dir}
    例：COS_ASSET_PREFIX=assets/, 文件 assets/sprites/pets/JL_dimo.png
        → COS Key = assets/sprites/pets/JL_dimo.png
    （COS 桶内目录结构镜像本地 assets/ 目录结构）

依赖：
    pip install cos-python-sdk-v5

环境变量：
    COS_SECRET_ID     - 腾讯云 API SecretId
    COS_SECRET_KEY    - 腾讯云 API SecretKey
    COS_REGION        - COS 区域（如 ap-shanghai）
    COS_BUCKET        - COS 桶名（如 loy-showdown-1250000000）
    COS_ASSET_PREFIX  - COS 资源前缀（如 assets/）

用法：
    python tools/upload_assets_to_cos.py [--manifest PATH] [--dry-run] [--force]
                                         [--dir SUBDIR] [--workers N] [-v]

    --manifest PATH   manifest.json 路径（默认 loy_pack_workspace/active_pack/manifest.json）
    --dry-run         只显示将要上传的文件，不实际上传
    --force           强制上传所有文件（跳过哈希比对）
    --dir SUBDIR      只上传指定目录（如 sprites/pets）
    --workers N       并发上传线程数（默认 4）
    -v / --verbose    DEBUG 级别日志
"""
import argparse
import hashlib
import json
import logging
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path

# 添加 tools 目录到 path，确保 import bwiki_common 成功
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from bwiki_common import (
    setup_logging,
    PROJECT_ROOT, ASSETS_DIR,
    SPRITES_DIR, ICONS_SKILL_DIR,
    ICONS_TYPE_LARGE_DIR, ICONS_TYPE_SMALL_DIR,
)

# ══════════════════════════════════════════════════════════════
# 常量配置
# ══════════════════════════════════════════════════════════════

LOG_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), 'upload_assets_to_cos.log'
)

# 精灵头像图标目录（与 update_bwiki_assets.py 的 ICONS_PET_HEAD_DIR 一致）
ICONS_PET_HEAD_DIR = os.path.join(ASSETS_DIR, 'icons', 'pets', 'head')

# 状态文件名（保存在 manifest 同级目录）
STATE_FILE_NAME = '.cos_upload_state.json'

# 默认 manifest 路径（与 export_db_to_packet.py 的默认输出目录一致）
DEFAULT_MANIFEST = os.path.join(
    PROJECT_ROOT, 'loy_pack_workspace', 'active_pack', 'manifest.json'
)

# 支持的图片扩展名
IMAGE_EXTS = ('.png', '.webp')

# 默认并发上传线程数
DEFAULT_WORKERS = 4

# 上传失败重试次数
MAX_RETRIES = 3

# 重试退避基准秒数（指数退避：2s, 4s, 8s）
RETRY_BACKOFF_BASE = 2

# 资源扫描目录配置
# (子目录相对路径, 绝对路径)
# 子目录相对路径用于 --dir 过滤和状态文件中的 path 字段
ASSET_SCAN_DIRS = [
    ('sprites/pets', SPRITES_DIR),
    ('icons/skills', ICONS_SKILL_DIR),
    ('icons/pets/head', ICONS_PET_HEAD_DIR),
    ('icons/type/large', ICONS_TYPE_LARGE_DIR),
    ('icons/type/small', ICONS_TYPE_SMALL_DIR),
]

# COS 环境变量名
ENV_SECRET_ID = 'COS_SECRET_ID'
ENV_SECRET_KEY = 'COS_SECRET_KEY'
ENV_REGION = 'COS_REGION'
ENV_BUCKET = 'COS_BUCKET'
ENV_ASSET_PREFIX = 'COS_ASSET_PREFIX'


# ══════════════════════════════════════════════════════════════
# COS 配置
# ══════════════════════════════════════════════════════════════

class CosConfig:
    """COS 连接配置，从环境变量读取。

    集中管理可配置项（规则 14：拒绝硬编码），所有 COS 连接参数
    通过环境变量注入，脚本不硬编码任何密钥或桶名。

    Attributes:
        secret_id: 腾讯云 API SecretId
        secret_key: 腾讯云 API SecretKey
        region: COS 区域（如 ap-shanghai）
        bucket: COS 桶名（如 loy-showdown-1250000000）
        asset_prefix: COS 资源前缀（如 assets/）
    """

    REQUIRED_ENVS = [ENV_SECRET_ID, ENV_SECRET_KEY, ENV_REGION, ENV_BUCKET]

    def __init__(self, logger: logging.Logger):
        self.secret_id = os.environ.get(ENV_SECRET_ID, '')
        self.secret_key = os.environ.get(ENV_SECRET_KEY, '')
        self.region = os.environ.get(ENV_REGION, '')
        self.bucket = os.environ.get(ENV_BUCKET, '')
        # 资源前缀默认为 'assets/'（与本地目录结构一致）
        self.asset_prefix = os.environ.get(ENV_ASSET_PREFIX, 'assets/')

        # 校验必填环境变量
        missing = [
            name for name in self.REQUIRED_ENVS
            if not os.environ.get(name)
        ]
        if missing:
            logger.error(
                f'缺少必需的环境变量: {", ".join(missing)}\n'
                f'请设置以下环境变量后重试：\n'
                f'  {ENV_SECRET_ID}     - 腾讯云 API SecretId\n'
                f'  {ENV_SECRET_KEY}    - 腾讯云 API SecretKey\n'
                f'  {ENV_REGION}        - COS 区域（如 ap-shanghai）\n'
                f'  {ENV_BUCKET}        - COS 桶名（如 loy-showdown-1250000000）\n'
                f'  {ENV_ASSET_PREFIX}  - COS 资源前缀（可选，默认 assets/）'
            )
            raise ValueError(f'缺少环境变量: {", ".join(missing)}')

        logger.info(f'COS 配置:')
        logger.info(f'  Region: {self.region}')
        logger.info(f'  Bucket: {self.bucket}')
        logger.info(f'  Prefix: {self.asset_prefix}')

    def build_cos_key(self, relative_path: str) -> str:
        """根据资源相对路径构造 COS Key。

        COS Key = {asset_prefix}{relative_path}
        例：asset_prefix='assets/', relative_path='sprites/pets/JL_dimo.png'
            → 'assets/sprites/pets/JL_dimo.png'
        """
        # 确保前缀以 / 结尾
        prefix = self.asset_prefix
        if prefix and not prefix.endswith('/'):
            prefix += '/'
        return f'{prefix}{relative_path}'


def create_cos_client(config: CosConfig, logger: logging.Logger):
    """创建 COS SDK 客户端。

    Returns:
        CosS3Client 实例
    """
    try:
        from qcloud_cos import CosConfig as QcloudCosConfig, CosS3Client
    except ImportError:
        logger.error(
            '请安装腾讯云 COS SDK: pip install cos-python-sdk-v5'
        )
        sys.exit(1)

    cos_config = QcloudCosConfig(
        Region=config.region,
        SecretId=config.secret_id,
        SecretKey=config.secret_key,
    )
    client = CosS3Client(cos_config)
    logger.info('COS 客户端已创建')
    return client


# ══════════════════════════════════════════════════════════════
# 文件扫描与哈希计算
# ══════════════════════════════════════════════════════════════

def compute_sha256(file_path: str) -> str:
    """计算文件的 SHA-256 哈希值。

    使用 64KB 分块读取，避免大文件一次性加载到内存。
    返回 64 位十六进制小写字符串。
    """
    sha = hashlib.sha256()
    with open(file_path, 'rb') as f:
        while True:
            chunk = f.read(65536)  # 64KB
            if not chunk:
                break
            sha.update(chunk)
    return sha.hexdigest()


def scan_asset_files(logger: logging.Logger,
                     dir_filter: str = None) -> list:
    """扫描所有资源目录，返回文件信息列表。

    遍历 ASSET_SCAN_DIRS 中配置的所有目录，收集图片文件信息。
    每个文件返回一个字典，包含：
    - rel_path: 相对于 assets/ 目录的路径（正斜杠分隔）
    - abs_path: 文件绝对路径
    - size: 文件大小（字节）
    - sha256: 文件内容 SHA-256 哈希（延迟计算，此处先不计算）

    Args:
        logger: 日志记录器
        dir_filter: 只扫描指定子目录（如 'sprites/pets'），None 表示全部扫描

    Returns:
        list of dict，每个 dict 含 rel_path, abs_path, size
    """
    files = []
    for subdir, abs_dir in ASSET_SCAN_DIRS:
        # 应用 --dir 过滤
        if dir_filter and subdir != dir_filter:
            continue

        if not os.path.isdir(abs_dir):
            logger.debug(f'  目录不存在，跳过: {subdir} ({abs_dir})')
            continue

        for filename in sorted(os.listdir(abs_dir)):
            if not filename.lower().endswith(IMAGE_EXTS):
                continue
            abs_path = os.path.join(abs_dir, filename)
            if not os.path.isfile(abs_path):
                continue
            # 跳过 0 字节文件（损坏或占位）
            size = os.path.getsize(abs_path)
            if size == 0:
                logger.warning(f'  文件大小为 0，跳过: {subdir}/{filename}')
                continue

            rel_path = f'{subdir}/{filename}'
            files.append({
                'rel_path': rel_path,
                'abs_path': abs_path,
                'size': size,
            })

    logger.info(f'扫描完成: {len(files)} 个图片文件')
    if dir_filter:
        logger.info(f'  目录过滤: {dir_filter}')

    # 按目录统计
    dir_counts = {}
    for f in files:
        d = f['rel_path'].rsplit('/', 1)[0]
        dir_counts[d] = dir_counts.get(d, 0) + 1
    for d, cnt in sorted(dir_counts.items()):
        logger.info(f'    {d}: {cnt} 个文件')

    return files


# ══════════════════════════════════════════════════════════════
# 状态文件管理
# ══════════════════════════════════════════════════════════════

def get_state_file_path(manifest_path: str) -> str:
    """获取状态文件路径（与 manifest 同级目录）。

    状态文件 .cos_upload_state.json 保存在 manifest.json 所在目录，
    记录已上传资源的哈希状态，供下次运行比对。
    """
    manifest_dir = os.path.dirname(os.path.abspath(manifest_path))
    return os.path.join(manifest_dir, STATE_FILE_NAME)


def load_reference_state(manifest_path: str, logger: logging.Logger) -> dict:
    """加载参考状态（用于增量比对）。

    优先级：
    1. manifest.json 的 assets 字段（export_db_to_packet.py 未来版本生成）
    2. .cos_upload_state.json（本脚本维护的状态文件）

    两份状态都读取，manifest 的 assets 优先（作为"应当上传什么"的规范），
    若 manifest 无 assets 字段则回退到状态文件（记录"已上传什么"）。

    Returns:
        {rel_path: sha256} 映射，用于增量比对。
        空字典表示无历史状态（首次上传，全部视为新增）。
    """
    ref_map = {}

    # 1. 尝试从 manifest.json 读取 assets 字段
    if manifest_path and os.path.exists(manifest_path):
        try:
            with open(manifest_path, 'r', encoding='utf-8') as f:
                manifest = json.load(f)
            assets = manifest.get('assets', [])
            if assets:
                logger.info(f'从 manifest.json 读取 assets 清单: {len(assets)} 条')
                for entry in assets:
                    path = entry.get('path', '')
                    sha = entry.get('sha256', '')
                    if path and sha:
                        ref_map[path] = sha
                return ref_map
            else:
                logger.info('manifest.json 无 assets 字段，回退到状态文件')
        except (json.JSONDecodeError, OSError) as e:
            logger.warning(f'读取 manifest.json 失败: {e}，回退到状态文件')

    # 2. 回退到 .cos_upload_state.json
    state_path = get_state_file_path(manifest_path)
    if os.path.exists(state_path):
        try:
            with open(state_path, 'r', encoding='utf-8') as f:
                state = json.load(f)
            assets = state.get('assets', [])
            logger.info(f'从状态文件读取已上传清单: {len(assets)} 条')
            for entry in assets:
                path = entry.get('path', '')
                sha = entry.get('sha256', '')
                if path and sha:
                    ref_map[path] = sha
        except (json.JSONDecodeError, OSError) as e:
            logger.warning(f'读取状态文件失败: {e}，视为首次上传')
    else:
        logger.info('无历史状态文件，视为首次上传（全部文件需上传）')

    return ref_map


def save_upload_state(manifest_path: str, assets: list,
                      cos_config: CosConfig, logger: logging.Logger) -> None:
    """保存上传状态到 .cos_upload_state.json。

    记录所有已上传资源的 path/sha256/size，供下次运行增量比对。

    Args:
        manifest_path: manifest.json 路径（用于定位同级目录）
        assets: 资源列表 [{path, sha256, size}, ...]
        cos_config: COS 配置（记录 bucket/prefix 供校验）
    """
    state_path = get_state_file_path(manifest_path)
    state = {
        'last_upload_time': datetime.now(timezone.utc).isoformat(),
        'cos_bucket': cos_config.bucket,
        'cos_prefix': cos_config.asset_prefix,
        'cos_region': cos_config.region,
        'assets': assets,
    }
    try:
        state_dir = os.path.dirname(state_path)
        os.makedirs(state_dir, exist_ok=True)
        with open(state_path, 'w', encoding='utf-8') as f:
            json.dump(state, f, ensure_ascii=False, indent=2)
        logger.info(f'状态文件已更新: {state_path} ({len(assets)} 条)')
    except OSError as e:
        logger.error(f'保存状态文件失败: {e}')


# ══════════════════════════════════════════════════════════════
# COS 上传（带重试和并发）
# ══════════════════════════════════════════════════════════════

# 线程安全的统计计数器
class UploadStats:
    """线程安全的上传统计容器。"""

    def __init__(self):
        self._lock = threading.Lock()
        self.uploaded = 0        # 成功上传数
        self.skipped = 0          # 跳过数（未变化）
        self.failed = 0           # 失败数
        self.total_bytes = 0      # 上传总字节数
        self.uploaded_paths = []  # 成功上传的文件路径列表

    def add_uploaded(self, path: str, size: int):
        with self._lock:
            self.uploaded += 1
            self.total_bytes += size
            self.uploaded_paths.append(path)

    def add_skipped(self):
        with self._lock:
            self.skipped += 1

    def add_failed(self):
        with self._lock:
            self.failed += 1


def upload_single_file(client, cos_config: CosConfig, file_info: dict,
                       logger: logging.Logger) -> bool:
    """上传单个文件到 COS，带重试。

    重试策略：指数退避 2s / 4s / 8s（+随机抖动 0-1s）
    失败后记录错误并返回 False。

    Args:
        client: CosS3Client 实例
        cos_config: COS 配置
        file_info: 文件信息 dict（含 rel_path, abs_path, size）
        logger: 日志记录器

    Returns:
        True=上传成功，False=失败
    """
    rel_path = file_info['rel_path']
    abs_path = file_info['abs_path']
    cos_key = cos_config.build_cos_key(rel_path)

    for attempt in range(1, MAX_RETRIES + 1):
        try:
            client.upload_file(
                Bucket=cos_config.bucket,
                Key=cos_key,
                LocalFilePath=abs_path,
                EnableMD5=True,
            )
            logger.debug(
                f'  上传成功: {rel_path} → {cos_key} '
                f'({file_info["size"]:,} 字节)'
            )
            return True
        except Exception as e:
            if attempt < MAX_RETRIES:
                # 指数退避：2^attempt 秒 + 随机抖动
                import random
                wait = (RETRY_BACKOFF_BASE ** attempt) + random.uniform(0, 1)
                logger.debug(
                    f'  上传失败 [{attempt}/{MAX_RETRIES}]: {rel_path} - {e}, '
                    f'{wait:.1f}s 后重试'
                )
                time.sleep(wait)
            else:
                logger.error(
                    f'  上传失败（{MAX_RETRIES}次重试后放弃）: {rel_path} - {e}'
                )
                return False
    return False


def upload_files_concurrent(client, cos_config: CosConfig, files: list,
                            logger: logging.Logger,
                            workers: int = DEFAULT_WORKERS) -> UploadStats:
    """并发上传文件到 COS。

    使用 ThreadPoolExecutor 实现并发上传，每个文件独立重试。
    线程安全的统计计数器确保并发环境下的正确计数。

    Args:
        client: CosS3Client 实例
        cos_config: COS 配置
        files: 待上传文件列表 [{rel_path, abs_path, size, sha256}, ...]
        logger: 日志记录器
        workers: 并发线程数

    Returns:
        UploadStats 统计结果
    """
    stats = UploadStats()
    total = len(files)

    if total == 0:
        return stats

    logger.info(f'开始上传: {total} 个文件, {workers} 线程并发')

    with ThreadPoolExecutor(max_workers=workers) as executor:
        # 提交所有上传任务
        future_to_file = {
            executor.submit(
                upload_single_file, client, cos_config, f, logger
            ): f for f in files
        }

        # 按完成顺序处理结果
        for i, future in enumerate(as_completed(future_to_file), 1):
            file_info = future_to_file[future]
            rel_path = file_info['rel_path']
            try:
                success = future.result()
                if success:
                    stats.add_uploaded(rel_path, file_info['size'])
                    logger.info(
                        f'  [{i}/{total}] 上传成功: {rel_path}'
                    )
                else:
                    stats.add_failed()
            except Exception as e:
                logger.error(f'  [{i}/{total}] 异常: {rel_path} - {e}')
                stats.add_failed()

    return stats


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='将本地 assets/ 图片资源上传到腾讯云 COS 对象存储'
    )
    parser.add_argument(
        '--manifest', default=DEFAULT_MANIFEST,
        help=f'manifest.json 路径（默认: {DEFAULT_MANIFEST}）'
    )
    parser.add_argument(
        '--dry-run', action='store_true',
        help='只显示将要上传的文件，不实际上传'
    )
    parser.add_argument(
        '--force', action='store_true',
        help='强制上传所有文件（跳过哈希比对）'
    )
    parser.add_argument(
        '--dir', default=None,
        help='只上传指定子目录（如 sprites/pets）'
    )
    parser.add_argument(
        '--workers', type=int, default=DEFAULT_WORKERS,
        help=f'并发上传线程数（默认 {DEFAULT_WORKERS}）'
    )
    parser.add_argument(
        '-v', '--verbose', action='store_true',
        help='DEBUG 级别日志'
    )
    args = parser.parse_args()

    logger = setup_logging(verbose=args.verbose,
                           logger_name='upload_assets_to_cos')
    start_time = time.time()

    logger.info('=' * 60)
    logger.info(f'upload_assets_to_cos.py 启动 {datetime.now().isoformat(timespec="seconds")}')
    logger.info(f'manifest: {args.manifest}')
    logger.info(f'资源根目录: {ASSETS_DIR}')
    logger.info(f'参数: dry_run={args.dry_run}, force={args.force}, '
                f'dir={args.dir}, workers={args.workers}')
    logger.info('=' * 60)

    # ── 阶段 1：扫描资源文件 ──
    logger.info('-' * 40)
    logger.info('阶段 1：扫描资源文件')
    files = scan_asset_files(logger, dir_filter=args.dir)

    if not files:
        logger.warning('未扫描到任何图片文件，退出')
        sys.exit(0)

    # ── 阶段 2：计算 SHA-256 ──
    logger.info('-' * 40)
    logger.info('阶段 2：计算文件哈希')
    for f in files:
        f['sha256'] = compute_sha256(f['abs_path'])
    total_size = sum(f['size'] for f in files)
    logger.info(f'哈希计算完成: {len(files)} 个文件, 总大小 {total_size:,} 字节')

    # ── 阶段 3：增量比对 ──
    logger.info('-' * 40)
    logger.info('阶段 3：增量比对')

    if args.force:
        logger.info('强制上传模式（--force），跳过哈希比对')
        to_upload = files
        skipped_count = 0
    else:
        # 加载参考状态
        ref_map = load_reference_state(args.manifest, logger)
        logger.info(f'参考状态: {len(ref_map)} 条记录')

        to_upload = []
        skipped_count = 0
        for f in files:
            rel_path = f['rel_path']
            ref_sha = ref_map.get(rel_path)
            if ref_sha is None:
                # 新文件
                to_upload.append(f)
                logger.debug(f'  新增: {rel_path}')
            elif ref_sha != f['sha256']:
                # 哈希变化
                to_upload.append(f)
                logger.debug(f'  变化: {rel_path} ({ref_sha[:8]} → {f["sha256"][:8]})')
            else:
                # 未变化，跳过
                skipped_count += 1

    logger.info(f'增量比对结果: 上传 {len(to_upload)}, 跳过 {skipped_count}')

    if not to_upload:
        logger.info('无文件需要上传，退出')
        elapsed = time.time() - start_time
        logger.info(f'总耗时: {elapsed:.1f}s')
        sys.exit(0)

    # ── 阶段 4：上传到 COS ──
    logger.info('-' * 40)
    logger.info('阶段 4：上传到 COS')

    if args.dry_run:
        logger.info('[DRY-RUN] 以下文件将被上传:')
        upload_size = 0
        for f in to_upload:
            logger.info(f'  {f["rel_path"]} ({f["size"]:,} 字节, sha256={f["sha256"][:8]}...)')
            upload_size += f['size']
        logger.info(f'[DRY-RUN] 共 {len(to_upload)} 个文件, {upload_size:,} 字节')
        logger.info('[DRY-RUN] 未实际上传，未更新状态文件')

        elapsed = time.time() - start_time
        logger.info('-' * 40)
        logger.info('统计报告（DRY-RUN）')
        logger.info(f'  扫描文件: {len(files)}')
        logger.info(f'  待上传: {len(to_upload)}')
        logger.info(f'  跳过（未变化）: {skipped_count}')
        logger.info(f'  总耗时: {elapsed:.1f}s')
        logger.info('=' * 60)
        return

    # 加载 COS 配置
    try:
        cos_config = CosConfig(logger)
    except ValueError:
        sys.exit(1)

    # 创建 COS 客户端
    client = create_cos_client(cos_config, logger)

    # 并发上传
    stats = upload_files_concurrent(
        client, cos_config, to_upload, logger, workers=args.workers
    )

    # ── 阶段 5：更新状态文件 ──
    logger.info('-' * 40)
    logger.info('阶段 5：更新状态文件')

    # 构建完整的资产清单（包括已上传和跳过的）
    # 上传成功的文件使用新哈希，跳过的文件保留原哈希
    ref_map = load_reference_state(args.manifest, logger) if not args.force else {}

    # 构建资产清单：所有扫描到的文件
    all_assets = []
    for f in files:
        rel_path = f['rel_path']
        # 上传成功的文件使用新哈希
        if rel_path in stats.uploaded_paths:
            all_assets.append({
                'path': rel_path,
                'sha256': f['sha256'],
                'size': f['size'],
            })
        # 未变化的文件保留参考哈希（与当前一致）
        elif rel_path in ref_map:
            all_assets.append({
                'path': rel_path,
                'sha256': ref_map[rel_path],
                'size': f['size'],
            })
        else:
            # 强制模式下未在 ref_map 中的文件：上传成功的用新哈希
            if rel_path in stats.uploaded_paths:
                all_assets.append({
                    'path': rel_path,
                    'sha256': f['sha256'],
                    'size': f['size'],
                })
            # 上传失败的文件不记录（下次重试）

    # 按路径排序，便于阅读和 diff
    all_assets.sort(key=lambda x: x['path'])

    save_upload_state(args.manifest, all_assets, cos_config, logger)

    # ── 汇总 ──
    elapsed = time.time() - start_time
    logger.info('-' * 40)
    logger.info('统计报告')
    logger.info(f'  扫描文件: {len(files)}')
    logger.info(f'  上传成功: {stats.uploaded}')
    logger.info(f'  跳过（未变化）: {skipped_count}')
    logger.info(f'  上传失败: {stats.failed}')
    logger.info(f'  上传总量: {stats.total_bytes:,} 字节 '
                f'({stats.total_bytes / 1024 / 1024:.1f} MB)')
    logger.info(f'  状态文件条目: {len(all_assets)}')
    logger.info(f'  总耗时: {elapsed:.1f}s')
    logger.info('=' * 60)

    if stats.failed > 0:
        logger.warning(f'有 {stats.failed} 个文件上传失败，请检查日志并重试')
        sys.exit(1)

    logger.info('任务完成')


if __name__ == '__main__':
    main()
