package com.loyshowdown.core.data.team

import com.loyshowdown.core.data.model.TeamSlot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 云槽位落位单测（ADR-278 D1/D2）。
 *
 * 锁死语义：随机槽不丢、按 slot_index 落位、空槽不引起前移、全随机队合法。
 * 回归背景：2026-11-04 用户实机「1 只精灵 + 5 随机槽」保存后回页变 5 个空槽——
 * `cloudToLocalTeam` 漏读 `random_slots` 且按下标落位。
 */
class CloudSlotPlacementTest {

    private fun pet(id: String, slotIndex: Int?) =
        CloudSlotPlacement.PetEntry(slotIndex, TeamSlot(petFormId = id))

    @Test
    fun `random slots keep their original positions`() {
        val result = CloudSlotPlacement.place(
            pets = listOf(pet("pet-a", 0)),
            randoms = (1..5).map { CloudSlotPlacement.RandomEntry(it, "grass") },
        )

        assertEquals(1, result.placedPets)
        assertEquals(5, result.placedRandom)
        assertEquals("pet-a", result.slots[0].petFormId)
        for (i in 1..5) {
            assertEquals("random", result.slots[i].slotType)
            assertEquals("grass", result.slots[i].randomType)
        }
        assertTrue(result.hasContent)
    }

    @Test
    fun `all random team is valid content`() {
        val result = CloudSlotPlacement.place(
            pets = emptyList(),
            randoms = (0..5).map { CloudSlotPlacement.RandomEntry(it, null) },
        )

        assertEquals(0, result.placedPets)
        assertEquals(6, result.placedRandom)
        assertTrue(result.hasContent)
    }

    @Test
    fun `empty slot does not shift later pets`() {
        val result = CloudSlotPlacement.place(
            pets = listOf(pet("pet-0", 0), pet("pet-5", 5)),
            randoms = emptyList(),
        )

        assertEquals("pet-0", result.slots[0].petFormId)
        assertNull(result.slots[1].petFormId)
        assertEquals("pet-5", result.slots[5].petFormId)
    }

    @Test
    fun `slot index collision falls back to first free slot`() {
        val result = CloudSlotPlacement.place(
            pets = listOf(pet("pet-a", 2), pet("pet-b", 2)),
            randoms = emptyList(),
        )

        assertEquals("pet-a", result.slots[2].petFormId)
        assertEquals("pet-b", result.slots[0].petFormId)
    }

    @Test
    fun `legacy spec without slot index places sequentially`() {
        val result = CloudSlotPlacement.place(
            pets = listOf(pet("pet-a", null), pet("pet-b", null)),
            randoms = emptyList(),
        )

        assertEquals("pet-a", result.slots[0].petFormId)
        assertEquals("pet-b", result.slots[1].petFormId)
        assertEquals(2, result.placedPets)
    }

    @Test
    fun `unresolved pet is counted but does not occupy a slot`() {
        val result = CloudSlotPlacement.place(
            pets = listOf(
                CloudSlotPlacement.PetEntry(0, null),
                pet("pet-b", 1),
            ),
            randoms = listOf(CloudSlotPlacement.RandomEntry(0, "fire")),
        )

        assertEquals(1, result.unresolvedPets)
        assertEquals(1, result.placedPets)
        assertNull(result.slots[0].petFormId)
        assertEquals("random", result.slots[0].slotType)
        assertEquals("fire", result.slots[0].randomType)
    }

    @Test
    fun `random slot never overwrites a pet`() {
        val result = CloudSlotPlacement.place(
            pets = listOf(pet("pet-a", 3)),
            randoms = listOf(CloudSlotPlacement.RandomEntry(3, "water")),
        )

        assertEquals("pet-a", result.slots[3].petFormId)
        assertEquals(0, result.placedRandom)
        assertFalse(result.slots.any { it.slotType == "random" })
    }
}
