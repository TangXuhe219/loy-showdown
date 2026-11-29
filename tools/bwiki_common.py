"""
Bwiki 抓取共享模块 — 网络请求/HTML解析/命名归一化/属性映射

供 update_bwiki_data.py(核心数据抓取) 和 update_bwiki_assets.py(资源下载) 共用。
从原 update_and_download.py 提取,保持原有逻辑不变。

依赖:
    pip install requests beautifulsoup4 lxml
"""
import argparse
import logging
import os
import random
import re
import sqlite3
import sys
import time
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Optional
from urllib.parse import quote, unquote

try:
    import requests
    from bs4 import BeautifulSoup
except ImportError:
    print('请安装依赖: pip install requests beautifulsoup4 lxml', file=sys.stderr)
    sys.exit(1)


# ══════════════════════════════════════════════════════════════
# 常量配置
# ══════════════════════════════════════════════════════════════

DEFAULT_DB = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data',
    'loy_showdown.sqlite',
)

# 项目根目录（用于资源路径计算）
PROJECT_ROOT = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), '..'
))
ASSETS_DIR = os.path.join(PROJECT_ROOT, 'assets')
SPRITES_DIR = os.path.join(ASSETS_DIR, 'sprites', 'pets')
ICONS_SKILL_DIR = os.path.join(ASSETS_DIR, 'icons', 'skills')
ICONS_TYPE_LARGE_DIR = os.path.join(ASSETS_DIR, 'icons', 'type', 'large')
ICONS_TYPE_SMALL_DIR = os.path.join(ASSETS_DIR, 'icons', 'type', 'small')

LOG_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'bwiki_common.log')

HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Accept-Encoding': 'gzip, deflate, br',
    'Referer': 'https://wiki.biligame.com/nrc/',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
}

# ── nrc 站点常量（2026-09-11 新增，主力数据源）──────────────────
# 背景：nrc 是同一游戏的重构站，数据比旧站 rocom 更新（含 S4 赛季），
# 且新增了「技能赛季 / 精灵赛季 / 游戏描述图鉴 / 特性图鉴」等权威字段。
# nrc 的 DOM 与旧站完全不同（div.npc-card / .nrc-*-card / .roco-*），
# 因此旧站解析函数保留为回退路径（rocom_* 常量与 *_OLD 后缀 URL）。
NRC_BASE = 'https://wiki.biligame.com/nrc'
NRC_URL_PETS = f'{NRC_BASE}/%E7%B2%BE%E7%81%B5%E5%9B%BE%E9%89%B4'                          # 精灵图鉴（621 卡）
NRC_URL_SKILLS = f'{NRC_BASE}/%E6%8A%80%E8%83%BD%E5%9B%BE%E9%89%B4'                        # 技能图鉴（579 卡）
NRC_URL_DESCRIPTIONS = f'{NRC_BASE}/%E6%B8%B8%E6%88%8F%E6%8F%8F%E8%BF%B0%E5%9B%BE%E9%89%B4'  # 游戏描述图鉴（54 卡）
NRC_URL_FEATURES = f'{NRC_BASE}/%E7%89%B9%E6%80%A7%E5%9B%BE%E9%89%B4'                      # 特性图鉴（242 卡）

# nrc 游戏描述图鉴的官方 6 档分类 → 中文标签
NRC_DESC_CATEGORY_LABELS = {
    'status': '状态',
    'action': '行为',
    'rule': '规则',
    'other': '其他',
    'mark': '印记',
    'weather': '天气',
}

# 请求间隔（秒）：避免触发反爬，默认 2~4 秒随机
# 遇到 567/429 时自动加倍
REQUEST_DELAY_MIN = 2.0
REQUEST_DELAY_MAX = 4.0

# 属性中文名 → 英文名（与 roco_type.dart 的 label 对应）
TYPE_CN_TO_EN = {
    '普通': 'normal', '草': 'grass', '火': 'fire', '水': 'water',
    '光': 'light', '地': 'ground', '冰': 'ice', '龙': 'dragon',
    '电': 'electric', '毒': 'poison', '虫': 'bug', '武': 'fighting',
    '翼': 'flying', '萌': 'cute', '幽': 'ghost', '恶': 'dark',
    '机械': 'machine', '幻': 'phantom',
}
TYPE_EN_TO_CN = {v: k for k, v in TYPE_CN_TO_EN.items()}

# 学习方式映射
LEARN_METHOD_MAP = {
    '技能': 'level_up',
    '血脉技能': 'bloodline',
    '可学技能石': 'skill_stone',
}

# 罗马数字映射（用于 pet_stage 标记）
# 与 parse_basic_info_from_html 内部使用的本地定义一致,
# 提取为模块级常量便于其他脚本复用。
ROMAN_NUMERALS = {1: 'Ⅰ阶', 2: 'Ⅱ阶', 3: 'Ⅲ阶', 4: 'Ⅳ阶', 5: 'Ⅴ阶', 6: 'Ⅵ阶'}

# PETBASE_CONF.json 中身高/体重的占位值。
# 数据提取数据里大量精灵使用 H=10~100, W=10~100 作为缺失占位，
# 必须识别为不可用，避免覆盖 Bwiki HTML 的真实数据。
PETBASE_HW_PLACEHOLDER = {
    'height_low': 10,
    'height_high': 100,
    'weight_low': 10,
    'weight_high': 100,
}

# 身高/体重校验：用于过滤明显异常的生物范围。
# 身高单位 cm，体重单位 g；与 export_db_to_packet_v37.py 约定一致。
HW_VALIDATION_LIMITS = {
    'height_min': (0, 2000),     # 0 ~ 20 m
    'weight_min': (0, 10_000_000),  # 0 ~ 10 000 kg
}


# ══════════════════════════════════════════════════════════════
# 日志配置
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False, logger_name: str = 'bwiki_common') -> logging.Logger:
    """配置日志,同时输出到 stdout 和 LOG_PATH 文件。

    Args:
        verbose: True=DEBUG 级别,False=INFO 级别。
        logger_name: logger 名称,默认 'bwiki_common'。
                    调用方可传入自定义名称(如 'update_bwiki_data')以隔离日志来源。
    """
    logger = logging.getLogger(logger_name)
    logger.setLevel(logging.DEBUG if verbose else logging.INFO)
    logger.handlers.clear()
    # 阻止日志向 root logger 传播,避免重复输出
    # (每个子脚本独立配置 handler,不需要 root logger 二次打印)
    logger.propagate = False

    fmt = logging.Formatter(
        '%(asctime)s [%(levelname)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S'
    )

    sh = logging.StreamHandler(sys.stdout)
    sh.setLevel(logging.DEBUG if verbose else logging.INFO)
    sh.setFormatter(fmt)
    logger.addHandler(sh)

    try:
        fh = logging.FileHandler(LOG_PATH, encoding='utf-8')
        fh.setLevel(logging.DEBUG)
        fh.setFormatter(fmt)
        logger.addHandler(fh)
    except OSError as e:
        logger.warning(f'无法创建日志文件 {LOG_PATH}: {e}')

    return logger


# ══════════════════════════════════════════════════════════════
# 错误统计容器
# ══════════════════════════════════════════════════════════════

@dataclass
class ErrorStats:
    fetch_failed: int = 0         # 页面抓取失败
    raw_parse_error: int = 0      # 模板解析异常
    sprite_not_found: int = 0     # 立绘未找到
    shiny_not_found: int = 0      # 异色未找到
    download_failed: int = 0      # 下载失败
    db_error: int = 0             # 数据库异常
    skipped: int = 0              # 跳过（无链接等）


# ══════════════════════════════════════════════════════════════
# 工具函数
# ══════════════════════════════════════════════════════════════

def sanitize_filename(name: str) -> str:
    """将精灵名/形态名转为安全文件名（保留中文，统一罗马数字与括号）。

    注意：此函数仅用于 Bwiki 缓存键和日志显示，不再用于图片文件命名。
    图片文件命名统一使用 normalize_pinyin() 生成拼音文件名。

    命名规范（与 Flutter PetSpriteImage._normalizeFilename 保持一致）：
    - Unicode 罗马数字 Ⅰ-Ⅻ → ASCII I-XII（及小写）
    - 中文全角括号 （）→ 英文半角括号 ()
    - 移除文件系统非法字符 <>:"/\\|?*
    """
    # 罗马数字归一化（Unicode → ASCII）
    roman_map = {
        'Ⅰ': 'I', 'Ⅱ': 'II', 'Ⅲ': 'III', 'Ⅳ': 'IV', 'Ⅴ': 'V',
        'Ⅵ': 'VI', 'Ⅶ': 'VII', 'Ⅷ': 'VIII', 'Ⅸ': 'IX', 'Ⅹ': 'X',
        'Ⅺ': 'XI', 'Ⅻ': 'XII',
        'ⅰ': 'i', 'ⅱ': 'ii', 'ⅲ': 'iii', 'ⅳ': 'iv', 'ⅴ': 'v',
        'ⅵ': 'vi', 'ⅶ': 'vii', 'ⅷ': 'viii', 'ⅸ': 'ix', 'ⅹ': 'x',
        'ⅺ': 'xi', 'ⅻ': 'xii',
    }
    for roman, ascii_val in roman_map.items():
        name = name.replace(roman, ascii_val)
    # 中文全角括号 → 英文半角括号
    name = name.replace('（', '(').replace('）', ')')
    # 移除文件系统非法字符
    bad = r'[<>:"/\\|?*]'
    return re.sub(bad, '', name).strip()


def normalize_pinyin(text: str) -> str:
    """将中文文本转换为不带声调的拼音，用于所有图片资源的文件命名。

    统一命名规则：
      - 精灵立绘: JL_{拼音}.png        (如 JL_xueyingwawachunri.png)
      - 精灵头像: headicon_{拼音}.png  (如 headicon_xueyingwawachunri.png)
      - 技能图标: JN_{拼音}.png        (如 JN_huaxiang.png)

    依赖: pip install pypinyin
    """
    try:
        from pypinyin import lazy_pinyin, Style
        parts = lazy_pinyin(text, style=Style.NORMAL)
        return ''.join(parts).lower()
    except ImportError:
        # pypinyin 未安装时回退：移除非法字符并转小写
        # 注意：此回退方案无法正确处理中文，仅作为临时降级
        cleaned = re.sub(r'[<>:"/\\|?*\s]', '', text)
        return cleaned.lower()


def create_session() -> requests.Session:
    """创建带持久化 cookie 的 requests.Session，模拟真实浏览器。"""
    s = requests.Session()
    s.headers.update(HEADERS)
    return s


def fetch_page(session: requests.Session, url: str, logger: logging.Logger,
               retry: int = 3, timeout: int = 30, cache=None) -> Optional[str]:
    """抓取页面 HTML，带重试 + 反爬退避。

    - 567（反爬封锁）：退避 10~20 秒后重试
    - 429（频率限制）：退避 5~10 秒后重试
    - 其他错误：退避 attempt*2 秒

    缓存支持（cache 参数非 None 时启用，类型为 BwikiCache）：
    - 先查缓存，命中则直接返回（跳过网络请求）
    - 未命中则抓取，成功后写入缓存
    - ?action=raw URL 使用 raw 文本缓存（通过 URL 查询参数判断）

    cache 为 None 时退化为原有行为（直接抓取，不缓存），
    保证不传 cache 的旧调用方不受影响。
    """
    # 缓存命中检查：直接返回（跳过网络请求）
    if cache is not None:
        is_raw = 'action=raw' in url
        cached = cache.get_raw(url) if is_raw else cache.get_page(url)
        if cached is not None:
            logger.debug(f'  缓存命中: {url[-80:]}')
            return cached

    # 即将发起网络请求：标记 cache.network_used=True
    # 供调用方（download_pet_sprites）判断是否需要反爬延迟
    if cache is not None:
        cache.network_used = True

    for attempt in range(1, retry + 1):
        try:
            logger.debug(f'  GET [{attempt}/{retry}] {url[-80:]}')
            r = session.get(url, timeout=timeout)
            r.raise_for_status()
            r.encoding = 'utf-8'
            html = r.text
            # 抓取成功后写入缓存（供后续 confirm/assets 阶段复用）
            if cache is not None:
                is_raw = 'action=raw' in url
                if is_raw:
                    cache.put_raw(url, html)
                else:
                    cache.put_page(url, html)
            return html
        except requests.HTTPError as e:
            code = e.response.status_code if e.response else 0
            if code in (567, 429):
                # 被反爬：长退避
                wait = random.uniform(10, 20) if code == 567 else random.uniform(5, 10)
                logger.debug(f'  HTTP {code} 反爬封锁 [{attempt}/{retry}]: {wait:.0f}s 后重试')
                time.sleep(wait)
            else:
                logger.debug(f'  HTTP {code} [{attempt}/{retry}]: {e}')
                if attempt < retry:
                    time.sleep(attempt * 2)
        except requests.RequestException as e:
            logger.debug(f'  请求失败 [{attempt}/{retry}]: {e}')
            if attempt < retry:
                time.sleep(attempt * 2)
    logger.warning(f'  抓取失败（{retry}次重试）: {url}')
    return None


def _asset_rel_path(dest: str):
    """dest → 相对 ASSETS_DIR 的 posix 路径（用于缓存键）。

    不在 ASSETS_DIR 下时返回 None（不缓存）：
    - 正常情况：relpath 以 '..' 开头
    - 跨盘情况（如 dest 在 C:\\Temp、ASSETS_DIR 在 D:\\）：os.path.relpath 会抛
      ValueError "path is on mount 'C:', start on mount 'D:'"，此处吞掉并视为不可缓存，
      避免「下载已成功、却因缓存键计算失败而整体报错」。
    """
    try:
        rel = os.path.relpath(dest, ASSETS_DIR).replace('\\', '/')
    except ValueError:
        return None
    return None if rel.startswith('..') else rel


def download_file(url: str, dest: str, force: bool,
                  logger: logging.Logger, cache=None) -> bool:
    """下载文件到本地，支持断点续传和完整性校验。

    Returns:
        True=下载成功或已存在；False=下载失败。

    缓存支持（cache 参数非 None 时启用，类型为 BwikiCache）：
    - dest 已存在且大小>0（不 force）：跳过（原有逻辑）
    - 缓存命中且不 force：从缓存复制到 dest（秒级，跳过网络下载）
    - 缓存未命中或 force：从网络下载，成功后写入缓存
    - dest 不在 ASSETS_DIR 下时（rel_path 以 .. 开头）不缓存

    cache 为 None 时退化为原有行为（直接下载，不缓存）。
    """
    # 1. dest 已存在且不 force：跳过（原有逻辑）
    if os.path.exists(dest) and not force:
        # 检查文件完整性（大小不为0）
        if os.path.getsize(dest) > 0:
            logger.debug(f'  文件已存在，跳过: {os.path.basename(dest)}')
            return True
        else:
            logger.debug(f'  文件大小为0，重新下载: {os.path.basename(dest)}')

    # 2. 缓存命中检查（force 时跳过缓存，强制从网络重新下载）
    if cache is not None and not force:
        rel_path = _asset_rel_path(dest)
        # rel_path 为 None 表示 dest 不在 ASSETS_DIR 下（含跨盘），不缓存
        if rel_path:
            if cache.has_asset(rel_path):
                if cache.copy_asset_to(rel_path, dest):
                    logger.debug(f'  缓存命中: {os.path.basename(dest)}')
                    return True

    # 3. 从网络下载（原有逻辑）
    # 即将发起网络请求：标记 cache.network_used=True
    # 供调用方（download_pet_sprites）判断是否需要反爬延迟
    if cache is not None:
        cache.network_used = True

    os.makedirs(os.path.dirname(dest), exist_ok=True)

    try:
        r = requests.get(url, headers=HEADERS, timeout=60)
        r.raise_for_status()
        with open(dest, 'wb') as f:
            f.write(r.content)
        size = os.path.getsize(dest)
        if size == 0:
            raise ValueError('下载文件大小为0')
        logger.debug(f'  下载成功: {os.path.basename(dest)} ({size:,} 字节)')

        # 4. 下载成功后写入缓存（供后续 assets 阶段复用）
        if cache is not None:
            rel_path = _asset_rel_path(dest)
            if rel_path:
                cache.put_asset(rel_path, dest)

        return True
    except Exception as e:
        logger.warning(f'  下载失败: {os.path.basename(dest)} - {e}')
        # 删除不完整文件
        if os.path.exists(dest):
            try:
                os.remove(dest)
            except OSError:
                pass
        return False


def thumb_to_full(thumb_url: str) -> str:
    """Bwiki 缩略图 URL → 原图 URL。

    thumb/xx/yy/hash.png/720px-JL_xxx.png → xx/yy/hash.png
    """
    return thumb_url.replace('/thumb/', '/').rsplit('/', 1)[0]


def parse_range_value(text: str, unit: str) -> list:
    """从 Bwiki 文本中解析数值范围。

    支持格式：
      "0.71~0.89M" → [0.71, 0.89]
      "1.2M"       → [1.2, 1.2]
      "41~55KG"    → [41.0, 55.0]
      "120KG"      → [120.0, 120.0]

    Args:
        text: 原始文本（如 "0.71~0.89M"）
        unit: 单位标识（'M' 或 'KG'），用于清理文本

    Returns:
        [min_val, max_val]（float 列表），解析失败返回空列表
    """
    # 移除单位文本
    cleaned = text.replace(unit, '').strip()
    # 匹配范围或单值
    m = re.match(r'^(\d+\.?\d*)\s*[~\-]\s*(\d+\.?\d*)$', cleaned)
    if m:
        return [float(m.group(1)), float(m.group(2))]
    # 单值
    m = re.match(r'^(\d+\.?\d*)$', cleaned)
    if m:
        val = float(m.group(1))
        return [val, val]
    return []


