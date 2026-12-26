use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Manager};

mod assistant_overlay;
// ADR-223 D1 三次修订：战场 HUD 原生分层渲染器（透明 WebView2 在本机零像素，改用
// `UpdateLayeredWindow` 逐像素 alpha；与悬浮球同族，已验证可靠）
#[cfg(windows)]
mod hud_native;
// ADR-177 D4：助手运行模式（assist/record）持久化与启动读取
mod assistant_mode;
// 视觉对账调试浮窗（ADR-098）：独立窗 + 识别流 JSONL 落盘/尾缓存
mod vision_debug;
/// 协议开发者视图（ADR-213）：热键开发者模式 + 逐帧解码流窗 + 通用字段树
mod protocol_dev;
/// 开发者模式硬闸（ADR-323）：账号门禁 + 热键开关，普通用户不建窗/不注册热键。
mod dev_gate;
/// 付费模型闸口（ADR-438 D2）：单点 feature gate，当前恒 Free（付费单点预留）。
mod feature_gate;
mod frame_pool;
// ADR-182（2026-10-22）：存储根目录——用户可选对局记录/日志/网页缓存的落盘位置。
// 引导指针 + 两段迁移 + 不可达只读降级，全部收敛在本模块（L1-016 单一解析器）。
mod storage;
// 闪退取证（2026-10-31）：panic hook + run_state 正常退出标记 + 30s 心跳。
// 目的 = 让每次「闪退」可归因（panic 崩溃 / 被 taskkill / 正常退出），不再靠日志断流猜。
mod crash_forensics;
// ADR-449（2026-12-03）：退出/启动状态机取证 + WebView2 子进程审计。
// 与 crash_forensics 分工：run_history 记结论，exit_trace 记过程（每步同步落盘）。
mod exit_trace;
// ADR-449 D2/D3：退出守护（入口触发）+ 启动孤儿清理（释放共享 WebView2 profile）。
mod exit_guard;
// ADR-449 D1：采集进程隔离（pcap 读写搬到可丢弃 worker；主进程退出永不 join 采集线程）。
mod capture_worker;
#[cfg(windows)]
#[cfg(windows)]
mod assistant_ball;
mod assistant_protocol_capture;
// 热点采集模式批 1（ADR-355 / docs/规划_热点采集模式_v1.md §4~§5）：
// WinRT 移动热点开关 + 热点环境探测（IP Helper）；解析链 / 采集循环零改动。
#[cfg(windows)]
mod assistant_hotspot;
mod battle_truth_state;
// 面板呈现真值适配层（P2.3c）：BattleTruth → PanelInput → PanelSnapshot（判定在 core）。
mod panel_truth_state;
// 每局身份校验（ADR-225 AD-1/AD-3）：锚点 × roster 判定 + 角标裁决的**纯函数层**
// （零 IO / 零全局状态，F12 无状态 reducer；采集流水线与 Tauri 命令共用同一判定）。
mod assistant_identity_verdict;
// 角标探测（ADR-225 AD-2）：二义局的身份裁决（ROI 单源 = tools/badge_calibration/badge_roi.json）。
mod assistant_identity_badge;
// 系统托盘驻留（ADR-118）：打开主窗口 / 开机自启 / 退出应用 + 关闭到托盘一次性提示。
// 整体 Windows 专用（winreg 为 cfg(windows) 依赖；invoke_handler 条目同门禁）。
#[cfg(windows)]
mod assistant_tray;
// 识别引擎（battle-ai 掩码管线）· Tauri 边界：桌面头像匹配的唯一实现（L1-003/L1-013）
mod assistant_recognition;
mod assistant_suggest_lead;
// 赛前 LLM 军师讲解上下文（ADR-071 S1 · ContextBuilder 赛前链）
mod assistant_advisor_context;
// ADR-460 D6：军师偏好对 JSONL 落盘（append-only，数据根 preference_pairs.jsonl）
mod assistant_preference_pairs;
// 2026-12-23 命中素材批：敌方预测/实际动作 JSONL 落盘（append-only，数据根
// enemy_prediction_rows.jsonl；观测素材，不参与建议计算）
mod assistant_prediction_rows;
// 数据包热更（ADR-256 P3 · 下载 + 校验 + 落盘 + 待重启判定）
mod data_pack_updater;
// 一键日志包（ADR-365）：日志窗口 + 脱敏 + 账本/快照合并打包 → `/log-uploads`
mod log_bundle;
// ADR-469b / issue #149：随包价值网 ONNX 字节 IPC（绕开桌面壳 http 静态服务层）
mod bundled_model_bytes;
// ADR-472 D3：版本化验证探针队列（本地 JSONL 事实袋；TS 排水上传诊断通道，判定单点在 probe_ingest）
mod verify_probe_queue;

// ── ADR-256 P3：数据包热更命令（B 方案「立即重启生效」）──────────────

/// 检查并下载数据包；返回「已就绪待重启」的 build_id（None = 无更新或失败静默）。
#[tauri::command]
async fn check_data_pack(app: tauri::AppHandle) -> Option<String> {
    match data_pack_updater::check_and_download(&app).await {
        Ok(v) => v,
        Err(e) => {
            eprintln!("[data_pack] check 失败（静默）: {e}");
            None
        }
    }
}

/// 当前是否「已下载待重启」（跨进程持久判据，启动时调用）。
#[tauri::command]
fn pending_data_pack(app: tauri::AppHandle) -> Option<String> {
    data_pack_updater::pending_build_id(&app)
}

/// 立即重启应用，让已就绪的数据包生效。
///
/// 2026-11-05 修订（CORR-RELEASE-011 重启风暴）：
/// ①无待生效数据包时拒绝重启（此前无条件重启，前端时序竞态下会白重启）；
/// ②防风暴闸——同一 build_id 连续重启达上限即拒绝（结构上采用点已前移到
/// setup 启动期，本闸只是纵深防御，防止同类「重启早于采用」回归把损害封顶）；
/// ③重启前先打取证标记（与 npcap_repair / relaunch_as_admin 同模式）——
/// `app.restart()` 不走正常退出事件，缺标记会让取证把重启误报为「被外部终止」。
#[tauri::command]
fn restart_for_data_pack(app: tauri::AppHandle) -> Result<(), String> {
    let Some(build) = data_pack_updater::pending_build_id(&app) else {
        return Err("无待生效数据包，忽略重启".to_string());
    };
    data_pack_updater::bump_restart_guard(&app, &build)?;
    // 先打标记再重启：重启不走 RunEvent 退出事件（crash_forensics 模块文档约定）
    // ADR-449 D2：重启同样是退出入口 ⇒ 先 arm 守护（采集卡内核时也能保证 worker/webview 清理）。
    crate::exit_guard::arm("data_pack_restart");
    crate::crash_forensics::mark_exit(Some(0), "data_pack_restart");
    app.restart();
}
// 批 11：目标窗口输入注入（首发自动点击取证；整模块 Windows 专用）
#[cfg(windows)]
mod assistant_input;
#[cfg(windows)]
mod native_ocr;
// 2026-11-20 扫图批 B 路线：PP-OCRv5 det 文本检测 + 全图 OCR（依赖 native_ocr rec）
#[cfg(windows)]
mod card_det_ocr;
#[cfg(windows)]
mod vision_pulse;
#[cfg(windows)]
mod selection_button;
mod dto;

use assistant_overlay::AssistantConfig;
use dto::{
    DtoBattleContext, DtoDamageResult, DtoIndividualValues, DtoPetBaseStats, DtoPetStats, DtoSkill,
    DtoWindowCapture,
};

// ── App State ──
pub struct AppState {
    // 预留：数据库连接、战斗引擎实例等（Phase 4 v1 离线核心暂不需要）
}

// ── 持久化写锁（7F-4/N6） ──
// 跨实例互斥由 tauri-plugin-single-instance 承担（二开唤起既有实例，见 run()）；
// 同实例内多命令线程并发读写 teams.json/gateway.json 由本锁串行化（delete_team 的
// read-modify-write 与 save_teams 整包写若交错会互相吞改）。
pub(crate) static PERSISTENCE_LOCK: Mutex<()> = Mutex::new(());

/// 原子写：先写同目录 `*.tmp` 再 rename 覆盖，读侧（load_*）要么见旧完整文件要么见新完整文件。
pub(crate) fn atomic_write(path: &PathBuf, content: &str) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, content).map_err(|e| format!("写入临时文件失败: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("原子替换失败: {e}"))
}

// ── 属性解析辅助 ──
/// 属性英文名 → ElementType（未知返回 None，调用方兜底为中性）。
fn parse_element_type(name: &str) -> Option<damage_core::ElementType> {
    use damage_core::ElementType::*;
    match name {
        "normal" => Some(Normal),
        "grass" => Some(Grass),
        "fire" => Some(Fire),
        "water" => Some(Water),
        "light" => Some(Light),
        "ground" => Some(Ground),
        "ice" => Some(Ice),
        "dragon" => Some(Dragon),
        "electric" => Some(Electric),
        "poison" => Some(Poison),
        "bug" => Some(Bug),
        "fighting" => Some(Fighting),
        "flying" => Some(Flying),
        "cute" => Some(Cute),
        "ghost" => Some(Ghost),
        "dark" => Some(Dark),
        "machine" => Some(Machine),
        "phantom" => Some(Phantom),
        _ => None,
    }
}

// ── 队伍持久化（JSON 文件，app_data_dir/teams.json） ──
/// 队伍文件路径（目录不存在时创建）。
fn teams_file(_app: &AppHandle) -> Result<PathBuf, String> {
    let dir = crate::storage::data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建应用数据目录: {e}"))?;
    Ok(dir.join("teams.json"))
}

/// ADR-274 A13：读取用户通过系统「打开」对话框选定的主题文件。
///
/// 只在用户显式选路后调用；上限 128KB（主题包上限 64KB 的两倍余量），避免误选大文件读爆内存。
#[tauri::command]
fn theme_read_file(path: String) -> Result<String, String> {
    let meta = std::fs::metadata(&path).map_err(|e| format!("无法读取文件：{e}"))?;
    if meta.len() > 128 * 1024 {
        return Err("主题文件超过 128KB".to_string());
    }
    std::fs::read_to_string(&path).map_err(|e| format!("读取失败：{e}"))
}

/// ADR-274 A13：把主题文本写入用户通过「另存为」对话框选定的路径。
#[tauri::command]
fn theme_write_file(path: String, contents: String) -> Result<(), String> {
    if contents.len() > 128 * 1024 {
        return Err("主题内容超过 128KB".to_string());
    }
    std::fs::write(&path, contents).map_err(|e| format!("写入失败：{e}"))
}

/// 保存全部队伍（JS 侧序列化后整包写入，保持唯一真相源在客户端模型层）。
#[tauri::command]
fn save_teams(app: AppHandle, teams_json: String) -> Result<(), String> {
    crate::storage::ensure_writable()?;
    let path = teams_file(&app)?;
    let _guard = PERSISTENCE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    atomic_write(&path, &teams_json)
}

/// 加载全部队伍（文件不存在或损坏时返回空数组）。
#[tauri::command]
fn load_teams(app: AppHandle) -> Result<String, String> {
    let path = teams_file(&app)?;
    match std::fs::read_to_string(&path) {
        Ok(content) => Ok(content),
        Err(_) => Ok("[]".to_string()),
    }
}

/// 删除指定 id 的队伍（Rust 侧原子读写，避免 JS 侧 read-modify-write 竞态）。
#[tauri::command]
fn delete_team(app: AppHandle, team_id: String) -> Result<(), String> {
    crate::storage::ensure_writable()?;
    let path = teams_file(&app)?;
    let _guard = PERSISTENCE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let content = std::fs::read_to_string(&path).unwrap_or_else(|_| "[]".to_string());
    let mut teams: serde_json::Value =
        serde_json::from_str(&content).unwrap_or_else(|_| serde_json::json!([]));
    if let Some(arr) = teams.as_array_mut() {
        arr.retain(|t| {
            t.get("id")
                .and_then(|v| v.as_str())
                .map(|id| id != team_id)
                .unwrap_or(true)
        });
    }
    atomic_write(&path, &teams.to_string())
}

// ── 网关配置持久化（J5，app_data_dir/gateway.json，对齐 teams.json 模式） ──
/// 网关配置文件路径（目录不存在时创建）。
fn gateway_file(_app: &AppHandle) -> Result<PathBuf, String> {
    let dir = crate::storage::data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建应用数据目录: {e}"))?;
    Ok(dir.join("gateway.json"))
}

/// 保存网关基地址（`None` = 清除配置，删文件回落「未配置」语义）。
/// 值为归一化前的用户输入原串（归一化契约在 JS 侧 gatewayConfig，单一真相源在前端模型层）。
#[tauri::command]
fn save_gateway_config(app: AppHandle, server_url: Option<String>) -> Result<(), String> {
    crate::storage::ensure_writable()?;
    let path = gateway_file(&app)?;
    let _guard = PERSISTENCE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    match server_url {
        Some(url) => atomic_write(&path, &url),
        None => {
            if path.exists() {
                std::fs::remove_file(&path).map_err(|e| format!("清除网关配置失败: {e}"))
            } else {
                Ok(())
            }
        }
    }
}

/// 读取网关基地址（文件不存在/空白返回 None；损坏内容按 None 容错）。
#[tauri::command]
fn load_gateway_config(app: AppHandle) -> Result<Option<String>, String> {
    let path = gateway_file(&app)?;
    match std::fs::read_to_string(&path) {
        Ok(content) => {
            let trimmed = content.trim();
            Ok(if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            })
        }
        Err(_) => Ok(None),
    }
}

// ── 我方玩家身份锚点（ADR-080，app_data_dir/assistant_own_identity.json，对齐 teams/gateway 模式）──
/// 身份锚点文件路径（目录不存在时创建）。
fn own_identity_file(_app: &AppHandle) -> Result<PathBuf, String> {
    let dir = crate::storage::data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建应用数据目录: {e}"))?;
    Ok(dir.join("assistant_own_identity.json"))
}

/// 保存我方玩家身份锚点（ADR-080：0x132c f13 / 0x131a f44.f1 / 0x1324 owner_id 同一
/// id 空间的确定性判我依据）。`player_id` 留空 = 清除锚点（删文件回落「未配置」，
/// 对齐 gateway 的 Option 口径）；非数字报错（不猜）。name 可空——仅人读对账，不参与判定。
#[tauri::command]
fn save_assistant_own_identity(app: AppHandle, name: String, player_id: String) -> Result<(), String> {
    crate::storage::ensure_writable()?;
    let trimmed = player_id.trim();
    if trimmed.is_empty() {
        let path = own_identity_file(&app)?;
        let _guard = PERSISTENCE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        if path.exists() {
            std::fs::remove_file(&path).map_err(|e| format!("清除身份锚点失败: {e}"))?;
        }
        return Ok(());
    }
    let pid: u64 = trimmed
        .parse()
        .map_err(|_| format!("玩家ID须为数字（收到 \"{trimmed}\"）"))?;
    let payload = serde_json::json!({ "name": name.trim(), "playerId": pid, "source": "manual" });
    let path = own_identity_file(&app)?;
    let _guard = PERSISTENCE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    atomic_write(&path, &payload.to_string())
}

/// ADR-177 D3（2026-10-22）：采集线程自动写身份锚点（对手 role id 对称消除）。
///
/// 与手动命令共用 `PERSISTENCE_LOCK` + `atomic_write`；调用方已确认文件无有效锚点
/// （manual/legacy/auto 均不覆盖）。`name` 留空——自动解析拿不到我方昵称，不伪造。
pub(crate) fn write_assistant_own_identity_auto(
    path: &std::path::Path,
    player_id: u64,
) -> Result<(), String> {
    if player_id == 0 {
        return Err("自动身份锚点 playerId 必须 > 0".to_string());
    }
    let payload = serde_json::json!({ "name": "", "playerId": player_id, "source": "auto" });
    let _guard = PERSISTENCE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    atomic_write(&path.to_path_buf(), &payload.to_string())
}

/// ADR-225 AD-2/AD-3（2026-10-29）：角标证据刷新身份锚点（`source=badge`）。
///
/// 与 `manual` / `auto` 的关系：manual 仍最高优先——**手动锚点不被角标覆盖**，但角标裁决
/// 照常参与本局身份判定（差异写日志 + 返回值显式告知，供用户发现设置过期，见 ADR-225 AD-3）。
/// 与 auto 共用 `PERSISTENCE_LOCK` + `atomic_write`（互斥、原子）。
///
/// 返回值三态（**不是** Result 的两态：手动优先不是错误，本局判定仍按角标走）：
/// - `Written`：已写入（source=badge）；
/// - `KeptManual { existing }`：存在不一致的手动锚点，按 AD-3 保留手动值（未写盘）；
/// - Err：真实写盘失败。
pub(crate) enum BadgeAnchorWrite {
    Written,
    KeptManual { existing: u64 },
}

pub(crate) fn write_assistant_own_identity_badge(
    path: &std::path::Path,
    player_id: u64,
) -> Result<BadgeAnchorWrite, String> {
    if player_id == 0 {
        return Err("角标身份锚点 playerId 必须 > 0".to_string());
    }
    if let Ok(content) = std::fs::read_to_string(path) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&content) {
            let source = v.get("source").and_then(|s| s.as_str()).unwrap_or("legacy");
            let pid = v.get("playerId").and_then(|p| p.as_u64()).unwrap_or(0);
            if source == "manual" && pid > 0 && pid != player_id {
                log::info!(
                    "[identity] 手动锚点 playerId={pid} 与角标 {player_id} 不一致——保留手动（AD-225 AD-3），本局仍按角标判定，请提示用户核对"
                );
                return Ok(BadgeAnchorWrite::KeptManual { existing: pid });
            }
            // 同值且非 manual ⇒ 无需重写（省一次写盘；内容等价）。
            if pid == player_id && source != "legacy" {
                return Ok(BadgeAnchorWrite::Written);
            }
        }
    }
    let payload = serde_json::json!({ "name": "", "playerId": player_id, "source": "badge" });
    let _guard = PERSISTENCE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    atomic_write(&path.to_path_buf(), &payload.to_string())?;
    Ok(BadgeAnchorWrite::Written)
}

/// 读取我方玩家身份锚点（`Some(json)` = 已配置；None = 未配置）。
/// 损坏 / playerId 缺失或非正数 ⇒ None（**锚点宁缺毋假**，L1-019）。
///
/// ADR-392：额外回传 `stale` / `ageSeconds`（mtime 距今；阈值单源 =
/// `ANCHOR_STALE_AFTER_SECS`）——TS 真值链与 Rust 采集管线共用同一道新鲜度门，
/// 陈旧锚点不再享受「手动最高优先」（好友对战侧别判反的根因之一）。
#[tauri::command]
fn load_assistant_own_identity(app: AppHandle) -> Result<Option<String>, String> {
    let path = own_identity_file(&app)?;
    let Ok(content) = std::fs::read_to_string(&path) else {
        return Ok(None);
    };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&content) else {
        return Ok(None);
    };
    let pid = v.get("playerId").and_then(|p| p.as_u64()).unwrap_or(0);
    if pid == 0 {
        return Ok(None);
    }
    let name = v.get("name").and_then(|n| n.as_str()).unwrap_or("");
    // ADR-177 D3：source 加法回传（auto/manual/migrated；旧文件无该键 = legacy）。
    let source = v.get("source").and_then(|s| s.as_str()).unwrap_or("legacy");
    // ADR-392：新鲜度（读不到 mtime/时钟回拨 ⇒ stale=true，宁缺毋假）。
    let age_seconds = std::fs::metadata(&path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| std::time::SystemTime::now().duration_since(t).ok())
        .map(|d| d.as_secs());
    let stale = !matches!(age_seconds, Some(a) if a <= crate::assistant_identity_verdict::ANCHOR_STALE_AFTER_SECS);
    Ok(Some(
        serde_json::json!({
            "name": name,
            "playerId": pid,
            "source": source,
            "ageSeconds": age_seconds,
            "stale": stale,
        })
        .to_string(),
    ))
}

/// ADR-225 AD-2（2026-10-29）：角标探测 —— 二义局的身份裁决命令。
///
/// 调用时机：前端收到 `identity_verdict` 事件且 `needsBadgeProbe=true`（每局至多一次）。
/// 流程：找游戏窗口 → 按 `badge_roi.json` 的 ROI 取帧 → rec-only OCR → 解析数字 →
/// 三条出口（换号参战 / 真观战 / 读不出维持 unknown）→ 需要时刷新锚点（`source=badge`）。
///
/// 失败一律返回 `mode=unknown` + `reason`（**不抛 Err**：前端据此维持三态机的 unknown 态，
/// 不需要区分「探测失败」与「探测不可用」——两者对显示口径等价，L1-019 不猜）。
#[tauri::command]
async fn assistant_badge_probe(
    app: AppHandle,
    process_name: String,
    side_player_ids: Vec<u64>,
) -> Result<assistant_identity_badge::BadgeProbeOutcome, String> {
    use assistant_identity_badge::{verdict_from_ocr_text, BadgeProbeOutcome};

    // 截图 + OCR 是阻塞链（~50-150ms），放 blocking 池，不占命令线程。
    let read = tauri::async_runtime::spawn_blocking(move || {
        assistant_identity_badge::read_badge_text(&process_name, 120)
    })
    .await
    .map_err(|e| format!("角标探测任务失败: {e}"))?;

    let (text, _fw, _fh) = match read {
        Ok(v) => v,
        Err(reason) => {
            log::info!("[badge-probe] 探测未完成：{reason}");
            return Ok(BadgeProbeOutcome::failed(reason));
        }
    };

    let (verdict, badge_id) = verdict_from_ocr_text(&text, &side_player_ids);
    // ADR-409 / ADR-433 D1：裁决 + OCR 原文回写采集侧——采集侧持有 0x3bc/锚点/回合证据，
    // 是身份判定的**单点**；命令侧裁决只在无名单时兜底。回写原文后由两步法重判，
    // 角标读错/不等不会覆盖已成立的参战正证。
    assistant_identity_badge::note_badge_verdict(verdict.identity, text.clone());
    let mut anchor_written = false;
    let mut note: Option<String> = None;
    if verdict.should_refresh_anchor {
        if let Some(pid) = verdict.identity.my_side() {
            match own_identity_file(&app)
                .and_then(|path| write_assistant_own_identity_badge(&path, pid))
            {
                Ok(BadgeAnchorWrite::Written) => {
                    anchor_written = true;
                    log::info!("[badge-probe] 锚点已刷新为 playerId={pid}（source=badge）");
                }
                Ok(BadgeAnchorWrite::KeptManual { existing }) => {
                    // 手动优先（AD-3）：本局仍按角标判定，但锚点文件保持手动值。
                    note = Some(format!(
                        "已保留手动锚点 {existing}（角标读到 {pid}），本局按角标判定；请在设置中核对"
                    ));
                }
                Err(e) => {
                    note = Some(format!("锚点写入失败（本局仍按角标判定）: {e}"));
                }
            }
        }
    }
    let mut outcome = BadgeProbeOutcome::from_verdict(verdict, badge_id, text.trim().to_string(), anchor_written);
    if let Some(n) = note {
        outcome.reason = Some(n);
    }
    Ok(outcome)
}

/// ADR-177 D4（2026-10-22）：读取记录模式（设置页/启动闸；缺省=false=assist）。
#[tauri::command]
fn assistant_get_record_mode(app: AppHandle) -> bool {
    assistant_mode::read_record_mode(&app)
}

/// ADR-177 D4：切换记录模式——落盘 + 立即显隐球窗；局内识别启动闸在前端。
/// 记录模式只隐藏悬浮球/不启动截图轮询；协议采集、账本、PVP 上报、导出/上传不受影响。
#[tauri::command]
fn assistant_set_record_mode(app: AppHandle, enabled: bool) -> Result<(), String> {
    assistant_mode::write_record_mode(&app, enabled)?;
    #[cfg(windows)]
    {
        if enabled {
            assistant_ball::hide();
        } else {
            assistant_ball::show();
        }
    }
    log::info!(
        target: "loy::assistant",
        "[mode] 记录模式={enabled}（悬浮球{}；局内识别{}）",
        if enabled { "隐藏" } else { "显示" },
        if enabled { "不启动" } else { "可启动" }
    );
    Ok(())
}

/// ADR-214（2026-10-29）：读取自动开局开关（缺省 true = 自动；记录模式仍硬闸）。
#[tauri::command]
fn assistant_get_auto_start_mode(app: AppHandle) -> bool {
    assistant_mode::read_auto_start_mode(&app)
}

/// ADR-437（2026-12-01）：读取「画面识别」总开关（缺省 true = 读屏识别可用）。
#[tauri::command]
fn assistant_get_vision_capture(app: AppHandle) -> bool {
    assistant_mode::read_vision_capture_enabled(&app)
}

/// ADR-437：切换「画面识别」总开关——落盘 + 立即同步执行侧闸。
///
/// 关闭（纯协议模式）= 助手不再读取游戏画面：帧池 / xcap 兜底 / ROI 直采 / 脉冲 watcher
/// 全部拒绝取帧，**并当场释放常驻 GraphicsCaptureSession** ⇒ Windows 11 沿被采集窗口画的
/// 黄色「正在被采集」边框消失。协议采集、账本、统计上报、对局记录不受影响。
/// 返回归一化后的实际值（前端据此回显，避免与执行侧分叉）。
#[tauri::command]
fn assistant_set_vision_capture(app: AppHandle, enabled: bool) -> Result<bool, String> {
    assistant_mode::write_vision_capture_enabled(&app, enabled)?;
    frame_pool::set_vision_capture_enabled(enabled);
    log::info!(
        target: "loy::assistant",
        "[mode] 画面识别={enabled}（{}）",
        if enabled {
            "读屏识别可用"
        } else {
            "纯协议模式：全部取帧已停，采集会话已释放"
        }
    );
    Ok(enabled)
}

/// ADR-214：切换自动开局 / 手动开局——只落盘，前端每次 0x3bc 现读现判（无需重启）。
///
/// 不在 Rust 侧缓存：自动开局的判定点在前端 `starter_lineup` 事件，读一次即可；
/// 缓存反而要处理「设置页改了但主窗没收到」的同步问题（L1-016 单点）。
#[tauri::command]
fn assistant_set_auto_start_mode(app: AppHandle, enabled: bool) -> Result<(), String> {
    assistant_mode::write_auto_start_mode(&app, enabled)?;
    log::info!(
        target: "loy::assistant",
        "[mode] 自动开局={enabled}（{}）",
        if enabled { "首发 6 只呈现后自动起会话" } else { "仅点球/热键手动开局" }
    );
    Ok(())
}

// ── 版本门禁（9E-2，2026-09-10）：{gateway}/api/config 的 global_min_app_version 比对 ──
// 协议：服务端 config.rs:53 硬编码下发 "1.0.0"（/app/latest 系 null 占位不可用）；
// 本地版本 < 服务端最低版本 → 强更。与 Flutter main.dart ForceUpdateDialog 链同语义：
// 检查失败/离线静默放行（离线可用，不阻断用户），只在明确「低于最低版本」时拦截。

/// 门禁检查结果（启动强更弹窗与设置页手动检查共用一套逻辑）。
struct VersionGateReport {
    gateway_configured: bool,
    local_version: String,
    /// 服务端下发的 global_min_app_version（拉取失败/未下发为空串）
    min_version: String,
    update_required: bool,
    error: Option<String>,
    /// 服务端 app_releases 登记的最新桌面版本（ADR-069 桌面端消费；未登记为 None）
    latest: Option<LatestRelease>,
}

/// 服务端 app_releases 登记的最新桌面版本（`GET {gateway}/app/latest?platform=windows`）。
///
/// 与 `global_min_app_version`（最低可运行版本，门禁用）语义不同：本结构是**最新可下载
/// 版本**（「发现新版本 → 提供下载入口」用）。两者可同时下发，前端分别消费。
#[derive(Debug, Clone, serde::Serialize)]
struct LatestRelease {
    platform: String,
    version: String,
    version_code: i64,
    download_url: String,
    release_notes: String,
    is_force: bool,
    min_app_version: String,
}

/// 是否 http/https 绝对地址（下载直链的最低门槛：先挡住 file:// 与相对路径）。
fn is_http_url(raw: &str) -> bool {
    let s = raw.trim().to_ascii_lowercase();
    s.starts_with("http://") || s.starts_with("https://")
}

/// 本地版本是否低于最新登记版本（「发现新版本」判定）。
///
/// 空版本号 ⇒ false（服务端未登记时不得提示更新）；比较用协议层 semver
/// （`battle-protocol` version_compare，与门禁判定同一实现，避免两套版本语义）。
fn has_newer_version(local: &str, latest_version: &str) -> bool {
    let latest = latest_version.trim();
    !latest.is_empty() && battle_protocol::semver_less_than(local, latest)
}

/// 打开外链前的完整校验：仅 http/https，且 host 必须解析到**公网**地址。
///
/// 拒绝 localhost / `*.local` / 字面量与解析结果中的环回、私有、链路本地、未指定地址
/// —— 防把用户导向内网服务或被当作探测跳板（与 `deploy/_register_app_release.py`
/// 的 URL 侧校验同口径）。DNS 解析是阻塞调用，调用方须置于 `spawn_blocking`。
fn validate_public_http_url(raw: &str) -> Result<(), String> {
    use std::net::{IpAddr, ToSocketAddrs};

    let url = raw.trim();
    if !is_http_url(url) {
        return Err("仅允许 http/https 链接".to_string());
    }
    let after_scheme = &url[url.find("://").unwrap() + 3..];
    let host_end = after_scheme
        .find(|c| c == '/' || c == '?' || c == '#')
        .unwrap_or(after_scheme.len());
    let authority = &after_scheme[..host_end];
    let host_port = authority.rsplit('@').next().unwrap_or(authority); // 去 userinfo
    let host = host_port.split(':').next().unwrap_or(host_port); // 去端口
    if host.is_empty() {
        return Err("链接缺少主机名".to_string());
    }
    let hostname = host.trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
    if hostname == "localhost" || hostname.ends_with(".localhost") || hostname.ends_with(".local") {
        return Err(format!("拒绝本机/局域网地址：{host}"));
    }

    let addrs: Vec<IpAddr> = match hostname.parse::<IpAddr>() {
        Ok(ip) => vec![ip], // 字面量 IP
        Err(_) => (host, 0u16)
            .to_socket_addrs()
            .map_err(|e| format!("域名解析失败：{e}"))?
            .map(|s| s.ip())
            .collect(),
    };
    if addrs.is_empty() {
        return Err("域名未解析出地址".to_string());
    }
    for ip in addrs {
        let blocked = match ip {
            IpAddr::V4(v4) => {
                v4.is_loopback()
                    || v4.is_private()
                    || v4.is_link_local()
                    || v4.is_broadcast()
                    || v4.is_documentation()
                    || v4.is_unspecified()
                    || v4.octets()[0] == 0
            }
            IpAddr::V6(v6) => {
                v6.is_loopback()
                    || v6.is_unspecified()
                    || (v6.segments()[0] & 0xfe00) == 0xfc00 // fc00::/7 唯一本地
                    || (v6.segments()[0] & 0xffc0) == 0xfe80 // fe80::/10 链路本地
            }
        };
        if blocked {
            return Err(format!("拒绝非公网地址：{ip}"));
        }
    }
    Ok(())
}

/// 拉取 {gateway}/api/config 并解析 global_min_app_version（5s 超时；响应非 JSON 视为指向静态站点）。
async fn fetch_global_min_app_version(base: &str) -> Result<String, String> {
    let url = format!("{}/api/config", base.trim_end_matches('/'));
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|e| format!("HTTP 客户端构建失败: {e}"))?;
    let text = client
        .get(&url)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("无法连接服务器: {e}"))?
        .error_for_status()
        .map_err(|e| format!("服务端响应异常: {e}"))?
        .text()
        .await
        .map_err(|e| format!("读取响应失败: {e}"))?;
    let json: serde_json::Value = serde_json::from_str(&text)
        .map_err(|_| "响应不是 JSON（地址可能指向了静态站点）".to_string())?;
    Ok(json
        .get("global_min_app_version")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string())
}

/// 拉取 {gateway}/app/latest?platform=windows（ADR-069 客户端版本发布链）。
///
/// 返回 `Ok(None)` 的三种情形：服务端未登记桌面版本（`version` 为 null）、版本号为空、
/// 或安装包直链缺失 / 非 http(s)（没有可用下载入口时不提示「发现新版本」，避免
/// 「发现了却下不了」）。网络失败 → `Err`，调用方按离线静默处理，不阻断本地功能。
async fn fetch_latest_release(base: &str) -> Result<Option<LatestRelease>, String> {
    let url = format!("{}/app/latest?platform=windows", base.trim_end_matches('/'));
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|e| format!("HTTP 客户端构建失败: {e}"))?;
    let text = client
        .get(&url)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("无法连接服务器: {e}"))?
        .error_for_status()
        .map_err(|e| format!("服务端响应异常: {e}"))?
        .text()
        .await
        .map_err(|e| format!("读取响应失败: {e}"))?;
    let json: serde_json::Value = serde_json::from_str(&text)
        .map_err(|_| "响应不是 JSON（地址可能指向了静态站点）".to_string())?;

    let version = json
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let download_url = json
        .get("download_url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if version.is_empty() || !is_http_url(&download_url) {
        return Ok(None);
    }
    Ok(Some(LatestRelease {
        platform: json
            .get("platform")
            .and_then(|v| v.as_str())
            .unwrap_or("windows")
            .to_string(),
        version,
        version_code: json.get("version_code").and_then(|v| v.as_i64()).unwrap_or(0),
        download_url,
        release_notes: json
            .get("release_notes")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        is_force: json.get("is_force").and_then(|v| v.as_bool()).unwrap_or(false),
        min_app_version: json
            .get("min_app_version")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
    }))
}

