"""
头像分类模型推送脚本 — 上传训练好的模型到服务端（供客户端检查/下载）。

数据目标：POST /datasets/avatar-model/upload（需登录 JWT）。
推送内容：model.tflite（客户端 tflite_flutter 加载）+ label_map.json（类别映射）。

用法：
    python tools/ml/avatar_trainer/push_model.py \
        --server https://loyshowdown.com \
        --token <JWT> \
        --model ./training_data/avatar_templates/model/model.tflite \
        --label-map ./training_data/avatar_templates/model/label_map.json \
        --version 1.0.0 \
        --accuracy 0.92 \
        --description "全局模板 CNN 分类器 v1"

推送成功后可用 GET /datasets/avatar-model/latest 验证。
"""

import argparse
import json
import sys
from urllib.parse import urljoin

try:
    import requests
except ImportError:
    print('缺少依赖: requests。请执行: pip install requests', flush=True)
    sys.exit(1)


def api_base(server_url: str) -> str:
    """确定 API 基地址（自动探测 /api 前缀）。"""
    if server_url.endswith('/api'):
        return server_url
    probe = requests.get(urljoin(server_url, '/datasets/avatar-templates'), timeout=10)
    if probe.status_code != 404:
        return server_url
    return urljoin(server_url, '/api')


def main():
    parser = argparse.ArgumentParser(description='推送头像嵌入/分类模型')
    parser.add_argument('--server', required=True, help='服务端地址')
    parser.add_argument('--token', required=True, help='JWT（需登录）')
    parser.add_argument('--model', required=True, help='模型文件路径（TFLite）')
    parser.add_argument('--label-map', required=True, help='label_map.json 路径')
    parser.add_argument('--version', required=True, help='模型版本（如 1.0.0）')
    parser.add_argument('--accuracy', type=float, default=0.0, help='验证准确率（0-1）')
    parser.add_argument('--description', default='', help='训练说明')
    parser.add_argument('--gallery', default='', help='参考集 gallery.json 路径（嵌入模型可选）')
    parser.add_argument('--meta', default='', help='模型元数据 model_meta.json 路径（T1/T2，可选）')
    args = parser.parse_args()

    base = api_base(args.server)
    url = urljoin(base, '/datasets/avatar-model/upload')
    with open(args.model, 'rb') as f:
        model_file = f.read()
    with open(args.label_map, 'r', encoding='utf-8') as f:
        label_map_text = f.read()

    files = {'model': ('avatar_classifier.tflite', model_file,
                       'application/octet-stream')}
    if args.gallery:
        with open(args.gallery, 'r', encoding='utf-8') as f:
            files['gallery'] = ('gallery.json', f.read(), 'application/json')
    if args.meta:
        with open(args.meta, 'r', encoding='utf-8') as f:
            files['meta'] = ('model_meta.json', f.read(), 'application/json')

    resp = requests.post(
        url,
        headers={'Authorization': f'Bearer {args.token}'},
        files=files,
        data={
            'version': args.version,
            'accuracy': str(args.accuracy),
            'description': args.description,
            'label_map': label_map_text,
        },
        timeout=120,
    )
    if resp.status_code != 200:
        print(f'[ERROR] 推送失败: {resp.status_code} {resp.text}', flush=True)
        sys.exit(1)
    print(f'[INFO] 推送成功: {json.dumps(resp.json(), ensure_ascii=False)}')


if __name__ == '__main__':
    main()
