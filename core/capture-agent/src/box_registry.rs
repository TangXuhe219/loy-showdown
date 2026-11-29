//! 盒子面：多会话注册表（ADR-426 D3/D5）。
//!
//! ---------------------------------------------------------------------------
//! 为什么是「一个 uid 一个累加器」而不是「一个 TCP 会话一个累加器」
//! ---------------------------------------------------------------------------
//! 同一账号可以有多条连接（重连 / 双设备 / 游戏开两条链路）。若按会话各建累加器，
//! 同一账号会产出两份互相覆盖的快照：A 会话有 120 只、B 会话只采到 30 只，用户看到哪份
//! 取决于谁最后写入——看起来有数据，其实是错的（比空更危险，L1-019）。
//!
//! 协议本身是「账号级收藏整包下发」，所以数据面按 uid 收敛，会话只是传输层身份：
//!
//! - 会话（SessionKey 四元组） --绑定--> uid --> 一个 PetBoxAccumulator
//!
//! ---------------------------------------------------------------------------
//! 未绑定会话为什么要暂存
//! ---------------------------------------------------------------------------
//! 宠物记录可能先于玩家档案帧到达（开盒子时整包先到、档案随后到，甚至只在换页时带）。
//! 直接丢弃会永久丢一批精灵（用户要重开盒子才能补）。故未绑定会话把 PayloadScan
//! 暂存到档案出现，再一次性灌入；暂存有上限，溢出时丢最旧并计数（显式，不静默）。
//!
//! 账号切换（同一条连接上 uid 变化）沿用 PetBoxAccumulator::apply_scan 的既有语义：
//! 清空重建——旧账号的收藏不能冒充新账号；同时落一条诊断事件。
//!
//! 合规：符合 L1-001（纯逻辑，不读时钟/环境）、L1-016（解析与状态单点）、
//! L1-019（未绑定/溢出/切换全部显式）、L2-015（零 panic / 零 unwrap）。

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::net::SocketAddr;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;

use protocol_wire::pet_box::{self, PayloadScan, PetBoxAccumulator, SnapshotMeta};
use protocol_wire::CREATURE_MSG_TYPE;

/// 小于该长度的帧不做形状扫描（与主应用内嵌链路同口径：store_pet_box_frame 的 64 字节门）。
pub const MIN_FRAME_BYTES: usize = 64;

/// 游戏控制通道端口（DBT-PROTO-012 邻近的已登记近似口径：服务端多端口/变更会漏包）。
pub const GAME_PORT: u16 = 8195;

/// 注册表默认配置。
#[derive(Debug, Clone, Copy)]
pub struct BoxConfig {
    /// 同时跟踪的最大会话数（超出淘汰最久未活动的）。
    pub max_sessions: usize,
    /// 单会话未绑定暂存帧上限（超出丢最旧）。
    pub max_pending_scans: usize,
    /// 会话闲置多久后回收。
    pub session_ttl: Duration,
    /// 诊断事件环形缓冲上限。
    pub max_events: usize,
}

impl Default for BoxConfig {
    fn default() -> Self {
        Self {
            max_sessions: 32,
            max_pending_scans: 256,
            session_ttl: Duration::from_secs(30 * 60),
            max_events: 256,
        }
    }
}

/// 会话标识：客户端 -> 服务端方向的四元组。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct SessionKey {
    pub client: SocketAddr,
    pub server: SocketAddr,
}

impl SessionKey {
    pub fn new(client: SocketAddr, server: SocketAddr) -> Self {
        Self { client, server }
    }

    /// 由单向四元组构造会话键：目标端口 = 游戏端口的一侧视为服务端。
    ///
    /// 两端口都不是 8195（理论上不会进采集）⇒ 以 dst 为服务端，保证键稳定不 panic。
    pub fn from_flow(flow: &protocol_wire::flows::FlowKey, game_port: u16) -> Self {
        if flow.src_port == game_port {
            Self::new(
                SocketAddr::new(flow.dst, flow.dst_port),
                SocketAddr::new(flow.src, flow.src_port),
            )
        } else {
            Self::new(
                SocketAddr::new(flow.src, flow.src_port),
                SocketAddr::new(flow.dst, flow.dst_port),
            )
        }
    }
}

