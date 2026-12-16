//! B2-2 解析流水线：命中 TCP 段 → 流重组（增量 `snapshot`）→ BE21 切分 → `0x1002` 采钥 →
//! `0x4013` 解密 → TGCP 定界 → `0x1316` 阵容白名单 + `0x131a` 回合观测事件（E-15 观测量）。
//! ADR-125 增补：`[timing]` 时长标定观测行（`0x131a` 同值到达序列 / `0x130b` 锁招 / `0x1324`
//! 到达）——只落原始时刻，不解释语义（离线分析见 `tools/protocol/timing_calibration.py`）。
//!
//! 规范依据：线 B2 规范 §B2-2（原文设计意图）+ §B2-3（契约节流）；
//! 管线步骤参考 `core/ffi/src/lib.rs` `FfiFlowCollector::ingest_batch`（scan → reassemble →
//! scan_flow → ACK 采钥 → `0x1316` 白名单抽取），但取流模式换成 **`FlowReassembler::snapshot()`
//! 增量**（A1 落地的非消费出口），禁整流重扫 O(n²)。
//!
//! 增量原理（正确性依据）：`be21::scan_run` 对不完整尾部显式停点（`TailReason`：整包越界 /
//! 固定头不足 / 无 magic 三态都停在**可续扫位置**），故每 run 只需记录「已消费到的字节偏移」
//! （= 上次 `scan_run` 的 `stopped_at`），新批次只扫 `[cursor..]` 后缀——BE21 帧跨批到达时
//! 停在帧头，等后续字节续扫；切出的帧集合与一次性全量扫描**逐帧一致**（A3 回放对账实证）。
//!
//! 纪律移植（flows.rs 头注释同款）：
//! - **不猜测**：`0x1002` 密钥长度不符不采纳；方向锚未定不发数据类事件（计数）；帧钟反查
//!   不到不发（不填 0，L1-019）；
//! - **不伪装**：非 TCP / 端口不符在 `filter_frame` 已判 `Miss`，不入本流水线；
//! - **不跨缺口拼接**：`snapshot()` 的 runs 恒不含 pending 字节（A1 语义）；
//! - **逐段时刻无损**：事件帧钟仅由 `FlowChunk` 逐段反查，禁流级首尾近似。
//!
//! key 边界（R-3）：key 内存持有、不出进程、不落盘、不入库。**采钥 = 每流持钥**（2026-10-13
//! DBT-PROTO-012 定案：游戏真实模型为每条 TCP 连接独立持钥——refimpl `FlowState` 同构证据 +
//! live 语料三流三钥实证；此前「全局最后覆盖」语义在多连接语料下与参照实现对账恒红）：
//! `0x1002` 写入**所属流**的密钥表（同流后写覆盖）；`shared.key` 退化为「最近采纳的全局
//! 兜底钥」（供采集晚于握手的无钥流回退，refimpl `preset_key` 传播同义）。「新对局换钥」的
//! 游标清理只在 ①进程首钥 或 ②**同流**换钥 时触发（B2-4 语义收窄——并行新流的异钥是
//! 同一对局的并发连接，不再误触全局游标清理）——本模块句柄为进程级（§B2-4），跨登录存活。

use std::collections::HashMap;

use protocol_wire::be21::{self, Be21Packet};
use protocol_wire::crypto::{self, TRAILER_TAIL_LEN};
use protocol_wire::direction::Direction;
use protocol_wire::battle_roster::{battle_result_name, extract_battle_roster, BattleRoster, ROSTER_MSG_TYPE};
use protocol_wire::faint::{
    extract_perform_deaths, PerformEvent, PERFORM_MSG_TYPE, PREPLAY_MSG_TYPE, PVP_PERFORM_MSG_TYPE,
};
use protocol_wire::flows::{FlowKey, FlowReassembler, TcpSegment, ONLINE_GAP_RESYNC_WAIT_USEC};
use protocol_wire::lineup::LINEUP_MSG_TYPE;
use protocol_wire::starter::{extract_starter_lineup, STARTER_MSG_TYPE, STARTER_REDACT_PATHS};
use protocol_wire::tgcp;
use protocol_wire::turn::{extract_turn_observation, TURN_MSG_TYPE};
use protocol_wire::timing_probe::{
    action_arrival_line, perform_arrival_line, BattleTimingSummary, TurnTimingProbe,
};
use protocol_wire::wild_encounter::{extract_wild_units, merge_wild_units, wild_units_json, WildUnit};
use protocol_wire::wire_walk::redact_paths;

use super::ledger::LedgerWriter;
use super::{CaptureStatus, ProtocolFeedPayload};

// ── 常量（口径登记见各条注释与线 B2 规范 §八实施记录） ──────────────────────

/// `0x0243`：获得精灵帧（抓到手那一刻下发的实例数据）——ADR-291 抓后核对用。
pub(crate) const OBTAIN_MSG_TYPE: u16 = 0x0243;

/// `decrypt_fail` 降级阈值：key 就绪前提下，**连续** N 个 `0x4013` DATA 帧全部不可解密
/// ⇒ 判定密钥失效（典型场景：App 中途启动错过新登录握手，持旧 key 解新流）。
///
/// 口径登记（L1-019）：正常流量中个别帧 `inspect_body → Ok(None)` 属常态（c2s 部分帧
/// 非该 key 密文，campaign 实测均有少量），**单帧失败不降级**；连续阈值取 32（≈ 一个
/// 数据帧窗口量级），属**启发式标定值**，收敛路径 = M1 真机 live（T-1）按实测分布校正。
pub(crate) const DECRYPT_FAIL_THRESHOLD: u32 = 32;

/// `key_missing` 降级原因（面向用户；B1 侧语义 = 协议缺席，视觉主源不倒置）。
pub(crate) const KEY_MISSING_REASON: &str =
    "尚未捕获会话密钥（0x1002）。游戏登录握手只发生一次：请完全退出客户端 → 保持本应用运行 → 重新启动客户端并登录。";

/// `decrypt_fail` 降级原因（面向用户）。
pub(crate) const DECRYPT_FAIL_REASON: &str =
    "会话密钥与当前流量不匹配（连续解密失败）。可能本应用启动晚于最近一次登录：请完全退出客户端 → 重新启动客户端并登录。";

// ── 每流解析状态 ──────────────────────────────────────────────────────────

/// 单向流的增量解析状态：重组器 + 每 run 扫描游标 + 同 run 白名单去重。
struct FlowState {
    reassembler: FlowReassembler,
    /// 每 run 已消费到的字节偏移（= 上次 `scan_run` 的 `stopped_at` 绝对偏移）。
    /// 该偏移之前的字节已切出完整 BE21 帧；其后是未完成尾部，等待后续批次续扫。
    scanned_to: Vec<usize>,
    /// 同 run 内去重：最后一条已产出白名单所在 run 与内容（同一 run 内连续相同内容只发
    /// 一条；跨 run / 内容变化都发——节流口径「0x1316 每命中一条（同一 run 内去重）」）。
    dedup: DedupState,
}

impl FlowState {
    fn new(key: FlowKey) -> Self {
        Self {
            reassembler: FlowReassembler::new(key),
            scanned_to: Vec::new(),
            dedup: DedupState {
                run: 0,
                content: None,
            },
        }
    }
}

/// 同 run 白名单去重游标。
struct DedupState {
    run: usize,
    content: Option<(String, String)>,
}

/// V17b：key 未就绪时缓存的 DATA 帧（回溯解密用）。
struct PendingFrame {
    flow_key: FlowKey,
    run_index: usize,
    t_wall: Option<u64>,
    body: Vec<u8>,
}

/// 回溯缓存上限（字节；≈ 2MB——开局快照窗口足够，防无限增长）。
const PENDING_KEY_FRAMES_BYTES: usize = 2 * 1024 * 1024;

/// `0x3bc` 同内容帧的「同局重复推送」判定窗（微秒）。
///
/// 首发界面打开/刷新/确认会在数秒内重发同一份名单（须去重，否则边界被反复复位）；
/// 而同队连打的下一个新局相隔 ≥ 数十秒。取 20s 为界：同内容且 < 20s = 同一界面重复；
/// 同内容但 ≥ 20s = **新对局**（必须照常复位，不得被内容去重吞掉）。
const NEW_BATTLE_STARTER_MIN_GAP_US: u64 = 20_000_000;

/// 首发界面「同内容一律按重复」的兜底上限（10 分钟）。
///
/// 2026-11-06 二次实机（15:16:11 epoch=1 → 15:16:32 epoch=2）：玩家在首发界面停留
/// 21s 后点确认，第三帧 0x3bc 超过 20s 窗口 ⇒ 被当成新局 ⇒ 显示会话被关、首发面板
/// 与名单全清（下游全线错）。首发界面的「打开/刷新/确认」帧间隔由玩家决定，不能
/// 用固定 20s 窗口判。补判据：**本局尚未出现任何回合**（`last_turn=None`）且账本未结算
/// ⇒ 仍是首发界面 ⇒ 同内容一律重复。10 分钟仅为异常兜底（异常退出未结算时，
/// 超时后仍允许开新局，防「同队连打的新局被永久吞掉」）。
const NEW_BATTLE_STARTER_PRE_BATTLE_MAX_US: u64 = 600_000_000;

/// ADR-409：0x1316「静默换局」判据的回合观测静默窗（2 分钟）。
///
/// 语境：账本**未**收尾（上局中途弃局换观/重连），0x1316 到达时距本账本最近一次
/// 回合观测已过此窗 ⇒ 上一局已不再推进（战斗回合节奏 ≤1 分钟级）⇒ 本快照属于
/// 新的采集单元（换观战对象/重连），换账本。同局重连也会走此路=把一局拆成两本
/// （各带一份开局快照，拆比混好，可接受）。
/// 反向安全：同局「0x3bc 刚开账 → 1 秒后 0x1316 名单口径差」（ADR-345 实锤事故形态）
/// 间隔 ≪ 本窗，不会误拆。
const LEDGER_1316_SILENT_ROTATE_GAP_US: u64 = 120_000_000;

// ── DBT-PROTO-083 取证：按流帧类分布 ──────────────────────────────────────

/// 单条协议端口单向流的帧类计数（全局总量之外的第二层口径）。
///
/// 背景：2026-11-25 实机局 `0x131a命中=1 / 0x1324命中=0`，全局计数只说明「总量少」，
/// 说不清「是否所有帧类都走了同一连接、还是 0x1324 落在另一条流上」。按流聚合后，
/// 一次实机即可对照：同一流各类都有 = 解析问题；某类在另一流 = 端口/连接归属问题。
#[derive(Debug, Clone, Default)]
pub(crate) struct FlowCounters {
    /// 入流水线的 TCP 段数（本单向流）。
    pub segments: u64,
    /// 载荷字节数。
    pub bytes: u64,
    /// `0x1316` 命中（提取成功、去重前）。
    pub lineup: u64,
    /// `0x131a` 命中（提取成功、去重前）。
    pub turn: u64,
    /// `0x3bc` 命中（提取出 ≥1 名、去重前）。
    pub starter: u64,
    /// `0x1324` 命中（含 dead_info、去重前）。
    pub perform: u64,
    /// 本流不可解密 DATA 帧数。
    pub undecryptable: u64,
    /// 本流是否采纳过会话密钥（`0x1002`）。
    pub has_key: bool,
}

/// 一条流的普查快照（供 [`ProtocolPipeline::flow_census`] 导出）。
#[derive(Debug, Clone)]
pub(crate) struct FlowCensusEntry {
    /// 单向流标识。
    pub flow: FlowKey,
    /// 帧类计数。
    pub counters: FlowCounters,
}

/// 帧类命中种类（[`SharedParse::note_flow_hit`] 的分派键）。
#[derive(Debug, Clone, Copy)]
enum FlowHitKind {
    Lineup,
    Turn,
    Starter,
    Perform,
}

/// 跨流共享的采钥上下文与累计计数（与逐流状态分离，借用可相交）。
struct SharedParse {
    /// 会话密钥（`0x1002` 采钥；内存持有，R-3：不出进程、不落盘）。
    ///
    /// 2026-10-13 起语义收窄为「最近采纳的全局兜底钥」——每流真值在 [`Self::flow_keys`]
    /// （DBT-PROTO-012 per-flow 定案）；本字段供无自有钥的流（采集晚于握手）回退，
    /// 与 refimpl `preset_key` 向新流传播同义。
    key: Option<[u8; 16]>,
    /// **每流会话密钥表**（`0x1002` 按流采纳、同流后写覆盖；游戏真实模型 = 每流持钥，
    /// DBT-PROTO-012 / refimpl FlowState 同构）。DATA 帧解密取钥优先级 = 本流钥 → 全局兜底钥。
    flow_keys: HashMap<FlowKey, [u8; 16]>,
    /// c2s 方向锚 = 首个 `0x1002` 所在流的**接收侧** IP（protocol-verify 同口径：
    /// 「0x1002 接收侧反推」）。`protocol-wire` 统一 `IpAddr` 后支持 IPv4/IPv6 双栈。
    anchor: Option<std::net::IpAddr>,
    /// 采钥次数（含新对局换钥；诊断日志 / 对账用）。
    key_adoptions: u32,
    /// 不可解密 DATA 帧累计（口径 = 本流水线实际处理过的新增 DATA 帧；对账用）。
    undecryptable_total: u64,
    /// 连续不可解密 DATA 帧数（`decrypt_fail` 降级判定；任意解密成功即清零）。
    consecutive_undecryptable: u32,
    /// `0x1316` 命中总数（去重前；对账用）。
    lineup_hits_total: u64,
    /// 白名单事件产出数（同 run 去重后；诊断用）。
    lineup_emitted: u64,
    /// 最近一条 `0x131a` 回合观测（值级去重 + `lineup_whitelist` 携带；新对局换钥即清）。
    last_turn: Option<u32>,
    /// `0x131a` 命中总数（提取成功、去重前；对账用）。
    /// 0x131a 回合帧到达总数（跨帧/跨局累积；`turn_reconciliation` 诊断口径）。
    turn_hits_total: u64,
    /// ADR-459 D4：**本局**回合帧计数（能力矩阵 `turn_frames` 输入；0x3bc 归零）。
    /// 与 [`Self::turn_hits_total`] 分开：后者是跨局对账诊断，清零会让「命中/产出」
    /// 比值跨局失真，故不复用它当本局口径。
    cap_turn_frames: u32,
    /// 回合观测事件产出数（值级去重后；诊断用）。
    turn_obs_emitted: u64,
    /// 最近一条 `0x3bc` 我方白名单 JSON（内容级去重；新对局换钥即清）。
    starter_last_json: Option<String>,
    /// 最近一条 `0x3bc` 帧钟（微秒）。2026-10-21：与 `starter_last_json` 组合判「同内容
    /// 但时间隔了一局」——同队连打时内容去重会把**新对局**误判成同一帧重复而吞掉边界复位。
    starter_last_at_usec: Option<u64>,
    /// `0x3bc` 命中总数（提取出 ≥1 名、去重前；对账用）。
    starter_hits_total: u64,
    /// 首发阵容事件产出数（内容级去重后；诊断用）。
    starter_emitted: u64,
    /// ADR-454 P0：最近一局 `0x3bc` 我方名单（成员块顺序 = 槽序）与逐槽 `form_conf`
    /// （`PetData.f2`）——只用于 `0x1316` 到达时的槽序交叉审计（form_conf 为主、名字只计数）。
    starter_my_names: Vec<String>,
    starter_my_form_confs: Vec<Option<u64>>,
    /// 最近一条 `0x1324` dead_info 数组 JSON（内容级去重；新对局换钥即清）。
    perform_last_json: Option<String>,
    /// 协议 buff 状态账（ADR-198）：快照 + 增量 + 特性 id —— **协议 = 真值**。
    /// 与 Android 共用 `protocol_wire::buff_state::BuffLedger`（单一实现，L1-016）。
    /// 新对局（0x3bc）整份清空；对局内掉线重连保留（快照会覆盖）。
    buff_ledger: protocol_wire::buff_state::BuffLedger,
    /// 奉献层数累计（ADR-390）：0x1324 `et=2 buff_change` 的累计值（游戏内 ×N 口径）。
    /// 与 `buff_ledger` 同源事件、独立计数；按承受方簇累计，侧别由前端 roster 证据映射。
    devotion_counter: protocol_wire::devotion_state::DevotionCounter,
    /// 最近一帧 `0x132c` 全量快照（V17：簇 id → 精灵名/玩家名映射；dead 附名与记录窗
    /// 敌方名单的单一来源。新对局换钥即覆盖）。
    roster: BattleRoster,
    /// V50 掉线韧性：新钥采纳后是否已见过 0x3bc（**新对局信号**——0x3bc 只在对局开始发，
    /// 对局中途掉线重连不会重发）。首个 0x3bc 到达时若 roster 非空 ⇒ 判新对局清名单；
    /// 重连（无 0x3bc）则保留名单（0x132c 不会重发，清了就整局失明——2026-09-28 掉线局
    /// 「行动行无精灵名/敌方配置只剩名」实锤根因）。
    starter_seen_since_key: bool,
    /// V17b：key 未就绪时的 DATA 帧回溯缓存（0x132c/0x3bc 常在采钥前发出——第七/八局
    /// 实锤「采钥成功但白名单迟迟不来」即此）。环形上限 PENDING_KEY_FRAMES，采钥成功后
    /// 一次性回放（回放时 key 已就绪走正常路径），回放完清空。
    pending_key_frames: Vec<PendingFrame>,
    /// `0x1324` 命中总数（含 dead_info 的帧、去重前；对账用）。
    perform_hits_total: u64,
    /// 阵亡事件产出数（内容级去重后；诊断用）。
    perform_emitted: u64,
    /// ADR-423 D1：**表演族帧总数**（0x1324/0x13f3/0x13fc 每帧计一次；能力矩阵事实源）。
    ///
    /// 与 `perform_hits_total` 的区别：后者是「含 dead_info 的帧」（阵亡对账口径，恒小于总帧数）；
    /// 本计数回答「表演流是否在到达」，供能力矩阵判定 `observedDamage` 是否有观测源。
    perform_family_frames: u64,
    /// ADR-423 D1：`0x13f3` 预演帧命中数（提取成功、去重前）。
    preplay_hits_total: u64,
    /// ADR-423 D1：`0x13fc` PVP 表演帧命中数（提取成功、去重前）。
    pvp_perform_hits_total: u64,
    /// ADR-423 D1：本局已观测伤害账（`et=4` → 施放级聚合；新对局整份清空）。
    damage_ledger: protocol_wire::damage_ledger::DamageLedger,
    /// ADR-423 D2：供给区证据（0x132c `displayOnly` 行 / `et=37` 供给事件）。
    supply_seen: bool,
    /// ADR-423 D2：本局结算帧（0x132c）是否到达。
    settle_seen: bool,
    /// ADR-423 D2：本局战斗起点（帧钟 usec；能力矩阵 `elapsed` 事实）。
    battle_started_at_usec: Option<u64>,
    /// 解密调用失败次数（`inspect_body` 的 `Err` 分支；结构性错误，如实计数不中止）。
    decrypt_call_errors: u64,
    /// 帧钟反查失败次数（理论不可达：FlowChunk 逐段登记覆盖全部 run 字节；真发即内部
    /// 不变量被破坏，计数 + 日志，禁填 0 发事件，L1-019）。
    missing_wall_clock: u64,
    /// ADR-125 时长标定探针（`0x131a` 同值到达序列：idx / 间隔；跨局由同流换钥分支复位）。
    timing: TurnTimingProbe,
    /// ADR-135 P1-b：单局时长摘要（心理层采集面）——`0x131a` 重复到达 / `0x130b` 锁招 /
    /// `0x1324` 表演三源累加；settle 时缓存供随局上报；跨局与 `timing` 同口径复位。
    timing_summary: BattleTimingSummary,
    /// battle_ledger/v1：每局账本 writer（None = 离线回放/单测，不落盘）。
    ledger: Option<LedgerWriter>,
    /// 当前帧待落账的事件（process_* 只描述事实；raw 由 `flush_ledger_frame` 先写）。
    ledger_pending_events: Vec<(String, serde_json::Value)>,
    /// 本帧是否为 `0x3bc` 新局信号（flush 前先换账本，再写 raw）。
    ledger_new_battle: bool,
    /// 本帧后结束账本（settle）。
    ledger_finish_reason: Option<String>,
    /// 本帧携带的结算 JSON（flush 时写 `settle` 记录）。
    ledger_settle_json: Option<String>,
    /// 本帧携带的 protocol battle_id（flush 时写 `identity` 记录）。
    ledger_identity: Option<String>,
    /// 结算后关闭：忽略后续迟到帧，直到下一个 `0x3bc` 新局（防结算后自动开空账本）。
    ledger_closed: bool,
    /// ADR-409：当前账本开账时刻（帧钟 usec；换账本刷新）。
    /// 回合回退兜底的「预开战窗口」抑制判据之一（见 `ledger_last_turn_at_usec`）。
    ledger_opened_at_usec: Option<u64>,
    /// ADR-409：本账本最近一次回合观测落账时刻（None = 本账本尚无回合）。
    /// 兼两职：①回退兜底抑制判据（None + 开账不满预开战窗口 = 刚开账那局的开场回退，
    /// 不是再下一道边界）；②0x1316 静默换局判据（Some 且距今过 [`LEDGER_1316_SILENT_ROTATE_GAP_US`]）。
    ledger_last_turn_at_usec: Option<u64>,
    /// ADR-409：`battle_kind` 事件已发口径（None = 未发）——只发变化，换账本清零。
    /// 含原始 `battleConfId`（evidence，L1-019 只报事实）。
    ledger_kind_mode: Option<&'static str>,
    ledger_kind_view: Option<&'static str>,
    ledger_kind_conf_id: Option<u64>,
    /// ADR-409：角标裁决槽已消费序号（`assistant_identity_badge::take_badge_verdict_after`）。
    badge_verdict_seq: u64,
    /// ADR-433 D1：本局是否命中 `0x3bc`——**参战方专属正证**（观战局 10 局实测 0 命中，
    /// ADR-220 §2.3-1）。换钥 / 无 `0x3bc` 的新局边界复位（防上一局正证跨局）。
    saw_starter_this_battle: bool,
    /// ADR-468 D2④：fallback_1316 兜底边界**每局一次**标志。复位点 = 三个 rotate 检出点
    /// （0x1316 rotate / 回合回归 rotate / 0x3bc 新局），**不在** flush 的 new_battle 块
    /// （帧内 process_lineup 检查先于 flush 复位——放那里会让第二局开局帧被陈旧标志拦下，
    /// v2 复核实锤）。
    fallback_boundary_emitted: bool,
    /// ADR-468 D2③：本采集会话是否已见过战斗（首个回合观测或结算置位；仅采集 worker
    /// 启动时清零，**不在采钥/换钥时清**——同流换钥会连带清 `last_turn`/`saw_starter`，
    /// 会话中段误满足语境③的盲区由此封死）。
    battle_seen_since_capture_start: bool,
    /// ADR-433 D1：最近一次身份判定使用的 roster 侧 id（角标复核重判时复用同一份名单）。
    identity_sides: Vec<u64>,
    /// ADR-433 D1：最近一次角标 OCR 原文（两步法重判用；文本是弱证据，但容错匹配后可
    /// 把「本机登录号」读出来，见 `match_badge_to_sides`）。
    last_badge_text: Option<String>,
    /// ADR-433 D1：最近一次裁决结果（留痕字段；消费面仍读 `frame_identity`）。
    identity_decision: Option<protocol_wire::identity_verdict::IdentityDecision>,
    /// ADR-433 D1：结算块对局总回合（`0x132c f1.f37`）——无 0x131a 回合流的观战局用它
    /// 参与「负向置信」判观战（否则回合收束恒 0 ⇒ 真观战永远 unknown）。
    settle_rounds_hint: Option<u64>,
    /// ADR-409：本进程已结算过的 battle_id（外来/重复结算防重，**不随换账本清**——
    /// 跨局防重记忆；有界 8 条）。重复结算不得写账/关闸（否则新账本被上一局结算封死）。
    ledger_settled_ids: std::collections::VecDeque<u64>,
    /// ADR-177 D3：身份锚点文件路径（`app_data/assistant_own_identity.json`；
    /// None = 离线回放/单测，不写盘）。
    identity_path: Option<std::path::PathBuf>,
    /// 本局是否已尝试身份解析（每局一次，防每帧重复读盘/写盘）。
    identity_attempted: bool,
    /// ADR-225 AD-1（2026-10-29）：本局身份判定结果（None = 名单未到/尚未判定）。
    /// 消费方 = `identity_verdict` 事件；本字段只作去重（同局同结果不重复发）。
    frame_identity: Option<crate::assistant_identity_verdict::FrameIdentity>,
    /// 2026-12-02（假阵亡定因）：本局 **participate** 判定下的我方 playerId。
    /// `dead_info` 的 `owner_id` 与之比对可二选一死者（`faint.rs:101` 口径）；
    /// None = 未判定/观战/二义 ⇒ 死亡候选回退「两 id 都送」的旧行为并留痕。
    my_player_id: Option<u64>,
    /// ADR-225 AD-2：本局是否已请求角标裁决（每局一次，防每帧重复触发截图+OCR）。
    badge_probe_requested: bool,
    /// ADR-288 §八：当前 PVE 战斗的野怪（空 = 不在 PVE 战斗；PVP 帧恒空）。
    wild_units: Vec<WildUnit>,
    /// ADR-291 §九：上一只野怪（战斗结束/新局时由当前列表转存），供卡片「上一只」核对。
    wild_prev: Vec<WildUnit>,
    /// ADR-291 抓后自检：已核对过的身体指纹（身高, 体重, 声音），每种只记一条日志。
    wild_capture_checked: std::collections::HashSet<(u64, u64, i64)>,
    /// DBT-PROTO-083 取证：按单向流的帧类分布（全局计数之外的第二层口径）。
    flow_counters: HashMap<FlowKey, FlowCounters>,
}

impl SharedParse {
    /// DBT-PROTO-083：按流记一次帧类命中（提取成功才算 hit，与全局计数同口径）。
    fn note_flow_hit(&mut self, flow_key: &FlowKey, kind: FlowHitKind) {
        let entry = self.flow_counters.entry(*flow_key).or_default();
        match kind {
            FlowHitKind::Lineup => entry.lineup += 1,
            FlowHitKind::Turn => entry.turn += 1,
            FlowHitKind::Starter => entry.starter += 1,
            FlowHitKind::Perform => entry.perform += 1,
        }
    }

    /// DBT-PROTO-083：按流记一次不可解密。
    fn note_flow_undecryptable(&mut self, flow_key: &FlowKey) {
        self.flow_counters.entry(*flow_key).or_default().undecryptable += 1;
    }

    /// DBT-PROTO-083：按流记采钥成功。
    fn note_flow_key(&mut self, flow_key: &FlowKey) {
        self.flow_counters.entry(*flow_key).or_default().has_key = true;
    }
}

// ── 流水线 ────────────────────────────────────────────────────────────────

/// B2-2 解析流水线。live（采集线程）与离线回放（A3 测试）**共用此结构**——
/// 「live 壳换数据源，解析零分叉」（线 B2 规范 §B2-6）。
pub(crate) struct ProtocolPipeline {
    shared: SharedParse,
    flows: HashMap<FlowKey, FlowState>,
    /// ADR-345 面板真值回放：账本回放专用的内容去重游标（live 的同款游标在
    /// `FlowState.dedup` 里随流走；回放无流，挂在管线上，每局 `replay_reset` 复位）。
    replay_dedup: DedupState,
}

impl ProtocolPipeline {
    pub(crate) fn new() -> Self {
        Self {
            shared: SharedParse {
                key: None,
                flow_keys: HashMap::new(),
                flow_counters: HashMap::new(),
                anchor: None,
                key_adoptions: 0,
                undecryptable_total: 0,
                consecutive_undecryptable: 0,
                lineup_hits_total: 0,
                lineup_emitted: 0,
                last_turn: None,
                turn_hits_total: 0,
                cap_turn_frames: 0,
                turn_obs_emitted: 0,
                starter_last_json: None,
                starter_last_at_usec: None,
                starter_hits_total: 0,
                starter_emitted: 0,
                starter_my_names: Vec::new(),
                starter_my_form_confs: Vec::new(),
                perform_last_json: None,
                buff_ledger: protocol_wire::buff_state::BuffLedger::new(),
                devotion_counter: protocol_wire::devotion_state::DevotionCounter::new(),
                perform_hits_total: 0,
                perform_emitted: 0,
                perform_family_frames: 0,
                preplay_hits_total: 0,
                pvp_perform_hits_total: 0,
                damage_ledger: protocol_wire::damage_ledger::DamageLedger::new(),
                supply_seen: false,
                settle_seen: false,
                battle_started_at_usec: None,
                pending_key_frames: Vec::new(),
                roster: BattleRoster::default(),
                starter_seen_since_key: false,
                decrypt_call_errors: 0,
                missing_wall_clock: 0,
                timing: TurnTimingProbe::new(),
                timing_summary: BattleTimingSummary::new(),
                ledger: None,
                ledger_pending_events: Vec::new(),
                ledger_new_battle: false,
                ledger_finish_reason: None,
                ledger_settle_json: None,
                ledger_identity: None,
                ledger_closed: false,
                ledger_opened_at_usec: None,
                ledger_last_turn_at_usec: None,
                ledger_kind_mode: None,
                ledger_kind_view: None,
                ledger_kind_conf_id: None,
                badge_verdict_seq: 0,
                saw_starter_this_battle: false,
                fallback_boundary_emitted: false,
                battle_seen_since_capture_start: false,
                identity_sides: Vec::new(),
                last_badge_text: None,
                identity_decision: None,
                settle_rounds_hint: None,
                ledger_settled_ids: std::collections::VecDeque::new(),
                identity_path: None,
                identity_attempted: false,
                frame_identity: None,
                my_player_id: None,
                badge_probe_requested: false,
                wild_units: Vec::new(),
                wild_prev: Vec::new(),
                wild_capture_checked: std::collections::HashSet::new(),
            },
            flows: HashMap::new(),
            replay_dedup: DedupState { run: 0, content: None },
        }
    }