/// 生产服务端基地址（2026-10-28 用户口径：在线功能地址固定，不再有用户可配置网关）。
///
/// 与前端 `desktop-app/src/lib/gatewayConfig.ts` 的 `PRODUCTION_SERVER_URL` 同值；
/// Rust 侧仅版本门禁拉取用，读固定常量、不再读 gateway.json（旧文件保持原样，不再消费）。
const DEFAULT_GATEWAY_SERVER_URL: &str = "https://loyshowdown.com";

/// 执行完整门禁检查：网关未配置 → 离线语义放行；拉取失败 → 静默（error 带原因，不拦截）。
///
/// 2026-09-25（ADR-069）：除最低版本外，同时拉取 app_releases 的**最新桌面版本**，
/// 供设置页「发现新版本 → 下载」与启动门禁给出下载入口。两项独立失败：
/// 最低版本失败不影响最新版本（反之亦然），任一成功即可用。
async fn perform_version_gate_check(app: &AppHandle) -> VersionGateReport {
    let local_version = app.package_info().version.to_string();
    let base = DEFAULT_GATEWAY_SERVER_URL.to_string();
    let (min_version, error) = match fetch_global_min_app_version(&base).await {
        Ok(v) => (v, None),
        Err(e) => (String::new(), Some(e)),
    };
    let latest = fetch_latest_release(&base).await.unwrap_or(None);
    // min 为空（未下发/拉取失败）不拦截；比对用协议层 semver（battle-protocol version_compare）
    let update_required = error.is_none()
        && !min_version.is_empty()
        && battle_protocol::semver_less_than(&local_version, &min_version);
    VersionGateReport {
        gateway_configured: true,
        local_version,
        min_version,
        update_required,
        error,
        latest,
    }
}

/// 启动门禁（9E-2）：违规时弹原生强更模态。默认按钮=退出应用；「仍要继续」放行。
///
/// 2026-09-25（ADR-069）：此前提示语只说「请到官方渠道下载」——当时 `/app/latest` 为
/// null 占位、桌面无安装包分发通道；现发布链已通，故在弹窗中直接给出**最新版本号与
/// 下载直链**（原生消息框不支持可点击链接，故给出可直接复制的地址）。
/// 硬阻断仍不保留默认逃生口之外的额外拦截（服务端配置失误不应变成全员无法启动）。
fn run_startup_version_gate(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let report = perform_version_gate_check(&app).await;
        // 诊断（debug 构建控制台可见）：门禁三态留痕，发布构建静默
        eprintln!(
            "[version_gate] configured={} local={} min={:?} required={} latest={:?} err={:?}",
            report.gateway_configured,
            report.local_version,
            report.min_version,
            report.update_required,
            report.latest.as_ref().map(|l| l.version.as_str()),
            report.error
        );
        if !report.update_required {
            return;
        }
        let download_hint = match report.latest.as_ref() {
            Some(l) => format!(
                "最新版本：{}（当前 {}）\n下载地址：{}\n\n覆盖安装即可，本地数据保留。",
                l.version, report.local_version, l.download_url
            ),
            None => format!("当前版本 {}。\n\n请到官方渠道下载新版本后重试。", report.local_version),
        };
        let msg = format!(
            "当前版本 {} 低于服务端要求的最低版本 {}。\n\n{}继续使用旧版本可能无法正常对局。",
            report.local_version, report.min_version, download_hint
        );
        let app_for_dialog = app.clone();
        // dialog 插件约束：blocking_show 不能在主线程调用（会冻结事件循环），开独立线程
        std::thread::spawn(move || {
            use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
            let exit = app_for_dialog
                .dialog()
                .message(msg)
                .title("需要更新")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom(
                    "退出应用".to_string(),
                    "仍要继续".to_string(),
                ))
                .blocking_show();
            if exit {
                crate::crash_forensics::mark_exit(Some(0), "version_gate_exit");
                app_for_dialog.exit(0);
            }
        });
    });
}

/// 设置页手动「检查更新」（9E-2）：复用启动门禁逻辑，结构化结果交前端渲染
/// （前端只做 toast/弹窗分流，比对口径单一真相源在 Rust）。
///
/// 2026-09-25（ADR-069）增量字段：`latestVersion` / `latestDownloadUrl` / `latestReleaseNotes`
/// / `latestIsForce` / `hasUpdate`（本地 < 最新）。`hasUpdate` 为 true 时前端弹「发现新版本」
/// 并给下载按钮。
#[tauri::command]
async fn check_app_update(app: AppHandle) -> Result<serde_json::Value, String> {
    let r = perform_version_gate_check(&app).await;
    let latest = r.latest.as_ref();
    let has_update = latest
        .map(|l| has_newer_version(&r.local_version, &l.version))
        .unwrap_or(false);
    Ok(serde_json::json!({
        "gatewayConfigured": r.gateway_configured,
        "localVersion": r.local_version,
        "minVersion": r.min_version,
        "updateRequired": r.update_required,
        "error": r.error,
        "hasUpdate": has_update,
        "latestVersion": latest.map(|l| l.version.clone()),
        "latestPlatform": latest.map(|l| l.platform.clone()),
        "latestVersionCode": latest.map(|l| l.version_code),
        "latestDownloadUrl": latest.map(|l| l.download_url.clone()),
        "latestReleaseNotes": latest.map(|l| l.release_notes.clone()),
        "latestIsForce": latest.map(|l| l.is_force),
    }))
}

/// 用系统默认程序打开版本下载直链（「发现新版本 → 下载」按钮）。
///
/// 安全边界：先做完整校验（仅 http/https + host 解析到公网，见
/// [validate_public_http_url]），再交 shell 插件打开——即使服务端登记被污染，
/// 也不会把用户导向内网/本机地址。校验含 DNS 解析（阻塞），故置于 `spawn_blocking`。
#[tauri::command]
async fn open_release_download(app: AppHandle, url: String) -> Result<(), String> {
    let target = url.trim().to_string();
    let checked = target.clone();
    tauri::async_runtime::spawn_blocking(move || validate_public_http_url(&checked))
        .await
        .map_err(|e| format!("校验任务失败: {e}"))??;
    // ShellExt 提供 shell()；仅 Rust 侧调用（不经前端 IPC），故无需 capabilities 授权项。
    use tauri_plugin_shell::ShellExt;
    app.shell()
        .open(target, None)
        .map_err(|e| format!("打开下载链接失败: {e}"))
}

/// 把人工标注的 truth.json 直写回样本目录 `recog_verify/{device}/{epoch_seq}/truth.json`。
///
/// `root_dir`：样本根目录绝对路径（前端经 Tauri dialog 选目录获得，如 adb pull 落地的 recog_verify）。
/// `sample_dir`：相对路径（device/epoch_seq，来自 webkitdirectory 的相对目录）。
/// `truth_json`：待写入的 truth 内容（JSON 字符串）。
///
/// 安全前提：只允许写入 root_dir 下的相对子目录；`sample_dir` 含绝对路径或 `..` 成分时拒绝，防路径穿越。
#[tauri::command]
fn save_truth(root_dir: String, sample_dir: String, truth_json: String) -> Result<(), String> {
    let root = PathBuf::from(&root_dir);
    let rel = PathBuf::from(&sample_dir);
    if rel.is_absolute()
        || rel
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("非法样本目录（须为 device/epoch_seq 相对路径）".to_string());
    }
    let dir = root.join(&rel);
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建样本目录失败: {e}"))?;
    std::fs::write(dir.join("truth.json"), truth_json).map_err(|e| format!("写入 truth.json 失败: {e}"))
}

/// 把标定产出的 `regions_*.json` 直写到目标目录（如 `assets/config/`）。
///
/// `root_dir`：目标根目录绝对路径（前端经 Tauri dialog 选目录获得，如项目 `assets/config`）。
/// `file_name`：文件名（如 `regions_mobile_2_23(2670x1200).json`，仅允许文件名，禁止路径成分）。
/// `content`：待写入的 regions JSON 字符串。
///
/// 安全前提：只允许写入 root_dir 下、以纯文件名的文件；`file_name` 含路径分隔符或 `..` 成分时拒绝，防路径穿越。
#[tauri::command]
fn save_regions(root_dir: String, file_name: String, content: String) -> Result<(), String> {
    let root = PathBuf::from(&root_dir);
    let fname = PathBuf::from(&file_name);
    if fname.is_absolute()
        || fname
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::CurDir))
    {
        return Err("非法文件名（须为纯文件名，如 regions_mobile_2_23.json）".to_string());
    }
    std::fs::create_dir_all(&root).map_err(|e| format!("创建目标目录失败: {e}"))?;
    std::fs::write(root.join(&fname), &content).map_err(|e| format!("写入 regions 失败: {e}"))?;
    // 标定保存双更新（2026-10-12 用户口径）：主写成功后把 regions_*.json 镜像回写仓库源，
    // 消除「运行时档（exe 旁）与 git 源档」双向失 sync（事故：仓库能量修复没到运行时、
    // 运行时标定没回仓库）。镜像失败仅记日志，不阻断主写（主目标已成功）。
    if let Some(p) = mirror_regions_to_repo(&root, &file_name, &content) {
        log::info!(target: "loy::assistant", "[save_regions] 已镜像回写仓库源: {}", p.display());
    }
    Ok(())
}

/// 校验热更标定档文件名（`regions_*.json` 纯文件名，禁路径穿越）。
fn validate_region_override_file_name(file_name: &str) -> Result<(), String> {
    let fname = PathBuf::from(file_name);
    if fname.is_absolute()
        || fname
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::CurDir))
        || !file_name.starts_with("regions_")
        || !file_name.ends_with(".json")
        || file_name.contains('/')
        || file_name.contains('\\')
        || file_name.contains("..")
    {
        return Err("非法标定文件名（须为 regions_*.json 纯文件名）".to_string());
    }
    Ok(())
}

/// 把热更标定档写到指定 `regions_override` 目录（路径可单测；不依赖进程级存储布局）。
fn write_regions_override_at(override_dir: &Path, file_name: &str, content: &str) -> Result<PathBuf, String> {
    validate_region_override_file_name(file_name)?;
    std::fs::create_dir_all(override_dir).map_err(|e| format!("创建 regions_override 失败: {e}"))?;
    let path = override_dir.join(file_name);
    std::fs::write(&path, content).map_err(|e| format!("写入标定 override 失败: {e}"))?;
    Ok(path)
}

/// 从指定 `regions_override` 目录读热更标定档（不存在/非法名返回 Err）。
fn read_regions_override_at(override_dir: &Path, file_name: &str) -> Result<String, String> {
    validate_region_override_file_name(file_name)?;
    let path = override_dir.join(file_name);
    if !path.is_file() {
        return Err("文件不存在".to_string());
    }
    std::fs::read_to_string(&path).map_err(|e| format!("读取标定 override 失败: {e}"))
}

/// 把标定热更档写入稳定数据目录 `<data_dir>/regions_override/`（2026-12-17 根治）。
///
/// 与 `save_regions` 分开：override 是运行时热更层，优先于内置档、**不回写仓库源**；
/// 远端校准包下载后落这里，下一次识别 `loadRegionConfigWithOverride` 直读生效。
///
/// 落盘位置曾经是 exe 旁 `assets/config/regions_override/`，换候选包/重装换目录即丢失，
/// 而 localStorage 的 `applied_version` 共享 → 跳过重下 → 标定档永久失配；
/// 现改为稳定 `data_dir`（跨构建持久，遵守 ADR-182 自定义存储根）。
#[tauri::command]
fn save_regions_override(file_name: String, content: String) -> Result<(), String> {
    crate::storage::ensure_writable()?;
    let path = write_regions_override_at(&crate::storage::regions_override_dir(), &file_name, &content)?;
    log::info!(target: "loy::assistant", "[save_regions_override] 已写入热更档: {}", path.display());
    Ok(())
}

/// 读取稳定数据目录 `<data_dir>/regions_override/` 下的热更标定档。
///
/// 供前端 `loadRegionConfigWithOverride` 优先读取（旧 exe 旁 override 目录保留作兼容回退）。
#[tauri::command]
fn load_regions_override(file_name: String) -> Result<String, String> {
    read_regions_override_at(&crate::storage::regions_override_dir(), &file_name)
}

/// 可选种子文件热更缓存白名单（ADR-207）。
///
/// 与 Rust 服务端 `routes/seed_files.rs` 的 `ALLOWED_SEED_FILES` 同名单：新增成员
/// 两侧同步 + ADR-207 §3 回写。此处白名单的作用是**限定可读写的缓存位**，防前端
/// 借这对命令读写任意文件。
const SEED_CACHE_FILES: &[&str] = &["training_reference.json", "skill_id_alias.json"];

/// 读取种子热更缓存（ADR-207）。文件不存在返回 `Ok(None)`（前端回退打包副本）。
#[tauri::command]
fn read_seed_cache(file_name: String) -> Result<Option<String>, String> {
    if !SEED_CACHE_FILES.contains(&file_name.as_str()) {
        return Err(format!("非法种子文件名: {file_name}"));
    }
    let path = crate::storage::data_dir().join("seed_cache").join(&file_name);
    match std::fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(format!("读取种子缓存失败: {err}")),
    }
}

/// 写入种子热更缓存（ADR-207）：`.tmp` 原子替换，尊重 ADR-182 只读降级。
#[tauri::command]
fn save_seed_cache(file_name: String, content: String) -> Result<(), String> {
    if !SEED_CACHE_FILES.contains(&file_name.as_str()) {
        return Err(format!("非法种子文件名: {file_name}"));
    }
    crate::storage::ensure_writable()?;
    let dir = crate::storage::data_dir().join("seed_cache");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建 seed_cache 失败: {e}"))?;
    let tmp = dir.join(format!("{file_name}.tmp"));
    std::fs::write(&tmp, content.as_bytes()).map_err(|e| format!("写入种子缓存失败: {e}"))?;
    std::fs::rename(&tmp, dir.join(&file_name)).map_err(|e| format!("替换种子缓存失败: {e}"))?;
    log::info!(target: "loy::seed", "[save_seed_cache] 已更新热更缓存: {file_name}");
    Ok(())
}

/// 探测 exe 祖先链上的仓库根（`.git` 标记），返回其 `assets/config`。
///
/// 纯路径逻辑（不读内容、不创建目录），供 `mirror_regions_to_repo` 与单测复用：
/// - dev 直跑 `target/release/*.exe`：祖先链命中仓库根 → 镜像目标 = 仓库 `assets/config`；
/// - 安装态（AppData 下无 `.git` 祖先）→ None，不镜像；
/// - dev 态主目录本就是仓库 `assets/config` → 由调用方做同目录判等跳过。
fn find_repo_assets_config_for_exe(exe_path: &Path) -> Option<PathBuf> {
    let start = exe_path.parent()?;
    start
        .ancestors()
        .find(|d| d.join(".git").exists())
        .map(|repo_root| repo_root.join("assets").join("config"))
}

/// 把 regions_*.json 主写内容镜像回写仓库源。返回写回路径；无需镜像 / 失败返回 None。
///
/// 只镜像 `regions_*.json`（标定档）：模板热更产物（head_*.bin/.b64 等）同样走
/// `save_regions` 落盘，但属运行时产物，禁止灌进 git 源档。
fn mirror_regions_to_repo(primary_root: &Path, file_name: &str, content: &str) -> Option<PathBuf> {
    if !(file_name.starts_with("regions_") && file_name.ends_with(".json")) {
        return None;
    }
    let repo_cfg = find_repo_assets_config_for_exe(&std::env::current_exe().ok()?)?;
    if !repo_cfg.exists() {
        return None;
    }
    // canonicalize 判等（防大小写/分隔符形态差异把同目录误判为异目录）
    let same_dir = match (primary_root.canonicalize(), repo_cfg.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => primary_root == repo_cfg,
    };
    if same_dir {
        return None;
    }
    let target = repo_cfg.join(file_name);
    match std::fs::write(&target, content) {
        Ok(()) => Some(target),
        Err(e) => {
            log::warn!(target: "loy::assistant", "[save_regions] 镜像回写仓库源失败（{}）：{e}", target.display());
            None
        }
    }
}

#[cfg(test)]
mod parse_roi_filename_ms_tests {
    //! 训练 ROI 文件名时间戳解析单测（语义格式判别 + 旧格式拒收）。

    use super::*;

    #[test]
    fn parses_semantic_formats_and_rejects_legacy() {
        // 新格式：ms 是唯一 13 位数字段（scene/区域id 均可含下划线）。
        assert_eq!(
            parse_roi_filename_ms("roi_battle_7skills_1791885195036_7_battle7_enemy_skill_banner.png"),
            Some(1791885195036)
        );
        assert_eq!(
            parse_roi_filename_ms("region_starter_starter_popup_header_1791885195036.jpg"),
            Some(1791885195036)
        );
        // 旧格式（第 2 段即 ms，无场景语义）：不入训练集。
        assert_eq!(parse_roi_filename_ms("roi_1791838572048_4_battle7_ally_skill_banner.png"), None);
        // 无时间戳 / 多 13 位数字段歧义 / 非图扩展名：拒收。
        assert_eq!(parse_roi_filename_ms("roi_battle_banner.png"), None);
        assert_eq!(
            parse_roi_filename_ms("roi_a_1791885195036_1_x_1791885195999_y.png"),
            None
        );
        assert_eq!(parse_roi_filename_ms("roi_battle_1791885195036_1_id.txt"), None);
    }
}

#[cfg(test)]
mod training_material_whitelist_tests {
    //! CORR-RECOG-024 训练素材白名单单测：②a 小头像族入批，横幅/按钮拒收。

    use super::*;

    #[test]
    fn admits_avatar_family_only() {
        // ②a 素材：头像族 / 换人待选卡 / 共鸣魔法图标。
        assert!(is_training_material_name(
            "region_lineup_selection_left_pet_1_avatar_1791885195036.jpg"
        ));
        assert!(is_training_material_name(
            "region_battle_ally_pet_avatar_1791885195036.jpg"
        ));
        assert!(is_training_material_name(
            "region_battle_jini_to_be_deployed_2_1791885195036.jpg"
        ));
        assert!(is_training_material_name(
            "region_battle_Resonant_Magic_1_2_1791885195036.jpg"
        ));
    }

    #[test]
    fn rejects_banner_and_button() {
        // ①横幅（推进回合）与③按钮（辅助判定）都不是素材。
        assert!(!is_training_material_name(
            "roi_battle_7skills_1791885195036_7_battle7_enemy_skill_banner.png"
        ));
        assert!(!is_training_material_name(
            "region_battle_fainted_notice_1791885195036.jpg"
        ));
        assert!(!is_training_material_name(
            "region_battle_ui_skill_replace_button_1791885195036.jpg"
        ));
        assert!(!is_training_material_name(
            "region_battle_Backpack_Resonant_Magic__button_1791885195036.jpg"
        ));
    }
}
#[cfg(test)]
mod crop_rotated_tests {
    //! 转正裁剪单测（2026-10-14 用户纠：轴对齐裁倾斜区域缺角、样本角度不统一）。
    //!
    //! 核心断言：源图中按角度 θ 画的旋转矩形，经 crop_region_rotated(θ) 转正后
    //! **完整入图**（四角不缺）——这正是轴对齐裁剪做不到的（对照组验证）。

    use super::*;

    /// 合成源图：中心 (cx,cy) 处画 w×h、绕中心顺时针转 θ 度的白色矩形（黑底）。
    /// 点在矩形内判定用与采样映射互逆的正变换。
    fn rotated_rect_image(size: u32, cx: f64, cy: f64, w: f64, h: f64, deg: f64) -> xcap::image::RgbaImage {
        let theta = deg.to_radians();
        let (sin, cos) = (theta.sin(), theta.cos());
        let mut img = xcap::image::RgbaImage::new(size, size);
        for y in 0..size {
            for x in 0..size {
                // 源点 → 局部坐标（正变换的逆：dx = ox·cos + oy·sin, dy = -ox·sin + oy·cos）。
                let ox = f64::from(x) + 0.5 - cx;
                let oy = f64::from(y) + 0.5 - cy;
                let dx = ox * cos + oy * sin;
                let dy = -ox * sin + oy * cos;
                // +0.75 边距：邻近像素中心略出矩形也涂白，双线性混边不影响角点断言。
                if dx.abs() < w / 2.0 + 0.75 && dy.abs() < h / 2.0 + 0.75 {
                    img.put_pixel(x, y, xcap::image::Rgba([255, 255, 255, 255]));
                }
            }
        }
        img
    }

    /// 旋转矩形转正后完整入图：四角白、无黑缺角（轴对齐裁剪对照组必缺角）。
    #[test]
    fn rotated_rect_completes_after_upright_crop() {
        for deg in [-19.65f64, -8.89, 0.0, 14.55] {
            let img = rotated_rect_image(200, 100.0, 100.0, 40.0, 80.0, deg);
            let out = crop_region_rotated(&img, 100.0, 100.0, 40, 80, deg);
            // 四角像素必须是白（矩形完整覆盖输出 = 不缺角）。
            for (ux, uy) in [(0u32, 0u32), (39, 0), (0, 79), (39, 79), (20, 40)] {
                let p = out.get_pixel(ux, uy).0;
                assert!(
                    p[0] > 200 && p[1] > 200 && p[2] > 200,
                    "deg={deg} 输出角 ({ux},{uy}) 非白: {p:?}（转正缺角）"
                );
            }
            // 整图 ≥95% 白（矩形恰覆盖输出，边缘双线性容差）。
            let white = out
                .pixels()
                .filter(|p| p.0[0] > 200 && p.0[1] > 200 && p.0[2] > 200)
                .count();
            let total = (out.width() * out.height()) as usize;
            assert!(white * 20 >= total * 19, "deg={deg} 白占比 {white}/{total}");
        }
    }

    /// 对照组：同一倾斜矩形用轴对齐裁剪（crop_imm）必缺角——证明修复的必要性。
    #[test]
    fn axis_aligned_crop_cuts_corners_for_tilted_rect() {
        let deg = -19.65f64;
        let img = rotated_rect_image(200, 100.0, 100.0, 40.0, 80.0, deg);
        let out = xcap::image::imageops::crop_imm(&img, 80, 60, 40, 80).to_image();
        // 倾斜矩形不覆盖轴对齐框的角 ⇒ 至少一个角为黑。
        let corners_white = [(0u32, 0u32), (39, 0), (0, 79), (39, 79)]
            .iter()
            .filter(|(x, y)| out.get_pixel(*x, *y).0[0] > 200)
            .count();
        assert!(corners_white < 4, "轴对齐裁剪不应四角全白（对照组失效）");
    }

    /// rotation=0 与 crop_imm 快路径像素等价（同一中心/尺寸）。
    #[test]
    fn zero_rotation_matches_crop_imm() {
        let mut img = xcap::image::RgbaImage::new(64, 64);
        for y in 0..64 {
            for x in 0..64 {
                img.put_pixel(x, y, xcap::image::Rgba([(x * 3) as u8, (y * 5) as u8, 128, 255]));
            }
        }
        let fast = xcap::image::imageops::crop_imm(&img, 16, 16, 20, 12).to_image();
        let slow = crop_region_rotated(&img, 26.0, 22.0, 20, 12, 0.0);
        // 双线性在整数像素中心采样 = 原像素（容差 1，取整误差）。
        for v in 0..12 {
            for u in 0..20 {
                let a = fast.get_pixel(u, v).0;
                let b = slow.get_pixel(u, v).0;
                for i in 0..3 {
                    assert!((i32::from(a[i]) - i32::from(b[i])).abs() <= 1, "({u},{v}) ch{i}: {a:?} vs {b:?}");
                }
            }
        }
    }

    /// 双线性采样：整数像素中心 = 原像素；越界钳边不 panic。
    #[test]
    fn bilinear_sampling_and_clamp() {
        let mut img = xcap::image::RgbaImage::new(2, 2);
        img.put_pixel(0, 0, xcap::image::Rgba([10, 20, 30, 255]));
        img.put_pixel(1, 0, xcap::image::Rgba([200, 20, 30, 255]));
        img.put_pixel(0, 1, xcap::image::Rgba([10, 200, 30, 255]));
        img.put_pixel(1, 1, xcap::image::Rgba([200, 200, 30, 255]));
        // 整数像素中心 (0.5,0.5) = 左上像素。
        assert_eq!(bilinear_sample(&img, 0.5, 0.5), xcap::image::Rgba([10, 20, 30, 255]));
        // 中点插值 ≈ 四邻均值。
        let mid = bilinear_sample(&img, 1.0, 1.0);
        assert_eq!(mid.0[0], 105); // (10+200+10+200)/4=105
        // 越界钳边（不 panic、返回边缘像素）。
        assert_eq!(bilinear_sample(&img, -5.0, -5.0), xcap::image::Rgba([10, 20, 30, 255]));
        assert_eq!(bilinear_sample(&img, 99.0, 99.0), xcap::image::Rgba([200, 200, 30, 255]));
    }
}

#[cfg(test)]
mod sanitize_name_segment_tests {
    //! 落盘文件名语义段净化单测（训练粒度命名的防注入面）。

    use super::*;

    #[test]
    fn whitelists_segments_and_falls_back_to_unknown() {
        assert_eq!(sanitize_name_segment("battle_7skills"), "battle_7skills");
        assert_eq!(sanitize_name_segment("starter-popup"), "starter-popup");
        // 路径分隔/点/空格/中文 → 下划线；纯符号整段回落 unknown。
        assert_eq!(sanitize_name_segment("../evil/name"), "evil_name");
        assert_eq!(sanitize_name_segment("///"), "unknown");
        assert_eq!(sanitize_name_segment(""), "unknown");
        // 超长截断到 40 字符。
        assert_eq!(sanitize_name_segment(&"a".repeat(80)).len(), 40);
    }
}

#[cfg(test)]
mod prune_rolling_frames_tests {
    //! 滚动保留纯文件逻辑单测（不触真实截图目录）。

    use super::*;

    #[test]
    fn keeps_recent_and_never_touches_other_prefixes() {
        let dir = std::env::temp_dir().join(format!(
            "loy_prune_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        for i in 0..30 {
            std::fs::write(dir.join(format!("window_{i}.jpg")), b"x").unwrap();
        }
        std::fs::write(dir.join("shot_manual.jpg"), b"x").unwrap();
        std::fs::write(dir.join("monitor_1.jpg"), b"x").unwrap();

        prune_rolling_frames(&dir, "window_", 24);

        let windows = std::fs::read_dir(&dir)
            .unwrap()
            .filter(|e| {
                e.as_ref()
                    .unwrap()
                    .file_name()
                    .to_str()
                    .unwrap()
                    .starts_with("window_")
            })
            .count();
        assert_eq!(windows, 24, "应只保留 24 张 window_");
        assert!(dir.join("shot_manual.jpg").exists(), "shot_ 前缀不得被清理");
        assert!(dir.join("monitor_1.jpg").exists(), "其他前缀不得被清理");

        // 数量 ≤ keep 时零删除。
        prune_rolling_frames(&dir, "window_", 50);
        let windows_after = std::fs::read_dir(&dir)
            .unwrap()
            .filter(|e| {
                e.as_ref()
                    .unwrap()
                    .file_name()
                    .to_str()
                    .unwrap()
                    .starts_with("window_")
            })
            .count();
        assert_eq!(windows_after, 24, "keep ≥ 现量时不得删除");

        let _ = std::fs::remove_dir_all(dir);
    }
}

#[cfg(test)]
mod region_mirror_tests {
    //! 标定镜像回写的纯路径逻辑单测（不触真实仓库、不写真实档位）。

    use super::*;

