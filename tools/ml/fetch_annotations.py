"""
OCR 标注数据拉取脚本

功能：开发机从服务器拉取 OCR 标注数据，用于本地训练优化 pHash 特征库。

实际实现效果：
1. 调用 GET /ocr/annotations?since=&limit= 获取标注列表
2. 对每条标注调用 GET /ocr/annotations/{id} 获取详情
3. 下载裁剪图到 {output}/{annotation_id}/ 目录
4. 保存标注 JSON 到 {output}/{annotation_id}/meta.json
5. 生成汇总索引 {output}/index.json
6. 请求间隔 0.5s（避免对服务器造成过大压力）
7. 网络错误重试 3 次（指数退避 2s/4s/8s）

用法：
    python tools/ml/fetch_annotations.py \\
        --server https://loyshowdown.com \\
        --admin-token <ADMIN_JWT> \\
        --output ./training_data/ \\
        --since 2026-07-01 \\
        --limit 1000

关联文档：
    - temp_references/docs/（OCR 标注数据管理规范）
    - 服务端 /ocr/annotations 端点（ocr_routes.dart）

输出目录结构：
    training_data/
    ├── index.json                          # 汇总索引
    ├── {annotation_id}/
    │   ├── crop.png                        # 裁剪图
    │   └── meta.json                       # 标注元数据
    ├── {annotation_id}/
    │   ├── crop.png
    │   └── meta.json
    └── ...

退出码：
    0 - 拉取成功
    1 - 参数错误
    2 - admin-token 缺失
    3 - 获取标注列表失败
    4 - 网络错误（重试耗尽）

分层：Python 工具层，依赖 requests 库 + 标准库。
"""

import argparse
import json
import os
import sys
import time
from datetime import datetime
from pathlib import Path

try:
    import requests
except ImportError:
    print('请安装依赖: pip install requests', file=sys.stderr)
    sys.exit(1)


# ── 常量配置 ──────────────────────────────────────────────────

# 服务端 OCR 标注 API 路径（与 ocr_routes.dart 路由对齐）
ANNOTATIONS_LIST_PATH = '/ocr/annotations'
ANNOTATION_DETAIL_PATH = '/ocr/annotations/{annotation_id}'

# 网络重试次数（不含首次请求）
MAX_RETRIES = 3

# 指数退避基础延迟（秒），第 n 次重试等待 base * 2^n
# 对应 2s / 4s / 8s
RETRY_BASE_DELAY = 2

# HTTP 请求超时（秒），分为连接超时和读取超时
REQUEST_TIMEOUT = (10, 60)  # (connect, read)

# 请求间隔（秒），避免对服务器造成过大压力
REQUEST_INTERVAL = 0.5


def create_session(admin_token: str) -> requests.Session:
    """创建带认证头的 requests.Session。

    Args:
        admin_token: 管理员 JWT token

    Returns:
        配置好 Authorization 头的 Session 实例
    """
    session = requests.Session()
    session.headers.update({
        'Authorization': f'Bearer {admin_token}',
        'Accept': 'application/json',
    })
    return session


def request_with_retry(
    session: requests.Session,
    method: str,
    url: str,
    **kwargs,
) -> requests.Response:
    """带重试的 HTTP 请求。

    网络错误（ConnectionError / Timeout）重试 MAX_RETRIES 次，
    指数退避 2s/4s/8s。
    5xx 服务端错误同样重试。
    4xx 客户端错误不重试，直接抛出。

    Args:
        session: requests.Session 实例
        method: HTTP 方法（'GET' / 'POST' 等）
        url: 请求 URL
        **kwargs: 传递给 session.request 的额外参数

    Returns:
        requests.Response 对象

    Raises:
        SystemExit: 重试耗尽后仍失败
        requests.HTTPError: 4xx 客户端错误
    """
    last_exception = None

    for attempt in range(1, MAX_RETRIES + 2):  # 1 + MAX_RETRIES 次尝试
        try:
            response = session.request(method, url, timeout=REQUEST_TIMEOUT, **kwargs)

            # 5xx 服务端错误：重试
            if response.status_code >= 500:
                print(f'[WARN] HTTP {response.status_code} 服务端错误 '
                      f'(尝试 {attempt}/{MAX_RETRIES + 1})', file=sys.stderr)
                if attempt <= MAX_RETRIES:
                    delay = RETRY_BASE_DELAY * (2 ** (attempt - 1))
                    print(f'[WARN] 将在 {delay}s 后重试...', file=sys.stderr)
                    time.sleep(delay)
                    continue
                else:
                    print(f'[ERROR] 重试 {MAX_RETRIES} 次后仍失败', file=sys.stderr)
                    response.raise_for_status()

            # 4xx 客户端错误：不重试，直接返回（由调用方处理）
            return response

        except requests.exceptions.ConnectionError as e:
            last_exception = e
            print(f'[ERROR] 网络连接失败: {e} (尝试 {attempt}/{MAX_RETRIES + 1})',
                  file=sys.stderr)
        except requests.exceptions.Timeout as e:
            last_exception = e
            print(f'[ERROR] 请求超时: {e} (尝试 {attempt}/{MAX_RETRIES + 1})',
                  file=sys.stderr)
        except requests.exceptions.RequestException as e:
            last_exception = e
            print(f'[ERROR] 请求异常: {e} (尝试 {attempt}/{MAX_RETRIES + 1})',
                  file=sys.stderr)

        # 网络错误重试
        if attempt <= MAX_RETRIES:
            delay = RETRY_BASE_DELAY * (2 ** (attempt - 1))
            print(f'[WARN] 将在 {delay}s 后重试...', file=sys.stderr)
            time.sleep(delay)
        else:
            print(f'[ERROR] 重试 {MAX_RETRIES} 次后仍失败，放弃请求', file=sys.stderr)
            sys.exit(4)

    # 不应到达此处
    sys.exit(4)


