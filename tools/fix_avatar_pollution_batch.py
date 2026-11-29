"""批量修复精灵小头像污染（从 pak 源覆盖）。

数据来源：
  - tools/_diag_polluted_list.json：扩展扫描确认的 86 个污染清单
  - 手动补充：用户报告的 4 个精灵中未在扫描清单的（睡铃雪影娃娃/叮叮卯/火羽 head/霹雳迪迪 head_big）

修复策略：
  - head 目录：从 pak HeadIcon/{pak_id}.webp 覆盖
  - head_big 目录：从 pak BigHeadIcon256/{pak_id}.webp 覆盖
  - 睡铃雪影娃娃：pak 中无此精灵，从 Bwiki 重新下载（单独流程，本脚本不处理）

pak_id 选择规则：
  - 正常：用 DB game_pet_id
  - 同名不同 pak_id（怒目怂猫/小怂猫/小夜/翼龙/紫夜）：用实际 pak_id（基础形态）
  - DB 测试 id（嘟嘟煲 18000004）：用正确的 pak_id（3367）
  - 火羽 DB=8701(测试id)：用 3080
  - 叮叮卯 DB=None：pak head.normal 指向 3744

根治加固（2026-08-08，根因：睡铃雪影娃娃更新后头像逐位错位）：
  - build_fix_list 以 DB 当前 game_pet_id 为准重新校验：game_pet_id 为空或测试 id
    （>=100000，pak 5xxx/7xxx/17xxx 测试段）且未在 SPECIAL_PAK_ID 中时，禁止按索引配对，
    必须走 Bwiki 源（避免 None 精灵插入序列导致后续精灵头像整体前移一位）。
  - execute 对同一次修复中「不同精灵写入相同 pak 源」的情况报警（疑似逐位错位）。
  - 新增 --verify 自检：逐文件比对 DB game_pet_id 有效精灵的头像 MD5 与 pak 源，
    不一致即报告（可在发布前批量发现残留污染/错位）。

使用方式：
    python tools/fix_avatar_pollution_batch.py --dry-run    # 预览
    python tools/fix_avatar_pollution_batch.py --execute    # 执行
    python tools/fix_avatar_pollution_batch.py --verify     # 全库 pak 源一致性自检
    python tools/fix_avatar_pollution_batch.py --only-manual [子串] --execute
                     # 仅执行 MANUAL_FIXES（可加说明子串过滤），跳过陈旧 JSON
"""
import argparse
import hashlib
import json
import re
import shutil
import sqlite3
import sys
from pathlib import Path

PROJ = Path(__file__).resolve().parent.parent
# 权威开发库现位于 .dev_data/loy_showdown.sqlite（项目根 loy_showdown.sqlite 已不存在）。
# 修正（2026-09-13）：原指向项目根，导致 --verify 直接报「数据库不存在」；
# 与 tools/refresh_nrc_assets.py L76 / tools/sync_nrc_meta.py L60 同源口径。
DB_FILE = PROJ / '.dev_data' / 'loy_showdown.sqlite'
PAK_HEAD_DIR = PROJ / 'temp_references' / 'github_references' / 'pak-public-kit' / 'output' / 'assets' / 'webp' / 'Game' / 'NewRoco' / 'Modules' / 'System' / 'Common' / 'Icon' / 'HeadIcon'
PAK_BIG_DIR = PROJ / 'temp_references' / 'github_references' / 'pak-public-kit' / 'output' / 'assets' / 'webp' / 'Game' / 'NewRoco' / 'Modules' / 'System' / 'Common' / 'Icon' / 'BigHeadIcon256'
LOCAL_HEAD_DIR = PROJ / 'assets' / 'images' / 'icons' / 'pets' / 'head'
LOCAL_HEAD_BIG_DIR = PROJ / 'assets' / 'images' / 'icons' / 'pets' / 'head_big'
POLLUTED_JSON = PROJ / 'tools' / '_diag_polluted_list.json'
# 自检时视为「测试 id」的阈值：pak 正式精灵 id 均为 4 位数（<100000），
# 5xxx/7xxx/17xxx 或 8xxxx 等为测试/占位 id，pak HeadIcon 目录无对应文件。
TEST_ID_THRESHOLD = 100000

