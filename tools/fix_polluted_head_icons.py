"""从 pak 源修复被污染的精灵头像文件，并清理未映射的孤儿文件。

背景：
    assets/images/icons/pets/head/ 和 head_big/ 中存在多组"同图异名"的重复文件。
    经 analyze_dup_groups_pak_source.py 分析，其中：
    - A 类（pak 源存在且互不相同）：本地文件被错误覆盖为相同图片，需从 pak 源恢复
    - D 类（未映射孤儿）：历史遗留的别名/副本文件，pak 源不存在或与主文件相同，应删除
    - B 类（蜕皮/异色合理重复）：不处理
    - C 类（pak 源相同或缺失，但 HeadIcon/{pak_id}.webp 可能存在）：逐个判断后纳入修复

    本脚本通过 FIX_MAP 和 DELETE_LIST 两个数据结构，将每个被污染的本地文件映射到
    其正确的 pak 源（按 pak_id 直接查找 HeadIcon/{pak_id}.webp），并删除无法修复的孤儿。

修复来源核对说明（2026-07-28）：
    pak 源路径：temp_references/github_references/pak-public-kit/output/assets/webp/
                Game/NewRoco/Modules/System/Common/Icon/{HeadIcon|BigHeadIcon256}/{pak_id}.webp
    核对方式：
    1. 通过 pet_asset_map.dart 反查本地文件名对应的精灵中文名
    2. 通过 Pets.json 查找精灵的 pak_id（优先取非 leader、非 5xxx/7xxx/17xxx 的基础 pak_id）
    3. 直接检查 HeadIcon/{pak_id}.webp 是否存在（不依赖 Pets.json 中可能为 None 的 head.normal 路径）
    4. 对比 pak 源 MD5 与本地 MD5，确认不同才纳入修复
    5. 验证同组内各文件的 pak 源 MD5 互不相同，确保修复后不再重复

使用方式：
    # 预览修复方案（不修改任何文件）
    python tools/fix_polluted_head_icons.py --dry-run

    # 执行修复（从 pak 源覆盖污染文件）
    python tools/fix_polluted_head_icons.py --execute

    # 清理孤儿文件（删除 DELETE_LIST 中的文件）
    python tools/fix_polluted_head_icons.py --clean-orphans

    # 一步到位：修复 + 清理孤儿
    python tools/fix_polluted_head_icons.py --execute --clean-orphans

注意：
    - 默认不创建备份（避免 _bak 文件打包进 APK）
    - --dry-run 是安全操作，建议先运行确认
    - pak 源文件不会被修改，只读取
"""

import argparse
import hashlib
import sys
from pathlib import Path

# 项目根目录
PROJ_ROOT = Path(__file__).resolve().parent.parent

# 本地头像目录
LOCAL_HEAD_DIR = PROJ_ROOT / 'assets' / 'images' / 'icons' / 'pets' / 'head'
LOCAL_HEAD_BIG_DIR = PROJ_ROOT / 'assets' / 'images' / 'icons' / 'pets' / 'head_big'

# pak 源目录
PAK_OUTPUT_ROOT = (
    PROJ_ROOT
    / 'temp_references'
    / 'github_references'
    / 'pak-public-kit'
    / 'output'
)
PAK_HEAD_ICON_DIR = (
    PAK_OUTPUT_ROOT / 'assets' / 'webp' / 'Game' / 'NewRoco'
    / 'Modules' / 'System' / 'Common' / 'Icon' / 'HeadIcon'
)
PAK_BIG_HEAD_ICON_DIR = (
    PAK_OUTPUT_ROOT / 'assets' / 'webp' / 'Game' / 'NewRoco'
    / 'Modules' / 'System' / 'Common' / 'Icon' / 'BigHeadIcon256'
)

# 本地目录名 → (本地 Path, pak 源 Path)
DIR_MAP = {
    'head': (LOCAL_HEAD_DIR, PAK_HEAD_ICON_DIR),
    'head_big': (LOCAL_HEAD_BIG_DIR, PAK_BIG_HEAD_ICON_DIR),
}