def fetch_annotation_list(
    session: requests.Session,
    server: str,
    since: str,
    limit: int,
) -> list:
    """获取 OCR 标注列表。

    调用 GET /ocr/annotations?since=&limit= 获取标注列表。

    Args:
        session: 带认证头的 Session
        server: 服务端基地址
        since: 起始日期（如 "2026-07-01"），只拉取此日期之后的标注
        limit: 最大拉取数量

    Returns:
        标注列表（list of dict），每个 dict 至少包含 annotation_id 字段

    Raises:
        SystemExit: 获取失败
    """
    url = f'{server}{ANNOTATIONS_LIST_PATH}'
    params = {'since': since, 'limit': limit}

    print(f'[INFO] 获取标注列表: GET {url}')
    print(f'[INFO] 参数: since={since}, limit={limit}')

    response = request_with_retry(session, 'GET', url, params=params)

    if response.status_code != 200:
        print(f'[ERROR] 获取标注列表失败: HTTP {response.status_code}', file=sys.stderr)
        try:
            error_detail = response.json()
            print(f'[ERROR] 服务端响应: {json.dumps(error_detail, ensure_ascii=False)}',
                  file=sys.stderr)
        except (json.JSONDecodeError, ValueError):
            print(f'[ERROR] 服务端响应: {response.text}', file=sys.stderr)
        sys.exit(3)

    try:
        data = response.json()
    except (json.JSONDecodeError, ValueError) as e:
        print(f'[ERROR] 标注列表响应不是合法 JSON: {e}', file=sys.stderr)
        sys.exit(3)

    # 兼容两种响应格式：
    # 1. 直接返回列表 [{"annotation_id": ...}, ...]
    # 2. 返回对象 {"annotations": [...], "total": N}
    if isinstance(data, list):
        annotations = data
    elif isinstance(data, dict):
        annotations = data.get('annotations', data.get('data', []))
    else:
        print(f'[ERROR] 标注列表响应格式异常: {type(data)}', file=sys.stderr)
        sys.exit(3)

    print(f'[INFO] 获取到 {len(annotations)} 条标注')
    return annotations


def fetch_annotation_detail(
    session: requests.Session,
    server: str,
    annotation_id: str,
) -> dict:
    """获取单条标注详情。

    调用 GET /ocr/annotations/{id} 获取标注详情。

    Args:
        session: 带认证头的 Session
        server: 服务端基地址
        annotation_id: 标注 ID

    Returns:
        标注详情字典，包含裁剪图 URL、用户修正的精灵名等信息

    Raises:
        SystemExit: 获取失败
    """
    url = f'{server}{ANNOTATION_DETAIL_PATH.format(annotation_id=annotation_id)}'

    response = request_with_retry(session, 'GET', url)

    if response.status_code == 404:
        print(f'[WARN] 标注 {annotation_id} 不存在（404），跳过', file=sys.stderr)
        return {}

    if response.status_code != 200:
        print(f'[ERROR] 获取标注 {annotation_id} 详情失败: HTTP {response.status_code}',
              file=sys.stderr)
        try:
            error_detail = response.json()
            print(f'[ERROR] 服务端响应: {json.dumps(error_detail, ensure_ascii=False)}',
                  file=sys.stderr)
        except (json.JSONDecodeError, ValueError):
            print(f'[ERROR] 服务端响应: {response.text}', file=sys.stderr)
        return {}

    try:
        return response.json()
    except (json.JSONDecodeError, ValueError) as e:
        print(f'[ERROR] 标注 {annotation_id} 详情不是合法 JSON: {e}', file=sys.stderr)
        return {}