def is_petbase_hw_placeholder(entry: dict) -> bool:
    """判断 PETBASE_CONF.json 单条数据是否使用占位身高/体重。

    数据提取数据里大量精灵使用 H=10~100, W=10~100 表示缺失，
    这种条目必须被视为无数据，不能覆盖 Bwiki HTML 的真实数据。

    Args:
        entry: PETBASE_CONF.json 中的单条 RocoDataRow。

    Returns:
        True=四字段同时为占位值；False=否则。
    """
    return all(entry.get(k) == v for k, v in PETBASE_HW_PLACEHOLDER.items())


def convert_bwiki_hw_to_db(hw_dict: dict) -> dict:
    """将 Bwiki HTML 解析出的身高/体重从 m/kg 转换为 DB 约定的 cm/g。

    Bwiki 页面显示单位：身高 M（米），体重 KG（千克）。
    DB / 导出约定单位：身高 cm（厘米），体重 g（克）。

    Args:
        hw_dict: {'height_min': float, 'height_max': float,
                  'weight_min': float, 'weight_max': float}，单位为 m/kg。

    Returns:
        转换后的 dict，单位为 cm/g；None 值保持 None。
    """
    def _to_cm(v):
        return round(v * 100, 2) if v is not None else None

    def _to_g(v):
        return round(v * 1000, 2) if v is not None else None

    return {
        'height_min': _to_cm(hw_dict.get('height_min')),
        'height_max': _to_cm(hw_dict.get('height_max')),
        'weight_min': _to_g(hw_dict.get('weight_min')),
        'weight_max': _to_g(hw_dict.get('weight_max')),
    }


def is_valid_hw(hw_dict: dict) -> bool:
    """校验身高/体重四字段是否完整且在合理生物范围内。

    校验规则：
      - 四字段均非 None
      - 均 >= 0
      - max >= min
      - height <= 2000 cm，weight <= 10 000 000 g

    Args:
        hw_dict: {'height_min', 'height_max', 'weight_min', 'weight_max'}。

    Returns:
        True=有效；False=无效或缺失。
    """
    keys = ['height_min', 'height_max', 'weight_min', 'weight_max']
    if not all(hw_dict.get(k) is not None for k in keys):
        return False
    try:
        h_min = float(hw_dict['height_min'])
        h_max = float(hw_dict['height_max'])
        w_min = float(hw_dict['weight_min'])
        w_max = float(hw_dict['weight_max'])
    except (TypeError, ValueError):
        return False
    if h_min < 0 or h_max < 0 or w_min < 0 or w_max < 0:
        return False
    if h_max < h_min or w_max < w_min:
        return False
    h_lo, h_hi = HW_VALIDATION_LIMITS['height_min']
    w_lo, w_hi = HW_VALIDATION_LIMITS['weight_min']
    if not (h_lo <= h_min <= h_hi and h_lo <= h_max <= h_hi):
        return False
    if not (w_lo <= w_min <= w_hi and w_lo <= w_max <= w_hi):
        return False
    return True


def extract_hw_from_petdata(pet_data: dict) -> dict:
    """从 pet_data 中提取身高/体重四字段为独立 dict。

    Args:
        pet_data: 精灵数据字典。

    Returns:
        {'height_min': ..., 'height_max': ..., 'weight_min': ..., 'weight_max': ...}
    """
    return {
        'height_min': pet_data.get('height_min'),
        'height_max': pet_data.get('height_max'),
        'weight_min': pet_data.get('weight_min'),
        'weight_max': pet_data.get('weight_max'),
    }


def normalize_pet_name_for_hw(name: str) -> str:
    """归一化精灵名，用于与 PETBASE_CONF.json 的 name 字段匹配。

    目前只处理罗马数字（Unicode → ASCII），与 sanitize_filename 保持一致。
    PETBASE 中名称使用 ASCII 罗马数字（如 "权杖-V"），而 DB 中可能是 Unicode（如 "权杖-Ⅴ"）。

    Args:
        name: 精灵名。

    Returns:
        归一化后的精灵名。
    """
    return sanitize_filename(name)


def find_pet_head_icon(html: str, expected_id: int | None = None) -> str:
    """从页面 HTML 中提取精灵头像 URL。

    Bwiki HTML 结构：
      <div class="sprite-another-img">
        <img alt="Head 3566.png" src="https://patchwiki.biligame.com/.../40px-Head_3566.png">
      </div>

    头像图标命名规则：Head_数字.png（数字为游戏内精灵 id）
    优先从 .sprite-another-img 提取（页面头部展示的头像），
    备选从 .sprite-evolve-head 提取（进化链中的头像）。

    Args:
        expected_id: default 形态精灵的 game_pet_id。非 None 时启用**严格校验**：
            仅接受 .sprite-another-img 中 alt 数字与 expected_id 一致的图，
            不一致直接返回 None（不做回退）。
            背景（2026-08-08 根因修复）：Bwiki 部分页面头图文件整体错位
            （如睡铃雪影娃娃页面第一张 Head_3566 实为壳栗丝鼠的图、第二张
            Head_3740 实为宝藏沙狐的图、进化链 Head_3746 实为宝藏小狐的图），
            alt 数字标签同样不可信；一旦与 gid 不符即拒绝，宁缺毋滥——
            该精灵若存在 pak 源，由 pak 提供权威头像；icon_url 仅作元数据。

    Returns: 头像原图 URL 或 None
    """
    soup = BeautifulSoup(html, 'html.parser')

    # 严格模式（expected_id 提供）：只认第一张 .sprite-another-img 且 alt 与 gid 一致
    if expected_id is not None:
        another_div = soup.find('div', class_='sprite-another-img')
        if not another_div:
            return None
        img = another_div.find('img', alt=re.compile(r'Head\s*\d+'))
        if not img:
            return None
        m = re.search(r'Head\s*(\d+)', img.get('alt', ''))
        if not m or int(m.group(1)) != expected_id:
            print(f'  [WARN] 头图 alt={img.get("alt")!r} 与 game_pet_id={expected_id} '
                  f'不一致，疑似页面头图错配，已拒绝该 icon_url（改用 pak 权威源）')
            return None
        src = img.get('src', '')
        return thumb_to_full(src) if src else None

    # 宽松模式（无 expected_id）：原逻辑，先 sprite-another-img，再全页 Head 图回退
    another_div = soup.find('div', class_='sprite-another-img')
    if another_div:
        img = another_div.find('img', alt=re.compile(r'Head\s*\d+'))
        if img:
            src = img.get('src', '')
            if src:
                return thumb_to_full(src)

    for img in soup.find_all('img', alt=re.compile(r'Head\s*\d+')):
        parent = img.parent
        if parent and 'sprite-evolve' in (parent.get('class') or []):
            continue
        src = img.get('src', '')
        if src:
            return thumb_to_full(src)

    return None


# ══════════════════════════════════════════════════════════════
# ★ 解析函数：从 action=raw 模板提取精灵数据
# ══════════════════════════════════════════════════════════════

def parse_raw_template(raw_text: str) -> dict:
    """解析 Bwiki `?action=raw` 的 {{精灵信息/兼容}} 模板文本。

    返回 dict 包含：skills, bloodline_skills, skill_stone_names,
    skill_unlock_levels, base_stats, trait, description,
    primary_type, secondary_type, has_shiny, evolution_condition 等。

    字段为空/null 时返回空字符串或空列表。
    """
    data = {}

    def _get(key: str) -> str:
        m = re.search(rf'^\|{key}=(.*)$', raw_text, re.MULTILINE)
        return m.group(1).strip() if m else ''

    def _get_list(key: str) -> list:
        v = _get(key)
        return [x.strip() for x in v.split(',') if x.strip()] if v else []

    data['primary_type'] = TYPE_CN_TO_EN.get(_get('主属性'), _get('主属性'))
    _sec = _get('2属性')
    data['secondary_type'] = TYPE_CN_TO_EN.get(_sec, _sec) if _sec else ''  # 双属性时才有值
    data['trait_name'] = _get('特性')
    data['trait_description'] = _get('特性描述')
    data['description'] = _get('精灵描述')
    data['has_shiny'] = _get('是否有异色') == '是'
    data['evolution_condition'] = _get('进化条件')
    data['pet_stage'] = _get('精灵阶段')  # Ⅰ阶/Ⅱ阶/最终形态
    data['first_stage_name'] = _get('精灵初阶名称')  # 进化链根名称
    data['pet_type_label'] = _get('精灵类型')  # 如"草之灵"
    data['distribution'] = _get('分布地区')

    # ── 身高/体重（从 raw 模板的 体型/重量 字段解析 min/max 范围）──
    # raw 模板中 |体型=0.37~0.52 |重量=4~5.5，格式为 m/kg 范围值。
    # 这是 HTML .imgtext-row 之外的第二数据源，覆盖率为 466/594。
    # 实际使用时优先级：PETBASE_CONF.json > Bwiki HTML > Bwiki raw 模板
    # （scrape_pet_page 会先尝试 HTML，HTML 无值时回退到 raw 模板值）
    _tx = _get('体型')  # 如 "0.37~0.52"
    _zl = _get('重量')  # 如 "4~5.5"
    _h = parse_range_value(_tx, 'M') if _tx else []
    _w = parse_range_value(_zl, 'KG') if _zl else []
    data['height_min'] = _h[0] if len(_h) >= 2 else None
    data['height_max'] = _h[1] if len(_h) >= 2 else None
    data['weight_min'] = _w[0] if len(_w) >= 2 else None
    data['weight_max'] = _w[1] if len(_w) >= 2 else None

    # ── 新增字段：星光值/洛克贝回顾价格（raw 模板中可能不存在，由 HTML 解析补充）──
    data['star_value'] = None      # 星光值（int）
    data['review_price'] = None    # 洛克贝回顾价格（int）

    # 种族值（解析为 int，空值 → 0）
    for key in ['生命', '物攻', '魔攻', '物防', '魔防', '速度']:
        val = _get(key)
        try:
            data[key] = int(val) if val else 0
        except ValueError:
            data[key] = 0

    # 技能列表
    data['skills'] = _get_list('技能')
    data['skill_unlock_levels'] = _get_list('技能解锁等级')
    data['bloodline_skills'] = _get_list('血脉技能')
    data['skill_stone_names'] = _get_list('可学技能石')

    return data


# ══════════════════════════════════════════════════════════════
# ★ 解析函数：从渲染 HTML 提取图片 URL
# ══════════════════════════════════════════════════════════════

def find_skill_icons(html: str) -> dict:
    """从页面 HTML 中提取技能图标（按 Skill ID 索引）。

    匹配 pattern: 56px-Skill_xxxxxx.png
    Returns: {skill_id: full_url}
    """
    icons = {}
    pattern = re.compile(
        r'src="(https://patchwiki\.biligame\.com/images/rocom/thumb/'
        r'[^"]+/(\d+)px-Skill_(\d+)\.png)"'
    )
    for m in pattern.finditer(html):
        thumb_url = m.group(1)
        skill_id = int(m.group(3))
        full_url = thumb_to_full(thumb_url)
        icons[skill_id] = full_url
    return icons


# 技能分类中文 → 英文
SKILL_CATEGORY_MAP = {
    '物攻': 'physical',
    '魔攻': 'magical',
    '防御': 'defense',
    '状态': 'status',
}

# 学习方式中文 → 英文
SKILL_LEARN_METHOD_MAP = {
    '默认': 'level_up',
    '血脉': 'bloodline',
    '技能石': 'skill_stone',
    '传说': 'legend',
}


# 种族值图片 alt 中的中文名 → dict key
STAT_CN_TO_KEY = {
    '生命': '生命', '物攻': '物攻', '魔攻': '魔攻',
    '物防': '物防', '魔防': '魔防', '速度': '速度',
}


