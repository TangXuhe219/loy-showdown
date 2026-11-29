"""
技能图标 pHash 特征库生成脚本

从 SQLite 数据库 skills 表读取技能信息，为每个技能图标计算 pHash，输出 JSON 特征库。

pHash 算法与 tools/generate_sprite_phash.py 完全一致（直接复用 calculate_phash 实现）：
  PIL BICUBIC resize 32×32（保持彩色）→ 灰度 → 2D DCT → 8×8 低频
  → 排除 DC 分量求均值 → 二值化 → 64bit → 16 位十六进制

图标文件解析优先级（兼容历史数据，逐级回退）：
  1. icon_path 列（v38 规范字段，存储文件名如 JN_xxx.png）
  2. icon_local_path 列（bwiki 抓取脚本回填，含相对路径如 assets/icons/skills/JN_xxx.png）
  3. 由技能名拼音推导 JN_{pinyin(name)}.png（技能图标命名约定兜底）

数据库路径解析（兼容种子 DB 未生成场景）：
  优先 assets/seed_data/loy_showdown.db（用户指定路径）；
  若该文件不存在 / 为 0 字节 / 无 skills 表数据，回退到权威开发库 .dev_data/loy_showdown.sqlite
  （Drift _openConnection 的种子源，见 lib/data/database.dart）。

输入：
  - skills 表：skill_uid（16 位十六进制）/ name / icon_path / icon_local_path
  - assets/icons/skills/JN_*.png（553 个 PNG，128×128）

输出：
  - assets/seed_data/skill_icon_phash.json
  格式：{"version":1,"generated_at":"...","total_icons":N,"icons":[
          {"skill_uid":"...","skill_name":"...","file":"JN_xxx.png","phash":"..."}]}

用法：
  python tools/generate_skill_icon_phash.py
"""

import json
import math
import os
import sqlite3
import sys
from datetime import date

from PIL import Image

# ── 路径配置 ──
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
ICON_DIR = os.path.join(PROJECT_ROOT, 'assets', 'icons', 'skills')
OUTPUT_JSON = os.path.join(PROJECT_ROOT, 'assets', 'seed_data', 'skill_icon_phash.json')

# 候选数据库（按优先级）：
#   1. 用户指定路径 assets/seed_data/loy_showdown.db（运行时种子 DB，可能尚未生成）
#   2. 权威开发库 .dev_data/loy_showdown.sqlite（Drift 种子源，bwiki 工具链实际写入的库）
SEED_DB_CANDIDATES = [
    os.path.join(PROJECT_ROOT, 'assets', 'seed_data', 'loy_showdown.db'),
    # 2026-11-20：seed_rust 优先于 dev 库——运行时真源（Android 内置种子），685 技含 S5
    # （筑梦 7160430 / 蛋壳 7021290 等）；dev 库 613 技停在 S4，索引缺 S5 图标。
    os.path.join(PROJECT_ROOT, 'assets', 'seed_data', 'seed_rust.db'),
    os.path.join(PROJECT_ROOT, '.dev_data', 'loy_showdown.sqlite'),
]


def resolve_db_path():
    """选择可用数据库：优先用户指定路径，空/缺表时回退到权威开发库种子源。

    判定条件：文件存在 + 大小>0 + skills 表行数>0。
    返回可用路径，均不可用返回 None。
    """
    for path in SEED_DB_CANDIDATES:
        if not os.path.exists(path):
            continue
        if os.path.getsize(path) == 0:
            continue
        try:
            conn = sqlite3.connect(path)
            cur = conn.cursor()
            cur.execute('SELECT COUNT(*) FROM skills')
            count = cur.fetchone()[0]
            conn.close()
            if count > 0:
                return path
        except sqlite3.Error:
            continue
    return None


def normalize_pinyin(text):
    """中文 -> 不带声调拼音（小写），用于技能图标命名推导。

    与 tools/bwiki_common.py 的 normalize_pinyin 保持一致（技能图标命名约定
    JN_{拼音}.png 由 bwiki 抓取脚本统一生成）。内联实现以避免引入
    bwiki_common 顶层的 requests / beautifulsoup4 依赖（本脚本仅需 PIL + pypinyin）。
    """
    if not text:
        return ''
    try:
        from pypinyin import lazy_pinyin, Style
        return ''.join(lazy_pinyin(text, style=Style.NORMAL)).lower()
    except ImportError:
        # pypinyin 未安装时降级：仅移除非法字符，无法正确处理中文
        import re
        cleaned = re.sub(r'[<>:"/\\|?*\s]', '', text)
        return cleaned.lower()


