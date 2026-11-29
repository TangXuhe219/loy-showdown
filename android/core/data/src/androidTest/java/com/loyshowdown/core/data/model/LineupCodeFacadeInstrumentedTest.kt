package com.loyshowdown.core.data.model

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/**
 * 阵容码薄壳设备级测试（ADR-064 D2）。
 *
 * **迁移来源**：原 JVM 单测 `core/data/src/test/.../LineupCodeTest.kt`（14 例）——薄壳化后
 * `LineupCode.kt` 全部委托 FFI，而 uniffi 原生库（`libloy_showdown_ffi.so`）只在 Android
 * 运行时可用，JVM 单测无法加载（会 `UnsatisfiedLinkError`），故逻辑断言整体迁至本文件。
 *
 * 职责边界（ADR-064 D4）：
 * - **协议真值仲裁者 = Rust 金标**（`cargo test -p loy-showdown-lineup-code`，37 例）；
 * - 本文件只验「**FFI 边界 + 薄壳映射**」保真：真实用户码逐字符往返、IV/属性编码空间、
 *   空槽位语义、哈希向量、非法字符拒收、3v3 变体、表懒加载；
 * - 表数据自身正确性不在本文件重复断言（Rust 侧已覆盖），仅做「已接线 + 样本一致」抽查。
 *
 * 运行前置：`libloy_showdown_ffi.so` 须随被测 APK 打包（`:app/src/main/jniLibs`；本模块
 * androidTest APK 自身不含该原生库，与既有 `BattleTeamSpecRoundTripTest` 同受限）。
 *
 * ✅ 符合 L2-004（核心逻辑可脱离 UI 测试）、codereview 10.4（反向链路实测）
 */
@RunWith(AndroidJUnit4::class)
class LineupCodeFacadeInstrumentedTest {

    // ── 金标 fixture（与 Rust `core/lineup-code/src/tests.rs` 同源，跨端一致性锚） ──

    /** 用户真实阵容码（6v6 + 共鸣魔法 104002；Rust `USER_CODE` / TS 回归测试同码）。 */
    private val userCode =
        "B~GxF~~~D~c~BSBPBTayIs~bMzQ~bMwS~bMza~vF~~~N~c~BSBPBTbRq-~bRpG~bMzQ~bMv-~xr~~~J~B~BQBPBUayBM~bY-y~bMwm~bZCE~1I~~~N~Z~BQBPBUbMxE~bMwS~ayJK~bRrm~6p~~~D~a~BSBPBTbMxE~ayJy~bRq0~ayJK~3H~~~R~L~BPBRBUa5PO~a-Ge~bDBy~a5QU~ZZC~FA~A~A~A~A~D~A~D~A~A~A~A~"

    /** 构造码（1 只精灵；属性段 `"0000"` = 旧 Android 测试拼接形态，解码为 3380 哨兵）。 */
    private val constructed1v1 = "B~Bq~~~~B~B~000000Bk~~~0000000000000000000A0000"

    /** 同内容但属性段为编码器规范形态 `"A~A~"`（pos/neg 各 0）。 */
    private val constructed1v1ZeroAttr = "B~Bq~~~~B~B~000000Bk~~~0000000000000000000AA~A~"

    /** 3v3 长度变体码（petNum 字符 = 6，总长 125 = 242 - 117）。 */
    private val constructed3v3 =
        "B~Gq~~~~B~B~000000Bk~~~000000000000000q~~~~D~F~00BP00Bk~~~DI~~~0000000000H~~~~B~K~000000Es~~~GQ~~~H0~~~000000000A000000000000"

    // ── 真实码：逐字符往返 + 字段不变量（ADR-064 D4 核心锚） ──

    @Test
    fun realUserCode_decodeEncodeIsCharIdentical() {
        val decoded = decodeLineupCode(userCode)
        assertNotNull("真实码解码应成功", decoded)
        assertEquals("decode→encode 应与原码逐字符一致（跨端一致性锚）", userCode, encodeLineupCode(decoded!!))
    }

    @Test
    fun realUserCode_decodesSixPetsAndResonanceMagic() {
        val decoded = decodeLineupCode(userCode)!!
        assertEquals("精灵数应为 6", 6, decoded.petNum)
        assertEquals("解码序列应为 6 只", 6, decoded.pets.size)
        assertEquals("共鸣魔法应为 104002（愿力强化）", 104002, decoded.magicId)
        assertEquals("版本号应为 1", 1, decoded.version)
        assertEquals(
            "六只 baseConfId 应与基准注册表 L196 一致",
            listOf(3141, 3013, 3179, 3400, 3753, 3527),
            decoded.pets.map { it.baseConfId },
        )
    }