def parse_basic_info_from_html(html: str, pet_name: str = '') -> dict:
    """从渲染 HTML 解析基础信息（种族值/属性/描述/特性/进化链等）。

    当 raw 模板为空或部分字段缺失时，逐字段补充。
    HTML 结构：
    - 种族值: div.sprite-info-attrlist > div.sprite-info-attr (text="生命:67")
    - 描述: div.sprite-info-desc
    - 精灵类型: div.sprite-titlename span.sprite-typename
    - 主/副属性: div.sprite-panel-title img[alt="图标 宠物 属性 X.png"]
    - 特性: div.sprite-info-trait > span.sprite-trait-name + div.sprite-trait-desc
    - 进化链: div.sprite-evolve (text="进化链1板板壳▶咔咔壳▶Lv.16水泡壳▶Lv.36")

    Args:
        html: 页面 HTML 文本。
        pet_name: 当前精灵名，用于推断精灵阶段。

    Returns: dict（与 parse_raw_template 返回格式一致）
    """
    soup = BeautifulSoup(html, 'html.parser')
    data = {}
    # 记录每个字段的 HTML 来源，供 scrape_pet_page 在 raw 模板为空时做来源标记
    field_sources = {}

    # ── 种族值 ──
    attrlist = soup.find('div', class_='sprite-info-attrlist')
    if attrlist:
        for attr_div in attrlist.find_all('div', class_='sprite-info-attr', recursive=False):
            text = attr_div.get_text(strip=True)  # 如 "生命:67"
            for cn_name, key in STAT_CN_TO_KEY.items():
                if text.startswith(cn_name):
                    nums = re.findall(r'\d+', text)
                    if nums:
                        data[key] = int(nums[-1])  # 取最后一个数字
                        field_sources[key] = 'bwiki_html'
                    break

    # 兜底：未找到种族值则置 0
    for key in ['生命', '物攻', '魔攻', '物防', '魔防', '速度']:
        data.setdefault(key, 0)

    # ── 精灵描述 ──
    desc_div = soup.find('div', class_='sprite-info-desc')
    if desc_div:
        data['description'] = desc_div.get_text(strip=True)
        field_sources['description'] = 'bwiki_html'
    else:
        data['description'] = ''

    # ── 精灵类型 (pet_type_label) ──
    typename = soup.find('span', class_='sprite-typename')
    if typename:
        data['pet_type_label'] = typename.get_text(strip=True)
        field_sources['pet_type_label'] = 'bwiki_html'
    else:
        data['pet_type_label'] = ''

    # ── 身高/体重/星光值/洛克贝（从 .imgtext-row 解析）──
    # Bwiki HTML 结构：<div class="imgtext-row"><img alt="信息图标 身高.png">0.71~0.89M</div>
    # 双源策略：Bwiki HTML 解析值作为 PETBASE_CONF.json 的回退数据源
    # 优先级：PETBASE_CONF.json > Bwiki HTML > Bwiki raw 模板
    data['height_min'] = None
    data['height_max'] = None
    data['weight_min'] = None
    data['weight_max'] = None
    data['star_value'] = None      # 星光值（int）
    data['review_price'] = None    # 洛克贝回顾价格（int）

    for row_div in soup.find_all('div', class_='imgtext-row'):
        img = row_div.find('img')
        if not img:
            continue
        alt = img.get('alt', '')
        text = row_div.get_text(strip=True)
        if not text:
            continue

        # 身高：格式 "0.71~0.89M" 或 "1.2M"
        if '身高' in alt:
            height_vals = parse_range_value(text, 'M')
            if height_vals:
                data['height_min'] = height_vals[0]
                data['height_max'] = height_vals[1]
                field_sources['height_min'] = 'bwiki_html'
                field_sources['height_max'] = 'bwiki_html'

        # 体重：格式 "41~55KG" 或 "120KG"
        elif '体重' in alt:
            weight_vals = parse_range_value(text, 'KG')
            if weight_vals:
                data['weight_min'] = weight_vals[0]
                data['weight_max'] = weight_vals[1]
                field_sources['weight_min'] = 'bwiki_html'
                field_sources['weight_max'] = 'bwiki_html'

        # 星光值：格式 "星光值：60"
        elif '星光值' in alt:
            nums = re.findall(r'\d+', text)
            if nums:
                data['star_value'] = int(nums[-1])
                field_sources['star_value'] = 'bwiki_html'

        # 洛克贝（回顾价格）：格式 "回顾：4500"
        elif '洛克贝' in alt:
            nums = re.findall(r'\d+', text)
            if nums:
                data['review_price'] = int(nums[-1])
                field_sources['review_price'] = 'bwiki_html'

    # ── 种族资质总和（从 .sprite-info-attrsum 解析）──
    # HTML 结构：<div class="sprite-info-attrsum"><span>种族资质</span><span>563</span></div>
    attrsum_div = soup.find('div', class_='sprite-info-attrsum')
    if attrsum_div:
        attrsum_text = attrsum_div.get_text(strip=True)
        nums = re.findall(r'\d+', attrsum_text)
        if nums:
            data['stat_total'] = int(nums[-1])
            field_sources['stat_total'] = 'bwiki_html'
    else:
        data['stat_total'] = None

    # ── 生态信息：性别比例/蛋组（从 .sprite-ecology-card 解析）──
    # HTML 结构：
    #   <div class="sprite-ecology-card">
    #     <div class="sprite-ecology-label">性别比例</div>
    #     <div class="sprite-ecology-value">雌性 100%</div>
    #   </div>
    #   <div class="sprite-ecology-card">
    #     <div class="sprite-ecology-label">蛋组</div>
    #     <div class="sprite-ecology-tags"><span class="sprite-ecology-tag">未发现</span></div>
    #   </div>
    data['gender_ratio'] = None     # 性别比例文本（如 "雌性 100%" 或 "雄性50% 雌性50%"）
    data['egg_group'] = None        # 蛋组（如 "未发现" / "植物组,龙组"）

    for card in soup.find_all('div', class_='sprite-ecology-card'):
        label_tag = card.find('div', class_='sprite-ecology-label')
        if not label_tag:
            continue
        label = label_tag.get_text(strip=True)

        if '性别' in label:
            value_tag = card.find('div', class_='sprite-ecology-value')
            if value_tag:
                data['gender_ratio'] = value_tag.get_text(strip=True)
                field_sources['gender_ratio'] = 'bwiki_html'

        elif '蛋组' in label:
            tags = card.find_all('span', class_='sprite-ecology-tag')
            if tags:
                data['egg_group'] = ','.join(t.get_text(strip=True) for t in tags)
                field_sources['egg_group'] = 'bwiki_html'
            else:
                value_tag = card.find('div', class_='sprite-ecology-value')
                if value_tag:
                    data['egg_group'] = value_tag.get_text(strip=True)
                    field_sources['egg_group'] = 'bwiki_html'

    # ── 特长概率表（从 .sprite-nature-talent table 解析）──
    # HTML 结构：<table class="rocomtable"><tr><th>特长</th><th>概率</th></tr>
    #   <tr><td>无</td><td>64.00%</td></tr>...</table>
    # 存为 JSON 字符串：[{"name":"无","probability":"64.00%"},...]
    data['talent_list'] = None
    talent_div = soup.find('div', class_='sprite-nature-talent')
    if talent_div:
        talent_table = talent_div.find('table', class_='rocomtable')
        if talent_table:
            talent_list = []
            for tr in talent_table.find_all('tr')[1:]:  # 跳过表头
                tds = tr.find_all('td')
                if len(tds) >= 2:
                    talent_list.append({
                        'name': tds[0].get_text(strip=True),
                        'probability': tds[1].get_text(strip=True),
                    })
            if talent_list:
                import json
                data['talent_list'] = json.dumps(talent_list, ensure_ascii=False)
                field_sources['talent_list'] = 'bwiki_html'

    # ── 课题任务（从 .sprite-topic-item 解析）──
    # HTML 结构：
    #   <div class="sprite-topic-item">
    #     <div class="sprite-topic-index">01</div>
    #     <div class="sprite-topic-text">捕捉1只精灵</div>
    #     <div class="sprite-topic-rewards">
    #       <span class="sprite-topic-reward">
    #         <span class="sprite-topic-reward-name">魔法经验</span>
    #         <span class="sprite-topic-reward-count">x150</span>
    #       </span>
    #     </div>
    #   </div>
    # 存为 JSON 字符串：[{"index":"01","text":"捕捉1只精灵","rewards":[...]},...]
    data['topic_list'] = None
    topic_items = soup.find_all('div', class_='sprite-topic-item')
    if topic_items:
        import json
        topic_list = []
        for item in topic_items:
            index_tag = item.find('div', class_='sprite-topic-index')
            text_tag = item.find('div', class_='sprite-topic-text')
            reward_spans = item.find_all('span', class_='sprite-topic-reward')
            rewards = []
            for r in reward_spans:
                name_tag = r.find('span', class_='sprite-topic-reward-name')
                count_tag = r.find('span', class_='sprite-topic-reward-count')
                rewards.append({
                    'name': name_tag.get_text(strip=True) if name_tag else '',
                    'count': count_tag.get_text(strip=True) if count_tag else '',
                })
            topic_list.append({
                'index': index_tag.get_text(strip=True) if index_tag else '',
                'text': text_tag.get_text(strip=True) if text_tag else '',
                'rewards': rewards,
            })
        if topic_list:
            data['topic_list'] = json.dumps(topic_list, ensure_ascii=False)
            field_sources['topic_list'] = 'bwiki_html'

    # ── 主/副属性 ──
    # 从"属性克制"标题所在的 sprite-panel-title 中找属性图标
    # 2026-07-16 修复：页面有多个 sprite-panel-title（"特性"/"性格"/"特长"/"属性克制"等），
    # 旧逻辑用 soup.find 只取第一个（"特性"），导致属性图标找不到。
    # 新逻辑：遍历所有 sprite-panel-title，找到包含"属性克制"文本的那个。
    # 备选 1：手机端的 div.sprite-phone-type > span.sprite_type 也有主属性。
    # 备选 2：页面顶部信息卡片/infobox 中的属性图标（限制范围，避免扫到克制说明）。
    primary_type_cn = ''
    secondary_type_cn = ''
    types_found = []
    type_source = 'bwiki_html'  # 用于标记字段来源

    def _extract_type_icons(root):
        """从指定 root 中提取属性图标中文名（去重）。"""
        result = []
        for img in root.find_all('img', alt=re.compile(r'属性')):
            alt = img.get('alt', '')
            m = re.search(r'属性\s+(\S+?)\.png', alt)
            if m:
                type_cn = m.group(1).strip()
                if type_cn in TYPE_CN_TO_EN and type_cn not in result:
                    result.append(type_cn)
        return result

    # 优先：从"属性克制"标题中提取
    for div in soup.find_all('div', class_='sprite-panel-title'):
        text = div.get_text()
        if '属性克制' not in text:
            continue
        types_found = _extract_type_icons(div)
        if types_found:
            break

    # 备选 1：从手机端 sprite-phone-type 中提取
    if not types_found:
        phone_type = soup.find('div', class_='sprite-phone-type')
        if phone_type:
            types_found = _extract_type_icons(phone_type)

    # 备选 2：从顶部信息卡片/infobox 中提取（范围受限，避免无关图标干扰）
    if not types_found:
        panel = soup.find('div', class_=re.compile(r'sprite-(info-)?panel'))
        search_root = panel or soup
        types_found = _extract_type_icons(search_root)
        if types_found:
            type_source = 'bwiki_html_fallback'

    if types_found:
        primary_type_cn = types_found[0]
        if len(types_found) > 1:
            secondary_type_cn = types_found[1]

    data['primary_type'] = TYPE_CN_TO_EN.get(primary_type_cn, primary_type_cn) if primary_type_cn else ''
    data['secondary_type'] = TYPE_CN_TO_EN.get(secondary_type_cn, secondary_type_cn) if secondary_type_cn else ''
    if primary_type_cn:
        field_sources['primary_type'] = type_source
    if secondary_type_cn:
        field_sources['secondary_type'] = type_source

    # ── 特性 ──
    # div.sprite-info-trait > div.sprite-trait-body >
    #   div.sprite-trait-heading > span.sprite-trait-name
    #   div.sprite-trait-desc
    trait_div = soup.find('div', class_='sprite-info-trait')
    if trait_div:
        name_tag = trait_div.find('span', class_='sprite-trait-name')
        desc_tag = trait_div.find('div', class_='sprite-trait-desc')
        if name_tag:
            data['trait_name'] = name_tag.get_text(strip=True)
            field_sources['trait_name'] = 'bwiki_html'
        else:
            data['trait_name'] = ''
        if desc_tag:
            data['trait_description'] = desc_tag.get_text(strip=True)
            field_sources['trait_description'] = 'bwiki_html'
        else:
            data['trait_description'] = ''
    else:
        data['trait_name'] = ''
        data['trait_description'] = ''

    # ── has_shiny ──
    # 检查是否有异色立绘图片（_yise 文件名是异色立绘的命名约定）
    data['has_shiny'] = '_yise' in html.lower()

    # ── 进化链 ──
    # Bwiki 进化链格式（实际抓取确认）：
    # "进化链1喵喵▶喵呜▶Lv.16魔力猫▶Lv.32文件:Head 5003.png叶冕魔力猫▶首领化"
    # 解析规则：
    # - Lv.XX 写在进化后的精灵名前面，表示从前一阶段进化到该阶段所需等级
    # - evolve_level[i] = 从 parts[i+1] 提取的 Lv.XX（进化到下一阶段所需等级）
    # - 精灵名可能带 "文件:xxx.png" 前缀（图片链接），需清理
    # - 最后一个 part 可能是 "首领化" 等标记，不是精灵名
    data['evolution_condition'] = ''
    data['pet_stage'] = ''
    data['first_stage_name'] = ''
    data['evolve_level'] = ''

    # 罗马数字映射（用于 pet_stage 标记）
    ROMAN_NUMERALS = {1: 'Ⅰ阶', 2: 'Ⅱ阶', 3: 'Ⅲ阶', 4: 'Ⅳ阶', 5: 'Ⅴ阶', 6: 'Ⅵ阶'}

    evo_div = soup.find('div', class_='sprite-evolve')
    if evo_div:
        evo_text = evo_div.get_text(strip=True)
        # 用 ▶ 分隔
        parts = [p.strip() for p in evo_text.split('▶') if p.strip()]
        if parts:
            # 第一部分去掉"进化链X"前缀
            first_part = re.sub(r'^进化链\d+', '', parts[0]).strip()
            if first_part:
                data['first_stage_name'] = first_part

            # 根据当前精灵名在进化链中的位置推断阶段
            if pet_name:
                stage = 0  # 0 表示未找到
                for i, part in enumerate(parts):
                    # 清理：去掉 "进化链X" 前缀、Lv.XX 前缀、"文件:xxx.png" 前缀
                    # 注意：文件名可能包含空格（如 "Head 5003.png"），用 .+?\.png 匹配
                    clean = re.sub(r'^进化链\d+', '', part).strip()
                    clean = re.sub(r'^Lv\.\d+', '', clean).strip()
                    clean = re.sub(r'^文件:.+?\.png', '', clean).strip()
                    # 精确匹配精灵名（避免子串误匹配，如 "魔力猫" 是 "叶冕魔力猫" 的子串）
                    if pet_name == clean:
                        stage = i + 1
                        # 提取进化等级：从下一个 part（parts[i+1]）的 Lv.XX 前缀
                        # Lv.XX 表示进化到下一阶段所需等级
                        if i + 1 < len(parts):
                            lv_match = re.match(r'^Lv\.(\d+)', parts[i + 1])
                            if lv_match:
                                data['evolve_level'] = f'Lv.{lv_match.group(1)}'
                        break

                # 设置 pet_stage（用罗马数字，不用 '最终形态'）
                if stage > 0:
                    data['pet_stage'] = ROMAN_NUMERALS.get(stage, f'{stage}阶')
                else:
                    # 精灵名不在进化链中（如 leader 形态不在进化链 div 中）
                    # 保持空，阶段 2.5 会自动排在最后
                    data['pet_stage'] = ''

    data['_field_sources'] = field_sources
    return data


# 精灵图鉴 URL
# 主力源 = nrc 精灵图鉴（621 卡，含赛季/形态/小头像，nrc 无独立「精灵筛选」页，实测 404）；
# 回退源 = 旧站 rocom 精灵筛选（数据已过期，仅当 nrc 抓取失败时使用）。
PET_FILTER_URL = NRC_URL_PETS
PET_FILTER_URL_OLD = 'https://wiki.biligame.com/rocom/%E7%B2%BE%E7%81%B5%E7%AD%9B%E9%80%89'


def parse_pet_filter_page(html: str) -> list:
    """从「精灵筛选」页面 HTML 解析全部精灵条目（**旧站 rocom 解析器，回退路径**）。

    2026-07-16 Bwiki 页面结构更新后的新结构：
    每个精灵是一个 <tr class="divsort">，带 data-param 属性：
    - data-param1: 阶数（"一阶"/"二阶"/"三阶"/""空表示首领/地区形态）
    - data-param2: 主属性（中文，如 "光"/"草"/"火"）
    - data-param3: 副属性（可选，如 "草" 表示双属性 "光草"）
    - data-param4: 形态类型（"原始形态"/"首领形态"/"地区形态"）
    - data-param5: 主形态标记（"主形态"/""空）
    - data-param6: 异色（"是"/"否"）
    - data-param7: 进化位置（"初始"/"最终"/"初始|最终"/""空）
    - data-param8: 赛季（"无"/"S1"/...）

    <td> 顺序（新）：
    [0]dex-pet-number 编号 | [1]dex-pet-table-portrait 立绘+链接
    [2]dex-pet-table-name 精灵名+链接 | [3]属性 | [4]特性
    [5]生命 [6]速度 [7]物攻 [8]魔攻 [9]物防 [10]魔防 [11]总种族值

    Args:
        html: 精灵筛选页面 HTML 文本。

    Returns:
        list of dict，每个 dict 包含：
        page_name, pet_name, pokedex_no, bwiki_link,
        primary_type_cn, secondary_type_cn, stage, form_mark, form_type, stats(dict)
    """
    soup = BeautifulSoup(html, 'html.parser')
    pets = []

    for tr in soup.find_all('tr'):
        # 数据行通过 class="divsort" 识别（新结构）
        # 旧结构通过 data-param1 非空识别，但新结构中首领/地区形态 data-param1 为空
        # 因此改为检查 divsort 类或 data-param0 属性
        is_data_row = 'divsort' in (tr.get('class') or []) or tr.get('data-param0') is not None
        if not is_data_row:
            continue

        param1 = tr.get('data-param1', '')  # 阶数（可能为空）
        param2 = tr.get('data-param2', '')  # 主属性（中文）
        param3 = tr.get('data-param3', '')  # 副属性（中文，可选）
        param4 = tr.get('data-param4', '')  # 形态类型（原始形态/首领形态/地区形态）

        tds = tr.find_all('td')
        if len(tds) < 5:
            continue

        # [0] 编号（如 "001"）
        no_text = tds[0].get_text(strip=True)
        try:
            pokedex_no = int(no_text)
        except ValueError:
            continue

        # [1] 立绘 + <a> 链接
        a = tds[1].find('a')
        if not a:
            continue
        href = a.get('href', '')
        title = a.get('title', '')

        # [2] 精灵名 + <a> 链接（优先用此链接，因为立绘链接可能指向文件上传页）
        a_name = tds[2].find('a')
        if a_name:
            href = a_name.get('href', href)
            title = a_name.get('title', title)

        # 从 href 解码页面名：/rocom/%E8%BF%AA%E8%8E%AB → 迪莫
        page_name = unquote(href.split('/rocom/')[-1]) if '/rocom/' in href else title
        if not page_name:
            continue

        # 精灵名（优先用 td 文本，回退到 title 或 page_name）
        pet_name = tds[2].get_text(strip=True) or title or page_name

        # bwiki_link
        if href.startswith('/'):
            bwiki_link = 'https://wiki.biligame.com' + href
        elif href.startswith('http'):
            bwiki_link = href
        else:
            bwiki_link = 'https://wiki.biligame.com/rocom/' + quote(page_name, safe='（）·-—')

        # [5]-[10] 种族值（顺序：生命/速度/物攻/魔攻/物防/魔防）
        def _parse_stat(idx: int) -> int:
            if idx >= len(tds):
                return 0
            text = tds[idx].get_text(strip=True)
            # 可能有逗号分隔的多值（如 "130, 136"），取第一个
            first = text.split(',')[0].strip()
            try:
                return int(first)
            except ValueError:
                return 0

        stats = {
            'hp':            _parse_stat(5),
            'speed':         _parse_stat(6),
            'attack':        _parse_stat(7),
            'magic_attack':  _parse_stat(8),
            'defense':       _parse_stat(9),
            'magic_defense': _parse_stat(10),
        }

        pets.append({
            'page_name': page_name,
            'pet_name': pet_name,
            'pokedex_no': pokedex_no,
            'bwiki_link': bwiki_link,
            'primary_type_cn': param2,
            'secondary_type_cn': param3,  # 新增：副属性
            'stage': param1,              # 一阶/二阶/三阶/空（首领/地区形态）
            'form_mark': param4,          # 原始形态/首领形态/地区形态（原 data-param3 → data-param4）
            'form_type': param4,          # 新增：形态类型别名（与 form_mark 同义，供下游使用）
            'stats': stats,
        })

    return pets


# ──────────────────────────────────────────────────────────────
# nrc 图鉴页解析器组（2026-09-11 新增 · 主力数据源）
# 站点：https://wiki.biligame.com/nrc/
# 4 类图鉴页 DOM 完全不同，故各自独立解析；旧站解析器保留为回退路径。
# ──────────────────────────────────────────────────────────────

# nrc data-form 取值 → 旧站 form_mark 中文口径
# 实测 nrc 筛选面板官方标签：main=主形态 / regional=地区形态 / lord=首领形态
# data-form 可为组合值（main|regional、lord|regional）。
# 判定优先级：lord > main > regional —— 含 main 的组合（如 main|regional）以 main 为准，
# 否则会吞掉主形态语义（实测：香草甜甜（樱桃饰品）/ 圣代甜甜（樱桃巧克力口味）/
# 加油蟹（两只海葵的样子）等 54 张「具名主形态」图鉴卡 data-form=main|regional，
# 它们是各宠物图鉴列表的首个/默认形态，必须判为「原始形态」而非「地区形态」）。
NRC_DATA_FORM_MARK = {
    'main': '原始形态',
    'regional': '地区形态',
    'lord': '首领形态',
}

# nrc 精灵卡 .npc-form 中的「无具体形态」占位取值
# 说明：nrc 对首领形态 / 主形态的「本来的样子」不写具体形态名，
# 其中「首领形态」与 DB leader 的 form_name='' 对齐（需置空）；
# 而「本来的样子」在 DB 中是真实 form_name（如 NO.18 雪绒鸟），故保留。
NRC_GENERIC_FORM_MARKERS = {'首领形态'}


def nrc_image_full(url: str) -> str:
    """nrc 图片 URL → 原图 URL（兼容已是原图的情况）。

    与 thumb_to_full 的区别：thumb_to_full 对「已是原图」的 URL 会误删文件名，
    而 nrc 详情页/图鉴页同时存在原图与缩略图两种形态，故单独实现。
    """
    if not url:
        return ''
    if '/thumb/' in url:
        head, tail = url.split('/thumb/', 1)
        return head + '/' + tail.rsplit('/', 1)[0]
    return url