    /// 挂载 per-battle 账本（采集线程启动时调用；离线回放/测试不调用 = 零行为变化）。
    pub(crate) fn attach_ledger(&mut self, root: std::path::PathBuf) {
        // ADR-177 D3：账本根 = app_data/battle_ledger ⇒ 同级写身份锚点文件。
        self.shared.identity_path = root
            .parent()
            .map(|dir| dir.join("assistant_own_identity.json"));
        self.shared.ledger = Some(LedgerWriter::new(root));
    }

    /// 收尾当前账本（采集线程退出/停采；幂等）。
    pub(crate) fn finish_ledger(&mut self, reason: &str) {
        if let Some(ledger) = self.shared.ledger.as_mut() {
            ledger.finish(reason);
        }
    }

    /// 喂入一个批次的命中 TCP 段，返回本批产出的数据类载荷（`lineup_whitelist`，已按
    /// 「同一 run 内去重」节流）。调用方（采集线程 / 回放测试）随后按 capture 健康度
    /// 闸门决定是否发射（degraded ⇒ 停发，§B2-3）。
    pub(crate) fn ingest(&mut self, segments: &[TcpSegment]) -> Vec<ProtocolFeedPayload> {
        // ADR-433 D1：角标复核回写消费——命令侧只交出「OCR 原文 + 其单独裁决」，
        // **最终裁决在采集侧两步法**（角标原文 + 本局 0x3bc/锚点证据一起判）。这样
        // 角标读错/读不出时不会覆盖已成立的参战正证；角标精确命中时可校正陈旧锚点锁错的侧。
        let mut badge_payloads: Vec<ProtocolFeedPayload> = Vec::new();
        if self.shared.identity_attempted {
            if let Some((seq, note)) =
                crate::assistant_identity_badge::take_badge_verdict_after(self.shared.badge_verdict_seq)
            {
                self.shared.badge_verdict_seq = seq;
                self.shared.last_badge_text = Some(note.raw.clone());
                if self.shared.identity_sides.is_empty() {
                    // 无名单（理论不可达：identity_attempted 必先有 0x1316/0x132c）⇒
                    // 退化为采信命令侧裁决，保底不丢观战视图。
                    self.shared.frame_identity = Some(note.identity);
                    sync_battle_kind(&mut self.shared);
                } else {
                    let sides = self.shared.identity_sides.clone();
                    try_resolve_identity_inner(
                        &mut self.shared,
                        &sides,
                        None,
                        &mut badge_payloads,
                        true,
                    );
                }
            }
        }
        // ① 逐段入重组器（增量；不整流重扫）；本批有新段到达的流全部进入待扫描清单
        let mut touched: Vec<FlowKey> = Vec::new();
        for seg in segments {
            let flow_key = seg.key();
            if !self.flows.contains_key(&flow_key) {
                self.flows.insert(flow_key, FlowState::new(flow_key));
            }
            if !touched.contains(&flow_key) {
                touched.push(flow_key);
            }
            if let Some(state) = self.flows.get_mut(&flow_key) {
                state.reassembler.add(seg);
            }
            // DBT-PROTO-083：按流累计段数 / 字节（对账「哪条流拿到多少帧」）。
            let counters = self.shared.flow_counters.entry(flow_key).or_default();
            counters.segments += 1;
            counters.bytes += seg.payload.len() as u64;
        }

        // ② 快照 + 增量扫描（只扫本批有新段到达的流）；
        //    `shared` 与 `flows` 为不相交字段借用，逐流处理时并行可变借用成立。
        let mut payloads = Vec::new();
        let (shared, flows) = (&mut self.shared, &mut self.flows);
        for flow_key in touched {
            let Some(state) = flows.get_mut(&flow_key) else {
                continue;
            };
            // 在线缺口超时重同步：采集链路丢包时缺失 TCP 段永不到达，pending 会无限滞留、
            // snapshot 恒不含 pending ⇒ 该流解码永久停住。超时仍缺即判永久缺口，按
            // finalize 同口径另起 run 续扫（不跨缺口拼接；BE21 由 magic 重同步）。
            let resync_now_ts = state.reassembler.last_ts_usec;
            let resynced_gaps = state
                .reassembler
                .resync_stale_gaps(resync_now_ts, ONLINE_GAP_RESYNC_WAIT_USEC);
            if resynced_gaps > 0 {
                log::warn!(
                    "[protocol-capture] 流缺口重同步 flow={:?} 新缺口={}（pending 超 {}us 未补齐 ⇒ 另起 run 续扫）",
                    flow_key,
                    resynced_gaps,
                    ONLINE_GAP_RESYNC_WAIT_USEC
                );
            }
            let snapshot = state.reassembler.snapshot();
            for (run_index, run) in snapshot.runs.iter().enumerate() {
                let cursor = state.scanned_to.get(run_index).copied().unwrap_or(0);
                if run.data.len() <= cursor {
                    continue; // 该 run 无新字节
                }
                // 只扫未消费后缀；scan_run 的 stream_offset 相对切片，须加回 cursor。
                let (packets, stats) = be21::scan_run(&run.data[cursor..], 0, run_index);
                for packet in &packets {
                    let abs_offset = cursor + packet.stream_offset;
                    // 帧钟逐段反查（flows.rs 纪律）；理论必得，反查缺失 = 内部不变量破坏。
                    let t_wall = run.ts_at(abs_offset);
                    process_packet(
                        shared,
                        &flow_key,
                        run_index,
                        t_wall,
                        packet,
                        &mut state.dedup,
                        &mut payloads,
                    );
                }
                // 推进游标到本次停点（不完整尾部留在原地，等下批续扫）
                if let Some(slot) = state.scanned_to.get_mut(run_index) {
                    *slot = cursor + stats.stopped_at;
                } else {
                    debug_assert_eq!(run_index, state.scanned_to.len());
                    state.scanned_to.push(cursor + stats.stopped_at);
                }
            }
        }
        // 角标重判产出（identity_verdict）先于本批帧载荷下发（消费端按到达序取最新）。
        if !badge_payloads.is_empty() {
            badge_payloads.append(&mut payloads);
            return badge_payloads;
        }
        payloads
    }

    /// ADR-345 面板真值回放：把账本 raw 帧（解密后的 proto 区字节 + mt/方向/帧钟）送进
    /// 与 live 同一条语义分发（[`dispatch_decoded`]）。
    ///
    /// 不经过 TCP/BE21/解密层（账本 raw 已是解密产物）；`replay_dedup` 跨帧保留、每局
    /// [`Self::replay_reset`] 复位（对应 live per-flow 去重游标语义）。返回本帧产出的
    /// Feed 载荷（回放侧记录进 tick 流，TS 断言器照 live 顺序重放给 seam）。
    pub(crate) fn replay_proto_frame(
        &mut self,
        mt: u16,
        direction: Direction,
        t_wall: Option<u64>,
        proto: &[u8],
    ) -> Vec<ProtocolFeedPayload> {
        let mut payloads = Vec::new();
        let mut dedup =
            std::mem::replace(&mut self.replay_dedup, DedupState { run: 0, content: None });
        dispatch_decoded(
            &mut self.shared,
            None,
            0,
            t_wall,
            &mut dedup,
            &mut payloads,
            Some(mt),
            direction,
            proto,
        );
        self.replay_dedup = dedup;
        payloads
    }

    /// 回放会话边界：新一局开始时复位去重游标。进程级缓存（roster/技能池/回合观测等）
    /// **刻意不复位**——跨局污染正是回放要抓的实机缺陷形态（live 进程同样跨局保留）。
    pub(crate) fn replay_reset(&mut self) {
        self.replay_dedup = DedupState { run: 0, content: None };
    }

    /// capture 健康度推导（采集线程每批调用一次；`transition_to` 的迁移节流负责去重发射）：
    /// decrypt_fail（连续解密失败）> key 就绪（running）> key_missing，优先级从高到低。
    pub(crate) fn status_suggestion(&self) -> (CaptureStatus, Option<String>) {
        if self.shared.consecutive_undecryptable >= DECRYPT_FAIL_THRESHOLD {
            (CaptureStatus::Degraded, Some(DECRYPT_FAIL_REASON.to_string()))
        } else if self.shared.key.is_some() {
            (CaptureStatus::Running, None)
        } else {
            (CaptureStatus::Degraded, Some(KEY_MISSING_REASON.to_string()))
        }
    }

    /// 密钥是否就绪（诊断日志用）。
    pub(crate) fn key_ready(&self) -> bool {
        self.shared.key.is_some()
    }

    /// DBT-PROTO-083：按流帧类分布快照（段数降序；只含走过流水线的协议端口方向流）。
    ///
    /// 采集线程每批同步到 [`super::SessionShared`]，供 60s 日志与黑匣子快照读取。
    pub(crate) fn flow_census(&self) -> Vec<FlowCensusEntry> {
        let mut entries: Vec<FlowCensusEntry> = self
            .shared
            .flow_counters
            .iter()
            .map(|(flow, counters)| FlowCensusEntry { flow: *flow, counters: counters.clone() })
            .collect();
        entries.sort_by(|a, b| {
            b.counters
                .segments
                .cmp(&a.counters.segments)
                .then_with(|| a.flow.cmp(&b.flow))
        });
        entries
    }

    /// 周期统计摘要（落 60s 日志；契约 `status` 载荷无计数字段，禁入事件）。
    pub(crate) fn stats_line(&self) -> String {
        let s = &self.shared;
        format!(
            "flows={} key_adoptions={} 0x1316命中={} 白名单产出={} 0x131a命中={} 回合观测产出={} 0x3bc命中={} 首发阵容产出={} 0x1324命中={} 阵亡产出={} 13f3命中={} 13fc命中={} 表演族帧={} 实际伤害行={} 供给={} 结算={} 不可解密={} 连续不可解密={} 解密调用错={} 帧钟反查错={}",
            self.flows.len(),
            s.key_adoptions,
            s.lineup_hits_total,
            s.lineup_emitted,
            s.turn_hits_total,
            s.turn_obs_emitted,
            s.starter_hits_total,
            s.starter_emitted,
            s.perform_hits_total,
            s.perform_emitted,
            s.preplay_hits_total,
            s.pvp_perform_hits_total,
            s.perform_family_frames,
            s.damage_ledger.rows().len(),
            s.supply_seen,
            s.settle_seen,
            s.undecryptable_total,
            s.consecutive_undecryptable,
            s.decrypt_call_errors,
            s.missing_wall_clock,
        )
    }

    /// ★ ADR-423 D2：能力矩阵 JSON（模式 × 功能可用性 + 单一结论码 + 事实面）。
    ///
    /// 判定逻辑单源在 `protocol_wire::capability`（双端同源）；本方法只把本局可观测事实
    /// 翻译成判定输入。`now_usec` = 当前帧钟（与 `t_wall` 同量纲）；None ⇒ 不计 elapsed。
    pub(crate) fn capability_json(&self, now_usec: Option<u64>) -> String {
        let s = &self.shared;
        let elapsed_ms = match (s.battle_started_at_usec, now_usec) {
            (Some(start), Some(now)) => Some(now.saturating_sub(start) / 1000),
            _ => None,
        };
        let since_last_turn_ms = match (s.ledger_last_turn_at_usec, now_usec) {
            (Some(last), Some(now)) => Some(now.saturating_sub(last) / 1000),
            _ => None,
        };
        let facts = protocol_wire::capability::CapabilityFacts {
            battle_conf_id: s.ledger_kind_conf_id,
            spectate: s
                .frame_identity
                .map(|id| id.mode_str() == "spectate")
                .unwrap_or(false),
            // 采钥就绪 = 任一流传入过 0x1002（流水线侧口径；与 SessionShared.key_ready 同义）。
            key_ready: s.key.is_some() || !s.flow_keys.is_empty(),
            supply_present: s.supply_seen,
            // 局中唯一可用的模式正证：PVE 野怪（PVP 恒空，ADR-288 §八）。
            wild_present: !s.wild_units.is_empty(),
            turn_frames: s.cap_turn_frames,
            perform_frames: u32::try_from(s.perform_family_frames).unwrap_or(u32::MAX),
            settle_seen: s.settle_seen,
            elapsed_ms,
            since_last_turn_ms,
        };
        protocol_wire::capability::evaluate(&facts).to_json(&facts)
    }

    /// 对账出口（A3 回放测试 / 诊断）：`(key, 0x1316 命中总数, 不可解密总数)`。
    /// `key` = 全局兜底钥（最近采纳）；per-flow 真值见 [`Self::flow_keys_snapshot`]。
    #[cfg(test)]
    pub(crate) fn reconciliation(&self) -> (Option<[u8; 16]>, u64, u64) {
        (self.shared.key, self.shared.lineup_hits_total, self.shared.undecryptable_total)
    }

    /// per-flow 密钥表快照（DBT-PROTO-012 对账：流级键集与参照实现比对；排序稳定）。
    #[cfg(test)]
    pub(crate) fn flow_keys_snapshot(&self) -> Vec<(FlowKey, [u8; 16])> {
        let mut out: Vec<(FlowKey, [u8; 16])> = self
            .shared
            .flow_keys
            .iter()
            .map(|(k, v)| (*k, *v))
            .collect();
        out.sort();
        out
    }

    /// 回合观测对账出口（A3 回放测试）：`(0x131a 命中总数, 值级去重后产出数)`。
    #[cfg(test)]
    pub(crate) fn turn_reconciliation(&self) -> (u64, u64) {
        (self.shared.turn_hits_total, self.shared.turn_obs_emitted)
    }

    /// ADR-125 时长探针状态出口（测试 / 诊断）：当前回合计数值的到达序列快照。
    #[cfg(test)]
    pub(crate) fn timing_state(&self) -> Option<protocol_wire::timing_probe::TurnTimingState> {
        self.shared.timing.state()
    }

    /// ADR-229 时长摘要 v2 出口（测试 / 诊断）：当前累计摘要 JSON（与 settle 缓存同源）。
    #[cfg(test)]
    pub(crate) fn timing_summary_json(&self) -> String {
        self.shared.timing_summary.summary_json()
    }

    /// 首发阵容对账出口（A3 回放测试）：`(0x3bc 命中总数, 内容级去重后产出数)`。
    #[cfg(test)]
    pub(crate) fn starter_reconciliation(&self) -> (u64, u64) {
        (self.shared.starter_hits_total, self.shared.starter_emitted)
    }

    /// 阵亡对账出口（A3 回放测试 / 诊断）：`(0x1324 含 dead 命中总数, 内容级去重后产出数)`。
    #[cfg(test)]
    pub(crate) fn perform_reconciliation(&self) -> (u64, u64) {
        (self.shared.perform_hits_total, self.shared.perform_emitted)
    }
}

/// battle_ledger/v1：哪些帧进入 per-battle 账本。
///
/// 0x13xx 对局域 + 0x3bc 首发名单（唯一在域外的开局真值）。0x1002 采钥帧、TGCP 头、
/// 令牌 leaf 一律不落（R-3 / F-105）。
fn should_ledger(msg_type: u16) -> bool {
    (0x1300..=0x13ff).contains(&msg_type) || msg_type == STARTER_MSG_TYPE
}

/// process_* 只登记事实；raw 由 [`flush_ledger_frame`] 先写并回填 `raw_ref`。
fn push_ledger_event(shared: &mut SharedParse, kind: &str, payload: serde_json::Value) {
    if shared.ledger.is_some() {
        shared.ledger_pending_events.push((kind.to_string(), payload));
    }
}

// ── battle_kind（ADR-409）：对局类型标记——好友/排位/观战的账本区分 ──────────

/// ADR-409 信号①②（0x1316 开账）：账本已收尾 ⇒ 新局开局帧；或本账本已进战斗但
/// 回合观测静默超窗 ⇒ 上局中途弃局换观/重连 ⇒ 新采集单元。判据语义见
/// [`LEDGER_1316_SILENT_ROTATE_GAP_US`] 与 process_lineup 调用处注释。
fn ledger_rotate_on_1316(
    ledger_closed: bool,
    last_turn_at_usec: Option<u64>,
    t_wall_usec: Option<u64>,
) -> bool {
    if ledger_closed {
        return true;
    }
    last_turn_at_usec.is_some_and(|last| {
        t_wall_usec.is_some_and(|t| t.saturating_sub(last) > LEDGER_1316_SILENT_ROTATE_GAP_US)
    })
}

/// ADR-409 信号③（回合回退开账兜底）：仅当「本账本尚无回合观测且开账不满预开战
/// 窗口」时抑制——那是刚开账那局的开场回退（0x1316/0x3bc 已换过账本，同一道边界的
/// 第二次检测），不是再下一道边界；其余一律换账本。
fn ledger_rotate_on_regression(
    last_turn_at_usec: Option<u64>,
    opened_at_usec: Option<u64>,
    t_wall_usec: u64,
) -> bool {
    let pre_battle_window = last_turn_at_usec.is_none()
        && opened_at_usec
            .is_some_and(|opened| t_wall_usec.saturating_sub(opened) < NEW_BATTLE_STARTER_PRE_BATTLE_MAX_US);
    !pre_battle_window
}

/// ADR-409 外来结算防重：同 battle_id 第二次出现 = 重复/迟到 ⇒ true（不落账不关闸）。
/// 首见即入账（有界 8 条 FIFO）；无 battle_id 不拦（不猜，L1-019）。
fn settle_is_duplicate(settled_ids: &mut std::collections::VecDeque<u64>, battle_id: Option<u64>) -> bool {
    let Some(bid) = battle_id else {
        return false;
    };
    if settled_ids.contains(&bid) {
        return true;
    }
    settled_ids.push_back(bid);
    if settled_ids.len() > 8 {
        settled_ids.pop_front();
    }
    false
}

/// `battle_kind.mode` 判定（2026-11-25 实测口径，battle_conf_id 单源）：
/// `340005` = 天梯排位（含低段 AI 填充局——real_pve=1 但仍是排位）／
/// `307001` = 好友对战（非排位 PVP）／其他 = PVE／缺 = unknown。
///
/// **近似债（L1-019，DBT-PROTO-082 登记）**：`Some(未知 id)` 归 `pve` 依据的是
/// battle_roster.rs 的 schema 注释「其他 PVE 等」——「等」字含糊，未来新 PVP 模式
/// 的新 conf_id 会被静默打成 pve。收敛路径：数据包落 battle_conf 表后改为查表判定
/// （触发条件：conf 表进 seed_db）。证据面兜底：事件行恒带原始 battleConfId。
fn battle_mode_str(battle_conf_id: Option<u64>) -> &'static str {
    match battle_conf_id {
        Some(340005) => "ladder",
        Some(307001) => "friend",
        Some(_) => "pve",
        None => "unknown",
    }
}

/// ★ ADR-423 D2：供给簇证据（簇 `7..=9` 我方 / `407..=409` 敌方 = 供给展示位编码）。
///
/// 依据：0x132c `displayOnly` 行（ADR-302 D13）+ creature `state.f1` 簇号实测（2026-11-14
/// 账本：供给三只 t3 全在）。仅置位「本局有供给区」事实，**不把供给簇写进六槽名单**
/// （D13 防污染口径不变）。
fn note_supply_clusters(shared: &mut SharedParse, clusters: impl Iterator<Item = u64>) {
    if shared.supply_seen {
        return;
    }
    if clusters.into_iter().any(|c| (7..=9).contains(&c) || (407..=409).contains(&c)) {
        shared.supply_seen = true;
    }
}

/// 汇总当前 `battle_kind` 口径，**只发变化**（同局同口径不重复发；换账本清零由
/// [`flush_ledger_frame`] 承担）。`view` 来自 identity_verdict（participate|spectate|unknown），
/// `mode` 来自结算块 `battleConfId`（[`battle_mode_str`]）——两者到达时机不同，
/// 谁先到谁先发，后到的再补发一条（消费端取最新）。
fn sync_battle_kind(shared: &mut SharedParse) {
    let mode = battle_mode_str(shared.ledger_kind_conf_id);
    let view = shared
        .frame_identity
        .map(|id| id.mode_str())
        .unwrap_or("unknown");
    // ADR-433 D5：身份裁决与正证位不一致 ⇒ WARN（用户口径「所有问题都要能日志验证」）。
    // D1 的两步法下 view=spectate 且 0x3bc 命中在构造上不可能——真出现即接线回归。
    if view == "spectate" && shared.saw_starter_this_battle {
        log::warn!(
            "[identity] 裁决不一致：view=spectate 而本局 0x3bc 命中（参战正证）——ADR-433 D1 两步法接线异常，请查 judge_identity 调用"
        );
    }
    if shared.ledger_kind_mode == Some(mode) && shared.ledger_kind_view == Some(view) {
        return;
    }
    shared.ledger_kind_mode = Some(mode);
    shared.ledger_kind_view = Some(view);
    push_ledger_event(
        shared,
        "battle_kind",
        serde_json::json!({
            "mode": mode,
            "view": view,
            "battleConfId": shared.ledger_kind_conf_id,
        }),
    );
}

/// 一帧解析完成后统一落账：换局 → raw → identity → events → settle → end。
///
/// 顺序不可交换：`0x3bc` 新局必须先换账本再写 raw；`0x132c` 必须先写 raw/settle 再 end。
#[allow(clippy::too_many_arguments)]
fn flush_ledger_frame(
    shared: &mut SharedParse,
    msg_type: Option<u16>,
    direction: Direction,
    t_wall: Option<u64>,
    bytes: &[u8],
) {
    let Some(mt) = msg_type else {
        shared.ledger_pending_events.clear();
        return;
    };
    if !should_ledger(mt) {
        shared.ledger_pending_events.clear();
        return;
    }
    let Some(t) = t_wall else {
        // 帧钟缺失：不写（不填 0）；本帧事件丢弃并留痕。新局标志保留给下一帧。
        shared.ledger_pending_events.clear();
        log::warn!("[battle-ledger] 0x{mt:04x} 帧钟缺失，本帧不落账");
        return;
    };
    if shared.ledger.is_none() {
        shared.ledger_pending_events.clear();
        return;
    }
    let new_battle = std::mem::take(&mut shared.ledger_new_battle);
    if shared.ledger_closed && !new_battle {
        // 结算/收尾是**跨帧遗留状态**，必须在这里丢弃：账本已收尾时到达的 `0x132c`
        // （典型 = 该局从未开过账本，如 0x3bc 漏采 / PVE 局；或同一局结算帧重复到达）
        // 只应记进日志，**不得留到下一个 0x3bc**——否则新局账本一开就被写入上一局的结算
        // 并立即 `finish`，新局整局帧全部被下面的 closed 闸吞掉。
        // 实机锚点：2026-11-13 局13（大师排位）账本只剩 1 帧且带的是上一局 PVE 的
        // RUNAWAY 7 回合/341 秒结算，本局真结算（13 回合/314 秒）只剩滚动转储。
        let dropped_settle = shared.ledger_settle_json.take().is_some();
        let dropped_finish = shared.ledger_finish_reason.take().is_some();
        if dropped_settle || dropped_finish {
            log::warn!(
                "[battle-ledger] 账本已收尾，丢弃迟到结算状态（settle={dropped_settle} finish={dropped_finish} mt=0x{mt:04x}）"
            );
        }
        shared.ledger_pending_events.clear();
        return;
    }
    if new_battle {
        shared.ledger_closed = false;
        // ADR-409：换账本即换「局窗口」——开账时刻/回合覆盖复位（回退兜底与
        // 0x1316 静默换局的抑制判据）；battle_kind 口径清零（新局重新发，
        // 不得把上一局的 mode/view 带进新账本）。
        shared.ledger_opened_at_usec = Some(t);
        shared.ledger_last_turn_at_usec = None;
        shared.ledger_kind_mode = None;
        shared.ledger_kind_view = None;
        shared.ledger_kind_conf_id = None;
        // 与 0x3bc 新局复位同口径：身份判定每局一次——不复位则新局 0x132c 会因
        // identity_attempted 早退，view 口径永远停在上一局（观战/换号判不出）。
        shared.identity_attempted = false;
        shared.frame_identity = None;
        shared.my_player_id = None;
        // ADR-433 D1：参战正证随局失效。0x3bc 本帧开的新账本由 process_starter 在 flush
        // **之前**置位，不能在这里清；无 0x3bc 的新局（观战流 / 0x1316 开账）必须清——
        // 否则上一局的 0x3bc 会把真观战局误判成参战（正证跨局污染）。
        if mt != STARTER_MSG_TYPE {
            shared.saw_starter_this_battle = false;
        }
        shared.identity_sides.clear();
        shared.last_badge_text = None;
        shared.identity_decision = None;
        shared.settle_rounds_hint = None;
        // 名单硬复位（同 0x3bc「名单硬复位」口径）：不清则 ADR-405 D3 的
        // creature_snapshot 首结算守卫被上一局残留 shared.roster.settle 抑制。
        shared.roster = BattleRoster::default();
        // 与 0x3bc「新局纪元前 pending 一律作废」同口径（防御性；实机不可达也补对称）。
        shared.ledger_settle_json = None;
        shared.ledger_finish_reason = None;
        // 在途角标裁决作废（属上一局，不得误贴新账本的 view 口径）。
        crate::assistant_identity_badge::clear_badge_verdict();
    }
    // ensure_started 自动开账（首局）同样要有开账时刻——回退兜底抑制窗口要用它。
    shared.ledger_opened_at_usec.get_or_insert(t);
    let events = std::mem::take(&mut shared.ledger_pending_events);
    let identity = shared.ledger_identity.take();
    let settle = shared.ledger_settle_json.take();
    let finish = shared.ledger_finish_reason.take();
    let last_turn = shared.last_turn;

    let payload_bytes: Vec<u8> = if mt == STARTER_MSG_TYPE {
        // F-105：0x3bc 令牌 leaf 在落盘前遮蔽（结构/字段号保留，离线走查能力不受影响）。
        let mut redacted = bytes.to_vec();
        let redacted_len = redacted.len();
        let n = redact_paths(&mut redacted, redacted_len, STARTER_REDACT_PATHS);
        if n > 0 {
            log::info!("[battle-ledger] 0x3bc raw 遮蔽 {n} 个令牌 leaf");
        }
        redacted
    } else {
        bytes.to_vec()
    };

    let Some(ledger) = shared.ledger.as_mut() else { return };
    if new_battle {
        if let Err(e) = ledger.start_new_battle(t) {
            log::warn!("[battle-ledger] 开新局账本失败：{e}");
            return;
        }
    }
    let raw_ref = match ledger.write_raw(mt, direction.code(), t, &payload_bytes) {
        Ok(r) => r,
        Err(e) => {
            log::warn!("[battle-ledger] raw 落账失败：{e}");
            return;
        }
    };
    if let Some(bid) = identity {
        // ADR-454 D9：身份事实随 identity 记录落账（未判定如实 null，不补）。
        let side_source = shared.identity_decision.and_then(|d| d.side_source);
        let participating = shared
            .identity_decision
            .map(|d| d.participating)
            .unwrap_or(false);
        if let Err(e) = ledger.write_identity(
            t,
            &bid,
            &raw_ref,
            shared.my_player_id,
            side_source,
            participating,
            &shared.identity_sides,
        ) {
            log::warn!("[battle-ledger] identity 落账失败：{e}");
        }
    }
    for (kind, payload) in events {
        // ADR-218 D3：事件记录补 msg_type + direction（RTR 事件流必需；此前只写 raw）。
        if let Err(e) = ledger.write_event(t, mt, direction.code(), &kind, last_turn, &raw_ref, payload) {
            log::warn!("[battle-ledger] event({kind}) 落账失败：{e}");
        }
    }
    if let Some(settle_json) = settle {
        match serde_json::from_str::<serde_json::Value>(&settle_json) {
            Ok(v) => {
                if let Err(e) = ledger.write_settle(t, &v, &raw_ref) {
                    log::warn!("[battle-ledger] settle 记录降级为 event：{e}");
                    let _ = ledger.write_event(t, mt, direction.code(), "battle_settle", last_turn, &raw_ref, v);
                }
            }
            Err(e) => log::warn!("[battle-ledger] settle JSON 解析失败：{e}"),
        }
    }
    if let Some(reason) = finish {
        ledger.finish(&reason);
        shared.ledger_closed = true;
    }
}

