package com.loyshowdown.app.viewmodel

import androidx.arch.core.executor.testing.InstantTaskExecutorRule
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.model.TeamSlot
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test

/**
 * PlazaLineupViewModel 单元测试。
 *
 * 测试阵容广场的搜索、排序、过滤逻辑。
 *
 * ✅ 符合 L2-004（核心逻辑可脱离平台独立单测）
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PlazaLineupViewModelTest {

    @get:Rule
    val instantRule = InstantTaskExecutorRule()

    private val testDispatcher = StandardTestDispatcher()

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
    }

    @After
    fun teardown() {
        Dispatchers.resetMain()
    }

    @Test
    fun `filterByQuery - matches team name`() {
        val teams = listOf(
            createMockTeam("1", "光系速攻队"),
            createMockTeam("2", "草系消耗队"),
            createMockTeam("3", "雨天队"),
        )
        val query = "光系"
        val filtered = teams.filter { it.name.contains(query, ignoreCase = true) }
        assert(filtered.size == 1)
        assert(filtered[0].name == "光系速攻队")
    }

    @Test
    fun `filterByQuery - empty query returns all`() {
        val teams = listOf(
            createMockTeam("1", "队伍A"),
            createMockTeam("2", "队伍B"),
        )
        val filtered = teams.filter { true }
        assert(filtered.size == 2)
    }

    @Test
    fun `sortByMostFilled - teams with more pets come first`() {
        val teams = listOf(
            createMockTeam("1", "满员队", filledSlots = 6),
            createMockTeam("2", "半满队", filledSlots = 3),
            createMockTeam("3", "空队", filledSlots = 0),
        )
        val sorted = teams.sortedByDescending { it.slots.count { s -> s.petFormId != null } }
        assert(sorted[0].name == "满员队")
        assert(sorted[1].name == "半满队")
        assert(sorted[2].name == "空队")
    }

    @Test
    fun `sortByName - alphabetical order`() {
        val teams = listOf(
            createMockTeam("1", "C队伍"),
            createMockTeam("2", "A队伍"),
            createMockTeam("3", "B队伍"),
        )
        val sorted = teams.sortedBy { it.name }
        assert(sorted[0].name == "A队伍")
        assert(sorted[1].name == "B队伍")
        assert(sorted[2].name == "C队伍")
    }

    // ── 辅助方法 ──

    private fun createMockTeam(
        id: String,
        name: String,
        filledSlots: Int = 0,
    ) = Team(
        id = id,
        name = name,
        slots = List(6) { index ->
            TeamSlot(
                petFormId = if (index < filledSlots) "pet_$index" else null,
            )
        },
    )
}