# ============================================================
# FIX_MAP：从 pak 源覆盖的文件映射
# ============================================================
# 格式：(本地目录, 本地文件名) → (pak 源文件名, 精灵说明, pak_id, 期望 pak MD5)
#
# 数据来源：analyze_dup_groups_pak_source.py + verify_pak_source_by_id.py
# 核对方式：每个 pak_id 的 HeadIcon/{pak_id}.webp 直接检查存在性 + MD5
#
# 特殊情况说明：
# - headicon_fengbaozhanquan.webp 用 4078_1.webp（Pets.json 指向带 _1 后缀的文件）
# - headicon_256_jingshiwo.webp 用 3243.webp（晶石蜗 default，pak_id=3308 但 BigHead 文件名是 3243）
# - headicon_paomihua.webp 用 3760.webp（炮米花自己的 pak_id，而非 Pets.json 中指向的 3012.webp）
# - headicon_yajiji.webp 用 3012.webp（鸭吉吉 default，pak_id=3012）
FIX_MAP: dict[tuple[str, str], tuple[str, str, int, str]] = {
    # ── head/ 目录（20 个文件）──
    # 组1: 祭礼巨像(leader) vs 仪式巨像(default) — 不同精灵被污染为同图
    ('head', 'headicon_jilijuxiang.webp'): ('4084.webp', '祭礼巨像 leader (pak_id=4084)', 4084, '26256e60e563b9a604b8304e859cc308'),
    ('head', 'headicon_yishijuxiang.webp'): ('3111.webp', '仪式巨像 default (pak_id=3111)', 3111, '2914a0d1af3d7860f004a8798518e4b3'),
    # 组5: 圣草/圣火/圣水迪莫 — 3个不同精灵被污染为同图
    ('head', 'headicon_shengcaodimo.webp'): ('3051.webp', '圣草迪莫 (pak_id=3051)', 3051, 'dea9c66f445b18a8efa922652b0ca682'),
    ('head', 'headicon_shenghuodimo.webp'): ('3515.webp', '圣火迪莫 (pak_id=3515)', 3515, 'fd5df5714de240645fb78fd2cf90c04b'),
    ('head', 'headicon_shengshuidimo.webp'): ('3514.webp', '圣水迪莫 (pak_id=3514)', 3514, 'd35a12bf7df72d00997ea1ac1898ab80'),
    # 组6: 幻影荆棘(leader) vs 幽影树(default) — 不同精灵被污染为同图
    ('head', 'headicon_huanyingjingji.webp'): ('4064.webp', '幻影荆棘 leader (pak_id=4064)', 4064, 'c5f7b6e3970f9b3cd39c2897fcb09a4b'),
    ('head', 'headicon_youyingshu.webp'): ('3064.webp', '幽影树 default (pak_id=3064)', 3064, '567e3ea17b17f1ddc6565f485db3a405'),
    # 组8: 炮米花 vs 十字蛙 — 不同精灵被污染为同图
    ('head', 'headicon_paomihua.webp'): ('3760.webp', '炮米花 (pak_id=3760, 直接用 pak_id 源)', 3760, 'b8ce028e75a6132a62b0042e666a58c0'),
    ('head', 'headicon_shiziwa.webp'): ('3592.webp', '十字蛙 (pak_id=3592)', 3592, 'f2874e5987580d98fe949092eadbd514'),
    # 组10: 圣羽翼王 — 本地文件被污染，pak 源不同
    ('head', 'headicon_shengyuyiwang.webp'): ('3397.webp', '圣羽翼王 (pak_id=3397)', 3397, 'e4a2bbcdf399fd750852ca8fa645b4b7'),
    # 组13: 布克棱岩 vs 迷嶂布莱克 — 不同精灵被污染为同图
    ('head', 'headicon_bukelengyan.webp'): ('3105.webp', '布克棱岩 (pak_id=3105)', 3105, 'c72bb19e9cd605922d9842799961a206'),
    ('head', 'headicon_mizhangbulaike.webp'): ('4072.webp', '迷嶂布莱克 leader (pak_id=4072)', 4072, 'd4741259b231339e557b93cd6471c0b9'),
    # 组16: 风暴战犬(leader) vs 音速犬(default) — 不同精灵被污染为同图
    ('head', 'headicon_fengbaozhanquan.webp'): ('4078_1.webp', '风暴战犬 leader (pak_id=4078, 用 _1 变体)', 4078, '7839ad0097bcd89a7920be1bd8492732'),
    ('head', 'headicon_yinsuquan.webp'): ('3071.webp', '音速犬 default (pak_id=3071)', 3071, '5871cfa96e8b3f1b7f5a94c25214d66e'),
    # 组15: 伊兰亚龙 — 本地被污染（yilanlong 孤儿另删）
    ('head', 'headicon_yilanyalong.webp'): ('3412.webp', '伊兰亚龙 (pak_id=3412)', 3412, '616e16bd63d70d722740e73890054fc0'),
    # 组11(D类→修复): 圣剑-X vs 圣剑骑士 — 两个未映射文件，pak 源存在且不同
    ('head', 'headicon_shengjian-x.webp'): ('3546.webp', '圣剑-X default (pak_id=3546)', 3546, '046dc9768937b46a09026115d29188af'),
    ('head', 'headicon_shengjianqishi.webp'): ('4089.webp', '圣剑骑士 leader (pak_id=4089)', 4089, 'd68ce00b441537753341e1a49ecd841f'),
    # 组14: 鸭吉吉 — 本地被污染（shengkaibumilong_yise 孤儿另删）
    ('head', 'headicon_yajiji.webp'): ('3012.webp', '鸭吉吉 default (pak_id=3012)', 3012, '1b0ab436fde2c7f2034cbcb8bcd65176'),
    # 组2: 龙息帕尔 — 本地被污染（dapaersasi 孤儿另删）
    ('head', 'headicon_longxipaer.webp'): ('3182.webp', '龙息帕尔 (pak_id=3182)', 3182, 'd0ba903a816b884d2aee59fa5ad588f6'),
    # 组4: 丛林蜥蜴 — 本地被污染（shicixi_yidi 孤儿另删，pak 源相同无意义保留）
    ('head', 'headicon_conglinluxiyi.webp'): ('3107.webp', '丛林蜥蜴 (pak_id=3107)', 3107, '1636b0c8d2a1a1b0cb10618fbc4aa16b'),

    # ── head_big/ 目录（13 个文件）──
    # 组23: 晶石蜗 vs 钻石蜗 — 不同精灵被污染为同图
    ('head_big', 'headicon_256_jingshiwo.webp'): ('3243.webp', '晶石蜗 default (pak_id=3308, BigHead 文件名=3243)', 3308, 'eaa45868985abb52f7578212b2038e71'),
    ('head_big', 'headicon_256_jingshiwo_shouling.webp'): ('4079.webp', '钻石蜗 leader (pak_id=4079, Pets.json head.big=None 但 BigHead/4079.webp 存在)', 4079, 'd6ed17c2344cf164b8d2e89c72864c4a'),
    # 组17: 圣羽翼王 — 本地被污染（shengyuyiwang_1 孤儿另删）
    ('head_big', 'headicon_256_shengyuyiwang.webp'): ('3397.webp', '圣羽翼王 (pak_id=3397)', 3397, '89c8d55f9d1db6bef1cc15cd0aaf1833'),
    # 组20: 黑猫密探 vs 女王蜂 — 不同精灵被污染为同图
    ('head_big', 'headicon_256_heimaowushi_shouling.webp'): ('4083.webp', '黑猫密探 leader (pak_id=4083)', 4083, 'e9b25d071fc94f23c37981a0c7884732'),
    ('head_big', 'headicon_256_huakuifenghou_shouling.webp'): ('4021.webp', '女王蜂 leader (pak_id=4021)', 4021, '1f21191e02cef433cdc6d3c0727736bc'),
    # 组19: 龙息帕尔 — 本地被污染（dapaersasi 孤儿另删）
    ('head_big', 'headicon_256_longxipaer.webp'): ('3182.webp', '龙息帕尔 (pak_id=3182)', 3182, '913d3c7191ce599707bc48806b48be46'),
    # 注：head_big/ 目录中不存在 paomihua/shiziwa/yilanyalong（仅 head/ 目录有），
    # 故不纳入 FIX_MAP（dry-run 验证确认 head_big/ 无此 3 个文件）
    # 组26: 遁鼠 — 本地被污染（dishu_xushui 孤儿另删）
    ('head_big', 'headicon_256_dunshu.webp'): ('3021.webp', '遁鼠 default (pak_id=3021)', 3021, '6126284a5e1b62b82faab6a419baef56'),
    # 组25: 丛林蜥蜴 — 本地被污染（shicixi_yidi 孤儿另删，pak 源相同无意义保留）
    ('head_big', 'headicon_256_conglinluxiyi.webp'): ('3107.webp', '丛林蜥蜴 (pak_id=3107)', 3107, '13b158f084499beb45a8d8a31c91e309'),
    # 组18: 鸭吉吉 — 本地被污染（shengkaibumilong_yise 孤儿另删）
    ('head_big', 'headicon_256_yajiji.webp'): ('3012.webp', '鸭吉吉 default (pak_id=3012)', 3012, 'e3955dc84fd29d5c58a73db0d6e85984'),
    # 组22: 帕尔萨斯 — 本地被污染（paersasi 孤儿另删）
    ('head_big', 'headicon_256_paersasi2.webp'): ('3181.webp', '帕尔萨斯 (pak_id=3181)', 3181, 'dfb4d7e106e316277ec17431e5cc9bbd'),
}


