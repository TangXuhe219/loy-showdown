//! 视觉脉冲通道（ADR-084 · 2026-10-04）：识别链路事件驱动化，端到端 ≤100ms 目标。
//!
//! 背景：横幅链原为「800ms 定时器 → capture_window_regions 落盘 → 3× ocr_region(路径)」，
//! 平均延迟 550ms+，其中定时等待是最大头、磁盘 JPEG 往返次之；OCR 引擎（native_ocr）
//! 本就吃内存图。本模块提供三件套（TS 侧旧链保留为兜底）：
//!
//! 1. [`assistant_banner_pulse`] 命令：一次 IPC 完成「ROI 直采 → dHash 差分 → 仅变化
//!    区域内存 OCR」，横幅整链 ~30-60ms（未变化区域零 OCR 开销）；
//! 2. [`vision_watch_start`]/[`vision_watch_stop`]：常驻 watcher 线程按 [`WATCH_INTERVAL_MS`]
//!    做轻量 ROI 差分（只 Map 小图，~10ms 级），变化即完成整链并经 [`EV_FRAME_CHANGED`]
//!    推送结果——TS 横幅通道从「定时轮询」变「事件消费」；
//! 3. 协议侧 `EV_VISION_KICK`（`assistant_protocol_capture::flush_batch` 发）：关键协议
//!    事件（回合动作/力竭/新局/结算）到达即通知前端立即触发一轮 pulse。
//!
//! 职责边界（F4 契约不复制）：Rust 侧只做「时机 + 原文」（何时变化、OCR 出什么字），
//! 语义判定（isBannerText 白名单 / parseBannerText / roster 反查）全部留在 TS——
//! dHash 差分是传输层去重（该不该通知 / 该不该 OCR），不是识别语义。
//!
//! FrameArrived 说明：对局中动画持续播放，帧到达几乎恒真，回调标志对 cooldown 限流的
//! watcher 无增益，故不注册（若后续出现「长静止 + 突发变化」场景再评估）。
//!
//! 坐标口径：`RatioRect` 为**客户区比例**（与 capture_window_regions 的 regions 入参同
//! 口径），换算 = 客户区比例 × 客户区尺寸 + 客户区在外框帧内的偏移（DWMWA 锚点），
//! 1:1 缩放假设与 `crop_client_area_from_frame` 的校验语义一致；越界由
//! `frame_pool::capture_rois_latest` 夹回。

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter};
use xcap::image::{imageops, RgbImage};

use crate::frame_pool::{self, PxRect};
use crate::native_ocr;

/// watcher 变化检测结果事件（载荷 = [`PulseOut`]，仅在任一 ROI 变化时推送）。
pub const EV_FRAME_CHANGED: &str = "loy:assistant:frame-changed";

/// watcher 检查间隔（ms）：每轮 ROI 直采 + dHash ~10ms，对局中常驻约 8% 单核。
const WATCH_INTERVAL_MS: u64 = 120;
/// 同一 ROI 两次 OCR 的最小间隔（ms）：动画连扫变化时防止单 ROI 打满 OCR 串行槽。
/// 横幅寿命 ~1s，250ms 内仍可 OCR 3-4 次，不漏采。
const OCR_COOLDOWN_MS: u64 = 250;
/// dHash 汉明距离 ≥ 此值视为「变化」（横幅文本渲染是大变化；初值 6，插桩分布后调参）。
const DHASH_CHANGE_DIST: u32 = 6;

/// 客户区比例矩形（0..1；与 capture_window_regions 入参同口径）。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RatioRect {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

pub(crate) fn parse_ratio_rect(v: &Value) -> Option<RatioRect> {
    let num = |k: &str| v.get(k).and_then(|x| x.as_f64());
    Some(RatioRect {
        left: num("left")?.clamp(0.0, 1.0),
        top: num("top")?.clamp(0.0, 1.0),
        width: num("width")?.clamp(0.0, 1.0),
        height: num("height")?.clamp(0.0, 1.0),
    })
}