    @Test
    fun realUserCode_ivAttributesInPercentSpace() {
        val decoded = decodeLineupCode(userCode)!!
        // 该码每只精灵都携带 IV 加点，且原始值全部落在 PERCENT 编码空间（79-84）——
        // 此前 1-6 表解码全 miss 的回归守卫（2026-09-21 三缺陷批次口径）。
        for (pet in decoded.pets) {
            assertTrue("每只精灵应携带 IV 加点", pet.ivAttributes.isNotEmpty())
            for (attr in pet.ivAttributes) {
                assertTrue("ivAttribute $attr 应为 PERCENT 枚举（79-84）", attr in 79..84)
            }
        }
    }

    // ── 属性段哨兵语义（`"0000"` → 3380，不是 0） ──

    @Test
    fun zeroAttrSegment_decodesToRandomIvSentinel() {
        assertEquals("哨兵常量应由 Rust 导出", 3380, RANDOM_IV_SENTINEL)
        val decoded = decodeLineupCode(constructed1v1)!!
        val pet = decoded.pets[0]
        assertEquals("`\"0000\"` 段 pos 应为 3380 哨兵（非 0）", RANDOM_IV_SENTINEL, pet.posAttrType)
        assertEquals("`\"0000\"` 段 neg 应为 3380 哨兵（非 0）", RANDOM_IV_SENTINEL, pet.negAttrType)
        assertEquals("`encode(3380, 2) == \"00\"` → 该形态仍逐字符往返", constructed1v1, encodeLineupCode(decoded))
    }

    @Test
    fun zeroAttrSegment_encoderCanonicalFormDecodesToZero() {
        val pet = decodeLineupCode(constructed1v1ZeroAttr)!!.pets[0]
        assertEquals("编码器规范形态 `AA~A~` 应解码为 0", 0, pet.posAttrType)
        assertEquals("编码器规范形态 `AA~A~` 应解码为 0", 0, pet.negAttrType)
        assertEquals(42, pet.baseConfId)
        assertEquals(listOf(100, 0, 0, 0), pet.skillIds)
        assertTrue("IV 段 `00` 应跳过（不产生条目）", pet.ivAttributes.isEmpty())
    }

    // ── 空槽位语义 ──

    @Test
    fun emptySlots_areSkippedAndEncodedAsZeroSegment() {
        val lineup = DecodedLineup(
            version = 1,
            petNum = 2,
            pets = listOf(
                DecodedPetInfo(
                    baseConfId = 42,
                    bloodId = 3,
                    natureId = 5,
                    ivAttributes = emptyList(),
                    skillIds = listOf(100, 0, 0, 0),
                    posAttrType = 0,
                    negAttrType = 0,
                ),
            ),
            magicId = null,
            teamType = 0,
        )

        // 编码侧：不足 petNum 的槽位填充为 35 个 '0'（第 2 槽位于 2 位版本 + 1 位精灵数之后）
        val encoded = encodeLineupCode(lineup)
        assertEquals("空槽位应编码为 35 个 '0'", "0".repeat(35), encoded.substring(3 + 35, 3 + 70))

        // 解码侧：空槽位被跳过，不产生精灵条目（长度可 < petNum）
        val decoded = decodeLineupCode(encoded)
        assertNotNull("解码应成功", decoded)
        assertEquals("空槽位应被跳过，仅保留 1 只", 1, decoded!!.pets.size)
        assertEquals("petNum 仍回报码内值 2", 2, decoded.petNum)
        assertTrue("解码结果不应含 baseConfId 为 0 的空项", decoded.pets.none { it.baseConfId == 0 })
    }

    @Test
    fun encodePetInfo_nullReturnsZeroString() {
        assertEquals("空槽位应返回 35 个 0", "0".repeat(35), encodePetInfo(null))
        assertEquals(
            "baseConfId == 0 亦视为空槽位",
            "0".repeat(35),
            encodePetInfo(
                DecodedPetInfo(0, 0, 0, emptyList(), listOf(0, 0, 0, 0), 0, 0),
            ),
        )
    }

    // ── 3v3 长度变体（照抄两端语义：petNum 回报码内值，实际按 3 只解析） ──