# 特殊 pak_id 覆盖表（精灵名 → 正确 pak_id）
# 用于同名不同 pak_id 或 DB 测试 id 的情况
SPECIAL_PAK_ID = {
    '怒目怂猫': 3238,  # DB=3739, 实际=3238(同名,基础形态)
    '小怂猫': 3237,    # DB=3738, 实际=3237(同名)
    '小夜': 3142,      # DB=103142(测试id), 实际=3142
    '翼龙': 3210,      # DB=8011(测试id), 实际=3210
    '紫夜': 3143,      # DB=103143(测试id), 实际=3143
    '嘟嘟煲': 3367,    # DB=18000004(测试id), 正确=3367
    '火羽': 3080,      # DB=8701(测试id错误), 正确=3080
    '小灵面': 3060,    # DB=103061(测试id), 正确=3060
}

# 需从 Bwiki 下载的精灵（pak 中无独立头像或不存在）
# 这些精灵本脚本跳过，由单独的 Bwiki 下载流程处理
SKIP_BWIKI_DOWNLOAD = {
    '苞米仔',        # pak 3759 head.normal 指向 3012(鸭吉吉图)，无独立头像
    '睡铃雪影娃娃',  # pak 中无此精灵
}

# 手动补充的修复项（未在扫描 JSON 中，因 DB pak_id=None 或扫描逻辑限制）
MANUAL_FIXES = [
    # (本地目录, 本地文件名, pak 源文件名, pak 目录, 精灵说明)
    # 叮叮卯：DB pak_id=None，pak 3752(丁丁卯) head.normal 指向 3744.webp
    ('head', 'headicon_dingdingmao.webp', '3744.webp', 'head', '叮叮卯(pak 3752 head.normal=3744)'),
    # 火羽 head_big：统一为 pak 源（当前 Bwiki 版本 hamming=6）
    ('head_big', 'headicon_256_huoyu.webp', '3080.webp', 'big', '火羽 head_big(Bwiki→pak)'),
    # 霹雳迪迪 head_big：解决 Flutter 加载失败（VP8X 编码差异）
    ('head_big', 'headicon_256_pilididi.webp', '3737.webp', 'big', '霹雳迪迪 head_big(解决加载失败)'),
    # ── 同名重号段家族 head 错位（2026-09-13）──────────────────────────────
    # 根因：pak 存在「同名两组 game_pet_id」（偏移 +126）。DB default 形态取旧段
    # 3594-3602，但本地 head 头像曾按新段 3720-3728 写入，导致 5 只错位。
    # 判据（tools/_tmp_head_family_probe.py）：本地 MD5 == 新段 372x（完全一致），
    # 而自身 gid 359x 才是 nrc 权威图（nrc ↔ 旧段距离 52-71，↔ 新段 80-103）。
    # 源 = 自身 gid pak 旧段（= nrc 一致图）。
    ('head', 'headicon_songzai.webp', '3594.webp', 'head', '松仔(同名重号段 3594↔3720, 取自身gid=nrc)'),
    ('head', 'headicon_zhenyexunlin.webp', '3596.webp', 'head', '针叶巡林(同名重号段 3596↔3722, 取自身gid=nrc)'),
    ('head', 'headicon_youshemoshi.webp', '3599.webp', 'head', '游蛇魔使(同名重号段 3599↔3725, 取自身gid=nrc)'),
    ('head', 'headicon_xiaoyongshi.webp', '3600.webp', 'head', '小勇狮(同名重号段 3600↔3726, 取自身gid=nrc)'),
    ('head', 'headicon_chixinyongshi.webp', '3602.webp', 'head', '炽心勇狮(同名重号段 3602↔3728, 取自身gid=nrc)'),
    # 松仔 head_big 同病：本地 == pak BigHeadIcon256/3720(新段)；自身 gid 3594 在
    # head_big 目录 pak 缺失（无旧段权威源），暂不处理，待确认 head_big 权威源口径。
    # ── 「Bwiki 风格」桶旧版美术错图（2026-09-13）──────────────────────────
    # 根因：--verify 把这批（不匹配任何 pak 源、阈值 10）归入「Bwiki 风格重编码，
    # 一般视为正确」，但该桶不可信 —— 本地实为旧版美术（或异图），与本精灵
    # nrc / pak NewRoco 现行美术不一致。
    # 判据（tools/_tmp_head_bwiki_style_audit.py）：delta = 本地↔nrc − 自身gid↔nrc，
    # 16 项 delta 22-61（nrc 明显更接近自身 gid pak 源）；并逐项肉眼三方对照
    # 确认（tools/_tmp_head_suspect_montage.py），排除假阳性（4 项正确项未纳入）。
    # 源 = 自身 gid pak 源（= nrc 一致图），与同名重号段修复同口径。
    ('head', 'headicon_cidianhuan.webp', '3196.webp', 'head', '刺电环(旧版美术错图, 取自身gid=nrc)'),
    ('head', 'headicon_keyiluo.webp', '3113.webp', 'head', '壳乙螺(旧版美术错图, 取自身gid=nrc)'),
    ('head', 'headicon_huanyinglinggu.webp', '3147.webp', 'head', '幻影灵菇(旧版美术错图, 取自身gid=nrc)'),
    ('head', 'headicon_huanlinggu.webp', '3146.webp', 'head', '幻灵菇(旧版美术错图, 取自身gid=nrc)'),
    ('head', 'headicon_buchenzhangrong.webp', '3604.webp', 'head', '捕尘长绒(旧版美术错图, 取自身gid=nrc)'),
    ('head', 'headicon_shuoyeyifu.webp', '3144.webp', 'head', '朔夜伊芙(旧版美术错图, 取自身gid=nrc)'),
    ('head', 'headicon_quanzhang-ⅱ.webp', '3410.webp', 'head', '权杖-Ⅱ(旧版美术错图, 取自身gid=nrc)'),
    ('head', 'headicon_songyeyang.webp', '3595.webp', 'head', '松叶羊(旧版美术错图, 取自身gid=nrc)'),
    ('head', 'headicon_yanweita.webp', '3316.webp', 'head', '燕尾獭(旧版美术错图, 取自身gid=nrc)'),
    ('head', 'headicon_tiantianluo.webp', '3112.webp', 'head', '甜田螺(旧版美术错图, 取自身gid=nrc)'),
    ('head', 'headicon_kongkonglu.webp', '3148.webp', 'head', '空空颅(旧版美术错图, 取自身gid=nrc)'),
    ('head', 'headicon_cuitongtiantian.webp', '3124.webp', 'head', '脆筒甜甜(旧版美术错图, 取自身gid=nrc)'),
    ('head', 'headicon_jingjidianhuan.webp', '3197.webp', 'head', '荆棘电环(旧版美术错图, 取自身gid=nrc)'),
    ('head', 'headicon_zhuiweiyang.webp', '3045.webp', 'head', '锥尾羊(旧版美术错图, 取自身gid=nrc)'),
    ('head', 'headicon_yadanzong.webp', '3745.webp', 'head', '雅丹鬃(旧版美术错图, 取自身gid=nrc)'),
    ('head', 'headicon_longyu.webp', '3386.webp', 'head', '龙鱼(旧版美术错图, 取自身gid=nrc)'),
    # ── A 类 variant 形态错位（2026-09-14，方案 17 号 §3.2 / Task C2）──────────
    # 根因（tools/_tmp_aclass_probe.py 全库 dHash 实测）：本地 variant 头像文件
    # 内容被写成了「另一个 gid 的 pak 图」（逐字节 md5 一致），而映射 value
    # （文件名）本身命名正确 ⇒ 修复 = 按 pak 自身 gid 源覆盖本地文件。
    # 分两组：同族循环（海枝枝 3431←3433←3432←3431）/ 跨精灵错位。
    # head 层（3 条）：海枝枝三形态循环错位
    ('head', 'headicon_haizhizhi_xinghuangbaihe.webp', '3431.webp', 'head', '海枝枝-杏黄百合(A类同族循环 3431 内容=3432)'),
    ('head', 'headicon_haizhizhi_yanghongshading.webp', '3432.webp', 'head', '海枝枝-洋红沙丁(A类同族循环 3432 内容=3433)'),
    ('head', 'headicon_haizhizhi_cuilvlunbu.webp', '3433.webp', 'head', '海枝枝-翠绿纶布(A类同族循环 3433 内容=3431)'),
    # head_big 层（13 条）
    ('head_big', 'headicon_256_ciluntuo_shangxiandeyangzi_f3582.webp', '3582.webp', 'big', '刺轮砣-上弦(A类 3582 内容=3584)'),
    ('head_big', 'headicon_256_yueliangtuo_f379.webp', '3583.webp', 'big', '月亮砣-上弦(A类 3583 内容=3585)'),
    ('head_big', 'headicon_256_songzai.webp', '153-3594.webp', 'big', '松仔(A类 3594 内容=3720；旧段权威源=153-3594，实测 d(153-3594,3720)=37)'),
    ('head_big', 'headicon_256_dunshu_f425.webp', '277-3021.webp', 'big', '遁鼠-枯水期(A类 3021 内容=277-3022)'),
    ('head_big', 'headicon_256_xiangcaotiantian_f366.webp', '234-3479.webp', 'big', '香草甜甜-蓝莓饰品(A类 3479 内容=234-3478)'),
    ('head_big', 'headicon_256_shengdaitiantian_f369.webp', '234-3463.webp', 'big', '圣代甜甜-杨桃巧克力(A类 3463 内容=234-3459)'),
    ('head_big', 'headicon_256_shengdaitiantian_f368.webp', '234-3465.webp', 'big', '圣代甜甜-杨桃抹茶(A类 3465 内容=234-3462)'),
    ('head_big', 'headicon_256_shengdaitiantian_f370.webp', '234-3459.webp', 'big', '圣代甜甜-樱桃抹茶(A类 3459 内容=234-3460)'),
    ('head_big', 'headicon_256_shengdaitiantian_f372.webp', '234-3458.webp', 'big', '圣代甜甜-樱桃草莓(A类 3458 内容=234-3463)'),
    ('head_big', 'headicon_256_shengdaitiantian_f374.webp', '234-3460.webp', 'big', '圣代甜甜-蓝莓巧克力(A类 3460 内容=234-3464)'),
    ('head_big', 'headicon_256_haizhizhi_xinghuangbaihe.webp', '3431.webp', 'big', '海枝枝-杏黄百合(A类同族循环)'),
    ('head_big', 'headicon_256_haizhizhi_yanghongshading.webp', '3432.webp', 'big', '海枝枝-洋红沙丁(A类同族循环)'),
    ('head_big', 'headicon_256_haizhizhi_cuilvlunbu.webp', '3433.webp', 'big', '海枝枝-翠绿纶布(A类同族循环)'),
]

