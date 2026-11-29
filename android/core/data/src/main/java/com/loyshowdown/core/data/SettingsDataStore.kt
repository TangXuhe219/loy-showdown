package com.loyshowdown.core.data

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.loyshowdown.core.data.model.SkillGroupMode
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

private val Context.settingsDataStore by preferencesDataStore(name = "settings")

/** 主题用户覆盖（ADR-274）：null = 未设置，用主题包自身设定。 */
data class ThemeOverridesData(
    val radiusScale: Float? = null,
    val motionScale: Float? = null,
    /** 字体族档（harmony/system/serif/mono；null = 用主题包自身设定）。 */
    val fontFamily: String? = null,
)

/**
 * 用户偏好 DataStore 持久化。
 *
 * 替代内存状态，应用重启后保留主题/语言/动画等偏好。
 *
 * 战斗设置（2026-08-20 对齐 Flutter battle_settings_provider）：
 * - allow_ai_opponent：允许匹配 AI 对手（默认 false，与 Flutter 一致）
 * - accept_challenge：接收「神秘人」对战挑战（默认 true）
 *
 * 隐私设置（2026-08-20 对齐 Flutter privacySettingsProvider）：
 * - hide_leaderboard：隐藏排行榜信息（默认 false；2026-08-25 接入服务端 GET/PUT
 *   /settings/privacy 远端同步——users.hide_leaderboard 为权威，DataStore 降级为
 *   离线兜底 + 快速启动展示，见 SettingsViewModel.refreshPrivacy/setHideLeaderboard）
 *
 * 归属说明（2026-09-01 P3-5）：由 app 壳 `com.loyshowdown.app.data` 下沉至 core:data，
 * 供 :feature:account（Feedback 细粒度撤回开关）与 app 壳（Settings/Theme/Language）
 * 共同消费——纯 DataStore 工具属数据层，遵循 L1-013（数据收敛数据层）。
 *
 * ✅ 符合 L1-008（配置集中管理）
 */
object SettingsDataStore {

    private val KEY_THEME_MODE = stringPreferencesKey("theme_mode")
    // ADR-274 P1-Android：主题包 id 与用户覆盖（倍率用字符串存，空串 = 未设置——
    // 不用 0f 哨兵：motionScale=0 是「关闭动效」的合法值，无法与未设置区分）。
    private val KEY_THEME_PACK = stringPreferencesKey("theme_pack_id")
    private val KEY_THEME_RADIUS_SCALE = stringPreferencesKey("theme_radius_scale")
    private val KEY_THEME_MOTION_SCALE = stringPreferencesKey("theme_motion_scale")
    private val KEY_THEME_FONT_FAMILY = stringPreferencesKey("theme_font_family")
    private val KEY_LANGUAGE = stringPreferencesKey("language")
    private val KEY_ENABLE_ANIMATIONS = booleanPreferencesKey("enable_animations")
    private val KEY_ALLOW_AI_OPPONENT = booleanPreferencesKey("allow_ai_opponent")
    private val KEY_ACCEPT_CHALLENGE = booleanPreferencesKey("accept_challenge")
    private val KEY_HIDE_LEADERBOARD = booleanPreferencesKey("hide_leaderboard")
    // ADR-089：云同步阵容训练贡献开关（opt-out 政策 ⇒ 默认允许 true；仅离线兜底，
    // 服务端 users.data_training_opt_out 为权威，登录后 refreshDataTraining 覆盖）。
    private val KEY_TRAINING_ALLOWED = booleanPreferencesKey("training_allowed")
    // ADR-051：底部导航沉浸模式（默认 true）——开启后底栏按滚动方向自动隐藏 / 显示
    //（内容前进时隐藏、回看时显示）；关闭后底栏恒显示。壳层 LoyShowdownApp 消费。
    private val KEY_IMMERSIVE_BOTTOM_NAV = booleanPreferencesKey("immersive_bottom_nav")

    // 技能选择器分类方式（2026-10-04）：learn_method 按习得方式（默认，现状）/ category 按技能类型
    //（攻击/状态/防御 + 血脉单列）。消费点：TeamEdit / PetBuildEdit / DamageCalc 技能选择器
    //（经各 ViewModel collect 后参数下传，core:ui 组件不直接读 DataStore）。
    private val KEY_SKILL_GROUP_MODE = stringPreferencesKey("skill_group_mode")

