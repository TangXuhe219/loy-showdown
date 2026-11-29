"""从 pak-public-kit JSON 生成 Dart 映射文件，用于预置 assets 资源加载。

生成映射：
1. petSpriteAssetMap：{中文名|form_type|form_name} → 立绘基础文件名
2. petHeadAssetMap：{中文名|form_type|form_name} → 标准头像基础文件名
3. petHeadBigAssetMap：{中文名|form_type|form_name} → 高清头像基础文件名
4. traitPinyinMap：{特性中文名} → 特性图标拼音
5. skillPinyinMap：{技能中文名} → 技能图标拼音（用于技能图标文件名 JN_{拼音}.webp）

异色（shiny）规则：
  所有资源的基础名存储在映射表中，异色版本通过在基础名后追加 `_yise` 获得。
  运行时构造方式：`base + '_yise'`，若文件不存在则回退到普通版本。

映射逻辑：
- key 格式：{中文精灵名}|{form_type}|{form_name 或空}
  例：'喵喵|default|'、'火神|leader|'、'鸭吉吉|variant|蓬松的样子'
- value 格式：文件名（不含路径和扩展名）
  例：'JL_miaomiao'、'JL_huoshen_leader'、'headicon_huohua'

命名规则总表（覆盖所有形态×异色组合，预留未来扩展）：

  立绘（prefix=JL_）：
  | 形态       | 普通                              | 异色                                    |
  |-----------|----------------------------------|-----------------------------------------|
  | 默认       | JL_{petname}                     | JL_{petname}_yise                       |
  | 首领       | JL_{petname}_leader              | JL_{petname}_leader_yise                |
  | 变体       | JL_{petname}_{form拼音}          | JL_{petname}_{form拼音}_yise            |
  | 变体首领   | JL_{petname}_{form拼音}_leader   | JL_{petname}_{form拼音}_leader_yise     |

  标准头像（prefix=headicon_）：
  | 形态       | 普通                                   | 异色                                         |
  |-----------|----------------------------------------|----------------------------------------------|
  | 默认       | headicon_{petname}                     | headicon_{petname}_yise                      |
  | 首领       | headicon_{petname}_leader              | headicon_{petname}_leader_yise               |
  | 变体       | headicon_{petname}_{form拼音}          | headicon_{petname}_{form拼音}_yise           |
  | 变体首领   | headicon_{petname}_{form拼音}_leader   | headicon_{petname}_{form拼音}_leader_yise    |

  高清头像（prefix=headicon_256_）：
  | 形态       | 普通                                        | 异色                                              |
  |-----------|---------------------------------------------|---------------------------------------------------|
  | 默认       | headicon_256_{petname}                      | headicon_256_{petname}_yise                       |
  | 首领       | headicon_256_{petname}_leader               | headicon_256_{petname}_leader_yise                |
  | 变体       | headicon_256_{petname}_{form拼音}           | headicon_256_{petname}_{form拼音}_yise            |
  | 变体首领   | headicon_256_{petname}_{form拼音}_leader    | headicon_256_{petname}_{form拼音}_leader_yise     |

  注：变体首领（variant_leader）目前游戏数据中暂未出现，命名规则已预留。
      未来若游戏新增该形态，只需按规则命名资源文件即可，无需修改映射逻辑。

用法：
    python tools/generate_asset_map_dart.py
"""
import json
import os
import re
import sys

# ── 路径常量 ──
PROJ_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAK_PETS_DIR = os.path.join(
    PROJ_ROOT, 'temp_references', 'github_references',
    'pak-public-kit', 'output', 'data', 'pets',
)
# moves.json 所在目录（与 PAK_PETS_DIR 同级，位于 .../pak-public-kit/output/data/）
PAK_MOVES_DIR = os.path.join(
    PROJ_ROOT, 'temp_references', 'github_references',
    'pak-public-kit', 'output', 'data',
)
# moves.json 的 fallback 位置（rocom.aoe.top，pak-public-kit 数据缺失时使用）
# 实测 pak-public-kit/output/data/ 下暂无 moves.json，rocom.aoe.top 的数据结构与
# normalize_moves_to_flat_list 兼容（数组形式，含 localized.zh.name）
ROCOM_MOVES_DIR = os.path.join(
    PROJ_ROOT, 'temp_references', 'github_references',
    'rocom.aoe.top', 'public', 'data',
)
DST_FILE = os.path.join(PROJ_ROOT, 'lib', 'data', 'pet_asset_map.dart')
DB_FILE = os.path.join(PROJ_ROOT, '.dev_data', 'loy_showdown.sqlite')

# 零宽字符清理
ZERO_WIDTH_RE = re.compile(r'[\u200b-\u200d\ufeff]')

# 罗马数字归一化
ROMAN_MAP = str.maketrans({
    'Ⅰ': 'I', 'Ⅱ': 'II', 'Ⅲ': 'III', 'Ⅳ': 'IV', 'Ⅴ': 'V',
    'Ⅵ': 'VI', 'Ⅶ': 'VII', 'Ⅷ': 'VIII', 'Ⅸ': 'IX', 'Ⅹ': 'X',
    'Ⅺ': 'XI', 'Ⅻ': 'XII',
})


def normalize_name(name: str) -> str:
    """名称归一化：去零宽字符 + 罗马数字转拉丁字母。"""
    if not name:
        return ''
    name = ZERO_WIDTH_RE.sub('', name)
    name = name.translate(ROMAN_MAP)
    return name


def extract_filename_from_path(path: str) -> str:
    """从资源路径提取文件名（不含扩展名）。

    例：'assets/webp/.../Pet1024/JL_miaomiao.webp' → 'JL_miaomiao'
    """
    if not path:
        return ''
    basename = os.path.basename(path)
    return os.path.splitext(basename)[0]


# ── 资源目录（实际存在文件的位置）──
# 注：pak-public-kit/output/data/pets/ 目录不存在，原脚本数据源缺失。
# 新数据源：DB pet_forms 表 + assets 目录下实际 .webp 文件验证。
ASSETS_HEAD_DIR = os.path.join(
    PROJ_ROOT, 'assets', 'images', 'icons', 'pets', 'head',
)
ASSETS_HEAD_BIG_DIR = os.path.join(
    PROJ_ROOT, 'assets', 'images', 'icons', 'pets', 'head_big',
)
ASSETS_SPRITE_DIR = os.path.join(
    PROJ_ROOT, 'assets', 'images', 'sprites', 'pets',
)
# PNG 回退目录（2026-07-21 新增）：
# 部分精灵只有 PNG 立绘而无 WebP 版本（如圣水迪莫 JL_shengshuidimo.png），
# 在 WebP 目录未命中时回退查此目录。
ASSETS_SPRITE_PNG_FALLBACK_DIR = os.path.join(
    PROJ_ROOT, 'assets', 'sprites', 'pets',
)
# 2026-07-27 新增：标准头像 PNG 回退目录
# assets/icons/pets/head/ 含 475 个 Bwiki 下载的 png 头像（如魔力猫 headicon_molimao.png），
# 与 assets/images/icons/pets/head/ 的 1025 个 webp 互补。
# 修复前 generate_asset_map_dart.py 仅查 webp 目录，导致 290+ 精灵头像映射缺失（如魔力猫）。
ASSETS_HEAD_PNG_FALLBACK_DIR = os.path.join(
    PROJ_ROOT, 'assets', 'icons', 'pets', 'head',
)
# 高清头像暂无 PNG 回退目录（assets/icons/pets/head_big/ 不存在，Bwiki 资源仅含标准头像 png）


