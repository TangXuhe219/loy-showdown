# -*- coding: utf-8 -*-
"""fix_evo_chain_348.py

修复 pokedex_no 348-440 的进化链数据（family_id + evolves_from_uid + evolution_stage 三项）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
适用场景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

348-440 全部为 Bwiki 补充数据（game_pet_id 为空），因 backfill_fk_v37.py 步骤4
依赖 petbase_id 解析 form_uid，无法回填这些形态的 evolves_from_uid；进而导致
update_bwiki_data.py 并查集（合并条件：同 pokedex_no + evolves_from_uid 相关联）
无法合并同族，每只精灵被分配独立 family_id（family_139~family_231）。

本脚本通过 BinData PET_EVOLUTION_CONF（结构化，覆盖 77/93）+ Bwiki 缓存
bwiki_pets.json（兜底 16 只 + 权威 pet_stage）双数据源重建进化链，修正三项字段。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
修复策略
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. 分组：BinData chain_id 优先（pet_name 匹配），Bwiki first_stage_name 兜底；
   并查集合并跨源重叠（414-417 加灵家族：414/415 由 BinData 覆盖，
   416/417 由 Bwiki 覆盖，first_stage_name 都是'加灵'→合并同族）。
2. evolution_stage：Bwiki pet_stage 为权威（最新版本），BinData 交叉验证；
   416/417 强制覆盖为 3（分支进化，用户确认）。
3. evolves_from_uid：组内按 stage 排序，stage 1→NULL，stage N→同组 stage N-1
   的 form_uid；分支进化（416/417 都指向 415）；variant 保留现有值不覆盖。
4. family_id：按组内 min(pokedex_no) 排序，从 family_139 起连续编号
   （pre-348 占用 family_1~138，不冲突）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 红线字段（pokedex_no / pet_name / form_name）绝对不可修改
- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 导入前调用 backup_db 备份（dry-run 跳过）
- 支持 --dry-run（仅预览不写入）和 --conflicts-only（仅输出 stage 冲突报告）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 1. 仅查看 stage 冲突报告（人工审核 382/383 等）
    python tools/fix_evo_chain_348.py --conflicts-only

    # 2. dry-run 预览全部变更（不写入、不备份）
    python tools/fix_evo_chain_348.py --dry-run

    # 3. 正式执行（自动备份 + 单事务）
    python tools/fix_evo_chain_348.py

    # 4. 独立验证
    python tools/verify_evo_chain.py --offline

依赖：Python 标准库 + backup_db 模块（同目录）
文档：.trae/documents/修复348-440进化链数据.md
"""

import argparse
import json
import logging
import os
import re
import sqlite3
import sys
import time
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Optional

# 复用同目录的备份模块
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from backup_db import backup_db  # noqa: E402


# ══════════════════════════════════════════════════════════════
# 常量配置
# ══════════════════════════════════════════════════════════════

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB = PROJECT_ROOT / 'loy_showdown.sqlite'
DEFAULT_BINDATA = (PROJECT_ROOT / 'temp_references' / 'github_references'
                   / 'pak-public-kit' / 'output' / 'data' / 'BinData')
DEFAULT_BWIKI = (PROJECT_ROOT / 'tools' / 'cache' / 'bwiki'
                 / 'parsed' / 'bwiki_pets.json')

# 修复范围：pokedex_no 348-440（94 个形态：93 default + 1 variant）
POKEDEX_MIN = 348
POKEDEX_MAX = 440

# family_id 起始编号：pre-348 占用 family_1..family_138，从 139 起不冲突
FAMILY_ID_START = 139

# stage 直接映射表（Bwiki pet_stage → 数字）
# 涵盖单字节罗马数字（I/II/III）、Unicode 罗马数字（Ⅰ/Ⅱ/Ⅲ）、纯数字
STAGE_MAP_DIRECT = {
    'I阶': 1, 'II阶': 2, 'III阶': 3, 'IV阶': 4,
    'Ⅰ阶': 1, 'Ⅱ阶': 2, 'Ⅲ阶': 3, 'Ⅳ阶': 4, 'Ⅴ阶': 5, 'Ⅵ阶': 6,
    '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6,
}

# '最终形态'/'最终阶段' 标记：需从组内链位置推导（取组内已知最大 stage + 1，或等于最大）
STAGE_FINAL_MARKERS = {'最终形态', '最终阶段'}

# 已确认的强制 stage 覆盖（用户确认）
# 416 加尔：BinData chain 88 stage=3，分支进化（萌血脉），用户确认
# 417 黑化加尔：分支进化（幽血脉），从 415 加益 进化，stage=3，用户确认
STAGE_FORCE_OVERRIDE = {
    416: 3,
    417: 3,
}

# 红线字段（绝对不可修改）
REDLINE_FIELDS = ('pokedex_no', 'pet_name', 'form_name')

# 零宽空格等不可见字符（BinData pet_name 可能含，如 370 霹雳迪迪）
INVISIBLE_CHARS = '\u200b\u200c\u200d\ufeff\u2060'


# ══════════════════════════════════════════════════════════════
# 数据结构
# ══════════════════════════════════════════════════════════════

@dataclass
class FormRecord:
    """单个形态的完整记录（修复前后状态）。"""
    form_uid: str
    pokedex_no: int
    pet_name: str
    form_name: str            # '' = default, 其他 = variant
    form_type: str            # 'default' / 'variant' / 'leader'
    # 修复前（DB 现状）
    family_id_old: Optional[str]
    evolution_stage_old: Optional[int]
    evolves_from_uid_old: Optional[str]
    # 修复后（推导结果）
    family_id_new: Optional[str] = None
    evolution_stage_new: Optional[int] = None
    evolves_from_uid_new: Optional[str] = None
    # 推导元数据
    group_id: Optional[str] = None          # 分组键（合并前）
    group_root: Optional[str] = None        # 并查集根（合并后）
    stage_source: str = ''                  # 'bwiki'/'bindata'/'db'/'confirmed'/'derived'
    conflict_flag: bool = False             # 是否存在 stage 冲突
    conflict_detail: str = ''               # 冲突描述


