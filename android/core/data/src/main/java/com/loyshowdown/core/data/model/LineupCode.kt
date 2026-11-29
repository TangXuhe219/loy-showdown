package com.loyshowdown.core.data.model

import uniffi.loy_showdown_ffi.FfiLineupCodeException
import uniffi.loy_showdown_ffi.FfiLineupDecoded
import uniffi.loy_showdown_ffi.FfiLineupPet
import uniffi.loy_showdown_ffi.lineupBloodIdToName
import uniffi.loy_showdown_ffi.lineupBloodTable
import uniffi.loy_showdown_ffi.lineupDecodeCode
import uniffi.loy_showdown_ffi.lineupDecodeFilledBase64
import uniffi.loy_showdown_ffi.lineupDecodePetInfo
import uniffi.loy_showdown_ffi.lineupEncodeCode
import uniffi.loy_showdown_ffi.lineupEncodeFilledBase64
import uniffi.loy_showdown_ffi.lineupEncodePetInfo
import uniffi.loy_showdown_ffi.lineupGameUnitTypeTable
import uniffi.loy_showdown_ffi.lineupHashCode
import uniffi.loy_showdown_ffi.lineupIsRandomPet
import uniffi.loy_showdown_ffi.lineupNatureTable
import uniffi.loy_showdown_ffi.lineupNonPercentAttrTable
import uniffi.loy_showdown_ffi.lineupParseBloodlineId
import uniffi.loy_showdown_ffi.lineupParseCommentEntries
import uniffi.loy_showdown_ffi.lineupParseNatureId
import uniffi.loy_showdown_ffi.lineupParsePetNamesFromComment
import uniffi.loy_showdown_ffi.lineupParseSkillNamesFromComment
import uniffi.loy_showdown_ffi.lineupPercentAttrTable
import uniffi.loy_showdown_ffi.lineupRandomIvSentinel
import uniffi.loy_showdown_ffi.lineupRandomPetBase
import uniffi.loy_showdown_ffi.lineupRandomPetRandomType
import uniffi.loy_showdown_ffi.lineupRandomSkillGameId

/**
 * 阵容码薄壳（ADR-064 D2）。
 *
 * 协议**单一实现** = Rust Core `core/lineup-code`（ADR-064 D1）：填充式 Base64、精灵段 / 整码
 * 编解码、DJB2 哈希、备注解析、性格 / 血脉 / 两套属性编码空间 / 共鸣魔法 / 随机槽枚举表。
 * 本文件**只做两件事**：
 * 1. uniffi record ↔ 本模块 data class 的映射；
 * 2. 枚举表懒加载成 Map（一次性，供渲染路径同步查询）。
 *
 * **禁止**在本文件重新实现协议逻辑或硬编码枚举表（L1-016 / L1-018；ADR-064 §三）。
 * 对外签名与原 Kotlin 实现保持一致（15 个消费文件零改动）。
 *
 * 阵容码结构（自定义 Base64 编码）：
 * ```
 * [version:2][petNum:1][pet1:35][pet2:35]...[pet6:35][magicID:4][teamType:1][attr1:4]...[attr6:4]
 * ```
 * 每只宠物 35 字符：
 * ```
 * [baseConfId:5][bloodId:2][nature:2][natureData:6][skill1:5][skill2:5][skill3:5][skill4:5]
 * ```
 *
 * ✅ 符合 L1-013（IO / 逻辑经 Rust Core）、L1-016 / L1-018（契约单一真相源）、L2-017（同步纯函数调用）。
 */

/** 解码后的单只宠物信息。 */
data class DecodedPetInfo(
    /** 游戏精灵基础配置 ID（对应本地 pokedex_no；随机精灵为 10000+unit_type 哨兵）。 */
    val baseConfId: Int,
    /** 游戏血脉 ID。 */
    val bloodId: Int,
    /** 游戏性格 ID。 */
    val natureId: Int,
    /** 个体值加点的属性类型列表（最多 3 个；PERCENT 枚举 79..=84）。 */
    val ivAttributes: List<Int>,
    /** 技能 ID 列表（4 个，0 表示空槽位；随机精灵为 4 个 [RANDOM_SKILL_GAME_ID] 哨兵）。 */
    val skillIds: List<Int>,
    /** 性格正面属性类型（非 PERCENT 枚举 1..=6；码内 `"0000"` 段解码为 [RANDOM_IV_SENTINEL]）。 */
    val posAttrType: Int,
    /** 性格负面属性类型（非 PERCENT 枚举 1..=6；码内 `"0000"` 段解码为 [RANDOM_IV_SENTINEL]）。 */
    val negAttrType: Int,
) {
    /**
     * 是否随机精灵位（2026-08-22 随机精灵支持）。
     *
     * 游戏编码规则：随机精灵 baseConfId = 10000 + unit_type（如 10003=草/10004=火/10008=地）；
     * 性格 / 血脉 = 0、个体 = 3380 哨兵、技能 = 4×[RANDOM_SKILL_GAME_ID]。判定下沉 Rust
     * （`lineup_is_random_pet`，单一真相源）。
     */
    val isRandom: Boolean get() = lineupIsRandomPet(baseConfId)

    /** 随机精灵指定属性（英文枚举名，如 "grass"/"fire"/"ground"；占位 unit_type 兜底 null）。 */
    val randomType: String? get() = lineupRandomPetRandomType(baseConfId)
}

