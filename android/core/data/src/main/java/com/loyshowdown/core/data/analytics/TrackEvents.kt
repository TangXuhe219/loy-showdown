package com.loyshowdown.core.data.analytics

/**
 * 运营埋点事件名常量（此文件由 tools/gen_analytics_schema.py 自动生成，勿手改；改 packages/analytics-schema/events.json 后重跑生成器。）
 *
 * schema_version = 1.2
 * 事件字典：packages/analytics-schema/events.json
 */
object TrackEvents {
    /** 应用启动（冷启动 / 页面加载）。首次启动须上报，用于区分「新装用户」与「回访用户」。 */
    const val APP_LAUNCH = "app_launch"
    /** 会话开始（首事件，或空闲 ≥30 分钟后重新开始）。DAU / 留存 / 粘性的唯一计算源（ADR-048 AD-7）。 */
    const val SESSION_START = "session_start"
    /** 会话结束（切分时上报）。 */
    const val SESSION_END = "session_end"
    /** 进入后台（Web / Windows 用 visibilitychange；Android 用 ProcessLifecycleOwner）。 */
    const val APP_BACKGROUND = "app_background"
    /** 回到前台。 */
    const val APP_FOREGROUND = "app_foreground"
    /** 注册成功。拉新漏斗的关键节点。 */
    const val USER_REGISTER = "user_register"
    /** 登录成功（含会话恢复的自动登录）。 */
    const val USER_LOGIN = "user_login"
    /** 隐私政策同意状态变更（ADR-027 门禁）。 */
    const val PRIVACY_CONSENT_CHANGED = "privacy_consent_changed"
    /** 页面浏览（进入页面时上报，全量自动挂载）。 */
    const val PAGE_VIEW = "page_view"
    /** 离开页面时上报（携带停留时长）；停留 <1s 的忽略以减少噪音。 */
    const val PAGE_LEAVE = "page_leave"
    /** 查看精灵详情。 */
    const val PET_DETAIL_VIEW = "pet_detail_view"
    /** 查看技能详情。 */
    const val SKILL_DETAIL_VIEW = "skill_detail_view"
    /** 查看属性克制表。 */
    const val TYPE_CHART_VIEW = "type_chart_view"
    /** 查看术语表。 */
    const val TERM_GLOSSARY_VIEW = "term_glossary_view"
    /** 使用伤害计算器（完成一次计算）。 */
    const val DAMAGE_CALC_USE = "damage_calc_use"
    /** 查看速度线排行。 */
    const val SPEED_RANKING_VIEW = "speed_ranking_view"
    /** 使用精灵对比工具。 */
    const val PET_COMPARE_USE = "pet_compare_use"
    /** 查看数据枢纽。 */
    const val DATA_HUB_VIEW = "data_hub_view"
    /** 新建阵容。 */
    const val TEAM_CREATE = "team_create"
    /** 保存阵容编辑（核心动作 A）。体现用户已完成一次有实际投入的配置行为。 */
    const val TEAM_EDIT_SAVE = "team_edit_save"
    /** 使用阵容码 / 截图识别导入。 */
    const val LINEUP_SCAN_USE = "lineup_scan_use"
    /** 分享阵容（生成分享图 / 分享链接）。 */
    const val LINEUP_SHARE = "lineup_share"
    /** ADR-089 阵容漏斗第 3 层：发布阵容到广场。与 team_edit_save（第 1 层保存）配合度量「保存→发布」转化。 */
    const val TEAM_PUBLISH_PLAZA = "team_publish_plaza"
    /** ADR-089 阵容漏斗第 2 层：云同步上传（POST /teams/sync|incremental）。trigger 维度区分手动按钮与保存后自动触发，度量自动同步上线效果。 */
    const val TEAM_SYNC_UPLOAD = "team_sync_upload"
    /** 进入匹配队列。 */
    const val MATCHMAKING_ENTER = "matchmaking_enter"
    /** 对局开始。 */
    const val BATTLE_START = "battle_start"
    /** 对局结束（核心动作 B）。完成一局是黏性最强的行为信号。 */
    const val BATTLE_END = "battle_end"
    /** 查看对局复盘。 */
    const val BATTLE_REPLAY_VIEW = "battle_replay_view"
    /** 开启悬浮助手（能力入口，Windows / Android 特有能力）。悬浮助手为各端主推内容与唯一付费点（用户 2026-09-20 裁定），本域事件构成商业化漏斗的骨架。 */
    const val ASSISTANT_ENABLE = "assistant_enable"
    /** 助手入口曝光（悬浮球 / 首页卡片 / 菜单入口）。漏斗顶部的分母事件：曝光→开启转化率衡量入口与引导质量。 */
    const val ASSISTANT_ENTRY_VIEW = "assistant_entry_view"
    /** 助手首次达到可用状态（悬浮窗权限授予 / 校准完成 / 绑定就绪）。安装→可用是 Android 悬浮窗权限流程的最大流失点，必须单独观测。 */
    const val ASSISTANT_SETUP_COMPLETE = "assistant_setup_complete"
    /** 玩家采纳了军师建议（实际动作与建议一致）。衡量 AI 建议的真实价值交付（HEART「任务成功」维度），是付费价值主张的核心证据；与 assistant_advice_shown 配对得出采纳率。 */
    const val ASSISTANT_ADVICE_FOLLOWED = "assistant_advice_followed"
    /** 付费点曝光（升级页 / 功能解锁墙 / 额度提示）。assistant 为唯一付费点，本事件是商业化漏斗的核心观测面；支付成功以服务端账单为准，不在客户端埋付费成功事件（L1-016 单一口径）。 */
    const val ASSISTANT_PAYWALL_VIEW = "assistant_paywall_view"
    /** 在付费点点击升级 / 解锁。付费意图的直接信号；与 view 配对得出付费点转化率。 */
    const val ASSISTANT_PAYWALL_CLICK = "assistant_paywall_click"
    /** 尝试使用悬浮助手但洛奕币余额不足（服务端 400 insufficient_balance；扣币制 5 币/局，见 routes/coins.rs）。扣币制（唯一付费点）下最重要的转化信号；与随后的广告奖励 / 每日登录 / 未来充值行为关联，得出「不足→获取」转化率。 */
    const val ASSISTANT_COIN_INSUFFICIENT = "assistant_coin_insufficient"
    /** 触发悬浮助手识别（热键 / 悬浮球）。 */
    const val ASSISTANT_SCAN_TRIGGER = "assistant_scan_trigger"
    /** 悬浮助手页面浏览（ADR-206 三页 IA：推断 / 速度线 / AI军师 / 验证）。用于 IA 切换对比（3page 占比）与验证面使用率——旧五区退场判定（5page 占比归零）以本事件为唯一依据。 */
    const val OVERLAY_PAGE = "overlay_page"
    /** 悬浮助手成功给出建议（核心动作 C）。差异化核心能力，其渗透率是产品价值的关键指标。 */
    const val ASSISTANT_ADVICE_SHOWN = "assistant_advice_shown"
    /** 发布文章 / 攻略。内容生产侧指标。 */
    const val ARTICLE_PUBLISH = "article_publish"
    /** 发表图鉴评论。 */
    const val DEX_COMMENT_POST = "dex_comment_post"
    /** 点击「支持作者」入口。 */
    const val SUPPORT_AUTHOR_CLICK = "support_author_click"
    /** 使用邀请码（兑换成功）。 */
    const val INVITATION_USE = "invitation_use"
    /** 功能性失败（非崩溃：接口失败、解析失败、操作被拒等）。用于定位「功能不可用」而非「程序崩了」。 */
    const val FEATURE_ERROR = "feature_error"
    /** 搜索零结果（数据缺口信号，如用户搜索了库里没有的精灵）。 */
    const val SEARCH_NO_RESULT = "search_no_result"
    /** 客户端感知的接口失败（ADR-203 D8）。服务端 nginx 只看得到自己发出的响应，看不到端上超时 / 断网 / 网关错误——本事件补齐「用户实际遇到多少失败」。只记服务端 5xx 与网络层失败；4xx 属业务预期（未登录 / 无权限 / 参数校验）不埋，避免噪声淹没真实故障。同一 endpoint × status 60s 内只上报一次（防断网时的重试风暴）。 */
    const val API_ERROR = "api_error"
    /** 悬浮助手「排名 / 段位」屏幕识别结果（ADR-203 D8，DBT-STATS-016 的可观测化）。一场对局的首发界面探测一次：命中与否直接量化识别缺口——缺读数不是「0 名」，是没识别到。 */
    const val ASSISTANT_RANK_VISION = "assistant_rank_vision"
    /** 上报队列健康（ADR-203 D8，ADR-177 持久化队列的客户端侧指标）。只在上传失败 / 丢弃时上报——一局都没丢不需要事件，故本事件量应长期为 0。 */
    const val UPLOAD_QUEUE = "upload_queue"