def calculate_phash(img, hash_size=8):
    """计算图片的感知哈希（pHash）。

    与 tools/generate_sprite_phash.py 的 calculate_phash 完全一致：
      1. PIL BICUBIC resize 32×32（保持彩色，与 Dart image 包 cubic 对齐）
      2. convert('L') 灰度（0.299R+0.587G+0.114B，与 Dart grayscale 一致）
      3. 2D DCT（先行 DCT 再列 DCT）
      4. 取左上角 8×8 低频块
      5. 排除 DC 分量（low_freq[0]）求均值
      6. 二值化（>avg=1, <=avg=0），DC 位固定 0
      7. 64bit -> 16 位十六进制字符串

    顺序注意（IMP-04）：先缩放再灰度，与 Dart phash_matcher.dart 一致。
    """
    # 1. 缩放到 32×32（BICUBIC，保持彩色）
    img_resized = img.resize((32, 32), Image.BICUBIC)
    # 2. 灰度
    img_small = img_resized.convert('L')

    # 3. 获取像素值，构造 32×32 矩阵
    pixels = list(img_small.getdata())
    matrix = []
    for i in range(32):
        row = []
        for j in range(32):
            row.append(pixels[i * 32 + j])
        matrix.append(row)

    # 4. 2D DCT
    def dct_1d(signal):
        N = len(signal)
        result = [0.0] * N
        for k in range(N):
            total = 0.0
            for n in range(N):
                total += signal[n] * math.cos(math.pi * (2 * n + 1) * k / (2 * N))
            result[k] = total * math.sqrt(2.0 / N)
            if k == 0:
                result[k] *= math.sqrt(0.5)
        return result

    # 行 DCT
    dct_rows = [dct_1d(matrix[i]) for i in range(32)]

    # 列 DCT
    dct_cols = []
    for j in range(32):
        col = [dct_rows[i][j] for i in range(32)]
        dct_cols.append(dct_1d(col))

    # 重组为 32×32 DCT 矩阵
    dct_matrix = []
    for i in range(32):
        row = [dct_cols[j][i] for j in range(32)]
        dct_matrix.append(row)

    # 5. 取左上角 8×8
    low_freq = []
    for i in range(8):
        for j in range(8):
            low_freq.append(dct_matrix[i][j])

    # 6. 计算平均值（排除 DC 分量 low_freq[0]）
    avg = sum(low_freq[1:]) / (len(low_freq) - 1)

    # 7. 二值化（DC 位固定 0）
    bits = []
    for i, val in enumerate(low_freq):
        if i == 0:
            bits.append(0)
        else:
            bits.append(1 if val > avg else 0)

    # 8. 转为十六进制字符串（每 4bit 一个 hex 字符，共 16 位）
    hash_str = ''
    for i in range(0, 64, 4):
        nibble = bits[i] * 8 + bits[i + 1] * 4 + bits[i + 2] * 2 + bits[i + 3]
        hash_str += format(nibble, 'x')

    return hash_str


def resolve_icon_file(icon_path, icon_local_path, name, icon_files):
    """解析技能图标文件名（basename），逐级回退。

    优先级：
      1. icon_path 列（basename 后在图标集合中查找）
      2. icon_local_path 列（basename 后查找）
      3. 拼音推导 JN_{pinyin(name)}.png

    icon_path / icon_local_path 可能含路径前缀（如 assets/icons/skills/JN_xxx.png），
    统一只取 basename。

    返回 basename 或 None（无法解析）。
    """
    # 1. icon_path 列
    if icon_path and icon_path.strip():
        fname = os.path.basename(icon_path.strip())
        if fname in icon_files:
            return fname
    # 2. icon_local_path 列
    if icon_local_path and icon_local_path.strip():
        fname = os.path.basename(icon_local_path.strip())
        if fname in icon_files:
            return fname
    # 3. 拼音推导（技能图标命名约定 JN_{拼音}.png）
    if name:
        fname = 'JN_' + normalize_pinyin(name) + '.png'
        if fname in icon_files:
            return fname
    return None