# 已在 fix_polluted_head_icons.py 修复的文件（跳过，避免重复）
ALREADY_FIXED_FILES = {
    'headicon_yilanyalong.webp',  # 伊兰亚龙
    'headicon_shengyuyiwang.webp',  # 圣羽翼王
    'headicon_youyingshu.webp',  # 幽影树
}


def md5(path: Path) -> str | None:
    if not path.exists():
        return None
    return hashlib.md5(path.read_bytes()).hexdigest()


def _lookup_db_game_pet_id(pet_name: str) -> int | None:
    """查询 DB 中精灵当前 game_pet_id（default 形态，忽略测试 id）。

    根治加固（2026-08-08）：以 DB 现值为准，避免使用陈旧 _diag_polluted_list.json
    中的快照 db_pak_id 导致配对错位。
    """
    if not DB_FILE.exists():
        return None
    try:
        conn = sqlite3.connect(str(DB_FILE))
        try:
            cur = conn.execute(
                "SELECT game_pet_id FROM pet_forms "
                "WHERE pet_name = ? AND form_type = 'default' "
                "AND game_pet_id IS NOT NULL AND game_pet_id < ? LIMIT 1",
                (pet_name, TEST_ID_THRESHOLD),
            )
            row = cur.fetchone()
            return row[0] if row else None
        finally:
            conn.close()
    except sqlite3.Error:
        return None