    /** 全部已声明事件名（上报前合法性自检用）。 */
    val ALL: Set<String> = setOf(
        APP_LAUNCH,
        SESSION_START,
        SESSION_END,
        APP_BACKGROUND,
        APP_FOREGROUND,
        USER_REGISTER,
        USER_LOGIN,
        PRIVACY_CONSENT_CHANGED,
        PAGE_VIEW,
        PAGE_LEAVE,
        PET_DETAIL_VIEW,
        SKILL_DETAIL_VIEW,
        TYPE_CHART_VIEW,
        TERM_GLOSSARY_VIEW,
        DAMAGE_CALC_USE,
        SPEED_RANKING_VIEW,
        PET_COMPARE_USE,
        DATA_HUB_VIEW,
        TEAM_CREATE,
        TEAM_EDIT_SAVE,
        LINEUP_SCAN_USE,
        LINEUP_SHARE,
        TEAM_PUBLISH_PLAZA,
        TEAM_SYNC_UPLOAD,
        MATCHMAKING_ENTER,
        BATTLE_START,
        BATTLE_END,
        BATTLE_REPLAY_VIEW,
        ASSISTANT_ENABLE,
        ASSISTANT_ENTRY_VIEW,
        ASSISTANT_SETUP_COMPLETE,
        ASSISTANT_ADVICE_FOLLOWED,
        ASSISTANT_PAYWALL_VIEW,
        ASSISTANT_PAYWALL_CLICK,
        ASSISTANT_COIN_INSUFFICIENT,
        ASSISTANT_SCAN_TRIGGER,
        OVERLAY_PAGE,
        ASSISTANT_ADVICE_SHOWN,
        ARTICLE_PUBLISH,
        DEX_COMMENT_POST,
        SUPPORT_AUTHOR_CLICK,
        INVITATION_USE,
        FEATURE_ERROR,
        SEARCH_NO_RESULT,
        API_ERROR,
        ASSISTANT_RANK_VISION,
        UPLOAD_QUEUE,
    )

    /** 核心动作事件（北极星指标「周活跃有效用户」口径，ADR-048 AD-7）。 */
    val CORE_ACTIONS: Set<String> = setOf(
        TEAM_EDIT_SAVE,   // team_edit_save
        BATTLE_END,   // battle_end
        ASSISTANT_ADVICE_SHOWN,   // assistant_advice_shown
    )
}