/// 一帧的处理结果（调用方可据此记账/打日志）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrameOutcome {
    /// 未处理（太小 / 形状不命中）；reason 为稳定机器串。
    Skipped(&'static str),
    /// 已暂存（会话尚未绑定账号）。
    Buffered,
    /// 已写入该 uid 的累加器；changed = 是否产生数据变化。
    Applied { uid: u64, changed: bool },
}

/// 诊断事件类型（盒子面内部；是否进 /v1/events 由契约批决定）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RegistryEventKind {
    SessionBound,
    UidSwitched,
    ProfileConflict,
    PendingDropped,
    SessionEvicted,
    SessionExpired,
}

/// 一条诊断事件（at_ms = 调用方传入时刻的 epoch 毫秒，core 不读时钟）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RegistryEvent {
    pub seq: u64,
    pub at_ms: u64,
    pub kind: RegistryEventKind,
    pub client: String,
    pub server: String,
    pub uid: Option<u64>,
}

/// 会话对外视图（/v1/box/sessions 的数据面）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SessionInfo {
    pub client: String,
    pub server: String,
    /// 已绑定 uid（字符串，与快照 game.uid 同口径）；未绑定为 null。
    pub uid: Option<String>,
    pub account: Option<String>,
    pub nick: Option<String>,
    pub first_seen_ms: u64,
    pub last_seen_ms: u64,
    /// 传输层收到的帧数（含未命中形状的）。
    pub frames: u64,
    /// 命中形状并尝试写入的帧数。
    pub scan_frames: u64,
    pub bound: bool,
    pub uid_switches: u32,
    pub profile_conflicts: u32,
    pub dropped_pending: u64,
}

/// 单个 uid 的快照摘要（/v1/box/snapshots）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SnapshotSummary {
    pub uid: String,
    pub pet_count: usize,
    pub box_count: usize,
    pub frames: u64,
    pub sessions: usize,
    pub first_seen_ms: u64,
    pub last_seen_ms: u64,
}

/// 注册表统计（/v1/box/health）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct RegistryStats {
    pub sessions: usize,
    pub bound_sessions: usize,
    pub uids: usize,
    pub total_pets: usize,
    pub events: usize,
}

struct SessionState {
    key: SessionKey,
    uid: Option<u64>,
    first_seen: SystemTime,
    last_seen: SystemTime,
    frames: u64,
    scan_frames: u64,
    pending: VecDeque<PayloadScan>,
    dropped_pending: u64,
    uid_switches: u32,
    profile_conflicts: u32,
    account: Option<String>,
    nick: Option<String>,
}

impl SessionState {
    fn new(key: SessionKey, at: SystemTime) -> Self {
        Self {
            key,
            uid: None,
            first_seen: at,
            last_seen: at,
            frames: 0,
            scan_frames: 0,
            pending: VecDeque::new(),
            dropped_pending: 0,
            uid_switches: 0,
            profile_conflicts: 0,
            account: None,
            nick: None,
        }
    }
}

struct UidBox {
    accumulator: PetBoxAccumulator,
    first_seen: SystemTime,
    last_seen: SystemTime,
    frames: u64,
    sessions: BTreeSet<SessionKey>,
}

impl UidBox {
    fn new(at: SystemTime) -> Self {
        Self {
            accumulator: PetBoxAccumulator::new(),
            first_seen: at,
            last_seen: at,
            frames: 0,
            sessions: BTreeSet::new(),
        }
    }
}

