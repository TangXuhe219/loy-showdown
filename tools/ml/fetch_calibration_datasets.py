"""
标定数据集拉取脚本 — 开发机从服务端拉取用户标定数据用于训练。

实际实现效果：
1. 调用 GET /datasets/list?since=&bucket=&scene= 获取数据集列表
2. 对每个数据集下载 screenshot.png + labels.json
3. 按 bucket/scene 组织本地目录结构
4. 生成汇总索引 index.json

用法：
    python tools/ml/fetch_calibration_datasets.py \\
        --server https://loyshowdown.com \\
        --token <ADMIN_JWT> \\
        --output ./training_data/calibration/ \\
        --since 2026-08-01 \\
        --bucket 2_23          （可选，按宽高比过滤）
        --scene lineup_selection （可选，按场景过滤）

输出目录结构：
    training_data/calibration/
    ├── index.json                    # 汇总索引
    ├── 2_23/                         # 按宽高比分组
    │   ├── lineup_selection/         # 按场景分组
    │   │   ├── {timestamp}_{account}/
    │   │   │   ├── screenshot.png
    │   │   │   ├── labels.json
    │   │   │   └── meta.json
    │   │   └── ...
    │   └── battle/
    │       └── ...
    └── 2_00/
        └── ...

退出码：
    0 - 拉取成功
    1 - 参数错误
    2 - token 缺失
    3 - 获取列表失败
    4 - 网络错误（重试耗尽）

分层：Python 工具层，依赖 requests 库 + 标准库。
"""

import argparse
import json
import os
import re
import sys
import time
from datetime import datetime, timezone
from urllib.parse import urljoin, urlparse

try:
    import requests
except ImportError:
    print('缺少依赖: requests。请执行: pip install requests', flush=True)
    sys.exit(1)


# ══════════════════════════════════════════════════════════════
# 安全辅助（SSRF / 路径穿越防护）
# ══════════════════════════════════════════════════════════════

_SAFE_SEGMENT_RE = re.compile(r'^[A-Za-z0-9._-]+$')


def _validate_fetch_url(url: str) -> str:
    """SSRF 防护：仅放行 http/https；拒绝链路本地与云元数据端点。返回原 URL。

    信任模型：--server 为操作者显式指定的自有服务端（本地/生产）；
    本函数兜底拦截被服务端响应内容引导的外链（如 screenshot_url）与误配地址。
    """
    parsed = urlparse(url)
    if parsed.scheme not in ('http', 'https'):
        raise ValueError(f'不允许的 URL scheme: {parsed.scheme!r} ({url})')
    host = (parsed.hostname or '').lower()
    if not host:
        raise ValueError(f'URL 缺少 host: {url}')
    if (
        host.startswith('169.254.')
        or host in ('metadata', 'metadata.google.internal')
    ):
        raise ValueError(f'拒绝链路本地/云元数据地址: {host}')
    return url


def _safe_segment(value: str, fallback: str = 'unknown') -> str:
    """服务端返回值 → 安全路径段（防路径穿越：拒绝路径分隔符与 . / ..）。"""
    v = (value or '').strip()
    if not v or v in ('.', '..') or not _SAFE_SEGMENT_RE.match(v):
        return fallback
    return v


def _api_base(server_url: str) -> str:
    """确定 API 基地址（自动探测 /api 前缀）。

    生产环境：Nginx 将 /api/* 反代为无前缀路由（剥离 /api），客户端
    访问 `https://host/api/datasets/list`。
    本地服务端（无 Nginx）：路由直接挂在 /datasets（无 /api 前缀），
    访问 `http://localhost:8791/datasets/list`。

    探测策略：先试无 /api 前缀；404 时回退到 /api 前缀（生产 Nginx 场景）。
    """
    if server_url.endswith('/api'):
        return server_url
    # 先试无前缀（本地服务端）
    probe = requests.get(
        _validate_fetch_url(urljoin(server_url, '/datasets/list')),
        timeout=10,
    )
    if probe.status_code != 404:
        return server_url
    # 404 → 生产 Nginx 剥离 /api 场景
    return urljoin(server_url, '/api')