/// 差分哈希（dHash）：缩到 9×8 灰度、逐行相邻比较取 64 bit。
///
/// 只用于「ROI 内容是否变化」的传输层判定；与 TS 侧 `isSimilarFieldFrame` 的战场帧
/// 语义判定不同源也不同用途（那边决定跳帧语义，这边决定要不要 OCR/通知）。
fn dhash(img: &RgbImage) -> u64 {
    const W: u32 = 9;
    const H: u32 = 8;
    let gray = imageops::colorops::grayscale(img);
    let small = imageops::resize(&gray, W, H, imageops::FilterType::Triangle);
    let mut hash = 0u64;
    for y in 0..H {
        for x in 0..W - 1 {
            if small.get_pixel(x, y).0[0] > small.get_pixel(x + 1, y).0[0] {
                hash |= 1u64 << (y * (W - 1) + x);
            }
        }
    }
    hash
}

fn hamming(a: u64, b: u64) -> u32 {
    (a ^ b).count_ones()
}

/// 单 ROI 脉冲结果。
///
/// `text` 三态：`Some(s)` = 本次已 OCR（s 可为空串 = 横幅消失/预检判空，消费方据此清空
/// 该区域文本）；`None` = 本次未 OCR（未变化 / OCR 冷却中 / OCR 失败 / ROI 越界）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PulseRegionOut {
    pub id: String,
    pub changed: bool,
    pub hash: u64,
    pub text: Option<String>,
    /// OCR 平均置信度 0~1（text 非 None 时才有）。
    pub conf: Option<f64>,
    /// 本 ROI OCR 耗时 ms（插桩）。
    pub ocr_ms: Option<u64>,
}

/// 一次脉冲的完整输出（命令返回体 = watcher 事件载荷，同构）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PulseOut {
    pub width: u32,
    pub height: u32,
    /// 整链耗时 ms（插桩：帧段见 frame_ms，OCR 段合计见 ocr_ms）。
    pub took_ms: u64,
    pub frame_ms: u64,
    pub ocr_ms: u64,
    pub regions: Vec<PulseRegionOut>,
}

/// 客户区比例 rect → 全帧像素 rect（DWMWA 锚点 + 1:1 缩放；越界由 capture_rois_latest 夹回）。
pub(crate) fn px_rects_for_hwnd(
    hwnd: windows::Win32::Foundation::HWND,
    rects: &[RatioRect],
) -> Result<Vec<PxRect>, String> {
    let (cl, ct, cw, ch) = crate::client_area_rect(hwnd)?;
    if cw == 0 || ch == 0 {
        return Err("目标窗口客户区尺寸为 0（最小化？）".to_string());
    }
    let (wx, wy, _fw, _fh) = crate::dwmwa_frame_bounds(hwnd)?;
    let off_x = (cl - wx).max(0) as u32;
    let off_y = (ct - wy).max(0) as u32;
    Ok(rects
        .iter()
        .map(|r| PxRect {
            x: off_x + (r.left * f64::from(cw)).round() as u32,
            y: off_y + (r.top * f64::from(ch)).round() as u32,
            w: ((r.width * f64::from(cw)).round() as u32).max(1),
            h: ((r.height * f64::from(ch)).round() as u32).max(1),
        })
        .collect())
}

