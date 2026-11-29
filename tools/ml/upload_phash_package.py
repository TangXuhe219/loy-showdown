"""
pHash 特征包上传脚本

功能：开发机训练优化 pHash 后，将 3 个 pHash JSON 文件上传到服务器，
      供客户端热更新 pHash 特征库。

实际实现效果：
1. 读取本地 sprite_phash.json / bloodline_phash.json / skill_icon_phash.json
2. 构造 multipart/form-data 请求体：
   - metadata 字段：JSON 字符串 {"version": "...", "description": "..."}
   - sprite_phash 字段：sprite_phash.json 文件内容
   - bloodline_phash 字段：bloodline_phash.json 文件内容
   - skill_icon_phash 字段：skill_icon_phash.json 文件内容
3. POST 到 {server}/admin/phash/upload，携带 Authorization: Bearer {admin_token}
4. 验证响应：检查 status_code == 200，解析 JSON 中的 version 和 created_at
5. 网络错误重试 3 次（指数退避 2s/4s/8s），409 冲突（版本已存在）直接退出

用法：
    python tools/ml/upload_phash_package.py \\
        --server https://loyshowdown.com \\
        --admin-token <ADMIN_JWT> \\
        --version 2026.07.29.1 \\
        --description "修正喵喵立绘 pHash" \\
        --sprite-phash assets/seed_data/sprite_phash.json \\
        --bloodline-phash assets/seed_data/bloodline_phash.json \\
        --skill-icon-phash assets/seed_data/skill_icon_phash.json

关联文档：
    - temp_references/docs/（pHash 特征库管理规范）
    - 服务端 /admin/phash/upload 端点（admin_routes.dart 中 _handlePhashUpload）

退出码：
    0 - 上传成功
    1 - 参数错误或文件缺失
    2 - admin-token 缺失
    3 - HTTP 409 版本冲突
    4 - HTTP 其他错误（服务端返回非 200 且非 409）
    5 - 网络错误（连接失败 / 超时，重试耗尽）
    6 - 响应解析错误

分层：Python 工具层，依赖 requests 库 + 标准库。
"""

import argparse
import json
import sys
import time
from pathlib import Path

try:
    import requests
except ImportError:
    print('请安装依赖: pip install requests', file=sys.stderr)
    sys.exit(1)


# ── 常量配置 ──────────────────────────────────────────────────

# 服务端上传端点路径（2026-09-08 对齐 Rust battle-server /phash/upload；
# 旧 /admin/phash/upload 为已删除的 Dart 服务端路径）
PHASH_UPLOAD_PATH = '/phash/upload'

# 网络重试次数（不含首次请求）
MAX_RETRIES = 3

# 指数退避基础延迟（秒），第 n 次重试等待 base * 2^n
RETRY_BASE_DELAY = 2  # 2s / 4s / 8s

# HTTP 请求超时（秒），分为连接超时和读取超时
REQUEST_TIMEOUT = (10, 60)  # (connect, read)

# multipart 字段名（与服务端 _handlePhashUpload 中 fields['xxx'] 对齐）
FIELD_METADATA = 'metadata'
FIELD_SPRITE_PHASH = 'sprite_phash'
FIELD_BLOODLINE_PHASH = 'bloodline_phash'
FIELD_SKILL_ICON_PHASH = 'skill_icon_phash'


def load_json_file(path: Path, field_name: str) -> str:
    """加载 JSON 文件并返回字符串内容（用于 multipart 字段值）。

    Args:
        path: 文件路径
        field_name: 字段名（用于错误提示）

    Returns:
        JSON 文件内容字符串

    Raises:
        SystemExit: 文件不存在或读取失败
    """
    if not path.is_file():
        print(f'[ERROR] {field_name} 文件不存在: {path}', file=sys.stderr)
        sys.exit(1)
    try:
        return path.read_text(encoding='utf-8')
    except (OSError, UnicodeDecodeError) as e:
        print(f'[ERROR] 读取 {field_name} 文件失败: {e}', file=sys.stderr)
        sys.exit(1)