def download_crop_image(
    session: requests.Session,
    image_url: str,
    dest_path: Path,
) -> bool:
    """下载裁剪图到本地。

    Args:
        session: 带认证头的 Session
        image_url: 裁剪图 URL（可能是服务端相对路径或完整 URL）
        dest_path: 本地保存路径

    Returns:
        True=下载成功；False=下载失败
    """
    # 处理相对 URL（服务端返回的可能是 /uploads/xxx.png）
    if image_url.startswith('/'):
        # 需要拼接 server 前缀，但此函数不接收 server 参数
        # 这里假设 image_url 已是完整 URL；相对 URL 由调用方处理
        pass

    try:
        response = session.get(image_url, timeout=REQUEST_TIMEOUT, stream=True)
        response.raise_for_status()

        dest_path.parent.mkdir(parents=True, exist_ok=True)
        with open(dest_path, 'wb') as f:
            for chunk in response.iter_content(chunk_size=8192):
                f.write(chunk)

        file_size = dest_path.stat().st_size
        if file_size == 0:
            print(f'[WARN] 下载的裁剪图大小为 0: {dest_path}', file=sys.stderr)
            dest_path.unlink(missing_ok=True)
            return False

        return True

    except requests.exceptions.RequestException as e:
        print(f'[ERROR] 下载裁剪图失败: {image_url} - {e}', file=sys.stderr)
        return False
    except OSError as e:
        print(f'[ERROR] 写入裁剪图失败: {dest_path} - {e}', file=sys.stderr)
        return False