# ============================================================
# DELETE_LIST：需要删除的未映射孤儿文件
# ============================================================
# 格式：(本地目录, 文件名, 删除原因)
#
# 删除原则：
# 1. 文件未在 pet_asset_map.dart 中映射（未映射孤儿）
# 2. pak 源不存在（pak_id 为 5xxx/7xxx/17xxx 等测试用 ID，HeadIcon 目录无对应文件）
# 3. 或 pak 源与同组主文件相同（如 shicixi_yidi 的 pak 源与 conglinluxiyi 相同，保留无意义）
# 4. 或为冗余副本（如 shengyuyiwang_1 是 shengyuyiwang 的数字后缀副本）
DELETE_LIST: list[tuple[str, str, str]] = [
    # ── head/ 目录（6 个文件）──
    ('head', 'headicon_dapaersasi.webp', '未映射孤儿, pak_id=17000003(龙息帕尔-变形测试用) pak 源不存在'),
    ('head', 'headicon_paersasi.webp', '未映射孤儿, pak_id=17000002 pak 源不存在; headicon_paersasi2.webp 为正确文件'),
    ('head', 'headicon_shengyuyiwang_1.webp', '冗余副本, 与 headicon_shengyuyiwang.webp 重复(pak 源相同)'),
    ('head', 'headicon_shicixi_yidi.webp', '未映射孤儿, pak 源(3107.webp)与 conglinluxiyi 相同, 保留无意义'),
    ('head', 'headicon_shengkaibumilong_yise.webp', '未映射孤儿, pak_id=3576(圣凯布米龙) pak 源不存在'),
    ('head', 'headicon_yilanlong.webp', '未映射孤儿, yilanyalong 的简写别名; headicon_yilanyalong.webp 为正确文件'),
    # ── head_big/ 目录（6 个文件）──
    ('head_big', 'headicon_256_shengyuyiwang_1.webp', '冗余副本, 与 headicon_256_shengyuyiwang.webp 重复'),
    ('head_big', 'headicon_256_dapaersasi.webp', '未映射孤儿, pak_id=17000003 pak 源不存在'),
    ('head_big', 'headicon_256_paersasi.webp', '未映射孤儿, pak_id=17000002 pak 源不存在'),
    ('head_big', 'headicon_256_shicixi_yidi.webp', '未映射孤儿, pak 源(3107.webp)与 conglinluxiyi 相同, 保留无意义'),
    ('head_big', 'headicon_256_shengkaibumilong_yise.webp', '未映射孤儿, pak_id=3576 pak 源不存在'),
    ('head_big', 'headicon_256_dishu_xushui.webp', '未映射孤儿, 地鼠储水期别名; 遁鼠储水期用 headicon_256_dunshu.webp'),
]