    @Test
    fun threeV3LengthVariant_reportsCodePetNumButParsesThreePets() {
        assertEquals(125, constructed3v3.length)
        val decoded = decodeLineupCode(constructed3v3)
        assertNotNull("3v3 变体长度应可解码", decoded)
        assertEquals("petNum 应回报码内字符值 6", 6, decoded!!.petNum)
        assertEquals("实际按 3 只解析", 3, decoded.pets.size)
        assertEquals(listOf(42, 42, 7), decoded.pets.map { it.baseConfId })
        assertEquals(listOf(79), decoded.pets[1].ivAttributes)
        assertNull("无共鸣魔法", decoded.magicId)
    }

    // ── 非法输入 / 严格化（ADR-063 D7） ──

    @Test
    fun decodeInvalidInputs_returnNull() {
        assertNull("空字符串应返回 null", decodeLineupCode(""))
        assertNull("纯注释应返回 null", decodeLineupCode("# 只有注释"))
        assertNull("过短字符串应返回 null", decodeLineupCode("AB"))
        assertNull("无效 petNum 应返回 null", decodeLineupCode("AA~"))
    }

    @Test
    fun decodeLineupCode_withIllegalCharReturnsNull() {
        // 把真实码中一个字符替换为非法字符 → 整码拒绝（不再静默把字段变 0）
        val corrupted = userCode.replaceRange(10, 11, "?")
        assertNull("含非法字符的码应返回 null", decodeLineupCode(corrupted))
        // 属性段 / 非解码区段的坏字符同样拒绝（Rust 侧整码预扫，比两端更严格）
        assertNull("含非 ASCII 的码应返回 null", decodeLineupCode("B~G6X~~~Q~C~洛奕"))
    }

    @Test
    fun decodeFilledBase64_rejectsIllegalCharWithSameMessage() {
        try {
            decodeFilledBase64("A?") // '?' 不在自定义字母表
            fail("非法字符应抛 IllegalArgumentException，而非静默返回 0")
        } catch (e: IllegalArgumentException) {
            assertEquals("异常文案应与 Rust/Kotlin 历史口径逐字一致", "阵容码含非法字符: '?'", e.message)
        }
        // 中间位置的 `~` 亦非法（只剥离尾部填充）
        try {
            decodeFilledBase64("A~B")
            fail("中间位置 `~` 应抛 IllegalArgumentException")
        } catch (e: IllegalArgumentException) {
            assertEquals("阵容码含非法字符: '~'", e.message)
        }
    }

    // ── 自定义 Base64 往返 ──

    @Test
    fun encodeAndDecodeFilledBase64_roundtrip() {
        val testCases = listOf(
            0 to 1, 0 to 2, 0 to 5,
            1 to 1, 1 to 2, 1 to 5,
            42 to 2, 42 to 5,
            999 to 3, 999 to 5,
            123456 to 5,
            123456789 to 5,
        )
        for ((num, bits) in testCases) {
            val encoded = encodeFilledBase64(num, bits)
            assertEquals("编码长度应为 $bits", bits, encoded.length)
            assertEquals("编解码往返应一致: num=$num bits=$bits", num, decodeFilledBase64(encoded))
        }
    }

    @Test
    fun decodeFilledBase64_handlesUrlSafeReplacements() {
        // `-` 和 `_` 是 `+` 和 `/` 的替换字符
        assertEquals(0, decodeFilledBase64("A~"))
        assertEquals(1, decodeFilledBase64("B~"))
        assertEquals(63, decodeFilledBase64("_~")) // / → _
    }

    // ── 哈希向量（DJB2 / i32 溢出；与 Rust 金标逐字一致） ──

    @Test
    fun hashLineupCode_matchesRustGoldens() {
        assertEquals("005972e8", hashLineupCode("AB"))
        assertEquals("1407a186", hashLineupCode("B~G6X~~~Q~C"))
        assertEquals("0067d415", hashLineupCode("洛奕"))
        assertEquals("61263cda", hashLineupCode("### 测试队伍"))
        assertEquals("0f605c34", hashLineupCode("empty"))
        // 真实码（242 字符，中间步远超 i32 → 钉死「每步环绕 + 掩码」语义）
        assertEquals("5f741aec", hashLineupCode(userCode))
        // 空 / 全空白哨兵
        assertEquals("empty", hashLineupCode(""))
        assertEquals("empty", hashLineupCode("   \n\t "))
        // 相同输入稳定
        assertEquals(hashLineupCode(userCode), hashLineupCode(userCode))
    }

