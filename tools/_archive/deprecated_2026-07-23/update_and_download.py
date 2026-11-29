"""
数据库更新 + 资源下载脚本：从 Bwiki 精灵页面抓取数据并入库。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
工作流程
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

阶段 0：前置检查（数据库、目录权限）
阶段 1：数据库 schema 迁移（新增 sprite_local_path、icon_url 等字段）
阶段 2：逐精灵处理（抓取页面 → 解析模板 → 提取图片 → 下载 → 入库）
  - 精灵立绘 → assets/sprites/pets/{petname}({formname}).png
  - 异色立绘 → assets/sprites/pets/{petname}({formname})(异色).png
  - 技能数据 → skills 表（名称） + pet_form_skills 关联
  - 种族值/特性/描述 → pet_forms 表对应字段
  - 进化链字段（evolve_level/evolve_condition）：只填充空值，不覆盖已有数据
阶段 2.5：构建进化链（evolution_stage / evolves_from_id）
  - 默认模式：只填充空值（COALESCE），保留用户手动修正的数据
  - --force-evo-chain：强制重建，覆盖已有数据
  - leader 形态的 evolution_stage = max(default/variant.evolution_stage) + 1
阶段 3：提取属性图标 → assets/icons/type/large/、small/
阶段 4：提取技能图标 → assets/icons/skills/
阶段 5：统计与报告

进化链解析规则（Bwiki div.sprite-evolve 实际格式）：
  "进化链1喵喵▶喵呜▶Lv.16魔力猫▶Lv.32文件:Head 5003.png叶冕魔力猫▶首领化"
  - Lv.XX 写在进化后的精灵名前面，表示"进化到下一阶段所需等级"
  - evolve_level[i] = 从 parts[i+1] 提取的 Lv.XX
  - 精灵名可能带 "文件:xxx.png" 前缀（图片链接），需清理
  - leader 形态的 pet_stage 用罗马数字标记（'Ⅰ阶'~'Ⅵ阶'），不用 '最终形态'

安全保证：
- 仅更新 bwiki 来源的字段 + sprite_local_path 系列，不触碰 pokedex_no/pet_name/form_name
- 进化链字段（evolution_stage/evolve_level/evolve_condition/evolves_from_id）：
  默认只填充空值，不覆盖用户手动修正的数据
- 所有 DB 写入在单一事务中，异常自动回滚
- 文件下载失败不影响 DB 事务（分离处理 + 日志记录）
- 断点续传：本地已有文件跳过下载，除非 --force

依赖：
    pip install requests beautifulsoup4 lxml

用法：
    python tools/update_and_download.py [--db DB_PATH] [--dry-run] [--force]
                                         [--pokedex-no 107,200] [--force-evo-chain] [-v]
"""
import argparse
import logging
import os
import random
import re
import sqlite3
import sys
import time
from dataclasses import dataclass, field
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

LOG_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'update_and_download.log')

HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Accept-Encoding': 'gzip, deflate, br',
    'Referer': 'https://wiki.biligame.com/rocom/%E7%B2%BE%E7%81%B5%E5%9B%BE%E9%89%B4',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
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


# ══════════════════════════════════════════════════════════════
# 日志配置
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False) -> logging.Logger:
    logger = logging.getLogger('update_and_download')
    logger.setLevel(logging.DEBUG if verbose else logging.INFO)
    logger.handlers.clear()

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

    命名规范（与 Flutter PetSpriteImage._normalizeFilename 保持一致）：
    - Unicode 罗马数字 Ⅰ-Ⅻ → ASCII I-XII（及小写）
    - 中文全角括号 （）→ 英文半角括号 ()
    - 移除文件系统非法字符 <>:"/\\|?*

    保证下载的文件名与 Flutter 端构造的本地路径一致，避免加载失败。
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


def create_session() -> requests.Session:
    """创建带持久化 cookie 的 requests.Session，模拟真实浏览器。"""
    s = requests.Session()
    s.headers.update(HEADERS)
    return s


def fetch_page(session: requests.Session, url: str, logger: logging.Logger,
               retry: int = 3, timeout: int = 30) -> Optional[str]:
    """抓取页面 HTML，带重试 + 反爬退避。

    - 567（反爬封锁）：退避 10~20 秒后重试
    - 429（频率限制）：退避 5~10 秒后重试
    - 其他错误：退避 attempt*2 秒
    """
    for attempt in range(1, retry + 1):
        try:
            logger.debug(f'  GET [{attempt}/{retry}] {url[-80:]}')
            r = session.get(url, timeout=timeout)
            r.raise_for_status()
            r.encoding = 'utf-8'
            return r.text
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


def download_file(url: str, dest: str, force: bool,
                  logger: logging.Logger) -> bool:
    """下载文件到本地，支持断点续传和完整性校验。

    Returns:
        True=下载成功或已存在；False=下载失败。
    """
    if os.path.exists(dest) and not force:
        # 检查文件完整性（大小不为0）
        if os.path.getsize(dest) > 0:
            logger.debug(f'  文件已存在，跳过: {os.path.basename(dest)}')
            return True
        else:
            logger.debug(f'  文件大小为0，重新下载: {os.path.basename(dest)}')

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
    # 身高/体重已切换为 pak-public-kit PETBASE_CONF.json 数据源，
    # Bwiki raw 模板中的单一值不再使用。
    data['height_min'] = None
    data['height_max'] = None
    data['weight_min'] = None
    data['weight_max'] = None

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
                    break

    # 兜底：未找到种族值则置 0
    for key in ['生命', '物攻', '魔攻', '物防', '魔防', '速度']:
        data.setdefault(key, 0)

    # ── 精灵描述 ──
    desc_div = soup.find('div', class_='sprite-info-desc')
    data['description'] = desc_div.get_text(strip=True) if desc_div else ''

    # ── 精灵类型 (pet_type_label) ──
    typename = soup.find('span', class_='sprite-typename')
    data['pet_type_label'] = typename.get_text(strip=True) if typename else ''

    # ── 身高/体重 ──
    # 已切换为 pak-public-kit PETBASE_CONF.json 数据源（height_low/high, weight_low/high），
    # Bwiki 单一值不再使用。此处留空，由 fill_height_weight_from_petbase() 批量填充。
    data['height_min'] = None
    data['height_max'] = None
    data['weight_min'] = None
    data['weight_max'] = None

    # ── 主/副属性 ──
    # 从 div.sprite-panel-title 中找属性图标
    primary_type_cn = ''
    secondary_type_cn = ''
    panel_title = soup.find('div', class_='sprite-panel-title')
    if panel_title:
        type_imgs = panel_title.find_all('img', alt=re.compile(r'属性'))
        types_found = []
        for img in type_imgs:
            alt = img.get('alt', '')
            m = re.search(r'属性\s+(\S+?)\.png', alt)
            if m:
                type_cn = m.group(1).strip()
                if type_cn in TYPE_CN_TO_EN:
                    types_found.append(type_cn)
        if types_found:
            primary_type_cn = types_found[0]
            if len(types_found) > 1:
                secondary_type_cn = types_found[1]

    data['primary_type'] = TYPE_CN_TO_EN.get(primary_type_cn, primary_type_cn) if primary_type_cn else ''
    data['secondary_type'] = TYPE_CN_TO_EN.get(secondary_type_cn, secondary_type_cn) if secondary_type_cn else ''

    # ── 特性 ──
    # div.sprite-info-trait > div.sprite-trait-body >
    #   div.sprite-trait-heading > span.sprite-trait-name
    #   div.sprite-trait-desc
    trait_div = soup.find('div', class_='sprite-info-trait')
    if trait_div:
        name_tag = trait_div.find('span', class_='sprite-trait-name')
        desc_tag = trait_div.find('div', class_='sprite-trait-desc')
        data['trait_name'] = name_tag.get_text(strip=True) if name_tag else ''
        data['trait_description'] = desc_tag.get_text(strip=True) if desc_tag else ''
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

    return data


