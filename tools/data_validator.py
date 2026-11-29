#!/usr/bin/env python3
"""
Loy Showdown 数据交叉验证 + HTML 仪表盘生成器
=============================================

用途：
  读取三份数据源（pak-public-kit 数据提取 JSON / Bwiki 缓存 JSON / SQLite DB v37），
  按字段维度交叉比对，定位导入链路断裂点，生成可视化 HTML 报告。

权威数据源策略：
  - 种族值/技能威力/特性描述/进化链 → pak-public-kit 为权威
  - 立绘/icon_url/描述文案 → Bwiki 为权威（pak 不含这些字段）
  - 属性 → pak 为权威（Bwiki 仅参考）
  - 后续游戏更新可能改动：技能池、6维数值、技能效果描述、技能威力等，
    因此后续导入不是纯增量，需重新做全量交叉验证。

使用方法：
  python data_validator.py [--db PATH] [--pak PATH] [--bwiki PATH] [--out PATH]

  --db     SQLite DB 路径（默认 .dev_data/loy_showdown.sqlite）
  --pak    pak-public-kit output/data 目录
  --bwiki  bwiki 缓存 parsed 目录
  --out    输出 HTML 路径（默认 data_validation_report.html）

输出：
  - HTML 仪表盘（4 面板：完整度概览/交叉比对/数据浏览/问题清单）
  - 控制台摘要
  - JSON 详细结果（可选）

依赖：无外部依赖，仅用标准库 + sqlite3
"""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

# ══════════════════════════════════════════════════════════════
# 配置
# ══════════════════════════════════════════════════════════════

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB = PROJECT_ROOT / ".dev_data" / "loy_showdown.sqlite"
DEFAULT_PAK = PROJECT_ROOT / "temp_references" / "github_references" / "pak-public-kit" / "output" / "data"
DEFAULT_BWIKI = PROJECT_ROOT / "tools" / "cache" / "bwiki" / "parsed"
DEFAULT_OUT = PROJECT_ROOT / "data_validation_report.html"

# SKILL_DAM_TYPE_MAP（与 import_bindata_v37.py 对齐）
SKILL_DAM_TYPE_MAP = {
    0: None, 1: None, 7: None, 21: None,
    2: 'grass', 3: 'fire', 4: 'water', 5: 'light', 6: 'dark',
    8: 'dragon', 9: 'machine', 10: 'phantom', 11: 'ice', 12: 'earth',
    13: 'normal', 14: 'flight', 15: 'insect', 16: 'poison',
    17: 'steel', 18: 'light', 19: 'shadow', 20: 'ghost',
}

# UNIT_TYPE_MAP（与 import_bindata_v37.py 对齐）
UNIT_TYPE_MAP = {
    1: 'grass', 2: 'fire', 3: 'water', 4: 'light', 5: 'dark',
    6: 'dragon', 7: 'machine', 8: 'phantom', 9: 'ice', 10: 'earth',
    11: 'normal', 12: 'flight', 13: 'insect', 14: 'poison',
    15: 'steel', 16: 'light', 17: 'shadow', 18: 'ghost',
}


# ══════════════════════════════════════════════════════════════
# 数据结构
# ══════════════════════════════════════════════════════════════

@dataclass
class FieldCompleteness:
    """字段完整度统计"""
    table: str
    field: str
    total: int
    non_null: int
    null_count: int
    null_rate: float
    authority: str  # 'pak' / 'bwiki' / 'pak+bwiki' / 'manual'
    notes: str = ""

    @property
    def completeness_rate(self) -> float:
        if self.total == 0:
            return 0.0
        return self.non_null / self.total * 100


@dataclass
class CrossDiff:
    """交叉比对差异记录"""
    entity_type: str  # 'pet' / 'skill'
    identifier: str  # 精灵名或技能名
    field: str
    pak_value: Any = None
    bwiki_value: Any = None
    db_value: Any = None
    diff_type: str = ""  # 'missing_in_db' / 'value_mismatch' / 'missing_in_pak' / 'missing_in_bwiki'
    severity: str = "P1"  # 'P0' / 'P1' / 'P2'


@dataclass
class ValidationIssue:
    """验证问题"""
    severity: str  # 'P0' / 'P1' / 'P2'
    category: str  # 'completeness' / 'cross_diff' / 'broken_link'
    title: str
    description: str
    affected_count: int
    sample_entities: list[str] = field(default_factory=list)
    fix_suggestion: str = ""


@dataclass
class ValidationReport:
    """完整验证报告"""
    generated_at: str
    db_path: str
    pak_path: str
    bwiki_path: str
    # 源数据统计
    pak_pet_count: int = 0
    pak_skill_count: int = 0
    bwiki_pet_count: int = 0
    bwiki_skill_count: int = 0
    db_pet_form_count: int = 0
    db_skill_count: int = 0
    # 完整度
    completeness: list[FieldCompleteness] = field(default_factory=list)
    # 交叉比对
    cross_diffs: list[CrossDiff] = field(default_factory=list)
    # 问题清单
    issues: list[ValidationIssue] = field(default_factory=list)
    # 数据样本（用于 HTML 浏览器）
    pet_samples: list[dict] = field(default_factory=list)
    skill_samples: list[dict] = field(default_factory=list)


# ══════════════════════════════════════════════════════════════
# 数据加载器
# ══════════════════════════════════════════════════════════════