/// 脉冲核心：ROI 直采 → dHash 差分 → 仅变化且过冷却的区域内存 OCR。
///
/// [prev] / [ocr_until] 与 items 等长对齐：prev = 上次各 ROI hash（None = 首次，视为变化，
/// 用于建立基线）；ocr_until = 各 ROI 仍处 OCR 冷却中的截止时刻（Some 且未到期 ⇒ 本次跳过
/// OCR 只更新 hash）。
fn run_pulse(
    needle_lower: &str,
    ids: &[String],
    rects: &[RatioRect],
    prev: &[Option<u64>],
    ocr_until: &[Option<Instant>],
    scene: &str,
) -> Result<PulseOut, String> {
    // ADR-437：画面识别关闭 = 纯协议模式，脉冲通道整条拒（不建池、不 OCR、不落盘）。
    if !frame_pool::vision_capture_enabled() {
        return Err("画面识别已关闭（纯协议模式）".to_string());
    }
    let t0 = Instant::now();
    let hwnd = frame_pool::find_target_hwnd(needle_lower)
        .ok_or_else(|| "未找到目标窗口（vision_pulse）".to_string())?;
    let px = px_rects_for_hwnd(hwnd, rects)?;
    let (fw, fh, imgs) =
        frame_pool::capture_rois_latest(hwnd, 120, &px).ok_or("ROI 取帧失败（vision_pulse）")?;
    let frame_ms = t0.elapsed().as_millis() as u64;
    let now = Instant::now();
    let mut regions = Vec::with_capacity(ids.len());
    let mut ocr_total = 0u64;
    for (i, img) in imgs.iter().enumerate() {
        let Some(img) = img else {
            // ROI 越界/零面积：该槽位不判定不 OCR（消费方视同未变化）。
            regions.push(PulseRegionOut {
                id: ids.get(i).cloned().unwrap_or_default(),
                changed: false,
                hash: 0,
                text: None,
                conf: None,
                ocr_ms: None,
            });
            continue;
        };
        let hash = dhash(img);
        let changed = match prev.get(i).copied().flatten() {
            None => true,
            Some(p) => hamming(hash, p) >= DHASH_CHANGE_DIST,
        };
        let mut text: Option<String> = None;
        let mut conf: Option<f64> = None;
        let mut ocr_ms: Option<u64> = None;
        let cooled = ocr_until
            .get(i)
            .copied()
            .flatten()
            .map(|t| now >= t)
            .unwrap_or(true);
        if changed && cooled {
            let t_ocr = Instant::now();
            match native_ocr::ocr_crop(img) {
                Ok((t, c)) => {
                    ocr_ms = Some(t_ocr.elapsed().as_millis() as u64);
                    // 空预检/空识别 → ("", 0)：Some("") = 横幅消失语义（消费方清空该区域）。
                    if !t.is_empty() {
                        conf = Some(f64::from(c));
                        // ADR-100 前置（2026-10-12）：**OCR 确认有字才落盘 ROI 原图**（环形 240）。
                        // 首版在 changed 时落盘 → 空帧/场景帧大量混入（视觉模型实证：横幅位置
                        // 在无横幅期透出游戏场景，OCR 会把场景纹理幻觉成含 marker 的乱码文本），
                        // 且环形槽位被无字帧覆盖。此处落盘 = 图与 OCR 文本同帧同源，
                        // 真值锚内建。失败静默（取证通道不作识别链依赖）。
                        {
                            static ROI_SEQ: std::sync::atomic::AtomicUsize =
                                std::sync::atomic::AtomicUsize::new(0);
                            let seq = ROI_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed) % 240;
                            if let Some(dir) = crate::storage::temp_dir().to_str() {
                                let id = ids.get(i).map(|s| s.as_str()).unwrap_or("?");
                                let ms = std::time::SystemTime::now()
                                    .duration_since(std::time::UNIX_EPOCH)
                                    .map(|d| d.as_millis())
                                    .unwrap_or(0);
                                let p = std::path::Path::new(dir)
                                    .join("loy_banner_rois")
                                    .join(format!("roi_{scene}_{ms}_{seq}_{id}.png"));
                                if let Some(parent) = p.parent() {
                                    let _ = std::fs::create_dir_all(parent);
                                }
                                let _ = img.save(&p);
                                // 环形 240 真正生效（2026-10-13 修复）：文件名含 {ms} 每张
                                // 唯一，seq 槽位取模从不覆写 ⇒ 上限从未生效（实测累积
                                // 3414 张/321M）；改由落盘后按 mtime 滚动清理执行 240 上限。
                                // 同日二批：文件名加 {scene} 场景段（用户口径：训练粒度需
                                // 「场景_区域id」可分辨，roi_{ms}_{seq}_{id} 纯数字时间戳
                                // 无法支持分场景训练）。ocr_engine_benchmark.py 正则已同步
                                // 兼容新旧两种格式。
                                crate::prune_rolling_frames(
                                    &std::path::Path::new(dir).join("loy_banner_rois"),
                                    "roi_",
                                    240,
                                );
                            }
                        }
                    }
                    text = Some(t);
                }
                Err(e) => {
                    log::warn!(target: "loy::assistant", "[vision-pulse] ROI OCR 失败（id={}）：{e}", ids.get(i).map(|s| s.as_str()).unwrap_or("?"));
                }
            }
        }
        if let Some(ms) = ocr_ms {
            ocr_total += ms;
        }
        regions.push(PulseRegionOut {
            id: ids.get(i).cloned().unwrap_or_default(),
            changed,
            hash,
            text,
            conf,
            ocr_ms,
        });
    }
    Ok(PulseOut {
        width: fw,
        height: fh,
        took_ms: t0.elapsed().as_millis() as u64,
        frame_ms,
        ocr_ms: ocr_total,
        regions,
    })
}