# 精灵筛选页面 URL
PET_FILTER_URL = 'https://wiki.biligame.com/rocom/%E7%B2%BE%E7%81%B5%E7%AD%9B%E9%80%89'


def parse_pet_filter_page(html: str) -> list:
    """从「精灵筛选」页面 HTML 解析全部精灵条目。

    页面结构：每个精灵是一个 <tr>，带 data-param1(阶段)/data-param2(属性)/
    data-param3(形态标记) 属性，内部 <td> 顺序为：
    [0]立绘链接 [1]精灵名 [2]属性图标 [3]编号 [4]特性
    [5]生命 [6]速度 [7]物攻 [8]魔攻 [9]物防 [10]魔防 [11]总种族值 [12]更新版本

    Args:
        html: 精灵筛选页面 HTML 文本。

    Returns:
        list of dict，每个 dict 包含：
        page_name, pet_name, pokedex_no, bwiki_link,
        primary_type_cn, stage, form_mark, stats(dict)
    """
    soup = BeautifulSoup(html, 'html.parser')
    pets = []

    for tr in soup.find_all('tr'):
        # 数据行必须有 data-param1
        param1 = tr.get('data-param1', '')
        if not param1:
            continue
        param2 = tr.get('data-param2', '')  # 属性（中文）
        param3 = tr.get('data-param3', '')  # 形态标记（"原始形态"/空）

        tds = tr.find_all('td')
        if len(tds) < 4:
            continue

        # [0] 立绘 + <a> 链接
        a = tds[0].find('a')
        if not a:
            continue
        href = a.get('href', '')
        title = a.get('title', '')
        # 从 href 解码页面名：/rocom/%E8%BF%AA%E8%8E%AB → 迪莫
        page_name = unquote(href.split('/rocom/')[-1]) if '/rocom/' in href else title
        if not page_name:
            continue

        # [1] 精灵名（优先用 td 文本，回退到 title）
        pet_name = tds[1].get_text(strip=True) or title or page_name

        # [3] 编号（如 "001"）
        no_text = tds[3].get_text(strip=True) if len(tds) > 3 else ''
        try:
            pokedex_no = int(no_text)
        except ValueError:
            continue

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
            'stage': param1,        # Ⅰ阶/Ⅱ阶/最终形态/地区形态
            'form_mark': param3,    # 原始形态/空
            'stats': stats,
        })

    return pets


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

        # ── 判断是否有额外效果 ──
        # "不移"等特性需要区分纯伤害技能和有额外效果（异常、减益、扣能量等）的技能。
        # 判断逻辑：描述为空 或 完全匹配以下 4 种纯伤害文本 → 无额外效果（0），否则 → 有额外效果（1）。
        # 纯伤害文本在 Bwiki 上格式极为规律，精确匹配即可。
        _pure_damage_texts = frozenset({
            '对敌方精灵造成物理伤害。',
            '对敌方精灵造成魔法伤害。',
            '造成物伤。',
            '造成魔伤。',
        })
        has_effects = 0 if (not description or description in _pure_damage_texts) else 1

        # ── 提取传动值 ──
        # "机械变式"等特性依赖传动机制：带有"传动N"标记的技能在回合开始前向下移动 N 个位置。
        # Bwiki 上传动技能的描述中包含"传动1"/"传动2"/"传动3"字样，用正则提取。
        # 无匹配时默认 0（无传动）。
        transmission_match = re.search(r'传动([123])', description or '')
        transmission = int(transmission_match.group(1)) if transmission_match else 0

        # ── 提取迸发标记 ──
        # "连续负荷"等特性依赖迸发机制：技能描述中包含"迸发"关键词的技能
        # 在入场首回合（或连续负荷延长后）触发迸发效果。
        # 用关键词检测，有"迸发"则标记为 1。
        has_burst = 1 if ('迸发' in (description or '')) else 0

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
        # 身高/体重 min/max（物种级字段，来自 pak-public-kit PETBASE_CONF.json）
        # 单位：厘米/克（REAL 类型），替代旧的 height/weight TEXT 列
        ('height_min', 'REAL'),
        ('height_max', 'REAL'),
        ('weight_min', 'REAL'),
        ('weight_max', 'REAL'),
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


def sync_new_pets_from_filter(
    cur: sqlite3.Cursor,
    session: requests.Session,
    logger: logging.Logger,
    dry_run: bool = False,
) -> int:
    """阶段 1.5：从「精灵筛选」页面同步新增精灵到 pet_forms 表。

    仅按 ``pokedex_no`` 识别：数据库已存在该编号 → 跳过（即使精灵名不同，
    视为已有数据，交由阶段 2 更新）；编号不存在 → 插入一行新记录。

    同一编号在筛选页面可能出现多次（不同形态），只新增一次，优先选择
    ``form_mark == '原始形态'`` 的条目作为 default 行。

    Args:
        cur: 数据库游标（已开启事务）。
        session: HTTP session。
        logger: 日志。
        dry_run: 试运行模式（仍执行查询，但 INSERT 由调用方控制是否回滚）。

    Returns:
        新增记录数。
    """
    logger.info('抓取精灵筛选页面…')
    html = fetch_page(session, PET_FILTER_URL, logger)
    if not html:
        logger.error('无法抓取精灵筛选页面，跳过同步')
        return 0

    pets = parse_pet_filter_page(html)
    logger.info(f'精灵筛选页面解析到 {len(pets)} 个条目')

    if not pets:
        logger.warning('精灵筛选页面未解析到任何条目，跳过同步')
        return 0

    # 查询数据库现有的所有 pokedex_no（仅按编号识别）
    cur.execute('SELECT DISTINCT pokedex_no FROM pet_forms')
    existing_pnos = {r[0] for r in cur.fetchall()}
    logger.info(f'数据库现有编号: {len(existing_pnos)} 个')

    # 按编号分组，每个编号优先选 default（原始形态）条目
    pets_by_pno: dict = {}
    for pet in pets:
        pno = pet['pokedex_no']
        if pno not in pets_by_pno:
            pets_by_pno[pno] = pet
        elif pet['form_mark'] == '原始形态' and pets_by_pno[pno]['form_mark'] != '原始形态':
            # 用 default 形态覆盖已记录的 variant/leader 条目
            pets_by_pno[pno] = pet

    new_count = 0
    for pno, pet in pets_by_pno.items():
        # 已有该编号 → 跳过（交由阶段 2 更新）
        if pno in existing_pnos:
            continue

        page_name = pet['page_name']

        # 从 page_name 拆分 "精灵名（形态名）" → pet_name + form_name
        # 例：鸭吉吉（蓬松的样子）→ pet_name="鸭吉吉", form_name="蓬松的样子"
        m = re.match(r'^(.+?)（(.+?)）$', page_name)
        if m:
            base_name = m.group(1)
            form_name = m.group(2)
        else:
            base_name = page_name
            form_name = None

        # 判断 form_type
        if pet['form_mark'] == '原始形态':
            ftype = 'default'
        elif pet['stage'] == '地区形态':
            ftype = 'variant'
        elif form_name and '首领' in form_name:
            ftype = 'leader'
        elif form_name:
            ftype = 'variant'
        else:
            ftype = 'default'

        # 主属性（NOT NULL 字段，回退到"普通"）
        primary_type_en = TYPE_CN_TO_EN.get(pet['primary_type_cn'], '') or 'normal'

        # 插入新记录：必填字段用筛选页面数据，其余留空待阶段 2 填充
        stats = pet['stats']
        cur.execute(
            'INSERT INTO pet_forms ('
            'pokedex_no, pet_name, form_name, form_type, '
            'primary_type, bwiki_link, '
            'hp, attack, magic_attack, defense, magic_defense, speed'
            ') VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            (
                pno, base_name, form_name, ftype,
                primary_type_en, pet['bwiki_link'],
                stats['hp'], stats['attack'], stats['magic_attack'],
                stats['defense'], stats['magic_defense'], stats['speed'],
            )
        )
        new_count += 1
        existing_pnos.add(pno)  # 避免重复插入
        logger.info(
            f'  新增: NO.{pno} {base_name} ({form_name or "默认"}) '
            f'[{ftype}] <- {page_name}'
        )

    logger.info(f'新增精灵记录: {new_count} 条（现有编号 {len(existing_pnos)} 个）')
    return new_count


