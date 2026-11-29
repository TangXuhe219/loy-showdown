package com.loyshowdown.core.data.service

import android.content.Context
import com.loyshowdown.core.data.model.MatchupAnalyzer
import com.loyshowdown.core.data.model.MatchupBuild
import com.loyshowdown.core.data.repository.PetRepository

/**
 * wiki 培养参考兜底层（B4-3 实战模式，对齐 Web wikiCommonBuild）。
 *
 * 实际实现效果：`training_reference.json`（万样本 BWIKI 聚合）→ [MatchupBuild]——
 * - 性格：众数性格（natureName/natureUp/natureDown，中文名经 [TrainingReferenceIndex.statKeyOfLabel]
 *   映射引擎枚举；无法解析 → 返回 null，不给猜测值，L1-019）；
 * - 个体：天分 top-3 属性各拉满 60、其余 0（对齐 Web「天分 top-3 各 IV 60」）；
 * - 技能：PVP 场景携带率（game_skill_id → count）降序 top-4，经 PetRepository 反查为 [com.loyshowdown.core.data.model.Skill]；
 * 无样本 / 无性格 / 不足 4 技能（≥1 即可用，不足按实有数）→ 有性格即可出 build，否则 null。
 */
object WikiCommonBuildResolver {

    suspend fun resolve(
        context: Context,
        formUid: String?,
        petName: String?,
        petRepository: PetRepository,
    ): MatchupBuild? {
        val hints = TrainingReferenceIndex.buildHints(context, formUid, petName) ?: return null
        val upKey = TrainingReferenceIndex.statKeyOfLabel(hints.natureUp)
        val downKey = TrainingReferenceIndex.statKeyOfLabel(hints.natureDown)
        if (upKey == null || downKey == null) return null
        val nature = runCatching {
            MatchupAnalyzer.Nature(
                increased = MatchupAnalyzer.Stat.valueOf(upKey.uppercase()),
                decreased = MatchupAnalyzer.Stat.valueOf(downKey.uppercase()),
            )
        }.getOrNull() ?: return null

        // 天分 top-3 → 各 IV 60（talentStats 为引擎维键 snake_case）。
        val talentKeys = hints.talentStats.take(3).toSet()
        val iv = MatchupAnalyzer.Iv(
            hp = if ("hp" in talentKeys) 60 else 0,
            attack = if ("attack" in talentKeys) 60 else 0,
            magicAttack = if ("magic_attack" in talentKeys) 60 else 0,
            defense = if ("defense" in talentKeys) 60 else 0,
            magicDefense = if ("magic_defense" in talentKeys) 60 else 0,
            speed = if ("speed" in talentKeys) 60 else 0,
        )

        // PVP 携带率 top-4 技能（count 降序）→ Skill（按 id 反查；查不到的 id 跳过）。
        val skills = TrainingReferenceIndex.skillUsage(context, formUid, petName)
            ?.entries
            ?.sortedByDescending { it.value }
            ?.take(4)
            ?.mapNotNull { petRepository.getSkillById(it.key) }
            .orEmpty()

        return MatchupBuild(
            nature = nature,
            natureName = hints.natureName,
            iv = iv,
            skills = skills,
        )
    }
}