    #[test]
    fn probe_finds_git_root_up_the_ancestor_chain() {
        let base = std::env::temp_dir().join(format!(
            "loy_mirror_probe_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        let repo = base.join("repo");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::create_dir_all(repo.join("assets").join("config")).unwrap();
        // 模拟 dev 直跑：exe 深埋在 repo/target/release 下
        let exe = repo.join("target").join("release").join("app.exe");
        let found = find_repo_assets_config_for_exe(&exe)
            .unwrap_or_else(|| panic!("应命中仓库根: {base:?}"));
        assert_eq!(
            found.canonicalize().unwrap(),
            repo.join("assets").join("config").canonicalize().unwrap()
        );
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn probe_returns_none_without_git_ancestor() {
        let base = std::env::temp_dir().join(format!(
            "loy_mirror_none_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        // 模拟安装态：AppData 风格路径，无 .git 祖先
        let exe = base.join("install-dir").join("app.exe");
        assert!(find_repo_assets_config_for_exe(&exe).is_none());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn mirror_only_applies_to_regions_json() {
        // 非标定档（模板热更产物等）一律不镜像：纯文件名门，无需文件系统
        assert!(mirror_regions_to_repo(std::path::Path::new("Z:/nowhere"), "head_templates.bin", "x").is_none());
        assert!(mirror_regions_to_repo(std::path::Path::new("Z:/nowhere"), "head_extra_v1.json", "x").is_none());
    }
}

#[cfg(test)]
mod regions_override_tests {
    //! 热更标定档稳定目录读写 + 文件名闸单测（不触真实 data_dir）。

    use super::*;

    fn tmp_override_dir(tag: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "loy_override_{tag}_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ))
    }

    #[test]
    fn write_then_read_roundtrip_in_stable_override_dir() {
        let dir = tmp_override_dir("roundtrip");
        let content = r#"{"regions":{}}"#;
        let path = write_regions_override_at(&dir, "regions_pc_1_60(1280x768).json", content).unwrap();
        assert!(path.is_file());
        assert_eq!(
            read_regions_override_at(&dir, "regions_pc_1_60(1280x768).json").unwrap(),
            content
        );
        // 不存在的档位 ⇒ Err（前端据此回退内置档）
        assert!(read_regions_override_at(&dir, "regions_pc_1_60(1920x1200).json").is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn override_file_name_guard_rejects_traversal_and_non_regions() {
        for bad in [
            "../regions_pc_evil.json",
            "sub/regions_pc_evil.json",
            "regions_pc_evil.txt",
            "head_templates.bin",
            "regions_..json",
        ] {
            assert!(validate_region_override_file_name(bad).is_err(), "应拒绝：{bad}");
            assert!(write_regions_override_at(Path::new("Z:/nowhere"), bad, "x").is_err());
            assert!(read_regions_override_at(Path::new("Z:/nowhere"), bad).is_err());
        }
        assert!(validate_region_override_file_name("regions_pc_1_60(1280x768).json").is_ok());
    }
}

#[cfg(test)]
mod sync_union_tests {
    //! 「同步所有规格」并集语义单测（2026-10-13 用户口径：A 多的补到 B、B 多的补到 A，
    //! 已有值不覆盖；代表值优先级 = 当前配置 > 权威档 1920 > 其他档按文件名排序）。

    use super::*;

    fn region(id: &str, top: f64) -> serde_json::Value {
        serde_json::json!({
            "name": id, "description": "", "scene": "battle",
            "top_ratio": top, "left_ratio": 0.0, "width_ratio": 0.1, "height_ratio": 0.05
        })
    }

    fn as_map(v: &[(&str, f64)]) -> serde_json::Map<String, serde_json::Value> {
        let mut m = serde_json::Map::new();
        for (id, top) in v {
            m.insert(id.to_string(), region(id, *top));
        }
        m
    }

    #[test]
    fn union_is_superset_and_priority_respected() {
        let current = as_map(&[("cur_only", 1.0), ("shared", 9.0)]);
        let files = vec![
            ("regions_pc_1_60(1920x1200).json".to_string(), as_map(&[("auth_only", 2.0), ("shared", 5.0)])),
            ("regions_pc_1_78(2560x1440).json".to_string(), as_map(&[("b_only", 3.0), ("shared", 7.0)])),
        ];
        let reps = union_region_reps(&current, &files);
        // 并集完备：三个来源的键全在
        for k in ["cur_only", "auth_only", "b_only", "shared"] {
            assert!(reps.contains_key(k), "并集缺 {k}");
        }
        // 优先级：shared = 当前配置（最高）> 权威档 > 其他档
        assert_eq!(reps["shared"]["top_ratio"], serde_json::json!(9.0));
        // 权威档独有键取权威档值
        assert_eq!(reps["auth_only"]["top_ratio"], serde_json::json!(2.0));
    }

    #[test]
    fn union_other_files_by_sorted_name() {
        // 无当前/权威覆盖时，其他档按文件名排序取先（确定性）
        let current = serde_json::Map::new();
        let files = vec![
            ("regions_pc_2_39(3440x1440).json".to_string(), as_map(&[("k", 1.0)])),
            ("regions_pc_1_33(1280x960).json".to_string(), as_map(&[("k", 2.0)])),
        ];
        let reps = union_region_reps(&current, &files);
        assert_eq!(reps["k"]["top_ratio"], serde_json::json!(2.0), "文件名排序在先者胜出");
    }

    #[test]
    fn seed_file_name_guard() {
        // 播种档名闸：regions_ 前缀 + .json + 纯文件名（防路径穿越/误播种非分档资产）
        assert!(is_seedable_regions_file("regions_pc_1_78(3840x2160).json"));
        assert!(!is_seedable_regions_file("lineup_image_pc.json"));
        assert!(!is_seedable_regions_file("head_templates.bin"));
        assert!(!is_seedable_regions_file("../regions_pc_evil.json"));
        assert!(!is_seedable_regions_file("sub/regions_pc_evil.json"));
    }
}

/// 读取已存在的 `regions_*.json`，作为标定编辑器的起点（自动加载既有配置，对齐 Flutter 参考端）。
///
/// 安全前提与 `save_regions` 一致：仅允许读取 root_dir 下、以纯文件名的文件，防路径穿越。
#[tauri::command]
fn load_region_config(root_dir: String, file_name: String) -> Result<String, String> {
    let root = PathBuf::from(&root_dir);
    let fname = PathBuf::from(&file_name);
    if fname.is_absolute()
        || fname
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::CurDir))
    {
        return Err("非法文件名（须为纯文件名，如 regions_mobile_2_23.json）".to_string());
    }
    let path = root.join(&fname);
    if !path.exists() {
        return Err("文件不存在".to_string());
    }
    std::fs::read_to_string(&path).map_err(|e| format!("读取 regions 失败: {e}"))
}

/// 把当前规格的全部区域同步到所有已知 `regions_*.json` 档位（新增即全局）。
///
/// 语义对齐 Flutter `RegionCalibrator.syncRegionsToAllFamilies`：
/// - 其他档位**缺失 id** → 整条复制（name/description/scene/比例字段）
/// - 其他档位**已存在 id** → 仅当现有 rotation 为 0 且源携带非零 rotation 时补角度
///   （已微调的位置/角度保持不变），不覆盖坐标微调
/// - 只处理 `regions_*.json`（跳过 `lineup_image_*.json`，阵容图用独立资产）
///
/// `root_dir`：assets/config 目录绝对路径（前端经 Tauri dialog 选目录或自动探测）。
/// `source_json`：当前规格的完整配置 JSON（含 regions）。
/// 返回被更新的档位文件数。
///
/// 安全前提：只读取/写入 root_dir 下、以 `regions_` 开头且以 `.json` 结尾的纯文件名，防路径穿越；
/// 损坏的既有文件跳过（避免破坏），源配置解析失败则整体报错。
/// 跨档位并集代表值优先级（2026-10-13 用户口径「同步所有规格」：A 多的补到 B、B 多的
/// 补到 A，全部档位收敛到键并集）：当前编辑配置 > 权威标定档 1.60(1920x1200) > 其他档
/// （按文件名排序取先）。已有键值一概不覆盖（仅缺 id 整条补入 + 缺 rotation 回填）。
const UNION_AUTHORITY_FILE: &str = "regions_pc_1_60(1920x1200).json";

/// 计算跨档位并集代表表（纯函数：id → 代表 region JSON）。
fn union_region_reps(
    current: &serde_json::Map<String, serde_json::Value>,
    files: &[(String, serde_json::Map<String, serde_json::Value>)],
) -> serde_json::Map<String, serde_json::Value> {
    let mut reps = serde_json::Map::new();
    // 1) 其他档（文件名排序）先占位
    let mut others: Vec<&(String, serde_json::Map<String, serde_json::Value>)> =
        files.iter().filter(|(n, _)| n != UNION_AUTHORITY_FILE).collect();
    others.sort_by(|a, b| a.0.cmp(&b.0));
    for (_, regs) in &others {
        for (id, r) in regs {
            reps.entry(id.clone()).or_insert_with(|| r.clone()); // 排序在先者占位，后者不覆盖
        }
    }
    // 2) 权威档覆盖
    if let Some((_, regs)) = files.iter().find(|(n, _)| n == UNION_AUTHORITY_FILE) {
        for (id, r) in regs {
            reps.insert(id.clone(), r.clone());
        }
    }
    // 3) 当前编辑配置最后覆盖（最新人工状态优先）
    for (id, r) in current {
        reps.insert(id.clone(), r.clone());
    }
    reps
}

#[tauri::command]
/// 同步所有规格（2026-10-13 语义升级，原「同步到所有规格」单向补齐 → 全档并集）：
/// 读目录全部 `regions_*.json` + 当前编辑配置 → 并集 → 逐档补入缺失 id（整条复制），
/// 已有键不改坐标/尺寸（仅当其 rotation 缺失为 0 且并集代表非 0 时回填角度）。
/// `seed_file_name`（可选）：当前截图的建议档位名——该档文件不存在时以并集结果**整档新建**
/// （新分辨率起步，跨档比例近似需目检微调）。
/// 返回 `{ changed_files, merged_current, seed_created }`：merged_current = 当前配置 ∪ 并集缺失键，
/// 前端据此把当前编辑器也补到并集态（仅追加，不覆盖内存中未保存的编辑）。
fn sync_regions_to_all(
    root_dir: String,
    source_json: String,
    seed_file_name: Option<String>,
) -> Result<serde_json::Value, String> {
    let root = PathBuf::from(&root_dir);
    // 解析源配置（前端 `exportJson` 产物：regions 内为扁平字段 name/description/scene/top_ratio/...）
    let mut source: serde_json::Value =
        serde_json::from_str(&source_json).map_err(|e| format!("解析源配置失败: {e}"))?;
    let source_regions = source
        .get("regions")
        .and_then(|v| v.as_object())
        .ok_or_else(|| "源配置缺少 regions 对象".to_string())?
        .clone();

    // 读全部档位（损坏/读不了的档位跳过——不参与并集也不被改写）
    let mut parsed: Vec<(String, serde_json::Map<String, serde_json::Value>)> = Vec::new();
    let entries = std::fs::read_dir(&root).map_err(|e| format!("读取目录失败: {e}"))?;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with("regions_") || !name.ends_with(".json") {
            continue;
        }
        let Ok(content) = std::fs::read_to_string(entry.path()) else {
            continue;
        };
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&content) else {
            continue;
        };
        if let Some(regs) = v.get("regions").and_then(|r| r.as_object()) {
            parsed.push((name, regs.clone()));
        }
    }

    let reps = union_region_reps(&source_regions, &parsed);

    let mut changed_files = 0usize;
    for (name, _) in &parsed {
        let path = root.join(name);
        let content = match std::fs::read_to_string(&path) {
            Ok(c) => c,
            Err(_) => continue,
        };
        let mut target: serde_json::Value = match serde_json::from_str(&content) {
            Ok(v) => v,
            Err(_) => continue, // 损坏文件跳过，避免覆盖破坏
        };
        let target_regions = match target
            .get_mut("regions")
            .and_then(|v| v.as_object_mut())
        {
            Some(o) => o,
            None => continue,
        };

        let mut changed = false;
        for (id, region) in &reps {
            match target_regions.get_mut(id) {
                Some(existing) => {
                    // 已存在：仅补角度（现有 rotation 为 0 且代表非 0），不改坐标微调
                    let cur_rot = existing
                        .get("rotation")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0);
                    let src_rot = region
                        .get("rotation")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0);
                    if cur_rot == 0.0 && src_rot != 0.0 {
                        if let Some(obj) = existing.as_object_mut() {
                            obj.insert("rotation".to_string(), src_rot.into());
                            changed = true;
                        }
                    }
                }
                None => {
                    // 缺失 id：整条复制（含 name/description/scene/比例字段）
                    target_regions.insert(id.clone(), region.clone());
                    changed = true;
                }
            }
        }
        if changed {
            let out = serde_json::to_string_pretty(&target)
                .map_err(|e| format!("序列化 {name} 失败: {e}"))?;
            std::fs::write(&path, &out).map_err(|e| format!("写入 {name} 失败: {e}"))?;
            // 仓库源镜像（exe 旁运行时档场景下同步 git 源档；失败不阻断主写）
            if let Some(p) = mirror_regions_to_repo(&root, name, &out) {
                log::info!(target: "loy::assistant", "[sync-all] 已镜像回写仓库源: {}", p.display());
            }
            changed_files += 1;
        }
    }

    // 新比档播种（2026-10-13 用户口径「新分辨率档点击同步应从并集起步」）：载入新分辨率
    // 截图（如 4K）后该比档无文件可加载、并集也无文件可补 ⇒ 点击同步体感「没用」。现当
    // `seed_file_name`（前端 = 当前截图的建议档位名）合法且不存在时，以**并集结果整档新建**
    // （跨档比例近似，沿用继承惯例，需目检微调）。只播种调用方显式指定的当前档，不自动
    // 为任意分辨率 proliferate 文件。
    let mut seed_created: Option<String> = None;
    if let Some(seed) = seed_file_name.as_deref() {
        if is_seedable_regions_file(seed) && !root.join(seed).exists() {
            let mut seeded = source.clone();
            if let Some(obj) = seeded.as_object_mut() {
                obj.insert("regions".to_string(), reps.clone().into());
            }
            let out = serde_json::to_string_pretty(&seeded)
                .map_err(|e| format!("序列化播种档 {seed} 失败: {e}"))?;
            std::fs::write(root.join(seed), &out)
                .map_err(|e| format!("新建播种档 {seed} 失败: {e}"))?;
            if let Some(p) = mirror_regions_to_repo(&root, seed, &out) {
                log::info!(target: "loy::assistant", "[sync-all] 播种档已镜像回写仓库源: {}", p.display());
            }
            changed_files += 1;
            seed_created = Some(seed.to_string());
        }
    }

    // merged_current：当前配置 ∪ 并集缺失键（顶层元数据沿用 source）
    if let Some(obj) = source.as_object_mut() {
        obj.insert("regions".to_string(), reps.into());
    }
    let merged_current = serde_json::to_string(&source)
        .map_err(|e| format!("序列化合并配置失败: {e}"))?;
    Ok(serde_json::json!({
        "changed_files": changed_files,
        "merged_current": merged_current,
        "seed_created": seed_created,
    }))
}

/// 播种档名合法性（纯文件名 + regions_ 前缀 + .json 后缀；防路径穿越/误播种 lineup_image 等非分档资产）。
fn is_seedable_regions_file(name: &str) -> bool {
    name.starts_with("regions_")
        && name.ends_with(".json")
        && !name.contains(std::path::MAIN_SEPARATOR)
        && !name.contains('/')
        && !name.contains("..")
}

/// 按目标进程名截取顶层窗口「客户区」并返回 PNG data URL（对齐 Flutter `_captureWindowScreenshot`）。
///
/// 实际实现效果：
/// - 通过 xcap 枚举全部可见顶层窗口，依次比对三路候选名（均大小写不敏感）：
///   ① `app_name()`（Windows 上取的是文件版本资源 `FileDescription`，可能为中文显示名）
///   ② 进程映像基名（`QueryFullProcessImageNameW` 的 exe 文件名，如 `NRC-Win64-Shipping.exe`）
///   ③ 窗口标题
/// - 跳过最小化窗口
/// - 截图 = 目标窗口**客户区**（`GetClientRect` 尺寸 + `ClientToScreen` 位置）：
///   2026-09-16 实测：窗口化游戏的客户区 = 1920x1200，恰等于标定档
///   `regions_pc_1_60(1920x1200).json` 的基准 → ROI 比例 1:1 直接可用（无需家族吸附）。
///   取图方式（同日用户裁定「选项 4」改造）：**WGC 窗口级抓帧**（`Window::capture_image()`
///   + 客户区偏移裁剪），抓窗口自身合成的帧，**不被遮挡影响**。
///   改造前的旧实现（抓屏幕客户区矩形）在游戏窗口不处于前台时取到遮挡者画面——这是
///   「游戏必须最前」这一硬约束的来源，现已消除。
///   更早的 GDI 路径（`PrintWindow` 2/0/4 三连 → `BitBlt` 兜底）实测对 DirectX 渲染的游戏
///   窗口返回**冻结/陈旧帧**（相隔 7 分钟两次采集字节完全一致，图内却含走秒计时）。
/// - 客户区被其他窗口遮挡时**仅告警**（WGC 取图不受影响；见 `occluder_at`）
/// - 把 PNG 落盘到临时目录（`path` 供来源追溯），同时返回 base64 data URL 供前端 `<img>` 直接展示
///
/// `process_name`：目标进程/窗口名（默认 NRC-Win64-Shipping），可由设置页「目标应用配置」修改。
///
/// 2026-09-16 性能修复：本命令此前为**非 async**——Tauri 同步命令在主线程执行，一次
/// `Window::all()` 枚举（含逐窗 QueryFullProcessImageNameW）+ GDI 客户区截图（BitBlt/GetDIBits）
/// + 9 点遮挡采样期间，**整个应用 UI 冻结**。悬浮助手「点球后卡顿很久」即由此放大（哨兵档
/// 200ms 一轮、每轮一次本命令）。改 `async` + `spawn_blocking`：阻塞活落到 tokio blocking
/// 线程池，主线程只做调度。
#[tauri::command]
async fn capture_window(
    process_name: String,
    include_data_url: Option<bool>,
    file_tag: Option<String>,
) -> Result<DtoWindowCapture, String> {
    let include = include_data_url.unwrap_or(true);
    let tag = file_tag.unwrap_or_else(|| "window".to_string());
    tauri::async_runtime::spawn_blocking(move || {
        capture_window_impl(&process_name, include, &tag)
    })
    .await
    .map_err(|e| format!("截图任务调度失败: {e}"))?
}

/// 三路匹配查找目标窗口（app_name / title / 进程映像基名；批4 从 capture_window_impl
/// 抽出单点，`capture_window_regions` 复用）。
#[cfg(windows)]
fn find_target_window(needle: &str) -> Result<xcap::Window, String> {
    use xcap::Window;
    let windows = Window::all().map_err(|e| format!("枚举窗口失败: {e}"))?;
    // ★ 2026-11-14 局13 取证：**取尺寸最大的匹配窗口**（不是第一个）。
    // 游戏有启动器小窗（实测 640×480）+ 主窗口；旧「首个命中」抓到启动器 ⇒
    // CalibrationGeometryMismatchError 每 3s（横幅/对拍/视觉证据全链失效）。
    // 与 frame_pool::find_target_hwnd 同口径（两路选择必须一致，否则池/回退取到不同窗）。
    let mut best: Option<(xcap::Window, u64)> = None;
    for w in windows {
        if w.is_minimized().unwrap_or(true) {
            continue;
        }
        let app = w.app_name().unwrap_or_default().to_lowercase();
        let title = w.title().unwrap_or_default().to_lowercase();
        let mut hit = app.contains(needle) || title.contains(needle);
        if !hit {
            // 第三路：进程映像基名（exe 名）——`app_name()` 给的是中文 FileDescription 时的唯一命中路径
            #[cfg(windows)]
            if let Ok(pid) = w.pid() {
                if let Some(exe) = process_exe_name(pid) {
                    hit = exe.contains(needle);
                }
            }
        }
        if !hit {
            continue;
        }
        // ★ 2026-11-14 局15：排除控制台/宿主窗口（它们才是 640×480/800×600 的来源）。
        // 与 frame_pool::find_target_hwnd 同口径，两路选择必须一致。
        #[cfg(windows)]
        if let Ok(id) = w.id() {
            let class = frame_pool::window_class_of(windows::Win32::Foundation::HWND(
                id as usize as *mut std::ffi::c_void,
            ));
            if frame_pool::is_non_game_window_class(&class) {
                continue;
            }
        }
        let area = u64::from(w.width().unwrap_or(0)) * u64::from(w.height().unwrap_or(0));
        if best.as_ref().map(|(_, a)| area > *a).unwrap_or(true) {
            best = Some((w, area));
        }
    }
    best.map(|(w, _)| w)
        .ok_or_else(|| format!("未找到进程「{needle}」的可见窗口，请确认目标应用已启动"))
}

/// 抓客户区帧（批7：**持久帧池优先**——免 per-call WGC 会话重建 ~300ms；xcap 回退）。
/// 返回 (客户区帧, 是否走池)。池路径任何失败静默回退（行为与批6 一致）。
#[cfg(windows)]
fn capture_frame_pool_first(needle: &str) -> Result<(xcap::image::RgbaImage, bool), String> {
    // ADR-437：画面识别关闭 → 池路径与 xcap 兜底一起拒（xcap 也是 WGC，同样点亮黄框）。
    if !frame_pool::vision_capture_enabled() {
        return Err(
            "画面识别已关闭（纯协议模式）：到「设置 → 悬浮战斗助手 → 画面识别」开启后再试"
                .to_string(),
        );
    }
    if let Some(hwnd) = frame_pool::find_target_hwnd(needle) {
        if let Some((rgba, w, h)) = frame_pool::capture_latest(hwnd, 120) {
            if let Some(img) = xcap::image::RgbaImage::from_raw(w, h, rgba) {
                if let Ok(cropped) = crop_client_area_from_frame(hwnd, &img) {
                    return Ok((cropped, true));
                }
            }
        }
    }
    let target = find_target_window(needle)?;
    Ok((capture_client_area(&target)?, false))
}

/// ②a 训练素材图滚动保留张数（2026-10-21：240 → 1000）。
///
/// 为什么扩：上传水位只在**成功上传后**推进；上传闸关闭/断网/未登录时，240 张约半天的
/// 对局就会被滚动覆盖（用户口径「不想浪费数据」）。单张素材 ~20-50KB ⇒ 1000 张约
/// 20-50MB，仍在可接受范围；真正防丢靠「局末强制冲批 + 启动补发」，保留只作离线兜底。
const MATERIAL_FRAME_KEEP: usize = 1000;

/// 单区域裁剪小图（批4：横幅高频通道——免全帧编码/落盘/回读，~600ms → 小图 ~20ms 级）。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DtoRegionCapture {
    pub path: String,
    pub width: u32,
    pub height: u32,
}

/// `capture_window_regions` 返回体（帧尺寸 + 各区域小图路径）。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DtoWindowRegionsCapture {
    pub width: u32,
    pub height: u32,
    pub regions: Vec<DtoRegionCapture>,
}

/// 目标窗口客户区尺寸（无截图，仅 GetClientRect + ClientToScreen）。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DtoTargetWindowSize {
    pub width: u32,
    pub height: u32,
}

/// 后台无感采样专用：只读目标窗口**客户区**尺寸，供 `loadCaptureRegions` 选标定档位。
///
/// 为什么单独一条命令：无感采样不能为了拿宽高先抓一张整帧（`capture_window` 会落盘
/// `window_*.jpg`，240ms 级 + 额外磁盘写）；`capture_window_regions` 又需要先有比例区域，
/// 鸡生蛋。本命令只做窗口枚举 + GetClientRect（毫秒级、零落盘），与截图链路解耦。
#[tauri::command]
async fn assistant_target_window_size(process_name: String) -> Result<DtoTargetWindowSize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let needle = process_name.trim().to_lowercase();
        if needle.is_empty() {
            return Err("未配置目标进程名".to_string());
        }
        #[cfg(windows)]
        {
            let target = find_target_window(&needle)?;
            // xcap `Window::id()` = 原生 HWND 数值（`hwnd.0 as u32`）。
            let raw_id = target
                .id()
                .map_err(|e| format!("读取目标窗口句柄失败: {e}"))?;
            let hwnd = windows::Win32::Foundation::HWND(raw_id as usize as *mut core::ffi::c_void);
            let (_, _, width, height) = client_area_rect(hwnd)?;
            if width == 0 || height == 0 {
                return Err("目标窗口客户区尺寸为 0（窗口最小化或尚未渲染）".to_string());
            }
            Ok(DtoTargetWindowSize { width, height })
        }
        #[cfg(not(windows))]
        {
            Err("窗口尺寸查询仅 Windows 平台可用".to_string())
        }
    })
    .await
    .map_err(|e| format!("窗口尺寸查询任务调度失败: {e}"))?
}

/// 读取助手落盘日志的**尾部**（报错快照自动附带；用户无需手动找 assistant.log）。
///
/// 语义：
/// - 文件 = `app_log_dir()/assistant*.log`（tauri-plugin-log 的 LogDir target；KeepAll 轮转）；
/// - 从**最新**文件读末尾 `max_bytes`，不足再按时间倒序补上一个文件，总长不超过 max；
/// - `max_bytes` 默认 512KB、钳制 4KB..2MB（报错上传 body 有上限，日志尾够定位即可）；
/// - 返回 `{path, bytes, truncated, text}`（text 为 UTF-8 lossy；脱敏在前端做）。
///
/// 为什么加：用户点 🐞 时原先只有轨迹/快照，没有日志上下文；让用户手动找 100MB 日志
/// 不现实。日志尾（含协议/识别/引擎最近事件）随快照一起上传，管理端一处看全。
#[tauri::command]
fn assistant_log_tail(_app: AppHandle, max_bytes: Option<usize>) -> Result<String, String> {
    // ADR-365：日志尾部选取与「一键日志包」共用同一实现（`log_bundle::read_log_window`），
    // 避免两套口径漂移；本命令保持原有上限（4KB~2MB）与 JSON 字段不变。
    let window = crate::log_bundle::read_log_window(
        max_bytes.unwrap_or(512 * 1024).clamp(4 * 1024, 2 * 1024 * 1024),
    )?;
    Ok(serde_json::json!({
        "path": window.newest_path.to_string_lossy(),
        "bytes": window.bytes,
        "truncated": window.truncated,
        // 新鲜度：stale=true 表示「最新日志文件已 30 分钟没写入」，当次报错大概率没采到
        // 本局日志（上报端据此标记证据缺口，管理端不再把它当有效线索）。
        "ageSec": window.age_sec,
        "stale": window.age_sec > 30 * 60,
        "text": window.text,
    })
    .to_string())
}

/// 抓帧 + 多区域裁剪小图落盘（批4 · 横幅高频通道专用）。
///
/// [regions]：`[{ left, top, width, height }]` 比例值（0..1，按实际帧尺寸换算像素）。
/// 全帧只在内存存在（WGC 抓取后直接裁剪），不落盘不 base64——省掉全帧 JPEG 编码
/// （debug ~550ms / release ~60ms）与回读，小图编码 ~20ms 级。OCR 走返回的小图路径。
///
/// [purpose]（CORR-RECOG-024 四类角色）：`'work'` = 横幅 OCR 工作图（①推进回合用，
/// 大量空帧）→ 写 `regions_work/` 小环形（24 张）**永不入训练批**；缺省/`'material'`
/// = ②a 训练素材 → 写 `regions/`（收集器白名单内才入批）。
#[tauri::command]
async fn capture_window_regions(
    process_name: String,
    regions: Vec<serde_json::Value>,
    ids: Option<Vec<String>>,
    scene: Option<String>,
    purpose: Option<String>,
) -> Result<DtoWindowRegionsCapture, String> {
    tauri::async_runtime::spawn_blocking(move || {
        capture_window_regions_impl(
            &process_name,
            &regions,
            ids.as_deref(),
            scene.as_deref(),
            purpose.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("区域截图任务调度失败: {e}"))?
}

/// 双线性采样单像素（越界钳到边缘；rotation 转正裁剪用，纯函数可单测）。
fn bilinear_sample(img: &xcap::image::RgbaImage, x: f64, y: f64) -> xcap::image::Rgba<u8> {
    let (w, h) = (img.width() as f64, img.height() as f64);
    // 像素中心约定：像素 i 占 [i, i+1)，中心 i+0.5——采样坐标减 0.5 落到格心空间
    // （格心空间里整数坐标 = 像素中心，floor/frac 才能精确命中单像素）。
    let x = (x - 0.5).clamp(0.0, w - 1.0);
    let y = (y - 0.5).clamp(0.0, h - 1.0);
    let x0 = x.floor();
    let y0 = y.floor();
    let x1 = (x0 + 1.0).min(w - 1.0);
    let y1 = (y0 + 1.0).min(h - 1.0);
    let (fx, fy) = (x - x0, y - y0);
    let p = |px: u32, py: u32| {
        let p = img.get_pixel(px, py).0;
        [f64::from(p[0]), f64::from(p[1]), f64::from(p[2]), f64::from(p[3])]
    };
    let (tl, tr, bl, br) = (
        p(x0 as u32, y0 as u32),
        p(x1 as u32, y0 as u32),
        p(x0 as u32, y1 as u32),
        p(x1 as u32, y1 as u32),
    );
    let mut out = [0u8; 4];
    for i in 0..4 {
        let top = tl[i] + (tr[i] - tl[i]) * fx;
        let bot = bl[i] + (br[i] - bl[i]) * fx;
        out[i] = (top + (bot - top) * fy).round() as u8;
    }
    xcap::image::Rgba(out)
}

/// 按标定角度**转正**裁剪（2026-10-14 用户纠：标定带角度的区域被轴对齐裁剪 ⇒ 倾斜
/// 小头像缺角、样本角度不统一）。语义与标定画布一致（`RegionCalibratorCanvas` 的
/// `rotate(angle cx cy)` + `handleScreenPositions` 矩阵）：区域绕中心、正角顺时针。
///
/// 输出 = 摆正后的 w×h 小图：对输出像素 (u,v) 做**逆旋转映射**回源图
/// （旋转矩阵来源核对）+ 双线性采样——倾斜卡片完整入图且角度归零，样本标准统一。
/// rotation≈0 时调用方走 `crop_imm` 快路径。
fn crop_region_rotated(
    img: &xcap::image::RgbaImage,
    cx: f64,
    cy: f64,
    w: u32,
    h: u32,
    rotation_deg: f64,
) -> xcap::image::RgbaImage {
    // 屏幕 y 向下坐标系，正角顺时针：标定画布的正变换（局部→屏幕）为
    // sx = cx + dx·cos - dy·sin，sy = cy + dx·sin + dy·cos（handleScreenPositions）。
    // 转正输出 = 对输出像素的局部坐标 (dx,dy) 按**同一正变换**到源图取样——
    // 倾斜区域在屏幕上的实际位置被精确回填，输出即摆正的 w×h 小图。
    let theta = rotation_deg.to_radians();
    let (sin, cos) = (theta.sin(), theta.cos());
    let mut out = xcap::image::RgbaImage::new(w, h);
    let hw = f64::from(w) / 2.0;
    let hh = f64::from(h) / 2.0;
    for v in 0..h {
        for u in 0..w {
            let (dx, dy) = (f64::from(u) + 0.5 - hw, f64::from(v) + 0.5 - hh);
            let sx = cx + dx * cos - dy * sin;
            let sy = cy + dx * sin + dy * cos;
            out.put_pixel(u, v, bilinear_sample(img, sx, sy));
        }
    }
    out
}

fn capture_window_regions_impl(
    process_name: &str,
    regions: &[serde_json::Value],
    ids: Option<&[String]>,
    scene: Option<&str>,
    purpose: Option<&str>,
) -> Result<DtoWindowRegionsCapture, String> {
    if cfg!(not(target_os = "windows")) {
        return Err("区域截图仅 Windows 平台可用".to_string());
    }
    let t0 = std::time::Instant::now();
    let _guard = XCAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let needle = process_name.trim().to_lowercase();
    if needle.is_empty() {
        return Err("未配置目标进程名".to_string());
    }
    // CORR-RECOG-024：work = 横幅 OCR 工作图（①推进回合，大量空帧）→ regions_work/
    // 小环形永不入训练批；material（缺省）= ②a 素材 → regions/（收集器白名单再筛）。
    let is_work = purpose == Some("work");
    let (image, _via_pool) = capture_frame_pool_first(&needle)?;
    let fw = image.width();
    let fh = image.height();

    // ADR-182：运行期截图跟随存储根（自定义位置时不再写 C 盘 %TEMP%）。
    let out_dir = crate::storage::temp_dir()
        .join("loy_showdown_window_captures")
        .join(if is_work { "regions_work" } else { "regions" });
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("创建截图目录失败: {e}"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);

    use xcap::image::ImageEncoder as _;
    let mut out = Vec::with_capacity(regions.len());
    for (i, r) in regions.iter().enumerate() {
        let num = |k: &str| -> f64 {
            r.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0).clamp(0.0, 1.0)
        };
        // rotation 单独读（角度可负，禁走 num 的 0..1 钳制）。
        let rotation_deg = r.get("rotation").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let x = (num("left") * fw as f64).round() as i64;
        let y = (num("top") * fh as f64).round() as i64;
        let w = (num("width") * fw as f64).round().max(1.0) as u32;
        let h = (num("height") * fh as f64).round().max(1.0) as u32;
        // 越界钳制（比例脏值防御）。
        let x = x.clamp(0, (fw as i64).saturating_sub(1)) as u32;
        let y = y.clamp(0, (fh as i64).saturating_sub(1)) as u32;
        let w = w.min(fw - x);
        let h = h.min(fh - y);
        if w == 0 || h == 0 {
            continue;
        }
        // 按标定角度转正裁剪（用户 2026-10-14 纠：轴对齐裁倾斜区域会缺角、角度不统一）。
        // |rotation| < 0.05° 走 crop_imm 快路径；否则逆旋转映射 + 双线性采样。
        let cropped = if rotation_deg.abs() < 0.05 {
            xcap::image::imageops::crop_imm(&image, x, y, w, h).to_image()
        } else {
            let cx = f64::from(x) + f64::from(w) / 2.0;
            let cy = f64::from(y) + f64::from(h) / 2.0;
            crop_region_rotated(&image, cx, cy, w, h, rotation_deg)
        };
        // CORR-RECOG-024 落盘分道：work（横幅 OCR 工作图，①推进回合）→ regions_work/
        // 小环形 24 张，读一次即弃，**永不入训练批**；material（②a 素材）→ regions/
        // 语义命名 region_{scene}_{区域id或下标}_{ms}.jpg（收集器按素材白名单入批）。
        let scene_seg = sanitize_name_segment(scene.unwrap_or("unknown"));
        let id_seg = ids
            .and_then(|v| v.get(i))
            .map(|s| sanitize_name_segment(s))
            .unwrap_or_else(|| i.to_string());
        let path = out_dir.join(format!("region_{scene_seg}_{id_seg}_{stamp}.jpg"));
        let file = std::fs::File::create(&path).map_err(|e| format!("创建区域截图失败: {e}"))?;
        let mut writer = std::io::BufWriter::new(file);
        let encoder = xcap::image::codecs::jpeg::JpegEncoder::new_with_quality(&mut writer, 90);
        xcap::image::DynamicImage::ImageRgba8(cropped)
            .to_rgb8()
            .write_with_encoder(encoder)
            .map_err(|e| format!("保存区域截图失败: {e}"))?;
        out.push(DtoRegionCapture {
            path: path.to_string_lossy().to_string(),
            width: w,
            height: h,
        });
    }
    // 滚动保留：work 图读一次即成残渣（24 张够 OCR 消费余量）；素材图 240 张。
    prune_rolling_frames(&out_dir, "region_", if is_work { 24 } else { MATERIAL_FRAME_KEEP });
    let t_total = t0.elapsed();
    if t_total.as_millis() > 150 {
        log::info!(
            target: "loy::assistant",
            "[capture] 区域截图耗时 {}ms（{} 区，{}x{}）",
            t_total.as_millis(),
            out.len(),
            fw,
            fh
        );
    }
    Ok(DtoWindowRegionsCapture {
        width: fw,
        height: fh,
        regions: out,
    })
}
///
/// 必要性（2026-09-16 实测）：xcap 的 `app_name()` 在 Windows 读的是文件版本资源里的
/// `FileDescription`——本作实测返回「洛克王国：世界」（中文显示名），**既不是 exe 名也不含
/// `NRC-Win64-Shipping`**；窗口标题同样是「洛克王国：世界」。仅比对 `app_name` + `title` 时，
/// 按默认目标进程名 `NRC-Win64-Shipping` 永远匹配不到该游戏窗口（capture_window 整链失效）。
/// 可见性 `pub(crate)`（线 B2-4）：`assistant_protocol_capture::game_client_running`（D16②
/// 客户端检测）复用第三路匹配，禁在 B2 侧复制实现。
#[cfg(windows)]
pub(crate) fn process_exe_name(pid: u32) -> Option<String> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::core::PWSTR;

    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let mut buf = [0u16; 1024];
    let mut len = buf.len() as u32;
    let res = unsafe {
        QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len)
    };
    let _ = unsafe { CloseHandle(handle) };
    res.ok()?;
    let full = String::from_utf16_lossy(&buf[..len as usize]);
    let base = full.rsplit(['\\', '/']).next().unwrap_or(full.as_str());
    Some(base.to_lowercase())
}

/// ADR-109 训练 ROI 贡献 · 单文件（name = 落盘语义文件名，自带「场景_区域id_ms」）。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DtoTrainingRoiFile {
    pub name: String,
    pub bytes: Vec<u8>,
    pub ms: i64,
}

/// ADR-109 训练 ROI 贡献 · 一批增量收集结果（`last_ms` = 成功上传后的新水位）。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DtoTrainingRoiBatch {
    pub files: Vec<DtoTrainingRoiFile>,
    pub last_ms: i64,
}

/// 按水位增量收集训练 ROI 样本（ADR-109 A 段：客户端→服务器贡献链的采集侧）。
///
/// 扫描 `%TEMP%/loy_banner_rois`（roi_*，OCR 确认有字的真值锚）与
/// `%TEMP%/loy_showdown_window_captures/regions`（region_*，区域直采），只收
/// 2026-10-13 起的语义命名格式（文件名含场景段），旧纯时间戳格式跳过（无场景语义，
/// 不入训练集）。防御闸：单文件 ≤2MB / 批 ≤30MB / ≤max_files（默认 200，上限 500）。
#[tauri::command]
async fn collect_training_roi_files(
    since_ms: i64,
    max_files: Option<usize>,
) -> Result<DtoTrainingRoiBatch, String> {
    tauri::async_runtime::spawn_blocking(move || {
        collect_training_roi_files_impl(since_ms, max_files)
    })
    .await
    .map_err(|e| format!("训练 ROI 收集任务调度失败: {e}"))?
}

/// 文件名解析毫秒时间戳：取下划线分段中唯一的 13 位纯数字段（scene/区域id 均可含
/// 下划线，但不含 13 位数字段 ⇒ 唯一性成立；多于一个视为歧义跳过）。
/// 第 2 段即 ms 的为旧格式（无场景段）→ 返回 None（不入训练集）。
fn parse_roi_filename_ms(name: &str) -> Option<i64> {
    let stem = name.strip_suffix(".png").or_else(|| name.strip_suffix(".jpg"))?;
    let mut ms: Option<i64> = None;
    for (i, seg) in stem.split('_').enumerate() {
        if seg.len() == 13 && seg.bytes().all(|b| b.is_ascii_digit()) {
            if i == 1 {
                return None; // 旧格式（第 2 段即时间戳，无场景语义段）
            }
            if ms.is_some() {
                return None; // 多个 13 位数字段 = 歧义
            }
            ms = seg.parse::<i64>().ok();
        }
    }
    ms
}