def nrc_image_key(url: str) -> str:
    """提取 nrc 图片的原图 hash 路径（如 '4/4f/nakonv....png'）。

    用途：nrc 图片 hash 跨页面稳定（图鉴小头像 hash == 特性图鉴 PetAvatar_*.png 原图 hash），
    可据此在「特性图鉴 → 精灵图鉴」之间反查所属精灵，不依赖文件名。
    """
    if not url:
        return ''
    full = nrc_image_full(url)
    marker = '/images/nrc/'
    if marker in full:
        return full.split(marker, 1)[1]
    return full


def nrc_abs_url(href: str) -> str:
    """nrc 页面内相对链接 → 绝对 URL。

    兼容三种 href 形态，避免出现 `/nrc/nrc/` 重复前缀：
    - 已是 http(s) 绝对地址 → 原样返回
    - 已含 `/nrc/` 前缀（如 `/nrc/精灵图鉴`）→ 补站点域名
    - 站点内其它路径（如 `/xxx`）→ 补 NRC_BASE
    """
    if not href:
        return ''
    if href.startswith('http'):
        return href
    if href.startswith('/nrc/'):
        return 'https://wiki.biligame.com' + href
    if href.startswith('/'):
        return NRC_BASE + href
    return f'{NRC_BASE}/{href}'


def _nrc_form_mark(data_form: str) -> str:
    """nrc data-form → 旧站 form_mark 中文口径（供 _parse_filter_entry 复用）。

    优先级 lord > main > regional：具名主形态（main|regional）判为「原始形态」，
    与图鉴列表首个形态（默认形态）语义一致。
    """
    parts = {p for p in (data_form or '').split('|') if p}
    if 'lord' in parts:
        return NRC_DATA_FORM_MARK['lord']
    if 'main' in parts:
        return NRC_DATA_FORM_MARK['main']
    if 'regional' in parts:
        return NRC_DATA_FORM_MARK['regional']
    return NRC_DATA_FORM_MARK['main']


def parse_nrc_pet_catalog(html: str) -> list:
    """解析 nrc「精灵图鉴」页（div.npc-card，实测 621 卡）。

    输出结构与旧站 parse_pet_filter_page 同构（便于共用 _parse_filter_entry），
    并追加 nrc 独有字段（赛季 / 小头像 / 异色 / 数据 id / 立绘）。

    nrc 卡片 DOM：
        <div class="npc-card" data-form data-id data-number data-position
             data-search data-season data-shiny data-stage data-type>
          <span class="npc-card-target"><a href title>001 迪莫</a></span>
          <div class="npc-art">
            <div class="npc-art-normal"><img width="1024"/></div>
            <div class="npc-art-head"><img width="128"/></div>   ← 小头像权威源
            <div class="npc-art-shiny"><img/></div>              ← 异色（仅 data-shiny=yes）
          </div>
          <div class="npc-name">迪莫</div>
          <div class="npc-form">形态名（generic 时为空 / 首领形态 / 本来的样子）</div>
          <div class="npc-stage">一阶/二阶/三阶/首领</div>
          <div class="npc-card-types">...</div>
        </div>

    形态语义（实测定稿）：
      - `.npc-card-target a[title]`：非 generic 形态时 = 「精灵名（形态名）」，generic 时 = 纯精灵名；
        href 解码后的 page_name 与 title 完全一致（621/621）。
      - `.npc-name`：纯精灵名（始终不含形态后缀）。
      - `.npc-form`：形态名；「首领形态」为占位（置空），其余保留。
      - `data-type`：单属性「光」/ 双属性「光|草」（327 张双属性）。

    Returns:
        list of dict，字段：
        兼容旧站：page_name, pet_name, pokedex_no, bwiki_link,
                  primary_type_cn, secondary_type_cn, stage, form_mark, form_type, stats
        nrc 独有：data_id, data_form, form_name_raw, season, position,
                  has_shiny, sprite_url, head_icon_url, shiny_sprite_url
    """
    soup = BeautifulSoup(html, 'html.parser')
    pets = []

    for card in soup.select('div.npc-card'):
        a = card.select_one('.npc-card-target a')
        if not a:
            continue
        href = a.get('href', '')
        title = (a.get('title') or '').strip()
        # page_name 优先取 title；缺失时从 href 解码（实测两者一致）
        page_name = title
        if not page_name and '/nrc/' in href:
            page_name = unquote(href.split('/nrc/')[-1])
        if not page_name:
            continue

        name_el = card.select_one('.npc-name')
        pet_name = name_el.get_text(strip=True) if name_el else page_name

        try:
            pokedex_no = int((card.get('data-number') or '').strip())
        except ValueError:
            pokedex_no = None

        # 属性：data-type 单值「光」或双值「光|草」
        type_parts = [t for t in (card.get('data-type') or '').split('|') if t]
        primary_type_cn = type_parts[0] if type_parts else ''
        secondary_type_cn = type_parts[1] if len(type_parts) > 1 else ''

        stage_el = card.select_one('.npc-stage')
        stage = stage_el.get_text(strip=True) if stage_el else ''

        data_form = card.get('data-form') or ''
        form_mark = _nrc_form_mark(data_form)

        # 形态名：.npc-form 原始取值；「首领形态」占位置空（与 DB leader form_name='' 对齐）
        form_el = card.select_one('.npc-form')
        form_name_raw = form_el.get_text(strip=True) if form_el else ''
        if form_name_raw in NRC_GENERIC_FORM_MARKERS:
            form_name_raw = ''

        # 立绘 / 小头像 / 异色立绘（图鉴 img 多为原图，仍走 nrc_image_full 兜底缩略图）
        def _art_src(sel: str) -> Optional[str]:
            img = card.select_one(sel)
            if not img:
                return None
            src = img.get('src') or img.get('data-src') or ''
            return nrc_image_full(src) or None

        sprite_url = _art_src('.npc-art-normal img')
        head_icon_url = _art_src('.npc-art-head img')
        shiny_sprite_url = _art_src('.npc-art-shiny img')

        # bwiki_link
        if href.startswith('/'):
            bwiki_link = 'https://wiki.biligame.com' + href
        elif href.startswith('http'):
            bwiki_link = href
        else:
            bwiki_link = f'{NRC_BASE}/{quote(page_name)}'

        pets.append({
            # ── 兼容旧站口径 ──
            'page_name': page_name,
            'pet_name': pet_name,
            'pokedex_no': pokedex_no,
            'bwiki_link': bwiki_link,
            'primary_type_cn': primary_type_cn,
            'secondary_type_cn': secondary_type_cn,
            'stage': stage,
            'form_mark': form_mark,
            'form_type': form_mark,
            # nrc 图鉴卡不含种族值（种族值在详情页 .roco-stat），占位为 0
            'stats': {'hp': 0, 'speed': 0, 'attack': 0,
                      'magic_attack': 0, 'defense': 0, 'magic_defense': 0},
            # ── nrc 独有 ──
            'data_id': card.get('data-id', ''),
            'data_form': data_form,
            'form_name_raw': form_name_raw,
            # data-season 取值 none / S1~S4；'none' 表示「常驻非赛季」，归一化为 ''
            # （否则 'none' 会被当作真实赛季值写入 DB，下游无法区分空赛季）
            'season': '' if (card.get('data-season', '') or '') == 'none'
                      else (card.get('data-season', '') or ''),
            'position': card.get('data-position', '') or '',
            'has_shiny': (card.get('data-shiny', '') == 'yes'),
            'sprite_url': sprite_url,
            'head_icon_url': head_icon_url,
            'shiny_sprite_url': shiny_sprite_url,
        })

    return pets


def parse_pet_catalog_page(html: str) -> list:
    """自适应入口：优先按 nrc 精灵图鉴解析，为空时回退旧站解析器。

    供 detect_new_pets_from_filter / compare_bwiki_filter_with_db 等调用，
    避免调用方感知「当前站点是 nrc 还是旧站 rocom」。
    """
    pets = parse_nrc_pet_catalog(html)
    if pets:
        return pets
    return parse_pet_filter_page(html)


def parse_nrc_skill_catalog(html: str) -> list:
    """解析 nrc「技能图鉴」页（.nrc-skill-catalog-card，实测 579 卡）。

    注意：nrc「特性图鉴」页复用同名类 `.nrc-skill-catalog-card`，
    并额外携带 `.nrc-feature-catalog-card`，本函数跳过后者以免混入。

    nrc 卡片 DOM：
        <div class="nrc-skill-catalog-card" data-skill-catalog-category="物攻"
             data-skill-catalog-id="skill_000246" data-skill-catalog-recent="无"
             data-skill-catalog-season="S1" data-skill-catalog-tags="回能"
             data-skill-catalog-text="抓挠 造成物伤，自己回复1能量。 普通系 物攻 S1 回能"
             data-skill-catalog-type="普通">
          <span class="nrc-skill-catalog-card-icon"><img src=".../96px-Skill_700005.png"/></span>
          <div class="nrc-skill-catalog-card-name">抓挠</div>
          <span class="nrc-skill-catalog-card-type-icon"><img src=".../20px-Type_2.png"/></span>
          <span class="nrc-skill-catalog-card-link"><a href title>抓挠</a></span>
        </div>

    Returns:
        list of dict：name, skill_data_id, type_cn, type, category_raw, category,
                      season, tags, text, recent, icon_url, bwiki_link, page_name
    """
    soup = BeautifulSoup(html, 'html.parser')
    skills = []

    for card in soup.select('.nrc-skill-catalog-card'):
        # 跳过特性图鉴卡（同名类名复用）
        if 'nrc-feature-catalog-card' in (card.get('class') or []):
            continue

        name_el = card.select_one('.nrc-skill-catalog-card-name')
        if not name_el:
            continue
        name = name_el.get_text(strip=True)
        if not name:
            continue

        a = card.select_one('.nrc-skill-catalog-card-link a')
        href = a.get('href', '') if a else ''
        title = (a.get('title') or '').strip() if a else ''
        page_name = title
        if not page_name and '/nrc/' in href:
            page_name = unquote(href.split('/nrc/')[-1])

        icon_el = card.select_one('.nrc-skill-catalog-card-icon img')
        icon_url = None
        if icon_el:
            icon_url = nrc_image_full(icon_el.get('src') or icon_el.get('data-src') or '') or None

        if href.startswith('/'):
            bwiki_link = 'https://wiki.biligame.com' + href
        elif href.startswith('http'):
            bwiki_link = href
        else:
            bwiki_link = f'{NRC_BASE}/{quote(page_name or name)}'

        type_cn = card.get('data-skill-catalog-type', '') or ''
        category_raw = card.get('data-skill-catalog-category', '') or ''

        skills.append({
            'name': name,
            'skill_data_id': card.get('data-skill-catalog-id', ''),
            'type_cn': type_cn,
            'type': TYPE_CN_TO_EN.get(type_cn, type_cn),
            'category_raw': category_raw,
            'category': SKILL_CATEGORY_MAP.get(category_raw, 'status'),
            'season': card.get('data-skill-catalog-season', '') or '',
            'tags': card.get('data-skill-catalog-tags', '') or '',
            'text': card.get('data-skill-catalog-text', '') or '',
            'recent': card.get('data-skill-catalog-recent', '') or '',
            'icon_url': icon_url,
            'bwiki_link': bwiki_link,
            'page_name': page_name or name,
        })

    return skills


def parse_nrc_descriptions(html: str) -> list:
    """解析 nrc「游戏描述图鉴」页（.nrc-game-description-card，实测 54 卡）。

    该页是「游戏机制名词」的官方权威源：提供官方描述文本 + 官方机制图标
    （BattleStatus_*.png）+ 6 档官方分类（状态/行为/规则/印记/天气/其他），
    用于回填项目 term_glossaries 表的 nrc_category / nrc_icon_url / nrc_description。

    Returns:
        list of dict：name, category, category_label, type_cn, type, description,
                      icon_url, icon_alt, element, trait_count, skill_count,
                      bwiki_link, page_name
    """
    soup = BeautifulSoup(html, 'html.parser')
    items = []

    for card in soup.select('.nrc-game-description-card'):
        name_el = card.select_one('[data-nrc-tag="h2"] a')
        if not name_el:
            continue
        name = name_el.get_text(strip=True)
        if not name:
            continue

        href = name_el.get('href', '')
        page_name = (name_el.get('title') or '').strip() or name
        if href.startswith('/'):
            bwiki_link = 'https://wiki.biligame.com' + href
        elif href.startswith('http'):
            bwiki_link = href
        else:
            bwiki_link = f'{NRC_BASE}/{quote(page_name)}'

        category = card.get('data-game-description-category', '') or ''

        # 机制图标（BattleStatus_*.png）
        icon_el = card.select_one('.nrc-game-description-mechanic-icon img')
        icon_url = None
        icon_alt = ''
        if icon_el:
            icon_url = nrc_image_full(icon_el.get('src') or icon_el.get('data-src') or '') or None
            icon_alt = icon_el.get('alt', '') or ''

        # 属性 chip（图标 + 中文名）
        type_cn = ''
        chip = card.select_one('.nrc-game-description-type-chip')
        if chip:
            # chip 内最后一个文本节点为属性中文名（前面是 type 图标）
            txts = [t.strip() for t in chip.stripped_strings]
            if txts:
                type_cn = txts[-1]

        desc_el = card.select_one('.nrc-game-description-card-desc')
        description = desc_el.get_text(strip=True) if desc_el else ''

        # 关联数量：「10 特性」「10 技能」
        trait_count = 0
        skill_count = 0
        for span in card.select('.nrc-game-description-card-counts span'):
            num_m = re.search(r'(\d+)', span.get_text(strip=True))
            if not num_m:
                continue
            n = int(num_m.group(1))
            label = span.get_text(strip=True)
            if '特性' in label:
                trait_count = n
            elif '技能' in label:
                skill_count = n

        items.append({
            'name': name,
            'category': category,
            'category_label': NRC_DESC_CATEGORY_LABELS.get(category, category),
            'type_cn': type_cn,
            'type': TYPE_CN_TO_EN.get(type_cn, ''),
            'description': description,
            'icon_url': icon_url,
            'icon_alt': icon_alt,
            'element': card.get('data-description-element', '') or '',
            'trait_count': trait_count,
            'skill_count': skill_count,
            'bwiki_link': bwiki_link,
            'page_name': page_name,
        })

    return items


def parse_nrc_features(html: str) -> list:
    """解析 nrc「特性图鉴」页（.nrc-feature-catalog-card，实测 242 卡）。

    关联口径说明（实测定稿）：
      - `Feature_<id>.png` 文件名不唯一（242 卡仅 207 个唯一 id）；
      - `data-skill-catalog-text` 尾部数值与 DB `traits.trait_id` 57/242 不一致（编号体系有 offset）；
      → 故特性关联**必须以「特性名」为连接键**，不能依赖 id / number。
      - 所属精灵头像 alt 为空，需用 nrc_image_key() 提取原图 hash 后反查精灵图鉴小头像。

    Returns:
        list of dict：trait_name, description, feature_icon_url, feature_icon_key,
                      primary_type_cn, secondary_type_cn, data_id, text,
                      owners(list of {url, key, alt}), bwiki_link, page_name
    """
    soup = BeautifulSoup(html, 'html.parser')
    features = []

    for card in soup.select('.nrc-feature-catalog-card'):
        name_el = card.select_one('.nrc-skill-catalog-card-name')
        if not name_el:
            continue
        trait_name = name_el.get_text(strip=True)
        if not trait_name:
            continue

        a = card.select_one('.nrc-skill-catalog-card-link a')
        href = a.get('href', '') if a else ''
        title = (a.get('title') or '').strip() if a else ''
        page_name = title or trait_name
        if href.startswith('/'):
            bwiki_link = 'https://wiki.biligame.com' + href
        elif href.startswith('http'):
            bwiki_link = href
        else:
            bwiki_link = f'{NRC_BASE}/{quote(page_name)}'

        # 特性图标（Feature_*.png，160px 缩略图 → 还原原图）
        icon_el = card.select_one('.nrc-feature-card-decoration img')
        feature_icon_url = None
        if icon_el:
            feature_icon_url = nrc_image_full(
                icon_el.get('src') or icon_el.get('data-src') or '') or None

        desc_el = card.select_one('.nrc-feature-card-description')
        description = desc_el.get_text(strip=True) if desc_el else ''

        owners = []
        for av in card.select('.nrc-feature-card-owner-avatar img'):
            raw = av.get('src') or av.get('data-src') or ''
            if not raw:
                continue
            owners.append({
                'url': nrc_image_full(raw),
                'key': nrc_image_key(raw),
                'alt': av.get('alt', '') or '',
            })

        features.append({
            'trait_name': trait_name,
            'description': description,
            'feature_icon_url': feature_icon_url,
            'feature_icon_key': nrc_image_key(feature_icon_url or ''),
            'primary_type_cn': card.get('data-feature-primary-type', '') or '',
            'secondary_type_cn': card.get('data-feature-secondary-type', '') or '',
            'data_id': card.get('data-skill-catalog-id', ''),
            'text': card.get('data-skill-catalog-text', '') or '',
            'owners': owners,
            'bwiki_link': bwiki_link,
            'page_name': page_name,
        })

    return features


# ══════════════════════════════════════════════════════════════
# ★ nrc 特性详情页解析器（2026-09-15 新增）
#   容器：div.nrc-skills.nrc-skill-detail.nrc-feature-detail
#          > .nrc-skill-shell > .nrc-skill-layout.nrc-feature-detail-layout
#          > .nrc-skill-main > .nrc-combat
#   用途：容器类特性（traits.is_effect_container=1）在图鉴卡片上只有一句引导语，
#         完整效果表仅存在于详情页。重建 traits.description / trait_effects
#         必须走本解析器（不可用卡片文本）。
# ══════════════════════════════════════════════════════════════