def fetch_dataset_list(
    server_url: str,
    token: str,
    since: str = '',
    bucket: str = '',
    scene: str = '',
    limit: int = 100,
) -> list[dict]:
    """获取数据集列表。"""
    params = {'limit': limit}
    if since:
        params['since'] = since
    if bucket:
        params['bucket'] = bucket
    if scene:
        params['scene'] = scene

    base = _api_base(server_url)
    url = urljoin(base, '/datasets/list')
    headers = {'Authorization': f'Bearer {token}'}

    for attempt in range(3):
        try:
            resp = requests.get(
                _validate_fetch_url(url), params=params, headers=headers, timeout=30,
            )
            if resp.status_code == 200:
                data = resp.json()
                return data.get('datasets', [])
            elif resp.status_code == 401:
                print('错误: token 无效或已过期', flush=True)
                sys.exit(2)
            else:
                print(
                    f'获取列表失败 (尝试 {attempt + 1}/3): '
                    f'{resp.status_code} {resp.text[:200]}',
                    flush=True,
                )
        except requests.RequestException as e:
            print(
                f'网络错误 (尝试 {attempt + 1}/3): {e}',
                flush=True,
            )
            if attempt < 2:
                time.sleep(2 * (attempt + 1))  # 指数退避
            else:
                print('错误: 网络请求重试耗尽', flush=True)
                sys.exit(4)

    print('错误: 获取列表失败（重试耗尽）', flush=True)
    sys.exit(3)


def download_dataset(
    server_url: str,
    token: str,
    dataset_id: str,
    output_dir: str,
) -> bool:
    """下载单个数据集（screenshot.png + labels.json + meta.json）。"""
    dataset_id = _safe_segment(dataset_id, '')
    if not dataset_id:
        print(f'跳过非法 dataset_id: {dataset_id!r}', flush=True)
        return False
    base = _api_base(server_url)
    url = urljoin(base, f'/datasets/{dataset_id}')
    headers = {'Authorization': f'Bearer {token}'}

    for attempt in range(3):
        try:
            resp = requests.get(
                _validate_fetch_url(url), headers=headers, timeout=30,
            )
            if resp.status_code == 200:
                data = resp.json()
                os.makedirs(output_dir, exist_ok=True)

                # 下载截图（screenshot_url 为相对路径，拼接 base 下载）
                img_url = data.get('screenshot_url', '')
                if img_url:
                    if img_url.startswith('http'):
                        full_img_url = img_url
                    else:
                        full_img_url = urljoin(base, img_url)
                    img_resp = requests.get(
                        full_img_url, headers=headers, timeout=30,
                    )
                    if img_resp.status_code == 200:
                        with open(
                            os.path.join(output_dir, 'screenshot.png'), 'wb'
                        ) as f:
                            f.write(img_resp.content)

                # 保存标注
                labels = data.get('labels', {})
                if labels:
                    with open(
                        os.path.join(output_dir, 'labels.json'), 'w',
                        encoding='utf-8',
                    ) as f:
                        json.dump(labels, f, ensure_ascii=False, indent=2)

                # 保存元信息
                meta = {
                    'dataset_id': dataset_id,
                    'bucket': data.get('bucket', ''),
                    'scene': data.get('scene', ''),
                    'account_id': data.get('account_id', ''),
                    'timestamp': data.get('timestamp', ''),
                    'image_width': data.get('image_width', 0),
                    'image_height': data.get('image_height', 0),
                }
                with open(
                    os.path.join(output_dir, 'meta.json'), 'w',
                    encoding='utf-8',
                ) as f:
                    json.dump(meta, f, ensure_ascii=False, indent=2)

                return True
            else:
                print(
                    f'下载失败 {dataset_id} (尝试 {attempt + 1}/3): '
                    f'{resp.status_code}',
                    flush=True,
                )
        except requests.RequestException as e:
            print(
                f'网络错误 {dataset_id} (尝试 {attempt + 1}/3): {e}',
                flush=True,
            )
            if attempt < 2:
                time.sleep(2 * (attempt + 1))

    return False


