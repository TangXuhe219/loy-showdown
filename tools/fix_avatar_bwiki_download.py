"""从 Bwiki 下载精灵头像（pak 中无此精灵或无独立头像）。

适用精灵：
  - 苞米仔：pak 3759 head.normal 指向 3012(鸭吉吉图)，无独立头像
  - 叮叮卯：pak 中无此精灵；本地 head 曾被错误覆盖为火红尾(pak_id=3744)
    的 pak 源图（MD5 相同），需从 Bwiki 重新下载正确头像（2026-07-29 修复）

注（2026-08-08 根因修复）：睡铃雪影娃娃已确认 = 雪影娃娃·春日 = pak 3746，
DB game_pet_id 已修正为 3746、icon_url 已置空（其 Bwiki 页面头图整体错位，
第一张是壳栗丝鼠 Head_3566 的图）。头像由 pak 权威源提供，不再走本脚本下载。

流程：
  1. 从 DB pet_forms.icon_url 获取 Bwiki PNG 链接
  2. 下载 PNG
  3. Pillow 转 WebP（quality=85）
  4. 覆盖本地 headicon_{py}.webp（转换后做交叉污染检测，见 _check_cross_pollution）

使用方式：
    python tools/fix_avatar_bwiki_download.py --dry-run    # 预览
    python tools/fix_avatar_bwiki_download.py --execute   # 执行
"""
import argparse
import sqlite3
import sys
import urllib.request
from pathlib import Path

try:
    from PIL import Image
except ImportError:
    print('[ERROR] 需要 Pillow: pip install Pillow', file=sys.stderr)
    sys.exit(1)

PROJ = Path(__file__).resolve().parent.parent
LOCAL_HEAD_DIR = PROJ / 'assets' / 'images' / 'icons' / 'pets' / 'head'
DB_FILE = PROJ / '.dev_data' / 'loy_showdown.sqlite'

# 精灵名 → 本地文件基础名（headicon_xxx）
# 仅保留 DB icon_url 可靠（Bwiki 页面头图与 gid 一致）的精灵；
# 睡铃雪影娃娃已改由 pak 3746 提供权威头像，不再列入。
TARGETS = {
    '苞米仔': 'headicon_baomizai',
    '叮叮卯': 'headicon_dingdingmao',
}

# Bwiki 请求头（防盗链）
HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Referer': 'https://wiki.biligame.com/rocom/',
}


def query_icon_urls() -> dict[str, str]:
    """从 DB 查询精灵的 Bwiki icon_url。"""
    result: dict[str, str] = {}
    if not DB_FILE.exists():
        return result
    conn = sqlite3.connect(str(DB_FILE))
    try:
        for name in TARGETS:
            cur = conn.execute(
                "SELECT icon_url FROM pet_forms WHERE pet_name = ? AND form_type='default' LIMIT 1",
                (name,),
            )
            row = cur.fetchone()
            if row and row[0]:
                result[name] = row[0]
    finally:
        conn.close()
    return result


def download_png(url: str, dest: Path) -> bool:
    """下载 PNG 文件。"""
    try:
        req = urllib.request.Request(url, headers=HEADERS)
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = resp.read()
        dest.write_bytes(data)
        return len(data) > 0
    except Exception as e:
        print(f'    [下载失败] {e}')
        return False


def convert_to_webp(png_path: Path, webp_path: Path, quality: int = 85) -> bool:
    """PNG 转 WebP。"""
    try:
        img = Image.open(png_path)
        if img.mode in ('RGBA', 'LA') or (img.mode == 'P' and 'transparency' in img.info):
            img = img.convert('RGBA')
        else:
            img = img.convert('RGB')
        img.save(webp_path, 'WEBP', quality=quality, method=6)
        return True
    except Exception as e:
        print(f'    [转换失败] {e}')
        return False