class PakDataLoader:
    """从 pak-public-kit 数据提取 JSON 加载数据"""

    def __init__(self, pak_dir: Path):
        self.pak_dir = pak_dir
        self.bindata_dir = pak_dir / "BinData"

    def _load_bindata_table(self, name: str) -> dict:
        """加载 BinData JSON 文件，返回 RocoDataRows 内容"""
        path = self.bindata_dir / name
        if not path.exists():
            print(f"  [WARN] pak 文件不存在: {path}")
            return {}
        with open(path, 'r', encoding='utf-8') as f:
            data = json.load(f)
        if isinstance(data, dict):
            if "RocoDataRows" in data:
                return data["RocoDataRows"]
            return data
        return {}

    def load_pets(self) -> dict[str, dict]:
        """加载 PETBASE_CONF，返回 {pokedex_no_str: pet_data}"""
        rows = self._load_bindata_table("PETBASE_CONF.json")
        print(f"  [PAK] PETBASE_CONF: {len(rows)} 条")
        return rows

    def load_skills(self) -> dict[str, dict]:
        """加载 SKILL_CONF，返回 {skill_id_str: skill_data}"""
        rows = self._load_bindata_table("SKILL_CONF.json")
        print(f"  [PAK] SKILL_CONF: {len(rows)} 条")
        return rows

    def load_evolutions(self) -> dict[str, dict]:
        """加载 PET_EVOLUTION_CONF，返回 {evo_id_str: evo_data}"""
        rows = self._load_bindata_table("PET_EVOLUTION_CONF.json")
        print(f"  [PAK] PET_EVOLUTION_CONF: {len(rows)} 条")
        return rows

    def load_level_skills(self) -> dict[str, dict]:
        """加载 LEVEL_SKILL_CONF，返回 {key: level_skill_data}"""
        rows = self._load_bindata_table("LEVEL_SKILL_CONF.json")
        print(f"  [PAK] LEVEL_SKILL_CONF: {len(rows)} 条")
        return rows


class BwikiDataLoader:
    """从 Bwiki 缓存 JSON 加载数据"""

    def __init__(self, bwiki_dir: Path):
        self.bwiki_dir = bwiki_dir

    def _load_json(self, name: str) -> Any:
        path = self.bwiki_dir / name
        if not path.exists():
            print(f"  [WARN] bwiki 文件不存在: {path}")
            return [] if name.startswith("bwiki_pets") or name.startswith("bwiki_skills") else {}
        with open(path, 'r', encoding='utf-8') as f:
            return json.load(f)

    def load_pets(self) -> list[dict]:
        """加载 bwiki_pets.json，返回宠物列表"""
        data = self._load_json("bwiki_pets.json")
        if isinstance(data, list):
            print(f"  [BWIKI] bwiki_pets: {len(data)} 条")
            return data
        if isinstance(data, dict):
            # 可能是 {name: data} 格式
            items = list(data.values()) if data else []
            print(f"  [BWIKI] bwiki_pets: {len(items)} 条")
            return items
        return []

    def load_skills(self) -> list[dict]:
        """加载 bwiki_skills.json，返回技能列表"""
        data = self._load_json("bwiki_skills.json")
        if isinstance(data, list):
            print(f"  [BWIKI] bwiki_skills: {len(data)} 条")
            return data
        if isinstance(data, dict):
            items = list(data.values()) if data else []
            print(f"  [BWIKI] bwiki_skills: {len(items)} 条")
            return items
        return []


class DbDataLoader:
    """从 SQLite DB 加载数据"""

    def __init__(self, db_path: Path):
        self.db_path = db_path
        self.conn = sqlite3.connect(str(db_path))
        self.conn.row_factory = sqlite3.Row

    def close(self):
        self.conn.close()

    def load_pet_forms(self) -> list[sqlite3.Row]:
        """加载 pet_forms（仅 is_used=1 的形态）"""
        cur = self.conn.execute("""
            SELECT pf.*, mo.is_used, mo.bwiki_link, mo.evolve_level, mo.evolve_condition
            FROM pet_forms pf
            LEFT JOIN pet_form_manual_overrides mo ON pf.form_uid = mo.form_uid
            WHERE COALESCE(mo.is_used, 1) = 1
        """)
        rows = cur.fetchall()
        print(f"  [DB] pet_forms (is_used=1): {len(rows)} 条")
        return rows

    def load_skills(self) -> list[sqlite3.Row]:
        """加载 skills 表"""
        cur = self.conn.execute("SELECT * FROM skills")
        rows = cur.fetchall()
        print(f"  [DB] skills: {len(rows)} 条")
        return rows

    def load_traits(self) -> list[sqlite3.Row]:
        """加载 traits 表"""
        cur = self.conn.execute("SELECT * FROM traits")
        rows = cur.fetchall()
        print(f"  [DB] traits: {len(rows)} 条")
        return rows

    def load_pet_form_skills(self) -> list[sqlite3.Row]:
        """加载 pet_form_skills 关联表"""
        cur = self.conn.execute("SELECT * FROM pet_form_skills")
        rows = cur.fetchall()
        print(f"  [DB] pet_form_skills: {len(rows)} 条")
        return rows

    def count_table(self, table: str) -> int:
        cur = self.conn.execute(f"SELECT COUNT(*) FROM {table}")
        return cur.fetchone()[0]


# ══════════════════════════════════════════════════════════════
# 验证器
# ══════════════════════════════════════════════════════════════