/// 多会话盒子注册表（纯逻辑，可在任意宿主内嵌）。
pub struct BoxRegistry {
    config: BoxConfig,
    sessions: BTreeMap<SessionKey, SessionState>,
    boxes: BTreeMap<u64, UidBox>,
    events: VecDeque<RegistryEvent>,
    event_seq: u64,
}

impl BoxRegistry {
    pub fn new(config: BoxConfig) -> Self {
        let mut config = config;
        // 上限为 0 会让「淘汰最旧」永远腾不出位置（死循环）；夹到 1 并如实生效。
        config.max_sessions = config.max_sessions.max(1);
        Self {
            config,
            sessions: BTreeMap::new(),
            boxes: BTreeMap::new(),
            events: VecDeque::new(),
            event_seq: 0,
        }
    }

    pub fn config(&self) -> BoxConfig {
        self.config
    }

    /// 投喂一帧原始载荷（形状扫描 + 结构化补采在这里完成，与主应用内嵌链路同口径）。
    pub fn on_message(
        &mut self,
        key: SessionKey,
        msg_type: Option<u16>,
        payload: &[u8],
        at: SystemTime,
    ) -> FrameOutcome {
        if payload.len() < MIN_FRAME_BYTES {
            self.note_transport_frame(key, at);
            return FrameOutcome::Skipped("too_small");
        }
        let mut scan = pet_box::scan_payload(payload);
        // ADR-295 二·十一：背包编队只随 0x0102（结构化路径与形状扫描并存）。
        if msg_type == Some(CREATURE_MSG_TYPE) {
            scan.bag = pet_box::extract_bag_teams(payload);
        }
        // ADR-295 二·十二：放生确认（0x01C5 权威）-> 删除语义，抑制同帧正向收录。
        if let Some(released) = pet_box::extract_released_gids(payload, msg_type) {
            scan.released = released;
            scan.pets.clear();
        }
        if scan.is_empty() {
            self.note_transport_frame(key, at);
            return FrameOutcome::Skipped("no_shape");
        }
        self.on_scan(key, scan, at)
    }

    /// 投喂一条已解码的明文消息（盒子采集链路：LiveDecoder → 本方法 → 按 uid 归档）。
    ///
    /// 会话键由四元组推到 (client, server)：8195 一侧是游戏服务端。
    pub fn on_decoded(
        &mut self,
        frame: &protocol_wire::live_decode::DecodedFrame,
        at: SystemTime,
    ) -> FrameOutcome {
        let key = SessionKey::from_flow(&frame.flow, GAME_PORT);
        let payload = frame.payload.as_slice();
        // 已裁过 trailer 的明文直接走「喂原始载荷」路径（形状扫描 + 结构化补采在 on_message 内）。
        self.on_message(key, frame.msg_type, payload, at)
    }

    /// 投喂一份已扫好的结果（离线回放 / 单测直接构造，避免造 protobuf 字节）。
    pub fn on_scan(&mut self, key: SessionKey, scan: PayloadScan, at: SystemTime) -> FrameOutcome {
        self.note_transport_frame(key, at);
        if let Some(state) = self.sessions.get_mut(&key) {
            state.scan_frames += 1;
        }

        // 同一帧出现互相矛盾的档案：取第一个，记诊断（不静默挑一个）。
        if scan.profiles.len() > 1 {
            let first = scan.profiles[0].uid;
            if scan.profiles.iter().any(|p| p.uid != first) {
                if let Some(state) = self.sessions.get_mut(&key) {
                    state.profile_conflicts += 1;
                }
                self.push_event(RegistryEventKind::ProfileConflict, key, Some(first), at);
            }
        }

        let incoming = scan.profiles.first().cloned();
        if let Some(profile) = &incoming {
            if let Some(state) = self.sessions.get_mut(&key) {
                state.account = Some(profile.account.clone());
                state.nick = Some(profile.name.clone());
            }
        }

        // 已绑定 + 档案换号 => 旧账号数据不得冒充新账号：脱离旧 uid（独占时整箱丢弃）。
        if let (Some(current), Some(new_uid)) = (
            self.sessions.get(&key).and_then(|state| state.uid),
            incoming.as_ref().map(|profile| profile.uid),
        ) {
            if new_uid != current {
                self.detach_from_uid(key, current, false);
                if let Some(state) = self.sessions.get_mut(&key) {
                    state.uid = None;
                    state.uid_switches += 1;
                }
                self.push_event(RegistryEventKind::UidSwitched, key, Some(new_uid), at);
            }
        }

        match self.sessions.get(&key).and_then(|state| state.uid) {
            Some(uid) => self.apply_to_uid(key, uid, scan, at),
            None => match incoming {
                Some(profile) => self.bind_and_flush(key, profile.uid, scan, at),
                None => self.buffer_pending(key, scan, at),
            },
        }
    }

