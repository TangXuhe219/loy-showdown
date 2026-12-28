//! `protocol-wire` —— RKPP / BE21 协议解包（**纯逻辑层，零平台依赖**）。
//!
//! 职责：把抓到的**单条连续会话字节流**切成协议帧、解密 `0x4013` 业务帧、定界 TGCP internal
//! header，并如实产出结构统计。**不做 protobuf 语义解释**（E-07 语义未解，见 `tgcp` 模块说明）；
//! 但按 ADR-043 §C.4 提供**结构走查**（`wire_walk`）——只测量 tag / wire type / 字段边界与原值，
//! 不解释字段含义、不推断字段名。
//!
//! 移植来源：`tools/protocol/`（`be21.py` / `crypto.py` / `tgcp.py`）——按 L1-001，Python 开发机
//! 工具层不进 `core/`，但**算法本身是平台无关的纯逻辑**，按 ADR-014 Q1 / ADR-040 §3.3 路线 B
//! 独立重写为本 crate；第三方实现仅作认知来源，未取用其任何实体数据（R-3）。
//!
//! 分层纪律（ADR-014 §一）：
//! - 本 crate = **纯逻辑层**，必须收敛为**唯一实现**（各端禁止复制副本，L1-016）；
//! - 取流前的平台适配（pcap / Npcap / VpnService 等）属**平台取流适配**，不得进入本 crate（R-2a）；
//! - 出参契约与 `tools/protocol/schemas/session.schema.json` 同名同义（L1-012）。