def build_fix_list(only_manual: str | None = None) -> list[dict]:
    """构建完整修复清单。

    only_manual 非 None 时跳过 _diag_polluted_list.json（该 JSON 为陈旧快照，
    直接执行会连带覆盖其中全部条目，存在误改风险），仅执行 MANUAL_FIXES 手动项；
    传入非空字符串时再按「说明」子串进一步过滤（如 '同名重号段'）。
    """
    fixes = []

    # 1. 从 JSON 读取扫描确认的污染
    if POLLUTED_JSON.exists() and only_manual is None:
        polluted = json.loads(POLLUTED_JSON.read_text(encoding='utf-8'))
        for p in polluted:
            local_file = p['local_file']
            if local_file in ALREADY_FIXED_FILES:
                continue  # 跳过已修复
            pet_name = p['pet_name']
            if pet_name in SKIP_BWIKI_DOWNLOAD:
                continue  # 跳过需 Bwiki 下载的精灵
            # 根治加固（2026-08-08）：以 DB 当前 game_pet_id 为准校验 pak 配对合法性。
            # 根因：睡铃雪影娃娃 game_pet_id=None 时按索引配对，导致后续精灵头像
            # 逐位前移。game_pet_id 为空或测试 id 且无 SPECIAL_PAK_ID 覆盖时，
            # 禁止按索引配对，必须走 Bwiki 源。
            db_gid = _lookup_db_game_pet_id(pet_name)
            if db_gid is None and pet_name not in SPECIAL_PAK_ID:
                print(f'  [SKIP] {pet_name}: DB game_pet_id 为空，禁止索引配对（需走 Bwiki 源）')
                continue
            # 确定 pak_id：优先用特殊覆盖表，否则用 DB 实查 game_pet_id（替代 JSON 快照）
            pak_id = SPECIAL_PAK_ID.get(pet_name, db_gid)
            if pak_id is None:
                continue
            fixes.append({
                'local_dir': 'head',
                'local_file': local_file,
                'pak_file': f'{pak_id}.webp',
                'pak_dir': 'head',
                'desc': f"{pet_name}(pak_id={pak_id}, 实际是{p['actual_pak_name']})",
                'pet_name': pet_name,
            })

    # 2. 手动补充
    for local_dir, local_file, pak_file, pak_dir, desc in MANUAL_FIXES:
        if only_manual and only_manual not in desc:
            continue  # 按说明子串过滤
        fixes.append({
            'local_dir': local_dir,
            'local_file': local_file,
            'pak_file': pak_file,
            'pak_dir': pak_dir,
            'desc': desc,
            'pet_name': desc.split('(')[0],
        })

    return fixes


