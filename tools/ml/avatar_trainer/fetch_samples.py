#!/usr/bin/env python3
"""训练样本拉取脚本 — 从服务端统一样本接口按时间窗口拉取样本供训练。

实际实现效果（实施规范 §10，2026-08-08）：
1. 调用 GET /floating/samples/export?before=<T>&scene=&source= 获取
   timestamp < T 且未训练的样本批列表（需登录 JWT）
2. 对每批下载 screenshot.png + 各槽位裁剪图 slot_N.png（素材下载需登录）
3. 按批组织本地目录 + 生成汇总 index.json（训练脚本据此构建数据集）

时间窗口删除闭环：
- 训练完成后需 POST /floating/samples/trained {before: <T>}
  （由 run_all.py 串联执行），服务端据此删除该窗口前的原始素材。

用法：
    python tools/ml/avatar_trainer/fetch_samples.py \
        --server https://loyshowdown.com \
        --token <JWT> \
        --before <毫秒时间戳> \
        --output ./training_data/samples/ \
        [--scene lineup_selection|battle|lineup_image] \
        [--source auto_calibration|manual_calibration|lineup_image_recognition] \
        [--limit 200]

退出码：
    0 - 成功（含无数据）
    1 - 参数错误 / token 缺失
    3 - 获取列表失败（401 等）
    4 - 网络错误
"""

import argparse
import json
import os
import sys
import time
from urllib.parse import urljoin

try:
    import requests
except ImportError:
    print('缺少依赖: requests。请执行: pip install requests', flush=True)
    sys.exit(1)


def api_base(server_url: str) -> str:
    """确定 API 基地址（自动探测 /api 前缀，与现有脚本一致）。"""
    if server_url.endswith('/api'):
        return server_url
    probe = requests.get(urljoin(server_url, '/floating/samples/stats'),
                         timeout=10)
    if probe.status_code != 404:
        return server_url
    return urljoin(server_url, '/api')


def fetch_batches(server_url, token, before, scene, source, limit, session):
    """拉取样本批列表（带鉴权）。"""
    base = api_base(server_url)
    url = urljoin(base, '/floating/samples/export')
    params = {'before': str(before), 'limit': str(limit)}
    if scene:
        params['scene'] = scene
    if source:
        params['source'] = source
    headers = {'Authorization': f'Bearer {token}'}
    for attempt in range(3):
        try:
            resp = session.get(url, params=params, headers=headers, timeout=30)
            if resp.status_code == 200:
                return resp.json().get('batches', [])
            if resp.status_code == 401:
                print('[ERROR] token 无效或已过期', flush=True)
                sys.exit(3)
            print(f'[WARN] 拉取失败 (尝试 {attempt + 1}/3): '
                  f'{resp.status_code} {resp.text[:200]}', flush=True)
        except requests.RequestException as e:
            print(f'[WARN] 网络错误 (尝试 {attempt + 1}/3): {e}', flush=True)
        if attempt < 2:
            time.sleep(2 * (attempt + 1))
    print('[ERROR] 拉取样本批列表失败（重试耗尽）', flush=True)
    sys.exit(4)


def download_asset(server_url, token, url, dest, session):
    """下载素材文件（screenshot.png / slot_N.png），带鉴权。"""
    full = urljoin(api_base(server_url), url)
    headers = {'Authorization': f'Bearer {token}'}
    for attempt in range(3):
        try:
            resp = session.get(full, headers=headers, timeout=30)
            if resp.status_code == 200:
                with open(dest, 'wb') as f:
                    f.write(resp.content)
                return True
            print(f'[WARN] 下载失败 {url}: {resp.status_code}', flush=True)
        except requests.RequestException as e:
            print(f'[WARN] 下载网络错误 {url}: {e}', flush=True)
        if attempt < 2:
            time.sleep(2 * (attempt + 1))
    return False


def main():
    parser = argparse.ArgumentParser(description='拉取统一样本用于训练')
    parser.add_argument('--server', required=True, help='服务端地址')
    parser.add_argument('--token', required=True, help='JWT（需登录，训练账号）')
    parser.add_argument('--before', required=True,
                        help='时间窗口（毫秒时间戳；拉取 timestamp < before 的批）')
    parser.add_argument('--output', default='./training_data/samples/',
                        help='输出目录（默认 ./training_data/samples/）')
    parser.add_argument('--scene', default='', help='按场景过滤（可选）')
    parser.add_argument('--source', default='', help='按来源过滤（可选）')
    parser.add_argument('--limit', type=int, default=200)
    args = parser.parse_args()

    try:
        before = int(args.before)
    except ValueError:
        print(f'[ERROR] before 必须是毫秒时间戳: {args.before}', flush=True)
        sys.exit(1)
    if before <= 0:
        print('[ERROR] before 必须 > 0', flush=True)
        sys.exit(1)

    os.makedirs(args.output, exist_ok=True)
    session = requests.Session()

    batches = fetch_batches(args.server, args.token, before,
                            args.scene, args.source, args.limit, session)
    print(f'[INFO] 拉取到 {len(batches)} 个样本批（before={before}）', flush=True)

    index = []
    downloaded_batches = 0
    for b in batches:
        batch_id = b.get('batch_id', '')
        if not batch_id:
            continue
        batch_dir = os.path.join(args.output, batch_id)
        os.makedirs(batch_dir, exist_ok=True)

        # 下载整图 + 槽位裁剪图
        ok = download_asset(args.server, args.token,
                            b.get('screenshot_url', ''), 
                            os.path.join(batch_dir, 'screenshot.png'), session)
        if not ok:
            print(f'[WARN] 跳过批 {batch_id}: 整图下载失败', flush=True)
            continue
        slots = []
        for url in b.get('sample_urls', []):
            # 形如 /floating/samples/{batch}/image?file=slot_3.png
            file_name = url.split('file=')[-1]
            if download_asset(args.server, args.token, url,
                              os.path.join(batch_dir, file_name), session):
                slots.append(file_name)
        downloaded_batches += 1
        index.append({
            'batch_id': batch_id,
            'scene': b.get('scene', ''),
            'bucket': b.get('bucket', ''),
            'timestamp': b.get('timestamp', 0),
            'source': b.get('source', ''),
            'sample_count': b.get('sample_count', 0),
            'dir': batch_id,
            'screenshot': 'screenshot.png',
            'slots': slots,
            # 每槽位标签（服务端 export 附带：slot / pet_name / form）
            'samples': b.get('samples', []),
        })

    with open(os.path.join(args.output, 'index.json'), 'w', encoding='utf-8') as f:
        json.dump({'before': before, 'batches': index}, f, ensure_ascii=False, indent=1)

    print(f'[INFO] 下载完成: {downloaded_batches}/{len(batches)} 批，'
          f'共 {sum(len(x["slots"]) for x in index)} 个槽位样本', flush=True)
    print(f'[INFO] 索引: {os.path.join(args.output, "index.json")}', flush=True)
    print(f'[INFO] 提示: 训练完成后在 run_all 中 POST /floating/samples/trained '
          f'{{before: {before}}} 删除服务端原始素材', flush=True)


if __name__ == '__main__':
    main()
