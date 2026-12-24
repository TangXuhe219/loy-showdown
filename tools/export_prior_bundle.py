#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""先验包导出器（ADR-141 · prior_bundle/v2；v2 增量见 ADR-531 P1）。

把「赛季 × 段位」的群体统计聚合成运行时可直接热加载的先验包：
- 种类使用率 / 首发率 / 技能携带率 / 常见组建 / 血脉 / 共鸣 / 队伍共现与模板；
- v2 新增：性格分布（natures）、个体加点组合 Top-K（iv_patterns）与逐维边际
  （iv_stat_share）、物种/阵容共鸣分布（resonance/resonances）、阵容首发分布
  （leads）、阵容内单宠条件配置（members）与形态级组成键（composition_key）；
- 图鉴全量回填（包内每个精灵都带 family_id + 属性，供运行时逐级回退）；
- 覆盖度报告（自身达标 / 同族回退 / 属性回退 / 仅全局 + v2 各先验覆盖）。

两种数据源：
1. `--sqlite <库>`：读服务端统计表（pet_usage_stats / pet_common_builds /
   team_winrate_stats），适合生产快照；
2. `--records <jsonl|json>`：逐条观测（一局一只精灵一条），适合开季前几天
   先用真实对局小样本起量，也用于测试与回放。records 可选字段：
   `nature`（30 性格裸名）、`ivs`（6 维原始个体值，顺序见 IV_STAT_KEYS）、
   `resonance`（共鸣魔法名）、`team`（同侧完整队伍；可挂在每只观测上，
   `team` 挂到每只观测时，必须只让其中一条 `team_weight=1`、其余显式写 `team_weight=0`
   （缺省对有 `team` 的记录按 1 计，会重复计数队伍））、`game_uid` / `fold`（按局切分 / OOF）。

口径红线（L1-019 / ADR-531）：
- 只接受已入库的权威统计/真实对局观测，禁止把第三方猜值或公告解析结果当先验；
- 技能携带率按「观测到完整携带面」的记录统计；残缺观测请勿写入 records。
- 顶层技能表按 TOP_SKILLS 截断 → 运行时把「粗层缺失」视为未知而非 0
  （见 core/battle-ai/src/perception/belief/prior_bundle.rs）。
- 组建 `skills` 保留观测给出的技能栏号位顺序（index = 槽位），禁止按名称排序：
  运行时 belief 世界采样会按同一号位 pin 已揭示技能；顺序被重排会让所有 pin 不兼容。
  源数据若只有无序集合，应由上游显式归一（L1-019），不在导出器里偷偷排序。
- 先验只做分布/权重，不点值断言；不得由当前局隐藏真值或测试局数据生成
  （`--exclude-fold` 按局排除；无 fold 的记录拒绝静默混入）。
- 阵容条件先验（members）只在模板样本量 ≥ `--min-composition-samples` 时输出，
  稀疏阵容不硬拼；缺失字段留空，由覆盖度报告显式暴露。

用法：
    python tools/export_prior_bundle.py --sqlite .dev_data/loy_showdown.sqlite \
        --season 3 --segment rank:top1000 --out assets/prior/prior_bundle_v2.json
    python tools/export_prior_bundle.py --records obs.jsonl --out ... \
        [--exclude-fold 0] [--split "human_clone_split_v1:train(fold!=0)"]
    python tools/export_prior_bundle.py --check assets/prior/prior_bundle_v1.json
    python tools/export_prior_bundle.py --self-test
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
import tempfile
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

SCHEMA_VERSION = "prior_bundle/v2"
SCHEMA_VERSION_V1 = "prior_bundle/v1"
SUPPORTED_SCHEMA_VERSIONS = (SCHEMA_VERSION_V1, SCHEMA_VERSION)
DEFAULT_K = 20.0
DEFAULT_MIN_SAMPLES = 30
TOP_SKILLS = 40
TOP_BUILDS = 8
# v2：阵容模板同时承载条件配置（members/leads），20 条仅覆盖约 39% 队伍观测；
# 提升到 50（≥min_composition_samples 的模板均带条件配置）覆盖约 57%。
TOP_TEMPLATES = 50
TOP_COOCCURRENCE = 200
TOP_NATURES = 10
TOP_IV_PATTERNS = 8
TOP_TEMPLATE_BUILDS = 8
MAX_BUILD_SKILLS = 8
MIN_COMPOSITION_SAMPLES = 3
# 顺序必须与 core/damage-core/src/stat_reverse.rs::STAT_ORDER 一致
# （= 引擎六维顺序；协议 f14 键 1..6 同序）。
STAT_KEYS = ["hp", "attack", "magic_attack", "defense", "magic_defense", "speed"]
# 原始个体合法域（单一真相源：core/damage-core/src/cultivation.rs::RAW_IV_VALUES）。
RAW_IV_VALUES = (0, 7, 8, 9, 10)
MAX_NONZERO_IVS = 3


# --------------------------------------------------------------------------
# 观测与聚合
# --------------------------------------------------------------------------


@dataclass
class Observation:
    """一只精灵的一次观测。

    三个计数各管一段口径，互不混用：
    - `weight`：技能/组建/配置（性格/个体/共鸣）分布的样本量
      （一局一条 = 1；统计表组建行 = usage_count）；
    - `pick`：使用次数（只影响 usage_share）；
    - `lead_count`：首发次数（lead_share = lead_count / pick）。
    `skills` 为空 = 只贡献使用率/首发，不贡献携带率。
    v2 字段：`nature`（30 性格裸名）、`ivs`（6 维原始个体值，顺序见 `STAT_KEYS`）、
    `game_uid` / `fold`（按局切分 / OOF 排除用）。
    """

    species: str
    skills: list[str] = field(default_factory=list)
    form_uid: str | None = None
    family_id: str | None = None
    types: list[str] = field(default_factory=list)
    bloodline: str | None = None
    resonance: str | None = None
    nature: str | None = None
    ivs: list[int] | None = None
    win: bool = False
    weight: int = 1
    # 技能分布专用权重；None = 有 skills 时取 weight，无 skills 时为 0
    # （只有使用率、没有完整携带面的观测不得稀释携带率分母）。
    skill_weight: int | None = None
    pick: int = 1
    lead_count: int = 0
    # 同侧完整队伍（可选；用于共现、阵容模板与阵容内条件先验）。
    # 可挂在同侧每只观测上；`team_weight` 只让其中一条 = 1，避免重复计队伍。
    team: list[str] = field(default_factory=list)
    team_weight: int = 0
    game_uid: str | None = None
    fold: int | None = None

    def effective_skill_weight(self) -> int:
        if self.skill_weight is not None:
            return max(self.skill_weight, 0)
        return max(self.weight, 0) if self.skills else 0