def upload_phash_package(
    server: str,
    admin_token: str,
    version: str,
    description: str,
    sprite_phash_content: str,
    bloodline_phash_content: str,
    skill_icon_phash_content: str,
) -> dict:
    """上传 pHash 特征包到服务端 /admin/phash/upload。

    使用 multipart/form-data 构造请求体，包含 metadata（JSON 字符串）
    和 3 个 pHash JSON 文件内容。

    网络错误重试 MAX_RETRIES 次（指数退避 2s/4s/8s）。
    HTTP 409（版本冲突）直接退出，不重试。

    Args:
        server: 服务端基地址（不含尾部斜杠）
        admin_token: 管理员 JWT token
        version: 版本号（如 "2026.07.29.1"）
        description: 版本描述
        sprite_phash_content: sprite_phash.json 文件内容
        bloodline_phash_content: bloodline_phash.json 文件内容
        skill_icon_phash_content: skill_icon_phash.json 文件内容

    Returns:
        服务端响应 JSON 字典

    Raises:
        SystemExit: 上传失败时以对应退出码退出
    """
    url = f'{server}{PHASH_UPLOAD_PATH}'

    # 构造 metadata JSON 字符串
    metadata = json.dumps(
        {'version': version, 'description': description},
        ensure_ascii=False,
    )

    # 构造 multipart 字段
    # requests 的 files 参数自动处理 multipart/form-data 编码
    files = {
        FIELD_METADATA: (None, metadata, 'application/json'),
        FIELD_SPRITE_PHASH: (
            'sprite_phash.json',
            sprite_phash_content,
            'application/json',
        ),
        FIELD_BLOODLINE_PHASH: (
            'bloodline_phash.json',
            bloodline_phash_content,
            'application/json',
        ),
        FIELD_SKILL_ICON_PHASH: (
            'skill_icon_phash.json',
            skill_icon_phash_content,
            'application/json',
        ),
    }

    headers = {
        'Authorization': f'Bearer {admin_token}',
    }

    print(f'[INFO] 开始上传 pHash 特征包到 {url}')
    print(f'[INFO] 版本号: {version}')
    print(f'[INFO] 描述: {description}')
    print(f'[INFO] sprite_phash 大小: {len(sprite_phash_content):,} 字节')
    print(f'[INFO] bloodline_phash 大小: {len(bloodline_phash_content):,} 字节')
    print(f'[INFO] skill_icon_phash 大小: {len(skill_icon_phash_content):,} 字节')

    for attempt in range(1, MAX_RETRIES + 2):  # 1 + MAX_RETRIES 次尝试
        try:
            print(f'[INFO] 上传中... (尝试 {attempt}/{MAX_RETRIES + 1})')
            response = requests.post(
                url,
                files=files,
                headers=headers,
                timeout=REQUEST_TIMEOUT,
            )

            # 409 冲突：版本已存在，直接退出（不重试）。
            # 2026-09-08 起服务端（ADR-013 S1-4）版本重复返回 409（此前静默覆盖）。
            if response.status_code == 409:
                print(f'[ERROR] HTTP 409: 版本冲突，版本号 "{version}" 已存在',
                      file=sys.stderr)
                try:
                    error_detail = response.json()
                    print(f'[ERROR] 服务端响应: {json.dumps(error_detail, ensure_ascii=False)}',
                          file=sys.stderr)
                except (json.JSONDecodeError, ValueError):
                    print(f'[ERROR] 服务端响应: {response.text}', file=sys.stderr)
                sys.exit(3)

            # 200/201 成功（2026-09-08 起 Rust 服务端上传返回 201 CREATED，staging 不自动激活）
            if response.status_code not in (200, 201):
                print(f'[ERROR] HTTP {response.status_code}: 服务端返回错误',
                      file=sys.stderr)
                try:
                    error_detail = response.json()
                    print(f'[ERROR] 服务端响应: {json.dumps(error_detail, ensure_ascii=False)}',
                          file=sys.stderr)
                except (json.JSONDecodeError, ValueError):
                    print(f'[ERROR] 服务端响应: {response.text}', file=sys.stderr)
                # 4xx 客户端错误不重试（除 408/429 外）
                if 400 <= response.status_code < 500 and response.status_code not in (408, 429):
                    sys.exit(4)
                # 5xx / 408 / 429 重试
                if attempt <= MAX_RETRIES:
                    delay = RETRY_BASE_DELAY * (2 ** (attempt - 1))
                    print(f'[WARN] 将在 {delay}s 后重试...', file=sys.stderr)
                    time.sleep(delay)
                    continue
                else:
                    sys.exit(4)

            # 200/201 成功：解析响应
            print(f'[INFO] 服务端返回 {response.status_code}，正在解析响应...')
            try:
                result = response.json()
            except (json.JSONDecodeError, ValueError) as e:
                print(f'[ERROR] 服务端响应不是合法 JSON: {e}', file=sys.stderr)
                print(f'[ERROR] 响应体: {response.text[:500]}', file=sys.stderr)
                sys.exit(6)

            # 验证响应中包含 version 和 created_at
            resp_version = result.get('version', '')
            resp_created_at = result.get('created_at', '')
            if not resp_version:
                print('[WARN] 响应中缺少 version 字段', file=sys.stderr)
            if not resp_created_at:
                print('[WARN] 响应中缺少 created_at 字段', file=sys.stderr)

            print(f'[INFO] 上传完成！（staging，未激活——ADR-013 S1-4）')
            print(f'[INFO] 服务端版本号: {resp_version}')
            print(f'[INFO] 创建时间: {resp_created_at}')
            print(f'[INFO] 放行下发: PUT {server}/phash/activate {{"version":"{resp_version}"}}（仅 admin）')
            return result

        except requests.exceptions.ConnectionError as e:
            print(f'[ERROR] 网络连接失败: {e}', file=sys.stderr)
        except requests.exceptions.Timeout as e:
            print(f'[ERROR] 请求超时: {e}', file=sys.stderr)
        except requests.exceptions.RequestException as e:
            print(f'[ERROR] 请求异常: {e}', file=sys.stderr)

        # 网络错误重试
        if attempt <= MAX_RETRIES:
            delay = RETRY_BASE_DELAY * (2 ** (attempt - 1))
            print(f'[WARN] 网络错误，将在 {delay}s 后重试 ({attempt}/{MAX_RETRIES})',
                  file=sys.stderr)
            time.sleep(delay)
        else:
            print(f'[ERROR] 重试 {MAX_RETRIES} 次后仍失败，放弃上传', file=sys.stderr)
            sys.exit(5)

    # 不应到达此处
    sys.exit(5)