    // 伤害计算器档位（2026-10-25 公式 v2）：simple 简化版（固定 60级/5星 PVP 口径，默认）/
    // professional 专业版（等级/星级可调 + 野怪性格推算）。消费点：DamageCalcViewModel
    //（本地持久化 + 服务端云同步双写，见「服务端权威 + DataStore 离线兜底」先例）。
    private val KEY_DAMAGE_CALC_MODE = stringPreferencesKey("damage_calc_mode")

    /**
     * 悬浮面板形态（2026-11-03 P1.4）：`a` = 五区单序列（默认，对齐 Windows 发版档）/
     * `b` = ADR-206 三页。**形态是整面板属性，只在设置里切**——面板内部不再混形态、
     * 也没有第二层「验证」子页（CORR-UI-025 / 用户 2026-11-03 口径）。
     */
    private val KEY_PANEL_FORM = stringPreferencesKey("overlay_panel_form")
    private val KEY_DAMAGE_CALC_MODE_TS = longPreferencesKey("damage_calc_mode_ts")

    // ── 细粒度撤回开关（合规清单 §3.2，ADR-028 拆分） ──
    // - remember_password：记住密码（关闭 → 擦除本地加密凭据 A4）
    // - sample_contribution：样本贡献（战斗画面 → R2，A8；默认关闭 opt-in）
    // - feedback_screenshot：反馈/截图上送（A6/A7；默认关闭）
    // - sample_push：推送标识（统一样本：识别结果 + 截图 → 服务器，默认关闭 opt-in）
    // 迁移语义（ADR-028 §4，2026-08-24 修订）：首启同意弹窗已移除（用户决策，同意内容
    // 仅保留在《用户协议》《隐私政策》文档 + 注册页双勾选单独同意），故 remember_password /
    // feedback_screenshot 恒默认 false（不再跟随首启整档同意），已写入的存量值保持生效；
    // sample_contribution / sample_push 恒默认 false（可选功能需单独授权）。
    private val KEY_REMEMBER_PASSWORD = booleanPreferencesKey("remember_password")
    private val KEY_SAMPLE_CONTRIBUTION = booleanPreferencesKey("sample_contribution")
    private val KEY_FEEDBACK_SCREENSHOT = booleanPreferencesKey("feedback_screenshot")
    private val KEY_SAMPLE_PUSH = booleanPreferencesKey("sample_push")
    // 样本贡献引导弹窗（方案2 落地，2026-08-24）：首场完整对局流程结束（结算）后的一次性引导。
    // - sample_onboarding_shown：引导弹窗是否已展示过（无论开启/暂不开启，展示过即不再弹）
    private val KEY_SAMPLE_ONBOARDING_SHOWN = booleanPreferencesKey("sample_onboarding_shown")

    /** 主题模式 Flow（默认 SYSTEM）。 */
    fun themeModeFlow(context: Context): Flow<String> =
        context.settingsDataStore.data.map { prefs ->
            prefs[KEY_THEME_MODE] ?: "SYSTEM"
        }

    /** 主题包 id Flow（默认 builtin.mist；未知 id 由 ThemeRegistry 回落默认包）。 */
    fun themePackFlow(context: Context): Flow<String> =
        context.settingsDataStore.data.map { prefs ->
            prefs[KEY_THEME_PACK] ?: "builtin.mist"
        }

    /** 主题用户覆盖 Flow（null = 未设置，用主题包自身设定）。 */
    fun themeOverridesFlow(context: Context): Flow<ThemeOverridesData> =
        context.settingsDataStore.data.map { prefs ->
            ThemeOverridesData(
                radiusScale = prefs[KEY_THEME_RADIUS_SCALE]?.toFloatOrNull(),
                motionScale = prefs[KEY_THEME_MOTION_SCALE]?.toFloatOrNull(),
                fontFamily = prefs[KEY_THEME_FONT_FAMILY]?.takeIf { it.isNotBlank() },
            )
        }

    /** 语言 Flow（默认 zh-CN）。 */
    fun languageFlow(context: Context): Flow<String> =
        context.settingsDataStore.data.map { prefs ->
            prefs[KEY_LANGUAGE] ?: "zh-CN"
        }

    /** 动画开关 Flow（默认 true）。 */
    fun enableAnimationsFlow(context: Context): Flow<Boolean> =
        context.settingsDataStore.data.map { prefs ->
            prefs[KEY_ENABLE_ANIMATIONS] ?: true
        }