/// 处理单个新增 BE21 帧：采钥（`0x1002`）/ 解密定界抽名（`0x4013` → TGCP → `0x1316`）。
#[allow(clippy::too_many_arguments)]
fn process_packet(
    shared: &mut SharedParse,
    flow_key: &FlowKey,
    run_index: usize,
    t_wall: Option<u64>,
    packet: &Be21Packet,
    dedup: &mut DedupState,
    payloads: &mut Vec<ProtocolFeedPayload>,
) {
    // ---- 0x1002：会话密钥采钥（per-flow，DBT-PROTO-012 定案：每流持钥，同流后写覆盖；
    //      「新对局换钥」游标清理只在进程首钥或同流换钥时触发，§B2-4 语义收窄）----
    if packet.cmd == be21::CMD_ACK {
        let adopted = be21::session_key(packet).and_then(|raw| <[u8; 16]>::try_from(raw).ok());
        if let Some(new_key) = adopted {
            // 同钥重发 ACK（重传/掉线重连重握手）：与旧全局语义一致地整体跳过（不重复计数）。
            let prev_flow = shared.flow_keys.get(flow_key).copied();
            let duplicate_ack = prev_flow == Some(new_key) && shared.key == Some(new_key);
            if !duplicate_ack {
                shared.flow_keys.insert(*flow_key, new_key);
                let prev_global = shared.key.replace(new_key);
                shared.anchor = Some(flow_key.dst);
                shared.consecutive_undecryptable = 0;
                shared.key_adoptions += 1;
                shared.note_flow_key(flow_key);
                // 「新对局换钥」判定：①进程首钥；②同流换钥（B2-4 跨局换钥观察的语义本体）。
                // 并行新流携带异钥 = 同一对局的并发连接（live 实测三流三钥），不属换局。
                let session_rekey =
                    prev_global.is_none() || prev_flow.is_some_and(|k| k != new_key);
                // R-3：密钥只留内存，**不落盘**——只记长度 + 稳定指纹前 4 字节（hex），足以
                // 判定「换了把新钥 / 同一把钥重复采纳」，不构成可用凭据泄漏。
                let fp: String = new_key.iter().take(4).map(|b| format!("{b:02x}")).collect();
                log::info!(
                    "[protocol-capture] 采钥成功（第 {} 次，len={} fp={}… flow={:?} 换局语义={}）",
                    shared.key_adoptions,
                    new_key.len(),
                    fp,
                    flow_key,
                    session_rekey
                );
                if session_rekey {
                    let reconnect_keep_roster = shared.roster.pets.is_empty();
                    // 新对局密钥 ⇒ 回合计数从头开始，旧局观测作废（值级去重不得跨局吞新局 turn 1）。
                    shared.last_turn = None;
                    // ADR-229 D1：时长探针/摘要的复位锚点迁至 0x3bc 新对局纪元（process_starter
                    // F-61 块）——换钥≠对局边界：同钥连打不换钥（DBT-PROTO-031 污染实锤），反之
                    // 对局中途掉线重连会重发 0x1002 但不发 0x3bc（在此复位会误清当前局累计）。
                    // 同理清首发阵容去重游标（新登录的首发推送必须能再发；白名单本身由
                    // 0x3bc/0x1316 逐帧覆盖，无陈旧残留面）。
                    shared.starter_last_json = None;
                    shared.starter_last_at_usec = None;
                    // 同理清 0x1324 阵亡去重游标（新对局的 dead_info 必须能再发）。
                    shared.perform_last_json = None;
                    // V50 掉线韧性（2026-09-28 掉线局实锤）：**不再无脑清 roster**——对局中途
                    // 掉线重连会重发 0x1002（被当「新对局」），但 0x132c 不会重发，清了就整局
                    // 失明（行动行无精灵名 / 敌方配置只剩名 / 死讯无法附名）。改为：roster 保留，
                    // 由**下一个 0x3bc（只在对局开始发送）**作为新对局信号再清（见 process_starter）。
                    shared.starter_seen_since_key = false;
                    // ADR-433 D1：换钥 = 新对局窗口 ⇒ 上一局的 0x3bc 正证作废（否则真观战局
                    // 会继承上一局的「参战」布尔）。
                    shared.saw_starter_this_battle = false;
                    // V30：0x131a 帧序号归零（新局滚动覆盖从头开始）。
                    #[cfg(debug_assertions)]
                    {
                        // 见 process_turn 的静态计数器：新局通过「清空目录文件」语义等价（覆盖即最新）。
                    }
                    if !reconnect_keep_roster {
                        log::info!(
                            "[protocol-capture] 新钥到达时 0x132c 名单非空（{} 只）⇒ 疑似对局中断线重连：**保留名单**（0x132c 不会重发）；新对局将由下一个 0x3bc 信号清名单",
                            shared.roster.pets.len()
                        );
                    }
                    // V17b：回放采钥前缓存的帧（0x132c/0x3bc 早发问题）。
                    let pending = std::mem::take(&mut shared.pending_key_frames);
                    if !pending.is_empty() {
                        log::info!(
                            "[protocol-capture] 回放采钥前缓存帧 {} 条（{}B）",
                            pending.len(),
                            pending.iter().map(|f| f.body.len()).sum::<usize>()
                        );
                        for pf in pending {
                            let mut dedup_local = DedupState { run: pf.run_index, content: dedup.content.clone() };
                            let mut local_payloads = Vec::new();
                            process_packet(
                                shared,
                                &pf.flow_key,
                                pf.run_index,
                                pf.t_wall,
                                &Be21Packet {
                                    run_index: pf.run_index,
                                    stream_offset: 0,
                                    cmd: be21::CMD_DATA,
                                    seq: 0,
                                    hdr_len: 0,
                                    body_len: pf.body.len() as u32,
                                    fixed_header: Vec::new(),
                                    header_extra: Vec::new(),
                                    body: pf.body,
                                },
                                &mut dedup_local,
                                &mut local_payloads,
                            );
                            payloads.extend(local_payloads);
                        }
                        *dedup = DedupState { run: 0, content: None };
                    }
                } else {
                    log::info!(
                        "[protocol-capture] 并行流新钥采纳（flow 级；非换局——游标/名单/V17b 缓存均保留，live 多连接常态）"
                    );
                }
            }
        }
        // 长度不符 ⇒ 不采纳（不猜，L1-019）
        return;
    }
    if packet.cmd != be21::CMD_DATA {
        return;
    }
    // ---- 0x4013：解密 + TGCP 定界 + 0x1316 抽名 ----
    // 取钥优先级（DBT-PROTO-012 per-flow）：本流钥 → 全局兜底钥（无自有钥的流 =
    // 采集晚于握手，refimpl preset_key 传播同义）。
    let flow_key_entry = shared.flow_keys.get(flow_key).copied();
    let Some(key) = flow_key_entry.or(shared.key) else {
        // V17b：key 未就绪 ⇒ 缓存帧（0x132c/0x3bc 常在采钥前发出），采钥成功后回放。
        let total: usize = shared.pending_key_frames.iter().map(|f| f.body.len()).sum();
        if total < PENDING_KEY_FRAMES_BYTES {
            shared.pending_key_frames.push(PendingFrame {
                flow_key: *flow_key,
                run_index,
                t_wall,
                body: packet.body.clone(),
            });
        }
        // ADR-213：开发者视图 tap（采钥前到达的帧——解释「命名/名单为何迟到」的现场）。
        // 方向未定（锚随钥同源，此处尚无锚）：如实记 `unknown`，不猜。
        crate::protocol_dev::tap(
            crate::protocol_dev::TapMeta {
                t_wall_usec: t_wall,
                msg_type: None,
                direction: Direction::Unknown.code(),
                kind: crate::protocol_dev::kind::KEY_MISSING,
                payload_kind: crate::protocol_dev::payload_kind::CIPHER,
                proto_len: None,
                redacted: false,
            },
            &packet.body,
        );
        return; // key 未就绪：DATA 帧解不了，缓存待回放（key_missing 降级由状态推导承担）
    };
    let Some(anchor) = shared.anchor else {
        return; // 方向锚未定（与 key 同源采得，理论同时就绪）
    };
    let direction = if flow_key.src == anchor {
        Direction::C2s
    } else {
        Direction::S2c
    };
    // ADR-213：协议开发者视图的方向口径（契约字符串，与统计表同义，不另造词）。
    let dev_direction = direction.code();
    match crypto::inspect_body(&packet.body, &key) {
        // 长度不符 ⇒ 结构层判定「非本 key 密文」：计数，不当错误吞（口径同
        // protocol_verify 的 undecryptable / FfiFlowCollector 的 shape_rejected）。
        Ok(None) => {
            shared.undecryptable_total += 1;
            shared.note_flow_undecryptable(flow_key);
            shared.consecutive_undecryptable += 1;
            // ADR-213：开发者视图 tap——「为什么这局解不开」的第一现场（密文如实记录）。
            crate::protocol_dev::tap(
                crate::protocol_dev::TapMeta {
                    t_wall_usec: t_wall,
                    msg_type: None,
                    direction: dev_direction,
                    kind: crate::protocol_dev::kind::UNDECRYPTABLE,
                    payload_kind: crate::protocol_dev::payload_kind::CIPHER,
                    proto_len: None,
                    redacted: false,
                },
                &packet.body,
            );
            // V45 采钥自愈（2026-09-24 记录局实锤：换局后捕获静默——命中计数冻结、
            // 零死讯帧，整局协议失明）：连续不可解密越过阈值 ⇒ **强制清钥 + 清方向锚**，
            // 状态回 key_missing；下一个 `0x1002` 握手自动重采（pre-key 回放缓冲兜底
            // 采钥前帧）。旧实现降级只改状态不清钥，持死钥解到天荒地老。
            if shared.consecutive_undecryptable == DECRYPT_FAIL_THRESHOLD {
                // per-flow 语义：清失效流的钥 + 全局兜底钥/锚（若兜底钥即失效钥）；
                // 健康流的自有钥保留（DBT-PROTO-012 多流多钥下不误伤并行流）。
                let stale_flow_key = shared.flow_keys.remove(flow_key);
                if stale_flow_key.is_some() || shared.key.is_some() {
                    shared.key = None;
                    shared.anchor = None;
                }
                shared.consecutive_undecryptable = 0;
                log::warn!(
                    "[protocol-capture] 连续 {} 帧不可解密 ⇒ 密钥失效已清（flow={:?}，回 key_missing）；等待下一个 0x1002 重采（记录局 07:15 丢钥事故的收敛路径）",
                    DECRYPT_FAIL_THRESHOLD,
                    flow_key
                );
            }
        }
        Err(e) => {
            // 调用失败属结构性异常（理论不可达）：如实计数 + 日志，不中止采集。
            shared.decrypt_call_errors += 1;
            log::warn!("[protocol-capture] 帧体解密调用失败：{e}");
        }
        Ok(Some(skeleton)) => {
            shared.consecutive_undecryptable = 0;
            let (header, payload) = tgcp::parse_tgcp_header(&skeleton.plaintext, direction);
            if !header.is_parsed() {
                // ADR-213：定界失败也留证（结构性异常的现场，只有开发者视图能看见）。
                crate::protocol_dev::tap(
                    crate::protocol_dev::TapMeta {
                        t_wall_usec: t_wall,
                        msg_type: header.msg_type,
                        direction: dev_direction,
                        kind: crate::protocol_dev::kind::TGCP_INVALID,
                        payload_kind: crate::protocol_dev::payload_kind::PLAINTEXT,
                        proto_len: None,
                        redacted: false,
                    },
                    &skeleton.plaintext,
                );
                return;
            }
            // proto 区裁剪口径与 session.rs / protocol_verify 同源：trailer 命中才采信末端。
            let proto_end = if skeleton.trailer_ok {
                payload.len().saturating_sub(TRAILER_TAIL_LEN)
            } else {
                payload.len()
            };
            // ADR-213：协议开发者视图 tap——**解密/定界之后、语义分派之前**（旁路只读，
            // 不改变任何解析结果；被后续内容去重吞掉的帧同样留证）。
            // 令牌红线：`0x3bc` 先按已知路径遮蔽再入环（与 battle_ledger raw /
            // `%TEMP%\loy_3bc_frame.bin` 同口径，F-105）；密钥本身永不入环。
            {
                let proto = &payload[..proto_end];
                if header.msg_type == Some(STARTER_MSG_TYPE) {
                    let mut redacted = proto.to_vec();
                    let len = redacted.len();
                    let hits = redact_paths(&mut redacted, len, STARTER_REDACT_PATHS);
                    crate::protocol_dev::tap(
                        crate::protocol_dev::TapMeta {
                            t_wall_usec: t_wall,
                            msg_type: header.msg_type,
                            direction: dev_direction,
                            kind: crate::protocol_dev::kind::DECODED,
                            payload_kind: crate::protocol_dev::payload_kind::PROTO,
                            proto_len: Some(proto_end),
                            redacted: hits > 0,
                        },
                        &redacted,
                    );
                } else {
                    crate::protocol_dev::tap(
                        crate::protocol_dev::TapMeta {
                            t_wall_usec: t_wall,
                            msg_type: header.msg_type,
                            direction: dev_direction,
                            kind: crate::protocol_dev::kind::DECODED,
                            payload_kind: crate::protocol_dev::payload_kind::PROTO,
                            proto_len: Some(proto_end),
                            redacted: false,
                        },
                        proto,
                    );
                }
            }
            // ADR-295：精灵盒子形状扫描（账号级数据；**不按 msg_type 过滤**——收藏列表在
            // 开背包 / 开盒子 / 换页等不同场景走不同消息号，形状判据才是判别依据）。
            // `0x0102` 额外走背包编队的结构化路径（`extract_bag_teams`，见函数签名 msg_type）。
            if let Some((pets, boxes, profiles, pet_fields, gid_range, accumulated, bag_ready)) =
                super::store_pet_box_frame(&payload[..proto_end], t_wall, header.msg_type)
            {
                let msg_type = header.msg_type.unwrap_or(0);
                // 列表帧（0x1346）自带分页头：打出页码才能判断「是不是整份列表都到了」。
                let page = protocol_wire::pet_box::list_page_info(&payload[..proto_end])
                    .map(|(page, total)| format!(" 页={page}/{total}"))
                    .unwrap_or_default();
                let bag_tag = if bag_ready { " bag=✓" } else { "" };
                log::info!(
                    "[pet-box] mt=0x{msg_type:04x}{page} 命中 pets={pets} boxes={boxes} profiles={profiles} gid={}..{} 累计={accumulated}{bag_tag} fields={pet_fields:?}",
                    gid_range.0,
                    gid_range.1,
                );
                // 宠物帧落盘：文件名带页码 ⇒ 列表分页帧按页保留（15 页 ≈ 600KB），可逐页复核。
                if pets > 0 || boxes > 0 || profiles > 0 {
                    use std::sync::atomic::{AtomicUsize, Ordering};
                    static PET_BOX_DUMP: AtomicUsize = AtomicUsize::new(0);
                    let seq = PET_BOX_DUMP.fetch_add(1, Ordering::Relaxed) % 2;
                    let tag = page.replace(" 页=", "_p").replace('/', "-of-");
                    let path = crate::storage::temp_dir()
                        .join(format!("loy_petbox_{msg_type:04x}{tag}_{seq}.bin"));
                    let _ = std::fs::write(&path, &payload[..proto_end]);
                }
            }
            // V33：**全帧型落盘**（0x13xx 对局域——每型保留最新一帧，供离线穷举
            // 搜索「技能使用/换人」等未解码信息。此前只落 4 种帧型，遗漏了真正的载体）。
            // ADR-081②：落盘常开（原 #[cfg(debug_assertions)] 门控——2026-10-03 release
            // 版零落盘事故根治；滚动窗口有界，%TEMP% 占用可控）。
            {
                use std::sync::atomic::{AtomicUsize, Ordering};
                // V37：**每型滚动 6 帧**（旧版每型 1 帧覆盖 ⇒ 拿不到时序，无法对比推断换人）。
                static FRAME_ROTATE: AtomicUsize = AtomicUsize::new(0);
                if let Some(mt) = header.msg_type {
                    if (0x1300..0x1400).contains(&mt) && proto_end > 8 {
                        let idx = FRAME_ROTATE.fetch_add(1, Ordering::Relaxed) % 6;
                        // ADR-182：原始帧跟随存储根（自定义位置时不再写 C 盘 %TEMP%）。
                        let path = crate::storage::temp_dir()
                            .join(format!("loy_frame_{mt:04x}_{idx}.bin"));
                        let _ = std::fs::write(&path, &payload[..proto_end]);
                    }
                }
            }
            // ADR-295 §二·十三：编队编辑诊断批已收口（结论 = 无 s2c 推送、c2s 延后），
            // 全 opcode 诊断落盘已移除。c2s 攻关批如需再抓：本块当初只落**解密后**载荷，
            // 对 c2s 密钥攻关无效——应走 protocol_dev tap 加「解密前原始帧」通道。
            // ADR-345 面板真值回放：语义分发收口到 [`dispatch_decoded`]——live（此处）与
            // 账本回放（[`ProtocolPipeline::replay_proto_frame`]）走同一段代码，解析零分叉。
            dispatch_decoded(
                shared,
                Some(flow_key),
                run_index,
                t_wall,
                dedup,
                payloads,
                header.msg_type,
                direction,
                &payload[..proto_end],
            );
        }
    }
}

/// 解密/TGCP 定界之后的**语义分发**（ADR-345 从 `process_packet` 原位抽出，零行为变化）：
/// buff 快照扫描 + 按消息类型分发 `process_*` + 帧末账本落账 + buff 缓存刷新。
///
/// live（`process_packet`）与离线回放（`ProtocolPipeline::replay_proto_frame`）共用本函数
/// ——回放不经过 TCP/BE21/解密层，但语义处理**零分叉**（L1-016：不造第三份解析真相）。
/// 回放时 `shared.ledger` 未挂载 ⇒ 帧末落账自动 no-op，不写盘。
#[allow(clippy::too_many_arguments)]
fn dispatch_decoded(
    shared: &mut SharedParse,
    // DBT-PROTO-083：live 传入所属单向流（按流计数）；离线回放无流 = `None`（不计）。
    flow_key: Option<&FlowKey>,
    run_index: usize,
    t_wall: Option<u64>,
    dedup: &mut DedupState,
    payloads: &mut Vec<ProtocolFeedPayload>,
    mt: Option<u16>,
    direction: Direction,
    proto: &[u8],
) {
    // ADR-198：本帧 buff 快照先扫出（0x1316 / 0x131a / 0x1324 / 0x13f3），
    // 在 process_perform 记完 `buff_change` 增量之后统一覆盖——快照是帧末权威集合。
    let frame_buff_scan = protocol_wire::buff_state::extract_pet_buffs(proto, mt);
    match mt {
        Some(LINEUP_MSG_TYPE) => process_lineup(shared, flow_key, run_index, t_wall, dedup, payloads, proto),
        Some(TURN_MSG_TYPE) => process_turn(shared, flow_key, run_index, t_wall, payloads, proto),
        Some(STARTER_MSG_TYPE) => process_starter(shared, flow_key, run_index, t_wall, payloads, proto),
        Some(ROSTER_MSG_TYPE) => process_battle_roster(shared, run_index, t_wall, payloads, proto),
        // V36：精灵详细数据（0x0102：名字/等级/六维 base·calc·bonus/技能槽）。
        Some(protocol_wire::CREATURE_MSG_TYPE) => {
            probe_captured_nature(shared, proto);
            process_creatures(proto)
        }
        // ADR-291：获得精灵帧 ⇒ 抓后核对（与野怪同身体指纹时记录抓前/抓后性格）。
        Some(OBTAIN_MSG_TYPE) => {
            probe_captured_nature(shared, proto);
        }
        // V35：回合动作（0x130b 技能选择=换人识别 / 0x1322 技能宣告）。
        Some(protocol_wire::ACTION_SELECT_MSG_TYPE)
        | Some(protocol_wire::ACTION_DECLARE_MSG_TYPE) => {
            process_battle_action(shared, mt.unwrap_or(0), t_wall, proto)
        }
        // 2026-11-10：共鸣魔法**动作**（0x130c f12 magic_op_info / f11.f8 magic_op）。
        // 用户口径：共鸣是**独立操作**，动作流独立成行。此处只写缓存，展示由 TS 决策。
        Some(protocol_wire::battle_result::RESULT_MSG_TYPE) => {
            let result = protocol_wire::battle_result::extract_battle_result(
                proto,
                Some(protocol_wire::battle_result::RESULT_MSG_TYPE),
            );
            if !result.magic_ops.is_empty() {
                log::info!(
                    "[protocol-capture] 共鸣动作：{} 条（{:?}）",
                    result.magic_ops.len(),
                    result
                        .magic_ops
                        .iter()
                        .map(|o| (o.pet_id, o.skill_id, o.source))
                        .collect::<Vec<_>>()
                );
                super::store_resonance_ops_cache(protocol_wire::resonance::resonance_ops_json(
                    &result.magic_ops,
                ));
            }
        }
        Some(PERFORM_MSG_TYPE) => process_perform(
            shared, flow_key, run_index, t_wall, payloads, proto, PERFORM_MSG_TYPE,
        ),
        // ★ ADR-423 D1：预演（0x13f3）/ PVP 表演（0x13fc）同容器同语义，走同一处理函数。
        // 旧实现在此落 `_ => {}` 静默丢弃——证据局（机幕方舟）整局唯一的战斗帧就是 0x13f3。
        Some(PREPLAY_MSG_TYPE) => process_perform(
            shared, flow_key, run_index, t_wall, payloads, proto, PREPLAY_MSG_TYPE,
        ),
        Some(PVP_PERFORM_MSG_TYPE) => process_perform(
            shared, flow_key, run_index, t_wall, payloads, proto, PVP_PERFORM_MSG_TYPE,
        ),
        _ => {}
    }
    // battle_ledger/v1：本帧解析完毕后统一落账（raw 先写，事件引用 raw_ref）。
    flush_ledger_frame(shared, mt, direction, t_wall, proto);
    // ADR-198：帧末应用快照（**在增量之后**）。空快照 = 本帧无状态载荷，不动账本。
    // ADR-199：天气初始化（0x1316 f13/f19）随同落账。
    if let Some(weather) = frame_buff_scan.weather {
        shared.buff_ledger.apply_weather(weather);
    }
    for snapshot in &frame_buff_scan.pets {
        shared.buff_ledger.apply_snapshot(snapshot);
    }
    // 状态账有变化即刷新缓存（供 `assistant_protocol_buffs` 命令读取）。
    // ADR-423 D1：表演族三帧（1324/13f3/13fc）同属状态载荷源，判据走 `is_perform_family` 单点。
    if matches!(mt, Some(LINEUP_MSG_TYPE) | Some(TURN_MSG_TYPE))
        || protocol_wire::faint::is_perform_family(mt)
    {
        super::store_buff_state_cache(shared.buff_ledger.to_json());
    }
}

/// `0x0243` / `0x0102` 里的精灵 → 与已见野怪按身体指纹对拍，记录「抓前 f7 → 抓后 f7」。
///
/// 这是 ADR-291 §「性格可信度」的**取证机制**：变种个体（污染/奇异/异色）的协议性格到底
/// 是不是真值，只有抓到同一只才能定案。每种身体指纹只记一条日志（不刷屏），日志可用于
/// 事后判定，不改变任何上屏数据。
fn probe_captured_nature(shared: &mut SharedParse, proto_region: &[u8]) {
    if shared.wild_units.is_empty() {
        return;
    }
    for unit in protocol_wire::wild_encounter::extract_pet_nodes(proto_region) {
        let (Some(gid), Some(height), Some(weight), Some(voice)) =
            (unit.gid, unit.height_cm, unit.weight_g, unit.voice)
        else {
            continue;
        };
        if gid == 0 || !shared.wild_capture_checked.insert((height, weight, voice)) {
            continue;
        }
        let Some(wild) = shared
            .wild_units
            .iter()
            .find(|w| (w.height_cm, w.weight_g, w.voice) == (Some(height), Some(weight), Some(voice)))
        else {
            continue;
        };
        log::info!(
            "[wild-probe] 抓后核对 conf={:?} gid={gid} 抓前f7={:?} 抓后f7={:?} 一致={} 变种={} 血脉={:?} 变异={:?} 性格可信={:?}",
            unit.conf_id,
            wild.raw_nature,
            unit.raw_nature,
            wild.raw_nature == unit.raw_nature,
            unit.variant,
            unit.blood,
            unit.mutation,
            unit.nature_confidence()
        );
    }
}

/// PVE 野怪卡（ADR-288 §八）：合并奇遇粘性判定，内容有变化才发 `wild_encounter`。
///
/// `next` 为空表示清空（新战斗开局帧无野怪 / 结算 / 新对局）；PVP 全程两侧皆空 ⇒ 不发任何事件。
/// 帧钟反查失败不更新状态，下一帧仍会重试发送（对齐 pet_faint 纪律）。
fn apply_wild_units(
    shared: &mut SharedParse,
    next: Vec<WildUnit>,
    t_wall: Option<u64>,
    payloads: &mut Vec<ProtocolFeedPayload>,
) {
    // PVE 野怪卡开关关闭 ⇒ 整个特性不工作（PVP 链完全不受影响）。
    if !super::WILD_CARD_ENABLED.load(std::sync::atomic::Ordering::Relaxed) {
        shared.wild_units.clear();
        shared.wild_prev.clear();
        super::WILD_CARD_PRESENT.store(false, std::sync::atomic::Ordering::Relaxed);
        return;
    }
    let next = merge_wild_units(&shared.wild_units, next);
    // 清空（结算 / 新局 / 开局帧无野怪）⇒ 当前列表转存「上一只」，卡片保留供核对。
    if next.is_empty() {
        if shared.wild_units.is_empty() {
            return;
        }
        shared.wild_prev = std::mem::take(&mut shared.wild_units);
    } else if next == shared.wild_units {
        return;
    } else {
        shared.wild_units = next;
    }
    let Some(t_wall_usec) = t_wall else {
        shared.missing_wall_clock += 1;
        log::warn!("[protocol-capture] 野怪帧帧钟反查失败——本帧不发");
        return;
    };
    // 常驻语义（用户 2026-11-06）：「上一只」不清，卡片只要有内容就一直可显示 ⇒ 该标志供
    // `overlay_hide` 硬拦截使用（战斗边界清屏不得把卡压掉）。
    let has_content = !(shared.wild_units.is_empty() && shared.wild_prev.is_empty());
    super::WILD_CARD_PRESENT.store(has_content, std::sync::atomic::Ordering::Relaxed);
    log::info!(
        "[wild] 事件发射：当前 {} 只 / 上一只 {} 只（有内容={}，用于诊断「卡不出现」）",
        shared.wild_units.len(),
        shared.wild_prev.len(),
        has_content
    );
    // 字段明细（2026-11-26 新增）：用户反馈「异色野怪性格显示未定」时，只有数量日志无法定案
    // 「f7 是占位 30 / 缺失 / 真值」（2026-11-06 与 2026-11-26 两次实测结论相反）。
    // 只在内容变化时打（上面的相等早退保证），量可控；`state/reason` 与 UI 同源，
    // 可直接对照「卡上显示什么」与「帧里给了什么」。
    for (idx, unit) in shared.wild_units.iter().enumerate() {
        log::info!(
            "[wild] 单位#{} conf={:?} lv={:?} rawNature={:?} state={:?} reason={:?} variant={} mutation={:?} blood={:?} gid={:?}",
            idx,
            unit.conf_id,
            unit.level,
            unit.raw_nature,
            unit.nature_confidence(),
            unit.nature_reason(),
            unit.variant,
            unit.mutation,
            unit.blood,
            unit.gid
        );
    }
    super::store_wild_snapshot(&shared.wild_units, &shared.wild_prev);
    payloads.push(ProtocolFeedPayload::wild_encounter(
        protocol_wire::wild_encounter::wild_units_payload_json(&shared.wild_units, &shared.wild_prev),
        t_wall_usec,
    ));
}

/// 新对局硬清野怪卡（0x3bc）：**当前 + 上一只都清**并下发空载荷。
///
/// 为什么不能复用 [`apply_wild_units`] 的清空分支：那条路径会把「当前」转存进
/// 「上一只」供核对，于是**一局 PVE 的野怪卡会跨到下一局**。好友对战实机
/// （2026-11-06）：PVP 局里 `wildCard=1 units=1/0`，而 ADR-291 §九 的 `overlay_hide`
/// 拦截以「卡片有内容」为前提 ⇒ 该局整局无法隐藏浮窗、边界清屏也被拦。
/// 用户口径（2026-11-06）：**PVE 卡片不得影响 PVP**。
///
/// 语义边界：「上一只」的常驻保留仍限于**同一场 PVE 对局内**（结算时由
/// [`apply_wild_units`] 转存）；跨局一律清零。
fn clear_wild_units_hard(
    shared: &mut SharedParse,
    t_wall: Option<u64>,
    payloads: &mut Vec<ProtocolFeedPayload>,
) {
    if shared.wild_units.is_empty() && shared.wild_prev.is_empty() {
        return;
    }
    shared.wild_units.clear();
    shared.wild_prev.clear();
    super::WILD_CARD_PRESENT.store(false, std::sync::atomic::Ordering::Relaxed);
    let Some(t_wall_usec) = t_wall else {
        shared.missing_wall_clock += 1;
        log::warn!("[protocol-capture] 新对局硬清野怪卡：帧钟反查失败——内存已清、本帧不发");
        return;
    };
    log::info!("[wild] 新对局硬清：当前 0 只 / 上一只 0 只（PVE 卡片不跨局，ADR-291 §九）");
    payloads.push(ProtocolFeedPayload::wild_encounter(
        protocol_wire::wild_encounter::wild_units_payload_json(&[], &[]),
        t_wall_usec,
    ));
}