def main() -> int:
    parser = argparse.ArgumentParser(
        description='将 3 个 pHash JSON 文件上传到服务端 /admin/phash/upload',
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
示例：
  python tools/ml/upload_phash_package.py \\
    --server https://loyshowdown.com \\
    --admin-token <ADMIN_JWT> \\
    --version 2026.07.29.1 \\
    --description "修正喵喵立绘 pHash" \\
    --sprite-phash assets/seed_data/sprite_phash.json \\
    --bloodline-phash assets/seed_data/bloodline_phash.json \\
    --skill-icon-phash assets/seed_data/skill_icon_phash.json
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
        '--version',
        required=True,
        help='版本号（如 2026.07.29.1，同一版本号不可重复上传）',
    )
    parser.add_argument(
        '--description',
        default='',
        help='版本描述（如 "修正喵喵立绘 pHash"）',
    )
    parser.add_argument(
        '--sprite-phash',
        required=True,
        help='sprite_phash.json 文件路径',
    )
    parser.add_argument(
        '--bloodline-phash',
        required=True,
        help='bloodline_phash.json 文件路径',
    )
    parser.add_argument(
        '--skill-icon-phash',
        required=True,
        help='skill_icon_phash.json 文件路径',
    )
    args = parser.parse_args()

    # 1. 校验 admin-token
    if not args.admin_token:
        print('[ERROR] admin-token 缺失，请通过 --admin-token 提供', file=sys.stderr)
        return 2

    # 2. 校验版本号非空
    if not args.version:
        print('[ERROR] version 不能为空', file=sys.stderr)
        return 1

    # 3. 读取 pHash JSON 文件
    sprite_phash_path = Path(args.sprite_phash)
    bloodline_phash_path = Path(args.bloodline_phash)
    skill_icon_phash_path = Path(args.skill_icon_phash)

    print('=' * 60)
    print('upload_phash_package.py — pHash 特征包上传')
    print('=' * 60)
    print(f'服务端地址:    {args.server}')
    print(f'版本号:        {args.version}')
    print(f'描述:          {args.description or "(无)"}')
    print()

    sprite_phash_content = load_json_file(sprite_phash_path, 'sprite_phash')
    bloodline_phash_content = load_json_file(bloodline_phash_path, 'bloodline_phash')
    skill_icon_phash_content = load_json_file(skill_icon_phash_path, 'skill_icon_phash')

    # 4. 上传到服务端
    response = upload_phash_package(
        server=args.server,
        admin_token=args.admin_token,
        version=args.version,
        description=args.description,
        sprite_phash_content=sprite_phash_content,
        bloodline_phash_content=bloodline_phash_content,
        skill_icon_phash_content=skill_icon_phash_content,
    )

    # 5. 输出完整响应
    print()
    print('=' * 60)
    print('上传成功！服务端响应：')
    print('=' * 60)
    print(json.dumps(response, ensure_ascii=False, indent=2))

    return 0


if __name__ == '__main__':
    sys.exit(main())