// ── 随机精灵编码常量（Rust 侧 `core/lineup-code` 为唯一真相源） ──

/** 随机精灵 baseConfId 基准：实际值 = 10000 + 游戏 unit_type。 */
val RANDOM_PET_BASE: Int by lazy { lineupRandomPetBase() }

/** 随机技能哨兵 game_skill_id（阵容码中随机精灵 4 个技能槽均为该值，UI 用 img_Random 图标展示）。 */
val RANDOM_SKILL_GAME_ID: Int by lazy { lineupRandomSkillGameId() }

/** 随机精灵个体资质哨兵值（码内 `"00"` 段 / 空属性段解码值，UI 展示 ???）。 */
val RANDOM_IV_SENTINEL: Int by lazy { lineupRandomIvSentinel() }

// ── 枚举表（FFI 懒加载；禁止端侧硬编码，L1-018） ──

private val natureTable by lazy { lineupNatureTable() }

/** 游戏 unit_type → 本地属性英文枚举名（与 import_bindata_to_db.py UNIT_TYPE_MAP 同源）。 */
val gameUnitTypeToElementName: Map<Int, String> by lazy {
    lineupGameUnitTypeTable().associate { it.unitType to it.element }
}

/** 本地属性英文枚举名 → 游戏 unit_type（[gameUnitTypeToElementName] 反表，导出随机槽位编码用）。 */
val elementNameToGameUnitType: Map<String, Int> by lazy {
    lineupGameUnitTypeTable().associate { it.element to it.unitType }
}

/** 解码后的阵容信息。 */
data class DecodedLineup(
    /** 阵容码版本号。 */
    val version: Int,
    /** 码内宠物数量（含空槽位；3v3 长度变体下仍为码内 petNum 字符值）。 */
    val petNum: Int,
    /** 解码后的宠物列表（已跳过空槽位，故长度可能小于 [petNum]）。 */
    val pets: List<DecodedPetInfo>,
    /** 共鸣魔法 ID（null 表示不携带）。 */
    val magicId: Int?,
    /** 队伍类型。 */
    val teamType: Int,
)

// ── 自定义 Base64 编解码（薄壳 → Rust `core/lineup-code`） ──

/**
 * 将数字编码为指定长度的自定义 Base64 字符串。
 *
 * 负数钳 0、不截断等边界语义以 Rust 侧为准（ADR-064 D1）。
 */
fun encodeFilledBase64(originalNum: Int, requiredBitNum: Int): String =
    lineupEncodeFilledBase64(originalNum, requiredBitNum)

/**
 * 将自定义 Base64 字符串解码为数字。
 *
 * ADR-063 D7（2026-09-25）：非法字符抛 [IllegalArgumentException]（原实现静默返回 0，
 * 坏字符会把该字段变成 0 而非报错——近似值静默流入下游，L1-019）；纯填充 `~` 串仍返回 0。
 * 文案与 Rust `LineupCodeError::Display` 逐字一致（`阵容码含非法字符: 'x'`）。
 *
 * @throws IllegalArgumentException 字符不在自定义 Base64 字母表内
 */
fun decodeFilledBase64(encodedStr: String): Int =
    withFfiContract { lineupDecodeFilledBase64(encodedStr) }

/**
 * 调用 Rust 分段 API 并把 FFI 错误还原为既有异常契约。
 *
 * UniFFI 0.28 的 Kotlin 生成器把错误体放在 `v1`（`message` 被 `"v1=…"` 覆写），故取 `v1`
 * 作为异常文案——与 ADR-063 D7 的既有 `IllegalArgumentException` 文案逐字一致。
 */
private inline fun <T> withFfiContract(block: () -> T): T = try {
    block()
} catch (e: FfiLineupCodeException) {
    throw when (e) {
        is FfiLineupCodeException.Message -> IllegalArgumentException(e.v1)
    }
}