def get_paths(fix: dict) -> tuple[Path, Path]:
    """获取本地文件路径和 pak 源路径。"""
    if fix['local_dir'] == 'head':
        local_path = LOCAL_HEAD_DIR / fix['local_file']
    else:
        local_path = LOCAL_HEAD_BIG_DIR / fix['local_file']

    if fix['pak_dir'] == 'head':
        pak_path = PAK_HEAD_DIR / fix['pak_file']
    else:
        pak_path = PAK_BIG_DIR / fix['pak_file']

    return local_path, pak_path


def dry_run(fixes: list[dict]) -> int:
    """预览修复方案。"""
    print('=' * 90)
    print(f'精灵小头像污染修复 — 预览模式（{len(fixes)} 个文件）')
    print('=' * 90)

    fix_ok = 0
    fix_skip_same = 0
    fix_skip_missing_local = 0
    fix_fail = 0

    for fix in fixes:
        local_path, pak_path = get_paths(fix)
        local_md5 = md5(local_path)
        pak_md5 = md5(pak_path)

        if not local_path.exists():
            status = '○ 本地文件不存在，跳过'
            fix_skip_missing_local += 1
        elif not pak_path.exists():
            status = f'✗ pak 源不存在: {pak_path.name}'
            fix_fail += 1
        elif local_md5 == pak_md5:
            status = '○ 本地已与 pak 源一致，无需修复'
            fix_skip_same += 1
        else:
            status = '✓ 将从 pak 源修复'
            fix_ok += 1

        print(f'\n  {fix["local_dir"]}/{fix["local_file"]}')
        print(f'    说明: {fix["desc"]}')
        print(f'    本地: MD5={local_md5[:12] if local_md5 else "-"}')
        print(f'    pak源: {pak_path.name}, MD5={pak_md5[:12] if pak_md5 else "-"}')
        print(f'    状态: {status}')

    print(f'\n  汇总: 待修复 {fix_ok}, 已一致 {fix_skip_same}, 本地不存在 {fix_skip_missing_local}, 失败 {fix_fail}')
    print('\n' + '=' * 90)
    print('如确认无误，执行：')
    print('  python tools/fix_avatar_pollution_batch.py --execute')
    print('=' * 90)
    return 0 if fix_fail == 0 else 1