pub mod battle_action;
/// et=4 伤害来源单点分类与帧/施放锚（ADR-553 Gate 0；离线只读工具消费）。
pub mod damage_origin;
/// 游戏内「羁绊排行」协议解码（0x0492；ADR-384/ADR-385，手写字段直读）。
pub mod rankboard;
pub mod battle_creatures;
/// 语料层 B：`battle_replay/v1` 录制器与结构校验（**ADR-308 D1/D7 唯一实现**）。
/// 存「解密后的协议明文 + 方向 + 到达时刻」，不存链路原始帧（不落会话密钥）。
pub mod battle_replay;
pub mod battle_truth;
/// 采集/协议通道健康状态机（**ADR-306 W1 唯一实现**）：三态 + 原因码，
/// 平台只喂事实（帧/消息号/场景提示）、只按状态渲染。
pub mod capture_health;
/// 回放语料与混沌注入骨架（**ADR-306 W3**）：确定性扰动（丢帧/重复/乱序/截尾）+
/// 健康状态机回放与不变量断言，供回归门禁与一键取证产物复用。
/// 共鸣魔法**动作**真值（0x130c magic_op；与「携带」「回放观测」严格区分，见模块头）。
pub mod resonance;
pub mod replay;
/// PVE 野怪展示字段（ADR-288 §八）：性格（占位值判未定）/ 身高 / 体重 / 声音 / 最大生命。
pub mod wild_encounter;
// 面板呈现真值（2026-11-03）：字段级 {value, source, reason} 三态，UI 只渲染不推导。
// v2（ADR-351 P2，2026-11-17）：表B B1~B9/B12 + 中文显示串。
pub mod panel_truth;
// 面板显示串生成（ADR-351 表B 拍板1）：B2/B3/B4/B5/B6/B8 句式单点，panel_truth 消费。
pub mod panel_display;
// 技能占位名过滤单表（ADR-351 表B B7）：三端表并集上收；P3 双端薄壳消费。
pub mod placeholder_skills;
// 技能类别表（脱离/迅捷）——由 tools/gen_skill_classes.py 从种子库生成，禁止手改。
pub mod skill_classes_generated;
/// 技能表合并单点（ADR-481 D1）：seed 优先 + game_conf / 143 supplement 补缺。
/// `battle_replay_gate` 与 `boundary-common::replay_bundle::load_skill_specs` 共用，禁止各写一份。
pub mod skill_table;
/// 0x1316 逐槽随机位元数据（ADR-233）：`PetData.pet_type` 判随机、`param` 给属性。
pub mod battle_init_slots;
pub mod battle_result;
pub mod battle_roster;
pub mod be21;
/// 协议 buff 状态账（ADR-198）：快照 + 增量 + 特性身份 → 跨端 JSON 契约。
/// **三端唯一实现**（L1-016）：Windows / Android 都消费这一份，禁止各端另写合并逻辑。
pub mod buff_state;
pub mod creature;
/// 能力矩阵（ADR-423 D2）：模式 × 功能可用性判定单源（事实驱动、三态、单一结论码）。
pub mod capability;
/// 协议伤害账（ADR-423 D1）：`et=4` 伤害行 → 施放级「实际伤害」聚合单源。
pub mod damage_ledger;
pub mod devotion_buff;
pub mod devotion_state;
pub mod crypto;
pub mod direction;
/// buff/效果 id → 配置名（**自动生成**，`tools/protocol/gen_effect_names_from_rkpp.py`）。
/// 与桌面 `effectNames.generated.ts` 同一次运行、同一数据源生成（L1-016 单源）。
pub mod effect_names_generated;
/// 协议 buff → 引擎效果归一所需的配置事实（**自动生成**，同一生成器）：
/// `buff_type` / `groupsigns` / `add_des` / buffbase 属性增量 / 特性授予链（ADR-199）。
pub mod buff_meta_generated;
/// 补充技能名表（**自动生成**，`tools/protocol/gen_skill_names_from_backfill.py`）：
/// 游戏配置里的「技能名 ↔ id」配对，补种子库 `skills` 未收录的应对技/通用技等。
pub mod skill_names_extra_generated;
pub mod error;
pub mod faint;
/// 每局身份校验（ADR-225 AD-1/AD-3）：锚点 × roster 判定 + 角标裁决。
/// 三端单源（Windows / Android via FFI / 采集 Agent），禁止各端复制（L1-003 / L1-016）。
pub mod identity_verdict;
pub mod capture_file;
pub mod flows;
pub mod live_decode;
pub mod layout;
pub mod enter_lineup;
pub mod lineup;
/// 通用 protobuf 字段树（**调试视图专用**，ADR-213）：只在协议开发者窗展开字段边界，
/// 不参与任何解析决策；嵌套子消息为启发式判定，节点带 `heuristic` 自证（L1-019）。
pub mod pb_tree;
pub mod pet_box;
/// RM-ARCH-007 离线段第一批：回放闸规则性预期探针（数值型前两条：
/// 能耗一致性 / 伤害↔HP 差分；四分类 engine_rule_violation | protocol_field_missing |
/// data_mapping_error | probe_inconclusive）。纯函数消费 `faint` 事件流，
/// 离线（回放闸）与后续实时段（悬浮助手）共用同一实现（L1-016）。
pub mod probe_rules;
/// PVP 排名协议解码（0x462/0x460/0x46b；2026-12-25 名次补抓）。
pub mod pvp_rank;
pub mod round_assembly;
pub mod round_replay;
pub mod session;
pub mod starter;
pub mod tgcp;
pub mod timing_probe;
pub mod turn;
pub mod wire_walk;

pub use direction::Direction;
pub use error::ProtocolWireError;

/// 本 crate 版本（battle_ledger `parser_rev` 用；编译期注入，避免运行期读包元数据）。
pub const CRATE_VERSION: &str = env!("CARGO_PKG_VERSION");

// ---- 帧切分（E-01 / E-02）----
pub use be21::{
    command_histogram, command_name, header_reject_reason, is_known_command, key_ascii,
    make_reject_sample, packet_abs_seq, scan_flow, scan_flows, scan_run, session_key,
    summarize_rejects, unknown_commands, validate_be21_header, Be21HeaderReject, Be21Packet,
    Be21RunScan, Be21ScanStats, RejectReason, TailReason, WireRun,
};

