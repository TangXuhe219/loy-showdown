"""横幅时间线构建（B3-3；语义基准 = Android `BannerTimelineBuilder` + `OfflineAnalyzer.appendBannerDedup`）。

职责（与 Android 逐条对应）：
1. **blocks → 区域文本**：Android 的 OCR 引擎直接产出合成文本；PC 侧 stage2 落的是逐文本框
   `blocks[]`，本模块按「top 分行（行高归并）→ 行内按 left 排序 → `\\n` 连接」合成等价文本
   ——此步为 PC 链适配（Android 无此步），登记于实施记录 §九。
2. **文本 → 事件**：交 `banner_parse.parse`（Android 解析器语义），`Unknown(droppedAsNoise=true)`
   ⇒ **不落盘**（Android `parseBannerFromText` 同语义）。
3. **事件行构造**：`side` 大写 / `event` PascalCase / `raw` 原文 / `detail` 键域按事件类型
   （Switch: playerName+pet；UseSkill: pet+star+skillName+isCounter；TraitEffect: traitName；
   Unknown: raw）/ `petResolved` / `confidence`（逐框置信均值 0~1，无框 ⇒ null）。
4. **相邻窗口去重**：签名 `event|side|primary` 与上一候选相同且 Δt ≤ 700ms ⇒ 丢弃
   （Android `BANNER_DEDUP_WINDOW_MS = 700`；primary 按类型取 skillName/pet/traitName/raw）。

合规：✅ 符合 L1-016（口径对齐 Android 基准）、L1-019（噪声丢弃显式计数不静默）、
      L2-004（可脱机单测）、L2-008（单组件 ≤200 行）。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional, Sequence

from . import banner_parse, ndjson_schema

#: 事件名全集（PascalCase，= Android BattleEvent 实现类名；解析器产出即这些值）。
#: 漂移守护：`ndjson_schema.VISUAL_EVENT_TO_KIND` 的键（归一映射真相源）必须是本集子集——
#: 若真相源侧新增/改名事件而本处未同步，import 期即炸（T-7 判据先例 = visual_event_export
#: 的「漂移守护 assert」；TraitEffect/Surrendered/Unknown 现无映射属已知口径，落 unknown）。
EVENT_NAMES: tuple[str, ...] = ("Switch", "UseSkill", "TraitEffect", "Surrendered", "Unknown")
assert set(ndjson_schema.VISUAL_EVENT_TO_KIND) <= set(EVENT_NAMES), (
    "ndjson_schema.VISUAL_EVENT_TO_KIND 出现本链未实现的事件名，须同步 banner_parse/banner_timeline"
)

#: 相邻窗口去重窗宽（ms；= Android OfflineAnalyzer.BANNER_DEDUP_WINDOW_MS）
BANNER_DEDUP_WINDOW_MS = 700

#: analysis_rec bannerSequence 元素的 detail 键（按事件类型的写出域；schema §detail）
_DETAIL_NULL_KEYS: dict[str, tuple[str, ...]] = {
    "Switch": ("playerName", "pet"),
    "UseSkill": ("pet", "star", "skillName", "isCounter"),
    "TraitEffect": ("traitName",),
    "Unknown": ("raw",),
    "Surrendered": (),
}


@dataclass
class BannerDedup:
    """相邻窗口横幅去重器（有状态；语义逐条对齐 Android `appendBannerDedup`）。"""

    last_sig: Optional[str] = None
    last_t_ms: int = field(default=-1 << 62)
    dropped: int = 0

    def accept(self, candidate: dict[str, Any]) -> bool:
        """返回是否接受该候选（与上一候选同签名且落窗内 ⇒ 丢弃并计数）。"""
        t_ms = int(candidate.get("tMs") or 0)
        sig = banner_signature(candidate)
        same_window = sig == self.last_sig and 0 <= t_ms - self.last_t_ms <= BANNER_DEDUP_WINDOW_MS
        self.last_sig = sig
        self.last_t_ms = t_ms
        if same_window:
            self.dropped += 1
            return False
        return True


def banner_signature(banner: dict[str, Any]) -> str:
    """事件语义签名（primary 按类型取关键 detail 字段；对齐 Android `bannerSignature`）。

    Switch 的 primary 在 `pet` 未解析时回退 `raw`：Android 运行态有首发面板候选 ⇒ pet 恒可解析，
    本链候选恒空 ⇒ pet 恒 None；若直接取空串，同侧 700ms 内两条**不同**换人横幅会被误去重
    （2026-09-20 名字口径核验时发现，CORR-RECOG-010 补充口径同批登记）。
    """
    event = str(banner.get("event") or "")
    side = str(banner.get("side") or "")
    detail = banner.get("detail") if isinstance(banner.get("detail"), dict) else {}
    if event == "Switch":
        primary = str(detail.get("pet") or "") or str(banner.get("raw") or "")
    else:
        primary = {
            "UseSkill": detail.get("skillName", ""),
            "TraitEffect": detail.get("traitName", ""),
        }.get(event, banner.get("raw", ""))
    return f"{event}|{side}|{primary}"


def blocks_to_text(blocks: Sequence[dict[str, Any]]) -> str:
    """逐文本框 → 区域文本（top 分行 → 行内按 left 排序 → `\\n` 连接；见模块头适配说明）。"""
    boxes = [
        (int(b.get("top", 0)), int(b.get("left", 0)), int(b.get("height", 0)), str(b.get("text", "")))
        for b in blocks
        if str(b.get("text", "")).strip()
    ]
    if not boxes:
        return ""
    boxes.sort(key=lambda item: (item[0], item[1]))
    lines: list[list[str]] = []
    line_tops: list[int] = []
    for top, left, height, text in boxes:
        placed = False
        for index, line_top in enumerate(line_tops):
            # 行归并：当前框 top 与既有行首框 top 的差距不超过行高的一半（小字号碎框并入同行）
            if abs(top - line_top) <= max(height, 1) / 2:
                lines[index].append((left, text))
                placed = True
                break
        if not placed:
            line_tops.append(top)
            lines.append([(left, text)])
    rendered = ["".join(text for _, text in sorted(line)) for line in lines]
    return "\n".join(rendered).strip()


def mean_confidence(blocks: Sequence[dict[str, Any]]) -> Optional[float]:
    """逐框置信均值（0~1；Android RegionOcr.confidence 同语义；无框 ⇒ None）。"""
    scores = [float(b.get("confidence", 0)) / 100.0 for b in blocks if b.get("confidence") is not None]
    if not scores:
        return None
    return round(sum(scores) / len(scores), 6)


def banner_row(
    event: banner_parse.BannerEvent, *, t_ms: int, blocks: Sequence[dict[str, Any]]
) -> dict[str, Any]:
    """解析结果 → analysis_rec bannerSequence 元素（键域 / null 语义对齐 Android Builder）。"""
    detail: dict[str, Any] = {}
    for key in _DETAIL_NULL_KEYS.get(event.name, ()):  # 键域随类型；未填充写 null（键存在）
        detail[key] = None
    if event.name == "Switch":
        detail["playerName"] = event.player_name
        detail["pet"] = event.pet
    elif event.name == "UseSkill":
        detail["pet"] = event.pet
        detail["star"] = event.star
        detail["skillName"] = event.skill_name
        detail["isCounter"] = event.is_counter
    elif event.name == "TraitEffect":
        detail["traitName"] = event.trait_name
    elif event.name == "Unknown":
        detail["raw"] = event.raw
    row: dict[str, Any] = {
        "side": event.side,
        "event": event.name,
        "raw": event.raw,
        "detail": detail,
        "tMs": int(t_ms),
        "petResolved": event.pet_resolved,
        "confidence": mean_confidence(blocks),
    }
    return row