def main() -> int:
    parser = argparse.ArgumentParser(
        description='从服务端拉取 OCR 标注数据用于本地训练',
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
示例：
  python tools/ml/fetch_annotations.py \\
    --server https://loyshowdown.com \\
    --admin-token <ADMIN_JWT> \\
    --output ./training_data/ \\
    --since 2026-07-01 \\
    --limit 1000
        """,
    )
    parser.add_argument(
        '--server',
        required=True,
        help='服务端基地址（如 https://loyshowdown.com，不含尾部斜杠）',
    )
    parser.add_argument(
        '--admin-token',
        required=True,
        help='管理员 JWT token（通过 POST /admin/login 获取）',
    )
    parser.add_argument(
        '--output',
        default='./training_data/',
        help='输出目录路径（默认 ./training_data/）',
    )
    parser.add_argument(
        '--since',
        default='',
        help='起始日期（如 2026-07-01），只拉取此日期之后的标注',
    )
    parser.add_argument(
        '--limit',
        type=int,
        default=1000,
        help='最大拉取数量（默认 1000）',
    )
    args = parser.parse_args()

    # 1. 校验 admin-token
    if not args.admin_token:
        print('[ERROR] admin-token 缺失，请通过 --admin-token 提供', file=sys.stderr)
        return 2

    # 2. 准备输出目录
    output_dir = Path(args.output)
    output_dir.mkdir(parents=True, exist_ok=True)

    print('=' * 60)
    print('fetch_annotations.py — OCR 标注数据拉取')
    print('=' * 60)
    print(f'服务端地址:    {args.server}')
    print(f'输出目录:      {output_dir}')
    print(f'起始日期:      {args.since or "(不限)"}')
    print(f'最大数量:      {args.limit}')
    print()

    # 3. 创建带认证头的 Session
    session = create_session(args.admin_token)

    # 4. 获取标注列表
    annotations = fetch_annotation_list(
        session=session,
        server=args.server,
        since=args.since,
        limit=args.limit,
    )

    if not annotations:
        print('[INFO] 没有符合条件的标注数据')
        # 即使没有标注也生成空索引
        index_data = {
            'generated_at': datetime.now().isoformat(),
            'server': args.server,
            'since': args.since,
            'limit': args.limit,
            'total': 0,
            'annotations': [],
        }
        index_path = output_dir / 'index.json'
        with open(index_path, 'w', encoding='utf-8') as f:
            json.dump(index_data, f, ensure_ascii=False, indent=2)
        print(f'[INFO] 已生成空索引: {index_path}')
        return 0

    # 5. 逐条获取详情并下载
    index_entries = []
    success_count = 0
    fail_count = 0
    skip_count = 0

    for idx, annotation in enumerate(annotations):
        # 兼容 annotation_id 和 id 两种字段名
        annotation_id = str(
            annotation.get('annotation_id')
            or annotation.get('id')
            or ''
        )
        if not annotation_id:
            print(f'[WARN] 标注 {idx} 缺少 ID 字段，跳过', file=sys.stderr)
            skip_count += 1
            continue

        print(f'[PROGRESS] ({idx + 1}/{len(annotations)}) 处理标注 {annotation_id}')

        # 5.1 获取标注详情
        detail = fetch_annotation_detail(
            session=session,
            server=args.server,
            annotation_id=annotation_id,
        )

        if not detail:
            print(f'[WARN] 标注 {annotation_id} 详情为空，跳过', file=sys.stderr)
            fail_count += 1
            # 请求间隔
            time.sleep(REQUEST_INTERVAL)
            continue

        # 5.2 准备标注目录
        annotation_dir = output_dir / annotation_id
        annotation_dir.mkdir(parents=True, exist_ok=True)

        # 5.3 下载裁剪图
        # 兼容多种字段名：crop_url / image_url / screenshot_url
        crop_url = (
            detail.get('crop_url')
            or detail.get('image_url')
            or detail.get('screenshot_url')
            or ''
        )

        # 处理相对 URL
        if crop_url and crop_url.startswith('/'):
            crop_url = f'{args.server}{crop_url}'

        crop_path = annotation_dir / 'crop.png'
        crop_downloaded = False
        if crop_url:
            crop_downloaded = download_crop_image(session, crop_url, crop_path)
            if not crop_downloaded:
                print(f'[WARN] 标注 {annotation_id} 裁剪图下载失败', file=sys.stderr)
        else:
            print(f'[WARN] 标注 {annotation_id} 无裁剪图 URL', file=sys.stderr)

        # 5.4 保存标注元数据
        meta = {
            'annotation_id': annotation_id,
            'crop_url': crop_url,
            'crop_downloaded': crop_downloaded,
            'detail': detail,
        }
        meta_path = annotation_dir / 'meta.json'
        try:
            with open(meta_path, 'w', encoding='utf-8') as f:
                json.dump(meta, f, ensure_ascii=False, indent=2)
        except OSError as e:
            print(f'[ERROR] 保存 meta.json 失败: {meta_path} - {e}', file=sys.stderr)
            fail_count += 1
            time.sleep(REQUEST_INTERVAL)
            continue

        # 5.5 记录到索引
        # 提取关键字段用于索引（兼容多种字段名）
        corrected_pet_name = (
            detail.get('corrected_pet_name')
            or detail.get('pet_name')
            or detail.get('user_correction')
            or ''
        )
        original_pet_name = (
            detail.get('original_pet_name')
            or detail.get('predicted_pet_name')
            or ''
        )
        created_at = detail.get('created_at', '')

        index_entries.append({
            'annotation_id': annotation_id,
            'corrected_pet_name': corrected_pet_name,
            'original_pet_name': original_pet_name,
            'created_at': created_at,
            'crop_downloaded': crop_downloaded,
            'dir': annotation_id,
        })

        success_count += 1

        # 5.6 请求间隔（避免对服务器造成过大压力）
        time.sleep(REQUEST_INTERVAL)

    # 6. 生成汇总索引
    index_data = {
        'generated_at': datetime.now().isoformat(),
        'server': args.server,
        'since': args.since,
        'limit': args.limit,
        'total': len(annotations),
        'success': success_count,
        'failed': fail_count,
        'skipped': skip_count,
        'annotations': index_entries,
    }

    index_path = output_dir / 'index.json'
    try:
        with open(index_path, 'w', encoding='utf-8') as f:
            json.dump(index_data, f, ensure_ascii=False, indent=2)
    except OSError as e:
        print(f'[ERROR] 保存索引文件失败: {index_path} - {e}', file=sys.stderr)
        return 4

    # 7. 输出汇总
    print()
    print('=' * 60)
    print('拉取完成！')
    print('=' * 60)
    print(f'总标注数:      {len(annotations)}')
    print(f'成功:          {success_count}')
    print(f'失败:          {fail_count}')
    print(f'跳过:          {skip_count}')
    print(f'输出目录:      {output_dir}')
    print(f'索引文件:      {index_path}')

    return 0


if __name__ == '__main__':
    sys.exit(main())