// ---- 链路层 / IPv4·IPv6 / TCP 解析、逐帧扫描与 TCP 流重组（Android 自取流：TUN 裸 IP 包 → `WireRun`）----
pub use flows::{
    extract_tcp, ipv4_addr, ipv4_str, ipv6_addr, parse_ipv4, parse_ipv6, parse_link, parse_tcp,
    reassemble, scan_frames, seq_delta, tcp_flag_names, FlowChunk, FlowKey, FlowReassembler,
    FlowRun, FrameScanStats, Ipv4Packet, Ipv6Packet, NetworkLayer, RawFrame, ReassembledFlow,
    TcpHeader, TcpSegment, DLT_EN10MB, DLT_NULL, DLT_RAW, ETHERTYPE_IPV4, ETHERTYPE_IPV6,
    ETHERTYPE_QINQ, ETHERTYPE_VLAN, IPPROTO_TCP, IPV4_MIN_HEADER, IPV6_MIN_HEADER, SEQ_HALF,
    SEQ_MOD, TCP_MIN_HEADER,
};

// ---- 解密与 trailer 校验（E-04 / E-05）----
pub use crypto::{
    decrypt_body, inspect_body, parse_key, verify_trailer, BodySkeleton, SkeletonTally,
    SkeletonTallies,
};

// ---- TGCP header 定界（E-06）----
pub use tgcp::{
    c2s_criteria_ok, parse_tgcp_header, payload_head_looks_like_tag, s2c_criteria_ok, HeaderTally,
    HeaderTallies, TgcpHeader, TgcpStatus,
};

// ---- protobuf wire 结构走查（E-07 骨架判定 / 走查停点；唯一实现）----
pub use wire_walk::{
    field_sequence, read_varint, walk_proto, WalkResult, WireField, WireValue, MAX_VARINT_BYTES,
    PROTOBUF_MAX_FIELD_NO, REASON_FIELD_NO_OUT_OF_RANGE, REASON_FIELD_NO_ZERO,
    REASON_FIXED32_OUT_OF_RANGE, REASON_FIXED64_OUT_OF_RANGE, REASON_GROUP_UNCLOSED,
    REASON_LEN_PREFIX_TRUNCATED, REASON_STRAY_END_GROUP, REASON_TAG_VARINT_TRUNCATED,
    REASON_VARINT_TRUNCATED, WALK_EXACT, WIRE_END_GROUP, WIRE_FIXED32, WIRE_FIXED64,
    WIRE_LENGTH_DELIMITED, WIRE_START_GROUP, WIRE_VARINT,
};

// ---- 布局模板查表解码（E-06 proto_end → E-07 骨架 / 尾块；只读消费侧）----
pub use layout::{
    decode_payload, hex_lower, layout_id_for, load_layouts, load_template_file, parse_template_json,
    template_filename, validate_template_data, LayoutDecode, LayoutTable, LayoutTemplate,
    LayoutTemplateError, UnmodeledWireFacts, WireSequenceItem, LAYOUTS_DIRNAME, STATUS_NO_MATCH,
    STATUS_PARSED, STATUS_UNMODELED, TAIL_MODE_FIXED, TAIL_MODE_VARIABLE, TEMPLATE_SCHEMA,
};

// ---- 会话事件（E-09 / E-10 / E-12 / E-13 查表；原字节两档独立通道）----
pub use session::{
    collect_session_events, decode_path_for, FieldValue, FrameClock, Payload, PayloadField,
    SessionEvent, SessionFrame, DECODE_PATH_FAILED, DECODE_PATH_NOT_APPLICABLE,
    DECODE_PATH_SCHEMA_PAYLOAD, DECODE_PATH_WIRE, EVENT_KIND_UNKNOWN, SESSION_FIELD_FRAME_HEADER_BYTES,
    SESSION_FIELD_TAIL_BYTES, SESSION_FIELD_TRAILER_BYTES, SESSION_FIELD_UNMODELED_BYTES,
    SESSION_FIELD_UNMODELED_WIRE, SESSION_SCHEMA_VERSION, STATUS_NOT_APPLICABLE,
};