/// 训练素材白名单（CORR-RECOG-024 四类角色之②a）：只收小头像族素材——
/// 头像（avatar）/ 换人待选卡（jini_to_be_deployed）/ 共鸣魔法图标（resonant_magic）。
///
/// 横幅（①推进回合）与按钮（③辅助判定）**不是素材**：横幅空帧曾灌满素材目录/训练批
/// （用户 2026-10-13 实测「全是横幅」），按钮是判定区域（用户「我要那个按钮没有用啊」）。
/// 横幅 OCR 真值锚（roi_ 环形 + JSONL）留在本地服务错字表线，不进训练上传。
fn is_training_material_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    // 按钮 id 先拒（`Backpack(Resonant_Magic)_button` 净化后含 resonant_magic 会误命中）。
    if lower.contains("button") {
        return false;
    }
    lower.contains("avatar")
        || lower.contains("jini_to_be_deployed")
        || lower.contains("resonant_magic")
}

fn collect_training_roi_files_impl(
    since_ms: i64,
    max_files: Option<usize>,
) -> Result<DtoTrainingRoiBatch, String> {
    let max_files = max_files.unwrap_or(200).clamp(1, 500);
    let temp = crate::storage::temp_dir();
    let mut cands: Vec<(std::path::PathBuf, String, i64, u64)> = Vec::new();
    for (dir, prefix) in [
        (temp.join("loy_banner_rois"), "roi_"),
        (temp.join("loy_showdown_window_captures").join("regions"), "region_"),
    ] {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let Some(name) = e.file_name().to_str().map(String::from) else { continue };
            if !name.starts_with(prefix) {
                continue;
            }
            // CORR-RECOG-024：只收②a素材（小头像族）——横幅/按钮类文件名不入训练批。
            if !is_training_material_name(&name) {
                continue;
            }
            let Some(ms) = parse_roi_filename_ms(&name) else { continue };
            if ms <= since_ms {
                continue;
            }
            let len = e.metadata().map(|m| m.len()).unwrap_or(0);
            if len == 0 || len > 2_000_000 {
                continue;
            }
            cands.push((e.path(), name, ms, len));
        }
    }
    cands.sort_by_key(|(_, _, ms, _)| *ms);
    let mut files = Vec::new();
    let mut total = 0u64;
    let mut last_ms = since_ms;
    let mut last_included_ms: Option<i64> = None;
    for (path, name, ms, len) in cands {
        // 2026-10-21 修：同一次截图会产出多张同 ms 素材（首发 12 / 换人 5），批上限若在
        // 组中间切断，水位推进到该 ms 后剩余同 ms 文件会被 `ms <= since_ms` 永久跳过。
        // 语义改为「整组不拆」：到达上限后仍收完当前 ms 组（组内 ≤12 张，超限可忽略）。
        let group_open = last_included_ms == Some(ms);
        if !group_open && (files.len() >= max_files || total + len > 30_000_000) {
            break;
        }
        match std::fs::read(&path) {
            Ok(bytes) => {
                total += len;
                last_ms = ms;
                last_included_ms = Some(ms);
                files.push(DtoTrainingRoiFile { name, bytes, ms });
            }
            Err(_) => continue,
        }
    }
    Ok(DtoTrainingRoiBatch { files, last_ms })
}

/// 客户区在屏幕坐标系下的物理像素矩形 `(left, top, width, height)`（Windows 专用）。
///
/// 取 `GetClientRect`（客户区相对尺寸）+ `ClientToScreen`（客户区左上角绝对屏幕坐标）。
/// 2026-09-16 实测（PerMonitorV2，窗口化游戏）：客户区 = `1920x1200+1885+274`，恰等于标定档
/// `regions_pc_1_60(1920x1200).json` 的 natW/natH → ROI 比例 1:1 直接可用。
///
/// 坐标系前提：本进程生产态为 PerMonitorV2（由 `tao` 运行时 `become_dpi_aware()` 设置，
/// 非 manifest 注入），这两个 API 的读数即**物理像素**，与屏幕抓取同一坐标系；若进程落回
/// DPI-unaware，系统会虚拟化其读数（÷scale），与 `capture_region` 的坐标不再可比。
#[cfg(windows)]
pub(crate) fn client_area_rect(
    hwnd: windows::Win32::Foundation::HWND,
) -> Result<(i32, i32, u32, u32), String> {
    use windows::Win32::Foundation::{POINT, RECT};
    use windows::Win32::Graphics::Gdi::ClientToScreen;
    use windows::Win32::UI::WindowsAndMessaging::GetClientRect;

    let mut rect = RECT::default();
    unsafe { GetClientRect(hwnd, &mut rect) }.map_err(|e| format!("读取客户区尺寸失败: {e}"))?;
    let mut origin = POINT::default();
    if !unsafe { ClientToScreen(hwnd, &mut origin) }.as_bool() {
        return Err("客户区左上角屏幕坐标换算失败".to_string());
    }
    Ok((
        origin.x,
        origin.y,
        (rect.right - rect.left).max(0) as u32,
        (rect.bottom - rect.top).max(0) as u32,
    ))
}

/// 窗口**外框**左上角的屏幕坐标 `(left, top)`（Windows 专用）。
///
/// 取 `GetWindowRect`：含 Win10 起 DWM 为窗口添加的**不可见 resize 边框**（约 8px），故比
/// `DWMWA_EXTENDED_FRAME_BOUNDS`（xcap `target.x()/y()`，亦即 WGC 帧图的锚点）略偏外。
/// 仅作 `capture_client_area` 的**兜底帧原点候选**——DWMWA 原点无法把客户区包进帧图时才启用
/// （DWMWA 在窗口刚移动/缩放后可能滞后于 GDI 读数）。
#[cfg(windows)]
fn window_origin_gdi(hwnd: windows::Win32::Foundation::HWND) -> Result<(i32, i32), String> {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::UI::WindowsAndMessaging::GetWindowRect;

    let mut rect = RECT::default();
    unsafe { GetWindowRect(hwnd, &mut rect) }.map_err(|e| format!("读取窗口外框失败: {e}"))?;
    Ok((rect.left, rect.top))
}

/// 客户区被其他窗口遮挡时返回遮挡者句柄，未遮挡返回 `None`（Windows 专用）。
///
/// 2026-09-16 起为**诊断用途**（不再决定抓帧成败）：`capture_client_area` 已改 WGC 窗口级
/// 抓帧，抓的是目标窗口自身合成的帧，遮挡者画面不会混入。保留检测的价值在于——按键/点击
/// 模拟（SendInput）要求目标窗口处于前台，本函数可提前在日志里提示「当前不在最前」。
/// 历史背景（用户裁定「显式检测并报错提示」时期）：旧主路 A 抓的是**屏幕**上客户区矩形，
/// 一旦被遮挡抓到的就是遮挡者画面——当时的 GDI 兜底路径（`BitBlt(GetWindowDC)`）正是如此，
/// 实测曾把 IDE 聊天界面整窗吃进截图，产出 7 条全是垃圾文本的 `[HIT]`。本应用自身两个窗口
/// 都是实际遮挡源：主窗 1200x800（`lib.rs` 手建）与悬浮助手浮窗（`assistant_overlay.rs`，
/// `.always_on_top(true)` 且右侧停靠）。
#[cfg(windows)]
fn occluder_at(
    hwnd: windows::Win32::Foundation::HWND,
    left: i32,
    top: i32,
    width: u32,
    height: u32,
) -> Option<windows::Win32::Foundation::HWND> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT};

    // 客户区内 3x3 共 9 点采样（四角内缩 4px）：单点易被窗口圆角 / DWM 阴影 / 无命中区骗过
    let inset = 4;
    let xs = [
        left + inset,
        left + width as i32 / 2,
        left + width as i32 - inset,
    ];
    let ys = [
        top + inset,
        top + height as i32 / 2,
        top + height as i32 - inset,
    ];
    let root = unsafe { GetAncestor(hwnd, GA_ROOT) };
    for y in ys {
        for x in xs {
            let hit = unsafe { WindowFromPoint(POINT { x, y }) };
            if hit.is_invalid() {
                continue;
            }
            // 游戏窗口自绘的子窗口同属一个顶层窗口，只有顶层不同才算被遮挡
            if unsafe { GetAncestor(hit, GA_ROOT) } != root {
                return Some(hit);
            }
        }
    }
    None
}

/// 主路 A（2026-09-16 用户裁定「选项 4 · WGC 窗口级捕获」）：抓取目标窗口**客户区**。
///
/// 实现（Windows.Graphics.Capture 窗口级）：
/// 1. `target.capture_image()` —— xcap 开 `wgc` feature 后走 `wgc::capture_window`，返回
///    **该窗口自身合成的整窗帧**（含标题栏 / 可见边框，不含 DWM 阴影）：对 DX 渲染窗口
///    不再返回冻结帧，**且与遮挡无关**（这是本路线相对「抓屏幕客户区矩形」的根本优势）。
/// 2. 整窗帧坐标原点 = `DWMWA_EXTENDED_FRAME_BOUNDS`（`target.x()/y()`，物理像素）；
///    与 `client_area_rect()` 的客户区原点求差 → 客户区在帧内的偏移，`crop_imm` 裁出。
///
/// **几何自洽（2026-09-16 实机修复）**：上述两个原点取自**两套不同源的 API**（DWMWA 外框
/// vs `GetClientRect` + `ClientToScreen`），且读数时刻不同，实机曾出现「客户区原点 987 ＜ 外框
/// 原点 1227」的自相矛盾日志（偏移 `-240`，报错「客户区超出窗口帧」）——根因是抓帧期间窗口
/// 发生了水平位移。现做两道防护：
///  - ① 抓帧**前后各读一次**客户区，读数不一致即判定「窗口在抓帧期间移动/缩放」→ 本轮跳过、
///    下一轮重试（自动轮询 200ms/轮，窗口静止后立即恢复，不会污染 OCR 输入）；
///  - ② 帧原点按「DWMWA → `GetWindowRect`」顺序取**第一个能把客户区完整包在帧图内**的候选
///    （DWMWA 是 WGC 帧图的锚点故优先；GDI 同族 `GetWindowRect` 作兜底），全部越界才报错，
///    并把双读数与越界原因一并写进错误信息，便于从日志直接定位。
///
/// 尺寸缩放：xcap 在「窗口不感知 DPI 且本进程感知 DPI」时按 `scale_factor` 放大帧
/// （见 xcap 0.9.8 `capture.rs::capture_window`）；本机实测 1.0，但为防显示器改缩放后
/// 偏移算错，这里用「帧宽 ÷ 外框宽」反推实际比例再缩放偏移与尺寸，非 1:1 时告警。
///
/// 遮挡（`occluder_at`）在本路径下**不再影响取图正确性**，故由「硬失败」降级为
/// `log::warn!`：它仍是有意义的诊断——后续按键/点击模拟要求游戏窗口处于前台。
#[cfg(windows)]
pub(crate) fn dwmwa_frame_bounds(hwnd: windows::Win32::Foundation::HWND) -> Result<(i32, i32, u32, u32), String> {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
    let mut rect = RECT::default();
    unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut rect as *mut _ as *mut core::ffi::c_void,
            std::mem::size_of::<RECT>() as u32,
        )
    }
    .map_err(|e| format!("读取 DWMWA 外框失败: {e}"))?;
    Ok((
        rect.left,
        rect.top,
        (rect.right - rect.left).max(0) as u32,
        (rect.bottom - rect.top).max(0) as u32,
    ))
}

/// 已捕获整窗帧 → 裁客户区（批7 从 capture_client_area 抽出：xcap 与持久帧池两路共用；
/// 帧原点 = DWMWA〔WGC 帧图锚点，xcap 与帧池同锚〕，GetWindowRect 兜底）。
#[cfg(windows)]
fn crop_client_area_from_frame(
    hwnd: windows::Win32::Foundation::HWND,
    shot: &xcap::image::RgbaImage,
) -> Result<xcap::image::RgbaImage, String> {
    let before = client_area_rect(hwnd)?;
    let (left, top, width, height) = before;
    if width == 0 || height == 0 {
        return Err("目标窗口客户区尺寸为 0，请确认游戏窗口未最小化".to_string());
    }
    let after = client_area_rect(hwnd)?;
    if after != before {
        return Err(format!(
            "抓帧期间窗口位移/缩放（客户区 {width}x{height}+{left}+{top} → {}x{}+{}+{}），本轮跳过、下一轮重试",
            after.2, after.3, after.0, after.1
        ));
    }
    let (wx, wy, ww, wh) = dwmwa_frame_bounds(hwnd)?;
    if ww == 0 || wh == 0 {
        return Err("目标窗口外框尺寸为 0，请确认游戏窗口未最小化".to_string());
    }
    let sx = shot.width() as f64 / ww as f64;
    let sy = shot.height() as f64 / wh as f64;
    if (sx - 1.0).abs() > 1e-6 || (sy - 1.0).abs() > 1e-6 {
        log::warn!(
            "窗口帧缩放非 1:1（sx={sx} sy={sy}，帧 {}x{} 外框 {ww}x{wh}）：客户区尺寸将偏离标定档基准，请核对",
            shot.width(),
            shot.height()
        );
    }
    let cw = (width as f64 * sx).round() as u32;
    let ch = (height as f64 * sy).round() as u32;
    let mut candidates: Vec<(i32, i32, &str)> = vec![(wx, wy, "DWMWA_EXTENDED_FRAME_BOUNDS")];
    match window_origin_gdi(hwnd) {
        Ok((gx, gy)) if gx != wx || gy != wy => candidates.push((gx, gy, "GetWindowRect")),
        Ok(_) => {}
        Err(e) => log::warn!("读取 GetWindowRect 兜底候选失败: {e}"),
    }
    for (ox, oy, src) in &candidates {
        let off_x = ((left - ox) as f64 * sx).round() as i64;
        let off_y = ((top - oy) as f64 * sy).round() as i64;
        if off_x < 0
            || off_y < 0
            || off_x as u32 + cw > shot.width()
            || off_y as u32 + ch > shot.height()
        {
            continue;
        }
        if *src != "DWMWA_EXTENDED_FRAME_BOUNDS" {
            log::warn!(
                "帧原点回退到 {src}（DWMWA 原点 {wx},{wy} 无法包含客户区），偏移 {off_x},{off_y}"
            );
        }
        let cropped = xcap::image::imageops::crop_imm(shot, off_x as u32, off_y as u32, cw, ch);
        return Ok(cropped.to_image());
    }
    Err(format!(
        "客户区 {width}x{height}+{left}+{top} 超出窗口帧 {}x{}（缩放 sx={sx} sy={sy}），候选帧原点均不可用: {}",
        shot.width(),
        shot.height(),
        candidates
            .iter()
            .map(|(x, y, s)| format!("{s}={x},{y}"))
            .collect::<Vec<_>>()
            .join(" / ")
    ))
}

#[cfg(windows)]
fn capture_client_area(target: &xcap::Window) -> Result<xcap::image::RgbaImage, String> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;

    // xcap `ImplWindow::id()` = `self.hwnd.0 as u32`，此处逆变换还原句柄
    let id = target.id().map_err(|e| format!("读取目标窗口句柄失败: {e}"))?;
    let hwnd = HWND(id as usize as *mut core::ffi::c_void);

    let before = client_area_rect(hwnd)?;
    let (left, top, width, height) = before;
    if width == 0 || height == 0 {
        return Err("目标窗口客户区尺寸为 0，请确认游戏窗口未最小化".to_string());
    }
    if let Some(hit) = occluder_at(hwnd, left, top, width, height) {
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hit, Some(&mut pid)) };
        log::warn!(
            "目标窗口客户区被遮挡（pid={pid}{}）：WGC 窗口级抓帧不受影响，但按键/点击模拟前需把游戏窗口切到前台",
            if pid == std::process::id() { " · 本应用窗口" } else { "" }
        );
    }

    let shot = target
        .capture_image()
        .map_err(|e| format!("WGC 窗口级抓帧失败: {e}"))?;
    crop_client_area_from_frame(hwnd, &shot)
}

/// 非 Windows 占位（整链仅 Windows 可用，入口已有平台守卫）。
#[cfg(not(windows))]
fn capture_client_area(_target: &xcap::Window) -> Result<xcap::image::RgbaImage, String> {
    Err("窗口客户区截图仅 Windows 平台可用".to_string())
}

/// xcap 全局串行锁（模块级，**跨模块共享同一把**）。
///
/// 必要性：`xcap` 的窗口/显示器枚举与捕获在 Windows 上并发进入可整进程直死（无 WER 记录）。
/// 当前有三个并发来源：① `capture_window` 命令（自动轮询哨兵档 200ms/轮）；
/// ② 热键 / 点球即时截图（`capture_window_impl`）；③ 前台检测线程每 2s 的
/// `foreground_matches_target`（`assistant_overlay`）。三者必须串行化。
///
/// 2026-09-16 修正：此前 `assistant_overlay::foreground_matches_target` 内的同名 `XCAP_LOCK`
/// 只是**同名的函数内独立 static**（注释却称「跨模块共享同一把锁」），两把锁互不相干 ⇒
/// 前台检测与截图仍可并发进 xcap。现统一到本模块级锁，`assistant_overlay` 改用 `crate::XCAP_LOCK`。
pub(crate) static XCAP_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 自动会话整帧（`window_*.jpg`）滚动保留张数。
pub(crate) const WINDOW_FRAME_KEEP: usize = 24;

/// 落盘文件名语义段净化（2026-10-13 训练粒度命名）：白名单 [a-zA-Z0-9_-]、限长 40、
/// 空值回落 "unknown"。scene/区域 id 来自前端标定配置，防怪字符与路径注入。
pub(crate) fn sanitize_name_segment(s: &str) -> String {
    let cleaned: String = s
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .collect();
    let trimmed = cleaned.trim_matches('_');
    if trimmed.is_empty() {
        "unknown".to_string()
    } else {
        trimmed.chars().take(40).collect()
    }
}

/// 目录内同前缀截图滚动保留（2026-10-13 用户拍板：自动整帧/ROI 取证图不再无限累积——
/// 标定素材改为按需人工收集，问分辨率或让用户截目标区域图即可）。
///
/// 按 mtime 留最新 [keep] 张，超出删最旧；失败静默（空间治理不作识别链依赖）。
/// 识别链消费 `cap.path` 的窗口足够安全：保留张数 × 轮询间隔远大于单轮异步 OCR 耗时。
pub(crate) fn prune_rolling_frames(dir: &std::path::Path, prefix: &str, keep: usize) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<(std::path::PathBuf, std::time::SystemTime)> = rd
        .filter_map(|e| e.ok())
        .filter(|e| {
            e.file_name()
                .to_str()
                .map_or(false, |n| n.starts_with(prefix) && (n.ends_with(".jpg") || n.ends_with(".png")))
        })
        .filter_map(|e| {
            let mtime = e.metadata().ok()?.modified().ok()?;
            Some((e.path(), mtime))
        })
        .collect();
    if files.len() <= keep {
        return;
    }
    files.sort_by_key(|(_, m)| *m);
    let excess = files.len() - keep;
    for (p, _) in files.into_iter().take(excess) {
        let _ = std::fs::remove_file(p);
    }
}

/// `capture_window` 命令的实现体（热键 / 点球即时链路复用同一管道，见 assistant_overlay）。
/// `file_tag`：落盘文件名前缀（默认 `window`）；**全局热键手动采样传 `shot`**（2026-10-13
/// 用户口径：手动截图须与自动会话帧在目录/最近截图条里可区分，`shot_{stamp}.jpg`）。
pub(crate) fn capture_window_impl(
    process_name: &str,
    include_data_url: bool,
    file_tag: &str,
) -> Result<DtoWindowCapture, String> {
    if cfg!(not(target_os = "windows")) {
        return Err("窗口客户区截图仅 Windows 平台可用".to_string());
    }
    // 批2 v3 耗时分解插桩（2026-09-22）：抓帧 2.4s/帧是横幅漏采/回合落后的物理根因，
    // 本行按阶段留痕（枚举/抓帧/落盘/编码），为下一批优化定位瓶颈；只对 >300ms 的慢帧
    // 打点（快帧不刷屏）。
    let t0 = std::time::Instant::now();
    let _guard = XCAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let needle = process_name.trim().to_lowercase();
    if needle.is_empty() {
        return Err("未配置目标进程名（默认 NRC-Win64-Shipping，可在设置 → 悬浮战斗助手配置）".to_string());
    }

    let hwnd_opt = frame_pool::find_target_hwnd(&needle);
    let t_enum = t0.elapsed();
    // 批7：持久帧池优先（title 池路径按 hwnd 取，无 hwnd 时回退 xcap 路径取）。
    let title = hwnd_opt
        .map(|h| {
            use windows::Win32::UI::WindowsAndMessaging::GetWindowTextW;
            let mut buf = [0u16; 256];
            let n = unsafe { GetWindowTextW(h, &mut buf) };
            windows::core::HSTRING::from_wide(&buf[..n.max(0) as usize]).to_string_lossy()
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "窗口".to_string());
    // 主路（批7）：持久帧池优先 → xcap WGC 回退（用户裁定「选项 4 · WGC 窗口级捕获」）。
    // xcap 注：`capture_image()` 开 `wgc` feature 后即 WGC（DX 窗口不返回冻结帧）。
    let (image, via_pool) = capture_frame_pool_first(&needle)?;
    let width = image.width();
    let height = image.height();
    let t_cap = t0.elapsed();

    // 落盘 JPEG 到临时目录（批3 2026-09-22：V7 慢帧分解实测定音——PNG 编码+落盘占
    // 单帧耗时 75%（~1400ms/帧），是横幅漏采/回合滞后/结算帧检出的共同物理根因；
    // JPEG q85 编码 1920x1200 为 ~50ms 级。OCR/标定/样本链均兼容 JPEG——样本贡献
    // 契约本就是 screenshot.jpg）。
    let out_dir = crate::storage::temp_dir().join("loy_showdown_window_captures");
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("创建截图目录失败: {e}"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let tag = if file_tag.is_empty() { "window" } else { file_tag };
    let path = out_dir.join(format!("{tag}_{stamp}.jpg"));
    {
        use std::io::BufWriter;
        use xcap::image::ImageEncoder as _;
        let file = std::fs::File::create(&path).map_err(|e| format!("创建截图文件失败: {e}"))?;
        let mut writer = BufWriter::new(file);
        let encoder = xcap::image::codecs::jpeg::JpegEncoder::new_with_quality(&mut writer, 85);
        xcap::image::DynamicImage::ImageRgba8(image)
            .to_rgb8()
            .write_with_encoder(encoder)
            .map_err(|e| format!("保存截图失败: {e}"))?;
    }
    // 滚动保留（2026-10-13）：自动会话整帧（window_ 前缀）只留最近 WINDOW_FRAME_KEEP 张——
    // autoPoller 对局内 200ms/轮哨兵是主产源，无限累积实测 3.5G/2.3 万文件；用户拍板
    // 完整截图不再留存（新用户标定素材改按需人工收集）。shot_（手动采样）前缀不匹配、
    // 不清理；保留量 × 轮询间隔给异步 OCR/detectScene 消费 path 留足覆写余量。
    if tag == "window" {
        prune_rolling_frames(&out_dir, "window_", WINDOW_FRAME_KEEP);
    }
    let t_save = t0.elapsed();

    // 批2 v3：include_data_url=false 跳过「回读文件 + base64 + ~4MB 字符串跨 IPC」——
    // 横幅高频通道只需要 path+w/h（OCR 在 Rust 侧按 path 读文件），data_url 是纯浪费；
    // 兼作 A/B 取证（对比两种调用在同局内的耗时差）。
    let data_url = if include_data_url {
        use base64::Engine as _;
        let bytes = std::fs::read(&path).map_err(|e| format!("读取截图失败: {e}"))?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        format!("data:image/jpeg;base64,{b64}")
    } else {
        String::new()
    };
    let t_total = t0.elapsed();
    if t_total.as_millis() > 300 {
        log::info!(
            target: "loy::assistant",
            "[capture] 慢帧分解 {width}x{height} pool={}：枚举={}ms 抓帧={}ms 落盘={}ms 编码={}ms 总={}ms data_url={}",
            via_pool,
            (t_enum.as_millis()),
            (t_cap - t_enum).as_millis(),
            (t_save - t_cap).as_millis(),
            (t_total - t_save).as_millis(),
            t_total.as_millis(),
            include_data_url
        );
    }
    Ok(DtoWindowCapture {
        path: path.to_string_lossy().to_string(),
        title,
        width,
        height,
        data_url,
    })
}

/// 截取「主显示器」整屏并返回 PNG data URL（对齐 Flutter `_useFloatingScreenshot` 的整屏语义）。
///
/// 实际实现效果：
/// - 使用 xcap 枚举全部显示器，取第一个（主/默认显示器）`capture_image()`
/// - 与窗口截图同源规格：标定截图 = 纯画面（整屏），比例坐标才有效
/// - PNG 落盘到临时目录（`path` 供来源追溯），同时返回 base64 data URL 供前端 `<img>` 直接展示
///
/// 2026-09-16 性能修复：同 `capture_window`，此前非 async ⇒ 主线程同步执行整屏 GDI 抓取 +
/// PNG 编码，期间应用 UI 冻结。改 `async` + `spawn_blocking`。
///
/// 2026-09-16 旁路变更（开 xcap `wgc` feature 的连带影响）：`Monitor::capture_image()`
/// 同 feature 分支，现也走 WGC 显示器捕获（D3D11 复制整屏）而非 GDI。标定页依赖本命令
/// 与窗口截图同源同规格，改造后须实测尺寸仍为显示器物理分辨率、画面口径一致。
#[tauri::command]
async fn capture_screen() -> Result<DtoWindowCapture, String> {
    tauri::async_runtime::spawn_blocking(capture_screen_impl)
        .await
        .map_err(|e| format!("整屏截图任务调度失败: {e}"))?
}

/// `capture_screen` 的同步实现体（显示器枚举 + `capture_image()` + PNG 落盘）。
fn capture_screen_impl() -> Result<DtoWindowCapture, String> {
    if cfg!(not(target_os = "windows")) {
        return Err("整屏截图仅 Windows 平台可用".to_string());
    }
    // ADR-437：整屏捕获同样是 WGC 显示器会话（会在整块屏幕上画黄框），同受总开关约束。
    if !frame_pool::vision_capture_enabled() {
        return Err(
            "画面识别已关闭（纯协议模式）：到「设置 → 悬浮战斗助手 → 画面识别」开启后再试"
                .to_string(),
        );
    }
    // 2026-09-18 补锁：本路径此前是**唯一**未持 [`XCAP_LOCK`] 就进 xcap 的运行时入口
    // （`Monitor::all()` + `capture_image()` 均可与 `capture_window_impl` /
    // `foreground_matches_target` 并发进入），属并发致死面的残余缺口，现对齐串行化。
    let _guard = XCAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    use xcap::Monitor;
    let monitors = Monitor::all().map_err(|e| format!("枚举显示器失败: {e}"))?;
    let monitor = monitors
        .into_iter()
        .next()
        .ok_or_else(|| "未发现可用显示器".to_string())?;
    // xcap 0.9 的 Monitor::width()/height() 返回 Result<u32, XCapError>，无法用默认 Display，
    // 这里以 ok() 取 Option 兜底（Resolution 未知时显示 -1）。
    let title = format!(
        "显示器 {}×{}",
        monitor.width().ok().unwrap_or(0),
        monitor.height().ok().unwrap_or(0)
    );
    let image = monitor.capture_image().map_err(|e| format!("截取屏幕失败: {e}"))?;
    let width = image.width();
    let height = image.height();

    let out_dir = crate::storage::temp_dir().join("loy_showdown_screen_captures");
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("创建截图目录失败: {e}"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let path = out_dir.join(format!("screen_{stamp}.png"));
    image.save(&path).map_err(|e| format!("保存截图失败: {e}"))?;

    use base64::Engine as _;
    let bytes = std::fs::read(&path).map_err(|e| format!("读取截图失败: {e}"))?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(DtoWindowCapture {
        path: path.to_string_lossy().to_string(),
        title,
        width,
        height,
        data_url: format!("data:image/png;base64,{b64}"),
    })
}

/// 自动探测项目 `assets/config` 目录（标定编辑器零依赖加载）。
///
/// dev 态：从当前工作目录向上逐级查找包含已知标定文件（regions_mobile_2_33(2670x1200).json）
/// 的 `assets/config`；打包态：回落 bundle.resources 映射出的资源目录（7F-3）。
/// 都找不到返回空串（前端提示用户手动「选 assets/config」）。
#[tauri::command]
fn default_assets_config_dir(app: AppHandle) -> String {
    let marker = "assets/config/regions_mobile_2_33(2670x1200).json";
    if let Some(path) = find_resource_file(&app, marker) {
        if let Some(dir) = path.parent() {
            return dir.to_string_lossy().to_string();
        }
    }
    String::new()
}

/// 解析随包资源文件（7F-3）：dev cwd 探测 → tauri 资源目录 → exe 同级目录。
///
/// `rel` 为相对项目根的 posix 风格路径（如 `assets/data/head_phash_index.json`），
/// 与 tauri.conf.json `bundle.resources` 的映射目标一致。
fn find_resource_file(app: &AppHandle, rel: &str) -> Option<PathBuf> {
    let rel_path = PathBuf::from(rel.replace('/', std::path::MAIN_SEPARATOR_STR));
    // 1) dev：项目根 assets/…（从 cwd 向上最多 8 级，保留原探测语义）
    let mut dir = std::env::current_dir().ok()?;
    for _ in 0..8 {
        let cand = dir.join(&rel_path);
        if cand.exists() {
            return Some(cand);
        }
        if !dir.pop() {
            break;
        }
    }
    // 2) 打包：bundle.resources → $RESOURCE/<rel>（Windows NSIS 即安装目录）
    if let Ok(res) = app.path().resource_dir() {
        let cand = res.join(&rel_path);
        if cand.exists() {
            return Some(cand);
        }
    }
    // 3) 兜底：exe 同级目录（免安装绿色形态）
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            let cand = exe_dir.join(&rel_path);
            if cand.exists() {
                return Some(cand);
            }
        }
    }
    None
}

// ── 识别预览（差距 2-4）：OCR + 头像 pHash，供开发机标定工具实时预览 ──
// 7F-3 后 OCR 主链为原生 ort + PP-OCRv5 rec（native_ocr），资源文件（rec 模型、
// pHash 索引）经 find_resource_file 支持 dev cwd 探测与打包态资源目录双通道。

/// 自动探测 `tools/ocr/windows_ocr.py`（识别预览 OCR 脚本），找不到返回 None。
fn find_ocr_script() -> Option<PathBuf> {
    let mut dir = std::env::current_dir().ok()?;
    for _ in 0..8 {
        let cand = dir.join("tools").join("ocr").join("windows_ocr.py");
        if cand.exists() {
            return Some(cand);
        }
        if !dir.pop() {
            break;
        }
    }
    None
}

/// 定位 Python 解释器（供 OCR 脚本运行）。
/// 顺序：`PYTHON_PATH` 环境变量 → PATH 上 `python` → `python3` → 常见安装目录。
fn find_python() -> Option<String> {
    if let Ok(p) = std::env::var("PYTHON_PATH") {
        let p = p.trim();
        if !p.is_empty() {
            return Some(p.to_string());
        }
    }
    for name in ["python", "python3"] {
        if std::process::Command::new(name)
            .arg("--version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
        {
            return Some(name.to_string());
        }
    }
    for base in [r"C:\Program Files\Python", r"C:\Python"] {
        if let Ok(entries) = std::fs::read_dir(base) {
            if let Some(ok) = entries.filter_map(|e| e.ok()).find_map(|e| {
                let p = e.path().join("python.exe");
                p.exists().then(|| p.to_string_lossy().to_string())
            }) {
                return Some(ok);
            }
        }
    }
    None
}

/// 把本地图片文件读取为 data URL（识别预览「从文件系统选图」展示给画布）。
/// 实际实现效果：按扩展名推断 MIME，base64 编码后返回 `data:<mime>;base64,<b64>`；
/// 图片自然宽高由前端 `loadImgSizeAsync` 从 data URL 推断，这里不重复解码。
#[tauri::command]
fn read_image_as_data_url(path: String) -> Result<String, String> {
    let p = PathBuf::from(&path);
    let bytes = std::fs::read(&p).map_err(|e| format!("读取图片失败: {e}"))?;
    let ext = p
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("png")
        .to_lowercase();
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "gif" => "image/gif",
        _ => "image/png",
    };
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:{mime};base64,{b64}"))
}

/// 标定页「最近截图」列表条目（文件名含毫秒时间戳；mtime 供展示与排序兜底）。
#[derive(serde::Serialize)]
struct CaptureFileMeta {
    path: String,
    file_name: String,
    mtime_ms: u64,
    size: u64,
}

/// 列举窗口截图目录（`%TEMP%/loy_showdown_window_captures`，window_*.jpg）最新若干张。
///
/// 背景（2026-10-12 用户口径）：快捷键/标定页截图**本来就是时间戳累积、互不覆盖**
/// （批3 2026-09-22 起），但标定页画布只显示最新一张、没有回看入口——用户误以为
/// 「截一个覆盖一个」。本命令给标定页「最近截图」条提供数据，点击即载入画布；
/// 目录整体保留（环形清理是另一件事，未做）。
#[tauri::command]
fn list_window_captures(limit: Option<usize>) -> Result<serde_json::Value, String> {
    let dir = crate::storage::temp_dir().join("loy_showdown_window_captures");
    let mut metas: Vec<CaptureFileMeta> = Vec::new();
    match std::fs::read_dir(&dir) {
        Ok(rd) => {
            for entry in rd.flatten() {
                let p = entry.path();
                let name = p
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_default();
                // window_ = 自动会话/命令帧；shot_ = 热键手动采样（2026-10-13 区分口径）
                let is_capture = (name.starts_with("window_") || name.starts_with("shot_"))
                    && name.ends_with(".jpg");
                if !is_capture {
                    continue;
                }
                let Ok(meta) = entry.metadata() else { continue };
                let mtime_ms = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                metas.push(CaptureFileMeta {
                    path: p.to_string_lossy().to_string(),
                    file_name: name,
                    mtime_ms,
                    size: meta.len(),
                });
            }
        }
        Err(e) => return Err(format!("读取截图目录失败: {e}")),
    }
    metas.sort_by(|a, b| b.mtime_ms.cmp(&a.mtime_ms));
    metas.truncate(limit.unwrap_or(40));
    Ok(serde_json::json!({
        "dir": dir.to_string_lossy(),
        "files": metas,
    }))
}

/// 在资源管理器中打开路径（标定页「打开标定文件夹」自检入口，2026-10-13 用户口径：
/// 肉眼验证 `save_regions` 直写产物确实落盘、标定截图与对局帧混存实况）。
///
/// 目录 → 直接打开；文件 → 父目录中定位选中（`explorer /select,`）。Windows 专属
/// （与 `capture_window_regions_impl` 同款平台闸）。`spawn` 即返回、不等待退出——
/// explorer.exe 打开成功也常返回非零退出码，等待/检查状态只会误报。
#[tauri::command]
fn reveal_in_explorer(path: String) -> Result<(), String> {
    if cfg!(not(target_os = "windows")) {
        return Err("打开文件夹仅 Windows 平台可用".to_string());
    }
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err(format!("路径不存在：{path}"));
    }
    let arg = if p.is_dir() {
        p.to_string_lossy().to_string()
    } else {
        format!("/select,{}", p.to_string_lossy())
    };
    std::process::Command::new("explorer.exe")
        .arg(&arg)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("启动资源管理器失败：{e}"))
}