/// 横幅脉冲命令（ADR-084）：前端兜底定时器 / 协议 kick 到达时调用，一次 IPC 完成
/// 「差分 + 变化区域 OCR」。无状态（prev_hashes 由前端传入并自行维护）。
#[tauri::command]
pub async fn assistant_banner_pulse(
    process_name: String,
    ids: Vec<String>,
    regions: Vec<Value>,
    prev_hashes: Vec<Option<u64>>,
    scene: Option<String>,
) -> Result<PulseOut, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let rects: Vec<RatioRect> = regions
            .iter()
            .filter_map(parse_ratio_rect)
            .collect();
        if rects.is_empty() || rects.len() != ids.len() {
            return Err("assistant_banner_pulse：regions 为空或与 ids 不对齐".to_string());
        }
        let needle = process_name.trim().to_lowercase();
        if needle.is_empty() {
            return Err("未配置目标进程名".to_string());
        }
        // scene 进文件名（训练粒度：roi_{场景}_{ms}_{seq}_{区域id}.png）；缺省 unknown。
        let scene = crate::sanitize_name_segment(scene.as_deref().unwrap_or("unknown"));
        run_pulse(&needle, &ids, &rects, &prev_hashes, &vec![None; ids.len()], &scene)
    })
    .await
    .map_err(|e| format!("横幅脉冲任务调度失败: {e}"))?
}

// ── watcher：常驻 ROI 变化监测线程 ─────────────────────────────────────────────

#[derive(Clone)]
struct WatchItem {
    id: String,
    rect: RatioRect,
}

impl PartialEq for WatchItem {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id && self.rect == other.rect
    }
}

struct WatchState {
    app: AppHandle,
    needle: String,
    items: Vec<WatchItem>,
    /// 当前订阅场景（进 roi_ 落盘名；训练粒度「场景_区域id」）。
    scene: String,
    /// 上次各 ROI hash（None = 尚无基线）。
    last_hash: Vec<Option<u64>>,
    /// 各 ROI OCR 冷却截止时刻。
    ocr_until: Vec<Option<Instant>>,
    last_run: Option<Instant>,
}

static WATCH: Mutex<Option<WatchState>> = Mutex::new(None);
static WORKER_STARTED: OnceLock<()> = OnceLock::new();

/// 启动/更新 watcher 订阅（幂等）：同 needle + 同 items 重复调用为 no-op；
/// items 变化（场景切换重订 rect）→ 重置基线重启监测。返回是否发生了（重）启动。
///
/// items 入参：`ids[i]` + `regions[i] = {left, top, width, height}`（客户区比例）。
#[tauri::command]
pub fn vision_watch_start(
    app: AppHandle,
    process_name: String,
    ids: Vec<String>,
    regions: Vec<Value>,
    scene: Option<String>,
) -> Result<bool, String> {
    let items: Vec<WatchItem> = ids
        .iter()
        .zip(regions.iter())
        .filter_map(|(id, v)| parse_ratio_rect(v).map(|r| WatchItem { id: id.clone(), rect: r }))
        .collect();
    if items.is_empty() || items.len() != ids.len() {
        return Err("vision_watch_start：无有效区域或与 ids 不对齐".to_string());
    }
    let needle = process_name.trim().to_lowercase();
    if needle.is_empty() {
        return Err("未配置目标进程名".to_string());
    }
    // ADR-437：纯协议模式不建 watcher（否则线程空转 + 每轮取帧失败刷日志）。
    if !frame_pool::vision_capture_enabled() {
        *WATCH.lock().unwrap_or_else(|e| e.into_inner()) = None;
        return Ok(false);
    }
    let scene = crate::sanitize_name_segment(scene.as_deref().unwrap_or("unknown"));
    let mut guard = WATCH.lock().unwrap_or_else(|e| e.into_inner());
    let same = guard
        .as_ref()
        .map(|st| st.needle == needle && st.items == items)
        .unwrap_or(false);
    if same {
        ensure_worker();
        return Ok(false);
    }
    let n = items.len();
    *guard = Some(WatchState {
        app,
        needle,
        items,
        scene,
        last_hash: vec![None; n],
        ocr_until: vec![None; n],
        last_run: None,
    });
    ensure_worker();
    Ok(true)
}

/// 停止 watcher（TS 横幅通道停止/结算/重置时调用；幂等）。
#[tauri::command]
pub fn vision_watch_stop() -> Result<(), String> {
    *WATCH.lock().unwrap_or_else(|e| e.into_inner()) = None;
    Ok(())
}