# nrc 数值使用 Unicode 减号 U+2212（≠ ASCII '-'）；
# 本项目 DB 文本口径统一 ASCII 减号，故解析时归一化（仅字符层面，不改语义）。
NRC_MINUS_SIGN = '\u2212'


def _nrc_text(el) -> str:
    """取元素文本：块级子节点以空格连接；元素缺失（可空节点）返回 ''。"""
    if el is None:
        return ''
    return el.get_text(' ', strip=True)


def _nrc_parse_combat_row(row) -> dict:
    """解析效果表的一行（一种球 / 一种血脉）。

    Returns:
        dict：label / note / icon_key / effects(list of dict)
    """
    icon_el = row.select_one('.nrc-combat-icon img')
    icon_raw = ''
    if icon_el:
        icon_raw = icon_el.get('src') or icon_el.get('data-src') or ''

    effects = []
    for eff in row.select('.nrc-combat-effect'):
        target_el = eff.select_one('.nrc-combat-target')
        effects.append({
            'target': _nrc_text(target_el),
            # is-opponent 仅为样式类；语义判据用 target 文本（'自身' / '对手'）
            'is_opponent': bool(target_el) and 'is-opponent' in (target_el.get('class') or []),
            'stat': _nrc_text(eff.select_one('.nrc-combat-stat')),
            'value': _nrc_text(eff.select_one('.nrc-combat-value')).replace(
                NRC_MINUS_SIGN, '-'),
        })

    return {
        'label': _nrc_text(row.select_one('.nrc-combat-label')),
        'note': _nrc_text(row.select_one('.nrc-combat-row-note')),
        'icon_key': nrc_image_key(icon_raw) if icon_raw else '',
        'effects': effects,
    }


def parse_nrc_feature_detail(html: str) -> dict:
    """解析 nrc「特性详情页」的结构化效果表（容器类特性专用）。

    实测 DOM 口径（2026-09-15 定稿，原始 HTML 逐节点复核）：
      - 效果区：.nrc-combat（实测两条容器特性详情页均恰为 1 个）
      - 标题：.nrc-combat-title；引导语：.nrc-combat-intro
        （intro 与 .nrc-combat-heading 同级，非其子节点）
      - 主表：.nrc-combat-grid（属 .nrc-combat 直接子节点序列）
      - 扩展区：.nrc-combat-extra[data-nrc-tag="details"] > .nrc-combat-toggle
        （标题，如「柔软咕噜球 · 可能效果」）+ .nrc-combat-extra-body > .nrc-combat-grid
        → 该 grid 是扩展区表格，必须按祖先 .nrc-combat-extra 与主表区分
      - 行：.nrc-combat-row > .nrc-combat-identity > .nrc-combat-copy >
        (.nrc-combat-label + 可选 .nrc-combat-row-note)；图标 .nrc-combat-icon img
        → label 必须单取 .nrc-combat-label：.nrc-combat-identity 的整体文本会把
          label 与 row-note 连成「柔软咕噜球 特殊对战用球」，不可用作 label
      - 效果：.nrc-combat-values > .nrc-combat-effect >
        (.nrc-combat-target 可缺失 + .nrc-combat-stat + .nrc-combat-value)
        → 一行可含多个 effect（如美妙球 = 自身增技能威力 + 对手降双攻）

    Returns:
        dict：title / intro / rows(list) / extra_title / extra_owner /
              extra_rows(list) / combat_count
    """
    soup = BeautifulSoup(html, 'html.parser')
    combats = soup.select('.nrc-combat')

    result = {
        'title': '', 'intro': '', 'rows': [],
        'extra_title': '', 'extra_owner': '', 'extra_rows': [],
        'combat_count': len(combats),
    }
    if not combats:
        return result

    combat = combats[0]
    result['title'] = _nrc_text(combat.select_one('.nrc-combat-title'))
    result['intro'] = _nrc_text(combat.select_one('.nrc-combat-intro'))

    # 主表：排除扩展区（.nrc-combat-extra）内的 grid
    for grid in combat.select('.nrc-combat-grid'):
        if grid.find_parent(class_='nrc-combat-extra') is not None:
            continue
        result['rows'].extend(_nrc_parse_combat_row(r)
                              for r in grid.select('.nrc-combat-row'))

    # 扩展区（如「柔软咕噜球 · 可能效果」）：候选池，归属 .nrc-combat-toggle 的球名
    extra = combat.select_one('.nrc-combat-extra')
    if extra:
        result['extra_title'] = _nrc_text(extra.select_one('.nrc-combat-toggle'))
        if result['extra_title']:
            result['extra_owner'] = result['extra_title'].split('·')[0].strip()
        for grid in extra.select('.nrc-combat-grid'):
            result['extra_rows'].extend(_nrc_parse_combat_row(r)
                                        for r in grid.select('.nrc-combat-row'))

    return result


def render_nrc_effect_line(effects: list) -> str:
    """把同一行的多个 effect 渲染为一句中文效果串。

    渲染规则（实测定稿）：
      - 「目标 + 项目 + 数值」直拼：自身 + 双攻、双防、速度 + +5% → 自身双攻、双防、速度+5%
      - target 缺失时只拼「项目 + 数值」（柔软咕噜球：随机获得 + 1 种效果）
      - 同一行内 target 与上一项相同则省略（对手速度-40，连击次数-2，物防-40%）
      - 多项以「，」分隔
    """
    parts = []
    prev_target = None
    for eff in effects:
        target = eff.get('target') or ''
        head = '' if (target and target == prev_target) else target
        text = f'{head}{eff.get("stat", "")}{eff.get("value", "")}'.strip()
        if text:
            parts.append(text)
        if target:
            prev_target = target
    return '，'.join(parts)


def render_nrc_feature_description(detail: dict) -> str:
    """把 parse_nrc_feature_detail 的结果渲染为 traits.description 多行文本。

    输出格式（与既有容器特性 DB 文本口径一致）：
        引导语（nrc intro 原文）
        行标题：效果串；
        行标题：效果串。
      - 行以「；」结尾，末行以「。」结尾
      - 扩展区候选池并入同名行（如「柔软咕噜球：⋯（可能效果：⋯）」），信息不丢
    """
    rows = detail.get('rows') or []
    extra_rows = detail.get('extra_rows') or []
    extra_owner = detail.get('extra_owner') or ''
    extra_text = '、'.join(render_nrc_effect_line(r.get('effects') or [])
                          for r in extra_rows)

    lines = []
    for row in rows:
        label = row.get('label') or ''
        body = render_nrc_effect_line(row.get('effects') or [])
        if label and extra_text and label == extra_owner:
            body = f'{body}（可能效果：{extra_text}）'
        if not label and not body:
            continue
        lines.append(f'{label}：{body}' if label else body)

    if not lines:
        return detail.get('intro') or ''

    parts = []
    if detail.get('intro'):
        parts.append(detail['intro'])
    for i, line in enumerate(lines):
        parts.append(line + ('。' if i == len(lines) - 1 else '；'))
    return '\n'.join(parts)


# ══════════════════════════════════════════════════════════════
# ★ nrc 精灵详情页解析器（2026-09-11 新增）
#   容器：div.nrc-pets.roco-dex[data-pet-id="pet_000004"]
#   8 面板：#rocodex-pAppear/-pInfo/-pSkill/-pReference/-pEvo/-pQuest/-pEco/-pHistory
# ══════════════════════════════════════════════════════════════

# nrc 详情页种族值 label（.roco-stat-name）→ DB 列名
# 实测 .roco-stat 顺序 = 生命/攻击/魔攻/物防/魔防/速度；
# 数值在 .roco-stat-val[data-val]（页面静态文本恒为 "0"，由 JS 回填）。
NRC_STAT_NAME_TO_KEY = {
    '生命': 'hp',
    '攻击': 'attack',
    '魔攻': 'magic_attack',
    '物防': 'defense',
    '魔防': 'magic_defense',
    '速度': 'speed',
}

# nrc 详情页技能来源（.roco-sk-card[data-source]）→ 项目 learn_method 口径
# 实测取值仅 ['level', 'blood', 'machine']（对应「自学 / 血脉 / 技能石」）
NRC_SKILL_SOURCE_MAP = {
    'level': 'level_up',
    'blood': 'bloodline',
    'machine': 'skill_stone',
}

# nrc 详情页技能来源筛选计数（.roco-fchip[data-val]）→ 语义标签
NRC_SKILL_SOURCE_LABEL = {
    'all': '全部',
    'level': '自学',
    'machine': '技能石',
    'blood': '血脉',
}


