package com.loyshowdown.core.data.constants

import com.loyshowdown.core.data.BuildConfig

/**
 * 服务端配置常量（单一真相源，L1-007/L1-008）。
 *
 * 对齐 Flutter 端 lib/constants/server_config.dart：
 * - 生产地址裸域 https://loyshowdown.com（不能带 www，nginx 会 301 且 POST 不跟重定向）
 * - auth 与 teams 端点直接挂根路径（不走 /api 前缀）
 * - 鉴权：JWT 双 Token（Bearer），access 15 分钟 / refresh 30 天，
 *   客户端不解析 exp，靠 401 → refresh 被动刷新
 */
object ServerConfig {

    /**
     * 服务端根地址。
     * DEBUG 构建指向生产服务器（https://loyshowdown.com），用于真机接入真实服务端
     * 联测（2026-08-31 起；nginx 已配置根路径 API 反代 + WS 升级，见
     * deploy/nginx/loyshowdown.com.conf）。若需切回本地开发机 Rust 服务端联调，
     * 把下方 debug 分支改回 "http://<开发机 LAN IP>:8080" 即可。
     * RELEASE 保持生产地址。
     */
    val BASE_URL: String
        get() = if (BuildConfig.DEBUG) {
            "https://loyshowdown.com"
        } else {
            "https://loyshowdown.com"
        }

    // ── Auth 端点 ──
    val AUTH_LOGIN: String get() = "$BASE_URL/auth/login"
    val AUTH_REFRESH: String get() = "$BASE_URL/auth/refresh"
    val AUTH_ME: String get() = "$BASE_URL/auth/me"
    val AUTH_LOGOUT: String get() = "$BASE_URL/auth/logout"

    // ── Teams 端点 ──
    val TEAMS_GET: String get() = "$BASE_URL/teams"
    /** 全量上传覆盖（DELETE 全部 + INSERT）。 */
    val TEAMS_SYNC: String get() = "$BASE_URL/teams/sync"
    /** 增量上传（upserts + deletes）。 */
    val TEAMS_INCREMENTAL: String get() = "$BASE_URL/teams/incremental"

    // ── Pet Builds 端点 ──
    val PET_BUILDS_GET: String get() = "$BASE_URL/pet-builds"
    /** 全量上传覆盖（服务端 DELETE 全部 + INSERT，对齐 Flutter POST /pet-builds/sync）。 */
    val PET_BUILDS_SYNC: String get() = "$BASE_URL/pet-builds/sync"
    /** 增量上传（upserts + deletes，2026-08-25 新增对齐 Flutter pet_build_routes）。 */
    val PET_BUILDS_INCREMENTAL: String get() = "$BASE_URL/pet-builds/incremental"

    // ── 用户 UI 偏好端点（2026-10-25 公式 v2 · 批3.5：计算器档位三端同步）──
    val UI_PREFERENCES: String get() = "$BASE_URL/settings/preferences"

    // ── 编辑提示「不再提示」账号级标记（2026-11-21 · RM-UI-011）──
    // GET 返回扁平布尔对象（缺键 = 未勾选过）；PUT 为**合并补丁**（只覆盖给出的键）。
    // 与 UI_PREFERENCES 分端点：后者 PUT 是全量替换，单键写入会清掉其他偏好。
    val UI_HINTS: String get() = "$BASE_URL/settings/ui-hints"

    // ── AI 助手端点（ADR-045 BYOK / ADR-076 P3b Android 接入；与 Teams 等端点同款
    //     无 /api 前缀直挂形态，服务端双别名兼容）──
    /** 问答（SSE 流式：meta/delta/thinking/proposal/grounded_warning/done/error）。 */
    val AI_ASSISTANT_ASK: String get() = "$BASE_URL/ai/assistant/ask"

    // ── Beta 内测资格（2026-10-25 服务端硬闸：客户端启动闸按端查询）──
    /**
     * `GET /beta/entitlement?platform=android`。
     *
     * 服务端按平台收窄（approved 且未过期且资格覆盖 android）；与
     * `services/beta_gate.rs` 同一判定。未登录 401；无资格返回 allowed=false。
     */
    val BETA_ENTITLEMENT: String get() = "$BASE_URL/beta/entitlement?platform=android"
    /** 提交内测申请（POST /beta/apply；platform 固定 android + 客户端自动采集环境）。 */
    val BETA_APPLY: String get() = "$BASE_URL/beta/apply"
    /** 我的申请/资格状态（GET /beta/my-application?platform=android）。 */
    val BETA_MY_APPLICATION: String get() = "$BASE_URL/beta/my-application?platform=android"
    /**
     * 内测申请 Web 页（B1 2026-10-27 收敛为单一常量）。
     *
     * Web 功能站部署在 `/app/` 前缀下（SPA basename=/app）；根路径 `/beta` 会被 nginx
     * `location /` 反代到 battle-server（无页面路由）⇒ 裸 401「打不开」。此前
     * FloatingAssistantGate 与 ShowdownHubScreen 各硬编码一份 URL，曾漂移出无效链接；
     * 禁止在调用点再写字面量。
     */
    val BETA_APPLY_PAGE: String get() = "$BASE_URL/app/beta"
    /** 模型档案列表（默认优先排序）；档案 CRUD 经 profiles/{id}（ADR-045 AD-7 对齐批 2026-10-24）。 */
    val AI_ASSISTANT_PROFILES: String get() = "$BASE_URL/ai/assistant/profiles"
    fun aiAssistantProfile(id: String): String = "$BASE_URL/ai/assistant/profiles/$id"
    /** 连通性自检（不计配额不落库；reason 封闭集 ok/invalid_request/transport/decode/auth/not_found/rate_limited/bad_request/upstream）。 */
    val AI_ASSISTANT_TEST: String get() = "$BASE_URL/ai/assistant/test"
    /** 会话列表/新建（keyset 游标三项分页，20 条/页）。 */
    val AI_ASSISTANT_CONVERSATIONS: String get() = "$BASE_URL/ai/assistant/conversations"
    fun aiAssistantConversation(id: String): String = "$BASE_URL/ai/assistant/conversations/$id"
    /** 会话消息（GET 倒序 50 条/页 + 单条软删）。 */
    fun aiAssistantMessages(conversationId: String): String = "$BASE_URL/ai/assistant/conversations/$conversationId/messages"
    fun aiAssistantMessage(conversationId: String, messageId: String): String =
        "$BASE_URL/ai/assistant/conversations/$conversationId/messages/$messageId"
    /** 回答反馈（ADR-128：👍👎 锚 done.message_id）。 */
    val AI_ASSISTANT_FEEDBACK: String get() = "$BASE_URL/ai/assistant/feedback"

