#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Loy Showdown Web 构建后处理脚本（ADR-Web-017）。

功能：
1. 读取 APP_BUILD_ID（优先环境变量，其次命令行参数）
2. 写入 build/web/version.json（与 --dart-define 同源，保证一致）
3. 替换 build/web/index.html 中 flutter_bootstrap.js 的 ?v= 占位符为 build_id

用法：
    python tools/inject_web_build_id.py                          # 从环境变量 APP_BUILD_ID 读取
    python tools/inject_web_build_id.py --build-id <id>          # 从命令行参数读取
    python tools/inject_web_build_id.py --dry-run                # 只打印不写入

构建示例：
    flutter build web --release --base-href /app/ --dart-define=APP_BUILD_ID=$(git rev-parse --short HEAD)-$(date +%Y%m%d)
    python tools/inject_web_build_id.py

幂等性：可重复运行，每次覆盖写入最新 build_id。
"""
import argparse
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUILD_WEB = os.path.join(ROOT, 'build', 'web')
VERSION_JSON = os.path.join(BUILD_WEB, 'version.json')
INDEX_HTML = os.path.join(BUILD_WEB, 'index.html')
VERSION_TEMPLATE = os.path.join(ROOT, 'web', 'version.json')


def main() -> int:
    parser = argparse.ArgumentParser(description='注入 Web 构建版本号')
    parser.add_argument('--build-id', help='构建版本号（优先于环境变量）')
    parser.add_argument('--dry-run', action='store_true', help='只打印不写入')
    args = parser.parse_args()

    # 读取 build_id：命令行参数 > 环境变量
    build_id = args.build_id or os.environ.get('APP_BUILD_ID', '')
    if not build_id:
        print('[ERR] 未指定 build_id（请通过 --build-id 参数或 APP_BUILD_ID 环境变量提供）')
        return 1

    if not os.path.isdir(BUILD_WEB):
        print(f'[ERR] 构建产物不存在: {BUILD_WEB}（请先执行 flutter build web）')
        return 1

    # ① 写入 version.json
    if os.path.exists(VERSION_TEMPLATE):
        with open(VERSION_TEMPLATE, 'r', encoding='utf-8') as f:
            template = f.read()
        version_content = template.replace('BUILD_ID_PLACEHOLDER', build_id)
        if args.dry_run:
            print(f'[DRY-RUN] 写入 {VERSION_JSON}: {version_content}')
        else:
            with open(VERSION_JSON, 'w', encoding='utf-8') as f:
                f.write(version_content)
            print(f'[OK] 已写入 {VERSION_JSON}（build_id={build_id}）')
    else:
        # 模板不存在时直接生成
        content = json.dumps({'build_id': build_id}, indent=2, ensure_ascii=False)
        if args.dry_run:
            print(f'[DRY-RUN] 写入 {VERSION_JSON}: {content}')
        else:
            with open(VERSION_JSON, 'w', encoding='utf-8') as f:
                f.write(content)
            print(f'[OK] 已写入 {VERSION_JSON}（build_id={build_id}，无模板）')

    # ② 替换 index.html 中 flutter_bootstrap.js 的 ?v= 占位符
    if os.path.exists(INDEX_HTML):
        with open(INDEX_HTML, 'r', encoding='utf-8') as f:
            html_content = f.read()

        # 替换 flutter_bootstrap.js?v=BUILD_ID_PLACEHOLDER → flutter_bootstrap.js?v=<build_id>
        new_html, n = re.subn(
            r'flutter_bootstrap\.js\?v=BUILD_ID_PLACEHOLDER',
            f'flutter_bootstrap.js?v={build_id}',
            html_content,
        )
        if n == 0:
            # 尝试替换现有的硬编码版本号（兼容已有构建产物）
            new_html, n = re.subn(
                r'flutter_bootstrap\.js\?v=\d+',
                f'flutter_bootstrap.js?v={build_id}',
                html_content,
            )

        if n > 0:
            if args.dry_run:
                print(f'[DRY-RUN] 替换 {INDEX_HTML}: flutter_bootstrap.js?v={build_id}（{n} 处）')
            else:
                with open(INDEX_HTML, 'w', encoding='utf-8') as f:
                    f.write(new_html)
                print(f'[OK] 已替换 {INDEX_HTML} 中 flutter_bootstrap.js?v={build_id}（{n} 处）')
        else:
            print(f'[WARN] {INDEX_HTML} 中未找到 flutter_bootstrap.js?v= 占位符，跳过替换')
    else:
        print(f'[WARN] {INDEX_HTML} 不存在，跳过替换')

    return 0


if __name__ == '__main__':
    sys.exit(main())