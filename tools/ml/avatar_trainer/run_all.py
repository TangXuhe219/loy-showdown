#!/usr/bin/env python3
"""头像嵌入模型训练全流程自动化脚本 — 拉样本 → 训练 → 推送 → 素材删除，一键完成。

相比旧版（2026-08-07 重构）新增自动化能力：
1. 自动登录：--token 或 --username/--password 二选一
   - 提供 --token 直接用（JWT 有效期 15 分钟，过期需重新登录）
   - 提供 --username/--password 自动调用 POST /auth/login 换取 token
   - 提供 --register 时自动注册账号再登录（开发机专用训练账号）
2. 自动版本号：--version 缺省时按日期生成（如 1.0.20260809），无需手动指定
3. 依赖自检：自动探测 Python 解释器（优先 .venv-ml / .venv-tf），
   缺失 torch/onnx/requests/Pillow/onnx2tf 时提示安装命令
   （--install-deps 时自动执行 pip install）
4. TFLite 转换：train_embedding.py 训练后自动转 TFLite
   （subprocess 调 .venv-tf 的 convert_onnx_to_tflite.py，py312）

串联步骤（2026-08-08 统一嵌入管道）：
  1. fetch_samples.py    服务端拉取带标注统一样本（时间窗口）→ index.json
  2. train_embedding.py  ArcFace 嵌入训练 + Gallery 构建 + T1/T2 校准 + ONNX 导出
                         + 转 TFLite（embedding_model.tflite，48×48 灰度 → 128 维）
  3. push_model.py        推送 embedding_model.tflite + label_map + gallery + model_meta
  4. 训练回报             POST /floating/samples/trained → 服务端删除该窗口原始素材

用法（最少参数，自动登录）：
    python tools/ml/avatar_trainer/run_all.py \
        --server https://loyshowdown.com \
        --username avatar_trainer --password 'xxx'

或（提供现成 token）：
    python tools/ml/avatar_trainer/run_all.py \
        --server https://loyshowdown.com --token <JWT> --version 1.0.0

前置：.venv-ml（py311, torch）训练 + .venv-tf（py312, onnx2tf/tensorflow）转换，
      缺失时 --install-deps 自动安装。
"""

import argparse
import json
import os
import subprocess
import sys
import time
from urllib.parse import urljoin

try:
    import requests
except ImportError:
    print('缺少依赖: requests。请执行: pip install requests', flush=True)
    sys.exit(1)

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
ML_DIR = os.path.dirname(SCRIPT_DIR)          # tools/ml
# 2026-08-09 修复：默认数据目录在 tools/ml/training_data/samples/
# （原实现 ML_DIR + '../training_data' 指向不存在的 tools/training_data）
DATA_DEFAULT = os.path.join(ML_DIR, 'training_data/samples/')
VENV_ML = os.path.join(ML_DIR, '.venv-ml/Scripts/python.exe')   # Windows
VENV_ML_UNIX = os.path.join(ML_DIR, '.venv-ml/bin/python')
VENV_TF = os.path.join(ML_DIR, '.venv-tf/Scripts/python.exe')   # Windows
VENV_TF_UNIX = os.path.join(ML_DIR, '.venv-tf/bin/python')


def find_python():
    """自动探测可用的 Python 解释器（优先训练 venv，其次 TF venv，最后系统 python）。"""
    for path in (VENV_ML, VENV_ML_UNIX, VENV_TF, VENV_TF_UNIX):
        if os.path.exists(path):
            return path
    return sys.executable


def ensure_deps(python, install=False):
    """检查训练/转换所需依赖，缺失时提示或自动安装（--install-deps）。

    2026-08-09 修复：训练（py311, torch）与转换（py312, onnx2tf/tensorflow）
    拆分两个 venv。转换依赖在 .venv-tf（py312），训练依赖在 .venv-ml（py311）。
    """
    # 训练依赖（当前解释器 = .venv-ml）
    required = {
        'torch': 'torch>=2.0.0',
        'onnx': 'onnx>=1.14.0',
        'PIL': 'pillow',
        'requests': 'requests',
    }
    missing = []
    for mod, pip in required.items():
        code = subprocess.run([python, '-c', f'import {mod}'],
                              capture_output=True).returncode
        if code != 0:
            missing.append(pip)

    # 转换依赖（.venv-tf 独立检查：onnx2tf + tensorflow）
    tf_python = None
    for p in (VENV_TF, VENV_TF_UNIX):
        if os.path.exists(p):
            tf_python = p
            break
    tf_missing = []
    if tf_python:
        code = subprocess.run([tf_python, '-c', 'import onnx2tf'],
                              capture_output=True).returncode
        if code != 0:
            tf_missing.append('onnx2tf tensorflow')
    else:
        tf_missing.append('onnx2tf tensorflow (.venv-tf 不存在)')

    if not missing and not tf_missing:
        return
    print(f'[INFO] 训练环境缺失: {", ".join(missing) if missing else "无"}')
    print(f'[INFO] 转换环境缺失: {", ".join(tf_missing) if tf_missing else "无"}')
    if install:
        print('[INFO] 自动安装依赖…')
        if missing:
            subprocess.run([python, '-m', 'pip', 'install'] + missing, check=False)
        if tf_missing and tf_python:
            subprocess.run([tf_python, '-m', 'pip', 'install', 'onnx2tf tensorflow'],
                           check=False)
    else:
        print(f'  提示: 执行以下命令安装后重试\n'
              f'    训练: {python} -m pip install {" ".join(missing) if missing else "（无）"}\n'
              f'    转换: {tf_python or ".venv-tf/Scripts/python"} -m pip install onnx2tf tensorflow')
        sys.exit(1)