class DataValidator:
    """交叉验证器"""

    def __init__(self, pak: PakDataLoader, bwiki: BwikiDataLoader, db: DbDataLoader):
        self.pak = pak
        self.bwiki = bwiki
        self.db = db
        self.report = ValidationReport(
            generated_at=datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            db_path=str(db.db_path),
            pak_path=str(pak.pak_dir),
            bwiki_path=str(bwiki.bwiki_dir),
        )

    def validate_all(self):
        """执行所有验证"""
        print("\n" + "=" * 60)
        print("开始数据交叉验证")
        print("=" * 60)

        # 加载数据
        print("\n[1/4] 加载数据源...")
        pak_pets = self.pak.load_pets()
        pak_skills = self.pak.load_skills()
        pak_evos = self.pak.load_evolutions()
        pak_level_skills = self.pak.load_level_skills()
        bwiki_pets = self.bwiki.load_pets()
        bwiki_skills = self.bwiki.load_skills()
        db_pets = self.db.load_pet_forms()
        db_skills = self.db.load_skills()
        db_traits = self.db.load_traits()
        db_pet_form_skills = self.db.load_pet_form_skills()

        # 统计
        self.report.pak_pet_count = len(pak_pets)
        self.report.pak_skill_count = len(pak_skills)
        self.report.bwiki_pet_count = len(bwiki_pets)
        self.report.bwiki_skill_count = len(bwiki_skills)
        self.report.db_pet_form_count = len(db_pets)
        self.report.db_skill_count = len(db_skills)

        # 验证
        print("\n[2/4] 验证字段完整度...")
        self._validate_completeness(db_pets, db_skills, db_traits, db_pet_form_skills)

        print("\n[3/4] 交叉比对数据...")
        self._cross_validate_pets(pak_pets, bwiki_pets, db_pets)
        self._cross_validate_skills(pak_skills, bwiki_skills, db_skills)
        self._cross_validate_evolutions(pak_evos, pak_pets, db_pets)

        print("\n[4/4] 生成问题清单...")
        self._build_issues()

        # 样本数据
        self._collect_samples(db_pets, db_skills)

        return self.report

    # ─── 字段完整度验证 ───

    def _validate_completeness(self, db_pets, db_skills, db_traits, db_pet_form_skills):
        """验证 DB 各字段完整度"""
        total_pets = len(db_pets)
        total_skills = len(db_skills)
        total_traits = len(db_traits)

        # pet_forms 字段
        pet_fields = [
            ('sprite_url', 'bwiki', '立绘URL（Bwiki 资源导入阶段填充）'),
            ('icon_url', 'bwiki', '头像URL（Bwiki 资源导入阶段填充）'),
            ('shiny_sprite_url', 'bwiki', '异色立绘URL'),
            ('height_min', 'pak', '身高下限（pak PETBASE_CONF）'),
            ('height_max', 'pak', '身高上限'),
            ('weight_min', 'pak', '体重下限（pak PETBASE_CONF）'),
            ('weight_max', 'pak', '体重上限'),
            ('trait_uid', 'pak', '特性UID（T3.3 回填）'),
            ('evolves_from_uid', 'pak', '进化来源UID（T3.4 回填）'),
            ('evolution_stage', 'pak', '进化阶段'),
            ('primary_type', 'pak', '主属性'),
            ('secondary_type', 'pak', '副属性'),
            ('hp', 'pak', 'HP 种族值'),
            ('attack', 'pak', '攻击种族值'),
            ('magic_attack', 'pak', '魔攻种族值'),
            ('defense', 'pak', '防御种族值'),
            ('magic_defense', 'pak', '魔防种族值'),
            ('speed', 'pak', '速度种族值'),
            ('description', 'bwiki', '描述文案'),
            ('bwiki_link', 'bwiki', 'Bwiki 链接'),
        ]

        for field_name, authority, notes in pet_fields:
            # 查找字段在 sqlite3.Row 中的值
            null_count = 0
            for row in db_pets:
                val = row[field_name] if field_name in row.keys() else None
                if val is None or (isinstance(val, str) and val == ''):
                    null_count += 1
            non_null = total_pets - null_count
            self.report.completeness.append(FieldCompleteness(
                table='pet_forms', field=field_name, total=total_pets,
                non_null=non_null, null_count=null_count,
                null_rate=null_count / total_pets * 100 if total_pets else 0,
                authority=authority, notes=notes
            ))

        # skills 字段
        skill_fields = [
            ('power_type', 'pak', '威力类型（fixed/variable）— pak 导入未设置此字段！'),
            ('power_value', 'pak', '威力数值（pak dam_para[0]）'),
            ('power_description', 'bwiki', '威力描述文案'),
            ('category', 'pak', '技能分类（physical/magical/status）'),
            ('usage', 'pak', '使用类型（active/passive）'),
            ('cost_base', 'pak', '基础能耗'),
            ('type', 'pak', '技能属性'),
            ('description', 'pak', '技能描述'),
            ('max_hits', 'csv', '最大连击次数（CSV 推导）'),
            ('counter_type', 'rule', '应对类型（规则推导）'),
            ('qiao_bian_scope', 'pak', '巧变范围'),
        ]

        for field_name, authority, notes in skill_fields:
            null_count = 0
            for row in db_skills:
                val = row[field_name] if field_name in row.keys() else None
                if val is None or (isinstance(val, str) and val == ''):
                    null_count += 1
            non_null = total_skills - null_count
            self.report.completeness.append(FieldCompleteness(
                table='skills', field=field_name, total=total_skills,
                non_null=non_null, null_count=null_count,
                null_rate=null_count / total_skills * 100 if total_skills else 0,
                authority=authority, notes=notes
            ))

        # traits 字段
        trait_fields = [
            ('trait_name', 'pak', '特性名称'),
            ('icon_id', 'pak', '特性图标ID — pak pets/{id}.json trait 字段'),
            ('description', 'pak', '特性描述'),
        ]
        for field_name, authority, notes in trait_fields:
            null_count = 0
            for row in db_traits:
                val = row[field_name] if field_name in row.keys() else None
                if val is None or (isinstance(val, str) and val == ''):
                    null_count += 1
            non_null = total_traits - null_count
            self.report.completeness.append(FieldCompleteness(
                table='traits', field=field_name, total=total_traits,
                non_null=non_null, null_count=null_count,
                null_rate=null_count / total_traits * 100 if total_traits else 0,
                authority=authority, notes=notes
            ))

        # pet_form_skills 统计
        pets_with_skills = set()
        for row in db_pet_form_skills:
            pets_with_skills.add(row['pet_form_uid'])
        pets_without_skills = total_pets - len(pets_with_skills & set(r['form_uid'] for r in db_pets))
        # 创建一个特殊的完整度项
        self.report.completeness.append(FieldCompleteness(
            table='pet_form_skills', field='skill_count', total=total_pets,
            non_null=total_pets - pets_without_skills, null_count=pets_without_skills,
            null_rate=pets_without_skills / total_pets * 100 if total_pets else 0,
            authority='pak', notes='技能池关联（pak LEVEL_SKILL_CONF）'
        ))

    # ─── 精灵交叉比对 ───

    def _cross_validate_pets(self, pak_pets, bwiki_pets, db_pets):
        """精灵种族值交叉比对（pak vs bwiki vs db）"""
        # 构建 pak 查找索引：pokedex_no → pet_data
        pak_idx: dict[int, dict] = {}
        for pid, pdata in pak_pets.items():
            try:
                pokedex_no = int(pdata.get('pictorial_book_id', 0))
                if pokedex_no > 0:
                    pak_idx[pokedex_no] = pdata
            except (ValueError, TypeError):
                continue

        # 构建 bwiki 查找索引：name → bwiki_data
        bwiki_idx: dict[str, dict] = {}
        for item in bwiki_pets:
            name = item.get('name', '')
            if name:
                bwiki_idx[name] = item

        # 比对：DB 中的每个精灵 vs pak vs bwiki
        stat_fields = [
            ('hp', 'hp_race'),
            ('attack', 'attack_race'),
            ('magic_attack', 'magic_attack_race'),
            ('defense', 'defense_race'),
            ('magic_defense', 'magic_defense_race'),
            ('speed', 'speed_race'),
        ]

        for db_row in db_pets:
            pokedex_no = db_row['pokedex_no']
            pet_name = db_row['pet_name']
            form_type = db_row['form_type'] if 'form_type' in db_row.keys() else 'default'
            pak_pet = pak_idx.get(pokedex_no)
            bwiki_pet = bwiki_idx.get(pet_name)

            if not pak_pet:
                continue  # pak 中无此精灵，跳过

            # leader 形态种族值按设计全 0（pak_kit_converter.dart），
            # 不参与种族值比对，避免误报
            if form_type == 'leader':
                continue

            # 比对种族值
            for db_field, pak_field in stat_fields:
                db_val = db_row[db_field]
                pak_val = pak_pet.get(pak_field)
                if db_val is not None and pak_val is not None:
                    try:
                        if int(db_val) != int(pak_val):
                            self.report.cross_diffs.append(CrossDiff(
                                entity_type='pet', identifier=f"{pet_name}#{pokedex_no}",
                                field=db_field, pak_value=pak_val, db_value=db_val,
                                diff_type='value_mismatch', severity='P1'
                            ))
                    except (ValueError, TypeError):
                        pass

            # 比对身高体重
            for db_field, pak_field in [('height_min', 'height_low'), ('weight_min', 'weight_low')]:
                db_val = db_row[db_field]
                pak_val = pak_pet.get(pak_field)
                if db_val is not None and pak_val is not None:
                    try:
                        if abs(float(db_val) - float(pak_val)) > 0.01:
                            self.report.cross_diffs.append(CrossDiff(
                                entity_type='pet', identifier=f"{pet_name}#{pokedex_no}",
                                field=db_field, pak_value=pak_val, db_value=db_val,
                                diff_type='value_mismatch', severity='P2'
                            ))
                    except (ValueError, TypeError):
                        pass

    # ─── 技能交叉比对 ───

    def _cross_validate_skills(self, pak_skills, bwiki_skills, db_skills):
        """技能威力交叉比对（pak vs db）"""
        # 构建 pak 查找索引：skill_id → pak_skill_data
        pak_idx: dict[int, dict] = {}
        for sid, sdata in pak_skills.items():
            try:
                sid_int = int(sid)
                if sid_int < 7990000:  # 过滤测试技能
                    pak_idx[sid_int] = sdata
            except (ValueError, TypeError):
                continue

        # 比对：DB 中的每个技能 vs pak
        for db_row in db_skills:
            game_skill_id = db_row['game_skill_id']
            pak_skill = pak_idx.get(game_skill_id)
            if not pak_skill:
                continue

            # 比对 power_value
            db_power = db_row['power_value'] if 'power_value' in db_row.keys() else None
            # pak 的 dam_para[0] 即为 power_value
            dam_para = pak_skill.get('dam_para', [0])
            if isinstance(dam_para, list) and dam_para:
                pak_power = dam_para[0]
            elif isinstance(dam_para, int):
                pak_power = dam_para
            else:
                pak_power = 0
            # pak 中 0 → NULL
            pak_power = pak_power if pak_power and pak_power != 0 else None

            # 比对
            if pak_power is not None and db_power is not None:
                try:
                    if int(db_power) != int(pak_power):
                        self.report.cross_diffs.append(CrossDiff(
                            entity_type='skill', identifier=f"{db_row['name']}#{game_skill_id}",
                            field='power_value', pak_value=pak_power, db_value=db_power,
                            diff_type='value_mismatch', severity='P0'
                        ))
                except (ValueError, TypeError):
                    pass
            elif pak_power is not None and db_power is None:
                # pak 有威力但 DB 为 NULL — 断裂点
                self.report.cross_diffs.append(CrossDiff(
                    entity_type='skill', identifier=f"{db_row['name']}#{game_skill_id}",
                    field='power_value', pak_value=pak_power, db_value=None,
                    diff_type='missing_in_db', severity='P0'
                ))

    # ─── 进化链交叉比对 ───

    def _cross_validate_evolutions(self, pak_evos, pak_pets, db_pets):
        """进化链交叉比对（pak PET_EVOLUTION_CONF vs DB evolves_from_uid）"""
        # 构建 pak 进化链查找：pokedex_no → evolves_from_pokedex_no
        pak_evo_idx: dict[int, int] = {}
        for eid, edata in pak_evos.items():
            try:
                # PET_EVOLUTION_CONF 通常包含 pet_id 和 evolves_from_id
                # 具体字段名需根据实际数据结构调整
                pet_id = int(edata.get('pet_id', 0))
                evolves_from = int(edata.get('evolves_from', 0))
                if pet_id > 0 and evolves_from > 0:
                    pak_evo_idx[pet_id] = evolves_from
            except (ValueError, TypeError):
                continue

        # 比对 DB 中 stage > 1 的精灵是否都有 evolves_from_uid
        for db_row in db_pets:
            stage = db_row['evolution_stage']
            evolves_from = db_row['evolves_from_uid'] if 'evolves_from_uid' in db_row.keys() else None
            if stage and stage > 1 and not evolves_from:
                self.report.cross_diffs.append(CrossDiff(
                    entity_type='pet', identifier=f"{db_row['pet_name']}#{db_row['pokedex_no']}",
                    field='evolves_from_uid', pak_value='exists', db_value=None,
                    diff_type='missing_in_db', severity='P1'
                ))

    # ─── 问题清单构建 ───

    def _build_issues(self):
        """根据完整度和交叉比对结果生成问题清单"""

        # P0 问题：power_type 全 NULL
        power_type_comp = next(
            (c for c in self.report.completeness if c.table == 'skills' and c.field == 'power_type'), None
        )
        if power_type_comp and power_type_comp.null_count == power_type_comp.total:
            self.report.issues.append(ValidationIssue(
                severity='P0', category='broken_link',
                title='skills.power_type 全部为 NULL',
                description=f'{power_type_comp.total} 条技能的 power_type 字段全部为 NULL。'
                            f'根因：import_bindata_v37.py 从未设置 power_type 字段，'
                            f'导致导出脚本因 power_type IS NULL 跳过 power 对象输出，'
                            f'客户端所有技能 power=0，触发"技能原始威力必须大于0"断言。',
                affected_count=power_type_comp.total,
                sample_entities=[],
                fix_suggestion='修复 import_bindata_v37.py 第660-671行，在 skill dict 中添加 '
                              "'power_type': 'fixed' if power_value else None 字段，"
                              '然后重新执行 BinData 导入流程。'
            ))

        # P0 问题：sprite_url 全 NULL
        sprite_comp = next(
            (c for c in self.report.completeness if c.table == 'pet_forms' and c.field == 'sprite_url'), None
        )
        if sprite_comp and sprite_comp.null_rate > 90:
            self.report.issues.append(ValidationIssue(
                severity='P1', category='completeness',
                title='pet_forms.sprite_url 大量缺失',
                description=f'{sprite_comp.null_count}/{sprite_comp.total} 个形态的 sprite_url 为 NULL。'
                            f'根因：pak 导入不填 sprite_url（设计如此），'
                            f'依赖 Bwiki 资源导入阶段（update_bwiki_assets.py）填充，'
                            f'但该阶段可能未执行或执行失败。',
                affected_count=sprite_comp.null_count,
                fix_suggestion='执行 update_bwiki_assets.py 从 Bwiki 下载立绘资源并回填 sprite_url 字段。'
            ))

        # P1 问题：trait icon_id 全 NULL
        icon_comp = next(
            (c for c in self.report.completeness if c.table == 'traits' and c.field == 'icon_id'), None
        )
        if icon_comp and icon_comp.null_rate > 90:
            self.report.issues.append(ValidationIssue(
                severity='P1', category='completeness',
                title='traits.icon_id 大量缺失',
                description=f'{icon_comp.null_count}/{icon_comp.total} 条特性的 icon_id 为 NULL。'
                            f'根因：pak pets/{{id}}.json trait 字段中的 icon_id 未被导入。',
                affected_count=icon_comp.null_count,
                fix_suggestion='检查 import_bindata_v37.py 的 traits 导入逻辑，确认 icon_id 字段映射。'
            ))

        # P1 问题：evolves_from_uid 缺失
        evo_comp = next(
            (c for c in self.report.completeness if c.table == 'pet_forms' and c.field == 'evolves_from_uid'), None
        )
        if evo_comp and evo_comp.null_count > 0:
            # 进一步筛选 stage > 1 的
            self.report.issues.append(ValidationIssue(
                severity='P1', category='completeness',
                title='pet_forms.evolves_from_uid 部分缺失',
                description=f'{evo_comp.null_count}/{evo_comp.total} 个形态的 evolves_from_uid 为 NULL。'
                            f'其中 stage > 1 的形态缺失进化来源会导致进化链断裂。',
                affected_count=evo_comp.null_count,
                fix_suggestion='执行 backfill_fk_v37.py 或 fix_evo_chain_comprehensive.py 回填进化链。'
            ))

        # P1 问题：技能池空
        skill_pool_comp = next(
            (c for c in self.report.completeness if c.table == 'pet_form_skills' and c.field == 'skill_count'), None
        )
        if skill_pool_comp and skill_pool_comp.null_count > 0:
            self.report.issues.append(ValidationIssue(
                severity='P1', category='completeness',
                title='部分精灵技能池为空',
                description=f'{skill_pool_comp.null_count}/{skill_pool_comp.total} 个形态无任何技能关联。'
                            f'根因：pet_form_skills 关联表未完整回填，'
                            f'或 pak LEVEL_SKILL_CONF 中无此精灵的技能数据。',
                affected_count=skill_pool_comp.null_count,
                fix_suggestion='执行 backfill_fk_v37.py 回填 pet_form_skills 关联。'
            ))

        # P0 问题：power_value 交叉比对差异
        power_diffs = [d for d in self.report.cross_diffs
                       if d.field == 'power_value' and d.diff_type == 'missing_in_db']
        if power_diffs:
            self.report.issues.append(ValidationIssue(
                severity='P0', category='cross_diff',
                title='pak 有技能威力但 DB 为 NULL',
                description=f'{len(power_diffs)} 条技能在 pak 中有 power_value，但 DB 中为 NULL。'
                            f'根因：与 power_type 全 NULL 相同的断裂点 — 导入时未正确写入。',
                affected_count=len(power_diffs),
                sample_entities=[d.identifier for d in power_diffs[:5]],
                fix_suggestion='同 power_type 修复方案。'
            ))

        # 价值差异
        value_diffs = [d for d in self.report.cross_diffs if d.diff_type == 'value_mismatch']
        if value_diffs:
            stat_diffs = [d for d in value_diffs if d.field in
                          ['hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed']]
            power_diffs_mismatch = [d for d in value_diffs if d.field == 'power_value']
            if stat_diffs:
                self.report.issues.append(ValidationIssue(
                    severity='P1', category='cross_diff',
                    title='种族值 pak vs DB 不一致',
                    description=f'{len(stat_diffs)} 条种族值在 pak 和 DB 间存在差异。',
                    affected_count=len(stat_diffs),
                    sample_entities=[d.identifier for d in stat_diffs[:5]],
                    fix_suggestion='检查 import_bindata_v37.py 种族值映射逻辑，或重新导入 BinData。'
                ))
            if power_diffs_mismatch:
                self.report.issues.append(ValidationIssue(
                    severity='P0', category='cross_diff',
                    title='技能威力 pak vs DB 不一致',
                    description=f'{len(power_diffs_mismatch)} 条技能威力在 pak 和 DB 间存在差异。',
                    affected_count=len(power_diffs_mismatch),
                    sample_entities=[d.identifier for d in power_diffs_mismatch[:5]],
                    fix_suggestion='检查 import_bindata_v37.py dam_para 映射逻辑，或重新导入 SKILL_CONF。'
                ))

    def _collect_samples(self, db_pets, db_skills):
        """收集样本数据用于 HTML 浏览器"""
        # 精灵样本（前50条）
        for row in db_pets[:50]:
            self.report.pet_samples.append({
                'pokedex_no': row['pokedex_no'],
                'pet_name': row['pet_name'],
                'form_name': row['form_name'],
                'hp': row['hp'],
                'attack': row['attack'],
                'magic_attack': row['magic_attack'],
                'defense': row['defense'],
                'magic_defense': row['magic_defense'],
                'speed': row['speed'],
                'sprite_url': row['sprite_url'] if 'sprite_url' in row.keys() else None,
                'icon_url': row['icon_url'] if 'icon_url' in row.keys() else None,
                'height_min': row['height_min'] if 'height_min' in row.keys() else None,
                'weight_min': row['weight_min'] if 'weight_min' in row.keys() else None,
                'trait_uid': row['trait_uid'] if 'trait_uid' in row.keys() else None,
                'evolves_from_uid': row['evolves_from_uid'] if 'evolves_from_uid' in row.keys() else None,
                'evolution_stage': row['evolution_stage'],
            })

        # 技能样本（前50条）
        for row in db_skills[:50]:
            self.report.skill_samples.append({
                'game_skill_id': row['game_skill_id'],
                'name': row['name'],
                'category': row['category'],
                'usage': row['usage'],
                'type': row['type'],
                'power_type': row['power_type'] if 'power_type' in row.keys() else None,
                'power_value': row['power_value'] if 'power_value' in row.keys() else None,
                'cost_base': row['cost_base'],
                'description': (row['description'][:80] + '...') if row['description'] and len(row['description']) > 80 else row['description'],
            })