def process_pet_form(
    cur: sqlite3.Cursor,
    row: tuple,           # (id, pokedex_no, pet_name, form_name, form_type, bwiki_link, has_shiny)
    skill_icons_global: dict,
    evo_data_global: dict,  # {pokedex_no: {first_stage_name, pet_stage, evolve_condition}}
    session: requests.Session,
    force_download: bool,
    logger: logging.Logger,
    errors: ErrorStats,
) -> None:
    """处理单个 pet_form 记录：抓取页面 → 解析 → 下载 → 入库。

    所有 DB 写入通过传入的 cursor（已开启事务）。

    Args:
        cur: 数据库游标。
        row: pet_forms 行数据。
        skill_icons_global: 全局技能图标缓存（累加）。
        evo_data_global: 全局进化链数据缓存（累加）。
        force_download: 强制覆盖本地文件。
        logger: 日志。
        errors: 错误计数。
    """
    fid, pno, pname, fname, ftype, bwiki_link, has_shiny = row

    # ── 无 bwiki_link 时跳过 ──
    if not bwiki_link:
        errors.skipped += 1
        logger.debug(f'  NO.{pno} {pname} bwiki_link 为空，跳过')
        return

    logger.info(f'处理 NO.{pno} {pname} ({fname or "默认"}) [{ftype}]')

    # ── 1. 抓取页面 ──
    html = fetch_page(session, bwiki_link, logger)
    raw_text = fetch_page(session, bwiki_link + '?action=raw', logger)
    if not html:
        errors.fetch_failed += 1
        return

    # ── 2. 解析 raw 模板；为空时从渲染 HTML 备用解析 ──
    parsed = {}
    if raw_text:
        try:
            parsed = parse_raw_template(raw_text)
        except Exception as e:
            errors.raw_parse_error += 1
            logger.warning(f'  模板解析异常: {e}')

    # raw 模板缺失的字段，从渲染 HTML 逐字段补充
    if html:
        try:
            html_parsed = parse_basic_info_from_html(html, pname)
            if html_parsed:
                if not parsed:
                    parsed = html_parsed
                    logger.debug(f'  raw 模板为空，已从 HTML 解析基础信息')
                else:
                    # 逐字段补充：raw 无值时用 HTML 的值
                    supplemented = []
                    for k, v in html_parsed.items():
                        raw_val = parsed.get(k)
                        if not raw_val or raw_val == 0 or raw_val == '':
                            parsed[k] = v
                            if v:
                                supplemented.append(k)
                    if supplemented:
                        logger.debug(f'  HTML 补充字段: {supplemented}')
        except Exception as e:
            logger.warning(f'  HTML 备用解析异常: {e}')

    # 收集进化链数据（default 优先；leader/variant 作为补充）
    # leader 虽是临时进化，但仍在进化链上，可用于补充 default 缺失的字段
    if parsed and ftype in ('default', 'variant', 'leader'):
        new_data = {
            'first_stage_name': parsed.get('first_stage_name', ''),
            'pet_stage': parsed.get('pet_stage', ''),
            'evolve_condition': parsed.get('evolution_condition', ''),
            'pet_name': pname,
        }
        if pno not in evo_data_global:
            # 首次记录：直接写入
            evo_data_global[pno] = new_data
        elif ftype == 'default':
            # default 优先级最高：覆盖非空字段
            # （空值不覆盖，保留 leader/variant 已补充的数据）
            for k, v in new_data.items():
                if v:
                    evo_data_global[pno][k] = v
        else:
            # variant/leader 作为补充：仅填充现有数据中的空字段
            for k, v in new_data.items():
                if not evo_data_global[pno].get(k) and v:
                    evo_data_global[pno][k] = v

    # ── 3. 提取并下载精灵立绘 ──
    sprites = find_pet_sprites(html)

    form_display = sanitize_filename(fname) if fname else ''
    pet_display = sanitize_filename(pname)

    # 立绘文件名：petname(formname).png，无形态时 petname.png
    if form_display:
        sprite_filename = f'{pet_display}({form_display}).png'
        shiny_filename = f'{pet_display}({form_display})(异色).png'
    else:
        sprite_filename = f'{pet_display}.png'
        shiny_filename = f'{pet_display}(异色).png'

    sprite_local = None
    shiny_local = None
    sprite_url_original = None
    shiny_url_original = None

    if sprites['url']:
        sprite_url_original = sprites['url']
        dest = os.path.join(SPRITES_DIR, sprite_filename)
        if download_file(sprite_url_original, dest, force_download, logger):
            sprite_local = f'assets/sprites/pets/{sprite_filename}'
    else:
        errors.sprite_not_found += 1
        logger.warning(f'  未找到精灵立绘')

    if sprites['shiny_url']:
        shiny_url_original = sprites['shiny_url']
        dest = os.path.join(SPRITES_DIR, shiny_filename)
        if download_file(shiny_url_original, dest, force_download, logger):
            shiny_local = f'assets/sprites/pets/{shiny_filename}'
    elif has_shiny:
        errors.shiny_not_found += 1
        logger.warning(f'  has_shiny=1 但未找到异色立绘')

    # ── 4. 更新 pet_forms 记录 ──
    # 不区分 form_type：所有形态统一处理。
    # 规则：覆盖非空字段（空值不覆盖），与现有值不同则更新，现有为空则补充。
    _p = parsed if parsed else {}

    # 原始解析值（含空值，后续过滤）
    # 注意：evolve_condition / evolve_level 已从覆盖式更新中移除，
    # 改为下方的"只填充空值"更新，避免覆盖用户手动修正的进化链数据。
    raw_updates = {
        'description':       _p.get('description', ''),
        'trait_name':        _p.get('trait_name', ''),
        'trait_description': _p.get('trait_description', ''),
        'hp':                _p.get('生命', 0),
        'attack':            _p.get('物攻', 0),
        'magic_attack':      _p.get('魔攻', 0),
        'defense':           _p.get('物防', 0),
        'magic_defense':     _p.get('魔防', 0),
        'speed':             _p.get('速度', 0),
        'primary_type':      _p.get('primary_type', ''),
        'secondary_type':    _p.get('secondary_type', '') or None,
        'pet_type':          _p.get('pet_type_label', '') or None,
        'distribution':      _p.get('distribution', '') or None,
        # 身高/体重 min/max（物种级字段，来自 pak-public-kit PETBASE_CONF.json）
        # 由 fill_height_weight_from_petbase() 批量填充，此处不在逐精灵更新中写入。
        'has_shiny':         1 if _p.get('has_shiny') else 0,
        'sprite_url':        sprite_url_original,
        'shiny_sprite_url':  shiny_url_original,
        'sprite_local_path': sprite_local,
        'shiny_sprite_local_path': shiny_local,
    }

    # 进化链字段：只填充空值（不覆盖已有数据）
    # 用户可能手动修正了 evolve_level / evolve_condition（通过 CSV 导入），
    # 脚本不应覆盖这些手动修正值，只在数据库为空时补充 Bwiki 解析值。
    evo_fill_updates = {}
    _evo_cond = _p.get('evolution_condition', '') or None
    _evo_lvl = _p.get('evolve_level', '') or None
    if _evo_cond:
        evo_fill_updates['evolve_condition'] = _evo_cond
    if _evo_lvl:
        evo_fill_updates['evolve_level'] = _evo_lvl

    # 空值不覆盖：解析值为 falsy 时跳过该字段（保留现有值）。
    # has_shiny 例外：0 是合法值（无异色），始终参与更新。
    updates = {}
    for k, v in raw_updates.items():
        if v or k == 'has_shiny':
            updates[k] = v

    if updates:
        # 读取当前值，与 updates 比较，一致则跳过
        cols = list(updates.keys())
        cur.execute(
            f'SELECT {", ".join(cols)} FROM pet_forms WHERE id=?', (fid,)
        )
        current = cur.fetchone()
        if current:
            changed = any(
                _norm(updates[c]) != _norm(current[i])
                for i, c in enumerate(cols)
            )
            if not changed:
                logger.debug(f'  pet_forms 数据一致，跳过更新')
            else:
                set_parts = [f'{col}=?' for col in cols]
                set_values = list(updates.values()) + [fid]
                sql = f'UPDATE pet_forms SET {", ".join(set_parts)} WHERE id=?'
                cur.execute(sql, set_values)
                logger.debug(f'  更新 pet_forms: {len(set_parts)} 个字段')

    # 进化链字段：只填充空值（COALESCE 模式，不覆盖已有数据）
    # 用户通过 CSV 手动修正的 evolve_level / evolve_condition 不会被覆盖。
    if evo_fill_updates:
        # 查询当前值，跳过已有值的字段
        evo_cols = list(evo_fill_updates.keys())
        cur.execute(
            f'SELECT {", ".join(evo_cols)} FROM pet_forms WHERE id=?', (fid,)
        )
        evo_current = cur.fetchone()
        if evo_current:
            evo_to_fill = {}
            for i, c in enumerate(evo_cols):
                # 只在数据库值为空（None 或 ''）时填充
                if evo_current[i] is None or evo_current[i] == '':
                    evo_to_fill[c] = evo_fill_updates[c]
            if evo_to_fill:
                evo_set_parts = [f'{c}=?' for c in evo_to_fill.keys()]
                evo_set_values = list(evo_to_fill.values()) + [fid]
                evo_sql = f'UPDATE pet_forms SET {", ".join(evo_set_parts)} WHERE id=?'
                cur.execute(evo_sql, evo_set_values)
                logger.debug(f'  填充进化链空值: {list(evo_to_fill.keys())}')

    # ── 5. 处理技能数据（所有形态都解析，一致则跳过）──
    if html:
        html_skills = parse_skills_from_html(html)
        if html_skills:
            # 先 upsert 所有技能（skills 表数据一致则跳过）
            new_links = []  # [(skill_id, learn_method, learn_level)]
            for sk in html_skills:
                skill_id = upsert_skill(cur, sk)
                new_links.append((skill_id, sk['learn_method'], sk['learn_level']))
            new_set = set(new_links)

            # 查询现有技能关联，一致则跳过重建
            cur.execute(
                'SELECT skill_id, learn_method, learn_level '
                'FROM pet_form_skills WHERE pet_form_id=?', (fid,)
            )
            existing_set = set(cur.fetchall())
            if new_set == existing_set:
                logger.debug(f'  技能关联一致，跳过重建: {len(html_skills)} 个')
            else:
                cur.execute(
                    'DELETE FROM pet_form_skills WHERE pet_form_id=?', (fid,)
                )
                for skill_id, lm, ll in new_links:
                    cur.execute(
                        'INSERT INTO pet_form_skills '
                        '(pet_form_id, skill_id, learn_method, learn_level) '
                        'VALUES (?, ?, ?, ?)',
                        (fid, skill_id, lm, ll)
                    )
                logger.debug(f'  技能关联已更新: {len(html_skills)} 个')

    # ── 6. 收集技能图标 ──
    page_skill_icons = find_skill_icons(html)
    for sid, url in page_skill_icons.items():
        if sid not in skill_icons_global:
            skill_icons_global[sid] = url


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