    /** 允许匹配 AI 对手 Flow（默认 false）。 */
    fun allowAiOpponentFlow(context: Context): Flow<Boolean> =
        context.settingsDataStore.data.map { prefs ->
            prefs[KEY_ALLOW_AI_OPPONENT] ?: false
        }

    /** 接收对战挑战 Flow（默认 true）。 */
    fun acceptChallengeFlow(context: Context): Flow<Boolean> =
        context.settingsDataStore.data.map { prefs ->
            prefs[KEY_ACCEPT_CHALLENGE] ?: true
        }

    /** 隐藏排行榜信息 Flow（默认 false）。 */
    fun hideLeaderboardFlow(context: Context): Flow<Boolean> =
        context.settingsDataStore.data.map { prefs ->
            prefs[KEY_HIDE_LEADERBOARD] ?: false
        }

    /** 训练贡献开关 Flow（ADR-089；默认 true = 允许，opt-out 政策）。 */
    fun trainingAllowedFlow(context: Context): Flow<Boolean> =
        context.settingsDataStore.data.map { prefs ->
            prefs[KEY_TRAINING_ALLOWED] ?: true
        }

    /** 底部导航沉浸模式 Flow（默认 true，ADR-051）。 */
    fun immersiveBottomNavFlow(context: Context): Flow<Boolean> =
        context.settingsDataStore.data.map { prefs ->
            prefs[KEY_IMMERSIVE_BOTTOM_NAV] ?: true
        }

    /** 技能选择器分类方式 Flow（默认 LEARN_METHOD；未知值兜底回默认档）。 */
    /** 悬浮面板形态 Flow（默认 a；未知值一律回 a——B 形态是可选对照，不是兜底）。 */
    fun panelFormFlow(context: Context): Flow<String> =
        context.settingsDataStore.data.map { prefs ->
            // a = 五区（默认）/ b = 三页 / c = HUD（契约「悬浮助手C_HUD」）
            when (prefs[KEY_PANEL_FORM]) {
                "b" -> "b"
                "c" -> "c"
                else -> "a"
            }
        }