def _pinyin(name: str) -> str:
    """中文转拼音（小写连写）。

    使用 pypinyin，未安装时返回空串并打印警告。
    与 moves.json 的技能拼音生成方式保持一致。
    """
    lazy_pinyin, Style = try_import_pypinyin()
    if not lazy_pinyin or not name:
        return ''
    return ''.join(lazy_pinyin(name, style=Style.NORMAL)).lower()


def _webp_exists(dir_path: str, basename: str) -> bool:
    """验证 `dir_path/basename.webp` 是否存在。"""
    if not basename or not dir_path:
        return False
    return os.path.isfile(os.path.join(dir_path, basename + '.webp'))


def _png_exists(dir_path: str, basename: str) -> bool:
    """验证 `dir_path/basename.png` 是否存在。"""
    if not basename or not dir_path:
        return False
    return os.path.isfile(os.path.join(dir_path, basename + '.png'))


def _first_existing_candidate(
    dir_path: str,
    candidates: list[str],
    png_fallback_dir: str | None = None,
    enable_prefix_scan: bool = False,
) -> str | None:
    """从候选文件名列表中返回第一个存在的（不含扩展名），都未命中返回 None。

    逐候选查找：对每个候选先查 `.webp`（dir_path），未命中再查 `.png`（png_fallback_dir）。
    2026-07-21 修订：改为逐候选查找（原实现是先查完所有 webp 再查所有 png，
    导致 `JL_dimo.webp` 抢先匹配了圣水迪莫的 `JL_shengshuidimo.png`）。

    前缀扫描回退（2026-07-21 新增）：
    当所有候选都未精确命中时，扫描目录查找以第一个候选为前缀的文件。
    用于处理边缘情况：部分精灵的 default 形态立绘文件名带形态后缀
    （如 JL_qianjihaizhen_benlaideyangzi.png），无法通过精确候选匹配。
    排除异色文件（`_yise` 后缀）避免误匹配。
    """
    # 1. 精确匹配
    for cand in candidates:
        if _webp_exists(dir_path, cand):
            return cand
        if png_fallback_dir and _png_exists(png_fallback_dir, cand):
            return cand
    # 2. 前缀扫描回退（可选，仅用于 sprite 目录）
    if enable_prefix_scan and candidates:
        prefix = candidates[0]  # 用第一个候选作为前缀
        # 扫描 webp 目录
        result = _scan_prefix_match(dir_path, prefix)
        if result:
            return result
        # 扫描 png 目录
        if png_fallback_dir:
            result = _scan_prefix_match(png_fallback_dir, prefix)
            if result:
                return result
    return None


def _scan_prefix_match(dir_path: str, prefix: str) -> str | None:
    """扫描目录查找以 prefix 开头且不含 `_yise` 后缀的文件。

    返回第一个匹配的文件名（不含扩展名），未找到返回 None。
    用于边缘情况回退（蹦蹦果/千棘海针/权杖-V 等精灵的 default
    形态立绘文件名带形态后缀，无法通过精确候选匹配）。

    2026-07-21 新增罗马数字归一化：ASCII V ↔ Unicode ⅴ 等双向匹配，
    处理"权杖-V"（DB ASCII）与 `JL_quanzhang-ⅴ.png`（本地 Unicode）的匹配。
    """
    if not dir_path or not prefix or not os.path.isdir(dir_path):
        return None
    roman_map = {
        'ⅰ': 'i', 'ⅱ': 'ii', 'ⅲ': 'iii', 'ⅳ': 'iv', 'ⅴ': 'v',
        'ⅵ': 'vi', 'ⅶ': 'vii', 'ⅷ': 'viii', 'ⅸ': 'ix', 'ⅹ': 'x',
        'ⅺ': 'xi', 'ⅻ': 'xii',
        'Ⅰ': 'I', 'Ⅱ': 'II', 'Ⅲ': 'III', 'Ⅳ': 'IV', 'Ⅴ': 'V',
        'Ⅵ': 'VI', 'Ⅶ': 'VII', 'Ⅷ': 'VIII', 'Ⅸ': 'IX', 'Ⅹ': 'X',
        'Ⅺ': 'XI', 'Ⅻ': 'XII',
    }
    norm_prefix = prefix.lower()
    for u, a in roman_map.items():
        norm_prefix = norm_prefix.replace(u, a.lower())
    for f in os.listdir(dir_path):
        name, ext = os.path.splitext(f)
        if ext.lower() not in ('.webp', '.png'):
            continue
        if '_yise' in name:
            continue
        if name.startswith(prefix) and name != prefix:
            return name
        # 罗马数字归一化匹配
        norm_name = name.lower()
        for u, a in roman_map.items():
            norm_name = norm_name.replace(u, a.lower())
        # 用原始文件名 != 原始前缀判断（而非归一化后），避免
        # ASCII V 与 Unicode ⅴ 归一化后相同但被 != 条件误排除
        if norm_name.startswith(norm_prefix) and name != prefix:
            return name
    return None


