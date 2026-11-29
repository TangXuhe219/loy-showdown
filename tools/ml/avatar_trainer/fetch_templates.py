"""
头像模板拉取脚本 — 从服务端拉取全局同源头像模板用于训练分类模型。

数据来源：GET /datasets/avatar-templates?aspect=<bucket>（匿名）+ 逐条下载 PNG。

用法：
    python tools/ml/avatar_trainer/fetch_templates.py \
        --server https://loyshowdown.com \
        --aspect 2_23 \
        --output ./training_data/avatar_templates/

输出目录结构：
    training_data/avatar_templates/
    ├── index.json              # 汇总索引 [{pet_name, form, aspect_bucket, region_id, file}]
    └── images/2_23/乌拉塔_极夜的样子.png  # 模板图片（镜像翻转副本一并生成 *_flip.png）

退出码：0 成功；1 参数错误；3 列表拉取失败。
"""

import argparse
import json
import os
import sys
from urllib.parse import urljoin

try:
    import requests
except ImportError:
    print('缺少依赖: requests。请执行: pip install requests', flush=True)
    sys.exit(1)


def api_base(server_url: str) -> str:
    """确定 API 基地址（自动探测 /api 前缀，与 fetch_calibration_datasets.py 一致）。"""
    if server_url.endswith('/api'):
        return server_url
    probe = requests.get(urljoin(server_url, '/datasets/avatar-templates'), timeout=10)
    if probe.status_code != 404:
        return server_url
    return urljoin(server_url, '/api')


def main():
    parser = argparse.ArgumentParser(description='拉取全局头像模板')
    parser.add_argument('--server', required=True, help='服务端地址（如 https://loyshowdown.com）')
    parser.add_argument('--aspect', default=None, help='宽高比档位过滤（如 2_23）')
    parser.add_argument('--output', default='./training_data/avatar_templates/', help='输出目录')
    parser.add_argument('--with-flip', action='store_true',
                        help='同时生成水平翻转副本（模拟对手侧镜像，扩充样本）')
    args = parser.parse_args()

    base = api_base(args.server)
    url = urljoin(base, '/datasets/avatar-templates')
    if args.aspect:
        url = f'{url}?aspect={args.aspect}'

    print(f'[INFO] 拉取模板列表: {url}')
    resp = requests.get(url, timeout=20)
    if resp.status_code != 200:
        print(f'[ERROR] 列表拉取失败: {resp.status_code} {resp.text}', flush=True)
        sys.exit(3)
    templates = resp.json().get('templates', [])
    print(f'[INFO] 共 {len(templates)} 条模板')

    images_dir = os.path.join(args.output, 'images')
    os.makedirs(images_dir, exist_ok=True)

    index = []
    for t in templates:
        pet = t.get('pet_name', '')
        form = t.get('form', '')
        template_id = t.get('template_id', '')
        image_url = t.get('image_url', '')
        if not pet or not image_url:
            continue

        safe_name = f"{pet}_{form if form else 'default'}".replace('/', '_')
        file_name = f"{safe_name}.png"
        file_path = os.path.join(images_dir, file_name)

        try:
            img_resp = requests.get(urljoin(base, image_url), timeout=20)
            if img_resp.status_code != 200:
                print(f'[WARN] 下载失败 {template_id}: {img_resp.status_code}')
                continue
            with open(file_path, 'wb') as f:
                f.write(img_resp.content)
        except Exception as e:
            print(f'[WARN] 下载异常 {template_id}: {e}')
            continue

        entry = {
            'pet_name': pet,
            'form': form,
            'aspect_bucket': t.get('aspect_bucket', args.aspect or ''),
            'region_id': t.get('region_id', ''),
            'file': os.path.join('images', file_name),
        }
        index.append(entry)

        # 镜像翻转副本（模拟对手侧渲染，扩充训练样本）
        if args.with_flip:
            try:
                from PIL import Image as PILImage
                with PILImage.open(file_path) as im:
                    im.transpose(PILImage.FLIP_LEFT_RIGHT).save(
                        file_path.replace('.png', '_flip.png'))
                index.append({**entry, 'file': file_path.replace('.png', '_flip.png'),
                              'flipped': True})
            except Exception as e:
                print(f'[WARN] 翻转失败 {file_name}: {e}')

    with open(os.path.join(args.output, 'index.json'), 'w', encoding='utf-8') as f:
        json.dump(index, f, ensure_ascii=False, indent=1)

    print(f'[INFO] 已保存 {len(index)} 条模板索引 → {args.output}/index.json')


if __name__ == '__main__':
    main()