@dataclass
class FamilyGroup:
    """一个进化家族分组（并查集合并后的最终组）。"""
    group_root: str                          # 并查集根标识
    members: list = field(default_factory=list)         # default 成员 FormRecord
    variant_members: list = field(default_factory=list) # variant 成员 FormRecord
    family_id_assigned: Optional[str] = None


# ══════════════════════════════════════════════════════════════
# 日志配置（遵循项目规则 19-24：日志即事实，A/B/C/D 四场景）
# ══════════════════════════════════════════════════════════════

LOG_FILE = PROJECT_ROOT / 'tools' / 'fix_evo_chain_348.log'


def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件 fix_evo_chain_348.log。

    级别：INFO（默认）/ DEBUG（-v）
    格式：%(asctime)s [%(levelname)s] %(message)s
    """
    level = logging.DEBUG if verbose else logging.INFO
    fmt = '%(asctime)s [%(levelname)s] %(message)s'
    datefmt = '%H:%M:%S'
    logging.basicConfig(level=level, format=fmt, datefmt=datefmt)
    logger = logging.getLogger('fix_evo_chain_348')

    # 追加文件日志（失败仅警告，不中断）
    try:
        fh = logging.FileHandler(str(LOG_FILE), encoding='utf-8')
        fh.setLevel(level)
        fh.setFormatter(logging.Formatter(fmt, datefmt=datefmt))
        logging.getLogger().addHandler(fh)
    except OSError as e:
        logger.warning(f'无法创建日志文件 {LOG_FILE}: {e}，仅输出到控制台')
    return logger


# ══════════════════════════════════════════════════════════════
# 阶段 A：数据加载
# ══════════════════════════════════════════════════════════════

def normalize_pet_name(name: str) -> str:
    """清洗精灵名称：去除零宽空格 U+200B、BOM 等不可见字符 + 首尾空白。

    BinData 中部分 pet_name 含零宽空格（如 370 霹雳迪迪），会导致与 DB
    的 pet_name 匹配失败，必须清洗。
    """
    if not name:
        return ''
    cleaned = name
    for ch in INVISIBLE_CHARS:
        cleaned = cleaned.replace(ch, '')
    return cleaned.strip()


def clean_first_stage_name(raw: str) -> str:
    """清洗 Bwiki first_stage_name 的脏前缀。

    已知脏模式（来自 bwiki_common.py 的进化链解析）：
    1. '进化链Nxxx' → 'xxx'  （正则：^进化链\\d+）
       示例：'进化链2加灵' → '加灵'（414/415 加灵家族）
    2. '文件:xxx.pngYYY' → 'YYY'  （正则：^文件:.*?\\.png）
       示例：'文件:Head 3759.png苞米仔' → '苞米仔'（425/426）
    """
    if not raw:
        return ''
    s = raw
    s = re.sub(r'^进化链\d+', '', s)
    s = re.sub(r'^文件:.*?\.png', '', s)
    return s.strip()


def load_bindata_evolution_chains(
    bindata_dir: Path, logger: logging.Logger,
) -> dict[str, list[dict]]:
    """加载 PET_EVOLUTION_CONF.json，返回 {chain_id_str: [node, ...]}。

    每个 node 形如 {pet_name, stage, petbase_id, level}，pet_name 已清洗零宽空格。
    节点按 stage 升序排序。跳过 evolution_chain 为空或单节点的链（对分组无贡献）。

    顶层结构：{"RocoDataRows": {chain_id: {...}}} 或直接 {chain_id: {...}}
    """
    conf_path = bindata_dir / 'PET_EVOLUTION_CONF.json'
    if not conf_path.exists():
        logger.error(f'#SYS_ERROR BinData 文件不存在: {conf_path}')
        sys.exit(2)

    try:
        with open(conf_path, encoding='utf-8') as f:
            data = json.load(f)
    except (OSError, json.JSONDecodeError) as e:
        logger.error(f'#SYS_ERROR 读取 PET_EVOLUTION_CONF 失败: {e}')
        sys.exit(2)

    rows = data.get('RocoDataRows', data)
    chains: dict[str, list[dict]] = {}
    for chain_id, chain_data in rows.items():
        if not isinstance(chain_data, dict):
            continue
        chain = chain_data.get('evolution_chain', [])
        if not chain or len(chain) < 2:
            continue  # 单节点链对分组无贡献
        nodes = []
        for node in chain:
            pname = normalize_pet_name(node.get('pet_name', ''))
            if not pname:
                continue
            nodes.append({
                'pet_name': pname,
                'stage': node.get('stage'),
                'petbase_id': node.get('petbase_id'),
                'level': node.get('level'),
            })
        if len(nodes) >= 2:
            nodes.sort(key=lambda n: (n['stage'] or 0))
            chains[str(chain_id)] = nodes

    logger.info(f'阶段A: 加载 BinData 进化链 {len(chains)} 条（≥2 节点）')
    return chains


def load_bwiki_pets(
    bwiki_path: Path, logger: logging.Logger,
) -> dict[int, dict]:
    """加载 bwiki_pets.json，返回 {pokedex_no: entry}（仅 348-440 的 default 形态）。

    返回字段：{pokedex_no, pet_name, first_stage_name_clean, pet_stage_raw, evolve_level}
    first_stage_name 已清洗脏前缀。
    """
    if not bwiki_path.exists():
        logger.error(f'#SYS_ERROR Bwiki 缓存不存在: {bwiki_path}')
        sys.exit(2)

    try:
        with open(bwiki_path, encoding='utf-8') as f:
            data = json.load(f)
    except (OSError, json.JSONDecodeError) as e:
        logger.error(f'#SYS_ERROR 读取 bwiki_pets.json 失败: {e}')
        sys.exit(2)

    bwiki_map: dict[int, dict] = {}
    for item in data:
        key = item.get('key', [])
        if len(key) < 3:
            continue
        pno = key[0]
        if not (POKEDEX_MIN <= pno <= POKEDEX_MAX):
            continue
        # 仅取 default 形态（form_name 为空），variant 不参与分组键
        if key[2]:
            continue
        val = item.get('value', {})
        bwiki_map[pno] = {
            'pokedex_no': pno,
            'pet_name': key[1],
            'first_stage_name_clean': clean_first_stage_name(val.get('first_stage_name', '')),
            'pet_stage_raw': val.get('pet_stage', '') or '',
            'evolve_level': val.get('evolve_level', '') or '',
        }

    logger.info(f'阶段A: 加载 Bwiki 缓存 {len(bwiki_map)} 条（348-440 default）')
    return bwiki_map


def load_db_forms(
    conn: sqlite3.Connection, logger: logging.Logger,
) -> tuple[dict[str, FormRecord], dict[str, list[str]]]:
    """读取 pet_forms 中 pokedex_no IN [348,440] 的全部行（含 variant）。

    返回:
      (form_uid_map, pno_to_uids)
      - form_uid_map: {form_uid: FormRecord}
      - pno_to_uids: {pokedex_no: [form_uid, ...]}（同 pno 多形态处理用）
    """
    cur = conn.cursor()
    cur.execute(
        'SELECT form_uid, pokedex_no, pet_name, form_name, form_type, '
        'family_id, evolution_stage, evolves_from_uid '
        'FROM pet_forms '
        'WHERE pokedex_no BETWEEN ? AND ? '
        'ORDER BY pokedex_no, form_name',
        (POKEDEX_MIN, POKEDEX_MAX),
    )
    form_uid_map: dict[str, FormRecord] = {}
    pno_to_uids: dict[int, list[str]] = defaultdict(list)
    for row in cur.fetchall():
        (form_uid, pno, pet_name, form_name, form_type,
         family_id, evo_stage, evolves_from) = row
        rec = FormRecord(
            form_uid=form_uid,
            pokedex_no=pno,
            pet_name=pet_name,
            form_name=form_name or '',
            form_type=form_type or 'default',
            family_id_old=family_id,
            evolution_stage_old=evo_stage,
            evolves_from_uid_old=evolves_from,
        )
        form_uid_map[form_uid] = rec
        pno_to_uids[pno].append(form_uid)

    logger.info(f'阶段A: 加载 DB 348-440 共 {len(form_uid_map)} 行')
    return form_uid_map, pno_to_uids


# ══════════════════════════════════════════════════════════════
# 阶段 B：分组（并查集）
# ══════════════════════════════════════════════════════════════

class UnionFind:
    """并查集，合并 BinData 重复链与 Bwiki 跨源重叠组。"""

    def __init__(self):
        self.parent: dict[str, str] = {}

    def find(self, x: str) -> str:
        if x not in self.parent:
            self.parent[x] = x
        # 路径压缩
        while self.parent[x] != x:
            self.parent[x] = self.parent[self.parent[x]]
            x = self.parent[x]
        return x

    def union(self, x: str, y: str) -> None:
        rx, ry = self.find(x), self.find(y)
        if rx != ry:
            self.parent[rx] = ry


def build_family_groups(
    db_forms: dict[str, FormRecord],
    bindata_chains: dict[str, list[dict]],
    bwiki_map: dict[int, dict],
    logger: logging.Logger,
) -> tuple[list[FamilyGroup], dict[str, str]]:
    """两阶段分组：BinData chain 优先，Bwiki first_stage_name 兜底，并查集合并。

    返回:
      (groups, uid_to_root)
      - groups: 合并后的 FamilyGroup 列表
      - uid_to_root: {form_uid: group_root}（default + variant 都包含）

    分组策略：
      1. BinData 分组：每个 chain 匹配到的 DB default 形态归入 bindata_<chain_id> 组
         （pet_name 精确匹配；BinData 同名节点如 chain 88 两个'加尔'都归入同组）
      2. Bwiki 兜底：未被 BinData 匹配的 default 形态，按 first_stage_name 归入 bwiki_<fsn>
      3. 并查集合并：对所有 default 形态，按 Bwiki first_stage_name 合并组
         （处理 414-417 跨源：414/415 在 bindata_88，416/417 在 bwiki_加灵，
          first_stage_name 都是'加灵'→合并）
      4. variant 形态归入同 pokedex_no 的 default 所在组
    """
    uf = UnionFind()
    # form_uid → 初始 group_id
    uid_to_initial_group: dict[str, str] = {}

    # 步骤1: BinData chain 分组
    # pet_name → [form_uid]（DB default 形态）
    petname_to_uids: dict[str, list[str]] = defaultdict(list)
    for uid, rec in db_forms.items():
        if rec.form_type == 'default':
            petname_to_uids[rec.pet_name].append(uid)

    bindata_covered: set[str] = set()
    bindata_chain_count = 0
    for chain_id, nodes in bindata_chains.items():
        group_id = f'bindata_{chain_id}'
        matched_any = False
        for node in nodes:
            pname = node['pet_name']
            for uid in petname_to_uids.get(pname, []):
                if uid in bindata_covered:
                    continue
                uid_to_initial_group[uid] = group_id
                bindata_covered.add(uid)
                matched_any = True
        if matched_any:
            bindata_chain_count += 1

    # 步骤2: Bwiki 兜底分组（未被 BinData 覆盖的 default 形态）
    bwiki_group_count = 0
    for uid, rec in db_forms.items():
        if rec.form_type != 'default':
            continue
        if uid in bindata_covered:
            continue
        bwiki_entry = bwiki_map.get(rec.pokedex_no)
        if not bwiki_entry:
            # Bwiki 也无：单独成组（用 form_uid 作 group_id）
            uid_to_initial_group[uid] = f'solo_{uid}'
            continue
        fsn = bwiki_entry['first_stage_name_clean']
        if not fsn:
            uid_to_initial_group[uid] = f'solo_{uid}'
            continue
        group_id = f'bwiki_{fsn}'
        uid_to_initial_group[uid] = group_id
        bwiki_group_count += 1

    logger.info(f'阶段B: BinData 覆盖 {len(bindata_covered)} default，'
                f'Bwiki 兜底 {bwiki_group_count} default')

    # 步骤3: 并查集合并——按 Bwiki first_stage_name
    # 建立 first_stage_name → 某 group_id 映射，同 fsn 的组合并
    fsn_to_group: dict[str, str] = {}
    for uid, rec in db_forms.items():
        if rec.form_type != 'default':
            continue
        bwiki_entry = bwiki_map.get(rec.pokedex_no)
        if not bwiki_entry:
            continue
        fsn = bwiki_entry['first_stage_name_clean']
        if not fsn:
            continue
        initial_group = uid_to_initial_group.get(uid)
        if initial_group is None:
            continue
        uf.find(initial_group)  # 确保节点存在
        if fsn in fsn_to_group:
            uf.union(fsn_to_group[fsn], initial_group)
        else:
            fsn_to_group[fsn] = initial_group

    # 步骤4: variant 形态归入同 pokedex_no 的 default 所在组
    uid_to_root: dict[str, str] = {}
    for uid, rec in db_forms.items():
        if rec.form_type == 'default':
            initial = uid_to_initial_group.get(uid, f'solo_{uid}')
            root = uf.find(initial)
            uid_to_root[uid] = root
            rec.group_root = root
        else:
            # variant: 找同 pokedex_no 的 default 的 root
            default_uid = None
            for other_uid, other_rec in db_forms.items():
                if (other_rec.form_type == 'default'
                        and other_rec.pokedex_no == rec.pokedex_no):
                    default_uid = other_uid
                    break
            if default_uid and default_uid in uid_to_root:
                root = uid_to_root[default_uid]
            else:
                root = f'solo_{uid}'
            uid_to_root[uid] = root
            rec.group_root = root

    # 收集最终组
    groups_map: dict[str, FamilyGroup] = {}
    for uid, rec in db_forms.items():
        root = uid_to_root[uid]
        if root not in groups_map:
            groups_map[root] = FamilyGroup(group_root=root)
        if rec.form_type == 'default':
            groups_map[root].members.append(rec)
        else:
            groups_map[root].variant_members.append(rec)

    groups = list(groups_map.values())
    logger.info(f'阶段B: 分组完成，共 {len(groups)} 个家族')
    return groups, uid_to_root


# ══════════════════════════════════════════════════════════════
# 阶段 B：evolution_stage 推导
# ══════════════════════════════════════════════════════════════

def _map_pet_stage_direct(pet_stage: str) -> Optional[int]:
    """直接映射 pet_stage → stage 数字，无法直接映射返回 None。"""
    if not pet_stage:
        return None
    if pet_stage in STAGE_MAP_DIRECT:
        return STAGE_MAP_DIRECT[pet_stage]
    return None


def derive_final_stage(group: FamilyGroup) -> int:
    """推导 '最终形态'/'最终阶段' 标记的 stage。

    算法：
      1. 收集组内已确定 stage 的成员（排除 bwiki_final 待推导成员）
      2. max_known = max(已确定 stage)
      3. return max_known + 1（'最终'是进化链最高阶，必为已知最大 stage + 1）
      4. 兜底（无已知 stage，如单成员链）：return 组内成员数（至少 1）

    示例：
      - 348-350 钨丝贝贝链：348=1, 349=2, 350='最终形态' → max_known=2 → return 3
      - 354-355 小雪人链：354=1, 355='最终形态' → max_known=1 → return 2
      - 375 学院呱呱：单成员 '最终形态' → 无 known → return 1
    """
    known_stages = [m.evolution_stage_new for m in group.members
                    if m.evolution_stage_new is not None
                    and m.stage_source != 'bwiki_final']
    member_count = len(group.members)
    if known_stages:
        max_known = max(known_stages)
        return max_known + 1
    return member_count if member_count >= 1 else 1


def derive_evolution_stage(
    groups: list[FamilyGroup],
    bwiki_map: dict[int, dict],
    bindata_chains: dict[str, list[dict]],
    logger: logging.Logger,
) -> list[dict]:
    """推导每个形态的 evolution_stage，返回 stage 冲突清单。

    优先级：
      1. STAGE_FORCE_OVERRIDE（416/417 用户确认）→ source='confirmed'
      2. Bwiki pet_stage 直接映射 → source='bwiki'
      3. Bwiki '最终形态'/'最终阶段' → derive_final_stage，source='bwiki_final'
      4. Bwiki pet_stage='' → 从 BinData stage 取，source='bindata'
      5. 都缺失 → 保留 DB 值，source='db'

    冲突检测：DB 当前值 ≠ 推导值 → conflict；BinData 与 Bwiki 不一致 → conflict
    """
    # 建立 pet_name → BinData stage 集合（用于交叉验证）
    petname_to_bindata_stages: dict[str, set] = defaultdict(set)
    for nodes in bindata_chains.values():
        for node in nodes:
            if node['stage'] is not None:
                petname_to_bindata_stages[node['pet_name']].add(node['stage'])

    conflicts: list[dict] = []

    # 第一遍：推导非'最终'标记的 stage
    for group in groups:
        for member in group.members:
            pno = member.pokedex_no
            bwiki_entry = bwiki_map.get(pno)
            pet_stage = bwiki_entry['pet_stage_raw'] if bwiki_entry else ''
            bindata_stages = petname_to_bindata_stages.get(member.pet_name, set())

            # 优先级1: 强制覆盖
            if pno in STAGE_FORCE_OVERRIDE:
                resolved = STAGE_FORCE_OVERRIDE[pno]
                source = 'confirmed'
            else:
                # 优先级2: Bwiki 直接映射
                direct = _map_pet_stage_direct(pet_stage)
                if direct is not None:
                    resolved = direct
                    source = 'bwiki'
                elif pet_stage in STAGE_FINAL_MARKERS:
                    # 优先级3: '最终'标记，暂存，第二遍推导
                    resolved = None
                    source = 'bwiki_final'
                elif not pet_stage:
                    # 优先级4: Bwiki 空，取 BinData
                    if bindata_stages:
                        resolved = min(bindata_stages)  # 同名多节点取最小
                        source = 'bindata'
                    else:
                        resolved = member.evolution_stage_old
                        source = 'db'
                else:
                    # 未知 pet_stage 格式
                    logger.warning(f'  未知 pet_stage={pet_stage!r} (pno={pno} {member.pet_name})')
                    resolved = member.evolution_stage_old
                    source = 'db'

            member.evolution_stage_new = resolved
            member.stage_source = source

            # 冲突检测
            conflict = False
            detail_parts = []
            if member.evolution_stage_old is not None and resolved is not None:
                if member.evolution_stage_old != resolved:
                    conflict = True
                    detail_parts.append(
                        f'DB={member.evolution_stage_old}→{resolved}')
            if bindata_stages and resolved is not None:
                if resolved not in bindata_stages:
                    conflict = True
                    detail_parts.append(
                        f'BinData={sorted(bindata_stages)}')
            if conflict:
                member.conflict_flag = True
                member.conflict_detail = '; '.join(detail_parts) + f'; src={source}'
                conflicts.append({
                    'pokedex_no': pno,
                    'pet_name': member.pet_name,
                    'db_stage': member.evolution_stage_old,
                    'resolved': resolved,
                    'bwiki_stage_raw': pet_stage,
                    'bindata_stages': sorted(bindata_stages) if bindata_stages else None,
                    'source': source,
                    'detail': member.conflict_detail,
                })

    # 第二遍：推导 '最终'标记的 stage（需组内已知 stage）
    for group in groups:
        for member in group.members:
            if member.stage_source == 'bwiki_final':
                final_stage = derive_final_stage(group)
                member.evolution_stage_new = final_stage
                member.stage_source = 'bwiki_final'
                if member.evolution_stage_old is not None and member.evolution_stage_old != final_stage:
                    member.conflict_flag = True
                    conflicts.append({
                        'pokedex_no': member.pokedex_no,
                        'pet_name': member.pet_name,
                        'db_stage': member.evolution_stage_old,
                        'resolved': final_stage,
                        'bwiki_stage_raw': bwiki_map.get(member.pokedex_no, {}).get('pet_stage_raw', ''),
                        'bindata_stages': None,
                        'source': 'bwiki_final',
                        'detail': f'最终形态→{final_stage}',
                    })

    # variant 形态：stage 继承同 pokedex_no 的 default（保持 DB 值，不单独推导）
    for group in groups:
        for variant in group.variant_members:
            variant.evolution_stage_new = variant.evolution_stage_old
            variant.stage_source = 'db_variant'

    logger.info(f'阶段B: stage 推导完成，冲突 {len(conflicts)} 项')
    return conflicts


# ══════════════════════════════════════════════════════════════
# 阶段 B：evolves_from_uid 推导
# ══════════════════════════════════════════════════════════════

def derive_evolves_from_uid(
    groups: list[FamilyGroup],
    logger: logging.Logger,
) -> int:
    """推导每个形态的 evolves_from_uid。返回待回填行数。

    算法（每组独立处理）：
      1. 组内 default 成员按 (evolution_stage_new, pokedex_no) 升序排序
      2. stage=1 的成员：evolves_from_uid = NULL
      3. stage=N (N>=2)：在组内找 stage=N-1 的 default 成员
         - 1 个：evolves_from = 该成员 form_uid
         - 多个：优先 form_name 匹配，其次 pokedex_no 最小
         - 0 个：保持 NULL，记 WARN（链断裂）
      4. 分支进化（同 stage 多成员指向同一 N-1 父节点）：自然支持
         （416 和 417 都查 stage=2 的 415，都得到 415 的 form_uid）
      5. variant 成员：PRESERVE 现有 evolves_from_uid_old，不覆盖
    """
    backfill_count = 0
    warn_count = 0

    for group in groups:
        # default 成员按 stage, pno 排序
        members_sorted = sorted(
            group.members,
            key=lambda m: (m.evolution_stage_new or 0, m.pokedex_no),
        )
        # stage → [form_uid] 索引（仅 default）
        stage_to_uids: dict[int, list[str]] = defaultdict(list)
        for m in members_sorted:
            if m.evolution_stage_new is not None:
                stage_to_uids[m.evolution_stage_new].append(m.form_uid)

        for member in members_sorted:
            stage = member.evolution_stage_new
            if stage is None or stage <= 1:
                member.evolves_from_uid_new = None
                continue
            # 找 stage-1 的 default 成员
            prev_uids = stage_to_uids.get(stage - 1, [])
            if not prev_uids:
                # 链断裂：保持 NULL
                member.evolves_from_uid_new = None
                warn_count += 1
                logger.warning(
                    f'  链断裂: pno={member.pokedex_no} {member.pet_name} '
                    f'stage={stage} 无 stage={stage - 1} 父节点'
                )
                continue
            if len(prev_uids) == 1:
                member.evolves_from_uid_new = prev_uids[0]
            else:
                # 多候选：优先 form_name 匹配，其次 pno 最小
                chosen = None
                if member.form_name:
                    for uid in prev_uids:
                        # 需要从 db_forms 查 form_name，这里用 group.members 反查
                        for m2 in members_sorted:
                            if m2.form_uid == uid and m2.form_name == member.form_name:
                                chosen = uid
                                break
                        if chosen:
                            break
                if not chosen:
                    chosen = prev_uids[0]  # pno 最小（已排序）
                member.evolves_from_uid_new = chosen
            backfill_count += 1

        # variant 成员：PRESERVE 现有值
        for variant in group.variant_members:
            variant.evolves_from_uid_new = variant.evolves_from_uid_old

    logger.info(f'阶段B: evolves_from_uid 推导完成，回填 {backfill_count} 行，'
                f'链断裂警告 {warn_count}')
    return backfill_count


# ══════════════════════════════════════════════════════════════
# 阶段 C：family_id 分配
# ══════════════════════════════════════════════════════════════

def assign_family_ids(
    groups: list[FamilyGroup],
    db_forms: dict[str, FormRecord],
    conn: sqlite3.Connection,
    logger: logging.Logger,
) -> None:
    """为每个组分配 family_id（family_N 格式，从 FAMILY_ID_START 起连续编号）。

    排序：按组内 min(pokedex_no) 升序，保证编号稳定可预测。
    同组所有成员（含 variant）共享同一 family_id。
    """
    # 查询 pre-348 已占用的 family_id 集合（命名空间安全验证）
    cur = conn.cursor()
    cur.execute(
        'SELECT DISTINCT family_id FROM pet_forms '
        'WHERE pokedex_no < ? AND family_id IS NOT NULL',
        (POKEDEX_MIN,),
    )
    pre_families = {row[0] for row in cur.fetchall()}

    # 按组内 min(pokedex_no) 排序
    def group_min_pno(g: FamilyGroup) -> int:
        all_pnos = [m.pokedex_no for m in g.members + g.variant_members]
        return min(all_pnos) if all_pnos else 9999

    groups_sorted = sorted(groups, key=group_min_pno)

    assigned_set: set[str] = set()
    next_id = FAMILY_ID_START
    for group in groups_sorted:
        # 跳过已被 pre-348 占用的编号
        while f'family_{next_id}' in pre_families or f'family_{next_id}' in assigned_set:
            next_id += 1
        family_id = f'family_{next_id}'
        group.family_id_assigned = family_id
        assigned_set.add(family_id)
        # 赋值给所有成员
        for member in group.members + group.variant_members:
            member.family_id_new = family_id
        next_id += 1

    logger.info(f'阶段C: family_id 分配完成，{len(groups_sorted)} 个家族 '
                f'(family_{FAMILY_ID_START}..family_{next_id - 1})')

    # 命名空间安全断言
    overlap = assigned_set & pre_families
    if overlap:
        logger.error(f'#SYS_ERROR family_id 命名空间冲突: {overlap}')
        sys.exit(2)


# ══════════════════════════════════════════════════════════════
# 阶段 C：报告输出
# ══════════════════════════════════════════════════════════════

def print_conflict_report(conflicts: list[dict], logger: logging.Logger) -> None:
    """输出 stage 冲突三方对比报告（dry-run 必输出，正式执行也输出）。"""
    if not conflicts:
        logger.info('  ✅ 无 stage 冲突')
        return
    logger.info('  stage 冲突清单（DB / Bwiki / BinData 三方对比）：')
    logger.info(f'  {"pno":>4} | {"pet_name":<10} | {"DB":>4} | {"决议":>4} | '
                f'{"Bwiki_raw":<10} | {"BinData":<10} | {"source":<12} | 说明')
    logger.info('  ' + '-' * 90)
    for c in sorted(conflicts, key=lambda x: x['pokedex_no']):
        bwiki_raw = c.get('bwiki_stage_raw') or '-'
        bindata = ','.join(str(s) for s in c['bindata_stages']) if c['bindata_stages'] else '-'
        logger.info(
            f'  {c["pokedex_no"]:>4} | {c["pet_name"]:<10} | {str(c["db_stage"]):>4} | '
            f'{str(c["resolved"]):>4} | {bwiki_raw:<10} | {bindata:<10} | '
            f'{c["source"]:<12} | {c["detail"]}'
        )


def print_change_summary(
    db_forms: dict[str, FormRecord], logger: logging.Logger,
) -> dict[str, int]:
    """输出变更摘要，返回统计字典。"""
    fam_changes = sum(1 for r in db_forms.values()
                      if r.family_id_new != r.family_id_old)
    evo_changes = sum(1 for r in db_forms.values()
                      if r.evolves_from_uid_new != r.evolves_from_uid_old)
    stage_changes = sum(1 for r in db_forms.values()
                        if r.evolution_stage_new != r.evolution_stage_old)
    total = len(db_forms)

    logger.info(f'  变更摘要（共 {total} 行）：')
    logger.info(f'    family_id        变更: {fam_changes} 行')
    logger.info(f'    evolves_from_uid 变更: {evo_changes} 行')
    logger.info(f'    evolution_stage  变更: {stage_changes} 行')
    return {
        'family_id': fam_changes,
        'evolves_from_uid': evo_changes,
        'evolution_stage': stage_changes,
        'total': total,
    }


def print_before_after_report(
    db_forms: dict[str, FormRecord], logger: logging.Logger,
) -> None:
    """输出修复前后对比表（仅变更行）。"""
    logger.info('  变更明细（仅显示有变更的行）：')
    logger.info(f'  {"pno":>4} | {"name":<10} | {"field":<18} | {"old":<14} | {"new":<14}')
    logger.info('  ' + '-' * 70)
    changed = []
    for r in db_forms.values():
        if r.family_id_new != r.family_id_old:
            changed.append((r, 'family_id', r.family_id_old, r.family_id_new))
        if r.evolves_from_uid_new != r.evolves_from_uid_old:
            changed.append((r, 'evolves_from_uid',
                            r.evolves_from_uid_old, r.evolves_from_uid_new))
        if r.evolution_stage_new != r.evolution_stage_old:
            changed.append((r, 'evolution_stage',
                            r.evolution_stage_old, r.evolution_stage_new))
    # 按 pno, field 排序
    changed.sort(key=lambda x: (x[0].pokedex_no, x[1]))
    for r, field, old, new in changed[:80]:  # 限制输出前 80 行
        old_str = str(old)[:13] if old is not None else 'NULL'
        new_str = str(new)[:13] if new is not None else 'NULL'
        logger.info(f'  {r.pokedex_no:>4} | {r.pet_name:<10} | {field:<18} | '
                    f'{old_str:<14} | {new_str:<14}')
    if len(changed) > 80:
        logger.info(f'  ... 共 {len(changed)} 项变更，仅显示前 80 项')


# ══════════════════════════════════════════════════════════════
# 阶段 C：变更应用（单事务）
# ══════════════════════════════════════════════════════════════

UPDATE_SQL = '''
UPDATE pet_forms
SET family_id = ?,
    evolves_from_uid = ?,
    evolution_stage = ?
WHERE form_uid = ?
'''


def apply_changes(
    conn: sqlite3.Connection,
    db_forms: dict[str, FormRecord],
    logger: logging.Logger,
) -> int:
    """单事务应用全部变更。返回实际 UPDATE 行数。

    流程：
      1. BEGIN
      2. 逐条执行 UPDATE（仅当三列中任一新值≠旧值时）
      3. COMMIT
      4. 异常 → ROLLBACK + #ROLLBACK 日志 + sys.exit(1)

    日志（A/B/C/D 四场景）：
      A类 #MAIN_SUCCESS：事务提交成功
      C类 #ROLLBACK：事务失败回滚
      D类 #SYS_ERROR：数据库异常
    """
    cur = conn.cursor()
    updated = 0
    try:
        cur.execute('BEGIN')
        for uid, rec in db_forms.items():
            # 仅当有变更时才 UPDATE
            if (rec.family_id_new == rec.family_id_old
                    and rec.evolves_from_uid_new == rec.evolves_from_uid_old
                    and rec.evolution_stage_new == rec.evolution_stage_old):
                continue
            cur.execute(
                UPDATE_SQL,
                (rec.family_id_new, rec.evolves_from_uid_new,
                 rec.evolution_stage_new, uid),
            )
            if cur.rowcount > 0:
                updated += 1
        conn.commit()
        logger.info(f'#MAIN_SUCCESS 事务已提交（COMMIT），更新 {updated} 行')
    except sqlite3.Error as e:
        conn.rollback()
        logger.error(f'#ROLLBACK 事务失败，已回滚: {e}')
        sys.exit(1)
    except Exception as e:
        conn.rollback()
        logger.error(f'#SYS_ERROR 数据库执行异常: {e}')
        sys.exit(1)
    return updated


# ══════════════════════════════════════════════════════════════
# 阶段 D：验证
# ══════════════════════════════════════════════════════════════

def verify_post_fix(
    conn: sqlite3.Connection,
    db_forms: dict[str, FormRecord],
    logger: logging.Logger,
) -> dict:
    """修复后验证，复用 verify_evo_chain.verify_family_chain 逻辑。

    检查项：
      1. stage 1 的 evolves_from_uid 必须为 NULL
      2. stage N 的 evolves_from_uid 指向的形态 stage 必须为 N-1
      3. evolves_from_uid 指向的 form_uid 必须存在于同 family
      4. 跨 family 引用检测
      5. 红线字段未变（pokedex_no/pet_name/form_name）
    """
    errors: list[str] = []
    warnings: list[str] = []

    # 重新从 DB 读取修复后状态
    cur = conn.cursor()
    cur.execute(
        'SELECT form_uid, pokedex_no, pet_name, form_name, family_id, '
        'evolution_stage, evolves_from_uid '
        'FROM pet_forms WHERE pokedex_no BETWEEN ? AND ?',
        (POKEDEX_MIN, POKEDEX_MAX),
    )
    after_rows = {row[0]: row for row in cur.fetchall()}

    uid_to_family = {uid: row[4] for uid, row in after_rows.items()}
    uid_to_stage = {uid: row[5] for uid, row in after_rows.items()}

    # 检查1: stage 1 的 evolves_from_uid 必须为 NULL
    for uid, row in after_rows.items():
        # row 结构：(form_uid, pokedex_no, pet_name, form_name, family_id,
        #           evolution_stage, evolves_from_uid) 共 7 列
        _fuid, pno, name, fname, family, stage, evo_from = row
        if stage == 1 and evo_from is not None:
            errors.append(f'pno={pno} {name}: stage=1 但 evolves_from_uid={evo_from}（应为 NULL）')

    # 检查2+3: evolves_from_uid 指向的形态 stage 必须为 N-1 且同 family
    for uid, row in after_rows.items():
        _fuid, pno, name, fname, family, stage, evo_from = row
        if evo_from is None:
            continue
        if evo_from not in after_rows:
            errors.append(f'pno={pno} {name}: evolves_from_uid={evo_from} 不存在于 348-440 范围')
            continue
        target = after_rows[evo_from]
        target_stage = target[5]
        target_family = target[4]
        if target_stage is None or stage is None:
            continue
        if target_stage != stage - 1:
            errors.append(
                f'pno={pno} {name}(stage={stage}) 的 evolves_from 指向 '
                f'stage={target_stage}（应为 {stage - 1}）')
        if target_family != family:
            errors.append(
                f'pno={pno} {name}(family={family}) 跨 family 引用 '
                f'{evo_from}(family={target_family})')

    # 检查4: 红线字段未变（对比 db_forms 修复前值）
    for uid, rec in db_forms.items():
        if uid not in after_rows:
            errors.append(f'form_uid={uid} 修复后不存在于 DB')
            continue
        after = after_rows[uid]
        if after[1] != rec.pokedex_no:
            errors.append(f'红线违规: form_uid={uid} pokedex_no {rec.pokedex_no}→{after[1]}')
        if after[2] != rec.pet_name:
            errors.append(f'红线违规: form_uid={uid} pet_name {rec.pet_name}→{after[2]}')
        if (after[3] or '') != rec.form_name:
            errors.append(f'红线违规: form_uid={uid} form_name {rec.form_name}→{after[3]}')

    # 检查5: 361 variant 的 evolves_from_uid 未被覆盖
    for uid, rec in db_forms.items():
        if rec.form_type != 'default' and rec.evolves_from_uid_old is not None:
            after = after_rows.get(uid)
            if after and after[6] != rec.evolves_from_uid_old:
                errors.append(
                    f'variant 覆盖违规: pno={rec.pokedex_no} {rec.pet_name} '
                    f'evolves_from_uid {rec.evolves_from_uid_old}→{after[6]}')

    result = {
        'passed': len(errors) == 0,
        'errors': errors,
        'warnings': warnings,
    }
    if errors:
        logger.error(f'  ❌ 验证失败: {len(errors)} 个错误')
        for e in errors[:30]:
            logger.error(f'    {e}')
    else:
        logger.info(f'  ✅ 验证通过: 0 错误, {len(warnings)} 警告')
    return result


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def run(
    db_path: Path,
    bindata_dir: Path,
    bwiki_path: Path,
    dry_run: bool,
    skip_backup: bool,
    conflicts_only: bool,
    logger: logging.Logger,
) -> dict:
    """主流程：加载 → 分组 → 推导 → 报告 → （备份）→ 写入 → 验证。"""
    start_time = time.time()
    logger.info('=' * 70)
    logger.info(f'进化链修复任务启动 {datetime.now().isoformat(timespec="seconds")}')
    logger.info(f'  数据库: {db_path}')
    logger.info(f'  BinData: {bindata_dir}')
    logger.info(f'  Bwiki: {bwiki_path}')
    logger.info(f'  范围: pokedex_no {POKEDEX_MIN}-{POKEDEX_MAX}')
    logger.info(f'  dry_run={dry_run}, skip_backup={skip_backup}, '
                f'conflicts_only={conflicts_only}')
    logger.info('=' * 70)

    # ── 阶段 A：数据加载 ──
    bindata_chains = load_bindata_evolution_chains(bindata_dir, logger)
    bwiki_map = load_bwiki_pets(bwiki_path, logger)

    conn = sqlite3.connect(str(db_path), timeout=30)
    db_forms, pno_to_uids = load_db_forms(conn, logger)

    if not db_forms:
        logger.warning('#BIZ_EXCEPTION 348-440 范围无数据，终止')
        conn.close()
        return {'passed': False, 'reason': 'no_data'}

    # ── 阶段 B：分组 + 推导 ──
    groups, uid_to_root = build_family_groups(
        db_forms, bindata_chains, bwiki_map, logger)

    conflicts = derive_evolution_stage(
        groups, bwiki_map, bindata_chains, logger)

    derive_evolves_from_uid(groups, logger)

    # ── 阶段 C：family_id 分配 ──
    assign_family_ids(groups, db_forms, conn, logger)

    # ── 输出冲突报告 ──
    logger.info('-' * 70)
    logger.info('stage 冲突报告：')
    print_conflict_report(conflicts, logger)

    # conflicts-only 模式：输出冲突后退出
    if conflicts_only:
        logger.info('\n[--conflicts-only] 仅输出冲突报告，退出')
        conn.close()
        return {'passed': True, 'conflicts': len(conflicts)}

    # ── 输出变更摘要 + 明细 ──
    logger.info('-' * 70)
    logger.info('变更摘要：')
    stats = print_change_summary(db_forms, logger)
    logger.info('-' * 70)
    print_before_after_report(db_forms, logger)

    # dry-run 模式：不写入、不备份
    if dry_run:
        logger.info('\n[dry-run] 预览完成，不写入 DB，不备份')
        conn.close()
        elapsed = time.time() - start_time
        logger.info(f'总耗时: {elapsed:.1f}s')
        return {'passed': True, 'stats': stats, 'dry_run': True}

    # ── 备份 ──
    if not skip_backup:
        logger.info('-' * 70)
        logger.info('备份数据库...')
        backup_path = backup_db(str(db_path), logger, max_keep=5)
        if backup_path is None:
            logger.error('#SYS_ERROR 备份失败，为安全起见终止执行。'
                         '可使用 --skip-backup 跳过（不建议）')
            conn.close()
            sys.exit(1)
    else:
        logger.warning('已跳过备份（--skip-backup）')

    # ── 单事务写入 ──
    logger.info('-' * 70)
    logger.info('应用变更（单事务）...')
    updated = apply_changes(conn, db_forms, logger)

    # ── 阶段 D：验证 ──
    logger.info('-' * 70)
    logger.info('修复后验证：')
    verify_result = verify_post_fix(conn, db_forms, logger)

    conn.close()

    elapsed = time.time() - start_time
    logger.info('=' * 70)
    logger.info(f'任务完成: 更新 {updated} 行，耗时 {elapsed:.1f}s')
    logger.info('=' * 70)

    return {
        'passed': verify_result['passed'],
        'stats': stats,
        'updated': updated,
        'elapsed': elapsed,
    }


def main():
    parser = argparse.ArgumentParser(
        description='修复 pokedex_no 348-440 的进化链数据'
                    '（family_id + evolves_from_uid + evolution_stage）',
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument('--dry-run', action='store_true',
                        help='预览模式：仅输出冲突报告与变更摘要，不写入 DB，不备份')
    parser.add_argument('--db', default=str(DEFAULT_DB),
                        help=f'SQLite 数据库路径（默认: {DEFAULT_DB}）')
    parser.add_argument('--bindata', default=str(DEFAULT_BINDATA),
                        help=f'BinData 目录（默认: {DEFAULT_BINDATA}）')
    parser.add_argument('--bwiki', default=str(DEFAULT_BWIKI),
                        help=f'bwiki_pets.json 路径（默认: {DEFAULT_BWIKI}）')
    parser.add_argument('--skip-backup', action='store_true',
                        help='跳过自动备份（危险，不建议）')
    parser.add_argument('--conflicts-only', action='store_true',
                        help='仅输出 stage 冲突报告后退出（用于人工审核）')
    parser.add_argument('-v', '--verbose', action='store_true',
                        help='DEBUG 级别日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)

    try:
        result = run(
            db_path=Path(args.db),
            bindata_dir=Path(args.bindata),
            bwiki_path=Path(args.bwiki),
            dry_run=args.dry_run,
            skip_backup=args.skip_backup,
            conflicts_only=args.conflicts_only,
            logger=logger,
        )
    except KeyboardInterrupt:
        logger.warning('用户中断')
        sys.exit(130)
    except SystemExit:
        raise
    except Exception as e:
        logger.error(f'#SYS_ERROR 未预期异常: {e}', exc_info=True)
        sys.exit(1)

    # 退出码：0=成功，1=验证失败，2=系统异常
    if result.get('passed'):
        sys.exit(0)
    else:
        sys.exit(1)


if __name__ == '__main__':
    main()