/// 扫图识别用：把前端选中的图片字节落到临时文件，返回本地路径。
///
/// 背景（2026-11-20 Windows 扫图批）：`ocr_region` 按路径读图（同帧多 ROI 帧缓存也以
/// 路径为键），而扫图页在浏览器层用 `<input type=file>` 选图只有字节——本命令做
/// 字节→临时文件桥接，页面现有选图流程零改动（浏览器版无 invoke，扫图入口直接隐藏）。
///
/// 扩展名白名单（png/jpg/jpeg/webp/bmp）只影响临时文件命名，不改变解码行为
/// （`ocr_region` 内 `open_image` 按内容解码）。
#[tauri::command]
fn save_scan_image(bytes: Vec<u8>, ext: String) -> Result<String, String> {
    const ALLOWED: [&str; 5] = ["png", "jpg", "jpeg", "webp", "bmp"];
    let ext = ext.to_ascii_lowercase();
    if !ALLOWED.contains(&ext.as_str()) {
        return Err(format!("不支持的图片类型：{ext}（允许 png/jpg/jpeg/webp/bmp）"));
    }
    if bytes.is_empty() {
        return Err("图片字节为空".to_string());
    }
    let name = format!(
        "loy_scan_{}.{ext}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    );
    let path = std::env::temp_dir().join(name);
    std::fs::write(&path, &bytes).map_err(|e| format!("写临时文件失败: {e}"))?;
    Ok(path.to_string_lossy().to_string())
}

/// 扫图 B 路线：全图 OCR（det 文本检测 + 逐框 rec），输出契约与 `ocr_region` 一致。
///
/// A 路线（布局模板）落空时的通用回退——任意截图布局都能出「带坐标文字块」。
/// det 模型缺失/推理失败返回明确错误（不影响 A 路线，二者独立降级）。
/// async + spawn_blocking：det 推理数百毫秒级，不得占主线程（同 `ocr_region` 先例）。
#[cfg(windows)]
#[tauri::command]
async fn ocr_full_image(app: AppHandle, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // det 模型注入与 rec 同模式（dev cwd / 资源目录 / exe 同级三级解析）
        if !card_det_ocr::model_ready() {
            if let Some(model) = find_resource_file(&app, card_det_ocr::DET_MODEL_REL_PATH) {
                card_det_ocr::set_model_path(model);
            }
        }
        card_det_ocr::ocr_full_image_native(&path)
    })
    .await
    .map_err(|e| format!("OCR 任务调度失败: {e}"))?
}

#[cfg(not(windows))]
#[tauri::command]
async fn ocr_full_image(_app: AppHandle, _path: String) -> Result<String, String> {
    Err("全图 OCR 仅 Windows 桌面可用".to_string())
}

/// 对截图中某个矩形区域执行 OCR。
///
/// 主链（7F-3；2026-09-16 引擎替换，2026-09-17 升级 v5）：Rust 原生 ort 加载随包
/// PP-OCRv5 rec 模型
/// （rec-only：已有标定 ROI ⇒ 跳过 det/cls，直接单行识别；打包态免随包 Python/Tesseract），
/// 输出契约与 windows_ocr.py 兼容（实现见 native_ocr 模块）。
/// 回落链：模型缺失/推理失败等原生不可用时退回 Python 链路（dev 机保留），
/// 两端都失败时返回合并错误（打包态给出明确降级提示）。
///
/// `path`：截图本地路径（来自 `capture_window`/`capture_screen` 的 `path`，或手动选图回调）。
/// `x/y/width/height`：区域像素矩形（相对截图自然尺寸）；宽高 ≤0 视为非法（rec-only 引擎
/// 需具体 ROI，整图识别需文本框检测模型，未随包），返回错误。
///
/// 2026-09-16 性能修复：本命令此前为**非 async** ⇒ 主线程同步跑单行 rec 推理（常驻引擎约
/// 10~30ms/次，但首帧含引擎构建 ~0.16s 与模型解析）。自动轮询一轮内会连续发数十次本命令
/// （场景探测逐区域 + 战报逐槽位 + 分数探测），累加后主线程被长时间占满，表现为点球后
/// 整窗卡顿。改 `async` + `spawn_blocking`（`native_ocr` 内部 `SLOT` 互斥仍保证推理串行）。
#[tauri::command]
async fn ocr_region(
    app: AppHandle,
    path: String,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || ocr_region_impl(app, path, x, y, width, height))
        .await
        .map_err(|e| format!("OCR 任务调度失败: {e}"))?
}

/// `ocr_region` 的同步实现体（原生 ort 主链 + Python 回落）。
fn ocr_region_impl(
    app: AppHandle,
    path: String,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<String, String> {
    // 模型路径注入：随包 rec 模型经 find_resource_file 三级解析（dev cwd / 资源目录 / exe 同级），
    // 解析成功即登记到 native_ocr 常驻槽位；已就绪则跳过探测（免每次 OCR 重复扫目录）。
    // 解析失败不在此报错，交由下方 ocr_region_native 给出明确提示（下次调用会再试一次）。
    #[cfg(windows)]
    if !native_ocr::model_ready() {
        if let Some(model) = find_resource_file(&app, native_ocr::MODEL_REL_PATH) {
            native_ocr::set_model_path(model);
        }
    }
    #[cfg(not(windows))]
    let _ = &app;
    #[cfg(windows)]
    match native_ocr::ocr_region_native(&path, x, y, width, height) {
        Ok(out) => return Ok(out),
        Err(native_err) => {
            if let Ok(out) = ocr_region_python(&path, x, y, width, height) {
                return Ok(out);
            }
            let python_hint = if find_ocr_script().is_none() {
                "；Python 回落不可用（未找到 tools/ocr/windows_ocr.py，打包态属预期）"
            } else {
                "；Python 回落亦失败"
            };
            return Err(format!("{native_err}{python_hint}"));
        }
    }
    #[cfg(not(windows))]
    ocr_region_python(&path, x, y, width, height)
}

/// aux_1 感叹号图标颜色采样结果（契约见下方 `sample_region_color`）。
///
/// 字段名 camelCase 直供前端使用；`sampled` 为实际参与判定的像素数（0 = 区域越界/空）。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RegionColorSample {
    /// 是否判定感叹号图标在场（vivid 占比 ≥ [AUX1_ICON_COLOR_MIN_RATIO]）。
    hit: bool,
    /// 高饱和暖色像素占比（0..1）。
    ratio: f64,
    /// 采样区平均 RGB（调色板校验用）。
    avg: [u8; 3],
    /// 采样区最大饱和度（max-min，0..255）。
    max_sat: u8,
    /// 实际采样像素数。
    sampled: u32,
}

/// 感叹号颜色采样区收缩比例（对齐 Android `matchAux1Icon`：框内 70%）。
const AUX1_SHRINK_RATIO: f32 = 0.7;
/// 收缩后单边像素下限（对齐 Android `coerceAtLeast(4)`）。
const AUX1_MIN_SIDE: i32 = 4;
/// 采样行数上限（对齐 Android `AUX1_MAX_SAMPLE_ROWS`，超限跳行采样）。
const AUX1_MAX_SAMPLE_ROWS: i32 = 96;
/// vivid 像素占比阈值（对齐 Android `AUX1_ICON_COLOR_MIN_RATIO`）。
const AUX1_ICON_COLOR_MIN_RATIO: f64 = 0.04;

/// 采样截图某区域的像素颜色，判定结算页 aux_1 感叹号图标是否在场。
///
/// 背景（2026-09-18 用户裁定）：结算判据单条件化——`battle_result_aux_1` 感叹号图标为
/// **唯一判据**（aux_2「我方战况」标题不可靠，游戏有时不显示该元素）。图标为图形非文字，
/// OCR 读不到，须靠颜色匹配；Android 侧实现见 `RegionConfigLoader.matchAux1Icon`，本命令
/// **逐条对齐**该算法（收缩 70% → 跳行采样 → `sat > 55 && maxV > 120 && r ≥ b` 计 vivid
/// → 占比 ≥ 0.04 判命中），保证两端同源（L1-012/L1-018）。
///
/// `path`：截图本地路径（来自 `capture_window`/`capture_screen`，或手动选图回调）。
/// `x/y/width/height`：区域像素矩形（相对截图自然尺寸，即前端 `regionAbsRect` 结果）；
/// 宽高 ≤0 视为非法（须具体 ROI，不做整图采样）。
///
/// 越界（收缩区与图像无交集）不算错误，返回 `hit=false, sampled=0`（对齐 Android 静默失效）。
///
/// 性能：改 `async` + `spawn_blocking`（同 `ocr_region`，2026-09-16 卡顿修复同因）——
/// 自动轮询会逐帧调用本命令，同步解码+采样会阻塞主线程。
#[tauri::command]
async fn sample_region_color(
    path: String,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<RegionColorSample, String> {
    tauri::async_runtime::spawn_blocking(move || sample_region_color_impl(&path, x, y, width, height))
        .await
        .map_err(|e| format!("颜色采样任务调度失败: {e}"))?
}

/// `sample_region_color` 的同步实现体（算法对齐 Android `RegionConfigLoader.matchAux1Icon`）。
fn sample_region_color_impl(
    path: &str,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<RegionColorSample, String> {
    if width <= 0 || height <= 0 {
        return Err(format!("区域矩形非法（{width}x{height}），颜色采样需具体 ROI"));
    }
    let img = xcap::image::open(path)
        .map_err(|e| format!("打开截图失败（{path}）: {e}"))?
        .to_rgb8();
    let (img_w, img_h) = (img.width() as i32, img.height() as i32);

    // 收缩到框内 70%，避免套住区域边缘背景（对齐 Android：以区域中心为锚点）。
    let cx = x + width / 2;
    let cy = y + height / 2;
    let sw = ((width as f32 * AUX1_SHRINK_RATIO) as i32).max(AUX1_MIN_SIDE);
    let sh = ((height as f32 * AUX1_SHRINK_RATIO) as i32).max(AUX1_MIN_SIDE);
    // 与图像求交（对齐 Android `src.intersect(0, 0, width, height)`）；无交集则静默失效。
    let left = (cx - sw / 2).max(0);
    let top = (cy - sh / 2).max(0);
    let right = (cx + sw / 2).min(img_w);
    let bottom = (cy + sh / 2).min(img_h);
    let no_hit = RegionColorSample { hit: false, ratio: 0.0, avg: [0, 0, 0], max_sat: 0, sampled: 0 };
    if right <= left || bottom <= top {
        return Ok(no_hit);
    }
    let sample_w = right - left;
    let sample_h = bottom - top;

    // 限制采样行数（区域小，通常 1 轮即完；超限跳行采样）。
    let step = (sample_h / AUX1_MAX_SAMPLE_ROWS).max(1);
    let mut vivid: u32 = 0;
    let mut sampled: u32 = 0;
    let (mut r_acc, mut g_acc, mut b_acc) = (0u64, 0u64, 0u64);
    let mut max_sat: u8 = 0;
    let mut row = top;
    while row < bottom {
        for col in left..right {
            let p = img.get_pixel(col as u32, row as u32);
            let (rr, gg, bb) = (p[0], p[1], p[2]);
            let max_v = rr.max(gg).max(bb);
            let min_v = rr.min(gg).min(bb);
            let sat = max_v - min_v;
            // 高饱和暖色（感叹号惯例为黄/橙/红警戒色）：排除近黑近灰。
            if sat > 55 && max_v > 120 && rr >= bb {
                vivid += 1;
            }
            r_acc += rr as u64;
            g_acc += gg as u64;
            b_acc += bb as u64;
            if sat > max_sat {
                max_sat = sat;
            }
            sampled += 1;
        }
        row += step;
    }
    if sampled == 0 {
        return Ok(no_hit);
    }
    let ratio = vivid as f64 / sampled as f64;
    let avg = [(r_acc / sampled as u64) as u8, (g_acc / sampled as u64) as u8, (b_acc / sampled as u64) as u8];
    log::debug!(
        "aux_1 调色板（PC）: vivid={ratio:.4} avg=({},{},{}) maxSat={max_sat} ({sample_w}x{sample_h})",
        avg[0], avg[1], avg[2]
    );
    Ok(RegionColorSample {
        hit: ratio >= AUX1_ICON_COLOR_MIN_RATIO,
        ratio,
        avg,
        max_sat,
        sampled,
    })
}

/// Python OCR 回落实现体（调用 `tools/ocr/windows_ocr.py`，复用参考端 pytesseract 方案）。
///
/// `path`：截图本地路径（来自 `capture_window`/`capture_screen` 的 `path`，或手动选图回调）。
/// `x/y/width/height`：区域像素矩形（相对截图自然尺寸）。
/// 实际实现效果：以 python 运行脚本并传入参数，脚本解析后输出 JSON 到 stdout，这里原样返回给前端；
/// exit code != 0 时抛错（含 stderr），无输出也视为失败。
///
/// 安全前提：本地开发机维护工具（受 DEV 门禁），path 由用户选图/截图而来，不做网络服务暴露。
/// 7F-3 后降级为 ocr_region 的 Python 回落实现体（主链见上方原生 ort + PP-OCRv5 rec 命令）。
fn ocr_region_python(path: &str, x: i32, y: i32, width: i32, height: i32) -> Result<String, String> {
    let script = find_ocr_script()
        .ok_or_else(|| "未找到 tools/ocr/windows_ocr.py，请从项目根目录运行（或导出时将其纳入资源）".to_string())?;
    let python = find_python().ok_or_else(|| {
        "未找到 Python 环境，请安装 Python 并将 pytesseract 所需 Tesseract 纳入 PATH，或设 PYTHON_PATH".to_string()
    })?;
    let out = std::process::Command::new(&python)
        .arg(&script)
        .arg("--image")
        .arg(&path)
        .arg("--x")
        .arg(x.to_string())
        .arg("--y")
        .arg(y.to_string())
        .arg("--width")
        .arg(width.to_string())
        .arg("--height")
        .arg(height.to_string())
        .output()
        .map_err(|e| format!("启动 OCR 进程失败: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "OCR 失败(exit {}): {}",
            out.status.code().unwrap_or(-1),
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    if stdout.trim().is_empty() {
        return Err("OCR 无输出".to_string());
    }
    Ok(stdout)
}

/// 读取头像 pHash 索引资产 JSON（`assets/data/head_phash_index.json`），供前端头像素匹配。
/// 7F-3 后支持打包态：文件经 bundle.resources 随包装入安装目录，find_resource_file 双通道解析。
#[tauri::command]
fn load_head_phash_index(app: AppHandle) -> Result<String, String> {
    let path = find_resource_file(&app, "assets/data/head_phash_index.json").ok_or_else(
        || "未找到 assets/data/head_phash_index.json（dev 请从项目根运行；打包态该文件应随包）".to_string(),
    )?;
    std::fs::read_to_string(&path).map_err(|e| format!("读取 head_phash_index.json 失败: {e}"))
}

// ── Tauri Commands（计算入口：DTO 入参/出参，Rust core 计算） ──

/// 计算单次伤害（入参/出参为 DTO，JS 契约与 Web WASM `calculate_damage` 一致）。
#[tauri::command]
fn calculate_damage(
    attacker: DtoPetStats,
    defender: DtoPetStats,
    skill: DtoSkill,
    context: DtoBattleContext,
) -> DtoDamageResult {
    let attacker = damage_core::PetStats::from(attacker);
    let defender = damage_core::PetStats::from(defender);
    let skill = damage_core::Skill::from(skill);
    let context = damage_core::BattleContext::from(context);
    damage_core::calculate_damage(&attacker, &defender, &skill, &context).into()
}

/// 根据种族值 + 个体值 + 性格计算实际六项属性。
#[tauri::command]
fn calculate_pet_stats(
    base_stats: DtoPetBaseStats,
    individual_values: DtoIndividualValues,
    nature_name: Option<String>,
) -> DtoPetStats {
    let nature = damage_core::parse_nature_modifier(nature_name.as_deref());
    damage_core::calculate_pet_stats(
        &damage_core::PetBaseStats::from(base_stats),
        &damage_core::IndividualValues::from(individual_values),
        &nature,
        damage_core::RoundingMode::Normal,
    )
    .into()
}

/// 攻击属性对防守方（可能双属性）的克制倍率。
/// 未知属性视为中性（1.0），与 Web WASM `get_type_effectiveness` 契约一致。
#[tauri::command]
fn get_type_effectiveness(attack_type: String, defend_types: Vec<String>) -> f64 {
    let Some(attack) = parse_element_type(&attack_type) else {
        return 1.0;
    };
    let defends: Vec<damage_core::ElementType> = defend_types
        .iter()
        .filter_map(|t| parse_element_type(t))
        .collect();
    if defends.is_empty() {
        return 1.0;
    }
    damage_core::type_chart::full_type_chart().multiplier_against(attack, &defends)
}

/// 属性英文名 → 中文带"系"后缀全称（对齐 Web WASM `element_type_label`）。
#[tauri::command]
fn element_type_label(name: String) -> String {
    damage_core::ElementType::label_for_name(&name)
}

// ── ADB 真机联动（ADR-013 AD-1：区域标定为开发者侧职责，Windows debug 构建消费闭环）──
//
// 标定工作流断点补全（此前 push/pull 全是手工 adb 步骤）：
//   桌面标定编辑器 save_regions 直写 assets/config → 本组命令推到真机 regions_override
//   → Android RegionConfigLoader override 目录免重装热更 → 识别验证导出 recog_verify
//   → 本组命令拉回本地 → RecognitionReviewPage 人工对照。
//
// 存储语义（Android 侧约束）：
// - regions_override 推到**内部** filesDir/regions_override（run-as 写入；debug 包限定）。
//   RegionConfigLoader.overrideBases 内部目录是兜底消费位，外部 sdcard 目录在 Android 11+
//   对 adb push 不可靠（scoped storage），故统一走 run-as 通路。
// - recog_verify 在内部 filesDir/recog_verify（RecognitionLogger 写入），adb pull 不可直达，
//   经 run-as cp 到应用自有外部目录再 pull（app uid 对自己 external 目录可写）。
// - run-as 仅 debug 构建有效——与「用户 Windows app / release 包不暴露此功能」的平台分工一致。

/// 应用 applicationId（android/app/build.gradle.kts 同源，勿单边修改）。
const ANDROID_APP_ID: &str = "com.loyshowdown.app";
/// 设备端 regions_override 目录（内部 filesDir，相对 run-as 根）。
const DEVICE_OVERRIDE_REL: &str = "files/regions_override";
/// 设备端 recog_verify 样本根目录（内部 filesDir，相对 run-as 根）。
const DEVICE_RECOG_VERIFY_REL: &str = "files/recog_verify";

#[derive(serde::Serialize)]
struct AdbDevice {
    serial: String,
    state: String,
}

/// 执行 adb 并返回 stdout（非零退出抛错，含 stderr 摘要）。
fn run_adb(args: &[&str]) -> Result<String, String> {
    let out = std::process::Command::new("adb")
        .args(args)
        .output()
        .map_err(|e| format!("adb 执行失败（确认 adb 已安装并在 PATH）: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() { stdout } else { stderr });
    }
    Ok(stdout)
}

/// GET adb_devices — 列出 adb 设备（serial + state；无设备返回空表，不报错）。
#[tauri::command]
fn adb_devices() -> Result<Vec<AdbDevice>, String> {
    let out = std::process::Command::new("adb")
        .args(["devices"])
        .output()
        .map_err(|e| format!("adb 执行失败（确认 adb 已安装并在 PATH）: {e}"))?;
    let text = String::from_utf8_lossy(&out.stdout);
    let mut devices = Vec::new();
    for line in text.lines().skip(1) {
        let line = line.trim();
        if line.is_empty() || line.starts_with('*') {
            continue;
        }
        let mut parts = line.split_whitespace();
        if let (Some(serial), Some(state)) = (parts.next(), parts.next()) {
            devices.push(AdbDevice {
                serial: serial.to_string(),
                state: state.to_string(),
            });
        }
    }
    Ok(devices)
}

/// 推送本地文件到设备 /data/local/tmp（中转站，shell 用户可写）。
fn adb_push_to_tmp(serial: &str, local: &std::path::Path, tmp_name: &str) -> Result<String, String> {
    let tmp = format!("/data/local/tmp/{tmp_name}");
    run_adb(&["-s", serial, "push", &local.to_string_lossy(), &tmp]).map(|_| ())?;
    Ok(tmp)
}

/// POST adb_push_regions — 把标定 JSON 推送到设备内部 regions_override（run-as，debug 包限定）。
///
/// `root_dir`：本地标定根目录（assets/config）；`file_name`：档位文件名（同 save_regions 约束）。
/// 通路：adb push → /data/local/tmp → run-as cp 到 files/regions_override/{file_name} → 清理。
#[tauri::command]
fn adb_push_regions(root_dir: String, file_name: String, serial: String) -> Result<String, String> {
    let fname = PathBuf::from(&file_name);
    if fname.is_absolute()
        || file_name.contains('/')
        || file_name.contains('\\')
        || fname
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::CurDir))
    {
        return Err("非法文件名（须为纯档位文件名）".to_string());
    }
    if !file_name.ends_with(".json") {
        return Err("仅支持推送 .json 标定文件".to_string());
    }
    let local = PathBuf::from(&root_dir).join(&fname);
    if !local.is_file() {
        return Err(format!("本地文件不存在（请先保存）: {}", local.display()));
    }
    // 中转：shell 用户可写 /data/local/tmp；目标内部目录由 run-as（app uid）落盘。
    let tmp = adb_push_to_tmp(&serial, &local, "loy_regions_push.json")?;
    let mkdir = format!("mkdir -p {DEVICE_OVERRIDE_REL}");
    let cp = format!("cp {tmp} {DEVICE_OVERRIDE_REL}/{file_name} && chmod 644 {DEVICE_OVERRIDE_REL}/{file_name}");
    let result = run_adb(&["-s", &serial, "shell", "run-as", ANDROID_APP_ID, "sh", "-c", &mkdir])
        .and_then(|_| {
            run_adb(&["-s", &serial, "shell", "run-as", ANDROID_APP_ID, "sh", "-c", &cp])
        });
    let _ = run_adb(&["-s", &serial, "shell", "rm", "-f", &tmp]);
    result?;
    Ok(format!("{DEVICE_OVERRIDE_REL}/{file_name}（重启 App 进程后生效；模板 OnceLock 与区域不缓存）"))
}

/// POST adb_pull_recog_verify — 把设备内部 recog_verify 样本树拉回本地（run-as 中转，debug 包限定）。
///
/// 通路：run-as cp -r → 应用自有外部目录（sdcard）→ adb pull → 清理外部中转。
/// 返回本地落盘根目录（{local_dir}/recog_verify）。
#[tauri::command]
fn adb_pull_recog_verify(serial: String, local_dir: String) -> Result<String, String> {
    let external_rel = format!(
        "/sdcard/Android/data/{ANDROID_APP_ID}/files/recog_verify_pull"
    );
    // 清理可能存在的外部中转残留，再整树复制。
    let _ = run_adb(&["-s", &serial, "shell", "run-as", ANDROID_APP_ID, "sh", "-c", &format!("rm -rf {external_rel}")]);
    run_adb(&[
        "-s", &serial, "shell", "run-as", ANDROID_APP_ID, "sh", "-c",
        &format!("cp -r {DEVICE_RECOG_VERIFY_REL} {external_rel}"),
    ])
    .map_err(|e| format!("设备端复制失败（确认 debug 包已安装且样本已导出）: {e}"))?;

    let local = PathBuf::from(&local_dir);
    std::fs::create_dir_all(&local).map_err(|e| format!("创建本地目录失败: {e}"))?;
    let pull = run_adb(&["-s", &serial, "pull", &external_rel, &local.to_string_lossy()]);
    let _ = run_adb(&["-s", &serial, "shell", "run-as", ANDROID_APP_ID, "sh", "-c", &format!("rm -rf {external_rel}")]);
    pull.map_err(|e| format!("adb pull 失败: {e}"))?;
    Ok(local.join("recog_verify_pull").to_string_lossy().to_string())
}

// ── App Builder ──

/// SPA fallback 假阳性拒绝（7F-5/N3）：tauri 内置资产解析对缺失路径无条件回落
/// index.html（`{path}.html` → `{path}/index.html` → `index.html`，全部 200），
/// 导致 `/data/**`、`/assets/**` 缺失文件时前端拿到 200+HTML（fetch JSON 走错分支）。
/// 协议层嗅探：路径末段形如静态资源（带非 html 扩展名）而响应却是 text/html
/// → 判定为 fallback，改写 404+空体；无扩展名的 SPA 路由（/battles/:id 等）不受影响。
fn reject_static_fallback(
    request: &tauri::http::Request<Vec<u8>>,
    response: &mut tauri::http::Response<std::borrow::Cow<'static, [u8]>>,
) {
    use tauri::http::header::CONTENT_TYPE;
    use tauri::http::StatusCode;
    let is_html = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.starts_with("text/html"))
        .unwrap_or(false);
    if !is_html {
        return;
    }
    let last = request.uri().path().rsplit('/').next().unwrap_or("");
    let is_staticish = match last.rsplit_once('.') {
        Some((stem, ext)) => !stem.is_empty() && !ext.eq_ignore_ascii_case("html"),
        None => false,
    };
    if is_staticish {
        *response.status_mut() = StatusCode::NOT_FOUND;
        *response.body_mut() = std::borrow::Cow::Borrowed(&[][..]);
    }
}

/// 在 setup 阶段创建主窗（7F-5）：需挂 `on_web_resource_request` 做 SPA fallback
/// 拒绝，该钩子只在 WebviewWindowBuilder 上有——主窗因此从 tauri.conf.json windows
/// 数组（已置空）移到代码创建；标签保持 "main"（capabilities/default.json 同名授权）。
///
/// `disable_drag_drop_handler()`（2026-09-18 修）：Tauri 2 默认注册 OS 级拖放处理器，
/// 会吞掉 Windows webview 的 HTML5 拖放事件（wry 文档：「required to use HTML5 drag and
/// drop APIs on the frontend on Windows」）→ 技能槽/精灵槽的 `draggable` + onDrop 全部失效。
/// 关闭后由前端自行处理拖放（本应用无「拖文件进窗」需求，无副作用）。
fn create_main_window_at_setup(app: &AppHandle) -> Result<(), String> {
    // V53 网络诊断开关（2026-09-29 实机「Failed to fetch」A/B 定罪）：通过环境变量
    // `LOY_WEBVIEW_NET_DEBUG=1` 启用时，给 WebView2 网络服务注入排除性启动参数——
    // 禁 QUIC/H2（强制 HTTP/1.1 新建连接）+ 禁证书吊销检查（CRL/OCSP 被防火墙吞包时
    // Chromium 栈会挂起而 WinHTTP 容忍）。逐项开关定位；未设置 = 完全不影响现网行为。
    let net_debug = std::env::var("LOY_WEBVIEW_NET_DEBUG").as_deref() == Ok("1");
    if net_debug {
        log::info!(
            target: "loy::assistant",
            "[net-debug] WebView2 网络诊断参数已启用：--disable-quic --disable-http2 --check-for- Rev Checking 禁用组"
        );
    }
    // ★ 2026-11-28：夜版（nightly）与正式版**并存**——构建期 `LOY_NIGHTLY=1`（由
    // `tools/build_nightly.py` 注入）时标题带 Nightly，配合独立 identifier/productName
    //（`tauri.nightly.conf.json`）形成可识别的第二个应用。
    let app_title = if option_env!("LOY_NIGHTLY").is_some() {
        "Loy Showdown Nightly"
    } else {
        "Loy Showdown"
    };
    let mut builder = tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::App("index.html".into()))
        .title(app_title)
        .inner_size(1200.0, 800.0)
        .min_inner_size(900.0, 600.0)
        .resizable(true)
        .fullscreen(false)
        .focused(true)
        .disable_drag_drop_handler()
        .data_directory(crate::storage::webview_data_dir())
        .on_web_resource_request(|request, response| reject_static_fallback(&request, response));
    if net_debug {
        // wry 契约：设置 additional_browser_args 会**整体替换**默认参数串，须显式带上
        // wry 默认的 disable-features（见 wry-0.55 webview2/mod.rs:297）再追加诊断组。
        // --log-net-log：网络层全量事件日志（fetch 的真实 ERR_ 码在此），落 %TEMP% 供取证。
        let netlog = crate::storage::temp_dir().join("loy_netlog.json");
        builder = builder.additional_browser_args(&format!(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,msWebView2NetworkServiceQuic --disable-http2 --log-net-log={}",
            netlog.display()
        ));
        log::info!(target: "loy::assistant", "[net-debug] net-log 落盘：{}", netlog.display());
    }
    builder
        .build()
        .map_err(|e| format!("创建主窗失败: {e}"))?;
    Ok(())
}

/// 确保主窗存在且可见（L-8 点球自举，2026-09-21）：球窗的启停广播由**主窗前端**接听，
/// 主窗被关（WebviewWindow 已 drop）或最小化/隐藏 ⇒ 广播无人接 ⇒ 点球静默无效（实机两例）。
///
/// 返回 `true` = 主窗在且 webview 存活（监听在位，可立即广播）；
/// 返回 `false` = 主窗曾关闭已按 setup 同参**重建**——前端重新挂载需 2~3 秒，调用方**本轮不要
/// 广播**（发了也没人接），应提示用户稍后再次点击。
///
/// 点球自举（L-8）：确保主窗**存活**——被关则重建；**隐藏/最小化绝不恢复到前台**。
///
/// V58 修正（2026-10-03 用户报障「点球把主应用一并弹前台」）：旧实现 unminimize+show
/// 抬主窗压过游戏。实机多局实证（2026-10-03 三局：游戏前台、主窗隐藏期间
/// [auto]/[faint]/battle_settle 到达行持续流动）：**隐藏的主窗 webview 照常运行、
/// 照常收 Tauri 事件**——启停广播（EV_AUTO_TOGGLE）不需要可见窗。恢复动作整段删除，
/// 仅保留「窗口被销毁 ⇒ 重建」路径（返回 false = 前端挂载中，本轮不广播）。
pub(crate) fn ensure_main_window_alive(app: &AppHandle) -> bool {
    match app.get_webview_window("main") {
        Some(_win) => true, // 存在即可（隐藏/最小化不影响事件接听）
        None => {
            match create_main_window_at_setup(app) {
                Ok(()) => {
                    log::info!(
                        target: "loy::assistant",
                        "[ball] 主窗曾关闭 → 已重建（点球自举 L-8）；前端挂载中，本轮不广播"
                    );
                    false
                }
                Err(e) => {
                    log::warn!(target: "loy::assistant", "[ball] 主窗重建失败: {e}");
                    false
                }
            }
        }
    }
}

/// 打开（必要时重建）主窗并前置（ADR-118）：托盘「打开主窗口」/双击托盘/二次启动共用。
///
/// 返回 `true` = 主窗本就在（仅前置）；`false` = 曾关闭已按 setup 同参**重建**——前端重新
/// 挂载需 2~3 秒，调用方**不要**立即广播事件（发了也没人接）。
pub(crate) fn open_main_window_and_focus(app: &AppHandle) -> bool {
    let existed = ensure_main_window_alive(app);
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
    existed
}

// ── ADR-182 存储位置（用户可选数据落盘根目录） ──

/// 当前存储布局 + 分类占用 + 未完成/失败的迁移状态。
///
/// `async`：分类占用是同步目录遍历（profile 可达数万文件），sync 命令在主线程执行会卡 UI。
#[tauri::command]
async fn storage_info() -> String {
    crate::storage::info_json()
}

/// 段一迁移：复制 data/logs/manual 并逐文件校验，随后落迁移描述（**不切指针**）。
/// `target = None` ⇒ 迁回历史默认位置。
///
/// `async`（而非 sync）：段一可能复制上百 MB，sync 命令在主线程执行会卡死界面与
/// WebView2 消息泵（本仓多次实机事故同源）。
#[tauri::command]
async fn storage_migrate(target: Option<String>) -> Result<String, String> {
    crate::storage::migrate_now(target.as_deref())
}

/// 分类清理（仅可再生类别）：`temp` = 运行期截图/协议原始帧，`webcache` = WebView2 编译/网络缓存。
/// 账本、队伍、回放（IndexedDB）等真值数据不在可清理范围内。
///
/// `async`：删 Code Cache 可达数百 MB / 数万文件，不能占主线程。
#[tauri::command]
async fn storage_clear_category(category: String) -> Result<u64, String> {
    crate::storage::clear_category(&category)
}

/// F-42 根治·B（2026-10-16）：启动面包屑——每次启动向 `logs/boot.log` 追加一行。
///
/// 动机：tauri-plugin-log 注册在单实例插件**之后**（插件纪律：单实例必须最先
/// 注册），启动早期悬挂的进程因此零日志——2026-10-16 实证两形态启动残壳
/// （无 wpcap/无 WebView2）完全失明。面包屑独立于插件链与主日志（独立小文件，
/// 不与主日志争用句柄），覆盖 run 入口 → setup 各阶段；下次若再有早死进程，
/// boot.log 最后一行即停点。写入失败（权限/占用）静默忽略，绝不阻断启动。
/// 文件超 512KB 截断重写（纯诊断文件，不需历史）。
fn boot_note(msg: &str) {
    let Ok(local) = std::env::var("LOCALAPPDATA") else {
        return;
    };
    let dir = std::path::PathBuf::from(local)
        .join("com.loyshowdown.desktop")
        .join("logs");
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("boot.log");
    if path.metadata().map(|m| m.len() > 512 * 1024).unwrap_or(false) {
        let _ = std::fs::write(&path, b"");
    }
    let ts_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        use std::io::Write;
        let _ = writeln!(f, "[{ts_ms}] {msg}");
    }
}