// ── 游戏枚举映射（FFI 派生；表数据源 = Rust `core/lineup-code`） ──

/** 游戏血脉 ID → 本地血脉名称（`0`/`1` 与表外 → null）。 */
fun bloodIdToBloodlineName(bloodId: Int): String? = lineupBloodIdToName(bloodId)

/**
 * 属性英文枚举名 → 血脉 ID（由 FFI 血脉表**反推**，单一数据源；表外 → 1 = 无血脉）。
 *
 * 与 Web `lineupCodeCore.ts` 的 `ELEMENT_TO_BLOOD_ID`（同表反推）同口径。
 */
val elementNameToBloodId: Map<String, Int> by lazy {
    lineupBloodTable().associate { it.element to it.id }
}

/**
 * 属性英文枚举名 → 属性中文**短名**（`"grass"` → 「草」；表外 → null）。
 *
 * 用于备注行「随机精灵（草系）」等协议文案：血脉名口径 = 属性中文名 + 「系血脉」
 * （CORR-LINEUP-001），故由 FFI 血脉名去后缀派生，**禁止另造属性文案表**。
 */
fun elementToTypeShortName(element: String): String? {
    val bloodId = elementNameToBloodId[element] ?: return null
    return bloodIdToBloodlineName(bloodId)?.removeSuffix("系血脉")
}

/** 性格 ID → 性格中文名（FFI 表派生，单一数据源；禁止本地硬编码表）。 */
val natureIdToName: Map<Int, String> by lazy {
    natureTable.associate { it.id to it.name }
}

/** 性格中文名 → 游戏性格 ID。由 [natureIdToName] 反推，保持单一数据源。 */
val natureNameToId: Map<String, Int> by lazy {
    natureTable.associate { it.name to it.id }
}

/**
 * 性格名（含加减项完整名，如「固执 物攻+ 魔攻-」）→ 游戏性格 ID。
 *
 * 取空格前的性格短名匹配；未知性格兜底 1（Rust `parse_nature_id`，trim-first 口径）。
 */
fun parseNatureId(nature: String): Int = lineupParseNatureId(nature)

/**
 * 血脉中文名（如「草系血脉」「首领血脉」）→ 游戏血脉 ID。
 *
 * 关键词 contains() 反查；「地/幽/恶」为规范名（= 属性中文名），
 * 旧存档可能仍含「石/幽灵/恶魔」，故二者均接受以保阵容码往返不断链（CORR-LINEUP-001）。
 * 未知血脉兜底 1（无血脉）。实现 = Rust `parse_bloodline_id`。
 */
fun parseBloodlineId(bloodline: String): Int = lineupParseBloodlineId(bloodline)

/** 游戏性格 ID → (增益属性, 减益属性)（FFI 表派生）。 */
val natureIdToModifier: Map<Int, Pair<String, String>> by lazy {
    natureTable.associate { it.id to Pair(it.increase, it.decrease) }
}

/**
 * (增益 stat key, 减益 stat key) → 性格中文名（[natureTable] 反查，单一数据源）。
 *
 * 消费方：B4 反解信念面（ADR-351 双源仲裁批）——`belief_configs` 的 natures 是
 * ±stat key 对，装配侧经本表反查为规范中文短名再入 `PanelInput`（stat key 口径 =
 * FFI 表 camelCase 键，snake_case 入参须先归一）。查无（如 ±同维非法组合）⇒ null。
 */
val natureModifierToName: Map<Pair<String, String>, String> by lazy {
    natureTable.associate { (it.increase to it.decrease) to it.name }
}

// ── 属性编码空间派生表（FFI 派生；两套空间不可混用） ──
//
// 收敛 3 处端侧副本（ADR-063 P2 / ADR-064 D1）：TeamEditViewModel、
// LineupScanResultViewModel、LineupShareViewModel 原各自硬编码同一份映射表。

/** PERCENT 属性表（`natureData` 段 / IV 加点空间 79..=84）：游戏属性类型 → stat key。 */
val percentAttrToStatKey: Map<Int, String> by lazy {
    lineupPercentAttrTable().associate { it.attrType to it.stat }
}

/** [percentAttrToStatKey] 反表（导出 IV 加点用）。 */
val statKeyToPercentAttr: Map<String, Int> by lazy {
    lineupPercentAttrTable().associate { it.stat to it.attrType }
}

/** 非 PERCENT 属性表（`posAttr`/`negAttr` 段 / 性格 ±属性空间 1..=6）：游戏属性类型 → stat key。 */
val nonPercentAttrToStatKey: Map<Int, String> by lazy {
    lineupNonPercentAttrTable().associate { it.attrType to it.stat }
}