def api_base(server_url: str) -> str:
    """确定 API 基地址（自动探测 /api 前缀，与 fetch/push 脚本一致）。"""
    if server_url.endswith('/api'):
        return server_url
    probe = requests.get(urljoin(server_url, '/datasets/avatar-templates'),
                         timeout=10)
    if probe.status_code != 404:
        return server_url
    return urljoin(server_url, '/api')


def auto_login(server_url, username, password, register=False):
    """自动登录（或注册后登录）获取 access_token。

    POST /auth/login（或 /auth/register）→ {account, player, access_token,
    refresh_token, expires_in}。
    """
    base = api_base(server_url)
    payload = {'username': username, 'password': password}
    if register:
        # M7 + ADR-027 注册契约：必传 email + email_code + privacy_consent。
        # 先发码；测试服务端（邮件未配置）响应带 dev_code 直接用，
        # 生产邮件服务则提示操作员输入邮箱收到的 6 位验证码。
        print(f'[INFO] 注册开发机训练账号: {username}')
        default_email = f'{username}@train.local'
        entered = input(f'[INPUT] 注册邮箱（回车用默认 {default_email}）: ').strip()
        email = entered or default_email
        code_url = urljoin(base, '/auth/email/send-register-code')
        code_resp = requests.post(code_url, json={'email': email}, timeout=20)
        email_code = (code_resp.json() or {}).get('dev_code') if code_resp.status_code == 200 else None
        if not email_code:
            email_code = input(f'[INPUT] 输入 {email} 收到的 6 位验证码: ').strip()
        payload = {'username': username, 'email': email, 'password': password,
                   'email_code': email_code, 'privacy_consent': True}
        url = urljoin(base, '/auth/register')
    else:
        print(f'[INFO] 登录开发机训练账号: {username}')
        url = urljoin(base, '/auth/login')
    resp = requests.post(url, json=payload, timeout=20)
    if resp.status_code != 200:
        print(f'[ERROR] 登录失败: {resp.status_code} {resp.text}', flush=True)
        sys.exit(1)
    data = resp.json()
    token = data.get('access_token')
    if not token:
        print(f'[ERROR] 响应中无 access_token: {data}', flush=True)
        sys.exit(1)
    print(f'[INFO] 获取 access_token 成功（有效期 {data.get("expires_in", "?")}s）')
    return token


def run(cmd, cwd=None):
    """执行子步骤，失败立即终止。"""
    print(f'\n>>> {" ".join(cmd)}', flush=True)
    result = subprocess.run(cmd, cwd=cwd or SCRIPT_DIR)
    if result.returncode != 0:
        print(f'[ERROR] 步骤失败: {cmd[0]}', flush=True)
        sys.exit(result.returncode)
    return result