    /// 只计传输层帧数（未命中形状也算——调用方据此判断链路是否在动）。
    fn note_transport_frame(&mut self, key: SessionKey, at: SystemTime) {
        let state = self.touch(key, at);
        state.frames += 1;
    }

    fn touch(&mut self, key: SessionKey, at: SystemTime) -> &mut SessionState {
        if !self.sessions.contains_key(&key) {
            self.ensure_capacity(at);
            self.sessions.insert(key, SessionState::new(key, at));
        }
        let state = self.sessions.get_mut(&key).expect("刚插入");
        state.last_seen = at;
        state
    }

    fn ensure_capacity(&mut self, at: SystemTime) {
        while self.sessions.len() >= self.config.max_sessions {
            let oldest = self
                .sessions
                .iter()
                .min_by_key(|(_, state)| state.last_seen)
                .map(|(key, _)| *key);
            let Some(oldest) = oldest else { break };
            self.remove_session(oldest, RegistryEventKind::SessionEvicted, at);
        }
    }

    fn remove_session(&mut self, key: SessionKey, kind: RegistryEventKind, at: SystemTime) {
        let uid = self.sessions.get(&key).and_then(|state| state.uid);
        if let Some(uid) = uid {
            // 过期/淘汰是「玩家关游戏」，不是「换账号」：数据必须留下。
            self.detach_from_uid(key, uid, true);
        }
        self.sessions.remove(&key);
        self.push_event(kind, key, uid, at);
    }

    /// 把会话从某 uid 的箱子里摘掉。
    ///
    /// keep_empty = 无会话时是否保留箱子：
    /// - 会话过期/被淘汰（关游戏、断线）=> true：数据留下，用户仍能看上一次快照；
    /// - 账号切换 => false：旧账号的数据不得以「在线账号」的形态残留。
    fn detach_from_uid(&mut self, key: SessionKey, uid: u64, keep_empty: bool) {
        let empty = match self.boxes.get_mut(&uid) {
            Some(entry) => {
                entry.sessions.remove(&key);
                entry.sessions.is_empty()
            }
            None => false,
        };
        if empty && !keep_empty {
            self.boxes.remove(&uid);
        }
    }

    fn bind_and_flush(
        &mut self,
        key: SessionKey,
        uid: u64,
        scan: PayloadScan,
        at: SystemTime,
    ) -> FrameOutcome {
        let pending: Vec<PayloadScan> = {
            let state = self.sessions.get_mut(&key).expect("会话存在");
            state.uid = Some(uid);
            state.pending.drain(..).collect()
        };
        let entry = self.boxes.entry(uid).or_insert_with(|| UidBox::new(at));
        entry.sessions.insert(key);
        let mut changed = false;
        for buffered in pending {
            changed |= entry.accumulator.apply_scan(buffered);
            entry.frames += 1;
            entry.last_seen = at;
        }
        changed |= entry.accumulator.apply_scan(scan);
        entry.frames += 1;
        entry.last_seen = at;
        self.push_event(RegistryEventKind::SessionBound, key, Some(uid), at);
        FrameOutcome::Applied { uid, changed }
    }