def execute(fixes: list[dict]) -> int:
    """执行修复。"""
    print('=' * 90)
    print(f'精灵小头像污染修复 — 执行模式（{len(fixes)} 个文件）')
    print('=' * 90)

    fixed = 0
    skipped = 0
    failed = 0
    # 根治加固（2026-08-08）：同一修复批次中「不同精灵写入相同 pak 源」= 疑似逐位错位。
    # 正常情况仅蜕皮/异色等 B 类合理重复（本清单不含），触发时报警提醒人工复核。
    seen_source_md5: dict[str, tuple[str, str]] = {}  # pak_md5 -> (local_file, desc)

    for fix in fixes:
        local_path, pak_path = get_paths(fix)
        if not local_path.exists():
            print(f'  [跳过] 本地不存在: {fix["local_file"]}')
            skipped += 1
            continue
        if not pak_path.exists():
            print(f'  [失败] pak 源不存在: {pak_path}')
            failed += 1
            continue
        if md5(local_path) == md5(pak_path):
            print(f'  [跳过] 已一致: {fix["local_file"]}')
            skipped += 1
            continue

        # 去重报警：同一 pak 源已被写入另一只精灵 → 疑似配对错位
        pak_md5 = md5(pak_path)
        prev = seen_source_md5.get(pak_md5)
        if prev is not None and prev[0] != fix['local_file']:
            print(f'  [WARN] {fix["local_file"]} 与 {prev[0]} 使用相同 pak 源 '
                  f'({pak_path.name})，疑似逐位错位，请人工复核！')
        seen_source_md5[pak_md5] = (fix['local_file'], fix['desc'])

        # 执行覆盖
        shutil.copy2(pak_path, local_path)
        # 验证
        if md5(local_path) == md5(pak_path):
            print(f'  [成功] {fix["local_dir"]}/{fix["local_file"]} ← {pak_path.name}')
            fixed += 1
        else:
            print(f'  [失败] 覆盖后 MD5 不匹配: {fix["local_file"]}')
            failed += 1

    print(f'\n  汇总: 修复 {fixed}, 跳过 {skipped}, 失败 {failed}')
    print('=' * 90)
    return 0 if failed == 0 else 1


# ══════════════════════════════════════════════════════════════
# --verify：全库 pak 源一致性自检（根治加固 2026-08-08，08-08 修订判定口径）
# ══════════════════════════════════════════════════════════════
# 原理：pet_asset_map.dart 中每条头像映射 key（`{精灵}|default|` 或
# `{精灵}|variant|{形态名}`），若 DB 中该形态 game_pet_id 有效（非 None /
# 非测试 id），则本地头像文件应满足其一：
#   a) 与 pak HeadIcon/{gid}.webp 一致（MD5 相同，或 dHash ≤ 阈值=重编码）→ 正确
#   b) 与「其他精灵」的任一 pak 源几乎相同（dHash ≤ 5）→ 污染/错位（如本次
#      松仔=Box_3 占位图、炽心勇狮=紫花雀 pak 3732），**必须报告**
#   c) 两者都不满足 → Bwiki 风格重编码（pak 无对应源/风格不同），视为正确但提示
# 判定口径修订原因：原实现仅比对「本地 vs 自身 pak gid」，会把 Bwiki 风格重编码
# 的正确头像（与 pak 风格差异大，dHash 可达 60+）全部误报为污染。
# Bwiki 源精灵（game_pet_id 为空）跳过（无 pak 权威源可比）。

# 真源位于参考端仓库（Flutter 冻结只读），主仓无 lib/（仅 lib/services/）。
# 修正（2026-09-13）：原指向本仓 PROJ/'lib'/'data'/... 不存在，导致 --verify 直接失败；
# 与 tools/sync_web_assets.py L56-58 / tools/refresh_nrc_assets.py L78 同源口径。
MAP_FILE = PROJ.parent / 'loy_showdown_reference' / 'lib' / 'data' / 'pet_asset_map.dart'
# dHash 判定阈值：同内容重编码距离 ≤10（不同精灵通常 60+）
DHASH_OK_THRESHOLD = 10
# 「匹配到其他精灵 pak 源」阈值：≤5 视为同一张图（污染/错位确凿）
DHASH_POLLUTED_THRESHOLD = 5


def _parse_map(text: str, map_name: str) -> dict[str, str]:
    """从 pet_asset_map.dart 提取指定 Map 常量（简单正则解析，无外部依赖）。"""
    m = re.search(
        r'const Map<String, String> %s = \{(.*?)\n\};' % re.escape(map_name),
        text, re.S,
    )
    if not m:
        return {}
    result = {}
    for k, v in re.findall(
        r"^\s*'((?:[^'\\]|\\.)*)'\s*:\s*'((?:[^'\\]|\\.)*)'\s*,?\s*$",
        m.group(1), re.M,
    ):
        result[k.replace("\\'", "'")] = v.replace("\\'", "'")
    return result