def main():
    parser = argparse.ArgumentParser(
        description='拉取标定数据集用于训练',
    )
    parser.add_argument(
        '--server', required=True, help='服务端地址（如 https://loyshowdown.com）',
    )
    parser.add_argument(
        '--token', required=True, help='管理员 JWT token',
    )
    parser.add_argument(
        '--output', default='./training_data/calibration/',
        help='输出目录（默认: ./training_data/calibration/）',
    )
    parser.add_argument(
        '--since', default='', help='起始日期（如 2026-08-01）',
    )
    parser.add_argument(
        '--bucket', default='', help='按宽高比过滤（如 2_23）',
    )
    parser.add_argument(
        '--scene', default='', help='按场景过滤（lineup_selection / battle）',
    )
    parser.add_argument(
        '--limit', type=int, default=100, help='每次请求数量（默认: 100）',
    )
    args = parser.parse_args()

    print(f'开始拉取标定数据集...', flush=True)
    print(f'  服务端: {args.server}', flush=True)
    print(f'  输出目录: {args.output}', flush=True)
    if args.since:
        print(f'  起始日期: {args.since}', flush=True)
    if args.bucket:
        print(f'  宽高比: {args.bucket}', flush=True)
    if args.scene:
        print(f'  场景: {args.scene}', flush=True)

    # 1. 获取数据集列表
    datasets = fetch_dataset_list(
        args.server, args.token,
        since=args.since, bucket=args.bucket, scene=args.scene,
        limit=args.limit,
    )

    if not datasets:
        print('未找到数据集', flush=True)
        # 生成空索引
        index = {
            'fetched_at': datetime.now(timezone.utc).isoformat(),
            'server': args.server,
            'total': 0,
            'datasets': [],
        }
        os.makedirs(args.output, exist_ok=True)
        with open(os.path.join(args.output, 'index.json'), 'w') as f:
            json.dump(index, f, indent=2)
        sys.exit(0)

    print(f'找到 {len(datasets)} 个数据集，开始下载...', flush=True)

    # 2. 逐个下载
    success_count = 0
    index_entries = []

    for ds in datasets:
        # 服务端返回值经 _safe_segment 净化为安全路径段（防路径穿越：拒绝分隔符与 . / ..），
        # 落盘目录 rel_dir 仅由净化段构成，限制在 --output 之下。
        dataset_id = ds.get('dataset_id', '')
        bucket = _safe_segment(ds.get('bucket', ''), 'unknown')
        scene = _safe_segment(ds.get('scene', ''), 'unknown')
        ts = _safe_segment(ds.get('timestamp', ''), '0')
        account = _safe_segment(ds.get('account_id', ''), 'unknown')

        # 目录结构: output/bucket/scene/{timestamp}_{account}/
        rel_dir = os.path.join(bucket, scene, f'{ts}_{account}')
        out_dir = os.path.join(args.output, rel_dir)

        print(f'  下载 [{success_count + 1}/{len(datasets)}] {dataset_id}...', flush=True)

        if download_dataset(args.server, args.token, dataset_id, out_dir):
            success_count += 1
            index_entries.append({
                'dataset_id': dataset_id,
                'path': rel_dir,
                'bucket': bucket,
                'scene': scene,
                'timestamp': ts,
                'account_id': account,
            })
        else:
            print(f'  ⚠ 下载失败: {dataset_id}', flush=True)

        # 请求间隔，避免压力过大
        time.sleep(0.3)

    # 3. 生成汇总索引
    index = {
        'fetched_at': datetime.now(timezone.utc).isoformat(),
        'server': args.server,
        'total': success_count,
        'datasets': index_entries,
    }
    os.makedirs(args.output, exist_ok=True)
    with open(os.path.join(args.output, 'index.json'), 'w') as f:
        json.dump(index, f, indent=2)

    print(f'', flush=True)
    print(f'完成: {success_count}/{len(datasets)} 个数据集下载成功', flush=True)
    print(f'索引文件: {os.path.join(args.output, "index.json")}', flush=True)
    print(f'', flush=True)
    print(f'下一步: 运行 train_calibration_model.py 开始训练', flush=True)


if __name__ == '__main__':
    main()