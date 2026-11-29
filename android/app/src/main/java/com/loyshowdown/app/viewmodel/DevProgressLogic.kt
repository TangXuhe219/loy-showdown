package com.loyshowdown.app.viewmodel

import com.loyshowdown.core.data.model.AnnouncementRecord
import java.time.Instant

/**
 * 公告弹窗纯逻辑（ADR-079 起步，ADR-424 语义变更：「所有新公告都弹」）。
 *
 * 与 Web `devProgress.ts` 逐函数同构（哈希/指纹/展示条目/取最新/未读队列/迁移种子/容量淘汰），
 * 两端契约一致；纯函数无 Android 依赖，可独立单测（[DevProgressLogicTest]）。
 *
 * 当前语义（2026-11-28 用户拍板，取代 ADR-079「仅『开发进度』标签弹」）：
 * - 弹窗候选 = **全部公告**（不再按标签过滤）；
 * - 已读 = 指纹集合（`<id>:<内容哈希>`，见 [fingerprintOf]），关闭即记已读；
 * - 每次启动取「最新一条未读」弹出（一进程一条；其余未读下次启动依次消化）；
 * - 管理端编辑公告正文 → 内容哈希变化 → 指纹变化 → 视为未读重弹一次；
 * - 存量迁移（见 [migrateSeenFingerprints]）：旧单槽已读记录升级为集合，
 *   迁移当时除最新一条外的全部公告记已读（旧单槽指纹一并入集）。
 *
 * ✅ 符合 L2-004（核心逻辑可脱离平台独立单测）、L2-008（单一职责）
 */
internal object DevProgressLogic {

    /** 已读指纹集合容量上限（存储为 \n 分隔串，超限淘汰最旧）。 */
    const val SEEN_CAP = 200

    /**
     * 内容哈希 = String.hashCode（与 Web contentHash 的 Math.imul 实现逐位一致；
     * 输入 = title + '\n' + content + '\n' + 各条目 content 拼接，两端拼接序相同）。
     */
    fun contentHashOf(s: String): Int = s.hashCode()

    /** 关闭指纹 `<id>:<内容哈希>`（与 Web fingerprintOf 同构）。 */
    fun fingerprintOf(a: AnnouncementRecord): String {
        val content = a.title + "\n" + a.content + "\n" + a.items.joinToString("\n") { it.content }
        return "${a.id}:${contentHashOf(content)}"
    }

    /** 公告在弹窗里应展示的正文条目（对齐公告列表页渲染口径）：
     *  条目化公告逐条出条目正文，旧形态（无条目）回退整段 content。 */
    fun displayEntriesOf(a: AnnouncementRecord): List<String> =
        if (a.items.isNotEmpty()) a.items.map { it.content } else listOf(a.content)

    /** created_at → epoch millis（解析失败兜底 0，与 Web Date.parse NaN→0 同口径）。 */
    fun createdAtMillis(a: AnnouncementRecord): Long =
        a.publishedAt?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrDefault(0L) } ?: 0L

    /** 取 created_at 最新一条（并列/全非法保持服务端序首项，对齐 Web pickLatest）。 */
    fun pickLatest(list: List<AnnouncementRecord>): AnnouncementRecord? =
        list.maxByOrNull { createdAtMillis(it) }

    /** 未读 = 指纹不在已读集合；取其中最新一条 = 本次启动的弹窗目标（全已读 → null 不弹）。 */
    fun pickLatestUnseen(list: List<AnnouncementRecord>, seen: Set<String>): AnnouncementRecord? =
        pickLatest(list.filter { fingerprintOf(it) !in seen })

    /** 存量迁移种子（ADR-424）：除最新一条外全部记已读；旧单槽已读指纹（若有）一并入集。
     *  幂等（重复调用结果一致）。 */
    fun migrateSeenFingerprints(
        list: List<AnnouncementRecord>,
        legacyDismissed: String?,
    ): List<String> {
        val latest = pickLatest(list)
        val seen = list
            .filter { fingerprintOf(it) != (latest?.let { l -> fingerprintOf(l) } ?: "") }
            .map { fingerprintOf(it) }
            .toMutableList()
        if (legacyDismissed != null && legacyDismissed !in seen) seen.add(legacyDismissed)
        return seen
    }

    /** 追加一条已读指纹（已在集合则去重保留单份；超 [SEEN_CAP] 淘汰最旧）。 */
    fun withSeen(seen: List<String>, fingerprint: String): List<String> {
        val next = seen.filter { it != fingerprint }.toMutableList()
        next.add(fingerprint)
        return if (next.size > SEEN_CAP) next.takeLast(SEEN_CAP) else next
    }

    /** 公告分类 → 弹窗 chip 文案（与 Web `announcement_category_*` 中文词表对齐：
     *  系统/更新/活动/维护；未知分类原样展示）。 */
    fun categoryLabelOf(category: String): String = when (category) {
        "system" -> "系统"
        "update" -> "更新"
        "event" -> "活动"
        "maintenance" -> "维护"
        else -> category
    }
}