def parse_nrc_pet_detail(html: str) -> dict:
    """解析 nrc 精灵详情页（div.nrc-pets.roco-dex）全部面板。

    实测 DOM 口径（2026-09-11 定稿）：
      - 身份：.roco-ident-name (.roco-no / .roco-name)；类型：.roco-ident-types .roco-type[data-type]
      - 立绘：.roco-stage-art .roco-art[data-view]  img（1024px 原图）
      - 种族值：.roco-stat（label=.roco-stat-name，值=.roco-stat-val[data-val]）
        总和：.roco-race-total[data-val]
      - 形态：.roco-form-label（当前形态标签「迪莫 · 本来的样子」）+
        .roco-form-menu .roco-form-group（组标题 + .roco-form-opt.is-current）
      - 胶囊信息：.roco-pill（按 .roco-pill-ico img[alt] 区分 体重/身高/星光值/洛克贝/技能石/蛋组）
      - 描述：.roco-desc；特性：.roco-feature（icon/name/desc）
      - 天分：.roco-talent（name/pct/title）
      - 弱点抵抗：.roco-rel-box .roco-rel-row--weak/--resist > .roco-rel-chip[data-type]
      - 课题：.roco-quest-row[data-topic-progress-id]（roman/text/rewards）
      - 技能：.roco-sk-card[data-skill-id][data-source][data-cat][data-power][data-type]
      - 图鉴记录：#rocodex-pEco（所属图鉴）
      - 培养参考：#rocodex-pReference（modes/categories/body）
      - 进化链：#rocodex-pEvo 多分支（.roco-evo-timeline[data-branch]）内逐子节点；
        节点含 branch/sort_order/roman/name/sub/is_current/is_lord/is_last/
        bwiki_link/avatar_url/evolve_level/evolve_condition/conn_type；
        赛季历史：.roco-hist-card

    Returns:
        dict：data_id, pet_name, pokedex_no, types, stats, stats_total,
              sprite_url, head_icon_url, form_mark, form_label, form_groups,
              weight_text/height_text/star_value/review_price/skill_stone_names/egg_group,
              description, feature, talents, relations, quests, skill_source_counts,
              skills, evo_chain, catalogs, reference, history
    """
    soup = BeautifulSoup(html, 'html.parser')
    container = soup.select_one('div.nrc-pets.roco-dex')
    if not container:
        return {}

    result = {'data_id': container.get('data-pet-id', '')}

    # ── 身份：编号 / 名称 ──
    ident = container.select_one('.roco-ident-name')
    if ident:
        no_el = ident.select_one('.roco-no')
        name_el = ident.select_one('.roco-name')
        result['pokedex_no'] = int(no_el.get_text(strip=True)) if no_el and no_el.get_text(strip=True).isdigit() else None
        result['pet_name'] = name_el.get_text(strip=True) if name_el else ''
    else:
        result['pokedex_no'] = None
        result['pet_name'] = ''

    # ── 属性（data-type 中文 → 英文；data-tile 为属性索引）──
    types = []
    for t in container.select('.roco-ident-types .roco-type[data-type]'):
        cn = t.get('data-type', '')
        types.append({
            'type_cn': cn,
            'type_en': TYPE_CN_TO_EN.get(cn, cn),
            'tile': t.get('data-tile', ''),
        })
    result['types'] = types

    # ── 立绘（.roco-art[data-view]）──
    # 2026-10-29 修订：页面模板已升级为 pet/shiny/egg/fruit/model 多视图，
    # 原注释「实测仅 data-view="pet"，无异色区块」过时——长江豚等新精灵页面
    # 均带 data-view="shiny" 异色立绘，漏抓会导致 has_shiny=1 却无图。
    # 精确按 data-view 取 pet/shiny 两视图；shiny 缺块时为 None（如护主犬/迪莫）。
    result['sprite_url'] = None
    result['shiny_sprite_url'] = None
    art = (container.select_one('.roco-stage-art .roco-art[data-view="pet"] img')
           or container.select_one('.roco-stage-art .roco-art img'))
    if art:
        result['sprite_url'] = art.get('src') or art.get('data-src') or None
    shiny_art = container.select_one('.roco-stage-art .roco-art[data-view="shiny"] img')
    if shiny_art:
        result['shiny_sprite_url'] = shiny_art.get('src') or shiny_art.get('data-src') or None

    # ── 小头像（本页形态 = 进化链 is-cur 节点头像；详见 nrc_find_pet_head_icon）──
    result['head_icon_url'] = nrc_find_pet_head_icon(html)

    # ── 种族值（值在 data-val；页面文本恒为 "0"）──
    stats = {k: 0 for k in NRC_STAT_NAME_TO_KEY.values()}
    for st in container.select('.roco-stat'):
        lab = st.select_one('.roco-stat-name')
        val_el = st.select_one('.roco-stat-val')
        if not lab or not val_el:
            continue
        key = NRC_STAT_NAME_TO_KEY.get(lab.get_text(strip=True))
        if not key:
            continue
        try:
            stats[key] = int(val_el.get('data-val') or 0)
        except (TypeError, ValueError):
            stats[key] = 0
    result['stats'] = stats

    total_el = container.select_one('.roco-race-total')
    try:
        result['stats_total'] = int(total_el.get('data-val')) if total_el else 0
    except (TypeError, ValueError):
        result['stats_total'] = 0

    # ── 形态：当前形态标签 + 形态分组（本来的样子 / 首领形态 / 地区形态…）──
    label_el = container.select_one('.roco-form-label')
    result['form_label'] = label_el.get_text(strip=True) if label_el else ''

    form_groups = []
    current_group_title = ''
    for grp in container.select('.roco-form-menu .roco-form-group'):
        title_el = grp.select_one('.roco-form-group-title')
        title = title_el.get_text(strip=True) if title_el else ''
        options = []
        for opt in grp.select('.roco-form-opt'):
            is_current = 'is-current' in (opt.get('class') or [])
            a = opt.select_one('a')
            if a:
                options.append({
                    'name': (a.get('title') or a.get_text(strip=True)).strip(),
                    'is_current': is_current,
                    'bwiki_link': nrc_abs_url(a.get('href', '')),
                })
            else:
                options.append({
                    'name': opt.get_text(strip=True),
                    'is_current': is_current,
                    'bwiki_link': '',
                })
            if is_current:
                current_group_title = title
        form_groups.append({'title': title, 'options': options})
    result['form_groups'] = form_groups
    # 当前形态所属分组标题 = 旧站 form_mark 口径（如「本来的样子」「首领形态」）
    result['form_mark'] = current_group_title

    # ── 胶囊信息（体重/身高/星光值/洛克贝/技能石/蛋组）──
    result['weight_text'] = ''
    result['height_text'] = ''
    result['star_value'] = None
    result['review_price'] = None
    result['skill_stone_names'] = []
    result['egg_group'] = ''
    for pill in container.select('.roco-pill'):
        ico = pill.select_one('.roco-pill-ico img')
        alt = (ico.get('alt') or '').strip() if ico else ''
        unit_el = pill.select_one('.roco-pill-unit')
        unit = unit_el.get_text(strip=True) if unit_el else ''
        # 去掉图标与单位后的剩余文本
        txt = pill.get_text(' ', strip=True)
        if alt == '体重':
            result['weight_text'] = (pill.get_text('', strip=True).replace(unit, '').strip())
        elif alt == '身高':
            result['height_text'] = (pill.get_text('', strip=True).replace(unit, '').strip())
        elif alt == '星光值':
            m = re.search(r'(\d+)', txt)
            result['star_value'] = int(m.group(1)) if m else None
        elif alt == '洛克贝':
            m = re.search(r'(\d+)', txt)
            result['review_price'] = int(m.group(1)) if m else None
        elif alt == '技能石':
            result['skill_stone_names'] = [
                (a.get('title') or a.get_text(strip=True)).strip()
                for a in pill.select('.roco-skill-names a')
            ]
        elif alt == '蛋组':
            m = re.search(r'蛋组[:：]\s*(.+)', txt)
            result['egg_group'] = m.group(1).strip() if m else ''

    # ── 精灵描述 ──
    desc_el = container.select_one('.roco-desc')
    result['description'] = desc_el.get_text(' ', strip=True) if desc_el else ''

    # ── 特性（图标 256px 原图 + 名称 + 描述）──
    feature = None
    f_el = container.select_one('.roco-feature')
    if f_el:
        f_icon = f_el.select_one('.roco-feature-icon img')
        f_name = f_el.select_one('.roco-feature-name')
        f_desc = f_el.select_one('.roco-feature-desc')
        icon_url = (f_icon.get('src') or '') if f_icon else ''
        feature = {
            'name': f_name.get_text(strip=True) if f_name else '',
            'description': f_desc.get_text(strip=True) if f_desc else '',
            'icon_url': nrc_image_full(icon_url) or None,
            'icon_key': nrc_image_key(icon_url),
        }
    result['feature'] = feature

    # ── 天分（名称 + 概率 + 说明 tooltip）──
    talents = []
    for t in container.select('.roco-talent'):
        n = t.select_one('.roco-talent-name')
        p = t.select_one('.roco-talent-pct')
        talents.append({
            'name': n.get_text(strip=True) if n else '',
            'pct': p.get_text(strip=True) if p else '',
            'title': t.get('title', '') or '',
        })
    result['talents'] = talents

    # ── 弱点 / 抵抗（.roco-rel-row--weak ×2 / --resist ×0.5）──
    relations = {'weak': [], 'resist': []}
    for row in container.select('.roco-rel-row'):
        classes = row.get('class') or []
        badge = row.select_one('.roco-rel-badge')
        chips = [
            {'type_cn': c.get('data-type', ''), 'type_en': TYPE_CN_TO_EN.get(c.get('data-type', ''), '')}
            for c in row.select('.roco-rel-chip[data-type]')
        ]
        if 'roco-rel-row--weak' in classes:
            relations['weak'] = chips
            relations['weak_badge'] = badge.get_text(strip=True) if badge else ''
        elif 'roco-rel-row--resist' in classes:
            relations['resist'] = chips
            relations['resist_badge'] = badge.get_text(strip=True) if badge else ''
    result['relations'] = relations

    # ── 课题（.roco-quest-row）──
    quests = []
    for q in container.select('.roco-quest-row'):
        roman = q.select_one('.roco-quest-roman')
        text = q.select_one('.roco-quest-text')
        rewards = []
        for rew in q.select('.roco-quest-rew'):
            ico = rew.select_one('.roco-quest-rew-ico img')
            num = rew.select_one('.roco-quest-rew-num')
            num_txt = num.get_text(strip=True) if num else ''
            m = re.search(r'x?\s*(\d+)', num_txt)
            rewards.append({
                'name': (ico.get('alt') or '').strip() if ico else '',
                'amount': int(m.group(1)) if m else None,
            })
        quests.append({
            'topic_progress_id': q.get('data-topic-progress-id', ''),
            'roman': roman.get_text(strip=True) if roman else '',
            'text': text.get_text(strip=True) if text else '',
            'rewards': rewards,
        })
    result['quests'] = quests

    # ── 技能来源筛选计数（.roco-fchip；data-val=all/level/machine/blood 之外还有属性/分类 chip，需过滤）──
    source_counts = {}
    for chip in container.select('#rocodex-pSkill .roco-fchip'):
        val = chip.get('data-val', '')
        if val not in NRC_SKILL_SOURCE_LABEL:
            continue
        # data-val=all 在「来源段 / 属性段 / 威力段」会重复出现，
        # 来源段最先渲染，取首次出现即可（后续段会把计数覆盖成 0 或错误的数值）
        if val in source_counts:
            continue
        cnt = re.search(r'(\d+)', chip.get_text(' ', strip=True))
        source_counts[val] = int(cnt.group(1)) if cnt else 0
    result['skill_source_counts'] = source_counts

    # ── 技能列表（.roco-sk-card）──
    skills = []
    for card in container.select('.roco-sk-card'):
        name_el = card.select_one('.roco-sk-name')
        if not name_el:
            continue
        ico = card.select_one('.roco-sk-ico img')
        cost_el = card.select_one('.roco-sk-cost')
        cost = None
        if cost_el:
            m = re.search(r'(\d+)', cost_el.get_text(' ', strip=True))
            cost = int(m.group(1)) if m else None
        lv_el = card.select_one('.roco-sk-lv')
        lv = None
        if lv_el:
            m = re.search(r'(\d+)', lv_el.get_text(strip=True))
            lv = int(m.group(1)) if m else None
        d_el = card.select_one('.roco-sk-card-desc')
        cat_raw = card.get('data-cat', '')
        type_cn = card.get('data-type', '')
        skills.append({
            'skill_data_id': card.get('data-skill-id', ''),
            'name': name_el.get_text(strip=True),
            'category_raw': cat_raw,
            'category': SKILL_CATEGORY_MAP.get(cat_raw, 'status'),
            'source': card.get('data-source', ''),
            'learn_method': NRC_SKILL_SOURCE_MAP.get(card.get('data-source', ''), 'level_up'),
            'type_cn': type_cn,
            'type': TYPE_CN_TO_EN.get(type_cn, ''),
            'power': int(card.get('data-power') or 0),
            'cost': cost,
            'learn_level': lv,
            'quest': card.get('data-quest', '') or '',
            'description': d_el.get_text(strip=True) if d_el else '',
            'icon_url': nrc_image_full(ico.get('src') or '') if ico else None,
        })
    result['skills'] = skills

    # ── 进化链（#rocodex-pEvo）──
    # 多分支结构：面板内每个 `.roco-evo-timeline[data-branch]` 为一条分支，
    # 其直接子节点依次为 `.roco-evo-group-name`（分支标题，跳过）、
    # `.roco-evo-node`（形态）与 `.roco-evo-conn`（入向连接器条件），交替出现。
    # 连接器条件归属「其后的节点」= 上一形态 → 该节点的进化条件。
    # 故必须按 timeline 逐子节点遍历，不能用扁平 `select('.roco-evo-node')`（会丢分支与条件）。
    evo = []
    panel = container.select_one('#rocodex-pEvo')
    if panel:
        for tl in panel.select('.roco-evo-timeline'):
            try:
                branch = int(tl.get('data-branch') or 0)
            except (TypeError, ValueError):
                branch = 0
            order = 0
            pending_level = ''
            pending_cond = ''
            pending_conn_type = ''
            for child in tl.find_all(recursive=False):
                classes = child.get('class') or []
                if 'roco-evo-group-name' in classes:
                    continue
                if 'roco-evo-conn' in classes:
                    pending_conn_type = (
                        'lord' if 'roco-evo-conn-lord' in classes else 'normal'
                    )
                    pending_level, pending_cond = _parse_evo_conn_text(
                        _evo_conn_text(child)
                    )
                    continue
                if 'roco-evo-node' not in classes:
                    continue
                card = child.select_one('.roco-evo-card')
                name_main = child.select_one('.roco-evo-name-main')
                name_sub = child.select_one('.roco-evo-name-sub')
                av = child.select_one('.roco-evo-avatar img')
                # 异色小头像（2026-10-29 补抓）：节点头像容器内为
                # roco-avatar-look[look] 双 span（normal/is-on + shiny），
                # 2 阶家族页面共 4 张小头像（用户口径：2 阶段，原色加异色）。
                shiny_av = child.select_one(
                    '.roco-evo-avatar [data-avatar-look="shiny"] img')
                a = name_main.select_one('a') if name_main else None
                src = (av.get('src') or av.get('data-src') or '') if av else ''
                shiny_src = ((shiny_av.get('src') or shiny_av.get('data-src') or '')
                             if shiny_av else '')
                evo.append({
                    'branch': branch,
                    'sort_order': order,
                    'roman': child.get('data-roman', ''),
                    'name': name_main.get_text(strip=True) if name_main else '',
                    'sub': name_sub.get_text(strip=True) if name_sub else '',
                    'is_current': bool(card and 'is-cur' in (card.get('class') or [])),
                    'is_lord': 'is-lord' in classes,
                    'is_last': 'is-last' in classes,
                    'bwiki_link': nrc_abs_url(a.get('href', '')) if a else '',
                    'avatar_url': nrc_image_full(src) if src else None,
                    'shiny_avatar_url': (nrc_image_full(shiny_src)
                                         if shiny_src else None),
                    # 入向进化条件（该形态相对上一形态的进化要求）
                    'evolve_level': pending_level,
                    'evolve_condition': pending_cond,
                    'conn_type': pending_conn_type,
                })
                order += 1
                pending_level = ''
                pending_cond = ''
                pending_conn_type = ''
    result['evo_chain'] = evo

    # ── 图鉴记录（所属图鉴：#rocodex-pEco）──
    # 注意：不能因为 block 内含 .roco-subhead（「图鉴记录」标题）就跳过，
    # 标题与「所属图鉴：…」正文同处一个 .roco-eco-block，需整体取文本再正则提取。
    catalogs = []
    eco = container.select_one('#rocodex-pEco')
    if eco:
        for block in eco.select('.roco-eco-block'):
            text = block.get_text(' ', strip=True)
            m = re.search(r'所属图鉴[:：]\s*(.+)', text)
            if m:
                catalogs = [c.strip() for c in re.split(r'[、,，]', m.group(1)) if c.strip()]
    result['catalogs'] = catalogs

    # ── 培养参考（#rocodex-pReference：modes / categories / body）──
    reference = {'modes': [], 'categories': [], 'bodies': {}}
    ref = container.select_one('#rocodex-pReference')
    if ref:
        for m in ref.select('.roco-reference-mode[data-reference-mode]'):
            reference['modes'].append({
                'mode': m.get('data-reference-mode', ''),
                'label': m.get_text(strip=True),
            })
        for c in ref.select('.roco-reference-category[data-reference-category]'):
            reference['categories'].append({
                'category': c.get('data-reference-category', ''),
                'label': c.get_text(strip=True),
            })
        for body in ref.select('.roco-reference-body[data-reference-body]'):
            mode = body.get('data-reference-body', '')
            cards = {}
            for card in body.select('.roco-reference-card[data-reference-chart]'):
                chart = card.get('data-reference-chart', '')
                rows = []
                for r in card.select('.roco-reference-row'):
                    rn = r.select_one('.roco-reference-name')
                    rv = r.select_one('.roco-reference-value')
                    if not rn:
                        continue
                    rows.append({
                        'name': rn.get_text(strip=True),
                        'value': rv.get_text(strip=True) if rv else '',
                        'is_leading': 'is-leading' in (r.get('class') or []),
                    })
                cards[chart] = rows
            reference['bodies'][mode] = cards
    result['reference'] = reference

    # ── 赛季历史（.roco-hist-card）──
    history = []
    for hc in container.select('.roco-hist-card'):
        season = hc.select_one('.roco-hist-season')
        date = hc.select_one('.roco-hist-date')
        rows = []
        for r in hc.select('.roco-hist-row'):
            tag = r.select_one('.roco-hist-tag')
            key = r.select_one('.roco-hist-key')
            field = r.select_one('.roco-hist-field')
            before = r.select_one('.roco-hist-before')
            after = r.select_one('.roco-hist-after')
            rows.append({
                'tag': tag.get_text(strip=True) if tag else '',
                'key': key.get_text(strip=True) if key else '',
                'field': field.get_text(strip=True) if field else '',
                'before': before.get_text(strip=True) if before else '',
                'after': after.get_text(strip=True) if after else '',
            })
        history.append({
            'season': season.get_text(strip=True) if season else '',
            'date': date.get_text(strip=True) if date else '',
            'rows': rows,
        })
    result['history'] = history

    return result


# ══════════════════════════════════════════════════════════════
# nrc 详情页「S5 新模板」（sd-p-*）解析
# ══════════════════════════════════════════════════════════════
# 背景（2026-11-01）：nrc 站把 S5 精灵详情页整体换成新模板，容器由
# `div.nrc-pets.roco-dex` 变为 `div.sd-page.sd-p-page.roco-dex`，子元素类名由
# `roco-*` 全量替换为 `sd-p-*`（实测 190 个 sd 类 / 14 个残留 roco 类）。
# 旧解析器 parse_nrc_pet_detail 对新页面返回 {}，导致 update_bwiki_data 阶段 2
# 27/27 回退旧站、技能仅识别 1 条（应为 28）。
#
# 本函数输出与 parse_nrc_pet_detail **完全同构**，下游 _build_nrc_pet_data 零改动。
# 新模板反而更结构化：技能卡直接携带 data-power / data-energy / data-category /
# data-source / data-level / data-sd-p-skill，无需从文本抠取。
#
# 已知差异（新模板不提供，返回空值 → 下游 None 不覆盖 DB）：
#   star_value / review_price（页面无「星光值」「洛克贝」字样）
#   talents（无天分区块）、form_groups / form_label / form_mark（无形态切换菜单，
#   形态归由图鉴卡 npc-card 的 data-form 提供）
SD_SKILL_ID_RE = re.compile(r'skill_\d+')
SD_TYPE_TILE_RE = re.compile(r'Type_(\d+)\.png')


def _sd_type_cn(raw) -> str:
    """属性文本归一：nrc 详情页用「幽系」，映射表键为「幽」。"""
    s = (raw or '').strip()
    return s[:-1] if s.endswith('系') else s