def build_maps() -> tuple[dict, dict, dict, dict]:
    """扫描 DB pet_forms + 验证 assets 文件存在性，构建映射表。

    数据源（替代原 pak-public-kit/output/data/pets/，该目录不存在）：
    - DB pet_forms 表：pet_name, form_name, form_type, pokedex_no
    - assets/images/icons/pets/head/（标准头像）
    - assets/images/icons/pets/head_big/（高清头像）
    - assets/images/sprites/pets/（立绘）

    命名规则（基于实际文件观察，非 pak-public-kit 推断）：
    - default: `headicon_256_{pet_py}`（如 headicon_256_huoshen）
    - leader: 优先 `headicon_256_{base_py}_shouling`（base = 同 pno 的 default pet_name），
              未命中则退化到 `headicon_256_{base_py}`（default 文件），
      再未命中尝试 `headicon_256_{leader_py}`（用 leader 自身拼音）。
      实际文件后缀为 `_shouling`（如 headicon_256_huoshen_shouling.webp），
      不再转换为 `_leader`，与文件系统保持一致。
    - variant: 优先 `headicon_256_{pet_py}_{form_py}`（form_name 拼音后缀），
      未命中退化到 `headicon_256_{pet_py}`（default 文件），
      再未命中尝试 `headicon_256_{pet_py}_yidi`（_yidi 异体后缀，部分精灵如惊噬兽有此命名）。

    返回：(spriteMap, headMap, headBigMap, traitMap)
    """
    sprite_map: dict[str, str] = {}
    head_map: dict[str, str] = {}
    head_big_map: dict[str, str] = {}
    trait_map: dict[str, str] = {}  # trait_map 由 build_trait_map_with_pinyin 单独生成

    # pypinyin 检查
    lazy_pinyin, Style = try_import_pypinyin()
    if not lazy_pinyin:
        print('[WARN] pypinyin 未安装，精灵映射表为空。请运行: pip install pypinyin')
        return sprite_map, head_map, head_big_map, trait_map

    # 拼音覆盖表：pypinyin 转换结果与 pak 官方命名不一致的精灵。
    #
    # 数据来源：对比 pypinyin 转换结果与 pak 源数据 Pets.json 的 name 字段，
    # 仅覆盖 A 类差异（纯拼音差异），D 类（占位名/完全不同命名）不覆盖。
    #
    # 覆盖原则：仅当 pak 源 HeadIcon/{id}.webp 存在且项目已有 pak 命名的资源文件时才 override。
    # override 后 to_pinyin 返回的拼音用于构造候选文件名（如 headicon_{py}.webp），
    # 使脚本能找到 pak 导入的正确资源。
    #
    # 验证脚本：tools/verify_pinyin_overrides.py（可复现验证每个条目的 pak 源和项目资源是否存在）
    # 3 个精灵（徘徊爪爪/瑰眼仔/雷鸣小子）因项目资源缺失暂未加入，待 pak 源补下载后再追加
    PINYIN_OVERRIDES: dict[str, str] = {
        '魔力猫': 'molimiao',                    # mao→miao（pak id=3007）
        '海豹船长': 'haibaochuangzhang',          # chuan→chuang（少 g）
        '爆焰喷喷': 'baoyanpengpeng',             # pen→peng（少 g）
        '学院呱呱': 'xueyuanguagua',              # gu→guagua（少一个 gua）
        '帕尔萨斯': 'paersasi2',                  # 多了数字 2
        '小鼠獭': 'xiaoshulan',                   # ta→lan
        '幽冥眼': 'youmingzhiyan',                # 少 zhi
        '秩序鱿墨': 'zhixumoyu',                  # youmo→moyu（字序调换）
        '蓝珠天鹅': 'lanzhutianer',               # tiane→tianer
        '春兔': 'chuntuxiaozi',                   # 少 xiaozi
        '治愈兔': 'zhiyuhuowa',                   # tu→huowa
        '奇丽果': 'qilihua_boss',                 # guo→hua_boss（leader 形态）
        '圣剑骑士': 'shengjianX_shouling',        # qishi→X（leader 形态）
        '伊兰龙': 'yilanyalong_shouling',         # long→yalong（leader 形态）
        '千棘海针': 'qianjikui_shouling',         # haizhen→kui（leader 形态）
        '恶魔狼王': 'emolang_shouling',           # wang→shouling（leader 形态）
        '鸭吉吉国王': 'yajiji_shouling',          # guowang→shouling（leader 形态）
    }

    # ── 立绘专属覆盖（2026-08-06 新增）──
    # 部分首领/变体形态的立绘文件名无法通过拼音候选链推导：
    # 1. 拼音与资源文件名不一致（如 恶魔狼王 → JL_emolangwang，纯拼音，而非 pak 的 _shouling）
    # 2. 首领形态仅有 base_py 共享回退候选（2026-08-05「根治回退共享」后仅专属候选才写入映射），
    #    但运行时立绘查找没有实现文档承诺的 {petName}|default| 兜底，导致这些形态占位图。
    #
    # 此表为扩展点：未来新资源若命名无法推导，直接在此追加一行即可，
    # 无需修改候选链逻辑。key 格式与映射表一致：{中文名}|{form_type}|{form_name}。
    # 生成时校验文件存在性，缺失则跳过并告警（不中断生成）。
    SPRITE_OVERRIDES: dict[str, str] = {
        '恶魔狼王|leader|': 'JL_emolangwang',
        '圣剑骑士|leader|': 'JL_shengjianqishi',
        '千棘海针|leader|本来的样子': 'JL_qianjihaizhen_benlaideyangzi',
        '千棘海针|leader|磨损的样子': 'JL_qianjihaizhen_mosundeyangzi',
        '幽冥眼|variant|睁眼的样子': 'JL_youmingzhiyan',
        '幽冥眼|variant|闭眼的样子': 'JL_youmingzhiyan_biyan',
        # 2026-08-06 追加（错图/损坏修复）：
        # - 彩虹独角兽：原 JL_caihongdujiaoshou*.webp 为 0 字节损坏文件，
        #   pak 源（gid=5002）实际立绘文件为 JL_yilisi.webp
        # - 暮风隐者 枯叶的样子：原 JL_mufengyinzhe_f219.webp 内容实为「金黄的样子」
        #   （pHash=1576… 与 风滚暮虫 金黄 一致），应显示枯叶立绘（pHash=1d6e…）
        '彩虹独角兽|default|': 'JL_yilisi',
        '彩虹独角兽|leader|': 'JL_yilisi',
        '暮风隐者|leader|枯叶的样子': 'JL_fenggunmuchong_kuyedeyangzi',
    }

    def to_pinyin(name: str) -> str:
        if name in PINYIN_OVERRIDES:
            return PINYIN_OVERRIDES[name]
        return ''.join(lazy_pinyin(name or '', style=Style.NORMAL)).lower()

    # DB 路径检查
    if not os.path.exists(DB_FILE):
        print(f'[WARN] DB 不存在: {DB_FILE}')
        return sprite_map, head_map, head_big_map, trait_map

    import sqlite3
    conn = sqlite3.connect(DB_FILE)
    try:
        # 1) 构造 pokedex_no → default pet_name 映射
        #    用于 leader 形态通过 pokedex_no 关联到基础精灵名（拼音推导）。
        #
        #    v39 适配（2026-07-24）：form_type 语义重构后，多形态精灵的所有形态
        #    form_type 均为 'variant'（含主默认），仅查 form_type='default' 会漏掉
        #    雪绒鸟/海枝枝/鸭吉吉等多形态精灵的 pokedex_no → pet_name 映射，
        #    导致其 leader 形态无法回退到基础精灵名推导拼音。
        #    优先策略：is_primary_form=1（v39 双层字段派生值，覆盖单形态 + 多形态主默认）。
        #    兼容策略：旧库无 is_primary_form 列时，回退到 form_type='default'。
        #
        #    同 pno 可能有多行匹配（数据异常），取第一个。
        cur = conn.execute("PRAGMA table_info(pet_forms)")
        columns = [r[1] for r in cur.fetchall()]
        has_is_primary = 'is_primary_form' in columns

        if has_is_primary:
            # v39+：优先查 is_primary_form=1 的形态（含单形态 + 多形态主默认）
            cur = conn.execute(
                "SELECT pokedex_no, pet_name FROM pet_forms "
                "WHERE is_primary_form = 1 ORDER BY pokedex_no"
            )
        else:
            # v38-：兼容旧库，回退到 form_type='default'
            cur = conn.execute(
                "SELECT pokedex_no, pet_name FROM pet_forms "
                "WHERE form_type='default' ORDER BY pokedex_no"
            )
        default_name_by_pno: dict[int, str] = {}
        for row in cur.fetchall():
            pno, pet_name = row
            if pno not in default_name_by_pno:
                default_name_by_pno[pno] = pet_name

        # 2) 读取所有 pet_forms 行
        #    修复 2026-07-21：pet_forms 表无 id 列，主键为 form_uid，
        #    按 pokedex_no + pet_name + form_name 排序保证确定性输出。
        if has_is_primary:
            cur = conn.execute(
                "SELECT pokedex_no, pet_name, form_name, form_type, "
                "is_primary_form, game_pet_id "
                "FROM pet_forms ORDER BY pokedex_no, pet_name, form_name"
            )
        else:
            # 旧库无 is_primary_form 列时补 0 占位，保证行结构一致
            cur = conn.execute(
                "SELECT pokedex_no, pet_name, form_name, form_type, "
                "0, game_pet_id "
                "FROM pet_forms ORDER BY pokedex_no, pet_name, form_name"
            )
        all_rows = cur.fetchall()

        # 统计：用于打印日志
        stats = {'default_total': 0, 'default_matched': 0,
                 'leader_total': 0, 'leader_matched': 0,
                 'variant_total': 0, 'variant_matched': 0,
                 'shared_to_unique': 0,
                 'unmatched_samples': []}

        # 按精灵名分组的形态索引（key + 是否主形态），用于 default 兜底补全
        forms_by_pet: dict[str, list[tuple[str, bool]]] = {}

        # 文件复制辅助（用于 shared→unique）
        _copied_dst: set[str] = set()  # dst 绝对路径去重

        def _copy_if_not_exists(src_abs: str, dst_abs: str) -> None:
            if dst_abs in _copied_dst:
                return
            if not os.path.exists(dst_abs):
                os.makedirs(os.path.dirname(dst_abs), exist_ok=True)
                shutil.copy2(src_abs, dst_abs)
                print(f'  [COPY] {os.path.basename(dst_abs)}')
            _copied_dst.add(dst_abs)

        for row in all_rows:
            pno, pet_name, form_name, form_type, is_primary, game_pet_id = row
            pet_py = to_pinyin(pet_name)
            if not pet_py:
                continue

            # 构造映射 key（与 PetAvatarKey.mapKey 一致）
            key = f'{pet_name}|{form_type}|{form_name or ""}'
            forms_by_pet.setdefault(pet_name, []).append((key, bool(is_primary)))

            if form_type == 'default':
                stats['default_total'] += 1
                # 2026-07-21 修订：default 多形态（form_name 非空，如
                # "雪绒鸟/夏天的样子"、"海枝枝/杏黄百合"）需尝试 form_name
                # 拼音后缀，未命中再回退到 base 立绘（JL_{pet_py}）。
                # 修复前 31 条多形态未覆盖，修复后回退到 base 立绘。
                form_py = to_pinyin(form_name) if form_name else ''
                if form_py:
                    head_big_candidates = [
                        f'headicon_256_{pet_py}_{form_py}',
                        f'headicon_256_{pet_py}',
                    ]
                    head_candidates = [
                        f'headicon_{pet_py}_{form_py}',
                        f'headicon_{pet_py}',
                    ]
                    sprite_candidates = [
                        f'JL_{pet_py}_{form_py}',
                        f'JL_{pet_py}',
                    ]
                else:
                    head_big_candidates = [f'headicon_256_{pet_py}']
                    head_candidates = [f'headicon_{pet_py}']
                    sprite_candidates = [f'JL_{pet_py}']
            elif form_type == 'leader':
                stats['leader_total'] += 1
                # 通过 pokedex_no 关联到 default 基础名
                default_pet_name = default_name_by_pno.get(pno, pet_name)
                base_py = to_pinyin(default_pet_name)
                # 候选优先级（2026-07-21 修订）：
                # 1. {leader_py}（leader 自身拼音作文件名，如圣水迪莫=JL_shengshuidimo）
                # 2. {base_py}_shouling（基础精灵 + _shouling 后缀，首领专用文件）
                # 3. {leader_py}_shouling（leader 自身拼音 + _shouling 后缀）
                # 4. {base_py}（退化到 default 文件，最后手段）
                head_big_candidates = [
                    f'headicon_256_{pet_py}',
                    f'headicon_256_{base_py}_shouling',
                    f'headicon_256_{pet_py}_shouling',
                    f'headicon_256_{base_py}',
                ]
                head_candidates = [
                    f'headicon_{pet_py}',
                    f'headicon_{base_py}_shouling',
                    f'headicon_{pet_py}_shouling',
                    f'headicon_{base_py}',
                ]
                sprite_candidates = [
                    f'JL_{pet_py}',
                    f'JL_{base_py}_shouling',
                    f'JL_{pet_py}_shouling',
                    f'JL_{base_py}',
                ]
            elif form_type == 'variant':
                stats['variant_total'] += 1
                # variant 形态：form_name 拼音后缀
                form_py = to_pinyin(form_name) if form_name else ''
                if form_py:
                    # 候选拼音列表：处理"XX形态"命名。
                    # DB 中蹦蹦系 form_name 为"彩玉球形态"（带"形态"后缀），
                    # 但实际资源文件名是"彩玉球"（无"形态"后缀），
                    # 如 headicon_256_bengbengcao_caiyuqiu.webp。
                    # 因此同时尝试 form_py（含形态）与去掉"形态"后的拼音。
                    form_py_variants = [form_py]
                    if form_py.endswith('xingtai'):
                        form_py_variants.append(form_py[:-len('xingtai')])
                    # 候选优先级：
                    # 1. {pet_py}_{form_py}（form_name 拼音后缀，含"形态"）
                    # 2. {pet_py}_{form_py_no_suffix}（去掉"形态"后缀，蹦蹦系资源）
                    # 3. {pet_py}（退化到 default 文件）
                    # 4. {pet_py}_yidi（_yidi 异体后缀，部分精灵如惊噬兽有此命名）
                    head_big_candidates = [
                        f'headicon_256_{pet_py}_{fp}' for fp in form_py_variants
                    ] + [f'headicon_256_{pet_py}', f'headicon_256_{pet_py}_yidi']
                    head_candidates = [
                        f'headicon_{pet_py}_{fp}' for fp in form_py_variants
                    ] + [f'headicon_{pet_py}', f'headicon_{pet_py}_yidi']
                    sprite_candidates = [
                        f'JL_{pet_py}_{fp}' for fp in form_py_variants
                    ] + [f'JL_{pet_py}', f'JL_{pet_py}_yidi']
                else:
                    head_big_candidates = [f'headicon_256_{pet_py}']
                    head_candidates = [f'headicon_{pet_py}']
                    sprite_candidates = [f'JL_{pet_py}']
            else:
                # 未知 form_type（如 variant_leader），跳过
                continue

            # ── 2026-08-05 根治回退共享问题 ──
            # 仅当形态有专属候选文件时才写映射条目。若无专属文件，
            # 仅共享回退候选命中则跳过，由运行时三级回退链
            # （exact -> {petName}|default| -> placeholder）处理。
            # 各 form_type 的专属候选数：
            # - default（有 form_name）：前 1 是 form_py 后缀 -> 专属
            # - default（无 form_name）：唯一候选就是其自身 -> 专属
            # - leader：前 3（自身拼音 / base_shouling / leader_shouling）-> 专属
            #   / 第 4（base_py default）-> 共享回退
            # - variant（有 form_name）：前 len(form_py_variants) 个 -> 专属
            #   / 后 2（default + _yidi）-> 共享回退
            # - variant（无 form_name）：唯一候选 -> 专属
            if form_type == 'default':
                specific_count = 1
            elif form_type == 'leader':
                specific_count = 3
            elif form_type == 'variant':
                specific_count = len(form_py_variants) if form_name else 1
            else:
                specific_count = 1

            # 逐地图检查是否有专属候选命中
            _specific_hb = _first_existing_candidate(
                ASSETS_HEAD_BIG_DIR, head_big_candidates[:specific_count],
            )
            _specific_h = _first_existing_candidate(
                ASSETS_HEAD_DIR, head_candidates[:specific_count],
                png_fallback_dir=ASSETS_HEAD_PNG_FALLBACK_DIR,
            )
            _specific_sp = _first_existing_candidate(
                ASSETS_SPRITE_DIR, sprite_candidates[:specific_count],
                png_fallback_dir=ASSETS_SPRITE_PNG_FALLBACK_DIR,
                enable_prefix_scan=True,
            )

            # 仅当专属候选存在时才写入映射条目
            if _specific_hb:
                hb = _first_existing_candidate(ASSETS_HEAD_BIG_DIR, head_big_candidates)
                head_big_map[key] = hb
                stats['default_matched' if form_type == 'default' else
                      ('leader_matched' if form_type == 'leader' else 'variant_matched')] += 1
            elif len(stats['unmatched_samples']) < 20:
                stats['unmatched_samples'].append(
                    f'  {form_type} pno={pno} pet={pet_name!r} form={form_name!r} py={pet_py!r}'
                )
            if _specific_h:
                h = _first_existing_candidate(
                    ASSETS_HEAD_DIR, head_candidates,
                    png_fallback_dir=ASSETS_HEAD_PNG_FALLBACK_DIR,
                )
                head_map[key] = h
            if _specific_sp:
                sp = _first_existing_candidate(
                    ASSETS_SPRITE_DIR, sprite_candidates,
                    png_fallback_dir=ASSETS_SPRITE_PNG_FALLBACK_DIR,
                    enable_prefix_scan=True,
                )
                sprite_map[key] = sp

        # ── default 兜底补全（2026-08-04 新增）──
        # DB 中仅有 variant/leader 行、无 default 行的多形态精灵（如卡瓦重/岚鸟/
        # 丢丢等 53 只），也必须生成 `{petName}|default|` 兜底 key。
        #
        # 根因：分享阵容（广场卡片/详情页）的快照 member 仅含 petFormUid +
        # petName（无 formName）。form_uid 是作者端本地 UUID，浏览端
        # formByUid 必然未命中，回退到 default 形态 key 查头像；若 default
        # key 缺失则级联回退到爪子占位，多形态精灵头像展示不全。
        # 数据页/阵型模板卡/对战数据卡等直接用 default key 的场景同样受益。
        #
        # 取值：主形态（is_primary_form=1）优先，取该精灵第一个在对应 map
        # 中有资源的形态值。
        added_default = 0
        for pet_name, entries in forms_by_pet.items():
            default_key = f'{pet_name}|default|'
            ordered = sorted(entries, key=lambda e: 0 if e[1] else 1)
            for target_map in (head_big_map, head_map, sprite_map):
                if default_key in target_map:
                    continue
                for key, _is_primary in ordered:
                    if key != default_key and key in target_map:
                        target_map[default_key] = target_map[key]
                        added_default += 1
                        break
        if added_default:
            print(f'  [default 兜底] 补全 {added_default} 条（仅 variant/leader 精灵）')

        # 打印匹配统计
        print(f'[DB] pet_forms 读取: {len(all_rows)} 行')
        print(f'  default: {stats["default_matched"]}/{stats["default_total"]} 命中')
        print(f'  leader:  {stats["leader_matched"]}/{stats["leader_total"]} 命中')
        print(f'  variant: {stats["variant_matched"]}/{stats["variant_total"]} 命中')
        if stats['unmatched_samples']:
            print(f'  未命中样本（前 {len(stats["unmatched_samples"])} 条）:')
            for sample in stats['unmatched_samples']:
                print(sample)

    finally:
        conn.close()

    # 返回 SPRITE_OVERRIDES 供 main() 在「专属值保留」之后再应用，
    # 保证立绘专属覆盖优先级最高（不被 _f{formId} 专属值反覆盖）。
    return sprite_map, head_map, head_big_map, trait_map, SPRITE_OVERRIDES