/// N9 双开开关（9E-3）：`--multi-instance` 参数或 `LOY_MULTI_INSTANCE=1`。
///
/// ADR-449：抽成函数供 `run()`（决定是否注册 single-instance 插件）与 `setup`
/// （决定是否跳过启动孤儿清理）共用，禁止两处各自解析产生语义分叉。
fn multi_instance_requested() -> bool {
    std::env::args().any(|arg| arg == "--multi-instance")
        || std::env::var("LOY_MULTI_INSTANCE")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false)
}

/// ADR-449 D1：worker 进程入口判定（`main.rs` 最先调用，避免任何 Tauri/WebView2 初始化）。
pub fn is_capture_worker() -> bool {
    crate::capture_worker::is_worker_invocation()
}

/// ADR-449 D1：worker 主循环（不返回；只读写 pcap + 管道）。
pub fn run_capture_worker() -> ! {
    crate::capture_worker::run_worker()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // F-42 根治·B（2026-10-16）：启动面包屑——独立小文件 logs/boot.log，
    // 覆盖「日志插件尚未注册」的启动早期窗口（插件链纪律：单实例插件必须最先注册，
    // 日志插件在其后 ⇒ 启动早期悬挂的进程零日志、完全失明；2026-10-16 实证两形态
    // 残壳均无任何日志）。任何失败静默忽略，绝不影响启动。
    boot_note("run:entry");
    // ADR-182：存储布局必须在**任何 WebView 创建之前**定稿——段二迁移要复制 WebView2 profile
    // （运行中被独占锁），且三个窗口的 `data_directory` 都由它派生。失败不阻断启动：
    // 迁移失败 ⇒ 指针不动、旧数据完好（下次重试）；根不可达 ⇒ 只读降级 + 前端横幅。
    crate::storage::init_from_boot();
    // 闪退取证（2026-10-31）：必须在布局定稿之后——取证文件跟随存储根；幂等、失败静默。
    crate::crash_forensics::install(env!("CARGO_PKG_VERSION"));
    match crate::storage::layout().problem.clone() {
        Some(p) => boot_note(&format!("storage:problem={p}")),
        None => boot_note(&format!(
            "storage:root={}",
            crate::storage::layout().root.display()
        )),
    }
    // N9 双开开关（9E-3）：`--multi-instance` 参数或 LOY_MULTI_INSTANCE=1 时跳过
    // single-instance 插件注册，允许两实例并存（W56 双开对战全链路验收依赖）。
    let multi_instance = multi_instance_requested();
    let builder = tauri::Builder::default();
    let builder = if multi_instance {
        builder
    } else {
        builder
            // 单实例（7F-4/N6）：必须先于其他插件注册；二次启动时唤起既有主窗而非并存，
            // 根治 %APPDATA%\com.loyshowdown.desktop 下 gateway/teams.json 双实例 last-write-wins
            .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
                // ADR-118：主窗在 ⇒ 前置；**主窗曾被关（WebviewWindow 已 drop）⇒ 同参重建**
                // ——修「关窗（最小化到托盘或已退出主窗）后二次双击 exe 空转、看起来没反应」。
                let existed = open_main_window_and_focus(app);
                log::info!(
                    target: "loy::assistant",
                    "[single-instance] 二次启动 ⇒ 主窗{}",
                    if existed { "前置" } else { "曾关闭→已重建并前置" }
                );
            }))
    };
    let builder = builder
        // 助手落盘日志（2026-09-16 用户裁定）：悬浮助手「点球无首发面板 / 卡顿」类运行时问题
        // 此前只能靠 DevTools 观察、关窗即丢。目标 = Stdout（开发态可见）+ LogDir（关窗不丢），
        // Windows 落盘路径 {FOLDERID_LocalAppData}\com.loyshowdown.desktop\logs\。
        // 附带收益：xcap 内部 log::error!/info!（GDI / 窗口枚举失败）同源进档，截图异常可回溯。
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .targets([
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                    // ADR-182：日志跟随存储根——自定义时落 `<root>\logs`，否则仍是
                    // `%LOCALAPPDATA%\com.loyshowdown.desktop\logs`（行为不变）。
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Folder {
                        path: crate::storage::logs_dir(),
                        file_name: Some("assistant".to_string()),
                    }),
                ])
                // V50（2026-09-28 实机事故）：KeepOne 在 5MB 触顶时**丢弃旧日志**——整局协议/
                // 死讯/手动记录证据在局中被轮转吃掉（11:29 边界截断，诊断直接失明）。
                // F-47（2026-10-08 用户裁定）：20MB 单文件在多轮验收局下**中途轮转**（F-44 取证
                // 时 10 万行被切走），跨局对账断链 ⇒ 提到 100MB。
                // DBT-DATA-043（2026-12-26）：日志总量封顶——KeepSome(4) = 最多 4 个归档 + 1 个
                // 当前文件（约 500MB 上限），避免 KeepAll 无限增长；仍保留最近多局证据。
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(4))
                .max_file_size(100_000_000)
                .build(),
        )
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        // 应用内更新（2026-10-21）：签名校验的 updater 包下载/安装 + 安装后重启。
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // 悬浮助手全局热键（ADR-018）：仅 Rust 侧经命令注册/注销
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(AssistantConfig::default())
        // 浮窗关闭请求一律转隐藏（误 Alt+F4 不销毁，下次 show 复用，语义对齐浮窗常驻）
        .on_window_event(|window, event| {
            if window.label() == assistant_overlay::OVERLAY_LABEL {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                    // 与 overlay_hide 命令同义（都是 hide）⇒ 必须同样收口硬化：hide() 经 tao
                    // apply_diff 重写样式位（写回 WS_CAPTION），漏掉这一步即绕过唯一硬化收口点。
                    assistant_overlay::harden_frame_of_window(
                        assistant_overlay::OVERLAY_LABEL,
                        window,
                    );
                }
                // ADR-101 D1 尺寸仲裁：Resized ≠ 我方 set_size 基准 = 用户拖拽 →
                // 停用自动量高（裁决与广播均在 on_overlay_resized 内收口）。
                if let tauri::WindowEvent::Resized(size) = event {
                    assistant_overlay::on_overlay_resized(window, (size.width, size.height));
                }
                // 2026-10-22 白框根治批：tao 在一次 apply_diff（尺寸/DPI/主题变化都会触发）
                // 里会把 WS_CAPTION 写回并让 DWM 重算框架。显隐路径已在 show 前后收口，
                // 这三类事件补齐，避免"只在显隐时硬化"的窗口期。
                if matches!(
                    event,
                    tauri::WindowEvent::Resized(_)
                        | tauri::WindowEvent::ScaleFactorChanged { .. }
                        | tauri::WindowEvent::ThemeChanged(_)
                ) {
                    assistant_overlay::harden_frame_of_window(
                        assistant_overlay::OVERLAY_LABEL,
                        window,
                    );
                }
            }
            // 视觉对账调试窗（ADR-098）同语义：关闭转隐藏 + 收口硬化（无边框窗防「壳子」复现）
            if window.label() == vision_debug::VISION_DEBUG_LABEL {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                    assistant_overlay::harden_frame_of_window(
                        vision_debug::VISION_DEBUG_LABEL,
                        window,
                    );
                }
            }
            // 协议开发者视图（ADR-213）：同一无边框窗纪律——关闭转隐藏（热键可再次唤出）
            if window.label() == protocol_dev::PROTOCOL_DEV_LABEL {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                    assistant_overlay::harden_frame_of_window(
                        protocol_dev::PROTOCOL_DEV_LABEL,
                        window,
                    );
                }
            }
            // 主窗关闭行为（ADR-118 D6，Windows 专用；默认「最小化到托盘」）：
            // - `tray`（默认）：关窗只**隐藏**——进程/协议采集/全局热键继续（附带收益：依赖
            //   主窗 webview 存活的通道不再断链）；托盘图标是找回入口（双击/右键）。
            // - `exit`：关窗即 `app.exit(0)` ⇒ 走 RunEvent::Exit → stop_for_exit()，
            //   pcap 正常释放、不留采集僵尸。
            // 行为值由前端经 `set_assistant_close_behavior` 同步（localStorage+assistant.json
            // 为真相源；Rust 侧仅消费，缺省 tray 与 D6 拍板一致）。
            #[cfg(windows)]
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    let behavior = window
                        .app_handle()
                        .state::<assistant_overlay::AssistantConfig>()
                        .close_behavior();
                    api.prevent_close();
                    if behavior == "exit" {
                        log::info!(
                            target: "loy::assistant",
                            "[tray] 关闭主窗 ⇒ 退出应用（关闭行为设置：退出应用）"
                        );
                        // ADR-449 D2：退出守护在入口 arm（与托盘退出同口径）。
                        crate::exit_guard::arm("close_behavior");
                        crate::crash_forensics::mark_exit(Some(0), "close_behavior_exit");
                        window.app_handle().exit(0);
                    } else {
                        let _ = window.hide();
                        log::info!(
                            target: "loy::assistant",
                            "[tray] 关闭主窗 ⇒ 最小化到托盘（关闭行为设置：最小化到托盘）"
                        );
                        assistant_tray::maybe_show_tray_hint(window.app_handle());
                    }
                }
            }
        })
        .setup(|app| {
            boot_note("setup:entry");
            // 上次运行的死因结论（此时日志插件已注册，能进 assistant.log）：
            // 「被外部终止」= taskkill/构建脚本/断电，「崩溃」= panic.log 有本次窗口内记录。
            crate::crash_forensics::report_previous_run();
            // ADR-449 D3（2026-12-03）：启动孤儿清理——上一实例 pid 仍驻留（僵尸/残留）时，
            // 在**创建任何 WebView 之前**终止其 WebView2 子进程，释放共享 profile。
            // 这是「先关旧再开新仍白屏」的止血点；`--multi-instance` 下跳过（不误杀真双开）。
            let _ = crate::exit_guard::cleanup_previous_instance_webviews(multi_instance_requested());
            // ADR-256 修订（CORR-RELEASE-011 重启风暴）：数据包采用点前移到 boot 期——
            // 「已下载待重启」在 setup 内完成采用并清 pending，必须先于任何窗口/前端
            // 加载；否则前端启动即弹「立即重启」并在采用点运行前杀进程，形成死循环。
            match data_pack_updater::adopt_pending(app.handle()) {
                Some(db) => boot_note(&format!("setup:datapack=adopt({})", db.display())),
                None => boot_note("setup:datapack=skip"),
            }
            // 主窗随应用创建（7F-5：SPA fallback 拒绝钩子需 Builder 态挂载）
            create_main_window_at_setup(app.handle())?;
            boot_note("setup:main-window");
            // ADR-177 D4：记录模式（球窗自隐藏；局内识别由前端启动闸拦截）。
            let record_mode = assistant_mode::read_record_mode(app.handle());
            boot_note(if record_mode { "setup:mode=record" } else { "setup:mode=assist" });
            // ADR-437（2026-12-01）：画面识别总开关——默认开。纯协议模式下启动即闸死全部
            // 取帧路径（帧池/xcap 兜底/ROI/脉冲），Windows 11 的黄色采集边框不会出现。
            let vision_capture = assistant_mode::read_vision_capture_enabled(app.handle());
            frame_pool::set_vision_capture_enabled(vision_capture);
            boot_note(if vision_capture {
                "setup:vision=on"
            } else {
                "setup:vision=protocol-only"
            });
            // ADR-452 S2-b：真相变更事件句柄（快照从 3s 轮询切事件驱动；轮询保留兜底）。
            battle_truth_state::set_app_handle(app.handle().clone());
            // 悬浮助手浮窗随应用创建（主线程，规避命令线程建窗死锁），初始隐藏
assistant_overlay::create_overlay_at_setup(app.handle())
            .map_err(|e| Box::<dyn std::error::Error>::from(e))?;
            // ADR-449 D4：启动 15s 检查主窗/浮窗前端的就绪上报；未上报 ⇒ 留痕 + reload 一次。
            assistant_overlay::spawn_webview_readiness_audit(app.handle().clone());
// ADR-291 §十：启动即按持久化开关决定 PVE 野怪卡小窗是否创建（开关=生命周期唯一真相）。
            if crate::assistant_protocol_capture::load_wild_card_enabled() {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = crate::assistant_overlay::wildcard_window_show(handle).await {
                        log::warn!(target: "loy::assistant", "[overlay] 启动创建 PVE 野怪卡小窗失败: {e}");
                    }
                });
            }
                
            boot_note("setup:overlay");
            // ADR-323（2026-11-09）：视觉对账窗/协议开发者窗不再 setup 无条件预建，也不
            // 无条件注册 Ctrl+Shift+F12。两者由前端确认服务端 developerMode=true
            // （admin/maintainer）后调 `assistant_set_dev_allowed(true)`，再由 dev_gate
            // 经 run_on_main_thread 预建 + 注册热键。普通用户机器上不存在这两个窗口。
            // 悬浮球载体（W38 7A-7）+ 看门狗/前台检测后台线程（W38 7A-6）
            // 悬浮球：Win32 分层自绘（2026-09-21 起取代 WebView2 球窗——48px 挂件用 webview 会
            // 在透明区留下不透明白底/白闪，实机表现为用户报告的「球后面挂着一块没清干净的框」）。
            #[cfg(windows)]
            {
                assistant_ball::create_at_setup(app.handle())
                    .map_err(|e| Box::<dyn std::error::Error>::from(e))?;
                assistant_ball::start_state_listener(app.handle());
            }
            boot_note("setup:ball");
            assistant_overlay::start_overlay_watchdog(app.handle().clone());
            assistant_overlay::start_foreground_detector(app.handle().clone());
            // 版本门禁（9E-2）：启动后台拉取比对，违规弹原生强更模态（失败静默不阻断）
            run_startup_version_gate(app.handle().clone());
            // 线B2-4：协议真值采集进程级自动起采（ADR-043 §5.4 用户裁定「App 启动即自动
            // 起采」，句柄 = 进程级；失败落 degraded 状态 + 日志，不阻断启动），
            // 附带 D16② 客户端已在运行的兜底提示（仅 Rust 日志通道）
            #[cfg(windows)]
            assistant_protocol_capture::autostart_at_setup(app.handle().clone());
            boot_note("setup:capture-autostart");
            // ADR-118：系统托盘（打开主窗口 / 开机自启 / 退出应用）。失败留痕不阻断启动
            // （无托盘时应用其余能力不受影响；关闭行为仍按设置生效，只是缺找回入口）。
            #[cfg(windows)]
            if let Err(e) = assistant_tray::create_at_setup(app.handle()) {
                log::warn!(target: "loy::assistant", "[tray] 托盘创建失败（不阻断启动）: {e}");
            }
            boot_note("setup:done");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // ADR-256 P3：数据包热更（下载 / 待重启判定 / 立即重启）
            check_data_pack,
            pending_data_pack,
            restart_for_data_pack,
            // ADR-487 / DBT-AI-003 ①：数据包先验包文本 → WebView wasm（主窗/Worker 同源）
            data_pack_updater::read_prior_bundle,
            calculate_damage,
            calculate_pet_stats,
            get_type_effectiveness,
            element_type_label,
            save_teams,
            load_teams,
            theme_read_file,
            theme_write_file,
            delete_team,
            save_gateway_config,
            load_gateway_config,
            save_assistant_own_identity,
            load_assistant_own_identity,
            assistant_badge_probe,
            storage_info,
            storage_migrate,
            storage_clear_category,
            assistant_get_record_mode,
            assistant_set_record_mode,
            assistant_get_auto_start_mode,
            assistant_set_auto_start_mode,
            // ADR-437：画面识别总开关（纯协议模式；关闭即释放 WGC 采集会话）
            assistant_get_vision_capture,
            assistant_set_vision_capture,
            // ADR-223 D1 二次修订：面板形态下沉 Rust 单源（三个 WebView2 profile 各自
            // localStorage 会分叉 ⇒ 设置页与浮窗/技能池窗档位不一致、重启回旧档）
            assistant_mode::assistant_panel_form_get,
            assistant_mode::assistant_panel_form_set,
            // ADR-436 D3：浮窗字号百分比（80%~150%）同文件单源持久化 + 跨窗广播
            assistant_mode::assistant_overlay_font_scale_get,
            assistant_mode::assistant_overlay_font_scale_set,
            // #75：AI 军师档位（三档）同文件单源持久化 + 跨窗广播（主窗 / 浮窗不共享 localStorage）
            assistant_mode::assistant_advisor_mode_get,
            assistant_mode::assistant_advisor_mode_set,
            // ADR-323：开发者模式（账号门禁）——由前端 dev 闸在账号态变化时同步调用。
            dev_gate::assistant_set_dev_allowed,
            // ADR-438 D2：付费模型闸口（单点；当前恒 Free）。
            feature_gate::feature_gate_get,
            check_app_update,
            open_release_download,
            save_truth,
            save_regions,
            save_regions_override,
            load_regions_override,
            read_seed_cache,
            save_seed_cache,
            load_region_config,
            default_assets_config_dir,
            // ADR-469b / issue #149：随包价值网 ONNX 字节（白名单三步；返回原始 ArrayBuffer）
            bundled_model_bytes::read_bundled_model_bytes,
            // ADR-472 D3：验证探针队列（drain 非破坏 + ack 删除；TS 面板层事实记入）
            verify_probe_queue::verify_probe_drain,
            verify_probe_queue::verify_probe_ack,
            verify_probe_queue::verify_probe_record,
            sync_regions_to_all,
            capture_window,
            capture_window_regions,
            assistant_target_window_size,
            assistant_log_tail,
            capture_screen,
            read_image_as_data_url,
            collect_training_roi_files,
            list_window_captures,
            reveal_in_explorer,
            ocr_region,
            save_scan_image,
            ocr_full_image,
            sample_region_color,
            // 热点采集模式批 1（ADR-355）：热点开关 + 环境探测（UI 与采集接线归批 2）
            #[cfg(windows)]
            assistant_hotspot::phone_hotspot,
            #[cfg(windows)]
            assistant_hotspot::phone_hotspot_env,
            #[cfg(windows)]
            vision_pulse::assistant_banner_pulse,
            #[cfg(windows)]
            vision_pulse::vision_watch_start,
            #[cfg(windows)]
            vision_pulse::vision_watch_stop,
            #[cfg(windows)]
            selection_button::sample_button_states,
            load_head_phash_index,
            // 识别引擎（battle-ai 掩码管线）：桌面头像匹配唯一实现（V42o 整体切换）
            assistant_recognition::recognition_engine_status,
            assistant_recognition::recognition_engine_reload,
            assistant_recognition::recognize_lineup_v2,
            assistant_suggest_lead::suggest_lead,
            assistant_advisor_context::assistant_advisor_context_pregame,
            assistant_advisor_context::assistant_log_preference,
            assistant_advisor_context::resolve_form_identity,
            // ADR-460 D6：偏好对 append-only 落盘（数据根 preference_pairs.jsonl）
            assistant_preference_pairs::append_preference_pair,
            // 2026-12-23 命中素材批：敌方预测/实际动作 append-only 落盘
            assistant_prediction_rows::append_enemy_prediction_row,
            adb_devices,
            adb_push_regions,
            adb_pull_recog_verify,
            assistant_overlay::overlay_show,
            assistant_overlay::overlay_hide,
            assistant_overlay::overlay_hide_force,
            assistant_overlay::assistant_get_overlay_pinned,
            assistant_overlay::assistant_set_overlay_pinned,
            assistant_protocol_capture::assistant_get_wild_card_enabled,
            assistant_protocol_capture::wild_card_state_json,
            assistant_protocol_capture::assistant_set_wild_card_enabled,
            // ADR-291 §十二：PVE 卡高度随内容（「上一只」折叠后缩窗，才算真的省屏）
            assistant_overlay::wildcard_resize_height,
            assistant_overlay::overlay_set_wild_card_active,
            assistant_overlay::overlay_set_click_through,
            // ADR-223 HUD：区域命中（光标落在卡片矩形内才接管点击，其余穿透给游戏）
            assistant_overlay::overlay_set_hit_rects,
            // ADR-223 HUD：按住交互键（默认 Alt，可配置）+ 占用探测
            assistant_overlay::overlay_set_interact_modifier,
            assistant_overlay::overlay_probe_modifier,
            assistant_overlay::debug_hud_preview_enabled,
            assistant_overlay::debug_hud_preview_variant,
            assistant_overlay::overlay_follow_target,
            assistant_overlay::hud_window_show,
            assistant_overlay::hud_window_hide,
            // ADR-223 D1 三次修订：原生分层 HUD（不依赖透明 WebView2）
            assistant_overlay::hud_native_push,
            assistant_overlay::hud_native_show,
            assistant_overlay::hud_native_available,
            assistant_overlay::overlay_resize_height,
            assistant_overlay::overlay_resume_auto_size,
            assistant_overlay::overlay_set_width,
            assistant_overlay::overlay_set_size,
            assistant_overlay::overlay_request_focus,
            assistant_overlay::set_assistant_target_process,
            assistant_overlay::set_assistant_hotkey,
            assistant_overlay::overlay_show_lineup_panel,
            assistant_overlay::overlay_hide_lineup_panel,
            assistant_overlay::overlay_show_who_first_panel,
            assistant_overlay::overlay_hide_who_first_panel,
            assistant_overlay::overlay_heartbeat,
            assistant_overlay::overlay_push_battle_state,
            assistant_overlay::overlay_auto_loop,
            assistant_overlay::overlay_refresh_skills,
            assistant_overlay::overlay_auto_state,
            // ADR-265 D1：浮窗投递统计（只读诊断面）
            assistant_overlay::overlay_delivery_stats,
            assistant_overlay::overlay_reopen_battle,
            // ADR-098：视觉对账调试浮窗（独立窗 + 识别流落盘/尾缓存）
            vision_debug::vision_debug_show,
            vision_debug::vision_debug_hide,
            vision_debug::vision_debug_visible,
            vision_debug::assistant_log_vision_trace,
            vision_debug::vision_debug_tail,
            // ADR-213：协议开发者视图（全局热键 Ctrl+Shift+F12 + 逐帧解码流窗）
            protocol_dev::protocol_dev_show,
            protocol_dev::protocol_dev_hide,
            protocol_dev::protocol_dev_toggle,
            protocol_dev::protocol_dev_visible,
            protocol_dev::protocol_dev_tail,
            protocol_dev::protocol_dev_frame_detail,
            protocol_dev::protocol_dev_export_frame,
            protocol_dev::protocol_dev_clear,
            assistant_protocol_capture::assistant_opponent_profile,
            assistant_protocol_capture::assistant_timing_summary,
            // 协议真值读面（原 manual_log_*；ADR-144 手动记录窗退役后由浮窗/主窗协议链消费，含悬停防御读面）
            assistant_protocol_capture::assistant_protocol_roster,
            assistant_protocol_capture::assistant_protocol_seed,
            // 2026-10-21：本局纪元（0x3bc 自增）——前端事件漏接自愈的复位锚
            assistant_protocol_capture::assistant_protocol_battle_epoch,
            assistant_protocol_capture::assistant_protocol_skills,
            assistant_protocol_capture::assistant_protocol_resonance,
            assistant_protocol_capture::assistant_protocol_magic_usage,
            assistant_protocol_capture::assistant_protocol_resonance_ops,
            assistant_protocol_capture::assistant_protocol_perform_events,
            assistant_protocol_capture::assistant_protocol_perform_events_drain,
            // ★ ADR-423 D1/D2：实际伤害账（et=4 施放级聚合）+ 能力矩阵（模式×功能可用性）
            assistant_protocol_capture::assistant_protocol_damage_ledger,
            assistant_protocol_capture::assistant_protocol_capability,
            // ADR-198：协议 buff 状态账（buff/印记/特性真值；协议优先于引擎）
            assistant_protocol_capture::assistant_protocol_buffs,
            assistant_protocol_capture::assistant_protocol_battle_action,
            // 批 1（ADR-353）：实时决策采样（指令环 drain + 样本 JSONL 落盘）
            assistant_protocol_capture::assistant_protocol_decision_commands_drain,
            assistant_protocol_capture::decision_sample_append,
            // B 轨 B0（ADR-530）：LLM 臂决策 trace 侧车（decision_trace_overlay/v1）异步落盘
            assistant_protocol_capture::decision_trace_append,
            // 2026-12-25 产品化数据回流：决策数据自动上传扫描/游标推进
            assistant_protocol_capture::decision_trace_upload_scan,
            assistant_protocol_capture::decision_trace_upload_ack,
            assistant_protocol_capture::assistant_protocol_battle_creatures,
            // ADR-295：精灵盒子（账号级全量收藏 + 盒子布局 + 玩家档案）
            assistant_protocol_capture::assistant_protocol_pet_box,
            // ADR-333 D1：我方昵称协议源（结算回填「我方队伍」→ 真实昵称）
            assistant_protocol_capture::assistant_own_profile,
            assistant_protocol_capture::assistant_pet_box_reset,
            assistant_protocol_capture::assistant_pet_box_save,
            assistant_protocol_capture::assistant_pet_box_load,
            battle_truth_state::assistant_battle_truth_snapshot,
            // ADR-333 P2b：本局逐回合回放事实（结算时前端上传 `/battle-replay-facts`）。
            battle_truth_state::assistant_replay_facts,
            panel_truth_state::assistant_panel_snapshot,
            battle_truth_state::assistant_battle_truth_vision_evidence,
            // ADR-452 S1（L1-020）：通用视觉冲突上报——只留痕，不写任何字段。
            battle_truth_state::assistant_battle_truth_vision_conflict,
            // ADR-452 S3：使用率先验上报——只填空，不覆盖观测面。
            battle_truth_state::assistant_battle_truth_skill_prior,
            // ADR-233：逐槽随机位/属性元数据（0x1316 `PetData.pet_type`）
            assistant_protocol_capture::assistant_protocol_battle_init_slots,
            assistant_protocol_capture::assistant_protocol_turn_hint,
            // ADR-213：协议开发者视图的「解析状态」面（全缓存 + 采集状态 + 账本快照）
            assistant_protocol_capture::assistant_protocol_dev_caches,
            // F-76a/b（2026-10-11）：人工修正持久化（名/归属落盘）+ 结算边界游戏缓存清空
            assistant_protocol_capture::manual_corrections_get,
            assistant_protocol_capture::manual_correction_set_skill_name,
            assistant_protocol_capture::manual_correction_set_attribution,
            // ADR-210（2026-10-28）：未收录技能的横幅证据留存（候选素材，非生效名）
            assistant_protocol_capture::manual_correction_note_observation,
            // battle_ledger/v1（2026-10-18）：当前账本状态 + 导出本局原始/事件数据
            assistant_protocol_capture::battle_ledger_info,
            assistant_protocol_capture::battle_ledger_export,
            // 2026-10-20 Beta：账本 zip 直传（默认不含 raw；NDJSON+manifest+vision）
            assistant_protocol_capture::battle_ledger_upload,
            // ADR-365：一键日志包（日志窗口 + 构建身份 + 最近账本 + 🐞 快照 → /log-uploads）
            log_bundle::assistant_logs_upload,
            // battle_ledger 视觉证据 sidecar：结算自动截屏 / 已有截图挂载
            assistant_protocol_capture::battle_ledger_capture_vision,
            assistant_protocol_capture::battle_ledger_attach_vision,
            assistant_protocol_capture::battle_ledger_vision_audit,
            // CORR-RECOG-021：观测定案（自动挖掘源写别名表；写侧闸见命令注释）
            assistant_protocol_capture::skill_alias_observe,
            assistant_protocol_capture::assistant_capture_flush_game_caches,
            // ADR-218 B5：取走上一局 RTR 快照（结算收尾上传 POST /battle-truth）。
            assistant_protocol_capture::assistant_protocol_battle_truth_take,
            assistant_ball::assistant_ball_visible,
            assistant_overlay::overlay_show_ball,
            assistant_overlay::assistant_diag_log,
            assistant_overlay::assistant_webview_ready,
            assistant_overlay::assistant_arm_exit_guard,
            assistant_overlay::assistant_report_issue,
            // 线B2-4：协议真值采集三命令（所属模块整体 cfg(windows)，条目须同步门禁）
            #[cfg(windows)]
            assistant_protocol_capture::assistant_protocol_capture_start,
            #[cfg(windows)]
            assistant_protocol_capture::assistant_protocol_capture_stop,
            #[cfg(windows)]
            assistant_protocol_capture::assistant_protocol_capture_status,
            // FB-56/57（2026-11-03）：轻量采集健康度（面板通道死诚实降级判定）
            #[cfg(windows)]
            assistant_protocol_capture::assistant_protocol_capture_stats,
            assistant_protocol_capture::assistant_capture_scene,
            // 2026-10-20 入口预检：Npcap/管理员/网卡/密钥/登录顺序 + 网卡探测/切换/提权重启
            #[cfg(windows)]
            assistant_protocol_capture::assistant_protocol_preflight,
            #[cfg(windows)]
            assistant_protocol_capture::assistant_protocol_set_iface,
            // 热点采集模式批 2（ADR-355）：采集来源模式读写（互斥单源，D2）
            #[cfg(windows)]
            assistant_protocol_capture::assistant_protocol_get_capture_mode,
            #[cfg(windows)]
            assistant_protocol_capture::assistant_protocol_set_capture_mode,
            #[cfg(windows)]
            assistant_protocol_capture::assistant_protocol_probe_ifaces,
            #[cfg(windows)]
            assistant_protocol_capture::assistant_relaunch_as_admin,
            // 2026-10-16：一键安装随包 Npcap 安装器（降级提示条「立即安装」入口）
            #[cfg(windows)]
            assistant_protocol_capture::assistant_install_npcap,
            // 2026-10-28：一键自动修复数据组件（退应用 -> 静默装 -> 自动重开；解决应用占用 DLL 装不上）
            #[cfg(windows)]
            assistant_protocol_capture::assistant_repair_npcap,
            // 2026-10-16 A 方案：启动期主动探测 Npcap（提示条不等降级、打开即提示）
            #[cfg(windows)]
            assistant_protocol_capture::assistant_npcap_installed,
            // 批 11：输入注入两命令（所属模块整体 cfg(windows)，条目须同步门禁）
            #[cfg(windows)]
            assistant_input::assistant_click_client,
            #[cfg(windows)]
            assistant_input::assistant_send_escape,
            // ADR-086 B1：长按与滚轮注入（首发随机精灵弹窗基元，门禁同步批 11 惯例）
            #[cfg(windows)]
            assistant_input::assistant_press_client,
            #[cfg(windows)]
            assistant_input::assistant_scroll_client,
            // ADR-118：关闭窗口行为（前端同步；tray/exit 两值，缺省 tray）+ 托盘侧开机自启读写
            assistant_overlay::set_assistant_close_behavior,
            #[cfg(windows)]
            assistant_tray::assistant_get_autostart,
            #[cfg(windows)]
            assistant_tray::assistant_set_autostart,
        ]);
    // F-42 根治·B：builder 插件链就绪面包屑（此后 setup 前若有悬挂，boot.log 可见停点）。
    boot_note("builder:ready");
    builder
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_app_handle, event| match event {
            // 2026-10-31 闪退取证：退出事件一律留痕（含 app.exit(0)/updater 重启/最后一窗关闭）。
            // 走到这里的退出 = 正常退出；没走到就消失的，下次启动会被判为「崩溃 / 被外部终止」。
            tauri::RunEvent::ExitRequested { code, .. } => {
                crate::exit_trace::trace_kv(
                    "run.exit_requested",
                    &[("code", format!("{code:?}"))],
                );
                crate::crash_forensics::mark_exit(code, "exit_requested");
            }
            tauri::RunEvent::Exit => {
                crate::exit_trace::trace("run.exit", "");
                crate::crash_forensics::mark_exit(None, "exit");
                // 线B2-4：进程退出停采释放句柄（ADR-043 §5.4「关闭应用即 pcap_close，
                // 不常驻、不留后台进程」）
                #[cfg(windows)]
                {
                    crate::exit_trace::trace_webview_children("exit.webview_before_stop");
                    crate::exit_trace::trace("stop_for_exit.begin", "");
                    assistant_protocol_capture::stop_for_exit();
                    crate::exit_trace::trace("stop_for_exit.end", "");
                }
                // ADR-438 附带修复（2026-12-01 僵尸实证）：退出流程走完之后，WebView2 子进程 /
                // Npcap 驱动 / tokio runtime 的析构仍可能卡住主线程，进程停在 terminating 状态
                // （run_history 有 exit 记录、Get-Process 仍在、StartTime 不变，Stop-Process
                // 报成功但杀不掉）。这类僵尸占着共享 WebView2 profile，会让下一个实例
                // **主窗白屏**（2026-12-01 实机：5 个 11-20~11-28 残留 + 新车主窗无前端启动日志）。
                //
                // ADR-449（2026-12-03）判定：本兜底**位置无效**——实测 4 个月 `exit_forced`
                // 出现 0 次、WARN 0 次。原因：兜底注册在 Exit 尾部，主线程随即进入
                // ExitProcess，兜底线程被一并终止；且即使执行，`exit()` 同样卡在
                // Npcap 内核线程上。真正的退出守护已前移到退出入口
                // （assistant_tray / close_behavior → `exit_guard::arm`），本段保留仅作防御。 
                std::thread::spawn(|| {
                    std::thread::sleep(std::time::Duration::from_secs(8));
                    crate::exit_trace::trace("exit.legacy_guard_fired", "");
                    log::warn!(
                        target: "loy::assistant",
                        "[exit] 8s 内未完成退出 ⇒ 强制终止进程（防僵尸占 WebView2 profile 导致下次白屏）"
                    );
                    crate::crash_forensics::mark_exit(None, "exit_forced");
                    std::process::exit(0);
                });
            }
            _ => {}
        });
}