def _dhash_file(path: Path) -> str | None:
    """计算图片文件的 dHash 位串；Pillow 缺失或读取失败返回 None。"""
    try:
        from PIL import Image
    except ImportError:
        return None
    try:
        with Image.open(path) as img:
            img = img.convert('L').resize((17, 16))
            px = list(img.getdata())
            w = 17
            bits = []
            for row in range(16):
                for col in range(16):
                    left = px[row * w + col]
                    right = px[row * w + col + 1]
                    bits.append('1' if left > right else '0')
            return ''.join(bits)
    except Exception:
        return None


def _hamming(a: str, b: str) -> int:
    return sum(1 for x, y in zip(a, b) if x != y)


def _resolve_pak_file(pak_dir: Path, gid: int) -> Path | None:
    """按 game_pet_id 解析 pak 源文件，兼容前缀/后缀命名。

    修正（2026-09-14）：pak 文件名并不总是朴素 `{gid}.webp`——存在
    `153-3594.webp` / `277-3021.webp` / `234-3463.webp`（前缀为归属段号）
    与 `4078_1.webp`（后缀为序号）等形态。原实现只查 `{gid}.webp`，
    导致这些精灵在 --verify 中被静默跳过（自检盲区）。
    先精确匹配；否则按 `…-{gid}` / `{gid}_…` 命名取候选；候选唯一才采纳。
    """
    exact = pak_dir / f'{gid}.webp'
    if exact.exists():
        return exact
    if not pak_dir.exists():
        return None
    pat = re.compile(rf'^(?:[\d-]+-)?{gid}(?:_\d+)?$')
    hits = [f for f in pak_dir.glob('*.webp') if pat.match(f.stem)]
    return hits[0] if len(hits) == 1 else None


def _build_pak_hash_index(pak_dir: Path) -> dict[str, str]:
    """预加载 pak 目录全部 webp 的 dHash（用于全库错位检测）。"""
    index: dict[str, str] = {}
    if not pak_dir.exists():
        return index
    for f in pak_dir.glob('*.webp'):
        h = _dhash_file(f)
        if h is not None:
            index[f.name] = h
    return index