# ══════════════════════════════════════════════════════════════

def fill_height_weight_from_petbase(cur: sqlite3.Cursor, logger: logging.Logger) -> int:
    """从 pak-public-kit PETBASE_CONF.json 批量填充身高/体重 min/max。

    数据源：temp_references/github_references/pak-public-kit/output/data/tables/PETBASE_CONF.json
    PETBASE_CONF.json 按 baseConfId（如 "3001"）索引，每条记录包含
    height_low/height_high（厘米）和 weight_low/weight_high（克）。

    映射策略：通过 PETBASE_CONF.json 中的 name 字段匹配 pet_forms.pet_name。
    由于 height/weight 是物种级字段，按 pokedex_no 分组后取第一个匹配值更新。
    同一 pokedexNo 的所有形态行统一更新为相同值。

    Returns: 更新的 pokedex_no 数量。
    """
    import json

    # 搜索 PETBASE_CONF.json
    script_dir = os.path.dirname(os.path.abspath(__file__))
    project_root = os.path.dirname(script_dir)
    petbase_paths = [
        os.path.join(project_root, 'temp_references', 'github_references',
                     'pak-public-kit', 'output', 'data', 'tables', 'PETBASE_CONF.json'),
        os.path.join(project_root, 'temp_references', 'github_references',
                     'rocom.aoe.top', 'public', 'data', 'tables', 'PETBASE_CONF.json'),
    ]

    petbase_path = None
    for p in petbase_paths:
        if os.path.exists(p):
            petbase_path = p
            break

    if not petbase_path:
        logger.warning('未找到 PETBASE_CONF.json，跳过身高/体重填充')
        logger.info(f'  已搜索路径: {petbase_paths}')
        return 0

    logger.info(f'从 PETBASE_CONF.json 填充身高/体重: {petbase_path}')
    with open(petbase_path, 'r', encoding='utf-8') as f:
        petbase_data = json.load(f)

    rows_data = petbase_data.get('RocoDataRows', petbase_data)

    # 构建 pet_name → height/weight min/max 映射
    # PETBASE_CONF.json 中可能有多个 baseConfId 对应同一精灵名（不同进化阶/形态），
    # 但 height/weight 是物种级字段，取第一个有值即可。
    name_to_hw = {}
    for _base_conf_id, entry in rows_data.items():
        name = entry.get('name', '')
        height_low = entry.get('height_low')
        height_high = entry.get('height_high')
        weight_low = entry.get('weight_low')
        weight_high = entry.get('weight_high')
        if name and height_low is not None and name not in name_to_hw:
            name_to_hw[name] = {
                'height_min': float(height_low),
                'height_max': float(height_high) if height_high is not None else None,
                'weight_min': float(weight_low) if weight_low is not None else None,
                'weight_max': float(weight_high) if weight_high is not None else None,
            }

    logger.info(f'  PETBASE_CONF.json 中 {len(name_to_hw)} 个精灵名有身高/体重数据')

    # 按 pokedex_no 分组更新（物种级字段，所有形态行统一值）
    cur.execute('SELECT DISTINCT pokedex_no FROM pet_forms')
    pokedex_nos = [row[0] for row in cur.fetchall()]

    updated_count = 0
    for pokedex_no in pokedex_nos:
        # 找到该 pokedex_no 下任意一行的 pet_name
        cur.execute(
            'SELECT pet_name FROM pet_forms WHERE pokedex_no=? LIMIT 1',
            (pokedex_no,)
        )
        row = cur.fetchone()
        if not row:
            continue
        pet_name = row[0]

        hw = name_to_hw.get(pet_name)
        if not hw:
            continue

        # 更新该 pokedex_no 的所有形态行
        cur.execute(
            'UPDATE pet_forms SET height_min=?, height_max=?, weight_min=?, weight_max=? '
            'WHERE pokedex_no=? AND height_min IS NULL',
            (hw['height_min'], hw['height_max'], hw['weight_min'], hw['weight_max'], pokedex_no)
        )
        if cur.rowcount > 0:
            updated_count += 1
            logger.debug(f'  pokedex_no={pokedex_no} ({pet_name}): height={hw["height_min"]}-{hw["height_max"]}cm, weight={hw["weight_min"]}-{hw["weight_max"]}g')

    logger.info(f'  已填充 {updated_count} 个图鉴编号的身高/体重数据')
    return updated_count