// ─────────────────────────────────────────────────────────────────────────────
// 一次性全链路实测探针（临时，验证后删除，不入库）
// 链路：capture_window（活体游戏窗口）→ 逐区域 ocr_region（原生 Windows.Media.Ocr）
// 产出 JSON 供 TS 半链（sceneDetector / battleBannerParser）复用真实 OCR 文本。
// ─────────────────────────────────────────────────────────────────────────────
#[cfg(all(test, windows))]
mod e2e_probe {
    use serde_json::json;

    /// 对齐前端 `recognitionPreview.ts#clampInt` + `regionAbsRect` 的选档语义。
    fn clamp_int(v: i32, lo: i32, hi: i32) -> i32 {
        v.max(lo).min(hi.max(lo))
    }

    /// 客户区几何对照（临时探针）：返回 `(client, win)` 两条字符串。
    ///
    /// - `client` = `GetClientRect`（客户区**相对尺寸**）+ `ClientToScreen(hwnd, (0,0))`
    ///   （客户区左上角**绝对屏幕坐标**）→ `WxH+X+Y`，即 UE 实际渲染区。
    /// - `win` = `GetWindowRect`（含边框 + 标题栏的外框，物理像素，不含 DWM 阴影）。
    ///
    /// 目的（2026-09-16，用户裁定「只补探针，实测后再定」）：标定档
    /// `regions_pc_1_60(1920x1200).json` 的 ratio 基准取自标定图的
    /// `naturalWidth/naturalHeight`，而标定页直接用 `capture_window` 的
    /// `cap.width/height` 作 natW/natH；运行期采集基准同为 `capture_image()` 像素。
    /// 因此「ROI 换算基准」是否等于标定基准，取决于 `capture_image()` 到底等于
    /// `rect`（DWM 扩展边框）/ `win`（GetWindowRect 外框）/ `client`（客户区）中的哪一个。
    /// 三对照落地后即可据实测判定，无需改正式采集实现。
    fn client_geom(id: u32) -> (String, String) {
        use windows::Win32::Foundation::{HWND, POINT, RECT};
        use windows::Win32::Graphics::Gdi::ClientToScreen;
        use windows::Win32::UI::WindowsAndMessaging::{GetClientRect, GetWindowRect};

        // xcap `ImplWindow::id()` = `self.hwnd.0 as u32`，此处逆变换还原句柄。
        let hwnd = HWND(id as usize as *mut core::ffi::c_void);

        let mut client = RECT::default();
        let mut origin = POINT::default();
        let client_ok = unsafe { GetClientRect(hwnd, &mut client) }.is_ok()
            && unsafe { ClientToScreen(hwnd, &mut origin) }.as_bool();
        let client = if client_ok {
            format!(
                "client={}x{}+{}+{}",
                client.right - client.left,
                client.bottom - client.top,
                origin.x,
                origin.y
            )
        } else {
            "client=<err>".to_string()
        };

        let mut outer = RECT::default();
        let win = if unsafe { GetWindowRect(hwnd, &mut outer) }.is_ok() {
            format!(
                "{}x{}+{}+{}",
                outer.right - outer.left,
                outer.bottom - outer.top,
                outer.left,
                outer.top
            )
        } else {
            "<err>".to_string()
        };

        (client, win)
    }

    #[test]
    fn capture_and_ocr_all_regions() {
        let summary = run().expect("e2e 实测失败");
        println!("{summary}");
    }

    /// 回归（2026-09-16 引擎替换后）：对**已存实拍帧**复跑全区域 OCR，验证
    /// ort + PP-OCRv5 rec 是否解锁了技能名等 ROI（换引擎前 `Windows.Media.Ocr` 全 0 命中）。
    ///
    /// 取 `%TEMP%\loy_showdown_window_captures\` 下最新的 `window_*.png`（1920x1200 客户区帧）；
    /// 只读磁盘、不采集、不等前台 ⇒ 非交互，可随时复跑作回归基线（对照实跑用
    /// `capture_and_ocr_all_regions`，需人工把游戏切到前台）。
    #[test]
    fn probe_native_ocr_on_saved_frame() {
        let frame = iso_frame_path();

        let img = xcap::image::open(&frame).expect("打开实拍帧失败");
        let (w, h) = (img.width() as i32, img.height() as i32);
        println!("=== 存帧回归：{} {}x{} ===", frame.display(), w, h);
        println!(
            "{}",
            ocr_all_regions(&frame.to_string_lossy(), w, h).expect("存帧回归失败")
        );
    }