@dataclass
class Agg:
    n: int = 0
    pick: int = 0
    lead: int = 0
    win: int = 0
    skill_counts: Counter = field(default_factory=Counter)
    build_counts: Counter = field(default_factory=Counter)
    bloodline_counts: Counter = field(default_factory=Counter)
    resonance_counts: Counter = field(default_factory=Counter)
    resonance_n: int = 0
    nature_counts: Counter = field(default_factory=Counter)
    nature_n: int = 0
    iv_pattern_counts: Counter = field(default_factory=Counter)
    iv_stat_counts: dict[str, Counter] = field(
        default_factory=lambda: {key: Counter() for key in STAT_KEYS}
    )
    iv_n: int = 0
    members: set[str] = field(default_factory=set)

    def add(self, obs: Observation) -> None:
        weight = obs.effective_skill_weight()
        self.n += weight
        self.pick += max(obs.pick, 0)
        self.lead += max(obs.lead_count, 0)
        self.win += weight if obs.win else 0
        self.members.add(obs.species)
        for skill in obs.skills:
            self.skill_counts[skill] += weight
        if obs.skills:
            # 保留技能栏号位顺序（index = 槽位）；同名去重保序，禁止 sorted 破坏号位语义。
            signature = tuple(dict.fromkeys(obs.skills))
            if len(signature) <= MAX_BUILD_SKILLS:
                self.build_counts[signature] += weight
        if obs.bloodline:
            self.bloodline_counts[obs.bloodline] += weight
        # v2 配置先验按观测权重计（不用 skill_weight：只有使用率、无完整携带面的
        # 观测 weight=0，不稀释配置分母）；不静默改变 v1 的技能分母。
        fw = max(int(obs.weight), 0)
        if fw and obs.resonance:
            self.resonance_counts[obs.resonance] += fw
            self.resonance_n += fw
        if fw and obs.nature:
            self.nature_counts[obs.nature] += fw
            self.nature_n += fw
        if fw and obs.ivs:
            sig = tuple(obs.ivs)
            self.iv_pattern_counts[sig] += fw
            self.iv_n += fw
            for key, val in zip(STAT_KEYS, obs.ivs):
                self.iv_stat_counts[key][val] += fw

    def merge(self, other: "Agg") -> None:
        self.n += other.n
        self.pick += other.pick
        self.lead += other.lead
        self.win += other.win
        self.skill_counts.update(other.skill_counts)
        self.build_counts.update(other.build_counts)
        self.bloodline_counts.update(other.bloodline_counts)
        self.resonance_counts.update(other.resonance_counts)
        self.resonance_n += other.resonance_n
        self.nature_counts.update(other.nature_counts)
        self.nature_n += other.nature_n
        self.iv_pattern_counts.update(other.iv_pattern_counts)
        self.iv_n += other.iv_n
        for key in STAT_KEYS:
            self.iv_stat_counts[key].update(other.iv_stat_counts[key])
        self.members |= other.members


def top_shares(counter: Counter, total: int, top_k: int) -> dict[str, float]:
    if total <= 0:
        return {}
    items = sorted(counter.items(), key=lambda kv: (-kv[1], kv[0]))[:top_k]
    return {k: round(v / total, 6) for k, v in items}


def top_builds(counter: Counter, total: int, top_k: int) -> list[dict[str, Any]]:
    if total <= 0:
        return []
    items = sorted(counter.items(), key=lambda kv: (-kv[1], kv[0]))[:top_k]
    return [
        {"skills": list(sig), "share": round(count / total, 6)}
        for sig, count in items
        if sig
    ]


def finalize_natures(agg: Agg, top_k: int = TOP_NATURES) -> dict[str, float]:
    if agg.nature_n <= 0:
        return {}
    return top_shares(agg.nature_counts, agg.nature_n, top_k)


def finalize_iv_patterns(agg: Agg, top_k: int = TOP_IV_PATTERNS) -> list[dict[str, Any]]:
    if agg.iv_n <= 0:
        return []
    items = sorted(agg.iv_pattern_counts.items(), key=lambda kv: (-kv[1], kv[0]))[:top_k]
    return [
        {"ivs": list(sig), "share": round(count / agg.iv_n, 6)}
        for sig, count in items
        if sig
    ]


def finalize_iv_stat_share(agg: Agg) -> dict[str, dict[str, float]]:
    if agg.iv_n <= 0:
        return {}
    out: dict[str, dict[str, float]] = {}
    for key in STAT_KEYS:
        counter = agg.iv_stat_counts.get(key)
        if not counter:
            continue
        total = sum(counter.values())
        if total <= 0:
            continue
        out[key] = {
            str(raw): round(counter[raw] / total, 6)
            for raw in sorted(counter)
        }
    return out


def finalize_v2_distributions(agg: Agg) -> dict[str, Any]:
    """v2 配置先验字段（空则省略，保持 v1 消费兼容并让覆盖度可判）。"""
    out: dict[str, Any] = {}
    natures = finalize_natures(agg)
    if natures:
        out["natures"] = natures
    iv_patterns = finalize_iv_patterns(agg)
    if iv_patterns:
        out["iv_patterns"] = iv_patterns
    iv_stat_share = finalize_iv_stat_share(agg)
    if iv_stat_share:
        out["iv_stat_share"] = iv_stat_share
    if agg.resonance_n > 0:
        out["resonance"] = top_shares(agg.resonance_counts, agg.resonance_n, TOP_SKILLS)
    return out


def finalize_agg(agg: Agg, include_builds: bool = True) -> dict[str, Any]:
    n = max(agg.n, 1)
    out: dict[str, Any] = {
        "n": agg.n,
        "members": len(agg.members),
        "usage_share": 0.0,  # 由调用方按全局总量回填
        "skill_share": top_shares(agg.skill_counts, n, TOP_SKILLS),
    }
    if include_builds:
        out["builds"] = top_builds(agg.build_counts, n, TOP_BUILDS)
    out.update(finalize_v2_distributions(agg))
    return out


# --------------------------------------------------------------------------
# 数据源
# --------------------------------------------------------------------------


def parse_uids(raw: Any) -> list[str]:
    """兼容 JSON 数组 / 竖线 / 逗号 / 分号 / 空格分隔的 uid 串。"""
    if raw is None:
        return []
    if isinstance(raw, (list, tuple)):
        return [str(x).strip() for x in raw if str(x).strip()]
    text = str(raw).strip()
    if not text:
        return []
    try:
        parsed = json.loads(text)
        if isinstance(parsed, list):
            return [str(x).strip() for x in parsed if str(x).strip()]
    except (json.JSONDecodeError, TypeError):
        pass
    for sep in ("|", ",", ";", "\t", " "):
        if sep in text:
            return [p.strip() for p in text.split(sep) if p.strip()]
    return [text]