def main():
    # ── 加载图标文件集合 ──
    if not os.path.isdir(ICON_DIR):
        print(f'[ERROR] 图标目录不存在: {ICON_DIR}')
        sys.exit(1)
    icon_files = {f for f in os.listdir(ICON_DIR)
                  if f.startswith('JN_') and f.lower().endswith('.png')}
    print(f'[INFO] 图标目录: {ICON_DIR}')
    print(f'[INFO] 图标文件数: {len(icon_files)}')

    # ── 解析数据库 ──
    db_path = resolve_db_path()
    if not db_path:
        print(f'[ERROR] 未找到可用数据库（尝试过: {SEED_DB_CANDIDATES}）')
        print('[ERROR] 提示：assets/seed_data/loy_showdown.db 为空时，'
              '脚本自动回退到权威开发库 .dev_data/loy_showdown.sqlite（Drift 种子源）')
        sys.exit(1)
    print(f'[INFO] 数据库: {db_path}')

    conn = sqlite3.connect(db_path)
    cur = conn.cursor()

    # 确认列存在性（不同 DB 版本列可能不同）
    cur.execute('PRAGMA table_info(skills)')
    col_names = {row[1] for row in cur.fetchall()}
    required = {'skill_uid', 'name'}
    missing_required = required - col_names
    if missing_required:
        print(f'[ERROR] skills 表缺少必需列: {missing_required}')
        sys.exit(1)
    has_icon_path = 'icon_path' in col_names
    has_icon_local = 'icon_local_path' in col_names

    # 动态构造 SELECT（仅查询存在的列）
    select_cols = ['skill_uid', 'name']
    if has_icon_path:
        select_cols.append('icon_path')
    if has_icon_local:
        select_cols.append('icon_local_path')
    # ORDER BY name, skill_uid 保证输出稳定可复现
    sql = f"SELECT {', '.join(select_cols)} FROM skills ORDER BY name, skill_uid"
    cur.execute(sql)
    rows = cur.fetchall()
    conn.close()
    print(f'[INFO] DB skills 行数: {len(rows)}')
    print(f'[INFO] 列存在性: icon_path={has_icon_path}, '
          f'icon_local_path={has_icon_local}')

    # ── 逐个计算 pHash ──
    icons = []
    success = 0
    skipped_no_icon = 0     # 无图标映射（icon_path / icon_local_path / 拼音均无法解析）
    skipped_missing = 0     # 解析出的文件名在磁盘上不存在
    skipped_error = 0       # 图片处理异常
    seen_files = set()      # 已生成 pHash 的唯一文件
    warn_no_icon_samples = []

    for idx, row in enumerate(rows):
        values = dict(zip(select_cols, row))
        uid = values.get('skill_uid')
        name = values.get('name') or ''
        icon_path = values.get('icon_path')
        icon_local_path = values.get('icon_local_path')

        # 解析图标文件名
        fname = resolve_icon_file(icon_path, icon_local_path, name, icon_files)
        if not fname:
            skipped_no_icon += 1
            if len(warn_no_icon_samples) < 20:
                warn_no_icon_samples.append((uid, name))
            continue

        fpath = os.path.join(ICON_DIR, fname)
        # 文件存在性校验（resolve_icon_file 已校验 fname 在 icon_files 集合中，
        # 但双保险：再次校验磁盘存在且大小>0）
        if not (os.path.exists(fpath) and os.path.getsize(fpath) > 0):
            skipped_missing += 1
            print(f'[WARN] 文件不存在或为空，跳过: {fname} (uid={uid})')
            continue

        try:
            img = Image.open(fpath)
            phash = calculate_phash(img)
            success += 1
            seen_files.add(fname)
            icons.append({
                'skill_uid': uid,
                'skill_name': name,
                'file': fname,
                'phash': phash,
            })
            if (idx + 1) % 100 == 0:
                print(f'[PROGRESS] {idx + 1}/{len(rows)} 已处理')
        except Exception as e:
            skipped_error += 1
            print(f'[WARN] 处理失败 {fname} (uid={uid}): {e}')

    if warn_no_icon_samples:
        print('[WARN] 无图标映射的技能（前 20 个）:')
        for uid, name in warn_no_icon_samples:
            print(f'  uid={uid} name={name!r}')

    # ── 输出 JSON ──
    output_data = {
        'version': 1,
        'generated_at': str(date.today()),
        'total_icons': len(icons),
        'unique_files': len(seen_files),
        'stats': {
            'db_skills': len(rows),
            'success': success,
            'skipped_no_icon': skipped_no_icon,
            'skipped_missing_file': skipped_missing,
            'skipped_error': skipped_error,
            'icon_files_on_disk': len(icon_files),
            'orphan_files': len(icon_files - seen_files),
        },
        'icons': icons,
    }

    os.makedirs(os.path.dirname(OUTPUT_JSON), exist_ok=True)
    with open(OUTPUT_JSON, 'w', encoding='utf-8') as f:
        json.dump(output_data, f, ensure_ascii=False, indent=2)

    # ── 打印统计信息 ──
    print()
    print('=' * 60)
    print(f'[完成] 数据库技能总数: {len(rows)}')
    print(f'[完成] 成功生成 pHash: {success} 条')
    print(f'[完成] 跳过(无图标映射): {skipped_no_icon}')
    print(f'[完成] 跳过(文件缺失): {skipped_missing}')
    print(f'[完成] 跳过(处理异常): {skipped_error}')
    print(f'[完成] 唯一图标文件: {len(seen_files)} / 磁盘 {len(icon_files)}'
          f' (孤儿 {len(icon_files - seen_files)})')
    print(f'[完成] 输出: {OUTPUT_JSON}')
    print('=' * 60)


if __name__ == '__main__':
    main()