    /// 列出 capture 目录下全部实拍帧（文件名含毫秒时间戳，字典序即时间序）。
    fn captured_frames() -> Vec<std::path::PathBuf> {
        let dir = crate::storage::temp_dir().join("loy_showdown_window_captures");
        let mut frames: Vec<std::path::PathBuf> = std::fs::read_dir(&dir)
            .unwrap_or_else(|e| panic!("列出 {} 失败: {e}", dir.display()))
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .map(|n| n.starts_with("window_") && n.ends_with(".png"))
                    .unwrap_or(false)
            })
            .collect();
        frames.sort();
        frames
    }

    /// 取待测实拍帧：`LOY_OCR_ISO_FRAME` 指定优先，否则取 capture 目录下最新一帧。
    fn iso_frame_path() -> std::path::PathBuf {
        if let Ok(p) = std::env::var("LOY_OCR_ISO_FRAME") {
            if !p.is_empty() {
                return std::path::PathBuf::from(p);
            }
        }
        captured_frames()
            .pop()
            .expect("capture 目录下没有 window_*.png 实拍帧")
    }

    /// 场景判定判据 ROI 的「空区域 vs 有字」区分度探针（2026-09-16）。
    ///
    /// 背景：rec-only 引擎在**空 ROI** 上会产出纯符号幻觉（`·..........` / `EE` / `.`），
    /// 而 `sceneDetector` 的判据只判「文本非空」⇒ 会把非战斗帧误判为 battle。
    /// 实测噪声 confidence 最高 76~81、真命中最低 61 ⇒ 单靠置信度阈值不可分。
    ///
    /// 本探针打印**生产判据本身**（`native_ocr::roi_ink_stats` 的 stddev 与强反差像素
    /// 占比）与 OCR 结果并列，遍历 capture 目录下**全部实拍帧**（非只最新一帧）以覆盖
    /// 各种场景态：空态 ROI 的指标应显著低于含字 ROI，二者的空隙即空区域预检阈值。
    ///
    /// 目标 ROI = 3 个判据 region + 2 个已知真命中控制组（ally_pet_name / player_id）。
    #[test]
    fn probe_scene_region_contrast() {
        use xcap::image::imageops;

        /// (region id, 期望内容语义) —— 控制组用于给出「有字」的指标下界参考。
        const TARGETS: [(&str, &str); 5] = [
            ("skill_1_name", "判据:4技能栏"),
            ("battle7_skill_1_name", "判据:7技能栏"),
            ("battle7_skill_5_name", "判据:7技能分流"),
            ("ally_pet_name", "控制:真命中"),
            ("player_id", "控制:真命中"),
        ];

        let frames = captured_frames();
        let manifest = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let repo = manifest
            .parent()
            .and_then(|p| p.parent())
            .expect("无法定位仓库根目录")
            .to_path_buf();
        super::native_ocr::set_model_path(
            repo.join(super::native_ocr::MODEL_REL_PATH.replace('/', std::path::MAIN_SEPARATOR_STR)),
        );
        let cfg_path = repo.join("assets/config/regions_pc_1_60(1920x1200).json");
        let doc: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&cfg_path).expect("读标定档失败"))
                .expect("解析标定档失败");
        let regions = doc.get("regions").and_then(|v| v.as_object()).expect("缺 regions");

        println!("=== 判据 ROI 区分度（{} 帧） ===", frames.len());
        for frame in &frames {
            let img = xcap::image::open(frame).expect("打开实拍帧失败").to_rgb8();
            let (iw, ih) = (img.width() as i32, img.height() as i32);
            println!(
                "--- {} {iw}x{ih} ---",
                frame.file_name().and_then(|n| n.to_str()).unwrap_or("?")
            );

            for (id, note) in TARGETS {
                let r = match regions.get(id) {
                    Some(r) => r,
                    None => {
                        println!("[SKIP] {id:22} 标定档无此区域（{note}）");
                        continue;
                    }
                };
                let f = |k: &str| r.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
                let (tr, lr, wr, hr) = (
                    f("top_ratio"),
                    f("left_ratio"),
                    f("width_ratio"),
                    f("height_ratio"),
                );
                if wr <= 0.0 || hr <= 0.0 {
                    println!("[SKIP] {id:22} 零面积占位（{note}）");
                    continue;
                }
                let sx = clamp_int((lr * iw as f64).round() as i32, 0, iw - 1);
                let sy = clamp_int((tr * ih as f64).round() as i32, 0, ih - 1);
                let sw = clamp_int((wr * iw as f64).round() as i32, 1, iw - sx);
                let sh = clamp_int((hr * ih as f64).round() as i32, 1, ih - sy);

                let crop = imageops::crop_imm(&img, sx as u32, sy as u32, sw as u32, sh as u32)
                    .to_image();
                // 生产判据本身（与 native_ocr 空区域预检同一实现）。
                let (mean, stddev, ink) = super::native_ocr::roi_ink_stats(&crop);
                // p5/p95 分位灰度差：比极差稳健（单个亮点不抬高），仅作辅助观察。
                let gray = xcap::image::DynamicImage::ImageRgb8(crop).to_luma8();
                let mut hist = [0u32; 256];
                let n = (gray.width() * gray.height()) as u32;
                for p in gray.pixels() {
                    hist[p[0] as usize] += 1;
                }
                let cut = (n / 20).max(1);
                let (mut p5, mut p95) = (0u8, 255u8);
                let mut acc = 0u32;
                for (v, &c) in hist.iter().enumerate() {
                    acc += c;
                    if acc >= cut {
                        p5 = v as u8;
                        break;
                    }
                }
                acc = 0;
                for (v, &c) in hist.iter().enumerate().rev() {
                    acc += c;
                    if acc >= cut {
                        p95 = v as u8;
                        break;
                    }
                }

                let ocr =
                    super::native_ocr::ocr_region_native(&frame.to_string_lossy(), sx, sy, sw, sh)
                        .unwrap_or_else(|e| format!("{{\"err\":\"{e}\"}}"));
                println!(
                    "[ROI] {id:22} {note} {sw}x{sh} mean={mean:6.1} stddev={stddev:6.2} ink={:5.2}% p5={p5:3} p95={p95:3} range={:3} | {ocr}",
                    ink * 100.0,
                    p95 as i32 - p5 as i32
                );
            }
        }
    }

    /// 空区域预检「命中明细」探针（2026-09-16）。
    ///
    /// 列出一帧内所有被预检判空（= 线上会跳过 rec）的 ROI，用于复核预检吃掉的确实是
    /// 低信息量 ROI（头像 / 空槽 / 纯底），而非真文本区域。判据与生产同源
    /// （`native_ocr::roi_ink_stats` + 同阈值），被列出者即线上跳过推理的区域。
    #[test]
    fn probe_blank_gate_trace() {
        use xcap::image::imageops;

        // 与 native_ocr 空区域预检同阈值（生产常量为模块私有，此处按同值核对）。
        const STDDEV_MIN: f64 = 16.0;
        const INK_MIN: f64 = 2.5;

        let frame = iso_frame_path();
        let img = xcap::image::open(&frame).expect("打开实拍帧失败").to_rgb8();
        let (iw, ih) = (img.width() as i32, img.height() as i32);
        println!("=== 空区域预检命中明细：{} {iw}x{ih} ===", frame.display());

        let manifest = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let repo = manifest
            .parent()
            .and_then(|p| p.parent())
            .expect("无法定位仓库根目录");
        let cfg_path = repo.join("assets/config/regions_pc_1_60(1920x1200).json");
        let doc: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&cfg_path).expect("读标定档失败"))
                .expect("解析标定档失败");
        let regions = doc.get("regions").and_then(|v| v.as_object()).expect("缺 regions");

        let mut ids: Vec<&str> = regions.keys().map(|s| s.as_str()).collect();
        ids.sort_unstable();
        let (mut gated, mut kept) = (0, 0);
        for id in ids {
            let r = regions.get(id).expect("region 必存在");
            let f = |k: &str| r.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
            let (tr, lr, wr, hr) = (
                f("top_ratio"),
                f("left_ratio"),
                f("width_ratio"),
                f("height_ratio"),
            );
            if wr <= 0.0 || hr <= 0.0 {
                continue;
            }
            let sx = clamp_int((lr * iw as f64).round() as i32, 0, iw - 1);
            let sy = clamp_int((tr * ih as f64).round() as i32, 0, ih - 1);
            let sw = clamp_int((wr * iw as f64).round() as i32, 1, iw - sx);
            let sh = clamp_int((hr * ih as f64).round() as i32, 1, ih - sy);
            let crop = imageops::crop_imm(&img, sx as u32, sy as u32, sw as u32, sh as u32)
                .to_image();
            let (_, stddev, ink) = super::native_ocr::roi_ink_stats(&crop);
            if stddev < STDDEV_MIN && ink * 100.0 < INK_MIN {
                gated += 1;
                println!(
                    "[GATED] {id:24} x{sx} y{sy} {sw}x{sh} stddev={stddev:6.2} ink={:5.2}%",
                    ink * 100.0
                );
            } else {
                kept += 1;
            }
        }
        println!("gated={gated} kept={kept}");
    }

    /// 场景判定端到端回放的**第一段**：对 capture 目录下全部实拍帧跑全区域 OCR，
    /// 并逐帧导出「ROI 矩形 → `ocr_region` 原始返回值」映射
    /// （`%TEMP%\loy_scene_replay\<帧名>.json`）。
    ///
    /// **第二段**在 Node 侧跑**真实** `sceneDetector.detectScene`（只 stub 掉 Tauri
    /// `ocr_region` 这一个外部依赖；区域换算 `regionAbsRect`、文本解析 `parseOcrText`、
    /// 判定链全走源码），用于确认四场景分流在实拍帧上的真实结果。
    /// 矩形键 `x,y,w,h` 即 `regionAbsRect`（TS）算出的裁切矩形，与 Rust `clamp_int` 逐式一致。
    #[test]
    fn dump_frames_for_scene_replay() {
        let frames = captured_frames();
        let out_dir = std::env::temp_dir().join("loy_scene_replay");
        std::fs::create_dir_all(&out_dir).expect("创建回放目录失败");
        let dump_tmp = std::env::temp_dir().join("loy_e2e_probe_dump.json");

        for frame in &frames {
            let img = xcap::image::open(frame).expect("打开实拍帧失败");
            let (w, h) = (img.width() as i32, img.height() as i32);
            drop(img);
            ocr_all_regions(&frame.to_string_lossy(), w, h).expect("全区域 OCR 失败");
            let dump: serde_json::Value = serde_json::from_str(
                &std::fs::read_to_string(&dump_tmp).expect("读全区域 dump 失败"),
            )
            .expect("解析全区域 dump 失败");

            let mut map = serde_json::Map::new();
            for it in dump
                .get("regions")
                .and_then(|v| v.as_array())
                .into_iter()
                .flatten()
            {
                // 零面积占位（无 rect）与 OCR 失败（ocr_raw=null）都跳过：前端对两者
                // 同样视作「无信号」返回 null（stub 缺键回落空串 → parseOcrText → null）。
                let (Some(rect), Some(raw)) =
                    (it.get("rect"), it.get("ocr_raw").and_then(|v| v.as_str()))
                else {
                    continue;
                };
                let g = |k: &str| rect.get(k).and_then(|v| v.as_i64()).unwrap_or(0);
                let key = format!("{},{},{},{}", g("x"), g("y"), g("width"), g("height"));
                map.insert(key, serde_json::Value::String(raw.to_string()));
            }

            let count = map.len();
            let stem = frame.file_stem().and_then(|s| s.to_str()).unwrap_or("frame");
            let out = json!({
                "frame": frame.to_string_lossy(),
                "width": w,
                "height": h,
                "region_count": count,
                "ocr": map,
            });
            std::fs::write(
                out_dir.join(format!("{stem}.json")),
                serde_json::to_string(&out).expect("序列化回放 dump 失败"),
            )
            .expect("写回放 dump 失败");
            println!("[DUMP] {stem} rects={count}");
        }
        println!("回放 dump 目录：{}", out_dir.display());
    }

    /// OCR 识别结果紧凑摘要：`count=N texts=[...]`。
    fn describe(json_str: &str) -> String {
        let v: serde_json::Value =
            serde_json::from_str(json_str).unwrap_or(serde_json::Value::Null);
        let texts: Vec<String> = v
            .get("blocks")
            .and_then(|b| b.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|b| b.get("text").and_then(|t| t.as_str()))
                    .map(|s| s.to_string())
                    .collect()
            })
            .unwrap_or_default();
        format!("count={} texts={texts:?}", texts.len())
    }

    /// 整图识别（探针专用）：rec-only 引擎要求非零 ROI，故读入裁切图自身尺寸后按整幅传入
    /// （配合 `ocr_region_native` 的越界夹取语义 = 对整幅裁切图做单行 rec）。
    fn ocr_whole(path: &str) -> Result<String, String> {
        let img = xcap::image::open(path).map_err(|e| format!("打开裁切图失败（{path}）: {e}"))?;
        super::native_ocr::ocr_region_native(path, 0, 0, img.width() as i32, img.height() as i32)
    }

    /// 从帧文件裁切指定矩形（越界自动夹到帧内），可选整倍放大 + 可选预处理，
    /// 落盘到 %TEMP% 后返回新文件路径。
    ///
    /// `mode`：`raw` 原样 / `bin` 灰度 Otsu 二值化（暗→黑）/ `inv` 二值化后反相（亮→黑）。
    /// 二值化用于隔离「卡片半透明底 + 描边艺术字」的对比度/阈值问题。
    fn ocr_iso_prep(
        src: &str,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        scale: u32,
        mode: &str,
    ) -> Result<String, String> {
        use xcap::image::{DynamicImage, GrayImage, Luma, imageops};
        let img = xcap::image::open(src).map_err(|e| format!("打开帧失败: {e}"))?;
        let (iw, ih) = (img.width(), img.height());
        let cw = (w.max(1) as u32).min(iw);
        let ch = (h.max(1) as u32).min(ih);
        let cx = (x.max(0) as u32).min(iw.saturating_sub(cw));
        let cy = (y.max(0) as u32).min(ih.saturating_sub(ch));
        let crop = img.crop_imm(cx, cy, cw, ch);
        let crop = match mode {
            "raw" => crop,
            // `stretch`：灰度 1%/99% 分位拉伸（保留抗锯齿，只提高对比度）——
            // 针对「深色底 + 亮色描边字」（如伤害数字 62 落在近黑胶囊上）这类低对比场景。
            "stretch" => {
                let gray = crop.to_luma8();
                let mut hist = [0u32; 256];
                for p in gray.pixels() {
                    hist[p[0] as usize] += 1;
                }
                let total: u32 = hist.iter().sum();
                let cut = (total / 100).max(1);
                let (mut acc, mut lo, mut hi) = (0u32, 0u8, 255u8);
                for (v, &c) in hist.iter().enumerate() {
                    acc += c;
                    if acc >= cut {
                        lo = v as u8;
                        break;
                    }
                }
                acc = 0;
                for (v, &c) in hist.iter().enumerate().rev() {
                    acc += c;
                    if acc >= cut {
                        hi = v as u8;
                        break;
                    }
                }
                let span = (hi as f32 - lo as f32).max(1.0);
                let st = GrayImage::from_fn(gray.width(), gray.height(), |px, py| {
                    let v = gray.get_pixel(px, py)[0] as f32;
                    Luma([(((v - lo as f32) / span) * 255.0).clamp(0.0, 255.0) as u8])
                });
                DynamicImage::ImageLuma8(st)
            }
            _ => {
                let gray = crop.to_luma8();
                let th = otsu_threshold(&gray);
                let bin = GrayImage::from_fn(gray.width(), gray.height(), |px, py| {
                    let v = gray.get_pixel(px, py)[0];
                    let fg = if mode == "inv" { v > th } else { v <= th };
                    Luma([if fg { 0u8 } else { 255u8 }])
                });
                DynamicImage::ImageLuma8(bin)
            }
        };
        let out = std::env::temp_dir().join(format!(
            "loy_ocr_iso_{mode}_{cx}_{cy}_{cw}x{ch}_x{scale}.png"
        ));
        if scale <= 1 {
            crop.save(&out).map_err(|e| format!("保存裁切失败: {e}"))?;
        } else {
            let up = imageops::resize(
                &crop,
                crop.width() * scale,
                crop.height() * scale,
                imageops::FilterType::Lanczos3,
            );
            up.save(&out).map_err(|e| format!("保存放大裁切失败: {e}"))?;
        }
        Ok(out.to_string_lossy().to_string())
    }

    /// Otsu 全局阈值（1 次直方图遍历，用于隔离实验的二值化预处理）。
    fn otsu_threshold(gray: &xcap::image::GrayImage) -> u8 {
        let mut hist = [0u32; 256];
        for p in gray.pixels() {
            hist[p[0] as usize] += 1;
        }
        let total: u64 = (gray.width() as u64) * (gray.height() as u64);
        if total == 0 {
            return 128;
        }
        let sum: f64 = (0..256).map(|i| i as f64 * hist[i] as f64).sum();
        let (mut wb, mut sumb) = (0f64, 0f64);
        let (mut best, mut best_var) = (128u8, -1f64);
        for t in 0..256 {
            wb += hist[t] as f64;
            if wb == 0.0 {
                continue;
            }
            let wf = total as f64 - wb;
            if wf == 0.0 {
                break;
            }
            sumb += t as f64 * hist[t] as f64;
            let mb = sumb / wb;
            let mf = (sum - sumb) / wf;
            let var = wb * wf * (mb - mf) * (mb - mf);
            if var > best_var {
                best_var = var;
                best = t as u8;
            }
        }
        best
    }

    /// 带几何的 OCR 摘要：`count=N | "text"@l,t wxh ; ...`。
    fn describe_geom(json_str: &str) -> String {
        let v: serde_json::Value =
            serde_json::from_str(json_str).unwrap_or(serde_json::Value::Null);
        let items: Vec<String> = v
            .get("blocks")
            .and_then(|b| b.as_array())
            .map(|a| {
                a.iter()
                    .map(|b| {
                        format!(
                            "{:?}@{},{} {}x{}",
                            b.get("text").and_then(|t| t.as_str()).unwrap_or(""),
                            b.get("left").and_then(|t| t.as_i64()).unwrap_or(-1),
                            b.get("top").and_then(|t| t.as_i64()).unwrap_or(-1),
                            b.get("width").and_then(|t| t.as_i64()).unwrap_or(-1),
                            b.get("height").and_then(|t| t.as_i64()).unwrap_or(-1),
                        )
                    })
                    .collect()
            })
            .unwrap_or_default();
        format!("count={} | {}", items.len(), items.join(" ; "))
    }

    /// 临时实验（2026-09-16，第四轮 · 区域倍率矩阵）：前几轮已确证「标定 rect 落位正确
    /// （叠加图红框精确压在 折射/气泡/魔法增效 上）、整帧能认（count=14）」，故断点收窄为
    /// **WinOCR 对这几个小区域内的艺术字不识别**。本轮唯一目标 = 判定「能否用像素级手段救活」：
    ///
    /// - `raw@{1,2,3,4}`：纯放大（`[B]` 只做过 1x 面积外扩、`[C]` 只做过二值化后放大，
    ///   二者都不是「原样放大」这一最常用的 OCR 提精度手段，属未测空白格）；
    /// - `stretch@{1,2,3}`：灰度分位拉伸（提升低对比，如近黑胶囊上的伤害数字）。
    ///
    /// 若本轮仍全 0 → 判定 WinOCR 对该字体**无像素级救活空间**，修复方向必须转向
    /// 「换引擎（回落 Tesseract / PaddleOCR）」或「改标定为更强特征（pHash 图标兜底）」。
    #[test]
    fn ocr_region_matrix() {
        let summary = ocr_region_run().expect("区域倍率矩阵实验失败");
        println!("{summary}");
    }

    fn ocr_region_run() -> Result<String, String> {
        let src = std::env::var("LOY_OCR_ISO_FRAME").unwrap_or_else(|_| {
            std::env::temp_dir()
                .join("loy_showdown_window_captures/window_1789500511435.png")
                .to_string_lossy()
                .to_string()
        });
        let mut out = format!("frame={src}\n");
        // 矩形逐字取自 %TEMP%\loy_e2e_probe_dump.json 的 battle 区域（1920x1200 基准，ROI 1:1）；
        // 括号内为叠加图已确认的实际画面文字（标定 vs OCR bbox 叠加裁决：红框压字正确）。
        let cases: [(&str, i32, i32, i32, i32); 6] = [
            ("skill_1_name(折射)", 309, 508, 105, 24),
            ("skill_1_damage(62)", 335, 486, 103, 22),
            ("skill_2_name(气泡)", 276, 647, 109, 24),
            ("skill_2_damage(250)", 302, 622, 104, 23),
            ("skill_3_name(魔法增效)", 300, 786, 107, 26),
            ("ally_pet_name(彩虹独角兽)", 113, 49, 127, 29),
        ];
        let mut healed = 0usize;
        for (label, x, y, w, h) in cases {
            out.push_str(&format!("--- {label} rect={x},{y} {w}x{h}\n"));
            let variants = [
                ("raw@1", "raw", 1u32),
                ("raw@2", "raw", 2),
                ("raw@3", "raw", 3),
                ("raw@4", "raw", 4),
                ("str@1", "stretch", 1),
                ("str@2", "stretch", 2),
                ("str@3", "stretch", 3),
            ];
            for (tag, mode, scale) in variants {
                let p = ocr_iso_prep(&src, x - 4, y - 4, w + 8, h + 8, scale, mode)?;
                let r = ocr_whole(&p);
                let desc = match r {
                    Ok(s) => describe(&s),
                    Err(e) => format!("ERR {e}"),
                };
                if desc.starts_with("count=0") {
                    out.push_str(&format!("  {tag:6} -> 0\n"));
                } else {
                    healed += 1;
                    out.push_str(&format!("  {tag:6} -> {desc}\n"));
                }
            }
        }
        out.push_str(&format!("healed_variants={healed} / 42\n"));
        Ok(out)
    }

    /// 临时实验（2026-09-16，第二轮 · 决定性对照）：上一轮已确证「同一文字，喂整帧能认（部分），
    /// 喂贴边裁切全 0（放大 2x/3x 也无用）」。本轮一次跑清三件事：
    ///
    /// - `[A]` 整帧识别**带几何**输出 —— 用 WinOCR 自己给的 bbox 反查：能认出的行是否落在
    ///   已知标定 rect 上（同时验证 rect 坐标口径与「整帧能认」这一前提）；
    /// - `[B]` 裁切**面积**扫描（倍率 1/2/4/8/16 外扩，保持 1x 像素不放大）—— 隔离
    ///   「WinOCR 需要版面/上下文」还是「需要更大的文字像素高度」；
    /// - `[C]` **预处理**对照（Otsu 二值化 `bin` / 反相 `inv`，各 1x/2x）—— 隔离
    ///   「卡片半透明底 + 描边字」的对比度/阈值问题，若此处能救活即为可选修复方向。
    #[test]
    fn ocr_context_sweep() {
        let summary = ocr_context_run().expect("OCR 上下文/预处理对照实验失败");
        println!("{summary}");
    }

    fn ocr_context_run() -> Result<String, String> {
        let src = std::env::var("LOY_OCR_ISO_FRAME").unwrap_or_else(|_| {
            std::env::temp_dir()
                .join("loy_showdown_window_captures/window_1789500511435.png")
                .to_string_lossy()
                .to_string()
        });
        let mut out = format!("frame={src}\n");

        // [A] 整帧识别 + 几何：几何加了裁剪原点（整帧时原点为 0），可直接与标定 rect 比对。
        out.push_str("[A] whole-frame geom: ");
        match ocr_whole(&src) {
            Ok(s) => out.push_str(&describe_geom(&s)),
            Err(e) => out.push_str(&format!("ERR {e}")),
        }
        out.push('\n');

        // base: (标签, x, y, w, h)；与上一轮同一批标定 rect。
        let cases: [(&str, i32, i32, i32, i32); 3] = [
            ("skill_1_name(折射)", 308, 508, 104, 24),
            ("skill_2_name(气泡)", 278, 646, 105, 24),
            ("ally_pet_name(彩虹独角兽)", 115, 51, 135, 28),
        ];

        // [B] 裁切面积扫描：保持文字 1x 像素不变，只把裁切窗口按倍率外扩（居中）。
        for (label, x, y, w, h) in cases {
            out.push_str(&format!("[B] {label} rect={x},{y} {w}x{h} 面积扫描(1x,纯外扩)\n"));
            for k in [1i32, 2, 4, 8, 16] {
                let cx = x + w / 2;
                let cy = y + h / 2;
                let (kw, kh) = (w * k, h * k);
                let (px, py) = (cx - kw / 2, cy - kh / 2);
                let p = ocr_iso_prep(&src, px, py, kw, kh, 1, "raw")?;
                let r = ocr_whole(&p);
                out.push_str(&format!(
                    "  k={k:<2} crop={px},{py} {kw}x{kh} -> {}\n",
                    match r {
                        Ok(s) => describe(&s),
                        Err(e) => format!("ERR {e}"),
                    }
                ));
            }
        }

        // [C] 预处理对照：外扩 20px 留边，分别采样 1x / 2x。
        for (label, x, y, w, h) in cases {
            out.push_str(&format!("[C] {label} 预处理(pad20)\n"));
            for mode in ["bin", "inv"] {
                for scale in [1u32, 2] {
                    let p = ocr_iso_prep(&src, x - 20, y - 20, w + 40, h + 40, scale, mode)?;
                    let r = ocr_whole(&p);
                    out.push_str(&format!(
                        "  {mode}/{scale}x crop={},{},{}x{} -> {}\n",
                        x - 20,
                        y - 20,
                        w + 40,
                        h + 40,
                        match r {
                            Ok(s) => describe(&s),
                            Err(e) => format!("ERR {e}"),
                        }
                    ));
                }
            }
        }
        Ok(out)
    }

    /// 把矩形描边画到图上（仅 1px 边框，越界自动截断）。
    fn stroke(img: &mut xcap::image::RgbaImage, x: i32, y: i32, w: i32, h: i32, rgb: [u8; 3]) {
        let (iw, ih) = (img.width() as i32, img.height() as i32);
        let (x0, y0) = (x.max(0), y.max(0));
        let (x1, y1) = ((x + w - 1).min(iw - 1), (y + h - 1).min(ih - 1));
        if x1 < x0 || y1 < y0 {
            return;
        }
        let put = |img: &mut xcap::image::RgbaImage, x: i32, y: i32| {
            if x >= 0 && y >= 0 && x < iw && y < ih {
                img.put_pixel(
                    x as u32,
                    y as u32,
                    xcap::image::Rgba([rgb[0], rgb[1], rgb[2], 255]),
                );
            }
        };
        for x in x0..=x1 {
            put(img, x, y0);
            put(img, x, y1);
        }
        for y in y0..=y1 {
            put(img, x0, y);
            put(img, x1, y);
        }
    }

    /// 临时实验（2026-09-16，第三轮 · 定位归属）：把两组框叠到同一实拍帧上——
    /// **红框** = 标定档 `battle` 场景 rect（取自探针 dump，1920x1200 基准）；
    /// **绿框** = WinOCR 整帧识别的行 bbox。
    ///
    /// 判定目的：第一轮已确证「同一帧喂整帧能认出技能名残片（`回旋回`/`远程还同`），
    /// 喂标定小 rect 全 0」。若绿框**不在**红框内 → 问题不是 OCR 能力，而是
    /// **标定 rect 与画面上文字实际位置不一致**（标定数据错位，OCR 背锅）；
    /// 若绿框**落在**红框内 → 标定几何无误，断点确在 WinOCR 的小区域识别能力。
    #[test]
    fn ocr_overlay() {
        println!("{}", ocr_overlay_run().expect("标定 rect vs OCR bbox 叠加对照失败"));
    }

    fn ocr_overlay_run() -> Result<String, String> {
        use xcap::image::imageops;
        let src = std::env::var("LOY_OCR_ISO_FRAME").unwrap_or_else(|_| {
            std::env::temp_dir()
                .join("loy_showdown_window_captures/window_1789500511435.png")
                .to_string_lossy()
                .to_string()
        });
        let img = xcap::image::open(&src).map_err(|e| format!("打开帧失败: {e}"))?;
        let mut canvas = img.to_rgba8();

        // 标定档 battle 场景 rect（逐字取自 %TEMP%\loy_e2e_probe_dump.json）
        let calib: [(&str, i32, i32, i32, i32); 8] = [
            ("ally_pet_name", 113, 49, 127, 29),
            ("skill_1_name", 309, 508, 105, 24),
            ("skill_1_damage", 335, 486, 103, 22),
            ("skill_2_name", 276, 647, 109, 24),
            ("skill_2_damage", 302, 622, 104, 23),
            ("skill_3_name", 300, 786, 107, 26),
            ("enemy_pet_name", 1678, 50, 135, 28),
            ("fainted_notice", 643, 412, 614, 64),
        ];
        for (_, x, y, w, h) in calib {
            stroke(&mut canvas, x, y, w, h, [255, 0, 0]);
        }

        let json = ocr_whole(&src)?;
        let v: serde_json::Value =
            serde_json::from_str(&json).unwrap_or(serde_json::Value::Null);
        let mut n = 0usize;
        let mut inside = 0usize;
        if let Some(arr) = v.get("blocks").and_then(|b| b.as_array()) {
            for b in arr {
                let g = |k: &str| b.get(k).and_then(|t| t.as_i64()).unwrap_or(0) as i32;
                let (l, t, w, h) = (g("left"), g("top"), g("width"), g("height"));
                if w <= 0 || h <= 0 {
                    continue;
                }
                stroke(&mut canvas, l, t, w, h, [0, 255, 0]);
                n += 1;
                let cx = l + w / 2;
                let cy = t + h / 2;
                if calib
                    .iter()
                    .any(|(_, x, y, cw, ch)| cx >= *x && cx < x + cw && cy >= *y && cy < y + ch)
                {
                    inside += 1;
                }
            }
        }

        let full = std::env::temp_dir().join("loy_probe_rects_vs_ocr.png");
        canvas.save(&full).map_err(|e| format!("保存叠加图失败: {e}"))?;
        let zoom = imageops::crop_imm(&canvas, 60, 430, 700, 460).to_image();
        let up = imageops::resize(
            &zoom,
            zoom.width() * 2,
            zoom.height() * 2,
            imageops::FilterType::Lanczos3,
        );
        let zpath = std::env::temp_dir().join("loy_probe_rects_vs_ocr_skill.png");
        up.save(&zpath).map_err(|e| format!("保存放大叠加图失败: {e}"))?;
        Ok(format!(
            "calib_boxes={} ocr_boxes={n} ocr_center_in_calib={inside}\nfull={}\nzoom={}\n",
            calib.len(),
            full.display(),
            zpath.display()
        ))
    }

    /// 临时实验（2026-09-16，第三轮 · 倍率对照）：把**整帧**按 1x/2x/3x 放大后再整帧识别，
    /// 判定「零命中」是否源于**文字像素高度不足**。若 2x/3x 整帧识别质量明显提升（`回旋风暴`
    /// 之类能读全），则修复方向 = 采集侧整帧放大 + 整帧识别 + bbox→区域映射，
    /// 而非逐区域小裁切识别。注意 2x/3x 输出 bbox 处于放大后坐标系（需除以倍率回映射）。
    #[test]
    fn ocr_upscale() {
        println!("{}", ocr_upscale_run().expect("整帧倍率对照失败"));
    }

    fn ocr_upscale_run() -> Result<String, String> {
        let src = std::env::var("LOY_OCR_ISO_FRAME").unwrap_or_else(|_| {
            std::env::temp_dir()
                .join("loy_showdown_window_captures/window_1789500511435.png")
                .to_string_lossy()
                .to_string()
        });
        let (iw, ih) = {
            let i = xcap::image::open(&src).map_err(|e| format!("打开帧失败: {e}"))?;
            (i.width() as i32, i.height() as i32)
        };
        let mut out = format!("frame={src} {iw}x{ih}\n");
        for scale in [1u32, 2, 3] {
            let p = ocr_iso_prep(&src, 0, 0, iw, ih, scale, "raw")?;
            let r = ocr_whole(&p);
            out.push_str(&format!(
                "[{scale}x] {}\n",
                match r {
                    Ok(s) => describe_geom(&s),
                    Err(e) => format!("ERR {e}"),
                }
            ));
        }
        Ok(out)
    }

    /// 临时实验（2026-09-16，第五轮 · 路线甲可行性裁决）：整帧放大 + **单次**整帧 OCR +
    /// bbox→区域映射，能否补上「区域级 OCR 救不活」的技能名 / 伤害数字？
    ///
    /// 判据：整帧 blocks 的**中心点**除以倍率回映射到 1x 空间后，落入某标定区域 rect →
    /// 该区域「经映射可得文本」。与前几轮的「逐区域裁切 OCR」命中集对比：
    /// - 若 2x 映射集覆盖逐区域命中集并新增 `skill_*_name` → 路线甲成立（消费侧由「N 次
    ///   小区域 OCR」改为「1 次整帧 OCR + bbox 落入判定」，同时是性能净收益）；
    /// - 若 2x 仍取不到 `skill_*_name` → 甲的增益不足以解锁场景判定
    ///   （`sceneDetector` 战斗判据恰为「`skill_1_name` 有文字」），须转乙（换引擎）。
    #[test]
    fn ocr_frame_map() {
        println!("{}", ocr_frame_map_run().expect("整帧映射裁决实验失败"));
    }

    fn ocr_frame_map_run() -> Result<String, String> {
        let src = std::env::var("LOY_OCR_ISO_FRAME").unwrap_or_else(|_| {
            std::env::temp_dir()
                .join("loy_showdown_window_captures/window_1789500511435.png")
                .to_string_lossy()
                .to_string()
        });
        let (iw, ih) = {
            let i = xcap::image::open(&src).map_err(|e| format!("打开帧失败: {e}"))?;
            (i.width() as i32, i.height() as i32)
        };

        // 标定档「非零面积」区域，换算口径与探针 run() 完全一致（nat_w/nat_h = 帧尺寸，
        // 本档恰为 1920x1200 ⇒ 比例 1:1）。
        let manifest = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let repo = manifest
            .parent()
            .and_then(|p| p.parent())
            .ok_or("无法定位仓库根目录")?
            .to_path_buf();
        let cfg = repo.join("assets/config/regions_pc_1_60(1920x1200).json");
        let text = std::fs::read_to_string(&cfg).map_err(|e| format!("读取 {cfg:?} 失败: {e}"))?;
        let doc: serde_json::Value =
            serde_json::from_str(&text).map_err(|e| format!("解析标定 JSON 失败: {e}"))?;
        let map = doc
            .get("regions")
            .and_then(|v| v.as_object())
            .ok_or("标定 JSON 缺 regions 对象")?;
        let mut rects: Vec<(String, String, i32, i32, i32, i32)> = Vec::new();
        for (id, r) in map {
            let f = |k: &str| r.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
            let (tr, lr, wr, hr) = (
                f("top_ratio"),
                f("left_ratio"),
                f("width_ratio"),
                f("height_ratio"),
            );
            if wr <= 0.0 || hr <= 0.0 {
                continue;
            }
            let scene = r.get("scene").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let x = clamp_int((lr * iw as f64).round() as i32, 0, iw - 1);
            let y = clamp_int((tr * ih as f64).round() as i32, 0, ih - 1);
            let w = clamp_int((wr * iw as f64).round() as i32, 1, iw - x);
            let h = clamp_int((hr * ih as f64).round() as i32, 1, ih - y);
            rects.push((id.clone(), scene, x, y, w, h));
        }
        let mut out = format!("frame={src} {iw}x{ih} regions_nonzero={}\n", rects.len());

        for scale in [1u32, 2, 3] {
            let p = ocr_iso_prep(&src, 0, 0, iw, ih, scale, "raw")?;
            let json = ocr_whole(&p)?;
            let v: serde_json::Value =
                serde_json::from_str(&json).unwrap_or(serde_json::Value::Null);
            let blocks = v
                .get("blocks")
                .and_then(|b| b.as_array())
                .cloned()
                .unwrap_or_default();
            let mut mapped = 0usize;
            for (id, scene, x, y, w, h) in &rects {
                let mut hits: Vec<String> = Vec::new();
                for b in &blocks {
                    let g = |k: &str| b.get(k).and_then(|t| t.as_i64()).unwrap_or(0) as i32;
                    // bbox 处于放大后坐标系 → 除以倍率回映射到 1x 空间再判落入。
                    let (l, t, bw, bh) = (
                        g("left") / scale as i32,
                        g("top") / scale as i32,
                        g("width") / scale as i32,
                        g("height") / scale as i32,
                    );
                    if bw <= 0 || bh <= 0 {
                        continue;
                    }
                    let (cx, cy) = (l + bw / 2, t + bh / 2);
                    if cx >= *x && cx < x + w && cy >= *y && cy < y + h {
                        hits.push(
                            b.get("text").and_then(|s| s.as_str()).unwrap_or("").to_string(),
                        );
                    }
                }
                if !hits.is_empty() {
                    mapped += 1;
                    out.push_str(&format!(
                        "[{scale}x] {id:34} [{scene:20}] => {}\n",
                        hits.join(" | ")
                    ));
                }
            }
            out.push_str(&format!(
                "[{scale}x] mapped_regions={mapped} / {}  blocks={}\n",
                rects.len(),
                blocks.len()
            ));
        }
        Ok(out)
    }

    /// 当前进程 DPI 感知上下文的可读标签。
    ///
    /// 必要（2026-09-16 实测）：`GetWindowRect` / `GetClientRect` / `ClientToScreen`
    /// 对 **DPI-unaware** 进程会被系统虚拟化（返回 ÷scale 的逻辑坐标），而
    /// `DwmGetWindowAttribute(DWMWA_EXTENDED_FRAME_BOUNDS)`（xcap `rect=`）返回**物理**像素。
    /// 二者混算会造成假读数：`gdi.rs::capture_window` 内部 `x = (window_bounds.left -
    /// window_rect.left) * scale_factor` 正是跨坐标系相减。cargo 测试二进制默认 DPI-unaware，
    /// 而正式 Tauri 应用为 PerMonitorV2，因此**必须标注感知级别**，否则探针结论不可迁移。
    fn dpi_awareness_tag() -> &'static str {
        use windows::Win32::System::Threading::GetCurrentProcess;
        use windows::Win32::UI::HiDpi::{
            GetDpiAwarenessContextForProcess, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE,
            DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, DPI_AWARENESS_CONTEXT_SYSTEM_AWARE,
            DPI_AWARENESS_CONTEXT_UNAWARE, DPI_AWARENESS_CONTEXT_UNAWARE_GDISCALED,
        };

        let ctx = unsafe { GetDpiAwarenessContextForProcess(GetCurrentProcess()) };
        match ctx {
            c if c == DPI_AWARENESS_CONTEXT_UNAWARE => "UNAWARE",
            c if c == DPI_AWARENESS_CONTEXT_SYSTEM_AWARE => "SYSTEM_AWARE",
            c if c == DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE => "PER_MONITOR_AWARE",
            c if c == DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 => "PER_MONITOR_AWARE_V2",
            c if c == DPI_AWARENESS_CONTEXT_UNAWARE_GDISCALED => "UNAWARE_GDISCALED",
            _ => "<unknown>",
        }
    }

    /// 诊断：xcap 视角下的全部窗口（定位 capture_window_impl 匹配失败原因），
    /// 并在同一进程内对照 DPI-unaware / PerMonitorV2 两种感知级别下的读数。
    #[test]
    fn dump_xcap_windows() {
        use windows::Win32::UI::HiDpi::{
            SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
        };

        println!("=== DPI 感知：{}（进程初始）===", dpi_awareness_tag());
        dump_windows();

        // 正式 Tauri 应用 manifest 为 PerMonitorV2；此处同条件重放，判定
        // `client=` / `win=` / `cap=` 三者关系是否随感知级别改变（探针结论的迁移前提）。
        match unsafe {
            SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)
        } {
            Ok(()) => println!(
                "=== DPI 感知：{}（已切 PerMonitorV2）===",
                dpi_awareness_tag()
            ),
            Err(e) => println!("=== SetProcessDpiAwarenessContext(PerMonitorV2) 失败：{e} ==="),
        }
        dump_windows();
    }

    fn dump_windows() {
        let windows = xcap::Window::all().expect("枚举窗口失败");
        println!("xcap 可见窗口总数 = {}", windows.len());
        for w in windows {
            let app = w.app_name().unwrap_or_else(|e| format!("<err {e}>"));
            let title = w.title().unwrap_or_else(|e| format!("<err {e}>"));
            let minimized = w
                .is_minimized()
                .map(|v| v.to_string())
                .unwrap_or_else(|e| format!("<err {e}>"));
            let id = w.id().ok();
            // 2026-09-16 新增：客户区几何（GetClientRect + ClientToScreen）——
            // `capture_image()` 像素尺寸与「窗口矩形」「客户区」三者谁相等，决定
            // ROI 比例换算基准该取哪一个（见 `client_geom` 文档注释）。
            let (client, win_rect) = match id {
                Some(id) => client_geom(id),
                None => ("<no id>".to_string(), "<no id>".to_string()),
            };
            // 同一次枚举内对照「窗口矩形（DWM 扩展边框）」与 `capture_image()` 实际像素尺寸——
            // `gdi.rs::capture_window` 走 resize(保持宽高比, 目标=窗口矩形) + crop。
            let cap_size = if minimized == "true" {
                "<min>".to_string()
            } else {
                match w.capture_image() {
                    Ok(i) => format!("{}x{}", i.width(), i.height()),
                    Err(e) => format!("<err {e}>"),
                }
            };
            println!(
                "  id={:?} pid={:?} app={app:?} title={title:?} min={minimized} \
rect={}x{}+{}+{} win={win_rect} {client} cap={cap_size}",
                id,
                w.pid().ok(),
                w.width().unwrap_or(0),
                w.height().unwrap_or(0),
                w.x().unwrap_or(0),
                w.y().unwrap_or(0),
            );
        }
    }

    /// 等待目标进程的可见窗口成为**前台窗口**（最多 `timeout`），返回是否成功。
    ///
    /// 必要（2026-09-16 实测）：GDI 分支下 `PrintWindow`(flags 2/0/4) 对 UE/DX12 窗口
    /// 三次全 false，落到 `BitBlt(GetWindowDC)` 兜底；窗口被遮挡时该兜底取到的是
    /// **屏幕该坐标处的合成画面（遮挡者）**——本轮曾把 IDE 聊天界面整窗吃进截图，
    /// 7 条 `[HIT]` 全是垃圾文本。程序化置顶不可行（`SetWindowPos` 返回
    /// `ERROR_ACCESS_DENIED=5`（UIPI 阻断），`SetForegroundWindow` /
    /// `BringWindowToTop` / `SwitchToThisWindow` 亦全部失败），故只能等人工
    /// Alt+Tab 切到游戏后再采集。
    fn wait_foreground(process_name: &str, timeout: std::time::Duration) -> bool {
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

        let needle = process_name.trim().to_lowercase();
        // 三路匹配与 `capture_window_impl` 保持一致（app_name / title / 进程映像基名），
        // 避免「采集能命中、等待却找不到」的自相矛盾。
        let target = xcap::Window::all().ok().and_then(|ws| {
            ws.into_iter()
                .find(|w| {
                    if w.is_minimized().unwrap_or(true) {
                        return false;
                    }
                    let app = w.app_name().unwrap_or_default().to_lowercase();
                    let title = w.title().unwrap_or_default().to_lowercase();
                    if app.contains(&needle) || title.contains(&needle) {
                        return true;
                    }
                    if let Ok(pid) = w.pid() {
                        if let Some(exe) = super::process_exe_name(pid) {
                            return exe.contains(&needle);
                        }
                    }
                    false
                })
                .and_then(|w| w.id().ok())
        });
        let Some(id) = target else {
            println!("=== 未找到进程「{process_name}」的可见窗口 ===");
            return false;
        };

        println!(
            "=== 等待游戏窗口置前台（请 Alt+Tab 切到游戏，最多 {}s）… hwnd={id} ===",
            timeout.as_secs()
        );
        let deadline = std::time::Instant::now() + timeout;
        loop {
            let fg = unsafe { GetForegroundWindow() };
            if fg.0 as usize == id as usize {
                println!("=== 游戏窗口已成为前台，开始采集 ===");
                return true;
            }
            if std::time::Instant::now() >= deadline {
                println!("=== 超时：游戏窗口未成为前台，本次采集很可能被遮挡污染 ===");
                return false;
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
    }

    /// 判定 `capture_image()`（GDI 分支）取到的到底是不是「活的实时画面」。
    ///
    /// 背景（2026-09-16 实测）：两张相隔约 7 分钟的窗口采集 PNG **字节完全相同**
    /// （MD5 均为 `B50136…`），而图内含有会逐秒走动的「已工作 N 分 N 秒」——
    /// 实时内容不可能两次一致。故须证实/证伪 GDI 路径是否返回**冻结/陈旧**画面。
    ///
    /// 做法：① 连续两次窗口采集（间隔 3s）比对字节；② 采各显示器作对照组
    /// （屏幕内容随时间变化，是判断「是否活帧」的参照系）；③ 打印游戏窗口几何与
    /// 当前前台 HWND，确认读的是不是正确区域。
    #[test]
    fn probe_capture_liveness() {
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

        // 与正式应用同条件（Tauri manifest = PerMonitorV2），否则窗口 rect 读数被虚拟化。
        unsafe {
            use windows::Win32::UI::HiDpi::{
                SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
            };
            let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        }

        let out_dir = crate::storage::temp_dir().join("loy_showdown_window_captures");
        let _ = std::fs::create_dir_all(&out_dir);

        let fg = unsafe { GetForegroundWindow() };
        println!("=== 当前前台 HWND = {} ===", fg.0 as usize);

        match xcap::Window::all() {
            Ok(ws) => {
                for w in ws.iter() {
                    let app = w.app_name().unwrap_or_default().to_lowercase();
                    let title = w.title().unwrap_or_default();
                    let hit = app.contains("nrc-win64-shipping")
                        || title.to_lowercase().contains("nrc-win64-shipping")
                        || title.contains("洛克王国");
                    if !hit {
                        continue;
                    }
                    let id = w.id().unwrap_or(0);
                    println!(
                        "[game-win] id={id} is_fg={} minimized={:?} title={title:?} app={app:?} \
                         rect=(x {:?}, y {:?}, w {:?}, h {:?})",
                        id as usize == fg.0 as usize,
                        w.is_minimized(),
                        w.x(),
                        w.y(),
                        w.width(),
                        w.height(),
                    );
                }
            }
            Err(e) => println!("枚举窗口失败: {e}"),
        }

        let mut prev: Option<Vec<u8>> = None;
        for i in 0..2 {
            match super::capture_window_impl("NRC-Win64-Shipping", true, "window") {
                Ok(c) => {
                    let bytes = std::fs::read(&c.path).unwrap_or_default();
                    let fnv: u64 = bytes.iter().fold(0xcbf2_9ce4_8422_2325u64, |h, b| {
                        (h ^ *b as u64).wrapping_mul(0x100_0000_01b3)
                    });
                    let same = prev.as_deref().map(|p| p == bytes.as_slice());
                    println!(
                        "[win#{i}] {}x{} bytes={} fnv64={fnv:016x} 与上次字节相同={:?} path={}",
                        c.width,
                        c.height,
                        bytes.len(),
                        same,
                        c.path
                    );
                    prev = Some(bytes);
                }
                Err(e) => println!("[win#{i}] 采集失败: {e}"),
            }
            std::thread::sleep(std::time::Duration::from_secs(3));
        }

        match xcap::Monitor::all() {
            Ok(ms) => {
                for m in ms.iter() {
                    match m.capture_image() {
                        Ok(img) => {
                            let p = out_dir.join(format!("monitor_{}.png", m.id().unwrap_or(0)));
                            match img.save(&p) {
                                Ok(()) => println!(
                                    "[mon] id={:?} {}x{} primary={:?} name={:?} path={}",
                                    m.id(),
                                    img.width(),
                                    img.height(),
                                    m.is_primary(),
                                    m.name(),
                                    p.display()
                                ),
                                Err(e) => println!("[mon] 保存失败: {e}"),
                            }
                        }
                        Err(e) => println!("[mon] 采集失败: {e}"),
                    }
                }
            }
            Err(e) => println!("枚举显示器失败: {e}"),
        }
    }

    fn run() -> Result<String, String> {
        // 2026-09-16 实测：`capture_image()` 产出的像素尺寸**随进程 DPI 感知级别改变**
        // （同一游戏窗口：unaware `1596x1110`，PerMonitorV2 `1915x1244`）。正式 Tauri 应用
        // manifest 为 PerMonitorV2，而 cargo 测试二进制默认 unaware，故须先切到真实条件
        // 再采集，否则本轮 `[HIT]` 几何是假读数、结论不可迁移。
        unsafe {
            use windows::Win32::UI::HiDpi::{
                SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
            };
            let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        }

        // 2026-09-16 实测：GDI 分支的 `BitBlt(GetWindowDC)` 兜底在被遮挡时取到的是
        // **遮挡者的屏幕合成画面**（首次实跑整张截图 = IDE 聊天界面）。程序化置顶被
        // UIPI 阻断（`SetWindowPos` → err=5），故只能等人工把游戏切到前台再采集。
        if !wait_foreground("NRC-Win64-Shipping", std::time::Duration::from_secs(120)) {
            println!("=== 警告：未确认前台，本次采集结果不作为几何依据 ===");
        }

        let cap = super::capture_window_impl("NRC-Win64-Shipping", true, "window")?;
        let nat_w = cap.width as i32;
        let nat_h = cap.height as i32;

        let body = ocr_all_regions(&cap.path, nat_w, nat_h)?;
        let mut out = String::new();
        out.push_str(&format!(
            "capture: {}  {}x{}\n  path={}\n",
            cap.title, cap.width, cap.height, cap.path
        ));
        out.push_str(&body);
        Ok(out)
    }

    /// 对给定帧文件按标定档逐区域 OCR，返回汇总文本（live 采集与「存帧回归」共用）。
    ///
    /// 引擎为 `native_ocr`（ort + PP-OCRv5 rec）；测试二进制没有 AppHandle，故模型路径由
    /// 本函数从仓库根直接拼出（与 lib.rs 经 `find_resource_file` 的三级解析结果等价）。
    /// `nat_w/nat_h`：帧的自然像素尺寸（标定档 `*_ratio` 即以此为基准换算 ROI）。
    fn ocr_all_regions(frame_path: &str, nat_w: i32, nat_h: i32) -> Result<String, String> {
        let manifest = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let repo = manifest
            .parent()
            .and_then(|p| p.parent())
            .ok_or("无法定位仓库根目录")?
            .to_path_buf();
        super::native_ocr::set_model_path(
            repo.join(super::native_ocr::MODEL_REL_PATH.replace('/', std::path::MAIN_SEPARATOR_STR)),
        );
        let cfg_path = repo.join("assets/config/regions_pc_1_60(1920x1200).json");
        let raw = std::fs::read_to_string(&cfg_path)
            .map_err(|e| format!("读取 {cfg_path:?} 失败: {e}"))?;
        let doc: serde_json::Value =
            serde_json::from_str(&raw).map_err(|e| format!("解析标定 JSON 失败: {e}"))?;
        let regions = doc
            .get("regions")
            .and_then(|v| v.as_object())
            .ok_or("标定 JSON 缺 regions 对象")?;

        let mut items: Vec<serde_json::Value> = Vec::new();
        let mut hit_lines: Vec<String> = Vec::new();
        let mut skipped_zero = 0usize;
        let mut ocr_failed = 0usize;

        for (id, r) in regions {
            let f = |k: &str| r.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
            let (tr, lr, wr, hr) = (
                f("top_ratio"),
                f("left_ratio"),
                f("width_ratio"),
                f("height_ratio"),
            );
            let scene = r.get("scene").and_then(|v| v.as_str()).unwrap_or("");
            let overlay = r.get("overlay_layer").and_then(|v| v.as_str()).unwrap_or("");
            let name = r.get("name").and_then(|v| v.as_str()).unwrap_or("");

            // 零面积占位：与前端一致——不发起 OCR（视同「区域未标定」）
            if wr <= 0.0 || hr <= 0.0 {
                skipped_zero += 1;
                items.push(json!({
                    "id": id, "name": name, "scene": scene, "overlay_layer": overlay,
                    "top_ratio": tr, "left_ratio": lr, "width_ratio": wr, "height_ratio": hr,
                    "zero_area": true, "ocr_raw": null, "ocr_text": "",
                }));
                continue;
            }

            let sx = clamp_int((lr * nat_w as f64).round() as i32, 0, nat_w - 1);
            let sy = clamp_int((tr * nat_h as f64).round() as i32, 0, nat_h - 1);
            let sw = clamp_int((wr * nat_w as f64).round() as i32, 1, nat_w - sx);
            let sh = clamp_int((hr * nat_h as f64).round() as i32, 1, nat_h - sy);

            let ocr_raw = super::native_ocr::ocr_region_native(frame_path, sx, sy, sw, sh);
            let (ocr_ok, text, conf) = match ocr_raw {
                Ok(ref s) => {
                    let parsed: serde_json::Value =
                        serde_json::from_str(s).unwrap_or(serde_json::Value::Null);
                    let blocks = parsed
                        .get("blocks")
                        .and_then(|b| b.as_array())
                        .cloned()
                        .unwrap_or_default();
                    let joined = blocks
                        .iter()
                        .filter_map(|b| b.get("text").and_then(|t| t.as_str()))
                        .collect::<Vec<_>>()
                        .join(" | ");
                    // 置信度取块内最小值（多块时以最弱块为准，便于用单一阈值判整条 ROI）
                    let conf = blocks
                        .iter()
                        .filter_map(|b| b.get("confidence").and_then(|c| c.as_i64()))
                        .min()
                        .unwrap_or(-1);
                    (true, joined, conf)
                }
                Err(ref e) => {
                    ocr_failed += 1;
                    hit_lines.push(format!("[OCR-ERR] {id}: {e}"));
                    (false, String::new(), -1)
                }
            };
            if !text.is_empty() {
                let tag = if overlay.is_empty() {
                    format!("{scene}")
                } else {
                    format!("{scene}/overlay={overlay}")
                };
                hit_lines.push(format!(
                    "[HIT] {id:34} [{tag:24}] x{sx} y{sy} {sw}x{sh} conf={conf:3} txt_len={:2} => {text}",
                    text.chars().count()
                ));
            }

            items.push(json!({
                "id": id, "name": name, "scene": scene, "overlay_layer": overlay,
                "top_ratio": tr, "left_ratio": lr, "width_ratio": wr, "height_ratio": hr,
                "zero_area": false,
                "rect": { "x": sx, "y": sy, "width": sw, "height": sh },
                "ocr_ok": ocr_ok,
                "ocr_raw": ocr_raw.ok(),
                "ocr_text": text,
            }));
        }

        let dump = json!({
            "frame": {
                "path": frame_path,
                "width": nat_w, "height": nat_h,
            },
            "regions_file": cfg_path.to_string_lossy(),
            "regions": items,
        });
        let out_path = std::env::temp_dir().join("loy_e2e_probe_dump.json");
        std::fs::write(
            &out_path,
            serde_json::to_string_pretty(&dump).map_err(|e| e.to_string())?,
        )
        .map_err(|e| format!("写 dump 失败: {e}"))?;

        let mut out = String::new();
        out.push_str(&format!(
            "regions_total={} zero_area_skipped={} ocr_failed={} hits={}\n",
            regions.len(),
            skipped_zero,
            ocr_failed,
            hit_lines.len()
        ));
        out.push_str(&format!("dump={}\n", out_path.to_string_lossy()));
        out.push_str("--- OCR 命中明细 ---\n");
        for l in &hit_lines {
            out.push_str(l);
            out.push('\n');
        }
        Ok(out)
    }
}

#[cfg(test)]
mod update_tests {
    //! 版本更新链纯逻辑单测（ADR-069 桌面端消费）。
    //!
    //! 覆盖两块**安全/正确性关键**的纯函数：
    //! - `validate_public_http_url`：打开下载外链前的门（仅 http(s) + 公网地址）；
    //! - `has_newer_version`：「发现新版本」判定（服务端未登记时不得误报）。
    //!
    //! 刻意只用**字面量 IP** 的用例（不触网）：公网 IP 成功路径无需 DNS，内网/环回
    //! 拒绝路径在解析前即被拦下 ⇒ 单测不依赖网络，可离线复现。

    use super::*;

    #[test]
    fn url_guard_accepts_public_http_urls() {
        // 公网字面量 IP：无需 DNS，验证「非内网即放行」的成功路径
        assert!(validate_public_http_url("https://93.184.216.34/apks/x.apk").is_ok());
        assert!(validate_public_http_url("http://93.184.216.34/a.apk").is_ok());
        // 带端口与查询串的公网 IP
        assert!(validate_public_http_url("https://93.184.216.34:8443/a.apk?x=1").is_ok());
    }

    #[test]
    fn url_guard_rejects_non_http_schemes() {
        for bad in [
            "file:///C:/tmp/x.exe",
            "ftp://example.com/x.exe",
            "javascript:alert(1)",
            "data:application/octet-stream;base64,AAAA",
            "/relative/path.apk",
            "dist.loyshowdown.com/a.apk",
            "",
        ] {
            assert!(
                validate_public_http_url(bad).is_err(),
                "应拒绝非 http(s) 输入: {bad:?}"
            );
        }
    }

    #[test]
    fn url_guard_rejects_local_and_private_hosts() {
        for bad in [
            "http://localhost/x.apk",
            "http://localhost:8787/x.apk",
            "http://foo.local/x.apk",
            "http://127.0.0.1/x.apk",
            "http://127.1.2.3/x.apk",
            "http://10.1.2.3/x.apk",
            "http://172.16.5.5/x.apk",
            "http://192.168.0.1/x.apk",
            "http://169.254.1.1/x.apk",
            "http://0.0.0.0/x.apk",
            "http://[::1]/x.apk",
            "http://[fe80::1]/x.apk",
            "http://[fc00::1]/x.apk",
        ] {
            assert!(
                validate_public_http_url(bad).is_err(),
                "应拒绝本机/内网地址: {bad:?}"
            );
        }
    }

    #[test]
    fn update_decision_only_when_strictly_newer() {
        // 「发现新版本」：本地更旧才提示
        assert!(has_newer_version("1.0.15", "1.0.16"));
        assert!(has_newer_version("1.0.9", "1.0.16"));
        assert!(has_newer_version("1.0.15", "2.0.0"));
        // 同版本 / 本地更新 / 目标为空 ⇒ 不提示（空值来自「服务端未登记」）
        assert!(!has_newer_version("1.0.16", "1.0.16"));
        assert!(!has_newer_version("1.0.17", "1.0.16"));
        assert!(!has_newer_version("1.0.15", ""));
        assert!(!has_newer_version("1.0.15", "   "));
    }

    /// 极简单次 HTTP stub：接受一个连接，断言请求路径后回固定 JSON。
    /// 返回 (base_url, JoinHandle<收到的请求行>)。
    fn spawn_stub(json_body: &'static str) -> (String, std::thread::JoinHandle<String>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind stub");
        let port = listener.local_addr().unwrap().port();
        let handle = std::thread::spawn(move || {
            let (mut sock, _) = listener.accept().expect("accept");
            let mut buf = [0u8; 2048];
            let n = sock.read(&mut buf).unwrap_or(0);
            let request = String::from_utf8_lossy(&buf[..n]).to_string();
            let body = json_body;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.as_bytes().len(),
                body
            );
            let _ = sock.write_all(resp.as_bytes());
            let _ = sock.flush();
            request
        });
        (format!("http://127.0.0.1:{port}"), handle)
    }

    #[test]
    fn fetch_latest_release_parses_payload_and_sends_platform_windows() {
        // 载荷形状与服务端 app_releases 响应一致（含参考端别名键——解析须认主键组）
        let body = r#"{"version":"1.0.16","version_code":18,
            "platform":"windows",
            "download_url":"https://dist.loyshowdown.com/windows/loy-showdown-v1.0.16-setup.exe",
            "file_sha256":"abc","file_size":1,
            "release_notes":"修复与改进",
            "is_force":true,"min_app_version":"1.0.0",
            "apk_url":"https://dist.loyshowdown.com/windows/loy-showdown-v1.0.16-setup.exe",
            "message":"ok"}"#;
        let (base, handle) = spawn_stub(body);
        let latest = tauri::async_runtime::block_on(fetch_latest_release(&base))
            .expect("fetch ok")
            .expect("应解析出发布记录");
        let request = handle.join().unwrap();

        // 请求路径/查询串正确（服务端按 platform 维度取记录）
        assert!(
            request.starts_with("GET /app/latest?platform=windows"),
            "请求行不符: {request}"
        );
        // 字段映射逐个核对（前端弹窗消费的就是这些）
        assert_eq!(latest.version, "1.0.16");
        assert_eq!(latest.version_code, 18);
        assert_eq!(latest.platform, "windows");
        assert_eq!(
            latest.download_url,
            "https://dist.loyshowdown.com/windows/loy-showdown-v1.0.16-setup.exe"
        );
        assert_eq!(latest.release_notes, "修复与改进");
        assert!(latest.is_force);
        assert_eq!(latest.min_app_version, "1.0.0");
        // 本地 1.0.15 面对登记 1.0.16 ⇒ 判定发现新版本
        assert!(has_newer_version("1.0.15", &latest.version));
    }

    #[test]
    fn fetch_latest_release_returns_none_without_usable_download() {
        // ① 服务端未登记（version 为 null）
        let (base, h) = spawn_stub(r#"{"version":null,"download_url":null,"message":"该平台暂无发布记录"}"#);
        assert!(tauri::async_runtime::block_on(fetch_latest_release(&base)).unwrap().is_none());
        h.join().unwrap();

        // ② 有版本但直链非 http(s)（如被污染成 file://）⇒ 不提示更新，避免「发现了却下不了」
        let (base, h) = spawn_stub(r#"{"version":"9.9.9","download_url":"file:///C:/x.exe"}"#);
        assert!(tauri::async_runtime::block_on(fetch_latest_release(&base)).unwrap().is_none());
        h.join().unwrap();
    }
}