/** [nonPercentAttrToStatKey] 反表（导出性格 ±属性用，ADR-063 D6）。 */
val statKeyToNonPercentAttr: Map<String, Int> by lazy {
    lineupNonPercentAttrTable().associate { it.stat to it.attrType }
}

// ── 阵容码备注解析（薄壳 → Rust `core/lineup-code`） ──

/**
 * 从阵容码完整文本解析每只精灵的备注行（按出场顺序，**不去重**）。
 *
 * 同名多形态阵容（好友对战 4×同精灵，CORR-RECOG-003）按**位置**对齐解码槽位，
 * 去重会让第 2 只起全部错位（对齐 Web parsePetCommentEntries，2026-09-21）。
 */
fun parsePetCommentEntries(fullCode: String): List<Pair<String, List<String>>> =
    lineupParseCommentEntries(fullCode).map { it.petName to it.skillNames }

/**
 * 从阵容码完整文本（含注释）解析出每只精灵的技能名列表。
 *
 * 同名后者覆盖前者（Rust `parse_skill_names_from_comment`，键序稳定＝字典序）。
 */
fun parseSkillNamesFromComment(fullCode: String): Map<String, List<String>> =
    lineupParseSkillNamesFromComment(fullCode)
        .associateTo(LinkedHashMap()) { it.petName to it.skillNames }

/** 从阵容码备注解析每只精灵的名称（按出场顺序，首现去重）。 */
fun parsePetNamesFromComment(fullCode: String): List<String> =
    lineupParsePetNamesFromComment(fullCode)

/** 计算阵容码的短哈希（DJB2，32 位，用于上报追溯）。 */
fun hashLineupCode(code: String): String = lineupHashCode(code)

// ── 阵容码解码（薄壳 → Rust `core/lineup-code`） ──

/**
 * 解码阵容码字符串。
 *
 * 支持两种输入：
 * 1. 纯阵容码字符串（如 `B~G6X~~~Q~C~...`）
 * 2. 游戏复制的完整文本（含 `#` 注释行、说明文字、空行）
 *
 * 任何格式 / 字符级非法统一返回 null（Rust 侧折叠为 `None`），由调用方走「阵容码无效」
 * 反馈链路（VM 捕获或 UI error 态）。防御性捕获 FFI 内部异常（如引擎 panic 转
 * `InternalException`）并同样折叠为 null，保持既有契约不向 UI 抛异常。
 */
fun decodeLineupCode(encodedStr: String): DecodedLineup? = try {
    lineupDecodeCode(encodedStr)?.let { decoded ->
        DecodedLineup(
            version = decoded.version,
            petNum = decoded.petNum,
            pets = decoded.pets.map { it.toModel() },
            magicId = decoded.magicId,
            teamType = decoded.teamType,
        )
    }
} catch (_: Exception) {
    null
}

/** 解码单只宠物信息。internal 以便同模块单测直接验证编解码对偶。 */
internal fun decodePetInfo(petStr: String, attrStr: String): DecodedPetInfo =
    withFfiContract { lineupDecodePetInfo(petStr, attrStr).toModel() }

// ── 阵容码编码（薄壳 → Rust `core/lineup-code`） ──

/** 编码阵容信息为阵容码字符串（与 decodeLineupCode 互为逆操作）。 */
fun encodeLineupCode(lineup: DecodedLineup): String = lineupEncodeCode(
    FfiLineupDecoded(
        version = lineup.version,
        petNum = lineup.petNum,
        pets = lineup.pets.map { it.toFfi() },
        magicId = lineup.magicId,
        teamType = lineup.teamType,
    ),
)

/** 编码单只宠物信息（35 字符）。空槽位返回 35 个 '0'。internal 以便同模块单测直接验证编解码对偶。 */
internal fun encodePetInfo(pet: DecodedPetInfo?): String =
    lineupEncodePetInfo(pet?.toFfi())

// ── uniffi record ↔ 本模块 data class 映射（本文件唯一允许的「本地逻辑」） ──

private fun FfiLineupPet.toModel(): DecodedPetInfo = DecodedPetInfo(
    baseConfId = baseConfId,
    bloodId = bloodId,
    natureId = natureId,
    ivAttributes = ivAttributes,
    skillIds = skillIds,
    posAttrType = posAttrType,
    negAttrType = negAttrType,
)

private fun DecodedPetInfo.toFfi(): FfiLineupPet = FfiLineupPet(
    baseConfId = baseConfId,
    bloodId = bloodId,
    natureId = natureId,
    ivAttributes = ivAttributes,
    skillIds = skillIds,
    posAttrType = posAttrType,
    negAttrType = negAttrType,
)