def load_catalog(conn: sqlite3.Connection) -> dict[str, dict[str, Any]]:
    """图鉴元数据：pet_name → 代表形态（主形态优先、非 leader 优先）。"""
    rows = conn.execute(
        """
        SELECT pet_name, form_uid, family_id, primary_type, secondary_type,
               pokedex_no, form_type, is_primary_form
        FROM pet_forms
        ORDER BY pet_name, is_primary_form DESC, form_uid
        """
    ).fetchall()
    catalog: dict[str, dict[str, Any]] = {}
    for name, uid, family, t1, t2, dex, ftype, primary in rows:
        if not name:
            continue
        prev = catalog.get(name)
        score = (1 if primary else 0) + (1 if ftype != "leader" else 0)
        if prev is None or score > prev["_score"]:
            catalog[name] = {
                "form_uid": uid,
                "family_id": str(family) if family is not None else None,
                "types": [t for t in (t1, t2) if t],
                "pokedex_no": dex,
                "_score": score,
            }
    for meta in catalog.values():
        meta.pop("_score", None)
    return catalog


def parse_ivs(raw: Any) -> list[int] | None:
    """解析并校验 6 维原始个体值（顺序 = STAT_KEYS；合法域 RAW_IV_VALUES，最多 3 维非零）。"""
    if raw is None:
        return None
    if not isinstance(raw, (list, tuple)) or len(raw) != len(STAT_KEYS):
        raise ValueError(
            f"ivs 必须是 {len(STAT_KEYS)} 个整数的数组（顺序 {STAT_KEYS}），实际 {raw!r}"
        )
    ivs: list[int] = []
    for key, value in zip(STAT_KEYS, raw):
        if isinstance(value, bool) or not isinstance(value, int) or value not in RAW_IV_VALUES:
            raise ValueError(
                f"ivs.{key} = {value!r} 非法（合法原始档 {RAW_IV_VALUES}）"
            )
        ivs.append(value)
    nonzero = sum(1 for v in ivs if v != 0)
    if nonzero > MAX_NONZERO_IVS:
        raise ValueError(f"ivs 非零维数 {nonzero} > {MAX_NONZERO_IVS}: {ivs!r}")
    return ivs


def load_records(path: Path) -> list[Observation]:
    text = path.read_text(encoding="utf-8").strip()
    if not text:
        return []
    if text.startswith("["):
        raw_items = json.loads(text)
    else:
        raw_items = [json.loads(line) for line in text.splitlines() if line.strip()]
    out: list[Observation] = []
    for item in raw_items:
        species = str(item.get("species") or item.get("pet_name") or "").strip()
        if not species:
            raise ValueError(f"records 条目缺少 species: {item!r}")
        types = item.get("types") or []
        if isinstance(types, str):
            types = [t for t in types.split("|") if t]
        nature_raw = item.get("nature")
        nature = str(nature_raw).strip() if nature_raw not in (None, "") else None
        if nature == "":
            nature = None
        fold_raw = item.get("fold")
        fold = int(fold_raw) if fold_raw is not None else None
        game_uid_raw = item.get("game_uid")
        game_uid = str(game_uid_raw) if game_uid_raw is not None else None
        out.append(
            Observation(
                species=species,
                skills=[str(s) for s in (item.get("skills") or [])],
                form_uid=item.get("form_uid"),
                family_id=str(item["family_id"]) if item.get("family_id") is not None else None,
                types=[str(t) for t in types],
                bloodline=item.get("bloodline"),
                resonance=item.get("resonance"),
                nature=nature,
                ivs=parse_ivs(item.get("ivs")),
                weight=1 if item.get("weight") is None else int(item["weight"]),
                skill_weight=(
                    None
                    if item.get("skill_weight") is None
                    else int(item["skill_weight"])
                ),
                pick=1 if item.get("pick") is None else int(item["pick"]),
                lead_count=int(item.get("lead_count", 0) or 0)
                + (1 if item.get("lead") else 0),
                team=[str(x) for x in (item.get("team") or [])],
                team_weight=int(
                    item.get(
                        "team_weight",
                        1 if item.get("team") else 0,
                    )
                    or 0
                ),
                game_uid=game_uid,
                fold=fold,
            )
        )
    return out


def load_sqlite(
    conn: sqlite3.Connection, season: int | None, segment: str | None
) -> tuple[list[Observation], dict[str, dict[str, Any]], dict[str, str]]:
    catalog = load_catalog(conn)

    usage_filters, usage_params = [], []
    if season is not None:
        usage_filters.append("season_id = ?")
        usage_params.append(season)
    if segment is not None:
        usage_filters.append("segment = ?")
        usage_params.append(segment)
    where = ("WHERE " + " AND ".join(usage_filters)) if usage_filters else ""

    usage_rows = conn.execute(
        f"""
        SELECT pet_form_uid, pick_count, lead_count, sample_size
        FROM pet_usage_stats {where}
        """,
        usage_params,
    ).fetchall()

    build_rows = conn.execute(
        f"""
        SELECT pet_form_uid, skill_uids, nature_name, usage_count
        FROM pet_common_builds {where}
        """,
        usage_params,
    ).fetchall()

    try:
        team_rows = conn.execute(
            f"""
            SELECT pet_form_uids, usage_count
            FROM team_winrate_stats {where}
            """,
            usage_params,
        ).fetchall()
    except sqlite3.OperationalError:
        team_rows = []

    if not usage_rows and not build_rows:
        seasons = [r[0] for r in conn.execute(
            "SELECT DISTINCT season_id FROM pet_usage_stats ORDER BY season_id"
        )]
        segments = sorted({
            r[0]
            for r in conn.execute(
                "SELECT DISTINCT segment FROM pet_usage_stats ORDER BY segment"
            )
        })
        raise SystemExit(
            "统计表为空：请先让服务端聚合 PVP 数据，或改用 --records 逐条观测。"
            f"\n现有 season_id={seasons or '<空>'} segment={segments or '<空>'}"
            + ("\n（提示：用 --season / --segment 选择与库内一致的分组）" if segments else "")
        )

    # form_uid → pet_name
    uid_to_name = {
        uid: name for name, meta in catalog.items() if (uid := meta.get("form_uid"))
    }
    skill_names = {
        uid: name for uid, name in conn.execute("SELECT skill_uid, name FROM skills")
    }

    obs: list[Observation] = []
    # 使用率行：只贡献 pick / lead，不贡献技能分布（weight=0）
    for form_uid, pick, lead, sample in usage_rows:
        name = uid_to_name.get(form_uid)
        if not name:
            continue
        obs.append(
            Observation(
                species=name,
                form_uid=form_uid,
                weight=0,
                skill_weight=0,
                pick=int(pick or sample or 0),
                lead_count=int(lead or 0),
            )
        )

    # 组建行：usage_count 直接作为技能分布样本量（不再复制行）
    for form_uid, skills_raw, nature_name, usage in build_rows:
        name = uid_to_name.get(form_uid)
        if not name:
            continue
        skills = [skill_names.get(uid, uid) for uid in parse_uids(skills_raw)]
        # 统计表 nature_name 可能是「固执 物攻+ 魔攻-」全名；v2 schema 统一存 30 裸名。
        nature = (
            str(nature_name).strip().split(" ")[0]
            if nature_name is not None and str(nature_name).strip()
            else None
        )
        obs.append(
            Observation(
                species=name,
                form_uid=form_uid,
                skills=skills,
                nature=nature,
                weight=int(usage or 0),
                skill_weight=int(usage or 0),
                # 使用率已由 pet_usage_stats 单独记账，组建行不得再计 pick
                pick=0,
            )
        )

    # 队伍行：只进队伍模板/共现统计
    for form_uids_raw, usage in team_rows:
        names = [
            uid_to_name.get(uid)
            for uid in parse_uids(form_uids_raw)
        ]
        names = [n for n in names if n]
        if len(names) < 2:
            continue
        obs.append(
            Observation(
                species=names[0],
                weight=0,
                skill_weight=0,
                pick=0,
                team=names,
                team_weight=int(usage or 0),
            )
        )
    return obs, catalog, skill_names