/// `0x1316` 阵容白名单：抽名 → 同 run 去重 → `lineup_whitelist` 载荷（携带最近回合观测）。
fn process_lineup(
    shared: &mut SharedParse,
    flow_key: Option<&FlowKey>,
    run_index: usize,
    t_wall: Option<u64>,
    dedup: &mut DedupState,
    payloads: &mut Vec<ProtocolFeedPayload>,
    proto_region: &[u8],
) {
    // ADR-468 D2④：rotate 检出点即 fallback 标志复位点（必须在下方 fallback 检查之前——
    // 复位放 flush 的 new_battle 块会因帧内顺序洞（process_lineup 检查 → flush 复位）
    // 让第二局开局帧被陈旧标志拦下，v2 复核实锤）。
    // ADR-409 开账信号：0x1316 的「判新局」资格只在这两种语境恢复——ADR-345 撤销的
    // 是「同局名单口径差判新局」的**普遍**资格，不是快照语义本身：
    // ① 账本已收尾（上局已结算）⇒ 本快照 = 新局开局/入场帧 ⇒ 开新账本。
    //    这是观战流（无 0x3bc）的主开账通道；换账本发生在本帧 flush，阵容帧落进新账本。
    // ② 账本未收尾但已进入战斗（有回合观测）且距上一回合观测过静默窗 ⇒
    //    上局中途弃局换观/重连（同局重连 = 新采集单元，拆本可接受）⇒ 开新账本。
    // 其余情形（0x3bc 刚开账的同局快照 / 同局增量补全）一律并入现账本（ADR-345 口径不变）。
    let rotate_ctx_1316 =
        ledger_rotate_on_1316(shared.ledger_closed, shared.ledger_last_turn_at_usec, t_wall);
    if rotate_ctx_1316 {
        shared.ledger_new_battle = true;
        shared.fallback_boundary_emitted = false;
    }
    // ADR-409：身份判定提前到开局帧——0x1316 双侧 uin 即可判（f6.5.1.1 / f6.6.1.1），
    // 观战流的名单 0x132c 只随结算到达，等它再判则 view=spectate 的角标裁决来不及
    // 在账本收尾前回写（复核判据 4 的时间链）。每局仍只判一次；0x132c 侧兜底。
    {
        let players =
            protocol_wire::enter_lineup::extract_battle_players(proto_region, Some(LINEUP_MSG_TYPE));
        if players.applicable {
            let ids: Vec<u64> = [players.player_team.uin, players.enemy_team.uin]
                .into_iter()
                .flatten()
                .collect();
            if !ids.is_empty() {
                // ADR-454 D7 + ADR-476：帧内显式我方 uin 只在**参战局**采信。
                // `is_observer=true` 是协议显式观战证据 ⇒ 硬拒；缺字段（None）不改变
                // 既有 `saw_starter_this_battle` 口径（无新证据不翻转）。
                let explicit_my = if players.is_observer == Some(true) {
                    None
                } else if shared.saw_starter_this_battle {
                    players.player_team.uin
                } else {
                    None
                };
                try_resolve_identity(shared, &ids, explicit_my, payloads);
            }
        }
    }
    // ADR-288 §八：开局帧无野怪 ⇒ 清空（放在白名单同 run 去重之前，去重不得吞掉野怪变化）。
    apply_wild_units(shared, extract_wild_units(proto_region, Some(LINEUP_MSG_TYPE)), t_wall, payloads);
    // 2026-10-30 随机位取证：`0x1316` 原始帧落盘（每次覆盖，与 0x3bc / 0x132c 同口径）。
    // 待核对字段（官方 proto 名，语义真值待实测定案，L1-019 不先当承诺）：
    // `BattleInitInfo.{player_team,enemy_team}.pets[].battle_inside_pet_info.base_conf_id`
    // （假定随机位 = 10000 + unit_type）与 `role_addi_info.random_pet_num`（随机位计数）。
    // 本帧类未发现令牌 leaf（若后续发现，按 STARTER_REDACT_PATHS 同法遮蔽）。
    {
        let path = crate::storage::temp_dir().join("loy_1316_frame.bin");
        if !proto_region.is_empty() {
            let _ = std::fs::write(&path, proto_region);
        }
    }
    shared.lineup_hits_total += 1;
    if let Some(flow_key) = flow_key {
        shared.note_flow_hit(flow_key, FlowHitKind::Lineup);
    }
    // ADR-233：逐槽随机位元数据（`PetData.pet_type` 判随机、`param` 给属性）——
    // 0x132c 结算名单只有 `conf_id=20000000`（判得出随机、判不出属性），属性只在本帧。
    {
        let slots = protocol_wire::battle_init_slots::extract_battle_init_slots(
            proto_region,
            Some(protocol_wire::battle_init_slots::ENTER_MSG_TYPE),
        );
        if slots.applicable && (!slots.my.is_empty() || !slots.enemy.is_empty()) {
            super::store_battle_init_slots(&slots);
            // ADR-454 P0：逐槽事实 → 真值 6 槽（petId 段内偏移 = 槽序；不合成 cluster）。
            crate::battle_truth_state::truth_on_init_slots(&slots);
            // ADR-454 D3：`0x3bc` 顺序 vs `0x1316` 槽序交叉审计（form_conf 判冲突，名字只计数）。
            slot_order_audit(shared, &slots);
        }
    }
    let snapshot = protocol_wire::extract_lineup_snapshot(proto_region, Some(LINEUP_MSG_TYPE));
    // ADR-114 P3：creature 形态级身份（entity_id + form_conf + 种子标签）。
    // ① 白名单形态收紧（B2）：creature 可用时按 `[帧内名, 种子形态名]` 产对——形态名仅
    //    多形态家族非空（空串 = 识别侧放行全部形态，与旧名单-only 行为一致，零收紧风险）；
    //    creature 锚未命中（按侧为空）回落旧快照名单。
    // ② 全局缓存（消费端拉取：开局敌方形态级阵容）。
    let creatures = protocol_wire::extract_lineup_creatures(proto_region, Some(LINEUP_MSG_TYPE));
    let my_json = if creatures.applicable && !creatures.my.is_empty() {
        super::creature_whitelist_pairs_json(&creatures.my)
    } else {
        snapshot.my_whitelist_json()
    };
    let enemy_json = if creatures.applicable && !creatures.enemy.is_empty() {
        super::creature_whitelist_pairs_json(&creatures.enemy)
    } else {
        snapshot.enemy_whitelist_json()
    };
    if creatures.applicable && (!creatures.my.is_empty() || !creatures.enemy.is_empty()) {
        super::store_battle_creatures_lineup(&creatures.my, &creatures.enemy, t_wall);
        // ★ ADR-423 D2：0x1316 creature 的供给簇 = 机幕方舟正向证据（证据局供给 3 只即此源）。
        note_supply_clusters(
            shared,
            creatures
                .my
                .iter()
                .chain(creatures.enemy.iter())
                .filter_map(|c| c.cluster_id),
        );
        // ADR-260 P1：0x1316 → 真相状态机（双侧实体分块 = side join 主源 + on_field 证据）。
        crate::battle_truth_state::truth_on_creatures(
            &creatures.my.iter().map(super::battle_creature_entry).collect::<Vec<_>>(),
            &creatures.enemy.iter().map(super::battle_creature_entry).collect::<Vec<_>>(),
            t_wall,
        );
        // 2026-11-01（P0/P1 取证）：0x1316 是否带「在场位/入场序」与「性格/个体/特性/技能明细」——
        // 这两组字段由官方 schema 发现（`pos` f2 / `is_entered` f70 / `enter_index` f27 /
        // `nature` f7 / `seed` f22 / `ability` f13 / `skill` f12）。本行日志用于一次性判定
        // 「0 回合能否直接拿到双方出战位」与「敌侧配置是否可直接读」。
        let detail = |list: &[protocol_wire::BattleCreature]| {
            let on = list.iter().filter(|c| c.on_field).count();
            let pos1 = list.iter().filter(|c| c.pos == Some(1)).count();
            let entered = list.iter().filter(|c| c.is_entered).count();
            let nature = list.iter().filter(|c| c.nature.is_some()).count();
            let seed = list.iter().filter(|c| c.seed.is_some()).count();
            let ability = list.iter().filter(|c| c.has_ability).count();
            let skill = list.iter().filter(|c| c.has_skill).count();
            // 2026-11-10（DBT-PROTO-074）：`f13` 存在但内容未解析 ⇒ 顺手落首个在场宠的原始
            // 字节（截 32B hex）。一局真实帧即可定「特性 id 在哪层、取值域多少」，
            // 也用于回答「敌侧是否真的带特性块」——不再靠推断。
            let ability_hex = list
                .iter()
                .find(|c| c.on_field && c.ability_raw.is_some())
                .and_then(|c| c.ability_raw.as_ref())
                .map(|raw| raw.iter().take(32).map(|b| format!("{b:02x}")).collect::<String>())
                .unwrap_or_default();
            format!(
                "在场={on}(pos1={pos1}/entered={entered}) nature={nature} seed={seed} ability={ability}                  abilityHex={ability_hex} skill={skill}"
            )
        };
        // 2026-11-02 P0 取证探针（battle_attr 索引口径未定）：把**在场宠**的原始
        // `state.f6 battle_attr` 数组与名字/等级一起落盘——一局真实帧即可对齐
        // 「[1..6]=六维 / [1]=最大HP / [25]=当前HP」的同类工具口径是否成立（L1-019 未取证不消费）。
        for (tag, list) in [("我", &creatures.my), ("敌", &creatures.enemy)] {
            for c in list.iter().filter(|c| c.on_field && !c.battle_attr.is_empty()).take(2) {
                let vals: Vec<String> = c
                    .battle_attr
                    .iter()
                    .enumerate()
                    .map(|(i, v)| format!("{i}:{v}"))
                    .collect();
                log::info!(
                    "[attr-probe] {tag}「{}」lv={:?} conf={:?} attr[{}]=[{}]",
                    c.name,
                    c.level,
                    c.conf_id,
                    c.battle_attr.len(),
                    vals.join(",")
                );
            }
        }
        log::info!(
            "[protocol-capture] creature 形态身份缓存（1316）：我方 {} 只 / 敌方 {} 只（丢弃 {}）｜我方[{}]｜敌方[{}]",
            creatures.my.len(),
            creatures.enemy.len(),
            creatures.dropped,
            detail(&creatures.my),
            detail(&creatures.enemy)
        );
    }
    // ── ADR-468 D2/D3：fallback_1316 兜底开局边界 ─────────────────────────────
    // 官方 12-06~12-12 更新移除 0x3bc（DBT-PROTO-095），显示会话边界（纪元/自动开局）
    // 失锚。本块按「快照可采 + 三语境 + 双轨守卫 + 每局一次」补发边界。
    // 位置纪律：在内容级去重早退**之前**——同队连打的第二局快照与上局同内容，放去重后
    // 会被吞（0x3bc 路径 2026-11-14「同内容 ≠ 同一局」同款教训）。
    if creatures.applicable
        && !creatures.my.is_empty()
        && !shared.saw_starter_this_battle
        && !shared.fallback_boundary_emitted
        && (rotate_ctx_1316 || !shared.battle_seen_since_capture_start)
    {
        // 帧钟守卫（ADR-468 D2⑤）：反查缺失 ⇒ 本帧不充当边界（L1-019 禁猜禁发；
        // 帧本身若非重复仍会走下方 missing_wall_clock 计数路径）。
        if let Some(t_wall_usec) = t_wall {
            let enemy_hidden = creatures.enemy.len() < 6;
            let epoch = super::reset_seed_cache_for_fallback(
                my_json.clone(),
                enemy_json.clone(),
                enemy_hidden,
            );
            // D3：清 last_turn（对齐 0x3bc 新局块同点清空）——封与回合回归的双触发
            //（回归判据 `turn < last_turn` 在 None 时必然为假），保「每局主边界恰一次」，
            // 否则回归的无条件 clear_seed_cache 会把本边界刚写的名单 ~10s 后擦掉。
            shared.last_turn = None;
            shared.fallback_boundary_emitted = true;
            log::info!(
                "[protocol-capture] [boundary] fallback_1316 epoch={epoch} 敌{}（语境={}；0x3bc 本局未到 ⇒ 显示会话边界下放）",
                if enemy_hidden {
                    "不可见<6 ⇒ 占位+逐只揭示"
                } else {
                    "可见"
                },
                if rotate_ctx_1316 { "rotate（结算后/静默窗）" } else { "会话首局" },
            );
            payloads.push(ProtocolFeedPayload::fallback_starter(
                Some(my_json.clone()),
                Some(enemy_json.clone()),
                t_wall_usec,
            ));
            // ADR-472 探针（fallback_1316）：只报事实，判定单点在 probe_ingest.py；
            // 每局至多一次（上面的 fallback_boundary_emitted 守卫同源）。
            crate::verify_probe_queue::record(
                "fallback_1316",
                serde_json::json!({
                    "layer": "capture",
                    "epoch": epoch,
                    "enemy_hidden": enemy_hidden,
                    "ctx": if rotate_ctx_1316 { "rotate" } else { "first_battle" },
                    "starter_absent": true,
                    "t_wall_usec": t_wall_usec,
                }),
            );
        }
    }
    // 同 run 内去重：连续相同内容只发一条（节流，禁逐段轰炸前端）
    let duplicate = dedup.run == run_index
        && dedup.content.as_ref() == Some(&(my_json.clone(), enemy_json.clone()));
    if duplicate {
        return;
    }
    // 帧钟：仅由 FlowChunk 逐段反查（禁流级近似，L1-019）；反查缺失禁发事件。
    let Some(t_wall_usec) = t_wall else {
        shared.missing_wall_clock += 1;
        log::warn!(
            "[protocol-capture] 0x1316 帧钟反查失败（run#{run_index}）——内部不变量破坏，本帧不发"
        );
        return;
    };
    dedup.run = run_index;
    dedup.content = Some((my_json.clone(), enemy_json.clone()));
    shared.lineup_emitted += 1;
    // V18：白名单写全局缓存（记录窗 invoke 直拉）。
    super::store_seed_cache(my_json.clone(), enemy_json.clone());
    push_ledger_event(
        shared,
        "lineup_whitelist",
        serde_json::json!({
            "my_whitelist_json": my_json.clone(),
            "enemy_whitelist_json": enemy_json.clone(),
        }),
    );
    // 回合号：携带最近一条 0x131a 回合观测（无则 None；禁猜）。
    //
    // 2026-11-14 局12：**同时下发开局权威阵容**（`0x1316 init_info` 双侧每只
    // petId/pos/confId/baseConfId/**name**）。本版本协议没有 0x132c 名单帧（局12 整局缺失）
    // ⇒ 旧链路拿不到任何名单/形态：敌方全 `?`、我方名靠图鉴反查（把协议明写的「双光马」
    // 显示成「白金独角兽」）、随机位无来源、使用率面也没有 conf 键。此 JSON 是该缺口的
    // 唯一权威来源（schema 字段号见 `protocol_wire::enter_lineup`）。
    let enter_lineup = protocol_wire::enter_lineup::extract_enter_lineup(
        proto_region,
        Some(protocol_wire::enter_lineup::ENTER_MSG_TYPE),
    );
    if enter_lineup.applicable {
        push_ledger_event(
            shared,
            "enter_lineup",
            serde_json::json!({
                "lineup_json": enter_lineup.to_json(),
            }),
        );
    }
    payloads.push(ProtocolFeedPayload::lineup_whitelist(
        Some(my_json),
        Some(enemy_json),
        t_wall_usec,
        shared.last_turn,
        if enter_lineup.applicable {
            Some(enter_lineup.to_json())
        } else {
            None
        },
    ));
}

/// ADR-454 D3：`0x3bc` 成员块顺序 vs `0x1316` `petId` 槽序的交叉审计。
///
/// 判据：同槽 `form_conf`（`0x3bc f2.f2` vs `0x1316 f21 conf_id`）不一致 ⇒ 槽序假设被推翻，
/// 写冲突留痕（快照 `conflicts` 可读）；**名字差异只计数**——敌方 0x3bc 名单经 conf 反查成
/// 物种名，`0x1316 f23` 是昵称（本局「小区区→花衣蝶」），按名判冲突会假阳性。
fn slot_order_audit(
    shared: &SharedParse,
    slots: &protocol_wire::battle_init_slots::BattleInitSlots,
) {
    let mut form_mismatches = 0usize;
    let mut name_diffs = 0usize;
    for s in &slots.my {
        let idx = s.slot_index as usize;
        if idx >= 6 {
            continue; // 越界槽由 Core 拒绝并留痕，这里不重复计。
        }
        if let Some(starter_conf) = shared.starter_my_form_confs.get(idx).copied().flatten() {
            if s.conf_id != 0 && starter_conf != s.conf_id {
                form_mismatches += 1;
                crate::battle_truth_state::truth_note_conflict(format!(
                    "starter_slot_form_mismatch side=my slot={idx} starter={starter_conf} init={}",
                    s.conf_id
                ));
            }
        }
        if let Some(starter_name) = shared.starter_my_names.get(idx) {
            if !starter_name.is_empty() && !s.name.is_empty() && starter_name != &s.name {
                name_diffs += 1;
            }
        }
    }
    log::info!(
        "[slot-audit] starter={} init={} formConfMismatches={} nameDiffs={}",
        shared.starter_my_form_confs.len(),
        slots.my.len(),
        form_mismatches,
        name_diffs
    );
}

/// `0x131a` 回合观测：抽回合计数 → 值级去重（双方各确认一次的重复值不发）→ `turn_observation` 载荷。
fn process_turn(
    shared: &mut SharedParse,
    flow_key: Option<&FlowKey>,
    run_index: usize,
    t_wall: Option<u64>,
    payloads: &mut Vec<ProtocolFeedPayload>,
    proto_region: &[u8],
) {
    // ADR-288 §八：回合帧带揭示后的真实形态与最大生命；无野怪不清空（清空只认开局/结算/新对局）。
    let wild = extract_wild_units(proto_region, Some(TURN_MSG_TYPE));
    if !wild.is_empty() {
        apply_wild_units(shared, wild, t_wall, payloads);
    }
    // V25：0x131a 回放帧批量落盘（前 40 帧；`f3.f2[].f44` 疑似回合动作载荷——
    // 离线解码用。序号文件名，供按时间排序分析）。ADR-081②：落盘常开（原 debug 门控移除）。
    {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static TURN_DUMP_SEQ: AtomicUsize = AtomicUsize::new(0);
        let seq = TURN_DUMP_SEQ.fetch_add(1, Ordering::Relaxed) % 60;
        if !proto_region.is_empty() {
            // V30：滚动覆盖（60 帧环形；每局从 0 重来——换钥时 SEQ 归零由 key_adoptions 触发）。
            let path = crate::storage::temp_dir().join(format!("loy_131a_frame_{seq:02}.bin"));
            let _ = std::fs::write(&path, proto_region);
        }
    }
    // V26：技能池抽取（f44 实机定案）→ 全局缓存（消费端拉取：真实技能池替代图鉴猜测）。
    let mut pools_json: Option<String> = None;
    {
        let pools = protocol_wire::extract_turn_skill_pools(proto_region, Some(TURN_MSG_TYPE));
        if !pools.is_empty() {
            // V52 面板事件日志（2026-09-28 局实锤「归因零命中/注入零日志」上游不可见）：
            // 池缓存写入即留痕（簇→技能数）——skillIds 空抽出现在可被判。
            let total: usize = pools.iter().map(|p| p.skill_ids.len()).sum();
            log::info!(
                "[protocol-capture] 技能池缓存写入：{} 簇 共 {} 技能（{}）",
                pools.len(),
                total,
                pools.iter().map(|p| format!("{}:{}", p.cluster_id, p.skill_ids.len())).collect::<Vec<_>>().join(",")
            );
            let json = protocol_wire::skill_pools_json(&pools);
            super::store_skill_pools_cache(json.clone());
            // ADR-260 P1：f25 携带面 → 技能面账本（==4 才确认）。
            crate::battle_truth_state::truth_on_skill_pools(&pools);
            pools_json = Some(json);
        }
    }
    // V31：共鸣魔法生效记录（f44.f8.f3[].f2.f11；实机验证：愿力强化 2 次使用 2 处命中）。
    let mut magic_json: Option<String> = None;
    {
        let usages = protocol_wire::extract_turn_magic_usage(proto_region, Some(TURN_MSG_TYPE));
        if !usages.is_empty() {
            log::info!(
                "[protocol-capture] 共鸣魔法生效：{} 条（{:?}）",
                usages.len(),
                usages.iter().map(|u| (u.player_id, u.target_entity_id, u.magic_id)).collect::<Vec<_>>()
            );
            let json = protocol_wire::magic_usage_json(&usages);
            super::store_magic_usage_cache(json.clone());
            magic_json = Some(json);
        }
    }
    // ADR-114 P3：131a creature（敌方完整 6 只每帧重发 + 我方出战含动态技能栏）→ 全局缓存。
    // 开局即达的敌方形态级阵容主源（1316 敌侧 f6.6 实测残缺，本源每帧全量）。
    {
        // ★ ADR-356（2026-11-18 局20）：**保留无名块**——大师以下敌名整局为空（f3 空串），
        // 严格口径按「三锚不全」整只丢弃 ⇒ 敌方 4/6 只在数据面消失 ⇒ 面板只有 2 只有名
        //（用户「已揭示4只但只呈现2只」）；而 `cluster_id + conf_id + f91` 三锚齐全，
        // 消费侧（TS）已按 conf 兑物种名（ADR-354 F1b）。呈现侧不得凭空造名：名空仍空，
        // 由 conf 表兑；兑不出继续显示「未揭示」（L1-019）。白名单/收紧侧过滤空名（见
        // `creature_whitelist_pairs_json`）。
        let round = protocol_wire::battle_creatures::extract_round_creatures_including_unnamed(
            proto_region,
            Some(TURN_MSG_TYPE),
        );
        if round.applicable && (!round.enemy.is_empty() || !round.my_on_field.is_empty()) {
            super::store_battle_creatures_round(&round.enemy, &round.my_on_field, t_wall);
            // ★ ADR-423 D2：0x131a creature 的供给簇（7-9 / 407-409）= 机幕方舟正向证据。
            note_supply_clusters(
                shared,
                round
                    .enemy
                    .iter()
                    .chain(round.my_on_field.iter())
                    .filter_map(|c| c.cluster_id),
            );
            // ADR-260 P1：0x131a creature → 真相状态机（on_field 证据 + HP + f12/动态栏面）。
            crate::battle_truth_state::truth_on_round(
                &round.my_on_field.iter().map(super::battle_creature_entry).collect::<Vec<_>>(),
                &round.enemy.iter().map(super::battle_creature_entry).collect::<Vec<_>>(),
                t_wall,
            );
            // 2026-11-02 P0 取证（补充）：battle_attr 在 **0x131a 的 creature 里也有**，
            // 而 0x1316 并非每局都带队伍（实机 06:3x 局 `0x1316命中=1` 且队伍为空）。
            // 这里对在场宠落一行原始数组，供「索引口径」取证。
            for (tag, list) in [("我", &round.my_on_field), ("敌", &round.enemy)] {
                for c in list.iter().filter(|c| c.on_field && !c.battle_attr.is_empty()).take(2) {
                    let vals: Vec<String> = c
                        .battle_attr
                        .iter()
                        .enumerate()
                        .map(|(i, v)| format!("{i}:{v}"))
                        .collect();
                    log::info!(
                        "[attr-probe·131a] {tag}「{}」lv={:?} conf={:?} attr[{}]=[{}]",
                        c.name,
                        c.level,
                        c.conf_id,
                        c.battle_attr.len(),
                        vals.join(",")
                    );
                }
            }
        }
    }
    let observation = extract_turn_observation(proto_region, Some(TURN_MSG_TYPE));
    let Some(turn) = observation.turn else {
        return; // 走查未得：不猜不发（L1-019；对账口径 = 提取成功才计 hit）
    };
    shared.turn_hits_total += 1;
    // ADR-468 D2③：会话战斗闩置位（语境③「本采集会话从未见过战斗」的反面证据）。
    shared.battle_seen_since_capture_start = true;
    // ADR-459 D4：本局回合帧计数（能力矩阵输入；跨局在 0x3bc 归零）。
    shared.cap_turn_frames = shared.cap_turn_frames.saturating_add(1);
    if let Some(flow_key) = flow_key {
        shared.note_flow_hit(flow_key, FlowHitKind::Turn);
    }
    // 帧钟先行（ADR-125 时长标定）：**去重前的每一次到达**都要落 `[timing]` 行——重复到达的
    // 间隔是「双方各确认一次」假设的待验观测量（旧实现此分支在取钟前早退，时间戳永久丢失）。
    // 取钟纪律不变：反查失败禁发事件（不填 0，L1-019）；此时重复到达同口径计数（更诚实）。
    let Some(t_wall_usec) = t_wall else {
        shared.missing_wall_clock += 1;
        log::warn!(
            "[protocol-capture] 0x131a 帧钟反查失败（run#{run_index}）——内部不变量破坏，本帧不发"
        );
        return;
    };
    // 探针记录**与日志级别解耦**：`log::info!` 的实参在级别未启用时不求值（无 logger 的
    // 测试环境 / 降级级别下探针状态会静默停摆）——状态是观测本体，日志行只是其投影，
    // 故先记录、再输出（冒烟回归 `turn_timing_probe_marks_duplicate_arrival_...` 锁定）。
    let arrival = shared.timing.note_turn_arrival(turn, t_wall_usec);
    log::info!("{}", arrival.log_line());
    // ADR-135 P1-b：同一到达喂入单局时长摘要（重复间隔 / 当前回合游标）。
    shared.timing_summary.note_turn_arrival(&arrival);
    // 2026-11-14（ADR-345 面板真值回放闸首跑抓到的跨局残留路径）：回合回退 = 新局强信号
    //（局内单调是 battle_replay_gate 的 A 类硬不变量）——0x3bc/0x1316 都漏采时，
    // 首个回合帧即清上一局名单缓存并自增纪元（TS 侧纪元自愈随之复位）。
    if shared.last_turn.is_some_and(|prev| turn < prev) {
        super::note_turn_regression_new_game(shared.last_turn.unwrap_or(0), turn);
        // ADR-409：真值侧复位（上）无条件；账本侧补开账信号——观战/无 0x3bc 局在
        // 「上局已结算 → 0x1316 开账」后，本回退常是**同一道边界**的第二次检测
        //（本局首帧回合 vs 上局残留 last_turn，实测间隔十余秒）⇒ 只在「本账本
        // 尚无回合观测且开账不满预开战窗口」时抑制（= 刚开账那局的开场回退）；
        // 其余按新局换账本（上局中途弃局换观、无结算且 0x1316 静默窗未满时的唯一兜底）。
        if ledger_rotate_on_regression(shared.ledger_last_turn_at_usec, shared.ledger_opened_at_usec, t_wall_usec) {
            shared.ledger_new_battle = true;
            // ADR-468 D2④：回归 rotate 也是 fallback 标志复位点（三个 rotate 检出点之一）。
            shared.fallback_boundary_emitted = false;
        }
    }
    // 值级去重（跨 run 生效）：回合计数重复 = 双方各确认一次，只发变化。
    if shared.last_turn == Some(turn) {
        return;
    }
    shared.last_turn = Some(turn);
    shared.turn_obs_emitted += 1;
    // ADR-409：回合观测落账时刻（0x1316 静默换局判据 + 回退兜底抑制判据的共同状态）。
    shared.ledger_last_turn_at_usec = Some(t_wall_usec);
    // 跨窗读面：落进程级缓存（浮窗回合头经 `assistant_protocol_turn_hint` 读同值；2026-09-24）。
    super::store_turn_hint_cache(turn, t_wall_usec);
    // ADR-260 P1：回合时间区间主键（晚到行归位查询 turn_at 的唯一数据源）。
    crate::battle_truth_state::truth_on_turn(turn, t_wall_usec);
    // battle_ledger/v1：回合观测 + 本帧抽到的技能池/共鸣（原始 JSON 串，消费侧按需解析）。
    let mut ledger_payload = serde_json::json!({ "turn": turn });
    if let Some(pools) = &pools_json {
        ledger_payload["skill_pools"] = serde_json::Value::String(pools.clone());
    }
    if let Some(magic) = &magic_json {
        ledger_payload["magic_usage"] = serde_json::Value::String(magic.clone());
    }
    push_ledger_event(shared, "turn_observation", ledger_payload);
    payloads.push(ProtocolFeedPayload::turn_observation(turn, t_wall_usec));
}