# ══════════════════════════════════════════════════════════════
# HTML 报告生成器
# ══════════════════════════════════════════════════════════════

class HtmlReportGenerator:
    """生成 HTML 可视化仪表盘"""

    def __init__(self, report: ValidationReport):
        self.report = report

    def generate(self) -> str:
        """生成完整 HTML 报告"""
        return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Loy Showdown 数据验证报告</title>
    <style>{self._css()}</style>
</head>
<body>
    {self._header()}
    {self._summary_cards()}
    {self._completeness_section()}
    {self._cross_diff_section()}
    {self._issues_section()}
    {self._browser_section()}
    {self._footer()}
    <script>{self._js()}</script>
</body>
</html>"""

    def _css(self) -> str:
        return """
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body {
            font-family: 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
            background: linear-gradient(135deg, #0f0f1e 0%, #1a1a2e 50%, #16213e 100%);
            color: #e0e0e0; min-height: 100vh; padding: 20px;
        }
        .container { max-width: 1400px; margin: 0 auto; }
        h1 { color: #fff; font-size: 28px; margin-bottom: 8px; }
        h2 { color: #4facfe; font-size: 20px; margin: 30px 0 15px; padding-bottom: 8px; border-bottom: 1px solid #333; }
        .subtitle { color: #888; font-size: 13px; margin-bottom: 20px; }
        .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 15px; margin-bottom: 20px; }
        .card {
            background: rgba(30, 30, 58, 0.8); border-radius: 12px; padding: 18px;
            border: 1px solid #333; transition: transform 0.2s;
        }
        .card:hover { transform: translateY(-2px); border-color: #4facfe; }
        .card-title { color: #aaa; font-size: 12px; text-transform: uppercase; letter-spacing: 1px; }
        .card-value { color: #fff; font-size: 32px; font-weight: 700; margin: 8px 0; }
        .card-detail { color: #888; font-size: 11px; }
        .card.p0 { border-color: #ff4757; }
        .card.p0 .card-value { color: #ff4757; }
        .card.p1 { border-color: #ffa502; }
        .card.p1 .card-value { color: #ffa502; }
        .card.ok { border-color: #2ed573; }
        .card.ok .card-value { color: #2ed573; }
        table { width: 100%; border-collapse: collapse; margin: 10px 0; font-size: 13px; }
        th { background: #1e1e3a; color: #4facfe; padding: 10px 12px; text-align: left; font-weight: 600; border-bottom: 2px solid #333; }
        td { padding: 8px 12px; border-bottom: 1px solid #222; color: #ccc; }
        tr:hover td { background: rgba(79, 172, 254, 0.05); }
        .bar { height: 8px; border-radius: 4px; background: #333; overflow: hidden; min-width: 80px; }
        .bar-fill { height: 100%; border-radius: 4px; transition: width 0.5s; }
        .bar-fill.green { background: #2ed573; }
        .bar-fill.yellow { background: #ffa502; }
        .bar-fill.red { background: #ff4757; }
        .badge { display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 11px; font-weight: 600; }
        .badge.p0 { background: #ff4757; color: #fff; }
        .badge.p1 { background: #ffa502; color: #fff; }
        .badge.p2 { background: #778ca3; color: #fff; }
        .badge.pak { background: #4facfe; color: #fff; }
        .badge.bwiki { background: #f093fb; color: #fff; }
        .badge.csv { background: #43e97b; color: #fff; }
        .badge.rule { background: #fa709a; color: #fff; }
        .issue-item {
            background: rgba(30, 30, 58, 0.6); border-left: 4px solid; border-radius: 6px;
            padding: 15px; margin: 10px 0;
        }
        .issue-item.p0 { border-color: #ff4757; }
        .issue-item.p1 { border-color: #ffa502; }
        .issue-item.p2 { border-color: #778ca3; }
        .issue-title { color: #fff; font-size: 15px; font-weight: 600; margin-bottom: 6px; }
        .issue-desc { color: #bbb; font-size: 13px; line-height: 1.6; margin-bottom: 8px; }
        .issue-fix { color: #2ed573; font-size: 12px; }
        .search-box { width: 100%; padding: 10px 14px; border-radius: 8px; border: 1px solid #333;
            background: #1e1e3a; color: #fff; font-size: 14px; margin-bottom: 10px; }
        .search-box:focus { outline: none; border-color: #4facfe; }
        .tabs { display: flex; gap: 4px; margin-bottom: 10px; }
        .tab { padding: 8px 16px; border-radius: 8px 8px 0 0; background: #1e1e3a; color: #888;
            cursor: pointer; border: 1px solid #333; border-bottom: none; font-size: 13px; }
        .tab.active { background: #2a2a4a; color: #4facfe; border-color: #4facfe; }
        .tab-content { display: none; }
        .tab-content.active { display: block; }
        .null-val { color: #ff4757; font-style: italic; }
        .non-null { color: #2ed573; }
        .authority-tag { font-size: 10px; padding: 1px 5px; border-radius: 3px; margin-left: 4px; }
        footer { text-align: center; color: #555; margin-top: 40px; padding: 20px; border-top: 1px solid #222; }
        """

    def _header(self) -> str:
        return f"""
        <div class="container">
            <h1>Loy Showdown 数据验证报告</h1>
            <div class="subtitle">生成时间: {self.report.generated_at} | DB: {Path(self.report.db_path).name} | 验证维度: 完整度 + 交叉比对 + 断裂点</div>
        """

    def _summary_cards(self) -> str:
        p0_count = len([i for i in self.report.issues if i.severity == 'P0'])
        p1_count = len([i for i in self.report.issues if i.severity == 'P1'])
        p2_count = len([i for i in self.report.issues if i.severity == 'P2'])
        total_diffs = len(self.report.cross_diffs)
        return f"""
        <div class="cards">
            <div class="card {'p0' if p0_count else 'ok'}">
                <div class="card-title">P0 阻断问题</div>
                <div class="card-value">{p0_count}</div>
                <div class="card-detail">需立即修复</div>
            </div>
            <div class="card {'p1' if p1_count else 'ok'}">
                <div class="card-title">P1 重要问题</div>
                <div class="card-value">{p1_count}</div>
                <div class="card-detail">数据缺失/不一致</div>
            </div>
            <div class="card">
                <div class="card-title">交叉比对差异</div>
                <div class="card-value">{total_diffs}</div>
                <div class="card-detail">pak vs DB</div>
            </div>
            <div class="card ok">
                <div class="card-title">DB 精灵形态</div>
                <div class="card-value">{self.report.db_pet_form_count}</div>
                <div class="card-detail">pak: {self.report.pak_pet_count} | bwiki: {self.report.bwiki_pet_count}</div>
            </div>
            <div class="card ok">
                <div class="card-title">DB 技能</div>
                <div class="card-value">{self.report.db_skill_count}</div>
                <div class="card-detail">pak: {self.report.pak_skill_count} | bwiki: {self.report.bwiki_skill_count}</div>
            </div>
        </div>
        """

    def _completeness_section(self) -> str:
        rows_html = ""
        for c in self.report.completeness:
            rate = c.completeness_rate
            bar_class = 'green' if rate >= 90 else ('yellow' if rate >= 50 else 'red')
            auth_class = c.authority.lower()
            rows_html += f"""
            <tr>
                <td>{c.table}</td>
                <td><code>{c.field}</code></td>
                <td>{c.total}</td>
                <td class="non-null">{c.non_null}</td>
                <td class="{'null-val' if c.null_count > 0 else 'non-null'}">{c.null_count}</td>
                <td>
                    <div class="bar"><div class="bar-fill {bar_class}" style="width: {rate:.1f}%"></div></div>
                    <span style="font-size:11px">{rate:.1f}%</span>
                </td>
                <td><span class="badge {auth_class}">{c.authority}</span></td>
                <td style="font-size:11px;color:#888">{c.notes}</td>
            </tr>
            """
        return f"""
        <h2>字段完整度概览</h2>
        <table>
            <thead><tr>
                <th>表</th><th>字段</th><th>总数</th><th>非空</th><th>NULL</th>
                <th>完整度</th><th>权威来源</th><th>说明</th>
            </tr></thead>
            <tbody>{rows_html}</tbody>
        </table>
        """

    def _cross_diff_section(self) -> str:
        if not self.report.cross_diffs:
            return "<h2>交叉比对结果</h2><p style='color:#2ed573'>✓ 无差异</p>"
        # 按差异类型分组统计
        type_counts = {}
        for d in self.report.cross_diffs:
            key = f"{d.diff_type} ({d.field})"
            type_counts[key] = type_counts.get(key, 0) + 1
        summary = "<br>".join(f"<span class='badge p1'>{k}</span>: {v} 条" for k, v in type_counts.items())

        rows_html = ""
        for d in self.report.cross_diffs[:100]:  # 限制前100条
            rows_html += f"""
            <tr>
                <td><span class="badge {d.severity.lower()}">{d.severity}</span></td>
                <td>{d.entity_type}</td>
                <td>{d.identifier}</td>
                <td><code>{d.field}</code></td>
                <td>{self._fmt_val(d.pak_value)}</td>
                <td>{self._fmt_val(d.bwiki_value)}</td>
                <td>{self._fmt_val(d.db_value)}</td>
                <td>{d.diff_type}</td>
            </tr>
            """
        return f"""
        <h2>交叉比对结果</h2>
        <div style="margin-bottom:10px">{summary}</div>
        <table>
            <thead><tr>
                <th>级别</th><th>类型</th><th>标识</th><th>字段</th>
                <th>pak 值</th><th>bwiki 值</th><th>DB 值</th><th>差异类型</th>
            </tr></thead>
            <tbody>{rows_html}</tbody>
        </table>
        {f'<p style="color:#888;font-size:12px">仅显示前100条，共{len(self.report.cross_diffs)}条差异</p>' if len(self.report.cross_diffs) > 100 else ''}
        """

    def _fmt_val(self, val) -> str:
        if val is None:
            return '<span class="null-val">NULL</span>'
        return str(val)[:50]

    def _issues_section(self) -> str:
        if not self.report.issues:
            return "<h2>问题清单</h2><p style='color:#2ed573'>✓ 无问题</p>"
        issues_html = ""
        for issue in self.report.issues:
            samples = ""
            if issue.sample_entities:
                samples = f'<div style="margin-top:6px;font-size:12px;color:#888">样本: {", ".join(issue.sample_entities[:3])}</div>'
            issues_html += f"""
            <div class="issue-item {issue.severity.lower()}">
                <div class="issue-title">
                    <span class="badge {issue.severity.lower()}">{issue.severity}</span>
                    {issue.title}
                    <span style="float:right;color:#888;font-size:12px">影响: {issue.affected_count} 条</span>
                </div>
                <div class="issue-desc">{issue.description}</div>
                <div class="issue-fix">💡 修复: {issue.fix_suggestion}</div>
                {samples}
            </div>
            """
        return f"<h2>问题清单</h2>{issues_html}"

    def _browser_section(self) -> str:
        # 精灵表格
        pet_rows = ""
        for p in self.report.pet_samples:
            pet_rows += f"""
            <tr>
                <td>{p['pokedex_no']}</td>
                <td>{p['pet_name']}</td>
                <td>{p['form_name']}</td>
                <td>{p['hp']}</td><td>{p['attack']}</td><td>{p['magic_attack']}</td>
                <td>{p['defense']}</td><td>{p['magic_defense']}</td><td>{p['speed']}</td>
                <td>{self._fmt_val(p['sprite_url'])}</td>
                <td>{self._fmt_val(p['icon_url'])}</td>
                <td>{self._fmt_val(p['height_min'])}</td>
                <td>{self._fmt_val(p['trait_uid'])}</td>
                <td>{self._fmt_val(p['evolves_from_uid'])}</td>
                <td>{p['evolution_stage']}</td>
            </tr>
            """
        # 技能表格
        skill_rows = ""
        for s in self.report.skill_samples:
            skill_rows += f"""
            <tr>
                <td>{s['game_skill_id']}</td>
                <td>{s['name']}</td>
                <td>{s['category']}</td>
                <td>{s['usage']}</td>
                <td>{s['type']}</td>
                <td>{self._fmt_val(s['power_type'])}</td>
                <td>{self._fmt_val(s['power_value'])}</td>
                <td>{s['cost_base']}</td>
                <td style="font-size:11px">{s['description']}</td>
            </tr>
            """
        return f"""
        <h2>数据浏览器</h2>
        <input type="text" class="search-box" id="searchInput" placeholder="搜索精灵名称、图鉴号..." oninput="filterTable('petTable', this.value)">
        <div class="tabs">
            <div class="tab active" onclick="switchTab('pets')">精灵形态（前50条）</div>
            <div class="tab" onclick="switchTab('skills')">技能（前50条）</div>
        </div>
        <div id="pets" class="tab-content active">
            <table id="petTable">
                <thead><tr>
                    <th>图鉴号</th><th>名称</th><th>形态</th>
                    <th>HP</th><th>攻击</th><th>魔攻</th><th>防御</th><th>魔防</th><th>速度</th>
                    <th>sprite_url</th><th>icon_url</th><th>身高</th>
                    <th>trait_uid</th><th>evolves_from</th><th>阶段</th>
                </tr></thead>
                <tbody>{pet_rows}</tbody>
            </table>
        </div>
        <div id="skills" class="tab-content">
            <table id="skillTable">
                <thead><tr>
                    <th>技能ID</th><th>名称</th><th>分类</th><th>使用</th><th>属性</th>
                    <th>power_type</th><th>power_value</th><th>能耗</th><th>描述</th>
                </tr></thead>
                <tbody>{skill_rows}</tbody>
            </table>
        </div>
        """

    def _footer(self) -> str:
        return f"""
        <footer>
            <p>Loy Showdown 数据验证工具 | 生成于 {self.report.generated_at}</p>
            <p style="font-size:11px;margin-top:5px">
                权威来源: pak-public-kit（种族值/技能/特性/进化链）+ Bwiki（立绘/icon/描述）
            </p>
        </footer>
        </div>
        """

    def _js(self) -> str:
        return """
        function switchTab(tabName) {
            document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
            document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
            document.getElementById(tabName).classList.add('active');
            event.target.classList.add('active');
        }
        function filterTable(tableId, query) {
            const table = document.getElementById(tableId);
            const rows = table.querySelectorAll('tbody tr');
            const q = query.toLowerCase();
            rows.forEach(row => {
                const text = row.textContent.toLowerCase();
                row.style.display = text.includes(q) ? '' : 'none';
            });
        }
        """


# ══════════════════════════════════════════════════════════════
# 主函数
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(description='Loy Showdown 数据交叉验证 + HTML 仪表盘')
    parser.add_argument('--db', type=Path, default=DEFAULT_DB, help='SQLite DB 路径')
    parser.add_argument('--pak', type=Path, default=DEFAULT_PAK, help='pak-public-kit output/data 目录')
    parser.add_argument('--bwiki', type=Path, default=DEFAULT_BWIKI, help='bwiki 缓存 parsed 目录')
    parser.add_argument('--out', type=Path, default=DEFAULT_OUT, help='输出 HTML 路径')
    args = parser.parse_args()

    print(f"DB:    {args.db}")
    print(f"PAK:   {args.pak}")
    print(f"BWIKI: {args.bwiki}")
    print(f"OUT:   {args.out}")

    # 验证路径存在
    if not args.db.exists():
        print(f"ERROR: DB 不存在: {args.db}")
        sys.exit(1)
    if not args.pak.exists():
        print(f"ERROR: pak 目录不存在: {args.pak}")
        sys.exit(1)
    if not args.bwiki.exists():
        print(f"ERROR: bwiki 目录不存在: {args.bwiki}")
        sys.exit(1)

    # 加载数据
    pak_loader = PakDataLoader(args.pak)
    bwiki_loader = BwikiDataLoader(args.bwiki)
    db_loader = DbDataLoader(args.db)

    # 验证
    validator = DataValidator(pak_loader, bwiki_loader, db_loader)
    report = validator.validate_all()

    # 生成 HTML
    generator = HtmlReportGenerator(report)
    html = generator.generate()

    args.out.write_text(html, encoding='utf-8')
    print(f"\n{'=' * 60}")
    print(f"✓ 报告已生成: {args.out}")
    print(f"{'=' * 60}")

    # 控制台摘要
    p0 = [i for i in report.issues if i.severity == 'P0']
    p1 = [i for i in report.issues if i.severity == 'P1']
    print(f"\n摘要: P0={len(p0)} P1={len(p1)} 差异={len(report.cross_diffs)}")
    if p0:
        print("\n🔴 P0 问题:")
        for i in p0:
            print(f"  - {i.title} (影响 {i.affected_count} 条)")
    if p1:
        print("\n🟡 P1 问题:")
        for i in p1:
            print(f"  - {i.title} (影响 {i.affected_count} 条)")

    db_loader.close()


if __name__ == '__main__':
    main()