/// watcher 线程（进程内单例）：按 WATCH_INTERVAL_MS 轮询做 ROI 差分，变化即整链 +
/// 推送。锁策略：先快照（clone 轻量参数）再放锁跑 pulse（pulse 内有 XCAP_LOCK/POOL 锁，
/// 不能与 WATCH 锁嵌套持锁跑 50ms 级链路，否则 vision_watch_start 会被卡）。
fn ensure_worker() {
    if WORKER_STARTED.set(()).is_ok() {
        std::thread::spawn(|| loop {
            std::thread::sleep(Duration::from_millis(WATCH_INTERVAL_MS));
            let snapshot = {
                let mut guard = WATCH.lock().unwrap_or_else(|e| e.into_inner());
                let Some(st) = guard.as_mut() else { continue };
                if let Some(t) = st.last_run {
                    if t.elapsed() < Duration::from_millis(WATCH_INTERVAL_MS) {
                        continue;
                    }
                }
                st.last_run = Some(Instant::now());
                Some((
                    st.app.clone(),
                    st.needle.clone(),
                    st.items.clone(),
                    st.scene.clone(),
                    st.last_hash.clone(),
                    st.ocr_until.clone(),
                ))
            };
            let Some((app, needle, items, scene, prev, ocr_until)) = snapshot else { continue };
            let ids: Vec<String> = items.iter().map(|i| i.id.clone()).collect();
            let rects: Vec<RatioRect> = items.iter().map(|i| i.rect).collect();
            let out = run_pulse(&needle, &ids, &rects, &prev, &ocr_until, &scene);
            let mut guard = WATCH.lock().unwrap_or_else(|e| e.into_inner());
            let Some(st) = guard.as_mut() else { continue };
            match out {
                Ok(pulse) => {
                    let mut any_changed = false;
                    for (i, r) in pulse.regions.iter().enumerate() {
                        if let Some(slot) = st.last_hash.get_mut(i) {
                            *slot = Some(r.hash);
                        }
                        if r.text.is_some() {
                            if let Some(slot) = st.ocr_until.get_mut(i) {
                                *slot = Some(Instant::now() + Duration::from_millis(OCR_COOLDOWN_MS));
                            }
                        }
                        if r.changed {
                            any_changed = true;
                        }
                    }
                    drop(guard);
                    // 未变化不推送（省 IPC；TS 兜底定时器仍按需主动 pulse）。
                    if any_changed {
                        if let Err(e) = app.emit(EV_FRAME_CHANGED, &pulse) {
                            log::warn!(target: "loy::assistant", "[vision-pulse] 变化事件发射失败：{e}");
                        }
                    }
                }
                Err(e) => {
                    // 抓帧失败静默重试（窗口最小化/客户区为 0 等瞬态；旧链兜底仍在）。
                    let _ = e;
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dhash_stable_and_sensitive() {
        // 8x8 纯色 → dHash 全 0；左半亮右半暗 → 亮暗边界两侧比较位为 1（Triangle 插值
        // 在 9 宽的中点产生混合列，每行稳定 2 位，共 16 位差异——锁「纯色↔强对比可分」
        // 语义，不锁精确位形）。
        let flat = RgbImage::from_pixel(64, 64, xcap::image::Rgb([128u8, 128, 128]));
        assert_eq!(dhash(&flat), 0u64);
        let mut split = RgbImage::new(64, 64);
        for y in 0..64 {
            for x in 0..64 {
                let v = if x < 32 { 240u8 } else { 10u8 };
                split.put_pixel(x, y, xcap::image::Rgb([v, v, v]));
            }
        }
        let h1 = dhash(&split);
        let h2 = dhash(&split.clone());
        assert_eq!(h1, h2, "dHash 纯函数：同图两次调用一致");
        assert!(hamming(dhash(&flat), h1) >= 8, "纯色 vs 强对比：差异位应显著");
    }

    #[test]
    fn hamming_bounds() {
        assert_eq!(hamming(0b1010, 0b0110), 2);
        assert_eq!(hamming(u64::MAX, u64::MAX), 0);
    }

    #[test]
    fn parse_ratio_rect_clamps() {
        let v: Value = serde_json::json!({ "left": -0.2, "top": 0.1, "width": 2.0, "height": 0.05 });
        let r = parse_ratio_rect(&v).expect("合法矩形");
        assert!((r.left - 0.0).abs() < 1e-9 && (r.width - 1.0).abs() < 1e-9);
        assert!(parse_ratio_rect(&serde_json::json!({ "left": 0.1 })).is_none());
    }
}