    /** AI 对手资格门（B4-1 对齐 Web：POST /feature/ai-opponent/permission，{hasPermission, sessionToken, modelKey}）。 */
    val AI_OPPONENT_PERMISSION: String get() = "$BASE_URL/feature/ai-opponent/permission"

    // ── SavedTeamSpec 常量（对齐 Flutter battle_protocol） ──
    const val TEAM_PURPOSE_SELF_USE: String = "selfUse"
    /** 分享用途（公开阵容；对齐 Flutter TeamPurpose.sharing，ADR-028 第二部分）。 */
    const val TEAM_PURPOSE_SHARING: String = "sharing"
    const val PACK_FAMILY_ID: String = "com.loyshowdown.official"

    /**
     * 云配置兼容标签（**不是**数据包版本）。
     *
     * 用途：队伍/精灵配置同步时与云端记录比对（`TeamSyncRepository` / `PetBuildSyncRepository`
     * 的 `pack_family_id + pack_version`），以及对战上报的兼容标签。
     * 取值必须与云端存量一致——改它会让历史云配置全部判「不兼容」而跳过。
     *
     * **数据包版本真相源另有所在**（ADR-330）：随包分发的 `assets/seed_data/manifest.json`
     * 的 `pack_version` / `build_id`，运行时经 `PetRepository.getDataVersionInfo()` 读取。
     * 禁止再用本常量当数据包版本上报（历史上这样做导致 `/check-update` 恒报 1.0.0）。
     */
    const val PACK_VERSION: String = "1.0.0"

    /**
     * @Deprecated 数据包版本占位常量，**已被 manifest 取代**（ADR-330）。
     *
     * 保留原因：仍被日志与注释引用（`[seed-check] build=`），删除会牵动无关文案。
     * 禁止用于任何上报/判定：数据包版本一律取 `PetRepository.getDataVersionInfo()`
     * （真相源 = `seed_data/manifest.json`）。历史上 `/check-update` 上报与
     * `ensureSeedDb` 刷新判据都读这两个常量 ⇒ 恒判「有新版」+ 热更永不生效。
     */
    const val DATA_VERSION: String = "1.0.0"

    /** @Deprecated 同 [DATA_VERSION]：占位值，真相源 = 数据包 manifest。 */
    const val DATA_BUILD_ID: String = "1.0.0"

    /** 网络请求超时（毫秒），与 Flutter AuthApiClient 15s 对齐。 */
    const val TIMEOUT_MS: Long = 15_000L

    /** 客户端平台标识（登录上报用）。 */
    const val DEVICE_PLATFORM: String = "android"

    // ── 彩蛋界面服务端鉴权（ADR-088 §七）──
    /** 口令裁定（POST，需登录）：**恒 200** + {allowed, reason?}（见服务端 handler 注释）。 */
    val EASTER_EGG_UNLOCK: String get() = "$BASE_URL/easter-egg/unlock"

    /**
     * 彩蛋素材（GET，需登录 + 账号白名单）：**按槽位取**，文件名由服务端白名单映射
     * （客户端不传文件名 —— 路径穿越在服务端从根上不存在）。
     */
    fun easterEggFileUrl(slot: Int): String = "$BASE_URL/easter-egg/files/$slot"

    // ── WebSocket 端点 ──
    /** WebSocket 基地址（由 BASE_URL 推导，http→ws/https→wss）。 */
    val WS_BASE_URL: String
        get() = BASE_URL.replace("https://", "wss://").replace("http://", "ws://")

    /** 通知 WebSocket 路径。 */
    const val WS_NOTIFICATIONS_PATH: String = "/ws/notifications"

    /** 完整通知 WebSocket URL。 */
    val WS_NOTIFICATIONS_URL: String
        get() = "$WS_BASE_URL$WS_NOTIFICATIONS_PATH"
}
