package com.loyshowdown.core.data.repository

import android.content.Context
import android.util.Log
import com.loyshowdown.core.data.model.SharedLineup
import com.loyshowdown.core.data.model.Team
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton

/**
 * 发布失败自愈（ADR-234 AD-4）· Android 端。
 *
 * 背景：队伍徽标按 `isShared && sharedLineupId == null` 派生，而发布是先落本地再请求、
 * 失败不回滚 ⇒ 旧版本（1.0.26 读响应 `lineup_id` 恒空）发布其实成功也不回写 id，
 * 卡片永久显示「发布失败」。本类在进入队伍页时对账一次，把服务端已存在的记录接回来。
 *
 * 匹配规则与 Web **同一口径**（`web-app/src/lib/teamPublishMatch.ts`）：
 * 1. `source_team_local_id == team.id`（精确；服务端 2026-10-30 起随 `/mine` 返回）；
 * 2. 标题相等 + 快照成员名覆盖本地**非随机槽**全部精灵名；
 * 3. 多候选取 `updated_at` 最新（不删不改，仅回填 id）；
 * 4. 全未命中 ⇒ **补发一次**（ADR-234 AD-4 M4）：快照构造走 `TeamSnapshotBuilder`
 *    （与编辑页同源，ADR-234 B23 已下沉），服务端按同一幂等键判重 ⇒ 重发不会造重复记录。
 *
 * 仍未做的（欠账 B23 第二部分）：`Team.publishState` / `lastPublishError` / 失败时间
 * 未落 `teams.db`（需 FFI 结构体 + 三 ABI/wasm 重建），故徽标仍是 `isShared && !id` 的
 * 派生口径，失败原因不可见。
 *
 * ✅ 符合 L1-003（判定不在 UI）、L2-007（挂起函数不阻塞主线程）、L1-019（歧义不猜内容）
 */