def run_verify() -> int:
    """全库自检：检测头像污染/错位（本地匹配到其他精灵的 pak 源）。"""
    print('=' * 90)
    print('精灵头像 pak 源一致性自检（--verify）')
    print('=' * 90)

    if not MAP_FILE.exists():
        print(f'[FAIL] 映射文件不存在: {MAP_FILE}')
        return 1
    if not DB_FILE.exists():
        print(f'[FAIL] 数据库不存在: {DB_FILE}')
        return 1

    text = MAP_FILE.read_text(encoding='utf-8')
    head_map = _parse_map(text, 'petHeadAssetMap')
    head_big_map = _parse_map(text, 'petHeadBigAssetMap')
    print(f'  映射: head {len(head_map)} 条, head_big {len(head_big_map)} 条')

    # DB：全部形态（default + variant）→ 各自的 game_pet_id
    # 修正（2026-09-14）：原实现只取 default 形态，variant 形态（A 类 16 条全为
    # variant）天然落在自检盲区。映射 key 口径 = `{pet_name}|{form_type}|{form_name}`。
    conn = sqlite3.connect(str(DB_FILE))
    forms = []
    try:
        cur = conn.execute(
            "SELECT pet_name, form_type, form_name, game_pet_id FROM pet_forms "
            "WHERE game_pet_id IS NOT NULL AND game_pet_id < ? "
            "ORDER BY pet_name, form_type, form_name",
            (TEST_ID_THRESHOLD,),
        )
        forms = cur.fetchall()
    finally:
        conn.close()
    print(f'  参与校验的形态（game_pet_id 有效）: {len(forms)} 条')

    # 预加载 pak 全库 dHash 索引（错位检测用）
    pak_index = _build_pak_hash_index(PAK_HEAD_DIR)
    print(f'  pak 头像索引: {len(pak_index)} 个文件')

    mismatches = []
    bwiki_sourced = []  # 不匹配任何 pak 源 → Bwiki 风格重编码（正确），提示用
    checked = 0
    no_pak_source = 0   # pak 目录无该 gid 源（无法比对），仅计数提示
    for name, form_type, form_name, gid in forms:
        base = f'{name}|{form_type}|{form_name or ""}'
        for map_name, local_dir, pak_dir, prefix in [
            ('head', LOCAL_HEAD_DIR, PAK_HEAD_DIR, 'headicon_'),
            ('head_big', LOCAL_HEAD_BIG_DIR, PAK_BIG_DIR, 'headicon_256_'),
        ]:
            m = head_map if map_name == 'head' else head_big_map
            value = m.get(base)
            if not value or not value.startswith(prefix):
                continue  # 该精灵无此层映射（可能只有立绘），跳过
            local = local_dir / f'{value}.webp'
            pak = _resolve_pak_file(pak_dir, gid)
            if pak is None:
                # pak 源缺失：无法与自身 gid 比对（已知限制，如 BigHeadIcon256 部分文件缺失）
                no_pak_source += 1
                continue
            if not local.exists():
                mismatches.append(f'  缺失本地文件: {name} -> {local}')
                continue
            checked += 1
            if md5(local) == md5(pak):
                continue  # 逐字节一致，正确
            lh = _dhash_file(local)
            if lh is None:
                mismatches.append(
                    f'  无法解码: {name} -> {local.name}（请检查文件是否损坏）')
                continue
            # 1) 与自身 gid 重编码比对
            ph = _dhash_file(pak)
            if ph is not None and _hamming(lh, ph) <= DHASH_OK_THRESHOLD:
                continue  # 重编码，内容一致
            # 2) 全库错位检测：是否匹配到其他精灵的 pak 源
            polluted_hits = []
            for pname, ph2 in pak_index.items():
                if _hamming(lh, ph2) <= DHASH_POLLUTED_THRESHOLD:
                    polluted_hits.append(pname)
            if polluted_hits:
                mismatches.append(
                    f'  {name} -> {local.name} 疑似错图：与 pak 源 {", ".join(polluted_hits[:3])} '
                    f'几乎相同（而自身 gid={gid} 的 {pak.name} 不一致）')
            else:
                # 不匹配任何 pak 源 → Bwiki 风格重编码，视为正确（提示可人工复核）
                bwiki_sourced.append(f'  {name} -> {local.name}（不匹配任何 pak 源，'
                                     f'疑为 Bwiki 风格重编码）')

    print(f'  已校验: {checked} 个文件'
          + (f'（另有 {no_pak_source} 条因 pak 无对应 gid 源而跳过）' if no_pak_source else ''))
    if bwiki_sourced:
        print(f'\n  [提示] {len(bwiki_sourced)} 个文件不匹配任何 pak 源（Bwiki 风格重编码，'
              f'一般视为正确；如需逐一肉眼复核可参考 loy_asset_manager 或对照图）:')
        for line in bwiki_sourced[:20]:
            print(line)
        if len(bwiki_sourced) > 20:
            print(f'  ... 其余 {len(bwiki_sourced) - 20} 条略')
    if mismatches:
        print(f'\n[FAIL] 发现 {len(mismatches)} 处污染/错位：')
        for line in mismatches:
            print(line)
        print('=' * 90)
        return 1
    if not bwiki_sourced:
        print('  全部与 pak 源一致，无污染残留。')
    print('=' * 90)
    return 0


def main():
    parser = argparse.ArgumentParser(description='批量修复精灵小头像污染')
    parser.add_argument('--dry-run', action='store_true', help='预览（不修改文件）')
    parser.add_argument('--execute', action='store_true', help='执行修复')
    parser.add_argument('--verify', action='store_true',
                        help='全库自检：比对 game_pet_id 有效精灵的头像 MD5 与 pak 源')
    parser.add_argument('--only-manual', nargs='?', const='', default=None,
                        metavar='SUBSTR',
                        help='仅执行 MANUAL_FIXES，跳过陈旧的 _diag_polluted_list.json（防误改）；'
                             '可选给「说明」子串进一步过滤，如 --only-manual 同名重号段')
    args = parser.parse_args()

    if args.verify:
        return run_verify()

    fixes = build_fix_list(only_manual=args.only_manual)
    print(f'共 {len(fixes)} 个修复项')

    if args.dry_run:
        return dry_run(fixes)
    elif args.execute:
        return execute(fixes)
    else:
        print('请指定 --dry-run / --execute / --verify')
        return 1


if __name__ == '__main__':
    sys.exit(main())