    fn apply_to_uid(
        &mut self,
        key: SessionKey,
        uid: u64,
        scan: PayloadScan,
        at: SystemTime,
    ) -> FrameOutcome {
        let entry = self.boxes.entry(uid).or_insert_with(|| UidBox::new(at));
        entry.sessions.insert(key);
        let changed = entry.accumulator.apply_scan(scan);
        entry.frames += 1;
        entry.last_seen = at;
        FrameOutcome::Applied { uid, changed }
    }

    fn buffer_pending(&mut self, key: SessionKey, scan: PayloadScan, at: SystemTime) -> FrameOutcome {
        let mut dropped = 0u64;
        {
            let state = self.sessions.get_mut(&key).expect("会话存在");
            state.pending.push_back(scan);
            while state.pending.len() > self.config.max_pending_scans {
                state.pending.pop_front();
                state.dropped_pending += 1;
                dropped += 1;
            }
        }
        if dropped > 0 {
            self.push_event(RegistryEventKind::PendingDropped, key, None, at);
        }
        FrameOutcome::Buffered
    }

    fn push_event(
        &mut self,
        kind: RegistryEventKind,
        key: SessionKey,
        uid: Option<u64>,
        at: SystemTime,
    ) {
        self.event_seq += 1;
        let event = RegistryEvent {
            seq: self.event_seq,
            at_ms: epoch_ms(at),
            kind,
            client: key.client.to_string(),
            server: key.server.to_string(),
            uid,
        };
        self.events.push_back(event);
        while self.events.len() > self.config.max_events {
            self.events.pop_front();
        }
    }

    // ---- 读面 ----------------------------------------------------------------

    /// 当前会话列表（按客户端地址排序，稳定输出）。
    pub fn sessions(&self) -> Vec<SessionInfo> {
        self.sessions
            .values()
            .map(|state| SessionInfo {
                client: state.key.client.to_string(),
                server: state.key.server.to_string(),
                uid: state.uid.map(|uid| uid.to_string()),
                account: state.account.clone(),
                nick: state.nick.clone(),
                first_seen_ms: epoch_ms(state.first_seen),
                last_seen_ms: epoch_ms(state.last_seen),
                frames: state.frames,
                scan_frames: state.scan_frames,
                bound: state.uid.is_some(),
                uid_switches: state.uid_switches,
                profile_conflicts: state.profile_conflicts,
                dropped_pending: state.dropped_pending,
            })
            .collect()
    }

    /// 某 uid 的快照（PetBoxSnapshot v1，与 ADR-295 同构）。
    pub fn snapshot(&self, uid: u64, meta: &SnapshotMeta) -> Option<serde_json::Value> {
        self.boxes
            .get(&uid)
            .map(|entry| entry.accumulator.finalize(meta))
    }

    /// 全部 uid 的快照摘要（不含逐只明细，供列表页用）。
    pub fn snapshot_summaries(&self) -> Vec<SnapshotSummary> {
        self.boxes
            .iter()
            .map(|(uid, entry)| SnapshotSummary {
                uid: uid.to_string(),
                pet_count: entry.accumulator.pet_count(),
                box_count: entry.accumulator.box_count(),
                frames: entry.frames,
                sessions: entry.sessions.len(),
                first_seen_ms: epoch_ms(entry.first_seen),
                last_seen_ms: epoch_ms(entry.last_seen),
            })
            .collect()
    }

    /// 诊断事件（since 之后；游标 = seq，单调）。
    pub fn events_since(&self, since: u64) -> Vec<RegistryEvent> {
        self.events
            .iter()
            .filter(|event| event.seq > since)
            .cloned()
            .collect()
    }

    pub fn stats(&self) -> RegistryStats {
        RegistryStats {
            sessions: self.sessions.len(),
            bound_sessions: self.sessions.values().filter(|state| state.uid.is_some()).count(),
            uids: self.boxes.len(),
            total_pets: self
                .boxes
                .values()
                .map(|entry| entry.accumulator.pet_count())
                .sum(),
            events: self.events.len(),
        }
    }