    /** 写入面板形态（a / b / c；其它值一律写 a）。 */
    suspend fun setPanelForm(context: Context, form: String) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_PANEL_FORM] = when (form) {
                "b" -> "b"
                "c" -> "c"
                else -> "a"
            }
        }
    }

    fun skillGroupModeFlow(context: Context): Flow<String> =
        context.settingsDataStore.data.map { prefs ->
            prefs[KEY_SKILL_GROUP_MODE] ?: SkillGroupMode.LEARN_METHOD.storedValue
        }

    /** 伤害计算器档位 Flow（默认 simple；未知值兜底回默认档）。 */
    fun damageCalcModeFlow(context: Context): Flow<String> =
        context.settingsDataStore.data.map { prefs ->
            val stored = prefs[KEY_DAMAGE_CALC_MODE]
            if (stored == "professional") "professional" else "simple"
        }

    /** 保存主题模式。 */
    suspend fun setThemeMode(context: Context, mode: String) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_THEME_MODE] = mode
        }
    }

    /** 保存主题包 id（ADR-274）。 */
    suspend fun setThemePack(context: Context, packId: String) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_THEME_PACK] = packId
        }
    }

    /** 保存主题覆盖（null = 清除该覆盖，回到主题包自身设定）。 */
    suspend fun setThemeOverrides(
        context: Context,
        radiusScale: Float?,
        motionScale: Float?,
        fontFamily: String? = null,
    ) {
        context.settingsDataStore.edit { prefs ->
            if (radiusScale == null) prefs.remove(KEY_THEME_RADIUS_SCALE)
            else prefs[KEY_THEME_RADIUS_SCALE] = radiusScale.toString()
            if (motionScale == null) prefs.remove(KEY_THEME_MOTION_SCALE)
            else prefs[KEY_THEME_MOTION_SCALE] = motionScale.toString()
            if (fontFamily.isNullOrBlank()) prefs.remove(KEY_THEME_FONT_FAMILY)
            else prefs[KEY_THEME_FONT_FAMILY] = fontFamily
        }
    }

    /** 保存语言。 */
    suspend fun setLanguage(context: Context, lang: String) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_LANGUAGE] = lang
        }
    }

    /** 保存动画开关。 */
    suspend fun setEnableAnimations(context: Context, enabled: Boolean) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_ENABLE_ANIMATIONS] = enabled
        }
    }

    /** 保存允许匹配 AI 对手。 */
    suspend fun setAllowAiOpponent(context: Context, enabled: Boolean) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_ALLOW_AI_OPPONENT] = enabled
        }
    }

    /** 保存接收对战挑战。 */
    suspend fun setAcceptChallenge(context: Context, enabled: Boolean) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_ACCEPT_CHALLENGE] = enabled
        }
    }

    /** 保存隐藏排行榜信息。 */
    suspend fun setHideLeaderboard(context: Context, enabled: Boolean) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_HIDE_LEADERBOARD] = enabled
        }
    }

    /** 保存训练贡献开关（ADR-089；离线兜底，服务端权威）。 */
    suspend fun setTrainingAllowed(context: Context, enabled: Boolean) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_TRAINING_ALLOWED] = enabled
        }
    }

    /** 保存底部导航沉浸模式（ADR-051）。 */
    suspend fun setImmersiveBottomNav(context: Context, enabled: Boolean) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_IMMERSIVE_BOTTOM_NAV] = enabled
        }
    }

    /** 保存技能选择器分类方式（写入 storedValue；读取侧 fromStored 兜底未知值）。 */
    suspend fun setSkillGroupMode(context: Context, mode: SkillGroupMode) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_SKILL_GROUP_MODE] = mode.storedValue
        }
    }

    /** 保存伤害计算器档位（"simple" / "professional"；读取侧未知值兜底 simple）。
     *  同时写本地毫秒时间戳（云同步 LWW 合并依据，批 3.5）。 */
    suspend fun setDamageCalcMode(context: Context, mode: String) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_DAMAGE_CALC_MODE] = if (mode == "professional") "professional" else "simple"
            prefs[KEY_DAMAGE_CALC_MODE_TS] = System.currentTimeMillis()
        }
    }

    /** 档位本地毫秒时间戳（0 = 从未本地写入；boot 云同步 LWW 比较）。 */
    fun damageCalcModeTsFlow(context: Context): Flow<Long> =
        context.settingsDataStore.data.map { prefs -> prefs[KEY_DAMAGE_CALC_MODE_TS] ?: 0L }

    /** 云同步应用远端值（不更新本地时间戳为 now——取远端值自身时间，防回环推高）。 */
    suspend fun applyRemoteDamageCalcMode(context: Context, mode: String, remoteTsMs: Long) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_DAMAGE_CALC_MODE] = if (mode == "professional") "professional" else "simple"
            prefs[KEY_DAMAGE_CALC_MODE_TS] = remoteTsMs
        }
    }

    // ── 细粒度撤回开关（合规清单 §3.2，ADR-028） ──

    /** 记住密码开关 Flow（默认 false，可单独撤回）。 */
    fun rememberPasswordFlow(context: Context): Flow<Boolean> =
        context.settingsDataStore.data.map { prefs ->
            prefs[KEY_REMEMBER_PASSWORD] ?: false
        }

    /** 样本贡献（战斗画面）开关 Flow（默认 false，opt-in 需单独授权）。 */
    fun sampleContributionFlow(context: Context): Flow<Boolean> =
        context.settingsDataStore.data.map { prefs ->
            prefs[KEY_SAMPLE_CONTRIBUTION] ?: false
        }

    /** 反馈/截图上送开关 Flow（默认 false，可单独撤回）。 */
    fun feedbackScreenshotFlow(context: Context): Flow<Boolean> =
        context.settingsDataStore.data.map { prefs ->
            prefs[KEY_FEEDBACK_SCREENSHOT] ?: false
        }

    /** 推送标识（统一样本）开关 Flow（默认 false，opt-in 需单独授权）。 */
    fun samplePushFlow(context: Context): Flow<Boolean> =
        context.settingsDataStore.data.map { prefs ->
            prefs[KEY_SAMPLE_PUSH] ?: false
        }

    /** 写入记住密码开关（false = 撤回：调用方需擦除本地加密凭据）。 */
    suspend fun setRememberPassword(context: Context, enabled: Boolean) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_REMEMBER_PASSWORD] = enabled
        }
    }

    /** 写入样本贡献开关。 */
    suspend fun setSampleContribution(context: Context, enabled: Boolean) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_SAMPLE_CONTRIBUTION] = enabled
        }
    }

    /** 写入反馈/截图上送开关。 */
    suspend fun setFeedbackScreenshot(context: Context, enabled: Boolean) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_FEEDBACK_SCREENSHOT] = enabled
        }
    }

    /** 写入推送标识（统一样本）开关。 */
    suspend fun setSamplePush(context: Context, enabled: Boolean) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_SAMPLE_PUSH] = enabled
        }
    }

    /** 样本贡献引导弹窗是否已展示（默认 false，展示过即不再弹）。 */
    fun sampleOnboardingShownFlow(context: Context): Flow<Boolean> =
        context.settingsDataStore.data.map { prefs ->
            prefs[KEY_SAMPLE_ONBOARDING_SHOWN] ?: false
        }

    /** 标记样本贡献引导弹窗已展示。 */
    suspend fun setSampleOnboardingShown(context: Context, shown: Boolean) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_SAMPLE_ONBOARDING_SHOWN] = shown
        }
    }

    // 队伍编辑公开/私有切换引导（2026-11-20）：勾选「不再提示」后写标记，
    // 此后点击模式横幅直接切换（Web 同款交互，key=loy.team_edit.modeGuideDismissed.v1 对应物）。
    private val KEY_TEAM_MODE_GUIDE_DISMISSED = booleanPreferencesKey("team_mode_guide_dismissed")

    /** 公开/私有切换引导「不再提示」标记（默认 false = 仍弹）。 */
    fun teamModeGuideDismissedFlow(context: Context): Flow<Boolean> =
        context.settingsDataStore.data.map { prefs ->
            prefs[KEY_TEAM_MODE_GUIDE_DISMISSED] ?: false
        }

    /** 写入公开/私有切换引导「不再提示」标记。 */
    suspend fun setTeamModeGuideDismissed(context: Context, dismissed: Boolean) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_TEAM_MODE_GUIDE_DISMISSED] = dismissed
        }
    }

    // 队伍编辑个体值加点说明弹窗「不再提示」（2026-11-21 · RM-UI-011）：
    // 勾选后才落标记（账号级权威在服务端 /settings/ui-hints，本键是离线镜像，
    // Web key=loy.team_edit.ivTipSeen.v1 的对应物；未勾选确认不写本键）。
    private val KEY_TEAM_IV_TIP_DISMISSED = booleanPreferencesKey("team_iv_tip_dismissed")

    /** 个体值说明弹窗「不再提示」标记（默认 false = 仍会弹）。 */
    fun teamIvTipDismissedFlow(context: Context): Flow<Boolean> =
        context.settingsDataStore.data.map { prefs ->
            prefs[KEY_TEAM_IV_TIP_DISMISSED] ?: false
        }

    /** 写入个体值说明弹窗「不再提示」标记（只在用户勾选确认时调用）。 */
    suspend fun setTeamIvTipDismissed(context: Context, dismissed: Boolean) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_TEAM_IV_TIP_DISMISSED] = dismissed
        }
    }

    // 每日特性快评「不再弹出」账号级开关（2026-11-26 用户口径）：
    // 账号级权威在服务端 /settings/ui-hints（键 daily_quiz_opt_out），本键是离线镜像
    // （对齐 Web core/dailyQuizPreference.ts 的 loy.dailyQuiz.optOut.v1）。
    private val KEY_DAILY_QUIZ_OPT_OUT = booleanPreferencesKey("daily_quiz_opt_out")

    /** 「不再弹出每日特性评价」开关（默认 false = 照常弹）。 */
    fun dailyQuizOptOutFlow(context: Context): Flow<Boolean> =
        context.settingsDataStore.data.map { prefs ->
            prefs[KEY_DAILY_QUIZ_OPT_OUT] ?: false
        }

    /** 读「不再弹出每日特性评价」开关（出题口即时判定用）。 */
    suspend fun isDailyQuizOptOut(context: Context): Boolean =
        context.settingsDataStore.data.first()[KEY_DAILY_QUIZ_OPT_OUT] ?: false

    /** 写「不再弹出每日特性评价」开关（本地镜像立即生效；账号级推送由调用方负责）。 */
    suspend fun setDailyQuizOptOut(context: Context, optedOut: Boolean) {
        context.settingsDataStore.edit { prefs ->
            prefs[KEY_DAILY_QUIZ_OPT_OUT] = optedOut
        }
    }
}