def compute_md5(file_path: Path) -> str | None:
    """计算文件 MD5，文件不存在返回 None。"""
    if not file_path.exists():
        return None
    with open(file_path, 'rb') as f:
        return hashlib.md5(f.read()).hexdigest()


def verify_pak_source(pak_path: Path, expected_md5: str) -> tuple[bool, str | None, str]:
    """验证 pak 源文件：存在性 + MD5 匹配。

    返回：(是否通过验证, 实际 MD5, 状态描述)
    """
    if not pak_path.exists():
        return False, None, f'pak 源不存在: {pak_path}'
    actual_md5 = compute_md5(pak_path)
    if actual_md5 != expected_md5:
        return False, actual_md5, f'pak 源 MD5 不匹配: 期望 {expected_md5}, 实际 {actual_md5}'
    return True, actual_md5, 'OK'


def run_dry_run() -> int:
    """预览修复方案：验证 pak 源、对比 MD5，不修改任何文件。"""
    print('=' * 80)
    print('精灵头像污染修复 — 预览模式（不修改任何文件）')
    print('=' * 80)

    # ── 验证 FIX_MAP ──
    print(f'\n[1] FIX_MAP 验证（{len(FIX_MAP)} 个文件待修复）')
    print('-' * 80)

    fix_ok = 0
    fix_skip_same = 0  # 本地已与 pak 源一致，无需修复
    fix_skip_missing = 0  # 本地文件不存在（可能已被清理或从未存在）
    fix_fail = 0

    for (local_dir, local_name), (pak_name, desc, pak_id, expected_md5) in FIX_MAP.items():
        local_path, pak_dir = DIR_MAP[local_dir]
        local_file = local_path / local_name
        pak_file = pak_dir / pak_name

        # 检查 pak 源
        pak_ok, pak_md5, pak_status = verify_pak_source(pak_file, expected_md5)

        # 检查本地文件
        local_md5 = compute_md5(local_file)
        local_exists = local_file.exists()

        # 判断是否需要修复
        if not local_exists:
            status = '○ 本地文件不存在，跳过'
            fix_skip_missing += 1
        elif not pak_ok:
            status = f'✗ pak 源验证失败: {pak_status}'
            fix_fail += 1
        elif local_md5 == pak_md5:
            status = '○ 本地已与 pak 源一致，无需修复'
            fix_skip_same += 1
        else:
            status = '✓ 将从 pak 源修复'
            fix_ok += 1

        print(f'\n  {local_dir}/{local_name}')
        print(f'    说明: {desc}')
        print(f'    本地: {"存在" if local_exists else "不存在"}, MD5={local_md5 or "-"}')
        print(f'    pak源: {pak_name}, MD5={pak_md5 or "-"} ({pak_status})')
        print(f'    状态: {status}')

    print(f'\n  汇总: 待修复 {fix_ok}, 已一致 {fix_skip_same}, 不存在 {fix_skip_missing}, 失败 {fix_fail}')

    # ── 验证 DELETE_LIST ──
    print(f'\n[2] DELETE_LIST 验证（{len(DELETE_LIST)} 个孤儿文件待删除）')
    print('-' * 80)

    del_exist = 0
    del_missing = 0

    for local_dir, local_name, reason in DELETE_LIST:
        local_path, _ = DIR_MAP[local_dir]
        local_file = local_path / local_name
        local_md5 = compute_md5(local_file) if local_file.exists() else None

        if local_file.exists():
            del_exist += 1
            status = '✓ 存在，将删除'
        else:
            del_missing += 1
            status = '○ 不存在，已清理'

        print(f'  {local_dir}/{local_name}: MD5={local_md5 or "-"} — {status}')
        print(f'    原因: {reason}')

    print(f'\n  汇总: 存在 {del_exist}, 不存在 {del_missing}')

    # ── 修复后重复组预测 ──
    print('\n[3] 修复后重复组预测')
    print('-' * 80)
    print('  修复后仍存在的重复组（pak 源本身相同，属于合理重复）:')
    print('    - 组4 head_big: conglinluxiyi ← 3107.webp（pak 源本身共用，无独立源）')
    print('    - B 类蜕皮/异色重复（_tuipi/_yise 后缀，合理重复）')
    print('  修复后消除的重复组:')
    print(f'    - A 类污染组: 全部修复（{fix_ok} 个文件从 pak 源恢复）')
    print(f'    - D 类孤儿组: 全部删除（{del_exist} 个孤儿文件清理）')

    print('\n' + '=' * 80)
    print('预览完成。如确认无误，执行：')
    print('  python tools/fix_polluted_head_icons.py --execute           # 仅修复')
    print('  python tools/fix_polluted_head_icons.py --clean-orphans      # 仅清理孤儿')
    print('  python tools/fix_polluted_head_icons.py --execute --clean-orphans  # 两者都执行')
    print('=' * 80)

    return 0 if fix_fail == 0 else 1


