"""补充验证：直接按 pak_id 在 HeadIcon/BigHeadIcon256 目录检查 webp 文件是否存在。

某些 Pets.json 条目的 assets.head.normal/big 路径可能为 None 或指向错误位置
（如指向 Handbook 插画而非 HeadIcon）。为避免漏判，本脚本直接枚举
{HeadIcon}/{pak_id}.webp 和 {BigHeadIcon256}/{pak_id}.webp 是否存在并计算 MD5。

同时针对任务中点名的精灵，输出完整的 pak 信息表（中文名、pak_pinyin、pak_id、
所有形态的 head_normal/big 路径、pak 源 MD5）。

只读分析，不修改任何文件。
"""

import hashlib
import json
from pathlib import Path

PROJ_ROOT = Path(__file__).resolve().parent.parent
PAK_DATA_FILE = (
    PROJ_ROOT
    / 'temp_references'
    / 'github_references'
    / 'pak-public-kit'
    / 'output'
    / 'data'
    / 'Pets.json'
)
PAK_OUTPUT_ROOT = (
    PROJ_ROOT
    / 'temp_references'
    / 'github_references'
    / 'pak-public-kit'
    / 'output'
)
HEAD_ICON_DIR = PAK_OUTPUT_ROOT / 'assets' / 'webp' / 'Game' / 'NewRoco' / 'Modules' / 'System' / 'Common' / 'Icon' / 'HeadIcon'
BIG_HEAD_ICON_DIR = PAK_OUTPUT_ROOT / 'assets' / 'webp' / 'Game' / 'NewRoco' / 'Modules' / 'System' / 'Common' / 'Icon' / 'BigHeadIcon256'


def compute_md5(file_path: Path) -> str | None:
    if not file_path.exists():
        return None
    with open(file_path, 'rb') as f:
        return hashlib.md5(f.read()).hexdigest()


def load_pets_json() -> list[dict]:
    with open(PAK_DATA_FILE, 'r', encoding='utf-8') as f:
        return json.load(f)


def find_pets_by_zh_name(pets: list[dict], zh_name: str) -> list[dict]:
    return [
        p for p in pets
        if p.get('localized', {}).get('zh', {}).get('name', '') == zh_name
    ]


def find_pets_by_pinyin(pets: list[dict], pinyin: str) -> list[dict]:
    return [p for p in pets if p.get('name', '') == pinyin]


def find_pets_by_id(pets: list[dict], pak_id: int) -> list[dict]:
    return [p for p in pets if p.get('id') == pak_id]


