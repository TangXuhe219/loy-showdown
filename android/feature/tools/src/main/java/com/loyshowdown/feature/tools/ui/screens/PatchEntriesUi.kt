package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.feature.tools.viewmodel.PetVersionAdjustmentsViewModel

/**
 * 版本调整公告条目呈现工具（ADR-056）——时间线页与精灵详情页区块共用的纯派生逻辑。
 *
 * 呈现口径（用户拍板，与 Web 同语义）：
 * ① 技能条目分散：技能改动条目按学习面归属分散到可习得精灵（命中判定由消费方传入
 *    形态名集合 + 技能名集合完成，见 [entryMatches]);
 * ② 精灵级汇总：同精灵多形态条目汇总一个列表，完全相同的改动合并一行 + 形态并列备注
 *    （[aggregateRows]）。
 *
 * 方向色契约（设计令牌 L1-007/008）：
 * 增强 = Success 绿 ▲ ｜ 削弱 = Error 红 ▼ ｜ 混合 = Warning 橙 ⇅ ｜ 新增 = Info 蓝 ＋ ｜ 调整 = TextSecondary 灰 ·
 *
 * ✅ 符合 L1-003（UI 零业务逻辑，纯展示派生）、L1-016（呈现规则单点实现）
 */

/** 合并后的展示行：代表条目 + 合并组覆盖的形态名列表（并列备注用）。 */
data class PatchEntryRowUi(
    val key: String,
    val entry: PetVersionAdjustmentsViewModel.PatchEntryItem,
    val forms: MutableList<String>,
)

/** 版本分组（保序：服务端已按 effective_date/version 倒序）。 */
data class PatchVersionGroupUi(
    val version: String,
    val date: String,
    val rows: List<PatchEntryRowUi>,
)

/** 时间线分组桶：精灵组（标题=精灵名）+ 技能/机制伪组。 */
data class PatchTimelineGroupUi(
    val key: String,
    val title: String,
    val entries: List<PetVersionAdjustmentsViewModel.PatchEntryItem>,
)

/** 批次展示分组（引用层：标题可跳公告原文，ADR-056 §十三）。 */
data class PatchBatchDisplayUi(
    val key: String,
    val noteTitle: String,
    val sourceUrl: String,
    val version: String,
    val date: String,
    val entries: MutableList<PetVersionAdjustmentsViewModel.PatchEntryItem>,
)

/** 赛季展示分段（S{ id } 赛季名；seasonId = null 时为尾部「未归属」兜底段）。 */
data class PatchSeasonDisplayUi(
    val seasonId: Long?,
    val seasonName: String?,
    val batches: MutableList<PatchBatchDisplayUi>,
)

/** 三级展示分组：赛季 → 批次 → 条目（保序；未归属赛季排尾部）。 */
fun groupForDisplay(
    entries: List<PetVersionAdjustmentsViewModel.PatchEntryItem>,
): List<PatchSeasonDisplayUi> {
    val seasonIndex = LinkedHashMap<String, PatchSeasonDisplayUi>()
    for (e in entries) {
        val seasonKey = e.seasonId?.toString() ?: ""
        val season = seasonIndex.getOrPut(seasonKey) {
            PatchSeasonDisplayUi(e.seasonId, e.seasonName, mutableListOf())
        }
        val batch = season.batches.find { it.key == e.noteId }
        if (batch == null) {
            season.batches.add(
                PatchBatchDisplayUi(
                    key = e.noteId,
                    noteTitle = e.noteTitle,
                    sourceUrl = e.sourceUrl,
                    version = e.version,
                    date = e.effectiveDate.take(10),
                    entries = mutableListOf(e),
                ),
            )
        } else {
            batch.entries.add(e)
        }
    }
    val assigned = seasonIndex.values.filter { it.seasonId != null }
    val unassigned = seasonIndex.values.filter { it.seasonId == null }
    return assigned + unassigned
}