def parse_sd_pet_detail(html: str) -> dict:
    """解析 nrc S5 新模板精灵详情页（div.sd-page.roco-dex）。

    与 parse_nrc_pet_detail 同构；调用方可按「旧解析器返回空再试本函数」串接。

    DOM 口径（2026-11-01 实测 小剪影/影子剪纸/滴溜豚/滴廿豚/阿瓦鲨 等）：
      - 身份：.sd-p-number（编号）/ .sd-p-name（名称）；容器 data-pet-id
      - 属性：.sd-p-header-types .sd-type（img[alt] 或 span 文本，形如「幽系」）
      - 立绘：.sd-p-art-view[data-sd-p-view=normal|shiny] img
      - 小头像：.sd-p-avatar-normal img（兜底进化链 is-current 节点头像）
      - 种族值：.sd-p-stat（.sd-p-stat-label + .sd-p-stat-number），总和 .sd-p-total-number
      - 身高/体重：.sd-p-measure（.sd-p-measure-label 身高/体重 + .sd-p-measure-value 带单位）
      - 蛋组：.sd-p-facts .sd-p-fact（.sd-p-label + .sd-p-value）
      - 描述：.sd-p-biography .sd-p-description
      - 特性：.sd-p-trait（.sd-p-trait-name / .sd-p-trait-description / .sd-p-trait-icon img）
      - 系别克制：.sd-p-relation-group[data-direction] > .sd-p-relation-row[data-multiplier]
      - 课题：.sd-p-topic[data-topic-progress-id]（.sd-p-topic-number/text + .sd-p-reward）
      - 技能：.sd-p-skill-card[data-name][data-power][data-energy][data-category]
               [data-source][data-level][data-type][data-sd-p-skill]
      - 进化：.sd-p-evo-node[data-roman]（.sd-p-evo-card.is-current / 头像 / 名称 / 条件）
      - 技能石：.sd-p-stone-copy a[title]

    Returns:
        dict：与 parse_nrc_pet_detail 同键（见该函数 docstring）。未命中返回 {}。
    """
    soup = BeautifulSoup(html, 'html.parser')
    container = soup.select_one('div.sd-page.roco-dex')
    if not container:
        return {}

    result = {'data_id': container.get('data-pet-id', '')}

    # ── 身份：编号 / 名称 ──
    no_el = container.select_one('.sd-p-number')
    name_el = container.select_one('.sd-p-name')
    no_text = no_el.get_text(strip=True) if no_el else ''
    result['pokedex_no'] = int(no_text) if no_text.isdigit() else None
    result['pet_name'] = name_el.get_text(strip=True) if name_el else ''

    # ── 属性（文本形如「幽系」，去「系」后缀后映射英文枚举）──
    types = []
    for sp in container.select('.sd-p-header-types .sd-type'):
        img = sp.select_one('img')
        cn = _sd_type_cn((img.get('alt') if img else '') or sp.get_text(strip=True))
        if not cn:
            continue
        tile = ''
        if img:
            m = SD_TYPE_TILE_RE.search(img.get('src') or '')
            tile = m.group(1) if m else ''
        types.append({'type_cn': cn, 'type_en': TYPE_CN_TO_EN.get(cn, cn), 'tile': tile})
    result['types'] = types

    # ── 立绘（normal / shiny 两视图）──
    result['sprite_url'] = None
    result['shiny_sprite_url'] = None
    art = container.select_one('.sd-p-art-view[data-sd-p-view="normal"] img')
    if art and art.get('src'):
        result['sprite_url'] = nrc_image_full(art.get('src'))
    shiny_art = container.select_one('.sd-p-art-view[data-sd-p-view="shiny"] img')
    if shiny_art and shiny_art.get('src'):
        result['shiny_sprite_url'] = nrc_image_full(shiny_art.get('src'))

    # ── 小头像（本页形态；兜底进化链 is-current 节点）──
    head_icon = None
    av = container.select_one('.sd-p-avatar-normal img')
    if av and (av.get('src') or av.get('data-src')):
        head_icon = nrc_image_full(av.get('src') or av.get('data-src'))
    if not head_icon:
        cur = container.select_one('.sd-p-evo-card.is-current .sd-p-evo-avatar img')
        if cur and (cur.get('src') or cur.get('data-src')):
            head_icon = nrc_image_full(cur.get('src') or cur.get('data-src'))
    result['head_icon_url'] = head_icon

    # ── 种族值（新模板标签为「物攻」，旧模板为「攻击」，独立映射）──
    sd_stat_map = {
        '生命': 'hp',
        '物攻': 'attack',
        '魔攻': 'magic_attack',
        '物防': 'defense',
        '魔防': 'magic_defense',
        '速度': 'speed',
    }
    stats = {k: 0 for k in sd_stat_map.values()}
    for st in container.select('.sd-p-stat'):
        lab = st.select_one('.sd-p-stat-label')
        val_el = st.select_one('.sd-p-stat-number')
        if not lab or not val_el:
            continue
        key = sd_stat_map.get(lab.get_text(strip=True))
        if not key:
            continue
        digits = re.sub(r'\D', '', val_el.get_text(strip=True))
        stats[key] = int(digits) if digits else 0
    result['stats'] = stats

    total_el = container.select_one('.sd-p-total-number')
    total_digits = re.sub(r'\D', '', total_el.get_text(strip=True)) if total_el else ''
    result['stats_total'] = int(total_digits) if total_digits else sum(stats.values())

    # ── 新模板无形态切换菜单：形态归由图鉴卡 npc-card 提供 ──
    result['form_label'] = ''
    result['form_mark'] = ''
    result['form_groups'] = []

    # ── 身高 / 体重（value 自带单位，如 "0.45~0.68M" / "0.27~0.9KG"）──
    result['weight_text'] = ''
    result['height_text'] = ''
    for m in container.select('.sd-p-measure'):
        lab = m.select_one('.sd-p-measure-label')
        val = m.select_one('.sd-p-measure-value')
        if not lab or not val:
            continue
        label = lab.get_text(strip=True)
        text = val.get_text(strip=True)
        if '身高' in label:
            result['height_text'] = text
        elif '体重' in label:
            result['weight_text'] = text

    # ── 星光值 / 洛克贝 / 技能石 / 蛋组 ──
    # 新模板无星光值、洛克贝区块（页面零命中）→ 保持 None，下游不覆盖 DB。
    result['star_value'] = None
    result['review_price'] = None
    result['egg_group'] = ''
    for fact in container.select('.sd-p-facts .sd-p-fact'):
        lab = fact.select_one('.sd-p-label')
        val = fact.select_one('.sd-p-value')
        if not lab or not val:
            continue
        if '蛋组' in lab.get_text(strip=True):
            result['egg_group'] = val.get_text(strip=True)
    result['skill_stone_names'] = [
        (a.get('title') or a.get_text(strip=True)).strip()
        for a in container.select('.sd-p-stone-copy a')
        if a.get('title') or a.get_text(strip=True)
    ]

    # ── 描述 ──
    desc_el = container.select_one('.sd-p-biography .sd-p-description') \
        or container.select_one('.sd-p-description')
    result['description'] = desc_el.get_text(' ', strip=True) if desc_el else ''

    # ── 特性（名称 + 描述 + 图标）──
    feature = None
    f_el = container.select_one('.sd-p-trait')
    if f_el:
        f_name = f_el.select_one('.sd-p-trait-name')
        f_desc = f_el.select_one('.sd-p-trait-description')
        f_icon = f_el.select_one('.sd-p-trait-icon img')
        icon_src = (f_icon.get('src') or '') if f_icon else ''
        feature = {
            'name': f_name.get_text(strip=True) if f_name else '',
            'description': f_desc.get_text(strip=True) if f_desc else '',
            'icon_url': nrc_image_full(icon_src) or None,
            'icon_key': nrc_image_key(icon_src),
        }
    result['feature'] = feature

    # ── 天分（新模板无该区块）──
    result['talents'] = []

    # ── 系别克制（data-multiplier 区分弱点 >1 / 抵抗 <1；取防守方向）──
    relations = {'weak': [], 'resist': []}
    for group in container.select('.sd-p-relation-group'):
        direction = group.get('data-direction', '')
        if direction not in ('', 'defense'):
            continue
        for row in group.select('.sd-p-relation-row'):
            try:
                mult = float(row.get('data-multiplier') or 0)
            except (TypeError, ValueError):
                mult = 0.0
            chips = []
            for sp in row.select('.sd-type'):
                img = sp.select_one('img')
                cn = _sd_type_cn((img.get('alt') if img else '') or sp.get_text(strip=True))
                if cn:
                    chips.append({'type_cn': cn, 'type_en': TYPE_CN_TO_EN.get(cn, '')})
            if mult > 1:
                relations['weak'] = chips
            elif 0 < mult < 1:
                relations['resist'] = chips
    result['relations'] = relations

    # ── 课题（罗马序号 + 文本 + 奖励）──
    quests = []
    for q in container.select('.sd-p-topic[data-topic-progress-id]'):
        roman = q.select_one('.sd-p-topic-number')
        text = q.select_one('.sd-p-topic-text')
        rewards = []
        for r in q.select('.sd-p-reward'):
            r_name = r.select_one('.sd-p-reward-name')
            r_cnt = r.select_one('.sd-p-reward-count')
            rewards.append({
                'name': r_name.get_text(strip=True) if r_name else '',
                'amount': r_cnt.get_text(strip=True) if r_cnt else '',
            })
        quests.append({
            'roman': roman.get_text(strip=True) if roman else '',
            'text': text.get_text(strip=True) if text else '',
            'rewards': rewards,
        })
    result['quests'] = quests

    # ── 技能列表（结构化 data-* 直接可读）──
    skills = []
    for card in container.select('.sd-p-skill-card'):
        nm = (card.get('data-name') or '').strip()
        if not nm:
            nm_el = card.select_one('.sd-p-skill-name')
            nm = nm_el.get_text(strip=True) if nm_el else ''
        if not nm:
            continue
        cat_raw = card.get('data-category', '')
        type_cn = _sd_type_cn(card.get('data-type', ''))
        src = card.get('data-source', '')
        desc_el = card.select_one('.sd-p-skill-description')
        desc = desc_el.get_text(' ', strip=True) if desc_el else ''
        if not desc:
            search = card.get('data-search', '') or ''
            desc = search[len(nm):].strip() if search.startswith(nm) else search
        ico = card.select_one('.sd-p-skill-icon img')
        sid_m = SD_SKILL_ID_RE.search(card.get('data-sd-p-skill', '') or '')
        power_txt = re.sub(r'\D', '', str(card.get('data-power') or ''))
        cost_txt = re.sub(r'\D', '', str(card.get('data-energy') or ''))
        lv_txt = re.sub(r'\D', '', str(card.get('data-level') or ''))
        skills.append({
            'skill_data_id': sid_m.group(0) if sid_m else '',
            'name': nm,
            'category_raw': cat_raw,
            'category': SKILL_CATEGORY_MAP.get(cat_raw, 'status'),
            'source': src,
            'learn_method': NRC_SKILL_SOURCE_MAP.get(src, 'level_up'),
            'type_cn': type_cn,
            'type': TYPE_CN_TO_EN.get(type_cn, ''),
            'power': int(power_txt) if power_txt else 0,
            'cost': int(cost_txt) if cost_txt else None,
            'learn_level': int(lv_txt) if lv_txt else None,
            'quest': '',
            'description': desc,
            'icon_url': nrc_image_full(ico.get('src') or '') if ico else None,
        })
    result['skills'] = skills

    counts = {}
    for sk in skills:
        counts[sk['source']] = counts.get(sk['source'], 0) + 1
    result['skill_source_counts'] = counts

    # ── 进化链（单链多节点，节点自带 data-roman 与条件）──
    nodes = container.select('.sd-p-evo-node')
    evo = []
    for order, node in enumerate(nodes):
        card = node.select_one('.sd-p-evo-card')
        name_main = node.select_one('.sd-p-evo-name-main')
        name_sub = node.select_one('.sd-p-evo-name-sub')
        av = node.select_one('.sd-p-evo-avatar img')
        cond = node.select_one('.sd-p-evo-condition')
        a = name_main.select_one('a') if name_main else None
        src = (av.get('src') or av.get('data-src') or '') if av else ''
        evo.append({
            'branch': 0,
            'sort_order': order,
            'roman': node.get('data-roman', ''),
            'name': name_main.get_text(strip=True) if name_main else '',
            'sub': name_sub.get_text(strip=True) if name_sub else '',
            'is_current': bool(card and 'is-current' in (card.get('class') or [])),
            'is_lord': 'is-lord' in (node.get('class') or []),
            'is_last': order == len(nodes) - 1,
            'bwiki_link': nrc_abs_url(a.get('href', '')) if a else '',
            'avatar_url': nrc_image_full(src) if src else None,
            'shiny_avatar_url': None,
            'evolve_level': '',
            'evolve_condition': cond.get_text(strip=True) if cond else '',
            'conn_type': '',
        })
    result['evo_chain'] = evo

    # ── 图鉴记录 / 培养参考 / 赛季历史：新模板结构不同，暂不采集 ──
    result['catalogs'] = []
    result['reference'] = None
    result['history'] = []

    return result


def _evo_conn_text(conn_el) -> str:
    """取进化链连接器的条件文本。

    宿主 = `.roco-evo-conn > .roco-evo-conn-pill > span`，其中带
    `roco-evo-conn-dot` 的 span 是纯装饰圆点，必须排除。
    """
    pill = conn_el.select_one('.roco-evo-conn-pill')
    if not pill:
        return ''
    for span in pill.find_all('span'):
        if 'roco-evo-conn-dot' in (span.get('class') or []):
            continue
        text = span.get_text(strip=True)
        if text:
            return text
    return ''


def _parse_evo_conn_text(text: str) -> tuple:
    """进化链连接器文本 → (evolve_level, evolve_condition)。

    实测（626 页全量）仅两类形态：
      - 普通进化：`LV{等级} {条件}`（条件可缺省），如 `LV20 进化` / `LV40 血脉[恶]`；
      - 首领化：无等级，恒为 `通过…首领化`，如 `通过钻石蜗的信物首领化`。
    归一化口径对齐旧站：等级统一为 `Lv.{n}`（大写 LV → Lv.）；
    条件恰为 `进化` 时归为空串（纯等级进化，无附加条件）。
    """
    text = (text or '').strip()
    m = re.match(r'^[Ll][Vv](\d+)\s*(.*)$', text)
    if m:
        cond = m.group(2).strip()
        if cond == '进化':
            cond = ''
        return f'Lv.{int(m.group(1))}', cond
    return '', text


def nrc_find_pet_head_icon(html: str) -> Optional[str]:
    """从 nrc 详情页提取「本页形态」的小头像（原图，128px）。

    修正（2026-09-13）：原实现取 `.roco-pet-nav-avatar`（顶部导航头像），
    实测该处头像属于相邻 / 旁支形态，与本页形态不符
    （如「翠顶夫人」页取到 蓝珠天鹅 / 黑羽夫人），故 100% 取错。
    正解 = `#rocodex-pEvo` 中 `.roco-evo-card.is-cur`（is-cur 标记本页形态）下的头像。
    多分支页 is-cur 可 >1（同一形态出现在多条分支），任取其一即可。
    无 is-cur 时返回 None，交由调用方以图鉴卡 head_icon_url 兜底。
    """
    soup = BeautifulSoup(html, 'html.parser')
    img = soup.select_one('#rocodex-pEvo .roco-evo-card.is-cur .roco-evo-avatar img')
    if img:
        src = img.get('src') or img.get('data-src') or ''
        if src:
            return nrc_image_full(src)
    return None


def nrc_find_skill_icons(html: str) -> dict:
    """从 nrc 详情页提取技能图标（按 nrc 技能 id 字符串索引）。

    与旧站 find_skill_icons（按 int Skill_数字 索引）不同：
    nrc 技能卡带 data-skill-id（如 'skill_000451'），故按该字符串索引。
    Returns: {'skill_000451': full_url, ...}
    """
    soup = BeautifulSoup(html, 'html.parser')
    icons = {}
    for card in soup.select('.roco-sk-card[data-skill-id]'):
        sid = card.get('data-skill-id', '')
        img = card.select_one('.roco-sk-ico img')
        if sid and img:
            src = img.get('src') or img.get('data-src') or ''
            if src:
                icons[sid] = nrc_image_full(src)
    return icons


def nrc_find_pet_sprites(html: str) -> dict:
    """从 nrc 详情页提取立绘（.roco-stage-art .roco-art[data-view]）。

    Returns: {'url': full_url_or_None, 'shiny_url': full_url_or_None}
    （实测 nrc 详情页仅有 data-view="pet"，无异色区块 → shiny_url 恒为 None）
    """
    soup = BeautifulSoup(html, 'html.parser')
    result = {'url': None, 'shiny_url': None}
    for art in soup.select('.roco-stage-art .roco-art[data-view]'):
        view = art.get('data-view', '')
        img = art.select_one('img')
        if not img:
            continue
        src = img.get('src') or img.get('data-src') or ''
        if not src:
            continue
        if view == 'shiny':
            if not result['shiny_url']:
                result['shiny_url'] = nrc_image_full(src)
        elif not result['url']:
            result['url'] = nrc_image_full(src)
    return result


# 纯伤害技能描述白名单（无额外效果判定）——旧站 parse_skills_from_html
# 与 nrc normalize_nrc_skill 共用同一份口径，避免两处判定漂移。
PURE_DAMAGE_TEXTS = frozenset({
    '对敌方精灵造成物理伤害。',
    '对敌方精灵造成魔法伤害。',
    '造成物伤。',
    '造成魔伤。',
})


def derive_skill_flags(description: str) -> tuple:
    """从技能描述推导三个派生标记（旧站 / nrc 两路技能解析共用）。

    判定口径完全沿用旧站 parse_skills_from_html：
      - has_effects：描述为空或命中纯伤害白名单 → 0，否则 1
      - transmission：描述含「传动1/2/3」→ 取该数字，否则 0
      - has_burst：描述含「迸发」→ 1，否则 0

    Returns:
        (has_effects, transmission, has_burst)
    """
    desc = description or ''
    has_effects = 0 if (not desc or desc in PURE_DAMAGE_TEXTS) else 1
    m = re.search(r'传动([123])', desc)
    transmission = int(m.group(1)) if m else 0
    has_burst = 1 if '迸发' in desc else 0
    return has_effects, transmission, has_burst


def normalize_nrc_skill(sk: dict) -> dict:
    """把 nrc 详情页技能卡（parse_nrc_pet_detail.skills 元素）归一化为旧站技能口径。

    旧站 parse_skills_from_html 输出键（下游 diff_skills / write_to_db 依赖）：
      name, type, category, cost_base, power_type, power_value, description,
      learn_method, learn_level, icon_url, has_effects, transmission, has_burst。
    nrc 卡片字段映射：
      cost → cost_base；power → power_value（>0 时 power_type='fixed'）；
      data-cat → category（已在 parse_nrc_pet_detail 内完成）；
      data-source → learn_method（已在 parse_nrc_pet_detail 内完成）。
    has_effects / transmission / has_burst 由 derive_skill_flags 从描述推导。

    Args:
        sk: parse_nrc_pet_detail 返回的 skills 元素。

    Returns:
        旧站口径的技能 dict（额外保留 skill_data_id，供后续需要时消费）。
    """
    desc = sk.get('description', '') or ''
    has_effects, transmission, has_burst = derive_skill_flags(desc)
    power = sk.get('power') or 0
    return {
        'name': sk.get('name', ''),
        'type': sk.get('type', ''),
        'category': sk.get('category', 'status'),
        'cost_base': sk.get('cost') or 0,
        'power_type': 'fixed' if power > 0 else None,
        'power_value': power if power > 0 else None,
        'description': desc,
        'learn_method': sk.get('learn_method', 'level_up'),
        'learn_level': sk.get('learn_level'),
        'icon_url': sk.get('icon_url'),
        'has_effects': has_effects,
        'transmission': transmission,
        'has_burst': has_burst,
        # nrc 追加：技能数据 ID（pet_xxx 详情页 data-skill-id，后续可作稳定键）
        'skill_data_id': sk.get('skill_data_id', ''),
    }


def parse_skills_from_html(html: str) -> list:
    """从渲染 HTML 中解析技能完整信息。

    HTML 结构：每个技能在 <div class="skill-single"> 中，
    通过 data-param1/2/3 属性提供学习方式/分类/系别，
    内部 span/img 提供耗能、威力、描述、图标等。

    Returns: list of dict，每个 dict 包含：
        name, type, category, cost_base, power_type, power_value,
        description, learn_method, learn_level, icon_url
    """
    soup = BeautifulSoup(html, 'html.parser')
    skills = []

    for div in soup.find_all('div', class_='skill-single'):
        # data-param 属性（最可靠的数据源）
        learn_method_raw = div.get('data-param1', '')
        category_raw = div.get('data-param2', '')
        type_raw = div.get('data-param3', '')

        # 技能名称
        name_tag = div.find('span', class_='skill-name')
        if not name_tag:
            continue
        name = name_tag.get_text(strip=True)

        # 映射
        category = SKILL_CATEGORY_MAP.get(category_raw, 'status')
        type_en = TYPE_CN_TO_EN.get(type_raw, type_raw)
        learn_method = SKILL_LEARN_METHOD_MAP.get(learn_method_raw, 'level_up')

        # 技能图标 URL（从 img 的 src/srcset 中匹配 Skill_数字.png）
        icon_url = None
        for img in div.find_all('img'):
            srcset = img.get('srcset', '')
            if srcset:
                urls = re.findall(r'(https://[^\s]+Skill_\d+\.png[^\s]*)', srcset)
                if urls:
                    icon_url = thumb_to_full(urls[0])
                    break
            src = img.get('src', '')
            if src and re.search(r'Skill_\d+\.png', src):
                icon_url = thumb_to_full(src)
                break

        # 耗能和威力：从 skill-head-typelist 的直接子 span 解析
        cost_base = 0
        power_type = None
        power_value = None
        typelist = div.find('div', class_='skill-head-typelist')
        if typelist:
            direct_spans = typelist.find_all('span', recursive=False)
            # 结构：4个 typename 标签 + 4个值 span
            # 值 span 顺序：耗能(imgtext-row), 分类(img), 系别(img), 威力(text)
            if len(direct_spans) >= 8:
                # 耗能：imgtext-row 内的 span 文本
                cost_span = direct_spans[4].find('span')
                if cost_span:
                    try:
                        cost_base = int(cost_span.get_text(strip=True))
                    except ValueError:
                        pass
                # 威力：最后一个 span 的文本
                power_text = direct_spans[7].get_text(strip=True)
                if power_text:
                    try:
                        power_value = int(power_text)
                        if category in ('physical', 'magical'):
                            power_type = 'fixed'
                        elif category == 'defense':
                            power_type = 'fixed'
                        else:
                            power_type = 'fixed'
                    except ValueError:
                        pass

        # 技能描述
        desc_tag = div.find('div', class_='skill-desc-atk')
        description = desc_tag.get_text(strip=True) if desc_tag else ''

        # 学习等级
        learn_level = None
        source_tag = div.find('div', class_='skill-source')
        if source_tag:
            source_text = source_tag.get_text(strip=True)
            level_match = re.search(r'Lv\.(\d+)', source_text)
            if level_match:
                learn_level = int(level_match.group(1))

        # ── 派生标记（has_effects / transmission / has_burst）──
        # 判定口径抽到 derive_skill_flags（与 nrc 技能归一化共用，避免漂移）。
        has_effects, transmission, has_burst = derive_skill_flags(description)

        skills.append({
            'name': name,
            'type': type_en,
            'category': category,
            'cost_base': cost_base,
            'power_type': power_type,
            'power_value': power_value,
            'description': description,
            'learn_method': learn_method,
            'learn_level': learn_level,
            'icon_url': icon_url,
            'has_effects': has_effects,
            'transmission': transmission,
            'has_burst': has_burst,
        })

    return skills