// ---- `0x1316` 阵容快照抽名（线 A：协议 → 视觉约束，供 E-20 注入 `set_recognition_whitelist`）----
pub use lineup::{
    extract_lineup_snapshot, LineupSnapshot, LINEUP_FIELD_ENTITY, LINEUP_FIELD_ENEMY_SIDE,
    LINEUP_FIELD_MEMBER, LINEUP_FIELD_MEMBER_LIST, LINEUP_FIELD_MY_SIDE, LINEUP_FIELD_PET_NAME,
    LINEUP_MSG_TYPE,
};

// ---- `0x131a` 回合观测抽取（E-15 协议侧证据观测量；PENDING-B2-3 解除条件①）----
pub use turn::{
    extract_turn_magic_usage, extract_turn_observation, extract_turn_skill_pools, magic_usage_json,
    skill_pools_json, MagicUsage, PetSkillPool, TurnObservation, TURN_MSG_TYPE,
};

// ---- `0x3bc` 首发界面数据推送 → 我方阵容（「开局前阵容真值」；缺口台账 L-6 定论落地）----
pub use starter::{extract_starter_lineup, OpponentProfile, StarterLineup, STARTER_MSG_TYPE, STARTER_REDACT_PATHS};
pub use creature::{
    creatures_json, extract_creatures, CreatureData, StatValue, CREATURE_MSG_TYPE,
};
// ---- ADR-114：对局 creature 块形态级身份（0x1316 阵容 / 0x131a 回合；entity_id + form_conf）----
pub use battle_creatures::{
    extract_lineup_creatures, extract_round_creatures, form_conf_meta, form_conf_seed_json,
    form_conf_seed_len, lineup_creatures_json, pet_conf_form_id, pet_conf_name,
    pet_conf_trait,
    round_creatures_json,
    whitelist_pairs_json_by_slot,
    wish_strike_counter_dam_type,
    wish_strike_dam_type, BattleCreature, DynamicSkillEntry, FormConfMeta, LineupCreatures,
    RoundCreatures, WISH_STRIKE_COUNTER_ID_MAX, WISH_STRIKE_COUNTER_ID_MIN, WISH_STRIKE_ID_MAX,
    WISH_STRIKE_ID_MIN,
};
pub use battle_action::{
    battle_action_json, extract_battle_action, BattleAction, ACTION_DECLARE_MSG_TYPE,
    ACTION_SELECT_MSG_TYPE,
};
pub use battle_result::{
    battle_result_json, extract_battle_result, BattleResult, PetSyncObs, RESULT_MSG_TYPE,
    RoleSyncObs,
};
pub use battle_roster::{
    battle_result_name, extract_battle_roster, BattleRoster, BattleSettle, ROSTER_MSG_TYPE,
};
pub use faint::{
    extract_perform_deaths, extract_perform_events, perform_events_json, PerformDeaths,
    PerformEvent, PetDeath, PERFORM_MSG_TYPE,
};

// ---- ADR-125 回合时长标定探针（`0x131a` 到达序列 / 动作帧 / 表演帧的 `[timing]` 观测行）----
pub use timing_probe::{
    action_arrival_line, perform_arrival_line, TurnArrival, TurnTimingProbe, TurnTimingState,
};

// ---- ADR-295 精灵盒子：账号级全量收藏 + 盒子布局 + 玩家档案（三端单源）----
pub use pet_box::{
    extract_bag_teams, scan_payload, scan_pet_box_frames, BagInfo, BagTeam, BoxLayout, PayloadScan, PetBoxAccumulator, PetRecord, PetSkillSlot, PetStat,
    PlayerProfile, SnapshotMeta, BOX_COLUMNS, BOX_SLOT_COUNT, PET_ATTR_KEYS,
    PET_BOX_FIELD_TABLE_REV, PET_BOX_SCHEMA_VERSION,
};