def run_execute() -> int:
    """执行修复：从 pak 源覆盖被污染的本地文件。"""
    print('=' * 80)
    print('精灵头像污染修复 — 执行模式')
    print('=' * 80)

    fixed = 0
    skipped = 0
    skipped_missing = 0
    failed = 0

    for (local_dir, local_name), (pak_name, desc, pak_id, expected_md5) in FIX_MAP.items():
        local_path, pak_dir = DIR_MAP[local_dir]
        local_file = local_path / local_name
        pak_file = pak_dir / pak_name

        # 跳过不存在的本地文件
        if not local_file.exists():
            print(f'  ○ 跳过 {local_dir}/{local_name}: 本地文件不存在')
            skipped_missing += 1
            continue

        # 验证 pak 源
        pak_ok, pak_md5, pak_status = verify_pak_source(pak_file, expected_md5)
        if not pak_ok:
            print(f'  ✗ 跳过 {local_dir}/{local_name}: {pak_status}')
            failed += 1
            continue

        # 检查本地是否已一致
        local_md5 = compute_md5(local_file)
        if local_md5 == pak_md5:
            print(f'  ○ 跳过 {local_dir}/{local_name}: 本地已与 pak 源一致')
            skipped += 1
            continue

        # 执行覆盖
        try:
            pak_data = pak_file.read_bytes()
            local_file.write_bytes(pak_data)
            new_md5 = compute_md5(local_file)
            if new_md5 == pak_md5:
                print(f'  ✓ 修复 {local_dir}/{local_name}: {local_md5[:8]} → {new_md5[:8]} ({desc})')
                fixed += 1
            else:
                print(f'  ✗ 修复后 MD5 校验失败 {local_dir}/{local_name}')
                failed += 1
        except Exception as e:
            print(f'  ✗ 写入失败 {local_dir}/{local_name}: {e}')
            failed += 1

    print(f'\n汇总: 修复 {fixed}, 跳过(已一致) {skipped}, 跳过(不存在) {skipped_missing}, 失败 {failed}')
    return 0 if failed == 0 else 1


