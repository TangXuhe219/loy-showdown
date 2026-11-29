"""横幅文本解析器（B3-3 纯逻辑；**语义基准 = Android `BattleBannerParser.kt`**，非 TS 运行态）。

移植范围（逐条对齐 Kotlin，分叉处以 Kotlin 为准；ADR-041 §8.4 / Z-10 口径分叉登记在案）：
- **S0 句式白名单**：`使出了/召唤了/特性/力竭/逃跑/投降`（**严禁加 `应对`**，Kotlin 契约注释原文）；
- **G4 按行拆分**：逐行尝试，取首个非噪声结果；
- **G5 字段净化**：技能段按 `!` 分段、剥离「应对」类别前缀与星级 OCR 变体；
- **G6 模糊匹配**：精灵名后缀匹配放宽到编辑距离 ≤1（本链无首发面板映射 ⇒ 候选列表恒空、
  `pet=null`，接口保留与 Android 同形，供未来注入映射）；
- **繁→简折叠**：白名单判定与标记定位跑在**折叠副本**上，展示字段恒为 OCR 原文。
  折叠表**不复制**：运行时解析单一真相源 `core/battle-ai/src/text_normalize.rs` 的
  `TRAD_TO_SIMP` 生成产物表（L1-016/L1-018；解析失败 ⇒ 显式抛，禁静默降级，L1-019）。

侧别由横幅区域 key 决定（`ally_*` → MY、`enemy_*` → ENEMY），与 Android `my_skill_banner → MY`
同语义（PC 区域 key 首词为 ally）。

合规：✅ 符合 L1-003（纯逻辑）、L1-016（口径对齐 Kotlin 基准、折叠表单一真相源）、
      L1-019（解析失败不静默）、L2-004（可脱机单测）、L2-008（单组件 ≤200 行）。
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional, Sequence

from . import InputError
from .text_fold import fold

# ---- 句法常量（值对齐 BattleBannerParserContract，基准注释见该文件；TS 运行态不作基准）----
SKILL_MARKER = "使出了"
SUMMON_MARKER = "召唤了"
COUNTER_MARKER = "应对"
#: S0 白名单（顺序：长标记在前；「力竭」为句式预留，只过白名单不解析）
BANNER_MARKERS: tuple[str, ...] = (SKILL_MARKER, SUMMON_MARKER, "特性", "力竭", "逃跑", "投降")
#: 星级前缀（含 OCR 变体；对齐 Kotlin STAR_PREFIX 正则）
STAR_PREFIX = re.compile(r"^\s*[★食☆*冷會ォ]\s*(\d+)")
#: 特性句式（正则跑在原文上，traitName 保留 OCR 原文；对齐 Kotlin）
TRAIT_PATTERN = re.compile(r"^特性[:：]\s*(.+)$")


def normalize(text: str) -> str:
    """归一化（对齐 Kotlin `normalize`）：空白折叠、全角 `！`→半角、吸收实测 OCR 误识。"""
    return (
        re.sub(r"[\s\u00A0]+", " ", text).strip().replace("！", "!").replace("使便出了", SKILL_MARKER).replace("便出了", SKILL_MARKER)
    )


# ---- 事件模型（字段语义 = BattleBannerParserContract sealed interface）----


@dataclass(frozen=True)
class PetRef:
    """被映射的精灵（与 Android PetRef 同形；本链无首发面板 ⇒ 恒由空候选构造）。"""

    pet_name: str
    display_name: Optional[str] = None
    form_id: str = ""

    @property
    def label(self) -> str:
        return self.display_name if (self.display_name or "").strip() else self.pet_name

    @property
    def candidate_names(self) -> tuple[str, ...]:
        names: list[str] = []
        if (self.display_name or "").strip():
            names.append(self.display_name)  # type: ignore[arg-type]
        if self.pet_name.strip() and self.pet_name != self.label:
            names.append(self.pet_name)
        return tuple(names)


@dataclass(frozen=True)
class BannerEvent:
    """解析结果：`name` = PascalCase 事件名（对齐 Kotlin 实现类名）。"""

    name: str  # Switch / UseSkill / TraitEffect / Surrendered / Unknown
    side: str  # MY / ENEMY（大写；analysis_rec 层口径）
    raw: str
    dropped_as_noise: bool = False
    player_name: Optional[str] = None
    pet: Optional[str] = None  # PetRef.label（映射结果），未映射 None
    star: Optional[int] = None
    skill_name: Optional[str] = None
    is_counter: bool = False
    trait_name: Optional[str] = field(default=None)

    @property
    def pet_resolved(self) -> bool:
        return self.pet is not None


def parse(side: str, raw: str) -> BannerEvent:
    """解析一条横幅区域文本（G4：逐行尝试，取首个非噪声结果；对齐 Kotlin `parse`）。"""
    for line in split_lines(raw):
        event = parse_line(side, line)
        if not (event.name == "Unknown" and event.dropped_as_noise):
            return event
    return BannerEvent(name="Unknown", side=side, raw=raw, dropped_as_noise=True)


def parse_line(side: str, raw: str) -> BannerEvent:
    """解析单行（分支顺序对齐 Kotlin `parseLine`：投降 → 特性 → 技能 → 换人 → Unknown）。"""
    text = normalize(raw)
    if not text:
        return BannerEvent(name="Unknown", side=side, raw=raw, dropped_as_noise=True)
    folded = fold(text)
    if not any(marker in folded for marker in BANNER_MARKERS):
        return BannerEvent(name="Unknown", side=side, raw=raw, dropped_as_noise=True)
    if "对手" in folded and ("逃跑" in folded or "投降" in folded):
        return BannerEvent(name="Surrendered", side=side, raw=raw)
    trait = TRAIT_PATTERN.match(text)
    if trait:
        return BannerEvent(name="TraitEffect", side=side, raw=raw,
                           trait_name=trait.group(1).strip() or None)
    skill_idx = folded.find(SKILL_MARKER)
    if skill_idx >= 0:
        before = text[:skill_idx].strip()
        star, rest = strip_star_prefix(text[skill_idx + len(SKILL_MARKER):])
        segs = [seg.strip().rstrip("。.") for seg in rest.split("!")]
        segs = [seg for seg in segs if seg]
        is_counter = bool(segs) and fold(segs[0]) == COUNTER_MARKER
        skill_name = next((seg for seg in reversed(segs) if fold(seg) != COUNTER_MARKER), None)
        return BannerEvent(name="UseSkill", side=side, raw=raw, pet=resolve_pet(before),
                           star=star, skill_name=skill_name or None, is_counter=is_counter)
    summon_idx = folded.find(SUMMON_MARKER)
    if summon_idx >= 0:
        player = text[:summon_idx].strip()
        pet_text = text[summon_idx + len(SUMMON_MARKER):].rstrip("!。.")
        return BannerEvent(name="Switch", side=side, raw=raw,
                           player_name=player or None, pet=resolve_pet(pet_text))
    return BannerEvent(name="Unknown", side=side, raw=raw, dropped_as_noise=False)


def strip_star_prefix(text: str) -> tuple[Optional[int], str]:
    """剥离「★N」星级前缀（含 OCR 变体；对齐 Kotlin `stripStarPrefix`）。"""
    matched = STAR_PREFIX.match(text)
    if not matched:
        return None, text
    return int(matched.group(1)), text[matched.end():]


def split_lines(raw: str) -> list[str]:
    """按行拆分（兼容 \\n / \\r\\n / \\r），去空白与空行（对齐 Kotlin `splitLines`）。"""
    return [line.strip() for line in re.split(r"[\n\r]", raw) if line.strip()]


def resolve_pet(name_text: str, side_pets: Sequence[PetRef] = (), other_pets: Sequence[PetRef] = ()) -> Optional[str]:
    """横幅名反查精灵（本侧优先、对侧兜底；返回 `PetRef.label` 或 None；对齐 Kotlin `resolvePet`）。"""
    if not name_text:
        return None
    pet = resolve_among(name_text, side_pets) or resolve_among(name_text, other_pets)
    return pet.label if pet is not None else None


def resolve_among(name_text: str, pets: Sequence[PetRef]) -> Optional[PetRef]:
    """后缀精确匹配优先，其次后缀编辑距离 ≤1；同级取候选名更长者（对齐 Kotlin `resolveAmong`）。"""
    best: Optional[tuple[int, int, PetRef]] = None
    for pet in pets:
        for name in pet.candidate_names:
            score = match_score(name_text, name)
            if score is None:
                continue
            key = (score, len(name))
            if best is None or key > (best[0], best[1]):
                best = (score, len(name), pet)
    return best[2] if best is not None else None


def match_score(name_text: str, candidate: str) -> Optional[int]:
    """匹配档位：2=后缀精确；1=后缀编辑距离 ≤1；None=不匹配（对齐 Kotlin `matchScore`，折叠后比对）。"""
    if not candidate.strip() or len(name_text) < len(candidate):
        return None
    name, candidate_name = fold(name_text), fold(candidate)
    if name.endswith(candidate_name):
        return 2
    if len(candidate_name) < 2:
        return None
    return 1 if levenshtein_at_most_1(name[-len(candidate_name):], candidate_name) else None


def levenshtein_at_most_1(a: str, b: str) -> bool:
    """编辑距离是否 ≤1（提前剪枝；对齐 Kotlin `levenshteinAtMost1`）。"""
    if a == b:
        return True
    short, long = (a, b) if len(a) <= len(b) else (b, a)
    if len(long) - len(short) > 1:
        return False
    if len(long) == len(short):
        diff = 0
        for left, right in zip(short, long):
            if left != right:
                diff += 1
                if diff > 1:
                    return False
        return True
    skip = 0
    i = j = 0
    while i < len(short) and j < len(long):
        if short[i] == long[j]:
            i += 1
            j += 1
        else:
            skip += 1
            j += 1
            if skip > 1:
                return False
    return True


def region_side(region_key: str) -> str:
    """横幅区域 key → 侧别（ally→MY / enemy→ENEMY；battle7 前缀同规则；未知 key ⇒ 抛）。"""
    if "ally" in region_key:
        return "MY"
    if "enemy" in region_key:
        return "ENEMY"
    raise InputError(f"横幅区域 key 无法判定侧别：{region_key!r}（期望 ally_* / enemy_*）")