@Singleton
class TeamPublishReconciler @Inject constructor(
    @ApplicationContext private val context: Context,
    private val teamRepository: TeamRepository,
    private val socialRepository: SocialRepository,
    private val petRepository: PetRepository,
    private val authRepository: AuthRepository,
) {
    private val prefs by lazy {
        context.getSharedPreferences("team_publish_reconcile", Context.MODE_PRIVATE)
    }

    /**
     * 对账一次（每账号每算法版本最多一次；接口失败不写标记，下次进页面自然重试）。
     *
     * @return 回填/补发成功的队伍数（0 = 无可修复项 / 已跑过 / 未登录 / 拉取失败）
     */
    suspend fun healOnce(): Int {
        val accountId = authRepository.currentAccountId() ?: return 0
        val flagKey = "done_v${ALGO_VERSION}_$accountId"
        if (prefs.getBoolean(flagKey, false)) return 0

        val token = authRepository.getAccessTokenValue() ?: return 0
        val teams = teamRepository.loadAllTeams()
        val pending = teams.filter { it.isShared && it.sharedLineupId.isNullOrBlank() }
        if (pending.isEmpty()) {
            prefs.edit().putBoolean(flagKey, true).apply()
            return 0
        }

        val lineups = runCatching { socialRepository.listMyLineups(token) }.getOrElse {
            // 不写标记：网络/服务端问题下次进页面重试
            Log.w(TAG, "拉取我的阵容失败，本次跳过: ${it.message}")
            return 0
        }

        // 形态 id → 精灵名（一次建索引；槽位只存 id，M2 需要名字才能比对快照）
        val allPets = runCatching { petRepository.getAllPets() }.getOrElse {
            Log.w(TAG, "图鉴加载失败，本次仅走精确键匹配: ${it.message}")
            emptyList()
        }
        val nameById: Map<String, String> = allPets
            .mapNotNull { pet -> pet.id?.let { id -> id to (pet.petName ?: "") } }
            .filter { (_, name) -> name.isNotBlank() }
            .toMap()

        var healed = 0
        for (team in pending) {
            val hit = match(team, lineups, nameById)
            if (hit != null) {
                runCatching {
                    teamRepository.saveTeam(
                        team.copy(
                            sharedLineupId = hit.id,
                            // B23 二批（ADR-234）：对账命中 = 发布状态收敛为 ok（清除失败痕）。
                            publishState = "ok",
                            lastPublishError = null,
                            lastPublishAtMs = System.currentTimeMillis(),
                        ),
                    )
                    healed += 1
                    Log.i(TAG, "自愈：队伍 ${team.id} → 广场记录 ${hit.id}")
                }.onFailure { Log.w(TAG, "自愈写回失败（${team.id}）: ${it.message}") }
                continue
            }
            // M4：服务端确无记录 ⇒ 补发一次（服务端幂等 ⇒ 重发不会造重复记录）
            runCatching { republish(team, token, allPets) }
                .onSuccess { newId ->
                    if (newId != null) {
                        teamRepository.saveTeam(
                            team.copy(
                                sharedLineupId = newId,
                                publishState = "ok",
                                lastPublishError = null,
                                lastPublishAtMs = System.currentTimeMillis(),
                            ),
                        )
                        healed += 1
                        Log.i(TAG, "补发：队伍 ${team.id} → 新广场记录 $newId")
                    } else {
                        Log.w(TAG, "补发无 id 返回（${team.id}），保持现状")
                    }
                }
                .onFailure {
                    Log.w(TAG, "补发失败（${team.id}）: ${it.message}")
                    // B23 二批：补发失败落显式状态（原因+时刻可见，Web/Windows 同语义）。
                    runCatching {
                        teamRepository.saveTeam(
                            team.copy(
                                publishState = "failed",
                                lastPublishError = it.message?.takeIf { m -> m.isNotBlank() } ?: "补发失败",
                                lastPublishAtMs = System.currentTimeMillis(),
                            ),
                        )
                    }.onFailure { w -> Log.w(TAG, "失败态写回再失败（${team.id}）: ${w.message}") }
                }
        }
        // 无论是否命中都写标记：避免每次进页面重复打接口（失败项下次版本/编辑页重试）
        prefs.edit().putBoolean(flagKey, true).apply()
        return healed
    }

    /**
     * 补发（ADR-234 AD-4 M4）：快照与编辑页**同源**（`TeamSnapshotBuilder`），
     * 请求带 `source_team_local_id` 幂等键；返回新记录 id（无 id = 服务端未按契约返回）。
     */
    private suspend fun republish(team: Team, token: String, pets: List<com.loyshowdown.core.data.model.PetForm>): String? {
        val snapshot = com.loyshowdown.core.data.team.TeamSnapshotBuilder.build(
            teamName = team.name,
            resonanceMagicItemId = team.resonanceMagicItemId,
            slots = team.slots,
            availablePets = pets,
            skillsFor = { uid -> petRepository.skillsForForm(uid).distinctBy { it.id } },
        )
        val resp = socialRepository.publishLineup(
            title = team.name,
            description = team.description.takeIf { it.isNotBlank() },
            teamSnapshot = snapshot,
            resonanceMagicName = com.loyshowdown.core.data.model.ResonanceMagics
                .byItemId(team.resonanceMagicItemId)?.name,
            tags = team.tags,
            sourceTeamLocalId = team.id,
            token = token,
        )
        // 服务端主键字段 = `id`（B1 起）；保留 lineup_id 兼容旧响应形态
        return (resp.get("id") ?: resp.get("lineup_id"))
            ?.takeIf { !it.isJsonNull }
            ?.asString
            ?.takeIf { it.isNotBlank() }
    }

    /** 单队匹配（规则见类注释；null = 服务端确无对应记录） */
    private fun match(
        team: Team,
        lineups: List<SharedLineup>,
        nameById: Map<String, String>,
    ): SharedLineup? {
        // M1 精确键优先
        lineups.firstOrNull { it.sourceTeamLocalId != null && it.sourceTeamLocalId == team.id }
            ?.let { return it }

        val title = team.name.trim()
        if (title.isEmpty()) return null
        val sameTitle = lineups.filter { it.title.trim() == title }
        if (sameTitle.isEmpty()) return null

        val fixedNames = team.slots
            .filter { it.slotType != "random" && it.petFormId != null }
            .mapNotNull { slot -> slot.petFormId?.let { nameById[it] } }
            .filter { it.isNotBlank() }

        val candidates = sameTitle.filter { lineup ->
            if (fixedNames.isEmpty()) {
                // 纯随机队：无固定位可覆盖，改判「快照声明了随机槽」
                lineup.randomSlots.isNotEmpty()
            } else {
                val names = lineup.petNames.toSet()
                fixedNames.all { names.contains(it) }
            }
        }
        if (candidates.isEmpty()) return null
        if (candidates.size == 1) return candidates[0]
        return candidates.maxByOrNull { it.updatedAt }
    }

    private companion object {
        const val TAG = "TeamPublishReconciler"

        /** 自愈算法版本：规则变更时递增（让已跑过的账号重跑一次） */
        /** 2 = 增加 M4 自动补发（v1 只做回填）；递增让已跑过的账号重跑一次 */
        const val ALGO_VERSION = 2
    }
}