# ── 专属值保留（2026-08-03 新增）──
# loy_asset_manager 工具的「设专属」会写入 `{前缀}{家族拼音根}_f{formId}` 命名
# 的专属映射值。本生成脚本的候选链不认识该命名，直接重生成会把专属值覆盖回
# 共享文件。因此在重生成前读取现有映射文件中的 _f{formId} 值并保留。
EXCLUSIVE_RE = re.compile(r'_f\d+$')


def _extract_map_section(text: str, map_name: str) -> str:
    m = re.search(
        r'const Map<String, String> %s = \{(.*?)\n\};' % re.escape(map_name),
        text, re.S,
    )
    return m.group(1) if m else ''


def load_existing_exclusive_values() -> tuple[dict, dict, dict]:
    """读取现有映射文件中 value 带 `_f{formId}` 后缀的专属条目。

    返回 (sprite_excl, head_excl, head_big_excl)。
    """
    if not os.path.isfile(DST_FILE):
        return {}, {}, {}
    with open(DST_FILE, 'r', encoding='utf-8') as f:
        text = f.read()
    result = []
    for map_name in ('petSpriteAssetMap', 'petHeadAssetMap', 'petHeadBigAssetMap'):
        section = _extract_map_section(text, map_name)
        d = {}
        for k, v in re.findall(
            r"^\s*'((?:[^'\\]|\\.)*)'\s*:\s*'((?:[^'\\]|\\.)*)'\s*,?\s*$",
            section, re.M,
        ):
            if EXCLUSIVE_RE.search(v):
                d[k] = v
        result.append(d)
    return result[0], result[1], result[2]


