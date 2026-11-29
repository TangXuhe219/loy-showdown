pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "LoyShowdown"
include(":app")

// M1 模块抽离（ADR-009 §三 / Track C）：core 模块依赖单向 app → core，
// core 之间 ui→common、data→common（另 ui→data 消费模型，无环）。
include(":core:common")
include(":core:ui")
include(":core:data")

// M2 feature 拆分（ADR-009 §三 / Track F）：依赖方向 app → feature → core → loy-core，
// feature 之间禁止直接依赖、core 禁止反向依赖 feature（ADR-009 §3.3）。
// 命名对齐 ADR-029：查询 Tab 已升级为「工具」Tab，故用 :feature:tools 而非 :query。
// 骨架先就位（Phase 1），内容逐个填充（Phase 2，每 feature 一个独立 Agent 会话）。
include(":feature:tools")
include(":feature:team")
include(":feature:battle-ui")
include(":feature:plugin-host")

// M2 feature 拆分扩展（审计报告 P3-5，2026-09-01）：app/ui/screens 38 个 Screen 按域拆出，
// social（社交/社区/文章）/ message（消息/会话/公告）/ account（账号/资料/反馈）三个模块；
// 聚合容器（PartyHub/ShowdownHub/Leaderboard/Splash/Settings）留 app 壳（ADR-009 §3.2）。
include(":feature:social")
include(":feature:message")
include(":feature:account")

// 通用 AI 助手（ADR-045 AD-7 对齐批 2026-10-24 · Android 对齐欠账 B2）：
// 多模型档案 + 会话管理 + SSE 流式对话，与 web-app AiAssistantPage/AiModelProfilesPage 同契约。
include(":feature:ai-assistant")

// 独立监控应用（ADR-416 · 2026-11-26）：与主应用完全隔离的包名/签名/进程。
// 共享代码（无障碍驱动/导航状态机/OCR/采集/上传）在 :spectate-core，禁止复制粘贴（L2-011）。
include(":spectate")
include(":spectate-core")