def find_pet_sprites(html: str) -> dict:
    """从页面 HTML 中提取精灵立绘 URL。

    匹配策略（逐级放宽）：
    1. JL_ 前缀的立绘（最常见，迪莫系）
    2. 大尺寸缩略图（480px/720px），排除技能/头像/血脉/属性图标
    3. 异色 = 含 '_yise' 的文件名

    Returns: {'url': full_url, 'shiny_url': full_url_or_None}
    """
    result = {'url': None, 'shiny_url': None}

    # ── 策略1: JL_ 前缀（标准立绘命名）──
    jl_pattern = re.compile(
        r'src="(https://patchwiki\.biligame\.com/images/rocom/thumb/'
        r'[^"]+/(?:\d+)px-JL_[^"]+\.png)"'
    )
    for m in jl_pattern.finditer(html):
        url = m.group(1)
        thumb_name = url.rsplit('/', 1)[-1]
        if '_yise' in thumb_name.lower():
            if not result['shiny_url']:
                result['shiny_url'] = thumb_to_full(url)
        else:
            if not result['url']:
                result['url'] = thumb_to_full(url)

    # ── 策略2: 大尺寸缩略图（兼容非标准命名）──
    # 匹配 480px/720px/960px 的图片，排除 Skill_/Head_/Feature_/图标
    if not result['url'] or not result['shiny_url']:
        large_pattern = re.compile(
            r'src="(https://patchwiki\.biligame\.com/images/rocom/thumb/'
            r'[^"]+/((?:480|720|960)px-[^"]+\.png))"'
        )
        for m in large_pattern.finditer(html):
            url = m.group(1)
            name = m.group(2)
            # 排除非立绘类型
            name_lower = name.lower()
            if any(kw in name_lower for kw in (
                    'skill_', 'head_', 'feature_', 'logo_', 'icon',
                    'btn', '按钮',
            )):
                continue
            # 排除属性/数值图标（文件名含"图标"）
            if '图标' in name_lower:
                continue

            if '_yise' in name_lower:
                if not result['shiny_url']:
                    result['shiny_url'] = thumb_to_full(url)
            else:
                if not result['url']:
                    result['url'] = thumb_to_full(url)

    return result


def find_type_icons(html: str) -> dict:
    """从页面 HTML 中提取属性图标 URL。

    使用 BeautifulSoup 解析 img 标签的 alt 属性（包含中文属性名），
    从 srcset 提取 Bwiki 图片 URL。

    Returns: {type_en: {'large_url': ..., 'small_url': ...}}
    """
    icons = {}
    soup = BeautifulSoup(html, 'html.parser')

    # 匹配 alt="图标 宠物 属性 XX.png" 的 img 标签
    for img in soup.find_all('img', alt=re.compile(r'属性')):
        alt = img.get('alt', '')
        # 从 alt 提取属性中文名：alt="图标 宠物 属性 幻.png"
        type_match = re.search(r'属性\s+(\S+?)\.png', alt)
        if not type_match:
            continue
        type_cn = type_match.group(1).strip()
        if type_cn not in TYPE_CN_TO_EN:
            continue
        type_en = TYPE_CN_TO_EN[type_cn]

        if type_en not in icons:
            icons[type_en] = {'large_url': None, 'small_url': None}

        # 从 srcset 提取 URL（优先）或 src
        srcset = img.get('srcset', '')
        url = None
        px = 0
        if srcset:
            # srcset 格式: "https://...thumb/.../36px-xxx.png 1.5x, https://.../54px-xxx.png 2x"
            urls = re.findall(
                r'(https://patchwiki\.biligame\.com/images/rocom/thumb/'
                r'[^"\s]+/(\d+)px-[^"\s]+\.png)', srcset
            )
            if urls:
                # 取最大的尺寸
                best = max(urls, key=lambda x: int(x[1]))
                url = best[0]
                px = int(best[1])
        elif img.get('src', '').startswith('http'):
            src = img['src']
            url = src
            px_match = re.search(r'/(\d+)px-', src)
            px = int(px_match.group(1)) if px_match else 0

        if url:
            full_url = thumb_to_full(url)
            if px >= 32:
                if not icons[type_en]['large_url']:
                    icons[type_en]['large_url'] = full_url
            else:
                if not icons[type_en]['small_url']:
                    icons[type_en]['small_url'] = full_url

    return icons


# ══════════════════════════════════════════════════════════════
# 数据库操作
# ══════════════════════════════════════════════════════════════

def migrate_schema(cur: sqlite3.Cursor, logger: logging.Logger) -> None:
    """新增 pet_forms / skills 表的资源路径字段。

    使用 ALTER TABLE ADD COLUMN（SQLite 支持），
    列已存在时忽略错误。
    """
    # pet_forms 新增字段
    pet_forms_new_cols = [
        ('sprite_local_path', 'TEXT'),
        ('sprite_local_path_s', 'TEXT'),       # 小图标（后续版本实现）
        ('shiny_sprite_local_path', 'TEXT'),
        ('evolves_from_id', 'INTEGER'),        # 进化来源形态 id（替代 evolves_from_no）
        ('distribution', 'TEXT'),              # 分布地区（来自 raw 模板 |分布地区=）
        # 身高/体重 min/max
        # 双源策略：优先 Bwiki HTML（形态级精确值），PETBASE_CONF.json 仅作为非占位兜底
        # 写入 DB 前必须将 Bwiki HTML 的 m/kg 转换为 cm/g，与 export_db_to_packet_v37.py 约定一致
        # 单位：身高 cm（厘米），体重 g（克），REAL 类型
        ('height_min', 'REAL'),
        ('height_max', 'REAL'),
        ('weight_min', 'REAL'),
        ('weight_max', 'REAL'),
        # ── 以下为新增备用字段（Bwiki 页面可抓取，暂未用于 UI 显示）──
        ('star_value', 'INTEGER'),             # 星光值（int）
        ('review_price', 'INTEGER'),           # 洛克贝回顾价格（int）
        ('stat_total', 'INTEGER'),             # 种族资质总和（int）
        ('gender_ratio', 'TEXT'),              # 性别比例文本（如 "雌性 100%"）
        ('egg_group', 'TEXT'),                 # 蛋组（逗号分隔，如 "植物组,龙组"）
        ('talent_list', 'TEXT'),               # 特长概率表 JSON
        ('topic_list', 'TEXT'),                # 课题任务列表 JSON
        # 赛季（2026-09-11 新增）：来自 nrc 精灵图鉴 div.npc-card[data-season]，
        # 取值 none / S1 / S2 / S3 / S4（none = 常驻非赛季）
        ('season', 'TEXT'),
    ]
    for col_name, col_type in pet_forms_new_cols:
        try:
            cur.execute(
                f'ALTER TABLE pet_forms ADD COLUMN {col_name} {col_type}'
            )
            logger.info(f'  pet_forms.{col_name}: 已添加')
        except sqlite3.OperationalError as e:
            if 'duplicate column' in str(e).lower():
                logger.debug(f'  pet_forms.{col_name}: 已存在，跳过')
            else:
                raise

    # skills 新增字段
    skills_new_cols = [
        ('icon_url', 'TEXT'),
        ('icon_local_path', 'TEXT'),
        ('has_effects', 'INTEGER DEFAULT 0'),  # 是否有额外效果，0=纯伤害，1=有额外效果
        ('transmission', 'INTEGER DEFAULT 0'),  # 传动值，0=无传动，1/2/3=传动次数
        ('has_burst', 'INTEGER DEFAULT 0'),  # 是否有迸发效果，0=无，1=有
        # 赛季（2026-09-11 新增）：来自 nrc 技能图鉴
        # .nrc-skill-catalog-card[data-skill-catalog-season]，取值 none / S1..S4
        ('season', 'TEXT'),
    ]
    for col_name, col_type in skills_new_cols:
        try:
            cur.execute(
                f'ALTER TABLE skills ADD COLUMN {col_name} {col_type}'
            )
            logger.info(f'  skills.{col_name}: 已添加')
        except sqlite3.OperationalError as e:
            if 'duplicate column' in str(e).lower():
                logger.debug(f'  skills.{col_name}: 已存在，跳过')
            else:
                raise

    # ── term_glossaries 追加 nrc 官方字段（2026-09-11）──
    # 决策（用户拍板）：复用 term_glossaries，不新建 mechanics 表；保持原有列不动，
    # 纯追加 nrc 官方数据列。原因：display_group（5 档）是 Web/Android「效果名词」
    # 页 TabBar 驱动字段且经人工维护；description 含 <desc_id=xxx> 标记，是
    # related_uids 交叉链接与 TermRichText 弹窗的来源。两者均不可被 nrc 覆盖。
    #   nrc_category    nrc 游戏描述图鉴官方 6 档分类
    #                   （status/action/rule/other/mark/weather）
    #   nrc_icon_url    nrc 官方机制图标 URL（BattleStatus_*.png）
    #   nrc_description nrc 官方原文描述（权威源，与现有改写版 description 并存）
    term_nrc_cols = [
        ('nrc_category', 'TEXT'),
        ('nrc_icon_url', 'TEXT'),
        ('nrc_description', 'TEXT'),
    ]
    for col_name, col_type in term_nrc_cols:
        try:
            cur.execute(
                f'ALTER TABLE term_glossaries ADD COLUMN {col_name} {col_type}'
            )
            logger.info(f'  term_glossaries.{col_name}: 已添加')
        except sqlite3.OperationalError as e:
            if 'duplicate column' in str(e).lower():
                logger.debug(f'  term_glossaries.{col_name}: 已存在，跳过')
            elif 'no such table' in str(e).lower():
                # 老库可能尚无 term_glossaries（由 import_term_glossary.py 创建）
                logger.debug('  term_glossaries: 表不存在，跳过 nrc 字段迁移')
                break
            else:
                raise

    # ── 特性 ↔ 精灵 关联表（2026-09-11 新建）──
    # 承接 nrc 特性图鉴的「所属精灵」关系（一特性可对应多精灵）。
    # trait_uid 关联 traits.trait_uid；pet_uid 为解析出的 pet_forms.form_uid（可空，
    # 允许后续回填）；pet_name 为 nrc 文本内的精灵名（关系落库的最小可靠键）。
    try:
        cur.execute('''
            CREATE TABLE IF NOT EXISTS trait_pets (
                trait_uid  TEXT NOT NULL,
                pet_name   TEXT NOT NULL,
                pet_uid    TEXT,
                pokedex_no INTEGER,
                avatar_url TEXT,
                source     TEXT NOT NULL DEFAULT 'nrc',
                created_at INTEGER,
                updated_at INTEGER,
                PRIMARY KEY (trait_uid, pet_name)
            )
        ''')
        logger.info('  trait_pets: 已确保存在')
    except sqlite3.OperationalError as e:
        if 'no such table' in str(e).lower():
            logger.debug('  trait_pets: 建表跳过（依赖表缺失）')
        else:
            raise

    # ── 进化链全量表（2026-09-13 新建）──
    # 承接 nrc 详情页 #rocodex-pEvo 的多分支进化链（本表为唯一权威源，
    # pet_form_manual_overrides.evolve_level/evolve_condition 不再作为权威，
    # 由本表派生回填至目标端 pack 库以保持兼容）。
    # form_uid 关联 pet_forms.form_uid（= 该页自身形态，即这条链所属的形态）；
    # branch 为 `.roco-evo-timeline[data-branch]`；sort_order 为分支内节点顺序（0 基）；
    # node_name/node_sub 为该节点形态的显示名与副标题（如「初阶 · 翼 / 水」）；
    # evolve_level/evolve_condition 为该节点的「入向」进化条件（相对上一形态），
    # 首领化为空等级 + 「通过…首领化」文本。
    try:
        cur.execute('''
            CREATE TABLE IF NOT EXISTS pet_evolution_chain (
                form_uid         TEXT NOT NULL,
                branch           INTEGER NOT NULL,
                sort_order       INTEGER NOT NULL,
                roman            TEXT,
                node_name        TEXT,
                node_sub         TEXT,
                is_current       INTEGER DEFAULT 0,
                is_lord          INTEGER DEFAULT 0,
                is_last          INTEGER DEFAULT 0,
                bwiki_link       TEXT,
                avatar_url       TEXT,
                shiny_avatar_url TEXT,
                evolve_level     TEXT DEFAULT '',
                evolve_condition TEXT DEFAULT '',
                conn_type        TEXT DEFAULT '',
                source           TEXT NOT NULL DEFAULT 'nrc',
                created_at       INTEGER,
                updated_at       INTEGER,
                PRIMARY KEY (form_uid, branch, sort_order)
            )
        ''')
        # 2026-10-29 增列：shiny_avatar_url（节点异色小头像，2 阶家族页面
        # 共 4 张：每节点原色+异色）。存量库走 ALTER 补列。
        cur.execute("PRAGMA table_info(pet_evolution_chain)")
        _cols = {r[1] for r in cur.fetchall()}
        if 'shiny_avatar_url' not in _cols:
            cur.execute(
                'ALTER TABLE pet_evolution_chain ADD COLUMN shiny_avatar_url TEXT')
            logger.info('  pet_evolution_chain: 补列 shiny_avatar_url')
        logger.info('  pet_evolution_chain: 已确保存在')
    except sqlite3.OperationalError as e:
        if 'no such table' in str(e).lower():
            logger.debug('  pet_evolution_chain: 建表跳过（依赖表缺失）')
        else:
            raise


def _norm(v):
    """归一化比较值：None / '' 视为相等。"""
    return '' if v is None else v


def upsert_skill(cur: sqlite3.Cursor, skill_data: dict) -> int:
    """插入或更新技能记录，返回 skill_id。

    数据一致则跳过 UPDATE（避免无谓写入）。
    """
    name = skill_data['name']
    row = cur.execute(
        'SELECT id, type, category, cost_base, power_type, power_value, '
        'description, icon_url, has_effects, transmission, has_burst FROM skills WHERE name=?', (name,)
    ).fetchone()
    new_vals = (
        skill_data['type'], skill_data['category'], skill_data['cost_base'],
        skill_data['power_type'], skill_data['power_value'],
        skill_data['description'], skill_data['icon_url'],
        skill_data.get('has_effects', 0),
        skill_data.get('transmission', 0),
        skill_data.get('has_burst', 0),
    )
    if row:
        skill_id = row[0]
        cur_vals = row[1:]
        # 比较（None / '' 归一化）
        if all(_norm(a) == _norm(b) for a, b in zip(cur_vals, new_vals)):
            return skill_id
        cur.execute(
            'UPDATE skills SET type=?, category=?, cost_base=?, '
            'power_type=?, power_value=?, description=?, icon_url=?, '
            'has_effects=?, transmission=?, has_burst=? WHERE id=?',
            (*new_vals, skill_id)
        )
        return skill_id
    else:
        cur.execute(
            'INSERT INTO skills (name, type, category, usage, cost_base, '
            'power_type, power_value, description, icon_url, has_effects, transmission, has_burst) '
            'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            (name, *new_vals[:2], 'active', *new_vals[2:])
        )
        return cur.lastrowid


# ══════════════════════════════════════════════════════════════
# 图片转码（Pillow 可选依赖，供资源同步脚本生成 webp 派生物）
# ══════════════════════════════════════════════════════════════

def convert_image_to_webp(src_path, dst_path, max_size=None, quality=82, method=4):
    """将图片转码为 webp 并写盘（可选等比缩小到长边 max_size）。

    背景（2026-09-02）：Web 图鉴列表加载慢的根因是 1024px 全尺寸立绘
    用于 ~120px 小格子。此函数为工具脚本共用的 webp 派生生成器：
    - sync_web_assets.py：打包立绘 → 256px 缩略图；技能图标 PNG → webp
    - upload_assets_to_r2.py：上传前对本地派生物做二次转换（可选）

    Args:
        src_path: 源图片路径（png/webp/jpg…，Pillow 可解码即可）
        dst_path: 目标 .webp 路径（自动创建父目录）
        max_size: 缩小后长边像素（None=保持原尺寸）
        quality: webp 有损质量 0-100（默认 82，小图场景兼顾体积与清晰度）
        method: 编码速度/压缩率权衡 0-6（默认 4；6 最慢最省，批量缩略图
                场景 4 足够，全量 550 张可显著缩短耗时）

    Returns:
        True 转码成功；False 失败（批量任务逐张容忍失败，不抛异常中断）
    """
    try:
        from PIL import Image
    except ImportError:
        print(f'[WARN] Pillow 未安装（pip install pillow），跳过转码: {src_path}')
        return False
    try:
        with Image.open(src_path) as im:
            # 透明通道图片（技能图标等）保留 RGBA，否则转 RGB
            if im.mode in ('RGBA', 'LA', 'P', 'PA'):
                im = im.convert('RGBA')
            else:
                im = im.convert('RGB')
            if max_size and (im.width > max_size or im.height > max_size):
                im.thumbnail((max_size, max_size), Image.LANCZOS)
            os.makedirs(os.path.dirname(dst_path) or '.', exist_ok=True)
            im.save(dst_path, 'WEBP', quality=quality, method=method)
        return True
    except Exception as e:  # noqa: BLE001 - 批量同步需逐张容忍失败
        print(f'[WARN] 转码失败 {src_path} → {dst_path}: {e}')
        return False
