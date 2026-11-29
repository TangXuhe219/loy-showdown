package com.loyshowdown.core.data.model

/**
 * 精灵养成配置模型。
 *
 * 对应 Flutter PetBuild，描述玩家对一只精灵的所有选择：
 * - 选哪只精灵的哪个形态
 * - 性格和个体值加点
 * - 血脉选择
 * - 携带的技能（最多4个，允许空槽位）
 *
 * @param id 本地唯一标识
 * @param petFormId 精灵形态 ID
 * @param petName 精灵名称（展示用）
 * @param formName 形态名称（展示用）
 * @param familyId 家族 ID（同进化链共享；同家族禁止同队，推荐/填入校验用）
 * @param primaryType 主属性
 * @param secondaryType 副属性
 * @param nature 性格名称（如"胆小 速度+ 物攻-"）
 * @param bloodline 血脉名称
 * @param ballType 咕噜球类型（BallType.name；"契约的形状"特性持有者可选，对齐 Flutter PetBuild.ballType）
 * @param skillIds 已选技能 ID 列表（最多4个）
 * @param skillNames 已选技能名称列表（展示用）
 * @param ivHp 个体值 HP
 * @param ivAttack 个体值 物攻
 * @param ivMagicAttack 个体值 魔攻
 * @param ivDefense 个体值 物防
 * @param ivMagicDefense 个体值 魔防
 * @param ivSpeed 个体值 速度
 * @param tags 配置标签（联攻/联防/辅助/中转等）
 * @param description 配置描述
 * @param createdAt 创建时间戳
 * @param isDirty 云同步脏标记（本地有改动待上传；云端恢复写入为 false，对齐 Flutter）
 * @param accountId 归属账号 ID（null = 离线/旧数据；账号隔离字段，对齐 Flutter pet_builds.account_id）
 */
data class PetBuild(
    val id: String = "",
    val petFormId: String = "",
    val petName: String = "",
    val formName: String = "",
    val familyId: String = "",
    val primaryType: String = "normal",
    val secondaryType: String? = null,
    val nature: String = "无修正",
    val bloodline: String = "",
    /**
     * 咕噜球类型（"契约的形状"特性持有者可选，存 BallType.name 字符串）。
     *
     * 对齐 Flutter PetBuild.ballType（契约的形状特性选择器数据源）。
     * 持久化（2026-08-25）：并入 Rust teams.db pet_builds.ball_type 列（FfiPetBuild.ballType），
     * 已移除原 SharedPreferences 双写（PetBuildRepository 内 "pet_builds_ball"）。
     */
    val ballType: String? = null,
    val skillIds: List<Int> = emptyList(),
    val skillNames: List<String> = emptyList(),
    val ivHp: Int = 0,
    val ivAttack: Int = 0,
    val ivMagicAttack: Int = 0,
    val ivDefense: Int = 0,
    val ivMagicDefense: Int = 0,
    val ivSpeed: Int = 0,
    val tags: List<String> = emptyList(),
    val description: String = "",
    val createdAt: Long = System.currentTimeMillis(),
    /**
     * 本地最后修改时间（Unix 秒；0 = 未知/旧数据）。
     *
     * ADR-186 v1.1：与队伍同义——跨端合并的版本令牌。`save` 由仓储统一盖当前时刻，
     * `saveSynced` 保留云端时间（否者永远判不出谁更新）。
     */
    val updatedAt: Long = 0L,
    /** 云同步脏标记（读自 Rust pet_builds.is_dirty；save 路径由 FFI 强制标脏，见 PetBuildRepository）。 */
    val isDirty: Boolean = false,
    /** 归属账号 ID（读自 Rust pet_builds.account_id；save 路径写入当前登录账号，未登录 null）。 */
    val accountId: String? = null,
    /**
     * 是否已发布到配置广场（pet_builds.is_shared；ADR-035 D8 投稿契约字段，分享链路单独立项）。
     *
     * 2026-08-31 P1-3：FFI 契约层落地（FfiPetBuild 新增四列 + 读写链路），
     * 对齐 Flutter PetBuild.isShared（pet_build.dart 投稿字段）。
     */
    val isShared: Boolean = false,
    /** 分享业务 ID（shared_build_id；null = 未分享，取消分享时清空）。 */
    val sharedBuildId: String? = null,
    /** 发布标题（publish_title；空串 = 未发布，UI 默认「精灵名+形态名」）。 */
    val publishTitle: String = "",
    /** 发布描述（publish_description；空串 = 未填写）。 */
    val publishDescription: String = "",
)