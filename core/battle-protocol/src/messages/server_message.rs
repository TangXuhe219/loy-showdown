use serde::{Deserialize, Serialize};

use crate::models::{BattleEvent, BattleState, EvolutionDirectionSpec, PetPreviewSpec};

use super::legal_skill_choice::LegalSkillChoice;

/// 服务端 → 客户端消息聚合。
///
/// JSON 契约与 Dart `ServerMessage` 完全对齐：
/// - 顶层 `type` 标签区分 15 种消息（snake_case）
/// - 字段 snake_case，可选字段缺省省略
/// - 本类型同时是 Web/Android/Tauri 客户端解析的权威契约（铁律 D）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMessage {
    EvtRoomCreated {
        room_id: String,
        player_id: String,
    },
    EvtRoomJoined {
        room_id: String,
        player_id: String,
    },
    EvtOpponentJoined {
        opponent_name: String,
        enemy_team: Vec<PetPreviewSpec>,
        opponent_avatar_url: Option<String>,
    },
    EvtOpponentConfirmed,
    EvtBattleStart {
        state: BattleState,
        /// ADR-027：开局基线 312 维特征（[side0, side1]，base64 f64 LE；null=未编码）。
        #[serde(default)]
        state_features: Option<Vec<Option<String>>>,
    },
    EvtAwaitAction {
        turn: i32,
        legal_skill_choices: Vec<LegalSkillChoice>,
        /// 2026-10-31（眩晕回合合法动作）：本回合「等待」是否合法（引擎
        /// `LegalActionGenerator` 单源判定，仅眩晕时 true）。加法字段，缺省 false，
        /// 旧客户端（Android / Web 尚未消费）忽略该键行为不变；提交方式 =
        /// `{"type":"wait"}`（`ClientMessage::Wait`）。
        #[serde(default)]
        wait_legal: bool,
    },
    EvtAwaitSwitch {
        turn: i32,
        alive_pet_ids: Vec<String>,
        source: String,
    },
    EvtAwaitEvolutionDirection {
        turn: i32,
        pet_id: String,
        pet_name: String,
        leader_form_names: Vec<String>,
        leader_form_token_icons: Option<Vec<String>>,
        /// 会话W（2026-09-08）加法字段：方向候选完整信息（形态名 + 特性 + 属性，
        /// 对齐引擎 LeaderFormInfo 与互搏页同口径；Web B11 消费此键，修既往
        /// leader_form_names 与 Web directions 键名断链）。types 引擎无数据时为空数组。
        #[serde(default)]
        directions: Vec<EvolutionDirectionSpec>,
    },
    EvtTurnResult {
        turn: i32,
        events: Vec<BattleEvent>,
        state: BattleState,
        state_features: Option<Vec<Option<String>>>,
    },
    EvtBattleEnd {
        winner_id: String,
        reason: String,
        state: Option<BattleState>,
    },
    EvtError {
        code: String,
        message: String,
    },
    EvtReconnect {
        state: BattleState,
        awaited_turn: i32,
        legal_skill_choices: Vec<LegalSkillChoice>,
        pending_your_action: bool,
        /// 2026-10-31：与 `EvtAwaitAction.wait_legal` 同义（重连恢复等待动作可用态）。
        #[serde(default)]
        wait_legal: bool,
    },
    EvtOpponentDisconnected {
        remaining_seconds: i32,
    },
    EvtOpponentReconnected,
    // M3：神秘人挑战广播（对齐 Dart ChallengeBroker 推送的 match_challenge 事件）。
    EvtMatchChallenge {
        challenge_id: String,
        expires_in_seconds: i32,
        pack_family_id: String,
    },
    // C6：聊天新消息实时推送（对齐 Dart ChatWebSocketHandler 推送语义；
    // 双通道：WS 实时 + REST 轮询兜底，见 loy_showdown_全栈开发规范 L2-007）。
    EvtNewMessage {
        conversation_id: String,
        message_id: String,
        sender_id: String,
        sender_name: String,
        content: String,
        created_at: String,
    },
    // C6：新通知推送（recipient 在线时实时推送；未读计数供角标即时更新）。
    EvtNotification {
        notification_id: String,
        ntype: String,
        source_title: String,
        content_preview: String,
        unread_count: i64,
    },
    EvtPong {
        timestamp: Option<i32>,
    },
}