/** 规则②：同精灵条目聚合——entryType/skill/trait/field/old/new/content/direction 全同 → 合并一行。 */
fun aggregatePatchRows(
    entries: List<PetVersionAdjustmentsViewModel.PatchEntryItem>,
): List<PatchEntryRowUi> {
    val map = LinkedHashMap<String, PatchEntryRowUi>()
    for (e in entries) {
        val key = listOf(
            e.entryType, e.skillName, e.traitName, e.field,
            e.oldValue, e.newValue, e.content, e.direction,
        ).joinToString("\u0001")
        val hit = map[key]
        if (hit != null) {
            if (e.formName.isNotEmpty() && !hit.forms.contains(e.formName)) {
                hit.forms.add(e.formName)
            }
        } else {
            map[key] = PatchEntryRowUi(
                key = key,
                entry = e,
                forms = if (e.formName.isNotEmpty()) mutableListOf(e.formName) else mutableListOf(),
            )
        }
    }
    return map.values.toList()
}

/** 按版本分组（组内做规则②聚合）。 */
fun groupPatchByVersion(
    entries: List<PetVersionAdjustmentsViewModel.PatchEntryItem>,
): List<PatchVersionGroupUi> {
    val buckets = LinkedHashMap<String, MutableList<PetVersionAdjustmentsViewModel.PatchEntryItem>>()
    val dates = HashMap<String, String>()
    for (e in entries) {
        buckets.getOrPut(e.version) { mutableListOf() }.add(e)
        dates.putIfAbsent(e.version, e.effectiveDate)
    }
    return buckets.map { (version, list) ->
        PatchVersionGroupUi(
            version = version,
            date = (dates[version] ?: "").take(10),
            rows = aggregatePatchRows(list),
        )
    }
}

/** 时间线分组：pet_name 非空按精灵分组；无归属技能条目 → 「技能调整」；机制 → 「全局机制」。 */
fun groupPatchForTimeline(
    entries: List<PetVersionAdjustmentsViewModel.PatchEntryItem>,
): List<PatchTimelineGroupUi> {
    val byPet = LinkedHashMap<String, MutableList<PetVersionAdjustmentsViewModel.PatchEntryItem>>()
    val skillBucket = mutableListOf<PetVersionAdjustmentsViewModel.PatchEntryItem>()
    val mechanismBucket = mutableListOf<PetVersionAdjustmentsViewModel.PatchEntryItem>()
    for (e in entries) {
        when {
            e.petName.isNotEmpty() -> byPet.getOrPut(e.petName) { mutableListOf() }.add(e)
            e.entryType == "skill" -> skillBucket.add(e)
            else -> mechanismBucket.add(e)
        }
    }
    val out = byPet.map { (name, es) -> PatchTimelineGroupUi(key = "pet:$name", title = name, entries = es) }
    return buildList {
        addAll(out)
        if (skillBucket.isNotEmpty()) {
            add(PatchTimelineGroupUi(key = "skills", title = "技能调整", entries = skillBucket))
        }
        if (mechanismBucket.isNotEmpty()) {
            add(PatchTimelineGroupUi(key = "mechanism", title = "全局机制", entries = mechanismBucket))
        }
    }
}

/** 命中判定（规则①）：pet_name 命中形态名集合，或 skill_name 命中技能池并集；机制条目不归属。 */
fun entryMatches(
    entry: PetVersionAdjustmentsViewModel.PatchEntryItem,
    formNames: Set<String>,
    skillNames: Set<String>,
): Boolean {
    if (entry.entryType == "mechanism") return false
    if (entry.petName.isNotEmpty() && formNames.contains(entry.petName)) return true
    if (entry.skillName.isNotEmpty() && skillNames.contains(entry.skillName)) return true
    return false
}

/** 方向 → 展示三元组（着色 / 前缀符号 / 标签），色取设计令牌（v1.11 Info 蓝）。 */
@Composable
fun directionStyle(direction: String): Triple<Color, String, String> = when (direction) {
    "buff" -> Triple(LoyThemeColors.Success, "▲", "增强")
    "nerf" -> Triple(LoyThemeColors.Error, "▼", "削弱")
    "mixed" -> Triple(LoyThemeColors.Warning, "⇅", "混合")
    "new" -> Triple(LoyThemeColors.Info, "＋", "新增")
    else -> Triple(LoyThemeColors.TextSecondary, "·", "调整")
}
