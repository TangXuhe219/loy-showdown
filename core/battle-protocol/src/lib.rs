pub mod banner_crosscheck;
pub mod banner_evidence;
// ADR-273 D9：排名/段位/赛季解析与名次带映射**单源**（FFI 给 Android、WASM 给 Web/Windows；
// 纯函数无 IO，禁止各端再写一份正则/边界）。接线状态见模块头 `[TODO P0-R-2]`。
pub mod rank_metrics;
// ADR-320 §6.1：段位名唯一真相源 = `PVP_RANK_CONF` 生成表（`id` = 累计星 = 协议
// `pvp_rank_star` 同空间；三端禁止各自再造映射）。生成物禁止手改，改数据源后重跑
// `python tools/protocol/gen_pvp_rank_conf.py <PVP_RANK_CONF.json>`（`--check` 校验过期）。
pub mod pvp_rank_conf_generated;
pub mod messages;
pub mod models;
pub mod utils;

// Re-export all public types from models
pub use models::{
    BattleActionSpec, BattleEvent, BattlePhase, BattleResult, BattleState, DamageEvent,
    DevolutionStageSpec, DevotionType, EvolutionDirectionSpec, FaintEvent, FormTransformEvent, FormationTemplateSpec,
    FormationTemplateMatchRequest, FormationTemplateRelatedLineupsRequest, LeaderBaseStatsSpec,
    LeaderFormSpec, LeaderTransformEvent, MarkAppliedEvent, MarkCategorySpec, MarkConsumedEvent,
    MarkTypeSpec, PetBuildEntry, PetPreviewSpec, PetRuntime, PetSpec, PhaseStartEventData,
    PreviewSkillSpec, PreviewStatsSpec, QiaoBianScope, ResonanceEvent, ReviveEvent, SavedPetBuildEntry, SavedPetBuildSpec,
    SavedTeamSpec, SideRuntime, SkillCategory, SkillRuntime, SkillSpec, SkillUsedEvent,
    StatBuffKind, StatBuffSpec, StatStageChangedEvent, StatStagesSpec, StatusAppliedEvent,
    StatusClearedEvent, StatusEffectSpec, StatusTickEvent, StatusTypeSpec, SwitchEvent,
    DiceEffectsClearedEvent, DiceRolledEvent, TeamBuildSpec, TeamMarkSpec, TeamSpec,
    TraitTriggeredEvent, WeatherChangedEvent, WeatherSpec,
    AppUpdateAction, AppUpdateInfo, DataUpdateAction, DataUpdateInfo, FileEntry, ForceUpdateInfo,
    GrayLevel, HotUpdateInfo, PackVersionInfo, UpdateAction, UpdateCheckRequest,
    UpdateCheckResponse,
};

// Re-export all public types from messages
pub use messages::{
    LegalSkillChoice, ReqChooseEvolutionDirection, ReqChooseSkill, ReqChooseSwitchPet,
    ReqConfirmStarter, ReqCreateRoom, ReqForfeit, ReqJoinRoom, ReqPing, ReqReconnect,
    ReqSwitchPet, ServerMessage,
};

// Re-export all public types from utils
pub use utils::{
    build_id_later_than, compare_build_id, compare_semver, semver_greater_or_equal,
    semver_less_than,
};