def run_clean_orphans() -> int:
    """清理孤儿文件：删除 DELETE_LIST 中的文件。"""
    print('=' * 80)
    print('精灵头像孤儿文件清理 — 执行模式')
    print('=' * 80)

    deleted = 0
    missing = 0
    failed = 0

    for local_dir, local_name, reason in DELETE_LIST:
        local_path, _ = DIR_MAP[local_dir]
        local_file = local_path / local_name

        if not local_file.exists():
            print(f'  ○ 跳过 {local_dir}/{local_name}: 不存在（已清理）')
            missing += 1
            continue

        try:
            local_file.unlink()
            print(f'  ✓ 删除 {local_dir}/{local_name}: {reason}')
            deleted += 1
        except Exception as e:
            print(f'  ✗ 删除失败 {local_dir}/{local_name}: {e}')
            failed += 1

    print(f'\n汇总: 删除 {deleted}, 不存在 {missing}, 失败 {failed}')
    return 0 if failed == 0 else 1


def main():
    parser = argparse.ArgumentParser(
        description='从 pak 源修复被污染的精灵头像，并清理未映射孤儿文件',
    )
    parser.add_argument(
        '--dry-run',
        action='store_true',
        help='预览修复方案（验证 pak 源 + 对比 MD5，不修改任何文件）',
    )
    parser.add_argument(
        '--execute',
        action='store_true',
        help='执行修复：从 pak 源覆盖被污染的本地文件',
    )
    parser.add_argument(
        '--clean-orphans',
        action='store_true',
        help='清理孤儿文件：删除 DELETE_LIST 中的未映射文件',
    )
    args = parser.parse_args()

    # 默认行为：dry-run
    if not args.dry_run and not args.execute and not args.clean_orphans:
        args.dry_run = True

    exit_code = 0

    if args.dry_run:
        exit_code = run_dry_run() or exit_code
        return exit_code

    if args.execute:
        exit_code = run_execute() or exit_code

    if args.clean_orphans:
        exit_code = run_clean_orphans() or exit_code

    return exit_code


if __name__ == '__main__':
    sys.exit(main())