# --------------------------------------------------------------------------
# 聚合 → 先验包
# --------------------------------------------------------------------------


def composition_key_for(species: Iterable[str], catalog: dict[str, dict[str, Any]]) -> str | None:
    """形态级组成键（ADR-251）：6 个权威 form_uid 排序后 `-` 连接；任一缺失 → None。"""
    uids: list[str] = []
    for name in species:
        meta = catalog.get(name) or {}
        uid = meta.get("form_uid")
        if not uid:
            return None
        uids.append(str(uid))
    if not uids:
        return None
    return "-".join(sorted(uids))


def finalize_member(agg: Agg) -> dict[str, Any]:
    """阵容内单宠条件先验（技能/组建 + v2 性格/个体/共鸣；不写队伍级字段）。"""
    entry: dict[str, Any] = {
        "n": agg.n,
        "skill_share": top_shares(agg.skill_counts, max(agg.n, 1), TOP_SKILLS),
        "builds": top_builds(agg.build_counts, max(agg.n, 1), TOP_TEMPLATE_BUILDS),
    }
    entry.update(finalize_v2_distributions(agg))
    return entry


def build_bundle(
    observations: Iterable[Observation],
    catalog: dict[str, dict[str, Any]],
    *,
    season_id: int | None,
    season_name: str,
    segment: str,
    source_kind: str,
    source_rows: int,
    shrinkage_k: float,
    min_samples: int,
    generated_at: str,
    window: str = "",
    split_label: str = "",
    min_composition_samples: int = MIN_COMPOSITION_SAMPLES,
) -> dict[str, Any]:
    species_aggs: dict[str, Agg] = defaultdict(Agg)
    teams: Counter = Counter()
    team_total = 0
    # 队伍模板内的条件先验（成员配置 / 首发 / 共鸣）
    team_member_aggs: dict[tuple[str, ...], dict[str, Agg]] = defaultdict(
        lambda: defaultdict(Agg)
    )
    team_lead_counts: dict[tuple[str, ...], Counter] = defaultdict(Counter)
    team_resonance_counts: dict[tuple[str, ...], Counter] = defaultdict(Counter)

    for obs in observations:
        # 只贡献队伍统计的行走这里不入物种聚合（技能/使用率/首发全 0）
        if obs.effective_skill_weight() or obs.pick or obs.lead_count or obs.weight:
            species_aggs[obs.species].add(obs)
        if obs.team:
            signature = tuple(sorted(set(obs.team)))
            if len(signature) >= 2:
                if obs.team_weight > 0:
                    teams[signature] += obs.team_weight
                    team_total += obs.team_weight
                    # 阵容共鸣只在每条队伍记录的 team_weight 槽（每侧一条）计一次
                    if obs.resonance:
                        team_resonance_counts[signature][obs.resonance] += obs.team_weight
                if obs.species in signature:
                    # 首发标记可能挂在任意成员记录上（不要求 team_weight>0）
                    if obs.lead_count > 0:
                        team_lead_counts[signature][obs.species] += obs.lead_count
                    if obs.effective_skill_weight() or obs.pick or obs.weight:
                        team_member_aggs[signature][obs.species].add(obs)

    # 图鉴全量回填：数据里没有的精灵也要有 meta（n=0），否则运行时无法回退
    for name, meta in catalog.items():
        if name not in species_aggs:
            species_aggs[name] = Agg(members={name})
        species_aggs[name].members.add(name)

    # 组级聚合：家族 / 属性组合（按物种聚合累加，避免逐条重复计算）
    family_aggs: dict[str, Agg] = defaultdict(Agg)
    type_aggs: dict[str, Agg] = defaultdict(Agg)
    for name, agg in species_aggs.items():
        meta = catalog.get(name, {})
        family = meta.get("family_id")
        if family:
            family_aggs[str(family)].merge(agg)
        types = [t for t in (meta.get("types") or []) if t]
        if types:
            type_aggs["|".join(types)].merge(agg)

    global_agg = Agg()
    for agg in species_aggs.values():
        global_agg.n += agg.n
        global_agg.pick += agg.pick
        global_agg.lead += agg.lead
        global_agg.win += agg.win
        global_agg.skill_counts.update(agg.skill_counts)
        global_agg.build_counts.update(agg.build_counts)
        global_agg.bloodline_counts.update(agg.bloodline_counts)
        global_agg.resonance_counts.update(agg.resonance_counts)
        global_agg.resonance_n += agg.resonance_n
        global_agg.nature_counts.update(agg.nature_counts)
        global_agg.nature_n += agg.nature_n
        global_agg.iv_pattern_counts.update(agg.iv_pattern_counts)
        global_agg.iv_n += agg.iv_n
        for key in STAT_KEYS:
            global_agg.iv_stat_counts[key].update(agg.iv_stat_counts[key])
        global_agg.members |= agg.members

    total_pick = max(global_agg.pick, 1)

    species_out: dict[str, Any] = {}
    for name in sorted(species_aggs):
        agg = species_aggs[name]
        meta = catalog.get(name, {})
        entry: dict[str, Any] = {
            "form_uid": meta.get("form_uid"),
            "family_id": meta.get("family_id"),
            "types": meta.get("types") or [],
            "pokedex_no": meta.get("pokedex_no"),
            "n": agg.n,
            "pick_count": agg.pick,
            "usage_share": round(agg.pick / total_pick, 6),
            "lead_share": round(agg.lead / agg.pick, 6) if agg.pick else 0.0,
            "skill_share": top_shares(agg.skill_counts, max(agg.n, 1), TOP_SKILLS),
            "builds": top_builds(agg.build_counts, max(agg.n, 1), TOP_BUILDS),
        }
        if agg.bloodline_counts:
            entry["bloodlines"] = top_shares(
                agg.bloodline_counts, max(agg.n, 1), TOP_BUILDS
            )
        entry.update(finalize_v2_distributions(agg))
        species_out[name] = entry

    families_out: dict[str, Any] = {}
    for family, agg in sorted(family_aggs.items()):
        item = finalize_agg(agg)
        item["usage_share"] = round(agg.pick / total_pick, 6)
        families_out[str(family)] = item

    types_out: dict[str, Any] = {}
    for key, agg in sorted(type_aggs.items()):
        item = finalize_agg(agg)
        item["usage_share"] = round(agg.pick / total_pick, 6)
        types_out[key] = item

    global_out = finalize_agg(global_agg)
    global_out["usage_share"] = 1.0 if global_agg.pick else 0.0
    # 共鸣分布统一用观测到共鸣的样本量（不再用技能样本量做分母）
    if global_agg.resonance_n > 0:
        global_out["resonance"] = top_shares(
            global_agg.resonance_counts, global_agg.resonance_n, TOP_SKILLS
        )
    else:
        global_out.setdefault("resonance", {})

    # 队伍：模板 + 共现（新赛季「完全新的队伍」最直接的先验）
    templates = []
    for sig, count in sorted(teams.items(), key=lambda kv: (-kv[1], kv[0]))[
        :TOP_TEMPLATES
    ]:
        lead_counts = team_lead_counts.get(sig) or Counter()
        lead_total = sum(lead_counts.values())
        leads = (
            {
                species: round(c / lead_total, 6)
                for species, c in sorted(lead_counts.items(), key=lambda kv: (-kv[1], kv[0]))
            }
            if lead_total > 0
            else {}
        )
        res_counts = team_resonance_counts.get(sig) or Counter()
        res_total = sum(res_counts.values())
        resonances = (
            {
                name: round(c / res_total, 6)
                for name, c in sorted(res_counts.items(), key=lambda kv: (-kv[1], kv[0]))
            }
            if res_total > 0
            else {}
        )
        top_resonance = (
            sorted(resonances.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
            if resonances
            else None
        )
        members: dict[str, Any] = {}
        if count >= min_composition_samples:
            for species in sig:
                agg = (team_member_aggs.get(sig) or {}).get(species)
                if agg and (
                    agg.n or agg.nature_n or agg.iv_n or agg.resonance_n or agg.pick
                ):
                    members[species] = finalize_member(agg)
        templates.append(
            {
                "species": list(sig),
                "resonance": top_resonance,
                "share": round(count / max(team_total, 1), 6),
                "n": count,
                "composition_key": composition_key_for(sig, catalog),
                "resonances": resonances,
                "leads": leads,
                "members": members,
            }
        )
    pair_counts: Counter = Counter()
    species_team_count: Counter = Counter()
    for sig, count in teams.items():
        for name in sig:
            species_team_count[name] += count
        for i in range(len(sig)):
            for j in range(i + 1, len(sig)):
                pair_counts[(sig[i], sig[j])] += count
    cooccurrence = []
    for (a, b), count in sorted(pair_counts.items(), key=lambda kv: (-kv[1], kv[0]))[
        :TOP_COOCCURRENCE
    ]:
        pa = species_team_count[a] / max(team_total, 1)
        pb = species_team_count[b] / max(team_total, 1)
        lift = (count / max(team_total, 1)) / max(pa * pb, 1e-9)
        cooccurrence.append(
            {"a": a, "b": b, "n": count, "lift": round(lift, 4)}
        )

    # 覆盖度（与 Rust `coverage_counts` 同口径）
    direct = family_backoff = type_backoff = global_only = 0
    builds_covered = 0
    natures_covered = ivs_covered = resonance_covered = 0
    for name, entry in species_out.items():
        if entry["n"] >= min_samples:
            direct += 1
        else:
            fam = entry.get("family_id")
            family_ok = (
                fam is not None
                and fam in families_out
                and families_out[fam]["n"] >= min_samples
            )
            if family_ok:
                family_backoff += 1
            else:
                key = "|".join(entry.get("types") or [])
                type_ok = key and key in types_out and types_out[key]["n"] >= min_samples
                if type_ok:
                    type_backoff += 1
                else:
                    global_only += 1
        if entry["builds"]:
            builds_covered += 1
        if entry.get("natures"):
            natures_covered += 1
        if entry.get("iv_patterns"):
            ivs_covered += 1
        if entry.get("resonance"):
            resonance_covered += 1

    return {
        "schema_version": SCHEMA_VERSION,
        "generated_at": generated_at,
        "season": {"id": season_id, "name": season_name},
        "segment": segment,
        "source": {
            "kind": source_kind,
            "rows": source_rows,
            "window": window,
            "split": split_label,
        },
        "shrinkage_k": shrinkage_k,
        "min_species_samples": min_samples,
        "species": species_out,
        "families": families_out,
        "type_combos": types_out,
        "global": global_out,
        "teams": {"cooccurrence": cooccurrence, "templates": templates},
        "coverage": {
            "species_total": len(species_out),
            "species_direct": direct,
            "species_backoff_family": family_backoff,
            "species_backoff_type": type_backoff,
            "species_global_only": global_only,
            "skills_covered": len(global_out["skill_share"]),
            "builds_covered": builds_covered,
            "natures_covered": natures_covered,
            "ivs_covered": ivs_covered,
            "resonance_covered": resonance_covered,
            "team_templates": len(templates),
            "compositions_covered": sum(1 for t in templates if t.get("members")),
            "leads_covered": sum(1 for t in templates if t.get("leads")),
            "teams_resonance_covered": sum(1 for t in templates if t.get("resonances")),
        },
    }


# --------------------------------------------------------------------------
# 校验
# --------------------------------------------------------------------------


def validate_bundle(bundle: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    if bundle.get("schema_version") not in SUPPORTED_SCHEMA_VERSIONS:
        errors.append(
            f"schema_version 应为 {'/'.join(SUPPORTED_SCHEMA_VERSIONS)} 之一，"
            f"实际 {bundle.get('schema_version')!r}"
        )
    k = bundle.get("shrinkage_k", 0)
    if not isinstance(k, (int, float)) or k < 0:
        errors.append(f"shrinkage_k 必须为非负数，实际 {k!r}")
    source = bundle.get("source")
    if source is not None and not isinstance(source, dict):
        errors.append("source 必须是对象")
    elif isinstance(source, dict) and "split" in source and not isinstance(source["split"], str):
        errors.append("source.split 必须是字符串")

    def check_shares(scope: str, shares: Any) -> None:
        if not isinstance(shares, dict):
            errors.append(f"{scope} 必须是对象")
            return
        for key, value in shares.items():
            if not isinstance(value, (int, float)) or not (0 <= value <= 1):
                errors.append(f"{scope}.{key} = {value!r} 不在 [0,1]")

    def check_builds(scope: str, builds: Any, max_skills: int = MAX_BUILD_SKILLS) -> None:
        if not isinstance(builds, list):
            errors.append(f"{scope}.builds 必须是数组")
            return
        for i, build in enumerate(builds):
            if not isinstance(build, dict):
                errors.append(f"{scope}.builds[{i}] 必须是对象")
                continue
            skills = build.get("skills") or []
            if not skills:
                errors.append(f"{scope}.builds[{i}] 技能组为空")
            if len(skills) > max_skills:
                errors.append(f"{scope}.builds[{i}] 技能数超过 {max_skills}")
            share = build.get("share", 0)
            if not isinstance(share, (int, float)) or not (0 <= share <= 1):
                errors.append(f"{scope}.builds[{i}].share 不在 [0,1]")

    def check_v2_distributions(scope: str, entry: dict[str, Any]) -> None:
        natures = entry.get("natures")
        if natures is not None:
            if not isinstance(natures, dict) or any(
                not isinstance(k, str) or not k.strip() for k in natures
            ):
                errors.append(f"{scope}.natures 必须是非空字符串键对象")
            else:
                check_shares(f"{scope}.natures", natures)
        iv_patterns = entry.get("iv_patterns")
        if iv_patterns is not None:
            if not isinstance(iv_patterns, list):
                errors.append(f"{scope}.iv_patterns 必须是数组")
            else:
                for i, item in enumerate(iv_patterns):
                    if not isinstance(item, dict):
                        errors.append(f"{scope}.iv_patterns[{i}] 必须是对象")
                        continue
                    ivs = item.get("ivs")
                    if not isinstance(ivs, list) or len(ivs) != len(STAT_KEYS):
                        errors.append(
                            f"{scope}.iv_patterns[{i}].ivs 必须长度 {len(STAT_KEYS)}"
                        )
                    else:
                        if any(
                            isinstance(v, bool)
                            or not isinstance(v, int)
                            or v not in RAW_IV_VALUES
                            for v in ivs
                        ):
                            errors.append(
                                f"{scope}.iv_patterns[{i}].ivs 取值非法（需 {RAW_IV_VALUES}）"
                            )
                        if sum(1 for v in ivs if v != 0) > MAX_NONZERO_IVS:
                            errors.append(
                                f"{scope}.iv_patterns[{i}].ivs 非零维数超过 {MAX_NONZERO_IVS}"
                            )
                    share = item.get("share", 0)
                    if not isinstance(share, (int, float)) or not (0 <= share <= 1):
                        errors.append(f"{scope}.iv_patterns[{i}].share 不在 [0,1]")
        iv_stat_share = entry.get("iv_stat_share")
        if iv_stat_share is not None:
            if not isinstance(iv_stat_share, dict):
                errors.append(f"{scope}.iv_stat_share 必须是对象")
            else:
                for stat, by_value in iv_stat_share.items():
                    if stat not in STAT_KEYS:
                        errors.append(f"{scope}.iv_stat_share 未知属性 key {stat!r}")
                        continue
                    if not isinstance(by_value, dict):
                        errors.append(f"{scope}.iv_stat_share.{stat} 必须是对象")
                        continue
                    for raw in by_value:
                        try:
                            ok = int(raw) in RAW_IV_VALUES and str(int(raw)) == str(raw)
                        except (TypeError, ValueError):
                            ok = False
                        if not ok:
                            errors.append(
                                f"{scope}.iv_stat_share.{stat}.{raw} 取值非法（需 {RAW_IV_VALUES}）"
                            )
                    check_shares(f"{scope}.iv_stat_share.{stat}", by_value)
        if "resonance" in entry:
            check_shares(f"{scope}.resonance", entry.get("resonance", {}))

    for name, entry in (bundle.get("species") or {}).items():
        check_shares(f"species.{name}.skill_share", entry.get("skill_share", {}))
        check_builds(f"species.{name}", entry.get("builds", []))
        check_v2_distributions(f"species.{name}", entry)
    for key, agg in (bundle.get("families") or {}).items():
        check_shares(f"families.{key}.skill_share", agg.get("skill_share", {}))
        check_v2_distributions(f"families.{key}", agg)
    for key, agg in (bundle.get("type_combos") or {}).items():
        check_shares(f"type_combos.{key}.skill_share", agg.get("skill_share", {}))
        check_v2_distributions(f"type_combos.{key}", agg)
    check_shares("global.skill_share", (bundle.get("global") or {}).get("skill_share", {}))
    check_v2_distributions("global", bundle.get("global") or {})

    teams = bundle.get("teams") or {}
    if not isinstance(teams, dict):
        errors.append("teams 必须是对象")
    else:
        templates = teams.get("templates") or []
        if not isinstance(templates, list):
            errors.append("teams.templates 必须是数组")
        else:
            for i, tpl in enumerate(templates):
                scope = f"teams.templates[{i}]"
                if not isinstance(tpl, dict):
                    errors.append(f"{scope} 必须是对象")
                    continue
                share = tpl.get("share", 0)
                if not isinstance(share, (int, float)) or not (0 <= share <= 1):
                    errors.append(f"{scope}.share 不在 [0,1]")
                comp_key = tpl.get("composition_key")
                if comp_key is not None and (
                    not isinstance(comp_key, str) or not comp_key.strip()
                ):
                    errors.append(f"{scope}.composition_key 必须是非空字符串或 null")
                for field_name in ("resonances", "leads"):
                    if field_name in tpl:
                        check_shares(f"{scope}.{field_name}", tpl.get(field_name, {}))
                if "resonance" in tpl and tpl["resonance"] is not None:
                    if not isinstance(tpl["resonance"], str):
                        errors.append(f"{scope}.resonance 必须是字符串或 null")
                members = tpl.get("members")
                if members is not None:
                    if not isinstance(members, dict):
                        errors.append(f"{scope}.members 必须是对象")
                    else:
                        for species, member in members.items():
                            mscope = f"{scope}.members.{species}"
                            if not isinstance(member, dict):
                                errors.append(f"{mscope} 必须是对象")
                                continue
                            check_shares(
                                f"{mscope}.skill_share", member.get("skill_share", {})
                            )
                            check_builds(mscope, member.get("builds", []), TOP_TEMPLATE_BUILDS)
                            check_v2_distributions(mscope, member)
    return errors


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def write_bundle(bundle: dict[str, Any], out: Path) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(bundle, ensure_ascii=False, sort_keys=True, indent=2)
    out.write_text(payload + "\n", encoding="utf-8")


def summarize(bundle: dict[str, Any]) -> str:
    cov = bundle.get("coverage", {})
    src = bundle.get("source", {})
    lines = [
        f"先验包 {bundle.get('schema_version')}  season={bundle.get('season')}  segment={bundle.get('segment')}",
        f"来源 {src.get('kind')} rows={src.get('rows')}  split={src.get('split', '')}  物种 {cov.get('species_total')}",
        "覆盖：自身 {direct} / 同族 {family} / 属性 {type} / 仅全局 {global_only}".format(
            direct=cov.get("species_direct", 0),
            family=cov.get("species_backoff_family", 0),
            type=cov.get("species_backoff_type", 0),
            global_only=cov.get("species_global_only", 0),
        ),
        f"组建覆盖 {cov.get('builds_covered')}  全局技能 {cov.get('skills_covered')}  "
        f"队伍模板 {len(bundle.get('teams', {}).get('templates', []))}",
        f"v2 覆盖：性格 {cov.get('natures_covered', 0)} 个体 {cov.get('ivs_covered', 0)} "
        f"共鸣 {cov.get('resonance_covered', 0)}  模板条件配置 {cov.get('compositions_covered', 0)}/"
        f"{cov.get('team_templates', 0)}  首发分布 {cov.get('leads_covered', 0)}  "
        f"阵容共鸣 {cov.get('teams_resonance_covered', 0)}",
    ]
    return "\n".join(lines)


def run_self_test() -> int:
    """端到端自检：合成观测 → 聚合 → 校验 → 重新读取 → 确定性比对。"""
    records = [
        {
            "species": "甲",
            "form_uid": "u1",
            "family_id": "family_1",
            "types": ["water", "fairy"],
            "skills": ["D", "C", "B", "A"],
            "lead": True,
            "pick": 10,
            "team": ["甲", "乙", "丙"],
            "team_weight": 1,
            "nature": "固执",
            "ivs": [10, 10, 0, 0, 10, 0],
            "resonance": "愿力强化",
            "game_uid": "g1",
            "fold": 1,
        },
        {
            "species": "甲",
            "form_uid": "u1",
            "family_id": "family_1",
            "types": ["water", "fairy"],
            "skills": ["A", "E"],
            "pick": 5,
            "team": ["甲", "乙", "丙"],
            "team_weight": 0,
            "nature": "固执",
            "ivs": [10, 10, 0, 0, 0, 0],
            "resonance": "愿力强化",
            "game_uid": "g1",
            "fold": 1,
        },
        {
            "species": "乙",
            "form_uid": "u2",
            "family_id": "family_1",
            "types": ["water"],
            "skills": ["A", "E"],
            "pick": 5,
            "team": ["甲", "乙", "丙"],
            "team_weight": 0,
            "nature": "胆小",
            "ivs": [0, 0, 0, 0, 10, 10],
            "resonance": "愿力强化",
            "game_uid": "g1",
            "fold": 1,
        },
        {
            "species": "丙",
            "form_uid": "u3",
            "family_id": "family_2",
            "types": ["grass"],
            "skills": [],
            "pick": 0,
            "team": ["甲", "乙", "丙"],
            "team_weight": 0,
            "nature": "平和",
            "ivs": [10, 0, 0, 10, 10, 0],
            "resonance": "愿力强化",
            "game_uid": "g1",
            "fold": 1,
        },
        {
            "species": "丁",
            "form_uid": "u4",
            "family_id": "family_9",
            "types": ["fire"],
            "skills": ["F"],
            "pick": 1,
            "team": ["丁", "甲"],
            "team_weight": 1,
            "nature": "开朗",
            "ivs": [0, 0, 0, 0, 10, 0],
            "game_uid": "g2",
            "fold": 2,
        },
    ]
    catalog = {
        "甲": {"form_uid": "u1", "family_id": "family_1", "types": ["water", "fairy"], "pokedex_no": 1},
        "乙": {"form_uid": "u2", "family_id": "family_1", "types": ["water"], "pokedex_no": 2},
        "丙": {"form_uid": "u3", "family_id": "family_2", "types": ["grass"], "pokedex_no": 3},
        "丁": {"form_uid": "u4", "family_id": "family_9", "types": ["fire"], "pokedex_no": 4},
    }
    obs = [
        Observation(
            species=r["species"],
            form_uid=r.get("form_uid"),
            skills=r["skills"],
            family_id=r["family_id"],
            types=r["types"],
            nature=r.get("nature"),
            ivs=r.get("ivs"),
            resonance=r.get("resonance"),
            weight=1,
            pick=r["pick"],
            lead_count=1 if r.get("lead") else 0,
            team=r.get("team", []),
            team_weight=int(r.get("team_weight", 0)),
            game_uid=r.get("game_uid"),
            fold=r.get("fold"),
        )
        for r in records
    ]
    kwargs = dict(
        season_id=3,
        season_name="S3",
        segment="rank:top1000",
        source_kind="self_test",
        source_rows=len(obs),
        shrinkage_k=DEFAULT_K,
        min_samples=2,
        generated_at="2026-10-18T00:00:00+00:00",
        window="selftest",
        split_label="exclude_fold=0",
        min_composition_samples=1,
    )
    bundle = build_bundle(obs, catalog, **kwargs)
    errors = validate_bundle(bundle)
    if errors:
        print("自检失败：\n" + "\n".join(errors), file=sys.stderr)
        return 1

    assert bundle["species"]["丙"]["n"] == 0, "图鉴回填物种应为 0 样本"
    assert bundle["species"]["甲"]["skill_share"]["A"] == 1.0, "甲两条记录都带 A"
    assert bundle["families"]["family_1"]["n"] == 3, "family_1 应聚合 3 条"
    assert bundle["global"]["skill_share"]["A"] == round(3 / 4, 6)
    assert bundle["teams"]["templates"], "队伍模板非空"
    assert bundle["coverage"]["species_global_only"] == 2, "丙/丁只能回全局层"
    builds_jia = bundle["species"]["甲"]["builds"]
    assert any(b["skills"] == ["D", "C", "B", "A"] for b in builds_jia), "组建必须保留技能栏号位顺序"
    assert not any(b["skills"] == ["A", "B", "C", "D"] for b in builds_jia), "不得按名称排序"
    # v2：配置先验 / 阵容条件先验 / 切分标签
    assert bundle["species"]["甲"]["natures"] == {"固执": 1.0}, "性格分布按裸名聚合"
    assert len(bundle["species"]["甲"]["iv_patterns"]) == 2, "个体加点组合保留两种"
    assert bundle["species"]["甲"]["resonance"]["愿力强化"] == 1.0
    assert bundle["species"]["甲"]["iv_stat_share"]["hp"]["10"] == 1.0
    assert bundle["source"]["split"] == "exclude_fold=0"
    tpl_sig = ("丙", "乙", "甲")
    assert bundle["teams"]["templates"], "队伍模板非空"
    tpl = next(t for t in bundle["teams"]["templates"] if tuple(t["species"]) == tpl_sig)
    assert tpl["composition_key"], "composition_key 应由 form_uid 排序连接"
    assert tpl["leads"] == {"甲": 1.0}, "首发分布来自 lead 标记"
    assert tpl["resonances"] == {"愿力强化": 1.0}, "阵容共鸣来自 team_weight 记录"
    assert tpl["members"]["甲"]["natures"] == {"固执": 1.0}, "阵容内单宠条件性格"
    assert "A" in tpl["members"]["甲"]["skill_share"]
    assert bundle["coverage"]["natures_covered"] == 4
    assert bundle["coverage"]["ivs_covered"] == 4
    assert bundle["coverage"]["resonance_covered"] == 3
    assert bundle["coverage"]["compositions_covered"] >= 1
    assert bundle["coverage"]["leads_covered"] >= 1
    assert bundle["coverage"]["teams_resonance_covered"] >= 1

    # v1 兼容校验：去掉 v2 字段并把版本号改回 v1 仍应通过校验
    v1_bundle = json.loads(json.dumps(bundle))
    v1_bundle["schema_version"] = SCHEMA_VERSION_V1
    assert not validate_bundle(v1_bundle), "v1 schema_version 应被兼容接受"

    # 非法个体域应被拒绝
    bad_bundle = json.loads(json.dumps(bundle))
    bad_bundle["species"]["甲"]["iv_patterns"][0]["ivs"] = [10, 10, 10, 10, 0, 0]
    assert validate_bundle(bad_bundle), "非法个体组合应被校验拒绝"

    with tempfile.TemporaryDirectory() as tmp:
        p1 = Path(tmp) / "a.json"
        p2 = Path(tmp) / "b.json"
        write_bundle(bundle, p1)
        write_bundle(build_bundle(obs, catalog, **kwargs), p2)
        if p1.read_bytes() != p2.read_bytes():
            print("自检失败：同输入两次导出不是逐字节一致", file=sys.stderr)
            return 1
        loaded = json.loads(p1.read_text(encoding="utf-8"))
        assert not validate_bundle(loaded)

    print("自检通过：聚合 / 回填 / v2 先验 / 校验 / 确定性 均正常")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="先验包导出器（ADR-141 / ADR-531）")
    src = parser.add_mutually_exclusive_group()
    src.add_argument("--sqlite", type=Path, help="统计库（pet_usage_stats / pet_common_builds）")
    src.add_argument("--records", type=Path, help="逐条观测 JSONL/JSON")
    src.add_argument("--check", type=Path, help="校验已有先验包（兼容 v1/v2）")
    src.add_argument("--self-test", action="store_true", help="运行端到端自检")

    parser.add_argument("--out", type=Path, default=Path("assets/prior/prior_bundle_v2.json"))
    parser.add_argument("--season", type=int, default=None)
    parser.add_argument("--season-name", default="")
    parser.add_argument("--segment", default=None, help="段位/分组键（统计表 segment 原值）")
    parser.add_argument("--k", type=float, default=DEFAULT_K, dest="shrinkage_k")
    parser.add_argument("--min-samples", type=int, default=DEFAULT_MIN_SAMPLES)
    parser.add_argument(
        "--min-composition-samples",
        type=int,
        default=MIN_COMPOSITION_SAMPLES,
        help="队伍模板输出成员条件先验所需的最少样本数",
    )
    parser.add_argument(
        "--exclude-fold",
        type=int,
        default=None,
        help="按局排除指定 fold 的记录（OOF；records 每条必须带 fold 字段）",
    )
    parser.add_argument("--split", default="", help="切分口径标签（写入 source.split）")
    parser.add_argument("--generated-at", default=None, help="固定生成时间（测试/复现用）")
    parser.add_argument("--window", default="", help="时间窗描述（审计用）")
    args = parser.parse_args(argv)

    if args.self_test:
        return run_self_test()

    if args.check:
        bundle = json.loads(args.check.read_text(encoding="utf-8"))
        errors = validate_bundle(bundle)
        if errors:
            print(f"校验失败（{len(errors)} 项）：", file=sys.stderr)
            for err in errors:
                print(f"  - {err}", file=sys.stderr)
            return 1
        print(summarize(bundle))
        print("校验通过")
        return 0

    generated_at = args.generated_at or now_iso()
    catalog: dict[str, dict[str, Any]] = {}

    if args.sqlite:
        if args.exclude_fold is not None:
            print(
                "--exclude-fold 只支持 --records（sqlite 统计表无逐局 fold，禁止把聚合统计当 OOF）",
                file=sys.stderr,
            )
            return 1
        if not args.sqlite.exists():
            print(f"库不存在: {args.sqlite}", file=sys.stderr)
            return 1
        conn = sqlite3.connect(str(args.sqlite))
        try:
            season = args.season
            if season is None:
                row = conn.execute("SELECT MAX(season_id) FROM pet_usage_stats").fetchone()
                season = row[0] if row and row[0] is not None else None
            observations, catalog, _ = load_sqlite(conn, season, args.segment)
        finally:
            conn.close()
        source_kind = "sqlite"
    elif args.records:
        observations = load_records(args.records)
        # records 自带 meta；图鉴从记录里反推（图鉴回填请配 --catalog 或走 sqlite 模式）
        for obs in observations:
            if obs.species not in catalog and (obs.family_id or obs.types):
                catalog[obs.species] = {
                    "form_uid": obs.form_uid,
                    "family_id": obs.family_id,
                    "types": obs.types,
                    "pokedex_no": None,
                }
        source_kind = "records"
        season = args.season
    else:
        parser.print_help()
        return 1

    if args.exclude_fold is not None:
        missing = sum(1 for o in observations if o.fold is None)
        if missing:
            print(
                f"--exclude-fold 需要每条 record 带 fold 字段（缺失 {missing} 条；"
                "禁止静默保留无法判定切分的记录）",
                file=sys.stderr,
            )
            return 1
        observations = [o for o in observations if o.fold != args.exclude_fold]

    if not observations:
        print("没有可用观测：先导出一批真实对局或统计聚合", file=sys.stderr)
        return 1

    split_label = args.split or (
        f"exclude_fold={args.exclude_fold}" if args.exclude_fold is not None else ""
    )
    bundle = build_bundle(
        observations,
        catalog,
        season_id=season,
        season_name=args.season_name or (f"S{season}" if season is not None else ""),
        segment=args.segment or "",
        source_kind=source_kind,
        source_rows=len(observations),
        shrinkage_k=args.shrinkage_k,
        min_samples=args.min_samples,
        generated_at=generated_at,
        window=args.window,
        split_label=split_label,
        min_composition_samples=args.min_composition_samples,
    )
    errors = validate_bundle(bundle)
    if errors:
        print(f"内部校验失败（{len(errors)} 项），未写出：", file=sys.stderr)
        for err in errors[:20]:
            print(f"  - {err}", file=sys.stderr)
        return 1

    write_bundle(bundle, args.out)
    print(summarize(bundle))
    print(f"已写出 {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