    /// 回收闲置会话（数据保留：用户关游戏后仍应能看上一次快照）。返回回收条数。
    pub fn reap(&mut self, at: SystemTime) -> usize {
        let ttl = self.config.session_ttl;
        let expired: Vec<SessionKey> = self
            .sessions
            .iter()
            .filter(|(_, state)| {
                at.duration_since(state.last_seen)
                    .map(|idle| idle > ttl)
                    .unwrap_or(false)
            })
            .map(|(key, _)| *key)
            .collect();
        for key in &expired {
            self.remove_session(*key, RegistryEventKind::SessionExpired, at);
        }
        expired.len()
    }

    /// 显式清空某 uid 的数据（用户「重置盒子」）。返回是否确有数据。
    pub fn reset_uid(&mut self, uid: u64) -> bool {
        self.boxes.remove(&uid).is_some()
    }
}

fn epoch_ms(at: SystemTime) -> u64 {
    at.duration_since(UNIX_EPOCH)
        .map(|delta| delta.as_millis().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0)
}

/// epoch 毫秒 -> RFC3339 UTC（快照 captured_at 口径；核心不读时钟，值由调用方给）。
///
/// 自己算而不引 chrono：只需要「秒转公历」这一件事，避免为新依赖改 workspace 锁文件。
pub fn rfc3339_from_ms(ms: u64) -> String {
    let secs = (ms / 1000) as i64;
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let (hour, minute, second) = (rem / 3_600, (rem % 3_600) / 60, rem % 60);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

/// 公历转换（Howard Hinnant 的 civil_from_days：days 自 1970-01-01 起）。
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (if month <= 2 { y + 1 } else { y }, month as u32, day)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, SocketAddrV4};
    use std::time::Duration;

    use protocol_wire::pet_box::{BoxLayout, PetRecord, PlayerProfile};

    fn at(secs: u64) -> SystemTime {
        UNIX_EPOCH + Duration::from_secs(secs)
    }

    fn key(n: u8) -> SessionKey {
        SessionKey::new(
            SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::new(192, 168, 137, n), 40000 + u16::from(n))),
            SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::new(10, 0, 0, 1), 8195)),
        )
    }

    fn pet(gid: u64) -> PetRecord {
        PetRecord {
            gid,
            conf_id: 1000 + gid,
            base_conf_id: None,
            frame_name: format!("p{gid}"),
            level: 50,
            gender: Some(1),
            nature_id: None,
            blood_id: None,
            speciality_id: None,
            mutation: None,
            height_cm: None,
            weight_g: None,
            voice: None,
            obtained_at: None,
            shiny_marker: None,
            shiny_status: false,
            colorful_mutation: None,
            colorful_packed: None,
            colorful_status: false,
            skills: Vec::new(),
            stats: Vec::new(),
        }
    }

    fn profile(uid: u64) -> PlayerProfile {
        PlayerProfile {
            uid,
            account: format!("{uid:010}"),
            name: format!("nick{uid}"),
        }
    }

    fn scan(pets: Vec<u64>, uid: Option<u64>) -> PayloadScan {
        PayloadScan {
            pets: pets.into_iter().map(pet).collect(),
            profiles: uid.map(|value| vec![profile(value)]).unwrap_or_default(),
            ..PayloadScan::default()
        }
    }

    fn meta() -> SnapshotMeta {
        SnapshotMeta {
            captured_at: "2026-11-28T00:00:00Z".to_string(),
            platform: "windows".to_string(),
            app_version: "test".to_string(),
            parser_rev: "test".to_string(),
        }
    }

    fn pets_of(registry: &BoxRegistry, uid: u64) -> usize {
        registry
            .snapshot(uid, &meta())
            .and_then(|doc| doc.get("pets").and_then(|rows| rows.as_array()).map(|rows| rows.len()))
            .unwrap_or(0)
    }

    #[test]
    fn two_accounts_do_not_cross_talk() {
        let mut registry = BoxRegistry::new(BoxConfig::default());
        registry.on_scan(key(1), scan(vec![1, 2], Some(100001)), at(10));
        registry.on_scan(key(2), scan(vec![3], Some(200002)), at(11));

        assert_eq!(pets_of(&registry, 100001), 2);
        assert_eq!(pets_of(&registry, 200002), 1);
        assert_eq!(registry.stats().uids, 2);

        let first = registry.snapshot(100001, &meta()).expect("快照存在");
        assert_eq!(first["game"]["uid"], "100001");
    }

    #[test]
    fn same_uid_two_connections_converge_to_one_snapshot() {
        let mut registry = BoxRegistry::new(BoxConfig::default());
        registry.on_scan(key(1), scan(vec![1], Some(100001)), at(10));
        registry.on_scan(key(2), scan(vec![2], Some(100001)), at(11));

        assert_eq!(pets_of(&registry, 100001), 2, "同账号两条连接必须收敛为一份");
        assert_eq!(registry.stats().uids, 1);
        assert_eq!(registry.sessions().len(), 2);
    }

    #[test]
    fn unbound_session_buffers_until_profile_arrives() {
        let mut registry = BoxRegistry::new(BoxConfig::default());
        assert_eq!(
            registry.on_scan(key(1), scan(vec![7, 8], None), at(10)),
            FrameOutcome::Buffered
        );
        assert!(registry.snapshot_summaries().is_empty(), "未绑定不产生快照");

        registry.on_scan(key(1), scan(Vec::new(), Some(100001)), at(11));
        assert_eq!(pets_of(&registry, 100001), 2, "档案到达后暂存必须回灌");
        assert!(registry.sessions()[0].bound);
    }

    #[test]
    fn account_switch_drops_old_account_data() {
        let mut registry = BoxRegistry::new(BoxConfig::default());
        registry.on_scan(key(1), scan(vec![1], Some(100001)), at(10));
        registry.on_scan(key(1), scan(vec![2], Some(200002)), at(11));

        assert!(registry.snapshot(100001, &meta()).is_none(), "旧账号数据不得残留");
        assert_eq!(pets_of(&registry, 200002), 1);
        assert!(registry
            .events_since(0)
            .iter()
            .any(|event| event.kind == RegistryEventKind::UidSwitched));
    }

    #[test]
    fn pending_overflow_drops_oldest() {
        let mut registry = BoxRegistry::new(BoxConfig {
            max_pending_scans: 2,
            ..BoxConfig::default()
        });
        for gid in 1..=3 {
            registry.on_scan(key(1), scan(vec![gid], None), at(10 + gid));
        }
        assert_eq!(registry.sessions()[0].dropped_pending, 1);

        registry.on_scan(key(1), scan(Vec::new(), Some(100001)), at(20));
        assert_eq!(pets_of(&registry, 100001), 2, "只保留最近两帧的精灵");
    }

    #[test]
    fn reap_keeps_snapshot_but_drops_session() {
        let mut registry = BoxRegistry::new(BoxConfig {
            session_ttl: Duration::from_secs(30),
            ..BoxConfig::default()
        });
        registry.on_scan(key(1), scan(vec![1], Some(100001)), at(10));
        assert_eq!(registry.reap(at(20)), 0);
        assert_eq!(registry.reap(at(100)), 1);

        assert!(registry.sessions().is_empty());
        assert_eq!(pets_of(&registry, 100001), 1, "关游戏后仍可看上一次快照");
    }

    #[test]
    fn session_cap_evicts_oldest() {
        let mut registry = BoxRegistry::new(BoxConfig {
            max_sessions: 2,
            ..BoxConfig::default()
        });
        registry.on_scan(key(1), scan(vec![1], Some(100001)), at(10));
        registry.on_scan(key(2), scan(vec![2], Some(200002)), at(11));
        registry.on_scan(key(3), scan(vec![3], Some(300003)), at(12));

        assert_eq!(registry.sessions().len(), 2);
        assert!(registry
            .events_since(0)
            .iter()
            .any(|event| event.kind == RegistryEventKind::SessionEvicted));
    }

    #[test]
    fn box_layout_is_kept_per_uid() {
        let mut registry = BoxRegistry::new(BoxConfig::default());
        let mut first = scan(vec![1], Some(100001));
        first.boxes = vec![BoxLayout {
            box_no: 1,
            slots: {
                let mut slots = vec![0u64; 30];
                slots[0] = 1;
                slots
            },
        }];
        registry.on_scan(key(1), first, at(10));

        let doc = registry.snapshot(100001, &meta()).expect("快照");
        assert_eq!(doc["boxes"][0]["box"], 1);
        assert_eq!(doc["pets"][0]["position"]["slot"], 1);
    }

    #[test]
    fn rfc3339_formats_known_instants() {
        assert_eq!(rfc3339_from_ms(0), "1970-01-01T00:00:00Z");
        assert_eq!(rfc3339_from_ms(1_000_000_000_000), "2001-09-09T01:46:40Z");
        // 2026-11-28T00:00:00Z 的 epoch 毫秒（盒子快照的典型 captured_at 量级）。
        assert_eq!(rfc3339_from_ms(1_795_824_000_000), "2026-11-28T00:00:00Z");
    }

    /// 端到端离线回放：真实流量采集 → LiveDecoder → BoxRegistry → 快照里有精灵。
    ///
    /// 默认 ignore（语料 gitignore）。本地跑：
    ///   cargo test -p capture-agent replay_capture -- --ignored --nocapture
    #[test]
    #[ignore]
    fn replay_capture_produces_box_snapshot() {
        use protocol_wire::capture_file::read_records;
        use protocol_wire::flows::{extract_tcp, DLT_EN10MB};
        use protocol_wire::live_decode::LiveDecoder;

        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../tools/protocol/captures/battle_20261105_211355.pcap"
        );
        let records = read_records(path).expect("读取真实流量采集");
        let mut decoder = LiveDecoder::new();
        let mut registry = BoxRegistry::new(BoxConfig::default());
        for record in records {
            let Ok(Some(segment)) = extract_tcp(&record.frame, DLT_EN10MB, record.ts_usec) else {
                continue;
            };
            if segment.src_port != GAME_PORT && segment.dst_port != GAME_PORT {
                continue;
            }
            let at = UNIX_EPOCH + Duration::from_micros(record.ts_usec);
            for frame in decoder.on_segment(segment) {
                registry.on_decoded(&frame, at);
            }
        }

        assert!(decoder.key_ready(), "应采到会话密钥");
        let summaries = registry.snapshot_summaries();
        assert!(!summaries.is_empty(), "应至少识别出一个账号");
        assert!(
            summaries.iter().any(|summary| summary.pet_count > 0),
            "快照里应有精灵：{:?}",
            summaries
        );
        let session = &registry.sessions()[0];
        assert!(session.bound, "档案帧到达后会话应已绑定 uid");
        println!(
            "sessions={} bound={} uids={} pets_total={}",
            registry.stats().sessions,
            registry.stats().bound_sessions,
            registry.stats().uids,
            registry.stats().total_pets
        );
    }

    #[test]
    fn short_payload_is_skipped_without_scan() {
        let mut registry = BoxRegistry::new(BoxConfig::default());
        let outcome = registry.on_message(key(1), None, &[0u8; 8], at(10));
        assert_eq!(outcome, FrameOutcome::Skipped("too_small"));
        assert_eq!(registry.sessions()[0].frames, 1);
        assert_eq!(registry.sessions()[0].scan_frames, 0);
    }
}