/// `0x3bc` 首发阵容：抽我方 6 只 → 内容级去重（同一名单的重复推送不发）→ `starter_lineup` 载荷。
///
/// 发射时机语义：首帧 = **首发界面打开时刻**（早于 0x1316 确认与用户点悬浮球）——这是
/// 0x3bc 同内容帧是否按「重复」丢弃（纯判据；回归高发点，必须有单测）。
///
/// 返回 `Some(原因)` = 丢弃、不重置对局；`None` = 视为新对局。
/// 三档：①同界面刷新（<20s）②局中（已观测回合 + 账本未结算 + 10min 内）
/// ③首发界面（本局尚无回合 + 账本未结算 + 10min 内）。
/// 第三档缺失曾导致同一次开局被重置两次（显示会话被关、名单全空）。
fn starter_frame_is_duplicate(
    same_content: bool,
    gap_usec: u64,
    last_turn: Option<u32>,
    ledger_closed: bool,
) -> Option<&'static str> {
    if !same_content {
        return None;
    }
    if gap_usec < NEW_BATTLE_STARTER_MIN_GAP_US {
        return Some("同界面刷新");
    }
    if ledger_closed || gap_usec >= NEW_BATTLE_STARTER_PRE_BATTLE_MAX_US {
        return None;
    }
    Some(if last_turn.is_some() { "局中" } else { "首发界面" })
}

/// 「开局前阵容真值」的运行期落地（缺口台账 L-6）。敌方恒 `None`（f29 语义未定不猜）。
fn process_starter(
    shared: &mut SharedParse,
    flow_key: Option<&FlowKey>,
    run_index: usize,
    t_wall: Option<u64>,
    payloads: &mut Vec<ProtocolFeedPayload>,
    proto_region: &[u8],
) {
    // V21：0x3bc 原始帧落盘（语料实测含 16 个中文名——我方 6 只之外疑似敌方 6 只 + 玩家名；
    // 离线走查定字段。开局敌方名单的唯一潜在来源）。ADR-081②：落盘常开（原 debug 门控移除）。
    {
        let path = crate::storage::temp_dir().join("loy_3bc_frame.bin");
        if !proto_region.is_empty() {
            // V30：**每次覆盖**（旧版 exists 判断 ⇒ 永远是首局帧，无法拿最新局验证）。
            // F-105（2026-10-16）：落盘前**遮蔽已知令牌 leaf**（V59 红线「令牌类字段禁止落盘」；
            // 结构 / 字段号保留 ⇒ 离线走查能力不受影响）。
            let mut redacted = proto_region.to_vec();
            let len = redacted.len();
            let n = redact_paths(&mut redacted, len, STARTER_REDACT_PATHS);
            if n > 0 {
                log::info!("[protocol-capture] 0x3bc 转储遮蔽 {n} 个令牌 leaf（F-105）");
            }
            let _ = std::fs::write(&path, &redacted);
        }
    }
    let lineup = extract_starter_lineup(proto_region, Some(STARTER_MSG_TYPE));
    // ADR-454 P0/D3：保留本局我方名单与逐槽 form_conf（`0x1316` 槽序交叉审计基线）。
    // 只在提取成功且非空时覆盖；失败不污染上一份基线（0x3bc 也不触发新局复位）。
    if lineup.applicable && !lineup.my_pets.is_empty() {
        shared.starter_my_names = lineup.my_pets.clone();
        shared.starter_my_form_confs = lineup.my_form_confs.clone();
    }
    // V56（ADR-081③）：对手资料块缓存（`f1.f2.f92`）——置于名单早退/内容去重**之前**：
    // 重复推送（打开/刷新/确认时刻各一帧）也要刷新；只含昵称与 uin（令牌类字段不出协议层）。
    if let Some(opp) = &lineup.opponent {
        super::store_opponent_profile_cache(opp.profile_json(), t_wall.unwrap_or(0));
    }
    if lineup.my_pets.is_empty() {
        return; // 走查未得 / 无名：不猜不发（L1-019；对账口径 = 提取出 ≥1 名才计 hit）
    }
    shared.starter_hits_total += 1;
    // ADR-433 D1：`0x3bc` 是**参战方专属**正证（观战局 10 局实测 0 命中）。必须在
    // 「同内容重复帧」早退**之前**置位——实机事故局的首发帧正是被判为重复推送而早退，
    // 若在其后置位，本局仍会退化为「无正证」。
    shared.saw_starter_this_battle = true;
    if let Some(flow_key) = flow_key {
        shared.note_flow_hit(flow_key, FlowHitKind::Starter);
    }
    // ADR-288 §八：新对局 ⇒ 上一场 PVE 野怪卡不得残留。
    // 2026-11-06：改**硬清**（当前+上一只都清）——旧实现只转存，PVE 卡跨到 PVP 局，
    // 导致 ADR-291 §九 的隐藏拦截在 PVP 整局生效（好友对战实机）。
    clear_wild_units_hard(shared, t_wall, payloads);
    // V50 掉线韧性：0x3bc 只在对局开始发送 ⇒ **新对局信号**。对局中途重连不会重发
    // 0x3bc ⇒ 名单保留（见 process_packet 采钥分支）。
    // F-61（2026-10-09 实锤：连打后 rosterNames 含上一局的水灵/九幽菇，预估敌侧出现
    // 名单外精灵）：旧门「新钥后**首个** 0x3bc 才清」在同钥连打（玩家不重登、密钥
    // 不换）下只对第一局生效——第 2/3 局的 0x132c 与上一局合并累积成脏名单。
    // 修正：**每个 0x3bc 都清 roster + 回合缓存**（同局重复 0x3bc 帧在内容去重后
    // 不会走到这里；中途重连不发 0x3bc，保留语义不变）。
    let my_json = lineup.my_whitelist_json();
    let enemy_json = lineup.enemy_whitelist_json();
    let Some(t_wall_usec) = t_wall else {
        shared.missing_wall_clock += 1;
        log::warn!(
            "[protocol-capture] 0x3bc 帧钟反查失败（run#{run_index}）——内部不变量破坏，本帧不发"
        );
        return;
    };
    // 内容级去重：同一名单的重复推送（打开/刷新/确认时刻各一帧）只发变化。
    // V50 修正：去重键 = 我方+敌方**联合**——旧键只比 my_json，连续两局用同一队伍时
    // 敌方名单变化被吞 ⇒ SEED_CACHE 残留上一局敌方（跨局敌方污染）。
    // 2026-10-21（beta 实机「我方整局是上一局队伍」）：**同内容 ≠ 同一局**——同队连打时
    // 新局 0x3bc 名单与上一局完全一致，旧实现直接 return ⇒ 边界复位/名单硬复位全部被吞，
    // roster/seed/creature 缓存整局停在上一局。现按帧钟区分：同内容且距上一帧
    // < NEW_BATTLE_STARTER_MIN_GAP_US = 同一首发界面的重复推送（去重）；
    // 超过该间隔 = 新对局（照常复位并再发一次事件）。
    let dedup_key = format!("{my_json}|{enemy_json}");
    let same_content = shared.starter_last_json.as_deref() == Some(dedup_key.as_str());
    let gap_usec = shared
        .starter_last_at_usec
        .map(|prev| t_wall_usec.saturating_sub(prev))
        .unwrap_or(u64::MAX);
    // 2026-11-06（好友对战实机）：`0x3bc` 在一局里重复到达 4 次（间隔 25s / 69s / 25s，
    // 名单内容完全一致），旧判据只看「同内容 + 间隔 < 20s」⇒ 每次都判成新对局：
    // 边界重置 → 战斗卡关门 → **显示会话被关** → 之后所有推送按「未点球入场」丢弃
    // ⇒ 浮窗整局不出现（球亮、面板无）。
    // 2026-11-06 二次实机（回归）：上一版只判「局中」，漏了**首发界面**——玩家停留 21s
    // 才点确认时该档不成立 ⇒ 同一次开局被当成第二个新局，把显示会话/名单/回合全清。
    // 判据见 [starter_frame_is_duplicate]（纯函数 + 单测，回归高发点）。
    if let Some(reason) = starter_frame_is_duplicate(
        same_content,
        gap_usec,
        shared.last_turn,
        shared.ledger_closed,
    ) {
        if gap_usec >= NEW_BATTLE_STARTER_MIN_GAP_US {
            log::info!(
                "[protocol-capture] 0x3bc 同内容重复帧（{reason}）⇒ 按重复丢弃，不重置对局（turn={:?} 间隔={}ms 账本已结算={}）",
                shared.last_turn,
                gap_usec / 1000,
                shared.ledger_closed
            );
        }
        return;
    }
    {
        shared.starter_seen_since_key = true;
        if !shared.roster.pets.is_empty() {
            log::info!(
                "[protocol-capture] 0x3bc 新对局信号 ⇒ 清上一局 0x132c 名单（{} 只，簇 id 每局随机不得跨局沿用）",
                shared.roster.pets.len()
            );
            shared.roster = BattleRoster::default();
            super::store_roster_cache(String::new());
        }
        // 2026-11-14（ADR-345，配合 process_turn 回退兜底）：新对局 ⇒ 回合计数游标归零
        //（「本局尚未出现任何回合」）。不清 ⇒ 下一局首个 turn=1 相对上一局尾值（如 17）
        // 恒为「回退」，兜底会误清刚由 0x3bc 写好的名单缓存（V23「名单被清空」复发路径）。
        shared.last_turn = None;
        // V60（F-30 上局残留）：新对局 ⇒ 清回合观测缓存——上一局 turnHint 不跨局存活
        //（浮窗回合头不再显示上局「回合 N」；本轮尚未观测 ⇒ 前端读 null 回退 0）。
        super::clear_turn_hint_cache();
        // 2026-10-21：creature 身份 / 形态台账 / 技能池 / 表演事件 / 动作缓存同属「本局
        // 簇号」语义（簇 id 每局随机 1..6 / 401..406），新局必须整份清空。旧实现漏了
        // creature 缓存 ⇒ `getProtocolLineupNames` 在 0x132c 未到/名单槽为弱源时优先取
        // **上一局**形态名用于引擎播种与面板名单（用户「我方精灵变成从未出现过的宠物」）。
        super::clear_battle_creatures_cache();
        // ADR-233：逐槽随机位元数据同属「本局簇号」语义（pet_id 每局重排）⇒ 新局整份清空，
        // 避免上局的随机位/属性被当成本局（旧实现同类事故见上方 creature 注释）。
        super::clear_battle_init_slots_cache();
        super::store_skill_pools_cache("[]".to_string());
        super::store_perform_events_cache("[]".to_string());
        super::store_battle_action_cache("{}".to_string());
        // ★ ADR-423 D1/D2：实际伤害账 / 表演族帧计数 / 属性事实同属「本局」语义（技能 id 与
        // 簇 id 每局重排），新对局整份清空；开账时刻 = 本帧（能力矩阵 elapsed 起点）。
        shared.damage_ledger.clear();
        super::store_damage_ledger_cache(String::new());
        shared.perform_family_frames = 0;
        // ADR-459 D4：**本局**回合帧计数按局复位——能力矩阵拿它当「本局回合帧数」
        // （`capability_json` 的 `turn_frames`），跨局不清会让新局开局即被上一局帧数
        // 判成 `TurnStreamActive`（军师误放行）；反之上一局有帧、本局无流时也会按旧窗口
        // 判 `StreamStalled`。跨局对账诊断 `turn_hits_total` 不复位（它与
        // `turn_obs_emitted` 同口径）。`ledger_last_turn_at_usec` 已由换账本分支复位。
        shared.cap_turn_frames = 0;
        shared.preplay_hits_total = 0;
        shared.pvp_perform_hits_total = 0;
        shared.supply_seen = false;
        shared.settle_seen = false;
        shared.battle_started_at_usec = Some(t_wall_usec);
        // ADR-198：buff 账本同属「本局簇号」语义 ⇒ 新对局整份清空（簇 id 每局随机）。
        shared.buff_ledger.reset();
        // ADR-390：奉献累计同属「本局簇号」语义，新对局整份清空。
        shared.devotion_counter.reset();
        super::store_buff_state_cache(String::new());
        // ADR-229 D1（修 DBT-PROTO-031）：时长探针/摘要随 0x3bc 新对局纪元复位——旧挂点在
        // 「同流换钥」分支，同钥连打（玩家不重登、密钥不换）不触发 ⇒ turns[] 跨局携带旧值
        // （生产 rec44 完整包含 rec40 序列实锤）、后局同号回合被 is_none 守卫静默吞。
        shared.timing.reset();
        shared.timing_summary.reset();
        // 2026-11-10（同根补漏）：0x131a 值级去重游标 `last_turn` 与 timing 同锚复位——
        // 此前它只在 0x1002「换局语义」分支复位（见 process_packet 采钥分支），同钥连打
        // （0x3bc 换局但 0x1002 不重发）时上一局末值跨局存活，当前实际实现效果：
        // ①新局首回合恰与旧局末值同号 ⇒ 被 `last_turn == Some(turn)` 判「重复确认」吞掉
        //   turn_observation 事件 + 账本行 + truth_on_turn 回合锚（第二局开局断流实锤形态）；
        // ②旧局末值随新局 `lineup_whitelist` / `starter_lineup` / `pet_faint` 载荷的
        //   `turn_hint` 字段下发（实机 assistant.log 2026-11-09 18:02:29 turn=9、
        //   2026-11-10 10:14:25 turn=11 两条「陈旧回合观测丢弃」实锤——TS F-56 的 10s
        //   窗口只能硬挡 >6 的旧值，≤6 的旧值会静默穿过并污染新局回合计数）。
        // 与 ①② 对应的修复口径：0x3bc = 对局边界唯一信号（换钥≠对局边界，DBT-PROTO-031
        // 同判），故本游标只在此复位；0x1002 换钥分支的原复位保留（对局中途重连重握手时
        // 新局尚未开始，仍需作废旧观测）。
        shared.last_turn = None;
        // 名单**硬复位**（敌方大师以下为空 = 如实空）：0x1316 的「取更全者」只在同一局内
        // 生效——旧实现跨局取更全者 ⇒ 新局敌名单 0 条永远输给上一局 6 条（敌方整局不揭示）。
        // `enemy_hidden`：0x3bc 敌方 < 6 只 = 大师以下开局不可见 ⇒ 前端走「占位 + 逐只揭示」。
        let enemy_hidden = lineup.enemy_pets.len() < 6;
        // 2026-12-02：逐槽留痕（f29 原名/f12 conf/解析物种）——「面板 N/6」可当场归因
        // 是协议缺、名字空、还是图鉴表缺；纯日志，不改任何判定。
        if !lineup.enemy_slots.is_empty() {
            let detail = lineup
                .enemy_slots
                .iter()
                .enumerate()
                .map(|(i, s)| {
                    let conf = s
                        .conf
                        .map(|c| c.to_string())
                        .unwrap_or_else(|| "-".to_string());
                    let raw = if s.raw_name.is_empty() {
                        "-"
                    } else {
                        s.raw_name.as_str()
                    };
                    format!("{}:{raw}/{conf}→{}", i + 1, s.resolved_name)
                })
                .collect::<Vec<_>>()
                .join(" ");
            log::info!("[protocol-capture] 0x3bc 敌槽解析（f29/f12→物种）：{detail}");
        }
        let epoch = super::reset_seed_cache_for_new_battle(
            my_json.clone(),
            enemy_json.clone(),
            enemy_hidden,
        );
        // ADR-260 P1：真相状态机新对局（epoch 推进 + 双侧名单硬复位）。
        // ADR-454 D1：**直接传类型化名单**（`[[name,form]]` JSON 不得按 `Vec<String>` 回读；
        // 旧实现 `from_str::<Vec<String>>(...).unwrap_or_default()` 恒失败 ⇒ 真值开局 0 名单）。
        crate::battle_truth_state::truth_new_battle(epoch, &lineup.my_pets, &lineup.enemy_pets);
        log::info!(
            "[protocol-capture] 0x3bc 新对局纪元 epoch={epoch}：名单硬复位（我 {} 只 / 敌 {} 只；敌 {}）",
            lineup.my_pets.len(),
            lineup.enemy_pets.len(),
            if enemy_hidden {
                "不可见=大师以下 ⇒ 占位 + 逐只揭示（不代历史/先验/视觉名单）"
            } else {
                "开局全名单可见 ⇒ 常规路径"
            }
        );
    }
    shared.starter_last_json = Some(dedup_key);
    shared.starter_last_at_usec = Some(t_wall_usec);
    shared.starter_emitted += 1;
    // battle_ledger/v1：0x3bc 只在对局开始发送 ⇒ 新局信号（flush 时先换账本再写 raw）。
    shared.ledger_new_battle = true;
    // ADR-468 D2④：0x3bc 新局也是 fallback 标志复位点（双轨守卫的主复位来源——
    // 官方若恢复 0x3bc，新局的 fallback 标志在此归零，下一局回退主路径）。
    shared.fallback_boundary_emitted = false;
    // 新局纪元 = 账本代次切换：上一代遗留的结算/收尾状态一律作废（不得写进新账本，
    // 否则新一局开局即被 finish 关账；2026-11-13 局13 实机泄漏，详见 flush_ledger_frame）。
    shared.ledger_settle_json = None;
    shared.ledger_finish_reason = None;
    // ADR-177 D3：新局允许再尝试一次身份锚定（上一局对手资料缺失时可自愈）。
    shared.identity_attempted = false;
    // ADR-225 AD-1/AD-2：新局身份判定与角标探测配额一并复位（每局各一次）。
    shared.frame_identity = None;
    shared.my_player_id = None;
    shared.badge_probe_requested = false;
    push_ledger_event(
        shared,
        "starter_lineup",
        serde_json::json!({
            "my_whitelist_json": my_json.clone(),
            "enemy_whitelist_json": enemy_json.clone(),
        }),
    );
    if lineup.enemy_pets.is_empty() {
        log::info!(
            "[protocol-capture] 0x3bc 敌方白名单为空（大师以下对局内不可见）——本局如实空，随 0x131a/0x132c 揭示"
        );
    } else {
        log::info!(
            "[protocol-capture] 0x3bc 敌方名单：{} 只（开局全名单）",
            lineup.enemy_pets.len()
        );
    }
    // **2026-11-08**：首发帧带完整 creature 明细（性格/个体种子/特性位/技能表/六维），
    // 随载荷一并下发——随机位名字为空也能在首发界面读到全部字段（此前只发名字白名单）。
    let starter_detail = lineup.starter_detail_json();
    log::info!(
        "[protocol-capture] 0x3bc 首发明细：{} 只带 creature（性格/技能/六维；随机位含 conf）",
        lineup.creatures.len()
    );
    payloads.push(ProtocolFeedPayload::starter_lineup(
        my_json,
        // ADR-260 P0-3：敌侧名单（f29 非空时）随首发载荷下发——TS 白名单即刻含敌侧闭集，
        // 阵容界面敌方头像不再全图鉴匹配（圣水守护/神谕鲨 类名单外污染消灭在源头）。
        // 部分可见（<6）也算有效闭集：协议给几只就收几只，优于全图鉴。
        if lineup.enemy_pets.is_empty() { None } else { Some(enemy_json.clone()) },
        t_wall_usec,
        shared.last_turn,
        Some(starter_detail),
    ));
}

/// `0x0102` 精灵详细数据：名字/等级/六维（个体反推素材）/技能槽 → 全局缓存。
fn process_creatures(proto_region: &[u8]) {
    // V57：0x0102 原始帧滚动落盘（12 帧环形）——六维/技能槽载荷离线对表唯一物证：
    // ①覆盖面定案（单侧 6 只 / 双方 12 只）；②帧内字段路径走查（性格/个体反解素材）。
    // 0x0102 何时触发（开局/查看详情）由文件 mtime 判定。ADR-081②：落盘常开。
    {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static CREATURE_DUMP_SEQ: AtomicUsize = AtomicUsize::new(0);
        let seq = CREATURE_DUMP_SEQ.fetch_add(1, Ordering::Relaxed) % 12;
        if !proto_region.is_empty() {
            let path = crate::storage::temp_dir().join(format!("loy_0102_frame_{seq:02}.bin"));
            let _ = std::fs::write(&path, proto_region);
        }
    }
    let cs = protocol_wire::extract_creatures(proto_region, Some(protocol_wire::CREATURE_MSG_TYPE));
    if cs.is_empty() {
        return;
    }
    log::info!(
        "[protocol-capture] 精灵详细数据：{} 只（前 3：{:?}）",
        cs.len(),
        cs.iter()
            .take(3)
            .map(|c| (c.slot, c.name.as_str(), c.level, c.stat_totals()[0]))
            .collect::<Vec<_>>()
    );
    super::store_creatures_cache(protocol_wire::creatures_json(&cs));
}

/// `0x130b` / `0x1322` 回合动作：技能选择/宣告 → 技能 id 或特殊动作（换人/愿力强化/能量瓶）。
/// 字段路径来自第三方参考项目（V35，认知来源；R-3 零入库）。
///
/// ADR-125 时长标定：到达时刻**先于内容解析**落 `[timing]` 行（`0x130b` = 我方锁招锚点 /
/// `0x1322` = 宣告锚点）——解析失败不吞时间事实；帧钟反查失败只计数告警、不落行（不填 0，L1-019）。
fn process_battle_action(
    shared: &mut SharedParse,
    msg_type: u16,
    t_wall: Option<u64>,
    proto_region: &[u8],
) {
    // 解析先行（一次走查两用：宣告入 timing_v2 摘要 + 既有动作缓存/账本）。
    let action = protocol_wire::extract_battle_action(proto_region, Some(msg_type));
    match t_wall {
        Some(t) => {
            log::info!("{}", action_arrival_line(msg_type, t));
            // ADR-229 D2：`0x1322` 宣告到达入 timing_v2 摘要（d = 既有 describe，未识别如实
            // 标注，不猜归属——归属离线 join 0x1324 执行流 et=1 的 actorSlot）。
            // `0x130b`（c2s 锁招）锚点废除：采集面基本只见 s2c，该帧结构性不可观测
            // （DBT-PROTO-032；`[timing] kind=action` 日志行保留）。
            if msg_type == protocol_wire::ACTION_DECLARE_MSG_TYPE {
                let d = action
                    .as_ref()
                    .map(|a| a.describe())
                    .unwrap_or_else(|| "未识别动作".to_string());
                shared.timing_summary.note_announce_arrival(t, &d);
            }
        }
        None => {
            shared.missing_wall_clock += 1;
            log::warn!(
                "[protocol-capture] 0x{msg_type:04x} 帧钟反查失败（内部不变量破坏）——本帧 timing 行不发"
            );
        }
    }
    let Some(action) = action else {
        return;
    };
    log::info!(
        "[protocol-capture] 回合动作（0x{msg_type:04x}）：{} flag={:?} slot={:?} skill={:?}",
        action.describe(),
        action.command_flag,
        action.command_slot,
        action.skill_id
    );
    // 动作帧内容暂不写 SharedParse（消费端按 JSON 拉取）。
    let action_json = protocol_wire::battle_action_json(&action);
    super::store_battle_action_cache(action_json.clone());
    push_ledger_event(shared, "battle_action", serde_json::json!({ "action": action_json }));
    // 批 1（ADR-353）：非空非残动作进决策指令环（sync_empty 心跳 / incomplete 残帧
    // 不是决策；双侧都推，我方判定在 TS 侧按 playerUin 做）。
    if !action.sync_empty && !action.incomplete {
        let row = serde_json::json!({
            "tWallUs": t_wall.unwrap_or(0),
            "action": serde_json::from_str::<serde_json::Value>(&action_json)
                .unwrap_or(serde_json::Value::Null),
        });
        super::push_decision_command(row.to_string());
    }
}

/// `0x132c` 名单到达后的**本局身份判定**（ADR-225 AD-1/AD-3，2026-10-29 重写）。
///
/// 与旧实现（ADR-177 D3「已有锚点一律不覆盖、无锚点才对称消除」）的差别：
///
/// 1. **每局都判定**（不再"有锚点就 return"）——输出的 `FrameIdentity` 决定本局侧别与模式，
///    是修「观战局整局反标 / 侧别沿用上一局」的数据源；
/// 2. **锚点不再是不可变**：二义局（锚点 ∉ roster）标记 `needsBadgeProbe`，由角标裁决
///    （AD-2）决定刷新还是判观战；**本函数自身绝不改写已有锚点**（写点在 AD-2 裁决处）；
/// 3. **保留旧兜底**：仅在「无任何锚点」时仍走对手 roleId 对称消除并落 auto 锚点——
///    该路径是首装用户的唯一自动收敛手段，删掉会让新用户永久无锚点（能力回退）。
///
/// 每局只跑一次（`identity_attempted`）；结果经 `identity_verdict` 事件发给前端。
///
/// ADR-409：入参改收 `ids`（两侧玩家 uin 列表）——触发点提前到 0x1316（观战流的
/// 0x132c 只随结算到，判晚了 view=spectate 来不及落账）；0x132c 侧保留同函数兜底。
fn try_resolve_identity(
    shared: &mut SharedParse,
    ids: &[u64],
    explicit_my: Option<u64>,
    payloads: &mut Vec<ProtocolFeedPayload>,
) {
    try_resolve_identity_inner(shared, ids, explicit_my, payloads, false);
}

/// ADR-433 D1：两步法身份裁决（参战 ∨ 观战 → 我是哪一侧）的采集侧入口。
///
/// `force=true` = 角标复核到达后的**重判**（允许按第二步优先级校正侧别；陈旧锚点锁错
/// 的侧必须能被角标覆盖——ADR-392 两号互打事故形态）。
fn try_resolve_identity_inner(
    shared: &mut SharedParse,
    ids: &[u64],
    explicit_my: Option<u64>,
    payloads: &mut Vec<ProtocolFeedPayload>,
    force: bool,
) {
    use crate::assistant_identity_verdict::{
        anchor_tier, identity_decision_json, judge_identity, valid_side_ids, AnchorTier,
        FrameIdentity, IdentityEvidence,
    };
    // 已判参战且侧别锁定 ⇒ 不重算（防逐帧读盘/重复发事件）；未定/二义 ⇒ 允许被后续
    // 正证升格（单向升格，不反向降级——ADR-414 AD-3 ①）。
    if !force
        && shared.identity_attempted
        && matches!(shared.frame_identity, Some(FrameIdentity::Participate { .. }))
    {
        return;
    }

    let sides = valid_side_ids(ids);
    if sides.is_empty() {
        return;
    }

    // 读锚点（只读；离线回放/单测无 identity_path ⇒ 视为未配置）。
    let anchor: Option<u64> = shared
        .identity_path
        .as_ref()
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|content| serde_json::from_str::<serde_json::Value>(&content).ok())
        .and_then(|v| v.get("playerId").and_then(|p| p.as_u64()))
        .filter(|pid| *pid > 0);

    // ADR-392 新鲜度门 + ADR-433 修订：陈旧锚点**降权不锁侧**——只贡献第一步「参战」
    // 布尔 + 第二步末位兜底。事故形态（2026-11-30）：正确锚点因 7 天未刷新被掩蔽为
    // None ⇒ 二义 ⇒ 角标单字符误读即定案 spectate ⇒ 整局自锁。
    let anchor_age_secs: Option<u64> = shared.identity_path.as_ref().and_then(|path| {
        std::fs::metadata(path)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| std::time::SystemTime::now().duration_since(t).ok())
            .map(|d| d.as_secs())
    });
    let tier = anchor_tier(anchor, anchor_age_secs);
    let mut anchor_after = anchor;
    let (fresh_anchor, stale_anchor) = match tier {
        AnchorTier::Fresh(id) => (Some(id), None),
        AnchorTier::Stale(id) => (None, Some(id)),
        AnchorTier::Absent => (None, None),
    };
    if let AnchorTier::Stale(id) = tier {
        log::info!(
            "[identity] 锚点 {id} 已陈旧（age={anchor_age_secs:?}s > {}s）⇒ 降权：只保参战布尔，不参与选侧（ADR-454 D7）",
            crate::assistant_identity_verdict::ANCHOR_STALE_AFTER_SECS
        );
    }

    // ADR-454 D8：当前局配对消除——对手 roleId 缓存必须来自**本局**（battle 起点之后）。
    // 无新鲜锚点时也算（不再被陈旧锚点短路）；结果作为 `pairs` 证据参与排序。
    let pairs = if fresh_anchor.is_none() {
        super::resolve_my_player_id(
            ids,
            super::opponent_profile_role_id(shared.battle_started_at_usec),
        )
    } else {
        None
    };
    // 无锚点 ⇒ 保留 ADR-177 D3 的自动收敛（首装用户）；不把 pairs 冒充 fresh_anchor
    // （证据来源要如实报 `pairs`）。
    if anchor.is_none() {
        if let (Some(path), Some(pid)) = (shared.identity_path.as_ref(), pairs) {
            match crate::write_assistant_own_identity_auto(path, pid) {
                Ok(()) => {
                    log::info!(
                        "[identity] 自动锚定 playerId={pid}（本局 roleId 配对，roster 分组={ids:?}）"
                    );
                    anchor_after = Some(pid);
                }
                Err(e) => log::warn!("[identity] 自动锚点写入失败（本局不重试）：{e}"),
            }
        }
    }

    // ADR-414 AD-3 ②：负向置信的「回合收束」口径 = 最后观测回合 − 1（turn 1 = 尚未收束）；
    // 结算帧到达时并入 `f1.f37` 总回合（无 0x131a 回合流的观战局唯一来源）。
    let rounds_closed = shared
        .last_turn
        .map(|turn| turn.saturating_sub(1))
        .unwrap_or(0)
        .max(
            shared
                .settle_rounds_hint
                .map(|r| u32::try_from(r).unwrap_or(u32::MAX))
                .unwrap_or(0),
        );

    let decision = judge_identity(&IdentityEvidence {
        side_player_ids: &sides,
        // 参战方专属正证（0x3bc / 0x130b）；0x130b 在采集面结构性不可得（DBT-PROTO-032），
        // TS 侧自有该证据，采集侧只用 0x3bc。
        saw_starter: shared.saw_starter_this_battle,
        saw_action_lock: false,
        // 角标原文（弱证据，但容错后是「本机登录号」的唯一直接读数）。
        badge_text: shared.last_badge_text.as_deref(),
        badge_id: None,
        // 技能池簇主不进第一步；采集侧不持有唯一簇主结论（TS 侧 ADR-393 规则 A 另算）。
        pool_owner: None,
        // ADR-454 D7：帧内显式我方 uin（参战局才有值）+ 本局配对消除结果。
        explicit_my,
        pairs,
        fresh_anchor,
        stale_anchor,
        rounds_closed,
    });

    let changed = shared.frame_identity != Some(decision.identity) || force;
    shared.identity_attempted = true;
    shared.identity_sides = sides.clone();
    shared.identity_decision = Some(decision);
    shared.frame_identity = Some(decision.identity);
    // 2026-12-02：只有 participate 才持有「我方 playerId」用于 dead_info owner 判别；
    // 观战/二义显式清空 ⇒ 死亡候选回退旧行为（两 id 都送 + 留痕），不拿旧局身份误判。
    shared.my_player_id = match decision.identity {
        crate::assistant_identity_verdict::FrameIdentity::Participate { my_player_id } => {
            Some(my_player_id)
        }
        _ => None,
    };
    // ADR-454 D4/D5：身份侧 + 证据来源供技能面归属解析与 sideAudit（未判定 ⇒ None）。
    crate::battle_truth_state::truth_set_identity(shared.my_player_id, decision.side_source);

    if changed {
        match decision.identity {
            FrameIdentity::Participate { my_player_id } => log::info!(
                "[identity] 本局判定 participate（myPlayerId={my_player_id} sideSource={:?} badge={:?} freshAnchor={fresh_anchor:?} staleAnchor={stale_anchor:?} 两侧={sides:?} 0x3bc={} rounds={rounds_closed}）",
                decision.side_source,
                decision.badge,
                shared.saw_starter_this_battle
            ),
            FrameIdentity::Spectate => log::info!(
                "[identity] 本局观战（负向置信：无参战正证 0x3bc={} badge={:?} freshAnchor={fresh_anchor:?} staleAnchor={stale_anchor:?}，回合收束 {rounds_closed} ≥ {}）",
                shared.saw_starter_this_battle,
                decision.badge,
                crate::assistant_identity_verdict::NEGATIVE_CONFIDENCE_ROUNDS
            ),
            FrameIdentity::Unresolved { .. } => log::info!(
                "[identity] 本局二义（participating={} badge={:?} anchor={anchor_after:?} 两侧={sides:?} 0x3bc={}）⇒ {}",
                decision.participating,
                decision.badge,
                shared.saw_starter_this_battle,
                if decision.needs_badge_probe {
                    "标记角标裁决（观战 ∨ 换号，纯协议不可区分）"
                } else {
                    "等待正证"
                }
            ),
        }
        // ADR-409：view 口径随身份判定落 battle_kind（mode 待结算块补）。
        sync_battle_kind(shared);
        payloads.push(ProtocolFeedPayload::identity_verdict(
            identity_decision_json(&decision, anchor_after, &sides),
            None,
        ));
    }
}