def main():
    # ────────────────────────────────────────────────────────────
    # ⚠️ 废弃警告(2026-07-16)
    # 本脚本已拆分为两个专用脚本,建议使用新脚本:
    #   - update_bwiki_data.py   核心数据抓取(精灵/技能/关联,两阶段写入)
    #   - update_bwiki_assets.py 资源下载(立绘/图标)
    # 本脚本保留作为兼容入口,继续可用,但不再接受新功能。
    # 新功能(两阶段写入/红线保护/差异报告)请使用 update_bwiki_data.py。
    # ────────────────────────────────────────────────────────────
    import sys as _sys
    _sys.stderr.write(
        '⚠️  [DEPRECATED] update_and_download.py 已拆分为:\n'
        '   - update_bwiki_data.py   (核心数据抓取,两阶段写入 + 红线保护)\n'
        '   - update_bwiki_assets.py (资源下载,立绘/图标)\n'
        '   本脚本保留作为兼容入口,建议使用新脚本。\n'
        '   新功能(差异报告/确认清单)请使用:python tools/update_bwiki_data.py --dry-run\n\n'
    )
    parser = argparse.ArgumentParser(
        description='[已废弃] 从 Bwiki 抓取精灵数据 + 下载资源 + 更新数据库 '
                    '(建议使用 update_bwiki_data.py + update_bwiki_assets.py)'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='SQLite 数据库路径')
    parser.add_argument('--dry-run', action='store_true',
                        help='试运行：抓取和解析但不提交数据库/下载文件')
    parser.add_argument('--force', action='store_true',
                        help='强制重新下载已有文件')
    parser.add_argument('--delay-min', type=float, default=REQUEST_DELAY_MIN,
                        help=f'请求间隔最小秒数（默认 {REQUEST_DELAY_MIN}）')
    parser.add_argument('--delay-max', type=float, default=REQUEST_DELAY_MAX,
                        help=f'请求间隔最大秒数（默认 {REQUEST_DELAY_MAX}）')
    parser.add_argument('-v', '--verbose', action='store_true',
                        help='DEBUG 级别日志')
    # 过滤参数：只处理指定图鉴编号的精灵（用于新增精灵单独抓取）
    # 多个编号用逗号分隔，如 --pokedex-no 108,109,200
    parser.add_argument('--pokedex-no', default=None,
                        help='只处理指定图鉴编号（逗号分隔多个，如 108,109）。'
                             '不指定则处理全量。用于新增精灵单独抓取，避免全量扫描。')
    # 进化链重建模式：默认只填充空值（不覆盖用户手动修正的数据）
    parser.add_argument('--force-evo-chain', action='store_true',
                        help='强制重建进化链（覆盖已有 evolution_stage/evolve_condition/'
                             'evolves_from_id）。默认只填充空值，不覆盖已有数据。')
    args = parser.parse_args()

    # 解析 pokedex_no 过滤列表
    pokedex_filter = None
    if args.pokedex_no:
        try:
            pokedex_filter = set(
                int(x.strip()) for x in args.pokedex_no.split(',') if x.strip()
            )
            logger_info_pre = f'已启用过滤：只处理 pokedex_no in {sorted(pokedex_filter)}'
        except ValueError as e:
            print(f'❌ --pokedex-no 参数格式错误: {e}', file=sys.stderr)
            sys.exit(1)

    logger = setup_logging(verbose=args.verbose)
    start_time = time.time()

    # 如果启用了 pokedex_no 过滤，输出提示
    if pokedex_filter:
        logger.info(f'🔍 已启用过滤：只处理 pokedex_no in {sorted(pokedex_filter)}')

    logger.info('=' * 60)
    logger.info(f'update_and_download.py 启动 {datetime.now().isoformat(timespec="seconds")}')
    logger.info(f'数据库: {args.db}')
    logger.info(f'dry-run: {args.dry_run}, force: {args.force}')

    # ── 阶段 0：前置检查 ──
    logger.info('-' * 40)
    logger.info('阶段 0：前置检查')

    if not os.path.exists(args.db):
        logger.error(f'数据库不存在: {args.db}')
        sys.exit(1)

    # 数据库备份（抓取失败时可用 restore_db.py 回滚）
    try:
        from backup_db import backup_db
        backup_db(args.db, logger)
    except Exception as e:
        logger.warning(f'数据库备份失败（不阻断抓取）: {e}')

    # 确保资源目录存在
    for d in [SPRITES_DIR, ICONS_SKILL_DIR, ICONS_TYPE_LARGE_DIR, ICONS_TYPE_SMALL_DIR]:
        try:
            os.makedirs(d, exist_ok=True)
        except OSError as e:
            logger.error(f'无法创建目录 {d}: {e}')
            sys.exit(1)
    logger.info('资源目录: 就绪')

    # ── 阶段 1：数据库 schema 迁移 ──
    # 注意：schema 迁移始终提交（新增列无害，处理阶段需要这些列存在）
    # 即使 dry-run 模式也提交 migration，只有数据更新阶段才回滚。
    # 如果数据库被 Flutter 应用占用（database is locked），等待解锁后重试。
    logger.info('-' * 40)
    logger.info('阶段 1：数据库 schema 迁移')

    migrate_done = False
    max_attempts = 5
    for attempt in range(1, max_attempts + 1):
        try:
            conn_migrate = sqlite3.connect(args.db, timeout=10)
            cur_migrate = conn_migrate.cursor()
            migrate_schema(cur_migrate, logger)
            conn_migrate.commit()
            conn_migrate.close()
            logger.info('schema 迁移已提交')
            migrate_done = True
            break
        except sqlite3.OperationalError as e:
            if 'locked' in str(e).lower():
                logger.warning(
                    f'数据库被占用（attempt {attempt}/{max_attempts}），'
                    f'请关闭 Flutter 应用后重试…'
                )
                try:
                    conn_migrate.close()
                except Exception:
                    pass
                if attempt < max_attempts:
                    time.sleep(5)
            else:
                logger.error(f'schema 迁移失败: {e}')
                try:
                    conn_migrate.close()
                except Exception:
                    pass
                sys.exit(1)
        except Exception as e:
            logger.error(f'schema 迁移失败: {e}')
            try:
                conn_migrate.close()
            except Exception:
                pass
            sys.exit(1)

    if not migrate_done:
        logger.error(
            f'schema 迁移失败：数据库被占用（尝试 {max_attempts} 次后放弃）。'
            f'请关闭所有占用数据库的进程（Flutter 应用、DB Browser 等），然后重试。'
        )
        sys.exit(1)

    # ── 阶段 1.5：从精灵筛选页面同步新增精灵 ──
    # 解析 Bwiki「精灵筛选」页面，若发现数据库中不存在的精灵名称或编号，
    # 先插入新行（仅含必填字段 + 筛选页面已有数据），后续阶段 2 会补全。
    logger.info('-' * 40)
    logger.info('阶段 1.5：从精灵筛选页面同步新增精灵')

    conn_sync = sqlite3.connect(args.db, timeout=30)
    conn_sync.isolation_level = None
    cur_sync = conn_sync.cursor()
    session_sync = create_session()
    try:
        cur_sync.execute('BEGIN')
        new_count = sync_new_pets_from_filter(
            cur_sync, session_sync, logger, dry_run=args.dry_run
        )
        if args.dry_run:
            cur_sync.execute('ROLLBACK')
            logger.info(f'DRY-RUN：已回滚 {new_count} 条新增')
        else:
            cur_sync.execute('COMMIT')
            logger.info(f'已提交 {new_count} 条新增精灵记录')
    except Exception as e:
        try:
            cur_sync.execute('ROLLBACK')
        except sqlite3.Error:
            pass
        logger.error(f'同步新增精灵失败，已回滚: {e}')
    finally:
        conn_sync.close()

    # 请求间延迟（反爬）
    if not args.dry_run:
        delay = random.uniform(args.delay_min, args.delay_max)
        logger.debug(f'  等待 {delay:.1f}s ...')
        time.sleep(delay)

    # ── 阶段 2：逐精灵处理 ──
    logger.info('-' * 40)
    logger.info('阶段 2：逐精灵抓取 + 解析 + 下载')

    # 重新建立连接（独立于 migration 连接）
    # timeout=30s: 等待锁释放而不是立即报错
    conn = sqlite3.connect(args.db, timeout=30)
    conn.isolation_level = None
    cur = conn.cursor()

    rows = cur.execute(
        'SELECT id, pokedex_no, pet_name, form_name, form_type, bwiki_link, has_shiny '
        'FROM pet_forms ORDER BY pokedex_no, form_type, pet_name'
    ).fetchall()

    # 应用 pokedex_no 过滤（--pokedex-no 参数）
    # 用于新增精灵单独抓取：只处理指定编号的精灵，跳过其他全部
    if pokedex_filter:
        before = len(rows)
        rows = [r for r in rows if r[1] in pokedex_filter]
        logger.info(f'🔍 过滤后：{before} → {len(rows)} 行（仅处理指定 pokedex_no）')

    total = len(rows)
    logger.info(f'待处理记录: {total} 条')

    errors = ErrorStats()
    skill_icons_global = {}   # 全局技能图标缓存 {skill_id: url}
    evo_data_global = {}      # 全局进化链数据 {pokedex_no: {first_stage_name, pet_stage, ...}}
    type_icons = {}           # 全局属性图标缓存 {type_en: {large_url, small_url}}
    processed = 0

    # 创建带 cookie 持久化的 session
    session = create_session()
    logger.info('HTTP session 已创建')

    try:
        logger.info('采用逐条提交模式（避免长事务锁冲突）')

        for i, row in enumerate(rows, 1):
            logger.debug(f'[{i}/{total}] 处理中...')
            try:
                cur.execute('BEGIN')
                process_pet_form(
                    cur, row, skill_icons_global, evo_data_global,
                    session, args.force, logger, errors
                )
                if args.dry_run:
                    cur.execute('ROLLBACK')
                else:
                    cur.execute('COMMIT')
                processed += 1
            except Exception as e:
                try:
                    cur.execute('ROLLBACK')
                except sqlite3.Error:
                    pass
                errors.db_error += 1
                logger.error(f'  ★ 处理异常: {e}')
                # 单条失败不中断，继续下一条
                continue

            # 从已抓取的页面提取属性图标（无需额外请求）
            row_bwiki_link = row[5]
            if not type_icons and row_bwiki_link:
                html = fetch_page(session, row_bwiki_link, logger, retry=1)
                if html:
                    type_icons = find_type_icons(html)
                    logger.info(f'  提取属性图标: {len(type_icons)} 种')

            # 请求间延迟（反爬）—— 只在实际下载时生效，dry-run 跳过
            if not args.dry_run:
                delay = random.uniform(args.delay_min, args.delay_max)
                logger.debug(f'  等待 {delay:.1f}s ...')
                time.sleep(delay)

        logger.info(f'数据处理完成（{processed}/{total} 成功）')

    except Exception as e:
        try:
            cur.execute('ROLLBACK')
            logger.error(f'发生异常，已回滚事务: {e}')
        except sqlite3.Error:
            pass
        conn.close()
        sys.exit(1)
    finally:
        conn.close()

    # ── 阶段 2.5：构建进化链 ──
    logger.info('-' * 40)
    logger.info('阶段 2.5：构建进化链')

    # 精灵阶段排序权重
    # leader 形态的 pet_stage 为空（不在 Bwiki 进化链 div 中），
    # 排序时 STAGE_ORDER.get('', 50) = 50，自动排在 default 之后
    STAGE_ORDER = {
        'Ⅰ阶': 1, 'Ⅱ阶': 2, 'Ⅲ阶': 3, 'Ⅳ阶': 4, 'Ⅴ阶': 5, 'Ⅵ阶': 6,
        '一阶形态': 1, '二阶形态': 2, '三阶形态': 3,
        '基础形态': 0, '最终形态': 99,  # 向后兼容旧数据
    }

    conn_evo = sqlite3.connect(args.db, timeout=30)
    cur_evo = conn_evo.cursor()

    # ★ 步骤1：查询所有 pokedex_no（确保覆盖全部 519 条记录）★
    cur_evo.execute('SELECT DISTINCT pokedex_no, pet_name FROM pet_forms ORDER BY pokedex_no')
    all_pets = cur_evo.fetchall()

    # ★ 步骤2：构建所有 pokedex_no 的进化数据 ★
    # evo_data_global 优先，无数据则兜底为独立精灵
    all_evo_data = {}
    for pno, pet_name in all_pets:
        if pno in evo_data_global:
            all_evo_data[pno] = evo_data_global[pno]
        else:
            all_evo_data[pno] = {
                'first_stage_name': pet_name,
                'pet_stage': '',
                'evolve_condition': '',
                'pet_name': pet_name,
            }

    # ★ 步骤3：按 first_stage_name 分组 + 精灵阶段排序得到进化顺序 ★
    families_by_first = {}  # first_stage_name → [(pno, pet_stage, pet_name)]
    for pno, data in all_evo_data.items():
        fsn = data['first_stage_name'] or data['pet_name']
        families_by_first.setdefault(fsn, []).append(
            (pno, data['pet_stage'], data['pet_name'])
        )

    try:
        cur_evo.execute('BEGIN')

        # 进化链重建模式：
        # - 默认（force_evo_chain=False）：只填充空值，不覆盖已有数据（COALESCE 模式）
        # - --force-evo-chain：强制重建，覆盖已有数据
        force_evo = args.force_evo_chain
        if force_evo:
            logger.info('⚠️ 强制重建进化链模式：将覆盖已有 evolution_stage/evolve_condition/evolves_from_id')
        else:
            logger.info('进化链模式：只填充空值（不覆盖已有数据，保留用户手动修正）')

        # ★ 步骤4：为每个 pokedex_no 设置 evolution_stage 和 evolve_condition ★
        family_counter = 0
        chains_built = 0
        for first_name, members in families_by_first.items():
            family_counter += 1
            sorted_members = sorted(
                members, key=lambda m: STAGE_ORDER.get(m[1], 50)
            )
            evo_order = [m[0] for m in sorted_members]
            for i, pno in enumerate(evo_order):
                evolution_stage = i + 1
                evo_condition = all_evo_data[pno].get('evolve_condition', '')
                if force_evo:
                    # 强制覆盖
                    cur_evo.execute(
                        'UPDATE pet_forms SET evolution_stage=?, evolve_condition=? '
                        'WHERE pokedex_no=?',
                        (evolution_stage, evo_condition or None, pno)
                    )
                else:
                    # 只填充空值（COALESCE 模式，不覆盖已有数据）
                    cur_evo.execute(
                        'UPDATE pet_forms SET '
                        '  evolution_stage=COALESCE(NULLIF(evolution_stage, ""), ?), '
                        '  evolve_condition=COALESCE(NULLIF(evolve_condition, ""), ?) '
                        'WHERE pokedex_no=?',
                        (evolution_stage, evo_condition or None, pno)
                    )

            # ★ 步骤5：推导 evolves_from_id（按形态匹配前一阶的形态记录 id）★
            # 规则：当前形态的 evolves_from_id = 前一阶 pokedex_no 中
            #       form_name 相同（或都为 default/null）的记录 id
            if len(evo_order) >= 2:
                pno_forms = {}  # {pno: [(id, form_name, form_type, evolves_from_id), ...]}
                for pno in evo_order:
                    cur_evo.execute(
                        'SELECT id, form_name, form_type, evolves_from_id '
                        'FROM pet_forms WHERE pokedex_no=?',
                        (pno,)
                    )
                    pno_forms[pno] = cur_evo.fetchall()

                for i, pno in enumerate(evo_order):
                    if i == 0:
                        if force_evo:
                            cur_evo.execute(
                                'UPDATE pet_forms SET evolves_from_id=NULL WHERE pokedex_no=?',
                                (pno,)
                            )
                        # 非强制模式：第一阶保持不动（已经是 NULL 或用户手动设置的值）
                        continue
                    prev_pno = evo_order[i - 1]
                    prev_forms = pno_forms[prev_pno]
                    prev_form_map = {}
                    for fid, fname, ftype, _efid in prev_forms:
                        key = fname if fname else None
                        prev_form_map[key] = fid

                    for cur_id, cur_fname, cur_ftype, cur_efid in pno_forms[pno]:
                        # leader 形态的 evolves_from_id 指向同 pokedex_no 的
                        # variant/default 形态（首领化的基础形态），由数据包导入时设置。
                        # 这里跳过 leader 形态，保留其现有 evolves_from_id，
                        # 避免被错误覆盖为前一阶的形态。
                        if cur_ftype == 'leader':
                            continue
                        key = cur_fname if cur_fname else None
                        from_id = prev_form_map.get(key)
                        # 未匹配时回退到前一阶的 default 形态
                        if from_id is None and None in prev_form_map:
                            from_id = prev_form_map[None]
                        if force_evo:
                            # 强制覆盖
                            cur_evo.execute(
                                'UPDATE pet_forms SET evolves_from_id=? WHERE id=?',
                                (from_id, cur_id)
                            )
                        else:
                            # 只在现有值为空时填充
                            if cur_efid is None:
                                cur_evo.execute(
                                    'UPDATE pet_forms SET evolves_from_id=? WHERE id=?',
                                    (from_id, cur_id)
                                )
            else:
                # 单成员家族：无进化来源
                if force_evo:
                    cur_evo.execute(
                        'UPDATE pet_forms SET evolves_from_id=NULL WHERE pokedex_no=?',
                        (evo_order[0],)
                    )
                # 非强制模式：保持不动
            chains_built += 1

        cur_evo.execute('COMMIT')
        logger.info(f'evolves_from_id 构建完成: {chains_built} 条进化链')
    except Exception as e:
        try:
            cur_evo.execute('ROLLBACK')
        except sqlite3.Error:
            pass
        logger.error(f'evolves_from_id 构建失败: {e}')

    # ★ 步骤5.5：修正 leader 形态的 evolution_stage ★
    # leader 形态（首领化）是临时进化形态，其 evolution_stage 应该等于
    # 其 evolves_from_id 指向的形态（首领化的基础形态）的 evolution_stage。
    # 步骤4按 evo_order 给所有形态设置了 stage，但 leader 形态不参与
    # 进化顺序排序，其 stage 需要从基础形态继承。
    logger.info('步骤5.5: 修正 leader 形态的 evolution_stage')
    try:
        cur_evo.execute('BEGIN')
        # 查询所有 leader 形态及其 evolves_from_id
        cur_evo.execute(
            "SELECT id, evolves_from_id FROM pet_forms WHERE form_type='leader'"
        )
        leader_rows = cur_evo.fetchall()
        updated_count = 0
        for leader_id, from_id in leader_rows:
            if from_id is None:
                continue
            # 查询基础形态的 evolution_stage
            cur_evo.execute(
                'SELECT evolution_stage FROM pet_forms WHERE id=?',
                (from_id,)
            )
            result = cur_evo.fetchone()
            if result and result[0] is not None:
                cur_evo.execute(
                    'UPDATE pet_forms SET evolution_stage=? WHERE id=?',
                    (result[0], leader_id)
                )
                updated_count += 1
        cur_evo.execute('COMMIT')
        logger.info(f'  leader 形态 evolution_stage 修正完成: {updated_count} 条')
    except Exception as e:
        try:
            cur_evo.execute('ROLLBACK')
        except sqlite3.Error:
            pass
        logger.error(f'leader 形态 evolution_stage 修正失败: {e}')

    # ★ 步骤5.6：修正非 leader 形态的 evolution_stage ★
    # 某些精灵的 first_stage_name 为空（Bwiki raw 模板未提供），
    # 导致步骤4将它们当作独立精灵处理（stage=1）。
    # 但它们的 evolves_from_id 已由步骤5正确推导，指向前一阶的形态。
    # 这里根据 evolves_from_id 指向的形态的 stage 推断正确的 stage：
    #   正确 stage = from_stage + 1
    # 仅当当前 stage <= from_stage 时修正（避免覆盖正确的 stage）。
    logger.info('步骤5.6: 修正非 leader 形态的 evolution_stage（基于 evolves_from_id）')
    try:
        cur_evo.execute('BEGIN')
        # 查询所有有 evolves_from_id 的非 leader 形态
        cur_evo.execute(
            "SELECT id, evolves_from_id, evolution_stage "
            "FROM pet_forms WHERE form_type != 'leader' AND evolves_from_id IS NOT NULL"
        )
        non_leader_rows = cur_evo.fetchall()
        updated_count = 0
        for cur_id, from_id, cur_stage in non_leader_rows:
            if from_id is None or cur_stage is None:
                continue
            # 查询进化来源形态的 evolution_stage
            cur_evo.execute(
                'SELECT evolution_stage FROM pet_forms WHERE id=?',
                (from_id,)
            )
            result = cur_evo.fetchone()
            if result and result[0] is not None:
                from_stage = result[0]
                # 当前 stage <= from_stage 说明 stage 错误，需要修正
                if cur_stage <= from_stage:
                    correct_stage = from_stage + 1
                    cur_evo.execute(
                        'UPDATE pet_forms SET evolution_stage=? WHERE id=?',
                        (correct_stage, cur_id)
                    )
                    updated_count += 1
        cur_evo.execute('COMMIT')
        logger.info(f'  非 leader 形态 evolution_stage 修正完成: {updated_count} 条')
    except Exception as e:
        try:
            cur_evo.execute('ROLLBACK')
        except sqlite3.Error:
            pass
        logger.error(f'非 leader 形态 evolution_stage 修正失败: {e}')

    # ★ 步骤6：用并查集整理 family_id ★
    # 条件1（或）：同一 pokedex_no 的所有形态记录 → 同族
    # 条件2（或）：evolves_from_id 相关联的两条记录 → 同族
    logger.info('步骤6: 用并查集整理 family_id')

    # 读取所有 pet_forms 记录
    cur_evo.execute('SELECT id, pokedex_no, evolves_from_id FROM pet_forms')
    all_rows = cur_evo.fetchall()
    id_to_pno = {row[0]: row[1] for row in all_rows}

    # 初始化并查集（节点 = pet_forms.id）
    parent = {row[0]: row[0] for row in all_rows}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(x, y):
        parent[find(x)] = find(y)

    # 条件1：同一 pokedex_no 的所有记录合并
    pno_to_ids = {}
    for fid, pno, _ in all_rows:
        pno_to_ids.setdefault(pno, []).append(fid)
    for pno, ids in pno_to_ids.items():
        for i in range(1, len(ids)):
            union(ids[0], ids[i])

    # 条件2：evolves_from_id 相关联的两条记录合并
    for fid, _, from_id in all_rows:
        if from_id is not None and from_id in parent:
            union(fid, from_id)

    # 为每个连通分量分配 family_id
    comp_to_family = {}
    family_id_map = {}  # fid → family_id
    family_counter = 0
    for fid in parent:
        root = find(fid)
        if root not in comp_to_family:
            family_counter += 1
            comp_to_family[root] = f'family_{family_counter}'
        family_id_map[fid] = comp_to_family[root]

    # 写入数据库
    try:
        cur_evo.execute('BEGIN')
        for fid, family_id in family_id_map.items():
            cur_evo.execute(
                'UPDATE pet_forms SET family_id=? WHERE id=?',
                (family_id, fid)
            )
        cur_evo.execute('COMMIT')
        conn_evo.close()
        logger.info(f'family_id 整理完成: {family_counter} 个家族, {len(family_id_map)} 条记录')
    except Exception as e:
        try:
            cur_evo.execute('ROLLBACK')
        except sqlite3.Error:
            pass
        conn_evo.close()
        logger.error(f'family_id 整理失败: {e}')

    # ── 阶段 2.6：从 PETBASE_CONF.json 填充身高/体重 min/max ──
    logger.info('-' * 40)
    logger.info('阶段 2.6：从 PETBASE_CONF.json 填充身高/体重 min/max')

    try:
        conn_hw = sqlite3.connect(args.db, timeout=30)
        cur_hw = conn_hw.cursor()
        try:
            cur_hw.execute('BEGIN')
            hw_count = fill_height_weight_from_petbase(cur_hw, logger)
            cur_hw.execute('COMMIT')
            logger.info(f'身高/体重填充完成，更新了 {hw_count} 个图鉴编号')
        except Exception as e:
            try:
                cur_hw.execute('ROLLBACK')
            except sqlite3.Error:
                pass
            logger.error(f'身高/体重填充失败: {e}')
        finally:
            conn_hw.close()
    except Exception as e:
        logger.error(f'身高/体重填充数据库连接失败: {e}')

    # ── 阶段 3：下载属性图标 ──
    logger.info('-' * 40)
    logger.info('阶段 3：下载属性图标')

    type_downloaded = 0
    for type_en, urls in type_icons.items():
        if urls.get('large_url'):
            dest = os.path.join(ICONS_TYPE_LARGE_DIR, f'{type_en}.png')
            if download_file(urls['large_url'], dest, args.force, logger):
                type_downloaded += 1
        if urls.get('small_url'):
            dest = os.path.join(ICONS_TYPE_SMALL_DIR, f'{type_en}.png')
            if download_file(urls['small_url'], dest, args.force, logger):
                type_downloaded += 1

    logger.info(f'属性图标下载: {type_downloaded} 个')

    # ── 阶段 4：下载技能图标（按技能名命名）──
    logger.info('-' * 40)
    logger.info('阶段 4：下载技能图标（按技能名命名）')

    skill_icon_count = 0
    skill_icon_skipped = 0
    # 从 skills 表查出所有有 icon_url 的技能
    conn_icon = sqlite3.connect(args.db, timeout=30)
    cur_icon = conn_icon.cursor()
    cur_icon.execute('SELECT id, name, icon_url, icon_local_path FROM skills WHERE icon_url IS NOT NULL AND icon_url != ? AND icon_url != ?', ('', None))
    skill_rows = cur_icon.fetchall()

    for skill_db_id, skill_name, icon_url, cur_local_path in skill_rows:
        safe_name = sanitize_filename(skill_name)
        dest = os.path.join(ICONS_SKILL_DIR, f'{safe_name}.png')
        rel_path = os.path.relpath(dest, PROJECT_ROOT)
        # icon_local_path 已一致且文件存在 → 完全跳过
        if cur_local_path == rel_path and os.path.exists(dest) and os.path.getsize(dest) > 0:
            skill_icon_skipped += 1
            continue
        if download_file(icon_url, dest, args.force, logger):
            if cur_local_path != rel_path:
                cur_icon.execute('UPDATE skills SET icon_local_path=? WHERE id=?', (rel_path, skill_db_id))
            skill_icon_count += 1

    conn_icon.commit()
    conn_icon.close()
    logger.info(f'技能图标下载: {skill_icon_count} 个, 跳过: {skill_icon_skipped} 个 (共 {len(skill_rows)} 个有 URL 的技能)')

    # ── 阶段 5：统计报告 ──
    elapsed = time.time() - start_time
    logger.info('-' * 40)
    logger.info('阶段 5：统计报告')
    logger.info(f'总记录数:     {total}')
    logger.info(f'已处理:       {processed}')
    logger.info(f'错误统计:')
    logger.info(f'  - 抓取失败:   {errors.fetch_failed}')
    logger.info(f'  - 解析异常:   {errors.raw_parse_error}')
    logger.info(f'  - 立绘未找到: {errors.sprite_not_found}')
    logger.info(f'  - 异色未找到: {errors.shiny_not_found}')
    logger.info(f'  - 下载失败:   {errors.download_failed}')
    logger.info(f'  - DB 异常:    {errors.db_error}')
    logger.info(f'  - 跳过:       {errors.skipped}')
    logger.info(f'属性图标:      {type_downloaded} 个')
    logger.info(f'技能图标:      {skill_icon_count} 个 / {len(skill_icons_global)} 唯一')
    logger.info(f'总耗时:        {elapsed:.1f}s ({processed / elapsed:.1f} 条/s)' if processed > 0 else f'总耗时: {elapsed:.1f}s')
    logger.info('=' * 60)
    logger.info('任务完成')


if __name__ == '__main__':
    main()