# ══════════════════════════════════════════════════════════════
# 交叉污染自检（根治加固 2026-08-08）
# ══════════════════════════════════════════════════════════════
# 背景：睡铃雪影娃娃（game_pet_id=None，走 Bwiki 源）的 DB icon_url 本身错配成
# 壳栗丝鼠的图，导致每次更新都把它写进睡铃雪影娃娃的文件（逐位错位）。
# 加固：下载转换后，若新头像与「其他精灵」的既有头像几乎相同（dHash ≤ 5），
# 说明 Bwiki URL 很可能错配/串图，报警提醒人工复核，不静默覆盖。
def _dhash(img, size: int = 16) -> str:
    """计算 64x64 感知哈希（dHash 位串，用于相似度检测）。"""
    img = img.convert('L').resize((size + 1, size))
    px = list(img.getdata())
    w = size + 1
    bits = []
    for row in range(size):
        for col in range(size):
            left = px[row * w + col]
            right = px[row * w + col + 1]
            bits.append('1' if left > right else '0')
    return ''.join(bits)


def _hamming(a: str, b: str) -> int:
    return sum(1 for x, y in zip(a, b) if x != y)


def _build_existing_head_index(exclude_names: set[str]) -> dict[str, str]:
    """扫描本地已有头像 webp，构建 文件名 -> dHash 索引（排除本次目标文件）。

    用于交叉污染检测：新下载的头像若与任一其他精灵头像几乎相同即报警。
    """
    index: dict[str, str] = {}
    if not LOCAL_HEAD_DIR.exists():
        return index
    for f in LOCAL_HEAD_DIR.glob('headicon_*.webp'):
        if f.name in exclude_names:
            continue
        try:
            index[f.name] = _dhash(Image.open(f))
        except Exception:
            continue
    return index


def _check_cross_pollution(name: str, webp_path: Path, index: dict[str, str]) -> None:
    """比对新头像与既有头像库，发现几乎相同（dHash≤5）即报警。"""
    try:
        new_hash = _dhash(Image.open(webp_path))
    except Exception as e:
        print(f'    [WARN] 新头像读取失败，跳过交叉污染检测: {e}')
        return
    hits = []
    for fname, h in index.items():
        if _hamming(new_hash, h) <= 5:
            hits.append(fname)
    if hits:
        print(f'    [WARN] {name} 新头像与以下既有头像几乎相同（疑似 Bwiki URL 错配/串图），'
              f'请人工复核：{", ".join(hits[:5])}')


def main():
    parser = argparse.ArgumentParser(description='从 Bwiki 下载精灵头像')
    parser.add_argument('--dry-run', action='store_true', help='预览（不下载）')
    parser.add_argument('--execute', action='store_true', help='执行下载')
    args = parser.parse_args()

    print('=' * 80)
    print('Bwiki 头像下载修复')
    print('=' * 80)

    icon_urls = query_icon_urls()
    print(f'\n从 DB 查询到 {len(icon_urls)} 个精灵的 icon_url:')
    for name, url in icon_urls.items():
        print(f'  {name}: {url}')

    if not args.execute and not args.dry_run:
        print('\n请指定 --dry-run 或 --execute')
        return 1

    # 根治加固：预先建立既有头像 dHash 索引（排除本次目标文件），用于交叉污染检测
    exclude_names = {f'{b}.webp' for b in TARGETS.values()}
    existing_index = _build_existing_head_index(exclude_names)
    print(f'\n既有头像索引: {len(existing_index)} 个文件（交叉污染检测用）')

    for name, basename in TARGETS.items():
        url = icon_urls.get(name)
        if not url:
            print(f'\n[跳过] {name}: DB 无 icon_url')
            continue

        webp_path = LOCAL_HEAD_DIR / f'{basename}.webp'
        print(f'\n▼ {name}')
        print(f'  目标: {webp_path.name}')
        print(f'  URL: {url}')

        if args.dry_run:
            print(f'  [预览] 将下载并转换')
            continue

        # 下载 PNG 到临时文件
        png_path = LOCAL_HEAD_DIR / f'{basename}_bwiki_download.png'
        if not download_png(url, png_path):
            continue
        print(f'  下载: {png_path.stat().st_size} bytes')

        # 转 WebP
        if convert_to_webp(png_path, webp_path):
            print(f'  转换: {webp_path.stat().st_size} bytes → {webp_path.name}')
            # 交叉污染检测（根治加固）：新头像与既有头像几乎相同 → 报警
            _check_cross_pollution(name, webp_path, existing_index)
            # 清理临时 PNG
            png_path.unlink()
            print(f'  [成功] {name} 头像已修复')
        else:
            if png_path.exists():
                png_path.unlink()

    print('\n' + '=' * 80)
    return 0


if __name__ == '__main__':
    sys.exit(main())