/// `0x132c` 全量快照：双方 12 只名单 + 簇↔实体映射存 SharedParse（V17）；
/// 结算块（f1.f6 命中）另发 `battle_settle` 事件（ADR-081 协议终局判定——先于名单早退处理，
/// 名单解析失败也不丢终局信号）。名单缓存行为不变（换钥即清）。
#[allow(clippy::too_many_arguments)]
fn process_battle_roster(
    shared: &mut SharedParse,
    run_index: usize,
    t_wall: Option<u64>,
    payloads: &mut Vec<ProtocolFeedPayload>,
    proto_region: &[u8],
) {
    // V19：**原始帧落盘**（一次性；供离线深度走查字段路径——实机解析不全时唯一手段）。
    // ADR-081②：落盘常开（原 debug 门控移除）。
    // F-105：本帧类**暂无令牌 leaf 清单**（走查未发现令牌类字段；若后续发现，按 `STARTER_REDACT_PATHS`
    // 同法在落盘前遮蔽——见 台账 F-105 / `wire_walk::redact_paths`）。
    {
        let path = crate::storage::temp_dir().join("loy_132c_frame.bin");
        if !proto_region.is_empty() {
            // V30：每次覆盖（拿最新局帧）。
            match std::fs::write(&path, proto_region) {
                Ok(()) => log::info!(
                    "[protocol-capture] 0x132c 最新帧落盘（{}B）",
                    proto_region.len()
                ),
                Err(e) => log::warn!("[protocol-capture] 0x132c 落盘失败：{e}"),
            }
        }
    }
    let roster = extract_battle_roster(proto_region, Some(ROSTER_MSG_TYPE));
    // ★ ADR-423 D2：0x132c 到达 = 结算帧事实（能力矩阵 `settleSeen`；回归只读不猜）。
    shared.settle_seen = true;
    // ADR-468 D2③：结算也是会话战斗闩置位点（无回合流的观战局同样算「见过战斗」）。
    shared.battle_seen_since_capture_start = true;
    // ★ ADR-423 D2：供给区证据——0x132c 的 `displayOnly` 行（簇 7-9 我方 / 407+ 敌方，
    // 机幕方舟随机候选）。ADR-302 D13 口径不变：这些行**不进**名单/统计，只作模式事实。
    if roster.pets.iter().any(|p| p.is_display_only()) {
        shared.supply_seen = true;
    }
    // ADR-081：结算块先行——f1.f6 命中即发 `battle_settle`（权威终局信号；帧钟反查失败
    // 不发，对齐 pet_faint 纪律）。会话幂等由消费端 `session.finish` 承担（双帧重放安全）。
    if let Some(settle) = &roster.settle {
        // ADR-288 §八：结算 ⇒ 收起 PVE 野怪卡。
        apply_wild_units(shared, Vec::new(), t_wall, payloads);
        let name = battle_result_name(settle.result_code);
        match t_wall {
            Some(t) => {
                log::info!(
                    "[protocol-capture] 0x132c 结算：result={}({}) rounds={:?} seconds={:?} surrender={} ⇒ battle_settle 事件",
                    settle.result_code,
                    name.unwrap_or("?"),
                    settle.rounds,
                    settle.seconds,
                    settle.is_surrender
                );
                payloads.push(ProtocolFeedPayload::battle_settle(roster.settle_json(), t));
                // ADR-409 外来结算防重（复核判据 5）：本进程已结算过的 battle_id 再次
                // 出现（重复/迟到/跨流乱序）只留日志、**不落账不 finish**——否则会把
                // 0x1316 刚重开的新账本直接关闸（原事故形态复现）。settled_ids 跨局不清。
                if settle_is_duplicate(&mut shared.ledger_settled_ids, settle.battle_id) {
                    log::warn!(
                        "[battle-ledger] 重复/迟到结算 battle_id={:?}（本进程已结算过）⇒ 账本侧丢弃，不关账",
                        settle.battle_id
                    );
                } else {
                    // battle_ledger/v1：结算帧落账 + 终局收敛（flush 时先写 raw/settle 再 end）。
                    shared.ledger_settle_json = Some(roster.settle_json());
                    // ADR-409：mode 口径随结算块落 battle_kind（battleConfId 单源，
                    // 见 battle_mode_str；view 已由身份判定先发或随本次补发）。
                    // ADR-433 D1：结算块总回合参与「负向置信判观战」（无回合流的观战局）。
                    shared.settle_rounds_hint = settle.rounds;
                    shared.ledger_kind_conf_id = settle.battle_conf_id;
                    sync_battle_kind(shared);
                    shared.ledger_finish_reason = Some("settle".to_string());
                    if let Some(bid) = settle.battle_id {
                        shared.ledger_identity = Some(bid.to_string());
                    }
                }
                // ADR-135 P1-b：时长摘要缓存（TS 结算链经 `assistant_timing_summary` 直拉，
                // 随对局上报；含 DBT-PROTO-017 近似声明字段）。
                super::store_timing_summary_cache(shared.timing_summary.summary_json());
                log::info!(
                    "[protocol-capture] 时长摘要已缓存（{} 回合观测 / 重复到达 {} 次 · ADR-135 P1-b）",
                    shared.timing_summary.turns_observed(),
                    shared.timing_summary.dup_arrivals()
                );
            }
            None => {
                shared.missing_wall_clock += 1;
                log::warn!(
                    "[protocol-capture] 0x132c 结算帧钟反查失败（run#{run_index}）——结算事件不发（名单缓存不受影响）"
                );
            }
        }
    }
    if roster.pets.is_empty() {
        // V17b：静默跳过改为留痕（「0x132c 是否在流量里」必须可判——第七局无法定位即此坑）。
        log::info!(
            "[protocol-capture] 0x132c 命中但未抽出名单（note={}）",
            roster.note
        );
        return;
    }
    log::info!(
        "[protocol-capture] 全量快照：{} 只（簇映射 {} 条）",
        roster.pets.len(),
        roster.pets.len()
    );
    // 写全局缓存（协议链 assistant_protocol_roster 命令直拉，绕开跨窗事件竞态）。
    super::store_roster_cache(roster.roster_json());
    // ADR-260 P1：0x132c → 真相状态机 roster 覆盖（cluster/entity 锚 + conf→物种名）。
    crate::battle_truth_state::truth_on_roster(&roster.pets, shared.my_player_id);
    // ADR-177 D3：名单到达即尝试落 Rust 身份锚点（每局一次；已有锚点不覆盖）。
    // ADR-409：0x1316 开局帧已抢先判过（identity_attempted）则此处早退；缺 uin/缺帧时兜底。
    {
        let identity_ids: Vec<u64> = roster
            .pets
            .iter()
            .filter(|p| !p.is_display_only())
            .map(|p| p.player_id)
            .collect();
        try_resolve_identity(shared, &identity_ids, None, payloads);
    }
    // V28：共鸣魔法（f35；实测 7010070=进化之力）。
    if roster.resonance_magic_skill_id.is_some() || roster.resonance_magic_id.is_some() {
        log::info!(
            "[protocol-capture] 共鸣魔法：skillId={:?} magicId={:?}",
            roster.resonance_magic_skill_id,
            roster.resonance_magic_id
        );
        super::store_resonance_cache(roster.resonance_magic_json());
    }
    // ADR-405 D3：结算帧首次到达时，把双方 creature 全量快照落账（随后边界清缓存，
    // 否则血脉/性格/六维/技能面在局后永久丢失；RTR 可据此离线重解）。
    if roster.settle.is_some() && shared.roster.settle.is_none() {
        if let Some(snapshot) = super::battle_creatures_snapshot_json() {
            push_ledger_event(
                shared,
                "creature_snapshot",
                serde_json::json!({ "creatures": snapshot }),
            );
        }
    }
    // battle_ledger/v1：全量名单 + 结算 + 共鸣原值（供离线重放/训练再生成）。
    // ADR-454 D9：`rows` = 真值 roster 行（side/slot/sideSource）；`roster` 原样保留兼容。
    let truth_rows: serde_json::Value =
        serde_json::from_str(&crate::battle_truth_state::truth_roster_rows_json())
            .unwrap_or(serde_json::Value::Null);
    push_ledger_event(
        shared,
        "battle_roster",
        serde_json::json!({
            "roster": roster.roster_json(),
            "rows": truth_rows,
            "settle": roster.settle_json(),
            "resonance_magic": roster.resonance_magic_json(),
        }),
    );
    shared.roster = roster;
}

/// P1.5 影子输入：把技能施放事件追加到本地 JSONL（**无账号/昵称/role id**；仅局序号/
/// 回合/墙钟/包序/技能 id/侧槽/目标簇）。路径 `%TEMP%/loy_intent_casts.jsonl`。
///
/// 只读消费侧的降级口径：施放事件不含合法集；P1.5 初次接入按“全动作可用”处理并注明，
/// 待回合技能池物化后再收紧。写盘失败静默（不影响协议采集主链）。
fn append_intent_casts(
    run_index: usize,
    turn: Option<u32>,
    t_wall: Option<u64>,
    casts: &[&PerformEvent],
) {
    use std::io::Write;
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = crate::storage::temp_dir().join("loy_intent_casts.jsonl");
    let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) else {
        return;
    };
    let opt = |v: Option<u64>| v.map(|x| x.to_string()).unwrap_or_else(|| "null".to_string());
    for e in casts {
        let line = format!(
            "{{\"schema\":\"intent_cast_v1\",\"run\":{},\"turn\":{},\"t_wall\":{},\"packet\":{},\"skill_id\":{},\"actor_side\":{},\"actor_slot\":{},\"target_cluster\":{}}}\n",
            run_index,
            turn.map(|v| v.to_string()).unwrap_or_else(|| "null".to_string()),
            opt(t_wall),
            e.index,
            e.skill_id.unwrap_or(0),
            opt(e.actor_side),
            opt(e.actor_slot),
            opt(e.target_cluster)
        );
        let _ = f.write_all(line.as_bytes());
    }
}