def try_import_pypinyin():
    """尝试导入 pypinyin，缺失时自动 pip 安装。"""
    try:
        from pypinyin import lazy_pinyin, Style
        return lazy_pinyin, Style
    except ImportError:
        print('[INFO] pypinyin 未安装，正在自动安装...')
        import subprocess
        import sys
        result = subprocess.run(
            [sys.executable, '-m', 'pip', 'install', 'pypinyin'],
            capture_output=True, text=True, timeout=60,
        )
        if result.returncode != 0:
            print(f'[ERROR] pypinyin 自动安装失败: {result.stderr.strip()}')
            print('[ERROR] 请手动运行: pip install pypinyin')
            return None, None
        print(f'[INFO] pypinyin 安装成功（{result.stdout.splitlines()[-1] if result.stdout else ""}）')
        try:
            from pypinyin import lazy_pinyin, Style
            return lazy_pinyin, Style
        except ImportError as e:
            print(f'[ERROR] 安装后导入仍失败: {e}')
            return None, None


def build_trait_map_with_pinyin() -> dict:
    """构建特性中文名 → 拼音的映射（需要 pypinyin）。"""
    lazy_pinyin, Style = try_import_pypinyin()
    if not lazy_pinyin:
        return {}

    trait_map = {}
    if not os.path.isdir(PAK_PETS_DIR):
        return trait_map

    for fname in os.listdir(PAK_PETS_DIR):
        if not fname.endswith('.json'):
            continue
        fpath = os.path.join(PAK_PETS_DIR, fname)
        try:
            with open(fpath, 'r', encoding='utf-8') as f:
                data = json.load(f)
        except (json.JSONDecodeError, OSError):
            continue

        # 跳过 name 为纯数字的 JSON（测试模板/Boss战/首领变体等非正式精灵）
        petname_raw = data.get('name', '')
        if not petname_raw or petname_raw.isdigit():
            continue

        trait = data.get('trait')
        if not trait:
            continue

        zh_name = trait.get('localized', {}).get('zh', {}).get('name', '')
        zh_name = normalize_name(zh_name)
        if not zh_name:
            zh_name = trait.get('name', '')
        if not zh_name:
            continue

        if zh_name not in trait_map:
            pinyin = ''.join(lazy_pinyin(zh_name, style=Style.NORMAL)).lower()
            trait_map[zh_name] = pinyin

    return trait_map