def main():
    parser = argparse.ArgumentParser(description='头像嵌入训练全流程（自动化，2026-08-08）')
    parser.add_argument('--server', required=True, help='服务端地址（如 https://loyshowdown.com）')
    parser.add_argument('--token', default=None, help='JWT（提供则跳过登录；缺省用 --username/--password 自动登录）')
    parser.add_argument('--username', default=None, help='开发机训练账号（--token 缺省时必填）')
    parser.add_argument('--password', default=None, help='训练账号密码')
    parser.add_argument('--register', action='store_true', help='账号不存在时自动注册再登录')
    parser.add_argument('--version', default=None, help='模型版本（缺省自动生成，如 1.0.20260807）')
    parser.add_argument('--before', default=None,
                        help='样本时间窗口（毫秒时间戳；拉取 timestamp < before 的样本，'
                             '缺省=当前时间，即拉取全部已存在样本）')
    parser.add_argument('--scene', default='', help='按场景过滤样本（可选）')
    parser.add_argument('--source', default='', help='按来源过滤样本（可选）')
    parser.add_argument('--epochs', type=int, default=60)
    parser.add_argument('--data', default=DATA_DEFAULT, help='训练数据目录')
    parser.add_argument('--install-deps', action='store_true', help='缺失依赖时自动 pip install')
    args = parser.parse_args()

    # 1. 探测解释器 + 依赖自检
    python = find_python()
    print(f'[INFO] 使用 Python 解释器: {python}')
    ensure_deps(python, install=args.install_deps)

    # 2. 登录（提供 token 直接使用，否则自动登录）
    token = args.token
    if not token:
        if not args.username:
            print('[ERROR] 需要 --token 或 --username/--password', flush=True)
            sys.exit(1)
        token = auto_login(args.server, args.username,
                           args.password or '', register=args.register)

    # 3. 自动版本号（缺省: 1.0.<YYYYMMDD>）
    version = args.version
    if not version:
        version = time.strftime('1.0.%Y%m%d')
        print(f'[INFO] 自动生成版本号: {version}')

    # 时间窗口（缺省当前时间戳 → 拉取全部样本）
    before = args.before or str(int(time.time() * 1000))
    print(f'[INFO] 样本时间窗口 before={before}')

    # 4. 拉取统一样本（时间窗口）
    run([python, os.path.join(SCRIPT_DIR, 'fetch_samples.py'),
         '--server', args.server, '--token', token,
         '--before', before,
         '--output', args.data,
         *(('--scene', args.scene) if args.scene else ()),
         *(('--source', args.source) if args.source else ())])

    # 5. 训练嵌入模型（ArcFace）+ 构建 Gallery + T1/T2 校准 + 转 TFLite
    # 注意：必须显式传 --output 与步骤 6 校验的 model_dir 一致——
    # train_embedding.py 的 --output 缺省是相对 cwd 的路径，而子步骤以
    # SCRIPT_DIR 为 cwd 运行，缺省会写到 avatar_trainer/training_data 下，
    # 与 --data（绝对路径）不一致 → 校验误报「缺少模型」（2026-08-08 修复）。
    model_dir = os.path.join(args.data, 'model')
    run([python, os.path.join(SCRIPT_DIR, 'train_embedding.py'),
         '--data', args.data, '--epochs', str(args.epochs),
         '--output', model_dir])

    # 6. 校验产物（嵌入模型 + label_map + gallery + model_meta，客户端推理必需）
    tflite_path = os.path.join(model_dir, 'embedding_model.tflite')
    label_map_path = os.path.join(model_dir, 'label_map.json')
    gallery_path = os.path.join(model_dir, 'gallery.json')
    meta_path = os.path.join(model_dir, 'model_meta.json')
    report_path = os.path.join(model_dir, 'report.json')
    if not os.path.exists(tflite_path) or not os.path.exists(label_map_path):
        print('[ERROR] 缺少 embedding_model.tflite / label_map.json'
              '（onnx2tf 转换失败？）\n'
              '  请确认已安装 onnx2tf tensorflow，或运行 --install-deps 重试',
              flush=True)
        sys.exit(1)

    accuracy = 0.0
    if os.path.exists(report_path):
        with open(report_path, encoding='utf-8') as f:
            accuracy = json.load(f).get('val_retrieval_top1_accuracy', 0.0)

    # 7. 推送模型（TFLite + label_map + gallery + meta）
    push_cmd = [python, os.path.join(SCRIPT_DIR, 'push_model.py'),
                '--server', args.server, '--token', token,
                '--model', tflite_path,
                '--label-map', label_map_path,
                '--version', version,
                '--accuracy', str(accuracy),
                '--description', f'avatar embedding v{version}']
    if os.path.exists(gallery_path):
        push_cmd += ['--gallery', gallery_path]
    if os.path.exists(meta_path):
        push_cmd += ['--meta', meta_path]
    run(push_cmd)

    # 8. 训练回报（时间窗口）：服务端标记 trained + 删除该窗口前原始素材
    trained_payload = json.dumps({'before': int(before)})
    run([python, '-c',
         f"import sys, json, urllib.request;"
         f"base='{api_base(args.server)}';"
         f"req=urllib.request.Request(base+'/floating/samples/trained',"
         f"data='{trained_payload}'.encode(),headers={{'Content-Type':'application/json',"
         f"'Authorization':'Bearer {token}'}},method='POST');"
         f"print(urllib.request.urlopen(req,timeout=30).read().decode())"])

    print(f'\n[INFO] 全流程完成: 拉取样本 → 嵌入训练 → TFLite → 推送 v{version} → 素材删除')
    print(f'[INFO] 验证: GET {api_base(args.server)}/datasets/avatar-model/latest')


if __name__ == '__main__':
    main()