/// `0x1324` 表演流：抽 dead_info → 内容级去重 → `pet_faint` 载荷（批 10 协议阵亡真值链）。
///
/// 大多数 `0x1324` 帧不含 dead_info（纯技能/特效表演）⇒ 空数组直接不发明不适用。
/// id 簇 ↔ 侧别映射假设与收敛路径见 `core/protocol-wire/src/faint.rs` 模块头（DBT-PROTO-011）。
/// 2026-12-02（实机假阵亡定因）：`dead_info` 的死者选择（`faint.rs:101` 同口径）。
///
/// `owner_id == 我方 playerId` ⇒ 死者 = `my_id`；否则死者 = `enemy_id`。
/// `my_pid` 未知（未判定/观战/二义）⇒ 回退旧行为（两 id 都送），保证不因身份未知丢死讯。
/// 返回候选簇（去重）；空 = 无可用 id（调用方留痕）。
fn process_perform(
    shared: &mut SharedParse,
    flow_key: Option<&FlowKey>,
    run_index: usize,
    t_wall: Option<u64>,
    payloads: &mut Vec<ProtocolFeedPayload>,
    proto_region: &[u8],
    // ★ ADR-423 D1：表演族 msg_type（0x1324 / 0x13f3 / 0x13fc）——容器与条目语义同构，
    // 由调用方传入用于计数/落盘命名；解析判据统一在 `extract_perform_*` 内部。
    msg_type: u16,
) {
    shared.perform_family_frames += 1;
    if msg_type == PREPLAY_MSG_TYPE {
        shared.preplay_hits_total += 1;
    } else if msg_type == PVP_PERFORM_MSG_TYPE {
        shared.pvp_perform_hits_total += 1;
    }
    // ADR-125 时长标定：每帧 `0x1324` 到达落 `[timing]` 行（我方锁招 → 结算下发的离线分析
    // 锚点）。帧钟缺失不落行；不在此新增计数——既有 dead_info 分支的取钟纪律（缺则计数不发）
    // 保持单点，防同一缺失帧双计账。
    // ★ ADR-423 D1：13f3/13fc **不计入**该标定（标定语料只认 0x1324，混入会污染时长基线）。
    if msg_type == PERFORM_MSG_TYPE {
        if let Some(t) = t_wall {
            log::info!("{}", perform_arrival_line(t));
            // ADR-135 P1-b：`0x1324` 到达 = 延迟窗口终点（我方锁招后首个）；无配对锁招时无副作用。
            shared.timing_summary.note_perform_arrival(t);
        }
    }
    if shared.battle_started_at_usec.is_none() {
        shared.battle_started_at_usec = t_wall;
    }
    // V19：表演族原始帧落盘（同 0x132c 口径，动作真值 f44 走查用）。
    // V53 二次修正（2026-10-01 用户纠正「晒太阳是我方/飞羽不是我方的」证伪 f2=caster 与
    // f2=target 两模型）：改为 **60 帧滚动落盘**（0x131a 同款）——此前只留最后一帧，
    // 施放/归属语义的离线对表（用户手动记录 = 金标准）无米下锅。ADR-081②：落盘常开。
    // ★ ADR-423 D1：按 msg_type 分文件（13f3 帧不再覆盖 1324 帧的离线语料）。
    {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static PERFORM_DUMP_SEQ: AtomicUsize = AtomicUsize::new(0);
        let seq = PERFORM_DUMP_SEQ.fetch_add(1, Ordering::Relaxed) % 60;
        if !proto_region.is_empty() {
            let path = crate::storage::temp_dir()
                .join(format!("loy_{msg_type:04x}_frame_{seq:02}.bin"));
            let _ = std::fs::write(&path, proto_region);
        }
    }
    // V34：表演事件（技能施放 et=1 / 伤害 et=4 / 阵亡 et=7）→ 技能使用真值来源。
    // ADR-102：同步块（et=4 伤害/血量、et=1 能量）也是缓存产出条件——此前仅 cast 非空
    // 才写缓存，伤害-only 帧（连击后续段/追打）永远到不了 TS 拉取通道。
    // ADR-104：效果事件（et=2/3 增益链）同放宽——效果-only 帧同样要进缓存。
    let mut perform_json: Option<String> = None;
    // ★ ADR-423 D1：本帧新增的实际伤害行（Some = 有变化，需要随载荷下发）。
    let mut damage_json: Option<String> = None;
    {
        let events = protocol_wire::extract_perform_events(proto_region, Some(msg_type));
        // ADR-198：`et=2 buff_change` 增量入账（含层数 / 剩余回合 / 分类 / 隐藏）。
        // 快照由 `process_packet` 在本帧末覆盖（增量先、快照后）。
        let buff_applied = shared.buff_ledger.apply_perform(&events);
        // ADR-423 D1：`et=4` → 施放级实际伤害账（单源聚合；浮窗技能格「上回合实际」的数据源）。
        // 回合提示取 `shared.last_turn`（无回合证据 = None，不猜），时刻取帧钟毫秒。
        let damage_records = protocol_wire::damage_ledger::frame_damage_records(
            &events,
            shared.last_turn,
            t_wall.map(|us| us / 1000),
        );
        for row in damage_records.iter() {
            log::info!(
                "[protocol-capture] 实际伤害：skill={:?} actor={:?} target={:?} damage={} hpAfter={:?} hits={} turn={:?}（msg={msg_type:#06x}）",
                row.skill_id,
                row.actor_slot,
                row.target_cluster,
                row.damage,
                row.hp_after,
                row.hits,
                row.round
            );
        }
        let damage_added = shared.damage_ledger.apply(damage_records);
        if damage_added > 0 {
            // ADR-444 D4.1：序列化时 join BattleTruth（身份/存活标签）；truth 缺席则仅原始行。
            let truth = crate::battle_truth_state::truth_clone();
            damage_json = Some(shared.damage_ledger.to_json_enriched(truth.as_ref()));
        }
        // ADR-423 D2：供给证据（et=37 供给/强制换入）= 机幕方舟模式判定的正向事实。
        if events.iter().any(|e| e.supply.is_some()) {
            shared.supply_seen = true;
        }
        // ADR-390：奉献层数累计（与 buff 账本同源事件、独立计数）——变化即发载荷；
        // target 为协议簇 id，侧别由前端按 roster/簇主证据映射（此处不猜）。
        let devotion_applied = shared.devotion_counter.apply_perform(&events);
        if devotion_applied > 0 {
            if let Some(t) = t_wall {
                payloads.push(ProtocolFeedPayload::devotion_state(
                    shared.devotion_counter.targets_json(),
                    t,
                    shared.last_turn,
                ));
            } else {
                // 帧钟缺失不发（纪律同 pet_faint：不填 0，L1-019）。
                log::info!(
                    "[protocol-capture] 奉献累计变化 {} 条但帧钟缺失，不发 devotion_state",
                    devotion_applied
                );
            }
        }
        if buff_applied > 0 {
            log::info!("[protocol-capture] buff 账本增量 {buff_applied} 条");
        }
        let casts: Vec<_> = events.iter().filter(|e| e.event_type == 1 && e.skill_id.is_some()).collect();
        let has_sync = events.iter().any(|e| !e.sync.is_empty());
        let has_effect = events.iter().any(|e| e.effect.is_some());
        // et=13 换人事件也要进账本（否则 B 级解析事件缺换人，训练只能回 raw）。
        let has_change = events.iter().any(|e| e.change.is_some());
        // ADR-260 P1：et=13 换人 → 出战证据（to_cluster→roster；from/to 均缺席则跳过）。
        for e in events.iter().filter_map(|e| e.change.as_ref()) {
            if let (Some(from), Some(to)) = (e.from_cluster, e.to_cluster) {
                if from != to {
                    crate::battle_truth_state::truth_on_switch(from, to, t_wall);
                }
            }
        }
        // 2026-10-20（F-166）：进化/数据更新携带技能栏（et=20/35）⇒ 同样要进缓存（面板 7 技真值）。
        let has_skill_bar = events.iter().any(|e| !e.skill_bar.is_empty());
        // ★ 2026-12-15：et=29 角色技 = 共鸣魔法施放（光合治愈 7010010 / 进化之力 7010070）——
        // 仅此一条事件的帧也要进缓存（TS 侧据此记录「该侧共鸣 ≠ 愿力强化」以排除敌方愿力格）。
        let has_role_skill = events.iter().any(|e| e.event_type == 29 && e.skill_id.is_some());
        if !casts.is_empty() || has_sync || has_effect || has_change || has_skill_bar || has_role_skill {
            if !casts.is_empty() {
                // ADR-260 P1：et=1 施放 → 出战证据（actor_slot=簇；最弱证据）。
                for e in casts.iter() {
                    if let Some(slot) = e.actor_slot {
                        crate::battle_truth_state::truth_on_cast(slot, t_wall);
                    }
                }
                append_intent_casts(run_index, shared.last_turn, t_wall, &casts);
                log::info!(
                    "[protocol-capture] 技能施放事件：{:?}",
                    casts
                        .iter()
                        .map(|e| (e.index, e.skill_id, e.actor_side, e.target_cluster))
                        .collect::<Vec<_>>()
                );
            }
            if has_sync {
                // ADR-102：伤害链留痕（伤害/溢出/剩余血逐段——对账与离线对表素材面）。
                for e in events.iter().filter(|e| !e.sync.is_empty()) {
                    log::info!(
                        "[protocol-capture] 同步块 et={} skill={:?} actor={:?} target={:?}：{:?}",
                        e.event_type,
                        e.skill_id,
                        e.actor_slot,
                        e.target_cluster,
                        e.sync
                            .iter()
                            .map(|s| (s.damage, s.overflow, s.hp_after, s.energy_delta, s.energy_after))
                            .collect::<Vec<_>>()
                    );
                }
                // ADR-452 S2-c：0x1324 的 hp_after 也喂 reducer（此前只有 0x131a battle_attr
                // 进 Rust；切快照读后 HP 不能等下一帧 creature）。簇→行解析失败不猜。
                for e in events.iter().filter(|e| !e.sync.is_empty()) {
                    for s in &e.sync {
                        if let (Some(target), Some(hp_after)) = (s.target, s.hp_after) {
                            crate::battle_truth_state::truth_on_hp(
                                target,
                                hp_after as i64,
                                None,
                                t_wall,
                            );
                        }
                    }
                }
            }
            if has_skill_bar {
                // ADR-260 P1：et=35/20 技能栏 → 账本（≥4 才覆盖；残面只留档）。
                for e in events.iter().filter(|e| !e.skill_bar.is_empty()) {
                    let ids: Vec<u64> = e.skill_bar.iter().map(|s| s.skill_id).collect();
                    if let Some(pet) = e.pet_id {
                        crate::battle_truth_state::truth_on_skill_bar(pet, &ids);
                    }
                }
                // 2026-10-20（F-166）：进化瞬间技能栏留痕（协议真值，替代视觉推断）。
                for e in events.iter().filter(|e| !e.skill_bar.is_empty()) {
                    log::info!(
                        "[protocol-capture] 技能栏更新 et={} pet={:?}：{:?}",
                        e.event_type,
                        e.pet_id,
                        e.skill_bar
                            .iter()
                            .map(|s| (s.skill_id, s.pos))
                            .collect::<Vec<_>>()
                    );
                }
            }
            if has_effect {
                // ADR-104：效果事件留痕（effect_id/变更类型/簇——对表素材面）。
                for e in events.iter().filter(|e| e.effect.is_some()) {
                    log::info!(
                        "[protocol-capture] 效果事件 et={} effect={:?}",
                        e.event_type, e.effect
                    );
                }
            }
            if has_role_skill {
                // ★ 2026-12-15：角色技/共鸣施放留痕（供 TS 敌方共鸣观测与复盘对表）。
                for e in events.iter().filter(|e| e.event_type == 29) {
                    log::info!(
                        "[protocol-capture] 角色技 et=29 skill={:?} actorSlot={:?} actorPlayerId={:?}",
                        e.skill_id,
                        e.actor_slot,
                        e.actor_player_id
                    );
                }
            }
            let json = protocol_wire::perform_events_json(&events);
            super::store_perform_events_cache(json.clone());
            perform_json = Some(json);
        }
    }
    // battle_ledger/v1：本帧表演事件（施放/伤害/效果）原值透传；无事件则只有 raw。
    // ADR-423 D1：附带 msg_type（1324/13f3/13fc 同构，回放时按来源可区分）。
    if let Some(json) = &perform_json {
        push_ledger_event(
            shared,
            "perform",
            serde_json::json!({ "events": json, "msgType": msg_type }),
        );
    }
    // ★ ADR-423 D1：实际伤害账变化 ⇒ 刷新消费缓存（浮窗技能格「实际」的唯一数据源）
    // + 账本留档。放在阵亡早退之前（伤害帧不必带 dead_info）。
    if let Some(json) = &damage_json {
        push_ledger_event(
            shared,
            "damage",
            serde_json::json!({ "ledger": json, "msgType": msg_type }),
        );
        super::store_damage_ledger_cache(json.clone());
    }
    let deaths = extract_perform_deaths(proto_region, Some(msg_type));
    if deaths.deaths.is_empty() {
        return; // 无 dead_info = 表演流常态：不猜不发（对账口径 = 含 dead 才计 hit）
    }
    // V46.1：dead_info 载荷 = (敌方Id, 我方Id, ownerId) 原始事实——谁是阵亡者由消费端
    // 以 ownerId 比对我方 playerId 判别（Rust 不持我方身份，不猜）。
    shared.perform_hits_total += 1;
    if let Some(flow_key) = flow_key {
        shared.note_flow_hit(flow_key, FlowHitKind::Perform);
    }
    let deaths_json = deaths.deaths_json();
    // 内容级去重：同一批 dead_info 的重复推送（表演流重放/多帧同内容）只发变化。
    if shared.perform_last_json.as_deref() == Some(deaths_json.as_str()) {
        return;
    }
    let Some(t_wall_usec) = t_wall else {
        shared.missing_wall_clock += 1;
        log::warn!(
            "[protocol-capture] {msg_type:#06x} 帧钟反查失败（run#{run_index}）——内部不变量破坏，本帧不发"
        );
        return;
    };
    shared.perform_last_json = Some(deaths_json.clone());
    shared.perform_emitted += 1;
    // ADR-260 P1 / ADR-452 S2-a：dead_info → 死亡证据（原始两端 id + owner/target_side）。
    // **宿主不选死者**：判别器二义时 reducer 只记 `deathUnconfirmed`，不再把两个 id 都送
    // `on_death`（旧行为会把击杀者/对侧参与宠也登记成亡）。
    for d in &deaths.deaths {
        let rule = match (d.owner_id, shared.my_player_id) {
            (Some(owner), Some(pid)) if owner == pid => "owner=我⇒校验我方",
            (Some(_), Some(_)) => "owner=敌⇒校验敌方",
            _ if d.target_side.is_some() => "owner/身份未知⇒target_side 段校验",
            _ => "无判别器⇒roster 侧别必须已知",
        };
        log::info!(
            "[protocol-capture] 死亡证据：killer={} dead={} owner_id={:?} myPid={:?} target_side={:?} 规则={}",
            d.killer_id,
            d.dead_id,
            d.owner_id,
            shared.my_player_id,
            d.target_side,
            rule
        );
        crate::battle_truth_state::truth_on_death_evidence(
            d.killer_id,
            d.dead_id,
            d.owner_id,
            shared.my_player_id,
            d.target_side,
            d.dead_type,
            t_wall,
        );
    }
    // ADR-229 D2：去重后阵亡帧时刻入 timing_v2 摘要（回合无关数组，离线按时间 join 回合段
    // ——强制回合研究连接键）。
    shared.timing_summary.note_faint(t_wall_usec);
    push_ledger_event(shared, "faint", serde_json::json!({ "deaths": deaths_json.clone() }));
    log::info!(
        "[protocol-capture] 协议阵亡观测：{} 条（turn_hint={:?}）",
        deaths.deaths.len(),
        shared.last_turn
    );
    payloads.push(ProtocolFeedPayload::pet_faint(
        deaths_json,
        t_wall_usec,
        shared.last_turn,
    ));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assistant_protocol_capture::ProtocolFeedKind;

    /// 2026-11-06 回归：`0x3bc` 去重判据的五个分支。
    ///
    /// 背景：上一版只覆盖「局中」，漏了「首发界面」⇒ 玩家在首发界面停留 21s 后
    /// 点确认，第三帧被当成第二个新局，显示会话/名单/回合全被清空（整局面板空）。
    #[test]
    fn starter_duplicate_rules_cover_pre_battle_window() {
        const MIN: u64 = NEW_BATTLE_STARTER_MIN_GAP_US;
        const MAX: u64 = NEW_BATTLE_STARTER_PRE_BATTLE_MAX_US;

        // ① 同界面刷新（5s）⇒ 重复
        assert_eq!(starter_frame_is_duplicate(true, 5_000_000, None, false), Some("同界面刷新"));
        // ② 首发界面停留 21s（本次回归点）⇒ 重复
        assert_eq!(starter_frame_is_duplicate(true, 21_000_000, None, false), Some("首发界面"));
        // ③ 局中同内容（已观测回合）⇒ 重复
        assert_eq!(starter_frame_is_duplicate(true, 30_000_000, Some(3), false), Some("局中"));
        // ④ 上一局已结算 ⇒ 允许新局
        assert_eq!(starter_frame_is_duplicate(true, 30_000_000, None, true), None);
        // ⑤ 超过 10min 兜底 ⇒ 允许新局（防异常退出后永久吞掉同队新局）
        assert_eq!(starter_frame_is_duplicate(true, MAX + 1, Some(3), false), None);
        // ⑥ 名单内容变化 ⇒ 永远新局
        assert_eq!(starter_frame_is_duplicate(false, 1_000_000, Some(3), false), None);
        let _ = MIN;
    }

    const FLOW_SRC: [u8; 4] = [10, 0, 0, 2]; // 服务端
    const FLOW_DST: [u8; 4] = [10, 0, 0, 1]; // 客户端（c2s 锚）

    /// 造一个 BE21 帧（be21::tests 同款结构：magic 2B + 未定性 4B + cmd@6 + seq@9 +
    /// hdr_len@13 + body_len@17 = 21B 固定头，随后 header_extra + body）。
    fn be21_frame(cmd: u16, seq: u32, header_extra: &[u8], body: &[u8]) -> Vec<u8> {
        let hdr_len = (21 + header_extra.len()) as u32;
        let mut frame = Vec::new();
        frame.extend_from_slice(b"\x33\x66");
        frame.extend_from_slice(&[0x00, 0x0b, 0x00, 0x0b]);
        frame.extend_from_slice(&cmd.to_be_bytes());
        frame.push(0x00);
        frame.extend_from_slice(&seq.to_be_bytes());
        frame.extend_from_slice(&hdr_len.to_be_bytes());
        frame.extend_from_slice(&(body.len() as u32).to_be_bytes());
        frame.extend_from_slice(header_extra);
        frame.extend_from_slice(body);
        frame
    }

    /// 造一个 s2c 方向的 TCP 段（FLOW_SRC→FLOW_DST，即锚判定后的 S2c 流）。
    fn seg(seq: u32, payload: &[u8], ts_usec: u64) -> TcpSegment {
        TcpSegment {
            ts_usec,
            src: protocol_wire::ipv4_addr(FLOW_SRC),
            dst: protocol_wire::ipv4_addr(FLOW_DST),
            src_port: super::super::PROTOCOL_PORT,
            dst_port: 50000,
            seq,
            ack: 0,
            flags: 0x18,
            payload: payload.to_vec(),
        }
    }

    fn ack_seg(seq: u32, key: &[u8; 16], ts_usec: u64) -> TcpSegment {
        // 0x1002：key 位于 header_extra[2..18]
        let mut extra = vec![0xAA, 0xBB];
        extra.extend_from_slice(key);
        seg(seq, &be21_frame(be21::CMD_ACK, 1, &extra, b"payload"), ts_usec)
    }

    #[test]
    fn key_adoption_and_missing_state_suggestion() {
        let mut pipeline = ProtocolPipeline::new();
        // 采钥前：key_missing 降级
        let (status, reason) = pipeline.status_suggestion();
        assert_eq!(status, CaptureStatus::Degraded);
        assert_eq!(reason.as_deref(), Some(KEY_MISSING_REASON));

        // 0x1002 到达 ⇒ 采钥 + 锚 = 接收侧 IP + 状态转 running
        let key = *b"0123456789abcdef";
        pipeline.ingest(&[ack_seg(100, &key, 1)]);
        assert!(pipeline.key_ready());
        let (status, reason) = pipeline.status_suggestion();
        assert_eq!(status, CaptureStatus::Running);
        assert!(reason.is_none());

        // 同 key 重复（重传）不重复计采钥
        pipeline.ingest(&[ack_seg(200, &key, 2)]);
        assert_eq!(pipeline.reconciliation().0, Some(key));
        assert_eq!(pipeline.stats_line().contains("key_adoptions=1"), true);
    }

    #[test]
    fn bad_ack_key_is_not_adopted() {
        let mut pipeline = ProtocolPipeline::new();
        // header_extra 不足 18 字节 ⇒ session_key None ⇒ 不采（不猜）
        let mut extra = vec![0xAA, 0xBB];
        extra.extend_from_slice(b"short");
        pipeline.ingest(&[seg(100, &be21_frame(be21::CMD_ACK, 1, &extra, b"x"), 1)]);
        assert!(!pipeline.key_ready());
        assert_eq!(pipeline.status_suggestion().0, CaptureStatus::Degraded);
    }

    #[test]
    fn decrypt_fail_threshold_triggers_degraded_and_recovery() {
        let mut pipeline = ProtocolPipeline::new();
        let key = *b"0123456789abcdef";
        // 不可解密体 = **长度形态非法**（decrypt_body 的 Ok(None) 纯长度判定：
        // body<32 或 (len-16)%16≠0；40B ⇒ (40-16)%16=8≠0），与字节内容无关，确定性成立。
        // ACK 段先入，随后 DATA 段**按实际帧长连续排布**（有缺口会滞留 pending，不参与扫描）
        let ack = ack_seg(0, &key, 1);
        let mut seq_next = ack.payload.len() as u32;
        pipeline.ingest(&[ack]);
        assert_eq!(pipeline.status_suggestion().0, CaptureStatus::Running);

        // 连续不可解密 DATA 帧未到阈值：仍 running
        let mut pre: Vec<TcpSegment> = Vec::new();
        for i in 0..DECRYPT_FAIL_THRESHOLD - 1 {
            let frame = be21_frame(be21::CMD_DATA, 2, &[], &vec![0x5Au8; 40]);
            pre.push(seg(seq_next, &frame, 10 + i as u64));
            seq_next += frame.len() as u32;
        }
        pipeline.ingest(&pre);
        assert_eq!(pipeline.status_suggestion().0, CaptureStatus::Running);

        // 第 32 个连续失败 ⇒ V45 采钥自愈：**清钥回 key_missing**（计数器随清零）⇒ 降级原因
        // = KEY_MISSING（DECRYPT_FAIL 只在「持钥但连续失败」的瞬态可见——清钥即回「未捕获」态）。
        // V50 修正断言：旧断言（DECRYPT_FAIL_REASON）是 V45 自愈落地前的语义，此后该测试
        // 一直存量红（2026-09-28 掉线韧性批核实 HEAD 同红，非本批回归，此处按现行语义修正）。
        let last = be21_frame(be21::CMD_DATA, 2, &[], &vec![0x5Au8; 40]);
        pipeline.ingest(&[seg(seq_next, &last, 99)]);
        let (status, reason) = pipeline.status_suggestion();
        assert_eq!(status, CaptureStatus::Degraded);
        assert_eq!(reason.as_deref(), Some(KEY_MISSING_REASON));
        assert!(!pipeline.key_ready()); // 自愈已清钥（下一个 0x1002 重采 = 恢复路径）

        // 新对局密钥到达（**新连接 = 新流**，同流 seq=0 会被判旧重传丢弃）⇒ 采钥 + 恢复 running
        let new_key = *b"fedcba9876543210";
        let mut new_conn = ack_seg(0, &new_key, 200);
        new_conn.src_port = 8196;
        pipeline.ingest(&[new_conn]);
        let (status, reason) = pipeline.status_suggestion();
        assert_eq!(status, CaptureStatus::Running);
        assert!(reason.is_none());
        assert_eq!(pipeline.reconciliation().0, Some(new_key));
    }

    #[test]
    fn batch_splitting_produces_identical_results() {
        // 同一段序列：单批喂入 vs 逐段喂入（极端批切边界）⇒ 产出与内部计数完全一致
        // DATA 体长 40B = 形态非法（(40-16)%16≠0）⇒ 确定性计入不可解密。
        let key = *b"0123456789abcdef";
        let ack = ack_seg(0, &key, 1);
        let mut seq_next = ack.payload.len() as u32;
        let mut segments: Vec<TcpSegment> = vec![ack];
        for i in 0..20u32 {
            let frame = be21_frame(be21::CMD_DATA, 2, &[], &vec![0x5Au8; 40]);
            segments.push(seg(seq_next, &frame, 10 + i as u64));
            seq_next += frame.len() as u32;
        }

        let mut single = ProtocolPipeline::new();
        let single_out = single.ingest(&segments);

        let mut stepped = ProtocolPipeline::new();
        let mut stepped_out = Vec::new();
        for s in &segments {
            stepped_out.extend(stepped.ingest(std::slice::from_ref(s)));
        }

        assert_eq!(single.reconciliation(), stepped.reconciliation());
        assert_eq!(single_out, stepped_out);
        assert_eq!(single_out.len(), 0); // 无 0x1316 ⇒ 无载荷
        assert_eq!(single.reconciliation().2, 20); // 20 个不可解密 DATA 帧
    }

    #[test]
    fn be21_packet_straddling_batch_boundary_is_not_lost() {
        // BE21 帧跨批到达：帧头在上一批、帧体在下一批 ⇒ 停点续扫后仍切出同一帧
        let key = *b"0123456789abcdef";
        let frame = be21_frame(be21::CMD_ACK, 1, &[0xAA, 0xBB].into_iter().chain(key).collect::<Vec<u8>>(), b"payload");
        let (head, tail) = frame.split_at(frame.len() / 2);
        let mut pipeline = ProtocolPipeline::new();
        let out1 = pipeline.ingest(&[seg(0, head, 1)]);
        assert!(out1.is_empty());
        assert!(!pipeline.key_ready(), "半帧不应采钥");
        pipeline.ingest(&[seg(head.len() as u32, tail, 2)]);
        assert!(pipeline.key_ready(), "续扫后应采钥");
    }

    // ---- 0x131a 回合观测（E-15）：合成加密帧端到端（语料的 0x131a 全在无钥局，无法经
    //      真实 pcap 走到该分支——确定性覆盖靠本测试，live 实测归 T-1/M1） ----

    mod turn_frame {
        use aes::Aes128;
        use cipher::{BlockEncrypt, KeyInit};

        /// 测试专用 CBC 加密（`crypto::decrypt_body` 的互逆：IV 内嵌 body 前 16B，
        /// 无填充语义——明文须自行补齐到 16 倍数）。仅测试用，禁进生产路径。
        pub(super) fn cbc_encrypt(key: &[u8; 16], iv: &[u8; 16], plaintext: &[u8]) -> Vec<u8> {
            assert_eq!(plaintext.len() % 16, 0, "测试明文须自行补齐到 16 倍数");
            let enc = Aes128::new(key.into());
            let mut body = iv.to_vec();
            let mut prev = *iv;
            for chunk in plaintext.chunks(16) {
                let mut buf = [0u8; 16];
                for (dst, (src, mask)) in buf.iter_mut().zip(chunk.iter().zip(prev.iter())) {
                    *dst = src ^ mask;
                }
                let mut block = cipher::Block::<Aes128>::clone_from_slice(&buf);
                enc.encrypt_block(&mut block);
                prev.copy_from_slice(block.as_slice());
                body.extend_from_slice(block.as_slice());
            }
            body
        }

        /// 手造 protobuf：`f2 bytes { f2 varint <turn> }`（实测锚点字段路径与编码——f2 为
        /// length-delimited，2026-09-21 gameplay_2 字节验证，turn.rs 同构）。
        fn turn_proto(turn: u32) -> Vec<u8> {
            let mut inner = vec![(2u8 << 3) | 0]; // f2 varint tag
            inner.push((turn & 0x7F) as u8); // 值（测试用单字节值域）
            let mut payload = vec![(2u8 << 3) | 2]; // f2 length-delimited tag
            payload.push(inner.len() as u8);
            payload.extend_from_slice(&inner);
            payload
        }

        /// 造一帧 s2c 方向的 `0x131a` 加密 DATA 段（tgcp 10B 头 + proto + 补齐 + tsf4g trailer）。
        pub(super) fn turn_data_seg(
            key: &[u8; 16],
            seq: u32,
            turn: u32,
            ts_usec: u64,
        ) -> super::TcpSegment {
            let mut plaintext = vec![0u8; 10];
            plaintext[2..4].copy_from_slice(&0x131Au16.to_be_bytes());
            plaintext[4..6].copy_from_slice(&[0x55, 0xAA]);
            plaintext.extend_from_slice(&turn_proto(turn));
            while (plaintext.len() + 6) % 16 != 0 {
                plaintext.push(0);
            }
            plaintext.extend_from_slice(b"tsf4g\x00");
            let body = cbc_encrypt(key, &[0u8; 16], &plaintext);
            let frame = super::be21_frame(super::be21::CMD_DATA, 2, &[], &body);
            super::seg(seq, &frame, ts_usec)
        }

        /// 造一帧任意 msg_type 的空载荷加密 DATA 段（timing 冒烟用：到达时刻先于内容解析，
        /// 空载荷 ⇒ describe=「未识别动作」，时刻事实仍入账）。
        pub(super) fn plain_data_seg(
            key: &[u8; 16],
            seq: u32,
            msg_type: u16,
            ts_usec: u64,
            proto: &[u8],
        ) -> super::TcpSegment {
            let mut plaintext = vec![0u8; 10];
            plaintext[2..4].copy_from_slice(&msg_type.to_be_bytes());
            plaintext[4..6].copy_from_slice(&[0x55, 0xAA]);
            plaintext.extend_from_slice(proto);
            while (plaintext.len() + 6) % 16 != 0 {
                plaintext.push(0);
            }
            plaintext.extend_from_slice(b"tsf4g\x00");
            let body = cbc_encrypt(key, &[0u8; 16], &plaintext);
            let frame = super::be21_frame(super::be21::CMD_DATA, 2, &[], &body);
            super::seg(seq, &frame, ts_usec)
        }

        /// 造一帧最小 `0x3bc` 首发名单段（`f1{ f7{ f2{ f3:"测试精灵" } } }`——
        /// `extract_starter_lineup` 的最小通过载荷：我方 ≥1 只可打印名）。
        pub(super) fn starter_data_seg(key: &[u8; 16], seq: u32, ts_usec: u64) -> super::TcpSegment {
            starter_data_seg_named(key, seq, ts_usec, "测试精灵")
        }

        /// 同 [`starter_data_seg`] 但名单内容可指定——跨局回归用「同内容 0x3bc」判新局
        /// （同队连打 = 新局名单与上一局完全一致，真实场景高频形态）需要可控内容。
        pub(super) fn starter_data_seg_named(
            key: &[u8; 16],
            seq: u32,
            ts_usec: u64,
            pet_name: &str,
        ) -> super::TcpSegment {
            fn bytes_field(field: u32, value: &[u8]) -> Vec<u8> {
                let mut out = vec![(field << 3) as u8 | 2];
                out.push(value.len() as u8);
                out.extend_from_slice(value);
                out
            }
            let name = bytes_field(3, pet_name.as_bytes());
            let pet = bytes_field(2, &name);
            let member = bytes_field(7, &pet);
            let root = bytes_field(1, &member);
            let mut plaintext = vec![0u8; 10];
            plaintext[2..4].copy_from_slice(&0x03BCu16.to_be_bytes());
            plaintext[4..6].copy_from_slice(&[0x55, 0xAA]);
            plaintext.extend_from_slice(&root);
            while (plaintext.len() + 6) % 16 != 0 {
                plaintext.push(0);
            }
            plaintext.extend_from_slice(b"tsf4g\x00");
            let body = cbc_encrypt(key, &[0u8; 16], &plaintext);
            let frame = super::be21_frame(super::be21::CMD_DATA, 2, &[], &body);
            super::seg(seq, &frame, ts_usec)
        }
    }

    #[test]
    fn turn_observation_value_dedup_and_lineup_attachment() {
        let key = *b"0123456789abcdef";
        let mut pipeline = ProtocolPipeline::new();
        let ack = ack_seg(0, &key, 1);
        let mut seq_next = ack.payload.len() as u32;
        pipeline.ingest(&[ack]);
        assert!(pipeline.key_ready());

        // turn=3 首见 ⇒ 产出 1 条 turn_observation；重复确认（同值）⇒ 不再产出
        let seg3 = turn_frame::turn_data_seg(&key, seq_next, 3, 10);
        seq_next += seg3.payload.len() as u32;
        let out = pipeline.ingest(&[seg3]);
        assert_eq!(out.len(), 1, "首见回合观测应产出");
        assert_eq!(out[0].kind, ProtocolFeedKind::TurnObservation);
        assert_eq!(out[0].turn_hint, Some(3));
        assert_eq!(out[0].t_wall_usec, Some(10));
        assert_eq!(out[0].my_whitelist_json, None);

        let seg3b = turn_frame::turn_data_seg(&key, seq_next, 3, 20);
        seq_next += seg3b.payload.len() as u32;
        let out = pipeline.ingest(&[seg3b]);
        assert_eq!(out.len(), 0, "双方各确认一次的重复值不得重复产出");

        let out = pipeline.ingest(&[turn_frame::turn_data_seg(&key, seq_next, 4, 30)]);
        assert_eq!(out.len(), 1, "值变化应再产出");
        assert_eq!(out[0].turn_hint, Some(4));
        assert_eq!(pipeline.turn_reconciliation(), (3, 2), "命中 3 / 去重后产出 2");

        // 新对局（新 key）⇒ last_turn 复位，新局 turn=1 必须能产出（值级去重不得跨局）
        let new_key = *b"fedcba9876543210";
        let mut new_conn = ack_seg(0, &new_key, 200);
        new_conn.src_port = 8196;
        let new_conn_seq_next = new_conn.payload.len() as u32;
        pipeline.ingest(&[new_conn]);
        let mut seg1 = turn_frame::turn_data_seg(&new_key, new_conn_seq_next, 1, 210);
        seg1.src_port = 8196; // 与新局 ACK 同流（默认 8195 是旧局流，seq 会被判重传吞掉）
        let out = pipeline.ingest(&[seg1]);
        assert_eq!(out.len(), 1, "新对局 turn=1 不得被旧局观测吞掉");
        assert_eq!(out[0].turn_hint, Some(1));
    }

    #[test]
    fn turn_timing_probe_resets_on_3bc_new_battle_not_on_rekey() {
        let key = *b"0123456789abcdef";
        let mut pipeline = ProtocolPipeline::new();
        let ack = ack_seg(0, &key, 1);
        let mut seq_next = ack.payload.len() as u32;
        pipeline.ingest(&[ack]);

        // 首见：idx=1（供离线分析取「同值首次到达」锚点）
        let seg3 = turn_frame::turn_data_seg(&key, seq_next, 3, 10);
        seq_next += seg3.payload.len() as u32;
        pipeline.ingest(&[seg3]);
        let state = pipeline.timing_state().expect("首见到达应落探针状态");
        assert_eq!((state.turn, state.first_t_usec, state.arrivals), (3, 10, 1));

        // 同值重复到达（「双方各确认一次」假设）：idx=2 且保留间隔——旧实现此帧在取钟前
        // 早退，时间戳永久丢失（ADR-125 补的第二只洞）
        let seg3b = turn_frame::turn_data_seg(&key, seq_next, 3, 20);
        seq_next += seg3b.payload.len() as u32;
        pipeline.ingest(&[seg3b]);
        let state = pipeline.timing_state().expect("重复到达应累计 idx");
        assert_eq!((state.turn, state.first_t_usec, state.arrivals), (3, 10, 2));

        // 同流换钥：ADR-229 D1 起**不再复位**——换钥≠对局边界，对局中途掉线重连会重发
        // 0x1002 但不发 0x3bc（在此复位会误清当前局累计）。
        let new_key = *b"fedcba9876543210";
        let ack2 = ack_seg(seq_next, &new_key, 30);
        seq_next += ack2.payload.len() as u32;
        pipeline.ingest(&[ack2]);
        assert_eq!(
            pipeline.timing_state().map(|s| s.turn),
            Some(3),
            "换钥后探针应保留（重连场景当前局累计不得误清）"
        );

        // 0x3bc 新对局纪元（F-61 块）⇒ 探针+摘要复位：新局首值恰与旧局末值相同（3）不得伪判重复
        // （DBT-PROTO-031：同钥连打不换钥曾致 turns[] 跨局携带旧值）。
        let starter = turn_frame::starter_data_seg(&new_key, seq_next, 35);
        seq_next += starter.payload.len() as u32;
        pipeline.ingest(&[starter]);
        assert_eq!(pipeline.timing_state(), None, "0x3bc 新对局后探针应复位");

        let seg3_new = turn_frame::turn_data_seg(&new_key, seq_next, 3, 40);
        pipeline.ingest(&[seg3_new]);
        let state = pipeline.timing_state().expect("新局首见应重新计数");
        assert_eq!((state.turn, state.first_t_usec, state.arrivals), (3, 40, 1));
    }

    /// 2026-11-10 跨局回归（实机 assistant.log 实锤锚点：2026-11-09 18:02:29 / 2026-11-10
    /// 10:14:25 两条「陈旧回合观测丢弃」）：
    ///
    /// **同钥连打第二局（进程不重启、0x1002 不重发）回合事件必须全量转发**——旧实现
    /// `last_turn` 只在 0x1002 换钥分支复位，0x3bc 新对局纪元不复位 ⇒
    /// ①新局 turn=1 恰与旧局末值同号时被值级去重吞掉；
    /// ②旧局末值随新局 starter_lineup/lineup_whitelist/pet_faint 载荷 `turn_hint` 下发。
    #[test]
    fn cross_battle_first_turn_not_swallowed_when_same_value_as_previous_battle_end() {
        let key = *b"0123456789abcdef";
        let mut pipeline = ProtocolPipeline::new();
        let ack = ack_seg(0, &key, 1);
        let mut seq_next = ack.payload.len() as u32;
        pipeline.ingest(&[ack]);

        // ── 第一局：0x3bc（t=1s）→ turn=1（t=30s）后整局结束（秒投 / 速败局，局止于 1）──
        let starter1 = turn_frame::starter_data_seg(&key, seq_next, 1_000_000);
        seq_next += starter1.payload.len() as u32;
        let out = pipeline.ingest(&[starter1]);
        assert_eq!(out.len(), 1, "首发帧应产出 starter_lineup");
        assert_eq!(out[0].kind, ProtocolFeedKind::StarterLineup);
        assert_eq!(out[0].turn_hint, None, "首局尚未观测回合，载荷不带 turn_hint");
        let seg1 = turn_frame::turn_data_seg(&key, seq_next, 1, 30_000_000);
        seq_next += seg1.payload.len() as u32;
        let out = pipeline.ingest(&[seg1]);
        assert_eq!(out.len(), 1, "第一局 turn=1 应产出");
        assert_eq!(out[0].turn_hint, Some(1));
        assert_eq!(pipeline.shared.cap_turn_frames, 1, "第一局本局回合帧计数");

        // ── 第二局（同钥、同名单、不重启）：0x3bc 间隔 >10min 兜底 ⇒ 判新局纪元 ──
        // （单测无账本 ⇒ ledger_closed 恒 false，走「异常退出超 10min 允许新局」分支——
        // 实机早晚两局间隔远超 10min，同一判据路径。）
        let starter2 = turn_frame::starter_data_seg_named(&key, seq_next, 700_000_000, "测试精灵");
        seq_next += starter2.payload.len() as u32;
        let out = pipeline.ingest(&[starter2]);
        assert_eq!(out.len(), 1, "同内容但跨局（>10min）的 0x3bc 应按新对局处理");
        // ★ ADR-459 D4：能力矩阵拿 `cap_turn_frames` 当「本局回合帧数」——0x3bc 必须归零，
        // 否则新局开局即被上一局帧数判成 turn_stream_active（军师误放行）。
        assert_eq!(
            pipeline.shared.cap_turn_frames, 0,
            "新局 0x3bc 后本局回合帧计数必须归零"
        );
        // 回归点②：新局首发载荷不得携带上一局末值 turn_hint=1（旧实现此处 = Some(1)）。
        assert_eq!(
            out[0].turn_hint,
            None,
            "新对局纪元后 starter_lineup 不得携带上一局 turn_hint"
        );

        // 回归点①：新局 turn=1 与旧局末值同号 ⇒ 必须产出（旧实现被值级去重吞掉）。
        let seg1_new = turn_frame::turn_data_seg(&key, seq_next, 1, 730_000_000);
        seq_next += seg1_new.payload.len() as u32;
        let out = pipeline.ingest(&[seg1_new]);
        assert_eq!(out.len(), 1, "跨局同号 turn=1 不得被上一局末值吞掉");
        assert_eq!(out[0].kind, ProtocolFeedKind::TurnObservation);
        assert_eq!(out[0].turn_hint, Some(1));
        assert_eq!(pipeline.shared.cap_turn_frames, 1, "新局重新起算，不带上一局帧数");
        assert_eq!(
            pipeline.turn_reconciliation(),
            (2, 2),
            "命中 2 / 去重后产出 2（两局各 1，跨局不得吞）"
        );
    }

    /// 验收主场景：第一局回合事件全转发 + 第二局（不重启）回合事件全转发——
    /// 两局各 5 回合、每值两次到达（模拟「双方各确认一次」），第二局完整 [1..=5]。
    #[test]
    fn cross_battle_turn_stream_fully_forwarded_in_second_battle_without_restart() {
        let key = *b"0123456789abcdef";
        let mut pipeline = ProtocolPipeline::new();
        let ack = ack_seg(0, &key, 1);
        let mut seq_next = ack.payload.len() as u32;
        pipeline.ingest(&[ack]);

        // 喂入一整局（0x3bc + turns 1..=5，每值首达 + 重复达），收集 turn_observation 值序。
        let mut feed_battle = |pipeline: &mut ProtocolPipeline,
                               seq_next: &mut u32,
                               starter_t: u64,
                               first_turn_t: u64| {
            let starter = turn_frame::starter_data_seg(&key, *seq_next, starter_t);
            *seq_next += starter.payload.len() as u32;
            let mut turns: Vec<u32> = Vec::new();
            pipeline.ingest(&[starter]); // starter_lineup 载荷（值序断言只看回合观测）
            for i in 1..=5u32 {
                let t = first_turn_t + (i as u64 - 1) * 20_000_000;
                let seg = turn_frame::turn_data_seg(&key, *seq_next, i, t);
                *seq_next += seg.payload.len() as u32;
                for payload in pipeline.ingest(&[seg]) {
                    if payload.kind == ProtocolFeedKind::TurnObservation {
                        turns.push(payload.turn_hint.expect("turn_observation 必带 turn_hint"));
                    }
                }
                // 同值重复到达（双方各确认一次）：不产出（值级去重），但要如实喂入。
                let seg_dup = turn_frame::turn_data_seg(&key, *seq_next, i, t + 3_000_000);
                *seq_next += seg_dup.payload.len() as u32;
                pipeline.ingest(&[seg_dup]);
            }
            turns
        };

        let battle1 = feed_battle(&mut pipeline, &mut seq_next, 1_000_000, 30_000_000);
        assert_eq!(battle1, vec![1, 2, 3, 4, 5], "第一局回合事件全转发");
        // 同队连打：第二局名单与第一局完全一致、进程不重启、密钥不换（同 key 同流）。
        let battle2 = feed_battle(&mut pipeline, &mut seq_next, 700_000_000, 730_000_000);
        assert_eq!(battle2, vec![1, 2, 3, 4, 5], "第二局（不重启）回合事件全转发");
        assert_eq!(
            pipeline.turn_reconciliation(),
            (20, 10),
            "命中 20（10 值 × 双方确认 2 次）/ 值级去重后产出 10"
        );
    }

    /// 回归点②单列（2026-11-10 10:14:25 实锤同形）：上一局打到 turn=11，新局 0x3bc 后的
    /// 载荷（starter_lineup；lineup_whitelist / pet_faint 同源 `shared.last_turn`）不得再
    /// 携带 11——旧实现此处 = Some(11)，靠 TS F-56 的「10s 窗内 >6 丢弃」硬挡，≤6 旧值
    /// 无任何防护，须在源头（Rust 载荷装配）清零。
    #[test]
    fn new_battle_payloads_do_not_carry_previous_battle_turn_hint() {
        let key = *b"0123456789abcdef";
        let mut pipeline = ProtocolPipeline::new();
        let ack = ack_seg(0, &key, 1);
        let mut seq_next = ack.payload.len() as u32;
        pipeline.ingest(&[ack]);

        // 第一局打到 turn=11（时间戳 20s/回合，止于 t=230s）。
        for i in 1..=11u32 {
            let seg = turn_frame::turn_data_seg(&key, seq_next, i, 10_000_000 + i as u64 * 20_000_000);
            seq_next += seg.payload.len() as u32;
            pipeline.ingest(&[seg]);
        }
        // 第二局（同钥、同名单、>10min 兜底判新局）：首发载荷 turn_hint 必须 None。
        let starter2 = turn_frame::starter_data_seg_named(&key, seq_next, 950_000_000, "测试精灵");
        seq_next += starter2.payload.len() as u32;
        let out = pipeline.ingest(&[starter2]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].kind, ProtocolFeedKind::StarterLineup);
        assert_eq!(
            out[0].turn_hint,
            None,
            "上一局末值 11 不得随新局首发载荷下发（10:14:25 实锤回归）"
        );
        // 新局自己的第一观测照常转发，且带的是新局值。
        let seg1 = turn_frame::turn_data_seg(&key, seq_next, 1, 980_000_000);
        let out = pipeline.ingest(&[seg1]);
        assert_eq!(out.len(), 1, "新局 turn=1 应产出");
        assert_eq!(out[0].turn_hint, Some(1));
    }

    #[test]
    fn timing_summary_v2_accumulates_within_battle_via_pipeline() {
        // ADR-229 D2 冒烟：0x131a 首达/重复 → 0x1322 宣告 → 0x1324 首达 全链入 timing_v2 摘要。
        let key = *b"0123456789abcdef";
        let mut pipeline = ProtocolPipeline::new();
        let ack = ack_seg(0, &key, 1);
        let mut seq_next = ack.payload.len() as u32;
        pipeline.ingest(&[ack]);

        let seg1 = turn_frame::turn_data_seg(&key, seq_next, 1, 1_000_000);
        seq_next += seg1.payload.len() as u32;
        pipeline.ingest(&[seg1]);
        // 0x1322 宣告（最小载荷：无动作体 ⇒ describe=指令同步，时刻仍入账——解析结果
        // 不吞时间事实）。2026-11-14 起空帧不再标「未识别动作」（那是协议心跳不是解码失败）。
        let announce = turn_frame::plain_data_seg(&key, seq_next, 0x1322, 1_500_000, &[]);
        seq_next += announce.payload.len() as u32;
        pipeline.ingest(&[announce]);
        let json = pipeline.timing_summary_json();
        assert!(
            json.contains("\"schema\":\"timing_v2\""),
            "v2 摘要应缓存: {json}"
        );
        assert!(
            json.contains("\"t131aMs\":[1000]") && json.contains("\"d\":\"指令同步\""),
            "首达与宣告入账: {json}"
        );
    }

    // ---- ADR-288 §八：PVE 野怪卡（夹具 = 2026-11-05 实抓裁剪，只含野怪 creature + state.f6）----

    const WILD_NORMAL_1316: &[u8] =
        include_bytes!("../../../../core/protocol-wire/tests/fixtures/wild_1316_normal.bin");
    const WILD_ENCOUNTER_1316: &[u8] =
        include_bytes!("../../../../core/protocol-wire/tests/fixtures/wild_1316_encounter.bin");
    const WILD_REVEALED_131A: &[u8] =
        include_bytes!("../../../../core/protocol-wire/tests/fixtures/wild_131a_encounter_revealed.bin");

    /// 采钥后依次投喂 `(msg_type, proto)` 帧，返回全部 `wild_encounter` 的 JSON。
    fn wild_feed(frames: &[(u16, &[u8])]) -> Vec<serde_json::Value> {
        let key = *b"0123456789abcdef";
        let mut pipeline = ProtocolPipeline::new();
        let ack = ack_seg(0, &key, 1);
        let mut seq_next = ack.payload.len() as u32;
        pipeline.ingest(&[ack]);
        let mut out = Vec::new();
        for (index, (msg_type, proto)) in frames.iter().enumerate() {
            let segment =
                turn_frame::plain_data_seg(&key, seq_next, *msg_type, 1_000 * (index as u64 + 1), proto);
            seq_next += segment.payload.len() as u32;
            for payload in pipeline.ingest(&[segment]) {
                if payload.kind == ProtocolFeedKind::WildEncounter {
                    let json = payload.wild_units_json.expect("wild_encounter 必带 JSON");
                    out.push(serde_json::from_str(&json).expect("合法 JSON"));
                }
            }
        }
        out
    }

    // ── ADR-468：fallback_1316 兜底开局边界（H1 真值表；复用 wild_feed 的握手/分段形态）──

    /// 真 `0x1316` 开局阵容夹具（protocol-wire 既有 fixture；`extract_lineup_creatures`
    /// applicable 且我方 ≥1 名）。
    const LINEUP_1316: &[u8] =
        include_bytes!("../../../../core/protocol-wire/tests/fixtures/1316_lineup_20260921_1400.bin");

    /// 喂帧并收集 FallbackStarter 载荷（与 wild_feed 同款握手 + plain_data_seg 分段）。
    fn fallback_feed(
        pipeline: &mut ProtocolPipeline,
        key: &[u8; 16],
        seq_next: &mut u32,
        ts_base: u64,
        frames: &[(u16, &[u8])],
    ) -> Vec<ProtocolFeedPayload> {
        let mut out = Vec::new();
        for (index, (msg_type, proto)) in frames.iter().enumerate() {
            let segment =
                turn_frame::plain_data_seg(key, *seq_next, *msg_type, ts_base + 1_000 * (index as u64 + 1), proto);
            *seq_next += segment.payload.len() as u32;
            for payload in pipeline.ingest(&[segment]) {
                if payload.kind == ProtocolFeedKind::FallbackStarter {
                    out.push(payload);
                }
            }
        }
        out
    }

    fn fallback_pipeline() -> (ProtocolPipeline, [u8; 16], u32) {
        let key = *b"0123456789abcdef";
        let mut pipeline = ProtocolPipeline::new();
        let ack = ack_seg(0, &key, 1);
        let seq_next = ack.payload.len() as u32;
        pipeline.ingest(&[ack]);
        (pipeline, key, seq_next)
    }

    #[test]
    fn fallback_starter_fires_on_session_first_1316_without_03bc() {
        // ADR-468 三审：触发写 SEED_CACHE/SEED_EPOCH 全局量 ⇒ 取跨模块测试锁（消并行互踩）。
        let _seed_lock = super::super::seed_cache_test_lock();
        let (mut pipeline, key, mut seq_next) = fallback_pipeline();
        let out = fallback_feed(&mut pipeline, &key, &mut seq_next, 1_000, &[(0x1316, LINEUP_1316)]);
        assert_eq!(out.len(), 1, "会话首局（语境③）：0x1316 兜底开局触发一次");
        assert!(pipeline.shared.fallback_boundary_emitted, "每局一次标志置位");
        assert_eq!(pipeline.shared.last_turn, None, "D3：清 last_turn（封回合回归双触发）");
    }

    #[test]
    fn fallback_starter_once_per_battle_and_suppressed_by_starter() {
        // ADR-468 三审：触发写 SEED_CACHE/SEED_EPOCH 全局量 ⇒ 取跨模块测试锁（消并行互踩）。
        let _seed_lock = super::super::seed_cache_test_lock();
        let (mut pipeline, key, mut seq_next) = fallback_pipeline();
        let out = fallback_feed(&mut pipeline, &key, &mut seq_next, 1_000, &[(0x1316, LINEUP_1316)]);
        assert_eq!(out.len(), 1);
        // 同局中段：不同内容的 0x1316（过得了去重）也不得重发边界（每局一次标志）。
        let out = fallback_feed(&mut pipeline, &key, &mut seq_next, 2_000, &[(0x1316, LINEUP_1316)]);
        assert_eq!(out.len(), 0, "每局一次：同局第二个 0x1316 不重发边界");
        // 双轨守卫：0x3bc 本局已到（saw_starter）⇒ 即便语境①成立也沉默。
        pipeline.shared.saw_starter_this_battle = true;
        pipeline.shared.ledger_closed = true; // 语境①：上局已结算
        let out = fallback_feed(&mut pipeline, &key, &mut seq_next, 3_000, &[(0x1316, LINEUP_1316)]);
        assert_eq!(out.len(), 0, "双轨守卫：0x3bc 已到 ⇒ fallback 沉默（官方恢复 0x3bc 零改动自愈）");
    }

    #[test]
    fn fallback_starter_refires_after_settle_rotate_second_battle() {
        // ADR-468 三审：触发写 SEED_CACHE/SEED_EPOCH 全局量 ⇒ 取跨模块测试锁（消并行互踩）。
        let _seed_lock = super::super::seed_cache_test_lock();
        // v2 复核时序洞的回归锁：复位必须挂在 rotate 检出点（检查之前），
        // 否则第二局开局帧会被第一局的陈旧标志拦下、边界从第二局起整体丢失。
        let (mut pipeline, key, mut seq_next) = fallback_pipeline();
        let out = fallback_feed(&mut pipeline, &key, &mut seq_next, 1_000, &[(0x1316, LINEUP_1316)]);
        assert_eq!(out.len(), 1, "第一局（语境③）触发");
        pipeline.shared.ledger_closed = true; // 上局已结算 ⇒ 语境①
        let out = fallback_feed(&mut pipeline, &key, &mut seq_next, 2_000, &[(0x1316, LINEUP_1316)]);
        assert_eq!(out.len(), 1, "第二局（结算后 rotate 复位标志）⇒ 正常再触发");
    }

    #[test]
    fn fallback_starter_blocked_by_session_battle_latch() {
        // ADR-468 三审：触发写 SEED_CACHE/SEED_EPOCH 全局量 ⇒ 取跨模块测试锁（消并行互踩）。
        let _seed_lock = super::super::seed_cache_test_lock();
        // D2③：会话战斗闩（换钥清 last_turn/saw_starter 的盲区封死）——
        // 已见过战斗的会话里，无 rotate 的 0x1316 不得开边界。
        let (mut pipeline, key, mut seq_next) = fallback_pipeline();
        pipeline.shared.battle_seen_since_capture_start = true;
        let out = fallback_feed(&mut pipeline, &key, &mut seq_next, 1_000, &[(0x1316, LINEUP_1316)]);
        assert_eq!(out.len(), 0, "会话已见过战斗 ⇒ 语境③不成立、①②也不成立 ⇒ 不触发");
    }

    #[test]
    fn wild_encounter_nature_survives_reveal_via_pipeline() {
        let events = wild_feed(&[(0x1316, WILD_ENCOUNTER_1316), (0x131A, WILD_REVEALED_131A)]);
        assert_eq!(events.len(), 2, "开局一条 + 揭示变化一条");
        assert_eq!(events[0][0]["name"], "龙棋士");
        assert_eq!(events[0][0]["natureId"], 26);
        assert_eq!(events[1][0]["name"], "阿米亚特");
        assert_eq!(events[1][0]["natureId"], 26);
        assert_eq!(events[1][0]["maxHp"], 171);
    }

    #[test]
    fn normal_wild_nature_is_unknown_and_repeated_opening_frame_is_deduped() {
        let events = wild_feed(&[(0x1316, WILD_NORMAL_1316), (0x1316, WILD_NORMAL_1316)]);
        assert_eq!(events.len(), 1, "同内容不重发");
        assert_eq!(events[0][0]["name"], "罗隐");
        assert_eq!(events[0][0]["natureId"], serde_json::Value::Null);
        assert_eq!(events[0][0]["heightCm"], 203);
        assert_eq!(events[0][0]["weightG"], 302462);
        assert_eq!(events[0][0]["voice"], -15);
        assert_eq!(events[0][0]["maxHp"], 343);
    }

    #[test]
    fn opening_frame_without_wild_clears_previous_card() {
        // 空载荷的 0x1316 = 无野怪单位（如紧接着进 PVP）。
        let events = wild_feed(&[(0x1316, WILD_NORMAL_1316), (0x1316, &[])]);
        assert_eq!(events.len(), 2);
        assert_eq!(events[1], serde_json::json!([]));
    }

    #[test]
    fn frames_without_wild_units_never_emit_wild_encounter() {
        let events = wild_feed(&[(0x1316, &[]), (0x131A, &[]), (0x1324, &[])]);
        assert!(events.is_empty(), "PVP 全程不得产出野怪事件: {events:?}");
    }

    /// 2026-11-13 局13 回归（大师排位，实机账本只剩 1 帧且带上一局 PVE 的结算）：
    ///
    /// 账本已收尾时到达的 `0x132c` 结算（该局从未开过账本 / 结算帧重复到达）**不得留成
    /// 跨帧 pending**——否则下一个 `0x3bc` 开新账本时会把它写进去并立即 `finish`，
    /// 新局整局帧被 closed 闸吞掉，且导出/上传的账本带的是**上一局**的结算。
    #[test]
    fn stale_settle_does_not_leak_into_next_battle_ledger() {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = std::env::temp_dir().join(format!("loy_ledger_leak_{}_{unique}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let mut pipeline = ProtocolPipeline::new();
        pipeline.attach_ledger(root.clone());

        // ── 第一局：开账本 → 结算 → 收尾 ──
        pipeline.shared.ledger_new_battle = true;
        flush_ledger_frame(
            &mut pipeline.shared,
            Some(STARTER_MSG_TYPE),
            Direction::S2c,
            Some(1_000_000),
            &[],
        );
        assert!(!pipeline.shared.ledger_closed);
        pipeline.shared.ledger_settle_json = Some(r#"{"resultCode":12}"#.to_string());
        pipeline.shared.ledger_finish_reason = Some("settle".to_string());
        flush_ledger_frame(
            &mut pipeline.shared,
            Some(ROSTER_MSG_TYPE),
            Direction::S2c,
            Some(2_000_000),
            &[],
        );
        assert!(pipeline.shared.ledger_closed, "结算帧应把账本收尾");

        // ── 迟到结算（该局无账本，实机 = 上一局 PVE）⇒ 必须就地丢弃 ──
        pipeline.shared.ledger_settle_json = Some(r#"{"resultCode":12,"rounds":7}"#.to_string());
        pipeline.shared.ledger_finish_reason = Some("settle".to_string());
        flush_ledger_frame(
            &mut pipeline.shared,
            Some(ROSTER_MSG_TYPE),
            Direction::S2c,
            Some(3_000_000),
            &[],
        );
        assert!(
            pipeline.shared.ledger_settle_json.is_none()
                && pipeline.shared.ledger_finish_reason.is_none(),
            "账本收尾后到达的结算必须丢弃，不得跨局残留"
        );

        // ── 新局 0x3bc：账本必须保持打开（旧实现此处被陈旧结算立即关账）──
        pipeline.shared.ledger_new_battle = true;
        assert!(
            pipeline.shared.ledger_settle_json.is_none() && pipeline.shared.ledger_finish_reason.is_none(),
            "新局纪元前 pending 必须已清（process_starter 侧同样清）"
        );
        flush_ledger_frame(
            &mut pipeline.shared,
            Some(STARTER_MSG_TYPE),
            Direction::S2c,
            Some(4_000_000),
            &[],
        );
        assert!(!pipeline.shared.ledger_closed, "新局账本不得在开局即被关账");

        // ── 新账本内容：只有 header + raw，不得出现 settle / end ──
        let mut dirs: Vec<std::path::PathBuf> = std::fs::read_dir(&root)
            .expect("账本根目录")
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect();
        dirs.sort();
        let newest = dirs.last().expect("至少一个新账本目录");
        let ndjson = std::fs::read_dir(newest)
            .expect("账本目录")
            .flatten()
            .map(|e| e.path())
            .find(|p| p.extension().and_then(|x| x.to_str()) == Some("ndjson"))
            .expect("账本 ndjson");
        let body = std::fs::read_to_string(&ndjson).expect("读账本");
        assert!(
            !body.contains(r#""kind":"settle""#) && !body.contains(r#""kind":"end""#),
            "新局账本不得含上一局的 settle/end：\n{body}"
        );
        assert!(body.contains(r#""kind":"raw""#), "新局 raw 必须落账：\n{body}");

        let _ = std::fs::remove_dir_all(&root);
    }

    // ── ADR-409：开账信号三判据 + battle_kind 契约 ─────────────────────────────

    #[test]
    fn adr409_rotate_on_1316_only_when_closed_or_silent() {
        // ① 账本已收尾 ⇒ 新局开局帧 ⇒ 换账本（观战流主通道）
        assert!(ledger_rotate_on_1316(true, None, Some(1_000)));
        assert!(ledger_rotate_on_1316(true, Some(500), Some(1_000)));
        // ② 未收尾但回合观测静默超窗 ⇒ 上局弃局换观/重连 ⇒ 换账本
        let gap = LEDGER_1316_SILENT_ROTATE_GAP_US;
        assert!(ledger_rotate_on_1316(false, Some(1_000), Some(1_000 + gap + 1)));
        // ③ 同局快照（ADR-345 口径）：0x3bc 刚开账（无回合）/ 回合仍在推进 ⇒ 并入现账本
        assert!(!ledger_rotate_on_1316(false, None, Some(999)));
        assert!(!ledger_rotate_on_1316(false, Some(1_000), Some(1_000 + gap)));
    }

    #[test]
    fn adr409_rotate_on_regression_suppressed_only_in_pre_battle_window() {
        // 刚开账（无回合 + 预开战窗口内）的开场回退 = 同一道边界的第二次检测 ⇒ 抑制
        assert!(!ledger_rotate_on_regression(None, Some(1_000), 1_000 + 60_000_000));
        // 已有回合观测 ⇒ 真换局（弃局换观兜底）⇒ 换账本
        assert!(ledger_rotate_on_regression(Some(2_000_000), Some(1_000), 2_100_000));
        // 开账超预开战窗口仍无回合 ⇒ 不再算「开场」⇒ 换账本
        assert!(ledger_rotate_on_regression(
            None,
            Some(0),
            NEW_BATTLE_STARTER_PRE_BATTLE_MAX_US + 1
        ));
    }

    #[test]
    fn adr409_battle_mode_from_conf_id() {
        assert_eq!(battle_mode_str(Some(340005)), "ladder");
        assert_eq!(battle_mode_str(Some(307001)), "friend");
        assert_eq!(battle_mode_str(Some(12345)), "pve");
        assert_eq!(battle_mode_str(None), "unknown");
    }

    #[test]
    fn adr409_battle_kind_event_emits_on_change_and_resets_across_ledgers() {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = std::env::temp_dir().join(format!(
            "loy_ledger_kind_{}_{unique}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let mut pipeline = ProtocolPipeline::new();
        pipeline.attach_ledger(root.clone());

        // 开账（0x3bc 路径同效）⇒ 口径复位
        pipeline.shared.ledger_new_battle = true;
        flush_ledger_frame(
            &mut pipeline.shared,
            Some(STARTER_MSG_TYPE),
            Direction::S2c,
            Some(1_000),
            &[],
        );
        assert!(pipeline.shared.ledger_kind_mode.is_none());

        // 结算块（battleConfId=340005 ⇒ ladder）⇒ 发一条
        pipeline.shared.ledger_kind_conf_id = Some(340005);
        sync_battle_kind(&mut pipeline.shared);
        assert_eq!(pipeline.shared.ledger_kind_mode, Some("ladder"));
        // 事件契约：键名被 analyze_spectate.py 精确消费，必须锁住（复核判据 7）
        let (kind, payload) = &pipeline.shared.ledger_pending_events[0];
        assert_eq!(kind, "battle_kind");
        assert_eq!(payload["mode"], "ladder");
        assert_eq!(payload["view"], "unknown");
        assert_eq!(payload["battleConfId"], 340005);
        let n = pipeline.shared.ledger_pending_events.len();
        // 同口径重复 ⇒ 不再发
        sync_battle_kind(&mut pipeline.shared);
        assert_eq!(pipeline.shared.ledger_pending_events.len(), n);
        // view 口径后到 ⇒ 补发一条
        pipeline.shared.frame_identity =
            Some(crate::assistant_identity_verdict::FrameIdentity::Spectate);
        sync_battle_kind(&mut pipeline.shared);
        assert_eq!(pipeline.shared.ledger_pending_events.len(), n + 1);
        assert_eq!(pipeline.shared.ledger_kind_view, Some("spectate"));

        // 换账本 ⇒ 口径/身份全复位（不得把上一局 mode/view 带进新账本）
        pipeline.shared.ledger_new_battle = true;
        flush_ledger_frame(
            &mut pipeline.shared,
            Some(STARTER_MSG_TYPE),
            Direction::S2c,
            Some(2_000),
            &[],
        );
        assert!(pipeline.shared.ledger_kind_mode.is_none());
        assert!(pipeline.shared.ledger_kind_view.is_none());
        assert!(pipeline.shared.ledger_kind_conf_id.is_none(), "battleConfId 不得跨局残留");
        assert!(pipeline.shared.frame_identity.is_none(), "身份判定随新局复位");
        assert!(!pipeline.shared.identity_attempted);
        assert!(pipeline.shared.ledger_last_turn_at_usec.is_none(), "回合覆盖随新局复位");
        assert_eq!(pipeline.shared.ledger_opened_at_usec, Some(2_000), "开账时刻刷新");
        assert!(!pipeline.shared.ledger_closed, "换账本即重开");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn adr409_regression_edge_combos() {
        // (None, None)：无账本开账时刻的回退不抑制（拆不混；实机首局无 stale last_turn）
        assert!(ledger_rotate_on_regression(None, None, 123));
        // 0x1316 无帧钟：静默判据要 t，不猜不转
        assert!(!ledger_rotate_on_1316(false, Some(1_000), None));
        // 收尾态不受帧钟影响，照转
        assert!(ledger_rotate_on_1316(true, Some(1_000), None));
    }

    #[test]
    fn adr409_duplicate_settle_guard_memory() {
        let mut ids = std::collections::VecDeque::new();
        assert!(!settle_is_duplicate(&mut ids, Some(100)));
        assert!(settle_is_duplicate(&mut ids, Some(100)), "同 battle_id 第二次 = 重复");
        assert!(!settle_is_duplicate(&mut ids, Some(200)), "新局照常");
        assert!(!settle_is_duplicate(&mut ids, None), "无 id 不拦（不猜）");
        for i in 0..10 {
            settle_is_duplicate(&mut ids, Some(1_000 + i));
        }
        assert!(ids.len() <= 8, "防重记忆有界 8 条");
    }

    // ── ADR-423 D1：13f3/13fc 表演族 → 伤害账（pipeline 端到端）───────────────────

    fn varint(mut v: u64) -> Vec<u8> {
        let mut out = Vec::new();
        loop {
            let b = (v & 0x7f) as u8;
            v >>= 7;
            if v == 0 {
                out.push(b);
                return out;
            }
            out.push(b | 0x80);
        }
    }

    fn ld(field: u32, payload: &[u8]) -> Vec<u8> {
        let mut out = varint(((field as u64) << 3) | 2);
        out.extend(varint(payload.len() as u64));
        out.extend_from_slice(payload);
        out
    }

    fn vi(field: u32, value: u64) -> Vec<u8> {
        let mut out = varint(((field as u64) << 3) | 0);
        out.extend(varint(value));
        out
    }

    /// 合成一帧 `BattlePerformCmd`（f1=容器 / f2[]=条目 / f5=packet_index）：
    /// 一条 et=4 伤害条目（f6 技能块 + f12 同步块：f11=damage / f3=hp_after）。
    fn synthetic_perform_damage_frame(skill_id_x100: u64, damage: u64, hp_after: u64) -> Vec<u8> {
        let mut skill = vi(1, 402);
        skill.extend(vi(2, 1));
        skill.extend(vi(3, skill_id_x100));
        let mut dmg_block = vi(1, 1);
        dmg_block.extend(vi(11, damage));
        let mut hp_block = vi(1, 1);
        hp_block.extend(vi(3, hp_after));
        let mut sync = ld(2, &dmg_block);
        sync.extend(ld(2, &hp_block));
        let mut entry = vi(1, 4);
        entry.extend(vi(2, 1));
        entry.extend(ld(6, &skill));
        entry.extend(ld(12, &sync));
        let mut cmd = ld(2, &entry);
        cmd.extend(vi(5, 77));
        ld(1, &cmd)
    }

    /// ★ ADR-423 D1：0x13f3（预演）帧走表演族解析 —— 计表演族帧 + 抽 et=4 实际伤害入账，
    /// 且与 0x1324 同帧同结果（旧实现 13f3 落 `_ => {}` 静默丢弃）。
    #[test]
    fn adr423_preplay_frame_feeds_damage_ledger() {
        let frame = synthetic_perform_damage_frame(713_013_000, 296, 73);
        for mt in [PERFORM_MSG_TYPE, PREPLAY_MSG_TYPE, PVP_PERFORM_MSG_TYPE] {
            let mut pipeline = ProtocolPipeline::new();
            pipeline.shared.last_turn = Some(3);
            let _ = pipeline.replay_proto_frame(mt, Direction::S2c, Some(1_795_803_656_329_008), &frame);
            assert_eq!(pipeline.shared.perform_family_frames, 1, "msg={mt:#06x}");
            match mt {
                PREPLAY_MSG_TYPE => assert_eq!(pipeline.shared.preplay_hits_total, 1),
                PVP_PERFORM_MSG_TYPE => assert_eq!(pipeline.shared.pvp_perform_hits_total, 1),
                _ => {}
            }
            let rows = pipeline.shared.damage_ledger.rows();
            assert_eq!(rows.len(), 1, "msg={mt:#06x} 应入账 1 行实际伤害");
            assert_eq!(rows[0].damage, 296);
            assert_eq!(rows[0].hp_after, Some(73));
            assert_eq!(rows[0].skill_id, Some(7_130_130), "×100 编码须归一");
            assert_eq!(rows[0].actor_slot, Some(402));
            assert_eq!(rows[0].round, Some(3));
            // 幂等：同帧重放（回放/双流重复）不得重复计账。
            let _ = pipeline.replay_proto_frame(mt, Direction::S2c, Some(1_795_803_656_329_008), &frame);
            assert_eq!(pipeline.shared.damage_ledger.rows().len(), 1, "msg={mt:#06x} 重放幂等");
        }
    }

    /// ★ ADR-423 D2：能力矩阵事实——无回合流 + 供给证据 + 过观察窗 ⇒ **只报
    /// 「未收到回合流」不报模式**（结算前 mode 不可判），军师门槛关闭。
    #[test]
    fn adr423_capability_reports_no_turn_stream_without_claiming_mode() {
        let mut pipeline = ProtocolPipeline::new();
        pipeline.shared.key = Some([0u8; 16]);
        pipeline.shared.supply_seen = true;
        pipeline.shared.battle_started_at_usec = Some(1_000_000);
        let json = pipeline.capability_json(Some(1_000_000 + 120_000_000));
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(v["mode"], "unknown", "结算前不得声明模式（供给≠模式）");
        assert_eq!(v["conclusion"], "no_turn_stream");
        let advisor = v["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["feature"] == "advisor")
            .unwrap();
        assert_eq!(advisor["status"], "conditional", "无流 ⇒ 条件可用（门槛仍关闭）");

        // 有回合流（正常 PVP）⇒ 军师/预估放行。
        pipeline.shared.cap_turn_frames = 5;
        pipeline.shared.perform_family_frames = 9;
        pipeline.shared.ledger_last_turn_at_usec = Some(1_000_000 + 119_000_000);
        let json = pipeline.capability_json(Some(1_000_000 + 120_000_000));
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(v["conclusion"], "turn_stream_active");
        let advisor = v["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["feature"] == "advisor")
            .unwrap();
        assert_eq!(advisor["status"], "available");
    }

    /// 在线流缺口超时重同步（2026-12-16 实机回合流停滞根因）：
    /// 采集链路丢包 ⇒ pending 滞留；滞留超 500ms 后另起 run 并继续扫描后续 BE21 帧（不整局卡死）。
    #[test]
    fn ingest_resyncs_stale_flow_gap_and_scans_next_run() {
        let mut pipeline = ProtocolPipeline::new();
        let f1 = be21_frame(0x1316, 1, &[], b"");
        let f2 = be21_frame(0x1316, 2, &[], b"");
        let seq2 = 100 + f1.len() as u32 + 64; // 中间 64B 被采集链路丢掉（永不到达）
        // 第一批：缺口后段到达但 ts 仅落后 200ms（< 500ms 阈值）⇒ 保持 pending、不另起 run
        pipeline.ingest(&[seg(100, &f1, 1_000_000), seg(seq2, &f2, 1_200_000)]);
        {
            let st = pipeline.flows.values().next().expect("flow");
            let s = st.reassembler.snapshot();
            assert_eq!((s.runs.len(), s.pending_count, s.gaps.len()), (1, 1, 0));
        }
        // 第二批：时间过了阈值（oldest pending 1.2s → now 1.7s = 500ms）⇒ 判缺口另起 run 并续扫
        let f3 = be21_frame(0x1316, 3, &[], b"");
        let seq3 = seq2 + f2.len() as u32;
        pipeline.ingest(&[seg(seq3, &f3, 1_700_000)]);
        let st = pipeline.flows.values().next().expect("flow");
        let s = st.reassembler.snapshot();
        assert_eq!(s.runs.len(), 2, "缺口另起 run（不跨缺口拼接）");
        assert_eq!(s.pending_count, 0, "pending 已转为新 run");
        assert_eq!(s.gaps.len(), 1, "缺口显式登记");
        assert_eq!(st.scanned_to.len(), 2);
        assert!(st.scanned_to[1] > 0, "新 run 已被增量扫描（后续帧可解）");
    }
}