def normalize_moves_to_flat_list(moves_data) -> list:
    """将 moves.json 数据归一化为扁平技能列表。

    与 collect_all_assets.py 中的同名函数保持一致：
    - list 结构直接返回
    - dict 结构返回 moves 字段
    """
    if isinstance(moves_data, list):
        return moves_data
    if isinstance(moves_data, dict):
        return moves_data.get('moves', [])
    return []


def build_skill_pinyin_map() -> dict:
    """构建技能中文名 → 拼音的映射（需要 pypinyin）。

    数据来源（按优先级 fallback）：
      1. pak-public-kit/output/data/moves.json（首选，与 collect_all_assets.py 一致）
      2. rocom.aoe.top/public/data/moves.json（fallback，pak-public-kit 数据缺失时使用）
      3. DB skills 表（补充：本地数据库中存在但 moves.json 缺失的技能，
         如手工添加/数据包导入但未在 pak-public-kit 收录的技能）

    命名规则：技能图标文件名 JN_{拼音}.webp（如「放电」→ JN_fangdian.webp），
    与精灵立绘（JL_）、头像（headicon_）、特性图标（trait_）命名格式一致。

    若 pypinyin 未安装或所有候选 moves.json 均不存在，返回空 dict。

    2026-07-27 修订：增加 DB skills 表作为补充数据源。
    原因：DB skills 表包含 553 个技能（如"纺纱"、"委屈"、"星痕"等），
    但 moves.json 仅 514 条；207 个技能只在 DB 存在，
    若仅依赖 moves.json，这些技能的拼音映射会缺失，UI 找不到 JN_xxx.png 图标。
    """
    lazy_pinyin, Style = try_import_pypinyin()
    if not lazy_pinyin:
        return {}

    skill_map: dict[str, str] = {}

    # 数据源 1 & 2：moves.json（pak-public-kit + rocom.aoe.top fallback）
    for moves_dir in [PAK_MOVES_DIR, ROCOM_MOVES_DIR]:
        moves_path = os.path.join(moves_dir, 'moves.json')
        if not os.path.isfile(moves_path):
            continue
        try:
            with open(moves_path, 'r', encoding='utf-8') as f:
                moves_data = json.load(f)
        except (json.JSONDecodeError, OSError):
            continue
        moves = normalize_moves_to_flat_list(moves_data)
        for move in moves:
            # 优先用中文名，回退到 name 字段（与 collect_all_assets.py 一致）
            name = (move.get('localized', {}).get('zh', {}).get('name') or
                    move.get('name', ''))
            if not name or name in skill_map:
                continue
            pinyin = ''.join(lazy_pinyin(name, style=Style.NORMAL)).lower()
            skill_map[name] = pinyin
        break  # 找到第一个有效 moves.json 就停止

    # 数据源 3：DB skills 表（补充 moves.json 缺失的技能）
    if os.path.isfile(DB_FILE):
        try:
            import sqlite3
            conn = sqlite3.connect(DB_FILE)
            c = conn.cursor()
            c.execute('SELECT name FROM skills WHERE name IS NOT NULL AND name != ""')
            db_count = 0
            for (name,) in c.fetchall():
                if name in skill_map:
                    continue
                # 名称归一化（去零宽字符 + 罗马数字归一化），与精灵立绘一致
                normalized = normalize_name(name)
                if not normalized or normalized in skill_map:
                    continue
                pinyin = ''.join(lazy_pinyin(normalized, style=Style.NORMAL)).lower()
                skill_map[name] = pinyin
                db_count += 1
            conn.close()
            if db_count > 0:
                print(f'  [DB 补充] 从 skills 表新增 {db_count} 条技能拼音映射')
        except sqlite3.Error:
            pass

    return skill_map