    // ── 备注解析 ──

    @Test
    fun parseCommentEntries_handlesGameCopiedText() {
        val fullCode = """
            ### 我的队伍
            # 魔法：愿力强化
            #
            # 迪莫：光系血脉、{光之冲击、聚能}
            B~G6X~~~Q~C~...Base64CodeHere...
        """.trimIndent()

        val skillNames = parseSkillNamesFromComment(fullCode)
        assertTrue("应解析出迪莫的技能", skillNames.containsKey("迪莫"))
        assertEquals("迪莫应有 2 个技能", 2, skillNames["迪莫"]?.size)
        assertEquals("第 1 技能应为光之冲击", "光之冲击", skillNames["迪莫"]?.get(0))
        assertEquals("第 2 技能应为聚能", "聚能", skillNames["迪莫"]?.get(1))

        assertTrue("应解析出迪莫", parsePetNamesFromComment(fullCode).contains("迪莫"))

        // 同名多形态（好友对战 4×同精灵，CORR-RECOG-003）：条目**不按名去重**、按位对齐
        val duplicated = "# 卡瓦重：地系血脉、{猛撞}\n# 卡瓦重：地系血脉、{守护}\n# 卡瓦重：地系血脉、{撞击}"
        val entries = parsePetCommentEntries(duplicated)
        assertEquals("同名条目应按出场顺序保留 3 条（不折叠）", 3, entries.size)
        assertEquals(listOf("猛撞", "守护", "撞击"), entries.map { it.second.first() })
        assertEquals("名称列表首现去重 → 1 条", listOf("卡瓦重"), parsePetNamesFromComment(duplicated))
    }

    // ── 表懒加载已接线（样本抽查；表真值由 Rust 金标仲裁） ──

    @Test
    fun tables_areWiredFromRustAndSpotCheckSamples() {
        assertEquals("大胆", natureIdToName[1])
        assertEquals("踏实", natureIdToName[30])
        assertEquals(30, natureIdToName.size)
        assertEquals(Pair("hp", "speed"), natureIdToModifier[30])
        assertEquals(2, natureNameToId["固执"])
        assertEquals(2, parseNatureId("固执 物攻+ 魔攻-"))
        assertEquals("未知性格兜底 1", 1, parseNatureId("不存在的性格"))

        assertEquals("地系血脉", bloodIdToBloodlineName(6))
        assertEquals("首领血脉", bloodIdToBloodlineName(19))
        assertNull("无血脉（0/1）应为 null", bloodIdToBloodlineName(0))
        assertEquals("「石」历史口径须保留（CORR-LINEUP-001）", 6, parseBloodlineId("石系血脉"))
        assertEquals(15, parseBloodlineId("幽系血脉"))

        assertEquals("hp", percentAttrToStatKey[79])
        assertEquals("speed", percentAttrToStatKey[84])
        assertEquals(81, statKeyToPercentAttr["magicAttack"])
        assertEquals("hp", nonPercentAttrToStatKey[1])
        assertEquals(6, statKeyToNonPercentAttr["speed"])
        assertNull("两套编码空间不可混用：1 不在 PERCENT 表", percentAttrToStatKey[1])
        assertNull("两套编码空间不可混用：79 不在非 PERCENT 表", nonPercentAttrToStatKey[79])

        assertEquals("grass", gameUnitTypeToElementName[3])
        assertEquals(3, elementNameToGameUnitType["grass"])

        // 随机槽判定（Rust `is_random_pet` / `random_pet_random_type`）
        val randomPet = DecodedPetInfo(
            baseConfId = RANDOM_PET_BASE + 3,
            bloodId = 0,
            natureId = 0,
            ivAttributes = emptyList(),
            skillIds = List(4) { RANDOM_SKILL_GAME_ID },
            posAttrType = 0,
            negAttrType = 0,
        )
        assertTrue("baseConfId=10003 应判定为随机精灵位", randomPet.isRandom)
        assertEquals("随机位指定属性应为 grass", "grass", randomPet.randomType)
        val normalPet = DecodedPetInfo(42, 1, 1, emptyList(), listOf(100, 0, 0, 0), 0, 0)
        assertTrue("表内常规 baseConfId 不应判定为随机位", !normalPet.isRandom)
        assertNull("非随机位不给出属性", normalPet.randomType)
    }
}