def main():
    print('=' * 80)
    print('pak 源直接验证（按 pak_id 检查 HeadIcon/BigHeadIcon256 目录）')
    print('=' * 80)

    pets = load_pets_json()
    print(f'已加载 {len(pets)} 条 pak 记录')

    # 任务中点名的精灵中文名列表
    target_zh_names = [
        '祭礼巨像', '仪式巨像',
        '龙息帕尔', '大帕尔萨斯',
        '板板壳',
        '丛林蜥蜴', '石刺蜥',
        '圣草迪莫', '圣火迪莫', '圣水迪莫',
        '幻影荆棘', '幽影树',
        '帕尔萨斯',
        '炮米花', '十字蛙',
        '水泡壳',
        '圣羽翼王',
        '圣剑骑士',
        '咔咔壳',
        '布克棱岩', '迷嶂布莱克',
        '圣凯布米龙', '鸭吉吉',
        '伊兰龙', '伊兰亚龙',
        '风暴战犬', '音速犬',
        '黑猫密探', '女王蜂',
        '晶石蜗', '钻石蜗',
        '遁鼠',
    ]

    # 同时检查一些拼音（用于未映射文件）
    target_pinyins = [
        'dapaersasi',   # 大帕尔萨斯
        'paersasi',     # 帕尔萨斯（不带 2）
        'paersasi2',    # 帕尔萨斯（项目使用）
        'shengjian-x',  # 圣剑-X
        'shengjianqishi',  # 圣剑骑士
        'conglinluxiyi',  # 丛林蜥蜴
        'shicixi_yidi',   # 石刺蜥异体
        'shicixi',        # 石刺蜥
        'yilanlong',      # 伊兰龙
        'yilanyalong',    # 伊兰亚龙
        'yinlanyalong',   # 伊兰亚龙（pak 实际拼音）
        'shengkaibumilong',  # 圣凯布米龙
        'shengyuyiwang',  # 圣羽翼王
        'dishu',          # 地鼠/遁鼠?
        'dunshu',         # 遁鼠
        'dunshu_xushui',  # 遁鼠蓄水
        'yadanbin',       # 炮米花（pak 拼音）
        'paomihua',       # 炮米花（项目拼音）
        'shiziwa',        # 十字蛙
        'heimaowushi',    # 黑猫巫师/黑猫密探
        'huakuifenghou',  # 花魁蜂后/女王蜂
        'jingshiwo',      # 晶石蜗
        'jingshiwo_shouling',  # 晶石蜗首领/钻石蜗
        'zuanshuangwo',   # 钻石蜗?
        'fengbaozhanquan',  # 风暴战犬
        'yinsuquan',        # 音速犬
        'yinsuquan_shouling',  # 音速犬首领/风暴战犬
        'bulaikeyan',       # 布莱克岩/布克棱岩
        'bulaikeyan_shouling',  # 布莱克岩首领/迷嶂布莱克
        'bukelengyan',      # 布克棱岩（项目拼音）
        'mizhangbulaike',  # 迷嶂布莱克（项目拼音）
        'youyingshu',       # 幽影树（pak 拼音）
        'youlingshu',       # 幽影树（pak 拼音变体）
        'youyingshu_shouling',  # 幽影树首领/幻影荆棘
        'huanyingjingji',   # 幻影荆棘（项目拼音）
        'shengcaodimo', 'shenghuodimo', 'shengshuidimo',  # 圣x迪莫
        'shengjian-x', 'shengjianqishi',
        'jilijuxiang', 'yishijuxiang',  # 祭礼巨像/仪式巨像
        'yishijuxiang_shouling',  # 仪式巨像首领/祭礼巨像
        'mayashixianggui',  # 玛雅石像鬼（仪式巨像的 pak 拼音）
    ]

    print('\n' + '=' * 80)
    print('[1] 按中文名查找 pak 记录')
    print('=' * 80)

    name_to_pak_ids: dict[str, list[dict]] = {}
    for zh_name in target_zh_names:
        matches = find_pets_by_zh_name(pets, zh_name)
        name_to_pak_ids[zh_name] = matches
        if not matches:
            print(f'\n  ✗ {zh_name}: 在 Pets.json 中未找到')
        else:
            print(f'\n  ✓ {zh_name}: {len(matches)} 条记录')
            for m in matches:
                head_normal = (m.get('assets', {}).get('head', {}) or {}).get('normal')
                head_big = (m.get('assets', {}).get('head', {}) or {}).get('big')
                print(f'    pak_id={m["id"]}, pinyin={m["name"]}, form={m.get("form","")}, '
                      f'is_leader={m.get("is_leader_form",False)}')
                print(f'      head.normal: {head_normal}')
                print(f'      head.big:    {head_big}')

    print('\n' + '=' * 80)
    print('[2] 按拼音查找 pak 记录（用于未映射文件诊断）')
    print('=' * 80)

    for py in target_pinyins:
        matches = find_pets_by_pinyin(pets, py)
        if not matches:
            continue  # 只显示有匹配的
        print(f'\n  拼音 "{py}":')
        for m in matches:
            zh_name = m.get('localized', {}).get('zh', {}).get('name', '')
            head_normal = (m.get('assets', {}).get('head', {}) or {}).get('normal')
            print(f'    pak_id={m["id"]}, zh_name={zh_name}, form={m.get("form","")}, '
                  f'is_leader={m.get("is_leader_form",False)}, head.normal={head_normal}')

    print('\n' + '=' * 80)
    print('[3] 直接按 pak_id 检查 HeadIcon/BigHeadIcon256 目录')
    print('=' * 80)

    # 收集所有需要检查的 pak_id
    pak_ids_to_check: set[int] = set()
    for matches in name_to_pak_ids.values():
        for m in matches:
            pak_ids_to_check.add(m['id'])

    # 也加上一些直接从重复组报告推断的 pak_id
    extra_ids = [
        17000002, 17000003,  # 帕尔萨斯/龙息帕尔-变形测试用
        3051, 3515, 3514, 5026, 5027, 5028,  # 圣x迪莫
        3071, 4078, 5018,  # 音速犬/风暴战犬
        3181,  # 帕尔萨斯
        3182,  # 龙息帕尔
        3760, 3592,  # 炮米花/十字蛙
        3397, 3480,  # 圣羽翼王
        4083, 5007, 4021, 5015,  # 黑猫密探/女王蜂
        4079, 5001, 5047, 5048, 5049, 5050, 5051,  # 钻石蜗
        3308, 3448, 3449, 3450, 3451, 3486,  # 晶石蜗
        3021, 3455, 3020,  # 遁鼠
        3107, 3501,  # 石刺蜥
        3412,  # 伊兰亚龙
        4064, 5019, 3064, 3777,  # 幻影荆棘/幽影树
        3105, 4072, 5008,  # 布克棱岩/迷嶂布莱克
        3012, 3036, 3452, 3453, 3495, 3742,  # 鸭吉吉
        3576,  # 圣凯布米龙
        3055, 3516,  # 板板壳
        3056, 3517,  # 咔咔壳
        3057, 3518,  # 水泡壳
        4084, 5009, 3111,  # 祭礼巨像/仪式巨像
    ]
    for pid in extra_ids:
        pak_ids_to_check.add(pid)

    print(f'\n将检查 {len(pak_ids_to_check)} 个 pak_id')
    print()

    # 表头
    print(f'{"pak_id":<10} | {"HeadIcon存在":<12} | {"HeadIcon MD5":<34} | {"BigHead存在":<12} | {"BigHead MD5":<34}')
    print('-' * 120)

    pak_id_to_pak_files: dict[int, dict] = {}
    for pid in sorted(pak_ids_to_check):
        head_path = HEAD_ICON_DIR / f'{pid}.webp'
        big_path = BIG_HEAD_ICON_DIR / f'{pid}.webp'
        head_exists = head_path.exists()
        big_exists = big_path.exists()
        head_md5 = compute_md5(head_path) if head_exists else None
        big_md5 = compute_md5(big_path) if big_exists else None
        pak_id_to_pak_files[pid] = {
            'head_exists': head_exists,
            'head_md5': head_md5,
            'big_exists': big_exists,
            'big_md5': big_md5,
        }
        print(f'{pid:<10} | {"是" if head_exists else "否":<12} | {head_md5 or "-":<34} | '
              f'{"是" if big_exists else "否":<12} | {big_md5 or "-":<34}')

    # 额外检查：列出 HeadIcon 目录中所有 4084.webp, 4078.webp, 4078_1.webp 这类带后缀的文件
    print('\n' + '=' * 80)
    print('[4] 检查 HeadIcon 目录中可能带 _1 后缀的源文件')
    print('=' * 80)

    interesting_ids = [4078, 4084, 4064, 4072, 4021, 4079, 4083]
    for pid in interesting_ids:
        # 查找所有以 {pid} 开头的文件
        head_matches = list(HEAD_ICON_DIR.glob(f'{pid}*.webp'))
        big_matches = list(BIG_HEAD_ICON_DIR.glob(f'{pid}*.webp'))
        if head_matches or big_matches:
            print(f'\n  pak_id={pid}:')
            for f in head_matches:
                md5 = compute_md5(f)
                print(f'    HeadIcon/{f.name}: MD5={md5}')
            for f in big_matches:
                md5 = compute_md5(f)
                print(f'    BigHeadIcon256/{f.name}: MD5={md5}')

    # 输出 JSON
    output = {
        'name_to_pak_records': {
            name: [
                {
                    'pak_id': m['id'],
                    'pak_pinyin': m['name'],
                    'form': m.get('form', ''),
                    'is_leader_form': m.get('is_leader_form', False),
                    'head_normal': (m.get('assets', {}).get('head', {}) or {}).get('normal'),
                    'head_big': (m.get('assets', {}).get('head', {}) or {}).get('big'),
                }
                for m in matches
            ]
            for name, matches in name_to_pak_ids.items()
        },
        'pak_id_to_pak_files': pak_id_to_pak_files,
    }
    output_json = PROJ_ROOT / 'tools' / 'reports' / 'pak_source_by_id_verification.json'
    output_json.parent.mkdir(parents=True, exist_ok=True)
    with open(output_json, 'w', encoding='utf-8') as f:
        json.dump(output, f, ensure_ascii=False, indent=2)
    print(f'\n[JSON] 详细报告已输出到: {output_json}')


if __name__ == '__main__':
    main()