def generate_dart_file(sprite_map: dict, head_map: dict,
                      head_big_map: dict, trait_pinyin_map: dict,
                      skill_pinyin_map: dict) -> str:
    """生成 Dart 映射文件内容。"""
    lines = [
        '// GENERATED CODE — 请勿手动编辑',
        '// 由 tools/generate_asset_map_dart.py 自动生成',
        '// 数据来源：DB pet_forms 表 + assets 目录下实际 .webp 文件验证',
        '//',
        '// 用途：将 DB 中的中文精灵名 + 形态信息映射到预置 assets 的拼音文件名。',
        '// 资源位于 assets/images/{sprites,icons/pets}/{head,head_big}/ 目录下。',
        '//',
        '// 匹配策略（按形态类型）：',
        '// - default: 直接用 `headicon_256_{pet_py}` 查找文件',
        '// - leader:  通过 pokedex_no 关联到基础 default pet_name，',
        '//            优先 `headicon_256_{base_py}_shouling`，',
        '//            退化到 `headicon_256_{base_py}`（default 文件），',
        '//            再退化到 `headicon_256_{leader_py}`（leader 自身拼音）。',
        '//            注意：实际文件后缀为 `_shouling`，不转换为 `_leader`。',
        '// - variant: 优先 `headicon_256_{pet_py}_{form_py}`（form_name 拼音后缀），',
        '//            退化到 `headicon_256_{pet_py}`（default 文件），',
        '//            再退化到 `headicon_256_{pet_py}_yidi`（_yidi 异体后缀）。',
        '',
        '/// 预置资源映射表。',
        '///',
        '/// key 格式：`{中文精灵名}|{form_type}|{form_name 或空}`',
        '/// - default 形态：`喵喵|default|`',
        '/// - leader 形态：`烈火战神|leader|`（用首领化名，来自 DB pet_forms.pet_name）',
        '/// - variant 形态：`鸭吉吉|variant|蓬松的样子`',
        '///',
        '/// value 格式：文件名基础名（不含路径、扩展名和 `_yise` 后缀）',
        '/// - 立绘：`JL_miaomiao`',
        '/// - 标准头像：`headicon_miaomiao`',
        '/// - 高清头像：`headicon_256_miaomiao`',
        '///',
        '/// 异色（shiny）资源命名约定：',
        '/// 在基础名后追加 `_yise` 即可获得异色版本文件名。',
        '/// - 立绘异色：`JL_miaomiao_yise`',
        '/// - 标准头像异色：`headicon_miaomiao_yise`',
        '/// - 高清头像异色：`headicon_256_miaomiao_yise`',
        '///',
        '/// 运行时加载异色资源时，应先尝试 `基础名 + _yise`，',
        '/// 若文件不存在则回退到普通版本。',
        '///',
        '/// 文件命名后缀规则（基于实际文件观察）：',
        '/// - 首领形态：`_shouling`（如 headicon_256_huoshen_shouling.webp）',
        '/// - 变体形态：`_{form_py}`（如 headicon_256_yajiji_qilaiya.webp）',
        '///   或 `_yidi{N?}`（异体后缀，部分精灵如惊噬兽使用此命名）',
        '/// - 异色版本：`_yise`',
        '///',
        '/// 注：未在 assets 目录中找到对应文件的形态不会出现在映射表中，',
        '/// UI 加载时会回退到默认形态或显示占位图标（见 PetAvatarSlot._assetName）。',
        'library;',
        '',
        '/// 精灵立绘文件名映射（不含 `assets/images/sprites/pets/` 前缀和 `.webp` 后缀）。',
        '///',
        '/// 异色立绘通过在 value 后追加 `_yise` 获得，如 `JL_miaomiao_yise`。',
        'const Map<String, String> petSpriteAssetMap = {',
    ]

    for key in sorted(sprite_map):
        val = sprite_map[key]
        # 转义 key 中的特殊字符
        escaped_key = key.replace('\\', '\\\\').replace("'", "\\'")
        escaped_val = val.replace('\\', '\\\\').replace("'", "\\'")
        lines.append(f"  '{escaped_key}': '{escaped_val}',")

    lines.append('};')
    lines.append('')

    lines.append('/// 精灵标准头像文件名映射（不含 `assets/images/icons/pets/head/` 前缀和 `.webp` 后缀）。')
    lines.append('///')
    lines.append('/// 异色头像通过在 value 后追加 `_yise` 获得，如 `headicon_miaomiao_yise`。')
    lines.append('/// 若异色文件不存在，运行时应回退到普通版本。')
    lines.append('const Map<String, String> petHeadAssetMap = {')
    for key in sorted(head_map):
        val = head_map[key]
        escaped_key = key.replace('\\', '\\\\').replace("'", "\\'")
        escaped_val = val.replace('\\', '\\\\').replace("'", "\\'")
        lines.append(f"  '{escaped_key}': '{escaped_val}',")
    lines.append('};')
    lines.append('')

    lines.append('/// 精灵高清头像文件名映射（不含 `assets/images/icons/pets/head_big/` 前缀和 `.webp` 后缀）。')
    lines.append('///')
    lines.append('/// 异色头像通过在 value 后追加 `_yise` 获得，如 `headicon_256_miaomiao_yise`。')
    lines.append('/// 若异色文件不存在，运行时应回退到普通版本。')
    lines.append('const Map<String, String> petHeadBigAssetMap = {')
    for key in sorted(head_big_map):
        val = head_big_map[key]
        escaped_key = key.replace('\\', '\\\\').replace("'", "\\'")
        escaped_val = val.replace('\\', '\\\\').replace("'", "\\'")
        lines.append(f"  '{escaped_key}': '{escaped_val}',")
    lines.append('};')
    lines.append('')

    if trait_pinyin_map:
        lines.append('/// 特性中文名 → 拼音映射（用于特性图标文件名）。')
        lines.append('/// 特性图标路径：`assets/images/icons/traits/trait_{拼音}.webp`')
        lines.append('const Map<String, String> traitPinyinMap = {')
        for key in sorted(trait_pinyin_map):
            val = trait_pinyin_map[key]
            escaped_key = key.replace('\\', '\\\\').replace("'", "\\'")
            escaped_val = val.replace('\\', '\\\\').replace("'", "\\'")
            lines.append(f"  '{escaped_key}': '{escaped_val}',")
        lines.append('};')
    else:
        lines.append('// 特性拼音映射未生成（pypinyin 未安装）')

    # 技能拼音映射
    if skill_pinyin_map:
        lines.append('')
        lines.append('/// 技能中文名 → 拼音映射（用于技能图标文件名）。')
        lines.append('/// 技能图标路径：`{packetRoot}/icons/skills/JN_{拼音}.webp`')
        lines.append('/// 命名规则与精灵立绘（JL_）、头像（headicon_）保持一致，避免中文适配问题。')
        lines.append('const Map<String, String> skillPinyinMap = {')
        for key in sorted(skill_pinyin_map):
            val = skill_pinyin_map[key]
            escaped_key = key.replace('\\', '\\\\').replace("'", "\\'")
            escaped_val = val.replace('\\', '\\\\').replace("'", "\\'")
            lines.append(f"  '{escaped_key}': '{escaped_val}',")
        lines.append('};')
    else:
        lines.append('// 技能拼音映射未生成（pypinyin 未安装或 moves.json 不存在）')

    lines.append('')

    return '\n'.join(lines)


def main():
    print('=' * 70)
    print('生成 Dart 资源映射文件')
    print('=' * 70)

    sprite_map, head_map, head_big_map, _, sprite_overrides = build_maps()
    trait_pinyin_map = build_trait_map_with_pinyin()
    skill_pinyin_map = build_skill_pinyin_map()

    # 保留资产工具「设专属」写入的 _f{formId} 专属值（2026-08-03）。
    # 仅当专属文件在对应目录真实存在时保留——被污染的 value（如 sprite
    # 映射误写入 headicon_256_* 值）因文件不存在而自动丢弃，重生成即修复。
    sp_excl, hd_excl, hb_excl = load_existing_exclusive_values()

    # 前缀过滤（2026-08-04 新增）：防止跨区域污染。
    # 之前 patcher 跨区域误改 + 无前缀过滤的保留逻辑，导致 sprite（立绘）映射
    # 被写入 head_big 专属值（如 '钻石蜗|leader|烧蓝黄金的样子' -> 'headicon_256_zuanshiwo_f90'），
    # 立绘加载失败。现在按 map 类型限定 value 前缀：
    #   - sprite（立绘）只认 JL_ 前缀
    #   - head（标准头像）只认 headicon_ 前缀（排除 headicon_256_）
    #   - head_big（高清头像）只认 headicon_256_ 前缀
    def _keep_exclusive(m: dict, excl: dict, dirs: list, prefix: str) -> int:
        n = 0
        for k, v in excl.items():
            if not v.startswith(prefix):
                continue
            # 2026-08-16：拒绝包含多个 _f{formId} 后缀的值（如 _f422_f423）。
            # 此类文件是资产导入管线的 bug 产物（同一精灵的两个形态被错误合并），
            # 不应被保留进映射表。正确的专属值应恰好匹配 EXCLUSIVE_RE（单个 _f\d+$）。
            # 注意：EXCLUSIVE_RE.search('_f422_f423') 会匹配末尾的 _f423 而误通过，
            # 因此必须用 findall 计数确保恰好一个 _f\d+ 片段。
            if len(re.findall(r'_f\d+', v)) != 1:
                continue
            # 2026-08-06：跳过 0 字节损坏文件（如 JL_caihongdujiaoshou_f5002.webp），
            # 否则被污染/损坏的专属值会被重新保留进映射表。
            if any(
                os.path.isfile(os.path.join(d, v + ext))
                and os.path.getsize(os.path.join(d, v + ext)) > 0
                for d in dirs for ext in ('.webp', '.png')
            ):
                m[k] = v
                n += 1
        return n

    n_sp = _keep_exclusive(
        sprite_map, sp_excl,
        [ASSETS_SPRITE_DIR, ASSETS_SPRITE_PNG_FALLBACK_DIR],
        'JL_',
    )
    n_hd = _keep_exclusive(
        head_map, hd_excl,
        [ASSETS_HEAD_DIR, ASSETS_HEAD_PNG_FALLBACK_DIR],
        'headicon_',
    )
    n_hb = _keep_exclusive(
        head_big_map, hb_excl, [ASSETS_HEAD_BIG_DIR],
        'headicon_256_',
    )
    print(f'[专属保留] sprite {n_sp} / head {n_hd} / head_big {n_hb} 条'
          f'（_f{{formId}} 命名，来自 loy_asset_manager 设专属）')

    # ── 立绘专属覆盖（2026-08-06）──
    # 在「专属值保留」之后应用，优先级最高：
    # 1. 覆盖文件名无法通过拼音候选链推导的首领/变体形态
    # 2. 纠正错图/损坏映射（彩虹独角兽 0 字节文件、暮风隐者 枯叶 错图）
    # 文件缺失时跳过并告警，不中断生成（生成器输出仍可用）。
    applied_overrides = 0
    for okey, oval in sprite_overrides.items():
        if (_webp_exists(ASSETS_SPRITE_DIR, oval)
                or _png_exists(ASSETS_SPRITE_PNG_FALLBACK_DIR, oval)):
            sprite_map[okey] = oval
            applied_overrides += 1
        else:
            print(f'  [WARN] 立绘覆盖文件缺失，跳过: {okey} -> {oval}')
    if applied_overrides:
        print(f'[立绘覆盖] 应用 {applied_overrides}/{len(sprite_overrides)} 条')

    print(f'立绘映射: {len(sprite_map)} 条')
    print(f'标准头像映射: {len(head_map)} 条')
    print(f'高清头像映射: {len(head_big_map)} 条')
    print(f'特性拼音映射: {len(trait_pinyin_map)} 条')
    print(f'技能拼音映射: {len(skill_pinyin_map)} 条')

    content = generate_dart_file(
        sprite_map, head_map, head_big_map,
        trait_pinyin_map, skill_pinyin_map,
    )

    os.makedirs(os.path.dirname(DST_FILE), exist_ok=True)
    with open(DST_FILE, 'w', encoding='utf-8') as f:
        f.write(content)

    print(f'\n已生成: {DST_FILE}')
    print(f'文件大小: {os.path.getsize(DST_FILE)} 字节')


if __name__ == '__main__':
    main()
